package store

import (
	"context"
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
		var previousTitle, previousBody, previousTime, previousSource string
		historyErr := tx.QueryRow(`SELECT title,content,created_at,source FROM note_revisions WHERE note_id=? ORDER BY version DESC, created_at DESC, id DESC LIMIT 1`, id).Scan(&previousTitle, &previousBody, &previousTime, &previousSource)
		if historyErr != nil && historyErr != sql.ErrNoRows {
			return nil, historyErr
		}
		duplicate := historyErr == nil && previousTitle == cur.Title && previousBody == cur.Content
		coalesce := historyErr == nil && p.Source == "web" && previousSource == "web" && time.Since(parseTime(previousTime)) < 30*time.Second
		if !duplicate && (!coalesce || p.ForceRevision) {
			if _, err := tx.Exec(
				`INSERT INTO note_revisions (id, note_id, title, content, source, version, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				NewID("rev"), id, cur.Title, cur.Content, source, cur.Version, now,
			); err != nil {
				return nil, err
			}
		}
		if err := pruneRevisions(tx, id, 32<<20); err != nil {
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

// ---------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------

const noteMetadata = `, COALESCE(n.notebook_id, ''), COALESCE(nb.name, ''),
       n.pinned, n.source, n.author, n.external_id, n.version, n.word_count,
       n.created_at, n.updated_at, COALESCE(n.deleted_at, '')
FROM notes n LEFT JOIN notebooks nb ON nb.id = n.notebook_id`

const noteSelect = `SELECT n.id, n.title, n.content` + noteMetadata
const listNoteSelect = `SELECT e.excerpt, n.id, n.title, CASE WHEN e.excerpt IS NULL THEN n.content ELSE '' END` + noteMetadata + ` LEFT JOIN note_excerpts e ON e.note_id=n.id`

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

// ListNotes returns notes matching the filter plus the total row count.
func (s *Store) ListNotes(f ListFilter) ([]*Note, int, error) {
	return s.ListNotesContext(context.Background(), f)
}

func (s *Store) ListNotesContext(ctx context.Context, f ListFilter) ([]*Note, int, error) {
	if f.Limit <= 0 {
		f.Limit = 50
	}
	if f.Limit > 500 {
		f.Limit = 500
	}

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
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM notes n`+clause, args...).Scan(&total); err != nil {
		return nil, 0, err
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
		projection = noteSelect
	}
	q := projection + clause + " ORDER BY n.pinned DESC, " + order + " LIMIT ? OFFSET ?"
	args = append(args, f.Limit, f.Offset)

	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	notes := []*Note{}
	ids := []string{}
	for rows.Next() {
		var excerpt sql.NullString
		var scanner noteScanner = rows
		if !f.WithBody {
			scanner = prefixedNoteScanner{rows, &excerpt}
		}
		n, err := scanNote(scanner)
		if err != nil {
			return nil, 0, err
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

	tagMap, err := s.tagsForNotes(ctx, ids)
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
		tagMap, err := s.tagsForNotes(context.Background(), ids[start:end])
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

// ---------------------------------------------------------------------------
// mutations
// ---------------------------------------------------------------------------

// SoftDelete moves a note to the trash.
func (s *Store) SoftDelete(id string) error {
	now := nowString()
	return execOne(s.db, softDeleteSQL, now, now, id)
}

// Restore brings a note back from the trash.
func (s *Store) Restore(id string) error {
	return execOne(s.db, restoreSQL, nowString(), id)
}

// HardDelete removes a note permanently.
func (s *Store) HardDelete(id string) error {
	return execOne(s.db, hardDeleteSQL, id)
}

const hardDeleteSQL = `DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL`

func execOne(db interface {
	Exec(string, ...any) (sql.Result, error)
}, query string, args ...any) error {
	res, err := db.Exec(query, args...)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ListTrashIDs returns the ids of soft-deleted notes in a stable order. The
// streamed "empty trash" endpoint uses it to report a truthful total before
// deleting anything.
func (s *Store) ListTrashIDs() ([]string, error) {
	rows, err := s.db.Query(`SELECT id FROM notes WHERE deleted_at IS NOT NULL ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// EmptyTrashOne permanently deletes ONE trashed note in its own transaction.
// The FK cascades (note_tags / note_revisions) and the v3 materialised-column
// triggers all run inside that same transaction, so one note's related rows
// are atomic while the batch as a whole is not. A cancelled batch therefore
// never leaves a half-deleted note behind, and notes already committed stay
// deleted. The deleted_at guard makes it impossible to hard-delete a live note
// if a stale id slips in.
func (s *Store) EmptyTrashOne(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.Exec(`DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// EmptyTrash permanently deletes everything in the trash, one independent
// transaction per note. It intentionally does not wrap the whole batch in a
// single transaction: a long single transaction locks the database, cannot be
// interrupted safely, and rolls back all progress on any error.
func (s *Store) EmptyTrash() (int, error) {
	ids, err := s.ListTrashIDs()
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, id := range ids {
		if err := s.EmptyTrashOne(id); err != nil {
			if err == ErrNotFound { // concurrently removed; not a failure
				continue
			}
			return deleted, err
		}
		deleted++
	}
	return deleted, nil
}

// SetPinned pins or unpins a note.
func (s *Store) SetPinned(id string, pinned bool) error {
	_, err := s.UpdateNote(id, NotePatch{Pinned: &pinned})
	return err
}

// MoveNote assigns a note to a notebook (empty notebook means uncategorized).
func (s *Store) MoveNote(id, notebook string) error {
	_, err := s.UpdateNote(id, NotePatch{Notebook: &notebook})
	return err
}

const softDeleteSQL = `UPDATE notes SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND deleted_at IS NULL`
const restoreSQL = `UPDATE notes SET deleted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND deleted_at IS NOT NULL`

// BatchAction applies an action to many notes at once.
func (s *Store) BatchAction(ids []string, action, notebookID string) (int, error) {
	if len(ids) > 1000 {
		return 0, fmt.Errorf("%w：一次最多操作 1000 篇笔记", ErrResourceLimit)
	}
	if len(ids) == 0 {
		return 0, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	for _, id := range ids {
		var result sql.Result
		switch action {
		case "delete":
			now := nowString()
			result, err = tx.Exec(softDeleteSQL, now, now, id)
		case "restore":
			result, err = tx.Exec(restoreSQL, nowString(), id)
		case "purge":
			result, err = tx.Exec(`DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL`, id)
		case "pin", "unpin":
			pinned := action == "pin"
			_, err = updateNote(tx, id, NotePatch{Pinned: &pinned})
		case "move":
			_, err = updateNote(tx, id, NotePatch{NotebookID: &notebookID})
		default:
			return 0, fmt.Errorf("unknown action %q", action)
		}
		if err == nil && result != nil {
			var affected int64
			affected, err = result.RowsAffected()
			if err == nil && affected != 1 {
				err = ErrNotFound
			}
		}
		if err != nil {
			return 0, fmt.Errorf("%s %s: %w", action, id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(ids), nil
}

// ---------------------------------------------------------------------------
// revisions
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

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

func (s *Store) tagsForNotes(ctx context.Context, ids []string) (map[string][]string, error) {
	out := map[string][]string{}
	if len(ids) == 0 {
		return out, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := s.db.QueryContext(ctx, `SELECT nt.note_id, t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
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

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// Empty placeholders are not useful recovery points. Raw content is checked
// rather than word count: diagrams, images and code may have zero prose words.
func emptyPlaceholder(title, content string) bool {
	title = strings.TrimSpace(title)
	return (title == "" || title == "未命名笔记") && strings.TrimSpace(content) == ""
}
