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
CamillaDSP running** — for example after CamillaDSP crashes. The Mac's system
output is still pointed at BlackHole 2ch (the virtual loopback ToneDeck
switched it to), but nothing is reading from that loopback and applying an EQ,
so audio simply disappears with no error dialog. This is worth recognizing by
name because the symptom ("silence, no crash reported") doesn't obviously
point at CamillaDSP as the cause [@recovery-md]. The fix is the same panic
script, followed by re-engaging:

```sh
tonedeck-panic        # kills any DSP remnant, restores real output
tonedeck on mbdtf     # or whichever preset you want to re-engage
```

The daemon's `reconcile()` routine, which runs on daemon boot, also
independently detects and clears a stale `engaged` flag left over from a
crash, so restarting the daemon (see step 5 above) can resolve the trap even
without running `tonedeck-panic` by hand [@recovery-md]. How the daemon owns
CamillaDSP and what `reconcile()` checks on boot is described in
[Audio Signal Chain](../architecture/audio-signal-chain).

## Where the evidence lives

| File | Contents |
|---|---|
| `~/.tonedeck/logs/daemon.out.log` | Daemon stdout |
| `~/.tonedeck/logs/daemon.err.log` | Daemon stderr — errors and `reconcile()` output |
| `~/.tonedeck/state.json` | Current engaged/preset/device state |
| `~/camilladsp/album-switcher.log` | Legacy switcher log, historical only |

These paths are the first place to look if the panic script and the manual
steps above don't explain what happened [@recovery-md].
