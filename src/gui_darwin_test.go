package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGUIWithoutQuartzSession(t *testing.T) {
	if os.Getenv("LOCKNOTE_TEST_NO_QUARTZ") == "1" {
		hasDesktopSession = func() bool { return false }
		runGUI([]string{"-addr", "127.0.0.1:0", "-safe-plugins"})
		return
	}
	dir := filepath.Join(t.TempDir(), "data")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestGUIWithoutQuartzSession$")
	cmd.Env = append(os.Environ(), "LOCKNOTE_TEST_NO_QUARTZ=1", "LOCKNOTE_MCP_HOME="+dir)
	output, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 {
		t.Fatalf("expected controlled exit, got %v", err)
	}
	if !strings.Contains(string(output), "Quartz") || !strings.Contains(string(output), "serve") {
		t.Fatal("missing desktop session guidance")
	}
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected data directory access: %v", err)
	}
}
