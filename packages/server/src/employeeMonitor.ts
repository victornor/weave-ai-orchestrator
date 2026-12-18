import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkspaceContext } from '@weave-ai/core';
import type { Employee, EmployeeDuty, EmployeeAsset } from '@weave-ai/shared';

// Only the reviewed snapshot is executable. Never interpolate a message, event or model argument.
function sample(script: string, cwd: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-s'], {
      cwd,
      detached: true,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '',
      failed = false;
    const stop = () => {
      failed = true;
      if (child.pid)
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* exited */
        }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (chunk) => {
      if (failed) return;
      output += chunk;
      if (output.length > 8192) stop();
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (failed || code !== 0) reject(new Error('Monitor failed'));
      else resolve(output.trim());
    });
    child.stdin.end(script);
  });
}
export async function measure(ctx: WorkspaceContext, e: Employee, d: EmployeeDuty, stop: AbortSignal) {
  const spec = d.spec,
    signal = AbortSignal.any([stop, AbortSignal.timeout(spec.script ? 30000 : 10000)]);
  let value: unknown;
  try {
    if (spec.script) {
      const a = ctx.db.get<EmployeeAsset>(
        'SELECT * FROM employee_assets WHERE employee_id=? AND name=? AND approved=revision',
        [e.id, spec.script],
      );
      if (!a) return { failed: true, outcome: 'Script needs review' };
      const cwd = join(ctx.paths.state, 'employee-operations', e.id);
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      value = await sample(a.content, cwd, signal);
      if (!ctx.db.get('SELECT id FROM employee_assets WHERE id=? AND approved=?', [a.id, a.revision]))
        return { failed: true, outcome: 'Script needs review' };
    } else {
      const res = await fetch(spec.probe, { method: spec.jsonPath ? 'GET' : 'HEAD', redirect: 'manual', signal });
      if (!res.ok || !spec.jsonPath) {
        await res.body?.cancel();
        return { failed: !res.ok, outcome: 'HTTP ' + res.status };
      }
      const reader = res.body!.getReader(),
        chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > 262144) {
          await reader.cancel();
          throw new Error('Large response');
        }
        chunks.push(value);
      }
      value = JSON.parse(Buffer.concat(chunks).toString());
      for (const k of spec.jsonPath.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, k)) throw new Error('Missing metric');
        value = (value as Record<string, unknown>)[k];
      }
    }
    if (!spec.compare || spec.compare === 'exit')
      return { failed: false, outcome: spec.script ? 'Script passed' : 'Field present' };
    const v = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN,
      t = spec.threshold!;
    if (!Number.isFinite(v)) throw new Error('Missing number');
    const failed = spec.compare === 'gt' ? v > t : spec.compare === 'lt' ? v < t : spec.compare === 'eq' ? v === t : v !== t;
    return { failed, outcome: 'Metric ' + v };
  } catch {
    return {
      failed: true,
      outcome: signal.aborted
        ? 'Check timed out'
        : spec.script
          ? 'Script failed or invalid metric'
          : 'Endpoint unreachable or invalid metric',
    };
  }
}
