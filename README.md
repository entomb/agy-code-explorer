# agy-code-explorer

Interactive **Code Explorer** plugin for the **Google Antigravity Desktop App**—bringing a repository file tree, Shiki diff viewer, TypeScript IntelliSense, `ripgrep` global search, Markdown preview, and multi-line review comment batching directly inside Antigravity's side pane and sidebar.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/entomb/agy-code-explorer/ci.yml?branch=main)](https://github.com/entomb/agy-code-explorer/actions)
[![npm version](https://img.shields.io/npm/v/agy-code-explorer)](https://www.npmjs.com/package/agy-code-explorer)

## Quick Install

Code Explorer is a **Desktop App** plugin (it renders an interactive MCP App UI in Antigravity's side pane and sidebar). Both the Desktop App and `agy` CLI load plugins from the same local directory (`~/.gemini/config/plugins/` on macOS/Linux, `%USERPROFILE%\.gemini\config\plugins\` on Windows).

**With Antigravity CLI:**

```bash
agy plugin install https://github.com/entomb/agy-code-explorer
```

**Or without the CLI (clone directly into the Desktop App plugins folder):**

```bash
# macOS / Linux / WSL
git clone https://github.com/entomb/agy-code-explorer ~/.gemini/config/plugins/agy-code-explorer
```

```powershell
# Windows (PowerShell)
git clone https://github.com/entomb/agy-code-explorer "$env:USERPROFILE\.gemini\config\plugins\agy-code-explorer"
```

> **Windows + WSL2 note:** Run the install command in the **same environment** that hosts your Antigravity Desktop App. If your Desktop App runs natively on Windows, run it in **PowerShell** (running inside WSL writes to Linux `~/.gemini/config/plugins/`, not Windows). If your Desktop App runs against a WSL environment, run it inside **WSL**.

Once installed, open **Code Explorer** from Antigravity's right side pane (`+`), the left sidebar, or ask `"Open Code Explorer"` in chat. Requires Node.js `>= 20` and Git.

## Screenshots

<table>
  <tr>
    <td colspan="2" align="center">
      <a href="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/peek-references.jpg">
        <img src="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/peek-references.jpg" alt="Code Explorer TypeScript Peek References modal with Shiki code preview" width="100%" />
      </a>
      <br />
      <strong>TypeScript Peek References</strong><br />
      <sub>Hover tooltips, Ctrl+Click go-to-definition, and ±8-line Shiki reference previews</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/diff-viewer.jpg">
        <img src="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/diff-viewer.jpg" alt="Code Explorer unified diff view and changed files sidebar" width="100%" />
      </a>
      <br />
      <strong>Shiki Diff Viewer &amp; Changed Files</strong><br />
      <sub>Split, unified, file, and Markdown views with intra-line word diffs</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/inline-review-comments.jpg">
        <img src="https://raw.githubusercontent.com/entomb/agy-code-explorer/main/screenshots/inline-review-comments.jpg" alt="Code Explorer file tree and multi-line review comment composer" width="100%" />
      </a>
      <br />
      <strong>Multi-Line Review Comments &amp; Repository Tree</strong><br />
      <sub>Drag line ranges, batch feedback, and stage or submit to chat</sub>
    </td>
  </tr>
</table>

## Why

Reviewing multi-file agent changes or navigating an unfamiliar codebase inside chat is slow without an IDE-grade code surface. **Code Explorer** runs locally as an Antigravity MCP App in the right side pane (`aux_pane`) and full-page left sidebar (`global`). Browsing files, switching diff targets, checking TypeScript types, and searching across files all run locally with zero model token overhead until you submit your review batch.

## Features

- **Nested repository tree**: Right-hand sidebar with **All Files** and **Changed** tabs (defaults to All Files when there are no changes), compact single-child folder chains, collapse/expand all, `.gitignore` toggle, faded dotfiles/ignored files, and VS Code-style file and folder icons.
- **Git diff targets**: Compare **Uncommitted (vs HEAD)**, **Last Turn** (changes since your latest chat turn started), **Branch vs Base (PR diff)**, **Local vs Remote (upstream)**, **Last Commit (`HEAD~1..HEAD`)**, or any custom branch/tag/commit ref.
- **Shiki viewer & Markdown preview**: Dual light/dark Shiki syntax highlighting (200+ languages, synced live to Antigravity's theme) with **Split**, **Unified**, **File**, and rendered GFM **Preview** (on `.md`/`.mdx` files), intra-line word-diff highlights, and expandable folded hunks.
- **TypeScript IntelliSense**: Hover tooltips with highlighted type signatures and JSDoc, `Ctrl/Cmd+Click` go-to-definition (including `'./import'` and asset paths), read-only `node_modules` Peek previews, `Alt+Click` / declaration `Ctrl+Click` Peek References (±8-line Shiki previews), monorepo `tsconfig.json` discovery, and Back/Forward history.
- **Global & in-file search**: `Ctrl+Shift+F` opens a `ripgrep`-backed Search Peek modal (`Aa` / `ab` / `.*`) with live ±8-line Shiki previews; `Ctrl+F` opens a floating in-file find bar. Both pre-fill selected text.
- **Batched multi-line review comments**: Click, drag, or Shift-click line numbers to comment on single lines or multi-line blocks (with one-click `suggestion` snippets). Send everything at once via **Submit Review** or attach a review pill to Antigravity's chatbox via **Stage in Chatbox**.
- **OS file actions**: Open files in the default app, reveal files/folders in Explorer/Finder/File Manager, or open the Windows/WSL2 **Open With...** dialog.

## Usage & Requirements

### Requirements

- Google Antigravity Desktop App (the `agy` CLI is optional and only used for installing/managing the plugin)
- Node.js `>= 20` and Git
- Optional: `ripgrep` (`rg`) for fastest global search (falls back to `git grep`)

### Open in Antigravity

- **Side pane**: Click `+` in Antigravity's right auxiliary pane and select **Code Explorer**.
- **Full page**: Select **Code Explorer** in the left sidebar for wide side-by-side diffs.
- **From chat**: Ask `"Open Code Explorer"` (the bundled `code-explorer` skill automatically passes your active workspace path and requested diff target).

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

## Contributing

See [AGENTS.md](AGENTS.md) for architecture internals, local development setup, linting/testing commands, and plugin packaging details.

## License

`agy-code-explorer` is licensed under the MIT License. See [LICENSE](LICENSE).
