import { describe, it, expect } from 'vitest';
import { nextDuty } from '@weave-ai/core';
import { DutySpec, EmployeeProfile, type Employee } from '@weave-ai/shared';
import { addressed } from '../src/employeeLoop.js';

describe('Employee schedules', () => {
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
import { createCore, saveDuty, employee, employeeView } from '@weave-ai/core';
import { FakeRuntime } from '@weave-ai/runtime-sdk';
import { makeHarness } from '../../core/src/testing/context.js';
import { employeeRoutes } from '../src/routes/employees.js';
import { EmployeeLoop } from '../src/employeeLoop.js';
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
    expect(employeeView(ctx, services, e).employeeModel).toEqual({runtime:'claude',model:'example-model',effort:'high'});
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
    await services.threads.outbound({ kind: 'agent', id: e.id }, e.threadId, 'All clear', { replyToMessageId: msg.id });
    expect(db.get("SELECT chat,topic FROM employee_delivery WHERE body='All clear'")).toEqual({ chat: '-100', topic: 7 });
    expect((await post(e.id + '/state', { state: 'paused' })).status).toBe(200);
    expect(services.workers.get(e.id).status).toBe('paused');
  } finally {
    await loop.stop();
    await services.jobs.stop();
    h.cleanup();
    vi.unstubAllGlobals();
  }
});
