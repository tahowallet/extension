import sinon from "sinon"

import { createWrapStore } from "../src"
import shallowDiff from "../src/strategies/shallowDiff/diff"
import {
  DISPATCH_TYPE,
  FETCH_STATE_TYPE,
  STATE_TYPE,
  PATCH_STATE_TYPE,
} from "../src/constants"

const EXTENSION_ORIGIN = "chrome-extension://taho/"

describe("wrapStore", function () {
  const channelName = "test"

  // Other test files in the same process share this global.
  const originalSelf = global.self

  afterEach(function () {
    global.self = originalSelf
  })

  beforeEach(function () {
    global.self = {}
    const tabs = [1]

    // Mock chrome.runtime API
    self.chrome = {
      runtime: {
        getURL: (path) => `${EXTENSION_ORIGIN}${path}`,
        onMessage: {
          addListener: () => {},
        },
        onConnectExternal: {
          addListener: () => {},
        },
        sendMessage: () => {},
      },
      tabs: {
        query: (tabObject, cb) => {
          cb(tabs)
        },
        sendMessage: () => {},
      },
    }
  })

  function setupListeners() {
    const tabs = [1]
    const listeners = {
      onMessage: [],
      onConnectExternal: [],
    }

    self.chrome = {
      runtime: {
        getURL: (path) => `${EXTENSION_ORIGIN}${path}`,
        onMessage: {
          addListener: (fn) => listeners.onMessage.push(fn),
        },
        onConnectExternal: {
          addListener: (fn) => listeners.onConnectExternal.push(fn),
        },
        sendMessage: () => {},
      },
      tabs: {
        query: (tabObject, cb) => {
          cb(tabs)
        },
        sendMessage: () => {},
      },
    }

    return listeners
  }

  describe("on receiving messages", function () {
    let listeners, store, payload, message, sender, callback

    beforeEach(function () {
      listeners = setupListeners()
      store = {
        dispatch: sinon.spy(),
        subscribe: () => {
          return () => ({})
        },
        getState: () => ({}),
      }

      payload = {
        a: "a",
      }
      message = {
        type: DISPATCH_TYPE,
        channelName,
        payload,
      }
      sender = { url: `${EXTENSION_ORIGIN}popup.html` }
      callback = () => {} // noop.  Maybe should validate it is invoked?
    })

    it("should dispatch actions received on onMessage to store", async function () {
      const wrapStore = createWrapStore({ channelName })

      wrapStore(store)
      listeners.onMessage.forEach((l) => l(message, sender, callback))

      await Promise.resolve()

      expect(store.dispatch.calledOnce).toStrictEqual(true)
      expect(
        store.dispatch.alwaysCalledWith(
          Object.assign({}, payload, {
            _sender: sender,
          }),
        ),
      ).toBe(true)
    })

    it.each([
      ["a content script", { url: "https://dapp.test/" }],
      [
        "a page whose address contains the extension's",
        { url: "https://dapp.test/chrome-extension://taho/" },
      ],
      ["another extension", { url: "chrome-extension://other/popup.html" }],
      ["a sender without a URL", {}],
    ])(
      "should not answer dispatches or state requests from %s",
      async function (_, otherSender) {
        const sendResponse = sinon.spy()

        createWrapStore({ channelName })(store)
        listeners.onMessage.forEach((l) => {
          l(message, otherSender, sendResponse)
          l({ type: FETCH_STATE_TYPE, channelName }, otherSender, sendResponse)
        })

        await Promise.resolve()

        expect(store.dispatch.called).toBe(false)
        expect(sendResponse.called).toBe(false)
      },
    )

    it("should serialize the state it answers a request with", async function () {
      const sendResponse = sinon.spy()

      createWrapStore({ channelName })(store, { serializer: JSON.stringify })
      listeners.onMessage.forEach((l) =>
        l({ type: FETCH_STATE_TYPE, channelName }, sender, sendResponse),
      )

      await Promise.resolve()

      expect(sendResponse.args).toStrictEqual([
        [{ type: FETCH_STATE_TYPE, payload: "{}" }],
      ])
    })

    it("should not dispatch actions received on onMessage for other ports", function () {
      const wrapStore = createWrapStore({ channelName })

      wrapStore(store)
      message.channelName = channelName + "2"
      listeners.onMessage.forEach((l) => l(message, sender, callback))

      expect(store.dispatch.notCalled).toStrictEqual(true)
    })

    it("should deserialize incoming messages correctly", async function () {
      const deserializer = sinon.spy(JSON.parse)
      const wrapStore = createWrapStore({ channelName })

      wrapStore(store, { deserializer })
      message.payload = JSON.stringify(payload)
      listeners.onMessage.forEach((l) => l(message, sender, callback))

      await Promise.resolve()

      expect(deserializer.calledOnce).toStrictEqual(true)
      expect(
        store.dispatch.alwaysCalledWith(
          Object.assign({}, payload, {
            _sender: sender,
          }),
        ),
      ).toBe(true)
    })

    it("should not deserialize incoming messages for other ports", function () {
      const deserializer = sinon.spy(JSON.parse)
      const wrapStore = createWrapStore({ channelName })

      wrapStore(store, { deserializer })
      message.channelName = channelName + "2"
      message.payload = JSON.stringify(payload)
      listeners.onMessage.forEach((l) => l(message, sender, callback))

      expect(deserializer.called).toStrictEqual(false)
    })
  })

  it("should serialize initial state and subsequent patches correctly", function () {
    const sendMessage = (self.chrome.runtime.sendMessage = sinon.spy())

    // Mock store subscription
    const subscribers = []
    const store = {
      subscribe: (subscriber) => {
        subscribers.push(subscriber)
        return () => ({})
      },
      getState: () => ({}),
    }

    // Stub state access (the first access will be on
    // initialization, and the second will be on update)
    const firstState = { a: 1, b: 2 }
    const secondState = { a: 1, b: 3, c: 5 }

    sinon
      .stub(store, "getState")
      .onFirstCall()
      .returns(firstState)
      .onSecondCall()
      .returns(secondState)
      .onThirdCall()
      .returns(secondState)

    const serializer = (payload) => JSON.stringify(payload)
    const wrapStore = createWrapStore({ channelName })

    wrapStore(store, { serializer })

    // Simulate a state update by calling subscribers
    subscribers.forEach((subscriber) => subscriber())

    const expectedSetupMessage = {
      type: STATE_TYPE,
      channelName,
      payload: serializer(firstState),
    }
    const expectedPatchMessage = {
      type: PATCH_STATE_TYPE,
      channelName,
      payload: serializer(shallowDiff(firstState, secondState)),
    }

    expect(sendMessage.calledTwice).toStrictEqual(true)
    expect(sendMessage.firstCall.args[0]).toMatchObject(expectedSetupMessage)
    expect(sendMessage.secondCall.args[0]).toMatchObject(expectedPatchMessage)
  })

  it("should use the provided diff strategy", function () {
    const sendMessage = (self.chrome.runtime.sendMessage = sinon.spy())

    // Mock store subscription
    const subscribers = []
    const store = {
      subscribe: (subscriber) => {
        subscribers.push(subscriber)
        return () => ({})
      },
      getState: () => ({}),
    }

    // Stub state access (the first access will be on
    // initialization, and the second will be on update)
    const firstState = { a: 1, b: 2 }
    const secondState = { a: 1, b: 3, c: 5 }

    sinon
      .stub(store, "getState")
      .onFirstCall()
      .returns(firstState)
      .onSecondCall()
      .returns(secondState)
      .onThirdCall()
      .returns(secondState)

    // Create a fake diff strategy
    const diffStrategy = (oldObj, newObj) => [
      {
        type: "FAKE_DIFF",
        oldObj,
        newObj,
      },
    ]
    const wrapStore = createWrapStore({ channelName })

    wrapStore(store, { diffStrategy })

    // Simulate a state update by calling subscribers
    subscribers.forEach((subscriber) => subscriber())

    const expectedPatchMessage = {
      type: PATCH_STATE_TYPE,
      channelName,
      payload: diffStrategy(firstState, secondState),
    }

    expect(sendMessage.calledTwice).toStrictEqual(true)
    expect(sendMessage.secondCall.args[0]).toMatchObject(expectedPatchMessage)
  })

  describe("when validating options", function () {
    const store = {
      dispatch: sinon.spy(),
      subscribe: () => {
        return () => ({})
      },
      getState: () => ({}),
    }

    it("should use defaults if no options present", function () {
      expect(() => {
        const wrapStore = createWrapStore()

        wrapStore(store)
      }).not.toThrow()
    })

    it("should throw an error if serializer is not a function", function () {
      expect(() => {
        const wrapStore = createWrapStore({ channelName })

        wrapStore(store, { serializer: "abc" })
      }).toThrow(Error)
    })

    it("should throw an error if deserializer is not a function", function () {
      expect(() => {
        const wrapStore = createWrapStore({ channelName })

        wrapStore(store, { deserializer: "abc" })
      }).toThrow(Error)
    })

    it("should throw an error if diffStrategy is not a function", function () {
      expect(() => {
        const wrapStore = createWrapStore({ channelName })

        wrapStore(store, { diffStrategy: "abc" })
      }).toThrow(Error)
    })
  })

  it("should send state to extension pages and not to tabs", function () {
    const store = {
      dispatch: sinon.spy(),
      subscribe: () => () => ({}),
      getState: () => ({}),
    }
    self.chrome.runtime.sendMessage = sinon.spy()
    self.chrome.tabs.sendMessage = sinon.spy()

    createWrapStore({ channelName })(store)

    expect(self.chrome.runtime.sendMessage.calledOnce).toBe(true)
    expect(self.chrome.tabs.sendMessage.called).toBe(false)
  })

  it("should let the diff strategy send patches later", function () {
    const sendMessage = (self.chrome.runtime.sendMessage = sinon.spy())
    const subscribers = []
    const store = {
      subscribe: (subscriber) => subscribers.push(subscriber),
      getState: () => ({ a: 1 }),
    }
    let sendPatch
    const diffStrategy = (_oldObj, _newObj, send) => {
      sendPatch = send
      return []
    }

    createWrapStore({ channelName })(store, { diffStrategy })
    subscribers.forEach((subscriber) => subscriber())
    expect(sendMessage.callCount).toBe(1)

    sendPatch({ a: 1 }, ["diff"])
    expect(sendMessage.callCount).toBe(2)
    expect(sendMessage.secondCall.args[0]).toMatchObject({
      type: PATCH_STATE_TYPE,
      channelName,
      payload: ["diff"],
    })

    // Every message has its own ID, which stores use to handle it only once.
    const ids = sendMessage.args.map(([{ messageId }]) => messageId)
    expect(new Set(ids).size).toBe(2)
  })
})
