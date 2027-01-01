import sinon from "sinon"
import { createDeferredListener } from "../src/listener"

const filterAny = () => {
  return true
}

describe("createDeferredListener", () => {
  it("queues calls to the listener", async () => {
    const { setListener, listener } = createDeferredListener(filterAny)
    const spy = sinon.spy()

    // Trigger a couple of events
    listener("message", "sender", "sendResponse")
    listener("message2", "sender2", "sendResponse2")

    // Listener should receive previous messages
    setListener(spy)

    // Trigger more events
    listener("message3", "sender3", "sendResponse3")
    listener("message4", "sender4", "sendResponse4")

    // Wait for promise queue to clear
    await Promise.resolve()

    expect(spy.callCount).toBe(4)
    expect(spy.getCall(0).args).toStrictEqual([
      "message",
      "sender",
      "sendResponse",
    ])
    expect(spy.getCall(1).args).toStrictEqual([
      "message2",
      "sender2",
      "sendResponse2",
    ])
    expect(spy.getCall(2).args).toStrictEqual([
      "message3",
      "sender3",
      "sendResponse3",
    ])
    expect(spy.getCall(3).args).toStrictEqual([
      "message4",
      "sender4",
      "sendResponse4",
    ])
  })

  it("ignores messages that don't pass the filter", async () => {
    const filter = (message) => {
      return message === "message"
    }

    const { setListener, listener } = createDeferredListener(filter)
    const spy = sinon.spy()

    const result1 = listener("message", "sender", "sendResponse")
    const result2 = listener("message2", "sender2", "sendResponse2")

    expect(result1).toStrictEqual(true)
    expect(result2).toStrictEqual(undefined)

    setListener(spy)

    // Wait for promise queue to clear
    await Promise.resolve()

    expect(spy.callCount).toBe(1)
    expect(spy.getCall(0).args).toStrictEqual([
      "message",
      "sender",
      "sendResponse",
    ])
  })
})
