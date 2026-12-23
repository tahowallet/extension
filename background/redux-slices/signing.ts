import { createSelector, createSlice } from "@reduxjs/toolkit"
import Emittery from "emittery"
import { MessageSigningRequest, SignTypedDataRequest } from "../utils/signing"
import { createBackgroundAsyncThunk } from "./utils"
import { EnrichedSignTypedDataRequest } from "../services/enrichment"
import type { EIP712TypedData } from "../types"
import type { AddressOnNetwork } from "../accounts"
import { AccountSigner } from "../services/signing"
import {
  EIP1559TransactionRequest,
  LegacyEVMTransactionRequest,
} from "../networks"

/**
 * The different types of SignOperations that can be executed. These types
 * correspond to the signature requests that they carry.
 */
export type SignOperationType =
  | MessageSigningRequest
  | SignTypedDataRequest
  | EIP1559TransactionRequest
  | LegacyEVMTransactionRequest

/**
 * A request for a signing operation carrying the AccountSigner whose signature
 * is requested and the request itself.
 */
export type SignOperation<T extends SignOperationType> = {
  request: T
  accountSigner: AccountSigner
}

type Events = {
  requestSignTypedData: {
    typedData: EIP712TypedData
    account: AddressOnNetwork
    accountSigner: AccountSigner
  }
  requestSignData: MessageSigningRequest & {
    accountSigner: AccountSigner
  }
  signatureRejected: never
}

export const signingSliceEmitter = new Emittery<Events>()

type SigningState = {
  signedTypedData: string | undefined
  typedDataRequest: EnrichedSignTypedDataRequest | undefined

  signedData: string | undefined
  signDataRequest: MessageSigningRequest | undefined

  additionalSigningStatus: "editing" | undefined

  /**
   * The origin of the site whose request is open, for transactions as well
   * as data. Undefined for requests the wallet sends itself.
   */
  requestOrigin: string | undefined
}

export const initialState: SigningState = {
  typedDataRequest: undefined,
  signedTypedData: undefined,

  signedData: undefined,
  signDataRequest: undefined,

  additionalSigningStatus: undefined,

  requestOrigin: undefined,
}

export const signTypedData = createBackgroundAsyncThunk(
  "signing/signTypedData",
  async (data: SignOperation<SignTypedDataRequest>) => {
    const {
      request: { account, typedData },
      accountSigner,
    } = data

    await signingSliceEmitter.emit("requestSignTypedData", {
      typedData,
      account,
      accountSigner,
    })
  },
)

export const signData = createBackgroundAsyncThunk(
  "signing/signData",
  async (data: SignOperation<MessageSigningRequest>) => {
    const { request, accountSigner } = data
    await signingSliceEmitter.emit("requestSignData", {
      ...request,
      accountSigner,
    })
  },
)

const signingSlice = createSlice({
  name: "signing",
  initialState,
  reducers: {
    signedTypedData: (state, { payload }: { payload: string }) => ({
      ...state,
      signedTypedData: payload,
      typedDataRequest: undefined,
    }),
    typedDataRequest: (
      state,
      { payload }: { payload: EnrichedSignTypedDataRequest },
    ) => ({
      ...state,
      typedDataRequest: payload,
    }),
    signDataRequest: (
      state,
      { payload }: { payload: MessageSigningRequest },
    ) => ({
      ...state,
      signDataRequest: payload,
    }),
    signedData: (state, { payload }: { payload: string }) => ({
      ...state,
      signedData: payload,
      signDataRequest: undefined,
    }),
    clearSigningState: (state) => ({
      ...state,
      typedDataRequest: undefined,
      signDataRequest: undefined,
      additionalSigningStatus: undefined,
      requestOrigin: undefined,
    }),
    setSigningRequestOrigin: (
      state,
      { payload }: { payload: string | undefined },
    ) => ({
      ...state,
      requestOrigin: payload,
    }),
    updateAdditionalSigningStatus: (
      state,
      { payload }: { payload: "editing" | undefined },
    ) => ({
      ...state,
      additionalSigningStatus: payload,
    }),
  },
})

export const {
  signedTypedData,
  typedDataRequest,
  signedData,
  signDataRequest,
  clearSigningState,
  updateAdditionalSigningStatus,
  setSigningRequestOrigin,
} = signingSlice.actions

export default signingSlice.reducer

export const selectTypedData = createSelector(
  (state: { signing: SigningState }) => state.signing.typedDataRequest,
  (signTypes) => signTypes,
)

export const selectSigningData = createSelector(
  (state: { signing: SigningState }) => state.signing.signDataRequest,
  (signTypes) => signTypes,
)

export const selectAdditionalSigningStatus = createSelector(
  (state: { signing: SigningState }) => state.signing.additionalSigningStatus,
  (additionalSigningStatus) => additionalSigningStatus,
)

export const rejectDataSignature = createBackgroundAsyncThunk(
  "signing/reject",
  async (_, { dispatch }) => {
    await signingSliceEmitter.emit("signatureRejected")
    // Provide a clean slate for future transactions.
    dispatch(signingSlice.actions.clearSigningState())
  },
)

export const selectSigningRequestOrigin = (state: {
  signing: SigningState
}): string | undefined => state.signing.requestOrigin

/**
 * Returns the authority (host and any port) of an origin, or undefined when
 * the origin does not parse as a URL.
 */
function originAuthority(origin: string): string | undefined {
  try {
    return new URL(origin).host.toLowerCase()
  } catch {
    return undefined
  }
}

/**
 * True when the open request is an EIP-4361 (Sign-In with Ethereum) message
 * whose domain is not the authority of the site that sent it. EIP-4361
 * requires wallets to check this: a site that passes on another site's
 * sign-in message would otherwise receive a signature that signs the user in
 * to the other site.
 */
export const selectIsSignInDomainMismatched = (state: {
  signing: SigningState
}): boolean => {
  const { signDataRequest: messageRequest, requestOrigin } = state.signing

  if (
    messageRequest?.messageType !== "eip4361" ||
    requestOrigin === undefined
  ) {
    return false
  }

  return (
    messageRequest.signingData.domain.toLowerCase() !==
    originAuthority(requestOrigin)
  )
}
