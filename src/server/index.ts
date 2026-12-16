#!/usr/bin/env node
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { AssetService } from "./assets.js"
import { GitService } from "./git.js"
import { HighlighterService } from "./highlight.js"
import { copyTextToClipboard, detectHostOpenCapabilities, openExternalPath } from "./os-open.js"
import { SearchService } from "./search.js"
import { ReviewStore } from "./store.js"
import { TsIntelService } from "./ts-intel.js"
import { readChatWorkspaces, readTurnSnapshot } from "./turn-hook.js"
import type { DiffTarget, ReviewInitResult, TreeMode } from "../shared/types.js"

const APP_URI = "ui://code-explorer/app.html"
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url))

const DIFF_TARGET_SCHEMA = z.enum([
  "uncommitted",
  "last-turn",
  "merge-base",
  "local-vs-remote",
  "last-commit",
  "custom",
])

const TREE_MODE_SCHEMA = z.enum(["changed", "all"])

function parseDataDir(): string {
  const arg = process.argv.find(a => a.startsWith("--data-dir=") || a.startsWith("--data_dir="))
  if (arg) {
    const val = arg.split("=").slice(1).join("=")
    if (val) return val
  }
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "agy-code-explorer")
}

function resolveUiHtmlPath(): string {
  if (process.env.CODE_REVIEW_UI_HTML) {
    return process.env.CODE_REVIEW_UI_HTML
  }
  // Dist layout: dist/server/server/index.js -> dist/ui/index.html
  return path.resolve(SERVER_DIR, "..", "..", "ui", "index.html")
}

const dataDir = parseDataDir()
const git = new GitService()
const assets = new AssetService()
const highlighter = new HighlighterService()
const searchService = new SearchService(highlighter)
const tsIntel = new TsIntelService(highlighter)
const store = new ReviewStore(dataDir)

async function detectMcpRootPaths(): Promise<string[]> {
  try {
    const caps = server.server.getClientCapabilities()
    if (!caps?.roots) return []
    const res = await Promise.race([
      server.server.listRoots(),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 1500)),
    ])
    if (!res || !Array.isArray(res.roots)) return []
    const paths: string[] = []
    for (const root of res.roots) {
      if (typeof root.uri === "string" && root.uri.startsWith("file://")) {
        try {
          paths.push(fileURLToPath(root.uri))
        } catch {
          // Ignore malformed file URIs.
        }
      }
    }
    return paths
  } catch {
    return []
  }
}

async function detectChatWorkspaceRepos(): Promise<string[]> {
  const [mcpRoots, hookWorkspaces] = await Promise.all([detectMcpRootPaths(), readChatWorkspaces(dataDir)])
  const rawCandidates = [...mcpRoots, ...hookWorkspaces]
  const seen = new Set<string>()
  const repos: string[] = []
  for (const candidate of rawCandidates) {
    try {
      const info = await git.detectRepo(candidate)
      if (!seen.has(info.repoRoot)) {
        seen.add(info.repoRoot)
        repos.push(info.repoRoot)
      }
    } catch {
      // Ignore non-git or removed folders.
    }
  }
  return repos
}

async function buildInitPayload(params: {
  repoPath?: string
  diffTarget?: DiffTarget
  baseRef?: string
  treeMode?: TreeMode
  compactFolders?: boolean
  respectGitignore?: boolean
  filePath?: string
}): Promise<ReviewInitResult> {
  const diffTarget: DiffTarget = params.diffTarget ?? "uncommitted"
  const compactFolders = params.compactFolders ?? true
  const respectGitignore = params.respectGitignore ?? true
  const [recentReposInitial, openCaps, chatWorkspaces] = await Promise.all([
    store.getRecentRepos(),
    detectHostOpenCapabilities(),
    detectChatWorkspaceRepos(),
  ])
  let recentRepos = recentReposInitial

  const candidatePaths: string[] = []
  if (params.repoPath?.trim()) candidatePaths.push(params.repoPath.trim())
  candidatePaths.push(...chatWorkspaces)
  const savedActive = await store.getActiveRepo()
  if (savedActive) candidatePaths.push(savedActive)
  candidatePaths.push(process.cwd())

  let repo = null
  let detectError: string | undefined

  for (const candidate of candidatePaths) {
    try {
      repo = await git.detectRepo(candidate)
      break
    } catch (err) {
      if (params.repoPath && candidate === params.repoPath.trim()) {
        detectError = err instanceof Error ? err.message : String(err)
      }
    }
  }

  if (!repo) {
    return {
      repo: null,
      recentRepos,
      chatWorkspaces,
      diffTarget,
      baseRef: params.baseRef ?? "main",
      treeMode: params.treeMode ?? "all",
      compactFolders,
      respectGitignore,
      supportsOpenWith: openCaps.supportsOpenWith,
      fileManagerLabel: openCaps.fileManagerLabel,
      changedFiles: [],
      tree: [],
      comments: [],
      ...(detectError ? { error: detectError } : {}),
    }
  }

  recentRepos = await store.setActiveRepo(repo.repoRoot)
  const effectiveBaseRef = params.baseRef?.trim() || repo.defaultBase

  let changedFiles: ReviewInitResult["changedFiles"] = []
  let diffError: string | undefined
  try {
    changedFiles = await git.getChangedFiles(repo.repoRoot, diffTarget, effectiveBaseRef, dataDir)
  } catch (err) {
    diffError = err instanceof Error ? err.message : String(err)
  }

  // Default to All Files when there are zero changes so the user lands on a populated tree.
  const effectiveTreeMode: TreeMode = params.treeMode ?? (changedFiles.length > 0 ? "changed" : "all")

  const [tree, comments, turnSnap] = await Promise.all([
    git.getFileTree(repo.repoRoot, effectiveTreeMode, changedFiles, compactFolders, respectGitignore),
    store.getComments(repo.repoRoot),
    readTurnSnapshot(dataDir, repo.repoRoot),
  ])

  return {
    repo,
    recentRepos,
    chatWorkspaces,
    diffTarget,
    baseRef: effectiveBaseRef,
    treeMode: effectiveTreeMode,
    compactFolders,
    respectGitignore,
    supportsOpenWith: openCaps.supportsOpenWith,
    fileManagerLabel: openCaps.fileManagerLabel,
    ...(turnSnap ? { turnSnapshotAt: turnSnap.capturedAt } : {}),
    changedFiles,
    tree,
    comments,
    ...(params.filePath ? { initialFilePath: params.filePath } : {}),
    ...(diffError ? { error: diffError } : {}),
  }
}

const server = new McpServer({
  name: "agy-code-explorer",
  version: "0.2.2",
})

const UI_RESOURCE_META = {
  ui: {
    prefersBorder: false,
    permissions: {
      clipboardWrite: {},
    },
  },
}

server.registerResource(
  "code-explorer-app",
  APP_URI,
  {
    title: "Code Explorer UI",
    description: "Interactive Shiki diff viewer, repository file tree, and multi-line review comment workbench.",
    mimeType: "text/html;profile=mcp-app",
    _meta: UI_RESOURCE_META,
  },
  async () => {
    const htmlPath = resolveUiHtmlPath()
    const html = await fs.readFile(htmlPath, "utf8")
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: "text/html;profile=mcp-app",
          text: html,
          _meta: UI_RESOURCE_META,
        },
      ],
    }
  }
)

server.registerTool(
  "open_review",
  {
    title: "Code Explorer",
    description:
      "Open the interactive Code Explorer side pane (file tree, Shiki diff viewer with side-by-side/unified/file modes, rich previews for Markdown with images and Mermaid diagrams, CSV/TSV tables, standalone images/SVGs with visual Git diff, TypeScript IntelliSense, ripgrep search, and multi-line comment batching). Pass repoPath when inspecting a specific workspace.",
    inputSchema: {
      repoPath: z.string().optional().describe("Absolute path inside a git repository to inspect."),
      diffTarget: DIFF_TARGET_SCHEMA.optional().describe("Git comparison target."),
      baseRef: z.string().optional().describe("Base branch, tag, or commit ref for merge-base or custom diffs."),
      treeMode: TREE_MODE_SCHEMA.optional().describe("Show changed files tree or all workspace files tree."),
      filePath: z.string().optional().describe("Relative file path to select initially."),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Code Explorer" },
          { type: "global", title: "Code Explorer" },
        ],
      },
    },
  },
  async args => {
    const payload = await buildInitPayload(args)
    const summary = payload.repo
      ? `Opened Code Explorer for ${payload.repo.name} (${payload.repo.branch}) — ${payload.changedFiles.length} changed file(s), ${payload.comments.length} pending comment(s).`
      : "Opened Code Explorer. Select a git repository in the panel to begin."

    return {
      content: [{ type: "text", text: summary }],
      structuredContent: payload as unknown as Record<string, unknown>,
    }
  }
)

const APP_ONLY_META = { ui: { visibility: ["app"] } }

server.registerTool(
  "review_state",
  {
    title: "Load Review State",
    description: "App-only tool to load repository metadata, changed files, file tree, and saved comments.",
    inputSchema: {
      repoPath: z.string().optional(),
      diffTarget: DIFF_TARGET_SCHEMA.optional(),
      baseRef: z.string().optional(),
      treeMode: TREE_MODE_SCHEMA.optional(),
      compactFolders: z.boolean().optional(),
      respectGitignore: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async args => {
    const payload = await buildInitPayload(args)
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: payload as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_open_external",
  {
    title: "Open File Externally",
    description:
      "App-only tool to open a file, show the OS Open With dialog, or reveal its folder in the OS file manager.",
    inputSchema: {
      repoRoot: z.string(),
      relPath: z.string(),
      action: z.enum(["open-file", "reveal-location", "open-with"]),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, relPath, action }) => {
    const result = await openExternalPath(repoRoot, relPath, action)
    return {
      content: [{ type: "text", text: result.message }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_copy_clipboard",
  {
    title: "Copy Text to Clipboard",
    description:
      "App-only fallback tool to write text to the host OS clipboard when iframe clipboard APIs are blocked.",
    inputSchema: {
      text: z.string().max(2 * 1024 * 1024),
    },
    _meta: APP_ONLY_META,
  },
  async ({ text }) => {
    const result = await copyTextToClipboard(text)
    return {
      content: [{ type: "text", text: result.ok ? "ok" : (result.error ?? "failed") }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_file",
  {
    title: "Load File Diff",
    description: "App-only tool to load Shiki-highlighted split/unified diff and current file lines.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      diffTarget: DIFF_TARGET_SCHEMA,
      baseRef: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, diffTarget, baseRef }) => {
    const effectiveBase = baseRef?.trim() || "main"
    let changedFile
    try {
      const changedFiles = await git.getChangedFiles(repoRoot, diffTarget, effectiveBase, dataDir)
      changedFile = changedFiles.find(f => f.path === filePath)
    } catch {
      changedFile = undefined
    }

    const viewData = await git.getFileView(
      repoRoot,
      filePath,
      diffTarget,
      effectiveBase,
      changedFile,
      highlighter,
      dataDir
    )

    return {
      content: [{ type: "text", text: `${filePath} (${viewData.language})` }],
      structuredContent: viewData as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_browse_dirs",
  {
    title: "Browse Directories",
    description: "App-only tool to list local directories for picking a git repository.",
    inputSchema: {
      dirPath: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ dirPath }) => {
    const target = dirPath?.trim() || os.homedir()
    const result = await git.browseDirectories(target)
    return {
      content: [{ type: "text", text: result.currentPath }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_add_comment",
  {
    title: "Add Review Comment",
    description: "App-only tool to persist a single-line or multi-line review comment.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      side: z.enum(["new", "old", "file"]),
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
      codeSnippet: z.string(),
      body: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async args => {
    const startLine = Math.min(args.startLine, args.endLine)
    const endLine = Math.max(args.startLine, args.endLine)
    const comments = await store.addComment({
      ...args,
      startLine,
      endLine,
    })
    return {
      content: [{ type: "text", text: `${comments.length} comment(s)` }],
      structuredContent: { comments },
    }
  }
)

server.registerTool(
  "review_update_comment",
  {
    title: "Update Review Comment",
    description: "App-only tool to update an existing review comment.",
    inputSchema: {
      repoRoot: z.string(),
      id: z.string(),
      body: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, id, body }) => {
    const comments = await store.updateComment(repoRoot, id, body)
    return {
      content: [{ type: "text", text: `${comments.length} comment(s)` }],
      structuredContent: { comments },
    }
  }
)

server.registerTool(
  "review_delete_comment",
  {
    title: "Delete Review Comment",
    description: "App-only tool to remove a single review comment.",
    inputSchema: {
      repoRoot: z.string(),
      id: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, id }) => {
    const comments = await store.deleteComment(repoRoot, id)
    return {
      content: [{ type: "text", text: `${comments.length} comment(s)` }],
      structuredContent: { comments },
    }
  }
)

server.registerTool(
  "review_clear_comments",
  {
    title: "Clear Review Comments",
    description: "App-only tool to clear all pending comments for a repository.",
    inputSchema: {
      repoRoot: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot }) => {
    const comments = await store.clearComments(repoRoot)
    return {
      content: [{ type: "text", text: "cleared" }],
      structuredContent: { comments },
    }
  }
)

server.registerTool(
  "review_ts_hover",
  {
    title: "TypeScript Hover QuickInfo",
    description: "App-only tool returning Shiki-highlighted TypeScript type info and JSDoc at a line/column.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      line: z.number().int().min(1),
      col: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, line, col }) => {
    const result = await tsIntel.getHover(repoRoot, filePath, line, col)
    return {
      content: [{ type: "text", text: result.found ? (result.displayText ?? "ok") : "none" }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_ts_ctrl_click",
  {
    title: "TypeScript Ctrl+Click Navigation",
    description:
      "App-only tool for VS Code/Zed-style Ctrl+click: navigates to single in-repo definition, peeks external node_modules declarations, or peeks all references when clicking a declaration.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      line: z.number().int().min(1),
      col: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, line, col }) => {
    const result = await tsIntel.ctrlClick(repoRoot, filePath, line, col)
    return {
      content: [{ type: "text", text: result.kind }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_ts_references",
  {
    title: "TypeScript Find References",
    description: "App-only tool returning all project references with Shiki-highlighted context previews.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      line: z.number().int().min(1),
      col: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, line, col }) => {
    const result = await tsIntel.getReferences(repoRoot, filePath, line, col)
    return {
      content: [{ type: "text", text: `${result.locations.length} reference(s)` }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_search",
  {
    title: "Global Repository Search",
    description: "App-only tool for fast ripgrep-backed text and regex search across the active repository.",
    inputSchema: {
      repoRoot: z.string(),
      query: z.string(),
      caseSensitive: z.boolean().optional(),
      wholeWord: z.boolean().optional(),
      regex: z.boolean().optional(),
      respectGitignore: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, query, caseSensitive, wholeWord, regex, respectGitignore }) => {
    const result = await searchService.search(repoRoot, {
      query,
      caseSensitive,
      wholeWord,
      regex,
      respectGitignore,
    })
    return {
      content: [{ type: "text", text: `${result.matches.length} match(es)` }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_asset",
  {
    title: "Load Image Asset",
    description:
      "App-only tool to load a local repo image or SSRF-guarded external https:// image as a data: URI for Markdown and Image previews.",
    inputSchema: {
      repoRoot: z.string(),
      src: z.string(),
      sourceFilePath: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, src, sourceFilePath }) => {
    const result = await assets.resolveAsset(repoRoot, src, sourceFilePath)
    return {
      content: [{ type: "text", text: result.ok ? (result.mimeType ?? "image") : (result.error ?? "failed") }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_image_diff",
  {
    title: "Load Visual Image Diff",
    description: "App-only tool to load before/after image or SVG data: URIs across any git diff target.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      diffTarget: DIFF_TARGET_SCHEMA,
      baseRef: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, diffTarget, baseRef }) => {
    const effectiveBase = baseRef?.trim() || "main"
    let changedFile
    try {
      const changedFiles = await git.getChangedFiles(repoRoot, diffTarget, effectiveBase, dataDir)
      changedFile = changedFiles.find(f => f.path === filePath)
    } catch {
      changedFile = undefined
    }

    const result = await assets.loadImageDiff(git, repoRoot, filePath, diffTarget, effectiveBase, changedFile, dataDir)
    return {
      content: [{ type: "text", text: result.ok ? "ok" : (result.error ?? "failed") }],
      structuredContent: result as unknown as Record<string, unknown>,
    }
  }
)

server.registerTool(
  "review_search_preview",
  {
    title: "Load Search Result Preview",
    description: "App-only tool returning ±8 lines of Shiki-highlighted context around a search match.",
    inputSchema: {
      repoRoot: z.string(),
      filePath: z.string(),
      line: z.number().int().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ repoRoot, filePath, line }) => {
    const previewLines = await searchService.getPreview(repoRoot, filePath, line)
    return {
      content: [{ type: "text", text: `${previewLines.length} lines` }],
      structuredContent: { previewLines },
    }
  }
)

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch(err => {
  console.error("[agy-code-explorer] fatal error:", err)
  process.exit(1)
})
