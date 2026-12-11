import { ETHEREUM } from "../../constants"
import type { Transaction } from "../../services/chain/db"
import { createAnyEVMTransaction } from "../../tests/factories"
import reducer, { initializeActivities } from "../activities"
import { getActivity } from "../utils/activities-utils"

const SENDER = "0x3333333333333333333333333333333333333333"
const RECEIVER = "0x1111111111111111111111111111111111111111"
const BYSTANDER = "0x5555555555555555555555555555555555555555"

describe("activities", () => {
  it("lists a pending transaction only for its sender and recipient", () => {
    const transaction = {
      ...createAnyEVMTransaction({
        network: ETHEREUM,
        from: SENDER,
        to: RECEIVER,
      }),
      blockHash: null,
      blockHeight: null,
    } as unknown as Transaction

    const { activities } = reducer(
      undefined,
      initializeActivities({
        unmined: [transaction],
        pages: [RECEIVER, BYSTANDER].map((address) => ({
          account: { address, network: ETHEREUM },
          activities: [],
        })),
      }),
    )

    expect(
      activities[RECEIVER]?.[ETHEREUM.chainID]?.map(({ hash }) => hash),
    ).toEqual([transaction.hash])
    expect(activities[BYSTANDER]?.[ETHEREUM.chainID]).toEqual([])
  })

  it("shows pending activity ahead of the first page, a page in all", () => {
    const mined = Array.from({ length: 25 }, (_, i) =>
      getActivity(
        createAnyEVMTransaction({
          network: ETHEREUM,
          from: RECEIVER,
          blockHeight: 100 - i,
          nonce: 50 - i,
        }),
        RECEIVER,
      ),
    )
    const pending = createAnyEVMTransaction({
      network: ETHEREUM,
      from: RECEIVER,
      blockHash: null,
      blockHeight: null,
      nonce: 51,
    }) as Transaction

    const { activities } = reducer(
      undefined,
      initializeActivities({
        unmined: [pending],
        pages: [
          {
            account: { address: RECEIVER, network: ETHEREUM },
            activities: mined,
          },
        ],
      }),
    )

    const list = activities[RECEIVER]?.[ETHEREUM.chainID] ?? []
    expect(list).toHaveLength(25)
    expect(list[0].hash).toEqual(pending.hash)
    expect(list[24].hash).toEqual(mined[23].hash)
  })

  it("keeps a dropped transaction in the list", () => {
    const dropped = {
      ...createAnyEVMTransaction({
        network: ETHEREUM,
        from: RECEIVER,
        blockHash: null,
        blockHeight: null,
      }),
      status: 0,
    } as unknown as Transaction

    const { activities } = reducer(
      undefined,
      initializeActivities({
        unmined: [dropped],
        pages: [
          { account: { address: RECEIVER, network: ETHEREUM }, activities: [] },
        ],
      }),
    )

    expect(activities[RECEIVER]?.[ETHEREUM.chainID]).toEqual([
      expect.objectContaining({ hash: dropped.hash, status: 0 }),
    ])
  })
})
