import React, { useEffect, useMemo, useRef } from "react"
import { marked } from "marked"
import type { AssetResult } from "../../shared/types.js"
import { MermaidDiagram } from "./MermaidDiagram.js"

interface MarkdownPreviewProps {
  content: string
  filePath: string
  theme: "light" | "dark"
  onResolveAsset: (src: string, sourceFilePath: string) => Promise<AssetResult>
  onOpenLink?: (url: string) => void
  onNavigateFile?: (relPath: string) => void
  onCopyText?: (text: string, label: string) => Promise<boolean>
}

type MarkdownSegment = { kind: "html"; html: string } | { kind: "mermaid"; code: string; index: number }

interface PreparedMarkdown {
  segments: MarkdownSegment[]
  assetSources: string[]
}

const UNSAFE_URL_PROTO_RE = /^(?:javascript|vbscript):/i
const EXTERNAL_URL_RE = /^https?:\/\//i
const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const MERMAID_MARKER_RE = /<div data-mermaid-placeholder="(\d+)"><\/div>/g
const ASSET_CONCURRENCY = 5

/** Generates a GitHub-compatible anchor slug for Markdown headings. */
function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

/** Resolves a relative Markdown link against the current file path; returns null if it escapes repo root. */
export function resolveRepoRelativeLink(currentFilePath: string, rawHref: string): string | null {
  const withoutHash = rawHref.split(/[?#]/, 1)[0]?.trim() ?? ""
  if (!withoutHash) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(withoutHash)
  } catch {
    decoded = withoutHash
  }

  const baseParts = decoded.startsWith("/") ? [] : currentFilePath.split("/").slice(0, -1)
  const relParts = decoded.replace(/^\/+/, "").split("/")
  const stack = [...baseParts]

  for (const seg of relParts) {
    if (!seg || seg === ".") continue
    if (seg === "..") {
      if (stack.length === 0) return null
      stack.pop()
    } else {
      stack.push(seg)
    }
  }

  return stack.length > 0 ? stack.join("/") : null
}

function firstSrcsetUrl(srcset: string): string {
  const firstCandidate = srcset.split(",", 1)[0]?.trim() ?? ""
  return firstCandidate.split(/\s+/, 1)[0]?.trim() ?? ""
}

/**
 * Sanitizes parsed Markdown HTML, adds heading anchor IDs, rewrites image tags so
 * the iframe never triggers blocked CSP requests, and extracts fenced Mermaid blocks
 * into React component placeholders.
 */
function prepareMarkdownHtml(rawHtml: string): PreparedMarkdown {
  const parser = new DOMParser()
  const doc = parser.parseFromString(rawHtml, "text/html")

  const forbidden = doc.querySelectorAll("script, style, iframe, object, embed, form, meta, link")
  for (const el of forbidden) {
    el.remove()
  }

  const slugCounts = new Map<string, number>()
  const headings = doc.body.querySelectorAll("h1, h2, h3, h4, h5, h6")
  for (const heading of headings) {
    if (!heading.id) {
      const base = slugifyHeading(heading.textContent ?? "")
      if (base) {
        const seen = slugCounts.get(base) ?? 0
        slugCounts.set(base, seen + 1)
        heading.id = seen === 0 ? base : `${base}-${seen}`
      }
    }
  }

  // Extract fenced ```mermaid code blocks into indexed placeholders before stripping attributes.
  const mermaidBlocks: string[] = []
  const codeBlocks = doc.body.querySelectorAll("pre > code")
  for (const codeEl of codeBlocks) {
    const cls = codeEl.className || ""
    if (/\b(?:language|lang)-mermaid\b/i.test(cls)) {
      const pre = codeEl.parentElement
      if (!pre) continue
      const idx = mermaidBlocks.length
      mermaidBlocks.push(codeEl.textContent ?? "")
      const marker = doc.createElement("div")
      marker.setAttribute("data-mermaid-placeholder", String(idx))
      pre.replaceWith(marker)
    }
  }

  const assetSourceSet = new Set<string>()

  // Convert GitHub-style <picture><source media="(prefers-color-scheme: ...)"> into data attributes on <img>
  // so the browser never issues blocked CSP requests for <source srcset>.
  const pictures = doc.body.querySelectorAll("picture")
  for (const pic of pictures) {
    const img = pic.querySelector("img")
    const sources = pic.querySelectorAll("source")
    if (img) {
      for (const source of sources) {
        const media = (source.getAttribute("media") ?? "").toLowerCase()
        const url = firstSrcsetUrl(source.getAttribute("srcset") ?? "")
        if (!url || UNSAFE_URL_PROTO_RE.test(url)) continue
        if (media.includes("prefers-color-scheme: dark")) {
          img.setAttribute("data-asset-dark", url)
          assetSourceSet.add(url)
        } else if (media.includes("prefers-color-scheme: light")) {
          img.setAttribute("data-asset-light", url)
          assetSourceSet.add(url)
        }
      }
    }
    for (const source of sources) {
      source.remove()
    }
  }

  const allEls = doc.body.querySelectorAll("*")
  for (const el of allEls) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const val = attr.value.trim()
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name)
      } else if ((name === "href" || name === "src" || name === "srcset") && UNSAFE_URL_PROTO_RE.test(val)) {
        el.removeAttribute(attr.name)
      } else if (name === "href" && /^data:/i.test(val)) {
        el.removeAttribute(attr.name)
      } else if (name === "src" && /^data:/i.test(val) && !/^data:image\//i.test(val)) {
        el.removeAttribute(attr.name)
      }
    }

    if (el.tagName === "IMG") {
      el.removeAttribute("srcset")
      const rawSrc = el.getAttribute("src")?.trim() ?? ""
      if (rawSrc && !/^data:image\//i.test(rawSrc)) {
        el.removeAttribute("src")
        el.setAttribute("data-asset-src", rawSrc)
        el.setAttribute("data-asset-state", "loading")
        assetSourceSet.add(rawSrc)

        if (/#gh-dark-mode-only$/i.test(rawSrc)) {
          el.setAttribute("data-gh-theme", "dark")
        } else if (/#gh-light-mode-only$/i.test(rawSrc)) {
          el.setAttribute("data-gh-theme", "light")
        }
      }
    }
  }

  const sanitizedHtml = doc.body.innerHTML
  const segments: MarkdownSegment[] = []
  let lastIndex = 0
  MERMAID_MARKER_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = MERMAID_MARKER_RE.exec(sanitizedHtml)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "html", html: sanitizedHtml.slice(lastIndex, match.index) })
    }
    const idx = Number.parseInt(match[1] ?? "0", 10)
    segments.push({ kind: "mermaid", index: idx, code: mermaidBlocks[idx] ?? "" })
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < sanitizedHtml.length) {
    segments.push({ kind: "html", html: sanitizedHtml.slice(lastIndex) })
  }

  return { segments, assetSources: [...assetSourceSet] }
}

const StaticHtmlChunk: React.FC<{ html: string }> = React.memo(({ html }) => (
  <div className="md-html-chunk" dangerouslySetInnerHTML={{ __html: html }} />
))

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = React.memo(
  ({ content, filePath, theme, onResolveAsset, onOpenLink, onNavigateFile, onCopyText }) => {
    const articleRef = useRef<HTMLElement | null>(null)
    const assetCacheRef = useRef<Map<string, AssetResult>>(new Map())

    const prepared = useMemo(() => {
      const raw = marked.parse(content, { gfm: true, breaks: false, async: false })
      return prepareMarkdownHtml(typeof raw === "string" ? raw : "")
    }, [content])

    useEffect(() => {
      const container = articleRef.current
      if (!container) return

      const imgs = Array.from(container.querySelectorAll<HTMLImageElement>("img[data-asset-src]"))
      if (imgs.length === 0) return

      const pickImgSource = (img: HTMLImageElement): string => {
        if (theme === "dark" && img.dataset.assetDark) return img.dataset.assetDark
        if (theme === "light" && img.dataset.assetLight) return img.dataset.assetLight
        return img.dataset.assetSrc ?? ""
      }

      const applyToMatchingImgs = (src: string, res: AssetResult) => {
        for (const img of imgs) {
          if (pickImgSource(img) !== src) continue
          if (res.ok && res.dataUri) {
            img.src = res.dataUri
            img.dataset.assetState = "loaded"
            img.removeAttribute("data-asset-error")
          } else {
            img.removeAttribute("src")
            img.dataset.assetState = "error"
            img.setAttribute("data-asset-error", res.error ?? "Failed to load image")
            if (!img.title) img.title = res.error ?? "Failed to load image"
          }
        }
      }

      const needed = new Set<string>()
      for (const img of imgs) {
        const src = pickImgSource(img)
        if (!src) continue
        // Cache remote URLs in UI state across theme toggles; local repo files always check server mtime cache.
        const isRemote = EXTERNAL_URL_RE.test(src)
        const cacheKey = `${filePath}\0${src}`
        const cached = isRemote ? assetCacheRef.current.get(cacheKey) : undefined
        if (cached) {
          applyToMatchingImgs(src, cached)
        } else {
          img.dataset.assetState = "loading"
          needed.add(src)
        }
      }

      if (needed.size === 0) return

      let cancelled = false
      const queue = [...needed]

      const worker = async () => {
        while (queue.length > 0) {
          if (cancelled) return
          const src = queue.shift()
          if (!src) return
          const cacheKey = `${filePath}\0${src}`
          let res: AssetResult
          try {
            res = await onResolveAsset(src, filePath)
          } catch (err) {
            res = { ok: false, error: err instanceof Error ? err.message : String(err) }
          }
          if (cancelled) return
          if (EXTERNAL_URL_RE.test(src)) {
            if (assetCacheRef.current.size > 150) {
              assetCacheRef.current.clear()
            }
            assetCacheRef.current.set(cacheKey, res)
          }
          applyToMatchingImgs(src, res)
        }
      }

      const workerCount = Math.min(ASSET_CONCURRENCY, queue.length)
      for (let i = 0; i < workerCount; i++) {
        void worker()
      }

      return () => {
        cancelled = true
      }
    }, [filePath, onResolveAsset, prepared, theme])

    const handleClick = (e: React.MouseEvent<HTMLElement>) => {
      const anchor = (e.target as HTMLElement | null)?.closest("a")
      if (!anchor) return
      const href = anchor.getAttribute("href")?.trim()
      if (!href) return

      if (href.startsWith("#")) {
        e.preventDefault()
        const targetId = decodeURIComponent(href.slice(1))
        const container = articleRef.current
        if (!container || !targetId) return
        const targetEl =
          Array.from(container.querySelectorAll<HTMLElement>("[id]")).find(
            el => el.id === targetId || el.id.toLowerCase() === targetId.toLowerCase()
          ) ?? null
        targetEl?.scrollIntoView({ behavior: "smooth", block: "start" })
        return
      }

      if (EXTERNAL_URL_RE.test(href)) {
        e.preventDefault()
        onOpenLink?.(href)
        return
      }

      if (ANY_SCHEME_RE.test(href)) {
        e.preventDefault()
        return
      }

      e.preventDefault()
      const resolved = resolveRepoRelativeLink(filePath, href)
      if (resolved) {
        onNavigateFile?.(resolved)
      }
    }

    if (!content.trim()) {
      return <div className="empty-state">Markdown file is empty.</div>
    }

    return (
      <article ref={articleRef} className="md-preview" onClick={handleClick}>
        {prepared.segments.map((seg, idx) =>
          seg.kind === "html" ? (
            <StaticHtmlChunk key={`html-${idx}`} html={seg.html} />
          ) : (
            <MermaidDiagram key={`mmd-${seg.index}`} code={seg.code} theme={theme} onCopyText={onCopyText} />
          )
        )}
      </article>
    )
  }
)
