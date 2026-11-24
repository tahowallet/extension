import { BigNumber, utils } from "ethers"
import { ETHEREUM } from "../../constants"
import { ERC20_TRANSFER_TOPIC } from "../../lib/erc20-transfer-logs"
import type { Transaction } from "../../services/chain/db"
import { createAnyEVMTransaction } from "../../tests/factories"
import reducer, { initializeActivities } from "../activities"

const SENDER = "0x3333333333333333333333333333333333333333"
const TOKEN = "0x4444444444444444444444444444444444444444"
const RECEIVER = "0x1111111111111111111111111111111111111111"
const BYSTANDER = "0x5555555555555555555555555555555555555555"

const pad = (address: string) => utils.hexZeroPad(address, 32)

describe("activities", () => {
  it("lists a transaction for an account that only received tokens in it", () => {
    const transaction = {
      ...createAnyEVMTransaction({
        network: ETHEREUM,
        from: SENDER,
        to: TOKEN,
      }),
      logs: [
        {
          contractAddress: TOKEN,
          data: utils.hexZeroPad(BigNumber.from(7).toHexString(), 32),
          topics: [ERC20_TRANSFER_TOPIC, pad(SENDER), pad(RECEIVER)],
        },
      ],
    } as unknown as Transaction

    const { activities } = reducer(
      undefined,
      initializeActivities({
        transactions: [transaction],
        accounts: [RECEIVER, BYSTANDER].map((address) => ({
          address,
          network: ETHEREUM,
        })),
      }),
    )

    expect(
      activities[RECEIVER]?.[ETHEREUM.chainID]?.map(({ hash }) => hash),
    ).toEqual([transaction.hash])
    expect(activities[BYSTANDER]).toBeUndefined()
  })
})
