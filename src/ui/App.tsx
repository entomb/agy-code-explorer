import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { App as McpApp, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps"
import { z } from "zod"
import { FolderGit2, GitBranch, PanelRightClose, PanelRightOpen, RefreshCw, Search } from "lucide-react"
import type {
  AssetResult,
  ChangedFile,
  CtrlClickResult,
  DiffTarget,
  DirectoryBrowseResult,
  FileTreeNode,
  FileViewData,
  GitWorktreeInfo,
  HoverResult,
  ImageDiffResult,
  PeekLocation,
  PeekSnippetLine,
  ReferencesResult,
  RepoInfo,
  ReviewComment,
  ReviewInitResult,
  SearchMatch,
  SearchPreviewResponse,
  SearchResponse,
  TreeMode,
  ViewMode,
} from "../shared/types.js"
import { formatReviewMarkdown } from "../shared/format.js"
import { FileTree } from "./components/FileTree.js"
import { DiffViewer } from "./components/DiffViewer.js"
import { PeekModal, type PeekModalState } from "./components/PeekModal.js"
import { RepoPickerModal } from "./components/RepoPickerModal.js"
import { ReviewTray } from "./components/ReviewTray.js"
import { SearchModal, type GlobalSearchOptions } from "./components/SearchModal.js"
import { copyTextWithFallback } from "./lib/clipboard.js"

interface NavEntry {
  filePath: string
  line?: number
}

const DIFF_TARGET_OPTIONS: Array<{ value: DiffTarget; label: string }> = [
  { value: "uncommitted", label: "Uncommitted (vs HEAD)" },
  { value: "last-turn", label: "Last Turn" },
  { value: "merge-base", label: "Branch vs Base (PR diff)" },
  { value: "local-vs-remote", label: "Local vs Remote (upstream)" },
  { value: "last-commit", label: "Last Commit (HEAD~1..HEAD)" },
  { value: "custom", label: "Compare vs Ref..." },
]

function applyTheme(theme: string | undefined) {
  if (!theme) return
  applyDocumentTheme(theme as "light" | "dark")
  document.documentElement.dataset.theme = theme
}

function isUiDebugEnabled(): boolean {
  return typeof document !== "undefined" && document.head?.dataset.agyDebug === "1"
}

function compactObjectForDebug(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined || typeof value !== "object") {
    return value
  }
  if (Array.isArray(value)) {
    return value.length > 20 ? { arrayLength: value.length, sample: value.slice(0, 5) } : value
  }
  const src = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (k === "variables" && v && typeof v === "object") {
      out[k] = { keyCount: Object.keys(v).length }
    } else if (k === "structuredContent" && v && typeof v === "object") {
      const sc = v as Record<string, unknown>
      const repoObj = sc.repo && typeof sc.repo === "object" ? (sc.repo as Record<string, unknown>) : null
      out[k] = {
        keys: Object.keys(sc),
        repoRoot: repoObj?.repoRoot ?? null,
        chatWorkspaces: sc.chatWorkspaces ?? null,
        changedCount: Array.isArray(sc.changedFiles) ? sc.changedFiles.length : null,
        treeMode: sc.treeMode ?? null,
      }
    } else {
      out[k] = compactObjectForDebug(v, depth + 1)
    }
  }
  return out
}

function summarizeRawHostMessage(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null
  const msg = raw as Record<string, unknown>
  const method = typeof msg.method === "string" ? msg.method : undefined
  if (method) {
    return {
      method,
      ...(msg.id !== undefined ? { id: msg.id } : {}),
      ...(msg.params !== undefined ? { params: compactObjectForDebug(msg.params) } : {}),
    }
  }
  // Capture the raw ui/initialize handshake response before ext-apps Zod schemas strip unknown host keys.
  const result = msg.result && typeof msg.result === "object" ? (msg.result as Record<string, unknown>) : null
  if (result && ("hostContext" in result || "hostCapabilities" in result || "hostInfo" in result)) {
    return {
      responseTo: "ui/initialize",
      ...(msg.id !== undefined ? { id: msg.id } : {}),
      result: compactObjectForDebug(result),
    }
  }
  return null
}

export const ReviewWorkbench: React.FC = () => {
  const appRef = useRef<McpApp | null>(null)
  const [connected, setConnected] = useState(false)
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  )
  const [canSendMessage, setCanSendMessage] = useState(false)
  const [canStageContext, setCanStageContext] = useState(false)

  const [repo, setRepo] = useState<RepoInfo | null>(null)
  const [recentRepos, setRecentRepos] = useState<string[]>([])
  const [chatWorkspaces, setChatWorkspaces] = useState<string[]>([])
  const [worktrees, setWorktrees] = useState<GitWorktreeInfo[]>([])
  const [diffTarget, setDiffTarget] = useState<DiffTarget>("uncommitted")
  const [baseRef, setBaseRef] = useState("main")
  const [treeMode, setTreeMode] = useState<TreeMode>("changed")
  const [compactFolders, setCompactFolders] = useState(true)
  const [respectGitignore, setRespectGitignore] = useState(true)
  const [supportsOpenWith, setSupportsOpenWith] = useState(false)
  const [fileManagerLabel, setFileManagerLabel] = useState("File Manager")
  const [viewMode, setViewMode] = useState<ViewMode>("split")
  const viewModeRef = useRef<ViewMode>("split")
  const lastDiffModeRef = useRef<"split" | "unified">("split")
  const [sidebarOpen, setSidebarOpen] = useState(true)

  const handleViewModeChange = useCallback((mode: ViewMode) => {
    if (mode === "split" || mode === "unified") {
      lastDiffModeRef.current = mode
    }
    viewModeRef.current = mode
    setViewMode(mode)
  }, [])
  const [repoPickerOpen, setRepoPickerOpen] = useState(false)

  const [changedFiles, setChangedFiles] = useState<ChangedFile[]>([])
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [comments, setComments] = useState<ReviewComment[]>([])
  const [generalNote, setGeneralNote] = useState("")
  const [stagedInChat, setStagedInChat] = useState(false)

  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [fileView, setFileView] = useState<FileViewData | null>(null)
  const [loadingState, setLoadingState] = useState(true)
  const [loadingFile, setLoadingFile] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [statusToast, setStatusToast] = useState<string | null>(null)
  const [jumpToCommentId, setJumpToCommentId] = useState<string | null>(null)
  const [jumpToLine, setJumpToLine] = useState<number | null>(null)
  const [ctrlHeld, setCtrlHeld] = useState(false)
  const [tsBusy, setTsBusy] = useState(false)
  const tsBusyCountRef = useRef(0)
  const tsBusyTimerRef = useRef<number | null>(null)
  const hoverCacheRef = useRef<Map<string, HoverResult>>(new Map())
  const [peekModal, setPeekModal] = useState<PeekModalState | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchOpenToken, setSearchOpenToken] = useState(0)
  const [globalSearchState, setGlobalSearchState] = useState<GlobalSearchOptions>({
    query: "",
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  })

  const runWithDelayedTsBusy = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    tsBusyCountRef.current += 1
    // Only show the TS indexing pill if a query actually takes >400ms (cold start), avoiding flicker on warm hovers.
    if (tsBusyCountRef.current === 1 && tsBusyTimerRef.current === null) {
      tsBusyTimerRef.current = window.setTimeout(() => {
        tsBusyTimerRef.current = null
        if (tsBusyCountRef.current > 0) setTsBusy(true)
      }, 400)
    }
    try {
      return await fn()
    } finally {
      tsBusyCountRef.current = Math.max(0, tsBusyCountRef.current - 1)
      if (tsBusyCountRef.current === 0) {
        if (tsBusyTimerRef.current !== null) {
          window.clearTimeout(tsBusyTimerRef.current)
          tsBusyTimerRef.current = null
        }
        setTsBusy(false)
      }
    }
  }, [])
  const [navHistory, setNavHistory] = useState<NavEntry[]>([])
  const [navIndex, setNavIndex] = useState(-1)
  const navIndexRef = useRef(-1)

  useEffect(() => {
    navIndexRef.current = navIndex
  }, [navIndex])

  const pushNavHistory = useCallback((entry: NavEntry) => {
    setNavHistory(prev => {
      const curIdx = navIndexRef.current
      const base = curIdx >= 0 ? prev.slice(0, curIdx + 1) : prev
      const last = base[base.length - 1]
      if (last && last.filePath === entry.filePath && last.line === entry.line) {
        return base
      }
      const next = [...base, entry].slice(-40)
      navIndexRef.current = next.length - 1
      setNavIndex(next.length - 1)
      return next
    })
  }, [])

  const showToast = useCallback((msg: string) => {
    setStatusToast(msg)
    setTimeout(() => {
      setStatusToast(curr => (curr === msg ? null : curr))
    }, 2400)
  }, [])

  const callTool = useCallback(async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
    const app = appRef.current
    if (!app) throw new Error("MCP App host not connected.")
    const res = await app.callServerTool({ name, arguments: args })
    if (res.isError) {
      const text = res.content?.find(c => c.type === "text" && "text" in c)?.text ?? "Tool call failed"
      throw new Error(text)
    }
    return res.structuredContent as T
  }, [])

  const loadFile = useCallback(
    async (
      repoRoot: string,
      filePath: string,
      target: DiffTarget,
      ref: string,
      opts?: { line?: number; recordHistory?: boolean }
    ) => {
      const shouldRecord = opts?.recordHistory !== false
      if (shouldRecord) {
        pushNavHistory({ filePath, ...(opts?.line ? { line: opts.line } : {}) })
      }

      setSelectedFile(filePath)
      setLoadingFile(true)
      try {
        const data = await callTool<FileViewData>("review_file", {
          repoRoot,
          filePath,
          diffTarget: target,
          baseRef: ref,
        })
        setFileView(data)
        // New files have an empty left pane in split view; default them to unified while keeping the user's preferred diff mode for edits.
        const isNewFile = data.status === "A" || data.status === "?"
        if (data.hasDiff && viewModeRef.current !== "file" && viewModeRef.current !== "preview") {
          const nextViewMode: ViewMode = isNewFile ? "unified" : lastDiffModeRef.current
          if (viewModeRef.current !== nextViewMode) {
            viewModeRef.current = nextViewMode
            setViewMode(nextViewMode)
          }
        }
        if (opts?.line) {
          setJumpToLine(opts.line)
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      } finally {
        setLoadingFile(false)
      }
    },
    [callTool, pushNavHistory]
  )

  const applyInitPayload = useCallback(
    (payload: ReviewInitResult, preserveSelection?: string | null) => {
      setRepo(payload.repo)
      setRecentRepos(payload.recentRepos ?? [])
      setChatWorkspaces(payload.chatWorkspaces ?? [])
      setWorktrees(payload.worktrees ?? [])
      setDiffTarget(payload.diffTarget)
      setBaseRef(payload.baseRef)
      setTreeMode(payload.treeMode)
      setCompactFolders(payload.compactFolders ?? true)
      setRespectGitignore(payload.respectGitignore ?? true)
      setSupportsOpenWith(payload.supportsOpenWith)
      setFileManagerLabel(payload.fileManagerLabel || "File Manager")
      setChangedFiles(payload.changedFiles ?? [])
      setTree(payload.tree ?? [])
      setComments(payload.comments ?? [])
      setErrorBanner(payload.error ?? null)
      setLoadingState(false)

      if (!payload.repo) {
        setSelectedFile(null)
        setFileView(null)
        return
      }

      const preferred =
        payload.initialFilePath ??
        (preserveSelection &&
        (payload.treeMode === "all" || payload.changedFiles.some(f => f.path === preserveSelection))
          ? preserveSelection
          : (payload.changedFiles[0]?.path ?? null))

      if (preferred) {
        void loadFile(payload.repo.repoRoot, preferred, payload.diffTarget, payload.baseRef)
      } else {
        setSelectedFile(null)
        setFileView(null)
      }
    },
    [loadFile]
  )

  const refreshState = useCallback(
    async (overrides?: {
      repoPath?: string
      diffTarget?: DiffTarget
      baseRef?: string
      treeMode?: TreeMode | "auto"
      compactFolders?: boolean
      respectGitignore?: boolean
      keepSelection?: boolean
    }) => {
      setLoadingState(true)
      setErrorBanner(null)
      hoverCacheRef.current.clear()
      try {
        const nextTarget = overrides?.diffTarget ?? diffTarget
        const nextBase = overrides?.baseRef ?? baseRef
        const nextTree = overrides?.treeMode === "auto" ? undefined : (overrides?.treeMode ?? treeMode)
        const nextCompact = overrides?.compactFolders ?? compactFolders
        const nextIgnore = overrides?.respectGitignore ?? respectGitignore
        const nextRepo = overrides?.repoPath ?? repo?.repoRoot

        const payload = await callTool<ReviewInitResult>("review_state", {
          ...(nextRepo ? { repoPath: nextRepo } : {}),
          diffTarget: nextTarget,
          baseRef: nextBase,
          ...(nextTree ? { treeMode: nextTree } : {}),
          compactFolders: nextCompact,
          respectGitignore: nextIgnore,
        })
        applyInitPayload(payload, overrides?.keepSelection ? selectedFile : null)
      } catch (err) {
        setLoadingState(false)
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [
      applyInitPayload,
      baseRef,
      callTool,
      compactFolders,
      diffTarget,
      repo?.repoRoot,
      respectGitignore,
      selectedFile,
      treeMode,
    ]
  )

  const applyInitPayloadRef = useRef(applyInitPayload)
  const refreshStateRef = useRef(refreshState)
  const repoRootRef = useRef<string | null>(null)
  const loadingStateRef = useRef(true)
  const lastAutoRefreshAtRef = useRef(0)
  const emitUiDebugRef = useRef<(event: string, data?: Record<string, unknown>) => void>(() => {})

  useEffect(() => {
    applyInitPayloadRef.current = applyInitPayload
  }, [applyInitPayload])

  useEffect(() => {
    refreshStateRef.current = refreshState
  }, [refreshState])

  useEffect(() => {
    repoRootRef.current = repo?.repoRoot ?? null
  }, [repo?.repoRoot])

  useEffect(() => {
    loadingStateRef.current = loadingState
  }, [loadingState])

  const openRepoPicker = useCallback(() => {
    emitUiDebugRef.current("ui.repo_picker_open", {
      repoRoot: repo?.repoRoot ?? null,
      chatWorkspaces,
    })
    setRepoPickerOpen(true)
    if (!connected) return
    // Refresh recents, worktrees, and chat sessions on open so parallel chats and new worktrees show up immediately.
    void callTool<{
      recentRepos: string[]
      chatWorkspaces: string[]
      worktrees: GitWorktreeInfo[]
    }>("review_picker_context", repo?.repoRoot ? { repoRoot: repo.repoRoot } : {})
      .then(ctx => {
        setRecentRepos(ctx.recentRepos ?? [])
        setChatWorkspaces(ctx.chatWorkspaces ?? [])
        setWorktrees(ctx.worktrees ?? [])
      })
      .catch(() => {})
  }, [callTool, chatWorkspaces, connected, repo?.repoRoot])

  // Auto-refresh when a cached aux_pane iframe becomes visible again after being hidden in Antigravity's LRU pool.
  useEffect(() => {
    if (!connected) return
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return
      if (!repoRootRef.current || loadingStateRef.current) return
      const now = Date.now()
      if (now - lastAutoRefreshAtRef.current < 1500) return
      lastAutoRefreshAtRef.current = now
      void refreshStateRef.current({ keepSelection: true })
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [connected])

  // Connect to Antigravity MCP Apps host strictly once on mount; reconnecting breaks the host bridge.
  useEffect(() => {
    const debugActive = isUiDebugEnabled()
    const pendingDebugEvents: Array<{ event: string; data?: Record<string, unknown> }> = []
    let isConnectedForDebug = false

    const flushDebugEvent = (app: McpApp, event: string, data?: Record<string, unknown>) => {
      void app
        .callServerTool({
          name: "review_debug_log",
          arguments: { event, ...(data ? { data } : {}) },
        })
        .catch(() => {})
    }

    const emitDebug = (event: string, data?: Record<string, unknown>) => {
      if (!debugActive) return
      console.info("[code-explorer:debug]", event, data ?? {})
      const currentApp = appRef.current
      if (isConnectedForDebug && currentApp) {
        flushDebugEvent(currentApp, event, data)
      } else if (pendingDebugEvents.length < 40) {
        pendingDebugEvents.push({ event, ...(data ? { data } : {}) })
      }
    }
    emitUiDebugRef.current = emitDebug

    const onRawWindowMessage = (e: MessageEvent) => {
      const summary = summarizeRawHostMessage(e.data)
      if (summary) {
        emitDebug("ui.raw_host_message", { origin: e.origin, ...summary })
      }
    }
    const onVisibilityChange = () => {
      emitDebug("ui.visibilitychange", {
        visibilityState: document.visibilityState,
        repoRoot: repoRootRef.current,
      })
    }
    const onWindowFocus = () => {
      emitDebug("ui.window_focus", {
        visibilityState: document.visibilityState,
        repoRoot: repoRootRef.current,
      })
    }

    if (debugActive) {
      window.addEventListener("message", onRawWindowMessage)
      document.addEventListener("visibilitychange", onVisibilityChange)
      window.addEventListener("focus", onWindowFocus)
      emitDebug("ui.mount", {
        visibilityState: document.visibilityState,
        location: {
          origin: window.location.origin,
          pathname: window.location.pathname,
          search: window.location.search,
          hash: window.location.hash,
        },
      })
    }

    const app = new McpApp({ name: "Code Explorer", version: "0.2.2" }, {})
    appRef.current = app

    app.ontoolinput = params => {
      emitDebug("ui.toolinput", { arguments: params.arguments ?? {} })
      setLoadingState(true)
    }

    app.ontoolresult = result => {
      const sc = result.structuredContent as Partial<ReviewInitResult> | undefined
      emitDebug("ui.toolresult", {
        hasStructuredContent: Boolean(result.structuredContent),
        isError: Boolean(result.isError),
        repoRoot: sc?.repo?.repoRoot ?? null,
        chatWorkspaces: sc?.chatWorkspaces ?? null,
        changedCount: sc?.changedFiles?.length ?? null,
        treeMode: sc?.treeMode ?? null,
      })
      if (result.structuredContent) {
        applyInitPayloadRef.current(result.structuredContent as unknown as ReviewInitResult)
      } else {
        setLoadingState(false)
      }
    }

    app.ontoolcancelled = params => {
      emitDebug("ui.toolcancelled", { reason: params.reason ?? null })
    }

    app.onhostcontextchanged = ctx => {
      emitDebug("ui.hostcontextchanged", {
        context: compactObjectForDebug(ctx) as Record<string, unknown>,
      })
      if (ctx.theme === "dark" || ctx.theme === "light") {
        setTheme(ctx.theme)
      }
      applyTheme(ctx.theme)
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables)
      }
    }

    let cancelled = false
    app
      .connect()
      .then(() => {
        if (cancelled) return
        setConnected(true)
        const ctx = app.getHostContext()
        const resolvedTheme: "light" | "dark" =
          ctx?.theme === "dark" || ctx?.theme === "light"
            ? ctx.theme
            : window.matchMedia("(prefers-color-scheme: dark)").matches
              ? "dark"
              : "light"
        setTheme(resolvedTheme)
        applyTheme(resolvedTheme)
        if (ctx?.styles?.variables) {
          applyHostStyleVariables(ctx.styles.variables)
        }
        const caps = app.getHostCapabilities()
        setCanSendMessage(Boolean(caps?.message))
        setCanStageContext(Boolean(caps?.updateModelContext))

        if (debugActive) {
          isConnectedForDebug = true
          emitDebug("ui.connected", {
            hostContext: compactObjectForDebug(ctx) as Record<string, unknown>,
            hostCapabilities: compactObjectForDebug(caps) as Record<string, unknown>,
          })
          for (const queued of pendingDebugEvents.splice(0)) {
            flushDebugEvent(app, queued.event, queued.data)
          }
        }
      })
      .catch(err => {
        if (cancelled) return
        emitDebug("ui.connect_error", {
          error: err instanceof Error ? err.message : String(err),
        })
        setLoadingState(false)
        setErrorBanner(err instanceof Error ? err.message : String(err))
      })

    return () => {
      cancelled = true
      if (debugActive) {
        window.removeEventListener("message", onRawWindowMessage)
        document.removeEventListener("visibilitychange", onVisibilityChange)
        window.removeEventListener("focus", onWindowFocus)
      }
    }
  }, [])

  const commentCountByFile = useMemo(() => {
    const map = new Map<string, number>()
    for (const c of comments) {
      map.set(c.filePath, (map.get(c.filePath) ?? 0) + 1)
    }
    return map
  }, [comments])

  const currentFileComments = useMemo(
    () => (selectedFile ? comments.filter(c => c.filePath === selectedFile) : []),
    [comments, selectedFile]
  )

  const handleBrowseDir = useCallback(
    async (dirPath?: string) => {
      return callTool<DirectoryBrowseResult>("review_browse_dirs", dirPath ? { dirPath } : {})
    },
    [callTool]
  )

  const handleAddComment = useCallback(
    async (payload: {
      side: "new" | "old" | "file"
      startLine: number
      endLine: number
      codeSnippet: string
      body: string
    }) => {
      if (!repo || !selectedFile) return
      const res = await callTool<{ comments: ReviewComment[] }>("review_add_comment", {
        repoRoot: repo.repoRoot,
        filePath: selectedFile,
        ...payload,
      })
      setComments(res.comments)
    },
    [callTool, repo, selectedFile]
  )

  const handleUpdateComment = useCallback(
    async (id: string, body: string) => {
      if (!repo) return
      const res = await callTool<{ comments: ReviewComment[] }>("review_update_comment", {
        repoRoot: repo.repoRoot,
        id,
        body,
      })
      setComments(res.comments)
    },
    [callTool, repo]
  )

  const handleDeleteComment = useCallback(
    async (id: string) => {
      if (!repo) return
      const res = await callTool<{ comments: ReviewComment[] }>("review_delete_comment", {
        repoRoot: repo.repoRoot,
        id,
      })
      setComments(res.comments)
    },
    [callTool, repo]
  )

  const handleClearComments = useCallback(async () => {
    if (!repo) return
    const res = await callTool<{ comments: ReviewComment[] }>("review_clear_comments", {
      repoRoot: repo.repoRoot,
    })
    setComments(res.comments)
    setGeneralNote("")
  }, [callTool, repo])

  const handleOpenLink = useCallback((url: string) => {
    void appRef.current?.openLink({ url })
  }, [])

  const handleResolveAsset = useCallback(
    async (src: string, sourceFilePath?: string): Promise<AssetResult> => {
      if (!repo) return { ok: false, error: "No active repository." }
      return callTool<AssetResult>("review_asset", {
        repoRoot: repo.repoRoot,
        src,
        ...(sourceFilePath ? { sourceFilePath } : {}),
      })
    },
    [callTool, repo]
  )

  const handleLoadImageDiff = useCallback(
    async (filePath: string): Promise<ImageDiffResult> => {
      if (!repo) return { ok: false, oldImage: null, newImage: null, error: "No active repository." }
      return callTool<ImageDiffResult>("review_image_diff", {
        repoRoot: repo.repoRoot,
        filePath,
        diffTarget,
        baseRef,
      })
    },
    [baseRef, callTool, diffTarget, repo]
  )

  const canGoBack = navIndex > 0
  const canGoForward = navIndex >= 0 && navIndex < navHistory.length - 1

  const navigateToLocation = useCallback(
    (filePath: string, line?: number, recordHistory = true) => {
      if (!repo) return
      if (filePath === selectedFile && fileView) {
        if (recordHistory) {
          pushNavHistory({ filePath, ...(line ? { line } : {}) })
        }
        if (line) setJumpToLine(line)
        return
      }
      void loadFile(repo.repoRoot, filePath, diffTarget, baseRef, {
        line,
        recordHistory,
      })
    },
    [baseRef, diffTarget, fileView, loadFile, pushNavHistory, repo, selectedFile]
  )

  const handleGoBack = useCallback(() => {
    if (!canGoBack) return
    const nextIdx = navIndex - 1
    const entry = navHistory[nextIdx]
    if (!entry) return
    setNavIndex(nextIdx)
    navigateToLocation(entry.filePath, entry.line, false)
  }, [canGoBack, navHistory, navIndex, navigateToLocation])

  const handleGoForward = useCallback(() => {
    if (!canGoForward) return
    const nextIdx = navIndex + 1
    const entry = navHistory[nextIdx]
    if (!entry) return
    setNavIndex(nextIdx)
    navigateToLocation(entry.filePath, entry.line, false)
  }, [canGoForward, navHistory, navIndex, navigateToLocation])

  // Track Ctrl/Cmd key for VS Code-style underlined symbol links, plus Ctrl+Shift+F and Back/Forward navigation.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") {
        setCtrlHeld(true)
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (!repo) return
        e.preventDefault()
        e.stopPropagation()
        const rawSel = window.getSelection()?.toString()?.trim() ?? ""
        const singleLineSel = rawSel && !rawSel.includes("\n") && rawSel.length <= 200 ? rawSel : ""
        if (singleLineSel) {
          setGlobalSearchState(prev => ({
            ...prev,
            query: prev.regex ? singleLineSel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : singleLineSel,
          }))
        }
        setSearchOpen(true)
        setSearchOpenToken(n => n + 1)
        return
      }

      const targetTag = (e.target as HTMLElement | null)?.tagName
      if (targetTag === "INPUT" || targetTag === "TEXTAREA") return

      if (
        (e.ctrlKey && e.key === "[") ||
        (e.altKey && e.key === "ArrowLeft") ||
        (e.ctrlKey && !e.shiftKey && e.key === "-")
      ) {
        if (canGoBack) {
          e.preventDefault()
          handleGoBack()
        }
      } else if (
        (e.ctrlKey && e.key === "]") ||
        (e.altKey && e.key === "ArrowRight") ||
        (e.ctrlKey && e.shiftKey && e.key === "_")
      ) {
        if (canGoForward) {
          e.preventDefault()
          handleGoForward()
        }
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") {
        setCtrlHeld(false)
      }
    }

    const onBlur = () => setCtrlHeld(false)

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
      }
    }

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault()
        handleGoBack()
      } else if (e.button === 4) {
        e.preventDefault()
        handleGoForward()
      }
    }

    window.addEventListener("keydown", onKeyDown, true)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", onBlur)
    window.addEventListener("mousedown", onMouseDown)
    window.addEventListener("mouseup", onMouseUp)
    return () => {
      window.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("mousedown", onMouseDown)
      window.removeEventListener("mouseup", onMouseUp)
    }
  }, [canGoBack, canGoForward, handleGoBack, handleGoForward, repo])

  const handleHoverSymbol = useCallback(
    async (line: number, col: number): Promise<HoverResult> => {
      if (!repo || !selectedFile) return { found: false }
      const cacheKey = `${repo.repoRoot}:${selectedFile}:${line}:${col}`
      const cached = hoverCacheRef.current.get(cacheKey)
      if (cached) return cached

      try {
        const res = await runWithDelayedTsBusy(() =>
          callTool<HoverResult>("review_ts_hover", {
            repoRoot: repo.repoRoot,
            filePath: selectedFile,
            line,
            col,
          })
        )
        if (hoverCacheRef.current.size > 300) {
          hoverCacheRef.current.clear()
        }
        hoverCacheRef.current.set(cacheKey, res)
        return res
      } catch {
        return { found: false }
      }
    },
    [callTool, repo, runWithDelayedTsBusy, selectedFile]
  )

  const handleCtrlClickSymbol = useCallback(
    async (line: number, col: number) => {
      if (!repo || !selectedFile) return
      try {
        const res = await runWithDelayedTsBusy(() =>
          callTool<CtrlClickResult>("review_ts_ctrl_click", {
            repoRoot: repo.repoRoot,
            filePath: selectedFile,
            line,
            col,
          })
        )
        if (res.kind === "navigate") {
          // Record the origin line in history before jumping so Back returns right here.
          pushNavHistory({ filePath: selectedFile, line })
          navigateToLocation(res.target.filePath, res.target.line, true)
        } else if (res.kind === "peek-definition") {
          setPeekModal({
            mode: "definition",
            symbolName: res.symbolName,
            locations: res.locations,
          })
        } else if (res.kind === "peek-references") {
          setPeekModal({
            mode: "references",
            symbolName: res.symbolName,
            locations: res.locations,
          })
        } else {
          showToast("No definition or references found")
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [callTool, navigateToLocation, pushNavHistory, repo, runWithDelayedTsBusy, selectedFile, showToast]
  )

  const handleFindReferencesSymbol = useCallback(
    async (line: number, col: number) => {
      if (!repo || !selectedFile) return
      try {
        const res = await runWithDelayedTsBusy(() =>
          callTool<ReferencesResult>("review_ts_references", {
            repoRoot: repo.repoRoot,
            filePath: selectedFile,
            line,
            col,
          })
        )
        if (res.locations.length === 0) {
          showToast("No references found")
          return
        }
        setPeekModal({
          mode: "references",
          symbolName: res.symbolName || "Symbol",
          locations: res.locations,
        })
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [callTool, repo, runWithDelayedTsBusy, selectedFile, showToast]
  )

  const handlePeekNavigate = useCallback(
    (loc: PeekLocation) => {
      if (loc.isExternal) return
      setPeekModal(null)
      navigateToLocation(loc.filePath, loc.line, true)
    },
    [navigateToLocation]
  )

  const handleGlobalSearch = useCallback(
    async (opts: GlobalSearchOptions): Promise<SearchResponse> => {
      if (!repo) return { matches: [], fileCount: 0, truncated: false }
      return callTool<SearchResponse>("review_search", {
        repoRoot: repo.repoRoot,
        query: opts.query,
        caseSensitive: opts.caseSensitive,
        wholeWord: opts.wholeWord,
        regex: opts.regex,
        respectGitignore,
      })
    },
    [callTool, repo, respectGitignore]
  )

  const handleLoadSearchPreview = useCallback(
    async (filePath: string, line: number): Promise<PeekSnippetLine[]> => {
      if (!repo) return []
      const res = await callTool<SearchPreviewResponse>("review_search_preview", {
        repoRoot: repo.repoRoot,
        filePath,
        line,
      })
      return res.previewLines ?? []
    },
    [callTool, repo]
  )

  const handleSearchNavigate = useCallback(
    (match: SearchMatch) => {
      setSearchOpen(false)
      navigateToLocation(match.filePath, match.line, true)
    },
    [navigateToLocation]
  )

  const buildReviewText = useCallback(
    () =>
      formatReviewMarkdown(comments, {
        repoName: repo?.name,
        branch: repo?.branch,
        diffTarget,
        baseRef,
        generalNote,
      }),
    [baseRef, comments, diffTarget, generalNote, repo?.branch, repo?.name]
  )

  const handleStageInChat = useCallback(async () => {
    const app = appRef.current
    if (!app) return
    const markdown = buildReviewText()
    if (!markdown) return
    const label =
      comments.length > 0
        ? `Code Review (${comments.length} comment${comments.length === 1 ? "" : "s"})`
        : "Code Review Note"

    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: markdown,
          _meta: {
            "com.google.antigravity/ui": { label },
          },
        } as unknown as { type: "text"; text: string },
      ],
    })
    setStagedInChat(true)
    showToast("Staged review pill in chatbox")
  }, [buildReviewText, comments.length, showToast])

  const handleClearStagedContext = useCallback(async () => {
    const app = appRef.current
    if (!app) return
    await app.updateModelContext({ content: [] })
    setStagedInChat(false)
    showToast("Cleared staged review from chatbox")
  }, [showToast])

  const handleSubmitReview = useCallback(async () => {
    const app = appRef.current
    if (!app) return
    const markdown = buildReviewText()
    if (!markdown) return

    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: markdown }],
    })

    if (stagedInChat && canStageContext) {
      await app.updateModelContext({ content: [] })
      setStagedInChat(false)
    }

    await handleClearComments()
    showToast("Submitted review to conversation")
  }, [buildReviewText, canStageContext, handleClearComments, showToast, stagedInChat])

  const handleCopyText = useCallback(
    async (text: string, toastMessage: string): Promise<boolean> => {
      if (!text) return false
      const copied = await copyTextWithFallback(text, async value => {
        const res = await callTool<{ ok: boolean; error?: string }>("review_copy_clipboard", { text: value })
        return res.ok
      })
      if (copied) {
        showToast(toastMessage)
      } else {
        showToast("Unable to access clipboard")
      }
      return copied
    },
    [callTool, showToast]
  )

  const handleCopyMarkdown = useCallback(async (): Promise<boolean> => {
    const markdown = buildReviewText()
    if (!markdown) return false
    return handleCopyText(markdown, "Copied formatted review Markdown")
  }, [buildReviewText, handleCopyText])

  const handleOpenExternal = useCallback(
    async (relPath: string, action: "open-file" | "reveal-location" | "open-with") => {
      if (!repo) return
      try {
        const res = await callTool<{ ok: boolean; message: string }>("review_open_external", {
          repoRoot: repo.repoRoot,
          relPath,
          action,
        })
        showToast(res.message)
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err))
      }
    },
    [callTool, repo, showToast]
  )

  const handleCopyPath = useCallback(
    async (relPath: string): Promise<boolean> => {
      return handleCopyText(relPath, `Copied ${relPath}`)
    },
    [handleCopyText]
  )

  const handleOpenNativeFile = useCallback(async () => {
    const app = appRef.current
    if (!app || !repo || !selectedFile) return
    const normalizedRoot = repo.repoRoot.replace(/\\/g, "/").replace(/\/$/, "")
    const normalizedRel = selectedFile.replace(/\\/g, "/").replace(/^\//, "")
    const fullPath = `${normalizedRoot}/${normalizedRel}`
    const fileUri = fullPath.startsWith("/") ? `file://${fullPath}` : `file:///${fullPath}`
    try {
      // Antigravity extension method isn't part of the base ext-apps union type.
      await (app.request as (req: unknown, schema: unknown) => Promise<unknown>)(
        {
          method: "com.google.antigravity/toggle-aux-pane",
          params: { tabType: "fileView", uri: fileUri },
        },
        z.object({ isError: z.boolean().optional() }).passthrough()
      )
    } catch {
      // Host does not support toggle-aux-pane (e.g. global view).
    }
  }, [repo, selectedFile])

  const handleJumpToComment = useCallback(
    (comment: ReviewComment) => {
      if (!repo) return
      if (comment.filePath !== selectedFile) {
        void loadFile(repo.repoRoot, comment.filePath, diffTarget, baseRef).then(() => {
          setJumpToCommentId(comment.id)
        })
      } else {
        setJumpToCommentId(comment.id)
      }
    },
    [baseRef, diffTarget, loadFile, repo, selectedFile]
  )

  const showBasePicker = diffTarget === "merge-base" || diffTarget === "custom"

  return (
    <div className={`workbench ${ctrlHeld ? "ctrl-held" : ""} ${tsBusy ? "ts-busy" : ""}`}>
      <header className="topbar">
        <div className="topbar-left">
          <select
            className="select-ctrl"
            aria-label="Diff target"
            value={diffTarget}
            disabled={!repo || loadingState}
            onChange={e => {
              const next = e.target.value as DiffTarget
              setDiffTarget(next)
              void refreshState({ diffTarget: next, keepSelection: true })
            }}
          >
            {DIFF_TARGET_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          {showBasePicker && repo && (
            <select
              className="select-ctrl base-select"
              aria-label="Base branch or ref"
              value={baseRef}
              disabled={loadingState}
              onChange={e => {
                const next = e.target.value
                setBaseRef(next)
                void refreshState({ baseRef: next, keepSelection: true })
              }}
            >
              {!repo.branches.includes(baseRef) && <option value={baseRef}>{baseRef}</option>}
              {repo.branches.map(b => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="icon-btn"
            disabled={!repo || loadingState}
            onClick={() => {
              emitUiDebugRef.current("ui.refresh_click", {
                repoRoot: repo?.repoRoot ?? null,
                diffTarget,
                treeMode,
              })
              void refreshState({ keepSelection: true })
            }}
            title="Refresh git status and diff"
          >
            <RefreshCw size={14} className={loadingState ? "spin" : ""} />
          </button>

          <button
            type="button"
            className="icon-btn"
            disabled={!repo}
            onClick={() => {
              setSearchOpen(true)
              setSearchOpenToken(n => n + 1)
            }}
            title="Search across repository (Ctrl+Shift+F)"
            aria-label="Search across repository"
          >
            <Search size={14} />
          </button>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="repo-btn"
            onClick={openRepoPicker}
            title={repo ? `${repo.repoRoot} — Click to switch repository` : "Select git repository"}
          >
            <FolderGit2 size={14} className="git-folder-icon" />
            <span className="repo-name">{repo ? repo.name : "Select repo..."}</span>
            {repo && (
              <span className="branch-pill">
                <GitBranch size={11} />
                {repo.branch}
              </span>
            )}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setSidebarOpen(v => !v)}
            title={sidebarOpen ? "Hide file tree" : "Show file tree"}
          >
            {sidebarOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>
        </div>
      </header>

      {errorBanner && (
        <div className="banner-error">
          <span>{errorBanner}</span>
          <button type="button" className="btn-ghost btn-xs" onClick={() => setErrorBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {statusToast && <div className="toast-pill">{statusToast}</div>}

      <div className="workspace-body">
        {!repo && !loadingState ? (
          <div className="no-repo-screen">
            <FolderGit2 size={28} className="git-folder-icon" />
            <h2>Pick a Git Repository</h2>
            <p>
              Browse local changes, inspect full folder trees, switch diff targets, and batch single-line or multi-line
              comments directly into chat.
            </p>
            <button type="button" className="btn-primary" disabled={!connected} onClick={openRepoPicker}>
              Open Repository
            </button>
          </div>
        ) : (
          <>
            <DiffViewer
              file={fileView}
              loading={loadingFile || (loadingState && !fileView)}
              theme={theme}
              diffTarget={diffTarget}
              baseRef={baseRef}
              viewMode={viewMode}
              onViewModeChange={handleViewModeChange}
              comments={currentFileComments}
              supportsOpenWith={supportsOpenWith}
              fileManagerLabel={fileManagerLabel}
              onOpenExternal={action => {
                if (selectedFile) void handleOpenExternal(selectedFile, action)
              }}
              onCopyPath={handleCopyPath}
              onOpenLink={handleOpenLink}
              onNavigateFile={relPath => navigateToLocation(relPath, undefined, true)}
              onResolveAsset={handleResolveAsset}
              onLoadImageDiff={handleLoadImageDiff}
              onCopyText={handleCopyText}
              onOpenNativeFile={canSendMessage ? () => void handleOpenNativeFile() : undefined}
              canGoBack={canGoBack}
              canGoForward={canGoForward}
              onGoBack={handleGoBack}
              onGoForward={handleGoForward}
              onHoverSymbol={handleHoverSymbol}
              onCtrlClickSymbol={handleCtrlClickSymbol}
              onFindReferencesSymbol={handleFindReferencesSymbol}
              onAddComment={handleAddComment}
              onUpdateComment={handleUpdateComment}
              onDeleteComment={handleDeleteComment}
              jumpToCommentId={jumpToCommentId}
              onClearJump={() => setJumpToCommentId(null)}
              jumpToLine={jumpToLine}
              onClearJumpLine={() => setJumpToLine(null)}
            />

            {sidebarOpen && (
              <FileTree
                repoRoot={repo?.repoRoot ?? null}
                tree={tree}
                treeMode={treeMode}
                onTreeModeChange={mode => {
                  void refreshState({ treeMode: mode, keepSelection: true })
                }}
                compactFolders={compactFolders}
                onToggleCompactFolders={() => {
                  const next = !compactFolders
                  setCompactFolders(next)
                  void refreshState({ compactFolders: next, keepSelection: true })
                }}
                respectGitignore={respectGitignore}
                onToggleRespectGitignore={() => {
                  const next = !respectGitignore
                  setRespectGitignore(next)
                  // Showing gitignored files applies to the full tree; switch to All Files if currently on Changed.
                  const nextTreeMode: TreeMode = !next && treeMode === "changed" ? "all" : treeMode
                  if (nextTreeMode !== treeMode) setTreeMode(nextTreeMode)
                  void refreshState({
                    respectGitignore: next,
                    treeMode: nextTreeMode,
                    keepSelection: true,
                  })
                }}
                changedCount={changedFiles.length}
                selectedFile={selectedFile}
                onSelectFile={filePath => {
                  if (repo) {
                    if (treeMode === "changed") {
                      viewModeRef.current = lastDiffModeRef.current
                      setViewMode(lastDiffModeRef.current)
                    }
                    void loadFile(repo.repoRoot, filePath, diffTarget, baseRef)
                  }
                }}
                onRevealPath={relPath => void handleOpenExternal(relPath, "reveal-location")}
                onCopyPath={handleCopyPath}
                fileManagerLabel={fileManagerLabel}
                commentCountByFile={commentCountByFile}
              />
            )}
          </>
        )}
      </div>

      {repo && (
        <ReviewTray
          comments={comments}
          generalNote={generalNote}
          onGeneralNoteChange={setGeneralNote}
          canSendMessage={canSendMessage}
          canStageContext={canStageContext}
          stagedInChat={stagedInChat}
          onStageInChat={handleStageInChat}
          onClearStagedContext={handleClearStagedContext}
          onSubmitReview={handleSubmitReview}
          onCopyMarkdown={handleCopyMarkdown}
          onJumpToComment={handleJumpToComment}
          onDeleteComment={handleDeleteComment}
          onClearAll={handleClearComments}
        />
      )}

      <RepoPickerModal
        open={repoPickerOpen}
        onClose={() => setRepoPickerOpen(false)}
        recentRepos={recentRepos}
        chatWorkspaces={chatWorkspaces}
        worktrees={worktrees}
        currentRepoRoot={repo?.repoRoot ?? null}
        onSelectRepo={async repoPath => {
          setNavHistory([])
          setNavIndex(-1)
          await refreshState({ repoPath, treeMode: "auto", keepSelection: false })
        }}
        onBrowseDir={handleBrowseDir}
      />

      <PeekModal peek={peekModal} onClose={() => setPeekModal(null)} onNavigate={handlePeekNavigate} />

      <SearchModal
        open={searchOpen}
        repoRoot={repo?.repoRoot ?? null}
        respectGitignore={respectGitignore}
        searchState={globalSearchState}
        onSearchStateChange={setGlobalSearchState}
        openToken={searchOpenToken}
        onClose={() => setSearchOpen(false)}
        onSearch={handleGlobalSearch}
        onLoadPreview={handleLoadSearchPreview}
        onNavigate={handleSearchNavigate}
      />
    </div>
  )
}
