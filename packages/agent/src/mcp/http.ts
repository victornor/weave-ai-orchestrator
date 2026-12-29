import { SseParser } from '../sse.js';
import type { McpClient, McpTool } from './client.js';
import { foldMcpContent, isWeaveSafeRead, normalizeWeaveResult, weaveFailureFromError, type McpToolResult } from './result.js';

export type { McpTool };
export interface McpHttpOptions { runServer?: boolean; url: string; headers?: Record<string, string>; fetch?: typeof fetch; listTimeoutMs?: number; callTimeoutMs?: number; clientName?: string }
const PROTOCOL_VERSION = '2025-03-26';

class ConnectionLost extends Error {
  override readonly name = 'ConnectionLost';
}
function transportFailure(error: unknown, message: string): Error {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  return code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET'
    ? new ConnectionLost(message) : new Error(message);
}

interface Rpc { jsonrpc: '2.0'; id?: number; result?: Record<string, unknown>; error?: { code: number; message: string }; method?: string }

/** A streamable-HTTP MCP client: JSON or SSE replies, `Mcp-Session-Id`, static headers, no OAuth. */
export class McpHttpClient implements McpClient {
  private nextId = 1;
  private sessionId: string | null = null;
  private readonly f: typeof fetch;
  constructor(private o: McpHttpOptions) { this.f = o.fetch ?? fetch; }

  async initialize(signal: AbortSignal): Promise<void> {
    await this.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: this.o.clientName ?? 'weave-agent', version: '0.1.0' } }, signal, this.o.listTimeoutMs ?? 30_000);
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal, false);
  }

  async listTools(signal: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, signal, this.o.listTimeoutMs ?? 30_000);
      for (const t of (r['tools'] as Array<Record<string, unknown>> | undefined) ?? []) {
        const ann = (t['annotations'] ?? {}) as Record<string, unknown>;
        tools.push({ name: String(t['name']), description: String(t['description'] ?? ''), inputSchema: (t['inputSchema'] as Record<string, unknown>) ?? { type: 'object' }, readOnly: ann['readOnlyHint'] === true });
      }
      cursor = typeof r['nextCursor'] === 'string' ? r['nextCursor'] : undefined;
    } while (cursor);
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpToolResult> {
    const timeout = this.o.callTimeoutMs ?? 60_000;
    const deadline = performance.now() + timeout;
    const budget = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    const retry = this.o.runServer === true && isWeaveSafeRead(name);
    for (let attempt = 0; ; attempt++) {
      const id = this.nextId;
      try {
        budget.throwIfAborted();
        const r = await this.request('tools/call', { name, arguments: args }, budget);
        const folded = foldMcpContent(r['content'], r['isError'] === true);
        return this.o.runServer ? normalizeWeaveResult(folded) : folded;
      } catch (e) {
        if (signal.aborted) void this.post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'cancelled' } } as Rpc, AbortSignal.timeout(5000), false).catch(() => undefined);
        if (signal.aborted) throw e;
        if (retry && attempt === 0 && e instanceof ConnectionLost && !budget.aborted && performance.now() < deadline) continue;
        if (!this.o.runServer) throw e;
        return weaveFailureFromError(e, { retryableRead: retry });
      }
    }
  }

  async close(): Promise<void> { /* the turn's abort signal already ends an in-flight HTTP request */ }

  private async request(method: string, params: Record<string, unknown>, signal: AbortSignal, timeoutMs?: number): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const sig = timeoutMs === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const res = await this.post({ jsonrpc: '2.0', id, method, params } as Rpc & { params: unknown }, sig, true);
    if (!res) throw new Error(`MCP ${method}: no response`);
    const rpc = await this.readRpc(res, id, sig);
    if (rpc.error) throw new Error(`MCP ${method}: ${rpc.error.message}`);
    return rpc.result ?? {};
  }

  private async post(body: unknown, signal: AbortSignal, expectReply: boolean): Promise<Response | null> {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...this.o.headers };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const payload = JSON.stringify(body);
    const res = await this.f(this.o.url, { method: 'POST', headers, body: payload, signal }).catch((error: unknown) => {
      signal.throwIfAborted();
      throw transportFailure(error, 'MCP transport failed before response headers. Check for effects before retrying.');
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new Error(`MCP HTTP ${res.status}. Check for effects before retrying.`);
    }
    if (!expectReply) { await res.arrayBuffer().catch(() => undefined); return null; }
    return res;
  }

  private async readRpc(res: Response, id: number, signal: AbortSignal): Promise<Rpc> {
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('text/event-stream')) {
      const text = await res.text().catch((error: unknown) => {
        signal.throwIfAborted();
        throw transportFailure(error, 'MCP response interrupted. Check for effects before retrying.');
      });
      if (!text.trim()) throw new Error('MCP empty response. Check for effects before retrying.');
      let rpc: Rpc;
      try { rpc = JSON.parse(text) as Rpc; }
      catch { throw new Error('MCP invalid JSON. Check for effects before retrying.'); }
      if (!rpc || rpc.jsonrpc !== '2.0' || rpc.id !== id || (!rpc.error && !rpc.result)) {
        throw new Error('MCP invalid reply. Check for effects before retrying.');
      }
      return rpc;
    }
    const parser = new SseParser();
    const reader = res.body!.getReader();
    const pick = (events: Array<{ data: string }>): Rpc | null => {
      for (const e of events) { try { const m = JSON.parse(e.data) as Rpc; if (m.id === id) return m; } catch { /* keep reading */ } }
      return null;
    };
    for (;;) {
      if (signal.aborted) throw signal.reason ?? new Error('aborted');
      const { done, value } = await reader.read();
      if (value) { const hit = pick(parser.feed(value)); if (hit) { void reader.cancel().catch(() => undefined); return hit; } }
      if (done) { const hit = pick(parser.end()); if (hit) return hit; throw new Error('MCP stream ended without a response'); }
    }
  }
}
