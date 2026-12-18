import { newId, nowIso } from '@weave-ai/db';
import { OcError, type Employee, type EmployeeDuty, type DutySpec, type EmployeeView } from '@weave-ai/shared';
import { assertKnownTimezone, nextAfter } from './routines/schedule.js';
import type { WorkspaceContext } from './context.js';
import type { CoreServices } from './api.js';

export function employee(ctx: WorkspaceContext, id: string): Employee {
  const row = ctx.db.get<Employee>('SELECT * FROM employees WHERE id=?', [id]);
  if (!row) throw new OcError('not_found', 'Employee not found');
  return row;
}
export function activity(ctx: WorkspaceContext, id: string, summary: string, detail?: unknown) {
  ctx.db.insert('employee_events', {
    id: newId(),
    employeeId: id,
    createdAt: nowIso(),
    summary,
    detailJson: detail ?? null,
  });
}
export function employeeView(ctx: WorkspaceContext, s: CoreServices, e: Employee): EmployeeView {
  const agent = s.workers.get(e.id);
  return {
    ...e,
    mcpServers: s.roles.get(e.roleId).mcpServers,
    employeeModel: agent.employeeModel ?? null,
    workerModelId: agent.workerModelId ?? null,
    status: agent.status,
    ticketId: agent.ticketId,
    duties: ctx.db.all(
      `SELECT d.*, COALESCE(w.status,d.outcome) AS last_result
      FROM employee_duties d LEFT JOIN wakeups w ON w.id=d.wake_id WHERE d.employee_id=? ORDER BY d.id`,
      [e.id],
    ),
    events: ctx.db.all('SELECT id,created_at,summary FROM employee_events WHERE employee_id=? ORDER BY id DESC LIMIT 20', [
      e.id,
    ]),
    tickets: ctx.db.all(
      'SELECT id,identifier,title,status FROM tickets WHERE project_id=? AND (worker_id=? OR created_by_id=? OR assignee_role_id=?) ORDER BY updated_at DESC LIMIT 20',
      [e.projectId, e.id, e.id, e.roleId],
    ),
  };
}
export function nextDuty(spec: DutySpec, timezone: string, from = new Date()): string {
  assertKnownTimezone(timezone);
  if (spec.cadence === 'interval') return new Date(from.getTime() + 60000 * spec.minutes).toISOString();
  if (spec.cadence === 'weekly' && spec.day > 7)
    throw new OcError('validation', 'Weekday must be 1 (Monday) through 7 (Sunday)');
  const [h, m] = spec.time.split(':');
  const daily = { hour: Number(h), minute: Number(m) };
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric' });
  let date = from;
  for (let i = 0; i < 65; i++) {
    const at = nextAfter({ kind: 'schedule', daily, timezone }, date);
    if (spec.cadence === 'daily') return at;
    date = new Date(at);
    const [month, day, year] = fmt.format(date).split('/').map(Number) as [number, number, number];
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (spec.cadence === 'weekly' ? weekday === spec.day : day === Math.min(spec.day, last)) return at;
  }
  throw new OcError('validation', 'Cannot schedule this responsibility');
}
export function saveDuty(ctx: WorkspaceContext, e: Employee, spec: DutySpec, id?: string, agent = false) {
  const old = id ? ctx.db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=? AND employee_id=?', [id, e.id]) : null;
  if (id && !old) throw new OcError('not_found', 'Responsibility not found');
  if (agent && (!e.profile.manageDuties || spec.probe || old?.spec.probe || e.state !== 'active'))
    throw new OcError('forbidden', 'Only the owner can change these settings.');
  if (spec.probe) {
    let url: URL;
    try {
      url = new URL(spec.probe);
    } catch {
      throw new OcError('validation', 'Enter an HTTP or HTTPS health endpoint');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new OcError('validation', 'Use an HTTP(S) health URL without secrets, query or fragment');
  }
  const due = nextDuty(spec, e.profile.timezone);
  const patch = {
    specJson: spec,
    nextAt: spec.enabled ? due : null,
    health: null,
    wakeId: null,
    outcome: null,
    lastAt: null,
  };
  const key = id ?? newId();
  if (old) ctx.db.update('employee_duties', key, patch);
  else ctx.db.insert('employee_duties', { id: key, employeeId: e.id, ...patch });
  activity(ctx, e.id, (agent ? 'Employee' : 'Owner') + (old ? ' updated ' : ' added ') + spec.instruction.slice(0, 100), {
    id: key,
    before: old?.spec,
    after: spec,
  });
  return { id: key, nextAt: patch.nextAt };
}

// Called in the same transaction that persists the dashboard answer. A mixed
// turn (e.g. private plus group) must never be broadcast to the group.
export function queueEmployeeReply(ctx: WorkspaceContext, threadId: string, id: string, body: string, targets: string[]) {
  const e = ctx.db.get<Employee>('SELECT * FROM employees WHERE thread_id=? AND bot_id IS NOT NULL', [threadId]);
  if (!e || !body || e.state !== 'active') return;
  const routes = targets.map((t) =>
    ctx.db.get<{ chat: string; topic: number | null }>('SELECT chat,topic FROM employee_inbound WHERE id=?', [t]),
  );
  const first = routes[0];
  const group =
    first && first.chat === e.profile.group && routes.every((r) => r?.chat === first.chat && r.topic === first.topic)
      ? first
      : null;
  const chars = Array.from(body);
  for (let i = 0; i < chars.length; i += 3800)
    ctx.db.insert('employee_delivery', {
      id: id + '-' + String(i).padStart(10, '0'),
      employeeId: e.id,
      chat: group?.chat ?? e.profile.owner,
      topic: group?.topic ?? null,
      body: chars.slice(i, i + 3800).join(''),
      nextAt: nowIso(),
    });
}
