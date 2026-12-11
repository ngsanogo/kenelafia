/**
 * LOINC long common name of every LOINC code this repository carries.
 *
 * The LOINC licence lets a product carry LOINC codes on the condition that each code is
 * accompanied by a LOINC name, left as published. This table is that name: a catalogue that
 * annotates a concept with a LOINC code refers to it here, an export that emits the code emits
 * this name beside it, and a test refuses a LOINC code that has no entry. The names are LOINC's,
 * in English, unchanged; the catalogues' French labels are this project's own and are not
 * translations of them.
 *
 * This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief
 * Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is
 * available at no cost under the license at http://loinc.org/license. LOINC® is a registered
 * United States trademark of Regenstrief Institute, Inc.
 *
 * ⛔ §7 — which local concept a code is attached to is an unverified candidate mapping.
 */
export const LOINC_NAMES: Readonly<Record<string, string>> = {
  '718-7': 'Hemoglobin [Mass/volume] in Blood',
  '883-9': 'ABO group [Type] in Blood',
  '1558-6': 'Fasting glucose [Mass/volume] in Serum or Plasma',
  '5195-3': 'Hepatitis B virus surface Ag [Presence] in Serum',
  '5792-7': 'Glucose [Mass/volume] in Urine by Test strip',
  '5804-0': 'Protein [Mass/volume] in Urine by Test strip',
  '8302-2': 'Body height',
  '8310-5': 'Body temperature',
  '8462-4': 'Diastolic blood pressure',
  '8480-6': 'Systolic blood pressure',
  '8665-2': 'Last menstrual period start date',
  '8867-4': 'Heart rate',
  '9279-1': 'Respiratory rate',
  '9843-4': 'Head Occipital-frontal circumference',
  '10331-7': 'Rh [Type] in Blood',
  '11488-4': 'Consult Note',
  '11881-0': 'Uterus Fundal height Tape measure',
  '11948-7': 'Fetal Heart rate US',
  '20507-0': 'Reagin Ab [Presence] in Serum by RPR',
  '28631-0': 'Visual acuity study',
  '29463-7': 'Body weight',
  '39156-5': 'Body mass index (BMI) [Ratio]',
  '59408-5': 'Oxygen saturation in Arterial blood by Pulse oximetry',
  '79881-9': 'Visual acuity best corrected Left eye by Snellen eye chart',
  '79882-7': 'Visual acuity uncorrected Right eye by Snellen eye chart',
}

/** The LOINC name of a code this repository carries; `undefined` for any other code. */
export function loincDisplayName(code: string): string | undefined {
  return Object.hasOwn(LOINC_NAMES, code) ? LOINC_NAMES[code] : undefined
}
