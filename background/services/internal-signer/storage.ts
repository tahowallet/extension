import browser from "webextension-polyfill"

import {
  EncryptedVault,
  LATEST_VAULT_VERSION,
  SaltedKey,
  VaultVersion,
  decryptVault,
  deriveSymmetricKeyFromPassword,
  encryptVault,
} from "./encryption"
import type { UNIXTime } from "../../types"
import logger from "../../lib/logger"

export type SerializedEncryptedVault = {
  timeSaved: UNIXTime
  vault: EncryptedVault
}

type SerializedEncryptedVaults = {
  version: VaultVersion
  vaults: SerializedEncryptedVault[]
}

/**
 * Retrieve all serialized encrypted vaults from extension storage.
 *
 * @returns a schema version and array of serialized vaults
 */
export async function getEncryptedVaults(): Promise<SerializedEncryptedVaults> {
  const data = await browser.storage.local.get("tallyVaults")
  if (!("tallyVaults" in data) || typeof data.tallyVaults !== "object") {
    return {
      version: LATEST_VAULT_VERSION,
      vaults: [],
    }
  }
  const { tallyVaults } = data as { tallyVaults: Record<string, unknown> }
  if (
    "version" in tallyVaults &&
    "vaults" in tallyVaults &&
    Object.values(VaultVersion).includes(tallyVaults.version as VaultVersion) &&
    Array.isArray(tallyVaults.vaults)
  ) {
    return tallyVaults as SerializedEncryptedVaults
  }
  throw new Error("Encrypted vaults are using an unknown serialization format")
}

function equalVaults(vault1: EncryptedVault, vault2: EncryptedVault): boolean {
  if (vault1.salt !== vault2.salt) {
    return false
  }
  if (vault1.initializationVector !== vault2.initializationVector) {
    return false
  }
  if (vault1.cipherText !== vault2.cipherText) {
    return false
  }
  return true
}

/**
 * Write an encryptedVault to extension storage if and only if it's different
 * than the most recently saved vault.
 *
 * @param encryptedVault - an encrypted keyring vault
 */
export async function writeLatestEncryptedVault(
  encryptedVault: EncryptedVault,
): Promise<void> {
  const serializedVaults = await getEncryptedVaults()
  const vaults = [...serializedVaults.vaults]
  const currentLatest = vaults.reduce<SerializedEncryptedVault | null>(
    (newestVault, nextVault) =>
      newestVault && newestVault.timeSaved > nextVault.timeSaved
        ? newestVault
        : nextVault,
    null,
  )
  const oldVault = currentLatest && currentLatest.vault
  // if there's been a change, persist the vault
  if (!oldVault || !equalVaults(oldVault, encryptedVault)) {
    await browser.storage.local.set({
      tallyVaults: {
        ...serializedVaults,
        vaults: [
          ...serializedVaults.vaults,
          {
            timeSaved: Date.now(),
            vault: encryptedVault,
          },
        ],
      },
    })
  }
}

/**
 * Re-encrypts every stored vault with the latest vault version's key
 * derivation, and stores the result only if every vault decrypts to the same
 * contents under the new key. Vaults that share a salt share a key, so each
 * key is derived once per salt.
 */
export async function migrateVaultsToLatestVersion(password: string): Promise<
  | {
      encryptedData: SerializedEncryptedVaults
      migrated: true
    }
  | {
      encryptedData: SerializedEncryptedVaults
      migrated: false
      errorMessage?: string
    }
> {
  const serializedVaults = await getEncryptedVaults()
  if (serializedVaults.version === LATEST_VAULT_VERSION) {
    return { encryptedData: serializedVaults, migrated: false }
  }

  const { vaults, version: oldVersion } = serializedVaults
  const keysBySalt = new Map<string, { oldKey: SaltedKey; newKey: SaltedKey }>()

  try {
    const newVaults: SerializedEncryptedVault[] = []

    // One vault at a time, so at most one key derivation holds its memory.
    // oxlint-disable-next-line no-await-in-loop
    for (const { vault, timeSaved } of vaults) {
      let keys = keysBySalt.get(vault.salt)
      if (keys === undefined) {
        keys = {
          // oxlint-disable-next-line no-await-in-loop
          oldKey: await deriveSymmetricKeyFromPassword(
            oldVersion,
            password,
            vault.salt,
          ),
          // oxlint-disable-next-line no-await-in-loop
          newKey: await deriveSymmetricKeyFromPassword(
            LATEST_VAULT_VERSION,
            password,
            vault.salt,
          ),
        }
        keysBySalt.set(vault.salt, keys)
      }

      // oxlint-disable-next-line no-await-in-loop
      const decryptedVault = await decryptVault({
        version: oldVersion,
        vault,
        passwordOrSaltedKey: keys.oldKey,
      })
      // oxlint-disable-next-line no-await-in-loop
      const newEncryptedVault = await encryptVault({
        version: LATEST_VAULT_VERSION,
        vault: decryptedVault,
        passwordOrSaltedKey: keys.newKey,
      })

      // Decrypt the new vault to make sure it holds the same contents.
      // oxlint-disable-next-line no-await-in-loop
      const newDecryptedVault = await decryptVault({
        version: LATEST_VAULT_VERSION,
        vault: newEncryptedVault,
        passwordOrSaltedKey: keys.newKey,
      })

      if (
        JSON.stringify(newDecryptedVault) !== JSON.stringify(decryptedVault)
      ) {
        throw new Error(
          `Failed to migrate vaults to version ${LATEST_VAULT_VERSION}. Decrypted vaults do not match.`,
        )
      }

      newVaults.push({ timeSaved, vault: newEncryptedVault })
    }

    const newSerializedVaults = {
      version: LATEST_VAULT_VERSION,
      vaults: newVaults,
    }

    await browser.storage.local.set({
      tallyVaults: newSerializedVaults,
    })

    return { encryptedData: newSerializedVaults, migrated: true }
  } catch (error) {
    logger.error(
      `Failed to migrate vaults from version ${oldVersion} to ${LATEST_VAULT_VERSION}`,
      error,
    )
    return {
      encryptedData: serializedVaults,
      migrated: false,
      errorMessage: String(error),
    }
  }
}
