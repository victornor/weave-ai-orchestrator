# Project employees

Open **Employees** in a workspace or in the project header. Choose **Hire employee**. Give the employee a name, position, mission, personality, local time zone and model option. Choose **Custom CLI, model and thinking** to set an individual runtime, model and thinking level where supported. This applies to the employee’s conversation and assigned tickets. You can also use a saved worker preset or the workspace default. Change these choices in employee settings. Switching runtimes starts a new CLI session.

Onboarding starts a standing project conversation. **Open chat** uses the existing session screen. The employee can read tracked files at the current project HEAD, read project knowledge, keep a playbook and use allowed MCP servers. Give it a measurable outcome and ask how it would verify it. For example, “Check yesterday’s export by 07:00 Copenhagen time. Tell me if the delivered file is missing. On Fridays summarize delivery times.”

## Access and boundaries

Use Settings to enable only the MCP servers required for the job. For SSH, provision an appropriately restricted remote account and expose its approved operations through a configured MCP server. Where the Services plugin is installed, an employee can also use its agent tools. No server login is created automatically. Project code access through the employee project tool is read-only. The underlying coding CLI still runs under Weave's existing host and runtime permissions. A mission, ticket setting or playbook is not a shell sandbox. Use isolated hosts and restricted credentials for sensitive workloads.

Ticket permissions are cumulative. Observe prevents creation and personal claims through the employee tools. File adds unassigned project tickets. Delegate adds assignment to ordinary roles in the same project. Implement permits personal work on request. Existing project policy and ticket approval rules still apply. The model interprets the human request. A scheduled turn alone cannot claim work. The owner controls bot settings and HTTP targets.

## Telegram

Create one bot per employee in BotFather. Enter its token in employee settings and provide your numeric Telegram user ID. Send the bot a private message to allow delivery. Reuse across other workspaces or processes causes conflicting pollers. The daemon stores tokens in the workspace secret store. Keep bot tokens out of role secret lists.

To use a group, add the bot and enter the signed numeric group ID. Use a dedicated trusted group. The employee shares its session context with dashboard chat and private messages. Incoming text must be from the configured owner and explicitly mention the bot, address a command to it or reply to its message. Keep bot-to-bot communication off. If Telegram does not deliver plain mentions with privacy mode on, use replies, addressed commands, or disable group privacy in BotFather and re-add the bot. In the latter mode Telegram can deliver unrelated messages to the daemon, which filters them before persisting text. A group answer is visible to the entire group. Use private chat for sensitive information.

The outbox retries failed sends with backoff. A network failure after Telegram accepts a send can cause a duplicate. Scheduled results and ticket notices go to the private chat. A message typed on the dashboard can also produce a private Telegram answer.

## Duties and incidents

Add duties through Responsibilities or ask the employee to maintain them in chat. Turn off scheduled edits to keep those changes owner-only. Intervals have a five-minute minimum. Weekly days start on Monday. Monthly dates beyond the month use its last day. A missed duty runs once on return. A queued or completed model turn describes execution, not proof of system health.

An optional HTTP(S) endpoint switches a duty to an independent HEAD probe. Use a trusted endpoint that supports HEAD and does not require credentials, query parameters or redirects. Only 2xx is healthy. Failure and recovery transitions send alerts. An employee can hold a coding ticket while probes continue. Model-based duties wait for an available session. Pausing an employee stops future checks and polling and requests interruption of a running turn. Retirement requires releasing any current ticket. The daemon must be running to monitor a service.

## Ownership

In **Work → New ticket**, choose an implementation owner. On an existing unassigned project ticket in backlog or todo, choose **Actions → Employee → Implement**. Alternatively ask in the employee chat, “Implement ABC-42 yourself.” If someone already owns it, the employee cannot silently replace them. You can also ask to file a finding or delegate to another project role. The employee's own role is reserved for its persistent session.

A personal claim writes the owner with the initial assignment before provisioning a Git worktree. The same agent returns to its conversation after completion. Earlier checkouts are retained for review. Watch disk usage. If provisioning fails, check the board for the unassigned ticket and retry that ticket after fixing the checkout. The employee follows filed and delegated work and requests verification after completion. Absence of deployment evidence should be reported explicitly.
