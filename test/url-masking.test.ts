import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { applyUrlMasking, Vemetric, Options } from '../src/client';
import { vemetric as webVemetric } from '../src/index';

const vemetric = new Vemetric();

describe('URL Masking', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockLocation: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let originalLocation: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sendRequestMock: any;
  let originalReferrer: string;

  beforeEach(() => {
    originalLocation = { ...window.location };
    mockLocation = window.location;
    originalReferrer = document.referrer;
  });

  afterEach(() => {
    window.location = originalLocation;
    (document as { referrer: string }).referrer = originalReferrer;
    vi.clearAllMocks();
  });

  const mockUrl = (url: string) => {
    const urlObj = new URL(url);
    window.location = {
      ...mockLocation,
      hostname: urlObj.hostname,
      origin: urlObj.origin,
      href: url,
    };
  };

  const initVemetric = (options: Partial<Options>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vemetric as any).isInitialized = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vemetric as any).lastViewedPage = undefined;
    vemetric.init({
      token: 'test-token',
      ...options,
    });

    // Mock the sendRequest function
    sendRequestMock = vi.fn(() => Promise.resolve({}));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.spyOn(vemetric as any, 'sendRequest').mockImplementation(sendRequestMock as any);
  };

  it('should send the original URL when maskPaths is empty', async () => {
    mockUrl('https://example.com/product/123/detail/abc');
    initVemetric({});

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/product/123/detail/abc');
  });

  it('should mask URL when it matches a pattern in maskPaths', async () => {
    mockUrl('https://example.com/product/123/detail/abc');
    initVemetric({
      maskPaths: ['/product/*/detail/*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/product/*/detail/*');
  });

  it('should preserve query parameters for path-only maskPaths (backwards compatible)', async () => {
    mockUrl('https://example.com/product/123/detail/abc?utm_source=twitter&ref=launch');
    initVemetric({
      maskPaths: ['/product/*/detail/*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/product/*/detail/*?utm_source=twitter&ref=launch');
  });

  it('should not mask URL when it does not match any pattern', async () => {
    mockUrl('https://example.com/category/shoes');
    initVemetric({
      maskPaths: ['/product/*/detail/*', '/user/*/profile'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/category/shoes');
  });

  it('should mask URL with multiple asterisks', async () => {
    mockUrl('https://example.com/user/123/profile/settings');
    initVemetric({
      maskPaths: ['/user/*/profile/*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/user/*/profile/*');
  });

  it('should apply the first matching pattern when multiple patterns match', async () => {
    mockUrl('https://example.com/product/123/detail/abc');
    initVemetric({
      maskPaths: [
        '/product/*/*/abc', // This also matches but should not be used
        '/product/*/detail/*', // This should match first
      ],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/product/*/detail/*');
  });

  it('should only apply if same amount of segments match', async () => {
    mockUrl('https://example.com/product/123/detail/abc');
    initVemetric({
      maskPaths: ['/product/*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentPayload = sendRequestMock.mock.calls[0][1] ?? {};
    expect(sentPayload.url).toBe('https://example.com/product/123/detail/abc');
  });

  it('should handle beacon events with masked URLs and query params', async () => {
    mockUrl('https://example.com/product/789/detail/efg?token=secret123&tab=info');

    // Mock navigator.sendBeacon
    navigator.sendBeacon = vi.fn();

    initVemetric({
      maskPaths: ['/product/*/detail/*?token=*'],
    });

    // Trigger an event with beacon=true
    await vemetric.trackEvent('test-event', { beacon: true });

    expect(navigator.sendBeacon).toHaveBeenCalled();

    // Wait for the navigator.sendBeacon to be called and then check its content
    await vi.waitFor(() => {
      expect(navigator.sendBeacon).toHaveBeenCalled();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bodyArg = (navigator.sendBeacon as any).mock.calls[0][1];
      expect(typeof bodyArg).toBe('string');
      const bodyContent = JSON.parse(bodyArg);
      expect(bodyContent.url).toBe('https://example.com/product/*/detail/*?token=*&tab=info');
    });
  });

  it('should mask query params on page leave beacons (/l)', () => {
    mockUrl('https://example.com/oauth/consent?sig=secret&client_id=abc');
    navigator.sendBeacon = vi.fn();

    initVemetric({
      maskPaths: ['/oauth/consent?*'],
    });

    vemetric.trackPageLeave();

    expect(navigator.sendBeacon).toHaveBeenCalled();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [endpoint, bodyArg] = (navigator.sendBeacon as any).mock.calls[0];
    expect(endpoint).toContain('/l');
    expect(JSON.parse(bodyArg).url).toBe('https://example.com/oauth/consent');
  });

  it('should mask same-origin document.referrer but leave cross-origin referrer untouched', async () => {
    mockUrl('https://example.com/login');
    (document as { referrer: string }).referrer = 'https://example.com/reset-password?token=supersecret';

    initVemetric({
      maskPaths: ['/reset-password?token=*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const sentHeaders = sendRequestMock.mock.calls[0][2] ?? {};
    expect(sentHeaders['v-referrer']).toBe('https://example.com/reset-password?token=*');

    sendRequestMock.mockClear();
    (document as { referrer: string }).referrer = 'https://external.org/reset-password?token=keepme';

    await vemetric.trackEvent('test-event-2');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());

    const externalHeaders = sendRequestMock.mock.calls[0][2] ?? {};
    expect(externalHeaders['v-referrer']).toBe('https://external.org/reset-password?token=keepme');
  });

  it('should not mutate caller maskPaths or maskQueryParams arrays', () => {
    mockUrl('https://example.com/a/b/c/123?token=secret');
    const maskPaths = ['/a/*', '/a/b/c/*'];
    const maskQueryParams = ['token', 'email'];
    initVemetric({ maskPaths, maskQueryParams });

    expect(maskPaths).toEqual(['/a/*', '/a/b/c/*']);
    expect(maskQueryParams).toEqual(['token', 'email']);
  });
});

describe('applyUrlMasking - query parameters', () => {
  describe('maskPaths with query patterns', () => {
    it('masks a specific query parameter value to * while preserving other params', () => {
      const result = applyUrlMasking('https://example.com/reset-password?token=secret123&utm_source=email', [
        '/reset-password?token=*',
      ]);
      expect(result).toBe('https://example.com/reset-password?token=*&utm_source=email');
    });

    it('masks multiple query parameters in a single pattern', () => {
      const result = applyUrlMasking('https://example.com/verify-email?email=alice@example.com&code=987654&lang=en', [
        '/verify-email?email=*&code=*',
      ]);
      expect(result).toBe('https://example.com/verify-email?email=*&code=*&lang=en');
    });

    it('does not add a query param when it is absent from the URL', () => {
      const result = applyUrlMasking('https://example.com/reset-password', ['/reset-password?token=*']);
      expect(result).toBe('https://example.com/reset-password');

      const resultWithOtherParam = applyUrlMasking('https://example.com/reset-password?utm_source=email', [
        '/reset-password?token=*',
      ]);
      expect(resultWithOtherParam).toBe('https://example.com/reset-password?utm_source=email');
    });

    it('strips a specific query parameter when listed without =', () => {
      const result = applyUrlMasking('https://example.com/reset-password?token=secret123&utm_source=email', [
        '/reset-password?token',
      ]);
      expect(result).toBe('https://example.com/reset-password?utm_source=email');
    });

    it('strips all query parameters with ?* while preserving hash', () => {
      const result = applyUrlMasking(
        'https://example.com/oauth/consent?sig=abc&client_id=xyz&redirect_uri=https%3A%2F%2Fapp.test#step-1',
        ['/oauth/consent?*'],
      );
      expect(result).toBe('https://example.com/oauth/consent#step-1');
    });

    it('strips bare/valueless secrets in query strings with ?*', () => {
      const result = applyUrlMasking('https://example.com/oauth/consent?my-secret-opaque-token', ['/oauth/consent?*']);
      expect(result).toBe('https://example.com/oauth/consent');
    });

    it('masks all query parameter values with ?*=* while preserving keys and hash', () => {
      const result = applyUrlMasking('https://example.com/oauth/consent?sig=abc&client_id=xyz#confirm', [
        '/oauth/consent?*=*',
      ]);
      expect(result).toBe('https://example.com/oauth/consent?sig=*&client_id=*#confirm');
    });

    it('combines stripping and masking in a single pattern', () => {
      const result = applyUrlMasking('https://example.com/oauth/consent?sig=abc&client_id=xyz&scope=read', [
        '/oauth/consent?sig&client_id=*',
      ]);
      expect(result).toBe('https://example.com/oauth/consent?client_id=*&scope=read');
    });

    it('masks both dynamic path segments and query parameters together', () => {
      const result = applyUrlMasking('https://example.com/p/proj-42/settings?token=secret&tab=keys', [
        '/p/*/settings?token=*',
      ]);
      expect(result).toBe('https://example.com/p/*/settings?token=*&tab=keys');
    });

    it('combines query rules from multiple maskPaths matching the same pathname', () => {
      const result = applyUrlMasking('https://example.com/reset-password?token=abc&email=a@b.com&tab=1', [
        '/reset-password?token=*',
        '/reset-password?email=*',
      ]);
      expect(result).toBe('https://example.com/reset-password?token=*&email=*&tab=1');
    });

    it('keeps longest path pattern for pathname masking while still applying query rules from matching patterns', () => {
      const result = applyUrlMasking('https://example.com/product/123/detail/abc?token=secret', [
        '/product/*/*/abc?token=*',
        '/product/*/detail/*',
      ]);
      expect(result).toBe('https://example.com/product/*/detail/*?token=*');
    });

    it('supports wildcard query parameter names', () => {
      const result = applyUrlMasking(
        'https://example.com/oauth/callback?access_token=aaa&refresh_token=bbb&state=xyz',
        ['/oauth/callback?*_token=*'],
      );
      expect(result).toBe('https://example.com/oauth/callback?access_token=*&refresh_token=*&state=xyz');
    });

    it('matches query parameter names case-insensitively and collapses duplicates', () => {
      const result = applyUrlMasking('https://example.com/reset-password?token=a&token=b&Token=c&tab=1', [
        '/reset-password?token=*',
      ]);
      expect(result).toBe('https://example.com/reset-password?token=*&Token=*&tab=1');
    });

    it('handles empty and valueless query parameters', () => {
      expect(applyUrlMasking('https://example.com/reset-password?token=&tab=1', ['/reset-password?token=*'])).toBe(
        'https://example.com/reset-password?token=*&tab=1',
      );
      expect(applyUrlMasking('https://example.com/reset-password?token', ['/reset-password?token=*'])).toBe(
        'https://example.com/reset-password?token=*',
      );
      expect(applyUrlMasking('https://example.com/reset-password?token', ['/reset-password?token'])).toBe(
        'https://example.com/reset-password',
      );
    });

    it('matches trailing slashes on masked routes so tokens cannot bypass masking', () => {
      const result = applyUrlMasking('https://example.com/reset-password/?token=secret', ['/reset-password?token=*']);
      expect(result).toBe('https://example.com/reset-password?token=*');
    });

    it('escapes regex metacharacters in paths and query parameter keys', () => {
      expect(applyUrlMasking('https://example.com/v1X0/reset?token=secret', ['/v1.0/reset?token=*'])).toBe(
        'https://example.com/v1X0/reset?token=secret',
      );
      expect(applyUrlMasking('https://example.com/v1.0/reset?token=secret', ['/v1.0/reset?token=*'])).toBe(
        'https://example.com/v1.0/reset?token=*',
      );
      expect(applyUrlMasking('https://example.com/search?filter[email]=a@b.com', ['/search?filter[email]=*'])).toBe(
        'https://example.com/search?filter%5Bemail%5D=*',
      );
    });

    it('supports root path with query masking (/?token=*)', () => {
      expect(applyUrlMasking('https://example.com/?token=secret', ['/?token=*'])).toBe('https://example.com/?token=*');
      expect(applyUrlMasking('https://example.com/other?token=secret', ['/?token=*'])).toBe(
        'https://example.com/other?token=secret',
      );
    });

    it('applies query-only maskPaths (?* or ?token=*) across all paths without altering pathname', () => {
      expect(applyUrlMasking('https://example.com/a/b/c?sig=1&client_id=2', ['?*'])).toBe('https://example.com/a/b/c');
      expect(applyUrlMasking('https://example.com/a/b/c?token=secret&tab=1', ['?token=*'])).toBe(
        'https://example.com/a/b/c?token=*&tab=1',
      );
    });
  });

  describe('maskQueryParams global option', () => {
    it('masks specified query parameters across any path', () => {
      expect(
        applyUrlMasking(
          'https://example.com/deep/nested/route?token=secret&email=a@b.com&utm_source=google',
          [],
          ['token', 'email'],
        ),
      ).toBe('https://example.com/deep/nested/route?token=*&email=*&utm_source=google');
    });

    it('supports wildcards and case-insensitive matching', () => {
      expect(
        applyUrlMasking(
          'https://example.com/callback?access_token=111&ID_TOKEN=222&Sig=333&utm_medium=cpc',
          [],
          ['*_token', 'sig'],
        ),
      ).toBe('https://example.com/callback?access_token=*&ID_TOKEN=*&Sig=*&utm_medium=cpc');
    });

    it('masks all query parameter values when "*" is specified', () => {
      expect(applyUrlMasking('https://example.com/page?a=1&b=2#top', [], ['*'])).toBe(
        'https://example.com/page?a=*&b=*#top',
      );
    });

    it('tolerates trailing "=*" in maskQueryParams entries', () => {
      expect(applyUrlMasking('https://example.com/reset?token=secret&tab=1', [], ['token=*'])).toBe(
        'https://example.com/reset?token=*&tab=1',
      );
    });

    it('composes cleanly with maskPaths', () => {
      expect(
        applyUrlMasking(
          'https://example.com/p/proj-1/settings?email=a@b.com&token=secret&tab=general',
          ['/p/*/settings?email'],
          ['token', 'email'],
        ),
      ).toBe('https://example.com/p/*/settings?token=*&tab=general');

      expect(
        applyUrlMasking('https://example.com/oauth/consent?sig=abc&token=secret', ['/oauth/consent?*'], ['token']),
      ).toBe('https://example.com/oauth/consent');
    });

    it('returns the original URL unchanged for invalid URLs', () => {
      expect(applyUrlMasking('not-a-valid-url', ['/reset?token=*'], ['token'])).toBe('not-a-valid-url');
    });
  });

  describe('script loader dataset attributes', () => {
    it('forwards maskPaths and maskQueryParams to script data attributes in @vemetric/web init', () => {
      const appendedScripts: Array<{ dataset: Record<string, string>; id: string; src: string; defer: boolean }> = [];
      const originalGetElementById = document.getElementById;
      const originalCreateElement = document.createElement;
      const originalGetElementsByTagName = document.getElementsByTagName;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (document as any).getElementById = vi.fn(() => null);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (document as any).createElement = vi.fn(() => ({ dataset: {}, id: '', src: '', defer: false }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (document as any).getElementsByTagName = vi.fn(() => [
        {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          appendChild: (el: any) => appendedScripts.push(el),
        },
      ]);

      try {
        const initialized = webVemetric.init({
          token: 'test-token',
          maskPaths: ['/reset-password?token=*', '/oauth/consent?*'],
          maskQueryParams: ['email', 'sig'],
        });

        expect(initialized).toBe(true);
        expect(appendedScripts).toHaveLength(1);
        expect(appendedScripts[0].dataset.maskPaths).toBe(
          JSON.stringify(['/reset-password?token=*', '/oauth/consent?*']),
        );
        expect(appendedScripts[0].dataset.maskQueryParams).toBe(JSON.stringify(['email', 'sig']));
        expect(window.vmtrcOptions?.maskQueryParams).toEqual(['email', 'sig']);
      } finally {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (document as any).getElementById = originalGetElementById;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (document as any).createElement = originalCreateElement;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (document as any).getElementsByTagName = originalGetElementsByTagName;
        delete window.vmtrcOptions;
      }
    });

    it('parses data-mask-paths and data-mask-query-params in main script entrypoint', async () => {
      const originalCurrentScript = document.currentScript;
      const originalLocation = { ...window.location };
      const sendSpy = vi.fn();

      const attrs: Record<string, string> = {
        'data-token': 'test-token',
        'data-track-page-views': 'false',
        'data-track-outbound-links': 'false',
        'data-track-data-attributes': 'false',
        'data-mask-paths': JSON.stringify(['/oauth/consent?*']),
        'data-mask-query-params': JSON.stringify(['token', 'email']),
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (document as any).currentScript = {
        getAttribute: (name: string) => attrs[name] ?? null,
      };
      window.location = {
        ...window.location,
        hostname: 'example.com',
        origin: 'https://example.com',
        href: 'https://example.com/reset-password?token=secret&email=a@b.com&utm_source=mail',
      };
      delete window.vmtrcOptions;

      const originalSendBeacon = navigator.sendBeacon;
      navigator.sendBeacon = sendSpy as unknown as typeof navigator.sendBeacon;

      try {
        vi.resetModules();
        await import('../src/main');

        window.vmtrc?.('trackEvent', 'test-event', { beacon: true });
        expect(sendSpy).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(sendSpy.mock.calls[0][1]);
        expect(payload.url).toBe('https://example.com/reset-password?token=*&email=*&utm_source=mail');

        sendSpy.mockClear();
        window.location = {
          ...window.location,
          href: 'https://example.com/oauth/consent?sig=secret&client_id=abc',
        };
        window.vmtrc?.('trackEvent', 'test-event-2', { beacon: true });
        expect(sendSpy).toHaveBeenCalledTimes(1);
        const payload2 = JSON.parse(sendSpy.mock.calls[0][1]);
        expect(payload2.url).toBe('https://example.com/oauth/consent');
      } finally {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (document as any).currentScript = originalCurrentScript;
        window.location = originalLocation;
        navigator.sendBeacon = originalSendBeacon;
        delete window.vmtrc;
        delete window.vmtrcOptions;
      }
    });

    it('gracefully ignores invalid or non-array data-mask-query-params', async () => {
      const originalCurrentScript = document.currentScript;
      const originalLocation = { ...window.location };
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const sendSpy = vi.fn();

      const attrs: Record<string, string> = {
        'data-token': 'test-token',
        'data-track-page-views': 'false',
        'data-track-outbound-links': 'false',
        'data-track-data-attributes': 'false',
        'data-mask-paths': '123',
        'data-mask-query-params': 'not-json',
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (document as any).currentScript = {
        getAttribute: (name: string) => attrs[name] ?? null,
      };
      window.location = {
        ...window.location,
        hostname: 'example.com',
        origin: 'https://example.com',
        href: 'https://example.com/page?foo=bar',
      };
      delete window.vmtrcOptions;

      const originalSendBeacon = navigator.sendBeacon;
      navigator.sendBeacon = sendSpy as unknown as typeof navigator.sendBeacon;

      try {
        vi.resetModules();
        await import('../src/main');

        expect(warnSpy).toHaveBeenCalled();
        window.vmtrc?.('trackEvent', 'test-event', { beacon: true });
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(JSON.parse(sendSpy.mock.calls[0][1]).url).toBe('https://example.com/page?foo=bar');
      } finally {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (document as any).currentScript = originalCurrentScript;
        window.location = originalLocation;
        navigator.sendBeacon = originalSendBeacon;
        warnSpy.mockRestore();
        delete window.vmtrc;
        delete window.vmtrcOptions;
      }
    });
  });
});
