/** Asks the background to dispatch an action. */
export const DISPATCH_TYPE = "webext.dispatch"

/** Asks the background for its state, and is the type of the answer. */
export const FETCH_STATE_TYPE = "webext.fetch_state"

/** Carries the whole state from the background. */
export const STATE_TYPE = "webext.state"

/** Carries a change to the state from the background. */
export const PATCH_STATE_TYPE = "webext.patch_state"

export const DEFAULT_CHANNEL_NAME = "webext.channel"
