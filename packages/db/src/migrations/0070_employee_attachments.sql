-- Each file has independent delivery and retry state. Its bytes live in the
-- existing thread attachment store, never in the agent's mutable export path.
ALTER TABLE employee_delivery ADD COLUMN attachment_id TEXT;
ALTER TABLE employee_delivery ADD COLUMN as_document INTEGER NOT NULL DEFAULT 0;
