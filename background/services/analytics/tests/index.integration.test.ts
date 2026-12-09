// We use the classInstance["privateMethodOrVariableName"] to access private properties in a type safe way
// without redefining the types. This is a typescript shortcoming that we can't easily redefine class member visibility.
// https://github.com/microsoft/TypeScript/issues/22677
// POC https://www.typescriptlang.org/play?#code/MYGwhgzhAEBiD29oG8BQ0PWPAdhALgE4Cuw+8hAFAA6ECWAbmPgKbRgBc0B9OA5gBpotRszYAjLjmIBbcS0IBKFAF9Ua1CBb5oAM0TQAvNBwsA7nESUARGHHBrQgIwAmAMyLU2PPC0A6EHg+Sn14AG1bawBdZQB6WOgAeQBpVHisXAhfFgCgkMQIgH0waLiEgFEAJUrEyrSE0IiSqKNoAFZodKqayqA
/* oxlint-disable typescript/dot-notation */

import {
  afterAll,
  afterEach,
  describe,
  beforeAll,
  beforeEach,
  it,
  expect,
  jest,
} from "bun:test"
import browser from "webextension-polyfill"
import AnalyticsService, {
  PERFORMANCE_METRICS_REPORT_INTERVAL_MINUTES,
} from ".."
import { createAnalyticsService } from "../../../tests/factories"
import PreferenceService from "../../preferences"
import * as posthog from "../../../lib/posthog"
import {
  recordRequestSent,
  recordRequestSucceeded,
  resetForTests as resetPerformanceMetricsForTests,
} from "../../../lib/performance-metrics"

const { AnalyticsEvent } = posthog

/** How long, in ms, a performance metrics report window lasts. */
const REPORT_INTERVAL_MS =
  PERFORMANCE_METRICS_REPORT_INTERVAL_MINUTES * 60 * 1000

describe("AnalyticsService", () => {
  let analyticsService: AnalyticsService
  let preferenceService: PreferenceService

  const originalFetch = global.fetch
  const originalPosthogApiKey = process.env.POSTHOG_API_KEY

  beforeAll(() => {
    global.fetch = jest.fn() as unknown as typeof fetch
    // We need this set otherwise the posthog lib won't send the events
    process.env.POSTHOG_API_KEY = "hey hey hey"
  })
  afterAll(() => {
    global.fetch = originalFetch
    if (originalPosthogApiKey === undefined) {
      delete process.env.POSTHOG_API_KEY
    } else {
      process.env.POSTHOG_API_KEY = originalPosthogApiKey
    }
  })
  beforeEach(async () => {
    jest.clearAllMocks()

    analyticsService = await createAnalyticsService()
    preferenceService = analyticsService["preferenceService"]
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })
  describe("the setup starts with the proper environment setup", () => {
    it("PreferenceService should be initialized with isEnabled off and hasDefaultOnBeenTurnedOn off by default", async () => {
      jest.spyOn(preferenceService, "getAnalyticsPreferences")

      expect(await preferenceService.getAnalyticsPreferences()).toEqual({
        isEnabled: false,
        hasDefaultOnBeenTurnedOn: false,
      })

      expect(preferenceService.getAnalyticsPreferences).toBeCalled()
    })
  })
  describe("when the feature is released (feature flags are on, but settings is still off)", () => {
    beforeEach(async () => {
      jest.spyOn(analyticsService["db"], "setAnalyticsUUID")
      jest.spyOn(analyticsService.emitter, "emit")
      jest.spyOn(preferenceService, "updateAnalyticsPreferences")
      jest.spyOn(preferenceService.emitter, "emit")
      jest.spyOn(posthog, "sendPosthogEvent")

      await analyticsService.startService()
    })

    it("should change isEnabled and hasDefaultOnBeenTurnedOn to true in PreferenceService", async () => {
      // The default off value for analytics settings in PreferenceService has a test in the environment setup describe
      expect(await preferenceService.getAnalyticsPreferences()).toEqual({
        isEnabled: true,
        hasDefaultOnBeenTurnedOn: true,
      })
      expect(preferenceService.updateAnalyticsPreferences).toBeCalledTimes(1)
    })
    it("should emit enableDefaultOn and settings update event to notify UI", async () => {
      expect(analyticsService.emitter.emit).toBeCalledTimes(2)
      expect(analyticsService.emitter.emit).toHaveBeenCalledWith(
        "enableDefaultOn",
        undefined,
      )
      expect(analyticsService.emitter.emit).toHaveBeenCalledWith(
        "serviceStarted",
        undefined,
      )

      expect(preferenceService.emitter.emit).toBeCalledTimes(1)
      expect(preferenceService.emitter.emit).toBeCalledWith(
        "updateAnalyticsPreferences",
        {
          isEnabled: true,
          hasDefaultOnBeenTurnedOn: true,
        },
      )
      expect(preferenceService.updateAnalyticsPreferences).toBeCalledTimes(1)
    })

    it("should generate a new uuid and save it to database", async () => {
      expect(analyticsService["db"].setAnalyticsUUID).toBeCalledTimes(1)
      expect(analyticsService["db"].setAnalyticsUUID).toBeCalledWith(
        expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
      )
    })

    it("should send 'New Install' event", () => {
      // Posthog events are sent through global.fetch method
      // During initialization we send 2 events
      expect(fetch).toBeCalledTimes(1)

      expect(posthog.sendPosthogEvent).toHaveBeenCalledWith(
        expect.anything(),
        "New install",
        undefined,
      )
    })
  })
  describe("feature is released and enabled (analytics uuid has been created earlier)", () => {
    beforeEach(async () => {
      jest.spyOn(analyticsService, "sendAnalyticsEvent")
      jest.spyOn(preferenceService, "updateAnalyticsPreferences")
      jest
        .spyOn(preferenceService, "getAnalyticsPreferences")
        .mockImplementation(() =>
          Promise.resolve({
            isEnabled: true,
            hasDefaultOnBeenTurnedOn: true,
          }),
        )

      // Initialize analytics uuid
      await analyticsService["getOrCreateAnalyticsUUID"]()

      await analyticsService.startService()
    })
    it("should not run the initialization flow", async () => {
      // uuid should be already present
      expect(await analyticsService["getOrCreateAnalyticsUUID"]()).toEqual(
        expect.objectContaining({ isNew: false }),
      )

      expect(analyticsService.sendAnalyticsEvent).not.toHaveBeenCalledWith(
        expect.anything(),
        AnalyticsEvent.NEW_INSTALL,
        undefined,
      )

      expect(
        preferenceService.updateAnalyticsPreferences,
      ).not.toHaveBeenCalled()
    })

    it("should set the uninstall url when the service starts", async () => {
      expect(browser.runtime.setUninstallURL).toBeCalledTimes(1)
    })
  })
  describe("feature is released but disabled", () => {
    beforeEach(async () => {
      jest.spyOn(analyticsService, "sendAnalyticsEvent")
      jest.spyOn(posthog, "sendPosthogEvent")
      jest
        .spyOn(preferenceService, "getAnalyticsPreferences")
        .mockImplementation(() =>
          Promise.resolve({
            isEnabled: false,
            hasDefaultOnBeenTurnedOn: true,
          }),
        )

      // Initialize analytics uuid
      await analyticsService["getOrCreateAnalyticsUUID"]()

      await analyticsService.startService()
    })
    it("should not send any event when the service starts", async () => {
      expect(analyticsService.sendAnalyticsEvent).not.toBeCalled()

      expect(posthog.sendPosthogEvent).not.toBeCalled()
      expect(fetch).not.toBeCalled()
    })
    it("should not send any event when the 'sendAnalyticsEvent()' method is called", async () => {
      await analyticsService.sendAnalyticsEvent(AnalyticsEvent.UI_SHOWN)
      expect(analyticsService.sendAnalyticsEvent).toBeCalledTimes(1)

      expect(posthog.sendPosthogEvent).not.toBeCalled()
      expect(fetch).not.toBeCalled()
    })
  })

  describe("performance metrics flush", () => {
    beforeEach(async () => {
      resetPerformanceMetricsForTests()
      jest.spyOn(analyticsService, "sendAnalyticsEvent")
      jest
        .spyOn(preferenceService, "getAnalyticsPreferences")
        .mockImplementation(() =>
          Promise.resolve({
            isEnabled: true,
            hasDefaultOnBeenTurnedOn: true,
          }),
        )

      await analyticsService["getOrCreateAnalyticsUUID"]()
    })

    it("does not emit when the counter window is empty", async () => {
      await analyticsService["flushPerformanceMetrics"]()
      expect(analyticsService.sendAnalyticsEvent).not.toHaveBeenCalled()
    })

    it("emits a single flush event with a windowed snapshot", async () => {
      recordRequestSent("1", 0)
      recordRequestSucceeded("1", 0, 120)

      await analyticsService["flushPerformanceMetrics"]()

      expect(analyticsService.sendAnalyticsEvent).toHaveBeenCalledTimes(1)
      const [eventName, payload] = (
        analyticsService.sendAnalyticsEvent as jest.Mock
      ).mock.calls[0]
      expect(eventName).toBe(AnalyticsEvent.PERFORMANCE_METRICS_FLUSH)
      expect(payload).toMatchObject({
        chains: {
          "1": {
            providers: [
              expect.objectContaining({
                providerIndex: 0,
                requestsSent: 1,
                requestsSucceeded: 1,
              }),
            ],
          },
        },
      })
      expect(payload.windowDurationMs).toBeGreaterThanOrEqual(0)
    })

    it("resets counters after a flush so the next window starts clean", async () => {
      recordRequestSent("1", 0)
      await analyticsService["flushPerformanceMetrics"]()
      ;(analyticsService.sendAnalyticsEvent as jest.Mock).mockClear()

      await analyticsService["flushPerformanceMetrics"]()
      expect(analyticsService.sendAnalyticsEvent).not.toHaveBeenCalled()
    })
  })

  describe("background stalls", () => {
    let send: ReturnType<typeof jest.spyOn>

    beforeEach(() => {
      send = jest
        .spyOn(analyticsService, "sendAnalyticsEvent")
        .mockImplementation(() => Promise.resolve())
    })

    it("reports a window's stalls together once it closes", () => {
      const start = Date.UTC(2026, 10, 4)
      analyticsService["recordStall"](
        { durationMs: 150, during: ["thunk history/fetchValueHistory"] },
        start,
      )
      analyticsService["recordStall"](
        { durationMs: 400, during: ["thunk history/fetchValueHistory"] },
        start + 1_000,
      )
      analyticsService["recordStall"]({ durationMs: 1_200, during: [] }, start)
      // Nothing is sent while the window is open.
      expect(send).not.toHaveBeenCalled()

      analyticsService["reportStalls"](start + REPORT_INTERVAL_MS)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenLastCalledWith(
        AnalyticsEvent.BACKGROUND_STALLED,
        expect.objectContaining({
          stalls: 3,
          longestMs: 1_200,
          totalMs: 1_750,
          durations: { under250Ms: 1, under1000Ms: 1, over1000Ms: 1 },
          untracked: 1,
          during: ["thunk history/fetchValueHistory ×2"],
          thresholdMs: 100,
          windowDurationMs: REPORT_INTERVAL_MS,
        }),
      )

      // A window without stalls sends nothing.
      analyticsService["reportStalls"](start + 2 * REPORT_INTERVAL_MS)
      expect(send).toHaveBeenCalledTimes(1)
    })
  })

  describe("performance metrics across restarts", () => {
    beforeEach(async () => {
      resetPerformanceMetricsForTests()
      await analyticsService["db"].table("pendingPerformanceMetrics").clear()
    })

    afterEach(() => {
      resetPerformanceMetricsForTests()
    })

    /** Saves the performance metrics, then starts a new service as a restart would. */
    const restart = async () => {
      await analyticsService["savePendingPerformanceMetrics"]()
      resetPerformanceMetricsForTests()
      const restarted = await createAnalyticsService()
      await restarted["restorePendingPerformanceMetrics"]()
      return restarted
    }

    it("keeps the day's performance metrics when the background restarts", async () => {
      recordRequestSent("1", 0)
      analyticsService["recordStall"]({ durationMs: 150, during: ["alarm a"] })

      const restarted = await restart()
      // Performance metrics recorded after the restart add to the restored ones.
      recordRequestSent("1", 0)
      restarted["recordStall"]({ durationMs: 300, during: ["alarm a"] })

      const send = jest
        .spyOn(restarted, "sendAnalyticsEvent")
        .mockImplementation(() => Promise.resolve())
      await restarted["reportPerformanceMetrics"]()

      expect(send).toHaveBeenCalledWith(
        AnalyticsEvent.PERFORMANCE_METRICS_FLUSH,
        expect.objectContaining({
          chains: {
            "1": {
              providers: [
                expect.objectContaining({ providerIndex: 0, requestsSent: 2 }),
              ],
            },
          },
        }),
      )
      expect(send).toHaveBeenCalledWith(
        AnalyticsEvent.BACKGROUND_STALLED,
        expect.objectContaining({
          stalls: 2,
          longestMs: 300,
          during: ["alarm a ×2"],
        }),
      )
    })

    it("doesn't send reported performance metrics again after a restart", async () => {
      recordRequestSent("1", 0)
      analyticsService["recordStall"]({ durationMs: 150, during: [] })
      jest
        .spyOn(analyticsService, "sendAnalyticsEvent")
        .mockImplementation(() => Promise.resolve())
      await analyticsService["reportPerformanceMetrics"]()

      const restarted = await restart()
      const send = jest
        .spyOn(restarted, "sendAnalyticsEvent")
        .mockImplementation(() => Promise.resolve())
      await restarted["reportPerformanceMetrics"]()

      expect(send).not.toHaveBeenCalled()
    })
  })
})
