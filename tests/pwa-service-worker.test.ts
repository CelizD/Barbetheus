// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync('public/sw.js', 'utf8');
function setup() {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const offline = new Response('anonymous offline document');
  const cache = {
    add: vi.fn().mockResolvedValue(undefined),
    match: vi.fn().mockResolvedValue(offline),
  };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    keys: vi
      .fn()
      .mockResolvedValue([
        'barbetheus-shell-v1',
        'barbetheus-pwa-static-v1',
        'barbetheus-pwa-static-v2',
        'other-app',
      ]),
    delete: vi.fn().mockResolvedValue(true),
  };
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  const self = {
    location: { origin: 'https://barbetheus.test' },
    addEventListener: (name: string, callback: (event: Record<string, unknown>) => void) =>
      listeners.set(name, callback),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(), openWindow: vi.fn() },
  };
  class TestRequest {
    constructor(
      readonly url: string,
      readonly options: RequestInit,
    ) {}
  }
  runInNewContext(source, { self, caches, fetch, URL, Request: TestRequest, Response });
  function emit(name: string, details: Record<string, unknown> = {}) {
    const waitUntil = vi.fn();
    const respondWith = vi.fn();
    listeners.get(name)?.({ waitUntil, respondWith, ...details });
    return { waitUntil, respondWith };
  }
  return { emit, cache, caches, fetch, self, offline };
}
describe('MVP service worker isolation', () => {
  it('only installs the static offline document and removes old BARBETHEUS caches', async () => {
    const { emit, cache, caches, self } = setup();
    await emit('install').waitUntil.mock.calls[0]?.[0];
    expect(cache.add).toHaveBeenCalledTimes(1);
    expect(cache.add.mock.calls[0]?.[0]).toMatchObject({
      url: '/offline.html',
      options: { credentials: 'omit', cache: 'reload' },
    });
    expect(self.skipWaiting).toHaveBeenCalled();
    await emit('activate').waitUntil.mock.calls[0]?.[0];
    expect(caches.delete.mock.calls).toEqual([
      ['barbetheus-shell-v1'],
      ['barbetheus-pwa-static-v1'],
    ]);
    expect(self.clients.claim).toHaveBeenCalled();
  });

  it('never intercepts API, mutations, RSC/assets or cross-origin requests', () => {
    const { emit, caches, fetch } = setup();
    for (const request of [
      { url: 'https://barbetheus.test/api/v1/mvp/agenda', mode: 'navigate', method: 'GET' },
      { url: 'https://barbetheus.test/api', mode: 'navigate', method: 'GET' },
      { url: 'https://barbetheus.test/book/demo', mode: 'navigate', method: 'POST' },
      { url: 'https://barbetheus.test/admin?_rsc=abc', mode: 'cors', method: 'GET' },
      { url: 'https://barbetheus.test/_next/static/file.js', mode: 'no-cors', method: 'GET' },
      { url: 'https://other.test/admin', mode: 'navigate', method: 'GET' },
    ]) {
      expect(emit('fetch', { request }).respondWith).not.toHaveBeenCalled();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('fetches navigations without caching and serves only the fixed fallback after failure', async () => {
    const { emit, cache, fetch, offline, caches } = setup();
    const request = { url: 'https://barbetheus.test/admin', mode: 'navigate', method: 'GET' };
    const privateResponse = new Response('private tenant A');
    fetch.mockResolvedValueOnce(privateResponse);
    expect(await emit('fetch', { request }).respondWith.mock.calls[0]?.[0]).toBe(privateResponse);
    expect(fetch).toHaveBeenCalledWith(request, { cache: 'no-store' });
    expect(caches.open).not.toHaveBeenCalled();
    expect(await emit('fetch', { request }).respondWith.mock.calls[0]?.[0]).toBe(offline);
    expect(cache.match).toHaveBeenCalledWith('/offline.html');
    expect(cache.add).not.toHaveBeenCalled();
  });
});
