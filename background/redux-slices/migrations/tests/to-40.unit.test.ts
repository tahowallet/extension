import to40 from "../to-40"

describe("redux migration to version 40", () => {
  it("drops the unverified recovery phrase", () => {
    const migrated = to40({
      internalSigner: {
        status: "unlocked",
        keyringToVerify: { id: "0x1", mnemonic: ["test", "junk"] },
      },
      ui: { showingActivityDetailID: null },
    })

    expect(migrated).toEqual({
      internalSigner: { status: "unlocked" },
      ui: { showingActivityDetailID: null },
    })
    expect(JSON.stringify(migrated)).not.toContain("junk")
  })

  it("leaves state without an internal signer slice alone", () => {
    expect(to40({ ui: {} })).toEqual({ ui: {} })
  })
})
