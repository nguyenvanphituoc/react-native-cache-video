---
type: usecase
feature: rust-proxy-foundation
id: UC-04-SafeCacheFileNames
bounded_context: local-proxy
actor: System
entities: [CacheFileName]
repositories: [CacheFileNamePolicy]
domain_events_emitted: []
tags: [A3, storage]
depends_on: ["[[../domain-model]]", "[[../contracts/cache-file-name.contract]]"]
status: ready
---

# Use Case: Name cached files safely

## Summary
Every cached file gets a safe name inside the cache folder; a request whose key cannot be derived is refused.
Breadboard: N7, N8, S2. Requirements: REQ-4, REQ-13, REQ-14, REQ-24, REQ-25.

## Preconditions
- A proxied request reaches the built-in handler, or an API call (prefetch, pin, remove) asks for a file path.

## Input
```typescript
interface FileNameInput { url: string | undefined | null; policy?: { urlKeyExtractor?: (url: string) => string } }
```

## Steps
```
1. Derive key and file name (cacheKeyPolicy.normalizeCacheKey).
2. Custom extractor output: safe name → keep; unsafe → hash it.
3. Fail-safe (empty, malformed, extractor threw) → file name is a hash of the input, usedFailSafe = true.
4. Request handler (ProxyCacheManager.addRequestHandlers): usedFailSafe → 400, nothing fetched or written.
5. filePathFor joins folder + prefix + file name.
```

## Output
```typescript
interface NormalizeCacheKeyResult { key: string; filePath: string; usedFailSafe: boolean }
```

## System Flow
```
[N6 dispatcher] → [N8 addRequestHandlers] → [N7 normalizeCacheKey] → S2 cache folder
                         └→ usedFailSafe → 400
```

## Invariants
- [INV-01] No file name equals or contains a raw web address.
- [INV-02] Every path from `filePathFor` lies inside the cache folder.
- [INV-03] Default-derived and safe custom file names are identical to 0.5.1, so a 0.5.1 cache entry is found again.
- [INV-04] The registry key is identical to 0.5.1 for every input.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `KEY_NOT_DERIVED` | fail-safe inside the proxy request handler | 400 | refused, nothing fetched or written |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | jest: empty url, malformed url, throwing extractor, extractor returning the url | no file name contains `://` or `/` | D1: INV-01 |
| TS-INV-02 | test | jest: extractor returning `../../x`, `a/b`, `..`, `a\b` | resolved path starts with the folder and has no `..` segment | D1: INV-02 |
| TS-INV-03 | test | jest: fixed 0.5.1 inputs (default and safe custom) against recorded 0.5.1 file names | identical | D1: INV-03 |
| TS-INV-04 | test | jest: `keyFor` over the same inputs | identical to 0.5.1 | D1: INV-04 |
| TS-ERR-KEY_NOT_DERIVED | test | jest: request handler with an extractor that throws | 400, no download started | D2 |
| TS-REQ-url-missing | test | jest: `normalizeCacheKey(undefined)` | no throw, safe file name, usedFailSafe true | D3 |
