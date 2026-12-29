import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'

// spawn is mocked: this never starts the real claude binary.
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))

import { generateTrackEq } from '../src/eqgen.js'

describe('claude invocation', () => {
  it('has no tools and a neutral cwd', async () => {
    spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() })
      queueMicrotask(() => child.emit('close', 1))
      return child
    })
    const profile = { name: 'x', houseNotes: '', bandTemplate: [], limits: { bandGainDb: [0, 0], preampDb: [0, 0], q: [1, 1], freqHz: [20, 20] } }
    await expect(generateTrackEq({ title: 't', artist: 'a', album: 'b' }, profile as any, { slug: 's' })).rejects.toThrow()
    const [, args, options] = spawn.mock.calls[0]!
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args.indexOf('--tools')).toBeGreaterThan(-1)
    expect(options.cwd).toBe(tmpdir())
  })
})
