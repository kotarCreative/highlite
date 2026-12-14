# Standalone browser evidence compiler

**This is not the portal embed.** The portal's `/embed/v2.js` records with the SDK and sends a
temporary raw-source ZIP to private Convex storage only on **Stop & upload**. It does not load
the browser compiler, show a review step, save a local ZIP, or send to a relay. Use the
[portal embed guide](../apps/portal/README.md#current-portal-embed-raw-upload) for its snippet,
CSP, and failure behavior. Its optional [server-side processor](../apps/portal/README.md#processing-portal-recordings)
and the [legacy v2 relay](../crates/highlite-relay/README.md) are separate paths.

## Standalone compiler contract

The standalone browser adapter runs the [canonical Rust compiler](../crates/highlite-compiler/README.md)
in a Blob Worker after capture has stopped. Rust owns frame selection, crop planning,
annotation rendering, the ordered report, and the handoff summary. JavaScript orchestrates
loading and I/O; it does not implement evidence rules.

- [`embed-compiler.ts`](../apps/portal/src/lib/embed-compiler.ts) implements the SDK `Processor`
  interface: raw capture in, compiled bundle or `EmbedCompileError` out. It owns lazy loading,
  worker lifetime, validation, safe archive names, output mapping, and the compiled marker.
- `EMBED_COMPILER_LIMITS` owns the browser byte and time budgets: up to 24 frames, 45 seconds
  for compilation, 20 seconds per frame render, and 60 seconds for the whole operation. The
  processor checks returned byte counts before decoding or parsing. `CompileRunner` is
  transport only; the worker checks the effective limits again before allocation and return.
- [`highlite-compiler-wasm`](../crates/highlite-compiler-wasm/README.md) owns the WASM ABI and
  its independent hard ceilings. The browser compiler does not run speech-to-text, `ffmpeg`,
  native transcribers, or video transcoding. It can use a transcript already in the manifest.
- Output includes the compiled manifest, summary, ordered report, optional analysis, selected
  PNGs, and existing audio or video referenced by the manifest. The browser path does not
  write the CLI's `bundle.json`, `scrawl.json`, or contact sheet.

## Failure and privacy

Worker creation, CSP, asset loading, compiler errors, and limit failures must remain visible.
Never mark partial output or a raw SDK fallback as compiled. Standalone raw export is not a
portal fallback. The superseded portal review and relay Send modules have been removed.

The standalone v2 relay accepts a reviewed compiled ZIP and stores its bytes verbatim. Its
ingest and read credentials are distinct. Storage does not attest that the canonical compiler
produced the ZIP. See the [relay guide](../crates/highlite-relay/README.md) for the exact routes,
token roles, and operator-owned retention. The portal's legacy Sessions reader only reads a
dedicated v2 relay; it never ingests or feeds that relay from portal uploads.

Display capture requires explicit permission and uses the browser-selected surface. Turning
off form values does not redact pixels. The compiler removes uncaptured values and option
labels and strips credentials, queries, and fragments from known URL fields on a derived
manifest. This is structured-data hygiene, not pixel redaction or general PII detection.

## CSP and asset delivery

Only a standalone integration using the browser compiler needs the WebAssembly CSP permission
`'wasm-unsafe-eval'` and `worker-src blob:`. Do not use `unsafe-eval`. Allow only the exact script
and compiler-asset origins; allow the exact relay origin only for an integration that sends
directly to its own relay. Use a scoped `style-src` strategy for the SDK and review Shadow DOM
styles. A script nonce does not grant permission to compile WASM or create the worker. Hosts
that cannot grant the required permissions can use the standalone SDK without compilation.

The separate public `/embed/compiler-v2.wasm` asset is served with `application/wasm`,
cross-origin readability without credentials, and cache revalidation rather than immutable
caching. The wildcard CORS header applies only to this public code asset, not to embed config
or captures. The current portal embed never loads this asset.

## Build and verification

Install the Rust `wasm32-unknown-unknown` standard library to build the browser compiler, then
run its optional parity check:

```sh
rustup target add wasm32-unknown-unknown
pnpm --filter @highlite/portal embed:verify
```

The check exercises the canonical capture and form goldens, checks that a sensitive form
marker is absent from compiled output, renders a PNG, and runs the inline worker against the
same Cargo build. Ordinary `pnpm check` runs the worker loading tests independently of the
WASM target or any previous build. The portal build still packages the standalone asset alongside
the raw-upload script; that packaging prerequisite does not make WASM a runtime dependency
of `/embed/v2.js`. `CARGO` selects the toolchain; `HIGHLITE_WASM_PACKAGE` is an exceptional
override for selecting the WASM crate.

Exercise a standalone host's CSP and worker behavior separately from the portal raw-upload
smoke check. WASM transfer size, memory use, mobile/browser support, and runtime/asset version
skew are still standalone integration risks.
