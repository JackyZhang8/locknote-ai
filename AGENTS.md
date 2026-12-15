# Repository Guidelines

## Project Structure & Module Organization

Locknote AI is a Go 1.24 application with a Wails desktop window and an embedded HTTP/MCP server. Application code and build configuration live under `src/`: `main.go` handles CLI modes, `gui.go` integrates Wails and the server, and `internal/` contains persistence, REST, MCP, plugins, and text helpers. `src/frontend/` contains the React/TypeScript/Vite interface; Go tests sit beside their sources. `src/build/` holds desktop assets and generated bundles, and `src/tools/plugin-pack/` provides plugin packaging. The sole application version source is `src/VERSION`.

Repository-level automation remains in `scripts/`, `tests/`, and `tools/`; plugin examples and SDK declarations remain in `examples/` and `sdk/`. Published packages go to root `dist/`.

## Build, Test, and Development Commands

Run these commands from the repository root:

- `./dev.sh`: start Wails development with desktop reload support; requires Wails v2.12.0 and the platform toolchain.
- `npm --prefix src/frontend ci`: install locked frontend dependencies.
- `npm --prefix src/frontend run build`: build the frontend assets embedded by Go and synchronize Wails version metadata.
- `npm --prefix src/frontend test`: run frontend type checks and regression tests.
- `go -C src test ./...`: run Go tests, including storage, MCP, plugin packaging, and desktop resource integration.
- `go -C src vet ./...`: check Go code for common correctness issues.
- `(cd src && wails build -skipbindings)`: package the desktop application under `src/build/bin/`.
- `go -C src build -o /tmp/locknote-ai .`: build an executable; run `/tmp/locknote-ai serve` for HTTP service without a window.
- `go -C src run ./tools/plugin-pack -dir ../examples/plugins/outline -out ../dist/plugins`: package an example plugin.

Build the frontend before the first Go test or build. Changes to embedded frontend assets require restarting or rebuilding the executable.

## Coding Style & Naming Conventions

Format Go with `gofmt`; use standard Go naming, tabs, and lowercase package names. Follow existing frontend conventions: two-space indentation, camelCase functions, and descriptive DOM IDs. Keep user-facing translations with the existing locale definitions in `src/frontend/src/`. Preserve the separation between persistence, REST handlers, and MCP protocol code. Avoid editing generated `src/frontend/wailsjs/` runtime files or packaged binaries.

## Testing Guidelines

Use Go’s standard `testing` package and descriptive `TestBehavior` names. Storage tests should create isolated databases with `t.TempDir()` and close them through cleanup hooks. Add regression coverage for changed backend behavior. No numeric coverage threshold is documented. Manually verify desktop/browser navigation, editing, localization, and appearance when changing the frontend.

## Commit & Pull Request Guidelines

Use concise imperative subjects describing one change. Pull requests should explain the problem, resulting behavior, and verification commands; link relevant issues and include screenshots for visible interface changes.

## Security & Configuration

Configure the address and data directory with `LOCKNOTE_MCP_ADDR` and `LOCKNOTE_MCP_HOME`. Prefer loopback binding for development. Notes are plaintext SQLite data; never commit databases, access tokens, or real user exports.
