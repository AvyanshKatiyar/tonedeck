import type { FastifyPluginAsync } from 'fastify'
import type { AutoDJ } from '../autodj.js'

export interface AutoPluginOpts {
  autodj: Pick<AutoDJ, 'mode' | 'arm' | 'disarm' | 'tickNow'>
  persist: (enabled: boolean) => Promise<void>
}

const autoPlugin: FastifyPluginAsync<AutoPluginOpts> = async (fastify, { autodj, persist }) => {
  const status = () => ({ mode: autodj.mode, following: autodj.mode === 'armed' })

  fastify.get('/api/auto', async () => status())

  fastify.post('/api/auto', async (req, reply) => {
    const body = (req.body ?? {}) as { on?: unknown }
    if (typeof body.on !== 'boolean') {
      return reply.status(422).send({ error: 'body.on must be a boolean' })
    }
    if (body.on) autodj.arm()
    else autodj.disarm()
    await persist(body.on)
    return status()
  })

  // Tune the current track now; answers early if that needs a generation.
  fastify.post('/api/auto/now', async () => {
    const result = await autodj.tickNow()
    return { ...status(), ...result }
  })
}

export default autoPlugin
