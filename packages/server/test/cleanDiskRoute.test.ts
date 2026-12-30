import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { authed, makeHarness, type Harness } from './fakes.js';

let harness: Harness | null = null;
afterEach(async () => { await harness?.close(); harness = null; });

describe('POST /api/w/:ws/clean-disk (VS-1146)', () => {
  it('defaults to a dry run and forwards the flags to workers.cleanDisk', async () => {
    const h = makeHarness();
    harness = h;
    let seen: { dryRun: boolean; ignoreAge: boolean; includeClones: boolean } | null = null;
    h.impls.workers!.cleanDisk = async (_actor: unknown, opts: { dryRun: boolean; ignoreAge: boolean; includeClones: boolean }) => {
      seen = opts;
      return { dryRun: opts.dryRun, ignoreAge: opts.ignoreAge, includeClones: opts.includeClones, bytes: { total: 0 } };
    };
    const app = createApp(h.deps);
    const res = await app.fetch(new Request('http://127.0.0.1:7433/api/w/ws1/clean-disk', {
      method: 'POST', headers: { ...authed(), 'content-type': 'application/json' }, body: JSON.stringify({}),
    }));
    expect(res.status).toBe(200);
    expect(seen).toEqual({ dryRun: true, ignoreAge: false, includeClones: false });
    await expect(res.json()).resolves.toMatchObject({ dryRun: true, includeClones: false });
  });

  it('passes explicit dryRun, ignoreAge and includeClones', async () => {
    const h = makeHarness();
    harness = h;
    let seen: unknown = null;
    h.impls.workers!.cleanDisk = async (_actor: unknown, opts: unknown) => { seen = opts; return { ok: true }; };
    const app = createApp(h.deps);
    const res = await app.fetch(new Request('http://127.0.0.1:7433/api/w/ws1/clean-disk', {
      method: 'POST', headers: { ...authed(), 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: false, ignoreAge: true, includeClones: true }),
    }));
    expect(res.status).toBe(200);
    expect(seen).toEqual({ dryRun: false, ignoreAge: true, includeClones: true });
  });
});
