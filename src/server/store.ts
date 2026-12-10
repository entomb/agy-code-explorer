import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ReviewComment } from '../shared/types.js';

interface PersistedState {
  activeRepo: string | null;
  recentRepos: string[];
  comments: ReviewComment[];
}

const EMPTY_STATE: PersistedState = {
  activeRepo: null,
  recentRepos: [],
  comments: [],
};

/**
 * Persists review comments and recent repositories on disk inside `${PLUGIN_DATA}`
 * so iframe reloads never drop draft feedback.
 */
export class ReviewStore {
  private readonly stateFile: string;
  private cache: PersistedState | null = null;

  constructor(dataDir: string) {
    this.stateFile = path.join(dataDir, 'review-state.json');
  }

  private async load(): Promise<PersistedState> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.stateFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      this.cache = {
        activeRepo: typeof parsed.activeRepo === 'string' ? parsed.activeRepo : null,
        recentRepos: Array.isArray(parsed.recentRepos)
          ? parsed.recentRepos.filter((v): v is string => typeof v === 'string')
          : [],
        comments: Array.isArray(parsed.comments) ? parsed.comments : [],
      };
    } catch {
      this.cache = { ...EMPTY_STATE, recentRepos: [], comments: [] };
    }
    return this.cache;
  }

  private async save(state: PersistedState): Promise<void> {
    this.cache = state;
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    const tmpPath = `${this.stateFile}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmpPath, this.stateFile);
  }

  async getActiveRepo(): Promise<string | null> {
    const state = await this.load();
    return state.activeRepo;
  }

  async getRecentRepos(): Promise<string[]> {
    const state = await this.load();
    return state.recentRepos;
  }

  async setActiveRepo(repoRoot: string): Promise<string[]> {
    const state = await this.load();
    const recent = [repoRoot, ...state.recentRepos.filter((r) => r !== repoRoot)].slice(0, 12);
    await this.save({ ...state, activeRepo: repoRoot, recentRepos: recent });
    return recent;
  }

  async getComments(repoRoot: string): Promise<ReviewComment[]> {
    const state = await this.load();
    return state.comments.filter((c) => c.repoRoot === repoRoot);
  }

  async addComment(input: Omit<ReviewComment, 'id' | 'createdAt'>): Promise<ReviewComment[]> {
    const state = await this.load();
    const next: ReviewComment = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    const comments = [...state.comments, next];
    await this.save({ ...state, comments });
    return comments.filter((c) => c.repoRoot === input.repoRoot);
  }

  async updateComment(repoRoot: string, id: string, body: string): Promise<ReviewComment[]> {
    const state = await this.load();
    const comments = state.comments.map((c) => (c.id === id ? { ...c, body } : c));
    await this.save({ ...state, comments });
    return comments.filter((c) => c.repoRoot === repoRoot);
  }

  async deleteComment(repoRoot: string, id: string): Promise<ReviewComment[]> {
    const state = await this.load();
    const comments = state.comments.filter((c) => c.id !== id);
    await this.save({ ...state, comments });
    return comments.filter((c) => c.repoRoot === repoRoot);
  }

  async clearComments(repoRoot: string): Promise<ReviewComment[]> {
    const state = await this.load();
    const comments = state.comments.filter((c) => c.repoRoot !== repoRoot);
    await this.save({ ...state, comments });
    return [];
  }
}
