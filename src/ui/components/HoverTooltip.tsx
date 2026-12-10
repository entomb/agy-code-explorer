import React from 'react';
import { ArrowUpRight, SearchCode } from 'lucide-react';
import type { HoverResult } from '../../shared/types.js';
import { TokenLine } from './TokenLine.js';

interface HoverTooltipProps {
  hover: HoverResult;
  anchorRect: { top: number; bottom: number; left: number };
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onGoToDefinition: () => void;
  onFindReferences: () => void;
}

export const HoverTooltip: React.FC<HoverTooltipProps> = ({
  hover,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  onGoToDefinition,
  onFindReferences,
}) => {
  if (!hover.found) return null;

  // Keep ~18px of vertical clearance so the adjacent line stays unobstructed when moving between list items.
  const VERTICAL_GAP_PX = 18;
  const showBelow = anchorRect.top < 190;
  const maxWidth = 520;
  const left = Math.max(10, Math.min(anchorRect.left, window.innerWidth - maxWidth - 14));
  const style: React.CSSProperties = showBelow
    ? { top: anchorRect.bottom + VERTICAL_GAP_PX, left, maxWidth }
    : { bottom: window.innerHeight - anchorRect.top + VERTICAL_GAP_PX, left, maxWidth };

  return (
    <div className="ts-hover-card" style={style} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
      <div className="ts-hover-sig">
        {hover.displayTokens && hover.displayTokens.length > 0 ? (
          hover.displayTokens.map((lineTokens, idx) => (
            <div key={idx} className="ts-hover-sig-line">
              <TokenLine tokens={lineTokens} />
            </div>
          ))
        ) : (
          <code>{hover.displayText}</code>
        )}
      </div>

      {(hover.documentation || (hover.tags && hover.tags.length > 0)) && (
        <div className="ts-hover-docs">
          {hover.documentation && <p className="ts-hover-doc-p">{hover.documentation}</p>}
          {hover.tags && hover.tags.length > 0 && (
            <div className="ts-hover-tags">
              {hover.tags.map((tag, i) => (
                <div key={i} className="ts-hover-tag">
                  <span className="ts-tag-name">@{tag.name}</span>
                  {tag.text && <span>{tag.text}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="ts-hover-footer">
        <div className="ts-hover-actions">
          <button type="button" className="ts-hover-link" onClick={onGoToDefinition}>
            <ArrowUpRight size={12} />
            <span>Definition</span>
          </button>
          <button type="button" className="ts-hover-link" onClick={onFindReferences}>
            <SearchCode size={12} />
            <span>References</span>
          </button>
        </div>
        <span className="ts-hover-meta">{hover.tsconfigPath ? hover.tsconfigPath : 'Ctrl+Click'}</span>
      </div>
    </div>
  );
};
