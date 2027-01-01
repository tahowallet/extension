import { fromFixedPoint, fromFixedPointNumber } from "../fixed-point"

describe("fromFixedPoint", () => {
  it("keeps the amount intact when desired decimals equal the tracked decimals", () => {
    // 100.123 with 3 decimals of precision
    expect(fromFixedPoint(100123n, 3, 3)).toBe(100.123)
    // 100.123456 (e.g. a 6 decimal token)
    expect(fromFixedPoint(100123456n, 6, 6)).toBe(100.123456)
  })

  it("keeps the amount intact when desired decimals exceed the tracked decimals", () => {
    expect(fromFixedPoint(100123n, 3, 5)).toBe(100.123)
    // 100.1230 tracked with 4 decimals, previously shown as 10.0123
    expect(fromFixedPoint(1001230n, 4, 8)).toBe(100.123)
    expect(fromFixedPoint(5n, 1, 18)).toBe(0.5)
  })

  it("handles amounts without decimals", () => {
    expect(fromFixedPoint(42n, 0, 0)).toBe(42)
    expect(fromFixedPoint(42n, 0, 2)).toBe(42)
  })

  it("truncates, rather than rounds, when there are more tracked decimals than desired", () => {
    expect(fromFixedPoint(1500000000000000000n, 18, 2)).toBe(1.5)
    expect(fromFixedPoint(1239n, 3, 2)).toBe(1.23)
    expect(fromFixedPoint(100123n, 3, 1)).toBe(100.1)
  })

  it("handles amounts smaller than one", () => {
    expect(fromFixedPoint(5n, 3, 3)).toBe(0.005)
    expect(fromFixedPoint(5n, 3, 6)).toBe(0.005)
  })

  it("handles zero", () => {
    expect(fromFixedPoint(0n, 18, 4)).toBe(0)
    expect(fromFixedPoint(0n, 2, 4)).toBe(0)
  })
})

describe("fromFixedPointNumber", () => {
  it("matches fromFixedPoint for FixedPointNumbers", () => {
    expect(fromFixedPointNumber({ amount: 100123n, decimals: 3 }, 5)).toBe(
      100.123,
    )
    expect(fromFixedPointNumber({ amount: 100123n, decimals: 3 }, 3)).toBe(
      100.123,
    )
  })
})
