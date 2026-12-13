package main

import (
	"context"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
)

type service struct {
	*http.Server
	mu           sync.Mutex
	closing      bool
	active       sync.WaitGroup
	stopStreams  context.CancelFunc
	stopRequests context.CancelFunc
	shutdownOnce sync.Once
}

func newService(handler http.Handler) *service {
	streams, cancelStreams := context.WithCancel(context.Background())
	requests, cancelRequests := context.WithCancel(context.Background())
	svc := &service{Server: &http.Server{
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 90 * time.Second,
		IdleTimeout: 90 * time.Second, WriteTimeout: 2 * time.Minute,
	}, stopStreams: cancelStreams, stopRequests: cancelRequests}
	svc.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		svc.mu.Lock()
		if svc.closing {
			svc.mu.Unlock()
			http.Error(w, "正在退出", http.StatusServiceUnavailable)
			return
		}
		svc.active.Add(1)
		svc.mu.Unlock()
		defer svc.active.Done()
		path := r.URL.Path
		if path == "/api/events" || path == "/api/export" || path == "/api/trash/empty-stream" {
			ctx, cancel := context.WithCancel(r.Context())
			defer cancel()
			stop := context.AfterFunc(streams, cancel)
			defer stop()
			_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
			handler.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		timeout := 90 * time.Second
		if path == "/api/import" || path == "/api/backup" || strings.HasPrefix(path, "/api/plugins/") {
			timeout = 10 * time.Minute
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout))
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		stop := context.AfterFunc(requests, cancel)
		defer stop()
		handler.ServeHTTP(w, r.WithContext(ctx))
	})
	return svc
}

func (svc *service) shutdown() {
	svc.shutdownWithin(10 * time.Second)
}

func (svc *service) shutdownWithin(grace time.Duration) {
	svc.shutdownOnce.Do(func() {
		svc.mu.Lock()
		svc.closing = true
		svc.mu.Unlock()
		svc.stopStreams()
		ctx, cancel := context.WithTimeout(context.Background(), grace)
		defer cancel()
		defer svc.stopRequests()
		stop := context.AfterFunc(ctx, svc.stopRequests)
		defer stop()
		if err := svc.Shutdown(ctx); err != nil {
			log.Printf("HTTP 服务关闭超时：%v", err)
			_ = svc.Close()
		}
		svc.active.Wait()
	})
}
