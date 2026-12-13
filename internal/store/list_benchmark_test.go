package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func TestSummaryProjectionDoesNotTransferLargeBody(t *testing.T) {
	st := newCleanV3Store(t)
	note, err := st.CreateNote(NoteInput{Title: "large", Content: "# Heading\n" + strings.Repeat("long line\n", 8192)})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := st.db.Query(listNoteSelect+" WHERE n.id=?", note.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatal("missing projection", rows.Err())
	}
	var excerpt sql.NullString
	result, err := scanNote(prefixedNoteScanner{rows, &excerpt})
	if err != nil {
		t.Fatal(err)
	}
	if !excerpt.Valid || excerpt.String != note.Excerpt || len(result.Content) != 0 {
		t.Fatalf("excerpt valid=%v, transferred body bytes=%d", excerpt.Valid, len(result.Content))
	}
}

func BenchmarkNoteSummaryPage(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "summary.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = st.Close() })
	if _, err := st.db.Exec("DELETE FROM notes"); err != nil {
		b.Fatal(err)
	}
	body := strings.Repeat("## Section\n**bold** and [link](https://example.test) 正文\n", 256)
	for index := range 40 {
		if _, err := st.CreateNote(NoteInput{Title: fmt.Sprintf("benchmarker %02d", index), Content: body}); err != nil {
			b.Fatal(err)
		}
	}
	for _, mode := range []string{"cached", "fallback"} {
		if mode == "fallback" {
			if _, err := st.db.Exec("DELETE FROM note_excerpts"); err != nil {
				b.Fatal(err)
			}
		}
		for _, scenario := range []struct{ name, query string }{{"list", ""}, {"search", "benchmarker"}} {
			b.Run(mode+"/"+scenario.name, func(b *testing.B) {
				filter := ListFilter{Limit: 40, Query: scenario.query}
				b.ReportAllocs()
				for b.Loop() {
					notes, _, err := st.ListNotes(filter)
					if err != nil || len(notes) != 40 {
						b.Fatal(len(notes), err)
					}
					for _, note := range notes {
						if note.Content != "" || !strings.HasPrefix(note.Excerpt, "Section bold and link") {
							b.Fatal("summary mismatch", note.ID)
						}
					}
				}
			})
		}
	}
}
