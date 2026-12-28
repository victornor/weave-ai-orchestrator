import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { newId, nowIso } from '@weave-ai/db';
import type { Project } from '@weave-ai/shared';
import type { ForgeAdapter } from '@weave-ai/plugin-sdk';
import { makeHarness, fakeWake, fakeSpecs, type TestHarness } from '../testing/context.js';
import { createTicketsService } from './service.js';
import { createDecisionsService } from '../decisions/service.js';
import { setPushedHeadReadPolicyForTests } from './archive-before-merge.js';
import { git } from '../util/git.js';
import type { Actor, DecisionsService, TicketsService } from '../api.js';

const AGENT: Actor = { kind: 'agent', id: 'worker-1', runId: 'run-1' };
const HUMAN: Actor = { kind: 'human', id: 'victor' };

/**
 * VS-1123: a single human approval must land a ticket even when the daemon's own landing prep
 * (rebase/archive) pushes a new head and the forge read lags; and stale local/cached heads must
 * never block raising a fresh merge card. Real tickets, decisions and git repos throughout.
 */
describe('landing approval stability (VS-1123)', () => {
  let h: TestHarness;
  let tickets: TicketsService;
  let decisions: DecisionsService;
  let dir: string;
  let origin: string;
  let clone: string;
  let prBranch: Map<string, string>;
  let mergedAt: Map<string, string>;
  let nextPrNumber: number;

  const commit = async (repo: string, file: string, body: string, message: string): Promise<void> => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), body);
    await git(['add', '.'], repo);
    await git(['commit', '-m', message], repo);
  };
  const head = async (repo: string, ref = 'HEAD'): Promise<string> => (await git(['rev-parse', ref], repo)).stdout.trim();
  const remoteHead = async (branch: string): Promise<string> => {
    const r = await git(['ls-remote', origin, branch], clone, 30_000);
    return r.stdout.trim().split('\t')[0] ?? '';
  };
  const conductor = (): Actor => ({ kind: 'agent', id: h.conductorId, runId: 'run-conductor' });

  beforeEach(async () => {
    h = makeHarness();
    const wake = fakeWake();
    h.services.wake = wake as never;
    h.services.knowledge = { appendDecision: vi.fn() } as never;
    h.services.specs = fakeSpecs() as never;
    h.services.openspec = {
      validateForProposed: vi.fn(async () => ({ ok: true as const, plan: '# Plan\n\n## Proposal\nbody' })),
      archiveAfterMerge: vi.fn(async () => ({ archivedAs: null, skipped: 'nothing to backfill' })),
    } as never;
    h.services.workers = {
      spawnForTicket: vi.fn(async (_a: Actor, ticketId: string) => ({ id: h.addWorker(ticketId) })),
      retireIfLanded: vi.fn(async () => ({ retired: true })),
    } as never;

    dir = mkdtempSync(join(tmpdir(), 'ac-landing-stability-'));
    origin = join(dir, 'origin');
    clone = join(dir, 'clone');
    await git(['init', '-b', 'main', origin], dir);
    await git(['config', 'user.email', 'test@example.com'], origin);
    await git(['config', 'user.name', 'Test'], origin);
    await git(['config', 'receive.denyCurrentBranch', 'ignore'], origin);
    await commit(origin, 'README.md', '# api\n', 'init');
    await git(['clone', origin, clone], dir);
    await git(['config', 'user.email', 'test@example.com'], clone);
    await git(['config', 'user.name', 'Test'], clone);

    h.db.update('projects', h.projectId, {
      clonePath: clone, gitUrl: 'git@example.com:acme/api.git', defaultBranch: 'main', landingBranch: null,
      policiesJson: { deliveryMode: 'pr', requireCi: false },
    });
    h.services.projects = {
      get: () => ({
        id: h.projectId, workspaceId: h.workspaceId, slug: 'api', name: 'API', gitUrl: 'git@example.com:acme/api.git',
        defaultBranch: 'main', landingBranch: null, clonePath: clone, maxWorkers: 4, setupCommand: null,
        worktreeProvider: 'git', openspecEnabled: true, openspecVersion: null, knowledgeRepoEnabled: false, knowledgeSwitch: null,
        policies: { deliveryMode: 'pr', requireCi: false },
        status: 'ready', syncState: 'in_sync', primaryCloneSyncedHead: null, lastFetchedAt: null, errorText: null,
      } satisfies Project),
    } as never;

    tickets = createTicketsService(h.ctx, h.deps);
    decisions = createDecisionsService(h.ctx, h.deps);
    h.services.tickets = tickets;
    h.services.decisions = decisions;

    prBranch = new Map();
    mergedAt = new Map();
    nextPrNumber = 100;
    setPushedHeadReadPolicyForTests({ attempts: 5, delayMs: 0 });
  });

  afterEach(async () => {
    setPushedHeadReadPolicyForTests(null);
    await tickets.stop();
    h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const prUrlFor = (branch: string): string => {
    const url = `https://example.com/acme/api/pull/${nextPrNumber++}`;
    prBranch.set(url, branch);
    return url;
  };

  /** A real squash merge of `branch` into `main` on the origin remote, like `gh pr merge --squash`. */
  async function realSquashMerge(branch: string): Promise<string> {
    const src = `squash-src-${branch.replace(/[^a-z0-9]+/gi, '-')}`;
    await git(['fetch', origin, `${branch}:${src}`], clone);
    await git(['checkout', 'main'], clone);
    const merge = await git(['merge', '--squash', src], clone);
    if (!merge.ok) throw new Error(`squash merge failed: ${merge.stderr}`);
    await git(['commit', '-m', `feat: ${branch}`], clone);
    await git(['push', 'origin', 'main'], clone);
    return head(clone);
  }

  type PrState = Awaited<ReturnType<ForgeAdapter['prState']>>;
  function makeForge(transform?: (url: string, base: PrState) => PrState | Promise<PrState>): ForgeAdapter {
    const baseState = async (_cwd: string, url: string): Promise<PrState> => {
      const branch = prBranch.get(url) ?? '';
      const headSha = await remoteHead(branch);
      if (mergedAt.has(url)) {
        return {
          url, baseRefName: 'main', headRefName: branch, isCrossRepository: false,
          state: 'merged' as const, mergeCommit: mergedAt.get(url), ciState: 'none' as const, headSha, isDraft: false,
        };
      }
      return {
        url, baseRefName: 'main', headRefName: branch, isCrossRepository: false,
        state: 'open' as const, ciState: 'none' as const, headSha, isDraft: false, mergeable: true,
      };
    };
    const mergePr = vi.fn(async (_cwd: string, url: string) => {
      const branch = prBranch.get(url)!;
      const commitSha = await realSquashMerge(branch);
      mergedAt.set(url, commitSha);
      return { mergeCommit: commitSha };
    });
    return {
      id: 'github',
      detect: async () => true,
      prState: vi.fn(async (cwd: string, url: string) => {
        const base = await baseState(cwd, url);
        return transform ? transform(url, base) : base;
      }),
      mergePr,
    };
  }

  /** Create a branch from main with files committed and pushed; leaves the clone on main. */
  async function pushBranch(branch: string, files: Record<string, string>, message = 'feat: work'): Promise<string> {
    await git(['fetch', 'origin'], clone);
    await git(['checkout', '-B', branch, 'main'], clone);
    for (const [file, body] of Object.entries(files)) await commit(clone, file, body, message);
    await git(['push', 'origin', branch], clone);
    const tip = await head(clone, branch);
    await git(['checkout', 'main'], clone);
    return tip;
  }

  /** Land a commit directly on main in the clone and push it, so clone and origin stay in step. */
  async function landOnMain(file: string, body: string, message = 'chore: landed first'): Promise<string> {
    await git(['checkout', 'main'], clone);
    await commit(clone, file, body, message);
    await git(['push', 'origin', 'main'], clone);
    return head(clone);
  }

  function widgetSpec(): Record<string, string> {
    return {
      'openspec/specs/widgets/spec.md': '# widgets Specification\n\n## Purpose\nWidgets exist so landing approval tests can archive real changes against a spec.\n\n## Requirements\n\n### Requirement: A widget exists\nThe system SHALL have a widget.\n\n#### Scenario: One widget\n- **WHEN** asked\n- **THEN** a widget is returned\n',
    };
  }

  function changeFiles(name: string, text = 'blue'): Record<string, string> {
    return {
      [`openspec/changes/${name}/.openspec.yaml`]: 'schema: spec-driven\n',
      [`openspec/changes/${name}/proposal.md`]: '## Why\nTest.\n\n## What Changes\n- Make widgets go.\n\n## Capabilities\n\n### Modified Capabilities\n- `widgets`: adds a scenario\n',
      [`openspec/changes/${name}/specs/widgets/spec.md`]: `## MODIFIED Requirements\n\n### Requirement: A widget exists\nThe system SHALL have a widget, and it SHALL be ${text}.\n\n#### Scenario: One widget\n- **WHEN** asked\n- **THEN** a widget is returned\n\n#### Scenario: The widget is ${text}\n- **WHEN** the widget is inspected\n- **THEN** it is ${text}\n`,
      [`openspec/changes/${name}/tasks.md`]: '## 1. Widget\n\n- [x] 1.1 Make it go\n',
    };
  }

  interface Seeded { ticketId: string; branch: string; prUrl: string; }

  function seedTicket(branch: string, opts: { changeName?: string; prUrl?: string } = {}): Seeded {
    const url = opts.prUrl ?? prUrlFor(branch);
    const t = tickets.create(HUMAN, { kind: 'task', title: `Work on ${branch}`, projectId: h.projectId, assigneeRoleId: h.roleId });
    if (opts.changeName !== undefined) h.db.update('tickets', t.id, { openspecChangeName: opts.changeName });
    tickets.addWorkProduct(AGENT, t.id, { type: 'pull_request', url });
    h.db.insert('worktrees', {
      id: newId(), projectId: h.projectId, ticketId: t.id, agentId: null, provider: 'git',
      path: clone, branch, status: 'active', createdAt: nowIso(),
    });
    h.db.update('tickets', t.id, { status: 'in_progress' });
    return { ticketId: t.id, branch, prUrl: url };
  }

  const mergeCards = (ticketId: string) => decisions.list({ ticketId }).filter((d) => d.kind === 'merge_approval');

  async function approveMerge(ticketId: string, reviewedHead: string): Promise<string> {
    const card = mergeCards(ticketId).find((d) => d.status === 'open');
    if (!card) throw new Error('no open merge approval');
    await decisions.review(conductor(), card.id, { status: 'looked', note: 'the work is clean', reviewedHead });
    await decisions.answer(HUMAN, card.id, { key: 'approve' });
    return card.id;
  }

  async function deliverAndApprove(ticketId: string, liveHead: string): Promise<string> {
    const next = await tickets.transition(AGENT, ticketId, { to: 'in_review' });
    expect(next.status).toBe('in_review');
    const card = mergeCards(ticketId).find((d) => d.status === 'open');
    expect(card?.target?.['mergeBinding']).toMatchObject({ sha: liveHead });
    return approveMerge(ticketId, liveHead);
  }

  it('lands an archive-pending stale ticket under its single approval when the forge read lags after the daemon push', async () => {
    await landOnMain('openspec/specs/widgets/spec.md', widgetSpec()['openspec/specs/widgets/spec.md']!, 'chore: seed widgets spec');
    const branch = 'ac/tst-1-archive';
    const approved = await pushBranch(branch, changeFiles('add-thing'));
    await landOnMain('later.ts', 'export const later = 1;\n');
    const { ticketId } = seedTicket(branch, { changeName: 'add-thing' });

    let lagRemaining = 2;
    let lagArmed = false;
    h.ctx.registries.forges.set('github', makeForge((_url, base) => {
      if (lagArmed && base.state === 'open' && base.headSha && base.headSha !== approved && lagRemaining > 0) {
        lagRemaining -= 1;
        return { ...base, headSha: approved };
      }
      return base;
    }));

    const decisionId = await deliverAndApprove(ticketId, approved);
    expect(mergeCards(ticketId)).toHaveLength(1);
    lagArmed = true;

    const next = await tickets.mergeDone(AGENT, ticketId, {});
    expect(next.status).toBe('done');
    const prepared = await remoteHead(branch);
    expect(prepared).not.toBe(approved);
    const cards = mergeCards(ticketId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: decisionId, status: 'answered', answerKey: 'approve' });
    expect(next.delivery?.['mergeGrant']).toMatchObject({ id: decisionId, binding: { sha: prepared } });
    const spec = (await git(['show', 'main:openspec/specs/widgets/spec.md'], clone)).stdout;
    expect(spec).toMatch(/blue/);
  });

  it('merges a clean PR behind base on its approved head without rewriting it or raising another card', async () => {
    const branch = 'ac/tst-2-clean';
    const approved = await pushBranch(branch, { 'a.ts': 'export const a = 1;\n' });
    await landOnMain('later.ts', 'export const later = 1;\n');
    const { ticketId, prUrl } = seedTicket(branch);
    const forge = makeForge();
    h.ctx.registries.forges.set('github', forge);

    const decisionId = await deliverAndApprove(ticketId, approved);
    const next = await tickets.mergeDone(AGENT, ticketId, {});
    expect(next.status).toBe('done');
    expect(forge.mergePr).toHaveBeenCalledExactlyOnceWith(clone, prUrl, 'squash', approved);
    expect(await remoteHead(branch)).toBe(approved);
    expect(mergeCards(ticketId)).toHaveLength(1);
    expect(mergeCards(ticketId)[0]).toMatchObject({ id: decisionId, status: 'answered' });
  });

  it('returns a retryable pending landing when the forge never reports the prepared head, keeping the grant and landing on retry', async () => {
    setPushedHeadReadPolicyForTests({ attempts: 2, delayMs: 0 });
    const branch = 'ac/tst-3-head-pending';
    const approved = await pushBranch(branch, { 'a.ts': 'export const a = 1;\n' });
    await landOnMain('later.ts', 'export const later = 1;\n');
    const { ticketId, prUrl } = seedTicket(branch);

    let foreverLag = true;
    const forge = makeForge((_url, base) => {
      if (base.state === 'open') {
        const lagging = foreverLag && base.headSha && base.headSha !== approved ? approved : base.headSha;
        return { ...base, headSha: lagging, mergeable: false };
      }
      return base;
    });
    h.ctx.registries.forges.set('github', forge);

    const decisionId = await deliverAndApprove(ticketId, approved);
    await expect(tickets.mergeDone(AGENT, ticketId, {})).rejects.toMatchObject({ code: 'merge_checks_pending', retryable: true });
    const prepared = await remoteHead(branch);
    expect(prepared).not.toBe(approved);
    const stuck = tickets.get(ticketId);
    expect(stuck.status).toBe('merging');
    expect(stuck.delivery?.['mergeGrant']).toMatchObject({ id: decisionId, binding: { sha: prepared } });
    expect(forge.mergePr).not.toHaveBeenCalled();
    expect(mergeCards(ticketId)).toHaveLength(1);

    foreverLag = false;
    const retried = await tickets.mergeDone(AGENT, ticketId, {});
    expect(retried.status).toBe('done');
    expect(forge.mergePr).toHaveBeenCalledExactlyOnceWith(clone, prUrl, 'squash', prepared);
    expect(mergeCards(ticketId)).toHaveLength(1);
  });

  it('refreshes the merge approval from the live PR head when transition or repair sees a stale cached head', async () => {
    const branch = 'ac/tst-4-stale-cache';
    const stale = await pushBranch(branch, { 'a.ts': 'export const a = 1;\n' });
    // Advance the remote branch to live head C while leaving the local branch ref stale at A.
    await git(['checkout', branch], clone);
    await commit(clone, 'a.ts', 'export const a = 2;\n', 'feat: resolved head');
    await git(['push', 'origin', branch], clone);
    const live = await head(clone, branch);
    await git(['checkout', 'main'], clone);
    await git(['update-ref', `refs/heads/${branch}`, stale], clone);

    // Transition path: stale delivery.prHead and stale local branch ref, live forge head is C.
    const transitioned = seedTicket(branch);
    h.db.update('tickets', transitioned.ticketId, {
      deliveryJson: { prUrl: transitioned.prUrl, prHead: stale },
    });
    h.ctx.registries.forges.set('github', makeForge());
    const next = await tickets.transition(AGENT, transitioned.ticketId, { to: 'in_review' });
    expect(next.status).toBe('in_review');
    const card = mergeCards(transitioned.ticketId).find((d) => d.status === 'open');
    expect(card?.target?.['mergeBinding']).toMatchObject({ sha: live, branch, base: 'main' });
    expect(card?.context).toContain(live);

    // Repair path: an in_review ticket with no open card and the same stale caches.
    const repaired = seedTicket(branch, { prUrl: prUrlFor(branch) });
    h.db.update('tickets', repaired.ticketId, {
      status: 'in_review',
      deliveryJson: { prUrl: repaired.prUrl, prHead: stale },
    });
    const result = await tickets.repairApprovals();
    expect(result.some((r) => r.id === repaired.ticketId && r.kind === 'merge_approval')).toBe(true);
    const repairedCard = mergeCards(repaired.ticketId).find((d) => d.status === 'open');
    expect(repairedCard?.target?.['mergeBinding']).toMatchObject({ sha: live, branch, base: 'main' });
  });

  it('still refuses a card when live PR evidence conflicts with intent or has no head', async () => {
    const branch = 'ac/tst-5-bad-evidence';
    const live = await pushBranch(branch, { 'a.ts': 'export const a = 1;\n' });
    const base = seedTicket(branch);
    const wrongBase = makeForge((_url, state) => ({ ...state, baseRefName: 'edge' }));
    h.ctx.registries.forges.set('github', wrongBase);
    await expect(tickets.transition(AGENT, base.ticketId, { to: 'in_review' })).rejects.toMatchObject({ code: 'merge_unverified' });
    expect(mergeCards(base.ticketId)).toHaveLength(0);

    const closed = seedTicket(branch, { prUrl: prUrlFor(branch) });
    h.ctx.registries.forges.set('github', makeForge((_url, state) => ({ ...state, state: 'closed' as const })));
    await expect(tickets.transition(AGENT, closed.ticketId, { to: 'in_review' })).rejects.toMatchObject({ code: 'merge_unverified' });

    const noHead = seedTicket(branch, { prUrl: prUrlFor(branch) });
    h.db.update('tickets', noHead.ticketId, { status: 'in_review' });
    h.ctx.registries.forges.set('github', makeForge((_url, state) => ({ ...state, headSha: undefined })));
    const repaired = await tickets.repairApprovals();
    expect(repaired.some((r) => r.id === noHead.ticketId)).toBe(false);
    expect(mergeCards(noHead.ticketId)).toHaveLength(0);
    expect(live).toMatch(/^[0-9a-f]{40}$/);
  });

  it('rejects a conflicting branch, then lands the resolved push under one fresh approval and no further card', async () => {
    const branch = 'ac/tst-6-conflict';
    const approved = await pushBranch(branch, { 'a.ts': 'export const a = 1;\n' });
    await landOnMain('a.ts', 'export const a = 999;\n', 'feat: conflicting change landed first');
    const { ticketId } = seedTicket(branch);
    const forge = makeForge((_url, state) => ({ ...state, mergeable: false }));
    h.ctx.registries.forges.set('github', forge);

    const firstDecision = await deliverAndApprove(ticketId, approved);
    await expect(tickets.mergeDone(AGENT, ticketId, {})).rejects.toMatchObject({ code: 'merge_unverified' });
    expect(tickets.get(ticketId).status).toBe('merging');
    expect(mergeCards(ticketId)).toHaveLength(1);

    // The worker re-syncs onto the moved main, resolves the conflict and force-pushes head C.
    await git(['fetch', 'origin'], clone);
    await git(['checkout', '-B', branch, 'main'], clone);
    await commit(clone, 'a.ts', 'export const a = 777;\n', 'feat: resolve conflict');
    await git(['push', '--force-with-lease', 'origin', branch], clone);
    const resolved = await head(clone, branch);
    await git(['checkout', 'main'], clone);
    expect(resolved).not.toBe(approved);

    // The daemon notices the untrusted head, returns it to review, and raises a fresh card at C.
    await expect(tickets.mergeDone(AGENT, ticketId, {})).rejects.toMatchObject({ code: 'merge_unverified' });
    expect(tickets.get(ticketId).status).toBe('in_review');
    await tickets.repairApprovals();
    const fresh = mergeCards(ticketId).find((d) => d.status === 'open');
    expect(fresh?.target?.['mergeBinding']).toMatchObject({ sha: resolved });
    expect(fresh?.id).not.toBe(firstDecision);

    await approveMerge(ticketId, resolved);
    const landed = await tickets.mergeDone(AGENT, ticketId, {});
    expect(landed.status).toBe('done');
    // Two cards total: the original approval (consumed by the conflict) and the resolved-head approval.
    expect(mergeCards(ticketId)).toHaveLength(2);
    expect(mergeCards(ticketId).filter((d) => d.status === 'open')).toHaveLength(0);
  });

  it('lands queued approvals without head churn: the second merges its own approved head after the first lands', async () => {
    const branch1 = 'ac/tst-7-first';
    const head1 = await pushBranch(branch1, { 'one.ts': 'export const one = 1;\n' });
    const branch2 = 'ac/tst-8-second';
    const head2 = await pushBranch(branch2, { 'two.ts': 'export const two = 2;\n' });

    const first = seedTicket(branch1);
    const second = seedTicket(branch2);
    const forge = makeForge();
    h.ctx.registries.forges.set('github', forge);

    const firstDecision = await deliverAndApprove(first.ticketId, head1);
    const secondDecision = await deliverAndApprove(second.ticketId, head2);
    expect(mergeCards(first.ticketId)).toHaveLength(1);
    expect(mergeCards(second.ticketId)).toHaveLength(1);

    expect((await tickets.mergeDone(AGENT, first.ticketId, {})).status).toBe('done');
    expect((await tickets.mergeDone(AGENT, second.ticketId, {})).status).toBe('done');

    expect(await remoteHead(branch1)).toBe(head1);
    expect(await remoteHead(branch2)).toBe(head2);
    expect(forge.mergePr).toHaveBeenCalledWith(clone, first.prUrl, 'squash', head1);
    expect(forge.mergePr).toHaveBeenCalledWith(clone, second.prUrl, 'squash', head2);
    expect(mergeCards(first.ticketId)).toEqual([expect.objectContaining({ id: firstDecision, status: 'answered' })]);
    expect(mergeCards(second.ticketId)).toEqual([expect.objectContaining({ id: secondDecision, status: 'answered' })]);
  });

  it('lands a queued archive-pending ticket by preparing once under its single existing approval', async () => {
    await landOnMain('openspec/specs/widgets/spec.md', widgetSpec()['openspec/specs/widgets/spec.md']!, 'chore: seed widgets spec');
    const branch1 = 'ac/tst-9-queued-first';
    const head1 = await pushBranch(branch1, { 'one.ts': 'export const one = 1;\n' });
    const branch2 = 'ac/tst-10-queued-archive';
    const head2 = await pushBranch(branch2, changeFiles('add-queued'));

    const first = seedTicket(branch1);
    const second = seedTicket(branch2, { changeName: 'add-queued' });
    let lagRemaining = 1;
    let lagArmed = false;
    h.ctx.registries.forges.set('github', makeForge((_url, base) => {
      if (lagArmed && base.state === 'open' && base.headSha && base.headSha !== head2 && lagRemaining > 0) {
        lagRemaining -= 1;
        return { ...base, headSha: head2 };
      }
      return base;
    }));

    await deliverAndApprove(first.ticketId, head1);
    const secondDecision = await deliverAndApprove(second.ticketId, head2);
    expect((await tickets.mergeDone(AGENT, first.ticketId, {})).status).toBe('done');
    lagArmed = true;
    expect((await tickets.mergeDone(AGENT, second.ticketId, {})).status).toBe('done');

    const prepared = await remoteHead(branch2);
    expect(prepared).not.toBe(head2);
    expect(mergeCards(second.ticketId)).toEqual([expect.objectContaining({ id: secondDecision, status: 'answered' })]);
    const spec = (await git(['show', 'main:openspec/specs/widgets/spec.md'], clone)).stdout;
    expect(spec).toMatch(/blue/);
  });
});
