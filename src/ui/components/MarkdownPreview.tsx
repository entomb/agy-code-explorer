import React, { useMemo } from 'react';
import { marked } from 'marked';

interface MarkdownPreviewProps {
  content: string;
  onOpenLink?: (url: string) => void;
}

/**
 * Strips potentially active HTML tags and event handlers before rendering Markdown preview.
 */
function sanitizeMarkdownHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const forbidden = doc.querySelectorAll('script, style, iframe, object, embed, form, meta, link');
  for (const el of forbidden) {
    el.remove();
  }

  const allEls = doc.body.querySelectorAll('*');
  for (const el of allEls) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (
        (name === 'href' || name === 'src') &&
        (val.startsWith('javascript:') || val.startsWith('vbscript:'))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  return doc.body.innerHTML;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = React.memo(({ content, onOpenLink }) => {
  const renderedHtml = useMemo(() => {
    const raw = marked.parse(content, { gfm: true, breaks: false, async: false });
    return sanitizeMarkdownHtml(typeof raw === 'string' ? raw : '');
  }, [content]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement | null)?.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href');
    if (!href) return;
    if (href.startsWith('http://') || href.startsWith('https://')) {
      e.preventDefault();
      onOpenLink?.(href);
    }
  };

  if (!content.trim()) {
    return <div className="empty-state">Markdown file is empty.</div>;
  }

  return (
    <article
      className="md-preview"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
});
