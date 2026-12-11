/**
 * USB backup container: random DEK (AES-GCM) wraps content; DEK wrapped by passphrase AND recovery
 * key (open with either). Reuses `core/keyvault.ts`. GCM tag + SHA-256 of canonical content before
 * merge. No secret persisted.
 */
import {
  canonicalJson,
  fromB64,
  generateDek,
  generateRecoveryKey,
  importDek,
  normalizeRecoveryKey,
  toB64,
  unwrapDek,
  wrapDek,
  type KeyWrap,
} from '@/core/keyvault'

/** `v` is the container format; unknown versions are refused. */
export interface EncryptedContainer {
  format: 'kenelafia-encrypted-backup'
  v: 2
  cipher: { name: 'AES-GCM'; iv: string }
  ciphertext: string
  wraps: { passphrase: KeyWrap; recovery: KeyWrap }
}

/** Returns the recovery key to show once (passphrase loss still opens the backup). */
export async function encryptContainer(
  payload: unknown,
  passphrase: string,
): Promise<{ container: EncryptedContainer; recoveryKey: string }> {
  const recoveryKey = generateRecoveryKey()
  const dekBytes = generateDek()
  const dek = await importDek(dekBytes)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(canonicalJson(payload))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    dek,
    plaintext,
  )

  const container: EncryptedContainer = {
    format: 'kenelafia-encrypted-backup',
    v: 2,
    cipher: { name: 'AES-GCM', iv: toB64(iv) },
    ciphertext: toB64(ciphertext),
    wraps: {
      passphrase: await wrapDek(dekBytes, passphrase),
      recovery: await wrapDek(dekBytes, normalizeRecoveryKey(recoveryKey)),
    },
  }
  return { container, recoveryKey }
}

export class BackupDecryptError extends Error {
  readonly code = 'BACKUP_DECRYPT'
  constructor() {
    super('Decryption failed: incorrect passphrase (or recovery key), or file altered.')
    this.name = 'BackupDecryptError'
  }
}

/** Secret is passphrase or recovery key (same field). Throws {@link BackupDecryptError} on failure. */
export async function decryptContainer<T>(container: EncryptedContainer, secret: string): Promise<T> {
  if (container.format !== 'kenelafia-encrypted-backup') {
    throw new Error('Unrecognized backup format.')
  }
  if (container.v !== 2) {
    throw new Error(`Unsupported backup container version (${(container as { v: unknown }).v}).`)
  }
  // Passphrase wrap (raw) then recovery wrap (normalised) — one field accepts either.
  const dek =
    (await unwrapDek(container.wraps.passphrase, secret)) ??
    (await unwrapDek(container.wraps.recovery, normalizeRecoveryKey(secret)))
  if (!dek) throw new BackupDecryptError()
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(container.cipher.iv) as BufferSource },
      dek,
      fromB64(container.ciphertext) as BufferSource,
    )
    return JSON.parse(new TextDecoder().decode(plaintext)) as T
  } catch {
    throw new BackupDecryptError()
  }
}
