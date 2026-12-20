import React, { useEffect, useMemo, useRef, useState } from "react"
import {
  AppWindow,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  ChevronDown,
  Code2,
  Columns2,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  FoldVertical,
  Image,
  MessageSquarePlus,
  Pencil,
  Plus,
  Rows2,
  Search,
  Table2,
  Trash2,
  UnfoldVertical,
  Workflow,
  X,
} from "lucide-react"
import type {
  AssetResult,
  DiffLine,
  DiffTarget,
  FileViewData,
  HoverResult,
  ImageDiffResult,
  PreviewKind,
  ReviewComment,
  SplitRow,
  ViewMode,
} from "../../shared/types.js"
import { detectPreviewKind } from "../../shared/preview.js"
import { CsvPreview } from "./CsvPreview.js"
import { FileIcon } from "./FileIcon.js"
import { HoverTooltip } from "./HoverTooltip.js"
import { ImageViewer } from "./ImageViewer.js"
import { MarkdownPreview } from "./MarkdownPreview.js"
import { MermaidDiagram } from "./MermaidDiagram.js"
import { TokenLine, type SearchHighlightRange } from "./TokenLine.js"

const TS_LANGS = new Set(["typescript", "tsx", "javascript", "jsx"])

interface InFileMatch {
  key: string
  side: "file" | "old" | "new"
  lineNumber: number
  start: number
  end: number
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function getSingleLineSelection(): string {
  const raw = window.getSelection()?.toString() ?? ""
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes("\n") || trimmed.length > 200) return ""
  return trimmed
}

function findIdentTarget(target: EventTarget | null): HTMLElement | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return el?.closest('[data-ident="1"]') as HTMLElement | null
}

interface DiffViewerProps {
  file: FileViewData | null
  loading: boolean
  theme: "light" | "dark"
  diffTarget: DiffTarget
  baseRef: string
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  comments: ReviewComment[]
  supportsOpenWith: boolean
  fileManagerLabel: string
  onOpenExternal: (action: "open-file" | "reveal-location" | "open-with") => void
  onCopyPath: (relPath: string) => Promise<boolean> | void
  onOpenLink?: (url: string) => void
  onNavigateFile?: (relPath: string) => void
  onResolveAsset: (src: string, sourceFilePath?: string) => Promise<AssetResult>
  onLoadImageDiff: (filePath: string) => Promise<ImageDiffResult>
  onCopyText?: (text: string, label: string) => Promise<boolean>
  onOpenNativeFile?: () => void
  canGoBack: boolean
  canGoForward: boolean
  onGoBack: () => void
  onGoForward: () => void
  onHoverSymbol: (line: number, col: number) => Promise<HoverResult>
  onCtrlClickSymbol: (line: number, col: number) => Promise<void>
  onFindReferencesSymbol: (line: number, col: number) => Promise<void>
  onAddComment: (payload: {
    side: "new" | "old" | "file"
    startLine: number
    endLine: number
    codeSnippet: string
    body: string
  }) => Promise<void>
  onUpdateComment: (id: string, body: string) => Promise<void>
  onDeleteComment: (id: string) => Promise<void>
  jumpToCommentId: string | null
  onClearJump: () => void
  jumpToLine: number | null
  onClearJumpLine: () => void
}

interface LineSelection {
  side: "new" | "old" | "file"
  anchorLine: number
  focusLine: number
}

type DisplaySegment =
  | { kind: "row"; rowIndex: number; row: SplitRow }
  | { kind: "fold"; id: string; startIdx: number; endIdx: number; count: number }

const CONTEXT_RADIUS = 3

function buildFoldedSegments(rows: SplitRow[], showFullContext: boolean, expandedFolds: Set<string>): DisplaySegment[] {
  if (showFullContext || rows.length === 0) {
    return rows.map((row, rowIndex) => ({ kind: "row", rowIndex, row }))
  }

  const changedIndices: number[] = []
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.kind !== "context") {
      changedIndices.push(i)
    }
  }

  // Unchanged file: show full content directly instead of collapsing everything.
  if (changedIndices.length === 0) {
    return rows.map((row, rowIndex) => ({ kind: "row", rowIndex, row }))
  }

  const keep = new Uint8Array(rows.length)
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - CONTEXT_RADIUS)
    const end = Math.min(rows.length - 1, idx + CONTEXT_RADIUS)
    for (let j = start; j <= end; j++) {
      keep[j] = 1
    }
  }

  const segments: DisplaySegment[] = []
  let i = 0
  while (i < rows.length) {
    if (keep[i] === 1) {
      segments.push({ kind: "row", rowIndex: i, row: rows[i]! })
      i++
      continue
    }

    const start = i
    while (i < rows.length && keep[i] === 0) {
      i++
    }
    const count = i - start
    const foldId = `${start}-${i}`

    // Don't bother folding tiny 1-2 line gaps.
    if (count <= 2 || expandedFolds.has(foldId)) {
      for (let j = start; j < i; j++) {
        segments.push({ kind: "row", rowIndex: j, row: rows[j]! })
      }
    } else {
      segments.push({ kind: "fold", id: foldId, startIdx: start, endIdx: i, count })
    }
  }

  return segments
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  file,
  loading,
  theme,
  diffTarget,
  baseRef,
  viewMode,
  onViewModeChange,
  comments,
  supportsOpenWith,
  fileManagerLabel,
  onOpenExternal,
  onCopyPath,
  onOpenLink,
  onNavigateFile,
  onResolveAsset,
  onLoadImageDiff,
  onCopyText,
  onOpenNativeFile,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onHoverSymbol,
  onCtrlClickSymbol,
  onFindReferencesSymbol,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
  jumpToCommentId,
  onClearJump,
  jumpToLine,
  onClearJumpLine,
}) => {
  const [showFullContext, setShowFullContext] = useState(false)
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(() => new Set())
  const [openMenuVisible, setOpenMenuVisible] = useState(false)
  const openMenuRef = useRef<HTMLDivElement | null>(null)
  const [selection, setSelection] = useState<LineSelection | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const [draftBody, setDraftBody] = useState("")
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingBody, setEditingBody] = useState("")
  const [flashedLine, setFlashedLine] = useState<number | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState("")
  const [findCase, setFindCase] = useState(false)
  const [findRegex, setFindRegex] = useState(false)
  const [findIdx, setFindIdx] = useState(0)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [hoverState, setHoverState] = useState<{
    hover: HoverResult
    rect: { top: number; bottom: number; left: number }
    line: number
    col: number
  } | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const hoverTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const hoveredKeyRef = useRef<string | null>(null)
  const overTooltipRef = useRef(false)

  const clearHoverTimers = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }

  // Reset per-file transient selection, hovers, and folds when switching files.
  useEffect(() => {
    clearHoverTimers()
    hoveredKeyRef.current = null
    setHoverState(null)
    setSelection(null)
    setComposerOpen(false)
    setDraftBody("")
    setExpandedFolds(new Set())
    setOpenMenuVisible(false)
  }, [file?.filePath])

  useEffect(() => () => clearHoverTimers(), [])

  const previewKind: PreviewKind | null = file
    ? (file.previewKind ?? detectPreviewKind(file.filePath, file.language))
    : null
  const isRasterImage = previewKind === "image"
  const hasTextPreview = Boolean(previewKind && !isRasterImage)
  const effectiveMode: ViewMode = isRasterImage
    ? "preview"
    : viewMode === "preview" && hasTextPreview
      ? "preview"
      : !file?.hasDiff
        ? "file"
        : viewMode === "preview"
          ? file.status === "A" || file.status === "?"
            ? "unified"
            : "split"
          : viewMode

  // Capture Ctrl+F / Cmd+F for in-file find (pre-filling any single-line text selection).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (!file || effectiveMode === "preview") return
        e.preventDefault()
        e.stopPropagation()
        const sel = getSingleLineSelection()
        if (sel) {
          setFindQuery(findRegex ? escapeRegExp(sel) : sel)
          setFindIdx(0)
        }
        setFindOpen(true)
        window.setTimeout(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        }, 10)
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [effectiveMode, file, findRegex])

  // Scroll to and highlight target line when jumping via Ctrl+Click or Peek modal.
  useEffect(() => {
    if (!jumpToLine || !file || loading) return
    const el = document.querySelector(`[data-nav-line="${jumpToLine}"]`)
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" })
      setFlashedLine(jumpToLine)
      onClearJumpLine()
      const t = window.setTimeout(() => {
        setFlashedLine(curr => (curr === jumpToLine ? null : curr))
      }, 1500)
      return () => window.clearTimeout(t)
    } else if (!showFullContext) {
      setShowFullContext(true)
    }
  }, [file, jumpToLine, loading, onClearJumpLine, showFullContext])

  // Close the Open dropdown when clicking outside.
  useEffect(() => {
    if (!openMenuVisible) return
    const onDocClick = (e: MouseEvent) => {
      if (openMenuRef.current && !openMenuRef.current.contains(e.target as Node)) {
        setOpenMenuVisible(false)
      }
    }
    window.addEventListener("mousedown", onDocClick)
    return () => window.removeEventListener("mousedown", onDocClick)
  }, [openMenuVisible])

  // Finish drag selection when mouse releases anywhere.
  useEffect(() => {
    if (!isDragging) return
    const onMouseUp = () => {
      setIsDragging(false)
      setComposerOpen(true)
    }
    window.addEventListener("mouseup", onMouseUp)
    return () => window.removeEventListener("mouseup", onMouseUp)
  }, [isDragging])

  useEffect(() => {
    if (composerOpen) {
      composerRef.current?.focus()
    }
  }, [composerOpen, selection])

  // Scroll to a jumped comment card when clicked from the review drawer.
  useEffect(() => {
    if (!jumpToCommentId || !file) return
    const el = document.querySelector(`[data-comment-id="${jumpToCommentId}"]`)
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" })
      onClearJump()
    } else if (!showFullContext) {
      // Unfold full context so comments on context lines are visible.
      setShowFullContext(true)
    }
  }, [jumpToCommentId, file, showFullContext, onClearJump])

  const segments = useMemo(
    () => (file ? buildFoldedSegments(file.splitRows, showFullContext, expandedFolds) : []),
    [file, showFullContext, expandedFolds]
  )

  // Lookup map of lines by side for extracting code snippets when saving a comment.
  const lineTextMap = useMemo(() => {
    const map = {
      new: new Map<number, string>(),
      old: new Map<number, string>(),
      file: new Map<number, string>(),
    }
    if (!file) return map
    for (const row of file.splitRows) {
      if (row.kind === "context" || row.kind === "modify") {
        map.old.set(row.oldLine.lineNumber, row.oldLine.text)
        map.new.set(row.newLine.lineNumber, row.newLine.text)
      } else if (row.kind === "delete") {
        map.old.set(row.oldLine.lineNumber, row.oldLine.text)
      } else if (row.kind === "add") {
        map.new.set(row.newLine.lineNumber, row.newLine.text)
      }
    }
    for (const line of file.currentLines) {
      map.file.set(line.lineNumber, line.text)
    }
    return map
  }, [file])

  const selectionRange = useMemo(() => {
    if (!selection) return null
    return {
      side: selection.side,
      startLine: Math.min(selection.anchorLine, selection.focusLine),
      endLine: Math.max(selection.anchorLine, selection.focusLine),
    }
  }, [selection])

  const isLineSelected = (side: "new" | "old" | "file", lineNum: number): boolean => {
    if (!selectionRange || selectionRange.side !== side) return false
    return lineNum >= selectionRange.startLine && lineNum <= selectionRange.endLine
  }

  const handleLineMouseDown = (e: React.MouseEvent, side: "new" | "old" | "file", lineNum: number) => {
    e.preventDefault()
    if (e.shiftKey && selection && selection.side === side) {
      setSelection({ side, anchorLine: selection.anchorLine, focusLine: lineNum })
      setComposerOpen(true)
      return
    }
    setSelection({ side, anchorLine: lineNum, focusLine: lineNum })
    setComposerOpen(false)
    setIsDragging(true)
  }

  const handleLineMouseEnter = (side: "new" | "old" | "file", lineNum: number) => {
    if (!isDragging || !selection || selection.side !== side) return
    setSelection({ ...selection, focusLine: lineNum })
  }

  const extractSnippet = (side: "new" | "old" | "file", startLine: number, endLine: number) => {
    const bank = lineTextMap[side]
    const lines: string[] = []
    for (let ln = startLine; ln <= endLine; ln++) {
      const text = bank.get(ln)
      if (text !== undefined) lines.push(text)
    }
    return lines.join("\n")
  }

  const handleInsertSuggestion = () => {
    if (!selectionRange) return
    const snippet = extractSnippet(selectionRange.side, selectionRange.startLine, selectionRange.endLine)
    const block = `\`\`\`suggestion\n${snippet}\n\`\`\`\n`
    setDraftBody(prev => (prev ? `${prev}\n${block}` : block))
    composerRef.current?.focus()
  }

  const handleSubmitComment = async () => {
    if (!selectionRange || !draftBody.trim() || saving) return
    setSaving(true)
    try {
      const snippet = extractSnippet(selectionRange.side, selectionRange.startLine, selectionRange.endLine)
      await onAddComment({
        side: selectionRange.side,
        startLine: selectionRange.startLine,
        endLine: selectionRange.endLine,
        codeSnippet: snippet,
        body: draftBody.trim(),
      })
      setDraftBody("")
      setSelection(null)
      setComposerOpen(false)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveEdit = async (id: string) => {
    if (!editingBody.trim()) return
    await onUpdateComment(id, editingBody.trim())
    setEditingId(null)
    setEditingBody("")
  }

  const commentsForAnchor = (side: "new" | "old" | "file", lineNum: number): ReviewComment[] =>
    comments.filter(c => {
      if (c.endLine !== lineNum) return false
      if (viewMode === "file") return c.side === "file" || c.side === "new"
      if (side === "new") return c.side === "new" || c.side === "file"
      return c.side === side
    })

  const renderCommentCard = (comment: ReviewComment) => {
    const rangeLabel =
      comment.startLine === comment.endLine ? `L${comment.startLine}` : `L${comment.startLine}–L${comment.endLine}`
    const isEditing = editingId === comment.id

    return (
      <div key={comment.id} data-comment-id={comment.id} className="inline-comment-card">
        <div className="inline-comment-header">
          <span className="comment-range-pill">
            {rangeLabel}
            {comment.side === "old" ? " (old)" : ""}
          </span>
          <div className="inline-comment-actions">
            {!isEditing && (
              <button
                type="button"
                className="icon-btn-tiny"
                title="Edit comment"
                onClick={() => {
                  setEditingId(comment.id)
                  setEditingBody(comment.body)
                }}
              >
                <Pencil size={12} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn-tiny danger"
              title="Delete comment"
              onClick={() => onDeleteComment(comment.id)}
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>
        {isEditing ? (
          <div className="comment-edit-box">
            <textarea
              value={editingBody}
              onChange={e => setEditingBody(e.target.value)}
              rows={3}
              onKeyDown={e => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault()
                  void handleSaveEdit(comment.id)
                } else if (e.key === "Escape") {
                  setEditingId(null)
                }
              }}
            />
            <div className="composer-footer">
              <span className="hint-text">Ctrl/⌘+Enter to save</span>
              <div className="composer-btns">
                <button type="button" className="btn-ghost" onClick={() => setEditingId(null)}>
                  Cancel
                </button>
                <button type="button" className="btn-primary" onClick={() => void handleSaveEdit(comment.id)}>
                  Save
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="inline-comment-body">{comment.body}</div>
        )}
      </div>
    )
  }

  const renderComposer = () => {
    if (!composerOpen || !selectionRange) return null
    const rangeLabel =
      selectionRange.startLine === selectionRange.endLine
        ? `Line ${selectionRange.startLine}`
        : `Lines ${selectionRange.startLine}–${selectionRange.endLine}`

    return (
      <div className="inline-composer">
        <div className="inline-composer-header">
          <span className="composer-title">
            <MessageSquarePlus size={13} />
            Comment on <strong>{rangeLabel}</strong>
            {selectionRange.side === "old" ? " (removed)" : ""}
          </span>
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={handleInsertSuggestion}
            title="Insert selected code as a suggestion block"
          >
            <Code2 size={12} />
            Suggest edit
          </button>
        </div>
        <textarea
          ref={composerRef}
          value={draftBody}
          onChange={e => setDraftBody(e.target.value)}
          placeholder="Write review feedback for this line or block..."
          rows={3}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault()
              void handleSubmitComment()
            } else if (e.key === "Escape") {
              setComposerOpen(false)
              setSelection(null)
            }
          }}
        />
        <div className="composer-footer">
          <span className="hint-text">Shift-click or drag line numbers for multi-line</span>
          <div className="composer-btns">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setComposerOpen(false)
                setSelection(null)
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!draftBody.trim() || saving}
              onClick={() => void handleSubmitComment()}
            >
              {saving ? "Adding..." : "Add Comment"}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isTsInteractive = Boolean(file && TS_LANGS.has(file.language))

  const handleCodeMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTsInteractive || isDragging) return
    const ident = findIdentTarget(e.target)
    if (!ident) {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = null
      }
      hoveredKeyRef.current = null
      if (hoverState && !overTooltipRef.current && hideTimerRef.current === null) {
        hideTimerRef.current = window.setTimeout(() => {
          hideTimerRef.current = null
          if (!overTooltipRef.current) setHoverState(null)
        }, 240)
      }
      return
    }

    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }

    const line = Number(ident.dataset.line)
    const col = Number(ident.dataset.col)
    if (!Number.isFinite(line) || !Number.isFinite(col)) return
    const key = `${line}:${col}`
    if (hoveredKeyRef.current === key) return

    hoveredKeyRef.current = key
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
    }

    const rect = ident.getBoundingClientRect()
    const anchor = { top: rect.top, bottom: rect.bottom, left: rect.left }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      void onHoverSymbol(line, col).then(res => {
        if (hoveredKeyRef.current !== key) return
        if (res.found) {
          setHoverState({ hover: res, rect: anchor, line, col })
        } else {
          setHoverState(null)
        }
      })
    }, 260)
  }

  const handleCodeMouseLeave = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    hoveredKeyRef.current = null
    if (hoverState && hideTimerRef.current === null) {
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null
        if (!overTooltipRef.current) setHoverState(null)
      }, 200)
    }
  }

  const handleCodeClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTsInteractive) return
    if (!e.ctrlKey && !e.metaKey && !e.altKey) return
    const ident = findIdentTarget(e.target)
    if (!ident) return
    const line = Number(ident.dataset.line)
    const col = Number(ident.dataset.col)
    if (!Number.isFinite(line) || !Number.isFinite(col)) return

    e.preventDefault()
    clearHoverTimers()
    setHoverState(null)
    if (e.altKey) {
      void onFindReferencesSymbol(line, col)
    } else {
      void onCtrlClickSymbol(line, col)
    }
  }

  const rawTextContent = useMemo(
    () =>
      file &&
      effectiveMode === "preview" &&
      (previewKind === "markdown" || previewKind === "csv" || previewKind === "mermaid")
        ? file.currentLines.map(l => l.text).join("\n")
        : "",
    [effectiveMode, file, previewKind]
  )

  // Compute in-file find matches across the active view mode.
  const { inFileMatches, findError, findRangesByLine } = useMemo(() => {
    const emptyMap = new Map<string, SearchHighlightRange[]>()
    if (!findOpen || !findQuery || !file || effectiveMode === "preview") {
      return {
        inFileMatches: [] as InFileMatch[],
        findError: null as string | null,
        findRangesByLine: emptyMap,
      }
    }

    let pattern: RegExp
    try {
      const source = findRegex ? findQuery : escapeRegExp(findQuery)
      pattern = new RegExp(source, findCase ? "g" : "gi")
    } catch (err) {
      return {
        inFileMatches: [] as InFileMatch[],
        findError: err instanceof Error ? err.message : "Invalid regex",
        findRangesByLine: emptyMap,
      }
    }

    const matches: InFileMatch[] = []
    const scanLine = (side: "file" | "old" | "new", line: DiffLine) => {
      pattern.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pattern.exec(line.text)) !== null) {
        if (m[0].length === 0) break
        matches.push({
          key: `${side}:${line.lineNumber}`,
          side,
          lineNumber: line.lineNumber,
          start: m.index,
          end: m.index + m[0].length,
        })
        if (matches.length >= 2000) return
      }
    }

    if (effectiveMode === "file") {
      for (const line of file.currentLines) {
        scanLine("file", line)
        if (matches.length >= 2000) break
      }
    } else {
      for (const row of file.splitRows) {
        if (row.kind === "context") {
          scanLine("new", row.newLine)
        } else if (row.kind === "delete") {
          scanLine("old", row.oldLine)
        } else if (row.kind === "add") {
          scanLine("new", row.newLine)
        } else if (row.kind === "modify") {
          scanLine("old", row.oldLine)
          scanLine("new", row.newLine)
        }
        if (matches.length >= 2000) break
      }
    }

    const clampedActive = matches.length > 0 ? ((findIdx % matches.length) + matches.length) % matches.length : -1
    const byLine = new Map<string, SearchHighlightRange[]>()
    matches.forEach((hit, idx) => {
      const arr = byLine.get(hit.key) ?? []
      arr.push({ start: hit.start, end: hit.end, active: idx === clampedActive })
      byLine.set(hit.key, arr)
    })

    return { inFileMatches: matches, findError: null as string | null, findRangesByLine: byLine }
  }, [effectiveMode, file, findCase, findIdx, findOpen, findQuery, findRegex])

  const activeInFileMatch =
    inFileMatches.length > 0
      ? inFileMatches[((findIdx % inFileMatches.length) + inFileMatches.length) % inFileMatches.length]
      : null

  // Scroll the active Ctrl+F match into view (unfolding collapsed context if needed).
  useEffect(() => {
    if (!findOpen || !activeInFileMatch) return
    const el = document.querySelector(`[data-find-key="${activeInFileMatch.key}"]`)
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" })
    } else if (!showFullContext && effectiveMode !== "file") {
      setShowFullContext(true)
    }
  }, [activeInFileMatch, effectiveMode, findOpen, showFullContext])

  const stepFindMatch = (delta: number) => {
    if (inFileMatches.length === 0) return
    setFindIdx(prev => (prev + delta + inFileMatches.length) % inFileMatches.length)
  }

  const renderUnifiedLine = (
    key: string,
    side: "old" | "new",
    oldNum: number | null,
    newNum: number | null,
    sign: "+" | "-" | " ",
    line: DiffLine,
    toneClass: string,
    highlightKind?: "add" | "del"
  ) => {
    const lineNum = side === "old" ? oldNum! : newNum!
    const selected = isLineSelected(side, lineNum)
    const flashed = side === "new" && flashedLine === lineNum
    const anchored = commentsForAnchor(side, lineNum)
    const showComposerHere = composerOpen && selectionRange?.side === side && selectionRange.endLine === lineNum

    return (
      <React.Fragment key={key}>
        <div
          data-nav-line={side === "new" ? lineNum : undefined}
          data-find-key={`${side}:${lineNum}`}
          className={`code-row unified-row ${toneClass} ${selected ? "line-selected" : ""} ${flashed ? "line-flash" : ""}`}
        >
          <div
            className="gutter-num clickable"
            onMouseDown={e => handleLineMouseDown(e, side, lineNum)}
            onMouseEnter={() => handleLineMouseEnter(side, lineNum)}
          >
            <span className="gutter-plus">
              <Plus size={11} />
            </span>
            <span>{oldNum ?? ""}</span>
          </div>
          <div
            className="gutter-num clickable"
            onMouseDown={e => handleLineMouseDown(e, side, lineNum)}
            onMouseEnter={() => handleLineMouseEnter(side, lineNum)}
          >
            <span>{newNum ?? ""}</span>
          </div>
          <div className="gutter-sign">{sign === " " ? "" : sign}</div>
          <div className="code-cell">
            <TokenLine
              tokens={line.tokens}
              highlights={line.highlights}
              highlightKind={highlightKind}
              interactiveLine={isTsInteractive && side === "new" ? lineNum : undefined}
              searchMatches={findRangesByLine.get(`${side}:${lineNum}`)}
            />
          </div>
        </div>
        {anchored.length > 0 && <div className="comment-slot">{anchored.map(renderCommentCard)}</div>}
        {showComposerHere && <div className="comment-slot">{renderComposer()}</div>}
      </React.Fragment>
    )
  }

  if (loading) {
    return (
      <main className="viewer viewer-empty">
        <div className="empty-state">Highlighting diff with Shiki...</div>
      </main>
    )
  }

  if (!file) {
    return (
      <main className="viewer viewer-empty">
        <div className="empty-state">
          <p className="empty-title">Select a file from the tree</p>
          <p className="empty-sub">
            Click or drag across line numbers to comment on a single line or multi-line block.
          </p>
        </div>
      </main>
    )
  }

  const usesPinnedPreviewPane =
    isRasterImage ||
    (effectiveMode === "preview" && (previewKind === "csv" || previewKind === "mermaid" || previewKind === "svg"))

  return (
    <main className="viewer">
      <header className="file-header">
        <div className="file-header-left">
          {(canGoBack || canGoForward) && (
            <div className="nav-history-btns">
              <button
                type="button"
                className="icon-btn-tiny"
                disabled={!canGoBack}
                onClick={onGoBack}
                title="Back (Mouse Back / Ctrl+[ / Alt+Left)"
              >
                <ArrowLeft size={13} />
              </button>
              <button
                type="button"
                className="icon-btn-tiny"
                disabled={!canGoForward}
                onClick={onGoForward}
                title="Forward (Mouse Forward / Ctrl+] / Alt+Right)"
              >
                <ArrowRight size={13} />
              </button>
            </div>
          )}
          <FileIcon name={file.filePath.split("/").pop() ?? file.filePath} size={15} />
          <span className="file-path-label" title={file.filePath}>
            {file.oldPath ? `${file.oldPath} → ${file.filePath}` : file.filePath}
          </span>
          {file.hasDiff && (
            <span className="file-diff-stats">
              <span className="stat-add">+{file.additions}</span>
              <span className="stat-del">-{file.deletions}</span>
            </span>
          )}
        </div>

        <div className="file-header-controls">
          {!isRasterImage && (
            <div className="mode-switch" role="group" aria-label="View mode">
              <button
                type="button"
                className={`mode-btn ${effectiveMode === "split" ? "active" : ""}`}
                disabled={!file.hasDiff}
                title={file.hasDiff ? "Side-by-side diff" : "No diff for this file"}
                onClick={() => onViewModeChange("split")}
              >
                <Columns2 size={13} />
                <span>Split</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveMode === "unified" ? "active" : ""}`}
                disabled={!file.hasDiff}
                title={file.hasDiff ? "Unified diff" : "No diff for this file"}
                onClick={() => onViewModeChange("unified")}
              >
                <Rows2 size={13} />
                <span>Unified</span>
              </button>
              <button
                type="button"
                className={`mode-btn ${effectiveMode === "file" ? "active" : ""}`}
                title="Current file only"
                onClick={() => onViewModeChange("file")}
              >
                <FileText size={13} />
                <span>File</span>
              </button>
              {hasTextPreview && (
                <button
                  type="button"
                  className={`mode-btn ${effectiveMode === "preview" ? "active" : ""}`}
                  title={
                    previewKind === "csv"
                      ? "Interactive table preview"
                      : previewKind === "mermaid"
                        ? "Rendered Mermaid diagram"
                        : previewKind === "svg"
                          ? "Rendered SVG preview"
                          : "Rendered Markdown preview"
                  }
                  onClick={() => onViewModeChange("preview")}
                >
                  {previewKind === "csv" ? (
                    <Table2 size={13} />
                  ) : previewKind === "mermaid" ? (
                    <Workflow size={13} />
                  ) : previewKind === "svg" ? (
                    <Image size={13} />
                  ) : (
                    <BookOpen size={13} />
                  )}
                  <span>Preview</span>
                </button>
              )}
            </div>
          )}

          {effectiveMode !== "file" && effectiveMode !== "preview" && file.hasDiff && (
            <button
              type="button"
              className={`btn-chip ${showFullContext ? "active" : ""}`}
              onClick={() => setShowFullContext(v => !v)}
              title={showFullContext ? "Fold unchanged context lines" : "Show entire file context"}
            >
              {showFullContext ? <FoldVertical size={13} /> : <UnfoldVertical size={13} />}
              <span className="btn-chip-label">{showFullContext ? "Full" : "Hunks"}</span>
            </button>
          )}

          {effectiveMode !== "preview" && (
            <button
              type="button"
              className={`icon-btn ${findOpen ? "toolbar-active" : ""}`}
              onClick={() => {
                setFindOpen(v => !v)
                window.setTimeout(() => {
                  findInputRef.current?.focus()
                  findInputRef.current?.select()
                }, 10)
              }}
              title="Find in file (Ctrl+F)"
            >
              <Search size={13} />
            </button>
          )}

          <div className="open-menu-wrap" ref={openMenuRef}>
            <button
              type="button"
              className="btn-chip"
              onClick={() => setOpenMenuVisible(v => !v)}
              title="Open file or folder externally"
            >
              <ExternalLink size={12} />
              <span className="btn-chip-label">Open</span>
              <ChevronDown size={11} />
            </button>

            {openMenuVisible && (
              <div className="dropdown-menu">
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenuVisible(false)
                    onOpenExternal("open-file")
                  }}
                >
                  <ExternalLink size={13} />
                  <span>Open file (default app)</span>
                </button>
                {supportsOpenWith && (
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenuVisible(false)
                      onOpenExternal("open-with")
                    }}
                  >
                    <AppWindow size={13} />
                    <span>Open with... (OS dialog)</span>
                  </button>
                )}
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenuVisible(false)
                    onOpenExternal("reveal-location")
                  }}
                >
                  <FolderOpen size={13} />
                  <span>Open location in {fileManagerLabel}</span>
                </button>
                {onOpenNativeFile && (
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenuVisible(false)
                      onOpenNativeFile()
                    }}
                  >
                    <FileText size={13} />
                    <span>Open in Antigravity tab</span>
                  </button>
                )}
                <div className="dropdown-divider" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenuVisible(false)
                    void onCopyPath(file.filePath)
                  }}
                >
                  <Copy size={13} />
                  <span>Copy relative path</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {findOpen && effectiveMode !== "preview" && (
        <div className="find-bar">
          <Search size={13} className="search-icon" />
          <input
            ref={findInputRef}
            type="text"
            className="find-input"
            value={findQuery}
            onChange={e => {
              setFindQuery(e.target.value)
              setFindIdx(0)
            }}
            onKeyDown={e => {
              if (e.key === "Escape") {
                e.preventDefault()
                setFindOpen(false)
              } else if (e.key === "Enter") {
                e.preventDefault()
                stepFindMatch(e.shiftKey ? -1 : 1)
              }
            }}
            placeholder="Find in file..."
            aria-label="Find in file"
          />
          <button
            type="button"
            className={`search-toggle-btn ${findCase ? "active" : ""}`}
            title="Match Case"
            onClick={() => {
              setFindCase(v => !v)
              setFindIdx(0)
            }}
          >
            Aa
          </button>
          <button
            type="button"
            className={`search-toggle-btn ${findRegex ? "active" : ""}`}
            title="Use Regular Expression"
            onClick={() => {
              setFindRegex(v => !v)
              setFindIdx(0)
            }}
          >
            .*
          </button>
          <span className={`find-count ${findError ? "find-error" : ""}`} title={findError ?? undefined}>
            {findError
              ? "Invalid regex"
              : !findQuery
                ? ""
                : inFileMatches.length === 0
                  ? "0 / 0"
                  : `${(((findIdx % inFileMatches.length) + inFileMatches.length) % inFileMatches.length) + 1} / ${inFileMatches.length}`}
          </span>
          <button
            type="button"
            className="icon-btn-tiny"
            disabled={inFileMatches.length === 0}
            onClick={() => stepFindMatch(-1)}
            title="Previous match (Shift+Enter)"
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            className="icon-btn-tiny"
            disabled={inFileMatches.length === 0}
            onClick={() => stepFindMatch(1)}
            title="Next match (Enter)"
          >
            <ArrowDown size={12} />
          </button>
          <button type="button" className="icon-btn-tiny" onClick={() => setFindOpen(false)} title="Close (Esc)">
            <X size={12} />
          </button>
        </div>
      )}

      <div
        className={`code-scroll ${usesPinnedPreviewPane ? "code-scroll-pane" : ""}`}
        onMouseMove={handleCodeMouseMove}
        onMouseLeave={handleCodeMouseLeave}
        onClick={handleCodeClick}
        onScroll={() => {
          if (hoverState) setHoverState(null)
        }}
      >
        {isRasterImage ? (
          <ImageViewer
            file={file}
            diffTarget={diffTarget}
            baseRef={baseRef}
            onLoadAsset={src => onResolveAsset(src)}
            onLoadImageDiff={onLoadImageDiff}
          />
        ) : file.binary || file.tooLarge ? (
          <div className="empty-state">
            <p className="empty-title">{file.message}</p>
          </div>
        ) : effectiveMode === "preview" ? (
          previewKind === "markdown" ? (
            <MarkdownPreview
              content={rawTextContent}
              filePath={file.filePath}
              theme={theme}
              onResolveAsset={onResolveAsset}
              onOpenLink={onOpenLink}
              onNavigateFile={onNavigateFile}
              onCopyText={onCopyText}
            />
          ) : previewKind === "csv" ? (
            <CsvPreview content={rawTextContent} filePath={file.filePath} onCopyText={onCopyText} />
          ) : previewKind === "mermaid" ? (
            <MermaidDiagram code={rawTextContent} theme={theme} standalone onCopyText={onCopyText} />
          ) : (
            <ImageViewer
              file={file}
              diffTarget={diffTarget}
              baseRef={baseRef}
              onLoadAsset={src => onResolveAsset(src)}
              onLoadImageDiff={onLoadImageDiff}
            />
          )
        ) : effectiveMode === "file" ? (
          <div className="code-table file-only-table">
            {file.currentLines.length === 0 ? (
              <div className="empty-state">File was deleted or is empty.</div>
            ) : (
              file.currentLines.map(line => {
                const selected = isLineSelected("file", line.lineNumber)
                const flashed = flashedLine === line.lineNumber
                const anchored = commentsForAnchor("file", line.lineNumber)
                const showComposerHere =
                  composerOpen && selectionRange?.side === "file" && selectionRange.endLine === line.lineNumber

                return (
                  <React.Fragment key={line.lineNumber}>
                    <div
                      data-nav-line={line.lineNumber}
                      data-find-key={`file:${line.lineNumber}`}
                      className={`code-row ${selected ? "line-selected" : ""} ${flashed ? "line-flash" : ""}`}
                    >
                      <div
                        className="gutter-num clickable"
                        onMouseDown={e => handleLineMouseDown(e, "file", line.lineNumber)}
                        onMouseEnter={() => handleLineMouseEnter("file", line.lineNumber)}
                        title="Click or drag to comment"
                      >
                        <span className="gutter-plus">
                          <Plus size={11} />
                        </span>
                        <span>{line.lineNumber}</span>
                      </div>
                      <div className="code-cell">
                        <TokenLine
                          tokens={line.tokens}
                          interactiveLine={isTsInteractive ? line.lineNumber : undefined}
                          searchMatches={findRangesByLine.get(`file:${line.lineNumber}`)}
                        />
                      </div>
                    </div>
                    {anchored.length > 0 && <div className="comment-slot">{anchored.map(renderCommentCard)}</div>}
                    {showComposerHere && <div className="comment-slot">{renderComposer()}</div>}
                  </React.Fragment>
                )
              })
            )}
          </div>
        ) : effectiveMode === "split" ? (
          <div className="code-table split-table">
            {segments.map(seg => {
              if (seg.kind === "fold") {
                return (
                  <button
                    key={seg.id}
                    type="button"
                    className="fold-bar"
                    onClick={() => setExpandedFolds(prev => new Set([...prev, seg.id]))}
                  >
                    <UnfoldVertical size={12} />
                    <span>Expand {seg.count} unchanged lines</span>
                  </button>
                )
              }

              const { row, rowIndex } = seg
              const oldLine: DiffLine | undefined =
                row.kind === "context" || row.kind === "delete" || row.kind === "modify" ? row.oldLine : undefined
              const newLine: DiffLine | undefined =
                row.kind === "context" || row.kind === "add" || row.kind === "modify" ? row.newLine : undefined

              const oldSelected = oldLine ? isLineSelected("old", oldLine.lineNumber) : false
              const newSelected = newLine ? isLineSelected("new", newLine.lineNumber) : false

              const oldComments = oldLine ? commentsForAnchor("old", oldLine.lineNumber) : []
              const newComments = newLine ? commentsForAnchor("new", newLine.lineNumber) : []
              const rowComments = [...oldComments, ...newComments]

              const showComposerHere =
                composerOpen &&
                selectionRange &&
                ((selectionRange.side === "old" && oldLine?.lineNumber === selectionRange.endLine) ||
                  (selectionRange.side === "new" && newLine?.lineNumber === selectionRange.endLine))

              const leftTone =
                row.kind === "delete" || row.kind === "modify" ? "diff-del" : row.kind === "add" ? "diff-filler" : ""
              const rightTone =
                row.kind === "add" || row.kind === "modify" ? "diff-add" : row.kind === "delete" ? "diff-filler" : ""

              const rightFlashed = Boolean(newLine && flashedLine === newLine.lineNumber)

              return (
                <React.Fragment key={rowIndex}>
                  <div className="split-row" data-nav-line={newLine?.lineNumber}>
                    <div
                      data-find-key={oldLine && row.kind !== "context" ? `old:${oldLine.lineNumber}` : undefined}
                      className={`split-half split-left ${leftTone} ${oldSelected ? "line-selected" : ""}`}
                    >
                      <div
                        className={`gutter-num ${oldLine ? "clickable" : ""}`}
                        onMouseDown={oldLine ? e => handleLineMouseDown(e, "old", oldLine.lineNumber) : undefined}
                        onMouseEnter={oldLine ? () => handleLineMouseEnter("old", oldLine.lineNumber) : undefined}
                      >
                        {oldLine && (
                          <>
                            <span className="gutter-plus">
                              <Plus size={11} />
                            </span>
                            <span>{oldLine.lineNumber}</span>
                          </>
                        )}
                      </div>
                      <div className="gutter-sign">{row.kind === "delete" || row.kind === "modify" ? "-" : ""}</div>
                      <div className="code-cell">
                        {oldLine && (
                          <TokenLine
                            tokens={oldLine.tokens}
                            highlights={oldLine.highlights}
                            highlightKind="del"
                            searchMatches={
                              row.kind === "context"
                                ? findRangesByLine.get(`new:${newLine?.lineNumber}`)
                                : findRangesByLine.get(`old:${oldLine.lineNumber}`)
                            }
                          />
                        )}
                      </div>
                    </div>

                    <div
                      data-find-key={newLine ? `new:${newLine.lineNumber}` : undefined}
                      className={`split-half split-right ${rightTone} ${newSelected ? "line-selected" : ""} ${rightFlashed ? "line-flash" : ""}`}
                    >
                      <div
                        className={`gutter-num ${newLine ? "clickable" : ""}`}
                        onMouseDown={newLine ? e => handleLineMouseDown(e, "new", newLine.lineNumber) : undefined}
                        onMouseEnter={newLine ? () => handleLineMouseEnter("new", newLine.lineNumber) : undefined}
                      >
                        {newLine && (
                          <>
                            <span className="gutter-plus">
                              <Plus size={11} />
                            </span>
                            <span>{newLine.lineNumber}</span>
                          </>
                        )}
                      </div>
                      <div className="gutter-sign">{row.kind === "add" || row.kind === "modify" ? "+" : ""}</div>
                      <div className="code-cell">
                        {newLine && (
                          <TokenLine
                            tokens={newLine.tokens}
                            highlights={newLine.highlights}
                            highlightKind="add"
                            interactiveLine={isTsInteractive ? newLine.lineNumber : undefined}
                            searchMatches={findRangesByLine.get(`new:${newLine.lineNumber}`)}
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  {rowComments.length > 0 && <div className="comment-slot">{rowComments.map(renderCommentCard)}</div>}
                  {showComposerHere && <div className="comment-slot">{renderComposer()}</div>}
                </React.Fragment>
              )
            })}
          </div>
        ) : (
          <div className="code-table unified-table">
            {segments.map(seg => {
              if (seg.kind === "fold") {
                return (
                  <button
                    key={seg.id}
                    type="button"
                    className="fold-bar"
                    onClick={() => setExpandedFolds(prev => new Set([...prev, seg.id]))}
                  >
                    <UnfoldVertical size={12} />
                    <span>Expand {seg.count} unchanged lines</span>
                  </button>
                )
              }

              const { row, rowIndex } = seg

              if (row.kind === "context") {
                return renderUnifiedLine(
                  `ctx-${rowIndex}`,
                  "new",
                  row.oldLine.lineNumber,
                  row.newLine.lineNumber,
                  " ",
                  row.newLine,
                  ""
                )
              }
              if (row.kind === "delete") {
                return renderUnifiedLine(
                  `del-${rowIndex}`,
                  "old",
                  row.oldLine.lineNumber,
                  null,
                  "-",
                  row.oldLine,
                  "diff-del",
                  "del"
                )
              }
              if (row.kind === "add") {
                return renderUnifiedLine(
                  `add-${rowIndex}`,
                  "new",
                  null,
                  row.newLine.lineNumber,
                  "+",
                  row.newLine,
                  "diff-add",
                  "add"
                )
              }

              return (
                <React.Fragment key={`mod-${rowIndex}`}>
                  {renderUnifiedLine(
                    `mod-old-${rowIndex}`,
                    "old",
                    row.oldLine.lineNumber,
                    null,
                    "-",
                    row.oldLine,
                    "diff-del",
                    "del"
                  )}
                  {renderUnifiedLine(
                    `mod-new-${rowIndex}`,
                    "new",
                    null,
                    row.newLine.lineNumber,
                    "+",
                    row.newLine,
                    "diff-add",
                    "add"
                  )}
                </React.Fragment>
              )
            })}
          </div>
        )}
      </div>

      {hoverState && (
        <HoverTooltip
          hover={hoverState.hover}
          anchorRect={hoverState.rect}
          onMouseEnter={() => {
            overTooltipRef.current = true
            if (hideTimerRef.current !== null) {
              window.clearTimeout(hideTimerRef.current)
              hideTimerRef.current = null
            }
          }}
          onMouseLeave={() => {
            overTooltipRef.current = false
            setHoverState(null)
          }}
          onGoToDefinition={() => {
            const { line, col } = hoverState
            setHoverState(null)
            overTooltipRef.current = false
            void onCtrlClickSymbol(line, col)
          }}
          onFindReferences={() => {
            const { line, col } = hoverState
            setHoverState(null)
            overTooltipRef.current = false
            void onFindReferencesSymbol(line, col)
          }}
        />
      )}
    </main>
  )
}
