# daemon-restart/restart-announcement Specification

## Purpose
Tells each workspace's weaver, and the chat, that the daemon went down and came back when the restart was not an upgrade: when it happened, whether the shutdown was clean or a crash, which worker turns it cut off and is resuming, and whether a start attempt failed.

## Requirements

### Requirement: The daemon records a durable lifecycle across restarts

The daemon SHALL record, in its own database, when it last booted and which release it booted on; when it begins a shutdown, SHALL record that the shutdown is deliberate and why; and when a start attempt fails, SHALL record that it failed with the reason. These records SHALL survive the restart and SHALL be the only source for deciding whether the previous process shut down cleanly.

While it is serving, the daemon SHALL also record a liveness instant at least once a minute, and when it runs under a service manager that gives it an invocation identifier it SHALL record that identifier with its boot, so that a later boot can bound or look up how the process ended even when it recorded no shutdown.

A shutdown, a reason or a liveness instant recorded before the previous boot SHALL NOT be attributed to the previous process: it belongs to an earlier one.

#### Scenario: A clean restart

- **WHEN** a daemon that recorded a boot then records a shutdown starts again
- **THEN** the new boot can tell the previous process shut down cleanly

#### Scenario: A crash

- **WHEN** a daemon starts and the previous process recorded a boot but no shutdown after it
- **THEN** the new boot can tell the previous process did not shut down cleanly

#### Scenario: A failed start attempt

- **WHEN** a start attempt fails and a later attempt succeeds
- **THEN** the successful boot reports the failed attempt and its reason

#### Scenario: The very first boot

- **WHEN** a daemon starts with no lifecycle record at all
- **THEN** it records a boot and reports no restart

#### Scenario: A stale shutdown from an earlier process is not reused

- **WHEN** the lifecycle holds a shutdown at 02:10:34.237 with reason `SIGTERM`, the previous boot was at 02:10:34.638, and the previous process then crashed without recording a shutdown
- **THEN** the new boot reports the previous process as not clean, with no down time and no shutdown reason taken from the 02:10:34.237 record

#### Scenario: The serving process leaves a liveness trail

- **WHEN** the daemon has been serving for more than a minute
- **THEN** its lifecycle record holds a liveness instant no older than a minute

### Requirement: A non-upgrade restart is announced to the weaver and the chat

On boot, unless the restart was an upgrade, the daemon SHALL enqueue one wake for each loaded workspace's weaver and post one short line on that workspace's primary chat thread through the channel path. The wake SHALL carry when the daemon went down and came back, whether the shutdown was clean, the failed start attempts since the previous boot with their count and last reason, and every worker turn the restart cut off — the worker, its ticket and its run — and SHALL say those turns are resuming.

The wake SHALL come from the system, not a human, and SHALL be idempotent per boot, so that announcing one restart twice cannot enqueue a second wake.

#### Scenario: A clean restart wakes each weaver once

- **WHEN** the daemon comes back after a clean shutdown that is not an upgrade
- **THEN** each loaded workspace's weaver gets one wake naming the down and up times, the clean shutdown, and the turns that were interrupted and are resuming, and the chat gets one short "back up" line

#### Scenario: A crash is reported as unclean

- **WHEN** the previous process left no clean-shutdown record
- **THEN** the wake and the line say the shutdown was unclean rather than clean

#### Scenario: A failed start is named

- **WHEN** a start attempt failed before this boot and a later one succeeded
- **THEN** the wake reports the failed start attempt and its reason

#### Scenario: The first boot is not a restart

- **WHEN** the daemon starts for the first time and has no previous boot record
- **THEN** no restart notice is posted and no wake is enqueued

### Requirement: An upgrade restart keeps its own announcement and gets no second notice

A boot whose release differs from the release the previous boot recorded SHALL be treated as an upgrade restart: the existing `daemon.upgraded` announcement SHALL stand, and no restart notice SHALL be posted or enqueued for it. A later restart that comes back on the same release SHALL be announced as a restart.

#### Scenario: Coming back on a new release

- **WHEN** the daemon boots on a release different from the one the previous boot recorded
- **THEN** only the upgrade announcement is posted, and no restart wake or line is added

#### Scenario: A restart after an upgrade

- **WHEN** the daemon announced an upgrade on one release and later restarts on that same release
- **THEN** the later restart is announced as a restart

### Requirement: The weaver's instructions say what to do with a restart wake

The weaver's always-loaded instructions and skill SHALL describe the restart wake — source `system`, payload `kind: daemon.restarted` — and SHALL say to relay one short paragraph to the human from it (when it went down and came back, clean or crash, the turns that were interrupted and are resuming, and any failed start) and then carry on, adding to the chat's "back up" line rather than repeating it. They SHALL say that a null `downAt` means the down time is unknown, that `lastAliveAt` is only an upper bound, and that the weaver must not compute or state an outage length the payload does not carry.

#### Scenario: The instructions name the wake

- **WHEN** the weaver's instructions are rendered
- **THEN** they describe the `daemon.restarted` wake and how to handle it

#### Scenario: The instructions forbid inventing an outage length

- **WHEN** the weaver's instructions are rendered
- **THEN** they say that a null `downAt` is reported as an unknown down time, never as a number

### Requirement: A restart states the outage only as far as it is known

The restart wake and the chat line SHALL report the time the daemon went down, and how long it was down, only when that time is known: from the previous process's own recorded deliberate shutdown, or from the service manager's record of that process's exit. When neither exists, the down time SHALL be reported as unknown — `downAt` null — and SHALL NOT be filled from any other record. The wake SHALL then carry the previous process's last recorded liveness instant, when there is one, as an upper bound on the outage, labelled as a bound and not as the down time. `clean: false` with no known down time SHALL be what drives an "unknown" report.

Where the service manager recorded how the previous process exited, the wake SHALL carry it — the exit kind (exited, killed, dumped), the status or signal, the unit result and the restart counter — and the chat line SHALL name the signal or exit status. A shutdown reason recorded by an earlier process SHALL NOT be reported for a crash. When the exit cannot be determined, the wake SHALL say the reason is unknown rather than guess one.

Looking up the service manager's record SHALL be bounded in time and SHALL NOT delay or fail the boot; when the lookup is unavailable or fails, the report falls back to unknown.

#### Scenario: A crash with no recorded shutdown and no service-manager record

- **WHEN** the previous process booted at 02:10:34.638, crashed without recording a shutdown, the lifecycle still holds a shutdown at 02:10:34.237 from the process before it, and no service-manager record is available
- **THEN** the wake has `clean: false`, `downAt: null` and no shutdown reason, the chat line says the down time is unknown, and no reported time predates the previous boot

#### Scenario: A crash bounded by the last liveness instant

- **WHEN** the previous process crashed without recording a shutdown, its last liveness instant is 19:59:50 and this boot is at 20:00:46
- **THEN** the wake carries `lastAliveAt` 19:59:50 as an upper bound on the outage and `downAt` stays null

#### Scenario: A crash the service manager recorded

- **WHEN** the previous process ran under systemd with a recorded invocation identifier, and the journal for that invocation records `Main process exited` with code `dumped` and status `7`, a unit result `core-dump` and a restart counter of 1
- **THEN** the wake carries `downAt` set to the time of that exit, the exit kind `dumped`, signal `SIGBUS`, unit result `core-dump` and restart counter 1, and the chat line names `SIGBUS` and the down time of about 3 seconds

#### Scenario: The service-manager lookup is unavailable

- **WHEN** the previous process crashed and the journal lookup is unavailable, times out or returns nothing for its invocation
- **THEN** the boot proceeds without delay and the wake reports the exit reason as unknown

#### Scenario: A clean restart keeps its recorded time and reason

- **WHEN** the previous process recorded a deliberate shutdown after its own boot
- **THEN** the wake carries that shutdown's time as `downAt` and its reason, exactly as before

### Requirement: Restart summaries recover by inspecting stored state

For each same-release restart the system SHALL keep the immediate daemon line and the separate Weaver summary in the same workspace primary thread selected for the notice. The Weaver SHALL have a read-only check and an idempotent submission for that restart. Repeated or concurrent submissions SHALL preserve the first stored summary and cause no additional outbound event or channel work. Recovery SHALL leave the immediate line and wake untouched.

#### Scenario: Transport unavailable before submission
- **WHEN** MCP cannot reach the server for a restart summary and later recovers
- **THEN** the Weaver can check that the summary is absent and submit it once, leaving exactly one daemon line and one summary in that primary thread

#### Scenario: Acknowledgement lost after storage
- **WHEN** the server stores the summary and the caller loses the response
- **THEN** a check returns the original message ID and current channel status without sending anything, and a racing submission cannot create another copy

#### Scenario: Independent restarts and workspaces
- **WHEN** two workspaces observe the same boot and later another restart occurs
- **THEN** each workspace can store one line and one summary for each boot, even with identical summary text or unrelated human wakes

#### Scenario: Invalid request
- **WHEN** a caller lacks a matching authorized restart wake or the original notice cannot be verified
- **THEN** the system rejects the request without writing to any thread or exposing an unrelated message

### Requirement: Restart recovery distinguishes storage from external acknowledgement

The tool and Weaver instructions SHALL distinguish absence, confirmed thread storage with current delivery status, and an unavailable or inconclusive check. They SHALL NOT infer external delivery from storage or transport failure. The always-loaded instructions and skill SHALL direct the Weaver to check after interruption, submit only on confirmed absence, and record an actionable unconfirmed outcome when inspection fails. They SHALL forbid blind resends and fallback to ordinary human sends for this relay.

#### Scenario: Stored but pending or failed externally
- **WHEN** the summary exists with pending or failed channel delivery
- **THEN** the Weaver reports storage and the channel state separately and directs inspection of that message without another submission

#### Scenario: Confirmation remains unavailable
- **WHEN** the Weaver cannot establish storage after bounded read-only checks
- **THEN** it records the workspace, boot, uncertainty and how to inspect the primary thread after recovery without another write to chat
