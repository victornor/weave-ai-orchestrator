import { createMcpClient } from './client.js';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from './http.js';

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

const body = (req: IncomingMessage): Promise<Record<string, unknown>> => new Promise((res) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => res(JSON.parse(s || '{}'))); });

async function start(sse: boolean): Promise<{ url: string; seen: Array<{ headers: IncomingMessage['headers']; msg: Record<string, unknown> }> }> {
  const seen: Array<{ headers: IncomingMessage['headers']; msg: Record<string, unknown> }> = [];
  server = createServer(async (req, res) => {
    const msg = await body(req);
    seen.push({ headers: req.headers, msg });
    const reply = (result: unknown): void => {
      const rpc = JSON.stringify({ jsonrpc: '2.0', id: msg['id'], result });
      if (sse) { res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' }); res.end(`: keepalive\n\nevent: message\ndata: ${rpc}\n\n`); }
      else { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' }); res.end(rpc); }
    };
    if (msg['method'] === 'initialize') return reply({ protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } });
    if (msg['method'] === 'tools/list') return reply({ tools: [{ name: 'weave_ticket_get', description: 'get', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
    if (msg['method'] === 'tools/call') return reply({ content: [{ type: 'text', text: 'ticket VS-1' }], isError: false });
    res.writeHead(202); res.end();
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen };
}

for (const sse of [false, true]) {
  describe(`McpHttpClient (${sse ? 'SSE' : 'JSON'} replies)`, () => {
    it('initializes, lists tools and calls one with the bearer header and session id', async () => {
      const { url, seen } = await start(sse);
      const c = new McpHttpClient({ url, headers: { Authorization: 'Bearer run-token' } });
      const ac = new AbortController();
      await c.initialize(ac.signal);
      expect(await c.listTools(ac.signal)).toEqual([{ name: 'weave_ticket_get', description: 'get', inputSchema: { type: 'object' }, readOnly: true }]);
      expect(await c.callTool('weave_ticket_get', { id: 'VS-1' }, ac.signal)).toEqual({ text: 'ticket VS-1', isError: false });
      const call = seen.find((s) => s.msg['method'] === 'tools/call')!;
      expect(call.headers['authorization']).toBe('Bearer run-token');
      expect(call.headers['mcp-session-id']).toBe('sess-1');
      expect(call.msg['params']).toEqual({ name: 'weave_ticket_get', arguments: { id: 'VS-1' } });
      expect(seen.some((s) => s.msg['method'] === 'notifications/initialized')).toBe(true);
    });
  });
}

it.each(['HTTP 503', 'empty response', 'invalid JSON', 'response interrupted', 'transport failed before response headers'])(
  'reports MCP %s without exposing content or replaying a mutation',
  async fault => {
    let effects = 0;
    server = createServer(async (req, res) => {
      await body(req);
      effects++;
      if (fault === 'transport failed before response headers') return res.destroy();
      if (fault === 'response interrupted') {
        res.writeHead(200, { 'content-length': 1000, connection: 'close' });
        res.end('private-sentinel');
        return;
      }
      res.writeHead(fault === 'HTTP 503' ? 503 : 200);
      res.end(fault === 'empty response' ? '' : 'private-sentinel');
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const client = new McpHttpClient({ url });
    await expect(client.callTool('weave_ask', {}, AbortSignal.timeout(3000)))
      .rejects.toMatchObject({ message: `MCP ${fault}. Check for effects before retrying.` });
    expect(effects).toBe(1);
  },
);

describe('bounded run-server read recovery', () => {
  const signal = new AbortController().signal;
  const url = 'http://127.0.0.1/mcp';
  const reset = () => new TypeError('private-sentinel', { cause: { code: 'UND_ERR_SOCKET' } });
  const envelope = (data: unknown) => JSON.stringify({ ok: true, data });

  it('recovers a dropped read with a fresh request ID on the original budget', async () => {
    const ids: unknown[] = [];
    const budgets: unknown[] = [];
    server = createServer(async (req, res) => {
      const msg = await body(req);
      ids.push(msg.id);
      if (ids.length === 1) return res.destroy();
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: envelope({ revision: 2 }) }] } }));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const client = createMcpClient('weave-ai', { url: endpoint }, {
      fetch: (input, init) => { budgets.push(init?.signal); return fetch(input, init); },
    });
    expect(await client.callTool('weave_ticket_document_get', { id: 'tk' }, signal))
      .toEqual({ text: envelope({ revision: 2 }), isError: false });
    expect(ids).toEqual([1, 2]);
    expect(budgets[0]).toBeInstanceOf(AbortSignal);
    expect(budgets[1]).toBe(budgets[0]);
  });

  it.each([
    ['weave-ai', 'weave_ticket_comments', 2],
    ['weave-ai', 'weave_briefing', 2],
    ['weave-ai', 'weave_run_inspect', 2],
    ['weave-ai', 'weave_run_list', 2],
    ['weave-ai', 'weave_ticket_get', 2],
    ['weave-ai', 'weave_ticket_list', 2],
    ['weave-ai', 'weave_worker_list', 2],
    ['weave-ai', 'weave_worker_get', 2],
    ['weave-ai', 'weave_decision_get', 2],
    ['weave-ai', 'weave_thread_message_get', 2],
    ['weave-ai', 'weave_worktree_status', 2],
    ['weave-ai', 'weave_project_list', 2],
    ['other', 'weave_ticket_comments', 1],
    ['weave-ai', 'weave_inbox', 1],
    ['weave-ai', 'weave_knowledge_get', 1],
    ['weave-ai', 'weave_ticket_checkout', 1],
    ['weave-ai', 'weave_batch', 1],
    ['weave-ai', 'unknown_get', 1],
  ] as const)('limits %s / %s after repeated connection loss', async (serverName, name, attempts) => {
    let count = 0;
    const client = createMcpClient(serverName, { url, readOnly: true }, {
      fetch: async () => { count++; throw reset(); },
    });
    if (serverName === 'weave-ai') {
      const out = await client.callTool(name, {}, signal);
      expect(out.isError).toBe(true);
      const parsed = JSON.parse(out.text) as { ok: boolean; error: { code: string; retryable: boolean } };
      expect(parsed.ok).toBe(false);
      expect(parsed.error.code).toBe(attempts === 2 ? 'unavailable' : parsed.error.code);
      expect(parsed.error.retryable).toBe(attempts === 2);
    } else {
      await expect(client.callTool(name, {}, signal)).rejects.toMatchObject({
        message: 'MCP transport failed before response headers. Check for effects before retrying.',
      });
    }
    expect(count).toBe(attempts);
  });

  it('does not renew an exhausted deadline and returns a structured timeout failure', async () => {
    let count = 0;
    const client = createMcpClient('weave-ai', { url, callTimeoutMs: 20 }, {
      fetch: async (_, init) => {
        count++;
        const budget = init!.signal!;
        if (!budget.aborted) await new Promise(resolve => budget.addEventListener('abort', resolve, { once: true }));
        throw reset();
      },
    });
    const out = await client.callTool('weave_ticket_comments', {}, signal);
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.text)).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
    expect(count).toBe(1);
  });

  it('returns a non-retryable structured failure for a mutation transport loss', async () => {
    let count = 0;
    const client = createMcpClient('weave-ai', { url }, {
      fetch: async () => { count++; throw reset(); },
    });
    const out = await client.callTool('weave_human_send', {}, signal);
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.text)).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: false } });
    expect(JSON.parse(out.text).error.message).toContain('Check for effects before retrying.');
    expect(count).toBe(1);
  });

  it('normalizes a non-envelope run-server result without passing raw text through', async () => {
    let count = 0;
    const client = createMcpClient('weave-ai', { url }, {
      fetch: async () => {
        count++;
        return Response.json({ jsonrpc: '2.0', id: count, result: { isError: false, content: [{ type: 'text', text: 'private-sentinel' }] } });
      },
    });
    const out = await client.callTool('weave_briefing', {}, signal);
    expect(out.isError).toBe(true);
    expect(out.text).not.toContain('private-sentinel');
    expect(JSON.parse(out.text)).toMatchObject({ ok: false, error: { code: 'internal', retryable: false } });
    expect(count).toBe(1);
  });

  it('preserves an HTTP rejection as a non-retryable structured failure without a retry', async () => {
    let count = 0;
    const client = createMcpClient('weave-ai', { url }, {
      fetch: async () => ++count === 1 ? new Response('private-sentinel', { status: 409 })
        : Response.json({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'conflict', message: 'denied', retryable: false } }) }] } }),
    });
    const failed = await client.callTool('weave_ticket_comments', {}, signal);
    expect(failed.isError).toBe(true);
    expect(JSON.parse(failed.text)).toMatchObject({ ok: false, error: { code: 'internal', retryable: false } });
    expect(await client.callTool('weave_ticket_comments', {}, signal)).toEqual({
      isError: true,
      text: JSON.stringify({ ok: false, error: { code: 'conflict', message: 'denied', retryable: false } }),
    });
    expect(count).toBe(2);
  });
});
