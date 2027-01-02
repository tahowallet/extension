import Store from "./store/Store"
import createWrapStore from "./wrap-store/wrapStore"
import alias from "./alias/alias"

export type { PatchStrategy } from "./store/Store"
export type { DiffStrategy, DispatchResponder } from "./wrap-store/wrapStore"

export { Store, createWrapStore, alias }
