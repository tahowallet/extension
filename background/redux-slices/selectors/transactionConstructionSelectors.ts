import { createSelector } from "@reduxjs/toolkit"
import { PricePoint } from "../../assets"
import { getPricesState, selectCurrentNetwork } from "."
import { NetworksState } from "../networks"
import { isEIP1559TransactionRequest } from "../../networks"
import {
  TransactionConstruction,
  NetworkFeeSettings,
} from "../transaction-construction"
import { selectMainCurrencySymbol } from "./uiSelectors"
import { selectUnreachableNetworks } from "./networks"
import { selectAssetPricePoint } from "../prices"

export const selectTransactionNetwork = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.transactionRequest?.network,
  (network) => network,
)

export const selectDefaultNetworkFeeSettings = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction,
  (state: { networks: NetworksState }) => state.networks,
  selectCurrentNetwork,
  selectTransactionNetwork,
  (
    transactionConstruction,
    networks,
    selectedNetwork,
    transactionNetwork,
  ): NetworkFeeSettings => {
    const currentNetwork = transactionNetwork || selectedNetwork
    const { transactionRequest } = transactionConstruction
    const legacyRequestGasPrice =
      transactionRequest !== undefined &&
      !isEIP1559TransactionRequest(transactionRequest)
        ? transactionRequest.gasPrice
        : undefined
    const selectedFeesPerGas =
      transactionConstruction.estimatedFeesPerGas?.[currentNetwork.chainID]?.[
        transactionConstruction.feeTypeSelected
      ] ?? transactionConstruction.customFeesPerGas
    return {
      feeType: transactionConstruction.feeTypeSelected,
      gasLimit: undefined,
      suggestedGasLimit: transactionConstruction.transactionRequest?.gasLimit,
      values: {
        maxFeePerGas: selectedFeesPerGas?.maxFeePerGas ?? 0n,
        maxPriorityFeePerGas: selectedFeesPerGas?.maxPriorityFeePerGas ?? 0n,
        // A legacy request's gasPrice is the price that gets signed, so the
        // fee line shows it whenever a request is loaded.
        gasPrice: legacyRequestGasPrice ?? selectedFeesPerGas?.price ?? 0n,
        baseFeePerGas:
          networks.blockInfo[currentNetwork.chainID]?.baseFeePerGas ??
          undefined,
      },
    }
  },
)

export const selectEstimatedFeesPerGas = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.estimatedFeesPerGas,
  selectTransactionNetwork,
  selectCurrentNetwork,
  (gasData, transactionNetwork, selectedNetwork) =>
    transactionNetwork
      ? gasData[transactionNetwork.chainID]
      : gasData[selectedNetwork.chainID],
)

export const selectFeeType = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.feeTypeSelected,
  (feeTypeChosen) => feeTypeChosen,
)

export const selectBaseAsset = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.transactionRequest?.network.baseAsset,
  (baseAsset) => baseAsset,
)

export const selectTransactionMainCurrencyPricePoint = createSelector(
  [
    selectBaseAsset, // Base asset for transaction
    getPricesState,
    (state) => selectMainCurrencySymbol(state),
    selectCurrentNetwork,
  ],
  (
    baseAsset,
    prices,
    mainCurrencySymbol,
    currentNetwork,
  ): PricePoint | undefined =>
    selectAssetPricePoint(
      prices,
      baseAsset ?? currentNetwork.baseAsset, // Fallback to current network's base asset
      mainCurrencySymbol,
    ),
)

export const selectTransactionData = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.transactionRequest,
  (transactionRequestData) => transactionRequestData,
)

export const selectIsTransactionPendingSignature = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.status,
  (status) => status === "loaded" || status === "pending",
)

export const selectIsTransactionLoaded = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.status,
  (status) => status === "loaded",
)

export const selectIsTransactionAnnotationPending = (state: {
  transactionConstruction: TransactionConstruction
}): boolean => state.transactionConstruction.isAnnotationPending ?? false

export const selectIsTransactionAnnotationSlow = (state: {
  transactionConstruction: TransactionConstruction
}): boolean => state.transactionConstruction.isAnnotationSlow ?? false

/** Whether a transaction request carries call data for a contract. */
export function hasCallData(input: string | null | undefined): boolean {
  return input !== undefined && input !== null && input !== "" && input !== "0x"
}

/**
 * Whether signing waits on the analysis of a contract call: the request
 * carries call data, its annotation is pending with nothing on screen, and
 * the analysis has not yet taken TRANSACTION_ANNOTATION_SLOW_MS. A lookup
 * that never returns therefore holds signing for that long at most.
 */
export const selectIsSigningHeldForAnalysis = (state: {
  transactionConstruction: TransactionConstruction
}): boolean => {
  const { transactionRequest, isAnnotationPending, isAnnotationSlow } =
    state.transactionConstruction
  return (
    transactionRequest !== undefined &&
    transactionRequest.annotation === undefined &&
    hasCallData(transactionRequest.input) &&
    (isAnnotationPending ?? false) &&
    !(isAnnotationSlow ?? false)
  )
}

export const selectIsTransactionSigned = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.status,
  (status) => status === "signed",
)

export const selectCurrentlyChosenNetworkFees = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction?.estimatedFeesPerGas?.[
      state.transactionConstruction.feeTypeSelected
    ],
  (feeData) => feeData,
)

/**
 * Whether the network a pending transaction would be signed against cannot be
 * reached.
 *
 * Composed on the transaction's own network rather than the selected one, which
 * also settles a question the signing frame would otherwise have to ask: the
 * frame is shared with message and typed-data signing, neither of which needs
 * anything from the chain. Those requests carry no network, so this is false
 * for them without any branching on request type.
 */
export const selectIsSigningNetworkUnreachable = createSelector(
  selectTransactionNetwork,
  selectUnreachableNetworks,
  (network, unreachableNetworks) =>
    network !== undefined && unreachableNetworks[network.chainID] === true,
)

export const selectHasInsufficientFunds = createSelector(
  selectTransactionData,
  (transactionDetails) =>
    !!transactionDetails?.annotation?.warnings?.includes("insufficient-funds"),
)

export const selectTransactionLikelyFails = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.transactionLikelyFails,
  (transactionLikelyFails) => transactionLikelyFails,
)

export const selectGasEstimationError = createSelector(
  (state: { transactionConstruction: TransactionConstruction }) =>
    state.transactionConstruction.gasEstimationError,
  (gasEstimationError) => gasEstimationError,
)
