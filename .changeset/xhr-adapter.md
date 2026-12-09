---
'@waitkit/core': minor
---

Add the `xhr` option. `setupWaitKit(config, { xhr: true })` also patches `XMLHttpRequest`, so axios and other XHR-based clients get the same rules, outcomes, and events as `fetch`. A simulated XHR fires the `readystatechange` and progress events of a real request that ended the same way (`load` with the simulated status and body, `error` for `networkError`, `timeout` for `timeout`), and the request's own `timeout` property and `abort()` keep working during a simulated wait. Synchronous XHR is never simulated. Request events now carry `transport: 'fetch' | 'xhr'`. Off by default.
