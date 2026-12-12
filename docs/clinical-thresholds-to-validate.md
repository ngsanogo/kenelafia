# ⛔ Seuils cliniques à faire valider par un professionnel de santé

- **Statut : OUVERT — aucun de ces seuils n'a été validé médicalement.**
- Établi le : 2026-07-18
- À faire signer par : un médecin / sage-femme qualifié pour le contexte clinique du déploiement
- Référence : the human-validation rule (point d'arrêt « logique médicale ») · 

---

## À lire avant tout (en clair, pour le responsable produit)

Les tests automatiques prouvent que **le logiciel respecte les seuils écrits ici**. Ils ne peuvent
pas prouver que **ces seuils sont les bons**. Aucun test ne le peut, jamais.

C'est même le piège : depuis le 18/07/2026 ces valeurs sont **gelées par des tests**
(`plausibility.test.ts`, et `signOffSheet.test.ts`, qui échoue si ce document ne décrit plus le
code), ce qui empêche de les modifier par accident — mais fait aussi **paraître validé** ce qui ne
l'est pas. D'où ce document.

**Tant qu'un professionnel de santé n'a pas signé ce document, chaque valeur ci-dessous est une
PROPOSITION du développeur, pas une recommandation médicale.**

**Trois natures de bornes**, à ne pas confondre. Depuis chaque ligne du pack porte explicitement laquelle des trois elle est (champ `class`) — avant, la
distinction entre les deux dernières n'était pas écrite, elle était devinée :

| `class` | Ce que ça fait | Risque si la borne est fausse |
|---|---|---|
| **`absolute`** — borne de plausibilité | Garde-fou anti-faute de frappe à la saisie | Trop étroite : harcèle le soignant sur une vraie valeur. Trop large : laisse passer une saisie absurde |
| **`critical`** — borne d'urgence | Signale une urgence clinique (rouge) | Trop haute : **une urgence n'est pas signalée**. Trop basse : alertes à répétition, donc ignorées |
| **`normal`** — bord de l'intervalle de référence | Signale une valeur anormale sans urgence (orange), et **dessine la zone normale sur les courbes de suivi** | Une zone normale fausse fait paraître normal ce qui ne l'est pas, sur toute la courbe |

---

## 1. Bornes de plausibilité de saisie

Source : `apps/web/src/clinical/plausibility.ts` · gelées par `plausibility.test.ts`

Une valeur **en dehors** de ces bornes déclenche un avertissement. Les bornes sont **inclusives**
(une valeur exactement égale au minimum ou au maximum passe).

⚠️ **Trois natures d'effet à la sauvegarde** (ne pas confondre) :

| Effet | Ce que fait le logiciel | Mesures concernées |
|---|---|---|
| **Avertissement** | Affiche un bandeau ; la sauvegarde reste libre | Toutes les bornes soft ci-dessous |
| **Confirmation** (`hard`) | Demande au soignant de confirmer avant d'enregistrer | `frequence-cardiaque-foetale`, et la même mesure au partogramme (`rythme-cardiaque-foetal`) |
| **Refus** (`IMPOSSIBLE_BOUNDS`) | Empêche d'enregistrer, même après confirmation | `temperature` hors **25–45 °C** |

⛔ **§7.1 — validation médicale toujours ouverte.** Ces chiffres sont des propositions du logiciel,
pas un protocole signé. Un professionnel de santé doit les valider avant tout vrai patient.

| Mesure | Minimum | Maximum | Effet hors borne |
|---|---|---|---|
| `poids` (adulte) | 30 | 200 | avertissement |
| `taille` (adulte) | 120 | 210 | avertissement |
| `ta-systolique` | 60 | 260 | avertissement |
| `ta-diastolique` | 30 | 160 | avertissement |
| `frequence-cardiaque-foetale` | 50 | 240 | **confirmation** (pas un refus) |
| `temperature` (plausible) | 34 | 43 | avertissement |
| `temperature` (impossible) | 25 | 45 | **refus** si hors de 25–45 |
| `hauteur-uterine` | 5 | 50 | avertissement |
| `taux-hemoglobine` | 2 | 20 | avertissement |
| `frequence-cardiaque` | 30 | 220 | avertissement |
| `pouls` (pouls maternel CPN) | 30 | 200 | avertissement |
| `frequence-respiratoire` | 8 | 60 | avertissement |
| `spo2` | 50 | 100 | avertissement |
| `douleur-evas` | 0 | 10 | avertissement |
| `perimetre-cranien` | 25 | 60 | avertissement |
| `age-gestationnel-sa` | 0 | 45 | avertissement |
| `glycemie-jeun` | 0,3 | 3 | avertissement |
| `vision-loin` | 0 | 2 | avertissement |
| `vision-loin-od` | 0 | 2 | avertissement |
| `vision-loin-og` | 0 | 2 | avertissement |
| `vision-pres` | 0 | 2 | avertissement |
| `ishihara` | 0 | 24 | avertissement |

### Bornes pédiatriques (< 18 ans)

Source : `PEDIATRIC_NUMERIC_OVERRIDES` dans `plausibility.ts`. Remplacent le poids et la taille
adultes pour éviter de traiter chaque mesure d'enfant comme une faute de frappe.

| Mesure | Minimum | Maximum | Effet hors borne |
|---|---|---|---|
| `poids` (< 18 ans) | 0,5 | 120 | avertissement |
| `taille` (< 18 ans) | 40 | 200 | avertissement |

**Questions au clinicien :**
1. La FCF (en consultation et au partogramme, même borne) doit-elle rester en **confirmation**,
   passer en simple avertissement, ou **refuser** l'enregistrement (comme la température hors
   25–45) ?
2. Les bornes pédiatriques poids/taille ci-dessus conviennent-elles ? Faut-il d'autres overrides
   (TA, pouls, SpO2…) selon l'âge ?
3. `glycemie-jeun` est en g/L (0,3–3). Est-ce l'unité employée dans vos services, ou le mmol/L ?
4. Hauteur utérine 5–50 cm et pouls maternel 30–200 /min : alignés sur le pack signé — confirmer.
5. Acuité visuelle (`vision-*`, 0–2 en décimal) et planches d'Ishihara lues (0–24) : ces bornes
   conviennent-elles à l'échelle et au jeu de planches employés chez vous ?
6. Partogramme : la dilatation se note de 0 à 10 cm et la descente de 0 à 5 cinquièmes, les deux
   bouts de l'échelle imprimée ; au-delà, la saisie est refusée. La fréquence et la durée des
   contractions et le débit d'ocytocine n'ont pas de maximum : en faut-il un ?

---

## 2. Seuils d'alerte clinique

Source : `apps/web/src/clinical/cpnContent.ts` (`THRESHOLDS`, pack de contenu signé)

Ces seuils déclenchent un message au soignant. `critical` = urgence affichée en rouge ;
`warning` = signalement orange ; `info` = facteur de risque, signalé sans alerte. Les lignes de
classe `absolute` (bornes « hors X–Y ») sont les bornes de saisie du §1 telles que le pack les
annonce : le logiciel refuse de charger un pack dont une borne annoncée diffère de celle appliquée.
Ce tableau reprend le pack ligne à ligne, mot pour mot, pour signature.

| Mesure | Niveau | Règle | Source revendiquée |
|---|---|---|---|
| `ddr` | critical | DDR ne peut pas être dans le futur : toute date > aujourd'hui est rejetée à la saisie | Garde-fou de saisie : une date future est une erreur |
| `ddr` | warning | DDR trop ancienne : si l'AG dérivé dépasse 45 SA (> 315 j depuis la DDR), signaler une DDR probablement erronée | Garde-fou dérivé |
| `frequence-cardiaque-foetale` | critical | Valeur hors 50–240 /min improbable : demander confirmation (borne dure de saisie) | Garde-fou de saisie : hors 50–240, presque toujours un chiffre manquant ou en trop |
| `poids` | warning | Valeur hors 30–200 kg improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `taille` | warning | Valeur hors 120–210 cm improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `ta-systolique` | warning | Valeur hors 60–260 mmHg improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `ta-diastolique` | warning | Valeur hors 30–160 mmHg improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `temperature` | warning | Valeur hors 34–43 °C improbable : avertissement à la saisie ; hors 25–45 °C, enregistrement refusé | Proposé |
| `hauteur-uterine` | warning | Valeur hors 5–50 cm improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `taux-hemoglobine` | warning | Valeur hors 2–20 g/dL improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `pouls` | warning | Valeur hors 30–200 /min improbable : avertissement à la saisie, enregistrement possible | Proposé |
| `age-gestationnel-sa` | warning | AG hors 0–45 SA improbable (cohérence DDR / date de visite) | Dérivé |
| `gestite` | warning | Cohérence GPA : valeurs ≥ 0 ; parité ≤ gestité ; (à terme + prématurés) ≤ parité ; (parité + avortements) ≤ gestité | Contrainte de cohérence dérivée |
| `ta-systolique` | warning | PAS ≥ 140 mmHg : HTA gravidique (dépistage pré-éclampsie) | OMS / protocole national CPN |
| `ta-systolique` | critical | PAS ≥ 160 mmHg : HTA sévère — urgence (risque éclampsie) | OMS |
| `ta-diastolique` | warning | PAD ≥ 90 mmHg : HTA gravidique (dépistage pré-éclampsie) | OMS / protocole national CPN |
| `ta-diastolique` | critical | PAD ≥ 110 mmHg : HTA sévère — urgence | OMS |
| `ta-systolique` | warning | PAS ≥ 140 mmHg : tension artérielle élevée — HTA à confirmer | OMS (HTA de l’adulte) |
| `ta-systolique` | critical | PAS ≥ 180 mmHg : HTA sévère — rechercher une urgence hypertensive | ISH 2020 (grade 3) |
| `ta-diastolique` | warning | PAD ≥ 90 mmHg : tension artérielle élevée — HTA à confirmer | OMS (HTA de l’adulte) |
| `ta-diastolique` | critical | PAD ≥ 110 mmHg : HTA sévère — rechercher une urgence hypertensive | ISH 2020 (grade 3) |
| `taux-hemoglobine` | warning | Hb < 11 g/dL : anémie de la grossesse (supplémentation/bilan) | OMS (seuil grossesse 11 g/dL) |
| `taux-hemoglobine` | critical | Hb < 7 g/dL : anémie sévère — référer | OMS |
| `proteinurie` | warning | Protéinurie ≥ 1+ : significative (dépistage pré-éclampsie) | OMS |
| `proteinurie` | critical | Protéinurie ≥ 2+ associée à TA ≥ 140/90 : pré-éclampsie probable — urgence | OMS (règle inter-champs) |
| `frequence-cardiaque-foetale` | critical | FCF < 110 /min : bradycardie fœtale — urgence | Obstétrique (normal 110–160) |
| `frequence-cardiaque-foetale` | warning | FCF > 160 /min : tachycardie fœtale | Obstétrique (normal 110–160) |
| `temperature` | warning | T° ≥ 38 °C : fièvre (évoquer malaria/infection) | PCIME/OMS |
| `temperature` | critical | T° ≥ 39 °C : fièvre élevée — urgence | PCIME |
| `hauteur-uterine` | warning | Discordance HU/AG > 3 cm entre 20 et 36 SA : évoquer RCIU, macrosomie, hydramnios, grossesse multiple ou erreur de terme | Règle empirique HU≈SA |
| `bruits-coeur-foetal` | critical | BCF absents à partir de 12 SA (au Doppler) : urgence — confirmer la vitalité fœtale | Obstétrique |
| `mouvements-actifs-foetaux` | warning | MAF non perçus à partir de 20 SA : évaluation du bien-être fœtal | Obstétrique |
| `signes-danger` | critical | Tout signe de danger ≠ AUCUN : référence / évacuation | PCIME/OMS |
| `serologie-vih` | critical | VIH positif : enclencher la PTME (prévention transmission mère-enfant) | OMS PTME |
| `syphilis-rpr` | warning | RPR/VDRL positif : traiter la syphilis (mère + partenaire) et confirmer par TPHA | OMS |
| `syphilis-tpha` | warning | TPHA positif : syphilis confirmée — traiter selon protocole | OMS |
| `antigene-hbs` | warning | AgHBs positif : prévenir la transmission mère-enfant de l'hépatite B | OMS |
| `rhesus` | warning | Rhésus négatif : risque d'allo-immunisation — prévoir suivi / prophylaxie anti-D selon protocole | Obstétrique |
| `oedemes` | warning | Œdèmes généralisés (visage et mains) : signe de gravité — évoquer une pré-éclampsie ; œdèmes des membres inférieurs seuls : pas d'alerte | Standard CPN |
| `paleur-conjonctivale` | warning | Pâleur sévère : évoquer une anémie — contrôler l'hémoglobine | PCIME/OMS |
| `electrophorese-hb` | warning | Phénotype SS ou SC : drépanocytose — facteur de risque obstétrical | Obstétrique |
| `glycosurie` | warning | Glycosurie ≥ 1+ : dépistage du diabète gestationnel | Standard bandelette |
| `age-gestationnel-sa` | warning | AG ≥ 41 SA (terme dépassé) : surveillance rapprochée | OMS/FR |
| `imc` | info | IMC < 18,5 : maigreur ; IMC ≥ 30 : obésité — facteur de risque | OMS |
| `date-naissance` | info | Âge maternel < 18 ans ou ≥ 35 ans : facteur de risque | OMS |
| `gestite` | info | Gestité ≥ 5 (grande multiparité) : facteur de risque | OMS |

**Grossesse ou non (depuis le 2026-10-14).** Les quatre premières lignes tensionnelles (« HTA
gravidique », « risque éclampsie ») et la ligne « Hb < 11 g/dL : anémie de la grossesse » ne
s'appliquent qu'à une patiente **enceinte** : une grossesse en cours est enregistrée, ou la visite
appartient à une grossesse (CPN). Les quatre lignes « tension artérielle élevée » / « rechercher une
urgence hypertensive » s'appliquent à **tous les autres** adultes. Le facteur « âge maternel » ne
s'affiche, lui aussi, que dans une grossesse. Avant, un homme de 46 ans en consultation générale avec
une PAS à 165 lisait « HTA sévère — urgence (risque éclampsie) » et « Âge maternel 46 ans ».
**Questions au clinicien :** (1) le seuil d'urgence hors grossesse à 180/110 (grade 3) convient-il,
ou faut-il 160/100 ? (2) Hors grossesse, aucun seuil d'anémie autre que Hb < 7 g/dL n'est posé
(l'OMS dit 12 g/dL chez la femme, 13 chez l'homme) : faut-il les ajouter ?

Les lignes sans seuil chiffré (`signes-danger`, `serologie-vih`, `syphilis-tpha`, `antigene-hbs`,
`oedemes`, `paleur-conjonctivale`, `electrophorese-hb`, `glycosurie`…) décrivent une règle sur une
réponse codée ; le logiciel les applique telles qu'écrites ici. `alerts.test.ts` échoue si une règle
du code n'a pas de ligne dans ce tableau, ou si une ligne cite un chiffre que le code n'emploie pas
(fenêtre HU, pré-éclampsie, BCF, MAF).

**Points ouverts, signalés dans le code par un commentaire « Open question » :**
- **Hémoglobine** : seuil OMS grossesse à 11 g/dL. Votre protocole national en retient-il un
  autre ?
- **Hauteur utérine** : discordance HU/AG > 3 cm entre 20 et 36 SA — règle empirique (règle de
  McDonald), seuil à confirmer. Avant le pack `0.4.0-draft`, ce tableau disait « entre 16 et 36 SA »
  alors que le logiciel calculait entre 20 et 34 SA ; les deux disent désormais 20–36 SA. Avant
  20 SA le fond utérin ne se mesure pas au mètre ruban ; après 36 SA l'engagement fait plafonner la
  hauteur. **Question :** la fenêtre 20–36 SA et la tolérance de ± 3 cm conviennent-elles, ou
  faut-il commencer à 24 SA, finir à 34 SA, ou resserrer à ± 2 cm ?

**Autres choix faits par le logiciel, à confirmer :**
- **Pré-éclampsie probable** (urgence) : TA ≥ 140/90 **et** protéinurie ≥ **2+**. Une protéinurie
  à 1+ seule déclenche l'avertissement « protéinurie significative », pas l'urgence.
  **Question :** le composite doit-il partir de 1+ ?
- **Signes de danger** : chacun des 12 signes de la liste (vomissements sévères compris) déclenche
  l'alerte critique **et** fait passer le niveau de risque à « haut risque ». Avant le pack
  `0.4.0-draft`, les vomissements sévères déclenchaient l'alerte mais laissaient le risque bas.
  **Question :** un de ces signes ne justifie-t-il pas, à lui seul, le haut risque ?
- **BCF absents** : alerte critique à partir de **12 SA** révolues. Au Doppler portable, les BCF
  peuvent rester inaudibles jusqu'à 14 SA. **Question :** 12 ou 14 SA ?

---

## 3. Trous connus, à trancher

Signalés en clair dans `apps/web/src/clinical/vitalAlerts.ts` :

- **Aucun seuil d'alerte clinique pédiatrique** (bandeaux rouge/orange selon l'âge). Les bornes de
  **plausibilité** poids/taille pour < 18 ans existent (§1) ; ce qui manque, ce sont les seuils
  d'urgence / de référence adaptés à l'âge. Une valeur anormale pour l'âge d'un enfant n'est **pas**
  signalée comme alerte clinique.
- **Grossesse avant 18 ans — choix fait par le logiciel, à confirmer.** Les seuils du §2 ne portent
  aucune fenêtre d'âge écrite ; sans fenêtre, un seuil ne valait que pour les adultes (≥ 18 ans).
  Une adolescente enceinte de 16 ans avec une PAS à 170, une Hb à 6 ou une FCF à 100 ne déclenchait
  donc **aucune** alerte chiffrée. Depuis le 2026-10-10 (`apps/web/src/clinical/thresholdAge.ts`),
  pour une patiente dont une grossesse en cours est enregistrée, un seuil sans fenêtre d'âge
  s'applique **quel que soit l'âge** ; hors grossesse connue, il reste réservé aux adultes. Un seuil
  qui porte une fenêtre d'âge écrite la garde, grossesse ou non. Une alerte avertit et ne bloque
  jamais : alerter à tort se rattrape, se taire non.
  **Question au clinicien :** les seuils de grossesse du §2 conviennent-ils tels quels à une
  adolescente enceinte (TA, Hb, température notamment) ? Faut-il des valeurs propres à cet âge ?
- **SpO2 et fréquence cardiaque adulte : aucun seuil d'alerte** → jamais colorées. C'est un
  **faux négatif visuel** : le soignant voit une valeur non colorée et peut la croire normale.
- **`clinical/schedule.ts`** (calendrier CPN, FANC4/WHO8) et **`referenceBands.ts`** (bandes de
  référence par âge) n'ont pas encore été passés en revue de la même façon.
- **Bornes conditionnées au contexte (champ `criteria`) — choix fait par le logiciel le
  2026-10-14, à confirmer.** Les seuils tensionnels de la CPN et le seuil d'anémie Hb < 11 g/dL sont
  réservés à la grossesse ; les autres adultes reçoivent les seuils tensionnels généraux du §2 (voir
  « Grossesse ou non »). Le sexe n'entre dans aucune borne ; il décide seulement si l'on cherche une
  grossesse en cours. **Question au clinicien :** ces contextes et ces valeurs conviennent-ils ? Une
  réponse ici se traduit par une édition de données + `pnpm content:sign`, sans livraison de
  logiciel.

---

## Signature

| | |
|---|---|
| Nom et qualité du praticien | |
| Établissement | |
| Date | |
| Seuils validés en l'état | ☐ oui ☐ non — corrections en annexe |
| Signature | |

**Tant que cette case n'est pas remplie, ce produit ne doit recevoir aucune donnée de vrai patient**
.
