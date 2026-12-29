/** Authors an EQ preset for one track by shelling out to the local Claude CLI
 *  (`claude -p`). No API key. Schema-validates the model output; the PresetStore
 *  applies the authoritative house-limit clamp on create. */
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { parsePreset, type Preset, type Profile } from '@tonedeck/shared'

export class EqGenError extends Error {
  constructor(msg: string) { super(msg); this.name = 'EqGenError' }
}

/** Minimal track shape we need (avoids importing the NowPlaying type cycle). */
export interface TrackMeta { title: string | null; artist: string | null; album: string | null }

export type GenExec = (prompt: string, timeoutMs: number) => Promise<string>

const defaultExec: GenExec = (prompt, timeoutMs) =>
  new Promise((resolve, reject) => {
    // The daemon runs under launchd with a minimal PATH (/opt/homebrew/bin:/usr/bin:/bin),
    // which usually does NOT include the Claude CLI (e.g. ~/.local/bin/claude). Prepend the
    // common user-bin locations so `claude` resolves regardless of launch context, and allow
    // an explicit override via TONEDECK_CLAUDE_BIN.
    const home = process.env.HOME ?? ''
    const PATH = [
      `${home}/.local/bin`,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      process.env.PATH ?? '',
    ]
      .filter(Boolean)
      .join(':')
    const bin = process.env.TONEDECK_CLAUDE_BIN || 'claude'
    // stdin MUST be ignored. `claude -p` otherwise blocks reading stdin (it warns
    // "no stdin data received in 3s"); under concurrent batch use that contention
    // produces empty/prose output → "no JSON object". 'ignore' closes stdin so
    // claude proceeds immediately. (Harmless under launchd, which already has no
    // stdin — this only fixes shell/batch contexts like corpus-build.)
    // `claude -p` boots a full Claude Code session, which loads the user's whole
    // settings stack (CLAUDE.md, auto-memory, ~50 skill descriptions, plugins) as
    // system-prompt tokens before it reads a ~1.5 KB EQ task — and re-pays that on
    // every track. Measured: 19.9s median without these flags, 5.8s with, and the
    // spread tightens from 16.6-31.5s to 5.7-6.4s. None of that context is relevant
    // to authoring an EQ, so the session is stripped to a bare prompt runner.
    const child = spawn(bin, [
      '-p',
      '--model', 'sonnet',
      '--strict-mcp-config',
      // the prompt carries untrusted track metadata: no built-in tools (MCP is off above)
      '--tools', '',
      '--setting-sources', '',
      '--system-prompt', 'You are a parametric EQ authoring engine. Output only JSON.',
      prompt,
    ], {
      cwd: tmpdir(),
      env: { ...process.env, MAX_THINKING_TOKENS: '0', PATH },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let errOut = ''
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(() => reject(new Error(`claude timed out after ${timeoutMs}ms`)))
    }, timeoutMs)
    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => (errOut += d.toString()))
    child.on('error', (e) => finish(() => reject(e)))
    child.on('close', (code) =>
      finish(() =>
        code === 0
          ? resolve(out)
          : reject(new Error(`claude exited ${code}: ${errOut.slice(0, 200)}`)),
      ),
    )
  })

export interface GenerateOpts { slug: string; exec?: GenExec; timeoutMs?: number }

export interface OptimizeOpts { exec?: GenExec; timeoutMs?: number }

/** The profile's calibrated bands, rendered as an id/default table for the prompt. */
function bandTable(profile: Profile): string {
  return profile.bandTemplate
    .map((b) => `  ${b.id.padEnd(14)} ${b.type} @ ${b.freq} Hz, q ${b.q}`)
    .join('\n')
}

function buildPrompt(track: TrackMeta, profile: Profile): string {
  const [gLo, gHi] = profile.limits.bandGainDb
  const [pLo, pHi] = profile.limits.preampDb
  const [qLo, qHi] = profile.limits.q
  const [fLo, fHi] = profile.limits.freqHz
  return [
    `You are tuning a parametric EQ for the headphone chain "${profile.name}".`,
    `House notes: ${profile.houseNotes}`,
    ``,
    `Track: "${track.title}" by ${track.artist} (album: ${track.album}).`,
    ``,
    `Work in two steps:`,
    `1. Picture how THIS recording actually sounds on THIS chain — its era, genre,`,
    `   mastering loudness, and the one or two problems a listener would notice.`,
    `2. Address those problems with the smallest set of bands that does the job.`,
    ``,
    `This chain has calibrated bands. Use these ids exactly as written — they are how`,
    `the rest of the system addresses each band, and a preset that invents its own ids`,
    `loses its tone controls:`,
    bandTable(profile),
    ``,
    `Return 3-6 of them. Omit a band you don't need rather than including it at 0 dB.`,
    `The freq and q above are defaults: shift them when the recording calls for it`,
    `(freq ${fLo}-${fHi} Hz, q ${qLo}-${qHi}), but keep each band's id and type.`,
    ``,
    `Calibration:`,
    `- Dull or dark mix: real top-end air. Harsh or loud modern master: firm cuts.`,
    `- Bass-shy mix: a clear low-shelf lift. Boomy one: a low cut.`,
    `- Band gain ${gLo} to ${gHi} dB; preamp ${pLo} to ${pHi} dB.`,
    `- Set preamp to offset the boosts: the combined peak of bands + preamp must not exceed 0 dB.`,
    `- Use as much of the range as the recording honestly needs, and no more. A gentle`,
    `  record should get a gentle curve; don't inflate one to look decisive.`,
    ``,
    `Respond with ONLY a JSON object, no prose:`,
    `{"preamp": number, "intent": "short phrase", "notes": "one sentence, max 25 words",`,
    ` "bands": [{"id": "${profile.bandTemplate[0]?.id ?? 'Bass'}", "type": "${profile.bandTemplate[0]?.type ?? 'lowshelf'}", "freq": number, "q": number, "gain": number}]}`,
  ].join('\n')
}

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : raw
  // Takes the outermost {..}. Leading prose containing a stray '{' (or trailing
  // prose with a stray '}') will fail JSON.parse → EqGenError → caller falls back.
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end < 0) throw new EqGenError('no JSON object in model output')
  try { return JSON.parse(body.slice(start, end + 1)) } catch (e) {
    throw new EqGenError(`model output was not valid JSON: ${(e as Error).message}`)
  }
}

/** Keeps the model's band ids — the vibe controls address bands by id, so a preset
 *  with invented ids silently grows duplicate bands when a vibe is applied. Falls
 *  back to a positional id only where one is missing or would collide. */
function withBandIds(bands: unknown[]): object[] {
  const seen = new Set<string>()
  return bands.map((b, i) => {
    const raw = (b as { id?: unknown }).id
    let id = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : `b${i + 1}`
    if (seen.has(id)) {
      let n = i + 1
      while (seen.has(`b${n}`)) n++
      id = `b${n}`
    }
    seen.add(id)
    return { ...(b as object), id }
  })
}

function buildOptimizePrompt(preset: Preset, targetPreamp: number, profile: Profile): string {
  const [gLo, gHi] = profile.limits.bandGainDb
  const [pLo, pHi] = profile.limits.preampDb
  const [qLo, qHi] = profile.limits.q
  const [fLo, fHi] = profile.limits.freqHz
  const bandList = preset.bands
    .map((b) => `  {id:${b.id}, type:${b.type}, freq:${b.freq}, q:${b.q}, gain:${b.gain}}`)
    .join('\n')
  return [
    `You are re-balancing a parametric EQ preset for the headphone chain "${profile.name}" (${profile.houseNotes}).`,
    `Track: "${preset.title}" by ${preset.artist ?? 'Unknown'}.`,
    `Current preamp: ${preset.preamp} dB. The user wants preamp = ${targetPreamp} dB.`,
    `Current bands:\n${bandList}`,
    `Re-balance the band gains so the EQ stays clean and well-balanced at preamp = ${targetPreamp} dB.`,
    `No clipping; leave headroom. Apply gentle equal-loudness compensation:`,
    `  - The combined peak of bands + preamp must not exceed 0 dB, so the higher the preamp,`,
    `    the smaller the boosts.`,
    `Preserve the musical intent: "${preset.intent}".`,
    `Bounds: band gain ${gLo}..${gHi} dB, preamp ${pLo}..${pHi} dB, q ${qLo}..${qHi}, freq ${fLo}..${fHi} Hz.`,
    `Return the same bands with the same ids — do not rename, add, or drop any.`,
    `Respond ONLY with JSON — no prose:`,
    `{"preamp": number, "intent": "short phrase", "notes": "one sentence, max 25 words",`,
    ` "bands": [{"id": "...", "type": "...", "freq": number, "q": number, "gain": number}]}`,
  ].join('\n')
}

export async function optimizeForPreamp(
  preset: Preset,
  targetPreamp: number,
  profile: Profile,
  opts: OptimizeOpts = {},
): Promise<Preset> {
  const exec = opts.exec ?? defaultExec
  const timeoutMs = opts.timeoutMs ?? 90_000
  let out: string
  try { out = await exec(buildOptimizePrompt(preset, targetPreamp, profile), timeoutMs) }
  catch (e) { throw new EqGenError(`claude CLI failed: ${(e as Error).message}`) }

  const parsed = extractJson(out) as { preamp?: number; intent?: string; notes?: string; bands?: unknown[] }
  if (!Array.isArray(parsed.bands) || parsed.bands.length === 0) throw new EqGenError('no bands in model output')

  const candidate = {
    ...preset,
    preamp: Number(parsed.preamp ?? targetPreamp),
    bands: withBandIds(parsed.bands),
    intent: parsed.intent ?? preset.intent,
    notes: parsed.notes ?? preset.notes,
    updatedAt: new Date().toISOString(),
  }
  try { return parsePreset(candidate) }
  catch (e) { throw new EqGenError(`optimized preset failed schema: ${(e as Error).message}`) }
}

export async function generateTrackEq(track: TrackMeta, profile: Profile, opts: GenerateOpts): Promise<Preset> {
  const exec = opts.exec ?? defaultExec
  const timeoutMs = opts.timeoutMs ?? 90_000
  let out: string
  try { out = await exec(buildPrompt(track, profile), timeoutMs) }
  catch (e) { throw new EqGenError(`claude CLI failed: ${(e as Error).message}`) }

  const parsed = extractJson(out) as { preamp?: number; intent?: string; notes?: string; bands?: unknown[] }
  if (!Array.isArray(parsed.bands) || parsed.bands.length === 0) throw new EqGenError('no bands in model output')

  const now = new Date().toISOString()
  const candidate = {
    schemaVersion: 1 as const,
    slug: opts.slug,
    kind: 'track' as const,
    title: track.title ?? 'Unknown',
    artist: track.artist ?? undefined,
    album: track.album ?? undefined,
    profile: profile.id,
    preamp: Number(parsed.preamp ?? 0),
    bands: withBandIds(parsed.bands),
    intent: parsed.intent ?? 'auto',
    notes: parsed.notes,
    provenance: { createdBy: 'claude' as const, model: 'sonnet (cli)', history: [] },
    version: 1,
    createdAt: now,
    updatedAt: now,
  }
  try { return parsePreset(candidate) } // schema sanity; the store does the house clamp
  catch (e) { throw new EqGenError(`generated preset failed schema: ${(e as Error).message}`) }
}
