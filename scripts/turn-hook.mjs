#!/usr/bin/env node
/**
 * Zero-dependency PreInvocation hook that captures a non-destructive git working-tree
 * snapshot (`git write-tree` via an isolated temporary GIT_INDEX_FILE) at the start of
 * each user turn (`invocationNum === 0`). Powers the "Last Turn" diff target.
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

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

async function writeChatWorkspaces(dataDir, workspaces, conversationId) {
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

  if (detectedRoots.length > 0) {
    try {
      await writeChatWorkspaces(dataDir, detectedRoots, input.conversationId)
    } catch {
      // Fail open so hook errors never block model invocations.
    }
  }

  // Only snapshot working tree once at the start of a new user turn.
  if (input.invocationNum !== 0) {
    process.stdout.write("{}")
    return
  }

  for (const root of detectedRoots) {
    try {
      const treeSha = await captureWorkingTreeSnapshot(root)
      await writeTurnSnapshot(dataDir, root, {
        treeSha,
        capturedAt: new Date().toISOString(),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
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
