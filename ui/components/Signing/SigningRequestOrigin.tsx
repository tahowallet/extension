import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { selectSigningRequestOrigin } from "@tallyho/tally-background/redux-slices/signing"
import { useBackgroundSelector } from "../../hooks"

/**
 * Returns the origin with an https:// scheme removed. Any other scheme stays,
 * so a site served over plain http reads as such.
 */
export function displayedOrigin(origin: string): string {
  return origin.startsWith("https://")
    ? origin.slice("https://".length)
    : origin
}

/**
 * Shows which site sent the open signing request, as the first row of a
 * signer frame's footer so it stays next to the Sign button. Renders nothing
 * for a request the wallet sends itself.
 */
export default function SigningRequestOrigin(): ReactElement | null {
  const { t } = useTranslation()
  const requestOrigin = useBackgroundSelector(selectSigningRequestOrigin)

  if (requestOrigin === undefined) {
    return null
  }

  return (
    <div className="request_origin">
      {t("signTransaction.requestFrom")}{" "}
      <span className="origin">{displayedOrigin(requestOrigin)}</span>
      <style jsx>
        {`
          .request_origin {
            flex: 0 0 100%;
            box-sizing: border-box;
            margin: 0;
            padding: 6px 16px;
            border-radius: 16px;
            background-color: var(--green-120);
            color: var(--green-40);
            font-size: 14px;
            line-height: 20px;
            text-align: center;
            overflow-wrap: anywhere;
          }
          .origin {
            color: var(--green-5);
            font-weight: 500;
          }
        `}
      </style>
    </div>
  )
}
