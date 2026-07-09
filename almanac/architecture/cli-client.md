---
title: "CLI Client Architecture"
summary: "The tonedeck CLI is a thin commander wrapper that translates every command into an HTTP call against the daemon and maps the response into one of four stable exit codes, the same contract the Claude Code skill relies on to drive ToneDeck without a human at the keyboard."
topics: [architecture, cli]
sources:
  - id: cli-index
    type: file
    path: packages/cli/src/index.ts
  - id: cli-api
    type: file
    path: packages/cli/src/api.ts
  - id: cli-commands
    type: file
    path: packages/cli/src/commands.ts
  - id: readme
    type: file
    path: README.md
---

The `tonedeck` command line holds no audio state and no domain logic of its
own. Every verb — `status`, `list`, `apply`, `tweak`, `revert`, `meters`, and
so on — is commander wiring in `packages/cli/src/index.ts` around an action
function in `packages/cli/src/commands.ts` that calls the daemon's HTTP API
described in [Audio signal chain](audio-signal-chain) and prints either
human-readable text or one JSON object per line [@cli-index]. What makes the
CLI worth a page of its own is not any individual command but the contract
underneath all of them: a fixed mapping from HTTP status to process exit
code, deliberate enough that the README calls it "the seam a future MCP
server will wrap" [@readme]. That contract is what lets both a person typing
commands in a terminal and the Claude Code skill script the same tool without
either one having to parse error text.

## `request()`: the one place HTTP becomes an exit code

Every CLI action goes through `apiGet`/`apiPost`/`apiPut`/`apiDelete` in
`packages/cli/src/api.ts`, which all funnel into a single `request<T>()`
function. A network failure — the daemon is not running, DNS fails, the
socket resets — is caught and rethrown as a `CliError` with exit code `1`
before any HTTP status even exists [@cli-api]. Once a response does come
back, `request()` maps it by status code: `404` (unknown slug) becomes exit
code `2`; `409` (a conflicting state, such as trying to bypass without being
engaged) becomes exit code `3`; `502` (CamillaDSP itself refused something,
such as a rejected config) becomes exit code `3`; any other `4xx` becomes
exit code `2`; anything else falls through to exit code `1` [@cli-api]. The
top-level `index.ts` documents this same table for a human reading `tonedeck
--help`: `0` success, `1` daemon unreachable, `2` user error, `3` daemon
refused [@cli-index].

`422` is the one status code that does not map to a fixed exit code by
itself — `request()` takes an explicit `errorMode: 'user' | 'refused'`
argument and only resolves the `422` case once that mode is known: `'user'`
mode maps it to `2`, `'refused'` mode maps it to `3` [@cli-api]. This split
exists because a `422` from the daemon can mean two different things
depending on which endpoint produced it, and the CLI's job is to tell those
two things apart at the call site rather than push that judgment onto
whoever consumes the exit code.

## Why `create` disagrees with `apply` about what a 422 means

`actionCreate` calls `POST /api/presets` in `'user'` mode, so a `422` there
becomes exit code `2` [@cli-commands]. `actionApply`, `actionRevert`,
`actionPreview`, and `actionBypass` all call their respective endpoints in
`'refused'` mode, so a `422` from any of them becomes exit code `3`
[@cli-commands]. The distinction tracks a real difference in what went wrong:
creating a preset from `--from-json` fails validation because *the input
itself* is malformed or out of range — a user error, exit `2`, fixable by
editing the JSON and trying again. Applying, reverting, previewing, or
toggling bypass on an already-existing preset can fail with the same HTTP
status for a different reason — the daemon understood the request
perfectly well but the *live audio state* will not allow it right now (not
engaged, no saved playback device, and so on) — which is a refusal, exit `3`,
not something more input validation would fix. A caller scripting against
this CLI — most importantly the Claude Code skill described in
[Tune an album with the skill](../guides/tune-an-album-with-the-skill) — can
branch on this distinction without ever inspecting the error message text:
exit `2` means "reconsider what you asked for," exit `3` means "the system
is in a state that does not support this action right now."

`tweak`, notably, goes through `apiPut` for its final `PUT
/api/presets/:slug` call, which `api.ts` defaults to `'user'` mode
[@cli-api] [@cli-commands] — a tweak that fails validation (an unknown vibe
name, a malformed `--vibe name=delta`, an unrecognized band id) is treated as
user error, consistent with `create`.

## The CLI as the seam the skill drives

Every command accepts a global `--json` flag that switches every action from
human-formatted text to one JSON object per line, and a global `--url` flag
that points the CLI at a non-default daemon (used by tests and by anything
running the daemon on a non-standard port) [@cli-index]. The Claude Code
skill in `skill/tonedeck-eq` never talks to CamillaDSP, the preset store, or
the filesystem directly — it drives ToneDeck exclusively through this CLI
with `--json` set, reading the same exit codes and JSON shapes this page
describes. That is why the exit-code contract is treated as load-bearing
rather than cosmetic: it is the only interface between a language model
deciding what to try next and a real audio device it must not damage. The
exact flags and JSON shape of every command are catalogued in
[CLI commands](../reference/cli-commands).
