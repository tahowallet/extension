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

## `webext-redux@4.0.0.patch`

Fixes to the bridge that mirrors the background store into extension pages:

1. **Patches apply once.** Every state message carries an ID, and the
   receiving store drops IDs it has already seen. Applying a diff twice could
   leave the UI store in an invalid state.
2. **No patches before the initial state.** The store ignores patches until it
   has its initial state, and its ready promise resolves only once.
3. **Deserialize everything.** The configured deserializer also runs on the
   initial state fetch and on dispatch responses, not only on broadcast
   updates.
4. **Only this extension can talk to the store.** The background ignores
   state requests and dispatches unless the sender's URL starts with
   `runtime.getURL("")`, this extension's own origin. A content script's
   sender URL is the page it runs in, so neither another extension nor a
   tampered content script can dispatch actions or fetch state.

**Remove when:** webext-redux is replaced. Upstream is unmaintained at v4.
