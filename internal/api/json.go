package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"locknote-mcp/internal/store"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func writeStorageError(w http.ResponseWriter, err error, fallback int) {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		writeError(w, http.StatusRequestTimeout, "请求已取消或超时")
		return
	}
	problem := store.ClassifyStorageError(err)
	if problem == nil {
		writeError(w, fallback, err.Error())
		return
	}
	writeJSON(w, storageStatus(problem), problem)
}

func storageStatus(problem *store.StorageProblem) int {
	switch problem.Code {
	case "RESOURCE_LIMIT":
		return http.StatusRequestEntityTooLarge
	case "DISK_FULL":
		return http.StatusInsufficientStorage
	case "READ_ONLY":
		return http.StatusForbidden
	case "DATABASE_BUSY", "STORAGE_UNAVAILABLE":
		return http.StatusServiceUnavailable
	}
	return http.StatusInternalServerError
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func decodeJSON[T any](r *http.Request, target *T) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16<<20))
	dec.UseNumber()
	if err := dec.Decode(&target); err != nil {
		return err
	}
	if target == nil {
		return errors.New("请求不能为 null")
	}
	if _, err := dec.Token(); err != io.EOF {
		if err != nil {
			return err
		}
		return errors.New("请求只能包含一个 JSON 值")
	}
	return nil
}

func readRequest[T any](w http.ResponseWriter, r *http.Request, target *T) bool {
	err := decodeJSON(r, target)
	if err == nil {
		return true
	}
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		writeJSON(w, http.StatusRequestEntityTooLarge, store.StorageProblem{Code: "RESOURCE_LIMIT", Message: "请求不能超过 16 MiB"})
	} else {
		writeJSON(w, http.StatusBadRequest, store.StorageProblem{Code: "INVALID_JSON", Message: "请求格式不正确"})
	}
	return false
}
