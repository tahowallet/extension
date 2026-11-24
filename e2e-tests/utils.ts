/* oxlint-disable no-empty-pattern */
import {
  test as base,
  chromium,
  expect,
  Page,
  Request,
  Worker,
} from "@playwright/test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import findRecoveryPhraseTraces from "./utils/recovery-phrase-scan"
import WalletPageHelper from "./utils/walletPageHelper"
import AssetsHelper from "./utils/assets"
import TransactionsHelper from "./utils/transactions"

// Re-exporting so we don't mix imports
export { expect } from "@playwright/test"

type WalletTestFixtures = {
  /**
   * Recovery phrases the test has used. None may be left in the browser
   * profile when the test ends.
   */
  recoveryPhrases: string[]
  extensionId: string
  walletPageHelper: WalletPageHelper
  assetsHelper: AssetsHelper
  transactionsHelper: TransactionsHelper
  backgroundPage: Worker
  isExtensionRequest: (request: Request) => boolean
  waitForExtensionPage: () => Promise<Page>
  localNodeAlive: boolean
}

/**
 * Extended instance of playwright's `test` with our fixtures
 */
export const test = base.extend<WalletTestFixtures>({
  localNodeAlive: async ({ request }, use) => {
    const alive = await request.get("http://127.0.0.1:8545").catch(() => false)

    await use(!!alive)
  },

  recoveryPhrases: async ({}, use) => {
    await use([])
  },

  context: async ({ recoveryPhrases }, use) => {
    const pathToExtension = path.resolve(__dirname, "../dist/chrome")
    const profile = await mkdtemp(path.join(tmpdir(), "taho-e2e-"))
    const context = await chromium.launchPersistentContext(profile, {
      // CI points this at a Chrome for Testing build newer than Playwright's
      // own; see .github/actions/install-playwright.
      executablePath: process.env.E2E_CHROME_EXECUTABLE || undefined,
      // E2E_HEADLESS=1 runs without a window, using Chrome's new headless
      // mode, which supports extensions. Headed otherwise.
      ...(process.env.E2E_HEADLESS
        ? process.env.E2E_CHROME_EXECUTABLE
          ? { headless: false }
          : { channel: "chromium" as const, headless: true }
        : { headless: false }),
      // Pages swap at once instead of sliding, so clicks don't wait them out.
      reducedMotion: "reduce",
      args: [
        `--disable-extensions-except=${pathToExtension}`,
        `--load-extension=${pathToExtension}`,
        ...(process.env.E2E_HEADLESS && process.env.E2E_CHROME_EXECUTABLE
          ? ["--headless=new"]
          : []),
      ],
      permissions: ["clipboard-read", "clipboard-write"],
    })
    await use(context)
    await context.close()

    const traces = findRecoveryPhraseTraces(profile, recoveryPhrases)
    await rm(profile, { recursive: true, force: true })

    expect(traces, "Recovery phrase found on disk").toEqual([])
  },
  backgroundPage: async ({ context, isExtensionRequest }, use) => {
    let [background] = context.serviceWorkers()
    if (!background) background = await context.waitForEvent("serviceworker")

    // Intercept all posthog requests from extension sources
    await context.route(/app\.posthog\.com/i, async (route, request) => {
      if (isExtensionRequest(request)) {
        route.fulfill({ json: { status: 1 } })
      }
    })

    await use(background)
  },
  extensionId: async ({ backgroundPage }, use) => {
    const extensionId = backgroundPage.url().split("/")[2]
    await use(extensionId)
  },
  waitForExtensionPage: async ({ context, extensionId }, use) => {
    await use(async () =>
      context.waitForEvent("page", {
        predicate: (page) => page.url().includes(extensionId),
        timeout: 10_000,
      }),
    )
  },
  isExtensionRequest: async ({}, use) => {
    const hasExtensionOrigin = (url: string) =>
      /^chrome-extension:\/\//.test(url)

    await use((request) => {
      const worker = request.serviceWorker()
      const isWorkerRequest = worker && hasExtensionOrigin(worker.url())

      return isWorkerRequest || hasExtensionOrigin(request.frame().url())
    })
  },
  walletPageHelper: async (
    { page, context, extensionId, recoveryPhrases },
    use,
  ) => {
    const helper = new WalletPageHelper(
      page,
      context,
      extensionId,
      recoveryPhrases,
    )
    await use(helper)
  },
  assetsHelper: async ({ page, walletPageHelper, context }, use) => {
    const helper = new AssetsHelper(page, walletPageHelper, context)
    await use(helper)
  },
  transactionsHelper: async ({ page, walletPageHelper }, use) => {
    const helper = new TransactionsHelper(page, walletPageHelper)
    await use(helper)
  },
})
