import { afterEach, it, expect, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import { makeHarness, type Harness } from './fakes.js';

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

const record = vi.hoisted(() => vi.fn());
vi.mock('@weave-ai/core', async (original) => {
  const core = await original<typeof import('@weave-ai/core')>();
  return {
    ...core,
    getLogger: (domain: Parameters<typeof core.getLogger>[0], extra?: Record<string, unknown>) =>
      extra?.component === 'mcp' ? { warn: record, debug: record } : core.getLogger(domain, extra),
  };
});

let h: Harness;
afterEach(async () => { record.mockClear(); vi.restoreAllMocks(); await h.close(); });

async function setup() {
  h = makeHarness({ listener: 'loopback' });
  const app = createApp(h.deps);
  const token = await signRunToken(runTokenSecret(h.runtime.ctx.db), {
    workspaceId: 'ws1', runId: 'run_1', agentId: 'ag_1', agentKind: 'weaver',
    projectId: 'proj1', ticketId: null, roleId: 'role_1',
  });
  const outbound = vi.fn(async (): Promise<unknown> => ({ value: 1n, data: 'private-sentinel' }));
  h.impls.threads.outbound = outbound;
  h.impls.threads.notifyHuman = vi.fn();
  const post = (body: string, signal?: AbortSignal) => app.request('/mcp/runs/run_1', {
    method: 'POST', body, signal,
    headers: { 'x-test': 'private-sentinel', authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  });
  const call = (name: string, args = {}, signal?: AbortSignal) => post(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }), signal);
  return { post, call, outbound };
}

async function checkFailure(response: Response, code: string) {
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ ok: false, error: { code, retryable: false } });
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent.error;
}

it('preserves handled read and send failures without delivering', async () => {
  const { call, outbound } = await setup();
  await checkFailure(await call('weave_ticket_get'), 'validation');
  await checkFailure(await call('weave_human_send'), 'validation');
  expectEvent({ outcome: 'handled_error', tool: 'weave_ticket_get' });
  expect(outbound).not.toHaveBeenCalled();
  expect(h.impls.threads.notifyHuman).not.toHaveBeenCalled();
});

const send = { threadId: 't', body: 'private-sentinel' };

it('contains a serialization error after a single send', async () => {
  const { call, outbound } = await setup();
  const error = await checkFailure(await call('weave_human_send', send), 'internal');
  expectEvent({ outcome: 'encoding_error', tool: 'weave_human_send' });
  expect(error.message).toContain('Effects may have occurred');
  expect(outbound).toHaveBeenCalledTimes(1);
});

function expectEvent(fields: Record<string, unknown>) {
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run_1', ...fields }), 'MCP request');
  expect(JSON.stringify(record.mock.calls)).not.toContain('private-sentinel');
}

it('keeps unknown names out of diagnostics and preserves SDK rejection', async () => {
  const { call, post } = await setup();
  await call('private-sentinel');
  expectEvent({ outcome: 'handled_error', tool: 'unknown' });
  const response = await post('{');
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: -32700 } });
  expectEvent({ stage: 'request', outcome: 'http_rejected', status: 400 });
});

it('sanitizes thrown transport failures before the HTTP error handler', async () => {
  const { call } = await setup();
  vi.spyOn(WebStandardStreamableHTTPServerTransport.prototype, 'handleRequest')
    .mockRejectedValueOnce(new Error('private-sentinel'));
  const response = await call('weave_ticket_get');
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('private-sentinel');
  expectEvent({ stage: 'request', outcome: 'transport_error' });
});

it('records an interrupted send without replaying it or claiming delivery', async () => {
  const { call, outbound } = await setup();
  const controller = new AbortController();
  const delivered: string[] = [];
  outbound.mockImplementationOnce(async () => {
    delivered.push(send.body);
    controller.abort('private-sentinel');
    return { id: 'm1' };
  });
  // Discard the response as a disconnected caller would.
  await call('weave_human_send', send, controller.signal);
  expect(delivered).toEqual([send.body]);
  expect(outbound).toHaveBeenCalledTimes(1);
  expectEvent({ stage: 'dispatch', outcome: 'aborted', tool: 'weave_human_send' });
  expect(JSON.stringify(record.mock.calls)).not.toContain('delivered');
});
