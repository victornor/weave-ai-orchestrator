import { newId, nowIso } from '@weave-ai/db';
import { OcError, type Employee, type EmployeeTicketProposal, type EmployeeTicketDraft } from '@weave-ai/shared';
import type { Actor, CoreServices } from './api.js';
import type { WorkspaceContext } from './context.js';
import { activity, employee, watchTicket } from './employees.js';
import { tx } from './tickets/tx.js';

function validate(ctx: WorkspaceContext, e: Employee, d: EmployeeTicketDraft) {
  if (e.state !== 'active' || e.profile.tickets === 'observe')
    throw new OcError('forbidden', 'Ticket proposals are disabled.');
  if (!d.assigneeRoleId) return 'Unassigned backlog';
  if (e.profile.tickets !== 'delegate')
    throw new OcError('forbidden', 'Propose an unassigned ticket. This employee cannot delegate.');
  const role = ctx.db.get<{ name: string }>(
    "SELECT name FROM roles WHERE id=? AND project_id=? AND status='active' AND id NOT IN (SELECT role_id FROM employees)",
    [d.assigneeRoleId, e.projectId],
  );
  if (!role) throw new OcError('validation', 'Choose an active engineering role in this project.');
  return role.name + ' (work may start immediately)';
}

export async function proposeTicket(
  ctx: WorkspaceContext,
  s: CoreServices,
  e: Employee,
  draft: EmployeeTicketDraft,
  targets: string[],
) {
  const assignment = validate(ctx, e, draft);
  const id = newId(),
    createdAt = nowIso(),
    expiresAt = new Date(Date.now() + 86400000).toISOString();
  const question = [
    'May I file this ticket in ' + s.projects.get(e.projectId).slug + '?',
    draft.title,
    draft.description,
    [draft.kind, draft.priority, assignment, draft.workerModelId].filter(Boolean).join(' · '),
    'Approve or decline within 24 hours in Employees. On Telegram, use the buttons or reply directly to this question with “yes” or “no”.',
  ].join('\n\n');
  if (Array.from(question).length > 3700) throw new OcError('validation', 'Shorten the ticket proposal.');
  const existing = ctx.db.get<{ id: string }>(
    "SELECT id FROM employee_ticket_proposals WHERE employee_id=? AND state='pending' AND expires_at>? AND draft_json=?",
    [e.id, createdAt, JSON.stringify(draft)],
  );
  if (existing) return { status: 'awaiting_approval', proposalId: existing.id };
  await s.threads.outbound({ kind: 'system', id: null }, e.threadId, question, {
    defaultReplyToMessageIds: targets,
    employeeProposal: { id, employeeId: e.id, question, draft, createdAt, expiresAt },
  });
  return { status: 'awaiting_approval', proposalId: id, expiresAt };
}

export function decideTicket(
  ctx: WorkspaceContext,
  s: CoreServices,
  actor: Actor,
  employeeId: string,
  id: string,
  approve: boolean,
) {
  if (actor.kind !== 'human' || !actor.id) throw new OcError('forbidden', 'Human approval required.');
  return tx(ctx.db, () => {
    const e = employee(ctx, employeeId),
      now = nowIso();
    const proposal = ctx.db.get<EmployeeTicketProposal>(
      "SELECT * FROM employee_ticket_proposals WHERE id=? AND employee_id=? AND state='pending' AND expires_at>?",
      [id, e.id, now],
    );
    if (!proposal) throw new OcError('conflict', 'This proposal has expired or was already decided.');
    const d = proposal.draft;
    let identifier: string | null = null,
      ticketId: string | null = null;
    if (approve) {
      validate(ctx, e, d);
      const t = s.tickets.create(actor, {
        projectId: e.projectId,
        title: d.title,
        description: d.description,
        priority: d.priority,
        kind: d.kind,
        workerModelId: d.workerModelId,
        assigneeRoleId: d.assigneeRoleId,
      });
      ticketId = t.id;
      identifier = t.identifier;
      watchTicket(ctx, e, t.id);
    }
    const state = approve ? 'approved' : 'declined';
    ctx.db.update('employee_ticket_proposals', id, { state, decidedBy: actor.id, decidedAt: now, ticketId });
    ctx.db.run('UPDATE employee_delivery SET next_at=NULL WHERE proposal_id=? AND sent_at IS NULL', [id]);
    activity(ctx, e.id, approve ? 'Approved and filed ' + identifier : 'Declined ticket · ' + d.title, {
      proposalId: id,
      ticketId,
      by: actor.id,
    });
    return { state, identifier };
  });
}
