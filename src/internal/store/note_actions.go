package store

import (
	"context"
	"database/sql"
	"fmt"
)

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
	return s.ListTrashIDsContext(context.Background())
}

const listTrashSQL = `SELECT id FROM notes WHERE deleted_at IS NOT NULL ORDER BY created_at, id`

func (s *Store) ListTrashIDsContext(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, listTrashSQL)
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
	return s.EmptyTrashOneContext(context.Background(), id)
}

func (s *Store) EmptyTrashOneContext(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, hardDeleteSQL, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// EmptyTrash permanently deletes everything in the trash, one independent
// transaction per note. It intentionally does not wrap the whole batch in a
// single transaction: a long single transaction locks the database, cannot be
// interrupted safely, and rolls back all progress on any error.
func (s *Store) EmptyTrash() (int, error) {
	return s.EmptyTrashContext(context.Background())
}

func (s *Store) EmptyTrashContext(ctx context.Context) (int, error) {
	ids, err := s.ListTrashIDsContext(ctx)
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, id := range ids {
		if err := s.EmptyTrashOneContext(ctx, id); err != nil {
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
	return s.BatchActionContext(context.Background(), ids, action, notebookID)
}

func (s *Store) BatchActionContext(ctx context.Context, ids []string, action, notebookID string) (int, error) {
	if len(ids) > 1000 {
		return 0, fmt.Errorf("%w：一次最多操作 1000 篇笔记", ErrResourceLimit)
	}
	if len(ids) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		var result sql.Result
		switch action {
		case "delete":
			now := nowString()
			result, err = tx.ExecContext(ctx, softDeleteSQL, now, now, id)
		case "restore":
			result, err = tx.ExecContext(ctx, restoreSQL, nowString(), id)
		case "purge":
			result, err = tx.ExecContext(ctx, hardDeleteSQL, id)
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
	return len(seen), nil
}
