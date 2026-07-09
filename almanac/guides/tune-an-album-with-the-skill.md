---
title: "Tune an Album with the Claude Code Skill"
summary: "Use the tonedeck-eq Claude Code skill's eight-step workflow to design, apply, verify, and iterate a preset from plain language like 'tune Madvillainy for my headphones' or 'vocals are buried'."
topics: [guides, skill]
sources:
  - id: skill-md
    type: file
    path: skill/tonedeck-eq/SKILL.md
  - id: worked-examples
    type: file
    path: skill/tonedeck-eq/references/worked-examples.md
---

The `tonedeck-eq` Claude Code skill is what turns a sentence like "tune
Madvillainy for my headphones" or "vocals are buried" into a real preset
change on the daemon. It is installed by `scripts/install-skill.sh` as a
symlink at `~/.claude/skills/tonedeck-eq` and is triggered by natural-language
requests to tune an album, fix a reported sound problem, adjust tone, manage
presets, or undo a change [@skill-md]. This guide walks through its fixed
eight-step workflow so a maintainer — human or Claude — knows what happens at
each stage and why.

## The mental model

A background daemon owns CamillaDSP; the skill never touches audio plumbing,
preset files, or CamillaDSP configuration directly. Every action goes through
the `tonedeck` CLI over HTTP. Machine-readable output comes from adding
`--json`; warnings the daemon returns are printed to stderr as `! ...` lines
regardless [@skill-md]. Every preset is six bands plus a preamp value that the
daemon validates, clamps to per-headphone limits, and applies live. The full
CLI surface used here is catalogued in
[CLI Commands](../reference/cli-commands).

## Step 1 — know the current state

Before touching anything, the skill checks what's actually happening. If audio
seems broken or the user sounds alarmed, it runs `tonedeck doctor` first (see
[Recover from an Audio Failure](recover-from-audio-failure) for that path
in isolation). Otherwise it runs `tonedeck status --json` and reads `engaged`,
`activePreset`, and `bypass` before deciding anything [@skill-md].

## Step 2 — look for an existing preset

`tonedeck list --json` then `tonedeck show <slug> --json`. The skill never
creates a duplicate of something that already exists; `create` itself refuses
to overwrite an existing slug, exiting with code 3 and an "already exists"
error, which is the guardrail that makes this rule enforceable rather than
just a suggestion [@skill-md].

## Step 3 — design a new preset, if none exists

For a genuinely new album, artist, or genre, the skill designs bands from
music-production knowledge (era, mastering style, genre traits) and creates
the preset by piping JSON on stdin:

```bash
tonedeck create --from-json - <<'JSON'
{ "schemaVersion":1, "slug":"...", "kind":"album", ... }
JSON
```

If step 1 showed `engaged:true`, it adds `--apply` to hear the result
immediately; if `engaged:false`, it creates first and then runs
`tonedeck on <slug>` separately, since `create --apply` applies the preset
without engaging ToneDeck on its own [@skill-md]. The worked example in the
skill's reference docs shows this concretely for *Madvillainy*: bass and
kick-body bands get modest boosts for the boom-bap low end, `LowMidClean` and
`UpperMidTame` get small cuts to control sample mud and lo-fi edge, and a
`+2 dB` house-default preamp is set, letting the daemon auto-trim if headroom
requires it [@worked-examples].

## Step 4 — read the response and relay every warning

The daemon clamps out-of-range gains and auto-trims the preamp whenever the
predicted peak would exceed the profile's clip headroom. Both surface as
`warnings` in the response. The skill's rule is to relay every one of these to
the user in plain words — for example, "the engine trimmed the volume 0.5 dB
to stay clip-safe" — never to silence or fight them [@skill-md]. What
"auto-trim" and clip headroom actually mean at the DSP level is covered in
[Safety Headroom](../concepts/safety-headroom).

## Step 5 — verify

`tonedeck status --json` confirms `activePreset` matches the slug just
created or tweaked. The skill also watches `clippedSamples`: if that counter
is climbing fast, it offers to cut the preamp by roughly 1 dB rather than
waiting for the user to notice distortion [@skill-md].

## Step 6 — ask, never declare

The skill's rule is explicit: never declare success on its own. The user's
ears are the only real test, so every one of the workflow's worked examples —
building a new preset, fixing an existing one, and a one-step vibe change —
ends by asking a direct question such as "how does it sound?" rather than
asserting the tuning is done [@skill-md][@worked-examples].

## Step 7 — iterate from the user's own words

Follow-up feedback ("still a little sharp on the cymbals," "make it warmer")
is mapped through the symptom map covered in
[EQ Symptom Map](../reference/eq-symptom-map) to a specific band or vibe.
Every step stays small — at most 1.5 dB per band per tweak — and always
passes `--reason "<the user's actual words>"` so the preset's saved history
reads like a tuning diary rather than a stream of unexplained numeric edits
[@skill-md]. The *Donda* worked example shows this in miniature: "sounds
harsh" moves the 3.2 kHz `UpperMidTame` band down one step and triggers a 2 dB
auto-trim because it's the first edit to that preset; a follow-up "still a
little sharp on the cymbals" then moves the 5 kHz `PresenceTame` band down a
smaller amount, with no further trim needed [@worked-examples].

## Step 8 — pick vibe or band depending on how the feedback was phrased

A vague ask like "warmer" or "punchier" maps to a `--vibe` adjustment (see
[Vibes](../concepts/vibes)); a specific complaint like "3 kHz is harsh" or
"too sibilant" maps to a `--band` adjustment naming the exact filter to move
[@skill-md]. The one-step vibe example demonstrates the former: `tonedeck
tweak madvillainy --vibe warmth=1 --apply` lifts the low bands, eases the
low-mid cut, and pulls a touch of air off in a single coordinated move, again
followed by an auto-trim warning and a question back to the user
[@worked-examples].

## Hard rules that don't bend

A few constraints apply throughout the whole workflow, not just one step:

- Everything goes through the CLI. The skill never edits preset JSON on disk,
  and never touches `~/.tonedeck`, CamillaDSP, or `SwitchAudioSource`
  directly [@skill-md].
- "Audio broken," "silent," or "my ears hurt" always triggers
  `tonedeck panic` first, then `tonedeck doctor`, before any tuning is
  attempted [@skill-md].
- `--no-clamp` and `--no-auto-trim` are never used unless the user explicitly
  demands it and has been warned it removes the clipping safety net
  [@skill-md].
- `tweak --band` can only move a band that is already in the preset or in the
  six-band template. A genuinely new surgical band (a de-esser, a mud cut) has
  to be baked into the preset JSON at `create` time — `tweak` cannot add a
  non-template band [@skill-md].
- Undo always goes through the CLI's own history: `tonedeck revert <slug>`
  undoes the last change, `--original` restores the factory version, and
  `tonedeck versions <slug>` lists what exists. A revert moves the version
  counter forward and is itself revertable, so it's never a silent rewrite
  of history [@skill-md].
