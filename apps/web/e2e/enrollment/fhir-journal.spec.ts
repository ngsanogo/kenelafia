import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * FHIR chart export is offline-first and audited via `logAccess`. Exercises the identifying-export
 * gate + download success copy — not clinical correctness of the bundle contents.
 */

const PASSWORD = 'SecurePass2024!'
const PATIENT_FAMILY = 'FhirE2e'
const PATIENT_GIVEN = 'Aïcha'
const EXPORT_REASON = 'E2E audit: subject-access copy for synthetic chart'
const exportDonePrefix = fr.patient.exportFhirDone.split('{n}')[0] ?? 'Dossier exporté'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet FHIR',
    codePrefix: 'FHR',
    adminName: 'Dr Fhir',
    password: PASSWORD,
  })
}

async function createPatient(page: Page): Promise<void> {
  await page.getByRole('button', { name: fr.nav.patients, exact: true }).click()
  await page.getByRole('button', { name: fr.patient.new }).click()
  await expect(page.getByRole('heading', { name: fr.patient.new })).toBeVisible()
  // Required Field appends sr-only « Champ obligatoire »; match the label prefix like other enrollment specs.
  await page.getByRole('textbox', { name: /^Nom/ }).fill(PATIENT_FAMILY)
  await page.getByRole('textbox', { name: /^Prénom/ }).fill(PATIENT_GIVEN)
  await page.locator('input[type="date"]').fill('1990-03-15')
  await page.getByRole('button', { name: fr.common.save, exact: true }).click()
  await expect(page.getByText(`${PATIENT_FAMILY} ${PATIENT_GIVEN}`).first()).toBeVisible()
}

async function openExport(page: Page): Promise<void> {
  await page.getByText(`${PATIENT_FAMILY} ${PATIENT_GIVEN}`).first().click()
  await page.getByRole('button', { name: fr.patient.exportFhir }).click()
  await expect(page.getByLabel(fr.exportGate.reasonLabel)).toBeVisible()
}

test('administrator FHIR export requires a reason and reports success', async ({ page }) => {
  await enrollPractice(page)
  await createPatient(page)

  await openExport(page)
  await page.getByLabel(fr.exportGate.reasonLabel).fill(EXPORT_REASON)
  await page.getByRole('button', { name: fr.exportGate.confirm }).click()

  await expect(page.getByText(exportDonePrefix)).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/fhir-journal.png', fullPage: true })
})

test('the patient summary leaves as a document of its own, once the person was told what stays out', async ({
  page,
}) => {
  await enrollPractice(page)
  await createPatient(page)
  await openExport(page)

  await page.getByRole('radio', { name: new RegExp(fr.exportGate.whatSummary.split(' (')[0]) }).check()
  await expect(page.getByText(fr.exportGate.factSummarySensitive)).toBeVisible()
  await page.getByLabel(fr.exportGate.reasonLabel).fill(EXPORT_REASON)
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: fr.exportGate.confirm }).click()

  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^patient-summary-FHR-.+\.fhir\.json$/)
  const document = JSON.parse(await readFile(await download.path(), 'utf8')) as {
    type: string
    entry: { resource: { resourceType: string } }[]
  }
  expect(document.type).toBe('document')
  expect(document.entry.map((e) => e.resource.resourceType)).toEqual([
    'Composition',
    'Patient',
    'Organization',
  ])
  await expect(page.getByText(fr.patient.exportSummaryDone)).toBeVisible()
})
