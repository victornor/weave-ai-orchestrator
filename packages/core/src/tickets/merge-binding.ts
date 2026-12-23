import { landingBranchOf, MERGE_METHODS, OcError, type Project, type Ticket } from '@weave-ai/shared';
import type { ForgeAdapter } from '@weave-ai/plugin-sdk';

export type PrEvidence = Awaited<ReturnType<ForgeAdapter['prState']>>;
export interface MergeBinding {
  url: string;
  base: string;
  branch: string;
  sha: string;
  method: string;
}

export class MergeDrift extends OcError {
  constructor(reason: string) {
    super('merge_unverified', reason + '. Verify the pull request and obtain fresh approval.');
  }
}

export function verifyPr(
  project: Pick<Project, 'gitUrl' | 'defaultBranch' | 'landingBranch' | 'policies'>,
  ticket: Pick<Ticket, 'landingBranch'>, url: string, branch: string, sha: string,
  state: PrEvidence, approved?: MergeBinding, requestedMethod?: string,
): MergeBinding {
  const base = landingBranchOf(project, ticket);
  const method = String(project.policies?.mergeMethod ?? 'squash');
  const repo = project.gitUrl?.replace(/^git@([^:]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://').replace(/\/?$/, '').replace(/\.git$/, '');
  const match = /^(https:\/\/[^/@?#]+\/[^/?#]+\/[^/?#]+)\/pull\/[1-9]\d*$/.exec(url);
  if (!match || match[1]?.toLowerCase() !== repo?.toLowerCase() || state.url !== url || state.isCrossRepository !== false) {
    throw new MergeDrift('Cannot verify same-repository PR ' + url);
  }
  if (!branch || !base || state.baseRefName !== base || state.headRefName !== branch ||
      !/^[0-9a-f]{40}$/.test(sha) || state.headSha !== sha || state.state === 'closed' || state.isDraft) {
    throw new MergeDrift(`Expected ${branch}@${sha} → ${base}, observed ${state.headRefName}@${state.headSha} → ${state.baseRefName} (${state.state})`);
  }
  const binding = { url, base, branch, sha, method };
  if (!MERGE_METHODS.some(m => m === method) || (requestedMethod && requestedMethod !== method) ||
      (approved && Object.keys(binding).some(k => approved[k as keyof MergeBinding] !== binding[k as keyof MergeBinding]))) {
    throw new MergeDrift(`PR or merge policy differs from approval for ${url} (${method})`);
  }
  return binding;
}

export function mergeCopy(b: MergeBinding) {
  return { label: 'Land on ' + b.base, context: `Work product: ${b.url}\n${b.branch}@${b.sha} → ${b.base} (merge method: ${b.method})` };
}
