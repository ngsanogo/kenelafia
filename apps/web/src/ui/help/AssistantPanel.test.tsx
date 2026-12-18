// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import { AssistantPanel } from './AssistantPanel'

afterEach(cleanup)

const fetchMock = vi.fn()

vi.mock('@/sync/config', () => ({
  createSyncFetch: () => fetchMock,
  readProblem: async (res: Response) => {
    const body = (await res.json().catch(() => null)) as { code?: string } | null
    return { code: body?.code ?? 'request_failed' }
  },
}))

describe('AssistantPanel', () => {
  afterEach(() => {
    fetchMock.mockReset()
  })

  it('stays hidden when the server has no assistant', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ available: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    const { container } = render(<AssistantPanel siteId="site-1" />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('sends a question and shows the reply', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ available: true, provider: 'ollama', model: 'demo' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ reply: 'Open Settings → Team.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

    render(<AssistantPanel siteId="site-1" />)
    expect(
      await screen.findByRole('heading', { name: S.helpCentre.assistant.title }),
    ).toBeInTheDocument()
    expect(screen.getByText(S.helpCentre.assistant.disclaimer)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(S.helpCentre.assistant.inputLabel), {
      target: { value: 'How do I add a user?' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.helpCentre.assistant.send }))

    expect(await screen.findByText('Open Settings → Team.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/v1/facility/assistant/chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'How do I add a user?' }],
        }),
      }),
    )
  })
})
