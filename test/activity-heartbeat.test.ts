import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vemetric } from '../src/client';

type Listener = () => void;

describe('Activity heartbeats and page leave', () => {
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

  it('sends periodic heartbeats via /l while visible and active', () => {
    createClient();

    expect(pageLeaveCalls()).toHaveLength(0);

    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(1);

    // Keep user active before idle timeout
    vi.advanceTimersByTime(30_000);
    emitWindow('scroll');
    vi.advanceTimersByTime(30_000);
    expect(pageLeaveCalls()).toHaveLength(2);
  });

  it('stops heartbeating after the idle timeout and resumes on user interaction', () => {
    createClient();

    // Heartbeats at 60s and 120s; at 180s the user has been idle for 3 minutes
    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(1);

    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(2);

    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(2);

    // No further heartbeats while idle, and closing an idle tab does not send a stale /l
    vi.advanceTimersByTime(5 * 60_000);
    expect(pageLeaveCalls()).toHaveLength(2);

    // User interacts again after being idle -> immediately extends session and resumes heartbeats
    emitWindow('pointerdown');
    expect(pageLeaveCalls()).toHaveLength(3);

    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(4);
  });

  it('does not send a final /l when an idle tab is later hidden or closed', () => {
    createClient();

    vi.advanceTimersByTime(4 * 60_000);
    expect(pageLeaveCalls()).toHaveLength(2);

    setVisibility('hidden');
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(2);
  });

  it('pauses heartbeats when hidden, sends one deduplicated final /l, and resumes when visible', () => {
    createClient();

    vi.advanceTimersByTime(15_000);
    setVisibility('hidden');
    expect(pageLeaveCalls()).toHaveLength(1);

    // Immediate pagehide after visibilitychange does not duplicate the beacon
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(1);

    // Stay hidden for 2 minutes: no heartbeats while hidden
    vi.advanceTimersByTime(2 * 60_000);
    expect(pageLeaveCalls()).toHaveLength(1);

    // Closing while still hidden does not extend the session
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(1);

    // Returning to the tab after >= 60s sends an immediate heartbeat and resumes cadence
    setVisibility('visible');
    expect(pageLeaveCalls()).toHaveLength(2);

    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(3);
  });

  it('resets the heartbeat schedule when another event is tracked', async () => {
    const client = createClient();

    vi.advanceTimersByTime(45_000);
    await client.trackEvent('ClickedCTA');

    // Only 15s after the event -> no redundant heartbeat yet
    vi.advanceTimersByTime(15_000);
    expect(pageLeaveCalls()).toHaveLength(0);

    // 60s after the event -> heartbeat fires
    vi.advanceTimersByTime(45_000);
    expect(pageLeaveCalls()).toHaveLength(1);
  });

  it('does not send heartbeats before any session event is tracked or after resetUser', async () => {
    const client = createClient({ trackPageViews: false });

    vi.advanceTimersByTime(2 * 60_000);
    expect(pageLeaveCalls()).toHaveLength(0);

    await client.trackEvent('SignedUp');
    vi.advanceTimersByTime(60_000);
    expect(pageLeaveCalls()).toHaveLength(1);

    await client.resetUser();
    vi.advanceTimersByTime(2 * 60_000);
    expect(pageLeaveCalls()).toHaveLength(1);
  });

  it('does not send heartbeats or final leave for a tab loaded in the background and never viewed', () => {
    visibilityState = 'hidden';
    createClient();

    vi.advanceTimersByTime(30_000);
    emitWindow('pagehide');
    expect(pageLeaveCalls()).toHaveLength(0);
  });
});
