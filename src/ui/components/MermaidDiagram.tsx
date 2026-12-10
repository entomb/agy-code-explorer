import React, { useEffect, useState } from "react"
import { AlertTriangle, Code2, Copy, Eye, Maximize2, Minimize2, ZoomIn, ZoomOut } from "lucide-react"
import { renderMermaidSvg } from "../lib/mermaid.js"

interface MermaidDiagramProps {
  code: string
  theme: "light" | "dark"
  standalone?: boolean
  onCopy?: (message: string) => void
}

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

function stepZoom(current: number | "fit", delta: number): number {
  const base = current === "fit" ? 1 : current
  if (delta > 0) {
    return ZOOM_STEPS.find(s => s > base + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!
  }
  const lower = [...ZOOM_STEPS].reverse().find(s => s < base - 0.01)
  return lower ?? ZOOM_STEPS[0]!
}

export const MermaidDiagram: React.FC<MermaidDiagramProps> = React.memo(
  ({ code, theme, standalone = false, onCopy }) => {
    const [svg, setSvg] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [rendering, setRendering] = useState(true)
    const [showSource, setShowSource] = useState(false)
    const [zoom, setZoom] = useState<number | "fit">("fit")
    const [expanded, setExpanded] = useState(false)

    useEffect(() => {
      let cancelled = false
      setRendering(true)
      setError(null)
      void renderMermaidSvg(code, theme).then(res => {
        if (cancelled) return
        setRendering(false)
        if (res.ok) {
          setSvg(res.svg)
          setError(null)
        } else {
          setSvg(null)
          setError(res.error)
        }
      })
      return () => {
        cancelled = true
      }
    }, [code, theme])

    useEffect(() => {
      if (!expanded) return
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") setExpanded(false)
      }
      window.addEventListener("keydown", onKeyDown)
      return () => window.removeEventListener("keydown", onKeyDown)
    }, [expanded])

    const handleCopy = async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text)
        onCopy?.(label)
      } catch {
        // Ignore clipboard denial in restricted frames.
      }
    }

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setZoom(prev => stepZoom(prev, e.deltaY < 0 ? 1 : -1))
    }

    const zoomLabel = zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`

    const renderToolbar = (inLightbox: boolean) => (
      <div className="mermaid-toolbar">
        <span className="mermaid-label">Mermaid</span>
        <div className="mermaid-actions">
          {!standalone && !inLightbox && (
            <button
              type="button"
              className={`btn-chip btn-chip-xs ${showSource ? "active" : ""}`}
              onClick={() => setShowSource(v => !v)}
              title={showSource ? "Show rendered diagram" : "Show Mermaid source"}
            >
              {showSource ? <Eye size={12} /> : <Code2 size={12} />}
              <span>{showSource ? "Diagram" : "Source"}</span>
            </button>
          )}
          {!showSource && svg && (
            <div className="zoom-group" role="group" aria-label="Diagram zoom">
              <button
                type="button"
                className="icon-btn-tiny"
                onClick={() => setZoom(z => stepZoom(z, -1))}
                title="Zoom out"
              >
                <ZoomOut size={12} />
              </button>
              <button
                type="button"
                className="zoom-readout"
                onClick={() => setZoom(z => (z === "fit" ? 1 : "fit"))}
                title="Toggle Fit / 100%"
              >
                {zoomLabel}
              </button>
              <button
                type="button"
                className="icon-btn-tiny"
                onClick={() => setZoom(z => stepZoom(z, 1))}
                title="Zoom in"
              >
                <ZoomIn size={12} />
              </button>
            </div>
          )}
          {svg && (
            <button
              type="button"
              className="btn-chip btn-chip-xs"
              onClick={() => void handleCopy(svg, "Copied Mermaid SVG")}
              title="Copy rendered SVG"
            >
              <Copy size={11} />
              <span>SVG</span>
            </button>
          )}
          <button
            type="button"
            className="btn-chip btn-chip-xs"
            onClick={() => void handleCopy(code, "Copied Mermaid source")}
            title="Copy Mermaid source"
          >
            <Copy size={11} />
            <span>Code</span>
          </button>
          {!standalone && (
            <button
              type="button"
              className="icon-btn-tiny"
              onClick={() => setExpanded(v => !v)}
              title={inLightbox ? "Close expanded diagram (Esc)" : "Expand diagram"}
            >
              {inLightbox ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
          )}
        </div>
      </div>
    )

    const renderBody = (inLightbox: boolean) => {
      if (showSource && !inLightbox) {
        return (
          <pre className="mermaid-source">
            <code>{code}</code>
          </pre>
        )
      }

      if (rendering && !svg) {
        return <div className="mermaid-status">Rendering diagram...</div>
      }

      if (error) {
        return (
          <div className="mermaid-error-wrap">
            <div className="mermaid-error-banner">
              <AlertTriangle size={13} />
              <span>{error}</span>
            </div>
            <pre className="mermaid-source">
              <code>{code}</code>
            </pre>
          </div>
        )
      }

      if (!svg) {
        return <div className="mermaid-status">Mermaid diagram is empty.</div>
      }

      return (
        <div
          className={`mermaid-stage ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"} ${standalone || inLightbox ? "stage-full" : ""}`}
          onWheel={handleWheel}
        >
          <div
            className="mermaid-svg-host"
            style={zoom === "fit" ? undefined : { transform: `scale(${zoom})`, transformOrigin: "top center" }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      )
    }

    return (
      <>
        <div className={`mermaid-card ${standalone ? "mermaid-standalone" : ""}`}>
          {renderToolbar(false)}
          {renderBody(false)}
        </div>

        {expanded && (
          <div className="modal-backdrop" onMouseDown={() => setExpanded(false)}>
            <div className="modal-card mermaid-lightbox" onMouseDown={e => e.stopPropagation()}>
              {renderToolbar(true)}
              {renderBody(true)}
            </div>
          </div>
        )}
      </>
    )
  }
)
