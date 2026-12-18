/** Facility product-assistant routes. Behind the person session (ADR 0022). */
import { Hono } from 'hono'
import type { ProblemCode } from '@kenelafia/api-contract'
import { parseAssistantChatRequest } from '@kenelafia/api-contract'
import { getAuth } from '../auth/auth.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { log } from '../runtime/observability.js'
import { createRateLimiter } from '../runtime/rateLimit.js'
import { assistantConfig } from './config.js'
import { completeAssistantChat } from './provider.js'

/** Per-person chat budget: enough for real use, low enough to blunt a runaway loop. */
const chatLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 })

export function createAssistantFacilityRoutes(): Hono {
  const assistant = new Hono()

  // Availability is not a privilege: every live person session may ask whether help chat is on.
  assistant.get('/assistant', (c) => {
    const provider = assistantConfig().provider
    if (!provider) return c.json({ available: false as const })
    return c.json({
      available: true as const,
      provider: provider.name,
      model: provider.model,
    })
  })

  assistant.post('/assistant/chat', async (c) => {
    const { siteId, userId } = getAuth(c)
    const limited = chatLimiter.take(`assistant:${siteId}:${userId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }

    const provider = assistantConfig().provider
    if (!provider) return problem(c, 'assistant.unavailable')

    const messages = parseAssistantChatRequest(await c.req.json().catch(() => undefined))
    if (!messages) {
      return validationProblem(c, [{ field: 'messages', code: 'validation.invalid_format' }])
    }

    const started = Date.now()
    const result = await completeAssistantChat(provider, messages)
    const ms = Date.now() - started
    if (!result.ok) {
      log('warn', 'assistant_chat_failed', {
        site: siteId,
        user: userId,
        turns: messages.length,
        ms,
        kind: result.kind,
      })
      const code: ProblemCode =
        result.kind === 'refused' ? 'assistant.refused' : 'assistant.provider_error'
      return problem(c, code)
    }
    log('info', 'assistant_chat_ok', {
      site: siteId,
      user: userId,
      turns: messages.length,
      ms,
      replyChars: result.reply.length,
    })
    return c.json({ reply: result.reply })
  })

  return assistant
}
