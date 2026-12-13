package store

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestListBodyBudgetRejectsWholePageWithoutTruncation(t *testing.T) {
	st := newCleanV3Store(t)
	for _, title := range []string{"first", "second"} {
		if _, err := st.CreateNote(NoteInput{Title: title, Content: "笔记"}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	filter := ListFilter{WithBody: true}
	if notes, _, err := st.listNotes(ctx, filter, 11); !errors.Is(err, ErrResourceLimit) || notes != nil {
		t.Fatalf("notes=%v err=%v", notes, err)
	}
	if notes, total, err := st.listNotes(ctx, filter, 12); err != nil || len(notes) != 2 || total != 2 {
		t.Fatal(notes, total, err)
	}
	if notes, _, err := st.listNotes(ctx, ListFilter{}, 0); err != nil || len(notes) != 2 || notes[0].Content != "" {
		t.Fatal(notes, err)
	}
}

func TestImportBatchCancellationAndDuplicateCounts(t *testing.T) {
	st := newTestStore(t)
	inputs := []NoteInput{{Title: "batch-unique", Content: "first"}, {Title: "batch-unique", Content: "second"}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := st.ImportBatch(ctx, inputs, "replace"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	result, err := st.ImportBatch(context.Background(), inputs, "replace")
	if err != nil || result.Created != 1 || result.Updated != 1 {
		t.Fatal(result, err)
	}
}

func TestHistoryKeepsRecoveryPointAcrossClockAndWriterChanges(t *testing.T) {
	for _, source := range []string{"web", "mcp"} {
		t.Run(source, func(t *testing.T) {
			st := newTestStore(t)
			note, err := st.CreateNote(NoteInput{Title: "history", Content: "original"})
			if err != nil {
				t.Fatal(err)
			}
			intermediate, latest := "keep this", "latest"
			if _, err := st.UpdateNote(note.ID, NotePatch{Content: &intermediate, Source: source}); err != nil {
				t.Fatal(err)
			}
			if source == "web" {
				if _, err := st.db.Exec(`UPDATE note_revisions SET created_at='2099-01-01T00:00:00Z' WHERE note_id=?`, note.ID); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := st.UpdateNote(note.ID, NotePatch{Content: &latest, Source: "web"}); err != nil {
				t.Fatal(err)
			}
			revisions, err := st.Revisions(note.ID, 20)
			if err != nil || len(revisions) != 2 || revisions[0].Version != 2 {
				t.Fatalf("revisions=%+v err=%v", revisions, err)
			}
			if _, body, err := st.GetRevision(revisions[0].ID); err != nil || body != intermediate {
				t.Fatal(body, err)
			}
		})
	}
}

func TestNoopAndContinuousHistory(t *testing.T) {
	st := newTestStore(t)
	n, err := st.CreateNote(NoteInput{Title: "Draft", Content: "A"})
	if err != nil {
		t.Fatal(err)
	}
	same, err := st.UpdateNote(n.ID, NotePatch{Content: &n.Content, Source: "web"})
	if err != nil {
		t.Fatal(err)
	}
	if same.Version != n.Version || !same.UpdatedAt.Equal(n.UpdatedAt) {
		t.Fatal("no-op mutated note")
	}
	for _, value := range []string{"B", "C", "D"} {
		if _, err := st.UpdateNote(n.ID, NotePatch{Content: &value, Source: "web"}); err != nil {
			t.Fatal(err)
		}
	}
	history, err := st.Revisions(n.ID, 20)
	if err != nil || len(history) != 1 {
		t.Fatalf("history=%d %v", len(history), err)
	}
}
func TestDraftCleanupGuards(t *testing.T) {
	st := newTestStore(t)
	blank, _ := st.CreateNote(NoteInput{})
	named, _ := st.CreateNote(NoteInput{Title: "Keep me"})
	if err := st.DiscardPlaceholder(blank.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetNote(blank.ID); err != ErrNotFound {
		t.Fatal("blank draft remains")
	}
	st.DiscardPlaceholder(named.ID)
	if _, err := st.GetNote(named.ID); err != nil {
		t.Fatal("named draft deleted")
	}
}
func TestImportDuplicatePolicies(t *testing.T) {
	st := newTestStore(t)
	in := NoteInput{Title: "Import example", Content: "A"}
	original, _, _, err := st.ImportNote(in, "skip")
	if err != nil {
		t.Fatal(err)
	}
	in.Content = "B"
	_, _, skip, err := st.ImportNote(in, "skip")
	if err != nil || !skip {
		t.Fatal("skip failed")
	}
	replaced, created, skip, err := st.ImportNote(in, "replace")
	if err != nil || created || skip || replaced.ID != original.ID || replaced.Content != "B" {
		t.Fatal("replace failed")
	}
	copied, created, _, err := st.ImportNote(in, "copy")
	if err != nil || !created || copied.ID == original.ID {
		t.Fatal("copy failed")
	}
}
func TestCancelledMetadataReadsReleaseConnection(t *testing.T) {
	st := newTestStore(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, stats := st.GetStatsContext(ctx)
	_, tags := st.ListTagsContext(ctx)
	_, books := st.ListNotebooksContext(ctx)
	_, activity := st.ActivityContext(ctx, 10)
	for _, err := range []error{stats, tags, books, activity} {
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("got %v", err)
		}
	}
	if _, err := st.GetStats(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`UPDATE notebooks SET note_count='invalid'`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetStats(); err == nil {
		t.Fatal("partial stats returned as success")
	}
}
func TestConcurrentRevisionKeepsRelationsAndSearchTogether(t *testing.T) {
	first := newCleanV3Store(t)
	second, err := Open(first.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { second.Close() })
	note, err := first.CreateNote(NoteInput{Title: "shared", Content: "originaltext", Tags: []string{"originaltag"}, Notebook: "before"})
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for writer, value := range map[*Store]string{first: "alphaedition", second: "betaedition"} {
		go func() {
			<-start
			tags := []string{value}
			_, err := writer.UpdateNote(note.ID, NotePatch{ExpectedVersion: &note.Version, Content: &value, Tags: &tags, Notebook: &value})
			results <- err
		}()
	}
	close(start)
	left, right := <-results, <-results
	if !((left == nil && errors.Is(right, ErrVersionConflict)) || (right == nil && errors.Is(left, ErrVersionConflict))) {
		t.Fatalf("write results: %v, %v", left, right)
	}
	current, err := second.GetNote(note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.Version != note.Version+1 || current.NotebookName != current.Content || len(current.Tags) != 1 || current.Tags[0] != current.Content {
		t.Fatalf("mixed revision: %+v", current)
	}
	for _, query := range []string{"originaltext", "originaltag", "alphaedition", "betaedition"} {
		_, total, err := first.ListNotes(ListFilter{Query: query})
		if err != nil || (query == current.Content && total != 1) || (query != current.Content && total != 0) {
			t.Fatalf("query=%s total=%d err=%v", query, total, err)
		}
	}
	if err := first.CheckDatabase(); err != nil {
		t.Fatal(err)
	}
}
func TestPageTagsUsePinnedSnapshot(t *testing.T) {
	reader := newTestStore(t)
	writer, err := Open(reader.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { writer.Close() })
	note, err := writer.CreateNote(NoteInput{Title: "snapshot", Tags: []string{"before"}})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	tx, err := reader.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRow(`SELECT version FROM notes WHERE id=?`, note.ID).Scan(&version); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.UpdateNote(note.ID, NotePatch{Tags: &[]string{"after"}}); err != nil {
		t.Fatal(err)
	}
	tags, err := tagsForNotes(ctx, tx, []string{note.ID})
	if err != nil || len(tags[note.ID]) != 1 || tags[note.ID][0] != "before" {
		t.Fatal(tags, err)
	}
}
func TestStatsGroupsUsePinnedSnapshot(t *testing.T) {
	reader := newTestStore(t)
	writer, err := Open(reader.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { writer.Close() })
	ctx := context.Background()
	tx, err := reader.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var before int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM notes`).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.CreateNote(NoteInput{Title: "late", Notebook: "late", Source: "late"}); err != nil {
		t.Fatal(err)
	}
	stats, err := readStats(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	for _, groups := range [][]CountItem{stats.ByNotebook, stats.BySource} {
		total := 0
		for _, group := range groups {
			total += group.Count
		}
		if total != before || stats.Notes != before {
			t.Fatal(stats)
		}
	}
}
func TestSnapshotsDuringRepeatedWrites(t *testing.T) {
	reader := newCleanV3Store(t)
	writer, err := Open(reader.Path())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { writer.Close() })
	note, err := writer.CreateNote(NoteInput{Title: "snapshot", Content: "one", Tags: []string{"one"}, Notebook: "one"})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		for index := range 40 {
			value := []string{"two", "one"}[index%2]
			if _, err := writer.UpdateNote(note.ID, NotePatch{Content: &value, Notebook: &value, Tags: &[]string{value}}); err != nil {
				done <- err
				return
			}
		}
		done <- nil
	}()
	for range 60 {
		notes, total, err := reader.ListNotes(ListFilter{WithBody: true})
		if err != nil || total != 1 || len(notes) != 1 {
			t.Fatal(total, err)
		}
		current := notes[0]
		if len(current.Tags) != 1 || current.Tags[0] != current.Content || current.NotebookName != current.Content {
			t.Fatalf("mixed snapshot: %+v", current)
		}
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := reader.CheckDatabase(); err != nil {
		t.Fatal(err)
	}
}

func TestCancelledPageReleasesSnapshot(t *testing.T) {
	st := newTestStore(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := st.ListNotesContext(ctx, ListFilter{}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, _, err := st.listNotes(context.Background(), ListFilter{WithBody: true}, 1); !errors.Is(err, ErrResourceLimit) {
		t.Fatal(err)
	}
	if st.db.Stats().InUse != 0 {
		t.Fatal("snapshot retained after failure")
	}
	if _, err := st.CreateNote(NoteInput{Title: "after error"}); err != nil {
		t.Fatal(err)
	}
}
