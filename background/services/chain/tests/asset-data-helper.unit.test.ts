import * as sinon from "sinon"
import { storage as flagStorage } from "../../../features"
import logger from "../../../lib/logger"
import AssetDataHelper from "../asset-data-helper"
import SerialFallbackProvider from "../serial-fallback-provider"
import { createAddressOnNetwork } from "../../../tests/factories"
import type { ScannedTransfers } from "../../../nfts"

const NO_TRANSFERS = { assetTransfers: [], nftTransfers: [] }

const mockedBoarAssetTransfers = jest.fn()
const mockedLogAssetTransfers = jest.fn()
const mockedTokenTransferHashes = jest.fn()

const makeHelperWithProvider = (provider: Partial<SerialFallbackProvider>) =>
  new AssetDataHelper(
    { providerForNetwork: () => provider as SerialFallbackProvider },
    {
      viaAlchemy: mockedBoarAssetTransfers,
      viaLogs: mockedLogAssetTransfers,
      tokenViaLogs: mockedTokenTransferHashes,
    },
  )

describe("AssetDataHelper", () => {
  const sandbox = sinon.createSandbox()

  beforeEach(() => {
    mockedBoarAssetTransfers.mockReset()
    mockedBoarAssetTransfers.mockResolvedValue(NO_TRANSFERS)
    mockedLogAssetTransfers.mockReset()
    mockedLogAssetTransfers.mockResolvedValue(NO_TRANSFERS)
    mockedTokenTransferHashes.mockReset()
    mockedTokenTransferHashes.mockResolvedValue([])
  })

  afterEach(() => {
    sandbox.restore()
  })

  describe("getAssetTransfers", () => {
    it("uses the Alchemy-compatible helper when the provider supports it", async () => {
      const helper = makeHelperWithProvider({ supportsAlchemyMethods: true })
      const addressOnNetwork = createAddressOnNetwork()

      await helper.getAssetTransfers(addressOnNetwork, 0, 100)

      // Incoming and outgoing lookups.
      expect(mockedBoarAssetTransfers).toHaveBeenCalledTimes(2)
      expect(mockedLogAssetTransfers).not.toHaveBeenCalled()
    })

    it("still takes ERC-20 transfers from Alchemy with the NFT indexer on", async () => {
      flagStorage.set("SUPPORT_NFT_INDEXER", "true")
      try {
        mockedBoarAssetTransfers.mockResolvedValue({
          assetTransfers: [{ txHash: "0xerc20" }],
          nftTransfers: [],
        })
        const helper = makeHelperWithProvider({ supportsAlchemyMethods: true })

        const { assetTransfers } = await helper.getAssetTransfers(
          createAddressOnNetwork(),
          0,
          100,
        )

        expect(assetTransfers.map(({ txHash }) => txHash)).toEqual([
          "0xerc20",
          "0xerc20",
        ])
        expect(mockedLogAssetTransfers).not.toHaveBeenCalled()
      } finally {
        flagStorage.delete("SUPPORT_NFT_INDEXER")
      }
    })

    it("merges both directions' fungible and ERC-721 transfers", async () => {
      mockedBoarAssetTransfers
        .mockResolvedValueOnce({
          assetTransfers: [{ txHash: "0xin" }],
          nftTransfers: [{ txHash: "0xnftin" }],
        })
        .mockResolvedValueOnce({
          assetTransfers: [{ txHash: "0xout" }],
          nftTransfers: [{ txHash: "0xnftout" }],
        })
      const helper = makeHelperWithProvider({ supportsAlchemyMethods: true })

      await expect(
        helper.getAssetTransfers(createAddressOnNetwork(), 0, 100),
      ).resolves.toEqual({
        assetTransfers: [{ txHash: "0xin" }, { txHash: "0xout" }],
        nftTransfers: [{ txHash: "0xnftin" }, { txHash: "0xnftout" }],
      } as unknown as ScannedTransfers)
    })

    it("only looks up incoming transfers when incomingOnly is set", async () => {
      const helper = makeHelperWithProvider({ supportsAlchemyMethods: true })
      const addressOnNetwork = createAddressOnNetwork()

      await helper.getAssetTransfers(addressOnNetwork, 0, 100, true)

      expect(mockedBoarAssetTransfers).toHaveBeenCalledTimes(1)
      expect(mockedBoarAssetTransfers).toHaveBeenCalledWith(
        expect.anything(),
        addressOnNetwork,
        "incoming",
        0,
        100,
      )
    })

    it("falls back to Transfer log scanning without Alchemy support", async () => {
      const provider = {
        supportsAlchemyMethods: false,
        getBlockNumber: jest.fn(async () => 100),
      }
      const helper = makeHelperWithProvider(
        provider as unknown as Partial<SerialFallbackProvider>,
      )
      const addressOnNetwork = createAddressOnNetwork()

      await helper.getAssetTransfers(addressOnNetwork, 0, 50)

      expect(mockedBoarAssetTransfers).not.toHaveBeenCalled()
      expect(mockedLogAssetTransfers).toHaveBeenCalledWith(
        provider,
        addressOnNetwork,
        0,
        50,
        false,
      )
    })

    it("resolves the end block for log scanning when none is given", async () => {
      const provider = {
        supportsAlchemyMethods: false,
        getBlockNumber: jest.fn(async () => 123),
      }
      const helper = makeHelperWithProvider(
        provider as unknown as Partial<SerialFallbackProvider>,
      )
      const addressOnNetwork = createAddressOnNetwork()

      await helper.getAssetTransfers(addressOnNetwork, 0)

      expect(provider.getBlockNumber).toHaveBeenCalled()
      expect(mockedLogAssetTransfers).toHaveBeenCalledWith(
        provider,
        addressOnNetwork,
        0,
        123,
        false,
      )
    })

    it("falls back to Transfer log scanning when the Alchemy path fails", async () => {
      // A mistagged endpoint — one advertising the enhanced API without
      // serving it — must not permanently disable transfer discovery for the
      // network; the standard-RPC path is still available.
      mockedBoarAssetTransfers.mockRejectedValue(
        new Error("Unsupported method: alchemy_getAssetTransfers"),
      )

      const provider = {
        supportsAlchemyMethods: true,
        getBlockNumber: jest.fn(async () => 100),
      }
      const helper = makeHelperWithProvider(
        provider as unknown as Partial<SerialFallbackProvider>,
      )
      const addressOnNetwork = createAddressOnNetwork()

      await expect(
        helper.getAssetTransfers(addressOnNetwork, 0, 50),
      ).resolves.toEqual(NO_TRANSFERS)

      expect(mockedLogAssetTransfers).toHaveBeenCalledWith(
        provider,
        addressOnNetwork,
        0,
        50,
        false,
      )
    })

    it("scans only the newest step of a long range when Alchemy fails", async () => {
      mockedBoarAssetTransfers.mockRejectedValue(new Error("timeout"))
      const provider = { supportsAlchemyMethods: true }
      const helper = makeHelperWithProvider(
        provider as unknown as Partial<SerialFallbackProvider>,
      )
      const addressOnNetwork = createAddressOnNetwork()

      await expect(
        helper.getAssetTransfers(addressOnNetwork, 0, 1_000_000),
      ).resolves.toEqual({ ...NO_TRANSFERS, coveredFromBlock: 995_001 })

      // One scanner step, rather than a log scan back to genesis.
      expect(mockedLogAssetTransfers).toHaveBeenCalledWith(
        provider,
        addressOnNetwork,
        995_001,
        1_000_000,
        false,
      )
    })

    it("rejects when both the Alchemy path and the log fallback fail", async () => {
      // The log fallback still rethrows, which is what lets callers like
      // ChainService manage their own retries.
      mockedBoarAssetTransfers.mockRejectedValue(new Error("bad capability"))
      const logsError = new Error("range too wide")
      mockedLogAssetTransfers.mockRejectedValueOnce(logsError)

      const helper = makeHelperWithProvider({
        supportsAlchemyMethods: true,
        getBlockNumber: jest.fn(async () => 100),
      } as unknown as Partial<SerialFallbackProvider>)

      await expect(
        helper.getAssetTransfers(createAddressOnNetwork(), 0, 50),
      ).rejects.toEqual(logsError)
    })

    it("rethrows log-scanning errors, unlogged, so callers can manage retries", async () => {
      const error = new Error("range too wide")
      mockedLogAssetTransfers.mockRejectedValueOnce(error)
      const warn = sandbox.stub(logger, "warn")
      const logError = sandbox.stub(logger, "error")

      const helper = makeHelperWithProvider({
        supportsAlchemyMethods: false,
        getBlockNumber: jest.fn(async () => 100),
      } as unknown as Partial<SerialFallbackProvider>)

      await expect(
        helper.getAssetTransfers(createAddressOnNetwork(), 0, 50),
      ).rejects.toEqual(error)
      expect(warn.called).toBe(false)
      expect(logError.called).toBe(false)
    })
  })

  describe("token transfer hashes", () => {
    const token = "0x00000000000000000000000000000000000000aa"

    it("asks an Alchemy-compatible endpoint for the token's transfers in across all history", async () => {
      mockedBoarAssetTransfers.mockResolvedValue({
        assetTransfers: [
          { txHash: "0x1" },
          { txHash: "0x1" },
          { txHash: "0x2" },
        ],
        nftTransfers: [],
      })
      const helper = makeHelperWithProvider({ supportsAlchemyMethods: true })
      const addressOnNetwork = createAddressOnNetwork()

      await expect(
        helper.getTokenTransferHashesViaAlchemy(addressOnNetwork, token),
      ).resolves.toEqual(["0x1", "0x2"])
      expect(mockedBoarAssetTransfers).toHaveBeenCalledWith(
        expect.anything(),
        addressOnNetwork,
        "incoming",
        0,
        undefined,
        "desc",
        100,
        [token],
      )
    })

    it("has no Alchemy answer when the lookup fails or isn't supported", async () => {
      sandbox.stub(logger, "warn")
      mockedBoarAssetTransfers.mockRejectedValue(new Error("403"))

      await expect(
        makeHelperWithProvider({
          supportsAlchemyMethods: true,
        }).getTokenTransferHashesViaAlchemy(createAddressOnNetwork(), token),
      ).resolves.toBeUndefined()
      await expect(
        makeHelperWithProvider({
          supportsAlchemyMethods: false,
        }).getTokenTransferHashesViaAlchemy(createAddressOnNetwork(), token),
      ).resolves.toBeUndefined()
    })

    it("searches the token's logs in a block range", async () => {
      mockedTokenTransferHashes.mockResolvedValue(["0x3"])
      const helper = makeHelperWithProvider({ supportsAlchemyMethods: false })
      const addressOnNetwork = createAddressOnNetwork()

      await expect(
        helper.getTokenTransferHashesInBlocks(addressOnNetwork, token, 10, 20),
      ).resolves.toEqual(["0x3"])
      expect(mockedTokenTransferHashes).toHaveBeenCalledWith(
        expect.anything(),
        addressOnNetwork,
        token,
        10,
        20,
      )
    })
  })
})
