import reducer, {
  clearCustomGas,
  initialState,
  NetworkFeeTypeChosen,
  transactionAnnotated,
  transactionAnnotationSlow,
  transactionRequest,
} from "../transaction-construction"
import { selectIsSigningHeldForAnalysis } from "../selectors/transactionConstructionSelectors"
import { createTransactionRequest } from "../../tests/factories"
import type { TransactionAnnotation } from "../../services/enrichment"

describe("Transaction Construction Redux Slice", () => {
  describe("Actions", () => {
    describe("clearCustomGas", () => {
      it("Should reset selected fee type to Regular", () => {
        const mockState = {
          ...initialState,
          feeTypeSeected: NetworkFeeTypeChosen.Custom,
        }

        const newState = reducer(mockState, clearCustomGas())
        expect(newState.feeTypeSelected).toBe(NetworkFeeTypeChosen.Regular)
      })
    })

    describe("transactionAnnotated", () => {
      const shown = reducer(
        initialState,
        transactionRequest({
          transactionRequest: createTransactionRequest(),
          transactionLikelyFails: false,
          isAnnotationPending: true,
        }),
      )

      it("adds the annotation and ends the wait for it", () => {
        const annotation = {
          type: "contract-deployment",
          timestamp: 0,
          blockTimestamp: undefined,
        } as TransactionAnnotation

        const newState = reducer(shown, transactionAnnotated(annotation))

        expect(newState.transactionRequest?.annotation).toEqual(annotation)
        expect(newState.isAnnotationPending).toBe(false)
      })

      it("ends the wait when no annotation could be made", () => {
        const newState = reducer(shown, transactionAnnotated(undefined))

        expect(newState.transactionRequest?.annotation).toBeUndefined()
        expect(newState.isAnnotationPending).toBe(false)
      })
    })

    describe("transactionAnnotationSlow", () => {
      const pendingCall = reducer(
        initialState,
        transactionRequest({
          transactionRequest: createTransactionRequest({ input: "0x095ea7b3" }),
          transactionLikelyFails: false,
          isAnnotationPending: true,
        }),
      )

      it("marks a pending annotation as slow and ends the hold on signing", () => {
        expect(
          selectIsSigningHeldForAnalysis({
            transactionConstruction: pendingCall,
          }),
        ).toBe(true)

        const slow = reducer(pendingCall, transactionAnnotationSlow())

        expect(slow.isAnnotationSlow).toBe(true)
        expect(
          selectIsSigningHeldForAnalysis({ transactionConstruction: slow }),
        ).toBe(false)
      })

      it("leaves a request with its annotation alone", () => {
        const done = reducer(pendingCall, transactionAnnotated(undefined))

        expect(
          reducer(done, transactionAnnotationSlow()).isAnnotationSlow,
        ).toBe(false)
      })

      it("is cleared by the next update of the request", () => {
        const slow = reducer(pendingCall, transactionAnnotationSlow())
        const updated = reducer(
          slow,
          transactionRequest({
            transactionRequest: createTransactionRequest({
              input: "0x095ea7b3",
            }),
            transactionLikelyFails: false,
            isAnnotationPending: true,
          }),
        )

        expect(updated.isAnnotationSlow).toBe(false)
      })

      it("never holds signing on a plain send", () => {
        const pendingSend = reducer(
          initialState,
          transactionRequest({
            transactionRequest: createTransactionRequest({ input: "0x" }),
            transactionLikelyFails: false,
            isAnnotationPending: true,
          }),
        )

        expect(
          selectIsSigningHeldForAnalysis({
            transactionConstruction: pendingSend,
          }),
        ).toBe(false)
      })
    })
  })
})
