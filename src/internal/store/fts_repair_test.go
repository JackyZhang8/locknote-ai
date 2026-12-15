package store

import (
	"path/filepath"
	"testing"
)

func TestReopenRebuildsFTSAfterMissingUpdateTrigger(t *testing.T) {
	st := newTestStore(t)
	note, err := st.CreateNote(NoteInput{Title: "index test", Content: "oldposting"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec("DROP TRIGGER trg_notes_fts_update"); err != nil {
		t.Fatal(err)
	}
	if err := st.CheckDatabase(); err == nil {
		t.Fatal("missing update trigger went undetected")
	}
	if _, err := st.db.Exec(`UPDATE notes SET content='newposting' WHERE id=?`, note.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(st.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if err := reopened.CheckDatabase(); err != nil {
		t.Fatal(err)
	}
	for query, want := range map[string]int{"oldposting": 0, "newposting": 1} {
		if _, total, err := reopened.ListNotes(ListFilter{Query: query}); err != nil || total != want {
			t.Fatalf("%s: total=%d err=%v", query, total, err)
		}
	}
}

func TestExplicitMaintenanceRepairsStaleFTS(t *testing.T) {
	path := filepath.Join(t.TempDir(), "repair.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	n, err := st.CreateNote(NoteInput{Title: "Original searchable title", Content: "Original searchable body"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.db.Exec(dropTriggersSQL); err != nil {
		t.Fatal(err)
	}
	if _, err = st.db.Exec(`UPDATE notes SET content='Changed without index' WHERE id=?`, n.ID); err != nil {
		t.Fatal(err)
	}
	st.Close()
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err = st.RepairIndexesWithBackup(); err != nil {
		t.Fatal(err)
	}
	text := "A new searchable body"
	if _, err = st.UpdateNote(n.ID, NotePatch{Content: &text}); err != nil {
		t.Fatalf("update after reopen: %v", err)
	}
	if _, err = st.db.Exec(`INSERT INTO notes_fts(notes_fts,rank) VALUES('integrity-check',1)`); err != nil {
		t.Fatal(err)
	}
}

func TestHealthyReopenDoesNotWriteFTS(t *testing.T) {
	path := filepath.Join(t.TempDir(), "normal.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	st.Close()
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var changes int
	if err = st.db.QueryRow("SELECT total_changes()").Scan(&changes); err != nil {
		t.Fatal(err)
	}
	if changes != 0 {
		t.Fatalf("normal reopen performed %d writes; use explicit maintenance", changes)
	}
}
func TestReopenRebuildsFTSAfterTriggerWasReplaced(t *testing.T) {
	st := newTestStore(t)
	note, err := st.CreateNote(NoteInput{Content: "beforeposting"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`DROP TRIGGER trg_notes_fts_update;
        CREATE TRIGGER trg_notes_fts_update AFTER UPDATE ON notes BEGIN SELECT 1; END`); err != nil {
		t.Fatal(err)
	}
	if err := st.CheckDatabase(); err == nil {
		t.Fatal("accepted inert trigger")
	}
	if _, err := st.db.Exec(`UPDATE notes SET content='afterposting' WHERE id=?`, note.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(st.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	if _, total, err := reopened.ListNotes(ListFilter{Query: "afterposting"}); err != nil || total != 1 {
		t.Fatalf("total=%d err=%v", total, err)
	}
}
