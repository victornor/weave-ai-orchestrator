CREATE TABLE employee_ticket_proposals (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id),
  draft_json TEXT NOT NULL, question TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','declined','cancelled')),
  decided_at TEXT, decided_by TEXT, ticket_id TEXT, telegram_message_id INTEGER
);
CREATE INDEX employee_ticket_pending ON employee_ticket_proposals(employee_id,state,expires_at);
ALTER TABLE employee_delivery ADD COLUMN proposal_id TEXT REFERENCES employee_ticket_proposals(id);
CREATE UNIQUE INDEX employee_proposal_delivery ON employee_delivery(proposal_id) WHERE proposal_id IS NOT NULL;
