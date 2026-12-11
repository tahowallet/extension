import { TransactionResponse } from "@ethersproject/providers"
import { UnsignedTransaction } from "ethers/lib/utils"
import logger from "../../lib/logger"
import { mentionsAddress } from "../../lib/erc20"
import type { HexString, NormalizedEVMAddress, UNIXTime } from "../../types"
import type { AccountBalance, AddressOnNetwork } from "../../accounts"
import {
  AnyEVMBlock,
  AnyEVMTransaction,
  EVMNetwork,
  BlockPrices,
  TransactionRequest,
  TransactionRequestWithNonce,
  SignedTransaction,
  NetworkBaseAsset,
  RpcEndpoint,
  sameChainID,
  sameNetwork,
  toDecimalChainID,
} from "../../networks"
import {
  AnyAssetAmount,
  AssetTransfer,
  SmartContractFungibleAsset,
} from "../../assets"
import type { ERC721Transfer } from "../../nfts"
import { ETHEREUM, NETWORK_BY_CHAIN_ID } from "../../constants"
import { FeatureFlags, isEnabled } from "../../features"
import PreferenceService from "../preferences"
import type { ServiceCreatorFunction, ServiceLifecycleEvents } from "../types"
import { createDB, ChainDatabase, Transaction } from "./db"
import BaseService from "../base"
import { blockFromEthersBlock } from "./utils"
import {
  isProbablyEVMAddress,
  normalizeEVMAddress,
  sameEVMAddress,
} from "../../lib/utils"
import type {
  EnrichedEVMTransactionRequest,
  EnrichedEVMTransactionSignatureRequest,
} from "../enrichment"
import SerialFallbackProvider, {
  createProviderForChain,
  EndpointConfig,
} from "./serial-fallback-provider"
import {
  endpointConfigsForChain,
  providerEnvironmentFor,
} from "./rpc/endpoint-configs"
import { NetworkReachabilityState } from "./network-reachability"
import AssetDataHelper from "./asset-data-helper"
import InternalSignerService, { SignerImportSource } from "../internal-signer"
import type { ValidatedAddEthereumChainParameter } from "../provider-bridge/utils"
import { ISLAND_NETWORK } from "../island/contracts"
import ProviderRegistry from "./provider-registry"
import NonceAllocator from "./nonce-allocator"
import NetworkSettings, { NetworkMetadata } from "./network-settings"
import AssetTransferScanner from "./asset-transfer-scanner"
import NFTLogScanner from "./nft-log-scanner"
import NetworkWatcher, { NetworkWatcherDependencies } from "./network-watcher"
import TransactionSubmitter from "./transaction-submitter"
import { TRANSACTION_CHECK_LIFETIME_MS } from "./pending-transaction-machine"
import TransactionTracker, {
  PriorityQueuedTxToRetrieve,
  QueuedTxToRetrieve,
} from "./transaction-tracker"

interface Events extends ServiceLifecycleEvents {
  initializeActivities: {
    transactions: Transaction[]
    accounts: AddressOnNetwork[]
  }
  initializeActivitiesForAccount: {
    transactions: Transaction[]
    account: AddressOnNetwork
  }
  newAccountToTrack: AddressOnNetwork
  /** A tracked account that had gone idle is in use again. */
  accountReactivated: AddressOnNetwork
  supportedNetworks: EVMNetwork[]
  accountsWithBalances: {
    /**
     * Retrieved balance for the network's base asset
     */
    balances: AccountBalance[]
    /**
     * The respective address and network for this balance update
     */
    addressOnNetwork: AddressOnNetwork
  }
  transactionSend: HexString
  networkSubscribed: EVMNetwork
  transactionSendFailure: undefined
  assetTransfers: {
    addressNetwork: AddressOnNetwork
    assetTransfers: AssetTransfer[]
  }
  /** ERC-721 transfers a transfer scan found for an account. */
  nftTransfers: {
    addressNetwork: AddressOnNetwork
    nftTransfers: ERC721Transfer[]
  }
  block: AnyEVMBlock
  transaction: { forAccounts: string[]; transaction: AnyEVMTransaction }
  blockPrices: { blockPrices: BlockPrices; network: EVMNetwork }
  customChainAdded: ValidatedAddEthereumChainParameter
  /**
   * Whether a chain's configured RPC endpoints can be reached at all. Emitted
   * only when the verdict changes, so a chain that has been dark for an hour
   * reports once rather than once per failed call.
   */
  networkReachability: {
    chainID: string
    status: NetworkReachabilityState
  }
}

export type { PriorityQueuedTxToRetrieve, QueuedTxToRetrieve }

/** How ChainService reaches the network; the defaults are the real thing. */
export type ChainServiceDependencies = {
  createProvider?: typeof createProviderForChain
  getBlockPrices?: NetworkWatcherDependencies["getBlockPrices"]
}

/**
 * ChainService is responsible for basic network monitoring and interaction.
 * Other services rely on the chain service rather than polling networks
 * themselves.
 *
 * The service should provide
 * * Basic cached network information, like the latest block hash and height
 * * Cached account balances, account history, and transaction data
 * * Gas estimation and transaction broadcasting
 * * Event subscriptions, including events whenever
 *   * A new transaction relevant to accounts tracked is found or first
 *     confirmed
 *   * A historic account transaction is pulled and cached
 *   * Any asset transfers found for newly tracked accounts
 *   * A relevant account balance changes
 *   * New blocks
 * * ... and finally, polling and websocket providers for supported networks, in
 *   case a service needs to interact with a network directly.
 */
export default class ChainService extends BaseService<Events> {
  private providerRegistry: ProviderRegistry

  private networkSettings: NetworkSettings

  private networkWatcher: NetworkWatcher

  /** The watched networks, as they are now. */
  private get watchedNetworks(): EVMNetwork[] {
    return this.networkWatcher.watchedChainIDs().flatMap((chainID) => {
      const network = this.networkSettings.networkFor(chainID)
      return network === undefined ? [] : [network]
    })
  }

  /** Networks whose blocks and gas prices are being watched. */
  getWatchedNetworks(): EVMNetwork[] {
    return this.watchedNetworks
  }

  /** Accounts whose pending transactions are being watched. */
  getWatchedAccounts(): { address: string; chainID: string }[] {
    return [...this.networkWatcher.watchedAccounts()]
  }

  /** @deprecated Kept for tests; see {@link NetworkWatcher}. */
  private get lastUserActivityOnNetwork(): { [chainID: string]: UNIXTime } {
    return this.networkWatcher.lastActivityOnNetwork
  }

  /** @deprecated Kept for tests; see {@link NetworkWatcher}. */
  private get lastUserActivityOnAddress(): { [address: string]: UNIXTime } {
    return this.networkWatcher.lastActivityOnAddress
  }

  private nonceAllocator = new NonceAllocator((network) =>
    this.providerForNetworkOrThrow(network),
  )

  /** @deprecated Kept for tests; see {@link NonceAllocator}. */
  private get evmChainLastSeenNoncesByNormalizedAddress(): NonceAllocator["highestKnownNonce"] {
    return this.nonceAllocator.highestKnownNonce
  }

  private transactionTracker: TransactionTracker

  private assetTransferScanner: AssetTransferScanner

  private nftLogScanner: NFTLogScanner

  private transactionSubmitter: TransactionSubmitter

  /** @deprecated Kept for tests; see {@link TransactionTracker}. */
  private get transactionsToRetrieve(): PriorityQueuedTxToRetrieve[] {
    return this.transactionTracker.transactionsToRetrieve
  }

  static create: ServiceCreatorFunction<
    Events,
    ChainService,
    [Promise<PreferenceService>, Promise<InternalSignerService>]
  > = async (preferenceService, internalSignerService) =>
    new this(createDB(), await preferenceService, await internalSignerService)

  /** Like create, with stand-ins for how the service reaches the network. */
  static async createWithDependencies(
    preferenceService: Promise<PreferenceService>,
    internalSignerService: Promise<InternalSignerService>,
    dependencies: ChainServiceDependencies,
  ): Promise<ChainService> {
    return new this(
      createDB(),
      await preferenceService,
      await internalSignerService,
      dependencies,
    )
  }

  /** Every network Taho knows about. */
  getSupportedNetworks(): EVMNetwork[] {
    return this.networkSettings.supportedNetworks()
  }

  /**
   * Returns whether the chain is one Taho currently knows about, i.e. one
   * that is built in or a custom network the user hasn't removed.
   *
   * Work that started before a network was removed can finish after it: a
   * balance load, a token lookup, a popup reporting activity on the network
   * it still shows as selected. Results for a chain that fails this check
   * are dropped rather than stored or emitted, so they can't bring the
   * removed network's data back.
   *
   * Note that a chain stops counting as supported as soon as its removal
   * starts, not once the network list catches up: the chain's stored rows
   * are deleted before the list is reloaded, and a write landing in between
   * would otherwise slip through.
   *
   * @param chainID The chain to check.
   */
  isSupportedChain(chainID: string): boolean {
    return (
      !this.chainIDsBeingRemoved.has(toDecimalChainID(chainID)) &&
      this.networkSettings.networkFor(chainID) !== undefined
    )
  }

  /** Chains whose removal has started but not yet finished. */
  private chainIDsBeingRemoved = new Set<string>()

  /** Chains being tracked, in the order tracking started. */
  private trackedChainIDs: string[] = []

  private get trackedNetworks(): EVMNetwork[] {
    return this.trackedChainIDs.flatMap((chainID) => {
      const network = this.networkSettings.networkFor(chainID)
      return network === undefined ? [] : [network]
    })
  }

  assetData: AssetDataHelper

  private constructor(
    private db: ChainDatabase,
    private preferenceService: PreferenceService,
    private internalSignerService: InternalSignerService,
    {
      createProvider = createProviderForChain,
      getBlockPrices,
    }: ChainServiceDependencies = {},
  ) {
    super({
      queuedTransactions: {
        schedule: {
          delayInMinutes: 1,
          periodInMinutes: 1,
        },
        handler: () => this.handleQueuedTransactionAlarm(),
      },
      historicAssetTransfers: {
        schedule: {
          periodInMinutes: 60,
        },
        handler: () => {
          // Logs its own failures.
          void this.assetTransferScanner.continueTokenTransferBackfills()
          return this.assetTransferScanner.scanHistoricTransfers()
        },
        runAtStart: false,
      },
      recentIncomingAssetTransfers: {
        schedule: {
          periodInMinutes: 1.5,
        },
        handler: () =>
          this.scanRecentTransfers({
            incomingOnly: true,
            activeAccountsOnly: true,
          }),
      },
      forceRecentAssetTransfers: {
        schedule: {
          periodInMinutes: 12 * 60,
        },
        handler: () => this.scanRecentTransfers(),
      },
      recentAssetTransfers: {
        schedule: {
          periodInMinutes: 15,
        },
        handler: () => this.scanRecentTransfers({ activeAccountsOnly: true }),
      },
      nftTransferLogs: {
        schedule: {
          periodInMinutes: 1,
        },
        handler: () => this.nftLogScanner.tick(),
        runAtStart: false,
      },
      blockPrices: {
        runAtStart: false,
        schedule: {
          periodInMinutes: 1,
        },
        // Only wakes the service worker; the network watches poll gas on
        // their own timers.
        handler: () => {},
      },
    })

    this.assetData = new AssetDataHelper(this)

    this.networkWatcher = new NetworkWatcher({
      db,
      networkFor: (chainID) => this.networkSettings.networkFor(chainID),
      providerFor: (network) => this.providerForNetworkOrThrow(network),
      emitBlock: (block) => this.emitter.emit("block", block),
      emitBlockPrices: (update) => this.emitter.emit("blockPrices", update),
      onPendingTransaction: (transaction) =>
        this.handlePendingTransaction(transaction),
      getBlockPrices,
    })

    this.transactionTracker = new TransactionTracker({
      db: this.db,
      providerFor: (network) => this.providerForNetworkOrThrow(network),
      existingProviderFor: (network) => this.providerForNetwork(network),
      nonceAllocator: this.nonceAllocator,
      getBlockData: (network, blockHash) =>
        this.getBlockData(network, blockHash),
      emitTransaction: async (transaction) => {
        const forAccounts = (await this.getAccountsToTrack())
          .map(({ address }) => normalizeEVMAddress(address))
          .filter(
            (address) =>
              sameEVMAddress(transaction.from, address) ||
              sameEVMAddress(transaction.to, address),
          )
        this.emitter.emit("transaction", { transaction, forAccounts })
      },
    })

    this.transactionSubmitter = new TransactionSubmitter({
      providerFor: (network) => this.providerForNetworkOrThrow(network),
      nonceAllocator: this.nonceAllocator,
      transactionTracker: this.transactionTracker,
      onSent: (hash) => this.emitter.emit("transactionSend", hash),
      onSendFailed: () => this.emitter.emit("transactionSendFailure"),
    })

    this.assetTransferScanner = new AssetTransferScanner({
      db,
      assetData: this.assetData,
      getBlockHeight: (network) => this.getBlockHeight(network),
      accountsToTrack: ({ activeAccountsOnly }) =>
        this.getAccountsToTrack(activeAccountsOnly),
      isSupported: (network) =>
        this.networkSettings.networkFor(network.chainID) !== undefined,
      supportsAlchemyMethods: (network) =>
        this.providerForNetwork(network)?.supportsAlchemyMethods ?? false,
      canServeNow: (network, method) =>
        this.providerForNetwork(network)?.canServeNow(method) ?? false,
      refusesEverywhere: (network, method) =>
        this.providerForNetwork(network)?.refusesEverywhere(method) ?? false,
      enqueueTransactionLookup: (network, hash, firstSeen, priority) =>
        this.enqueueTransactionLookup(network, hash, firstSeen, priority),
      emitAssetTransfers: (addressNetwork, assetTransfers) =>
        this.emitter.emit("assetTransfers", { addressNetwork, assetTransfers }),
      emitNFTTransfers: (addressNetwork, nftTransfers) =>
        this.emitter.emit("nftTransfers", { addressNetwork, nftTransfers }),
    })

    this.nftLogScanner = new NFTLogScanner({
      db,
      accountsToTrack: () => this.getAccountsToTrack(),
      providerFor: (network) => this.providerForNetwork(network),
      getBlockHeight: (network) => this.getBlockHeight(network),
      emitNFTTransfers: (addressNetwork, nftTransfers) =>
        this.emitter.emit("nftTransfers", { addressNetwork, nftTransfers }),
    })

    this.networkSettings = new NetworkSettings(
      db,
      () => this.providerRegistry,
      (networks) => this.emitter.emit("supportedNetworks", networks),
    )

    this.providerRegistry = new ProviderRegistry({
      createProvider: (chainID, rpcEndpoints, onReachabilityChange) =>
        createProvider(
          chainID,
          endpointConfigsForChain(
            providerEnvironmentFor(
              chainID,
              rpcEndpoints,
              this.networkSettings.methodSpecificRpcConfigFor(chainID),
            ),
          ),
          onReachabilityChange,
        ),
      verifyEndpoints: (chainID, rpcEndpoints, signal) =>
        this.networkSettings.verifyNewEndpoints(chainID, rpcEndpoints, signal),
      saveEndpoints: (chainID, rpcEndpoints) =>
        this.db.setRpcEndpoints(chainID, rpcEndpoints),
      removeChain: (chainID) => this.db.removeEVMNetwork(chainID),
      onReachabilityChange: (chainID, status) =>
        this.emitReachability(chainID, status),
    })

    this.providerRegistry.onProviderReplaced(({ chainID }) =>
      this.handleProviderReplaced(chainID),
    )
  }

  override async internalStartService(): Promise<void> {
    await super.internalStartService()

    await this.db.initialize()
    await this.initializeNetworks()
    const allAccounts = await this.getAccountsToTrack()
    const accounts = allAccounts.filter(({ address }) =>
      isProbablyEVMAddress(address),
    )
    const invalidAddresses = accounts.filter(
      ({ address }) => !isProbablyEVMAddress(address),
    )
    logger.warn("Cleaning up invalid tracked addresses", invalidAddresses)
    invalidAddresses.forEach(({ address }) =>
      this.removeAccountToTrack(address),
    )
    const trackedNetworks = await this.getTrackedNetworks()

    const transactions = await this.db.getAllTransactions()

    this.emitter.emit("initializeActivities", { transactions, accounts })

    // get the latest blocks and subscribe for all active networks

    Promise.allSettled(
      accounts
        .flatMap((an) => [
          // subscribe to all account transactions
          this.subscribeToAccountTransactions(an).catch((e) => {
            logger.error(
              `Error subscribing to transactions for ${an.address} on chain ${an.network.chainID}`,
              e,
            )
          }),
        ])
        .concat(
          // Schedule any stored unconfirmed transactions for
          // retrieval---either to confirm they no longer exist, or to
          // read/monitor their status.
          trackedNetworks.map((network) =>
            Promise.all([
              this.db.getNetworkPendingTransactions(network),
              // Mined, but a receipt never came in before the restart.
              this.db.getNetworkTransactionsAwaitingReceipts(
                network,
                Date.now() - TRANSACTION_CHECK_LIFETIME_MS,
              ),
            ])
              .then((rows) => rows.flat())
              .then((pendingTransactions) => {
                pendingTransactions.forEach(
                  ({ hash, firstSeen, missingSince }) => {
                    logger.debug(
                      `Queuing pending transaction ${hash} for status lookup.`,
                    )
                    this.transactionTracker.enqueueLookup(
                      network,
                      hash,
                      firstSeen,
                      0,
                      missingSince,
                    )
                  },
                )
              })
              .catch((e) => {
                logger.error(
                  `Error queuing stored transactions for lookup on chain ${network.chainID}`,
                  e,
                )
              }),
          ),
        ),
    )
  }

  async initializeNetworks(): Promise<void> {
    const rpcEndpointConfigs = await this.db.getAllRpcEndpoints()
    await this.networkSettings.loadMethodSpecificEndpoints()

    await this.updateSupportedNetworks()

    this.getSupportedNetworks().forEach(({ chainID }) => {
      this.lastUserActivityOnNetwork[chainID] = 0
    })

    this.getSupportedNetworks().forEach(({ chainID }) =>
      this.providerRegistry.start(
        chainID,
        rpcEndpointConfigs.find((config) => config.chainID === chainID)
          ?.endpoints ?? [],
      ),
    )
  }

  /**
   * Finds a provider for the given network, or returns undefined if no such
   * provider exists.
   */
  providerForNetwork(network: EVMNetwork): SerialFallbackProvider | undefined {
    return this.providerRegistry.providerFor(
      isEnabled(FeatureFlags.USE_MAINNET_FORK)
        ? ETHEREUM.chainID
        : network.chainID,
    )
  }

  /** Sets the endpoints that serve only certain methods on a chain. */
  async setMethodSpecificEndpoints(
    chainID: string,
    rpcUrl: string,
    config: EndpointConfig,
  ): Promise<void> {
    await this.networkSettings.setMethodSpecificEndpoints(
      chainID,
      rpcUrl,
      config,
    )
  }

  async clearMethodSpecificEndpoints(chainID: string): Promise<void> {
    await this.networkSettings.clearMethodSpecificEndpoints(chainID)
  }

  /** @deprecated Use {@link setMethodSpecificEndpoints}. */
  async addCustomProvider(
    chainID: string,
    rpcUrl: string,
    config: EndpointConfig,
  ): Promise<void> {
    await this.setMethodSpecificEndpoints(chainID, rpcUrl, config)
  }

  /** @deprecated Use {@link clearMethodSpecificEndpoints}. */
  async removeCustomProvider(chainID: string): Promise<void> {
    await this.clearMethodSpecificEndpoints(chainID)
  }

  /**
   * Pulls the list of tracked networks from memory or indexedDB.
   * Defaults to ethereum in the case that neither exist.
   */
  async getTrackedNetworks(): Promise<EVMNetwork[]> {
    if (this.trackedChainIDs.length > 0) {
      return this.trackedNetworks
    }

    // Since trackedNetworks will be an empty array at extension load (or reload time)
    // we need a durable way to track which networks an extension is tracking.
    // The below code should only be called once per extension reload for extensions
    // with active accounts
    const networksToTrack = await this.getNetworksToTrack()

    await Promise.allSettled(
      networksToTrack.map(async (network) =>
        this.startTrackingNetworkOrThrow(network.chainID),
      ),
    )

    return this.trackedNetworks
  }

  private async subscribeToNetworkEvents(network: EVMNetwork): Promise<void> {
    await this.networkWatcher.watchNetwork(network.chainID)
    this.emitter.emit("networkSubscribed", network)
  }

  /**
   * Adds a supported network to list of active networks.
   */
  async startTrackingNetworkOrThrow(chainID: string): Promise<EVMNetwork> {
    const trackedNetwork = this.trackedNetworks.find((network) =>
      sameChainID(network.chainID, chainID),
    )

    if (trackedNetwork) {
      logger.warn(
        `${trackedNetwork.name} already being tracked - no need to activate it`,
      )
      return trackedNetwork
    }

    const networkToTrack = this.networkSettings.networkFor(chainID)

    if (!networkToTrack) {
      throw new Error(`Network with chainID ${chainID} is not supported`)
    }

    this.trackedChainIDs.push(networkToTrack.chainID)

    if (!this.networkWatcher.isWatching(networkToTrack.chainID)) {
      // Not awaited: the first block poll needn't hold up tracking.
      this.subscribeToNetworkEvents(networkToTrack).catch((error) =>
        logger.error("Error subscribing to", networkToTrack.chainID, error),
      )
      const addressesToTrack = new Set(
        (await this.getAccountsToTrack()).map((account) => account.address),
      )
      addressesToTrack.forEach((address) => {
        this.addAccountToTrack({
          address,
          network: networkToTrack,
        })
      })
    }

    return networkToTrack
  }

  /**
   * Finds a provider for the given network, or returns undefined if no such
   * provider exists.
   */
  providerForNetworkOrThrow(network: EVMNetwork): SerialFallbackProvider {
    const provider = this.providerForNetwork(network)

    if (!provider) {
      logger.error(
        "Request received for operation on an inactive network",
        network,
        "expected",
        this.trackedNetworks,
      )
      throw new Error(
        `Unexpected network ${network.name}, id: ${network.chainID}`,
      )
    }
    return provider
  }

  /**
   * Fills in everything but the nonce, which is left to just before signing
   * so it is least likely to be reused. Also estimates gas, reporting why if
   * the transaction looks likely to fail.
   */
  async populatePartialTransactionRequest(
    network: EVMNetwork,
    partialRequest: EnrichedEVMTransactionSignatureRequest,
    defaults: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  ): Promise<{
    transactionRequest: EnrichedEVMTransactionRequest
    gasEstimationError: string | undefined
  }> {
    return this.transactionSubmitter.populateRequest(
      network,
      partialRequest,
      defaults,
    )
  }

  /**
   * Populates the nonce for the passed EIP1559TransactionRequest, provided
   * that it is not yet populated. This process generates a new nonce based on
   * the known on-chain nonce state of the service, attempting to ensure that
   * the nonce will be unique and an increase by 1 over any other confirmed or
   * pending nonces in the mempool.
   *
   * Returns the transaction request with a guaranteed-defined nonce, suitable
   * for signing by a signer.
   */
  async populateEVMTransactionNonce(
    transactionRequest: TransactionRequest,
  ): Promise<TransactionRequestWithNonce> {
    return this.nonceAllocator.allocateNonce(transactionRequest)
  }

  /**
   * Releases the specified nonce for the given network and address. This
   * updates internal service state to allow that nonce to be reused. In cases
   * where multiple nonces were seen in a row, this will make internally
   * available for reuse all intervening nonces.
   */
  releaseEVMTransactionNonce(
    transactionRequest:
      | TransactionRequestWithNonce
      | SignedTransaction
      | AnyEVMTransaction,
  ): void {
    this.nonceAllocator.releaseNonce(transactionRequest)
  }

  async getAccountsToTrack(
    onlyActiveAccounts = false,
  ): Promise<AddressOnNetwork[]> {
    const accounts = await this.db.getAccountsToTrack()
    if (onlyActiveAccounts) {
      return accounts.filter(
        ({ address, network }) =>
          this.networkWatcher.isAddressActive(address) &&
          this.networkWatcher.isNetworkActive(network.chainID),
      )
    }
    return accounts
  }

  async getTrackedAddressesOnNetwork(
    network: EVMNetwork,
  ): Promise<AddressOnNetwork[]> {
    return this.db.getTrackedAddressesOnNetwork(network)
  }

  async getNetworksToTrack(): Promise<EVMNetwork[]> {
    const chainIDs = await this.db.getChainIDsToTrack()
    if (chainIDs.size === 0) {
      // Ethereum - default to tracking Ethereum so ENS resolution works during onboarding
      // Arbitrum Sepolia - default to tracking so we can support Island Dapp
      if (isEnabled(FeatureFlags.SUPPORT_THE_ISLAND)) {
        return [ETHEREUM, ISLAND_NETWORK]
      }

      return [ETHEREUM]
    }

    if (isEnabled(FeatureFlags.SUPPORT_THE_ISLAND)) {
      chainIDs.add(ISLAND_NETWORK.chainID)
    }

    const networks = await Promise.all(
      [...chainIDs].map(async (chainID) => {
        const network = NETWORK_BY_CHAIN_ID[chainID]
        if (!network) {
          return this.db.getEVMNetworkByChainID(chainID)
        }
        return network
      }),
    )

    return networks.filter((network): network is EVMNetwork => !!network)
  }

  async removeAccountToTrack(address: string): Promise<void> {
    await this.db.removeAccountToTrack(address)
  }

  async getLatestBaseAccountBalance({
    address,
    network,
  }: AddressOnNetwork): Promise<AccountBalance> {
    const normalizedAddress = normalizeEVMAddress(address)

    const provider = this.providerForNetworkOrThrow(network)
    const balance = await provider.getBalance(normalizedAddress)

    const trackedAccounts = await this.getAccountsToTrack()
    const allTrackedAddresses = new Set(
      trackedAccounts.map((account) => account.address),
    )
    // The network may have been removed while the balance was in flight.
    const isStillSupported = this.isSupportedChain(network.chainID)

    const accountBalance: AccountBalance = {
      address: normalizedAddress,
      network,
      assetAmount: {
        // Data stored in chain db for network base asset might be stale
        asset: await this.db.getBaseAssetForNetwork(network.chainID),
        amount: balance.toBigInt(),
      },
      dataSource: provider.supportsBoar ? "boar" : "generic-rpc",
      retrievedAt: Date.now(),
    }

    // Don't emit or save if the account or its network isn't tracked
    if (isStillSupported && allTrackedAddresses.has(normalizedAddress)) {
      this.emitter.emit("accountsWithBalances", {
        balances: [accountBalance],
        addressOnNetwork: {
          address: normalizedAddress,
          network,
        },
      })

      await this.db.addBalance(accountBalance)
    }

    return accountBalance
  }

  async addAccountToTrack(addressNetwork: AddressOnNetwork): Promise<void> {
    if (!isProbablyEVMAddress(addressNetwork.address)) {
      logger.warn("Refusing to track invalid address", addressNetwork)
      return
    }
    if (!this.isSupportedChain(addressNetwork.network.chainID)) {
      // Tracking it would only bring a removed network's data back.
      logger.warn("Refusing to track address on unknown network", {
        address: addressNetwork.address,
        chainID: addressNetwork.network.chainID,
      })
      return
    }

    const source = this.internalSignerService.getSignerSourceForAddress(
      addressNetwork.address,
    )
    const isAccountOnNetworkAlreadyTracked =
      await this.db.getTrackedAccountOnNetwork(addressNetwork)
    if (!isAccountOnNetworkAlreadyTracked) {
      // Skip save, emit and savedTransaction emission on resubmission
      await this.db.addAccountToTrack(addressNetwork)
      this.emitter.emit("newAccountToTrack", addressNetwork)
    }
    this.emitSavedTransactions(addressNetwork)
    this.subscribeToAccountTransactions(addressNetwork).catch((e) => {
      logger.error(
        "chainService/addAccountToTrack: Error subscribing to account transactions for",
        {
          address: addressNetwork.address,
          chainID: addressNetwork.network.chainID,
        },
        e,
      )
    })
    if (source !== SignerImportSource.internal) {
      // Logs its own failures.
      void this.assetTransferScanner.scanHistoricTransfersFor(addressNetwork)
    }
  }

  async getBlockHeight(network: EVMNetwork): Promise<number> {
    const cachedBlock = await this.db.getLatestBlock(network)
    if (cachedBlock) {
      return cachedBlock.blockHeight
    }
    return this.providerForNetworkOrThrow(network).getBlockNumber()
  }

  /**
   * Return cached information on a block if it's in the local DB.
   *
   * Otherwise, retrieve the block from the specified network, caching and
   * returning the object.
   *
   * @param network the EVM network we're interested in
   * @param blockHash the hash of the block we're interested in
   */
  async getBlockData(
    network: EVMNetwork,
    blockHash: string,
  ): Promise<AnyEVMBlock> {
    const cachedBlock = await this.db.getBlock(network, blockHash)
    if (cachedBlock) {
      return cachedBlock
    }

    // Looking for new block
    const resultBlock =
      await this.providerForNetworkOrThrow(network).getBlock(blockHash)

    const block = blockFromEthersBlock(network, resultBlock)

    await this.db.addBlock(block)
    this.emitter.emit("block", block)
    return block
  }

  /**
   * A transaction from the local database if it's there, and otherwise from
   * the chain, saved and followed until it confirms.
   */
  /** Stored transactions in key order, starting after the given key. */
  async getTransactionsAfter(
    after: [string, string] | undefined,
    limit: number,
  ): Promise<Transaction[]> {
    return this.db.getTransactionsAfter(after, limit)
  }

  /** Whether a receipt on the network can be looked up right now. */
  canLookUpReceipts(network: EVMNetwork): boolean {
    return (
      this.providerForNetwork(network)?.canServeNow(
        "eth_getTransactionReceipt",
      ) ?? false
    )
  }

  /**
   * Looks up a transaction's index in its block from its receipt and records
   * it on the stored transaction. Resolves to undefined without a receipt.
   */
  async lookUpTransactionIndex(
    network: EVMNetwork,
    hash: HexString,
  ): Promise<number | undefined> {
    const receipt =
      await this.providerForNetworkOrThrow(network).getTransactionReceipt(hash)
    const transactionIndex = receipt?.transactionIndex
    if (transactionIndex !== undefined) {
      await this.db.setTransactionIndex(network, hash, transactionIndex)
    }
    return transactionIndex
  }

  async getTransaction(
    network: EVMNetwork,
    txHash: HexString,
  ): Promise<AnyEVMTransaction> {
    return this.transactionTracker.getTransaction(network, txHash)
  }

  /**
   * Queues a transaction lookup, which runs on a timer. Lookups that keep
   * failing are given up on a while after `firstSeen`.
   */
  enqueueTransactionLookup(
    network: EVMNetwork,
    txHash: HexString,
    firstSeen: UNIXTime,
    priority = 0,
  ): void {
    this.transactionTracker.enqueueLookup(network, txHash, firstSeen, priority)
  }

  /**
   * Queues lookups for an account's transactions that aren't saved yet.
   */
  async enqueueTransactionLookups(
    addressNetwork: AddressOnNetwork,
    hashes: HexString[],
  ): Promise<void> {
    await this.assetTransferScanner.enqueueUnsaved(addressNetwork, hashes)
  }

  /**
   * Looks up the transactions that sent a token to each tracked account on
   * its network. Failures are logged.
   */
  async backfillTokenTransfers(
    asset: SmartContractFungibleAsset,
  ): Promise<void> {
    const accounts = (await this.getAccountsToTrack()).filter(
      ({ network }) => network.chainID === asset.homeNetwork.chainID,
    )
    const results = await Promise.allSettled(
      accounts.map((addressNetwork) =>
        this.assetTransferScanner.backfillTokenTransfers(
          addressNetwork,
          asset.contractAddress,
        ),
      ),
    )
    logger.errorLogRejectedPromises(
      `Couldn't look up ${asset.symbol} transfers for`,
      results,
      accounts,
    )
  }

  /** Stops backfilling the transfers of a token the user hid. */
  async stopTokenTransferBackfills(
    asset: SmartContractFungibleAsset,
  ): Promise<void> {
    await this.db.deleteTokenTransferBackfillsFor(
      asset.homeNetwork.chainID,
      normalizeEVMAddress(asset.contractAddress),
    )
  }

  isTransactionLookupQueued(network: EVMNetwork, txHash: HexString): boolean {
    return this.transactionTracker.isLookupQueued(network, txHash)
  }

  dequeueTransactionLookup(network: EVMNetwork, txHash: HexString): void {
    this.transactionTracker.dequeueLookup(network, txHash)
  }

  /** @deprecated Use {@link enqueueTransactionLookup}. */
  queueTransactionHashToRetrieve(
    network: EVMNetwork,
    txHash: HexString,
    firstSeen: UNIXTime,
    priority = 0,
  ): void {
    this.enqueueTransactionLookup(network, txHash, firstSeen, priority)
  }

  /** @deprecated Use {@link isTransactionLookupQueued}. */
  isTransactionHashQueued(txNetwork: EVMNetwork, txHash: HexString): boolean {
    return this.isTransactionLookupQueued(txNetwork, txHash)
  }

  /** @deprecated Use {@link dequeueTransactionLookup}. */
  removeTransactionHashFromQueue(network: EVMNetwork, txHash: HexString): void {
    this.dequeueTransactionLookup(network, txHash)
  }

  /** The gas a transaction needs, plus 10% to be safe. */
  async estimateGasLimit(
    network: EVMNetwork,
    transactionRequest: TransactionRequest,
  ): Promise<bigint> {
    return this.transactionSubmitter.estimateGasLimit(
      network,
      transactionRequest,
    )
  }

  async estimateL1RollupGasPrice(network: EVMNetwork): Promise<bigint> {
    return this.transactionSubmitter.estimateL1RollupGasPrice(network)
  }

  async estimateL1RollupFeeForOptimism(
    network: EVMNetwork,
    transaction: UnsignedTransaction | EnrichedEVMTransactionRequest,
  ): Promise<bigint> {
    return this.transactionSubmitter.estimateL1RollupFeeForOptimism(
      network,
      transaction,
    )
  }

  /**
   * Broadcasts a signed transaction and follows it. A failed broadcast is
   * saved as failed, and its nonce released.
   */
  async broadcastSignedTransaction(
    transaction: SignedTransaction,
  ): Promise<void> {
    await this.transactionSubmitter.broadcastSigned(transaction)
  }

  async markAccountActivity({
    address,
    network,
  }: AddressOnNetwork): Promise<void> {
    // A stale popup can report activity on a network that has since been
    // removed. There is nothing left to track there.
    if (!this.isSupportedChain(network.chainID)) {
      return
    }

    // If we find ourselves having untracked this account for some reason and
    // there's activity on it, track it.
    if (
      !(await this.getAccountsToTrack()).some(
        (account) =>
          sameEVMAddress(account.address, address) &&
          sameNetwork(account.network, network),
      )
    ) {
      await this.addAccountToTrack({ address, network })
    }

    const addressWasIdle = this.isAddressIdle(address)
    const networkWasIdle = this.isNetworkIdle(network.chainID)
    this.markNetworkActivity(network.chainID)
    this.networkWatcher.markAddressActivity(address)
    if (addressWasIdle || networkWasIdle) {
      // Reactivating a potentially deactivated address
      this.loadRecentAssetTransfers({ address, network })
      this.getLatestBaseAccountBalance({ address, network })
      this.emitter.emit("accountReactivated", { address, network })
    }
  }

  async markNetworkActivity(chainID: string): Promise<void> {
    this.networkWatcher.markNetworkActivity(chainID)
  }

  isAddressIdle(address: string): boolean {
    return this.networkWatcher.isAddressIdle(address)
  }

  isNetworkIdle(chainID: string): boolean {
    return this.networkWatcher.isNetworkIdle(chainID)
  }

  /** @deprecated Use {@link isAddressIdle}. */
  addressIsInactive(address: string): boolean {
    return this.isAddressIdle(address)
  }

  /** @deprecated Use {@link isNetworkIdle}. */
  networkIsInactive(chainID: string): boolean {
    return this.isNetworkIdle(chainID)
  }

  /**
   * Polls gas prices once on every watched network in use.
   *
   * @deprecated Each network's watch polls on its own timer.
   */
  async pollBlockPrices(): Promise<void> {
    await Promise.allSettled(
      this.networkWatcher
        .watchedChainIDs()
        .map((chainID) => this.pollBlockPricesForNetwork(chainID)),
    )
  }

  /** Polls a watched network's gas prices, if it's in use. */
  async pollBlockPricesForNetwork(chainID: string): Promise<void> {
    await this.networkWatcher.pollGasPrices(chainID)
  }

  async send(
    method: string,
    params: unknown[],
    network: EVMNetwork,
  ): Promise<unknown> {
    return this.providerForNetworkOrThrow(network).send(method, params)
  }

  /**
   * Looks a transaction up on chain; `null` if no endpoint knows it.
   *
   * @deprecated It no longer cancels anything; a transaction is dropped only
   * once it has been missing for the grace period.
   */
  async getOrCancelTransaction(
    network: EVMNetwork,
    hash: string,
  ): Promise<TransactionResponse | null | undefined> {
    return this.providerForNetworkOrThrow(network).getTransaction(hash)
  }

  /* *****************
   * PRIVATE METHODS *
   * **************** */

  /** Scans recent blocks for transfers; see {@link AssetTransferScanner}. */
  private async scanRecentTransfers(
    options: { incomingOnly?: boolean; activeAccountsOnly?: boolean } = {},
  ): Promise<void> {
    await this.assetTransferScanner.scanRecentTransfers(options)
  }

  private async loadRecentAssetTransfers(
    addressNetwork: AddressOnNetwork,
  ): Promise<void> {
    await this.assetTransferScanner.scanRecentTransfersFor(addressNetwork)
  }

  private async handleQueuedTransactionAlarm(): Promise<void> {
    this.transactionTracker.startLookups()
  }

  /** Emits the account's saved transactions that mention its address. */
  async emitSavedTransactions(account: AddressOnNetwork): Promise<void> {
    const { address, network } = account
    const transactions = (
      await this.db.getTransactionsForNetwork(network)
    ).filter((transaction) => mentionsAddress(transaction, address))

    this.emitter.emit("initializeActivitiesForAccount", {
      transactions,
      account,
    })
  }

  /**
   * Given a list of AddressOnNetwork objects, return only the ones that
   * are currently being tracked.
   */
  async filterTrackedAddressesOnNetworks(
    addressesOnNetworks: AddressOnNetwork[],
  ): Promise<AddressOnNetwork[]> {
    const accounts = await this.getAccountsToTrack()

    return addressesOnNetworks.filter(({ address, network }) =>
      accounts.some(
        ({ address: trackedAddress, network: trackedNetwork }) =>
          sameEVMAddress(trackedAddress, address) &&
          network.name === trackedNetwork.name,
      ),
    )
  }

  private async subscribeToAccountTransactions(
    addressNetwork: AddressOnNetwork,
  ): Promise<void> {
    await this.networkWatcher.watchAccount(addressNetwork)
  }

  private handleProviderReplaced(chainID: string): void {
    this.networkWatcher.providerReplaced(chainID)
  }

  private async handlePendingTransaction(
    transaction: AnyEVMTransaction,
  ): Promise<void> {
    await this.transactionTracker.handlePendingTransaction(transaction)
  }

  async getNetworkBaseAssets(): Promise<NetworkBaseAsset[]> {
    return this.db.getAllBaseAssets()
  }

  // Used to add non-default chains via wallet_addEthereumChain
  async addCustomChain(
    chainInfo: ValidatedAddEthereumChainParameter,
  ): Promise<EVMNetwork> {
    const network = await this.networkSettings.addCustomChain(chainInfo)

    await this.startTrackingNetworkOrThrow(chainInfo.chainId)

    this.emitter.emit("customChainAdded", chainInfo)
    return network
  }

  /**
   * Replaces the stored RPC endpoint list for any known network — built-in
   * or custom — and swaps in a provider that uses it. Only endpoints that
   * aren't already stored are checked.
   */
  async setRpcEndpointsForChain(
    chainID: string,
    rpcEndpoints: RpcEndpoint[],
  ): Promise<void> {
    await this.networkSettings.setRpcEndpoints(chainID, rpcEndpoints)
  }

  async getRpcEndpointsForChain(chainID: string): Promise<RpcEndpoint[]> {
    return this.networkSettings.rpcEndpointsFor(chainID)
  }

  /** See {@link NetworkSettings.updateSettings}. */
  async updateNetworkSettings(
    chainID: string,
    rpcEndpoints: RpcEndpoint[],
    blockExplorerUrl: string,
    metadata?: NetworkMetadata,
  ): Promise<EVMNetwork> {
    return this.networkSettings.updateSettings(chainID, {
      rpcEndpoints,
      blockExplorerUrl,
      metadata,
    })
  }

  /** See {@link NetworkSettings.rpcConfigFor}. */
  async getRpcConfigForChain(chainID: string): Promise<{
    rpcEndpoints: RpcEndpoint[]
    managedRpcEndpoints: RpcEndpoint[]
  }> {
    return this.networkSettings.rpcConfigFor(chainID)
  }

  /**
   * Announces a chain's reachability. Deduplication is the provider's job —
   * its tracker only reports transitions — but a provider replacement reports
   * unconditionally, since the tracker it is replacing took its state with it.
   */
  private emitReachability(
    chainID: string,
    status: NetworkReachabilityState,
  ): void {
    this.networkWatcher.reachabilityChanged(chainID, status)
    this.emitter.emit("networkReachability", { chainID, status })
  }

  async removeCustomChain(chainID: string): Promise<void> {
    const decimalChainID = toDecimalChainID(chainID)
    this.chainIDsBeingRemoved.add(decimalChainID)

    this.trackedChainIDs = this.trackedChainIDs.filter(
      (tracked) => !sameChainID(tracked, chainID),
    )
    this.networkWatcher.stopWatchingNetwork(chainID)

    try {
      await this.networkSettings.removeCustomChain(chainID)
    } finally {
      this.chainIDsBeingRemoved.delete(decimalChainID)
    }
  }

  /**
   * Returns the chain IDs that the chain database holds rows for, as found by
   * {@link ChainDatabase.getChainIDsWithData}.
   */
  async getChainIDsWithData(): Promise<Set<string>> {
    return this.db.getChainIDsWithData()
  }

  /**
   * Removes what is kept for a chain that has left the network list: its
   * rows in the chain database, and the nonces and activity times held for
   * it in memory. Returns the number of rows deleted.
   *
   * Note that this is for chains that are no longer supported. The caller
   * decides which those are, and it leaves built-in networks alone.
   *
   * @param chainID The chain whose data to remove.
   */
  async removeChainData(chainID: string): Promise<number> {
    const decimalChainID = toDecimalChainID(chainID)
    delete this.nonceAllocator.highestKnownNonce[decimalChainID]
    delete this.lastUserActivityOnNetwork[decimalChainID]
    return this.db.removeChainData(decimalChainID)
  }

  async updateSupportedNetworks(): Promise<void> {
    await this.networkSettings.refreshSupportedNetworks()
  }

  async queryAccountTokenDetails(
    contractAddress: NormalizedEVMAddress,
    addressOnNetwork: AddressOnNetwork,
    existingAsset?: SmartContractFungibleAsset,
  ): Promise<AnyAssetAmount<SmartContractFungibleAsset>> {
    const { network } = addressOnNetwork

    const balance = await this.assetData.getTokenBalance(
      addressOnNetwork,
      contractAddress,
    )

    if (existingAsset) {
      return {
        asset: existingAsset,
        amount: balance.amount,
      }
    }

    const asset = await this.assetData
      .getTokenMetadata({
        contractAddress,
        homeNetwork: network,
      })
      .catch(() => undefined)

    if (!asset) {
      throw logger.buildError(
        "Unable to retrieve metadata for custom asset",
        contractAddress,
        "on chain:",
        network.chainID,
      )
    }

    return {
      asset,
      amount: balance.amount,
    }
  }
}
