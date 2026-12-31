import React from "react"
import { fireEvent, render } from "@testing-library/react"
import SharedButton from "../SharedButton"

describe("SharedButton", () => {
  it("ignores a click while disabled", () => {
    // CSS stops the mouse, but a focused button still receives a click from
    // Enter or Space, which reaches the handler as a click event.
    const onClick = jest.fn()
    const ui = render(
      <SharedButton type="primary" size="medium" isDisabled onClick={onClick}>
        Sign
      </SharedButton>,
    )

    const button = ui.getByRole("button", { name: "Sign" })
    button.focus()
    fireEvent.click(button)

    expect(onClick).not.toHaveBeenCalled()
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute("aria-disabled", "true")
  })

  it("passes a click on when disabled with hideEvents off", () => {
    const onClick = jest.fn()
    const ui = render(
      <SharedButton
        type="primary"
        size="medium"
        isDisabled
        hideEvents={false}
        onClick={onClick}
      >
        Reveal
      </SharedButton>,
    )

    fireEvent.click(ui.getByRole("button", { name: "Reveal" }))

    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
