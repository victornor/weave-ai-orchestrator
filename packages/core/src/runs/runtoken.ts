import { randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify, decodeJwt } from 'jose';
import type { Db } from '@weave-ai/db';
import { OcError, type AgentKind } from '@weave-ai/shared';

/**
 * Run tokens (PLAN §9.1): HS256 JWTs signed with a per-workspace secret in the `meta` table,
 * prefixed `rt_` so the daemon can tell them from operator session tokens. The claim names here are
 * the contract shared with the server's MCP/run endpoint.
 */
export interface RunTokenClaims {
  workspaceId: string;
  runId: string;
  agentId: string;
  agentKind: AgentKind;
  projectId: string | null;
  ticketId: string | null;
  /** VS-398: the plan a `planner`-kind agent's tool calls are scoped to; null for every other kind. */
  planId: string | null;
  roleId: string | null;
  /**
   * VS-462: true on an interactive session's opening turn. The MCP server then serves and runs only
   * `FIRST_TURN_TOOLS` for this run — the hold is a fact of the token, not of the runtime honouring
   * an allowlist, so it survives a runtime that ignores one.
   */
  firstTurn?: boolean;
  /**
   * VS-659: the form an image attachment takes on this run, decided once by the engine. `path` means
   * the agent's inbox reports a readable file path instead of an MCP `image` content block; `native`
   * (or absent) keeps the image block.
   */
  imageInput?: 'native' | 'path';
  /** VS-659: the absolute directory this run's readable attachment files live under, for a `path` form. */
  attachmentDir?: string;
}

export const RUN_TOKEN_PREFIX = 'rt_';
export const RUN_TOKEN_TTL_SECONDS = 2 * 3600;
const META_KEY = 'run_token_secret';

/** Read (or create) the workspace's HS256 secret. The daemon is the single writer, so a plain upsert is safe. */
export function runTokenSecret(db: Db): Uint8Array {
  const row = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [META_KEY]);
  if (row?.value) return Buffer.from(row.value, 'base64');
  const secret = randomBytes(32);
  db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [META_KEY, secret.toString('base64')]);
  return secret;
}

export async function signRunToken(secret: Uint8Array, claims: RunTokenClaims, ttlSeconds = RUN_TOKEN_TTL_SECONDS): Promise<string> {
  const jwt = await new SignJWT({
    wid: claims.workspaceId, rid: claims.runId, aid: claims.agentId, kind: claims.agentKind,
    pid: claims.projectId, tid: claims.ticketId, plid: claims.planId, rlid: claims.roleId, ft: claims.firstTurn,
    img: claims.imageInput, adir: claims.attachmentDir,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.agentId)
    .setIssuer('weave-ai')
    .setAudience('run')
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .sign(secret);
  return RUN_TOKEN_PREFIX + jwt;
}

/** The workspace id is read from the *unverified* payload only to pick the secret; the signature is still checked. */
export function peekWorkspaceId(token: string): string | null {
  try {
    const payload = decodeJwt(strip(token));
    return typeof payload.wid === 'string' ? payload.wid : null;
  } catch { return null; }
}

export async function verifyRunToken(secret: Uint8Array, token: string): Promise<RunTokenClaims> {
  try {
    const { payload } = await jwtVerify(strip(token), secret, { issuer: 'weave-ai', audience: 'run' });
    const kind: AgentKind = payload.kind === 'weaver' || payload.kind === 'planner' || payload.kind === 'session'
      ? payload.kind : 'worker';
    if (typeof payload.wid !== 'string' || typeof payload.rid !== 'string' || typeof payload.aid !== 'string') {
      throw new OcError('unauthorized', 'run token missing claims');
    }
    return {
      workspaceId: payload.wid, runId: payload.rid, agentId: payload.aid, agentKind: kind,
      projectId: str(payload.pid), ticketId: str(payload.tid), planId: str(payload.plid), roleId: str(payload.rlid),
      firstTurn: payload.ft === true,
      imageInput: payload.img === 'path' ? 'path' : payload.img === 'native' ? 'native' : undefined,
      attachmentDir: str(payload.adir) ?? undefined,
    };
  } catch (e) {
    if (e instanceof OcError) throw e;
    throw new OcError('unauthorized', 'invalid or expired run token');
  }
}

export const isRunToken = (token: string): boolean => token.startsWith(RUN_TOKEN_PREFIX);
const strip = (t: string): string => (t.startsWith(RUN_TOKEN_PREFIX) ? t.slice(RUN_TOKEN_PREFIX.length) : t);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
