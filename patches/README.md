# Dependency patches

bun applies these patches on install; `patchedDependencies` in `package.json`
lists them. This file records why each one exists and when it can go.

## `@ethersproject%2Fproviders@5.7.2.patch`

Lets local development run against a mainnet fork. When
`USE_MAINNET_FORK=true`, the Alchemy provider talks to `MAINNET_FORK_URL`
(`http://127.0.0.1:8545` in `.env.defaults`) and `getNetwork()` reports chain
ID 1. Without that flag it does nothing.

**Remove when:** `@ethersproject/providers` is replaced, or fork testing no
longer goes through the Alchemy provider.

## `jsan@3.1.14.patch`

Teaches jsan, which the Redux devtools use to serialize state, to encode
`BigInt`s as `{ B_I_G_I_N_T: "..." }`. That's the same format as our own
`encodeJSON`, so the devtools can show the store instead of throwing on the
first token amount.

**Remove when:** jsan handles `BigInt` itself, or the devtools stop using it.
