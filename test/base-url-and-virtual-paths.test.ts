import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vemetric, type Options } from '../src/client';

describe('baseUrl, virtual paths, outbound links, and offline handling', () => {
  let originalLocation: Location;
  let originalOnLineDescriptor: PropertyDescriptor | undefined;
  let originalSendBeacon: typeof navigator.sendBeacon;
  let originalDocumentAddEventListener: typeof document.addEventListener;
  let originalWindowAddEventListener: typeof window.addEventListener;
  let originalXhr: typeof XMLHttpRequest;

  const setLocation = (url: string) => {
    const parsed = new URL(url);
    window.location = {
      ...window.location,
      href: url,
      origin: parsed.origin,
      protocol: parsed.protocol,
      host: parsed.host,
      hostname: parsed.hostname,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    };
  };

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
  };

  const createClient = (options: Partial<Options> = {}, spySendRequest = true) => {
    const client = new Vemetric();
    const sendRequestMock = spySendRequest
      ? vi
          .spyOn(client as unknown as { sendRequest: (...args: unknown[]) => Promise<unknown> }, 'sendRequest')
          .mockResolvedValue({})
      : undefined;

    client.init({
      token: 'test-token',
      trackPageViews: false,
      trackOutboundLinks: false,
      trackDataAttributes: false,
      ...options,
    });

    return { client, sendRequestMock };
  };

  beforeEach(() => {
    originalLocation = { ...window.location };
    originalOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    originalSendBeacon = navigator.sendBeacon;
    originalDocumentAddEventListener = document.addEventListener;
    originalWindowAddEventListener = window.addEventListener;
    originalXhr = globalThis.XMLHttpRequest;
    setLocation('https://example.com/initial/path');
    setOnline(true);
    navigator.sendBeacon = vi.fn();
  });

  afterEach(() => {
    window.location = originalLocation;
    if (originalOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnLineDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).onLine;
    }
    navigator.sendBeacon = originalSendBeacon;
    document.addEventListener = originalDocumentAddEventListener;
    window.addEventListener = originalWindowAddEventListener;
    globalThis.XMLHttpRequest = originalXhr;
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  describe('baseUrl URL construction and masking', () => {
    it('replaces window.location.origin with normalized baseUrl while preserving path, query, and hash', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html?project=demo#timeline');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so///',
      });

      await client.trackEvent('OpenedProject');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: 'OpenedProject',
          url: 'https://app.reelkit.so/studio/index.html?project=demo#timeline',
        }),
        expect.any(Object),
      );
    });

    it('supports baseUrl with a subpath prefix', async () => {
      setLocation('http://127.0.0.1:52319/studio');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://reelkit.so/desktop/',
      });

      await client.trackEvent('OpenedDesktop');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          url: 'https://reelkit.so/desktop/studio',
        }),
        expect.any(Object),
      );
    });

    it('applies maskPaths on top of baseUrl URLs', async () => {
      setLocation('http://127.0.0.1:4848/projects/proj_123/clips/clip_99');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
        maskPaths: ['/projects/*/clips/*'],
      });

      await client.trackEvent('EditedClip');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          url: 'https://app.reelkit.so/projects/*/clips/*',
        }),
        expect.any(Object),
      );
    });

    it('replaces file:// OS filesystem path with root path while preserving query and hash', async () => {
      setLocation('file:///Users/alice/Applications/Reelkit.app/index.html?project=demo#timeline');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackEvent('OpenedProject');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: 'OpenedProject',
          url: 'https://app.reelkit.so/?project=demo#timeline',
        }),
        expect.any(Object),
      );
    });

    it('warns and ignores invalid baseUrl values', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      setLocation('https://example.com/page');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'not-a-valid-url',
      });

      await client.trackEvent('Test');

      expect(warnSpy).toHaveBeenCalled();
      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          url: 'https://example.com/page',
        }),
        expect.any(Object),
      );
    });
  });

  describe('ignoreRequest() with baseUrl and allowLocalhost', () => {
    it('blocks file: and localhost/127.0.0.1 when baseUrl is not set', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const xhrSpy = vi.mocked(XMLHttpRequest);

      for (const blockedUrl of [
        'file:///Applications/Reelkit.app/index.html',
        'http://127.0.0.1:4848/studio/index.html',
        'http://localhost:3000/studio',
      ]) {
        xhrSpy.mockClear();
        setLocation(blockedUrl);
        const { client } = createClient({}, false);
        await client.trackEvent('ShouldBeIgnored');
        expect(xhrSpy).not.toHaveBeenCalled();
      }
    });

    it('allows file:, 127.0.0.1, tauri://localhost, and capacitor://localhost when baseUrl is set', async () => {
      const xhrSpy = vi.mocked(XMLHttpRequest);

      for (const webviewUrl of [
        'file:///Applications/Reelkit.app/index.html',
        'http://127.0.0.1:4848/studio/index.html',
        'tauri://localhost/studio',
        'capacitor://localhost/home',
      ]) {
        xhrSpy.mockClear();
        setLocation(webviewUrl);
        const { client } = createClient({ baseUrl: 'https://app.reelkit.so' }, false);
        await client.trackEvent('WebviewEvent');
        expect(xhrSpy).toHaveBeenCalledTimes(1);
      }
    });

    it('respects explicit allowLocalhost: false even when baseUrl is set', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const xhrSpy = vi.mocked(XMLHttpRequest);

      setLocation('http://127.0.0.1:4848/studio/index.html');
      const { client } = createClient({ baseUrl: 'https://app.reelkit.so', allowLocalhost: false }, false);
      await client.trackEvent('DevEvent');

      expect(warnSpy).toHaveBeenCalled();
      expect(xhrSpy).not.toHaveBeenCalled();
    });
  });

  describe('trackPageView(path?) virtual paths', () => {
    it('resolves virtual paths against baseUrl, deduplicates, and propagates to trackEvent and trackPageLeave', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView('/onboarding/step-1');
      await client.trackPageView('/onboarding/step-1'); // duplicate should be skipped
      await client.trackEvent('CompletedStep');
      client.trackPageLeave();

      expect(sendRequestMock).toHaveBeenCalledTimes(2);
      expect(sendRequestMock!.mock.calls[0][1]).toMatchObject({
        name: '$$pageView',
        url: 'https://app.reelkit.so/onboarding/step-1',
      });
      expect(sendRequestMock!.mock.calls[1][1]).toMatchObject({
        name: 'CompletedStep',
        url: 'https://app.reelkit.so/onboarding/step-1',
      });

      const beaconCalls = vi.mocked(navigator.sendBeacon).mock.calls;
      expect(beaconCalls).toHaveLength(1);
      expect(beaconCalls[0][0]).toMatch(/\/l$/);
      expect(JSON.parse(beaconCalls[0][1] as string)).toMatchObject({
        url: 'https://app.reelkit.so/onboarding/step-1',
      });

      // Navigating to another virtual path updates active URL
      await client.trackPageView('export?format=mp4');
      await client.trackEvent('StartedExport');

      expect(sendRequestMock).toHaveBeenCalledTimes(4);
      expect(sendRequestMock!.mock.calls[2][1]).toMatchObject({
        name: '$$pageView',
        url: 'https://app.reelkit.so/export?format=mp4',
      });
      expect(sendRequestMock!.mock.calls[3][1]).toMatchObject({
        name: 'StartedExport',
        url: 'https://app.reelkit.so/export?format=mp4',
      });
    });

    it('resolves virtual paths against window.location.origin when baseUrl is not set', async () => {
      setLocation('https://example.com/nested/app/index.html');
      const { client, sendRequestMock } = createClient();

      await client.trackPageView('/studio');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
          url: 'https://example.com/studio',
        }),
        expect.any(Object),
      );
    });

    it('applies maskPaths to virtual paths while deduplicating on resolved URL', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
        maskPaths: ['/projects/*'],
      });

      await client.trackPageView('/projects/123');
      await client.trackPageView('/projects/123'); // deduplicated
      await client.trackPageView('/projects/456'); // distinct page, same mask
      await client.trackEvent('RenamedProject');

      expect(sendRequestMock).toHaveBeenCalledTimes(3);
      expect(sendRequestMock!.mock.calls[0][1]).toMatchObject({
        name: '$$pageView',
        url: 'https://app.reelkit.so/projects/*',
      });
      expect(sendRequestMock!.mock.calls[1][1]).toMatchObject({
        name: '$$pageView',
        url: 'https://app.reelkit.so/projects/*',
      });
      expect(sendRequestMock!.mock.calls[2][1]).toMatchObject({
        name: 'RenamedProject',
        url: 'https://app.reelkit.so/projects/*',
      });
    });

    it('clears virtual URL when trackPageView() is called without a path', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView('/onboarding');
      await client.trackPageView();
      await client.trackEvent('BackToLocation');

      expect(sendRequestMock!.mock.calls[1][1]).toMatchObject({
        name: '$$pageView',
        url: 'https://app.reelkit.so/studio/index.html',
      });
      expect(sendRequestMock!.mock.calls[2][1]).toMatchObject({
        name: 'BackToLocation',
        url: 'https://app.reelkit.so/studio/index.html',
      });
    });
  });

  describe('enableTrackOutboundLinks() in webview hosts', () => {
    const setupClickCapture = () => {
      const listeners: Array<(e: Event) => void> = [];
      document.addEventListener = vi.fn((eventName: string, listener: EventListenerOrEventListenerObject) => {
        if (eventName === 'click') {
          listeners.push(listener as (e: Event) => void);
        }
      }) as typeof document.addEventListener;

      const clickLink = (href: string) => {
        const anchor = globalThis.document.createElement
          ? globalThis.document.createElement('a')
          : ({
              getAttribute: (name: string) => (name === 'href' ? href : null),
              closest: (selector: string) => (selector === 'a' ? anchor : null),
            } as unknown as HTMLAnchorElement);

        // Make `instanceof Element` succeed in test environment where document is stubbed
        Object.setPrototypeOf(anchor, Element.prototype);
        anchor.getAttribute = (name: string) => (name === 'href' ? href : null);
        anchor.closest = (selector: string) => (selector === 'a' ? anchor : null);

        for (const listener of listeners) {
          listener({ target: anchor } as unknown as Event);
        }
      };

      return { clickLink };
    };

    it('tracks external links without false positives on relative or local host links', () => {
      const { clickLink } = setupClickCapture();
      setLocation('http://127.0.0.1:4848/studio/index.html');
      createClient({
        baseUrl: 'https://app.reelkit.so',
        trackOutboundLinks: true,
      });

      // Internal links should not trigger outbound tracking
      clickLink('/settings');
      clickLink('http://127.0.0.1:4848/studio/other');
      clickLink('https://app.reelkit.so/docs');
      clickLink('javascript:void(0)');
      clickLink('http://[invalid');
      expect(navigator.sendBeacon).not.toHaveBeenCalled();

      // External link should trigger $$outboundLink
      clickLink('https://vemetric.com/docs');
      expect(navigator.sendBeacon).toHaveBeenCalledTimes(1);
      const body = JSON.parse(vi.mocked(navigator.sendBeacon).mock.calls[0][1] as string);
      expect(body).toMatchObject({
        name: '$$outboundLink',
        url: 'https://app.reelkit.so/studio/index.html',
        customData: { href: 'https://vemetric.com/docs' },
      });
    });

    it('handles external and file links safely when loaded from file:', () => {
      const { clickLink } = setupClickCapture();
      setLocation('file:///Applications/Reelkit.app/index.html');
      createClient({
        baseUrl: 'https://app.reelkit.so',
        trackOutboundLinks: true,
      });

      clickLink('file:///Users/me/export.mp4');
      clickLink('/local-route');
      expect(navigator.sendBeacon).not.toHaveBeenCalled();

      clickLink('https://github.com/vemetric');
      expect(navigator.sendBeacon).toHaveBeenCalledTimes(1);
    });
  });

  describe('mid-session offline handling', () => {
    it('skips sendRequest and sendBeacon quietly when navigator.onLine is false', async () => {
      const xhrSpy = vi.mocked(XMLHttpRequest);
      setOnline(false);

      const { client } = createClient({}, false);
      await expect(client.trackEvent('OfflineClick')).resolves.toBeUndefined();
      expect(() => client.trackPageLeave()).not.toThrow();

      expect(xhrSpy).not.toHaveBeenCalled();
      expect(navigator.sendBeacon).not.toHaveBeenCalled();
    });

    it('resolves quietly when XHR onerror fires while offline, and rejects when online', async () => {
      globalThis.XMLHttpRequest = vi.fn().mockImplementation(function () {
        const xhr = {
          open: vi.fn(),
          send: vi.fn(() => {
            setTimeout(() => xhr.onerror?.call(xhr), 0);
          }),
          setRequestHeader: vi.fn(),
          withCredentials: false,
          onload: null as (() => void) | null,
          onerror: null as (() => void) | null,
          status: 0,
          statusText: '',
          response: '',
        };
        return xhr;
      }) as unknown as typeof XMLHttpRequest;

      const { client } = createClient({}, false);

      // Simulate dropping offline mid-request
      setOnline(true);
      const promiseOffline = client.trackEvent('MidFlightOffline');
      setOnline(false);
      await expect(promiseOffline).resolves.toBeUndefined();

      // While online, errors still reject
      setOnline(true);
      await expect(client.trackEvent('OnlineError')).rejects.toEqual({ status: 0, statusText: '' });
    });
  });

  describe('local referrer normalization with baseUrl', () => {
    const setReferrer = (referrer: string) => {
      Object.defineProperty(document, 'referrer', {
        value: referrer,
        configurable: true,
      });
    };

    afterEach(() => {
      setReferrer('');
    });

    it('rewrites same-origin local HTTP referrer to baseUrl and applies maskPaths', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      setReferrer('http://127.0.0.1:4848/projects/secret-123?tab=edit');

      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
        maskPaths: ['/projects/*'],
      });

      await client.trackPageView();

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
          url: 'https://app.reelkit.so/studio/index.html',
        }),
        { 'v-referrer': 'https://app.reelkit.so/projects/*?tab=edit' },
      );
    });

    it('rewrites same-host custom webview scheme referrers (tauri://) to baseUrl', async () => {
      setLocation('tauri://localhost/studio.html');
      setReferrer('tauri://localhost/onboarding.html');

      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView();

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
          url: 'https://app.reelkit.so/studio.html',
        }),
        { 'v-referrer': 'https://app.reelkit.so/onboarding.html' },
      );
    });

    it('drops file:// referrers when running from file:// to avoid leaking local paths', async () => {
      setLocation('file:///Users/alice/Applications/Reelkit.app/studio.html');
      setReferrer('file:///Users/alice/Applications/Reelkit.app/onboarding.html');

      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView();

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
        }),
        { 'v-referrer': undefined },
      );
    });

    it('preserves external referrers untouched when baseUrl is set', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      setReferrer('https://accounts.google.com/signin');

      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView();

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
        }),
        { 'v-referrer': 'https://accounts.google.com/signin' },
      );
    });

    it('drops self-referrers when rewritten referrer matches the active virtual URL', async () => {
      setLocation('http://127.0.0.1:4848/studio/index.html');
      setReferrer('http://127.0.0.1:4848/onboarding');

      const { client, sendRequestMock } = createClient({
        baseUrl: 'https://app.reelkit.so',
      });

      await client.trackPageView('/onboarding');

      expect(sendRequestMock).toHaveBeenCalledWith(
        '/e',
        expect.objectContaining({
          name: '$$pageView',
          url: 'https://app.reelkit.so/onboarding',
        }),
        { 'v-referrer': undefined },
      );
    });
  });

  describe('appName and appVersion headers', () => {
    it('sends V-App-Name and V-App-Version headers when configured and omits them when unset or blank', async () => {
      const sentHeaders: Array<Record<string, string>> = [];
      globalThis.XMLHttpRequest = vi.fn().mockImplementation(function () {
        const headers: Record<string, string> = {};
        const xhr = {
          open: vi.fn(),
          send: vi.fn(() => {
            sentHeaders.push(headers);
            xhr.status = 200;
            xhr.onload?.call(xhr);
          }),
          setRequestHeader: vi.fn((key: string, value: string) => {
            headers[key] = value;
          }),
          withCredentials: false,
          onload: null as (() => void) | null,
          onerror: null as (() => void) | null,
          status: 200,
          statusText: 'OK',
          response: '',
        };
        return xhr;
      }) as unknown as typeof XMLHttpRequest;

      const { client: appClient } = createClient(
        {
          baseUrl: 'https://app.reelkit.so',
          appName: '  Reelkit  ',
          appVersion: ' 1.2.0 ',
        },
        false,
      );
      await appClient.trackEvent('ExportVideo');

      expect(sentHeaders[0]['V-App-Name']).toBe('Reelkit');
      expect(sentHeaders[0]['V-App-Version']).toBe('1.2.0');

      const { client: webClient } = createClient(
        {
          appName: '   ',
        },
        false,
      );
      await webClient.trackEvent('WebClick');

      expect(sentHeaders[1]['V-App-Name']).toBeUndefined();
      expect(sentHeaders[1]['V-App-Version']).toBeUndefined();
    });
  });
});
