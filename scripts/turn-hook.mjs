#!/usr/bin/env node
/**
 * Zero-dependency SessionStart + PreInvocation hook:
 * - On `SessionStart` or turn start (`PreInvocation` with `invocationNum === 0`),
 *   records `conversationId -> workspace roots` in `${PLUGIN_DATA}/chats/<conversationId>.json`
 *   so parallel chats never clobber each other.
 * - On `PreInvocation` (`invocationNum === 0`), also captures a non-destructive git working-tree
 *   snapshot (`git write-tree` via an isolated temporary GIT_INDEX_FILE) for "Last Turn" diffs.
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const SAFE_HOOK_ENV_KEYS = [
  "PLUGIN_DATA",
  "PLUGIN_ROOT",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_PROJECT_ID",
  "AGY_CODE_EXPLORER_DEBUG",
  "PWD",
]

function isHookDebugEnabled(dataDir) {
  const raw = process.env.AGY_CODE_EXPLORER_DEBUG?.trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "yes") return { enabled: true, logDir: dataDir }
  const serverFallbackDir = path.join(os.homedir(), ".gemini", "config", "plugin-data", "agy-code-explorer")
  for (const dir of [dataDir, serverFallbackDir]) {
    try {
      if (fsSync.existsSync(path.join(dir, "debug.enabled"))) {
        return { enabled: true, logDir: dir }
      }
    } catch {
      // Ignore stat errors.
    }
  }
  return { enabled: false, logDir: dataDir }
}

async function appendHookDebug(dataDir, event, data) {
  const status = isHookDebugEnabled(dataDir)
  if (!status.enabled) return
  try {
    await fs.mkdir(status.logDir, { recursive: true })
    const entry = {
      ts: new Date().toISOString(),
      pid: process.pid,
      source: "hook",
      event,
      data,
    }
    await fs.appendFile(path.join(status.logDir, "debug.log"), `${JSON.stringify(entry)}\n`, "utf8")
  } catch {
    // Fail open.
  }
}

function collectSafeHookEnv() {
  const values = {}
  for (const key of SAFE_HOOK_ENV_KEYS) {
    if (typeof process.env[key] === "string" && process.env[key].length > 0) {
      values[key] = process.env[key]
    }
  }
  const matchingKeys = Object.keys(process.env)
    .filter(k => /^(ANTIGRAVITY_|AGY_|PLUGIN_|MCP_|GEMINI_)/i.test(k))
    .sort()
  return { values, matchingKeys }
}

async function detectGitRoot(dir) {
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

async function captureWorkingTreeSnapshot(repoRoot) {
  const tmpIndex = path.join(os.tmpdir(), `agy-turn-idx-${process.pid}-${crypto.randomBytes(6).toString("hex")}`)
  const env = {
    ...process.env,
    GIT_INDEX_FILE: tmpIndex,
    GIT_OPTIONAL_LOCKS: "0",
  }

  try {
    await execFileAsync("git", ["add", "-A"], { cwd: repoRoot, env, maxBuffer: 16 * 1024 * 1024 })
    const { stdout } = await execFileAsync("git", ["write-tree"], { cwd: repoRoot, env })
    return stdout.trim()
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {})
  }
}

async function writeTurnSnapshot(dataDir, repoRoot, snapshot) {
  const filePath = path.join(dataDir, "turn-snapshots.json")
  let current = {}
  try {
    const raw = await fs.readFile(filePath, "utf8")
    current = JSON.parse(raw)
  } catch {
    current = {}
  }

  current[path.resolve(repoRoot)] = snapshot
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpFile = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(current, null, 2), "utf8")
  await fs.rename(tmpFile, filePath)
}

function sanitizeConversationId(conversationId) {
  if (typeof conversationId !== "string") return null
  const trimmed = conversationId.trim()
  if (!trimmed || !/^[A-Za-z0-9._-]{1,128}$/.test(trimmed)) return null
  return trimmed
}

async function writeChatWorkspaceForConversation(dataDir, conversationId, workspaces) {
  const safeId = sanitizeConversationId(conversationId)
  if (!safeId) return
  const chatsDir = path.join(dataDir, "chats")
  const filePath = path.join(chatsDir, `${safeId}.json`)
  const payload = {
    conversationId: safeId,
    workspaces: workspaces.map(w => path.resolve(w)),
    updatedAt: new Date().toISOString(),
  }
  await fs.mkdir(chatsDir, { recursive: true })
  const tmpFile = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(payload, null, 2), "utf8")
  await fs.rename(tmpFile, filePath)
}

async function writeChatWorkspaces(dataDir, workspaces, conversationId) {
  // Always keep a per-conversation record so parallel chats never overwrite each other.
  if (conversationId) {
    await writeChatWorkspaceForConversation(dataDir, conversationId, workspaces)
  }
  const filePath = path.join(dataDir, "chat-workspace.json")
  const payload = {
    workspaces: workspaces.map(w => path.resolve(w)),
    updatedAt: new Date().toISOString(),
    ...(conversationId ? { conversationId } : {}),
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpFile = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(payload, null, 2), "utf8")
  await fs.rename(tmpFile, filePath)
}

async function main() {
  let raw = ""
  for await (const chunk of process.stdin) {
    raw += String(chunk)
  }

  let input = {}
  try {
    input = JSON.parse(raw)
  } catch {
    process.stdout.write("{}")
    return
  }

  const hookEventName = typeof input.hookEventName === "string" ? input.hookEventName : "PreInvocation"
  const isSessionStart = hookEventName === "SessionStart"

  // On PreInvocation, exit immediately on follow-up tool rounds (invocationNum > 0) so we stay cheap.
  if (!isSessionStart && input.invocationNum !== 0) {
    process.stdout.write("{}")
    return
  }

  const dataDir =
    process.env.PLUGIN_DATA || path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-code-explorer")

  const candidates = new Set()
  if (Array.isArray(input.workspacePaths)) {
    for (const p of input.workspacePaths) {
      if (typeof p === "string" && p.trim()) candidates.add(p.trim())
    }
  }
  if (typeof input.cwd === "string" && input.cwd.trim()) {
    candidates.add(input.cwd.trim())
  }

  const seenRoots = new Set()
  const detectedRoots = []
  for (const dir of candidates) {
    const root = await detectGitRoot(dir)
    if (!root || seenRoots.has(root)) continue
    seenRoots.add(root)
    detectedRoots.push(root)
  }

  const conversationId =
    typeof input.conversationId === "string" && input.conversationId.trim()
      ? input.conversationId.trim()
      : process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() || undefined

  if (detectedRoots.length > 0) {
    try {
      await writeChatWorkspaces(dataDir, detectedRoots, conversationId)
    } catch {
      // Fail open so hook errors never block model invocations.
    }
  }

  await appendHookDebug(dataDir, isSessionStart ? "hook.session_start" : "hook.pre_invocation", {
    hookEventName,
    conversationId: conversationId ?? null,
    invocationNum: input.invocationNum ?? null,
    workspacePaths: Array.isArray(input.workspacePaths) ? input.workspacePaths : null,
    cwd: input.cwd ?? null,
    inputKeys: Object.keys(input).sort(),
    detectedRoots,
    dataDir,
    hasPluginDataEnv: Boolean(process.env.PLUGIN_DATA),
    env: collectSafeHookEnv(),
  })

  // Only snapshot working tree once at the start of a new user turn (PreInvocation invocationNum === 0).
  if (isSessionStart) {
    process.stdout.write("{}")
    return
  }

  for (const root of detectedRoots) {
    try {
      const treeSha = await captureWorkingTreeSnapshot(root)
      await writeTurnSnapshot(dataDir, root, {
        treeSha,
        capturedAt: new Date().toISOString(),
        ...(conversationId ? { conversationId } : {}),
      })
    } catch {
      // Fail open so hook errors never block model invocations.
    }
  }

  process.stdout.write("{}")
}

main().catch(() => {
  process.stdout.write("{}")
})
