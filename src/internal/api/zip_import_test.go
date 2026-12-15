package api

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"locknote-mcp/internal/store"
	"mime/multipart"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestImportTextStopsAtBudgetAndCancellation(t *testing.T) {
	reader := strings.NewReader("123456789")
	if _, err := readImportText(context.Background(), reader, 4); !errors.Is(err, store.ErrResourceLimit) || reader.Len() != 4 {
		t.Fatal(err, reader.Len())
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := readImportText(ctx, reader, 4); !errors.Is(err, context.Canceled) || reader.Len() != 4 {
		t.Fatal(err, reader.Len())
	}
	if text, err := readImportText(context.Background(), io.LimitReader(reader, 4), 4); err != nil || text != "6789" {
		t.Fatal(text, err)
	}
}

func TestZIPImportRestoresMetadata(t *testing.T) {
	s := settingsServer(t)
	note := &store.Note{Title: "roundtrip", NotebookName: "new notebook", Tags: []string{"a,b", "tag"}, Content: "# body"}
	var archive bytes.Buffer
	zw := zip.NewWriter(&archive)
	_ = writeZipEntry(zw, "notes/test.md", renderMarkdownFile(note))
	_ = writeZipEntry(zw, "README.md", "# LockNote.app export")
	_ = zw.Close()
	var upload bytes.Buffer
	writer := multipart.NewWriter(&upload)
	part, _ := writer.CreateFormFile("files", "backup.zip")
	_, _ = part.Write(archive.Bytes())
	_ = writer.Close()
	req := httptest.NewRequest("POST", "/api/import", &upload)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	rec := httptest.NewRecorder()
	s.handleImportMarkdown(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"created":1`) {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	notes, _, err := s.store.ListNotes(store.ListFilter{Scope: "all", Query: "roundtrip", WithBody: true})
	if err != nil || len(notes) != 1 {
		t.Fatalf("notes: %v %v", notes, err)
	}
	got := notes[0]
	if got.NotebookName != note.NotebookName || got.Content != note.Content || strings.Join(got.Tags, "|") != strings.Join(note.Tags, "|") {
		t.Fatalf("metadata lost: %+v", got)
	}
}
