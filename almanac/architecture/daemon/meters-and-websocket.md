---
title: "The Meter Broadcaster and the /ws Channel"
summary: "MeterBroadcaster polls CamillaDSP for live signal meters only while a websocket client is connected and the DSP is engaged, and relays lifecycle and Auto-EQ events over the same /ws connection."
topics: [architecture, daemon, websocket]
sources:
  - id: meters-src
    type: file
    path: packages/daemon/src/meters.ts
  - id: meters-test
    type: file
    path: packages/daemon/test/meters.test.ts
  - id: daemon-index
    type: file
    path: packages/daemon/src/index.ts
  - id: autodj-src
    type: file
    path: packages/daemon/src/autodj.ts
---

`MeterBroadcaster`, defined in `packages/daemon/src/meters.ts`, is the daemon's
only source of live audio-level data for the UI. It polls CamillaDSP for RMS
and peak signal levels on an interval and pushes the results down every
connected `/ws` socket. The design goal stated directly in the file's header
comment is that this polling must cost nothing when nobody is looking and
nothing when there is no sound to measure: the timer only exists while at
least one socket is connected, and even then each tick is gated on the
daemon actually being engaged with a live CamillaDSP connection
[@meters-src]. The same class also relays two unrelated kinds of daemon
events — [lifecycle](lifecycle) state changes and Auto-EQ mode changes —
down the identical socket, so a single `/ws` connection is the UI's entire
live channel to the daemon, separate from the request/response HTTP API
described in [UI state management and data flow](../ui/state-and-data-flow).

## Demand-gated polling

`addSocket` and `removeSocket` are the only ways sockets enter or leave the
broadcaster's internal `Set`. Adding the first socket calls `_maybeStart`,
which creates a `setInterval` timer (100ms by default, configurable via
`intervalMs`); removing the last socket calls `_stop`, which clears that
timer [@meters-src]. Nothing else starts or stops the loop. This means a
browser tab left open with the UI in the background, but with its websocket
disconnected, costs the daemon nothing — there is no timer running at all
while `sockets.size === 0`.

Even while sockets are connected, each tick re-checks a second condition
before touching CamillaDSP: `!this.lifecycle.engaged || !client ||
!client.isConnected` short-circuits the poll entirely [@meters-src]. So a UI
sitting open while the daemon is disengaged (nothing playing) keeps its
socket connected for `state`/`applied`/`auto` events, but the CamillaDSP
query — the actual expensive I/O — never fires. Polling only happens when
both things are true: someone is listening, and there's a live signal to
report.

## What each tick fetches

A poll tick calls `client.getPlaybackSignalRms()` and
`client.getPlaybackSignalPeak()` every time, and `client.getClippedSamples()`
only on every tenth tick (`this.tick % 10 === 0`), trading a small amount of
staleness in the clip counter for a tenth of the query volume against
CamillaDSP's websocket protocol [@meters-src]. The resulting `MeterMessage`
— `{ type: 'meters', rms, peak, clippedSamples? }` — is JSON-serialized once
and broadcast to every currently open socket, skipping any socket whose
`readyState` isn't `WS_OPEN` [@meters-src].

If a poll throws — for example because CamillaDSP dropped its websocket
mid-tick — the error is swallowed silently. The comment at the top of the
file is explicit about why: "the lifecycle watchdog owns failure handling;
the meter loop is a best-effort read" [@meters-src]. That watchdog is
[Lifecycle](lifecycle)'s own device-check interval, which independently
detects a vanished device or a stolen system output and disengages when
appropriate. `MeterBroadcaster` deliberately does not duplicate that
decision-making; a failed meter read just means one blank frame on the UI's
level meters, not a triggered recovery action.

## Relaying lifecycle and Auto-EQ events on the same channel

Beyond meters, the constructor subscribes to two more event sources and
funnels both into the same broadcast path used for meter frames. It listens
for `lifecycle`'s `'state'` and `'applied'` events and relays each payload
as `{ type: 'state', ...payload }` or `{ type: 'applied', ...payload }`
[@meters-src]. `Lifecycle` emits `'state'` whenever engagement status
changes — including from its own device watchdog disengaging after a
vanished device, or its crash handler self-healing after CamillaDSP exits
unexpectedly (see [Lifecycle](lifecycle)) — and `'applied'` whenever a new
preset takes over the live chain;
`packages/daemon/src/index.ts` wires the daemon's single `Lifecycle`
instance into the broadcaster so these events reach the UI without the UI
having to poll for them [@daemon-index].

The constructor also accepts an optional `autoSource`, an object with an
`on('auto', ...)` method. `packages/daemon/src/index.ts` passes the
[Auto-EQ](auto-eq) module in this slot, constructing it before the
broadcaster specifically so it can be handed in [@daemon-index]. AutoDJ
emits an `'auto'` event whenever its mode changes between
`off`/`armed`/`yielded`, and a second `'auto'` event carrying
`generating: true`/`false` while it is mid-generation for a newly detected
track [@autodj-src]. `MeterBroadcaster` rebroadcasts each of these as
`{ type: 'auto', ...payload }` to every socket [@meters-src].

The practical consequence is that the UI's single `/ws` connection is
multiplexed across three unrelated concerns — meters, engagement/apply
lifecycle, and Auto-EQ state — rather than requiring three separate
sockets or three separate polling loops in the browser. The UI side of this
channel, including how it turns `state`/`applied` messages into a status
refetch and `auto` messages into a mode change, is covered in
[UI state management and data flow](../ui/state-and-data-flow).

## Test-observable contract

`packages/daemon/test/meters.test.ts` exercises the class against fake
sockets, a fake lifecycle, and fake timers, and its existence is what pins
down the behavior described above as a contract rather than incidental
behavior: it asserts no polling before the first socket, no CamillaDSP
queries while disengaged or disconnected, clip reads on exactly every tenth
tick, polling stopping the instant the last socket closes, and poll errors
being swallowed without the timer dying [@meters-test]. A separate broadcast
guard in the source — each `send` wrapped in its own `try/catch` — means one
socket throwing on `send` doesn't stop the same tick's message from reaching
the others [@meters-src]. Any future change to the polling cadence, the
engaged/connected gating, or the event relay should keep this suite passing,
since the UI's live view of audio levels and engagement state depends on
exactly this behavior.
