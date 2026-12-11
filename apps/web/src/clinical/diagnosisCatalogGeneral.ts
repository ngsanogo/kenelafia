import type { ConceptDef, ValueSetDef } from './types'

/**
 * Primary-care diagnoses — the project's own list for GENERAL medicine and paediatrics, each under a
 * stable LOCAL code (`AnswerDef.code`), which is a diagnosis's identity everywhere: the stored
 * Observation, the curated `Condition`, cohorts, the FHIR/OMOP exports.
 *
 * ⚠️ MEDICAL STOP POINT. A DRAFT awaiting clinical validation: the SELECTION of diagnoses, their
 * French labels, their picker groups and who each is offered to are to be checked by a clinician
 * before any clinical or research use (`docs/clinical-content-to-validate.md`).
 *
 * No answer carries an ICD-10 code. An operator who holds the right to use ICD-10 attaches codes
 * through the coding pack (`coding-pack.json`, `codingPack.ts`); a code then travels at the FHIR/OMOP
 * boundary only once the content pack is clinician-approved (barrier `diagnosisDisclosure`).
 *
 * Companion to the OBSTETRIC set (`diagnosisContent.ts`): same mechanism, broader coverage for general
 * consultations. The concept is `searchable` (too large for radios) → the form renders a
 * search-as-you-type combobox over label + keywords, sectioned by the `groups` below. Every
 * diagnosis-aware pipeline stage keys off `ConceptDef.isDiagnosis`, so these flow to FHIR Condition,
 * OMOP `condition_occurrence` and research cohorts with no extra wiring.
 */

/** Source to recall in any clinical-validation audit. */
const CANDIDATE = 'Liste du projet (soins primaires), à valider'

/** Bumped whenever the catalog changes (drives the signed content-pack fingerprint). */
export const GENERAL_DIAGNOSIS_CONTENT_VERSION = '0.4.0-draft'

export const VS_DIAGNOSTIC_GENERAL = 'VS_DIAGNOSTIC_GENERAL'

/** Code of the general "coded diagnosis" concept — shared SSOT (general form + cohort/FHIR/OMOP). */
export const GENERAL_DIAGNOSIS_CONCEPT_CODE = 'diagnostic-general'

/** Offered to one sex only: who these diagnoses can concern (`answerEligibility.ts`). */
const FEMALE = { sex: 'female' } as const
const MALE = { sex: 'male' } as const

export const GENERAL_DIAGNOSIS_VALUE_SETS: ValueSetDef[] = [
  {
    id: VS_DIAGNOSTIC_GENERAL,
    frLabel: 'Diagnostics de soins primaires',
    // Picker sections, grouped by body system and by the way a primary-care consultation is
    // organised; navigation only, they decide nothing about care.
    groups: [
      { code: 'FIEVRES-INFECTIONS', frLabel: 'Fièvres et infections' },
      { code: 'VIH-IST', frLabel: 'VIH et infections sexuellement transmissibles' },
      { code: 'RESPIRATION', frLabel: 'Poumons et respiration' },
      { code: 'ORL-BOUCHE', frLabel: 'Oreilles, nez, gorge et dents' },
      { code: 'VENTRE-FOIE', frLabel: 'Ventre, foie et digestion' },
      { code: 'PEAU', frLabel: 'Peau' },
      { code: 'COEUR-TENSION', frLabel: 'Cœur, tension et vaisseaux' },
      { code: 'CERVEAU-NERFS', frLabel: 'Cerveau et nerfs' },
      { code: 'SANTE-MENTALE', frLabel: 'Santé mentale et addictions' },
      { code: 'YEUX', frLabel: 'Yeux' },
      { code: 'OS-MUSCLES', frLabel: 'Os, articulations et muscles' },
      { code: 'REINS-PROSTATE', frLabel: 'Reins, vessie et prostate' },
      { code: 'FEMME-GROSSESSE', frLabel: 'Santé de la femme et grossesse' },
      { code: 'SANG', frLabel: 'Sang et drépanocytose' },
      { code: 'NUTRITION-HORMONES', frLabel: 'Nutrition, diabète et thyroïde' },
      { code: 'CANCERS', frLabel: 'Cancers' },
      { code: 'SIGNES', frLabel: 'Signes et plaintes' },
      { code: 'ACCIDENTS', frLabel: 'Blessures, morsures, intoxications et allergies' },
      { code: 'PREVENTION-SUIVI', frLabel: 'Bilans, prévention et suivi' },
    ],
    answers: [
      // ── Fièvres et infections ──
      {
        code: 'FIEVRE-TYPHOIDE',
        frLabel: 'Fièvre typhoïde',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['typhoïde', 'salmonellose', 'fièvre entérique', 'typhoide'],
      },
      {
        code: 'TUBERCULOSE-PULMONAIRE',
        frLabel: 'Tuberculose pulmonaire',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['TB', 'BK', 'tuberculose', 'phtisie', 'TBC'],
      },
      {
        code: 'LEPRE',
        frLabel: 'Lèpre',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['maladie de Hansen', 'Hansen', 'hanséniase'],
      },
      {
        code: 'TETANOS',
        frLabel: 'Tétanos',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['tétanos', 'trismus', 'tetanos'],
      },
      {
        code: 'DENGUE',
        frLabel: 'Dengue',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['dengue classique', 'arbovirose', 'fièvre dengue'],
      },
      {
        code: 'ROUGEOLE',
        frLabel: 'Rougeole',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['measles', 'morbillivirus', 'éruption fébrile', 'rougeole simple'],
      },
      {
        code: 'CANDIDOSE',
        frLabel: 'Candidose',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['candida', 'mycose', 'muguet', 'moniliase'],
      },
      {
        code: 'PALUDISME-FALCIPARUM',
        frLabel: 'Paludisme à Plasmodium falciparum',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['palu falciparum', 'malaria falciparum', 'plasmodium falciparum', 'neuropaludisme'],
      },
      {
        code: 'PALUDISME',
        frLabel: 'Paludisme',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['palu', 'malaria', 'accès palustre', 'fièvre palustre'],
      },
      {
        code: 'SCHISTOSOMIASE',
        frLabel: 'Bilharziose (schistosomiase)',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['bilharziose', 'schistosome', 'hématurie bilharzienne', 'S. haematobium'],
      },
      {
        code: 'MENINGITE-BACTERIENNE',
        frLabel: 'Méningite bactérienne',
        group: 'FIEVRES-INFECTIONS',
        keywords: ['méningite', 'syndrome méningé', 'raideur de nuque'],
      },
      // ── VIH et infections sexuellement transmissibles ──
      {
        code: 'SYPHILIS',
        frLabel: 'Syphilis',
        group: 'VIH-IST',
        keywords: ['IST', 'tréponème', 'vérole', 'tréponématose'],
      },
      {
        code: 'GONOCOCCIE',
        frLabel: 'Gonococcie',
        group: 'VIH-IST',
        keywords: ['blennorragie', 'gonorrhée', 'chaude-pisse', 'IST', 'gonocoque'],
      },
      {
        code: 'VIH-MALADIE',
        frLabel: 'Infection à VIH symptomatique',
        group: 'VIH-IST',
        keywords: ['SIDA', 'HIV', 'stade SIDA', 'immunodéficience VIH'],
      },
      {
        code: 'VIH-ASYMPTOMATIQUE',
        frLabel: 'Infection à VIH asymptomatique',
        group: 'VIH-IST',
        keywords: ['VIH+', 'séropositif', 'porteur VIH', 'HIV asymptomatique'],
      },
      // ── Poumons et respiration ──
      {
        code: 'GRIPPE',
        frLabel: 'Grippe',
        group: 'RESPIRATION',
        keywords: ['grippe', 'syndrome grippal', 'influenza', 'état grippal'],
      },
      {
        code: 'PNEUMONIE',
        frLabel: 'Pneumonie',
        group: 'RESPIRATION',
        keywords: ['pneumonie', 'infection pulmonaire', 'pneumopathie'],
      },
      {
        code: 'BRONCHITE-AIGUE',
        frLabel: 'Bronchite aiguë',
        group: 'RESPIRATION',
        keywords: ['bronchite', 'toux grasse', 'infection bronchique'],
      },
      {
        code: 'BPCO',
        frLabel: 'Bronchopneumopathie chronique obstructive (BPCO)',
        group: 'RESPIRATION',
        keywords: ['BPCO', 'bronchite chronique', 'emphysème', 'obstruction bronchique'],
      },
      {
        code: 'ASTHME',
        frLabel: 'Asthme',
        group: 'RESPIRATION',
        keywords: ['asthme', "crise d'asthme", 'sifflement', 'bronchospasme'],
      },
      // ── Oreilles, nez, gorge et dents ──
      {
        code: 'OTITE-EXTERNE',
        frLabel: 'Otite externe',
        group: 'ORL-BOUCHE',
        keywords: ['otite externe', 'inflammation conduit auditif', 'otalgie externe'],
      },
      {
        code: 'BOUCHON-DE-CERUMEN',
        frLabel: 'Bouchon de cérumen',
        group: 'ORL-BOUCHE',
        keywords: ['cérumen', "bouchon d'oreille", 'cire', 'oreille bouchée'],
      },
      {
        code: 'OTITE-MOYENNE-AIGUE',
        frLabel: 'Otite moyenne aiguë',
        group: 'ORL-BOUCHE',
        keywords: ['OMA', 'otite', "mal d'oreille", 'otalgie'],
      },
      {
        code: 'VERTIGE-VESTIBULAIRE',
        frLabel: 'Vertige vestibulaire',
        group: 'ORL-BOUCHE',
        keywords: ['vertige', 'vertiges', "trouble de l'équilibre", 'tête qui tourne'],
      },
      {
        code: 'PERTE-AUDITIVE',
        frLabel: 'Baisse de l’audition',
        group: 'ORL-BOUCHE',
        keywords: ['surdité', "baisse d'audition", 'hypoacousie', 'mal entendre'],
      },
      {
        code: 'RHINOPHARYNGITE',
        frLabel: 'Rhume (rhinopharyngite)',
        group: 'ORL-BOUCHE',
        keywords: ['rhume', 'coryza', 'nez qui coule', 'rhinopharyngite'],
      },
      {
        code: 'SINUSITE-AIGUE',
        frLabel: 'Sinusite aiguë',
        group: 'ORL-BOUCHE',
        keywords: ['sinusite', 'sinus bouchés', 'infection des sinus'],
      },
      {
        code: 'PHARYNGITE-AIGUE',
        frLabel: 'Pharyngite aiguë',
        group: 'ORL-BOUCHE',
        keywords: ['mal de gorge', 'gorge irritée', 'pharyngite'],
      },
      {
        code: 'AMYGDALITE-AIGUE',
        frLabel: 'Angine (amygdalite aiguë)',
        group: 'ORL-BOUCHE',
        keywords: ['angine', 'amygdalite', 'angine blanche', 'tonsillite'],
      },
      {
        code: 'INFECTION-RESPIRATOIRE-HAUTE',
        frLabel: 'Infection respiratoire haute',
        group: 'ORL-BOUCHE',
        keywords: ['IRA haute', 'infection ORL', 'rhinopharyngite fébrile', 'IVRS'],
      },
      {
        code: 'CARIES-DENTAIRES',
        frLabel: 'Carie dentaire',
        group: 'ORL-BOUCHE',
        keywords: ['carie', 'caries dentaires', 'dent cariée', 'mal de dent'],
      },
      {
        code: 'EPISTAXIS',
        frLabel: 'Saignement de nez (épistaxis)',
        group: 'ORL-BOUCHE',
        keywords: ['saignement de nez', 'saignement nasal', 'nez qui saigne', 'hémorragie nasale'],
      },
      {
        code: 'CORPS-ETRANGER-OREILLE',
        frLabel: 'Corps étranger dans l’oreille',
        group: 'ORL-BOUCHE',
        keywords: ['corps etranger oreille', 'CE oreille', 'insecte oreille'],
      },
      // ── Ventre, foie et digestion ──
      {
        code: 'AMIBIASE',
        frLabel: 'Amibiase',
        group: 'VENTRE-FOIE',
        keywords: ['amibe', 'amoebose', 'dysenterie amibienne', 'entamoeba'],
      },
      {
        code: 'GASTRO-ENTERITE-INFECTIEUSE',
        frLabel: 'Gastro-entérite aiguë infectieuse',
        group: 'VENTRE-FOIE',
        keywords: ['GEA', 'diarrhée infectieuse', 'gastroentérite', 'diarrhée aiguë'],
      },
      {
        code: 'HEPATITE-B-CHRONIQUE',
        frLabel: 'Hépatite B chronique',
        group: 'VENTRE-FOIE',
        keywords: ['hépatite B', 'VHB', 'HBV', 'porteur chronique VHB'],
      },
      {
        code: 'HEPATITE-C-CHRONIQUE',
        frLabel: 'Hépatite C chronique',
        group: 'VENTRE-FOIE',
        keywords: ['hépatite C', 'VHC', 'HCV'],
      },
      {
        code: 'HELMINTHIASE-INTESTINALE',
        frLabel: 'Parasitose intestinale',
        group: 'VENTRE-FOIE',
        keywords: ['parasitose intestinale', 'vers intestinaux', 'helminthiase', 'ascaridiose'],
      },
      {
        code: 'RGO',
        frLabel: 'Reflux gastro-œsophagien',
        group: 'VENTRE-FOIE',
        keywords: ['RGO', 'reflux', 'remontées acides', 'pyrosis', "brûlures d'estomac"],
      },
      {
        code: 'ULCERE-GASTRODUODENAL',
        frLabel: 'Ulcère gastro-duodénal',
        group: 'VENTRE-FOIE',
        keywords: ['ulcère', 'ulcère gastrique', 'ulcère duodénal', 'UGD'],
      },
      {
        code: 'GASTRITE',
        frLabel: 'Gastrite',
        group: 'VENTRE-FOIE',
        keywords: ['gastrite', 'inflammation estomac', 'épigastralgie', 'gastralgie'],
      },
      {
        code: 'DYSPEPSIE-FONCTIONNELLE',
        frLabel: 'Dyspepsie fonctionnelle',
        group: 'VENTRE-FOIE',
        keywords: ['dyspepsie', 'indigestion', 'digestion difficile', 'lourdeur digestive'],
      },
      {
        code: 'APPENDICITE-AIGUE',
        frLabel: 'Appendicite aiguë',
        group: 'VENTRE-FOIE',
        keywords: ['appendicite', "crise d'appendicite", 'appendice', 'douleur fosse iliaque droite'],
      },
      {
        code: 'HERNIE-INGUINALE',
        frLabel: 'Hernie inguinale',
        group: 'VENTRE-FOIE',
        keywords: ['hernie', 'hernie inguinale', "hernie de l'aine"],
      },
      {
        code: 'SYNDROME-INTESTIN-IRRITABLE',
        frLabel: "Syndrome de l'intestin irritable",
        group: 'VENTRE-FOIE',
        keywords: ['SII', 'colopathie fonctionnelle', 'colon irritable', 'intestin irritable'],
      },
      {
        code: 'CONSTIPATION',
        frLabel: 'Constipation',
        group: 'VENTRE-FOIE',
        keywords: ['constipation', 'selles rares', 'transit ralenti'],
      },
      {
        code: 'FISSURE-ANALE',
        frLabel: 'Fissure anale',
        group: 'VENTRE-FOIE',
        keywords: ['fissure anale', "fissure de l'anus", 'douleur anale'],
      },
      {
        code: 'HEMORROIDES',
        frLabel: 'Hémorroïdes',
        group: 'VENTRE-FOIE',
        keywords: ['hémorroïdes', 'crise hémorroïdaire', 'saignement anal'],
      },
      {
        code: 'CIRRHOSE-HEPATIQUE',
        frLabel: 'Cirrhose du foie',
        group: 'VENTRE-FOIE',
        keywords: ['cirrhose', 'cirrhose du foie', 'foie cirrhotique', 'maladie chronique du foie'],
      },
      {
        code: 'LITHIASE-BILIAIRE',
        frLabel: 'Calculs de la vésicule biliaire',
        group: 'VENTRE-FOIE',
        keywords: [
          'lithiase biliaire',
          'calcul biliaire',
          'calculs vésiculaires',
          'pierre à la vésicule',
        ],
      },
      // ── Peau ──
      {
        code: 'DERMATOPHYTOSE',
        frLabel: 'Dermatophytose',
        group: 'PEAU',
        keywords: ['teigne', 'mycose cutanée', 'dartre', 'dermatophytie'],
      },
      {
        code: 'GALE',
        frLabel: 'Gale',
        group: 'PEAU',
        keywords: ['scabiose', 'sarcopte', 'gale sarcoptique'],
      },
      {
        code: 'IMPETIGO',
        frLabel: 'Impétigo',
        group: 'PEAU',
        keywords: ['impétigo', 'impétigo croûteux', 'infection cutanée croûteuse'],
      },
      {
        code: 'ABCES-CUTANE',
        frLabel: 'Abcès cutané ou furoncle',
        group: 'PEAU',
        keywords: ['abcès', 'furoncle', 'anthrax', 'clou', 'abcès de la peau'],
      },
      {
        code: 'DERMOHYPODERMITE',
        frLabel: 'Dermohypodermite (érysipèle, cellulite)',
        group: 'PEAU',
        keywords: [
          'cellulite',
          'dermohypodermite',
          'érysipèle',
          'phlegmon',
          'infection des tissus mous',
        ],
      },
      {
        code: 'PRURIT',
        frLabel: 'Prurit',
        group: 'PEAU',
        keywords: ['prurit', 'démangeaison', 'grattage', 'peau qui démange'],
      },
      {
        code: 'ECZEMA-DERMATITE',
        frLabel: 'Eczéma',
        group: 'PEAU',
        keywords: ['eczéma', 'dermatite', 'dermatose', 'plaque eczémateuse'],
      },
      {
        code: 'URTICAIRE',
        frLabel: 'Urticaire',
        group: 'PEAU',
        keywords: [
          'urticaire',
          'plaques urticariennes',
          'réaction allergique cutanée',
          'boutons qui grattent',
        ],
      },
      {
        code: 'ACNE',
        frLabel: 'Acné',
        group: 'PEAU',
        keywords: ['acné', 'boutons', 'acné juvénile', 'points noirs'],
      },
      {
        code: 'MILIAIRE-SUDORALE',
        frLabel: 'Bourbouille (miliaire sudorale)',
        group: 'PEAU',
        keywords: ['miliaire', 'bourbouille', 'sudamina', 'boutons de chaleur', 'éruption de chaleur'],
      },
      {
        code: 'ERUPTION-CUTANEE',
        frLabel: 'Éruption cutanée',
        group: 'PEAU',
        keywords: ['rash', 'boutons', 'éruption', 'rougeurs cutanées'],
      },
      // ── Cœur, tension et vaisseaux ──
      {
        code: 'CARDIOPATHIE-RHUMATISMALE-CHRONIQUE',
        frLabel: 'Cardiopathie rhumatismale chronique',
        group: 'COEUR-TENSION',
        keywords: ['valvulopathie rhumatismale', 'séquelle de RAA', 'cardite rhumatismale chronique'],
      },
      {
        code: 'HTA-ESSENTIELLE',
        frLabel: 'Hypertension artérielle essentielle',
        group: 'COEUR-TENSION',
        keywords: ['HTA', 'tension élevée', 'TA haute', 'hypertension'],
      },
      {
        code: 'CARDIOPATHIE-HYPERTENSIVE',
        frLabel: 'Cardiopathie hypertensive',
        group: 'COEUR-TENSION',
        keywords: ['coeur hypertensif', 'HTA cardiaque', "cardiopathie de l'hypertension"],
      },
      {
        code: 'CARDIOPATHIE-ISCHEMIQUE',
        frLabel: 'Cardiopathie ischémique',
        group: 'COEUR-TENSION',
        keywords: [
          'angine de poitrine',
          'coronaropathie',
          'ischémie myocardique',
          'maladie coronarienne',
        ],
      },
      {
        code: 'INSUFFISANCE-CARDIAQUE',
        frLabel: 'Insuffisance cardiaque',
        group: 'COEUR-TENSION',
        keywords: ['IC', 'défaillance cardiaque', 'insuffisance du coeur'],
      },
      {
        code: 'THROMBOPHLEBITE',
        frLabel: 'Phlébite (thrombose veineuse)',
        group: 'COEUR-TENSION',
        keywords: ['phlébite', 'TVP', 'thrombose veineuse', 'jambe gonflée'],
      },
      // ── Cerveau et nerfs ──
      {
        code: 'EPILEPSIE',
        frLabel: 'Épilepsie',
        group: 'CERVEAU-NERFS',
        keywords: ['crise convulsive', 'comitialité', 'mal comitial', 'convulsions'],
      },
      {
        code: 'MIGRAINE',
        frLabel: 'Migraine',
        group: 'CERVEAU-NERFS',
        keywords: ['mal de tête migraineux', 'céphalée migraineuse', 'migraineux'],
      },
      {
        code: 'CEPHALEE-DE-TENSION',
        frLabel: 'Céphalée de tension',
        group: 'CERVEAU-NERFS',
        keywords: ['mal de tête', 'céphalée', 'maux de tête', 'tension'],
      },
      {
        code: 'PARALYSIE-DE-BELL',
        frLabel: 'Paralysie faciale a frigore',
        group: 'CERVEAU-NERFS',
        keywords: ['paralysie faciale', 'paralysie faciale périphérique', 'PFP'],
      },
      {
        code: 'AVC',
        frLabel: 'Accident vasculaire cérébral (AVC)',
        group: 'CERVEAU-NERFS',
        keywords: ['AVC', 'attaque cérébrale', 'ictus', 'accident cérébral'],
      },
      // ── Santé mentale et addictions ──
      {
        code: 'TROUBLE-USAGE-ALCOOL',
        frLabel: 'Dépendance à l’alcool',
        group: 'SANTE-MENTALE',
        keywords: ['alcoolisme', "dépendance à l'alcool", 'éthylisme', 'alcoolo-dépendance'],
      },
      {
        code: 'TROUBLE-PSYCHOTIQUE',
        frLabel: 'Trouble psychotique',
        group: 'SANTE-MENTALE',
        keywords: ['psychose', 'bouffée délirante', 'trouble psychotique', 'délire'],
      },
      {
        code: 'TROUBLE-BIPOLAIRE',
        frLabel: 'Trouble bipolaire',
        group: 'SANTE-MENTALE',
        keywords: ['bipolarité', 'maniaco-dépressif', 'PMD', 'accès maniaque'],
      },
      {
        code: 'EPISODE-DEPRESSIF',
        frLabel: 'Dépression',
        group: 'SANTE-MENTALE',
        keywords: ['dépression', 'état dépressif', 'déprime', 'syndrome dépressif'],
      },
      {
        code: 'TROUBLE-ANXIEUX',
        frLabel: 'Trouble anxieux',
        group: 'SANTE-MENTALE',
        keywords: ['anxiété', 'angoisse', 'anxiété généralisée', 'TAG'],
      },
      {
        code: 'INSOMNIE',
        frLabel: 'Insomnie',
        group: 'SANTE-MENTALE',
        keywords: ['insomnie', 'troubles du sommeil', "difficultés d'endormissement", 'mauvais sommeil'],
      },
      // ── Yeux ──
      {
        code: 'CONJONCTIVITE',
        frLabel: 'Conjonctivite',
        group: 'YEUX',
        keywords: ['œil rouge', 'conjonctive', 'yeux rouges', 'œil qui coule'],
      },
      {
        code: 'PTERYGION',
        frLabel: 'Ptérygion',
        group: 'YEUX',
        keywords: ['ptérygion', "voile sur l'œil", 'excroissance conjonctivale'],
      },
      {
        code: 'KERATITE',
        frLabel: 'Kératite',
        group: 'YEUX',
        keywords: ['kératite', 'inflammation de la cornée', 'ulcère de cornée', 'cornée'],
      },
      {
        code: 'CATARACTE',
        frLabel: 'Cataracte',
        group: 'YEUX',
        keywords: ['cataracte', 'cristallin opaque', 'baisse de vision', 'voile blanc'],
      },
      {
        code: 'GLAUCOME',
        frLabel: 'Glaucome',
        group: 'YEUX',
        keywords: ['glaucome', 'tension oculaire', 'hypertonie oculaire', "pression de l'œil"],
      },
      {
        code: 'TROUBLE-REFRACTION',
        frLabel: 'Défaut de réfraction (besoin de lunettes)',
        group: 'YEUX',
        keywords: ['myopie', 'hypermétropie', 'astigmatisme', 'presbytie', 'besoin de lunettes'],
      },
      {
        code: 'CORPS-ETRANGER-OEIL',
        frLabel: 'Corps étranger dans l’œil',
        group: 'YEUX',
        keywords: ['corps etranger oeil', 'poussiere oeil', 'CE oculaire'],
      },
      // ── Os, articulations et muscles ──
      {
        code: 'RAA',
        frLabel: 'Rhumatisme articulaire aigu',
        group: 'OS-MUSCLES',
        keywords: ['RAA', 'fièvre rhumatismale', 'rhumatisme aigu'],
      },
      {
        code: 'POLYARTHRITE-RHUMATOIDE',
        frLabel: 'Polyarthrite rhumatoïde',
        group: 'OS-MUSCLES',
        keywords: ['PR', 'polyarthrite', 'rhumatisme inflammatoire'],
      },
      {
        code: 'GOUTTE',
        frLabel: 'Goutte',
        group: 'OS-MUSCLES',
        keywords: ['goutte', 'crise de goutte', 'hyperuricémie', 'arthrite goutteuse'],
      },
      {
        code: 'ARTHROSE',
        frLabel: 'Arthrose',
        group: 'OS-MUSCLES',
        keywords: ['arthrose', 'gonarthrose', 'coxarthrose', 'usure articulaire'],
      },
      {
        code: 'ARTHRALGIE',
        frLabel: 'Douleurs articulaires',
        group: 'OS-MUSCLES',
        keywords: ['douleur articulaire', 'mal aux articulations', 'arthralgies'],
      },
      {
        code: 'CERVICALGIE',
        frLabel: 'Cervicalgie',
        group: 'OS-MUSCLES',
        keywords: ['douleur cervicale', 'mal au cou', 'torticolis'],
      },
      {
        code: 'SCIATIQUE',
        frLabel: 'Sciatique',
        group: 'OS-MUSCLES',
        keywords: ['sciatique', 'lombosciatique', 'nerf sciatique', 'douleur jambe'],
      },
      {
        code: 'LOMBALGIE',
        frLabel: 'Lombalgie',
        group: 'OS-MUSCLES',
        keywords: ['mal de dos', 'douleur lombaire', 'lumbago', 'reins'],
      },
      {
        code: 'MYALGIE',
        frLabel: 'Douleurs musculaires',
        group: 'OS-MUSCLES',
        keywords: ['douleur musculaire', 'courbatures', 'mal aux muscles'],
      },
      // ── Reins, vessie et prostate ──
      {
        code: 'PYELONEPHRITE-AIGUE',
        frLabel: 'Pyélonéphrite aiguë',
        group: 'REINS-PROSTATE',
        keywords: ['pyélonéphrite', 'PNA', 'infection rein', 'néphrite aiguë'],
      },
      {
        code: 'INSUFFISANCE-RENALE-AIGUE',
        frLabel: 'Insuffisance rénale aiguë',
        group: 'REINS-PROSTATE',
        keywords: ['IRA', 'insuffisance rénale aiguë', 'anurie', 'oligurie'],
      },
      {
        code: 'INSUFFISANCE-RENALE-CHRONIQUE',
        frLabel: 'Insuffisance rénale chronique',
        group: 'REINS-PROSTATE',
        keywords: ['IRC', 'insuffisance rénale chronique', 'MRC', 'néphropathie'],
      },
      {
        code: 'LITHIASE-RENALE',
        frLabel: 'Calcul rénal',
        group: 'REINS-PROSTATE',
        keywords: ['lithiase urinaire', 'calcul rénal', 'colique néphrétique', 'pierre au rein'],
      },
      {
        code: 'CYSTITE',
        frLabel: 'Cystite',
        group: 'REINS-PROSTATE',
        keywords: ['cystite', 'infection vessie', 'brûlures urinaires'],
      },
      {
        code: 'INFECTION-URINAIRE',
        frLabel: 'Infection urinaire',
        group: 'REINS-PROSTATE',
        keywords: ['IU', 'infection urinaire', 'brûlures mictionnelles', 'dysurie'],
      },
      {
        code: 'HYPERTROPHIE-PROSTATE',
        frLabel: 'Hypertrophie bénigne de la prostate',
        group: 'REINS-PROSTATE',
        offeredTo: MALE,
        keywords: ['HBP', 'adénome prostate', 'hypertrophie prostatique', 'prostate'],
      },
      {
        code: 'PROSTATITE',
        frLabel: 'Prostatite',
        group: 'REINS-PROSTATE',
        offeredTo: MALE,
        keywords: ['prostatite', 'infection prostate', 'inflammation prostatique'],
      },
      {
        code: 'DYSURIE',
        frLabel: 'Brûlures urinaires (dysurie)',
        group: 'REINS-PROSTATE',
        keywords: [
          'brûlure mictionnelle',
          'douleur en urinant',
          'brûlure en urinant',
          'difficulté à uriner',
        ],
      },
      {
        code: 'HEMATURIE',
        frLabel: 'Hématurie',
        group: 'REINS-PROSTATE',
        keywords: ['sang dans les urines', 'urines rouges', 'urines sanglantes'],
      },
      // ── Santé de la femme et grossesse ──
      {
        code: 'SALPINGITE',
        frLabel: 'Infection génitale haute (salpingite)',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['MIP', 'salpingite', 'annexite', 'infection génitale haute'],
      },
      {
        code: 'VAGINITE',
        frLabel: 'Vaginite',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['vaginite', 'vulvovaginite', 'pertes vaginales', 'leucorrhées'],
      },
      {
        code: 'AMENORRHEE',
        frLabel: 'Aménorrhée',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['aménorrhée', 'absence de règles', 'retard de règles'],
      },
      {
        code: 'SAIGNEMENT-UTERIN-ANORMAL',
        frLabel: 'Saignement génital anormal',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['ménorragie', 'métrorragie', 'saignement utérin', 'hémorragie génitale'],
      },
      {
        code: 'DYSMENORRHEE',
        frLabel: 'Règles douloureuses (dysménorrhée)',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['dysménorrhée', 'règles douloureuses', 'douleurs menstruelles'],
      },
      {
        code: 'MENOPAUSE',
        frLabel: 'Troubles de la ménopause',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['ménopause', 'bouffées de chaleur', 'périménopause'],
      },
      {
        code: 'CONTRACEPTION-PLANNING-FAMILIAL',
        frLabel: 'Planification familiale (contraception)',
        group: 'FEMME-GROSSESSE',
        keywords: ['planning familial', 'contraception', 'pilule', 'PF', 'espacement naissances'],
      },
      {
        code: 'SURVEILLANCE-GROSSESSE-NORMALE',
        frLabel: 'Suivi de grossesse (consultation prénatale)',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['CPN', 'consultation prenatale', 'suivi grossesse', 'prenatal'],
      },
      {
        code: 'SUIVI-POST-PARTUM',
        frLabel: 'Suivi post-natal',
        group: 'FEMME-GROSSESSE',
        offeredTo: FEMALE,
        keywords: ['suite de couches', 'post-natal', 'consultation postnatale', 'CPON'],
      },
      // ── Sang et drépanocytose ──
      {
        code: 'ANEMIE-FERRIPRIVE',
        frLabel: 'Anémie ferriprive',
        group: 'SANG',
        keywords: ['anémie ferriprive', 'carence en fer', 'anémie martiale', 'manque de fer'],
      },
      {
        code: 'DREPANOCYTOSE-AVEC-CRISE',
        frLabel: 'Crise drépanocytaire',
        group: 'SANG',
        keywords: ['drépanocytose', 'crise vaso-occlusive', 'CVO', 'SS en crise', 'falciforme'],
      },
      {
        code: 'DREPANOCYTOSE-SANS-CRISE',
        frLabel: 'Drépanocytose, suivi hors crise',
        group: 'SANG',
        keywords: ['drépanocytose', 'SS', 'hémoglobinose S', 'falciforme', 'hors crise'],
      },
      {
        code: 'TRAIT-DREPANOCYTAIRE',
        frLabel: 'Trait drépanocytaire',
        group: 'SANG',
        keywords: ['trait drépanocytaire', 'porteur AS', 'hétérozygote AS', 'HbAS'],
      },
      {
        code: 'ANEMIE',
        frLabel: 'Anémie',
        group: 'SANG',
        keywords: ['anémie', 'pâleur', "taux bas d'hémoglobine"],
      },
      // ── Nutrition, diabète et thyroïde ──
      {
        code: 'HYPOTHYROIDIE',
        frLabel: 'Hypothyroïdie',
        group: 'NUTRITION-HORMONES',
        keywords: ['hypothyroïdie', 'thyroïde basse', 'TSH élevée', 'myxœdème'],
      },
      {
        code: 'GOITRE-NON-TOXIQUE',
        frLabel: 'Goitre simple',
        group: 'NUTRITION-HORMONES',
        keywords: ['goitre', 'goitre simple', 'hypertrophie thyroïdienne', 'carence en iode'],
      },
      {
        code: 'HYPERTHYROIDIE',
        frLabel: 'Hyperthyroïdie',
        group: 'NUTRITION-HORMONES',
        keywords: ['hyperthyroïdie', 'thyréotoxicose', 'thyroïde trop active', 'Basedow'],
      },
      {
        code: 'DIABETE-TYPE-1',
        frLabel: 'Diabète de type 1',
        group: 'NUTRITION-HORMONES',
        keywords: ['diabète type 1', 'DT1', 'diabète insulino-dépendant', 'diabète juvénile'],
      },
      {
        code: 'DIABETE-TYPE-2',
        frLabel: 'Diabète de type 2',
        group: 'NUTRITION-HORMONES',
        keywords: ['diabète type 2', 'DT2', 'diabète non insulino-dépendant', 'sucre élevé'],
      },
      {
        code: 'KWASHIORKOR',
        frLabel: 'Kwashiorkor',
        group: 'NUTRITION-HORMONES',
        keywords: [
          'kwashiorkor',
          'malnutrition œdémateuse',
          'carence protéique',
          'œdèmes de dénutrition',
        ],
      },
      {
        code: 'MARASME',
        frLabel: 'Marasme',
        group: 'NUTRITION-HORMONES',
        keywords: ['marasme', 'malnutrition sèche', 'émaciation', 'amaigrissement extrême'],
      },
      {
        code: 'MALNUTRITION-SEVERE',
        frLabel: 'Malnutrition sévère',
        group: 'NUTRITION-HORMONES',
        keywords: ['malnutrition sévère', 'MAS', 'dénutrition grave', 'MPE grave'],
      },
      {
        code: 'CARENCE-VITAMINE-A',
        frLabel: 'Carence en vitamine A',
        group: 'NUTRITION-HORMONES',
        keywords: ['carence en vitamine A', 'avitaminose A', 'xérophtalmie', 'héméralopie'],
      },
      {
        code: 'OBESITE',
        frLabel: 'Obésité',
        group: 'NUTRITION-HORMONES',
        keywords: ['obésité', 'surpoids', 'IMC élevé', 'excès pondéral'],
      },
      {
        code: 'DYSLIPIDEMIE',
        frLabel: 'Dyslipidémie',
        group: 'NUTRITION-HORMONES',
        keywords: [
          'dyslipidémie',
          'hyperlipidémie',
          'cholestérol élevé',
          'hypercholestérolémie',
          'lipides',
        ],
      },
      {
        code: 'DESHYDRATATION',
        frLabel: 'Déshydratation',
        group: 'NUTRITION-HORMONES',
        keywords: ['déshydratation', 'hypovolémie', 'perte hydrique', "manque d'eau"],
      },
      // ── Cancers ──
      {
        code: 'CANCER-FOIE',
        frLabel: 'Cancer du foie',
        group: 'CANCERS',
        keywords: ['cancer du foie', 'carcinome hépatique', 'CHC', 'hépatocarcinome'],
      },
      {
        code: 'CANCER-SEIN',
        frLabel: 'Cancer du sein',
        group: 'CANCERS',
        keywords: ['cancer du sein', 'carcinome mammaire', 'tumeur mammaire', 'sein'],
      },
      {
        code: 'CANCER-COL-UTERUS',
        frLabel: 'Cancer du col de l’utérus',
        group: 'CANCERS',
        offeredTo: FEMALE,
        keywords: ['cancer du col', 'col utérin', 'carcinome col', "col de l'utérus"],
      },
      {
        code: 'CANCER-PROSTATE',
        frLabel: 'Cancer de la prostate',
        group: 'CANCERS',
        offeredTo: MALE,
        keywords: ['cancer de la prostate', 'adénocarcinome prostatique', 'prostate', 'K prostate'],
      },
      // ── Signes et plaintes ──
      {
        code: 'PALPITATIONS',
        frLabel: 'Palpitations',
        group: 'SIGNES',
        keywords: ['battements cardiaques', 'cœur qui bat vite', 'palpitation', 'tachycardie ressentie'],
      },
      {
        code: 'TOUX',
        frLabel: 'Toux',
        group: 'SIGNES',
        keywords: ['toux sèche', 'toux grasse', 'toussotement', 'toux chronique'],
      },
      {
        code: 'DYSPNEE',
        frLabel: 'Essoufflement (dyspnée)',
        group: 'SIGNES',
        keywords: ['essoufflement', 'difficulté respiratoire', 'gêne respiratoire', "manque d'air"],
      },
      {
        code: 'DOULEUR-THORACIQUE',
        frLabel: 'Douleur thoracique',
        group: 'SIGNES',
        keywords: ['douleur poitrine', 'douleur thorax', 'oppression thoracique', 'douleur pectorale'],
      },
      {
        code: 'DOULEUR-ABDOMINALE',
        frLabel: 'Douleur abdominale',
        group: 'SIGNES',
        keywords: ['mal de ventre', 'douleur abdo', 'douleur pelvienne', 'gastralgie'],
      },
      {
        code: 'NAUSEES-VOMISSEMENTS',
        frLabel: 'Vomissements',
        group: 'SIGNES',
        keywords: ['vomissements', 'nausée', 'envie de vomir', 'vomir'],
      },
      {
        code: 'SPLENOMEGALIE',
        frLabel: 'Splénomégalie',
        group: 'SIGNES',
        keywords: ['grosse rate', 'rate augmentée', 'hypertrophie splénique', 'grosse rate palpable'],
      },
      {
        code: 'ICTERE',
        frLabel: 'Ictère (jaunisse)',
        group: 'SIGNES',
        keywords: ['jaunisse', 'coloration jaune', 'yeux jaunes'],
      },
      {
        code: 'DIARRHEE',
        frLabel: 'Diarrhée',
        group: 'SIGNES',
        keywords: ['selles liquides', 'gastro', 'selles molles'],
      },
      {
        code: 'VERTIGE',
        frLabel: 'Étourdissements',
        group: 'SIGNES',
        keywords: ['étourdissement', 'tête qui tourne', 'sensation vertigineuse', 'vertiges'],
      },
      {
        code: 'FIEVRE',
        frLabel: 'Fièvre',
        group: 'SIGNES',
        keywords: ['température', 'hyperthermie', 'état fébrile'],
      },
      {
        code: 'CEPHALEE',
        frLabel: 'Maux de tête',
        group: 'SIGNES',
        keywords: ['mal de tête', 'céphalées', 'migraine', 'mal de crâne'],
      },
      {
        code: 'ASTHENIE',
        frLabel: 'Fatigue (asthénie)',
        group: 'SIGNES',
        keywords: ['fatigue', 'épuisement', 'faiblesse générale', 'malaise'],
      },
      {
        code: 'CONVULSIONS',
        frLabel: 'Convulsions',
        group: 'SIGNES',
        keywords: ['crise convulsive', 'convulsion', 'spasmes', 'crise'],
      },
      {
        code: 'ADENOPATHIE',
        frLabel: 'Adénopathie',
        group: 'SIGNES',
        keywords: ['ganglions', 'ganglion', 'adénomégalie', 'gonflement ganglionnaire'],
      },
      {
        code: 'OEDEME',
        frLabel: 'Œdèmes',
        group: 'SIGNES',
        keywords: ['gonflement', 'enflure', 'œdème des membres', 'jambes gonflées'],
      },
      {
        code: 'ANOREXIE',
        frLabel: 'Perte d’appétit',
        group: 'SIGNES',
        keywords: ["perte d'appétit", "manque d'appétit", 'inappétence', 'ne mange plus'],
      },
      {
        code: 'PERTE-DE-POIDS',
        frLabel: 'Amaigrissement',
        group: 'SIGNES',
        keywords: ['amaigrissement', 'perte pondérale', 'maigreur', 'amaigri'],
      },
      // ── Blessures, morsures, intoxications et allergies ──
      {
        code: 'CONTUSION',
        frLabel: 'Contusion ou écorchure',
        group: 'ACCIDENTS',
        keywords: ['contusion', 'ecchymose', 'eraflure', 'egratignure', 'bleu'],
      },
      {
        code: 'PLAIE',
        frLabel: 'Plaie',
        group: 'ACCIDENTS',
        keywords: ['plaie', 'coupure', 'blessure', 'laceration'],
      },
      {
        code: 'FRACTURE',
        frLabel: 'Fracture',
        group: 'ACCIDENTS',
        keywords: ['fracture', 'os casse', 'cassure'],
      },
      {
        code: 'ENTORSE-LUXATION',
        frLabel: 'Entorse ou luxation',
        group: 'ACCIDENTS',
        keywords: ['entorse', 'foulure', 'luxation', 'torsion'],
      },
      {
        code: 'TRAUMATISME',
        frLabel: 'Traumatisme',
        group: 'ACCIDENTS',
        keywords: ['traumatisme', 'blessure', 'accident', 'trauma'],
      },
      {
        code: 'BRULURE',
        frLabel: 'Brûlure',
        group: 'ACCIDENTS',
        keywords: ['brulure', 'brule', 'brulé'],
      },
      {
        code: 'ENVENIMATION-SERPENT',
        frLabel: 'Morsure de serpent',
        group: 'ACCIDENTS',
        keywords: ['envenimation', 'morsure serpent', 'venin serpent', 'vipère'],
      },
      {
        code: 'ENVENIMATION-SCORPION',
        frLabel: 'Piqûre de scorpion',
        group: 'ACCIDENTS',
        keywords: ['envenimation scorpion', 'piqûre scorpion', 'venin scorpion'],
      },
      {
        code: 'INTOXICATION',
        frLabel: 'Intoxication',
        group: 'ACCIDENTS',
        keywords: ['intoxication', 'empoisonnement', 'toxique'],
      },
      {
        code: 'REACTION-ALLERGIQUE',
        frLabel: 'Réaction allergique',
        group: 'ACCIDENTS',
        keywords: ['allergie', 'reaction allergique', 'urticaire allergique'],
      },
      // ── Bilans, prévention et suivi ──
      {
        code: 'EXAMEN-MEDICAL-GENERAL',
        frLabel: 'Bilan de santé',
        group: 'PREVENTION-SUIVI',
        keywords: ['bilan de sante', 'check-up', 'visite medicale', 'certificat medical'],
      },
      {
        code: 'EXAMEN-SANTE-ENFANT',
        frLabel: 'Visite de suivi de l’enfant',
        group: 'PREVENTION-SUIVI',
        keywords: ['visite nourrisson', 'bilan enfant', 'consultation nourrisson', 'PMI'],
      },
      {
        code: 'DEPISTAGE-VIH',
        frLabel: 'Dépistage du VIH et conseil',
        group: 'PREVENTION-SUIVI',
        keywords: ['test VIH', 'depistage sida', 'CDV', 'serologie VIH'],
      },
      {
        code: 'VACCINATION',
        frLabel: 'Vaccination',
        group: 'PREVENTION-SUIVI',
        keywords: ['vaccin', 'immunisation', 'PEV', 'vaccination'],
      },
      {
        code: 'RENOUVELLEMENT-ORDONNANCE',
        frLabel: 'Renouvellement d’ordonnance',
        group: 'PREVENTION-SUIVI',
        keywords: ['renouvellement ordonnance', 'ordonnance', 'prescription repetee'],
      },
      // ── Explicit escape hatch, outside every group ──
      // Making the coded diagnosis REQUIRED without an honest way out would push a clinician facing a
      // diagnosis the list lacks to pick a WRONG one — silently poisoning every cohort downstream. A
      // wrong code is worse than no code, because nothing marks it as wrong. This answer keeps the gap
      // inside the list and MEASURABLE (its count) rather than invisible; the free-text diagnosis
      // field says what it was.
      {
        code: 'HORS-LISTE',
        frLabel: 'Diagnostic absent de la liste',
        keywords: ['hors liste', 'absent de la liste', 'inconnu', 'indéterminé', 'autre', 'non précisé'],
      },
    ],
  },
]

export const GENERAL_DIAGNOSIS_CONCEPTS: ConceptDef[] = [
  {
    code: GENERAL_DIAGNOSIS_CONCEPT_CODE,
    frLabel: 'Diagnostic codé',
    frLabelShort: 'Diag. codé',
    valueType: 'code',
    answerSet: VS_DIAGNOSTIC_GENERAL,
    section: 'Conclusion',
    isDiagnosis: true,
    searchable: true,
    source: CANDIDATE,
  },
]
