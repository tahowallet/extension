import { assertUnreachable } from "@tallyho/tally-background/lib/utils/type-guards"
import {
  selectIsSignInDomainMismatched,
  selectSigningRequestOrigin,
} from "@tallyho/tally-background/redux-slices/signing"
import { MessageSigningRequest } from "@tallyho/tally-background/utils/signing"
import React, { ReactElement } from "react"
import { useTranslation } from "react-i18next"
import { useBackgroundSelector } from "../../../../hooks"
import EIP191Info from "../../../SignData/EIP191Info"
import EIP4361Info from "../../../SignData/EIP4361Info"
import { displayedOrigin } from "../../SigningRequestOrigin"
import DataSignatureDetails from "."

export type MessageDataSignatureDetailsProps = {
  messageRequest: MessageSigningRequest
}

export default function MessageDataSignatureDetails({
  messageRequest,
}: MessageDataSignatureDetailsProps): ReactElement {
  const { t } = useTranslation()
  const requestOrigin = useBackgroundSelector(selectSigningRequestOrigin)
  const isSignInDomainMismatched = useBackgroundSelector(
    selectIsSignInDomainMismatched,
  )

  switch (messageRequest.messageType) {
    case "eip4361":
      return (
        <DataSignatureDetails
          requestingSource={
            requestOrigin === undefined
              ? messageRequest.signingData.domain
              : displayedOrigin(requestOrigin)
          }
          excludeTitle
        >
          {isSignInDomainMismatched && requestOrigin !== undefined && (
            <p className="domain_mismatch">
              {t("signTransaction.signInDomainMismatch", {
                domain: messageRequest.signingData.domain,
                origin: displayedOrigin(requestOrigin),
              })}
              <style jsx>{`
                .domain_mismatch {
                  color: var(--error);
                  font-size: 14px;
                  line-height: 20px;
                  margin: 8px 0 16px;
                  overflow-wrap: anywhere;
                }
              `}</style>
            </p>
          )}
          <EIP4361Info signingData={messageRequest.signingData} />
        </DataSignatureDetails>
      )
    case "eip191":
      return (
        <DataSignatureDetails>
          <EIP191Info
            account={messageRequest.account.address}
            signingData={messageRequest.signingData}
          />
        </DataSignatureDetails>
      )
    default:
      return assertUnreachable(messageRequest)
  }
}
