import Dexie from "dexie"
import { OneTimeAnalyticsEvent } from "../../lib/posthog"
import type { SavedPerformanceMetrics } from "../../lib/performance-metrics"

export interface AnalyticsUUID {
  uuid: string
}

/** A stall reporting window as it's saved, with plain objects for maps. */
export type SavedStallWindow = {
  count: number
  longestMs: number
  totalMs: number
  since: number
  durations: { under250Ms: number; under1000Ms: number; over1000Ms: number }
  untracked: number
  during: Record<string, number>
}

/**
 * The performance metrics collected since they were last reported, saved so
 * they outlive the service worker until the next daily report.
 */
export type PendingPerformanceMetrics = {
  performanceMetrics: SavedPerformanceMetrics
  stalls?: SavedStallWindow
}

/** The key the one pending performance metrics record is saved under. */
const PENDING_PERFORMANCE_METRICS_KEY = "background"

export class AnalyticsDatabase extends Dexie {
  private analyticsUUID!: Dexie.Table<AnalyticsUUID, number>

  private oneTimeEvent!: Dexie.Table<{ name: string }, number>

  private pendingPerformanceMetrics!: Dexie.Table<
    PendingPerformanceMetrics & { key: string },
    string
  >

  constructor() {
    super("tally/analytics")

    this.version(1).stores({
      // Let's use an incremental id. If we need to change the UUID
      // for any reason the migration will be trivial.
      // Note: we are using outbound primary index here, which means
      // that the id property won't be included in the stored object.
      // https://dexie.org/docs/inbound#example-of-outbound-primary-key
      analyticsUUID: "++,uuid",
    })

    this.version(2).stores({
      oneTimeEvent: "++,name",
    })

    this.version(3).upgrade(async (tx) => {
      await tx.table("oneTimeEvent").add({
        name: OneTimeAnalyticsEvent.ONBOARDING_STARTED,
      })
      await tx.table("oneTimeEvent").add({
        name: OneTimeAnalyticsEvent.ONBOARDING_FINISHED,
      })
    })

    this.version(4).stores({
      pendingPerformanceMetrics: "&key",
    })
  }

  async getAnalyticsUUID(): Promise<string | undefined> {
    return (await this.analyticsUUID.reverse().first())?.uuid
  }

  async setAnalyticsUUID(uuid: string): Promise<void> {
    await this.analyticsUUID.add({ uuid })
  }

  async oneTimeEventExists(name: string): Promise<boolean> {
    return (await this.oneTimeEvent.where("name").equals(name).count()) > 0
  }

  async setOneTimeEvent(name: string): Promise<void> {
    await this.oneTimeEvent.add({ name })
  }

  /** Returns the performance metrics saved since the last report, if any. */
  async getPendingPerformanceMetrics(): Promise<
    PendingPerformanceMetrics | undefined
  > {
    const record = await this.pendingPerformanceMetrics.get(
      PENDING_PERFORMANCE_METRICS_KEY,
    )
    if (record === undefined) return undefined
    const { key: _key, ...pending } = record
    return pending
  }

  /**
   * Saves the performance metrics collected since the last report, replacing
   * any saved before.
   *
   * @param pending The performance metrics collected so far.
   */
  async setPendingPerformanceMetrics(
    pending: PendingPerformanceMetrics,
  ): Promise<void> {
    await this.pendingPerformanceMetrics.put({
      ...pending,
      key: PENDING_PERFORMANCE_METRICS_KEY,
    })
  }
}
export async function getOrCreateDB(): Promise<AnalyticsDatabase> {
  return new AnalyticsDatabase()
}
