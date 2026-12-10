import type { DiffTarget, ReviewComment } from './types.js';

const TARGET_LABELS: Record<DiffTarget, string> = {
  uncommitted: 'Working tree vs HEAD',
  'last-turn': 'Last Turn',
  'merge-base': 'Merge-base vs Base branch',
  'local-vs-remote': 'Local vs Upstream',
  'last-commit': 'Last commit (HEAD~1..HEAD)',
  custom: 'Custom ref comparison',
};

/**
 * Formats accumulated review comments into structured Markdown suitable for
 * sending directly into the agent chat or attaching as model context.
 */
export function formatReviewMarkdown(
  comments: ReviewComment[],
  options?: {
    repoName?: string;
    branch?: string;
    diffTarget?: DiffTarget;
    baseRef?: string;
    generalNote?: string;
  },
): string {
  if (comments.length === 0 && !options?.generalNote?.trim()) {
    return '';
  }

  const lines: string[] = [];
  const headerParts: string[] = ['## Code Review Feedback'];
  if (options?.repoName) {
    const branchInfo = options.branch ? ` (${options.branch})` : '';
    headerParts.push(`— ${options.repoName}${branchInfo}`);
  }
  lines.push(headerParts.join(' '));

  if (options?.diffTarget) {
    const targetText =
      options.diffTarget === 'merge-base' || options.diffTarget === 'custom'
        ? `${TARGET_LABELS[options.diffTarget]} (\`${options.baseRef || 'main'}\`)`
        : TARGET_LABELS[options.diffTarget];
    lines.push(`Diff scope: ${targetText}`);
  }

  if (options?.generalNote?.trim()) {
    lines.push('', '### Summary', options.generalNote.trim());
  }

  // Group comments by filePath preserving first-seen order, sorted by startLine inside each file.
  const byFile = new Map<string, ReviewComment[]>();
  for (const comment of comments) {
    const list = byFile.get(comment.filePath) ?? [];
    list.push(comment);
    byFile.set(comment.filePath, list);
  }

  for (const [filePath, fileComments] of byFile) {
    const sorted = fileComments.toSorted((a, b) => a.startLine - b.startLine);
    lines.push('', `### \`${filePath}\``);

    for (const comment of sorted) {
      const range =
        comment.startLine === comment.endLine
          ? `L${comment.startLine}`
          : `L${comment.startLine}-L${comment.endLine}`;
      const sideLabel = comment.side === 'old' ? ' (removed/base)' : '';
      lines.push('', `**${range}${sideLabel}**`);

      if (comment.codeSnippet.trim()) {
        const snippetLines = comment.codeSnippet.split('\n').slice(0, 16);
        lines.push('```', ...snippetLines, '```');
      }

      lines.push(comment.body.trim());
    }
  }

  lines.push('', 'Please address the review comments above.');
  return lines.join('\n');
}
