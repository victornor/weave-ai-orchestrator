import { expect, it } from 'vitest';
import { verifyChecks } from './local-verification.js';

it('requires proven optional infrastructure gaps and preserves unrelated checks', () => {
  const identity = { context: 'build', producer: 'app' };
  const other = { context: 'lint', producer: 'app' };
  const policy = {
    projectId: 'p', ticketId: 't', repo: 'https://example.com/o/r', pr: 1, publicKey: 'unused',
    expiresAt: '', policyDigest: '', environmentDigest: '', suites: ['suite'] as [string],
    checks: [{ ...identity, allow: 'infrastructure' as const }, { ...other, allow: 'none' as const }] as
      Parameters<typeof verifyChecks>[0]['checks'],
  };
  const gap = { ...identity, required: false, outcome: 'infrastructure', diagnostic: {
    runId: '123', url: 'https://example.com/o/r/runs/123', attempt: 1, logDigest: 'a'.repeat(64), infrastructureOnly: true,
  } };
  const green = { ...other, required: true, outcome: 'success' };
  const snapshot = { complete: true, reviewsSatisfied: true, protectionsSatisfied: true, checks: [gap, green] };
  expect(() => verifyChecks(policy, snapshot)).not.toThrow();
  for (const checks of [[gap], [gap, gap], [{ ...gap, required: true }, green],
    [{ ...gap, diagnostic: undefined }, green], [{ ...gap, producer: 'wrong' }, green],
    [gap, { ...green, outcome: 'failure' }], [gap, { ...green, outcome: 'pending' }]]) {
    expect(() => verifyChecks(policy, { ...snapshot, checks })).toThrow();
  }
  for (const flag of ['complete','reviewsSatisfied','protectionsSatisfied']) {
    expect(() => verifyChecks(policy, { ...snapshot, [flag]: false })).toThrow();
  }
});
