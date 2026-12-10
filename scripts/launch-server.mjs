#!/usr/bin/env node
/**
 * Smart MCP server launcher:
 * - In a local dev checkout (where `dist/server/server/index.js` and `node_modules` exist),
 *   runs the local compiled build directly with zero `npx` latency.
 * - When installed from GitHub without local `dist/` or `node_modules`, delegates cleanly
 *   to `npx -y agy-code-explorer@<version>`.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(scriptDir, "..")
const localServer = path.join(pluginRoot, "dist", "server", "server", "index.js")
const localNodeModules = path.join(pluginRoot, "node_modules")
const passthroughArgs = process.argv.slice(2)

function readPackageVersion() {
  try {
    const raw = fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8")
    const parsed = JSON.parse(raw)
    return typeof parsed.version === "string" && parsed.version ? parsed.version : "latest"
  } catch {
    return "latest"
  }
}

const useLocal = fs.existsSync(localServer) && fs.existsSync(localNodeModules)
const command = useLocal ? process.execPath : process.platform === "win32" ? "npx.cmd" : "npx"
const args = useLocal
  ? [localServer, ...passthroughArgs]
  : ["-y", `agy-code-explorer@${readPackageVersion()}`, ...passthroughArgs]

const child = spawn(command, args, { stdio: "inherit" })
child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
  } else {
    process.exit(code ?? 0)
  }
})
