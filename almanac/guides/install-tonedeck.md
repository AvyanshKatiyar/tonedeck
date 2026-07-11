---
title: "Install ToneDeck on a New Mac"
summary: "Run scripts/install.sh to wire the daemon, CLI, panic script, Claude skill, and Desktop launcher onto a fresh Mac, and use scripts/uninstall.sh to remove them while keeping all saved presets and state."
topics: [guides, install]
sources:
  - id: install-sh
    type: file
    path: scripts/install.sh
  - id: uninstall-sh
    type: file
    path: scripts/uninstall.sh
  - id: install-skill-sh
    type: file
    path: scripts/install-skill.sh
  - id: readme
    type: file
    path: README.md
---

Installing ToneDeck means turning a cloned repository into a running background
service: a LaunchAgent that keeps the Fastify daemon alive, a `tonedeck` CLI on
your `PATH`, a `tonedeck-panic` script that can restore audio even if the
daemon is dead, a Claude Code skill symlinked into `~/.claude/skills`, and an
optional double-clickable `ToneDeck.app` on the Desktop. All of this is done by
one idempotent script, `scripts/install.sh`, and can be fully reversed with
`scripts/uninstall.sh` without touching any saved preset or log
[@install-sh][@uninstall-sh].

## Before you run it

ToneDeck routes real system audio through a virtual loopback device and an
external DSP process, so three Homebrew packages have to exist first, plus a
recent Node:

```sh
brew install blackhole-2ch      # virtual loopback device (routes system audio in)
brew install camilladsp         # the DSP engine (built on 4.x)
brew install switchaudio-osx    # output-device switching
# Node.js >= 22
```

`blackhole-2ch` is the capture device every profile's `captureDeviceName`
points at, `camilladsp` is the biquad EQ engine the daemon drives, and
`switchaudio-osx` gives the daemon and the panic script a way to read and set
the macOS output device from the command line [@readme].

## Run the installer

```sh
git clone https://github.com/AvyanshKatiyar/tonedeck && cd tonedeck
./scripts/install.sh
```

The script is zsh, `set -euo pipefail`, and safe to re-run — every step
checks the current state before acting. It accepts three flags: `--dry-run`
(print what would happen without executing anything), `--no-build` (skip
`npm install && npm run build`, useful if the repo is already built), and
`--no-launcher` (skip creating the Desktop app) [@install-sh].

Internally it works through ten steps in order:

1. **Build** — `npm install && npm run build` (skipped with `--no-build`).
2. **Create data directories** — `mkdir -p ~/.tonedeck/logs`.
3. **Seed `state.json`** — if `~/.tonedeck/state.json` doesn't exist yet and a
   legacy `~/camilladsp/last-real-output.txt` does, the installer seeds the new
   state file's `lastRealOutput` from it so the panic path has a real device to
   restore to on first run.
4. **Install the CLI wrapper** — writes a small shim to
   `/opt/homebrew/bin/tonedeck` (or `/usr/local/bin` on Intel) that execs
   `node packages/cli/dist/index.js "$@"`.
5. **Install `tonedeck-panic`** — copies `scripts/tonedeck-panic` to the same
   bin directory and makes it executable.
6. **Install the Claude Code skill** — runs `scripts/install-skill.sh`.
7. **Clear port 5055 occupants** — boots out any loaded legacy
   `com.avyansh.ft1pro.album-switcher` LaunchAgent and migrates a pre-rename
   `com.avyansh.tonedeck.daemon` label if present, so nothing else is still
   holding the daemon's port.
8. **Generate and boot the daemon LaunchAgent** — the plist for
   `com.tonedeck.daemon` is generated on the spot (not shipped in the repo) so
   the `node` path and repo path are correct for this machine, then
   `launchctl bootstrap`/`kickstart` loads it.
9. **Create the Desktop launcher** — builds `~/Desktop/ToneDeck.app` via
   `scripts/make-launcher.sh` unless `--no-launcher` was passed.
10. **Verification** — polls `http://127.0.0.1:5055/api/health` for up to 20
    seconds, then runs `tonedeck doctor` and prints the URL to open
    [@install-sh].

The generated LaunchAgent plist sets `KeepAlive` only on unsuccessful exit and
sets `AbandonProcessGroup` so CamillaDSP, which the daemon spawns detached,
keeps running even if the daemon itself restarts — control-plane restarts must
never mean silence [@install-sh]. This launch-agent design, and what the
daemon does on boot to reconcile state, is covered in
[Install and LaunchAgent design](../architecture/install-and-launch-agent).

`scripts/install-skill.sh`, run as step 6, symlinks this repo's
`skill/tonedeck-eq` directory to `~/.claude/skills/tonedeck-eq`. It is
idempotent: re-running it re-points a stale symlink, and if a real file or
directory already occupies that path it refuses to touch it and tells you to
remove it by hand first [@install-skill-sh].

## Verify the install

Watch step 10's output. A healthy install prints `daemon health: OK` within 20
seconds and then a `tonedeck doctor` report. If the health check times out, the
script still continues and prints a warning pointing at
`~/.tonedeck/logs/` rather than aborting — check `daemon.err.log` there for the
underlying failure. Opening `http://127.0.0.1:5055` (or double-clicking the new
`ToneDeck.app`) should show the library UI with a live status pill
[@install-sh][@readme].

If audio doesn't come through correctly after install, that's a runtime issue
rather than an install failure — see
[Recover from an Audio Failure](recover-from-audio-failure).

## Reverse it with uninstall.sh

```sh
./scripts/uninstall.sh          # or --dry-run to preview
```

`uninstall.sh` is the mirror image of the install: it boots out and deletes
the `com.tonedeck.daemon` LaunchAgent plist, removes the `tonedeck` and
`tonedeck-panic` binaries from `/opt/homebrew/bin`, and removes the
`~/.claude/skills/tonedeck-eq` symlink — but only if it actually is a symlink.
If a real file or directory sits at that path instead, the script leaves it
untouched and prints a warning rather than deleting user data by mistake
[@uninstall-sh].

Uninstalling deliberately does not touch:

- `~/.tonedeck/` — every preset, the catalog, logs, and `state.json`.
- `~/camilladsp/` — the legacy pre-ToneDeck system and its logs.
- any CamillaGUI LaunchAgent — not ToneDeck's to manage.
- the legacy `start-ft1pro-eq` / `stop-ft1pro-eq` panic scripts, which predate
  ToneDeck and still work independently of it [@uninstall-sh].

Re-running `./scripts/install.sh` afterward reinstalls everything and picks
your existing `~/.tonedeck` data back up, since nothing about your presets or
state was ever removed.
