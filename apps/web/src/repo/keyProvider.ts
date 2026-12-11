/**
 * Late binding between the session and the repository for encryption at rest.
 *
 * Repositories (`Repository`) are assembled at startup (`makeRepositories`), before login — and so
 * before the DEK exists. The provider is a stable reference injected once into repositories, then
 * fed by the session on login and cleared on logout, so read hydration and write sealing always
 * see the current DEK.
 *
 * The DEK lives in memory only (never persisted, see `keyvault.ts`). On an unencrypted workstation
 * (no vault) `getDek()` returns `undefined`, and sealed repositories refuse writes unless
 * `allowCleartextWrites` is set.
 */

/** Source of the session DEK for at-rest decryption. Read-only from the repository side. */
export interface KeyProvider {
  /** Current DEK, or `undefined` if locked (signed out) or on an unencrypted workstation. */
  getDek(): CryptoKey | undefined
}

/**
 * Mutable provider driven by the session lifecycle: `setDek` on login/enrollment/recovery, `clear`
 * on logout. A single instance is shared by all repositories in a runtime; the DEK never leaves
 * RAM.
 */
export class SessionKeyProvider implements KeyProvider {
  private dek: CryptoKey | undefined

  getDek(): CryptoKey | undefined {
    return this.dek
  }

  /** Sets (or clears, if `undefined`) the session DEK. Tracks authentication state. */
  setDek(dek: CryptoKey | undefined): void {
    this.dek = dek
  }

  /** Purges the DEK (logout): reads of sealed records will fail afterwards. */
  clear(): void {
    this.dek = undefined
  }
}
