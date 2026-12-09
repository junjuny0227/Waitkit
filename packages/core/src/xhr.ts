import { WaitKitNetworkError, WaitKitTimeoutError } from './errors';
import { applyOutcome } from './outcome';
import type { WaitKitOutcome, WaitKitSettleResult } from './types';

/** One matched XHR request, prepared by `setupWaitKit` (events, ids, settle bookkeeping). */
export interface XhrSimulation {
  outcome: WaitKitOutcome;
  /** Absolute URL, used in the timeout error message and as `responseURL`. */
  url: string;
  settle: (result: WaitKitSettleResult) => void;
  onDelayStart: () => void;
  onDelayEnd: () => void;
  onError: (error: Error) => void;
}

/** Returns a simulation for a matched request, or `undefined` to leave it to the network. */
export type XhrInterceptor = (request: {
  method: string;
  url: string;
}) => XhrSimulation | undefined;

interface SimulatedResponse {
  readyState: number;
  status: number;
  statusText: string;
  headers: Headers;
  body: ArrayBuffer | null;
  url: string;
}

const UNSENT = 0;
const HEADERS_RECEIVED = 2;
const LOADING = 3;
const DONE = 4;

/** Abort reasons for the pending wait. They never leave this module. */
const ABORTED = Symbol('waitkit.xhr.aborted');
const CLIENT_TIMEOUT = Symbol('waitkit.xhr.timeout');

/**
 * Creates a subclass of `Base` that runs matched requests through Waitkit. Unmatched and
 * synchronous requests use `Base` unchanged. A simulated outcome fires the same
 * `readystatechange` and progress events, in the same order, as a real request that ended
 * the same way, and `abort()` and the `timeout` property keep working during a simulated wait.
 */
export function createXhrClass(
  Base: typeof XMLHttpRequest,
  intercept: XhrInterceptor,
): typeof XMLHttpRequest {
  const read = (target: XMLHttpRequest, key: string): unknown =>
    Reflect.get(Base.prototype, key, target);

  class WaitKitXMLHttpRequest extends Base {
    #method = 'GET';
    #url = '';
    #async = true;
    #pending: AbortController | undefined;
    #settle: XhrSimulation['settle'] | undefined;
    #simulated: SimulatedResponse | undefined;

    override open(
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ): void {
      this.#cancelPending();
      this.#simulated = undefined;
      this.#method = method.toUpperCase();
      this.#url = String(url);
      // Pass the same number of arguments: an explicit `undefined` would mean a synchronous request.
      if (arguments.length <= 2) {
        this.#async = true;
        super.open(method, url);
      } else {
        this.#async = async !== false;
        super.open(method, url, async ?? false, username, password);
      }
    }

    override send(body?: Document | XMLHttpRequestBodyInit | null): void {
      // Synchronous requests cannot wait without blocking, and an unopened request should throw
      // the native InvalidStateError, so both go to the real implementation.
      if (!this.#async || read(this, 'readyState') !== Base.OPENED || this.#pending !== undefined) {
        super.send(body);
        return;
      }

      const simulation = intercept({ method: this.#method, url: this.#url });
      if (simulation === undefined) {
        super.send(body);
        return;
      }

      void this.#simulate(simulation, () => super.send(body));
    }

    override abort(): void {
      if (this.#pending === undefined) {
        super.abort();
        return;
      }

      this.#cancelPending();
      this.#end('abort');
      if (this.#simulated !== undefined) this.#simulated.readyState = UNSENT;
    }

    /** Stops a simulated wait without events (as `open()` does) and settles it as aborted. */
    #cancelPending(): void {
      const pending = this.#pending;
      const settle = this.#settle;
      this.#pending = undefined;
      this.#settle = undefined;
      pending?.abort(ABORTED);
      settle?.('aborted');
    }

    async #simulate(simulation: XhrSimulation, sendForReal: () => void): Promise<void> {
      const pending = new AbortController();
      this.#pending = pending;
      this.#settle = simulation.settle;
      const clientTimeout = this.timeout;
      const timer =
        clientTimeout > 0
          ? setTimeout(() => pending.abort(CLIENT_TIMEOUT), clientTimeout)
          : undefined;

      // A real send() fires loadstart at once. A passthrough fires it when it really sends.
      if (simulation.outcome.kind !== 'passthrough') this.#progress('loadstart', 0, 0);

      try {
        const result = await applyOutcome(simulation.outcome, {
          request: { method: this.#method, url: simulation.url },
          signal: pending.signal,
          passthrough: () => {
            this.#pending = undefined;
            clearTimeout(timer);
            simulation.settle('passthrough');
            sendForReal();
          },
          onDelayStart: simulation.onDelayStart,
          onDelayEnd: simulation.onDelayEnd,
          onError: simulation.onError,
        });

        if (result instanceof Response) {
          const body = await result.arrayBuffer();
          if (this.#pending !== pending) {
            simulation.settle('aborted');
            return;
          }
          this.#pending = undefined;
          simulation.settle('error');
          this.#respond(result, body, simulation.url);
        }
      } catch (error) {
        if (error === ABORTED) {
          simulation.settle('aborted');
          return;
        }

        if (this.#pending === pending) this.#pending = undefined;

        if (error === CLIENT_TIMEOUT) {
          simulation.settle('aborted');
          this.#end('timeout');
        } else if (error instanceof WaitKitTimeoutError) {
          simulation.settle('timeout');
          this.#end('timeout');
        } else if (error instanceof WaitKitNetworkError) {
          simulation.settle('networkError');
          this.#end('error');
        } else {
          simulation.settle('aborted');
          this.#end('error');
        }
      } finally {
        clearTimeout(timer);
      }
    }

    /** HEADERS_RECEIVED → LOADING → DONE, then load and loadend, like a real response. */
    #respond(response: Response, body: ArrayBuffer, url: string): void {
      const simulated: SimulatedResponse = {
        readyState: HEADERS_RECEIVED,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body,
        url,
      };
      this.#simulated = simulated;
      this.#readyStateChange();
      simulated.readyState = LOADING;
      this.#readyStateChange();
      this.#progress('progress', body.byteLength, body.byteLength);
      simulated.readyState = DONE;
      this.#readyStateChange();
      this.#progress('load', body.byteLength, body.byteLength);
      this.#progress('loadend', body.byteLength, body.byteLength);
    }

    /** The request error steps: DONE with status 0, then the given event and loadend. */
    #end(type: 'abort' | 'error' | 'timeout'): void {
      this.#simulated = {
        readyState: DONE,
        status: 0,
        statusText: '',
        headers: new Headers(),
        body: null,
        url: '',
      };
      this.#readyStateChange();
      this.#progress(type, 0, 0);
      this.#progress('loadend', 0, 0);
    }

    #readyStateChange(): void {
      this.dispatchEvent(new Event('readystatechange'));
    }

    #progress(type: string, loaded: number, total: number): void {
      this.dispatchEvent(new ProgressEvent(type, { lengthComputable: total > 0, loaded, total }));
    }

    static {
      const simulatedOf = (target: unknown): SimulatedResponse | undefined =>
        typeof target === 'object' && target !== null && #simulated in target
          ? target.#simulated
          : undefined;

      const hasHeaders = (simulated: SimulatedResponse) => simulated.readyState >= HEADERS_RECEIVED;

      const accessors: Record<string, (this: XMLHttpRequest) => unknown> = {
        readyState() {
          return simulatedOf(this)?.readyState ?? read(this, 'readyState');
        },
        status() {
          const simulated = simulatedOf(this);
          if (simulated === undefined) return read(this, 'status');
          return hasHeaders(simulated) ? simulated.status : 0;
        },
        statusText() {
          const simulated = simulatedOf(this);
          if (simulated === undefined) return read(this, 'statusText');
          return hasHeaders(simulated) ? simulated.statusText : '';
        },
        responseURL() {
          const simulated = simulatedOf(this);
          if (simulated === undefined) return read(this, 'responseURL');
          return hasHeaders(simulated) ? simulated.url : '';
        },
        responseText() {
          const simulated = simulatedOf(this);
          if (simulated === undefined) return read(this, 'responseText');
          if (this.responseType !== '' && this.responseType !== 'text') {
            throw new DOMException(
              "The value is only accessible if the object's 'responseType' is '' or 'text'.",
              'InvalidStateError',
            );
          }
          return simulated.readyState >= LOADING ? decode(simulated.body) : '';
        },
        response() {
          const simulated = simulatedOf(this);
          if (simulated === undefined) return read(this, 'response');
          return responseFor(this.responseType, simulated);
        },
        responseXML() {
          return simulatedOf(this) === undefined ? read(this, 'responseXML') : null;
        },
      };

      for (const [key, get] of Object.entries(accessors)) {
        Object.defineProperty(this.prototype, key, { get, configurable: true });
      }

      Object.defineProperties(this.prototype, {
        getResponseHeader: {
          configurable: true,
          writable: true,
          value(this: XMLHttpRequest, name: string): string | null {
            const simulated = simulatedOf(this);
            if (simulated === undefined) return Base.prototype.getResponseHeader.call(this, name);
            return hasHeaders(simulated) ? simulated.headers.get(name) : null;
          },
        },
        getAllResponseHeaders: {
          configurable: true,
          writable: true,
          value(this: XMLHttpRequest): string {
            const simulated = simulatedOf(this);
            if (simulated === undefined) return Base.prototype.getAllResponseHeaders.call(this);
            if (!hasHeaders(simulated)) return '';
            let lines = '';
            for (const [name, value] of simulated.headers) lines += `${name}: ${value}\r\n`;
            return lines;
          },
        },
      });
    }
  }

  return WaitKitXMLHttpRequest;
}

function decode(body: ArrayBuffer | null): string {
  return body === null ? '' : new TextDecoder().decode(body);
}

function responseFor(type: XMLHttpRequestResponseType, simulated: SimulatedResponse): unknown {
  if (type === '' || type === 'text')
    return simulated.readyState >= LOADING ? decode(simulated.body) : '';
  if (simulated.readyState !== DONE || simulated.body === null) return null;

  switch (type) {
    case 'arraybuffer':
      return simulated.body;
    case 'blob':
      return new Blob([simulated.body], { type: simulated.headers.get('content-type') ?? '' });
    case 'json':
      try {
        const text = decode(simulated.body);
        return text === '' ? null : (JSON.parse(text) as unknown);
      } catch {
        return null;
      }
    default:
      return null;
  }
}
