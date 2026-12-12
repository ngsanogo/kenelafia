# Contenu clinique CPN — fiche de validation clinicien

> **But.** Cette fiche réunit toutes les **valeurs cliniques** que Kéné Lafia doit connaître mais que
> l'équipe technique ne peut pas décider seule : seuils d'alerte, bornes de plausibilité, listes de
> facteurs de risque, libellés, calendrier. Le **mécanisme** existe déjà dans l'application ; il ne
> manque que votre **validation** de ces valeurs.
>
> **À l'attention d'un(e) clinicien(ne) / sage-femme / superviseur(e) exerçant la CPN en Afrique de
> l'Ouest francophone.** Toute valeur ci-dessous est une **proposition de départ** écrite pour ce
> logiciel à partir des recommandations de l'OMS (CPN, PCIME), prises comme des faits, et de la
> pratique obstétricale courante, sans relecture par un clinicien : aucune n'a de valeur médicale en
> l'état.
> **Rien ne part en production sans votre signature.** Cochez, corrigez, ou annotez chaque ligne.
>
> **Règle d'or (à ne jamais confondre)** :
> - **Borne de plausibilité** = garde-fou de *saisie* (« ce chiffre est-il humainement possible ? »).
>   Sert à éviter les fautes de frappe. Ex. une FCF de 500 bpm est *impossible à saisir*.
> - **Seuil clinique d'alerte** = signal *de soin* (« faut-il agir ? »). Ex. une FCF < 110 bpm est
>   *plausible mais anormale*.
>   Les deux ne doivent **jamais** avoir la même valeur ni le même effet.

Statut du pack de contenu : **`0.4.0-draft`** — brouillon **signé cryptographiquement**, mais **non
approuvé cliniquement**. Attention au faux ami : « signé » ne veut **pas** dire « validé ». La
signature prouve seulement que le contenu n'a pas été altéré depuis sa production ; ce qui manque,
c'est **votre validation à vous**.

### Comment vos corrections arrivent dans le produit — la signature

Le pack de contenu est **signé cryptographiquement** (ECDSA P-256 / SHA-256). Le fichier
`apps/web/src/clinical/content-pack.signed.json` porte un manifeste signé — version du contenu,
empreinte du contenu, statut d'approbation — et l'application le **vérifie à chaque démarrage**
(`apps/web/src/clinical/contentTrust.ts`) contre une clé publique embarquée.

Ce que ça change **pour vous**, concrètement :

- Le statut d'approbation vit **à l'intérieur** de la charge signée. Personne ne peut faire passer le
  contenu de « brouillon » à « validé par un clinicien » en retouchant le code : il faut **re-signer**,
  donc détenir la clé privée. Votre validation n'est pas une case à cocher, c'est une preuve.
- **Toute correction que vous portez sur cette fiche exige de re-signer le pack** (`pnpm content:sign`)
  une fois reportée dans le code. **Sans cette étape, vos annotations n'atterrissent pas dans le
  produit** : l'application continue de tourner sur le contenu précédemment signé.
- Si le contenu est modifié **sans** re-signature, l'empreinte ne correspond plus : l'application
  **retombe sur le statut sûr `draft`** et affiche un avertissement renforcé. Elle ne se tait jamais.

⚠️ **Avant de signer la section « Validation » en bas de page, vérifiez que la version ci-dessus est
bien celle que vous avez sous les yeux.** Une signature apposée sur une version qui n'est pas celle
réellement exécutée par l'application ne vaudrait rien.

---

## 1. Convention de terme & calendrier des visites

| Paramètre | Proposition par défaut | Alternative | Décision |
|---|---|---|---|
| Durée de grossesse (Naegele) | **280 j = 40 SA** (convention OMS) | 287 j = 41 SA (usage français) | ☐ 40 SA ☐ 41 SA |
| Affichage de l'âge gestationnel | **« X SA + J j »** (depuis la DDR) | « âge gestationnel » | ☐ valider |
| Seuil de viabilité (comptage de la parité) | **22 SA** | 28 SA | ☐ ____ SA |
| Calendrier de CPN | **4 CPN (FANC recentrée)** : CPN1 < 16 SA · CPN2 24–28 SA · CPN3 30–32 SA · CPN4 36–40 SA | 8 contacts OMS 2016 | ☐ 4 CPN ☐ 8 contacts |

> Impact : la convention de terme décale la **DPA** et l'**âge gestationnel** d'une semaine — donc les
> fenêtres de visite, les seuils dépendant du terme (HU, audibilité BCF) et le raisonnement « post-terme ».

---

## 2. Seuils d'alerte cliniques — **à autoriser**

> Ces seuils déclenchent une alerte (information / avertissement / critique) pendant la consultation.
> Le tableau ci-dessous décrit ce que fait le logiciel ; la liste complète,
> mot pour mot, est dans `docs/clinical-thresholds-to-validate.md` §2. Ces seuils
> s'appliquent aussi à une patiente enceinte de moins de 18 ans.
> Certains doivent être **conditionnels à l'âge gestationnel** (ex. les bruits du cœur ne s'auscultent
> pas avant ~12 SA ; les mouvements fœtaux ne se perçoivent pas avant ~20 SA) — sinon l'application
> génère de **faux signaux**. Indiquez le niveau et, si besoin, la fenêtre de SA.

| Concept | Seuil proposé | Niveau | Conditionnel à | Source | Décision |
|---|---|---|---|---|---|
| Tension artérielle | ≥ **140/90** mmHg ; ≥ **160/110** mmHg | avertissement (HTA gravidique) ; critique (HTA sévère) | — | OMS | ☐ ____ / ____ |
| Pré-éclampsie (composite) | TA ≥ 140/90 **ET** protéinurie ≥ **2+** | critique | — | à définir | ☐ valider la règle (2+ ou 1+ ?) |
| Protéinurie | ≥ **1+** | avertissement | — | — | ☐ ____ |
| Hémoglobine | < **11** g/dL (anémie) ; < **7** (sévère) | avert. / critique | — | OMS | ☐ ____ / ____ |
| FCF (rythme chiffré) | < **110** bpm ; > **160** bpm | critique (bradycardie) ; avertissement (tachycardie) | aucune condition de terme (une FCF chiffrée n'est saisie qu'une fois audible) | ≠ borne plausibilité | ☐ ____ / ____ |
| Bruits du cœur fœtal | **absents** | critique (danger) | AG ≥ **12 SA** | — | ☐ dès ____ SA |
| Mouvements actifs fœtaux | **non perçus** | avertissement | AG ≥ **20 SA** | standard CPN | ☐ dès ____ SA |
| Hauteur utérine | écart > **3 cm** entre HU (cm) et AG (SA) | avertissement | AG **20–36 SA** | règle empirique (McDonald) | ☐ fenêtre ____–____ SA ; tolérance ± ____ cm |
| Œdèmes | **généralisés** (visage et mains) ; les œdèmes des membres inférieurs seuls n'alertent pas | avertissement | — | standard CPN | ☐ valider |
| Prise de poids | aucune règle dans le logiciel | — | — | à définir | ☐ définir la règle |
| Température | ≥ **38 °C** ; ≥ **39 °C** | avertissement (fièvre) ; critique (fièvre élevée) | — | à définir | ☐ ____ / ____ °C |
| Pâleur conjonctivale | **sévère** | avertissement (contrôler l'hémoglobine) | — | PCIME/OMS | ☐ valider |
| Sérologies | VIH positif ; RPR/VDRL positif ; TPHA positif ; AgHBs positif | critique (VIH) ; avertissement (les trois autres) | — | OMS | ☐ valider |
| Rhésus | négatif | avertissement | — | obstétrique | ☐ valider |
| Terme dépassé | AG ≥ **41 SA** | avertissement | — | OMS | ☐ ____ SA |

---

## 3. Bornes de plausibilité de saisie — **à confirmer** (garde-fous, PAS des alertes)

> Signalent une valeur *improbable* (faute de frappe) ; n'ont **aucune** valeur de soin. Hors borne,
> le logiciel **avertit** et laisse enregistrer ; seule la FCF demande une **confirmation**, et seule
> une température hors 25–45 °C est **refusée**. Liste complète :
> `docs/clinical-thresholds-to-validate.md` §1.

| Mesure | Borne basse | Borne haute | Décision |
|---|---|---|---|
| Poids maternel | 30 kg | 200 kg | ☐ ____ – ____ |
| Taille | 120 cm | 210 cm | ☐ ____ – ____ |
| TA systolique | 60 | 260 mmHg | ☐ ____ – ____ |
| TA diastolique | 30 | 160 mmHg | ☐ ____ – ____ |
| FCF | 50 | 240 bpm | ☐ ____ – ____ |
| Température | 34 °C | 43 °C | ☐ ____ – ____ |
| Hauteur utérine | 5 cm | 50 cm | ☐ ____ – ____ |
| DDR | — | **jamais dans le futur** ; AG ≤ ~45 SA | ☐ valider |

---

## 4. Taxonomie codée des facteurs de risque / antécédents — **à valider**

> Le formulaire CPN porte une **liste codée à cocher** (`facteurs-risque`, jeu de valeurs
> `VS_FACTEURS_RISQUE`), interrogeable et exploitable pour la stratification du risque, à côté d'un
> champ libre pour le reste (`antecedents-notables`). La liste ne redemande pas ce que le formulaire
> demande ailleurs : la césarienne antérieure a sa propre question ; les mort-nés, les avortements et
> les naissances prématurées se comptent dans la GPA ; la grande multiparité et l'âge maternel se
> déduisent (§5). Les cases cochées ne changent pas, à elles seules, le niveau de risque.
> Complétez / corrigez la liste.

- **Maladies de la femme** : cardiopathie · diabète · drépanocytose (SS/SC) · épilepsie · HTA
  chronique · insuffisance rénale chronique · tuberculose · VIH connu. Absents de la liste : asthme ·
  anémie chronique · … ☐ compléter
- **Grossesses antérieures** : chirurgie de l'utérus hors césarienne (myomectomie, rupture réparée)
  · enfant de 4 kg ou plus à la naissance · fistule obstétricale · hémorragie lors d'un
  accouchement · pré-éclampsie ou éclampsie. ☐ compléter
- **Famille** : diabète · drépanocytose · pré-éclampsie chez la mère ou une sœur. ☐ compléter

---

## 5. Facteurs de risque / signes de danger dérivés — **cutoffs à signer**

| Facteur | Règle proposée | Niveau | Source | Décision |
|---|---|---|---|---|
| Âge maternel | < **18** ans **ou** ≥ **35** ans (à la date de la consultation) | information (facteur de risque, sans alerte) | usage obstétrical | ☐ < ____ / ≥ ____ |
| Grande multiparité | gestité ≥ **5** | information (facteur de risque, sans alerte) | usage | ☐ ≥ ____ |
| IMC | < **18,5** (maigreur) ; ≥ **30** (obésité) | information | OMS | ☐ ____ / ____ |
| Glycosurie | ≥ **1+** (dépistage diabète gestationnel) | avertissement | standard bandelette | ☐ valider |
| Drépanocytose | phénotype **SS / SC** | avertissement | obstétrique | ☐ valider |

> ⚠️ Les cutoffs d'âge s'appliquent parfois à des **dates de naissance estimées** — à garder à l'esprit.

---

## 6. Listes de réponses & codages — **à valider**

- **Type de consultation prénatale** (`VS_TYPE_CPN`) : premier contact pour cette grossesse ·
  contact de suivi prévu au calendrier · consultation hors calendrier (plainte, signe inquiétant).
  ☐ valider
- **Mode d'accouchement** (`VS_MODE_ACCOUCHEMENT`) : voie basse sans instrument · voie basse avec
  ventouse ou forceps · césarienne. L'instrument s'enregistre comme un acte. ☐ valider
- **Issue de grossesse** (`VS_ISSUE_GROSSESSE`), dans l'ordre où la grossesse a pris fin :
  grossesse extra-utérine · fausse couche ou avortement avant le seuil de viabilité · mort-né décédé
  avant le travail (macéré) · mort-né décédé pendant le travail (frais) · né vivant, décédé dans ses
  7 premiers jours · né vivant · issue non connue. Le décès de la mère n'y figure pas : il
  s'enregistre sur son dossier. Faut-il distinguer la fausse couche de l'avortement provoqué ?
  ☐ libellés : _______________
- **Présentation fœtale** : aucun code d'interopérabilité n'y est associé. ☐ valider la liste
- **Sérologies** (VIH, TPHA, AgHBs, RPR/VDRL) : panels et rythme selon le **protocole national** du pays
  cible. ☐ liste : _______________
- **VAT** : nombre de doses (1 → 5 : la série antitétanique complète d'une femme en âge de
  procréer). ☐ ____ doses
- **TPI-SP** : nombre de doses (≥ 3 dès le 2e trimestre en zone d'endémie). ☐ ____ doses

> **Codes d'interopérabilité** : les codes LOINC portés par certains concepts sont des **annotations
> candidates, non vérifiées**. Chaque code doit être vérifié **un à un** avant tout export FHIR.

---

## 7. Documents imprimables — **disposition à conformer**

- **Carnet de suivi prénatal (CPN)** : le modèle actuel (identité + grossesse + tableau de suivi) est
  **indicatif**. Indiquez les champs/colonnes et l'ordre du **carnet national**. ☐ à conformer
- **Registre CPN par période (CSCOM / HMIS / SNIS-DHIS2)** : colonnes exactes du registre officiel du
  pays cible. ☐ liste des colonnes : _______________
  Le produit inscrit la dernière hémoglobine et la dernière sérologie de la grossesse en cours, prises
  au plus tard à la fin de la période, et « référée » si la décision date de la période. ☐ conforme

---

## 8. Rapprochement phonétique des noms — **à valider par un locuteur natif**

Classes d'équivalence à ajouter pour l'orthographe ouest-africaine (la clé phonétique est construite
sur le français) :
**dj**, **gb**, **kp**, **ny/ɲ**, **ng/ŋ**… Objectif : que « Djénéba »/« Jénéba », « Gbané »/« Bané »
soient rapprochés. ☐ valider les équivalences : _______________

---

## 9. Questions ouvertes à trancher

1. Convention de terme : **40 SA** ou 41 SA ? (§1)
2. Calendrier : **4 CPN (FANC)** ou 8 contacts (OMS 2016) ? (§1)
3. Règle de **réconciliation** entre DDR déclarée et échographie de datation (quel écart fait primer
   l'échographie) ? _______________
4. Fenêtres de SA d'audibilité BCF (logiciel : dès 12 SA ; 14 ?) et de perception MAF (logiciel :
   dès 20 SA ; 24 ?) (§2)
5. Définition exacte du **composite pré-éclampsie** — protéinurie ≥ 2+ (logiciel) ou ≥ 1+ ? (§2)
6. Panels sérologie/labo et rythme selon le **protocole national** ? (§6)
7. Convention **Para** (comptage des grossesses multiples, seuil de viabilité) ? (§1)
8. **À qui le dossier propose quoi** (depuis le 2026-10-14, `apps/web/src/clinical/catalog.ts`) :
   la CPN et « Ouvrir une grossesse » ne sont pas proposées à un patient enregistré de sexe
   masculin, ni hors de **10 à 55 ans** ; la consultation pédiatrique n'est proposée que **avant
   18 ans**. Un sexe « autre » ou « inconnu », ou une date de naissance absente, ne masque rien.
   Dans les formulaires, « Césarienne antérieure » et « Myomectomie » ne sont proposées qu'à une
   patiente. Un diagnostic réservé à un sexe le porte lui-même dans la liste (`offeredTo`) et n'est
   pas proposé à l'autre : aux patientes, les 28 diagnostics obstétricaux (§10) et, dans le catalogue
   général, Infection génitale haute (salpingite) · Vaginite · Aménorrhée · Saignement génital
   anormal · Règles douloureuses (dysménorrhée) · Troubles de la ménopause · Suivi de grossesse
   (consultation prénatale) · Suivi post-natal · Cancer du col de l’utérus ; aux patients,
   Hypertrophie bénigne de la prostate · Prostatite · Cancer de la prostate. Une réponse déjà
   enregistrée reste toujours affichée.
   **Ces bornes conviennent-elles ?** _______________

---

## 10. Diagnostics codés (module Recherche/RWE) — **à valider**

> Un diagnostic tapé en **texte libre** est inexploitable pour la recherche (« palu », « paludisme »,
> « accès palustre » = 3 saisies). Le dossier propose donc une **liste codée** (le texte libre reste
> possible en parallèle). Chaque ligne associe un libellé à un **code local** propre au projet, qui
> identifie le diagnostic partout (dossier, cohortes, exports). La liste est une **proposition du
> projet** : à cocher, corriger, retirer ou compléter. **Rien n'est réputé validé.**
> Le logiciel ne livre aucun code CIM-10 : un exploitant qui détient le droit d'utiliser la CIM-10
> rattache les siens par le pack de codage (`docs/runbooks/clinical-content-ceremony.md`).
> Source technique : `apps/web/src/clinical/diagnosisContent.ts` (jeu de valeurs `VS_DIAGNOSTIC_OBSTETRICAL`).

| Libellé proposé | Code local | Décision (✔ / corriger / retirer) |
|---|---|---|
| Grossesse normale (suivi) | `GROSSESSE-NORMALE` | ☐ |
| Grossesse à haut risque (suivi) | `GROSSESSE-RISQUE` | ☐ |
| Anémie au cours de la grossesse | `ANEMIE-GROSSESSE` | ☐ |
| Pré-éclampsie | `PREECLAMPSIE` | ☐ |
| Pré-éclampsie sévère | `PREECLAMPSIE-SEVERE` | ☐ |
| Éclampsie | `ECLAMPSIE` | ☐ |
| Hypertension gestationnelle | `HTA-GESTATIONNELLE` | ☐ |
| Hypertension chronique et grossesse | `HTA-CHRONIQUE` | ☐ |
| Diabète gestationnel | `DIABETE-GESTATIONNEL` | ☐ |
| Paludisme au cours de la grossesse | `PALUDISME-GROSSESSE` | ☐ |
| Infection urinaire et grossesse | `INFECTION-URINAIRE` | ☐ |
| Infection à VIH et grossesse | `VIH-GROSSESSE` | ☐ |
| Syphilis et grossesse | `SYPHILIS-GROSSESSE` | ☐ |
| Hépatite virale et grossesse | `HEPATITE-GROSSESSE` | ☐ |
| Menace d’avortement | `MENACE-AVORTEMENT` | ☐ |
| Avortement spontané | `AVORTEMENT-SPONTANE` | ☐ |
| Grossesse extra-utérine | `GEU` | ☐ |
| Menace d’accouchement prématuré | `MAP` | ☐ |
| Rupture prématurée des membranes | `RPM` | ☐ |
| Placenta prævia | `PLACENTA-PRAEVIA` | ☐ |
| Hématome rétroplacentaire | `HRP` | ☐ |
| Retard de croissance intra-utérin (suivi) | `RCIU` | ☐ |
| Grossesse multiple | `GROSSESSE-MULTIPLE` | ☐ |
| Présentation du siège (suivi) | `PRESENTATION-SIEGE` | ☐ |
| Vomissements de la grossesse (hyperémèse) | `HYPEREMESIS` | ☐ |
| Mort fœtale in utero (suivi) | `MORT-FOETALE` | ☐ |
| Iso-immunisation rhésus (suivi) | `INCOMPATIBILITE-RHESUS` | ☐ |
| Autre (préciser en texte libre) | `AUTRE` | ☐ |

> **Même code local, deux diagnostics.** « Infection urinaire et grossesse » (ci-dessus) et
> « Infection urinaire » (catalogue général) portent le même code local `INFECTION-URINAIRE` : une
> cohorte les retrouve sous ce seul code. La liste des problèmes du dossier propose les deux, chacun
> sous son libellé, et le soignant choisit. ☐ Faut-il ne proposer « Infection urinaire et grossesse »
> que pendant une grossesse en cours ?
>
> Diagnostics manquants à ajouter : ______________________________________________
>
> ⚠️ Tant que cette liste n'est pas signée, un export FHIR/OMOP ne porte ces diagnostics que sous
> leur code local : un code CIM-10 du pack de codage n'en sort qu'une fois le pack de contenu signé
> (risque de code sémantiquement faux).

---

## 11. Tables de sécurité de prescription — **à valider (médecin + pharmacien)**

> L'application croise chaque ordonnance avec quatre tables signées dans le pack. Les volumes
> ci-dessous sont tenus à jour par `apps/web/src/clinical/validationSheetCounts.test.ts`, qui échoue
> si une table change sans ce document. Ces tables sont
> **petites par choix** (un sous-ensemble court, que l'on peut relire, plutôt qu'une base complète non relue) et
> l'interface annonce cette limite au prescripteur. **Chaque ligne — et chaque absence délibérée —
> est une affirmation clinique qui engage votre signature.**

| Table | Fichier source | Volume | À vérifier |
|---|---|---|---|
| Allergènes (correspondance famille/DCI) | `packages/domain/src/reference/allergyCatalog.ts` (`ALLERGEN_CATALOG`) | 19 allergènes, dont 6 rattachés à une famille | Chaque rattachement à une famille et chaque décision de croisement (ex. AMOXICILLINE volontairement **non** élargie à toute la famille des pénicillines) ☐ |
| Bornes de dose / poids / âge | `packages/domain/src/reference/posologyCatalog.ts` (`POSOLOGY_CATALOG`) | 4 règles (paracétamol, ibuprofène, AAS avec plancher 16 ans, amoxicilline) + seuil adulte **50 kg** | Chaque borne mg/kg/j, chaque plafond, le plancher d'âge AAS, et le seuil de 50 kg ☐ |
| Contre-indications grossesse | `packages/domain/src/reference/pregnancyContraindications.ts` (`PREGNANCY_CONTRAINDICATIONS`) | 3 règles (AINS T3 bloquant ; fluoroquinolones T1-3 ; benzimidazolés T1) | Les 3 règles **et** les absences délibérées : la SP (TPI) et l'aspirine à faible dose (antiagrégant, absente du catalogue) ne sont **jamais** opposées ☐ |
| Associations dangereuses | `packages/domain/src/reference/drugInteractions.ts` (`DRUG_INTERACTIONS`) | 2 paires (AINS+salicylé ; fluoroquinolone+AINS), avertissement seulement | Les 2 paires, leur sévérité, et le caractère **suffisant** de ce sous-ensemble pour votre pratique ☐ |
| Clé de jointure du formulaire | `packages/domain/src/prescriptionCatalog.ts` (`MEDICATION_CATALOG`) | 29 médicaments, dont 13 rattachés à une famille, 13 à aucune, 3 non classés exprès (vérifiés par la seule DCI) | Chaque rattachement à une famille (`packages/domain/src/reference/drugClasses.ts`) : c'est lui qui déclenche — ou pas — les barrières ci-dessus. Ces familles sont des codes propres au projet, pas une classification officielle ☐ |

> Décisions déjà prises côté produit, à confirmer ou infirmer : les interactions **avertissent et ne
> bloquent jamais** (le silence ne doit jamais valoir sécurité) ; une ligne invérifiable produit un
> avertissement « invérifiable » plutôt que rien ; un dépassement bloquant exige un **motif écrit
> tracé nominativement**.

## 12. Vaccination PEV & courbes de croissance — **à valider (pédiatre / programme national)**

> Inclus dans le **périmètre signé** du pack : ils calculent des échéances
> et des signaux affichés aux soignants, ils doivent donc être couverts par la même signature que les
> seuils CPN.

| Donnée | Fichier source | Volume | À vérifier |
|---|---|---|---|
| Catalogue vaccins | `packages/domain/src/reference/vaccineCatalog.ts` (`VACCINE_CATALOG`) | 21 vaccins | Libellés, nombre de doses par série ☐ |
| Calendrier PEV enfant | `packages/domain/src/reference/vaccineCatalog.ts` (`CHILD_IMMUNIZATION_SCHEDULE`) | 19 lignes (naissance → 15 mois) | Chaque âge de contact contre le calendrier national en vigueur ☐ |
| Limites de rattrapage (`maxAgeDays`) | `packages/domain/src/reference/vaccineCatalog.ts` (`GENERIC_CHILD_LINES`) | Hépatite B et polio oral de naissance : 14 jours ; rotavirus : 24 mois ; toutes les autres doses : 60 mois (5 ans) | Au-delà, la dose n’est plus « à faire » ni « en retard » (un adulte n’a plus de calendrier de l’enfant). Ces âges, proposés d’après le tableau OMS de rattrapage, conviennent-ils au programme national ? ☐ |
| Courbes de croissance | `packages/domain/src/growth.ts` | Tables vides. Le graphique montre les mesures saisies. Aucun z-score, aucun couloir, aucune étiquette de malnutrition. | Confirmer qu’un dossier sans z-score est acceptable pour ce déploiement ☐ |

---

## Catalogue général — Médecine générale & pédiatrie (soins primaires)

> Le diagnostic codé est disponible en **médecine générale** et **pédiatrie** (au-delà de la
> CPN), via un **catalogue cherchable** de
> 168 diagnostics de soins primaires ouest-africains, rangés en 19 groupes. Concept `diagnostic-general`.
>
> **Ce qu'est cette liste.** Une **proposition du projet**, sans relecture par un clinicien : le
> choix des diagnostics, leurs libellés, leurs groupes et le sexe auquel certains sont réservés (§9)
> sont à valider. Les groupes servent seulement à parcourir la liste dans le formulaire ; ils ne
> décident rien du soin. Chaque diagnostic a un **code local** stable, propre au projet, qui
> l'identifie partout (dossier, cohortes, exports FHIR/OMOP).
>
> **Codes CIM-10.** Le logiciel n'en livre aucun. Un exploitant qui détient le droit d'utiliser la
> CIM-10 rattache ses codes aux codes locaux par le **pack de codage**
> (`docs/runbooks/clinical-content-ceremony.md`). Un tel code ne sort du poste, en FHIR nominatif ou
> en entrepôt OMOP, qu'une fois le pack de contenu signé par un clinicien ; avant, l'export ne porte
> que le code local.
>
> **Votre tâche.** Pour chaque ligne : cocher **OK**, **Corriger** (indiquer le bon libellé) ou
> **Retirer**. La section « Points d'attention » ci-dessous signale les entrées à regarder en
> priorité et des diagnostics fréquents peut-être manquants.

### Points d'attention — relevés par le projet, à confirmer par vous

> Ce ne sont **pas** des validations : ce sont les entrées à **regarder en priorité** et des
> diagnostics fréquents peut-être **manquants**. Vous tranchez, ligne par ligne.

#### A. Entrées à examiner en priorité

- **Accident vasculaire cérébral (AVC)** — ne distingue pas **ischémique / hémorragique**, capitale pour la conduite ET la recherche. Une entrée d'attente, ou deux entrées ?
- **Otite moyenne aiguë** — faut-il distinguer la forme **suppurée** ?
- **Amibiase** — en endémie, la forme réelle est l'amibiase intestinale aiguë / dysenterie amibienne : libellé à préciser ?
- **Tétanos** — le **tétanos néonatal** et le **tétanos obstétrical**, sous surveillance PEV, ne doivent pas s'y confondre : entrées à part ?
- **Trouble psychotique** — la **bouffée délirante aiguë**, très fréquente en Afrique de l'Ouest, mérite-t-elle sa propre entrée ?
- **Tuberculose pulmonaire** — les programmes (PNLT) distinguent la TB **confirmée** de la TB non confirmée. Laquelle par défaut ?
- **Angine (amygdalite aiguë) / Pharyngite aiguë** — l'**angine à streptocoque** est le point clé pour prévenir le **RAA** (déjà au catalogue) : entrée à part ?
- **Cancer du foie** — en Afrique de l'Ouest le **carcinome hépatocellulaire** domine (VHB/VHC) : libellé plus juste ?
- **Parasitose intestinale** — ascaridiose, ankylostomiase… : une entrée fourre-tout, à confirmer.
- **Candidose** — formes réelles : muguet, vulvo-vaginale ; chevauche « Vaginite ».
- **Cardiopathie ischémique** — l'**angor** est-il couvert, ou faut-il une entrée à part ?
- **Ulcère gastro-duodénal** — distinguer **gastrique** et **duodénal** ?
- **Diabète de type 1 / 2** — faut-il des entrées **avec complication** (fréquentes et tardives en contexte malien) ?
- **Plaie, Fracture, Contusion ou écorchure, Entorse ou luxation, Traumatisme** — sans siège : acceptable en soins primaires, à confirmer.
- **Doublons fonctionnels** (définir une règle de saisie) : Diarrhée vs Gastro-entérite aiguë infectieuse ; Infection urinaire vs Cystite vs Brûlures urinaires (dysurie) ; Étourdissements vs Vertige vestibulaire.

#### B. Diagnostics fréquents potentiellement manquants

- **Obstétrique en médecine générale (lacune la plus importante)** : le catalogue général n'a **pas** les urgences obstétricales, alors qu'un dispensaire les voit en premier. À ajouter (ou rendre le catalogue obstétrical accessible hors CPN) : pré-éclampsie/éclampsie, avortement spontané, menace d'avortement, grossesse extra-utérine, anémie et paludisme pendant la grossesse.
- **Convulsions fébriles** — motif pédiatrique très fréquent, distinct de « Convulsions ».
- **Méningite à méningocoque** — ceinture méningitique / épidémies saisonnières (catalogue : seulement « Méningite bactérienne »).
- **Otite moyenne chronique suppurée** — très fréquente chez l'enfant.
- **Bronchiolite / IRA basse du nourrisson** — motif pédiatrique majeur.
- **Varicelle** et **Zona** — courants ; le zona est aussi un marqueur d'infection VIH.
- **Malnutrition aiguë modérée** — le gros du recrutement nutritionnel (catalogue : seulement la forme sévère).
- **Choléra** et **Shigellose / dysenterie bacillaire** — diarrhées épidémiques / à déclaration.
- **Trachome** — 1re cause infectieuse de cécité au Sahel, cible d'élimination.
- **Onchocercose** et **filariose lymphatique** — MTN endémiques.
- **Trichomonase / écoulement génital** — IST fréquente (approche syndromique).
- **Abcès dentaire** — urgence courante, au-delà de la carie.
- **Rage / exposition après morsure animale** (contact, prophylaxie) — morsures fréquentes, létalité totale sans prophylaxie.
- **Fièvre jaune** — arbovirose épidémique sous surveillance régionale.
- **Infarctus du myocarde aigu** et **Fibrillation auriculaire**.

#### C. Bilan

Base de départ **raisonnable** : bon ancrage tropical (paludisme, drépanocytose, bilharziose, RAA,
malnutrition, envenimations) ; signes et plaintes, respiratoire, nutrition et maladies chroniques
(HTA, diabète) bien couverts. À revoir en priorité : (1) l'**obstétrique quasi absente** du catalogue
général (charge de santé maternelle) ; (2) les entrées **trop larges** là où la forme précise change
la prise en charge (AVC, otite, TB, candidose, angines) ; (3) les **doublons fonctionnels** ; (4) des
**lacunes de fréquence réelle** en pédiatrie aiguë, maladies épidémiques (méningocoque, choléra,
fièvre jaune) et MTN (trachome, onchocercose). **§7 : ce relevé ne remplace pas la validation par un
clinicien qualifié avant toute mise en production ou export FHIR/OMOP.**

### Fiche de contrôle (168 diagnostics, par groupe)

> Liste tenue identique au catalogue (`apps/web/src/clinical/diagnosisCatalogGeneral.ts`) par
> `validationSheetCounts.test.ts` : un diagnostic ajouté au catalogue sans ligne ici fait échouer
> les tests. Les groupes sont ceux du formulaire ; « Autres » réunit ce qui n'en a pas.

### Fièvres et infections

| Libellé | Code local | Décision |
|---|---|---|
| Fièvre typhoïde | `FIEVRE-TYPHOIDE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Tuberculose pulmonaire | `TUBERCULOSE-PULMONAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Lèpre | `LEPRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Tétanos | `TETANOS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dengue | `DENGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Rougeole | `ROUGEOLE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Candidose | `CANDIDOSE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Paludisme à Plasmodium falciparum | `PALUDISME-FALCIPARUM` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Paludisme | `PALUDISME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Bilharziose (schistosomiase) | `SCHISTOSOMIASE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Méningite bactérienne | `MENINGITE-BACTERIENNE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### VIH et infections sexuellement transmissibles

| Libellé | Code local | Décision |
|---|---|---|
| Syphilis | `SYPHILIS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Gonococcie | `GONOCOCCIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Infection à VIH symptomatique | `VIH-MALADIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Infection à VIH asymptomatique | `VIH-ASYMPTOMATIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Poumons et respiration

| Libellé | Code local | Décision |
|---|---|---|
| Grippe | `GRIPPE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Pneumonie | `PNEUMONIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Bronchite aiguë | `BRONCHITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Bronchopneumopathie chronique obstructive (BPCO) | `BPCO` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Asthme | `ASTHME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Oreilles, nez, gorge et dents

| Libellé | Code local | Décision |
|---|---|---|
| Otite externe | `OTITE-EXTERNE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Bouchon de cérumen | `BOUCHON-DE-CERUMEN` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Otite moyenne aiguë | `OTITE-MOYENNE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Vertige vestibulaire | `VERTIGE-VESTIBULAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Baisse de l’audition | `PERTE-AUDITIVE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Rhume (rhinopharyngite) | `RHINOPHARYNGITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Sinusite aiguë | `SINUSITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Pharyngite aiguë | `PHARYNGITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Angine (amygdalite aiguë) | `AMYGDALITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Infection respiratoire haute | `INFECTION-RESPIRATOIRE-HAUTE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Carie dentaire | `CARIES-DENTAIRES` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Saignement de nez (épistaxis) | `EPISTAXIS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Corps étranger dans l’oreille | `CORPS-ETRANGER-OREILLE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Ventre, foie et digestion

| Libellé | Code local | Décision |
|---|---|---|
| Amibiase | `AMIBIASE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Gastro-entérite aiguë infectieuse | `GASTRO-ENTERITE-INFECTIEUSE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hépatite B chronique | `HEPATITE-B-CHRONIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hépatite C chronique | `HEPATITE-C-CHRONIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Parasitose intestinale | `HELMINTHIASE-INTESTINALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Reflux gastro-œsophagien | `RGO` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Ulcère gastro-duodénal | `ULCERE-GASTRODUODENAL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Gastrite | `GASTRITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dyspepsie fonctionnelle | `DYSPEPSIE-FONCTIONNELLE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Appendicite aiguë | `APPENDICITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hernie inguinale | `HERNIE-INGUINALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Syndrome de l'intestin irritable | `SYNDROME-INTESTIN-IRRITABLE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Constipation | `CONSTIPATION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Fissure anale | `FISSURE-ANALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hémorroïdes | `HEMORROIDES` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cirrhose du foie | `CIRRHOSE-HEPATIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Calculs de la vésicule biliaire | `LITHIASE-BILIAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Peau

| Libellé | Code local | Décision |
|---|---|---|
| Dermatophytose | `DERMATOPHYTOSE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Gale | `GALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Impétigo | `IMPETIGO` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Abcès cutané ou furoncle | `ABCES-CUTANE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dermohypodermite (érysipèle, cellulite) | `DERMOHYPODERMITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Prurit | `PRURIT` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Eczéma | `ECZEMA-DERMATITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Urticaire | `URTICAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Acné | `ACNE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Bourbouille (miliaire sudorale) | `MILIAIRE-SUDORALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Éruption cutanée | `ERUPTION-CUTANEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Cœur, tension et vaisseaux

| Libellé | Code local | Décision |
|---|---|---|
| Cardiopathie rhumatismale chronique | `CARDIOPATHIE-RHUMATISMALE-CHRONIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hypertension artérielle essentielle | `HTA-ESSENTIELLE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cardiopathie hypertensive | `CARDIOPATHIE-HYPERTENSIVE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cardiopathie ischémique | `CARDIOPATHIE-ISCHEMIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Insuffisance cardiaque | `INSUFFISANCE-CARDIAQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Phlébite (thrombose veineuse) | `THROMBOPHLEBITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Cerveau et nerfs

| Libellé | Code local | Décision |
|---|---|---|
| Épilepsie | `EPILEPSIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Migraine | `MIGRAINE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Céphalée de tension | `CEPHALEE-DE-TENSION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Paralysie faciale a frigore | `PARALYSIE-DE-BELL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Accident vasculaire cérébral (AVC) | `AVC` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Santé mentale et addictions

| Libellé | Code local | Décision |
|---|---|---|
| Dépendance à l’alcool | `TROUBLE-USAGE-ALCOOL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Trouble psychotique | `TROUBLE-PSYCHOTIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Trouble bipolaire | `TROUBLE-BIPOLAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dépression | `EPISODE-DEPRESSIF` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Trouble anxieux | `TROUBLE-ANXIEUX` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Insomnie | `INSOMNIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Yeux

| Libellé | Code local | Décision |
|---|---|---|
| Conjonctivite | `CONJONCTIVITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Ptérygion | `PTERYGION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Kératite | `KERATITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cataracte | `CATARACTE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Glaucome | `GLAUCOME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Défaut de réfraction (besoin de lunettes) | `TROUBLE-REFRACTION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Corps étranger dans l’œil | `CORPS-ETRANGER-OEIL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Os, articulations et muscles

| Libellé | Code local | Décision |
|---|---|---|
| Rhumatisme articulaire aigu | `RAA` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Polyarthrite rhumatoïde | `POLYARTHRITE-RHUMATOIDE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Goutte | `GOUTTE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Arthrose | `ARTHROSE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Douleurs articulaires | `ARTHRALGIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cervicalgie | `CERVICALGIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Sciatique | `SCIATIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Lombalgie | `LOMBALGIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Douleurs musculaires | `MYALGIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Reins, vessie et prostate

| Libellé | Code local | Décision |
|---|---|---|
| Pyélonéphrite aiguë | `PYELONEPHRITE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Insuffisance rénale aiguë | `INSUFFISANCE-RENALE-AIGUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Insuffisance rénale chronique | `INSUFFISANCE-RENALE-CHRONIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Calcul rénal | `LITHIASE-RENALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cystite | `CYSTITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Infection urinaire | `INFECTION-URINAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hypertrophie bénigne de la prostate | `HYPERTROPHIE-PROSTATE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Prostatite | `PROSTATITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Brûlures urinaires (dysurie) | `DYSURIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hématurie | `HEMATURIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Santé de la femme et grossesse

| Libellé | Code local | Décision |
|---|---|---|
| Infection génitale haute (salpingite) | `SALPINGITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Vaginite | `VAGINITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Aménorrhée | `AMENORRHEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Saignement génital anormal | `SAIGNEMENT-UTERIN-ANORMAL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Règles douloureuses (dysménorrhée) | `DYSMENORRHEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Troubles de la ménopause | `MENOPAUSE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Planification familiale (contraception) | `CONTRACEPTION-PLANNING-FAMILIAL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Suivi de grossesse (consultation prénatale) | `SURVEILLANCE-GROSSESSE-NORMALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Suivi post-natal | `SUIVI-POST-PARTUM` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Sang et drépanocytose

| Libellé | Code local | Décision |
|---|---|---|
| Anémie ferriprive | `ANEMIE-FERRIPRIVE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Crise drépanocytaire | `DREPANOCYTOSE-AVEC-CRISE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Drépanocytose, suivi hors crise | `DREPANOCYTOSE-SANS-CRISE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Trait drépanocytaire | `TRAIT-DREPANOCYTAIRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Anémie | `ANEMIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Nutrition, diabète et thyroïde

| Libellé | Code local | Décision |
|---|---|---|
| Hypothyroïdie | `HYPOTHYROIDIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Goitre simple | `GOITRE-NON-TOXIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Hyperthyroïdie | `HYPERTHYROIDIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Diabète de type 1 | `DIABETE-TYPE-1` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Diabète de type 2 | `DIABETE-TYPE-2` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Kwashiorkor | `KWASHIORKOR` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Marasme | `MARASME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Malnutrition sévère | `MALNUTRITION-SEVERE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Carence en vitamine A | `CARENCE-VITAMINE-A` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Obésité | `OBESITE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dyslipidémie | `DYSLIPIDEMIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Déshydratation | `DESHYDRATATION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Cancers

| Libellé | Code local | Décision |
|---|---|---|
| Cancer du foie | `CANCER-FOIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cancer du sein | `CANCER-SEIN` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cancer du col de l’utérus | `CANCER-COL-UTERUS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Cancer de la prostate | `CANCER-PROSTATE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Signes et plaintes

| Libellé | Code local | Décision |
|---|---|---|
| Palpitations | `PALPITATIONS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Toux | `TOUX` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Essoufflement (dyspnée) | `DYSPNEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Douleur thoracique | `DOULEUR-THORACIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Douleur abdominale | `DOULEUR-ABDOMINALE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Vomissements | `NAUSEES-VOMISSEMENTS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Splénomégalie | `SPLENOMEGALIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Ictère (jaunisse) | `ICTERE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Diarrhée | `DIARRHEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Étourdissements | `VERTIGE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Fièvre | `FIEVRE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Maux de tête | `CEPHALEE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Fatigue (asthénie) | `ASTHENIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Convulsions | `CONVULSIONS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Adénopathie | `ADENOPATHIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Œdèmes | `OEDEME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Perte d’appétit | `ANOREXIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Amaigrissement | `PERTE-DE-POIDS` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Blessures, morsures, intoxications et allergies

| Libellé | Code local | Décision |
|---|---|---|
| Contusion ou écorchure | `CONTUSION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Plaie | `PLAIE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Fracture | `FRACTURE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Entorse ou luxation | `ENTORSE-LUXATION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Traumatisme | `TRAUMATISME` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Brûlure | `BRULURE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Morsure de serpent | `ENVENIMATION-SERPENT` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Piqûre de scorpion | `ENVENIMATION-SCORPION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Intoxication | `INTOXICATION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Réaction allergique | `REACTION-ALLERGIQUE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Bilans, prévention et suivi

| Libellé | Code local | Décision |
|---|---|---|
| Bilan de santé | `EXAMEN-MEDICAL-GENERAL` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Visite de suivi de l’enfant | `EXAMEN-SANTE-ENFANT` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Dépistage du VIH et conseil | `DEPISTAGE-VIH` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Vaccination | `VACCINATION` | ☐ OK ☐ Corriger : ______ ☐ Retirer |
| Renouvellement d’ordonnance | `RENOUVELLEMENT-ORDONNANCE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

### Autres

| Libellé | Code local | Décision |
|---|---|---|
| Diagnostic absent de la liste | `HORS-LISTE` | ☐ OK ☐ Corriger : ______ ☐ Retirer |

> Diagnostics à ajouter : ______________________________________________
>
> ⚠️ Tant que ce catalogue n'est pas signé, un export FHIR/OMOP ne porte ces diagnostics que sous
> leur code local : aucun code CIM-10 du pack de codage n'en sort (risque de code sémantiquement
> faux).

---

## Validation

- Contenu revu par : _______________________________  (fonction : _______________)
- Établissement / pays cible : _______________________________
- Date : ______________
- Version du pack effectivement relue : `____________` (doit être **`0.4.0-draft`** — cf. en-tête)
- Statut demandé au pack : `0.4.0-draft` → **`clinician-approved`**  ☐

> Une fois cette fiche signée, ses valeurs sont reportées dans le **pack de contenu déclaratif**
> (versionné et **signé**), puis le pack est **re-signé** avec le statut demandé
> (`pnpm content:sign --approved-by "…" --country …`). **Tant que cette re-signature n'a pas eu lieu,
> rien n'a changé dans le produit** : l'application tourne toujours sur le contenu signé précédemment.
> Le code ne lit que ces données ; il ne contient **aucune valeur clinique en dur**. Toute révision
> future repart d'une **nouvelle version** de cette fiche (et donc d'une nouvelle signature).

---

## Parcours de soins CPN — axes de suivi et règles de transition

> **À valider en priorité.** Le produit suit une femme sur plusieurs
> **axes indépendants** au fil de sa grossesse, et **déplacer ces axes tout seul** à partir de ce qui
> est saisi. Le mécanisme est de l'ingénierie ; **les valeurs ci-dessous sont du protocole** : des
> propositions du développeur, sans valeur médicale tant que vous ne les avez pas signées.
>
> Ce que le contrôle automatique vérifie déjà : que chaque règle désigne un concept, une réponse,
> un axe et un état qui **existent**. Il ne dit **rien** de leur justesse clinique.

### 1. Les quatre axes et leurs états

| Axe | États proposés | À valider |
|---|---|---|
| **Statut de suivi** | Inscrite → Suivie → Perdue de vue → (Référée) → Accouchée **ou** Grossesse interrompue | Manque-t-il un état ? « Référée » doit-il être final ? |
| **Niveau de risque** | Bas risque → Haut risque | Faut-il un niveau intermédiaire ? |
| **Prophylaxie TPI-SP** | Aucune dose → 1 dose → 2 doses → Schéma complet (≥ 3 doses) | Le seuil « complet à 3 doses » est-il le bon pour votre pays ? |
| **Vaccination antitétanique** | Non vaccinée → 1 dose → Protégée (≥ 2 doses) | « Protégée » dès VAT2 : conforme au PEV national ? |

**Décisions déjà prises, à confirmer ou infirmer :**

- **« Perdue de vue » n'est PAS un état final.** Une femme qui manque deux rendez-vous et revient est
  le cas ordinaire, pas l'exception ; un état final aurait rendu son retour non enregistrable.
- **« Accouchée » et « Grossesse interrompue » SONT finaux** : plus aucun changement après.
- **« Schéma complet » n'est pas final** : les doses 4 et 5 existent dans la liste et sont
  administrées en pratique.

### 2. Les règles qui déplacent les axes automatiquement

| Règle | Déclencheur | Effet | À valider |
|---|---|---|---|
| Signes de danger | Un des 12 signes coché (saignement, céphalées sévères, troubles visuels, convulsions, fièvre, douleur abdominale sévère, difficulté à respirer, œdèmes du visage et des mains, diminution des MAF, perte des eaux, vomissements sévères, pâleur sévère) | → **Haut risque** | La liste est-elle complète ? Un signe manque-t-il ? Un signe listé ne justifie-t-il PAS à lui seul le haut risque ? (Les vomissements sévères font passer en haut risque, en plus de l'alerte critique.) |
| TPI-SP dose 1 / 2 | Dose saisie | → 1 dose / 2 doses | — |
| TPI-SP dose 3, 4 ou 5 | Dose saisie | → **Schéma complet** | — |
| VAT 1 | Dose saisie | → 1 dose | — |
| VAT 2, 3, 4 ou 5 | Dose saisie | → **Protégée** | — |
| Première consultation | Une consultation est clôturée | Inscrite → **Suivie** | — |
| **Perte de vue** | **60 jours** sans consultation | Suivie → **Perdue de vue** | ⚠️ **Le délai de 60 jours est une proposition.** Quel délai retenez-vous ? Doit-il varier selon le terme (plus court au 3ᵉ trimestre) ? |
| Retour | Une consultation est clôturée | Perdue de vue → **Suivie** | — |

**Points de vigilance signalés par l'équipe technique :**

- **« Aucun signe de danger » ne fait PAS redescendre le risque.** Le champ est à choix multiples, et
  un risque établi se lève par une décision de soignant, jamais par l'absence d'une coche.
  → Est-ce le bon comportement ? Comment un risque doit-il redescendre, et par qui ?
- **Les échelles ne redescendent jamais toutes seules.** Une 1ʳᵉ dose de TPI-SP saisie tardivement ne
  ramène pas une femme déjà à 3 doses vers 1. → Correct ?
- **Tout déplacement automatique est marqué à l'écran** « décidé par le système », et **tout soignant
  peut le corriger**. → Le libellé est-il assez clair pour une sage-femme ?

### 2 bis. Question ouverte : quelle visite « compte » contre la perte de vue ?

Le décompte des 60 jours repart à **toute consultation**, pas seulement à une CPN. Une femme vue la
semaine dernière pour un paludisme n'est donc **pas** signalée perdue de vue.

**Notre raisonnement** (à confirmer ou à casser) : l'état « perdue de vue » sert à déclencher une
**recherche active** dans la communauté. Envoyer un agent de santé — ressource rare — chercher une
femme qui est venue d'elle-même au centre serait du gaspillage. Le risque inverse — une CPN manquée
alors qu'elle fréquente le centre — est déjà visible sur le calendrier des contacts.

→ **Est-ce le bon arbitrage ?** Faut-il au contraire que seule une CPN remette le compteur à zéro ?

### 3. Ce qui n'est PAS encore automatisé

- Le passage à **« Accouchée »** (ou **« Grossesse interrompue »**) est posé par la clôture de la
  grossesse ou l'enregistrement de l'accouchement, qui fait aussi sortir la femme du parcours CPN.
  Une issue inconnue mène à « Grossesse interrompue ». → Correct ?
- Le passage à **« Référée »** n'a aucune règle. → Sur quel critère ?
- Le calendrier des contacts (OMS 8 contacts / FANC 4) existe déjà par ailleurs et **ne déplace aucun
  axe**. → Faut-il qu'un contact manqué au calendrier signale quelque chose ?
- La **recherche des perdues de vue** est calculée à la demande, patiente par patiente. Il n'y a pas
  encore d'écran « liste des femmes à relancer ce matin ». → Priorité ?
