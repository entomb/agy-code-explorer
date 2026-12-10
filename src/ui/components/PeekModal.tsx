import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Lock, X } from 'lucide-react';
import type { PeekLocation } from '../../shared/types.js';
import { FileIcon } from './FileIcon.js';
import { TokenLine } from './TokenLine.js';

export interface PeekModalState {
  mode: 'definition' | 'references';
  symbolName: string;
  locations: PeekLocation[];
}

interface PeekModalProps {
  peek: PeekModalState | null;
  onClose: () => void;
  onNavigate: (loc: PeekLocation) => void;
}

export const PeekModal: React.FC<PeekModalProps> = ({ peek, onClose, onNavigate }) => {
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    setActiveIdx(0);
  }, [peek]);

  useEffect(() => {
    if (!peek) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(peek.locations.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        const selected = peek.locations[activeIdx];
        if (selected && !selected.isExternal) {
          e.preventDefault();
          onNavigate(selected);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIdx, onClose, onNavigate, peek]);

  if (!peek) return null;

  const active = peek.locations[activeIdx] ?? peek.locations[0];
  const fileCount = new Set(peek.locations.map((l) => l.displayPath)).size;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="peek-modal" onClick={(e) => e.stopPropagation()}>
        <div className="peek-header">
          <div className="peek-header-left">
            <span className="peek-mode-badge">
              {peek.mode === 'definition' ? 'Definition' : 'References'}
            </span>
            <span className="peek-symbol">{peek.symbolName}</span>
            <span className="peek-count">
              {peek.locations.length} result{peek.locations.length === 1 ? '' : 's'} · {fileCount} file
              {fileCount === 1 ? '' : 's'}
            </span>
          </div>
          <button type="button" className="icon-btn-tiny" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="peek-body">
          <div className="peek-list">
            {peek.locations.map((loc, idx) => {
              const baseName = loc.displayPath.split('/').pop() ?? loc.displayPath;
              const dirPart = loc.displayPath.includes('/')
                ? loc.displayPath.slice(0, loc.displayPath.lastIndexOf('/'))
                : '';

              return (
                <button
                  key={`${loc.filePath}:${loc.line}:${loc.col}:${idx}`}
                  type="button"
                  className={`peek-item ${idx === activeIdx ? 'active' : ''}`}
                  onClick={() => setActiveIdx(idx)}
                  onDoubleClick={() => {
                    if (!loc.isExternal) onNavigate(loc);
                  }}
                >
                  <div className="peek-item-top">
                    <FileIcon name={baseName} size={13} />
                    <span className="peek-item-file">
                      {baseName}
                      <span className="peek-item-line">:{loc.line}</span>
                    </span>
                    {loc.isDefinition && <span className="peek-tag def">def</span>}
                    {loc.isExternal && <span className="peek-tag ext">pkg</span>}
                  </div>
                  {dirPart && <div className="peek-item-dir">{dirPart}</div>}
                  <div className="peek-item-code">{loc.lineText}</div>
                </button>
              );
            })}
          </div>

          <div className="peek-preview">
            {active ? (
              <>
                <div className="peek-preview-bar">
                  <span className="peek-preview-path" title={active.displayPath}>
                    {active.displayPath}:{active.line}
                  </span>
                  {active.isExternal ? (
                    <span className="peek-ext-note">
                      <Lock size={11} />
                      External package (read-only peek)
                    </span>
                  ) : (
                    <button type="button" className="btn-primary btn-xs" onClick={() => onNavigate(active)}>
                      <ArrowUpRight size={12} />
                      <span>Go to file</span>
                    </button>
                  )}
                </div>

                <div className="peek-code-scroll">
                  <div className="code-table">
                    {active.previewLines.map((ln) => (
                      <div
                        key={ln.lineNumber}
                        className={`code-row ${ln.isTarget ? 'peek-target-line' : ''}`}
                      >
                        <div className="gutter-num">{ln.lineNumber}</div>
                        <div className="code-cell">
                          <TokenLine tokens={ln.tokens} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="tree-empty">No preview available.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
