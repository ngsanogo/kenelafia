import { afterEach, describe, expect, it } from 'vitest'
import { readAssistantConfig, resetAssistantConfigForTests } from './config.js'

const ENV = [
  'ASSISTANT_PROVIDER',
  'ASSISTANT_BASE_URL',
  'ASSISTANT_MODEL',
  'ASSISTANT_API_KEY',
  'NODE_ENV',
  'SYNC_ACCEPT_DEMO_SECRETS',
  'CORS_ORIGIN',
] as const

describe('readAssistantConfig', () => {
  const saved: Partial<Record<(typeof ENV)[number], string | undefined>> = {}

  afterEach(() => {
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    resetAssistantConfigForTests()
  })

  function remember() {
    for (const key of ENV) saved[key] = process.env[key]
  }

  it('is off when the provider is unset or none', () => {
    remember()
    delete process.env.ASSISTANT_PROVIDER
    expect(readAssistantConfig().provider).toBeNull()
    process.env.ASSISTANT_PROVIDER = 'none'
    expect(readAssistantConfig().provider).toBeNull()
  })

  it('reads an Ollama endpoint for native development', () => {
    remember()
    delete process.env.NODE_ENV
    process.env.ASSISTANT_PROVIDER = 'ollama'
    process.env.ASSISTANT_BASE_URL = 'http://127.0.0.1:11434'
    process.env.ASSISTANT_MODEL = 'qwen2.5:7b'
    expect(readAssistantConfig().provider).toEqual({
      name: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5:7b',
      apiKey: null,
    })
  })

  it('refuses loopback Ollama under production outside the demo', () => {
    remember()
    process.env.NODE_ENV = 'production'
    delete process.env.SYNC_ACCEPT_DEMO_SECRETS
    process.env.CORS_ORIGIN = 'https://clinic.example'
    process.env.ASSISTANT_PROVIDER = 'ollama'
    process.env.ASSISTANT_BASE_URL = 'http://127.0.0.1:11434'
    process.env.ASSISTANT_MODEL = 'qwen2.5:7b'
    expect(() => readAssistantConfig()).toThrow(/non-loopback/)
  })

  it('refuses a path on the base URL and an unknown driver', () => {
    remember()
    delete process.env.NODE_ENV
    process.env.ASSISTANT_PROVIDER = 'ollama'
    process.env.ASSISTANT_BASE_URL = 'http://127.0.0.1:11434/api'
    process.env.ASSISTANT_MODEL = 'qwen2.5:7b'
    expect(() => readAssistantConfig()).toThrow(/origin only/)
    process.env.ASSISTANT_PROVIDER = 'carrier-pigeon'
    expect(() => readAssistantConfig()).toThrow(/none, ollama or openai_compatible/)
  })

  it('requires a key for a chat-completions HTTP endpoint', () => {
    remember()
    delete process.env.NODE_ENV
    process.env.ASSISTANT_PROVIDER = 'openai_compatible'
    process.env.ASSISTANT_BASE_URL = 'https://llm.example'
    process.env.ASSISTANT_MODEL = 'demo-model'
    delete process.env.ASSISTANT_API_KEY
    expect(() => readAssistantConfig()).toThrow(/ASSISTANT_API_KEY/)
    process.env.ASSISTANT_API_KEY = 'test-key-not-a-secret'
    expect(readAssistantConfig().provider).toMatchObject({
      name: 'openai_compatible',
      baseUrl: 'https://llm.example',
      model: 'demo-model',
      apiKey: 'test-key-not-a-secret',
    })
  })
})
