import { createContext } from "react"

/**
 * Switches the transaction prompt to its Raw data tab, so a summary can link
 * to the call data it could not decode.
 */
export const ShowRawDataContext = createContext<(() => void) | undefined>(
  undefined,
)
