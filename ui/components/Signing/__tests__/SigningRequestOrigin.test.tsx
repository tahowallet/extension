import React from "react"
import { within } from "@testing-library/react"
import { renderWithProviders } from "../../../tests/test-utils"
import { initializeStoreForTest } from "../../../tests/store"
import { setSigningRequestOrigin } from "@tallyho/tally-background/redux-slices/signing"
import SignerBaseFrame from "../Signer/SignerBaseFrame"

const renderFrame = (origin?: string) => {
  const store = initializeStoreForTest()
  if (origin !== undefined) {
    store.dispatch(setSigningRequestOrigin(origin))
  }
  return renderWithProviders(
    <SignerBaseFrame
      signingActionLabel="Sign"
      onConfirm={() => {}}
      onReject={() => {}}
    >
      <div>details</div>
    </SignerBaseFrame>,
    { store },
  )
}

describe("SigningRequestOrigin in the signer footer", () => {
  it("shows the requesting site above the Reject and Sign buttons", () => {
    const ui = renderFrame("https://app.example.xyz")

    const footer = ui.container.querySelector("footer") as HTMLElement
    const line = within(footer).getByText("app.example.xyz")
    expect(line.parentElement).toHaveTextContent("Request from app.example.xyz")
    expect(footer.firstElementChild).toBe(line.parentElement)
  })

  it("shows no line for a request the wallet sends itself", () => {
    const ui = renderFrame()

    expect(ui.queryByText(/Request from/)).not.toBeInTheDocument()
  })
})
