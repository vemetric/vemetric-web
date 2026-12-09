import type {
  EventProps,
  IdentifyProps,
  IVemetric,
  Options as InternalOptions,
  QueuedItem,
  QueueItem,
  UpdateUserProps,
} from './types';
import { getUserIdentifier } from './util';

type Options = InternalOptions & { scriptUrl?: string };

const MAX_QUEUE_SIZE = 50;
const MAX_RETRY_ATTEMPTS = 5;
const INITIAL_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 30_000;

let isInitialized = false;
let retryCount = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let onlineHandler: (() => void) | undefined;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const hasScript = () => Boolean(document.getElementById('vmtrc-scr') || document.getElementById('vmtrc-scr-js'));
const call = (...args: QueueItem) => window.vmtrc?.(...args);

function enqueue(...args: QueueItem) {
  const queue = (window.vmtrcq = window.vmtrcq || []);
  const item: QueuedItem = Object.assign([...args] as QueueItem, { _ts: Date.now() });

  if (queue.length >= MAX_QUEUE_SIZE) {
    const evictIndex = queue.findIndex((queued) => queued[0].startsWith('track'));
    queue.splice(evictIndex !== -1 ? evictIndex : 0, 1);
  }

  queue.push(item);
}

if (typeof window !== 'undefined') {
  window.vmtrcq = window.vmtrcq || [];
  window.vmtrc = window.vmtrc || enqueue;
}

function clearRetryState() {
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  if (onlineHandler) {
    window.removeEventListener?.('online', onlineHandler);
    onlineHandler = undefined;
  }
  retryCount = 0;
}

function waitForOnline(options: Options) {
  if (onlineHandler) {
    return;
  }

  onlineHandler = () => {
    clearRetryState();
    loadScript(options);
  };
  window.addEventListener?.('online', onlineHandler);
}

function createScriptElement(options: Options): HTMLScriptElement {
  const script = document.createElement('script');
  script.src = options.scriptUrl || 'https://cdn.vemetric.com/main.js';
  script.defer = true;
  script.id = 'vmtrc-scr';

  // TODO: can be removed at a later point:
  const { dataset } = script;
  dataset.token = options.token;
  if (options.host) {
    dataset.host = options.host;
  }
  if (typeof options.allowCookies === 'boolean') {
    dataset.allowCookies = String(options.allowCookies);
  }
  if (typeof options.allowLocalhost === 'boolean') {
    dataset.allowLocalhost = String(options.allowLocalhost);
  }
  if (typeof options.trackPageViews === 'boolean') {
    dataset.trackPageViews = String(options.trackPageViews);
  }
  if (typeof options.trackOutboundLinks === 'boolean') {
    dataset.trackOutboundLinks = String(options.trackOutboundLinks);
  }
  if (typeof options.trackDataAttributes === 'boolean') {
    dataset.trackDataAttributes = String(options.trackDataAttributes);
  }
  if (typeof options.maskPaths !== 'undefined') {
    dataset.maskPaths = JSON.stringify(options.maskPaths);
  }

  return script;
}

function loadScript(options: Options) {
  if (hasScript()) {
    return;
  }

  if (isOffline()) {
    waitForOnline(options);
    return;
  }

  const script = createScriptElement(options);
  script.onload = clearRetryState;
  script.onerror = () => {
    script.parentNode?.removeChild(script);
    waitForOnline(options);

    if (isOffline()) {
      retryCount = 0;
      return;
    }

    if (retryCount < MAX_RETRY_ATTEMPTS) {
      const delay = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** retryCount++, MAX_RETRY_DELAY_MS);
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        loadScript(options);
      }, delay);
    }
  };

  (document.head || document.getElementsByTagName('head')[0]).appendChild(script);
}

const vemetric: IVemetric = {
  init(options: Options): boolean {
    if (isInitialized || hasScript()) {
      return false;
    }

    isInitialized = true;
    window.vmtrcOptions = { sdk: 'web', ...options };
    loadScript(options);

    return true;
  },
  async trackPageView(path?: string): Promise<void> {
    await (path !== undefined ? call('trackPageView', path) : call('trackPageView'));
  },
  trackPageLeave(): void {
    call('trackPageLeave');
  },
  async trackEvent(eventName: string, props: EventProps = {}): Promise<void> {
    await call('trackEvent', eventName, props);
  },
  getUserIdentifier() {
    return getUserIdentifier();
  },
  async identify(props: IdentifyProps): Promise<void> {
    await call('identify', props);
  },
  async updateUser(data: UpdateUserProps): Promise<void> {
    await call('updateUser', data);
  },
  async resetUser(): Promise<void> {
    await call('resetUser');
  },
  enableTrackPageViews(): void {
    call('enableTrackPageViews');
  },
  enableTrackOutboundLinks(): void {
    call('enableTrackOutboundLinks');
  },
  enableTrackDataAttributes(): void {
    call('enableTrackDataAttributes');
  },
};

export { vemetric, type Options };
