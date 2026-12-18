ALTER TABLE agents ADD COLUMN employee_model_json TEXT;
CREATE TABLE employees (
 id TEXT PRIMARY KEY REFERENCES agents(id), project_id TEXT NOT NULL REFERENCES projects(id),
 role_id TEXT UNIQUE NOT NULL REFERENCES roles(id), thread_id TEXT NOT NULL,
 playbook TEXT NOT NULL DEFAULT '', profile_json TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active',
 bot_id TEXT UNIQUE, username TEXT, cursor INTEGER, error TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE employee_duties (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id),
 spec_json TEXT NOT NULL, next_at TEXT, last_at TEXT, wake_id TEXT, outcome TEXT, health TEXT
);
CREATE INDEX employee_due ON employee_duties(employee_id,next_at);
CREATE TABLE employee_events (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id),
 created_at TEXT NOT NULL, summary TEXT NOT NULL, detail_json TEXT
);
CREATE INDEX employee_history ON employee_events(employee_id,id);
CREATE TABLE employee_delivery (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id),
 chat TEXT NOT NULL, topic INTEGER, body TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 next_at TEXT, sent_at TEXT
);
CREATE TABLE employee_inbound (
 id TEXT PRIMARY KEY, chat TEXT NOT NULL, topic INTEGER
);
CREATE TABLE employee_ticket_updates (
 employee_id TEXT NOT NULL REFERENCES employees(id), ticket_id TEXT NOT NULL REFERENCES tickets(id),
 status TEXT NOT NULL, PRIMARY KEY(employee_id,ticket_id)
);
CREATE UNIQUE INDEX employee_thread ON employees(thread_id);
