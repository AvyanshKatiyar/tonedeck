---
title: "Decision: Generate EQ via the Local claude CLI, Not an API Key"
summary: "eqgen.ts authors track-specific EQ curves by shelling out to the local claude -p CLI with MAX_THINKING_TOKENS=0, rather than calling the Anthropic API with a managed key, trading first-play latency and a claude-availability dependency for zero key-management burden."
topics: [decisions, auto-eq]
sources:
  - id: eqgen-src
    type: file
    path: packages/daemon/src/eqgen.ts
  - id: auto-eq-spec
    type: file
    path: docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md
  - id: sdk-investigation
    type: file
    path: .almanac/pages/eqgen.md
    note: Retired-format legacy wiki page; its frontmatter records ~15 dated SDK-vs-claude-p investigation sessions from 2026-06-16. Cited only for the synthesized non-determinism finding, not the individual sessions.
---

[Auto-EQ](../architecture/daemon/auto-eq) needs to author a genuinely
track-specific parametric EQ curve for every new song, and it needs to do
that without adding an Anthropic API key anywhere to the daemon's dependency
graph. `packages/daemon/src/eqgen.ts`
gets there by shelling out to the local `claude -p` CLI as a child process
instead of calling a managed API, trading first-play latency and a
dependency on an interactively-authenticated CLI for zero key-management
burden [@eqgen-src].

**Status:** Implemented; the Auto-EQ design spec records "no Anthropic
API/SDK key path" as a locked non-goal [@auto-eq-spec].

## Context

Auto-EQ needs to author a genuinely track-specific parametric EQ curve the
first time it sees a new song — not a generic house curve, but one shaped to
that recording's actual mix. The obvious way to get an LLM to do that is the
Anthropic API with a provisioned key, but the daemon already had no API-key
path anywhere in its design, and the spec explicitly wanted to keep it that
way rather than introduce key provisioning, storage, and a billing surface
just for this one feature [@auto-eq-spec].

## Decision

`packages/daemon/src/eqgen.ts` generates EQ curves by spawning the local
`claude` binary as a child process — `claude -p --model sonnet <prompt>` —
and parsing JSON out of its stdout. There is no API key anywhere in the path
[@eqgen-src]. The design spec lists the generation backend as "CLI-first
only" and calls out that the daemon already had no key and the intent is to
keep it that way [@auto-eq-spec].

Three operational details make this actually work reliably from inside a
`launchd`-managed background process:

- **`MAX_THINKING_TOKENS=0`.** The spec documents the gotcha directly:
  without this environment variable, `claude -p` can spend roughly 140
  seconds thinking before it responds, which blows through any reasonable
  request timeout [@auto-eq-spec]. `eqgen.ts` sets it unconditionally on every
  spawned process [@eqgen-src].
- **A widened `PATH`.** `launchd` starts the daemon with a minimal `PATH`
  that usually does not include wherever a user's `claude` binary actually
  lives (commonly `~/.local/bin`). `eqgen.ts` prepends
  `~/.local/bin`, `/opt/homebrew/bin`, and `/usr/local/bin` to `PATH` before
  spawning, and the binary name itself can be overridden with
  `TONEDECK_CLAUDE_BIN` for non-standard installs [@eqgen-src].
- **stdin closed, not inherited.** The spawn uses
  `stdio: ['ignore', 'pipe', 'pipe']` because `claude -p` otherwise blocks
  waiting for stdin input; the code comment notes this produces empty or
  prose-only output instead of JSON specifically under concurrent batch use
  — i.e. during a `corpus-build` run generating many presets in parallel,
  where stdin contention across processes would otherwise silently corrupt
  results [@eqgen-src].

The request has a default 90-second timeout, after which the child process is
sent `SIGKILL` and the call is treated as a failure [@eqgen-src]. The
resulting JSON is schema-validated by `parsePreset` before it's accepted; the
daemon's `PresetStore` is the layer that applies the authoritative house-limit
clamp on top of whatever the model returns [@eqgen-src].

`claude -p` was also the deliberate choice over routing the same prompt
through an SDK-based Claude session, and that choice is stronger than a
convenience preference. A same-day investigation compared identical
generation prompts sent through `claude -p` against the same prompts sent
through an SDK entrypoint with Bash available: the SDK sessions did not
reliably honor an explicit "respond with only a JSON object, no prose"
instruction — the same song, the same prompt, and the same branch produced
either a direct JSON response or a full detour through the interactive
`tonedeck-eq` skill's CLI workflow, non-deterministically, session to session
[@sdk-investigation]. `claude -p` does not have this failure mode by
construction rather than by prompt discipline: it never exposes the Bash tool
to the model at all, so there is no tool-invocation path for a generation
call to wander into regardless of how the prompt is worded [@eqgen-src]. Any
future move of batch or Auto-EQ generation onto an SDK-style entrypoint would
need an explicit tool-access constraint (not just prompt wording) to keep the
same JSON-only guarantee this decision currently gets for free.

## Consequences

There is real first-play latency: a brand-new song has to wait on a live
`claude -p` call before Auto-EQ has a curve for it, which the spec addresses
at the UI layer with a "tuning..." shimmer state rather than by forcing an
immediate switch to a worse, generic EQ while the real one is generated
[@auto-eq-spec]. If `claude` is missing from `PATH` or the user is logged
out, the spec defines a `backend: 'unavailable'` state in which existing
presets — anything already generated and cached — still apply normally, but
nothing new can be authored until `claude` is reachable again
[@auto-eq-spec]. This dependency on a local, interactively-authenticated CLI
process is the direct tradeoff for never having to provision, rotate, or pay
for a managed API key; the design accepts that operational quirk in exchange
for keeping the daemon's dependency surface and cost model exactly as simple
as it was before Auto-EQ existed. How this generation step fits into the rest
of Auto-EQ's polling and preset-resolution flow is covered in
[Auto-EQ (AutoDJ)](../architecture/daemon/auto-eq), and the separate
decision to run AutoDJ itself inside the daemon rather than as an external
process is recorded in
[Keep the AutoDJ module in the daemon](in-daemon-autodj-module). The same
`claude -p` mechanism, and the reason it must stay off the always-on
daemon's critical path for bulk batch work, is discussed from the corpus side
in [Keep heavy corpus IO in scripts, not the daemon](cli-first-corpus-scripts).
