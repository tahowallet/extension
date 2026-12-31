import React, { ReactElement, useCallback, useState } from "react"
import { EnrichedEVMTransactionRequest } from "@tallyho/tally-background/services/enrichment"
import TransactionSignatureDetailsPanelSwitcher, {
  RAW_DATA_PANEL_NUMBER,
} from "./TransactionSignatureDetailsPanelSwitcher"
import TransactionSignatureSummary from "./TransactionSignatureSummary"
import { ShowRawDataContext } from "./ShowRawDataContext"

export type TransactionSignatureDetailsProps = {
  transactionRequest: EnrichedEVMTransactionRequest
}

export default function TransactionSignatureDetails({
  transactionRequest,
}: TransactionSignatureDetailsProps): ReactElement {
  const { annotation, broadcastOnSign } = transactionRequest
  const [panelNumber, setPanelNumber] = useState(0)

  const showRawData = useCallback(() => {
    setPanelNumber(RAW_DATA_PANEL_NUMBER)
    // The tabs can sit below the fold in the popup. jsdom has no
    // scrollIntoView.
    document
      .querySelector('[data-testid="panel_switcher"]')
      ?.scrollIntoView?.({ behavior: "smooth", block: "start" })
  }, [])

  return (
    <ShowRawDataContext.Provider value={showRawData}>
      <div className="standard_width" data-broadcast-on-sign={broadcastOnSign}>
        <TransactionSignatureSummary
          transactionRequest={transactionRequest}
          annotation={annotation}
        />
      </div>
      <TransactionSignatureDetailsPanelSwitcher
        transactionRequest={transactionRequest}
        panelNumber={panelNumber}
        setPanelNumber={setPanelNumber}
      />
    </ShowRawDataContext.Provider>
  )
}
