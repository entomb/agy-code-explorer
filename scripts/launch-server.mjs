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
import os from "node:os"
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

function resolveNpxInvocation(npxArgs) {
  if (process.platform !== "win32") {
    return { command: "npx", args: npxArgs, shell: false }
  }
  // On Windows Node >= 20.12, spawning `.cmd` directly throws EINVAL (CVE-2024-27980).
  // Prefer Node's bundled npx-cli.js so we invoke node.exe directly without cmd.exe quoting quirks.
  const bundledNpxCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js")
  if (fs.existsSync(bundledNpxCli)) {
    return { command: process.execPath, args: [bundledNpxCli, ...npxArgs], shell: false }
  }
  const quotedArgs = npxArgs.map(arg => (/[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
  return { command: "npx.cmd", args: quotedArgs, shell: true }
}

const useLocal = fs.existsSync(localServer) && fs.existsSync(localNodeModules)
const invocation = useLocal
  ? { command: process.execPath, args: [localServer, ...passthroughArgs], shell: false }
  : resolveNpxInvocation(["-y", `agy-code-explorer@${readPackageVersion()}`, ...passthroughArgs])

// npx resolves to the local project when cwd's package.json matches the requested name@version,
// which is the case inside a GitHub-installed plugin checkout. Run from a neutral cwd instead.
const child = spawn(invocation.command, invocation.args, {
  stdio: "inherit",
  shell: invocation.shell,
  cwd: useLocal ? undefined : os.tmpdir(),
})
child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
  } else {
    process.exit(code ?? 0)
  }
})
