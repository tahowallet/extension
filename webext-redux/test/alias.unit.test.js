import sinon from "sinon"

import { alias } from "../src"

const getSessionAction = {
  type: "GET_SESSION",
  payload: {
    withUser: true,
  },
}

describe("#alias()", function () {
  const getSessionAlias = sinon.stub().returns({
      type: "GET_SESSION_ALIAS",
      payload: {
        withUser: true,
        alias: true,
      },
    }),
    aliases = alias({
      GET_SESSION: getSessionAlias,
    })

  it("should call an alias when matching action type", function () {
    const next = sinon.spy()

    aliases()(next)(getSessionAction)

    expect(next.args[0][0]).toBeDefined()
    expect(next.args[0][0].type).toStrictEqual("GET_SESSION_ALIAS")
    expect(next.args[0][0].payload).toStrictEqual({
      withUser: true,
      alias: true,
    })
  })

  it("should call original action if no matching alias", function () {
    const next = sinon.spy()

    aliases()(next)({
      type: "ACTION_2",
      payload: {
        actionStuff: true,
      },
    })

    expect(next.args[0][0]).toBeDefined()
    expect(next.args[0][0].type).toStrictEqual("ACTION_2")
    expect(next.args[0][0].payload).toStrictEqual({
      actionStuff: true,
    })
  })
})
