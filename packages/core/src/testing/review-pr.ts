import { mkdirSync } from 'node:fs';
import { newId, nowIso } from '@weave-ai/db';
import type { TestHarness } from './context.js';
import { git } from '../util/git.js';

export const reviewPr = {
  url: 'https://example.com/acme/api/pull/1', baseRefName: 'main', headRefName: 'ac/test-review', isCrossRepository: false,
};

export async function publishReviewHead(h: TestHarness, ticketId: string): Promise<string> {
  const path = h.db.get<{ clonePath: string }>('SELECT clone_path FROM projects WHERE id = ?', [h.projectId])!.clonePath;
  mkdirSync(path, { recursive: true });
  const branch = reviewPr.headRefName;
  await git(['init', '-b', branch], path);
  await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', `review-${Date.now()}-${Math.random()}`], path);
  if (!h.db.get('SELECT id FROM worktrees WHERE ticket_id = ?', [ticketId])) {
    h.db.insert('worktrees', { id: newId(), projectId: h.projectId, ticketId, agentId: null, provider: 'git', path, branch, status: 'active', createdAt: nowIso() });
  }
  return (await git(['rev-parse', 'HEAD'], path)).stdout.trim();
}
