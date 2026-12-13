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
func seedPageRows(tb testing.TB, st *Store, count int) {
	tb.Helper()
	if _, err := st.db.Exec(`WITH RECURSIVE seq(num) AS (VALUES(1) UNION ALL SELECT num+1 FROM seq WHERE num<?)
        INSERT INTO notes(id,title,content,created_at,updated_at) SELECT printf('page%06d',num),'tied','sample','','' FROM seq`, count); err != nil {
		tb.Fatal(err)
	}
}

func TestDeepPageKeepsOrderAndProjection(t *testing.T) {
	st := newCleanV3Store(t)
	seedPageRows(t, st, 1100)
	for _, body := range []bool{false, true} {
		notes, total, err := st.ListNotes(ListFilter{Query: "sample", Offset: 1050, Limit: 15, WithBody: body})
		if err != nil || total != 1100 || len(notes) != 15 {
			t.Fatal(total, err)
		}
		for index, note := range notes {
			if note.ID != fmt.Sprintf("page%06d", 1051+index) || (note.Content == "sample") != body {
				t.Fatal(index, note)
			}
		}
	}
}

func BenchmarkDeepPage(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "deep.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { st.Close() })
	if _, err := st.db.Exec(dropTriggersSQL); err != nil {
		b.Fatal(err)
	}
	seedPageRows(b, st, 30000)
	for _, deferJoins := range []bool{false, true} {
		query := pageQuery(listNoteSelect, " WHERE n.deleted_at IS NULL", "n.updated_at DESC", deferJoins)
		b.Run(fmt.Sprintf("defer-joins-%t", deferJoins), func(b *testing.B) {
			for b.Loop() {
				rows, err := st.db.Query(query, 50, 29000)
				if err != nil {
					b.Fatal(err)
				}
				count := 0
				for rows.Next() {
					count++
				}
				rows.Close()
				if rows.Err() != nil || count != 50 {
					b.Fatal(count, rows.Err())
				}
			}
		})
	}
}
