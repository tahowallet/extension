import { IDBFactory } from "fake-indexeddb"
import { IndexingDatabase, getOrCreateDb } from "../db"
import type { StoredActivity } from "../../../redux-slices/utils/activities-utils"

describe("Indexing Database", () => {
  let db: IndexingDatabase

  beforeEach(async () => {
    db = await getOrCreateDb({ indexedDB: new IDBFactory() })
  })

  describe("activities", () => {
    const stored = (
      overrides: Partial<StoredActivity> = {},
    ): StoredActivity => ({
      address: "0xa",
      chainID: "1",
      hash: "0x1",
      position: [100, 3],
      version: 0,
      activity: {
        recipient: {},
        sender: {},
        from: "0xa",
        blockHeight: 100,
        value: "1",
        nonce: 0,
        hash: "0x1",
        blockHash: "0xb",
        assetSymbol: "ETH",
      },
      subannotations: [],
      ...overrides,
    })

    it("keeps an enriched activity, updating its status, over an unenriched one", async () => {
      await db.putActivities([
        stored({
          version: 1,
          activity: { ...stored().activity, type: "asset-transfer" },
        }),
      ])
      await db.putActivities([
        stored({ activity: { ...stored().activity, status: 0 } }),
      ])

      expect((await db.getStoredActivity("0xa", "1", "0x1"))?.activity).toEqual(
        expect.objectContaining({ type: "asset-transfer", status: 0 }),
      )
    })

    it("keeps a known position over one still to be looked up", async () => {
      await db.putActivities([stored()])
      await db.putActivities([
        stored({ position: [100, -1], needsTransactionIndex: 1 }),
      ])

      const activity = await db.getStoredActivity("0xa", "1", "0x1")
      expect(activity?.position).toEqual([100, 3])
      expect(activity?.needsTransactionIndex).toBeUndefined()
    })

    it("deletes an account's activities", async () => {
      await db.putActivities([stored(), stored({ address: "0xb" })])
      await db.deleteActivitiesFor("0xa")

      expect(await db.getStoredActivity("0xa", "1", "0x1")).toBeUndefined()
      expect(await db.getStoredActivity("0xb", "1", "0x1")).toBeDefined()
    })
  })
})
