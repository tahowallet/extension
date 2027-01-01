import { Store } from "../src"
import {
  DISPATCH_TYPE,
  FETCH_STATE_TYPE,
  PATCH_STATE_TYPE,
  STATE_TYPE,
} from "../src/constants"
import { Message } from "../src/util"
import { BACKGROUND, installFakeBrowser } from "./fake-browser"

const channelName = "test"

describe("Store", () => {
  let fakeBrowser: ReturnType<typeof installFakeBrowser>

  beforeEach(() => {
    fakeBrowser = installFakeBrowser()
  })

  afterEach(() => {
    fakeBrowser.restore()
  })

  const createStore = () =>
    new Store({
      channelName,
      serializer: JSON.stringify,
      deserializer: JSON.parse,
      patchStrategy: (state, diff) => ({ ...state, ...diff }),
    })

  /** Answers the last message the store sent. */
  const respond = (response?: unknown) =>
    fakeBrowser.sendMessage.mock.lastCall?.[2]?.(response)

  const respondWithState = (state: unknown) =>
    respond({ type: FETCH_STATE_TYPE, payload: JSON.stringify(state) })

  let messageCount = 0
  const stateMessage = (
    type: string,
    payload: unknown,
    overrides: Partial<Message> = {},
  ): Message => {
    messageCount += 1
    return {
      type,
      channelName,
      messageId: `${messageCount}`,
      payload: JSON.stringify(payload),
      ...overrides,
    }
  }

  describe("its state", () => {
    it("is empty until the background answers, then the background's", async () => {
      const store = createStore()

      expect(fakeBrowser.sendMessage.mock.lastCall?.[0]).toEqual({
        type: FETCH_STATE_TYPE,
        channelName,
      })
      expect(store.getState()).toEqual({})

      respondWithState({ a: 1 })

      await store.ready()
      expect(store.getState()).toEqual({ a: 1 })
    })

    it("can also start from a state message", async () => {
      const store = createStore()

      await fakeBrowser.deliver(stateMessage(STATE_TYPE, { a: 1 }), BACKGROUND)

      await store.ready()
      expect(store.getState()).toEqual({ a: 1 })
    })

    it("changes with patches, through the patch strategy", async () => {
      const store = createStore()
      respondWithState({ a: 1, b: 1 })

      await fakeBrowser.deliver(
        stateMessage(PATCH_STATE_TYPE, { b: 2 }),
        BACKGROUND,
      )

      expect(store.getState()).toEqual({ a: 1, b: 2 })
    })

    it("ignores patches until it has the initial state", async () => {
      const store = createStore()

      await fakeBrowser.deliver(
        stateMessage(PATCH_STATE_TYPE, { b: 2 }),
        BACKGROUND,
      )

      expect(store.getState()).toEqual({})
    })

    it("handles each message once", async () => {
      const store = createStore()
      respondWithState({})
      const listener = jest.fn()
      store.subscribe(listener)
      const message = stateMessage(PATCH_STATE_TYPE, { a: 1 })

      await fakeBrowser.deliver(message, BACKGROUND)
      await fakeBrowser.deliver(message, BACKGROUND)

      expect(listener).toHaveBeenCalledTimes(1)
    })

    it("ignores other channels and other messages", async () => {
      const store = createStore()
      respondWithState({ a: 1 })

      await fakeBrowser.deliver(
        stateMessage(STATE_TYPE, { a: 2 }, { channelName: "other" }),
        BACKGROUND,
      )
      await fakeBrowser.deliver(
        stateMessage("other", { a: 2 }, { payload: "not JSON" }),
        BACKGROUND,
      )

      expect(store.getState()).toEqual({ a: 1 })
    })
  })

  describe("#subscribe()", () => {
    it("calls the listener on state changes until it unsubscribes", async () => {
      const store = createStore()
      const listener = jest.fn()
      const unsubscribe = store.subscribe(listener)

      respondWithState({ a: 1 })
      expect(listener).toHaveBeenCalledTimes(1)

      unsubscribe()
      await fakeBrowser.deliver(
        stateMessage(PATCH_STATE_TYPE, { a: 2 }),
        BACKGROUND,
      )
      expect(listener).toHaveBeenCalledTimes(1)
    })
  })

  describe("#dispatch()", () => {
    it("sends the serialized action and resolves with its payload", async () => {
      const result = createStore().dispatch({ type: "a" })

      expect(fakeBrowser.sendMessage.mock.lastCall?.[0]).toEqual({
        type: DISPATCH_TYPE,
        channelName,
        payload: '{"type":"a"}',
      })

      respond({ error: null, value: '{"payload":"hello"}' })
      expect(await (result as unknown)).toBe("hello")
    })

    it("resolves with results that aren't serialized", async () => {
      const result = createStore().dispatch({ type: "a" })

      respond({ error: null, value: { payload: "hello" } })
      expect(await (result as unknown)).toBe("hello")
    })

    it("resolves with undefined when there is no result", async () => {
      const result = createStore().dispatch({ type: "a" })

      respond({ error: null, value: undefined })
      expect(await (result as unknown)).toBeUndefined()
    })

    it("rejects with the background's error", async () => {
      const result = createStore().dispatch({ type: "a" })

      respond({ error: "It broke", value: null })
      await expect(result as unknown as Promise<unknown>).rejects.toThrow(
        "It broke",
      )
    })

    it("rejects with the browser's error when nothing answers", async () => {
      const result = createStore().dispatch({ type: "a" })

      fakeBrowser.runtime.lastError = { message: "No receiver" }
      respond()
      await expect(result as unknown as Promise<unknown>).rejects.toThrow(
        "No receiver",
      )
    })
  })
})
