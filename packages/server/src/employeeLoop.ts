import { TelegramClient } from '@weave-ai/channel-telegram';
import { employeeActivity, nextDuty, type CoreServices, type WorkspaceContext } from '@weave-ai/core';
import { nowIso } from '@weave-ai/db';
import type { Employee, EmployeeDuty } from '@weave-ai/shared';

export const botSecret = (id: string) => 'WEAVE_EMPLOYEE_TELEGRAM_' + id;
type Message = {
  from?: { id: number; is_bot?: boolean };
  chat: { id: number; type?: string };
  text?: string;
  entities?: { type: string; offset: number; length: number }[];
  message_thread_id?: number;
  sender_chat?: unknown;
  forward_origin?: unknown;
  via_bot?: unknown;
  reply_to_message?: { from?: { id: number; is_bot?: boolean } };
};
export function addressed(e: Employee, m: Message) {
  if (
    !m.text ||
    !m.from ||
    m.from.is_bot ||
    String(m.from.id) !== e.profile.owner ||
    m.sender_chat ||
    m.forward_origin ||
    m.via_bot
  )
    return false;
  if (m.chat.type === 'private') return String(m.chat.id) === e.profile.owner;
  if (!['group', 'supergroup'].includes(m.chat.type ?? '') || String(m.chat.id) !== e.profile.group) return false;
  const reply = m.reply_to_message?.from;
  if (reply?.is_bot && String(reply.id) !== e.botId) return false;
  const mentions = (m.entities ?? [])
    .filter((x) => x.type === 'mention' || x.type === 'bot_command')
    .map(
      (x) =>
        m
          .text!.slice(x.offset, x.offset + x.length)
          .toLowerCase()
          .split('@')[1],
    )
    .filter(Boolean);
  if (mentions.length) return mentions.every((name) => name === e.username?.toLowerCase());
  return !!reply?.is_bot && String(reply.id) === e.botId;
}
type Delivery = { id: string; chat: string; topic: number | null; body: string; attempts: number };
export class EmployeeLoop {
  private timer?: NodeJS.Timeout;
  private work = new Map<string, Promise<void>>();
  private stopSignal = new AbortController();
  constructor(
    private ctx: WorkspaceContext,
    private services: CoreServices,
  ) {}
  start() {
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        this.ctx.log('channel').warn('Employee refresh failed. Will retry.');
      }
    }, 3000);
    this.timer.unref();
    this.tick();
  }
  async stop() {
    clearInterval(this.timer);
    this.stopSignal.abort();
    await Promise.allSettled(this.work.values());
  }
  private once(key: string, fn: () => Promise<void>) {
    if (this.work.has(key)) return;
    this.work.set(
      key,
      fn()
        .catch(() => this.ctx.log('channel').warn({ key }, 'Employee cycle failed. Will retry.'))
        .finally(() => this.work.delete(key)),
    );
  }
  private current(e: Employee) {
    return (
      !this.stopSignal.signal.aborted &&
      !!this.ctx.db.get(
        "SELECT id FROM employees WHERE id=? AND updated_at=? AND state='active' AND EXISTS (SELECT 1 FROM workspaces WHERE id=? AND status='active')",
        [e.id, e.updatedAt, this.ctx.workspaceId],
      )
    );
  }
  tick() {
    const { db } = this.ctx;
    if (
      this.stopSignal.signal.aborted ||
      !db.get("SELECT id FROM workspaces WHERE id=? AND status='active'", [this.ctx.workspaceId])
    )
      return;
    for (const e of db.all<Employee>(
      "SELECT e.* FROM employees e JOIN roles r ON r.id=e.role_id WHERE e.state='active' AND r.status='active'",
    )) {
      for (const d of db.all<EmployeeDuty>('SELECT * FROM employee_duties WHERE employee_id=? AND next_at<=?', [
        e.id,
        nowIso(),
      ]))
        this.once(d.id, () => this.check(e, d));
      this.once('tickets' + e.id, () => this.followTickets(e));
      if (!e.botId) continue;
      const token = this.services.secrets.value(botSecret(e.id));
      if (!token) {
        db.update('employees', e.id, { error: 'Bot token missing' });
        continue;
      }
      const client = new TelegramClient({ botToken: token });
      this.once('in' + e.id, () => this.receive(e, client));
      this.once('out' + e.id, () => this.send(e, client));
    }
  }
  private async followTickets(e: Employee) {
    const { db } = this.ctx;
    const changes = db.all<{ id: string; identifier: string; status: string; title: string }>(
      `
    SELECT t.id,t.identifier,t.status,t.title FROM tickets t
    LEFT JOIN employee_ticket_updates u ON u.ticket_id=t.id AND u.employee_id=?
    WHERE t.project_id=? AND (t.worker_id=? OR t.created_by_id=? OR t.assignee_role_id=?)
    AND (u.status IS NULL OR u.status!=t.status)`,
      [e.id, e.projectId, e.id, e.id, e.roleId],
    );
    for (const t of changes) {
      if (!this.current(e)) return;
      if (
        t.status === 'done' &&
        (this.services.workers.get(e.id).ticketId || this.services.workers.get(e.id).status !== 'active')
      )
        continue;
      const note = t.identifier + ' · ' + t.status.replaceAll('_', ' ') + ' · ' + t.title;
      if (t.status === 'done') {
        const wake = this.services.wake.enqueue(e.id, {
          source: 'system',
          reason: 'Verify ticket outcome',
          idempotencyKey: 'verify:' + t.id,
          payload: {
            threadId: e.threadId,
            employeeTask:
              'Review ' +
              t.identifier +
              ' after completion. Check delivery evidence and verify the outcome read-only. Report any missing deployment or verification separately from ticket completion.',
          },
        });
        if (wake.status === 'skipped') continue;
      }
      if (['proposed', 'blocked', 'in_review', 'done', 'cancelled'].includes(t.status)) {
        await this.services.threads.outbound({ kind: 'system', id: null }, e.threadId, note);
      }
      employeeActivity(this.ctx, e.id, note);
      db.run('INSERT OR REPLACE INTO employee_ticket_updates(employee_id,ticket_id,status) VALUES(?,?,?)', [
        e.id,
        t.id,
        t.status,
      ]);
    }
  }
  async check(e: Employee, d: EmployeeDuty) {
    const { db } = this.ctx;
    let wakeId: string | null = null;
    let outcome = 'Queued',
      health: string | null = null;
    if (d.spec.probe) {
      try {
        const res = await fetch(d.spec.probe, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.any([this.stopSignal.signal, AbortSignal.timeout(10000)]),
        });
        health = res.ok ? 'healthy' : 'failed';
        outcome = 'HTTP ' + res.status;
      } catch {
        health = 'failed';
        outcome = 'Endpoint unreachable';
      }
      if (!this.current(e) || !db.get('SELECT id FROM employee_duties WHERE id=? AND next_at=?', [d.id, d.nextAt])) return;
      if (health !== d.health && (health === 'failed' || d.health === 'failed')) {
        const text = (health === 'failed' ? 'Alert' : 'Recovered') + ' · ' + d.spec.instruction + ' — ' + outcome;
        await this.services.threads.outbound({ kind: 'system', id: null }, e.threadId, text);
        employeeActivity(this.ctx, e.id, text);
      }
    } else {
      const a = this.services.workers.get(e.id);
      // Never inject routine work into an active implementation or interrupt a conversation.
      if (
        a.ticketId ||
        a.status !== 'active' ||
        db.get(
          "SELECT id FROM wakeups WHERE agent_id=? AND (status='claimed' OR (status='queued' AND (not_before IS NULL OR not_before<=?)))",
          [e.id, nowIso()],
        )
      )
        return;
      const w = this.services.wake.enqueue(e.id, {
        source: 'timer',
        reason: 'Employee responsibility',
        idempotencyKey: 'duty:' + d.id + ':' + d.nextAt,
        payload: { threadId: e.threadId, employeeTask: d.spec.instruction, dutyId: d.id },
      });
      if (w.status === 'skipped') return;
      wakeId = w.id;
      employeeActivity(this.ctx, e.id, 'Queued · ' + d.spec.instruction.slice(0, 120));
    }
    db.update('employee_duties', d.id, {
      lastAt: nowIso(),
      wakeId,
      outcome,
      health,
      nextAt: d.spec.enabled ? nextDuty(d.spec, e.profile.timezone) : null,
    });
  }
  private async receive(e: Employee, client: TelegramClient) {
    const { db } = this.ctx;
    try {
      const updates = await client.getUpdates(e.cursor ?? 0, 15, this.stopSignal.signal);
      if (!this.current(e)) return;
      if (e.error) db.update('employees', e.id, { error: null });
      for (const u of updates) {
        if (!this.current(e)) return;
        const m = u.message as Message | undefined;
        if (m && addressed(e, m)) {
          const a = this.services.workers.get(e.id);
          if (a.status === 'paused') return;
          const key = 'telegram:' + e.botId + ':' + u.update_id;
          const text = (m.chat.type === 'private' ? '' : '[Group reply · keep private details out] ') + m.text;
          const msg = await this.services.threads.inbound({ kind: 'human', id: e.profile.owner }, e.threadId, text, {
            idempotencyKey: key,
            externalMessageId: key,
          });
          db.run('INSERT OR IGNORE INTO employee_inbound(id,chat,topic) VALUES(?,?,?)', [
            msg.id,
            String(m.chat.id),
            m.message_thread_id ?? null,
          ]);
        }
        db.update('employees', e.id, { cursor: u.update_id + 1 });
      }
    } catch {
      if (this.current(e))
        db.update('employees', e.id, {
          error: 'Telegram unavailable. Check the token and ensure only one poller uses this bot.',
        });
    }
  }
  private async send(e: Employee, client: TelegramClient) {
    const { db } = this.ctx;
    const row = db.get<Delivery>('SELECT * FROM employee_delivery WHERE employee_id=? AND next_at<=? ORDER BY id LIMIT 1', [
      e.id,
      nowIso(),
    ]);
    if (!row || ![e.profile.owner, e.profile.group].includes(row.chat)) return;
    try {
      await client.call(
        'sendMessage',
        { chat_id: row.chat, text: row.body, ...(row.topic ? { message_thread_id: row.topic } : {}) },
        { signal: this.stopSignal.signal },
      );
      db.update('employee_delivery', row.id, { sentAt: nowIso(), nextAt: null });
    } catch {
      if (!this.current(e)) return;
      const attempts = row.attempts + 1;
      if (attempts === 5)
        employeeActivity(this.ctx, e.id, 'Telegram delivery failed. Check bot access and start a private chat.');
      db.update('employee_delivery', row.id, {
        attempts,
        nextAt: new Date(Date.now() + Math.min(3600, 2 ** attempts) * 1000).toISOString(),
      });
    }
  }
}
