// Disable parameter reassign rule to be able to modify the activities object freely
// that way we can avoid nested object iteration and we can initialize object fields
/* oxlint-disable no-param-reassign */

import { createSlice } from "@reduxjs/toolkit"
import type { AddressOnNetwork } from "../accounts"
import {
  normalizeAddressOnNetwork,
  normalizeEVMAddress,
  sameEVMAddress,
} from "../lib/utils"
import { Transaction } from "../services/chain/db"
import type { EnrichedEVMTransaction } from "../services/enrichment"
import type { HexString } from "../types"
import { createBackgroundAsyncThunk } from "./utils"
import { chainIsDroppedBy, setEVMNetworks } from "./utils/network-list"
import {
  ACTIVITY_PAGE_SIZE,
  sortActivities,
  getActivity,
  INFINITE_VALUE,
} from "./utils/activities-utils"
import type {
  Activity,
  ActivityCursor,
  ActivityDetail,
  ActivityDetails,
} from "./utils/activities-utils"

export type { Activity, ActivityCursor, ActivityDetail, ActivityDetails }
export { INFINITE_VALUE }
export type Activities = {
  [address: string]: {
    [chainID: string]: Activity[]
  }
}

type ActivitiesState = {
  activities: Activities
}

const cleanActivitiesArray = (activitiesArray: Activity[] = []) => {
  activitiesArray.sort(sortActivities)
  activitiesArray.splice(ACTIVITY_PAGE_SIZE)
}

/** The first page of each account's activity, with its unmined ones. */
export type ActivityPages = {
  pages: { account: AddressOnNetwork; activities: Activity[] }[]
  unmined: Transaction[]
}

const setFirstPages = (
  activities: Activities,
  { pages, unmined }: ActivityPages,
) => {
  pages.forEach(({ account, activities: page }) => {
    const { address, network } = normalizeAddressOnNetwork(account)
    const unminedActivities = unmined
      .filter(
        (transaction) =>
          transaction.network.chainID === network.chainID &&
          (sameEVMAddress(transaction.from, address) ||
            sameEVMAddress(transaction.to, address)),
      )
      .map((transaction) => getActivity(transaction, address))

    activities[address] ??= {}
    activities[address][network.chainID] = [...unminedActivities, ...page]
    cleanActivitiesArray(activities[address][network.chainID])
  })
}

const addActivityToState =
  (activities: Activities) =>
  (
    address: string,
    chainID: string,
    transaction: Transaction | EnrichedEVMTransaction,
  ) => {
    const normalizedAddress = normalizeEVMAddress(address)
    const activity = getActivity(transaction, normalizedAddress)

    activities[normalizedAddress] ??= {}
    activities[normalizedAddress][chainID] ??= []

    const exisistingIndex = activities[normalizedAddress][chainID].findIndex(
      (tx) => tx.hash === transaction.hash,
    )

    if (exisistingIndex !== -1) {
      activities[normalizedAddress][chainID][exisistingIndex] = activity
    } else {
      activities[normalizedAddress][chainID].push(activity)
    }
  }

const initialState: ActivitiesState = {
  activities: {},
}

const activitiesSlice = createSlice({
  name: "activities",
  initialState,
  reducers: {
    /** Replaces every account's activity with its first page. */
    initializeActivities: (
      immerState,
      { payload }: { payload: ActivityPages },
    ) => {
      const activities: Activities = {}
      setFirstPages(activities, payload)
      immerState.activities = activities
    },
    initializeActivitiesForAccount: (
      immerState,
      { payload }: { payload: ActivityPages },
    ) => {
      setFirstPages(immerState.activities, payload)
    },
    removeActivities: (
      immerState,
      { payload: address }: { payload: HexString },
    ) => {
      immerState.activities[address] = {}
    },
    addActivity: (
      immerState,
      {
        payload: { transaction, forAccounts },
      }: {
        payload: {
          transaction: EnrichedEVMTransaction
          forAccounts: string[]
        }
      },
    ) => {
      const { chainID } = transaction.network
      forAccounts.forEach((address) => {
        addActivityToState(immerState.activities)(address, chainID, transaction)
        cleanActivitiesArray(
          immerState.activities[normalizeEVMAddress(address)]?.[chainID],
        )
      })
    },
  },
  extraReducers: (builder) => {
    // Drops activity on chains that have left the network list.
    builder.addCase(setEVMNetworks, (immerState, { payload }) => {
      const isDropped = chainIsDroppedBy(payload)
      Object.values(immerState.activities).forEach((activitiesByChain) => {
        Object.keys(activitiesByChain)
          .filter(isDropped)
          .forEach((chainID) => {
            delete activitiesByChain[chainID]
          })
      })
    })
  },
})

export const {
  initializeActivities,
  addActivity,
  removeActivities,
  initializeActivitiesForAccount,
} = activitiesSlice.actions

export default activitiesSlice.reducer

/** A page of an account's activity below `before`. */
export const fetchActivityPage = createBackgroundAsyncThunk(
  "activities/fetchActivityPage",
  async (
    {
      addressOnNetwork,
      before,
    }: { addressOnNetwork: AddressOnNetwork; before: ActivityCursor },
    { extra: { main } },
  ) => main.getActivityPage(addressOnNetwork, before),
)

export const fetchSelectedActivityDetails = createBackgroundAsyncThunk(
  "activities/fetchSelectedActivityDetails",
  async (activityHash: string, { extra: { main } }) =>
    main.getActivityDetails(activityHash),
)
