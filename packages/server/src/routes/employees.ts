import { randomBytes, createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { newId, nowIso } from '@weave-ai/db';
import {
  effectiveMcpServers,
  decideTicket,
  assertKnownTimezone,
  employee,
  employeeView,
  employeeActivity,
  saveDuty,
  nextDuty,
  watchTicket,
  employeeAsset,
  eventDuty,
  cancelDuty,
} from '@weave-ai/core';
import {
  ModelSettingSchema,
  DutySpec,
  EmployeeProfile,
  RoleSpecSchema,
  OcError,
  type Employee,
  type EmployeeDuty,
} from '@weave-ai/shared';
import { TelegramClient } from '@weave-ai/channel-telegram';
import { body } from '../http.js';
import type { AppEnv } from '../types.js';
import { resolveTelegramToken } from '../channels.js';
import { botSecret } from '../employeeLoop.js';

const settings = z.object({
  profile: EmployeeProfile,
  employeeModel: ModelSettingSchema.pick({ runtime: true, model: true, effort: true }).strict().nullish(),
  mcpServers: z.array(z.string()).optional(),
  token: z.string().trim().optional(),
  disconnect: z.boolean().optional(),
  workerModelId: z.string().nullable().optional(),
  projectId: z.string().optional(),
});
export function employeeRoutes() {
  const app = new Hono<AppEnv>();
  app.get('/', (c) => {
    const { ctx, services } = c.get('ws');
    return c.json(
      ctx.db
        .all<Employee>("SELECT * FROM employees WHERE state!='retired' ORDER BY created_at")
        .map((e) => employeeView(ctx, services, e)),
    );
  });
  app.post('/:id/settings', async (c) => {
    const { ctx, services: s } = c.get('ws'),
      actor = c.get('actor'),
      db = ctx.db;
    const { profile, employeeModel, mcpServers, token, disconnect, projectId, workerModelId } = await body(c, settings);
    const old = c.req.param('id') === 'new' ? null : employee(ctx, c.req.param('id'));
    if (old?.state === 'retired') throw new OcError('conflict', 'Employee has retired');
    assertKnownTimezone(profile.timezone);
    if (employeeModel && (workerModelId || !ctx.registries.runtimes.has(employeeModel.runtime))) {
      throw new OcError('validation', 'Choose one registered runtime or a worker preset.');
    }
    if (token && disconnect) throw new OcError('validation', 'Choose a replacement token or disconnect the bot.');
    if (mcpServers?.some((name) => !Object.hasOwn(effectiveMcpServers(ctx), name)))
      throw new OcError('validation', 'Unknown MCP server');
    if (old && s.workers.get(old.id).ticketId)
      throw new OcError('conflict', 'Finish the current ticket before changing employee permissions or settings.');
    const project = s.projects.get(old?.projectId ?? projectId ?? '');
    let botId = disconnect ? null : (old?.botId ?? null),
      username = disconnect ? null : (old?.username ?? null);
    if (token) {
      if (!/^\d+:[\w-]+$/.test(token)) throw new OcError('validation', 'Invalid Telegram token');
      try {
        const me = await new TelegramClient({ botToken: token }).getMe();
        botId = String(me.id);
        username = me.username ?? null;
      } catch {
        throw new OcError('validation', 'Telegram could not verify this bot. Check the token and connection.');
      }
      if (
        resolveTelegramToken(ctx, s.secrets)?.token?.split(':')[0] === botId ||
        db.get('SELECT id FROM employees WHERE bot_id=? AND id!=?', [botId, old?.id ?? ''])
      )
        throw new OcError('conflict', 'This bot is already connected. Use a dedicated bot.');
    }
    if (botId && !profile.owner) throw new OcError('validation', 'Enter your numeric Telegram user ID');
    if (workerModelId && !s.models.get().workerOptions?.some((o) => o.id === workerModelId && o.runtime))
      throw new OcError('validation', 'Choose a configured model');
    const now = nowIso();
    let id: string;
    if (!old) {
      const { role } = await s.roles.hire(
        actor,
        RoleSpecSchema.parse({
          id: 'employee-' + newId().toLowerCase(),
          name: profile.name,
          title: profile.position,
          project: project.slug,
          mcpServers,
          charterSummary: profile.position,
          scope: 'Standing employee for ' + project.slug,
          createdBy: 'human',
        }),
        { autoActivate: true },
      );
      const { agent, thread } = await s.workers.ensureSession(actor, project.id, role.id, workerModelId ?? null);
      id = agent.id;
      db.insert('employees', {
        id,
        roleId: role.id,
        threadId: thread.id,
        projectId: project.id,
        profileJson: profile,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      id = old.id;
      const current = s.workers.get(id);
      if (
        workerModelId !== undefined &&
        (workerModelId !== current.workerModelId || (current.employeeModel && !employeeModel))
      )
        await s.workers.setSessionOption(actor, id, workerModelId);
      if (
        old.profile.name !== profile.name ||
        old.profile.position !== profile.position ||
        (mcpServers && JSON.stringify(mcpServers) !== JSON.stringify(s.roles.get(old.roleId).mcpServers))
      )
        await s.roles.update(
          actor,
          old.roleId,
          {
            ...(mcpServers ? { mcpServers } : {}),
            name: profile.name,
            title: profile.position,
            charterSummary: profile.position,
          },
          'Employee profile changed',
        );
      if (old.profile.timezone !== profile.timezone)
        for (const d of db.all<EmployeeDuty>('SELECT * FROM employee_duties WHERE employee_id=? AND next_at IS NOT NULL', [
          id,
        ]))
          db.update('employee_duties', d.id, { nextAt: nextDuty(d.spec, profile.timezone) });
    }
    if (token) s.secrets.put(actor, { name: botSecret(id) }, token);
    else if (disconnect) s.secrets.clear(actor, botSecret(id));
    if (old && (old.botId !== botId || old.profile.owner !== profile.owner || old.profile.group !== profile.group))
      db.run('DELETE FROM employee_delivery WHERE employee_id=? AND sent_at IS NULL', [id]);
    if (
      old &&
      (old.botId !== botId ||
        old.profile.owner !== profile.owner ||
        old.profile.group !== profile.group ||
        old.profile.tickets !== profile.tickets)
    )
      db.run(
        "UPDATE employee_ticket_proposals SET state='cancelled', decided_at=? WHERE employee_id=? AND state='pending'",
        [nowIso(), id],
      );
    db.update('employees', id, {
      profileJson: profile,
      updatedAt: nowIso(),
      botId,
      username,
      error: null,
      cursor: old?.botId === botId ? old.cursor : null,
    });
    db.update('agents', id, {
      name: profile.name,
      ...(employeeModel
        ? { employeeModelJson: employeeModel, runtimeId: employeeModel.runtime, workerModelId: null }
        : employeeModel === null || workerModelId !== undefined
          ? { employeeModelJson: null }
          : {}),
    });
    employeeActivity(ctx, id, old ? 'Updated profile' : 'Hired as ' + profile.position);
    const e = employee(ctx, id);
    if (!old)
      s.wake.enqueue(id, {
        source: 'system',
        reason: 'Onboarding',
        payload: {
          threadId: e.threadId,
          employeeTask:
            'Introduce yourself. Inspect the assigned project and available interfaces read-only. The Services registry is optional. If services_list is present, check it for relevant services. Report what you verified, access gaps and proposed duties. Do not modify systems.',
        },
      });
    return c.json(employeeView(ctx, s, e));
  });
  app.post('/:id/duties', async (c) => {
    const { ctx } = c.get('ws'),
      e = employee(ctx, c.req.param('id'));
    const { id, spec } = await body(c, z.object({ id: z.string().optional(), spec: DutySpec }));
    return c.json(saveDuty(ctx, e, spec, id));
  });
  app.post('/:id/duties/:duty/:action', (c) => {
    const { ctx } = c.get('ws'),
      e = employee(ctx, c.req.param('id'));
    const id = c.req.param('duty'),
      action = c.req.param('action');
    if (!ctx.db.get('SELECT id FROM employee_duties WHERE id=? AND employee_id=?', [id, e.id]))
      throw new OcError('not_found', 'Unknown duty');
    if (action === 'remove') {
      cancelDuty(ctx, id);
      ctx.db.run('DELETE FROM employee_duties WHERE id=?', [id]);
    } else if (action === 'key') {
      const d = ctx.db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=?', [id])!;
      if (d.spec.cadence !== 'webhook') throw new OcError('validation', 'Choose a webhook');
      const key = randomBytes(32).toString('hex');
      ctx.db.run('INSERT OR REPLACE INTO employee_hooks(id,digest) VALUES(?,?)', [
        id,
        createHash('sha256').update(key).digest('hex'),
      ]);
      employeeActivity(ctx, e.id, 'Issued webhook credential');
      return c.json({ key });
    } else if (action === 'run') {
      const d = ctx.db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=?', [id])!;
      if (eventDuty(d.spec) || !d.spec.enabled) throw new OcError('validation', 'Choose an enabled scheduled duty');
      ctx.db.update('employee_duties', id, { nextAt: nowIso(), revision: newId() });
    } else throw new OcError('validation', 'Unknown action');
    employeeActivity(ctx, e.id, action === 'remove' ? 'Removed responsibility' : 'Requested a check', { id });
    return c.json({ ok: true });
  });
  app.post('/:id/proposals/:proposal', async (c) => {
    const { ctx, services } = c.get('ws');
    const { decision } = await body(c, z.object({ decision: z.enum(['approve', 'decline']) }));
    return c.json(
      decideTicket(ctx, services, c.get('actor'), c.req.param('id'), c.req.param('proposal'), decision === 'approve'),
    );
  });
  app.post('/:id/watch', async (c) => {
    const { ctx } = c.get('ws'),
      e = employee(ctx, c.req.param('id'));
    const i = await body(c, z.object({ ticketId: z.string(), watch: z.boolean().default(true) }));
    return c.json(watchTicket(ctx, e, i.ticketId, i.watch));
  });
  app.post('/:id/assets', async (c) => {
    const { ctx } = c.get('ws'),
      e = employee(ctx, c.req.param('id'));
    const i = await body(
      c,
      z.object({
        name: z.string(),
        content: z.string().max(65536).optional(),
        approve: z.boolean().optional(),
        revision: z.string().optional(),
      }),
    );
    const a = employeeAsset(ctx, e, i.name, i.content);
    if (i.approve !== undefined) {
      if (!a.name.startsWith('scripts/') || i.revision !== a.revision || i.content !== undefined)
        throw new OcError('conflict', 'Review the current script first');
      ctx.db.update('employee_assets', a.id, { approved: i.approve ? a.revision : null });
      employeeActivity(ctx, e.id, (i.approve ? 'Approved ' : 'Revoked ') + a.name, { revision: a.revision });
    }
    return c.json(employeeAsset(ctx, e, i.name));
  });
  app.post('/:id/state', async (c) => {
    const { ctx, services: s } = c.get('ws'),
      actor = c.get('actor');
    const { state } = await body(c, z.object({ state: z.enum(['active', 'paused', 'retired']) }));
    const e = employee(ctx, c.req.param('id'));
    if (e.state === 'retired') throw new OcError('conflict', 'Employee has retired');
    if (state === 'retired') {
      if (s.workers.get(e.id).ticketId) throw new OcError('conflict', 'Finish the current ticket before retiring');
      ctx.db.update('employees', e.id, { state, updatedAt: nowIso(), username: null, botId: null });
      await s.workers.cancel(actor, e.id, 'Employee retired');
      await s.roles.retire(actor, e.roleId, 'Employee retired');
      s.secrets.clear(actor, botSecret(e.id));
    } else if (state === 'paused') {
      s.workers.pause(actor, e.id, 'Employee paused');
      ctx.db.update('employees', e.id, { state, updatedAt: nowIso() });
      const run = ctx.db.get<{ id: string }>("SELECT id FROM runs WHERE agent_id=? AND status='running'", [e.id]);
      if (run) await s.runs.cancel(actor, run.id, 'interrupt');
    } else {
      s.workers.resume(actor, e.id);
      ctx.db.update('employees', e.id, { state, updatedAt: nowIso() });
    }
    employeeActivity(ctx, e.id, 'Employee ' + state);
    return c.json({ state });
  });
  return app;
}
