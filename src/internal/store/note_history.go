package store

import (
	"database/sql"
	"strings"
	"time"

	"locknote-mcp/internal/textutil"
)

// Revision is a stored historical version of a note.
type Revision struct {
	ID        string    `json:"id"`
	NoteID    string    `json:"noteId"`
	Title     string    `json:"title"`
	Version   int       `json:"version"`
	Source    string    `json:"source"`
	CreatedAt time.Time `json:"createdAt"`
	Words     int       `json:"words"`
}

func recordPreviousRevision(tx *sql.Tx, cur *Note, patch NotePatch, source, now string) error {
	id := cur.ID
	var previousID, previousTime, previousSource string
	historyErr := tx.QueryRow(`SELECT id,created_at,source FROM note_revisions WHERE note_id=? ORDER BY version DESC, created_at DESC, id DESC LIMIT 1`, id).Scan(&previousID, &previousTime, &previousSource)
	if historyErr != nil && historyErr != sql.ErrNoRows {
		return historyErr
	}
	elapsed := parseTime(now).Sub(parseTime(previousTime))
	coalesce := historyErr == nil && !patch.ForceRevision && patch.Source == "web" && cur.Source == "web" &&
		previousSource == "web" && elapsed >= 0 && elapsed < 30*time.Second
	if !coalesce {
		if _, err := tx.Exec(
			`INSERT INTO note_revisions (id, note_id, title, content, source, version, created_at)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT EXISTS (
			   SELECT 1 FROM note_revisions WHERE id=?8 AND note_id=?2 AND title=?3 AND content=?4
			 )`,
			NewID("rev"), id, cur.Title, cur.Content, source, cur.Version, now, previousID,
		); err != nil {
			return err
		}
	}
	return pruneRevisions(tx, id, 32<<20)
}

func pruneRevisions(tx *sql.Tx, noteID string, budget int) error {
	_, err := tx.Exec(`WITH ranked AS (
   SELECT id, row_number() OVER newest AS position,
          sum(octet_length(title) + octet_length(content)) OVER newest AS used
   FROM note_revisions WHERE note_id = ?
   WINDOW newest AS (ORDER BY version DESC, created_at DESC, id DESC)
 ) DELETE FROM note_revisions WHERE id IN (
   SELECT id FROM ranked WHERE position > 20 OR (position > 1 AND used > ?)
 )`, noteID, budget)
	return err
}

const revisionListSQL = `SELECT id, note_id, title, content, source, version, created_at
 FROM note_revisions WHERE note_id = ? ORDER BY version DESC, created_at DESC, id DESC LIMIT ?`

// Revisions lists stored versions for a note, newest first.
func (s *Store) Revisions(noteID string, limit int) ([]Revision, error) {
	if limit <= 0 {
		limit = 20
	}
	rows, err := s.db.Query(revisionListSQL, noteID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Revision{}
	for rows.Next() {
		var r Revision
		var content, created string
		if err := rows.Scan(&r.ID, &r.NoteID, &r.Title, &content, &r.Source, &r.Version, &created); err != nil {
			return nil, err
		}
		r.CreatedAt = parseTime(created)
		r.Words = textutil.WordCount(content)
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetRevision returns the full body of a stored revision.
func (s *Store) GetRevision(id string) (*Revision, string, error) {
	var r Revision
	var content, created string
	err := s.db.QueryRow(`SELECT id, note_id, title, content, source, version, created_at
		FROM note_revisions WHERE id = ?`, id).
		Scan(&r.ID, &r.NoteID, &r.Title, &content, &r.Source, &r.Version, &created)
	if err == sql.ErrNoRows {
		return nil, "", ErrNotFound
	}
	if err != nil {
		return nil, "", err
	}
	r.CreatedAt = parseTime(created)
	r.Words = textutil.WordCount(content)
	return &r, content, nil
}

// Empty placeholders are not useful recovery points. Raw content is checked
// rather than word count: diagrams, images and code may have zero prose words.
func emptyPlaceholder(title, content string) bool {
	title = strings.TrimSpace(title)
	return (title == "" || title == "未命名笔记") && strings.TrimSpace(content) == ""
}
