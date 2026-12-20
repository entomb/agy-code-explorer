import React, { useCallback, useEffect, useMemo, useState } from "react"
import type { FormEvent } from "react"
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Home,
  MessageSquare,
  Search,
  X,
} from "lucide-react"
import type { DirectoryBrowseResult, GitWorktreeInfo } from "../../shared/types.js"

interface RepoPickerModalProps {
  open: boolean
  onClose: () => void
  recentRepos: string[]
  chatWorkspaces: string[]
  worktrees: GitWorktreeInfo[]
  currentRepoRoot: string | null
  onSelectRepo: (repoPath: string) => Promise<void>
  onBrowseDir: (dirPath?: string) => Promise<DirectoryBrowseResult>
}

function abbreviateHomePath(fullPath: string, homePath?: string): string {
  if (!homePath) return fullPath
  const normHome = homePath.replace(/\/$/, "")
  if (fullPath === normHome) return "~"
  if (fullPath.startsWith(`${normHome}/`)) {
    return `~${fullPath.slice(normHome.length)}`
  }
  return fullPath
}

function repoDisplayName(repoPath: string): string {
  const trimmed = repoPath.replace(/[\\/]+$/, "")
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || trimmed
}

export const RepoPickerModal: React.FC<RepoPickerModalProps> = ({
  open,
  onClose,
  recentRepos,
  chatWorkspaces,
  worktrees,
  currentRepoRoot,
  onSelectRepo,
  onBrowseDir,
}) => {
  const [pathInput, setPathInput] = useState(currentRepoRoot ?? "")
  const [recentFilter, setRecentFilter] = useState("")
  const [recentExpanded, setRecentExpanded] = useState(true)
  const [worktreesExpanded, setWorktreesExpanded] = useState(false)
  const [chatsExpanded, setChatsExpanded] = useState(false)
  const [browse, setBrowse] = useState<DirectoryBrowseResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const navigate = useCallback(
    async (dirPath?: string) => {
      setLoading(true)
      setError(null)
      try {
        const res = await onBrowseDir(dirPath)
        setBrowse(res)
        setPathInput(res.currentPath)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    },
    [onBrowseDir]
  )

  useEffect(() => {
    if (!open) return
    setRecentFilter("")
    setError(null)
    void navigate(currentRepoRoot ?? undefined)
  }, [open, currentRepoRoot, navigate])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose, open])

  const filteredRecents = useMemo(() => {
    const q = recentFilter.trim().toLowerCase()
    if (!q) return recentRepos
    return recentRepos.filter(p => p.toLowerCase().includes(q) || repoDisplayName(p).toLowerCase().includes(q))
  }, [recentFilter, recentRepos])

  const uniqueChatWorkspaces = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const p of chatWorkspaces) {
      if (!seen.has(p)) {
        seen.add(p)
        list.push(p)
      }
    }
    return list
  }, [chatWorkspaces])

  const hasWorktrees = worktrees.length > 1

  if (!open) return null

  const pickRepo = async (repoPath: string) => {
    if (opening) return
    setOpening(true)
    setError(null)
    try {
      await onSelectRepo(repoPath)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setOpening(false)
    }
  }

  // Pressing Enter in the path bar navigates the folder browser instead of auto-opening.
  const handleSubmitPath = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = pathInput.trim()
    if (!trimmed) return
    void navigate(trimmed)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="repo-modal" onClick={e => e.stopPropagation()}>
        <div className="repo-modal-header">
          <div className="repo-modal-title-wrap">
            <FolderOpen size={16} className="git-folder-icon" />
            <div>
              <div className="repo-modal-title">Open Git Repository</div>
              <div className="repo-modal-sub">Browse folders or switch to a recent repository.</div>
            </div>
          </div>
          <button type="button" className="icon-btn-tiny" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {error && <div className="modal-error">{error}</div>}

        <div className="repo-modal-grid">
          {/* Left pane: folder explorer + path bar + primary Use This Repo footer */}
          <div className="repo-browser-pane">
            <form className="repo-path-bar" onSubmit={handleSubmitPath}>
              <button
                type="button"
                className="icon-btn-tiny"
                disabled={!browse?.homePath || loading}
                onClick={() => {
                  if (browse?.homePath) void navigate(browse.homePath)
                }}
                title="Home directory"
                aria-label="Home directory"
              >
                <Home size={13} />
              </button>
              <button
                type="button"
                className="icon-btn-tiny"
                disabled={!browse?.parentPath || loading}
                onClick={() => {
                  if (browse?.parentPath) void navigate(browse.parentPath)
                }}
                title="Parent directory"
                aria-label="Parent directory"
              >
                <ArrowUp size={13} />
              </button>
              <input
                type="text"
                className="repo-path-input"
                value={pathInput}
                onChange={e => setPathInput(e.target.value)}
                placeholder="/path/to/folder (Enter to browse)"
                aria-label="Directory path"
                autoFocus
              />
              <button type="submit" className="btn-secondary btn-xs" disabled={loading || !pathInput.trim()}>
                Go
              </button>
            </form>

            <div className="repo-browser-list">
              {loading ? (
                <div className="tree-empty">Loading folders…</div>
              ) : browse?.entries.length ? (
                browse.entries.map(entry => {
                  const isActive = currentRepoRoot === entry.path
                  return (
                    <div key={entry.path} className={`repo-dir-row ${isActive ? "active" : ""}`}>
                      <button
                        type="button"
                        className="repo-dir-main"
                        onClick={() => void navigate(entry.path)}
                        title={entry.path}
                      >
                        {entry.isGitRepo ? (
                          <FolderGit2 size={14} className="git-folder-icon" />
                        ) : (
                          <Folder size={14} className="repo-plain-folder" />
                        )}
                        <span className="repo-dir-name">{entry.name}</span>
                        {entry.isGitRepo && <span className="git-tag">git</span>}
                        {isActive && (
                          <span className="repo-open-badge">
                            <Check size={11} />
                            Open
                          </span>
                        )}
                      </button>
                      {entry.isGitRepo && (
                        <button
                          type="button"
                          className="btn-secondary btn-xs repo-row-open"
                          disabled={opening}
                          onClick={() => void pickRepo(entry.path)}
                        >
                          Open
                        </button>
                      )}
                    </div>
                  )
                })
              ) : (
                <div className="tree-empty">No subdirectories in this folder.</div>
              )}
            </div>

            <div className="repo-browser-footer">
              <button type="button" className="btn-ghost" disabled={opening} onClick={onClose}>
                Cancel
              </button>
              <div className="repo-footer-cta">
                {browse && !browse.isGitRepo && <span className="hint-text">Select a Git repository folder</span>}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!browse?.isGitRepo || opening}
                  onClick={() => {
                    if (browse?.currentPath) void pickRepo(browse.currentPath)
                  }}
                >
                  <FolderGit2 size={13} />
                  <span>{opening ? "Opening…" : "Use This Repo"}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right pane: Accordion sidebar (Recent default open, Worktrees & Chat Sessions default collapsed) */}
          <aside className="repo-recents-pane">
            <section className={`repo-accordion-section ${recentExpanded ? "expanded" : ""}`}>
              <button
                type="button"
                className="repo-accordion-toggle"
                onClick={() => setRecentExpanded(v => !v)}
                aria-expanded={recentExpanded}
              >
                <span className="repo-recents-label">
                  {recentExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <Clock size={12} />
                  Recent
                </span>
                {recentRepos.length > 0 && <span className="seg-count">{recentRepos.length}</span>}
              </button>

              {recentExpanded && (
                <div className="repo-accordion-body">
                  {recentRepos.length >= 4 && (
                    <div className="repo-recents-search">
                      <Search size={12} className="search-icon" />
                      <input
                        type="text"
                        value={recentFilter}
                        onChange={e => setRecentFilter(e.target.value)}
                        placeholder="Filter recent…"
                        aria-label="Filter recent repositories"
                      />
                    </div>
                  )}

                  <div className="repo-recents-list">
                    {recentRepos.length === 0 ? (
                      <div className="tree-empty">Opened repositories will appear here.</div>
                    ) : filteredRecents.length > 0 ? (
                      filteredRecents.map(repoPath => {
                        const isActive = repoPath === currentRepoRoot
                        return (
                          <button
                            key={repoPath}
                            type="button"
                            disabled={opening}
                            className={`repo-recent-card ${isActive ? "active" : ""}`}
                            onClick={() => void pickRepo(repoPath)}
                          >
                            <div className="repo-recent-top">
                              <span className="repo-recent-name">
                                <FolderGit2 size={13} className="git-folder-icon" />
                                <span>{repoDisplayName(repoPath)}</span>
                              </span>
                              {isActive && <span className="repo-open-badge">Open</span>}
                            </div>
                            <span className="repo-recent-path" title={repoPath}>
                              {abbreviateHomePath(repoPath, browse?.homePath)}
                            </span>
                          </button>
                        )
                      })
                    ) : (
                      <div className="tree-empty">No matching repositories.</div>
                    )}
                  </div>
                </div>
              )}
            </section>

            {hasWorktrees && (
              <section className={`repo-accordion-section ${worktreesExpanded ? "expanded" : ""}`}>
                <button
                  type="button"
                  className="repo-accordion-toggle"
                  onClick={() => setWorktreesExpanded(v => !v)}
                  aria-expanded={worktreesExpanded}
                >
                  <span className="repo-recents-label">
                    {worktreesExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <GitBranch size={12} />
                    Worktrees
                  </span>
                  <span className="seg-count">{worktrees.length}</span>
                </button>

                {worktreesExpanded && (
                  <div className="repo-accordion-body">
                    <div className="repo-recents-list">
                      {worktrees.map(wt => {
                        const isActive = wt.path === currentRepoRoot || wt.isCurrent
                        const label = wt.branch || repoDisplayName(wt.path)
                        return (
                          <button
                            key={wt.path}
                            type="button"
                            disabled={opening}
                            className={`repo-recent-card ${isActive ? "active" : ""}`}
                            onClick={() => void pickRepo(wt.path)}
                          >
                            <div className="repo-recent-top">
                              <span className="repo-recent-name">
                                <GitBranch size={13} className="git-folder-icon" />
                                <span>{label}</span>
                              </span>
                              {isActive ? (
                                <span className="repo-open-badge">Open</span>
                              ) : wt.isMain ? (
                                <span className="git-tag">main</span>
                              ) : wt.isDetached ? (
                                <span className="git-tag">detached</span>
                              ) : null}
                            </div>
                            <span className="repo-recent-path" title={wt.path}>
                              {abbreviateHomePath(wt.path, browse?.homePath)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}

            {uniqueChatWorkspaces.length > 0 && (
              <section className={`repo-accordion-section ${chatsExpanded ? "expanded" : ""}`}>
                <button
                  type="button"
                  className="repo-accordion-toggle"
                  onClick={() => setChatsExpanded(v => !v)}
                  aria-expanded={chatsExpanded}
                >
                  <span className="repo-recents-label">
                    {chatsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <MessageSquare size={12} />
                    Chat Sessions
                  </span>
                  <span className="seg-count">{uniqueChatWorkspaces.length}</span>
                </button>

                {chatsExpanded && (
                  <div className="repo-accordion-body">
                    <div className="repo-recents-list">
                      {uniqueChatWorkspaces.map(repoPath => {
                        const isActive = repoPath === currentRepoRoot
                        return (
                          <button
                            key={repoPath}
                            type="button"
                            disabled={opening}
                            className={`repo-recent-card ${isActive ? "active" : ""}`}
                            onClick={() => void pickRepo(repoPath)}
                          >
                            <div className="repo-recent-top">
                              <span className="repo-recent-name">
                                <FolderGit2 size={13} className="git-folder-icon" />
                                <span>{repoDisplayName(repoPath)}</span>
                              </span>
                              {isActive ? (
                                <span className="repo-open-badge">Open</span>
                              ) : (
                                <span className="git-tag">chat</span>
                              )}
                            </div>
                            <span className="repo-recent-path" title={repoPath}>
                              {abbreviateHomePath(repoPath, browse?.homePath)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
