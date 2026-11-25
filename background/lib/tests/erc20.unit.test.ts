import { BigNumber, ethers, utils } from "ethers"

import logger from "../logger"
import {
  getTokenBalances,
  parseLogsForERC20Transfers,
  transactionParticipants,
  mentionsAddress,
} from "../erc20"
import type { AnyEVMTransaction } from "../../networks"
import {
  createAddressOnNetwork,
  createAnyEVMTransaction,
} from "../../tests/factories"
import {
  ACCOUNT,
  COLLECTION,
  OTHER,
  TRANSFER_IN,
} from "./fixtures/erc721/transfer-logs"

const amountData = utils.hexZeroPad(BigNumber.from(7).toHexString(), 32)

describe("parseLogsForERC20Transfers", () => {
  it("parses a three-topic Transfer log", () => {
    expect(
      parseLogsForERC20Transfers([
        {
          contractAddress: COLLECTION,
          data: amountData,
          topics: TRANSFER_IN.topics.slice(0, 3),
        },
      ]),
    ).toEqual([
      {
        contractAddress: COLLECTION,
        amount: 7n,
        senderAddress: utils.getAddress(OTHER),
        recipientAddress: utils.getAddress(ACCOUNT),
      },
    ])
  })

  it("ignores an ERC-721 Transfer log", () => {
    expect(
      parseLogsForERC20Transfers([
        {
          contractAddress: COLLECTION,
          data: TRANSFER_IN.data,
          topics: TRANSFER_IN.topics,
        },
      ]),
    ).toEqual([])
  })

  it("ignores a four-topic Transfer log even when it carries data", () => {
    // Decoding would otherwise read the data as an amount and the token ID
    // topic as nothing.
    expect(
      parseLogsForERC20Transfers([
        {
          contractAddress: COLLECTION,
          data: amountData,
          topics: TRANSFER_IN.topics,
        },
      ]),
    ).toEqual([])
  })
})

describe("getTokenBalances", () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("logs each balance lookup at debug level", async () => {
    const info = jest.spyOn(logger, "info").mockImplementation(() => {})
    const debug = jest.spyOn(logger, "debug").mockImplementation(() => {})

    await getTokenBalances(
      createAddressOnNetwork(),
      [],
      new ethers.providers.StaticJsonRpcProvider("http://127.0.0.1:1", 1),
    )

    expect(debug).toHaveBeenCalledWith(
      "Looking up balances for",
      0,
      "tokens in",
      0,
      "batches on chain",
      "1",
    )
    expect(info).not.toHaveBeenCalled()
  })
})

describe("transactionParticipants", () => {
  const SENDER = "0x3333333333333333333333333333333333333333"
  const transaction = {
    ...createAnyEVMTransaction({ from: SENDER, to: COLLECTION }),
    logs: [
      {
        contractAddress: COLLECTION,
        data: amountData,
        topics: TRANSFER_IN.topics.slice(0, 3),
      },
    ],
  } as AnyEVMTransaction

  it("includes the sender, recipient, and both sides of each trusted token transfer", () => {
    const participants = transactionParticipants(transaction, () => true)

    expect([...participants].sort()).toEqual(
      [SENDER, COLLECTION, OTHER, ACCOUNT]
        .map((address) => address.toLowerCase())
        .sort(),
    )
  })

  it("leaves out untrusted tokens' transfers", () => {
    const participants = transactionParticipants(transaction, () => false)

    expect([...participants].sort()).toEqual(
      [SENDER, COLLECTION].map((address) => address.toLowerCase()).sort(),
    )
  })
})

describe("mentionsAddress", () => {
  const transaction = {
    ...createAnyEVMTransaction({
      from: "0x3333333333333333333333333333333333333333",
      to: COLLECTION,
    }),
    logs: [
      {
        contractAddress: COLLECTION,
        data: amountData,
        topics: TRANSFER_IN.topics.slice(0, 3),
      },
    ],
  } as AnyEVMTransaction

  it("finds an address in the sender, recipient or log topics", () => {
    expect(
      mentionsAddress(
        transaction,
        "0x3333333333333333333333333333333333333333",
      ),
    ).toBe(true)
    expect(mentionsAddress(transaction, ACCOUNT)).toBe(true)
    expect(
      mentionsAddress(
        transaction,
        "0x9999999999999999999999999999999999999999",
      ),
    ).toBe(false)
  })
})
