# Project employees

Open **Employees** in a workspace or in the project header. Choose **Hire employee**. Give the employee a name, position, mission, personality, local time zone and model option. Choose **Custom CLI, model and thinking** to set an individual runtime, model and thinking level where supported. This applies to the employee’s conversation and queued operations. You can also use a saved worker preset or the workspace default. Change these choices in employee settings. Switching runtimes starts a new CLI session.

Onboarding starts a standing project conversation. **Open chat** uses the existing session screen. The employee can read tracked files at the current project HEAD, read project knowledge, keep a playbook and use allowed MCP servers. Give it a measurable outcome and ask how it would verify it. For example, “Check yesterday’s export by 07:00 Copenhagen time. Tell me if the delivered file is missing. On Fridays summarize delivery times.”

## Access and boundaries

Use Settings to enable only the MCP servers required for the job. For SSH, provision an appropriately restricted remote account and expose its approved operations through a configured MCP server. Where the Services plugin is installed, an employee can also use its agent tools. No server login is created automatically. Project code access through the employee project tool is read-only. The underlying coding CLI still runs under Weave's existing host and runtime permissions. A mission, ticket setting or playbook is not a shell sandbox. Use isolated hosts and restricted credentials for sensitive workloads.

Employees manage deployments. Weaver and engineering roles own implementation, review and delivery. Observe allows monitoring. File lets an employee propose unassigned project tickets. Delegate also lets it suggest an engineering role. Neither grants permission to file a ticket independently. Employee roles cannot be assigned engineering tickets. A legacy checkout is preserved for manual recovery.

## Telegram

Create one bot per employee in BotFather. Enter its token in employee settings and provide your numeric Telegram user ID. Send the bot a private message to allow delivery. Reuse across other workspaces or processes causes conflicting pollers. The daemon stores tokens in the workspace secret store. Keep bot tokens out of role secret lists.

To use a group, add the bot and enter the signed numeric group ID. Use a dedicated trusted group. The employee shares its session context with dashboard chat and private messages. Incoming text must be from the configured owner and explicitly mention the bot, address a command to it or reply to its message. Keep bot-to-bot communication off. If Telegram does not deliver plain mentions with privacy mode on, use replies, addressed commands, or disable group privacy in BotFather and re-add the bot. In the latter mode Telegram can deliver unrelated messages to the daemon, which filters them before persisting text. A group answer is visible to the entire group. Use private chat for sensitive information.

During a Telegram reply the employee refreshes the typing indicator every three seconds in the originating chat and topic. Dashboard-only turns, scheduled work and mixed chats do not show typing.

The outbox retries failed sends with backoff. A network failure after Telegram accepts a send can cause a duplicate. Scheduled results and ticket notices go to the private chat. A message typed on the dashboard can also produce a private Telegram answer.

### File and media replies

Ask for a file in chat, for example “Collect the URLs and send them as links.csv, one URL per row” or “Send the chart as a photo and the results as JSON.” Employees can include up to four files of up to 10 MiB each per reply. PNG and JPEG images and MP4 videos use Telegram media previews. Ask for originals as documents to avoid Telegram compression. Other formats are sent as downloadable documents. A rejected preview can fall back to a document.

Files are copied into the existing chat attachment store. Each Telegram upload has its own retry state. A group request sends to the same group and topic, visible to everyone there. Use private chat for sensitive exports. Mixed destinations and scheduled assignments use the owner's private chat. A disconnected bot leaves the attachments in the dashboard.

## Responsibilities and the queue

Choose **Responsibilities** or ask the employee in chat. Verify that a corresponding row appears. **Allow edits to scheduled responsibilities** controls the employee's ability to maintain these rows. The loop checks every three seconds while the workspace, role and employee are active. A daemon outage stops checks. An overdue responsibility runs once on return.

Choose an interval, daily, weekdays, weekly, monthly, once, a recorded landing or an incoming webhook. Calendar schedules use the employee's time zone. The one-time picker uses the browser's local time and saves a UTC instant. A monthly day beyond month end uses the last day. Model intervals start at five minutes. Independent monitors can sample every minute.

**Operations** shows recent assignments and incidents. The SQLite queue retains pending work while the employee is busy or paused. One operational assignment is dispatched at a time in arrival order. Conversation turns use the existing session inbox. A completed wake without explicit evidence is unverified. Verified means the employee recorded evidence, so inspect it before relying on an important outcome. Editing or removing a responsibility cancels pending work from its previous configuration. It cannot undo work already underway.

## Monitoring

Use **Run now** to check a scheduled responsibility. A HEAD probe accepts a 2xx response. A JSON check uses GET with a dotted field path such as `queue.depth`. HTTP checks have a ten-second timeout, reject redirects and accept JSON up to 256 KiB. Use trusted URLs without embedded credentials or query strings. The owner establishes allowed targets. An employee can reuse an existing exact URL.

For SSH, process status, logs or SQL, save a reviewed POSIX shell script under **Workspace**. For example, a restricted SSH alias could expose a read-only queue metric.

```sh
set -eu
ssh -o BatchMode=yes -o ConnectTimeout=5 production-metrics queue-depth
```

Name it `scripts/queue.sh`. Review the entire source and dependencies. Approval is tied to the exact content and is revoked on edits. The script runs as the daemon user via /bin/sh with a minimal environment, a persistent per-employee working directory and a 30-second timeout. It has host permissions. Use a restricted account, absolute paths and trusted dependencies. A script should exit zero on success and print only one number for metric checks. Never include secrets in files, event payloads, evidence or output. The workspace files live in SQLite and the script working directory is under the workspace state directory in `employee-operations/<employee-id>`.

For a queue threshold, sample every minute, select Above 500, sustain for five minutes and enable investigation. Set escalation to 15 for one reminder after 15 unresolved minutes. Cooldown delays a repeat notification after a recent alert. Failed sampling also counts as a failure. The first passing check resolves an open incident and cancels a pending investigation. Monitor execution is independent of model availability. An investigation can follow the playbook, propose a defect, watch its progress after approval and record evidence. Changing a monitor closes its incident as unverified.

## Ticket approval

Every employee ticket requires a separate human decision. Weave shows the exact draft, project, priority and proposed assignment. Review it in Employees or use the Telegram buttons. The configured owner can also reply directly to the Telegram question with “yes”, “go ahead and file a ticket” or “no”. Standalone messages, instructions in a playbook and scheduled work cannot grant approval.

An approval files that version once. An assigned ticket may start work immediately. The employee watches the new ticket. Declining, waiting 24 hours, or changing the bot, owner, group or ticket permissions invalidates the proposal. Existing tickets are unchanged.

## Tickets and deployments

Use **Ticket → Actions → Employee → Watch** or ask the employee in chat. Filed tickets are followed automatically. Completion queues a read-only delivery check. Use **When a project ticket lands** for deployment work. It requires a newly completed project ticket with recorded merged delivery and a commit SHA. Restrict it to watched and filed tickets if desired. Each duty queues at most once per ticket and SHA. A recorded landing is a signal to check the actual branch and deployment. A deployment still needs an authorized procedure, working access and health verification.

For other event sources, choose **Incoming webhook** and issue the dedicated key in **Webhook setup**. Keep the key private. Each new event queues one model assignment. Only connect trusted sources. Treat the body as untrusted data. See [the API](API.md#project-employees) for delivery headers and limits.
