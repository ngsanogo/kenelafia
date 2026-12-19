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
  })

  it('agree with one and with several, in English', () => {
    expect(en.worklist.immunizationOverdue(1, '9 Nov')).toBe('1 overdue dose · oldest due on 9 Nov')
    expect(en.nav.followUpBadgeAria('Home', 72)).toBe('Home, 72 follow-ups due')
    expect(en.patient.listCount(1)).toBe('1 record')
    expect(en.encounter.requiredCount(3)).toBe('3 required fields to complete')
    expect(en.immunization.coverageLabel(1, 1)).toBe('1 of 1 expected dose')
    expect(en.backup.atRiskDanger(1, 9)).toBe('For 9 days, 1 change exists ONLY on this workstation.')
  })
})
