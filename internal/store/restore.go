package store

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

func checkLibrary(st *Store) error {
	var version int
	if err := st.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version != schemaVersion {
		return fmt.Errorf("备份版本 %d 与当前版本 %d 不匹配", version, schemaVersion)
	}
	if err := st.checkCoreSchema(); err != nil {
		return err
	}
	return st.CheckDatabase()
}

func (st *Store) checkCoreSchema() error {
	for _, query := range []string{
		noteSelect,
		`SELECT note_id, tag_id FROM note_tags`,
		`SELECT id, name, note_ids FROM tags`,
		`SELECT note_id, version, title, content FROM note_revisions`,
		`SELECT key, value FROM settings`,
		`SELECT id, token_hash FROM api_tokens`,
		`SELECT id, kind FROM activity`,
	} {
		rows, err := st.db.Query(query + " LIMIT 0")
		if err != nil {
			return fmt.Errorf("笔记库核心结构无效，请保留原件并检查备份: %w", err)
		}
		if err := rows.Close(); err != nil {
			return err
		}
	}
	return nil
}

func restoreSnapshot(source, target string) error {
	absolute, err := filepath.Abs(source)
	if err != nil {
		return err
	}
	info, err := os.Stat(absolute)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("请选择有效的数据库备份文件")
	}
	path := filepath.ToSlash(absolute)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	location := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", location.String())
	if err != nil {
		return err
	}
	defer db.Close()
	return snapshot(db, target, prepareRestoredLibrary)
}

func prepareRestoredLibrary(st *Store) error {
	var version int
	if err := st.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version >= 0 && version < schemaVersion {
		var count int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('notebooks','tags')`).Scan(&count); err != nil {
			return err
		}
		if count != 2 {
			return errors.New("不是可识别的旧版笔记库")
		}
		if err := st.checkTables(); err != nil {
			return err
		}
		if err := st.applySchema(version); err != nil {
			return err
		}
	}
	return checkLibrary(st)
}

func VerifyBackup(source string) error {
	dir, err := os.MkdirTemp("", "locknote-verify-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	return restoreSnapshot(source, filepath.Join(dir, "locknote.db"))
}

func RestoreDatabase(source, dir string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("必须指定新的恢复目录")
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return fmt.Errorf("请指定尚不存在的恢复目录: %w", err)
	}
	if err := restoreSnapshot(source, filepath.Join(dir, "locknote.db")); err != nil {
		_ = os.Remove(dir)
		return err
	}
	return nil
}
