/** Preview renderers supported by Code Explorer's Preview mode. */
export type PreviewKind = "markdown" | "csv" | "mermaid" | "svg" | "image"

/** Allowed image extensions mapped to safe MIME types for data: URI rendering. */
export const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
}

const RASTER_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".ico", ".bmp"])

/** Extracts a lowercased file extension (including leading dot) from a POSIX or Windows path. */
export function getFileExtension(filePath: string): string {
  const clean = filePath.split(/[?#]/, 1)[0] ?? ""
  const base = clean.split(/[\\/]/).pop()?.toLowerCase() ?? ""
  const dotIdx = base.lastIndexOf(".")
  return dotIdx > 0 ? base.slice(dotIdx) : ""
}

/** Returns true when the path refers to a binary raster image handled by ImageViewer. */
export function isRasterImagePath(filePath: string): boolean {
  return RASTER_IMAGE_EXTS.has(getFileExtension(filePath))
}

/** Resolves the image MIME type for a supported image or SVG path, or null if unsupported. */
export function getImageMimeType(filePath: string): string | null {
  return IMAGE_MIME_BY_EXT[getFileExtension(filePath)] ?? null
}

/** Classifies a workspace file into its Preview mode renderer, or null if text-only. */
export function detectPreviewKind(filePath: string, language?: string): PreviewKind | null {
  const ext = getFileExtension(filePath)
  if (ext === ".md" || ext === ".mdx" || language === "markdown" || language === "mdx") {
    return "markdown"
  }
  if (ext === ".csv" || ext === ".tsv") {
    return "csv"
  }
  if (ext === ".mmd" || ext === ".mermaid" || language === "mermaid") {
    return "mermaid"
  }
  if (ext === ".svg") {
    return "svg"
  }
  if (RASTER_IMAGE_EXTS.has(ext)) {
    return "image"
  }
  return null
}

/** Formats a byte count into a compact human-readable label (e.g. `142.3 KB`). */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
