/**
 * Streamable HTTP MCP server at `/mcp/runs/:runId`, scoped by the run token's claims.
 * One short-lived server+transport per request (stateless JSON mode) so nothing leaks between runs.
 */
import { ticketResponse } from './ticketImages.js';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodeTime, isValid } from 'ulid';
import { Hono } from 'hono';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { OcError, type ToolResult, MCP_SERVER_NAME } from '@weave-ai/shared';
import { getLogger } from '@weave-ai/core';
import type { AppDeps, AppEnv } from './types.js';
import { TOOLS, runTool, toolListFor, type ToolCtx } from './tools.js';

const log = getLogger('http', { component: 'mcp' });

export { MCP_SERVER_NAME };
export const MCP_LIST_RESULT_CAP = 64 * 1024;
const LIST_TOOLS = new Set(['weave_ticket_list', 'weave_incident_list']);

/** Encode a tool result for MCP. List tools are capped at MCP_LIST_RESULT_CAP with `truncated: true`. */
export function encodeMcpToolResult(name: string, result: ToolResult<unknown>): string {
  if (!LIST_TOOLS.has(name) || !result.ok) return JSON.stringify(result);
  return JSON.stringify(capListResult(result, MCP_LIST_RESULT_CAP));
}

/** Drop trailing list items until the JSON fits `cap`. Get-by-id results are never passed here. */
export function capListResult(result: ToolResult<unknown>, cap: number): ToolResult<unknown> {
  if (JSON.stringify(result).length <= cap) return result;
  if (!result.ok || result.data === null || typeof result.data !== 'object') return result;
  const data = result.data as { items?: unknown[] };
  if (!Array.isArray(data.items)) return result;
  let items = data.items;
  while (items.length > 0) {
    const next: ToolResult<unknown> = { ok: true, data: { ...data, items, truncated: true } };
    if (JSON.stringify(next).length <= cap) return next;
    items = items.slice(0, -1);
  }
  return { ok: true, data: { ...data, items: [], truncated: true } };
}

const coreNames = new Set(TOOLS.map(t => t.name));

// Only Node supplies bindings. In-process app.request has no HTTP completion signal.
type Wire = { incoming?: IncomingMessage; outgoing?: ServerResponse };
const observedSockets = new WeakSet<IncomingMessage['socket']>();

function requestTrace(runId: string, wire?: Wire, version?: string) {
  const requestId = randomUUID();
  const socket = wire?.incoming?.socket;
  const seenMcpSocket = socket && observedSockets.has(socket);
  if (socket) observedSockets.add(socket);
  const runAgeMs = isValid(runId) && /^[0-7]/.test(runId) ? Date.now() - decodeTime(runId) : undefined;
  const daemonAgeMs = Math.round(process.uptime() * 1000);
  const started = performance.now();
  let stage = 'request';
  let tool: string | undefined;
  let calls = 0;
  let dispatchAt: number | undefined;
  let handlerMs: number | undefined;
  let firstTurnMs: number | undefined;
  function record(outcome: string, status?: number) {
    const fields = {
      requestId, runId, version, runAgeMs, daemonAgeMs, seenMcpSocket, stage, tool, outcome, status,
      elapsedMs: Math.round(performance.now() - started), firstTurnMs, handlerMs,
      dispatchOffsetMs: dispatchAt === undefined ? undefined : Math.round(dispatchAt - started),
    };
    if (outcome === 'ingress' || outcome === 'finished' || outcome === 'prepared' || outcome === 'handled_error') log.debug(fields, 'MCP request');
    else log.warn(fields, 'MCP request');
  }
  const res = wire?.outgoing;
  if (res) {
    record('ingress');
    // A single scheduling sample, only available for requests spanning the next turn.
    const sample = setImmediate(() => { firstTurnMs = Math.round(performance.now() - started); });
    sample.unref();
    const terminal = () => {
      clearImmediate(sample);
      res.off('finish', terminal);
      res.off('close', terminal);
      record(res.writableFinished ? 'finished' : 'premature_close', res.headersSent ? res.statusCode : undefined);
    };
    if (res.destroyed || res.writableFinished) terminal();
    else {
      res.once('finish', terminal);
      res.once('close', terminal);
    }
  }
  return {
    record,
    dispatch(name: string) {
      // A batch can have several concurrent handlers. Avoid attributing its abort to one tool.
      calls++;
      dispatchAt = calls === 1 ? performance.now() : undefined;
      handlerMs = undefined;
      tool = calls > 1 ? 'batch' : coreNames.has(name) ? name : 'unknown';
      stage = calls > 1 ? 'batch' : 'dispatch';
    },
    encoding() {
      if (dispatchAt === undefined) return;
      handlerMs = Math.round(performance.now() - dispatchAt);
      stage = 'encoding';
    },
    prepared() { if (calls === 1) stage = 'result'; },
  };
}

function toolResponse(name: string, result: ToolResult<unknown>) {
  if (name === 'weave_ticket_get' && result.ok) return ticketResponse(result.data, result.mcpContent);
  const text = encodeMcpToolResult(name, result);
  const images = (result.ok && result.mcpContent) || [];
  return {
    content: [{ type: 'text' as const, text }, ...images],
    structuredContent: JSON.parse(text) as Record<string, unknown>,
    isError: !result.ok,
  };
}

/** Build the MCP server exposing exactly the tools this run's agent may call — core tools plus this workspace's own plugin tools (VS-334). */
export function createMcpServer(ctx: ToolCtx, version: string, trace = requestTrace(ctx.claims.runId)): Server {
  const defs = toolListFor(ctx.claims.agentKind, ctx.ws, ctx.claims.firstTurn, ctx.claims.agentId, ctx.claims.projectId);
  const server = new Server({ name: MCP_SERVER_NAME, version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: defs.map((d) => ({ name: d.name, description: d.description, inputSchema: d.inputSchema })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name } = req.params;
    trace.dispatch(name);
    const result = await runTool(name, ctx, req.params.arguments ?? {});
    trace.encoding();
    let response;
    try {
      response = toolResponse(name, result);
      if (!result.ok) trace.record('handled_error');
    } catch {
      // Dispatch may already have committed a write. Never invoke it again.
      trace.record('encoding_error');
      response = toolResponse(name, {
        ok: false,
        error: { code: 'internal', retryable: false, message: 'Cannot encode tool result. Effects may have occurred. Check before retrying.' },
      });
    }
    trace.prepared();
    return response;
  });
  return server;
}

export function mcpRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.all('/runs/:runId', async (c) => {
    const principal = c.get('principal');
    if (principal.kind !== 'run') throw new OcError('unauthorized', 'the MCP endpoint requires a run token');
    const { claims } = principal;
    if (c.req.param('runId') !== claims.runId) throw new OcError('forbidden', 'run token does not match this run');
    const ws = deps.workspaces.get(claims.workspaceId);
    if (!ws) throw new OcError('not_found', `workspace ${claims.workspaceId} is not loaded`);

    const toolCtx: ToolCtx = { ws, claims, actor: c.get('actor'), incidents: deps.incidents, workspaces: deps.workspaces };
    const trace = requestTrace(claims.runId, c.env as Wire, deps.version);
    const server = createMcpServer(toolCtx, deps.version, trace);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const { signal } = c.req.raw;
    const aborted = () => trace.record('aborted');
    if (signal.aborted) aborted();
    else signal.addEventListener('abort', aborted, { once: true });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(c.req.raw);
      trace.record(response.ok ? 'prepared' : 'http_rejected', response.status);
      return response;
    } catch {
      trace.record('transport_error');
      throw new OcError('internal', 'MCP transport failed. Check for effects before retrying.');
    } finally {
      signal.removeEventListener('abort', aborted);
      void server.close().catch(() => trace.record('close_error'));
    }
  });
  return app;
}
