import dns from "node:dns/promises"
import fs from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import type { AssetResult, ChangedFile, DiffTarget, ImageDiffResult, ImageDiffSide } from "../shared/types.js"
import { formatByteSize, getImageMimeType } from "../shared/preview.js"
import type { GitService } from "./git.js"

const MAX_LOCAL_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024
const REMOTE_TIMEOUT_MS = 6_000
const MAX_REDIRECTS = 3
const REMOTE_CACHE_TTL_MS = 10 * 60 * 1000
const MAX_CACHE_ENTRIES = 64
const MAX_CACHE_TOTAL_BYTES = 32 * 1024 * 1024

interface CacheEntry {
  result: AssetResult
  approxBytes: number
  expiresAt: number
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(p => Number.parseInt(p, 10))
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b, c] = parts as [number, number, number, number]

  if (a === 0) return true // 0.0.0.0/8 ("this" network)
  if (a === 10) return true // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // TEST-NET-3
  if (a >= 224) return true // multicast (224/4) & reserved/broadcast (240/4)

  return false
}

/**
 * Expands an IPv6 address (with optional `::` compression and trailing IPv4 dotted quad)
 * into 8 16-bit groups so CIDR checks do not miss non-canonical representations.
 */
function expandIpv6Groups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%", 1)[0]?.toLowerCase() ?? ""
  const parts = withoutZone.split("::")
  if (parts.length > 2) return null

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return []
    const tokens = segment.split(":")
    const groups: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!
      if (tok.includes(".")) {
        // Dotted-quad IPv4 suffix is only valid in the final position.
        if (i !== tokens.length - 1 || net.isIPv4(tok) === false) return null
        const octets = tok.split(".").map(n => Number.parseInt(n, 10))
        if (octets.length !== 4) return null
        groups.push(((octets[0]! << 8) | octets[1]!) >>> 0)
        groups.push(((octets[2]! << 8) | octets[3]!) >>> 0)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        groups.push(Number.parseInt(tok, 16))
      }
    }
    return groups
  }

  const head = parseSegmentList(parts[0] ?? "")
  const tail = parts.length === 2 ? parseSegmentList(parts[1] ?? "") : []
  if (!head || !tail) return null

  if (parts.length === 1) {
    return head.length === 8 ? head : null
  }

  const missing = 8 - (head.length + tail.length)
  if (missing < 1) return null
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

/**
 * Returns true when an IPv4 or IPv6 address is loopback, private, link-local,
 * ULA, CGNAT, multicast, metadata, or malformed. Used as the SSRF guard for
 * proxied remote Markdown images.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, "")
  const version = net.isIP(clean)
  if (version === 4) {
    return isPrivateOrReservedIpv4(clean)
  }
  if (version !== 6) {
    return true
  }

  const groups = expandIpv6Groups(clean)
  if (!groups) return true

  const allZeroExceptLast = groups.slice(0, 7).every(g => g === 0)
  // :: (unspecified) and ::1 (loopback)
  if (allZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) {
    return true
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) and 64:ff9b::/96 (NAT64 well-known prefix)
  const isIpv4Mapped = groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff
  const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every(g => g === 0)
  if (isIpv4Mapped || isNat64) {
    const hi = groups[6]!
    const lo = groups[7]!
    const ipv4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
    return isPrivateOrReservedIpv4(ipv4)
  }

  const g0 = groups[0]!
  const g1 = groups[1]!
  if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 (ULA)
  if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 (link-local)
  if ((g0 & 0xff00) === 0xff00) return true // ff00::/8 (multicast)
  if (g0 === 0x2001 && g1 === 0x0db8) return true // 2001:db8::/32 (documentation)

  return false
}

function sniffImageMime(buf: Buffer, contentTypeHeader: string | null, urlPath: string): string | null {
  const ct = (contentTypeHeader ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? ""
  if (ct.startsWith("image/")) {
    return ct
  }

  // Sniff magic bytes when raw file hosts serve octet-stream or text/plain (e.g. SVG on raw hosts).
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png"
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return "image/gif"
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp"
  }

  const extMime = getImageMimeType(urlPath)
  if (extMime === "image/svg+xml" || ct === "text/plain" || ct === "application/xml" || ct === "text/xml") {
    const head = buf.subarray(0, 512).toString("utf8").trimStart()
    if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
      return "image/svg+xml"
    }
  }

  if (extMime && (ct === "" || ct === "application/octet-stream")) {
    return extMime
  }

  return null
}

function toDataUri(buf: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buf.toString("base64")}`
}

async function readStreamWithLimit(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer | "TOO_LARGE"> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        return "TOO_LARGE"
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, total)
  } finally {
    reader.releaseLock()
  }
}

export interface AssetServiceOptions {
  fetchImpl?: typeof fetch
  lookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>
}

/**
 * Loads local repo image assets (confined to `repoRoot`), proxies external `https://`
 * Markdown images into safe `data:` URIs with SSRF protection, and loads before/after
 * binary pairs for visual Git image diffs.
 */
export class AssetService {
  private readonly cache = new Map<string, CacheEntry>()
  private cacheTotalBytes = 0
  private readonly fetchImpl: typeof fetch
  private readonly lookupImpl: (hostname: string) => Promise<Array<{ address: string }>>

  constructor(options?: AssetServiceOptions) {
    this.fetchImpl = options?.fetchImpl ?? fetch
    this.lookupImpl = options?.lookupImpl ?? (hostname => dns.lookup(hostname, { all: true }))
  }

  private getCached(key: string): AssetResult | null {
    const entry = this.cache.get(key)
    if (!entry) return null
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key)
      this.cacheTotalBytes -= entry.approxBytes
      return null
    }
    // Refresh insertion order for LRU eviction.
    this.cache.delete(key)
    this.cache.set(key, entry)
    return entry.result
  }

  private setCached(key: string, result: AssetResult, ttlMs: number): void {
    const existing = this.cache.get(key)
    if (existing) {
      this.cache.delete(key)
      this.cacheTotalBytes -= existing.approxBytes
    }
    const approxBytes = result.dataUri ? result.dataUri.length : 256
    if (approxBytes > MAX_CACHE_TOTAL_BYTES / 2) return

    while (
      this.cache.size >= MAX_CACHE_ENTRIES ||
      (this.cacheTotalBytes + approxBytes > MAX_CACHE_TOTAL_BYTES && this.cache.size > 0)
    ) {
      const oldestKey = this.cache.keys().next().value
      if (!oldestKey) break
      const oldest = this.cache.get(oldestKey)
      this.cache.delete(oldestKey)
      if (oldest) this.cacheTotalBytes -= oldest.approxBytes
    }

    this.cache.set(key, { result, approxBytes, expiresAt: Date.now() + ttlMs })
    this.cacheTotalBytes += approxBytes
  }

  /** Resolves either a local workspace image path or an external `https://` image URL into a `data:` URI. */
  async resolveAsset(repoRoot: string, src: string, sourceFilePath?: string): Promise<AssetResult> {
    const trimmed = src.trim()
    if (!trimmed) {
      return { ok: false, error: "Empty image source." }
    }

    if (/^https:\/\//i.test(trimmed)) {
      return this.loadRemoteAsset(trimmed)
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      return { ok: false, error: "Only relative repo paths and https:// image URLs are supported." }
    }

    return this.loadLocalAsset(repoRoot, trimmed, sourceFilePath)
  }

  async loadLocalAsset(repoRoot: string, rawPath: string, sourceFilePath?: string): Promise<AssetResult> {
    const withoutFragment = rawPath.split(/[?#]/, 1)[0] ?? ""
    let decoded: string
    try {
      decoded = decodeURIComponent(withoutFragment)
    } catch {
      decoded = withoutFragment
    }

    if (!decoded) {
      return { ok: false, error: "Empty local image path." }
    }

    const mimeType = getImageMimeType(decoded)
    if (!mimeType) {
      return { ok: false, error: `Unsupported image format: ${decoded}` }
    }

    let realRoot: string
    try {
      realRoot = await fs.realpath(path.resolve(repoRoot))
    } catch {
      return { ok: false, error: "Repository root is not accessible." }
    }

    // Leading slash resolves from repo root (GitHub Markdown convention); relative resolves from source file dir.
    const candidatePath = decoded.startsWith("/")
      ? path.resolve(realRoot, decoded.replace(/^\/+/, ""))
      : sourceFilePath
        ? path.resolve(realRoot, path.dirname(sourceFilePath), decoded)
        : path.resolve(realRoot, decoded)

    let realTarget: string
    try {
      realTarget = await fs.realpath(candidatePath)
    } catch {
      return { ok: false, error: `Image not found: ${decoded}` }
    }

    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return { ok: false, error: "Refused to load image outside the active repository." }
    }

    let stat
    try {
      stat = await fs.stat(realTarget)
    } catch {
      return { ok: false, error: `Image not accessible: ${decoded}` }
    }

    if (!stat.isFile()) {
      return { ok: false, error: `Not a file: ${decoded}` }
    }
    if (stat.size > MAX_LOCAL_IMAGE_BYTES) {
      return {
        ok: false,
        error: `Image is ${formatByteSize(stat.size)} (limit ${formatByteSize(MAX_LOCAL_IMAGE_BYTES)}).`,
      }
    }

    const cacheKey = `local:${realTarget}:${stat.mtimeMs}:${stat.size}`
    const cached = this.getCached(cacheKey)
    if (cached) return cached

    const buf = await fs.readFile(realTarget)
    const result: AssetResult = {
      ok: true,
      dataUri: toDataUri(buf, mimeType),
      mimeType,
      byteSize: buf.byteLength,
    }
    this.setCached(cacheKey, result, REMOTE_CACHE_TTL_MS)
    return result
  }

  private async assertPublicHostname(hostname: string): Promise<void> {
    const cleanHost = hostname
      .trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase()
    if (!cleanHost || cleanHost === "localhost" || cleanHost.endsWith(".localhost")) {
      throw new Error("Blocked external image host.")
    }

    if (net.isIP(cleanHost) !== 0) {
      if (isPrivateOrReservedIp(cleanHost)) {
        throw new Error("Blocked private or reserved IP address.")
      }
      return
    }

    const records = await this.lookupImpl(cleanHost)
    if (records.length === 0) {
      throw new Error(`Could not resolve host "${cleanHost}".`)
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error("Blocked host resolving to a private or reserved IP address.")
      }
    }
  }

  async loadRemoteAsset(rawUrl: string): Promise<AssetResult> {
    // Strip hash fragments (e.g. #gh-dark-mode-only) before caching/fetching.
    const cacheKey = `remote:${rawUrl.split("#", 1)[0] ?? rawUrl}`
    const cached = this.getCached(cacheKey)
    if (cached) return cached

    let currentUrl: URL
    try {
      currentUrl = new URL(rawUrl)
      currentUrl.hash = ""
    } catch {
      return { ok: false, error: "Invalid image URL." }
    }

    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (currentUrl.protocol !== "https:") {
          return { ok: false, error: "Only https:// external images are allowed." }
        }
        if (currentUrl.username || currentUrl.password) {
          return { ok: false, error: "URLs with embedded credentials are not allowed." }
        }

        await this.assertPublicHostname(currentUrl.hostname)

        const response = await this.fetchImpl(currentUrl.toString(), {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
          headers: {
            Accept: "image/*,*/*;q=0.5",
            "User-Agent": "agy-code-explorer",
          },
        })

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location")
          if (!location) {
            return { ok: false, error: `Redirect (${response.status}) missing Location header.` }
          }
          if (hop === MAX_REDIRECTS) {
            return { ok: false, error: "Too many redirects while loading external image." }
          }
          currentUrl = new URL(location, currentUrl)
          continue
        }

        if (!response.ok) {
          return { ok: false, error: `HTTP ${response.status} loading external image.` }
        }

        const contentLenHeader = response.headers.get("content-length")
        if (contentLenHeader) {
          const declaredLen = Number.parseInt(contentLenHeader, 10)
          if (Number.isFinite(declaredLen) && declaredLen > MAX_REMOTE_IMAGE_BYTES) {
            return {
              ok: false,
              error: `Remote image exceeds ${formatByteSize(MAX_REMOTE_IMAGE_BYTES)} limit.`,
            }
          }
        }

        if (!response.body) {
          return { ok: false, error: "Empty response body from external image host." }
        }

        const bodyBuf = await readStreamWithLimit(response.body, MAX_REMOTE_IMAGE_BYTES)
        if (bodyBuf === "TOO_LARGE") {
          return {
            ok: false,
            error: `Remote image exceeds ${formatByteSize(MAX_REMOTE_IMAGE_BYTES)} limit.`,
          }
        }

        const mimeType = sniffImageMime(bodyBuf, response.headers.get("content-type"), currentUrl.pathname)
        if (!mimeType) {
          return { ok: false, error: "Remote URL did not return a supported image." }
        }

        const result: AssetResult = {
          ok: true,
          dataUri: toDataUri(bodyBuf, mimeType),
          mimeType,
          byteSize: bodyBuf.byteLength,
        }
        this.setCached(cacheKey, result, REMOTE_CACHE_TTL_MS)
        return result
      }

      return { ok: false, error: "Too many redirects while loading external image." }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, error: msg }
    }
  }

  /** Loads before/after image data URIs for visual Git diff across any comparison target. */
  async loadImageDiff(
    git: GitService,
    repoRoot: string,
    filePath: string,
    diffTarget: DiffTarget,
    baseRef: string,
    changedFile: ChangedFile | undefined,
    dataDir: string | undefined
  ): Promise<ImageDiffResult> {
    const newMime = getImageMimeType(filePath)
    const oldMime = getImageMimeType(changedFile?.oldPath ?? filePath) ?? newMime
    if (!newMime && !oldMime) {
      return {
        ok: false,
        oldImage: null,
        newImage: null,
        error: `Unsupported image format: ${filePath}`,
      }
    }

    try {
      const pair = await git.readBinaryFilePair(
        repoRoot,
        filePath,
        diffTarget,
        baseRef,
        changedFile,
        dataDir,
        MAX_LOCAL_IMAGE_BYTES
      )

      if (pair.oldBuffer === "TOO_LARGE" || pair.newBuffer === "TOO_LARGE") {
        return {
          ok: false,
          status: changedFile?.status,
          oldImage: null,
          newImage: null,
          error: `Image exceeds ${formatByteSize(MAX_LOCAL_IMAGE_BYTES)} interactive preview limit.`,
        }
      }

      const oldImage: ImageDiffSide | null =
        pair.oldBuffer && oldMime
          ? {
              dataUri: toDataUri(pair.oldBuffer, oldMime),
              mimeType: oldMime,
              byteSize: pair.oldBuffer.byteLength,
              path: pair.oldPath,
            }
          : null

      const newImage: ImageDiffSide | null =
        pair.newBuffer && newMime
          ? {
              dataUri: toDataUri(pair.newBuffer, newMime),
              mimeType: newMime,
              byteSize: pair.newBuffer.byteLength,
              path: pair.newPath,
            }
          : null

      if (!oldImage && !newImage) {
        return {
          ok: false,
          status: changedFile?.status,
          oldImage: null,
          newImage: null,
          error: "Image file could not be read from git or disk.",
        }
      }

      return {
        ok: true,
        status: changedFile?.status,
        oldImage,
        newImage,
      }
    } catch (err) {
      return {
        ok: false,
        status: changedFile?.status,
        oldImage: null,
        newImage: null,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
}
