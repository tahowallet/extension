import React, { ReactElement, useCallback, useEffect, useState } from "react"
import { setShowingActivityDetail } from "@tallyho/tally-background/redux-slices/ui"
import {
  selectCurrentAccount,
  selectCurrentNetwork,
  selectShowingActivityDetail,
} from "@tallyho/tally-background/redux-slices/selectors"
import { useTranslation } from "react-i18next"
import { Activity } from "@tallyho/tally-background/redux-slices/activities"
import type { AddressOnNetwork } from "@tallyho/tally-background/accounts"
import { BOAR_SUPPORTED_CHAIN_IDS } from "@tallyho/tally-background/constants"
import { useBackgroundDispatch, useBackgroundSelector } from "../../hooks"
import SharedSlideUpMenu from "../Shared/SharedSlideUpMenu"
import WalletActivityDetails from "./WalletActivityDetails"
import WalletActivityListItem from "./WalletActivityListItem"
import { blockExplorer } from "../../utils/constants"
import { getBlockExplorerURL } from "../../utils/networks"
import SharedButton from "../Shared/SharedButton"
import { useOlderActivities } from "../../hooks/activity-hooks"
import { useIntersectionObserver } from "../../hooks/dom-hooks"

type Props = {
  activities: Activity[]
  /** The account to load older activity for, as the list is scrolled. */
  pagedFor?: AddressOnNetwork
}

export default function WalletActivityList({
  activities,
  pagedFor,
}: Props): ReactElement {
  const { t } = useTranslation("translation", {
    keyPrefix: "wallet.activities",
  })
  const dispatch = useBackgroundDispatch()
  const showingActivityDetail = useBackgroundSelector(
    selectShowingActivityDetail,
  )

  // Used to fix Tx Details Slide-up menu should close
  // when extension closes. (#618)
  const [instantlyHideActivityDetails, setInstantlyHideActivityDetails] =
    useState(true)

  const network = useBackgroundSelector(selectCurrentNetwork)
  const blockExplorerURL = getBlockExplorerURL(network)
  // Only the built-in explorer map carries a display name for the explorer.
  const blockExplorerTitle = blockExplorer[network.chainID]?.title

  useEffect(() => {
    setInstantlyHideActivityDetails(true)
    dispatch(setShowingActivityDetail(null))
  }, [dispatch])

  const activityInitiatorAddress =
    useBackgroundSelector(selectCurrentAccount).address

  const openExplorer = useCallback(() => {
    window
      .open(`${blockExplorerURL}/address/${activityInitiatorAddress}`, "_blank")
      ?.focus()
  }, [blockExplorerURL, activityInitiatorAddress])

  const handleOpen = useCallback(
    (activityItem: Activity) => {
      setInstantlyHideActivityDetails(false)
      dispatch(setShowingActivityDetail(activityItem.hash))
    },
    [dispatch],
  )

  const handleClose = useCallback(() => {
    dispatch(setShowingActivityDetail(null))
  }, [dispatch])

  const { olderActivities, hasMore, loadMore } = useOlderActivities(
    pagedFor,
    activities,
  )
  const onSentinel = useCallback<IntersectionObserverCallback>(
    ([entry]) => {
      if (entry?.isIntersecting) {
        loadMore()
      }
    },
    [loadMore],
  )
  const sentinelRef = useIntersectionObserver<HTMLDivElement>(onSentinel)

  if (!activities || activities.length === 0)
    return (
      <span>
        {BOAR_SUPPORTED_CHAIN_IDS.has(network.chainID)
          ? t("historicalActivityExplainer")
          : t("defaultHistoricalActivityExplainer")}
        <style jsx>{`
          span {
            width: 316px;
            display: flex;
            flex-direction: column;
            align-items: center;
            color: var(--green-40);
            font-size: 16px;
            text-align: center;
            line-height: 22px;
            margin: 0 auto;
            margin-top: 15px;
          }
        `}</style>
      </span>
    )

  return (
    <>
      {!instantlyHideActivityDetails && (
        <SharedSlideUpMenu isOpen={!!showingActivityDetail} close={handleClose}>
          {showingActivityDetail && (
            <WalletActivityDetails
              activityItem={showingActivityDetail}
              activityInitiatorAddress={activityInitiatorAddress}
            />
          )}
        </SharedSlideUpMenu>
      )}

      <ul data-testid="activity_list">
        {[...activities, ...olderActivities].map((activityItem) => {
          if (activityItem) {
            return (
              <WalletActivityListItem
                onClick={() => {
                  handleOpen(activityItem)
                }}
                key={activityItem?.hash}
                activity={activityItem}
                activityInitiatorAddress={activityInitiatorAddress}
              />
            )
          }
          return null
        })}
      </ul>
      <div ref={sentinelRef} />
      {hasMore ? (
        <span>
          <div>{t("loadingActivities")}</div>
        </span>
      ) : (
        <span>
          <div className="hand">✋</div>
          <div>{t("endOfList")}</div>
          {blockExplorerURL && blockExplorerTitle && (
            <div className="row">
              {t("moreHistory")}
              <SharedButton
                type="tertiary"
                size="small"
                iconSmall="new-tab"
                onClick={openExplorer}
                style={{ padding: 0, fontWeight: 400 }}
              >
                {blockExplorerTitle}
              </SharedButton>
            </div>
          )}
        </span>
      )}
      <style jsx>{`
        span {
          width: 100%;
          display: flex;
          flex-direction: column;
          align-items: center;
          color: var(--green-20);
          font-size: 16px;
          font-weight: 400;
          line-height: 24px;
          text-align: center;
        }
        .row {
          display: flex;
          flex-direction: row;
          align-items: center;
          gap: 8px;
        }
        .hand {
          margin: 10px 0px;
          font-size: 22px;
        }
        div:last-child {
          margin-bottom: 40px;
        }
      `}</style>
    </>
  )
}
