import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedItem } from '../src/types';

type MockScriptElement = {
  src: string;
  defer: boolean;
  id: string;
  dataset: Record<string, string>;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  parentNode: { removeChild: (el: MockScriptElement) => void } | null;
  getAttribute: (name: string) => string | null;
};

describe('CDN loader offline resilience and queue bounding', () => {
  let scriptsInHead: MockScriptElement[];
  let windowListeners: Map<string, Set<() => void>>;
  let originalDocument: Document;
  let originalWindowAddEventListener: typeof window.addEventListener;
  let originalWindowRemoveEventListener: typeof window.removeEventListener;
  let originalOnLineDescriptor: PropertyDescriptor | undefined;

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
  };

  const emitWindow = (eventName: string) => {
    const listeners = [...(windowListeners.get(eventName) ?? [])];
    for (const listener of listeners) {
      listener();
    }
  };

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));

    scriptsInHead = [];
    windowListeners = new Map();
    originalDocument = globalThis.document;
    originalWindowAddEventListener = window.addEventListener;
    originalWindowRemoveEventListener = window.removeEventListener;
    originalOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');

    delete window.vmtrcq;
    delete window.vmtrc;
    delete window.vmtrcOptions;

    window.addEventListener = vi.fn((eventName: string, listener: EventListenerOrEventListenerObject) => {
      const set = windowListeners.get(eventName) ?? new Set();
      set.add(listener as () => void);
      windowListeners.set(eventName, set);
    }) as typeof window.addEventListener;

    window.removeEventListener = vi.fn((eventName: string, listener: EventListenerOrEventListenerObject) => {
      windowListeners.get(eventName)?.delete(listener as () => void);
    }) as typeof window.removeEventListener;

    const head = {
      appendChild: vi.fn((el: MockScriptElement) => {
        el.parentNode = {
          removeChild: (child: MockScriptElement) => {
            const idx = scriptsInHead.indexOf(child);
            if (idx !== -1) {
              scriptsInHead.splice(idx, 1);
            }
            child.parentNode = null;
          },
        };
        scriptsInHead.push(el);
        return el;
      }),
    };

    const mockDocument = {
      referrer: '',
      currentScript: null,
      head,
      addEventListener: vi.fn(),
      getElementsByTagName: vi.fn((tag: string) => (tag === 'head' ? [head] : [])),
      getElementById: vi.fn((id: string) => scriptsInHead.find((s) => s.id === id) ?? null),
      createElement: vi.fn((): MockScriptElement => {
        const dataset: Record<string, string> = {};
        return {
          src: '',
          defer: false,
          id: '',
          dataset,
          onload: null,
          onerror: null,
          parentNode: null,
          getAttribute: (name: string) => {
            if (!name.startsWith('data-')) {
              return null;
            }
            const camel = name.slice(5).replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
            return dataset[camel] ?? null;
          },
        };
      }),
    };

    vi.stubGlobal('document', mockDocument);
    setOnline(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.stubGlobal('document', originalDocument);
    window.addEventListener = originalWindowAddEventListener;
    window.removeEventListener = originalWindowRemoveEventListener;
    if (originalOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnLineDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).onLine;
    }
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('defers script injection when offline at init() and injects on window online event', async () => {
    setOnline(false);
    const { vemetric } = await import('../src/index');

    expect(
      vemetric.init({
        token: 'test-token',
        baseUrl: 'https://app.reelkit.so',
        appName: 'Reelkit',
        appVersion: '1.2.0',
      }),
    ).toBe(true);
    // Duplicate init() while still offline should be ignored
    expect(
      vemetric.init({
        token: 'test-token',
        baseUrl: 'https://app.reelkit.so',
      }),
    ).toBe(false);

    expect(scriptsInHead).toHaveLength(0);
    expect(window.vmtrcOptions).toMatchObject({
      token: 'test-token',
      baseUrl: 'https://app.reelkit.so',
      appName: 'Reelkit',
      appVersion: '1.2.0',
      sdk: 'web',
    });

    // Going online triggers script injection
    setOnline(true);
    emitWindow('online');

    expect(scriptsInHead).toHaveLength(1);
    expect(scriptsInHead[0].id).toBe('vmtrc-scr');
    expect(scriptsInHead[0].src).toBe('https://cdn.vemetric.com/main.js');
    expect(scriptsInHead[0].dataset.baseUrl).toBe('https://app.reelkit.so');
    expect(scriptsInHead[0].dataset.appName).toBe('Reelkit');
    expect(scriptsInHead[0].dataset.appVersion).toBe('1.2.0');
  });

  it('removes failed script on onerror and retries on next online event when offline', async () => {
    const { vemetric } = await import('../src/index');
    vemetric.init({ token: 'test-token' });

    expect(scriptsInHead).toHaveLength(1);
    const firstScript = scriptsInHead[0];

    // Network drops and script fails
    setOnline(false);
    firstScript.onerror?.();

    expect(scriptsInHead).toHaveLength(0);

    // No backoff timers should fire while offline
    vi.advanceTimersByTime(60_000);
    expect(scriptsInHead).toHaveLength(0);

    // Coming back online retries injection
    setOnline(true);
    emitWindow('online');
    expect(scriptsInHead).toHaveLength(1);
    expect(scriptsInHead[0]).not.toBe(firstScript);
  });

  it('retries with capped backoff on transient onerror while online and stops after onload', async () => {
    const { vemetric } = await import('../src/index');
    vemetric.init({ token: 'test-token' });

    expect(scriptsInHead).toHaveLength(1);

    // Attempt 1 fails -> backoff 2s
    scriptsInHead[0].onerror?.();
    expect(scriptsInHead).toHaveLength(0);

    vi.advanceTimersByTime(1_999);
    expect(scriptsInHead).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(scriptsInHead).toHaveLength(1);

    // Attempt 2 fails -> backoff 4s
    scriptsInHead[0].onerror?.();
    expect(scriptsInHead).toHaveLength(0);

    vi.advanceTimersByTime(3_999);
    expect(scriptsInHead).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(scriptsInHead).toHaveLength(1);

    // Attempt 3 succeeds
    scriptsInHead[0].onload?.();
    vi.advanceTimersByTime(60_000);
    expect(scriptsInHead).toHaveLength(1);
  });

  it('caps backoff retries at 5 attempts while online, then still retries on an online event', async () => {
    const { vemetric } = await import('../src/index');
    vemetric.init({ token: 'test-token' });

    const delays = [2_000, 4_000, 8_000, 16_000, 30_000];
    for (const delay of delays) {
      expect(scriptsInHead).toHaveLength(1);
      scriptsInHead[0].onerror?.();
      expect(scriptsInHead).toHaveLength(0);
      vi.advanceTimersByTime(delay);
    }

    // 6th failure exceeds max retry attempts; no more automatic timer retries
    expect(scriptsInHead).toHaveLength(1);
    scriptsInHead[0].onerror?.();
    expect(scriptsInHead).toHaveLength(0);
    vi.advanceTimersByTime(120_000);
    expect(scriptsInHead).toHaveLength(0);

    // Fresh connectivity transition still retries
    emitWindow('online');
    expect(scriptsInHead).toHaveLength(1);
  });

  it('bounds window.vmtrcq to 50 items while preserving state calls and timestamps', async () => {
    const { vemetric } = await import('../src/index');

    await vemetric.identify({ identifier: 'user_42' });
    for (let i = 0; i < 65; i++) {
      await vemetric.trackEvent(`Event_${i}`);
    }
    await vemetric.trackPageView('/studio');

    expect(window.vmtrcq).toHaveLength(50);
    // identify should not be evicted by older trackEvent items
    expect(window.vmtrcq![0][0]).toBe('identify');
    // Most recent items should be kept at the tail
    expect(window.vmtrcq![48]).toEqual(expect.arrayContaining(['trackEvent', 'Event_64']));
    expect(window.vmtrcq![49]).toEqual(expect.arrayContaining(['trackPageView', '/studio']));
    expect(typeof window.vmtrcq![49]._ts).toBe('number');
  });

  it('skips stale queued events when main.ts loads while preserving recent events, identify, and legacy items', async () => {
    const { Vemetric } = await import('../src/client');
    const initSpy = vi.spyOn(Vemetric.prototype, 'init');
    const trackEventSpy = vi.spyOn(Vemetric.prototype, 'trackEvent').mockResolvedValue(undefined);
    const trackPageViewSpy = vi.spyOn(Vemetric.prototype, 'trackPageView').mockResolvedValue(undefined);
    const identifySpy = vi.spyOn(Vemetric.prototype, 'identify').mockResolvedValue(undefined);

    const now = Date.now();
    const staleIdentify: QueuedItem = Object.assign(['identify', { identifier: 'user_42' }] as QueuedItem, {
      _ts: now - 15 * 60 * 1000,
    });
    const staleEvent: QueuedItem = Object.assign(['trackEvent', 'OldEvent', {}] as QueuedItem, {
      _ts: now - 10 * 60 * 1000,
    });
    const stalePageView: QueuedItem = Object.assign(['trackPageView', '/old-screen'] as QueuedItem, {
      _ts: now - 6 * 60 * 1000,
    });
    const freshPageView: QueuedItem = Object.assign(['trackPageView', '/studio'] as QueuedItem, {
      _ts: now - 30 * 1000,
    });
    const freshEvent: QueuedItem = Object.assign(['trackEvent', 'RecentEvent', {}] as QueuedItem, {
      _ts: now - 10 * 1000,
    });
    const legacyEvent: QueuedItem = ['trackEvent', 'LegacyEvent', {}];

    window.vmtrcq = [staleIdentify, staleEvent, stalePageView, freshPageView, freshEvent, legacyEvent];

    const scriptEl = document.createElement('script') as unknown as MockScriptElement;
    scriptEl.dataset.token = 'test-token';
    scriptEl.dataset.baseUrl = 'https://app.reelkit.so';
    scriptEl.dataset.trackPageViews = 'false';
    Object.defineProperty(document, 'currentScript', {
      configurable: true,
      value: scriptEl,
    });

    await import('../src/main');

    expect(initSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'test-token',
        baseUrl: 'https://app.reelkit.so',
        trackPageViews: false,
      }),
    );

    expect(identifySpy).toHaveBeenCalledTimes(1);
    expect(identifySpy).toHaveBeenCalledWith({ identifier: 'user_42' });

    expect(trackPageViewSpy).toHaveBeenCalledTimes(1);
    expect(trackPageViewSpy).toHaveBeenCalledWith('/studio');

    expect(trackEventSpy).toHaveBeenCalledTimes(2);
    expect(trackEventSpy).toHaveBeenNthCalledWith(1, 'RecentEvent', {});
    expect(trackEventSpy).toHaveBeenNthCalledWith(2, 'LegacyEvent', {});
    expect(window.vmtrcq).toHaveLength(0);
  });

  it('preserves active virtual path from skipped stale trackPageView for subsequent fresh events', async () => {
    const { Vemetric } = await import('../src/client');
    const sendRequestSpy = vi
      .spyOn(Vemetric.prototype as unknown as { sendRequest: (...args: unknown[]) => Promise<void> }, 'sendRequest')
      .mockResolvedValue(undefined);

    const now = Date.now();
    const stalePageView: QueuedItem = Object.assign(['trackPageView', '/studio'] as QueuedItem, {
      _ts: now - 10 * 60 * 1000,
    });
    const freshEvent: QueuedItem = Object.assign(['trackEvent', 'ExportVideo', {}] as QueuedItem, {
      _ts: now - 5 * 1000,
    });

    window.vmtrcq = [stalePageView, freshEvent];

    const scriptEl = document.createElement('script') as unknown as MockScriptElement;
    scriptEl.dataset.token = 'test-token';
    scriptEl.dataset.baseUrl = 'https://app.reelkit.so';
    scriptEl.dataset.trackPageViews = 'false';
    Object.defineProperty(document, 'currentScript', {
      configurable: true,
      value: scriptEl,
    });

    await import('../src/main');

    expect(sendRequestSpy).toHaveBeenCalledTimes(1);
    expect(sendRequestSpy).toHaveBeenCalledWith(
      '/e',
      expect.objectContaining({
        name: 'ExportVideo',
        url: 'https://app.reelkit.so/studio',
      }),
      expect.any(Object),
    );
  });
});
