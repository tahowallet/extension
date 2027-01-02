import React, { ReactElement } from "react"
import SharedIcon from "../../../../Shared/SharedIcon"

/**
 * Each kind's background matches its icon in the activity list. The activity
 * list's icons are 14px bitmaps, so the summary draws the same colors with
 * vector glyphs to stay sharp at this size.
 */
const KIND_STYLES = {
  "contract-interaction": {
    background: "#7233b0",
    icon: "icons/m/developer.svg",
  },
  "asset-transfer-send": { background: "#e7296d", icon: "icons/s/send.svg" },
} as const

/**
 * A badge beside the summary's first label for a contract call or a plain
 * send, so the two kinds differ in color and shape as well as in their title.
 */
export default function TransactionKindIcon({
  kind,
}: {
  kind: keyof typeof KIND_STYLES
}): ReactElement {
  const { background, icon } = KIND_STYLES[kind]

  return (
    <div className="kind_icon" data-testid={`transaction-kind-${kind}`}>
      <SharedIcon icon={icon} width={16} color="#fff" />
      <style jsx>
        {`
          .kind_icon {
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            width: 24px;
            height: 24px;
            border-radius: 6px;
            background-color: ${background};
          }
        `}
      </style>
    </div>
  )
}
