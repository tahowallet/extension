import type {
  BrowserAPI,
  Message,
  MessageListener,
  MessageSender,
} from "../src/util"

export const EXTENSION_ORIGIN = "chrome-extension://taho/"

/** This extension's popup, as the sender of a message. */
export const POPUP: MessageSender = { url: `${EXTENSION_ORIGIN}popup.html` }

/** This extension's background, as the sender of a message. */
export const BACKGROUND: MessageSender = {
  url: `${EXTENSION_ORIGIN}background.js`,
}

/** Senders whose messages must be ignored. */
export const OTHER_SENDERS: [string, MessageSender | undefined][] = [
  ["a content script", { url: "https://dapp.test/" }],
  [
    "a page whose address contains the extension's",
    { url: `https://dapp.test/${EXTENSION_ORIGIN}` },
  ],
  ["another extension", { url: "chrome-extension://other/popup.html" }],
  ["a sender without a URL", {}],
  ["no sender", undefined],
]

/**
 * Replaces the global browser API for the current test, and returns what the
 * code under test sent and a way to send it messages.
 */
export function installFakeBrowser() {
  const listeners: MessageListener[] = []
  const sendMessage = jest.fn<BrowserAPI["runtime"]["sendMessage"]>()
  const tabsSendMessage = jest.fn()
  const runtime: BrowserAPI["runtime"] = {
    getURL: (path) => `${EXTENSION_ORIGIN}${path}`,
    onMessage: { addListener: (listener) => listeners.push(listener) },
    sendMessage,
  }

  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime,
    tabs: {
      query: (_: unknown, callback: (tabs: { id: number }[]) => void) =>
        callback([{ id: 1 }]),
      sendMessage: tabsSendMessage,
    },
  }

  return {
    runtime,
    sendMessage,
    tabsSendMessage,
    restore: () => {
      globalThis.chrome = originalChrome
    },
    /**
     * Delivers a message to every listener. Returns the response function and
     * whether any listener asked the browser to wait for a response.
     */
    deliver: async (message: Message, sender: MessageSender | undefined) => {
      const sendResponse = jest.fn()
      const willRespond = listeners
        .map((listener) => listener(message, sender, sendResponse))
        .includes(true)
      // Deferred listeners handle messages in a microtask.
      await Promise.resolve()
      return { sendResponse, willRespond }
    },
  }
}
