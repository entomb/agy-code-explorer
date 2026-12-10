import React, { useEffect, useState } from 'react';
import { ArrowUp, Folder, FolderGit2, X } from 'lucide-react';
import type { DirectoryBrowseResult } from '../../shared/types.js';

interface RepoPickerModalProps {
  open: boolean;
  onClose: () => void;
  recentRepos: string[];
  currentRepoRoot: string | null;
  onSelectRepo: (repoPath: string) => Promise<void>;
  onBrowseDir: (dirPath?: string) => Promise<DirectoryBrowseResult>;
}

export const RepoPickerModal: React.FC<RepoPickerModalProps> = ({
  open,
  onClose,
  recentRepos,
  currentRepoRoot,
  onSelectRepo,
  onBrowseDir,
}) => {
  const [manualPath, setManualPath] = useState(currentRepoRoot ?? '');
  const [browse, setBrowse] = useState<DirectoryBrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setManualPath(currentRepoRoot ?? '');
    setError(null);
    setLoading(true);
    onBrowseDir(currentRepoRoot ?? undefined)
      .then(setBrowse)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [open, currentRepoRoot, onBrowseDir]);

  if (!open) return null;

  const navigate = async (dirPath: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await onBrowseDir(dirPath);
      setBrowse(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const pickRepo = async (repoPath: string) => {
    setError(null);
    try {
      await onSelectRepo(repoPath);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Open Git Repository</span>
          <button type="button" className="icon-btn-tiny" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <form
          className="repo-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (manualPath.trim()) void pickRepo(manualPath.trim());
          }}
        >
          <input
            type="text"
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            placeholder="/path/to/git/repository"
            autoFocus
          />
          <button type="submit" className="btn-primary">
            Open
          </button>
        </form>

        {error && <div className="modal-error">{error}</div>}

        {recentRepos.length > 0 && (
          <div className="modal-section">
            <div className="modal-section-title">Recent</div>
            <div className="repo-list">
              {recentRepos.map((repoPath) => (
                <button
                  key={repoPath}
                  type="button"
                  className={`repo-item ${repoPath === currentRepoRoot ? 'active' : ''}`}
                  onClick={() => void pickRepo(repoPath)}
                >
                  <FolderGit2 size={14} className="git-folder-icon" />
                  <span className="repo-item-path">{repoPath}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="modal-section">
          <div className="modal-section-header">
            <span className="modal-section-title">Browse: {browse?.currentPath ?? '...'}</span>
            <div className="browse-actions">
              {browse?.parentPath && (
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => void navigate(browse.parentPath!)}
                >
                  <ArrowUp size={12} />
                  Up
                </button>
              )}
              {browse?.isGitRepo && (
                <button
                  type="button"
                  className="btn-primary btn-xs"
                  onClick={() => void pickRepo(browse.currentPath)}
                >
                  Use this repo
                </button>
              )}
            </div>
          </div>

          <div className="repo-list browse-list">
            {loading ? (
              <div className="tree-empty">Loading folders...</div>
            ) : browse?.entries.length ? (
              browse.entries.map((entry) => (
                <div key={entry.path} className="browse-row">
                  <button
                    type="button"
                    className="repo-item"
                    onClick={() => (entry.isGitRepo ? void pickRepo(entry.path) : void navigate(entry.path))}
                  >
                    {entry.isGitRepo ? (
                      <FolderGit2 size={14} className="git-folder-icon" />
                    ) : (
                      <Folder size={14} />
                    )}
                    <span className="repo-item-path">{entry.name}</span>
                    {entry.isGitRepo && <span className="git-tag">git</span>}
                  </button>
                  {entry.isGitRepo && (
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => void navigate(entry.path)}
                    >
                      Browse
                    </button>
                  )}
                </div>
              ))
            ) : (
              <div className="tree-empty">No subdirectories.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
