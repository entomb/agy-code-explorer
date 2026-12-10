import React, { useEffect, useRef, useState } from "react"
import { Columns2, Contrast, Eye, Layers, MoveHorizontal, ZoomIn, ZoomOut } from "lucide-react"
import type { AssetResult, DiffTarget, FileViewData, ImageDiffResult, ImageDiffSide } from "../../shared/types.js"
import { formatByteSize } from "../../shared/preview.js"

interface ImageViewerProps {
  file: FileViewData
  diffTarget: DiffTarget
  baseRef: string
  onLoadAsset: (src: string) => Promise<AssetResult>
  onLoadImageDiff: (filePath: string) => Promise<ImageDiffResult>
}

type CompareMode = "side-by-side" | "swipe" | "onion" | "diff" | "current"
type BackdropKind = "checker" | "light" | "dark" | "solid"

interface ImgDims {
  w: number
  h: number
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]

function stepZoom(current: number | "fit", delta: number): number {
  const base = current === "fit" ? 1 : current
  if (delta > 0) {
    return ZOOM_STEPS.find(s => s > base + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!
  }
  const lower = [...ZOOM_STEPS].reverse().find(s => s < base - 0.01)
  return lower ?? ZOOM_STEPS[0]!
}

function formatByteDelta(oldBytes: number, newBytes: number): string {
  const delta = newBytes - oldBytes
  if (delta === 0) return "±0 B"
  const sign = delta > 0 ? "+" : "-"
  return `${sign}${formatByteSize(Math.abs(delta))}`
}

export const ImageViewer: React.FC<ImageViewerProps> = ({
  file,
  diffTarget,
  baseRef,
  onLoadAsset,
  onLoadImageDiff,
}) => {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [singleAsset, setSingleAsset] = useState<AssetResult | null>(null)
  const [diffData, setDiffData] = useState<ImageDiffResult | null>(null)
  const [compareMode, setCompareMode] = useState<CompareMode>("side-by-side")
  const [backdrop, setBackdrop] = useState<BackdropKind>("checker")
  const [zoom, setZoom] = useState<number | "fit">("fit")
  const [swipePct, setSwipePct] = useState(50)
  const [onionOpacity, setOnionOpacity] = useState(50)
  const [oldDims, setOldDims] = useState<ImgDims | null>(null)
  const [newDims, setNewDims] = useState<ImgDims | null>(null)
  const swipeStageRef = useRef<HTMLDivElement | null>(null)
  const draggingSwipeRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setSingleAsset(null)
    setDiffData(null)
    setOldDims(null)
    setNewDims(null)
    setZoom("fit")
    setSwipePct(50)
    setOnionOpacity(50)

    if (file.hasDiff) {
      void onLoadImageDiff(file.filePath)
        .then(res => {
          if (cancelled) return
          setLoading(false)
          if (!res.ok) {
            setError(res.error ?? "Failed to load image diff.")
          } else {
            setDiffData(res)
            setCompareMode(res.oldImage && res.newImage ? "side-by-side" : "current")
          }
        })
        .catch(err => {
          if (cancelled) return
          setLoading(false)
          setError(err instanceof Error ? err.message : String(err))
        })
    } else {
      void onLoadAsset(file.filePath)
        .then(res => {
          if (cancelled) return
          setLoading(false)
          if (!res.ok) {
            setError(res.error ?? "Failed to load image.")
          } else {
            setSingleAsset(res)
          }
        })
        .catch(err => {
          if (cancelled) return
          setLoading(false)
          setError(err instanceof Error ? err.message : String(err))
        })
    }

    return () => {
      cancelled = true
    }
  }, [baseRef, diffTarget, file.filePath, file.hasDiff, onLoadAsset, onLoadImageDiff])

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    setZoom(prev => stepZoom(prev, e.deltaY < 0 ? 1 : -1))
  }

  const updateSwipeFromClientX = (clientX: number) => {
    const el = swipeStageRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
    setSwipePct(pct)
  }

  const imgStyle = (dims: ImgDims | null): React.CSSProperties | undefined => {
    if (zoom === "fit") return undefined
    if (dims) {
      return {
        width: `${Math.round(dims.w * zoom)}px`,
        height: `${Math.round(dims.h * zoom)}px`,
        maxWidth: "none",
        maxHeight: "none",
      }
    }
    return { transform: `scale(${zoom})`, transformOrigin: "top left" }
  }

  const oldImg: ImageDiffSide | null = diffData?.oldImage ?? null
  const newImg: ImageDiffSide | null =
    diffData?.newImage ??
    (singleAsset?.ok && singleAsset.dataUri
      ? {
          dataUri: singleAsset.dataUri,
          mimeType: singleAsset.mimeType ?? "image/*",
          byteSize: singleAsset.byteSize ?? 0,
          path: file.filePath,
        }
      : null)

  const hasBothSides = Boolean(oldImg && newImg)
  const effectiveCompare: CompareMode = hasBothSides ? compareMode : "current"
  const zoomLabel = zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`
  const backdropClass = `img-backdrop-${backdrop}`

  if (loading) {
    return (
      <div className="image-viewer">
        <div className="empty-state">Loading image preview...</div>
      </div>
    )
  }

  if (error || (!oldImg && !newImg)) {
    return (
      <div className="image-viewer">
        <div className="empty-state">
          <p className="empty-title">{error ?? "Unable to preview image."}</p>
        </div>
      </div>
    )
  }

  const renderSingleMetadata = (side: ImageDiffSide, dims: ImgDims | null) => (
    <span className="image-meta-text">
      {dims ? `${dims.w} × ${dims.h} px · ` : ""}
      {formatByteSize(side.byteSize)} · {side.mimeType.replace("image/", "").toUpperCase()}
    </span>
  )

  return (
    <div className="image-viewer">
      <div className="image-toolbar">
        <div className="image-toolbar-left">
          {hasBothSides ? (
            <div className="mode-switch" role="group" aria-label="Image diff mode">
              <button
                type="button"
                className={`mode-btn ${effectiveCompare === "side-by-side" ? "active" : ""}`}
                onClick={() => setCompareMode("side-by-side")}
                title="Side-by-side before and after"
              >
                <Columns2 size={12} />
                <span>Side-by-Side</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveCompare === "swipe" ? "active" : ""}`}
                onClick={() => setCompareMode("swipe")}
                title="Draggable before/after curtain"
              >
                <MoveHorizontal size={12} />
                <span>Swipe</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveCompare === "onion" ? "active" : ""}`}
                onClick={() => setCompareMode("onion")}
                title="Opacity blend between before and after"
              >
                <Layers size={12} />
                <span>Onion</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveCompare === "diff" ? "active" : ""}`}
                onClick={() => setCompareMode("diff")}
                title="Pixel difference blend"
              >
                <Contrast size={12} />
                <span>Diff</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveCompare === "current" ? "active" : ""}`}
                onClick={() => setCompareMode("current")}
                title="Current image only"
              >
                <Eye size={12} />
                <span>Current</span>
              </button>
            </div>
          ) : file.hasDiff ? (
            <span className={`image-status-pill ${newImg ? "status-added" : "status-deleted"}`}>
              {newImg ? "Added" : "Deleted"}
            </span>
          ) : null}

          <div className="image-meta-pill">
            {hasBothSides && oldImg && newImg ? (
              <span className="image-meta-text">
                {oldDims ? `${oldDims.w}×${oldDims.h} ` : ""}({formatByteSize(oldImg.byteSize)}) →{" "}
                {newDims ? `${newDims.w}×${newDims.h} ` : ""}({formatByteSize(newImg.byteSize)},{" "}
                {formatByteDelta(oldImg.byteSize, newImg.byteSize)})
              </span>
            ) : newImg ? (
              renderSingleMetadata(newImg, newDims)
            ) : oldImg ? (
              renderSingleMetadata(oldImg, oldDims)
            ) : null}
          </div>
        </div>

        <div className="image-toolbar-right">
          <div className="mode-switch" role="group" aria-label="Image canvas background">
            {(
              [
                ["checker", "Checker"],
                ["light", "Light"],
                ["dark", "Dark"],
                ["solid", "Auto"],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                className={`mode-btn ${backdrop === kind ? "active" : ""}`}
                onClick={() => setBackdrop(kind)}
                title={`${label} background`}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="zoom-group" role="group" aria-label="Image zoom">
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
        </div>
      </div>

      {effectiveCompare === "onion" && hasBothSides && (
        <div className="image-slider-bar">
          <span className="slider-end-label">Before</span>
          <input
            type="range"
            min={0}
            max={100}
            value={onionOpacity}
            onChange={e => setOnionOpacity(Number(e.target.value))}
            aria-label="After image opacity"
          />
          <span className="slider-end-label">After ({onionOpacity}%)</span>
        </div>
      )}

      <div className="image-viewport" onWheel={handleWheel}>
        {effectiveCompare === "side-by-side" && oldImg && newImg ? (
          <div className="image-side-grid">
            <div className="image-pane image-pane-old">
              <div className="image-pane-label label-old">
                <span>Before</span>
                <span className="pane-sub">
                  {oldDims ? `${oldDims.w}×${oldDims.h} · ` : ""}
                  {formatByteSize(oldImg.byteSize)}
                </span>
              </div>
              <div className={`image-canvas ${backdropClass} ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"}`}>
                <img
                  src={oldImg.dataUri}
                  alt={`Before: ${oldImg.path}`}
                  style={imgStyle(oldDims)}
                  onClick={() => setZoom(z => (z === "fit" ? 1 : "fit"))}
                  onLoad={e => setOldDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                />
              </div>
            </div>

            <div className="image-pane image-pane-new">
              <div className="image-pane-label label-new">
                <span>After</span>
                <span className="pane-sub">
                  {newDims ? `${newDims.w}×${newDims.h} · ` : ""}
                  {formatByteSize(newImg.byteSize)}
                </span>
              </div>
              <div className={`image-canvas ${backdropClass} ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"}`}>
                <img
                  src={newImg.dataUri}
                  alt={`After: ${newImg.path}`}
                  style={imgStyle(newDims)}
                  onClick={() => setZoom(z => (z === "fit" ? 1 : "fit"))}
                  onLoad={e => setNewDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                />
              </div>
            </div>
          </div>
        ) : effectiveCompare === "swipe" && oldImg && newImg ? (
          <div className="image-overlay-wrap">
            <div
              ref={swipeStageRef}
              className={`image-swipe-stage ${backdropClass} ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"}`}
              onPointerDown={e => {
                draggingSwipeRef.current = true
                e.currentTarget.setPointerCapture(e.pointerId)
                updateSwipeFromClientX(e.clientX)
              }}
              onPointerMove={e => {
                if (!draggingSwipeRef.current) return
                updateSwipeFromClientX(e.clientX)
              }}
              onPointerUp={e => {
                draggingSwipeRef.current = false
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }}
            >
              <img
                className="swipe-img-base"
                src={newImg.dataUri}
                alt={`After: ${newImg.path}`}
                draggable={false}
                style={imgStyle(newDims)}
                onLoad={e => setNewDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              />
              <img
                className="swipe-img-overlay"
                src={oldImg.dataUri}
                alt={`Before: ${oldImg.path}`}
                draggable={false}
                style={{
                  ...(imgStyle(oldDims) ?? {}),
                  clipPath: `inset(0 ${100 - swipePct}% 0 0)`,
                }}
                onLoad={e => setOldDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              />
              <div
                className="swipe-divider"
                style={{ left: `${swipePct}%` }}
                role="slider"
                tabIndex={0}
                aria-label="Before and after comparison divider"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(swipePct)}
                onKeyDown={e => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault()
                    setSwipePct(p => Math.max(0, p - 5))
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault()
                    setSwipePct(p => Math.min(100, p + 5))
                  }
                }}
              >
                <span className="swipe-knob">
                  <MoveHorizontal size={12} />
                </span>
              </div>
              <span className="overlay-badge badge-left label-old">Before</span>
              <span className="overlay-badge badge-right label-new">After</span>
            </div>
          </div>
        ) : (effectiveCompare === "onion" || effectiveCompare === "diff") && oldImg && newImg ? (
          <div className="image-overlay-wrap">
            <div
              className={`image-onion-stage ${effectiveCompare === "diff" ? "img-backdrop-dark" : backdropClass} ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"}`}
            >
              <img
                className="onion-img-base"
                src={oldImg.dataUri}
                alt={`Before: ${oldImg.path}`}
                style={imgStyle(oldDims)}
                onLoad={e => setOldDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              />
              <img
                className={`onion-img-top ${effectiveCompare === "diff" ? "blend-diff" : ""}`}
                src={newImg.dataUri}
                alt={`After: ${newImg.path}`}
                style={{
                  ...(imgStyle(newDims) ?? {}),
                  ...(effectiveCompare === "onion" ? { opacity: onionOpacity / 100 } : {}),
                }}
                onLoad={e => setNewDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              />
            </div>
          </div>
        ) : (
          <div className="image-single-wrap">
            <div className={`image-canvas ${backdropClass} ${zoom === "fit" ? "zoom-fit" : "zoom-scaled"}`}>
              <img
                src={(newImg ?? oldImg)!.dataUri}
                alt={(newImg ?? oldImg)!.path}
                style={imgStyle(newImg ? newDims : oldDims)}
                onClick={() => setZoom(z => (z === "fit" ? 1 : "fit"))}
                onLoad={e => {
                  const dims = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }
                  if (newImg) setNewDims(dims)
                  else setOldDims(dims)
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
