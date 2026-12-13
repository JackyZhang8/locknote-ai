package api

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"locknote-mcp/internal/store"
)

func TestAtomicImportRollsBackBeforeBroadcast(t *testing.T) {
	server := settingsServer(t)
	events := server.hub.subscribe()
	defer server.hub.unsubscribe(events)
	tags := make([]string, 101)
	for index := range tags {
		tags[index] = string(rune(0x4e00 + index))
	}
	files := []importFile{{"first.md", "# atomic-first"}, {"second.md", renderMarkdownFile(&store.Note{Title: "second", Content: "body", Tags: tags})}}
	data, err := json.Marshal(map[string]any{"files": files})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	server.handleImportMarkdown(rec, httptest.NewRequest("POST", "/api/import?atomic=1", strings.NewReader(string(data))))
	if rec.Code != 413 || len(events) != 0 {
		t.Fatal(rec.Code, rec.Body.String(), len(events))
	}
	if _, err := server.store.FindNoteByTitle("atomic-first", ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatal(err)
	}
}

func TestImportPublishesOneCompletionEvent(t *testing.T) {
	s := settingsServer(t)
	ch := s.hub.subscribe()
	defer s.hub.unsubscribe(ch)
	req := httptest.NewRequest("POST", "/api/import", strings.NewReader(
		`{"files":[{"name":"one.md","content":"# one"},{"name":"two.md","content":"# two"}]}`))
	rec := httptest.NewRecorder()
	s.handleImportMarkdown(rec, req)
	if rec.Code != 200 {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	if len(ch) != 1 {
		t.Fatalf("got %d events, want one completion event", len(ch))
	}
	if event := <-ch; event.Type != "notes.imported" {
		t.Fatalf("event: %+v", event)
	}
	// Reimporting unchanged notes must not refresh every client.
	s.handleImportMarkdown(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/import", strings.NewReader(
		`{"files":[{"name":"one.md","content":"# one"},{"name":"two.md","content":"# two"}]}`)))
	if len(ch) != 0 {
		t.Fatalf("unchanged import emitted %d events", len(ch))
	}
}
