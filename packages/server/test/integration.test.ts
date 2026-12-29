import type { CoreDispatcher } from '../../core/src/runs/dispatcher.js';
import { toolContractProvider } from '../src/tool-contract.js';
import { ChannelManager } from '../src/channels.js';
import { Db, newId } from '@weave-ai/db';
import { announceRestart } from '../src/restart-notice.js';
/**
 * End-to-end against the real core services (not the fakes), so route wiring and service
 * signatures stay honest. Uses core's own test harness for the temp workspace.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCore, initLogger, queueAssignment, type CoreServices } from '@weave-ai/core';
import { DaemonConfigSchema } from '@weave-ai/shared';
import { FakeRuntime } from '@weave-ai/runtime-sdk';
import { makeHarness } from '../../core/src/testing/context.js';
import { reconcileProjectArtifactsFromRepo } from '../../core/src/tickets/artifactRepoSync.js';
import { git } from '../../core/src/util/git.js';
import { createApp } from '../src/app.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import type { AppDeps, WorkspaceRuntime } from '../src/types.js';

initLogger(process.env.AC_LOG_LEVEL ?? 'silent');

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; });

function boot(): { deps: AppDeps; runtime: WorkspaceRuntime; harness: ReturnType<typeof makeHarness> } {
  const harness = makeHarness();
  harness.ctx.registries.runtimes.set('claude', Object.assign(new FakeRuntime(), { id: 'claude' }));
  harness.ctx.registries.runtimes.set('opencode', Object.assign(new FakeRuntime(), { id: 'opencode' }));
  cleanup = harness.cleanup;
  const services = createCore(harness.ctx);
  const runtime: WorkspaceRuntime = { id: harness.workspaceId, ctx: harness.ctx, services, channels: null, webhooks: null, push: null };
  const auth = { hasOperator: () => true, verify: () => ({ sessionId: 's1', operatorId: 'op1', kind: 'cli' as const }), totpEnabled: () => false } as unknown as AppDeps['auth'];
  const deps: AppDeps = {
    auth, daemon: DaemonConfigSchema.parse({}), workspaces: new Map([[harness.workspaceId, runtime]]),
    registries: harness.ctx.registries, listener: 'loopback', publicUrl: 'http://127.0.0.1:7433', version: 'test', uiDir: null,
  };
  return { deps, runtime, harness };
}

const H = { authorization: 'Bearer sess', 'content-type': 'application/json' };

describe('real core services over HTTP', () => {
  it('creates, reads and transitions a ticket', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const created = await (await app.fetch(new Request(`${base}/tickets`, {
      method: 'POST', headers: H, body: JSON.stringify({ projectId: harness.projectId, kind: 'task', title: 'Add a health check' }),
    }))).json();
    expect(created.identifier).toMatch(/^TST-\d+$/);

    const fetched = await (await app.fetch(new Request(`${base}/tickets/${created.identifier}`, { headers: H }))).json();
    expect(fetched.ticket.title).toBe('Add a health check');

    const moved = await app.fetch(new Request(`${base}/tickets/${created.id}/transition`, {
      method: 'POST', headers: H, body: JSON.stringify({ to: 'todo' }),
    }));
    expect(moved.status).toBe(200);
    expect((await moved.json()).status).toBe('todo');

    const listed = await (await app.fetch(new Request(`${base}/tickets`, { headers: H }))).json();
    expect(listed.total).toBe(1);
  });

  it('HTTP ticket list still includes description (VS-161)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    await app.fetch(new Request(`${base}/tickets`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ projectId: harness.projectId, kind: 'task', title: 'Keep the body', description: 'the body' }),
    }));
    const listed = await (await app.fetch(new Request(`${base}/tickets`, { headers: H }))).json();
    expect(listed.items[0].description).toBe('the body');
    const lean = await (await app.fetch(new Request(`${base}/tickets?fields=label`, { headers: H }))).json();
    expect(lean.items[0].description).toBe('');
    const detail = await (await app.fetch(new Request(`${base}/tickets/${listed.items[0].id}`, { headers: H }))).json();
    expect(detail.ticket.description).toBe('the body');
  });

  it('round-trips a ticket summary on create and patch (VS-146)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const created = await (await app.fetch(new Request(`${base}/tickets`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ projectId: harness.projectId, kind: 'task', title: 'Add a health check', summary: 'Why this ticket exists.' }),
    }))).json();
    expect(created.summary).toBe('Why this ticket exists.');

    const patched = await (await app.fetch(new Request(`${base}/tickets/${created.id}`, {
      method: 'PATCH', headers: H, body: JSON.stringify({ summary: 'Updated why.' }),
    }))).json();
    expect(patched.summary).toBe('Updated why.');

    const cleared = await (await app.fetch(new Request(`${base}/tickets/${created.id}`, {
      method: 'PATCH', headers: H, body: JSON.stringify({ summary: null }),
    }))).json();
    expect(cleared.summary).toBeNull();
  });

  it('answers a decision through the REST route', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const created = deps.workspaces.get(harness.workspaceId)!.services.decisions.create({ kind: 'human', id: null }, {
      kind: 'question', title: 'Ship it?', options: [{ key: 'yes', label: 'Yes' }],
    });
    const res = await app.fetch(new Request(`${base}/decisions/${created.id}/answer`, { method: 'POST', headers: H, body: JSON.stringify({ key: 'yes' }) }));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('answered');
  });

  it('dismisses an agent-raised decision through the REST route with the reason, and refuses an approval (VS-806)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const question = services.decisions.create({ kind: 'human', id: null }, { kind: 'question', title: 'Ship it?', options: [{ key: 'yes', label: 'Yes' }] });
    const res = await app.fetch(new Request(`${base}/decisions/${question.id}/dismiss`, { method: 'POST', headers: H, body: JSON.stringify({ reason: ' wrong project ' }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'withdrawn', answerText: 'wrong project' });

    const approval = services.decisions.create({ kind: 'human', id: null }, { kind: 'hire_approval', title: 'Hire?', options: [{ key: 'approve', label: 'Approve' }] });
    const refused = await app.fetch(new Request(`${base}/decisions/${approval.id}/dismiss`, { method: 'POST', headers: H, body: JSON.stringify({}) }));
    expect(refused.status).toBe(403);
    expect(services.decisions.get(approval.id).status).toBe('open');
  });

  // ---------- VS-106 ----------

  it('a reviewer conversation: queued delivery, approving the merge, then a retired worker is refused', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Add dark mode' });
    const workerId = harness.addWorker(ticket.id);
    harness.db.update('tickets', ticket.id, { status: 'in_review' });
    const decision = services.decisions.create({ kind: 'agent', id: workerId }, {
      kind: 'merge_approval', title: 'Merge dark mode?', ticketId: ticket.id, askedByAgentId: workerId, options: [{ key: 'approve', label: 'Approve' }, { key: 'changes', label: 'Request changes' }],
    });

    // No turn is executing (no active run seeded), so a live send queues rather than reaching a turn.
    const sent = await app.fetch(new Request(`${base}/workers/${workerId}/message`, {
      method: 'POST', headers: H, body: JSON.stringify({ body: 'why a token layer first?', live: true }),
    }));
    expect(sent.status).toBe(202);
    expect((await sent.json()).delivery).toBe('queued');
    expect(services.tickets.comments(ticket.id).at(-1)).toMatchObject({ body: 'why a token layer first?', kind: 'relay' });

    // Approving from the conversation answers the same decision the card would, landing the ticket.
    // VS-281: the weaver marks the card looked first; an unreviewed card is held.
    services.decisions.review({ kind: 'agent', id: harness.conductorId }, decision.id, { status: 'looked', note: 'diff matches the plan' });
    const approved = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H, body: JSON.stringify({ key: 'approve' }),
    }));
    expect(approved.status).toBe(200);
    expect(services.tickets.get(ticket.id).status).toBe('merging');

    // Once the worker has retired, the ticket still names it (VS-106's lastWorker fallback) and a
    // new message is refused rather than queued into nothing.
    harness.db.update('agents', workerId, { status: 'retired' });
    harness.db.run('UPDATE tickets SET worker_id = NULL WHERE id = ?', [ticket.id]);

    const detail = await (await app.fetch(new Request(`${base}/tickets/${ticket.id}`, { headers: H }))).json();
    expect(detail.worker).toMatchObject({ id: workerId, status: 'retired' });

    const refused = await app.fetch(new Request(`${base}/workers/${workerId}/message`, {
      method: 'POST', headers: H, body: JSON.stringify({ body: 'are you still there?', live: true }),
    }));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('wrong_status');
  });

  it('asking for revisions from the conversation answers the decision and wakes the worker with the words', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Add dark mode' });
    const workerId = harness.addWorker(ticket.id);
    harness.db.update('tickets', ticket.id, { status: 'in_review' });
    const decision = services.decisions.create({ kind: 'agent', id: workerId }, {
      kind: 'merge_approval', title: 'Merge dark mode?', ticketId: ticket.id, askedByAgentId: workerId, options: [{ key: 'approve', label: 'Approve' }, { key: 'changes', label: 'Request changes' }],
    });

    const revised = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H, body: JSON.stringify({ key: 'changes', text: 'please add a test' }),
    }));
    expect(revised.status).toBe(200);
    expect(services.tickets.get(ticket.id).status).toBe('in_progress');
    expect(services.tickets.comments(ticket.id).some((c) => c.body.includes('please add a test'))).toBe(true);
    expect(services.wake.listForAgent(workerId).length).toBeGreaterThan(0);
  });

  it('refuses approving a decision the weaver has concerns about over the REST route, then accepts an override (VS-266)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Add dark mode' });
    const workerId = harness.addWorker(ticket.id);
    harness.db.update('tickets', ticket.id, { status: 'in_review' });
    const decision = services.decisions.create({ kind: 'agent', id: workerId }, {
      kind: 'merge_approval', title: 'Merge dark mode?', ticketId: ticket.id, askedByAgentId: workerId, options: [{ key: 'approve', label: 'Approve' }, { key: 'changes', label: 'Request changes' }],
    });
    services.decisions.review({ kind: 'agent', id: harness.conductorId }, decision.id, { status: 'concerns', note: 'no dark-mode screenshot attached' });

    const refused = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H, body: JSON.stringify({ key: 'approve' }),
    }));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('revision_pending');
    expect(services.decisions.get(decision.id).status).toBe('open');

    const overridden = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ key: 'approve', overrideHold: true, overrideReason: 'screenshot not required for this change' }),
    }));
    expect(overridden.status).toBe(200);
    expect(services.tickets.get(ticket.id).status).toBe('merging');
  });

  it('refuses approving an unreviewed decision over the REST route, then accepts an override (VS-281)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Add dark mode' });
    const workerId = harness.addWorker(ticket.id);
    harness.db.update('tickets', ticket.id, { status: 'in_review' });
    const decision = services.decisions.create({ kind: 'agent', id: workerId }, {
      kind: 'merge_approval', title: 'Merge dark mode?', ticketId: ticket.id, askedByAgentId: workerId, options: [{ key: 'approve', label: 'Approve' }, { key: 'changes', label: 'Request changes' }],
    });

    const refused = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H, body: JSON.stringify({ key: 'approve' }),
    }));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatchObject({ code: 'revision_pending', details: { weaverReviewStatus: 'unseen' } });
    expect(services.decisions.get(decision.id).status).toBe('open');

    const overridden = await app.fetch(new Request(`${base}/decisions/${decision.id}/answer`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ key: 'approve', overrideHold: true, overrideReason: 'reviewed it myself, no need to wait' }),
    }));
    expect(overridden.status).toBe(200);
    expect(services.tickets.get(ticket.id).status).toBe('merging');
  });

  it('uses the launched employee identity for scheduled tool discovery and refresh', async () => {
    const { deps, harness, runtime } = boot();
    const { ctx, projectId, db } = harness;
    ctx.toolContractHash = toolContractProvider(runtime);
    const fake = new FakeRuntime();
    ctx.registries.runtimes.set('fake', fake);
    ctx.config.models = { weaver: { runtime: 'fake', model: null }, workers: { runtime: 'fake', model: null }, workerOptions: [] };
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const hired = await app.request(base + '/employees/new/settings', {
      method: 'POST', headers: H, body: JSON.stringify({
        projectId, profile: { name: 'Ops', position: 'Ops', instructions: 'Monitor exports' },
      }),
    });
    expect(hired.status).toBe(200);
    const e = await hired.json();
    const dispatcher = runtime.services.dispatcher as CoreDispatcher;
    const turn = async () => {
      const before = fake.inputs.length;
      await dispatcher.tick();
      await dispatcher.drain();
      const input = fake.inputs.slice(before).find(i => i.prompt.includes('## Project employee'))!;
      expect(input).toBeDefined();
      const server = input.mcpServers['weave-ai']!;
      const headers = { ...H, authorization: server.headers!.Authorization!, accept: 'application/json, text/event-stream' };
      const rpc = async (method: string, params: unknown) => {
        const res = await app.request(server.url!, { method: 'POST', headers,
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        expect(res.status).toBe(200);
        return (await res.json()).result;
      };
      const names = (await rpc('tools/list', {})).tools.map((t: { name: string }) => t.name);
      const rest = await app.request(base + '/agent/tools', { headers });
      expect((await rest.json()).map((t: { name: string }) => t.name)).toEqual(names);
      return { input, names, call: (name: string, args = {}) => rpc('tools/call', { name, arguments: args }) };
    };
    const onboard = await turn();
    const instructions = readFileSync(join(runtime.services.workers.get(e.id).homePath, 'AGENTS.md'), 'utf8');
    expect(instructions).toContain('Never file, claim');
    expect(instructions).not.toContain('assign it to your own role');
    expect(onboard.names).toContain('weave_employee_duties');
    expect(onboard.input.prompt).toContain('Services discovery is unavailable');
    expect(onboard.input.prompt).not.toContain('services_list');
    const ordinaryHash = ctx.toolContractHash('session', 'ordinary');
    expect(ordinaryHash).not.toBe(ctx.toolContractHash('session', e.id));
    expect(ctx.toolContractHash('session', 'ordinary')).toBe(ordinaryHash);
    const scheduled = () => {
      runtime.services.wake.enqueue(e.id, { source: 'system', reason: 'Scheduled', payload: { employeeTask: 'Inspect exports' } });
      return turn();
    };
    const run = await scheduled();
    expect(run.input.prompt).toContain('Inspect exports');
    expect((await run.call('weave_employee_duties')).structuredContent.data).toEqual([]);
    expect((await run.call('weave_employee_assets', { name: 'reports/export.md', content: 'Ready' })).structuredContent.ok).toBe(true);
    expect((await run.call('weave_employee_operations')).structuredContent.data.assets[0].name).toBe('reports/export.md');
    expect(run.input.session.ref).not.toBeNull();
    const proposal = 'weave_employee_propose_ticket';
    const draft = { title: 'Repair', description: 'Repair export', assigneeRoleId: harness.roleId };
    expect((await run.call(proposal, draft)).isError).toBe(true);
    db.update('employees', e.id, { profileJson: { ...e.profile, tickets: 'observe', manageDuties: false } });
    expect((await run.call(proposal, { title: 'Repair', description: 'Repair export' })).isError).toBe(true);
    const observer = await scheduled();
    expect(observer.input.session.ref).toBeNull();
    expect(observer.names).not.toContain(proposal);
    expect(observer.input.prompt).not.toContain(proposal);
    expect(observer.input.prompt).toContain('Duties are read-only');
    expect((await observer.call('weave_employee_duties', { spec: { instruction: 'Report', cadence: 'daily' } })).isError).toBe(true);
    expect((await observer.call('weave_employee_duties')).structuredContent.data).toEqual([]);

    const service = { name: 'services_list', description: 'Service discovery', inputSchema: { type: 'object' },
      handler: async () => ['exports'] };
    const other = makeHarness();
    try {
      other.ctx.plugins.tools.push({ ...service, scope: 'all' });
      const isolated = await scheduled();
      expect(isolated.names).not.toContain(service.name);
      expect(isolated.input.prompt).not.toContain(service.name);
      expect((await isolated.call(service.name)).structuredContent.error.code).toBe('not_found');
    } finally { other.cleanup(); }
    ctx.plugins.tools.push({ ...service, scope: 'worker' });
    const restricted = await scheduled();
    expect(restricted.names).not.toContain(service.name);
    expect(restricted.input.prompt).not.toContain(service.name);
    expect((await restricted.call(service.name)).isError).toBe(true);
    expect(restricted.input.session.ref).not.toBeNull();
    ctx.plugins.tools.pop();
    ctx.plugins.tools.push({ ...service, scope: 'all' });
    const enabled = await scheduled();
    expect(enabled.input.session.ref).toBeNull();
    expect(enabled.names).toContain(service.name);
    expect(enabled.input.prompt).toContain(service.name);
    expect((await enabled.call(service.name)).structuredContent.data).toEqual(['exports']);
    db.update('employees', e.id, { profileJson: { ...e.profile, tickets: 'delegate' } });
    const delegate = await scheduled();
    expect(delegate.input.prompt).toContain('You may propose an engineering role');
    expect((await delegate.call(proposal, draft)).structuredContent.data.status).toBe('awaiting_approval');

    const colleague = await app.request(base + '/employees/new/settings', {
      method: 'POST', headers: H, body: JSON.stringify({
        projectId, profile: { name: 'Support', position: 'Support', instructions: 'Monitor reports' },
      }),
    });
    expect(colleague.status).toBe(200);
    queueAssignment(ctx, await colleague.json(), 'foreign', 'Check reports');
    const foreign = db.get<{ id: string }>("SELECT id FROM employee_queue WHERE event_key='foreign'")!;
    db.update('employee_queue', foreign.id, { status: 'dispatched' });
    expect((await delegate.call('weave_employee_operations', {
      result: { id: foreign.id, status: 'verified', evidence: 'unrelated' },
    })).isError).toBe(true);
    expect(db.get('SELECT status FROM employee_queue WHERE id=?', [foreign.id])).toEqual({ status: 'dispatched' });
  });

  it.each(['worker', 'session'] as const)('isolates employee tools from an ordinary %s', async agentKind => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const token = await signRunToken(runTokenSecret(harness.db), {
      workspaceId: harness.workspaceId, runId: 'control', agentId: 'ordinary', agentKind,
      projectId: harness.projectId, ticketId: null, roleId: harness.roleId, planId: null,
    });
    const headers = { ...H, authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream' };
    const rpc = async (method: string, params: unknown) => {
      const res = await app.request('http://127.0.0.1/mcp/runs/control', {
        method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return (await res.json()).result;
    };
    const names = (await rpc('tools/list', {})).tools.map((t: { name: string }) => t.name);
    expect(names.filter((n: string) => n.startsWith('weave_employee_'))).toEqual([]);
    expect(names).toContain('weave_ticket_create');
    expect(names.includes('weave_session_take_ticket')).toBe(agentKind === 'session');
    expect((await rpc('tools/call', { name: 'weave_employee_duties', arguments: {} })).structuredContent.error.code).toBe('forbidden');
  });

  it('preserves employee scope through signed MCP discovery, duty registration and ticket guards', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const hired = await app.request(base + '/employees/new/settings', {
      method: 'POST', headers: H, body: JSON.stringify({
        projectId: harness.projectId, profile: { name: 'Mira', position: 'Ops', instructions: 'Monitor exports' },
      }),
    });
    expect(hired.status).toBe(200);
    const e = await hired.json();
    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_employee', agentId: e.id, agentKind: 'session',
      projectId: harness.projectId, ticketId: null, roleId: e.roleId, planId: null,
    });
    const headers = { ...H, authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream' };
    const rpc = async (method: string, params: unknown) => {
      const res = await app.request('http://127.0.0.1/mcp/runs/run_employee', {
        method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      expect(res.status).toBe(200);
      return (await res.json()).result;
    };
    const names = (await rpc('tools/list', {})).tools.map((t: {name: string}) => t.name);
    expect(names.filter((n: string) => n.startsWith('weave_employee_'))).toHaveLength(8);
    expect(names).not.toContain('weave_session_take_ticket');
    const call = (name: string, args: unknown) => rpc('tools/call', { name, arguments: args });
    const duty = await call('weave_employee_duties', { spec: { instruction: 'Report', cadence: 'daily' } });
    expect(duty.structuredContent.ok).toBe(true);
    expect((await call('weave_employee_duties', {})).structuredContent.data[0].id).toBe(duty.structuredContent.data.id);
    expect((await call('weave_employee_assets', {name:'reports/baseline.md',content:'Baseline'})).structuredContent.ok).toBe(true);
    expect((await call('weave_employee_operations', {})).structuredContent.data.assets[0].name).toBe('reports/baseline.md');
    expect((await call('weave_session_take_ticket', {title:'Forbidden',kind:'task'})).isError).toBe(true);
    const rest = await app.request(base + '/agent/tools', { headers });
    expect((await rest.json()).map((t: {name:string}) => t.name)).toEqual(names);
    const draft = {title:'A proposed change',description:'Record the missing field for future exports.'};
    expect(names).not.toContain('weave_ticket_create');
    expect((await call('weave_ticket_create',{...draft,kind:'task'})).isError).toBe(true);
    const proposed=(await call('weave_employee_propose_ticket',draft)).structuredContent.data;
    expect(proposed.status).toBe('awaiting_approval');
    const decisionPath=base+'/employees/'+e.id+'/proposals/'+proposed.proposalId;
    const postDecision = (headers:Record<string,string>)=>app.request(decisionPath,{method:'POST',headers,body:JSON.stringify({decision:'approve',title:'Swapped'})});
    expect((await postDecision(headers)).status).toBe(403);
    expect(harness.db.all('SELECT id FROM tickets WHERE title=?',[draft.title])).toHaveLength(0);
    expect((await postDecision(H)).status).toBe(200);
    expect((await postDecision(H)).status).toBe(409);
    expect(harness.db.all('SELECT id FROM tickets WHERE title=?',[draft.title])).toHaveLength(1);
    // A real employee turn, including an originating Telegram topic.
    const { db } = harness;
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    db.update('employees', e.id, { botId: '123', profileJson: { ...e.profile, owner: '42', group: '-100' } });
    const msg = await services.threads.inbound({kind:'human',id:'42'}, e.threadId, 'Export this data');
    db.insert('employee_inbound', {id:msg.id,chat:'-100',topic:7});
    const wakes = services.wake.listForAgent(e.id,['queued']);
    const home = services.workers.get(e.id).homePath;
    db.insert('runs', {
      id:'run_employee', workspaceId:harness.workspaceId, agentId:e.id, status:'running', runtimeId:'claude',
      turnEpoch:1, cwd:home, wakeupIdsJson:wakes.map(w=>w.id), createdAt:new Date().toISOString(),
    });
    for (const w of wakes) db.update('wakeups',w.id,{status:'claimed',runId:'run_employee'});
    const dir = join(home, 'exports');
    mkdirSync(dir, {recursive:true});
    writeFileSync(join(dir,'chart.png'), Buffer.from('89504e470d0a1a0a','hex'));
    symlinkSync(join(dir,'chart.png'), join(dir,'linked.png'));
    const send = (files: unknown[]) => call('weave_employee_send_files',{files});
    for (const filename of ['../AGENTS.md','.env','linked.png','missing.csv']) {
      expect((await send([{filename:'ok.txt',text:'ok'},{filename}])).isError).toBe(true);
    }
    expect(db.all('SELECT id FROM employee_delivery')).toHaveLength(0);
    const queued = await send([{filename:'urls.csv',text:'url\nhttps://example.com'},{filename:'chart.png'},
      {filename:'results.json',text:'{"count":1}'},{filename:'list.txt',text:'one'}]);
    expect(queued.structuredContent.data.telegram).toBe('queued');
    rmSync(join(dir,'chart.png'));
    const rows = db.all<{chat:string;topic:number;attachmentId:string}>('SELECT * FROM employee_delivery ORDER BY id');
    expect(rows).toHaveLength(4);
    expect(rows.every(r=>r.chat==='-100' && r.topic===7)).toBe(true);
    const copies = rows.map(r=>services.threads.attachment(e.threadId,r.attachmentId));
    expect(copies.map(c=>c.attachment.mediaType)).toEqual(['text/csv','image/png','application/json','text/plain']);
    expect(copies[1]!.bytes.toString('hex')).toBe('89504e470d0a1a0a');
    expect((await send([{filename:'other.txt',text:'duplicate'}])).isError).toBe(true);

  });

  it('serves an agent tool call backed by real services', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Worker work' });
    const agentId = harness.addWorker(ticket.id);
    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_1', agentId, agentKind: 'worker', projectId: harness.projectId, ticketId: ticket.id, roleId: harness.roleId,
    });
    const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_ticket_comment`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { id: ticket.identifier, body: 'checked out and working' } }),
    }));
    const payload = await res.json();
    expect(payload.ok).toBe(true);
    expect(services.tickets.comments(ticket.id).at(-1)?.body).toBe('checked out and working');
  });

  describe('weave_human_send reply targets', () => {
    /** Raises a real human_message wake for the conductor and binds it to a run, the way a dispatched turn would. */
    async function turnWokenBy(
      harness: ReturnType<typeof makeHarness>,
      services: ReturnType<typeof createCore>,
      bodies: string[],
    ): Promise<{ threadId: string; token: string; messageIds: string[] }> {
      const thread = services.threads.bindOrGet('web', `web-${Math.random()}`, null, 'Victor');
      const messageIds: string[] = [];
      for (const body of bodies) {
        const msg = await services.threads.inbound({ kind: 'human', id: null }, thread.id, body);
        messageIds.push(msg.id);
      }
      const wakes = services.wake.listForAgent(harness.conductorId, ['queued']).filter((w) => messageIds.includes((w.payload as { messageId?: string }).messageId ?? ''));
      const runId = 'run_reply';
      harness.db.insert('runs', {
        id: runId, workspaceId: harness.workspaceId, agentId: harness.conductorId, ticketId: null,
        wakeupIdsJson: wakes.map((w) => w.id), runtimeId: 'claude', model: null, status: 'queued',
        turnEpoch: 1, cwd: '/tmp', retryOfRunId: null, createdAt: new Date().toISOString(),
      });
      const token = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId, agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
      return { threadId: thread.id, token, messageIds };
    }

    it('defaults the reply target to the single message that woke the turn', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const { threadId, token, messageIds } = await turnWokenBy(harness, services, ['are you still there?']);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { body: 'yes, still here' } }),
      }));
      expect((await res.json()).ok).toBe(true);

      const sent = services.threads.messages(threadId).at(-1);
      expect(sent?.body).toBe('yes, still here');
      expect(sent?.replyToMessageId).toBe(messageIds[0]);
      expect(sent?.replyToExcerpt).toBe('are you still there?');
    });

    it('sends with no reply target when replyToMessageId is explicitly null, even with a single wake', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const { threadId, token } = await turnWokenBy(harness, services, ['are you still there?']);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { body: 'unrelated: a ticket just landed', replyToMessageId: null } }),
      }));
      expect((await res.json()).ok).toBe(true);

      const sent = services.threads.messages(threadId).at(-1);
      expect(sent?.replyToMessageId).toBeNull();
      expect(sent?.replyToExcerpt).toBeNull();
    });

    it('links a batched turn\'s reply to every waking human message and quotes the newest (VS-449)', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const { threadId, token, messageIds } = await turnWokenBy(harness, services, ['first question', 'second question']);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { body: 'answering both' } }),
      }));
      expect((await res.json()).ok).toBe(true);

      const sent = services.threads.messages(threadId).at(-1);
      expect(sent?.replyToMessageIds).toEqual(messageIds);
      expect(sent?.replyToMessageId).toBe(messageIds[1]);
      expect(sent?.replyToExcerpt).toBe('second question');

      // The API the chat reads exposes the link set (VS-447 consumes it before its own fallback).
      const read = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/threads/${threadId}/messages`, { headers: H }))).json();
      expect(read.at(-1)?.replyToMessageIds).toEqual(messageIds);
    });

    it('does not relink a message an earlier send in the same turn already answered', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const { threadId, token, messageIds } = await turnWokenBy(harness, services, ['first question', 'second question']);
      const send = (body: string) => app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { body } }),
      }));

      expect((await (await send('answering both')).json()).ok).toBe(true);
      expect((await (await send('one more thing')).json()).ok).toBe(true);

      const [first, second] = services.threads.messages(threadId).slice(-2);
      expect(first?.replyToMessageIds).toEqual(messageIds);
      expect(second?.replyToMessageIds).toEqual([]);
    });

    it('an explicit id links exactly that message, not the waking defaults', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const { threadId, token, messageIds } = await turnWokenBy(harness, services, ['first question', 'second question']);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { body: 'answering the first', replyToMessageId: messageIds[0] } }),
      }));
      expect((await res.json()).ok).toBe(true);

      const sent = services.threads.messages(threadId).at(-1);
      expect(sent?.replyToMessageIds).toEqual([messageIds[0]]);
      expect(sent?.replyToMessageId).toBe(messageIds[0]);
    });
  });

  describe('weave_human_send thread resolution (VS-1135)', () => {
    async function runForWake(harness: ReturnType<typeof makeHarness>, services: ReturnType<typeof createCore>, wake: { id: string }, runId: string): Promise<string> {
      harness.db.insert('runs', {
        id: runId, workspaceId: harness.workspaceId, agentId: harness.conductorId, ticketId: null,
        wakeupIdsJson: [wake.id], runtimeId: 'claude', model: null, status: 'queued',
        turnEpoch: 1, cwd: '/tmp', retryOfRunId: null, createdAt: new Date().toISOString(),
      });
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId, agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
    }
    const send = (app: ReturnType<typeof createApp>, harness: ReturnType<typeof makeHarness>, token: string, input: Record<string, unknown>) =>
      app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input }),
      }));

    it('resolves a system wake with no threadId to the primary thread and records the message', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const primary = services.threads.bindOrGet('web', 'web-primary', null, 'Victor');
      const wake = services.wake.enqueue(harness.conductorId, {
        source: 'system', reason: 'daemon upgraded', payload: { kind: 'daemon.upgraded' }, requestedBy: { kind: 'system', id: null },
      });
      const token = await runForWake(harness, services, wake, 'run_system_summary');
      const res = await send(app, harness, token, { body: 'Upgrade summary for the human.' });
      const payload = await res.json();
      expect(payload.ok).toBe(true);
      expect(payload.data).toMatchObject({ threadId: primary.id, source: 'primary', deliveryStatus: expect.any(String), messageId: expect.any(String) });
      const stored = services.threads.messages(primary.id).at(-1);
      expect(stored).toMatchObject({ id: payload.data.messageId, body: 'Upgrade summary for the human.', direction: 'outbound' });
    });

    it('uses the human-message wake thread and reports the wake source', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.bindOrGet('web', 'web-human', null, 'Victor');
      await services.threads.inbound({ kind: 'human', id: null }, thread.id, 'hello');
      const wake = services.wake.listForAgent(harness.conductorId, ['queued'])[0]!;
      const token = await runForWake(harness, services, wake, 'run_wake_thread');
      const payload = await (await send(app, harness, token, { body: 'reply here' })).json();
      expect(payload.ok).toBe(true);
      expect(payload.data).toMatchObject({ threadId: thread.id, source: 'wake' });
      expect(services.threads.messages(thread.id).at(-1)?.body).toBe('reply here');
    });

    it('ignores a wake thread owned by another agent and falls back to the primary thread', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const primary = services.threads.bindOrGet('web', 'web-primary-2', null, 'Victor');
      const other = services.threads.createOwned('other-agent', { humanLabel: 'Plan' });
      const wake = services.wake.enqueue(harness.conductorId, {
        source: 'system', reason: 'odd wake', payload: { threadId: other.id }, requestedBy: { kind: 'system', id: null },
      });
      const token = await runForWake(harness, services, wake, 'run_foreign_thread');
      const payload = await (await send(app, harness, token, { body: 'go to primary' })).json();
      expect(payload.data).toMatchObject({ threadId: primary.id, source: 'primary' });
      expect(services.threads.messages(primary.id).at(-1)?.body).toBe('go to primary');
      expect(services.threads.messages(other.id)).toEqual([]);
    });

    it('honours an explicit threadId and returns not_found for an unknown one without storing', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const explicit = services.threads.bindOrGet('web', 'web-explicit', null, 'Victor');
      const wake = services.wake.enqueue(harness.conductorId, { source: 'system', reason: 'sys', payload: {}, requestedBy: { kind: 'system', id: null } });
      const token = await runForWake(harness, services, wake, 'run_explicit_thread');
      const ok = await (await send(app, harness, token, { threadId: explicit.id, body: 'explicit target' })).json();
      expect(ok.ok).toBe(true);
      expect(ok.data).toMatchObject({ threadId: explicit.id, messageId: expect.any(String) });
      expect(services.threads.messages(explicit.id).at(-1)?.body).toBe('explicit target');
      const before = services.threads.messages(explicit.id).length;
      const bad = await (await send(app, harness, token, { threadId: 'missing-thread', body: 'nowhere' })).json();
      expect(bad).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(services.threads.messages(explicit.id)).toHaveLength(before);
    });
  });

  describe('weave_human_send attachments (VS-273)', () => {
    async function weaverToken(harness: ReturnType<typeof makeHarness>): Promise<string> {
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_attach', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
    }

    it('attaches a single file and a named zip of several files in the same reply', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.bindOrGet('web', 'web-attach1', null, 'Victor');
      const token = await weaverToken(harness);

      const knowledge = harness.ctx.paths.knowledge;
      mkdirSync(knowledge, { recursive: true });
      const contractPath = join(knowledge, 'design-contract.md');
      const briefPath = join(knowledge, 'brief-one.md');
      writeFileSync(contractPath, 'the design contract');
      writeFileSync(briefPath, 'the first brief');

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          input: {
            threadId: thread.id, body: 'here is the handoff',
            attachments: [{ path: contractPath }, { paths: [briefPath, contractPath], zipName: 'handoff' }],
          },
        }),
      }));
      const payload = await res.json();
      expect(payload.ok).toBe(true);

      const sent = services.threads.messages(thread.id).at(-1);
      expect(sent?.parts).toHaveLength(2);
      expect(sent?.parts?.[0]).toEqual(expect.objectContaining({ filename: 'design-contract.md', mediaType: 'text/markdown' }));
      expect(sent?.parts?.[1]).toEqual(expect.objectContaining({ filename: 'handoff.zip', mediaType: 'application/zip' }));
    });

    it('refuses a path outside the allowlist, naming it, and sends no message at all', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.bindOrGet('web', 'web-attach2', null, 'Victor');
      const token = await weaverToken(harness);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_human_send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { threadId: thread.id, body: 'oops', attachments: [{ path: harness.ctx.paths.secretsFile }] } }),
      }));
      const payload = await res.json();
      expect(payload.ok).toBe(false);
      expect(payload.error.message).toContain(harness.ctx.paths.secretsFile);
      expect(services.threads.messages(thread.id)).toHaveLength(0);
    });
  });

  describe('weave_thread_message_get', () => {
    it('returns the full body of a message the wake already carried whole (VS-242)', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.bindOrGet('web', 'web-vs242', null, 'Victor');
      const body = 'z'.repeat(9000);
      const msg = await services.threads.inbound({ kind: 'human', id: null }, thread.id, body);
      const wakes = services.wake.listForAgent(harness.conductorId, ['queued']).filter((w) => (w.payload as { messageId?: string }).messageId === msg.id);
      expect((wakes[0]?.payload as { body?: string; truncated?: boolean }).body).toBe(body);
      expect(wakes[0]?.payload).not.toHaveProperty('truncated');

      const token = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_msg', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_thread_message_get`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { threadId: thread.id, messageId: msg.id } }),
      }));
      const payload = await res.json();
      expect(payload.ok).toBe(true);
      expect(payload.data.body).toBe(body);
      expect(payload.data.body).toHaveLength(9000);
    });

    it('is not_found for a messageId belonging to another thread', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const other = services.threads.bindOrGet('web', 'web-vs242-other', null);
      const elsewhere = await services.threads.inbound({ kind: 'human', id: null }, other.id, 'over here');
      const t = services.threads.bindOrGet('web', 'web-vs242-here', null);

      const token = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_msg2', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_thread_message_get`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { threadId: t.id, messageId: elsewhere.id } }),
      }));
      const payload = await res.json();
      expect(payload.ok).toBe(false);
      expect(payload.error.code).toBe('not_found');
    });

    it('is refused for a worker run token (conductor-scoped)', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.bindOrGet('web', 'web-vs242-worker', null);
      const msg = await services.threads.inbound({ kind: 'human', id: null }, thread.id, 'a message');
      const workerId = harness.addWorker(null);

      const token = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_msg3', agentId: workerId, agentKind: 'worker', projectId: harness.projectId, ticketId: null, roleId: harness.roleId,
      });
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_thread_message_get`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { threadId: thread.id, messageId: msg.id } }),
      }));
      expect(res.status).toBe(403);
    });
  });

  it('changes a role max workers through the conductor tool, as a new revision', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    harness.ctx.config.defaults.hireApproval = 'none';
    const { role } = await services.roles.hire({ kind: 'human', id: null }, {
      id: 'api-backend', name: 'Backend Engineer', project: harness.projectSlug,
      charterSummary: 'Owns the api service.', scope: 'Backend work in the api repo.',
      responsibilities: [], capabilities: [], exclusions: [], rules: [],
      runtime: 'claude', model: null, sessionPolicy: 'per_ticket', maxWorkers: 2,
      permission: { mode: 'auto', allowed: [], denied: [] }, secrets: [], createdBy: 'human',
    } as never);
    expect(role.maxWorkers).toBe(2);

    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_c', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
    });
    const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_role_set_max_workers`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { id: role.id, maxWorkers: 6, reason: 'the queue is backing up' } }),
    }));
    const payload = await res.json();
    expect(payload.ok).toBe(true);
    expect(payload.data.role.maxWorkers).toBe(6);
    // the project allows 4, so raising the role past it buys nothing
    expect(payload.data.concurrency).toMatchObject({ roleMax: 6, projectMax: 4, effective: 4 });
    expect(services.roles.revisions(role.id).at(-1)).toMatchObject({ reason: 'the queue is backing up', changedKeys: ['maxWorkers'] });

    const detail = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/roles/${role.id}`, { headers: H }))).json();
    expect(detail.concurrency).toMatchObject({ roleMax: 6, projectMax: 4, effective: 4, live: 0, free: 4 });
  });

  it('refuses a runtime, a model or an effort in a PATCH /roles/:id, and still rejects an unknown key', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const services = deps.workspaces.get(harness.workspaceId)!.services;
    harness.ctx.config.defaults.hireApproval = 'none';
    const { role } = await services.roles.hire({ kind: 'human', id: null }, {
      id: 'api-backend', name: 'Backend Engineer', project: harness.projectSlug,
      charterSummary: 'Owns the api service.', scope: 'Backend work in the api repo.',
      responsibilities: [], capabilities: [], exclusions: [], rules: [],
      sessionPolicy: 'per_ticket', maxWorkers: 2,
      permission: { mode: 'auto', allowed: [], denied: [] }, secrets: [], createdBy: 'human',
    } as never);

    const patch = (body: unknown): Promise<Response> =>
      app.fetch(new Request(`${base}/roles/${role.id}`, { method: 'PATCH', headers: H, body: JSON.stringify(body) }));

    // A role carries none of the three since VS-77: each is refused rather than quietly dropped, so a
    // caller cannot believe it chose a model for one role.
    for (const key of ['runtime', 'model', 'effort']) {
      const res = await patch({ patch: { [key]: 'codex' }, reason: 'changed from the web app' });
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('validation');
    }

    // what the web app used to send: the column name, not the spec field. Stripped silently before.
    const bad = await patch({ patch: { runtimeId: 'claude' }, reason: 'changed from the web app' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe('validation');

    // A key the role does carry still works, so strictness has not frozen the whole patch.
    const ok = await patch({ patch: { maxWorkers: 5 }, reason: 'more parallelism' });
    expect(ok.status).toBe(200);
    expect(services.roles.get(role.id).maxWorkers).toBe(5);
    // Nothing on the response looks like a model knob any more.
    for (const key of ['runtimeId', 'model', 'effort']) expect(await ok.clone().json()).not.toHaveProperty(key);
  });

  // VS-77: `GET`/`PUT /models` is the whole of model selection over HTTP.
  it('reads both model settings and replaces them whole over PUT /models', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const before = await (await app.fetch(new Request(`${base}/models`, { headers: H }))).json();
    expect(before).toEqual({
      weaver: { runtime: 'claude', model: null },
      workers: { runtime: 'claude', model: null },
      workerOptions: [],
      source: { weaver: 'default', workers: 'default', workerOptions: 'default' },
    });

    const next = {
      weaver: { runtime: 'claude', model: 'claude-fable-5-1' },
      workers: { runtime: 'codex', model: 'gpt-5', effort: 'high' },
    };
    const put = await app.fetch(new Request(`${base}/models`, { method: 'PUT', headers: H, body: JSON.stringify(next) }));
    expect(put.status).toBe(200);
    const expected = { ...next, workerOptions: [], source: { weaver: 'workspace', workers: 'workspace', workerOptions: 'default' } };
    expect(await put.json()).toEqual(expected);
    expect(await (await app.fetch(new Request(`${base}/models`, { headers: H }))).json()).toEqual(expected);
  });

  it('accepts a legacy conductor-keyed body and responds with weaver (VS-263)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const put = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ conductor: { runtime: 'claude', model: 'claude-fable-5-1' }, workers: { runtime: 'codex', model: 'gpt-5' } }),
    }));
    expect(put.status).toBe(200);
    const body = await put.json();
    expect(body).toMatchObject({ weaver: { runtime: 'claude', model: 'claude-fable-5-1' } });
    expect(body).not.toHaveProperty('conductor');

    const both = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ conductor: { runtime: 'claude' }, weaver: { runtime: 'codex' }, workers: { runtime: 'codex' } }),
    }));
    expect(both.status).toBe(400);
  });

  it('keeps workerOptions when PUT omits them and replaces when they are sent (VS-162)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const cheap = { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' };
    const withOpt = {
      weaver: { runtime: 'claude', model: null },
      workers: { runtime: 'claude', model: null },
      workerOptions: [cheap],
    };
    expect((await app.fetch(new Request(`${base}/models`, { method: 'PUT', headers: H, body: JSON.stringify(withOpt) }))).status).toBe(200);
    const omitted = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ weaver: { runtime: 'claude', model: 'claude-fable-5-1' }, workers: { runtime: 'claude', model: null } }),
    }));
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ workerOptions: [cheap] });
    const cleared = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ weaver: { runtime: 'claude', model: null }, workers: { runtime: 'claude', model: null }, workerOptions: [] }),
    }));
    expect(await cleared.json()).toMatchObject({ workerOptions: [] });
  });

  it('refuses a duplicate worker option id (VS-162)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const dup = { id: 'cheap', description: 'a', runtime: 'claude', model: null };
    const res = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({
        weaver: { runtime: 'claude', model: null },
        workers: { runtime: 'claude', model: null },
        workerOptions: [dup, { ...dup, description: 'b' }],
      }),
    }));
    expect(res.status).toBe(400);
  });

  it('refuses a model setting with no runtime rather than storing it', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const res = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ weaver: { runtime: '', model: null }, workers: { runtime: 'claude', model: null } }),
    }));
    expect(res.status).toBe(400);
    expect(await (await app.fetch(new Request(`${base}/models`, { headers: H }))).json())
      .toMatchObject({ weaver: { runtime: 'claude' } });
  });

  it('changes only the control a PUT names and reports each source (VS-356)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    const put = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H,
      body: JSON.stringify({ weaver: { runtime: 'claude', model: 'weaver-model' } }),
    }));
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      weaver: { runtime: 'claude', model: 'weaver-model' },
      source: { weaver: 'workspace', workers: 'default', workerOptions: 'default' },
    });

    // A daemon overlay filled later governs the control nobody overrode.
    harness.ctx.daemon.models = { workers: { runtime: 'codex', model: 'daemon-workers' } };
    const afterOverlay = await (await app.fetch(new Request(`${base}/models`, { headers: H }))).json();
    expect(afterOverlay.workers).toEqual({ runtime: 'codex', model: 'daemon-workers' });
    expect(afterOverlay.source.workers).toBe('daemon');

    // `null` clears the override so it inherits again.
    const cleared = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H, body: JSON.stringify({ weaver: null }),
    }));
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ source: { weaver: 'default' } });
  });

  it('keeps a stored control when a PUT omits it (VS-356)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H, body: JSON.stringify({ workers: { runtime: 'codex', model: 'gpt-5' } }),
    }));
    const after = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H, body: JSON.stringify({ weaver: { runtime: 'claude', model: 'weaver' } }),
    }));
    expect(await after.json()).toMatchObject({
      workers: { runtime: 'codex', model: 'gpt-5' },
      source: { weaver: 'workspace', workers: 'workspace' },
    });
  });

  it('clears the worker-options catalog with null to inherit the daemon catalog (VS-356)', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;
    const cheap = { id: 'cheap', description: 'Scouts.', runtime: 'opencode', model: 'glm-4.6' };
    const daemonOpt = { id: 'daemon', description: 'Daemon.', runtime: 'claude', model: 'opus' };
    harness.ctx.daemon.models = { workerOptions: [daemonOpt] };

    expect((await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H, body: JSON.stringify({ workerOptions: [cheap] }),
    }))).status).toBe(200);
    const cleared = await app.fetch(new Request(`${base}/models`, {
      method: 'PUT', headers: H, body: JSON.stringify({ workerOptions: null }),
    }));
    expect(cleared.status).toBe(200);
    const body = await cleared.json();
    expect(body.workerOptions).toEqual([daemonOpt]);
    expect(body.source.workerOptions).toBe('daemon');
  });

  it('routes no way to set a runtime or a model anywhere else', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    // The conductor's runtime and model moved to /models; PATCH /conductor is gone.
    const patched = await app.fetch(new Request(`${base}/conductor`, { method: 'PATCH', headers: H, body: JSON.stringify({ runtime: 'codex' }) }));
    expect(patched.status).toBe(404);

    // A project no longer takes one either.
    const added = await app.fetch(new Request(`${base}/projects`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ url: 'git@github.com:acme/web.git', id: 'web', runtime: 'codex' }),
    }));
    expect(added.status).toBe(400);
  });

  it('exports the workspace as a portable package over POST /export', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const base = `http://127.0.0.1/api/w/${harness.workspaceId}`;

    await app.fetch(new Request(`${base}/tickets`, {
      method: 'POST', headers: H, body: JSON.stringify({ projectId: harness.projectId, kind: 'task', title: 'Write the README' }),
    }));
    const res = await app.fetch(new Request(`${base}/export`, { method: 'POST', headers: H, body: '{}' }));
    expect(res.status).toBe(201);
    const result = await res.json();
    expect(result.tickets).toBe(1);
    expect(existsSync(join(result.path, 'workspace.yaml'))).toBe(true);
    expect(readdirSync(join(result.path, 'tickets'))).toEqual(['TST-1.md']);
    expect(existsSync(join(result.path, 'db.sqlite'))).toBe(false);
  });

  describe('ticket artifacts (VS-269)', () => {
    const SAMPLE_HTML = '<!doctype html><html><head><title>Test</title></head><body><h1>Hi</h1></body></html>';

    function bootWithWorkerTicket() {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Publish an artifact' });
      const agentId = harness.addWorker(ticket.id);
      return { deps, harness, app, services, ticket, agentId };
    }

    async function workerToken(harness: ReturnType<typeof makeHarness>, agentId: string, ticketId: string): Promise<string> {
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_artifact', agentId, agentKind: 'worker', projectId: harness.projectId, ticketId, roleId: harness.roleId,
      });
    }

    async function callTool(app: ReturnType<typeof createApp>, ws: string, token: string, tool: string, input: Record<string, unknown>) {
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools/${tool}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input }),
      }));
      return res.json();
    }

    it('publishes an artifact and it shows up as a work product with a stable URL', async () => {
      const { harness, app, services, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);

      const first = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: SAMPLE_HTML, title: 'Overview', kind: 'diagram' });
      expect(first.ok).toBe(true);
      expect(first.data.revision).toBe(1);
      expect(first.data.url).toBe(`/api/w/${harness.workspaceId}/tickets/${ticket.id}/artifacts/overview/raw`);

      const products = services.tickets.workProducts(ticket.id);
      expect(products).toHaveLength(1);
      expect(products[0]).toMatchObject({ type: 'artifact', externalId: 'overview', url: first.data.url, title: 'Overview' });

      // Republishing under the same key updates the one row rather than adding another.
      const second = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: SAMPLE_HTML, title: 'Overview v2' });
      expect(second.ok).toBe(true);
      expect(second.data.revision).toBe(2);
      expect(services.tickets.workProducts(ticket.id)).toHaveLength(1);
      expect(services.tickets.workProducts(ticket.id)[0]).toMatchObject({ title: 'Overview v2' });

      // Both revisions remain independently readable.
      expect(services.tickets.getDocument(ticket.id, 'artifact:overview', 1)?.body).toBe(SAMPLE_HTML);
      expect(services.tickets.getDocument(ticket.id, 'artifact:overview', 2)?.body).toBe(SAMPLE_HTML);
    });

    it('rejects recording an artifact through the general work-product tool (VS-331)', async () => {
      const { harness, app, services, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);

      const rejected = await callTool(app, harness.workspaceId, token, 'weave_ticket_work_product', {
        id: ticket.identifier, type: 'artifact', url: 'file:///tmp/artifacts/',
      });
      expect(rejected.ok).toBe(false);
      expect(rejected.error.message).toMatch(/weave_ticket_artifact_put/);
      expect(services.tickets.workProducts(ticket.id)).toHaveLength(0);
    });

    it('rejects an empty body, a non-HTML body, and an oversized body', async () => {
      const { harness, app, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);

      const empty = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'a', html: '   ' });
      expect(empty.ok).toBe(false);
      expect(empty.error.message).toMatch(/empty/);

      const notHtml = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'b', html: 'just some text' });
      expect(notHtml.ok).toBe(false);
      expect(notHtml.error.message).toMatch(/does not look like an HTML document/);

      const oversized = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'c', html: `<html>${'x'.repeat(2_000_001)}</html>` });
      expect(oversized.ok).toBe(false);
      expect(oversized.error.message).toMatch(/over the 2,000,000-character cap|over the 2000000-character cap/);

      const accepted = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'd', html: SAMPLE_HTML });
      expect(accepted.ok).toBe(true);
    });

    it('never lets an agent read an artifact body back through the ordinary document tool', async () => {
      const { harness, app, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);
      await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'secret-ish', html: SAMPLE_HTML });
      await callTool(app, harness.workspaceId, token, 'weave_ticket_document_put', { id: ticket.identifier, key: 'report', body: 'plain notes' });

      const readAttempt = await callTool(app, harness.workspaceId, token, 'weave_ticket_document_get', { id: ticket.identifier, key: 'artifact:secret-ish' });
      expect(readAttempt.ok).toBe(false);
      expect(readAttempt.error.message).toMatch(/not readable by agents/);
      expect(readAttempt.error.message).not.toContain('<html');

      // The author of the artifact gets refused identically to anyone else, in the same run.
      const authorReadAttempt = await callTool(app, harness.workspaceId, token, 'weave_ticket_document_get', { id: ticket.identifier, key: 'artifact:secret-ish' });
      expect(authorReadAttempt.ok).toBe(false);

      // A wrong-key guess must not leak the artifact's key as a hint, but a plain document's key is fine.
      const guess = await callTool(app, harness.workspaceId, token, 'weave_ticket_document_get', { id: ticket.identifier, key: 'nonexistent' });
      expect(guess.ok).toBe(false);
      expect(guess.error.details.availableKeys).toContain('report');
      expect(guess.error.details.availableKeys).not.toContain('artifact:secret-ish');

      // Writing an artifact-shaped key through the general document tool is refused too.
      const directWrite = await callTool(app, harness.workspaceId, token, 'weave_ticket_document_put', { id: ticket.identifier, key: 'artifact:sneaky', body: SAMPLE_HTML });
      expect(directWrite.ok).toBe(false);
      expect(directWrite.error.message).toMatch(/weave_ticket_artifact_put/);
    });

    it('serves the raw artifact over HTTP with the mandated sandbox CSP, verbatim bytes, for a human session only', async () => {
      const { harness, app, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);
      const published = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'view', html: SAMPLE_HTML });
      expect(published.ok).toBe(true);

      const res = await app.fetch(new Request(`http://127.0.0.1${published.data.url}`, { headers: H }));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(SAMPLE_HTML);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe(
        "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; font-src data:; connect-src 'none'",
      );

      // A run token (an agent) cannot reach this route at all.
      const rejected = await app.fetch(new Request(`http://127.0.0.1${published.data.url}`, { headers: { authorization: `Bearer ${token}` } }));
      expect(rejected.status).toBe(403);
    });

    it('serves a superseded revision independently of the current one', async () => {
      const { harness, app, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);
      const HTML_V2 = '<!doctype html><html><body><h1>v2</h1></body></html>';
      const first = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'view', html: SAMPLE_HTML });
      await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'view', html: HTML_V2 });

      const current = await app.fetch(new Request(`http://127.0.0.1${first.data.url}`, { headers: H }));
      expect(await current.text()).toBe(HTML_V2);

      const earlier = await app.fetch(new Request(`http://127.0.0.1${first.data.url}?revision=1`, { headers: H }));
      expect(await earlier.text()).toBe(SAMPLE_HTML);
    });

    it('serves the AC Artifact Kit CSS verbatim at a stable asset path', async () => {
      const { harness, app } = bootWithWorkerTicket();
      const { ARTIFACT_KIT_CSS } = await import('@weave-ai/core');
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/artifacts/kit.css`, { headers: H }));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect(await res.text()).toBe(ARTIFACT_KIT_CSS);
    });

    // VS-270: the document explorer's Artifacts entry must land on the exact same route and CSP as
    // the ticket page's own viewer — this fetches the `url` the *new* project-wide listing itself
    // returns, not one the test constructs, so it proves the explorer's own read path is unrelaxed
    // rather than assuming so because the URL string looks right (design.md's stated reason).
    it('lists a published artifact across the project, and its listed URL still serves the mandated sandbox CSP', async () => {
      const { harness, app, ticket, agentId } = bootWithWorkerTicket();
      const token = await workerToken(harness, agentId, ticket.id);
      const published = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: SAMPLE_HTML, title: 'Overview', kind: 'diagram' });
      expect(published.ok).toBe(true);

      const listed = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/knowledge/artifacts?project=${harness.projectId}`, { headers: H }))).json();
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ ticketId: ticket.id, ticketIdentifier: ticket.identifier, key: 'overview', title: 'Overview', url: published.data.url });

      const res = await app.fetch(new Request(`http://127.0.0.1${listed[0].url}`, { headers: H }));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(SAMPLE_HTML);
      expect(res.headers.get('content-security-policy')).toBe(
        "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; font-src data:; connect-src 'none'",
      );
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');

      // A different project sees none of it; the unfiltered call sees it regardless.
      const otherProjectId = 'other-proj';
      const now = new Date().toISOString();
      harness.db.insert('projects', {
        id: otherProjectId, workspaceId: harness.workspaceId, slug: 'other', name: 'Other', gitUrl: '', defaultBranch: 'main',
        clonePath: '/tmp/other', maxWorkers: 4, worktreeProvider: 'git', openspecEnabled: 1, policiesJson: {},
        status: 'ready', createdAt: now, updatedAt: now,
      });
      const forOther = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/knowledge/artifacts?project=${otherProjectId}`, { headers: H }))).json();
      expect(forOther).toEqual([]);
      const unfiltered = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/knowledge/artifacts`, { headers: H }))).json();
      expect(unfiltered).toHaveLength(1);
    });

    describe('opted-in repo mirror (VS-360)', () => {
      function setKnowledgeRepoEnabled(harness: ReturnType<typeof makeHarness>, enabled: boolean): void {
        harness.db.update('projects', harness.projectId, { knowledgeRepoEnabled: enabled });
      }

      it('mirrors a published artifact into the worker\'s worktree for an opted-in project', async () => {
        const { harness, app, services, ticket, agentId } = bootWithWorkerTicket();
        setKnowledgeRepoEnabled(harness, true);
        const token = await workerToken(harness, agentId, ticket.id);
        const worktreePath = services.workers.get(agentId).worktreePath!;

        const published = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', {
          id: ticket.identifier, key: 'overview', html: SAMPLE_HTML, title: 'Overview', kind: 'diagram',
        });
        expect(published.ok).toBe(true);

        const htmlPath = join(worktreePath, '.weave', 'artifacts', ticket.identifier, 'overview.html');
        const metaPath = join(worktreePath, '.weave', 'artifacts', ticket.identifier, 'overview.meta.json');
        expect(readFileSync(htmlPath, 'utf8')).toBe(SAMPLE_HTML);
        expect(JSON.parse(readFileSync(metaPath, 'utf8'))).toEqual({ title: 'Overview', kind: 'diagram' });

        // Republishing under the same key replaces the mirrored file's content, not merges into it.
        const HTML_V2 = '<!doctype html><html><body><h1>v2</h1></body></html>';
        await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: HTML_V2 });
        expect(readFileSync(htmlPath, 'utf8')).toBe(HTML_V2);
        expect(JSON.parse(readFileSync(metaPath, 'utf8'))).toEqual({ title: null, kind: null });
      });

      it('writes nothing extra for an opted-out project', async () => {
        const { harness, app, services, ticket, agentId } = bootWithWorkerTicket();
        const token = await workerToken(harness, agentId, ticket.id);
        const worktreePath = services.workers.get(agentId).worktreePath!;

        const published = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: SAMPLE_HTML });
        expect(published.ok).toBe(true);
        expect(existsSync(join(worktreePath, '.weave', 'artifacts'))).toBe(false);
      });

      it('writes nothing extra for a worker with no worktree', async () => {
        const { deps, harness } = boot();
        const app = createApp(deps);
        const servicesX = deps.workspaces.get(harness.workspaceId)!.services;
        const ticket = servicesX.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'No worktree' });
        setKnowledgeRepoEnabled(harness, true);
        const agentId = harness.addWorker(ticket.id, { worktreePath: null, branch: null });
        const token = await workerToken(harness, agentId, ticket.id);

        const published = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'overview', html: SAMPLE_HTML });
        expect(published.ok).toBe(true); // no crash resolving a mirror target with no worktree to mirror into
      });

      it('refuses to publish secret-shaped HTML for an opted-in project, recording nothing', async () => {
        const { harness, app, services, ticket, agentId } = bootWithWorkerTicket();
        setKnowledgeRepoEnabled(harness, true);
        const token = await workerToken(harness, agentId, ticket.id);
        const worktreePath = services.workers.get(agentId).worktreePath!;
        const secretHtml = `<html><body>token ghp-${'a'.repeat(36)}</body></html>`;

        const rejected = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'leaky', html: secretHtml });
        expect(rejected.ok).toBe(false);
        expect(services.tickets.workProducts(ticket.id)).toHaveLength(0);
        expect(existsSync(join(worktreePath, '.weave', 'artifacts', ticket.identifier))).toBe(false);
      });

      it('accepts the same secret-shaped HTML unchanged for an opted-out project', async () => {
        const { harness, app, ticket, agentId } = bootWithWorkerTicket();
        const token = await workerToken(harness, agentId, ticket.id);
        const secretHtml = `<html><body>token ghp-${'a'.repeat(36)}</body></html>`;

        const accepted = await callTool(app, harness.workspaceId, token, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'leaky', html: secretHtml });
        expect(accepted.ok).toBe(true);
      });

      it('renders a merge-sync-reconciled artifact through the existing sandboxed raw route unchanged (VS-360 task 2.5)', async () => {
        const { deps, harness } = boot();
        const app = createApp(deps);
        const services = deps.workspaces.get(harness.workspaceId)!.services;
        const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Reconciled artifact' });

        const cloneDir = mkdtempSync(join(tmpdir(), 'ac-artifact-route-sync-'));
        await git(['init', '-b', 'main'], cloneDir);
        await git(['config', 'user.email', 't@e.com'], cloneDir);
        await git(['config', 'user.name', 'T'], cloneDir);
        writeFileSync(join(cloneDir, 'README.md'), '# api\n');
        await git(['add', '-A'], cloneDir);
        await git(['commit', '-m', 'init'], cloneDir);
        const beforeSha = (await git(['rev-parse', 'HEAD'], cloneDir)).stdout.trim();
        mkdirSync(join(cloneDir, '.weave', 'artifacts', ticket.identifier), { recursive: true });
        writeFileSync(join(cloneDir, '.weave', 'artifacts', ticket.identifier, 'overview.html'), SAMPLE_HTML);
        await git(['add', '-A'], cloneDir);
        await git(['commit', '-m', 'human adds an artifact directly'], cloneDir);
        const afterSha = (await git(['rev-parse', 'HEAD'], cloneDir)).stdout.trim();

        harness.db.update('projects', harness.projectId, { clonePath: cloneDir, knowledgeRepoEnabled: true });
        const project = services.projects.get(harness.projectId);
        await reconcileProjectArtifactsFromRepo(harness.ctx, () => services, project, beforeSha, afterSha);

        const url = `/api/w/${harness.workspaceId}/tickets/${ticket.id}/artifacts/overview/raw`;
        const res = await app.fetch(new Request(`http://127.0.0.1${url}`, { headers: H }));
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(SAMPLE_HTML);
        expect(res.headers.get('content-security-policy')).toBe(
          "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; font-src data:; connect-src 'none'",
        );
        rmSync(cloneDir, { recursive: true, force: true });
      });

      it('never mirrors a weaver\'s workspace-scoped artifact into any project\'s worktree, opted in or not', async () => {
        const { harness, app, services, agentId } = bootWithWorkerTicket();
        setKnowledgeRepoEnabled(harness, true);
        const worktreePath = services.workers.get(agentId).worktreePath!;
        const weaverToken = await signRunToken(runTokenSecret(harness.ctx.db), {
          workspaceId: harness.workspaceId, runId: 'run_weaver', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
        });

        const published = await callTool(app, harness.workspaceId, weaverToken, 'weave_artifact_put', { key: 'portfolio', html: SAMPLE_HTML });
        expect(published.ok).toBe(true);
        expect(existsSync(join(worktreePath, '.weave', 'artifacts'))).toBe(false);
      });
    });
  });

  describe('weaver artifacts (VS-297)', () => {
    const SAMPLE_HTML = '<!doctype html><html><head><title>Test</title></head><body><h1>Hi</h1></body></html>';

    async function callTool(app: ReturnType<typeof createApp>, ws: string, token: string, tool: string, input: Record<string, unknown>) {
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools/${tool}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input }),
      }));
      return res.json();
    }

    async function weaverToken(harness: ReturnType<typeof makeHarness>): Promise<string> {
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_weaver_artifact', agentId: harness.conductorId, agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
      });
    }

    async function workerToken(harness: ReturnType<typeof makeHarness>, agentId: string): Promise<string> {
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_worker_artifact', agentId, agentKind: 'worker', projectId: harness.projectId, ticketId: null, roleId: harness.roleId,
      });
    }

    it('a weaver publishes an artifact with no ticket, gets back an in-app URL, and it is listable', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const token = await weaverToken(harness);

      const first = await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'overview', html: SAMPLE_HTML, title: 'Overview', kind: 'diagram' });
      expect(first.ok).toBe(true);
      expect(first.data.revision).toBe(1);
      expect(first.data.url).toBe(`/w/${harness.workspaceId}/artifacts/overview`);
      // VS-456: the in-app URL a weaver shares is a root path, never the retired `/v2` one.
      expect(first.data.url.startsWith('/w/')).toBe(true);
      expect(first.data.url).not.toContain('/v2');

      const listed = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/artifacts`, { headers: H }))).json();
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ key: 'overview', title: 'Overview', kind: 'diagram', revision: 1 });
      expect(listed[0].body).toBeUndefined();

      // Republishing under the same key updates in place rather than adding a second entry.
      const second = await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'overview', html: SAMPLE_HTML, title: 'Overview v2' });
      expect(second.ok).toBe(true);
      expect(second.data.revision).toBe(2);
      expect(await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/artifacts`, { headers: H }))).json()).toHaveLength(1);
    });

    it('is unreachable by a worker: a worker session gets forbidden, never a ticket-shaped workaround', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const agentId = harness.addWorker(null);
      const token = await workerToken(harness, agentId);

      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_artifact_put`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { key: 'sneaky', html: SAMPLE_HTML } }),
      }));
      expect(res.status).toBe(403);
      const rejected = await res.json();
      expect(rejected.error.message).toMatch(/not available to a worker/);
    });

    it('rejects an empty, non-HTML, or oversized body, exactly like the ticket-scoped tool', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const token = await weaverToken(harness);

      const empty = await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'a', html: '   ' });
      expect(empty.ok).toBe(false);
      expect(empty.error.message).toMatch(/empty/);

      const notHtml = await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'b', html: 'just some text' });
      expect(notHtml.ok).toBe(false);
      expect(notHtml.error.message).toMatch(/does not look like an HTML document/);
    });

    it('serves the raw artifact over HTTP with the mandated sandbox CSP, verbatim bytes, for a human session only', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const token = await weaverToken(harness);
      const published = await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'view', html: SAMPLE_HTML });
      expect(published.ok).toBe(true);

      const rawUrl = `/api/w/${harness.workspaceId}/artifacts/view/raw`;
      const res = await app.fetch(new Request(`http://127.0.0.1${rawUrl}`, { headers: H }));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(SAMPLE_HTML);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe(
        "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; font-src data:; connect-src 'none'",
      );

      // A run token (an agent) cannot reach this route at all.
      const rejected = await app.fetch(new Request(`http://127.0.0.1${rawUrl}`, { headers: { authorization: `Bearer ${token}` } }));
      expect(rejected.status).toBe(403);
    });

    it('serves a superseded revision independently of the current one', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const token = await weaverToken(harness);
      const HTML_V2 = '<!doctype html><html><body><h1>v2</h1></body></html>';
      await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'view', html: SAMPLE_HTML });
      await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'view', html: HTML_V2 });

      const rawUrl = `/api/w/${harness.workspaceId}/artifacts/view/raw`;
      const current = await app.fetch(new Request(`http://127.0.0.1${rawUrl}`, { headers: H }));
      expect(await current.text()).toBe(HTML_V2);

      const earlier = await app.fetch(new Request(`http://127.0.0.1${rawUrl}?revision=1`, { headers: H }));
      expect(await earlier.text()).toBe(SAMPLE_HTML);

      const revisions = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/artifacts/view/revisions`, { headers: H }))).json();
      expect(revisions.map((r: { revision: number }) => r.revision)).toEqual([1, 2]);
    });

    it('the same key on a ticket artifact and a weaver artifact do not collide', async () => {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const ticket = services.tickets.create({ kind: 'human', id: null }, { projectId: harness.projectId, kind: 'task', title: 'Unrelated' });
      const agentId = harness.addWorker(ticket.id);
      const ticketToken = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_collide', agentId, agentKind: 'worker', projectId: harness.projectId, ticketId: ticket.id, roleId: harness.roleId,
      });
      await callTool(app, harness.workspaceId, ticketToken, 'weave_ticket_artifact_put', { id: ticket.identifier, key: 'report', html: '<html><body>ticket</body></html>' });

      const token = await weaverToken(harness);
      await callTool(app, harness.workspaceId, token, 'weave_artifact_put', { key: 'report', html: '<html><body>workspace</body></html>' });

      const ticketRaw = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/tickets/${ticket.id}/artifacts/report/raw`, { headers: H }))).text();
      const wsRaw = await (await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/artifacts/report/raw`, { headers: H }))).text();
      expect(ticketRaw).toBe('<html><body>ticket</body></html>');
      expect(wsRaw).toBe('<html><body>workspace</body></html>');
    });
  });

  describe('plan artifacts (VS-622)', () => {
    const SAMPLE_HTML = '<!doctype html><html><head><title>Plan</title></head><body><h1>Graph</h1></body></html>';

    function bootWithPlanner() {
      const { deps, harness } = boot();
      const app = createApp(deps);
      const services = deps.workspaces.get(harness.workspaceId)!.services;
      const thread = services.threads.createOwned('ag_planner');
      const plan = services.planning.create({ kind: 'human', id: 'victor' }, harness.projectId, { threadId: thread.id, title: 'Dark mode rollout' });
      return { deps, harness, app, services, plan, thread };
    }

    async function plannerToken(harness: ReturnType<typeof makeHarness>, planId: string): Promise<string> {
      return signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_plan', agentId: 'ag_planner', agentKind: 'planner', projectId: null, ticketId: null, planId, roleId: null,
      });
    }

    async function callTool(app: ReturnType<typeof createApp>, ws: string, token: string, tool: string, input: Record<string, unknown>) {
      const res = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools/${tool}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input }),
      }));
      return res.json();
    }

    const planCards = (services: CoreServices, threadId: string): Array<{ ref: { kind: string; revision: number } }> =>
      services.threads.messages(threadId).flatMap((m) => (Array.isArray(m.parts) ? m.parts : []))
        .filter((p): p is { ref: { kind: string; revision: number } } =>
          typeof p === 'object' && p !== null && (p as { ref?: { kind?: string } }).ref?.kind === 'plan-artifact');

    it('lets the planner publish a plan artifact, posts one card, and republishing updates it in place', async () => {
      const { harness, app, services, plan, thread } = bootWithPlanner();
      const token = await plannerToken(harness, plan.id);

      const first = await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'ticket-graph', html: SAMPLE_HTML, title: 'Ticket graph', kind: 'diagram' });
      expect(first.ok).toBe(true);
      expect(first.data.revision).toBe(1);
      expect(first.data.url).toBe(`/w/${harness.workspaceId}/plans/${plan.id}/artifacts/ticket-graph`);
      expect(services.planArtifacts.list(plan.id)).toHaveLength(1);
      expect(services.threads.messages(thread.id)).toHaveLength(1);
      expect(planCards(services, thread.id)).toHaveLength(1);

      const second = await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'ticket-graph', html: SAMPLE_HTML, title: 'Ticket graph v2', kind: 'diagram' });
      expect(second.ok).toBe(true);
      expect(second.data.revision).toBe(2);
      // One artifact, one card: the republish updated the existing card rather than adding a second.
      expect(services.planArtifacts.list(plan.id)).toHaveLength(1);
      expect(services.threads.messages(thread.id)).toHaveLength(1);
      expect(planCards(services, thread.id)).toHaveLength(1);
      expect((planCards(services, thread.id)[0] as { ref: { revision: number } }).ref.revision).toBe(2);

      // The plan artifact is never a repository or ticket write.
      expect(harness.db.all('SELECT id FROM tickets')).toHaveLength(0);
    });

    it('serves a plan artifact verbatim with the sandbox CSP, to a human session only', async () => {
      const { harness, app, services, plan, thread } = bootWithPlanner();
      const token = await plannerToken(harness, plan.id);
      const published = await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'view', html: SAMPLE_HTML });
      expect(published.ok).toBe(true);

      const rawUrl = `http://127.0.0.1/api/w/${harness.workspaceId}/plans/${plan.id}/artifacts/view/raw`;
      const res = await app.fetch(new Request(rawUrl, { headers: H }));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(SAMPLE_HTML);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toContain('sandbox');

      // A run token (an agent) cannot reach the raw route at all.
      const rejected = await app.fetch(new Request(rawUrl, { headers: { authorization: `Bearer ${token}` } }));
      expect(rejected.status).toBe(403);

      // A key that belongs to another plan is not found.
      const otherThread = services.threads.createOwned('ag_planner2');
      const otherPlan = services.planning.create({ kind: 'human', id: 'victor' }, harness.projectId, { threadId: otherThread.id });
      const crossPlan = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/plans/${otherPlan.id}/artifacts/view/raw`, { headers: H }));
      expect(crossPlan.status).toBe(404);

      // An explicit earlier revision still serves, and an oversized body is refused with a clear error.
      await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'view', html: '<!doctype html><html><body>v2</body></html>' });
      const earlier = await app.fetch(new Request(`${rawUrl}?revision=1`, { headers: H }));
      expect(await earlier.text()).toBe(SAMPLE_HTML);
      const oversized = await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'big', html: `<html>${'x'.repeat(2_000_001)}</html>` });
      expect(oversized.ok).toBe(false);
      expect(oversized.error.message).toMatch(/cap/);
      expect(thread.id).toBeTruthy();

      // Submitting the plan does not invalidate the viewer URL: its address needs only the plan id.
      services.planning.submit({ kind: 'human', id: 'victor' }, plan.id);
      const afterSubmit = await app.fetch(new Request(rawUrl, { headers: H }));
      expect(afterSubmit.status).toBe(200);
      expect(await afterSubmit.text()).toBe('<!doctype html><html><body>v2</body></html>');
    });

    it('publishes always to the caller\'s own plan, and refuses a worker every path to publish', async () => {
      const { harness, app, services, plan } = bootWithPlanner();
      const token = await plannerToken(harness, plan.id);
      // The tool has no plan-id argument: a plan id smuggled into the input is ignored, and the
      // artifact lands on the caller's own plan.
      const res = await callTool(app, harness.workspaceId, token, 'weave_plan_artifact_put', { key: 'own', html: SAMPLE_HTML, planId: 'some-other-plan' });
      expect(res.ok).toBe(true);
      expect(res.data.url).toContain(plan.id);
      expect((res.data.url as string)).not.toContain('some-other-plan');

      const workerToken = await signRunToken(runTokenSecret(harness.ctx.db), {
        workspaceId: harness.workspaceId, runId: 'run_w', agentId: harness.addWorker(null), agentKind: 'worker', projectId: harness.projectId, ticketId: null, roleId: harness.roleId,
      });
      const asWorker = await app.fetch(new Request(`http://127.0.0.1/api/w/${harness.workspaceId}/agent/tools/weave_plan_artifact_put`, {
        method: 'POST', headers: { authorization: `Bearer ${workerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { key: 'nope', html: SAMPLE_HTML } }),
      }));
      expect(asWorker.status).toBe(403);
      expect((await asWorker.json()).error.message).toMatch(/not available to a worker/);
    });
  });
});


describe('restart summary recovery over mock MCP', () => {
  it('keeps one line and one paragraph per workspace and boot through interruptions', async () => {
    const a = boot();
    const b = boot();
    cleanup = () => { a.harness.cleanup(); b.harness.cleanup(); };
    const db = new Db(':memory:');
    db.migrate();
    const workspaces = new Map([a, b].map(({ runtime }) => [runtime.id, runtime]));
    const manager = new ChannelManager(b.runtime.ctx, b.runtime.services);
    const sent: string[] = [];
    // Manually drain a fake adapter so we can inspect pending storage before delivery.
    manager['adapters'].set('telegram', {
      kind: 'telegram', configSchema: () => ({}), validateConfig: () => ({ ok: true }),
      capabilities: { supportsButtons: false, supportsMarkdown: true, supportsEdit: false, supportsThreads: true, supportsFiles: false, maxTextBytes: 4096 },
      start: async () => ({ stop: async () => undefined }),
      async send({ message }) {
        sent.push(message.text);
        return message.text === 'Summary'
          ? { delivered: false, error: { code: 'failed', message: 'mock refusal', retryable: false } }
          : { delivered: true };
      },
    });
    const threads = [a, b].map(({ runtime }, index) =>
      runtime.services.threads.bindOrGet(index ? 'telegram' : 'web', 'primary', null, 'Primary'));
    try {
      for (const minute of [1, 2]) {
        const bootAt = new Date(minute * 60000).toISOString();
        const observation = {
          bootAt, previousBootAt: new Date((minute - 1) * 60000).toISOString(), previousBootRelease: 'same',
          clean: true, downAt: bootAt, shutdownReason: 'SIGTERM', lastAliveAt: null, previousInvocationId: null,
          failedStarts: { count: 0, lastAt: null, lastReason: null },
        };
        await announceRestart({ db, workspaces, observation });
        await announceRestart({ db, workspaces, observation });
        for (const [index, { harness: h, runtime, deps }] of [a, b].entries()) {
          const app = createApp(deps);
          const threadId = threads[index]!.id;
          const other = runtime.services.threads.bindOrGet('web', 'other', null, 'Other');
          await runtime.services.threads.inbound({ kind: 'human', id: null }, other.id, 'Unrelated');
          const wakes = runtime.services.wake.listForAgent(h.conductorId, ['queued']);
          const runId = newId();
          h.db.insert('runs', {
            id: runId, workspaceId: h.workspaceId, agentId: h.conductorId, wakeupIdsJson: wakes.map(w => w.id),
            runtimeId: 'claude', status: 'running', turnEpoch: 1, cwd: h.root, createdAt: bootAt,
          });
          const token = await signRunToken(runTokenSecret(h.db), {
            workspaceId: h.workspaceId, runId, agentId: h.conductorId, agentKind: 'weaver',
            projectId: null, ticketId: null, roleId: null,
          });
          let fault: 'offline' | 'drop' | null = null;
          async function call(body?: string) {
            if (fault === 'offline') throw new Error('offline');
            const res = await app.request('/mcp/runs/' + runId, {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                name: 'weave_restart_summary', arguments: { bootAt, operation: body ? 'submit' : 'check', body },
              } }),
            });
            if (fault === 'drop') throw new Error('lost acknowledgement');
            return (await res.json()).result.structuredContent;
          }
          expect(await call('unauthorized')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
          for (const w of wakes) h.db.update('wakeups', w.id, { status: 'claimed', runId });
          const restart = wakes.find(w => w.payload.bootAt === bootAt)!;
          h.db.update('wakeups', restart.id, { payloadJson: { ...restart.payload, noticeMessageId: null } });
          expect(await call('legacy')).toMatchObject({ ok: false, error: { message: expect.stringContaining('Inspect primary thread') } });
          h.db.update('wakeups', restart.id, { payloadJson: restart.payload });
          const check = { ok: true, data: { storage: 'absent', threadId } };
          expect(await call()).toEqual(check);
          fault = 'offline';
          await expect(call('Summary')).rejects.toThrow('offline');
          await expect(call()).rejects.toThrow('offline');
          fault = null;
          expect(await call()).toEqual(check);
          fault = 'drop';
          // Race the first two submissions while the key is still absent.
          const lost = await Promise.allSettled([call('Summary'), call('Summary')]);
          expect(lost.map(r => r.status === 'rejected' && r.reason.message))
            .toEqual(['lost acknowledgement', 'lost acknowledgement']);
          fault = null;
          const receipt = await call();
          expect(receipt).toMatchObject({ ok: true, data: { storage: 'stored', threadId,
            messageId: expect.any(String), deliveryStatus: index ? 'pending' : 'delivered' } });
          expect(await Promise.all([call('Changed'), call('Again')])).toEqual([receipt, receipt]);
          const rows = h.db.all<{ body: string; threadId: string }>(
            "SELECT body, thread_id FROM thread_messages WHERE direction = 'outbound' ORDER BY rowid");
          expect(rows).toHaveLength(minute * 2);
          expect(rows.slice(-2)).toEqual([{ body: expect.stringMatching(/^Back up/), threadId }, { body: 'Summary', threadId }]);
          const id = receipt.data.messageId;
          expect(h.db.all("SELECT id FROM activity WHERE action = 'thread.outbound' AND entity_id = ?", [id])).toHaveLength(1);
          expect(h.events.filter(e => e.type === 'thread.message' && e.entityId === id)).toHaveLength(1);
          if (index) {
            await manager.drain();
            await manager.drain();
            expect(sent).toHaveLength(minute * 2);
            expect(sent.slice(-2)).toEqual([expect.stringMatching(/^Back up/), 'Summary']);
            const failed = await call();
            expect(failed).toMatchObject({ data: { messageId: id, deliveryStatus: 'failed' } });
            expect(await Promise.all([call('Summary'), call('Changed')])).toEqual([failed, failed]);
            await manager.drain();
            expect(sent).toHaveLength(minute * 2);
            expect(h.events.filter(e => e.type === 'thread.message' && e.entityId === id)).toHaveLength(1);
          }
          h.db.update('thread_messages', id, { authorKind: 'system' });
          expect(await call('collision')).toMatchObject({ ok: false, error: { code: 'conflict' } });
          h.db.update('thread_messages', id, { authorKind: 'agent' });
        }
      }
    } finally { db.close(); }
  });
});
