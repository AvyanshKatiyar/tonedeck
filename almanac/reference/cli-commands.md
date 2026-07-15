---
title: "CLI Command Reference"
summary: "Exact flags, HTTP calls, and exit codes for every tonedeck command, the interface both a human at a terminal and the Claude Code skill drive ToneDeck through."
topics: [reference, cli]
sources:
  - id: cli-index
    type: file
    path: packages/cli/src/index.ts
  - id: cli-commands
    type: file
    path: packages/cli/src/commands.ts
  - id: cli-api
    type: file
    path: packages/cli/src/api.ts
---

The `tonedeck` binary is built with `commander` in `packages/cli/src/index.ts`; every subcommand below is registered there and its behavior implemented as an `action*` function in `packages/cli/src/commands.ts` [@cli-index] [@cli-commands]. This page is the exact lookup surface for every command, its flags, and the exit code it produces — for the reasoning behind the exit-code contract itself, see [CLI client architecture](../architecture/cli-client).

## Global options and exit codes

Every command accepts two global options, defined once on the root `program` [@cli-index]:

| Option | Default | Effect |
|---|---|---|
| `--url <url>` | `$TONEDECK_URL`, else `http://127.0.0.1:${TONEDECK_PORT ?? 5055}` | Daemon base URL every HTTP call is made against |
| `--json` | off | Prints one JSON object per stdout line instead of human-formatted text |

`tonedeck --help` documents the exit-code contract directly, and every action funnels through `packages/cli/src/api.ts`'s `request()` to enforce it [@cli-index] [@cli-api]:

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Daemon unreachable / network error (fetch threw before any HTTP status existed) |
| `2` | User error: unknown slug (`404`), bad arguments, or a `422` in `'user'` error mode |
| `3` | Daemon refused: `409` conflict, a `422` in `'refused'` error mode, or `502` upstream failure |

The `422` case is decided per call site, not by status code alone: `request()` takes an explicit `errorMode: 'user' | 'refused'` argument, and each command below is listed with the mode it uses [@cli-api]. `create` and `tweak` use `'user'` mode, so a validation failure maps to exit `2`; `apply`, `revert`, `preview`, and `bypass` use `'refused'` mode, so the same status maps to exit `3` [@cli-commands].

## Command table

| Command | Flags | HTTP call | 422 mode |
|---|---|---|---|
| `status` | — | `GET /api/status` | — |
| `list` | — | `GET /api/presets` | — |
| `clusters` | `--threshold <db>` (default 1.5) | `GET /api/clusters` | — |
| `show <slug>` | — | `GET /api/presets/:slug` | — |
| `apply <slug>` | `--no-engage` | `POST /api/presets/:slug/apply` | refused |
| `on [slug]` | — | `POST /api/engage` | refused |
| `off` | — | `POST /api/disengage` | — |
| `panic` | — | `POST /api/panic` | — |
| `bypass <on\|off>` | — | `POST /api/bypass` | refused |
| `create` | `--from-json <file>`, `--no-clamp`, `--no-auto-trim`, `--apply` | `POST /api/presets` | user |
| `tweak <slug>` | `--band <id>` (repeatable), `--gain <db>`, `--q <q>`, `--freq <hz>`, `--vibe <name=delta>` (repeatable), `--reason <text>`, `--apply` | `PUT /api/presets/:slug` | user |
| `versions <slug>` | — | `GET /api/presets/:slug/versions` | — |
| `revert <slug>` | `--original`, `--to <version>`, `--reason <text>`, `--apply` | `POST /api/presets/:slug/revert` | refused |
| `delete <slug>` | `-y`, `--yes` | `DELETE /api/presets/:slug` | — |
| `preview` | `--from-json <file>` | `POST /api/preview` | refused |
| `meters` | `--watch`, `--seconds <n>` | `GET /ws` (websocket) | — |
| `art <slug>` | — | `GET /api/presets/:slug` + probe `GET /api/artwork/:slug` | — |
| `doctor` | — | multiple (see below) | — |
| `health` | — | `GET /api/health` | — |
| `auto [on\|off]` | `--now` | `GET/POST /api/auto`, `POST /api/auto/now` | — |

All flags follow [the daemon HTTP API](daemon-http-api), which defines the exact request/response shapes each call above produces.

## `--from-json` and stdin

`create` and `preview` both take `--from-json <file>`, where the literal value `-` reads a full JSON document from stdin instead of a file [@cli-commands]. Both fail with exit `2` on unreadable files or malformed JSON, before the payload is even sent to the daemon [@cli-commands].

## `tweak`: positional pairing, not name matching

`tweak <slug>` accepts `--band`, `--gain`, `--q`, and `--freq` as independently repeatable flags, collected into four parallel arrays [@cli-index]. The Nth `--gain` value applies to the Nth `--band` value by array index — it is not matched by band id or by value equality [@cli-commands]. For example, `tweak mbdtf --band Bass --band Air --gain 1 --freq 12000` applies both `--gain 1` and `--freq 12000` to `Bass` (index `0`, the first `--band` listed), because there is only one `--gain` value and one `--freq` value; `Air` (index `1`) is left completely untouched, since `opts.gains[1]` and `opts.freqs[1]` are both `undefined` at that index [@cli-commands]. Editing two bands in one call requires a flag at every index for every array being used, for example `--band Bass --band Air --gain 1 --gain 0 --freq 12000 --freq 15000`. A `--gain` value with no corresponding `--band` at the same index is silently ignored because the loop is bounded by `opts.bands.length` [@cli-commands]. If a named band does not already exist on the preset, `tweak` copies it from the profile's `bandTemplate` at gain `0` before applying edits, and throws (exit `2`) if the profile template has no band with that id either [@cli-commands]. `--vibe <name=delta>` applies a named [vibe](../concepts/vibes) adjustment via `applyVibes`; an unknown vibe name or a delta that fails to parse as a number is a `CliError` with exit code `2` [@cli-commands]. `tweak` requires at least one of `--vibe` or a `--band`/`--gain`/`--q`/`--freq` edit — calling it with none throws exit `2` [@cli-commands].

## `revert`: three selection modes

`revert <slug>` restores a previous saved version of a preset's sound (preamp, bands, intent, notes), leaving identity fields like `slug`, `title`, and `artwork` untouched [@cli-commands]. With no flags it undoes the most recent saved change; `--to <version>` restores a specific numbered snapshot; `--original` restores the factory builtin values, falling back through the daemon's own resolution order documented in [the daemon HTTP API](daemon-http-api) [@cli-commands]. `--apply` re-applies the reverted preset (without engaging) after the revert succeeds [@cli-commands].

## `doctor`: six checks, exit 1 on any failure

`doctor` runs six independent checks and prints a PASS/FAIL/WARN table, exiting with code `1` if any check reports `FAIL` [@cli-commands]:

1. Daemon reachable — `GET /api/health` succeeds.
2. `camilladsp` binary present at the hardcoded path `/opt/homebrew/bin/camilladsp`.
3. `SwitchAudioSource` is on `PATH` (checked via `which`).
4. `"BlackHole 2ch"` appears in the daemon's reported output devices (`GET /api/status`).
5. Engaged-state consistency — `WARN`, not `FAIL`, if the daemon reports `engaged: true` but `dspState: null` (CamillaDSP not actually responding); the check suggests running `tonedeck panic`.
6. At least one preset is loaded (`GET /api/presets`).

Checks 4–6 are marked `FAIL` outright, with a `(daemon unreachable)` detail, if check 1 already failed [@cli-commands]. `health` is documented as "an alias for first doctor check" and is just `GET /api/health` on its own [@cli-index] [@cli-commands].

## `meters`: the only command that speaks WebSocket

`meters` is the one command that does not use `apiGet`/`apiPost`; it opens a raw WebSocket to `/ws` (rewriting `http(s)` to `ws(s)` in the daemon URL) and reads `type: 'meters'` frames [@cli-commands]. Without `--watch` it collects frames for one second, then closes the socket and prints a summary; with `--watch` it prints every frame as it arrives, either until `Ctrl-C` or until `--seconds <n>` elapses [@cli-commands]. The exact frame shapes on `/ws` are catalogued in [the daemon HTTP/WS API reference](daemon-http-api).

## `auto`: the argument is a subcommand, not a flag

`auto` is declared as `auto [state]`, so `on`/`off` are positional arguments, not options; passing anything else falls through to a status read (`GET /api/auto`) [@cli-index] [@cli-commands]. `--now` takes priority over the `state` argument: it calls `POST /api/auto/now` to force a debounce-free re-resolve of whatever Apple Music is currently playing, then reads status back, regardless of whether `on`/`off` was also passed [@cli-commands].

## `art`: deriving cache status without a JSON body

`GET /api/artwork/:slug` returns a raw JPEG or a `404`/`502` — it never returns JSON — so `art <slug>` cannot simply parse its response [@cli-commands]. Instead it calls `apiProbe`, a variant of the fetch wrapper that inspects only the HTTP status and drains the body, and maps the result to one of three CLI-only states: `probe.ok` → `"cached"`, HTTP `502` → `"fetchable"` (the daemon could resolve it live but hasn't cached it yet), anything else (including a thrown network error) → `"missing"` [@cli-commands] [@cli-api]. This tri-state is a CLI-side interpretation; the daemon route itself only ever returns success, `404`, or (per the caveat in [the daemon HTTP API reference](daemon-http-api)) an unreachable `502` — every current artwork-resolution failure surfaces as `404`, so `art` in practice only ever reports `"cached"` or `"missing"`; `"fetchable"` is live CLI code waiting on a daemon-side failure mode that cannot currently occur.

The exit-code contract and the `errorMode` split are what let the Claude Code skill described in [Tune an album with the skill](../guides/tune-an-album-with-the-skill) script these commands without parsing error text.
