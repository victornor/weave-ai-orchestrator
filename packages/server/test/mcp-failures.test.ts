import { afterEach, it, expect, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import { makeHarness, type Harness } from './fakes.js';

let h: Harness;
afterEach(async () => { vi.restoreAllMocks(); await h.close(); });

async function setup() {
  h = makeHarness({ listener: 'loopback' });
  const app = createApp(h.deps);
  const token = await signRunToken(runTokenSecret(h.runtime.ctx.db), {
    workspaceId: 'ws1', runId: 'run_1', agentId: 'ag_1', agentKind: 'weaver',
    projectId: 'proj1', ticketId: null, roleId: 'role_1',
  });
  const outbound = vi.fn(async () => ({ value: 1n }));
  h.impls.threads.outbound = outbound;
  h.impls.threads.notifyHuman = vi.fn();
  const post = (body: string, signal?: AbortSignal) => app.request('/mcp/runs/run_1', {
    method: 'POST', body, signal,
    headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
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
  expect(outbound).not.toHaveBeenCalled();
  expect(h.impls.threads.notifyHuman).not.toHaveBeenCalled();
});
