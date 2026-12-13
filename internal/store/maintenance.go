package store

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Maintenance avoids migrations, seeding and implicit index repair.
func openMaintenance(path string) (*Store, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("database does not exist: %s", path)
	}
	location, err := sqliteFileURI(path)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", location+"?mode=rw&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err = db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	st := &Store{db: db, path: path}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='notes_fts'").Scan(&count); err != nil {
		db.Close()
		return nil, err
	}
	st.ftsEnabled = count > 0
	return st, nil
}

// Stop the application and other database writers before maintenance.
func MaintainDatabase(path string, repair bool) (string, error) {
	lease, err := libraryLock(path+".active.lock", false, false)
	if err != nil {
		return "", err
	}
	defer lease.Close()
	st, err := openMaintenance(path)
	if err != nil {
		return "", err
	}
	defer st.Close()
	if repair {
		return st.RepairIndexesWithBackup()
	}
	return "", st.CheckDatabase()
}
func (s *Store) checkTables() error {
	rows, err := s.db.Query("PRAGMA integrity_check")
	if err != nil {
		return err
	}
	var problems []string
	for rows.Next() {
		var message string
		if err = rows.Scan(&message); err != nil {
			rows.Close()
			return err
		}
		if message != "ok" {
			problems = append(problems, message)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	if len(problems) > 0 {
		return errors.New(strings.Join(problems, "; "))
	}
	rows, err = s.db.Query("PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	bad := rows.Next()
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	if bad {
		return errors.New("foreign key integrity failed")
	}
	return nil
}

func (s *Store) CheckDatabase() error {
	if err := s.checkTables(); err != nil {
		return err
	}
	if complete, err := hasRelationTriggers(s.db); err != nil {
		return err
	} else if !complete {
		return errors.New("note relationship triggers are missing")
	}
	var drift bool
	if err := s.db.QueryRow(`SELECT EXISTS(
		SELECT 1 FROM notebooks nb WHERE nb.note_count <> (
			SELECT count(*) FROM notes n WHERE n.notebook_id=nb.id AND n.deleted_at IS NULL)
	) OR EXISTS(
		SELECT 1 FROM tags t WHERE t.note_count <> (
			SELECT count(*) FROM note_tags nt JOIN notes n ON n.id=nt.note_id
			WHERE nt.tag_id=t.id AND n.deleted_at IS NULL)
	) OR EXISTS(
		SELECT 1 FROM tags t WHERE t.note_ids <> COALESCE((
			SELECT group_concat(nt.note_id, ',') FROM note_tags nt JOIN notes n ON n.id=nt.note_id
			WHERE nt.tag_id=t.id AND n.deleted_at IS NULL), '')
	) OR EXISTS(
		SELECT 1 FROM notes n WHERE n.tags_text <> COALESCE((
			SELECT group_concat(t.name, ',') FROM note_tags nt JOIN tags t ON t.id=nt.tag_id
			WHERE nt.note_id=n.id), '')
	)`).Scan(&drift); err != nil {
		return err
	}
	if drift {
		return errors.New("notebook or tag relations are inconsistent; rebuild indexes")
	}
	if !s.ftsEnabled {
		return errors.New("full-text index is missing")
	}
	if complete, err := hasFTSTriggers(s.db); err != nil {
		return err
	} else if !complete {
		return errors.New("full-text synchronization triggers are missing or inconsistent")
	}
	if _, err := s.db.Exec("INSERT INTO notes_fts(notes_fts,rank) VALUES('integrity-check',1)"); err != nil {
		return fmt.Errorf("full-text integrity failed: %w", err)
	}
	return nil
}
func (s *Store) RepairIndexesWithBackup() (string, error) {
	backup := filepath.Join(filepath.Dir(s.path), filepath.Base(s.path)+".backup-"+time.Now().UTC().Format("20060102T150405.000000000"))
	file, err := os.OpenFile(backup, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	file.Close()
	// VACUUM INTO includes committed WAL pages in a consistent SQLite snapshot.
	if _, err = s.db.Exec("VACUUM INTO ?", backup); err != nil {
		return backup, fmt.Errorf("backup failed; repair not started: %w", err)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return backup, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(ftsSchemaSQL); err != nil {
		return backup, err
	}
	if err = rebuildIndexes(tx, true); err != nil {
		return backup, err
	}
	if _, err = tx.Exec("INSERT INTO notes_fts(notes_fts,rank) VALUES('integrity-check',1)"); err != nil {
		return backup, fmt.Errorf("full-text integrity failed: %w", err)
	}
	if err = tx.Commit(); err != nil {
		return backup, err
	}
	s.ftsEnabled = true
	return backup, s.CheckDatabase()
}
