/**
 * VS-1141: agent REST routes authorize a run token against the resolved workspace by id or slug.
 * The real daemon registers a workspace under its slug (`workspace.yaml` id) and its internal ULID,
 * so the runtime's `id` (slug) differs from `ctx.workspaceId` (the claim in the token).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonConfigSchema } from '@weave-ai/shared';
import { createCore, initLogger } from '@weave-ai/core';
import { makeHarness } from '../../core/src/testing/context.js';
import { createApp } from '../src/app.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import type { AppDeps, WorkspaceRuntime } from '../src/types.js';

initLogger(process.env.AC_LOG_LEVEL ?? 'silent');

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; });

const SLUG = 'v-services';

function boot(): { deps: AppDeps; slugRuntime: WorkspaceRuntime; otherRuntime: WorkspaceRuntime; harness: ReturnType<typeof makeHarness>; other: ReturnType<typeof makeHarness> } {
  const harness = makeHarness({ config: { id: SLUG } });
  const other = makeHarness({ config: { id: 'other-ws' } });
  cleanup = () => { harness.cleanup(); other.cleanup(); };
  const services = createCore(harness.ctx);
  const slugRuntime: WorkspaceRuntime = { id: SLUG, ctx: harness.ctx, services, channels: null, webhooks: null, push: null };
  const otherRuntime: WorkspaceRuntime = { id: 'other-ws', ctx: other.ctx, services: createCore(other.ctx), channels: null, webhooks: null, push: null };
  const workspaces = new Map<string, WorkspaceRuntime>([
    [SLUG, slugRuntime], [harness.workspaceId, slugRuntime],
    ['other-ws', otherRuntime], [other.workspaceId, otherRuntime],
  ]);
  const auth = { hasOperator: () => true, verify: () => null, totpEnabled: () => false } as unknown as AppDeps['auth'];
  const deps: AppDeps = {
    auth, daemon: DaemonConfigSchema.parse({}), workspaces,
    registries: harness.ctx.registries, listener: 'loopback', publicUrl: 'http://127.0.0.1:7433', version: 'test', uiDir: null,
  };
  return { deps, slugRuntime, otherRuntime, harness, other };
}

describe('agent REST routes authorize run tokens by workspace id or slug (VS-1141)', () => {
  it('a run token signed for the workspace reaches the agent routes on its slug path and its id path', async () => {
    const { deps, harness } = boot();
    expect(harness.workspaceId).not.toBe(SLUG);
    const app = createApp(deps);
    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_1', agentId: 'ag_1', agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
    } as never);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    for (const ws of [SLUG, harness.workspaceId]) {
      const inbox = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/inbox`, { headers }));
      expect(inbox.status).toBe(200);
      expect((await inbox.json()).ok).toBe(true);

      const tools = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools`, { headers }));
      expect(tools.status).toBe(200);
      expect(Array.isArray(await tools.json())).toBe(true);

      const call = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools/weave_ticket_list`, {
        method: 'POST', headers, body: JSON.stringify({ input: {} }),
      }));
      expect(call.status).toBe(200);
      expect((await call.json()).ok).toBe(true);
    }
  });

  it('a run token never authorizes another workspace, by slug or by id', async () => {
    const { deps, harness, other } = boot();
    const app = createApp(deps);
    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_1', agentId: 'ag_1', agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
    } as never);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    for (const ws of ['other-ws', other.workspaceId]) {
      const inbox = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/inbox`, { headers }));
      expect(inbox.status).toBe(403);
      expect((await inbox.json()).error).toMatchObject({ code: 'forbidden', message: 'run token belongs to another workspace' });

      const call = await app.fetch(new Request(`http://127.0.0.1/api/w/${ws}/agent/tools/weave_ticket_list`, {
        method: 'POST', headers, body: JSON.stringify({ input: {} }),
      }));
      expect(call.status).toBe(403);
      expect((await call.json()).error).toMatchObject({ code: 'forbidden', message: 'run token belongs to another workspace' });
    }
  });

  it('404s an unknown workspace path before the agent router', async () => {
    const { deps, harness } = boot();
    const app = createApp(deps);
    const token = await signRunToken(runTokenSecret(harness.ctx.db), {
      workspaceId: harness.workspaceId, runId: 'run_1', agentId: 'ag_1', agentKind: 'weaver', projectId: null, ticketId: null, roleId: null,
    } as never);
    const res = await app.fetch(new Request('http://127.0.0.1/api/w/no-such-ws/agent/inbox', { headers: { authorization: `Bearer ${token}` } }));
    expect(res.status).toBe(404);
  });
});
