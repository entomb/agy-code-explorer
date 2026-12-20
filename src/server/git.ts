import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { diffLines, diffWordsWithSpace } from "diff"
import type {
  ChangedFile,
  DiffLine,
  DiffTarget,
  DirectoryBrowseResult,
  FileStatus,
  FileTreeDirNode,
  FileTreeFileNode,
  FileTreeNode,
  FileViewData,
  GitWorktreeInfo,
  RepoInfo,
  SplitRow,
  TreeMode,
  WordHighlight,
} from "../shared/types.js"
import { detectPreviewKind } from "../shared/preview.js"
import type { HighlighterService } from "./highlight.js"
import { captureWorkingTreeSnapshot, readTurnSnapshot } from "./turn-hook.js"

const execFileAsync = promisify(execFile)

/** Guard against blowing memory or iframe limits on huge generated/minified files. */
const MAX_FILE_BYTES = 1_500_000
const MAX_DIFF_LINES = 8_000

interface RawFileDiff {
  oldContent: string
  newContent: string
  binary: boolean
  tooLarge: boolean
  message?: string
}

export class GitService {
  private async runGit(repoRoot: string, args: string[]): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd: repoRoot,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    })
    return stdout
  }

  private async tryGit(repoRoot: string, args: string[]): Promise<string | null> {
    try {
      return await this.runGit(repoRoot, args)
    } catch {
      return null
    }
  }

  /**
   * Resolves any directory inside a git repository to its root and gathers
   * branch metadata (current branch, default base ref, upstream, local/remote refs).
   */
  async detectRepo(inputPath: string): Promise<RepoInfo> {
    const resolved = path.resolve(inputPath)
    const rootOut = await this.runGit(resolved, ["rev-parse", "--show-toplevel"])
    const repoRoot = rootOut.trim()
    const name = path.basename(repoRoot)

    const branchOut = await this.tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
    const branch = branchOut?.trim() || "HEAD"

    const upstreamOut = await this.tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
    const upstream = upstreamOut?.trim() || null

    const defaultBase = await this.detectDefaultBase(repoRoot)

    const refsOut = await this.tryGit(repoRoot, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)",
      "refs/heads",
      "refs/remotes",
    ])
    const branches = (refsOut ?? "")
      .split("\n")
      .map(s => s.trim())
      .filter(s => s.length > 0 && !s.endsWith("/HEAD"))
      .slice(0, 60)

    return { repoRoot, name, branch, defaultBase, upstream, branches }
  }

  /** Lists all non-bare git worktrees attached to the repository containing `repoRoot`. */
  async listWorktrees(repoRoot: string): Promise<GitWorktreeInfo[]> {
    const out = await this.tryGit(repoRoot, ["worktree", "list", "--porcelain"])
    if (!out) return []
    const currentResolved = path.resolve(repoRoot)
    const entries = parseWorktreeListPorcelain(out, currentResolved)
    return entries.filter(entry => !entry.isBare)
  }

  private async detectDefaultBase(repoRoot: string): Promise<string> {
    const originHead = await this.tryGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
    if (originHead?.trim()) {
      const stripped = originHead.trim().replace(/^origin\//, "")
      const localExists = await this.tryGit(repoRoot, ["rev-parse", "--verify", stripped])
      if (localExists) return stripped
      return originHead.trim()
    }

    for (const candidate of ["main", "master", "origin/main", "origin/master"]) {
      const ok = await this.tryGit(repoRoot, ["rev-parse", "--verify", candidate])
      if (ok) return candidate
    }
    return "HEAD"
  }

  /** Browses directories on disk to help pick a repository without manually typing full paths. */
  async browseDirectories(targetPath: string): Promise<DirectoryBrowseResult> {
    const resolved = path.resolve(targetPath)
    const isGitRepo = (await this.tryGit(resolved, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true"
    const parent = path.dirname(resolved)
    const parentPath = parent !== resolved ? parent : null

    const dirents = await fs.readdir(resolved, { withFileTypes: true })
    const dirs = dirents
      .filter(d => d.isDirectory() && !d.name.startsWith("."))
      .toSorted((a, b) => a.name.localeCompare(b.name))

    const entries = await Promise.all(
      dirs.slice(0, 120).map(async d => {
        const full = path.join(resolved, d.name)
        let childIsGit = false
        try {
          await fs.access(path.join(full, ".git"))
          childIsGit = true
        } catch {
          childIsGit = false
        }
        return { name: d.name, path: full, isGitRepo: childIsGit }
      })
    )

    // Put git repositories first so they are quick to pick.
    entries.sort((a, b) => Number(b.isGitRepo) - Number(a.isGitRepo) || a.name.localeCompare(b.name))

    return { currentPath: resolved, parentPath, homePath: os.homedir(), isGitRepo, entries }
  }

  private async resolveCompareRef(
    repoRoot: string,
    target: DiffTarget,
    baseRef: string,
    dataDir?: string
  ): Promise<{ oldRef: string | null; newRef: string | null; includeUntracked: boolean }> {
    const hasHead = (await this.tryGit(repoRoot, ["rev-parse", "--verify", "HEAD"])) !== null

    switch (target) {
      case "uncommitted":
        return { oldRef: hasHead ? "HEAD" : null, newRef: null, includeUntracked: true }
      case "last-turn": {
        if (!dataDir) {
          throw new Error("Turn snapshot storage is unavailable.")
        }
        const snap = await readTurnSnapshot(dataDir, repoRoot)
        if (!snap) {
          throw new Error(
            "No turn baseline recorded yet for this repo. Send a message in this workspace (or capture a baseline) to diff the next turn."
          )
        }
        const exists = await this.tryGit(repoRoot, ["cat-file", "-e", snap.treeSha])
        if (exists === null) {
          throw new Error("Previous turn snapshot was garbage-collected. Capture a fresh baseline or start a new turn.")
        }
        return { oldRef: snap.treeSha, newRef: null, includeUntracked: false }
      }
      case "merge-base": {
        const ref = baseRef.trim() || (await this.detectDefaultBase(repoRoot))
        if (!hasHead) return { oldRef: null, newRef: null, includeUntracked: true }
        const mb = await this.tryGit(repoRoot, ["merge-base", ref, "HEAD"])
        return { oldRef: mb?.trim() || ref, newRef: null, includeUntracked: true }
      }
      case "local-vs-remote": {
        const upstream = await this.tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        if (!upstream?.trim()) {
          throw new Error("No upstream tracking branch is configured for the current branch.")
        }
        return { oldRef: upstream.trim(), newRef: null, includeUntracked: true }
      }
      case "last-commit": {
        if (!hasHead) throw new Error("Repository has no commits yet.")
        const hasParent = (await this.tryGit(repoRoot, ["rev-parse", "--verify", "HEAD~1"])) !== null
        return { oldRef: hasParent ? "HEAD~1" : null, newRef: "HEAD", includeUntracked: false }
      }
      case "custom": {
        const ref = baseRef.trim()
        if (!ref) throw new Error("Select a branch, tag, or commit ref to compare against.")
        const verified = await this.tryGit(repoRoot, ["rev-parse", "--verify", ref])
        if (!verified) throw new Error(`Git ref "${ref}" could not be resolved.`)
        return { oldRef: ref, newRef: null, includeUntracked: true }
      }
    }
  }

  async getChangedFiles(
    repoRoot: string,
    target: DiffTarget,
    baseRef: string,
    dataDir?: string
  ): Promise<ChangedFile[]> {
    const { oldRef, newRef, includeUntracked } = await this.resolveCompareRef(repoRoot, target, baseRef, dataDir)
    const files = new Map<string, ChangedFile>()

    // For last-turn, compare turn-start tree SHA against an ephemeral snapshot of the
    // current working tree so pre-existing untracked files don't pollute the turn diff.
    let diffRangeArgs: string[] | null
    if (target === "last-turn" && oldRef) {
      const currentTreeSha = await captureWorkingTreeSnapshot(repoRoot)
      diffRangeArgs = [oldRef, currentTreeSha]
    } else {
      diffRangeArgs = this.buildDiffRangeArgs(oldRef, newRef)
    }

    if (diffRangeArgs !== null) {
      const [statusOut, numstatOut] = await Promise.all([
        this.tryGit(repoRoot, ["diff", "--name-status", "-M", "-z", ...diffRangeArgs]),
        this.tryGit(repoRoot, ["diff", "--numstat", "-M", "-z", ...diffRangeArgs]),
      ])

      if (statusOut) {
        this.parseNameStatusZ(statusOut, files)
      }
      if (numstatOut) {
        this.parseNumstatZ(numstatOut, files)
      }
    }

    if (includeUntracked) {
      const untrackedOut = await this.tryGit(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
      if (untrackedOut) {
        const paths = untrackedOut.split("\0").filter(p => p.length > 0)
        await Promise.all(
          paths.map(async relPath => {
            if (files.has(relPath)) return
            const stats = await this.countWorkingFileLines(path.join(repoRoot, relPath))
            files.set(relPath, {
              path: relPath,
              status: "?",
              additions: stats.lines,
              deletions: 0,
              binary: stats.binary,
            })
          })
        )
      }
    }

    return [...files.values()].toSorted((a, b) => a.path.localeCompare(b.path))
  }

  private buildDiffRangeArgs(oldRef: string | null, newRef: string | null): string[] | null {
    // Empty repository with no HEAD yet: handle staged via empty tree hash.
    const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

    if (newRef === ":INDEX:") {
      return ["--cached", oldRef ?? EMPTY_TREE]
    }
    if (oldRef === ":INDEX:") {
      return []
    }
    if (oldRef && newRef) {
      return [oldRef, newRef]
    }
    if (!oldRef && newRef) {
      return [EMPTY_TREE, newRef]
    }
    if (oldRef && !newRef) {
      return [oldRef]
    }
    return null
  }

  private parseNameStatusZ(raw: string, out: Map<string, ChangedFile>): void {
    const parts = raw.split("\0")
    let i = 0
    while (i < parts.length) {
      const statusToken = parts[i++]
      if (!statusToken) continue

      const code = statusToken[0]
      if (code === "R" || code === "C") {
        const oldPath = parts[i++] ?? ""
        const newPath = parts[i++] ?? ""
        if (newPath) {
          out.set(newPath, {
            path: newPath,
            oldPath,
            status: "R",
            additions: 0,
            deletions: 0,
          })
        }
      } else {
        const filePath = parts[i++] ?? ""
        if (!filePath) continue
        const status: FileStatus = code === "A" ? "A" : code === "D" ? "D" : "M"
        out.set(filePath, {
          path: filePath,
          status,
          additions: 0,
          deletions: 0,
        })
      }
    }
  }

  private parseNumstatZ(raw: string, out: Map<string, ChangedFile>): void {
    const parts = raw.split("\0")
    let i = 0
    while (i < parts.length) {
      const token = parts[i++]
      if (!token) continue

      const tabParts = token.split("\t")
      if (tabParts.length < 3) continue

      const addStr = tabParts[0] ?? "0"
      const delStr = tabParts[1] ?? "0"
      let filePath = tabParts[2] ?? ""

      // With -z, renames emit an empty 3rd tab field followed by oldPath\0newPath\0.
      if (filePath === "") {
        i++ // skip oldPath
        filePath = parts[i++] ?? ""
      }

      if (!filePath) continue
      const binary = addStr === "-" || delStr === "-"
      const additions = binary ? 0 : Number.parseInt(addStr, 10) || 0
      const deletions = binary ? 0 : Number.parseInt(delStr, 10) || 0

      const existing = out.get(filePath)
      if (existing) {
        existing.additions = additions
        existing.deletions = deletions
        if (binary) existing.binary = true
      } else {
        out.set(filePath, {
          path: filePath,
          status: "M",
          additions,
          deletions,
          binary,
        })
      }
    }
  }

  private async countWorkingFileLines(absPath: string): Promise<{ lines: number; binary: boolean }> {
    try {
      const stat = await fs.stat(absPath)
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        return { lines: 0, binary: stat.size <= MAX_FILE_BYTES }
      }
      const buf = await fs.readFile(absPath)
      if (this.looksBinary(buf)) {
        return { lines: 0, binary: true }
      }
      const text = buf.toString("utf8")
      if (text.length === 0) return { lines: 0, binary: false }
      return { lines: text.split("\n").length, binary: false }
    } catch {
      return { lines: 0, binary: false }
    }
  }

  /**
   * Builds a nested folder tree for either changed files only ('changed')
   * or all tracked + non-ignored workspace files ('all'), keeping git status badges.
   */
  async getFileTree(
    repoRoot: string,
    mode: TreeMode,
    changedFiles: ChangedFile[],
    compactFolders = true,
    respectGitignore = true
  ): Promise<FileTreeNode[]> {
    const changedByPath = new Map(changedFiles.map(f => [f.path, f]))
    const ignoredPaths = new Set<string>()

    let allPaths: string[]
    if (mode === "changed") {
      allPaths = changedFiles.map(f => f.path)
    } else {
      const trackedOut = await this.tryGit(repoRoot, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
      const pathSet = new Set<string>((trackedOut ?? "").split("\0").filter(p => p.length > 0))
      // Keep deleted files visible in the tree too so reviewers see removals.
      for (const f of changedFiles) {
        pathSet.add(f.path)
      }

      if (!respectGitignore) {
        const extraIgnored = await this.listIgnoredFilesBounded(repoRoot, 2500)
        for (const p of extraIgnored) {
          if (!pathSet.has(p)) {
            pathSet.add(p)
            ignoredPaths.add(p)
          }
        }
      }

      allPaths = [...pathSet].toSorted((a, b) => a.localeCompare(b))
    }

    return buildNestedFileTree(allPaths, changedByPath, compactFolders, ignoredPaths)
  }

  /**
   * Lists gitignored files when the user disables `.gitignore` filtering.
   * Skips heavy dependency caches (`node_modules`, `.git`) and caps total entries
   * so toggling ignored files stays fast even in large monorepos.
   */
  private async listIgnoredFilesBounded(repoRoot: string, limit: number): Promise<string[]> {
    const ignoredOut = await this.tryGit(repoRoot, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
    ])
    if (!ignoredOut) return []

    const SKIP_DIRS = new Set([".git", "node_modules", ".pnpm-store"])
    const results: string[] = []

    const walkDir = async (relDir: string): Promise<void> => {
      if (results.length >= limit) return
      const absDir = path.join(repoRoot, relDir)
      let entries
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (results.length >= limit) break
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue
          const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
          await walkDir(nextRel)
        } else if (entry.isFile() || entry.isSymbolicLink()) {
          const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
          results.push(nextRel)
        }
      }
    }

    const rawEntries = ignoredOut.split("\0").filter(p => p.length > 0)
    for (const raw of rawEntries) {
      if (results.length >= limit) break
      const clean = raw.replace(/\/$/, "")
      const segments = clean.split("/")
      if (segments.some(s => SKIP_DIRS.has(s))) continue

      if (raw.endsWith("/")) {
        await walkDir(clean)
      } else {
        results.push(clean)
      }
    }

    return results
  }

  async getFileView(
    repoRoot: string,
    filePath: string,
    target: DiffTarget,
    baseRef: string,
    changedFile: ChangedFile | undefined,
    highlighter: HighlighterService,
    dataDir?: string
  ): Promise<FileViewData> {
    const language = highlighter.detectLanguage(filePath)
    const previewKind = detectPreviewKind(filePath, language)

    // Raster images are loaded on demand via review_asset / review_image_diff with a higher byte cap.
    if (previewKind === "image") {
      return {
        filePath,
        oldPath: changedFile?.oldPath,
        status: changedFile?.status,
        language,
        previewKind,
        binary: true,
        additions: changedFile?.additions ?? 0,
        deletions: changedFile?.deletions ?? 0,
        hasDiff: Boolean(changedFile),
        splitRows: [],
        currentLines: [],
      }
    }

    const raw = await this.loadRawFilePair(repoRoot, filePath, target, baseRef, changedFile, dataDir)

    if (raw.binary) {
      return {
        filePath,
        oldPath: changedFile?.oldPath,
        status: changedFile?.status,
        language,
        ...(previewKind ? { previewKind } : {}),
        binary: true,
        message: "Binary file cannot be rendered as text diff.",
        additions: changedFile?.additions ?? 0,
        deletions: changedFile?.deletions ?? 0,
        hasDiff: Boolean(changedFile),
        splitRows: [],
        currentLines: [],
      }
    }

    if (raw.tooLarge) {
      return {
        filePath,
        oldPath: changedFile?.oldPath,
        status: changedFile?.status,
        language,
        ...(previewKind ? { previewKind } : {}),
        tooLarge: true,
        message: raw.message ?? "File is too large to render interactively.",
        additions: changedFile?.additions ?? 0,
        deletions: changedFile?.deletions ?? 0,
        hasDiff: Boolean(changedFile),
        splitRows: [],
        currentLines: [],
      }
    }

    const oldLinesRaw = splitContentLines(raw.oldContent)
    const newLinesRaw = splitContentLines(raw.newContent)

    if (oldLinesRaw.length > MAX_DIFF_LINES || newLinesRaw.length > MAX_DIFF_LINES) {
      return {
        filePath,
        oldPath: changedFile?.oldPath,
        status: changedFile?.status,
        language,
        ...(previewKind ? { previewKind } : {}),
        tooLarge: true,
        message: `File has ${Math.max(oldLinesRaw.length, newLinesRaw.length)} lines (limit ${MAX_DIFF_LINES}).`,
        additions: changedFile?.additions ?? 0,
        deletions: changedFile?.deletions ?? 0,
        hasDiff: Boolean(changedFile),
        splitRows: [],
        currentLines: [],
      }
    }

    const [oldTokensPerLine, newTokensPerLine] = await Promise.all([
      raw.oldContent.length > 0 ? highlighter.highlightLines(raw.oldContent, language) : Promise.resolve([]),
      raw.newContent.length > 0 ? highlighter.highlightLines(raw.newContent, language) : Promise.resolve([]),
    ])

    const currentLines: DiffLine[] = newLinesRaw.map((text, idx) => ({
      lineNumber: idx + 1,
      text,
      tokens: newTokensPerLine[idx] ?? [[text, "#24292f", "#e6edf3"]],
    }))

    const hasDiff = raw.oldContent !== raw.newContent
    let splitRows: SplitRow[]
    let additions = 0
    let deletions = 0

    if (!hasDiff) {
      splitRows = currentLines.map(line => ({
        kind: "context",
        oldLine: line,
        newLine: line,
      }))
    } else {
      const built = buildSplitRows(raw.oldContent, raw.newContent, oldTokensPerLine, newTokensPerLine)
      splitRows = built.rows
      additions = built.additions
      deletions = built.deletions
    }

    return {
      filePath,
      oldPath: changedFile?.oldPath,
      status: changedFile?.status,
      language,
      ...(previewKind ? { previewKind } : {}),
      additions,
      deletions,
      hasDiff,
      splitRows,
      currentLines,
    }
  }

  /**
   * Reads raw before/after buffers for a file across any diff target (including renames and deletions).
   * Used for visual image and SVG diffs without subjecting binary assets to text diff limits.
   */
  async readBinaryFilePair(
    repoRoot: string,
    filePath: string,
    target: DiffTarget,
    baseRef: string,
    changedFile: ChangedFile | undefined,
    dataDir: string | undefined,
    maxBytes: number
  ): Promise<{
    oldBuffer: Buffer | null | "TOO_LARGE"
    newBuffer: Buffer | null | "TOO_LARGE"
    oldPath: string
    newPath: string
  }> {
    const { oldRef, newRef } = await this.resolveCompareRef(repoRoot, target, baseRef, dataDir)
    const oldLookupPath = changedFile?.oldPath ?? filePath

    const [oldBuffer, newBuffer] = await Promise.all([
      this.readRefOrDisk(repoRoot, oldRef, oldLookupPath, maxBytes),
      this.readRefOrDisk(repoRoot, newRef, filePath, maxBytes),
    ])

    return {
      oldBuffer,
      newBuffer,
      oldPath: oldLookupPath,
      newPath: filePath,
    }
  }

  private async loadRawFilePair(
    repoRoot: string,
    filePath: string,
    target: DiffTarget,
    baseRef: string,
    changedFile: ChangedFile | undefined,
    dataDir?: string
  ): Promise<RawFileDiff> {
    const { oldRef, newRef } = await this.resolveCompareRef(repoRoot, target, baseRef, dataDir)
    const oldLookupPath = changedFile?.oldPath ?? filePath

    const [oldBuf, newBuf] = await Promise.all([
      this.readRefOrDisk(repoRoot, oldRef, oldLookupPath),
      this.readRefOrDisk(repoRoot, newRef, filePath),
    ])

    if (oldBuf === "TOO_LARGE" || newBuf === "TOO_LARGE") {
      return {
        oldContent: "",
        newContent: "",
        binary: false,
        tooLarge: true,
        message: "File exceeds 1.5 MB interactive viewer limit.",
      }
    }

    const oldIsBinary = oldBuf !== null && this.looksBinary(oldBuf)
    const newIsBinary = newBuf !== null && this.looksBinary(newBuf)
    if (oldIsBinary || newIsBinary) {
      return { oldContent: "", newContent: "", binary: true, tooLarge: false }
    }

    return {
      oldContent: oldBuf ? oldBuf.toString("utf8") : "",
      newContent: newBuf ? newBuf.toString("utf8") : "",
      binary: false,
      tooLarge: false,
    }
  }

  private async readRefOrDisk(
    repoRoot: string,
    ref: string | null,
    relPath: string,
    maxBytes = MAX_FILE_BYTES
  ): Promise<Buffer | null | "TOO_LARGE"> {
    if (ref === null) {
      const absPath = path.resolve(repoRoot, relPath)
      if (!absPath.startsWith(repoRoot + path.sep) && absPath !== repoRoot) {
        return null
      }
      try {
        const stat = await fs.stat(absPath)
        if (!stat.isFile()) return null
        if (stat.size > maxBytes) return "TOO_LARGE"
        return await fs.readFile(absPath)
      } catch {
        return null
      }
    }

    const spec = ref === ":INDEX:" ? `:${relPath}` : `${ref}:${relPath}`
    try {
      const { stdout } = await execFileAsync("git", ["show", spec], {
        cwd: repoRoot,
        encoding: "buffer",
        maxBuffer: maxBytes + 1024 * 64,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      })
      if (stdout.length > maxBytes) return "TOO_LARGE"
      return stdout
    } catch {
      return null
    }
  }

  private looksBinary(buf: Buffer): boolean {
    const sampleLen = Math.min(buf.length, 8192)
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) return true
    }
    return false
  }
}

/**
 * Builds a nested directory tree from relative POSIX paths.
 * Compacts single-child directory chains (e.g. `src/server`) so deep changed-file trees stay scannable.
 */
export function buildNestedFileTree(
  paths: string[],
  changedByPath: Map<string, ChangedFile>,
  compactFolders = true,
  ignoredPaths?: Set<string>
): FileTreeNode[] {
  interface MutableDir {
    name: string
    path: string
    dirs: Map<string, MutableDir>
    files: FileTreeFileNode[]
  }

  const root: MutableDir = { name: "", path: "", dirs: new Map(), files: [] }

  for (const relPath of paths) {
    const segments = relPath.split("/").filter(s => s.length > 0)
    if (segments.length === 0) continue

    let cursor = root
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!
      const nextPath = cursor.path ? `${cursor.path}/${seg}` : seg
      let child = cursor.dirs.get(seg)
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [] }
        cursor.dirs.set(seg, child)
      }
      cursor = child
    }

    const fileName = segments[segments.length - 1]!
    const changed = changedByPath.get(relPath)
    const isIgnored = ignoredPaths?.has(relPath) ?? false
    cursor.files.push({
      kind: "file",
      name: fileName,
      path: relPath,
      oldPath: changed?.oldPath,
      status: changed?.status,
      additions: changed?.additions,
      deletions: changed?.deletions,
      ...(isIgnored ? { ignored: true } : {}),
    })
  }

  const finalize = (dir: MutableDir): FileTreeNode[] => {
    const dirNodes: FileTreeDirNode[] = [...dir.dirs.values()]
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map(child => {
        // Collapse single-child folder chains (like VS Code / GitHub compact folders) when enabled.
        let current = child
        let combinedName = child.name
        if (compactFolders) {
          while (current.dirs.size === 1 && current.files.length === 0) {
            const [onlyChild] = current.dirs.values()
            if (!onlyChild) break
            combinedName = `${combinedName}/${onlyChild.name}`
            current = onlyChild
          }
        }

        const children = finalize(current)
        let changedCount = 0
        let additions = 0
        let deletions = 0
        let allIgnored = children.length > 0
        for (const node of children) {
          if (!node.ignored) {
            allIgnored = false
          }
          if (node.kind === "dir") {
            changedCount += node.changedCount
            additions += node.additions
            deletions += node.deletions
          } else if (node.status) {
            changedCount += 1
            additions += node.additions ?? 0
            deletions += node.deletions ?? 0
          }
        }

        return {
          kind: "dir",
          name: combinedName,
          path: current.path,
          children,
          changedCount,
          additions,
          deletions,
          ...(allIgnored ? { ignored: true } : {}),
        }
      })

    const fileNodes = dir.files.toSorted((a, b) => a.name.localeCompare(b.name))
    return [...dirNodes, ...fileNodes]
  }

  return finalize(root)
}

export function splitContentLines(content: string): string[] {
  if (content.length === 0) return []
  const normalized = content.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  // Avoid spurious trailing empty line when content ends with a newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines
}

function makeDiffLine(
  lineNum: number,
  text: string,
  tokenBank: Array<Array<[string, string, string]>>,
  highlights?: WordHighlight[]
): DiffLine {
  return {
    lineNumber: lineNum,
    text,
    tokens: tokenBank[lineNum - 1] ?? [[text, "#24292f", "#e6edf3"]],
    ...(highlights && highlights.length > 0 ? { highlights } : {}),
  }
}

export function buildSplitRows(
  oldContent: string,
  newContent: string,
  oldTokens: Array<Array<[string, string, string]>>,
  newTokens: Array<Array<[string, string, string]>>
): { rows: SplitRow[]; additions: number; deletions: number } {
  const changes = diffLines(oldContent.replace(/\r\n/g, "\n"), newContent.replace(/\r\n/g, "\n"))
  const rows: SplitRow[] = []
  let oldLineNum = 1
  let newLineNum = 1
  let additions = 0
  let deletions = 0

  let idx = 0
  while (idx < changes.length) {
    const part = changes[idx]!
    const partLines = splitContentLines(part.value)

    if (!part.added && !part.removed) {
      for (const line of partLines) {
        rows.push({
          kind: "context",
          oldLine: makeDiffLine(oldLineNum, line, oldTokens),
          newLine: makeDiffLine(newLineNum, line, newTokens),
        })
        oldLineNum++
        newLineNum++
      }
      idx++
      continue
    }

    if (part.removed) {
      const next = changes[idx + 1]
      if (next?.added) {
        const addedLines = splitContentLines(next.value)
        const pairCount = Math.min(partLines.length, addedLines.length)

        for (let p = 0; p < pairCount; p++) {
          const oldText = partLines[p]!
          const newText = addedLines[p]!
          const { oldHighlights, newHighlights } = computeInlineWordHighlights(oldText, newText)
          rows.push({
            kind: "modify",
            oldLine: makeDiffLine(oldLineNum, oldText, oldTokens, oldHighlights),
            newLine: makeDiffLine(newLineNum, newText, newTokens, newHighlights),
          })
          oldLineNum++
          newLineNum++
          additions++
          deletions++
        }

        for (let r = pairCount; r < partLines.length; r++) {
          rows.push({
            kind: "delete",
            oldLine: makeDiffLine(oldLineNum, partLines[r]!, oldTokens),
          })
          oldLineNum++
          deletions++
        }

        for (let a = pairCount; a < addedLines.length; a++) {
          rows.push({
            kind: "add",
            newLine: makeDiffLine(newLineNum, addedLines[a]!, newTokens),
          })
          newLineNum++
          additions++
        }

        idx += 2
        continue
      }

      for (const line of partLines) {
        rows.push({
          kind: "delete",
          oldLine: makeDiffLine(oldLineNum, line, oldTokens),
        })
        oldLineNum++
        deletions++
      }
      idx++
      continue
    }

    if (part.added) {
      for (const line of partLines) {
        rows.push({
          kind: "add",
          newLine: makeDiffLine(newLineNum, line, newTokens),
        })
        newLineNum++
        additions++
      }
      idx++
    }
  }

  return { rows, additions, deletions }
}

function computeInlineWordHighlights(
  oldText: string,
  newText: string
): { oldHighlights: WordHighlight[]; newHighlights: WordHighlight[] } {
  // Skip expensive word diff on extremely long lines (e.g. minified bundles).
  if (oldText.length > 600 || newText.length > 600) {
    return { oldHighlights: [], newHighlights: [] }
  }

  const parts = diffWordsWithSpace(oldText, newText)
  const oldHighlights: WordHighlight[] = []
  const newHighlights: WordHighlight[] = []
  let oldCursor = 0
  let newCursor = 0

  for (const part of parts) {
    const len = part.value.length
    if (part.removed) {
      oldHighlights.push({ start: oldCursor, end: oldCursor + len })
      oldCursor += len
    } else if (part.added) {
      newHighlights.push({ start: newCursor, end: newCursor + len })
      newCursor += len
    } else {
      oldCursor += len
      newCursor += len
    }
  }

  return { oldHighlights, newHighlights }
}

/**
 * Parses `git worktree list --porcelain` stanzas into structured worktree entries.
 * The first stanza emitted by git is always the main worktree.
 */
export function parseWorktreeListPorcelain(raw: string, currentRepoRoot?: string): GitWorktreeInfo[] {
  const blocks = raw
    .split(/\r?\n\r?\n/)
    .map(b => b.trim())
    .filter(b => b.length > 0)

  const normalizedCurrent = currentRepoRoot ? path.resolve(currentRepoRoot) : null
  const results: GitWorktreeInfo[] = []

  blocks.forEach((block, index) => {
    let wtPath = ""
    let head = ""
    let branch: string | null = null
    let isBare = false
    let isDetached = false

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        wtPath = line.slice("worktree ".length).trim()
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim()
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim()
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
      } else if (line === "bare") {
        isBare = true
      } else if (line === "detached") {
        isDetached = true
      }
    }

    if (!wtPath) return
    const resolvedPath = path.resolve(wtPath)
    results.push({
      path: resolvedPath,
      branch,
      head,
      isMain: index === 0,
      isCurrent: normalizedCurrent !== null && resolvedPath === normalizedCurrent,
      ...(isBare ? { isBare: true } : {}),
      ...(isDetached ? { isDetached: true } : {}),
    })
  })

  return results
}
