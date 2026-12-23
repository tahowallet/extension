import { v4 as uuidv4 } from "uuid"

import logger from "./logger"

export enum AnalyticsEvent {
  NEW_INSTALL = "New install",
  UI_SHOWN = "UI shown",
  ACCOUNT_NAME_EDITED = "Account Name Edited",
  ANALYTICS_TOGGLED = "Analytics Toggled",
  DEFAULT_WALLET_TOGGLED = "Default Wallet Toggled",
  TRANSACTION_SIGNED = "Transaction Signed",
  DATA_SIGNED = "Data Signed",
  SIGNATURE_FAILED = "Signature Failed",
  NEW_ACCOUNT_TO_TRACK = "Address added to tracking on network",
  CUSTOM_CHAIN_ADDED = "Custom chain added",
  DAPP_CONNECTED = "Dapp Connected",
  VAULT_MIGRATION = "Migrate to newer vault version",
  VAULT_MIGRATION_FAILED = "Vault version migration failed",
  DATA_DELETION_REQUESTED = "Data deletion requested",
  // Campaign events
  CAMPAIGN_MEZO_NFT_ELIGIBLE_BANNER = "in_wallet-claim_sats",
  CAMPAIGN_MEZO_NFT_BORROW_BANNER = "in_wallet-borrow_musd",
  CAMPAIGN_MEZO_NFT_CLAIM_NFT_BANNER = "in_wallet-visit_store",
  // Aggregate performance counters flushed periodically from the chain
  // provider layer. Payload shape is defined by PerformanceMetricsSnapshot.
  PERFORMANCE_METRICS_FLUSH = "Performance Metrics Flush",
  // The background's event loop went longer than STALL_THRESHOLD_MS without
  // a turn. Sent once per STALL_REPORT_INTERVAL_MS window that had stalls,
  // summarizing them and the work that was running during them.
  BACKGROUND_STALLED = "Background Stalled",
}

export enum OneTimeAnalyticsEvent {
  ONBOARDING_STARTED = "Onboarding Started",
  ONBOARDING_FINISHED = "Onboarding Finished",
  CHAIN_ADDED = "Chain Added",
}

export const isOneTimeAnalyticsEvent = (
  eventName: string,
): eventName is OneTimeAnalyticsEvent =>
  Object.values<string>(OneTimeAnalyticsEvent).includes(eventName)

export const POSTHOG_URL =
  process.env.POSTHOG_URL ?? "https://app.posthog.com/capture/"

// Destructuring doesn't work with env variables. process.nev is `MISSING ENV VAR` in that case
// oxlint-disable-next-line prefer-destructuring
export const USE_ANALYTICS_SOURCE = process.env.USE_ANALYTICS_SOURCE

export function shouldSendPosthogEvents(): boolean {
  return !!process.env.POSTHOG_API_KEY
}

export function createPosthogPayload(
  personUUID: string,
  eventName: string,
  payload?: Record<string, unknown>,
): string {
  return JSON.stringify({
    // See posthog Data model: https://posthog.com/docs/how-posthog-works/data-model
    // ID of the event
    uuid: uuidv4(),
    // The unique or anonymous id of the user that triggered the event.
    distinct_id: personUUID,
    // api key
    api_key: process.env.POSTHOG_API_KEY,
    // name of the event
    event: eventName,
    // Let's include a timestamp just to be sure. Optional.
    timestamp: new Date().toISOString(),
    properties: {
      // $lib property name is a convention used by posthog to send in the source property.
      // We want to separate events based on which context/phase/source they originate from
      // The intended context/phase/source at the moment of writing: DEV, BETA, PROD
      // This can be overwritten in .env so devs can check their events during dev
      $lib: USE_ANALYTICS_SOURCE,
      // properties[$current_url] is a convention used by posthog
      // Let's store the URL so we can differentiate between the sources later on.
      $current_url:
        typeof window !== "undefined" ? window.location.href : "service-worker",
      // Let's also send in anything that we might send with the event. Eg time
      ...payload,
    },
  })
}

export function sendPosthogEvent(
  personUUID: string,
  eventName: string,
  payload?: Record<string, unknown>,
): void {
  try {
    if (shouldSendPosthogEvents()) {
      // fetchJson works only with GET requests
      fetch(POSTHOG_URL, {
        method: "POST",
        body: createPosthogPayload(personUUID, eventName, payload),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      })
    }
  } catch (e) {
    logger.debug("Sending analytics event failed with error: ", e)
  }
}

/**
 * Sends a deletion request event for personUUID to PostHog's capture
 * endpoint, and throws when PostHog returns an error status. Deleting a
 * person through PostHog's API needs a personal API key, and a key in a
 * public build is readable by anyone, so the deletion itself runs outside
 * the extension.
 */
export async function requestPersonDeletion(personUUID: string): Promise<void> {
  if (!shouldSendPosthogEvents()) {
    throw new Error("PostHog is not configured in this build.")
  }

  const response = await fetch(POSTHOG_URL, {
    method: "POST",
    body: createPosthogPayload(
      personUUID,
      AnalyticsEvent.DATA_DELETION_REQUESTED,
    ),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  })

  if (!response.ok) {
    throw new Error(
      `PostHog returned ${response.status} for the deletion request.`,
    )
  }
}
