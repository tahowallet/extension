import { getBrowserAPI } from "../src/util"

describe("getBrowserAPI", () => {
  // Other test files in the same process share these globals.
  const globals = globalThis as { chrome?: unknown; browser?: unknown }
  const { chrome: originalChrome, browser: originalBrowser } = globals

  afterEach(() => {
    globals.chrome = originalChrome
    globals.browser = originalBrowser
  })

  it("prefers chrome, then browser", () => {
    const chromeAPI = {}
    const browserAPI = {}
    globals.chrome = chromeAPI
    globals.browser = browserAPI
    expect(getBrowserAPI()).toBe(chromeAPI as never)

    globals.chrome = undefined
    expect(getBrowserAPI()).toBe(browserAPI as never)
  })

  it("throws when there is neither", () => {
    globals.chrome = undefined
    globals.browser = undefined

    expect(() => getBrowserAPI()).toThrow("Browser API is not present")
  })
})
