import { SignOperationType } from "@tallyho/tally-background/redux-slices/signing"
import React, { ReactElement } from "react"
import { SignerFrameProps } from ".."
import { useBackgroundDispatch } from "../../../../hooks"
import SharedButton from "../../../Shared/SharedButton"
import SigningRequestOrigin from "../../SigningRequestOrigin"

export default function SignerReadOnlyFrame<T extends SignOperationType>({
  children,
  rejectActionCreator,
}: SignerFrameProps<T>): ReactElement {
  const dispatch = useBackgroundDispatch()

  return (
    <>
      <div className="signature-details">{children}</div>
      <footer>
        <SigningRequestOrigin />
        <SharedButton
          size="large"
          type="secondary"
          onClick={() => dispatch(rejectActionCreator())}
        >
          Reject
        </SharedButton>

        <span className="no-signing">Read-only accounts cannot sign</span>
      </footer>
      <style jsx>{`
        .signature-details {
          margin-bottom: 4px;
        }
      `}</style>
    </>
  )
}
