# 0026 — Project employees

An employee is a project-owned record backed by one dedicated role and its persistent session. The role supplies runtime permissions, the session supplies conversation and ticket delivery, and the employee supplies standing obligations. This preserves existing session and worker behavior without a fifth agent kind. The workspace Weaver retains its channel, routines and authority.

A personal assignment uses the existing ticket create or assign transaction with an internal session ID. The supervisor must never observe an employee role assignment without its worker. Employee checkouts use a per-ticket path so preserved prior work cannot collide with the next assignment.

The workspace channel manager runs a separate employee loop. An independent HTTP check must be able to alert while an employee is implementing a ticket. Model duties use the existing wake queue and defer during delivery. Named Telegram identities use individual cursors and durable outbound rows. Credentials stay in the workspace secret store. No new public listener is required.
