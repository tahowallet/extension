// Utilities for initializing the redux store, caching it to local storage,
// restoring it from local storage, and connecting it efficiently to the popup
// proxy stores.
import browser from "webextension-polyfill"
import { alias, createWrapStore } from "@tallyho/webext-redux"
import { Middleware, configureStore, isPlain } from "@reduxjs/toolkit"

import { debounce } from "lodash"

import { devToolsEnhancer } from "@redux-devtools/remote"
import { SECOND } from "../../constants"
import { decodeJSON, encodeJSON } from "../../lib/utils"
import {
  REDUX_STATE_VERSION,
  migrateReduxState,
} from "../../redux-slices/migrations"
import rootReducer from "../../redux-slices"
import { allAliases } from "../../redux-slices/utils"

import { diff as deepDiff, patch } from "./differ"
import logger from "../../lib/logger"
import { recordActivity } from "../../lib/stall-watch"
import {
  recordReduxDiff,
  recordReduxPersist,
} from "../../lib/performance-metrics"
import {
  finishInterruptedStorageRewrite,
  rewriteStorage,
} from "./storage-rewrite"

/**
 * State before this version could hold a recovery phrase. Storage is
 * rewritten to remove it from disk.
 */
const FIRST_VERSION_WITHOUT_RECOVERY_PHRASE = 40

/**
 * How long, in ms, diffing the store for the UI can take before it's logged
 * as slow. Diffing is synchronous, so nothing else in the background runs
 * while it does. Encoding the store to persist it is held to the same
 * threshold for the same reason.
 */
const SLOW_DIFF_MS = 200
/**
 * How long, in ms, a synchronous dispatch has to take before it's recorded as
 * an activity, for attributing event loop stalls to it.
 */
const SLOW_DISPATCH_MS = 20
/**
 * How long, in ms, a dispatched thunk's reply can wait for pending store
 * updates to reach the UI before the wait is logged as slow.
 */
const SLOW_UPDATE_WAIT_MS = 1_000

// Manifest v3/webext-redux v3 requirement, create at the top level to properly
// attach to event handlers.
const wrapStore = createWrapStore()

// This sanitizer runs on store and action data before serializing for remote
// redux devtools. The goal is to end up with an object that is directly
// JSON-serializable and deserializable; the remote end will display the
// resulting objects without additional processing or decoding logic.
const devToolsSanitizer = (input: unknown) => {
  switch (typeof input) {
    // We can make use of encodeJSON instead of recursively looping through
    // the input
    case "bigint":
    case "object":
      return JSON.parse(encodeJSON(input))
    // We only need to sanitize bigints and objects that may or may not contain
    // them.
    default:
      return input
  }
}

// Guard against overlapping persist calls. Lodash debounce does not await
// the async function it wraps, so a slow browser.storage.local.set (likely
// for a multi-MB payload) can still be in-flight when the next debounce tick
// fires, creating a second full-size encoded string. With 5+ overlapping
// writes the extension OOMs on string copies alone.
let persistInFlight = false
let persistQueued: unknown | null = null

async function persistStoreBsae<T>(state: T) {
  if (process.env.WRITE_REDUX_CACHE !== "true") return

  if (persistInFlight) {
    // A persist is already running; stash the latest state so it gets
    // written once the current pass finishes. Only the most recent state
    // matters — intermediate snapshots are redundant.
    persistQueued = state
    return
  }

  persistInFlight = true
  try {
    const startedAt = Date.now()
    const encodeActivityStartedAt = performance.now()
    // Browser extension storage supports JSON natively, despite that we have
    // to stringify to preserve BigInts
    const encoded = encodeJSON(state)
    const encodeDuration = Date.now() - startedAt
    // Encoding is synchronous and covers the whole state, so a slow encode
    // stalls the background like a slow diff does.
    if (encodeDuration >= SLOW_DISPATCH_MS) {
      recordActivity("store persist", encodeActivityStartedAt)
    }

    const writeStartedAt = Date.now()
    await browser.storage.local.set({
      state: encoded,
      version: REDUX_STATE_VERSION,
    })
    const writeDuration = Date.now() - writeStartedAt

    if (encodeDuration >= SLOW_DIFF_MS) {
      logger.warn(
        `Encoding the store to persist it took ${encodeDuration}ms for ` +
          `${encoded.length} characters, and writing it took ` +
          `${writeDuration}ms.`,
      )
    }
    recordReduxPersist(Date.now() - startedAt, encoded.length)
  } finally {
    persistInFlight = false
    if (persistQueued !== null) {
      const next = persistQueued
      persistQueued = null
      persistStoreBsae(next)
    }
  }
}

/**
 * The longest the store waits before persisting a change, and so the most
 * often it persists while changes keep coming. Each persist encodes the whole
 * store, which on a wallet with 11 accounts across 12 networks is 4 MB and
 * took about 18ms to encode in testing. Persisting every 50ms, a burst of
 * balance refreshes, 132 of them 10ms apart, persisted 27 times, spending 38%
 * of the burst's time encoding and writing 108 MB to storage. Persisting at
 * most once a second, it persists twice.
 *
 * Note that a change is lost only if the background stops within this long
 * of it, as when the browser quits or the extension updates right after a
 * setting changes. An idle service worker isn't stopped until it has had no
 * events for 30 seconds, so idling never loses one. Most of what's persisted
 * is a cache the services refill at startup anyway, such as balances.
 */
const PERSIST_INTERVAL_MS = SECOND

/** Persists the store at most once every {@link PERSIST_INTERVAL_MS}. */
const persistStore = debounce(persistStoreBsae, PERSIST_INTERVAL_MS, {
  trailing: true,
  maxWait: PERSIST_INTERVAL_MS,
})

/**
 * Times each dispatch's synchronous work, including reducers and every other
 * middleware, and records slow ones as activities. Event loop stalls caused
 * by expensive actions, or by expensive middleware such as development
 * builds' state checks, then name the action.
 */
const timeDispatches: Middleware = () => (next) => (action) => {
  const startedAt = performance.now()
  const result = next(action)
  if (performance.now() - startedAt >= SLOW_DISPATCH_MS) {
    const { type } = action as { type?: unknown }
    recordActivity(`action ${String(type)}`, startedAt)
  }
  return result
}

const reduxCache: Middleware = (store) => (next) => (action) => {
  const result = next(action)
  const state = store.getState()

  persistStore(state)
  return result
}

export async function readAndMigrateState() {
  let savedReduxState: Record<string, unknown> = {}
  // Setting READ_REDUX_CACHE to false will start the extension with an empty
  // initial state, which can be useful for development
  if (process.env.READ_REDUX_CACHE === "true") {
    await finishInterruptedStorageRewrite()

    const { state, stateDiffs, version } = (await browser.storage.local.get([
      "state",
      "stateDiffs",
      "version",
    ])) as { state: string; stateDiffs: string; version?: number }

    if (state) {
      const restoredState = (stateDiffs ?? "")
        .split("\n")
        .filter((entry) => entry.length > 0)
        .reduce(
          (previousState, currentStateDiffString) =>
            patch(previousState, JSON.parse(currentStateDiffString)),
          decodeJSON(state),
        )

      if (typeof restoredState === "object" && restoredState !== null) {
        // If someone managed to sneak JSON that decodes to typeof "object"
        // but isn't a Record<string, unknown>, there is a very large
        // problem...
        savedReduxState = migrateReduxState(
          restoredState as Record<string, unknown>,
          version || undefined,
        )

        if (
          process.env.WRITE_REDUX_CACHE === "true" &&
          (version ?? 1) < FIRST_VERSION_WITHOUT_RECOVERY_PHRASE
        ) {
          await rewriteStorage({
            ...(await browser.storage.local.get()),
            state: encodeJSON(savedReduxState),
            version: REDUX_STATE_VERSION,
          })
        } else {
          // During migration, use the low-level non-debounced store to store
          // the migrated result.
          await persistStoreBsae(savedReduxState)
        }
      } else {
        throw new Error(`Unexpected JSON persisted for state: ${state}`)
      }
    }
  }

  return savedReduxState
}

/**
 * Initializes the redux store used by the background script, which is also
 * designed to be a host store for webext-redux remote proxy stores on
 * extension popups.
 */
export function initializeStore<ThunkArgType>(
  thunkArgument: ThunkArgType,
  preloadedState: object,
) {
  const baseStore = configureStore({
    preloadedState,
    reducer: rootReducer,
    // @ts-expect-error -- MiddlewareArray is not assignable to RTK 1.x's middleware tuple under TS 6
    middleware: (getDefaultMiddleware) => {
      const middleware = getDefaultMiddleware({
        serializableCheck: {
          isSerializable: (value: unknown) =>
            isPlain(value) || typeof value === "bigint",
        },
        thunk: { extraArgument: { main: thunkArgument } },
      })

      // It might be tempting to use an array with `...` destructuring, but
      // unfortunately this fails to preserve important type information from
      // `getDefaultMiddleware`. `push` and `pull` preserve the type
      // information in `getDefaultMiddleware`, including adjustments to the
      // dispatch function type, but as a tradeoff nothing added this way can
      // further modify the type signature. For now, that's fine, as these
      // middlewares don't change acceptable dispatch types.
      //
      // Process aliases before all other middleware, and cache the redux store
      // after all middleware gets a chance to run.
      middleware.unshift(alias(allAliases))
      middleware.unshift(timeDispatches)
      middleware.push(reduxCache)

      return middleware
    },
    devTools: false,
    // @ts-expect-error -- the empty-array arm is not assignable to RTK 1.x's enhancer tuple under TS 6
    enhancers:
      process.env.NODE_ENV === "development"
        ? [
            devToolsEnhancer({
              hostname: "localhost",
              port: 8000,
              realtime: true,
              actionSanitizer: devToolsSanitizer,
              stateSanitizer: devToolsSanitizer,
            }),
          ]
        : [],
  })

  /**
   * Tracks pending updates to the redux store. This is used to delay responding
   * to dispatched thunks until the store has been updated in the UI. This is
   * necessary to prevent race conditions where the UI expects the store to be
   * updated before the thunk has finished dispatching.
   */
  let storeUpdateLock: Promise<void> | null
  let releaseLock: () => void

  const queueUpdate = debounce(
    (lastState, newState, updateFn) => {
      if (lastState !== newState) {
        const diffStartedAt = Date.now()
        const diffActivityStartedAt = performance.now()
        const diff = deepDiff(lastState, newState)
        const diffDuration = Date.now() - diffStartedAt
        if (diffDuration >= SLOW_DISPATCH_MS) {
          recordActivity("store diff for the UI", diffActivityStartedAt)
        }
        recordReduxDiff(diffDuration)
        if (diffDuration >= SLOW_DIFF_MS) {
          logger.warn(`Diffing the store for the UI took ${diffDuration}ms.`)
        }

        if (diff !== undefined) {
          updateFn(newState, [diff])
        }
      }
      releaseLock()
    },
    30,
    { maxWait: 30, trailing: true },
  )

  wrapStore(baseStore, {
    serializer: encodeJSON,
    deserializer: decodeJSON,
    diffStrategy: (oldObj, newObj, forceUpdate) => {
      if (!storeUpdateLock) {
        storeUpdateLock = new Promise((resolve) => {
          releaseLock = () => {
            resolve()
            storeUpdateLock = null
          }
        })
      }

      queueUpdate(oldObj, newObj, forceUpdate)

      // Return no diffs as we're manually handling these inside `queueUpdate`
      return []
    },
    dispatchResponder: async (
      dispatchResult: Promise<unknown> | unknown,
      send: (param: { error: string | null; value: unknown | null }) => void,
    ) => {
      try {
        // if dispatch is a thunk, wait for the result
        const result = await dispatchResult

        // By this time, all pending updates should've been tracked.
        // since we're dealing with a thunk, we need to wait for
        // the store to be updated
        const waitStartedAt = Date.now()
        await storeUpdateLock
        const waited = Date.now() - waitStartedAt
        if (waited >= SLOW_UPDATE_WAIT_MS) {
          logger.warn(
            `A dispatch's reply waited ${waited}ms for store updates to reach the UI.`,
          )
        }

        send({
          error: null,
          value: encodeJSON(result),
        })
      } catch (error) {
        logger.error(
          "Error awaiting and dispatching redux store result: ",
          error,
        )

        // Store could still have been updated if there was an error
        await storeUpdateLock

        send({
          error: encodeJSON(error),
          value: null,
        })
      }
    },
  })

  return baseStore
}

export type ReduxStoreType = ReturnType<typeof initializeStore>
