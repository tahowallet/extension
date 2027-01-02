import logger from "../../lib/logger"
import type { HexString } from "../../types"
import { AnyEVMTransaction, EVMNetwork, sameNetwork } from "../../networks"
import { mentionsAddress, transactionParticipants } from "../../lib/erc20"
import type { Transaction } from "../chain/db"
import {
  ACTIVITY_PAGE_SIZE,
  type ActivityCursor,
  type StoredActivity,
  buildStoredActivities,
  isShownActivity,
} from "../../redux-slices/utils/activities-utils"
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
  MINUTE,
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
} from "../../redux-slices/utils/asset-utils"

// How often prices refresh while no Taho window is open. Each refresh reads
// on-chain price feeds through our RPC endpoints, so it runs rarely in the
// background, and an open window refreshes prices as it needs them.
const BACKGROUND_PRICE_REFRESH_MINUTES = 30

// How often prices refresh while a Taho window is open.
export const OPEN_WINDOW_PRICE_REFRESH_MS = MINUTE

// Prices younger than this are not refreshed when a window opens. It is a
// little under the open-window interval so a timer that fires early still
// refreshes.
const PRICE_MAX_AGE_MS = OPEN_WINDOW_PRICE_REFRESH_MS - 10 * SECOND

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

/** Stored transactions built into activities in one go. */
const ACTIVITY_BACKFILL_BATCH = 200

/** How long one run of the activity backfill keeps going. */
const ACTIVITY_BACKFILL_BUDGET_MS = 5_000

/** Activities checked for a missing transaction index in one run. */
const TRANSACTION_INDEX_CHECKS = 200

/** Receipts looked up for a transaction index in one run. */
const TRANSACTION_INDEX_LOOKUPS = 20

/**
 * The newest page of each account's activity, and the transactions that
 * aren't mined: pending and dropped.
 */
export type FirstActivityPages = {
  pages: { account: AddressOnNetwork; activities: StoredActivity[] }[]
  unmined: Transaction[]
}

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
  /** Without pages while activities are still being built. */
  initializeActivities: { accounts: AddressOnNetwork[] } & (
    | FirstActivityPages
    | { pages?: undefined }
  )
  /** Activities have been built from the transactions stored before them. */
  activitiesBuilt: { accounts: AddressOnNetwork[] } & FirstActivityPages
  /** A newly tracked account's first page of activity. */
  initializeActivitiesForAccount: FirstActivityPages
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
 */
export default class IndexingService extends BaseService<Events> {
  /** A pending accelerated active sweep. */
  #activeAccountBalanceAlarm: NodeJS.Timer | null = null

  #activeSweepRunning = false

  #allAccountBalanceAlarm: NodeJS.Timer | null = null

  #pricesUpdateTimer: NodeJS.Timer | null = null

  /** When the last price refresh started, in milliseconds since the epoch. */
  #pricesRefreshedAt = 0

  /** Open Taho windows that want fresh prices. */
  #priceWatchers = 0

  #priceWatchTimer: ReturnType<typeof setInterval> | null = null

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

  /** Each network's cached tokens, by lowercased contract address. */
  private cachedTokensByAddress: Record<
    EVMNetwork["chainID"],
    Map<string, SmartContractFungibleAsset>
  > = {}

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
      activityBackfill: {
        schedule: {
          periodInMinutes: 1,
        },
        handler: () => {
          void this.continueActivityBackfill()
        },
        runAtStart: false,
      },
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
          periodInMinutes: BACKGROUND_PRICE_REFRESH_MINUTES,
        },
        handler: () => this.scheduleUpdateAssetsPrices(),
      },
    })

    // Subscribed here, since the chain service can start before this one.
    this.chainService.emitter.on("serviceStarted", async () => {
      await this.assetsReady()
      const accounts = await this.chainService.getAccountsToTrack()
      const { done } = await this.db.getActivityBackfill()
      this.emitter.emit(
        "initializeActivities",
        done
          ? { accounts, ...(await this.readFirstActivityPages(accounts)) }
          : { accounts },
      )
    })
    this.chainService.emitter.on("newAccountToTrack", async (account) => {
      await this.assetsReady()
      await this.buildSavedActivities(account)
      this.emitter.emit(
        "initializeActivitiesForAccount",
        await this.readFirstActivityPages([account]),
      )
    })
    this.chainService.emitter.on("transaction", async ({ transaction }) => {
      if (transaction.blockHeight === null) {
        return
      }
      await this.assetsReady()
      await this.saveActivities(transaction, [
        ...this.trustedTransactionParticipants(transaction),
      ])
    })
  }

  override async internalStartService(): Promise<void> {
    await super.internalStartService()

    this.connectChainServiceEvents()
    void this.continueActivityBackfill()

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
   * Returns the chain IDs that the indexing database holds tokens for. See
   * {@link IndexingDatabase.getChainIDsWithData}.
   */
  async getChainIDsWithData(): Promise<Set<string>> {
    return this.db.getChainIDsWithData()
  }

  /**
   * Removes what is kept for a chain that has left the network list: its
   * tracked tokens and custom token metadata, and its cached assets. Returns
   * the number of rows deleted.
   *
   * @param chainID The chain whose data to remove.
   */
  async removeChainData(chainID: string): Promise<number> {
    delete this.cachedAssets[chainID]
    return this.db.removeChainData(chainID)
  }

  /**
   * Retrieves the latest balance of the specified asset for the specified
   * account on the specified network.
   *
   * @param account The account that owns the given asset.
   * @param network The network on which the balance is being checked.
   * @param asset The asset whose balance is being checked.
   */
  async getLatestAccountBalance(
    account: string,
    network: EVMNetwork,
    asset: FungibleAsset,
  ): Promise<AccountBalance | null> {
    return this.db.getLatestAccountBalance(account, network, asset)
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

    const assets = mergeAssets<FungibleAsset>(
      [network.baseAsset],
      trackedAssets,
      customAssets,
      networkAssetsFromLists(network, tokenLists),
    )
    const tokensByAddress = new Map<string, SmartContractFungibleAsset>()
    assets.forEach((asset) => {
      if (
        isSmartContractFungibleAsset(asset) &&
        sameNetwork(asset.homeNetwork, network)
      ) {
        const key = asset.contractAddress.toLowerCase()
        // The first match wins, as a search of the cached assets would find.
        if (!tokensByAddress.has(key)) {
          tokensByAddress.set(key, asset)
        }
      }
    })
    this.cachedAssets[network.chainID] = assets
    this.cachedTokensByAddress[network.chainID] = tokensByAddress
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
    return this.cachedTokensByAddress[network.chainID]?.get(
      contractAddress.toLowerCase(),
    )
  }

  /**
   * Whether an asset is on a token list or verified by the user, going by
   * what the wallet knows about it.
   */
  trustsAsset(network: EVMNetwork, asset: SmartContractFungibleAsset): boolean {
    return isTrustedAsset(
      this.getKnownSmartContractAsset(network, asset.contractAddress) ?? asset,
    )
  }

  /** Resolves once token lists are loaded and assets are cached. */
  assetsReady(): Promise<void> {
    return this.#assetsReady.promise
  }

  /**
   * Whether the token at the address is one the wallet knows and trusts.
   * Before {@link assetsReady}, a trusted token can look untrusted.
   */
  trustsToken(network: EVMNetwork, contractAddress: HexString): boolean {
    const known = this.getKnownSmartContractAsset(network, contractAddress)
    return known !== undefined && isTrustedAsset(known)
  }

  /**
   * A transaction's sender and recipient, plus both sides of its trusted
   * tokens' transfers. Anyone can deploy a token that logs transfers to or
   * from any address, so other tokens' transfers are ignored.
   */
  private trustedTransactionParticipants(
    transaction: AnyEVMTransaction,
  ): Set<HexString> {
    return transactionParticipants(transaction, ({ contractAddress }) =>
      this.trustsToken(transaction.network, contractAddress),
    )
  }

  /**
   * Stores a mined transaction's activity for whichever of the addresses are
   * tracked on its network. Failures are logged.
   */
  async saveActivities(
    transaction: AnyEVMTransaction,
    addresses: string[],
  ): Promise<void> {
    try {
      await this.assetsReady()
      const wanted = new Set(addresses.map(normalizeEVMAddress))
      const accounts = (await this.chainService.getAccountsToTrack())
        .filter(
          ({ address, network }) =>
            network.chainID === transaction.network.chainID &&
            wanted.has(normalizeEVMAddress(address)),
        )
        .map(({ address }) => normalizeEVMAddress(address))
      await this.db.putActivities(
        buildStoredActivities(transaction, accounts, ({ contractAddress }) =>
          this.trustsToken(transaction.network, contractAddress),
        ),
      )
    } catch (error) {
      logger.error(`Couldn't store activity for ${transaction.hash}`, error)
    }
  }

  /**
   * Up to `limit` of an account's activities below `before`, newest first,
   * leaving out those it's in only through tokens that aren't trusted now.
   */
  async getActivityPage(
    address: HexString,
    network: EVMNetwork,
    before: ActivityCursor | undefined,
    limit: number,
  ): Promise<StoredActivity[]> {
    const shown: StoredActivity[] = []
    let cursor = before
    while (shown.length < limit) {
      // oxlint-disable-next-line no-await-in-loop
      const stored = await this.db.getActivityPage(
        normalizeEVMAddress(address),
        network.chainID,
        cursor,
        limit,
      )
      shown.push(
        ...stored.filter((activity) =>
          isShownActivity(activity, (contractAddress) =>
            this.trustsToken(network, contractAddress),
          ),
        ),
      )
      const last = stored.at(-1)
      if (last === undefined || stored.length < limit) {
        break
      }
      cursor = { position: last.position, hash: last.hash }
    }
    return shown.slice(0, limit)
  }

  async getStoredActivity(
    address: HexString,
    chainID: string,
    hash: HexString,
  ): Promise<StoredActivity | undefined> {
    return this.db.getStoredActivity(
      normalizeEVMAddress(address),
      chainID,
      hash,
    )
  }

  /** The first page of each account's activity, and unmined transactions. */
  private async readFirstActivityPages(
    accounts: AddressOnNetwork[],
  ): Promise<FirstActivityPages> {
    const pages = await Promise.all(
      accounts.map(async (account) => ({
        account,
        activities: await this.getActivityPage(
          account.address,
          account.network,
          undefined,
          ACTIVITY_PAGE_SIZE,
        ),
      })),
    )
    const networks = [
      ...new Map(
        accounts.map(({ network }) => [network.chainID, network]),
      ).values(),
    ]
    return {
      pages,
      unmined: await this.chainService.getUnminedTransactions(networks),
    }
  }

  /** Builds a newly tracked account's activity from saved transactions. */
  private async buildSavedActivities(account: AddressOnNetwork): Promise<void> {
    const address = normalizeEVMAddress(account.address)
    const transactions =
      await this.chainService.getSavedTransactionsMentioning(account)
    await this.db.putActivities(
      transactions
        .filter((transaction) =>
          this.trustedTransactionParticipants(transaction).has(address),
        )
        .flatMap((transaction) =>
          buildStoredActivities(transaction, [address], ({ contractAddress }) =>
            this.trustsToken(transaction.network, contractAddress),
          ),
        ),
    )
  }

  #activityBackfill: Promise<void> | undefined

  /**
   * Builds activities from transactions stored before activities were, then
   * looks up missing transaction indices. Concurrent calls share a run.
   */
  continueActivityBackfill(): Promise<void> {
    this.#activityBackfill ??= this.runActivityBackfill().finally(() => {
      this.#activityBackfill = undefined
    })
    return this.#activityBackfill
  }

  private async runActivityBackfill(): Promise<void> {
    try {
      await this.assetsReady()
      let backfill = await this.db.getActivityBackfill()
      if (backfill.done) {
        await this.lookUpTransactionIndexes()
        return
      }

      const accounts = await this.chainService.getAccountsToTrack()
      const deadline = Date.now() + ACTIVITY_BACKFILL_BUDGET_MS
      while (!backfill.done && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop
        const transactions = await this.chainService.getTransactionsAfter(
          backfill.after,
          ACTIVITY_BACKFILL_BATCH,
        )
        // oxlint-disable-next-line no-await-in-loop
        await this.db.putActivities(
          transactions.flatMap((transaction) => {
            const mentioned = accounts.filter(
              ({ address, network }) =>
                network.chainID === transaction.network.chainID &&
                mentionsAddress(transaction, address),
            )
            if (mentioned.length === 0) {
              return []
            }
            const participants =
              this.trustedTransactionParticipants(transaction)
            return buildStoredActivities(
              transaction,
              mentioned
                .filter(({ address }) =>
                  participants.has(normalizeEVMAddress(address)),
                )
                .map(({ address }) => address),
              ({ contractAddress }) =>
                this.trustsToken(transaction.network, contractAddress),
            )
          }),
        )
        const last = transactions.at(-1)
        backfill = {
          id: "transactions",
          after:
            last === undefined
              ? backfill.after
              : [last.hash, last.network.name],
          done: transactions.length < ACTIVITY_BACKFILL_BATCH,
        }
        // oxlint-disable-next-line no-await-in-loop
        await this.db.putActivityBackfill(backfill)
      }
      if (backfill.done) {
        const built = await this.chainService.getAccountsToTrack()
        this.emitter.emit("activitiesBuilt", {
          accounts: built,
          ...(await this.readFirstActivityPages(built)),
        })
      }
    } catch (error) {
      logger.error("Couldn't build activities from stored transactions", error)
    }
  }

  /**
   * Looks up transaction indices only where they break a tie between an
   * account's activities in the same block.
   */
  private async lookUpTransactionIndexes(): Promise<void> {
    const activities = await this.db.getActivitiesNeedingTransactionIndex(
      TRANSACTION_INDEX_CHECKS,
    )
    const networks = this.chainService.getSupportedNetworks()
    let lookups = 0
    // One at a time, to keep to a trickle of receipt lookups.
    for (const activity of activities) {
      const network = networks.find(
        ({ chainID }) => chainID === activity.chainID,
      )
      if (network === undefined) {
        continue
      }
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.db.sharesBlock(activity))) {
        // oxlint-disable-next-line no-await-in-loop
        await this.db.setTransactionIndex(
          activity.chainID,
          activity.hash,
          undefined,
        )
        continue
      }
      if (
        lookups >= TRANSACTION_INDEX_LOOKUPS ||
        !this.chainService.canLookUpReceipts(network)
      ) {
        continue
      }
      lookups += 1
      try {
        // oxlint-disable-next-line no-await-in-loop
        const transactionIndex = await this.chainService.lookUpTransactionIndex(
          network,
          activity.hash,
        )
        // oxlint-disable-next-line no-await-in-loop
        await this.db.setTransactionIndex(
          activity.chainID,
          activity.hash,
          transactionIndex,
        )
      } catch (error) {
        logger.warn(
          `Couldn't look up the receipt of ${activity.hash} on chain ${network.chainID}`,
          error,
        )
      }
    }
  }

  /** Deletes an account's stored activity. */
  async removeActivitiesFor(address: HexString): Promise<void> {
    await this.db.deleteActivitiesFor(normalizeEVMAddress(address))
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

        // The chain service already looks up what the account sent. Anyone
        // can send any token, so incoming transfers are looked up only for
        // trusted tokens, and for others once they're verified.
        await this.assetsReady()
        await this.chainService.enqueueTransactionLookups(
          addressNetwork,
          assetTransfers
            .filter(
              ({ from, assetAmount: { asset } }) =>
                isSmartContractFungibleAsset(asset) &&
                !sameEVMAddress(from, addressNetwork.address) &&
                this.trustsToken(addressNetwork.network, asset.contractAddress),
            )
            .map(({ txHash }) => txHash),
        )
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

    await this.db.addBalances(accountBalances)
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

      // kick off db writes and event emission, don't wait for the promises to
      // settle
      const measuredAt = Date.now()
      basicPrices.forEach((pricePoint) => {
        this.db
          .savePriceMeasurement(pricePoint, measuredAt, "coingecko")
          .catch((err) =>
            logger.error(
              "Error saving price point",
              err,
              pricePoint,
              measuredAt,
            ),
          )
      })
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

      const measuredAt = Date.now()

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
            const pricePoint = getPricePoint(asset, unitPricePoint)
            this.db
              .savePriceMeasurement(pricePoint, measuredAt, "coingecko")
              .catch(() =>
                logger.error(
                  "Error saving price point",
                  pricePoint,
                  measuredAt,
                ),
              )
            return pricePoint
          }
          logger.warn(
            "Discarding price from unknown asset",
            contractAddress,
            unitPricePoint,
          )
          return null
        })
        .filter((pricePoint): pricePoint is PricePoint => pricePoint !== null)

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
      this.updateAssetsPricesNow()
    }, 5 * SECOND)
  }

  /**
   * Refreshes base asset and token prices now, in place of any refresh that
   * is waiting to start.
   */
  private updateAssetsPricesNow(): void {
    if (this.#pricesUpdateTimer) {
      clearTimeout(this.#pricesUpdateTimer)
      this.#pricesUpdateTimer = null
    }
    this.#pricesRefreshedAt = Date.now()
    // Avoid awaiting here so price fetching can happen in the background
    // and the extension can go on doing whatever it needs to do while waiting
    // for prices to come back.
    this.getBaseAssetsPrices()
    this.getTrackedAssetsPrices()
  }

  private refreshPricesIfStale(): void {
    if (Date.now() - this.#pricesRefreshedAt >= PRICE_MAX_AGE_MS) {
      this.updateAssetsPricesNow()
    }
  }

  /**
   * Keeps prices fresh while a Taho window is open: refreshes them now if
   * they are older than a minute, then once a minute until every window that
   * called this has called the returned function.
   */
  watchPrices(): () => void {
    this.#priceWatchers += 1
    if (this.#priceWatchers === 1) {
      this.refreshPricesIfStale()
      this.#priceWatchTimer = setInterval(
        () => this.refreshPricesIfStale(),
        OPEN_WINDOW_PRICE_REFRESH_MS,
      )
    }

    let stopped = false
    return () => {
      if (stopped) {
        return
      }
      stopped = true
      this.#priceWatchers -= 1
      if (this.#priceWatchers === 0 && this.#priceWatchTimer !== null) {
        clearInterval(this.#priceWatchTimer)
        this.#priceWatchTimer = null
      }
    }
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
    // Untrusted assets are only checked in full scans, the hourly pace
    // inactive accounts get, since anyone can send them to an account.
    const assetsToCheck = fullScan
      ? // This doesn't pass assetsToTrack stored in the db as
        // it assumes they've already been cached
        this.getCachedAssets(network).filter(isSmartContractFungibleAsset)
      : (await this.db.getAssetsToTrack()).filter(
          (asset) =>
            sameNetwork(asset.homeNetwork, network) &&
            this.trustsAsset(network, asset),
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
