import { ETHEREUM } from "../../constants"
import type { Transaction } from "../../services/chain/db"
import { createAnyEVMTransaction } from "../../tests/factories"
import reducer, { initializeActivities } from "../activities"

const SENDER = "0x3333333333333333333333333333333333333333"
const TOKEN = "0x4444444444444444444444444444444444444444"
const RECEIVER = "0x1111111111111111111111111111111111111111"
const BYSTANDER = "0x5555555555555555555555555555555555555555"

describe("activities", () => {
  it("lists a transaction only for the accounts it's activity for", () => {
    const transaction = createAnyEVMTransaction({
      network: ETHEREUM,
      from: SENDER,
      to: TOKEN,
    }) as unknown as Transaction

    const { activities } = reducer(
      undefined,
      initializeActivities({
        transactions: [{ transaction, forAccounts: [RECEIVER] }],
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
