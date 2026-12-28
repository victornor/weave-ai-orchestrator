## Context

The spawn gate in workers/index.ts counts live workers in the role's project. It returns the compatibility code `role_full` despite only enforcing the project cap. The supervisor uses the role name to describe the wait and reuses the start timestamp for throttling.

## Decisions

- Add structured project identity, live count and limit to the existing spawn refusal, using the count that decides admission. The supervisor consumes that evidence for both log and wake. An error lacking admission evidence follows ordinary spawn-error handling. Stored role maxima are configuration values and do not participate in this gate.
- Track the first capacity refusal and last warning separately per pending assignment. Clear the wait when the assignment succeeds, leaves eligibility, changes assignment scope or encounters a different failure. Use the same observation time for timing and reporting within each attempt.
- Keep the existing in-memory lifetime. Report observed elapsed wait beginning with the first refusal in the current supervisor process. Preserve the configured warning interval and existing spawn order.

## Verification

Exercise the production spawn refusal and supervisor reporting with fake time and local fixtures covering eligible and blocked assignments. Check the actual wake text and payload across repeated warnings and after a wait resets.
