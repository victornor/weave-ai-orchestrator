import { describe, it, expect } from 'vitest';
import { nextDuty } from '@weave-ai/core';
import { DutySpec, EmployeeProfile, type Employee } from '@weave-ai/shared';
import { addressed } from '../src/employeeLoop.js';

describe('Employee schedules', () => {
  it('skips weekends and retains a one-time UTC instant', () => {
    const from = new Date('2026-12-18T16:00:00Z');
    expect(nextDuty(DutySpec.parse({ cadence: 'weekdays', instruction: 'Check' }), 'Europe/Copenhagen', from)).toBe(
      '2026-12-21T08:00:00.000Z',
    );
    const at = '2026-12-19T13:00:00.000Z';
    expect(nextDuty(DutySpec.parse({ cadence: 'once', at, instruction: 'Report' }), 'UTC', from)).toBe(at);
  });
  it('runs at the local wall clock through DST and clamps short months', () => {
    const tz = 'Europe/Copenhagen';
    const next = (cadence: string, day: number, from: string) =>
      nextDuty(DutySpec.parse({ cadence, day, instruction: 'Report' }), tz, new Date(from));
    expect(next('weekly', 1, '2026-03-27T00:00Z')).toBe('2026-03-30T07:00:00.000Z');
    expect(next('monthly', 31, '2026-02-01T00:00Z')).toBe('2026-02-28T08:00:00.000Z');
    expect(next('daily', 1, '2026-02-01T08:00Z')).toBe('2026-02-02T08:00:00.000Z');
  });
});
describe('Employee inbox', () => {
  const e = {
    username: 'MiraBot',
    botId: '12',
    profile: EmployeeProfile.parse({
      name: 'Mira',
      position: 'Operations',
      instructions: 'Report',
      owner: '42',
      group: '-100',
    }),
  } as Employee;
  const m = {
    chat: { id: -100, type: 'supergroup' },
    from: { id: 42 },
    text: '👋 @mirabot status',
    entities: [{ type: 'mention', offset: 3, length: 8 }],
  };
  it('routes only the owner in the configured chat to the addressed employee', () => {
    expect(addressed(e, m)).toBe(true);
    expect(addressed(e, { ...m, entities: [] })).toBe(false);
    expect(addressed(e, { ...m, chat: { id: -200, type: 'group' } })).toBe(false);
    expect(addressed(e, { ...m, from: { id: 42, is_bot: true } })).toBe(false);
    expect(addressed(e, { ...m, from: { id: 43 } })).toBe(false);
    expect(addressed(e, { ...m, forward_origin: {} })).toBe(false);
    expect(addressed(e, { ...m, reply_to_message: { from: { id: 13, is_bot: true } } })).toBe(false);
    expect(addressed(e, { ...m, entities: [], reply_to_message: { from: { id: 12, is_bot: true } } })).toBe(true);
    expect(addressed(e, { ...m, entities: [], chat: { id: 42, type: 'private' } })).toBe(true);
  });
});

import { Hono } from 'hono';
import { vi } from 'vitest';
import { proposeTicket, decideTicket, createCore, saveDuty, employee, employeeView } from '@weave-ai/core';
import { FakeRuntime } from '@weave-ai/runtime-sdk';
import { makeHarness } from '../../core/src/testing/context.js';
import { employeeRoutes } from '../src/routes/employees.js';
import { EmployeeLoop, ticketAnswer } from '../src/employeeLoop.js';
import type { AppEnv } from '../src/types.js';

it('hires into a real workspace, stores no visible bot token, alerts only on health transitions and pauses', async () => {
  const h = makeHarness();
  const { ctx, db } = h;
  ctx.registries.runtimes.set('claude', new FakeRuntime());
  const services = createCore(ctx);
  const loop = new EmployeeLoop(ctx, services);
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ws', { id: ctx.workspaceId, ctx, services, channels: null, push: null, webhooks: null });
    c.set('actor', { kind: 'human', id: 'owner' });
    await next();
  });
  app.route('/employees', employeeRoutes());
  const post = (path: string, data: unknown) =>
    app.request('/employees/' + path, { method: 'POST', body: JSON.stringify(data) });
  const token = '123:placeholder_test_value';
  let status = 503;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('getMe')
        ? Response.json({ ok: true, result: { id: 123, username: 'MiraBot' } })
        : new Response(null, { status }),
    ),
  );
  try {
    const res = await post('new/settings', {
      projectId: h.projectId,
      employeeModel: { runtime: 'claude', model: 'example-model', effort: 'high' },
      profile: { name: 'Mira', position: 'Operations', instructions: 'Check exports', owner: '42', group: '-100' },
      token,
    });
    const raw = await res.text();
    expect(raw).not.toContain(token);
    expect(res.status, raw).toBe(200);
    const e = employee(ctx, JSON.parse(raw).id);
    expect(e.username).toBe('MiraBot');
    expect(employeeView(ctx, services, e).employeeModel).toEqual({
      runtime: 'claude',
      model: 'example-model',
      effort: 'high',
    });
    expect(services.wake.listForAgent(e.id, ['queued'])).toHaveLength(1);
    const spec = DutySpec.parse({ cadence: 'interval', instruction: 'Health', probe: 'https://example.test/health' });
    expect(() => saveDuty(ctx, e, spec, undefined, true)).toThrow(/owner/);
    saveDuty(ctx, e, spec);
    const check = () => loop.check(e, employeeView(ctx, services, e).duties[0]!);
    await check();
    await check();
    status = 200;
    await check();
    expect(db.all('SELECT chat FROM employee_delivery')).toEqual([{ chat: '42' }, { chat: '42' }]);
    const msg = await services.threads.inbound({ kind: 'human', id: '42' }, e.threadId, 'Status?');
    db.insert('employee_inbound', { id: msg.id, chat: '-100', topic: 7 });
    const wake = services.wake.listForAgent(e.id, ['queued'])[0]!;
    db.insert('runs', {
      id: 'typing-run',
      workspaceId: ctx.workspaceId,
      agentId: e.id,
      runtimeId: 'claude',
      turnEpoch: 1,
      cwd: ctx.paths.root,
      status: 'running',
      createdAt: new Date().toISOString(),
    });
    db.update('wakeups', wake.id, { status: 'claimed', runId: 'typing-run' });
    const actions: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
      if (url.endsWith('sendChatAction')) actions.push(JSON.parse(String(opts.body)));
      return Response.json({ ok: true, result: [] });
    });
    const group = { chat_id: '-100', message_thread_id: 7, action: 'typing' };
    loop.onRunStarted('typing-run');
    await new Promise((resolve) => setImmediate(resolve));
    expect(actions).toEqual([group]);
    loop.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(actions).toEqual([group, group]);
    db.update('employee_inbound', msg.id, { chat: '42', topic: null });
    loop.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(actions.at(-1)).toEqual({ chat_id: '42', action: 'typing' });
    db.update('employee_inbound', msg.id, { chat: '-100', topic: 7 });
    const payload = { threadId: e.threadId, messageId: msg.id };
    db.update('wakeups', wake.id, {
      source: 'human_message',
      payloadJson: {
        ...payload,
        bundle: [{ source: 'human_message', payload: { ...payload, messageId: 'dashboard' } }],
      },
    });
    loop.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(actions).toHaveLength(3);
    db.update('wakeups', wake.id, { payloadJson: payload });
    db.update('runs', 'typing-run', { status: 'succeeded' });
    loop.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(actions).toHaveLength(3);
    await services.threads.outbound({ kind: 'agent', id: e.id }, e.threadId, 'All clear', { replyToMessageId: msg.id });
    expect(db.get("SELECT chat,topic FROM employee_delivery WHERE body='All clear'")).toEqual({ chat: '-100', topic: 7 });
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
      if (!url.endsWith('sendMessage')) return Response.json({ ok: true, result: [] });
      sent.push(JSON.parse(String(opts.body)));
      if (sent.length === 2)
        return Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 });
      return Response.json({ ok: true, result: {} });
    });
    const deliver = async () => {
      await services.threads.outbound({ kind: 'agent', id: e.id }, e.threadId, '**Daily**: 12.5% `a_b`', {
        replyToMessageId: msg.id,
      });
      loop.tick();
      await new Promise((resolve) => setImmediate(resolve));
    };
    db.run('UPDATE employee_delivery SET next_at=NULL');
    await deliver();
    expect(sent[0]).toEqual({
      chat_id: '-100',
      message_thread_id: 7,
      text: '*Daily*: 12\\.5% `a_b`',
      parse_mode: 'MarkdownV2',
    });
    await deliver();
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ chat_id: '-100', message_thread_id: 7, text: '**Daily**: 12.5% `a_b`' });

    const uploads: { method: string; form: FormData }[] = [];
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
      if (opts.body instanceof FormData) {
        uploads.push({ method: url.split('/').pop()!, form: opts.body });
        if (uploads.length === 2) return Response.json({ ok: false, description: 'bad photo' }, { status: 400 });
        if (uploads.length === 4) return Response.json({ ok: false }, { status: 503 });
      }
      return Response.json({ ok: true, result: [] });
    });
    const files = ['text/csv', 'image/png', 'video/mp4'].map((mediaType, i) => ({
      mediaType,
      filename: ['results.csv', 'chart.png', 'demo.mp4'][i]!,
      bytes: Buffer.from('data' + i),
    }));
    await services.threads.outbound({ kind: 'agent', id: e.id }, e.threadId, '', {
      replyToMessageId: msg.id,
      attachments: files,
    });
    const tick = async () => {
      loop.tick();
      await new Promise((resolve) => setImmediate(resolve));
    };
    await tick();
    await tick();
    await tick();
    expect(uploads.map((u) => u.method)).toEqual(['sendDocument', 'sendPhoto', 'sendDocument', 'sendVideo']);
    expect(uploads.every((u) => u.form.get('chat_id') === '-100' && u.form.get('message_thread_id') === '7')).toBe(true);
    const csv = uploads[0]!.form.get('document') as File;
    expect(csv.name).toBe('results.csv');
    expect(await csv.text()).toBe('data0');
    expect((uploads[2]!.form.get('document') as File).name).toBe('chart.png');
    expect(db.all('SELECT attempts FROM employee_delivery WHERE attachment_id IS NOT NULL AND sent_at IS NULL')).toEqual([
      { attempts: 1 },
    ]);
    db.run("UPDATE employee_delivery SET next_at='2000-01-01' WHERE attachment_id IS NOT NULL AND sent_at IS NULL");
    await tick();
    expect(uploads[4]!.method).toBe('sendVideo');
    expect((uploads[4]!.form.get('video') as File).name).toBe('demo.mp4');
    const dm = await services.threads.inbound({ kind: 'human', id: '42' }, e.threadId, 'private');
    db.insert('employee_inbound', { id: dm.id, chat: '42', topic: null });
    await services.threads.outbound({ kind: 'agent', id: e.id }, e.threadId, '', {
      defaultReplyToMessageIds: [dm.id, msg.id],
      attachments: [files[1]!],
      asDocuments: true,
    });
    await tick();
    expect(uploads[5]!.method).toBe('sendDocument');
    expect(uploads[5]!.form.get('chat_id')).toBe('42');
    expect(uploads[5]!.form.has('message_thread_id')).toBe(false);
    expect((await post(e.id + '/state', { state: 'paused' })).status).toBe(200);
    expect(services.workers.get(e.id).status).toBe('paused');
  } finally {
    await loop.stop();
    await services.jobs.stop();
    h.cleanup();
    vi.unstubAllGlobals();
  }
});

import { receiveHook } from '../src/employeeHook.js';
import { toolListFor } from '../src/tools.js';
import { dispatchEmployee, employeeAsset } from '@weave-ai/core';
import type { EmployeeDuty } from '@weave-ai/shared';

it('separates operations from engineering, serializes assignments and deduplicates authenticated events and landings', async () => {
  const h = makeHarness(),
    { ctx, db } = h;
  ctx.registries.runtimes.set('claude', new FakeRuntime());
  const services = createCore(ctx),
    loop = new EmployeeLoop(ctx, services);
  const ws = { id: ctx.workspaceId, ctx, services, channels: null, push: null, webhooks: null };
  const app = new Hono<AppEnv>();
  const actor = { kind: 'human' as const, id: 'owner' };
  app.use('*', async (c, next) => {
    c.set('ws', ws);
    c.set('actor', actor);
    await next();
  });
  app.route('/employees', employeeRoutes());
  app.post('/hooks/:ws/:id', (c) => receiveHook(c, { workspaces: new Map([['test', ws]]) }));
  const post = (path: string, data: unknown) =>
    app.request('/employees/' + path, { method: 'POST', body: JSON.stringify(data) });
  try {
    const res = await post('new/settings', {
      projectId: h.projectId,
      profile: { name: 'Mira', position: 'Operations', instructions: 'Check exports' },
    });
    const e = employee(ctx, ((await res.json()) as Employee).id);
    const names = toolListFor('session', ws, false, e.id).map((t) => t.name);
    expect(names).not.toContain('weave_ticket_create');
    expect(names).toContain('weave_employee_propose_ticket');
    expect(names).not.toContain('weave_session_take_ticket');
    expect(names).not.toContain('weave_ticket_transition');
    expect(() => toolListFor('session', ws, false, e.id, 'another-project')).toThrow(/another project/);
    expect(toolListFor('session', ws, true, e.id).map(t => t.name)).not.toContain('weave_employee_duties');
    expect((await post(e.id + '/implement', {})).status).toBe(404);
    const t = services.tickets.create(actor, { projectId: h.projectId, title: 'Repair pipeline', kind: 'task' });
    expect((await post(e.id + '/watch', { ticketId: t.identifier })).status).toBe(200);
    expect(services.tickets.get(t.id).workerId).toBeNull();
    const duty = (id: string) => db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=?', [id])!;
    const { id } = saveDuty(ctx, e, DutySpec.parse({ cadence: 'webhook', instruction: 'Inspect' }));
    const key = ((await (await post(e.id + '/duties/' + id + '/key', {})).json()) as { key: string }).key;
    const hook = (token: string) =>
      app.request('/hooks/test/' + id, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'xyz' },
        body: 'build complete',
      });
    expect((await hook('bad')).status).toBe(401);
    expect((await hook(key)).status).toBe(202);
    expect((await hook(key)).status).toBe(202);
    expect(employeeView(ctx, services, e).pending).toBe(1);
    const schedule = saveDuty(ctx, e, DutySpec.parse({ cadence: 'interval', instruction: 'Daily review' }));
    await loop.check(e, duty(schedule.id));
    saveDuty(ctx, e, DutySpec.parse({ cadence: 'landing', instruction: 'Deploy', watchedOnly: true }));
    db.update('tickets', t.id, { status: 'done', completedAt: new Date().toISOString() });
    loop.tick();
    expect(employeeView(ctx, services, e).queue.some((q) => q.task.startsWith('Deploy'))).toBe(false);
    db.update('tickets', t.id, { deliveryJson: { merged: true, mergeCommit: 'abc123456' } });
    loop.tick();
    loop.tick();
    const list = () => employeeView(ctx, services, e).queue;
    expect(list().filter((q) => q.task.startsWith('Deploy'))).toHaveLength(1);
    expect(list().every((q) => q.status === 'pending')).toBe(true);
    db.run("UPDATE wakeups SET status='completed' WHERE agent_id=?", [e.id]);
    dispatchEmployee(ctx, services, e);
    dispatchEmployee(ctx, services, e);
    expect(list().filter((q) => q.status === 'dispatched')).toHaveLength(1);
    expect(list().find((q) => q.status === 'dispatched')!.task).toContain('build complete');
    db.run("UPDATE wakeups SET status='completed' WHERE agent_id=?", [e.id]);
    dispatchEmployee(ctx, services, e);
    expect(list().find((q) => q.task === 'Daily review')!.status).toBe('dispatched');
    expect(list().find((q) => q.task.includes('build complete'))!.status).toBe('unverified');
    const name = 'scripts/check.sh';
    const asset = employeeAsset(ctx, e, name, 'echo 42');
    const spec = DutySpec.parse({
      cadence: 'interval',
      minutes: 1,
      script: name,
      instruction: 'Check queue',
      compare: 'gt',
      threshold: 30,
      investigate: true,
      sustain: 1,
      escalate: 1,
    });
    expect(() => saveDuty(ctx, e, spec)).toThrow(/review/);
    expect((await post(e.id + '/assets', { name, approve: true, revision: asset.revision })).status).toBe(200);
    const monitor = saveDuty(ctx, e, spec, undefined, true);
    const sample = () => loop.check(e, duty(monitor.id));
    await sample();
    expect(duty(monitor.id).health).toBe('pending');
    db.update('employee_duties', monitor.id, { failedSince: '2020-01-01T00:00:00Z' });
    await sample();
    await sample();
    expect(duty(monitor.id).outcome).toBe('Metric 42');
    expect(employeeView(ctx, services, e).incidents).toHaveLength(1);
    expect(list().filter((q) => q.task.startsWith('Investigate'))).toHaveLength(1);
    db.update('employee_incidents', employeeView(ctx, services, e).incidents[0]!.id, { openedAt: '2020-01-01T00:00:00Z' });
    const resumed = new EmployeeLoop(ctx, services);
    resumed.tick();
    await resumed.stop();
    expect(employeeView(ctx, services, e).incidents[0]!.escalatedAt).toBeTruthy();
    const changed = employeeAsset(ctx, e, name, 'echo 10');
    expect(changed.approved).toBeNull();
    await sample();
    expect(duty(monitor.id).outcome).toBe('Script needs review');
    await post(e.id + '/assets', { name, approve: true, revision: changed.revision });
    await sample();
    expect(employeeView(ctx, services, e).incidents[0]!.resolvedAt).toBeTruthy();
    expect(list().find((q) => q.task.startsWith('Investigate'))!.status).toBe('cancelled');
  } finally {
    await loop.stop();
    await services.jobs.stop();
    h.cleanup();
  }
});

it('accepts only explicit ticket decisions', () => {
  for (const text of ['yes', 'Yes, please!', 'yeah sure go ahead and file a ticket', 'Go ahead and file it.'])
    expect(ticketAnswer(text)).toBe(true);
  for (const text of ['no', 'Decline', 'No thanks']) expect(ticketAnswer(text)).toBe(false);
  for (const text of ['maybe', 'yes if you can', 'yes?', 'yes but not now', 'file something else', 'do not approve'])
    expect(ticketAnswer(text)).toBeNull();
});

it('requires a one-use approval from the owner on the original Telegram proposal', async () => {
  const h = makeHarness(),
    { ctx, db } = h;
  ctx.registries.runtimes.set('claude', new FakeRuntime());
  const s = createCore(ctx),
    loop = new EmployeeLoop(ctx, s);
  const actor = { kind: 'human' as const, id: '42' };
  const { agent, thread } = await s.workers.ensureSession(actor, h.projectId, h.roleId);
  const profile = EmployeeProfile.parse({
    name: 'Ops',
    position: 'Monitor',
    instructions: 'Observe',
    owner: '42',
    group: '-100',
  });
  db.insert('employees', {
    id: agent.id,
    roleId: h.roleId,
    threadId: thread.id,
    projectId: h.projectId,
    profileJson: profile,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    botId: '123',
  });
  s.secrets.put(actor, { name: 'WEAVE_EMPLOYEE_TELEGRAM_' + agent.id }, '123:test');
  const e = employee(ctx, agent.id);
  const message = await s.threads.inbound(actor, thread.id, 'Report?');
  db.insert('employee_inbound', { id: message.id, chat: '-100', topic: 7 });
  const draft = {
    title: 'Fix exports',
    kind: 'task' as const,
    priority: 'medium' as const,
    description: 'Time zone is incorrect.',
  };
  const tickets = () => db.all('SELECT id FROM tickets WHERE title=?', [draft.title]);
  const tick = async () => {
    loop.tick();
    await new Promise((r) => setImmediate(r));
  };
  let updates: unknown[] = [];
  let last = 100;
  const sent: any[] = [];
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    if (url.endsWith('getUpdates')) return Response.json({ ok: true, result: updates.splice(0) });
    if (url.endsWith('sendMessage')) {
      sent.push(JSON.parse(String(opts.body)));
      return Response.json({ ok: true, result: { message_id: ++last } });
    }
    return Response.json({ ok: true, result: true });
  });
  try {
    expect(() => s.tickets.create({ kind: 'agent', id: e.id }, { ...draft, projectId: e.projectId })).toThrow(/approval/);
    const p = await proposeTicket(ctx, s, e, draft, [message.id]);
    expect((await proposeTicket(ctx, s, e, draft, [message.id])).proposalId).toBe(p.proposalId);
    expect(employeeView(ctx, s, e).proposals).toHaveLength(1);
    await tick();
    const chat = { type: 'supergroup', id: -100 },
      bot = { id: 123, is_bot: true };
    const choice = (owner: number, action: string, update: number) => ({
      update_id: update,
      callback_query: {
        id: 'cb',
        from: { id: owner },
        message: { chat, from: bot, message_id: 101 },
        data: 'ticket:' + action + ':' + p.proposalId,
      },
    });
    expect(sent[0].reply_markup.inline_keyboard[0][0].callback_data).toBe('ticket:approve:' + p.proposalId);
    expect(sent[0].text).toContain(draft.description);
    expect(sent[0].message_thread_id).toBe(7);
    const reply = (id: number, update: number) => ({
      update_id: update,
      message: {
        chat,
        from: { id: 42 },
        text: 'yeah sure go ahead and file a ticket',
        reply_to_message: { message_id: id, from: bot },
      },
    });
    updates.push(choice(73, 'approve', 1), reply(999, 2));
    await tick();
    expect(tickets()).toHaveLength(0);
    updates.push(choice(42, 'decline', 3), choice(42, 'approve', 4));
    await tick();
    expect(tickets()).toHaveLength(0);
    expect(employeeView(ctx, s, e).proposals).toHaveLength(0);
    const next = await proposeTicket(ctx, s, e, draft, [message.id]);
    await tick();
    updates.push(reply(last, 5), reply(last, 6));
    await tick();
    expect(tickets()).toHaveLength(1);
    expect(() => decideTicket(ctx, s, actor, e.id, next.proposalId, true)).toThrow();
    const viaButton = await proposeTicket(ctx, s, e, { ...draft, title: 'Different request' }, [message.id]);
    await tick();
    const yes = choice(42, 'approve', 7);
    yes.callback_query.message.message_id = last;
    yes.callback_query.data = 'ticket:approve:' + viaButton.proposalId;
    updates.push(yes);
    await tick();
    expect(db.all("SELECT id FROM tickets WHERE title='Different request'")).toHaveLength(1);
    const stale = await proposeTicket(ctx, s, e, draft, [message.id]);
    db.update('employee_ticket_proposals', stale.proposalId, { expiresAt: '2020-01-01' });
    expect(() => decideTicket(ctx, s, actor, e.id, stale.proposalId, true)).toThrow();
    expect(tickets()).toHaveLength(1);
  } finally {
    await loop.stop();
    await s.jobs.stop();
    vi.unstubAllGlobals();
    h.cleanup();
  }
});
