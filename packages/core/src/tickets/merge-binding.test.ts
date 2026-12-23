import { expect, it } from 'vitest';
import { mergeCopy, verifyPr } from './merge-binding.js';

const project = { gitUrl: 'git@github.com:acme/api.git', landingBranch: 'edge', defaultBranch: 'main', policies: { mergeMethod: 'merge' } };
const url = 'https://github.com/acme/api/pull/751';
const sha = 'a'.repeat(40);
const state = { url, baseRefName: 'edge', headRefName: 'worker', headSha: sha, state: 'open' as const, isCrossRepository: false };
const task = { landingBranch: null };

it('binds inherited edge and refuses main even at the same revision', () => {
  const binding = verifyPr(project, task, url, 'worker', sha, state);
  expect(mergeCopy(binding)).toEqual({ label: 'Land on edge', context: `Work product: ${url}\nworker@${sha} → edge (merge method: merge)` });
  for (const diff of [{ baseRefName: 'main' }, { headRefName: 'edge' }, { headSha: '' }, { isCrossRepository: true }, { url: '' }]) {
    expect(() => verifyPr(project, task, url, 'worker', sha, { ...state, ...diff }, binding)).toThrow();
  }
  expect(() => verifyPr({ ...project, gitUrl: 'https://github.com/other/api' }, task, url, 'worker', sha, state)).toThrow();
});

it('binds explicit edge to main to merge commit policy', () => {
  const ticket = { landingBranch: 'main' };
  const actual = { ...state, baseRefName: 'main', headRefName: 'edge' };
  const binding = verifyPr(project, ticket, url, 'edge', sha, actual);
  expect(binding).toEqual({ url, branch: 'edge', base: 'main', sha, method: 'merge' });
  expect(() => verifyPr(project, ticket, url, 'edge', sha, actual, binding, 'squash')).toThrow();
});
