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
import { ERC20_TRANSFER_TOPIC } from "../../../lib/erc20-transfer-logs"
import {
  ACTIVITY_VERSION,
  type ActivitySubannotation,
  type StoredActivity,
  activityFromStored,
  buildStoredActivities,
  getActivity,
  getActivityDetails,
  getStoredActivityDetails,
  isShownActivity,
  transferFromStored,
} from "../activities-utils"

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

describe("buildStoredActivities", () => {
  const TOKEN = "0x5555555555555555555555555555555555555555"
  const pad = (address: string) => utils.hexZeroPad(address, 32)
  const transferLog = (from: string, to: string, amount: number) => ({
    contractAddress: TOKEN,
    data: utils.hexZeroPad(utils.hexlify(amount), 32),
    topics: [ERC20_TRANSFER_TOPIC, pad(from), pad(to)],
  })

  const mined = (overrides: Record<string, unknown> = {}) =>
    ({
      ...createAnyEVMTransaction({
        network: ETHEREUM,
        from: EXECUTOR,
        to: TOKEN,
        input: "0x12345678",
        blockHeight: 100,
      }),
      status: 1,
      gasUsed: 21000n,
      transactionIndex: 7,
      logs: [
        transferLog(EXECUTOR, RECIPIENT, 5),
        transferLog(RECIPIENT, EXECUTOR, 2),
      ],
      ...overrides,
    }) as unknown as EnrichedEVMTransaction

  it("stores each account's transfers in log order, at the transaction's position", () => {
    const [activity] = buildStoredActivities(mined(), [RECIPIENT], () => true)

    expect(activity).toEqual(
      expect.objectContaining({
        address: RECIPIENT,
        chainID: ETHEREUM.chainID,
        position: [100, 7],
        version: 0,
      }),
    )
    expect(activity.needsTransactionIndex).toBeUndefined()
    expect(activity.subannotations).toEqual([
      expect.objectContaining({
        account: RECIPIENT,
        direction: "in",
        amount: 5n,
        counterparty: EXECUTOR,
      }),
      expect.objectContaining({
        account: RECIPIENT,
        direction: "out",
        amount: 2n,
        counterparty: EXECUTOR,
      }),
    ])
  })

  it("marks a position whose transaction index isn't known yet", () => {
    const [activity] = buildStoredActivities(
      mined({ transactionIndex: undefined }),
      [RECIPIENT],
      () => true,
    )

    expect(activity.position).toEqual([100, -1])
    expect(activity.needsTransactionIndex).toEqual(1)
  })

  it("includes the transfers of a Safe the transaction executed", () => {
    const [activity] = buildStoredActivities(
      mined({
        to: SAFE,
        input: execTransaction,
        logs: [transferLog(SAFE, RECIPIENT, 3)],
      }),
      [EXECUTOR],
      () => true,
    )

    expect(activity.subannotations).toEqual([
      expect.objectContaining({
        account: SAFE.toLowerCase(),
        direction: "out",
        counterparty: RECIPIENT,
      }),
    ])
  })

  it("marks an enriched transaction's activity current", () => {
    const [activity] = buildStoredActivities(
      mined({ annotation: transaction("0x12345678").annotation }),
      [RECIPIENT],
      () => true,
    )

    expect(activity.version).toEqual(ACTIVITY_VERSION)
  })

  it("leaves out untrusted tokens' transfers", () => {
    const [activity] = buildStoredActivities(mined(), [RECIPIENT], () => false)

    expect(activity.subannotations).toEqual([])
  })

  it("stores nothing for a transaction that isn't mined", () => {
    expect(
      buildStoredActivities(
        mined({ blockHeight: null }),
        [RECIPIENT],
        () => true,
      ),
    ).toEqual([])
  })
})

describe("reading stored activities", () => {
  const TOKEN = "0x5555555555555555555555555555555555555555"
  const token = createSmartContractAsset({
    symbol: "MYST",
    decimals: 18,
    contractAddress: TOKEN,
    metadata: { verified: true },
  })
  const noNames = () => undefined

  const subannotation = (
    overrides: Partial<ActivitySubannotation> = {},
  ): ActivitySubannotation => ({
    type: "asset-transfer",
    account: RECIPIENT,
    direction: "in",
    contractAddress: TOKEN,
    amount: 2_500_000_000_000_000_000n,
    counterparty: EXECUTOR,
    ...overrides,
  })

  const stored = (overrides: Partial<StoredActivity> = {}): StoredActivity => ({
    address: RECIPIENT,
    chainID: ETHEREUM.chainID,
    hash: "0x1",
    position: [100, 2],
    version: ACTIVITY_VERSION,
    activity: getActivity(transaction("0x12345678"), RECIPIENT),
    subannotations: [subannotation()],
    ...overrides,
  })

  it("shows a token's details as the wallet knows them now", () => {
    expect(transferFromStored(subannotation(), [token], noNames)).toEqual(
      expect.objectContaining({
        assetSymbol: "MYST",
        localizedDecimalAmount: "2.5",
        fixedPointAmount: { amount: 2_500_000_000_000_000_000n, decimals: 18 },
      }),
    )
  })

  it("leaves out a token the wallet doesn't know or no longer trusts", () => {
    expect(transferFromStored(subannotation(), [], noNames)).toBeUndefined()
    expect(
      transferFromStored(
        subannotation(),
        [{ ...token, metadata: { verified: false } }],
        noNames,
      ),
    ).toBeUndefined()
  })

  it("hides an activity the account is in only through untrusted tokens", () => {
    const throughTransfer = stored()

    expect(isShownActivity(throughTransfer, () => true)).toBe(true)
    expect(isShownActivity(throughTransfer, () => false)).toBe(false)
    expect(
      isShownActivity(
        stored({
          address: EXECUTOR,
          activity: getActivity(transaction("0x12345678"), EXECUTOR),
        }),
        () => false,
      ),
    ).toBe(true)
  })

  it("names parties from names resolved since, and counts the other transfers", () => {
    const activity = activityFromStored(
      stored({
        subannotations: [
          subannotation(),
          subannotation(),
          subannotation({ contractAddress: EXECUTOR }),
        ],
      }),
      [token],
      (address) =>
        address === SAFE ? { name: "vault.eth", system: "ENS" } : undefined,
    )

    expect(activity.position).toEqual([100, 2])
    expect(activity.sender.name).toEqual("vault.eth")
    expect(activity.otherTransferCount).toEqual(1)
  })

  it("lists the account's and an executed Safe's transfers in its details", () => {
    const details = getStoredActivityDetails(
      transaction(execTransaction),
      stored({
        subannotations: [
          subannotation(),
          subannotation({ account: SAFE.toLowerCase(), direction: "out" }),
        ],
      }),
      [token],
      noNames,
    )

    expect(details.balanceChanges.transfers).toHaveLength(1)
    expect(details.safeBalanceChanges?.transfers).toEqual([
      expect.objectContaining({ direction: "out" }),
    ])
  })
})
