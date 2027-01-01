import type { Message } from "./util"

/** Turns a message payload into what is sent, or back again. */
export type PayloadTransformer = (payload: any) => unknown

/**
 * Returns a copy of the message with its payload transformed. Messages without
 * a payload are only copied.
 */
export const transformPayload = (
  message: Message,
  transformer: PayloadTransformer,
): Message => ({
  ...message,
  ...(message.payload ? { payload: transformer(message.payload) } : {}),
})
