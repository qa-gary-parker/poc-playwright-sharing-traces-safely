## trace config: default

| Artifact | Files | Images | DEMO_PASSWORD | DEMO_SESSION | DEMO_API_TOKEN | DEMO_API_KEY |
|---|---|---|---|---|---|---|
| storageState | 1 | 0 | 0 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |
| htmlReport | 24 | 13 | 8 -> 0 / 1 / 0 | 27 -> 0 / 0 / 0 | 6 -> 0 / 0 / 0 | 8 -> 0 / 4 / 0 |
| other | 1 | 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |
| har | 1 | 0 | 0 -> 0 / 0 / 0 | 6 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 |
| trace | 4 | 13 | 7 -> 0 / 1 / 0 | 27 -> 0 / 0 / 0 | 6 -> 0 / 0 / 0 | 8 -> 0 / 4 / 0 |

Cells: raw -> after patterns / no-propagate / env.
- scrub patterns: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.
- scrub no-propagate: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.
- scrub env: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.

## trace config: no-snapshots

| Artifact | Files | Images | DEMO_PASSWORD | DEMO_SESSION | DEMO_API_TOKEN | DEMO_API_KEY |
|---|---|---|---|---|---|---|
| storageState | 1 | 0 | 0 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |
| htmlReport | 24 | 0 | 5 -> 0 / 1 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |
| other | 1 | 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |
| har | 1 | 0 | 0 -> 0 / 0 / 0 | 6 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 |
| trace | 4 | 0 | 4 -> 0 / 1 / 0 | 1 -> 0 / 0 / 0 | 1 -> 0 / 0 / 0 | 0 -> 0 / 0 / 0 |

Cells: raw -> after patterns / no-propagate / env.
- scrub patterns: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.
- scrub no-propagate: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.
- scrub env: exit 0; 4 of 4 scrubbed traces open with the same action count as the raw trace.
