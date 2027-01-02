import React from "react"
import { act, fireEvent, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { OPTIMISM } from "@tallyho/tally-background/constants"
import { initialState as networksInitialState } from "@tallyho/tally-background/redux-slices/networks"
import {
  initialState as transactionConstructionInitialState,
  TransactionConstructionStatus,
  transactionAnnotated,
  transactionAnnotationSlow,
} from "@tallyho/tally-background/redux-slices/transaction-construction"
import { initialState as signingInitialState } from "@tallyho/tally-background/redux-slices/signing"
import SignerBaseFrame from "../Signer/SignerBaseFrame"
import { renderWithProviders } from "../../../tests/test-utils"

const SIGN_LABEL = "Sign"

// The sign button holds itself back for a moment whenever the window loses
// focus, and jsdom reports a document that never had it.
beforeEach(() => {
  jest.spyOn(document, "hasFocus").mockReturnValue(true)
  // Sign unlocks after the shortest random delay, half a second.
  jest.spyOn(Math, "random").mockReturnValue(0)
})

afterEach(() => {
  jest.restoreAllMocks()
})

type Options = {
  /**
   * Present for a transaction request, absent for a message or typed-data one,
   * exactly as the real slice has it.
   */
  transactionNetwork?: typeof OPTIMISM
  unreachableChainID?: string
}

const renderFrame = ({ transactionNetwork, unreachableChainID }: Options) => {
  const isTransaction = transactionNetwork !== undefined

  return renderWithProviders(
    <MemoryRouter>
      <SignerBaseFrame
        signingActionLabel={SIGN_LABEL}
        onConfirm={() => {}}
        onReject={() => {}}
      >
        <div>details</div>
      </SignerBaseFrame>
    </MemoryRouter>,
    {
      preloadedState: {
        networks: {
          ...networksInitialState,
          unreachableNetworks:
            unreachableChainID === undefined
              ? {}
              : { [unreachableChainID]: true },
        },
        // The signing button unlocks on a loaded transaction or a pending
        // message request, so a frame rendered without either would be
        // disabled for reasons that have nothing to do with reachability.
        transactionConstruction: {
          ...transactionConstructionInitialState,
          status: isTransaction
            ? TransactionConstructionStatus.Loaded
            : transactionConstructionInitialState.status,
          // Only the network is read on this path; the rest of a request would
          // be noise here.
          transactionRequest: isTransaction
            ? ({ network: transactionNetwork } as never)
            : undefined,
        },
        signing: {
          ...signingInitialState,
          // A message-signing request carries the account it is for, and the
          // account carries the network — the same unreachable one.
          signDataRequest: isTransaction
            ? undefined
            : ({
                rawSigningData: "0x00",
                account: { address: "0x0", network: OPTIMISM },
              } as never),
        },
      },
    },
  )
}

const signButton = (ui: ReturnType<typeof renderFrame>) =>
  ui.getByRole("button", { name: SIGN_LABEL })

// SharedButton disables itself with a class and suppressed pointer events
// rather than the DOM attribute, so that is what there is to assert on.
const expectSignable = async (ui: ReturnType<typeof renderFrame>) =>
  waitFor(() => expect(signButton(ui)).not.toHaveClass("disabled"))

const expectNotSignable = (ui: ReturnType<typeof renderFrame>) =>
  expect(signButton(ui)).toHaveClass("disabled")

describe("SignerBaseFrame", () => {
  it("signs a transaction on a network that answers", async () => {
    const ui = renderFrame({ transactionNetwork: OPTIMISM })

    await expectSignable(ui)
  })

  it("refuses to sign a transaction on a network it cannot read", () => {
    // Neither the fee estimate nor the account's transaction count can be
    // confirmed, and both are part of what the user would be signing.
    const ui = renderFrame({
      transactionNetwork: OPTIMISM,
      unreachableChainID: OPTIMISM.chainID,
    })

    // The warning icon lives on the network in the top bar, which this frame
    // does not render; here the button and its tooltip carry the message.
    expectNotSignable(ui)
  })

  it("still signs a message on a network it cannot read", async () => {
    // This frame is shared with message and typed-data signing, neither of
    // which needs anything from the chain, so neither should be blocked by it.
    const ui = renderFrame({ unreachableChainID: OPTIMISM.chainID })

    await expectSignable(ui)
  })

  it("leaves an unrelated network's outage out of it", async () => {
    const ui = renderFrame({
      transactionNetwork: OPTIMISM,
      unreachableChainID: "137",
    })

    await expectSignable(ui)
  })
})

describe("SignerBaseFrame while a contract call is analyzed", () => {
  const APPROVE_CALL = "0x095ea7b3"

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  const renderPending = (input: string) => {
    const onConfirm = jest.fn()
    const ui = renderWithProviders(
      <MemoryRouter>
        <SignerBaseFrame
          signingActionLabel={SIGN_LABEL}
          onConfirm={onConfirm}
          onReject={() => {}}
        >
          <div>details</div>
        </SignerBaseFrame>
      </MemoryRouter>,
      {
        preloadedState: {
          networks: networksInitialState,
          transactionConstruction: {
            ...transactionConstructionInitialState,
            status: TransactionConstructionStatus.Loaded,
            transactionRequest: {
              network: OPTIMISM,
              input,
              annotation: undefined,
            } as never,
            isAnnotationPending: true,
          },
          signing: signingInitialState,
        },
      },
    )
    // A click is also what Enter or Space sends to a focused button.
    const pressSign = () => fireEvent.click(signButton(ui))
    return { ui, onConfirm, pressSign }
  }

  // After the hold ends, Sign waits up to 2 seconds before it unlocks.
  const expectUnlockAfterDelay = (
    ui: ReturnType<typeof renderPending>["ui"],
    pressSign: () => void,
    onConfirm: ReturnType<typeof jest.fn>,
  ) => {
    expect(signButton(ui)).toBeDisabled()
    pressSign()
    expect(onConfirm).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(2_000)
    })
    expect(signButton(ui)).not.toBeDisabled()
    pressSign()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  }

  it("holds Sign while the call is analyzed", () => {
    const { ui, onConfirm, pressSign } = renderPending(APPROVE_CALL)

    expect(signButton(ui)).toBeDisabled()
    pressSign()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it("delays Sign after details that arrive quickly", () => {
    const { ui, onConfirm, pressSign } = renderPending(APPROVE_CALL)

    act(() => {
      ui.store.dispatch(
        transactionAnnotated({
          type: "contract-interaction",
          timestamp: 0,
        } as never),
      )
    })

    expectUnlockAfterDelay(ui, pressSign, onConfirm)
  })

  it("delays Sign after a failed lookup", () => {
    const { ui, onConfirm, pressSign } = renderPending(APPROVE_CALL)

    act(() => {
      ui.store.dispatch(transactionAnnotated(undefined))
    })

    expectUnlockAfterDelay(ui, pressSign, onConfirm)
  })

  it("delays Sign after the analysis turns slow", () => {
    const { ui, onConfirm, pressSign } = renderPending(APPROVE_CALL)

    act(() => {
      ui.store.dispatch(transactionAnnotationSlow())
    })

    expectUnlockAfterDelay(ui, pressSign, onConfirm)
  })

  it("leaves Sign on a plain send alone", () => {
    const { ui } = renderPending("0x")

    act(() => {
      jest.advanceTimersByTime(500)
    })
    expect(signButton(ui)).not.toBeDisabled()
  })

  it("delays Sign when the prompt opens with its details", () => {
    const { ui, onConfirm, pressSign } = renderPending("0x")

    expect(signButton(ui)).toBeDisabled()
    pressSign()
    expect(onConfirm).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(500)
    })
    pressSign()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
