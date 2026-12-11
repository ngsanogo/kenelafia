/**
 * Pure expression constants with no imports — breaks a registry ↔ forms ↔ derivation module cycle.
 */

/** Single BMI expression id for all forms; stored provenance uses this string as rule identity. */
export const BMI_EXPRESSION = "$fn.imc($reponse['poids'], $reponse['taille'])"
