CREATE TABLE decision_responses (
  decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  message_id TEXT PRIMARY KEY NOT NULL,
  body TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX decision_responses_history ON decision_responses(decision_id, recorded_at);
