import { createSlice } from "@reduxjs/toolkit"
import Emittery from "emittery"

import { createBackgroundAsyncThunk } from "./utils"
import {
  Keyring,
  PrivateKey,
  SignerImportMetadata,
  SignerImportSource,
} from "../services/internal-signer/index"
import type { HexString } from "../types"
import { UIState, setNewSelectedAccount } from "./ui"

export type InternalSignerState = {
  keyrings: Keyring[]
  privateKeys: PrivateKey[]
  metadata: {
    [keyringId: string]: { source: SignerImportSource }
  }
  status: "locked" | "unlocked" | "uninitialized"
}

export const initialState: InternalSignerState = {
  keyrings: [],
  privateKeys: [],
  metadata: {},
  status: "uninitialized",
}

export type Events = {
  createPassword: string
  lockInternalSigners: never
  deriveAddress: string
}

export const emitter = new Emittery<Events>()

export const importSigner = createBackgroundAsyncThunk(
  "internalSigner/importSigner",
  async (
    signerRaw: SignerImportMetadata,
    { getState, dispatch, extra: { main } },
  ): Promise<{ success: boolean; errorMessage?: string }> => {
    const address = await main.importSigner(signerRaw)

    if (!address) {
      return {
        success: false,
        errorMessage: "Unexpected error during account import.",
      }
    }

    const { ui } = getState() as {
      ui: UIState
    }

    dispatch(
      setNewSelectedAccount({
        address,
        network: ui.selectedAccount.network,
      }),
    )

    return { success: true }
  },
)

const internalSignerSlice = createSlice({
  name: "internalSigner",
  initialState,
  reducers: {
    internalSignerLocked: (state) => ({ ...state, status: "locked" }),
    internalSignerUnlocked: (state) => ({ ...state, status: "unlocked" }),
    updateInternalSigners: (
      state,
      {
        payload: { privateKeys, keyrings, metadata },
      }: {
        payload: {
          privateKeys: PrivateKey[]
          keyrings: Keyring[]
          metadata: { [keyringId: string]: { source: SignerImportSource } }
        }
      },
    ) => {
      // When the InternalSigner service is locked, we receive `updateInternalSigners` with
      // `privateKeys` and `keyrings` being empty lists as the InternalSigner service clears
      // the in-memory keyrings and private keys.
      // For UI purposes, however, we want to continue tracking the metadata,
      // so we ignore an empty list if the service is locked.
      if (state.status === "locked") {
        return state
      }

      return {
        ...state,
        keyrings,
        privateKeys,
        metadata,
      }
    },
  },
})

export const {
  updateInternalSigners,
  internalSignerLocked,
  internalSignerUnlocked,
} = internalSignerSlice.actions

export default internalSignerSlice.reducer

// Returns the new recovery phrase directly. It must not go in the store,
// which is saved to disk unencrypted.
export const generateNewKeyring = createBackgroundAsyncThunk(
  "internalSigner/generateNewKeyring",
  async (path: string | undefined, { extra: { main } }) =>
    main.generateNewKeyring(path),
)

export const deriveAddress = createBackgroundAsyncThunk(
  "internalSigner/deriveAddress",
  async (id: string) => {
    await emitter.emit("deriveAddress", id)
  },
)

export const unlockInternalSigners = createBackgroundAsyncThunk(
  "internalSigner/unlockInternalSigners",
  async (password: string, { extra: { main } }) => ({
    success: await main.unlockInternalSigners(password),
  }),
)

export const lockInternalSigners = createBackgroundAsyncThunk(
  "internalSigner/lockInternalSigners",
  async () => {
    await emitter.emit("lockInternalSigners")
  },
)

export const createPassword = createBackgroundAsyncThunk(
  "internalSigner/createPassword",
  async (password: string) => {
    await emitter.emit("createPassword", password)
  },
)

export const exportMnemonic = createBackgroundAsyncThunk(
  "internalSigner/exportMnemonic",
  async (
    { address, password }: { address: HexString; password: string },
    { extra: { main } },
  ) => main.exportMnemonic(address, password),
)

export const exportPrivateKey = createBackgroundAsyncThunk(
  "internalSigner/exportPrivateKey",
  async (
    { address, password }: { address: HexString; password: string },
    { extra: { main } },
  ) => main.exportPrivateKey(address, password),
)
