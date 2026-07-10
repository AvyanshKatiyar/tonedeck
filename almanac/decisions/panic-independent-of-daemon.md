---
title: "Decision: Panic Must Work Without the Daemon"
summary: "tonedeck-panic is a standalone zsh script with no Node.js or daemon dependency, because ToneDeck routes system audio through the BlackHole loopback and a dead daemon must not mean silence is unrecoverable."
topics: [decisions, recovery, audio]
sources:
  - id: panic-script
    type: file
    path: scripts/tonedeck-panic
  - id: recovery-md
    type: file
    path: RECOVERY.md
---

ToneDeck's normal emergency stop, `POST /api/panic`, only works if the
Fastify daemon is alive enough to answer HTTP requests. Because system audio
is routed through the BlackHole loopback and depends on CamillaDSP actually
running to reach real hardware, a dead or hung daemon is exactly the moment a
recovery path is needed most. The project's answer is `scripts/tonedeck-panic`,
a standalone zsh script with no Node.js or daemon dependency at all, so
"the control plane is unreachable" and "audio can be recovered" are never the
same failure [@panic-script].

**Status:** Implemented.

## Context

ToneDeck's normal control plane is the Fastify daemon: it owns the
`camilladsp` process, decides which output device macOS should use, and
exposes `/api/panic` as the documented emergency stop. But the daemon is a
single Node.js process, and ToneDeck's audio path makes a dead daemon
unusually dangerous: system audio is routed through BlackHole, a virtual
loopback device that produces silence unless CamillaDSP is actually running
and forwarding the signal to real hardware. If the daemon crashes, hangs, or
the machine's Node install itself breaks, the user is left with silent audio
and no obvious way to get it back through the normal API, at exactly the
moment when they most need a recovery path to work.

## Decision

`scripts/tonedeck-panic` is a standalone zsh script that depends on nothing
but standard Unix tools, `python3`, and `SwitchAudioSource` — never Node.js,
never the daemon process, never even a working `/api/panic` response
[@panic-script]. It is declared with `set -uo pipefail`, deliberately
omitting `-e`, and always exits 0 [@panic-script]. That combination matters:
`-u` and `pipefail` catch real scripting bugs (unset variables, silently
swallowed pipe failures), but the deliberate absence of `-e` means one failing
step — a missing binary, a stale device name, a corrupt `state.json` — never
aborts the rest of the script. Every step prints a warning on failure and
moves on [@panic-script].

The script's first step is a best-effort `POST` to the daemon's
`/api/panic` with a one-second timeout, so that if the daemon happens to be
alive it gets a chance to handle the panic more precisely — but the script
does not wait on or depend on that response succeeding [@panic-script]. Every
step after that operates purely at the OS process and audio-device level,
regardless of whether the daemon exists:

- `pkill -x camilladsp` kills the DSP process directly. This is what actually
  stops the silent BlackHole loop, independent of whatever the daemon thinks
  its own state is [@panic-script].
- The script resolves a real output device to restore, in priority order:
  `lastRealOutput` parsed out of `~/.tonedeck/state.json` with a `python3`
  one-liner that tolerates a missing or corrupt file, then a legacy
  `~/camilladsp/last-real-output.txt` left over from the pre-ToneDeck Python
  switcher, then a hardcoded `"External Headphones"` fallback
  [@panic-script]. Whatever candidate that priority chain produces is then
  checked against the real device list from `SwitchAudioSource -a -t
  output`; if the candidate isn't actually present, the script falls back to
  the first non-BlackHole line in that list rather than trying to switch to a
  device that doesn't exist [@panic-script].
- `state.json`'s `engaged` flag is cleared with an atomic temp-file-plus-rename
  write, so the daemon (once it does come back) doesn't think ToneDeck still
  owns the audio path [@panic-script].

## Consequences

Audio recovery works even when the daemon is completely dead — no Node
process needs to be running anywhere for `tonedeck-panic` to restore sound.
`RECOVERY.md` reflects this directly: `tonedeck-panic` is listed as step 1,
the fastest recovery path, precisely because it doesn't share a failure mode
with the thing that might have failed [@recovery-md]. The guide
[Recover from an Audio Failure](../guides/recover-from-audio-failure) is
built around that ordering.

The cost is duplication: the device-resolution logic in `tonedeck-panic`
(read `lastRealOutput`, verify it's present, fall back to the first
non-BlackHole device) is a second implementation of logic that also exists in
the daemon's [Lifecycle](../architecture/daemon/lifecycle) module, which
performs its own device switching during normal operation. The two are not
sharing code — they can't, since the whole point is that the script must
work when the daemon's code isn't running at all — so keeping their behavior
consistent (the same fallback device name, the same state-file field) is a
manual discipline rather than something the type system or a shared module
enforces. A future change to how the daemon resolves or stores the last real
output device needs a matching update to `tonedeck-panic`, or the two will
quietly diverge on exactly the kind of decision a panic script most needs to
get right.
