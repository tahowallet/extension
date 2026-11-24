import fs from "fs"
import { Page, BrowserContext, expect } from "@playwright/test"
import OnboardingHelper, { Account, getOnboardingPage } from "./onboarding"
import ConnectPopupHelper from "./connect-popup"

export default class WalletPageHelper {
  readonly url: string

  #onboardingHelper: OnboardingHelper

  get onboarding(): OnboardingHelper {
    return this.#onboardingHelper
  }

  getConnectPopup(): ConnectPopupHelper {
    return new ConnectPopupHelper(this.context, this.extensionId)
  }

  constructor(
    public readonly popup: Page,
    public readonly context: BrowserContext,
    public readonly extensionId: string,
    recoveryPhrases: string[],
  ) {
    this.url = `chrome-extension://${extensionId}/popup.html`
    this.#onboardingHelper = new OnboardingHelper(
      popup,
      context,
      recoveryPhrases,
    )
  }

  async setViewportSize(): Promise<void> {
    return this.popup.setViewportSize({ width: 384, height: 600 })
  }

  async goToStartPage(bringToFront = true): Promise<void> {
    if (bringToFront) {
      await this.popup.bringToFront()
    }
    await this.popup.goto(this.url)
  }

  async navigateTo(tab: string): Promise<void> {
    await this.popup
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: tab })
      .first()
      .click()
  }

  /**
   * Onboard using seed phrase.
   */
  async onboardWithSeedPhrase(recoveryPhrase: string): Promise<void> {
    const onboardingPage = await getOnboardingPage(this.context)
    await this.onboarding.addAccountFromSeed({
      phrase: recoveryPhrase,
      onboardingPage,
    })
    await this.setViewportSize()
    await this.goToStartPage()
  }

  /**
   * Onboard using JSON with password-encrypted private key
   */
  async onboardWithJSON(
    account: Account | "custom",
    customJsonBody?: string,
    customFilePassword?: string,
  ): Promise<void> {
    /**
     * Set variables storing JSON file content and password.
     */
    let jsonBody: string | undefined
    let jsonPassword: string | undefined
    if (account !== "custom") {
      jsonBody = account.jsonBody
      jsonPassword = account.jsonPassword
    } else {
      jsonBody = customJsonBody
      jsonPassword = customFilePassword
    }

    /**
     * Create JSON file.
     */
    const filePath = "./e2e-tests/utils/JSON-tmp.json"
    if (jsonBody) {
      fs.writeFileSync(filePath, jsonBody)
    } else {
      throw new Error("`jsonBody` not defined.")
    }

    /**
     * Onboard using JSON file.
     */
    const onboardingPage = await getOnboardingPage(this.context)
    if (jsonPassword) {
      await this.onboarding.addAccountFromJSON({
        file: filePath,
        filePassword: jsonPassword,
        onboardingPage,
      })
    } else {
      throw new Error("`jsonPassword` not defined.")
    }

    /**
     * Remove the previously created JSON file.
     */
    fs.unlinkSync(filePath)
  }

  /**
   * Changes the first account name
   */
  async changeAccountName(newName: string) {
    await this.popup
      .getByTestId("top_menu_profile_button")
      .getByRole("button")
      .click()

    await this.popup.getByRole("menu").first().click()
    await this.popup.getByRole("button", { name: "Edit name" }).click()
    await this.popup.getByRole("textbox", { name: "Type new name" }).click()
    await this.popup
      .getByRole("textbox", { name: "Type new name" })
      .fill(newName)

    await this.popup
      .getByRole("button", { name: "Save name", exact: true })
      .click()

    await this.popup
      .getByTestId("accounts_list_slide_up")
      .getByRole("button", { name: "Close menu" })
      .first()
      .click()
  }

  async assertNetworkName(name: string): Promise<void> {
    await expect(
      this.popup.getByTestId("top_menu_network_switcher"),
    ).toContainText(name)
  }

  async assertAccountName(name: string): Promise<void> {
    await expect(
      this.popup.getByTestId("top_menu_profile_button").last(),
    ).toHaveText(name)
  }

  async assertSnackBar(text: string): Promise<void> {
    await expect(async () => {
      await expect(this.popup.getByTestId("snackbar")).toContainText(text)
    }).toPass()
  }

  async assertTopWrap(network: RegExp, accountLabel: RegExp): Promise<void> {
    // TODO: maybe we could also verify graphical elements (network icon, profile picture, etc)?

    await expect(
      this.popup.getByTestId("top_menu_network_switcher").last(),
    ).toHaveText(network)
    await this.popup
      .getByTestId("top_menu_network_switcher")
      .last()
      .click({ trial: true })

    await expect(this.popup.getByText("Connect to website using:")).toHaveCount(
      1,
    )
    await this.popup.locator(".bulb").last().click({ trial: true })

    await expect(
      this.popup.getByTestId("top_menu_profile_button").last(),
    ).toHaveText(accountLabel)
    await this.popup
      .getByTestId("top_menu_profile_button")
      .last()
      .click({ trial: true })
    // TODO: verify 'Copy address'
  }

  async assertBottomWrap(): Promise<void> {
    await this.popup
      .getByLabel("Main")
      .getByText("Wallet", { exact: true })
      .click({ trial: true })
    await this.popup
      .getByLabel("Main")
      .getByText("NFTs", { exact: true })
      .click({ trial: true })
    await this.popup
      .getByLabel("Main")
      .getByText("Portfolio", { exact: true })
      .click({ trial: true })
    await this.popup
      .getByLabel("Main")
      .getByText("Settings", { exact: true })
      .click({ trial: true })
  }

  /**
   *  The function checks elements of the main page that should always be present.
   */
  async assertCommonElements(
    network: RegExp,
    testnet: boolean,
    accountLabel: RegExp,
  ): Promise<void> {
    await expect(
      this.popup.getByTestId("account_balance_loader"),
    ).not.toBeVisible({ timeout: 60000 })
    await expect(this.popup.getByText("Total account balance")).toBeVisible()
    // TODO: Shared assertions should not verify values. Instead, they
    // should only verify there's a resolved value.
    await expect(this.popup.getByTestId("wallet_balance")).toBeVisible()

    await this.assertTopWrap(network, accountLabel)

    await this.popup
      .getByRole("button", { name: "Send", exact: true })
      .click({ trial: true })
    await this.popup
      .getByRole("button", { name: "Swap", exact: true })
      .click({ trial: true })
    await this.popup
      .getByRole("button", { name: "Receive", exact: true })
      .click({ trial: true })

    if (testnet === false) {
      await this.popup
        .getByTestId("panel_switcher")
        .getByText("NFTs", { exact: true })
        .click({ trial: true })
    }

    await this.popup
      .getByTestId("panel_switcher")
      .getByText("Assets", { exact: true })
      .click({ trial: true })
    await this.popup
      .getByTestId("panel_switcher")
      .getByText("Activity", { exact: true })
      .click({ trial: true })

    await this.assertBottomWrap()
  }

  async assertAnalyticsBanner(): Promise<void> {
    const analyticsBanner = this.popup.locator("div").filter({
      has: this.popup.getByRole("heading", {
        name: "Analytics are enabled",
        exact: true,
      }),
    })
    await expect(
      analyticsBanner.getByText(
        "They help us improve the wallet. You can disable anytime",
        { exact: true },
      ),
    ).toBeVisible()
    await analyticsBanner
      .getByText("Change settings", { exact: true })
      .click({ trial: true })
  }

  async waitForAssetsToLoad(timeout?: number): Promise<void> {
    await expect(this.popup.getByText("Digging deeper")).toHaveCount(0, {
      timeout: timeout ?? 120000,
    })
    await expect(this.popup.locator(".spinner")).toHaveCount(0, {
      timeout: timeout ?? 120000,
    })
  }

  async assertDefaultWalletBanner(): Promise<void> {
    await expect(
      this.popup.getByText("Taho is not your default wallet"),
    ).toBeVisible()
    await this.popup
      .locator(".default_toggle")
      .getByRole("button")
      .click({ trial: true })
  }

  async switchNetwork(network: RegExp): Promise<void> {
    await this.popup.getByTestId("top_menu_network_switcher").last().click()
    await this.popup.getByText(network).click()
    await expect(
      this.popup.getByTestId("top_menu_network_switcher").last(),
    ).toHaveText(network)
  }

  /**
   * Function adding new address to an already imported account.
   */
  async addAddressToAccount(accountLabel: string): Promise<void> {
    /**
     * Open the Accounts slide up.
     */
    await this.popup.getByTestId("top_menu_profile_button").last().click()

    /**
     * Add new address.
     */
    const numberOfAccounts = await this.popup
      .getByTestId("wallet_address_item")
      .count()
    const accountLabelButton = this.popup
      .getByTestId("wallet_title")
      .filter({
        hasText: accountLabel,
      })
      .getByRole("button")
    await accountLabelButton.click()
    await this.popup.getByText(/^Add address$/).click()
    await expect(this.popup.getByTestId("wallet_address_item")).toHaveCount(
      numberOfAccounts + 1,
    )
    await expect(
      this.popup.getByTestId("slide_up_menu").locator(".spinner"),
    ).toHaveCount(0)

    /**
     * Close the Accounts slide up.
     */
    const accountsSlideUp = await this.popup
      .getByTestId("slide_up_menu")
      .filter({ hasText: "Accounts" })
    await expect(accountsSlideUp).toBeVisible()
    await accountsSlideUp
      .getByRole("button", { name: "Close menu" })
      .first()
      .click()
  }

  /**
   * Function switchning to an another account.
   */
  async switchToAddress(
    accountLabel: string,
    addressNo: number, // 1 for the 1st address under the `accountLabel` label, 2 for the 2nd, etc.
    accountName: RegExp, // the name displayed in the top menu after account switching
  ): Promise<void> {
    await this.popup.getByTestId("top_menu_profile_button").last().click()
    await this.popup
      .locator("section")
      .filter({
        hasText: accountLabel,
      })
      .getByTestId("wallet_address_item")
      .nth(addressNo - 1)
      .click()
    await expect(
      this.popup.getByTestId("top_menu_profile_button").last(),
    ).toHaveText(accountName)
  }
}
