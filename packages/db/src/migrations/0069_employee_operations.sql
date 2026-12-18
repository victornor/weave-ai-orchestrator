UPDATE employees SET profile_json=json_set(profile_json,'$.tickets','delegate') WHERE json_extract(profile_json,'$.tickets')='implement';
CREATE TABLE employee_watches (
 employee_id TEXT NOT NULL REFERENCES employees(id), ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
 PRIMARY KEY(employee_id,ticket_id)
);
CREATE TABLE employee_assets (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id),
 name TEXT NOT NULL, content TEXT NOT NULL, revision TEXT NOT NULL, approved TEXT, updated_at TEXT NOT NULL,
 UNIQUE(employee_id,name)
);
CREATE TABLE employee_queue (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), duty_id TEXT, event_key TEXT NOT NULL,
 task TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', wake_id TEXT, evidence TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(employee_id,event_key)
);
CREATE INDEX employee_pending ON employee_queue(employee_id,status,id);
CREATE INDEX employee_results ON employee_queue(employee_id,duty_id,id);
CREATE TABLE employee_incidents (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), duty_id TEXT NOT NULL,
 summary TEXT NOT NULL, alerted_at TEXT, opened_at TEXT NOT NULL, escalated_at TEXT, resolved_at TEXT, resolution TEXT
);
CREATE UNIQUE INDEX employee_open ON employee_incidents(employee_id,duty_id) WHERE resolved_at IS NULL;
ALTER TABLE employee_duties ADD COLUMN since TEXT;
ALTER TABLE employee_duties ADD COLUMN failed_since TEXT;
ALTER TABLE employee_duties ADD COLUMN last_alert TEXT;
ALTER TABLE employee_duties ADD COLUMN revision TEXT;
CREATE TABLE employee_hooks (id TEXT PRIMARY KEY REFERENCES employee_duties(id) ON DELETE CASCADE, digest TEXT NOT NULL);
