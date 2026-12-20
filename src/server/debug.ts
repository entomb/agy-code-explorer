import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"

export type DebugSource = "server" | "ui" | "hook"

/** Cap diagnostic log size so an enabled flag cannot fill disk over long sessions. */
const MAX_DEBUG_LOG_BYTES = 2 * 1024 * 1024

/** Non-secret environment variables safe to record with values when diagnostics are enabled. */
const SAFE_ENV_VALUE_KEYS = [
  "PLUGIN_DATA",
  "PLUGIN_ROOT",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_PROJECT_ID",
  "AGY_CODE_EXPLORER_DEBUG",
  "PWD",
  "SHELL",
] as const

const INTERESTING_ENV_KEY_RE = /^(ANTIGRAVITY_|AGY_|PLUGIN_|MCP_|GEMINI_)/i

export function isDebugEnvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AGY_CODE_EXPLORER_DEBUG?.trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

/**
 * Opt-in JSONL diagnostic logger written to `${PLUGIN_DATA}/debug.log`.
 * Disabled by default; enabled only when `AGY_CODE_EXPLORER_DEBUG=1` is set
 * or `${PLUGIN_DATA}/debug.enabled` exists on disk.
 */
export class DebugLogger {
  private readonly dataDir: string
  private readonly logPath: string
  private readonly flagPath: string
  private writeChain: Promise<void> = Promise.resolve()

  constructor(dataDir: string) {
    this.dataDir = dataDir
    this.logPath = path.join(dataDir, "debug.log")
    this.flagPath = path.join(dataDir, "debug.enabled")
  }

  isEnabled(): boolean {
    if (isDebugEnvEnabled()) return true
    try {
      return fsSync.existsSync(this.flagPath)
    } catch {
      return false
    }
  }

  getLogPath(): string {
    return this.logPath
  }

  log(source: DebugSource, event: string, data?: Record<string, unknown>): void {
    if (!this.isEnabled()) return
    void this.write(source, event, data)
  }

  async write(source: DebugSource, event: string, data?: Record<string, unknown>): Promise<void> {
    if (!this.isEnabled()) return
    const entry = {
      ts: new Date().toISOString(),
      pid: process.pid,
      source,
      event,
      ...(data ? { data } : {}),
    }
    let line: string
    try {
      line = `${JSON.stringify(entry)}\n`
    } catch {
      line = `${JSON.stringify({ ts: entry.ts, pid: entry.pid, source, event, data: { serializationError: true } })}\n`
    }

    // Serialize appends so concurrent server/UI events keep valid JSONL lines.
    this.writeChain = this.writeChain
      .then(async () => {
        await fs.mkdir(this.dataDir, { recursive: true })
        try {
          const stat = await fs.stat(this.logPath)
          if (stat.size >= MAX_DEBUG_LOG_BYTES) {
            await fs.rename(this.logPath, `${this.logPath}.prev`).catch(() => {})
          }
        } catch {
          // File does not exist yet.
        }
        await fs.appendFile(this.logPath, line, "utf8")
      })
      .catch(() => {
        // Fail open: diagnostics must never break tool execution.
      })

    await this.writeChain
  }

  /**
   * Captures allowlisted non-secret env values and key names (never values) of
   * host/plugin env vars so tokens like ANTIGRAVITY_CSRF_TOKEN are never logged.
   */
  static collectSafeEnv(env: NodeJS.ProcessEnv = process.env): {
    values: Record<string, string>
    matchingKeys: string[]
  } {
    const values: Record<string, string> = {}
    for (const key of SAFE_ENV_VALUE_KEYS) {
      const val = env[key]
      if (typeof val === "string" && val.length > 0) {
        values[key] = val
      }
    }
    const matchingKeys = Object.keys(env)
      .filter(k => INTERESTING_ENV_KEY_RE.test(k))
      .toSorted((a, b) => a.localeCompare(b))
    return { values, matchingKeys }
  }

  /** Reads the MCP protocol `_meta` field from a request or handler extra object. */
  static readMeta(obj: unknown): Record<string, unknown> | undefined {
    if (!obj || typeof obj !== "object") return undefined
    const val: unknown = Reflect.get(obj, "_meta")
    return val && typeof val === "object" ? (val as Record<string, unknown>) : undefined
  }

  /**
   * Summarizes an incoming JSON-RPC MCP message while skipping `review_debug_log`
   * itself to avoid recursive logging loops and omitting bulky payloads.
   */
  static summarizeRpcMessage(message: unknown): Record<string, unknown> | null {
    if (!message || typeof message !== "object") return null
    const msg = message as Record<string, unknown>
    const method = typeof msg.method === "string" ? msg.method : undefined
    const params = msg.params && typeof msg.params === "object" ? (msg.params as Record<string, unknown>) : undefined

    if (method === "tools/call" && params?.name === "review_debug_log") {
      return null
    }

    const summary: Record<string, unknown> = {
      ...(method ? { method } : {}),
      ...(msg.id !== undefined ? { id: msg.id } : {}),
    }

    if (params) {
      summary.paramKeys = Object.keys(params)
      if (typeof params.name === "string") summary.toolName = params.name
      if (typeof params.uri === "string") summary.uri = params.uri
      const requestMeta = DebugLogger.readMeta(params)
      if (requestMeta !== undefined) summary.meta = requestMeta
      if (method === "initialize") {
        if (params.clientInfo !== undefined) summary.clientInfo = params.clientInfo
        if (params.capabilities !== undefined) summary.capabilities = params.capabilities
        if (params.protocolVersion !== undefined) summary.protocolVersion = params.protocolVersion
      } else if (method === "tools/call" && params.arguments && typeof params.arguments === "object") {
        summary.argumentKeys = Object.keys(params.arguments)
      }
    }

    return summary
  }
}
