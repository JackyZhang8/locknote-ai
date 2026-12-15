package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"locknote-mcp/internal/textutil"
)

// ListNotes returns notes matching the filter plus the total row count.
func (s *Store) ListNotes(f ListFilter) ([]*Note, int, error) {
	return s.ListNotesContext(context.Background(), f)
}

func (s *Store) ListNotesContext(ctx context.Context, f ListFilter) ([]*Note, int, error) {
	return s.listNotes(ctx, f, 32<<20)
}

func (s *Store) listNotes(ctx context.Context, f ListFilter, bodyBudget int) ([]*Note, int, error) {
	if f.Limit <= 0 {
		f.Limit = 50
	}
	if f.Limit > 500 {
		f.Limit = 500
	}
	f.Offset = max(0, f.Offset)

	where := []string{}
	args := []any{}

	switch f.Scope {
	case "trash":
		where = append(where, "n.deleted_at IS NOT NULL")
	case "pinned":
		where = append(where, "n.deleted_at IS NULL AND n.pinned = 1")
	case "uncategorized":
		where = append(where, "n.deleted_at IS NULL AND n.notebook_id IS NULL")
	case "recent":
		where = append(where, "n.deleted_at IS NULL AND n.updated_at >= ?")
		args = append(args, time.Now().UTC().AddDate(0, 0, -30).Format(time.RFC3339Nano))
	case "ai":
		where = append(where, "n.deleted_at IS NULL AND n.source <> 'web' AND n.source NOT LIKE 'plugin:%'")
	case "notebook":
		where = append(where, "n.deleted_at IS NULL")
		if f.NotebookID != "" {
			where = append(where, "n.notebook_id = ?")
			args = append(args, f.NotebookID)
		} else {
			where = append(where, "n.notebook_id IS NULL")
		}
	case "tag":
		// The tag condition itself is applied below, independently of the scope,
		// so a caller can combine a tag with any scope (all, notebook, trash…).
		where = append(where, "n.deleted_at IS NULL")
	case "source":
		where = append(where, "n.deleted_at IS NULL AND n.source = ?")
		args = append(args, f.Source)
	default:
		where = append(where, "n.deleted_at IS NULL")
	}

	// Resolve the tag name to an id once, then use the reverse inverted index
	// note_tags(tag_id, note_id). The old correlated EXISTS scanned every live
	// note and looked its tags up by note_id (~236ms on 30k notes); this form
	// starts from the single tag and touches only its postings (~2ms).
	if tag := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(f.Tag), "#")); tag != "" {
		where = append(where, `n.id IN (
			SELECT nt.note_id FROM note_tags nt
			WHERE nt.tag_id IN (SELECT id FROM tags WHERE lower(name) = lower(?)))`)
		args = append(args, tag)
	}

	if q := strings.TrimSpace(f.Query); q != "" {
		if s.ftsEnabled && ftsEligible(q) {
			// Trigram phrase == substring match, but served from the keyword
			// index instead of scanning 30k note bodies.
			where = append(where, `n.rowid IN (
				SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)`)
			args = append(args, ftsQuery(q))
		} else {
			// Short Chinese words (< 3 chars) and FTS syntax characters cannot
			// use trigram. tags_text is the materialised comma-separated list,
			// so this no longer needs a correlated EXISTS per row.
			like := "%" + escapeLike(q) + "%"
			where = append(where, `(n.title LIKE ? ESCAPE '\' OR n.content LIKE ? ESCAPE '\' OR n.tags_text LIKE ? ESCAPE '\')`)
			args = append(args, like, like, like)
		}
	}

	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}

	// The count never references notebooks (all predicates are on n), so drop
	// the LEFT JOIN and let SQLite answer it from a covering index alone.
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var total int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM notes n`+clause, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	if f.Offset >= total {
		return []*Note{}, total, nil
	}

	order := "n.updated_at DESC"
	switch f.Sort {
	case "created":
		order = "n.created_at DESC"
	case "title":
		order = "n.title COLLATE NOCASE ASC"
	case "words":
		order = "n.word_count DESC"
	}
	if f.Scope == "trash" {
		order = "n.deleted_at DESC"
	}

	projection := listNoteSelect
	if f.WithBody {
		projection = listBodySelect
	}
	q := pageQuery(projection, clause, order, f.Offset >= 1000)
	args = append(args, f.Limit, f.Offset)

	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	capacity := min(f.Limit, total-f.Offset)
	notes := make([]*Note, 0, capacity)
	ids := make([]string, 0, capacity)
	for rows.Next() {
		var excerpt sql.NullString
		n, err := scanNote(prefixedNoteScanner{rows, &excerpt})
		if err != nil {
			return nil, 0, err
		}
		if f.WithBody {
			bodyBudget -= len(n.Content)
			if bodyBudget < 0 {
				return nil, 0, fmt.Errorf("%w：本页笔记正文过大，请减小分页条数或关闭 withBody", ErrResourceLimit)
			}
		}
		if excerpt.Valid {
			n.Excerpt = excerpt.String
		} else {
			n.Excerpt = textutil.Excerpt(n.Content, 160)
		}
		if !f.WithBody {
			n.Content = ""
		}
		notes = append(notes, n)
		ids = append(ids, n.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	tagMap, err := tagsForNotes(ctx, tx, ids)
	if err != nil {
		return nil, 0, err
	}
	for _, n := range notes {
		if t, ok := tagMap[n.ID]; ok {
			n.Tags = t
		} else {
			n.Tags = []string{}
		}
	}
	return notes, total, nil
}

func pageQuery(projection, clause, order string, deferJoins bool) string {
	sort := " ORDER BY n.pinned DESC, " + order + ", n.rowid ASC"
	page := clause + sort + " LIMIT ? OFFSET ?"
	if deferJoins {
		return projection + " WHERE n.rowid IN (SELECT n.rowid FROM notes n" + page + ")" + sort
	}
	return projection + page
}

// AllLiveNotes returns every non-deleted note with its body and tags, in a
// single scan ordered by creation time. Export used to loop ListNotes with a
// growing OFFSET, which re-scans and re-counts the whole table on every page
// (O(n^2): a 30k-note export effectively never finished). Tags are still
// fetched in bounded batches to keep the IN (...) list small.
func (s *Store) AllLiveNotes() ([]*Note, error) {
	rows, err := s.db.Query(noteSelect + ` WHERE n.deleted_at IS NULL ORDER BY n.created_at, n.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	notes := []*Note{}
	ids := []string{}
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, err
		}
		// Export only needs the raw body; computing an excerpt here would run
		// Plain()'s regex chain over every byte of every note (29 MB on the
		// stress library) for a field the caller never reads.
		notes = append(notes, n)
		ids = append(ids, n.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for start := 0; start < len(ids); start += 400 {
		end := start + 400
		if end > len(ids) {
			end = len(ids)
		}
		tagMap, err := tagsForNotes(context.Background(), s.db, ids[start:end])
		if err != nil {
			return nil, err
		}
		for _, n := range notes[start:end] {
			n.Tags = tagMap[n.ID]
			if n.Tags == nil {
				n.Tags = []string{}
			}
		}
	}
	return notes, nil
}

type contextQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func tagsForNotes(ctx context.Context, db contextQuerier, ids []string) (map[string][]string, error) {
	out := map[string][]string{}
	if len(ids) == 0 {
		return out, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := db.QueryContext(ctx, `SELECT nt.note_id, t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
		WHERE nt.note_id IN (`+placeholders+`) ORDER BY t.name`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = append(out[id], name)
	}
	return out, rows.Err()
}

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}
