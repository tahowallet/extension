import Dexie from "dexie"
import browser from "webextension-polyfill"
import { encodeJSON } from "../../../lib/utils"
import { REDUX_STATE_VERSION } from "../../../redux-slices/migrations"
import { readAndMigrateState } from "../store"
import {
  finishInterruptedStorageRewrite,
  rewriteStorage,
} from "../storage-rewrite"

// The polyfill memoizes its wrappers, so inject failures on the mock
// underneath.
const storageSetMock = chrome.storage.local.set as jest.Mock
const storageClearMock = chrome.storage.local.clear as jest.Mock

const vaults = { version: 2, vaults: ["encrypted"] }

describe("storage rewrite", () => {
  beforeEach(async () => {
    await Dexie.delete("taho/storage-rewrite")
    await browser.storage.local.clear()
    storageClearMock.mockClear()
  })

  it("replaces storage with the given contents", async () => {
    await browser.storage.local.set({ tallyVaults: vaults, state: "old" })

    await rewriteStorage({ tallyVaults: vaults, state: "new" })

    expect(storageClearMock).toHaveBeenCalledTimes(1)
    expect(await browser.storage.local.get(["tallyVaults", "state"])).toEqual({
      tallyVaults: vaults,
      state: "new",
    })
  })

  it("restores the contents when interrupted after clearing", async () => {
    await browser.storage.local.set({ tallyVaults: vaults, state: "old" })
    storageSetMock.mockImplementationOnce(() => {
      throw new Error("interrupted")
    })

    await expect(
      rewriteStorage({ tallyVaults: vaults, state: "new" }),
    ).rejects.toThrow("interrupted")
    expect(await browser.storage.local.get(null)).toEqual({})

    await finishInterruptedStorageRewrite()

    expect(await browser.storage.local.get(["tallyVaults", "state"])).toEqual({
      tallyVaults: vaults,
      state: "new",
    })
  })

  it("keeps later changes when interrupted after writing back", async () => {
    const realSet = storageSetMock.getMockImplementation()
    storageSetMock.mockImplementationOnce((...args: unknown[]) => {
      realSet?.(...args)
      throw new Error("interrupted")
    })

    await expect(rewriteStorage({ tallyVaults: vaults })).rejects.toThrow(
      "interrupted",
    )

    const laterVaults = { version: 2, vaults: ["encrypted", "another"] }
    await browser.storage.local.set({ tallyVaults: laterVaults })
    storageClearMock.mockClear()

    await finishInterruptedStorageRewrite()

    expect(storageClearMock).not.toHaveBeenCalled()
    expect(await browser.storage.local.get("tallyVaults")).toEqual({
      tallyVaults: laterVaults,
    })
  })

  it("does nothing without an interrupted rewrite", async () => {
    await browser.storage.local.set({ state: "untouched" })

    await finishInterruptedStorageRewrite()

    expect(storageClearMock).not.toHaveBeenCalled()
    expect(await browser.storage.local.get("state")).toEqual({
      state: "untouched",
    })
  })
})

describe("readAndMigrateState", () => {
  const originalEnv = { ...process.env }

  beforeEach(async () => {
    process.env.READ_REDUX_CACHE = "true"
    process.env.WRITE_REDUX_CACHE = "true"
    await Dexie.delete("taho/storage-rewrite")
    await browser.storage.local.clear()
    storageClearMock.mockClear()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it("rewrites storage that has not been rewritten", async () => {
    await browser.storage.local.set({
      tallyVaults: vaults,
      version: REDUX_STATE_VERSION,
      state: encodeJSON({
        internalSigner: {
          status: "locked",
          keyringToVerify: { id: "0x1", mnemonic: ["test", "junk"] },
        },
      }),
    })

    const state = await readAndMigrateState()

    expect(state.internalSigner).toEqual({ status: "locked" })
    expect(storageClearMock).toHaveBeenCalledTimes(1)

    const stored = await browser.storage.local.get(null)
    expect(stored.tallyVaults).toEqual(vaults)
    expect(stored.version).toBe(REDUX_STATE_VERSION)
    expect(stored.state).not.toContain("junk")
  })

  it("rewrites storage only once", async () => {
    await browser.storage.local.set({
      version: REDUX_STATE_VERSION,
      state: encodeJSON({ internalSigner: { status: "locked" } }),
    })

    await readAndMigrateState()
    await readAndMigrateState()

    expect(storageClearMock).toHaveBeenCalledTimes(1)
  })

  it("does not rewrite storage for a new install", async () => {
    await readAndMigrateState()

    await browser.storage.local.set({
      version: REDUX_STATE_VERSION,
      state: encodeJSON({ internalSigner: { status: "locked" } }),
    })
    await readAndMigrateState()

    expect(storageClearMock).not.toHaveBeenCalled()
  })
})
