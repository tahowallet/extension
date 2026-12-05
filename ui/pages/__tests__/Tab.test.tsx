import React from "react"
import { render } from "@testing-library/react"
import { storage } from "@tallyho/tally-background/features"
import Tab from "../Tab"
import { initializeStoreForTest } from "../../tests/store"

// The full-tab view and onboarding pull in most of the extension; what
// matters here is which of them the tab page routes to.
jest.mock("../FullTab/FullTabRoot", () => ({
  __esModule: true,
  default: () => "full-tab view",
}))
jest.mock("../Onboarding/Tabbed/Root", () => ({
  __esModule: true,
  default: () => "onboarding",
}))
jest.mock("../../components/BrowserTab/BrowserTabContainer", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock("../../components/Snackbar/Snackbar", () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock("../../components/Core/ThemeSync", () => ({
  __esModule: true,
  default: () => null,
}))

const renderTab = (hash: string) => {
  window.location.hash = hash
  // The webext-redux proxy store only needs what Provider uses.
  // oxlint-disable-next-line typescript/no-explicit-any, typescript/no-unsafe-type-assertion
  const store = initializeStoreForTest() as any
  return render(<Tab store={store} />)
}

describe("Tab", () => {
  afterEach(() => {
    storage.delete("SUPPORT_FULL_TAB")
  })

  it("shows the page-not-found message when the full-tab view is off", () => {
    const ui = renderTab("#/")

    expect(ui.queryByText("full-tab view")).not.toBeInTheDocument()
    expect(ui.getByText(/does not exist/i)).toBeInTheDocument()
  })

  it("shows the full-tab view when it's on", () => {
    storage.set("SUPPORT_FULL_TAB", "true")

    const ui = renderTab("#/")

    expect(ui.getByText("full-tab view")).toBeInTheDocument()
  })

  it("shows onboarding either way", () => {
    const ui = renderTab("#/onboarding")

    expect(ui.getByText("onboarding")).toBeInTheDocument()
  })
})
