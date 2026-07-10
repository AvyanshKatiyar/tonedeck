---
title: "Verify a Build with Smoke Tests"
summary: "Five npm run smoke:* scripts each exercise one slice of the real system (CamillaDSP, the daemon control plane, the UI, the CLI/skill surface, and tonedeck-panic) against real or shimmed hardware, plus a manual cutover-day checklist for the parts no script can verify unattended."
topics: [guides, testing]
sources:
  - id: cdsp-smoke
    type: file
    path: scripts/smoke/cdsp-ws-smoke.mjs
  - id: control-smoke
    type: file
    path: scripts/smoke/control-smoke.mjs
  - id: ui-smoke
    type: file
    path: scripts/smoke/ui-smoke.mjs
  - id: skill-smoke
    type: file
    path: scripts/smoke/skill-smoke.mjs
  - id: panic-smoke
    type: file
    path: scripts/smoke/panic-smoke.sh
  - id: checklist
    type: file
    path: scripts/smoke/e2e-audio-checklist.md
  - id: package-json
    type: file
    path: package.json
---

`vitest run` checks pure logic in isolation, but ToneDeck's real risk lives at
the seams — a spawned `camilladsp` process, the macOS audio device list, a
built UI served to a real browser, and the `tonedeck` CLI a Claude Code skill
actually shells out to. The five `npm run smoke:*` scripts under
`scripts/smoke/` each drive one of those seams for real, and a sixth file,
`e2e-audio-checklist.md`, is a manual checklist for the parts that need a
human wearing headphones. Before trusting a build — after a dependency bump,
before cutting over a new Mac, or before telling a user "this is fixed" — run
the smoke script that covers the area you changed, and run the full manual
checklist before any cutover onto real hardware, per
[Install ToneDeck on a New Mac](install-tonedeck).

## Which script covers what

| Command | What it drives | Ports used | Behavior if hardware/build is missing |
|---|---|---|---|
| `npm run smoke:cdsp` | The CamillaDSP websocket client directly, against a real spawned `camilladsp` | 12340 | SKIP (exit 0) |
| `npm run smoke:control` | The full daemon control plane: engage, apply all 16 builtins, bypass, preview, meters, panic | cdsp 12345, http 5057 | SKIP (exit 0) |
| `npm run smoke:ui` | The built UI end-to-end in headless Brave via `playwright-core` | cdsp 12346, http 5059 | FAIL if Brave or the UI build is missing; SKIP if hardware is missing |
| `npm run smoke:skill` | Every `tonedeck ...` command documented in the skill's `SKILL.md` and references, against a live test daemon | http 5068 | FAIL (build prerequisite) if the CLI/daemon aren't built |
| `npm run smoke:panic` | `tonedeck-panic` itself, with `curl`/`pkill`/`pgrep`/`SwitchAudioSource` shimmed | none (fake `PATH`) | Never skips — no real hardware involved |

All five map directly to entries in `package.json`'s `scripts` block
[@package-json]. None of them ever touch production ports (5055, the daemon's
real port) — each one picks an isolated port specifically so a smoke run
can't collide with or disrupt an already-running ToneDeck instance.

## smoke:cdsp — the CamillaDSP client in isolation

`cdsp-ws-smoke.mjs` spawns a real `camilladsp` binary on port 12340 (never
1234) and drives `packages/daemon/src/cdsp.ts` through version/state/config
round-trips, RMS and clipped-sample reads, and — the part unit tests can't
easily fake — a mid-battery `SIGKILL` of the `camilladsp` child to verify the
client fires a `disconnected` event, rejects in-flight requests, and then
auto-reconnects within 10 seconds once a new `camilladsp` process is spawned
on the same port [@cdsp-smoke]. If `camilladsp`, `SwitchAudioSource`, or the
target playback device (`External Headphones` by default, overridable via
`TONEDECK_SMOKE_PLAYBACK_DEVICE`) aren't present, the script prints `SKIP` and
exits 0 rather than failing — missing hardware is treated as an environment
gap, not a broken build [@cdsp-smoke].

## smoke:control — the daemon's control-plane lifecycle

`control-smoke.mjs` boots a real daemon via `buildServer` with
`deviceSwitching: false`, so it can exercise the HTTP surface without ever
calling `SwitchAudioSource -s` on the real system output
[@control-smoke]. On isolated ports (cdsp 12345, http 5057) it engages, then
applies all 16 builtin presets in sequence, checking after each one that
CamillaDSP's process ID hasn't changed — the proof that switching presets is
glitch-free and never respawns the DSP, per the invariant recorded in
[Derive the CamillaDSP devices block purely from the profile](../decisions/byte-identical-devices-block)
[@control-smoke]. It goes on to check
bypass on/off, that `/api/preview` never touches the on-disk `active.yml`
config (previews are ephemeral), that the `/ws` websocket delivers at least
three meter frames within two seconds while engaged, and that `/api/panic`
leaves no `camilladsp` process running and clears `state.json`'s `engaged`
flag [@control-smoke]. Like the cdsp smoke, it skips cleanly if `camilladsp`,
`SwitchAudioSource`, or a safe playback device aren't present, and refuses to
run at all if something already owns its target port [@control-smoke].

## smoke:ui — the built UI in a real browser

`ui-smoke.mjs` is the only smoke that treats a missing dependency as a hard
failure rather than a skip: if Brave isn't installed at the expected path, or
`packages/ui/dist/index.html` hasn't been built, it fails loudly and tells you
to run `npm run build` first, because those are build prerequisites, not
optional hardware [@ui-smoke]. Given those, it launches headless Brave via
`playwright-core`, loads the built UI on an isolated port (cdsp 12346, http
5059), and walks the showpiece flow: the grid renders 17 cards (16 albums
plus an add card), clicking the MBDTF card engages audio and shows exactly
one `camilladsp` process, opening the drawer renders a non-zero-size EQ
canvas, dragging the Warmth vibe slider triggers a `POST /api/preview` within
1.5 seconds, and clicking the PANIC button disengages and leaves no
`camilladsp` running [@ui-smoke]. It takes screenshots at each major step
(`/tmp/tonedeck-ui-grid.png`, `-drawer.png`, `-panic.png`) for visual
inspection after the run [@ui-smoke].

## smoke:skill — keeping the skill's documented commands honest

`skill-smoke.mjs` exists to catch a specific failure mode: the
[Claude Code skill](tune-an-album-with-the-skill)'s `SKILL.md` and its
reference docs document `tonedeck ...` commands in prose and code fences,
and nothing else checks that those commands still match the real
[CLI](../reference/cli-commands) as it evolves. The script parses every
fenced command block and inline `` `tonedeck ...` `` span out of `SKILL.md`
and the three reference files, then runs each one against a live test
daemon on port 5068
[@skill-smoke]. Port 5068 is deliberately not 5060 — the comment in the file
notes that Node's `fetch` fails against `127.0.0.1:5060` on the test machine
even though `curl` succeeds, an apparent SIP-ALG/undici interaction, so the
smoke picks a different free port to sidestep it entirely [@skill-smoke].
Commands that would engage real audio, stream, or otherwise touch
`camilladsp` — `on`, `off`, `apply`, `preview`, `meters`, `bypass`, `panic` —
are validated syntax-only, by checking `<verb> --help` output and confirming
every long flag the doc uses actually appears there, so the daemon's DSP path
is never exercised by this smoke [@skill-smoke]. A parse-level error
(unknown command, unknown option, bad argument) fails the run; a runtime
refusal like `404 not_found` or `409 not_engaged` is expected and passes,
since it proves the command reached the daemon rather than that everything it
asked for exists [@skill-smoke].

## smoke:panic — tonedeck-panic without touching real audio

`panic-smoke.sh` unit-tests the standalone `tonedeck-panic` script (see
[Panic Is Independent of the Daemon](../decisions/panic-independent-of-daemon))
without spawning `camilladsp` or switching any real device. It builds a
temporary shim directory containing fake `curl` (always returns connection
refused), `pkill`, `pgrep`, and `SwitchAudioSource` binaries, points
`tonedeck-panic` at that directory via `PATH`, and runs it against a
temporary `TONEDECK_DATA_DIR` with a fake `state.json` [@panic-smoke]. It
covers the script's two device-resolution branches: the saved
`lastRealOutput` device is present in the shimmed device list and gets
switched to directly, and the saved device is absent, forcing the fallback to
the first non-BlackHole line in the list [@panic-smoke]. Both cases assert
the script still exits 0 and that `state.json`'s `engaged` flag ends up
`false` [@panic-smoke].

## The manual cutover-day checklist

`e2e-audio-checklist.md` is not a script — it is a checklist meant to be run
with the user present, in order, with headphones plugged in and music
playing [@checklist]. It covers ground the automated smokes can't: running
`./scripts/install.sh` end to end and confirming each step, clicking through
five album cards while listening for glitches and confirming the
`camilladsp` PID never changes, toggling bypass by ear, dragging the Warmth
slider and hearing the change within 1-2 seconds, running `tonedeck-panic` on
real hardware and confirming music returns to the headphones directly, a
full reboot test confirming the daemon does **not** auto-engage audio on
boot, and a natural-language test through the Claude Code skill (typing
"make donda warmer" and confirming a preset actually changes)
[@checklist]. It ends with a sign-off block for who tested it and when
[@checklist]. Use it as the final gate before telling a user their machine is
cut over, per the signal chain covered in
[Audio signal chain](../architecture/audio-signal-chain).

## Recovery notes

Every hardware-dependent smoke SKIPs (exit 0) rather than failing when
`camilladsp`, `SwitchAudioSource`, or a safe playback device is absent, so a
clean `npm test` on a CI machine without audio hardware will show these as
skips, not failures — do not read a skip as a passing verification of
anything audio-related [@cdsp-smoke] [@control-smoke]. Conversely,
`smoke:ui` and `smoke:skill` fail hard on a missing build, so the fix for
those failures is almost always `npm run build`, not a hardware check
[@ui-smoke] [@skill-smoke]. A `smoke:ui` run against a *stale* build can also
fail in a way that looks like a broken UI rather than a missing one: the
daemon snapshots `packages/ui/dist` at startup and never re-reads it, so
rebuilding the UI without restarting the daemon between builds reproduces
the same blank-page failure described in
[Install and LaunchAgent design](../architecture/install-and-launch-agent).
If any smoke leaves a stray `camilladsp` process
behind (visible as a non-empty `pgrep -x camilladsp` after the run), each
script's own cleanup logs that as a failure — but `tonedeck-panic` is the
fastest manual cleanup in that situation.
