import Dexie from "dexie"
import { IDBFactory } from "fake-indexeddb"
import * as sinon from "sinon"
import { ETHEREUM, OPTIMISM, POLYGON, ETH } from "../../../constants"
import {
  createAccountBalance,
  createAddressOnNetwork,
  createAnyEVMTransaction,
  createAnyEVMBlock,
} from "../../../tests/factories"
import { ChainDatabase, createDB } from "../db"

describe("Chain Database", () => {
  let db: ChainDatabase

  const account1 = createAddressOnNetwork()

  const account2 = createAddressOnNetwork({ network: POLYGON })

  beforeEach(() => {
    // Reset state of indexedDB
    indexedDB = new IDBFactory()
    db = createDB({ indexedDB })
  })

  describe("addAccountToTrack", () => {
    it("should correctly add accounts to track to indexedDB", async () => {
      expect(await db.getAccountsToTrack()).toHaveLength(0)
      await db.addAccountToTrack(account1)
      expect(await db.getAccountsToTrack()).toHaveLength(1)
      await db.addAccountToTrack(account2)
      const accountsToTrack = await db.getAccountsToTrack()
      expect(accountsToTrack).toEqual(
        expect.arrayContaining([account1, account2]),
      )
    })

    it("should not add the same account twice.", async () => {
      expect(await db.getAccountsToTrack()).toHaveLength(0)
      await db.addAccountToTrack(account1)
      expect(await db.getAccountsToTrack()).toHaveLength(1)
      await db.addAccountToTrack(account1)
      expect(await db.getAccountsToTrack()).toEqual([account1])
    })
  })
  describe("addBalance", () => {
    it("should correctly persist balances to indexedDB", async () => {
      expect((await db.table("balances").toArray()).length).toEqual(0)
      const accountBalance = createAccountBalance()
      await db.addBalance(accountBalance)
      const accountBalances = await db.table("balances").toArray()
      expect(accountBalances.length).toEqual(1)
      expect(accountBalances[0].address).toEqual(accountBalance.address)
    })
  })
  describe("addBlock", () => {
    it("should correctly persist blocks to indexedDB", async () => {
      expect((await db.table("blocks").toArray()).length).toEqual(0)
      const block = createAnyEVMBlock()
      await db.addBlock(block)
      const blocks = await db.table("blocks").toArray()
      expect(blocks.length).toEqual(1)
    })
  })
  describe("addOrUpdateTransaction", () => {
    const addTransactionEth = createAnyEVMTransaction({
      network: ETHEREUM,
    })

    const addTransactionOpt = createAnyEVMTransaction({
      network: OPTIMISM,
    })
    it("should correctly persist transactions to indexedDB", async () => {
      await db.addOrUpdateTransaction(addTransactionEth, "boar")
      await db.addOrUpdateTransaction(addTransactionOpt, "boar")

      const getEthTransaction = await db.getTransaction(
        addTransactionEth.network,
        addTransactionEth.hash,
      )

      const getOptTransaction = await db.getTransaction(
        addTransactionOpt.network,
        addTransactionOpt.hash,
      )

      expect(getEthTransaction?.hash).toEqual(addTransactionEth.hash)
      expect(getOptTransaction?.hash).toEqual(addTransactionOpt.hash)
    })
    it("should correctly update transactions in indexedDB", async () => {
      await db.addOrUpdateTransaction(addTransactionEth, "boar")
      await db.addOrUpdateTransaction(addTransactionOpt, "boar")

      expect(addTransactionEth.gasPrice).toEqual(40300000000n)
      expect(addTransactionOpt.gasPrice).toEqual(40300000000n)

      const getEthTransaction = await db.getTransaction(
        addTransactionEth.network,
        addTransactionEth.hash,
      )

      const getOptTransaction = await db.getTransaction(
        addTransactionOpt.network,
        addTransactionOpt.hash,
      )

      expect(getEthTransaction).toBeTruthy()
      expect(getOptTransaction).toBeTruthy()

      const updateEth = createAnyEVMTransaction({
        network: ETHEREUM,
        hash: getEthTransaction?.hash,
        gasPrice: 40400000000n,
      })
      const updateOpt = createAnyEVMTransaction({
        network: OPTIMISM,
        hash: getOptTransaction?.hash,
        gasPrice: 40400000000n,
      })

      await db.addOrUpdateTransaction(updateEth, "boar")
      await db.addOrUpdateTransaction(updateOpt, "boar")
      expect(updateEth.gasPrice).toEqual(40400000000n)
      expect(updateOpt.gasPrice).toEqual(40400000000n)
    })
    it("should keep a transaction's firstSeen across updates", async () => {
      const now = sinon.stub(Date, "now").returns(1_000)
      try {
        await db.addOrUpdateTransaction(addTransactionEth, "boar")
        now.returns(5_000)
        await db.addOrUpdateTransaction(
          { ...addTransactionEth, blockHeight: 7 },
          "local",
        )
      } finally {
        now.restore()
      }

      expect(
        await db.getTransaction(
          addTransactionEth.network,
          addTransactionEth.hash,
        ),
      ).toMatchObject({ firstSeen: 1_000, blockHeight: 7, dataSource: "local" })
    })
  })
  describe("getAccountsToTrack", () => {
    it("should correctly retrieve persisted accounts", async () => {
      expect(await db.getAccountsToTrack()).toHaveLength(0)
      await db.addAccountToTrack(account1)
      expect(await db.getAccountsToTrack()).toHaveLength(1)
      await db.addAccountToTrack(account2)
      const accountsToTrack = await db.getAccountsToTrack()

      expect(accountsToTrack).toEqual(
        expect.arrayContaining([account1, account2]),
      )
    })
  })
  describe("getAllSavedTransactionHashes", () => {
    it("should return the hashes of all persisted transactions ordered by hash", async () => {
      expect(await db.getAllSavedTransactionHashes()).toHaveLength(0)

      const savedTransaction1 = createAnyEVMTransaction({
        network: ETHEREUM,
      })
      const savedTransaction2 = createAnyEVMTransaction({
        network: ETHEREUM,
      })
      const savedTransaction3 = createAnyEVMTransaction({
        network: OPTIMISM,
      })
      const savedTransaction4 = createAnyEVMTransaction({
        network: OPTIMISM,
      })

      await db.addOrUpdateTransaction(savedTransaction1, "boar")
      await db.addOrUpdateTransaction(savedTransaction2, "boar")
      await db.addOrUpdateTransaction(savedTransaction3, "boar")
      await db.addOrUpdateTransaction(savedTransaction4, "boar")

      const allTransactions = await db.getAllSavedTransactionHashes()

      expect(allTransactions).toHaveLength(4)
      expect(allTransactions.filter((key) => !!key)).toHaveLength(4)
    })
  })
  describe("getBlock", () => {
    /* Creating two blocks. */
    it("should return a block if that block is in indexedDB", async () => {
      const block = createAnyEVMBlock()
      await db.addBlock(block)
      const persistedBlock = await db.getBlock(block.network, block.hash)
      expect(persistedBlock?.hash).toEqual(block.hash)
    })
    it("should not return a block if that block is not in indexedDB", async () => {
      const block2 = createAnyEVMBlock()
      const persistedBlock = await db.getBlock(block2.network, block2.hash)
      expect(persistedBlock).toEqual(null)
    })
  })
  describe("getChainIdsToTrack", () => {
    it("should return chainIds corresponding to the networks of accounts being tracked", async () => {
      await db.addAccountToTrack(account1)
      expect(await db.getChainIDsToTrack()).toEqual(new Set(ETHEREUM.chainID))
      await db.addAccountToTrack(account2)
      expect(await db.getChainIDsToTrack()).toEqual(
        new Set([ETHEREUM.chainID, POLYGON.chainID]),
      )
    })
    it("should disallow duplicate chain ids", async () => {
      expect((await db.getChainIDsToTrack()) instanceof Set).toEqual(true)
    })
  })
  describe("getLatestAccountBalance", () => {
    it("should retrieve the most recent account balance corresponding to a given address, network, & asset persisted in indexedDB", async () => {
      const accountBalance = createAccountBalance({
        assetAmount: {
          asset: ETH,
          amount: 4n,
        },
      })

      const accountBalance2 = createAccountBalance({
        assetAmount: {
          asset: ETH,
          amount: 10n,
        },
        retrievedAt: Date.now() - 10_000,
      })
      await db.addBalance(accountBalance)
      await db.addBalance(accountBalance2)
      const latest = await db.getLatestAccountBalance(
        accountBalance.address,
        accountBalance.network,
        ETH,
      )
      expect(latest?.assetAmount.amount).toEqual(4n)
    })
    it("should return null if no account balances are found", async () => {
      const accountBalance = createAccountBalance()
      // Explicitly don't save to DB
      const latest = await db.getLatestAccountBalance(
        accountBalance.address,
        accountBalance.network,
        ETH,
      )
      expect(latest).toBeNull()
    })
  })
  describe("getLatestBlock", () => {
    const block = createAnyEVMBlock({
      network: OPTIMISM,
    })
    it("should retrieve the most recent block for a given network", async () => {
      await db.addBlock(block)
      expect(await db.getLatestBlock(OPTIMISM)).toBeTruthy()
    })

    it("returns the network's newest block, not another network's", async () => {
      const now = Math.floor(Date.now() / 1000)
      const older = createAnyEVMBlock({
        network: OPTIMISM,
        blockHeight: 1,
        timestamp: now - 30,
      })
      const newer = createAnyEVMBlock({
        network: OPTIMISM,
        blockHeight: 2,
        timestamp: now - 10,
      })
      const otherNetwork = createAnyEVMBlock({
        network: POLYGON,
        blockHeight: 3,
        timestamp: now,
      })
      await db.addBlock(older)
      await db.addBlock(newer)
      await db.addBlock(otherNetwork)

      expect((await db.getLatestBlock(OPTIMISM))?.hash).toBe(newer.hash)
    })

    it("ignores blocks more than 90 seconds old", async () => {
      await db.addBlock(
        createAnyEVMBlock({
          network: OPTIMISM,
          timestamp: Math.floor(Date.now() / 1000) - 120,
        }),
      )

      expect(await db.getLatestBlock(OPTIMISM)).toBeNull()
    })
  })
  describe("getNetworkPendingTransactions", () => {
    it("should return all pending transactions", async () => {
      const pendingEthTx1 = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
      })

      const pendingEthTx2 = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
      })

      const completeEthTx = createAnyEVMTransaction({
        network: ETHEREUM,
      })

      const pendingOptimismTx1 = createAnyEVMTransaction({
        network: OPTIMISM,
        blockHash: null,
      })

      await db.addOrUpdateTransaction(pendingEthTx1, "boar")
      await db.addOrUpdateTransaction(pendingEthTx2, "boar")
      await db.addOrUpdateTransaction(completeEthTx, "boar")
      await db.addOrUpdateTransaction(pendingOptimismTx1, "boar")

      const ethPendingTransactions =
        await db.getNetworkPendingTransactions(ETHEREUM)

      const opPendingTransactions =
        await db.getNetworkPendingTransactions(OPTIMISM)

      // Should pick up pending transactions
      expect(ethPendingTransactions.length).toEqual(2)
      expect(
        ethPendingTransactions.find((tx) => tx.hash === pendingEthTx1.hash),
      ).toBeTruthy()
      expect(
        ethPendingTransactions.find((tx) => tx.hash === pendingEthTx2.hash),
      ).toBeTruthy()
      // Should not pick up complete transactions
      expect(
        ethPendingTransactions.find((tx) => tx.hash === completeEthTx.hash),
      ).toBeFalsy()
      // Should pick up pending transactions on different networks separately
      expect(opPendingTransactions.length).toEqual(1)
      expect(
        opPendingTransactions.find((tx) => tx.hash === pendingOptimismTx1.hash),
      ).toBeTruthy()
    })
  })
  describe("transaction stages", () => {
    it("stops listing a transaction as pending once it's confirmed", async () => {
      const pending = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
        blockHeight: null,
      })
      await db.addOrUpdateTransaction(pending, "local")
      expect(await db.getNetworkPendingTransactions(ETHEREUM)).toHaveLength(1)

      await db.addOrUpdateTransaction(
        {
          ...pending,
          blockHash: "0xb",
          blockHeight: 10,
          status: 1,
          gasUsed: 1n,
          logs: [],
        },
        "local",
      )
      expect(await db.getNetworkPendingTransactions(ETHEREUM)).toEqual([])
      expect(
        await db.getNetworkTransactionsAwaitingReceipts(ETHEREUM, 0),
      ).toEqual([])
    })

    it("lists a dropped transaction as dropped rather than pending", async () => {
      const pending = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
        blockHeight: null,
      })
      await db.addOrUpdateTransaction(pending, "local")
      await db.addOrUpdateTransaction(
        { ...pending, status: 0, blockHash: null, blockHeight: null },
        "local",
      )

      expect(await db.getNetworkPendingTransactions(ETHEREUM)).toEqual([])
      expect(
        (await db.getNetworkDroppedTransactions(ETHEREUM)).map(
          ({ hash }) => hash,
        ),
      ).toEqual([pending.hash])
    })

    it("marks transactions still being followed on upgrade", async () => {
      const legacyDb = new Dexie("tally/chain", { indexedDB })
      legacyDb.version(16).stores({
        chainTransactions:
          "&[hash+network.name],hash,from,[from+network.name],to,[to+network.name],nonce,[nonce+from+network.name],blockHash,blockNumber,network.name,firstSeen,dataSource",
      })
      await legacyDb.open()
      const pending = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
        blockHeight: null,
      })
      const confirmed = {
        ...createAnyEVMTransaction({ network: ETHEREUM }),
        status: 1,
      }
      await legacyDb.table("chainTransactions").bulkPut(
        [pending, confirmed].map((tx) => ({
          ...tx,
          firstSeen: 1,
          dataSource: "local",
        })),
      )
      legacyDb.close()

      await db.open()

      expect(
        (await db.getNetworkPendingTransactions(ETHEREUM)).map(
          ({ hash }) => hash,
        ),
      ).toEqual([pending.hash])
    })
  })

  describe("getNetworkTransactionsAwaitingReceipts", () => {
    it("returns recent mined transactions without a receipt", async () => {
      const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ["Date"] })
      const awaiting = createAnyEVMTransaction({ network: ETHEREUM })
      const pending = createAnyEVMTransaction({
        network: ETHEREUM,
        blockHash: null,
      })
      const confirmed = {
        ...createAnyEVMTransaction({ network: ETHEREUM }),
        status: 1,
      }
      await db.addOrUpdateTransaction(awaiting, "boar")
      await db.addOrUpdateTransaction(pending, "boar")
      await db.addOrUpdateTransaction(confirmed, "boar")
      clock.restore()

      const found = await db.getNetworkTransactionsAwaitingReceipts(
        ETHEREUM,
        1_000_000,
      )
      expect(found.map(({ hash }) => hash)).toEqual([awaiting.hash])
      expect(
        await db.getNetworkTransactionsAwaitingReceipts(ETHEREUM, 1_000_001),
      ).toEqual([])
    })
  })
  describe("getNewestAccountAssetTransferLookup", () => {
    it("should correctly return the most recent asset transfer for a given addressNetwork", async () => {
      await db.recordAccountAssetTransferLookup(account1, 1n, 100n)
      await db.recordAccountAssetTransferLookup(account1, 101n, 200n)
      await db.recordAccountAssetTransferLookup(account1, 201n, 300n)
      const newest = await db.getNewestAccountAssetTransferLookup(account1)
      expect(newest?.toString()).toBe("300")
    })
  })
  describe("getOldestAccountAssetTransferLookup", () => {
    it("should correctly return the oldest asset transfer for a given addressNetwork", async () => {
      await db.recordAccountAssetTransferLookup(account2, 1n, 100n)
      await db.recordAccountAssetTransferLookup(account2, 101n, 200n)
      await db.recordAccountAssetTransferLookup(account2, 201n, 300n)
      const oldest = await db.getOldestAccountAssetTransferLookup(account2)
      expect(oldest).toEqual(1n)
    })
  })
  describe("getTransaction", () => {
    describe("getBlock", () => {
      const block = createAnyEVMBlock()
      const block2 = createAnyEVMBlock()
      it("should return a block if that block is in indexedDB", async () => {
        await db.addBlock(block)
        const persistedBlock = await db.getBlock(block.network, block.hash)
        expect(persistedBlock?.hash).toEqual(block.hash)
      })
      it("should not return a block if that block is not in indexedDB", async () => {
        const persistedBlock = await db.getBlock(block2.network, block2.hash)
        expect(persistedBlock).toEqual(null)
      })
    })
  })
  describe("recordAccountAssetTransferLookup", () => {
    it("should correctly persist accountAssetTransferLookups", async () => {
      const addressNetwork = createAddressOnNetwork()
      await db.recordAccountAssetTransferLookup(addressNetwork, 0n, 1n)

      const assetTransferLookups = await db
        .table("accountAssetTransferLookups")
        .toArray()
      expect(assetTransferLookups.length).toEqual(1)
      expect(assetTransferLookups[0].addressNetwork).toEqual(addressNetwork)
      expect(assetTransferLookups[0].startBlock).toEqual(0n)
      expect(assetTransferLookups[0].endBlock).toEqual(1n)
    })
  })

  describe("token transfer searches", () => {
    const search = (address: string, contractAddress: string) => ({
      address,
      chainID: "1",
      contractAddress,
      toBlock: 100,
      untilBlock: 0,
    })

    it("keeps one search per account and token, and drops a hidden token's", async () => {
      await db.putTokenTransferBackfill(search("0xa", "0xt"))
      await db.putTokenTransferBackfill({
        ...search("0xa", "0xt"),
        toBlock: 50,
      })
      await db.putTokenTransferBackfill(search("0xb", "0xt"))
      await db.putTokenTransferBackfill(search("0xa", "0xu"))

      expect(await db.getTokenTransferBackfills()).toHaveLength(3)

      await db.deleteTokenTransferBackfillsFor("1", "0xt")

      expect(await db.getTokenTransferBackfills()).toEqual([
        search("0xa", "0xu"),
      ])
    })
  })

  describe("addEVMNetwork", () => {
    it("Should correctly add a network, baseAsset, and rpcURL(s) when adding an evm network", async () => {
      await db.addEVMNetwork({
        chainName: "Foo",
        chainID: "12345",
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        rpcUrls: ["https://foo.com"],
        blockExplorerURL: "https://someurl.com",
      })

      expect(await db.getEVMNetworkByChainID("12345")).toBeTruthy()
      expect(
        (await db.getAllRpcEndpoints()).find((rpcConfig) =>
          rpcConfig.endpoints.some(({ url }) => url === "https://foo.com"),
        ),
      ).toBeTruthy()

      expect(await db.getBaseAssetForNetwork("12345")).toBeTruthy()
    })
  })

  describe("RPC endpoint config", () => {
    it("should seed default endpoints only for chains with no stored list", async () => {
      await db.initialize()

      const seededEndpoints = await db.getRpcEndpointsByChainId(
        ETHEREUM.chainID,
      )
      expect(seededEndpoints.length).toBeGreaterThan(0)

      // Replace the stored list; re-initialization must NOT merge the
      // defaults back in.
      const userEndpoints = [
        { url: "https://user-rpc.example.com", capabilities: ["alchemy_"] },
      ]
      await db.setRpcEndpoints(ETHEREUM.chainID, userEndpoints)

      await db.initialize()

      expect(await db.getRpcEndpointsByChainId(ETHEREUM.chainID)).toEqual(
        userEndpoints,
      )
    })

    it("should replace and dedupe endpoints in setRpcEndpoints", async () => {
      await db.setRpcEndpoints("12345", [
        { url: "https://foo.example.com" },
        { url: "https://bar.example.com", capabilities: ["alchemy_"] },
        // Duplicate URL; the first occurrence wins.
        { url: "https://foo.example.com", capabilities: ["alchemy_"] },
      ])

      expect(await db.getRpcEndpointsByChainId("12345")).toEqual([
        { url: "https://foo.example.com" },
        { url: "https://bar.example.com", capabilities: ["alchemy_"] },
      ])

      await db.setRpcEndpoints("12345", [{ url: "https://baz.example.com" }])

      expect(await db.getRpcEndpointsByChainId("12345")).toEqual([
        { url: "https://baz.example.com" },
      ])
    })

    it("should seed the default block explorer URL only when none is stored", async () => {
      await db.initialize()

      expect(
        (await db.getEVMNetworkByChainID(ETHEREUM.chainID))?.blockExplorerURL,
      ).toEqual("https://etherscan.io")

      // Replace the stored value; re-initialization must NOT restore the
      // default.
      await db.setBlockExplorerUrl(
        ETHEREUM.chainID,
        "https://custom-explorer.example.com",
      )

      await db.initialize()

      expect(
        (await db.getEVMNetworkByChainID(ETHEREUM.chainID))?.blockExplorerURL,
      ).toEqual("https://custom-explorer.example.com")
    })

    it("should leave endpoints alone when updateEVMNetwork changes metadata", async () => {
      // Endpoints are persisted by `setRpcEndpoints` alone, so a metadata
      // update does not rewrite them.
      await db.addEVMNetwork({
        chainName: "Foo",
        chainID: "12345",
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        rpcUrls: ["https://foo.com"],
        blockExplorerURL: "https://someurl.com",
      })

      await db.setRpcEndpoints("12345", [
        { url: "https://replacement.example.com", capabilities: ["alchemy_"] },
      ])

      await db.updateEVMNetwork({
        chainName: "Foo2",
        chainID: "12345",
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        blockExplorerURL: "https://someurl.com",
      })

      expect((await db.getEVMNetworkByChainID("12345"))?.name).toEqual("Foo2")
      expect(await db.getRpcEndpointsByChainId("12345")).toEqual([
        { url: "https://replacement.example.com", capabilities: ["alchemy_"] },
      ])
    })

    it("should migrate name-keyed rows when a custom network is renamed", async () => {
      const CHAIN_ID = "12345"

      const originalNetwork = await db.addEVMNetwork({
        chainName: "Foo",
        chainID: CHAIN_ID,
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        rpcUrls: ["https://foo.com"],
        blockExplorerURL: "https://someurl.com",
      })

      const addressNetwork = {
        address: "0x208e94d5661a73360d9387d3ca169e5c130090cd",
        network: originalNetwork,
      }

      await db.addAccountToTrack(addressNetwork)
      await db.recordAccountAssetTransferLookup(addressNetwork, 0n, 100n)
      await db.addBalance(
        createAccountBalance({
          address: addressNetwork.address,
          network: originalNetwork,
        }),
      )
      await db.addOrUpdateTransaction(
        createAnyEVMTransaction({ network: originalNetwork }),
        "local",
      )
      await db.addBlock(createAnyEVMBlock({ network: originalNetwork }))

      // A rename that also changes the base asset, as the edit form allows.
      const renamedNetwork = await db.updateEVMNetwork({
        chainName: "Foo Renamed",
        chainID: CHAIN_ID,
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        blockExplorerURL: "https://someurl.com",
      })

      expect(renamedNetwork.name).toEqual("Foo Renamed")

      // The tracked account survives, exists only under the new name, and
      // carries the updated network object.
      const trackedAccounts = (await db.getAccountsToTrack()).filter(
        ({ network }) => network.chainID === CHAIN_ID,
      )
      expect(trackedAccounts).toHaveLength(1)
      expect(trackedAccounts[0].network.name).toEqual("Foo Renamed")
      expect(trackedAccounts[0].network).toEqual(renamedNetwork)
      expect(
        await db.getTrackedAccountOnNetwork({
          address: addressNetwork.address,
          network: renamedNetwork,
        }),
      ).not.toBeNull()
      expect(
        await db.getTrackedAccountOnNetwork({
          address: addressNetwork.address,
          network: originalNetwork,
        }),
      ).toBeNull()
      expect(
        await db.getTrackedAddressesOnNetwork(renamedNetwork),
      ).toHaveLength(1)

      // Transfer-lookup coverage survives, so discovery does not restart from
      // the genesis block.
      expect(
        await db.getOldestAccountAssetTransferLookup({
          address: addressNetwork.address,
          network: renamedNetwork,
        }),
      ).toEqual(0n)
      expect(
        await db.getNewestAccountAssetTransferLookup({
          address: addressNetwork.address,
          network: renamedNetwork,
        }),
      ).toEqual(100n)

      // The balance cache moves over rather than being orphaned.
      const balances = await db.table("balances").toArray()
      expect(balances).toHaveLength(1)
      expect(balances[0].network.name).toEqual("Foo Renamed")

      // Re-derivable caches keyed by the old name are dropped rather than
      // duplicated under the new one.
      expect(await db.table("chainTransactions").toArray()).toHaveLength(0)
      expect(await db.table("blocks").toArray()).toHaveLength(0)
    })

    it("should leave name-keyed rows alone when a network is updated without a rename", async () => {
      const CHAIN_ID = "12345"

      const network = await db.addEVMNetwork({
        chainName: "Foo",
        chainID: CHAIN_ID,
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        rpcUrls: ["https://foo.com"],
        blockExplorerURL: "https://someurl.com",
      })

      await db.addAccountToTrack({
        address: "0x208e94d5661a73360d9387d3ca169e5c130090cd",
        network,
      })
      await db.addOrUpdateTransaction(
        createAnyEVMTransaction({ network }),
        "local",
      )

      await db.updateEVMNetwork({
        chainName: "Foo",
        chainID: CHAIN_ID,
        decimals: 18,
        symbol: "BAR",
        assetName: "Foocoin",
        blockExplorerURL: "https://another-url.com",
      })

      expect(
        (await db.getAccountsToTrack()).filter(
          ({ network: accountNetwork }) => accountNetwork.chainID === CHAIN_ID,
        ),
      ).toHaveLength(1)
      // Transaction history is only dropped by an actual rename.
      expect(await db.table("chainTransactions").toArray()).toHaveLength(1)
    })

    it("should scrub dead RPC endpoints from existing installs on upgrade", async () => {
      // Stand up a v11-era database with the dead endpoint still stored, as
      // an install that was seeded before it was dropped from the defaults
      // would have.
      const legacyDb = new Dexie("tally/chain", { indexedDB })
      legacyDb.version(11).stores({ rpcConfig: "&chainID" })
      await legacyDb.open()
      await legacyDb.table("rpcConfig").bulkPut([
        {
          chainID: POLYGON.chainID,
          endpoints: [
            { url: "https://polygon-rpc.com" },
            { url: "https://polygon.example.com" },
          ],
        },
        {
          chainID: ETHEREUM.chainID,
          endpoints: [{ url: "https://polygon-rpc.com" }],
        },
      ])
      legacyDb.close()

      await db.open()

      expect(await db.getRpcEndpointsByChainId(POLYGON.chainID)).toEqual([
        { url: "https://polygon.example.com" },
      ])
      // Scrubbing the only endpoint would leave the chain unusable, so the
      // row is left alone.
      expect(await db.getRpcEndpointsByChainId(ETHEREUM.chainID)).toEqual([
        { url: "https://polygon-rpc.com" },
      ])
    })

    it("should scrub endpoints that died after the first scrub on upgrade", async () => {
      const legacyDb = new Dexie("tally/chain", { indexedDB })
      legacyDb.version(12).stores({ rpcConfig: "&chainID" })
      await legacyDb.open()
      await legacyDb.table("rpcConfig").put({
        chainID: OPTIMISM.chainID,
        endpoints: [
          { url: "https://optimism.drpc.org" },
          { url: "https://1rpc.io/op" },
          { url: "https://optimism-mainnet.public.blastapi.io" },
        ],
      })
      legacyDb.close()

      await db.open()

      expect(await db.getRpcEndpointsByChainId(OPTIMISM.chainID)).toEqual([
        { url: "https://optimism.drpc.org" },
      ])
    })

    it("should scrub endpoints on providers that are gone on upgrade", async () => {
      const legacyDb = new Dexie("tally/chain", { indexedDB })
      legacyDb.version(13).stores({ rpcConfig: "&chainID" })
      await legacyDb.open()
      await legacyDb.table("rpcConfig").bulkPut([
        {
          chainID: "8453",
          endpoints: [
            { url: "https://base.example.com" },
            { url: "https://1rpc.io/base" },
            { url: "https://base-mainnet.public.blastapi.io" },
          ],
        },
        {
          chainID: "42170",
          endpoints: [{ url: "https://arbitrum-nova.public.blastapi.io" }],
        },
      ])
      legacyDb.close()

      await db.open()

      expect(await db.getRpcEndpointsByChainId("8453")).toEqual([
        { url: "https://base.example.com" },
      ])
      // The chain's only endpoint stays, rather than leaving it unusable.
      expect(await db.getRpcEndpointsByChainId("42170")).toEqual([
        { url: "https://arbitrum-nova.public.blastapi.io" },
      ])
    })
  })
})
