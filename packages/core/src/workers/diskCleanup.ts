/**
 * VS-1146: disk cleanup after agents finish work.
 *
 * A finished worker's checkout keeps its derived build outputs (`node_modules`, `bin`, `obj`, caches)
 * forever when the home is kept for unlanded work; on 2026-12-30 that was about 26 GB across 18
 * worker homes on a 99 % full filesystem. This module removes only git-ignored outputs whose name is
 * on a fixed allowlist and which contain no tracked file, so work — committed, modified or untracked
 * and not ignored — is never touched. It also bounds `archive/workers` by age and a configurable
 * count, and offers the same cleanup for project clones only on explicit request.
 */
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Agent, Project } from '@weave-ai/shared';
import type { WorkspaceContext } from '../context.js';
import type {
  Actor, BuildOutputCleanupEntry, CleanBuildOutputsResult, CleanProjectClonesResult, CloneCleanupEntry,
  PruneArchivesResult, PrunedArchiveEntry,
} from '../api.js';
import { recordActivity } from '../events.js';
import { git } from '../util/git.js';
import { measureBytes } from './retained.js';

const DAY_MS = 86_400_000;
const LIVE = "('provisioning','active','running','paused','error')";
const GIT_TIMEOUT_MS = 30_000;

/** Directory names that are derived build/dependency/cache output, never source. */
export const DERIVED_OUTPUT_NAMES: readonly string[] = [
  'node_modules', 'bin', 'obj', 'dist', 'build', '.next', '.turbo', '.cache', 'coverage',
  '__pycache__', '.pytest_cache', '.venv',
];

export interface DerivedCandidate { path: string; bytes: number }
export interface DerivedCleanupPlan {
  root: string;
  remove: DerivedCandidate[];
  skipped: Array<{ path: string; reason: string }>;
  bytes: number;
  error: string | null;
}

/**
 * Pure decision over the worktree's git file lists: map each ignored file to the topmost allowlisted
 * directory on its path, and drop any candidate that has a tracked file beneath it.
 */
export function decideDerivedOutputs(ignoredFiles: string[], trackedFiles: string[]): { remove: string[]; skipped: Array<{ path: string; reason: string }> } {
  const candidates = new Set<string>();
  for (const file of ignoredFiles) {
    const parts = file.replace(/^\.\//, '').split('/').filter(Boolean);
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (DERIVED_OUTPUT_NAMES.includes(part)) { candidates.add(prefix); break; }
    }
  }
  const remove: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  for (const candidate of [...candidates].sort()) {
    const tracked = trackedFiles.some((f) => f === candidate || f.startsWith(`${candidate}/`));
    if (tracked) skipped.push({ path: candidate, reason: 'contains tracked files' });
    else remove.push(candidate);
  }
  return { remove, skipped };
}

function splitZ(stdout: string): string[] {
  return stdout.split('\0').map((s) => s.trim()).filter(Boolean);
}

function insideRoot(root: string, rel: string): string | null {
  const full = resolve(root, rel);
  const base = resolve(root);
  return full === base || full.startsWith(`${base}${sep}`) ? full : null;
}

/** Read a checkout's git state and plan its derived-output removals without changing anything. */
export async function planDerivedOutputs(root: string): Promise<DerivedCleanupPlan> {
  const empty: DerivedCleanupPlan = { root, remove: [], skipped: [], bytes: 0, error: null };
  if (!existsSync(root)) return empty;
  const ignored = await git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], root, GIT_TIMEOUT_MS);
  if (!ignored.ok) return { ...empty, error: `git ls-files --ignored failed: ${ignored.stderr.trim().slice(0, 200)}` };
  const tracked = await git(['ls-files', '-z'], root, GIT_TIMEOUT_MS);
  if (!tracked.ok) return { ...empty, error: `git ls-files failed: ${tracked.stderr.trim().slice(0, 200)}` };
  const decision = decideDerivedOutputs(splitZ(ignored.stdout), splitZ(tracked.stdout));
  const remove: DerivedCandidate[] = [];
  const skipped = [...decision.skipped];
  let bytes = 0;
  for (const rel of decision.remove) {
    const full = insideRoot(root, rel);
    if (!full) { skipped.push({ path: rel, reason: 'outside the checkout' }); continue; }
    try {
      const st = lstatSync(full);
      if (!st.isDirectory() || st.isSymbolicLink()) { skipped.push({ path: rel, reason: 'not a directory' }); continue; }
    } catch { continue; }
    const size = (await measureBytes(full)) ?? 0;
    remove.push({ path: rel, bytes: size });
    bytes += size;
  }
  return { root, remove, skipped, bytes, error: null };
}

/** Remove the planned directories; returns what was removed and the bytes freed. */
export function applyDerivedOutputs(plan: DerivedCleanupPlan): { removed: string[]; bytes: number; failed: Array<{ path: string; error: string }> } {
  const removed: string[] = [];
  let bytes = 0;
  const failed: Array<{ path: string; error: string }> = [];
  for (const candidate of plan.remove) {
    const full = insideRoot(plan.root, candidate.path);
    if (!full) { failed.push({ path: candidate.path, error: 'outside the checkout' }); continue; }
    try {
      rmSync(full, { recursive: true, force: true });
      removed.push(candidate.path);
      bytes += candidate.bytes;
    } catch (e) {
      failed.push({ path: candidate.path, error: String(e) });
    }
  }
  return { removed, bytes, failed };
}

/**
 * Clean one checkout's derived outputs, recording an activity entry per agent when something was
 * actually removed. Used by retirement and by the backlog sweep.
 */
export async function cleanWorktreeOutputs(
  ctx: WorkspaceContext, actor: Actor, agent: Pick<Agent, 'id' | 'ticketId' | 'name'>, root: string, opts: { dryRun?: boolean } = {},
): Promise<{ paths: string[]; bytes: number; error: string | null }> {
  const plan = await planDerivedOutputs(root);
  if (plan.error) return { paths: [], bytes: 0, error: plan.error };
  if (!plan.remove.length) return { paths: [], bytes: 0, error: null };
  const paths = plan.remove.map((c) => c.path);
  if (opts.dryRun) return { paths, bytes: plan.bytes, error: null };
  const applied = applyDerivedOutputs(plan);
  if (!applied.removed.length && applied.failed.length) {
    return { paths: [], bytes: 0, error: applied.failed.map((f) => `${f.path}: ${f.error}`).join('; ').slice(0, 500) };
  }
  recordActivity(ctx.db, ctx.workspaceId, actor, 'worker.build_outputs_cleaned', 'agent', agent.id, {
    paths: applied.removed, bytes: applied.bytes, failed: applied.failed.length,
  }, agent.ticketId);
  ctx.log('daemon').info({ workerId: agent.id, paths: applied.removed, bytes: applied.bytes, failed: applied.failed.length }, 'worker build outputs cleaned');
  return { paths: applied.removed, bytes: applied.bytes, error: null };
}

/** Remove derived build outputs from every finished worker/planner home under `workers/`. */
export async function cleanFinishedWorkerOutputs(ctx: WorkspaceContext, actor: Actor, opts: { dryRun: boolean }): Promise<CleanBuildOutputsResult> {
  const result: CleanBuildOutputsResult = { dryRun: opts.dryRun, candidates: [], cleaned: [], failed: [], bytes: 0 };
  if (!existsSync(ctx.paths.workers)) return result;
  for (const entry of readdirSync(ctx.paths.workers, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = entry.name;
    const home = join(ctx.paths.workers, directory);
    const wt = join(home, 'work');
    if (!existsSync(wt)) continue;
    const agent = ctx.db.get<Agent>('SELECT * FROM agents WHERE id = ? AND workspace_id = ?', [directory, ctx.workspaceId]);
    if (!agent) continue;
    if (agent.kind !== 'worker' && agent.kind !== 'planner') continue;
    if (agent.status !== 'retired' && agent.status !== 'done') continue;
    const plan = await planDerivedOutputs(wt);
    if (plan.error) { result.failed.push({ workerId: agent.id, error: plan.error }); continue; }
    if (!plan.remove.length) continue;
    const ticket = agent.ticketId
      ? ctx.db.get<{ identifier: string }>('SELECT identifier FROM tickets WHERE id = ?', [agent.ticketId])?.identifier ?? null
      : null;
    const item: BuildOutputCleanupEntry = {
      workerId: agent.id, directory, name: agent.name, status: agent.status, ticket,
      paths: plan.remove.map((c) => c.path), bytes: plan.bytes,
    };
    result.candidates.push(item);
    if (opts.dryRun) continue;
    const applied = applyDerivedOutputs(plan);
    if (!applied.removed.length && applied.failed.length) {
      result.failed.push({ workerId: agent.id, error: applied.failed.map((f) => `${f.path}: ${f.error}`).join('; ').slice(0, 500) });
      continue;
    }
    result.cleaned.push({ ...item, paths: applied.removed, bytes: applied.bytes });
    result.bytes += applied.bytes;
    recordActivity(ctx.db, ctx.workspaceId, actor, 'worker.build_outputs_cleaned', 'agent', agent.id, {
      paths: applied.removed, bytes: applied.bytes, failed: applied.failed.length,
    }, agent.ticketId);
    ctx.log('daemon').info({ workerId: agent.id, paths: applied.removed, bytes: applied.bytes }, 'worker build outputs cleaned');
  }
  if (opts.dryRun) result.bytes = result.candidates.reduce((n, c) => n + c.bytes, 0);
  return result;
}

interface ArchiveCandidate { directory: string; path: string; atMs: number; protectedReason: string | null }

/** Bound `archive/workers` by age and count, never pruning an entry with `work/` or a live agent. */
export async function pruneWorkerArchives(
  ctx: WorkspaceContext, actor: Actor, opts: { dryRun: boolean; now?: number },
): Promise<PruneArchivesResult> {
  const windowDays = ctx.config.defaults.workerArchiveDays ?? 30;
  const maxCount = ctx.config.defaults.workerArchiveMaxCount ?? 50;
  const now = opts.now ?? Date.now();
  const cutoff = now - windowDays * DAY_MS;
  const result: PruneArchivesResult = { dryRun: opts.dryRun, windowDays, maxCount, pruned: [], kept: [], bytes: 0 };
  if (!existsSync(ctx.paths.archive)) return result;
  const entries: ArchiveCandidate[] = [];
  for (const entry of readdirSync(ctx.paths.archive, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(ctx.paths.archive, entry.name);
    const hasWork = existsSync(join(dir, 'work'));
    const agent = ctx.db.get<{ status: string; retiredAt: string | null }>(
      'SELECT status, retired_at AS retiredAt FROM agents WHERE id = ? AND workspace_id = ?', [entry.name, ctx.workspaceId],
    );
    let atMs = agent?.retiredAt ? Date.parse(agent.retiredAt) : NaN;
    if (!Number.isFinite(atMs)) {
      try { atMs = statSync(dir).mtimeMs; } catch { continue; }
    }
    const agentStatus = agent?.status ?? null;
    const protectedReason = hasWork ? 'contains a work/ checkout'
      : agentStatus !== null && agentStatus !== 'retired' && agentStatus !== 'done' ? `agent is ${agentStatus}`
        : null;
    entries.push({ directory: entry.name, path: dir, atMs, protectedReason });
  }
  entries.sort((a, b) => b.atMs - a.atMs || a.directory.localeCompare(b.directory));
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.protectedReason) { result.kept.push({ directory: e.directory, reason: e.protectedReason }); continue; }
    const aged = e.atMs <= cutoff;
    const overCap = maxCount > 0 && i >= maxCount;
    if (!aged && !overCap) continue;
    const bytes = await measureBytes(e.path);
    if (!opts.dryRun) {
      try { rmSync(e.path, { recursive: true, force: true }); }
      catch (err) {
        ctx.log('daemon').warn({ directory: e.directory, err: String(err) }, 'worker archive removal failed');
        result.kept.push({ directory: e.directory, reason: `removal failed: ${String(err).slice(0, 200)}` });
        continue;
      }
      recordActivity(ctx.db, ctx.workspaceId, actor, 'worker.archive_pruned', 'directory', e.directory, {
        reason: aged ? 'age' : 'count', bytes, windowDays, maxCount,
      });
    }
    const pruned: PrunedArchiveEntry = { directory: e.directory, bytes, reason: aged ? 'age' : 'count' };
    result.pruned.push(pruned);
    result.bytes += bytes ?? 0;
  }
  if (!opts.dryRun && result.pruned.length) ctx.log('daemon').info({ pruned: result.pruned.length, bytes: result.bytes }, 'worker archives pruned');
  return result;
}

function logArchive(ctx: WorkspaceContext) { return ctx.log('daemon'); }

/** Clean derived outputs from project clones — only on explicit opt-in and only with no live worker. */
export async function cleanProjectClones(ctx: WorkspaceContext, actor: Actor, opts: { dryRun: boolean }): Promise<CleanProjectClonesResult> {
  const result: CleanProjectClonesResult = { enabled: true, dryRun: opts.dryRun, entries: [], skipped: [], bytes: 0 };
  const projects = ctx.db.all<Project>('SELECT * FROM projects WHERE workspace_id = ?', [ctx.workspaceId]);
  for (const project of projects) {
    if (!project.clonePath || !existsSync(project.clonePath)) continue;
    const live = ctx.db.get<{ id: string }>(
      `SELECT id FROM agents WHERE workspace_id = ? AND project_id = ? AND status IN ${LIVE}
         AND (kind IN ('worker','planner') OR (kind = 'session' AND ticket_id IS NOT NULL)) LIMIT 1`,
      [ctx.workspaceId, project.id],
    );
    if (live) { result.skipped.push({ projectId: project.id, slug: project.slug, reason: 'has a live worker checkout' }); continue; }
    const plan = await planDerivedOutputs(project.clonePath);
    if (plan.error) { result.skipped.push({ projectId: project.id, slug: project.slug, reason: plan.error }); continue; }
    if (!plan.remove.length) continue;
    const item: CloneCleanupEntry = {
      projectId: project.id, slug: project.slug, clonePath: project.clonePath,
      paths: plan.remove.map((c) => c.path), bytes: plan.bytes,
    };
    if (opts.dryRun) { result.entries.push(item); result.bytes += item.bytes; continue; }
    const applied = applyDerivedOutputs(plan);
    if (!applied.removed.length && applied.failed.length) {
      result.skipped.push({ projectId: project.id, slug: project.slug, reason: applied.failed.map((f) => `${f.path}: ${f.error}`).join('; ').slice(0, 300) });
      continue;
    }
    result.entries.push({ ...item, paths: applied.removed, bytes: applied.bytes });
    result.bytes += applied.bytes;
    recordActivity(ctx.db, ctx.workspaceId, actor, 'project.build_outputs_cleaned', 'project', project.id, {
      paths: applied.removed, bytes: applied.bytes, failed: applied.failed.length,
    });
  }
  return result;
}
