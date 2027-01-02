import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@weave-ai/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASKABLE_DECISION_KINDS, DECISION_KINDS, OcError, ok } from '@weave-ai/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDecisionsService } from '../../core/src/decisions/service.js';
import { createApp } from '../src/app.js';
import { capListResult, encodeMcpToolResult, MCP_LIST_RESULT_CAP } from '../src/mcp.js';
import { runTokenSecret, signRunToken } from '../src/runtoken.js';
import type { RunTokenClaims } from '../src/runtoken.js';
import { makeHarness, wakeup, type Harness } from './fakes.js';

let harness: Harness | null = null;
afterEach(async () => { await harness?.close(); harness = null; });

const WORKER: RunTokenClaims = { workspaceId: 'ws1', runId: 'run_1', agentId: 'ag_1', agentKind: 'worker', projectId: 'proj1', ticketId: 'tk_1', roleId: 'role_1' };

async function connect(claims: RunTokenClaims = WORKER, measure?: (bytes: number) => void): Promise<{ client: Client; h: Harness }> {
  harness = makeHarness({ listener: 'loopback' });
  const app = createApp(harness.deps);
  const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), claims);
  const client = new Client({ name: 'test', version: '0.0.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1/mcp/runs/${claims.runId}`), {
    fetch: async (url, init) => {
      const response = await app.fetch(new Request(url, init as RequestInit));
      if (measure) measure((await response.clone().arrayBuffer()).byteLength);
      return response;
    },
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return { client, h: harness };
}

describe('MCP endpoint', () => {
  it('exposes the worker toolset over streamable HTTP', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain('weave_inbox');
    expect(names).toContain('weave_incident');
    expect(names).toContain('weave_ticket_transition');
    expect(names).toContain('weave_ticket_create');       // WORKER_ONLY_TOOLS
    expect(names).not.toContain('weave_role_hire');        // conductor only
    expect(names).not.toContain('weave_routine_create');
    expect(names).not.toContain('weave_human_send');
    expect(names).not.toContain('weave_restart_summary');
    expect(names).not.toContain('weave_thread_message_get');
    expect(names).not.toContain('weave_decision_review');
    expect(names).not.toContain('weave_run_inspect');      // no worker reads another worker's transcript
    expect(names).not.toContain('weave_run_list');
    expect(names).not.toContain('weave_worker_models');
    expect(tools.find((t) => t.name === 'weave_ask')?.description).toContain('gate_finding');
    await client.close();
  });

  it('publishes and accepts the slug field for weave_knowledge_doc_get', async () => {
    const { client, h } = await connect();
    h.impls.knowledge.getDoc = () => ({ slug: 'schema-doc', body: '# Schema doc\n', tokenEstimate: 1, linksTo: [], linkedFrom: [] });

    const { tools } = await client.listTools();
    const docGet = tools.find((tool) => tool.name === 'weave_knowledge_doc_get');
    expect(docGet?.inputSchema).toMatchObject({
      type: 'object',
      properties: expect.objectContaining({ slug: expect.any(Object) }),
      required: expect.arrayContaining(['slug']),
    });
    expect((docGet?.inputSchema as { properties?: Record<string, unknown> }).properties).not.toHaveProperty('key');

    const result = await client.callTool({ name: 'weave_knowledge_doc_get', arguments: { slug: 'schema-doc', scope: 'project' } });
    const payload = JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { ok: boolean; data?: { slug: string } };
    expect(payload.ok).toBe(true);
    expect(payload.data?.slug).toBe('schema-doc');
    await client.close();
  });

  it('scopes an interactive opening turn to the first-turn tools (VS-462)', async () => {
    const { client } = await connect({ ...WORKER, firstTurn: true });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect([...names].sort()).toEqual(['weave_inbox', 'weave_ticket_comment', 'weave_ticket_comments', 'weave_ticket_document_get', 'weave_ticket_get']);
    expect(names).not.toContain('weave_worktree_status');
    expect(names).not.toContain('weave_ticket_transition');

    // The hold is a fact of the token, not prompt wording: a direct call is refused.
    const refused = await client.callTool({ name: 'weave_worktree_status', arguments: {} });
    const refusedPayload = JSON.parse((refused.content as Array<{ text: string }>)[0]!.text);
    expect(refusedPayload.ok).toBe(false);
    expect(refusedPayload.error.code).toBe('forbidden');

    // Reading the ticket and commenting still work.
    const got = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42' } });
    expect(JSON.parse((got.content as Array<{ text: string }>)[0]!.text).ok).toBe(true);
    await client.close();
  });

  it('exposes the conductor toolset for a conductor run token', async () => {
    const { client } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('weave_role_hire');
    expect(names).toContain('weave_human_send');
    expect(names).toContain('weave_thread_message_get');
    expect(names).toContain('weave_decision_review');
    expect(names).toContain('weave_briefing');
    expect(names).toContain('weave_worker_models');
    expect((await client.listTools()).tools.find((t) => t.name === 'weave_worker_models')?.description).toMatch(/unconfigured/);
    expect(names).toContain('weave_run_inspect');
    expect(names).toContain('weave_run_list');
    expect(names).toContain('weave_routine_list');
    expect(names).toContain('weave_routine_create');
    await client.close();
  });

  it('a plugin tool appears in the MCP tools/list and is callable through tools/call (VS-334)', async () => {
    harness = makeHarness({ listener: 'loopback' });
    harness.runtime.ctx.plugins.tools.push({
      name: 'demo_greet', description: 'says hi', inputSchema: { type: 'object', properties: {} }, scope: 'all',
      handler: async () => ({ greeting: 'hi' }),
    });
    const app = createApp(harness.deps);
    const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), WORKER);
    const client = new Client({ name: 'test', version: '0.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1/mcp/runs/${WORKER.runId}`), {
      fetch: (url, init) => app.fetch(new Request(url, init as RequestInit)) as Promise<Response>,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('demo_greet');
    const res = await client.callTool({ name: 'demo_greet', arguments: {} });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload).toEqual({ ok: true, data: { greeting: 'hi' } });
    await client.close();
  });

  it('dispatches a tool call and returns a ToolResult', async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42' } });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.ticket.identifier).toBe('ACME-42');
    await client.close();
  });

  it('puts a ticket attachment through the worker tool and returns durable metadata', async () => {
    const { client, h } = await connect();
    h.impls.tickets!['putAttachment'] = (_actor: unknown, ticketId: string, input: { path: string; label?: string }) => ({
      id: 'att_1', ticketId, label: input.label ?? 'attachment', mediaType: 'image/png', byteSize: 45,
      sha256: 'a'.repeat(64), storageKey: 'stored.png', createdAt: '2026-09-17T00:00:00.000Z',
    });

    const res = await client.callTool({ name: 'weave_ticket_attachment_put', arguments: { id: 'ACME-42', path: '/tmp/screenshot.png', label: 'screenshot.png' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data).toMatchObject({ id: 'att_1', ticketId: 'tk_1', label: 'screenshot.png', mediaType: 'image/png', byteSize: 45, sha256: 'a'.repeat(64), url: '/api/w/ws1/tickets/tk_1/attachments/att_1' });
    await client.close();
  });

  it.each(['worker', 'weaver'] as const)('returns small ticket images to a %s', async agentKind => {
    const { client, h } = await connect({ ...WORKER, agentKind });
    const root = mkdtempSync(join(tmpdir(), 'ac-ticket-mcp-attachment-'));
    try {
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAAAAAAAAAAAAAAAAAAAAAAAAElFTkSuQmCC', 'base64');
      const storageKey = 'stored.png';
      const attachmentsDir = join(root, 'attachments');
      mkdirSync(attachmentsDir, { recursive: true });
      writeFileSync(join(attachmentsDir, storageKey), bytes);
      (h.runtime.ctx.paths as { attachments: string }).attachments = attachmentsDir;
      h.impls.tickets!['attachments'] = () => [{
        id: 'att_1', ticketId: 'tk_1', label: 'screenshot.png', mediaType: 'image/png', byteSize: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'), storageKey, createdAt: '2026-09-17T00:00:00.000Z',
      }];

      const res = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42' } });
      const blocks = res.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      const payload = JSON.parse(blocks[0]!.text!);
      expect(payload.data.attachments).toEqual([expect.objectContaining({ id: 'att_1', label: 'screenshot.png', mediaType: 'image/png', byteSize: bytes.byteLength })]);
      expect(blocks.find((block) => block.type === 'image')).toEqual({ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' });
    } finally {
      rmSync(root, { recursive: true, force: true });
      await client.close();
    }
  });

  it.each(['worker', 'weaver'] as const)('bounds 35 screenshots and retrieves a skipped image for a %s', async agentKind => {
    let wireBytes = 0;
    const { client, h } = await connect({ ...WORKER, agentKind }, size => { wireBytes = size; });
    const root = mkdtempSync(join(tmpdir(), 'ticket-images-'));
    const reads = vi.spyOn(core, 'readAttachmentBytes');
    try {
      (h.runtime.ctx.paths as { attachments: string }).attachments = root;
      const rows = Array.from({ length: 35 }, (_, i) => {
        const bytes = Buffer.alloc(1_500_000, i);
        const storageKey = i + '.png';
        writeFileSync(join(root, storageKey), bytes);
        return {
          id: 'att_' + i, ticketId: 'tk_1', label: '圖 "capture" ' + i, mediaType: 'image/png',
          byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
          storageKey, createdAt: '2026-09-17T00:00:00.000Z',
        };
      });
      // Even one copy of the old base64 payload exceeds the transport ceiling.
      expect(rows.length * readFileSync(join(root, '0.png')).toString('base64').length).toBeGreaterThan(67_108_864);
      h.impls.tickets!['attachments'] = () => rows;
      const get = async (imageAttachmentId?: string) => {
        const result = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42', imageAttachmentId } });
        expect(wireBytes).toBeGreaterThan(1_500_000);
        expect(wireBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
        const [text, ...images] = result.content as Array<{ text: string; data: string }>;
        const payload = JSON.parse(text!.text);
        expect(payload).toEqual(result.structuredContent);
        expect(payload).not.toHaveProperty('mcpContent');
        expect(payload.data).toMatchObject({ ticket: { identifier: 'ACME-42' }, blockers: [], children: [], documents: [] });
        expect(payload.data.attachments).toEqual(rows.map(row => ({ ...row, url: '/api/w/ws1/tickets/tk_1/attachments/' + row.id })));
        return { images, omissions: payload.data.imageOmissions };
      };
      const first = await get();
      expect(first.images).toHaveLength(16);
      expect(first.omissions).toEqual(rows.slice(16).map(row => ({ attachmentId: row.id, reason: 'budget' })));
      expect(reads.mock.calls.map(call => call[1])).toEqual(rows.slice(0, 16).map(row => row.storageKey));
      reads.mockClear();
      const last = await get('att_34');
      expect(last.images).toHaveLength(1);
      expect(Buffer.from(last.images[0]!.data, 'base64').equals(readFileSync(join(root, '34.png')))).toBe(true);
      expect(last.omissions).toEqual(rows.slice(0, 34).map(row => ({ attachmentId: row.id, reason: 'not_selected' })));
      expect(reads.mock.calls.map(call => call[1])).toEqual(['34.png']);
    } finally {
      reads.mockRestore();
      rmSync(root, { recursive: true, force: true });
      await client.close();
    }
  });

  it('keeps metadata for missing, stale and oversized files even on selected reads', async () => {
    const { client, h } = await connect();
    const root = mkdtempSync(join(tmpdir(), 'ticket-images-'));
    try {
      (h.runtime.ctx.paths as { attachments: string }).attachments = root;
      writeFileSync(join(root, 'stale'), 'longer');
      writeFileSync(join(root, 'good'), 'abc');
      const rows = ['missing', 'stale', 'huge', 'good'].map(id => ({
        id, ticketId: 'tk_1', storageKey: id, mediaType: 'image/png', byteSize: id === 'huge' ? 24 * 1024 * 1024 : 3,
      }));
      h.impls.tickets!['attachments'] = () => rows;
      for (const imageAttachmentId of [undefined, 'missing', 'stale', 'huge']) {
        const res = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'tk_1', imageAttachmentId } });
        const blocks = res.content as Array<{ text: string; data: string }>;
        const data = JSON.parse(blocks[0]!.text).data;
        expect(data.attachments).toMatchObject(rows);
        expect(blocks.slice(1).map(block => block.data)).toEqual(imageAttachmentId ? [] : ['YWJj']);
        expect(data.imageOmissions).toEqual(rows.filter(row => imageAttachmentId || row.id !== 'good').map(({ id }) => ({
          attachmentId: id, reason: imageAttachmentId && id !== imageAttachmentId ? 'not_selected' : id === 'huge' ? 'budget' : 'unavailable',
        })));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      await client.close();
    }
  });

  it.each(['worker', 'weaver'] as const)('scopes image selection to the authorized ticket for a %s', async agentKind => {
    const { client, h } = await connect({ ...WORKER, agentKind });
    const reads = vi.spyOn(core, 'readAttachmentBytes');
    try {
      const other = makeHarness({ workspaceId: 'ws2' });
      try {
        other.impls.tickets!['attachments'] = () => [{ id: 'other_workspace', mediaType: 'image/png' }];
        h.deps.workspaces.set('ws2', other.runtime);
        const foreign = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'tk_1', imageAttachmentId: 'other_workspace' } });
        expect(foreign.structuredContent).toMatchObject({ ok: false, error: { code: 'not_found' } });
      } finally {
        h.deps.workspaces.delete('ws2');
        await other.close();
      }
      h.tickets.set('tk_2', { ...h.tickets.get('tk_1')!, id: 'tk_2', projectId: 'proj2' });
      h.impls.tickets!['attachments'] = (id: string) => id === 'tk_2'
        ? [{ id: 'other_ticket', mediaType: 'image/png' }]
        : [{ id: 'document', mediaType: 'text/plain' }];
      const error = async (id: string, imageAttachmentId: string) => {
        const result = await client.callTool({ name: 'weave_ticket_get', arguments: { id, imageAttachmentId } });
        return JSON.parse((result.content as Array<{ text: string }>)[0]!.text).error.code;
      };
      expect(await error('tk_1', 'other_ticket')).toBe('not_found');
      expect(await error('tk_1', 'unknown')).toBe('not_found');
      expect(await error('tk_1', 'document')).toBe('validation');
      if (agentKind === 'worker') expect(await error('tk_2', 'other_ticket')).toBe('forbidden');
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
      await client.close();
    }
  });

  it('weave_artifact_kit returns the kit and reference material to a worker and a conductor alike', async () => {
    const worker = await connect();
    const workerRes = await worker.client.callTool({ name: 'weave_artifact_kit', arguments: {} });
    const workerPayload = JSON.parse((workerRes.content as Array<{ text: string }>)[0]!.text);
    expect(workerPayload.ok).toBe(true);
    expect(workerPayload.data.css).toContain("[data-theme='dark']");
    expect(workerPayload.data.tokens.dark['--status-blocked']).toMatch(/^#/);
    expect(workerPayload.data.tokens.scale['--space-1']).toBeTruthy();
    expect(workerPayload.data.components.some((c: { className: string }) => c.className === 'card')).toBe(true);
    expect(workerPayload.data.playbooks).toBeTypeOf('object');
    await worker.client.close();

    const conductor = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const conductorRes = await conductor.client.callTool({ name: 'weave_artifact_kit', arguments: {} });
    const conductorPayload = JSON.parse((conductorRes.content as Array<{ text: string }>)[0]!.text);
    expect(conductorPayload.ok).toBe(true);
    expect(conductorPayload.data.css).toBe(workerPayload.data.css);
    await conductor.client.close();
  });

  it('returns ok:false rather than throwing for unknown ids', async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-999' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload).toEqual({ ok: false, error: { code: 'not_found', message: 'ticket ACME-999 not found', retryable: false, details: undefined } });
    await client.close();
  });

  it('refuses a weaver-only tool for a worker', async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: 'weave_role_hire', arguments: {} });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('forbidden');
    await client.close();
  });

  it('weave_decision_review succeeds for the conductor and 403s a worker with no row change (VS-223)', async () => {
    const worker = await connect();
    const before = worker.h.runtime.services.decisions.get('dec_1');
    const refused = await worker.client.callTool({
      name: 'weave_decision_review',
      arguments: { decisionId: 'dec_1', status: 'looked', note: 'plan matches the ticket' },
    });
    const refusedPayload = JSON.parse((refused.content as Array<{ text: string }>)[0]!.text);
    expect(refusedPayload.ok).toBe(false);
    expect(refusedPayload.error.code).toBe('forbidden');
    expect(worker.h.runtime.services.decisions.get('dec_1')).toEqual(before);
    await worker.client.close();

    const conductor = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const created = conductor.h.runtime.services.decisions.create(
      { kind: 'agent', id: 'ag_conductor' },
      { title: 'Approve the plan', kind: 'plan_approval' },
    );
    const okRes = await conductor.client.callTool({
      name: 'weave_decision_review',
      arguments: { decisionId: created.id, status: 'looked', note: 'plan matches the ticket', waitingOn: 'waiting for runner CI on 414b329d' },
    });
    const okPayload = JSON.parse((okRes.content as Array<{ text: string }>)[0]!.text);
    expect(okPayload.ok).toBe(true);
    expect(okPayload.data.weaverReviewStatus).toBe('looked');
    expect(okPayload.data.weaverReviewNote).toBe('plan matches the ticket');
    expect(okPayload.data.weaverReviewWaitingOn).toBe('waiting for runner CI on 414b329d');

    // A later mark with no waiting statement clears it (VS-481).
    const clearedRes = await conductor.client.callTool({
      name: 'weave_decision_review',
      arguments: { decisionId: created.id, status: 'looked', note: 'still clean' },
    });
    const clearedPayload = JSON.parse((clearedRes.content as Array<{ text: string }>)[0]!.text);
    expect(clearedPayload.ok).toBe(true);
    expect(clearedPayload.data.weaverReviewWaitingOn).toBeNull();
    await conductor.client.close();
  });

  it.each(['plan_approval', 'merge_approval', 'hire_approval', 'discard_approval', 'retry_approval', 'approval'])(
    'refuses to construct a %s decision through weave_ask, for a worker or the conductor',
    async (kind) => {
      const { client, h } = await connect();
      const before = h.decisionInputs.length;
      const res = await client.callTool({ name: 'weave_ask', arguments: { kind, title: 'x' } });
      const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      expect(payload.ok).toBe(false);
      expect(h.decisionInputs.length).toBe(before);
      await client.close();
    },
  );

  it('weave_ask never hard-codes an owner — ownership is left to the service to resolve (VS-127)', async () => {
    // The regression this guards: `weave_ask`'s handler used to pass `owner` itself, keyed only off
    // `kind`, which is how a worker's default `question` ended up in the human's queue. The service
    // layer (`decisions/service.ts`'s `defaultOwner`, covered directly in decisions.test.ts) is
    // what must resolve ownership now, from who asked — this only proves the tool stopped
    // second-guessing it.
    const { client, h } = await connect();
    for (const kind of ['question', 'concern', 'gate_finding'] as const) {
      const res = await client.callTool({ name: 'weave_ask', arguments: { kind, title: kind } });
      const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      expect(payload.ok).toBe(true);
    }
    expect(h.decisionInputs.every((i) => i.owner === undefined)).toBe(true);
    await client.close();
  });

  it('enforces the ticket subtree scope on writes', async () => {
    const { client, h } = await connect();
    h.tickets.set('tk_other', { ...h.tickets.get('tk_1')!, id: 'tk_other', identifier: 'ACME-99', parentId: null });
    const res = await client.callTool({ name: 'weave_ticket_comment', arguments: { id: 'ACME-99', body: 'not mine' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('forbidden');
    await client.close();
  });

  it('relays a human-owned askable decision and refuses every approval, driven off DECISION_KINDS (VS-310)', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const weaver = { kind: 'agent', id: 'ag_conductor' } as never;
    let answerCalls = 0;
    for (const kind of DECISION_KINDS) {
      const d = h.runtime.services.decisions.create(weaver, { kind, title: kind, owner: 'human' });
      const res = await client.callTool({
        name: 'weave_decision_answer',
        arguments: { id: d.id, text: 'captain said so', relayMessageId: 'msg_1' },
      });
      const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      if ((ASKABLE_DECISION_KINDS as readonly string[]).includes(kind)) {
        expect(payload.ok, `${kind} should be relayable`).toBe(true);
        answerCalls += 1;
      } else {
        expect(payload.ok, `${kind} must be refused`).toBe(false);
        expect(payload.error.code, `${kind} keeps the forbidden answer`).toBe('forbidden');
      }
    }
    // The askable relaying actually reached the service with the message named, not just a 200.
    const calls = h.calls.filter((c) => c.service === 'decisions' && c.method === 'answer');
    expect(calls).toHaveLength(answerCalls);
    expect(calls.at(-1)?.args[2]).toMatchObject({ relayFromMessageId: 'msg_1' });
    await client.close();
  });

  it('relays linked prose by ID and distinguishes pending cards through the real service', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const actor = { kind: 'agent' as const, id: 'ag_conductor' };
    const db = h.runtime.ctx.db;
    const service = h.runtime.services.decisions = createDecisionsService(h.runtime.ctx, () => h.runtime.services);
    db.insert('channels', { id: 'channel', workspaceId: 'ws1', kind: 'web', configJson: {}, status: 'active' });
    db.insert('channel_threads', { id: 'thread', channelId: 'channel', agentId: actor.id, createdAt: new Date().toISOString() });
    for (const kind of ASKABLE_DECISION_KINDS) {
      for (const allowFreeText of [true, false]) {
        const d = service.create(actor, { kind, owner: 'human', title: 'Choose', allowFreeText, options: [{ key: 'a', label: 'A' }] });
        const body = `[decision:${d.id}] Neither works.`;
        const relayMessageId = 'msg-' + d.id;
        db.insert('thread_messages', { id: relayMessageId, threadId: 'thread', direction: 'inbound',
          authorKind: 'human', authorId: 'person', body, createdAt: new Date().toISOString() });
        const relay = async (extra = {}) => {
          const res = await client.callTool({ name: 'weave_decision_answer', arguments: { id: d.id, relayMessageId, ...extra } });
          return JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
        };
        expect((await relay({ inputs: { choice: 'a' } })).error.code).toBe('validation');
        expect((await relay({ key: 'a' })).error.code).toBe('validation');
        expect((await relay()).data).toMatchObject(allowFreeText
          ? { status: 'answered', relayOutcome: 'answered', answerText: body, relayedFromMessageId: relayMessageId }
          : { status: 'open', relayOutcome: 'pending', answerKey: null, responses: [{ body, messageId: relayMessageId }] });
      }
    }
    await client.close();
  });

  it('records explicit prose answers for required inputs while keeping pending default and secret refusal (VS-1136)', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const actor = { kind: 'agent' as const, id: 'ag_conductor' };
    const db = h.runtime.ctx.db;
    const service = h.runtime.services.decisions = createDecisionsService(h.runtime.ctx, () => h.runtime.services);
    db.insert('channels', { id: 'channel', workspaceId: 'ws1', kind: 'web', configJson: {}, status: 'active' });
    db.insert('channel_threads', { id: 'thread', channelId: 'channel', agentId: actor.id, createdAt: new Date().toISOString() });
    const card = (over: Partial<Parameters<typeof service.create>[1]> = {}) => service.create(actor, { kind: 'question', owner: 'human', title: 'Structured', ...over });
    const link = (d: { id: string }, body: string) => {
      const messageId = 'msg-' + d.id;
      db.insert('thread_messages', { id: messageId, threadId: 'thread', direction: 'inbound', authorKind: 'human',
        authorId: 'person', body: `[decision:${d.id}] ${body}`, createdAt: new Date().toISOString() });
      return { messageId, body: `[decision:${d.id}] ${body}` };
    };
    const relay = async (id: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name: 'weave_decision_answer', arguments: { id, ...args } });
      return JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    };

    const textCard = card({ inputs: [{ key: 'notes', label: 'Notes', type: 'multiline', required: true }] });
    const textMsg = link(textCard, 'Ship the short plan.');
    const pending = await relay(textCard.id, { relayMessageId: textMsg.messageId });
    expect(pending.data).toMatchObject({ status: 'open', relayOutcome: 'pending' });
    expect(pending.data.relayHint).toContain('relayMode "answer"');
    const inputsRefused = await relay(textCard.id, { relayMessageId: textMsg.messageId, inputs: { notes: 'x' } });
    expect(inputsRefused.error).toMatchObject({ code: 'validation' });
    expect(inputsRefused.error.message).toContain('relayMode "answer"');
    const answered = await relay(textCard.id, { relayMessageId: textMsg.messageId, relayMode: 'answer' });
    expect(answered.data).toMatchObject({ status: 'answered', relayOutcome: 'answered', answerText: textMsg.body,
      answerInputs: null, relayedFromMessageId: textMsg.messageId });

    const choiceCard = card({ inputs: [{ key: 'period', label: 'Period', type: 'single_choice', required: true,
      choices: [{ key: 'day', label: 'Day' }, { key: 'week', label: 'Week' }] }] });
    const choiceMsg = link(choiceCard, 'Use a monthly cycle.');
    expect((await relay(choiceCard.id, { relayMessageId: choiceMsg.messageId })).data)
      .toMatchObject({ status: 'open', relayOutcome: 'pending' });
    expect((await relay(choiceCard.id, { relayMessageId: choiceMsg.messageId, relayMode: 'answer' })).data)
      .toMatchObject({ status: 'answered', relayOutcome: 'answered', answerText: choiceMsg.body, answerInputs: null, answerKey: null });

    const secretCard = card({ inputs: [{ key: 'token', label: 'Token', type: 'secret', required: true, secretName: 'TEST_TOKEN' }] });
    const secretMsg = link(secretCard, 'synthetic-only');
    expect((await relay(secretCard.id, { relayMessageId: secretMsg.messageId, relayMode: 'answer' })).error)
      .toMatchObject({ code: 'forbidden' });
    expect(service.get(secretCard.id)).toMatchObject({ status: 'open', answerText: null, relayedFromMessageId: null });
    expect(service.get(secretCard.id).responses).toBeUndefined();
    await client.close();
  });

  it('requires the message on a human-owned card and refuses a relay on the weaver\'s own (VS-310)', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const weaver = { kind: 'agent', id: 'ag_conductor' } as never;
    const text = (res: { content: unknown }) => JSON.parse((res.content as Array<{ text: string }>)[0]!.text);

    const humanCard = h.runtime.services.decisions.create(weaver, { kind: 'question', title: 'q', owner: 'human' });
    const missing = await client.callTool({ name: 'weave_decision_answer', arguments: { id: humanCard.id, text: 'no message' } });
    expect(text(missing).error.code).toBe('validation');

    const mine = h.runtime.services.decisions.create(weaver, { kind: 'question', title: 'mine', owner: 'weaver' });
    const relayed = await client.callTool({ name: 'weave_decision_answer', arguments: { id: mine.id, text: 'x', relayMessageId: 'msg_1' } });
    expect(text(relayed).error.code).toBe('validation');
    await client.close();
  });

  it('reads a worker decision on wake and later lookup, then answers it with exact keys', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const weaver = { kind: 'agent', id: 'ag_conductor' } as never;
    h.runtime.services.decisions = createDecisionsService(h.runtime.ctx, () => h.runtime.services);
    h.runtime.ctx.db.insert('agents', {
      id: 'ag_worker', workspaceId: 'ws1', kind: 'worker', name: 'Worker', runtimeId: 'claude',
      status: 'active', homePath: '/tmp/worker', spawnedBy: 'system',
      createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
    });
    const d = h.runtime.services.decisions.create(weaver, {
      kind: 'question', title: 'Which handling?', context: 'Choose how to handle and deliver the guard.',
      askedByAgentId: 'ag_worker',
      options: [{ key: 'apply', label: 'Apply' }, { key: 'defer', label: 'Defer' }],
      inputs: [
        { key: 'guard_handling', label: 'Guard handling', type: 'single_choice', required: true, choices: [{ key: 'keep', label: 'Keep' }, { key: 'remove', label: 'Remove' }] },
        { key: 'delivery', label: 'Delivery', type: 'single_choice', required: true, choices: [{ key: 'separate', label: 'Separate' }, { key: 'inline', label: 'Inline' }] },
      ],
    });
    const read = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    };
    const queued = h.calls.find((c) => c.service === 'wake' && c.method === 'enqueue' && c.args[0] === 'ag_conductor');
    expect(queued).toBeDefined();
    h.impls.wake!['listForAgent'] = () => [wakeup(queued!.args[1] as Parameters<typeof wakeup>[0])];
    const inbox = await read('weave_inbox');
    const form = inbox.data.other[0].decision;
    expect(form).toMatchObject({
      id: d.id, title: d.title, context: d.context, status: 'open', options: d.options, inputs: d.inputs,
    });
    h.impls.wake!['listForAgent'] = () => [];
    expect((await read('weave_decision_get', { id: d.id })).data).toEqual(form);

    const approval = h.runtime.services.decisions.create(weaver, { kind: 'plan_approval', title: 'Approve?' });
    expect((await read('weave_decision_get', { id: approval.id })).data).toMatchObject({
      view: 'decision_state', id: approval.id, kind: 'plan_approval', status: 'open', review: { status: 'unseen' },
    });
    expect((await read('weave_decision_get', { id: 'missing' })).error.code).toBe('not_found');

    const secretAsk = h.runtime.services.decisions.create(weaver, {
      kind: 'concern', title: 'Need credentials', askedByAgentId: 'ag_worker',
      inputs: [{ key: 'credential', label: 'Credential', type: 'secret', required: true, secretName: 'RELAY_TOKEN' }],
    });
    expect((await read('weave_decision_get', { id: secretAsk.id })).data.inputs).toEqual([
      { key: 'credential', label: 'Credential', type: 'secret', required: true },
    ]);
    expect(h.runtime.services.decisions.workerQuestionForm('ag_worker', d.id)).toBeNull();
    const humanAsk = h.runtime.services.decisions.create(weaver, {
      kind: 'question', title: 'Human question', askedByAgentId: 'ag_conductor',
    });
    expect((await read('weave_decision_get', { id: humanAsk.id })).data).toMatchObject({
      view: 'decision_state', id: humanAsk.id, owner: 'human', status: 'open',
    });
    h.runtime.ctx.db.run(
      'INSERT INTO workspaces (id, slug, name, ticket_prefix, status, root_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      ['foreign', 'foreign', 'Foreign', 'FOREIGN', 'active', '/tmp/foreign', d.createdAt, d.createdAt],
    );
    h.runtime.ctx.db.update('decisions', humanAsk.id, { workspaceId: 'foreign', owner: 'weaver', askedByAgentId: 'ag_worker' });
    expect((await read('weave_decision_get', { id: humanAsk.id })).error.code).toBe('not_found');
    const invalid = await read('weave_decision_answer', {
      id: d.id, key: 'apply', inputs: { guard_handling: 'invalid' },
    });
    expect(invalid.error.code).toBe('validation');
    expect(h.runtime.services.decisions.get(d.id).status).toBe('open');

    const answer = await client.callTool({ name: 'weave_decision_answer', arguments: { id: d.id, key: 'apply', inputs: { guard_handling: 'keep', delivery: 'separate' } } });
    const payload = JSON.parse((answer.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.answerInputs).toEqual({ guard_handling: 'keep', delivery: 'separate' });
    expect(h.runtime.services.decisions.get(d.id).answerInputs).toEqual({ guard_handling: 'keep', delivery: 'separate' });
    const answered = (await read('weave_decision_get', { id: d.id })).data;
    expect(answered).toEqual({ ...form, status: 'answered' });
    const wake = h.calls.find((c) => c.service === 'wake' && c.method === 'enqueue' && c.args[0] === 'ag_worker');
    expect(wake?.args[0]).toBe('ag_worker');
    expect(wake?.args[1]).toMatchObject({ payload: { decisionId: d.id, answerInputs: { guard_handling: 'keep', delivery: 'separate' } } });
    await client.close();
  });


  it('reports and refreshes the merge binding head on review and exposes it through decision_get', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, agentId: 'ag_conductor' });
    const weaver = { kind: 'agent', id: 'ag_conductor' } as never;
    h.runtime.services.decisions = createDecisionsService(h.runtime.ctx, () => h.runtime.services);
    const sha1 = 'a'.repeat(40);
    const sha2 = 'b'.repeat(40);
    h.impls.tickets!['approvalDeliveryHead'] = async () => sha2;
    h.db.run("INSERT INTO tickets (id, workspace_id, project_id, number, identifier, kind, title, created_by_kind, created_at, updated_at) VALUES ('tk_1','ws1',NULL,42,'ACME-42','change','Merge work','human','t0','t0')");
    const d = h.runtime.services.decisions.create(weaver, {
      kind: 'merge_approval', owner: 'human', title: 'Merge', ticketId: 'tk_1',
      context: `Work product: https://github.com/acme/api/pull/1\nac/x@${sha1} → main (merge method: squash)`,
      target: { mergeBinding: { url: 'https://github.com/acme/api/pull/1', base: 'main', branch: 'ac/x', sha: sha1, method: 'squash' } },
    });
    const read = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    };
    const reviewed = await read('weave_decision_review', { decisionId: d.id, status: 'looked', note: 'the diff is clean' });
    expect(reviewed.ok).toBe(true);
    expect(reviewed.data).toMatchObject({
      weaverReviewedHeadSha: sha2,
      reviewBinding: { reviewedHead: sha2, previousHead: sha1, refreshed: true },
    });
    expect(reviewed.data.context).toContain(`ac/x@${sha2}`);
    const state = await read('weave_decision_get', { id: d.id });
    expect(state.data).toMatchObject({
      view: 'decision_state', id: d.id, kind: 'merge_approval', status: 'open',
      review: { status: 'looked', note: 'the diff is clean', reviewedHeadSha: sha2 },
      binding: { url: 'https://github.com/acme/api/pull/1', base: 'main', branch: 'ac/x', sha: sha2, method: 'squash' },
    });

    const plan = h.runtime.services.decisions.create(weaver, { kind: 'plan_approval', owner: 'human', title: 'Plan?' });
    const planReview = await read('weave_decision_review', { decisionId: plan.id, status: 'looked', note: 'plan is clear' });
    expect(planReview.ok).toBe(true);
    expect(planReview.data.reviewBinding).toBeNull();
    expect(planReview.data.weaverReviewedHeadSha).toBeNull();
    await client.close();
  });

  it('reads a scout report on another ticket in the worker\'s own project', async () => {
    const { client, h } = await connect();
    h.tickets.set('tk_scout', { ...h.tickets.get('tk_1')!, id: 'tk_scout', identifier: 'ACME-24', kind: 'scout', parentId: null });
    h.documents.set('tk_scout\0report', ['draft', 'the finding']);
    const res = await client.callTool({ name: 'weave_ticket_document_get', arguments: { id: 'ACME-24' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data).toMatchObject({ identifier: 'ACME-24', key: 'report', revision: 2, body: 'the finding' });
    await client.close();
  });

  it('reads an earlier revision when asked for one', async () => {
    const { client, h } = await connect();
    h.documents.set('tk_1\0plan', ['v1', 'v2']);
    const res = await client.callTool({ name: 'weave_ticket_document_get', arguments: { id: 'ACME-42', key: 'plan', revision: 1 } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.data).toMatchObject({ revision: 1, body: 'v1' });
    await client.close();
  });

  it('refuses a document on a ticket in another project', async () => {
    const { client, h } = await connect();
    h.tickets.set('tk_other', { ...h.tickets.get('tk_1')!, id: 'tk_other', identifier: 'ZED-7', projectId: 'proj2', parentId: null });
    h.documents.set('tk_other\0report', ['not for you']);
    const res = await client.callTool({ name: 'weave_ticket_document_get', arguments: { id: 'ZED-7' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('forbidden');
    await client.close();
  });

  it('lets the conductor read a document in any project', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', projectId: null, ticketId: null });
    h.tickets.set('tk_other', { ...h.tickets.get('tk_1')!, id: 'tk_other', identifier: 'ZED-7', projectId: 'proj2', parentId: null });
    h.documents.set('tk_other\0report', ['cross-project finding']);
    const res = await client.callTool({ name: 'weave_ticket_document_get', arguments: { id: 'ZED-7' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.body).toBe('cross-project finding');
    await client.close();
  });

  it('names the documents a ticket does have when the key is unknown', async () => {
    const { client, h } = await connect();
    h.documents.set('tk_1\0plan', ['the plan']);
    const res = await client.callTool({ name: 'weave_ticket_document_get', arguments: { id: 'ACME-42', key: 'report' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('not_found');
    expect(payload.error.details.availableKeys).toEqual(['plan']);
    await client.close();
  });

  it('rejects a run token minted for a different run', async () => {
    harness = makeHarness({ listener: 'loopback' });
    const app = createApp(harness.deps);
    const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), WORKER);
    const res = await app.fetch(new Request('http://127.0.0.1/mcp/runs/run_other', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }));
    expect(res.status).toBe(403);
  });
});

describe('agent REST mirror', () => {
  it('runs the same tools over POST /agent/tools/:tool', async () => {
    harness = makeHarness({ listener: 'loopback' });
    const app = createApp(harness.deps);
    const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), WORKER);
    const res = await app.fetch(new Request('http://127.0.0.1/api/w/ws1/agent/tools/weave_ticket_comment', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: { id: 'ACME-42', body: 'status update' } }),
    }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.ok).toBe(true);
    expect(harness.comments.at(-1)?.body).toBe('status update');
  });

  it('reports a no-worktree curation worker\'s read-only work path from weave_worktree_status (VS-1134)', async () => {
    const { client, h } = await connect();
    h.tickets.get('tk_1')!.originKind = 'curation';
    h.impls.workers!['get'] = () => ({
      id: 'ag_1', kind: 'worker', projectId: 'proj1', ticketId: 'tk_1', worktreePath: null, branch: null, homePath: '/tmp/ac-home/ag_1',
    });
    h.impls.projects = h.impls.projects ?? {};
    h.impls.projects['get'] = () => ({ id: 'proj1', slug: 'api', clonePath: '/tmp/ac-home/clone-api', defaultBranch: 'main' });
    const res = await client.callTool({ name: 'weave_worktree_status', arguments: {} });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data).toMatchObject({
      hasWorktree: false, readOnly: true, path: '/tmp/ac-home/clone-api', workPath: '/tmp/ac-home/ag_1/work', branch: null,
    });
    await client.close();
  });

  it('lists the tools an agent may call', async () => {
    harness = makeHarness({ listener: 'loopback' });
    const app = createApp(harness.deps);
    const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), WORKER);
    const res = await app.fetch(new Request('http://127.0.0.1/api/w/ws1/agent/tools', { headers: { authorization: `Bearer ${token}` } }));
    const tools = await res.json();
    expect(tools.map((t: { name: string }) => t.name)).toContain('weave_worktree_status');
    expect(tools[0].inputSchema.type).toBe('object');
  });

  it('lists and runs a plugin tool over the CLI REST mirror too, not only MCP (VS-334)', async () => {
    harness = makeHarness({ listener: 'loopback' });
    harness.runtime.ctx.plugins.tools.push({
      name: 'demo_greet', description: 'says hi', inputSchema: { type: 'object', properties: {} }, scope: 'all',
      handler: async () => ({ greeting: 'hi' }),
    });
    const app = createApp(harness.deps);
    const token = await signRunToken(runTokenSecret(harness.runtime.ctx.db), WORKER);
    const list = await app.fetch(new Request('http://127.0.0.1/api/w/ws1/agent/tools', { headers: { authorization: `Bearer ${token}` } }));
    expect((await list.json()).map((t: { name: string }) => t.name)).toContain('demo_greet');

    const res = await app.fetch(new Request('http://127.0.0.1/api/w/ws1/agent/tools/demo_greet', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload).toEqual({ ok: true, data: { greeting: 'hi' } });
  });
  // ---------- VS-92 ----------

  it('forwards weave_ask inputs and defaults the project to the asker\'s own', async () => {
    const { client, h } = await connect();
    const res = await client.callTool({
      name: 'weave_ask',
      arguments: {
        title: 'I need a read-only token',
        inputs: [
          { key: 'token', label: 'Read-only API token', type: 'secret', required: true, secretName: 'CF_READONLY_TOKEN' },
          { key: 'regions', label: 'Regions', type: 'multiselect', choices: [{ key: 'eu', label: 'EU' }] },
        ],
      },
    });
    expect(res.isError).toBeFalsy();
    expect(h.decisionInputs.at(-1)).toMatchObject({
      // A worker names no project, so its own is the one the card shows.
      projectId: 'proj1',
      inputs: [
        { key: 'token', type: 'secret', secretName: 'CF_READONLY_TOKEN', required: true },
        { key: 'regions', type: 'multiselect', choices: [{ key: 'eu', label: 'EU' }] },
      ],
    });
    await client.close();
  });

  it('lets the asker name the project a question is about', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null, projectId: null });
    await client.callTool({ name: 'weave_ask', arguments: { title: 'Which region?', projectId: 'proj9' } });
    expect(h.decisionInputs.at(-1)).toMatchObject({ projectId: 'proj9' });
    await client.close();
  });

  it('says on weave_ask that a secret input is stored rather than answered', async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools;
    const ask = tools.find((t) => t.name === 'weave_ask')!;
    expect(ask.description).toContain('never ask for one in prose');
    expect(ask.description).toContain('answerInputs');
    await client.close();
  });

  it('gives only the conductor weave_role_set_secrets, and refuses an unregistered name', async () => {
    const worker = await connect();
    expect((await worker.client.listTools()).tools.map((t) => t.name)).not.toContain('weave_role_set_secrets');
    await worker.client.close();

    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const refused = await client.callTool({ name: 'weave_role_set_secrets', arguments: { id: 'role_1', names: ['NOPE'], reason: 'needs it' } });
    expect(JSON.parse((refused.content as Array<{ text: string }>)[0]!.text).ok).toBe(false);
    expect(h.roleSecrets.size).toBe(0);

    // Registered by a human answering a secret input; only then can a role list it.
    h.runtime.services.secrets.put({ kind: 'human', id: 'victor' }, { name: 'CF_READONLY_TOKEN' }, 'cf-not-a-real-token-0000000000');
    const ok = await client.callTool({ name: 'weave_role_set_secrets', arguments: { id: 'role_1', names: ['CF_READONLY_TOKEN'], reason: 'cloudflare work' } });
    expect(JSON.parse((ok.content as Array<{ text: string }>)[0]!.text).ok).toBe(true);
    expect(h.roleSecrets.get('role_1')).toEqual(['CF_READONLY_TOKEN']);
    await client.close();
  });

  // ---------- VS-103 ----------

  it('weave_worker_message defaults to live delivery when the conductor omits `live`', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const calledWith: unknown[][] = [];
    h.impls.workers!['message'] = async (...args: unknown[]) => {
      calledWith.push(args);
      return { delivery: 'mid_turn', runId: 'run_1', wake: null };
    };
    const res = await client.callTool({ name: 'weave_worker_message', arguments: { workerId: 'ag_1', message: 'scope changed' } });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload).toEqual({ ok: true, data: { delivery: 'mid_turn', runId: 'run_1', wake: null } });
    expect(calledWith[0]![3]).toEqual({ live: true });
    await client.close();
  });

  it('weave_worker_message queues on request even when the caller could have asked for live delivery', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const calledWith: unknown[][] = [];
    h.impls.workers!['message'] = async (...args: unknown[]) => {
      calledWith.push(args);
      return { delivery: 'queued', runId: null, wake: { id: 'wk_9' } };
    };
    const res = await client.callTool({ name: 'weave_worker_message', arguments: { workerId: 'ag_1', message: 'later is fine', live: false } });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.data.delivery).toBe('queued');
    expect(calledWith[0]![3]).toEqual({ live: false });
    await client.close();
  });

  // ---------- VS-101 ----------

  it('weave_worker_message surfaces the refusal when the ticket is an interactive session', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    h.impls.workers!['message'] = async () => {
      throw new OcError('forbidden', "Session #1's ticket is an interactive session; the conductor cannot message it directly");
    };
    const res = await client.callTool({ name: 'weave_worker_message', arguments: { workerId: 'ag_1', message: 'what are you doing' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('forbidden');
    await client.close();
  });

  // ---------- VS-106 ----------

  it('weave_worker_message surfaces wrong_status rather than ok:true for a retired worker', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    h.impls.workers!['message'] = async () => {
      throw new OcError('wrong_status', 'Backend Engineer #1 has retired; reply on the ticket to reopen it instead');
    };
    const res = await client.callTool({ name: 'weave_worker_message', arguments: { workerId: 'ag_1', message: 'still there?' } });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('wrong_status');
    await client.close();
  });
});

// ---------- VS-133 ----------

describe('weave_inbox delivers attachment content, not just a reference', () => {
  it('turns an image attachment into a real MCP image content block, alongside the JSON summary', async () => {
    const { client, h } = await connect();
    h.impls.wake!['listForAgent'] = () => [wakeup({ payload: { threadId: 'th_1', attachmentIds: ['att_img'] } })];
    h.impls.threads!['attachment'] = (threadId: string, id: string) => {
      expect([threadId, id]).toEqual(['th_1', 'att_img']);
      return { attachment: { id: 'att_img', threadId: 'th_1', messageId: 'msg_1', filename: 'shot.png', mediaType: 'image/png', byteSize: 3, storageKey: 'x.png', createdAt: '2026-09-08T00:00:00.000Z' }, bytes: Buffer.from([1, 2, 3]) };
    };

    const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
    expect(res.isError).toBeFalsy();
    const blocks = res.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    expect(blocks[0]!.type).toBe('text');
    const payload = JSON.parse(blocks[0]!.text!);
    expect(payload.data.messages[0].attachments).toEqual([{ id: 'att_img', filename: 'shot.png', mediaType: 'image/png', byteSize: 3 }]);
    const image = blocks.find((b) => b.type === 'image');
    expect(image).toEqual({ type: 'image', data: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'image/png' });
    await client.close();
  });

  it('reports a readable path instead of an image block on a path-form run (VS-659)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ac-inbox-path-'));
    try {
      const { client, h } = await connect({ ...WORKER, imageInput: 'path', attachmentDir: dir });
      h.impls.wake!['listForAgent'] = () => [wakeup({ payload: { threadId: 'th_1', attachmentIds: ['att_img'] } })];
      h.impls.threads!['attachment'] = () => ({
        attachment: { id: 'att_img', threadId: 'th_1', messageId: 'msg_1', filename: 'shot.png', mediaType: 'image/png', byteSize: 3, storageKey: 'x.png', createdAt: '2026-09-08T00:00:00.000Z' },
        bytes: Buffer.from([1, 2, 3]),
      });

      const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
      const blocks = res.content as Array<{ type: string; text?: string }>;
      expect(blocks.find((b) => b.type === 'image')).toBeUndefined();
      const payload = JSON.parse(blocks[0]!.text!);
      const entry = payload.data.messages[0].attachments[0] as { id: string; filename: string; mediaType: string; byteSize: number; path: string };
      expect(entry).toMatchObject({ id: 'att_img', filename: 'shot.png', mediaType: 'image/png', byteSize: 3 });
      expect(entry.path.startsWith(dir)).toBe(true);
      expect(existsSync(entry.path)).toBe(true);
      expect(readFileSync(entry.path)).toEqual(Buffer.from([1, 2, 3]));
      await client.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('still inlines a text document\'s content on a path-form run (VS-659)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ac-inbox-path-txt-'));
    try {
      const { client, h } = await connect({ ...WORKER, imageInput: 'path', attachmentDir: dir });
      h.impls.wake!['listForAgent'] = () => [wakeup({ payload: { threadId: 'th_1', attachmentIds: ['att_txt'] } })];
      h.impls.threads!['attachment'] = () => ({
        attachment: { id: 'att_txt', threadId: 'th_1', messageId: 'msg_1', filename: 'notes.txt', mediaType: 'text/plain', byteSize: 11, storageKey: 'x.txt', createdAt: '2026-09-08T00:00:00.000Z' },
        bytes: Buffer.from('do the thing'),
      });

      const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
      const blocks = res.content as Array<{ type: string; text?: string }>;
      expect(blocks).toHaveLength(1);
      const payload = JSON.parse(blocks[0]!.text!);
      expect(payload.data.messages[0].attachments).toEqual([{ id: 'att_txt', filename: 'notes.txt', mediaType: 'text/plain', byteSize: 11, text: 'do the thing' }]);
      await client.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('inlines a text attachment\'s content directly, with no separate image block', async () => {
    const { client, h } = await connect();
    h.impls.wake!['listForAgent'] = () => [wakeup({ payload: { threadId: 'th_1', attachmentIds: ['att_txt'] } })];
    h.impls.threads!['attachment'] = () => ({
      attachment: { id: 'att_txt', threadId: 'th_1', messageId: 'msg_1', filename: 'notes.txt', mediaType: 'text/plain', byteSize: 11, storageKey: 'x.txt', createdAt: '2026-09-08T00:00:00.000Z' },
      bytes: Buffer.from('do the thing'),
    });

    const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
    const blocks = res.content as Array<{ type: string; text?: string }>;
    expect(blocks).toHaveLength(1); // no image block for a text attachment
    const payload = JSON.parse(blocks[0]!.text!);
    expect(payload.data.messages[0].attachments).toEqual([{ id: 'att_txt', filename: 'notes.txt', mediaType: 'text/plain', byteSize: 11, text: 'do the thing' }]);
    await client.close();
  });

  it('produces exactly the one text block when nothing has an attachment (no regression)', async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
    expect(res.content).toHaveLength(1);
    expect((res.content as Array<{ type: string }>)[0]!.type).toBe('text');
    await client.close();
  });

  it('drops a deleted/unreadable attachment rather than failing the whole call', async () => {
    const { client, h } = await connect();
    h.impls.wake!['listForAgent'] = () => [wakeup({ payload: { threadId: 'th_1', attachmentIds: ['att_gone'] } })];
    h.impls.threads!['attachment'] = () => { throw new OcError('not_found', 'attachment att_gone not found in thread th_1'); };

    const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.messages[0].attachments).toEqual([]);
    await client.close();
  });

  it('weave_ticket_list omits description by default (VS-161)', async () => {
    const { client, h } = await connect();
    h.tickets.set('tk_1', { ...h.tickets.get('tk_1')!, description: 'a long body that must not list' });

    const listed = JSON.parse(((await client.callTool({ name: 'weave_ticket_list', arguments: {} })).content as Array<{ text: string }>)[0]!.text);
    expect(listed.ok).toBe(true);
    expect(listed.data.items[0]).toMatchObject({ id: 'tk_1', identifier: 'ACME-42', status: 'in_progress', kind: 'change', title: 'Add dark mode' });
    expect(listed.data.items[0]).not.toHaveProperty('description');

    const fat = JSON.parse(((await client.callTool({ name: 'weave_ticket_list', arguments: { includeDescription: true } })).content as Array<{ text: string }>)[0]!.text);
    expect(fat.data.items[0].description).toBe('a long body that must not list');

    const got = JSON.parse(((await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42' } })).content as Array<{ text: string }>)[0]!.text);
    expect(got.data.ticket.description).toBe('a long body that must not list');
    await client.close();
  });

  it('does not cap weave_ticket_get when the description exceeds the list cap (VS-161)', async () => {
    const { client, h } = await connect();
    const huge = 'x'.repeat(MCP_LIST_RESULT_CAP + 1024);
    h.tickets.set('tk_1', { ...h.tickets.get('tk_1')!, description: huge });
    const res = await client.callTool({ name: 'weave_ticket_get', arguments: { id: 'ACME-42' } });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(text.length).toBeGreaterThan(MCP_LIST_RESULT_CAP);
    const payload = JSON.parse(text);
    expect(payload.data.ticket.description).toBe(huge);
    expect(payload.data.truncated).toBeUndefined();
    await client.close();
  });
});

describe('MCP list-result cap (VS-161)', () => {
  it('marks an oversized list truncated and stays under the cap', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, description: 'y'.repeat(3000) }));
    const fat = ok({ items, total: items.length });
    expect(JSON.stringify(fat).length).toBeGreaterThan(MCP_LIST_RESULT_CAP);
    const capped = capListResult(fat, MCP_LIST_RESULT_CAP);
    const text = JSON.stringify(capped);
    expect(text.length).toBeLessThanOrEqual(MCP_LIST_RESULT_CAP);
    expect(capped.ok).toBe(true);
    if (capped.ok) {
      const data = capped.data as { items: unknown[]; truncated: boolean; total: number };
      expect(data.truncated).toBe(true);
      expect(data.items.length).toBeLessThan(items.length);
      expect(data.total).toBe(items.length);
    }
  });

  it('does not cap a get-by-id encode', () => {
    const huge = ok({ ticket: { description: 'z'.repeat(MCP_LIST_RESULT_CAP + 100) } });
    const text = encodeMcpToolResult('weave_ticket_get', huge);
    expect(text.length).toBeGreaterThan(MCP_LIST_RESULT_CAP);
    expect(text).not.toContain('"truncated":true');
  });
});

describe('scheduled task MCP (VS-220)', () => {
  const TRIGGER = { kind: 'schedule', timezone: 'UTC', everyMinutes: 15 };
  const CREATE = { name: 'Morning review', trigger: TRIGGER, instruction: 'Look at incidents' };

  it('lets the conductor create a row', async () => {
    const { client } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    const res = await client.callTool({ name: 'weave_routine_create', arguments: CREATE });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(true);
    expect(payload.data).toMatchObject({ name: 'Morning review', template: { action: 'report', instruction: 'Look at incidents' } });
    const listed = await client.callTool({ name: 'weave_routine_list', arguments: {} });
    const list = JSON.parse((listed.content as Array<{ text: string }>)[0]!.text);
    expect(list.data.items).toHaveLength(1);
    await client.close();
  });

  it('rejects a worker call with no row stored', async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: 'weave_routine_create', arguments: CREATE });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('forbidden');
    expect(harness!.runtime.services.routines.list()).toEqual([]);
    await client.close();
  });

  it('weave_inbox lists a routine fire under routines, not other', async () => {
    const { client, h } = await connect({ ...WORKER, agentKind: 'weaver', ticketId: null });
    h.impls.wake!['listForAgent'] = () => [wakeup({
      id: 'wk_1',
      source: 'routine',
      reason: 'scheduled task: Morning review',
      payload: { routineId: 'rt_1', name: 'Morning review', instruction: 'Look at incidents', action: 'report' },
    })];
    const res = await client.callTool({ name: 'weave_inbox', arguments: {} });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.data.routines).toEqual([expect.objectContaining({
      source: 'routine',
      payload: expect.objectContaining({ instruction: 'Look at incidents' }),
    })]);
    expect(payload.data.other ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ source: 'routine' })]));
    await client.close();
  });
});
