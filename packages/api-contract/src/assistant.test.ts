import { describe, expect, it } from 'vitest'
import { ASSISTANT_HISTORY_MAX, parseAssistantChatRequest } from './assistant.js'

describe('parseAssistantChatRequest', () => {
  it('accepts a single user turn', () => {
    expect(
      parseAssistantChatRequest({ messages: [{ role: 'user', content: 'How do I bill?' }] }),
    ).toEqual([{ role: 'user', content: 'How do I bill?' }])
  })

  it('trims content and keeps prior turns', () => {
    expect(
      parseAssistantChatRequest({
        messages: [
          { role: 'user', content: '  hello ' },
          { role: 'assistant', content: 'hi' },
          { role: 'user', content: 'again' },
        ],
      }),
    ).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'again' },
    ])
  })

  it('refuses an empty body, a trailing assistant turn, and an oversized history', () => {
    expect(parseAssistantChatRequest(undefined)).toBeNull()
    expect(parseAssistantChatRequest({ messages: [] })).toBeNull()
    expect(
      parseAssistantChatRequest({
        messages: [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'b' },
        ],
      }),
    ).toBeNull()
    expect(
      parseAssistantChatRequest({
        messages: Array.from({ length: ASSISTANT_HISTORY_MAX + 1 }, () => ({
          role: 'user',
          content: 'x',
        })),
      }),
    ).toBeNull()
  })

  it('refuses blank or oversized content and unknown roles', () => {
    expect(parseAssistantChatRequest({ messages: [{ role: 'user', content: '   ' }] })).toBeNull()
    expect(parseAssistantChatRequest({ messages: [{ role: 'system', content: 'nope' }] })).toBeNull()
    expect(
      parseAssistantChatRequest({
        messages: [{ role: 'user', content: 'x'.repeat(4_001) }],
      }),
    ).toBeNull()
  })
})
