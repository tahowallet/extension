import React, { ReactElement } from "react"
import { Provider } from "react-redux"
import { HashRouter, Route, Switch } from "react-router-dom"
import { Store } from "@tallyho/webext-redux"
import Container from "../components/BrowserTab/BrowserTabContainer"
import ThemeSync from "../components/Core/ThemeSync"
import Snackbar from "../components/Snackbar/Snackbar"
import { FeatureFlags, isEnabled } from "@tallyho/tally-background/features"
import TabbedOnboardingRoot from "./Onboarding/Tabbed/Root"
import TabNotFound from "./TabNotFound"

import FullTabRoot from "./FullTab/FullTabRoot"

/**
 * Entry point for UI shown in browser tabs.
 */
export default function Tab({ store }: { store: Store }): ReactElement {
  return (
    <>
      <Provider store={store}>
        <ThemeSync />
        {/* HashRouter seems the only choice supporting safe page reloads. */}
        <Container>
          <HashRouter>
            <Switch>
              <Route path="/onboarding">
                <TabbedOnboardingRoot />
              </Route>
              <Route>
                {/* Every other path is the full-tab view, which only ships
                    where SUPPORT_FULL_TAB is on, as in beta builds. */}
                {isEnabled(FeatureFlags.SUPPORT_FULL_TAB) ? (
                  <FullTabRoot />
                ) : (
                  <TabNotFound />
                )}
              </Route>
            </Switch>
          </HashRouter>
        </Container>
        <Snackbar isTabbedOnboarding />
      </Provider>
      <style jsx global>
        {`
          body,
          #tally-root {
            height: 100%;
          }
        `}
      </style>
    </>
  )
}
