# Capture processor

`apps/capture-processor` is the optional, private, workspace-pinned processor for portal
recordings. It polls the Convex raw-source queue, treats every uploaded ZIP as untrusted,
compiles it with the canonical [`highlite-compiler`](../../crates/highlite-compiler), and
publishes only selected frame PNGs and their captions/narration to a persistent private
directory. A separate read surface serves those artifacts to the portal Worker.

It is not the portal, not the legacy relay, and not a browser path. It does not receive raw
uploads from browsers, does not expose Convex storage, and does not publish raw source, full
bundles, audio, video, or public links. The first deployment covers one Convex deployment and
one Better Auth organization.

## What it does

1. Polls `GET /api/capture-upload/work` with the processor bearer token, oldest first.
2. Downloads one bounded source ZIP at a time from
   `GET /api/capture-upload/source?id=<sessionId>`.
3. Extracts it under hard limits with no symlinks, traversal, duplicates, or encrypted entries.
4. Transcribes narration locally when explicitly configured and the source already has no
   transcript. Empty ASR output remains empty; the processor never invents narration.
5. Compiles with the canonical compiler and atomically publishes only `frames/` plus
   `processor.json`.
6. Acknowledges `processed` only after publication. Definitively invalid archives are
   acknowledged `failed`; transient failures leave the job queued.

A source without narration still compiles. `processor.json` then reports
`transcriptAvailable: false` and every frame has an empty `transcript`.

## Artifact read contract

The read surface is served by the processor, normally behind an operator's TLS reverse proxy.

| Route                                 | Response                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /recordings/{id}`                | `{"frames":[{"index":1,"timestampMs":12000,"caption":"marked","transcript":"Look here"}],"transcriptAvailable":true}` |
| `GET /recordings/{id}/frames/{index}` | `image/png` bytes for that exact index                                                                                |

`{id}` must match `^cap_[A-Za-z0-9_-]{20,64}$`. Frame indexes are **one-based** and match the
compiler's frame numbering and the existing relay convention. Unknown or expired recordings
return an opaque `404`. Every response is `Cache-Control: no-store`, `Pragma: no-cache`, and
`X-Content-Type-Options: nosniff`.

Authentication is independent of the Convex processor token:

- `Authorization: Bearer <HIGHLITE_CAPTURE_ARTIFACT_TOKEN>` is required.
- Any request carrying an `Origin` header is rejected.
- No CORS headers are emitted.
- The token is compared in constant time.
- The service is single-tenant. The portal Worker must pin the organization and keep the
  artifact token server-side; it must never appear in a snippet, browser bundle, or `VITE_`
  value.

Artifacts expire at the source's original seven-day deadline (`expiresAt` from the queue).
Expired directories are not served and are reaped by the same hourly reaper that removes stale
temporary directories. Convex removes the raw ZIP when the processor reports a terminal
outcome; the processor removes raw/bundle/audio/video files before publishing.

## Configuration

All values are server-side environment variables. There are no browser values and no `VITE_`
names.

| Variable                                            | Required       | Meaning                                                                    |
| --------------------------------------------------- | -------------- | -------------------------------------------------------------------------- |
| `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`                  | yes            | Convex queue/source/outcome bearer; 32-512 URL-safe characters             |
| `HIGHLITE_CAPTURE_CONVEX_SITE`                      | yes            | Exact Convex `.site` origin, HTTPS (loopback HTTP allowed for local tests) |
| `HIGHLITE_CAPTURE_ARTIFACT_TOKEN`                   | yes            | Independent artifact-read bearer; must differ from the processor token     |
| `HIGHLITE_CAPTURE_ARTIFACT_DIR`                     | yes            | Absolute private persistent directory; `chmod 700`                         |
| `HIGHLITE_CAPTURE_ARTIFACT_BIND`                    | no             | `IP:port`, default `127.0.0.1:8789`                                        |
| `HIGHLITE_CAPTURE_ARTIFACT_ALLOW_NON_LOOPBACK`      | no             | Set to `1` to bind a non-loopback address                                  |
| `HIGHLITE_CAPTURE_POLL_INTERVAL_SECONDS`            | no             | Default `15`, 1-3600                                                       |
| `HIGHLITE_CAPTURE_ARTIFACT_REAP_INTERVAL_SECONDS`   | no             | Default `3600`, 60-86400                                                   |
| `HIGHLITE_CAPTURE_TRANSCRIBE`                       | no             | `off` (default), `parakeet`, or `whisper`                                  |
| `HIGHLITE_CAPTURE_LANGUAGE`                         | no             | Optional ASR language hint                                                 |
| `HIGHLITE_COMPILER_BIN`                             | when ASR is on | Canonical `highlite-compiler` binary path or name                          |
| `HIGHLITE_CAPTURE_ASR_TIMEOUT_SECONDS`              | no             | Default `600`, 1-86400                                                     |
| `HIGHLITE_PARAKEET_BIN` / `HIGHLITE_PARAKEET_MODEL` | parakeet       | Local parakeet.cpp binary and GGUF model                                   |
| `HIGHLITE_WHISPER_BIN` / `HIGHLITE_WHISPER_MODEL`   | whisper        | Local whisper.cpp binary and model                                         |
| `HIGHLITE_FFMPEG`                                   | no             | Optional ffmpeg path used by the compiler adapters                         |

Startup fails closed for a missing/weak/reused token, a non-absolute or group/world-accessible
artifact directory, a bare-site URL with a path/query/credentials, a non-loopback plain-HTTP
Convex origin, or a non-loopback artifact bind without the explicit opt-in.

There is no generic ASR command backend and no default remote transcription endpoint. The
processor runs only the configured local Parakeet/Whisper path through the canonical compiler
CLI, with a strict timeout and a sanitized environment.

## Build and run

From the repository root:

```sh
cargo build --release -p capture-processor
```

Build the compiler binary too only when ASR is enabled:

```sh
cargo build --release -p highlite-compiler
```

Example local run:

```sh
install -d -m 700 /tmp/highlite-capture-processor

HIGHLITE_CAPTURE_PROCESSOR_TOKEN="$LOCAL_CONVEX_PROCESSOR_TOKEN" \
HIGHLITE_CAPTURE_ARTIFACT_TOKEN="$LOCAL_ARTIFACT_READ_TOKEN" \
HIGHLITE_CAPTURE_CONVEX_SITE="http://127.0.0.1:3211" \
HIGHLITE_CAPTURE_ARTIFACT_DIR="/tmp/highlite-capture-processor" \
HIGHLITE_CAPTURE_ARTIFACT_BIND="127.0.0.1:8789" \
./target/release/highlite-capture-processor
```

Generate each local token independently with `openssl rand -hex 32`. Use the same
processor token in local Convex and the same artifact read token in the local Worker.

For a real deployment, run one instance as an unprivileged account with its own private,
capacity-limited directory. Put the read route behind TLS and point the portal Worker at it:

- `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` — processor HTTPS origin (loopback HTTP only for local work)
- `HIGHLITE_CAPTURE_ARTIFACT_TOKEN` — the same read token
- `HIGHLITE_CAPTURE_ARTIFACT_ORG_ID` — the same Better Auth organization ID as the processor pin

Do not share a data directory, token, Convex deployment, or organization pin between
environments. Do not point the processor at the legacy relay.

With local Parakeet:

```sh
HIGHLITE_CAPTURE_TRANSCRIBE=parakeet \
HIGHLITE_COMPILER_BIN="$PWD/target/release/highlite-compiler" \
HIGHLITE_PARAKEET_BIN=/opt/parakeet/parakeet-cli \
HIGHLITE_PARAKEET_MODEL=/opt/parakeet/model.gguf \
HIGHLITE_FFMPEG=/usr/bin/ffmpeg \
./target/release/highlite-capture-processor
```

## Safety properties

- **Untrusted archive.** The source must be a real ZIP starting at offset 0. It is bounded to
  12 MiB compressed, 256 MiB decompressed, 2,048 files, 4,096 entries, and 64 MiB per file.
  Absolute paths, `..`, backslashes, control characters, duplicate names, symlinks, devices,
  encryption, and unsupported compression methods are rejected.
- **No arbitrary executable.** Uploaded content is never executed. The only child process is
  the configured canonical compiler `transcribe` adapter, with fixed arguments, a cleared
  environment, and a wall-clock timeout. It runs in its own process group so ffmpeg/ASR
  descendants are killed on timeout, and stderr is drained without being logged or retained.
- **No path escape.** Manifest frame/media paths are canonicalized and must stay inside the
  extracted capture before the compiler reads them. Extracted trees and published trees are
  checked for symlinks and non-regular entries.
- **Atomic publication.** Output is assembled in a hidden temporary directory under the
  artifact root, reduced to `frames/` plus `processor.json`, permission-hardened, fsynced, and
  renamed into place. A published directory is never modified in place. Re-processing the same
  session ID reuses a complete unexpired directory and only repeats the acknowledgement.
- **Single sequential instance.** Startup takes an exclusive lock on
  `<artifact-dir>/.processor.lock`; a second instance on the same directory fails. One job is
  downloaded, compiled, published, and acknowledged at a time.
- **Bounded read surface.** Only the two routes above exist. There is no directory listing,
  health route, raw export, bundle download, or public URL. The read handler maps a numeric
  index to a validated stored path instead of joining user input into the filesystem.
- **No sensitive logs.** The processor logs only the opaque session ID and a generic failure
  class. Tokens, URLs, titles, transcript text, selectors, and stderr are not logged.

## Tests

The crate has unit and integration-style tests for:

- secret/ID validation and secure URL/bind/directory configuration;
- ZIP traversal, absolute paths, backslashes, symlinks, duplicate names, schema mismatch,
  manifest media escapes, and compressed/decompressed caps;
- artifact DTO shape, one-based frame lookup, expiry, removal, and reaping;
- bearer/Origin enforcement, no-store headers, no CORS, and opaque 404s;
- bounded child-process success, timeout/group kill, non-zero exit, and output caps;
- the full poll → extract → compile → publish → acknowledge path with a fake queue,
  including idempotent re-acknowledgement and no-narration behavior.

Run:

```sh
cargo test -p capture-processor
cargo clippy -p capture-processor --all-targets -- -D warnings
cargo fmt -p capture-processor -- --check
```

## Current gaps

- This repository does not deploy or host the processor, and no hosted end-to-end run is
  claimed. The portal Worker's read routes and org pin are outside this crate.
- The read service has no built-in rate limiter; keep it loopback/private, require TLS at the
  proxy, and add proxy-level bounds if exposed beyond one Worker.
- ASR, compiler, render, and disk failures are treated as transient and leave the job queued
  until the source expires. Only archive/manifest validation failures are terminal `failed`.
  An operator should watch the queue if a capture is known to be corrupt at the image level.
- One processor and one artifact directory serve one organization. It is not a multi-tenant
  service.
