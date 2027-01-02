import React from "react"
import { MemoryRouter } from "react-router-dom"
import { act, fireEvent, waitFor } from "@testing-library/react"
import { OPTIMISM } from "@tallyho/tally-background/constants"
import { initialState as signingInitialState } from "@tallyho/tally-background/redux-slices/signing"
import { MessageSigningRequest } from "@tallyho/tally-background/utils/signing"
import { SignerFrameProps } from "../Signer"
import { internalSignerUnlocked } from "@tallyho/tally-background/redux-slices/internal-signer"
import SignerInternalFrame from "../Signer/SignerInternal/SignerInternalFrame"
import { renderWithProviders } from "../../../tests/test-utils"

// The unlock form brings its own routing and background calls, none of which
// this test is about.
jest.mock("../../InternalSigner/InternalSignerUnlock", () => ({
  __esModule: true,
  default: () => <div>unlock form</div>,
}))

beforeEach(() => {
  jest.spyOn(document, "hasFocus").mockReturnValue(true)
  // Sign unlocks after the shortest random delay, half a second.
  jest.spyOn(Math, "random").mockReturnValue(0)
})

const pressSignOnceUnlocked = async (
  ui: ReturnType<typeof renderWithProviders>,
) => {
  const button = ui.getByRole("button", { name: "Sign" })
  await waitFor(() => expect(button).not.toBeDisabled())
  fireEvent.click(button)
}

afterEach(() => {
  jest.restoreAllMocks()
})

const messageRequest = (rawSigningData: string) =>
  ({
    rawSigningData,
    account: { address: "0x0", network: OPTIMISM },
  }) as unknown as MessageSigningRequest

const signedData: string[] = []

const frameFor = (request: MessageSigningRequest) => (
  <MemoryRouter>
    <SignerInternalFrame
      // The frame reads only the props below; the rest of a signer's details
      // would be noise here.
      {...({} as SignerFrameProps<MessageSigningRequest>)}
      request={request}
      signActionCreator={
        // A thunk, so the frame's dispatch returns a promise as it does with
        // the real sign actions.
        (() => async () => {
          signedData.push(request.rawSigningData)
        }) as never
      }
      rejectActionCreator={(() => ({ type: "test/reject" })) as never}
      signingActionLabelI18nKey="signTransaction.confirmButtonLabel"
    >
      <div>details</div>
    </SignerInternalFrame>
  </MemoryRouter>
)

const renderLockedFrame = (request: MessageSigningRequest) =>
  renderWithProviders(frameFor(request), {
    preloadedState: {
      internalSigner: { status: "locked" } as never,
      signing: { ...signingInitialState, signDataRequest: request },
    },
  })

describe("SignerInternalFrame", () => {
  beforeEach(() => {
    signedData.length = 0
  })

  it("returns to the prompt when the request changes while the wallet unlocks", async () => {
    const shown = messageRequest("0x01")
    const ui = renderLockedFrame(shown)

    await pressSignOnceUnlocked(ui)
    expect(ui.getByText("unlock form")).toBeInTheDocument()

    // Another request reaches the slot behind the unlock form.
    ui.rerender(frameFor(messageRequest("0x02")))

    expect(ui.queryByText("unlock form")).not.toBeInTheDocument()
    expect(ui.getByRole("button", { name: "Sign" })).toBeInTheDocument()

    act(() => {
      ui.store.dispatch(internalSignerUnlocked())
    })
    expect(signedData).toEqual([])
  })

  it("signs the request shown at the press once the wallet unlocks", async () => {
    const shown = messageRequest("0x01")
    const ui = renderLockedFrame(shown)

    await pressSignOnceUnlocked(ui)

    // A new object with the same content, as a fee update produces.
    ui.rerender(frameFor(messageRequest("0x01")))
    expect(ui.getByText("unlock form")).toBeInTheDocument()

    act(() => {
      ui.store.dispatch(internalSignerUnlocked())
    })
    expect(signedData).toEqual(["0x01"])
  })
})
