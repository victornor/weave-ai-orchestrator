## Context

VS-892 (a4b7ed86) added single-flight retries and passive keyword status. Its successful fresh-directory probe did not explain the missing cached file. Core sets global Transformers cacheDir and requests Xenova/bge-small-en-v1.5 with q8. In the locked Transformers 4.3.0 source, utils/hub.js skips reading bytes for Node path requests and can throw the reported error after cache lookup yields no usable file or buffer. FileCache.put uses a temporary file and rename. The error alone does not establish why resolution failed or which build produced it.

## Goals / Non-Goals

Restore real scoped results in packaged Node and preserve VS-892 recovery. Keep the 384-dimensional model, pooling, index, tool contracts and lazy startup. Exclude host repairs, cache purges and curation policy changes.

## Decisions

1. Compare package versions, Node entry points and cache settings from the release layout with the locked workspace and VS-892. Reproduce in a scratch config outside the checkout with synthetic notes. Capture the selected file, response status, cache write and lookup, and ONNX session outcome. Compare empty and populated caches across processes. Check structured progress and filesystem errors before considering any text matching.
2. Correct the first demonstrated divergence at the loader or packaging boundary. Prefer a per-load cache_dir and explicit model resolution when cache selection is implicated. If the distributed runtime differs, correct dependency resolution there and exercise that build. Require a failing reproduction and successful replay before claiming a fix. Increasing retry frequency cannot correct persistent resolution errors.
3. Use structured loader events, file state and error codes to describe the failed stage. Provide a bounded safe reason through the existing unavailable and keyword status paths. Keep cache path and retry timing in operator logs. Exclude signed URLs, headers and raw response bodies. Preserve extension handling and cooldown reset.
4. Use temporary caches and controlled resource responses for deterministic regressions. Separately run the packaged loader with real weights and sqlite-vec, checking ranked content and visibility through both tool contexts.

## Risks / Trade-offs

Network conditions can mask a packaging defect. Record cold and offline outcomes separately and flag any unverified path. If reproduction requires live-only evidence, report the missing observation before selecting a speculative fix. Keep large weights outside git and routine test runs.
