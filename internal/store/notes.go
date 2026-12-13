package store

import (
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"time"

	"locknote-mcp/internal/textutil"
)

// Note is a single note. Content is Markdown.
type Note struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	Content      string     `json:"content"`
	NotebookID   string     `json:"notebookId,omitempty"`
	NotebookName string     `json:"notebook,omitempty"`
	Pinned       bool       `json:"pinned"`
	Source       string     `json:"source"`
	Author       string     `json:"author,omitempty"`
	ExternalID   string     `json:"externalId,omitempty"`
	Version      int        `json:"version"`
	WordCount    int        `json:"wordCount"`
	Tags         []string   `json:"tags"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
	DeletedAt    *time.Time `json:"deletedAt,omitempty"`
	Excerpt      string     `json:"excerpt,omitempty"`
}

// NoteInput is the payload used to create or update a note. Zero values mean
// "not provided" for pointers and empty strings for the rest.
type NoteInput struct {
	Title      string   `json:"title"`
	Content    string   `json:"content"`
	Notebook   string   `json:"notebook"`   // notebook name, created on demand
	NotebookID string   `json:"notebookId"` // alternative to Notebook
	Tags       []string `json:"tags"`
	Pinned     *bool    `json:"pinned"`
	Source     string   `json:"source"`
	Author     string   `json:"author"`
	ExternalID string   `json:"externalId"`
	// IfExists controls upsert behaviour when ExternalID or Title matches an
	// existing note: "append" (default), "replace" or "skip".
	IfExists string `json:"ifExists"`
}

// ListFilter describes a note query.
type ListFilter struct {
	Scope      string // all | pinned | uncategorized | recent | trash | notebook | tag | source
	NotebookID string
	Tag        string // applies on top of Scope, case-insensitively
	Source     string
	Query      string
	Sort       string // updated | created | title
	Limit      int
	Offset     int
	WithBody   bool
}

// ---------------------------------------------------------------------------
// create / update
// ---------------------------------------------------------------------------

// CreateNote inserts a note, creating the notebook and tags on demand.
func (s *Store) CreateNote(in NoteInput) (*Note, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	note, err := createNote(tx, in)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return note, nil
}

const MaxNoteBytes = 10 << 20

func createNote(tx *sql.Tx, in NoteInput) (*Note, error) {
	if len(in.Content) > MaxNoteBytes {
		return nil, fmt.Errorf("%w：笔记正文最多 10 MiB", ErrResourceLimit)
	}
	source := in.Source
	if source == "" {
		source = "web"
	}
	title := strings.TrimSpace(in.Title)
	content := in.Content
	if title == "" {
		title = textutil.Title(content)
	}
	if title == "" {
		title = "未命名笔记"
	}

	// A note saved into a notebook name that does not exist yet must create it.
	// Passing create=false here silently dropped such notes into "未分类" and,
	// worse, broke UpsertNote's title+notebook idempotency (the second save no
	// longer matched the first note's notebook, so it created a duplicate).
	// MoveNote validates the note id before it calls resolveNotebook with
	// create=true, so this does not reintroduce ghost notebooks.
	nbID, nbName, err := resolveNotebook(tx, in.NotebookID, in.Notebook, true)
	if err != nil {
		return nil, err
	}

	now := nowString()
	note := &Note{
		ID:           NewID("note"),
		Title:        title,
		Content:      content,
		NotebookID:   nbID,
		NotebookName: nbName,
		Pinned:       in.Pinned != nil && *in.Pinned,
		Source:       source,
		Author:       in.Author,
		ExternalID:   in.ExternalID,
		Version:      1,
		WordCount:    textutil.WordCount(content),
		CreatedAt:    parseTime(now),
		UpdatedAt:    parseTime(now),
	}
	if _, err := tx.Exec(
		`INSERT INTO notes (id, title, content, notebook_id, pinned, source, author, external_id,
		                    version, word_count, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		note.ID, note.Title, note.Content, nullString(&note.NotebookID),
		boolInt(note.Pinned), note.Source, note.Author, note.ExternalID,
		note.Version, note.WordCount, now, now,
	); err != nil {
		return nil, fmt.Errorf("create note: %w", err)
	}

	tags, err := syncTags(tx, note.ID, in.Tags)
	if err != nil {
		return nil, err
	}
	note.Tags = tags

	if !emptyPlaceholder(note.Title, note.Content) {
		if _, err := tx.Exec(
			`INSERT INTO note_revisions (id, note_id, title, content, source, version, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			NewID("rev"), note.ID, note.Title, note.Content, note.Source, 1, now,
		); err != nil {
			return nil, err
		}
	}
	note.Excerpt = textutil.Excerpt(note.Content, 160)
	return note, cacheExcerpt(tx, note)
}

func cacheExcerpt(tx *sql.Tx, note *Note) error {
	_, err := tx.Exec(`INSERT OR REPLACE INTO note_excerpts(note_id,excerpt) VALUES(?,?)`, note.ID, note.Excerpt)
	return err
}

// NotePatch is a partial update. nil fields are left untouched.
type NotePatch struct {
	appendMarkdown  *string
	ExpectedVersion *int      `json:"expectedVersion,omitempty"`
	ForceRevision   bool      `json:"-"`
	Title           *string   `json:"title"`
	Content         *string   `json:"content"`
	Notebook        *string   `json:"notebook"`
	NotebookID      *string   `json:"notebookId"`
	Tags            *[]string `json:"tags"`
	Pinned          *bool     `json:"pinned"`
	Source          string    `json:"source"`
}

// UpdateNote applies a patch and stores a revision of the previous content.
func (s *Store) UpdateNote(id string, p NotePatch) (*Note, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	updated, err := updateNote(tx, id, p)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return updated, nil
}

func updateNote(tx *sql.Tx, id string, p NotePatch) (*Note, error) {
	cur, err := readNote(tx, id)
	if err != nil {
		return nil, err
	}

	if p.ExpectedVersion != nil && (*p.ExpectedVersion != cur.Version || cur.DeletedAt != nil) {
		return nil, ErrVersionConflict
	}
	title := cur.Title
	content := cur.Content
	pinned := cur.Pinned
	nbID := cur.NotebookID
	source := p.Source
	if source == "" {
		source = cur.Source
	}

	if p.Title != nil {
		title = strings.TrimSpace(*p.Title)
	}
	if p.Content != nil {
		content = *p.Content
	}
	if p.appendMarkdown != nil {
		content = strings.TrimLeft(*p.appendMarkdown, "\n")
		if body := strings.TrimRight(cur.Content, "\n"); body != "" {
			content = body + "\n\n" + content
		}
		if p.Tags != nil {
			merged := append(cur.Tags, *p.Tags...)
			p.Tags = &merged
		}
	}
	if len(content) > MaxNoteBytes && content != cur.Content {
		return nil, fmt.Errorf("%w：笔记正文最多 10 MiB", ErrResourceLimit)
	}
	if p.Pinned != nil {
		pinned = *p.Pinned
	}
	if p.NotebookID != nil || p.Notebook != nil {
		name := ""
		if p.Notebook != nil {
			name = *p.Notebook
		}
		nb, _, err := resolveNotebook(tx, deref(p.NotebookID), name, true)
		if err != nil {
			return nil, err
		}
		nbID = nb
	}
	if title == "" {
		title = textutil.Title(content)
	}
	if title == "" {
		title = "未命名笔记"
	}

	if title == cur.Title && content == cur.Content && pinned == cur.Pinned && nbID == cur.NotebookID {
		sameTags := p.Tags == nil
		if p.Tags != nil {
			left := append([]string{}, cur.Tags...)
			right := []string{}
			seen := map[string]bool{}
			for _, tag := range *p.Tags {
				tag = strings.TrimSpace(tag)
				if tag != "" && !seen[tag] {
					right = append(right, tag)
					seen[tag] = true
				}
			}
			sort.Strings(left)
			sort.Strings(right)
			sameTags = strings.Join(left, "\x00") == strings.Join(right, "\x00")
		}
		if sameTags {
			return cur, nil
		}
	}

	now := nowString()
	version := cur.Version + 1
	query := `UPDATE notes SET title = ?, content = ?, notebook_id = ?, pinned = ?, source = ?,
		        version = ?, word_count = ?, updated_at = ?
		 WHERE id = ?`
	args := []any{title, content, nullString(&nbID), boolInt(pinned), source,
		version, textutil.WordCount(content), now, id}
	if p.ExpectedVersion != nil {
		query += " AND version = ? AND deleted_at IS NULL"
		args = append(args, *p.ExpectedVersion)
	}
	result, err := tx.Exec(query, args...)
	if err != nil {
		return nil, fmt.Errorf("update note: %w", err)
	}
	if p.ExpectedVersion != nil {
		affected, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if affected != 1 {
			return nil, ErrVersionConflict
		}
	}

	// Only record a revision when the text actually changed; pinning or moving
	// a note should not flood the history.
	if (content != cur.Content || title != cur.Title) && !emptyPlaceholder(cur.Title, cur.Content) {
		if err := recordPreviousRevision(tx, cur, p, source, now); err != nil {
			return nil, err
		}
	}
	if p.Tags != nil {
		if _, err := syncTags(tx, id, *p.Tags); err != nil {
			return nil, err
		}
	}
	note, err := readNote(tx, id)
	if err != nil {
		return nil, err
	}
	return note, cacheExcerpt(tx, note)
}

// AppendToNote appends Markdown to an existing note, separated by a blank line.
func (s *Store) AppendToNote(id, markdown string) (*Note, error) {
	return s.UpdateNote(id, NotePatch{appendMarkdown: &markdown})
}

// UpsertNote implements the "save a document from an agent" flow: if a note
// with the same ExternalID exists (or same title inside the same notebook), the
// content is appended (default) or replaced instead of duplicating it.
func (s *Store) UpsertNote(in NoteInput) (*Note, bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	note, created, err := upsertNote(tx, in)
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return note, created, nil
}

func upsertNote(tx *sql.Tx, in NoteInput) (*Note, bool, error) {
	existing, err := findExisting(tx, in)
	if err != nil {
		return nil, false, err
	}
	if existing == nil {
		n, err := createNote(tx, in)
		return n, true, err
	}

	mode := strings.ToLower(strings.TrimSpace(in.IfExists))
	switch mode {
	case "skip":
		return existing, false, nil
	case "replace":
		p := NotePatch{Content: &in.Content, Source: in.Source}
		if strings.TrimSpace(in.Title) != "" {
			t := strings.TrimSpace(in.Title)
			p.Title = &t
		}
		if in.NotebookID != "" {
			p.NotebookID = &in.NotebookID
		} else if in.Notebook != "" {
			p.Notebook = &in.Notebook
		}
		if len(in.Tags) > 0 {
			tags := in.Tags
			p.Tags = &tags
		}
		n, err := updateNote(tx, existing.ID, p)
		return n, false, err
	default:
		patch := NotePatch{appendMarkdown: &in.Content, Source: in.Source}
		if len(in.Tags) > 0 {
			patch.Tags = &in.Tags
		}
		n, err := updateNote(tx, existing.ID, patch)
		return n, false, err
	}
}

func syncTags(tx *sql.Tx, noteID string, names []string) ([]string, error) {
	names = sortedUnique(names)
	if len(names) > 100 {
		return nil, fmt.Errorf("%w：每篇最多 100 个标签", ErrResourceLimit)
	}
	if _, err := tx.Exec(`DELETE FROM note_tags WHERE note_id = ?`, noteID); err != nil {
		return nil, err
	}
	for _, name := range names {
		tagID, err := ensureTag(tx, name)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)`, noteID, tagID); err != nil {
			return nil, err
		}
	}
	sort.Strings(names)
	return names, nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
