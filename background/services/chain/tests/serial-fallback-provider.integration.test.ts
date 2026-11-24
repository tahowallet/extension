import { JsonRpcProvider } from "@ethersproject/providers"
import Sinon, * as sinon from "sinon"
import { waitFor } from "@testing-library/dom"
import { ETHEREUM } from "../../../constants"
import { wait } from "../../../lib/utils"
import SerialFallbackProvider from "../serial-fallback-provider"

const sandbox = sinon.createSandbox()

const callsFor = (stub: Sinon.SinonStub, method: string) =>
  stub.args.filter((args) => args[0] === method)

describe("Serial Fallback Provider", () => {
  let fallbackProvider: SerialFallbackProvider
  let genericSendStub: Sinon.SinonStub
  let boarSendStub: Sinon.SinonStub

  beforeEach(() => {
    const mockGenericProvider = new JsonRpcProvider("fake-rpc-url")
    const mockBoarProvider = new JsonRpcProvider("fake-boar-url")
    genericSendStub = sandbox
      .stub(mockGenericProvider, "send")
      .callsFake(async () => "success")
    boarSendStub = sandbox
      .stub(mockBoarProvider, "send")
      .callsFake(async () => "success")
    // The creator order mirrors what `endpointConfigsForChain` builds in
    // production: the Taho-managed (Boar) endpoint leads the serial walk and
    // the stored endpoints sit behind it as fallbacks.
    fallbackProvider = new SerialFallbackProvider(ETHEREUM.chainID, [
      {
        kind: "managed",
        createTransport: () => mockBoarProvider,
      },
      {
        kind: "standard",
        createTransport: () => mockGenericProvider,
      },
    ])
  })

  afterEach(() => {
    sandbox.restore()
  })

  describe("send", () => {
    it("should not call any providers when called with eth_chainId", async () => {
      await fallbackProvider.send("eth_chainId", [])
      expect(boarSendStub.called).toBe(false)
      expect(genericSendStub.called).toBe(false)
    })

    it("should route standard methods to the Taho-managed provider first", async () => {
      boarSendStub.withArgs("eth_getBalance").resolves("boar-balance")

      await expect(
        fallbackProvider.send("eth_getBalance", ["0xDeadBeef", "latest"]),
      ).resolves.toEqual("boar-balance")

      expect(callsFor(boarSendStub, "eth_getBalance").length).toEqual(1)
      expect(callsFor(genericSendStub, "eth_getBalance").length).toEqual(0)
    })

    describe("should use the boar provider for alchemy specific methods", () => {
      it("alchemy_getTokenBalances", async () => {
        await fallbackProvider.send("alchemy_getTokenBalances", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("alchemy_getAssetTransfers", async () => {
        await fallbackProvider.send("alchemy_getAssetTransfers", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("alchemy_getTokenMetadata", async () => {
        await fallbackProvider.send("alchemy_getTokenMetadata", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("alchemy_pendingTransactions", async () => {
        await fallbackProvider.send("alchemy_pendingTransactions", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("eth_subscribe", async () => {
        await fallbackProvider.send("eth_subscribe", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("eth_estimateGas", async () => {
        await fallbackProvider.send("eth_estimateGas", [])
        expect(boarSendStub.called).toBe(true)
      })
      it("eth_simulateV1", async () => {
        await fallbackProvider.send("eth_simulateV1", [])
        expect(boarSendStub.called).toBe(true)
      })
    })

    it.each(["eth_getLogs", "eth_sendRawTransaction", "eth_estimateGas"])(
      "should fall back to the standard endpoints when Boar answers 403 to %s",
      async (method) => {
        boarSendStub
          .withArgs(method)
          .throws(Object.assign(new Error("bad response"), { status: 403 }))

        await expect(fallbackProvider.send(method, [])).resolves.toEqual(
          "success",
        )

        // Boar isn't asked again when the standard pool walks.
        expect(callsFor(boarSendStub, method).length).toEqual(1)
        expect(callsFor(genericSendStub, method).length).toEqual(1)
      },
    )

    it.each([401, 403])(
      "should fail over to the next provider on an auth-shaped %i",
      async (status) => {
        // A revoked or placeholder key on the Taho-managed endpoint answers
        // 401/403; that says nothing about the request, so the stored
        // endpoints behind it must still serve the call.
        boarSendStub
          .withArgs("eth_getBalance")
          .throws(Object.assign(new Error("bad response"), { status }))

        await expect(
          fallbackProvider.send("eth_getBalance", ["0xDeadBeef", "latest"]),
        ).resolves.toEqual("success")

        // No same-provider retries: one rejected attempt, then failover.
        expect(callsFor(boarSendStub, "eth_getBalance").length).toEqual(1)
        expect(callsFor(genericSendStub, "eth_getBalance").length).toEqual(1)
      },
    )

    it("should reject an auth-shaped 4xx once the walk is exhausted", async () => {
      const error = Object.assign(new Error("bad response"), { status: 403 })
      boarSendStub.withArgs("eth_getBalance").throws(error)
      genericSendStub.withArgs("eth_getBalance").throws(error)

      await expect(
        fallbackProvider.send("eth_getBalance", ["0xDeadBeef", "latest"]),
      ).rejects.toEqual(error)

      // Each provider is tried once; the 4xx is not retried in place.
      expect(callsFor(boarSendStub, "eth_getBalance").length).toEqual(1)
      expect(callsFor(genericSendStub, "eth_getBalance").length).toEqual(1)
    })

    it.each([400, 404, 422])(
      "should reject a %i immediately without trying other providers",
      async (status) => {
        // A genuinely invalid request is invalid everywhere; fanning it out
        // across every configured endpoint would only multiply a guaranteed
        // rejection.
        const error = Object.assign(new Error("bad response"), { status })
        boarSendStub.withArgs("eth_getBalance").throws(error)

        await expect(
          fallbackProvider.send("eth_getBalance", ["0xDeadBeef", "latest"]),
        ).rejects.toEqual(error)

        expect(callsFor(boarSendStub, "eth_getBalance").length).toEqual(1)
        expect(callsFor(genericSendStub, "eth_getBalance").length).toEqual(0)
      },
    )

    it("should try again if there is a bad response", async () => {
      boarSendStub.onCall(0).throws("bad response")
      boarSendStub.onCall(1).returns(ETHEREUM.chainID)
      boarSendStub.onCall(2).returns("success")

      await waitFor(() => expect(boarSendStub.called).toEqual(true))

      await expect(
        fallbackProvider.send("eth_getBalance", []),
      ).resolves.toEqual("success")

      // eth_chainId is called once in the constructor
      expect(genericSendStub.callCount).toEqual(1)
      expect(boarSendStub.callCount).toEqual(3)
    })

    it("should try again if there is a missing response", async () => {
      boarSendStub.onCall(0).throws("missing response")
      boarSendStub.onCall(1).returns(ETHEREUM.chainID)
      boarSendStub.onCall(2).returns("success")

      await waitFor(() => expect(boarSendStub.called).toEqual(true))

      await expect(
        fallbackProvider.send("eth_getBalance", []),
      ).resolves.toEqual("success")

      // eth_chainId is called once in the constructor
      expect(genericSendStub.callCount).toEqual(1)
      expect(boarSendStub.callCount).toEqual(3)
    })

    it("should try again if provider is rate limited", async () => {
      boarSendStub.onCall(0).throws("we can't execute this request")
      boarSendStub.onCall(1).returns(ETHEREUM.chainID)
      boarSendStub.onCall(2).returns("success")

      await waitFor(() => expect(boarSendStub.called).toEqual(true))

      await expect(
        fallbackProvider.send("eth_getBalance", []),
      ).resolves.toEqual("success")

      // eth_chainId is called once in the constructor
      expect(genericSendStub.callCount).toEqual(1)
      expect(boarSendStub.callCount).toEqual(3)
    })

    it("should switch to next provider after three bad responses", async () => {
      boarSendStub.throws("bad result from backend")
      genericSendStub.onCall(0).returns(ETHEREUM.chainID)
      genericSendStub.onCall(1).returns("success")

      await waitFor(() => expect(boarSendStub.called).toEqual(true))

      await expect(
        fallbackProvider.send("eth_getBalance", []),
      ).resolves.toEqual("success")

      expect(callsFor(boarSendStub, "eth_getBalance").length).toEqual(4)
      // 1 try of eth_getBalance on the stored endpoint behind Boar
      expect(callsFor(genericSendStub, "eth_getBalance").length).toEqual(1)
    })

    it("should eventually throw if all providers fail", async () => {
      const error = new Error("bad response")
      genericSendStub.throws(error)
      boarSendStub.throws(error)
      await expect(fallbackProvider.send("eth_getBalance", [])).rejects.toEqual(
        error,
      )
      expect(boarSendStub.called).toEqual(true)
      expect(genericSendStub.called).toEqual(true)
    })

    it("should cache and return cached result for eth_getCode", async () => {
      boarSendStub.returns(true)
      const result = await fallbackProvider.send("eth_getCode", [
        "0xDeadBeef",
        "latest",
      ])

      expect(result).toEqual(true)
      expect(boarSendStub.callCount).toEqual(1)

      const result2 = await fallbackProvider.send("eth_getCode", [
        "0xDeadBeef",
        "latest",
      ])
      expect(result2).toEqual(true)
      expect(boarSendStub.callCount).toEqual(1)
    })

    it("should cache and return cached result for eth_getBalance", async () => {
      boarSendStub.returns(123)
      const result = await fallbackProvider.send("eth_getBalance", [
        "0xDeadBeef",
        "latest",
      ])

      expect(result).toEqual(123)
      expect(boarSendStub.callCount).toEqual(1)

      const result2 = await fallbackProvider.send("eth_getBalance", [
        "0xDeadBeef",
        "latest",
      ])
      expect(result2).toEqual(123)
      expect(boarSendStub.callCount).toEqual(1)
    })

    it("should not cache results for eth_getBalance for longer than 1 second", async () => {
      boarSendStub.returns(123)
      const result = await fallbackProvider.send("eth_getBalance", [
        "0xDeadBeef",
        "latest",
      ])

      expect(result).toEqual(123)
      const callCountAfterOneCall = boarSendStub.callCount

      await wait(1_500)

      const result2 = await fallbackProvider.send("eth_getBalance", [
        "0xDeadBeef",
        "latest",
      ])
      expect(result2).toEqual(123)
      expect(boarSendStub.callCount).toBeGreaterThan(callCountAfterOneCall)
    })

    it("should increment the currentProviderIndex when failing over", async () => {
      boarSendStub.throws("bad response")
      genericSendStub.onCall(0).returns(ETHEREUM.chainID)
      genericSendStub.onCall(1).returns("success")

      // Accessing private property
      // oxlint-disable-next-line typescript/no-explicit-any
      expect((fallbackProvider as any).currentProviderIndex).toEqual(0)

      await waitFor(() => expect(boarSendStub.called).toEqual(true))

      await expect(
        fallbackProvider.send("eth_getBalance", []),
      ).resolves.toEqual("success")

      // With Boar leading the walk, a failover leaves the provider on the
      // stored endpoint behind it; the periodic primary reconnect is what
      // eventually walks traffic back to index 0.
      // Accessing private property
      // oxlint-disable-next-line typescript/no-explicit-any
      expect((fallbackProvider as any).currentProviderIndex).toEqual(1)
    })
  })

  describe("supportsEthSimulateV1", () => {
    const simulateCalls = () => callsFor(boarSendStub, "eth_simulateV1")

    it("should report support and memoize a successful probe", async () => {
      boarSendStub.callsFake(async () => [])

      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(true)
      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(true)
      expect(simulateCalls()).toHaveLength(1)
    })

    it("should share one probe between concurrent callers", async () => {
      boarSendStub.callsFake(async () => [])

      const results = await Promise.all([
        fallbackProvider.supportsEthSimulateV1(),
        fallbackProvider.supportsEthSimulateV1(),
      ])

      expect(results).toEqual([true, true])
      expect(simulateCalls()).toHaveLength(1)
    })

    it("should cache a method-not-found response as unsupported", async () => {
      // Shaped like the SERVER_ERROR ethers raises for a JSON-RPC error.
      // Neither Boar nor the endpoints it falls back to serve it.
      ;[boarSendStub, genericSendStub].forEach((stub) =>
        stub.callsFake(async () => {
          throw Object.assign(
            new Error(
              'processing response error (body="{\\"jsonrpc\\":\\"2.0\\",\\"id\\":42,\\"error\\":{\\"code\\":-32601,\\"message\\":\\"the method eth_simulateV1 does not exist/is not available\\"}}", code=SERVER_ERROR)',
            ),
            { code: "SERVER_ERROR" },
          )
        }),
      )

      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(false)
      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(false)
      expect(simulateCalls()).toHaveLength(1)
    })

    it("should re-probe an inconclusive error only after a cooldown", async () => {
      const clock = sandbox.useFakeTimers({
        now: Date.now(),
        toFake: ["Date"],
      })
      boarSendStub
        .onFirstCall()
        .callsFake(async () => {
          throw new Error("something unexpected")
        })
        .onSecondCall()
        .callsFake(async () => [])
      genericSendStub.callsFake(async () => {
        throw new Error("something unexpected")
      })

      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(false)
      // Within the cooldown: answered without another request.
      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(false)
      expect(simulateCalls()).toHaveLength(1)

      clock.tick(61_000)
      expect(await fallbackProvider.supportsEthSimulateV1()).toBe(true)
      expect(simulateCalls()).toHaveLength(2)
    })
  })
})

describe("Serial Fallback Provider on endpoints without eth_getLogs", () => {
  // The error Rootstock's public nodes return for any log query, shaped like
  // the SERVER_ERROR Ethers raises for a JSON-RPC error.
  const rootstockError = () =>
    Object.assign(new Error("processing response error"), {
      code: "SERVER_ERROR",
      body: '{"jsonrpc":"2.0","id":42,"error":{"code":-32601,"message":"the method eth_getLogs does not exist/is not available"}}',
      error: Object.assign(
        new Error("the method eth_getLogs does not exist/is not available"),
        { code: -32601 },
      ),
    })
  const filter = [{ fromBlock: "0x8f2b1d", toBlock: "0x8f3ea5" }]

  afterEach(() => sandbox.restore())

  // Two endpoints, as Rootstock has, each answering `eth_getLogs` per
  // `answers` and anything else with "success".
  const providerWith = (...answers: (() => Promise<unknown>)[]) => {
    const stubs = answers.map((answer) => {
      const transport = new JsonRpcProvider("fake-rpc-url")
      const stub = sandbox
        .stub(transport, "send")
        .callsFake(async (method: string) =>
          method === "eth_getLogs" ? answer() : "success",
        )
      return { transport, stub }
    })
    const provider = new SerialFallbackProvider(
      "30",
      stubs.map(({ transport }) => ({
        kind: "standard" as const,
        createTransport: () => transport,
      })),
    )
    return { provider, stubs: stubs.map(({ stub }) => stub) }
  }

  it("refuses eth_getLogs everywhere once every endpoint has refused it", async () => {
    const { provider, stubs } = providerWith(
      async () => Promise.reject(rootstockError()),
      async () => Promise.reject(rootstockError()),
    )
    expect(provider.refusesEverywhere("eth_getLogs")).toBe(false)

    const failure = await provider.send("eth_getLogs", filter).then(
      () => undefined,
      (error: unknown) => error,
    )

    expect(failure).toMatchObject({ message: "processing response error" })
    expect(stubs.map((stub) => callsFor(stub, "eth_getLogs").length)).toEqual([
      1, 1,
    ])
    expect(provider.refusesEverywhere("eth_getLogs")).toBe(true)
    expect(provider.refusesEverywhere("eth_getBalance")).toBe(false)
    // Neither endpoint is at fault, so other methods carry on.
    expect(provider.canServeNow("eth_getBalance")).toBe(true)
    provider.destroy()
  })

  it("doesn't refuse eth_getLogs while another endpoint serves it", async () => {
    const { provider } = providerWith(
      async () => Promise.reject(rootstockError()),
      async () => [],
    )

    expect(await provider.send("eth_getLogs", filter)).toEqual([])

    expect(provider.refusesEverywhere("eth_getLogs")).toBe(false)
    provider.destroy()
  })
})
