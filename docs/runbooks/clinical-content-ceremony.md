# Clinical content signing ceremony

Procedure to introduce a **production** trust anchor for the clinical content pack, and to
retire sole reliance on the development key (`dev-2026`).

Related: GitHub #24 · §7-B.

## Why this exists

Production boot has two independent refusals:

1. **Status** — unapproved / draft pack → `ContentPackUnapprovedError`.
2. **Anchor identity** — pack verified under `purpose: development` → `ContentPackDevAnchorError`
.

Clinician sign-off of the pack (`docs/clinical-content-to-validate.md`, §7.1) flips status to
approved. Without the identity gate, a pack that is still signed by `dev-2026` would then boot in
a customer image. The ceremony below is what makes a customer image bootable **after** that
sign-off: a production-purpose public key must verify the pack.

Demo, E2E enrollment, and `VITE_ALLOW_DRAFT_CONTENT=true` builds keep using the development
anchor via `allowsDraftClinicalContentBoot()` — that is intentional.

## Decision support is off in the image

The image that ships sets `VITE_DISABLE_CLINICAL_SAFETY=true`
([`apps/web/Dockerfile`](../../apps/web/Dockerfile), [ADR 0018](../adr/0018-a-new-facility-starts-quiet.md)).
Prescription findings, thresholds on a vital or a visit, growth bands, and a risk level written
when an antenatal visit closes do not run. A value that cannot be a measurement is still refused.
The next date the facility's own antenatal calendar proposes is still filled in.

A build sets the argument to `false` only after a clinician has signed the rules that build would
show. Record that choice in [`residual-acceptance.md`](../compliance/residual-acceptance.md). One
family at a time: the argument is the whole engine today, and a later change stops reading it for
the family that was signed. It is not a checkbox in the facility's settings.

## Roles

| Role | Duty |
| --- | --- |
| Security custodian | Generate and store the production private key offline; dual custody |
| Release engineer | Embed the public key, re-sign the pack, verify boot gates |
| Clinician | Sign off pack content (§7.1) — separate from this crypto ceremony |

## Steps

### 1. Generate the production key pair (offline)

On an air-gapped or otherwise controlled machine, from a clean checkout, with both custodians
present. One command — do not improvise a script for this:

```bash
pnpm --filter @kenelafia/web content:keygen \
  --purpose production \
  --label prod-YYYY \
  --private-key /media/<offline-volume>/kenelafia-content-prod.jwk.json
```

It **adds** the public half to `apps/web/src/clinical/trust-anchors.json` (step 2 below is now
done) and writes the private half where `--private-key` points — never inside the repository.
It refuses to overwrite an existing key file, and refuses a `--label` already embedded.

> A procedure whose purpose is to be controlled and repeatable does not ask its custodian to write
> code at the keyboard: use the command. `keygen` adds an anchor and never replaces the file, so a
> later run leaves the production anchor in place.

Record: key fingerprint (`keyId`, printed above), generation date, custodians, storage location,
and the recovery procedure. Then take the private key off this machine.

### 2. Verify the embedded anchors

`keygen` has already written the anchor. Check the file carries **both**:

```bash
node -e "const a=require('./apps/web/src/clinical/trust-anchors.json'); \
  console.log(a.anchors.map(x => x.label + ':' + x.purpose).join(' | '))"
# dev-2026:development | prod-YYYY:production
```

Keep the `dev-2026` entry with `purpose: "development"` for demo / E2E. Do **not** remove it
until a separate decision retires draft benches.

An entry without a valid `purpose` is dropped at parse time (`parseTrustAnchors`) — fail-closed.

### 3. Re-sign the pack with the production private key

```bash
pnpm --filter @kenelafia/web content:sign \
  --private-key /media/<offline-volume>/kenelafia-content-prod.jwk.json
```

`content-pack.signed.json` then carries the production `keyId` (the command prints it — check it
against the one you recorded). Until a clinician has signed the pack off, leave approval as
`draft`. After sign-off, use the documented `--approved-by` path only with a written clinical
validation on file (§7.1).

### 4. Prove both gates

| Build | Expected |
| --- | --- |
| Prod image, no draft bench, pack still DEV-signed | `ContentPackDevAnchorError` |
| Prod image, pack production-signed, still draft | `ContentPackUnapprovedError` |
| Prod image, pack production-signed + approved | boots |
| Demo / E2E / `VITE_ALLOW_DRAFT_CONTENT` | boots on DEV-signed draft |

Oracle: `shouldRefuseDevAnchorBoot` / `shouldRefuseUnapprovedContentBoot` in
`apps/web/src/app/runtime.test.ts` (truth tables + sabotage that approval alone does not lift
the DEV-anchor refusal).

### 5. Custody

- Production private key: dual custody, offline backup, never in the repository, never in CI
  secrets used for routine builds.
- Development private key: remains under `apps/web/.secrets/` (gitignored) for local
  `pnpm content:sign` only.

## The operator's ICD-10 coding pack

The diagnosis lists ship under the project's local codes and carry no ICD-10 code: the
classification is WHO's, and its codes paired with diagnoses are not the project's to distribute. An
operator who holds the right to use ICD-10 attaches codes in
`apps/web/src/clinical/coding-pack.json`, which ships empty:

```json
{
  "format": "kenelafia-coding-pack",
  "v": 1,
  "icd10": {
    "VS_DIAGNOSTIC_GENERAL/PALUDISME": "U99.0"
  }
}
```

- A key is `<valueSetId>/<answerCode>` of a diagnosis answer; the local codes are listed in
  `docs/clinical-content-to-validate.md`. `U99.0` is a placeholder, not a code to use.
- The registry applies the pack before anything reads a value set, so its codes are inside the
  signed fingerprint: re-sign the pack after every change (step 3).
- After filling it, check it, then sign it with the operator's own key (`content:keygen` once,
  step 1; `content:sign`, step 3) and rebuild the PWA image so the signed pack ships in it:

  ```bash
  pnpm --filter @kenelafia/web exec vitest run src/clinical/codingPack.test.ts -t 'leaves the content pack valid'
  ```

- The pack check refuses the whole content (trust state `invalid-content`, disclosure closed) when
  the file is not shaped as a coding pack, a key names no diagnosis answer, a code does not have the
  ICD-10 shape (a letter, two digits, then optionally a dot and one or two digits), or a catalogue
  answer carries an ICD-10 code of its own. The shape check catches a typo; it does not prove that a
  code exists or fits its label.
- The codes then show in the problem list. They count in the SNIS morbidity table, and leave the
  workstation in a FHIR or OMOP export, only once the pack is clinician-approved
  (`mayDiscloseDiagnosisCodes()`); the server emits none.
- The ICD-10 edition used, and the licence that covers it, are recorded with the clinical
  validation (§7.1).

## Dry-run (crypto only — do **not** ship)

Practice the release steps on a **throwaway** key so a real production ceremony is not the first
time the commands are typed. This does **not** clinically validate anything and must **not** land
in a customer image or on `main`.

```bash
# Throwaway production-purpose key (discard afterwards — never commit the private half).
TMP_KEY="$(mktemp -t kenelafia-content-dryrun.XXXXXX.jwk.json)"
pnpm --filter @kenelafia/web content:keygen \
  --purpose production \
  --label dryrun-$(date +%Y%m%d) \
  --private-key "$TMP_KEY"

# Inspect anchors, then REVERT trust-anchors.json (keygen appends — dry-run must not stay).
git checkout -- apps/web/src/clinical/trust-anchors.json
rm -f "$TMP_KEY"
```

Do **not** run `content:sign` with the throwaway key against the embedded pack unless you immediately
restore `content-pack.signed.json` from git and re-sign with the development key. A dry-run that
leaves a production-labelled anchor or a re-signed pack in the working tree is a release incident.

Oracle for the gates themselves (no key ceremony required):
`apps/web/src/app/runtime.test.ts` (`shouldRefuseDevAnchorBoot` / `shouldRefuseUnapprovedContentBoot`).

## What this runbook does **not** do

- It does not clinically validate thresholds, doses, or alerts. No clinician has validated them:
  that is §7.1 and `docs/clinical-content-to-validate.md`, and arranging it is the operator's.
- It does not mint a fake production key in the repository. Until a real ceremony runs, customer
  production images correctly refuse to boot on the development root once status is approved.
