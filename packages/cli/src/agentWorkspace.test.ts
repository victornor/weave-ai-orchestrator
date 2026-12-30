/**
 * VS-1141: the CLI's agent-mode client addresses the workspace by the identifier it resolved
 * (explicit flag, AC_WORKSPACE, context, nearest workspace.yaml, or AC_WORKSPACE_ID for a run) —
 * for a slug-named workspace that is the slug — and the server resolves either id or slug.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient } from './api.js';
import { resolveWorkspaceId } from './contexts.js';

let dir: string | null = null;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });

describe('CLI and server agree on the workspace identifier for a run (VS-1141)', () => {
  it('builds agent paths with the slug resolved from workspace.yaml', () => {
    dir = mkdtempSync(join(tmpdir(), 'vs1141-'));
    writeFileSync(join(dir, 'workspace.yaml'), 'id: v-services\n');
    const ws = resolveWorkspaceId(null, null, dir);
    expect(ws).toBe('v-services');

    const client = new ApiClient({ baseUrl: 'http://x', runToken: 'rt_abc', workspace: ws });
    expect(client.w('/agent/inbox')).toBe('/api/w/v-services/agent/inbox');
    expect(client.w('/agent/tools/weave_ticket_get')).toBe('/api/w/v-services/agent/tools/weave_ticket_get');
    expect(client.w('/worktrees')).toBe('/api/w/v-services/worktrees');
  });

  it('keeps an explicit workspace id as given', () => {
    const client = new ApiClient({ baseUrl: 'http://x', runToken: 'rt_abc', workspace: '01MB288TXKZ9PV0HNDA3B85W7F' });
    expect(client.w('/agent/inbox')).toBe('/api/w/01MB288TXKZ9PV0HNDA3B85W7F/agent/inbox');
  });
});
