# Runbook — rotating `SYNC_PAYLOAD_SECRET` (and `SYNC_IDENTITY_SECRET`)

Identity vault rotation (`SYNC_IDENTITY_SECRET` / `SYNC_IDENTITY_SECRET_PREVIOUS` /
`SYNC_IDENTITY_KEY_GENERATION`) follows the **same procedure** as the clinical payload secret
below, against `identity.patient_identity.payload` instead of the payload columns. The same
`rekey` command walks both keyrings on every run (`IDENTITY_REKEYED_COLUMNS` in
`apps/sync-api/src/crypto/payloadRekey.ts`); the keyring that did not move finds every row current. The
two secrets must always differ (boot refuses equality). Rotate them independently; a leak of one
must not force re-encrypting the other vault in the same outage unless both were exposed.

**When:** the at-rest payload secret is exposed (step 1 of
[`docs/compliance/data-breach-procedure.md`](../compliance/data-breach-procedure.md)), or on a
scheduled hygiene rotation.

**Downtime:** none. The API writes the new generation and reads the old one throughout
.

**Rehearsed:** no. This procedure is covered by automated tests
(`apps/sync-api/src/crypto/payloadRekey.test.ts` runs a real two-generation rotation against PostgreSQL),
but it has never been executed against a live installation. Treat the timings as unknown.

---

## What the secret protects

`SYNC_PAYLOAD_SECRET` derives the per-site AES-256-GCM key for these columns, and the walk
re-encrypts every one of them (step 4 below):

| Column | Contents |
| --- | --- |
| `entities.payload` | every clinical record the server stores |
| `sync_review.payload` | changes parked for review |
| `access_audit.reason` | break-glass justifications typed by caregivers, and the notes of export and integration acts |
| `facility_users.totp_secret_enc`, `facility_users.totp_pending_secret_enc` | each staff member's authenticator secret and a candidate awaiting confirmation |
| `mfa_challenges.pending_secret_enc` | the candidate secret of a sign-in enrolment in flight |
| `facility_webhooks.secret_enc` | the HMAC secret each facility webhook is signed with — left behind, retiring the old secret would stop every webhook delivery |
| `online_bookings.identity_enc` | name, phone and birth date of each patient who booked online — left behind, the desk could no longer attach a booking to a chart |
| `persons.totp_secret_enc`, `persons.totp_pending_secret_enc`, `person_mfa_challenges.pending_secret_enc` | the patient account's own authenticator; walked once per run, outside every facility |
| `chart_access_requests.reason_enc` | a clinician's motive when asking a patient to open other establishments; walked with the account |

This list is the walk's own (`SITE_REKEYED_COLUMNS` and `ACCOUNT_REKEYED_COLUMNS` in
`apps/sync-api/src/crypto/payloadRekey.ts`). `apps/sync-api/src/crypto/payloadRekey.coverage.test.ts` fails when
the code seals a value (`encryptField` / `encryptPayload`) in a column the walk does not name, and
when any column of the database holds an envelope the walk does not visit.

Whoever holds this secret **and** a copy of the database can read all of them. Rotating it is
therefore only half of containment — the other half is that the old data stops being protected by
the old secret, which is what step 4 below does.

## Before you start

- You need the **current** `SYNC_PAYLOAD_SECRET` value. Without it the existing rows cannot be read
  and there is nothing this runbook can do — recover it from `.env.prod` or from
  `.env.prod.recovery-key`.
- Take a backup first — both halves, `docker compose … run --rm backup once`; the restore side is
  [`infra/scripts/README.md`](../../infra/scripts/README.md) § Restore. The walk rewrites rows in place.
- Note the current generation: `SYNC_PAYLOAD_KEY_GENERATION` in `.env.prod`, or **1** if the
  variable is absent.

## Steps

### 1. Mint the new secret

```sh
openssl rand -base64 32
```

Keep the OLD value at hand — the next step needs it.

### 2. Edit `.env.prod`

Three lines, all in the same edit. With `N` = the new generation (old + 1):

```dotenv
SYNC_PAYLOAD_SECRET=<the new secret>
SYNC_PAYLOAD_KEY_GENERATION=N
SYNC_PAYLOAD_SECRET_PREVIOUS=<N-1>:<the OLD secret>
```

If a previous rotation left entries in `SYNC_PAYLOAD_SECRET_PREVIOUS`, keep them and add the new
pair — comma-separated, e.g. `2:<older>,3:<old>`.

The API refuses to start if the generation is not a positive integer, if a generation is named
twice, if a previous entry claims the current generation, or if a previous secret repeats the
current one (a rotation that rotated nothing). Those refusals are the point: fix the file, do not
work around them.

### 3. Restart the API

Recreate the API container with the new env (on the host, with the deployment's compose command
line — `docker compose … up -d sync-api`).

From this moment every new write is sealed under generation `N`, and reads accept both. **Nothing
is broken if you stop here** — the deployment simply holds two generations. What is not yet true is
that the exposed secret has stopped protecting anything.

### 4. Convert what is already stored

```sh
docker compose … exec sync-api node dist/crypto/rekeyCli.js
```

It walks every site, every column, in short transactions, while the service keeps serving. It is
resumable and idempotent: interrupt it and run it again, it picks up where it stopped and converts
nothing twice.

Read the **exit code**, not the log:

- **0** — every row of every site is on generation `N`. Go to step 5.
- **non-zero** — at least one row could not be decrypted with any generation in the keyring
  (`payload_rekey_incomplete`, with a count). **Do not proceed to step 5.** The rotation is not
  finished. Those rows were sealed under a secret nobody holds — typically a restored backup from a
  generation that was retired too early. Investigate before touching `.env.prod` again.

### 5. Retire the exposed secret

Only after step 4 exited 0:

```dotenv
SYNC_PAYLOAD_SECRET_PREVIOUS=
```

(or drop just the pair you rotated away from, keeping older ones if any rows still need them).
Restart. The exposed secret now decrypts nothing in this installation.

> ⚠️ Removing an entry while rows are still sealed under it makes those rows **permanently
> unreadable**. That is why step 4 exits non-zero rather than warning: it is the only thing standing
> between an incomplete rotation and unrecoverable clinical data.

### 6. Record it

Add the rotation to the internal breach register entry
(`docs/compliance/data-breach-procedure.md`, step 3): date, generation number, the exit code of the
`rekey` run, and the number of rows converted.

## What this runbook deliberately does NOT cover

- **Workstation-side sealing.** The DEK that seals IndexedDB on each workstation is a different key
  with a different lifecycle; nothing here touches it.

---

# Runbook — rotating `S3_SSE_MASTER_KEY` (attachments)

**When:** the RustFS SSE master key is exposed, or on a scheduled hygiene rotation.

**Downtime:** yes (or a blue/green volume swap). RustFS accepts **one** master key and SSE-S3
objects carry no generation id — there is no online dual-key window to mirror
.
Rotation is a **backup-mirror cutover**.

**Rehearsed:** no. Treat timings as unknown.

## What the secret protects

`S3_SSE_MASTER_KEY` is injected into RustFS as `RUSTFS_SSE_S3_MASTER_KEY`. Every attachment object
is sealed under bucket-default SSE-S3. Whoever holds this key **and** the live volume can read
every attachment ciphertext as clear bytes on the wire after RustFS decrypts. The **client**
envelope (`{iv,ct}` under the workstation DEK) is a separate layer — rotating SSE does not rotate
the DEK.

## Before you start

- A **fresh attachments mirror** must exist (`infra/scripts/attachments-backup.sh`). The mirror is
  taken through the S3 API, so RustFS decrypts SSE on read; the mirror afterwards depends on
  `BACKUP_ENCRYPT_PASSPHRASE`, **not** on `S3_SSE_MASTER_KEY`.
- Keep the **current** `S3_SSE_MASTER_KEY` until step 5 succeeds — without it a half-cutover leaves
  the old volume unreadable and the new one empty.
- Take a database backup as well (`docker compose … run --rm backup once`; restore:
  [`infra/scripts/README.md`](../../infra/scripts/README.md) § Restore): the two halves of the record move
  together.

## Steps

### 1. Confirm the mirror

Run (or verify the last successful) attachments backup. Do not proceed on a stale or failed mirror.

### 2. Mint the new key

```sh
openssl rand -base64 32
```

Decoded length must be exactly 32 bytes (the operator's env check and preflight refuse otherwise).

### 3. Stand up an empty store under the new key

- **Blue/green (preferred):** provision a second RustFS volume / service with `S3_SSE_MASTER_KEY`
  set to the new value; leave the old store running under the old key until restore verifies.
- **In-place wipe:** stop writers, wipe the volume, set the new key, start RustFS empty. Only do
  this when the mirror is verified — wiping without a mirror is permanent attachment loss.

### 4. Restore into the new store

```sh
# See infra/scripts/attachments-restore.sh — writes through the S3 API so the new SSE key seals
# every object on PUT.
```

Verify a sample of objects: `HeadObject` must report the configured SSE algorithm
(`S3_SSE_ALGORITHM`, default `AES256`), and a download must round-trip.

### 5. Cut over and retire the old key

Point sync-api at the new store; run the operator's preflight and a smoke upload. Only then remove the old
key from the live env and from any copy that is not the off-server recovery artefact retained for
the backup retention window of any volume still sealed under it.

> ⚠️ Setting a new `S3_SSE_MASTER_KEY` on a volume that still holds objects sealed under the old key
> makes those objects **permanently unreadable**. That is why this procedure never "just edits
> `.env.prod` and restarts".

### 6. Record it

Breach register / ops log: date, blue/green vs wipe, restore verification evidence, when the old
key was retired from the live env.

---

# Runbook — `BACKUP_ENCRYPT_PASSPHRASE` (accepted residual)

**There is no in-place rotation of the retained backup set**
.

The passphrase seals every artefact under gpg, rclone crypt, and pgBackRest. Those envelopes have
no generation id. Re-encrypting the retention window mid-flight risks orphaning backups that still
look valid.

**Controls that replace a rotation path:**

1. **Dual custody** of the passphrase and of `.env.prod.recovery-key` — off the server, immediately
   after the operator's generator writes them.
2. **New lineage = new passphrase.** To "rotate", mint a new passphrase, start a **new** backup
   lineage under it, and keep the old passphrase for as long as old artefacts are retained
   (`BACKUP_RETENTION_DAYS`). Do not rewrite historical artefacts in place.
3. Treat loss of the passphrase as an **availability** incident
   (`docs/compliance/data-breach-procedure.md`) — restore is impossible for that lineage.

---

# Runbook — rotating `PERSON_SESSION_SECRET`

**When:** the HS256 secret that signs the facility person-session JWT is exposed, or on a scheduled
hygiene rotation.

**What it protects:** a short-lived proof (`typ: facility_person`) sent as `X-Person-Session` beside
the device bearer. Whoever holds this secret can mint a session for any user id, site id and device
id the token claims. The role is still read live from `facility_users` — a forged token does not
invent a role the database does not hold — but it does pass the gate that a missing session fails.
The same secret also signs the patient-account session (`typ: ecosystem_person`, header
`X-Ecosystem-Session`, 8 hours — `apps/sync-api/src/ecosystem/session.ts`). Whoever holds it can
also act as any account on `/pro/compte`.

**Downtime of care data:** none. IndexedDB and the server rows are untouched. **Every open person
session dies** on the next mutating or facility request. Each person confirms with their password.
Rotating it also signs out every patient account on `/pro/compte`.
There is no previous-secret window. Unlike `SYNC_PAYLOAD_SECRET`, one value both signs and verifies.
Keeping the old secret in the file means the rotation did not happen.

**Custody:** `.env.prod` mode 600, and host full-disk encryption
.
RS256 is not shipped. One hosted instance shares one secret across every facility; that is the
deployment this product runs.

**Rehearsed:** the refusal is `apps/sync-api/src/auth/personSession.test.ts` ("rejects a token signed
with the wrong secret"). A token minted under secret A does not verify after the process reads
secret B. That test has not been repeated on a live facility.

## Steps

### 1. Mint the new secret

```sh
openssl rand -base64 32
```

Minimum 32 characters (`openssl rand -base64 32` prints 44). The API refuses to boot below that,
and on a value that still carries `CHANGE_ME` or that this repository commits
(`apps/sync-api/src/runtime/runtimeConfig.ts`).

### 2. Replace the one line in `.env.prod`

```dotenv
PERSON_SESSION_SECRET=<the new secret>
```

Delete the old value from the file and from any shell history. Do not add a `_PREVIOUS` line —
nothing reads one.

### 3. Recreate the API

`docker compose … up -d sync-api` with the deployment's compose command line. From the next request,
tokens signed by the old secret are rejected. Workstations keep their local charts and ask for the
password again.

### 4. Check

A request that still carries an old person session is refused (`person session required` / 401).
A password login on one workstation mints a session that a clinical write accepts.

## What this section deliberately does NOT claim

- An online re-encrypt job for retained backups.
- That rotating `SYNC_PAYLOAD_SECRET` or `S3_SSE_MASTER_KEY` reaches into backup artefacts — it does
  not; keep the secrets that sealed those artefacts for the retention window.