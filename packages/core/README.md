# @waitkit/core

Development-only network simulation for `fetch` and, with `{ xhr: true }`, `XMLHttpRequest`
(axios). Matching requests are delayed, answered with a
simulated error response, failed as if the network dropped, or left hanging until they time out,
so loading, error, offline, timeout, and retry states can be tested on purpose.

```sh
npm install -D @waitkit/core
```

## Quick start

```ts
// waitkit.config.ts
import { defineConfig } from '@waitkit/core';

export default defineConfig({
  rules: [{ url: '/api/*', delay: [200, 600] }],
  scenarios: {
    'server-error': [{ url: '/api/*', error: { status: 500, body: { message: 'Boom' } } }],
    flaky: [{ url: '/api/orders', method: 'POST', error: { rate: 0.3, status: 503 } }],
    timeout: [{ url: '/api/*', timeout: { ms: 5000 } }],
    offline: [{ url: '/api/*', networkError: {} }],
  },
});
```

```ts
// main.ts
import { setupWaitKit } from '@waitkit/core';

import config from './waitkit.config';

export const waitkit = setupWaitKit(config, { enabled: import.meta.env.DEV });
```

Waitkit is a development tool. Gate it on your environment, or import it dynamically so it is
not part of production bundles:

```ts
if (import.meta.env.DEV) {
  const [{ setupWaitKit }, { default: config }] = await Promise.all([
    import('@waitkit/core'),
    import('./waitkit.config'),
  ]);
  setupWaitKit(config);
}
```

## axios and other XHR clients

`setupWaitKit` patches `fetch` only by default. axios and other XHR-based clients use
`XMLHttpRequest` in the browser, so turn that on too:

```ts
setupWaitKit(config, { enabled: import.meta.env.DEV, xhr: true });
```

Matched XHR requests get the same rules, outcomes, and events (`event.transport` is `'xhr'`), and
behave like a real XHR that ended the same way:

| Effect         | What the XHR does                                                    | axios sees                  |
| -------------- | -------------------------------------------------------------------- | --------------------------- |
| `delay`        | Stays `OPENED`, then sends for real                                  | a slower response           |
| `error`        | `readyState` 2 → 3 → 4, then `load`; `status`, headers, and body set | `ERR_BAD_RESPONSE` and data |
| `networkError` | `readyState` 4 with `status` 0, then `error`                         | `ERR_NETWORK`               |
| `timeout`      | Waits `ms`, then `readyState` 4 and `timeout`                        | `ECONNABORTED`              |

The request's own `timeout` property and `abort()` keep working during a simulated wait, so
`axios.get(url, { timeout: 3000 })` and `AbortController` behave as they do against a slow
server. Synchronous XHR (`open(method, url, false)`) is never simulated, and the option does
nothing where there is no `XMLHttpRequest`. `dispose()` restores the original class.

## Rules

```ts
interface WaitKitRule {
  url: string | RegExp | ((url: URL) => boolean);
  method?: HttpMethod | HttpMethod[];
  delay?: number | [min: number, max: number];
  timeout?: { rate?: number; ms?: number };
  networkError?: { rate?: number };
  error?: {
    rate?: number;
    status?: number;
    statusText?: string;
    headers?: HeadersInit;
    body?: unknown;
  };
}
```

- **The first matching rule wins.** Put specific rules before broad ones.
- **`url` as a string is a path pattern** matched against the whole pathname. `:name` matches one
  segment, `*` matches the rest, the query string is ignored, and a trailing slash is optional.
  `'/api/users'` does not match `/api/users/42`; use `'/api/users/*'` for that. A pattern with a
  scheme (`'https://api.example.com/*'`) also matches the origin.
- **`url` as a RegExp** is tested against the absolute URL. **As a function** it receives the
  parsed `URL`.
- **Effects run in order: `delay`, then `timeout`, then `networkError`, then `error`.** A request
  can be delayed and then fail.
- **`rate` defaults to 1.** `error: { status: 503 }` always fails; `error: { rate: 0.1 }` fails
  one request in ten. `timeout.ms` defaults to 30 000 and `error.status` to 500.
- **Error bodies**: plain objects and arrays are sent as JSON with
  `content-type: application/json` unless you set one. Strings, `Blob`, `ArrayBuffer`, typed
  arrays, `FormData`, and `URLSearchParams` are sent as-is.
- **Timeouts** wait `ms` and then reject with `WaitKitTimeoutError`.
- **Network errors** reject at once, with no response, the way a dropped connection or an offline
  device does. The error is a `WaitKitNetworkError`: a `TypeError` named `TypeError` with the
  message `Failed to fetch`, so code that detects network failures by type, name, or message
  handles it like a real one. Check `instanceof WaitKitNetworkError` to tell them apart.
- **Aborting** a request (`AbortController`) while it is delayed or hanging rejects it at once
  with the signal's reason, like a real `fetch`.

## Scenarios

`rules` apply while no scenario is active. Activating a scenario replaces them with that
scenario's rules; the two are never merged.

```ts
waitkit.setScenario('server-error');
waitkit.resetScenario(); // back to `rules`
waitkit.scenarios; // ['server-error', 'flaky', 'timeout', 'offline']
```

To pick a scenario from the page URL, pass `scenarioParam`. A link such as
`http://localhost:5173/checkout?waitkit=server-error` then opens the page with that scenario
active, which makes a failing state easy to share with QA or a designer:

```ts
setupWaitKit(config, { enabled: import.meta.env.DEV, scenarioParam: 'waitkit' });
```

The parameter is read once, when `setupWaitKit` runs. `?waitkit=` (empty) starts with no
scenario, an unknown name logs a warning and keeps `config.scenario`, and it does nothing where
there is no `location` (Node, tests) or while Waitkit is disabled.

## Controller

| Member                   | Description                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `getState()`             | `{ enabled, scenario, disposed }`. Returns the same object until it changes.                     |
| `enable()` / `disable()` | Pause or resume simulation. While disabled every request goes to the network.                    |
| `setScenario(name)`      | Activate a scenario. Throws for an unknown name.                                                 |
| `resetScenario()`        | Go back to the base `rules`.                                                                     |
| `scenarios`              | Scenario names in declaration order.                                                             |
| `on(type, listener)`     | Subscribe to an event. Returns an unsubscribe function.                                          |
| `dispose()`              | Restore the original `fetch` (and `XMLHttpRequest`). A disposed controller cannot be re-enabled. |

Only one controller is active at a time. Calling `setupWaitKit` again, for example after a hot
module reload, disposes the previous controller first.

### Events

| Event        | When                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| `request`    | Every request while enabled, matched or not; `transport` is `'fetch'` or `'xhr'`                       |
| `match`      | A rule matched; `event.outcome` says what will happen                                                  |
| `delayStart` | Before a delay                                                                                         |
| `delayEnd`   | After a delay                                                                                          |
| `error`      | Before a timeout starts waiting, a network error is thrown, or a simulated error is returned           |
| `settle`     | A simulated request ended: `result` is `passthrough`, `error`, `timeout`, `networkError`, or `aborted` |
| `change`     | `enabled`, `scenario`, or `disposed` changed (`previous`/`current`)                                    |

Events for one simulated request (`match`, `delayStart`, `delayEnd`, `error`, `settle`) carry the same `id`.

## Options

```ts
setupWaitKit(config, {
  enabled: true, // start enabled (default)
  random: Math.random, // replace for deterministic tests
  debug: false, // log simulated requests with console.info
  scenarioParam: undefined, // e.g. 'waitkit' to read ?waitkit=<scenario> at startup
  xhr: false, // also patch XMLHttpRequest (axios)
});
```

Pass a fixed `random` in tests to make delay ranges and rates deterministic:

```ts
setupWaitKit(config, { random: () => 0 }); // every rate above 0 triggers, ranges use their min
```

## Validation

`setupWaitKit` validates the config and throws a `WaitKitConfigError` that lists every problem
with its path, such as `scenarios.flaky[0].error.rate: must be a number between 0 and 1`.
Options removed in 1.0 are reported with their replacement. `validateConfig(config)` returns
the issues without throwing, and `isWaitKitConfig(value)` is its type-guard form.

## Building your own adapter

The decision and its execution are exported separately, so a new transport behaves exactly like
`fetch`:

```ts
import { applyOutcome, resolveOutcome } from '@waitkit/core';

const outcome = resolveOutcome(rule); // { kind: 'passthrough' | 'error' | 'timeout' | 'networkError', delayMs, ... }
const result = await applyOutcome(outcome, {
  request: { method, url },
  signal,
  passthrough: () => sendForReal(),
});
```

## License

Apache-2.0
