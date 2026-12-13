package api

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"locknote-mcp/internal/store"
)

// settingSpec is the allow-list of preferences the UI may persist. Anything
// else is rejected, so a malformed client cannot write arbitrary rows into
// the settings table. Values are stored as strings under the "ui." prefix.
type settingSpec struct {
	key     string
	def     string
	allowed []string // nil = free-form text
	maxLen  int
}

var settingSpecs = []settingSpec{
	{"theme", "green", []string{"green", "coral", "sunset", "blue", "lavender"}, 0},
	{"language", "zh-CN", []string{"zh-CN", "en-US"}, 0},
	{"editorMode", "auto", []string{"auto", "edit", "preview"}, 0},
	{"fontSize", "medium", []string{"small", "medium", "large"}, 0},
	{"aiNotebook", "", nil, 80},
	{"showAiBadge", "true", []string{"true", "false"}, 0},
}

func settingByKey(key string) (settingSpec, bool) {
	for _, spec := range settingSpecs {
		if spec.key == key {
			return spec, true
		}
	}
	return settingSpec{}, false
}

func (s *Server) readSettings() map[string]string {
	out := make(map[string]string, len(settingSpecs))
	for _, spec := range settingSpecs {
		out[spec.key] = s.store.GetSetting("ui."+spec.key, spec.def)
	}
	if theme := out["theme"]; theme == "system" || theme == "light" || theme == "dark" {
		out["theme"] = "green"
	}
	return out
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"settings": s.readSettings()})
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var payload map[string]any
	if !readRequest(w, r, &payload) {
		return
	}

	changed := map[string]string{}
	for key, raw := range payload {
		spec, ok := settingByKey(key)
		if !ok {
			continue // unknown keys are ignored, not an error
		}
		value, valid := coerceSetting(spec, raw)
		if !valid {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("设置项 %s 的值不合法", key))
			return
		}
		if err := s.store.SetSetting("ui."+key, value); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		changed[key] = value
	}
	s.publishEvent(Event{Type: "settings.changed", Title: "settings"})
	writeJSON(w, http.StatusOK, map[string]any{"settings": s.readSettings(), "changed": changed})
}

func coerceSetting(spec settingSpec, raw any) (string, bool) {
	var value string
	switch v := raw.(type) {
	case bool:
		value = "false"
		if v {
			value = "true"
		}
	case string:
		value = strings.TrimSpace(v)
	case json.Number:
		value = v.String()
	default:
		return "", false
	}
	if spec.maxLen > 0 && len([]rune(value)) > spec.maxLen {
		return "", false
	}
	if spec.allowed != nil {
		for _, allowed := range spec.allowed {
			if value == allowed {
				return value, true
			}
		}
		return "", false
	}
	return value, true
}

// ---------------------------------------------------------------------------
// export / import
// ---------------------------------------------------------------------------

func (s *Server) handleExportAll(w http.ResponseWriter, r *http.Request) {
	format := r.URL.Query().Get("format")
	if format != "" && format != "markdown" {
		writeError(w, http.StatusBadRequest, "format 只支持 markdown")
		return
	}
	snapshot, err := s.store.OpenNoteExport(r.Context())
	if err != nil {
		if r.Context().Err() == nil {
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	defer snapshot.Close()
	w.Header().Set("X-Export-Notes", strconv.Itoa(snapshot.Count))
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=locknote-ai-%s.zip", time.Now().Format("20060102-1504")))
	if err := streamMarkdownZIP(r.Context(), w, snapshot.Count, snapshot.NextBatch); err != nil {
		// Headers may already be sent. Abort rather than delivering a truncated
		// archive as a successful download. The pipeline has already joined its reader.
		if r.Context().Err() == nil {
			panic(http.ErrAbortHandler)
		}
	}
}

func writeZipEntry(zw *zip.Writer, name, content string) error {
	f, err := zw.Create(name)
	if err != nil {
		return err
	}
	_, err = f.Write([]byte(content))
	return err
}

type importFile struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

const maxMarkdownFile = store.MaxNoteBytes + (1 << 20)

type importPayload struct {
	Files []importFile `json:"files"`
	total int64
}

func readImportText(ctx context.Context, reader io.Reader, limit int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	var content strings.Builder
	count, err := io.Copy(contextWriter{ctx, &content}, io.LimitReader(reader, limit+1))
	if err != nil {
		return "", err
	}
	if count > limit {
		return "", fmt.Errorf("%w：单个 Markdown 文件最多 11 MiB，导入总量最多 64 MiB", store.ErrResourceLimit)
	}
	return content.String(), nil
}

func (payload *importPayload) addUpload(ctx context.Context, header *multipart.FileHeader) error {
	file, err := header.Open()
	if err != nil {
		return errors.New("无法读取文件")
	}
	defer file.Close()
	if !strings.EqualFold(path.Ext(header.Filename), ".zip") {
		switch strings.ToLower(path.Ext(header.Filename)) {
		case ".md", ".markdown", ".txt":
		default:
			return errors.New("只支持 Markdown 或 ZIP")
		}
		text, err := readImportText(ctx, file, min(maxMarkdownFile, (64<<20)-payload.total))
		if err != nil {
			return err
		}
		payload.total += int64(len(text))
		payload.Files = append(payload.Files, importFile{header.Filename, text})
		return nil
	}
	archive, err := zip.NewReader(file, header.Size)
	if err != nil {
		return errors.New("ZIP 文件无效")
	}
	for _, entry := range archive.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		ext := strings.ToLower(path.Ext(entry.Name))
		if entry.FileInfo().IsDir() || strings.HasPrefix(entry.Name, "__MACOSX/") || (ext != ".md" && ext != ".markdown") {
			continue
		}
		if len(payload.Files) >= 10000 {
			return errors.New("一次最多导入 10000 篇笔记")
		}
		stream, err := entry.Open()
		if err != nil {
			return errors.New("无法读取 ZIP")
		}
		text, err := readImportText(ctx, stream, min(maxMarkdownFile, (64<<20)-payload.total))
		stream.Close()
		if err != nil {
			return err
		}
		payload.total += int64(len(text))
		if entry.Name == "README.md" && strings.HasPrefix(text, "# LockNote.app export") && !strings.Contains(text, metadataMarker) {
			continue
		}
		payload.Files = append(payload.Files, importFile{entry.Name, text})
	}
	return nil
}

func (s *Server) handleImportMarkdown(w http.ResponseWriter, r *http.Request) {
	var payload importPayload
	atomic := r.URL.Query().Get("atomic") == "1"
	errs := []string{}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			writeError(w, 400, "文件过大或格式不正确")
			return
		}
		defer r.MultipartForm.RemoveAll()
		for _, headers := range r.MultipartForm.File {
			for _, header := range headers {
				ext := strings.ToLower(path.Ext(header.Filename))
				if !atomic && header.Size > maxMarkdownFile && (ext == ".md" || ext == ".markdown" || ext == ".txt") {
					payload.total += header.Size
					if payload.total > 64<<20 {
						writeError(w, 413, "导入内容超过 64 MiB")
						return
					}
					errs = append(errs, fmt.Sprintf("%s: 单个文件超过 11 MiB", header.Filename))
					continue
				}
				if err := payload.addUpload(r.Context(), header); err != nil {
					writeStorageError(w, err, http.StatusBadRequest)
					return
				}
			}
		}
	} else if !readRequest(w, r, &payload) {
		return
	}
	if len(payload.Files) == 0 && len(errs) == 0 {
		writeError(w, http.StatusBadRequest, "没有收到文件")
		return
	}
	if len(payload.Files) > 10000 {
		writeError(w, http.StatusBadRequest, "一次最多导入 10000 个文件")
		return
	}

	created, skipped, updated := 0, 0, 0
	status := http.StatusOK
	var failure *store.StorageProblem
	mode := r.URL.Query().Get("duplicates")
	var inputs []store.NoteInput
	for _, f := range payload.Files {
		if r.Context().Err() != nil {
			if atomic {
				writeError(w, http.StatusRequestTimeout, "导入已取消，未写入笔记")
				return
			}
			status = http.StatusRequestTimeout
			errs = append(errs, "导入已取消，已提交的笔记已保留")
			break
		}
		if len(f.Content) > maxMarkdownFile {
			if atomic {
				writeError(w, 413, "单个文件超过 11 MiB，未导入任何笔记")
				return
			}
			errs = append(errs, fmt.Sprintf("%s: 单个文件超过 11 MiB", f.Name))
			continue
		}
		content := strings.ReplaceAll(f.Content, "\r\n", "\n")
		if strings.TrimSpace(content) == "" {
			skipped++
			continue
		}
		title, notebook, tags, body := parseMarkdownImport(f.Name, content)
		input := store.NoteInput{
			Title: title, Content: body, Notebook: notebook, Tags: tags,
		}
		if atomic {
			inputs = append(inputs, input)
			continue
		}
		_, isNew, isSkipped, err := s.store.ImportNoteContext(r.Context(), input, mode)
		if err != nil {
			if r.Context().Err() != nil {
				status = http.StatusRequestTimeout
				errs = append(errs, "导入已取消，已提交的笔记已保留")
				break
			}
			if problem := store.ClassifyStorageError(err); problem != nil && problem.Code != "RESOURCE_LIMIT" {
				failure = problem
				status = storageStatus(problem)
				errs = append(errs, fmt.Sprintf("%s: %s", f.Name, problem.Message))
				break
			}
			errs = append(errs, fmt.Sprintf("%s: %v", f.Name, err))
			continue
		}
		if isSkipped {
			skipped++
			continue
		}
		if isNew {
			created++
		} else {
			updated++
		}
	}
	if len(inputs) > 0 {
		counts, err := s.store.ImportBatch(r.Context(), inputs, mode)
		if err != nil {
			writeStorageError(w, err, http.StatusInternalServerError)
			return
		}
		created, updated = counts.Created, counts.Updated
		skipped += counts.Skipped
	}
	if created+updated > 0 {
		s.publishEvent(Event{Type: "notes.imported"})
	}
	result := map[string]any{
		"created": created, "updated": updated, "skipped": skipped, "errors": errs,
	}
	if failure != nil {
		result["code"], result["error"] = failure.Code, failure.Message
	}
	writeJSON(w, status, result)
}

// Only the versioned footer produced by Locknote is interpreted as metadata.
func parseMarkdownImport(name, content string) (title, notebook string, tags []string, body string) {
	body = content
	trimmed := strings.TrimRight(content, "\n")
	if index := strings.LastIndex(trimmed, "\n\n"+metadataMarker); index >= 0 && strings.HasSuffix(trimmed, "\n-->") {
		data := trimmed[index+2+len(metadataMarker) : len(trimmed)-len("\n-->")]
		var meta markdownMetadata
		if json.Unmarshal([]byte(data), &meta) == nil {
			return meta.Title, meta.Notebook, meta.Tags, trimmed[:index]
		}
	}
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "# ") {
			title = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "# "))
			break
		}
	}
	if title == "" {
		title = strings.TrimSuffix(path.Base(name), path.Ext(name))
	}
	return title, "", nil, body
}

func (s *Server) handleEmptyTrash(w http.ResponseWriter, r *http.Request) {
	n, err := s.store.EmptyTrashContext(r.Context())
	if n > 0 || err == nil {
		s.publishEvent(Event{Type: "notes.batch", Title: "trash.emptied"})
	}
	if err != nil {
		writeStorageError(w, err, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": n})
}

// trashProgress is one NDJSON line of POST /api/trash/empty-stream.
type trashProgress struct {
	Total     int    `json:"total"`
	Deleted   int    `json:"deleted"`
	Remaining int    `json:"remaining"`
	Done      bool   `json:"done,omitempty"`
	Cancelled bool   `json:"cancelled,omitempty"`
	Error     string `json:"error,omitempty"`
	Stage     string `json:"stage,omitempty"`
}

// emptyTrashProgress deletes ids one independent transaction at a time and
// reports after every note. A cancelled context or an emit that returns false
// (client disconnected / write failed) stops the loop early. Deletions already
// committed are never rolled back, which is exactly what makes the operation
// safely interruptible.
func (s *Server) emptyTrashProgress(ctx context.Context, ids []string,
	emit func(trashProgress) bool) trashProgress {

	total := len(ids)
	state := trashProgress{Total: total, Remaining: total}
	for _, id := range ids {
		select {
		case <-ctx.Done():
			state.Cancelled = true
			return state
		default:
		}
		if err := s.store.EmptyTrashOneContext(ctx, id); err != nil {
			if ctx.Err() != nil {
				state.Cancelled = true
				return state
			}
			if !errors.Is(err, store.ErrNotFound) {
				state.Error = err.Error()
				if problem := store.ClassifyStorageError(err); problem != nil {
					state.Error = problem.Message
				}
				return state
			}
		} else {
			state.Deleted++
		}
		state.Remaining--
		if !emit(state) {
			state.Cancelled = true
			return state
		}
	}
	state.Done = true
	return state
}

// handleEmptyTrashStream is the UI's cancellable version of empty-trash:
// NDJSON progress, one transaction per note, and an immediate stop when the
// browser aborts the fetch.
func (s *Server) handleEmptyTrashStream(w http.ResponseWriter, r *http.Request) {
	ids, err := s.store.ListTrashIDsContext(r.Context())
	if err != nil {
		writeStorageError(w, err, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Trash-Total", strconv.Itoa(len(ids)))
	flusher, _ := w.(http.Flusher)
	enc := json.NewEncoder(w)
	emit := func(p trashProgress) bool {
		if err := enc.Encode(p); err != nil {
			return false
		}
		if flusher != nil {
			flusher.Flush()
		}
		return true
	}

	// Announce the workload before the first delete so the dialog shows a real
	// "0 / N" rather than an indeterminate bar.
	if !emit(trashProgress{Total: len(ids), Remaining: len(ids), Stage: "start"}) {
		return
	}
	state := s.emptyTrashProgress(r.Context(), ids, emit)
	if state.Deleted > 0 {
		s.publishEvent(Event{Type: "notes.batch", Title: "trash.emptied"})
	}
	// Best-effort terminal line: on cancellation the client may already be gone.
	emit(state)
}
