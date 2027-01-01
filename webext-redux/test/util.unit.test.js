import { getBrowserAPI } from "../src/util"

describe("#getBrowserAPI()", function () {
  // Other test files in the same process share these globals.
  const originalSelf = global.self
  const originalBrowser = global.browser

  beforeEach(function () {
    global.self = {}
    global.browser = undefined
  })

  afterEach(function () {
    global.self = originalSelf
    global.browser = originalBrowser
  })

  it("should return the self chrome API if present", function () {
    self.chrome = {
      isChrome: true,
    }
    self.browser = undefined

    const browserAPI = getBrowserAPI()

    expect(browserAPI).toBe(self.chrome)
  })

  it("should return the self browser API if chrome is not present", function () {
    self.chrome = undefined
    self.browser = {
      isBrowser: true,
    }

    const browserAPI = getBrowserAPI()

    expect(browserAPI).toBe(self.browser)
  })

  it("should throw an error if neither the chrome or browser API is present", function () {
    self.chrome = undefined
    self.browser = undefined

    expect(() => getBrowserAPI()).toThrow("Browser API is not present")
  })
})
