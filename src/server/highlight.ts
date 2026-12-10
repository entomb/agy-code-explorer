import path from 'node:path';
import { createHighlighter, bundledLanguages, type BundledLanguage, type Highlighter } from 'shiki';
import type { CompactToken } from '../shared/types.js';

const LIGHT_THEME = 'github-light';
const DARK_THEME = 'github-dark-default';
const FALLBACK_LIGHT = '#24292f';
const FALLBACK_DARK = '#e6edf3';

const EXT_TO_LANG: Record<string, BundledLanguage> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.md': 'markdown',
  '.mdx': 'mdx',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
  '.rb': 'ruby',
  '.php': 'php',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.fish': 'fish',
  '.ps1': 'powershell',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.xml': 'xml',
  '.svg': 'xml',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.astro': 'astro',
  '.tf': 'terraform',
  '.tfvars': 'terraform',
  '.proto': 'proto',
  '.lua': 'lua',
  '.r': 'r',
  '.dart': 'dart',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.erl': 'erlang',
  '.hs': 'haskell',
  '.nix': 'nix',
  '.prisma': 'prisma',
  '.diff': 'diff',
  '.patch': 'diff',
};

const BASENAME_TO_LANG: Record<string, BundledLanguage> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  'cmakelists.txt': 'cmake',
  '.gitignore': 'ini',
  '.env': 'dotenv',
  '.env.example': 'dotenv',
  '.env.local': 'dotenv',
};

/**
 * Lazy-loading dual-theme Shiki syntax highlighter running on the Node MCP server.
 * Produces compact `[text, lightHex, darkHex]` token tuples per line so the browser
 * iframe needs zero WASM or bundled grammars and switches themes instantaneously.
 */
export class HighlighterService {
  private highlighterPromise: Promise<Highlighter> | null = null;
  private loadedLangs = new Set<string>();

  private async getHighlighter(): Promise<Highlighter> {
    if (!this.highlighterPromise) {
      this.highlighterPromise = createHighlighter({
        themes: [LIGHT_THEME, DARK_THEME],
        langs: [],
      });
    }
    return this.highlighterPromise;
  }

  detectLanguage(filePath: string): string {
    const base = path.basename(filePath).toLowerCase();
    const byBase = BASENAME_TO_LANG[base];
    if (byBase) return byBase;

    const ext = path.extname(base);
    const byExt = EXT_TO_LANG[ext];
    if (byExt) return byExt;

    if (base.endsWith('.d.ts')) return 'typescript';
    if (base.startsWith('.env.')) return 'dotenv';
    return 'text';
  }

  async highlightLines(content: string, language: string): Promise<CompactToken[][]> {
    const normalized = content.replace(/\r\n/g, '\n');
    const rawLines = normalized.split('\n');
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    if (rawLines.length === 0) return [];

    if (language === 'text' || !(language in bundledLanguages)) {
      return rawLines.map((line) => [[line, FALLBACK_LIGHT, FALLBACK_DARK]]);
    }

    try {
      const highlighter = await this.getHighlighter();
      if (!this.loadedLangs.has(language)) {
        await highlighter.loadLanguage(language as BundledLanguage);
        this.loadedLangs.add(language);
      }

      const trimmedContent = rawLines.join('\n');
      const lightResult = highlighter.codeToTokens(trimmedContent, {
        lang: language as BundledLanguage,
        theme: LIGHT_THEME,
      });
      const darkResult = highlighter.codeToTokens(trimmedContent, {
        lang: language as BundledLanguage,
        theme: DARK_THEME,
      });

      return rawLines.map((rawLine, lineIdx) => {
        const lTokens = lightResult.tokens[lineIdx] ?? [];
        const dTokens = darkResult.tokens[lineIdx] ?? [];

        if (lTokens.length === 0) {
          return [[rawLine, FALLBACK_LIGHT, FALLBACK_DARK]];
        }

        // Fast path: identical token boundaries between light and dark themes (almost always true).
        if (lTokens.length === dTokens.length && lTokens.every((t, i) => t.content === dTokens[i]?.content)) {
          return lTokens.map((t, i) => [
            t.content,
            t.color ?? FALLBACK_LIGHT,
            dTokens[i]?.color ?? FALLBACK_DARK,
          ]);
        }

        // Fallback: align by character offset if grammar theme splits differ.
        const dColorByChar: string[] = [];
        for (const dt of dTokens) {
          const color = dt.color ?? FALLBACK_DARK;
          for (let c = 0; c < dt.content.length; c++) {
            dColorByChar.push(color);
          }
        }

        let offset = 0;
        return lTokens.map((lt) => {
          const darkColor = dColorByChar[offset] ?? FALLBACK_DARK;
          offset += lt.content.length;
          return [lt.content, lt.color ?? FALLBACK_LIGHT, darkColor];
        });
      });
    } catch {
      return rawLines.map((line) => [[line, FALLBACK_LIGHT, FALLBACK_DARK]]);
    }
  }
}
