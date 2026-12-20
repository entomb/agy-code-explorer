import type { PreviewKind } from "./preview.js"

export type { PreviewKind }

export type DiffTarget = "uncommitted" | "last-turn" | "merge-base" | "local-vs-remote" | "last-commit" | "custom"

export type FileStatus = "M" | "A" | "D" | "R" | "?"

export type TreeMode = "changed" | "all"

export type ViewMode = "split" | "unified" | "file" | "preview"

export interface ChangedFile {
  path: string
  oldPath?: string
  status: FileStatus
  additions: number
  deletions: number
  binary?: boolean
}

export interface FileTreeDirNode {
  kind: "dir"
  name: string
  path: string
  children: FileTreeNode[]
  changedCount: number
  additions: number
  deletions: number
  ignored?: boolean
}

export interface FileTreeFileNode {
  kind: "file"
  name: string
  path: string
  oldPath?: string
  status?: FileStatus
  additions?: number
  deletions?: number
  ignored?: boolean
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode

/** Compact syntax token tuple: [text, lightColor, darkColor]. */
export type CompactToken = [text: string, light: string, dark: string]

export interface WordHighlight {
  start: number
  end: number
}

export interface DiffLine {
  lineNumber: number
  text: string
  tokens: CompactToken[]
  highlights?: WordHighlight[]
}

export type SplitRow =
  | { kind: "context"; oldLine: DiffLine; newLine: DiffLine }
  | { kind: "add"; newLine: DiffLine }
  | { kind: "delete"; oldLine: DiffLine }
  | { kind: "modify"; oldLine: DiffLine; newLine: DiffLine }

export interface FileViewData {
  filePath: string
  oldPath?: string
  status?: FileStatus
  language: string
  previewKind?: PreviewKind
  binary?: boolean
  tooLarge?: boolean
  message?: string
  additions: number
  deletions: number
  hasDiff: boolean
  splitRows: SplitRow[]
  currentLines: DiffLine[]
}

export interface AssetResult {
  ok: boolean
  dataUri?: string
  mimeType?: string
  byteSize?: number
  error?: string
}

export interface ImageDiffSide {
  dataUri: string
  mimeType: string
  byteSize: number
  path: string
}

export interface ImageDiffResult {
  ok: boolean
  status?: FileStatus
  oldImage: ImageDiffSide | null
  newImage: ImageDiffSide | null
  error?: string
}

export interface ReviewComment {
  id: string
  repoRoot: string
  filePath: string
  side: "new" | "old" | "file"
  startLine: number
  endLine: number
  codeSnippet: string
  body: string
  createdAt: string
}

export interface RepoInfo {
  repoRoot: string
  name: string
  branch: string
  defaultBase: string
  upstream: string | null
  branches: string[]
}

export interface GitWorktreeInfo {
  path: string
  branch: string | null
  head: string
  isMain: boolean
  isCurrent: boolean
  isBare?: boolean
  isDetached?: boolean
}

export interface DirectoryEntry {
  name: string
  path: string
  isGitRepo: boolean
}

export interface DirectoryBrowseResult {
  currentPath: string
  parentPath: string | null
  homePath: string
  isGitRepo: boolean
  entries: DirectoryEntry[]
}

export interface ReviewInitResult {
  repo: RepoInfo | null
  recentRepos: string[]
  chatWorkspaces: string[]
  worktrees: GitWorktreeInfo[]
  diffTarget: DiffTarget
  baseRef: string
  treeMode: TreeMode
  compactFolders: boolean
  respectGitignore: boolean
  supportsOpenWith: boolean
  fileManagerLabel: string
  turnSnapshotAt?: string
  changedFiles: ChangedFile[]
  tree: FileTreeNode[]
  comments: ReviewComment[]
  initialFilePath?: string
  error?: string
}

export interface HoverResult {
  found: boolean
  displayText?: string
  displayTokens?: CompactToken[][]
  documentation?: string
  tags?: Array<{ name: string; text: string }>
  kind?: string
  startCol?: number
  endCol?: number
  tsconfigPath?: string
}

export interface PeekSnippetLine {
  lineNumber: number
  text: string
  tokens: CompactToken[]
  isTarget: boolean
}

export interface PeekLocation {
  filePath: string
  displayPath: string
  isExternal: boolean
  isDefinition: boolean
  line: number
  col: number
  endCol: number
  lineText: string
  previewLines: PeekSnippetLine[]
}

export type CtrlClickResult =
  | { kind: "none" }
  | {
      kind: "navigate"
      symbolName: string
      target: { filePath: string; line: number; col: number }
    }
  | {
      kind: "peek-definition"
      symbolName: string
      locations: PeekLocation[]
    }
  | {
      kind: "peek-references"
      symbolName: string
      locations: PeekLocation[]
    }

export interface ReferencesResult {
  symbolName: string
  locations: PeekLocation[]
}

export interface SearchSubmatch {
  start: number
  end: number
}

export interface SearchMatch {
  filePath: string
  line: number
  col: number
  endCol: number
  lineText: string
  submatches: SearchSubmatch[]
}

export interface SearchResponse {
  matches: SearchMatch[]
  fileCount: number
  truncated: boolean
  initialPreview?: PeekSnippetLine[]
  error?: string
}

export interface SearchPreviewResponse {
  previewLines: PeekSnippetLine[]
}
