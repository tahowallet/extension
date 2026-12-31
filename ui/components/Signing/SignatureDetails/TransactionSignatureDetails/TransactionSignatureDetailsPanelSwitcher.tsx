import { EnrichedEVMTransactionRequest } from "@tallyho/tally-background/services/enrichment"
import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { useSwitchablePanels } from "../../../../hooks"
import DetailsPanel from "./DetailsPanel"
import RawDataPanel from "./RawDataPanel"
import SimulationPanel from "./SimulationPanel"

/** The position of the Raw data tab, for links that open it. */
export const RAW_DATA_PANEL_NUMBER = 1

export default function TransactionDataPanelSwitcher({
  transactionRequest,
  panelNumber,
  setPanelNumber,
}: {
  transactionRequest: EnrichedEVMTransactionRequest
  panelNumber: number
  setPanelNumber: (x: number) => void
}): ReactElement | null {
  const { t } = useTranslation("translation", { keyPrefix: "signTransaction" })

  const switchablePanels = useSwitchablePanels(
    [
      {
        name: t("detailPanelName"),
        panelElement: () => (
          <>
            <DetailsPanel transactionRequest={transactionRequest} />
            <SimulationPanel transactionRequest={transactionRequest} />
          </>
        ),
      },
      {
        name: t("rawDataPanelName"),
        panelElement: () => (
          <RawDataPanel transactionRequest={transactionRequest} />
        ),
      },
    ],
    { panelNumber, setPanelNumber },
  )

  return switchablePanels
}
