/**
 * Attempts a legacy synchronous copy via a temporary off-screen textarea.
 * Often succeeds inside sandboxed iframes where the Async Clipboard API is
 * blocked by Permissions Policy, as long as transient user activation is live.
 */
function copyWithExecCommand(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.readOnly = true
  textarea.setAttribute("aria-hidden", "true")
  textarea.style.position = "fixed"
  textarea.style.top = "0"
  textarea.style.left = "-9999px"
  textarea.style.opacity = "0"
  textarea.style.pointerEvents = "none"
  textarea.style.userSelect = "text"

  document.body.appendChild(textarea)
  try {
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    textarea.remove()
    if (previousFocus?.isConnected) {
      previousFocus.focus({ preventScroll: true })
    }
  }
}

/**
 * Copies text to the clipboard using a three-tier fallback chain:
 * 1. Async Clipboard API (`navigator.clipboard.writeText`)
 * 2. Synchronous `document.execCommand("copy")`
 * 3. Host OS clipboard via an app-only MCP server tool
 */
export async function copyTextWithFallback(
  text: string,
  serverFallback?: (value: string) => Promise<boolean>
): Promise<boolean> {
  if (!text) return false

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Blocked by iframe Permissions Policy or non-secure context; fall through.
    }
  }

  if (copyWithExecCommand(text)) {
    return true
  }

  if (serverFallback) {
    try {
      return await serverFallback(text)
    } catch {
      return false
    }
  }

  return false
}
