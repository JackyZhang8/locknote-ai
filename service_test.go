package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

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
