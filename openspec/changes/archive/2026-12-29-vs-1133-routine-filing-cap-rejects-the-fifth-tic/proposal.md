## Why

A `file_work` routine with `maxTicketsPerFire: 8` rejected its fifth ticket during one fire because the filing cap counted open routine-originated tickets left over from earlier fires. The error also reported only the configured limit ("at most 8 per fire"), hiding that the remaining budget had already been consumed. A weaver that supplies its own `originKind`/`originFingerprint` can also escape the count entirely.

## What Changes

- Count `maxTicketsPerFire` only against tickets originated by the current fire, not open tickets from earlier fires of the same routine.
- Always stamp routine filings with `origin_kind = 'routine'` and an origin fingerprint under the routine's prefix, overriding caller-supplied values that would evade the count.
- Report the actual filed count, configured limit, and remaining budget in the rejection error and its details.
- Keep the existing default (3 when `maxTicketsPerFire` is omitted on a `file_work` fire) and the 8 maximum; no schema change.

## Capabilities

### New Capabilities

### Modified Capabilities

- `routines/conductor-outcome`: the fan-out cap requirement counts per fire, stamps every routine filing consistently, and reports real remaining budget.
