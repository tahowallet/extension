import { unitPricePointForPricePoint } from "@tallyho/tally-background/assets"
import { selectAssetPricePoint } from "@tallyho/tally-background/redux-slices/prices"
import { selectMainCurrencySymbol } from "@tallyho/tally-background/redux-slices/selectors"
import {
  enrichAssetAmountWithDecimalValues,
  heuristicDesiredDecimalsForUnitPrice,
} from "@tallyho/tally-background/redux-slices/utils/asset-utils"
import React, { ReactElement } from "react"
import { TransactionSignatureSummaryProps } from "./TransactionSignatureSummaryProps"
import { useBackgroundSelector } from "../../../../../hooks"
import { TransferSummaryBase } from "./TransferSummary"

/** The base asset amount a transaction request sends, ready to display. */
export function useBaseAssetAmount(
  transactionRequest: TransactionSignatureSummaryProps["transactionRequest"],
) {
  const { network } = transactionRequest

  const mainCurrencySymbol = useBackgroundSelector(selectMainCurrencySymbol)
  const baseAssetPricePoint = useBackgroundSelector((state) =>
    selectAssetPricePoint(state.prices, network.baseAsset, mainCurrencySymbol),
  )
  return enrichAssetAmountWithDecimalValues(
    {
      asset: network.baseAsset,
      amount: transactionRequest.value,
    },
    heuristicDesiredDecimalsForUnitPrice(
      2,
      typeof baseAssetPricePoint !== "undefined"
        ? unitPricePointForPricePoint(baseAssetPricePoint)
        : undefined,
    ),
  )
}

/**
 * Shows a request with no call data and no annotation as a base asset
 * transfer: the view a plain send has while its annotation resolves, or if
 * it never arrives.
 */
export default function TransactionSignatureSummaryDefault({
  transactionRequest,
  analysis,
}: TransactionSignatureSummaryProps & {
  analysis: "analyzing" | "slow" | undefined
}): ReactElement {
  const transactionAssetAmount = useBaseAssetAmount(transactionRequest)

  return (
    <TransferSummaryBase
      assetAmount={transactionAssetAmount}
      recipientAddress={transactionRequest.to ?? "-"}
      analysis={analysis}
    />
  )
}
