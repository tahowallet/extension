import type { MessageListener } from "./util"

/**
 * Creates a listener that can be passed to a browser API right away, and that
 * queues messages until `setListener` says what handles them.
 *
 * @param filter Picks the messages this listener handles. The browser is only
 *        told to expect an async response to those.
 */
export function createDeferredListener(
  filter: (...args: Parameters<MessageListener>) => boolean,
): {
  listener: MessageListener
  setListener: (listener: MessageListener) => void
} {
  let setListener: (listener: MessageListener) => void = () => {}
  const whenSet = new Promise<MessageListener>((resolve) => {
    setListener = resolve
  })

  const listener: MessageListener = (message, sender, sendResponse) => {
    if (!filter(message, sender, sendResponse)) {
      return undefined
    }

    whenSet.then((handler) => {
      handler(message, sender, sendResponse)
    })

    // Lets the response be async.
    return true
  }

  return { setListener, listener }
}
