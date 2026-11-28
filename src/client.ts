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

// Keep active sessions within Vemetric's 5-minute online window without excessive writes.
const HEARTBEAT_INTERVAL_MS = 60_000;
// Stop extending sessions when a visible tab has no user interaction.
const IDLE_TIMEOUT_MS = 3 * 60_000;
// Avoid duplicate /l beacons when visibilitychange and pagehide fire back-to-back.
const MIN_FINAL_SIGNAL_GAP_MS = 1_000;
const ACTIVITY_THROTTLE_MS = 1_000;
const USER_ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove'] as const;

function getContextId() {
  if (!sessionStorage.getItem(KEY_CONTEXT_ID)) {
    sessionStorage.setItem(KEY_CONTEXT_ID, (Math.random() + '').replace('0.', ''));
  }

  return sessionStorage.getItem(KEY_CONTEXT_ID);
}

function getUserDisplayName() {
  return sessionStorage.getItem(KEY_DISPLAY_NAME) || undefined;
}

function applyUrlMasking(url: string, maskPaths: string[] = []): string {
  if (maskPaths.length === 0) {
    return url;
  }

  const urlObj = new URL(url);
  const pathname = urlObj.pathname;

  const regexMaskPaths = maskPaths.map((url) => new RegExp(`^${url.replace(/\*/g, '[^/]+')}$`));
  for (let i = 0; i < regexMaskPaths.length; i++) {
    if (regexMaskPaths[i].test(pathname)) {
      urlObj.pathname = maskPaths[i];
      return urlObj.toString();
    }
  }
  return url;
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
  const maskedUrl = applyUrlMasking(url, options?.maskPaths);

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

function getBasicEventHeaders() {
  let referrer = document.referrer || undefined;
  if (referrer === getCurrentUrl()) {
    referrer = undefined;
  }

  return {
    'v-referrer': referrer || undefined,
  };
}

export class Vemetric implements IVemetric {
  private options: Options = DEFAULT_OPTIONS;
  private isInitialized = false;
  private isIdentifying = false;
  private lastViewedPage?: string;
  private heartbeatTimer?: ReturnType<typeof setTimeout>;
  private activityListenersAttached = false;
  private hasSessionActivity = false;
  private needsFinalSignal = false;
  private lastSignalAt = 0;
  private lastInteractionAt = 0;

  init(options: Options) {
    if (this.isInitialized) {
      return false;
    }

    if (!options.token || options.token.length < 3) {
      console.error('Vemetric: Please provide your Public Token.');
      return false;
    }

    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.options.maskPaths?.sort((a, b) => b.length - a.length);
    this.isInitialized = true;
    this.clearHeartbeatTimer();
    this.hasSessionActivity = false;
    this.needsFinalSignal = false;
    this.lastSignalAt = 0;
    this.lastInteractionAt = Date.now();

    if (isLocalhostBlocked(this.options)) {
      console.warn('Vemetric is ignoring requests because it is running on localhost.');
    }

    this.enableActivityTracking();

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

  private isPageHidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private clearHeartbeatTimer() {
    if (this.heartbeatTimer !== undefined) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private enableActivityTracking() {
    if (this.activityListenersAttached) {
      return;
    }
    this.activityListenersAttached = true;

    document.addEventListener('visibilitychange', () => {
      this.onVisibilityChange();
    });
    window.addEventListener('pagehide', () => {
      this.sendFinalActivitySignal();
    });
    USER_ACTIVITY_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, () => this.onUserActivity(), { passive: true });
    });
  }

  private onUserActivity() {
    const now = Date.now();
    if (now - this.lastInteractionAt < ACTIVITY_THROTTLE_MS) {
      return;
    }

    this.lastInteractionAt = now;
    if (!this.hasSessionActivity || this.isPageHidden()) {
      return;
    }

    this.needsFinalSignal = true;
    if (this.heartbeatTimer === undefined) {
      if (now - this.lastSignalAt >= HEARTBEAT_INTERVAL_MS) {
        this.sendActivitySignal(now);
      } else {
        this.scheduleHeartbeat();
      }
    }
  }

  private onVisibilityChange() {
    if (this.isPageHidden()) {
      this.sendFinalActivitySignal();
      return;
    }

    const now = Date.now();
    this.lastInteractionAt = now;
    if (!this.hasSessionActivity) {
      return;
    }

    this.needsFinalSignal = true;
    if (now - this.lastSignalAt >= HEARTBEAT_INTERVAL_MS) {
      this.sendActivitySignal(now);
    } else {
      this.scheduleHeartbeat();
    }
  }

  private scheduleHeartbeat() {
    this.clearHeartbeatTimer();
    if (!this.hasSessionActivity || this.isPageHidden() || this.ignoreRequest()) {
      return;
    }

    const delay = Math.max(0, HEARTBEAT_INTERVAL_MS - (Date.now() - this.lastSignalAt));
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = undefined;
      if (!this.hasSessionActivity || this.isPageHidden()) {
        return;
      }

      const now = Date.now();
      if (now - this.lastInteractionAt >= IDLE_TIMEOUT_MS) {
        return;
      }

      this.sendActivitySignal(now);
    }, delay);
  }

  private sendPageLeaveBeacon() {
    const payload = {
      ...getBasicEventData(this.options),
    };

    this.sendBeacon('/l', payload);
  }

  private sendActivitySignal(now = Date.now()) {
    if (this.ignoreRequest()) {
      return;
    }

    this.lastSignalAt = now;
    this.needsFinalSignal = true;
    this.sendPageLeaveBeacon();
    this.scheduleHeartbeat();
  }

  private sendFinalActivitySignal() {
    this.clearHeartbeatTimer();
    if (!this.hasSessionActivity || !this.needsFinalSignal) {
      return;
    }

    const now = Date.now();
    this.needsFinalSignal = false;
    if (now - this.lastInteractionAt >= IDLE_TIMEOUT_MS) {
      return;
    }
    if (now - this.lastSignalAt < MIN_FINAL_SIGNAL_GAP_MS) {
      return;
    }

    this.lastSignalAt = now;
    this.sendPageLeaveBeacon();
  }

  private recordTrackedActivity() {
    if (this.ignoreRequest()) {
      return;
    }

    const now = Date.now();
    this.hasSessionActivity = true;
    this.needsFinalSignal = !this.isPageHidden();
    this.lastSignalAt = now;
    this.lastInteractionAt = now;
    this.scheduleHeartbeat();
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

    const baseHeaders = getBaseHeaders(this.options);
    const headers = { ...baseHeaders, ..._headers };

    const blob = new Blob([JSON.stringify({ ...payload, ...headers })], {
      type: 'application/json',
    });
    navigator.sendBeacon(`${this.options.host}${path}`, blob);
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
    this.clearHeartbeatTimer();
    this.needsFinalSignal = false;
    this.lastSignalAt = Date.now();
    this.sendPageLeaveBeacon();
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

    this.recordTrackedActivity();

    if (beacon) {
      this.sendBeacon('/e', payload);
    } else {
      const headers = getBasicEventHeaders();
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

    this.clearHeartbeatTimer();
    this.hasSessionActivity = false;
    this.needsFinalSignal = false;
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
