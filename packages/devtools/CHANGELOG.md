# @waitkit/devtools

## 1.3.0

### Patch Changes

- Updated dependencies [01419d5]
  - @waitkit/core@1.3.0

## 1.2.0

### Minor Changes

- 1f5c876: Add a `networkError` effect and the `scenarioParam` option.
  
  - `networkError: { rate? }` fails a matched request before any response arrives, like a dropped connection or an offline device. It runs after `timeout` and before `error`. With `setupWaitKit`, `fetch` rejects with a `WaitKitNetworkError`, a `TypeError` named `TypeError` with the message `Failed to fetch`; `withWaitKit` in `@waitkit/msw` returns `Response.error()`. The outcome kind and settle result are `networkError`, `waitkit list` prints `network error`, and the DevTools activity log shows a `network error` badge.
  - `setupWaitKit(config, { scenarioParam: 'waitkit' })` reads `?waitkit=<scenario>` from the page URL at startup, so a link can open the app in a given scenario. An empty value starts with no scenario; an unknown name logs a warning and keeps `config.scenario`. Off by default.

### Patch Changes

- Updated dependencies [1f5c876]
  - @waitkit/core@1.2.0

## 1.1.1

### Patch Changes

- 39f1a22: Point `repository` and `bugs` at the renamed GitHub repository, `junjuny0227/Waitkit`. npm checks `repository.url` against the provenance statement case-sensitively.
- Updated dependencies [39f1a22]
  - @waitkit/core@1.1.1

## 1.1.0

### Minor Changes

- 335c858: Add framework adapters built on a shared, framework-free devtools panel.
  
  - `@waitkit/devtools`: `mountWaitKitDevTools(controller, options?)` mounts the floating panel in plain DOM and returns a `{ update(options), destroy() }` handle. It exports the `WaitKitDevToolsOptions`, `WaitKitDevToolsPosition`, and `WaitKitDevToolsHandle` types and does nothing on the server.
  - `@waitkit/vue` (Vue 3.3+): `waitKitPlugin`, `provideWaitKit`, `useWaitKitController`, `useWaitKit`, `useWaitKitEvent`, and a `WaitKitDevTools` component with the same props as the React one.
  - `@waitkit/svelte` (Svelte 4+): `createWaitKitStore`, `setWaitKitController`, `getWaitKitController`, and the `waitKitDevTools` action (`use:waitKitDevTools={{ controller, ...options }}`).
  - `@waitkit/angular` (Angular 17+, ESM only): `provideWaitKit`, the `WAIT_KIT_CONTROLLER` token, `injectWaitKitController`, `injectWaitKit` (a readonly state signal plus actions), `injectWaitKitEvent`, and `provideWaitKitDevTools(options?)`, which mounts the panel in the browser and removes it when the injector is destroyed.
  - `@waitkit/react`: `WaitKitDevTools` keeps its name and props and is now a thin wrapper over `@waitkit/devtools`.

### Patch Changes

- @waitkit/core@1.1.0
