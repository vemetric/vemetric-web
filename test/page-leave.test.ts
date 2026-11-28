import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vemetric } from '../src/client';

type Listener = () => void;

describe('Page leave tracking', () => {
  let windowListeners: Map<string, Listener[]>;
  let documentListeners: Map<string, Listener[]>;
  let visibilityState: DocumentVisibilityState;
  let sendBeaconMock: ReturnType<typeof vi.fn>;
  let originalVisibilityDescriptor: PropertyDescriptor | undefined;
  let originalLocation: Location;

  const emitWindow = (eventName: string) => {
    for (const listener of windowListeners.get(eventName) ?? []) {
      listener();
    }
  };

  const emitDocument = (eventName: string) => {
    for (const listener of documentListeners.get(eventName) ?? []) {
      listener();
    }
  };

  const setVisibility = (state: DocumentVisibilityState) => {
    visibilityState = state;
    emitDocument('visibilitychange');
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-21T12:00:00.000Z'));

    originalLocation = { ...window.location };
    window.location = {
      ...window.location,
      hostname: 'example.com',
      protocol: 'https:',
    };

    windowListeners = new Map();
    documentListeners = new Map();
    visibilityState = 'visible';

    window.addEventListener = vi.fn((eventName: string, listener: EventListenerOrEventListenerObject) => {
      const list = windowListeners.get(eventName) ?? [];
      list.push(listener as Listener);
      windowListeners.set(eventName, list);
    }) as typeof window.addEventListener;

    document.addEventListener = vi.fn((eventName: string, listener: EventListenerOrEventListenerObject) => {
      const list = documentListeners.get(eventName) ?? [];
      list.push(listener as Listener);
      documentListeners.set(eventName, list);
    }) as typeof document.addEventListener;

    originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });

    sendBeaconMock = vi.fn();
    navigator.sendBeacon = sendBeaconMock as unknown as typeof navigator.sendBeacon;
  });

  afterEach(() => {
    vi.useRealTimers();
    window.location = originalLocation;
    if (originalVisibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityDescriptor);
    } else {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    vi.clearAllMocks();
  });

  const createClient = (options: Partial<Parameters<Vemetric['init']>[0]> = {}) => {
    const client = new Vemetric();
    vi.spyOn(client as unknown as { sendRequest: () => Promise<void> }, 'sendRequest').mockResolvedValue(undefined);
    client.init({
      token: 'test-token',
      trackOutboundLinks: false,
      trackDataAttributes: false,
      ...options,
    });
    return client;
  };

  const pageLeaveCalls = () => sendBeaconMock.mock.calls.filter(([url]) => String(url).endsWith('/l'));

  it('sends one deduplicated /l beacon as a plain JSON string when hidden and then left via pagehide', () => {
    createClient();

    vi.advanceTimersByTime(15_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);
    const [, body] = pageLeaveCalls()[0];
    expect(typeof body).toBe('string');
    expect(JSON.parse(body)).toMatchObject({
      Token: 'test-token',
      url: 'https://example.com/initial/path',
    });

    // Back-to-back pagehide does not duplicate the beacon
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(1);

    // Closing a tab that stayed hidden does not send another stale /l
    vi.advanceTimersByTime(5 * 60_000);
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(1);
  });

  it('sends /l again after returning to the tab and leaving later', () => {
    createClient();

    vi.advanceTimersByTime(15_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);

    vi.advanceTimersByTime(60_000);
    setVisibility('visible');
    expect(pageLeaveCalls()).toHaveLength(1);

    vi.advanceTimersByTime(20_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(2);
  });

  it('skips /l when hiding within 1 second of a tracked event', async () => {
    const client = createClient();

    vi.advanceTimersByTime(500);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(0);

    setVisibility('visible');
    await client.trackEvent('ClickedCTA');
    vi.advanceTimersByTime(2_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);
  });

  it('does not send /l before any session event or after resetUser', async () => {
    const client = createClient({ trackPageViews: false });

    vi.advanceTimersByTime(10_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(0);

    setVisibility('visible');
    await client.trackEvent('SignedUp');
    vi.advanceTimersByTime(10_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);

    setVisibility('visible');
    await client.resetUser();
    vi.advanceTimersByTime(10_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);
  });

  it('does not send /l for a tab loaded in the background and closed without being viewed', () => {
    visibilityState = 'hidden';
    createClient();

    vi.advanceTimersByTime(30_000);
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(0);
  });
});
