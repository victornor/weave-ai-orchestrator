import { TelegramClient, isParseError, toMarkdownV2, type TelegramCall, type MappedError } from '@weave-ai/channel-telegram';
import { measure } from './employeeMonitor.js';
import {
  decideTicket,
  flattenWakes,
  queueAssignment,
  dispatchEmployee,
  employeeActivity,
  nextDuty,
  type CoreServices,
  type WorkspaceContext,
} from '@weave-ai/core';
import { nowIso, newId } from '@weave-ai/db';
import type { EmployeeIncident, Employee, EmployeeDuty, Wakeup } from '@weave-ai/shared';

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
  reply_to_message?: { message_id?: number; from?: { id: number; is_bot?: boolean } };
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
export function ticketAnswer(text: string): boolean | null {
  const answer = text
    .trim()
    .toLowerCase()
    .replace(/[,!.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(?:no|no thanks|decline|reject|do not file|don't file|cancel)$/.test(answer)) return false;
  if (/^(?:yes|yeah|sure|approved?|i approve|go ahead|yes please|yes go ahead)$/.test(answer)) return true;
  return /^(?:(?:yes|yeah|sure|please) )*(?:go ahead (?:and )?)?file (?:it|(?:a|the|this|that) ticket)$/.test(answer)
    ? true
    : null;
}
type Delivery = {
  proposalId: string | null;
  attachmentId: string | null;
  asDocument: number;
  id: string;
  chat: string;
  topic: number | null;
  body: string;
  attempts: number;
};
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
      this.landings(e);
      this.once('escalate' + e.id, () => this.escalate(e));
      dispatchEmployee(this.ctx, this.services, e);
      this.once('tickets' + e.id, () => this.followTickets(e));
      if (!e.botId) continue;
      const token = this.services.secrets.value(botSecret(e.id));
      if (!token) {
        db.update('employees', e.id, { error: 'Bot token missing' });
        continue;
      }
      const client = new TelegramClient({ botToken: token });
      this.once('typing' + e.id, () => this.typing(e, client));
      this.once('in' + e.id, () => this.receive(e, client));
      this.once('out' + e.id, () => this.send(e, client));
    }
  }
  // Start immediately, then refresh from the existing three-second loop. The
  // running/claimed join also covers a missed event without a per-chat timer.
  onRunStarted(runId: string) {
    this.once('startTyping' + runId, async () => {
      const e = this.ctx.db.get<Employee>(
        `SELECT e.* FROM employees e JOIN runs r ON r.agent_id=e.id
         WHERE r.id=? AND e.state='active' AND e.bot_id IS NOT NULL`,
        [runId],
      );
      if (!e || !this.current(e)) return;
      const token = this.services.secrets.value(botSecret(e.id));
      if (token) this.once('typing' + e.id, () => this.typing(e, new TelegramClient({ botToken: token })));
    });
  }
  private async typing(e: Employee, client: TelegramClient) {
    const { db } = this.ctx;
    const wakes = db.all<Wakeup>(
      `SELECT w.* FROM wakeups w JOIN runs r ON r.id=w.run_id
       WHERE w.agent_id=? AND w.status='claimed' AND r.status='running'`,
      [e.id],
    );
    // Never broadcast activity from a dashboard, scheduled or mixed-chat turn.
    const messages = flattenWakes(wakes).filter((w) => w.source === 'human_message');
    let target: { chat: string; topic: number | null } | undefined;
    for (const { payload } of messages) {
      if (payload.threadId !== e.threadId || typeof payload.messageId !== 'string') return;
      const route = db.get<{ chat: string; topic: number | null }>('SELECT chat,topic FROM employee_inbound WHERE id=?', [
        payload.messageId,
      ]);
      if (!route || ![e.profile.owner, e.profile.group].includes(route.chat)) return;
      if (target && (target.chat !== route.chat || target.topic !== route.topic)) return;
      target = route;
    }
    if (!target) return;
    await client
      .call(
        'sendChatAction',
        {
          chat_id: target.chat,
          action: 'typing',
          ...(target.topic === null ? {} : { message_thread_id: target.topic }),
        },
        { signal: this.stopSignal.signal, timeoutMs: 2500 },
      )
      .catch(() => undefined);
  }
  private async followTickets(e: Employee) {
    const { db } = this.ctx;
    const changes = db.all<{ id: string; identifier: string; status: string; title: string }>(
      `
    SELECT t.id,t.identifier,t.status,t.title FROM tickets t
    LEFT JOIN employee_ticket_updates u ON u.ticket_id=t.id AND u.employee_id=?
    WHERE t.project_id=? AND (t.worker_id=? OR t.created_by_id=? OR t.assignee_role_id=? OR t.id IN (SELECT ticket_id FROM employee_watches WHERE employee_id=?))
    AND (u.status IS NULL OR u.status!=t.status)`,
      [e.id, e.projectId, e.id, e.id, e.roleId, e.id],
    );
    for (const t of changes) {
      if (!this.current(e)) return;
      const note = t.identifier + ' · ' + t.status.replaceAll('_', ' ') + ' · ' + t.title;
      if (t.status === 'done') {
        queueAssignment(
          this.ctx,
          e,
          'verify:' + t.id,
          'Check delivery evidence for ' +
            t.identifier +
            ' read-only. Report missing deployment or verification. Completion alone never authorizes deployment.',
        );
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
  private landings(e: Employee) {
    const { db } = this.ctx;
    for (const d of db.all<EmployeeDuty>(
      "SELECT * FROM employee_duties WHERE employee_id=? AND json_extract(spec_json,'$.cadence')='landing' AND json_extract(spec_json,'$.enabled')=1",
      [e.id],
    )) {
      const rows = db.all<{ identifier: string; id: string; sha: string }>(
        `SELECT id,identifier,json_extract(delivery_json,'$.mergeCommit') sha FROM tickets t
        WHERE project_id=? AND status='done' AND completed_at>=? AND json_extract(delivery_json,'$.merged')=1
        AND (?=0 OR created_by_id=? OR id IN (SELECT ticket_id FROM employee_watches WHERE employee_id=?))
        AND NOT EXISTS(SELECT 1 FROM employee_queue q WHERE q.employee_id=? AND q.event_key='land:'||?||':'||t.id||':'||json_extract(t.delivery_json,'$.mergeCommit'))`,
        [e.projectId, d.since ?? e.createdAt, d.spec.watchedOnly ? 1 : 0, e.id, e.id, e.id, d.id],
      );
      for (const t of rows)
        if (typeof t.sha === 'string' && /^[a-f0-9]{7,64}$/i.test(t.sha)) {
          queueAssignment(
            this.ctx,
            e,
            'land:' + d.id + ':' + t.id + ':' + t.sha,
            d.spec.instruction +
              '\nRecorded landing ' +
              t.identifier +
              ' at ' +
              t.sha +
              '. Verify the target branch, revision and existing deployment before acting. Follow owner authorization only. Check health and report evidence.',
            d.id,
          );
        }
    }
  }
  private async escalate(e: Employee) {
    const { db } = this.ctx;
    for (const i of db.all<EmployeeIncident & { delay: number }>(
      `SELECT i.*,json_extract(d.spec_json,'$.escalate') delay FROM employee_incidents i JOIN employee_duties d ON d.id=i.duty_id WHERE i.employee_id=? AND i.resolved_at IS NULL AND i.escalated_at IS NULL`,
      [e.id],
    )) {
      if (!i.delay || Date.now() - Date.parse(i.openedAt) < i.delay * 60000 || !this.current(e)) continue;
      await this.notice(e, 'Still failing · ' + i.summary);
      db.update('employee_incidents', i.id, { escalatedAt: nowIso() });
    }
  }
  private async notice(e: Employee, text: string) {
    await this.services.threads.outbound({ kind: 'system', id: null }, e.threadId, text);
    employeeActivity(this.ctx, e.id, text);
  }
  async check(e: Employee, d: EmployeeDuty) {
    const { db } = this.ctx,
      s = d.spec;
    const sample = s.probe || s.script ? await measure(this.ctx, e, d, this.stopSignal.signal) : null;
    if (
      !this.current(e) ||
      !db.get('SELECT id FROM employee_duties WHERE id=? AND next_at=? AND revision IS ?', [
        d.id,
        d.nextAt,
        d.revision ?? null,
      ])
    )
      return;
    const now = nowIso();
    let message = '';
    db.transaction(() => {
      let health: string | null = null,
        failedSince: string | null = null,
        lastAlert = d.lastAlert ?? null;
      if (!sample) {
        queueAssignment(this.ctx, e, 'timer:' + d.id + ':' + d.nextAt, s.instruction, d.id);
        employeeActivity(this.ctx, e.id, 'Queued · ' + s.instruction.slice(0, 120));
      } else if (sample.failed) {
        failedSince = d.failedSince ?? now;
        health = Date.parse(now) - Date.parse(failedSince) >= (s.sustain ?? 0) * 60000 ? 'failed' : 'pending';
        if (
          health === 'failed' &&
          !db.get('SELECT id FROM employee_incidents WHERE duty_id=? AND resolved_at IS NULL', [d.id])
        ) {
          const id = newId(),
            summary = s.instruction + ' — ' + sample.outcome;
          db.insert('employee_incidents', { id, employeeId: e.id, dutyId: d.id, openedAt: now, summary });
        }
        if (!lastAlert || Date.parse(now) - Date.parse(lastAlert) >= (s.cooldown ?? 0) * 60000) {
          const incident = db.get<EmployeeIncident>(
            'SELECT * FROM employee_incidents WHERE duty_id=? AND resolved_at IS NULL',
            [d.id],
          );
          if (incident && !incident.alertedAt) {
            const { id, summary } = incident;
            db.update('employee_incidents', id, { alertedAt: now });
            lastAlert = now;
            message = 'Alert · ' + summary;
            if (s.investigate)
              queueAssignment(
                this.ctx,
                e,
                'incident:' + id,
                'Investigate incident ' +
                  id +
                  ' if still open. ' +
                  summary +
                  '. Follow the approved recovery procedure, propose tickets for engineering defects and report evidence.',
                d.id,
              );
          }
        }
      } else {
        health = 'healthy';
        if (d.health === 'failed') {
          message = 'Recovered · ' + s.instruction + ' — ' + sample.outcome;
          db.run('UPDATE employee_incidents SET resolved_at=?,resolution=? WHERE duty_id=? AND resolved_at IS NULL', [
            now,
            sample.outcome,
            d.id,
          ]);
          db.run(
            "UPDATE employee_queue SET status='cancelled',updated_at=? WHERE duty_id=? AND status='pending' AND event_key LIKE 'incident:%'",
            [now, d.id],
          );
        }
      }
      db.update('employee_duties', d.id, {
        lastAt: now,
        health,
        failedSince,
        lastAlert,
        wakeId: null,
        outcome: sample?.outcome ?? 'Queued',
        nextAt: s.enabled && s.cadence !== 'once' ? nextDuty(s, e.profile.timezone) : null,
        ...(s.cadence === 'once' ? { specJson: { ...s, enabled: false } } : {}),
      });
    });
    if (message) await this.notice(e, message);
  }
  private async decide(e: Employee, client: TelegramClient, chat: string, messageId: number, approve: boolean, id?: string) {
    if (!this.current(e) || ![e.profile.owner, e.profile.group].includes(chat)) return null;
    const proposal = this.ctx.db.get<{ id: string; question: string; state: string }>(
      `SELECT p.id,p.question,p.state FROM employee_ticket_proposals p
      JOIN employee_delivery d ON d.proposal_id=p.id
      WHERE p.employee_id=? AND p.telegram_message_id=? AND d.chat=? AND d.sent_at IS NOT NULL`,
      [e.id, messageId, chat],
    );
    if (!proposal || (id && id !== proposal.id)) return null;
    if (proposal.state !== 'pending') return 'Already decided.';
    let result: string;
    try {
      const decision = decideTicket(
        this.ctx,
        this.services,
        { kind: 'human', id: e.profile.owner },
        e.id,
        proposal.id,
        approve,
      );
      result = decision.identifier ? 'Approved and filed ' + decision.identifier : 'Declined. No ticket filed.';
    } catch {
      return 'Could not apply this decision. Check permissions and expiry in Weave.';
    }
    await client
      .editMessageText(
        chat,
        String(messageId),
        result + '\n\n' + proposal.question.split('\n\n').slice(1, -1).join('\n\n'),
        { replyMarkup: { inline_keyboard: [] }, signal: this.stopSignal.signal },
      )
      .catch(() => undefined);
    return result;
  }
  private async receive(e: Employee, client: TelegramClient) {
    const { db } = this.ctx;
    try {
      const updates = await client.getUpdates(e.cursor ?? 0, 15, this.stopSignal.signal);
      if (!this.current(e)) return;
      if (e.error) db.update('employees', e.id, { error: null });
      for (const u of updates) {
        if (!this.current(e)) return;
        const cb = u.callback_query;
        const pressed = cb?.data?.match(/^ticket:(approve|decline):([A-Za-z0-9]+)$/);
        if (cb && pressed) {
          const msg = cb.message;
          const ok = msg && !cb.from.is_bot && String(cb.from.id) === e.profile.owner && String(msg.from?.id) === e.botId;
          const feedback = ok
            ? await this.decide(e, client, String(msg.chat.id), msg.message_id, pressed[1] === 'approve', pressed[2])
            : null;
          await client
            .answerCallbackQuery(
              cb.id,
              feedback ?? 'Only the owner can decide on the original proposal.',
              this.stopSignal.signal,
            )
            .catch(() => undefined);
        }
        const m = u.message as Message | undefined;
        if (m && addressed(e, m)) {
          const answer = ticketAnswer(m.text ?? '');
          const reply = m.reply_to_message;
          if (answer !== null && reply?.message_id && String(reply.from?.id) === e.botId) {
            const result = await this.decide(e, client, String(m.chat.id), reply.message_id, answer);
            if (result) {
              db.update('employees', e.id, { cursor: u.update_id + 1 });
              continue;
            }
          }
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
  private async upload(e: Employee, row: Delivery, client: TelegramClient, params: Record<string, unknown>) {
    const { attachment, bytes } = this.services.threads.attachment(e.threadId, row.attachmentId!);
    const mime = attachment.mediaType;
    const field = row.asDocument
      ? 'document'
      : mime === 'video/mp4'
        ? 'video'
        : mime === 'image/jpeg' || mime === 'image/png'
          ? 'photo'
          : 'document';
    const upload = (kind: NonNullable<TelegramCall['file']>['field']) =>
      client.upload(
        {
          method: kind === 'photo' ? 'sendPhoto' : kind === 'video' ? 'sendVideo' : 'sendDocument',
          params,
          file: { field: kind, name: attachment.filename, mime, data: bytes },
        },
        { signal: this.stopSignal.signal, timeoutMs: 90000 },
      );
    try {
      await upload(field);
    } catch (error) {
      // Only a definitive rejection can safely fall back to the original file.
      if (field === 'document' || (error as MappedError).status !== 400 || !this.current(e)) throw error;
      await upload('document');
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
      const routing = { chat_id: row.chat, ...(row.topic ? { message_thread_id: row.topic } : {}) };
      if (row.proposalId) {
        const pending = db.get(
          "SELECT id FROM employee_ticket_proposals WHERE id=? AND employee_id=? AND state='pending' AND expires_at>?",
          [row.proposalId, e.id, nowIso()],
        );
        if (!pending) {
          db.update('employee_delivery', row.id, { nextAt: null });
          return;
        }
        const sent = await client.call<{ message_id: number }>(
          'sendMessage',
          {
            ...routing,
            text: row.body,
            link_preview_options: { is_disabled: true },
            reply_markup: {
              inline_keyboard: [
                [
                  { text: 'Approve and file', callback_data: 'ticket:approve:' + row.proposalId },
                  { text: 'Decline', callback_data: 'ticket:decline:' + row.proposalId },
                ],
              ],
            },
          },
          { signal: this.stopSignal.signal },
        );
        db.update('employee_ticket_proposals', row.proposalId, { telegramMessageId: sent.message_id });
      } else if (row.attachmentId) {
        await this.upload(e, row, client, routing);
      } else {
        const options = { signal: this.stopSignal.signal };
        try {
          await client.call(
            'sendMessage',
            {
              ...routing,
              text: toMarkdownV2(row.body),
              parse_mode: 'MarkdownV2',
            },
            options,
          );
        } catch (error) {
          // A parse rejection guarantees the first attempt didn't post a message.
          const mapped = error as MappedError;
          if (!isParseError(mapped.status, mapped.message)) throw error;
          await client.call('sendMessage', { ...routing, text: row.body }, options);
        }
      }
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
