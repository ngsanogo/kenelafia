/** Facility SMS routes and public signed receipt webhook. */
import { Hono } from 'hono'
import type pg from 'pg'
import { requirePermission, getAuth } from '../auth/auth.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { demoPhoneMessages, smsConfig } from './gateway.js'
import { parseRecallRequest } from '@kenelafia/api-contract'
import { recordReceipt, sendRecalls, sendTestMessage, smsOverview } from './service.js'

const PHONE = /^[+0-9][0-9 .()-]{5,19}$/

/** Mounted on the authenticated `/facility` group: the person session applies. */
export function createSmsFacilityRoutes(pool: pg.Pool): Hono {
  const sms = new Hono()

  sms.get('/sms', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    return c.json(await smsOverview(pool, getAuth(c).siteId))
  })

  sms.post('/sms/test', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const raw: unknown = await c.req.json().catch(() => undefined)
    const phone = raw && typeof raw === 'object' ? (raw as { phone?: unknown }).phone : undefined
    if (typeof phone !== 'string' || !PHONE.test(phone.trim())) {
      return validationProblem(c, [{ field: 'phone', code: 'validation.invalid_format' }])
    }
    const result = await sendTestMessage(pool, getAuth(c).siteId, phone.trim())
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  sms.post('/sms/recalls', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const items = parseRecallRequest(await c.req.json().catch(() => undefined))
    if (!items) return validationProblem(c, [{ field: 'recalls', code: 'validation.invalid_format' }])
    const result = await sendRecalls(pool, getAuth(c).siteId, items)
    if (!result.ok) return problem(c, result.code)
    return c.json({ results: result.results })
  })

  sms.get('/sms/demo-phone', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    if (smsConfig().gateway?.name !== 'log') return problem(c, 'sms.unavailable')
    return c.json({ messages: demoPhoneMessages(getAuth(c).siteId) })
  })

  return sms
}

/** Public: the gateway calls it, and the signature is the only proof it is the gateway. */
export function createSmsReceiptRoutes(pool: pg.Pool): Hono {
  const receipts = new Hono()
  receipts.post('/receipts', async (c) => {
    const result = await recordReceipt(pool, await c.req.text(), c.req.header('X-Signature'))
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })
  return receipts
}
