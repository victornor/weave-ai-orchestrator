import { createHash } from 'node:crypto';
import type { EmployeeAsset, EmployeeAssignment, EmployeeIncident } from '@weave-ai/shared';
import { tx } from './tickets/tx.js';
import { IDLE_AGENT_STATUSES } from './runs/eligibility.js';
import { newId, nowIso } from '@weave-ai/db';
import { OcError, type Employee, type EmployeeDuty, type DutySpec, type EmployeeView } from '@weave-ai/shared';
import { assertKnownTimezone, nextAfter } from './routines/schedule.js';
import type { WorkspaceContext } from './context.js';
import type { CoreServices } from './api.js';

export function employeeAccess(e: Employee) {
  return {
    propose: e.state === 'active' && e.profile.tickets !== 'observe',
    manageDuties: e.state === 'active' && e.profile.manageDuties,
  };
}

export function visiblePluginTools(ctx: WorkspaceContext, kind: import('@weave-ai/shared').AgentKind) {
  return ctx.plugins.tools.filter(t => t.scope === 'all' || t.scope === kind);
}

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
    ...operations(ctx, e),
    proposals: ctx.db.all(
      "SELECT id,employee_id,question,draft_json,created_at,expires_at FROM employee_ticket_proposals WHERE employee_id=? AND state='pending' AND expires_at>? ORDER BY id",
      [e.id, nowIso()],
    ),
    mcpServers: s.roles.get(e.roleId).mcpServers,
    employeeModel: agent.employeeModel ?? null,
    workerModelId: agent.workerModelId ?? null,
    status: agent.status,
    ticketId: agent.ticketId,
    duties: ctx.db.all(
      `SELECT d.*, COALESCE((SELECT status FROM employee_queue q WHERE q.duty_id=d.id AND q.created_at>=COALESCE(d.since,'') ORDER BY q.id DESC LIMIT 1),w.status,d.outcome) AS last_result
      FROM employee_duties d LEFT JOIN wakeups w ON w.id=d.wake_id WHERE d.employee_id=? ORDER BY d.id`,
      [e.id],
    ),
    events: ctx.db.all('SELECT id,created_at,summary FROM employee_events WHERE employee_id=? ORDER BY id DESC LIMIT 20', [
      e.id,
    ]),
    tickets: ctx.db.all(
      'SELECT id,identifier,title,status FROM tickets WHERE project_id=? AND (worker_id=? OR created_by_id=? OR assignee_role_id=? OR id IN (SELECT ticket_id FROM employee_watches WHERE employee_id=?)) ORDER BY updated_at DESC LIMIT 20',
      [e.projectId, e.id, e.id, e.roleId, e.id],
    ),
  };
}
export function nextDuty(spec: DutySpec, timezone: string, from = new Date()): string {
  assertKnownTimezone(timezone);
  if (spec.cadence === 'once' && spec.at) return spec.at;
  if (eventDuty(spec)) throw new OcError('validation', 'Event triggers have no next scheduled time');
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
    if (spec.cadence === 'weekdays') {
      if (weekday > 0 && weekday < 6) return at;
      continue;
    }
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (spec.cadence === 'weekly' ? weekday === spec.day : day === Math.min(spec.day, last)) return at;
  }
  throw new OcError('validation', 'Cannot schedule this responsibility');
}
export function saveDuty(ctx: WorkspaceContext, e: Employee, spec: DutySpec, id?: string, agent = false) {
  const old = id ? ctx.db.get<EmployeeDuty>('SELECT * FROM employee_duties WHERE id=? AND employee_id=?', [id, e.id]) : null;
  if (id && !old) throw new OcError('not_found', 'Responsibility not found');
  if (
    agent &&
    (!e.profile.manageDuties ||
      (spec.probe &&
        spec.probe !== old?.spec.probe &&
        !ctx.db.get("SELECT id FROM employee_duties WHERE employee_id=? AND json_extract(spec_json,'$.probe')=?", [
          e.id,
          spec.probe,
        ])) ||
      e.state !== 'active')
  )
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
  if (spec.cadence === 'once' && (spec.probe || spec.script))
    throw new OcError('validation', 'Use a one-time assignment or a recurring monitor');
  if (
    spec.script &&
    spec.enabled &&
    !ctx.db.get('SELECT id FROM employee_assets WHERE employee_id=? AND name=? AND revision=approved', [e.id, spec.script])
  )
    throw new OcError('validation', 'Choose a reviewed script');
  if ((spec.probe && spec.script) || (eventDuty(spec) && (spec.probe || spec.script)))
    throw new OcError('validation', 'Choose one trigger');
  if (spec.jsonPath && !spec.probe) throw new OcError('validation', 'JSON checks require an endpoint');
  if (spec.compare && spec.compare !== 'exit' && (spec.threshold === undefined || !(spec.script || spec.jsonPath)))
    throw new OcError('validation', 'A numeric condition needs a script or JSON field and threshold');
  if (spec.cadence === 'once' && (!spec.at || (spec.enabled && Date.parse(spec.at) <= Date.now())))
    throw new OcError('validation', 'Choose a future time');
  if (spec.cadence === 'interval' && spec.minutes < 5 && !spec.script && !spec.probe)
    throw new OcError('validation', 'Model assignments require at least five minutes');
  const due = eventDuty(spec) ? null : nextDuty(spec, e.profile.timezone);
  const patch = {
    specJson: spec,
    since: nowIso(),
    revision: newId(),
    failedSince: null,
    lastAlert: null,
    nextAt: spec.enabled ? due : null,
    health: null,
    wakeId: null,
    outcome: null,
    lastAt: null,
  };
  const key = id ?? newId();
  return tx(ctx.db, () => {
    if (old) {
      if (spec.cadence !== 'webhook') ctx.db.run('DELETE FROM employee_hooks WHERE id=?', [old.id]);
      cancelDuty(ctx, old.id);
      ctx.db.update('employee_duties', old.id, patch);
    } else ctx.db.insert('employee_duties', { id: key, employeeId: e.id, ...patch });
    activity(ctx, e.id, (agent ? 'Employee' : 'Owner') + (old ? ' updated ' : ' added ') + spec.instruction.slice(0, 100), {
      id: key,
      before: old?.spec,
      after: spec,
    });
    return { id: key, nextAt: patch.nextAt };
  });
}

// Called in the same transaction that persists the dashboard answer. A mixed
// turn (e.g. private plus group) must never be broadcast to the group.
export function queueEmployeeReply(
  ctx: WorkspaceContext,
  threadId: string,
  id: string,
  body: string,
  targets: string[],
  files: { id: string }[] = [],
  asDocuments = false,
  proposalId?: string,
) {
  const e = ctx.db.get<Employee>('SELECT * FROM employees WHERE thread_id=? AND bot_id IS NOT NULL', [threadId]);
  if (!e || (!body && !files.length) || e.state !== 'active') return;
  const routes = targets.map((t) =>
    ctx.db.get<{ chat: string; topic: number | null }>('SELECT chat,topic FROM employee_inbound WHERE id=?', [t]),
  );
  const first = routes[0];
  const group =
    first && first.chat === e.profile.group && routes.every((r) => r?.chat === first.chat && r.topic === first.topic)
      ? first
      : null;
  const chars = Array.from(body);
  const enqueue = (i: number, text: string, attachmentId: string | null) =>
    ctx.db.insert('employee_delivery', {
      id: id + '-' + String(i).padStart(10, '0'),
      employeeId: e.id,
      chat: group?.chat ?? e.profile.owner,
      topic: group?.topic ?? null,
      body: text,
      attachmentId,
      asDocument: asDocuments ? 1 : 0,
      proposalId: proposalId ?? null,
      nextAt: nowIso(),
    });
  for (let i = 0; i < chars.length; i += 3800) enqueue(i, chars.slice(i, i + 3800).join(''), null);
  files.forEach((file, i) => enqueue(chars.length + i, '', file.id));
}

export function eventDuty(s: DutySpec) {
  return s.cadence === 'landing' || s.cadence === 'webhook';
}
export function cancelDuty(ctx: WorkspaceContext, id: string) {
  const now = nowIso();
  ctx.db.run(
    "UPDATE wakeups SET status='cancelled',finished_at=? WHERE status='queued' AND source='timer' AND id IN (SELECT wake_id FROM employee_queue WHERE duty_id=? AND status='dispatched') AND NOT EXISTS(SELECT 1 FROM wakeups w WHERE w.coalesced_into_id=wakeups.id)",
    [now, id],
  );
  ctx.db.run(
    "UPDATE employee_queue SET status='cancelled',updated_at=? WHERE duty_id=? AND status='dispatched' AND wake_id IN (SELECT id FROM wakeups WHERE status='cancelled')",
    [now, id],
  );
  ctx.db.run("UPDATE employee_queue SET status='cancelled',updated_at=? WHERE duty_id=? AND status='pending'", [now, id]);
  ctx.db.run(
    "UPDATE employee_incidents SET resolved_at=?,resolution='Configuration changed. Recovery unverified.' WHERE duty_id=? AND resolved_at IS NULL",
    [now, id],
  );
}
export function operations({ db }: WorkspaceContext, e: Employee) {
  return {
    assets: db.all<Omit<EmployeeAsset, 'content'>>(
      'SELECT id,name,revision,approved,updated_at FROM employee_assets WHERE employee_id=? ORDER BY name',
      [e.id],
    ),
    queue: db.all<EmployeeAssignment>('SELECT * FROM employee_queue WHERE employee_id=? ORDER BY id DESC LIMIT 40', [e.id]),
    pending: db.get<{ n: number }>(
      "SELECT count(*) n FROM employee_queue WHERE employee_id=? AND status IN ('pending','dispatched')",
      [e.id],
    )!.n,
    incidents: db.all<EmployeeIncident>(
      'SELECT * FROM employee_incidents WHERE employee_id=? ORDER BY resolved_at IS NULL DESC,id DESC LIMIT 40',
      [e.id],
    ),
    watches: db
      .all<{ ticketId: string }>('SELECT ticket_id FROM employee_watches WHERE employee_id=?', [e.id])
      .map((x) => x.ticketId),
  };
}
export function watchTicket(ctx: WorkspaceContext, e: Employee, ticket: string, watch = true) {
  const t = ctx.db.get<{ id: string; identifier: string }>(
    'SELECT id,identifier FROM tickets WHERE project_id=? AND (id=? OR identifier=?)',
    [e.projectId, ticket, ticket],
  );
  if (!t) throw new OcError('not_found', 'Ticket not found in this project');
  ctx.db.run(
    watch
      ? 'INSERT OR IGNORE INTO employee_watches(employee_id,ticket_id) VALUES(?,?)'
      : 'DELETE FROM employee_watches WHERE employee_id=? AND ticket_id=?',
    [e.id, t.id],
  );
  activity(ctx, e.id, (watch ? 'Watching ' : 'Stopped watching ') + t.identifier);
  return { ...t, watch };
}
export function employeeAsset(ctx: WorkspaceContext, e: Employee, name: string, content?: string) {
  if (!/^(scripts|playbook|reports|integrations|incidents)\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/.test(name))
    throw new OcError('validation', 'Use a workspace folder and simple filename');
  const get = () => ctx.db.get<EmployeeAsset>('SELECT * FROM employee_assets WHERE employee_id=? AND name=?', [e.id, name]);
  if (content !== undefined) {
    const revision = createHash('sha256').update(content).digest('hex');
    ctx.db.run(
      `INSERT INTO employee_assets(id,employee_id,name,content,revision,updated_at) VALUES(?,?,?,?,?,?)
 ON CONFLICT(employee_id,name) DO UPDATE SET content=excluded.content,revision=excluded.revision,updated_at=excluded.updated_at,approved=NULL WHERE revision!=excluded.revision`,
      [newId(), e.id, name, content, revision, nowIso()],
    );
    activity(ctx, e.id, 'Saved ' + name, { revision });
  }
  const asset = get();
  if (!asset) throw new OcError('not_found', 'Missing asset');
  return asset;
}
export function queueAssignment(
  ctx: WorkspaceContext,
  e: Employee,
  key: string,
  task: string,
  dutyId: string | null = null,
) {
  const now = nowIso();
  ctx.db.run(
    'INSERT OR IGNORE INTO employee_queue(id,employee_id,duty_id,event_key,task,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    [newId(), e.id, dutyId, key, task, now, now],
  );
}
export function dispatchEmployee(ctx: WorkspaceContext, s: CoreServices, e: Employee) {
  const db = ctx.db;
  return tx(db, () => {
    for (const row of db.all<{ id: string; status: string }>(
      `SELECT q.id,COALESCE(parent.status,w.status,'failed') status FROM employee_queue q LEFT JOIN wakeups w ON w.id=q.wake_id LEFT JOIN wakeups parent ON parent.id=w.coalesced_into_id WHERE q.employee_id=? AND q.status='dispatched'`,
      [e.id],
    )) {
      if (['claimed', 'queued', 'coalesced'].includes(row.status)) return;
      const status = row.status === 'completed' ? 'unverified' : 'failed';
      db.update('employee_queue', row.id, { status, updatedAt: nowIso() });
      activity(ctx, e.id, 'Assignment ' + status, { id: row.id });
    }
    const a = s.workers.get(e.id);
    if (
      !IDLE_AGENT_STATUSES.some(status => status === a.status) ||
      a.ticketId ||
      db.get(
        "SELECT id FROM wakeups WHERE agent_id=? AND (status='claimed' OR (status='queued' AND (not_before IS NULL OR not_before<=?)))",
        [e.id, nowIso()],
      )
    )
      return;
    const q = db.get<EmployeeAssignment>(
      "SELECT * FROM employee_queue WHERE employee_id=? AND status='pending' ORDER BY id LIMIT 1",
      [e.id],
    );
    if (!q) return;
    const w = s.wake.enqueue(e.id, {
      source: 'timer',
      reason: 'Employee operations',
      idempotencyKey: 'assignment:' + q.id,
      payload: { threadId: e.threadId, employeeTask: 'Assignment ' + q.id + ' — ' + q.task, assignmentId: q.id },
    });
    if (w.status === 'skipped') return;
    db.update('employee_queue', q.id, { wakeId: w.id, status: 'dispatched', updatedAt: nowIso() });
  });
}
