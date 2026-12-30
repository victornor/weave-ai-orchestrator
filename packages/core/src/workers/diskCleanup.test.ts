import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nowIso } from '@weave-ai/db';
import type { Actor } from '../api.js';
import { makeHarness, type TestHarness } from '../testing/context.js';
import { git } from '../util/git.js';
import { createWorkersService } from './index.js';
import { decideDerivedOutputs, pruneWorkerArchives, cleanFinishedWorkerOutputs, cleanProjectClones } from './diskCleanup.js';

const SYSTEM: Actor = { kind: 'system', id: null };
const DAY = 86_400_000;

async function initRepo(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\nbin/\nbin/out/\nobj/\n.cache/\ndist/\n', 'utf8');
  writeFileSync(join(dir, 'README.md'), '# api\n', 'utf8');
  await git(['add', '.'], dir);
  await git(['commit', '-m', 'init'], dir);
}

function seedIgnoredOutputs(wt: string): void {
  mkdirSync(join(wt, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(wt, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n', 'utf8');
  mkdirSync(join(wt, 'src', 'backend', 'bin', 'Debug'), { recursive: true });
  writeFileSync(join(wt, 'src', 'backend', 'bin', 'Debug', 'app.dll'), 'x'.repeat(2048), 'utf8');
  mkdirSync(join(wt, 'src', 'backend', 'obj', 'Release'), { recursive: true });
  writeFileSync(join(wt, 'src', 'backend', 'obj', 'Release', 'app.o'), 'y'.repeat(2048), 'utf8');
  mkdirSync(join(wt, '.cache', 'vite'), { recursive: true });
  writeFileSync(join(wt, '.cache', 'vite', 'dep'), 'z', 'utf8');
}

describe('decideDerivedOutputs', () => {
  it('maps ignored files to the topmost allowlisted directory', () => {
    const d = decideDerivedOutputs(
      ['node_modules/pkg/index.js', 'src/backend/bin/Debug/a.dll', 'src/backend/obj/a.o', '.cache/x', 'docs/readme.md'],
      ['.gitignore', 'README.md'],
    );
    expect(d.remove).toEqual(['.cache', 'node_modules', 'src/backend/bin', 'src/backend/obj']);
    expect(d.skipped).toEqual([]);
  });

  it('skips an allowlisted directory that holds a tracked file', () => {
    const d = decideDerivedOutputs(['bin/out/tmp', 'obj/a.o'], ['bin/tool.sh']);
    expect(d.remove).toEqual(['obj']);
    expect(d.skipped).toEqual([{ path: 'bin', reason: 'contains tracked files' }]);
  });
});

describe('derived build-output cleanup (VS-1146)', () => {
  let h: TestHarness;
  let clonePath: string;

  beforeEach(async () => {
    h = makeHarness();
    clonePath = h.db.get<{ clonePath: string }>('SELECT clone_path FROM projects WHERE id = ?', [h.projectId])!.clonePath;
    await initRepo(clonePath);
  });
  afterEach(() => h.cleanup());

  async function worktreeFor(over: Record<string, unknown> = {}): Promise<{ id: string; wt: string; home: string }> {
    const id = h.addWorker(null, { status: 'done', updatedAt: new Date().toISOString(), lastRunAt: new Date().toISOString(), ...over });
    const home = join(h.ctx.paths.workers, id);
    const wt = join(home, 'work');
    await initRepo(wt);
    return { id, wt, home };
  }

  it('removes ignored build outputs from an unlanded copy and keeps its work', async () => {
    const { id, wt } = await worktreeFor();
    writeFileSync(join(wt, 'README.md'), '# modified work\n', 'utf8');
    writeFileSync(join(wt, 'notes.md'), 'untracked work\n', 'utf8');
    seedIgnoredOutputs(wt);

    const r = await cleanFinishedWorkerOutputs(h.ctx, SYSTEM, { dryRun: false });

    expect(r.cleaned.map((c) => c.workerId)).toEqual([id]);
    expect(r.bytes).toBeGreaterThan(2048);
    expect(existsSync(join(wt, 'node_modules'))).toBe(false);
    expect(existsSync(join(wt, 'src', 'backend', 'bin'))).toBe(false);
    expect(existsSync(join(wt, 'src', 'backend', 'obj'))).toBe(false);
    expect(existsSync(join(wt, '.cache'))).toBe(false);
    expect(readFileSync(join(wt, 'README.md'), 'utf8')).toBe('# modified work\n');
    expect(readFileSync(join(wt, 'notes.md'), 'utf8')).toBe('untracked work\n');
    const activity = h.db.get("SELECT * FROM activity WHERE action = 'worker.build_outputs_cleaned' AND entity_id = ?", [id]);
    expect(activity).toBeTruthy();
  });

  it('keeps a tracked bin directory and its contents', async () => {
    const { wt } = await worktreeFor();
    mkdirSync(join(wt, 'bin', 'out'), { recursive: true });
    writeFileSync(join(wt, 'bin', 'tool.sh'), '#!/bin/sh\necho hi\n', 'utf8');
    await git(['add', '-f', 'bin/tool.sh'], wt);
    await git(['commit', '-m', 'feat: tracked bin'], wt);
    writeFileSync(join(wt, 'bin', 'out', 'tmp'), 'generated', 'utf8');

    const r = await cleanFinishedWorkerOutputs(h.ctx, SYSTEM, { dryRun: false });

    expect(r.cleaned).toEqual([]);
    expect(existsSync(join(wt, 'bin', 'tool.sh'))).toBe(true);
    expect(existsSync(join(wt, 'bin', 'out', 'tmp'))).toBe(true);
  });

  it('dry-run reports candidates and bytes and removes nothing', async () => {
    const { wt } = await worktreeFor();
    seedIgnoredOutputs(wt);

    const r = await cleanFinishedWorkerOutputs(h.ctx, SYSTEM, { dryRun: true });

    expect(r.dryRun).toBe(true);
    expect(r.candidates).toHaveLength(1);
    expect(r.cleaned).toEqual([]);
    expect(r.bytes).toBeGreaterThan(2048);
    expect(existsSync(join(wt, 'node_modules'))).toBe(true);
  });

  it('never touches a live worker', async () => {
    const { wt } = await worktreeFor({ status: 'active' });
    seedIgnoredOutputs(wt);

    const r = await cleanFinishedWorkerOutputs(h.ctx, SYSTEM, { dryRun: false });

    expect(r.candidates).toEqual([]);
    expect(existsSync(join(wt, 'node_modules'))).toBe(true);
  });

  it('keeps a dirty worktree and never touches its modified or untracked files', async () => {
    const { id, wt } = await worktreeFor();
    mkdirSync(join(wt, 'node_modules', 'p'), { recursive: true });
    writeFileSync(join(wt, 'node_modules', 'p', 'x.js'), 'x', 'utf8');
    writeFileSync(join(wt, 'README.md'), '# dirty\n', 'utf8');
    writeFileSync(join(wt, 'scratch.txt'), 'untracked\n', 'utf8');

    const workers = createWorkersService(h.ctx, h.deps);
    const homes = await workers.reclaimFinishedHomes(SYSTEM, { dryRun: false, ignoreAge: true });
    expect(homes.reclaimed).toEqual([]);
    expect(homes.skipped.find((s) => s.workerId === id)!.reason).toMatch(/uncommitted changes/);
    expect(existsSync(join(wt, 'README.md'))).toBe(true);
    expect(existsSync(join(wt, 'scratch.txt'))).toBe(true);

    const r = await cleanFinishedWorkerOutputs(h.ctx, SYSTEM, { dryRun: false });
    expect(r.cleaned.map((c) => c.workerId)).toEqual([id]);
    expect(existsSync(join(wt, 'node_modules'))).toBe(false);
    expect(readFileSync(join(wt, 'README.md'), 'utf8')).toBe('# dirty\n');
    expect(readFileSync(join(wt, 'scratch.txt'), 'utf8')).toBe('untracked\n');
  });

  it('cleans project clone outputs only with the explicit opt-in and no live worker', async () => {
    seedIgnoredOutputs(clonePath);
    const done = await cleanProjectClones(h.ctx, SYSTEM, { dryRun: true });
    expect(done.entries.map((e) => e.slug)).toEqual(['api']);
    expect(existsSync(join(clonePath, 'node_modules'))).toBe(true);

    const liveId = h.addWorker(null, { status: 'active' });
    const skipped = await cleanProjectClones(h.ctx, SYSTEM, { dryRun: false });
    expect(skipped.entries).toEqual([]);
    expect(skipped.skipped[0]).toMatchObject({ slug: 'api', reason: 'has a live worker checkout' });
    expect(existsSync(join(clonePath, 'node_modules'))).toBe(true);

    h.db.update('agents', liveId, { status: 'done' });
    const cleaned = await cleanProjectClones(h.ctx, SYSTEM, { dryRun: false });
    expect(cleaned.entries.map((e) => e.slug)).toEqual(['api']);
    expect(cleaned.bytes).toBeGreaterThan(2048);
    expect(existsSync(join(clonePath, 'node_modules'))).toBe(false);
    expect(existsSync(join(clonePath, 'README.md'))).toBe(true);
  });

  it('cleanDisk reports bytes per category and only includes clones when asked', async () => {
    const workers = createWorkersService(h.ctx, h.deps);
    const { wt } = await worktreeFor();
    seedIgnoredOutputs(wt);
    seedIgnoredOutputs(clonePath);
    const oldArchive = h.addWorker(null, { status: 'retired', retiredAt: new Date(Date.now() - 60 * DAY).toISOString() });
    mkdirSync(join(h.ctx.paths.archive, oldArchive), { recursive: true });

    const noClones = await workers.cleanDisk(SYSTEM, { dryRun: true });
    expect(noClones.includeClones).toBe(false);
    expect(noClones.clones.enabled).toBe(false);
    expect(noClones.clones.entries).toEqual([]);
    expect(noClones.buildOutputs.candidates).toHaveLength(1);
    expect(noClones.archives.pruned.map((p) => p.directory)).toEqual([oldArchive]);
    expect(noClones.bytes.total).toBe(noClones.bytes.buildOutputs + noClones.bytes.archives + noClones.bytes.homes + noClones.bytes.clones);
    expect(noClones.bytes.buildOutputs).toBeGreaterThan(0);
    expect(existsSync(join(wt, 'node_modules'))).toBe(true);
    expect(existsSync(join(clonePath, 'node_modules'))).toBe(true);

    const withClones = await workers.cleanDisk(SYSTEM, { dryRun: true, includeClones: true });
    expect(withClones.clones.entries.map((e) => e.slug)).toEqual(['api']);
    expect(withClones.bytes.clones).toBeGreaterThan(0);
    expect(withClones.bytes.total).toBeGreaterThan(noClones.bytes.total);
  });
});

describe('worker archive retention (VS-1146)', () => {
  let h: TestHarness;
  beforeEach(() => { h = makeHarness(); mkdirSync(h.ctx.paths.archive, { recursive: true }); });
  afterEach(() => h.cleanup());

  it('prunes by age, keeps recent entries, and protects checkout-bearing or non-finished agents', async () => {
    const now = Date.now();
    const old = h.addWorker(null, { status: 'retired', retiredAt: new Date(now - 60 * DAY).toISOString() });
    const recent = h.addWorker(null, { status: 'retired', retiredAt: new Date(now - 5 * DAY).toISOString() });
    const withWork = h.addWorker(null, { status: 'retired', retiredAt: new Date(now - 60 * DAY).toISOString() });
    const active = h.addWorker(null, { status: 'active', updatedAt: new Date(now - 60 * DAY).toISOString() });
    for (const id of [old, recent, withWork, active]) mkdirSync(join(h.ctx.paths.archive, id), { recursive: true });
    mkdirSync(join(h.ctx.paths.archive, withWork, 'work'), { recursive: true });

    const r = await pruneWorkerArchives(h.ctx, SYSTEM, { dryRun: false, now });
    expect(r.pruned.map((p) => p.directory)).toEqual([old]);
    expect(existsSync(join(h.ctx.paths.archive, old))).toBe(false);
    expect(existsSync(join(h.ctx.paths.archive, recent))).toBe(true);
    expect(existsSync(join(h.ctx.paths.archive, withWork))).toBe(true);
    expect(existsSync(join(h.ctx.paths.archive, active))).toBe(true);
    expect(r.kept.find((k) => k.directory === withWork)!.reason).toMatch(/work\//);
    expect(r.kept.find((k) => k.directory === active)!.reason).toMatch(/agent is active/);
  });

  it('prunes entries beyond workerArchiveMaxCount even inside the age window', async () => {
    const now = Date.now();
    h.ctx.config.defaults.workerArchiveMaxCount = 2;
    const ages = [5, 4, 3].map((days) => h.addWorker(null, { status: 'retired', retiredAt: new Date(now - days * DAY).toISOString() }));
    for (const id of ages) mkdirSync(join(h.ctx.paths.archive, id), { recursive: true });

    const r = await pruneWorkerArchives(h.ctx, SYSTEM, { dryRun: false, now });
    expect(r.pruned).toHaveLength(1);
    expect(r.pruned[0]!.directory).toBe(ages[0]);
    expect(r.pruned[0]!.reason).toBe('count');
    expect(existsSync(join(h.ctx.paths.archive, ages[0]!))).toBe(false);
    expect(existsSync(join(h.ctx.paths.archive, ages[1]!))).toBe(true);
    expect(existsSync(join(h.ctx.paths.archive, ages[2]!))).toBe(true);
  });

  it('dry-run prunes nothing and reports the same candidates', async () => {
    const old = h.addWorker(null, { status: 'retired', retiredAt: new Date(Date.now() - 60 * DAY).toISOString() });
    mkdirSync(join(h.ctx.paths.archive, old), { recursive: true });
    const r = await pruneWorkerArchives(h.ctx, SYSTEM, { dryRun: true });
    expect(r.pruned.map((p) => p.directory)).toEqual([old]);
    expect(existsSync(join(h.ctx.paths.archive, old))).toBe(true);
  });
});
