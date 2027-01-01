import type { AnyAction, Middleware } from "@reduxjs/toolkit"

/**
 * Middleware that replaces actions before they reach the store.
 *
 * @param aliases Functions that return the action to use in place of the one
 *        they're given, by the type of the action they replace.
 */
export default function alias(
  // oxlint-disable-next-line typescript/no-explicit-any -- each alias takes its own action type
  aliases: Record<string, (action: any) => unknown>,
): Middleware {
  return () => (next) => (action: AnyAction) => {
    const replace = aliases[action.type]

    return next(replace ? (replace(action) as AnyAction) : action)
  }
}
