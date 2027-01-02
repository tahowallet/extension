import { ETHEREUM } from "../../../constants"
import type ChainService from "../../chain"
import type NameService from "../../name"
import { NAME_LOOKUP_TIMEOUT_MS, resolveAddressAnnotation } from "../addresses"

const SPENDER = "0x2222222222222222222222222222222222222222"

describe("resolveAddressAnnotation", () => {
  it("returns the rest of the annotation when the name lookup does not finish", async () => {
    const balance = {
      address: SPENDER,
      network: ETHEREUM,
      assetAmount: { asset: ETHEREUM.baseAsset, amount: 0n },
      dataSource: "local" as const,
      retrievedAt: 0,
    }
    const chainService = {
      providerForNetworkOrThrow: () => ({
        getCode: async () => "0x",
      }),
      getLatestBaseAccountBalance: async () => balance,
    } as unknown as ChainService
    // A resolver can send the lookup to a server that never answers.
    const nameService = {
      lookUpName: () => new Promise(() => {}),
    } as unknown as NameService

    const started = Date.now()
    const annotation = await resolveAddressAnnotation(
      chainService,
      nameService,
      { address: SPENDER, network: ETHEREUM },
    )

    expect(Date.now() - started).toBeLessThan(NAME_LOOKUP_TIMEOUT_MS + 1_000)
    expect(annotation).toMatchObject({
      balance,
      nameRecord: undefined,
      hasCode: false,
    })
  })
})
