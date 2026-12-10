import React from 'react';
import type { CompactToken, WordHighlight } from '../../shared/types.js';

export interface SearchHighlightRange {
  start: number;
  end: number;
  active?: boolean;
}

interface TokenSegment {
  text: string;
  light: string;
  dark: string;
  emphasized: boolean;
  startCol: number;
  isIdentifier: boolean;
  searchHit?: 'match' | 'active';
}

const IDENT_PART_RE = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const MODULE_LINE_RE = /\b(import|export|from|require)\b/;
const QUOTED_SPEC_RE = /(['"])([^'"\n]+)\1/g;

function sliceBySearchMatches(
  segments: TokenSegment[],
  searchMatches?: SearchHighlightRange[],
): TokenSegment[] {
  if (!searchMatches || searchMatches.length === 0) return segments;

  const out: TokenSegment[] = [];
  for (const seg of segments) {
    const segStart = seg.startCol;
    const segEnd = segStart + seg.text.length;
    let pos = segStart;

    for (const m of searchMatches) {
      if (m.end <= pos) continue;
      if (m.start >= segEnd) break;

      if (m.start > pos) {
        out.push({
          ...seg,
          text: seg.text.slice(pos - segStart, m.start - segStart),
          startCol: pos,
        });
        pos = m.start;
      }

      const overlapEnd = Math.min(segEnd, m.end);
      if (overlapEnd > pos) {
        out.push({
          ...seg,
          text: seg.text.slice(pos - segStart, overlapEnd - segStart),
          startCol: pos,
          searchHit: m.active ? 'active' : 'match',
        });
        pos = overlapEnd;
      }
    }

    if (pos < segEnd) {
      out.push({
        ...seg,
        text: seg.text.slice(pos - segStart),
        startCol: pos,
      });
    }
  }
  return out;
}

/**
 * Slices Shiki syntax tokens at intra-line word-diff highlight boundaries so
 * changed substrings get a subtle background pill without losing syntax color.
 */
export function splitTokensByHighlights(
  tokens: CompactToken[],
  highlights?: WordHighlight[],
  splitIdentifiers = false,
  searchMatches?: SearchHighlightRange[],
): TokenSegment[] {
  const baseSegments: Array<{
    text: string;
    light: string;
    dark: string;
    emphasized: boolean;
    startCol: number;
  }> = [];

  if (!highlights || highlights.length === 0) {
    let cursor = 0;
    for (const [text, light, dark] of tokens) {
      baseSegments.push({ text, light, dark, emphasized: false, startCol: cursor });
      cursor += text.length;
    }
  } else {
    let cursor = 0;
    for (const [text, light, dark] of tokens) {
      const tokStart = cursor;
      const tokEnd = cursor + text.length;
      cursor = tokEnd;

      let pos = tokStart;
      for (const h of highlights) {
        if (h.end <= pos) continue;
        if (h.start >= tokEnd) break;

        if (h.start > pos) {
          baseSegments.push({
            text: text.slice(pos - tokStart, h.start - tokStart),
            light,
            dark,
            emphasized: false,
            startCol: pos,
          });
          pos = h.start;
        }

        const overlapEnd = Math.min(tokEnd, h.end);
        if (overlapEnd > pos) {
          baseSegments.push({
            text: text.slice(pos - tokStart, overlapEnd - tokStart),
            light,
            dark,
            emphasized: true,
            startCol: pos,
          });
          pos = overlapEnd;
        }
      }

      if (pos < tokEnd) {
        baseSegments.push({
          text: text.slice(pos - tokStart, tokEnd - tokStart),
          light,
          dark,
          emphasized: false,
          startCol: pos,
        });
      }
    }
  }

  if (!splitIdentifiers) {
    return sliceBySearchMatches(
      baseSegments.map((s) => ({ ...s, isIdentifier: false })),
      searchMatches,
    );
  }

  // Detect quoted module specifiers on import/export/require lines so Ctrl+click follows files.
  const fullLineText = baseSegments.map((s) => s.text).join('');
  const importRanges: Array<{ start: number; end: number }> = [];
  if (MODULE_LINE_RE.test(fullLineText)) {
    QUOTED_SPEC_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = QUOTED_SPEC_RE.exec(fullLineText)) !== null) {
      importRanges.push({ start: m.index + 1, end: m.index + 1 + (m[2]?.length ?? 0) });
    }
  }

  const findImportRange = (col: number) => importRanges.find((r) => col >= r.start && col < r.end);

  // Split tokens on JS/TS identifier boundaries (and import specifier strings) so hover & Ctrl+click target exact symbols/paths.
  const fine: TokenSegment[] = [];
  for (const seg of baseSegments) {
    const segEnd = seg.startCol + seg.text.length;
    const overlappingImport = importRanges.find((r) => r.start < segEnd && r.end > seg.startCol);

    if (overlappingImport) {
      let pos = seg.startCol;
      for (const r of importRanges) {
        if (r.end <= pos) continue;
        if (r.start >= segEnd) break;
        if (r.start > pos) {
          fine.push({
            ...seg,
            text: seg.text.slice(pos - seg.startCol, r.start - seg.startCol),
            startCol: pos,
            isIdentifier: false,
          });
          pos = r.start;
        }
        const end = Math.min(segEnd, r.end);
        if (end > pos) {
          fine.push({
            ...seg,
            text: seg.text.slice(pos - seg.startCol, end - seg.startCol),
            startCol: r.start,
            isIdentifier: true,
          });
          pos = end;
        }
      }
      if (pos < segEnd) {
        fine.push({
          ...seg,
          text: seg.text.slice(pos - seg.startCol),
          startCol: pos,
          isIdentifier: false,
        });
      }
      continue;
    }

    IDENT_PART_RE.lastIndex = 0;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = IDENT_PART_RE.exec(seg.text)) !== null) {
      if (match.index > last) {
        fine.push({
          ...seg,
          text: seg.text.slice(last, match.index),
          startCol: seg.startCol + last,
          isIdentifier: false,
        });
      }
      const col = seg.startCol + match.index;
      fine.push({
        ...seg,
        text: match[0],
        startCol: findImportRange(col)?.start ?? col,
        isIdentifier: true,
      });
      last = match.index + match[0].length;
    }
    if (last < seg.text.length) {
      fine.push({
        ...seg,
        text: seg.text.slice(last),
        startCol: seg.startCol + last,
        isIdentifier: false,
      });
    }
  }

  return sliceBySearchMatches(fine, searchMatches);
}

interface TokenLineProps {
  tokens: CompactToken[];
  highlights?: WordHighlight[];
  highlightKind?: 'add' | 'del';
  interactiveLine?: number;
  searchMatches?: SearchHighlightRange[];
}

export const TokenLine: React.FC<TokenLineProps> = React.memo(
  ({ tokens, highlights, highlightKind, interactiveLine, searchMatches }) => {
    const isInteractive = interactiveLine !== undefined;
    const segments = splitTokensByHighlights(tokens, highlights, isInteractive, searchMatches);
    if (segments.length === 0 || (segments.length === 1 && segments[0]?.text === '')) {
      return <span className="code-empty">{'\u00A0'}</span>;
    }

    return (
      <>
        {segments.map((seg, i) => {
          const classes = ['shiki-tok'];
          if (seg.emphasized) {
            classes.push(highlightKind === 'add' ? 'word-add' : 'word-del');
          }
          if (seg.isIdentifier) {
            classes.push('ts-ident');
          }
          if (seg.searchHit === 'active') {
            classes.push('search-hit-active');
          } else if (seg.searchHit === 'match') {
            classes.push('search-hit');
          }

          return (
            <span
              key={i}
              className={classes.join(' ')}
              data-ident={seg.isIdentifier ? '1' : undefined}
              data-line={seg.isIdentifier ? interactiveLine : undefined}
              data-col={seg.isIdentifier ? seg.startCol : undefined}
              style={
                {
                  '--shiki-light': seg.light,
                  '--shiki-dark': seg.dark,
                } as React.CSSProperties
              }
            >
              {seg.text}
            </span>
          );
        })}
      </>
    );
  },
);
