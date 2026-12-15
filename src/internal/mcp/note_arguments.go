package mcp

import (
	"fmt"
	"strings"

	"locknote-mcp/internal/store"
)

func saveInput(args map[string]any, defaults store.NoteInput) store.NoteInput {
	defaults.Title = argString(args, "title")
	defaults.Content = firstNonEmpty(argString(args, "content"), argString(args, "markdown"), argString(args, "body"), argString(args, "text"))
	defaults.ExternalID = argString(args, "external_id")
	if notebook := argString(args, "notebook"); strings.TrimSpace(notebook) != "" {
		defaults.Notebook = notebook
	}
	defaults.Tags = append(append([]string{}, defaults.Tags...), argStrings(args, "tags")...)
	return defaults
}

func updatePatch(args map[string]any) (store.NotePatch, error) {
	patch := store.NotePatch{Source: "mcp"}
	if raw, supplied := args["expected_version"]; supplied {
		value, ok := raw.(float64)
		version := int(value)
		if !ok || version < 1 || float64(version) != value {
			return store.NotePatch{}, fmt.Errorf("expected_version 必须是正整数")
		}
		patch.ExpectedVersion = &version
	}
	if v, ok := args["title"]; ok && v != nil {
		t := argString(args, "title")
		patch.Title = &t
	}
	if v, ok := args["content"]; ok && v != nil {
		c := argString(args, "content")
		patch.Content = &c
	}
	if v, ok := args["notebook"]; ok && v != nil {
		nb := argString(args, "notebook")
		patch.Notebook = &nb
	}
	if v, ok := args["tags"]; ok && v != nil {
		tags := argStrings(args, "tags")
		patch.Tags = &tags
	}
	if p, ok := argBool(args, "pinned"); ok {
		patch.Pinned = &p
	}

	return patch, nil
}

func applyNotebookFilter(st *store.Store, filter *store.ListFilter, name string) error {
	if name == "" {
		return nil
	}
	notebook, err := st.GetNotebookByName(name)
	if err == store.ErrNotFound {
		names, _ := st.ListNotebooks()
		return fmt.Errorf("找不到笔记本「%s」。现有笔记本：%s", name, notebookNames(names))
	}
	if err != nil {
		return err
	}
	filter.Scope = "notebook"
	filter.NotebookID = notebook.ID
	return nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func defaultIfExists(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "replace", "skip", "append":
		return strings.ToLower(strings.TrimSpace(v))
	default:
		return "append"
	}
}
