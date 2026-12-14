import browser from "webextension-polyfill"

// Ignore the no-console lint rule since this file is meant to funnel output to
// the console.
/* oxlint-disable no-console */

const HOUR = 1000 * 60 * 60

// Every level's blob is restricted to the last 50k characters to avoid
// excess resource usage. This cap is part of the on-disk format contract:
// serializeLogs and the log export UI both assume any stored blob is at most
// this long.
export const MAX_LOG_CHARACTERS = 50000

// How long to wait after the *last* log line for a level before flushing its
// buffered lines to storage (a trailing debounce: each new line pushes the
// deadline back out).
export const FLUSH_DEBOUNCE_MS = 2000

// If buffered-but-unflushed data for a level grows past this many
// characters, flush immediately rather than waiting out the debounce. This
// bounds how much would be lost if the service worker were killed mid-burst.
export const FLUSH_THRESHOLD_CHARACTERS = 16 * 1024

/**
 * How long a repeated log line is held back. The same level, caller and
 * message is logged once per window, and the next copy after the window
 * says how many were held back.
 */
export const REPEAT_WINDOW_MS = 60_000

/** How many distinct repeated lines are remembered before old ones go. */
const MAX_TRACKED_REPEATS = 500

/**
 * Stack frames captured for debug and info lines: this file's three, plus
 * the caller's, which names the line.
 */
const LABEL_STACK_FRAMES = 4

type ErrorWithStackLimit = ErrorConstructor & { stackTraceLimit?: number }

/**
 * The stack below the logger's own frames. Debug and info lines only need
 * the caller's name, and capturing a full stack is costly, so theirs is cut
 * short where the engine supports it.
 */
function callerStack(full: boolean): string[] | undefined {
  const errorType = Error as ErrorWithStackLimit
  const { stackTraceLimit } = errorType
  if (!full) {
    errorType.stackTraceLimit = LABEL_STACK_FRAMES
  }
  try {
    return (
      new Error().stack
        ?.split("\n")
        // Chrome starts the trace with an "Error" line and Firefox doesn't;
        // drop it and any blank lines.
        ?.filter((line) => line.trim() !== "" && line.trim() !== "Error")
        // The first three frames are this file's.
        ?.slice(3)
    )
  } finally {
    errorType.stackTraceLimit = stackTraceLimit
  }
}

const store = {
  async get(key: string): Promise<string> {
    const realKey = `logs-${key}`
    return String((await browser.storage.local.get(realKey))[realKey] ?? "")
  },
  async getAll<T extends string[], Keys extends T[number]>(
    ...keys: Keys[]
  ): Promise<{ [key in Keys]: string }> {
    const keyResults = await browser.storage.local.get(
      keys.map((key) => `logs-${key}`),
    )
    return Object.fromEntries(
      keys.map<[Keys, string]>((key) => [
        key,
        String(keyResults[`logs-${key}`]) ?? "",
      ]),
    ) as { [key in Keys]: string }
  },
  /**
   * Writes one or more level blobs to storage in a single call. Flushing
   * several levels through this at once (rather than one `storage.local.set`
   * per level) is what lets bursts across levels coalesce into a single
   * IPC round-trip instead of several.
   */
  async setMany(entries: Partial<Record<string, string>>): Promise<void> {
    const payload = Object.fromEntries(
      Object.entries(entries).map(([key, value]) => [`logs-${key}`, value]),
    )
    await browser.storage.local.set(payload)
  },
}

export enum LogLevel {
  debug = "debug",
  info = "info",
  warn = "warn",
  error = "error",
  off = "off",
}

const logLevels = {
  [LogLevel.debug]: 0,
  [LogLevel.info]: 1,
  [LogLevel.warn]: 2,
  [LogLevel.error]: 3,
  [LogLevel.off]: 4,
}

interface LogStyle {
  icon: string
  css: string[]
  dateCss?: string[]
}

interface LogStyles {
  debug: LogStyle & { dateCss: string[] }
  log: LogStyle
  info: LogStyle
  warn: LogStyle
  error: LogStyle
}

const styles: LogStyles = {
  debug: {
    icon: "🐛",
    css: [],
    dateCss: ["float: right"],
  },
  log: {
    icon: "🪵",
    css: [],
  },
  info: {
    icon: "💡",
    css: ["color: blue"],
  },
  warn: {
    icon: "⚠️",
    css: [
      "color: #63450b",
      "background-color: #fffbe5",
      "border: 1px solid #fff5c2",
      "padding: 0.5em",
    ],
  },
  error: {
    icon: "❌",
    css: [
      "color: #ff1a1a",
      "background-color: #fff0f0",
      "border: 1px solid #ffd6d6",
      "padding: 0.5em",
    ],
  },
}

function purgeSensitiveFailSafe(log: string): string {
  // 1. Hexadecimal segments
  // 2. Private key length segments
  // 3. Lowercase groups of 12 words, which therefore covers 24

  return log.replaceAll(
    /0x[0-9a-fA-F]+|(\b[a-zA-Z0-9]{64}\b)|(?:[a-z]+(?:\s|$)){12}/g,
    "[REDACTED]",
  )
}

/**
 * Formats a logged value for storage. Objects are stored as JSON, which
 * leaves out an error's message, so an error whose JSON has neither a
 * `message` nor a `reason` leads with its name and message.
 */
export function formatLoggedValue(loggedValue: unknown): string {
  if (typeof loggedValue !== "object" || loggedValue === null) {
    return String(loggedValue)
  }

  let json: string
  try {
    json = JSON.stringify(loggedValue)
  } catch (_) {
    // If we can't stringify thats OK, we'll still see [object Object] in the
    // logs.
    return String(loggedValue)
  }

  if (
    !(loggedValue instanceof Error) ||
    Object.prototype.propertyIsEnumerable.call(loggedValue, "message") ||
    Object.prototype.propertyIsEnumerable.call(loggedValue, "reason")
  ) {
    return json
  }
  return json === "{}" ? String(loggedValue) : `${String(loggedValue)} ${json}`
}

const BLINK_PREFIX = "    at "
const WEBKIT_GECKO_DELIMITER = "@"
const WEBKIT_MARKER = "@"
const GECKO_MARKER = "/"

function logLabelFromStackEntry(
  stackEntry: string | undefined,
): string | undefined {
  // Blink-ish.
  if (stackEntry?.startsWith(BLINK_PREFIX)) {
    // "    at [Class.][function] (... source file ...)
    return stackEntry.substring(BLINK_PREFIX.length).split(" ")[0]
  }

  // Fall back to Gecko-ish.
  if (
    stackEntry?.includes(GECKO_MARKER) &&
    stackEntry.includes(WEBKIT_GECKO_DELIMITER)
  ) {
    // "[path/to/Class/]method<?[/internal<?]@(... source file ...)"
    return stackEntry
      .split(WEBKIT_GECKO_DELIMITER)[0]
      .split(GECKO_MARKER)
      .filter((item) => item.replace(/(?:promise)?</, "").trim() !== "")
      .slice(-2)
      .join(".")
  }

  // WebKit-ish.
  if (stackEntry?.includes(WEBKIT_MARKER)) {
    // "[function]@(... source ...)
    return stackEntry.split(WEBKIT_MARKER)[0]
  }

  return undefined
}

// The length of an ISO8601 date string.
const iso8601Length = 24
// A regular expression that matches ISO8601 date strings as generated by
// `Date.toISOString()`.
const iso8601DateRegExpString =
  "\\d{4}-[01]\\d-[0-3]\\dT[0-2]\\d:[0-5]\\d:[0-5]\\d\\.\\d+(?:[+-][0-2]\\d:[0-5]\\d|Z)"
// Matches start-of-line ISO dates in brackets with a space and bracket
// following, matching our serliazed logging pattern. A zero-width positive
// lookahead is used so that a split using this regex will not consume the date
// when splitting.
const logDateRegExp = new RegExp(
  `(?=^\\[${iso8601DateRegExpString}\\] \\[)`,
  "m",
)

type StorableLogLevel = Exclude<LogLevel, LogLevel.off>

/**
 * In-memory state for a single level's log blob. Storage is read at most
 * once per level per `Logger` instance (see `ensureLevelLoaded`); after
 * that, `blob` is the source of truth and storage is write-only, updated by
 * `flushAllDirty` on a debounce/threshold/immediate trigger.
 */
interface LevelCacheEntry {
  /**
   * The blob for this level as of its last flush, once the initial load
   * resolves.
   */
  blob: string | undefined
  /**
   * Lines logged since the last flush. They're joined onto `blob` only when
   * flushing, so logging a line doesn't copy the whole blob.
   */
  pending: string[]
  /** In-flight initial load, so concurrent early appends for a level share
   * one `storage.local.get` instead of racing to issue their own. */
  loadPromise: Promise<string> | undefined
  /** Characters appended since the blob was last written to storage. */
  pendingCharacters: number
}

/**
 * The logger buffers each level's log blob in memory and writes it to
 * `browser.storage.local` only periodically, rather than doing a
 * read-modify-write round-trip on every single log line. `storage.local` is
 * a serialized IPC queue, so under load the old per-line
 * get+append+truncate+set pattern could enqueue hundreds of ~100KB
 * round-trips, starving every other consumer of storage.local (including the
 * popup's redux state read) — this was measured backing up to 67-second
 * single-op latencies under service-worker throttling.
 *
 * Flush triggers, in priority order:
 *  - `error` logs flush immediately, bypassing the buffer entirely: they're
 *    the lines most worth surviving a service-worker death.
 *  - Any other level flushes immediately once its unflushed buffer exceeds
 *    `FLUSH_THRESHOLD_CHARACTERS`, so a sustained burst can't grow the loss
 *    window without bound.
 *  - Otherwise, a level flushes after `FLUSH_DEBOUNCE_MS` of quiet (a
 *    trailing debounce shared across levels), so a handful of log lines
 *    coalesce into one write instead of one write apiece.
 *  - Whenever any of the above fires, every other level with unflushed data
 *    at that moment is opportunistically flushed in the same
 *    `storage.local.set` call (see `store.setMany`), so bursts across
 *    levels coalesce into one IPC round-trip rather than several.
 *
 * Accepted loss window: non-error levels can lose up to ~`FLUSH_DEBOUNCE_MS`
 * (or `FLUSH_THRESHOLD_CHARACTERS`) worth of buffered lines if the service
 * worker is terminated before a flush fires. MV3 gives no reliable
 * "about to be killed" hook to flush on synchronously, so this is a
 * deliberate trade: bounded data loss in the uncommon case in exchange for
 * not starving storage.local for every other consumer in the common case.
 * Note this loss is soft: each flush writes the *entire* in-memory blob, not
 * a diff, so as long as a later flush succeeds while the data is still
 * within the blob's 50k-character window, a previously-lost/failed flush is
 * naturally recovered.
 *
 * Cross-context note: this module is instantiated separately in the
 * background service worker and in each UI page (see `ui/index.ts` setting
 * `logger.contextId = "UI"` on its own copy of this singleton) — they are
 * different JS realms with independent in-memory caches, but both write the
 * *same* `logs-<level>` storage keys. This was already last-writer-wins
 * before this change (each line's read-modify-write picked up whatever was
 * most recently stored); it still is, but the window in which one context's
 * unflushed lines can be clobbered by the other's flush is now as wide as
 * the debounce/threshold rather than a single log line. This is a knowing
 * trade-off, not a bug: no cross-context locking is introduced here.
 */
export class Logger {
  /**
   * Minimum level to output
   */
  #level = logLevels[LogLevel.debug]

  set logLevel(value: LogLevel) {
    this.#level = logLevels[value]
  }

  private store = store

  private levelCaches: Partial<Record<StorableLogLevel, LevelCacheEntry>> = {}

  private flushTimer: ReturnType<typeof setTimeout> | undefined

  /** Lines being held back as repeats, by level, caller and message. */
  private repeats = new Map<string, { since: number; count: number }>()

  constructor(
    public contextId: string = "BG",
    private now: () => number = Date.now,
  ) {}

  debug(...input: unknown[]): void {
    this.logEvent(LogLevel.debug, input)
  }

  info(...input: unknown[]): void {
    this.logEvent(LogLevel.info, input)
  }

  warn(...input: unknown[]): void {
    this.logEvent(LogLevel.warn, input)
  }

  error(...input: unknown[]): void {
    this.logEvent(LogLevel.error, input)
  }

  /**
   * Helper for a common pattern where `Promise.allSettled` is used to
   * run multiple promises in parallel to resolve data, and some of the
   * promises may fail and should be logged as such.
   *
   * If no promises fail, nothing is logged. If promises fail, the
   * promise is logged alongside the corresponding entry in
   * `perResultData`, if any. This allows for `perResultData` to include
   * additional information about the failed promise. For example, if the
   * promises are resolving information about a set of addresses, the
   * perResultData might include the address corresponding to each promise, so
   * that a failure to resolve information about an address can include that
   * address alongside the failure for further debugging.
   */
  errorLogRejectedPromises<T>(
    logPrefix: string,
    settledPromises: PromiseSettledResult<T>[],
    perResultData: unknown[] = [],
  ): void {
    const rejectedLogData = settledPromises.reduce<unknown[]>(
      (logData, settledPromise, i) =>
        settledPromise.status === "rejected"
          ? [...logData, settledPromise, ...perResultData.slice(i, i + 1)]
          : logData,
      [],
    )

    if (rejectedLogData.length > 0) {
      this.error(logPrefix, rejectedLogData)
    }
  }

  buildError(...input: unknown[]): Error {
    this.error(...input)
    return new Error(input.join(" "))
  }

  logEvent(level: Exclude<LogLevel, LogLevel.off>, input: unknown[]): void {
    if (logLevels[level] < this.#level) return

    const stackTrace = callerStack(
      level === LogLevel.warn || level === LogLevel.error,
    )
    const logLabel =
      logLabelFromStackEntry(stackTrace?.[0]) ?? "(unknown function)"
    let formattedInput = input.map(formatLoggedValue).join(" ")

    if (level !== LogLevel.error) {
      const heldBack = this.holdBackRepeat(
        `${level} ${logLabel} ${formattedInput}`,
      )
      if (heldBack === undefined) {
        return
      }
      if (heldBack > 0) {
        const note = `(and ${heldBack} more like this in the previous minute)`
        // oxlint-disable-next-line no-param-reassign
        input = [...input, note]
        formattedInput = `${formattedInput} ${note}`
      }
    }

    const isoDateString = new Date().toISOString()
    const [logDate, logTime] = isoDateString.replace(/Z$/, "").split(/T/)

    console.group(
      `%c ${styles[level].icon} [${logTime}] ${logLabel} %c [${logDate}]`,
      styles[level].css.join(";"),
      styles[level].dateCss ?? styles.debug.dateCss.join(";"),
    )

    console[level](...input)

    // Suppress displaying stack traces when we use console.error()
    // since the browser already does that
    if (typeof stackTrace !== "undefined" && level !== "error") {
      console[level](stackTrace.join("\n"))
    }

    console.groupEnd()

    this.saveLog(level, isoDateString, logLabel, formattedInput, stackTrace)
  }

  /**
   * Counts a line toward its repeats. Returns undefined if it should be held
   * back, or how many copies were held back before it if it should be
   * logged.
   */
  private holdBackRepeat(key: string): number | undefined {
    const now = this.now()
    const repeat = this.repeats.get(key)
    if (repeat !== undefined && now - repeat.since < REPEAT_WINDOW_MS) {
      repeat.count += 1
      return undefined
    }

    if (this.repeats.size >= MAX_TRACKED_REPEATS) {
      this.repeats.forEach(({ since }, trackedKey) => {
        if (now - since >= REPEAT_WINDOW_MS) {
          this.repeats.delete(trackedKey)
        }
      })
    }
    this.repeats.set(key, { since: now, count: 0 })
    return repeat?.count ?? 0
  }

  private getOrCreateLevelCache(level: StorableLogLevel): LevelCacheEntry {
    let entry = this.levelCaches[level]

    if (!entry) {
      entry = {
        blob: undefined,
        pending: [],
        loadPromise: undefined,
        pendingCharacters: 0,
      }
      this.levelCaches[level] = entry
    }

    return entry
  }

  /**
   * Warms the in-memory cache for a level from storage, at most once per
   * level for this `Logger` instance's lifetime. Concurrent calls for the
   * same not-yet-loaded level share a single in-flight `storage.local.get`
   * rather than each issuing their own.
   */
  private async ensureLevelLoaded(
    level: StorableLogLevel,
  ): Promise<LevelCacheEntry> {
    const entry = this.getOrCreateLevelCache(level)

    if (entry.blob === undefined) {
      entry.loadPromise ??= this.store.get(level)

      const loadedBlob = await entry.loadPromise

      // Only populate from the load if nothing has set the blob in the
      // meantime; defensive, since in practice the code between here and
      // any write to `entry.blob` never awaits (see `saveLog`).
      if (entry.blob === undefined) {
        entry.blob = loadedBlob
      }
    }

    return entry
  }

  private clearScheduledFlush(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
  }

  private scheduleDebouncedFlush(): void {
    // A trailing debounce: each call pushes the deadline back out, so a
    // steady trickle of log lines only flushes once things go quiet (the
    // threshold check elsewhere is what bounds a sustained burst instead).
    this.clearScheduledFlush()
    this.flushTimer = setTimeout(() => {
      this.flushAllDirty().catch(() => {
        // Best-effort: nothing to retry here immediately. Each flush writes
        // the full in-memory blob rather than a diff, so a later successful
        // flush (triggered by the next log line) will naturally include
        // whatever this failed attempt was carrying, as long as it's still
        // within the level's 50k-character window.
      })
    }, FLUSH_DEBOUNCE_MS)
  }

  /**
   * Flushes every level with unflushed data to storage in a single
   * `storage.local.set` call, opportunistically coalescing whichever levels
   * happen to be dirty at the moment a flush is triggered (by debounce,
   * threshold, or an immediate `error` log).
   */
  private flushAllDirty(): Promise<void> {
    this.clearScheduledFlush()

    const dirtyLevels = (
      Object.keys(this.levelCaches) as StorableLogLevel[]
    ).filter((level) => (this.levelCaches[level]?.pendingCharacters ?? 0) > 0)

    if (dirtyLevels.length === 0) {
      return Promise.resolve()
    }

    const payload: Partial<Record<StorableLogLevel, string>> = {}

    dirtyLevels.forEach((level) => {
      const entry = this.levelCaches[level]

      if (entry) {
        // Each level holds the last 50k characters, to keep resource use
        // down.
        entry.blob = `${entry.blob ?? ""}${entry.pending.join("")}`.slice(
          -MAX_LOG_CHARACTERS,
        )
        entry.pending = []
        payload[level] = entry.blob
        entry.pendingCharacters = 0
      }
    })

    return this.store.setMany(payload)
  }

  private async saveLog(
    level: StorableLogLevel,
    isoDateString: string,
    logLabel: string,
    formattedInput: string,
    stackTrace: string[] | undefined,
  ) {
    const formattedStackTrace =
      stackTrace === undefined ? "" : `\n${stackTrace.join("\n")}`

    // Indent formatted input under the parent.
    const logData = `    ${formattedInput}${formattedStackTrace}`
      .split("\n")
      .join("\n    ")

    const fullPrefix = `[${isoDateString}] [${level.toUpperCase()}:${
      this.contextId
    }]`

    const purgedData = purgeSensitiveFailSafe(logData)
    const newEntry = `${fullPrefix} ${logLabel}\n${purgedData}\n\n`

    const entry = await this.ensureLevelLoaded(level)

    // Cross-context interleaving, between the background and a UI page, is
    // an accepted last-writer-wins trade-off; see the class-level comment.
    entry.pending.push(newEntry)
    entry.pendingCharacters += newEntry.length

    if (level === LogLevel.error) {
      // Error lines are the ones most worth surviving a service-worker
      // death, so they skip the debounce/threshold buffering and flush
      // right away (opportunistically taking any other dirty level along
      // for the ride).
      await this.flushAllDirty()
    } else if (entry.pendingCharacters >= FLUSH_THRESHOLD_CHARACTERS) {
      await this.flushAllDirty()
    } else {
      this.scheduleDebouncedFlush()
    }
  }

  async serializeLogs(): Promise<string> {
    type StoredLogData = {
      -readonly [level in Exclude<LogLevel, LogLevel.off>]: string
    }

    // Flush this context's buffered-but-not-yet-persisted lines first, so
    // export reflects logs generated moments ago rather than only what has
    // already made it to storage.
    await this.flushAllDirty()

    const logs: StoredLogData = await this.store.getAll(
      "debug",
      "info",
      "warn",
      "error",
    )

    if (Object.values(logs).every((entry) => entry === "")) {
      return "[NO LOGS FOUND]"
    }

    const logEntries = Object.values(logs).flatMap((levelLogs) => {
      const splitLogs = levelLogs?.split(logDateRegExp) ?? []
      // If the date of the first element got cut off, use the 0 date for it.
      if (
        splitLogs.length > 0 &&
        splitLogs[0] !== "" &&
        !splitLogs[0].match(logDateRegExp)
      ) {
        splitLogs[0] = `[${new Date(0).toISOString()}] ${splitLogs[0]}`
      }

      return splitLogs
    })

    // This check is here to safeguard array access in the filter below
    if (logEntries.length < 1) {
      return ""
    }

    const dateFromLogEntry = (dateStr: string) =>
      new Date(dateStr.substring(1, iso8601Length))

    const entriesByDateAsc = logEntries
      // Sort by date.
      .sort((a, b) =>
        a.substr(1, iso8601Length).localeCompare(b.substr(1, iso8601Length)),
      )

    const lastEntry = entriesByDateAsc[entriesByDateAsc.length - 1]
    const lastEntryDate = dateFromLogEntry(lastEntry)

    return entriesByDateAsc // Only grab logs from the last available hour
      .filter(
        (logLine) =>
          dateFromLogEntry(logLine).getTime() >= lastEntryDate.getTime() - HOUR,
      )
      .join("\n")
  }
}

const logger = new Logger()

/**
 * Takes the same parameters as `Logger.errorLogRejectedPromises` and logs any
 * failed promises by calling that.
 *
 * This helper also unwraps all *fulfilled* promises and returns the results. That
 * allows a caller who wants to log failures and then deal with successes in one
 * step to call this function once with the `await Promise.allSettled` call as the
 * second parameter, and assign the result directly to a variable that is used
 * in downstream work.
 */
export function logRejectedAndReturnFulfilledResults<T>(
  logPrefix: string,
  settledPromises: PromiseSettledResult<T>[],
  perResultData: unknown[] = [],
): T[] {
  logger.errorLogRejectedPromises(logPrefix, settledPromises, perResultData)

  return settledPromises.reduce<T[]>(
    (fulfilledResults, settledPromise) =>
      settledPromise.status === "fulfilled"
        ? [...fulfilledResults, settledPromise.value]
        : fulfilledResults,
    [],
  )
}

export const serializeLogs = logger.serializeLogs.bind(logger)

export default logger
