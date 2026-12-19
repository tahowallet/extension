import { useCallback, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import type { HexString } from "@tallyho/tally-background/types"
import type { AddressOnNetwork } from "@tallyho/tally-background/accounts"
import {
  Activity,
  ActivityCursor,
  INFINITE_VALUE,
  fetchActivityPage,
} from "@tallyho/tally-background/redux-slices/activities"
import { ACTIVITY_PAGE_SIZE } from "@tallyho/tally-background/redux-slices/utils/activities-utils"
import { useBackgroundDispatch } from "./redux-hooks"
import { sameEVMAddress } from "@tallyho/tally-background/lib/utils"
import { useTranslation } from "react-i18next"
import { TransactionAnnotation } from "@tallyho/tally-background/services/enrichment"

function isReceiveActivity(
  activity: Activity,
  activityInitiatorAddress: string,
): boolean {
  return (
    activity.type === "asset-transfer" &&
    sameEVMAddress(activity.recipient?.address, activityInitiatorAddress)
  )
}

// The asset-transfer activity type splits into send and receive actions.
// Therefore, we exclude it from the activity icon types and add more precise types for it.
export type ActivityIconType =
  | Exclude<TransactionAnnotation["type"], "asset-transfer">
  | "asset-transfer-receive"
  | "asset-transfer-send"

type ActivityViewDetails = {
  icon: ActivityIconType
  label: string
  recipient: {
    address?: HexString
    name?: string
  }
  assetLogoURL?: string
  assetSymbol: string
  assetValue: string
}

export default function useActivityViewDetails(
  activity: Activity,
  activityInitiatorAddress: string,
): ActivityViewDetails {
  const { t } = useTranslation("translation", {
    keyPrefix: "wallet.activities",
  })
  const baseDetails = {
    recipient: activity.recipient,
    assetLogoURL: activity.assetLogoUrl,
    assetSymbol: activity.assetSymbol,
    assetValue: activity.value,
  }
  switch (activity.type) {
    case "asset-transfer":
      return {
        ...baseDetails,
        label: isReceiveActivity(activity, activityInitiatorAddress)
          ? t("tokenReceived")
          : t("tokenSent"),
        icon: isReceiveActivity(activity, activityInitiatorAddress)
          ? "asset-transfer-receive"
          : "asset-transfer-send",
      }
    case "asset-approval":
      return {
        ...baseDetails,
        label: t("tokenApproved"),
        icon: "asset-approval",
        assetValue:
          activity.value === INFINITE_VALUE
            ? t("infiniteApproval")
            : activity.value,
      }
    case "asset-swap":
      return {
        ...baseDetails,
        icon: "asset-swap",
        label: t("tokenSwapped"),
      }
    case "contract-deployment":
    case "contract-interaction":
    default:
      return {
        ...baseDetails,
        icon: "contract-interaction",
        label: t("contractInteraction"),
      }
  }
}

const cursorOf = ({ position, hash }: Activity): ActivityCursor | undefined =>
  position === undefined ? undefined : { position, hash }

/** Pages of activity older than what the store holds, one per `loadMore`. */
export function useOlderActivities(
  addressOnNetwork: AddressOnNetwork | undefined,
  activities: Activity[],
): { olderActivities: Activity[]; hasMore: boolean; loadMore: () => void } {
  const dispatch = useBackgroundDispatch()
  const [requested, setRequested] = useState(false)

  const mined = activities.filter(({ position }) => position !== undefined)
  const oldest = mined.at(-1)
  const cursor = oldest && cursorOf(oldest)
  const canPage =
    addressOnNetwork !== undefined &&
    cursor !== undefined &&
    mined.length >= ACTIVITY_PAGE_SIZE

  const query = useInfiniteQuery({
    queryKey: [
      "activities",
      addressOnNetwork?.address,
      addressOnNetwork?.network.chainID,
      oldest?.hash,
    ],
    enabled: requested && canPage,
    initialPageParam: cursor,
    queryFn: async ({ pageParam }) =>
      addressOnNetwork === undefined || pageParam === undefined
        ? []
        : ((await dispatch(
            fetchActivityPage({ addressOnNetwork, before: pageParam }),
          )) as unknown as Activity[]),
    getNextPageParam: (lastPage) => {
      const last = lastPage.at(-1)
      return lastPage.length < ACTIVITY_PAGE_SIZE || last === undefined
        ? undefined
        : cursorOf(last)
    },
  })

  const { hasNextPage, isFetching, fetchNextPage } = query
  const loadMore = useCallback(() => {
    if (!requested) {
      setRequested(true)
    } else if (hasNextPage && !isFetching) {
      void fetchNextPage()
    }
  }, [requested, hasNextPage, isFetching, fetchNextPage])

  const shown = new Set(activities.map(({ hash }) => hash))
  return {
    olderActivities: (query.data?.pages.flat() ?? []).filter(
      ({ hash }) => !shown.has(hash),
    ),
    hasMore: canPage && (!requested || query.isPending || hasNextPage),
    loadMore,
  }
}
