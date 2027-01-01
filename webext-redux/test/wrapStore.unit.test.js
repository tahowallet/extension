import sinon from "sinon"

import { createWrapStore } from "../src"
import shallowDiff from "../src/strategies/shallowDiff/diff"
import { DISPATCH_TYPE, STATE_TYPE, PATCH_STATE_TYPE } from "../src/constants"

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
      sender = {}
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
    const sendMessage = (self.chrome.tabs.sendMessage = sinon.spy())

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
    expect(sendMessage.firstCall.args[1]).toStrictEqual(expectedSetupMessage)
    expect(sendMessage.secondCall.args[1]).toStrictEqual(expectedPatchMessage)
  })

  it("should use the provided diff strategy", function () {
    const sendMessage = (self.chrome.tabs.sendMessage = sinon.spy())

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
    expect(sendMessage.secondCall.args[1]).toStrictEqual(expectedPatchMessage)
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

  it("should send a safety message to all tabs once initialized", function () {
    const tabs = [123, 456, 789, 1011, 1213]
    const tabResponders = []
    const store = {
      dispatch: sinon.spy(),
      subscribe: () => {
        return () => ({})
      },
      getState: () => ({}),
    }

    self.chrome = {
      runtime: {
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
        sendMessage: (tabId) => {
          tabResponders.push(tabId)
        },
      },
    }
    const wrapStore = createWrapStore({ channelName })

    wrapStore(store)

    expect(tabResponders.length).toBe(5)
  })
})
