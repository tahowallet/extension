import { selectAssetPricePoint } from "@tallyho/tally-background/redux-slices/prices"
import {
  getPricesState,
  selectMainCurrencySymbol,
} from "@tallyho/tally-background/redux-slices/selectors"
import {
  AssetDecimalAmount,
  enrichAssetAmountWithMainCurrencyValues,
} from "@tallyho/tally-background/redux-slices/utils/asset-utils"
import { AssetTransfer } from "@tallyho/tally-background/services/enrichment"
import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { AnyAssetAmount } from "@tallyho/tally-background/assets"
import type { HexString } from "@tallyho/tally-background/types"
import SigningDataTransactionSummaryBody from "./TransactionSignatureSummaryBody"
import { TransactionSignatureSummaryProps } from "./TransactionSignatureSummaryProps"
import { useBackgroundSelector } from "../../../../../hooks"
import SharedAddress from "../../../../Shared/SharedAddress"
import { displayAssetAmount } from "../../../../../utils/amounts"
import TransactionKindIcon from "./TransactionKindIcon"
import TransactionAnalysisStatus from "./TransactionAnalysisStatus"

type TransferSummaryBaseProps = {
  assetAmount: AnyAssetAmount & AssetDecimalAmount
  recipientAddress: HexString
  recipientName?: string | undefined
  analysis?: "analyzing" | "slow"
}

/** The amount a transaction spends, with its value in the main currency. */
export function SpendAmount({
  assetAmount,
}: {
  assetAmount: AnyAssetAmount & AssetDecimalAmount
}): ReactElement {
  const { t } = useTranslation("translation", {
    keyPrefix: "signTransaction.assetTransfer",
  })
  const prices = useBackgroundSelector(getPricesState)
  const mainCurrencySymbol = useBackgroundSelector(selectMainCurrencySymbol)
  const assetPricePoint = selectAssetPricePoint(
    prices,
    assetAmount.asset,
    mainCurrencySymbol,
  )
  const localizedMainCurrencyAmount =
    enrichAssetAmountWithMainCurrencyValues(assetAmount, assetPricePoint, 2)
      .localizedMainCurrencyAmount ?? "-"
  const amount = displayAssetAmount(assetAmount)

  return (
    <div className="container">
      <span className="label">{t("spendAmountLabel")}</span>
      <span
        className="spend_amount"
        title={`${amount.title ?? amount.text} ${assetAmount.asset.symbol}`}
      >
        {amount.text} {assetAmount.asset.symbol}
      </span>
      <span className="label">${`${localizedMainCurrencyAmount}`}</span>
      <style jsx>
        {`
          .label {
            color: var(--green-40);
            font-size: 16px;
            line-height: 24px;
            margin-bottom: 4px;
          }
          .spend_amount {
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: var(--text-strong);
            font-size: 28px;
            text-align: right;
            text-transform: uppercase;
          }
          .container {
            display: flex;
            margin: 20px 0;
            flex-direction: column;
            align-items: center;
          }
        `}
      </style>
    </div>
  )
}

export function TransferSummaryBase({
  assetAmount,
  recipientAddress,
  recipientName,
  analysis,
}: TransferSummaryBaseProps): ReactElement {
  const { t } = useTranslation("translation", {
    keyPrefix: "signTransaction.assetTransfer",
  })

  return (
    <>
      <h1 className="serif_header title">{t("title")}</h1>
      <SigningDataTransactionSummaryBody>
        <div className="container">
          <div className="label kind_label">
            <TransactionKindIcon kind="asset-transfer-send" />
            {t("sendTo")}
          </div>
          <div className="send_to">
            <SharedAddress
              id="recipientAddress"
              address={recipientAddress}
              name={recipientName}
            />
          </div>
        </div>
        <div className="divider" />
        <SpendAmount assetAmount={assetAmount} />
        {analysis !== undefined && (
          <TransactionAnalysisStatus state={analysis} />
        )}

        <style jsx>
          {`
            .label {
              color: var(--green-40);
              font-size: 16px;
              line-height: 24px;
              margin-bottom: 4px;
            }
            .kind_label {
              display: flex;
              align-items: center;
              gap: 8px;
            }
            .divider {
              width: 80%;
              height: 2px;
              opacity: 60%;
              background-color: var(--green-120);
            }
            .container {
              display: flex;
              margin: 20px 0;
              flex-direction: column;
              align-items: center;
            }
            .send_to {
              font-size: 16px;
            }
          `}
        </style>
      </SigningDataTransactionSummaryBody>
    </>
  )
}

export default function TransferSummary({
  annotation: { assetAmount, recipient },
}: TransactionSignatureSummaryProps<AssetTransfer>): ReactElement {
  return (
    <TransferSummaryBase
      assetAmount={assetAmount}
      recipientAddress={recipient.address}
      recipientName={
        recipient.annotation.nameRecord?.resolved.nameOnNetwork.name
      }
    />
  )
}
