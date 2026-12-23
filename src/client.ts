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
  maskQueryParams: [],
  sdk: 'script',
  sdkVersion: '%VEMETRIC_SDK_VERSION%',
};

const DATA_ATTRIBUTE_EVENT = 'data-vmtrc';
const KEY_DISPLAY_NAME = '_vmDn';
const KEY_CONTEXT_ID = '_vmCtx';

// Avoid duplicate /l beacons when visibilitychange and pagehide fire back-to-back.
const MIN_PAGE_LEAVE_GAP_MS = 1_000;

function getContextId() {
  if (!sessionStorage.getItem(KEY_CONTEXT_ID)) {
    sessionStorage.setItem(KEY_CONTEXT_ID, (Math.random() + '').replace('0.', ''));
  }

  return sessionStorage.getItem(KEY_CONTEXT_ID);
}

function getUserDisplayName() {
  return sessionStorage.getItem(KEY_DISPLAY_NAME) || undefined;
}

type QueryRule =
  { type: 'strip-all' } | { type: 'mask-all' } | { type: 'strip'; regex: RegExp } | { type: 'mask'; regex: RegExp };

type ParsedMaskPath = {
  rawLength: number;
  pathPattern: string;
  pathRegex: RegExp | null;
  queryRules: QueryRule[];
};

function escapeRegex(value: string): string {
  return value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function createQueryKeyRegex(keyPattern: string): RegExp {
  return new RegExp(`^${escapeRegex(keyPattern).replace(/\*/g, '.*')}$`, 'i');
}

function parseQueryPattern(queryPattern: string): QueryRule[] {
  if (!queryPattern) {
    return [];
  }

  const rules: QueryRule[] = [];
  for (const part of queryPattern.split('&')) {
    if (!part) {
      continue;
    }

    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      const key = safeDecodeURIComponent(part);
      if (!key) {
        continue;
      }
      if (key === '*') {
        rules.push({ type: 'strip-all' });
      } else {
        rules.push({ type: 'strip', regex: createQueryKeyRegex(key) });
      }
    } else {
      const key = safeDecodeURIComponent(part.slice(0, eqIdx));
      if (!key) {
        continue;
      }
      if (key === '*') {
        rules.push({ type: 'mask-all' });
      } else {
        rules.push({ type: 'mask', regex: createQueryKeyRegex(key) });
      }
    }
  }

  return rules;
}

function parseMaskPath(pattern: string): ParsedMaskPath {
  const queryIdx = pattern.indexOf('?');
  const pathPattern = queryIdx === -1 ? pattern : pattern.slice(0, queryIdx);
  const queryPattern = queryIdx === -1 ? '' : pattern.slice(queryIdx + 1);
  const normalizedPathPattern = pathPattern ? normalizePathname(pathPattern) : '';

  return {
    rawLength: pattern.length,
    pathPattern,
    pathRegex: normalizedPathPattern
      ? new RegExp(`^${escapeRegex(normalizedPathPattern).replace(/\*/g, '[^/]+')}$`)
      : null,
    queryRules: parseQueryPattern(queryPattern),
  };
}

function parseMaskQueryParams(maskQueryParams: string[]): QueryRule[] {
  const rules: QueryRule[] = [];
  for (const param of maskQueryParams) {
    if (!param) {
      continue;
    }
    const normalized = param.endsWith('=*') ? param.slice(0, -2) : param;
    if (!normalized) {
      continue;
    }
    if (normalized === '*') {
      rules.push({ type: 'mask-all' });
    } else {
      rules.push({ type: 'mask', regex: createQueryKeyRegex(normalized) });
    }
  }
  return rules;
}

function applyQueryRules(urlObj: URL, rules: QueryRule[]): boolean {
  if (rules.length === 0 || !urlObj.search) {
    return false;
  }

  let modified = false;

  for (const rule of rules) {
    if (!urlObj.search) {
      break;
    }

    if (rule.type === 'strip-all') {
      urlObj.search = '';
      modified = true;
      break;
    }

    const keys = Array.from(new Set(urlObj.searchParams.keys()));
    if (rule.type === 'mask-all') {
      for (const key of keys) {
        urlObj.searchParams.set(key, '*');
      }
      modified = true;
      continue;
    }

    for (const key of keys) {
      if (rule.regex.test(key)) {
        if (rule.type === 'strip') {
          urlObj.searchParams.delete(key);
        } else {
          urlObj.searchParams.set(key, '*');
        }
        modified = true;
      }
    }
  }

  return modified;
}

export function applyUrlMasking(url: string, maskPaths: string[] = [], maskQueryParams: string[] = []): string {
  const safeMaskPaths = Array.isArray(maskPaths) ? maskPaths : [];
  const safeMaskQueryParams = Array.isArray(maskQueryParams) ? maskQueryParams : [];

  if (safeMaskPaths.length === 0 && safeMaskQueryParams.length === 0) {
    return url;
  }

  let urlObj: URL;
  try {
    urlObj = new URL(url);
  } catch {
    return url;
  }

  const normalizedPathname = normalizePathname(urlObj.pathname);
  let modified = false;
  let pathnameMasked = false;

  if (safeMaskPaths.length > 0) {
    const parsedPaths = safeMaskPaths
      .filter((pattern): pattern is string => typeof pattern === 'string' && pattern.length > 0)
      .map(parseMaskPath)
      .sort((a, b) => b.pathPattern.length - a.pathPattern.length || b.rawLength - a.rawLength);

    for (const parsed of parsedPaths) {
      const pathMatches = parsed.pathRegex === null || parsed.pathRegex.test(normalizedPathname);
      if (!pathMatches) {
        continue;
      }

      if (!pathnameMasked && parsed.pathPattern) {
        if (urlObj.pathname !== parsed.pathPattern) {
          urlObj.pathname = parsed.pathPattern;
          modified = true;
        }
        pathnameMasked = true;
      }

      if (applyQueryRules(urlObj, parsed.queryRules)) {
        modified = true;
      }
    }
  }

  if (safeMaskQueryParams.length > 0) {
    const globalQueryRules = parseMaskQueryParams(
      safeMaskQueryParams.filter((param): param is string => typeof param === 'string'),
    );
    if (applyQueryRules(urlObj, globalQueryRules)) {
      modified = true;
    }
  }

  return modified ? urlObj.toString() : url;
}

function getCurrentUrl() {
  return window.location.href;
}

function isLocalhost() {
  const hostname = window.location.hostname;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.startsWith('localhost:');
}

function isLocalhostBlocked(options: Options) {
  return isLocalhost() && !options.allowLocalhost;
}

function getBasicEventData(options?: Options) {
  const url = getCurrentUrl();
  const maskedUrl = applyUrlMasking(url, options?.maskPaths, options?.maskQueryParams);

  return {
    url: maskedUrl,
    contextId: getContextId(),
    identifier: getUserIdentifier(),
    displayName: getUserDisplayName(),
  };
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
  };
}

function getBasicEventHeaders(options?: Options) {
  const currentUrl = getCurrentUrl();
  let referrer = document.referrer || undefined;
  if (referrer === currentUrl) {
    referrer = undefined;
  } else if (referrer) {
    try {
      const currentOrigin = new URL(currentUrl).origin;
      if (new URL(referrer).origin === currentOrigin) {
        referrer = applyUrlMasking(referrer, options?.maskPaths, options?.maskQueryParams);
      }
    } catch {
      // Ignore invalid referrer or current URL
    }
  }

  return {
    'v-referrer': referrer || undefined,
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

    this.options = {
      ...DEFAULT_OPTIONS,
      ...options,
      maskPaths: Array.isArray(options.maskPaths) ? [...options.maskPaths] : DEFAULT_OPTIONS.maskPaths,
      maskQueryParams: Array.isArray(options.maskQueryParams)
        ? [...options.maskQueryParams]
        : DEFAULT_OPTIONS.maskQueryParams,
    };
    this.isInitialized = true;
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
        this.sendBeacon('/l', getBasicEventData(this.options));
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
      this.trackPageView();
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

  private ignoreRequest() {
    if (isLocalhostBlocked(this.options) || window.location.protocol === 'file:') {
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
    if (this.ignoreRequest()) {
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
        reject({
          status: req.status,
          statusText: req.statusText,
        });
      };

      req.send(payload ? JSON.stringify(payload) : undefined);
    });
  }

  private sendBeacon(path: string, payload?: Record<string, unknown>, _headers?: Record<string, string | undefined>) {
    if (this.ignoreRequest()) {
      return;
    }

    const body = JSON.stringify({ ...payload, ...getBaseHeaders(this.options), ..._headers });
    navigator.sendBeacon(`${this.options.host}${path}`, body);
  }

  async trackPageView() {
    this.checkInitialized();

    const currentUrl = getCurrentUrl();
    if (this.lastViewedPage === currentUrl) {
      return;
    }
    this.lastViewedPage = currentUrl;

    await this.trackEvent('$$pageView');
  }

  trackPageLeave() {
    this.checkInitialized();
    this.needsPageLeave = false;
    this.lastSignalAt = Date.now();
    this.sendBeacon('/l', getBasicEventData(this.options));
  }

  async trackEvent(eventName: string, props: EventProps = {}) {
    this.checkInitialized();

    const { eventData, userData, beacon = false } = props;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload: any = {
      ...getBasicEventData(this.options),
      name: eventName,
    };
    if (eventData && Object.keys(eventData).length > 0) {
      payload.customData = eventData;
    }
    if (userData && Object.keys(userData).length > 0) {
      payload.userData = userData;
    }

    if (!this.ignoreRequest()) {
      this.needsPageLeave = !isPageHidden();
      this.lastSignalAt = Date.now();
    }

    if (beacon) {
      this.sendBeacon('/e', payload);
    } else {
      const headers = getBasicEventHeaders(this.options);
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
    const pageView = () => this.trackPageView();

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

      const url = new URL(href, getCurrentUrl());
      if (url.origin !== window.location.origin) {
        this.trackEvent('$$outboundLink', { eventData: { href }, beacon: true });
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

      this.trackEvent(eventName, { eventData: customData });
    });
  }
}

export type { Options };
