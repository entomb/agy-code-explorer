---
name: code-explorer
description: Open the interactive Code Explorer pane for the current workspace (folder tree, Shiki side-by-side/unified/file/Markdown preview viewer, TypeScript IntelliSense, ripgrep search, and multi-line review comment batching). Use when the user asks to open code explorer, review local diffs, inspect workspace files, or compare against main/remote/last turn.
---

# Code Explorer

Open the interactive Code Explorer UI using the `open_review` MCP tool from the `agy-code-explorer` plugin.

## Usage

1. Pass `repoPath` set to the active workspace directory so the panel opens directly on the current git repository without prompting.
2. Map the user's requested diff scope to `diffTarget` when specified:
   - Default / local changes: `uncommitted`
   - Changes made in the latest agent turn: `last-turn`
   - Branch / PR diff vs `main` (or another base): `merge-base` (with `baseRef`)
   - Local vs upstream remote: `local-vs-remote`
   - Last commit: `last-commit`
   - Specific branch, tag, or SHA: `custom` (with `baseRef`)
3. If the user names a specific file, pass `filePath` relative to the repository root.
4. Once the tool returns, reply in one concise sentence confirming Code Explorer is open.
