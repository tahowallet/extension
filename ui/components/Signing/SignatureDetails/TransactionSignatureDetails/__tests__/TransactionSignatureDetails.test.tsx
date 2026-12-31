import React from "react"
import { act, fireEvent } from "@testing-library/react"
import { ETHEREUM } from "@tallyho/tally-background/constants"
import { createTransactionRequest } from "@tallyho/tally-background/tests/factories"
import type { ContractInteraction } from "@tallyho/tally-background/services/enrichment"
import {
  initialState as transactionConstructionInitialState,
  transactionAnnotated,
  transactionAnnotationSlow,
} from "@tallyho/tally-background/redux-slices/transaction-construction"
import { renderWithProviders } from "../../../../../tests/test-utils"
import TransactionSignatureDetails from ".."

const POOL = "0x9eef87f4c08d8934cb2a3309df4dec5635338115"

const contractInteraction = (
  annotation: Partial<Omit<ContractInteraction, "type">> = {},
): ContractInteraction => ({
  type: "contract-interaction",
  timestamp: 0,
  blockTimestamp: undefined,
  contractInfo: {
    address: POOL,
    network: ETHEREUM,
    annotation: {
      timestamp: 0,
      hasCode: true,
      balance: {
        address: POOL,
        network: ETHEREUM,
        assetAmount: { asset: ETHEREUM.baseAsset, amount: 0n },
        dataSource: "local",
        retrievedAt: 0,
      },
    },
  },
  ...annotation,
})

const renderDetails = (
  annotation?: Partial<Omit<ContractInteraction, "type">>,
) =>
  renderWithProviders(
    <TransactionSignatureDetails
      transactionRequest={{
        ...createTransactionRequest({ to: POOL, input: "0xa9059cbb" }),
        annotation: contractInteraction(annotation),
      }}
    />,
  )

describe("TransactionSignatureDetails", () => {
  it("keeps contract interactions to Details and Raw data tabs", () => {
    const ui = renderDetails()

    expect(ui.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Details",
      "Raw data",
    ])
  })

  it("shows the simulation below the details", () => {
    const ui = renderDetails({ simulationStatus: "success" })

    const fee = ui.getByText("Estimated network fee")
    const simulation = ui.getByText("Simulation")
    // eslint-disable-next-line no-bitwise
    expect(
      fee.compareDocumentPosition(simulation) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(ui.getByText("Your account")).toBeInTheDocument()
  })

  it("warns about a revert once", () => {
    const ui = renderDetails({
      simulationStatus: "reverted",
      simulationRevertReason: "execution reverted: nope",
      warnings: ["simulation-reverted"],
    })

    expect(
      ui.getAllByText("Simulation shows this transaction will fail"),
    ).toHaveLength(1)
  })

  it("shows a call with no annotation as a contract interaction", () => {
    // An approve call whose annotation did not arrive must not read as a
    // transfer of 0 ETH to the token contract.
    const ui = renderWithProviders(
      <TransactionSignatureDetails
        transactionRequest={{
          ...createTransactionRequest({
            to: POOL,
            input:
              "0x095ea7b30000000000000000000000002222222222222222222222222222222222222222ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
          }),
          annotation: undefined,
        }}
      />,
    )

    expect(ui.getByText("Contract interaction")).toBeInTheDocument()
    expect(
      ui.getByTestId("transaction-kind-contract-interaction"),
    ).toBeInTheDocument()
    expect(ui.getByRole("status")).toHaveTextContent(
      "Analysis failed. Review raw data before signing.",
    )

    fireEvent.click(ui.getByRole("button", { name: "raw data" }))
    expect(ui.getByRole("tab", { name: "Raw data" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    expect(ui.queryByText("Spend Amount")).not.toBeInTheDocument()
  })

  it("shows a plain payment with no annotation as a transfer", () => {
    const ui = renderWithProviders(
      <TransactionSignatureDetails
        transactionRequest={{
          ...createTransactionRequest({ to: POOL, input: "0x", value: 1n }),
          annotation: undefined,
        }}
      />,
    )

    expect(ui.queryByText("Contract interaction")).not.toBeInTheDocument()
    expect(ui.getByText("Transfer")).toBeInTheDocument()
    expect(
      ui.getByTestId("transaction-kind-asset-transfer-send"),
    ).toBeInTheDocument()
    expect(ui.queryByRole("status")).not.toBeInTheDocument()
  })

  describe("while the annotation is pending", () => {
    const pendingState = {
      transactionConstruction: {
        ...transactionConstructionInitialState,
        isAnnotationPending: true,
      },
    }
    const pendingCall = {
      ...createTransactionRequest({ to: POOL, input: "0x095ea7b3" }),
      annotation: undefined,
    }

    it("shows a contract call with a spinner while it is analyzed", () => {
      const ui = renderWithProviders(
        <TransactionSignatureDetails transactionRequest={pendingCall} />,
        { preloadedState: pendingState },
      )

      expect(ui.getByText("Contract interaction")).toBeInTheDocument()
      expect(ui.getByRole("status")).toHaveTextContent("Analyzing transaction")
    })

    it("shows a plain send as a transfer with a spinner", () => {
      const ui = renderWithProviders(
        <TransactionSignatureDetails
          transactionRequest={{
            ...createTransactionRequest({ to: POOL, input: "0x", value: 1n }),
            annotation: undefined,
          }}
        />,
        { preloadedState: pendingState },
      )

      expect(ui.getByText("Transfer")).toBeInTheDocument()
      expect(ui.getByRole("status")).toHaveTextContent("Analyzing transaction")
    })

    it("warns once the analysis takes too long", () => {
      const ui = renderWithProviders(
        <TransactionSignatureDetails transactionRequest={pendingCall} />,
        { preloadedState: pendingState },
      )
      expect(ui.getByRole("status")).toHaveTextContent("Analyzing transaction")

      act(() => {
        ui.store.dispatch(transactionAnnotationSlow())
      })
      expect(ui.getByRole("status")).toHaveTextContent(
        "Analysis is taking too long",
      )
    })

    it("replaces the warning with the details when they arrive late", () => {
      const ui = renderWithProviders(
        <TransactionSignatureDetails transactionRequest={pendingCall} />,
        { preloadedState: pendingState },
      )
      act(() => {
        ui.store.dispatch(transactionAnnotationSlow())
      })
      expect(ui.getByRole("status")).toHaveTextContent(
        "Analysis is taking too long",
      )

      const annotation = contractInteraction()
      act(() => {
        ui.store.dispatch(transactionAnnotated(annotation))
      })
      ui.rerender(
        <TransactionSignatureDetails
          transactionRequest={{ ...pendingCall, annotation }}
        />,
      )

      expect(ui.queryByRole("status")).not.toBeInTheDocument()
      expect(ui.getByText("Contract interaction")).toBeInTheDocument()
    })
  })

  it("shows the ETH a contract call sends alongside the contract", () => {
    const ui = renderWithProviders(
      <TransactionSignatureDetails
        transactionRequest={{
          ...createTransactionRequest({
            to: POOL,
            input: "0xa9059cbb",
            value: 10n ** 18n,
          }),
          annotation: contractInteraction(),
        }}
      />,
    )

    expect(ui.getByText("Contract interaction")).toBeInTheDocument()
    expect(ui.getByText("Spend Amount")).toBeInTheDocument()
    expect(ui.getByText(/^1 ETH$/)).toBeInTheDocument()
  })
})
