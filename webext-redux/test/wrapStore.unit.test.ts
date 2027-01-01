import { DiffStrategy, DispatchResponder, createWrapStore } from "../src"
import {
  DISPATCH_TYPE,
  FETCH_STATE_TYPE,
  PATCH_STATE_TYPE,
  STATE_TYPE,
} from "../src/constants"
import { OTHER_SENDERS, POPUP, installFakeBrowser } from "./fake-browser"

const channelName = "test"

describe("wrapStore", () => {
  let fakeBrowser: ReturnType<typeof installFakeBrowser>
  let state: Record<string, unknown>
  let notifySubscriber: () => void
  let dispatch: ReturnType<typeof jest.fn>
  let dispatchResponder: ReturnType<typeof jest.fn<DispatchResponder>>

  beforeEach(() => {
    fakeBrowser = installFakeBrowser()
    state = { a: 1 }
    dispatch = jest.fn(() => "result")
    dispatchResponder = jest.fn<DispatchResponder>()
  })

  afterEach(() => {
    fakeBrowser.restore()
  })

  const wrap = (
    diffStrategy: DiffStrategy = (_, newState) => [newState],
    wrapStore = createWrapStore({ channelName }),
  ) =>
    wrapStore(
      {
        dispatch: dispatch as never,
        getState: () => state,
        subscribe: (subscriber) => {
          notifySubscriber = subscriber
          return () => {}
        },
      },
      {
        serializer: JSON.stringify,
        deserializer: JSON.parse,
        diffStrategy,
        dispatchResponder,
      },
    )

  const sentMessages = () =>
    fakeBrowser.sendMessage.mock.calls.map(([message]) => message)

  const action = {
    type: DISPATCH_TYPE,
    channelName,
    payload: '{"type":"a"}',
  }
  const stateRequest = { type: FETCH_STATE_TYPE, channelName }

  describe("sending state", () => {
    it("sends the whole state, then diffs of its changes", () => {
      wrap()
      state = { a: 2 }
      notifySubscriber()

      expect(sentMessages()).toEqual([
        {
          type: STATE_TYPE,
          channelName,
          messageId: expect.any(String),
          payload: '{"a":1}',
        },
        {
          type: PATCH_STATE_TYPE,
          channelName,
          messageId: expect.any(String),
          payload: '[{"a":2}]',
        },
      ])
      expect(new Set(sentMessages().map((m) => m.messageId)).size).toBe(2)
    })

    it("compares with the last state it sent", () => {
      const diffStrategy = jest.fn<DiffStrategy>(() => [])
      wrap(diffStrategy)

      const newState = { a: 2 }
      state = newState
      notifySubscriber()
      // Nothing was sent, so the next diff still starts from the first state.
      expect(sentMessages()).toHaveLength(1)

      notifySubscriber()
      const [oldState, , sendPatch] = diffStrategy.mock.calls[1]
      expect(oldState).toEqual({ a: 1 })

      sendPatch(newState, ["diff"])
      expect(sentMessages()[1].payload).toBe('["diff"]')

      notifySubscriber()
      expect(diffStrategy.mock.calls[2][0]).toBe(newState)
    })

    it("doesn't send state to tabs", () => {
      wrap()
      notifySubscriber()

      expect(fakeBrowser.tabsSendMessage).not.toHaveBeenCalled()
    })
  })

  describe("answering extension pages", () => {
    it("sends the serialized state", async () => {
      wrap()
      const { sendResponse, willRespond } = await fakeBrowser.deliver(
        stateRequest,
        POPUP,
      )

      expect(willRespond).toBe(true)
      expect(sendResponse.mock.calls).toEqual([
        [{ type: FETCH_STATE_TYPE, payload: '{"a":1}' }],
      ])
    })

    it("dispatches actions, and leaves the answer to the responder", async () => {
      wrap()
      const { sendResponse, willRespond } = await fakeBrowser.deliver(
        action,
        POPUP,
      )

      expect(willRespond).toBe(true)
      expect(dispatch.mock.calls).toEqual([[{ type: "a", _sender: POPUP }]])
      expect(dispatchResponder.mock.calls).toEqual([["result", sendResponse]])
    })

    it("gives the responder the message of an error a dispatch throws", async () => {
      dispatch.mockImplementation(() => {
        throw new Error("It broke")
      })
      wrap()
      await fakeBrowser.deliver(action, POPUP)

      await expect(dispatchResponder.mock.calls[0][0]).rejects.toBe("It broke")
    })

    it("handles messages from before the store was wrapped", async () => {
      const wrapStore = createWrapStore({ channelName })
      const { sendResponse } = await fakeBrowser.deliver(stateRequest, POPUP)
      expect(sendResponse).not.toHaveBeenCalled()

      wrap(undefined, wrapStore)
      await Promise.resolve()
      expect(sendResponse).toHaveBeenCalledTimes(1)
    })

    it("ignores other channels", async () => {
      wrap()
      const { willRespond } = await fakeBrowser.deliver(
        { ...action, channelName: "other" },
        POPUP,
      )

      expect(willRespond).toBe(false)
      expect(dispatch).not.toHaveBeenCalled()
    })
  })

  it.each(OTHER_SENDERS)(
    "ignores dispatches and state requests from %s",
    async (_, sender) => {
      wrap()
      const answers = [
        await fakeBrowser.deliver(action, sender),
        await fakeBrowser.deliver(stateRequest, sender),
      ]

      expect(dispatch).not.toHaveBeenCalled()
      answers.forEach(({ sendResponse, willRespond }) => {
        expect(willRespond).toBe(false)
        expect(sendResponse).not.toHaveBeenCalled()
      })
    },
  )
})
