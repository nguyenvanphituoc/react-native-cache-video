---
type: contract
feature: rust-proxy-foundation
repository: CacheFileNamePolicy
source: offline-storage
depends_on: ["[[../domain-model]]"]
status: ready
---

# Contract — CacheFileNamePolicy

`src/Utils/cacheKeyPolicy.ts`: `normalizeCacheKey(url, policy?)`, `keyFor`, `filePathFor(url, folder, prefix, policy?)`.

## Request

| Field | Type | Rule |
|---|---|---|
| `url` | `string \| undefined \| null` | any value; never throws |
| `policy.urlKeyExtractor` | `(url) => string`, optional | custom key; may throw |

## Response — `normalizeCacheKey`

| Field | Rule |
|---|---|
| `key` | registry key; unchanged from 0.5.1 for every input (pitch RH5) |
| `filePath` | a safe file name, never containing a raw address, a path separator or a `..` segment |
| `usedFailSafe` | `true` when the key could not be derived (empty url, malformed url, extractor threw or returned no string) |

| Input | `filePath` |
|---|---|
| default derivation | hash + extension, unchanged from 0.5.1 |
| extractor output that is a safe name | the output, unchanged |
| extractor output that is not a safe name | a hash of the output + the url's extension (new) |
| fail-safe | a hash of the input string, never the raw string (new); an extractor failure keeps the url's extension |

`filePathFor` returns `${folder}${prefix}-${filePath}`; the result always lies inside `folder`.

## Error Cases

| Code | Condition | Status | Handling |
|---|---|---|---|
| `KEY_NOT_DERIVED` | `usedFailSafe` is true inside the proxy request handler | 400 | refused, nothing fetched or written |
