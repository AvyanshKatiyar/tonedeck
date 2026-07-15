---
title: "EQ Symptom Map and Band-Guide Lookup Tables"
summary: "The tonedeck-eq skill's reference tables: the six-band template with its hard and safe-range limits, extra surgical bands, and the vague-word/specific-symptom to vibe/band mappings the skill uses to translate a listener's complaint into a tweak command."
topics: [reference, skill, eq-tuning, vibes]
sources:
  - id: band-guide
    type: file
    path: skill/tonedeck-eq/references/band-guide.md
  - id: symptom-map
    type: file
    path: skill/tonedeck-eq/references/symptom-map.md
  - id: ft1pro-profile
    type: file
    path: profiles/ft1pro.json
---

`skill/tonedeck-eq/references/band-guide.md` and
`skill/tonedeck-eq/references/symptom-map.md` are the two lookup tables the
Claude Code skill reads while [tuning an album](../guides/tune-an-album-with-the-skill).
`band-guide.md` describes what each of the six template bands does and where
its safe and hard-limit ranges sit; `symptom-map.md` translates a listener's
own words — "harsh," "muddy," "make it warmer" — into either a
[vibe](../concepts/vibes) step or a specific band move, expressed as a
`tonedeck tweak` command. Both files exist because the skill is not supposed
to guess: every adjustment it proposes traces back to one of these two
tables, and every band move is stated as a specific, small, named-band
change rather than a vague appeal to "more bass" or "less treble."

## The six-band template

The `ft1pro` [profile](../concepts/profile)'s `bandTemplate` defines six bands
that every preset built for the FT1 Pro headphone starts from
[@ft1pro-profile]. `band-guide.md` documents the same six bands with a
listener-facing description, an engineer-facing description, and a "safe
everyday range" narrower than the profile's hard clamp limits
[@band-guide]:

| Band | Type / freq / Q | Safe everyday range | Hard limit | Role |
|---|---|---|---|---|
| `Bass` | lowshelf, 60 Hz, Q 0.7 | −3..+4 dB | −8..+6 dB | weight and rumble; the FT1 Pro's planar driver takes this shelf cleanly, so it is the main "more body" lever |
| `KickBody` | peaking, 120 Hz, Q 0.9 | −2..+2.5 dB | −8..+6 dB | punch and thump of kick/bass guitar, the "slam" zone just above the sub |
| `LowMidClean` | peaking, 250 Hz, Q 1.0 | −3..+1.5 dB | −8..+6 dB | the mud/congestion band; usually a cut, especially on dense mixes |
| `UpperMidTame` | peaking, 3200 Hz, Q 1.2 | −3..+1.5 dB | −8..+6 dB | the first harshness lever — bite, edge, "shout" |
| `PresenceTame` | peaking, 5000 Hz, Q 2.0 | −3..+1 dB | −8..+6 dB | the second harshness/sibilance lever — sharpness and "sss" |
| `Air` | highshelf, 10000 Hz, Q 0.7 | −2..+2.5 dB | −8..+6 dB | sparkle and openness above 10 kHz |

The hard limits in the table above are the same numbers as
`profiles/ft1pro.json`'s `limits.bandGainDb` (`[-8, 6]`) and `limits.q`
(`[0.3, 5]`) [@ft1pro-profile] [@band-guide] — the band-guide's "hard limit"
language describes the exact clamp enforced in code, documented in
[safety and headroom-verdict rules](safety-and-headroom-rules). The preamp
itself has a hard limit of 0..+4 dB, again matching
`profile.limits.preampDb` [@ft1pro-profile] [@band-guide]; its house default
is 0 dB and negative preamp is disabled [@band-guide]. `band-guide.md` frames
the difference between the two ranges
as a diagnostic signal: the safe range is "where good-sounding music tuning
lives," and hitting the hard limit "almost always means you reached for the
wrong band" [@band-guide] — the clamp is a backstop, not a target.

### Extra bands beyond the template

Six bands are not always enough. `band-guide.md` documents three named
surgical bands that can be added to a preset, each with a fixed shape and a
narrower "always a cut" or bounded gain range [@band-guide]:

| Band | Type / freq / Q | Use for | Sensible gain |
|---|---|---|---|
| `DeEss` | peaking, 6500 Hz, Q 3 | sibilance and cymbal spit a `PresenceTame` cut can't reach without dulling the top | −5..−2 dB |
| `MudCut` | peaking, 700 Hz, Q 1.4 | boxy/honky low-mid congestion a 250 Hz cut can't reach | −4..−1.5 dB |
| `SubTame` | lowshelf, 35 Hz, Q 0.7 | subsonic rumble/room boom (rarely, adding deep sub) | −4..+2 dB |

Two rules govern these bands. First, their ids must be PascalCase and
descriptive — `DeEss`, `MudCut`, `SubTame` are the three the skill knows about
[@band-guide]. Second, they can only be added at preset creation time, baked
into the `bands` array of the JSON passed to `create`; `tweak --band DeEss
...` fails on a preset that does not already contain a `DeEss` band, because
`tweak` can only adjust bands already present in the preset (the six template
bands or a previously baked-in extra band). Giving an existing preset a new
band requires deleting and recreating it, which resets its version history —
the guide says to do this only when genuinely needed [@band-guide].

## Vague words to a vibe

`symptom-map.md` splits the mapping in two. When the listener describes a
*feeling* rather than a specific frequency problem, the skill nudges a
[vibe](../concepts/vibes) by one step (vibes are relative `±` steps, in
contrast to band `--gain`, which sets an absolute value) [@symptom-map]:

| They say | Vibe | Direction |
|---|---|---|
| "warmer", "cozier", "less clinical" | `warmth` | up |
| "punchier", "more slam", "more groove" | `punch` | up |
| "clearer", "brighter", "more detail", "vocals forward" | `clarity` | up |
| "smoother", "less fatiguing", "easier on the ears" | `smoothness` | up |
| "more sparkle", "more air", "more open up top" | `sparkle` | up |

Vibe steps are capped at `±3` by the daemon; the skill starts every new vibe
adjustment at step 1 [@symptom-map]. The reverse wording — "too bright" or
"harsh" — is not a vibe-down of `warmth`; per `symptom-map.md`'s specific-
symptom table below, wording like "harsh" routes to a concrete band cut on
`UpperMidTame` rather than a vibe move, since the skill treats a stated pain
point as specific enough to name a band directly [@symptom-map].

## Specific symptoms to a band move

For a symptom tied to a describable frequency problem, `symptom-map.md`
prescribes a single named band and a direction, always as a first, small
step of about 1.2 dB (or 1.0–1.5 dB for a few rows) [@symptom-map]:

| They say | Band(s) | Direction | Step |
|---|---|---|---|
| "harsh", "shrill", "it hurts", "aggressive" | `UpperMidTame` | down | ~1.2 dB |
| "sibilant", "essy", "the sss hurts", "spitty cymbals" | `PresenceTame` | down | ~1.2 dB |
| "muddy", "congested", "thick", "blanket over it" | `LowMidClean` | down | ~1.2 dB |
| "boomy", "bloated", "one-note bass" | `Bass` | down | ~1.2 dB |
| "thin", "no body", "weightless", "small" | `Bass` | up | ~1.2 dB |
| "dull", "veiled", "no air", "closed-in", "dark" | `Air` | up | ~1.2 dB |
| "honky", "boxy", "nasal" | `UpperMidTame` + `LowMidClean` | down | ~0.8 dB each |
| "fatiguing over time", "tiring", "can't listen long" | `smoothness` vibe | up | 1 step |
| "vocals buried", "can't hear the singer" | `UpperMidTame` | up | ~1.0 dB |
| "bass is flabby", "loose", "wooly" | `KickBody` | down | ~1.2 dB |
| "bass is missing", "where's the low end" | `Bass` | up | ~1.5 dB |

Every row in this table is governed by three rules stated at the top of
`symptom-map.md` [@symptom-map]:

1. `--gain` sets an **absolute** value, not a delta — the skill must run
   `tonedeck show <slug> --json` first to read a band's current gain, then
   compute `current ± step` before calling `tweak`.
2. Moves are capped at about 1.5 dB per band per step; one small move, then
   re-ask how it sounds, rather than one large guess.
3. Every `tweak` call should carry `--reason "<their actual words>"`, so a
   preset's version history reads as a diary of what was asked and why.

## Special cases the tables call out explicitly

`symptom-map.md` documents three situations where the honest answer is not a
simple band lookup [@symptom-map]:

- **Global loudness has no direct knob, and preamp cannot go negative.**
  `tweak` only moves bands and vibes; there is no preamp flag, and ToneDeck
  will not apply a preamp below 0 dB. If a preset is too loud even at low
  system volume, the honest options are to pull down the largest boost
  (usually `Bass`) a step, or, if the listener wants the whole preset quieter
  without changing its shape, to lower the system volume instead — there is
  no preset-side escape hatch below the 0 dB floor.
- **"Compressed / no dynamics / flat / lifeless" is honestly unfixable by
  EQ.** The guide states plainly that EQ cannot restore dynamic range lost in
  mastering; there is no band that adds it back. The only offered response is
  a cosmetic "gentle smile" — a small `LowMidClean` cut paired with a small
  `Air` boost — presented to the listener as perceived openness, not a real
  fix, with the mastering limitation named out loud.
- **Sibilance or mud a template cut can't resolve** routes to the two
  surgical bands from the band guide, `DeEss` (6.5 kHz, Q 3) or `MudCut` (700
  Hz, Q 1.4), which cannot be added through `tweak` and require recreating
  the preset with the band baked into its JSON.

These tables are consumed directly by the skill workflow in
[tune an album with the skill](../guides/tune-an-album-with-the-skill); the
vibe and band concepts they reference are defined in
[vibes](../concepts/vibes) and [profile](../concepts/profile).
