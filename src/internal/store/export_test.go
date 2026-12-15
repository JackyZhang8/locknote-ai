package store

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
	"time"
)

func TestWALCheckpointPreservesOpenExportAndLatestWrite(t *testing.T) {
	st := newCleanV3Store(t)
	note, err := st.CreateNote(NoteInput{Title: "checkpoint", Content: "before"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	snapshot, err := st.OpenNoteExport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer snapshot.Close()
	content := "after"
	if _, err := st.UpdateNote(note.ID, NotePatch{Content: &content}); err != nil {
		t.Fatal(err)
	}
	var busy, frames, copied int
	if err := st.db.QueryRow("PRAGMA wal_checkpoint(PASSIVE)").Scan(&busy, &frames, &copied); err != nil || frames <= copied {
		t.Fatalf("active snapshot: busy=%d frames=%d copied=%d err=%v", busy, frames, copied, err)
	}
	batch, err := snapshot.NextBatch(ctx)
	if err != nil || len(batch) != 1 || batch[0].Content != note.Content {
		t.Fatal("snapshot changed", err)
	}
	if err := snapshot.Close(); err != nil {
		t.Fatal(err)
	}
	if err := st.db.QueryRow("PRAGMA wal_checkpoint(PASSIVE)").Scan(&busy, &frames, &copied); err != nil || busy != 0 || frames != copied {
		t.Fatalf("released snapshot: busy=%d frames=%d copied=%d err=%v", busy, frames, copied, err)
	}
	if got, err := st.GetNote(note.ID); err != nil || got.Content != content {
		t.Fatal("latest write lost", err)
	}
}

func TestRepeatedSnapshotAndConnectionCancellation(t *testing.T) {
	st := newCleanV3Store(t)
	note, err := st.CreateNote(NoteInput{Title: "cycling", Content: "initial"})
	if err != nil {
		t.Fatal(err)
	}
	for round := range 32 {
		checkCancelledConnectionWait(t, st)
		snapshot, err := st.OpenNoteExport(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		body := strings.Repeat("循环", round+1)
		updated, writeErr := st.UpdateNote(note.ID, NotePatch{Content: &body})
		batch, readErr := snapshot.NextBatch(context.Background())
		closeErr := snapshot.Close()
		if writeErr != nil || readErr != nil || closeErr != nil {
			t.Fatalf("round %d: write=%v read=%v close=%v", round, writeErr, readErr, closeErr)
		}
		if len(batch) != 1 || batch[0].Content != note.Content || updated.Version != note.Version+1 {
			t.Fatalf("round %d: inconsistent snapshot or version", round)
		}
		note = updated
		if stats := st.db.Stats(); stats.InUse != 0 {
			t.Fatalf("round %d: connection still in use: %+v", round, stats)
		}
	}
	if err := st.CheckDatabase(); err != nil {
		t.Fatal(err)
	}
}

func checkCancelledConnectionWait(t *testing.T, st *Store) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	conn, err := st.db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	before := st.db.Stats().WaitCount
	result := make(chan error, 1)
	go func() {
		_, err := st.DataVersionContext(ctx)
		result <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for st.db.Stats().WaitCount == before {
		if time.Now().After(deadline) {
			t.Fatal("version query did not enter the connection queue")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cancelled version query remained in queue")
	}
}

func TestExportSnapshotBatchesAndConcurrentWrites(t *testing.T) {
	st := newTestStore(t)
	if _, err := st.db.Exec("DELETE FROM notes"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 260; i++ {
		if _, err := st.db.Exec("INSERT INTO notes(id,title,content,created_at,updated_at) VALUES(?,?,?,?,?)", NewID("n"), "title", "body", "", ""); err != nil {
			t.Fatal(err)
		}
	}
	old, err := st.CreateNote(NoteInput{Title: "snapshot", Content: "original", Tags: []string{"old-tag"}})
	if err != nil {
		t.Fatal(err)
	}
	exp, err := st.OpenNoteExport(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer exp.Close()
	if exp.Count != 261 {
		t.Fatalf("count %d", exp.Count)
	}
	// Holding the export snapshot must not reserve the application's sole connection.
	done := make(chan error, 1)
	go func() {
		body := "changed"
		tags := []string{"new-tag"}
		_, err := st.UpdateNote(old.ID, NotePatch{Content: &body, Tags: &tags})
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("export blocked editing")
	}
	if _, err := st.CreateNote(NoteInput{Title: "after snapshot", Content: "new"}); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	found := false
	for {
		batch, err := exp.NextBatch(context.Background())
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if len(batch) == 0 || len(batch) > 128 {
			t.Fatalf("batch size %d", len(batch))
		}
		for _, note := range batch {
			if seen[note.ID] {
				t.Fatalf("duplicate %s", note.ID)
			}
			seen[note.ID] = true
			if note.ID == old.ID {
				found = true
				if note.Content != "original" || strings.Join(note.Tags, ",") != "old-tag" {
					t.Fatalf("inconsistent snapshot %+v", note)
				}
			}
		}
	}
	if len(seen) != 261 || !found {
		t.Fatalf("exported %d, found=%v", len(seen), found)
	}
}

func TestExportBatchByteBudgetAndCancellation(t *testing.T) {
	st := newTestStore(t)
	if _, err := st.db.Exec("DELETE FROM notes"); err != nil {
		t.Fatal(err)
	}
	body := strings.Repeat("x", 3<<20)
	for i := 0; i < 4; i++ {
		if _, err := st.db.Exec("INSERT INTO notes(id,title,content,created_at,updated_at) VALUES(?,?,?,?,?)", NewID("n"), "large", body, "", ""); err != nil {
			t.Fatal(err)
		}
	}
	exp, err := st.OpenNoteExport(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer exp.Close()
	batch, err := exp.NextBatch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(batch) != 2 {
		t.Fatalf("byte budget did not bound batch: %d", len(batch))
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := exp.NextBatch(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	if err := exp.Close(); err != nil {
		t.Fatal(err)
	}
	if err := exp.Close(); err != nil {
		t.Fatal(err)
	}
}
