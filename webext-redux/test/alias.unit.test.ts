import { alias } from "../src"

describe("alias", () => {
  const middleware = alias({
    GET_SESSION: ({ payload }) => ({
      type: "GET_SESSION_ALIAS",
      payload: { ...payload, alias: true },
    }),
  })

  const dispatch = (action: unknown) => {
    const next = jest.fn()
    middleware({ dispatch: jest.fn(), getState: jest.fn() })(next)(action)
    return next.mock.calls
  }

  it("replaces actions that have an alias", () => {
    expect(dispatch({ type: "GET_SESSION", payload: { user: 1 } })).toEqual([
      [{ type: "GET_SESSION_ALIAS", payload: { user: 1, alias: true } }],
    ])
  })

  it("passes other actions on", () => {
    const action = { type: "OTHER" }
    expect(dispatch(action)).toEqual([[action]])
  })
})
