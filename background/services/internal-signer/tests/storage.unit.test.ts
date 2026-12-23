import browser from "webextension-polyfill"
import {
  EncryptedVault,
  LATEST_VAULT_VERSION,
  VaultVersion,
  decryptVault,
  deriveSymmetricKeyFromPassword,
  encryptVault,
} from "../encryption"
import {
  getEncryptedVaults,
  migrateVaultsToLatestVersion,
  writeLatestEncryptedVault,
} from "../storage"

const mockedPassword = "password"
const mockedVault = { text: "secret" }

describe("Storage utils", () => {
  let vaultEncryptedWithPBKDF2: EncryptedVault
  let vaultEncryptedWithArgon2: EncryptedVault
  let vaultEncryptedWithArgon2id: EncryptedVault

  beforeAll(async () => {
    vaultEncryptedWithPBKDF2 = await encryptVault({
      vault: mockedVault,
      passwordOrSaltedKey: mockedPassword,
      version: VaultVersion.PBKDF2,
    })

    vaultEncryptedWithArgon2 = await encryptVault({
      vault: mockedVault,
      passwordOrSaltedKey: mockedPassword,
      version: VaultVersion.Argon2,
    })

    vaultEncryptedWithArgon2id = await encryptVault({
      vault: mockedVault,
      passwordOrSaltedKey: mockedPassword,
      version: VaultVersion.Argon2id,
    })
  })

  it("should be able to store and retrieve data encrypted with PBKDF2", async () => {
    await browser.storage.local.set({
      tallyVaults: {
        version: VaultVersion.PBKDF2,
        vaults: [],
      },
    })
    await writeLatestEncryptedVault(vaultEncryptedWithPBKDF2)

    const { vaults, version } = await getEncryptedVaults()

    expect(version).toEqual(VaultVersion.PBKDF2)
    expect(vaults.length).toEqual(1)
    expect(vaults[0].vault).toEqual(vaultEncryptedWithPBKDF2)
  })

  it("should be able to store and retrieve data encrypted with Argon2", async () => {
    await browser.storage.local.set({
      tallyVaults: {
        version: VaultVersion.Argon2,
        vaults: [],
      },
    })
    await writeLatestEncryptedVault(vaultEncryptedWithArgon2)

    const { vaults, version } = await getEncryptedVaults()

    expect(version).toEqual(VaultVersion.Argon2)
    expect(vaults.length).toEqual(1)
    expect(vaults[0].vault).toEqual(vaultEncryptedWithArgon2)
  })

  it.each([
    ["PBKDF2", VaultVersion.PBKDF2],
    ["Argon2d", VaultVersion.Argon2],
  ] as const)(
    "should migrate %s vaults to the latest version",
    async (_, oldVersion) => {
      await browser.storage.local.set({
        tallyVaults: {
          version: oldVersion,
          vaults: [],
        },
      })
      await writeLatestEncryptedVault(
        oldVersion === VaultVersion.PBKDF2
          ? vaultEncryptedWithPBKDF2
          : vaultEncryptedWithArgon2,
      )

      const {
        encryptedData: { vaults, version },
        migrated,
      } = await migrateVaultsToLatestVersion(mockedPassword)

      expect(migrated).toEqual(true)
      expect(version).toEqual(LATEST_VAULT_VERSION)
      expect(vaults.length).toEqual(1)

      const decryptedVault = await decryptVault({
        version: LATEST_VAULT_VERSION,
        vault: vaults[0].vault,
        passwordOrSaltedKey: mockedPassword,
      })
      expect(decryptedVault).toEqual(mockedVault)
      expect(await getEncryptedVaults()).toEqual({ version, vaults })
    },
  )

  it("should migrate every stored vault that shares a salt", async () => {
    const saltedKey = await deriveSymmetricKeyFromPassword(
      VaultVersion.Argon2,
      mockedPassword,
    )
    const olderContents = { text: "older" }
    await browser.storage.local.set({
      tallyVaults: {
        version: VaultVersion.Argon2,
        vaults: [
          {
            timeSaved: 1,
            vault: await encryptVault({
              vault: olderContents,
              passwordOrSaltedKey: saltedKey,
              version: VaultVersion.Argon2,
            }),
          },
          {
            timeSaved: 2,
            vault: await encryptVault({
              vault: mockedVault,
              passwordOrSaltedKey: saltedKey,
              version: VaultVersion.Argon2,
            }),
          },
        ],
      },
    })

    const {
      encryptedData: { vaults },
      migrated,
    } = await migrateVaultsToLatestVersion(mockedPassword)

    expect(migrated).toEqual(true)
    expect(vaults.map(({ timeSaved }) => timeSaved)).toEqual([1, 2])
    expect(
      await Promise.all(
        vaults.map(({ vault }) =>
          decryptVault({
            version: LATEST_VAULT_VERSION,
            vault,
            passwordOrSaltedKey: mockedPassword,
          }),
        ),
      ),
    ).toEqual([olderContents, mockedVault])
  })

  it("should not migrate vaults that already use the latest version", async () => {
    await browser.storage.local.set({
      tallyVaults: {
        version: LATEST_VAULT_VERSION,
        vaults: [],
      },
    })
    await writeLatestEncryptedVault(vaultEncryptedWithArgon2id)

    const {
      encryptedData: { vaults, version },
      ...migrationData
    } = await migrateVaultsToLatestVersion(mockedPassword)

    expect(migrationData.migrated).toEqual(false)
    expect(
      !migrationData.migrated && migrationData.errorMessage,
    ).toBeUndefined()
    expect(version).toEqual(LATEST_VAULT_VERSION)
    expect(vaults[0].vault).toEqual(vaultEncryptedWithArgon2id)
  })

  it("should leave stored vaults unchanged when the password is wrong", async () => {
    await browser.storage.local.set({
      tallyVaults: {
        version: VaultVersion.Argon2,
        vaults: [],
      },
    })
    await writeLatestEncryptedVault(vaultEncryptedWithArgon2)
    const before = await getEncryptedVaults()

    const migrationData = await migrateVaultsToLatestVersion("wrong password")

    expect(migrationData.migrated).toEqual(false)
    expect(await getEncryptedVaults()).toEqual(before)
  })

  it("should report migration errors in the return value", async () => {
    await browser.storage.local.set({
      tallyVaults: {
        version: VaultVersion.PBKDF2,
        vaults: [],
      },
    })
    await writeLatestEncryptedVault(vaultEncryptedWithPBKDF2)

    const migrationData = await migrateVaultsToLatestVersion("wrong password")

    expect(migrationData.migrated).toEqual(false)
    expect(
      !migrationData.migrated && migrationData.errorMessage,
    ).not.toBeUndefined()
    expect(
      !migrationData.migrated &&
        migrationData.errorMessage !== undefined &&
        migrationData.errorMessage.length,
    ).toBeGreaterThan(1)
  })
})
