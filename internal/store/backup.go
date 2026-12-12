package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"modernc.org/sqlite"
)

func (s *Store) backupRoot() string {
	if root := os.Getenv("LOCKNOTE_BACKUP_DIR"); root != "" {
		absolute, _ := filepath.Abs(s.path)
		return filepath.Join(root, fmt.Sprintf("library-%x", sha256.Sum256([]byte(absolute)))[:24])
	}
	return filepath.Join(filepath.Dir(s.path), "backups", filepath.Base(s.path))
}

func copyDatabase(db *sql.DB, target string) error {
	conn, err := db.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	return conn.Raw(func(driver any) error {
		source, ok := driver.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		})
		if !ok {
			return errors.New("SQLite online backup unavailable")
		}
		backup, err := source.NewBackup(target)
		if err != nil {
			return err
		}
		_, err = backup.Step(-1)
		return errors.Join(err, backup.Finish())
	})
}

func snapshot(db *sql.DB, target string, check func(*Store) error) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".snapshot-*")
	if err != nil {
		return err
	}
	path := file.Name()
	defer os.Remove(path)
	if err := file.Close(); err != nil {
		return err
	}
	if err := copyDatabase(db, path); err != nil {
		return err
	}
	st, err := openMaintenance(path)
	if err != nil {
		return err
	}
	if _, err = st.db.Exec("PRAGMA journal_mode=DELETE"); err == nil {
		err = check(st)
	}
	if err := errors.Join(err, st.Close()); err != nil {
		return err
	}
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		if err == nil {
			return os.ErrExist
		}
		return err
	}
	return os.Rename(path, target)
}

func (s *Store) backupTo(target string) error {
	source, err := openMaintenance(s.path)
	if err != nil {
		return err
	}
	defer source.Close()
	return snapshot(source.db, target, checkLibrary)
}

func (s *Store) Backup() (string, error) {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()
	lease, err := libraryLock(s.path+".backup.lock", false, true)
	if err != nil {
		return "", err
	}
	defer lease.Close()
	target := filepath.Join(s.backupRoot(), "manual", time.Now().UTC().Format("20060102T150405.000000000")+".db")
	if err := s.backupTo(target); err != nil {
		return "", err
	}
	return target, nil
}

func (s *Store) AutoBackup(now time.Time) error {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()
	lease, err := libraryLock(s.path+".backup.lock", false, true)
	if err != nil {
		return err
	}
	defer lease.Close()
	year, week := now.ISOWeek()
	for _, plan := range []struct {
		kind, stamp string
		keep        int
	}{
		{"daily", now.Format("2006-01-02"), 7},
		{"weekly", fmt.Sprintf("%04d-W%02d", year, week), 4},
	} {
		dir := filepath.Join(s.backupRoot(), plan.kind)
		target := filepath.Join(dir, "locknote-"+plan.stamp+".db")
		if _, err := os.Stat(target); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err := s.backupTo(target); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if err := pruneBackups(dir, plan.keep); err != nil {
			return err
		}
	}
	return nil
}

var managedBackupName = regexp.MustCompile(`^locknote-([0-9]{4}-(W[0-9]{2}|[0-9]{2}-[0-9]{2})|[0-9]{8}T[0-9]{6}\.[0-9]{9})\.db$`)

func pruneBackups(dir string, keep int) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for index := len(entries) - 1; index >= 0; index-- {
		entry := entries[index]
		if !entry.Type().IsRegular() || !managedBackupName.MatchString(entry.Name()) {
			continue
		}
		keep--
		if keep < 0 {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	return nil
}
