import type { Options, EventProps, IdentifyProps, IVemetric, UpdateUserProps } from './types';
import { getUserIdentifier, KEY_IDENTIFIER } from './util';

declare global {
  interface Window {
    _vmCtx: string | null;
  }
}

const DEFAULT_OPTIONS: Options = {
  token: '',
  host: 'https://hub.vemetric.com',
  trackPageViews: true,
  trackOutboundLinks: true,
  trackDataAttributes: true,
  allowCookies: false,
  allowLocalhost: false,
  maskPaths: [],
  sdk: 'script',
  sdkVersion: '%VEMETRIC_SDK_VERSION%',
};

const DATA_ATTRIBUTE_EVENT = 'data-vmtrc';
const KEY_DISPLAY_NAME = '_vmDn';
const KEY_CONTEXT_ID = '_vmCtx';

// Avoid duplicate /l beacons when visibilitychange and pagehide fire back-to-back.
const MIN_PAGE_LEAVE_GAP_MS = 1_000;
const ABSOLUTE_URL_REGEX = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;

function getContextId() {
  if (!sessionStorage.getItem(KEY_CONTEXT_ID)) {
    sessionStorage.setItem(KEY_CONTEXT_ID, (Math.random() + '').replace('0.', ''));
  }

  return sessionStorage.getItem(KEY_CONTEXT_ID);
}

function getUserDisplayName() {
  return sessionStorage.getItem(KEY_DISPLAY_NAME) || undefined;
}

function normalizeBaseUrl(baseUrl?: string): string | undefined {
  if (!baseUrl) {
    return undefined;
  }

  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.origin === 'null') {
      console.warn(`Vemetric: Invalid baseUrl "${baseUrl}". Ignoring.`);
      return undefined;
    }

    const normalizedPathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${normalizedPathname}`;
  } catch {
    console.warn(`Vemetric: Invalid baseUrl "${baseUrl}". Ignoring.`);
    return undefined;
  }
}

function getWindowLocationParts() {
  try {
    const parsed = new URL(window.location.href);
    return {
      hostname: window.location.hostname ?? parsed.hostname,
      protocol: window.location.protocol ?? parsed.protocol,
    };
  } catch {
    return {
      hostname: window.location.hostname ?? '',
      protocol: window.location.protocol ?? '',
    };
  }
}

function getWindowOrigin(): string {
  try {
    const parsed = new URL(window.location.href);
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin;
    }
  } catch {
    // Fall back to window.location
  }

  if (window.location.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }

  return window.location.href;
}

function resolveWithBase(baseUrl: string, path: string): string {
  if (ABSOLUTE_URL_REGEX.test(path)) {
    return new URL(path).toString();
  }

  if (path === '' || path === '/') {
    return new URL(`${baseUrl}/`).toString();
  }

  if (path.startsWith('/') || path.startsWith('?') || path.startsWith('#')) {
    return new URL(`${baseUrl}${path}`).toString();
  }

  return new URL(`${baseUrl}/${path}`).toString();
}

function getWindowUrl(baseUrl?: string): string {
  if (!baseUrl) {
    return window.location.href;
  }

  try {
    const current = new URL(window.location.href);
    const path =
      current.protocol === 'file:'
        ? `/${current.search}${current.hash}`
        : `${current.pathname}${current.search}${current.hash}`;
    return resolveWithBase(baseUrl, path);
  } catch {
    return resolveWithBase(baseUrl, '/');
  }
}

function resolvePathUrl(path: string, baseUrl?: string): string {
  try {
    if (ABSOLUTE_URL_REGEX.test(path)) {
      return new URL(path).toString();
    }

    if (baseUrl) {
      return resolveWithBase(baseUrl, path);
    }

    return new URL(path, getWindowOrigin()).toString();
  } catch {
    console.warn(`Vemetric: Invalid path "${path}". Falling back to current URL.`);
    return getWindowUrl(baseUrl);
  }
}

function applyUrlMasking(url: string, maskPaths: string[] = []): string {
  if (maskPaths.length === 0) {
    return url;
  }

  try {
    const urlObj = new URL(url);
    const pathname = urlObj.pathname;

    const regexMaskPaths = maskPaths.map((pattern) => new RegExp(`^${pattern.replace(/\*/g, '[^/]+')}$`));
    for (let i = 0; i < regexMaskPaths.length; i++) {
      if (regexMaskPaths[i].test(pathname)) {
        urlObj.pathname = maskPaths[i];
        return urlObj.toString();
      }
    }
  } catch {
    // Keep original URL if it cannot be parsed
  }

  return url;
}

function isLocalhost() {
  const { hostname } = getWindowLocationParts();
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1' ||
    hostname.startsWith('localhost:')
  );
}

function isLocalhostBlocked(options: Options) {
  return isLocalhost() && !options.allowLocalhost;
}

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function getBaseHeaders(options: Options) {
  let hostHeader: string | undefined = undefined;
  if (options.host && options.host !== DEFAULT_OPTIONS.host) {
    hostHeader = options.host;

    if (hostHeader?.startsWith('/')) {
      hostHeader = window.location.host;
    } else {
      hostHeader = new URL(options.host).host;
      if (hostHeader.startsWith('www.')) {
        hostHeader = hostHeader.slice(4);
      }
    }
  }

  return {
    Token: options.token,
    'Allow-Cookies': String(Boolean(options.allowCookies)),
    'V-Host': hostHeader,
    'V-SDK': options.sdk,
    'V-SDK-Version': options.sdkVersion,
    'V-App-Name': options.appName?.trim() || undefined,
    'V-App-Version': options.appVersion?.trim() || undefined,
  };
}

function normalizeReferrer(
  referrer: string | undefined,
  currentUrl: string,
  baseUrl?: string,
  maskPaths?: string[],
): string | undefined {
  if (!referrer || referrer === window.location.href || referrer === currentUrl) {
    return undefined;
  }

  let normalized = referrer;
  if (baseUrl) {
    try {
      const referrerUrl = new URL(referrer);
      const windowUrl = new URL(window.location.href);

      if (referrerUrl.protocol === 'file:' && windowUrl.protocol === 'file:') {
        return undefined;
      }

      const isSameOrigin =
        referrerUrl.origin !== 'null'
          ? referrerUrl.origin === windowUrl.origin
          : referrerUrl.protocol === windowUrl.protocol &&
            referrerUrl.host !== '' &&
            referrerUrl.host === windowUrl.host;

      if (isSameOrigin) {
        normalized = applyUrlMasking(
          resolveWithBase(baseUrl, `${referrerUrl.pathname}${referrerUrl.search}${referrerUrl.hash}`),
          maskPaths,
        );
      }
    } catch {
      // Leave unparseable referrer unchanged
    }
  }

  const maskedCurrentUrl = applyUrlMasking(currentUrl, maskPaths);
  if (normalized === currentUrl || normalized === maskedCurrentUrl) {
    return undefined;
  }

  return normalized;
}

function getBasicEventHeaders(currentUrl: string, options: Options) {
  const referrer = normalizeReferrer(document.referrer || undefined, currentUrl, options.baseUrl, options.maskPaths);

  return {
    'v-referrer': referrer,
  };
}

function isPageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export class Vemetric implements IVemetric {
  private options: Options = DEFAULT_OPTIONS;
  private isInitialized = false;
  private isIdentifying = false;
  private lastViewedPage?: string;
  private currentVirtualUrl?: string;
  private needsPageLeave = false;
  private lastSignalAt = 0;

  init(options: Options) {
    if (this.isInitialized) {
      return false;
    }

    if (!options.token || options.token.length < 3) {
      console.error('Vemetric: Please provide your Public Token.');
      return false;
    }

    const baseUrl = normalizeBaseUrl(options.baseUrl);
    const allowLocalhost = options.allowLocalhost ?? Boolean(baseUrl);
    this.options = {
      ...DEFAULT_OPTIONS,
      ...options,
      baseUrl,
      allowLocalhost,
      maskPaths: options.maskPaths ? [...options.maskPaths].sort((a, b) => b.length - a.length) : [],
    };
    this.isInitialized = true;
    this.currentVirtualUrl = undefined;
    this.needsPageLeave = false;
    this.lastSignalAt = 0;

    if (isLocalhostBlocked(this.options)) {
      console.warn('Vemetric is ignoring requests because it is running on localhost.');
    }

    const onLeave = () => {
      if (!this.lastSignalAt || !this.needsPageLeave) {
        return;
      }
      const now = Date.now();
      this.needsPageLeave = false;
      if (now - this.lastSignalAt >= MIN_PAGE_LEAVE_GAP_MS) {
        this.lastSignalAt = now;
        this.sendBeacon('/l', this.getBasicEventData());
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (isPageHidden()) {
        onLeave();
      } else if (this.lastSignalAt) {
        this.needsPageLeave = true;
      }
    });
    window.addEventListener('pagehide', onLeave);

    if (this.options.trackPageViews) {
      void this.trackPageView().catch(() => {});
      this.enableTrackPageViews();
    }
    if (this.options.trackOutboundLinks) {
      this.enableTrackOutboundLinks();
    }
    if (this.options.trackDataAttributes) {
      this.enableTrackDataAttributes();
    }

    return true;
  }

  private checkInitialized() {
    if (!this.isInitialized) {
      throw new Error('Vemetric is not initialized yet.');
    }
  }

  private getCurrentUrl() {
    if (this.currentVirtualUrl) {
      return this.currentVirtualUrl;
    }

    return getWindowUrl(this.options.baseUrl);
  }

  private getBasicEventData() {
    const url = this.getCurrentUrl();
    const maskedUrl = applyUrlMasking(url, this.options.maskPaths);

    return {
      url: maskedUrl,
      contextId: getContextId(),
      identifier: getUserIdentifier(),
      displayName: getUserDisplayName(),
    };
  }

  private ignoreRequest() {
    if (isLocalhostBlocked(this.options)) {
      return true;
    }

    const { protocol } = getWindowLocationParts();
    if (!this.options.baseUrl && protocol === 'file:') {
      return true;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyWindow = window as any;
    if (anyWindow._phantom || anyWindow.__nightmare || window.navigator?.webdriver || anyWindow.Cypress) {
      return true;
    }

    return false;
  }

  private async sendRequest(
    path: string,
    payload?: Record<string, unknown>,
    _headers?: Record<string, string | undefined>,
  ) {
    if (this.ignoreRequest() || isOffline()) {
      return;
    }

    return new Promise((resolve, reject) => {
      const req = new XMLHttpRequest();
      req.open('POST', `${this.options.host}${path}`, true);
      req.withCredentials = true;
      req.setRequestHeader('Content-Type', 'application/json');

      const baseHeaders = getBaseHeaders(this.options);
      const headers = { ...baseHeaders, ..._headers };
      Object.entries(headers).forEach(([key, value]) => {
        if (!value) {
          return;
        }

        req.setRequestHeader(key, value);
      });

      req.onload = function () {
        if (req.status >= 200 && req.status < 300) {
          resolve(req.response);
        } else {
          reject({
            status: req.status,
            statusText: req.statusText,
          });
        }
      };
      req.onerror = function () {
        if (isOffline()) {
          resolve(undefined);
          return;
        }

        reject({
          status: req.status,
          statusText: req.statusText,
        });
      };

      try {
        req.send(payload ? JSON.stringify(payload) : undefined);
      } catch (err) {
        if (isOffline()) {
          resolve(undefined);
          return;
        }
        reject(err);
      }
    });
  }

  private sendBeacon(path: string, payload?: Record<string, unknown>, _headers?: Record<string, string | undefined>) {
    if (this.ignoreRequest() || isOffline() || typeof navigator.sendBeacon !== 'function') {
      return;
    }

    try {
      const body = JSON.stringify({ ...payload, ...getBaseHeaders(this.options), ..._headers });
      navigator.sendBeacon(`${this.options.host}${path}`, body);
    } catch {
      // Ignore beacon failures in offline or restricted webview contexts
    }
  }

  setVirtualPath(path?: string) {
    if (!this.isInitialized) {
      return;
    }

    this.currentVirtualUrl = path !== undefined ? resolvePathUrl(path, this.options.baseUrl) : undefined;
  }

  async trackPageView(path?: string) {
    this.checkInitialized();

    const resolvedUrl =
      path !== undefined ? resolvePathUrl(path, this.options.baseUrl) : getWindowUrl(this.options.baseUrl);
    this.currentVirtualUrl = path !== undefined ? resolvedUrl : undefined;

    if (this.lastViewedPage === resolvedUrl) {
      return;
    }
    this.lastViewedPage = resolvedUrl;

    await this.trackEvent('$$pageView');
  }

  trackPageLeave() {
    this.checkInitialized();
    this.needsPageLeave = false;
    this.lastSignalAt = Date.now();
    this.sendBeacon('/l', this.getBasicEventData());
  }

  async trackEvent(eventName: string, props: EventProps = {}) {
    this.checkInitialized();

    const { eventData, userData, beacon = false } = props;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload: any = {
      ...this.getBasicEventData(),
      name: eventName,
    };
    if (eventData && Object.keys(eventData).length > 0) {
      payload.customData = eventData;
    }
    if (userData && Object.keys(userData).length > 0) {
      payload.userData = userData;
    }

    if (!this.ignoreRequest() && !isOffline()) {
      this.needsPageLeave = !isPageHidden();
      this.lastSignalAt = Date.now();
    }

    if (beacon) {
      this.sendBeacon('/e', payload);
    } else {
      const headers = getBasicEventHeaders(this.getCurrentUrl(), this.options);
      await this.sendRequest('/e', payload, headers);
    }
  }

  getUserIdentifier() {
    return getUserIdentifier();
  }

  async identify(props: IdentifyProps) {
    this.checkInitialized();

    if (this.isIdentifying) {
      return;
    }
    this.isIdentifying = true;
    const { identifier, displayName, avatarUrl, data, allowCookies: _allowCookies } = props;

    const payload = {
      identifier,
      displayName,
      avatarUrl,
      data,
    };

    try {
      await this.sendRequest('/i', payload, {
        'Allow-Cookies': String(this.options.allowCookies || _allowCookies || false),
      });

      sessionStorage.setItem(KEY_IDENTIFIER, identifier);
      if (displayName) {
        sessionStorage.setItem(KEY_DISPLAY_NAME, displayName);
      } else {
        sessionStorage.removeItem(KEY_DISPLAY_NAME);
      }
    } catch {
      sessionStorage.removeItem(KEY_IDENTIFIER);
      sessionStorage.removeItem(KEY_DISPLAY_NAME);
    } finally {
      this.isIdentifying = false;
    }
  }

  async updateUser(props: UpdateUserProps) {
    this.checkInitialized();

    if (this.isIdentifying) {
      console.warn('Vemetric is identifying, skipping updateUser');
      return;
    }

    if (!getUserIdentifier()) {
      console.warn('Vemetric: No user identified, cannot update user.');
      return;
    }

    const { displayName, avatarUrl, ...data } = props;
    await this.sendRequest('/u', { data, displayName, avatarUrl, identifier: getUserIdentifier() });
  }

  async resetUser() {
    this.checkInitialized();

    this.needsPageLeave = false;
    this.lastSignalAt = 0;

    sessionStorage.removeItem(KEY_IDENTIFIER);
    sessionStorage.removeItem(KEY_DISPLAY_NAME);
    await this.sendRequest('/r');
  }

  enableTrackPageViews() {
    const pageView = () => {
      void this.trackPageView().catch(() => {});
    };

    const originalReplaceState = window.history.replaceState;
    if (originalReplaceState) {
      window.history.replaceState = function (...args) {
        originalReplaceState.apply(this, args);
        pageView();
      };
    }

    const originalPushState = window.history.pushState;
    if (originalPushState) {
      window.history.pushState = function (...args) {
        originalPushState.apply(this, args);
        pageView();
      };
      window.addEventListener('popstate', pageView);
    }

    window.addEventListener('hashchange', pageView);
  }

  enableTrackOutboundLinks() {
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest) {
        return;
      }

      const link = target.closest('a');
      const href = link?.getAttribute('href');
      if (!href) {
        return;
      }

      try {
        const currentUrl = this.getCurrentUrl();
        const url = new URL(href, currentUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          return;
        }

        const currentOrigin = new URL(currentUrl).origin;
        const locationOrigin = window.location.origin;
        if (url.origin !== currentOrigin && (locationOrigin === 'null' || url.origin !== locationOrigin)) {
          void this.trackEvent('$$outboundLink', { eventData: { href }, beacon: true }).catch(() => {});
        }
      } catch {
        // Ignore invalid or unresolvable hrefs
      }
    });
  }

  enableTrackDataAttributes() {
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest) {
        return;
      }

      const element = target.closest(`[${DATA_ATTRIBUTE_EVENT}]`);
      if (!element) {
        return;
      }

      const eventName = element.getAttribute(DATA_ATTRIBUTE_EVENT);
      if (!eventName) {
        return;
      }

      // Collect custom data from other data attributes
      const customData: Record<string, string> = {};
      for (const attr of element.attributes) {
        if (attr.name.startsWith(`${DATA_ATTRIBUTE_EVENT}-`)) {
          const key = attr.name.slice(`${DATA_ATTRIBUTE_EVENT}-`.length);
          if (key.length === 0 || !attr.value) {
            continue;
          }

          customData[key] = attr.value;
        }
      }

      void this.trackEvent(eventName, { eventData: customData }).catch(() => {});
    });
  }
}

export type { Options };
