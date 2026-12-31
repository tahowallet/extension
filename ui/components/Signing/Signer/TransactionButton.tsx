import React, { ReactElement, useEffect, useRef, useState } from "react"
import {
  selectSigningData,
  selectTypedData,
} from "@tallyho/tally-background/redux-slices/signing"
import { selectIsTransactionLoaded } from "@tallyho/tally-background/redux-slices/selectors/transactionConstructionSelectors"
import {
  useBackgroundSelector,
  useDebounce,
  useSigningNetwork,
} from "../../../hooks"
import SharedButton, {
  Props as SharedButtonProps,
} from "../../Shared/SharedButton"
import SharedTooltip from "../../Shared/SharedTooltip"
import SharedNetworkIcon from "../../Shared/SharedNetworkIcon"

/** A random wait of 0.5, 1, 1.5 or 2 seconds before signing unlocks. */
function randomSignDelayMs(): number {
  return Math.floor(Math.random() * 4 + 1) * 500
}

export type TransactionButtonProps = SharedButtonProps & {
  reactOnWindowFocus?: boolean
  showLoading?: boolean
  tooltip?: string
}

// TODO: Rename this to signing button
export default function TransactionButton({
  id,
  type,
  size,
  isDisabled,
  onClick,
  children,
  reactOnWindowFocus = false,
  // Show loading when transaction data is not ready
  showLoading = false,
  tooltip = "",
}: TransactionButtonProps): ReactElement {
  const hasTransactionLoaded = useBackgroundSelector(selectIsTransactionLoaded)

  const signDataRequest = useBackgroundSelector(selectSigningData)
  const typedDataRequest = useBackgroundSelector(selectTypedData)
  const hasSigningRequest = signDataRequest || typedDataRequest

  const isTransactionDataReady = hasTransactionLoaded || hasSigningRequest

  const signingNetwork = useSigningNetwork()

  // Show network icon only on sign buttons (primary types), not reject buttons
  const isSignButton = type === "primary" || type === "primaryGreen"

  /*
    Prevent shenanigans by disabling the sign button for a bit
    when changing window focus.
  */
  const delaySignButtonTimeout = useRef<number | undefined>()

  // A prompt can open under the cursor at an instant a site picks, so the
  // delay also runs when the button first renders.
  const [isOnDelayToSign, setIsOnDelayToSign] = useState(true)
  // Debounced unlock buttons because dispatching transaction events is async and can happen in batches
  const [unlockButtons, setUnlockButtons] = useDebounce(
    isTransactionDataReady,
    300,
  )
  const [focusChangeNonce, setFocusChangeNonce] = useState(0)

  function clearDelaySignButtonTimeout() {
    if (typeof delaySignButtonTimeout.current !== "undefined") {
      clearTimeout(delaySignButtonTimeout.current)
      delaySignButtonTimeout.current = undefined
    }
  }

  useEffect(() => {
    setUnlockButtons(isTransactionDataReady)
  }, [isTransactionDataReady, setUnlockButtons])

  useEffect(() => {
    const increaseFocusChangeNonce = () => {
      setFocusChangeNonce((x) => x + 1)
    }
    window.addEventListener("focus", increaseFocusChangeNonce)
    window.addEventListener("blur", increaseFocusChangeNonce)

    return () => {
      window.removeEventListener("focus", increaseFocusChangeNonce)
      window.removeEventListener("blur", increaseFocusChangeNonce)
    }
  }, [])

  // Runs on updates
  useEffect(() => {
    clearDelaySignButtonTimeout()

    if (document.hasFocus()) {
      delaySignButtonTimeout.current = window.setTimeout(
        () => setIsOnDelayToSign(false),
        randomSignDelayMs(),
      )
    } else {
      setIsOnDelayToSign(true)
    }
  }, [focusChangeNonce])

  /*
    When a button unlocks at an instant a site can predict, such as when a
    transaction's analysis finishes, a click meant for the page under the
    cursor can land on it. Unlocking starts the same random delay as a focus
    change.
  */
  const wasDisabled = useRef(isDisabled)
  useEffect(() => {
    if (wasDisabled.current && !isDisabled) {
      clearDelaySignButtonTimeout()
      setIsOnDelayToSign(true)
      if (document.hasFocus()) {
        delaySignButtonTimeout.current = window.setTimeout(
          () => setIsOnDelayToSign(false),
          randomSignDelayMs(),
        )
      }
    }
    wasDisabled.current = isDisabled
  }, [isDisabled])

  const renderButton = () => (
    <SharedButton
      id={id}
      type={type}
      size={size}
      onClick={onClick}
      showLoadingOnClick
      isDisabled={
        (reactOnWindowFocus ? isOnDelayToSign : false) ||
        !unlockButtons ||
        isDisabled
      }
      isLoading={showLoading ? !unlockButtons : false}
    >
      {isSignButton && signingNetwork ? (
        <>
          <span style={{ marginRight: 8 }}>
            <SharedNetworkIcon network={signingNetwork} size={18} />
          </span>
          {children}
        </>
      ) : (
        children
      )}
    </SharedButton>
  )

  return tooltip ? (
    <SharedTooltip
      width={200}
      height={60}
      horizontalPosition="center"
      verticalPosition="top"
      horizontalShift={102}
      type="dark"
      IconComponent={() => renderButton()}
    >
      {tooltip}
    </SharedTooltip>
  ) : (
    renderButton()
  )
}
