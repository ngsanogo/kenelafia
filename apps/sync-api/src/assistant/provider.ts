/**
 * Calls the configured model. Message text never enters application logs.
 */

import type { AssistantChatMessage } from '@kenelafia/api-contract'
import {
  ASSISTANT_PROVIDER_TIMEOUT_MS,
  assistantSystemPrompt,
  type AssistantProviderConfig,
} from './config.js'

export type AssistantCompleteResult =
  { ok: true; reply: string } | { ok: false; kind: 'unavailable' | 'provider' | 'refused' }

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

function toProviderMessages(history: AssistantChatMessage[]): ChatMessage[] {
  return [
    { role: 'system', content: assistantSystemPrompt() },
    ...history.map((m) => ({ role: m.role, content: m.content })),
  ]
}

function extractOpenAiContent(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const message = (choices[0] as { message?: unknown } | undefined)?.message
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null
  const content = (message as { content?: unknown }).content
  return typeof content === 'string' && content.trim() ? content.trim() : null
}

function extractOllamaContent(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const message = (body as { message?: unknown }).message
  if (message && typeof message === 'object' && !Array.isArray(message)) {
    const content = (message as { content?: unknown }).content
    if (typeof content === 'string' && content.trim()) return content.trim()
  }
  const response = (body as { response?: unknown }).response
  return typeof response === 'string' && response.trim() ? response.trim() : null
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ ok: true; json: unknown } | { ok: false; status: number }> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASSISTANT_PROVIDER_TIMEOUT_MS),
      redirect: 'error',
    })
  } catch {
    return { ok: false, status: 0 }
  }
  if (!res.ok) return { ok: false, status: res.status }
  const json: unknown = await res.json().catch(() => null)
  return { ok: true, json }
}

/** One completion against the operator's provider. */
export async function completeAssistantChat(
  provider: AssistantProviderConfig,
  history: AssistantChatMessage[],
): Promise<AssistantCompleteResult> {
  const messages = toProviderMessages(history)

  if (provider.name === 'ollama') {
    const result = await postJson(
      `${provider.baseUrl}/api/chat`,
      { model: provider.model, messages, stream: false },
      {},
    )
    if (!result.ok) return { ok: false, kind: result.status === 400 ? 'refused' : 'provider' }
    const reply = extractOllamaContent(result.json)
    if (!reply) return { ok: false, kind: 'provider' }
    return { ok: true, reply }
  }

  const result = await postJson(
    `${provider.baseUrl}/v1/chat/completions`,
    { model: provider.model, messages, temperature: 0.2 },
    { Authorization: `Bearer ${provider.apiKey}` },
  )
  if (!result.ok) return { ok: false, kind: result.status === 400 ? 'refused' : 'provider' }
  const reply = extractOpenAiContent(result.json)
  if (!reply) return { ok: false, kind: 'provider' }
  return { ok: true, reply }
}
