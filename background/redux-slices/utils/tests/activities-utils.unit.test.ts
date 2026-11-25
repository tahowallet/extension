import { utils } from "ethers"
import { ETHEREUM } from "../../../constants"
import {
  createAnyEVMTransaction,
  createSmartContractAsset,
} from "../../../tests/factories"
import type {
  AssetTransfer,
  EnrichedAddressOnNetwork,
  EnrichedEVMTransaction,
} from "../../../services/enrichment"
import { encodeExecTransaction } from "../../../services/enrichment/safe"
import { getActivity, getActivityDetails } from "../activities-utils"

const EXECUTOR = "0x2222222222222222222222222222222222222222"
const SAFE = utils.getAddress("0x1111111111111111111111111111111111111111")
const RECIPIENT = "0x4444444444444444444444444444444444444444"
const ZERO = "0x0000000000000000000000000000000000000000"

const enrichedAddress = (address: string): EnrichedAddressOnNetwork => ({
  address,
  network: ETHEREUM,
  annotation: {
    timestamp: 0,
    hasCode: false,
    balance: {
      address,
      network: ETHEREUM,
      assetAmount: { asset: ETHEREUM.baseAsset, amount: 0n },
      dataSource: "local",
      retrievedAt: 0,
    },
  },
})

const safeOutflow: AssetTransfer = {
  type: "asset-transfer",
  timestamp: 0,
  blockTimestamp: undefined,
  sender: enrichedAddress(SAFE),
  recipient: enrichedAddress(RECIPIENT),
  assetAmount: {
    asset: createSmartContractAsset({ symbol: "MYST" }),
    amount: 1n,
    decimalAmount: 250,
    localizedDecimalAmount: "250",
  },
}

const transaction = (input: string): EnrichedEVMTransaction => ({
  ...createAnyEVMTransaction({
    network: ETHEREUM,
    from: EXECUTOR,
    to: SAFE,
    input,
  }),
  annotation: {
    type: "contract-interaction",
    timestamp: 0,
    blockTimestamp: undefined,
    contractInfo: enrichedAddress(SAFE),
    subannotations: [safeOutflow],
  },
})

const execTransaction = encodeExecTransaction(
  {
    to: RECIPIENT,
    value: 0n,
    data: "0x",
    operation: 0,
    safeTxGas: 0n,
    baseGas: 0n,
    gasPrice: 0n,
    gasToken: ZERO,
    refundReceiver: ZERO,
  },
  "0x",
)

describe("getActivityDetails", () => {
  it("lists a Safe's transfers when the transaction executes one", () => {
    const { safeBalanceChanges } = getActivityDetails(
      transaction(execTransaction),
    )
    expect(safeBalanceChanges?.address).toEqual(SAFE)
    expect(safeBalanceChanges?.transfers).toEqual([
      expect.objectContaining({
        direction: "out",
        assetSymbol: "MYST",
        localizedDecimalAmount: "250",
        counterparty: expect.objectContaining({ address: RECIPIENT }),
      }),
    ])
  })

  it("doesn't list a Safe otherwise", () => {
    expect(
      getActivityDetails(transaction("0xa9059cbb")).safeBalanceChanges,
    ).toBeUndefined()
  })

  it("lists transfers for the account viewing the activity", () => {
    const { balanceChanges } = getActivityDetails(
      transaction(execTransaction),
      RECIPIENT,
    )
    expect(balanceChanges.transfers).toEqual([
      expect.objectContaining({
        direction: "in",
        assetSymbol: "MYST",
        counterparty: expect.objectContaining({ address: SAFE }),
      }),
    ])
  })
})

describe("getActivity", () => {
  it("shows a transaction an account only received tokens in as that transfer", () => {
    const activity = getActivity(transaction("0x12345678"), RECIPIENT)

    expect(activity).toEqual(
      expect.objectContaining({
        type: "asset-transfer",
        assetSymbol: "MYST",
        value: "250",
        sender: { address: SAFE, name: undefined },
        recipient: { address: RECIPIENT },
      }),
    )
    expect(activity.otherTransferCount).toBeUndefined()
  })

  it("counts the account's other transfers in the transaction", () => {
    const tx = transaction("0x12345678")
    const activity = getActivity(
      {
        ...tx,
        annotation: tx.annotation && {
          ...tx.annotation,
          subannotations: [safeOutflow, safeOutflow, safeOutflow],
        },
      },
      RECIPIENT,
    )

    expect(activity.otherTransferCount).toEqual(2)
  })

  it("leaves a transaction the account sent as it is", () => {
    const activity = getActivity(transaction("0x12345678"), EXECUTOR)

    expect(activity.type).toEqual("contract-interaction")
    expect(activity.recipient.address).toEqual(SAFE)
  })

  it("leaves a transaction as it is without an account", () => {
    expect(getActivity(transaction("0x12345678")).type).toEqual(
      "contract-interaction",
    )
  })

  const untrusted: AssetTransfer = {
    ...safeOutflow,
    assetAmount: {
      ...safeOutflow.assetAmount,
      asset: createSmartContractAsset({ symbol: "SPAM" }),
    },
    untrustedAsset: true,
  }

  it("never shows an untrusted token's transfer, or counts it", () => {
    const tx = transaction("0x12345678")
    const activity = getActivity(
      {
        ...tx,
        annotation: tx.annotation && {
          ...tx.annotation,
          subannotations: [untrusted, safeOutflow, untrusted],
        },
      },
      RECIPIENT,
    )

    expect(activity.assetSymbol).toEqual("MYST")
    expect(activity.otherTransferCount).toBeUndefined()
  })

  it("shows an untrusted token's transfer call as the bare transaction", () => {
    const activity = getActivity(
      { ...transaction("0xa9059cbb"), annotation: untrusted },
      EXECUTOR,
    )

    expect(activity.type).toEqual("contract-interaction")
    expect(activity.assetSymbol).toEqual(ETHEREUM.baseAsset.symbol)
    expect(activity.recipient.address).toEqual(SAFE)
  })

  it("leaves untrusted tokens out of an activity's balance changes", () => {
    const tx = transaction(execTransaction)
    const { balanceChanges } = getActivityDetails(
      {
        ...tx,
        annotation: tx.annotation && {
          ...tx.annotation,
          subannotations: [untrusted],
        },
      },
      RECIPIENT,
    )

    expect(balanceChanges.transfers).toEqual([])
  })
})
