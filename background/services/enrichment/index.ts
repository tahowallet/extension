import { normalizeHexAddress } from "@tallyho/hd-keyring"
import { AnyEVMTransaction, EVMNetwork } from "../../networks"
import {
  isSmartContractFungibleAsset,
  SmartContractFungibleAsset,
} from "../../assets"

import ChainService from "../chain"
import IndexingService from "../indexing"
import NameService from "../name"
import type { ServiceCreatorFunction, ServiceLifecycleEvents } from "../types"
import BaseService from "../base"
import {
  EnrichedEVMTransaction,
  EnrichedEVMTransactionSignatureRequest,
  SignTypedDataAnnotation,
  EnrichedSignTypedDataRequest,
  PartialTransactionRequestWithFrom,
} from "./types"
import { SignTypedDataRequest } from "../../utils/signing"
import {
  enrichEIP2612SignTypedDataRequest,
  getRelevantTransactionAddresses,
  isEIP2612TypedData,
} from "./utils"
import { ETHEREUM } from "../../constants"

import resolveTransactionAnnotation from "./transactions"
import simulateSignatureRequest from "./simulation"
import { parseSafeTxTypedData } from "./safe"
import annotateSafeTxSignTypedDataRequest from "./safe-annotation"

export type * from "./types"

interface Events extends ServiceLifecycleEvents {
  enrichedEVMTransaction: {
    transaction: EnrichedEVMTransaction
    forAccounts: string[]
  }
  enrichedEVMTransactionSignatureRequest: EnrichedEVMTransactionSignatureRequest
  enrichedSignTypedDataRequest: EnrichedSignTypedDataRequest
}

/**
 * EnrichmentService is a coordinator service responsible for deciding when to
 * look up metadata about an application-level transaction, event, or address,
 * and annotating those entities for display UI.
 *
 * EnrichmentService acts primarily as a coordinator of ChainService,
 * IndexingService, and NameService to build annotations. It will need to
 * retrieve function selector and contract source code itself, but should
 * always prefer to delegate to a lower-lever service when possible.
 */
export default class EnrichmentService extends BaseService<Events> {
  /**
   * Create a new EnrichmentService. The service isn't initialized until
   * startService() is called and resolved.
   * @param indexingService - Required for token metadata and currency
   * @param chainService - Required for chain interactions.
   * @param nameService - Required for name lookups.
   * @returns A new, initializing EnrichmentService
   */
  static create: ServiceCreatorFunction<
    Events,
    EnrichmentService,
    [Promise<ChainService>, Promise<IndexingService>, Promise<NameService>]
  > = async (chainService, indexingService, nameService) =>
    new this(await chainService, await indexingService, await nameService)

  private constructor(
    private chainService: ChainService,
    private indexingService: IndexingService,
    private nameService: NameService,
  ) {
    super({})
  }

  override async internalStartService(): Promise<void> {
    await super.internalStartService()

    await this.connectChainServiceEvents()
  }

  private async connectChainServiceEvents(): Promise<void> {
    this.chainService.emitter.on("transaction", async ({ transaction }) => {
      const accounts = await this.chainService.getAccountsToTrack()
      const enrichedTransaction = await this.enrichTransaction(transaction, 2)

      this.emitter.emit("enrichedEVMTransaction", {
        transaction: enrichedTransaction,
        forAccounts: getRelevantTransactionAddresses(
          enrichedTransaction,
          accounts,
          this.chainService.trustsToken(transaction.network),
        ),
      })
    })
  }

  async enrichTransactionSignature(
    network: EVMNetwork,
    transaction: PartialTransactionRequestWithFrom,
    desiredDecimals: number,
  ): Promise<EnrichedEVMTransactionSignatureRequest> {
    // When the provider supports eth_simulateV1, simulate first so the
    // resulting logs flow through the standard annotation pipeline and reverts
    // can be flagged. Undefined if unsupported/failed, which falls back to
    // calldata heuristics alone.
    const simulation = await simulateSignatureRequest(
      this.chainService,
      network,
      transaction,
    )

    const enrichedTxSignatureRequest = {
      ...transaction,
      network,
      annotation: await resolveTransactionAnnotation(
        this.chainService,
        this.indexingService,
        this.nameService,
        network,
        transaction,
        desiredDecimals,
        simulation,
      ),
    }

    this.emitter.emit(
      "enrichedEVMTransactionSignatureRequest",
      enrichedTxSignatureRequest,
    )

    return enrichedTxSignatureRequest
  }

  async enrichSignTypedDataRequest(
    signTypedDataRequest: SignTypedDataRequest,
  ): Promise<EnrichedSignTypedDataRequest> {
    let annotation: SignTypedDataAnnotation | undefined

    const { typedData, account } = signTypedDataRequest
    const safeTx = parseSafeTxTypedData(typedData)
    if (safeTx) {
      annotation = await annotateSafeTxSignTypedDataRequest(
        this.chainService,
        this.indexingService,
        this.nameService,
        account.network,
        safeTx,
        account.address,
      )
    } else if (isEIP2612TypedData(typedData)) {
      const assets = this.indexingService.getCachedAssets(ETHEREUM)
      const correspondingAsset = assets.find(
        (asset): asset is SmartContractFungibleAsset => {
          // Network base assets can carry a contract address of their own
          // without being tokens, so the narrowing this predicate promises
          // has to come from the asset's type rather than the field.
          if (
            typedData.domain.verifyingContract &&
            isSmartContractFungibleAsset(asset) &&
            asset.contractAddress
          ) {
            return (
              normalizeHexAddress(asset.contractAddress) ===
              normalizeHexAddress(typedData.domain.verifyingContract)
            )
          }
          return false
        },
      )
      annotation = await enrichEIP2612SignTypedDataRequest(
        typedData,
        this.nameService,
        correspondingAsset,
      )
    }

    const enrichedSignTypedDataRequest = {
      ...signTypedDataRequest,
      annotation,
    }

    this.emitter.emit(
      "enrichedSignTypedDataRequest",
      enrichedSignTypedDataRequest,
    )

    return enrichedSignTypedDataRequest
  }

  async enrichTransaction(
    transaction: AnyEVMTransaction,
    desiredDecimals: number,
  ): Promise<EnrichedEVMTransaction> {
    return {
      ...transaction,
      annotation: await resolveTransactionAnnotation(
        this.chainService,
        this.indexingService,
        this.nameService,
        transaction.network,
        transaction,
        desiredDecimals,
      ),
    }
  }
}
