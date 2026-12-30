import { utils } from "ethers"
import {
  mock,
  type Mock,
  describe,
  beforeEach,
  afterEach,
  it,
  expect,
  jest,
} from "bun:test"
import sinon from "sinon"
import { IDBFactory } from "fake-indexeddb"

const fetchJsonStub = sinon.stub()
mock.module("@ethersproject/web", () => {
  const actual = require("@ethersproject/web")
  return { ...actual, fetchJson: fetchJsonStub }
})

import IndexingService, { OPEN_WINDOW_PRICE_REFRESH_MS } from ".."
import type { AccountBalance } from "../../../accounts"
import type { AssetTransfer } from "../../../assets"
import type { AnyEVMTransaction } from "../../../networks"
import type { StoredActivity } from "../../../redux-slices/utils/activities-utils"
import { ERC20_TRANSFER_TOPIC } from "../../../lib/erc20-transfer-logs"
import { ETHEREUM, OPTIMISM, USD } from "../../../constants"
import logger from "../../../lib/logger"
import * as priceOracle from "../../../lib/priceOracle"
import {
  createAddressOnNetwork,
  createAnyEVMTransaction,
  createChainService,
  createIndexingService,
  createPreferenceService,
  createSmartContractAsset,
} from "../../../tests/factories"
import ChainService from "../../chain"
import { ChainDatabase } from "../../chain/db"
import PreferenceService from "../../preferences"
import { getOrCreateDb as getIndexingDB } from "../db"

type MethodSpy<T extends (...args: unknown[]) => unknown> = Mock<T>

// oxlint-disable-next-line typescript/no-explicit-any
const getPrivateMethodSpy = <T extends (...args: any[]) => unknown>(
  // oxlint-disable-next-line typescript/no-explicit-any
  object: any,
  property: string,
) => jest.spyOn(object, property) as MethodSpy<T>

// Default to an empty response
beforeEach(() => fetchJsonStub.callsFake(async () => ({})))

afterEach(() => fetchJsonStub.resetBehavior())

const tokenList = {
  name: "Test",
  timestamp: "2022-05-12T18:15:59+00:00",
  version: {
    major: 1,
    minor: 169,
    patch: 0,
  },
  tokens: [
    {
      chainId: 1,
      address: "0x0000000000000000000000000000000000000000",
      name: "Some Token",
      decimals: 18,
      symbol: "TEST",
      logoURI: "/logo.svg",
      tags: ["earn"],
    },
  ],
}

describe("IndexingService", () => {
  const sandbox = sinon.createSandbox()
  let indexingService: IndexingService
  let chainService: ChainService
  let preferenceService: PreferenceService

  beforeEach(async () => {
    fetchJsonStub
      .withArgs(
        "https://api.coingecko.com/api/v3/simple/price?ids=ethereum,matic-network,rootstock,avalanche-2,binancecoin&include_last_updated_at=true&vs_currencies=usd",
      )
      .resolves({
        "matic-network": { usd: 1.088, last_updated_at: 1675123143 },
        ethereum: { usd: 1569.14, last_updated_at: 1675123142 },
        "avalanche-2": { usd: 19.76, last_updated_at: 1675123166 },
        binancecoin: { usd: 307.31, last_updated_at: 1675123138 },
        rootstock: { usd: 22837, last_updated_at: 1675123110 },
      })

    preferenceService = await createPreferenceService()

    sandbox.stub(preferenceService, "getTokenListPreferences").resolves({
      autoUpdate: false,
      urls: ["https://gateway.ipfs.io/ipns/tokens.uniswap.org"],
    })

    sandbox
      .stub(ChainDatabase.defaultSettings, "DEFAULT_NETWORKS")
      .value([ETHEREUM, OPTIMISM])

    chainService = await createChainService({
      preferenceService: Promise.resolve(preferenceService),
    })

    sandbox
      .stub(chainService, "getTrackedNetworks")
      .resolves([ETHEREUM, OPTIMISM])

    indexedDB = new IDBFactory()

    indexingService = await createIndexingService({
      chainService: Promise.resolve(chainService),
      preferenceService: Promise.resolve(preferenceService),
      dexieOptions: { indexedDB },
    })
  })

  afterEach(async () => {
    // Always try to stop services, ignore failed promises where the service
    // was never started.
    await Promise.allSettled([
      chainService.stopService(),
      indexingService.stopService(),
    ])

    sandbox.restore()
  })

  describe("service start", () => {
    const customAsset = createSmartContractAsset({
      symbol: "USDC",
    })

    it("should initialize cache with base assets, custom assets and tokenlists stored in the db", async () => {
      const cacheSpy = jest.spyOn(indexingService, "cacheAssetsForNetwork")

      const indexingDb = await getIndexingDB()

      await indexingDb.addOrUpdateCustomAsset(customAsset)

      await indexingDb.saveTokenList(
        "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
        tokenList,
      )

      const delay = sinon.promise<void>()
      fetchJsonStub
        .withArgs({
          url: "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
          timeout: 10_000,
        })
        .returns(
          delay.then(() => ({
            ...tokenList,
            tokens: [
              {
                chainId: 1,
                address: "0x1000000000000000000000000000000000000000",
                name: "Some Token",
                decimals: 18,
                symbol: "DOGGO",
                logoURI: "/logo.svg",
                tags: ["earn"],
              },
            ],
          })),
        )

      await Promise.all([
        chainService.startService(),
        indexingService.startService(),
      ])

      await indexingService.emitter.once("assetsLoaded").then(() => {
        expect(cacheSpy).toHaveBeenCalled()

        expect(
          indexingService
            .getCachedAssets(ETHEREUM)
            .map((assets) => assets.symbol),
        ).toEqual(["ETH", customAsset.symbol, "TEST"])
      })

      delay.resolve(undefined)
    })

    it("should update cache once token lists load", async () => {
      const cacheSpy = jest.spyOn(indexingService, "cacheAssetsForNetwork")

      const delay = sinon.promise<void>()

      fetchJsonStub
        .withArgs({
          url: "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
          timeout: 10_000,
        })
        .returns(delay.then(() => tokenList))

      await Promise.all([
        chainService.startService(),
        indexingService.startService(),
      ])

      const trackedNetworks = await chainService.getTrackedNetworks()
      expect(trackedNetworks).toHaveLength(2)
      // We emit twice for every tracked network at service start
      await indexingService.emitter.once("assetsLoaded")
      await indexingService.emitter.once("assetsLoaded")

      // Resolve delay so fetchAndCacheTokenLists can continue
      delay.resolve(undefined)

      await indexingService.emitter.once("assetsLoaded")
      await indexingService.emitter.once("assetsLoaded").then(() => {
        /**
         * Caches assets for every tracked network at service start and
         * for every supported network after tokenlist load
         */
        expect(cacheSpy).toHaveBeenCalledTimes(
          chainService.getSupportedNetworks().length + trackedNetworks.length,
        )

        expect(
          indexingService
            .getCachedAssets(ETHEREUM)
            .map((asset) => asset.symbol),
        ).toEqual(["ETH", "TEST"])
      })
    })

    it("should update cache when adding a custom asset", async () => {
      const cacheSpy = jest.spyOn(indexingService, "cacheAssetsForNetwork")

      fetchJsonStub
        .withArgs({
          url: "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
          timeout: 10_000,
        })
        .resolves(tokenList)

      await Promise.all([
        chainService.startService(),
        indexingService.startService(),
      ])

      await indexingService.emitter.once("assetsLoaded").then(() => {
        expect(
          indexingService
            .getCachedAssets(ETHEREUM)
            .map((assets) => assets.symbol),
        ).toEqual(["ETH", "TEST"])
      })

      await indexingService.addOrUpdateCustomAsset(customAsset)

      expect(cacheSpy).toHaveBeenCalled()

      expect(
        indexingService
          .getCachedAssets(ETHEREUM)
          .map((assets) => assets.symbol),
      ).toEqual(["ETH", customAsset.symbol, "TEST"])
    })

    // Check that we're using proper token ids for built in network assets
    // TODO: Remove once we add an e2e test for balances
    // FIXME: This test relied on Coingecko lookups, which are now broken
    it.skip("should query builtin network asset prices", async () => {
      jest.useFakeTimers()

      const indexingDb = await getIndexingDB()

      const smartContractAsset = createSmartContractAsset()

      await indexingDb.saveTokenList(
        "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
        tokenList,
      )

      await indexingDb.addAssetToTrack(smartContractAsset)

      const spy = getPrivateMethodSpy<
        IndexingService["scheduleUpdateAssetsPrices"]
      >(indexingService, "scheduleUpdateAssetsPrices")

      await Promise.all([
        chainService.startService(),
        indexingService.startService(),
      ])

      await indexingService.emitter.once("assetsLoaded")

      expect(spy).toHaveBeenCalled()

      jest.advanceTimersByTime(6000)
      jest.advanceTimersToNextTimer()
      // bun has no async variant; let any awaited work settle
      await Promise.resolve()
      jest.useRealTimers()

      expect(
        fetchJsonStub
          .getCalls()
          .toString()
          .match(
            /ethereum,matic-network,rootstock,bitcoin,avalanche-2,binancecoin/i,
          ),
      ).toBeTruthy()
    })
  })

  describe("loading account balances", () => {
    it("should share a balance load already in flight for the same account and chain", async () => {
      const account = createAddressOnNetwork()

      jest
        .spyOn(chainService, "getAccountsToTrack")
        .mockResolvedValue([account])
      jest
        .spyOn(chainService, "getLatestBaseAccountBalance")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockImplementation(() => Promise.resolve({} as any))

      let finishLookups = () => {}
      const lookupsFinished = new Promise<void>((resolve) => {
        finishLookups = resolve
      })
      const tokenBalanceSpy = getPrivateMethodSpy<
        IndexingService["retrieveTokenBalances"]
      >(indexingService, "retrieveTokenBalances").mockImplementation(() =>
        lookupsFinished.then(() => []),
      )
      const accountLoadSpy = getPrivateMethodSpy<
        IndexingService["loadAccountBalancesFor"]
      >(indexingService, "loadAccountBalancesFor")

      const loads = Promise.all([
        // oxlint-disable-next-line typescript/dot-notation
        indexingService["loadAccountBalances"](),
        // oxlint-disable-next-line typescript/dot-notation
        indexingService["loadAccountBalances"](),
      ])
      // Hold the lookup until both passes ask for the balances.
      while (accountLoadSpy.mock.calls.length < 2) {
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
          setTimeout(resolve, 1)
        })
      }
      finishLookups()
      await loads

      expect(tokenBalanceSpy).toHaveBeenCalledTimes(1)

      // Once the load finishes, the next pass looks balances up again.
      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"]()

      expect(tokenBalanceSpy).toHaveBeenCalledTimes(2)
    })

    it("should sweep active accounts right away, one sweep at a time", async () => {
      let finish = () => {}
      const loadSpy = getPrivateMethodSpy<
        IndexingService["loadAccountBalances"]
      >(indexingService, "loadAccountBalances").mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      )

      // oxlint-disable-next-line typescript/dot-notation
      const first = indexingService["refreshAccountBalances"](true)
      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["refreshAccountBalances"](true)

      expect(loadSpy).toHaveBeenCalledTimes(1)
      expect(loadSpy).toHaveBeenCalledWith(true)

      finish()
      await first
    })

    it("should check only tracked assets when sweeping active accounts", async () => {
      const account = createAddressOnNetwork()
      const tracked = createSmartContractAsset()
      const trackedElsewhere = createSmartContractAsset({
        homeNetwork: OPTIMISM,
      })
      const listed = createSmartContractAsset()

      await indexingService.addAssetToTrack(tracked)
      await indexingService.addAssetToTrack(trackedElsewhere)
      indexingService["cachedAssets"][ETHEREUM.chainID] = [tracked, listed]

      jest
        .spyOn(chainService, "getAccountsToTrack")
        .mockResolvedValue([account])
      jest
        .spyOn(chainService, "getLatestBaseAccountBalance")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockImplementation(() => Promise.resolve({} as any))
      const tokenBalanceSpy = getPrivateMethodSpy<
        IndexingService["retrieveTokenBalances"]
      >(indexingService, "retrieveTokenBalances").mockImplementation(() =>
        Promise.resolve([]),
      )

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"](true)

      expect(tokenBalanceSpy).toHaveBeenCalledWith(account, [tracked])

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"](false)

      expect(tokenBalanceSpy).toHaveBeenLastCalledWith(account, [
        tracked,
        listed,
      ])
    })

    it("should leave untrusted tracked assets to the all-accounts sweep", async () => {
      const account = createAddressOnNetwork()
      const listed = createSmartContractAsset()
      const untrusted = createSmartContractAsset({ metadata: {} })
      const verified = createSmartContractAsset({
        metadata: { verified: true },
      })

      await Promise.all(
        [listed, untrusted, verified].map((asset) =>
          indexingService.addAssetToTrack(asset),
        ),
      )
      indexingService["cachedAssets"][ETHEREUM.chainID] = [
        listed,
        untrusted,
        verified,
      ]

      jest
        .spyOn(chainService, "getAccountsToTrack")
        .mockResolvedValue([account])
      jest
        .spyOn(chainService, "getLatestBaseAccountBalance")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockImplementation(() => Promise.resolve({} as any))
      const tokenBalanceSpy = getPrivateMethodSpy<
        IndexingService["retrieveTokenBalances"]
      >(indexingService, "retrieveTokenBalances").mockImplementation(() =>
        Promise.resolve([]),
      )

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"](true)

      const [, activeAssets] = tokenBalanceSpy.mock.calls[0]
      expect(activeAssets).toEqual(expect.arrayContaining([listed, verified]))
      expect(activeAssets).toHaveLength(2)

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"](false)

      expect(tokenBalanceSpy.mock.lastCall?.[1]).toContainEqual(untrusted)
    })

    it("should check tracked assets when an account becomes active again", async () => {
      const account = createAddressOnNetwork()
      const tracked = createSmartContractAsset()
      const listed = createSmartContractAsset()

      await indexingService.addAssetToTrack(tracked)
      indexingService["cachedAssets"][ETHEREUM.chainID] = [tracked, listed]

      jest
        .spyOn(chainService, "getLatestBaseAccountBalance")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockImplementation(() => Promise.resolve({} as any))
      const tokenBalanceSpy = getPrivateMethodSpy<
        IndexingService["retrieveTokenBalances"]
      >(indexingService, "retrieveTokenBalances").mockImplementation(() =>
        Promise.resolve([]),
      )

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["connectChainServiceEvents"]()
      await chainService.emitter.emit("accountReactivated", account)
      while (tokenBalanceSpy.mock.calls.length < 1) {
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
          setTimeout(resolve, 1)
        })
      }

      expect(tokenBalanceSpy).toHaveBeenCalledTimes(1)
      expect(tokenBalanceSpy).toHaveBeenCalledWith(account, [tracked])
    })

    describe("continueActivityBackfill", () => {
      const ACCOUNT = "0x1111111111111111111111111111111111111111"
      const OTHER = "0x2222222222222222222222222222222222222222"
      const TRUSTED = "0x3333333333333333333333333333333333333333"
      const UNTRUSTED = "0x4444444444444444444444444444444444444444"
      const pad = (address: string) => utils.hexZeroPad(address, 32)

      const minedFrom = (from: string, blockHeight: number) =>
        ({
          ...createAnyEVMTransaction({
            network: ETHEREUM,
            from,
            to: OTHER,
            blockHeight,
          }),
          status: 1,
          gasUsed: 21000n,
          logs: [],
        }) as AnyEVMTransaction

      const setUp = async () => {
        jest.spyOn(indexingService, "assetsReady").mockResolvedValue(undefined)
        jest
          .spyOn(indexingService, "trustsToken")
          .mockImplementation(
            (_, contractAddress) => contractAddress === TRUSTED,
          )
        jest
          .spyOn(chainService, "getAccountsToTrack")
          .mockResolvedValue([{ address: ACCOUNT, network: ETHEREUM }])
        jest
          .spyOn(chainService, "getSupportedNetworks")
          .mockReturnValue([ETHEREUM])
        const chainDb = (chainService as unknown as { db: ChainDatabase }).db
        const indexingDb = await getIndexingDB({ indexedDB })
        return {
          chainDb,
          stored: (hash: string) =>
            indexingDb.getStoredActivity(ACCOUNT, ETHEREUM.chainID, hash),
          indexingDb,
        }
      }

      it("builds activities from transactions stored before them", async () => {
        const { chainDb, indexingDb, stored } = await setUp()
        const mine = minedFrom(ACCOUNT, 10)
        await chainDb.addOrUpdateTransaction(mine, "local")
        await chainDb.addOrUpdateTransaction(minedFrom(OTHER, 11), "local")

        await indexingService.continueActivityBackfill()

        expect(await stored(mine.hash)).toEqual(
          expect.objectContaining({ position: [10, -1], version: 0 }),
        )
        expect((await indexingDb.getActivityBackfill()).done).toBe(true)
      })

      it("builds activity from token transfers only for trusted tokens", async () => {
        const { chainDb, stored } = await setUp()
        const receiving = (token: string, blockHeight: number) =>
          ({
            ...minedFrom(OTHER, blockHeight),
            to: token,
            logs: [
              {
                contractAddress: token,
                data: pad("0x07"),
                topics: [ERC20_TRANSFER_TOPIC, pad(OTHER), pad(ACCOUNT)],
              },
            ],
          }) as AnyEVMTransaction
        const trusted = receiving(TRUSTED, 10)
        const untrusted = receiving(UNTRUSTED, 11)
        await chainDb.addOrUpdateTransaction(trusted, "local")
        await chainDb.addOrUpdateTransaction(untrusted, "local")

        await indexingService.continueActivityBackfill()

        expect(await stored(trusted.hash)).toBeDefined()
        expect(await stored(untrusted.hash)).toBeUndefined()
      })

      it("announces the first pages once the backfill finishes", async () => {
        const { chainDb } = await setUp()
        const mine = minedFrom(ACCOUNT, 10)
        await chainDb.addOrUpdateTransaction(mine, "local")
        jest.spyOn(chainService, "getUnminedTransactions").mockResolvedValue([])
        const built: unknown[] = []
        indexingService.emitter.on("activitiesBuilt", (payload) => {
          built.push(payload)
        })

        await indexingService.continueActivityBackfill()

        expect(built).toEqual([
          {
            accounts: [{ address: ACCOUNT, network: ETHEREUM }],
            unmined: [],
            pages: [
              {
                account: { address: ACCOUNT, network: ETHEREUM },
                activities: [expect.objectContaining({ hash: mine.hash })],
              },
            ],
          },
        ])
      })

      it("builds a newly tracked account's activity and emits its first page", async () => {
        const { chainDb, stored } = await setUp()
        const mine = minedFrom(ACCOUNT, 10)
        await chainDb.addOrUpdateTransaction(mine, "local")
        jest.spyOn(chainService, "getUnminedTransactions").mockResolvedValue([])
        const emitted = new Promise((resolve) => {
          indexingService.emitter.on("initializeActivitiesForAccount", resolve)
        })

        await chainService.emitter.emit("newAccountToTrack", {
          address: ACCOUNT,
          network: ETHEREUM,
        })

        expect(await emitted).toEqual({
          unmined: [],
          pages: [
            {
              account: { address: ACCOUNT, network: ETHEREUM },
              activities: [expect.objectContaining({ hash: mine.hash })],
            },
          ],
        })
        expect(await stored(mine.hash)).toBeDefined()
      })

      it("looks up transaction indices only for activities sharing a block", async () => {
        const { chainDb, indexingDb, stored } = await setUp()
        const alone = minedFrom(ACCOUNT, 10)
        const first = minedFrom(ACCOUNT, 20)
        const second = minedFrom(ACCOUNT, 20)
        await Promise.all(
          [alone, first, second].map((tx) =>
            chainDb.addOrUpdateTransaction(tx, "local"),
          ),
        )
        await indexingService.continueActivityBackfill()

        jest.spyOn(chainService, "canLookUpReceipts").mockReturnValue(true)
        const lookUp = jest
          .spyOn(chainService, "lookUpTransactionIndex")
          .mockImplementation(async (_, hash) => (hash === first.hash ? 1 : 2))

        await indexingService.continueActivityBackfill()

        expect((await stored(alone.hash))?.position).toEqual([10, -1])
        expect((await stored(first.hash))?.position).toEqual([20, 1])
        expect((await stored(second.hash))?.position).toEqual([20, 2])
        expect(lookUp).toHaveBeenCalledTimes(2)
        expect(
          await indexingDb.getActivitiesNeedingTransactionIndex(10),
        ).toEqual([])
      })
    })

    it("fills a page past activity the account is in only through untrusted tokens", async () => {
      const ACCOUNT = "0x1111111111111111111111111111111111111111"
      const OTHER = "0x2222222222222222222222222222222222222222"
      const TRUSTED = "0x3333333333333333333333333333333333333333"
      const UNTRUSTED = "0x4444444444444444444444444444444444444444"
      jest
        .spyOn(indexingService, "trustsToken")
        .mockImplementation((_, contractAddress) => contractAddress === TRUSTED)
      const row = (index: number, token: string): StoredActivity => ({
        address: ACCOUNT,
        chainID: ETHEREUM.chainID,
        hash: `0x${index.toString(16).padStart(64, "0")}`,
        position: [1000 - index, 0],
        version: 1,
        activity: {
          recipient: {},
          sender: {},
          from: OTHER,
          to: token,
          blockHeight: 1000 - index,
          value: "1",
          nonce: index,
          hash: "",
          blockHash: "0xb",
          assetSymbol: "ETH",
        },
        subannotations: [
          {
            type: "asset-transfer",
            account: ACCOUNT,
            direction: "in",
            contractAddress: token,
            amount: 1n,
            counterparty: OTHER,
          },
        ],
      })
      const indexingDb = await getIndexingDB({ indexedDB })
      await indexingDb.putActivities(
        Array.from({ length: 40 }, (_, index) =>
          row(index, index % 2 === 0 ? UNTRUSTED : TRUSTED),
        ),
      )

      const page = await indexingService.getActivityPage(
        ACCOUNT,
        ETHEREUM,
        undefined,
        15,
      )

      expect(page).toHaveLength(15)
      expect(
        page.every(
          ({ subannotations }) => subannotations[0].contractAddress === TRUSTED,
        ),
      ).toBe(true)
    })

    it("stores a mined transaction's activity for accounts in its trusted transfers", async () => {
      const sender = createAddressOnNetwork({ network: ETHEREUM })
      const receiver = createAddressOnNetwork({ network: ETHEREUM })
      const spammed = createAddressOnNetwork({ network: ETHEREUM })
      const trusted = createSmartContractAsset()
      const untrusted = createSmartContractAsset()
      const pad = (address: string) => utils.hexZeroPad(address, 32)
      const transferLog = (token: string, to: string) => ({
        contractAddress: token,
        data: utils.hexZeroPad("0x07", 32),
        topics: [ERC20_TRANSFER_TOPIC, pad(sender.address), pad(to)],
      })
      const transaction = {
        ...createAnyEVMTransaction({
          network: ETHEREUM,
          from: sender.address,
          to: trusted.contractAddress,
          blockHeight: 100,
        }),
        status: 1,
        gasUsed: 21000n,
        logs: [
          transferLog(trusted.contractAddress, receiver.address),
          transferLog(untrusted.contractAddress, spammed.address),
        ],
      } as AnyEVMTransaction

      jest.spyOn(indexingService, "assetsReady").mockResolvedValue(undefined)
      jest
        .spyOn(indexingService, "trustsToken")
        .mockImplementation(
          (_, contractAddress) => contractAddress === trusted.contractAddress,
        )
      jest
        .spyOn(chainService, "getAccountsToTrack")
        .mockResolvedValue([sender, receiver, spammed])

      await chainService.emitter.emit("transaction", {
        transaction,
        forAccounts: [],
      })

      const indexingDb = await getIndexingDB({ indexedDB })
      const storedFor = ({ address }: typeof sender) =>
        indexingDb.getStoredActivity(
          address.toLowerCase(),
          ETHEREUM.chainID,
          transaction.hash,
        )
      expect(await storedFor(sender)).toBeDefined()
      expect(await storedFor(receiver)).toBeDefined()
      expect(await storedFor(spammed)).toBeUndefined()
    })

    it("looks up transfers in only for trusted tokens", async () => {
      const account = createAddressOnNetwork()
      const trusted = createSmartContractAsset()
      const untrusted = createSmartContractAsset()
      const stranger = createAddressOnNetwork().address
      const transfer = (
        txHash: string,
        asset: typeof trusted,
        from: string,
      ): AssetTransfer => ({
        network: ETHEREUM,
        assetAmount: { asset, amount: 1n },
        from,
        to: account.address,
        dataSource: "local",
        txHash,
      })

      jest.spyOn(indexingService, "assetsReady").mockResolvedValue(undefined)
      jest
        .spyOn(indexingService, "trustsToken")
        .mockImplementation(
          (_, contractAddress) => contractAddress === trusted.contractAddress,
        )
      const enqueue = jest
        .spyOn(chainService, "enqueueTransactionLookups")
        .mockResolvedValue(undefined)

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["connectChainServiceEvents"]()
      await chainService.emitter.emit("assetTransfers", {
        addressNetwork: account,
        assetTransfers: [
          transfer("0xtrusted", trusted, stranger),
          transfer("0xspam", untrusted, stranger),
          transfer("0xsent", untrusted, account.address),
        ],
      })

      expect(enqueue).toHaveBeenCalledWith(account, ["0xtrusted"])
    })

    it("should query erc20 balances specifying token addresses", async () => {
      const indexingDb = await getIndexingDB()

      const smartContractAsset = createSmartContractAsset()

      await indexingDb.saveTokenList(
        "https://gateway.ipfs.io/ipns/tokens.uniswap.org",
        tokenList,
      )

      await indexingService.addOrUpdateCustomAsset(smartContractAsset)
      await indexingDb.addAssetToTrack(smartContractAsset)

      // Skip loading prices at service init
      getPrivateMethodSpy<IndexingService["scheduleUpdateAssetsPrices"]>(
        indexingService,
        "scheduleUpdateAssetsPrices",
      ).mockResolvedValue(undefined)

      await Promise.all([
        chainService.startService(),
        indexingService.startService(),
      ])

      const account = createAddressOnNetwork()

      const provider = chainService.providerForNetworkOrThrow(ETHEREUM)
      provider.supportsBoar = false

      jest
        .spyOn(chainService, "getAccountsToTrack")
        .mockResolvedValue([account])

      // We don't care about the return value for these calls
      const baseBalanceSpy = jest
        .spyOn(chainService, "getLatestBaseAccountBalance")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockImplementation(() => Promise.resolve({} as any))

      const tokenBalanceSpy = getPrivateMethodSpy<
        IndexingService["retrieveTokenBalances"]
      >(indexingService, "retrieveTokenBalances").mockImplementation(
        // oxlint-disable-next-line typescript/no-explicit-any
        () => Promise.resolve({}) as any,
      )

      await indexingService.cacheAssetsForNetwork(ETHEREUM)

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["loadAccountBalances"]()

      expect(baseBalanceSpy).toHaveBeenCalledWith(account)
      expect(tokenBalanceSpy).toHaveBeenCalledWith(
        account,
        expect.arrayContaining([
          expect.objectContaining({ symbol: "TEST" }),
          expect.objectContaining({ symbol: smartContractAsset.symbol }),
        ]),
      )
    })
  })

  describe("recording token balances", () => {
    const account = createAddressOnNetwork()
    const held = createSmartContractAsset()
    const notHeld = createSmartContractAsset()
    const funded = createSmartContractAsset()

    const lookUpBalances = async () => {
      // The chain service isn't started, so it has no network list.
      jest.spyOn(chainService, "isSupportedChain").mockReturnValue(true)
      jest.spyOn(chainService.assetData, "getTokenBalances").mockResolvedValue({
        balances: [held, notHeld, funded].map((asset) => ({
          smartContract: {
            contractAddress: asset.contractAddress,
            homeNetwork: ETHEREUM,
          },
          amount: asset === funded ? 5n : 0n,
        })),
        dataSource: "generic-rpc",
      })
      const emitted: AccountBalance[][] = []
      indexingService.emitter.on("accountsWithBalances", ({ balances }) => {
        emitted.push(balances)
      })

      await indexingService.retrieveTokenBalances(account, [
        held,
        notHeld,
        funded,
      ])
      // Let the emitter's async delivery finish.
      await new Promise((resolve) => {
        setTimeout(resolve, 1)
      })

      return emitted.flat().map(({ assetAmount }) => assetAmount.asset.symbol)
    }

    it("keeps a zero balance only when the account held some", async () => {
      indexingService.setBalanceHeldCheck(
        (_, asset) => asset.symbol === held.symbol,
      )

      const recorded = await lookUpBalances()

      expect(recorded.sort()).toEqual([held.symbol, funded.symbol].sort())
      const indexingDb = await getIndexingDB()
      expect(
        await indexingDb.getLatestAccountBalance(
          account.address,
          ETHEREUM,
          notHeld,
        ),
      ).toBeNull()
    })

    it("keeps zero balances when nothing says what was held", async () => {
      expect((await lookUpBalances()).length).toBe(3)
    })
  })

  describe("base asset prices", () => {
    it("keeps the prices it could read when one chain's feed fails", async () => {
      jest
        .spyOn(chainService, "getSupportedNetworks")
        .mockReturnValue([ETHEREUM, OPTIMISM])
      const ethPrice = {
        pair: [USD, ETHEREUM.baseAsset] as const,
        amounts: [2266n * 10n ** 10n, 10n ** 18n] as const,
        time: Date.now(),
      }
      jest
        .spyOn(priceOracle, "getUSDPriceForBaseAsset")
        .mockImplementation(async (network) => {
          if (network === OPTIMISM) {
            throw new Error("feed unreachable")
          }
          return {
            ...ethPrice,
            pair: [...ethPrice.pair],
            amounts: [...ethPrice.amounts],
          }
        })
      const error = jest.spyOn(logger, "error")
      const warn = jest.spyOn(logger, "warn").mockImplementation(() => {})
      const emitted = jest.fn()
      indexingService.emitter.on("prices", emitted)

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["getBaseAssetsPrices"]()

      expect(emitted).toHaveBeenCalledWith([
        expect.objectContaining({ pair: [USD, ETHEREUM.baseAsset] }),
      ])
      // Other services log too; only this pass's lines matter here.
      expect(warn).toHaveBeenCalledWith(
        "Couldn't read base asset price feeds",
        [expect.stringMatching(/^10: /)],
      )
      expect(
        error.mock.calls.filter(([line]) => /price/i.test(String(line))),
      ).toEqual([])
    })
  })

  describe("prices while a window is open", () => {
    let now: number
    let refreshBasePrices: Mock<() => Promise<void>>
    let refreshTokenPrices: Mock<() => Promise<void>>
    let intervals: (() => void)[]

    beforeEach(() => {
      now = 1_000_000_000_000
      jest.spyOn(Date, "now").mockImplementation(() => now)
      refreshBasePrices = jest
        .spyOn(
          indexingService as unknown as {
            getBaseAssetsPrices: () => Promise<void>
          },
          "getBaseAssetsPrices",
        )
        .mockResolvedValue(undefined)
      refreshTokenPrices = jest
        .spyOn(
          indexingService as unknown as {
            getTrackedAssetsPrices: () => Promise<void>
          },
          "getTrackedAssetsPrices",
        )
        .mockResolvedValue(undefined)

      intervals = []
      jest.spyOn(globalThis, "setInterval").mockImplementation(((
        callback: () => void,
      ) => {
        intervals.push(callback)
        return intervals.length as unknown as ReturnType<typeof setInterval>
      }) as typeof setInterval)
      jest.spyOn(globalThis, "clearInterval").mockImplementation(() => {})
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it("refreshes prices when the first window opens", () => {
      const stop = indexingService.watchPrices()

      expect(refreshBasePrices).toHaveBeenCalledTimes(1)
      expect(refreshTokenPrices).toHaveBeenCalledTimes(1)
      stop()
    })

    it("leaves prices alone when a window opens within a minute of a refresh", () => {
      indexingService.watchPrices()()
      now += 20_000
      indexingService.watchPrices()()

      expect(refreshBasePrices).toHaveBeenCalledTimes(1)
    })

    it("refreshes once a minute while a window stays open", () => {
      const stop = indexingService.watchPrices()
      expect(intervals).toHaveLength(1)

      now += OPEN_WINDOW_PRICE_REFRESH_MS
      intervals[0]()

      expect(refreshBasePrices).toHaveBeenCalledTimes(2)
      stop()
    })

    it("stops the minute refresh once every window has closed", () => {
      const closePopup = indexingService.watchPrices()
      const closeSigningWindow = indexingService.watchPrices()
      expect(intervals).toHaveLength(1)

      closePopup()
      expect(clearInterval).not.toHaveBeenCalled()
      closeSigningWindow()
      closeSigningWindow()
      expect(clearInterval).toHaveBeenCalledTimes(1)
    })
  })

  describe("token prices", () => {
    it("keeps the prices it could read when one chain fails", async () => {
      const ethereumToken = createSmartContractAsset({
        homeNetwork: ETHEREUM,
        metadata: {
          tokenLists: [{ name: "Example", url: "https://tokens.example" }],
        },
      })
      const optimismToken = createSmartContractAsset({
        homeNetwork: OPTIMISM,
        metadata: {
          tokenLists: [{ name: "Example", url: "https://tokens.example" }],
        },
      })
      const indexingDb = await getIndexingDB()
      await indexingDb.addAssetToTrack(ethereumToken)
      await indexingDb.addAssetToTrack(optimismToken)
      // Adding doesn't wait for the write; reading does.
      await indexingDb.getAssetsToTrack()
      jest
        .spyOn(chainService, "providerForNetworkOrThrow")
        // oxlint-disable-next-line typescript/no-explicit-any
        .mockReturnValue({} as any)

      jest
        .spyOn(priceOracle, "getUSDPriceForTokens")
        .mockImplementation(async (_assets, network) => {
          if (network === OPTIMISM) {
            throw new Error("provider unreachable")
          }
          return {
            [ethereumToken.contractAddress]: {
              unitPrice: { asset: USD, amount: 10n ** 10n },
              time: Date.now(),
            },
          }
        })
      const error = jest.spyOn(logger, "error")
      const warn = jest.spyOn(logger, "warn").mockImplementation(() => {})
      const emitted = jest.fn()
      indexingService.emitter.on("prices", emitted)

      // oxlint-disable-next-line typescript/dot-notation
      await indexingService["getTrackedAssetsPrices"]()

      expect(emitted).toHaveBeenCalledWith([
        expect.objectContaining({
          pair: [
            expect.objectContaining({ symbol: ethereumToken.symbol }),
            USD,
          ],
        }),
      ])
      // Other services log too; only this pass's lines matter here.
      expect(warn).toHaveBeenCalledWith("Couldn't read token prices", [
        expect.stringMatching(/^10: /),
      ])
      expect(
        error.mock.calls.filter(([line]) => /price/i.test(String(line))),
      ).toEqual([])
    })
  })
})
