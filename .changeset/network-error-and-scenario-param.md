---
'@waitkit/core': minor
'@waitkit/msw': minor
'@waitkit/cli': minor
'@waitkit/devtools': minor
---

Add a `networkError` effect and the `scenarioParam` option.

- `networkError: { rate? }` fails a matched request before any response arrives, like a dropped connection or an offline device. It runs after `timeout` and before `error`. With `setupWaitKit`, `fetch` rejects with a `WaitKitNetworkError`, a `TypeError` named `TypeError` with the message `Failed to fetch`; `withWaitKit` in `@waitkit/msw` returns `Response.error()`. The outcome kind and settle result are `networkError`, `waitkit list` prints `network error`, and the DevTools activity log shows a `network error` badge.
- `setupWaitKit(config, { scenarioParam: 'waitkit' })` reads `?waitkit=<scenario>` from the page URL at startup, so a link can open the app in a given scenario. An empty value starts with no scenario; an unknown name logs a warning and keeps `config.scenario`. Off by default.
