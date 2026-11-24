import { dropSavedRecoveryPhrase } from "../store"

describe("dropSavedRecoveryPhrase", () => {
  it("removes a recovery phrase waiting to be verified", () => {
    const state = {
      internalSigner: {
        keyrings: [],
        keyringToVerify: { id: "1", mnemonic: ["test", "phrase"] },
        status: "unlocked",
      },
      ui: { showingActivityDetailID: null },
    }

    expect(dropSavedRecoveryPhrase(state)).toEqual({
      internalSigner: { keyrings: [], status: "unlocked" },
      ui: { showingActivityDetailID: null },
    })
  })

  it("leaves state without one alone", () => {
    const state = { internalSigner: { keyrings: [], status: "locked" } }

    expect(dropSavedRecoveryPhrase(state)).toBe(state)
  })
})
