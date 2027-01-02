import type { AddressOnNetwork } from "../../accounts"

import ChainService from "../chain"
import NameService from "../name"
import { wait } from "../../lib/utils"

import type {
  AddressOnNetworkAnnotation,
  EnrichedAddressOnNetwork,
} from "./types"

// TODO look up whether contracts are verified on EtherScan
// TODO ABIs

/**
 * How long a transaction prompt waits for the name of an address it shows.
 * The address's owner controls how long the lookup takes (an ENS resolver can
 * send it to their own server), so a slow name must not hold up the rest of
 * the transaction's annotation.
 */
export const NAME_LOOKUP_TIMEOUT_MS = 2_000

export async function resolveAddressAnnotation(
  chainService: ChainService,
  nameService: NameService,
  addressOnNetwork: AddressOnNetwork,
): Promise<AddressOnNetworkAnnotation> {
  const { address, network } = addressOnNetwork
  const provider = chainService.providerForNetworkOrThrow(network)
  const [codeHex, balance, nameRecord] = await Promise.all([
    provider.getCode(address),
    chainService.getLatestBaseAccountBalance(addressOnNetwork),
    Promise.race([
      nameService.lookUpName(addressOnNetwork),
      wait(NAME_LOOKUP_TIMEOUT_MS).then(() => undefined),
    ]),
  ])
  return {
    balance,
    nameRecord,
    hasCode: codeHex !== "0x",
    timestamp: Date.now(),
  }
}

export async function enrichAddressOnNetwork(
  chainService: ChainService,
  nameService: NameService,
  addressOnNetwork: AddressOnNetwork,
): Promise<EnrichedAddressOnNetwork> {
  return {
    ...addressOnNetwork,
    annotation: await resolveAddressAnnotation(
      chainService,
      nameService,
      addressOnNetwork,
    ),
  }
}
