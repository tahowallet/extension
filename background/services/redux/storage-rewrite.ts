import Dexie from "dexie"
import { v4 as uuidv4 } from "uuid"
import browser from "webextension-polyfill"

type StorageContents = Record<string, unknown>

type PendingRewrite = { id: string; contents: StorageContents }

/** The id of the last completed rewrite is stored under this key. */
export const COMPLETED_REWRITE_KEY = "lastStorageRewrite"

/**
 * Keeps a copy of what is being rewritten, in case the rewrite is interrupted
 * while storage is empty.
 */
class PendingRewriteDatabase extends Dexie {
  private pending!: Dexie.Table<PendingRewrite, string>

  constructor() {
    super("taho/storage-rewrite", { chromeTransactionDurability: "strict" })

    this.version(1).stores({ pending: "&id" })
  }

  async get(): Promise<PendingRewrite | undefined> {
    return this.pending.toCollection().first()
  }

  async save(rewrite: PendingRewrite): Promise<void> {
    await this.pending.put(rewrite)
  }

  async clear(): Promise<void> {
    await this.pending.clear()
  }
}

/**
 * Finishes an interrupted rewrite, if there is one. Run this before reading
 * extension storage.
 */
export async function finishInterruptedStorageRewrite(): Promise<void> {
  const db = new PendingRewriteDatabase()

  try {
    const pending = await db.get()
    if (pending === undefined) {
      return
    }

    const { [COMPLETED_REWRITE_KEY]: completed } =
      await browser.storage.local.get(COMPLETED_REWRITE_KEY)

    // If the rewrite completed, storage may have changed since. Leave it be.
    if (completed !== pending.id) {
      await browser.storage.local.clear()
      await browser.storage.local.set({
        ...pending.contents,
        [COMPLETED_REWRITE_KEY]: pending.id,
      })
    }

    await db.clear()
  } finally {
    db.close()
  }
}

/**
 * Replaces everything in extension storage with the given contents.
 *
 * Chromium can keep old values in its storage files long after they are
 * overwritten. Clearing storage deletes those files.
 */
export async function rewriteStorage(contents: StorageContents): Promise<void> {
  const db = new PendingRewriteDatabase()

  try {
    await db.save({ id: uuidv4(), contents })
  } finally {
    db.close()
  }

  await finishInterruptedStorageRewrite()
}
