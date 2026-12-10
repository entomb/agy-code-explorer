import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type ExternalOpenAction = 'open-file' | 'reveal-location' | 'open-with';

export interface HostOpenCapabilities {
  isWsl: boolean;
  supportsOpenWith: boolean;
  fileManagerLabel: string;
}

let cachedCaps: HostOpenCapabilities | null = null;

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detects whether the Node MCP server runs under WSL2, Windows, macOS, or native Linux
 * so UI labels and shell commands match the user's actual desktop file manager.
 */
export async function detectHostOpenCapabilities(): Promise<HostOpenCapabilities> {
  if (cachedCaps) return cachedCaps;

  if (process.platform === 'win32') {
    cachedCaps = {
      isWsl: false,
      supportsOpenWith: true,
      fileManagerLabel: 'Explorer',
    };
    return cachedCaps;
  }

  if (process.platform === 'darwin') {
    cachedCaps = {
      isWsl: false,
      supportsOpenWith: false,
      fileManagerLabel: 'Finder',
    };
    return cachedCaps;
  }

  let isWsl = Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP);
  if (!isWsl) {
    try {
      const procVersion = await fs.readFile('/proc/version', 'utf8');
      isWsl = /microsoft/i.test(procVersion);
    } catch {
      isWsl = false;
    }
  }

  if (isWsl) {
    const hasExplorer = await fileExists('/mnt/c/Windows/explorer.exe');
    if (hasExplorer) {
      cachedCaps = {
        isWsl: true,
        supportsOpenWith: true,
        fileManagerLabel: 'Explorer',
      };
      return cachedCaps;
    }
  }

  cachedCaps = {
    isWsl: false,
    supportsOpenWith: false,
    fileManagerLabel: 'File Manager',
  };
  return cachedCaps;
}

async function toWindowsPath(absPath: string): Promise<string> {
  const wslpathBin = (await fileExists('/usr/bin/wslpath')) ? '/usr/bin/wslpath' : 'wslpath';
  const { stdout } = await execFileAsync(wslpathBin, ['-w', absPath]);
  return stdout.trim();
}

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {
    // Ignore detached launcher errors after spawn handoff.
  });
  child.unref();
}

/**
 * Opens a workspace file or reveals its containing folder using the host OS
 * (WSL2 Windows Explorer / Open With dialog, Windows, macOS Finder, or Linux xdg-open).
 */
export async function openExternalPath(
  repoRoot: string,
  relPath: string,
  action: ExternalOpenAction,
): Promise<{ ok: boolean; message: string }> {
  const resolvedRoot = path.resolve(repoRoot);
  const absPath = relPath ? path.resolve(resolvedRoot, relPath) : resolvedRoot;

  if (absPath !== resolvedRoot && !absPath.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Target path is outside the active repository.');
  }

  const stat = await fs.stat(absPath);
  const isDir = stat.isDirectory();
  const caps = await detectHostOpenCapabilities();

  if (caps.isWsl) {
    const explorer = (await fileExists('/mnt/c/Windows/explorer.exe'))
      ? '/mnt/c/Windows/explorer.exe'
      : 'explorer.exe';
    const rundll = (await fileExists('/mnt/c/Windows/System32/rundll32.exe'))
      ? '/mnt/c/Windows/System32/rundll32.exe'
      : 'rundll32.exe';
    const winPath = await toWindowsPath(absPath);

    if (action === 'open-with' && !isDir) {
      spawnDetached(rundll, ['shell32.dll,OpenAs_RunDLL', winPath]);
      return { ok: true, message: `Opened "Open With" dialog for ${path.basename(absPath)}` };
    }
    if (action === 'reveal-location' && !isDir) {
      spawnDetached(explorer, [`/select,${winPath}`]);
      return { ok: true, message: `Revealed ${path.basename(absPath)} in Explorer` };
    }
    spawnDetached(explorer, [winPath]);
    return { ok: true, message: `Opened ${path.basename(absPath)} via Explorer` };
  }

  if (process.platform === 'win32') {
    if (action === 'open-with' && !isDir) {
      spawnDetached('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', absPath]);
      return { ok: true, message: `Opened "Open With" dialog for ${path.basename(absPath)}` };
    }
    if (action === 'reveal-location' && !isDir) {
      spawnDetached('explorer.exe', [`/select,${absPath}`]);
      return { ok: true, message: `Revealed ${path.basename(absPath)} in Explorer` };
    }
    spawnDetached('explorer.exe', [absPath]);
    return { ok: true, message: `Opened ${path.basename(absPath)}` };
  }

  if (process.platform === 'darwin') {
    if (action === 'reveal-location' && !isDir) {
      spawnDetached('open', ['-R', absPath]);
      return { ok: true, message: `Revealed ${path.basename(absPath)} in Finder` };
    }
    spawnDetached('open', [absPath]);
    return { ok: true, message: `Opened ${path.basename(absPath)}` };
  }

  // Native Linux: xdg-open handles both files and parent directories.
  const target = action === 'reveal-location' && !isDir ? path.dirname(absPath) : absPath;
  spawnDetached('xdg-open', [target]);
  return {
    ok: true,
    message:
      action === 'reveal-location'
        ? `Opened folder ${path.basename(target)}`
        : `Opened ${path.basename(absPath)}`,
  };
}
