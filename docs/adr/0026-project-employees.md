# 0026 — Project employees

A project employee uses one reserved role and persistent session. The role supplies runtime permissions. The session handles conversation and operational work. Engineering roles and Weaver own ticket delivery. A watch follows a ticket without affecting assignment or dispatch.

The channel manager runs an employee loop. Independent monitors can alert and recover while the employee is busy. Scheduled work, authenticated events, investigations and merge follow-ups enter a persistent per-employee queue. The dispatcher hands one assignment to the existing wake service when the session is free. Evidence and execution status are tracked separately. Telegram identities have individual cursors and durable outbound rows. Operator-issued webhook keys are stored as digests.
