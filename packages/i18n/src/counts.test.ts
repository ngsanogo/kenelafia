import { describe, expect, it } from 'vitest'
import { fr } from './fr'
import { en } from './en'

/**
 * A count a physician reads on a working day agrees with its number, in both languages. « 1
 * dose(s) en retard » is a form to fill, not a sentence; read aloud, « relance(s) » is noise.
 */
describe('counts read on a working day', () => {
  it('agree with one and with several, in French', () => {
    expect(fr.worklist.immunizationOverdue(1, '9 nov.')).toBe(
      '1 dose en retard · plus ancienne attendue le 9 nov.',
    )
    expect(fr.worklist.immunizationOverdue(2, '9 nov.')).toBe(
      '2 doses en retard · plus ancienne attendue le 9 nov.',
    )
    expect(fr.nav.followUpBadgeAria('Accueil', 1)).toBe('Accueil, 1 relance à traiter')
    expect(fr.nav.followUpBadgeAria('Accueil', 72)).toBe('Accueil, 72 relances à traiter')
    expect(fr.nav.billingBadgeAria('Caisse', 16)).toBe('Caisse, 16 patients en file caisse')
    expect(fr.patient.tabBillingBadgeAria('Facturation', 1)).toBe('Facturation, 1 élément en attente')
    expect(fr.patient.listCount(1)).toBe('1 dossier')
    expect(fr.patient.listCount(33)).toBe('33 dossiers')
    expect(fr.patient.billingOutstanding('2 000 FCFA', 1)).toBe('Reste à payer : 2 000 FCFA (1 facture)')
    expect(fr.encounter.requiredCount(1)).toBe('1 champ obligatoire à compléter')
    expect(fr.encounter.requiredCount(3)).toBe('3 champs obligatoires à compléter')
    expect(fr.immunization.coverageLabel(1, 3)).toBe('1 dose sur 3 attendues')
    expect(fr.backup.atRiskWarn(1, 1)).toBe(
      'Depuis 1 jour, 1 modification n’est enregistrée que sur ce poste.',
    )
    expect(fr.lock.wrongPassword(1)).toBe('Mot de passe incorrect. 1 essai avant déconnexion.')
    expect(fr.lock.wrongPassword(4)).toBe('Mot de passe incorrect. 4 essais avant déconnexion.')
    expect(fr.home.gettingStarted.progress(1, 5)).toBe('1 étape sur 5')
    expect(fr.home.gettingStarted.progress(3, 5)).toBe('3 étapes sur 5')
    expect(fr.patient.exportFhirDone(1)).toBe('Dossier exporté (1 mesure). Fichier FHIR R4 téléchargé.')
    expect(fr.patient.exportFhirDocuments(1, 3)).toBe('Inclus : 1 compte-rendu et 3 documents.')
    expect(fr.patient.exportFhirDocuments(2, 1)).toBe('Inclus : 2 comptes-rendus et 1 document.')
    expect(fr.billing.balancesSummary(1, '3 500 FCFA')).toBe('1 patient · 3 500 FCFA')
    expect(fr.billing.balancesSummary(4, '9 000 FCFA')).toBe('4 patients · 9 000 FCFA')
    expect(fr.billing.balancesInvoiceCount(1)).toBe('1 facture ouverte')
    expect(fr.billing.balancesInvoiceCount(2)).toBe('2 factures ouvertes')
  })

  it('agree with one and with several on the till, the pharmacy and the administrator’s screens', () => {
    expect(fr.billing.cashQueuePatients(1)).toBe('1 patient')
    expect(fr.billing.closingMeta('19 déc.', 'A', 2)).toBe('Journée du 19 déc. · série A · 2 mouvements')
    expect(fr.pharmacy.alertsExpired(1)).toBe('1 article avec au moins un lot périmé en stock')
    expect(fr.sync.syncDone(1, 0, 0, 3, 1)).toBe(
      'Synchronisation : 1 envoyé, 3 reçus (1 ignoré — déjà à jour), 0 erreur, 0 à revoir.',
    )
    expect(fr.snis.consentExcluded(1)).toBe(
      '1 patient ayant refusé la finalité « Qualité & pilotage » est exclu de ce rapport.',
    )
    expect(fr.snis.consentExcluded(4)).toBe(
      '4 patients ayant refusé la finalité « Qualité & pilotage » sont exclus de ce rapport.',
    )
    expect(fr.patientImport.errorCount(1)).toBe('1 ligne illisible — elle ne sera PAS importée :')
    expect(fr.patientImport.donePossible(2)).toMatch(
      /^2 dossiers créés qui ressemblent à un autre\. Ouvrez-les/,
    )
    expect(fr.security.erasureDone(12, 1)).toBe('Dossier effacé (12 éléments, 1 pièce jointe).')
    expect(fr.settings.entitlementReviewRecorded(3, 1)).toBe(
      'Revue enregistrée : 3 comptes gardés, 1 accès retiré.',
    )
    expect(en.billing.cashQueuePatients(1)).toBe('1 patient')
    expect(en.snis.consentExcluded(1)).toMatch(/^1 patient who declined .* is excluded/)
    expect(en.patientImport.donePossible(1)).toMatch(
      /^1 record created that resembles another\. Open it:/,
    )
    expect(en.exportGate.factResearchConsent(2)).toBe('2 people excluded for lack of consent.')
    expect(en.platform.sites.count(1, 1)).toBe('1 of 1 facility')
  })

  it('agree with one and with several, in English', () => {
    expect(en.worklist.immunizationOverdue(1, '9 Nov')).toBe('1 overdue dose · oldest due on 9 Nov')
    expect(en.nav.followUpBadgeAria('Home', 72)).toBe('Home, 72 follow-ups due')
    expect(en.patient.listCount(1)).toBe('1 record')
    expect(en.encounter.requiredCount(3)).toBe('3 required fields to complete')
    expect(en.immunization.coverageLabel(1, 1)).toBe('1 of 1 expected dose')
    expect(en.backup.atRiskDanger(1, 9)).toBe('For 9 days, 1 change exists ONLY on this workstation.')
    expect(en.lock.wrongPassword(1)).toBe('Incorrect password. 1 attempt before sign-out.')
    expect(en.home.gettingStarted.progress(2, 5)).toBe('2 of 5 steps')
    expect(en.patient.exportFhirDone(1)).toBe(
      'Record exported (1 measurement). FHIR R4 file downloaded.',
    )
    expect(en.patient.exportFhirDocuments(1, 2)).toBe('Included: 1 report and 2 documents.')
  })
})
