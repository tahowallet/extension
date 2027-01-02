import type { AnyAction, Store as ReduxStore } from "@reduxjs/toolkit"
import {
  DEFAULT_CHANNEL_NAME,
  DISPATCH_TYPE,
  FETCH_STATE_TYPE,
  PATCH_STATE_TYPE,
  STATE_TYPE,
} from "../constants"
import { PayloadTransformer, transformPayload } from "../serialization"
import { BrowserAPI, Message, getBrowserAPI } from "../util"

const BACKGROUND_ERROR_PREFIX =
  "\nLooks like there is an error in the background page. " +
  "You might want to inspect your background page for more details.\n"

/** Returns the given state with the diff from a patch message applied. */
export type PatchStrategy = (state: any, diff: any) => any

/**
 * A stand-in for the background's Redux store in an extension page. It keeps
 * a copy of the state, which the background's messages update, and sends the
 * actions it's given to the background.
 */
export default class Store<S = any> implements Omit<
  ReduxStore<S, AnyAction>,
  "dispatch"
> {
  // Part of the type of a Redux store, for observable libraries. Nothing here
  // uses one, so it isn't implemented.
  declare [Symbol.observable]: ReduxStore<
    S,
    AnyAction
  >[typeof Symbol.observable]

  private readonly browserAPI: BrowserAPI = getBrowserAPI()

  private readonly channelName: string

  private readonly serializer: PayloadTransformer

  private readonly deserializer: PayloadTransformer

  private readonly patchStrategy: PatchStrategy

  private readonly readyPromise: Promise<void>

  private resolveReady: () => void = () => {}

  private isReady = false

  private listeners: (() => void)[] = []

  private state: S = {} as S

  /**
   * @param options.channelName The name of the channel for this store.
   * @param options.serializer Serializes the payloads of outgoing messages.
   * @param options.deserializer Deserializes the payloads of incoming ones.
   * @param options.patchStrategy Applies the diffs that the `diffStrategy` of
   *        the wrapped store makes.
   */
  constructor({
    channelName = DEFAULT_CHANNEL_NAME,
    serializer,
    deserializer,
    patchStrategy,
  }: {
    channelName?: string
    serializer: PayloadTransformer
    deserializer: PayloadTransformer
    patchStrategy: PatchStrategy
  }) {
    this.channelName = channelName
    this.serializer = serializer
    this.deserializer = deserializer
    this.patchStrategy = patchStrategy
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve
    })

    // React and Redux helpers call these without the store.
    this.dispatch = this.dispatch.bind(this)
    this.getState = this.getState.bind(this)
    this.subscribe = this.subscribe.bind(this)

    this.listenForState()

    this.browserAPI.runtime.sendMessage(
      { type: FETCH_STATE_TYPE, channelName },
      undefined,
      (response?: Message) => {
        if (response?.type === FETCH_STATE_TYPE) {
          this.setInitialState(this.deserializer(response.payload) as S)
        }
      },
    )
  }

  private listenForState(): void {
    // Applying the same diff twice can leave the state invalid, so each
    // message is handled once.
    const handledMessageIDs = new Set<string | undefined>()

    this.browserAPI.runtime.onMessage.addListener((message) => {
      if (
        message?.channelName !== this.channelName ||
        (message.type !== STATE_TYPE && message.type !== PATCH_STATE_TYPE) ||
        handledMessageIDs.has(message.messageId)
      ) {
        return
      }

      handledMessageIDs.add(message.messageId)

      const { payload } = transformPayload(message, this.deserializer)

      if (message.type === STATE_TYPE) {
        this.setInitialState(payload)
      } else {
        this.patchState(payload)
      }
    })
  }

  private setInitialState(state: S): void {
    this.state = state
    this.notifyListeners()

    this.isReady = true
    this.resolveReady()
  }

  private patchState(diff: unknown): void {
    // A patch only makes sense on top of the initial state.
    if (!this.isReady) {
      return
    }

    this.state = this.patchStrategy(this.state, diff)
    this.notifyListeners()
  }

  private notifyListeners(): void {
    this.listeners.forEach((listener) => listener())
  }

  /** Resolves once the store has the background's state. */
  ready(): Promise<void> {
    return this.readyPromise
  }

  /**
   * Calls the listener after every state change, until the returned function
   * is called.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.push(listener)

    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener)
    }
  }

  getState(): S {
    return this.state
  }

  /** Does nothing: the reducer runs in the background. */
  // oxlint-disable-next-line class-methods-use-this
  replaceReducer(): void {}

  /**
   * Sends an action to the background.
   *
   * Note that the types follow Redux, which returns the action. What this
   * returns is a promise, which settles with the result of the dispatch in
   * the background.
   */
  dispatch<A>(action: A): A {
    const message = transformPayload(
      {
        type: DISPATCH_TYPE,
        channelName: this.channelName,
        payload: action,
      },
      this.serializer,
    )

    return new Promise((resolve, reject) => {
      this.browserAPI.runtime.sendMessage(message, null, (response) => {
        if (!response) {
          const { lastError } = this.browserAPI.runtime
          reject(
            Object.assign(
              new Error(`${BACKGROUND_ERROR_PREFIX}${lastError?.message}`),
              lastError,
            ),
          )
          return
        }

        const { error } = response

        if (error) {
          reject(
            Object.assign(
              new Error(`${BACKGROUND_ERROR_PREFIX}${error}`),
              error,
            ),
          )
          return
        }

        let { value } = response

        try {
          value = this.deserializer(value)
        } catch {
          // The value wasn't serialized, so it's used as it is.
        }

        resolve(value && value.payload)
      })
    }) as A
  }
}
