---
title: "Install and LaunchAgent Design"
summary: "scripts/install.sh generates a per-machine LaunchAgent that keeps CamillaDSP alive across daemon restarts, and scripts/make-launcher.sh builds a native single-instance macOS app so opening ToneDeck from the Desktop never spawns duplicate windows."
topics: [architecture, install]
sources:
  - id: install-sh
    type: file
    path: scripts/install.sh
  - id: make-launcher
    type: file
    path: scripts/make-launcher.sh
  - id: index-src
    type: file
    path: packages/daemon/src/index.ts
---

ToneDeck runs as two long-lived macOS artifacts installed by
`scripts/install.sh`: a LaunchAgent that keeps the Fastify daemon running in
the background, and a Desktop `ToneDeck.app` that gives that daemon a
double-clickable window. Both pieces of tooling exist to solve the same
underlying problem in two different places — the LaunchAgent has to survive
its own daemon dying, and the launcher has to survive being clicked again
while it is already running — and both solutions follow directly from the
control-plane/audio separation described in
[Audio signal chain](audio-signal-chain).

## The LaunchAgent: generated per machine, not shipped

`install.sh` writes `~/Library/LaunchAgents/com.tonedeck.daemon.plist` fresh
on every install run rather than shipping a static plist in the repo, because
the `node` binary path and the repo's absolute path both have to resolve on
the installing machine; the script detects the Homebrew prefix (Apple Silicon
vs. Intel) and substitutes it in [@install-sh]. The generated plist launches
`node packages/daemon/dist/index.js` (`ProgramArguments`), starts at login and
on load (`RunAtLoad: true`), and restarts only on an unsuccessful exit rather
than every exit (`KeepAlive.SuccessfulExit: false`), with a 10-second
`ThrottleInterval` so a crash loop does not spin the CPU [@install-sh]. Logs
go to `~/.tonedeck/logs/daemon.out.log` and `daemon.err.log`, and the script
validates the generated XML with `plutil -lint` before it ever asks
`launchctl` to load it [@install-sh].

The one setting worth calling out on its own is `AbandonProcessGroup: true`.
The plist's own comment states why it is there: "camilladsp is spawned
detached and must outlive daemon restarts (control plane down must not mean
audio down)" [@install-sh]. Without it, launchd's default behavior is to tear
down a job's entire process group when the job itself exits or is restarted —
which would kill CamillaDSP (and audio) every time the daemon crashed,
redeployed, or was manually restarted. `AbandonProcessGroup` tells launchd to
leave child processes running when the parent LaunchAgent job exits, and it
only works as intended because the daemon side cooperates: `Lifecycle` spawns
CamillaDSP with `detached: true` and calls `child.unref()`, explicitly noting
that this "pairs with `AbandonProcessGroup=true` in the LaunchAgent plist"
(see [Lifecycle](daemon/lifecycle)). Neither half of this pairing is
sufficient alone — a detached, unref'd child is still killed if its process
group is torn down, and `AbandonProcessGroup` alone does nothing if the child
was never actually detached from the daemon's process group in the first
place.

Install is also written to be safe to re-run and to clean up after itself.
Before booting the new plist it boots out any already-loaded instance under
the same label (idempotent re-install), migrates away from a pre-rename label
(`com.avyansh.tonedeck.daemon`) if found, and — since ToneDeck's daemon took
over port 5055 from an older, unrelated project — boots out a legacy FT1 Pro
album-switcher LaunchAgent (`com.avyansh.ft1pro.album-switcher`) if it is
still occupying that port [@install-sh]. Verification at the end of the
script polls `/api/health` for up to 20 seconds and then runs `tonedeck
doctor`, so a failed install surfaces immediately rather than silently
leaving a dead daemon behind [@install-sh]. The step-by-step version of this
process, including `--dry-run` and `--no-launcher`, is in
[Install ToneDeck](../guides/install-tonedeck).

## The Desktop launcher: why it has to be a native app

`scripts/make-launcher.sh` builds `ToneDeck.app` from a small Swift source
file compiled with `swiftc -O -target arm64-apple-macos12.0` against Cocoa
and WebKit, ad-hoc code-signed afterward with `codesign --force --sign -`
because Apple Silicon refuses to run an unsigned Mach-O bundle even for a
locally built app [@make-launcher]. The app is a `WKWebView` pointed at
`http://127.0.0.1:5055/` — effectively a browser window with no address bar —
but the file that builds it is explicit that being a real, single-instance
macOS application is the entire point, not an incidental detail.

The script's own comments describe the design it replaced: an earlier
launcher was a zsh script that ran `chrome --app=URL` and exited immediately.
Because that script never stayed running, macOS never registered "ToneDeck"
as a persistent process — every Dock or Finder click re-ran the zsh script,
and Chrome forwards each `--app=` invocation to its existing profile instance
as a brand-new window. The result was a new window on every single click
[@make-launcher]. A native Cocoa app is single-instance "for free": once
launched, `NSApplication`/LaunchServices activates the already-running
process instead of relaunching it, so the failure mode the Chrome-based
launcher had structurally cannot recur.

## Why a rebuild needs a daemon restart, twice over

Two independent staleness traps follow from the LaunchAgent running a fixed
`node packages/daemon/dist/index.js`, and both mean the same recovery step:
restart the daemon with `launchctl kickstart -k
gui/$UID/com.tonedeck.daemon` after any rebuild, not just after a daemon
change.

The first trap is ordinary build drift: the plist launches compiled
JavaScript, so editing anything under `packages/daemon/src/` has no effect on
a running install until `npm run build -w packages/daemon` produces new
`dist` output *and* the daemon restarts to load it. A daemon that has been
running for hours is still executing whatever `dist/index.js` looked like
when it last started, regardless of how recent the source edit is.

The second trap is specific to the UI and easy to misdiagnose because
nothing about the daemon itself changed. `index.ts` registers
`@fastify/static` against `packages/ui/dist` with `wildcard: false`
[@index-src] — with that option, `@fastify/static` enumerates the directory
once, at server startup, and registers one static route per file it finds
at that moment. Rebuilding the UI (`npm run build -w packages/ui`) replaces
`dist` with new, content-hashed filenames (`assets/index-<hash>.js`) without
restarting the daemon, so the running process still only has routes for the
old filenames. A request for the new hashed bundle misses every static
route, falls through to the SPA `setNotFoundHandler`, and gets back
`index.html` — the browser expects a JS module and instead receives
`text/html`, which fails strict MIME-type checks and leaves a blank page
with a console error about an unexpected MIME type. Any new file dropped
into `packages/ui/public/` (a new favicon, for instance) fails the same way
until restart. This is invisible at UI-build time because the build itself
succeeds; it only shows up in the browser, against a daemon that looks
otherwise healthy.

Neither trap fires on a fresh [install](../guides/install-tonedeck): `install.sh`
runs `npm run build` for the whole workspace *before* bootstrapping the
LaunchAgent, so the daemon's very first start already sees current `dist`
output for both packages. The trap is specific to the dev loop of rebuilding
against an already-running daemon — restart after every daemon or UI
rebuild, per [Verify a build with smoke tests](../guides/verify-a-build-with-smoke-tests).

Two `NSApplicationDelegate` methods carry the rest of the single-window
contract. `applicationShouldTerminateAfterLastWindowClosed` returns `false`,
so closing the ToneDeck window does not quit the app — it keeps running so
the Dock icon can reopen the same window instead of cold-launching a new
process [@make-launcher]. `applicationShouldHandleReopen` is what handles
that reopen: if there is no visible window it brings the existing one back
with `makeKeyAndOrderFront`, then activates the app; if a window is already
visible, macOS activates the running instance on its own without this method
spawning anything [@make-launcher]. Together these two overrides are the
entire single-instance guarantee — no lock file, no IPC, no check for an
already-running process, because LaunchServices already provides that
guarantee for a real app bundle and the old shell-script launcher simply
never presented as one.

On launch, the app also checks that the daemon is actually serving the UI:
`ensureDaemon()` probes `/api/health` with `curl -sf --max-time 1`, and if
that fails it runs `launchctl kickstart gui/<uid>/com.tonedeck.daemon` and
polls for up to eight seconds before giving up, so opening the app after a
reboot (when the LaunchAgent may not have finished starting yet) still
resolves to a working window rather than a blank page [@make-launcher]. This
is the same LaunchAgent label the plist above installs, which is why the two
halves of this page — the LaunchAgent and the launcher — have to be
understood together: the launcher assumes the LaunchAgent exists and knows
how to kick it, and the LaunchAgent assumes nothing about the launcher at
all. [Panic independent of the daemon](../decisions/panic-independent-of-daemon)
covers the complementary case where neither of these processes can be
trusted to be alive at all.
