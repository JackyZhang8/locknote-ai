package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSQLitePathsSurviveReconnectBackupAndExport(t *testing.T) {
	path := filepath.Join(t.TempDir(), "笔记 #1 %20", "library.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	note, err := st.CreateNote(NoteInput{Title: "reconnect"})
	if err != nil {
		t.Fatal(err)
	}
	st.db.SetMaxIdleConns(0)
	if _, err := st.GetNote(note.ID); err != nil {
		t.Fatal(err)
	}
	export, err := st.OpenNoteExport(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := export.Close(); err != nil {
		t.Fatal(err)
	}
	backup, err := st.Backup()
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyBackup(backup); err != nil {
		t.Fatal(err)
	}
}

func TestSnapshotValidationFailureCleansSidecars(t *testing.T) {
	st := newTestStore(t)
	dir := t.TempDir()
	failure := errors.New("validation failed")
	err := snapshot(st.db, filepath.Join(dir, "backup.db"), func(candidate *Store) error {
		if err := os.WriteFile(candidate.Path()+"-journal", nil, 0600); err != nil {
			return err
		}
		return failure
	})
	if !errors.Is(err, failure) {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatalf("snapshot leftovers: %v, err=%v", entries, err)
	}
}

func TestMigrationRequiresSnapshotAndRejectsFutureVersion(t *testing.T) {
	st := newTestStore(t)
	path := st.Path()
	if _, err := st.db.Exec("PRAGMA user_version=2"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("LOCKNOTE_BACKUP_DIR", path)
	if opened, err := Open(path); err == nil {
		opened.Close()
		t.Fatal("migration ignored unavailable backup directory")
	}
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	migrated, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer migrated.Close()
	files, err := filepath.Glob(filepath.Join(migrated.backupRoot(), "migration", "*.db"))
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
	old, err := openMaintenance(files[0])
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	var version int
	if err := old.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 2 {
		t.Fatal(version, err)
	}
	if err := VerifyBackup(files[0]); err != nil {
		t.Fatal(err)
	}
	if _, err := migrated.db.Exec("PRAGMA user_version=999"); err != nil {
		t.Fatal(err)
	}
	if opened, err := Open(path); err == nil {
		opened.Close()
		t.Fatal("opened newer schema")
	}
}

func TestRestoreVerifiesSnapshotAndNeverOverwrites(t *testing.T) {
	st := newTestStore(t)
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	note, err := st.CreateNote(NoteInput{Content: "before", Notebook: "journal", Tags: []string{"important"}})
	if err != nil {
		t.Fatal(err)
	}
	backup, err := st.Backup()
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyBackup(backup); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AppendToNote(note.ID, "later"); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "restored")
	if err := RestoreDatabase(backup, target); err != nil {
		t.Fatal(err)
	}
	if err := RestoreDatabase(backup, target); err == nil {
		t.Fatal("overwrote existing library")
	}
	copyStore, err := Open(filepath.Join(target, "locknote.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer copyStore.Close()
	got, err := copyStore.GetNote(note.ID)
	if err != nil || got.Content != "before" || got.NotebookName != "journal" || len(got.Tags) != 1 {
		t.Fatal(got, err)
	}
	current, err := st.GetNote(note.ID)
	if err != nil || current.Content != "before\n\nlater" {
		t.Fatal(current, err)
	}
	bad := filepath.Join(t.TempDir(), "bad.db")
	if err := os.WriteFile(bad, []byte("truncated"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := RestoreDatabase(bad, target+"-bad"); err == nil {
		t.Fatal("accepted invalid snapshot")
	}
	if _, err := os.Stat(target + "-bad"); !os.IsNotExist(err) {
		t.Fatal("failed restore left a library")
	}
}

func TestAutoBackupDetectsTruncationWithoutBlockingWeekly(t *testing.T) {
	st := newTestStore(t)
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	if err := st.AutoBackup(now); err != nil {
		t.Fatal(err)
	}
	daily := filepath.Join(st.backupRoot(), "daily", "locknote-2026-01-01.db")
	weekly := filepath.Join(st.backupRoot(), "weekly", "locknote-2026-W01.db")
	if err := os.Truncate(daily, 8); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(weekly); err != nil {
		t.Fatal(err)
	}
	if err := st.AutoBackup(now); err == nil {
		t.Fatal("ignored truncated backup")
	}
	if info, err := os.Stat(daily); err != nil || info.Size() != 8 {
		t.Fatal("damaged source replaced", err)
	}
	if err := VerifyBackup(weekly); err != nil {
		t.Fatal(err)
	}
}

func TestBackupRotationProtectsCurrentFutureAndUnrelatedFiles(t *testing.T) {
	st := newTestStore(t)
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	now := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	if err := st.AutoBackup(now); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(st.backupRoot(), "daily")
	protected := []string{"2025-W01", "2025-02-31", "20250101T120000.000000000", "2027-01-01"}
	for _, stamp := range append(protected, "2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05", "2025-01-06", "2025-01-07") {
		if err := os.WriteFile(filepath.Join(dir, "locknote-"+stamp+".db"), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.AutoBackup(now); err != nil {
		t.Fatal(err)
	}
	for _, stamp := range append(protected, "2025-01-02", "2026-02-01") {
		if _, err := os.Stat(filepath.Join(dir, "locknote-"+stamp+".db")); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "locknote-2025-01-01.db")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("oldest daily backup not pruned", err)
	}
}

func TestBackupIncludesWALAndRotatesOnlyManagedFiles(t *testing.T) {
	st := newTestStore(t)
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	note, err := st.CreateNote(NoteInput{Content: "committed", Tags: []string{"work"}})
	if err != nil {
		t.Fatal(err)
	}
	manual, err := st.Backup()
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	for day := 0; day < 10; day++ {
		if err := st.AutoBackup(start.AddDate(0, 0, day)); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.AutoBackup(start.AddDate(0, 0, 9)); err != nil {
		t.Fatal(err)
	}
	for kind, want := range map[string]int{"daily": 7, "weekly": 2, "manual": 1} {
		files, err := os.ReadDir(filepath.Join(st.backupRoot(), kind))
		if err != nil || len(files) != want {
			t.Fatalf("%s: %v %v", kind, files, err)
		}
	}
	snapshot, err := openMaintenance(manual)
	if err != nil {
		t.Fatal(err)
	}
	defer snapshot.Close()
	got, err := snapshot.GetNote(note.ID)
	if err != nil || got.Content != note.Content || len(got.Tags) != 1 {
		t.Fatal(got, err)
	}
}
