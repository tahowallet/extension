import { ETHEREUM, POLYGON, ROOTSTOCK } from "../constants"
import {
  Network,
  parseChainID,
  sameAddressFormat,
  toHexChainID,
} from "../networks"

describe("Networks", () => {
  describe("parseChainID", () => {
    it("reads decimal and hex chain IDs", () => {
      expect(parseChainID("1")).toEqual(1)
      expect(parseChainID("0x38")).toEqual(56)
      expect(parseChainID("0X425d4")).toEqual(271828)
      expect(parseChainID(10)).toEqual(10)
    })

    it("refuses a chain ID that ethers would sign without replay protection", () => {
      expect(() => parseChainID("0")).toThrow("Invalid chain ID")
      expect(() => parseChainID("0x0")).toThrow("Invalid chain ID")
      expect(() => parseChainID(0)).toThrow("Invalid chain ID")
    })

    it("refuses a chain ID that is not a plain integer", () => {
      expect(() => parseChainID("")).toThrow("Invalid chain ID")
      expect(() => parseChainID("-1")).toThrow("Invalid chain ID")
      expect(() => parseChainID("0b1000001")).toThrow("Invalid chain ID")
      expect(() => parseChainID("1.5")).toThrow("Invalid chain ID")
      expect(() => parseChainID("12abc")).toThrow("Invalid chain ID")
      expect(() => parseChainID("0x20000000000000")).toThrow("Invalid chain ID")
    })
  })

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
})
