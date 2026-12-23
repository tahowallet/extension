import argon2 from "argon2-browser"
/**
 * An encrypted vault which can be safely serialized and stored.
 */
export type EncryptedVault = {
  // a base-64 encoded salt, required for decryption
  salt: string
  // a base-64 encoded AES-GCM init vector, required for decryption
  initializationVector: string
  // base-64 encoded ciphertext holding the vault contents
  cipherText: string
}

export enum VaultVersion {
  PBKDF2 = 1,
  /** Argon2d with argon2-browser's defaults: 1 pass over 1 MiB. */
  Argon2 = 2,
  /** Argon2id with ARGON2ID_PARAMETERS. */
  Argon2id = 3,
}

/** The vault version that new vaults use and older ones migrate to. */
export const LATEST_VAULT_VERSION = VaultVersion.Argon2id

/**
 * One of the minimum Argon2id settings in OWASP's Password Storage Cheat
 * Sheet: 19 MiB of memory, 2 passes, 1 lane. The settings there give equal
 * protection and differ in how they trade memory for time; this one keeps an
 * unlock under a second on older phones, which run Chromium browsers that
 * install the extension.
 */
const ARGON2ID_PARAMETERS = {
  type: argon2.ArgonType.Argon2id,
  mem: 19 * 1024,
  time: 2,
  parallelism: 1,
}

/*
 * A key with a salt that can be combined with a password to re-derive the key.
 *
 * Useful for caching non-extractable `CryptoKey`s rather than requiring keeping
 * a plaintext password lying around.
 */
export type SaltedKey = {
  salt: string
  key: CryptoKey
}

function bufferToBase64(array: Uint8Array | ArrayBuffer): string {
  // Wrapping an ArrayBuffer in a Uint8Array creates a view, not a copy.
  return (
    array instanceof ArrayBuffer ? new Uint8Array(array) : array
  ).toBase64()
}

function base64ToBuffer(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.fromBase64(s)
}

/**
 * WebCrypto only accepts byte arrays backed by a plain ArrayBuffer, which
 * Uint8Array's default typing doesn't guarantee. Checks it at runtime rather
 * than asserting it, without copying.
 */
function isArrayBufferBacked(
  bytes: Uint8Array,
): bytes is Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
}

async function generateSalt(): Promise<string> {
  const saltBuffer = crypto.getRandomValues(new Uint8Array(64))
  return bufferToBase64(saltBuffer)
}

/**
 * Throw an error if global.crypto isn't available. We don't want to fall back
 * to polyfills.
 */
function requireCryptoGlobal(message?: string) {
  if (global.crypto === undefined) {
    throw new Error(
      `${
        message || "Taho"
      } requires WebCrypto API support — is this being run in a modern browser?`,
    )
  }
}

/**
 * Derive a WebCrypto symmetric key from a password and optional salt.
 *
 * @param password A user-supplied password. Without this value
 * @param salt A random salt used in the initial key derivation, if there has
 *        been one before. If no salt is provided, a random salt will be
 *        generated.
 *
 *        Note that the symmetric key, alone, or the salt *and* the password,
 *        together, must be retained to decrypt anything encrypted by the
 *        returned key. While the salt isn't secret key material, losing it
 *        could jeopardize access to user data (and therefore, funds).
 * @returns a salted symmetric key suitable for encrypting and decrypting
 *          material using AES GCM mode, as well as the salt required to derive
 *          the key again later.
 */
export async function deprecatedDerivePbkdf2KeyFromPassword(
  password: string,
  existingSalt?: string,
): Promise<SaltedKey> {
  const { crypto } = global

  const salt = existingSalt || (await generateSalt())

  const encoder = new TextEncoder()

  const derivationKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  )

  const key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: encoder.encode(salt),
      iterations: 1000000,
      hash: "SHA-256",
    },
    derivationKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )

  return {
    key,
    salt,
  }
}

async function deriveArgon2Key(
  password: string,
  salt: string,
  parameters: Partial<
    Pick<
      argon2.Argon2BrowserHashOptions,
      "type" | "mem" | "time" | "parallelism"
    >
  >,
): Promise<SaltedKey> {
  const { crypto } = global

  const { hash } = await argon2.hash({
    ...parameters,
    pass: password,
    salt,
    hashLen: 32,
  })

  // argon2-browser returns a freshly allocated array, but types it loosely.
  if (!isArrayBufferBacked(hash)) {
    throw new Error("Argon2 returned a hash that WebCrypto can't import.")
  }

  const key = await crypto.subtle.importKey(
    "raw",
    hash,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )

  return {
    key,
    salt,
  }
}

/**
 * Derives a key for a version 2 vault, which used argon2-browser's default
 * settings. Kept to decrypt those vaults during migration.
 */
export async function deprecatedDeriveArgon2dKeyFromPassword(
  password: string,
  existingSalt?: string,
): Promise<SaltedKey> {
  return deriveArgon2Key(password, existingSalt || (await generateSalt()), {})
}

export async function deriveArgon2idKeyFromPassword(
  password: string,
  existingSalt?: string,
): Promise<SaltedKey> {
  return deriveArgon2Key(
    password,
    existingSalt || (await generateSalt()),
    ARGON2ID_PARAMETERS,
  )
}

export async function deriveSymmetricKeyFromPassword(
  version: VaultVersion,
  password: string,
  existingSalt?: string,
): Promise<SaltedKey> {
  switch (version) {
    case VaultVersion.PBKDF2:
      return deprecatedDerivePbkdf2KeyFromPassword(password, existingSalt)
    case VaultVersion.Argon2:
      return deprecatedDeriveArgon2dKeyFromPassword(password, existingSalt)
    case VaultVersion.Argon2id:
      return deriveArgon2idKeyFromPassword(password, existingSalt)
    default:
      throw new Error(`Unsupported vault version: ${version}`)
  }
}
/**
 * Encrypt a JSON-serializable object with a supplied password using AES GCM
 * mode.
 *
 * @param vault Any JSON-serializable object that should be encrypted.
 * @param password A user-supplied password to encrypt the object, or a cached
 *        salted key
 * @returns the ciphertext and all non-password material required for later
 *          decryption, including the salt and AES initialization vector.
 */
export async function encryptVault<V>(vaultData: {
  vault: V
  passwordOrSaltedKey: string | SaltedKey
  version: VaultVersion
}): Promise<EncryptedVault> {
  requireCryptoGlobal("Encrypting a vault")
  const { crypto } = global
  const { vault, passwordOrSaltedKey, version } = vaultData

  const { key, salt } =
    typeof passwordOrSaltedKey === "string"
      ? await deriveSymmetricKeyFromPassword(version, passwordOrSaltedKey)
      : passwordOrSaltedKey

  const encoder = new TextEncoder()

  const initializationVector = crypto.getRandomValues(new Uint8Array(16))

  const encodedPlaintext = encoder.encode(JSON.stringify(vault))

  const cipherText = await crypto.subtle.encrypt(
    // note we use GCM mode to get authentication guarantees / tamper
    // resistance
    { name: "AES-GCM", iv: initializationVector },
    key,
    encodedPlaintext,
  )

  return {
    salt,
    initializationVector: bufferToBase64(initializationVector),
    cipherText: bufferToBase64(cipherText),
  }
}

/**
 * Given an encrypted vault, including ciphertext, salt, and AES initialization
 * vector, and the correct password, decrypt the vault.
 *
 * Vaults that were tampered with won't be decrypted, as enforced by the
 * authentication scheme included with AES GCM mode, and will instead throw.
 *
 * @param vault an encrypted vault, including salt, initialization vector, and
 *        ciphertext, as produced by `encryptVault`.
 * @param password A user-supplied password to decrypt the vault, or a cached
 *        salted key
 * @returns the decrypted object, serialized and deserialized via JSON. For
 *          most objects `decryptVault(encryptVault(o, password), password)`
 *          should deeply equal `o`.
 */
export async function decryptVault<V>(vaultData: {
  vault: EncryptedVault
  passwordOrSaltedKey: string | SaltedKey
  version: VaultVersion
}): Promise<V> {
  const { vault, passwordOrSaltedKey } = vaultData
  requireCryptoGlobal("Decrypting a vault")
  const { crypto } = global

  const { initializationVector, salt, cipherText } = vault

  const { key } =
    typeof passwordOrSaltedKey === "string"
      ? await deriveSymmetricKeyFromPassword(
          vaultData.version,
          passwordOrSaltedKey,
          salt,
        )
      : passwordOrSaltedKey

  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBuffer(initializationVector) },
    key,
    base64ToBuffer(cipherText),
  )

  return JSON.parse(new TextDecoder().decode(plaintext))
}
