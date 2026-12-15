package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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
		location, err := sqliteFileURI(target)
		if err != nil {
			return err
		}
		backup, err := source.NewBackup(location)
		if err != nil {
			return err
		}
		more, err := backup.Step(-1)
		if err == nil && more {
			err = errors.New("SQLite 备份尚有未复制的数据页")
		}
		return errors.Join(err, backup.Finish())
	})
}

func snapshot(db *sql.DB, target string, check func(*Store) error) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(dir, ".snapshot-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	path := filepath.Join(stage, "snapshot.db")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		return err
	}
	if err := copyDatabase(db, path); err != nil {
		return err
	}
	st, err := openMaintenance(path)
	if err != nil {
		return err
	}
	var mode string
	if err = st.db.QueryRow("PRAGMA journal_mode=DELETE").Scan(&mode); err == nil && mode != "delete" {
		err = fmt.Errorf("备份未切换至独立文件模式：%s", mode)
	}
	if err == nil {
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
	var failures []error
	for _, plan := range []struct {
		kind, stamp string
		keep        int
	}{
		{"daily", now.Format("2006-01-02"), 7},
		{"weekly", fmt.Sprintf("%04d-W%02d", year, week), 4},
	} {
		dir := filepath.Join(s.backupRoot(), plan.kind)
		target := filepath.Join(dir, "locknote-"+plan.stamp+".db")
		if err := s.ensureBackup(plan.kind, target, plan.keep); err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", target, err))
		}
	}
	return errors.Join(failures...)
}

func (s *Store) ensureBackup(kind, target string, keep int) error {
	info, err := os.Lstat(target)
	if errors.Is(err, os.ErrNotExist) {
		if err := s.backupTo(target); err != nil {
			return err
		}
		info, err = os.Lstat(target)
		if err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if !info.Mode().IsRegular() {
		return errors.New("自动备份不是普通文件")
	} else if previous := s.verifiedBackups[kind]; previous == nil || !os.SameFile(previous, info) || previous.Size() != info.Size() || !previous.ModTime().Equal(info.ModTime()) {
		if err := VerifyBackup(target); err != nil {
			return fmt.Errorf("备份校验失败，原件已保留: %w", err)
		}
	}
	if err := pruneBackups(target, keep); err != nil {
		return err
	}
	if s.verifiedBackups == nil {
		s.verifiedBackups = make(map[string]os.FileInfo)
	}
	s.verifiedBackups[kind] = info
	return nil
}

func managedBackup(kind, name string) bool {
	stamp, ok := strings.CutPrefix(name, "locknote-")
	if !ok || !strings.HasSuffix(stamp, ".db") {
		return false
	}
	stamp = strings.TrimSuffix(stamp, ".db")
	switch kind {
	case "daily":
		_, err := time.Parse(time.DateOnly, stamp)
		return err == nil
	case "migration":
		const layout = "20060102T150405.000000000"
		parsed, err := time.Parse(layout, stamp)
		return err == nil && parsed.Format(layout) == stamp
	case "weekly":
		var year, week int
		if _, err := fmt.Sscanf(stamp, "%04d-W%02d", &year, &week); err != nil || stamp != fmt.Sprintf("%04d-W%02d", year, week) {
			return false
		}
		_, last := time.Date(year, 12, 28, 0, 0, 0, 0, time.UTC).ISOWeek()
		return week >= 1 && week <= last
	}
	return false
}

func pruneBackups(target string, keep int) error {
	dir, current := filepath.Dir(target), filepath.Base(target)
	kind := filepath.Base(dir)
	if keep < 1 || !managedBackup(kind, current) {
		return errors.New("无效的备份轮换策略")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	keep--
	for index := len(entries) - 1; index >= 0; index-- {
		entry := entries[index]
		if entry.Name() >= current || !entry.Type().IsRegular() || !managedBackup(kind, entry.Name()) {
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
