type OldState = {
  internalSigner?: {
    keyringToVerify?: unknown
    [sliceKey: string]: unknown
  }
  [otherSlice: string]: unknown
}

type NewState = {
  internalSigner?: {
    [sliceKey: string]: unknown
  }
  [otherSlice: string]: unknown
}

/**
 * Drops the recovery phrase that onboarding used to keep in the store while
 * it was being verified.
 */
export default (prevState: Record<string, unknown>): NewState => {
  const { internalSigner, ...otherSlices } = prevState as OldState

  if (internalSigner === undefined) {
    return otherSlices
  }

  const { keyringToVerify: _, ...internalSignerState } = internalSigner

  return { ...otherSlices, internalSigner: internalSignerState }
}
