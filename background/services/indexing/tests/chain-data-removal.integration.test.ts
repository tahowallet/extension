import { IDBFactory } from "fake-indexeddb"
import { ETHEREUM } from "../../../constants"
import type { EVMNetwork } from "../../../networks"
import { createSmartContractAsset } from "../../../tests/factories"
import { IndexingDatabase, getOrCreateDb } from "../db"
import type { StoredActivity } from "../../../redux-slices/utils/activities-utils"

const ACCOUNT = "0x1111111111111111111111111111111111111111"

const FORK: EVMNetwork = {
  ...ETHEREUM,
  name: "Tenderly Mainnet Fork",
  chainID: "73571",
}

describe("IndexingDatabase chain data removal", () => {
  let db: IndexingDatabase

  /**
   * Tracks a token, stores custom metadata for another and stores an
   * activity, on a chain.
   */
  const storeDataFor = async (network: EVMNetwork) => {
    await db.addAssetToTrack(createSmartContractAsset({ homeNetwork: network }))
    await db.addOrUpdateCustomAsset(
      createSmartContractAsset({ homeNetwork: network }),
    )
    await db.putActivities([
      {
        address: ACCOUNT,
        chainID: network.chainID,
        hash: "0x01",
        position: [1, 0],
        version: 0,
        activity: {} as StoredActivity["activity"],
        subannotations: [],
      },
    ])
  }

  beforeEach(async () => {
    // oxlint-disable-next-line no-global-assign
    indexedDB = new IDBFactory()
    db = await getOrCreateDb()
    await storeDataFor(ETHEREUM)
    await storeDataFor(FORK)
  })

  afterEach(() => db.close())

  it("finds the chains it keeps tokens or activity for", async () => {
    await db.putActivities([
      {
        address: ACCOUNT,
        chainID: "31612",
        hash: "0x02",
        position: [1, 0],
        version: 0,
        activity: {} as StoredActivity["activity"],
        subannotations: [],
      },
    ])

    expect(await db.getChainIDsWithData()).toEqual(
      new Set([ETHEREUM.chainID, FORK.chainID, "31612"]),
    )
  })

  it("removes a chain's tokens and activity and leaves other chains alone", async () => {
    expect(await db.removeChainData(FORK.chainID)).toBe(3)

    expect(await db.getChainIDsWithData()).toEqual(new Set([ETHEREUM.chainID]))
    expect(
      (await db.getAssetsToTrack()).map(({ homeNetwork }) => homeNetwork),
    ).toEqual([ETHEREUM])
    expect(
      (await db.getAllCustomAssets()).map(({ homeNetwork }) => homeNetwork),
    ).toEqual([ETHEREUM])
    expect(
      await db.getStoredActivity(ACCOUNT, FORK.chainID, "0x01"),
    ).toBeUndefined()
    expect(
      await db.getStoredActivity(ACCOUNT, ETHEREUM.chainID, "0x01"),
    ).toBeDefined()
  })
})
