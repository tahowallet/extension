import React from "react"
import { ETHEREUM } from "@tallyho/tally-background/constants"
import {
  createSmartContractAsset,
  createTransactionRequest,
} from "@tallyho/tally-background/tests/factories"
import type { AssetApproval } from "@tallyho/tally-background/services/enrichment"
import { renderWithProviders } from "../../../../../../tests/test-utils"
import SpendApprovalSummary from "../SpendApprovalSummary"

const HOSTILE_FAVICON =
  "https://claim.example/icon.png);}.approval_amount{display:none}.x{color:red"

jest.mock("../../../../../../hooks/dapp-hooks", () => ({
  __esModule: true,
  useDappPermission: () => ({
    isConnected: true,
    allowedPages: [],
    currentPermission: {
      key: "https://claim.example_0x0",
      origin: "https://claim.example",
      faviconUrl: HOSTILE_FAVICON,
      title: "Claim",
      state: "allow",
      accountAddress: "0x0",
      chainID: "1",
    },
  }),
}))

const SPENDER = "0x2222222222222222222222222222222222222222"

describe("SpendApprovalSummary", () => {
  it("keeps the site's favicon URL out of the page's style sheets", () => {
    const asset = createSmartContractAsset({ symbol: "LUSD" })
    const annotation: AssetApproval = {
      type: "asset-approval",
      timestamp: 0,
      blockTimestamp: undefined,
      assetAmount: {
        asset,
        amount: 2n ** 256n - 1n,
        decimalAmount: 0,
        localizedDecimalAmount: "0",
      },
      spender: {
        address: SPENDER,
        network: ETHEREUM,
        annotation: {
          timestamp: 0,
          hasCode: false,
          balance: {
            address: SPENDER,
            network: ETHEREUM,
            assetAmount: { asset: ETHEREUM.baseAsset, amount: 0n },
            dataSource: "local",
            retrievedAt: 0,
          },
        },
      },
    }

    const ui = renderWithProviders(
      <SpendApprovalSummary
        transactionRequest={{
          ...createTransactionRequest({ to: asset.contractAddress }),
          annotation,
        }}
        annotation={annotation}
      />,
    )

    const styleSheetText = Array.from(document.querySelectorAll("style"))
      .map((style) => style.textContent ?? "")
      .join("\n")
    expect(styleSheetText).not.toContain("claim.example")

    const siteIcon = ui.container.querySelector(".site_icon")
    expect(siteIcon).not.toBeNull()
    expect(styleSheetText).toContain(".site_icon")
  })
})
