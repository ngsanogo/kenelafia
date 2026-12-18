/**
 * Product-assistant chat shapes shared by the workstation and the sync API.
 * The server never receives chart fields on this path (ADR 0022).
 */

/** One turn the person or the assistant already spoke. The system prompt stays on the server. */
export type AssistantChatRole = 'user' | 'assistant'

export interface AssistantChatMessage {
  role: AssistantChatRole
  content: string
}

/** What GET /facility/assistant returns when a model is wired. */
export interface AssistantStatusAvailable {
  available: true
  /** Operator-facing name of the driver (`ollama`, `openai_compatible`). */
  provider: string
  /** Model id the operator configured; may be empty when the driver does not name one. */
  model: string
}

export interface AssistantStatusUnavailable {
  available: false
}

export type AssistantStatus = AssistantStatusAvailable | AssistantStatusUnavailable

/** Successful POST /facility/assistant/chat body. */
export interface AssistantChatReply {
  reply: string
}

/** Longest one message may be, characters. Keeps a paste from filling the provider context alone. */
export const ASSISTANT_MESSAGE_MAX = 4_000

/** Longest conversation the workstation may resend, turns included. */
export const ASSISTANT_HISTORY_MAX = 20

const ROLES: readonly AssistantChatRole[] = ['user', 'assistant']

function isRole(value: unknown): value is AssistantChatRole {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

/**
 * Strict read of a chat request. The last turn must be from the user. Empty history or a trailing
 * assistant turn is refused: the model would answer nothing or invent a question.
 */
export function parseAssistantChatRequest(raw: unknown): AssistantChatMessage[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const messages = (raw as { messages?: unknown }).messages
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > ASSISTANT_HISTORY_MAX) {
    return null
  }
  const out: AssistantChatMessage[] = []
  for (const item of messages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const role = (item as { role?: unknown }).role
    const content = (item as { content?: unknown }).content
    if (!isRole(role) || typeof content !== 'string') return null
    const trimmed = content.trim()
    if (trimmed.length === 0 || trimmed.length > ASSISTANT_MESSAGE_MAX) return null
    out.push({ role, content: trimmed })
  }
  if (out[out.length - 1]?.role !== 'user') return null
  return out
}
