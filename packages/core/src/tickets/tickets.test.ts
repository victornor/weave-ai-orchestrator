import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { newId, nowIso } from '@weave-ai/db';
import { OcError, TICKET_KINDS, TICKET_STATUSES, TRANSITIONS, NAMED_CARD_OPTION_KEYS, canTransition, type Agent, type TicketKind, type TicketStatus } from '@weave-ai/shared';
import { makeHarness, fakeWake, fakeSpecs, type TestHarness } from '../testing/context.js';
import { createTicketsService } from './service.js';
import { GitWorktreeProvider } from '../worktrees/git.js';
import { git } from '../util/git.js';
import { runState } from '../runs/active.js';
import type { Actor, TicketsService } from '../api.js';
import type { ForgeAdapter } from '@weave-ai/plugin-sdk';

const AGENT: Actor = { kind: 'agent', id: 'agent-1', runId: 'run-1' };
const HUMAN: Actor = { kind: 'human', id: 'victor' };
const SYSTEM: Actor = { kind: 'system', id: null };

describe('tickets', () => {
  let h: TestHarness;
  let tickets: TicketsService;
  let wake: ReturnType<typeof fakeWake>;
  let decisions: { create: ReturnType<typeof vi.fn>; supersedeForTarget: ReturnType<typeof vi.fn>; withdrawForTicket: ReturnType<typeof vi.fn> };
  let openspec: { validateForProposed: ReturnType<typeof vi.fn>; archiveAfterMerge: ReturnType<typeof vi.fn> };
  let specs: ReturnType<typeof fakeSpecs>;

  beforeEach(() => {
    h = makeHarness();
    wake = fakeWake();
    decisions = { create: vi.fn(() => ({ id: newId() })), supersedeForTarget: vi.fn(() => 0), withdrawForTicket: vi.fn(() => 0) };
    openspec = {
      validateForProposed: vi.fn(async () => ({ ok: true as const, plan: '# Plan\n\n## Proposal\nbody' })),
      archiveAfterMerge: vi.fn(async () => ({ archivedAs: '2026-09-04-tst-1-thing', skipped: null })),
    };
    specs = fakeSpecs();
    h.services.wake = wake as never;
    h.services.decisions = decisions as never;
    h.services.openspec = openspec as never;
    // A merge schedules a spec re-index; without this the harness proxy throws inside that timer.
    h.services.specs = specs as never;
    // The merge queue brings a worker for the ticket it admits (PLAN §11.4).
    h.services.workers = {
      spawnForTicket: vi.fn(async (_a: Actor, ticketId: string) => ({ id: h.addWorker(ticketId) })),
      retireIfLanded: vi.fn(async () => ({ retired: true })),
      relaunch: vi.fn(async (_a: Actor, workerId: string) => ({ id: workerId })),
      conductor: vi.fn(() => ({ id: h.conductorId })),
      ensurePlanner: vi.fn(async (_a: Actor, planId: string) => ({ id: `planner-${planId}` })),
    } as never;
    // VS-517: most tests never dispatched their scout from a plan — the default finds none.
    h.services.planning = { findDraftByTicket: vi.fn(() => null), get: vi.fn() } as never;
    tickets = createTicketsService(h.ctx, h.deps);
    h.services.tickets = tickets;
  });
  // Drain the follow-up work a merge scheduled before the harness (and its db) goes away.
  afterEach(async () => { await tickets.stop(); h.cleanup(); });

  const make = (over: Partial<Parameters<TicketsService['create']>[1]> = {}) =>
    tickets.create(HUMAN, { kind: 'change', title: 'Add dark mode', projectId: h.projectId, assigneeRoleId: h.roleId, ...over });

  it('stores a real PNG attachment with source size and checksum, and scopes reads', () => {
    const ticket = make();
    const other = make({ title: 'Other ticket' });
    const source = join(h.ctx.paths.projects, 'fixture.png');
    mkdirSync(h.ctx.paths.projects, { recursive: true });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAAAAAAAAAAAAAAAAAAAAAAAAElFTkSuQmCC', 'base64');
    writeFileSync(source, bytes);
    const attachment = tickets.putAttachment(AGENT, ticket.id, { path: source });
    expect(attachment.byteSize).toBe(bytes.length);
    expect(attachment.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(tickets.attachments(ticket.id)).toHaveLength(1);
    expect(tickets.attachment(ticket.id, attachment.id).storageKey).toBe(attachment.storageKey);
    expect(() => tickets.attachment(other.id, attachment.id)).toThrow(/not found/);
  });

  it('rejects .git paths and files above the outbound cap before storing', () => {
    const ticket = make();
    const gitPath = join(h.ctx.paths.projects, '.git', 'secret.png');
    mkdirSync(join(h.ctx.paths.projects, '.git'), { recursive: true });
    writeFileSync(gitPath, Buffer.from('x'));
    expect(() => tickets.putAttachment(AGENT, ticket.id, { path: gitPath })).toThrow(/\.git/);
    const large = join(h.ctx.paths.projects, 'large.bin');
    writeFileSync(large, Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(() => tickets.putAttachment(AGENT, ticket.id, { path: large })).toThrow(/per-file cap/);
    expect(tickets.attachments(ticket.id)).toHaveLength(0);
  });

  it('accepts a capture in the acting worker\'s own home but refuses config, another home, and escapes (VS-555)', () => {
    const ticket = make();
    const me = h.addWorker(ticket.id);
    const other = h.addWorker(null);
    const myHome = join(h.ctx.paths.workers, me);
    const otherHome = join(h.ctx.paths.workers, other);
    mkdirSync(join(myHome, 'shots'), { recursive: true });
    mkdirSync(otherHome, { recursive: true });

    // A render saved where the worker rules say to save it — its own home, outside `work/`.
    const shot = join(myHome, 'shots', 'capture.png');
    writeFileSync(shot, Buffer.from('png-bytes'));
    expect(tickets.putAttachment({ kind: 'agent', id: me, runId: 'r' }, ticket.id, { path: shot }).label).toBe('capture.png');

    // A dot-directory under the same home — where every runtime keeps its config — is refused.
    mkdirSync(join(myHome, '.config', 'opencode'), { recursive: true });
    const cfg = join(myHome, '.config', 'opencode', 'opencode.json');
    writeFileSync(cfg, '{}');
    expect(() => tickets.putAttachment({ kind: 'agent', id: me, runId: 'r' }, ticket.id, { path: cfg })).toThrow(/hidden files and runtime config/);

    // Another worker's home is never this worker's source.
    const theirs = join(otherHome, 'capture.png');
    writeFileSync(theirs, Buffer.from('png-bytes'));
    expect(() => tickets.putAttachment({ kind: 'agent', id: me, runId: 'r' }, ticket.id, { path: theirs })).toThrow(/outside/);
  });

  it('refuses a symlink in the worker\'s home that points outside it (VS-555)', () => {
    const ticket = make();
    const me = h.addWorker(ticket.id);
    const myHome = join(h.ctx.paths.workers, me);
    mkdirSync(myHome, { recursive: true });
    const outside = mkdtempSync(join(tmpdir(), 'ac-outside-'));
    const secret = join(outside, 'owner-config.json');
    writeFileSync(secret, '{}');
    const escape = join(myHome, 'capture.png');
    symlinkSync(secret, escape);
    expect(() => tickets.putAttachment({ kind: 'agent', id: me, runId: 'r' }, ticket.id, { path: escape })).toThrow(/outside/);
    rmSync(outside, { recursive: true, force: true });
  });

  it('removes the generated file when metadata persistence fails', () => {
    const ticket = make();
    const source = join(h.ctx.paths.projects, 'write-failure.png');
    writeFileSync(source, Buffer.from('bytes'));
    h.db.sqlite.exec("CREATE TRIGGER attachment_write_failure BEFORE INSERT ON ticket_attachments BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    expect(() => tickets.putAttachment(AGENT, ticket.id, { path: source })).toThrow(/test failure/);
    expect(readdirSync(h.ctx.paths.attachments)).toEqual([]);
  });

  it('allocates sequential identifiers from the workspace counter', () => {
    const a = make();
    const b = make({ title: 'Second' });
    expect(a.identifier).toBe('TST-1');
    expect(b.identifier).toBe('TST-2');
    expect(tickets.nextIdentifier()).toBe('TST-3');
  });

  it('creates assigned tickets in todo and unassigned ones in backlog', () => {
    expect(make().status).toBe('todo');
    expect(make({ assigneeRoleId: null }).status).toBe('backlog');
  });

  it('stores interactiveSession from the input, defaulting false (VS-101)', () => {
    expect(make().interactiveSession).toBe(false);
    expect(make({ interactiveSession: true }).interactiveSession).toBe(true);
  });

  it('stores landingBranch from the input, defaulting null (VS-119)', () => {
    expect(make().landingBranch).toBeNull();
    expect(make({ landingBranch: 'main' }).landingBranch).toBe('main');
  });

  it('stores workerModelId from the catalog, defaulting null, and rejects an unknown id (VS-162)', () => {
    expect(make().workerModelId).toBeNull();
    h.ctx.config.models.workerOptions = [
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
      { id: 'deep', description: 'Cause unknown.', runtime: 'claude', model: 'opus' },
    ];
    expect(make({ workerModelId: 'cheap' }).workerModelId).toBe('cheap');
    expect(() => make({ workerModelId: 'nope' })).toThrow(OcError);
    try { make({ workerModelId: 'nope' }); } catch (e) {
      expect((e as OcError).code).toBe('validation');
      // VS-514: the error names the valid options, so a typo teaches as well as an omission.
      expect((e as OcError).message).toContain("'cheap'");
      expect((e as OcError).message).toContain("'deep'");
    }
  });

  it('keeps the workers default when the id is omitted, even with a configured catalog (VS-514)', () => {
    h.ctx.config.models.workerOptions = [
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
    ];
    // The service stays permissive so the system and human paths (project scout, curation, import,
    // HTTP/CLI) keep today's default; only the agent-facing tools require the choice.
    expect(make().workerModelId).toBeNull();
    expect(tickets.create(SYSTEM, { kind: 'task', title: 'Curate knowledge', projectId: h.projectId }).workerModelId).toBeNull();
    expect(tickets.create(HUMAN, { kind: 'task', title: 'Human filed', projectId: h.projectId }).workerModelId).toBeNull();
  });

  it('rejects an unconfigured worker option id (VS-236)', () => {
    h.ctx.config.models.workerOptions = [
      { id: 'deep', description: 'Cause unknown.', runtime: null, model: null },
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
    ];
    expect(() => make({ workerModelId: 'deep' })).toThrow(OcError);
    try { make({ workerModelId: 'deep' }); } catch (e) {
      expect((e as OcError).code).toBe('model_unconfigured');
      expect((e as OcError).message).toContain('deep');
    }
    expect(make({ workerModelId: 'cheap' }).workerModelId).toBe('cheap');
    expect(tickets.list({}).items.some((t) => t.workerModelId === 'deep')).toBe(false);
  });

  it('validates workerModelId against the workspace catalog even when a daemon catalog is also filled (VS-284)', () => {
    h.ctx.config.models.workerOptions = [
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
    ];
    h.ctx.daemon.models = {
      workerOptions: [{ id: 'strong', description: 'Heavy.', runtime: 'claude', model: 'opus' }],
    };
    // The workspace's own non-empty catalog wins over the daemon's, whole-list.
    expect(make({ workerModelId: 'cheap' }).workerModelId).toBe('cheap');
    expect(() => make({ workerModelId: 'strong' })).toThrow(OcError);
    h.ctx.daemon.models = {};
  });

  it('validates workerModelId against a filled daemon catalog when the workspace has none (VS-284)', () => {
    h.ctx.daemon.models = {
      workerOptions: [{ id: 'strong', description: 'Heavy.', runtime: 'claude', model: 'opus' }],
    };
    expect(make({ workerModelId: 'strong' }).workerModelId).toBe('strong');
    expect(() => make({ workerModelId: 'cheap' })).toThrow(OcError);
    h.ctx.daemon.models = {};
  });

  it('lets assign set workerModelId before spawn and refuses after (VS-162)', () => {
    h.ctx.config.models.workerOptions = [
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
    ];
    const t = make({ assigneeRoleId: null });
    expect(tickets.assign(HUMAN, t.id, h.roleId, 'cheap').workerModelId).toBe('cheap');
    h.db.update('tickets', t.id, { workerId: 'ag_already' });
    expect(() => tickets.assign(HUMAN, t.id, h.roleId, 'cheap')).toThrow(OcError);
    expect(tickets.get(t.id).workerModelId).toBe('cheap');
  });

  it('lets the quota-card writer set workerModelId after spawn and rejects an unknown id (VS-238)', () => {
    h.ctx.config.models.workerOptions = [
      { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' },
      { id: 'deep', description: 'Cause unknown.', runtime: 'claude', model: 'opus' },
    ];
    const t = make({ workerModelId: 'cheap' });
    h.db.update('tickets', t.id, { workerId: 'ag_already' });
    expect(() => tickets.assign(HUMAN, t.id, h.roleId, 'deep')).toThrow(OcError);
    expect(tickets.setWorkerModelFromQuotaCard(HUMAN, t.id, 'deep').workerModelId).toBe('deep');
    expect(() => tickets.setWorkerModelFromQuotaCard(HUMAN, t.id, 'nope')).toThrow(OcError);
    try { tickets.setWorkerModelFromQuotaCard(HUMAN, t.id, 'nope'); } catch (e) { expect((e as OcError).code).toBe('validation'); }
    expect(tickets.get(t.id).workerModelId).toBe('deep');
  });

  it('stores summary from the input, defaulting null, and accepts a later patch (VS-146)', () => {
    expect(make().summary).toBeNull();
    expect(make({ summary: 'Remind captain why this ticket exists.' }).summary).toBe('Remind captain why this ticket exists.');
    const t = make();
    expect(tickets.update(HUMAN, t.id, { summary: 'Added after creation.' }).summary).toBe('Added after creation.');
    expect(tickets.update(HUMAN, t.id, { summary: null }).summary).toBeNull();
  });

  it('records the run that created the ticket, and nothing when there is no run', () => {
    expect(tickets.create(AGENT, { kind: 'change', title: 'From a turn', projectId: h.projectId, assigneeRoleId: h.roleId }).createdRunId).toBe('run-1');
    expect(make().createdRunId).toBeNull();
    expect(tickets.create(SYSTEM, { kind: 'task', title: 'From the system', projectId: h.projectId }).createdRunId).toBeNull();
  });

  it('keeps the creating run unchanged as the ticket moves', async () => {
    const t = tickets.create(AGENT, { kind: 'task', title: 'Anchored', projectId: h.projectId });
    tickets.assign(HUMAN, t.id, h.roleId);
    await tickets.transition(SYSTEM, t.id, { to: 'in_progress' });
    tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
    await tickets.transition(AGENT, t.id, { to: 'in_review' });
    await tickets.transition(HUMAN, t.id, { to: 'done', note: 'ending: done — reviewed without merging' });
    expect(tickets.get(t.id).createdRunId).toBe('run-1');
  });

    it('binds an OpenSpec change name for change tickets in openspec projects', () => {
    expect(make().openspecChangeName).toBe('tst-1-add-dark-mode');
    expect(make({ kind: 'scout', title: 'Investigate' }).openspecChangeName).toBeNull();
    expect(make({ kind: 'operational', title: 'Restart the daemon' }).openspecChangeName).toBeNull();
  });

  it('creates an operational ticket the same way as a scout: assigned in todo, no OpenSpec name', () => {
    const t = make({ kind: 'operational', title: 'Restart the daemon' });
    expect(t.kind).toBe('operational');
    expect(t.status).toBe('todo');
    expect(t.openspecChangeName).toBeNull();
  });

  it('rejects blocker cycles', () => {
    const a = make();
    const b = make({ title: 'B' });
    tickets.setBlockers(HUMAN, b.id, [a.id]);
    expect(() => tickets.setBlockers(HUMAN, a.id, [b.id])).toThrow(/cycle/);
  });

  describe('blocker reference resolution (VS-1132)', () => {
    const otherProjectTicket = () => {
      const projectId = newId();
      const now = nowIso();
      h.db.insert('projects', {
        id: projectId, workspaceId: h.workspaceId, slug: 'blockers-other', name: 'Blockers Other', gitUrl: 'git@example.com:acme/blockers-other.git',
        defaultBranch: 'main', clonePath: join(h.root, 'blockers-other'), maxWorkers: 4, worktreeProvider: 'git',
        openspecEnabled: 1, policiesJson: {}, status: 'ready', createdAt: now, updatedAt: now,
      });
      return tickets.create(HUMAN, { kind: 'task', title: 'Other project ticket', projectId, assigneeRoleId: null });
    };

    it('stores canonical blocker IDs on create for identifiers, internal IDs and aliases', () => {
      const first = make({ title: 'First blocker' });
      const second = make({ title: 'Second blocker' });
      const created = make({ title: 'Child', blockedBy: [first.identifier.toLowerCase(), second.id, first.id] });
      expect(created.status).toBe('blocked');
      expect(tickets.blockers(created.id).map((b) => b.id).sort()).toEqual([first.id, second.id].sort());
    });

    it('rejects unknown and other-workspace blockers on create without creating a ticket', () => {
      const valid = make({ title: 'Valid blocker' });
      const foreign = make({ title: 'Foreign blocker' });
      const foreignWorkspace = newId();
      const now = nowIso();
      h.db.insert('workspaces', {
        id: foreignWorkspace, slug: 'foreign-create', name: 'Foreign', ticketPrefix: 'EXT',
        ticketCounter: 1, status: 'active', rootPath: '/foreign', settingsJson: {}, createdAt: now, updatedAt: now,
      });
      h.db.run('UPDATE tickets SET workspace_id = ?, identifier = ?, project_id = NULL WHERE id = ?', [foreignWorkspace, 'EXT-9', foreign.id]);
      const before = tickets.list({}).total;
      for (const reference of ['UNKNOWN-1', 'EXT-9', foreign.id]) {
        expect(() => make({ title: 'Bad child', blockedBy: [valid.identifier, reference] }))
          .toThrow(new RegExp(`blocker.*${reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
        expect(tickets.list({}).total).toBe(before);
      }
    });

    it('rejects cross-project blockers on create by identifier and internal ID without creating a ticket', () => {
      const valid = make({ title: 'Valid blocker' });
      const other = otherProjectTicket();
      const before = tickets.list({}).total;
      for (const reference of [other.identifier, other.id]) {
        expect(() => make({ title: 'Bad child', blockedBy: [valid.identifier, reference] }))
          .toThrow(expect.objectContaining({ code: 'validation', message: expect.stringContaining(reference) }));
        expect(tickets.list({}).total).toBe(before);
      }
    });

    it('rejects cross-project blockers on transition and preserves status and blockers', async () => {
      const existing = make({ title: 'Existing blocker' });
      const valid = make({ title: 'Valid blocker' });
      const t = make({ blockedBy: [existing.id] });
      h.db.update('tickets', t.id, { status: 'todo' });
      const other = otherProjectTicket();
      for (const reference of [other.identifier, other.id]) {
        await expect(tickets.transition(AGENT, t.id, {
          to: 'blocked', blockedBy: [valid.identifier, reference],
        })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining(reference) });
        expect(tickets.get(t.id).status).toBe('todo');
        expect(tickets.blockers(t.id).map((b) => b.id)).toEqual([existing.id]);
      }
    });

    it('resolves identifiers in setBlockers and rejects cross-project blockers preserving dependencies', () => {
      const first = make({ title: 'First blocker' });
      const second = make({ title: 'Second blocker' });
      const t = make();
      const updated = tickets.setBlockers(HUMAN, t.id, [first.identifier.toLowerCase(), second.id, first.id]);
      expect(updated.status).toBe('blocked');
      expect(tickets.blockers(t.id).map((b) => b.id).sort()).toEqual([first.id, second.id].sort());

      const other = otherProjectTicket();
      for (const reference of [other.identifier, other.id]) {
        expect(() => tickets.setBlockers(HUMAN, t.id, [reference]))
          .toThrow(expect.objectContaining({ code: 'validation', message: expect.stringContaining(reference) }));
        expect(tickets.blockers(t.id).map((b) => b.id).sort()).toEqual([first.id, second.id].sort());
      }
    });
  });

  describe('project derivation from the assignee role (VS-668)', () => {
    const otherProject = (): { projectId: string; roleId: string } => {
      const projectId = newId();
      const roleId = newId();
      const now = nowIso();
      h.db.insert('projects', {
        id: projectId, workspaceId: h.workspaceId, slug: 'other', name: 'Other', gitUrl: 'git@example.com:acme/other.git',
        defaultBranch: 'main', clonePath: join(h.root, 'other'), maxWorkers: 4, worktreeProvider: 'git',
        openspecEnabled: 1, policiesJson: {}, status: 'ready', createdAt: now, updatedAt: now,
      });
      h.db.insert('roles', {
        id: roleId, workspaceId: h.workspaceId, projectId, slug: 'other-role', name: 'Other Backend', charterSummary: 'Owns the other service.',
        scopeText: 'Other.', sessionPolicy: 'per_ticket', maxWorkers: 1, status: 'active', specRevision: 1, createdBy: 'weaver', createdAt: now, updatedAt: now,
      });
      return { projectId, roleId };
    };

    it('derives the project from the role when no project is given', () => {
      expect(make({ projectId: null }).projectId).toBe(h.projectId);
    });

    it('keeps a matching explicit project and refuses a conflicting one without storing a ticket', () => {
      expect(make({ projectId: h.projectId }).projectId).toBe(h.projectId);
      const other = otherProject();
      const before = tickets.list({}).total;
      expect(() => make({ projectId: other.projectId })).toThrow(/different project/);
      expect(tickets.list({}).total).toBe(before);
    });

    it('leaves a ticket with no role project-less', () => {
      expect(tickets.create(HUMAN, { kind: 'task', title: 'No role', projectId: null, assigneeRoleId: null }).projectId).toBeNull();
    });

    it('adopts the role\'s project when a project-less ticket is assigned', () => {
      const t = tickets.create(HUMAN, { kind: 'task', title: 'Legacy null project', projectId: null, assigneeRoleId: null });
      expect(t.projectId).toBeNull();
      expect(tickets.assign(HUMAN, t.id, h.roleId).projectId).toBe(h.projectId);
      expect(tickets.get(t.id).projectId).toBe(h.projectId);
    });

    it('still refuses a role from a different project, leaving the project unchanged', () => {
      const other = otherProject();
      const t = make();
      expect(() => tickets.assign(HUMAN, t.id, other.roleId)).toThrow(/different project/);
      expect(tickets.get(t.id).projectId).toBe(h.projectId);
    });
  });

  describe('state machine', () => {
    it('matches the shared transition table exactly when every guard is satisfied', async () => {
      for (const kind of TICKET_KINDS) {
        for (const from of TICKET_STATUSES) {
          for (const to of TICKET_STATUSES) {
            if (from === to) continue;
            const t = make({ kind: kind as TicketKind, title: `${kind} ${from}->${to}` });
            const blocker = make({ title: 'blocker' });
            // Satisfy every guard: an open blocker, an unblock path, a work product and auto-merge.
            tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
            h.db.update('tickets', t.id, { status: from, autoMerge: 1 });
            const allowed = canTransition(kind as TicketKind, from as TicketStatus, to as TicketStatus);
            // VS-250: `merging -> done` stays graph-legal (mergeDone finishes that ticket), but the
            // transition() call is refused — only merge-done may write that edge.
            const guardRefuses = allowed && from === 'merging' && to === 'done';
            let ok = true;
            let err: unknown;
            try {
              // Reopening a finished ticket is a human's call (PLAN §6.2); everything else the machine may do.
              // The note satisfies the task-done guard: a `done` needs its ending stated (VS-215).
              await tickets.transition(from === 'done' || from === 'cancelled' ? HUMAN : SYSTEM, t.id, {
                to: to as TicketStatus,
                note: 'ending stated for the guard',
                blockedBy: [blocker.id],
                unblock: { owner: 'human', action: 'decide' },
              });
            } catch (e) {
              ok = false;
              err = e;
            }
            expect(ok, `${kind}: ${from} -> ${to} expected ${allowed ? 'allowed' : 'rejected'} (${String(err)})`).toBe(allowed && !guardRefuses);
            if (guardRefuses) {
              expect(err).toMatchObject({ code: 'invalid_disposition' });
              expect((err as OcError).message).toContain('weave_ticket_merge_done');
              expect(tickets.get(t.id).status).toBe('merging');
            } else if (ok) {
              expect(tickets.get(t.id).status).toBe(to);
            }
          }
        }
      }
    });

    // VS-250: the old bypass let a ticket leave merging for done with no complete delivery record
    // (the VS-227 shape). Only merge-done writes that edge now.
    it('refuses merging -> done through transition() and names merge-done, for change and task', async () => {
      for (const kind of ['change', 'task'] as const) {
        const t = make({ kind, title: `${kind} merging` });
        tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
        h.db.update('tickets', t.id, { status: 'merging', autoMerge: 1 });
        await expect(tickets.transition(SYSTEM, t.id, { to: 'done', note: 'ending stated for the guard' })).rejects.toMatchObject({
          code: 'invalid_disposition',
          message: expect.stringContaining('weave_ticket_merge_done'),
        });
        expect(tickets.get(t.id).status).toBe('merging');
      }
    });

    // VS-118: the ticket forgot what it was doing before it was blocked, so resuming or unblocking
    // it always fell back to `todo` — this is what remembers.
    it('records the status a ticket held before it was blocked, and clears it on the way out', async () => {
      const t = make();
      h.db.update('tickets', t.id, { status: 'approved' });
      const blocked = await tickets.transition(SYSTEM, t.id, { to: 'blocked', unblock: { owner: 'human', action: 'decide' } });
      expect(blocked.blockedFromStatus).toBe('approved');

      const restored = await tickets.transition(SYSTEM, t.id, { to: 'approved' });
      expect(restored.blockedFromStatus).toBeNull();
    });

    // VS-338: a resolving wake starting a worker's turn must return a `{owner, action}` block to the
    // work it was doing — nothing used to move it, so the board stayed wrong while the worker ran.
    describe('resumeIfBlocked (VS-338)', () => {
      /** Block a ticket that held `from`, the way the worker's own stuck report does. */
      const blockFrom = async (kind: TicketKind, from: TicketStatus) => {
        const t = make({ kind, title: `${kind} ${from}` });
        h.db.update('tickets', t.id, { status: from });
        return tickets.transition(SYSTEM, t.id, { to: 'blocked', unblock: { owner: 'human', action: 'answer me' } });
      };

      it('restores the exact prior status and records why', async () => {
        const blocked = await blockFrom('change', 'approved');
        expect(blocked.status).toBe('blocked');
        expect(blocked.blockedFromStatus).toBe('approved');

        const restored = await tickets.resumeIfBlocked(SYSTEM, blocked.id, 'worker resumed after the block was answered');
        expect(restored.status).toBe('approved');
        expect(restored.blockedFromStatus).toBeNull();
        expect(restored.unblock).toBeNull();
        expect(tickets.comments(blocked.id).some((c) => c.body.includes('worker resumed after the block was answered'))).toBe(true);
      });

      it('restores a task ticket to the status it was working in', async () => {
        const blocked = await blockFrom('task', 'in_progress');
        const restored = await tickets.resumeIfBlocked(SYSTEM, blocked.id, 'resumed');
        expect(restored.status).toBe('in_progress');
      });

      it('leaves a ticket still waiting on an unfinished blocker blocked', async () => {
        const blocker = make({ title: 'still open' });
        const t = make({ kind: 'task' });
        h.db.update('tickets', t.id, { status: 'in_progress' });
        await tickets.transition(SYSTEM, t.id, { to: 'blocked', blockedBy: [blocker.id] });
        const restored = await tickets.resumeIfBlocked(SYSTEM, t.id, 'resumed');
        expect(restored.status).toBe('blocked');
        expect(tickets.get(t.id).status).toBe('blocked');
      });

      it('restores a ticket whose blocker has finished', async () => {
        const blocker = make({ title: 'done blocker' });
        const t = make({ kind: 'task' });
        h.db.update('tickets', blocker.id, { status: 'done' });
        tickets.setBlockers(HUMAN, t.id, [blocker.id]);
        h.db.update('tickets', t.id, { status: 'blocked', blockedFromStatus: 'in_progress' });
        const restored = await tickets.resumeIfBlocked(SYSTEM, t.id, 'resumed');
        expect(restored.status).toBe('in_progress');
      });

      it('is a no-op for a ticket that is not blocked', async () => {
        const t = make({ kind: 'task' });
        h.db.update('tickets', t.id, { status: 'in_progress' });
        const same = await tickets.resumeIfBlocked(SYSTEM, t.id, 'resumed');
        expect(same.status).toBe('in_progress');
      });

      it('restores quietly: no hand-off wake, and no merge card churn', async () => {
        // `approved` must not queue the hand-off wake that first entering it sends.
        const approved = await blockFrom('change', 'approved');
        wake.calls.length = 0;
        await tickets.resumeIfBlocked(SYSTEM, approved.id, 'resumed');
        expect(wake.calls.some((c) => c.input.source === 'ticket_assigned')).toBe(false);

        // `in_review` must not supersede or re-raise the open merge card the human may be about to tap.
        const t = make({ kind: 'change', title: 'in review' });
        tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
        const cardId = newId();
        h.db.insert('decisions', {
          id: cardId, workspaceId: h.workspaceId, ticketId: t.id, kind: 'merge_approval', owner: 'human',
          title: 'Approve the merge', context: '', optionsJson: [], allowFreeText: 1, status: 'open',
          weaverReviewStatus: 'looked', createdAt: nowIso(),
        });
        h.db.update('tickets', t.id, { status: 'in_review' });
        await tickets.transition(SYSTEM, t.id, { to: 'blocked', unblock: { owner: 'human', action: 'decide' } });
        decisions.create.mockClear();
        decisions.supersedeForTarget.mockClear();
        const restored = await tickets.resumeIfBlocked(SYSTEM, t.id, 'resumed');
        expect(restored.status).toBe('in_review');
        expect(decisions.create).not.toHaveBeenCalled();
        expect(decisions.supersedeForTarget).not.toHaveBeenCalled();
        expect(h.db.get<{ status: string; weaverReviewStatus: string | null }>(
          'SELECT status, weaver_review_status AS weaverReviewStatus FROM decisions WHERE id = ?', [cardId],
        )).toMatchObject({ status: 'open', weaverReviewStatus: 'looked' });
      });
    });

    // VS-127: a blocked ticket used to be visible only at the conductor's next digest — this is what
    // makes a conductor-owned unblock action wake it the same turn instead.
    it('wakes the conductor immediately when blocked on an unblock action it owns', async () => {
      const t = make();
      await tickets.transition(AGENT, t.id, { to: 'blocked', unblock: { owner: 'weaver', action: 'pick a store' } });
      const w = wake.calls.find((c) => c.agentId === h.conductorId && c.input.source === 'ticket_blocked');
      expect(w).toBeDefined();
      expect(w?.input.reason).toContain(t.identifier);
    });

    it('does not wake the conductor when blocked on an unblock action the human owns', async () => {
      const t = make();
      await tickets.transition(AGENT, t.id, { to: 'blocked', unblock: { owner: 'human', action: 'decide' } });
      expect(wake.calls.some((c) => c.input.source === 'ticket_blocked')).toBe(false);
    });

    it('does not wake the conductor when blocked on unresolved blockers alone', async () => {
      const t = make();
      const blocker = make({ title: 'blocker' });
      await tickets.transition(AGENT, t.id, { to: 'blocked', blockedBy: [blocker.id] });
      expect(wake.calls.some((c) => c.input.source === 'ticket_blocked')).toBe(false);
    });

    it('stores canonical blocker IDs for mixed references and aliases', async () => {
      const t = make();
      const first = make({ title: 'First blocker' });
      const second = make({ title: 'Second blocker' });
      await tickets.transition(AGENT, t.id, {
        to: 'blocked',
        blockedBy: [first.identifier.toLowerCase(), second.id, first.id],
      });
      expect(tickets.get(t.id).status).toBe('blocked');
      expect(tickets.blockers(t.id).map((b) => b.id).sort()).toEqual([first.id, second.id].sort());
    });

    it('preserves status and blockers when any supplied reference is invalid', async () => {
      const existing = make({ title: 'Existing blocker' });
      const t = make({ blockedBy: [existing.id] });
      const valid = make({ title: 'Valid blocker' });
      const foreign = make({ title: 'Foreign blocker' });
      const foreignWorkspace = newId();
      const now = nowIso();
      h.db.insert('workspaces', {
        id: foreignWorkspace, slug: 'foreign', name: 'Foreign', ticketPrefix: 'EXT',
        ticketCounter: 1, status: 'active', rootPath: '/foreign', settingsJson: {}, createdAt: now, updatedAt: now,
      });
      h.db.run('UPDATE tickets SET workspace_id = ?, identifier = ?, project_id = NULL WHERE id = ?', [foreignWorkspace, 'EXT-1', foreign.id]);
      for (const reference of ['UNKNOWN-1', 'EXT-1', foreign.id]) {
        await expect(tickets.transition(AGENT, t.id, {
          to: 'blocked', blockedBy: [valid.identifier, reference],
        })).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining(reference) });
        expect(tickets.get(t.id).status).toBe(t.status);
        expect(tickets.blockers(t.id).map((b) => b.id)).toEqual([existing.id]);
      }
    });

    it('rejects a dependency cycle introduced by a blocker identifier', async () => {
      const t = make();
      const dependent = make({ blockedBy: [t.id] });
      await expect(tickets.transition(AGENT, t.id, {
        to: 'blocked', blockedBy: [dependent.identifier],
      })).rejects.toThrow(/cycle/i);
      expect(tickets.get(t.id).status).toBe(t.status);
      expect(tickets.blockers(t.id)).toEqual([]);
    });

    it('rejects blocked without a routable action path', async () => {
      const t = make();
      await expect(tickets.transition(AGENT, t.id, { to: 'blocked', note: 'stuck' })).rejects.toMatchObject({ code: 'missing_action_path' });
    });

    it('accepts blocked when an open decision exists', async () => {
      const t = make();
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'question', owner: 'human', title: 'Which db?',
        context: '', optionsJson: [], allowFreeText: 1, status: 'open', createdAt: nowIso(),
      });
      expect((await tickets.transition(AGENT, t.id, { to: 'blocked' })).status).toBe('blocked');
    });

    // VS-209: the error names what IS reachable, so a worker doesn't need to have memorised the graph.
    // VS-541 moved the example from approved -> in_review (now a legal delivery) to approved -> merging.
    it('names the reachable statuses when rejecting approved -> merging on a change ticket', async () => {
      const t = make({ kind: 'change' });
      h.db.update('tickets', t.id, { status: 'approved' });
      await expect(tickets.transition(AGENT, t.id, { to: 'merging' })).rejects.toMatchObject({
        code: 'invalid_disposition',
        details: { kind: 'change', from: 'approved', to: 'merging', allowed: TRANSITIONS.change.approved },
      });
      expect(TRANSITIONS.change.approved).not.toContain('merging');
    });

    // VS-541: a ticket finishes from the status its work began in; in_progress is optional, not a gate.
    describe('direct delivery (VS-541)', () => {
      it('delivers a change ticket straight from approved to in_review and raises the merge approval', async () => {
        const t = make({ kind: 'change' });
        tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
        h.db.update('tickets', t.id, { status: 'approved' });
        decisions.create.mockClear();
        const done = await tickets.transition(AGENT, t.id, { to: 'in_review' });
        expect(done.status).toBe('in_review');
        expect(tickets.get(t.id).status).toBe('in_review');
        expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'merge_approval' }));
      });

      it('still requires a work product for a direct change delivery', async () => {
        const t = make({ kind: 'change' });
        h.db.update('tickets', t.id, { status: 'approved' });
        await expect(tickets.transition(AGENT, t.id, { to: 'in_review' })).rejects.toMatchObject({ code: 'invalid_disposition' });
      });

      it('delivers a task with a diff straight from todo, and finishes a no-diff task from todo', async () => {
        const withDiff = make({ kind: 'task', title: 'With a diff' });
        tickets.addWorkProduct(AGENT, withDiff.id, { type: 'branch', title: 'work' });
        expect((await tickets.transition(AGENT, withDiff.id, { to: 'in_review' })).status).toBe('in_review');

        const noDiff = make({ kind: 'task', title: 'No diff' });
        const finished = await tickets.transition(AGENT, noDiff.id, { to: 'done', note: 'ending: done — config only' });
        expect(finished.status).toBe('done');
      });

      it('keeps the task done gates on the direct path: the ending must be stated', async () => {
        const t = make({ kind: 'task', title: 'Needs an ending' });
        await expect(tickets.transition(AGENT, t.id, { to: 'done' })).rejects.toMatchObject({ code: 'validation' });
        expect(tickets.get(t.id).status).toBe('todo');
      });

      it('finishes scout, question and operational tickets straight from todo', async () => {
        for (const kind of ['scout', 'question', 'operational'] as const) {
          const t = make({ kind, title: `${kind} from todo` });
          expect((await tickets.transition(AGENT, t.id, { to: 'done' })).status).toBe('done');
        }
      });

      it('still rejects propose, review and merge statuses for an operational ticket', async () => {
        for (const to of ['proposing', 'proposed', 'approved', 'in_review', 'merging'] as const) {
          const t = make({ kind: 'operational', title: `op ${to}` });
          await expect(tickets.transition(AGENT, t.id, { to })).rejects.toMatchObject({
            code: 'invalid_disposition',
            details: expect.objectContaining({ allowed: TRANSITIONS.operational.todo }),
          });
        }
      });

      it('records started_at on a direct delivery that never entered in_progress', async () => {
        const t = make({ kind: 'task', title: 'Direct stamp' });
        tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
        expect(tickets.get(t.id).startedAt).toBeNull();
        await tickets.transition(AGENT, t.id, { to: 'in_review' });
        expect(tickets.get(t.id).startedAt).not.toBeNull();
      });
    });

    it('rejects in_review without a work product', async () => {
      const t = make({ kind: 'task' });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      await expect(tickets.transition(AGENT, t.id, { to: 'in_review' })).rejects.toMatchObject({ code: 'invalid_disposition' });
    });

    it('rejects merging without an approved merge decision', async () => {
      const t = make();
      tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
      h.db.update('tickets', t.id, { status: 'in_review' });
      await expect(tickets.transition(AGENT, t.id, { to: 'merging' })).rejects.toMatchObject({ code: 'merge_not_approved' });
    });

    it('allows merging once a merge_approval was answered approve', async () => {
      const t = make();
      tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
      h.db.update('tickets', t.id, { status: 'in_review' });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'merge_approval', owner: 'human', title: 'Merge?',
        context: '', optionsJson: [], allowFreeText: 1, status: 'answered', answerKey: 'approve', createdAt: nowIso(),
      });
      const workerId = h.addWorker(t.id);
      expect((await tickets.transition(HUMAN, t.id, { to: 'merging' })).status).toBe('merging');
      expect(wake.calls.some((c) => c.agentId === workerId && c.input.source === 'merge_approved')).toBe(true);
    });
  });

  describe('task completion gate (VS-215)', () => {
    // The gate reads the project through the service (as mergeDone does); the default harness bag
    // has no projects service, so give it one over this harness's own row.
    beforeEach(() => {
      h.services.projects = {
        get: (id: string) => {
          const row = h.db.get<{ clonePath: string; policies: unknown }>('SELECT clone_path AS "clonePath", policies_json AS "policies" FROM projects WHERE id = ?', [id]);
          if (!row) throw new OcError('not_found', `project ${id} not found`);
          const raw = row.policies;
          const policies = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {});
          return { id, clonePath: row.clonePath, defaultBranch: 'main', landingBranch: null, policies } as never;
        },
      } as never;
    });

    const cloneOf = (): string =>
      h.db.get<{ clonePath: string }>('SELECT clone_path AS "clonePath" FROM projects WHERE id = ?', [h.projectId])!.clonePath;

    async function initClone(): Promise<string> {
      const repo = cloneOf();
      mkdirSync(repo, { recursive: true });
      await git(['init', '-b', 'main'], repo);
      await git(['config', 'user.email', 'test@example.com'], repo);
      await git(['config', 'user.name', 'Test'], repo);
      await git(['config', 'commit.gpgsign', 'false'], repo);
      writeFileSync(join(repo, 'README.md'), '# repo\n', 'utf8');
      await git(['add', '.'], repo);
      await git(['commit', '-m', 'init'], repo);
      return repo;
    }

    /** A real worktree for the ticket, plus the worktrees row the gate reads. */
    async function makeWorktree(t: { id: string }, commits = 0): Promise<{ repo: string; path: string; branch: string }> {
      const repo = await initClone();
      const branch = `ac/${t.id.slice(-6).toLowerCase()}-task`;
      const path = join(mkdtempSync(join(tmpdir(), 'ac-215-')), 'work');
      await new GitWorktreeProvider().create({ repoPath: repo, branch, base: 'main', targetPath: path });
      for (let i = 0; i < commits; i++) {
        writeFileSync(join(path, `f${i}.txt`), `work ${i}\n`, 'utf8');
        await git(['add', '.'], path);
        await git(['commit', '-m', `feat: work ${i}`], path);
      }
      h.db.insert('worktrees', {
        id: newId(), projectId: h.projectId, ticketId: t.id, agentId: null, provider: 'git',
        path, branch, status: 'active', createdAt: nowIso(),
      });
      return { repo, path, branch };
    }

    const taskInProgress = async (over: Partial<Parameters<TicketsService['create']>[1]> = {}) => {
      const t = make({ kind: 'task', title: 'Chore', ...over });
      await tickets.transition(AGENT, t.id, { to: 'in_progress' });
      return t;
    };

    // VS-757: a curation that changes nothing writes no knowledge, so its ticket's `done` is the signal.
    describe('curation tickets (VS-757)', () => {
      const curation = (): ReturnType<TicketsService['create']> =>
        tickets.create(SYSTEM, { kind: 'task', title: 'Curate project knowledge', projectId: h.projectId, assigneeRoleId: h.roleId, originKind: 'curation', originFingerprint: `curation:${h.projectId}` });
      let markCurated: ReturnType<typeof vi.fn>;
      beforeEach(() => { markCurated = vi.fn(); h.services.knowledge = { markCurated } as never; });

      it('marks the project scope curated when the ticket ends done, with no knowledge write', async () => {
        const t = curation();
        await tickets.transition(SYSTEM, t.id, { to: 'done', note: 'ending: done — no changes needed' });
        expect(markCurated).toHaveBeenCalledExactlyOnceWith('project', h.projectId);
      });

      it('stamps nothing when the curation ticket is cancelled', async () => {
        const t = curation();
        await tickets.transition(SYSTEM, t.id, { to: 'cancelled' });
        expect(markCurated).not.toHaveBeenCalled();
      });

      it('stamps nothing for a done ticket that is not a curation', async () => {
        const t = tickets.create(SYSTEM, { kind: 'task', title: 'Other', projectId: h.projectId, assigneeRoleId: h.roleId });
        await tickets.transition(SYSTEM, t.id, { to: 'done', note: 'ending: done — nothing to land' });
        expect(markCurated).not.toHaveBeenCalled();
      });
    });

    it('finishes a no-commit task at done with no merge approval and records the stated ending', async () => {
      const t = await taskInProgress();
      await makeWorktree(t);
      decisions.create.mockClear();
      const done = await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: done — config-only, nothing to land' });
      expect(done.status).toBe('done');
      expect(decisions.create).not.toHaveBeenCalled();
      const comment = h.db.get<{ body: string }>('SELECT body FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 1', [t.id]);
      expect(comment!.body).toContain('nothing to land');
    });

    it('rejects done without a stated ending, naming the two endings', async () => {
      const t = await taskInProgress();
      await expect(tickets.transition(AGENT, t.id, { to: 'done' })).rejects.toMatchObject({ code: 'validation' });
      expect(tickets.get(t.id).status).toBe('in_progress');
    });

    it('refuses done while the branch carries unlanded commits, and keeps the status', async () => {
      const t = await taskInProgress();
      await makeWorktree(t, 1);
      await expect(tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: done' }))
        .rejects.toMatchObject({ code: 'worktree_not_landed', message: /in_review/ });
      expect(tickets.get(t.id).status).toBe('in_progress');
      // The same request from a human is refused too: the guard protects unlanded work, not just agents.
      await expect(tickets.transition(HUMAN, t.id, { to: 'done', note: 'ending: done' }))
        .rejects.toMatchObject({ code: 'worktree_not_landed' });
    });

    it('does not refuse done when the branch commits are patch-id equivalent (squash-landed)', async () => {
      const t = await taskInProgress();
      const { repo, branch } = await makeWorktree(t, 1);
      await git(['cherry-pick', branch], repo);
      const done = await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: done — landed by squash' });
      expect(done.status).toBe('done');
    });

    it('does not refuse done for a task without a worktree row', async () => {
      const t = await taskInProgress();
      const done = await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: done — answered in place' });
      expect(done.status).toBe('done');
    });

    it('leaves scout endings untouched: done without a note stays legal', async () => {
      const t = make({ kind: 'scout', title: 'Investigate' });
      await tickets.transition(AGENT, t.id, { to: 'in_progress' });
      expect((await tickets.transition(AGENT, t.id, { to: 'done' })).status).toBe('done');
    });

    it('leaves operational endings without a note legal, and refuses unlanded commits', async () => {
      const t = make({ kind: 'operational', title: 'Restart the daemon' });
      await tickets.transition(AGENT, t.id, { to: 'in_progress' });
      expect((await tickets.transition(AGENT, t.id, { to: 'done' })).status).toBe('done');

      const withCommits = make({ kind: 'operational', title: 'Restart again' });
      await tickets.transition(AGENT, withCommits.id, { to: 'in_progress' });
      await makeWorktree(withCommits, 1);
      await expect(tickets.transition(AGENT, withCommits.id, { to: 'done' }))
        .rejects.toMatchObject({ code: 'worktree_not_landed', message: /unlanded commits/ });
      expect(tickets.get(withCommits.id).status).toBe('in_progress');
    });

    it('delivers a task with commits through in_review and a merge approval, and lands it as today', async () => {
      const t = await taskInProgress();
      await makeWorktree(t, 1);
      tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
      decisions.create.mockClear();
      expect((await tickets.transition(AGENT, t.id, { to: 'in_review' })).status).toBe('in_review');
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'merge_approval', ticketId: t.id }));

      // Post-merge completion bypasses the gate: mergeDone writes done directly (landed via ff).
      h.db.update('projects', h.projectId, { policiesJson: { deliveryMode: 'local-branch' } });
      h.db.update('tickets', t.id, { status: 'merging' });
      const done = await tickets.mergeDone(AGENT, t.id, { mergeCommit: 'abc1234', method: 'merge' });
      expect(done.status).toBe('done');
    });
  });

  describe('the proposed gate', () => {
    it('validates with openspec, writes the plan document and opens a plan_approval', async () => {
      const t = make();
      h.db.update('tickets', t.id, { status: 'proposing' });
      const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
      expect(next.status).toBe('proposed');
      expect(openspec.validateForProposed).toHaveBeenCalledWith(t.id);
      expect(tickets.getDocument(t.id, 'plan')?.body).toContain('## Proposal');
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'plan_approval', owner: 'human' }));
      // VS-111: the plan-approval card's buttons are hard-coded to these keys — the decision the
      // daemon actually raises must offer no other keys, or pressing one of them would fail.
      const planCall = decisions.create.mock.calls.find((c) => c[1]?.kind === 'plan_approval');
      expect(planCall?.[1]?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.plan_approval));
    });

    it('rejects the transition when openspec validation fails', async () => {
      openspec.validateForProposed.mockResolvedValueOnce({ ok: false, issues: [{ level: 'error', message: 'no tasks' }] });
      const t = make();
      h.db.update('tickets', t.id, { status: 'proposing' });
      await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'openspec_validation_failed' });
      expect(tickets.get(t.id).status).toBe('proposing');
    });

    it('auto-approves when the project policy is none', async () => {
      h.db.update('projects', h.projectId, { policiesJson: { proposalApproval: 'none' } });
      const t = make();
      const workerId = h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'proposing' });
      const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
      expect(next.status).toBe('approved');
      expect(decisions.create).not.toHaveBeenCalled();
      expect(wake.calls.some((c) => c.agentId === workerId && c.input.source === 'ticket_assigned')).toBe(true);
    });

    describe('the fast path when OpenSpec is off (VS-578)', () => {
      /** A ticket that started while the project had OpenSpec off: never bound to a change. */
      const offPathTicket = () => {
        const t = make();
        h.db.update('tickets', t.id, { openspecChangeName: null, status: 'proposing' });
        h.db.update('projects', h.projectId, { openspecEnabled: 0 });
        return tickets.get(t.id);
      };

      it('publishes the short plan document and opens a plan_approval without calling openspec', async () => {
        const t = offPathTicket();
        tickets.putDocument(AGENT, t.id, 'approach', 'Change the settings default and update the test.');
        const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
        expect(next.status).toBe('proposed');
        expect(openspec.validateForProposed).not.toHaveBeenCalled();
        expect(tickets.getDocument(t.id, 'plan')?.body).toContain('Change the settings default');
        expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'plan_approval', owner: 'human' }));
        // The card must not name a change that does not exist.
        const planCall = decisions.create.mock.calls.find((c) => c[1]?.kind === 'plan_approval');
        expect(String(planCall?.[1]?.context)).not.toContain('OpenSpec change');
      });

      it('refuses proposed without a short plan', async () => {
        const t = offPathTicket();
        await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'validation' });
        expect(tickets.get(t.id).status).toBe('proposing');
        expect(openspec.validateForProposed).not.toHaveBeenCalled();
      });

      it('auto-approves the fast-path plan when the policy is none', async () => {
        h.db.update('projects', h.projectId, { policiesJson: { proposalApproval: 'none' } });
        const t = offPathTicket();
        tickets.putDocument(AGENT, t.id, 'approach', 'Do the thing.');
        const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
        expect(next.status).toBe('approved');
        expect(openspec.validateForProposed).not.toHaveBeenCalled();
      });

      it('a ticket bound before the project turned off keeps the OpenSpec path', async () => {
        const t = make();
        h.db.update('projects', h.projectId, { openspecEnabled: 0 });
        h.db.update('tickets', t.id, { status: 'proposing' });
        const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
        expect(next.status).toBe('proposed');
        expect(openspec.validateForProposed).toHaveBeenCalledWith(t.id);
      });

      it('a ticket created while off is not retro-required after the project turns back on', async () => {
        const t = offPathTicket();
        h.db.update('projects', h.projectId, { openspecEnabled: 1 });
        tickets.putDocument(AGENT, t.id, 'approach', 'A short plan.');
        const next = await tickets.transition(AGENT, t.id, { to: 'proposed' });
        expect(next.status).toBe('proposed');
        expect(openspec.validateForProposed).not.toHaveBeenCalled();
      });

      it('delivers and merges with no OpenSpec artifact or gate error', async () => {
        const t = offPathTicket();
        h.db.update('projects', h.projectId, { policiesJson: { deliveryMode: 'local-branch' } });
        tickets.putDocument(AGENT, t.id, 'approach', 'Do it.');
        expect((await tickets.transition(AGENT, t.id, { to: 'proposed' })).status).toBe('proposed');
        await tickets.transition(AGENT, t.id, { to: 'approved' });
        tickets.addWorkProduct(AGENT, t.id, { type: 'branch', url: 'ac/x' });
        expect((await tickets.transition(AGENT, t.id, { to: 'in_review' })).status).toBe('in_review');
        // The merge queue admits it; go straight to merging as the existing merge tests do.
        h.db.update('tickets', t.id, { status: 'merging' });
        const done = await tickets.mergeDone(AGENT, t.id, { mergeCommit: 'abc1234', method: 'merge' });
        expect(done.status).toBe('done');
        expect(openspec.validateForProposed).not.toHaveBeenCalled();
      });

      it('republishes a revised short plan while the ticket is still proposed', async () => {
        const t = offPathTicket();
        tickets.putDocument(AGENT, t.id, 'approach', 'First approach.');
        await tickets.transition(AGENT, t.id, { to: 'proposed' });
        decisions.create.mockClear();
        tickets.putDocument(AGENT, t.id, 'approach', 'Second, better approach.');
        const res = await tickets.republishRevisedPlan(SYSTEM, t.id);
        expect(res.republished).toBe(true);
        expect(tickets.getDocument(t.id, 'plan')?.body).toContain('Second, better approach');
        expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'plan_approval' }));
      });
    });

    describe('the visual plan artifact rule (VS-624)', () => {
      const publish = (id: string) => tickets.putDocument(AGENT, id, 'artifact:plan', '<html><body>plan</body></html>', { system: true });
      /** A bound change ticket whose project had the policy on when it was assigned. */
      const onTicket = () => {
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: true } });
        const t = make();
        h.db.update('tickets', t.id, { status: 'proposing' });
        return tickets.get(t.id);
      };

      it('stamps a change ticket from the project policy at assign, and nothing else', () => {
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: true } });
        expect(tickets.get(make().id).planArtifactRequired).toBe(true);
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: false } });
        expect(tickets.get(make({ title: 'Off' }).id).planArtifactRequired).toBe(false);
        const task = make({ kind: 'task', title: 'Chore' });
        expect(Boolean(tickets.get(task.id).planArtifactRequired)).toBe(false);
      });

      it('refuses proposed without an artifact on the OpenSpec path, and accepts once published', async () => {
        const t = onTicket();
        await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'validation' });
        expect(tickets.get(t.id).status).toBe('proposing');
        publish(t.id);
        expect((await tickets.transition(AGENT, t.id, { to: 'proposed' })).status).toBe('proposed');
      });

      it('refuses proposed without one on the fast path, and accepts once published', async () => {
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: true }, openspecEnabled: 0 });
        const t = make();
        h.db.update('tickets', t.id, { openspecChangeName: null, status: 'proposing' });
        tickets.putDocument(AGENT, t.id, 'approach', 'Short plan.');
        await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'validation' });
        publish(t.id);
        expect((await tickets.transition(AGENT, t.id, { to: 'proposed' })).status).toBe('proposed');
      });

      it('a link-only artifact work product does not satisfy the rule', async () => {
        const t = onTicket();
        tickets.putArtifactWorkProduct(AGENT, t.id, 'plan', { url: '/raw' });
        await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'validation' });
      });

      it('a ticket created while off is not gated after the policy turns on', async () => {
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: false } });
        const t = make();
        h.db.update('tickets', t.id, { status: 'proposing' });
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: true } });
        expect((await tickets.transition(AGENT, t.id, { to: 'proposed' })).status).toBe('proposed');
      });

      it('a ticket created while on keeps the rule after the policy turns off', async () => {
        const t = onTicket();
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: false } });
        await expect(tickets.transition(AGENT, t.id, { to: 'proposed' })).rejects.toMatchObject({ code: 'validation' });
      });

      it('leaves a ticket with the policy off unchanged', async () => {
        h.db.update('projects', h.projectId, { policiesJson: { visualPlanArtifact: false } });
        const t = make();
        h.db.update('tickets', t.id, { status: 'proposing' });
        expect((await tickets.transition(AGENT, t.id, { to: 'proposed' })).status).toBe('proposed');
      });
    });

    it('supersedes an open plan approval when the daemon writes a newer plan revision', () => {
      // `{ system: true }` simulates transition()'s own internal write — the one legitimate writer.
      const t = make();
      tickets.putDocument(AGENT, t.id, 'plan', 'v1', { system: true });
      tickets.putDocument(AGENT, t.id, 'plan', 'v2', { system: true });
      expect(decisions.supersedeForTarget).toHaveBeenCalledWith(expect.anything(), t.id, `plan_approval:${t.id}`);
      expect(tickets.getDocument(t.id, 'plan')?.revision).toBe(2);
      expect(tickets.getDocument(t.id, 'plan', 1)?.body).toBe('v1');
    });

    it('refuses an external write to the plan key, leaving any open approval untouched', () => {
      const t = make();
      tickets.putDocument(AGENT, t.id, 'plan', 'the daemon digest', { system: true });
      decisions.supersedeForTarget.mockClear();
      expect(() => tickets.putDocument(AGENT, t.id, 'plan', 'my own notes')).toThrow(expect.objectContaining({ code: 'forbidden' }));
      expect(decisions.supersedeForTarget).not.toHaveBeenCalled();
      expect(tickets.getDocument(t.id, 'plan')?.revision).toBe(1);
      expect(tickets.getDocument(t.id, 'plan')?.body).toBe('the daemon digest');
    });

    it('refuses an external write to an artifact:-prefixed key (VS-269)', () => {
      const t = make();
      tickets.putDocument(AGENT, t.id, 'artifact:overview', '<html>hi</html>', { system: true });
      expect(() => tickets.putDocument(AGENT, t.id, 'artifact:overview', '<html>sneaky</html>')).toThrow(expect.objectContaining({ code: 'forbidden' }));
      expect(() => tickets.putDocument(AGENT, t.id, 'artifact:brand-new', '<html>sneaky</html>')).toThrow(expect.objectContaining({ code: 'forbidden' }));
      expect(tickets.getDocument(t.id, 'artifact:overview')?.revision).toBe(1);
      expect(tickets.getDocument(t.id, 'artifact:overview')?.body).toBe('<html>hi</html>');
    });

    describe('putArtifactWorkProduct (VS-269)', () => {
      it('inserts one artifact work product on first publish, keyed by the artifact key', () => {
        const t = make();
        const { id } = tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/1', title: 'Overview', kind: 'diagram' });
        const products = tickets.workProducts(t.id);
        expect(products).toHaveLength(1);
        expect(products[0]).toMatchObject({ id, type: 'artifact', externalId: 'overview', url: '/raw/1', title: 'Overview' });
        expect((products[0]!.metadata as { kind?: string }).kind).toBe('diagram');
      });

      it('updates the same row in place on a second publish under the same key', () => {
        const t = make();
        const first = tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/1', title: 'v1' });
        const second = tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/2', title: 'v2' });
        expect(second.id).toBe(first.id);
        const products = tickets.workProducts(t.id);
        expect(products).toHaveLength(1);
        expect(products[0]).toMatchObject({ url: '/raw/2', title: 'v2' });
      });

      it('keeps two artifacts under different keys as two independent work products', () => {
        const t = make();
        tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/overview' });
        tickets.putArtifactWorkProduct(AGENT, t.id, 'sequence', { url: '/raw/sequence' });
        expect(tickets.workProducts(t.id).map((p) => p.externalId).sort()).toEqual(['overview', 'sequence']);
      });
    });

    describe('artifacts (VS-270)', () => {
      const otherProject = (): string => {
        const id = newId();
        const now = nowIso();
        h.db.insert('projects', {
          id, workspaceId: h.workspaceId, slug: 'other', name: 'Other', gitUrl: 'git@example.com:acme/other.git',
          defaultBranch: 'main', clonePath: join(h.root, 'other'), maxWorkers: 4, worktreeProvider: 'git',
          openspecEnabled: 1, policiesJson: {}, status: 'ready', createdAt: now, updatedAt: now,
        });
        return id;
      };

      it('lists only the artifacts belonging to the given project, joined with each ticket', () => {
        const a = make({ title: 'Ticket A' });
        const other = otherProject();
        const b = tickets.create(HUMAN, { kind: 'change', title: 'Ticket B', projectId: other, assigneeRoleId: null });
        tickets.putArtifactWorkProduct(AGENT, a.id, 'overview', { url: '/raw/a-overview', title: 'A overview' });
        tickets.putArtifactWorkProduct(AGENT, b.id, 'overview', { url: '/raw/b-overview', title: 'B overview' });

        const forA = tickets.artifacts(h.projectId);
        expect(forA).toHaveLength(1);
        expect(forA[0]).toMatchObject({ ticketId: a.id, ticketIdentifier: a.identifier, ticketTitle: 'Ticket A', key: 'overview', title: 'A overview', url: '/raw/a-overview' });

        const forAll = tickets.artifacts(null);
        expect(forAll.map((r) => r.ticketId).sort()).toEqual([a.id, b.id].sort());
      });

      it('excludes a project-less ticket from a specific-project call and includes it when unfiltered', () => {
        const a = make({ title: 'Has a project' });
        const orphan = tickets.create(HUMAN, { kind: 'change', title: 'No project', projectId: null, assigneeRoleId: null });
        tickets.putArtifactWorkProduct(AGENT, a.id, 'overview', { url: '/raw/a' });
        tickets.putArtifactWorkProduct(AGENT, orphan.id, 'overview', { url: '/raw/orphan' });

        expect(tickets.artifacts(h.projectId).map((r) => r.ticketId)).toEqual([a.id]);
        expect(tickets.artifacts(null).map((r) => r.ticketId).sort()).toEqual([a.id, orphan.id].sort());
      });

      it('republishing under the same key yields exactly one row, reflecting the latest publish', () => {
        const t = make();
        tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/1', title: 'v1' });
        tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/raw/2', title: 'v2' });
        const rows = tickets.artifacts(h.projectId).filter((r) => r.ticketId === t.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ url: '/raw/2', title: 'v2' });
      });

      it('sorts most-recently-updated first and carries kind through metadata', () => {
        // Real-clock timestamps can tie within the same millisecond (the project's own ULID/timestamp-tie
        // flake, VS-191) — set updated_at explicitly rather than relying on call order to produce distinct ones.
        const t = make();
        const first = tickets.putArtifactWorkProduct(AGENT, t.id, 'first', { url: '/raw/first', kind: 'diagram' });
        const second = tickets.putArtifactWorkProduct(AGENT, t.id, 'second', { url: '/raw/second' });
        h.db.update('ticket_work_products', first.id, { updatedAt: '2026-09-12T00:00:00.000Z' });
        h.db.update('ticket_work_products', second.id, { updatedAt: '2026-09-12T00:00:01.000Z' });
        const rows = tickets.artifacts(h.projectId);
        expect(rows.map((r) => r.key)).toEqual(['second', 'first']);
        expect(rows.find((r) => r.key === 'first')!.metadata['kind']).toBe('diagram');
      });

      it('marks a row previewable only when its artifact document was stored (VS-331)', () => {
        const t = make();
        // A link-only row, as VS-68's was recorded before VS-269 publishing existed.
        tickets.putArtifactWorkProduct(AGENT, t.id, 'link-only', { url: 'file:///tmp/nope' });
        // A real publish stores the `artifact:<key>` document alongside the work product.
        tickets.putDocument(AGENT, t.id, 'artifact:overview', '<!doctype html><html></html>', { system: true });
        tickets.putArtifactWorkProduct(AGENT, t.id, 'overview', { url: '/api/w/ws/tickets/t/artifacts/overview/raw' });

        const rows = tickets.artifacts(h.projectId);
        expect(rows.find((r) => r.key === 'link-only')!.previewable).toBe(false);
        expect(rows.find((r) => r.key === 'overview')!.previewable).toBe(true);
      });
    });

    it('lists the documents on a ticket with their current revision', () => {
      const t = make();
      tickets.putDocument(AGENT, t.id, 'report', 'r1');
      tickets.putDocument(AGENT, t.id, 'report', 'r2');
      tickets.putDocument(AGENT, t.id, 'notes', 'n1');
      expect(tickets.documents(t.id).map((d) => ({ key: d.key, revision: d.revision }))).toEqual([
        { key: 'notes', revision: 1 },
        { key: 'report', revision: 2 },
      ]);
      expect(tickets.documents(t.id)[1]?.updatedAt).not.toBe('');
    });

    describe('reading a document by id (VS-224)', () => {
      it('reads the current revision by id and names the key and currentRevision', () => {
        const t = make();
        tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart');
        tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart --now');
        const doc = h.db.get<{ id: string }>('SELECT id FROM ticket_documents WHERE ticket_id = ? AND key = ?', [t.id, 'action'])!;
        const found = tickets.getDocumentById(t.id, doc.id);
        expect(found).toMatchObject({ key: 'action', documentId: doc.id, revision: 2, currentRevision: 2, body: 'systemctl restart --now' });
      });

      it('reads an earlier revision at that revision', () => {
        const t = make();
        tickets.putDocument(AGENT, t.id, 'action', 'v1');
        tickets.putDocument(AGENT, t.id, 'action', 'v2');
        const doc = h.db.get<{ id: string }>('SELECT id FROM ticket_documents WHERE ticket_id = ? AND key = ?', [t.id, 'action'])!;
        expect(tickets.getDocumentById(t.id, doc.id, 1)).toMatchObject({ revision: 1, currentRevision: 2, body: 'v1' });
      });

      it('returns null for an unknown id, another ticket\'s document, and a revision that never existed', () => {
        const a = make();
        const b = make();
        const written = tickets.putDocument(AGENT, a.id, 'report', 'only on a');
        expect(tickets.getDocumentById(a.id, 'doc_unknown')).toBeNull();
        expect(tickets.getDocumentById(b.id, written.documentId)).toBeNull();
        expect(tickets.getDocumentById(a.id, written.documentId, 99)).toBeNull();
      });
    });

    it('raises a human-owned action_approval when an operational ticket writes action, and YOLO does not answer it', () => {
      h.db.update('projects', h.projectId, { policiesJson: { yolo: true } });
      const t = make({ kind: 'operational', title: 'Restart the daemon' });
      decisions.create.mockClear();
      const written = tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart agent-conductor');
      expect(written.revision).toBe(1);
      expect(decisions.create).toHaveBeenCalledTimes(1);
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        ticketId: t.id, kind: 'action_approval', owner: 'human',
      }));
      const call = decisions.create.mock.calls[0]?.[1];
      expect(call?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.action_approval));
      expect(call?.target).toEqual({ documentId: written.documentId, revision: 1 });
      tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart agent-conductor --now');
      expect(decisions.create).toHaveBeenCalledTimes(2);
    });

    it('stores an action document on a non-operational ticket without raising action_approval', () => {
      const t = make({ kind: 'scout', title: 'Investigate' });
      decisions.create.mockClear();
      tickets.putDocument(AGENT, t.id, 'action', 'not a gate');
      expect(decisions.create).not.toHaveBeenCalled();
      expect(tickets.getDocument(t.id, 'action')?.body).toBe('not a gate');
    });

    it('opens a merge_approval on in_review unless auto_merge is set', async () => {
      const t = make({ kind: 'task' });
      tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      await tickets.transition(AGENT, t.id, { to: 'in_review' });
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'merge_approval' }));
      // VS-111: the merge-approval card no longer offers Hold, so the decision it answers must never
      // offer a third key that a card could be tempted to send.
      const mergeCall = decisions.create.mock.calls.find((c) => c[1]?.kind === 'merge_approval');
      expect(mergeCall?.[1]?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.merge_approval));

      decisions.create.mockClear();
      const auto = make({ kind: 'task', autoMerge: true, title: 'auto' });
      tickets.addWorkProduct(AGENT, auto.id, { type: 'branch', title: 'work' });
      h.db.update('tickets', auto.id, { status: 'in_progress' });
      await tickets.transition(AGENT, auto.id, { to: 'in_review' });
      expect(decisions.create).not.toHaveBeenCalled();
    });
  });

  describe('checkout', () => {
    it('is idempotent for the bound worker and conflicts for anyone else', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      tickets.checkout(AGENT, t.id, 'run-1', workerId);
      expect(tickets.get(t.id).checkoutRunId).toBe('run-1');
      expect(tickets.checkout(AGENT, t.id, 'run-2', workerId).executionRunId).toBe('run-2');
      expect(() => tickets.checkout(AGENT, t.id, 'run-3', 'some-other-agent')).toThrow(OcError);
      try {
        tickets.checkout(AGENT, t.id, 'run-3', 'some-other-agent');
      } catch (e) {
        expect((e as OcError).code).toBe('conflict');
      }
    });

    it('conflicts when another agent holds the execution lock on an unbound ticket', () => {
      const t = make({ assigneeRoleId: null });
      const other = h.addWorker(null);
      h.db.insert('runs', {
        id: 'run-other', workspaceId: h.workspaceId, agentId: other, ticketId: t.id, runtimeId: 'claude',
        status: 'running', turnEpoch: 1, cwd: '/tmp', createdAt: nowIso(),
      });
      h.db.update('tickets', t.id, { executionRunId: 'run-other' });
      expect(() => tickets.checkout(AGENT, t.id, 'run-mine', 'agent-mine')).toThrow(/locked by run/);
    });

    it('releases only its own run lock', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      tickets.checkout(AGENT, t.id, 'run-1', workerId);
      tickets.release(AGENT, t.id, 'run-other');
      expect(tickets.get(t.id).executionRunId).toBe('run-1');
      tickets.release(AGENT, t.id, 'run-1', 'done for now');
      expect(tickets.get(t.id).executionRunId).toBeNull();
      expect(tickets.get(t.id).checkoutRunId).toBeNull();
    });
  });

  describe('comments and propagation', () => {
    it('wakes the worker on a human comment but not on an agent comment', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      tickets.comment(AGENT, t.id, 'working on it', 'status');
      expect(wake.calls).toHaveLength(0);
      tickets.comment(HUMAN, t.id, 'please also add tests');
      expect(wake.calls).toEqual([expect.objectContaining({ agentId: workerId, input: expect.objectContaining({ source: 'ticket_comment' }) })]);
      expect(tickets.comments(t.id)).toHaveLength(2);
    });

    it("interrupts the worker's running turn when a human comments (VS-662)", () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      const cancel = vi.fn(async () => undefined);
      h.services.runs = { cancel } as never;
      runState(h.ctx).active.set('run-live', {
        runId: 'run-live', agentId: workerId, startedAt: Date.now(), pid: 1, cancel: async () => undefined,
      });

      tickets.comment(HUMAN, t.id, 'also drop the CSV export');

      expect(cancel).toHaveBeenCalledWith(HUMAN, 'run-live', 'interrupt', 'message');
      expect(wake.calls).toHaveLength(1);
      expect(wake.calls[0]!.agentId).toBe(workerId);
      expect(wake.calls[0]!.input.payload).toMatchObject({ body: 'also drop the CSV export', interruptedRunId: 'run-live' });
    });

    // VS-275: a decision held under the weaver's concern (VS-266) is answered by the worker's fix,
    // which arrives as an ordinary comment. Every wake below is a notification only — resolving the
    // concern stays the weaver's judgement through weave_decision_review.
    const seedDecision = (ticketId: string, over: Record<string, unknown> = {}): string => {
      const id = newId();
      h.db.insert('decisions', {
        id, workspaceId: h.workspaceId, ticketId, kind: 'merge_approval', owner: 'human', title: 'Merge?',
        context: '', optionsJson: [], allowFreeText: 1, status: 'open',
        weaverReviewStatus: 'concerns', weaverReviewedAt: nowIso(), weaverReviewNote: 'split the migration',
        createdAt: nowIso(), ...over,
      });
      return id;
    };
    const weaverCommentWakes = () => wake.calls.filter((c) => c.agentId === h.conductorId && c.input.source === 'ticket_comment');

    it('wakes the weaver when a worker comments on a ticket whose decision is marked concerns', () => {
      const t = make();
      const decisionId = seedDecision(t.id);
      tickets.comment(AGENT, t.id, 'fixed in abc123, please re-read');
      const call = weaverCommentWakes();
      expect(call).toHaveLength(1);
      expect(call[0]!.input.reason).toContain(t.identifier);
      expect(call[0]!.input.payload).toMatchObject({ ticketId: t.id, decisionId });
      // Notification only: the hold is not moved automatically.
      expect(h.db.get('SELECT * FROM decisions WHERE id = ?', [decisionId])).toMatchObject({
        status: 'open', weaverReviewStatus: 'concerns', weaverReviewNote: 'split the migration',
      });
    });

    it('wakes the weaver for a worker status comment on a held ticket', () => {
      const t = make();
      const decisionId = seedDecision(t.id);
      tickets.comment(AGENT, t.id, 'fix pushed: abc123', 'status');
      expect(weaverCommentWakes()[0]!.input.payload).toMatchObject({ decisionId });
    });

    it('enqueues one wake per comment however many decisions are marked concerns', () => {
      const t = make();
      seedDecision(t.id);
      seedDecision(t.id);
      tickets.comment(AGENT, t.id, 'both addressed');
      expect(weaverCommentWakes()).toHaveLength(1);
    });

    it('does not wake the weaver when no decision is marked concerns', () => {
      const t = make();
      seedDecision(t.id, { weaverReviewStatus: 'unseen', weaverReviewNote: null, weaverReviewedAt: null });
      tickets.comment(AGENT, t.id, 'still working', 'status');
      expect(weaverCommentWakes()).toHaveLength(0);
    });

    it('does not wake the weaver for a looked mark or an answered concerns decision', () => {
      const looked = make();
      seedDecision(looked.id, { weaverReviewStatus: 'looked', weaverReviewNote: 'plan is clean' });
      tickets.comment(AGENT, looked.id, 'nudge');
      expect(weaverCommentWakes()).toHaveLength(0);

      const answered = make({ title: 'Answered' });
      seedDecision(answered.id, { status: 'answered', answerKey: 'approve', answeredAt: nowIso() });
      tickets.comment(AGENT, answered.id, 'already handled');
      expect(weaverCommentWakes()).toHaveLength(0);
    });

    it('never wakes the weaver for the weaver own comment', () => {
      const t = make();
      seedDecision(t.id);
      tickets.comment({ kind: 'agent', id: h.conductorId, runId: 'run-weaver' }, t.id, 're-reading now');
      expect(weaverCommentWakes()).toHaveLength(0);
    });

    it('leaves human comment routing unchanged when a decision is held', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      seedDecision(t.id);
      tickets.comment(HUMAN, t.id, 'any update?');
      expect(wake.calls).toEqual([
        expect.objectContaining({ agentId: workerId, input: expect.objectContaining({ source: 'ticket_comment' }) }),
      ]);
      expect(wake.calls.some((c) => c.agentId === h.conductorId)).toBe(false);
    });

    // A human's comment is a human's words: it rides in the wake payload whole, however long. Only
    // the one-line prose excerpts (the relaunch note, the no-role reason) are cut, and they point at
    // `weave_ticket_comments` for the rest.
    describe('a human comment reaches the wake whole (VS-242)', () => {
      const tick = () => new Promise((r) => setImmediate(r));

      it('carries a human comment whole, however long, with no truncation fields', () => {
        const t = make();
        h.addWorker(t.id);
        const body = 'q'.repeat(9000);
        tickets.comment(HUMAN, t.id, body);
        const call = wake.calls[0]!;
        const payload = call.input.payload as { body: string; truncated?: boolean; bodyLength?: number };
        expect(payload.body).toBe(body);
        expect(payload).not.toHaveProperty('truncated');
        expect(payload).not.toHaveProperty('bodyLength');
        expect(call.input.reason).toBe(`new comment on ${t.identifier}`);
      });

      it('leaves a within-bound comment unchanged, with no truncation fields and an unchanged reason', () => {
        const t = make();
        h.addWorker(t.id);
        const body = 'please also add tests';
        tickets.comment(HUMAN, t.id, body);
        const call = wake.calls[0]!;
        const payload = call.input.payload as Record<string, unknown>;
        expect(payload.body).toBe(body);
        expect(payload).not.toHaveProperty('truncated');
        expect(payload).not.toHaveProperty('bodyLength');
        expect(call.input.reason).toBe(`new comment on ${t.identifier}`);
      });

      it('carries the whole body to the worker a follow-up spawns', async () => {
        const t = make();
        const body = 'w'.repeat(9000);
        tickets.comment(HUMAN, t.id, body);
        await tick();
        const call = wake.calls.find((c) => c.input.source === 'ticket_comment');
        expect((call?.input.payload as { body: string }).body).toBe(body);
      });

      it('marks the relaunch note when the reply is longer than its excerpt, and leaves a short one alone', async () => {
        const t = make();
        h.addWorker(t.id);
        h.db.update('tickets', t.id, { workerId: null });
        const relaunch = (h.services.workers as unknown as { relaunch: ReturnType<typeof vi.fn> }).relaunch;

        tickets.comment(HUMAN, t.id, 'r'.repeat(320));
        await tick();
        expect(relaunch).toHaveBeenCalledTimes(1);
        const marked = String(relaunch.mock.calls[0]![2]);
        expect(marked).toContain(t.identifier);
        expect(marked).toContain('weave_ticket_comments');

        relaunch.mockClear();
        tickets.comment(HUMAN, t.id, 'a short reply');
        await tick();
        const note = String(relaunch.mock.calls[0]![2]);
        expect(note).toContain('a short reply');
        expect(note).not.toContain('weave_ticket_comments');
      });

      it('points the conductor at the full comment when a workerless ticket has no role', async () => {
        const t = make({ assigneeRoleId: null });
        const body = 'n'.repeat(9000);
        tickets.comment(HUMAN, t.id, body);
        await tick();
        const call = wake.calls.find((c) => c.agentId === h.conductorId);
        expect(call?.input.reason).toContain('weave_ticket_comments');
        expect((call?.input.payload as { body: string }).body).toBe(body);
      });
    });

    it('moves a blocked dependent back to todo and wakes it when its blockers land', async () => {
      const blocker = make({ title: 'blocker' });
      const dep = make({ title: 'dependent' });
      tickets.setBlockers(HUMAN, dep.id, [blocker.id]);
      expect(tickets.get(dep.id).status).toBe('blocked');
      const depWorker = h.addWorker(dep.id);
      h.db.update('tickets', blocker.id, { status: 'in_progress' });
      await tickets.transition(AGENT, blocker.id, { to: 'in_review' }).catch(() => undefined);
      tickets.addWorkProduct(AGENT, blocker.id, { type: 'branch', title: 'ac/x' });
      h.db.update('tickets', blocker.id, { status: 'merging', autoMerge: 1 });
      // VS-250: done from merging is merge-done's alone, and that is the path these tests mean.
      await tickets.mergeDone(SYSTEM, blocker.id, {});
      expect(tickets.get(dep.id).status).toBe('todo');
      expect(wake.calls.some((c) => c.agentId === depWorker && c.input.source === 'blockers_resolved')).toBe(true);
    });

    // VS-118: a dependent blocked while `approved` (or further along) used to lose that status to the
    // same `assigneeRoleId ? todo : backlog` guess `setBlockers` and this propagation used for a
    // ticket that never had a recorded prior status. Once one is recorded, it wins.
    it('returns a blocked dependent to the status it held, not always todo, when its blockers land', async () => {
      const blocker = make({ title: 'blocker' });
      const dep = make({ title: 'dependent' });
      h.db.update('tickets', dep.id, { status: 'approved' });
      tickets.setBlockers(HUMAN, dep.id, [blocker.id]);
      expect(tickets.get(dep.id)).toMatchObject({ status: 'blocked', blockedFromStatus: 'approved' });

      tickets.addWorkProduct(AGENT, blocker.id, { type: 'branch', title: 'ac/x' });
      h.db.update('tickets', blocker.id, { status: 'merging', autoMerge: 1 });
      // VS-250: done from merging is merge-done's alone, and that is the path these tests mean.
      await tickets.mergeDone(SYSTEM, blocker.id, {});

      expect(tickets.get(dep.id)).toMatchObject({ status: 'approved', blockedFromStatus: null });
    });

    it('setBlockers itself restores the status a ticket held before it was blocked', () => {
      const blocker = make({ title: 'blocker' });
      const dep = make({ title: 'dependent' });
      h.db.update('tickets', dep.id, { status: 'in_progress' });
      tickets.setBlockers(HUMAN, dep.id, [blocker.id]);
      expect(tickets.get(dep.id)).toMatchObject({ status: 'blocked', blockedFromStatus: 'in_progress' });

      tickets.setBlockers(HUMAN, dep.id, []);

      expect(tickets.get(dep.id)).toMatchObject({ status: 'in_progress', blockedFromStatus: null });
    });

    it('wakes the parent when every child is terminal', async () => {
      const parent = make({ title: 'parent' });
      const parentWorker = h.addWorker(parent.id);
      const child = make({ title: 'child', parentId: parent.id });
      tickets.cancel(HUMAN, child.id, 'not needed');
      expect(wake.calls.some((c) => c.agentId === parentWorker && c.input.source === 'children_completed')).toBe(true);
    });
  });

  // VS-517: a scout draft the planner dispatched before submission reports back to its plan's
  // planner, never the weaver — but only while the plan is still drafting.
  describe('scout report routing (VS-517)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** Finish a scout ticket's transitions and let the scheduled report-routing follow-up fire. */
    const finishScout = async (t: { id: string }) => {
      await tickets.transition(AGENT, t.id, { to: 'in_progress' });
      await tickets.transition(AGENT, t.id, { to: 'done' });
      vi.advanceTimersByTime(200);
      await tickets.stop();
    };

    it('wakes the plan\'s planner, not the weaver, when a dispatched scout finishes while its plan is drafting', async () => {
      const t = make({ kind: 'scout', title: 'Investigate' });
      h.services.planning = {
        findDraftByTicket: vi.fn((id: string) => (id === t.id ? { draftId: 'draft-1', planId: 'plan-1' } : null)),
        get: vi.fn(() => ({ id: 'plan-1', status: 'drafting' })),
      } as never;
      await finishScout(t);
      expect(wake.calls.some((c) => c.agentId === 'planner-plan-1' && c.input.source === 'scout_report')).toBe(true);
      expect(wake.calls.some((c) => c.agentId === h.conductorId)).toBe(false);
      expect((h.services.workers as unknown as { ensurePlanner: ReturnType<typeof vi.fn> }).ensurePlanner).toHaveBeenCalledWith(expect.anything(), 'plan-1');
    });

    it('does not try to reach a planner for a scout that was never dispatched from a plan', async () => {
      const t = make({ kind: 'scout', title: 'Investigate' });
      await finishScout(t);
      expect(wake.calls.some((c) => c.input.source === 'scout_report')).toBe(false);
    });

    it('falls back to no report routing once the dispatching plan is no longer drafting (submitted or discarded)', async () => {
      for (const status of ['submitted', 'discarded'] as const) {
        wake.calls.length = 0;
        const t = make({ kind: 'scout', title: 'Investigate' });
        h.services.planning = {
          findDraftByTicket: vi.fn(() => ({ draftId: 'draft-1', planId: 'plan-1' })),
          get: vi.fn(() => ({ id: 'plan-1', status })),
        } as never;
        await finishScout(t);
        expect(wake.calls.some((c) => c.input.source === 'scout_report')).toBe(false);
        expect((h.services.workers as unknown as { ensurePlanner: ReturnType<typeof vi.fn> }).ensurePlanner).not.toHaveBeenCalled();
      }
    });
  });

  // VS-118: `retry()` picked `in_progress` vs `todo` from `t.executionRunId`, which is always null
  // for a blocked ticket by the time a human retries it — the run that got it parked already cleared
  // its own lock. It must restore what the ticket actually was.
  describe('retry (VS-118)', () => {
    it('restores the ticket to the status it held before it was blocked, not always todo', async () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      const relaunch = vi.fn(async () => undefined);
      h.services.workers = { get: vi.fn(() => ({ id: workerId, status: 'active' })), relaunch } as never;
      h.db.update('tickets', t.id, { status: 'in_progress' });
      await tickets.transition(SYSTEM, t.id, { to: 'blocked', unblock: { owner: 'human', action: 'retry or cancel' } });

      const after = await tickets.retry(HUMAN, t.id, 'try again');

      expect(relaunch).toHaveBeenCalledWith(HUMAN, workerId, 'try again');
      expect(after.status).toBe('in_progress');
    });
  });

  describe('lastWorker (VS-106)', () => {
    it('names the ticket\'s worker even after retirement nulls its current one', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      expect(tickets.lastWorker(t.id)?.id).toBe(workerId);

      h.db.update('agents', workerId, { status: 'retired', retiredAt: nowIso() });
      h.db.update('tickets', t.id, { workerId: null });
      expect(tickets.lastWorker(t.id)?.id).toBe(workerId);
    });

    it('is null for a ticket that never had a worker', () => {
      const t = make();
      expect(tickets.lastWorker(t.id)).toBeNull();
    });
  });

  describe('terminal ticket releases its worker (VS-172)', () => {
    const LIVE = new Set(['provisioning', 'active', 'running']);

    it('cancel from todo takes an active worker out of the live set', () => {
      const t = make();
      const workerId = h.addWorker(t.id);
      h.db.insert('worktrees', {
        id: newId(), projectId: h.projectId, ticketId: t.id, agentId: workerId, provider: 'git',
        path: '/tmp/wt', branch: 'ac/test', status: 'active', createdAt: nowIso(),
      });
      tickets.cancel(HUMAN, t.id, 'not needed');
      const worker = h.db.get<Agent>('SELECT * FROM agents WHERE id = ?', [workerId])!;
      expect(LIVE.has(worker.status)).toBe(false);
      expect(worker.status).toBe('done');
      expect(h.db.get<{ status: string }>('SELECT status FROM worktrees WHERE agent_id = ?', [workerId])!.status).toBe('dirty');
    });

    it('transition to done takes an active worker out of the live set without a supervisor tick', async () => {
      const t = make({ kind: 'task' });
      const workerId = h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'in_progress' });
      await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: nothing to land' });
      const worker = h.db.get<Agent>('SELECT * FROM agents WHERE id = ?', [workerId])!;
      expect(LIVE.has(worker.status)).toBe(false);
      expect(worker.status).toBe('done');
    });

    it('leaves an already-retired worker retired', async () => {
      const t = make({ kind: 'task' });
      const workerId = h.addWorker(t.id, { status: 'retired', retiredAt: nowIso() });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: nothing to land' });
      expect(h.db.get<Agent>('SELECT * FROM agents WHERE id = ?', [workerId])!.status).toBe('retired');
    });

    it('still transitions a ticket that has no worker', async () => {
      const t = make({ kind: 'task' });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      expect((await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: nothing to land' })).status).toBe('done');
    });

    it('interrupts a different active run, but not the run that performs the terminal transition (VS-512)', async () => {
      const t = make({ kind: 'task' });
      const workerId = h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'in_progress' });
      const cancel = vi.fn();
      const cancelWakes = vi.fn();
      wake.cancelForAgent = cancelWakes;
      h.services.runs = { cancel } as never;
      h.db.insert('runs', {
        id: 'run-other', workspaceId: h.workspaceId, agentId: workerId, ticketId: t.id, runtimeId: 'claude',
        status: 'running', turnEpoch: 1, cwd: '/tmp', createdAt: nowIso(),
      });

      await tickets.transition({ kind: 'agent', id: workerId, runId: 'run-self' }, t.id, { to: 'done', note: 'ending: nothing to land' });
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      expect(cancelWakes).toHaveBeenCalledWith(workerId, expect.stringContaining('TST-'));
      expect(cancel).toHaveBeenCalledWith({ kind: 'agent', id: workerId, runId: 'run-self' }, 'run-other', 'interrupt');
    });
  });

  describe('a terminal ticket returns its persistent session, not its worker, to ticketless (VS-495)', () => {
    it('calls releaseSessionTicket for a session-kind agent instead of releaseWorkersForTerminal\'s worker path', async () => {
      const releaseSessionTicket = vi.fn(async () => undefined);
      h.services.workers = { ...(h.services.workers as object), releaseSessionTicket } as never;

      const t = make({ kind: 'task' });
      const sessionId = h.addWorker(t.id, { kind: 'session' });
      h.db.update('tickets', t.id, { status: 'in_progress' });

      await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: nothing to land' });

      expect(releaseSessionTicket).toHaveBeenCalledWith(expect.anything(), sessionId);
      // Unlike a worker, a session's status and worktree binding are not this transition's concern —
      // releaseSessionTicket (stubbed above) owns that; releaseWorkersForTerminal must not also touch
      // this row, since it is not `kind = 'worker'`.
      expect(h.db.get<Agent>('SELECT * FROM agents WHERE id = ?', [sessionId])!.status).not.toBe('done');
    });

    it('does not call releaseSessionTicket when the ticket has an ordinary worker', async () => {
      const releaseSessionTicket = vi.fn(async () => undefined);
      h.services.workers = { ...(h.services.workers as object), releaseSessionTicket } as never;

      const t = make({ kind: 'task' });
      h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'in_progress' });

      await tickets.transition(AGENT, t.id, { to: 'done', note: 'ending: nothing to land' });

      expect(releaseSessionTicket).not.toHaveBeenCalled();
    });
  });

  describe('mergeDone', () => {
    it('archives the openspec change and completes the ticket', async () => {
      const t = make();
      tickets.addWorkProduct(AGENT, t.id, { type: 'branch', title: 'work' });
      h.db.update('tickets', t.id, { status: 'merging' });
      const next = await tickets.mergeDone(AGENT, t.id, { mergeCommit: 'abc1234', method: 'squash' });
      expect(openspec.archiveAfterMerge).toHaveBeenCalledWith(t.id);
      expect(next.status).toBe('done');
      expect(next.delivery).toMatchObject({ merged: true, archivedAs: '2026-09-04-tst-1-thing' });
      expect(h.events.some((e) => e.type === 'ticket.merged')).toBe(true);
    });

    it('leaves the ticket merging with an unblock path when the archive fails', async () => {
      openspec.archiveAfterMerge.mockRejectedValueOnce(new Error('git push denied'));
      const t = make();
      h.db.update('tickets', t.id, { status: 'merging' });
      await expect(tickets.mergeDone(AGENT, t.id, {})).rejects.toThrow(/archive failed/);
      const after = tickets.get(t.id);
      expect(after.status).toBe('merging');
      expect(after.unblock).toMatchObject({ owner: 'weaver' });
      expect(wake.calls.some((c) => c.agentId === h.conductorId && c.input.source === 'system')).toBe(true);
    });

    it('refuses when the ticket is not merging', async () => {
      const t = make();
      await expect(tickets.mergeDone(AGENT, t.id, {})).rejects.toMatchObject({ code: 'wrong_status' });
    });

    it('refuses to complete a project-less ticket that still has a pull request to land (VS-665/VS-683)', async () => {
      const t = make({ projectId: null, assigneeRoleId: null });
      tickets.addWorkProduct(AGENT, t.id, { type: 'pull_request', url: 'https://example.com/pr/534' });
      h.db.update('tickets', t.id, { status: 'merging' });
      await expect(tickets.mergeDone(AGENT, t.id, {})).rejects.toMatchObject({ code: 'merge_unverified' });
      const after = tickets.get(t.id);
      expect(after.status).toBe('merging');
      expect(after.delivery).not.toMatchObject({ merged: true });
    });

    it('still completes a project-less ticket that has nothing to land', async () => {
      const t = make({ projectId: null, assigneeRoleId: null });
      h.db.update('tickets', t.id, { status: 'merging' });
      const next = await tickets.mergeDone(AGENT, t.id, {});
      expect(next.status).toBe('done');
    });
  });

  describe('post-merge follow-up work', () => {
    /** Merge `t` and let the scheduled follow-up work fire and settle. */
    const mergeAndDrain = async (t: { id: string }) => {
      h.db.update('tickets', t.id, { status: 'merging' });
      await tickets.mergeDone(AGENT, t.id, {});
      vi.advanceTimersByTime(200);
      await tickets.stop();
    };

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('re-indexes the merged ticket\'s project', async () => {
      const t = make();
      await mergeAndDrain(t);
      expect(specs.calls).toEqual([h.projectId]);
    });

    it('schedules nothing for a ticket without a project', async () => {
      const t = make({ projectId: null, assigneeRoleId: null });
      await mergeAndDrain(t);
      expect(specs.calls).toEqual([]);
    });

    it('contains a re-index that throws before it returns a promise', async () => {
      // `deps()` throws synchronously for a service the test did not stub, so the throw happens
      // before `index()` is called — the reason this timer used to take the whole run down.
      delete h.services.specs;
      const t = make();
      h.db.update('tickets', t.id, { status: 'merging' });
      await tickets.mergeDone(AGENT, t.id, {});
      expect(() => vi.advanceTimersByTime(200)).not.toThrow();
      await expect(tickets.stop()).resolves.toBeUndefined();
      expect(tickets.get(t.id).status).toBe('done');
    });

    it('contains a re-index that rejects, and still runs the next one', async () => {
      specs.index = vi.fn()
        .mockRejectedValueOnce(new Error('index failed'))
        .mockResolvedValueOnce({ capabilities: 0, changes: 0 });
      const first = make();
      const second = make();
      h.db.update('tickets', first.id, { status: 'merging' });
      h.db.update('tickets', second.id, { status: 'merging' });
      await tickets.mergeDone(AGENT, first.id, {});
      await tickets.mergeDone(AGENT, second.id, {});
      expect(() => vi.advanceTimersByTime(200)).not.toThrow();
      await expect(tickets.stop()).resolves.toBeUndefined();
      expect(specs.index).toHaveBeenCalledTimes(2);
      expect(tickets.get(second.id).status).toBe('done');
    });

    it('cancels work that has not fired yet', async () => {
      const t = make();
      h.db.update('tickets', t.id, { status: 'merging' });
      await tickets.mergeDone(AGENT, t.id, {});
      await tickets.stop();
      vi.advanceTimersByTime(1000);
      expect(specs.calls).toEqual([]);
    });

    it('waits for work already in flight', async () => {
      let release: () => void = () => {};
      let finished = false;
      specs.index = vi.fn(() => new Promise<{ capabilities: number; changes: number }>((resolve) => {
        release = () => { finished = true; resolve({ capabilities: 0, changes: 0 }); };
      })) as never;
      const t = make();
      h.db.update('tickets', t.id, { status: 'merging' });
      await tickets.mergeDone(AGENT, t.id, {});
      vi.advanceTimersByTime(200);
      const stopped = tickets.stop();
      expect(finished).toBe(false);
      release();
      await stopped;
      expect(finished).toBe(true);
    });

    it('resolves when idle and when called twice', async () => {
      await expect(tickets.stop()).resolves.toBeUndefined();
      const t = make();
      await mergeAndDrain(t);
      await expect(tickets.stop()).resolves.toBeUndefined();
    });
  });

  describe('livenessViolations', () => {
    it('ignores tickets with a pending spawn, an open decision or a queued wake', () => {
      const pendingSpawn = make({ title: 'waiting for a slot' });
      expect(tickets.livenessViolations().map((t) => t.id)).not.toContain(pendingSpawn.id);

      const stalled = make({ title: 'stalled' });
      const workerId = h.addWorker(stalled.id);
      h.db.update('tickets', stalled.id, { status: 'in_progress' });
      expect(tickets.livenessViolations().map((t) => t.id)).toContain(stalled.id);

      h.db.insert('wakeups', {
        id: newId(), workspaceId: h.workspaceId, agentId: workerId, source: 'system', reason: 'ping',
        payloadJson: {}, status: 'queued', createdAt: nowIso(),
      });
      expect(tickets.livenessViolations().map((t) => t.id)).not.toContain(stalled.id);
    });

    it('ignores an interactive session left open after conversation (VS-213)', () => {
      const session = make({ title: 'session', interactiveSession: true });
      h.addWorker(session.id);
      h.db.update('tickets', session.id, { status: 'todo' });
      expect(tickets.livenessViolations().map((t) => t.id)).not.toContain(session.id);
      h.db.update('tickets', session.id, { status: 'in_progress' });
      expect(tickets.livenessViolations().map((t) => t.id)).not.toContain(session.id);

      const ordinary = make({ title: 'ordinary' });
      h.addWorker(ordinary.id);
      h.db.update('tickets', ordinary.id, { status: 'in_progress' });
      expect(tickets.livenessViolations().map((t) => t.id)).toContain(ordinary.id);
    });

    it('ignores an in_progress operational ticket waiting on an open action_approval', () => {
      const t = make({ kind: 'operational', title: 'Restart the daemon' });
      h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'in_progress' });
      expect(tickets.livenessViolations().map((v) => v.id)).toContain(t.id);
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'action_approval', owner: 'human',
        title: 'Approve the action?', context: '', status: 'open', correlationKey: `action_approval:${t.id}`, createdAt: nowIso(),
      });
      expect(tickets.livenessViolations().map((v) => v.id)).not.toContain(t.id);
    });

    it('flags an in_progress operational ticket whose action_approval is answered and whose worker has no queued wake', () => {
      const t = make({ kind: 'operational', title: 'Restart the daemon' });
      h.addWorker(t.id);
      h.db.update('tickets', t.id, { status: 'in_progress' });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'action_approval', owner: 'human',
        title: 'Approve the action?', context: '', status: 'answered', answerKey: 'approve',
        correlationKey: `action_approval:${t.id}`, createdAt: nowIso(), answeredAt: nowIso(),
      });
      expect(tickets.livenessViolations().map((v) => v.id)).toContain(t.id);
    });
  });

  describe('repairApprovals', () => {
    it('raises a fresh plan_approval for a proposed ticket with none open, and leaves one with an open approval alone', async () => {
      const stranded = make({ title: 'stranded' });
      h.db.update('tickets', stranded.id, { status: 'proposed' });

      const fine = make({ title: 'fine' });
      h.db.update('tickets', fine.id, { status: 'proposed' });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: fine.id, kind: 'plan_approval', owner: 'human',
        title: 'Approve?', context: '', status: 'open', correlationKey: `plan_approval:${fine.id}`, createdAt: nowIso(),
      });
      decisions.create.mockClear();

      const repaired = await tickets.repairApprovals();
      expect(repaired).toEqual([{ id: stranded.id, identifier: stranded.identifier, kind: 'plan_approval' }]);
      expect(decisions.create).toHaveBeenCalledTimes(1);
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ticketId: stranded.id, kind: 'plan_approval' }));
      // VS-111: repairApprovals re-raises with its own (duplicated) options array — must not drift
      // from the one the normal `proposed` transition creates.
      expect(decisions.create.mock.calls[0]?.[1]?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.plan_approval));
    });

    it('raises a fresh merge_approval for an in_review, non-auto_merge ticket with none open, and skips auto_merge tickets', async () => {
      const stranded = make({ kind: 'task', title: 'stranded' });
      h.db.update('tickets', stranded.id, { status: 'in_review' });

      const auto = make({ kind: 'task', title: 'auto', autoMerge: true });
      h.db.update('tickets', auto.id, { status: 'in_review' });
      decisions.create.mockClear();

      const repaired = await tickets.repairApprovals();
      expect(repaired).toEqual([{ id: stranded.id, identifier: stranded.identifier, kind: 'merge_approval' }]);
      expect(decisions.create).toHaveBeenCalledTimes(1);
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ticketId: stranded.id, kind: 'merge_approval' }));
      // VS-111: same duplicated-array risk as the plan_approval repair path above.
      expect(decisions.create.mock.calls[0]?.[1]?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.merge_approval));
    });

    it('reports nothing when every waiting ticket already has an open approval', async () => {
      const t = make();
      h.db.update('tickets', t.id, { status: 'proposed' });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'plan_approval', owner: 'human',
        title: 'Approve?', context: '', status: 'open', correlationKey: `plan_approval:${t.id}`, createdAt: nowIso(),
      });
      expect(await tickets.repairApprovals()).toEqual([]);
    });

    it('re-raises action_approval for an operational ticket that wrote action and has none open, without YOLO', async () => {
      h.db.update('projects', h.projectId, { policiesJson: { yolo: true } });
      const neverWrote = make({ kind: 'operational', title: 'never wrote' });
      h.db.update('tickets', neverWrote.id, { status: 'in_progress' });

      const stranded = make({ kind: 'operational', title: 'stranded action' });
      h.db.update('tickets', stranded.id, { status: 'in_progress' });
      h.db.insert('ticket_documents', { id: newId(), ticketId: stranded.id, key: 'action', currentRevision: 1 });

      const fine = make({ kind: 'operational', title: 'fine action' });
      h.db.update('tickets', fine.id, { status: 'in_progress' });
      h.db.insert('ticket_documents', { id: newId(), ticketId: fine.id, key: 'action', currentRevision: 1 });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: fine.id, kind: 'action_approval', owner: 'human',
        title: 'Approve?', context: '', status: 'open', correlationKey: `action_approval:${fine.id}`, createdAt: nowIso(),
      });
      decisions.create.mockClear();

      const repaired = await tickets.repairApprovals();
      expect(repaired).toEqual([{ id: stranded.id, identifier: stranded.identifier, kind: 'action_approval' }]);
      expect(decisions.create).toHaveBeenCalledTimes(1);
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        ticketId: stranded.id, kind: 'action_approval', owner: 'human',
      }));
      expect(decisions.create.mock.calls[0]?.[1]?.options.map((o: { key: string }) => o.key)).toEqual(Object.values(NAMED_CARD_OPTION_KEYS.action_approval));
    });

    it('does not re-raise after approve, even across repeated repair sweeps', async () => {
      const t = make({ kind: 'operational', title: 'deploy' });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      const written = tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart agent-conductor');
      const target = decisions.create.mock.calls[0]?.[1]?.target as { documentId: string; revision: number };
      expect(target).toEqual({ documentId: written.documentId, revision: 1 });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'action_approval', owner: 'human',
        title: 'Approve?', context: '', status: 'answered', answerKey: 'approve',
        correlationKey: `action_approval:${t.id}`, targetJson: target, createdAt: nowIso(), answeredAt: nowIso(),
      });
      decisions.create.mockClear();
      expect(await tickets.repairApprovals()).toEqual([]);
      expect(await tickets.repairApprovals()).toEqual([]);
      expect(decisions.create).not.toHaveBeenCalled();
    });

    it('does not re-raise after revise until a new action revision is written', async () => {
      const t = make({ kind: 'operational', title: 'deploy' });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      const first = tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart agent-conductor');
      const target = decisions.create.mock.calls[0]?.[1]?.target as { documentId: string; revision: number };
      expect(target).toEqual({ documentId: first.documentId, revision: 1 });
      h.db.insert('decisions', {
        id: newId(), workspaceId: h.workspaceId, ticketId: t.id, kind: 'action_approval', owner: 'human',
        title: 'Approve?', context: '', status: 'answered', answerKey: 'revise',
        correlationKey: `action_approval:${t.id}`, targetJson: target, createdAt: nowIso(), answeredAt: nowIso(),
      });
      decisions.create.mockClear();
      expect(await tickets.repairApprovals()).toEqual([]);
      expect(decisions.create).not.toHaveBeenCalled();

      const second = tickets.putDocument(AGENT, t.id, 'action', 'systemctl restart agent-conductor --now');
      expect(second.revision).toBe(2);
      expect(decisions.create).toHaveBeenCalledTimes(1);
      expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        ticketId: t.id, kind: 'action_approval', target: { documentId: second.documentId, revision: 2 },
      }));
    });
  });

  it('lists and filters tickets', () => {
    make({ title: 'one', description: 'the body' });
    const two = make({ title: 'two', kind: 'scout' });
    tickets.cancel(HUMAN, two.id, 'nope');
    expect(tickets.list().total).toBe(1);
    expect(tickets.list().items[0]?.description).toBe('the body');
    expect(tickets.list({ includeTerminal: true }).total).toBe(2);
    expect(tickets.list({ kind: ['scout'], includeTerminal: true }).items[0]?.id).toBe(two.id);
    expect(tickets.list({ search: 'one' }).total).toBe(1);
    expect(tickets.list({ fields: 'label' }).items[0]?.description).toBe('');
    expect(tickets.get(tickets.list().items[0]!.id).description).toBe('the body');
  });

  it('orders finished tickets by when they landed, not by ticket number', () => {
    // Filed first but finished last, so number order and finish order disagree.
    const old = make({ title: 'long runner' });
    const fresh = make({ title: 'quick one' });
    const dropped = make({ title: 'dropped' });
    h.db.update('tickets', fresh.id, { status: 'done', completedAt: '2026-09-01T09:00:00.000Z' });
    h.db.update('tickets', dropped.id, { status: 'cancelled', cancelledAt: '2026-09-02T09:00:00.000Z' });
    h.db.update('tickets', old.id, { status: 'done', completedAt: '2026-09-03T09:00:00.000Z' });

    const finished = tickets.list({ status: ['done', 'cancelled'], sort: 'finished' });
    expect(finished.items.map((t) => t.id)).toEqual([old.id, dropped.id, fresh.id]);
    // The default ordering is unchanged: newest ticket number first.
    expect(tickets.list({ status: ['done', 'cancelled'] }).items.map((t) => t.id)).toEqual([dropped.id, fresh.id, old.id]);
  });

  describe('scheduled-task filing (VS-220)', () => {
    function seedRun(runId: string, wakes: Array<{ id: string; source: string; payload: Record<string, unknown>; bundle?: unknown[] }>): void {
      const ids: string[] = [];
      for (const w of wakes) {
        ids.push(w.id);
        h.db.insert('wakeups', {
          id: w.id, workspaceId: h.workspaceId, agentId: h.conductorId, source: w.source,
          reason: w.source, payloadJson: w.bundle ? { ...w.payload, bundle: w.bundle } : w.payload,
          status: 'claimed', runId, createdAt: nowIso(),
        });
      }
      h.db.insert('runs', {
        id: runId, workspaceId: h.workspaceId, agentId: h.conductorId, wakeupIdsJson: ids, runtimeId: 'claude',
        turnEpoch: 1, cwd: h.ctx.paths.weaver, createdAt: nowIso(),
      });
    }

    it('forbids create when flattened wakes are exclusively report routine fires', () => {
      seedRun('run-report-only', [{ id: 'wk-r', source: 'routine', payload: { routineId: 'r1', action: 'report', instruction: 'look' } }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-report-only' };
      expect(() => tickets.create(actor, { kind: 'scout', title: 'From an alarm', projectId: h.projectId })).toThrow(/cannot file tickets/);
    });

    it('allows create when a report fire is coalesced with a digest or ticket-event wake', () => {
      seedRun('run-digest', [{
        id: 'wk-d', source: 'system', payload: { kind: 'digest' },
        bundle: [{ source: 'routine', reason: 'scheduled task', payload: { routineId: 'r1', action: 'report' } }],
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-digest' };
      expect(tickets.create(actor, { kind: 'scout', title: 'From a digest turn', projectId: h.projectId }).title).toBe('From a digest turn');

      seedRun('run-ticket-event', [
        { id: 'wk-t', source: 'ticket_comment', payload: { ticketId: 't1' } },
        { id: 'wk-r2', source: 'routine', payload: { routineId: 'r1', action: 'report' } },
      ]);
      // Two top-level wakes: ticket_comment is claimed as a second row. The run lists both.
      const actor2: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-ticket-event' };
      expect(tickets.create(actor2, { kind: 'task', title: 'From a ticket-event turn', projectId: h.projectId }).title).toBe('From a ticket-event turn');
    });

    it('file_work cap 3 rejects the fourth ticket this fire', () => {
      seedRun('run-fw', [{
        id: 'wk-fw', source: 'routine',
        payload: { routineId: 'r-fw', action: 'file_work', maxTicketsPerFire: 3 },
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-fw' };
      for (let i = 1; i <= 3; i++) {
        tickets.create(actor, { kind: 'scout', title: `Item ${i}`, projectId: h.projectId });
      }
      expect(() => tickets.create(actor, { kind: 'scout', title: 'Item 4', projectId: h.projectId })).toThrow(/at most 3/);
    });

    const rejection = (fn: () => unknown): OcError => {
      let err: OcError | undefined;
      try { fn(); } catch (e) { err = e as OcError; }
      expect(err).toBeInstanceOf(OcError);
      expect(err!.code).toBe('validation');
      return err!;
    };

    it.each([1, 4, 5, 8])('file_work cap %i allows exactly that many and reports limit/filed/remaining', (cap) => {
      const runId = `run-cap-${cap}`;
      seedRun(runId, [{
        id: `wk-cap-${cap}`, source: 'routine',
        payload: { routineId: `r-cap-${cap}`, action: 'file_work', maxTicketsPerFire: cap },
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId };
      for (let i = 1; i <= cap; i++) {
        tickets.create(actor, { kind: 'scout', title: `Cap ${cap} item ${i}`, projectId: h.projectId });
      }
      const err = rejection(() => tickets.create(actor, { kind: 'scout', title: `Cap ${cap} overflow`, projectId: h.projectId }));
      expect(err.message).toContain(`at most ${cap} ticket(s) per fire`);
      expect(err.message).toContain(`${cap} filed this fire, 0 remaining`);
      expect(err.details).toMatchObject({ limit: cap, filed: cap, remaining: 0 });
      expect(tickets.list({ search: `Cap ${cap}` }).total).toBe(cap);
    });

    it('omitted maxTicketsPerFire defaults to a cap of 3', () => {
      seedRun('run-default-cap', [{
        id: 'wk-default-cap', source: 'routine',
        payload: { routineId: 'r-default-cap', action: 'file_work' },
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-default-cap' };
      for (let i = 1; i <= 3; i++) {
        tickets.create(actor, { kind: 'scout', title: `Default item ${i}`, projectId: h.projectId });
      }
      const err = rejection(() => tickets.create(actor, { kind: 'scout', title: 'Default overflow', projectId: h.projectId }));
      expect(err.message).toContain('at most 3 ticket(s) per fire');
      expect(err.message).toContain('3 filed this fire, 0 remaining');
      expect(err.details).toMatchObject({ limit: 3, filed: 3, remaining: 0 });
    });

    it('open tickets from earlier fires do not consume the new fire cap (fifth of eight is allowed)', () => {
      seedRun('run-prior-fire', [{
        id: 'wk-prior-fire', source: 'routine',
        payload: { routineId: 'r-incident', action: 'file_work', maxTicketsPerFire: 8 },
      }]);
      const priorActor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-prior-fire' };
      for (let i = 1; i <= 4; i++) {
        tickets.create(priorActor, { kind: 'scout', title: `Prior fire item ${i}`, projectId: h.projectId });
      }

      seedRun('run-new-fire', [{
        id: 'wk-new-fire', source: 'routine',
        payload: { routineId: 'r-incident', action: 'file_work', maxTicketsPerFire: 8 },
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-new-fire' };
      for (let i = 1; i <= 8; i++) {
        tickets.create(actor, { kind: 'scout', title: `New fire item ${i}`, projectId: h.projectId });
      }
      expect(tickets.list({ search: 'New fire item' }).total).toBe(8);
      const err = rejection(() => tickets.create(actor, { kind: 'scout', title: 'New fire overflow', projectId: h.projectId }));
      expect(err.message).toContain('at most 8 ticket(s) per fire');
      expect(err.message).toContain('8 filed this fire, 0 remaining');
      expect(err.details).toMatchObject({ limit: 8, filed: 8, remaining: 0 });
    });

    it('a caller-supplied originKind or originFingerprint cannot evade the cap', () => {
      seedRun('run-custom-origin', [{
        id: 'wk-custom-origin', source: 'routine',
        payload: { routineId: 'r-custom-origin', action: 'file_work', maxTicketsPerFire: 2 },
      }]);
      const actor: Actor = { kind: 'agent', id: h.conductorId, runId: 'run-custom-origin' };
      const first = tickets.create(actor, {
        kind: 'scout', title: 'Custom origin one', projectId: h.projectId,
        originKind: 'other', originFingerprint: 'custom:one',
      });
      const second = tickets.create(actor, {
        kind: 'task', title: 'Custom origin two', projectId: h.projectId,
        originFingerprint: 'routine:r-other:wrong-routine',
      });
      for (const t of [first, second]) {
        expect(t.originKind).toBe('routine');
        expect(t.originFingerprint).toMatch(/^routine:r-custom-origin:/);
      }
      const err = rejection(() => tickets.create(actor, { kind: 'scout', title: 'Custom origin overflow', projectId: h.projectId }));
      expect(err.message).toContain('at most 2 ticket(s) per fire');
      expect(err.details).toMatchObject({ limit: 2, filed: 2, remaining: 0 });
    });
  });

  describe('openPullRequest (VS-393)', () => {
    const forgeWith = (over: Partial<ForgeAdapter> = {}): ForgeAdapter => ({
      id: 'github',
      detect: async () => true,
      prState: async () => ({ state: 'open' as const, ciState: 'none' as const }),
      mergePr: async () => ({}),
      ...over,
    });
    const setProject = (over: Record<string, unknown> = {}): void => {
      h.services.projects = {
        get: () => ({ id: h.projectId, slug: 'api', clonePath: '/tmp/clone', defaultBranch: 'main', landingBranch: null, policies: { deliveryMode: 'pr' }, ...over }),
      } as never;
    };

    it('opens a pull request ready for review against the landing branch and records the work product (VS-889)', async () => {
      const create = vi.fn(async (_cwd: string, _opts: Record<string, unknown>) => ({ url: 'https://example.com/pr/7', number: 7 }));
      h.ctx.registries.forges.set('github', forgeWith({ createPullRequest: create }));
      setProject({ landingBranch: 'edge' });
      const t = make();

      const pr = await tickets.openPullRequest(AGENT, t.id, { title: 'TST-1: Add dark mode', body: 'body' });
      expect(pr).toEqual({ url: 'https://example.com/pr/7', number: 7 });
      const opts = create.mock.calls[0]?.[1];
      expect(opts).toMatchObject({ branch: 'ac/tst-1-add-dark-mode', base: 'edge', title: 'TST-1: Add dark mode' });
      expect(opts).not.toHaveProperty('draft');
      const wp = tickets.workProducts(t.id).find((w) => w['type'] === 'pull_request');
      expect(wp).toMatchObject({ url: 'https://example.com/pr/7', title: 'TST-1: Add dark mode' });
    });

    it('opens against a ticket whose project was derived from its role rather than stored null (VS-668)', async () => {
      const create = vi.fn(async () => ({ url: 'https://example.com/pr/9', number: 9 }));
      h.ctx.registries.forges.set('github', forgeWith({ createPullRequest: create }));
      setProject();
      const t = make({ projectId: null });
      expect(t.projectId).toBe(h.projectId);

      const pr = await tickets.openPullRequest(AGENT, t.id, { title: 'TST-1: Add dark mode' });
      expect(pr).toEqual({ url: 'https://example.com/pr/9', number: 9 });
    });

    it('reuses an open pull request on the branch, opens no second one, and never flips its draft state', async () => {
      const create = vi.fn(async () => ({ url: 'https://example.com/pr/8', number: 8 }));
      const forge = forgeWith({
        createPullRequest: create,
        pullRequestForBranch: vi.fn(async () => ({ url: 'https://example.com/pr/2', number: 2 })),
      });
      h.ctx.registries.forges.set('github', forge);
      setProject();
      const t = make();

      const pr = await tickets.openPullRequest(AGENT, t.id, { title: 'x' });
      expect(pr).toEqual({ url: 'https://example.com/pr/2', number: 2 });
      expect(create).not.toHaveBeenCalled();
      expect(tickets.workProducts(t.id).some((w) => w['url'] === 'https://example.com/pr/2')).toBe(true);
    });

    it('refuses a local-branch project', async () => {
      h.ctx.registries.forges.set('github', forgeWith({ createPullRequest: vi.fn() }));
      setProject({ policies: { deliveryMode: 'local-branch' } });
      const t = make();

      await expect(tickets.openPullRequest(AGENT, t.id, { title: 'x' })).rejects.toMatchObject({ code: 'validation' });
    });

    it('refuses when no forge can open a pull request', async () => {
      setProject();
      const t = make();

      await expect(tickets.openPullRequest(AGENT, t.id, { title: 'x' })).rejects.toMatchObject({ code: 'validation' });
    });
  });

  describe('a merge approval is never raised for a draft pull request (VS-889)', () => {
    const PR_URL = 'https://example.com/acme/api/pull/7';
    const branch = 'ac/test-review';
    const ready = async (clone: string) => {
      await git(['init', '-b', branch], clone);
      await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'review'], clone);
      return { url: PR_URL, baseRefName: 'main', headRefName: branch, isCrossRepository: false, headSha: (await git(['rev-parse', 'HEAD'], clone)).stdout.trim() };
    };
    const forgeWith = (over: Partial<ForgeAdapter> = {}): ForgeAdapter => ({
      id: 'github',
      detect: async () => true,
      prState: async () => ({ state: 'open' as const, ciState: 'none' as const }),
      mergePr: async () => ({}),
      ...over,
    });
    const inProgressWithPr = () => {
      const t = make({ kind: 'task' });
      h.db.insert('worktrees', { id: newId(), projectId: h.projectId, ticketId: t.id, agentId: null, provider: 'git', path: h.root, branch, status: 'active', createdAt: nowIso() });
      tickets.addWorkProduct(AGENT, t.id, { type: 'pull_request', url: PR_URL });
      h.db.update('tickets', t.id, { status: 'in_progress' });
      return t;
    };
    const useClone = (): string => {
      const clone = mkdtempSync(join(tmpdir(), 'ac-vs889-'));
      h.db.update('projects', h.projectId, { clonePath: clone, policiesJson: { deliveryMode: 'pr' } });
      return clone;
    };

    it('brings a draft out of draft before it creates the merge approval', async () => {
      const clone = useClone();
      const evidence = await ready(clone);
      const order: string[] = [];
      const markPullRequestReady = vi.fn(async () => { order.push('ready'); return { changed: true }; });
      h.ctx.registries.forges.set('github', forgeWith({
        prState: async () => ({ state: 'open' as const, ciState: 'none' as const, ...evidence, isDraft: order.length === 0 }),
        markPullRequestReady,
      }));
      decisions.create.mockImplementation((() => { order.push('card'); return { id: newId() }; }) as never);
      const t = inProgressWithPr();

      try {
        expect((await tickets.transition(AGENT, t.id, { to: 'in_review' })).status).toBe('in_review');
        expect(markPullRequestReady).toHaveBeenCalledWith(clone, PR_URL);
        expect(order).toEqual(['ready', 'card']);
      } finally { rmSync(clone, { recursive: true, force: true }); }
    });

    it('refuses in_review and raises no card when the draft cannot be brought out of draft', async () => {
      const clone = useClone();
      h.ctx.registries.forges.set('github', forgeWith({
        prState: async () => ({ state: 'open' as const, ciState: 'none' as const, isDraft: true }),
      }));
      const t = inProgressWithPr();

      try {
        await expect(tickets.transition(AGENT, t.id, { to: 'in_review' }))
          .rejects.toMatchObject({ code: 'pull_request_draft', details: { url: PR_URL } });
        expect(tickets.get(t.id).status).toBe('in_progress');
        expect(decisions.create).not.toHaveBeenCalled();
      } finally { rmSync(clone, { recursive: true, force: true }); }
    });

    it('refuses in_review when marking the draft ready fails', async () => {
      const clone = useClone();
      h.ctx.registries.forges.set('github', forgeWith({
        prState: async () => ({ state: 'open' as const, ciState: 'none' as const, isDraft: true }),
        markPullRequestReady: vi.fn(async () => { throw new Error('gh pr ready failed'); }),
      }));
      const t = inProgressWithPr();

      try {
        await expect(tickets.transition(AGENT, t.id, { to: 'in_review' }))
          .rejects.toMatchObject({ code: 'pull_request_draft', message: /gh pr ready failed/ });
        expect(tickets.get(t.id).status).toBe('in_progress');
        expect(decisions.create).not.toHaveBeenCalled();
      } finally { rmSync(clone, { recursive: true, force: true }); }
    });

    it('leaves a pull request that is not a draft alone and raises the card', async () => {
      const clone = useClone();
      const evidence = await ready(clone);
      const markPullRequestReady = vi.fn(async () => ({ changed: true }));
      h.ctx.registries.forges.set('github', forgeWith({
        prState: async () => ({ state: 'open' as const, ciState: 'success' as const, ...evidence, isDraft: false }),
        markPullRequestReady,
      }));
      const t = inProgressWithPr();

      try {
        expect((await tickets.transition(AGENT, t.id, { to: 'in_review' })).status).toBe('in_review');
        expect(markPullRequestReady).not.toHaveBeenCalled();
        expect(decisions.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'merge_approval', ticketId: t.id }));
      } finally { rmSync(clone, { recursive: true, force: true }); }
    });

    it('raises no repaired merge approval for a draft it cannot bring out of draft', async () => {
      const clone = useClone();
      h.ctx.registries.forges.set('github', forgeWith({
        prState: async () => ({ state: 'open' as const, ciState: 'none' as const, isDraft: true }),
      }));
      const t = make({ kind: 'task' });
      tickets.addWorkProduct(AGENT, t.id, { type: 'pull_request', url: PR_URL });
      h.db.update('tickets', t.id, { status: 'in_review' });

      try {
        const repaired = await tickets.repairApprovals();
        expect(repaired.some((r) => r.id === t.id)).toBe(false);
        expect(decisions.create).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'merge_approval', ticketId: t.id }));
      } finally { rmSync(clone, { recursive: true, force: true }); }
    });
  });
});
