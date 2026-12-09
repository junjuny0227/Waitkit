import { validateConfig } from './config';
import { WaitKitConfigError, WaitKitNetworkError, WaitKitTimeoutError } from './errors';
import { normalizeRequest, selectRule } from './matcher';
import { applyOutcome, resolveOutcome } from './outcome';
import type {
  WaitKitChangeReason,
  WaitKitConfig,
  WaitKitController,
  WaitKitEventListener,
  WaitKitEventMap,
  WaitKitEventType,
  WaitKitMatchEvent,
  WaitKitOptions,
  WaitKitOutcome,
  WaitKitRequestEvent,
  WaitKitRule,
  WaitKitSettleResult,
  WaitKitState,
} from './types';
import { createXhrClass } from './xhr';

/** Shared across bundles so a second copy of the package still sees the active controller. */
const ACTIVE_CONTROLLER = Symbol.for('waitkit.activeController');

type GlobalWithController = typeof globalThis & {
  [ACTIVE_CONTROLLER]?: WaitKitController;
};

/**
 * Patches `globalThis.fetch` (and `XMLHttpRequest` with `{ xhr: true }`) so matching requests are delayed, fail, lose the network, or time
 * out.
 *
 * Only one controller is active at a time: calling this again (for example after a hot
 * module reload) disposes the previous controller first.
 */
export function setupWaitKit(
  config: WaitKitConfig = {},
  options: WaitKitOptions = {},
): WaitKitController {
  if (typeof globalThis.fetch !== 'function' || typeof globalThis.Response !== 'function') {
    throw new Error('WaitKit requires globalThis.fetch and globalThis.Response.');
  }

  const issues = validateConfig(config);
  if (issues.length > 0) {
    throw new WaitKitConfigError(issues);
  }

  const host = globalThis as GlobalWithController;
  host[ACTIVE_CONTROLLER]?.dispose();

  const random = options.random ?? Math.random;
  const scenarios = Object.freeze(Object.keys(config.scenarios ?? {}));
  const listeners: { [K in WaitKitEventType]: Set<WaitKitEventListener<K>> } = {
    request: new Set(),
    match: new Set(),
    delayStart: new Set(),
    delayEnd: new Set(),
    error: new Set(),
    settle: new Set(),
    change: new Set(),
  };
  let nextRequestId = 0;
  const originalFetch = globalThis.fetch;
  let state: WaitKitState = Object.freeze({
    enabled: options.enabled ?? true,
    scenario: initialScenario(config.scenario, scenarios, options.scenarioParam),
    disposed: false,
  });

  function emit<K extends WaitKitEventType>(type: K, event: WaitKitEventMap[K]): void {
    for (const listener of listeners[type]) {
      listener(event);
    }
  }

  function update(patch: Partial<WaitKitState>, reason: WaitKitChangeReason): void {
    const previous = state;
    const next = { ...state, ...patch };

    if (
      next.enabled === previous.enabled &&
      next.scenario === previous.scenario &&
      next.disposed === previous.disposed
    ) {
      return;
    }

    state = Object.freeze(next);
    emit('change', { previous, current: state, reason });
  }

  function assertActive(action: string): void {
    if (state.disposed) {
      throw new Error(
        `WaitKit controller was disposed; cannot ${action}. Call setupWaitKit again.`,
      );
    }
  }

  function activeRules(): readonly WaitKitRule[] {
    return state.scenario === undefined
      ? (config.rules ?? [])
      : (config.scenarios?.[state.scenario] ?? []);
  }

  function debug(message: string): void {
    if (options.debug === true) {
      console.info(`[waitkit] ${message}`);
    }
  }

  interface Interception {
    outcome: WaitKitOutcome;
    matchEvent: WaitKitMatchEvent;
    settle: (result: WaitKitSettleResult) => void;
  }

  /**
   * The shared front half of every transport: emits `request`, picks the rule, resolves the
   * outcome, and emits `match`. Returns `undefined` when no rule matches.
   */
  function intercept(requestEvent: WaitKitRequestEvent): Interception | undefined {
    emit('request', requestEvent);

    const rule = selectRule(activeRules(), {
      url: new URL(requestEvent.url),
      method: requestEvent.method,
    });
    if (rule === undefined) return undefined;

    const outcome = resolveOutcome(rule, { random });
    nextRequestId += 1;
    const matchEvent: WaitKitMatchEvent = {
      ...requestEvent,
      id: nextRequestId,
      rule,
      scenario: state.scenario,
      outcome,
    };
    emit('match', matchEvent);
    debug(`${requestEvent.method} ${requestEvent.url} → ${outcome.kind} (+${outcome.delayMs}ms)`);

    let settled = false;
    const settle = (result: WaitKitSettleResult): void => {
      if (settled) return;
      settled = true;
      emit('settle', { ...matchEvent, result });
    };

    return { outcome, matchEvent, settle };
  }

  function hooks(matchEvent: WaitKitMatchEvent) {
    return {
      onDelayStart: () => emit('delayStart', matchEvent),
      onDelayEnd: () => emit('delayEnd', matchEvent),
      onError: (error: Error) => emit('error', { ...matchEvent, error }),
    };
  }

  const patchedFetch: typeof fetch = async (input, init) => {
    if (!state.enabled) {
      return originalFetch.call(globalThis, input, init);
    }

    const request = normalizeRequest(input, init);
    const interception = intercept({
      transport: 'fetch',
      url: request.url.href,
      method: request.method,
      input,
      init,
    });
    if (interception === undefined) {
      return originalFetch.call(globalThis, input, init);
    }

    const { outcome, matchEvent, settle } = interception;

    try {
      const response = await applyOutcome(outcome, {
        request: { method: request.method, url: request.url.href },
        signal: init?.signal ?? (input instanceof Request ? input.signal : undefined),
        passthrough: () => {
          settle('passthrough');
          return originalFetch.call(globalThis, input, init);
        },
        ...hooks(matchEvent),
      });
      settle('error');
      return response;
    } catch (error) {
      // A rejection from the real fetch arrives after `settle('passthrough')` and is ignored here.
      settle(
        error instanceof WaitKitTimeoutError
          ? 'timeout'
          : error instanceof WaitKitNetworkError
            ? 'networkError'
            : 'aborted',
      );
      throw error;
    }
  };

  globalThis.fetch = patchedFetch;

  const originalXhr = options.xhr === true ? readXhr() : undefined;
  const patchedXhr =
    originalXhr === undefined
      ? undefined
      : createXhrClass(originalXhr, ({ method, url }) => {
          if (!state.enabled) return undefined;

          const absolute = normalizeRequest(url, { method }).url.href;
          const interception = intercept({
            transport: 'xhr',
            url: absolute,
            method,
            input: url,
            init: { method },
          });
          if (interception === undefined) return undefined;

          return {
            outcome: interception.outcome,
            url: absolute,
            settle: interception.settle,
            ...hooks(interception.matchEvent),
          };
        });
  if (patchedXhr !== undefined) globalThis.XMLHttpRequest = patchedXhr;

  const controller: WaitKitController = {
    scenarios,
    getState: () => state,
    enable() {
      assertActive('enable');
      update({ enabled: true }, 'enable');
    },
    disable() {
      assertActive('disable');
      update({ enabled: false }, 'disable');
    },
    setScenario(name) {
      assertActive('set a scenario');
      if (!scenarios.includes(name)) {
        throw new Error(
          `WaitKit scenario "${name}" does not exist. Known scenarios: ${scenarios.join(', ') || '(none)'}.`,
        );
      }
      update({ scenario: name }, 'setScenario');
    },
    resetScenario() {
      assertActive('reset the scenario');
      update({ scenario: undefined }, 'resetScenario');
    },
    dispose() {
      if (state.disposed) return;

      // If something patched fetch after us, leave it in place; our patch becomes a passthrough.
      if (globalThis.fetch === patchedFetch) {
        globalThis.fetch = originalFetch;
      }
      if (patchedXhr !== undefined && originalXhr !== undefined && readXhr() === patchedXhr) {
        globalThis.XMLHttpRequest = originalXhr;
      }
      if (host[ACTIVE_CONTROLLER] === controller) {
        delete host[ACTIVE_CONTROLLER];
      }

      update({ enabled: false, disposed: true }, 'dispose');
      for (const set of Object.values(listeners)) set.clear();
    },
    on(type, listener) {
      const set = listeners[type];
      set.add(listener);

      return () => {
        set.delete(listener);
      };
    },
  };

  host[ACTIVE_CONTROLLER] = controller;
  return controller;
}

/** Applies `options.scenarioParam` from the page URL on top of `config.scenario`. */
function initialScenario(
  configured: string | undefined,
  scenarios: readonly string[],
  param: string | undefined,
): string | undefined {
  if (param === undefined || param === '') return configured;

  const search = readLocationSearch();
  if (search === undefined) return configured;

  const requested = new URLSearchParams(search).get(param);
  if (requested === null) return configured;
  if (requested === '') return undefined;
  if (scenarios.includes(requested)) return requested;

  console.warn(
    `[waitkit] ?${param}=${requested} does not name a scenario. Known scenarios: ${scenarios.join(', ') || '(none)'}.`,
  );
  return configured;
}

function readLocationSearch(): string | undefined {
  const location: unknown = Reflect.get(globalThis, 'location');
  if (typeof location !== 'object' || location === null) return undefined;
  const search: unknown = Reflect.get(location, 'search');
  return typeof search === 'string' ? search : undefined;
}

/** `XMLHttpRequest` is missing in Node and other non-browser runtimes. */
function readXhr(): typeof XMLHttpRequest | undefined {
  return typeof globalThis.XMLHttpRequest === 'function' ? globalThis.XMLHttpRequest : undefined;
}
