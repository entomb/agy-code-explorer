# AGENTS.md

Development, architecture, and contributor guide for `agy-code-explorer`.

## Commands

Run from repository root (Node `>= 20`, `.nvmrc` pins `22`):

```bash
npm ci                   # Install dependencies
npm run format           # Auto-format all files with Oxfmt
npm run format:check     # Verify formatting
npm run lint             # Oxlint (type-aware, --deny-warnings) + tsc --noEmit
npm test                 # Vitest unit & integration tests
npm run build            # Build single-file UI (dist/ui/index.html) + Node server (dist/server/)
npm run validate:plugin  # Run `agy plugin validate --strict .`
npm pack --dry-run       # Verify published npm tarball contents
```

## Architecture

This repository is both a publishable npm package (`agy-code-explorer`) and a self-contained Google Antigravity plugin root (`plugin.json`, `mcp_config.json`, `hooks.json`, `skills/code-explorer/SKILL.md`, `assets/logo.svg`).

### Runtime Layers

1. **Launcher (`scripts/launch-server.mjs`)**: Invoked by `mcp_config.json`. If `dist/server/server/index.js` and `node_modules/` exist locally (dev checkout / symlinked plugin), it spawns the local build directly with zero `npx` overhead. When installed from GitHub without local build artifacts, it delegates to `npx -y agy-code-explorer@<version>`.
2. **MCP Server (`src/server/`)**: Stdio server built with `@modelcontextprotocol/sdk`.
   - `index.ts`: Registers `ui://code-explorer/app.html` (`text/html;profile=mcp-app`, read fresh from `dist/ui/index.html` on every view open), entrypoint tool `open_review` (`aux_pane` + `global`), and app-only tools (`visibility: ["app"]`) so browsing never consumes model context.
   - `git.ts`: Wraps `execFile("git", ...)` cleanly (no shell interpolation). Handles `uncommitted`, `last-turn`, `merge-base`, `local-vs-remote`, `last-commit`, and `custom` diff targets, nested folder tree construction with optional single-child compacting, bounded `.gitignore` reveal (skipping `.git`/`node_modules`), and paired split-row + intra-line word diffing (`diff`).
   - `highlight.ts`: Server-side dual-theme Shiki highlighter (`github-light` / `github-dark-default`) producing compact `[text, lightHex, darkHex]` tuples per line. Running Shiki on Node keeps the browser HTML bundle under 800 KB and avoids iframe CSP/WASM issues while supporting 200+ languages.
   - `ts-intel.ts`: Manages cached `ts.createLanguageService` instances keyed by governing `tsconfig.json`. Walks upward to `repoRoot`, inspects solution-style `references` and sibling `tsconfig.*.json` files, loads repo-local `node_modules/typescript` first, tracks `mtimeMs` versions, and evicts idle services (max 4 projects, 8-min TTL). Implements VS Code/Zed Ctrl+click routing: navigate for single in-repo def, read-only Peek for `node_modules`/lib `.d.ts` or multi-defs, Peek References when clicking a declaration, plus relative asset import fallback (e.g. `./styles.css`).
   - `search.ts`: Global search via `rg --json` (with automatic `git grep` fallback), UTF-8 byte-to-UTF-16 column conversion, 250-match cap, `.gitignore` sync, and ±8-line Shiki context previews.
   - `os-open.ts`: Cross-platform external file opener and folder revealer. Detects WSL2 and translates paths via `wslpath -w` for `explorer.exe /select,<path>` and `rundll32.exe shell32.dll,OpenAs_RunDLL`, with native Windows, macOS (`open -R`), and Linux (`xdg-open`) support. Validates all target paths stay inside `repoRoot`.
   - `store.ts`: Persists recent repositories and draft review comments atomically under `${PLUGIN_DATA}/review-state.json`.
   - `turn-hook.ts` & `scripts/turn-hook.mjs`: Zero-dependency `PreInvocation` hook (`hooks.json`). At `invocationNum === 0`, captures a non-destructive `git write-tree` snapshot using an isolated temporary `GIT_INDEX_FILE` and stores `{ treeSha, capturedAt }` in `${PLUGIN_DATA}/turn-snapshots.json`. Never touches `.git/index` or creates commits/branches.
3. **UI Bundle (`src/ui/`)**: React 19 + TypeScript + `@modelcontextprotocol/ext-apps`, bundled into a single self-contained HTML file via Vite + `vite-plugin-singlefile`.
   - `App.tsx`: Connects `McpApp` strictly once on mount (`[]` effect using refs so state changes never reconnect the host bridge), syncs Antigravity light/dark theme variables (`applyDocumentTheme`, `applyHostStyleVariables`), manages Back/Forward navigation history (`Mouse Back/Forward`, `Ctrl+[`/`Ctrl+]`, `Alt+Left`/`Alt+Right`), delayed `cursor: progress` for slow TS cold starts, hover caching, and `Ctrl+Shift+F` global search.
   - `components/DiffViewer.tsx`: Renders `split`, `unified`, `file`, and sanitized GFM `preview` (`MarkdownPreview.tsx`), hunk folding, drag/Shift-click multi-line comment anchoring, floating `Ctrl+F` in-file find bar, and delegated token hover/Ctrl+click handlers.
   - `components/TokenLine.tsx`: Slices Shiki tokens at intra-line word-diff boundaries, identifier/import-specifier boundaries (`data-ident="1"`), and search match highlights.
   - `components/FileTree.tsx` & `components/FileIcon.tsx`: Nested folder tree (default collapsed on open, compact chains default on), `.gitignore` toggle, faded dotfiles/ignored entries, and inline SVG icon pack.
   - `components/RepoPickerModal.tsx`: Two-column folder browser (left) and filterable recent repositories sidebar (right).
   - `components/SearchModal.tsx` & `components/PeekModal.tsx`: Split list + ±8-line Shiki preview modals for global search and TS definitions/references.
   - `components/ReviewTray.tsx`: Persistent footer tray with expandable comment drawer, `Stage in Chatbox` (`updateModelContext`), `Submit Review` (`sendMessage`), and clipboard fallback.

## Local Development & Testing in Antigravity

1. Run `npm run build` after changes.
   - **UI-only edits (`src/ui/`)**: Reopening the Code Explorer pane reloads `dist/ui/index.html` immediately without restarting the MCP server.
   - **Server edits (`src/server/`)**: Restart the `agy-code-explorer_explorer` MCP server in Antigravity (via **MCP Servers** settings or `RefreshMcpServers` RPC).
2. Keep `dist/server/` free of test files (`tsconfig.server.json` excludes `*.test.ts`).
3. Keep `docs/` (such as README screenshots) excluded from `package.json`'s `"files"` array so the npm tarball stays lean.

## Code Standards

- Formatting: Oxfmt (`.oxfmtrc.json` — double quotes, no semicolons, 120 print width, `trailingComma: "es5"`, `arrowParens: "avoid"`).
- Linting: Type-aware Oxlint (`.oxlintrc.json` with `oxlint-tsgolint`, `--deny-warnings`).
- Tests: Vitest behavior & integration tests in `src/server/__tests__/review.test.ts` (real temporary git repos, Shiki tokenization, `TsIntelService` monorepo resolution, `SearchService` ripgrep + UTF-8 checks, path-traversal security).
- Never hand-edit `~/.gemini/config/config.json` to enable/disable plugins; use `agy plugin` CLI or Antigravity's Customizations UI.
