import { afterEach, describe, expect, it, vi } from 'vitest'
import { completeAssistantChat } from './provider.js'
import type { AssistantProviderConfig } from './config.js'

describe('completeAssistantChat', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const ollama: AssistantProviderConfig = {
    name: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'demo',
    apiKey: null,
  }

  it('returns the Ollama reply and never puts the user text in the fetch URL', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('http://127.0.0.1:11434/api/chat')
      const body = JSON.parse(String(init?.body)) as {
        messages: { role: string; content: string }[]
      }
      expect(body.messages[0]?.role).toBe('system')
      expect(body.messages.some((m) => m.content.includes('secret-patient'))).toBe(true)
      return new Response(JSON.stringify({ message: { content: ' Open Settings → Team. ' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchFn)

    const result = await completeAssistantChat(ollama, [
      { role: 'user', content: 'How do I add a user? secret-patient' },
    ])
    expect(result).toEqual({ ok: true, reply: 'Open Settings → Team.' })
  })

  it('maps a failed provider call to provider_error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('down', { status: 503 })),
    )
    await expect(completeAssistantChat(ollama, [{ role: 'user', content: 'hello' }])).resolves.toEqual({
      ok: false,
      kind: 'provider',
    })
  })

  it('calls the chat-completions HTTP path with the bearer token', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://llm.example/v1/chat/completions')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-test')
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Use the Agenda tab.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchFn)
    const result = await completeAssistantChat(
      {
        name: 'openai_compatible',
        baseUrl: 'https://llm.example',
        model: 'demo',
        apiKey: 'sk-test',
      },
      [{ role: 'user', content: 'Where is the agenda?' }],
    )
    expect(result).toEqual({ ok: true, reply: 'Use the Agenda tab.' })
  })
})
