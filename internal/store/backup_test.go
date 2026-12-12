package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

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
