// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import type { Alert } from '@/clinical/alerts'
import { S, fmt } from '@/i18n'
import { ClinicalAlertBanner } from './ClinicalAlertBanner'

const fever: Alert = {
  conceptCode: 'temperature',
  level: 'critical',
  message: 'T° ≥ 39 °C : fièvre élevée — urgence',
  source: 'PCIME',
  contentVersion: 'test',
}

const coded: Alert = {
  conceptCode: 'signes-danger',
  level: 'critical',
  messageKey: 'signesDanger',
  sourceKey: 'codedRuleSource',
  contentVersion: 'test',
}

const discordance: Alert = {
  conceptCode: 'hauteur-uterine',
  level: 'warning',
  messageKey: 'huAgDiscordance',
  messageParams: { hu: 22, sa: 28 },
  sourceKey: 'huAgSource',
  contentVersion: 'test',
}

describe('ClinicalAlertBanner', () => {
  afterEach(cleanup)

  it('shows pack message and source for threshold rules', () => {
    render(<ClinicalAlertBanner alerts={[fever]} />)
    expect(screen.getByText(fever.message!)).toBeInTheDocument()
    expect(screen.getByText(fever.source!)).toBeInTheDocument()
  })

  it('resolves messageKey / sourceKey via i18n', () => {
    render(<ClinicalAlertBanner alerts={[coded]} />)
    expect(screen.getByText(S.clinical.alerts.signesDanger)).toBeInTheDocument()
    expect(screen.getByText(S.clinical.alerts.codedRuleSource)).toBeInTheDocument()
  })

  it('formats messageParams into the i18n template', () => {
    render(<ClinicalAlertBanner alerts={[discordance]} />)
    expect(
      screen.getByText(fmt(S.clinical.alerts.huAgDiscordance, { hu: 22, sa: 28 })),
    ).toBeInTheDocument()
  })
})
