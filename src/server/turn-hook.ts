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

export function resolveChatWorkspacesDir(dataDir: string): string {
  return path.join(dataDir, "chats")
}

/** Reject path separators or weird characters before using a conversation ID as a filename. */
export function sanitizeConversationId(conversationId: string | undefined | null): string | null {
  if (typeof conversationId !== "string") return null
  const trimmed = conversationId.trim()
  if (!trimmed || !/^[A-Za-z0-9._-]{1,128}$/.test(trimmed)) return null
  return trimmed
}

export function resolveConversationWorkspaceFile(dataDir: string, conversationId: string): string | null {
  const safeId = sanitizeConversationId(conversationId)
  if (!safeId) return null
  return path.join(resolveChatWorkspacesDir(dataDir), `${safeId}.json`)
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

function parseChatWorkspaceJson(raw: string): ChatWorkspaceState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ChatWorkspaceState>
    if (!Array.isArray(parsed.workspaces)) return null
    const workspaces = parsed.workspaces.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    return {
      workspaces,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      ...(typeof parsed.conversationId === "string" ? { conversationId: parsed.conversationId } : {}),
    }
  } catch {
    return null
  }
}

export async function readChatWorkspaceState(dataDir: string): Promise<ChatWorkspaceState | null> {
  try {
    const raw = await fs.readFile(resolveChatWorkspaceFile(dataDir), "utf8")
    return parseChatWorkspaceJson(raw)
  } catch {
    return null
  }
}

/** Reads the workspace record captured for a specific conversation ID (no cross-chat clobber). */
export async function readConversationWorkspaceState(
  dataDir: string,
  conversationId: string
): Promise<ChatWorkspaceState | null> {
  const filePath = resolveConversationWorkspaceFile(dataDir, conversationId)
  if (!filePath) return null
  try {
    const raw = await fs.readFile(filePath, "utf8")
    return parseChatWorkspaceJson(raw)
  } catch {
    return null
  }
}

/**
 * Lists recent per-conversation workspace records sorted newest first.
 * Also prunes stale files beyond `maxAgeMs` so `${PLUGIN_DATA}/chats/` stays tidy.
 */
export async function listChatSessionWorkspaces(
  dataDir: string,
  opts?: { maxAgeMs?: number; limit?: number }
): Promise<ChatWorkspaceState[]> {
  const chatsDir = resolveChatWorkspacesDir(dataDir)
  const maxAgeMs = opts?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000
  const limit = opts?.limit ?? 30
  let entries: string[]
  try {
    entries = await fs.readdir(chatsDir)
  } catch {
    return []
  }

  const now = Date.now()
  const records: Array<{ state: ChatWorkspaceState; ts: number }> = []
  await Promise.all(
    entries
      .filter(name => name.endsWith(".json"))
      .map(async name => {
        const fullPath = path.join(chatsDir, name)
        try {
          const raw = await fs.readFile(fullPath, "utf8")
          const parsed = parseChatWorkspaceJson(raw)
          if (!parsed || parsed.workspaces.length === 0) return
          const parsedTs = parsed.updatedAt ? Date.parse(parsed.updatedAt) : Number.NaN
          const ts = Number.isFinite(parsedTs) ? parsedTs : (await fs.stat(fullPath)).mtimeMs
          if (now - ts > maxAgeMs) {
            await fs.rm(fullPath, { force: true }).catch(() => {})
            return
          }
          records.push({ state: parsed, ts })
        } catch {
          // Ignore unreadable or half-written entries.
        }
      })
  )

  return records
    .toSorted((a, b) => b.ts - a.ts)
    .slice(0, limit)
    .map(r => r.state)
}

export async function readChatWorkspaces(dataDir: string, conversationId?: string): Promise<string[]> {
  if (conversationId) {
    const exact = await readConversationWorkspaceState(dataDir, conversationId)
    if (exact && exact.workspaces.length > 0) return exact.workspaces
  }
  const state = await readChatWorkspaceState(dataDir)
  return state?.workspaces ?? []
}

export async function writeChatWorkspaces(
  dataDir: string,
  workspaces: string[],
  conversationId?: string
): Promise<void> {
  const normalized = workspaces.map(w => path.resolve(w))
  const updatedAt = new Date().toISOString()

  if (conversationId) {
    const convFile = resolveConversationWorkspaceFile(dataDir, conversationId)
    if (convFile) {
      const convPayload: ChatWorkspaceState = {
        workspaces: normalized,
        updatedAt,
        conversationId,
      }
      await fs.mkdir(path.dirname(convFile), { recursive: true })
      const tmpConv = `${convFile}.${process.pid}.tmp`
      await fs.writeFile(tmpConv, JSON.stringify(convPayload, null, 2), "utf8")
      await fs.rename(tmpConv, convFile)
    }
  }

  const filePath = resolveChatWorkspaceFile(dataDir)
  const payload: ChatWorkspaceState = {
    workspaces: normalized,
    updatedAt,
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
