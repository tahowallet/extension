import {
  createLegacyTransactionRequest,
  createTransactionRequest,
} from "../../../../tests/factories"
import { ethersTransactionFromTransactionRequest } from ".."

describe("ethersTransactionFromTransactionRequest", () => {
  it("passes the chain ID on as a number", () => {
    expect(
      ethersTransactionFromTransactionRequest(
        createLegacyTransactionRequest({ chainID: "56" }),
      ).chainId,
    ).toEqual(56)
    expect(
      ethersTransactionFromTransactionRequest(
        createTransactionRequest({ chainID: "1" }),
      ).chainId,
    ).toEqual(1)
  })

  it("refuses a request whose chain ID would be signed as 0", () => {
    // parseInt reads "0X425d4" as 0, and ethers then signs with no chain ID.
    ;["0", "0X425d4z", ""].forEach((chainID) => {
      expect(() =>
        ethersTransactionFromTransactionRequest(
          createLegacyTransactionRequest({ chainID }),
        ),
      ).toThrow("Invalid chain ID")
      expect(() =>
        ethersTransactionFromTransactionRequest(
          createTransactionRequest({ chainID }),
        ),
      ).toThrow("Invalid chain ID")
    })
  })
})
