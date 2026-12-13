package store

import (
	"context"
	"database/sql"
	"fmt"
)

type ImportCounts struct{ Created, Updated, Skipped int }

func (s *Store) ImportBatch(ctx context.Context, inputs []NoteInput, mode string) (ImportCounts, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ImportCounts{}, err
	}
	defer tx.Rollback()
	var counts ImportCounts
	for index, input := range inputs {
		if err := ctx.Err(); err != nil {
			return ImportCounts{}, err
		}
		_, created, skipped, err := importNote(tx, input, mode)
		if err != nil {
			return ImportCounts{}, fmt.Errorf("整批导入已回滚，第 %d 篇失败：%w", index+1, err)
		}
		switch {
		case skipped:
			counts.Skipped++
		case created:
			counts.Created++
		default:
			counts.Updated++
		}
	}
	if err := tx.Commit(); err != nil {
		return ImportCounts{}, err
	}
	return counts, nil
}

// ImportNote keeps duplicate decisions within the persistence layer.
func (s *Store) ImportNote(in NoteInput, mode string) (*Note, bool, bool, error) {
	return s.ImportNoteContext(context.Background(), in, mode)
}

func (s *Store) ImportNoteContext(ctx context.Context, in NoteInput, mode string) (*Note, bool, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, false, err
	}
	defer tx.Rollback()
	note, created, skipped, err := importNote(tx, in, mode)
	if err != nil || skipped {
		return note, created, skipped, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, false, err
	}
	return note, created, skipped, nil
}

func importNote(tx *sql.Tx, in NoteInput, mode string) (*Note, bool, bool, error) {
	existing, err := findExisting(tx, in)
	if err != nil {
		return nil, false, false, err
	}
	if existing == nil || mode == "copy" {
		n, err := createNote(tx, in)
		if err != nil {
			return nil, false, false, err
		}
		return n, true, false, nil
	}
	if existing.Content == in.Content || mode != "replace" {
		return existing, false, true, nil
	}
	n, err := updateNote(tx, existing.ID, NotePatch{Title: &in.Title, Content: &in.Content, Tags: &in.Tags, Notebook: &in.Notebook, Source: "import", ForceRevision: true})
	if err != nil {
		return nil, false, false, err
	}
	return n, false, false, nil
}

// DiscardPlaceholder refuses to delete a named, edited, tagged or pinned note.
func (s *Store) DiscardPlaceholder(id string) error {
	_, err := s.db.Exec(`DELETE FROM notes WHERE id=? AND title='未命名笔记' AND trim(content)='' AND version=1 AND pinned=0 AND source='web' AND deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM note_tags WHERE note_id=notes.id) AND NOT EXISTS(SELECT 1 FROM note_revisions WHERE note_id=notes.id)`, id)
	return err
}
