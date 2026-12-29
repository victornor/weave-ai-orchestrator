import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OcError } from '@weave-ai/shared';

export interface CurationWorkPath {
  linkPath: string;
  targetPath: string;
  created: boolean;
  repaired: boolean;
}

/**
 * VS-1134: expose the project's primary clone as the read-only `work/` path a no-worktree curation
 * worker's contract names. A symlink rather than a worktree or copy: the freshness gate already
 * verifies this one clone current on every curation turn, and there is no branch to commit onto.
 */
export function ensureCurationWorkPath(home: string, clonePath: string): CurationWorkPath {
  const linkPath = join(home, 'work');
  const target = resolve(clonePath);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new OcError('unavailable', `curation work path could not be established: the primary clone ${target} is missing or not a directory`);
  }
  mkdirSync(home, { recursive: true });
  let created = false;
  let repaired = false;
  let existing: ReturnType<typeof lstatSync> | null = null;
  try { existing = lstatSync(linkPath); } catch { existing = null; }
  if (existing && existing.isSymbolicLink()) {
    const current = resolve(home, readlinkSync(linkPath));
    if (current !== target) {
      unlinkSync(linkPath);
      symlinkSync(target, linkPath);
      repaired = true;
    }
  } else if (existing) {
    throw new OcError('unavailable', `curation work path ${linkPath} already exists and is not a symlink to the primary clone ${target}`);
  } else {
    symlinkSync(target, linkPath);
    created = true;
  }
  let resolvedLink: string;
  try { resolvedLink = realpathSync(linkPath); } catch (e) {
    throw new OcError('unavailable', `curation work path ${linkPath} could not be resolved: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (resolvedLink !== realpathSync(target) || !statSync(linkPath).isDirectory()) {
    throw new OcError('unavailable', `curation work path ${linkPath} does not resolve to the primary clone ${target}`);
  }
  return { linkPath, targetPath: target, created, repaired };
}
