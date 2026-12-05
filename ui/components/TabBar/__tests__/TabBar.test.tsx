import React from "react"
import { MemoryRouter } from "react-router-dom"
import { storage } from "@tallyho/tally-background/features"
import TabBar from "../TabBar"
import { renderWithProviders } from "../../../tests/test-utils"

jest.mock("webextension-polyfill", () => ({
  runtime: { getURL: (path: string) => `chrome-extension://taho/${path}` },
  tabs: { query: async () => [], create: async () => undefined },
}))

const renderTabBar = () =>
  renderWithProviders(
    <MemoryRouter>
      <TabBar />
    </MemoryRouter>,
  )

describe("TabBar", () => {
  afterEach(() => {
    storage.delete("SUPPORT_FULL_TAB")
  })

  it("leaves out the expand button when the full-tab view is off", () => {
    const ui = renderTabBar()

    expect(ui.queryByText("Expand")).not.toBeInTheDocument()
  })

  it("offers the expand button when the full-tab view is on", () => {
    storage.set("SUPPORT_FULL_TAB", "true")

    const ui = renderTabBar()

    expect(ui.getByText("Expand")).toBeInTheDocument()
  })
})
