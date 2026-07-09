---
title: "The CamillaDSP Websocket Client"
summary: "CdspClient is a pure protocol layer, empirically reverse-engineered against CamillaDSP 4.1.3, that matches responses to requests strictly by arrival order and reconnects with exponential backoff after an unexpected drop."
topics: [architecture, daemon, audio]
sources:
  - id: cdsp-src
    type: file
    path: packages/daemon/src/cdsp.ts
  - id: cdsp-test
    type: file
    path: packages/daemon/test/cdsp.test.ts
---

`CdspClient` is the only code in ToneDeck that speaks CamillaDSP's websocket
control protocol. It carries no preset or business knowledge of its own —
[Lifecycle](lifecycle) is the layer that decides *when* to call `setConfig`
or `exit`; this file only knows how to turn a typed method call into a JSON
frame and turn the reply back into a typed value or a typed error
[@cdsp-src]. That separation matters because the protocol itself has sharp
edges that are easy to get wrong, and getting them wrong here would corrupt
every caller above it.

## A protocol verified by observation, not by trusting the docs

The header comment in `cdsp.ts` documents the protocol as empirically
verified against a specific CamillaDSP build, 4.1.3, because some published
behavior didn't match what the running binary actually does
[@cdsp-src]. A request for a no-argument command is a bare JSON string, like
`"GetState"`; a command that takes an argument is a single-key JSON object,
like `{"SetVolume": -10.0}`. A successful reply has the shape
`{"<Cmd>":{"result":"Ok","value":<payload?>}}`, and commands with no return
value (`SetVolume`, `SetMute`, `ResetClippedSamples`, `Stop`, ...) simply omit
the `value` key rather than sending `null` [@cdsp-src].

The most consequential correction against the docs concerns failure replies.
Some documentation claims a failed command's `result` field is the bare
string `"Error"`; in practice on 4.1.3 it is an enum-tagged object, for
example `{"SetConfig":{"result":{"ConfigReadError":"..."},"value":"..."}}`
[@cdsp-src]. `parseResponse` in `cdsp.ts` treats `result === "Ok"` as the
*only* success signal and folds everything else — a string error, an
object-shaped error, or a malformed frame — into one `camilla_error` detail
string [@cdsp-src]. Trying to special-case "the string `Error`" instead would
have silently treated real failures as unparseable garbage.

A second correction concerns unknown or malformed commands: rather than
echoing the command name back, CamillaDSP replies with a top-level key of
`"Invalid"`, e.g. `{"Invalid":{"error":"unknown variant ..."}}`
[@cdsp-src]. Because the reply key can't be trusted to identify which
request it answers, `CdspClient` never tries to match responses to requests
by key at all.

## FIFO matching: why order alone is safe

Instead of matching by key, `CdspClient` keeps one request "in flight" at a
time (`this.inflight`) and a `queue` of the rest, and assumes strictly that
the next frame received off the socket answers whichever request is
currently in flight [@cdsp-src]. `cdsp.test.ts` has a dedicated "FIFO
serialization" suite that fires overlapping requests whose replies would
arrive out of order if the client didn't serialize them, and asserts each
resolves with the value belonging to its own request [@cdsp-test]. This is
sound specifically because
CamillaDSP never sends an unsolicited frame — it is pure request/response,
so there is never a stray message that could be mistaken for the answer to
the wrong request [@cdsp-src]. `onMessage` enforces this by silently
dropping any frame that arrives with nothing in flight, since such a frame
could only be a desync artifact, never a legitimate push [@cdsp-src].

The one place this FIFO assumption could be violated is a slow reply arriving
late, after the client has already given up on it. `onTimeout` handles this
by forcibly terminating the socket (`ws.terminate()`) rather than just
rejecting the timed-out request and moving on: if the late reply arrived
after a client-side timeout, silently ignoring it and pumping the next queued
request would let that stray frame answer the *next* request instead
[@cdsp-src]. Terminating the socket instead triggers a full disconnect/reconnect
cycle, which rejects everything still queued and guarantees a fresh,
unambiguous frame boundary going forward.

## Typed commands and the shutdown pair

`CdspClient` wraps the raw request/response mechanism in typed methods:
`getState`, `getVersion`, `getConfig`, `setConfig(yaml)`,
`validateConfig(yaml)`, `getPlaybackSignalRms`/`getPlaybackSignalPeak`,
`getClippedSamples`/`resetClippedSamples`, `getBufferLevel`,
`getVolume`/`setVolume`, `getMute`/`setMute`, `stop`, and `exit`
[@cdsp-src]. `ResetClippedSamples` is confirmed to be natively supported on
4.1.3 by a live `{"result":"Ok"}` reply, so no client-side "subtract a
baseline" emulation is wired up, even though the comment documents that
fallback as the plan if a future CamillaDSP build dropped the command
[@cdsp-src].

`stop()` and `exit()` share a private `terminatingCommand` helper because
both actually terminate the CamillaDSP process on 4.1.3 when it was launched
without `--wait`/`--statefile`, which is how [Lifecycle](lifecycle) always
launches it — the socket simply drops right after the `Ok` [@cdsp-src].
`terminatingCommand` disables `reconnect` before sending the command, and
treats a `disconnected` or `timeout` error from the ensuing request as the
*expected* successful outcome rather than a failure, since the process dying
is exactly what was asked for [@cdsp-src]. This is why
[Lifecycle](lifecycle) creates a brand-new `CdspClient` for every
engage/spawn cycle instead of reusing one: once a client has called
`stop`/`exit`, its `reconnect` flag is permanently `false`, and reusing it
against a freshly spawned CamillaDSP process would never reconnect.

## Reconnection

When `reconnect` is enabled and the client has connected at least once
before, an unexpected drop schedules a reconnect with exponential backoff:
`Math.min(5000, 250 * 2 ** attempt)` milliseconds, resetting to zero backoff
on the next successful connect [@cdsp-src]. `everConnected` gates this so
that a connection that has *never* succeeded doesn't quietly retry forever in
the background — a caller like `Lifecycle._connectWithRetry` is expected to
own the retry budget for the initial connect attempt itself, and reconnect
only takes over once a real connection has been established once. A request
timeout defaults to 3000ms (`requestTimeoutMs`); a connect attempt defaults to
2000ms (`connectTimeoutMs`) [@cdsp-src].

`CdspClient` is the transport [Lifecycle](lifecycle) drives for every engage,
apply, preview, and shutdown, and the payload it carries is the YAML
described in
[CamillaDSP YAML format](../../reference/camilladsp-yaml-format).
