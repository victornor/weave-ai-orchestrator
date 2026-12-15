## Context

The Zod schema in `packages/server/src/tools.ts` already validates the minimum and maximum lengths. The tool listing renders that schema as JSON Schema and exposes the parameter description to workers.

## Decisions

Update the existing `reason` field description to include the inclusive range and retain the explanation that the reason comes back with the wakeup. Keep the existing Zod bounds and scheduling handler intact. Check the description in the generated worker tool listing, and exercise both boundary calls through `runTool` using the existing scheduled-wakeup test harness.
