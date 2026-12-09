// @vitest-environment jsdom
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { WaitKitConfig, WaitKitController, WaitKitEventMap } from '../src';
import { setupWaitKit } from '../src';

let server: Server;
let origin = '';
let hits: string[] = [];
const NativeXhr = globalThis.XMLHttpRequest;
let controller: WaitKitController | undefined;

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.writeHead(200, {
      'access-control-allow-origin': '*',
      'content-type': 'application/json',
    });
    response.end(JSON.stringify({ from: 'network' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  hits = [];
});

function setup(config: WaitKitConfig, xhr = true): WaitKitController {
  controller = setupWaitKit(config, { xhr });
  return controller;
}

function record<K extends keyof WaitKitEventMap>(c: WaitKitController, type: K) {
  const events: WaitKitEventMap[K][] = [];
  c.on(type, (event) => events.push(event));
  return events;
}

interface Sent {
  xhr: XMLHttpRequest;
  /** Event types in order; readystatechange is written as `rs<readyState>`. */
  events: string[];
  done: Promise<void>;
}

interface SendOptions {
  method?: string;
  responseType?: XMLHttpRequestResponseType;
  timeout?: number;
}

function send(path: string, options: SendOptions = {}): Sent {
  const { method = 'GET', responseType = '', timeout = 0 } = options;
  const xhr = new XMLHttpRequest();
  const events: string[] = [];
  xhr.addEventListener('readystatechange', () => events.push(`rs${xhr.readyState}`));
  const done = new Promise<void>((resolve) => {
    for (const type of ['loadstart', 'progress', 'load', 'error', 'abort', 'timeout']) {
      xhr.addEventListener(type, () => events.push(type));
    }
    xhr.addEventListener('loadend', () => {
      events.push('loadend');
      resolve();
    });
  });
  xhr.open(method, `${origin}${path}`);
  xhr.responseType = responseType;
  xhr.timeout = timeout;
  xhr.send();
  return { xhr, events, done };
}

describe('XMLHttpRequest patch', () => {
  it('leaves XMLHttpRequest alone unless xhr is true', () => {
    setup({ rules: [{ url: '*', delay: 10 }] }, false);
    expect(globalThis.XMLHttpRequest).toBe(NativeXhr);
  });

  it('patches with a subclass and restores the original on dispose', () => {
    const c = setup({ rules: [] });
    expect(globalThis.XMLHttpRequest).not.toBe(NativeXhr);
    expect(new XMLHttpRequest()).toBeInstanceOf(NativeXhr);
    expect(XMLHttpRequest.DONE).toBe(4);

    c.dispose();
    expect(globalThis.XMLHttpRequest).toBe(NativeXhr);
  });

  it('sends unmatched requests to the network unchanged', async () => {
    setup({ rules: [{ url: '/other', error: {} }] });

    const { xhr, done } = send('/users');
    await done;

    expect(xhr.status).toBe(200);
    expect(JSON.parse(xhr.responseText)).toEqual({ from: 'network' });
    expect(hits).toEqual(['GET /users']);
  });

  it('delays a matched request, then sends it for real', async () => {
    const c = setup({ rules: [{ url: '/users', delay: 60 }] });
    const settles = record(c, 'settle');
    const started = performance.now();

    const { xhr, done } = send('/users');
    expect(xhr.readyState).toBe(XMLHttpRequest.OPENED);
    await done;

    expect(performance.now() - started).toBeGreaterThanOrEqual(55);
    expect(xhr.status).toBe(200);
    expect(hits).toEqual(['GET /users']);
    expect(settles.map((event) => event.result)).toEqual(['passthrough']);
  });

  it('answers with the simulated error response and real XHR events', async () => {
    const c = setup({
      rules: [
        {
          url: '/users',
          method: 'POST',
          error: { status: 503, statusText: 'Down', headers: { 'x-a': '1' }, body: { m: 'down' } },
        },
      ],
    });
    const settles = record(c, 'settle');

    const { xhr, events, done } = send('/users', { method: 'POST' });
    await done;

    expect(events).toEqual([
      'rs1',
      'loadstart',
      'rs2',
      'rs3',
      'progress',
      'rs4',
      'load',
      'loadend',
    ]);
    expect(xhr.status).toBe(503);
    expect(xhr.statusText).toBe('Down');
    expect(xhr.responseURL).toBe(`${origin}/users`);
    expect(JSON.parse(xhr.responseText)).toEqual({ m: 'down' });
    expect(xhr.getResponseHeader('content-type')).toBe('application/json');
    expect(xhr.getAllResponseHeaders()).toBe('content-type: application/json\r\nx-a: 1\r\n');
    expect(hits).toEqual([]);
    expect(settles.map((event) => event.result)).toEqual(['error']);
  });

  it('decodes the simulated body by responseType', async () => {
    setup({ rules: [{ url: '/users', error: { status: 404, body: { m: 'missing' } } }] });

    const json = send('/users', { responseType: 'json' });
    const buffer = send('/users', { responseType: 'arraybuffer' });
    await Promise.all([json.done, buffer.done]);

    expect(json.xhr.response).toEqual({ m: 'missing' });
    expect(() => json.xhr.responseText).toThrow(DOMException);
    expect(new TextDecoder().decode(buffer.xhr.response as ArrayBuffer)).toBe('{"m":"missing"}');
  });

  it('fails with an error event and status 0 for networkError', async () => {
    const c = setup({ rules: [{ url: '/users', networkError: {} }] });
    const settles = record(c, 'settle');

    const { xhr, events, done } = send('/users');
    await done;

    expect(events).toEqual(['rs1', 'loadstart', 'rs4', 'error', 'loadend']);
    expect(xhr.status).toBe(0);
    expect(xhr.responseText).toBe('');
    expect(xhr.getAllResponseHeaders()).toBe('');
    expect(hits).toEqual([]);
    expect(settles.map((event) => event.result)).toEqual(['networkError']);
  });

  it('ends with a timeout event after a simulated timeout', async () => {
    const c = setup({ rules: [{ url: '/users', timeout: { ms: 40 } }] });
    const settles = record(c, 'settle');

    const { events, done } = send('/users');
    await done;

    expect(events).toEqual(['rs1', 'loadstart', 'rs4', 'timeout', 'loadend']);
    expect(settles.map((event) => event.result)).toEqual(['timeout']);
  });

  it('fires the XHR timeout when it is shorter than the simulated wait', async () => {
    const c = setup({ rules: [{ url: '/users', delay: 5000 }] });
    const settles = record(c, 'settle');

    const { events, done } = send('/users', { timeout: 40 });
    await done;

    expect(events).toEqual(['rs1', 'rs4', 'timeout', 'loadend']);
    expect(hits).toEqual([]);
    expect(settles.map((event) => event.result)).toEqual(['aborted']);
  });

  it('aborts a simulated wait like a real request', async () => {
    const c = setup({ rules: [{ url: '/users', delay: 5000 }] });
    const settles = record(c, 'settle');

    const { xhr, events, done } = send('/users');
    xhr.abort();
    await done;

    expect(events).toEqual(['rs1', 'rs4', 'abort', 'loadend']);
    expect(xhr.readyState).toBe(XMLHttpRequest.UNSENT);
    expect(xhr.status).toBe(0);
    expect(hits).toEqual([]);
    expect(settles.map((event) => event.result)).toEqual(['aborted']);
  });

  it('emits the same events as fetch, marked with transport xhr', async () => {
    const c = setup({ rules: [{ url: '/users', delay: 10 }] });
    const requests = record(c, 'request');
    const order: string[] = [];
    for (const type of ['match', 'delayStart', 'delayEnd', 'settle'] as const) {
      c.on(type, () => order.push(type));
    }

    await send('/users?page=2').done;

    expect(requests).toEqual([
      expect.objectContaining({
        transport: 'xhr',
        method: 'GET',
        url: `${origin}/users?page=2`,
        input: `${origin}/users?page=2`,
        init: { method: 'GET' },
      }),
    ]);
    expect(order).toEqual(['match', 'delayStart', 'delayEnd', 'settle']);
  });

  it('sends every request to the network while disabled', async () => {
    const c = setup({ rules: [{ url: '/users', error: {} }] });
    c.disable();

    const { xhr, done } = send('/users');
    await done;

    expect(xhr.status).toBe(200);
    expect(hits).toEqual(['GET /users']);
  });
});
