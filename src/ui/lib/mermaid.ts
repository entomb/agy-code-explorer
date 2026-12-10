const MAX_SVG_CACHE = 80
const svgCache = new Map<string, string>()

let renderQueue: Promise<void> = Promise.resolve()
let renderCounter = 0
let activeTheme: "light" | "dark" | null = null

export type MermaidRenderResult = { ok: true; svg: string } | { ok: false; error: string }

function setCachedSvg(key: string, svg: string): void {
  if (svgCache.has(key)) {
    svgCache.delete(key)
  }
  while (svgCache.size >= MAX_SVG_CACHE) {
    const oldest = svgCache.keys().next().value
    if (!oldest) break
    svgCache.delete(oldest)
  }
  svgCache.set(key, svg)
}

/**
 * Renders a Mermaid diagram to a theme-matched SVG string using a serialized queue
 * because Mermaid's singleton `initialize()` / `render()` API mutates global config.
 */
export function renderMermaidSvg(code: string, theme: "light" | "dark"): Promise<MermaidRenderResult> {
  const trimmed = code.trim()
  if (!trimmed) {
    return Promise.resolve({ ok: false, error: "Mermaid diagram is empty." })
  }

  const cacheKey = `${theme}\0${trimmed}`
  const cached = svgCache.get(cacheKey)
  if (cached) {
    svgCache.delete(cacheKey)
    svgCache.set(cacheKey, cached)
    return Promise.resolve({ ok: true, svg: cached })
  }

  const task = renderQueue.then(async (): Promise<MermaidRenderResult> => {
    const cachedAgain = svgCache.get(cacheKey)
    if (cachedAgain) return { ok: true, svg: cachedAgain }

    const id = `agy-mermaid-${++renderCounter}`
    try {
      const { default: mermaid } = await import("mermaid")
      if (activeTheme !== theme) {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: theme === "dark" ? "dark" : "default",
          fontFamily: "var(--font-ui)",
          suppressErrorRendering: true,
        })
        activeTheme = theme
      }

      const { svg } = await mermaid.render(id, trimmed)
      setCachedSvg(cacheKey, svg)
      return { ok: true, svg }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, error: msg || "Failed to render Mermaid diagram." }
    } finally {
      // Mermaid can leave temporary error/layout elements attached to document.body on parse failure.
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })

  renderQueue = task.then(
    () => undefined,
    () => undefined
  )

  return task
}
