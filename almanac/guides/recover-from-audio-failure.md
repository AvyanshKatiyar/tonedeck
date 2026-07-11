---
title: "Recover from an Audio Failure"
summary: "Runbook for restoring sound when ToneDeck leaves audio silent, on the wrong device, or unreachable, using tonedeck-panic first and the daemon logs only if that isn't enough."
topics: [guides, recovery, audio]
sources:
  - id: recovery-md
    type: file
    path: RECOVERY.md
  - id: panic-script
    type: file
    path: scripts/tonedeck-panic
  - id: lifecycle-src
    type: file
    path: packages/daemon/src/lifecycle.ts
  - id: underrun-incident
    type: file
    path: .almanac/pages/buffer-underrun-stutter.md
    note: Retired-format legacy wiki page recording a 2026-06-12 diagnostic incident; kept only as the evidentiary record for the stutter pattern below.
---

When ToneDeck's audio chain breaks — silence, the wrong output device
selected, or a UI that won't load — the fix is almost always one command,
`tonedeck-panic`, and the underlying reason is almost always that CamillaDSP
stopped running while the Mac's system output was still pointed at the
BlackHole loopback. This guide orders the recovery steps the way
`RECOVERY.md` in the repo root does: fastest fix first, escalating only if
the previous step didn't restore audio [@recovery-md].

## Step 1 — tonedeck-panic (try this first)

```sh
tonedeck-panic
```

This is a standalone zsh script installed at `/opt/homebrew/bin/tonedeck-panic`
by the installer. It has no dependency on Node.js or the daemon being alive,
and it always exits 0 so it is safe to run blind, even as a first reflex
[@panic-script]. It runs five steps in order:

1. Best-effort `POST /api/panic` to the daemon on port 5055, in case the
   daemon is up and can handle it more precisely.
2. `pkill -x camilladsp` to stop the DSP process regardless of whether step 1
   worked.
3. Resolve a real output device to restore to — first from `lastRealOutput` in
   `~/.tonedeck/state.json`, then from a legacy
   `~/camilladsp/last-real-output.txt`, then a hardcoded `External Headphones`
   fallback — verifies that device is actually in `SwitchAudioSource -a -t
   output`'s list, and switches to it (falling back to the first non-BlackHole
   device in the list if the saved name isn't present).
4. Clear the `engaged` flag in `state.json` with an atomic write (temp file +
   rename), so the daemon doesn't think ToneDeck still owns audio.
5. Print the resulting output device and whether `camilladsp` is still
   running, for verification [@panic-script].

Why this script exists independently of the daemon, instead of only exposing
`/api/panic`, is explained in
[Panic Is Independent of the Daemon](../decisions/panic-independent-of-daemon).

## Step 2 — legacy stop-ft1pro-eq

```sh
stop-ft1pro-eq
```

This predates ToneDeck — it is the original Python album-switcher's stop
routine — and is safe to run alongside step 1 as a second attempt if panic
alone didn't fully restore the device [@recovery-md].

## Step 3 — manual System Settings

If both scripts fail, open **System Settings -> Sound -> Output**, select
**External Headphones** (or your Mac's built-in speakers if headphones aren't
connected), and confirm audio plays [@recovery-md].

## Step 4 — verify the output device

```sh
SwitchAudioSource -c -t output
```

Expect your real device name, such as `External Headphones`. If this instead
prints `BlackHole 2ch`, the Mac is still routed into the loopback with nothing
consuming it — repeat step 1 or step 3 [@recovery-md].

## Step 5 — check the daemon

```sh
cat ~/.tonedeck/logs/daemon.err.log | tail -40
cat ~/.tonedeck/logs/daemon.out.log | tail -20
tonedeck doctor
```

If audio is already fixed but the UI is unreachable, the daemon itself may be
down. Check and restart it:

```sh
launchctl print gui/$(id -u)/com.tonedeck.daemon
tonedeck doctor
launchctl kickstart -k gui/$(id -u)/com.tonedeck.daemon
```

Then reload `http://127.0.0.1:5055` [@recovery-md]. `tonedeck doctor` and the
rest of the CLI's verbs are catalogued in
[CLI Commands](../reference/cli-commands).

## The "BlackHole trap"

The specific failure mode ToneDeck is most prone to is being **engaged with no
CamillaDSP running**. The Mac's system output is still pointed at BlackHole
2ch (the virtual loopback ToneDeck switched it to), but nothing is reading
from that loopback and applying an EQ, so audio simply disappears with no
error dialog [@recovery-md].

If the daemon process is still running when CamillaDSP crashes, it does not
need any of this — [Lifecycle](../architecture/daemon/lifecycle) registers an
exit handler on the CamillaDSP child process, and an unexpected exit
immediately restores real output and clears `engaged` in `state.json` on its
own, with no command to run [@lifecycle-src]. The trap that actually needs
manual recovery is narrower: CamillaDSP disappearing in a way the daemon never
observes, most commonly because the daemon itself also crashed, was killed, or
was mid-restart at the same moment — for example a Mac sleep/wake cycle or a
force-quit that takes down both processes together. In that case the next
daemon boot's `reconcile()` only clears the stale `engaged` flag once it finds
nothing answering on the CamillaDSP port; it deliberately does **not** call the
routine that restores system output, since a fresh daemon process has no way
to know whether a still-running previous instance already fixed the output
before it died [@lifecycle-src]. The result is a daemon that reports healthy
(`engaged: false`, no errors) while the Mac's system output is still silently
parked on BlackHole. This is worth recognizing by name because the symptom
("silence, no crash reported, daemon looks fine") doesn't obviously point at
CamillaDSP as the cause. The fix is the panic script, followed by
re-engaging:

```sh
tonedeck-panic        # kills any DSP remnant, restores real output
tonedeck on mbdtf     # or whichever preset you want to re-engage
```

How the daemon owns CamillaDSP, and the split between the crash self-heal and
`reconcile()`'s boot-time cleanup, is described in
[Lifecycle](../architecture/daemon/lifecycle) and
[Audio Signal Chain](../architecture/audio-signal-chain).

## Audible stutter with every health check green

A rarer, harder-to-diagnose failure is a regular audible stutter while
`tonedeck doctor`, `tonedeck status`, and `tonedeck meters` all report a
healthy chain — `dspState: Running`, zero clipped samples, signal flowing at
normal RMS/peak levels. A documented 2026-06-12 incident traced this to
CamillaDSP itself: a metronome-regular playback buffer underrun (logged in
`~/.tonedeck/logs/camilladsp.log` as a repeating `Playback interrupted, no
data available` / `Restarting playback after buffer underrun` pair) after the
process had run cleanly for close to an hour, with no config change in
between. The cadence and timing match a stale CoreAudio stream — typically
left behind by a device re-enumeration or a sleep/wake cycle — that the
running `camilladsp` process never recovered from on its own
[@underrun-incident].

The reason this is hard to spot is structural, not just bad luck: none of
the daemon's health surfaces read the CamillaDSP log, so an underrun never
reaches `doctor`, `status`, or the `/ws` meter stream — confirmed by
[Lifecycle](../architecture/daemon/lifecycle)'s device watchdog, which detects
a stolen or vanished output *device*, not a degraded stream on a device that's
still correctly selected [@lifecycle-src] [@underrun-incident]. The log file
is currently the only place this failure mode is visible at all.

The fix is the same shape as the BlackHole trap: cycle the engine so the
daemon respawns `camilladsp` with fresh CoreAudio streams, rather than
reasoning about the stream itself.

```sh
tonedeck off && tonedeck on <preset>
```

If you suspect this pattern, tail the CamillaDSP log rather than trusting
`doctor` or `status` alone — a clean bill of health from those commands does
not rule out this failure mode [@underrun-incident].

## Where the evidence lives

| File | Contents |
|---|---|
| `~/.tonedeck/logs/daemon.out.log` | Daemon stdout |
| `~/.tonedeck/logs/daemon.err.log` | Daemon stderr — errors and `reconcile()` output |
| `~/.tonedeck/logs/camilladsp.log` | CamillaDSP's own log — the only place buffer underruns are visible |
| `~/.tonedeck/state.json` | Current engaged/preset/device state |
| `~/camilladsp/album-switcher.log` | Legacy switcher log, historical only |

These paths are the first place to look if the panic script and the manual
steps above don't explain what happened [@recovery-md].
