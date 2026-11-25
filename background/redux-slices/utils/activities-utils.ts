import { assetAmountToDesiredDecimals } from "../../assets"
import {
  convertToEth,
  isMaxUint256,
  normalizeEVMAddress,
  sameEVMAddress,
  weiToGwei,
} from "../../lib/utils"
import { Transaction } from "../../services/chain/db"
import { EnrichedEVMTransaction } from "../../services/enrichment"
import {
  type AssetTransferForAddress,
  getAssetTransfersForAddress,
  getRecipient,
  getSender,
} from "../../services/enrichment/utils"
import { getExecutedSafeAddress } from "../../services/enrichment/safe"
import type { HexString } from "../../types"
import type { FixedPointNumber } from "../../lib/fixed-point"

enum TxStatus {
  FAIL = 0,
  SUCCESS = 1,
}

export const INFINITE_VALUE = "infinite"

export type Activity = {
  status?: number
  type?: string
  to?: string
  recipient: { address?: HexString; name?: string }
  sender: { address?: HexString; name?: string }
  from: string
  blockHeight: number | null
  value: string
  /**
   * The exact amount behind `value`, if it has one; absent from activities
   * stored before it was added.
   */
  fixedPointValue?: FixedPointNumber
  nonce: number
  hash: string
  blockHash: string | null
  blockTimestamp?: number
  assetSymbol: string
  assetLogoUrl?: string
  /**
   * How many more of the account's transfers the transaction made, beyond
   * the one shown, when it appears only through its token transfers.
   */
  otherTransferCount?: number
}

export type ActivityDetail = {
  label: string
  value: string
}

const ACTIVITY_DECIMALS = 2

function isEnrichedTransaction(
  transaction: Transaction | EnrichedEVMTransaction,
): transaction is EnrichedEVMTransaction {
  return "annotation" in transaction
}

function getAmount(tx: EnrichedEVMTransaction): string {
  const {
    value,
    network: {
      baseAsset: { symbol },
    },
  } = tx
  if (value == null || typeof value === "undefined") {
    return "(Unknown)"
  }

  return `${convertToEth(value) || "0"} ${symbol}`
}

function getBlockHeight(tx: EnrichedEVMTransaction): string {
  const { blockHeight } = tx
  const status = "status" in tx ? tx.status : undefined
  if (
    blockHeight !== null &&
    status !== undefined &&
    status !== TxStatus.SUCCESS
  ) {
    return "(failed)"
  }
  if (blockHeight !== null) {
    return blockHeight.toString()
  }
  if (blockHeight === null && status === TxStatus.FAIL) {
    return "(dropped)"
  }

  return "(pending)"
}

function getGweiPrice(value: bigint | null | undefined): string {
  if (value === null || typeof value === "undefined") {
    return "(Unknown)"
  }
  return `${weiToGwei(value) || "0"} Gwei`
}

function getTimestamp(blockTimestamp: number | undefined) {
  return blockTimestamp
    ? new Date(blockTimestamp * 1000).toLocaleString()
    : "(Unknown)"
}

const getAssetSymbol = (transaction: EnrichedEVMTransaction) => {
  const { annotation } = transaction

  switch (annotation?.type) {
    case "asset-transfer":
    case "asset-approval":
      return annotation.assetAmount.asset.symbol
    default:
      return transaction.asset.symbol
  }
}

const getValue = (transaction: Transaction | EnrichedEVMTransaction) => {
  const { asset, value } = transaction
  const localizedValue = assetAmountToDesiredDecimals(
    {
      asset,
      amount: value,
    },
    ACTIVITY_DECIMALS,
  ).toLocaleString("default", {
    maximumFractionDigits: ACTIVITY_DECIMALS,
  })

  if (isEnrichedTransaction(transaction)) {
    const { annotation } = transaction
    switch (annotation?.type) {
      case "asset-transfer":
        return annotation.assetAmount.localizedDecimalAmount
      case "asset-approval":
        return isMaxUint256(annotation.assetAmount.amount)
          ? INFINITE_VALUE
          : annotation.assetAmount.localizedDecimalAmount
      default:
        return localizedValue
    }
  }

  return localizedValue
}

const getFixedPointValue = (
  transaction: Transaction | EnrichedEVMTransaction,
): FixedPointNumber | undefined => {
  const annotation = isEnrichedTransaction(transaction)
    ? transaction.annotation
    : undefined
  switch (annotation?.type) {
    case "asset-approval":
      if (isMaxUint256(annotation.assetAmount.amount)) return undefined
    // falls through
    case "asset-transfer": {
      const { amount, asset } = annotation.assetAmount
      return { amount, decimals: "decimals" in asset ? asset.decimals : 0 }
    }
    default:
      return { amount: transaction.value, decimals: transaction.asset.decimals }
  }
}

/**
 * Shows a transaction an account neither sent nor received, which it appears
 * in only through a token transfer, as that transfer.
 */
function asTransferFor(
  activity: Activity,
  transaction: EnrichedEVMTransaction,
  account: HexString,
): Activity {
  const { annotation } = transaction
  if (
    sameEVMAddress(transaction.from, account) ||
    sameEVMAddress(transaction.to, account) ||
    activity.type === "asset-transfer"
  ) {
    return activity
  }

  const transfers = getAssetTransfersForAddress(
    annotation?.subannotations,
    account,
  ).filter(({ untrustedAsset }) => untrustedAsset !== true)
  const transfer =
    transfers.find(({ direction }) => direction === "in") ?? transfers[0]
  if (transfer === undefined) {
    return activity
  }

  const self = { address: account }
  const counterparty = {
    address: transfer.counterparty.address,
    name: transfer.counterparty.name,
  }
  return {
    ...activity,
    type: "asset-transfer",
    value: transfer.localizedDecimalAmount,
    fixedPointValue: transfer.fixedPointAmount,
    assetSymbol: transfer.assetSymbol,
    assetLogoUrl: transfer.assetLogoUrl,
    sender: transfer.direction === "in" ? counterparty : self,
    recipient: transfer.direction === "in" ? self : counterparty,
    ...(transfers.length > 1 && { otherTransferCount: transfers.length - 1 }),
  }
}

/**
 * Returns a transaction's activity. With `account`, a transaction the
 * account appears in only through a token transfer shows as that transfer.
 */
export const getActivity = (
  transaction: Transaction | EnrichedEVMTransaction,
  account?: HexString,
): Activity => {
  // An untrusted token's transfer shows as the bare transaction.
  if (
    isEnrichedTransaction(transaction) &&
    transaction.annotation?.type === "asset-transfer" &&
    transaction.annotation.untrustedAsset
  ) {
    const { annotation, ...bare } = transaction
    const activity: Activity = {
      ...getActivity(bare as unknown as Transaction),
      type: "contract-interaction",
      blockTimestamp: annotation.blockTimestamp,
    }
    return account === undefined
      ? activity
      : asTransferFor(activity, transaction, account)
  }

  const { to, from, blockHeight, nonce, hash, blockHash, asset } = transaction

  let activity: Activity = {
    status: "status" in transaction ? transaction.status : undefined,
    to: to && normalizeEVMAddress(to),
    from: normalizeEVMAddress(from),
    recipient: { address: to },
    sender: { address: from },
    blockHeight,
    assetSymbol: asset.symbol,
    nonce,
    hash,
    blockHash,
    value: getValue(transaction),
    fixedPointValue: getFixedPointValue(transaction),
  }

  if (isEnrichedTransaction(transaction)) {
    const { annotation } = transaction

    activity = {
      ...activity,
      type: annotation?.type,
      value: getValue(transaction),
      blockTimestamp: annotation?.blockTimestamp,
      assetLogoUrl: annotation?.transactionLogoURL,
      assetSymbol: getAssetSymbol(transaction),
      recipient: getRecipient(transaction),
      sender: getSender(transaction),
    }

    if (account !== undefined) {
      return asTransferFor(activity, transaction, account)
    }
  }

  return activity
}

export const sortActivities = (a: Activity, b: Activity): number => {
  if (
    a.blockHeight === null ||
    b.blockHeight === null ||
    a.blockHeight === b.blockHeight
  ) {
    // Sort dropped transactions after their corresponding successful ones.
    if (a.nonce === b.nonce) {
      if (a.blockHeight === null) {
        return 1
      }
      if (b.blockHeight === null) {
        return -1
      }
    }
    // Sort by nonce if a block height is missing or equal between two
    // transactions, as long as the two activities are on the same network;
    // otherwise, sort as before.
    return b.nonce - a.nonce
  }
  // null means pending or dropped, these are always sorted above everything
  // if networks don't match.
  if (a.blockHeight === null && b.blockHeight === null) {
    return 0
  }
  if (a.blockHeight === null) {
    return -1
  }
  if (b.blockHeight === null) {
    return 1
  }
  return b.blockHeight - a.blockHeight
}

export type ActivityBalanceChanges = {
  address: HexString
  transfers: AssetTransferForAddress[]
}

export type ActivityDetails = {
  rows: ActivityDetail[]
  /** Token movements for the account the activity is being viewed from. */
  balanceChanges: ActivityBalanceChanges
  /**
   * Token movements for the Safe, when the transaction executes a Safe
   * transaction. The Safe's own transfers are usually the point of it; the
   * executor's balances may not change at all.
   */
  safeBalanceChanges?: ActivityBalanceChanges
}

export function getActivityDetails(
  tx: EnrichedEVMTransaction,
  accountAddress: HexString = tx.from,
): ActivityDetails {
  const { subannotations } = tx.annotation ?? {}
  const safeAddress = getExecutedSafeAddress(tx)
  const trustedTransfersFor = (address: HexString) =>
    getAssetTransfersForAddress(subannotations, address).filter(
      ({ untrustedAsset }) => untrustedAsset !== true,
    )

  return {
    rows: [
      { label: "Block Height", value: getBlockHeight(tx) },
      { label: "Amount", value: getAmount(tx) },
      { label: "Max Fee/Gas", value: getGweiPrice(tx.maxFeePerGas) },
      { label: "Gas Price", value: getGweiPrice(tx.gasPrice) },
      { label: "Gas", value: "gasUsed" in tx ? tx.gasUsed.toString() : "" },
      { label: "Nonce", value: tx.nonce.toString() },
      {
        label: "Timestamp",
        value: getTimestamp(tx.annotation?.blockTimestamp),
      },
    ],
    balanceChanges: {
      address: accountAddress,
      transfers: trustedTransfersFor(accountAddress),
    },
    ...(safeAddress !== undefined && {
      safeBalanceChanges: {
        address: safeAddress,
        transfers: trustedTransfersFor(safeAddress),
      },
    }),
  }
}
