import { SignOperationType } from "@tallyho/tally-background/redux-slices/signing"
import React, { ReactElement, useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { AnyAction } from "redux"
import { SignerFrameProps } from ".."
import { useBackgroundDispatch } from "../../../../hooks"
import SignerBaseFrame from "../SignerBaseFrame"
import signedContentKey from "../signedContentKey"
import SignerInternalSigning from "./SignerInternalSigning"

type ConfirmedRequest = {
  contentKey: string
  signActionCreator: () => AnyAction
}

export default function SignerKeyringFrame<T extends SignOperationType>({
  children,
  request,
  signActionCreator,
  rejectActionCreator,
  signingActionLabelI18nKey,
  redirectToActivityPage,
}: SignerFrameProps<T>): ReactElement {
  const { t } = useTranslation()

  // Pressing Sign can open the unlock form before anything is signed. The
  // request shown at the press is kept, with its sign action, so the unlock
  // signs that request and no request that reached the slot afterwards.
  const [confirmedRequest, setConfirmedRequest] = useState<
    ConfirmedRequest | undefined
  >(undefined)
  const [isSigningStarted, setIsSigningStarted] = useState(false)
  const dispatch = useBackgroundDispatch()

  const contentKey = signedContentKey(request)
  const isConfirmedRequestShown = confirmedRequest?.contentKey === contentKey

  // If what is being signed changed after the press and before signing
  // started, the user returns to the prompt to read the new request and press
  // Sign again.
  useEffect(() => {
    if (
      confirmedRequest !== undefined &&
      !isConfirmedRequestShown &&
      !isSigningStarted
    ) {
      setConfirmedRequest(undefined)
    }
  }, [confirmedRequest, isConfirmedRequestShown, isSigningStarted])

  const handleSigningStarted = useCallback(() => {
    setIsSigningStarted(true)
  }, [])

  const handleConfirm = useCallback(() => {
    setConfirmedRequest({ contentKey, signActionCreator })
  }, [contentKey, signActionCreator])

  if (
    confirmedRequest !== undefined &&
    (isConfirmedRequestShown || isSigningStarted)
  ) {
    return (
      <SignerInternalSigning
        signActionCreator={confirmedRequest.signActionCreator}
        redirectToActivityPage={redirectToActivityPage}
        onSigningStarted={handleSigningStarted}
      />
    )
  }

  return (
    <SignerBaseFrame
      signingActionLabel={t(signingActionLabelI18nKey)}
      onReject={() => dispatch(rejectActionCreator())}
      onConfirm={handleConfirm}
    >
      {children}
    </SignerBaseFrame>
  )
}
