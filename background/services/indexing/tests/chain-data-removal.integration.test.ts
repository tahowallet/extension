import { IDBFactory } from "fake-indexeddb"
import { ETHEREUM, HOUR } from "../../../constants"
import type { EVMNetwork } from "../../../networks"
import type { FullAssetID } from "../../../redux-slices/utils/asset-utils"
import { createSmartContractAsset } from "../../../tests/factories"
import { IndexingDatabase, getOrCreateDb } from "../db"
import { balanceSeriesKeyFor } from "../history/records"

const ADDRESS = "0x208e94d5661a73360d9387d3ca169e5c130090cd"

const FORK: EVMNetwork = {
  ...ETHEREUM,
  name: "Tenderly Mainnet Fork",
  chainID: "73571",
}

describe("IndexingDatabase chain data removal", () => {
  let db: IndexingDatabase

  /** Tracks a token and stores custom metadata for another, on a chain. */
  const storeTokensFor = async (network: EVMNetwork) => {
    await db.addAssetToTrack(createSmartContractAsset({ homeNetwork: network }))
    await db.addOrUpdateCustomAsset(
      createSmartContractAsset({ homeNetwork: network }),
    )
  }

  /**
   * Stores a balance series, a price series, and balance, transfer and price
   * backfill states for a chain's base asset.
   */
  const storeHistoryFor = async ({ chainID }: EVMNetwork) => {
    const assetID: FullAssetID = `${chainID}/base`
    const time = Date.now() - HOUR
    await db.addBalanceMeasurements([
      {
        key: balanceSeriesKeyFor(ADDRESS, assetID),
        address: ADDRESS,
        chainID,
        assetID,
        symbol: "ETH",
        trusted: true,
        retrievedAt: time,
        value: 1,
        origin: "live",
      },
    ])
    await db.savePriceMeasurements([
      { assetID, symbol: "ETH", time, value: 1, origin: "live" },
    ])
    await db.putBackfillState({ key: `balances:${chainID}`, floor: time })
    await db.putBackfillState({
      key: `transfers:${chainID}:${ADDRESS}`,
      floor: time,
    })
    await db.putBackfillState({ key: `price:${assetID}`, floor: time })
  }

  beforeEach(async () => {
    // oxlint-disable-next-line no-global-assign
    indexedDB = new IDBFactory()
    db = await getOrCreateDb()
    await storeTokensFor(ETHEREUM)
    await storeTokensFor(FORK)
  })

  afterEach(() => db.close())

  it("finds the chains it keeps tokens for", async () => {
    expect(await db.getChainIDsWithData()).toEqual(
      new Set([ETHEREUM.chainID, FORK.chainID]),
    )
  })

  it("finds the chains it keeps only history for", async () => {
    const other = { ...FORK, chainID: "73572" }
    await storeHistoryFor(other)

    expect(await db.getChainIDsWithData()).toEqual(
      new Set([ETHEREUM.chainID, FORK.chainID, other.chainID]),
    )
  })

  it("removes a chain's tokens and leaves other chains alone", async () => {
    expect(await db.removeChainData(FORK.chainID)).toBe(2)

    expect(await db.getChainIDsWithData()).toEqual(new Set([ETHEREUM.chainID]))
    expect(
      (await db.getAssetsToTrack()).map(({ homeNetwork }) => homeNetwork),
    ).toEqual([ETHEREUM])
    expect(
      (await db.getAllCustomAssets()).map(({ homeNetwork }) => homeNetwork),
    ).toEqual([ETHEREUM])
  })

  it("removes a chain's history and leaves other chains alone", async () => {
    await storeHistoryFor(ETHEREUM)
    await storeHistoryFor(FORK)

    // Two token rows, two series and three backfill states.
    expect(await db.removeChainData(FORK.chainID)).toBe(7)

    expect(await db.getChainIDsWithData()).toEqual(new Set([ETHEREUM.chainID]))
    expect(
      (await db.getBalanceSeries([ADDRESS])).map(({ chainID }) => chainID),
    ).toEqual([ETHEREUM.chainID])
    expect([
      ...(
        await db.getPriceSeries([
          `${ETHEREUM.chainID}/base`,
          `${FORK.chainID}/base`,
        ])
      ).keys(),
    ]).toEqual([`${ETHEREUM.chainID}/base`])
    expect(await db.getBackfillState(`balances:${FORK.chainID}`)).toEqual({
      key: `balances:${FORK.chainID}`,
    })
    expect(
      await db.getBackfillState(`transfers:${FORK.chainID}:${ADDRESS}`),
    ).toEqual({ key: `transfers:${FORK.chainID}:${ADDRESS}` })
    expect(await db.getBackfillState(`price:${FORK.chainID}/base`)).toEqual({
      key: `price:${FORK.chainID}/base`,
    })
    expect(
      (await db.getBackfillState(`balances:${ETHEREUM.chainID}`)).floor,
    ).toBeDefined()

    // Writes after the removal start the chain's series afresh.
    await storeHistoryFor(FORK)
    expect(
      (await db.getBalanceSeries([ADDRESS])).map(({ chainID }) => chainID),
    ).toEqual([ETHEREUM.chainID, FORK.chainID])
  })
})
