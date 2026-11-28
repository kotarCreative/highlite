# Highlite Linux desktop shell

A small GTK 3 status and control window with a real `StatusNotifierItem`
(system tray) icon. It supervises its own loopback `highlite-relay` child and
exposes native lifecycle controls. It does not embed a browser, serve a relay
dashboard, or place the relay read token in a UI or URL.

This is an MVP, not macOS parity. It is intentionally isolated under
`apps/linux/` and has its own Cargo workspace and lockfile, so it does not add
Linux desktop dependencies to the root relay/compiler build.

## What works

- Tray icon through the host's StatusNotifierWatcher/StatusNotifierHost. On
  Omarchy this is the quickshell bar; no GNOME AppIndicator extension is
  assumed. The implementation is `ksni` over D-Bus, not XEmbed.
- Tray status line and tooltip: stopped, starting, running (loopback port), or
  needs attention.
- Tray actions: **Show Status**, **Start Relay**, **Stop Relay**,
  **Restart Relay**, and **Quit Highlite**. Left-click shows the status window.
- A native GTK status and control view with the relay state, useful error
  detail, Start/Stop/Restart/Quit buttons, and the private capture directory.
- No embedded WebKitGTK view and no relay-served dashboard. The relay starts
  without `--ui`, so the local API is available for SDK and CLI ingestion and
  read probes, but `/` is not a browser UI.
- Closing the window hides it while the tray is available. With no working
  tray host, closing the window quits instead of leaving an unreachable app.
- Single instance through `GtkApplication`/GApplication. Launching the app again
  activates the primary window; it does not start a second relay.
- Owned relay lifecycle: the app spawns the relay itself, only stops that child,
  forwards SIGTERM first, and uses `PR_SET_PDEATHSIG` so a crashed shell does not
  leave a relay behind.
- Private configuration and data:
  - `~/.config/highlite/linux/relay.env` (mode 0600)
  - `~/.config/highlite/linux/` provider/Jira config for this app (mode 0700)
  - `~/.local/share/highlite/linux/` capture data (mode 0700)
  - `HIGHLITE_DESKTOP_CONFIG_DIR` and `HIGHLITE_DESKTOP_DATA_DIR` override the
    roots for isolated runs and tests.
- 32-byte random read and ingest tokens, generated from `/dev/urandom`. The
  relay runs on an ephemeral loopback port with explicit
  `HIGHLITE_RELAY_ALLOWED_HOSTS` and `HIGHLITE_RELAY_ALLOWED_ORIGINS`.
- Token-bearing startup output from the relay is redacted before it reaches the
  app log. The app prints only `relay ready at http://127.0.0.1:<port>/ (token
  withheld)`. The read token is used for the app's own authentication probe and
  is never displayed, copied to a URL, or logged.
- Relay binary resolution:
  1. `HIGHLITE_RELAY_BIN`
  2. `highlite-relay` next to the app binary
  3. `../lib/highlite/highlite-relay` / `../libexec/highlite/highlite-relay`
  4. `target/{release,debug}/highlite-relay` in this repository
  5. `highlite-relay` on `PATH`
- Branded Linux icons derived from `apps/macos/Resources/AppIcon.svg` plus a
  small transparent tray marker. The macOS icon pipeline is untouched.

## Build requirements

The app needs only GTK 3 development files. It deliberately does not need
WebKitGTK or libappindicator: there is no embedded browser, and tray support is
pure Rust over D-Bus.

Arch Linux / Omarchy:

```sh
# Usually already installed on Omarchy.
sudo pacman -S --needed gtk3
```

Debian/Ubuntu:

```sh
sudo apt install build-essential pkg-config libgtk-3-dev
```

The standalone workspace uses the repository's Rust 2024 toolchain.

## Build and run from source

```sh
cargo build -p highlite-relay
cargo build --manifest-path apps/linux/Cargo.toml
HIGHLITE_RELAY_BIN="$PWD/target/debug/highlite-relay" \
  apps/linux/target/debug/highlite-desktop
```

Or use the helper, which builds release binaries:

```sh
apps/linux/scripts/build.sh
HIGHLITE_RELAY_BIN="$PWD/target/release/highlite-relay" \
  apps/linux/target/release/highlite-desktop
```

On first launch the app starts its own relay and shows the native status view.
It does not import `~/.config/highlite` from the relay CLI or macOS app; this
MVP keeps provider and Jira configuration in `~/.config/highlite/linux` so a
first run cannot consume live integrations.

If `highlite-relay` is missing, the window shows the exact remediation instead
of exiting silently. Set `HIGHLITE_RELAY_BIN` or install the bundled relay with
the install script.

## Install for the current user

```sh
apps/linux/scripts/install.sh
```

This installs:

```text
~/.local/bin/highlite-desktop
~/.local/lib/highlite/highlite-relay
~/.local/share/applications/com.highlite.Highlite.desktop
~/.local/share/icons/hicolor/{128,256,512}x*/apps/com.highlite.Highlite.png
```

The install is opt-in and does **not** enable autostart. The desktop entry uses
an absolute `Exec` path so it works even when `~/.local/bin` is not on `PATH`.
A system-wide prefix can be selected with `--prefix`, but the script itself does
not use sudo.

## Configuration and security notes

`relay.env` is app-owned for the keys the app needs: bind address, data/config
roots, read and ingest tokens, allowed host, and allowed origin. Unknown lines
and comments are preserved so optional relay settings can live in the same file.
Existing valid read/ingest token values are preserved across launches; invalid
or empty values are regenerated. The file is written through a mode-0600
temporary file in the same directory and atomically renamed. Symlink
destinations are rejected.

Older versions of this shell wrote `HIGHLITE_RELAY_UI=true` into `relay.env`
for the embedded dashboard. That setting is removed during the next rewrite and
is never written or passed to the relay again. It is not accepted as app
configuration; an operator who manually adds an active
`HIGHLITE_RELAY_UI=` line will have it pruned on the next launch. Commented
notes are left untouched.

The app removes ambient `HIGHLITE_*` variables from the relay child so a shell
or previous installation cannot silently override the app-owned env file. The
relay child runs under umask 077 for its config and data files.

The relay tokens stay in the private mode-0600 `relay.env` file because the
relay requires them there. The app uses the read token only for its loopback
authentication probe; neither token is printed, placed in a URL, or shown in the
GTK or tray UI.

## Tests

Fast unit tests and real-relay integration tests, plus the Linux-only formatting
and clippy gate:

```sh
apps/linux/scripts/check.sh
```

The integration tests start a real `highlite-relay` on an isolated port and
check health, read/ingest token separation, env/data permissions, legacy
`HIGHLITE_RELAY_UI` pruning, absence of the relay UI and `--ui`, missing binary
handling, port conflicts, and that stopping the owned child leaves no process
behind. They locate the relay through `HIGHLITE_RELAY_BIN` or the repository
build; build it first with `cargo build -p highlite-relay`.

End-to-end desktop smoke test (needs a graphical session with a
StatusNotifierWatcher and `busctl`, `curl`, and Python 3):

```sh
apps/linux/scripts/smoke.sh
```

The smoke test uses a unique application id (`HIGHLITE_DESKTOP_APP_ID`, test
only; the installed app uses `com.highlite.Highlite`), private temporary
config/data, a fresh port, and checks:

- relay readiness and `/healthz`;
- authorized and unauthenticated API access;
- that the relay UI is absent (`/` returns 404) and `--ui` is not passed;
- config/data/env permissions and legacy UI-flag pruning;
- token redaction in the app log;
- StatusNotifierItem registration with the running watcher;
- tray menu labels and real Stop Relay / Start Relay menu actions;
- duplicate launch activates the primary without creating a second relay;
- SIGTERM stops the shell and its owned relay.

If the desktop has no StatusNotifierWatcher, the smoke test stops with a clear
failure rather than claiming the tray works. `--allow-missing-tray` runs the
same lifecycle and menu-object checks in a degraded mode; it still exercises
Stop Relay and Start Relay through the item's D-BusMenu, but skips the
host-registration assertion.

## Manual verification

1. Start the app from a terminal or the installed desktop entry.
2. Confirm the highlighter marker appears in the bar's tray area and the
   tooltip says `Highlite` with `Relay running on 127.0.0.1:<port>`.
3. Click the marker; the native status window should appear.
4. Open the tray menu and choose **Stop Relay**; the window should show the
   stopped state and the relay process should disappear.
5. Choose **Start Relay**; a new port should appear in the status window.
6. Launch the app a second time; the existing window should focus and only one
   `highlite-relay` child should exist.
7. Choose **Quit Highlite**; both shell and owned relay should exit.

Visual verification requires actually viewing the bar/window. An automated
screenshot is not part of the smoke test because compositor screenshot support
varies by session and must not be assumed.

## Known gaps / macOS parity

- No macOS Settings, OpenCode review window, activity view, narration/Parakeet
  provisioning, embed snippet generator, capture launcher, or capture-content
  viewer is implemented natively. This shell intentionally shows relay status
  and controls only; it does not render captures.
- No relay-served browser dashboard is launched or embedded. Use the relay API
  directly for SDK/CLI workflows.
- No autostart toggle. The install script never enables it.
- No native notifications, status-bar menu extras beyond the SNI menu, global
  shortcuts, login item, updater, code signing, or packaged `.deb`/Flatpak/AppImage
  yet.
- No Windows shell. The architecture remains open to a shared shell later, but
  this increment is Linux-only.
- No sharing of the macOS app's Keychain-backed tokens or its provider config.
  Linux tokens live in the mode-0600 relay env file.
- The relay is expected to be a local development/production binary. A packaged
  release should bundle and sign it deliberately; the install helper currently
  copies an unsigned local build.
- Wayland focus stealing prevention may require the compositor to honor the
  activation request when raising an already-hidden window. The app requests
  presentation; it does not force focus.

## Icon assets

`assets/highlite.svg` is derived from
`apps/macos/Resources/AppIcon.svg`. Regenerate the committed PNGs with:

```sh
apps/linux/scripts/generate-icons.sh
```

This requires `rsvg-convert`. The tray SVG is
`assets/highlite-tray.svg`; the generated 22/24/32/44/48/64 px PNGs are embedded
in the binary as StatusNotifier pixmaps.

## Licensing

The Linux shell source is MIT, matching the repository. It uses GTK 3 under its
respective license and `ksni` (Unlicense) for the StatusNotifierItem
implementation. The highlighter artwork is part of the Highlite brand assets in
this repository.
