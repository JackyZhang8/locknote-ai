package api

import (
	"encoding/json"
	"fmt"
	"locknote-mcp/internal/store"
	"net/http/httptest"
	"strings"
	"syscall"
	"testing"
)

type testSQLiteError int

func (failure testSQLiteError) Code() int     { return int(failure) }
func (failure testSQLiteError) Error() string { return "internal path" }

func TestDecodeJSONRejectsTrailingPayload(t *testing.T) {
	for _, body := range []string{"{}{}", "{}" + strings.Repeat(" ", 16<<20)} {
		if decodeJSON(httptest.NewRequest("POST", "/", strings.NewReader(body)), &struct{}{}) == nil {
			t.Fatal("accepted trailing payload")
		}
	}
}

func TestStorageErrorResponse(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{syscall.ENOSPC, 507, "DISK_FULL"}, {testSQLiteError(13), 507, "DISK_FULL"},
		{store.ErrResourceLimit, 413, "RESOURCE_LIMIT"},
		{testSQLiteError(8), 403, "READ_ONLY"}, {testSQLiteError(517), 503, "DATABASE_BUSY"},
		{testSQLiteError(26), 500, "DATABASE_CORRUPT"}, {testSQLiteError(10), 503, "STORAGE_UNAVAILABLE"},
	} {
		recorder := httptest.NewRecorder()
		writeStorageError(recorder, fmt.Errorf("save: %w", tc.err), 500)
		var result map[string]string
		if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil || recorder.Code != tc.status || result["code"] != tc.code || result["error"] == "" {
			t.Fatal(tc, result, recorder.Code, err)
		}
	}
}
