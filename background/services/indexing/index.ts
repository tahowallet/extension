import logger from "../../lib/logger"
import isUserIdle from "../../lib/idle"
import { FeatureFlags, isEnabled } from "../../features"
import type { HexString } from "../../types"
import { EVMNetwork, sameNetwork } from "../../networks"
import type { AccountBalance, AddressOnNetwork } from "../../accounts"
import {
  AnyAsset,
  AnyAssetMetadata,
  FungibleAsset,
  isSmartContractFungibleAsset,
  keyAssetsByAddress,
  PricePoint,
  SmartContractAmount,
  SmartContractFungibleAsset,
} from "../../assets"
import {
  FIAT_CURRENCIES,
  NETWORK_BY_CHAIN_ID,
  SECOND,
  USD,
} from "../../constants"
import { getPrices, getTokenPrices, getPricePoint } from "../../lib/prices"

import {
  getUSDPriceForBaseAsset,
  getUSDPriceForTokens,
} from "../../lib/priceOracle"
import {
  fetchAndValidateTokenList,
  mergeAssets,
  networkAssetsFromLists,
} from "../../lib/token-lists"
import PreferenceService from "../preferences"
import ChainService from "../chain"
import type { ServiceCreatorFunction, ServiceLifecycleEvents } from "../types"
import { getOrCreateDb, IndexingDatabase } from "./db"
import { livePriceMeasurement } from "./history/live"
import {
  BalanceSeriesInfo,
  LIVE_PRICE_SPACING,
  trustResolverFor,
} from "./history/records"
import { HistoryBackfill } from "./history/backfill"
import { deleteLegacyIndexingWhenIdle } from "./legacy-db"
import {
  ValueHistory,
  ValueHistoryQuery,
  valueHistory,
} from "./history/value-history"
import BaseService from "../base"
import type { EnrichedEVMTransaction } from "../enrichment/types"
import {
  normalizeAddressOnNetwork,
  normalizeEVMAddress,
  sameEVMAddress,
} from "../../lib/utils"
import {
  isBaselineTrustedAsset,
  isUnverifiedAsset,
  isTrustedAsset,
  isSameAsset,
  FullAssetID,
} from "../../redux-slices/utils/asset-utils"

export type { ValueHistory, ValueHistoryQuery }

// Transactions seen within this many blocks of the chain tip will schedule a
// token refresh sooner than the standard rate.
const FAST_TOKEN_REFRESH_BLOCK_RANGE = 10
// The number of ms to coalesce tokens whose balances are known to have changed
// before balance-checking them.
const ACCELERATED_TOKEN_REFRESH_TIMEOUT = 300

/**
 * How often the service should update token lists, token lists are also
 * retrieved and updated at extension startup. In minutes, for alarms.
 */
const TOKEN_LIST_UPDATE_MINS = 12 * 60

/**
 * How often the service queries balances for accounts that have recently
 * interacted with the wallet. In minutes, for alarms.
 */
const BALANCE_REFRESH_ACTIVE_ACCOUNTS_MINS = 1

/**
 * How often the service queries balances for all accounts. In minutes, for
 * alarms.
 */
const BALANCE_REFRESH_ALL_ACCOUNTS_MINS = 60

interface Events extends ServiceLifecycleEvents {
  accountsWithBalances: {
    /**
     * Retrieved token balances
     */
    balances: AccountBalance[]
    /**
     * The respective address and network for these balances,
     * useful for identifying which account has no balances left
     * when the balances array is empty
     */
    addressOnNetwork: AddressOnNetwork
  }
  prices: PricePoint[]
  assetsLoaded: {
    assets: AnyAsset[]
    /**
     * Loading scope indicates what assets are represented in the payload:
     * - `all`: the payload contains all tracked assets and should be used to
     *          replace any lists of tracked assets elsewhere in the system.
     * - `network`: the payload contains all tracked assets for the given
     *              networks in the payload, and should be used to replace any
     *              network-specific lists.
     * - `incremental`: the payload makes no representation of completeness and
     *                  should only be used to update or add assets from the
     *                  payload.
     */
    loadingScope: "all" | "network" | "incremental"
  }
  refreshAsset: SmartContractFungibleAsset
  removeAssetData: SmartContractFungibleAsset
}

function allowVerifyAssetByManualImport(
  asset: SmartContractFungibleAsset,
  verified?: boolean,
): boolean {
  // Only not baseline trusted and unverified assets can be verified.
  if (!isBaselineTrustedAsset(asset) && isUnverifiedAsset(asset)) {
    return !!verified
  }

  return false
}

/**
 * IndexingService is responsible for pulling and maintaining all application-
 * level "indexing" data — things like fungible token balances and NFTs, as well
 * as more abstract application concepts like governance proposals.
 *
 * Today, the service periodically polls for price and token balance
 * changes for all tracked tokens and accounts, as well as up to date
 * token metadata. Relevant prices and balances are emitted as events.
 *
 * It also keeps chartable history of those prices and balances, along with
 * the base asset balances the chain service reports. History is thinned as it
 * ages, and what the wallet missed is slowly backfilled, newest first, out to
 * two years; see {@link HistoryBackfill}.
 */
export default class IndexingService extends BaseService<Events> {
  /** A pending accelerated active sweep. */
  #activeAccountBalanceAlarm: NodeJS.Timer | null = null

  #activeSweepRunning = false

  #allAccountBalanceAlarm: NodeJS.Timer | null = null

  #pricesUpdateTimer: NodeJS.Timer | null = null

  /**
   * Resolves once token lists are loaded and assets are cached, which a full
   * balance sweep needs. A field rather than a start-up local because the
   * sweep can run from the base class's start, before this class's.
   */
  #assetsReady = Promise.withResolvers<void>()

  #holdsBalance:
    | ((
        addressOnNetwork: AddressOnNetwork,
        asset: SmartContractFungibleAsset,
      ) => boolean)
    | undefined

  /** Balance loads in flight, keyed by chain ID and address. */
  #balanceLoadsInFlight = new Map<
    string,
    Promise<[AccountBalance, SmartContractAmount[]]>
  >()

  private cachedAssets: Record<EVMNetwork["chainID"], AnyAsset[]> =
    Object.fromEntries(
      Object.keys(NETWORK_BY_CHAIN_ID).map((network) => [network, []]),
    )

  /**
   * Create a new IndexingService. The service isn't initialized until
   * startService() is called and resolved.
   *
   * @param preferenceService - Required for token metadata and currency
   *        preferences.
   * @param chainService - Required for chain interactions.
   * @returns A new, initializing IndexingService
   */
  static create: ServiceCreatorFunction<
    Events,
    IndexingService,
    [Promise<PreferenceService>, Promise<ChainService>]
  > = async (preferenceService, chainService, dexieOptions) =>
    new this(
      await getOrCreateDb(dexieOptions),
      await preferenceService,
      await chainService,
    )

  private constructor(
    private db: IndexingDatabase,
    private preferenceService: PreferenceService,
    private chainService: ChainService,
  ) {
    super({
      balanceActiveAccounts: {
        schedule: {
          periodInMinutes: BALANCE_REFRESH_ACTIVE_ACCOUNTS_MINS,
        },
        handler: () => this.refreshAccountBalances(true),
      },
      balanceAllAccounts: {
        schedule: {
          periodInMinutes: BALANCE_REFRESH_ALL_ACCOUNTS_MINS,
        },
        handler: async () => {
          await this.#assetsReady.promise
          await this.refreshAccountBalances(false)
        },
        runAtStart: true,
      },
      tokenLists: {
        schedule: {
          periodInMinutes: TOKEN_LIST_UPDATE_MINS,
        },
        handler: () => this.fetchAndCacheTokenLists(),
      },
      prices: {
        schedule: {
          delayInMinutes: 1,
          periodInMinutes: 1,
        },
        handler: () => this.scheduleUpdateAssetsPrices(),
      },
      historyCompaction: {
        schedule: { delayInMinutes: 5, periodInMinutes: 60 },
        handler: () => {
          void this.compactHistory()
        },
      },
      // Backfill is the only part of history that calls out to RPCs, so it
      // waits until history is shown.
      ...(isEnabled(FeatureFlags.SUPPORT_VALUE_HISTORY)
        ? {
            historyBackfill: {
              schedule: { delayInMinutes: 2, periodInMinutes: 1 },
              handler: () => {
                void this.historyBackfill.tick()
              },
            },
          }
        : {}),
      legacyIndexingCleanup: {
        schedule: { delayInMinutes: 5, periodInMinutes: 10 },
        handler: () => {
          deleteLegacyIndexingWhenIdle(isUserIdle).catch((error) =>
            logger.warn("Couldn't delete the legacy indexing database", error),
          )
        },
      },
    })
    this.historyBackfill = new HistoryBackfill({
      db,
      chainService,
      trustResolver: () => this.trustResolver(),
      getAssetsToTrack: () => this.getAssetsToTrack(),
    })
  }

  /**
   * Backfills the price and balance history the wallet didn't record live;
   * see {@link HistoryBackfill}.
   */
  private historyBackfill: HistoryBackfill

  override async internalStartService(): Promise<void> {
    await super.internalStartService()

    this.connectChainServiceEvents()

    // Kick off token list fetching in the background
    const tokenListLoad = this.fetchAndCacheTokenLists()

    this.chainService.emitter.once("serviceStarted").then(async () => {
      this.scheduleUpdateAssetsPrices()

      const trackedNetworks = await this.chainService.getTrackedNetworks()

      // Push any assets we have cached in the db for all active networks
      Promise.allSettled(
        trackedNetworks.map(async (network) => {
          await this.cacheAssetsForNetwork(network)
          this.emitter.emit("assetsLoaded", {
            assets: this.getCachedAssets(network),
            loadingScope: "network",
          })
        }),
      )
        .then(() => tokenListLoad)
        .catch((error) => logger.error("Error loading token lists", error))
        .finally(() => this.#assetsReady.resolve())
    })
  }

  /**
   * Installs a check for whether an account currently holds a nonzero amount
   * of an asset. Zero balances are recorded and emitted only when this says
   * the account held some, so the zero replaces the old amount once. Without
   * a check, zero balances are always kept.
   */
  setBalanceHeldCheck(
    holdsBalance: (
      addressOnNetwork: AddressOnNetwork,
      asset: SmartContractFungibleAsset,
    ) => boolean,
  ): void {
    this.#holdsBalance = holdsBalance
  }

  /**
   * Get all assets we're tracking, for both balances and prices. Only fungible
   * assets are currently supported.
   *
   * @returns An array of fungible smart contract assets.
   */
  async getAssetsToTrack(): Promise<SmartContractFungibleAsset[]> {
    return this.db.getAssetsToTrack()
  }

  /**
   * Begin tracking the price and any balance changes of a fungible network-
   * specific asset.
   *
   * @param asset The fungible asset to track.
   */
  async addAssetToTrack(asset: SmartContractFungibleAsset): Promise<void> {
    // TODO Track across all account/network pairs, not just on one network or
    // TODO account.
    await this.db.addAssetToTrack(asset)
  }

  /**
   * Check whether the specified asset is already being tracked.
   *
   * @param asset The fungible asset to track.
   */
  async isTrackingAsset(asset: SmartContractFungibleAsset): Promise<boolean> {
    return this.db.isTrackingAsset(asset)
  }

  /**
   * Adds/updates a custom asset, invalidates internal cache for asset network
   * @param asset The custom asset
   */
  async addOrUpdateCustomAsset(
    asset: SmartContractFungibleAsset,
  ): Promise<void> {
    await this.db.addOrUpdateCustomAsset(asset)
    await this.cacheAssetsForNetwork(asset.homeNetwork)
  }

  /**
   * Returns the chain IDs that the indexing database holds tokens or price
   * and balance history for. See
   * {@link IndexingDatabase.getChainIDsWithData}.
   */
  async getChainIDsWithData(): Promise<Set<string>> {
    return this.db.getChainIDsWithData()
  }

  /**
   * Removes what is kept for a chain that has left the network list: its
   * tracked tokens, custom token metadata, price and balance history, and
   * its cached assets. Returns the number of rows deleted.
   *
   * @param chainID The chain whose data to remove.
   */
  async removeChainData(chainID: string): Promise<number> {
    delete this.cachedAssets[chainID]
    return this.db.removeChainData(chainID)
  }

  /**
   * Returns the value over time of the queried accounts' balances, sampled at
   * `samples` points across the queried span, along with when coverage starts
   * and whether backfill is still filling in the queried series.
   */
  async getValueHistory(query: ValueHistoryQuery): Promise<ValueHistory> {
    return valueHistory(query, {
      db: this.db,
      trustResolver: () => this.trustResolver(),
      isBackfillPending: (key) => this.historyBackfill.isPending(key),
    })
  }

  /**
   * Returns a function that says whether a balance series' asset is trusted
   * right now, judged from the assets this service currently knows on each
   * tracked network; see {@link trustResolverFor}.
   */
  private async trustResolver(): Promise<
    (series: BalanceSeriesInfo) => boolean
  > {
    return trustResolverFor(
      await this.chainService.getTrackedNetworks(),
      (network) => this.getCachedAssets(network),
    )
  }

  /**
   * Thins the price and balance history down to its retention tiers; see
   * {@link IndexingDatabase.compactHistory}.
   */
  private async compactHistory(): Promise<void> {
    try {
      const dropped = await this.db.compactHistory(Date.now())
      logger.debug("History compacted", { dropped })
    } catch (error) {
      logger.warn("History compaction failed", error)
    }
  }

  /**
   * Retrieves cached assets data from internal cache
   * @returns An array of assets, including network base assets, token list
   *          assets and custom assets.
   */
  getCachedAssets(network: EVMNetwork): AnyAsset[] {
    return this.cachedAssets[network.chainID] ?? []
  }

  /**
   * Caches to memory asset metadata from hard-coded base assets and configured token
   * lists.
   */
  async cacheAssetsForNetwork(network: EVMNetwork): Promise<void> {
    // FIXME Somewhere along the line, we started confusing tracked and custom
    // FIXME assets as informational data. We pull tracked and then custom
    // FIXME assets, but really this should never touch custom assets; all
    // FIXME custom assets should be tracked if we want to pull them.
    const trackedAssets = (await this.db.getAssetsToTrack()).filter((asset) =>
      sameNetwork(asset.homeNetwork, network),
    )
    const customAssets = await this.db.getActiveCustomAssetsByNetworks([
      network,
    ])
    const tokenListPrefs =
      await this.preferenceService.getTokenListPreferences()
    const tokenLists = await this.db.getLatestTokenLists(tokenListPrefs.urls)

    this.cachedAssets[network.chainID] = mergeAssets<FungibleAsset>(
      [network.baseAsset],
      trackedAssets,
      customAssets,
      networkAssetsFromLists(network, tokenLists),
    )
  }

  /**
   * Find the metadata for a known SmartContractFungibleAsset based on the
   * network and address.
   *
   * @param network - the home network of the asset
   * @param contractAddress - the address of the asset on its home network
   */
  getKnownSmartContractAsset(
    network: EVMNetwork,
    contractAddress: HexString,
  ): SmartContractFungibleAsset | undefined {
    const knownAssets = this.getCachedAssets(network)

    const searchResult = knownAssets.find(
      (asset): asset is SmartContractFungibleAsset =>
        isSmartContractFungibleAsset(asset) &&
        sameNetwork(asset.homeNetwork, network) &&
        sameEVMAddress(asset.contractAddress, contractAddress),
    )

    return searchResult
  }

  /* *****************
   * PRIVATE METHODS *
   ******************* */

  private acceleratedTokenRefresh: {
    timeout: ReturnType<typeof setTimeout> | undefined
    assetLookups: {
      asset: SmartContractFungibleAsset
      addressOnNetwork: AddressOnNetwork
    }[]
  } = {
    timeout: undefined,
    assetLookups: [],
  }

  notifyEnrichedTransaction(
    enrichedEVMTransaction: EnrichedEVMTransaction,
  ): void {
    const jointAnnotations =
      typeof enrichedEVMTransaction.annotation === "undefined"
        ? []
        : [
            enrichedEVMTransaction.annotation,
            ...(enrichedEVMTransaction.annotation.subannotations ?? []),
          ]

    jointAnnotations.forEach(async (annotation) => {
      // Note asset transfers of smart contract assets to or from an
      // address we're tracking, and ensure we're tracking that asset +
      // that we do an accelerated balance check.
      if (
        typeof annotation !== "undefined" &&
        annotation.type === "asset-transfer" &&
        isSmartContractFungibleAsset(annotation.assetAmount.asset)
      ) {
        const { asset } = annotation.assetAmount
        const annotationAddressesOnNetwork = [
          annotation.sender.address,
          annotation.recipient.address,
        ].map((address) => ({
          address,
          network: enrichedEVMTransaction.network,
        }))

        const trackedAddresesOnNetworks =
          await this.chainService.filterTrackedAddressesOnNetworks(
            annotationAddressesOnNetwork,
          )

        // An asset has baseline trust if we are already tracking the asset
        // (e.g. via a previously baseline-trusted interaction or via a token
        // list) OR the sender is a tracked address.
        const baselineTrustedAsset =
          typeof this.getKnownSmartContractAsset(
            enrichedEVMTransaction.network,
            asset.contractAddress,
          ) !== "undefined" ||
          (
            await this.chainService.filterTrackedAddressesOnNetworks([
              {
                address: normalizeEVMAddress(enrichedEVMTransaction.from),
                network: enrichedEVMTransaction.network,
              },
            ])
          ).length > 0

        if (baselineTrustedAsset) {
          const assetLookups = trackedAddresesOnNetworks.map(
            (addressOnNetwork) => ({
              asset,
              addressOnNetwork,
            }),
          )

          this.acceleratedTokenRefresh.assetLookups.push(...assetLookups)
          this.acceleratedTokenRefresh.timeout ??= setTimeout(
            this.handleAcceleratedTokenRefresh.bind(this),
            ACCELERATED_TOKEN_REFRESH_TIMEOUT,
          )
        }
      }
    })
  }

  private async handleAcceleratedTokenRefresh(): Promise<void> {
    try {
      const { assetLookups } = this.acceleratedTokenRefresh

      this.acceleratedTokenRefresh.timeout = undefined
      this.acceleratedTokenRefresh.assetLookups = []

      const lookupsByAddressOnNetwork = assetLookups.reduce<
        [AddressOnNetwork, SmartContractFungibleAsset[]][]
      >((lookups, { asset, addressOnNetwork: { address, network } }) => {
        const existingAddressOnNetworkIndex = lookups.findIndex(
          ([{ address: existingAddress, network: existingNetwork }]) =>
            sameEVMAddress(address, existingAddress) &&
            sameNetwork(network, existingNetwork),
        )

        if (existingAddressOnNetworkIndex !== -1) {
          lookups[existingAddressOnNetworkIndex][1].push(asset)
        } else {
          lookups.push([{ address, network }, [asset]])
        }

        return lookups
      }, [])

      lookupsByAddressOnNetwork.forEach(([addressOnNetwork, assets]) => {
        this.retrieveTokenBalances(addressOnNetwork, assets)
      })
    } catch (error) {
      logger.error("Error during accelerated token refresh", error)
    }
  }

  private async connectChainServiceEvents(): Promise<void> {
    // Base asset balances come from the chain service rather than from token
    // balance lookups, so they're recorded as the chain service reports them.
    this.chainService.emitter.on("accountsWithBalances", ({ balances }) => {
      void this.recordBalances(balances)
    })

    // listen for assetTransfers, and if we find them, track those tokens
    // TODO update for NFTs
    this.chainService.emitter.on(
      "assetTransfers",
      async ({ addressNetwork, assetTransfers }) => {
        assetTransfers.forEach((transfer) => {
          const fungibleAsset = transfer.assetAmount.asset
          if (isSmartContractFungibleAsset(fungibleAsset)) {
            this.addTokenToTrackByContract(
              addressNetwork.network,
              fungibleAsset.contractAddress,
              {
                discoveryTxHash: { [addressNetwork.address]: transfer.txHash },
              },
            )
          }
        })
      },
    )

    this.chainService.emitter.on(
      "newAccountToTrack",
      async (addressOnNetwork) => {
        // Load balances, which also performs token discovery on
        // networks that support Boar, then update prices.
        await this.loadAccountBalancesFor(addressOnNetwork)

        this.scheduleUpdateAssetsPrices()
      },
    )

    // An idle account's balances may have changed while it wasn't refreshed.
    this.chainService.emitter.on("accountReactivated", (addressOnNetwork) => {
      this.loadAccountBalancesFor(addressOnNetwork, false).catch((error) =>
        logger.error("Error refreshing balances of reactivated account", error),
      )
    })

    this.chainService.emitter.on(
      "transaction",
      async ({ transaction, forAccounts }) => {
        if (
          "status" in transaction &&
          transaction.status === 1 &&
          transaction.blockHeight >
            (await this.chainService.getBlockHeight(transaction.network)) -
              FAST_TOKEN_REFRESH_BLOCK_RANGE
        ) {
          this.acceleratedBalanceRefresh()
        }
        if (
          "status" in transaction &&
          (transaction.status === 1 || transaction.status === 0)
        ) {
          forAccounts.forEach((accountAddress) => {
            this.chainService.getLatestBaseAccountBalance({
              address: accountAddress,
              network: transaction.network,
            })
          })
        }
      },
    )
  }

  /**
   * Retrieve token balances for a particular account on a particular network,
   * saving the resulting balances and adding any asset with a non-zero balance
   * to the list of assets to track.
   *
   * @param addressNetwork
   * @param contractAddresses
   */
  async retrieveTokenBalances(
    unsafeAddressNetwork: AddressOnNetwork,
    smartContractAssets?: SmartContractFungibleAsset[],
  ): Promise<SmartContractAmount[]> {
    const addressNetwork = normalizeAddressOnNetwork(unsafeAddressNetwork)

    const { balances, dataSource } =
      await this.chainService.assetData.getTokenBalances(
        addressNetwork,
        smartContractAssets?.map(({ contractAddress }) => contractAddress),
      )

    if (!this.chainService.isSupportedChain(addressNetwork.network.chainID)) {
      // The network was removed while the lookup was in flight. Tracking or
      // storing what it found would bring the network's data back.
      return []
    }

    const listedAssetByAddress = keyAssetsByAddress(smartContractAssets ?? [])

    const removedCustomAssets = await this.db.getRemovedCustomAssetsByNetworks([
      addressNetwork.network,
    ])

    // look up all assets and set balances
    const unfilteredAccountBalances = await Promise.allSettled(
      balances.map(async ({ smartContract: { contractAddress }, amount }) => {
        let knownAsset: SmartContractFungibleAsset | undefined =
          listedAssetByAddress[normalizeEVMAddress(contractAddress)] ??
          this.getKnownSmartContractAsset(
            addressNetwork.network,
            contractAddress,
          )

        if (amount > 0) {
          if (knownAsset) {
            await this.addAssetToTrack(knownAsset)
          } else {
            knownAsset ??= await this.addTokenToTrackByContract(
              addressNetwork.network,
              contractAddress,
            )
          }
        }

        if (knownAsset) {
          const accountBalance = {
            ...addressNetwork,
            assetAmount: {
              asset: knownAsset,
              amount,
            },
            retrievedAt: Date.now(),
            dataSource,
          } as const

          return accountBalance
        }

        return undefined
      }),
    )

    const accountBalances = unfilteredAccountBalances.reduce<AccountBalance[]>(
      (acc, current) => {
        if (
          current.status === "fulfilled" &&
          current.value &&
          !removedCustomAssets.some((asset) =>
            isSameAsset(asset, current.value?.assetAmount.asset),
          ) &&
          (current.value.assetAmount.amount > 0n ||
            (this.#holdsBalance?.(
              addressNetwork,
              current.value.assetAmount.asset,
            ) ??
              true))
        ) {
          return [...acc, current.value]
        }
        return acc
      },
      [],
    )

    // History is written in the background, so balances reach the rest of
    // the wallet without waiting on it.
    void this.recordBalances(accountBalances)
    this.emitter.emit("accountsWithBalances", {
      balances: accountBalances,
      addressOnNetwork: addressNetwork,
    })

    return balances
  }

  async updateAssetMetadata(
    asset: SmartContractFungibleAsset,
    metadata: AnyAssetMetadata,
  ): Promise<void> {
    const updatedAsset: SmartContractFungibleAsset = {
      ...asset,
      metadata: {
        ...asset.metadata,
        ...metadata,
      },
    }

    await this.db.addOrUpdateCustomAsset(updatedAsset)
    await this.cacheAssetsForNetwork(asset.homeNetwork)
    this.emitter.emit("refreshAsset", updatedAsset)
  }

  /**
   * Contract addresses of the tokens the user has explicitly hidden on the
   * given network.
   */
  async getHiddenAssetAddresses(network: EVMNetwork): Promise<HexString[]> {
    return (await this.db.getRemovedCustomAssetsByNetworks([network])).map(
      ({ contractAddress }) => contractAddress,
    )
  }

  async hideAsset(asset: SmartContractFungibleAsset): Promise<void> {
    const metadata = {
      ...asset.metadata,
      removed: true,
    }

    // The updated metadata should only be sent to the db
    // FIXME Should untrack asset when hiding.
    await this.db.addOrUpdateCustomAsset({ ...asset, metadata })
    await this.cacheAssetsForNetwork(asset.homeNetwork)
    this.emitter.emit("removeAssetData", asset)
  }

  async removeDiscoveryTxHash(address: string): Promise<void> {
    const customAssets = await this.db.getAllCustomAssets()

    customAssets
      .filter(
        (asset) => asset.metadata?.discoveryTxHash?.[address] !== undefined,
      )
      .forEach((assetWithDiscoveryHashReference) => {
        const { metadata } = assetWithDiscoveryHashReference
        if (Object.keys(metadata?.discoveryTxHash ?? {}).length !== 0) {
          delete metadata?.discoveryTxHash?.[address]
          this.updateAssetMetadata(
            assetWithDiscoveryHashReference,
            metadata ?? {},
          )
        }
      })
  }

  async importCustomToken(asset: SmartContractFungibleAsset): Promise<boolean> {
    const customAsset = {
      ...asset,
      metadata: {
        ...(asset.metadata ?? {}),
        // Manually imported tokens are verified
        verified: true,
      },
    }

    await this.addTokenToTrackByContract(
      asset.homeNetwork,
      asset.contractAddress,
      customAsset.metadata,
    )

    try {
      const addresses = await this.chainService.getTrackedAddressesOnNetwork(
        asset.homeNetwork,
      )
      await Promise.allSettled(
        addresses.map(async (addressNetwork) => {
          await this.retrieveTokenBalances(addressNetwork, [customAsset])
        }),
      )
      return true
    } catch (error) {
      logger.error(
        "Error retrieving new custom token balances for ",
        asset,
        ": ",
        error,
      )
      return false
    }
  }

  /**
   * Add an asset to track to a particular account and network, specified by the
   * contract address and optional decimals.
   *
   * If the asset has already been cached, use that. Otherwise, infer asset
   * details from the contract and outside services.
   *
   * @param addressOnNetwork the account and network on which this asset should
   *        be tracked
   * @param contractAddress the address of the token contract on this network
   * @param decimals optionally include the number of decimals tracked by a
   *        fungible asset. Useful in case this asset isn't found in existing
   *        metadata.
   */
  async addTokenToTrackByContract(
    network: EVMNetwork,
    contractAddress: string,
    metadata: {
      discoveryTxHash?: {
        [address: HexString]: HexString
      }
      verified?: boolean
      logoURL?: string
    } = {},
  ): Promise<SmartContractFungibleAsset | undefined> {
    const normalizedAddress = normalizeEVMAddress(contractAddress)

    const knownAsset = this.getKnownSmartContractAsset(
      network,
      normalizedAddress,
    )

    if (
      knownAsset &&
      // Refresh a known unverified asset if it has been manually imported.
      // This check allows the user to add an asset from the unverified list.
      !allowVerifyAssetByManualImport(knownAsset, metadata?.verified)
    ) {
      await this.addAssetToTrack(knownAsset)
      return knownAsset
    }

    let customAsset = await this.db.getCustomAssetByAddressAndNetwork(
      network,
      normalizedAddress,
    )

    if (!customAsset) {
      // pull metadata from Boar
      customAsset =
        (await this.chainService.assetData.getTokenMetadata({
          contractAddress: normalizedAddress,
          homeNetwork: network,
        })) || undefined
    }

    if (customAsset) {
      const isRemoved = customAsset?.metadata?.removed ?? false
      const isVerified = metadata.verified ?? false
      // If the asset has been removed, it should be added again when the user did it manually by import.
      if (!isRemoved || (isRemoved && isVerified)) {
        if (Object.keys(metadata).length !== 0) {
          customAsset.metadata ??= {}

          if (metadata.verified !== undefined) {
            customAsset.metadata.verified = metadata.verified
          }

          if (metadata.discoveryTxHash) {
            customAsset.metadata.discoveryTxHash ??= {}
            Object.assign(
              customAsset.metadata.discoveryTxHash,
              metadata.discoveryTxHash,
            )
          }

          if (metadata.logoURL) {
            customAsset.metadata.logoURL = metadata.logoURL
          }

          if (isRemoved) {
            customAsset.metadata.removed = false
          }
        }
        await this.addOrUpdateCustomAsset(customAsset)
        this.emitter.emit("refreshAsset", customAsset)
        // TODO if we still don't have anything, use a contract read + a
        // CoinGecko lookup
        await this.addAssetToTrack(customAsset)
      }
    }

    return customAsset
  }

  /**
   * The time of the latest recorded live price for each asset, used to space
   * live prices out by {@link LIVE_PRICE_SPACING}.
   */
  #lastLivePriceAt = new Map<FullAssetID, number>()

  /**
   * Records the given price points in each asset's price history, keeping at
   * most one price per asset every {@link LIVE_PRICE_SPACING}. Points that
   * don't price an asset in fiat are left out; see
   * {@link livePriceMeasurement}.
   */
  private async recordPrices(pricePoints: PricePoint[]): Promise<void> {
    const measurements = pricePoints.flatMap((pricePoint) => {
      const measurement = livePriceMeasurement(pricePoint)
      return measurement === undefined ? [] : [measurement]
    })
    // Prices arrive every minute for every tracked asset, but history only
    // keeps one every few minutes per asset, which is all that compaction
    // would keep anyway.
    const kept = measurements.filter(({ assetID, time }) => {
      const last = this.#lastLivePriceAt.get(assetID)
      if (last !== undefined && time - last < LIVE_PRICE_SPACING) return false
      this.#lastLivePriceAt.set(assetID, time)
      return true
    })
    try {
      if (kept.length > 0) await this.db.savePriceMeasurements(kept)
    } catch (error) {
      logger.error("Error saving price history", error)
    }
  }

  /** Records the given account balances in each balance series' history. */
  private async recordBalances(balances: AccountBalance[]): Promise<void> {
    if (balances.length === 0) return
    try {
      await this.db.addBalances(balances)
    } catch (error) {
      logger.error("Error saving balance history", error)
    }
  }

  /**
   * Loads prices for base network assets
   */
  private async getBaseAssetsPrices() {
    try {
      // TODO include user-preferred currencies
      // get the prices of ETH and BTC vs major currencies
      const baseAssets = await this.chainService.getNetworkBaseAssets()
      let basicPrices = await getPrices(baseAssets, FIAT_CURRENCIES)

      // Fall back to on-chain price feeds.
      if (basicPrices.length === 0) {
        const networks = this.chainService.getSupportedNetworks()
        const results = await Promise.allSettled(
          networks.map((network) =>
            getUSDPriceForBaseAsset(network, (feedNetwork) =>
              this.chainService.providerForNetwork(feedNetwork),
            ),
          ),
        )

        basicPrices = results.flatMap((result) =>
          result.status === "fulfilled" && result.value !== undefined
            ? [result.value]
            : [],
        )

        const failures = results.flatMap((result, i) =>
          result.status === "rejected"
            ? [`${networks[i].chainID}: ${String(result.reason)}`]
            : [],
        )
        if (failures.length > 0) {
          logger.warn("Couldn't read base asset price feeds", failures)
        }
      }

      // Kick off history writes and event emission without waiting for the
      // writes to settle.
      void this.recordPrices(basicPrices)
      this.emitter.emit("prices", basicPrices)
    } catch (error) {
      logger.error("Error getting base asset prices", error)
    }
  }

  /**
   * Loads prices for all tracked assets except untrusted/custom network assets
   */
  private async getTrackedAssetsPrices() {
    logger.debug("Fetching tracked asset prices...")
    // get the prices of all assets to track and save them
    const assetsToTrack = await this.db.getAssetsToTrack()
    const trackedNetworks = await this.chainService.getTrackedNetworks()

    // Filter all assets based on supported networks
    const activeAssetsToTrack = assetsToTrack.filter(
      (asset) =>
        isTrustedAsset(asset) &&
        trackedNetworks.some((network) =>
          sameNetwork(network, asset.homeNetwork),
        ),
    )

    try {
      // TODO only uses USD
      // FIXME None of the below handles assets that exist on multiple
      // FIXME networks; instead, the first listed network produces the
      // FIXME final price in those cases.

      const allActiveAssetsByAddress = keyAssetsByAddress(activeAssetsToTrack)

      const activeAssetsByNetwork = trackedNetworks
        .map((network) => ({
          activeAssetsByAddress: keyAssetsByAddress(
            activeAssetsToTrack.filter(({ homeNetwork }) =>
              sameNetwork(homeNetwork, network),
            ),
          ),
          network,
        }))
        .filter(
          ({ activeAssetsByAddress }) =>
            Object.keys(activeAssetsByAddress).length > 0,
        )

      const priceResults = await Promise.allSettled(
        activeAssetsByNetwork.map(
          async ({ activeAssetsByAddress, network }) => {
            const coingeckoTokenPrices = await getTokenPrices(
              Object.keys(activeAssetsByAddress),
              USD,
              network,
            )
            if (Object.keys(coingeckoTokenPrices).length) {
              return coingeckoTokenPrices
            }

            const provider =
              this.chainService.providerForNetworkOrThrow(network)

            return getUSDPriceForTokens(
              Object.values(activeAssetsByAddress),
              network,
              provider,
            )
          },
        ),
      )

      const failures = priceResults.flatMap((result, i) =>
        result.status === "rejected"
          ? [
              `${activeAssetsByNetwork[i].network.chainID}: ${String(
                result.reason,
              )}`,
            ]
          : [],
      )
      if (failures.length > 0) {
        logger.warn("Couldn't read token prices", failures)
      }

      const activeAssetPricesByNetwork = priceResults.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      )

      const activeAssetPrices = activeAssetPricesByNetwork.flatMap(
        (activeAssetPrice) => Object.entries(activeAssetPrice),
      )

      const pricePoints = activeAssetPrices
        .map(([contractAddress, unitPricePoint]) => {
          const asset = allActiveAssetsByAddress[contractAddress.toLowerCase()]
          if (asset) {
            return getPricePoint(asset, unitPricePoint)
          }
          logger.warn(
            "Discarding price from unknown asset",
            contractAddress,
            unitPricePoint,
          )
          return null
        })
        .filter((pricePoint): pricePoint is PricePoint => pricePoint !== null)

      void this.recordPrices(pricePoints)
      this.emitter.emit("prices", pricePoints)
    } catch (err) {
      logger.error(
        "Error getting token prices from coingecko or chain",
        activeAssetsToTrack,
        err,
      )
    }
  }

  private async scheduleUpdateAssetsPrices(): Promise<void> {
    // If there's a pending update do nothing
    if (this.#pricesUpdateTimer) {
      return
    }

    this.#pricesUpdateTimer = setTimeout(() => {
      this.#pricesUpdateTimer = null
      // Avoid awaiting here so price fetching can happen in the background
      // and the extension can go on doing whatever it needs to do while waiting
      // for prices to come back.
      this.getBaseAssetsPrices()
      this.getTrackedAssetsPrices()
    }, 5 * SECOND)
  }

  private async fetchAndCacheTokenLists(): Promise<void> {
    const tokenListPrefs =
      await this.preferenceService.getTokenListPreferences()

    // load each token list in preferences
    const tokenListFetchResults = await Promise.allSettled(
      tokenListPrefs.urls.map(async (url) => {
        const cachedList = await this.db.getLatestTokenList(url)
        if (!cachedList) {
          try {
            const newListRef = await fetchAndValidateTokenList(url)

            await this.db.saveTokenList(url, newListRef.tokenList)
          } catch (err) {
            logger.error(
              `Error fetching, validating, and saving token list ${url}`,
              err,
            )
          }
        }
      }),
    )
    logger.errorLogRejectedPromises(
      "Error fetching, validating, and saving token lists",
      tokenListFetchResults,
      tokenListPrefs.urls,
    )

    // Cache assets across all supported networks even if a network
    // may be inactive.
    const assetCacheResults = await Promise.allSettled(
      this.chainService.getSupportedNetworks().map(async (network) => {
        await this.cacheAssetsForNetwork(network)

        this.emitter.emit("assetsLoaded", {
          assets: this.getCachedAssets(network),
          loadingScope: "network",
        })
      }),
    )
    logger.errorLogRejectedPromises(
      "Error caching network asset results",
      assetCacheResults,
      this.chainService.getSupportedNetworks(),
    )

    // TODO if tokenListPrefs.autoUpdate is true, pull the latest and update if
    // the version has gone up
  }

  /**
   * Schedules a balance refresh
   */
  private async refreshAccountBalances(activeAccounts: boolean): Promise<void> {
    if (activeAccounts) {
      if (this.#activeAccountBalanceAlarm) {
        return
      }

      await this.sweepActiveAccounts()
    } else {
      if (this.#activeAccountBalanceAlarm) {
        clearTimeout(this.#activeAccountBalanceAlarm)
        this.#activeAccountBalanceAlarm = null
      }

      if (this.#allAccountBalanceAlarm) {
        // If there's already one pending
        return
      }

      this.#allAccountBalanceAlarm = setTimeout(() => {
        this.#allAccountBalanceAlarm = null
        this.loadAccountBalances(false)
      }, 1 * SECOND)
    }
  }

  /**
   * Loads balances for active accounts unless a sweep is already running.
   */
  private async sweepActiveAccounts(): Promise<void> {
    if (this.#activeSweepRunning) {
      return
    }

    this.#activeSweepRunning = true
    try {
      await this.loadAccountBalances(true)
    } catch (err) {
      // TODO: Track last successful balance lookups
      logger.error("Active account balance refresh failed", err)
    } finally {
      this.#activeSweepRunning = false
    }
  }

  /**
   * Schedules a quick balance refresh for active accounts.
   *
   * Used when an off-cycle token refresh was scheduled, typically when a
   * watched account had a transaction confirmed.
   *
   * TODO: This should be triggered after transaction confirmation so we don't
   * rely on an arbirtrary timer
   */
  private async acceleratedBalanceRefresh(): Promise<void> {
    // If there's a recent lookup queued, postpone it
    if (this.#activeAccountBalanceAlarm) {
      clearTimeout(this.#activeAccountBalanceAlarm)
    }

    this.#activeAccountBalanceAlarm = setTimeout(() => {
      this.#activeAccountBalanceAlarm = null
      this.sweepActiveAccounts()
    }, 16 * SECOND)
  }

  /**
   * Loads an account's balances on one chain, joining a load for the same
   * account and chain that is already in flight.
   *
   * By default this checks every asset in the network's token lists, which
   * finds tokens that Transfer-log discovery missed. With `fullScan` off, only
   * tracked assets are checked.
   */
  private loadAccountBalancesFor(
    addressOnNetwork: AddressOnNetwork,
    fullScan = true,
  ): Promise<[AccountBalance, SmartContractAmount[]]> {
    const key = `${addressOnNetwork.network.chainID}:${normalizeEVMAddress(
      addressOnNetwork.address,
    )}`
    const fullKey = `${key}:full`
    const loadKey = fullScan ? fullKey : key

    // A full scan covers everything a tracked-only load would.
    const inFlight =
      this.#balanceLoadsInFlight.get(fullKey) ??
      this.#balanceLoadsInFlight.get(loadKey)
    if (inFlight !== undefined) {
      return inFlight
    }

    const load = this.fetchAccountBalancesFor(
      addressOnNetwork,
      fullScan,
    ).finally(() => this.#balanceLoadsInFlight.delete(loadKey))
    this.#balanceLoadsInFlight.set(loadKey, load)

    return load
  }

  private async fetchAccountBalancesFor(
    addressOnNetwork: AddressOnNetwork,
    fullScan: boolean,
  ): Promise<[AccountBalance, SmartContractAmount[]]> {
    const { network } = addressOnNetwork

    const loadBaseAccountBalance =
      this.chainService.getLatestBaseAccountBalance(addressOnNetwork)

    /**
     * When the provider supports Boar we can use alchemy_getTokenBalances
     * to query all erc20 token balances without specifying which assets we
     * need to check. If it fails, we check balances for the assets below
     * through multicall.
     */
    const assetsToCheck = fullScan
      ? // This doesn't pass assetsToTrack stored in the db as
        // it assumes they've already been cached
        this.getCachedAssets(network).filter(isSmartContractFungibleAsset)
      : (await this.db.getAssetsToTrack()).filter((asset) =>
          sameNetwork(asset.homeNetwork, network),
        )

    const loadTokenBalances = this.retrieveTokenBalances(
      addressOnNetwork,
      assetsToCheck,
    )

    return Promise.all([loadBaseAccountBalance, loadTokenBalances])
  }

  /**
   * Loads balances for tracked accounts. Sweeping only active accounts checks
   * tracked assets alone; sweeping all accounts scans the token lists too.
   */
  private async loadAccountBalances(onlyActiveAccounts = false): Promise<void> {
    // TODO doesn't support multi-network assets
    // like USDC or CREATE2-based contracts on L1/L2

    const accounts =
      await this.chainService.getAccountsToTrack(onlyActiveAccounts)

    const prevTrackedAssets = await this.getAssetsToTrack()

    const balanceLoadResults = await Promise.allSettled(
      accounts.map((addressOnNetwork) =>
        this.loadAccountBalancesFor(addressOnNetwork, !onlyActiveAccounts),
      ),
    )

    const newTrackedAssets = await this.getAssetsToTrack()

    if (prevTrackedAssets.length !== newTrackedAssets.length) {
      this.scheduleUpdateAssetsPrices()
    }

    logger.errorLogRejectedPromises(
      "Account balances failed to load for",
      balanceLoadResults,
      accounts,
    )
  }
}
