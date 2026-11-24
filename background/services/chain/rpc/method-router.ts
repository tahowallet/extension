import {
  ARBITRUM_ONE,
  BOAR_ALCHEMY_UNSUPPORTED_CHAIN_IDS,
  OPTIMISM,
} from "../../../constants"
import { ALCHEMY_CAPABILITY_NAMESPACE } from "../../../networks"

export type PoolName = "methodSpecific" | "managed" | "standard" | string

/**
 * Sends methods matching `methodPrefixes` (every method, when absent) to
 * `pool`, except those matching `excludedPrefixes`. If every endpoint in
 * `pool` fails, `fallbackPool` gets a turn.
 */
export type RouteRule = {
  methodPrefixes?: readonly string[]
  excludedPrefixes?: readonly string[]
  pool: PoolName
  fallbackPool?: PoolName
}

/**
 * Methods that go to the managed endpoint (Boar) rather than the walk. Names
 * can be prefixes, which covers namespaces like `alchemy_`.
 */
export const MANAGED_ENDPOINT_METHODS = {
  everyChain: [
    // Alchemy's enhanced APIs.
    ALCHEMY_CAPABILITY_NAMESPACE,
    // Broadcasts always go to Boar.
    "eth_sendRawTransaction",
    // Generic HTTP endpoints don't support it, but dapps need it.
    "eth_subscribe",
    // To be safe when setting up a transaction.
    "eth_estimateGas",
    // Boar caps a query at 10000 blocks; transfer scans learn the cap from
    // its errors and fit their ranges to it.
    "eth_getLogs",
    // Prefer Boar for simulation where available.
    "eth_simulateV1",
  ],
  // Ankr has trouble with these, and Uniswap uses them heavily.
  [OPTIMISM.chainID]: ["eth_call"],
  [ARBITRUM_ONE.chainID]: ["eth_call"],
} as const satisfies Record<string, readonly string[]>

/**
 * Managed methods that public HTTP endpoints can't serve, so they never fall
 * back to the standard pool. Everything else pinned to the managed endpoint
 * does, so a failing Boar doesn't take those methods down with it.
 */
const MANAGED_ONLY_METHODS: readonly string[] = [
  ALCHEMY_CAPABILITY_NAMESPACE,
  "eth_subscribe",
]

/** The methods pinned to the managed endpoint on `chainID`. */
export function managedEndpointMethods(chainID: string): string[] {
  const methods: string[] = [
    ...MANAGED_ENDPOINT_METHODS.everyChain,
    ...((
      MANAGED_ENDPOINT_METHODS as Record<string, readonly string[] | undefined>
    )[chainID] ?? []),
  ]

  return BOAR_ALCHEMY_UNSUPPORTED_CHAIN_IDS.has(chainID)
    ? methods.filter((method) => method !== ALCHEMY_CAPABILITY_NAMESPACE)
    : methods
}

const matchesAny = (method: string, prefixes: readonly string[]) =>
  prefixes.some((prefix) => method.startsWith(prefix))

export function capabilityPoolName(namespace: string): PoolName {
  return `capability:${namespace}`
}

/**
 * The routing rules for a chain, most specific first: method-specific
 * endpoints, then capability namespaces, then methods pinned to the managed
 * endpoint, then the standard walk.
 */
export function routeRulesFor({
  chainID,
  methodSpecificMethods,
  capabilityNamespaces,
  hasManagedEndpoint,
}: {
  chainID: string
  /** `undefined` when there are no method-specific endpoints; `[]` means all. */
  methodSpecificMethods: readonly string[] | undefined
  capabilityNamespaces: readonly string[]
  hasManagedEndpoint: boolean
}): RouteRule[] {
  const managedMethods = hasManagedEndpoint
    ? managedEndpointMethods(chainID)
    : []
  const rules: RouteRule[] = []

  if (methodSpecificMethods !== undefined) {
    rules.push({
      methodPrefixes:
        methodSpecificMethods.length > 0 ? methodSpecificMethods : undefined,
      // Alchemy methods have only ever been served by Alchemy-capable
      // endpoints.
      excludedPrefixes: [ALCHEMY_CAPABILITY_NAMESPACE],
      pool: "methodSpecific",
    })
  }

  capabilityNamespaces.forEach((namespace) => {
    rules.push({
      methodPrefixes: [namespace],
      pool: capabilityPoolName(namespace),
      fallbackPool: matchesAny(namespace, managedMethods)
        ? "managed"
        : undefined,
    })
  })

  const managedOnly = managedMethods.filter((method) =>
    MANAGED_ONLY_METHODS.includes(method),
  )
  const managedWithFallback = managedMethods.filter(
    (method) => !MANAGED_ONLY_METHODS.includes(method),
  )
  if (managedOnly.length > 0) {
    rules.push({ methodPrefixes: managedOnly, pool: "managed" })
  }
  if (managedWithFallback.length > 0) {
    rules.push({
      methodPrefixes: managedWithFallback,
      pool: "managed",
      fallbackPool: "standard",
    })
  }

  rules.push({ pool: "standard" })

  return rules
}

/** The first rule matching `method`; the last rule should match everything. */
export function ruleForMethod(
  rules: readonly RouteRule[],
  method: string,
): RouteRule {
  const rule = rules.find(
    ({ methodPrefixes, excludedPrefixes = [] }) =>
      (methodPrefixes === undefined || matchesAny(method, methodPrefixes)) &&
      !matchesAny(method, excludedPrefixes),
  )

  if (rule === undefined) {
    throw new Error(`No route for ${method}`)
  }

  return rule
}
