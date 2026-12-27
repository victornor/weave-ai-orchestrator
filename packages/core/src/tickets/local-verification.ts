import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { OcError } from '@weave-ai/shared';
import { git } from '../util/git.js';
import type { MergeBinding, PrEvidence } from './merge-binding.js';

const name = z.string().min(1);
const time = z.string().datetime();
const oid = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const context = z.object({ context: name, producer: name }).strict();
const policySchema = z.object({
  projectId: name, ticketId: name, repo: z.string().regex(/^https:\/\/[^/@?#]+\/[^/?#]+\/[^/?#]+$/),
  pr: z.number().int().positive(), publicKey: name, expiresAt: time,
  policyDigest: digest, environmentDigest: digest, suites: z.array(name).nonempty(),
  checks: z.array(context.extend({ allow: z.enum(['none', 'absent', 'infrastructure']) })).nonempty(),
}).strict();
type Policy = z.infer<typeof policySchema>;
const candidate = z.object({
  requestId: z.string().uuid(), projectId: name, ticketId: name, grantId: name, repo: name,
  pr: z.number().int(), headRef: name, headSha: oid, headTree: oid, baseRef: name,
  baseSha: oid, method: z.enum(['merge','squash']), integratedTree: oid,
  policyDigest: digest, environmentDigest: digest, suites: z.array(name), expiresAt: time,
}).strict();
type Candidate = z.infer<typeof candidate>;
const result = z.object({
  target: z.enum(['head','integrated']), tree: oid, suite: name, outcome: z.literal('pass'), logDigest: digest,
}).strict();
const proof = z.object({ request: candidate, results: z.array(result), issuedAt: time, expiresAt: time }).strict();
const checks = z.object({
  complete: z.literal(true), reviewsSatisfied: z.literal(true), protectionsSatisfied: z.literal(true),
  checks: z.array(context.extend({
    required: z.boolean(), outcome: z.enum(['success','absent','infrastructure']),
    diagnostic: z.object({ runId: name, url: z.string().url(), attempt: z.number().int().positive(), logDigest: digest,
      infrastructureOnly: z.literal(true) }).strict().optional(),
  })),
}).strict();

function requireVerified(value: unknown, detail: string): asserts value {
  if (!value) throw new OcError('merge_unverified', 'Local verification held: ' + detail);
}
function hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
function unique(values: string[]) { return new Set(values).size === values.length; }
function present(path: string) {
  try { statSync(path); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
}

// The directory itself is the durable hold. Losing the policy cannot opt a ticket out.
function directory(state: string, id: string) { return join(state, 'local-verification', id); }
export function held(state: string, id: string) { return present(directory(state, id)); }

export function verifyChecks(policy: Policy, input: unknown) {
  const snapshot = checks.parse(input);
  requireVerified(snapshot.checks.length === policy.checks.length, 'incomplete check inventory');
  for (const expected of policy.checks) {
    const matches = snapshot.checks.filter(c => c.context === expected.context && c.producer === expected.producer);
    const check = matches[0];
    requireVerified(matches.length === 1 && check, 'missing or ambiguous context');
    if (check.outcome === 'success') continue;
    requireVerified(!check.required && expected.allow === check.outcome &&
      (check.outcome === 'absent' || check.diagnostic), 'unproven hosted gap');
  }
}

export function verifyProof(expected: Candidate, input: unknown) {
  const data = proof.parse(input);
  const now = Date.now();
  requireVerified(isDeepStrictEqual(expected, data.request) && Date.parse(data.issuedAt) <= now &&
    now < Date.parse(data.expiresAt) && Date.parse(data.expiresAt) <= Date.parse(expected.expiresAt),
  'expired or mismatched proof');
  requireVerified(data.results.length === expected.suites.length * 2, 'incomplete results');
  for (const suite of expected.suites) {
    for (const target of ['head','integrated'] as const) {
      const tree = target === 'head' ? expected.headTree : expected.integratedTree;
      requireVerified(data.results.some(r => r.target === target && r.tree === tree && r.suite === suite), 'missing suite');
    }
  }
  return data.expiresAt;
}

// A private Unix socket authenticates the daemon by peer identity. No credentials in
// subprocess environments. Only the operator controller holds the forge merge identity.
async function exchange(socketPath: string, body: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/v1', method: 'POST', signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/json' } }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        raw += chunk;
        if (raw.length > 1024 * 1024) res.destroy(new Error('Oversized controller response'));
      });
      res.on('error', reject);
      res.on('end', () => res.statusCode === 200 ? resolve(raw) : reject(new Error('Controller refused')));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function gitRead(cwd: string, ...args: string[]) {
  const r = await git(args, cwd, 60_000);
  requireVerified(r.ok, 'cannot verify Git objects');
  return r.stdout.trim();
}

export function localGate(state: string, id: string, projectId: string | null, url?: string | null) {
  if (!held(state, id)) return null;
  const dir = directory(state, id);
  const policyFile = join(dir, 'policy.json');
  const raw = readFileSync(policyFile, 'utf8');
  const p = policySchema.parse(JSON.parse(raw));
  const key = createPublicKey(p.publicKey);
  function current() {
    requireVerified(key.asymmetricKeyType === 'ed25519' && p.ticketId === id && p.projectId === projectId &&
      url === p.repo + '/pull/' + p.pr && Date.parse(p.expiresAt) > Date.now() &&
      unique(p.suites) && unique(p.checks.map(c => c.context)) &&
      readFileSync(policyFile, 'utf8') === raw, 'scope, policy or expiry');
  }
  current();
  async function call(op: string, input: unknown) {
    current();
    const body = JSON.stringify({ op, nonce: randomUUID(), policy: p, input });
    const envelope = z.object({ payload: name, signature: name }).strict().parse(
      JSON.parse(await exchange(join(state, 'local-verification', 'controller.sock'), body)));
    const bytes = Buffer.from(envelope.payload, 'base64');
    requireVerified(verify(null, bytes, key, Buffer.from(envelope.signature, 'base64')), 'invalid signature');
    const response = z.object({ requestDigest: z.literal(hash(body)), data: z.unknown() }).strict().parse(JSON.parse(bytes.toString()));
    current();
    return response.data;
  }
  const pending = join(dir, 'request.json');
  const intent = join(dir, 'intent.json');
  const preparing = join(dir, 'preparing');
  const controls = async (action: 'ready' | 'push' | 'prepare') => {
    const data = await call('controls', { action });
    z.object({ enforcedNoRuns: z.literal(true), authorized: z.literal(true) }).strict().parse(data);
  };
  return {
    controls,
    async land(cwd: string, grantId: string, binding: () => MergeBinding, read: () => Promise<PrEvidence>,
      prepare: (finish: (archive: string | null) => Promise<never>) => Promise<never>) {
      const snapshot = async (requestId: string) => {
        const b = binding();
        const base = 'refs/heads/' + b.base;
        await gitRead(cwd, 'fetch', '--no-tags', 'origin', base);
        const baseSha = oid.parse(await gitRead(cwd, 'rev-parse', 'FETCH_HEAD'));
        await gitRead(cwd, 'merge-base', '--is-ancestor', baseSha, b.sha);
        const tree = await gitRead(cwd, 'rev-parse', b.sha + '^{tree}');
        const remote = await gitRead(cwd, 'ls-remote', '--refs', 'origin', base, 'refs/heads/' + b.branch);
        const refs = remote.split('\n');
        requireVerified(refs.includes(baseSha + '\t' + base) && refs.includes(b.sha + '\trefs/heads/' + b.branch), 'remote drift');
        // A descendant merged or squashed onto this exact base has its own tree.
        return candidate.parse({ requestId, projectId, ticketId: id, grantId, repo: p.repo, pr: p.pr,
          headRef: b.branch, headSha: b.sha, headTree: tree, baseRef: b.base, baseSha,
          method: b.method, integratedTree: tree, policyDigest: p.policyDigest,
          environmentDigest: p.environmentDigest, suites: p.suites, expiresAt: p.expiresAt });
      };
      if (!present(pending)) {
        requireVerified(!present(intent) && !present(preparing) && binding().method !== 'rebase' &&
          (await read()).state === 'open', 'preparation requires operator review');
        await controls('prepare');
        writeFileSync(preparing, hash(raw), { flag: 'wx', flush: true });
        return prepare(async archive => {
          const request = await snapshot(randomUUID());
          requireVerified((await read()).state === 'open', 'PR changed');
          current();
          writeFileSync(pending, JSON.stringify({ request, archive }), { flag: 'wx', flush: true });
          z.literal('accepted').parse(await call('dispatch', request));
          throw new OcError('merge_unverified', 'Prepared for local verification. Await operator resume. Do not retry automatically.');
        });
      }
      requireVerified(readFileSync(preparing, 'utf8') === hash(raw), 'policy changed');
      const { request: r, archive } = z.object({ request: candidate, archive: name.nullable() }).strict()
        .parse(JSON.parse(readFileSync(pending, 'utf8')));
      const b = binding();
      requireVerified(grantId === r.grantId && b.sha === r.headSha && b.method === r.method &&
        b.base === r.baseRef && b.branch === r.headRef, 'grant drift');
      let commit: string;
      if (present(intent)) {
        requireVerified((await read()).state === 'merged', 'uncertain merge, inspect before retry');
        const saved = JSON.parse(readFileSync(intent, 'utf8'));
        verifyProof(r, saved.proof);
        requireVerified(saved.requestId === r.requestId, 'intent mismatch');
        commit = oid.parse(await call('receipt', r));
      } else {
        const evidence = await call('proof', r);
        const deadline = verifyProof(r, evidence);
        const guard = z.object({ token: name, exclusiveWriter: z.literal(true), enforcedNoRuns: z.literal(true),
          authorizedResume: z.literal(true), snapshot: checks }).strict().parse(await call('guard', r));
        verifyChecks(p, guard.snapshot);
        requireVerified(isDeepStrictEqual(r, await snapshot(r.requestId)), 'candidate drift');
        const live = await read();
        const observed = live.checkDetails ?? [];
        const reported = guard.snapshot.checks.filter(c => c.outcome !== 'absent');
        const expectedState = reported.some(c => c.outcome === 'infrastructure') ? 'failure'
          : reported.length ? 'success' : 'none';
        requireVerified(live.state === 'open' && live.ciState === expectedState &&
          observed.length === reported.length && reported.every(c => observed.some(o =>
            o.name === c.context && (c.outcome !== 'infrastructure' || c.diagnostic?.url === o.url) &&
            o.state === (c.outcome === 'success' ? 'success' : 'failure'))),
        'forge check drift');
        verifyProof(r, evidence);
        current();
        writeFileSync(intent, JSON.stringify({ requestId: r.requestId, proof: evidence }), { flag: 'wx', flush: true });
        // The controller rechecks its fence, checks and BOTH refs at execution.
        commit = oid.parse(await call('merge', { request: r, token: guard.token, deadline }));
      }
      const after = await read();
      requireVerified(after.state === 'merged' && after.mergeCommit === commit, 'forge receipt mismatch');
      await gitRead(cwd, 'fetch', '--no-tags', 'origin', 'refs/heads/' + r.baseRef);
      await gitRead(cwd, 'merge-base', '--is-ancestor', commit, 'FETCH_HEAD');
      const parents = r.method === 'merge' ? [r.baseSha, r.headSha] : [r.baseSha];
      requireVerified(await gitRead(cwd, 'show', '-s', '--format=%T %P', commit) ===
        [r.integratedTree, ...parents].join(' '), 'merged tree or parent mismatch');
      current();
      return { commit, archive };
    },
  };
}
