# agy-code-explorer

Interactive code explorer, Shiki diff viewer, TypeScript IntelliSense navigator, ripgrep global search, Markdown previewer, and multi-line review comment workbench for Google Antigravity.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/entomb/agy-code-explorer/ci.yml?branch=main)](https://github.com/entomb/agy-code-explorer/actions)
[![npm version](https://img.shields.io/npm/v/agy-code-explorer)](https://www.npmjs.com/package/agy-code-explorer)

## Why

Antigravity ships strong agent workflows, but inspecting multi-file diffs, navigating a full repository tree, checking TypeScript types, searching across files, and batching multi-line review feedback all benefit from a dedicated IDE-grade panel inside the app. `agy-code-explorer` runs as a local MCP App plugin in Antigravity's right auxiliary pane (`aux_pane`) and full-page sidebar (`global`), keeping file browsing and diffing off the model context window until you choose to submit a review.

## Features

- **Repository tree & diff explorer**: Nested folder tree on the right with **All Files** and **Changed** tabs (auto-defaults to All Files when there are zero changes), compact single-child folder chains, collapse/expand all, `.gitignore` toggle, faded dotfiles/ignored files, and VS Code-style file and folder icons.
- **Flexible Git diff targets**: Compare **Uncommitted (vs HEAD)**, **Last Turn** (powered by a non-destructive `PreInvocation` git tree snapshot hook), **Branch vs Base (PR diff)**, **Local vs Remote (upstream)**, **Last Commit (`HEAD~1..HEAD`)**, or any branch/tag/commit ref.
- **Shiki syntax highlighting & view modes**: Server-side dual-theme Shiki highlighting (200+ languages, auto-synced with Antigravity light/dark themes) with **Split** (side-by-side), **Unified**, **File** (current file only), and sanitized GFM **Preview** (on `.md`/`.mdx` files), plus intra-line word-diff highlights and expandable folded hunks.
- **TypeScript IntelliSense**: Direct TypeScript Language Service (`ts.createLanguageService`) with monorepo `tsconfig.json` and solution-style project reference discovery. Supports hover type/JSDoc tooltips, `Ctrl/Cmd+Click` go-to-definition (including `'./import'` and `'./styles.css'` paths), read-only `node_modules` Peek previews, `Alt+Click` / declaration `Ctrl+Click` Peek References (±8-line Shiki context), and Back/Forward navigation (`Mouse Back/Forward`, `Ctrl+[`/`Ctrl+]`, `Alt+Left`/`Alt+Right`).
- **Global & in-file search**: `Ctrl+Shift+F` opens a `ripgrep`-backed (`git grep` fallback) Search Peek modal with `Aa` / `ab` / `.*` toggles and live ±8-line Shiki previews; `Ctrl+F` opens a floating in-file find bar. Both pre-fill single-line text selections.
- **Multi-line review batching**: Click or drag/Shift-click across line numbers to attach single-line or block comments (with one-click `suggestion` blocks), persisted under `${PLUGIN_DATA}`. Send everything at once via **Submit Review** (`sendMessage`) or attach a pill to Antigravity's chatbox via **Stage in Chatbox** (`updateModelContext`).
- **Cross-platform external file actions**: Open files in the default app, reveal locations in Explorer/Finder/File Manager, or trigger the Windows/WSL2 **Open With...** dialog directly from the file header or tree rows.

## Installation

### Requirements

- Google Antigravity (App or CLI)
- Node.js `>= 20`
- Git
- Optional: `ripgrep` (`rg`) for fastest global search (falls back automatically to `git grep`)

### Install from GitHub

```bash
agy plugin install github:entomb/agy-code-explorer
```

### Local development install

```bash
git clone https://github.com/entomb/agy-code-explorer.git
cd agy-code-explorer
npm ci
npm run build
agy plugin install .
```

To point a local Antigravity plugin install directly at your local build instead of `npx`, set `mcp_config.json` to run `node <path-to-repo>/dist/server/server/index.js --data-dir=${PLUGIN_DATA}`.

## Keyboard Shortcuts

| Shortcut                                      | Action                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| `Ctrl+Shift+F` / `Cmd+Shift+F`                | Open global repository search modal (pre-fills selection)                        |
| `Ctrl+F` / `Cmd+F`                            | Open floating in-file find bar (pre-fills selection)                             |
| `Ctrl+Click` / `Cmd+Click`                    | Go to definition on usage, Peek references on declaration, or follow import path |
| `Alt+Click`                                   | Open Peek References for symbol                                                  |
| `Mouse Back` / `Ctrl+[` / `Alt+Left`          | Navigate back                                                                    |
| `Mouse Forward` / `Ctrl+]` / `Alt+Right`      | Navigate forward                                                                 |
| `Click` / `Drag` / `Shift+Click` line numbers | Comment on a line or multi-line block                                            |
| `Ctrl+Enter` / `Cmd+Enter`                    | Save active comment                                                              |

## Architecture

- **MCP Server (`src/server/`)**: Runs locally over stdio using `@modelcontextprotocol/sdk`. Serves the single-file UI resource (`ui://code-explorer/app.html`) and exposes `open_review` plus app-only tools (`visibility: ["app"]`) for git diffs, Shiki tokenization, TypeScript IntelliSense, ripgrep search, OS file launching, and comment persistence.
- **UI Bundle (`src/ui/`)**: React + TypeScript + `@modelcontextprotocol/ext-apps`, bundled into a single CSP-safe HTML file via Vite and `vite-plugin-singlefile`.
- **Turn Baseline Hook (`scripts/turn-hook.mjs`)**: Zero-dependency `PreInvocation` hook that captures a non-destructive `git write-tree` snapshot via an isolated temporary `GIT_INDEX_FILE` at `invocationNum === 0` to power the **Last Turn** diff target without modifying `.git/index`.

## Development

```bash
npm run format:check     # Check formatting with Oxfmt
npm run lint             # Run Oxlint (--deny-warnings) and TypeScript typecheck
npm test                 # Run Vitest unit and integration suite
npm run build            # Build single-file UI HTML and compiled Node MCP server
npm run validate:plugin  # Validate Antigravity plugin manifest strictly
```

## License

`agy-code-explorer` is licensed under the MIT License. See [LICENSE](LICENSE).
