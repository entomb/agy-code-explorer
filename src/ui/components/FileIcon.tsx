import React from 'react';

interface IconSpec {
  color: string;
  badge?: string;
  kind?:
    | 'code'
    | 'react'
    | 'json'
    | 'markdown'
    | 'image'
    | 'shell'
    | 'docker'
    | 'git'
    | 'lock'
    | 'test'
    | 'config'
    | 'db'
    | 'doc';
}

const FOLDER_COLORS: Record<string, string> = {
  src: '#42a5f5',
  source: '#42a5f5',
  app: '#42a5f5',
  ui: '#26a69a',
  components: '#26a69a',
  views: '#26a69a',
  pages: '#26a69a',
  server: '#ab47bc',
  api: '#ab47bc',
  backend: '#ab47bc',
  shared: '#5c6bc0',
  types: '#5c6bc0',
  lib: '#7e57c2',
  utils: '#7e57c2',
  hooks: '#ec407a',
  test: '#66bb6a',
  tests: '#66bb6a',
  __tests__: '#66bb6a',
  spec: '#66bb6a',
  docs: '#29b6f6',
  doc: '#29b6f6',
  assets: '#ffa726',
  public: '#ffa726',
  images: '#ffa726',
  styles: '#ec407a',
  css: '#ec407a',
  config: '#78909c',
  scripts: '#8d6e63',
  dist: '#78909c',
  build: '#78909c',
  plugins: '#26c6da',
  skills: '#ffca28',
};

function resolveFileSpec(fileName: string): IconSpec {
  const lower = fileName.toLowerCase();

  if (lower === 'dockerfile' || lower.startsWith('dockerfile.') || lower.startsWith('docker-compose')) {
    return { color: '#2496ed', kind: 'docker' };
  }
  if (lower.startsWith('.git') || lower === '.gitmodules') {
    return { color: '#f05032', kind: 'git' };
  }
  if (
    lower === 'package-lock.json' ||
    lower === 'pnpm-lock.yaml' ||
    lower === 'yarn.lock' ||
    lower === 'cargo.lock' ||
    lower === 'bun.lockb' ||
    lower === 'bun.lock' ||
    lower.endsWith('.lock')
  ) {
    return { color: '#8b949e', kind: 'lock' };
  }
  if (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.endsWith('_test.go') ||
    lower.endsWith('_test.py')
  ) {
    return { color: '#4caf50', kind: 'test' };
  }
  if (lower === 'package.json') return { color: '#cb3837', badge: 'npm' };
  if (lower.startsWith('tsconfig') && lower.endsWith('.json')) return { color: '#3178c6', badge: 'TS' };
  if (lower.startsWith('vite.config') || lower.startsWith('vitest.config'))
    return { color: '#a855f7', kind: 'config' };
  if (lower.startsWith('.env')) return { color: '#eab308', kind: 'config' };
  if (lower === 'readme.md' || lower === 'changelog.md') return { color: '#3b82f6', kind: 'markdown' };
  if (lower === 'license' || lower === 'license.md' || lower === 'license.txt')
    return { color: '#f59e0b', kind: 'doc' };
  if (lower === 'makefile' || lower === 'gnumakefile') return { color: '#e37933', kind: 'shell' };

  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

  switch (ext) {
    case '.ts':
    case '.mts':
    case '.cts':
      return { color: '#3178c6', badge: 'TS' };
    case '.tsx':
      return { color: '#38bdf8', kind: 'react' };
    case '.jsx':
      return { color: '#facc15', kind: 'react' };
    case '.js':
    case '.mjs':
    case '.cjs':
      return { color: '#eab308', badge: 'JS' };
    case '.json':
    case '.jsonc':
      return { color: '#f59e0b', kind: 'json' };
    case '.html':
    case '.htm':
      return { color: '#e34f26', badge: '<>' };
    case '.css':
      return { color: '#38bdf8', badge: '#' };
    case '.scss':
    case '.sass':
      return { color: '#ec4899', badge: 'S' };
    case '.less':
      return { color: '#3b82f6', badge: 'L' };
    case '.md':
    case '.mdx':
      return { color: '#60a5fa', kind: 'markdown' };
    case '.py':
      return { color: '#3b82f6', badge: 'PY' };
    case '.rs':
      return { color: '#ea580c', badge: 'RS' };
    case '.go':
      return { color: '#06b6d4', badge: 'GO' };
    case '.java':
      return { color: '#ef4444', badge: 'JV' };
    case '.kt':
    case '.kts':
      return { color: '#a855f7', badge: 'KT' };
    case '.c':
    case '.h':
      return { color: '#60a5fa', badge: 'C' };
    case '.cpp':
    case '.cc':
    case '.cxx':
    case '.hpp':
      return { color: '#3b82f6', badge: 'C+' };
    case '.cs':
      return { color: '#22c55e', badge: 'C#' };
    case '.rb':
      return { color: '#ef4444', badge: 'RB' };
    case '.php':
      return { color: '#818cf8', badge: 'PH' };
    case '.swift':
      return { color: '#f97316', badge: 'SW' };
    case '.vue':
      return { color: '#42b883', badge: 'V' };
    case '.svelte':
      return { color: '#ff3e00', badge: 'SV' };
    case '.astro':
      return { color: '#f97316', badge: 'AS' };
    case '.sh':
    case '.bash':
    case '.zsh':
    case '.fish':
    case '.ps1':
      return { color: '#22c55e', kind: 'shell' };
    case '.yml':
    case '.yaml':
      return { color: '#f43f5e', badge: 'YM' };
    case '.toml':
    case '.ini':
    case '.cfg':
      return { color: '#94a3b8', kind: 'config' };
    case '.sql':
    case '.prisma':
      return { color: '#14b8a6', kind: 'db' };
    case '.graphql':
    case '.gql':
      return { color: '#e535ab', badge: 'GQ' };
    case '.proto':
      return { color: '#06b6d4', badge: 'PB' };
    case '.tf':
    case '.tfvars':
      return { color: '#7c3aed', badge: 'TF' };
    case '.svg':
    case '.png':
    case '.jpg':
    case '.jpeg':
    case '.gif':
    case '.webp':
    case '.ico':
      return { color: '#a855f7', kind: 'image' };
    default:
      return { color: '#8b949e', kind: 'doc' };
  }
}

export const FolderIcon: React.FC<{ name: string; open: boolean; size?: number }> = React.memo(
  ({ name, open, size = 15 }) => {
    const firstSeg = name.split('/')[0]?.toLowerCase() ?? '';
    const color = FOLDER_COLORS[firstSeg] ?? '#90a4ae';

    if (open) {
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M1.5 3.5C1.5 2.95 1.95 2.5 2.5 2.5H6.1L7.4 4H13.5C14.05 4 14.5 4.45 14.5 5V6H3.2L1.5 12.2V3.5Z"
            fill={color}
            fillOpacity="0.78"
          />
          <path
            d="M3.1 6.5H14.8L13.3 12.6C13.18 13.12 12.72 13.5 12.18 13.5H2.4C1.82 13.5 1.4 12.96 1.54 12.4L3.1 6.5Z"
            fill={color}
          />
        </svg>
      );
    }

    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M1.5 3.5C1.5 2.95 1.95 2.5 2.5 2.5H6.1L7.5 4H13.5C14.05 4 14.5 4.45 14.5 5V12.5C14.5 13.05 14.05 13.5 13.5 13.5H2.5C1.95 13.5 1.5 13.05 1.5 12.5V3.5Z"
          fill={color}
        />
      </svg>
    );
  },
);

export const FileIcon: React.FC<{ name: string; size?: number }> = React.memo(({ name, size = 15 }) => {
  const spec = resolveFileSpec(name);

  if (spec.kind === 'react') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="1.4" fill={spec.color} />
        <ellipse cx="8" cy="8" rx="6.2" ry="2.4" stroke={spec.color} strokeWidth="1.1" />
        <ellipse
          cx="8"
          cy="8"
          rx="6.2"
          ry="2.4"
          stroke={spec.color}
          strokeWidth="1.1"
          transform="rotate(60 8 8)"
        />
        <ellipse
          cx="8"
          cy="8"
          rx="6.2"
          ry="2.4"
          stroke={spec.color}
          strokeWidth="1.1"
          transform="rotate(120 8 8)"
        />
      </svg>
    );
  }

  if (spec.kind === 'json') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M5.5 3C4.4 3 4 3.6 4 4.5V6.2C4 7 3.5 7.5 2.8 7.7V8.3C3.5 8.5 4 9 4 9.8V11.5C4 12.4 4.4 13 5.5 13M10.5 3C11.6 3 12 3.6 12 4.5V6.2C12 7 12.5 7.5 13.2 7.7V8.3C12.5 8.5 12 9 12 9.8V11.5C12 12.4 11.6 13 10.5 13"
          stroke={spec.color}
          strokeWidth="1.45"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (spec.kind === 'markdown') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="3.2" width="13" height="9.6" rx="1.6" stroke={spec.color} strokeWidth="1.25" />
        <path
          d="M3.8 10.3V5.8L5.7 8.1L7.6 5.8V10.3M11.3 5.8V9.8M11.3 9.8L9.8 8.3M11.3 9.8L12.8 8.3"
          stroke={spec.color}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (spec.kind === 'shell') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.8" stroke={spec.color} strokeWidth="1.25" />
        <path
          d="M4.2 6L6.6 8L4.2 10M8 10H11.5"
          stroke={spec.color}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (spec.kind === 'git') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect
          x="8"
          y="1.4"
          width="9.3"
          height="9.3"
          rx="1.5"
          transform="rotate(45 8 1.4)"
          fill={spec.color}
        />
        <circle cx="8" cy="5.5" r="1.1" fill="#fff" />
        <circle cx="8" cy="10.8" r="1.1" fill="#fff" />
        <circle cx="10.6" cy="8.1" r="1.1" fill="#fff" />
        <path d="M8 6.4V9.9M8.7 6.2L10 7.5" stroke="#fff" strokeWidth="1.1" />
      </svg>
    );
  }

  if (spec.kind === 'test') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M6 2.5H10M6.8 2.5V6L3.4 11.7C2.95 12.45 3.5 13.4 4.38 13.4H11.62C12.5 13.4 13.05 12.45 12.6 11.7L9.2 6V2.5"
          stroke={spec.color}
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M5.1 9.6H10.9" stroke={spec.color} strokeWidth="1.2" />
      </svg>
    );
  }

  if (spec.kind === 'image') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1.6" stroke={spec.color} strokeWidth="1.25" />
        <circle cx="5.6" cy="5.8" r="1.1" fill={spec.color} />
        <path
          d="M2.6 11.8L6 8.4L8.5 10.7L10.7 8.8L13.5 11.8"
          stroke={spec.color}
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (spec.kind === 'lock') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="3.5" y="7" width="9" height="6.5" rx="1.3" stroke={spec.color} strokeWidth="1.25" />
        <path
          d="M5.5 7V5.2C5.5 3.8 6.6 2.7 8 2.7C9.4 2.7 10.5 3.8 10.5 5.2V7"
          stroke={spec.color}
          strokeWidth="1.25"
        />
      </svg>
    );
  }

  if (spec.kind === 'db') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" stroke={spec.color} strokeWidth="1.25" />
        <path
          d="M3.2 4.2V11.8C3.2 12.8 5.35 13.6 8 13.6C10.65 13.6 12.8 12.8 12.8 11.8V4.2"
          stroke={spec.color}
          strokeWidth="1.25"
        />
        <path d="M3.2 8C3.2 9 5.35 9.8 8 9.8C10.65 9.8 12.8 9 12.8 8" stroke={spec.color} strokeWidth="1.1" />
      </svg>
    );
  }

  if (spec.kind === 'docker') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="4" y="6" width="2.2" height="2" fill={spec.color} />
        <rect x="6.7" y="6" width="2.2" height="2" fill={spec.color} />
        <rect x="9.4" y="6" width="2.2" height="2" fill={spec.color} />
        <rect x="6.7" y="3.5" width="2.2" height="2" fill={spec.color} />
        <path d="M2 8.8H13.5C13.3 11.2 11.4 13 8.2 13C4.8 13 2.3 11.3 2 8.8Z" fill={spec.color} />
      </svg>
    );
  }

  if (spec.kind === 'config') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="2.3" stroke={spec.color} strokeWidth="1.35" />
        <path
          d="M8 2.2V3.8M8 12.2V13.8M2.2 8H3.8M12.2 8H13.8M3.9 3.9L5 5M11 11L12.1 12.1M12.1 3.9L11 5M5 11L3.9 12.1"
          stroke={spec.color}
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (spec.badge) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect
          x="1.2"
          y="2.2"
          width="13.6"
          height="11.6"
          rx="2.4"
          fill={spec.color}
          fillOpacity="0.16"
          stroke={spec.color}
          strokeWidth="1.05"
        />
        <text
          x="8"
          y="10.4"
          textAnchor="middle"
          fill={spec.color}
          fontSize={spec.badge.length > 2 ? '5.4' : '6.6'}
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {spec.badge}
        </text>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 2.2H9.3L12.5 5.4V13.2C12.5 13.53 12.23 13.8 11.9 13.8H4C3.67 13.8 3.4 13.53 3.4 13.2V2.8C3.4 2.47 3.67 2.2 4 2.2Z"
        stroke={spec.color}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M9.2 2.2V5.5H12.5" stroke={spec.color} strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
});
