# Shared compiler fixtures

These files are the language-neutral contract for the compiler.

- `capture.json` — a legacy `CompileInput` example: manifest plus viewport. It intentionally has
  no form events or capture-time event links so legacy input stays covered.
- `form-capture.json` — a `CompileInput` with semantic form actions, environment context, and
  exact event-to-frame links.
- `expected-report.json` — the golden report-ready action list for `form-capture.json`.
- `expected-bundle.json` — the golden `CompiledBundle` output.
- `expected-scrawl.json` — the golden Scrawl v1 subset output.

The golden files were originally produced by the TypeScript reference implementation before it
was removed. They are now committed regression fixtures, not generated artifacts. The Rust crate
checks them in `tests/golden.rs`, `tests/report.rs`, and `tests/cli.rs`. Any future port should
compile `capture.json` and match the expected JSON, with numbers compared as f64 (`1` and `1.0`
are equivalent).

When the contract changes, update `capture.json`, run the compiler, review the output diff
carefully, and commit the new golden files deliberately.

## Versioned processor contract fixtures

`fixtures/contracts/v1/` is the shared synthetic contract for the host-to-processor and
processor-to-portal boundaries. Every file has a `contract` name and an integer `version`.
Consumers must reject or ignore a version they do not implement; adding a field does not change
`version`, but changing a field's meaning, removing a field, or tightening a bound does.

| Contract             | File                      | Producer / consumer exercised by                                    |
| -------------------- | ------------------------- | ------------------------------------------------------------------- |
| `processor-claim`    | `processor-claim.json`    | Convex `/claim` handler; Rust claim response codec                  |
| `processor-outcome`  | `processor-outcome.json`  | Convex `/outcome` handler; Rust outcome request and acknowledgement |
| `processor-recovery` | `processor-recovery.json` | Convex durable lease/retry lifecycle; Rust client assumptions       |
| `artifact-read`      | `artifact-read.json`      | Rust artifact store; portal artifact parser                         |
| `raw-upload`         | `raw-upload.json`         | Convex upload handler; SDK raw-upload response parser               |

The cases are synthetic and contain no real capture data. `valid` entries must be accepted.
`invalid` entries must be rejected at the boundary named by `boundary` (`producer`, `consumer`,
or `both`). Recovery values describe observable status codes and bounded backoff, not internal
implementation details.

Compatibility rules:

- The processor and portal may run different releases during a rollout. A consumer keeps
  accepting the previous `v1` field set; a producer only adds optional fields within `v1`.
- The claim lease header, outcome status values, retry classes, frame cap, and upload response
  status are wire values. Treat them as frozen in `v1`.
- When a new wire value or changed bound is required, add `fixtures/contracts/v2/` and make both
  sides understand both versions before removing `v1` fixtures and code.
- The Rust and TypeScript tests read these same files, so a change that passes on one side and
  fails on the other is a real cross-language compatibility break.
