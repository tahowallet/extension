import {
  hasCallData,
  selectIsTransactionAnnotationPending,
  selectIsTransactionAnnotationSlow,
} from "@tallyho/tally-background/redux-slices/selectors/transactionConstructionSelectors"
import React, { ReactElement } from "react"
import { TransactionSignatureSummaryProps } from "./TransactionSignatureSummaryProps"
import TransferSummary from "./TransferSummary"
import SpendApprovalSummary from "./SpendApprovalSummary"
import SwapAssetSummary from "./SwapAssetSummary"
import TransactionSignatureSummaryDefault from "./TransactionSignatureSummaryDefault"
import ContractInteractionSummary from "./ContractInteractionSummary"
import { useBackgroundSelector } from "../../../../../hooks"

/**
 * Creates transaction type-specific summary blocks for use in parent
 * components. Uses enriched transaction annotations for most rich summary
 * blocks.
 */
export default function TransactionSignatureSummary({
  transactionRequest,
  annotation,
}: TransactionSignatureSummaryProps): ReactElement {
  const isAnnotationPending = useBackgroundSelector(
    selectIsTransactionAnnotationPending,
  )
  const isAnnotationSlow = useBackgroundSelector(
    selectIsTransactionAnnotationSlow,
  )
  let pendingAnalysis: "analyzing" | "slow" | undefined
  if (isAnnotationPending) {
    pendingAnalysis = isAnnotationSlow ? "slow" : "analyzing"
  }

  switch (annotation?.type) {
    case "asset-swap":
      return (
        <SwapAssetSummary
          transactionRequest={transactionRequest}
          annotation={annotation}
        />
      )
    case "asset-approval":
      return (
        <SpendApprovalSummary
          transactionRequest={transactionRequest}
          annotation={annotation}
        />
      )
    case "asset-transfer":
      return (
        <TransferSummary
          transactionRequest={transactionRequest}
          annotation={annotation}
        />
      )
    case "contract-interaction":
      return (
        <ContractInteractionSummary
          transactionRequest={transactionRequest}
          annotation={annotation}
        />
      )
    default:
      // With no annotation, a request that carries call data is still a
      // contract call. Showing it as a base asset transfer hides what the
      // call does, such as a token approval.
      return hasCallData(transactionRequest.input) ? (
        <ContractInteractionSummary
          transactionRequest={transactionRequest}
          annotation={undefined}
          analysis={pendingAnalysis ?? "failed"}
        />
      ) : (
        <TransactionSignatureSummaryDefault
          transactionRequest={transactionRequest}
          annotation={annotation}
          analysis={pendingAnalysis}
        />
      )
  }
}
