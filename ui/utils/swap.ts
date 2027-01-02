import {
  isSmartContractFungibleAsset,
  SwappableAsset,
} from "@tallyho/tally-background/assets"
import { EIP_1559_COMPLIANT_CHAIN_IDS } from "@tallyho/tally-background/constants"
import { fixedPointNumberToString } from "@tallyho/tally-background/lib/fixed-point"
import logger from "@tallyho/tally-background/lib/logger"
import { EVMNetwork } from "@tallyho/tally-background/networks"
import {
  getEstimatedSellAmount,
  getMaxSellAmount,
  getMinBuyAmount,
} from "@tallyho/tally-background/lib/0x-swap"
import { LiquidSwapPrice } from "@tallyho/tally-background/lib/0x-swap-types"
import { fetchSwapPrice } from "@tallyho/tally-background/redux-slices/0x-swap"
import { selectCurrentNetwork } from "@tallyho/tally-background/redux-slices/selectors"
import { NetworkFeeSettings } from "@tallyho/tally-background/redux-slices/transaction-construction"
import { AsyncThunkFulfillmentType } from "@tallyho/tally-background/redux-slices/utils"
import {
  PriceDetails,
  SwapQuoteRequest,
} from "@tallyho/tally-background/redux-slices/utils/0x-swap-utils"
import { setSnackbarMessage } from "@tallyho/tally-background/redux-slices/ui"
import { debounce, DebouncedFunc } from "lodash"
import { useState, useRef, useCallback } from "react"
import { useTranslation } from "react-i18next"
import { CompleteAssetAmount } from "@tallyho/tally-background/redux-slices/accounts"
import {
  isSameAsset,
  isTrustedAsset,
} from "@tallyho/tally-background/redux-slices/utils/asset-utils"
import { useBackgroundDispatch, useBackgroundSelector } from "../hooks"
import { useValueRef, useIsMounted, useSetState } from "../hooks/react-hooks"

const UPDATE_SWAP_QUOTE_DEBOUNCE_TIME = 500

const QUOTE_AMOUNT_DISPLAY_DECIMALS = 8

export type QuoteAmounts =
  | {
      mode: "exact-in"
      buyAmount: string
      minBuyAmount: string
    }
  | {
      mode: "exact-out"
      buyAmount: string
      estimatedSellAmount: string
      maxSellAmount: string
    }

/**
 * Formats a token amount for display. A maximum rounds up so that it stays a
 * true bound; everything else rounds down.
 */
function formatQuoteAmount(
  amount: string,
  decimals: number,
  roundingMode: "floor" | "ceil" = "floor",
): string {
  // A decimal string keeps full precision, where a Number wouldn't.
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: QUOTE_AMOUNT_DISPLAY_DECIMALS,
    roundingMode,
  }).format(
    fixedPointNumberToString({
      amount: BigInt(amount),
      decimals,
    }) as Intl.StringNumericLiteral,
  )
}

export function getQuoteAmounts(
  quote: LiquidSwapPrice,
  sellAsset: SwappableAsset,
  buyAsset: SwappableAsset,
): QuoteAmounts {
  const buyAmount = formatQuoteAmount(quote.buyAmount, buyAsset.decimals)

  if (quote.mode === "exact-out") {
    return {
      mode: quote.mode,
      buyAmount,
      estimatedSellAmount: formatQuoteAmount(
        getEstimatedSellAmount(quote),
        sellAsset.decimals,
      ),
      maxSellAmount: formatQuoteAmount(
        getMaxSellAmount(quote),
        sellAsset.decimals,
        "ceil",
      ),
    }
  }

  return {
    mode: quote.mode,
    buyAmount,
    minBuyAmount: formatQuoteAmount(getMinBuyAmount(quote), buyAsset.decimals),
  }
}

export type QuoteUpdate = {
  type: QuoteType
  quote?: string
  amounts?: QuoteAmounts
  priceDetails?: PriceDetails
  needsApproval: boolean
  approvalTarget?: string
  swapTransactionSettings: {
    slippageTolerance: number
    networkSettings: NetworkFeeSettings
  }
  sellAsset: SwappableAsset
  buyAsset: SwappableAsset
  quoteRequest: SwapQuoteRequest
  timestamp: number
  amount: string
}

/**
 * Returns true if the quote was made for the assets and amounts the swap
 * form shows now. While a new price loads, the form already shows the new
 * selection and the quote still holds the old one.
 */
export function isQuoteForCurrentSwap(
  quote: QuoteUpdate,
  current: {
    sellAsset: SwappableAsset
    buyAsset: SwappableAsset
    sellAmount: string
    buyAmount: string
  },
): boolean {
  if (
    !isSameAsset(quote.sellAsset, current.sellAsset) ||
    !isSameAsset(quote.buyAsset, current.buyAsset)
  ) {
    return false
  }

  return quote.type === "getBuyAmount"
    ? current.sellAmount === quote.amount && current.buyAmount === quote.quote
    : current.buyAmount === quote.amount && current.sellAmount === quote.quote
}

export const fetchQuote = async ({
  type,
  amount,
  sellAsset,
  buyAsset,
  settings,
  network,
  getQuoteFn,
}: {
  type: QuoteType
  amount: string
  sellAsset: SwappableAsset
  buyAsset: SwappableAsset
  settings: {
    slippageTolerance: number
    networkSettings: NetworkFeeSettings
  }
  network: EVMNetwork
  getQuoteFn: (
    quoteRequest: SwapQuoteRequest,
  ) => Promise<AsyncThunkFulfillmentType<typeof fetchSwapPrice>>
}): Promise<QuoteUpdate> => {
  const quoteRequest: SwapQuoteRequest = {
    assets: {
      sellAsset,
      buyAsset,
    },
    amount:
      type === "getSellAmount" ? { buyAmount: amount } : { sellAmount: amount },
    slippageTolerance: settings.slippageTolerance,
    gasPrice: EIP_1559_COMPLIANT_CHAIN_IDS.has(network.chainID)
      ? settings.networkSettings.values.maxFeePerGas
      : (settings.networkSettings.values.gasPrice ?? 0n),
    network,
  }

  const updatedQuoteData = await getQuoteFn(quoteRequest)

  let requestResult: QuoteUpdate = {
    type,
    quote: undefined,
    priceDetails: undefined,
    needsApproval: false,
    approvalTarget: undefined,
    swapTransactionSettings: settings,
    quoteRequest,
    sellAsset,
    buyAsset,
    timestamp: Date.now(),
    amount,
  }

  if (updatedQuoteData && !("failure" in updatedQuoteData)) {
    if (
      updatedQuoteData.quote.gas &&
      settings.networkSettings.gasLimit !== BigInt(updatedQuoteData.quote.gas)
    ) {
      requestResult.swapTransactionSettings.networkSettings = {
        ...requestResult.swapTransactionSettings.networkSettings,
        gasLimit: BigInt(updatedQuoteData.quote.gas),
      }
    }

    requestResult = {
      ...requestResult,
      priceDetails: updatedQuoteData.priceDetails,
      needsApproval: updatedQuoteData.needsApproval,
      approvalTarget: updatedQuoteData.quote.allowanceTarget ?? undefined,
      amounts: getQuoteAmounts(updatedQuoteData.quote, sellAsset, buyAsset),
      quote:
        type === "getSellAmount"
          ? fixedPointNumberToString({
              amount: BigInt(getMaxSellAmount(updatedQuoteData.quote)),
              decimals: sellAsset.decimals,
            })
          : fixedPointNumberToString({
              amount: BigInt(updatedQuoteData.quote.buyAmount),
              decimals: buyAsset.decimals,
            }),
    }
  }

  return requestResult
}

export type QuoteType = "getSellAmount" | "getBuyAmount"

type RequestQuoteUpdateConfig = {
  type: QuoteType
  amount: string
  sellAsset?: SwappableAsset
  buyAsset?: SwappableAsset
  transactionSettings?: QuoteUpdate["swapTransactionSettings"]
}

export function useSwapQuote(useSwapConfig: {
  savedQuoteRequest?: SwapQuoteRequest
  initialSwapSettings: QuoteUpdate["swapTransactionSettings"]
}): {
  quote: QuoteUpdate | null
  loading: boolean
  loadingSellAmount: boolean
  loadingBuyAmount: boolean
  requestQuoteUpdate: DebouncedFunc<
    (config: RequestQuoteUpdateConfig) => Promise<void>
  >
} {
  const dispatch = useBackgroundDispatch()
  const { t } = useTranslation("translation", { keyPrefix: "swap.error" })
  const [initialTransactionSettings] = useState(
    useSwapConfig.initialSwapSettings,
  )

  // Quoted amounts
  const [quoteRequestState, setQuoteRequestState] = useSetState<{
    quote: QuoteUpdate | null
    loading: boolean
    loadingType?: QuoteType
  }>({
    quote: null,
    loading: false,
  })

  const selectedNetwork = useBackgroundSelector(selectCurrentNetwork)

  const requestContextRef = useValueRef({
    network: selectedNetwork,
    initialTransactionSettings,
  })

  const mountedRef = useIsMounted()

  const requestId = useRef(0)

  const requestQuoteUpdate = useCallback(
    async (config: RequestQuoteUpdateConfig) => {
      if (!mountedRef.current) return

      const { type, amount, sellAsset, buyAsset } = config

      const requestContext = requestContextRef.current
      const transactionSettings =
        config.transactionSettings ?? requestContext.initialTransactionSettings

      // Swap amounts can't update unless both sell and buy assets are specified.
      if (
        !sellAsset ||
        !buyAsset ||
        amount.trim() === "" ||
        Number(amount) === 0
      ) {
        // noop
        return
      }

      setQuoteRequestState({ loading: true, loadingType: type })

      const id = requestId.current + 1

      let result: QuoteUpdate | null = null

      try {
        requestId.current = id

        result = await fetchQuote({
          type,
          amount,
          sellAsset,
          buyAsset,
          getQuoteFn: async (quoteRequest) => {
            const price = (await dispatch(
              fetchSwapPrice({ quoteRequest }),
            )) as unknown as AsyncThunkFulfillmentType<typeof fetchSwapPrice>
            if (price !== undefined && "failure" in price) {
              dispatch(setSnackbarMessage(t(`price.${price.failure}`)))
            }
            return price
          },
          network: requestContext.network,
          settings: transactionSettings,
        })
      } catch (error) {
        logger.error("Error fetching quote!", error)
      } finally {
        const hasPendingRequests = requestId.current !== id

        setQuoteRequestState({
          quote: result,
          // Finish loading once the last quote is fulfilled
          ...(hasPendingRequests
            ? { loading: true }
            : { loading: false, loadingType: undefined }),
        })
      }
    },
    [dispatch, t, requestContextRef, mountedRef, setQuoteRequestState],
  )

  const [debouncedRequest] = useState(() => {
    const debouncedFn = debounce(
      requestQuoteUpdate,
      UPDATE_SWAP_QUOTE_DEBOUNCE_TIME,
      {
        leading: false,
        trailing: true,
      },
    )

    return debouncedFn
  })

  const loadingSellAmount = quoteRequestState.loadingType === "getSellAmount"
  const loadingBuyAmount = quoteRequestState.loadingType === "getBuyAmount"

  return {
    quote: quoteRequestState.quote,
    loading: quoteRequestState.loading,
    loadingSellAmount,
    loadingBuyAmount,
    requestQuoteUpdate: debouncedRequest,
  }
}

export function getOwnedSellAssetAmounts(
  assetAmounts: CompleteAssetAmount[] | undefined,
  currentNetwork: EVMNetwork,
): CompleteAssetAmount<SwappableAsset>[] {
  return (
    assetAmounts?.filter(
      (assetAmount): assetAmount is CompleteAssetAmount<SwappableAsset> =>
        (isSmartContractFungibleAsset(assetAmount.asset) ||
          assetAmount.asset.symbol === currentNetwork.baseAsset.symbol) &&
        assetAmount.decimalAmount > 0 &&
        isTrustedAsset(assetAmount.asset),
    ) ?? []
  )
}

export function getSellAssetAmounts(
  ownedSellAssetAmounts: CompleteAssetAmount<SwappableAsset>[],
  sellAsset?: SwappableAsset,
  buyAsset?: SwappableAsset,
): CompleteAssetAmount<SwappableAsset>[] {
  return (
    ownedSellAssetAmounts.some(
      ({ asset }) =>
        typeof sellAsset !== "undefined" && isSameAsset(asset, sellAsset),
    )
      ? ownedSellAssetAmounts
      : ownedSellAssetAmounts.concat(
          typeof sellAsset === "undefined"
            ? []
            : [
                {
                  asset: sellAsset,
                  amount: 0n,
                  decimalAmount: 0,
                  localizedDecimalAmount: "0",
                },
              ],
        )
  ).filter(
    (sellAssetAmount) => sellAssetAmount.asset.symbol !== buyAsset?.symbol,
  )
}
