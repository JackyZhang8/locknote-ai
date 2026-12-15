package store

import (
	"database/sql"
	"fmt"
	"strings"

	"locknote-mcp/internal/textutil"
)

const noteMetadata = `, COALESCE(n.notebook_id, ''), COALESCE(nb.name, ''),
       n.pinned, n.source, n.author, n.external_id, n.version, n.word_count,
       n.created_at, n.updated_at, COALESCE(n.deleted_at, '')
FROM notes n LEFT JOIN notebooks nb ON nb.id = n.notebook_id`

const noteSelect = `SELECT n.id, n.title, n.content` + noteMetadata
const excerptJoin = ` LEFT JOIN note_excerpts e ON e.note_id=n.id`
const listNoteSelect = `SELECT e.excerpt, n.id, n.title, CASE WHEN e.excerpt IS NULL THEN n.content ELSE '' END` + noteMetadata + excerptJoin
const listBodySelect = `SELECT e.excerpt, n.id, n.title, n.content` + noteMetadata + excerptJoin

// GetNote loads one note (including soft-deleted ones) with tags.
func (s *Store) GetNote(id string) (*Note, error) {
	return readNote(s.db, id)
}

type noteReader interface {
	QueryRow(string, ...any) *sql.Row
	Query(string, ...any) (*sql.Rows, error)
}

func readNote(db noteReader, id string) (*Note, error) {
	row := db.QueryRow(noteSelect+` WHERE n.id = ?`, id)
	n, err := scanNote(row)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	tags, err := noteTags(db, n.ID)
	if err != nil {
		return nil, err
	}
	n.Tags = tags
	n.Excerpt = textutil.Excerpt(n.Content, 160)
	return n, nil
}

// FindNoteByTitle looks a note up by title (optionally scoped to a notebook).
func (s *Store) FindNoteByTitle(title, notebook string) (*Note, error) {
	return findNoteByTitle(s.db, title, notebook)
}
func findNoteByTitle(db noteReader, title, notebook string) (*Note, error) {
	q := noteSelect + ` WHERE n.deleted_at IS NULL AND lower(n.title) = lower(?)
		AND (? = '' OR COALESCE(nb.name, '') = ?) ORDER BY n.updated_at DESC LIMIT 1`
	row := db.QueryRow(q, strings.TrimSpace(title), strings.TrimSpace(notebook), strings.TrimSpace(notebook))
	n, err := scanNote(row)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	tags, err := noteTags(db, n.ID)
	if err != nil {
		return nil, err
	}
	n.Tags = tags
	n.Excerpt = textutil.Excerpt(n.Content, 160)
	return n, nil
}

func findExisting(db noteReader, in NoteInput) (*Note, error) {
	if strings.TrimSpace(in.ExternalID) != "" {
		var id string
		var count int
		err := db.QueryRow(`SELECT COALESCE(MIN(id), ''), COUNT(*) FROM notes WHERE external_id = ? AND deleted_at IS NULL`, in.ExternalID).Scan(&id, &count)
		if err != nil {
			return nil, err
		}
		if count == 0 {
			return nil, nil
		}
		if count > 1 {
			return nil, fmt.Errorf("外部 ID 对应多篇笔记，请先处理重复记录")
		}
		return readNote(db, id)
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = textutil.Title(in.Content)
	}
	if title == "" {
		return nil, nil
	}
	q := `SELECT n.id FROM notes n LEFT JOIN notebooks nb ON nb.id = n.notebook_id
	      WHERE n.deleted_at IS NULL AND lower(n.title) = lower(?)
	      AND CASE WHEN ? <> '' THEN n.notebook_id = ? ELSE lower(COALESCE(nb.name, '')) = lower(?) END
	      ORDER BY n.updated_at DESC LIMIT 1`
	var id string
	err := db.QueryRow(q, title, in.NotebookID, in.NotebookID, strings.TrimSpace(in.Notebook)).Scan(&id)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return readNote(db, id)
}

type noteScanner interface{ Scan(...any) error }

type prefixedNoteScanner struct {
	rows   *sql.Rows
	prefix any
}

func (scanner prefixedNoteScanner) Scan(dest ...any) error {
	return scanner.rows.Scan(append([]any{scanner.prefix}, dest...)...)
}

func scanNote(sc noteScanner) (*Note, error) {
	var n Note
	var notebookID, notebookName, author, externalID, createdAt, updatedAt, deletedAt string
	var pinned int
	if err := sc.Scan(&n.ID, &n.Title, &n.Content, &notebookID, &notebookName,
		&pinned, &n.Source, &author, &externalID, &n.Version, &n.WordCount,
		&createdAt, &updatedAt, &deletedAt); err != nil {
		return nil, err
	}
	n.NotebookID = notebookID
	n.NotebookName = notebookName
	n.Pinned = pinned == 1
	n.Author = author
	n.ExternalID = externalID
	n.CreatedAt = parseTime(createdAt)
	n.UpdatedAt = parseTime(updatedAt)
	if deletedAt != "" {
		ts := parseTime(deletedAt)
		n.DeletedAt = &ts
	}
	if n.Tags == nil {
		n.Tags = []string{}
	}
	return &n, nil
}

func noteTags(db noteReader, noteID string) ([]string, error) {
	rows, err := db.Query(`SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
		WHERE nt.note_id = ? ORDER BY t.name`, noteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}
