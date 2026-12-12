package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"time"
)

var ErrRequestMismatch = errors.New("request_id 已用于不同的操作或参数")

type NoteWriter interface {
	GetNote(string) (*Note, error)
	FindNoteByTitle(string, string) (*Note, error)
	GetSetting(string, string) string
	UpdateNote(string, NotePatch) (*Note, error)
	UpsertNote(NoteInput) (*Note, bool, error)
	AppendToNote(string, string) (*Note, error)
	MoveNote(string, string) error
	SoftDelete(string) error
	HardDelete(string) error
	Restore(string) error
}

type receiptWriter struct{ tx *sql.Tx }

func (writer receiptWriter) GetNote(id string) (*Note, error) { return readNote(writer.tx, id) }
func (writer receiptWriter) FindNoteByTitle(title, notebook string) (*Note, error) {
	return findNoteByTitle(writer.tx, title, notebook)
}
func (writer receiptWriter) GetSetting(key, fallback string) string {
	return getSetting(writer.tx, key, fallback)
}
func (writer receiptWriter) UpdateNote(id string, patch NotePatch) (*Note, error) {
	return updateNote(writer.tx, id, patch)
}
func (writer receiptWriter) UpsertNote(input NoteInput) (*Note, bool, error) {
	return upsertNote(writer.tx, input)
}
func (writer receiptWriter) AppendToNote(id, body string) (*Note, error) {
	return writer.UpdateNote(id, NotePatch{appendMarkdown: &body})
}
func (writer receiptWriter) MoveNote(id, notebook string) error {
	_, err := writer.UpdateNote(id, NotePatch{Notebook: &notebook})
	return err
}
func (writer receiptWriter) SoftDelete(id string) error {
	now := nowString()
	return execOne(writer.tx, softDeleteSQL, now, now, id)
}
func (writer receiptWriter) HardDelete(id string) error { return execOne(writer.tx, hardDeleteSQL, id) }
func (writer receiptWriter) Restore(id string) error {
	return execOne(writer.tx, restoreSQL, nowString(), id)
}

func (s *Store) WriteOnce(ctx context.Context, client, key string, digest []byte, write func(NoteWriter) ([]byte, error)) ([]byte, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	var previous, result []byte
	err = tx.QueryRow(`SELECT digest,result FROM write_receipts WHERE client=? AND request_id=? AND expires>?`, client, key, now).Scan(&previous, &result)
	if err == nil {
		if !bytes.Equal(previous, digest) {
			return nil, ErrRequestMismatch
		}
		return result, nil
	}
	if err != sql.ErrNoRows {
		return nil, err
	}
	result, err = write(receiptWriter{tx})
	if err != nil || result == nil {
		return nil, err
	}
	if _, err = tx.Exec(`DELETE FROM write_receipts WHERE expires<=?`, now); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`INSERT INTO write_receipts(client,request_id,digest,result,expires) VALUES(?,?,?,?,?)`, client, key, digest, result, now+86400); err != nil {
		return nil, err
	}
	return nil, tx.Commit()
}
