import { SignOperationType } from "@tallyho/tally-background/redux-slices/signing"

/**
 * Returns a string that changes whenever the content a signature commits to
 * changes: the account and the data for typed data and messages; the sender,
 * recipient, value, input and chain for transactions. Fees, the gas limit and
 * the nonce stay out, because the wallet updates them while a prompt is open
 * and none of them changes where funds go.
 */
export default function signedContentKey(request: SignOperationType): string {
  if ("typedData" in request) {
    return JSON.stringify({
      account: request.account.address,
      typedData: request.typedData,
    })
  }

  if ("rawSigningData" in request) {
    return JSON.stringify({
      account: request.account.address,
      rawSigningData: request.rawSigningData,
    })
  }

  return JSON.stringify({
    from: request.from,
    to: request.to,
    value: request.value.toString(),
    input: request.input,
    chainID: request.network.chainID,
  })
}
