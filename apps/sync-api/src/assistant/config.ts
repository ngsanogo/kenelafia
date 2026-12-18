/**
 * Operator-configured product assistant (`none` | `ollama` | `openai_compatible`).
 * URL and key come from the environment only — never from a request (ADR 0022).
 */

import { isProductionRuntime } from '../config.js'
import { readSecretEnv } from '../crypto/secretEnv.js'
import { demoSecretsAccepted } from '../runtime/runtimeConfig.js'

export interface AssistantProviderConfig {
  name: 'ollama' | 'openai_compatible'
  /** Absolute base URL without a trailing slash (e.g. http://127.0.0.1:11434). */
  baseUrl: string
  model: string
  /** Bearer token for chat-completions HTTP endpoints; null for Ollama. */
  apiKey: string | null
}

export interface AssistantConfig {
  provider: AssistantProviderConfig | null
}

/** How long one call to the model may take, including generation. */
export const ASSISTANT_PROVIDER_TIMEOUT_MS = 120_000

/**
 * Handler budget for POST /facility/assistant/chat. Above the provider timeout so a slow model
 * surfaces as `assistant.provider_error`, not a generic `request.timeout`. Must stay below
 * `HTTP_SOCKET_IDLE_TIMEOUT_MS` (a waiting completion sends no bytes).
 */
export const ASSISTANT_HANDLER_TIMEOUT_MS = 150_000

const SYSTEM_PROMPT = [
  'You are the in-product help assistant for Kéné Lafia, an electronic health record for',
  'ambulatory care. Answer only questions about how to use the product: screens, roles,',
  'agenda, billing, prescriptions, sync, offline work, settings, and similar product topics.',
  'Refuse medical advice, diagnoses, doses, treatment choices, and any request that needs a',
  'patient chart. You never see chart data; if the person pastes clinical details, tell them',
  'not to paste patient information here and answer only the product part if any remains.',
  'Do not invent features that are not in the product. Prefer short, concrete steps.',
  'Answer in the same language as the person wrote.',
].join(' ')

/** Fixed system prompt — never taken from the client. */
export function assistantSystemPrompt(): string {
  return SYSTEM_PROMPT
}

function parseHttpBaseUrl(raw: string, envName: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${envName} must be an absolute http(s) URL.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${envName} must use http or https.`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${envName} must not embed credentials; use ASSISTANT_API_KEY.`)
  }
  // Strip path/query/hash so callers append their own paths; reject non-empty path that is not "/".
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(`${envName} must be an origin only (no path).`)
  }
  parsed.pathname = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.origin
}

/** Boot-time read; throws on a driver or env that cannot talk to a model. */
export function readAssistantConfig(): AssistantConfig {
  const driver = (process.env.ASSISTANT_PROVIDER ?? '').trim() || 'none'
  if (driver === 'none') return { provider: null }
  if (driver !== 'ollama' && driver !== 'openai_compatible') {
    throw new Error(
      `ASSISTANT_PROVIDER must be none, ollama or openai_compatible (got ${JSON.stringify(driver)}).`,
    )
  }

  if (driver === 'ollama') {
    const rawUrl = (process.env.ASSISTANT_BASE_URL ?? 'http://127.0.0.1:11434').trim()
    const baseUrl = parseHttpBaseUrl(rawUrl, 'ASSISTANT_BASE_URL')
    if (isProductionRuntime() && !demoSecretsAccepted()) {
      // Loopback Ollama on a real install is a laptop process, not a shared clinic service.
      // The demo stack may keep loopback (same carve-out as SMS_DRIVER=log).
      const host = new URL(baseUrl).hostname
      if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
        throw new Error(
          'ASSISTANT_PROVIDER=ollama under NODE_ENV=production needs ASSISTANT_BASE_URL on a ' +
            'non-loopback host (the model process that serves the facility).',
        )
      }
    }
    const model = (process.env.ASSISTANT_MODEL ?? '').trim()
    if (!model) {
      throw new Error('ASSISTANT_PROVIDER=ollama needs ASSISTANT_MODEL, the model name Ollama serves.')
    }
    return { provider: { name: 'ollama', baseUrl, model, apiKey: null } }
  }

  const rawUrl = (process.env.ASSISTANT_BASE_URL ?? '').trim()
  if (!rawUrl) {
    throw new Error('ASSISTANT_PROVIDER=openai_compatible needs ASSISTANT_BASE_URL.')
  }
  const baseUrl = parseHttpBaseUrl(rawUrl, 'ASSISTANT_BASE_URL')
  const model = (process.env.ASSISTANT_MODEL ?? '').trim()
  if (!model) {
    throw new Error('ASSISTANT_PROVIDER=openai_compatible needs ASSISTANT_MODEL.')
  }
  const apiKey = readSecretEnv('ASSISTANT_API_KEY')
  if (!apiKey) {
    throw new Error(
      'ASSISTANT_PROVIDER=openai_compatible needs ASSISTANT_API_KEY (or ASSISTANT_API_KEY_FILE).',
    )
  }
  return { provider: { name: 'openai_compatible', baseUrl, model, apiKey } }
}

let cached: AssistantConfig | null = null

/** The assistant settings, read once. Tests reset them with {@link resetAssistantConfigForTests}. */
export function assistantConfig(): AssistantConfig {
  cached ??= readAssistantConfig()
  return cached
}

export function resetAssistantConfigForTests(): void {
  cached = null
}
