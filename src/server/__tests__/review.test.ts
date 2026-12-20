import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { buildNestedFileTree, buildSplitRows, GitService, parseWorktreeListPorcelain } from "../git.js"
import { DebugLogger } from "../debug.js"
import { HighlighterService } from "../highlight.js"
import { copyTextToClipboard, openExternalPath } from "../os-open.js"
import { copyTextWithFallback } from "../../ui/lib/clipboard.js"
import { SearchService } from "../search.js"
import { ReviewStore } from "../store.js"
import { TsIntelService } from "../ts-intel.js"
import {
  captureWorkingTreeSnapshot,
  listChatSessionWorkspaces,
  readConversationWorkspaceState,
  sanitizeConversationId,
  writeTurnSnapshot,
} from "../turn-hook.js"
import { formatReviewMarkdown } from "../../shared/format.js"
import type { ChangedFile } from "../../shared/types.js"

const execFileAsync = promisify(execFile)

async function gitExec(cwd: string, args: string[]) {
  await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  })
}

describe("buildNestedFileTree", () => {
  it("preserves folder hierarchy for changed files and compacts single-child folder chains", () => {
    const changed: ChangedFile[] = [
      { path: "src/server/git.ts", status: "M", additions: 12, deletions: 4 },
      { path: "src/server/store.ts", status: "A", additions: 50, deletions: 0 },
      { path: "README.md", status: "M", additions: 2, deletions: 1 },
    ]
    const byPath = new Map(changed.map(c => [c.path, c]))
    const tree = buildNestedFileTree(
      changed.map(c => c.path),
      byPath
    )

    expect(tree).toHaveLength(2)
    expect(tree[0]).toMatchObject({
      kind: "dir",
      name: "src/server",
      path: "src/server",
      changedCount: 2,
      additions: 62,
      deletions: 4,
    })
    expect(tree[1]).toMatchObject({
      kind: "file",
      name: "README.md",
      status: "M",
    })

    const uncompacted = buildNestedFileTree(
      changed.map(c => c.path),
      byPath,
      false
    )
    expect(uncompacted[0]).toMatchObject({ kind: "dir", name: "src", path: "src" })
    if (uncompacted[0]?.kind === "dir") {
      expect(uncompacted[0].children[0]).toMatchObject({
        kind: "dir",
        name: "server",
        path: "src/server",
      })
    }
  })
})

describe("openExternalPath security", () => {
  it("rejects paths escaping the repository root", async () => {
    await expect(openExternalPath("/tmp", "../etc/passwd", "open-file")).rejects.toThrow(
      /outside the active repository/i
    )
  })
})

describe("clipboard helpers", () => {
  it("rejects empty text on server clipboard fallback", async () => {
    await expect(copyTextToClipboard("")).resolves.toEqual({ ok: false, error: "Nothing to copy." })
  })

  it("falls back to the server tool when browser clipboard APIs are blocked", async () => {
    const originalNavigator = globalThis.navigator
    const writeText = async () => {
      throw new Error("Permissions policy blocked clipboard-write")
    }
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText } },
      configurable: true,
    })

    try {
      const received: string[] = []
      const ok = await copyTextWithFallback("src/ui/components/FileTree.tsx", async text => {
        received.push(text)
        return true
      })
      expect(ok).toBe(true)
      expect(received).toEqual(["src/ui/components/FileTree.tsx"])

      const failed = await copyTextWithFallback("src/ui/App.tsx", async () => {
        throw new Error("clipboard backend failed")
      })
      expect(failed).toBe(false)
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
      })
    }
  })

  it("uses navigator.clipboard.writeText directly when allowed", async () => {
    const originalNavigator = globalThis.navigator
    const browserWritten: string[] = []
    Object.defineProperty(globalThis, "navigator", {
      value: {
        clipboard: {
          writeText: async (text: string) => {
            browserWritten.push(text)
          },
        },
      },
      configurable: true,
    })

    try {
      let serverCalled = false
      const ok = await copyTextWithFallback("README.md", async () => {
        serverCalled = true
        return true
      })
      expect(ok).toBe(true)
      expect(browserWritten).toEqual(["README.md"])
      expect(serverCalled).toBe(false)
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
      })
    }
  })
})

describe("buildSplitRows", () => {
  it("pairs modified lines with intra-line word highlights and tracks additions/deletions", () => {
    const oldText = 'const a = 1;\nconst greeting = "hello world";\n'
    const newText = 'const a = 1;\nconst greeting = "hello antigravity";\nconst extra = true;\n'

    const result = buildSplitRows(oldText, newText, [], [])
    expect(result.additions).toBe(2)
    expect(result.deletions).toBe(1)
    expect(result.rows.map(r => r.kind)).toEqual(["context", "modify", "add"])

    const modRow = result.rows[1]
    expect(modRow?.kind).toBe("modify")
    if (modRow?.kind === "modify") {
      expect(modRow.oldLine.highlights?.length).toBeGreaterThan(0)
      expect(modRow.newLine.highlights?.length).toBeGreaterThan(0)
    }
  })
})

describe("formatReviewMarkdown", () => {
  it("groups single-line and multi-line comments by file sorted by line number", () => {
    const md = formatReviewMarkdown(
      [
        {
          id: "2",
          repoRoot: "/repo",
          filePath: "src/app.ts",
          side: "new",
          startLine: 20,
          endLine: 25,
          codeSnippet: "const x = 1;\nconst y = 2;",
          body: "Extract this block into a helper.",
          createdAt: "2026-01-01T00:00:00Z",
        },
        {
          id: "1",
          repoRoot: "/repo",
          filePath: "src/app.ts",
          side: "new",
          startLine: 4,
          endLine: 4,
          codeSnippet: 'import foo from "bar";',
          body: "Unused import.",
          createdAt: "2026-01-01T00:00:00Z",
        },
      ],
      { repoName: "demo", branch: "feat/review", diffTarget: "uncommitted" }
    )

    expect(md).toContain("### `src/app.ts`")
    expect(md.indexOf("**L4**")).toBeLessThan(md.indexOf("**L20-L25**"))
    expect(md).toContain("Extract this block into a helper.")
  })
})

describe("HighlighterService", () => {
  it("produces dual-theme Shiki tokens for TypeScript lines", async () => {
    const hl = new HighlighterService()
    expect(hl.detectLanguage("src/index.tsx")).toBe("tsx")
    expect(hl.detectLanguage("Dockerfile")).toBe("dockerfile")

    const lines = await hl.highlightLines("const count: number = 42;\n", "typescript")
    expect(lines).toHaveLength(1)
    expect(lines[0]!.length).toBeGreaterThan(2)
    // Each token tuple has [text, lightColor, darkColor].
    expect(lines[0]![0]![1]).toMatch(/^#/)
    expect(lines[0]![0]![2]).toMatch(/^#/)
  })
})

describe("GitService & ReviewStore integration", () => {
  it("detects uncommitted, staged, merge-base diffs and persists comments", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-review-test-"))
    const dataDir = path.join(tmpDir, "data")
    const repoDir = path.join(tmpDir, "repo")
    await fs.mkdir(repoDir, { recursive: true })

    try {
      await gitExec(repoDir, ["init", "-b", "main"])
      await fs.mkdir(path.join(repoDir, "src"), { recursive: true })
      await fs.writeFile(path.join(repoDir, "src/a.ts"), "export const a = 1;\n")
      await fs.writeFile(path.join(repoDir, "src/b.ts"), "export const b = 2;\n")
      await gitExec(repoDir, ["add", "."])
      await gitExec(repoDir, ["commit", "-m", "init"])

      await gitExec(repoDir, ["checkout", "-b", "feat"])
      await fs.writeFile(path.join(repoDir, "src/a.ts"), "export const a = 10;\nexport const c = 3;\n")
      await gitExec(repoDir, ["add", "src/a.ts"])
      await gitExec(repoDir, ["commit", "-m", "feat change"])

      // Uncommitted edit + untracked file + gitignored file
      await fs.writeFile(path.join(repoDir, ".gitignore"), "ignored.log\n")
      await fs.writeFile(path.join(repoDir, "ignored.log"), "secret debug output\n")
      await fs.writeFile(path.join(repoDir, "src/b.ts"), "export const b = 20;\n")
      await fs.writeFile(path.join(repoDir, "src/new.ts"), "export const fresh = true;\n")

      const git = new GitService()
      const hl = new HighlighterService()
      const info = await git.detectRepo(repoDir)
      expect(info.branch).toBe("feat")
      expect(info.defaultBase).toBe("main")

      const uncommitted = await git.getChangedFiles(info.repoRoot, "uncommitted", "main")
      expect(uncommitted.map(f => `${f.status}:${f.path}`)).toEqual(["?:.gitignore", "M:src/b.ts", "?:src/new.ts"])

      const treeRespectingIgnore = await git.getFileTree(info.repoRoot, "all", uncommitted, true, true)
      expect(treeRespectingIgnore.some(n => n.kind === "file" && n.path === "ignored.log")).toBe(false)

      const treeShowingIgnored = await git.getFileTree(info.repoRoot, "all", uncommitted, true, false)
      const ignoredNode = treeShowingIgnored.find(n => n.kind === "file" && n.path === "ignored.log")
      expect(ignoredNode).toMatchObject({ kind: "file", path: "ignored.log", ignored: true })

      const prDiff = await git.getChangedFiles(info.repoRoot, "merge-base", "main")
      expect(prDiff.map(f => f.path)).toEqual([".gitignore", "src/a.ts", "src/b.ts", "src/new.ts"])

      const view = await git.getFileView(
        info.repoRoot,
        "src/a.ts",
        "merge-base",
        "main",
        prDiff.find(f => f.path === "src/a.ts"),
        hl
      )
      expect(view.language).toBe("typescript")
      expect(view.additions).toBe(2)
      expect(view.deletions).toBe(1)
      expect(view.currentLines).toHaveLength(2)

      const store = new ReviewStore(dataDir)
      const afterAdd = await store.addComment({
        repoRoot: info.repoRoot,
        filePath: "src/a.ts",
        side: "new",
        startLine: 1,
        endLine: 2,
        codeSnippet: "export const a = 10;\nexport const c = 3;",
        body: "Looks good, maybe rename c.",
      })
      expect(afterAdd).toHaveLength(1)

      // Capture a turn-start baseline while repo already has dirty & untracked files,
      // then modify one file and add one new file to verify last-turn isolates only turn changes.
      const treeSha = await captureWorkingTreeSnapshot(info.repoRoot)
      await writeTurnSnapshot(dataDir, info.repoRoot, {
        treeSha,
        capturedAt: new Date().toISOString(),
      })

      await fs.writeFile(path.join(repoDir, "src/b.ts"), "export const b = 99;\n")
      await fs.writeFile(path.join(repoDir, "src/turn-only.ts"), "export const turn = 1;\n")

      const lastTurnFiles = await git.getChangedFiles(info.repoRoot, "last-turn", "main", dataDir)
      expect(lastTurnFiles.map(f => `${f.status}:${f.path}`)).toEqual(["M:src/b.ts", "A:src/turn-only.ts"])

      const turnView = await git.getFileView(
        info.repoRoot,
        "src/b.ts",
        "last-turn",
        "main",
        lastTurnFiles[0],
        hl,
        dataDir
      )
      expect(turnView.additions).toBe(1)
      expect(turnView.deletions).toBe(1)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("TsIntelService (monorepo tsconfig, hover, Ctrl+click, external peek)", () => {
  it("resolves solution-style monorepo tsconfig, hovers JSDoc, jumps to def, peeks refs, and keeps node_modules in peek modal", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-ts-intel-"))
    try {
      // Solution-style root tsconfig pointing at packages/web
      await fs.writeFile(
        path.join(tmpDir, "tsconfig.json"),
        JSON.stringify({ files: [], references: [{ path: "./packages/web" }] })
      )
      await fs.mkdir(path.join(tmpDir, "packages/web/src"), { recursive: true })
      await fs.writeFile(
        path.join(tmpDir, "packages/web/tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
          },
          include: ["src"],
        })
      )

      // Fake external dependency inside node_modules
      await fs.mkdir(path.join(tmpDir, "packages/web/node_modules/fake-lib"), { recursive: true })
      await fs.writeFile(
        path.join(tmpDir, "packages/web/node_modules/fake-lib/package.json"),
        JSON.stringify({ name: "fake-lib", types: "index.d.ts" })
      )
      await fs.writeFile(
        path.join(tmpDir, "packages/web/node_modules/fake-lib/index.d.ts"),
        "export interface ExternalConfig {\n  timeoutMs: number;\n}\n"
      )

      await fs.mkdir(path.join(tmpDir, "packages/web/scripts"), { recursive: true })
      await fs.writeFile(
        path.join(tmpDir, "packages/web/scripts/helper.mjs"),
        "function buildTag(name) {\n  return `tag:${name}`;\n}\nexport const out = buildTag('ok');\n"
      )
      await fs.writeFile(path.join(tmpDir, "packages/web/src/styles.css"), "body { color: red; }\n")
      await fs.writeFile(
        path.join(tmpDir, "packages/web/src/util.ts"),
        "/** Formats a friendly greeting. */\nexport function greet(name: string): string {\n  return `hi ${name}`;\n}\n"
      )
      await fs.writeFile(
        path.join(tmpDir, "packages/web/src/app.ts"),
        'import type { ExternalConfig } from "fake-lib";\nimport { greet } from "./util";\nimport "./styles.css";\nconst cfg: ExternalConfig = { timeoutMs: 500 };\nexport const msg = greet("world") + cfg.timeoutMs;\n'
      )

      const hl = new HighlighterService()
      const intel = new TsIntelService(hl)

      // 1. Hover on `greet` usage in app.ts (line 5, col 20)
      const hover = await intel.getHover(tmpDir, "packages/web/src/app.ts", 5, 20)
      expect(hover.found).toBe(true)
      expect(hover.displayText).toContain("greet(name: string): string")
      expect(hover.documentation).toContain("Formats a friendly greeting")
      expect(hover.tsconfigPath).toBe("packages/web/tsconfig.json")

      // 2. Ctrl+click on `greet` usage -> direct navigation to util.ts line 2
      const nav = await intel.ctrlClick(tmpDir, "packages/web/src/app.ts", 5, 20)
      expect(nav).toMatchObject({
        kind: "navigate",
        target: { filePath: "packages/web/src/util.ts", line: 2 },
      })

      // 3. Ctrl+click on `greet` declaration in util.ts (line 2, col 17) -> peek references
      const refs = await intel.ctrlClick(tmpDir, "packages/web/src/util.ts", 2, 17)
      expect(refs.kind).toBe("peek-references")
      if (refs.kind === "peek-references") {
        expect(refs.locations.length).toBeGreaterThanOrEqual(2)
        expect(refs.locations.some(l => l.filePath === "packages/web/src/app.ts")).toBe(true)
        expect(refs.locations[0]?.previewLines.some(ln => ln.isTarget)).toBe(true)
      }

      // 4. Ctrl+click on `ExternalConfig` (line 4, col 13) -> peek-definition in node_modules (no navigate!)
      const extDef = await intel.ctrlClick(tmpDir, "packages/web/src/app.ts", 4, 13)
      expect(extDef.kind).toBe("peek-definition")
      if (extDef.kind === "peek-definition") {
        expect(extDef.locations[0]?.isExternal).toBe(true)
        expect(extDef.locations[0]?.displayPath).toContain("node_modules/fake-lib/index.d.ts")
      }

      // 5. Ctrl+click on TS import path `"./util"` (line 2, col 23) -> navigates to util.ts line 1
      const tsImportNav = await intel.ctrlClick(tmpDir, "packages/web/src/app.ts", 2, 23)
      expect(tsImportNav).toMatchObject({
        kind: "navigate",
        target: { filePath: "packages/web/src/util.ts", line: 1 },
      })

      // 6. Ctrl+click on CSS import path `"./styles.css"` (line 3, col 9) -> navigates to styles.css line 1
      const cssImportNav = await intel.ctrlClick(tmpDir, "packages/web/src/app.ts", 3, 9)
      expect(cssImportNav).toMatchObject({
        kind: "navigate",
        target: { filePath: "packages/web/src/styles.css", line: 1 },
      })

      // 7. Ctrl+click on external package import `"fake-lib"` (line 1, col 38) -> peeks index.d.ts
      const extImportPeek = await intel.ctrlClick(tmpDir, "packages/web/src/app.ts", 1, 38)
      expect(extImportPeek.kind).toBe("peek-definition")
      if (extImportPeek.kind === "peek-definition") {
        expect(extImportPeek.locations[0]?.isExternal).toBe(true)
        expect(extImportPeek.locations[0]?.displayPath).toContain("node_modules/fake-lib/index.d.ts")
      }

      // 8. JS/MJS file outside tsconfig `include` (without allowJs) still resolves hover and Ctrl+click
      const mjsHover = await intel.getHover(tmpDir, "packages/web/scripts/helper.mjs", 4, 21)
      expect(mjsHover.found).toBe(true)
      expect(mjsHover.displayText).toContain("buildTag")

      const mjsNav = await intel.ctrlClick(tmpDir, "packages/web/scripts/helper.mjs", 4, 21)
      expect(mjsNav).toMatchObject({
        kind: "navigate",
        target: { filePath: "packages/web/scripts/helper.mjs", line: 1 },
      })
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("SearchService (ripgrep global search & preview)", () => {
  it("supports literal, regex, case-sensitive, whole-word, UTF-8 offsets, gitignore toggle, and Shiki previews", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-search-test-"))
    try {
      await gitExec(tmpDir, ["init", "-b", "main"])
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "ignored.txt\n")
      await fs.writeFile(path.join(tmpDir, "ignored.txt"), "secretToken inside ignored file\n")
      await fs.mkdir(path.join(tmpDir, "src"), { recursive: true })
      await fs.writeFile(
        path.join(tmpDir, "src/hello.ts"),
        'const título = "olá";\nexport function greetUser(name: string) {\n  return `${título} ${name}`;\n}\nconst greeting = "hello";\n'
      )

      const hl = new HighlighterService()
      const search = new SearchService(hl)

      // Literal case-insensitive search + initial Shiki preview
      const res1 = await search.search(tmpDir, { query: "GREETUSER" })
      expect(res1.matches).toHaveLength(1)
      expect(res1.matches[0]).toMatchObject({ filePath: "src/hello.ts", line: 2 })
      expect(res1.initialPreview?.some(l => l.isTarget && l.lineNumber === 2)).toBe(true)

      // Regex + UTF-8 multi-byte offset check (after "título" with accented í)
      const resUtf8 = await search.search(tmpDir, { query: "olá", regex: false })
      expect(resUtf8.matches).toHaveLength(1)
      const m = resUtf8.matches[0]!
      expect(m.lineText.slice(m.col, m.endCol)).toBe("olá")

      // Whole word distinguishes `greetUser` from `greeting`
      const resWord = await search.search(tmpDir, { query: "greeting", wholeWord: true })
      expect(resWord.matches).toHaveLength(1)
      expect(resWord.matches[0]?.line).toBe(5)

      // Invalid regex returns structured error cleanly
      const badRegex = await search.search(tmpDir, { query: "[unclosed", regex: true })
      expect(badRegex.error).toBeTruthy()
      expect(badRegex.matches).toEqual([])

      // Respects .gitignore by default; shows ignored file when respectGitignore is false
      const hiddenIgnored = await search.search(tmpDir, { query: "secretToken", respectGitignore: true })
      expect(hiddenIgnored.matches).toHaveLength(0)

      const shownIgnored = await search.search(tmpDir, { query: "secretToken", respectGitignore: false })
      expect(shownIgnored.matches).toHaveLength(1)
      expect(shownIgnored.matches[0]?.filePath).toBe("ignored.txt")
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("DebugLogger (opt-in diagnostics)", () => {
  it("stays disabled by default and writes JSONL when debug.enabled or env var is active", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-debug-test-"))
    const prevEnv = process.env.AGY_CODE_EXPLORER_DEBUG
    delete process.env.AGY_CODE_EXPLORER_DEBUG

    try {
      const logger = new DebugLogger(tmpDir)
      expect(logger.isEnabled()).toBe(false)
      await logger.write("server", "should.not.write", { a: 1 })
      await expect(fs.access(logger.getLogPath())).rejects.toThrow()

      // Enable via flag file
      await fs.writeFile(path.join(tmpDir, "debug.enabled"), "", "utf8")
      expect(logger.isEnabled()).toBe(true)
      await logger.write("server", "tool.open_review", { chosenRepoRoot: "/repo" })
      await logger.write("ui", "ui.visibilitychange", { visibilityState: "visible" })

      const raw = await fs.readFile(logger.getLogPath(), "utf8")
      const lines = raw
        .trim()
        .split("\n")
        .map(line => JSON.parse(line) as { source: string; event: string; data?: Record<string, unknown> })
      expect(lines).toHaveLength(2)
      expect(lines[0]).toMatchObject({ source: "server", event: "tool.open_review", data: { chosenRepoRoot: "/repo" } })
      expect(lines[1]).toMatchObject({ source: "ui", event: "ui.visibilitychange" })

      // Remove flag file, enable via env var
      await fs.rm(path.join(tmpDir, "debug.enabled"))
      expect(logger.isEnabled()).toBe(false)
      process.env.AGY_CODE_EXPLORER_DEBUG = "1"
      expect(logger.isEnabled()).toBe(true)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.AGY_CODE_EXPLORER_DEBUG
      } else {
        process.env.AGY_CODE_EXPLORER_DEBUG = prevEnv
      }
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("redacts secret env values and skips recursive review_debug_log RPC frames", () => {
    const envSummary = DebugLogger.collectSafeEnv({
      PLUGIN_DATA: "/tmp/plugin-data",
      ANTIGRAVITY_CONVERSATION_ID: "conv-123",
      ANTIGRAVITY_CSRF_TOKEN: "super-secret-token",
    })
    expect(envSummary.values).toEqual({
      PLUGIN_DATA: "/tmp/plugin-data",
      ANTIGRAVITY_CONVERSATION_ID: "conv-123",
    })
    expect(envSummary.matchingKeys).toEqual(["ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_CSRF_TOKEN", "PLUGIN_DATA"])
    expect(JSON.stringify(envSummary)).not.toContain("super-secret-token")

    expect(
      DebugLogger.summarizeRpcMessage({
        method: "tools/call",
        id: 5,
        params: { name: "review_debug_log", arguments: { event: "x" } },
      })
    ).toBeNull()

    expect(
      DebugLogger.summarizeRpcMessage({
        method: "tools/call",
        id: 6,
        params: { name: "open_review", arguments: {}, _meta: { conversationId: "c1" } },
      })
    ).toMatchObject({
      method: "tools/call",
      id: 6,
      toolName: "open_review",
      meta: { conversationId: "c1" },
    })
  })
})

function runTurnHookScript(payload: Record<string, unknown>, dataDir: string): Promise<string> {
  const scriptPath = path.resolve(process.cwd(), "scripts", "turn-hook.mjs")
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, PLUGIN_DATA: dataDir },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", chunk => {
      stdout += String(chunk)
    })
    child.stderr.on("data", chunk => {
      stderr += String(chunk)
    })
    child.on("error", reject)
    child.on("close", code => {
      if (code === 0) resolve(stdout)
      else reject(new Error(`turn-hook exited ${code}: ${stderr}`))
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

describe("Per-conversation workspace tracking & git worktrees", () => {
  it("isolates parallel chat workspaces via SessionStart/PreInvocation and discovers sibling worktrees", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-worktree-test-"))
    const dataDir = path.join(tmpDir, "plugin-data")
    const mainRepo = path.join(tmpDir, "repo-main")
    const wtDir = path.join(tmpDir, "repo-wt-feat")
    await fs.mkdir(mainRepo, { recursive: true })

    try {
      await gitExec(mainRepo, ["init", "-b", "main"])
      await fs.writeFile(path.join(mainRepo, "README.md"), "# main\n")
      await gitExec(mainRepo, ["add", "."])
      await gitExec(mainRepo, ["commit", "-m", "init"])
      await gitExec(mainRepo, ["worktree", "add", "-b", "feat/parallel", wtDir])

      const git = new GitService()
      const worktrees = await git.listWorktrees(wtDir)
      expect(worktrees).toHaveLength(2)
      const mainWt = worktrees.find(w => w.isMain)
      const featWt = worktrees.find(w => w.branch === "feat/parallel")
      expect(mainWt).toMatchObject({ branch: "main", isMain: true, isCurrent: false })
      expect(featWt).toMatchObject({ branch: "feat/parallel", isMain: false, isCurrent: true })

      // Chat A starts in mainRepo via SessionStart; Chat B runs PreInvocation in wtDir.
      const outA = await runTurnHookScript(
        { hookEventName: "SessionStart", conversationId: "chat-a", workspacePaths: [mainRepo] },
        dataDir
      )
      expect(outA.trim()).toBe("{}")

      const outB = await runTurnHookScript(
        {
          hookEventName: "PreInvocation",
          invocationNum: 0,
          conversationId: "chat-b",
          workspacePaths: [wtDir],
        },
        dataDir
      )
      expect(outB.trim()).toBe("{}")

      // Follow-up PreInvocation (invocationNum: 1) for Chat C should exit early without recording.
      await runTurnHookScript(
        {
          hookEventName: "PreInvocation",
          invocationNum: 1,
          conversationId: "chat-c-ignored",
          workspacePaths: [wtDir],
        },
        dataDir
      )

      const stateA = await readConversationWorkspaceState(dataDir, "chat-a")
      const stateB = await readConversationWorkspaceState(dataDir, "chat-b")
      const stateC = await readConversationWorkspaceState(dataDir, "chat-c-ignored")

      const realMain = await fs.realpath(mainRepo)
      const realWt = await fs.realpath(wtDir)
      expect(stateA?.workspaces).toEqual([realMain])
      expect(stateB?.workspaces).toEqual([realWt])
      expect(stateC).toBeNull()

      const sessions = await listChatSessionWorkspaces(dataDir)
      expect(sessions.map(s => s.conversationId ?? "").toSorted((a, b) => a.localeCompare(b))).toEqual([
        "chat-a",
        "chat-b",
      ])
      expect(sanitizeConversationId("../evil")).toBeNull()
      expect(sanitizeConversationId("5b95e8fb-1627-48bb-ac63-bb249fb01021")).toBe(
        "5b95e8fb-1627-48bb-ac63-bb249fb01021"
      )
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("parses git worktree list --porcelain including detached and bare stanzas", () => {
    const raw = [
      "worktree /repos/app",
      "HEAD 1111111",
      "branch refs/heads/main",
      "",
      "worktree /repos/app-wt",
      "HEAD 2222222",
      "detached",
      "",
      "worktree /repos/bare.git",
      "bare",
      "",
    ].join("\n")

    const parsed = parseWorktreeListPorcelain(raw, "/repos/app-wt")
    expect(parsed).toEqual([
      { path: "/repos/app", branch: "main", head: "1111111", isMain: true, isCurrent: false },
      {
        path: "/repos/app-wt",
        branch: null,
        head: "2222222",
        isMain: false,
        isCurrent: true,
        isDetached: true,
      },
      { path: "/repos/bare.git", branch: null, head: "", isMain: false, isCurrent: false, isBare: true },
    ])
  })
})
