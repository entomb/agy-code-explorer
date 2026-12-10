import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import type { PeekSnippetLine, SearchMatch, SearchResponse, SearchSubmatch } from '../../shared/types.js';
import { FileIcon } from './FileIcon.js';
import { TokenLine } from './TokenLine.js';

export interface GlobalSearchOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

interface SearchModalProps {
  open: boolean;
  repoRoot: string | null;
  respectGitignore: boolean;
  searchState: GlobalSearchOptions;
  onSearchStateChange: (next: GlobalSearchOptions) => void;
  openToken: number;
  onClose: () => void;
  onSearch: (opts: GlobalSearchOptions) => Promise<SearchResponse>;
  onLoadPreview: (filePath: string, line: number) => Promise<PeekSnippetLine[]>;
  onNavigate: (match: SearchMatch, opts: GlobalSearchOptions) => void;
}

function renderTrimmedSnippet(lineText: string, submatches: SearchSubmatch[]) {
  const leading = lineText.length - lineText.trimStart().length;
  const trimmed = lineText.trimStart();
  if (!submatches.length) return trimmed;

  const parts: React.ReactNode[] = [];
  let cursor = 0;

  for (let i = 0; i < submatches.length; i++) {
    const sm = submatches[i]!;
    const s = Math.max(0, sm.start - leading);
    const e = Math.max(s, Math.min(trimmed.length, sm.end - leading));
    if (s > cursor) {
      parts.push(trimmed.slice(cursor, s));
    }
    if (e > s) {
      parts.push(
        <mark key={i} className="search-list-mark">
          {trimmed.slice(s, e)}
        </mark>,
      );
    }
    cursor = Math.max(cursor, e);
  }
  if (cursor < trimmed.length) {
    parts.push(trimmed.slice(cursor));
  }
  return parts;
}

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  repoRoot,
  respectGitignore,
  searchState,
  onSearchStateChange,
  openToken,
  onClose,
  onSearch,
  onLoadPreview,
  onNavigate,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(0);
  const previewCacheRef = useRef<Map<string, PeekSnippetLine[]>>(new Map());

  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [fileCount, setFileCount] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [previewLines, setPreviewLines] = useState<PeekSnippetLine[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Clear cached results and previews when switching repositories.
  useEffect(() => {
    previewCacheRef.current.clear();
    setMatches([]);
    setFileCount(0);
    setTruncated(false);
    setActiveIdx(0);
    setPreviewLines([]);
    setSearchError(null);
  }, [repoRoot]);

  // Focus & select input each time the modal opens.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 10);
    return () => window.clearTimeout(t);
  }, [open, openToken]);

  // Debounced global search whenever query or search options change while open.
  useEffect(() => {
    if (!open || !repoRoot) return;
    const q = searchState.query;
    if (!q.trim()) {
      setMatches([]);
      setFileCount(0);
      setTruncated(false);
      setSearchError(null);
      setPreviewLines([]);
      setActiveIdx(0);
      setSearching(false);
      return;
    }

    const reqId = ++seqRef.current;
    const queryOpts: GlobalSearchOptions = {
      query: searchState.query,
      caseSensitive: searchState.caseSensitive,
      wholeWord: searchState.wholeWord,
      regex: searchState.regex,
    };
    setSearching(true);
    const timer = window.setTimeout(() => {
      void onSearch(queryOpts)
        .then((res) => {
          if (seqRef.current !== reqId) return;
          setSearching(false);
          setSearchError(res.error ?? null);
          setMatches(res.matches);
          setFileCount(res.fileCount);
          setTruncated(res.truncated);
          setActiveIdx(0);
          if (res.matches[0] && res.initialPreview) {
            const first = res.matches[0];
            previewCacheRef.current.set(`${first.filePath}:${first.line}`, res.initialPreview);
            setPreviewLines(res.initialPreview);
          } else {
            setPreviewLines([]);
          }
        })
        .catch((err) => {
          if (seqRef.current !== reqId) return;
          setSearching(false);
          setSearchError(err instanceof Error ? err.message : String(err));
        });
    }, 170);

    return () => window.clearTimeout(timer);
  }, [
    open,
    repoRoot,
    respectGitignore,
    searchState.query,
    searchState.caseSensitive,
    searchState.wholeWord,
    searchState.regex,
    onSearch,
  ]);

  const activeMatch = matches[activeIdx];

  // Fetch ±8-line Shiki preview lazily when moving across matches.
  useEffect(() => {
    if (!open || !activeMatch) {
      setPreviewLines([]);
      return;
    }

    const key = `${activeMatch.filePath}:${activeMatch.line}`;
    const cached = previewCacheRef.current.get(key);
    if (cached) {
      setPreviewLines(cached);
      setLoadingPreview(false);
      return;
    }

    let cancelled = false;
    setLoadingPreview(true);
    void onLoadPreview(activeMatch.filePath, activeMatch.line)
      .then((lines) => {
        if (cancelled) return;
        if (previewCacheRef.current.size > 120) previewCacheRef.current.clear();
        previewCacheRef.current.set(key, lines);
        setPreviewLines(lines);
        setLoadingPreview(false);
      })
      .catch(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeMatch, onLoadPreview, open]);

  // Keep active result visible when arrowing through the list.
  useEffect(() => {
    if (!open) return;
    const item = listRef.current?.querySelector(`[data-search-idx="${activeIdx}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  // Keyboard navigation works smoothly even while focus stays in the search input.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        if (matches.length > 0) {
          e.preventDefault();
          setActiveIdx((i) => Math.min(matches.length - 1, i + 1));
        }
      } else if (e.key === 'ArrowUp') {
        if (matches.length > 0) {
          e.preventDefault();
          setActiveIdx((i) => Math.max(0, i - 1));
        }
      } else if (e.key === 'Enter' && activeMatch) {
        e.preventDefault();
        onNavigate(activeMatch, searchState);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMatch, matches.length, onClose, onNavigate, open, searchState]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="peek-modal search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search-modal-bar">
          <Search size={15} className="search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="search-modal-input"
            value={searchState.query}
            onChange={(e) => onSearchStateChange({ ...searchState, query: e.target.value })}
            placeholder="Search across repository... (↑/↓ preview, Enter to jump)"
            aria-label="Global repository search"
          />

          <div className="search-toggles">
            <button
              type="button"
              className={`search-toggle-btn ${searchState.caseSensitive ? 'active' : ''}`}
              title="Match Case"
              onClick={() =>
                onSearchStateChange({ ...searchState, caseSensitive: !searchState.caseSensitive })
              }
            >
              Aa
            </button>
            <button
              type="button"
              className={`search-toggle-btn ${searchState.wholeWord ? 'active' : ''}`}
              title="Match Whole Word"
              onClick={() => onSearchStateChange({ ...searchState, wholeWord: !searchState.wholeWord })}
            >
              ab
            </button>
            <button
              type="button"
              className={`search-toggle-btn ${searchState.regex ? 'active' : ''}`}
              title="Use Regular Expression"
              onClick={() => onSearchStateChange({ ...searchState, regex: !searchState.regex })}
            >
              .*
            </button>
          </div>

          <span className="peek-count">
            {searching
              ? 'Searching...'
              : searchState.query.trim()
                ? `${matches.length}${truncated ? '+' : ''} match${matches.length === 1 ? '' : 'es'} · ${fileCount} file${fileCount === 1 ? '' : 's'}`
                : 'Ctrl+Shift+F'}
          </span>

          <button type="button" className="icon-btn-tiny" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {searchError && <div className="modal-error">{searchError}</div>}

        <div className="peek-body">
          <div className="peek-list" ref={listRef}>
            {!searchState.query.trim() ? (
              <div className="tree-empty">
                Type to search files in this repo. Select text before pressing Ctrl+Shift+F to pre-fill.
              </div>
            ) : matches.length === 0 && !searching ? (
              <div className="tree-empty">No matches found.</div>
            ) : (
              matches.map((m, idx) => {
                const baseName = m.filePath.split('/').pop() ?? m.filePath;
                const dirPart = m.filePath.includes('/')
                  ? m.filePath.slice(0, m.filePath.lastIndexOf('/'))
                  : '';

                return (
                  <button
                    key={`${m.filePath}:${m.line}:${idx}`}
                    data-search-idx={idx}
                    type="button"
                    className={`peek-item ${idx === activeIdx ? 'active' : ''}`}
                    onClick={() => setActiveIdx(idx)}
                    onDoubleClick={() => onNavigate(m, searchState)}
                  >
                    <div className="peek-item-top">
                      <FileIcon name={baseName} size={13} />
                      <span className="peek-item-file">
                        {baseName}
                        <span className="peek-item-line">:{m.line}</span>
                      </span>
                    </div>
                    {dirPart && <div className="peek-item-dir">{dirPart}</div>}
                    <div className="peek-item-code">{renderTrimmedSnippet(m.lineText, m.submatches)}</div>
                  </button>
                );
              })
            )}
          </div>

          <div className="peek-preview">
            {activeMatch ? (
              <>
                <div className="peek-preview-bar">
                  <span className="peek-preview-path" title={activeMatch.filePath}>
                    {activeMatch.filePath}:{activeMatch.line}
                  </span>
                  <button
                    type="button"
                    className="btn-primary btn-xs"
                    onClick={() => onNavigate(activeMatch, searchState)}
                  >
                    <ArrowUpRight size={12} />
                    <span>Go to file</span>
                  </button>
                </div>

                <div className="peek-code-scroll">
                  {loadingPreview && previewLines.length === 0 ? (
                    <div className="tree-empty">Loading preview...</div>
                  ) : (
                    <div className="code-table">
                      {previewLines.map((ln) => (
                        <div
                          key={ln.lineNumber}
                          className={`code-row ${ln.isTarget ? 'peek-target-line' : ''}`}
                        >
                          <div className="gutter-num">{ln.lineNumber}</div>
                          <div className="code-cell">
                            <TokenLine
                              tokens={ln.tokens}
                              searchMatches={
                                ln.isTarget
                                  ? activeMatch.submatches.map((s) => ({
                                      start: s.start,
                                      end: s.end,
                                      active: true,
                                    }))
                                  : undefined
                              }
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="tree-empty">Select a match to preview surrounding code.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
