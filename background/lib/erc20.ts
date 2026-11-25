import { BaseProvider, Provider } from "@ethersproject/providers"
import { BigNumber, ethers } from "ethers"
import _ from "lodash"

import {
  EventFragment,
  Fragment,
  FunctionFragment,
  TransactionDescription,
} from "ethers/lib/utils"
import { SmartContractAmount, SmartContractFungibleAsset } from "../assets"
import { AnyEVMTransaction, EVMLog, SmartContract } from "../networks"
import type { HexString } from "../types"
import { normalizeEVMAddress } from "./utils"
import type { AddressOnNetwork } from "../accounts"
import {
  AggregateContractResponse,
  CHAIN_SPECIFIC_MULTICALL_CONTRACT_ADDRESSES,
  MULTICALL_ABI,
  MULTICALL_CONTRACT_ADDRESS,
} from "./multicall"
import logger from "./logger"
import { isFulfilledPromise } from "./utils/type-guards"

export const ERC20_FUNCTIONS = {
  allowance: FunctionFragment.from(
    "allowance(address owner, address spender) view returns (uint256)",
  ),
  approve: FunctionFragment.from(
    "approve(address spender, uint256 value) returns (bool)",
  ),
  balanceOf: FunctionFragment.from(
    "balanceOf(address owner) view returns (uint256)",
  ),
  decimals: FunctionFragment.from("decimals() view returns (uint8)"),
  name: FunctionFragment.from("name() view returns (string)"),
  symbol: FunctionFragment.from("symbol() view returns (string)"),
  totalSupply: FunctionFragment.from("totalSupply() view returns (uint256)"),
  transfer: FunctionFragment.from(
    "transfer(address to, uint amount) returns (bool)",
  ),
  transferFrom: FunctionFragment.from(
    "transferFrom(address from, address to, uint amount) returns (bool)",
  ),
}

const ERC20_EVENTS = {
  Transfer: EventFragment.from(
    "Transfer(address indexed from, address indexed to, uint amount)",
  ),
  Approval: EventFragment.from(
    "Approval(address indexed owner, address indexed spender, uint amount)",
  ),
}

export const ERC20_ABI = Object.values<Fragment>(ERC20_FUNCTIONS).concat(
  Object.values(ERC20_EVENTS),
)

export const ERC20_INTERFACE = new ethers.utils.Interface(ERC20_ABI)

const TRANSFER_TOPIC = ERC20_INTERFACE.getEventTopic(ERC20_EVENTS.Transfer)

export const ERC2612_FUNCTIONS = {
  permit: FunctionFragment.from(
    "permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  ),
  nonces: FunctionFragment.from("nonces(address owner) view returns (uint256)"),
  DOMAIN: FunctionFragment.from("DOMAIN_SEPARATOR() view returns (bytes32)"),
}

export const ERC2612_ABI = ERC20_ABI.concat(Object.values(ERC2612_FUNCTIONS))

export const ERC2612_INTERFACE = new ethers.utils.Interface(ERC2612_ABI)

/*
 * Get an account's balance from an ERC20-compliant contract.
 */
export async function getBalance(
  provider: BaseProvider,
  tokenAddress: string,
  account: string,
): Promise<bigint> {
  const token = new ethers.Contract(tokenAddress, ERC20_ABI, provider)

  return BigInt((await token.balanceOf(account)).toString())
}

/**
 * Returns the metadata for a single ERC20 token by calling the contract
 * directly. Certain providers may support more efficient lookup strategies.
 */
export async function getMetadata(
  provider: BaseProvider,
  tokenSmartContract: SmartContract,
): Promise<SmartContractFungibleAsset> {
  const token = new ethers.Contract(
    tokenSmartContract.contractAddress,
    ERC20_ABI,
    provider,
  )

  try {
    const [symbol, name, decimals] = await Promise.all(
      [
        ERC20_FUNCTIONS.symbol,
        ERC20_FUNCTIONS.name,
        ERC20_FUNCTIONS.decimals,
      ].map(({ name: functionName }) => token.callStatic[functionName]()),
    )

    return {
      ...tokenSmartContract,
      symbol,
      name,
      decimals,
    }
  } catch (error) {
    logger.warn("Invalid metadata for token", tokenSmartContract)
    throw new Error("Could not retrieve erc20 token metadata", { cause: error })
  }
}

/**
 * Parses a contract input/data field as if it were an ERC20 transaction.
 * Returns the parsed data if parsing succeeds, otherwise returns `undefined`.
 */
export function parseERC20Tx(
  input: string,
): TransactionDescription | undefined {
  try {
    return ERC20_INTERFACE.parseTransaction({
      data: input,
    })
  } catch (err) {
    return undefined
  }
}

/**
 * Information bundle from an ostensible ERC20 transfer log using Taho types.
 */
export type ERC20TransferLog = {
  contractAddress: string
  amount: bigint
  senderAddress: HexString
  recipientAddress: HexString
}

/**
 * Parses the given list of EVM logs, returning information on any contained
 * ERC20 transfers.
 *
 * Note that the returned data should only be considered valid if the logs are
 * from a known asset address; this function does not check the asset address,
 * it only tries to blindly parse each log as if it were an ERC20 Transfer
 * event.
 *
 * Logs with other than three topics are skipped: ERC-721 `Transfer` shares
 * the topic hash but indexes its token ID as a fourth topic.
 *
 * @param logs An arbitrary list of EVMLogs, some of which may represent ERC20
 *        `Transfer` events.
 * @return Information on any logs that were parsable as ERC20 `Transfer`
 *         events. This does _not_ mean they are guaranteed to be ERC20
 *         `Transfer` events, simply that they can be parsed as such.
 */
export function parseLogsForERC20Transfers(logs: EVMLog[]): ERC20TransferLog[] {
  return logs
    .map(({ contractAddress, data, topics }) => {
      // Decoding is slow, and would fail for other events anyway.
      if (topics.length !== 3 || topics[0]?.toLowerCase() !== TRANSFER_TOPIC) {
        return undefined
      }

      try {
        const decoded = ERC20_INTERFACE.decodeEventLog(
          ERC20_EVENTS.Transfer,
          data,
          topics,
        )

        if (
          typeof decoded.to === "undefined" ||
          typeof decoded.from === "undefined" ||
          typeof decoded.amount === "undefined"
        ) {
          return undefined
        }

        return {
          contractAddress,
          amount: (decoded.amount as BigNumber).toBigInt(),
          senderAddress: decoded.from,
          recipientAddress: decoded.to,
        }
      } catch (_err) {
        return undefined
      }
    })
    .filter((info): info is ERC20TransferLog => typeof info !== "undefined")
}

/** Whether a token, by contract address, is trusted. */
export type TokenTrustCheck = (contractAddress: HexString) => boolean

/**
 * Whether the address is the transaction's sender or recipient, or appears in
 * any of its logs' topics. A cheap check to run before
 * {@link transactionParticipants}, which decodes logs.
 */
export function mentionsAddress(
  transaction: AnyEVMTransaction,
  address: HexString,
): boolean {
  const hex = address.toLowerCase().slice(2)
  const logs = "logs" in transaction ? (transaction.logs ?? []) : []
  return (
    transaction.from.toLowerCase().endsWith(hex) ||
    (transaction.to?.toLowerCase().endsWith(hex) ?? false) ||
    logs.some(({ topics }) =>
      topics.some((topic) => topic.toLowerCase().endsWith(hex)),
    )
  )
}

/**
 * The normalized addresses a transaction involves: its sender and recipient,
 * and the sender and recipient of each trusted token's ERC-20 transfer its
 * logs show, which is how a token sent to an address shows up. Anyone can
 * mint a token that logs transfers to or from any address, so untrusted
 * tokens' transfers don't count.
 */
export function transactionParticipants(
  transaction: AnyEVMTransaction,
  trustsToken: TokenTrustCheck,
): Set<HexString> {
  const logs = "logs" in transaction ? (transaction.logs ?? []) : []
  return new Set(
    [
      transaction.from,
      transaction.to,
      ...parseLogsForERC20Transfers(logs).flatMap(
        ({ contractAddress, senderAddress, recipientAddress }) =>
          trustsToken(contractAddress) ? [senderAddress, recipientAddress] : [],
      ),
    ].flatMap((address) =>
      address === undefined || address === null
        ? []
        : [normalizeEVMAddress(address)],
    ),
  )
}

export const getTokenBalances = async (
  { address, network }: AddressOnNetwork,
  tokenAddresses: HexString[],
  provider: Provider,
): Promise<SmartContractAmount[]> => {
  const multicallAddress =
    CHAIN_SPECIFIC_MULTICALL_CONTRACT_ADDRESSES[network.chainID] ||
    MULTICALL_CONTRACT_ADDRESS

  // This helps limiting gas and payload size
  const MAX_LOOKUPS_PER_CALL = 300

  const contract = new ethers.Contract(
    multicallAddress,
    MULTICALL_ABI,
    provider,
  )

  const balanceOfCallData = ERC20_INTERFACE.encodeFunctionData("balanceOf", [
    address,
  ])

  // Looking up balances for N tokens in M batches on chain P
  logger.debug(
    "Looking up balances for",
    tokenAddresses.length,
    "tokens in",
    Math.ceil(tokenAddresses.length / MAX_LOOKUPS_PER_CALL),
    "batches on chain",
    network.chainID,
  )

  const lookups = _.chunk(tokenAddresses, MAX_LOOKUPS_PER_CALL).map(
    async (batch) => {
      const response = (await contract.callStatic.tryBlockAndAggregate(
        // false === don't require all calls to succeed
        false,
        batch.map((tokenAddress) => [tokenAddress, balanceOfCallData]),
      )) as AggregateContractResponse

      return response.returnData.flatMap((data, i) => {
        if (!data.success) {
          return []
        }

        if (data.returnData === "0x00" || data.returnData === "0x") {
          return []
        }

        return {
          amount: ERC20_INTERFACE.decodeFunctionResult(
            "balanceOf",
            data.returnData,
          )[0].toBigInt(),
          smartContract: {
            contractAddress: batch[i],
            homeNetwork: network,
          },
        }
      })
    },
  )

  return (await Promise.allSettled(lookups))
    .filter(isFulfilledPromise)
    .flatMap((result) => result.value)
}
