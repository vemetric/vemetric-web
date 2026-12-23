import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Vemetric, Options } from '../src/client';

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

  const trackAndGetUrl = async (url: string, maskPaths: string[]) => {
    mockUrl(url);
    initVemetric({ maskPaths });
    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());
    return (sendRequestMock.mock.calls[0][1] ?? {}).url;
  };

  it('should send the original URL when maskPaths is empty', async () => {
    expect(await trackAndGetUrl('https://example.com/product/123/detail/abc', [])).toBe(
      'https://example.com/product/123/detail/abc',
    );
  });

  it('should mask URL when it matches a pattern in maskPaths', async () => {
    expect(await trackAndGetUrl('https://example.com/product/123/detail/abc', ['/product/*/detail/*'])).toBe(
      'https://example.com/product/*/detail/*',
    );
  });

  it('should preserve query parameters for path-only maskPaths', async () => {
    expect(
      await trackAndGetUrl('https://example.com/product/123/detail/abc?utm_source=twitter&ref=launch', [
        '/product/*/detail/*',
      ]),
    ).toBe('https://example.com/product/*/detail/*?utm_source=twitter&ref=launch');
  });

  it('should not mask URL when it does not match any pattern', async () => {
    expect(await trackAndGetUrl('https://example.com/category/shoes', ['/product/*/detail/*', '/user/*/profile'])).toBe(
      'https://example.com/category/shoes',
    );
  });

  it('should mask URL with multiple asterisks', async () => {
    expect(await trackAndGetUrl('https://example.com/user/123/profile/settings', ['/user/*/profile/*'])).toBe(
      'https://example.com/user/*/profile/*',
    );
  });

  it('should apply the first matching pattern when multiple patterns match', async () => {
    expect(
      await trackAndGetUrl('https://example.com/product/123/detail/abc', [
        '/product/*/*/abc', // This also matches but should not be used
        '/product/*/detail/*', // This should match first
      ]),
    ).toBe('https://example.com/product/*/detail/*');

    expect(
      await trackAndGetUrl('https://example.com/product/123/detail/abc?token=secret&email=a@b.com', [
        '/product/*/*/abc?token=*&email=*', // Longer full string, shorter path prefix
        '/product/*/detail/*', // Longer path prefix should win pathname masking
      ]),
    ).toBe('https://example.com/product/*/detail/*?token=*&email=*');
  });

  it('should only apply if same amount of segments match', async () => {
    expect(await trackAndGetUrl('https://example.com/product/123/detail/abc', ['/product/*'])).toBe(
      'https://example.com/product/123/detail/abc',
    );
  });

  it('should mask specific query parameters while preserving others', async () => {
    expect(
      await trackAndGetUrl('https://example.com/reset-password?token=secret123&utm_source=email', [
        '/reset-password?token=*',
      ]),
    ).toBe('https://example.com/reset-password?token=*&utm_source=email');

    expect(
      await trackAndGetUrl('https://example.com/verify-email?email=alice@example.com&code=987654&lang=en', [
        '/verify-email?email=*&code=*',
      ]),
    ).toBe('https://example.com/verify-email?email=*&code=*&lang=en');
  });

  it('should not add query parameters when they are absent from the URL', async () => {
    expect(await trackAndGetUrl('https://example.com/reset-password', ['/reset-password?token=*'])).toBe(
      'https://example.com/reset-password',
    );
    expect(
      await trackAndGetUrl('https://example.com/reset-password?utm_source=email', ['/reset-password?token=*']),
    ).toBe('https://example.com/reset-password?utm_source=email');
  });

  it('should strip all query parameters with ?* while preserving hash', async () => {
    expect(
      await trackAndGetUrl('https://example.com/oauth/consent?sig=abc&client_id=xyz#step-1', ['/oauth/consent?*']),
    ).toBe('https://example.com/oauth/consent#step-1');

    expect(await trackAndGetUrl('https://example.com/oauth/consent?my-secret-opaque-token', ['/oauth/consent?*'])).toBe(
      'https://example.com/oauth/consent',
    );
  });

  it('should mask both dynamic path segments and query parameters together', async () => {
    expect(
      await trackAndGetUrl('https://example.com/p/proj-42/settings?token=secret&tab=keys', ['/p/*/settings?token=*']),
    ).toBe('https://example.com/p/*/settings?token=*&tab=keys');
  });

  it('should collapse duplicate query parameters and handle empty values', async () => {
    expect(
      await trackAndGetUrl('https://example.com/reset-password?token=a&token=b&tab=1', ['/reset-password?token=*']),
    ).toBe('https://example.com/reset-password?token=*&tab=1');

    expect(await trackAndGetUrl('https://example.com/reset-password?token=&tab=1', ['/reset-password?token=*'])).toBe(
      'https://example.com/reset-password?token=*&tab=1',
    );
  });

  it('should support query-only patterns across all routes alongside path patterns', async () => {
    expect(await trackAndGetUrl('https://example.com/a/b/c?sig=1&client_id=2', ['?*'])).toBe(
      'https://example.com/a/b/c',
    );

    expect(
      await trackAndGetUrl('https://example.com/product/123/detail/abc?token=secret&tab=1', [
        '/product/*/detail/*',
        '?token=*',
      ]),
    ).toBe('https://example.com/product/*/detail/*?token=*&tab=1');
  });

  it('should handle beacon events and page leaves with masked query params', async () => {
    mockUrl('https://example.com/product/789/detail/efg?token=secret&tab=info');
    navigator.sendBeacon = vi.fn();

    initVemetric({
      maskPaths: ['/product/*/detail/*?token=*'],
    });

    await vemetric.trackEvent('test-event', { beacon: true });
    expect(navigator.sendBeacon).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(JSON.parse((navigator.sendBeacon as any).mock.calls[0][1]).url).toBe(
      'https://example.com/product/*/detail/*?token=*&tab=info',
    );

    vemetric.trackPageLeave();
    expect(navigator.sendBeacon).toHaveBeenCalledTimes(2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(JSON.parse((navigator.sendBeacon as any).mock.calls[1][1]).url).toBe(
      'https://example.com/product/*/detail/*?token=*&tab=info',
    );
  });

  it('should mask same-origin document.referrer but leave cross-origin referrer untouched', async () => {
    mockUrl('https://example.com/login');
    (document as { referrer: string }).referrer = 'https://example.com/reset-password?token=supersecret';

    initVemetric({
      maskPaths: ['/reset-password?token=*'],
    });

    await vemetric.trackEvent('test-event');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());
    expect((sendRequestMock.mock.calls[0][2] ?? {})['v-referrer']).toBe('https://example.com/reset-password?token=*');

    sendRequestMock.mockClear();
    (document as { referrer: string }).referrer = 'https://external.org/reset-password?token=keepme';

    await vemetric.trackEvent('test-event-2');
    await vi.waitFor(() => expect(sendRequestMock).toHaveBeenCalled());
    expect((sendRequestMock.mock.calls[0][2] ?? {})['v-referrer']).toBe(
      'https://external.org/reset-password?token=keepme',
    );
  });
});
