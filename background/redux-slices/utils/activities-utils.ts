import {
  AnyAsset,
  assetAmountToDesiredDecimals,
  isSmartContractFungibleAsset,
  SmartContractFungibleAsset,
} from "../../assets"
import { isTrustedAsset } from "./asset-utils"
import type { AnyEVMTransaction } from "../../networks"
import type { NameResolverSystem } from "../../services/name"
import {
  convertToEth,
  isMaxUint256,
  normalizeEVMAddress,
  sameEVMAddress,
  weiToGwei,
} from "../../lib/utils"
import { Transaction } from "../../services/chain/db"
import {
  EnrichedEVMTransaction,
  type TransactionAnnotation,
} from "../../services/enrichment"
import {
  type AssetTransferForAddress,
  getAssetTransfersForAddress,
  getRecipient,
  getSender,
} from "../../services/enrichment/utils"
import { getExecutedSafeAddress } from "../../services/enrichment/safe"
import type { HexString } from "../../types"
import type { FixedPointNumber } from "../../lib/fixed-point"
import { ERC20TransferLog, parseLogsForERC20Transfers } from "../../lib/erc20"
import { parseLogsForWrappedDepositsAndWithdrawals } from "../../lib/wrappedAsset"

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
   * When the activity shows one of the account's token transfers, how many
   * others the transaction has.
   */
  otherTransferCount?: number
  /** Where the activity sits in the account's list; absent until mined. */
  position?: [number, number]
}

/** How many activities a page of an account's activity holds. */
export const ACTIVITY_PAGE_SIZE = 25

/** Where a page of an account's activity starts: below this activity. */
export type ActivityCursor = {
  position: [number, number]
  hash: HexString
}

/** A name already resolved for an address, if there is one. */
export type CachedNameLookup = (
  address: HexString,
) => { name: string; system: NameResolverSystem } | undefined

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
 * The address's token transfers in the given subannotations, leaving out
 * transfers of untrusted tokens.
 */
function getTrustedAssetTransfersForAddress(
  subannotations: TransactionAnnotation[] | undefined,
  address: HexString,
): AssetTransferForAddress[] {
  return getAssetTransfersForAddress(subannotations, address).filter(
    ({ untrustedAsset }) => untrustedAsset !== true,
  )
}

/**
 * When available, finds a trusted token transfer involving the account in
 * the transaction, preferring an inbound transfer. If there are more
 * transfers involving the account, also returns a count of those.
 */
function findAccountTransfer(
  transaction: EnrichedEVMTransaction,
  account: HexString,
):
  | { transfer: AssetTransferForAddress; otherTransferCount: number }
  | undefined {
  const transfers = getTrustedAssetTransfersForAddress(
    transaction.annotation?.subannotations,
    account,
  )
  const transfer =
    transfers.find(({ direction }) => direction === "in") ?? transfers[0]

  return transfer === undefined
    ? undefined
    : { transfer, otherTransferCount: transfers.length - 1 }
}

/**
 * A transaction's activity, as seen by `account` if one is given.
 *
 * If the account sent or received the transaction, or the transaction is
 * itself a token transfer, the activity describes the transaction. If the
 * account only shows up in the transaction's trusted token transfers, the
 * activity describes one of those transfers instead, preferring one the
 * account received, and `otherTransferCount` counts the rest. Without an
 * account, the activity always describes the transaction.
 */
export const getActivity = (
  transaction: Transaction | EnrichedEVMTransaction,
  account?: HexString,
): Activity => {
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
    ...(blockHeight !== null && {
      position: [
        blockHeight,
        ("transactionIndex" in transaction
          ? transaction.transactionIndex
          : undefined) ?? -1,
      ],
    }),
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

    if (
      account === undefined ||
      sameEVMAddress(from, account) ||
      sameEVMAddress(to, account) ||
      annotation?.type === "asset-transfer"
    ) {
      return activity
    }

    const found = findAccountTransfer(transaction, account)
    if (found === undefined) {
      return activity
    }

    const { transfer, otherTransferCount } = found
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
      ...(otherTransferCount > 0 && { otherTransferCount }),
    }
  }

  return activity
}

/** Bump to enrich stored activities again when they're next shown. */
export const ACTIVITY_VERSION = 1

/**
 * A token transfer in an activity's transaction. The token's details are
 * looked up when shown.
 */
export type ActivitySubannotation = {
  type: "asset-transfer"
  /**
   * Whose balance the transfer changes: the activity's account, or a Safe the
   * transaction executed.
   */
  account: HexString
  direction: "in" | "out"
  contractAddress: HexString
  amount: bigint
  counterparty: HexString
}

/** An account's activity in one mined transaction, as stored. */
export type StoredActivity = {
  /** Normalized. */
  address: HexString
  chainID: string
  hash: HexString
  /**
   * The block and the transaction's index in it. The index is -1 until it's
   * looked up.
   */
  position: [number, number]
  /** Set while the transaction's index in its block is still to be found. */
  needsTransactionIndex?: 1
  /** `ACTIVITY_VERSION` once enriched, 0 before. */
  version: number
  activity: Activity
  subannotations: ActivitySubannotation[]
}

/**
 * Builds a mined transaction's activity for each of the given accounts,
 * keeping the token transfers `includeTransfer` accepts.
 */
export function buildStoredActivities(
  transaction: Transaction | EnrichedEVMTransaction,
  accounts: HexString[],
  includeTransfer: (transfer: ERC20TransferLog) => boolean,
): StoredActivity[] {
  const { blockHeight, hash, network } = transaction
  if (blockHeight === null) {
    return []
  }

  const logs = "logs" in transaction ? (transaction.logs ?? []) : []
  // One log at a time, to keep transfers in log order.
  const transfers = logs
    .flatMap((log) => [
      ...parseLogsForERC20Transfers([log]),
      ...parseLogsForWrappedDepositsAndWithdrawals([log]),
    ])
    .filter(includeTransfer)
  const safeAddress = getExecutedSafeAddress(transaction)
  const enriched =
    isEnrichedTransaction(transaction) && transaction.annotation !== undefined
  const transactionIndex =
    "transactionIndex" in transaction ? transaction.transactionIndex : undefined

  return accounts.map((account) => {
    const address = normalizeEVMAddress(account)
    const owners = [
      ...new Set([
        address,
        ...(safeAddress === undefined
          ? []
          : [normalizeEVMAddress(safeAddress)]),
      ]),
    ]

    const subannotations = transfers.flatMap(
      ({ contractAddress, amount, senderAddress, recipientAddress }) =>
        owners.flatMap((owner) => {
          const transfer = (
            direction: "in" | "out",
            counterparty: HexString,
          ): ActivitySubannotation => ({
            type: "asset-transfer",
            account: owner,
            direction,
            contractAddress: normalizeEVMAddress(contractAddress),
            amount,
            counterparty: normalizeEVMAddress(counterparty),
          })
          return [
            ...(sameEVMAddress(senderAddress, owner)
              ? [transfer("out", recipientAddress)]
              : []),
            ...(sameEVMAddress(recipientAddress, owner)
              ? [transfer("in", senderAddress)]
              : []),
          ]
        }),
    )

    return {
      address,
      chainID: network.chainID,
      hash,
      position: [blockHeight, transactionIndex ?? -1],
      ...(transactionIndex === undefined && { needsTransactionIndex: 1 }),
      version: enriched ? ACTIVITY_VERSION : 0,
      activity: getActivity(transaction, address),
      subannotations,
    }
  })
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

function getDetailRows(
  tx: AnyEVMTransaction,
  blockTimestamp: number | undefined,
): ActivityDetail[] {
  return [
    { label: "Block Height", value: getBlockHeight(tx) },
    { label: "Amount", value: getAmount(tx) },
    { label: "Max Fee/Gas", value: getGweiPrice(tx.maxFeePerGas) },
    { label: "Gas Price", value: getGweiPrice(tx.gasPrice) },
    { label: "Gas", value: "gasUsed" in tx ? tx.gasUsed.toString() : "" },
    { label: "Nonce", value: tx.nonce.toString() },
    { label: "Timestamp", value: getTimestamp(blockTimestamp) },
  ]
}

export function getActivityDetails(
  tx: EnrichedEVMTransaction,
  accountAddress: HexString = tx.from,
): ActivityDetails {
  const { subannotations } = tx.annotation ?? {}
  const safeAddress = getExecutedSafeAddress(tx)

  return {
    rows: getDetailRows(tx, tx.annotation?.blockTimestamp),
    balanceChanges: {
      address: accountAddress,
      transfers: getTrustedAssetTransfersForAddress(
        subannotations,
        accountAddress,
      ),
    },
    ...(safeAddress !== undefined && {
      safeBalanceChanges: {
        address: safeAddress,
        transfers: getTrustedAssetTransfersForAddress(
          subannotations,
          safeAddress,
        ),
      },
    }),
  }
}

/**
 * Whether a stored activity is shown: the account sent or received the
 * transaction, or a trusted token's transfer in it involves the account.
 * Tokens can lose trust after an activity is stored.
 */
export function isShownActivity(
  { activity, address, subannotations }: StoredActivity,
  trustsToken: (contractAddress: HexString) => boolean,
): boolean {
  return (
    sameEVMAddress(activity.from, address) ||
    sameEVMAddress(activity.to, address) ||
    subannotations.some(
      ({ account, contractAddress }) =>
        sameEVMAddress(account, address) && trustsToken(contractAddress),
    )
  )
}

/**
 * A stored transfer as shown, or undefined unless the wallet knows and
 * trusts its token.
 */
export function transferFromStored(
  { direction, contractAddress, amount, counterparty }: ActivitySubannotation,
  assets: AnyAsset[],
  nameFor: CachedNameLookup,
): AssetTransferForAddress | undefined {
  const known = assets.find(
    (candidate): candidate is SmartContractFungibleAsset =>
      isSmartContractFungibleAsset(candidate) &&
      sameEVMAddress(candidate.contractAddress, contractAddress),
  )
  if (known === undefined || !isTrustedAsset(known)) {
    return undefined
  }

  const name = nameFor(counterparty)
  return {
    direction,
    assetSymbol: known.symbol,
    assetLogoUrl: known.metadata?.logoURL,
    localizedDecimalAmount: assetAmountToDesiredDecimals(
      { asset: known, amount },
      ACTIVITY_DECIMALS,
    ).toLocaleString("default", { maximumFractionDigits: ACTIVITY_DECIMALS }),
    fixedPointAmount: { amount, decimals: known.decimals },
    counterparty: {
      address: counterparty,
      ...(name !== undefined && {
        name: name.name,
        nameResolverSystem: name.system,
      }),
    },
  }
}

/**
 * A stored activity as shown, with names resolved since it was stored and
 * its count of other transfers worked out from the tokens trusted now.
 */
export function activityFromStored(
  { activity, position, address, subannotations }: StoredActivity,
  assets: AnyAsset[],
  nameFor: CachedNameLookup,
): Activity {
  const named = (party: Activity["recipient"]): Activity["recipient"] => {
    const found =
      party.address === undefined ? undefined : nameFor(party.address)
    return found === undefined ? party : { ...party, name: found.name }
  }

  const { otherTransferCount: _, ...shown } = activity
  const showsAccountTransfer =
    activity.type === "asset-transfer" &&
    !sameEVMAddress(activity.from, address) &&
    !sameEVMAddress(activity.to, address)
  const transferCount = showsAccountTransfer
    ? subannotations.filter(
        (subannotation) =>
          sameEVMAddress(subannotation.account, address) &&
          transferFromStored(subannotation, assets, nameFor) !== undefined,
      ).length
    : 0

  return {
    ...shown,
    position,
    recipient: named(activity.recipient),
    sender: named(activity.sender),
    ...(transferCount > 1 && { otherTransferCount: transferCount - 1 }),
  }
}

/** An activity's details from what's stored for it, without enriching. */
export function getStoredActivityDetails(
  transaction: AnyEVMTransaction,
  stored: StoredActivity,
  assets: AnyAsset[],
  nameFor: CachedNameLookup,
): ActivityDetails {
  const transfersOf = (account: HexString) =>
    stored.subannotations
      .filter((subannotation) => sameEVMAddress(subannotation.account, account))
      .map((subannotation) =>
        transferFromStored(subannotation, assets, nameFor),
      )
      .filter((transfer) => transfer !== undefined)
  const safeAddress = getExecutedSafeAddress(transaction)

  return {
    rows: getDetailRows(transaction, stored.activity.blockTimestamp),
    balanceChanges: {
      address: stored.address,
      transfers: transfersOf(stored.address),
    },
    ...(safeAddress !== undefined && {
      safeBalanceChanges: {
        address: safeAddress,
        transfers: transfersOf(safeAddress),
      },
    }),
  }
}
