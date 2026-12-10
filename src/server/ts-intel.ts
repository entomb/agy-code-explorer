import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import bundledTs from 'typescript';
import type ts from 'typescript';
import type {
  CtrlClickResult,
  HoverResult,
  PeekLocation,
  PeekSnippetLine,
  ReferencesResult,
} from '../shared/types.js';
import type { HighlighterService } from './highlight.js';

type TsModule = typeof ts;

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts']);

const MAX_CACHED_PROJECTS = 4;
const IDLE_EVICT_MS = 8 * 60 * 1000;
const PEEK_CONTEXT_LINES = 8;
const MAX_REFERENCES = 80;

interface CachedProject {
  key: string;
  repoRoot: string;
  tsconfigPath: string | null;
  tsMod: TsModule;
  service: ts.LanguageService;
  scriptFiles: Set<string>;
  fileVersions: Map<string, string>;
  lastUsed: number;
}

export function isTsSupportedFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.d.ts')) return true;
  return TS_EXTENSIONS.has(path.extname(lower));
}

function isExternalPath(repoRoot: string, absFile: string): boolean {
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedFile = path.resolve(absFile);
  if (!resolvedFile.startsWith(resolvedRoot + path.sep)) return true;
  const rel = path.relative(resolvedRoot, resolvedFile);
  return rel.split(path.sep).includes('node_modules');
}

function formatDisplayPath(
  repoRoot: string,
  absFile: string,
): {
  filePath: string;
  displayPath: string;
  isExternal: boolean;
} {
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedFile = path.resolve(absFile);
  const external = isExternalPath(resolvedRoot, resolvedFile);

  if (!external) {
    const rel = path.relative(resolvedRoot, resolvedFile).split(path.sep).join('/');
    return { filePath: rel, displayPath: rel, isExternal: false };
  }

  // Trim noisy absolute prefixes for node_modules or bundled TypeScript lib files.
  const nmIdx = resolvedFile.lastIndexOf(`${path.sep}node_modules${path.sep}`);
  if (nmIdx >= 0) {
    const short = resolvedFile
      .slice(nmIdx + 1)
      .split(path.sep)
      .join('/');
    return { filePath: resolvedFile, displayPath: short, isExternal: true };
  }

  const base = path.basename(resolvedFile);
  return {
    filePath: resolvedFile,
    displayPath: base.startsWith('lib.') ? `typescript/lib/${base}` : resolvedFile,
    isExternal: true,
  };
}

/**
 * Manages cached TypeScript LanguageService instances keyed by resolved tsconfig.json,
 * supporting monorepos, solution-style project references, and repo-local TS versions.
 */
export class TsIntelService {
  private readonly projects = new Map<string, CachedProject>();
  private readonly highlighter: HighlighterService;

  constructor(highlighter: HighlighterService) {
    this.highlighter = highlighter;
  }

  /**
   * Resolves the target repository's installed `typescript` package when present,
   * falling back to the plugin's bundled TypeScript version.
   */
  private loadTsForDir(startDir: string, repoRoot: string): TsModule {
    let dir = path.resolve(startDir);
    const root = path.resolve(repoRoot);
    while (true) {
      const candidate = path.join(dir, 'node_modules', 'typescript', 'lib', 'typescript.js');
      if (fs.existsSync(candidate)) {
        try {
          const req = createRequire(candidate);
          const loaded = req(candidate) as Partial<TsModule>;
          if (typeof loaded?.createLanguageService === 'function') {
            return loaded as TsModule;
          }
        } catch {
          // Fall back to bundled TypeScript on load failure.
        }
      }
      if (dir === root || path.dirname(dir) === dir) break;
      dir = path.dirname(dir);
    }
    return bundledTs;
  }

  /**
   * Walks upward from `absFile` to `repoRoot` to find the governing `tsconfig.json`
   * (including solution-style `references` and sibling `tsconfig.*.json` configs).
   */
  resolveTsConfigForFile(
    repoRoot: string,
    absFile: string,
    tsMod: TsModule = bundledTs,
  ): { tsconfigPath: string | null; parsed: ts.ParsedCommandLine | null } {
    const resolvedRoot = path.resolve(repoRoot);
    const normalizedTarget = path.resolve(absFile);

    const parseHost: ts.ParseConfigHost = {
      useCaseSensitiveFileNames: tsMod.sys.useCaseSensitiveFileNames,
      readDirectory: tsMod.sys.readDirectory,
      fileExists: tsMod.sys.fileExists,
      readFile: tsMod.sys.readFile,
    };

    const tryParseConfig = (configPath: string): ts.ParsedCommandLine | null => {
      try {
        const read = tsMod.readConfigFile(configPath, tsMod.sys.readFile);
        if (read.error || !read.config) return null;
        return tsMod.parseJsonConfigFileContent(
          read.config,
          parseHost,
          path.dirname(configPath),
          undefined,
          configPath,
        );
      } catch {
        return null;
      }
    };

    const containsFile = (parsed: ts.ParsedCommandLine): boolean =>
      parsed.fileNames.some((f) => path.resolve(f) === normalizedTarget);

    let dir = path.dirname(normalizedTarget);
    let fallback: { tsconfigPath: string; parsed: ts.ParsedCommandLine } | null = null;

    while (true) {
      for (const configName of ['tsconfig.json', 'jsconfig.json']) {
        const candidatePath = path.join(dir, configName);
        if (!fs.existsSync(candidatePath)) continue;

        const parsed = tryParseConfig(candidatePath);
        if (!parsed) continue;

        if (containsFile(parsed)) {
          return { tsconfigPath: candidatePath, parsed };
        }

        // Solution-style tsconfig (`files: []` + `references: [...]`): inspect referenced configs.
        if (parsed.projectReferences && parsed.projectReferences.length > 0) {
          for (const ref of parsed.projectReferences) {
            const refCandidate = ref.path.endsWith('.json') ? ref.path : path.join(ref.path, 'tsconfig.json');
            if (!fs.existsSync(refCandidate)) continue;
            const refParsed = tryParseConfig(refCandidate);
            if (refParsed && containsFile(refParsed)) {
              return { tsconfigPath: refCandidate, parsed: refParsed };
            }
          }
        }

        // Also check sibling `tsconfig.*.json` (e.g. tsconfig.server.json, tsconfig.app.json).
        try {
          const siblings = fs
            .readdirSync(dir)
            .filter((name) => /^tsconfig\..+\.json$/i.test(name))
            .toSorted();
          for (const sib of siblings) {
            const sibPath = path.join(dir, sib);
            const sibParsed = tryParseConfig(sibPath);
            if (sibParsed && containsFile(sibParsed)) {
              return { tsconfigPath: sibPath, parsed: sibParsed };
            }
          }
        } catch {
          // Ignore directory read errors.
        }

        if (!fallback && parsed.fileNames.length > 0) {
          fallback = { tsconfigPath: candidatePath, parsed };
        }
      }

      if (dir === resolvedRoot || path.dirname(dir) === dir) break;
      dir = path.dirname(dir);
    }

    if (fallback) return fallback;
    return { tsconfigPath: null, parsed: null };
  }

  private evictStaleProjects(): void {
    const now = Date.now();
    for (const [key, proj] of this.projects) {
      if (now - proj.lastUsed > IDLE_EVICT_MS) {
        proj.service.dispose();
        this.projects.delete(key);
      }
    }

    while (this.projects.size > MAX_CACHED_PROJECTS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [key, proj] of this.projects) {
        if (proj.lastUsed < oldestTime) {
          oldestTime = proj.lastUsed;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.projects.get(oldestKey)?.service.dispose();
      this.projects.delete(oldestKey);
    }
  }

  private getProjectForFile(repoRoot: string, absFile: string): CachedProject {
    this.evictStaleProjects();

    const tsMod = this.loadTsForDir(path.dirname(absFile), repoRoot);
    const { tsconfigPath, parsed } = this.resolveTsConfigForFile(repoRoot, absFile, tsMod);
    const key = tsconfigPath ? `cfg:${tsconfigPath}` : `loose:${path.resolve(repoRoot)}`;

    const existing = this.projects.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      existing.scriptFiles.add(path.resolve(absFile));
      return existing;
    }

    const baseDir = tsconfigPath ? path.dirname(tsconfigPath) : path.resolve(repoRoot);
    const compilerOptions: ts.CompilerOptions = parsed?.options ?? {
      allowJs: true,
      checkJs: false,
      jsx: tsMod.JsxEmit.ReactJSX,
      target: tsMod.ScriptTarget.ES2022,
      module: tsMod.ModuleKind.ESNext,
      moduleResolution: tsMod.ModuleResolutionKind.Bundler,
      esModuleInterop: true,
      skipLibCheck: true,
    };

    const initialFiles = new Set<string>((parsed?.fileNames ?? []).map((f) => path.resolve(f)));
    initialFiles.add(path.resolve(absFile));

    const fileVersions = new Map<string, string>();
    const readVersion = (fileName: string): string => {
      try {
        const stat = fs.statSync(fileName);
        const ver = `${stat.mtimeMs}:${stat.size}`;
        fileVersions.set(fileName, ver);
        return ver;
      } catch {
        return fileVersions.get(fileName) ?? '0';
      }
    };

    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => {
        // Ensure the currently queried file is always registered even if newly created.
        return [...initialFiles];
      },
      getScriptVersion: (fileName) => readVersion(fileName),
      getScriptSnapshot: (fileName) => {
        if (!fs.existsSync(fileName)) return undefined;
        try {
          const text = fs.readFileSync(fileName, 'utf8');
          return tsMod.ScriptSnapshot.fromString(text);
        } catch {
          return undefined;
        }
      },
      getCurrentDirectory: () => baseDir,
      getCompilationSettings: () => compilerOptions,
      getDefaultLibFileName: (opts) => tsMod.getDefaultLibFilePath(opts),
      fileExists: tsMod.sys.fileExists,
      readFile: tsMod.sys.readFile,
      readDirectory: tsMod.sys.readDirectory,
      directoryExists: tsMod.sys.directoryExists,
      getDirectories: tsMod.sys.getDirectories,
      realpath: tsMod.sys.realpath,
    };

    const service = tsMod.createLanguageService(host, tsMod.createDocumentRegistry());
    const project: CachedProject = {
      key,
      repoRoot: path.resolve(repoRoot),
      tsconfigPath,
      tsMod,
      service,
      scriptFiles: initialFiles,
      fileVersions,
      lastUsed: Date.now(),
    };
    this.projects.set(key, project);
    return project;
  }

  private getPositionOffset(sourceFile: ts.SourceFile, line1Based: number, col0Based: number): number {
    const lineStarts = sourceFile.getLineStarts();
    const clampedLine = Math.max(0, Math.min(line1Based - 1, lineStarts.length - 1));
    const lineStart = lineStarts[clampedLine] ?? 0;
    const nextLineStart =
      clampedLine + 1 < lineStarts.length
        ? (lineStarts[clampedLine + 1] ?? sourceFile.text.length)
        : sourceFile.text.length;
    const lineLen = Math.max(0, nextLineStart - lineStart);
    return lineStart + Math.max(0, Math.min(col0Based, Math.max(0, lineLen - 1)));
  }

  private getProgramAndSourceFile(project: CachedProject, absFile: string): ts.SourceFile | null {
    const program = project.service.getProgram();
    if (!program) return null;
    return program.getSourceFile(absFile) ?? null;
  }

  async getHover(repoRoot: string, relPath: string, line: number, col: number): Promise<HoverResult> {
    if (!isTsSupportedFile(relPath)) return { found: false };
    const absFile = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(absFile)) return { found: false };

    const project = this.getProjectForFile(repoRoot, absFile);
    const sf = this.getProgramAndSourceFile(project, absFile);
    if (!sf) return { found: false };

    const offset = this.getPositionOffset(sf, line, col);
    const info = project.service.getQuickInfoAtPosition(absFile, offset);
    if (!info) return { found: false };

    const displayText = project.tsMod.displayPartsToString(info.displayParts);
    if (!displayText.trim()) return { found: false };

    const documentation = project.tsMod.displayPartsToString(info.documentation).trim();
    const tags = (info.tags ?? [])
      .map((t) => ({
        name: t.name,
        text: project.tsMod.displayPartsToString(t.text).trim(),
      }))
      .filter((t) => t.name.length > 0);

    const startLC = sf.getLineAndCharacterOfPosition(info.textSpan.start);
    const endLC = sf.getLineAndCharacterOfPosition(info.textSpan.start + info.textSpan.length);
    const displayTokens = await this.highlighter.highlightLines(displayText, 'typescript');

    return {
      found: true,
      displayText,
      displayTokens,
      ...(documentation ? { documentation } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      kind: info.kind,
      startCol: startLC.character,
      endCol: startLC.line === endLC.line ? endLC.character : startLC.character + info.textSpan.length,
      ...(project.tsconfigPath
        ? { tsconfigPath: path.relative(repoRoot, project.tsconfigPath).split(path.sep).join('/') }
        : {}),
    };
  }

  /**
   * Implements VS Code / Zed Ctrl+Click semantics:
   * - Clicking a usage with 1 in-repo definition -> navigates directly to that file & line.
   * - Clicking a usage whose definition is in `node_modules` / lib `.d.ts` -> opens Peek modal
   *   showing the `.d.ts` snippet without navigating outside the repo.
   * - Clicking ON a declaration itself -> opens Peek References showing all usages with ±8-line previews.
   */
  async ctrlClick(repoRoot: string, relPath: string, line: number, col: number): Promise<CtrlClickResult> {
    if (!isTsSupportedFile(relPath)) return { kind: 'none' };
    const absFile = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(absFile)) return { kind: 'none' };

    const project = this.getProjectForFile(repoRoot, absFile);
    const sf = this.getProgramAndSourceFile(project, absFile);
    if (!sf) return { kind: 'none' };

    const offset = this.getPositionOffset(sf, line, col);
    const defInfo = project.service.getDefinitionAndBoundSpan(absFile, offset);
    const defs = defInfo?.definitions ?? [];

    const symbolName = defInfo?.textSpan
      ? sf.text.slice(defInfo.textSpan.start, defInfo.textSpan.start + defInfo.textSpan.length)
      : '';

    const clickedIsDefinition = defs.some(
      (d) =>
        path.resolve(d.fileName) === absFile &&
        offset >= d.textSpan.start &&
        offset <= d.textSpan.start + d.textSpan.length,
    );

    // If user Ctrl+clicked the declaration itself, show all references in the Peek modal.
    if (clickedIsDefinition || defs.length === 0) {
      // Fallback for non-TS relative imports (e.g. `import './styles.css'`) where TS returns no def.
      if (defs.length === 0) {
        const assetTarget = this.resolveImportStringFallback(project.tsMod, sf, offset, repoRoot, absFile);
        if (assetTarget) {
          return {
            kind: 'navigate',
            symbolName: assetTarget.specifier,
            target: { filePath: assetTarget.filePath, line: 1, col: 0 },
          };
        }
      }

      const refs = await this.collectReferences(project, repoRoot, absFile, offset);
      if (refs.length > 0) {
        return {
          kind: 'peek-references',
          symbolName: symbolName || 'Symbol',
          locations: refs,
        };
      }
      if (defs.length === 0) return { kind: 'none' };
    }

    // Deduplicate definitions by file + start offset.
    const uniqueDefs = defs.filter(
      (d, idx, arr) =>
        arr.findIndex(
          (o) =>
            path.resolve(o.fileName) === path.resolve(d.fileName) && o.textSpan.start === d.textSpan.start,
        ) === idx,
    );

    const firstDef = uniqueDefs[0];
    if (uniqueDefs.length === 1 && firstDef && !isExternalPath(repoRoot, firstDef.fileName)) {
      const targetInfo = formatDisplayPath(repoRoot, firstDef.fileName);
      const targetSf = this.getProgramAndSourceFile(project, path.resolve(firstDef.fileName));
      if (targetSf) {
        const lc = targetSf.getLineAndCharacterOfPosition(firstDef.textSpan.start);
        return {
          kind: 'navigate',
          symbolName: symbolName || firstDef.name,
          target: {
            filePath: targetInfo.filePath,
            line: lc.line + 1,
            col: lc.character,
          },
        };
      }
      // Non-TS files (e.g. CSS, JSON, SVG) aren't in the TS program AST; navigate directly to line 1.
      return {
        kind: 'navigate',
        symbolName: symbolName || firstDef.name,
        target: {
          filePath: targetInfo.filePath,
          line: 1,
          col: 0,
        },
      };
    }

    // External (node_modules / lib.d.ts) or multiple definitions -> preview in Peek modal.
    const locations = await Promise.all(
      uniqueDefs
        .slice(0, 12)
        .map((d) =>
          this.buildPeekLocation(
            repoRoot,
            path.resolve(d.fileName),
            d.textSpan.start,
            d.textSpan.length,
            true,
          ),
        ),
    );
    const valid = locations.filter((l): l is PeekLocation => l !== null);
    if (valid.length === 0) return { kind: 'none' };

    return {
      kind: 'peek-definition',
      symbolName: symbolName || firstDef?.name || 'Definition',
      locations: valid,
    };
  }

  async getReferences(
    repoRoot: string,
    relPath: string,
    line: number,
    col: number,
  ): Promise<ReferencesResult> {
    if (!isTsSupportedFile(relPath)) return { symbolName: '', locations: [] };
    const absFile = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(absFile)) return { symbolName: '', locations: [] };

    const project = this.getProjectForFile(repoRoot, absFile);
    const sf = this.getProgramAndSourceFile(project, absFile);
    if (!sf) return { symbolName: '', locations: [] };

    const offset = this.getPositionOffset(sf, line, col);
    const defInfo = project.service.getDefinitionAndBoundSpan(absFile, offset);
    const symbolName = defInfo?.textSpan
      ? sf.text.slice(defInfo.textSpan.start, defInfo.textSpan.start + defInfo.textSpan.length)
      : 'Symbol';

    const locations = await this.collectReferences(project, repoRoot, absFile, offset);
    return { symbolName, locations };
  }

  /**
   * Resolves relative import/export/require string literals on disk when TypeScript
   * returns no symbol definition (e.g., CSS, JSON, SVG, or untyped asset imports).
   */
  private resolveImportStringFallback(
    tsMod: TsModule,
    sf: ts.SourceFile,
    offset: number,
    repoRoot: string,
    absFile: string,
  ): { filePath: string; specifier: string } | null {
    let foundLiteral: ts.StringLiteral | null = null;

    const visit = (node: ts.Node): void => {
      if (offset < node.getStart(sf) || offset > node.getEnd()) return;
      if (tsMod.isStringLiteral(node)) {
        const parent = node.parent;
        const isModuleSpec =
          (tsMod.isImportDeclaration(parent) && parent.moduleSpecifier === node) ||
          (tsMod.isExportDeclaration(parent) && parent.moduleSpecifier === node) ||
          (tsMod.isCallExpression(parent) &&
            parent.arguments[0] === node &&
            (parent.expression.kind === tsMod.SyntaxKind.ImportKeyword ||
              (tsMod.isIdentifier(parent.expression) && parent.expression.text === 'require')));
        if (isModuleSpec) {
          foundLiteral = node;
          return;
        }
      }
      tsMod.forEachChild(node, visit);
    };
    visit(sf);

    if (!foundLiteral) return null;
    const specifier = (foundLiteral as ts.StringLiteral).text;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;

    const base = path.resolve(path.dirname(absFile), specifier);
    const candidates = [
      base,
      // Support TypeScript NodeNext `.js` -> `.ts`/`.tsx` relative import specifiers.
      ...(base.endsWith('.js') ? [base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx'] : []),
      ...(base.endsWith('.mjs') ? [base.slice(0, -4) + '.mts'] : []),
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.jsx`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
      path.join(base, 'index.js'),
    ];

    for (const candidate of candidates) {
      if (
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile() &&
        !isExternalPath(repoRoot, candidate)
      ) {
        const info = formatDisplayPath(repoRoot, candidate);
        return { filePath: info.filePath, specifier };
      }
    }
    return null;
  }

  private async collectReferences(
    project: CachedProject,
    repoRoot: string,
    absFile: string,
    offset: number,
  ): Promise<PeekLocation[]> {
    const refSymbols = project.service.findReferences(absFile, offset) ?? [];
    const seen = new Set<string>();
    const rawRefs: Array<{
      absPath: string;
      start: number;
      length: number;
      isDefinition: boolean;
      isExternal: boolean;
    }> = [];

    for (const group of refSymbols) {
      for (const ref of group.references) {
        const refAbs = path.resolve(ref.fileName);
        const key = `${refAbs}:${ref.textSpan.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rawRefs.push({
          absPath: refAbs,
          start: ref.textSpan.start,
          length: ref.textSpan.length,
          isDefinition: Boolean(ref.isDefinition),
          isExternal: isExternalPath(repoRoot, refAbs),
        });
      }
    }

    // Prioritize in-repo references first, definitions before usages inside each group.
    rawRefs.sort(
      (a, b) =>
        Number(a.isExternal) - Number(b.isExternal) ||
        Number(b.isDefinition) - Number(a.isDefinition) ||
        a.absPath.localeCompare(b.absPath) ||
        a.start - b.start,
    );

    const built = await Promise.all(
      rawRefs
        .slice(0, MAX_REFERENCES)
        .map((r) => this.buildPeekLocation(repoRoot, r.absPath, r.start, r.length, r.isDefinition)),
    );
    return built.filter((l): l is PeekLocation => l !== null);
  }

  private async buildPeekLocation(
    repoRoot: string,
    absFile: string,
    startOffset: number,
    length: number,
    isDefinition: boolean,
  ): Promise<PeekLocation | null> {
    let text: string;
    try {
      text = fs.readFileSync(absFile, 'utf8');
    } catch {
      return null;
    }

    const normalized = text.replace(/\r\n/g, '\n');
    // Compute line & column on the original text offset accurately.
    let line0 = 0;
    let lastNewline = -1;
    const boundedOffset = Math.min(startOffset, text.length);
    for (let i = 0; i < boundedOffset; i++) {
      if (text.charCodeAt(i) === 10) {
        line0++;
        lastNewline = i;
      }
    }
    const col = boundedOffset - lastNewline - 1;
    const allLines = normalized.split('\n');
    const targetLine1 = line0 + 1;

    const fromIdx = Math.max(0, line0 - PEEK_CONTEXT_LINES);
    const toIdx = Math.min(allLines.length - 1, line0 + PEEK_CONTEXT_LINES);
    const snippetText = allLines.slice(fromIdx, toIdx + 1).join('\n');
    const lang = this.highlighter.detectLanguage(absFile);
    const snippetTokens = await this.highlighter.highlightLines(snippetText, lang);

    const previewLines: PeekSnippetLine[] = [];
    for (let i = fromIdx; i <= toIdx; i++) {
      const lineText = allLines[i] ?? '';
      previewLines.push({
        lineNumber: i + 1,
        text: lineText,
        tokens: snippetTokens[i - fromIdx] ?? [[lineText, '#24292f', '#e6edf3']],
        isTarget: i === line0,
      });
    }

    const pathInfo = formatDisplayPath(repoRoot, absFile);
    return {
      filePath: pathInfo.filePath,
      displayPath: pathInfo.displayPath,
      isExternal: pathInfo.isExternal,
      isDefinition,
      line: targetLine1,
      col,
      endCol: col + length,
      lineText: (allLines[line0] ?? '').trim(),
      previewLines,
    };
  }
}
