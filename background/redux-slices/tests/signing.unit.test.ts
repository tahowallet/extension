import { ETHEREUM } from "../../constants"
import { MessageSigningRequest } from "../../utils/signing"
import { initialState, selectIsSignInDomainMismatched } from "../signing"

const signInRequest = (domain: string): MessageSigningRequest =>
  ({
    messageType: "eip4361",
    signingData: {
      unparsedMessageData: "",
      domain,
      address: "0x0000000000000000000000000000000000000000",
      version: "1",
      chainId: 1,
      nonce: "1",
    },
    account: {
      address: "0x0000000000000000000000000000000000000000",
      network: ETHEREUM,
    },
    rawSigningData: "0x",
  }) as MessageSigningRequest

const stateWith = (
  signDataRequest: MessageSigningRequest | undefined,
  requestOrigin: string | undefined,
) => ({ signing: { ...initialState, signDataRequest, requestOrigin } })

describe("selectIsSignInDomainMismatched", () => {
  it("is false when the domain is the requesting site's host", () => {
    expect(
      selectIsSignInDomainMismatched(
        stateWith(signInRequest("app.example.com"), "https://app.example.com"),
      ),
    ).toBe(false)
  })

  it("compares the port as part of the domain", () => {
    expect(
      selectIsSignInDomainMismatched(
        stateWith(signInRequest("localhost:3000"), "http://localhost:3000"),
      ),
    ).toBe(false)
    expect(
      selectIsSignInDomainMismatched(
        stateWith(signInRequest("localhost"), "http://localhost:3000"),
      ),
    ).toBe(true)
  })

  it("is true when another site sent the message", () => {
    expect(
      selectIsSignInDomainMismatched(
        stateWith(signInRequest("bank.example.com"), "https://evil.test"),
      ),
    ).toBe(true)
  })

  it("is false for a request the wallet sends itself", () => {
    expect(
      selectIsSignInDomainMismatched(
        stateWith(signInRequest("bank.example.com"), undefined),
      ),
    ).toBe(false)
  })
})
