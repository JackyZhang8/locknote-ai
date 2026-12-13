package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"locknote-mcp/internal/mcp"
	"locknote-mcp/internal/store"
)

func TestLostSaveResponseAndStaleMetadataDoNotReplayWrites(t *testing.T) {
	server := settingsServer(t)
	note, err := server.store.CreateNote(store.NoteInput{Title: "shared", Content: "old", Notebook: "work"})
	if err != nil {
		t.Fatal(err)
	}
	events := server.hub.subscribe()
	defer server.hub.unsubscribe(events)
	handler := server.Handler()
	path := "/api/notes/" + note.ID
	request := func(method, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(method, path, strings.NewReader(body)))
		if response.Code != status {
			t.Fatalf("%s: expected %d, got %d: %s", method, status, response.Code, response.Body)
		}
		return response
	}
	save := `{"content":"committed","expectedVersion":1}`
	request("PATCH", save, 200)
	request("PATCH", save, 409)
	request("PATCH", `{"pinned":true,"expectedVersion":1}`, 409)
	request("PATCH", `{"notebookId":"","expectedVersion":1}`, 409)
	var current store.Note
	if err := json.Unmarshal(request("GET", "", 200).Body.Bytes(), &current); err != nil {
		t.Fatal(err)
	}
	if current.Version != 2 || current.Content != "committed" || current.Pinned || current.NotebookID != note.NotebookID || len(events) != 1 {
		t.Fatalf("current=%+v notifications=%d", current, len(events))
	}
}

func TestRESTAndMCPShareVersionAndNotificationContract(t *testing.T) {
	server := settingsServer(t)
	server.mcp = mcp.NewServer(server.store, "test", "")
	server.mcp.OnChange = server.Broadcast
	events := server.hub.subscribe()
	defer server.hub.unsubscribe(events)
	rest := server.Handler()
	rpc := server.mcp.HTTPHandler(nil)
	created := httptest.NewRecorder()
	rest.ServeHTTP(created, httptest.NewRequest("POST", "/api/notes", strings.NewReader(`{"content":"original"}`)))
	var note store.Note
	if err := json.Unmarshal(created.Body.Bytes(), &note); err != nil || created.Code != 201 || note.Version != 1 || note.Source != "web" {
		t.Fatal(created.Code, note, err)
	}
	update := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"update_note","arguments":{"id":%q,"content":"from MCP","expected_version":1}}}`, note.ID)
	for _, stale := range []bool{false, true} {
		response := httptest.NewRecorder()
		rpc.ServeHTTP(response, httptest.NewRequest("POST", "/mcp", strings.NewReader(update)))
		var envelope struct {
			Result struct {
				IsError bool `json:"isError"`
				Data    struct {
					Version        int
					Code           string
					CurrentVersion int
				} `json:"structuredContent"`
			} `json:"result"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil || response.Code != 200 || envelope.Result.IsError != stale {
			t.Fatal(response.Body.String(), err)
		}
		data := envelope.Result.Data
		if stale && (data.Code != "VERSION_CONFLICT" || data.CurrentVersion != 2) || !stale && data.Version != 2 {
			t.Fatal(data)
		}
	}
	conflict := httptest.NewRecorder()
	rest.ServeHTTP(conflict, httptest.NewRequest("PATCH", "/api/notes/"+note.ID, strings.NewReader(`{"content":"stale","expectedVersion":1}`)))
	if conflict.Code != 409 || len(events) != 2 {
		t.Fatal(conflict.Code, len(events))
	}
	first, second := <-events, <-events
	if first.Type != "note.created" || second.Type != "note.updated" || second.NoteID != note.ID || second.Version != 2 || second.Source != "mcp" {
		t.Fatal(first, second)
	}
	current, err := server.store.GetNote(note.ID)
	if err != nil || current.Content != "from MCP" || current.Version != 2 {
		t.Fatal(current, err)
	}
}
