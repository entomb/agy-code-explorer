#!/usr/bin/env node
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export interface TurnSnapshot {
  treeSha: string
  capturedAt: string
  conversationId?: string
}

export interface ChatWorkspaceState {
  workspaces: string[]
  updatedAt: string
  conversationId?: string
}

type SnapshotMap = Record<string, TurnSnapshot>

export function resolveTurnSnapshotFile(dataDir: string): string {
  return path.join(dataDir, "turn-snapshots.json")
}

export function resolveChatWorkspaceFile(dataDir: string): string {
  return path.join(dataDir, "chat-workspace.json")
}

/**
 * Captures a non-destructive git tree SHA representing the full working tree
 * (tracked + untracked, respecting `.gitignore`) using an isolated temporary index file.
 * Never mutates the repository's real `.git/index` or creates commits/branches.
 */
export async function captureWorkingTreeSnapshot(repoRoot: string): Promise<string> {
  const tmpIndex = path.join(os.tmpdir(), `agy-turn-idx-${process.pid}-${crypto.randomBytes(6).toString("hex")}`)
  const env = {
    ...process.env,
    GIT_INDEX_FILE: tmpIndex,
    GIT_OPTIONAL_LOCKS: "0",
  }

  try {
    // Stage working tree into the throwaway index and write a tree object.
    await execFileAsync("git", ["add", "-A"], { cwd: repoRoot, env, maxBuffer: 16 * 1024 * 1024 })
    const { stdout } = await execFileAsync("git", ["write-tree"], { cwd: repoRoot, env })
    return stdout.trim()
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {})
  }
}

export async function readTurnSnapshot(dataDir: string, repoRoot: string): Promise<TurnSnapshot | null> {
  try {
    const raw = await fs.readFile(resolveTurnSnapshotFile(dataDir), "utf8")
    const parsed = JSON.parse(raw) as SnapshotMap
    return parsed[path.resolve(repoRoot)] ?? null
  } catch {
    return null
  }
}

export async function writeTurnSnapshot(dataDir: string, repoRoot: string, snapshot: TurnSnapshot): Promise<void> {
  const filePath = resolveTurnSnapshotFile(dataDir)
  let current: SnapshotMap = {}
  try {
    const raw = await fs.readFile(filePath, "utf8")
    current = JSON.parse(raw) as SnapshotMap
  } catch {
    current = {}
  }

  current[path.resolve(repoRoot)] = snapshot
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpFile = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(current, null, 2), "utf8")
  await fs.rename(tmpFile, filePath)
}

export async function readChatWorkspaces(dataDir: string): Promise<string[]> {
  try {
    const raw = await fs.readFile(resolveChatWorkspaceFile(dataDir), "utf8")
    const parsed = JSON.parse(raw) as Partial<ChatWorkspaceState>
    if (!Array.isArray(parsed.workspaces)) return []
    return parsed.workspaces.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
  } catch {
    return []
  }
}

export async function writeChatWorkspaces(
  dataDir: string,
  workspaces: string[],
  conversationId?: string
): Promise<void> {
  const filePath = resolveChatWorkspaceFile(dataDir)
  const payload: ChatWorkspaceState = {
    workspaces: workspaces.map(w => path.resolve(w)),
    updatedAt: new Date().toISOString(),
    ...(conversationId ? { conversationId } : {}),
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpFile = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(payload, null, 2), "utf8")
  await fs.rename(tmpFile, filePath)
}

interface PreInvocationHookInput {
  invocationNum?: number
  conversationId?: string
  workspacePaths?: string[]
  cwd?: string
}

async function detectGitRoot(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dir,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    })
    return stdout.trim() || null
  } catch {
    return null
  }
}

async function runHookFromStdin(): Promise<void> {
  let raw = ""
  for await (const chunk of process.stdin) {
    raw += String(chunk)
  }

  let input: PreInvocationHookInput = {}
  try {
    input = JSON.parse(raw) as PreInvocationHookInput
  } catch {
    process.stdout.write("{}")
    return
  }

  // Only snapshot at the start of a new user turn (invocationNum === 0).
  if (input.invocationNum !== 0) {
    process.stdout.write("{}")
    return
  }

  const dataDir =
    process.env.PLUGIN_DATA || path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-code-explorer")

  const candidates = new Set<string>()
  if (Array.isArray(input.workspacePaths)) {
    for (const p of input.workspacePaths) {
      if (typeof p === "string" && p.trim()) candidates.add(p.trim())
    }
  }
  if (typeof input.cwd === "string" && input.cwd.trim()) {
    candidates.add(input.cwd.trim())
  }

  const seenRoots = new Set<string>()
  for (const dir of candidates) {
    const root = await detectGitRoot(dir)
    if (!root || seenRoots.has(root)) continue
    seenRoots.add(root)
    try {
      const treeSha = await captureWorkingTreeSnapshot(root)
      await writeTurnSnapshot(dataDir, root, {
        treeSha,
        capturedAt: new Date().toISOString(),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      })
    } catch {
      // Fail open: never block a model invocation if a repo is uninitialized or locked.
    }
  }

  process.stdout.write("{}")
}

// Execute hook mode only when invoked directly as a CLI script (cross-platform Windows/POSIX).
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runHookFromStdin().catch(() => {
    process.stdout.write("{}")
  })
}
