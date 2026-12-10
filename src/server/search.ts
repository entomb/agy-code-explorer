import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { PeekSnippetLine, SearchMatch, SearchResponse, SearchSubmatch } from "../shared/types.js"
import type { HighlighterService } from "./highlight.js"

const execFileAsync = promisify(execFile)

const MAX_TOTAL_MATCHES = 250
const MAX_MATCHES_PER_FILE = 30
const PREVIEW_CONTEXT_LINES = 8

export interface SearchOptions {
  query: string
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  respectGitignore?: boolean
}

interface RgJsonMatchEvent {
  type: "match"
  data: {
    path?: { text?: string }
    lines?: { text?: string }
    line_number?: number
    submatches?: Array<{ start: number; end: number }>
  }
}

/**
 * Converts a UTF-8 byte offset from ripgrep JSON output into a JS UTF-16 string index
 * so multi-byte characters (accents, CJK, emoji) highlight at the exact column.
 */
function utf8ByteOffsetToCharIndex(line: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0
  const buf = Buffer.from(line, "utf8")
  const clamped = Math.min(byteOffset, buf.length)
  return buf.subarray(0, clamped).toString("utf8").length
}

/**
 * Fast repository text/regex search backed by ripgrep (`rg --json`), with automatic
 * fallback to `git grep` if `rg` is unavailable, plus Shiki-highlighted context previews.
 */
export class SearchService {
  private readonly highlighter: HighlighterService

  constructor(highlighter: HighlighterService) {
    this.highlighter = highlighter
  }

  async search(repoRoot: string, opts: SearchOptions): Promise<SearchResponse> {
    const query = opts.query
    if (!query || query.length === 0) {
      return { matches: [], fileCount: 0, truncated: false }
    }

    if (opts.regex) {
      try {
        const compiled = new RegExp(query)
        if (!compiled.source) {
          return { matches: [], fileCount: 0, truncated: false }
        }
      } catch (err) {
        return {
          matches: [],
          fileCount: 0,
          truncated: false,
          error: err instanceof Error ? err.message : "Invalid regular expression.",
        }
      }
    }

    const resolvedRoot = path.resolve(repoRoot)
    let result: { matches: SearchMatch[]; truncated: boolean; error?: string }

    try {
      result = await this.runRipgrep(resolvedRoot, opts)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === "ENOENT") {
        result = await this.runGitGrepFallback(resolvedRoot, opts)
      } else {
        return {
          matches: [],
          fileCount: 0,
          truncated: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }

    if (result.error) {
      return { matches: [], fileCount: 0, truncated: false, error: result.error }
    }

    const fileCount = new Set(result.matches.map(m => m.filePath)).size
    let initialPreview: PeekSnippetLine[] | undefined
    const first = result.matches[0]
    if (first) {
      initialPreview = await this.getPreview(resolvedRoot, first.filePath, first.line)
    }

    return {
      matches: result.matches,
      fileCount,
      truncated: result.truncated,
      ...(initialPreview ? { initialPreview } : {}),
    }
  }

  private async runRipgrep(
    repoRoot: string,
    opts: SearchOptions
  ): Promise<{ matches: SearchMatch[]; truncated: boolean; error?: string }> {
    const args: string[] = [
      "--json",
      `--max-count=${MAX_MATCHES_PER_FILE}`,
      "--max-filesize=1M",
      "--glob=!.git/**",
      "--glob=!node_modules/**",
      "--glob=!.pnpm-store/**",
    ]

    if (!opts.caseSensitive) args.push("--ignore-case")
    if (opts.wholeWord) args.push("--word-regexp")
    if (!opts.regex) args.push("--fixed-strings")
    if (opts.respectGitignore === false) args.push("--no-ignore")

    args.push("--", opts.query, ".")

    let stdout = ""
    try {
      const out = await execFileAsync("rg", args, {
        cwd: repoRoot,
        maxBuffer: 16 * 1024 * 1024,
      })
      stdout = out.stdout
    } catch (err) {
      const execErr = err as { code?: number | string; stdout?: string; stderr?: string }
      // Ripgrep exits with code 1 when zero matches are found.
      if (execErr.code === 1) {
        return { matches: [], truncated: false }
      }
      if (execErr.code === "ENOENT") {
        throw err
      }
      if (execErr.code === 2 && execErr.stderr) {
        const firstLine = execErr.stderr.trim().split("\n")[0] ?? "Search error"
        return { matches: [], truncated: false, error: firstLine }
      }
      stdout = execErr.stdout ?? ""
    }

    const matches: SearchMatch[] = []
    let truncated = false

    for (const rawLine of stdout.split("\n")) {
      if (!rawLine.trim()) continue
      let parsed: { type?: string }
      try {
        parsed = JSON.parse(rawLine) as { type?: string }
      } catch {
        continue
      }
      if (parsed.type !== "match") continue

      const ev = parsed as RgJsonMatchEvent
      const rawPath = ev.data.path?.text
      const lineNum = ev.data.line_number
      const rawText = ev.data.lines?.text
      if (!rawPath || !lineNum || rawText === undefined) continue

      if (matches.length >= MAX_TOTAL_MATCHES) {
        truncated = true
        break
      }

      const relPath = rawPath.replace(/^\.\//, "").split(path.sep).join("/")
      const cleanLine = rawText.replace(/\r?\n$/, "")
      const submatches: SearchSubmatch[] = (ev.data.submatches ?? []).map(sm => ({
        start: utf8ByteOffsetToCharIndex(cleanLine, sm.start),
        end: utf8ByteOffsetToCharIndex(cleanLine, sm.end),
      }))

      const firstSub = submatches[0]
      matches.push({
        filePath: relPath,
        line: lineNum,
        col: firstSub?.start ?? 0,
        endCol: firstSub?.end ?? 0,
        lineText: cleanLine,
        submatches,
      })
    }

    matches.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line)
    return { matches, truncated }
  }

  private async runGitGrepFallback(
    repoRoot: string,
    opts: SearchOptions
  ): Promise<{ matches: SearchMatch[]; truncated: boolean; error?: string }> {
    // Include untracked working-tree files and match ripgrep's gitignore/node_modules rules.
    const args = ["grep", "-n", "-I", "--no-color", "--untracked"]
    if (opts.respectGitignore === false) args.push("--no-exclude-standard")
    if (!opts.caseSensitive) args.push("-i")
    if (opts.wholeWord) args.push("-w")
    args.push(opts.regex ? "-E" : "-F")
    args.push("-e", opts.query, "--", ".", ":!node_modules", ":!.pnpm-store")

    let stdout = ""
    try {
      const out = await execFileAsync("git", args, {
        cwd: repoRoot,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      })
      stdout = out.stdout
    } catch (err) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string }
      if (execErr.code === 1) return { matches: [], truncated: false }
      return {
        matches: [],
        truncated: false,
        error: execErr.stderr?.trim() || "git grep failed",
      }
    }

    const pattern = this.buildClientRegex(opts)
    const matches: SearchMatch[] = []
    let truncated = false

    for (const row of stdout.split("\n")) {
      if (!row) continue
      const firstColon = row.indexOf(":")
      if (firstColon <= 0) continue
      const secondColon = row.indexOf(":", firstColon + 1)
      if (secondColon <= firstColon) continue

      if (matches.length >= MAX_TOTAL_MATCHES) {
        truncated = true
        break
      }

      const filePath = row.slice(0, firstColon)
      const line = Number.parseInt(row.slice(firstColon + 1, secondColon), 10)
      const lineText = row.slice(secondColon + 1)
      if (!Number.isFinite(line)) continue

      const submatches: SearchSubmatch[] = []
      if (pattern) {
        pattern.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = pattern.exec(lineText)) !== null) {
          if (m[0].length === 0) break
          submatches.push({ start: m.index, end: m.index + m[0].length })
        }
      }

      matches.push({
        filePath,
        line,
        col: submatches[0]?.start ?? 0,
        endCol: submatches[0]?.end ?? 0,
        lineText,
        submatches,
      })
    }

    return { matches, truncated }
  }

  private buildClientRegex(opts: SearchOptions): RegExp | null {
    try {
      const escaped = opts.regex ? opts.query : opts.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const wrapped = opts.wholeWord ? `\\b(?:${escaped})\\b` : escaped
      return new RegExp(wrapped, opts.caseSensitive ? "g" : "gi")
    } catch {
      return null
    }
  }

  /**
   * Reads ±8 lines around `targetLine` in an in-repo file and highlights them with Shiki.
   */
  async getPreview(repoRoot: string, relPath: string, targetLine: number): Promise<PeekSnippetLine[]> {
    const resolvedRoot = path.resolve(repoRoot)
    const absFile = path.resolve(resolvedRoot, relPath)
    if (absFile !== resolvedRoot && !absFile.startsWith(resolvedRoot + path.sep)) {
      return []
    }

    let text: string
    try {
      text = await fs.readFile(absFile, "utf8")
    } catch {
      return []
    }

    const allLines = text.replace(/\r\n/g, "\n").split("\n")
    const line0 = Math.max(0, Math.min(targetLine - 1, allLines.length - 1))
    const fromIdx = Math.max(0, line0 - PREVIEW_CONTEXT_LINES)
    const toIdx = Math.min(allLines.length - 1, line0 + PREVIEW_CONTEXT_LINES)

    const snippetText = allLines.slice(fromIdx, toIdx + 1).join("\n")
    const lang = this.highlighter.detectLanguage(absFile)
    const tokensPerLine = await this.highlighter.highlightLines(snippetText, lang)

    const previewLines: PeekSnippetLine[] = []
    for (let i = fromIdx; i <= toIdx; i++) {
      const lineText = allLines[i] ?? ""
      previewLines.push({
        lineNumber: i + 1,
        text: lineText,
        tokens: tokensPerLine[i - fromIdx] ?? [[lineText, "#24292f", "#e6edf3"]],
        isTarget: i === line0,
      })
    }
    return previewLines
  }
}
