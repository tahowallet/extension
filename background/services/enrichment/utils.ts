import dayjs from "dayjs"
import type {
  EIP2612SignTypedDataAnnotation,
  EnrichedEVMTransaction,
  TransactionAnnotation,
} from "./types"
import { ETHEREUM } from "../../constants"
import { SmartContractFungibleAsset } from "../../assets"
import NameService from "../name"
import type { EIP712TypedData, HexString } from "../../types"
import { EIP2612TypedData } from "../../utils/signing"
import {
  ERC20TransferLog,
  TokenTrustCheck,
  transactionParticipants,
} from "../../lib/erc20"
import { normalizeEVMAddress, sameEVMAddress } from "../../lib/utils"
import type { AddressOnNetwork } from "../../accounts"
import type { NameResolverSystem } from "../name"
import { isDefined } from "../../lib/utils/type-guards"
import type { FixedPointNumber } from "../../lib/fixed-point"

export function isEIP2612TypedData(
  typedData: EIP712TypedData,
): typedData is EIP2612TypedData {
  if (typeof typedData.message.spender === "string") {
    if (
      // Must be on main chain
      typedData.domain.chainId === Number(ETHEREUM.chainID) &&
      typedData.primaryType === "Permit" &&
      // Must have all expected fields
      // @TODO use AJV validation
      ["owner", "spender", "value", "nonce", "deadline"].every(
        (key) => key in typedData.message,
      )
    ) {
      return true
    }
  }
  return false
}

export async function enrichEIP2612SignTypedDataRequest(
  typedData: EIP2612TypedData,
  nameService: NameService,
  asset: SmartContractFungibleAsset | undefined,
): Promise<EIP2612SignTypedDataAnnotation> {
  const { message, domain } = typedData
  const { value, owner, spender, nonce } = message

  // If we have a corresponding asset - use known decimals to display a human-friendly
  // amount e.g. 10 USDC.  Otherwise just display the value e.g. 10000000
  const formattedValue = asset
    ? `${Number(value) / 10 ** (asset?.decimals ?? 0)} ${asset.symbol}`
    : `${value}`

  // We only need to add the token if we're not able to properly format the value above
  const token = formattedValue === `${value}` ? domain.name : null

  const [sourceName, ownerName, spenderName] = (
    await Promise.all([
      await nameService.lookUpName({
        address: spender,
        network: ETHEREUM,
      }),
      await nameService.lookUpName(
        { address: owner, network: ETHEREUM },
        false,
      ),
      await nameService.lookUpName(
        { address: spender, network: ETHEREUM },
        false,
      ),
    ])
  ).map((nameOnNetwork) => nameOnNetwork?.resolved?.nameOnNetwork.name)

  return {
    type: "EIP-2612",
    source: sourceName ?? spender,
    displayFields: {
      owner: ownerName ?? owner,
      spender: spenderName ?? spender,
      tokenContract: domain.verifyingContract || "unknown",
      value: formattedValue,
      ...(token ? { token } : {}),
      nonce,
      expiry: dayjs.unix(Number(message.deadline)).format("DD MMM YYYY"),
    },
  }
}

export function getDistinctRecipentAddressesFromERC20Logs(
  logs: ERC20TransferLog[],
): string[] {
  return [...new Set([...logs.map(({ recipientAddress }) => recipientAddress)])]
}

export const getERC20LogsForAddresses = (
  logs: ERC20TransferLog[],
  addresses: string[],
): ERC20TransferLog[] => {
  // Normalize both sides: callers pass addresses in whatever case they came
  // in (a checksummed Safe address from a dapp, for one).
  const relevantAddresses = new Set(addresses.map(normalizeEVMAddress))

  return logs.filter(
    (log) =>
      relevantAddresses.has(normalizeEVMAddress(log.recipientAddress)) ||
      relevantAddresses.has(normalizeEVMAddress(log.senderAddress)),
  )
}

export function getRecipient(transaction: EnrichedEVMTransaction): {
  address?: HexString
  name?: string
} {
  const { annotation } = transaction

  switch (annotation?.type) {
    case "asset-transfer":
      return {
        address: annotation.recipient?.address,
        name: annotation.recipient?.annotation.nameRecord?.resolved
          .nameOnNetwork.name,
      }
    case "contract-interaction":
      return {
        address: transaction.to,
        name: annotation.contractInfo?.annotation.nameRecord?.resolved
          .nameOnNetwork.name,
      }
    case "asset-approval":
      return {
        address: annotation.spender.address,
        name: annotation.spender.annotation?.nameRecord?.resolved.nameOnNetwork
          .name,
      }
    default:
      return { address: transaction.to }
  }
}

export function getSender(transaction: EnrichedEVMTransaction): {
  address?: HexString
  name?: string
} {
  const { annotation } = transaction

  switch (annotation?.type) {
    case "asset-transfer":
      return {
        address: annotation.sender.address,
        name: annotation.sender?.annotation.nameRecord?.resolved.nameOnNetwork
          .name,
      }
    default:
      return { address: transaction.from }
  }
}

/**
 * The tracked accounts a transaction is activity for. A transfer of an
 * untrusted token makes no one but the transaction's own sender and recipient
 * relevant.
 */
export function getRelevantTransactionAddresses(
  transaction: EnrichedEVMTransaction,
  trackedAccounts: AddressOnNetwork[],
  trustsToken: TokenTrustCheck,
): string[] {
  const untrusted =
    transaction.annotation?.type === "asset-transfer" &&
    transaction.annotation.untrustedAsset === true
  const { address: recipientAddress } = untrusted
    ? { address: transaction.to }
    : getRecipient(transaction)
  const { address: senderAddress } = untrusted
    ? { address: transaction.from }
    : getSender(transaction)
  const participants = transactionParticipants(transaction, trustsToken)

  return trackedAccounts
    .filter(
      ({ address }) =>
        sameEVMAddress(recipientAddress, address) ||
        sameEVMAddress(senderAddress, address) ||
        participants.has(normalizeEVMAddress(address)),
    )
    .map(({ address }) => normalizeEVMAddress(address))
}

export type AssetTransferForAddress = {
  direction: "in" | "out"
  assetSymbol: string
  assetLogoUrl?: string
  localizedDecimalAmount: string
  /** The exact amount; absent from activities stored before it was added. */
  fixedPointAmount?: FixedPointNumber
  /**
   * The other side of the transfer: its recipient, or its sender if "in",
   * with the name it resolved to and where that name came from, if any.
   */
  counterparty: {
    address: HexString
    name?: string
    nameResolverSystem?: NameResolverSystem
  }
  /** See `AssetTransfer.untrackedAsset`. */
  untrackedAsset?: boolean
  /** See `AssetTransfer.untrustedAsset`. */
  untrustedAsset?: boolean
}

/**
 * Pick out the asset-transfer subannotations that move funds into or out of
 * the given address, tagged with their direction relative to that address.
 */
export function getAssetTransfersForAddress(
  subannotations: TransactionAnnotation[] | undefined,
  address: HexString,
): AssetTransferForAddress[] {
  return (subannotations ?? [])
    .map((subannotation): AssetTransferForAddress | undefined => {
      if (
        subannotation.type === "asset-transfer" &&
        (sameEVMAddress(subannotation.sender.address, address) ||
          sameEVMAddress(subannotation.recipient.address, address))
      ) {
        const isOutgoing = sameEVMAddress(subannotation.sender.address, address)
        const counterparty = isOutgoing
          ? subannotation.recipient
          : subannotation.sender
        const { nameRecord } = counterparty.annotation
        return {
          direction: isOutgoing ? "out" : "in",
          counterparty: {
            address: counterparty.address,
            ...(nameRecord !== undefined && {
              name: nameRecord.resolved.nameOnNetwork.name,
              nameResolverSystem: nameRecord.system,
            }),
          },
          ...(subannotation.untrackedAsset && { untrackedAsset: true }),
          ...(subannotation.untrustedAsset && { untrustedAsset: true }),
          assetSymbol: subannotation.assetAmount.asset.symbol,
          assetLogoUrl: subannotation.assetAmount.asset.metadata?.logoURL,
          localizedDecimalAmount:
            subannotation.assetAmount.localizedDecimalAmount,
          fixedPointAmount: {
            amount: subannotation.assetAmount.amount,
            decimals:
              "decimals" in subannotation.assetAmount.asset
                ? subannotation.assetAmount.asset.decimals
                : 0,
          },
        }
      }
      return undefined
    })
    .filter(isDefined)
}
