import type { ErrorCode } from '@weave-ai/shared';

/** The shape of an MCP tool result after the client has folded its content parts. */
export interface McpImagePart { mediaType: string; dataBase64: string }
export interface McpToolResult { text: string; isError: boolean; images?: McpImagePart[] }

/** Every MCP result is capped before it reaches the model: one number, shared by both transports. */
export const MCP_RESULT_MAX_CHARS = 50 * 1024;

/**
 * VS-1135: the only run-server tools the built-in HTTP client may replay after a transient socket
 * loss. Explicitly audited read-only handlers, never inferred from tool names or annotations.
 */
export const WEAVE_SAFE_READS: ReadonlySet<string> = new Set([
  'weave_briefing',
  'weave_run_inspect',
  'weave_run_list',
  'weave_ticket_get',
  'weave_ticket_list',
  'weave_ticket_comments',
  'weave_ticket_document_get',
  'weave_worker_list',
  'weave_worker_get',
  'weave_decision_get',
  'weave_thread_message_get',
  'weave_worktree_status',
  'weave_project_list',
]);

export function isWeaveSafeRead(name: string): boolean {
  return WEAVE_SAFE_READS.has(name);
}

export function capMcpResult(text: string): string {
  return text.length > MCP_RESULT_MAX_CHARS ? `${text.slice(0, MCP_RESULT_MAX_CHARS)}\n[truncated at ${MCP_RESULT_MAX_CHARS} characters]` : text;
}

/** Fold MCP content parts into text plus images: text concatenated, images kept, anything else noted as omitted. */
export function foldMcpContent(content: unknown, isError: boolean): McpToolResult {
  const parts = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
  const texts: string[] = [];
  const images: NonNullable<McpToolResult['images']> = [];
  for (const p of parts) {
    const type = p['type'];
    const media = p['mimeType'] ?? p['mediaType'];
    if (type === 'text') texts.push(String(p['text'] ?? ''));
    else if (type === 'image' && typeof p['data'] === 'string' && typeof media === 'string') images.push({ mediaType: String(media), dataBase64: String(p['data']) });
    else if (type === 'image') texts.push('[image content omitted]');
    else texts.push(`[${String(type)} content omitted]`);
  }
  return { text: capMcpResult(texts.join('\n')), isError, ...(images.length > 0 ? { images } : {}) };
}

/** Whether a Weave tool result's text is the documented `{ ok: boolean, ... }` JSON envelope. */
export function isWeaveEnvelope(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === 'object' && parsed !== null && typeof (parsed as { ok?: unknown }).ok === 'boolean';
  } catch { return false; }
}

export function weaveFailureResult(code: ErrorCode, message: string, retryable: boolean, images?: McpImagePart[]): McpToolResult {
  return {
    text: JSON.stringify({ ok: false, error: { code, message, retryable } }),
    isError: true,
    ...(images && images.length > 0 ? { images } : {}),
  };
}

/** Replace a run-server result that is not the documented envelope with a fixed structured failure. */
export function normalizeWeaveResult(result: McpToolResult): McpToolResult {
  if (isWeaveEnvelope(result.text)) return result;
  return weaveFailureResult('internal', 'Weave tool returned a response without the expected JSON envelope. Check for effects before retrying.', false, result.images);
}

export function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const name = error.name;
  return name === 'TimeoutError' || /timed out after \d+ms/i.test(error.message);
}

/**
 * Turn a thrown MCP call failure into the documented JSON failure envelope. Transient transport or
 * timeout failures are retryable only for an audited read-only tool; every other failure is a fixed
 * structured error and mutations always warn that effects may have occurred.
 */
export function weaveFailureFromError(error: unknown, opts: { retryableRead: boolean }): McpToolResult {
  const e = error instanceof Error ? error : new Error(String(error));
  const timeout = isTimeoutError(e);
  const transport = timeout || e.name === 'ConnectionLost' || /^MCP (transport failed|response interrupted|stream ended without a response)/.test(e.message);
  if (transport && opts.retryableRead) {
    return weaveFailureResult('unavailable', timeout ? 'MCP tool call timed out. The read is safe to retry.' : 'MCP transport failed. The read is safe to retry.', true);
  }
  if (transport) {
    return weaveFailureResult('unavailable', timeout ? 'MCP tool call timed out. Check for effects before retrying.' : 'MCP transport failed. Check for effects before retrying.', false);
  }
  return weaveFailureResult('internal', e.message || 'Weave tool call failed.', false);
}
