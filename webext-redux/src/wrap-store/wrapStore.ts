import type { Store } from "@reduxjs/toolkit"
import {
  DEFAULT_CHANNEL_NAME,
  DISPATCH_TYPE,
  FETCH_STATE_TYPE,
  PATCH_STATE_TYPE,
  STATE_TYPE,
} from "../constants"
import { createDeferredListener } from "../listener"
import { PayloadTransformer, transformPayload } from "../serialization"
import { Message, createExtensionSenderCheck, getBrowserAPI } from "../util"

/**
 * Compares the last state sent to extension pages with the current one, and
 * returns the diff to send, or an empty array to send nothing.
 *
 * It can also return an empty array and call `sendPatch` itself later, as when
 * it batches updates.
 */
export type DiffStrategy = (
  oldState: any,
  newState: any,
  sendPatch: (newState: any, diff: unknown[]) => void,
) => unknown[]

/** Answers the page that dispatched an action, given the dispatch's result. */
export type DispatchResponder = (
  dispatchResult: any,
  send: (response: { error: string | null; value: any }) => void,
) => void

type WrapStoreOptions = {
  /** Serializes the payloads of outgoing messages. */
  serializer: PayloadTransformer
  /** Deserializes the payloads of incoming messages. */
  deserializer: PayloadTransformer
  diffStrategy: DiffStrategy
  dispatchResponder: DispatchResponder
}

/**
 * Returns a function that wraps a Redux store so that the stores in extension
 * pages can connect to it.
 *
 * Note that this must be called synchronously when the extension loads, or the
 * messages that woke the service worker are lost.
 *
 * @param options.channelName The name of the channel for this store.
 */
export default function createWrapStore({
  channelName = DEFAULT_CHANNEL_NAME,
}: { channelName?: string } = {}): (
  store: Pick<Store, "dispatch" | "getState" | "subscribe">,
  options: WrapStoreOptions,
) => void {
  const browserAPI = getBrowserAPI()
  const isExtensionSender = createExtensionSenderCheck(browserAPI)

  // Only this extension's own pages may read the state or dispatch actions.
  const stateRequests = createDeferredListener(
    (message, sender) =>
      message?.type === FETCH_STATE_TYPE &&
      message.channelName === channelName &&
      isExtensionSender(sender),
  )
  const dispatches = createDeferredListener(
    (message, sender) =>
      message?.type === DISPATCH_TYPE &&
      message.channelName === channelName &&
      isExtensionSender(sender),
  )

  browserAPI.runtime.onMessage.addListener(stateRequests.listener)
  browserAPI.runtime.onMessage.addListener(dispatches.listener)

  return (
    store,
    { serializer, deserializer, diffStrategy, dispatchResponder },
  ) => {
    let sentMessages = 0

    // State goes to extension pages only. Content scripts run in every site's
    // tab and read no store state, so a copy sent to a tab would only put
    // wallet state inside that site's page.
    const sendToPages = (message: Message) => {
      browserAPI.runtime.sendMessage(
        transformPayload(
          {
            ...message,
            channelName,
            messageId: `${Date.now()}-${sentMessages}`,
          },
          serializer,
        ),
        undefined,
        () => {
          // Reading the error tells the browser it's handled. There is one
          // whenever no extension page is open.
          void browserAPI.runtime.lastError
        },
      )
      sentMessages += 1
    }

    let sentState = store.getState()

    const sendPatch = (newState: unknown, diff: unknown[]) => {
      sentState = newState
      sendToPages({ type: PATCH_STATE_TYPE, payload: diff })
    }

    store.subscribe(() => {
      const newState = store.getState()
      const diff = diffStrategy(sentState, newState, sendPatch)

      if (diff.length > 0) {
        sendPatch(newState, diff)
      }
    })

    sendToPages({ type: STATE_TYPE, payload: sentState })

    stateRequests.setListener((_message, _sender, sendResponse) => {
      sendResponse({
        type: FETCH_STATE_TYPE,
        payload: serializer(store.getState()),
      })
    })

    dispatches.setListener((message, sender, sendResponse) => {
      const { payload } = transformPayload(message, deserializer)
      let dispatchResult: unknown

      try {
        dispatchResult = store.dispatch({ ...payload, _sender: sender })
      } catch (error) {
        // The message is what serializes; an error object would arrive empty.
        dispatchResult = Promise.reject(
          error instanceof Error ? error.message : error,
        )
      }

      dispatchResponder(dispatchResult, sendResponse)
    })
  }
}
