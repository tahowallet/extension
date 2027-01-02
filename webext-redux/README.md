# webext-redux

Mirrors the background's Redux store into extension pages. The background
wraps its store with `createWrapStore`. Each page creates a `Store`, which
keeps a copy of the state and sends the actions it's given to the background,
where `alias` can replace them with others, such as thunks.

This started as [webext-redux](https://github.com/tshaddix/webext-redux) 4.0.0
by Tyler Shaddix, the last release of a project that is no longer maintained.
It is under the MIT license, in `LICENSE`. It differs from upstream in these
ways:

1. **Patches apply once.** Every state message carries an ID, and the
   receiving store drops IDs it has already seen. Applying a diff twice could
   leave the UI store in an invalid state.
2. **No patches before the initial state.** The store ignores patches until it
   has its initial state.
3. **Serialize everything.** The serializer and deserializer also run on the
   initial state fetch, and the deserializer on dispatch responses, not only
   on broadcast updates.
4. **Diff strategies can send patches later.** A diff strategy receives a
   function that sends a patch, so it can batch updates.
5. **Only this extension's pages can talk to the background store.** The
   background ignores state requests and dispatches unless the sender's URL
   starts with `runtime.getURL("")`, this extension's own origin. A content
   script's sender URL is the page it runs in, so a content script can't
   dispatch actions or fetch state.
6. **State goes to extension pages only.** The background doesn't send state
   to tabs, where content scripts run.
7. **Only what Taho uses.** The bundled diff strategies, `applyMiddleware` and
   the default options are gone, and the types come from the extension's own
   version of Redux Toolkit.
