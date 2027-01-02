/** The part of a message's sender this package reads. */
export type MessageSender = { url?: string }

export type Message = {
  type: string
  channelName?: string
  messageId?: string
  payload?: any
}

/**
 * Listens for runtime messages. Returning true tells the browser that
 * `sendResponse` will be called later.
 */
export type MessageListener = (
  message: Message,
  sender: MessageSender | undefined,
  sendResponse: (response: any) => void,
) => true | undefined | void

/** The part of the browser API this package uses, in its callback form. */
export type BrowserAPI = {
  runtime: {
    getURL: (path: string) => string
    lastError?: { message?: string } | null
    onMessage: { addListener: (listener: MessageListener) => void }
    sendMessage: (
      message: Message,
      options?: object | null,
      callback?: (response: any) => void,
    ) => void
  }
}

/** Returns the global browser API, from `chrome` if there is one. */
export function getBrowserAPI(): BrowserAPI {
  const globals = globalThis as { chrome?: unknown; browser?: unknown }
  const api = globals.chrome || globals.browser

  if (!api) {
    throw new Error("Browser API is not present")
  }

  return api as BrowserAPI
}

/**
 * Returns a function that checks if a message comes from one of this
 * extension's own pages or its background. A content script's sender URL is
 * the web page it runs in, so its messages don't pass.
 */
export function createExtensionSenderCheck(
  browserAPI: BrowserAPI,
): (sender: MessageSender | undefined) => boolean {
  const extensionOrigin = browserAPI.runtime.getURL("")

  return (sender) => Boolean(sender?.url?.startsWith(extensionOrigin))
}
