import browser from "webextension-polyfill"
import {
  FLUSH_DEBOUNCE_MS,
  FLUSH_THRESHOLD_CHARACTERS,
  formatLoggedValue,
  Logger,
  MAX_LOG_CHARACTERS,
  REPEAT_WINDOW_MS,
} from "../logger"

// The underlying mock storage backing `browser.storage.local`, courtesy of
// jest-webextension-mock (see setup-extension-mock.ts). We assert against
// this directly rather than spying on `browser.storage.local.set`, since the
// latter is a memoized wrapper the webextension-polyfill Proxy generates
// around this mock.
const storageSetMock = chrome.storage.local.set as AnyMock

// bun's jest shim has no advanceTimersByTimeAsync, so advance the fake clock
// and then drain the microtask queue so awaited storage calls can settle.
async function advanceTimersAsync(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms)

  for (let i = 0; i < 20; i += 1) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve()
  }
}

async function getStoredLevel(level: string): Promise<string | undefined> {
  const key = `logs-${level}`
  const result = await browser.storage.local.get(key)
  return result[key] as string | undefined
}

describe("Logger", () => {
  beforeEach(async () => {
    jest.useFakeTimers()
    await browser.storage.local.clear()
    storageSetMock.mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test("batches rapid non-error log lines into a single storage.set after the debounce window", async () => {
    const logger = new Logger("TEST")

    // Kept small enough (each line's persisted entry includes a full stack
    // trace, which is quite long under Jest) that the total stays well
    // under FLUSH_THRESHOLD_CHARACTERS — this test is about the debounce
    // trigger specifically, not the threshold trigger (see the next test).
    const lineCount = 3
    for (let i = 0; i < lineCount; i += 1) {
      logger.debug(`line ${i}`)
    }

    // Let the lazy initial cache load and all the synchronous appends that
    // were waiting on it settle, without advancing the debounce clock.
    await advanceTimersAsync(0)
    expect(storageSetMock).not.toHaveBeenCalled()

    // Nothing more happens until the trailing debounce elapses.
    await advanceTimersAsync(FLUSH_DEBOUNCE_MS)

    expect(storageSetMock).toHaveBeenCalledTimes(1)
    const [payload] = storageSetMock.mock.calls[0]
    expect(Object.keys(payload)).toEqual(["logs-debug"])
    expect(payload["logs-debug"]).toContain("line 0")
    expect(payload["logs-debug"]).toContain(`line ${lineCount - 1}`)
  })

  test("flushes immediately once buffered data crosses the threshold, without waiting for the debounce", async () => {
    const logger = new Logger("TEST")

    const halfThreshold = Math.floor(FLUSH_THRESHOLD_CHARACTERS / 2)

    logger.warn("a".repeat(halfThreshold - 100))
    await advanceTimersAsync(0)
    expect(storageSetMock).not.toHaveBeenCalled()

    logger.warn("b".repeat(halfThreshold + 500))
    await advanceTimersAsync(0)

    expect(storageSetMock).toHaveBeenCalledTimes(1)
    const [payload] = storageSetMock.mock.calls[0]
    expect(Object.keys(payload)).toEqual(["logs-warn"])
  })

  test("flushes error logs immediately, bypassing the debounce/threshold buffering entirely", async () => {
    const logger = new Logger("TEST")

    logger.error("boom")
    await advanceTimersAsync(0)

    expect(storageSetMock).toHaveBeenCalledTimes(1)
    const [payload] = storageSetMock.mock.calls[0]
    expect(Object.keys(payload)).toEqual(["logs-error"])
    expect(payload["logs-error"]).toContain("boom")
  })

  test("opportunistically coalesces another dirty level into an error's immediate flush", async () => {
    const logger = new Logger("TEST")

    logger.debug("still buffered")
    await advanceTimersAsync(0)
    expect(storageSetMock).not.toHaveBeenCalled()

    logger.error("boom")
    await advanceTimersAsync(0)

    expect(storageSetMock).toHaveBeenCalledTimes(1)
    const [payload] = storageSetMock.mock.calls[0]
    expect(Object.keys(payload).sort()).toEqual(["logs-debug", "logs-error"])
  })

  test("caps each level's persisted blob at 50,000 characters across multiple flushes", async () => {
    const logger = new Logger("TEST")

    // Error logs flush immediately, so this drives many separate
    // storage.set round-trips, well past the 50k cap in total.
    for (let i = 0; i < 40; i += 1) {
      logger.error(`line ${i} ${"y".repeat(2000)}`)
      // eslint-disable-next-line no-await-in-loop
      await advanceTimersAsync(0)
    }

    expect(storageSetMock.mock.calls.length).toBeGreaterThan(1)

    const stored = await getStoredLevel("error")
    expect(stored).toBeDefined()
    expect((stored as string).length).toBeLessThanOrEqual(MAX_LOG_CHARACTERS)
    // The cap should have actually kicked in, i.e. we produced more than
    // 50k characters of logs across the run.
    expect((stored as string).length).toBe(MAX_LOG_CHARACTERS)
  })

  test("keeps the persisted blob format parseable by serializeLogs", async () => {
    const logger = new Logger("TEST")

    logger.warn("a warning message")
    logger.error("an error message")

    // Let both calls' fire-and-forget saveLog chains actually run (append
    // to their in-memory caches, and for the error, flush) before reading
    // logs back out — otherwise we'd just be racing our own unawaited log
    // calls, which isn't what this test is about.
    await advanceTimersAsync(0)

    // The error already flushed above; the warn is still only buffered in
    // memory. serializeLogs should flush it and still see both.
    const serialized = await logger.serializeLogs()

    expect(serialized).toContain("a warning message")
    expect(serialized).toContain("an error message")
    expect(serialized).toMatch(
      /\[\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})\] \[WARN:TEST\]/,
    )
    expect(serialized).toMatch(
      /\[\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})\] \[ERROR:TEST\]/,
    )

    // serializeLogs flushing on read should also have persisted the warn
    // line, so a second, independent Logger reading storage sees it too.
    const stored = await getStoredLevel("warn")
    expect(stored).toContain("a warning message")
  })

  test("logs a repeated line once a minute, then says how many were held back", async () => {
    let now = 0
    const logger = new Logger("TEST", () => now)
    const logRepeat = () => logger.debug("endpoint is cooling down")

    for (let i = 0; i < 5; i += 1) {
      logRepeat()
    }
    now += REPEAT_WINDOW_MS
    logRepeat()
    await advanceTimersAsync(0)
    await advanceTimersAsync(FLUSH_DEBOUNCE_MS)

    const stored = (await getStoredLevel("debug")) ?? ""
    expect(stored.match(/endpoint is cooling down/g)).toHaveLength(2)
    expect(stored).toContain("(and 4 more like this in the previous minute)")
  })

  test("starts a level's log empty rather than with 'undefined'", async () => {
    const logger = new Logger("TEST")

    logger.error("first line")
    await advanceTimersAsync(0)

    expect(await getStoredLevel("error")).toMatch(/^\[/)
  })

  test("never holds back an error", async () => {
    const logger = new Logger("TEST")

    logger.error("boom")
    logger.error("boom")
    await advanceTimersAsync(0)

    expect((await getStoredLevel("error"))?.match(/boom/g)).toHaveLength(2)
  })

  test("names a debug line's caller from a short stack", async () => {
    const logger = new Logger("TEST")
    function namedCaller() {
      logger.debug("from a named caller")
    }
    // A few frames deep, so a full stack has more to show than a short one.
    // The calls aren't in tail position, so engines that drop tail call
    // frames keep these.
    const nested = (depth: number, log: () => void): number => {
      if (depth === 0) {
        log()
        return 0
      }
      return nested(depth - 1, log) + 1
    }

    nested(5, namedCaller)
    nested(5, () => logger.warn("with a full stack"))
    await advanceTimersAsync(0)
    await advanceTimersAsync(FLUSH_DEBOUNCE_MS)

    const frames = (log: string) =>
      log.split("\n").filter((line) => /^\s+at /.test(line)).length
    const debug = (await getStoredLevel("debug")) ?? ""
    const warn = (await getStoredLevel("warn")) ?? ""
    expect(debug).toContain("namedCaller")
    expect(frames(debug)).toBe(1)
    expect(frames(warn)).toBeGreaterThan(5)
  })
})

describe("formatLoggedValue", () => {
  it("leads with an error's name and message, then its properties", () => {
    const error = Object.assign(new Error("NETWORK_ERROR"), {
      rpcContext: { chainID: "1", method: "eth_call" },
    })

    expect(formatLoggedValue(error)).toBe(
      'Error: NETWORK_ERROR {"rpcContext":{"chainID":"1","method":"eth_call"}}',
    )
    expect(formatLoggedValue(new Error("plain"))).toBe("Error: plain")
  })

  it("stores errors that already carry their message or reason as JSON", () => {
    const ethersLike = Object.assign(new Error("missing response (...)"), {
      reason: "missing response",
      code: "SERVER_ERROR",
    })

    expect(formatLoggedValue(ethersLike)).toBe(
      '{"reason":"missing response","code":"SERVER_ERROR"}',
    )
    expect(formatLoggedValue({ a: 1 })).toBe('{"a":1}')
    expect(formatLoggedValue("text")).toBe("text")
  })
})
