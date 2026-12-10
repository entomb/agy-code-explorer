import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it, vi } from "vitest"
import { detectDelimiter, parseDelimitedText } from "../../shared/csv.js"
import { detectPreviewKind } from "../../shared/preview.js"
import { AssetService, isPrivateOrReservedIp } from "../assets.js"
import { GitService } from "../git.js"
import { HighlighterService } from "../highlight.js"

const execFileAsync = promisify(execFile)

// Minimal valid 1x1 PNG buffers (different bytes so git sees modifications).
const PNG_V1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=",
  "base64"
)
const PNG_V2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
)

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

describe("detectPreviewKind and HighlighterService language mapping", () => {
  it("classifies previewable extensions and highlights csv, tsv, and mermaid", () => {
    const hl = new HighlighterService()

    expect(detectPreviewKind("README.md")).toBe("markdown")
    expect(detectPreviewKind("docs/guide.mdx")).toBe("markdown")
    expect(detectPreviewKind("data/metrics.csv")).toBe("csv")
    expect(detectPreviewKind("data/metrics.tsv")).toBe("csv")
    expect(detectPreviewKind("arch/flow.mmd")).toBe("mermaid")
    expect(detectPreviewKind("arch/flow.mermaid")).toBe("mermaid")
    expect(detectPreviewKind("assets/logo.svg")).toBe("svg")
    expect(detectPreviewKind("assets/shot.png")).toBe("image")
    expect(detectPreviewKind("assets/hero.avif")).toBe("image")
    expect(detectPreviewKind("src/index.ts")).toBeNull()

    expect(hl.detectLanguage("data/metrics.csv")).toBe("csv")
    expect(hl.detectLanguage("data/metrics.tsv")).toBe("tsv")
    expect(hl.detectLanguage("arch/flow.mmd")).toBe("mermaid")
    expect(hl.detectLanguage("arch/flow.mermaid")).toBe("mermaid")
  })
})

describe("CSV / TSV parser", () => {
  it("handles RFC-4180 quotes, escaped quotes, embedded newlines, BOM, CRLF, and jagged rows", () => {
    const raw = '\uFEFFname,note,score\r\n"Alice, A.","Line 1\n""quoted""",10\r\nBob,short\r\n'
    expect(detectDelimiter(raw, "scores.csv")).toBe(",")

    const parsed = parseDelimitedText(raw, ",")
    expect(parsed.columnCount).toBe(3)
    expect(parsed.rows).toEqual([
      ["name", "note", "score"],
      ["Alice, A.", 'Line 1\n"quoted"', "10"],
      ["Bob", "short", ""],
    ])
  })

  it("auto-detects tab for .tsv and semicolon fallback for European .csv", () => {
    expect(detectDelimiter("a\tb\tc\n1\t2\t3\n", "export.tsv")).toBe("\t")
    expect(detectDelimiter("city;pop;country\nLisbon;545000;PT\nPorto;231000;PT\n", "cities.csv")).toBe(";")
  })
})

describe("isPrivateOrReservedIp (SSRF guard)", () => {
  it("allows public IPv4/IPv6 and blocks loopback, RFC1918, metadata, CGNAT, ULA, and IPv4-mapped addresses", () => {
    expect(isPrivateOrReservedIp("1.1.1.1")).toBe(false)
    expect(isPrivateOrReservedIp("140.82.121.4")).toBe(false)
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false)

    for (const blocked of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
    ]) {
      expect(isPrivateOrReservedIp(blocked), `expected ${blocked} to be blocked`).toBe(true)
    }
  })
})

describe("AssetService (local assets, SSRF proxy, and Git visual image diff)", () => {
  it("resolves nested local images with query/hash/spaces and blocks traversal, symlinks, and non-images", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-asset-test-"))
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-asset-outside-"))
    try {
      await fs.mkdir(path.join(tmpDir, "docs"), { recursive: true })
      await fs.mkdir(path.join(tmpDir, "assets"), { recursive: true })
      await fs.writeFile(path.join(tmpDir, "assets/logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
      await fs.writeFile(path.join(tmpDir, "docs/shot 1.png"), PNG_V1)
      await fs.writeFile(path.join(tmpDir, "docs/script.js"), "console.log(1)")
      await fs.writeFile(path.join(outsideDir, "secret.png"), PNG_V1)
      await fs.symlink(path.join(outsideDir, "secret.png"), path.join(tmpDir, "assets/escape.png"))

      const service = new AssetService()

      const relSvg = await service.resolveAsset(tmpDir, "../assets/logo.svg", "docs/guide.md")
      expect(relSvg.ok).toBe(true)
      expect(relSvg.mimeType).toBe("image/svg+xml")
      expect(relSvg.dataUri).toMatch(/^data:image\/svg\+xml;base64,/)

      const decodedPng = await service.resolveAsset(
        tmpDir,
        "./shot%201.png?raw=true#gh-dark-mode-only",
        "docs/guide.md"
      )
      expect(decodedPng.ok).toBe(true)
      expect(decodedPng.mimeType).toBe("image/png")

      const rootRel = await service.resolveAsset(tmpDir, "/assets/logo.svg", "docs/guide.md")
      expect(rootRel.ok).toBe(true)

      const traversal = await service.resolveAsset(tmpDir, "../../etc/passwd", "docs/guide.md")
      expect(traversal.ok).toBe(false)

      const symlinkEscape = await service.resolveAsset(tmpDir, "../assets/escape.png", "docs/guide.md")
      expect(symlinkEscape.ok).toBe(false)
      expect(symlinkEscape.error).toMatch(/outside/i)

      const nonImage = await service.resolveAsset(tmpDir, "./script.js", "docs/guide.md")
      expect(nonImage.ok).toBe(false)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
      await fs.rm(outsideDir, { recursive: true, force: true })
    }
  })

  it("proxies public https images with caching, SVG sniffing, and SSRF/redirect/size guards", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://cdn.example.com/ok.png") {
        return new Response(PNG_V1, { status: 200, headers: { "content-type": "image/png" } })
      }
      if (url === "https://raw.example.com/badge.svg") {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      }
      if (url === "https://cdn.example.com/redirect-private.png") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://internal.example.com/secret.png" },
        })
      }
      if (url === "https://cdn.example.com/page.html") {
        return new Response("<html><body>not an image</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })
      }
      return new Response("not found", { status: 404 })
    })

    const lookupMock = vi.fn(async (hostname: string) => {
      if (hostname === "internal.example.com") {
        return [{ address: "127.0.0.1" }]
      }
      return [{ address: "93.184.216.34" }]
    })

    const service = new AssetService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      lookupImpl: lookupMock,
    })

    // Valid remote PNG + cache hit on second call
    const first = await service.resolveAsset("/repo", "https://cdn.example.com/ok.png#gh-light-mode-only")
    expect(first.ok).toBe(true)
    expect(first.mimeType).toBe("image/png")
    const second = await service.resolveAsset("/repo", "https://cdn.example.com/ok.png#gh-dark-mode-only")
    expect(second.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Raw SVG served as text/plain still resolves as image/svg+xml
    const svgRes = await service.resolveAsset("/repo", "https://raw.example.com/badge.svg")
    expect(svgRes.ok).toBe(true)
    expect(svgRes.mimeType).toBe("image/svg+xml")

    // Rejects non-https, direct private IP, redirect to private IP, and HTML payload
    expect((await service.resolveAsset("/repo", "http://cdn.example.com/ok.png")).ok).toBe(false)
    expect((await service.resolveAsset("/repo", "https://127.0.0.1/ok.png")).ok).toBe(false)
    expect((await service.resolveAsset("/repo", "https://cdn.example.com/redirect-private.png")).ok).toBe(false)
    expect((await service.resolveAsset("/repo", "https://cdn.example.com/page.html")).ok).toBe(false)
  })

  it("loads visual image diffs across modified/added/deleted/SVG files and handles >1.5 MB PNGs without tooLarge", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-img-diff-test-"))
    try {
      await gitExec(tmpDir, ["init", "-b", "main"])
      await fs.writeFile(path.join(tmpDir, "logo.png"), PNG_V1)
      await fs.writeFile(path.join(tmpDir, "removed.png"), PNG_V1)
      await fs.writeFile(path.join(tmpDir, "icon.svg"), '<svg><rect width="10" height="10"/></svg>\n')
      await gitExec(tmpDir, ["add", "."])
      await gitExec(tmpDir, ["commit", "-m", "initial assets"])

      // Modify PNG, delete PNG, add new PNG, modify SVG, and create a 1.8 MB raster PNG.
      await fs.writeFile(path.join(tmpDir, "logo.png"), PNG_V2)
      await fs.rm(path.join(tmpDir, "removed.png"))
      await fs.writeFile(path.join(tmpDir, "added.png"), PNG_V2)
      await fs.writeFile(path.join(tmpDir, "icon.svg"), '<svg><rect width="20" height="20"/></svg>\n')
      const largePng = Buffer.concat([PNG_V1, Buffer.alloc(1_800_000, 0x41)])
      await fs.writeFile(path.join(tmpDir, "large.png"), largePng)

      const git = new GitService()
      const hl = new HighlighterService()
      const assets = new AssetService()
      const changedFiles = await git.getChangedFiles(tmpDir, "uncommitted", "main")
      const byPath = new Map(changedFiles.map(f => [f.path, f]))

      // Large raster PNG returns previewKind: "image" instead of text tooLarge error.
      const largeView = await git.getFileView(tmpDir, "large.png", "uncommitted", "main", byPath.get("large.png"), hl)
      expect(largeView.previewKind).toBe("image")
      expect(largeView.tooLarge).toBeFalsy()
      const largeAsset = await assets.loadLocalAsset(tmpDir, "large.png")
      expect(largeAsset.ok).toBe(true)
      expect(largeAsset.byteSize).toBe(largePng.byteLength)

      // Modified PNG loads both old and new data URIs.
      const modDiff = await assets.loadImageDiff(
        git,
        tmpDir,
        "logo.png",
        "uncommitted",
        "main",
        byPath.get("logo.png"),
        undefined
      )
      expect(modDiff.ok).toBe(true)
      expect(modDiff.oldImage?.byteSize).toBe(PNG_V1.byteLength)
      expect(modDiff.newImage?.byteSize).toBe(PNG_V2.byteLength)

      // Added PNG has newImage only; deleted PNG has oldImage only.
      const addDiff = await assets.loadImageDiff(
        git,
        tmpDir,
        "added.png",
        "uncommitted",
        "main",
        byPath.get("added.png"),
        undefined
      )
      expect(addDiff.ok).toBe(true)
      expect(addDiff.oldImage).toBeNull()
      expect(addDiff.newImage?.byteSize).toBe(PNG_V2.byteLength)

      const delDiff = await assets.loadImageDiff(
        git,
        tmpDir,
        "removed.png",
        "uncommitted",
        "main",
        byPath.get("removed.png"),
        undefined
      )
      expect(delDiff.ok).toBe(true)
      expect(delDiff.oldImage?.byteSize).toBe(PNG_V1.byteLength)
      expect(delDiff.newImage).toBeNull()

      // Modified SVG provides both XML text diff and visual SVG diff.
      const svgView = await git.getFileView(tmpDir, "icon.svg", "uncommitted", "main", byPath.get("icon.svg"), hl)
      expect(svgView.previewKind).toBe("svg")
      expect(svgView.hasDiff).toBe(true)
      expect(svgView.splitRows.length).toBeGreaterThan(0)

      const svgDiff = await assets.loadImageDiff(
        git,
        tmpDir,
        "icon.svg",
        "uncommitted",
        "main",
        byPath.get("icon.svg"),
        undefined
      )
      expect(svgDiff.ok).toBe(true)
      expect(svgDiff.oldImage?.mimeType).toBe("image/svg+xml")
      expect(svgDiff.newImage?.mimeType).toBe("image/svg+xml")
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
