import React, { useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  FolderTree,
  MessageSquare,
  Search,
  X,
} from "lucide-react"
import type { FileStatus, FileTreeNode, TreeMode } from "../../shared/types.js"
import { FileIcon, FolderIcon } from "./FileIcon.js"

interface FileTreeProps {
  repoRoot: string | null
  tree: FileTreeNode[]
  treeMode: TreeMode
  onTreeModeChange: (mode: TreeMode) => void
  compactFolders: boolean
  onToggleCompactFolders: () => void
  respectGitignore: boolean
  onToggleRespectGitignore: () => void
  changedCount: number
  selectedFile: string | null
  onSelectFile: (filePath: string) => void
  onRevealPath: (relPath: string) => void
  onCopyPath: (relPath: string) => Promise<boolean>
  fileManagerLabel: string
  commentCountByFile: Map<string, number>
}

const STATUS_META: Record<FileStatus, { label: string; className: string }> = {
  M: { label: "M", className: "badge-mod" },
  A: { label: "A", className: "badge-add" },
  D: { label: "D", className: "badge-del" },
  R: { label: "R", className: "badge-ren" },
  "?": { label: "U", className: "badge-untracked" },
}

function collectDirPaths(nodes: FileTreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === "dir") {
      out.push(node.path)
      collectDirPaths(node.children, out)
    }
  }
  return out
}

/** Finds the ancestor directory node paths leading to `targetPath` (handles compacted folder chains). */
function collectAncestorDirPaths(nodes: FileTreeNode[], targetPath: string, trail: string[] = []): string[] | null {
  for (const node of nodes) {
    if (node.kind === "file") {
      if (node.path === targetPath) return trail
    } else {
      const found = collectAncestorDirPaths(node.children, targetPath, [...trail, node.path])
      if (found) return found
    }
  }
  return null
}

function filterTreeNodes(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return nodes

  const result: FileTreeNode[] = []
  for (const node of nodes) {
    if (node.kind === "file") {
      if (node.path.toLowerCase().includes(q) || node.name.toLowerCase().includes(q)) {
        result.push(node)
      }
    } else {
      const matchedChildren = filterTreeNodes(node.children, query)
      if (matchedChildren.length > 0 || node.path.toLowerCase().includes(q)) {
        result.push({
          ...node,
          children: matchedChildren.length > 0 ? matchedChildren : node.children,
        })
      }
    }
  }
  return result
}

export const FileTree: React.FC<FileTreeProps> = ({
  repoRoot,
  tree,
  treeMode,
  onTreeModeChange,
  compactFolders,
  onToggleCompactFolders,
  respectGitignore,
  onToggleRespectGitignore,
  changedCount,
  selectedFile,
  onSelectFile,
  onRevealPath,
  onCopyPath,
  fileManagerLabel,
  commentCountByFile,
}) => {
  const [query, setQuery] = useState("")
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const treeScrollRef = useRef<HTMLDivElement | null>(null)
  const revealSelectedOnRenderRef = useRef(false)
  const prevTreeModeRef = useRef<TreeMode>(treeMode)
  // Changes panel starts expanded by default; Files panel starts collapsed (with selected file path revealed).
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    if (treeMode === "changed") return new Set(collectDirPaths(tree))
    if (selectedFile) {
      const ancestors = collectAncestorDirPaths(tree, selectedFile)
      if (ancestors) return new Set(ancestors)
    }
    return new Set()
  })

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const handleCopyPathClick = async (relPath: string) => {
    const ok = await onCopyPath(relPath)
    if (!ok) return
    setCopiedPath(relPath)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedPath(prev => (prev === relPath ? null : prev))
      copiedTimerRef.current = null
    }, 1500)
  }

  const selectedFileRef = useRef<string | null>(selectedFile)

  useEffect(() => {
    selectedFileRef.current = selectedFile
  }, [selectedFile])

  useEffect(() => {
    const modeChangedToAll = prevTreeModeRef.current !== "all" && treeMode === "all"
    prevTreeModeRef.current = treeMode

    if (treeMode === "changed") {
      setExpandedDirs(new Set(collectDirPaths(tree)))
      return
    }

    if (modeChangedToAll && selectedFileRef.current) {
      revealSelectedOnRenderRef.current = true
    }

    const activeFile = selectedFileRef.current
    if (activeFile) {
      const ancestors = collectAncestorDirPaths(tree, activeFile)
      if (ancestors) {
        setExpandedDirs(new Set(ancestors))
        return
      }
    }

    setExpandedDirs(new Set())
  }, [repoRoot, treeMode, tree])

  // Expand ancestor folders when a file is selected without collapsing other manually opened folders.
  useEffect(() => {
    if (!selectedFile) return
    const ancestors = collectAncestorDirPaths(tree, selectedFile)
    if (ancestors && ancestors.length > 0) {
      setExpandedDirs(prev => {
        if (ancestors.every(dir => prev.has(dir))) return prev
        const next = new Set(prev)
        for (const dir of ancestors) next.add(dir)
        return next
      })
    }
  }, [selectedFile, tree])

  // Wait until the All Files tree renders before scrolling the revealed file into view.
  useEffect(() => {
    if (!revealSelectedOnRenderRef.current || !selectedFile || treeMode !== "all") return
    const container = treeScrollRef.current
    if (!container) return
    const target = Array.from(container.querySelectorAll<HTMLElement>("[data-tree-file]")).find(
      el => el.dataset.treeFile === selectedFile
    )
    if (target) {
      revealSelectedOnRenderRef.current = false
      target.scrollIntoView({ block: "center", behavior: "smooth" })
    }
  }, [expandedDirs, selectedFile, tree, treeMode])

  const visibleTree = useMemo(() => filterTreeNodes(tree, query), [tree, query])
  const allDirPaths = useMemo(() => collectDirPaths(visibleTree), [visibleTree])

  const toggleDir = (dirPath: string) => {
    setExpandedDirs(prev => {
      const next = new Set(prev)
      if (next.has(dirPath)) {
        next.delete(dirPath)
      } else {
        next.add(dirPath)
      }
      return next
    })
  }

  const handleCollapseAll = () => {
    setExpandedDirs(new Set())
  }

  const handleExpandAll = () => {
    setExpandedDirs(new Set(allDirPaths))
  }

  const renderNode = (node: FileTreeNode, depth: number): React.ReactNode => {
    if (node.kind === "dir") {
      const isExpanded = query.trim().length > 0 ? true : expandedDirs.has(node.path)
      const isDotEntry = node.name.split("/").some(seg => seg.startsWith("."))

      return (
        <div key={`dir:${node.path}`} className="tree-group">
          <div className="tree-row-wrap">
            <button
              type="button"
              className={`tree-row tree-dir ${isDotEntry ? "dot-entry" : ""} ${node.ignored ? "ignored" : ""}`}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              onClick={() => toggleDir(node.path)}
              title={node.ignored ? `${node.path} (gitignored)` : node.path}
            >
              <span className="tree-chevron">
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </span>
              <span className="tree-icon">
                <FolderIcon name={node.name} open={isExpanded} size={14} />
              </span>
              <span className="tree-name">{node.name}</span>
              {node.changedCount > 0 && (
                <span className="tree-dir-count" title={`${node.changedCount} changed`}>
                  {node.changedCount}
                </span>
              )}
            </button>
            <div className="tree-hover-actions">
              <button
                type="button"
                className="icon-btn-tiny"
                title={copiedPath === node.path ? "Copied relative path" : "Copy relative path"}
                onClick={e => {
                  e.stopPropagation()
                  void handleCopyPathClick(node.path)
                }}
              >
                {copiedPath === node.path ? <Check size={11} /> : <Copy size={11} />}
              </button>
              <button
                type="button"
                className="icon-btn-tiny"
                title={`Open folder in ${fileManagerLabel}`}
                onClick={e => {
                  e.stopPropagation()
                  onRevealPath(node.path)
                }}
              >
                <FolderOpen size={11} />
              </button>
            </div>
          </div>
          {isExpanded && (
            <div className="tree-children">{node.children.map(child => renderNode(child, depth + 1))}</div>
          )}
        </div>
      )
    }

    const isSelected = selectedFile === node.path
    const commentCount = commentCountByFile.get(node.path) ?? 0
    const isDotEntry = node.name.startsWith(".")
    const statusMeta = node.status ? STATUS_META[node.status] : null

    return (
      <div
        key={`file:${node.path}`}
        data-tree-file={node.path}
        className={`tree-row-wrap ${isSelected ? "selected" : ""}`}
      >
        <button
          type="button"
          className={`tree-row tree-file ${isSelected ? "selected" : ""} ${isDotEntry ? "dot-entry" : ""} ${node.ignored ? "ignored" : ""}`}
          style={{ paddingLeft: `${22 + depth * 12}px` }}
          onClick={() => onSelectFile(node.path)}
          title={
            node.oldPath ? `${node.oldPath} → ${node.path}` : node.ignored ? `${node.path} (gitignored)` : node.path
          }
        >
          <span className="tree-icon">
            <FileIcon name={node.name} size={14} />
          </span>
          <span className="tree-name">{node.name}</span>
          <span className="tree-meta">
            {commentCount > 0 && (
              <span className="tree-comment-pill" title={`${commentCount} comment(s)`}>
                <MessageSquare size={10} />
                {commentCount}
              </span>
            )}
            {node.additions !== undefined && node.additions > 0 && <span className="stat-add">+{node.additions}</span>}
            {node.deletions !== undefined && node.deletions > 0 && <span className="stat-del">-{node.deletions}</span>}
            {statusMeta && <span className={`status-badge ${statusMeta.className}`}>{statusMeta.label}</span>}
          </span>
        </button>
        <div className="tree-hover-actions">
          <button
            type="button"
            className="icon-btn-tiny"
            title={copiedPath === node.path ? "Copied relative path" : "Copy relative path"}
            onClick={e => {
              e.stopPropagation()
              void handleCopyPathClick(node.path)
            }}
          >
            {copiedPath === node.path ? <Check size={11} /> : <Copy size={11} />}
          </button>
          <button
            type="button"
            className="icon-btn-tiny"
            title={`Reveal in ${fileManagerLabel}`}
            onClick={e => {
              e.stopPropagation()
              onRevealPath(node.path)
            }}
          >
            <FolderOpen size={11} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-tabs">
        <button
          type="button"
          className={`seg-btn ${treeMode === "all" ? "active" : ""}`}
          onClick={() => onTreeModeChange("all")}
        >
          All Files
        </button>
        <button
          type="button"
          className={`seg-btn ${treeMode === "changed" ? "active" : ""}`}
          onClick={() => onTreeModeChange("changed")}
        >
          Changed
          <span className="seg-count">{changedCount}</span>
        </button>
      </div>

      <div className="sidebar-search">
        <Search size={13} className="search-icon" />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Filter files..."
          aria-label="Filter files"
        />
        {query && (
          <button type="button" className="icon-btn-tiny" onClick={() => setQuery("")} aria-label="Clear filter">
            <X size={12} />
          </button>
        )}
      </div>

      <div className="sidebar-toolbar">
        <span className="toolbar-label">Folders</span>
        <div className="toolbar-btns">
          <button
            type="button"
            className="icon-btn-tiny"
            onClick={handleCollapseAll}
            disabled={expandedDirs.size === 0}
            title="Collapse all folders"
          >
            <ChevronsDownUp size={13} />
          </button>
          <button
            type="button"
            className="icon-btn-tiny"
            onClick={handleExpandAll}
            disabled={allDirPaths.length === 0 || expandedDirs.size === allDirPaths.length}
            title="Expand all folders"
          >
            <ChevronsUpDown size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn-tiny ${compactFolders ? "toolbar-active" : ""}`}
            onClick={onToggleCompactFolders}
            title={
              compactFolders
                ? "Compact single-child folders (on) — click to show every folder level"
                : "Compact single-child folders (off) — click to compact chains"
            }
          >
            <FolderTree size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn-tiny ${respectGitignore ? "toolbar-active" : ""}`}
            onClick={onToggleRespectGitignore}
            title={
              respectGitignore
                ? "Respect .gitignore (hiding ignored files) — click to show ignored files"
                : "Showing .gitignore files — click to hide ignored files"
            }
          >
            {respectGitignore ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </div>
      </div>

      <div ref={treeScrollRef} className="tree-scroll">
        {visibleTree.length === 0 ? (
          <div className="tree-empty">
            {query
              ? "No matching files."
              : treeMode === "changed"
                ? "No changes for this diff target."
                : "No files found."}
          </div>
        ) : (
          visibleTree.map(node => renderNode(node, 0))
        )}
      </div>
    </aside>
  )
}
