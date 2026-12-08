# Scope board — rust-core-proof

| scope_id | topology | use_cases | depends_on | files | lint |
|---|---|---|---|---|---|
| release-runs | CHOWDER | UC-01 | — | 15 | disjoint |
| runtime-checks | LAYER_CAKE | UC-02, UC-03 | release-runs | 5 | disjoint |

Breadboard slices: V1 → release-runs, V2 → runtime-checks.
