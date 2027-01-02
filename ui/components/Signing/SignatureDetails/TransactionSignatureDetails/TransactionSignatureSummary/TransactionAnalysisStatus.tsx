import React, { ReactElement, useContext } from "react"
import { Trans, useTranslation } from "react-i18next"
import SharedLoadingSpinner from "../../../../Shared/SharedLoadingSpinner"
import SharedIcon from "../../../../Shared/SharedIcon"
import { ShowRawDataContext } from "../ShowRawDataContext"

/**
 * Says where the analysis of a transaction request stands while its
 * annotation is missing: a spinner while it runs, and a warning once it has
 * taken too long or has failed.
 */
export default function TransactionAnalysisStatus({
  state,
}: {
  state: "analyzing" | "slow" | "failed"
}): ReactElement {
  const { t } = useTranslation("translation", {
    keyPrefix: "signTransaction.analysis",
  })
  const showRawData = useContext(ShowRawDataContext)
  const isWarning = state !== "analyzing"

  return (
    <div className="analysis_status" role="status">
      <div className="status_icon">
        {isWarning ? (
          <SharedIcon
            icon="icons/s/notif-warning.svg"
            width={16}
            color="var(--attention)"
          />
        ) : (
          <SharedLoadingSpinner size="small" />
        )}
      </div>
      <span className={isWarning ? "message warning" : "message"}>
        {state === "failed" ? (
          <Trans
            t={t}
            i18nKey="failed"
            components={{
              rawData:
                showRawData === undefined ? (
                  <span />
                ) : (
                  <button
                    type="button"
                    className="raw_data_link"
                    onClick={showRawData}
                  />
                ),
            }}
          />
        ) : (
          t(state)
        )}
      </span>
      <style jsx>
        {`
          .analysis_status {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            margin: 0 12px 16px;
          }
          .status_icon {
            display: flex;
            flex-shrink: 0;
          }
          .message {
            color: var(--green-40);
            font-size: 13px;
            line-height: 20px;
          }
          .warning {
            color: var(--attention);
          }
          .raw_data_link {
            padding: 0;
            border: none;
            background: none;
            color: inherit;
            font: inherit;
            text-decoration: underline;
            cursor: pointer;
          }
        `}
      </style>
    </div>
  )
}
