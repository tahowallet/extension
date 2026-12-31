import { ETHEREUM } from "@tallyho/tally-background/constants"
import { createSmartContractAsset } from "@tallyho/tally-background/tests/factories"
import { isQuoteForCurrentSwap, QuoteUpdate } from "../swap"

const ETH = ETHEREUM.baseAsset
const TT00 = createSmartContractAsset({ symbol: "TT00" })
const USDC = createSmartContractAsset({ symbol: "USDC" })

// A quote for selling 0.01 ETH for 25 USDC.
const quote = {
  type: "getBuyAmount",
  amount: "0.01",
  quote: "25",
  sellAsset: ETH,
  buyAsset: USDC,
} as QuoteUpdate

describe("isQuoteForCurrentSwap", () => {
  it("accepts the quote while the form shows what it was made for", () => {
    expect(
      isQuoteForCurrentSwap(quote, {
        sellAsset: ETH,
        buyAsset: USDC,
        sellAmount: "0.01",
        buyAmount: "25",
      }),
    ).toBe(true)
  })

  it("refuses the quote once the asset to sell has changed", () => {
    expect(
      isQuoteForCurrentSwap(quote, {
        sellAsset: TT00,
        buyAsset: USDC,
        sellAmount: "0.01",
        buyAmount: "25",
      }),
    ).toBe(false)
  })

  it("refuses the quote once an amount has changed", () => {
    expect(
      isQuoteForCurrentSwap(quote, {
        sellAsset: ETH,
        buyAsset: USDC,
        sellAmount: "0.02",
        buyAmount: "25",
      }),
    ).toBe(false)
    expect(
      isQuoteForCurrentSwap(
        { ...quote, type: "getSellAmount", amount: "25", quote: "0.01" },
        { sellAsset: ETH, buyAsset: USDC, sellAmount: "0.01", buyAmount: "30" },
      ),
    ).toBe(false)
  })
})
