import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { ContractInteraction } from "@tallyho/tally-background/services/enrichment"
import TransactionSignatureSummaryBody from "./TransactionSignatureSummaryBody"
import { TransactionSignatureSummaryProps } from "./TransactionSignatureSummaryProps"
import SharedAddress from "../../../../Shared/SharedAddress"
import { SpendAmount } from "./TransferSummary"
import { useBaseAssetAmount } from "./TransactionSignatureSummaryDefault"
import TransactionKindIcon from "./TransactionKindIcon"
import TransactionAnalysisStatus from "./TransactionAnalysisStatus"

/**
 * Shows a contract call: the contract and any base asset it sends. With no
 * annotation, a status line says whether Taho is still analyzing the call or
 * could not analyze it.
 */
export default function ContractInteractionSummary({
  transactionRequest,
  annotation,
  analysis,
}: TransactionSignatureSummaryProps<ContractInteraction | undefined> & {
  analysis?: "analyzing" | "slow" | "failed"
}): ReactElement {
  const { t } = useTranslation("translation", {
    keyPrefix: "signTransaction.contractInteraction",
  })
  const sentAmount = useBaseAssetAmount(transactionRequest)

  return (
    <>
      <h1 className="serif_header title">{t("title")}</h1>
      <TransactionSignatureSummaryBody>
        <div className="container">
          <div className="label kind_label">
            <TransactionKindIcon kind="contract-interaction" />
            {t("interactingWithLabel")}
          </div>
          {transactionRequest.to === undefined ? (
            t("newlyCreatedContract")
          ) : (
            <SharedAddress
              id="recipientAddress"
              address={transactionRequest.to}
              name={
                annotation !== undefined && "contractInfo" in annotation
                  ? annotation.contractInfo.annotation.nameRecord?.resolved
                      ?.nameOnNetwork.name
                  : undefined
              }
            />
          )}
        </div>
        {transactionRequest.value > 0n && (
          <>
            <div className="divider" />
            <SpendAmount assetAmount={sentAmount} />
          </>
        )}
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
          `}
        </style>
      </TransactionSignatureSummaryBody>
    </>
  )
}
