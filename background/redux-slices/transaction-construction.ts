import { createSlice } from "@reduxjs/toolkit"
import Emittery from "emittery"
import { FORK, OPTIMISM, ROOTSTOCK } from "../constants"
import {
  EXPRESS,
  INSTANT,
  MAX_FEE_MULTIPLIER,
  REGULAR,
} from "../constants/network-fees"
import { FeatureFlags, isEnabled } from "../features"

import {
  BlockEstimate,
  BlockPrices,
  EIP1559TransactionRequest,
  EVMNetwork,
  isEIP1559TransactionRequest,
  LegacyEVMTransactionRequest,
  SignedTransaction,
  TransactionRequest,
} from "../networks"
import {
  EnrichedEVMTransactionSignatureRequest,
  EnrichedEVMTransactionRequest,
  TransactionAnnotation,
} from "../services/enrichment"

import { createBackgroundAsyncThunk } from "./utils"
import { chainIsDroppedBy, setEVMNetworks } from "./utils/network-list"
import { SignOperation } from "./signing"

export const enum TransactionConstructionStatus {
  Idle = "idle",
  Pending = "pending",
  Loaded = "loaded",
  Signed = "signed",
}

export type NetworkFeeSettings = {
  feeType: NetworkFeeTypeChosen
  gasLimit: bigint | undefined
  suggestedGasLimit: bigint | undefined
  values: {
    maxFeePerGas: bigint
    maxPriorityFeePerGas: bigint
    baseFeePerGas?: bigint
    gasPrice?: bigint
  }
}

export enum NetworkFeeTypeChosen {
  Regular = "regular",
  Express = "express",
  Instant = "instant",
  Custom = "custom",
}
export type TransactionConstruction = {
  status: TransactionConstructionStatus
  transactionRequest?: EnrichedEVMTransactionRequest
  signedTransaction?: SignedTransaction
  broadcastOnSign?: boolean
  transactionLikelyFails: boolean
  gasEstimationError?: string
  /**
   * True from when a transaction request is shown until its annotation
   * arrives or fails. The prompt shows the request's base view meanwhile.
   */
  isAnnotationPending?: boolean
  /**
   * True once a pending annotation has taken TRANSACTION_ANNOTATION_SLOW_MS,
   * until it arrives or fails.
   */
  isAnnotationSlow?: boolean
  estimatedFeesPerGas: { [chainID: string]: EstimatedFeesPerGas | undefined }
  customFeesPerGas?: EstimatedFeesPerGas["custom"]
  feeTypeSelected: NetworkFeeTypeChosen
}

/**
 * How long a transaction prompt shows its loading view while the request's
 * annotation resolves. After this it shows the base view and adds the
 * annotation when it arrives.
 */
export const TRANSACTION_ANNOTATION_WAIT_MS = 3_000

/**
 * How long after a transaction request starts the prompt says that its
 * analysis is taking too long, if the annotation has not arrived.
 */
export const TRANSACTION_ANNOTATION_SLOW_MS = 10_000

export type EstimatedFeesPerGas = {
  baseFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
  maxFeePerGas?: bigint
  instant?: BlockEstimate
  express?: BlockEstimate
  regular?: BlockEstimate
  custom?: BlockEstimate
}

const defaultCustomGas = {
  maxFeePerGas: 0n,
  maxPriorityFeePerGas: 0n,
  confidence: 0,
}

export const initialState: TransactionConstruction = {
  status: TransactionConstructionStatus.Idle,
  feeTypeSelected: NetworkFeeTypeChosen.Regular,
  estimatedFeesPerGas: {},
  transactionLikelyFails: false,
  customFeesPerGas: defaultCustomGas,
}

export type Events = {
  updateTransaction: EnrichedEVMTransactionSignatureRequest
  requestSignature: SignOperation<TransactionRequest>
  signatureRejected: never
  broadcastSignedTransaction: SignedTransaction
}

export type GasOption = {
  confidence: string
  estimatedSpeed: string
  type: NetworkFeeTypeChosen
  estimatedGwei: string
  maxPriorityGwei: string
  maxGwei: string
  dollarValue: string
  gasPrice?: string
  estimatedFeePerGas: bigint // wei
  baseMaxFeePerGas: bigint // wei
  baseMaxGwei: string
  maxFeePerGas: bigint // wei
  maxPriorityFeePerGas: bigint // wei
}

export const emitter = new Emittery<Events>()

const makeBlockEstimate = (
  type: number,
  estimatedFeesPerGas: BlockPrices,
): BlockEstimate => {
  let maxFeePerGas = estimatedFeesPerGas.estimatedPrices.find(
    (el) => el.confidence === type,
  )?.maxFeePerGas

  if (typeof maxFeePerGas === "undefined") {
    // Fallback
    maxFeePerGas = estimatedFeesPerGas.baseFeePerGas
  }

  // Exaggerate differences between options
  maxFeePerGas = (maxFeePerGas * MAX_FEE_MULTIPLIER[type]) / 10n

  return {
    maxFeePerGas,
    confidence: type,
    maxPriorityFeePerGas:
      estimatedFeesPerGas.estimatedPrices.find((el) => el.confidence === type)
        ?.maxPriorityFeePerGas ?? 0n,
    price:
      estimatedFeesPerGas.estimatedPrices.find((el) => el.confidence === type)
        ?.price ?? 0n,
  }
}

// Async thunk to pass transaction options from the store to the background via an event
export const updateTransactionData = createBackgroundAsyncThunk(
  "transaction-construction/update-transaction",
  async (payload: EnrichedEVMTransactionSignatureRequest) => {
    await emitter.emit("updateTransaction", payload)
  },
)

export const signTransaction = createBackgroundAsyncThunk(
  "transaction-construction/sign",
  async (
    request: SignOperation<
      EIP1559TransactionRequest | LegacyEVMTransactionRequest
    >,
  ) => {
    if (isEnabled(FeatureFlags.USE_MAINNET_FORK)) {
      request.request.chainID = FORK.chainID
    }

    await emitter.emit("requestSignature", request)
  },
)

const transactionSlice = createSlice({
  name: "transaction-construction",
  initialState,
  reducers: {
    transactionRequest: (
      state,
      {
        payload: {
          transactionRequest,
          transactionLikelyFails,
          gasEstimationError,
          isAnnotationPending = false,
        },
      }: {
        payload: {
          transactionRequest: TransactionRequest
          transactionLikelyFails: boolean
          gasEstimationError?: string
          isAnnotationPending?: boolean
        }
      },
    ) => {
      const newState = {
        ...state,
        status: TransactionConstructionStatus.Loaded,
        signedTransaction: undefined,
        transactionRequest: {
          ...transactionRequest,
        },
        transactionLikelyFails,
        gasEstimationError,
        isAnnotationPending,
        isAnnotationSlow: false,
      }
      const feeType = state.feeTypeSelected
      const { chainID } = transactionRequest.network

      if (
        // We use two guards here to satisfy the compiler but due to the spread
        // above we know that if one is an EIP1559 then the other one must be too
        isEIP1559TransactionRequest(newState.transactionRequest) &&
        isEIP1559TransactionRequest(transactionRequest)
      ) {
        const estimatedMaxFeePerGas =
          feeType === NetworkFeeTypeChosen.Custom
            ? state.customFeesPerGas?.maxFeePerGas
            : state.estimatedFeesPerGas?.[chainID]?.[feeType]?.maxFeePerGas

        newState.transactionRequest.maxFeePerGas =
          estimatedMaxFeePerGas ?? transactionRequest.maxFeePerGas

        const estimatedMaxPriorityFeePerGas =
          feeType === NetworkFeeTypeChosen.Custom
            ? state.customFeesPerGas?.maxPriorityFeePerGas
            : state.estimatedFeesPerGas?.[chainID]?.[feeType]
                ?.maxPriorityFeePerGas

        newState.transactionRequest.maxPriorityFeePerGas =
          estimatedMaxPriorityFeePerGas ??
          transactionRequest.maxPriorityFeePerGas
      }

      // On legacy-fee networks the fee line shows the gas price of the
      // selected fee option, so the request carries that price too. A site's
      // own gasPrice would otherwise be signed while the prompt showed the
      // wallet's estimate. Rootstock keeps the site's price, which its fee
      // line shows.
      if (
        !isEIP1559TransactionRequest(transactionRequest) &&
        !isEIP1559TransactionRequest(newState.transactionRequest) &&
        chainID !== ROOTSTOCK.chainID
      ) {
        const selectedGasPrice =
          feeType === NetworkFeeTypeChosen.Custom
            ? state.customFeesPerGas?.price
            : state.estimatedFeesPerGas?.[chainID]?.[feeType]?.price

        newState.transactionRequest.gasPrice =
          selectedGasPrice ?? transactionRequest.gasPrice
      }

      return newState
    },
    /**
     * Adds the annotation of the request on screen, or ends the wait for one
     * when it is undefined. The background checks that no newer update of the
     * request has started before it dispatches this.
     */
    transactionAnnotated: (
      immerState,
      { payload: annotation }: { payload: TransactionAnnotation | undefined },
    ) => {
      if (immerState.transactionRequest && annotation !== undefined) {
        immerState.transactionRequest.annotation = annotation
      }
      immerState.isAnnotationPending = false
      immerState.isAnnotationSlow = false
    },
    /**
     * Marks the pending annotation as slow. The background checks that no
     * newer update of the request has started before it dispatches this.
     */
    transactionAnnotationSlow: (immerState) => {
      if (immerState.isAnnotationPending) {
        immerState.isAnnotationSlow = true
      }
    },
    clearTransactionState: (
      state,
      { payload }: { payload: TransactionConstructionStatus },
    ) => ({
      estimatedFeesPerGas: state.estimatedFeesPerGas,
      status: payload,
      feeTypeSelected: state.feeTypeSelected ?? NetworkFeeTypeChosen.Regular,
      broadcastOnSign: false,
      transactionLikelyFails: false,
      signedTransaction: undefined,
      customFeesPerGas: state.customFeesPerGas,
    }),
    updateRollupEstimates: (
      immerState,
      {
        payload,
      }: {
        payload: { estimatedRollupFee: bigint; estimatedRollupGwei: bigint }
      },
    ) => {
      const { estimatedRollupFee, estimatedRollupGwei } = payload
      if (
        immerState.transactionRequest?.network.chainID === OPTIMISM.chainID &&
        !isEIP1559TransactionRequest(immerState.transactionRequest)
      ) {
        immerState.transactionRequest.estimatedRollupFee = estimatedRollupFee
        immerState.transactionRequest.estimatedRollupGwei = estimatedRollupGwei
      }
    },
    setFeeType: (
      immerState,
      { payload }: { payload: NetworkFeeTypeChosen },
    ) => {
      immerState.feeTypeSelected = payload
    },

    signed: (state, { payload }: { payload: SignedTransaction }) => ({
      ...state,
      status: TransactionConstructionStatus.Signed,
      signedTransaction: payload,
    }),
    broadcastOnSign: (state, { payload }: { payload: boolean }) => ({
      ...state,
      broadcastOnSign: payload,
    }),
    transactionLikelyFails: (state) => ({
      ...state,
      transactionLikelyFails: true,
    }),
    estimatedFeesPerGas: (
      immerState,
      {
        payload: { estimatedFeesPerGas, network },
      }: { payload: { estimatedFeesPerGas: BlockPrices; network: EVMNetwork } },
    ) => {
      if (network.chainID === OPTIMISM.chainID) {
        // @TODO change up how we do block estimates since alchemy only gives us an `instant` estimate for optimism.
        const optimismBlockEstimate = makeBlockEstimate(
          INSTANT,
          estimatedFeesPerGas,
        )
        immerState.estimatedFeesPerGas = {
          ...(immerState.estimatedFeesPerGas ?? {}),
          [network.chainID]: {
            baseFeePerGas: estimatedFeesPerGas.baseFeePerGas,
            instant: optimismBlockEstimate,
            express: optimismBlockEstimate,
            regular: optimismBlockEstimate,
          },
        }
      } else {
        immerState.estimatedFeesPerGas = {
          ...(immerState.estimatedFeesPerGas ?? {}),
          [network.chainID]: {
            baseFeePerGas: estimatedFeesPerGas.baseFeePerGas,
            instant: makeBlockEstimate(INSTANT, estimatedFeesPerGas),
            express: makeBlockEstimate(EXPRESS, estimatedFeesPerGas),
            regular: makeBlockEstimate(REGULAR, estimatedFeesPerGas),
          },
        }
      }
    },
    setCustomGas: (
      immerState,
      {
        payload: { maxPriorityFeePerGas, maxFeePerGas },
      }: {
        payload: {
          maxPriorityFeePerGas: bigint
          maxFeePerGas: bigint
        }
      },
    ) => {
      immerState.customFeesPerGas = {
        maxPriorityFeePerGas,
        maxFeePerGas,
        confidence: 0,
      }
    },
    clearCustomGas: (immerState) => {
      immerState.customFeesPerGas = defaultCustomGas
      immerState.feeTypeSelected = NetworkFeeTypeChosen.Regular
    },
    setCustomGasLimit: (
      immerState,
      { payload: gasLimit }: { payload: bigint | undefined },
    ) => {
      if (
        typeof gasLimit !== "undefined" &&
        immerState.transactionRequest &&
        isEIP1559TransactionRequest(immerState.transactionRequest)
      ) {
        immerState.transactionRequest.gasLimit = gasLimit
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(updateTransactionData.pending, (immerState) => {
      immerState.status = TransactionConstructionStatus.Pending
      immerState.signedTransaction = undefined
    })
    // Drops fee estimates for chains that have left the network list.
    builder.addCase(setEVMNetworks, (immerState, { payload }) => {
      const isDropped = chainIsDroppedBy(payload)
      Object.keys(immerState.estimatedFeesPerGas)
        .filter(isDropped)
        .forEach((chainID) => {
          delete immerState.estimatedFeesPerGas[chainID]
        })
    })
  },
})

export const {
  transactionRequest,
  transactionAnnotated,
  transactionAnnotationSlow,
  clearTransactionState,
  transactionLikelyFails,
  broadcastOnSign,
  signed,
  setFeeType,
  estimatedFeesPerGas,
  setCustomGas,
  clearCustomGas,
  updateRollupEstimates,
  setCustomGasLimit,
} = transactionSlice.actions

export default transactionSlice.reducer

export const broadcastSignedTransaction = createBackgroundAsyncThunk(
  "transaction-construction/broadcast",
  async (transaction: SignedTransaction) => {
    await emitter.emit("broadcastSignedTransaction", transaction)
  },
)

export const transactionSigned = createBackgroundAsyncThunk(
  "transaction-construction/transaction-signed",
  async (transaction: SignedTransaction, { dispatch, getState }) => {
    await dispatch(signed(transaction))

    const { transactionConstruction } = getState() as {
      transactionConstruction: TransactionConstruction
    }

    if (transactionConstruction.broadcastOnSign ?? false) {
      await dispatch(broadcastSignedTransaction(transaction))
    }
  },
)

export const rejectTransactionSignature = createBackgroundAsyncThunk(
  "transaction-construction/reject",
  async (_, { dispatch }) => {
    await emitter.emit("signatureRejected")
    // Provide a clean slate for future transactions.
    dispatch(
      transactionSlice.actions.clearTransactionState(
        TransactionConstructionStatus.Idle,
      ),
    )
  },
)
