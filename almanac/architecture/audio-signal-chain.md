---
title: "Audio Signal Chain"
summary: "System audio on the Mac is routed through the virtual loopback device BlackHole into CamillaDSP for biquad EQ and out to headphones, with the daemon acting only as a control plane that can restart without ever touching that live signal path."
topics: [architecture, audio]
sources:
  - id: readme
    type: file
    path: README.md
  - id: daemon-index
    type: file
    path: packages/daemon/src/index.ts
  - id: lifecycle
    type: file
    path: packages/daemon/src/lifecycle.ts
  - id: camillayaml
    type: file
    path: packages/shared/src/camillayaml.ts
---

ToneDeck's whole reason to exist is one signal path: `Mac audio -> BlackHole
2ch -> CamillaDSP (biquad EQ) -> your headphones`, with a websocket carrying
`SetConfig` calls and live meter/clip data between CamillaDSP and the daemon
[@readme]. BlackHole is a virtual loopback audio device — macOS is told to
send system output to it, and CamillaDSP reads that stream back in as its
capture input, applies a biquad parametric EQ, and writes the processed audio
out to a real playback device such as headphones. Everything else in
ToneDeck — the Fastify daemon on port 5055, the CLI, the web UI, the Claude
Code skill — is a control plane sitting beside this path, not inside it. That
separation is deliberate and is the single invariant every other page in this
architecture section assumes: control-plane software can crash or restart
freely, but the DSP process must keep playing audio regardless.

## The daemon is a pure control plane

`packages/daemon/src/index.ts` is the process entrypoint. `buildServer()`
constructs a Fastify instance, registers the preset, cluster, and artwork
route plugins, and — when the UI has been built — serves
`packages/ui/dist` as static files with a single-page fallback so a browser
refresh on `/` still resolves [@daemon-index]. If lifecycle is enabled (the
default), it also constructs the [Lifecycle](daemon/lifecycle) class that
owns the CamillaDSP child process, wires up Auto-EQ and the meter
broadcaster, and calls `lifecycle.reconcile()` once on boot to adopt any
CamillaDSP process a previous daemon run left behind — deliberately never
auto-spawning or auto-grabbing audio, only adopting what is already running
[@daemon-index].

The clearest expression of the control-plane boundary is in the process
signal handlers. On `SIGTERM`/`SIGINT`, the daemon closes only the Fastify
server (and the meter broadcaster and Auto-EQ poll timer); it explicitly does
not call `disengage` or `panic`. The code's own comment states the reasoning
directly: "the control plane going down does not mean audio should
stop" — CamillaDSP keeps playing, and `reconcile()` re-adopts it the next time
a daemon starts [@daemon-index]. This is why a daemon restart during an
`npm run build` or a crash from an unrelated bug does not interrupt whatever
album is currently playing: nothing in the shutdown path touches the DSP
process or the routed audio device.

That same "the control plane can die, audio should not" principle also
motivates the panic path documented in
[Panic independent of the daemon](../decisions/panic-independent-of-daemon) and
the recovery steps in
[Recover from an audio failure](../guides/recover-from-audio-failure): both
assume the daemon itself may be unreachable and design around it rather than
depending on it.

## Why CamillaDSP never restarts between presets

Live preset switching has to be glitch-free — no pop, no dropout, no gap —
or per-song EQ would be unusable in practice. The mechanism that makes this
possible is that the CamillaDSP process itself never restarts when a preset
changes; only its live config is swapped over the websocket
(`client.setConfig(yaml)`) [@lifecycle]. That only works if the new YAML
config is safe for CamillaDSP to hot-load, which in turn requires the
`devices:` block — the sample rate, channel count, and the capture/playback
device names — to be byte-identical to what is already loaded. `packages/shared/src/camillayaml.ts`
builds that block purely from the [profile](../concepts/profile), never the
preset, which is what guarantees the identity across every preset built on
the same profile and device [@camillayaml]. The reasoning behind fixing this
at the profile level rather than deriving it per-preset is recorded in
[Byte-identical devices block](../decisions/byte-identical-devices-block); the
exact shape of the generated YAML — the `Preamp` gain filter, the per-band
`Biquad` filters, and the pipeline — is catalogued in
[CamillaDSP YAML format](../reference/camilladsp-yaml-format).

`Lifecycle._engage()` follows a specific commit order to keep this safe under
failure: it writes the generated YAML to a temp file, runs `camilladsp
--check` against that temp file, and only renames it into place as
`active.yml` after the check passes — so a config that would make CamillaDSP
refuse to start never becomes the live config [@lifecycle]. Applying a preset
after that point (`_applyPreset`) reuses the same already-open websocket
connection and the same playback device saved in `state.lastRealOutput`, so
the byte-identical devices block is a precondition it can rely on rather than
re-derive [@lifecycle]. The [CamillaDSP client](daemon/camilladsp-client)
page covers the websocket protocol itself; the [Lifecycle](daemon/lifecycle)
page covers the full engage/apply/panic state machine this section only
sketches.

## The silence trap: routing output into BlackHole by mistake

The system has one guard that exists purely because of a real production
incident, not a hypothetical one. `emitCamillaYaml` and `emitDevicesBlock` in
`packages/shared/src/camillayaml.ts` call `assertSafePlaybackDevice` before
emitting any config, and it throws if the resolved playback device name is
empty, is the literal string `"null"`, equals the capture device name, or
contains the substring `"blackhole"` (case-insensitive) [@camillayaml]. The
file's own header comment explains why: "a generated config with `device:
null` made CamillaDSP play back INTO BlackHole (the capture loopback) → total
silence" [@camillayaml] — a config that should have named a real output
device instead resolved to nothing, and the DSP dutifully played the EQ'd
signal back into its own input loopback, producing audio that measured as
present but was inaudible to a human sitting in front of the speakers.

The daemon defends against this same failure mode a second time, upstream of
the YAML emitter, in `Lifecycle.resolvePlaybackDevice()`: it treats the
current system output as unsafe if it is empty, contains `"blackhole"`, or
matches the capture device name, and falls back through the saved
`lastRealOutput` and the profile's declared `playbackDeviceName` before
finally refusing to engage with a `no_device` error rather than silently
resolving to BlackHole [@lifecycle]. Two independent checks — one at device
resolution, one at YAML emission — exist because either code path could in
principle be reached with a bad value, and the cost of getting this wrong is
not an error message but audio that appears to work while producing
silence. [Recover from an audio failure](../guides/recover-from-audio-failure)
covers what to do when this or a related audio failure happens live.
