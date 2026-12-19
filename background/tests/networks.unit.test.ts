import { AVALANCHE, ETHEREUM, POLYGON, ROOTSTOCK } from "../constants"
import {
  Network,
  getGasUnit,
  sameAddressFormat,
  toHexChainID,
} from "../networks"

describe("Networks", () => {
  describe("toHexchainID", () => {
    it("should be case-insensitive", async () => {
      expect(toHexChainID("0xA")).toEqual(toHexChainID("0xa"))
      expect(toHexChainID("0xA")).toEqual(toHexChainID(10))
      expect(toHexChainID("0xa")).toEqual(toHexChainID(10))
    })
  })

  describe("sameAddressFormat", () => {
    it("should be true for networks in the same family", () => {
      expect(sameAddressFormat(ETHEREUM, POLYGON)).toBe(true)
      expect(sameAddressFormat(ETHEREUM, ROOTSTOCK)).toBe(true)
    })

    it("should be false for networks in different families", () => {
      const otherFamilyNetwork = {
        ...ETHEREUM,
        family: "BTC",
      } as unknown as Network

      expect(sameAddressFormat(ETHEREUM, otherFamilyNetwork)).toBe(false)
      expect(sameAddressFormat(otherFamilyNetwork, ETHEREUM)).toBe(false)
    })
  })

  describe("getGasUnit", () => {
    it("should default to Gwei", () => {
      expect(getGasUnit(ETHEREUM)).toBe("Gwei")
      expect(getGasUnit(POLYGON)).toBe("Gwei")
    })

    it("should use the base asset's gas unit when it has one", () => {
      expect(getGasUnit(AVALANCHE)).toBe("nAVAX")
    })
  })
})
