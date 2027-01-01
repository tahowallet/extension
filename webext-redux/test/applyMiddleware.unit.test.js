import sinon from "sinon"
import { Store, applyMiddleware } from "../src"

// Adapt tests from applyMiddleware spec from Redux
describe("applyMiddleware", function () {
  const channelName = "test"
  // simulates redux-thunk middleware
  const thunk =
    ({ dispatch, getState }) =>
    (next) =>
    (action) =>
      typeof action === "function" ? action(dispatch, getState) : next(action)

  // Other test files in the same process share this global.
  const originalSelf = global.self

  afterEach(function () {
    global.self = originalSelf
  })

  beforeEach(function () {
    global.self = {}

    // Mock chrome.runtime API
    self.chrome = {
      runtime: {
        sendMessage: () => {},
        onMessage: {
          addListener: () => {},
        },
      },
    }
  })

  it("warns when dispatching during middleware setup", () => {
    function dispatchingMiddleware(store) {
      store.dispatch({ type: "anything" })
      return (next) => (action) => next(action)
    }
    const middleware = [dispatchingMiddleware]

    expect(() => {
      applyMiddleware(
        new Store({ channelName, state: { a: "a" } }),
        ...middleware,
      )
    }).toThrow(Error)
  })

  it("wraps dispatch method with middleware once", () => {
    function test(spyOnMethods) {
      return (methods) => {
        spyOnMethods(methods)
        return (next) => (action) => next(action)
      }
    }

    const spy = sinon.spy()
    const store = applyMiddleware(new Store({ channelName }), test(spy), thunk)

    store.dispatch(() => ({ a: "a" }))

    expect(spy.calledOnce).toStrictEqual(true)

    expect(spy.args[0][0]).toHaveProperty("getState")
    expect(spy.args[0][0]).toHaveProperty("dispatch")
  })

  it("passes recursive dispatches through the middleware chain", () => {
    self.chrome.runtime.sendMessage = (data, options, cb) => {
      cb(data.payload)
    }
    function test(spyOnMethods) {
      return () => (next) => (action) => {
        spyOnMethods(action)
        return next(action)
      }
    }
    function asyncActionCreator(data) {
      return (dispatch) =>
        new Promise((resolve) =>
          setTimeout(() => {
            dispatch(() => data)
            resolve()
          }, 0),
        )
    }

    const spy = sinon.spy()
    const store = applyMiddleware(new Store({ channelName }), test(spy), thunk)

    return store.dispatch(asyncActionCreator({ a: "a" })).then(() => {
      expect(spy.args.length).toStrictEqual(2)
    })
  })

  it("passes through all arguments of dispatch calls from within middleware", () => {
    const spy = sinon.spy()
    const testCallArgs = ["test"]

    function multiArgMiddleware() {
      return (next) => (action, callArgs) => {
        if (Array.isArray(callArgs)) {
          return action(...callArgs)
        }
        return next(action)
      }
    }

    function dummyMiddleware({ dispatch }) {
      return (_next) => (action) => {
        return dispatch(action, testCallArgs)
      }
    }

    const store = applyMiddleware(
      new Store({ channelName }),
      multiArgMiddleware,
      dummyMiddleware,
    )

    store.dispatch(spy)
    expect(spy.args[0]).toStrictEqual(testCallArgs)
  })

  it("should be able to access getState from thunk", function () {
    const middleware = [thunk]
    const store = applyMiddleware(
      new Store({ channelName, state: { a: "a" } }),
      ...middleware,
    )

    expect(store.getState()).toStrictEqual({ a: "a" })
    store.dispatch((dispatch, getState) => {
      expect(getState()).toStrictEqual({ a: "a" })
    })
  })
})
