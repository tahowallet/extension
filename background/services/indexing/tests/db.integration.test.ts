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

    it("pages an account's activities newest first from a cursor", async () => {
      await db.putActivities([
        stored({ hash: "0x1", position: [100, 3] }),
        stored({ hash: "0x2", position: [100, 5] }),
        stored({ hash: "0x3", position: [90, 0] }),
        stored({ hash: "0x4", position: [110, 0], chainID: "10" }),
        stored({ hash: "0x5", position: [120, 0], address: "0xb" }),
      ])

      const hashes = (page: StoredActivity[]) => page.map(({ hash }) => hash)
      const first = await db.getActivityPage("0xa", "1", undefined, 2)
      expect(hashes(first)).toEqual(["0x2", "0x1"])
      expect(hashes(await db.getActivityPage("0xa", "1", first[1], 2))).toEqual(
        ["0x3"],
      )
    })

    it("deletes an account's activities", async () => {
      await db.putActivities([stored(), stored({ address: "0xb" })])
      await db.deleteActivitiesFor("0xa")

      expect(await db.getStoredActivity("0xa", "1", "0x1")).toBeUndefined()
      expect(await db.getStoredActivity("0xb", "1", "0x1")).toBeDefined()
    })
  })
})
