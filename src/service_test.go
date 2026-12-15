package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"locknote-mcp/internal/api"
	"locknote-mcp/internal/store"
)

func TestBackgroundStopsAreConcurrentAndIdempotent(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "library.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	t.Setenv("LOCKNOTE_BACKUP_DIR", t.TempDir())
	server := api.New(api.Config{Store: st})
	stopWatch, stopBackups := server.WatchLibrary(), startBackups(st)
	var group sync.WaitGroup
	for range 12 {
		group.Add(1)
		go func() {
			defer group.Done()
			stopWatch()
			stopBackups()
		}()
	}
	group.Wait()
	stopWatch()
	stopBackups()
}

func TestConcurrentShutdownCancelsOverdueWriteAndWaitsForCleanup(t *testing.T) {
	started, cancelled, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	svc := newService(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(cancelled)
		<-release
	}))
	go svc.Handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/import", nil))
	<-started
	closed := make(chan struct{}, 2)
	for range 2 {
		go func() { svc.shutdownWithin(20 * time.Millisecond); closed <- struct{}{} }()
	}
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		close(release)
		t.Fatal("overdue write not cancelled")
	}
	select {
	case <-closed:
		close(release)
		t.Fatal("shutdown returned before cleanup")
	default:
	}
	close(release)
	for range 2 {
		select {
		case <-closed:
		case <-time.After(2 * time.Second):
			t.Fatal("shutdown stuck after cleanup")
		}
	}
}

func TestShutdownCancelsStreamsButDrainsWrites(t *testing.T) {
	started := make(chan struct{}, 2)
	streamDone, release, closed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	svc := newService(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		if r.URL.Path == "/api/events" {
			<-r.Context().Done()
			close(streamDone)
			return
		}
		if _, ok := r.Context().Deadline(); !ok {
			t.Error("missing deadline")
		}
		<-release
	}))
	go svc.Handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/events", nil))
	go svc.Handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PATCH", "/api/notes/id", nil))
	<-started
	<-started
	go func() { svc.shutdown(); close(closed) }()
	select {
	case <-streamDone:
	case <-time.After(2 * time.Second):
		t.Fatal("stream not stopped")
	}
	select {
	case <-closed:
		t.Fatal("write abandoned")
	default:
	}
	response := httptest.NewRecorder()
	svc.Handler.ServeHTTP(response, httptest.NewRequest("GET", "/", nil))
	if response.Code != 503 {
		t.Fatal(response.Code)
	}
	close(release)
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("shutdown stuck")
	}
}
