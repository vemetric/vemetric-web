import { Vemetric, type Options } from './client';
import type { VemetricMethod, QueueItem } from './types';

const MAX_QUEUED_EVENT_AGE_MS = 5 * 60 * 1000;
const STALE_SENSITIVE_METHODS = new Set<VemetricMethod>(['trackEvent', 'trackPageView', 'trackPageLeave']);

const vemetric = new Vemetric();

const executeMethod = (methodName: VemetricMethod, ...args: unknown[]) => {
  const method = vemetric[methodName];
  if (typeof method === 'function') {
    // @ts-expect-error - Method binding complexity
    return method.apply(vemetric, args);
  }
};

const scriptElement = document.currentScript as HTMLScriptElement;
const options: Options = window.vmtrcOptions || { token: '' };
if (scriptElement) {
  const token = scriptElement.getAttribute('data-token');
  if (token) {
    options.token = token;
  }

  const host = scriptElement.getAttribute('data-host');
  if (host) {
    options.host = host;
  }

  const baseUrl = scriptElement.getAttribute('data-base-url');
  if (baseUrl) {
    options.baseUrl = baseUrl;
  }

  const appName = scriptElement.getAttribute('data-app-name');
  if (appName) {
    options.appName = appName;
  }

  const appVersion = scriptElement.getAttribute('data-app-version');
  if (appVersion) {
    options.appVersion = appVersion;
  }

  const allowCookies = scriptElement.getAttribute('data-allow-cookies');
  if (allowCookies) {
    options.allowCookies = allowCookies === 'true';
  }

  const allowLocalhost = scriptElement.getAttribute('data-allow-localhost');
  if (allowLocalhost) {
    options.allowLocalhost = allowLocalhost === 'true';
  }

  const trackPageViews = scriptElement.getAttribute('data-track-page-views');
  if (trackPageViews) {
    options.trackPageViews = trackPageViews !== 'false';
  }
  const trackOutboundLinks = scriptElement.getAttribute('data-track-outbound-links');
  if (trackOutboundLinks) {
    options.trackOutboundLinks = trackOutboundLinks !== 'false';
  }
  const trackDataAttributes = scriptElement.getAttribute('data-track-data-attributes');
  if (trackDataAttributes) {
    options.trackDataAttributes = trackDataAttributes !== 'false';
  }

  const maskPaths = scriptElement.getAttribute('data-mask-paths');
  if (maskPaths) {
    try {
      options.maskPaths = JSON.parse(maskPaths);
    } catch (e) {
      console.warn('Failed to parse mask paths:', e);
    }
  }
}

vemetric.init(options);
window.vmtrc = (...queueItem: QueueItem) => {
  const [methodName, ...args] = queueItem;
  return executeMethod(methodName, ...args);
};

// Process any existing queue items
const now = Date.now();
while (window.vmtrcq && window.vmtrcq.length > 0) {
  const item = window.vmtrcq.shift()!;
  const [methodName, ...args] = item;
  if (
    STALE_SENSITIVE_METHODS.has(methodName) &&
    typeof item._ts === 'number' &&
    now - item._ts > MAX_QUEUED_EVENT_AGE_MS
  ) {
    if (methodName === 'trackPageView') {
      vemetric.setVirtualPath(args[0] as string | undefined);
    }
    continue;
  }
  const result = executeMethod(methodName, ...args);
  if (result && typeof (result as Promise<unknown>).catch === 'function') {
    (result as Promise<unknown>).catch(() => {});
  }
}
