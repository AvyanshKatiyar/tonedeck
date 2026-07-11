---
title: "The Lifecycle Class"
summary: "Lifecycle is the daemon's single owner of real audio state — it spawns and supervises CamillaDSP, switches the macOS system output device, and defends a set of hard invariants against concurrency, crashes, and macOS taking the output device away."
topics: [architecture, daemon, audio]
sources:
  - id: lifecycle-src
    type: file
    path: packages/daemon/src/lifecycle.ts
  - id: lifecycle-test
    type: file
    path: packages/daemon/test/lifecycle.test.ts
---

`Lifecycle` is the one module in ToneDeck that touches real audio hardware
state: it spawns the CamillaDSP child process, opens the websocket connection
to it, and is the only code path allowed to change the Mac's system output
device [@lifecycle-src]. Everything else in the daemon — routes, the CLI, the
UI, Auto-EQ — asks `Lifecycle` to do things; it never reaches around it to
talk to CamillaDSP or `SwitchAudioSource` directly. That concentration of
authority is deliberate: audio state on a real machine cannot be reasoned
about safely if two code paths can both decide to switch the output device or
spawn a second CamillaDSP process. The class exposes six operations —
`engage`, `applyPreset`, `preview`, `bypass`, `disengage`, and `panic` — plus a
boot-time `reconcile()`, an interval-based device watchdog, and an
exit-triggered crash handler, and the header comment in the source file states
the invariants those operations are built to defend before a single line of
implementation appears [@lifecycle-src].

## The invariants that shape every method

Four rules run through the whole class. First, `Lifecycle` never routes
output into BlackHole, the virtual loopback device also used as CamillaDSP's
capture input — doing so would create the "silence trap" described in
[Audio signal chain](../audio-signal-chain), where CamillaDSP dutifully
processes audio and feeds it right back into its own input, producing a
signal that measures as present but is inaudible. `resolvePlaybackDevice`
refuses to return a BlackHole or capture device under any circumstance
[@lifecycle-src].

Second, the five mutating methods — `engage`, `applyPreset`, `preview`,
`bypass`, and `disengage` — are all serialized through `_withLock`, a mutex
built from a chained promise (`this.chain = this.chain.then(...)`), so two
concurrent HTTP calls can never interleave into, for example, two competing
CamillaDSP spawns [@lifecycle-src]. `panic()` and `status()` deliberately
bypass that lock: panic has to be able to fire even while a slow `engage` is
holding it, and `status()` is read-only and needs to stay responsive no
matter what else is in flight. This in-process lock bypass is a narrower,
different independence than the one
[Panic independent of the daemon](../../decisions/panic-independent-of-daemon)
covers — that decision is about `scripts/tonedeck-panic` working even when
the whole daemon process is dead, not about `Lifecycle.panic()`'s locking.

Third, a fresh `CdspClient` is created for every engage/spawn cycle rather
than reused, because a client that has called `exit()` or `stop()`
permanently disables its own reconnect logic (see
[The CamillaDSP websocket client](camilladsp-client)) — reusing it across a
new CamillaDSP process would silently never reconnect [@lifecycle-src].

Fourth, the `devices:` block of every generated CamillaDSP config is
byte-identical across every preset built on the same profile and device.
That identity is what lets `applyPreset` hot-swap a config over the
websocket without ever restarting the CamillaDSP process, so switching songs
never glitches. The design reasoning for fixing that block at the profile
level is recorded in
[Byte-identical devices block](../../decisions/byte-identical-devices-block).

## engage(): the careful path from nothing to sound

`engage(slug?)` is the only method that starts a CamillaDSP process. When
nothing is running yet, it resolves the preset and its profile, computes the
playback device via `resolvePlaybackDevice` (never BlackHole, never the
capture device), and emits the CamillaDSP YAML config for that
preset+profile+device combination [@lifecycle-src].

From there the commit sequence is ordered specifically to make failure safe:
the YAML is written to `active.yml.tmp`, `camilladsp --check` is run against
that temp file, and only if the check passes does the code atomically rename
it to `active.yml` [@lifecycle-src]. Only after that does it spawn
`camilladsp` pointed at the now-committed `active.yml`. The child is spawned
detached and unref'd — `{ detached: true }` plus `child.unref?.()` — so that
CamillaDSP survives a daemon restart; without this, launchd would tear the
child down along with the daemon's own process group, and `reconcile()` would
find nothing left to adopt on the next boot. This pairs with
`AbandonProcessGroup=true` in the LaunchAgent plist described in
[Install and LaunchAgent design](../install-and-launch-agent) [@lifecycle-src].

Only after the websocket client connects and `getState()` returns a real
value does `engage()` touch the system output at all — it calls
`_switchOutput` to point macOS at the capture loopback device, persists
`{engaged: true, activePreset, bypass: false}` to `state.json`, and starts the
device watchdog [@lifecycle-src]. If any step before that point throws,
`engage()` unwinds everything it touched in reverse order: it closes the
websocket client, force-kills the child if it's still alive, and — if the
system output had already been switched — restores it, all wrapped in
best-effort `try/catch` blocks so a rollback failure never masks the original
error [@lifecycle-src].

Calling `engage()` again while already engaged is idempotent by default and
behaves like `applyPreset`, with one exception: if macOS has silently
switched the system output away from the capture loopback (which it does
automatically when a new device is plugged in), `engage()` detects the
"thief" device, tears the DSP chain down without restoring output, and
re-engages fully so `resolvePlaybackDevice` re-targets the new device
[@lifecycle-src].

## applyPreset, preview, and bypass: three ways to change what's playing

`applyPreset(slug)` requires the lifecycle to already be engaged. It writes
the new YAML to `active.yml` **before** calling `client.setConfig(yaml)` —
this ordering is deliberate and order-sensitive enough that
`packages/daemon/test/lifecycle.test.ts` asserts it directly, in a test
literally named "writes active.yml BEFORE setConfig (order-sensitive)"
[@lifecycle-test]. `active.yml` is the on-disk source of truth for what
CamillaDSP is supposed to be running; writing it first means a crash between
the two calls still leaves disk state consistent with what should be loaded,
never ahead of it [@lifecycle-src].

`preview(presetLike)` exists for the UI's live slider previews: it clamps and
emits YAML for an arbitrary (not-yet-saved) preset shape and calls
`client.setConfig`, but deliberately writes nothing to `active.yml` and makes
no `state.json` change [@lifecycle-src]. That omission is the whole point — a
crash in the middle of a preview reverts to the last actually applied preset
on the next restart, rather than leaving an unsaved draft as if it were real
state.

`bypass(on)` swaps in a minimal flat config — the same devices block, a
single `Preamp` gain filter carrying over the active preset's preamp value,
and no EQ bands — so a user can A/B the raw signal at a level-matched volume
[@lifecycle-src]. Turning bypass off doesn't reconstruct anything new; it
just calls `applyPreset` again on the currently active slug, which
re-applies the real EQ and persists `bypass: false` [@lifecycle-src].

## disengage and panic: two different ideas of "stop"

`disengage()` is the polite shutdown: it restores the system output to a real
device **before** calling `client.exit()`, specifically so that the instant
CamillaDSP's process dies, the Mac already has somewhere else to send audio
rather than a brief silent gap on a now-dead loopback device
[@lifecycle-src]. It then clears `engaged` in `state.json`.

`panic()` is a different contract entirely: it is best-effort, it never
throws, it is not gated by the mutex at all, and it kills **any** process
named `camilladsp` on the machine via `pkill -x camilladsp`, not just the one
this particular daemon instance spawned [@lifecycle-src]. Every step —
restoring output, killing the process, closing the client, clearing state —
is wrapped so that a failure in one step doesn't prevent the next, and the
method always returns a status object rather than propagating an error. That
shape exists so a route handler can always answer "yes, audio is stopped"
even if the daemon's own internal bookkeeping about what it spawned has
drifted from reality. `scripts/tonedeck-panic` extends the same never-fail
philosophy one level further, working even when this in-process method can't
run at all because the daemon itself is dead, as covered in
[Panic independent of the daemon](../../decisions/panic-independent-of-daemon).

## Self-healing a CamillaDSP crash while the daemon stays alive

`engage()` registers `child.once('exit', (code) => this._onChildExit(code))`
on the CamillaDSP process it spawns [@lifecycle-src]. If that process ever
exits on its own — a crash, `pkill -x camilladsp` run by something other than
`panic()`, anything that isn't `Lifecycle` deliberately tearing the chain
down itself — `_onChildExit` fires immediately and, under the same mutex
every other mutating method uses, calls `_safeDisengageAfterCrash()`: it
restores the system output to a real device, closes the (now-dead) websocket
client, and clears `engaged` in `state.json`, all best-effort and tolerant of
each step failing on its own [@lifecycle-src]. This is a second, independent
safety net from the device watchdog described below — it is event-driven
(fires the instant the child process dies) rather than polled, and it exists
specifically so an unexpected CamillaDSP crash while the daemon process is
still up and running never leaves the Mac's system output stuck on the
BlackHole loopback with nothing consuming it.

## Boot-time reconciliation: adopt, never re-spawn

`reconcile()` runs once when the daemon starts. If `state.json` says
`engaged: false`, it does nothing. If it says `engaged: true`, it probes the
CamillaDSP websocket at the configured port with a short connect timeout; if
something answers `getState()`, that process is adopted as the live client
and the device watchdog restarts around it — the code comment is explicit
that this path never spawns a new CamillaDSP process, only adopts one already
running [@lifecycle-src]. If nothing answers, `reconcile()` only clears the
stale `engaged` flag — unlike `_onChildExit` above, it does **not** call
`_restoreOutput()`, so the system output is left wherever it was, which is
often still pointed at the BlackHole loopback [@lifecycle-src]. This asymmetry
is deliberate rather than an oversight: `_onChildExit` runs inside the same
live process that switched output to BlackHole in the first place, so
restoring it is safe and expected; `reconcile()` runs in a brand-new process
after a restart, with no way to know whether the *previous* daemon instance
already restored the output before it died, so silently switching the output
device again on every boot would risk fighting a real, already-correct state.
This is what makes the daemon a genuine control plane rather than the audio
path's actual owner: a daemon crash or redeploy does not kill music that's
currently playing, because the next daemon instance finds the still-running
CamillaDSP process and reattaches to it rather than restarting it — but a
daemon crash or redeploy that overlaps with CamillaDSP itself dying is exactly
the gap `tonedeck-panic` exists to close, since `reconcile()` alone does not
restore audio in that case (see
[Recover from an audio failure](../../guides/recover-from-audio-failure)).

## The device watchdog: vanished devices and stolen output

While engaged, a 3-second interval (`deviceCheckMs`) runs
`_checkDeviceStillPresent`, which defends against two separate hazards
[@lifecycle-src]:

- **The playback device vanished** — headphones unplugged, a USB DAC
  disconnected. If `state.lastRealOutput` is no longer in the list of
  available outputs, the lifecycle calls `disengage()` itself, so CamillaDSP
  never keeps trying to write to a device that no longer exists.
- **macOS stole the system output** — plugging in a new device makes macOS
  switch the default output away from the capture loopback automatically,
  which silently bypasses the whole EQ chain even though CamillaDSP is still
  running. The watchdog detects this ("the thief") and re-routes system
  output back to the thief device, on the reasoning that wherever the user's
  audio is actually going is where they're actually listening. If a second
  theft happens within a 15-second cooldown window (`rerouteCooldownMs`), the
  lifecycle concludes something else is actively fighting it for control of
  the output device and disengages instead of re-routing forever
  [@lifecycle-src].

## Persisted state

`Lifecycle` writes `{engaged, activePreset, lastRealOutput, bypass}` to
`~/.tonedeck/state.json` atomically (tmp file + rename) on every state change
[@lifecycle-src]. This file is the only thing `reconcile()` reads on boot,
and it is what lets `resolvePlaybackDevice` fall back to "the device we last
know was real" if the current system output can't be trusted. It is a small
file, but it is the seam between one daemon process's lifetime and the
audio hardware's much longer one.

`Lifecycle` is what [Auto-EQ](auto-eq) drives to change songs automatically,
what the [preset store](preset-store) supplies presets and profiles to, and
what the CLI's `engage`/`apply`/`panic` commands ultimately call through the
HTTP control routes — see
[Recover from an audio failure](../../guides/recover-from-audio-failure) for
what to do when any of this breaks in practice.
