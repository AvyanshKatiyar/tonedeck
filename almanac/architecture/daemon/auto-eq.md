---
title: "Auto-EQ (AutoDJ)"
summary: "AutoDJ polls Apple Music for the current track, resolves a preset for it (exact track, then album, then a freshly generated one via the local Claude CLI), applies it through Lifecycle, and yields to manual control until the next track change."
topics: [architecture, daemon, auto-eq]
sources:
  - id: autodj-src
    type: file
    path: packages/daemon/src/autodj.ts
  - id: nowplaying-src
    type: file
    path: packages/daemon/src/nowplaying.ts
  - id: eqgen-src
    type: file
    path: packages/daemon/src/eqgen.ts
  - id: autodj-test
    type: file
    path: packages/daemon/test/autodj.test.ts
  - id: index-src
    type: file
    path: packages/daemon/src/index.ts
  - id: auto-eq-spec
    type: file
    path: docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md
---

`AutoDJ` is the module that lets ToneDeck follow whatever is playing in
Apple Music's Music.app and keep the right EQ preset loaded per song, without
a person manually switching presets between tracks. It is built as an
`EventEmitter` with three modes — `off`, `armed`, and `yielded` — and its
armed/disarmed state is persisted across daemon restarts to
`~/.tonedeck/auto.json` [@autodj-src] [@index-src]. The decision to build this
as one module living inside the daemon process, rather than as a separate
watcher script, is recorded in
[In-daemon AutoDJ module](../../decisions/in-daemon-autodj-module). The mode
and generation-in-progress changes `AutoDJ` emits are relayed to the UI over
the same channel as meters and lifecycle events — see
[The meter broadcaster and the /ws channel](meters-and-websocket).

## Reading what's playing

`readNowPlaying()` in `nowplaying.ts` shells out to `osascript`, asking
Music.app for its player state, the current track's database ID, name,
artist, and album, joined with `|` [@nowplaying-src]. The tricky part of
parsing that output is that a song title can itself contain a `|` character,
so the parser anchors the *artist* and *album* fields to the **last two**
pipe-delimited fields and lets the title absorb everything in between — the
source file's own worked example is `"playing|9|Intro | Outro|Nas|Illmatic"`
parsing to `title="Intro | Outro"`, `artist="Nas"`, `album="Illmatic"`
[@nowplaying-src]. Any failure calling `osascript` — Music.app not running,
AppleScript erroring, a malformed reply with fewer than five fields — is
swallowed and treated as player state `"closed"` rather than thrown, so a
transient AppleScript hiccup never crashes the poll loop [@nowplaying-src].

## The poll loop and its debounce

`AutoDJ.tick()` is driven by a `setInterval` in `index.ts`, by default every
2000ms and overridable via `TONEDECK_AUTO_POLL_MS` [@index-src]. Each tick
reads now-playing, does nothing if the mode is `off` or a tick is already
running (`this.ticking` guards re-entrancy), and does nothing if the reported
track ID matches the last-applied one [@autodj-src]. When the track ID
changes, `tick()` doesn't resolve a preset immediately — it records the new
track ID as "pending" with a timestamp and waits for `debounceMs` (default
4000ms) of the *same* track ID before acting [@autodj-src]. This debounce
exists because skipping through a playlist rapidly would otherwise trigger a
burst of preset resolutions (and, worse, a burst of generation attempts) for
tracks the listener never actually settles on.

## Resolving a preset: track, then album, then generate

Once a track has been pending long enough, `resolveAndApply` looks for a
preset in this order [@autodj-src]:

1. An exact preset for the track (`slugify(artist, title)`).
2. A preset for the album (`slugify(artist, album)`), if the track has no
   dedicated preset.
3. If the track is inside a post-failure cooldown window (see below), fall
   back to the album preset again rather than retry generation.
4. Otherwise, generate a new track-specific preset via `generateAndStore`.

`resolveAndApply` also refuses to do anything at all unless
`lifecycle.engaged` is true [@autodj-src] — Auto-EQ never grabs audio on its
own; it only acts on top of an EQ chain a user has already engaged through
[Lifecycle](lifecycle).

## Generating a preset with the local Claude CLI

`generateAndStore` guards generation with two limits before it ever shells
out to a model: it dedupes concurrent generation requests for the same track
ID (`this.inFlight`), and it enforces an hourly budget — 30 generations per
hour by default (`maxGenPerHour`) — counted only against *successful*
generations, falling back to the album preset if the budget is already spent
[@autodj-src]. On a failed generation, the track is put into a cooldown
(60 seconds by default, `genCooldownMs`) so a track that keeps failing to
generate doesn't respawn a `claude` process on every single poll tick
[@autodj-src].

`generateTrackEq` in `eqgen.ts` is what actually calls the model: it spawns
`claude -p --model sonnet` with the prompt on the command line, no API key
involved — the reasoning behind generating locally through the CLI rather
than an API key is recorded in
[Local CLI EQ generation, no API key](../../decisions/local-cli-eq-generation-no-api-key).
Three details in how that subprocess is spawned exist specifically to make
it reliable under `launchd`, where the daemon actually runs:

- `MAX_THINKING_TOKENS` is set to `'0'` in the child's environment
  [@eqgen-src]. Without it, `claude -p` can spend roughly 140 seconds
  thinking before responding, which blows past the generation timeout — a
  gotcha documented in the Auto-EQ design spec rather than in a code comment
  [@auto-eq-spec].
- `PATH` is widened to include `~/.local/bin` (and `/opt/homebrew/bin`,
  `/usr/local/bin`) ahead of whatever `PATH` the daemon inherited, because
  `launchd` gives processes a minimal `PATH` that usually doesn't include
  wherever the user's `claude` binary actually lives [@eqgen-src].
- `stdin` is explicitly set to `'ignore'`. Left open, `claude -p` blocks
  waiting for stdin input and eventually warns about receiving no data; under
  concurrent batch generation (as used by the
  [corpus and clustering pipeline](../corpus-and-clustering)) that
  contention was producing empty output [@eqgen-src].

The default timeout is 90 seconds, enforced with a `SIGKILL` if exceeded
[@eqgen-src]. The prompt asks for 3-6 bands and is written to explicitly
discourage a generic result: it instructs the model to commit to a curve
that fits *this specific recording's* mastering and genre, giving concrete
examples (a dull mix should get real top-end air; a harsh modern master
should get firm presence cuts) and states plainly that "two genuinely
different-sounding songs MUST get genuinely different curves" [@eqgen-src].
Only gain and preamp bounds in that prompt come from the profile
(`profile.limits.bandGainDb`/`preampDb`); frequency and Q are hardcoded
literals (`20-20000 Hz`, `0.3-5`) that happen to match the schema-wide
`BandSchema` bounds rather than a per-profile limit — a separate prompt
builder, `buildOptimizePrompt` (used by `/api/optimize-preamp`, see below),
does pull `profile.limits.freqHz`/`q` for its bounds, so the two prompts are
not symmetric in what they read from the profile [@eqgen-src]. `eqgen.ts`'s
job stops at schema validity — `parsePreset` confirms the model's JSON
parses into a well-formed preset — but it is not the safety authority. The
generated preset is only ever actually stored through
`store.createPreset(preset, { clamp: true })` [@autodj-src], so
[PresetStore](preset-store)'s clamp/autoTrim/headroom gate is what actually
enforces the house safety limits on model output, not `eqgen.ts` itself.

## Yielding to manual control

`AutoDJ`'s constructor subscribes to `lifecycle.on('applied', ...)`. If the
mode is `armed` and the applied slug is *not* the slug AutoDJ itself just
told `Lifecycle` to apply (tracked in `this.initiatedSlug`), the mode
transitions to `yielded` [@autodj-src]. This is how manual overrides work: if
a listener manually picks a different preset while Auto-EQ is following the
music, AutoDJ notices the mismatch and steps back rather than fighting the
manual choice on the next poll tick.

That yield is not permanent. `tick()` only flips mode back from `yielded` to
`armed` once it sees a genuinely **new** track ID come through — so a manual
override is honored exactly until the next song change, at which point
Auto-EQ resumes following automatically [@autodj-src]. `autodj.test.ts`
exercises this transition alongside the debounce, budget, and cooldown
behaviors described above [@autodj-test].

## A related, separate use of the same mechanism

`eqgen.ts` also exports `optimizeForPreamp`, the backend behind
`/api/optimize-preamp` — a one-shot loudness rebalance of an existing
preset's band gains for a new target preamp, not a per-track decision AutoDJ
makes on its own [@eqgen-src]. It shares the same "shell out to the local
`claude` CLI with a JSON-only prompt" mechanism as track generation, but it
is invoked directly by a route handler, not by `AutoDJ`'s poll loop. The
UI's only caller is the "Optimize for loudness" button in
[Library and tuning console](../ui/library-and-tuning-console)'s
`PresetDrawer`.
