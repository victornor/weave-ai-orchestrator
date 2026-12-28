import { ulid } from 'ulid';
import { Agent, request } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdaptorServer } from '@hono/node-server';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import { makeHarness } from './fakes.js';

const calls = [
  ['weave_inbox', {}],
  ['weave_ticket_checkout', { id: 'tk_1' }],
  ['weave_ticket_open_pull_request', { id: 'tk_1', title: 'test' }],
  ['weave_ask', { kind: 'concern', title: 'test', context: 'test' }],
  ['weave_schedule_wakeup', { reason: 'test', delayMinutes: 1 }],
  ['weave_knowledge_get', { scope: 'project' }],
] as const;

const record = vi.hoisted(() => vi.fn());
vi.mock('@weave-ai/core', async (original) => {
  const core = await original<typeof import('@weave-ai/core')>();
  return {
    ...core,
    getLogger: (domain: Parameters<typeof core.getLogger>[0], extra?: Record<string, unknown>) =>
      extra?.component === 'mcp' ? { warn: record, debug: record } : core.getLogger(domain, extra),
  };
});

async function matrix(drop: 'first' | 'both' | undefined = undefined, beforeDispatch?: (closed: Promise<unknown>) => Promise<void>) {
  record.mockClear();
  const fixtures = ['ws1', 'ws2'].map(workspaceId => makeHarness({ listener: 'loopback', workspaceId }));
  for (const h of fixtures) {
    h.db.run('CREATE TABLE effects (id INTEGER PRIMARY KEY)');
    h.impls.tickets.checkout = () => {
      h.db.run('INSERT INTO effects DEFAULT VALUES');
      return h.db.get('SELECT max(id) AS id FROM effects');
    };
    h.impls.wake.scheduleSelfWake = () => ({ id: 'fake-wake' });
    h.impls.tickets.openPullRequest = () => ({ id: 'fake-pr' });
  }
  const deps = fixtures[0]!.deps;
  deps.workspaces.set('ws2', fixtures[1]!.runtime);
  const runIds = fixtures.map(() => ulid());
  const clients = await Promise.all(fixtures.map(async (h, i) => ({
    agent: undefined as Agent | undefined,
    token: await signRunToken(runTokenSecret(h.runtime.ctx.db), {
      workspaceId: 'ws' + (i + 1), runId: runIds[i]!, agentId: 'ag_1', agentKind: 'worker',
      projectId: 'proj1', ticketId: 'tk_1', roleId: 'role_1',
    }),
  })));
  const app = createApp(deps);
  const server = createAdaptorServer({ fetch: async (req, env) => {
    if (beforeDispatch) {
      const closed = once(env.outgoing, 'close');
      await beforeDispatch(closed);
      if (env.outgoing.destroyed) return new Response(null, { status: 204 });
    }
    const response = await app.fetch(req, env as never);
    if (drop === 'both' || (drop === 'first' && req.url.endsWith(runIds[0]!))) env.outgoing.destroy();
    return response;
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  async function round(i: number, checkoutOnly = false, signal?: AbortSignal) {
    const client = clients[i]!;
    const agent = client.agent ??= new Agent({ keepAlive: true });
    const { token } = client;
    const reused = [];
    for (const [name, args] of calls) {
      if (checkoutOnly && name !== 'weave_ticket_checkout') continue;
      const req = request({
        host: '127.0.0.1', port, path: '/mcp/runs/' + runIds[i], method: 'POST', agent, signal,
        headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      });
      const response = once(req, 'response');
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
      const [res] = await response;
      let body = '';
      for await (const chunk of res) body += chunk;
      expect(res.statusCode).toBe(200);
      expect(typeof JSON.parse(body).result.structuredContent.ok).toBe('boolean');
      reused.push(req.reusedSocket);
    }
    if (!checkoutOnly) expect(reused).toContain(true);
  }
  return { fixtures, runIds, round, async close() {
    clients.forEach(c => c.agent?.destroy());
    server.close();
    await Promise.all(fixtures.map(h => h.close()));
  } };
}

it('returns structured worker responses on fresh and pooled connections across starts', async () => {
  for (const stagger of [false, true]) {
    const m = await matrix();
    try {
      await Promise.all([m.round(0), delay(stagger ? 20 : 0).then(() => m.round(1))]);
    } finally { await m.close(); }
  }
});

it.runIf(process.env.MCP_WALL_CLOCK)('samples warm and staggered clients across the incident window', async () => {
  const m = await matrix();
  try {
    await Promise.all([0, 15000, 21000, 31000, 46000].map(async ms => {
      await delay(ms);
      await Promise.all([m.round(0), ...(ms >= 15000 ? [m.round(1)] : [])]);
    }));
  } finally { await m.close(); }
}, 60000);

it('correlates a lost checkout reply with one persisted effect during another successful call', async () => {
  const m = await matrix('first');
  try {
    await Promise.all([
      expect(m.round(0, true)).rejects.toMatchObject({ code: 'ECONNRESET' }),
      m.round(1, true),
    ]);
    expect(m.fixtures[0]!.db.all('SELECT id FROM effects')).toEqual([{ id: 1 }]);
    const events = record.mock.calls.map(([fields]) => fields);
    const starts = events.filter(e => e.outcome === 'ingress');
    expect(starts).toHaveLength(2);
    expect(new Set(starts.map(e => e.requestId)).size).toBe(2);
    for (const start of starts) {
      expect(start).toMatchObject({ runAgeMs: expect.any(Number), daemonAgeMs: expect.any(Number), seenMcpSocket: false });
      const outcomes = events.filter(e => e.requestId === start.requestId).map(e => e.outcome);
      expect(outcomes).toEqual(['ingress', 'prepared', start.runId === m.runIds[0] ? 'premature_close' : 'finished']);
    }
  } finally { await m.close(); }
});

// Use barriers instead of sleeping to force the three orderings independently.
it('separates client cancellation, a call deadline and a shared server pause', async () => {
  const paused = Promise.withResolvers<void>();
  const allStarted = Promise.withResolvers<void>();
  let waiting = 0;
  let closedCount = 0;
  const cancelled = Promise.withResolvers<void>();
  const m = await matrix(undefined, async closed => {
    void closed.then(() => { if (++closedCount === 3) cancelled.resolve(); });
    if (++waiting === 4) allStarted.resolve();
    await paused.promise;
  });
  const lifetime = new AbortController();
  const deadline = new AbortController();
  try {
    const expired = [m.round(0, true, lifetime.signal), m.round(0, true, lifetime.signal)];
    const timedOut = m.round(1, true, deadline.signal);
    const survivor = m.round(1, true);
    await allStarted.promise;
    expect(record.mock.calls).toHaveLength(0);
    lifetime.abort();
    await Promise.all(expired.map(call => expect(call).rejects.toMatchObject({ name: 'AbortError' })));
    deadline.abort();
    await expect(timedOut).rejects.toMatchObject({ name: 'AbortError' });
    await cancelled.promise;
    for (const h of m.fixtures) expect(h.db.all('SELECT id FROM effects')).toEqual([]);
    paused.resolve();
    await survivor;
    expect(record.mock.calls.filter(([e]) => e.outcome === 'finished')).toHaveLength(1);
  } finally { paused.resolve(); await m.close(); }
});

it('attributes a shared loss across two runs independently of client wall time', async () => {
  const arrived = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const closes: Promise<unknown>[] = [];
  let count = 0;
  const m = await matrix('both', async closed => {
    closes.push(closed);
    if (++count === 2) arrived.resolve();
    await resume.promise;
  });
  try {
    const started = performance.now();
    const results = Promise.allSettled([m.round(0, true), m.round(1, true)]);
    await arrived.promise;
    expect(record.mock.calls).toHaveLength(0);
    const heldMs = performance.now() - started;
    resume.resolve();
    const outcomes = await results;
    await Promise.all(closes);
    expect(outcomes).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    const wallMs = performance.now() - started;
    const losses = record.mock.calls.map(([e]) => e).filter(e => e.outcome === 'premature_close');
    expect(losses.map(e => e.runId).sort()).toEqual([...m.runIds].sort());
    for (const loss of losses) {
      expect(loss.handlerMs).toBeLessThanOrEqual(loss.elapsedMs + 1);
      expect(loss.elapsedMs).toBeLessThanOrEqual(Math.ceil(wallMs - heldMs));
    }
    for (const h of m.fixtures) expect(h.db.all('SELECT id FROM effects')).toEqual([{ id: 1 }]);
  } finally { resume.resolve(); await m.close(); }
});

it('allows an in-flight write to commit once after the caller disconnects', async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const m = await matrix(undefined, async closed => {
    void closed.then(() => disconnected.resolve());
  });
  const h = m.fixtures[0]!;
  h.impls.tickets.checkout = async () => {
    started.resolve();
    await resume.promise;
    h.db.run('INSERT INTO effects DEFAULT VALUES');
    committed.resolve();
    return { id: 1 };
  };
  try {
    const controller = new AbortController();
    const result = m.round(0, true, controller.signal);
    await started.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await disconnected.promise;
    expect(h.db.all('SELECT id FROM effects')).toEqual([]);
    expect(record.mock.calls.map(([e]) => e)).toContainEqual(expect.objectContaining({
      stage: 'dispatch', outcome: 'premature_close', tool: 'weave_ticket_checkout',
    }));
    resume.resolve();
    await committed.promise;
    expect(h.db.all('SELECT id FROM effects')).toEqual([{ id: 1 }]);
  } finally { resume.resolve(); await m.close(); }
});
