import { expect, it } from 'vitest';
import { cancelDuty, createCore, employee, saveDuty } from '@weave-ai/core';
import { DutySpec, EmployeeProfile, type EmployeeDuty } from '@weave-ai/shared';
import { FakeRuntime } from '@weave-ai/runtime-sdk';
import { makeHarness } from '../../core/src/testing/context.js';
import { runState } from '../../core/src/runs/active.js';
import type { CoreDispatcher } from '../../core/src/runs/dispatcher.js';
import { EmployeeLoop } from '../src/employeeLoop.js';

it.each(['uninterrupted', 'pending', 'dispatched'])('delivers later duties after failure (%s)', async (restart) => {
  const h = makeHarness();
  const { ctx, db, projectId, roleId } = h;
  const runtime = new FakeRuntime();
  ctx.registries.runtimes.set('claude', runtime);
  let services = createCore(ctx);
  let loop = new EmployeeLoop(ctx, services);
  try {
    const { agent, thread } = await services.workers.ensureSession({ kind: 'human', id: 'owner' }, projectId, roleId);
    const id = agent.id;
    const now = new Date().toISOString();
    db.insert('employees', {
      id, roleId, projectId, threadId: thread.id, createdAt: now, updatedAt: now,
      profileJson: EmployeeProfile.parse({ name: 'Mira', position: 'Operations', instructions: 'Check exports' })
    });
    const e = employee(ctx, id);
    const schedule = (instruction: string, cadence = 'interval') =>
      saveDuty(ctx, e, DutySpec.parse({ cadence, minutes: 240, instruction })).id;
    const fire = async (dutyId: string, hour: number) => {
      db.update('employee_duties', dutyId, { nextAt: new Date(Date.UTC(2026, 11, 20, 18 + hour)).toISOString() });
      await loop.check(e, db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=?', [dutyId])!);
      // Only advance the schedule when the test supplies another due instant.
      db.update('employee_duties', dutyId, { nextAt: null });
    };

    const run = async () => {
      loop.tick();
      loop.tick();
      await services.dispatcher.tick();
      await (services.dispatcher as CoreDispatcher).drain();
    };
    const queue = () => db.all<{ id: string; status: string }>('SELECT id,status FROM employee_queue WHERE employee_id=? ORDER BY id', [id]);
    // Boot recovery may also wake the weaver on the shared fake runtime.
    const starts = () => runtime.inputs
      .filter(input => db.get('SELECT id FROM runs WHERE id=? AND agent_id=?', [input.runId, id]))
      .map(input => db.get<{ id: string }>(
        'SELECT q.id FROM employee_queue q JOIN wakeups w ON w.id=q.wake_id WHERE w.run_id=?', [input.runId])?.id);
    const check = schedule('Adherence');
    await fire(check, 0);
    runtime.queue.push({ exitCode: 1, error: { family: 'model_refusal', code: 'refused', message: 'refused' } });
    await run();
    expect(db.get(
      `SELECT r.status AS result, w.status AS wake, a.status AS agent
       FROM runs r JOIN wakeups w ON w.run_id=r.id JOIN agents a ON a.id=r.agent_id
       WHERE a.id=?`, [id],
    )).toEqual({ result: 'failed', wake: 'failed', agent: 'error' });
    loop.tick();
    const failed = queue()[0]!;
    expect(failed.status).toBe('failed');
    const obsolete = schedule('Obsolete');
    await fire(obsolete, 1);
    cancelDuty(ctx, obsolete);
    await fire(schedule('Morning', 'daily'), 2);
    await fire(schedule('Evening', 'daily'), 3);
    for (let i = 1; i <= 6; i++) await fire(check, i * 4);
    const pending = queue().filter(q => q.status === 'pending');
    expect(pending).toHaveLength(8);

    if (restart === 'uninterrupted') {
      const expectWaiting = () => {
        loop.tick();
        expect(queue().filter(q => q.status === 'pending')).toEqual(pending);
      };
      db.update('agents', id, { status: 'paused' });
      expectWaiting();
      db.update('agents', id, { status: 'error', ticketId: 'busy' });
      expectWaiting();
      db.update('agents', id, { ticketId: null });
      db.update('employees', id, { state: 'paused' });
      expectWaiting();
      db.update('employees', id, { state: 'active' });
      const wake = services.wake.enqueue(id, { source: 'timer', reason: 'Other work' });
      expect(wake.status).toBe('queued');
      expectWaiting();
      db.update('wakeups', wake.id, { status: 'claimed' });
      expectWaiting();
      db.update('wakeups', wake.id, { status: 'completed' });

      ctx.config.defaults.maxConcurrentRuns = 1;
      const { active } = runState(ctx);
      active.set('busy', {
        runId: 'busy', agentId: h.conductorId, startedAt: Date.now(), pid: null, cancel: async () => {},
      });
      try {
        await run();
        expect(starts()).toEqual([failed.id]);
        expect(queue()[2]?.status).toBe('dispatched');
      } finally {
        active.delete('busy');
      }
    }
    if (restart === 'dispatched') {
      loop.tick();
      expect(queue()[2]?.status).toBe('dispatched');
    }
    if (restart !== 'uninterrupted') {
      await loop.stop();
      services = createCore(ctx);
      loop = new EmployeeLoop(ctx, services);
      await services.supervisor.tick();
    }
    for (const q of pending) {
      await run();
      expect(starts().at(-1)).toBe(q.id);
    }
    await run();
    expect(starts()).toEqual([failed, ...pending].map(q => q.id));
    expect(queue().map(q => q.status)).toEqual(['failed', 'cancelled', ...pending.map(() => 'unverified')]);
  } finally {
    await loop.stop();
    await services.dispatcher.stop();
    h.cleanup();
  }
});
