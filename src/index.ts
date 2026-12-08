import type {
  EventProps,
  IdentifyProps,
  IVemetric,
  Options as InternalOptions,
  QueuedItem,
  QueueItem,
  UpdateUserProps,
  VemetricMethod,
} from './types';
import { getUserIdentifier } from './util';

type Options = InternalOptions & { scriptUrl?: string };

const MAX_QUEUE_SIZE = 50;
const MAX_RETRY_ATTEMPTS = 5;
const INITIAL_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 30_000;

const STATE_METHODS = new Set<VemetricMethod>([
  'identify',
  'updateUser',
  'resetUser',
  'enableTrackPageViews',
  'enableTrackOutboundLinks',
  'enableTrackDataAttributes',
]);

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function enqueue(...args: QueueItem) {
  window.vmtrcq = window.vmtrcq || [];
  const item: QueuedItem = Object.assign([...args] as QueueItem, { _ts: Date.now() });

  if (window.vmtrcq.length >= MAX_QUEUE_SIZE) {
    const evictIndex = window.vmtrcq.findIndex((queued) => !STATE_METHODS.has(queued[0]));
    window.vmtrcq.splice(evictIndex !== -1 ? evictIndex : 0, 1);
  }

  window.vmtrcq.push(item);
}

if (typeof window !== 'undefined') {
  window.vmtrcq = window.vmtrcq || [];
  window.vmtrc = window.vmtrc || enqueue;
}

class Vemetric implements IVemetric {
  private isInitialized = false;
  private retryCount = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private onlineHandler?: () => void;

  private clearRetryState() {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    if (this.onlineHandler) {
      window.removeEventListener?.('online', this.onlineHandler);
      this.onlineHandler = undefined;
    }
    this.retryCount = 0;
  }

  private waitForOnline(options: Options) {
    if (this.onlineHandler) {
      return;
    }

    const onOnline = () => {
      this.clearRetryState();
      this.loadScript(options);
    };

    this.onlineHandler = onOnline;
    window.addEventListener?.('online', onOnline);
  }

  private createScriptElement(options: Options): HTMLScriptElement {
    const script = document.createElement('script');
    script.src = options.scriptUrl || 'https://cdn.vemetric.com/main.js';
    script.defer = true;
    script.id = 'vmtrc-scr';

    // TODO: can be removed at a later point:
    script.dataset.token = options.token;
    if (options.host) {
      script.dataset.host = options.host;
    }
    if (options.baseUrl) {
      script.dataset.baseUrl = options.baseUrl;
    }
    if (options.appName) {
      script.dataset.appName = options.appName;
    }
    if (options.appVersion) {
      script.dataset.appVersion = options.appVersion;
    }
    if (typeof options.allowCookies === 'boolean') {
      script.dataset.allowCookies = String(options.allowCookies);
    }
    if (typeof options.allowLocalhost === 'boolean') {
      script.dataset.allowLocalhost = String(options.allowLocalhost);
    }
    if (typeof options.trackPageViews === 'boolean') {
      script.dataset.trackPageViews = String(options.trackPageViews);
    }
    if (typeof options.trackOutboundLinks === 'boolean') {
      script.dataset.trackOutboundLinks = String(options.trackOutboundLinks);
    }
    if (typeof options.trackDataAttributes === 'boolean') {
      script.dataset.trackDataAttributes = String(options.trackDataAttributes);
    }
    if (typeof options.maskPaths !== 'undefined') {
      script.dataset.maskPaths = JSON.stringify(options.maskPaths);
    }

    return script;
  }

  private loadScript(options: Options) {
    if (document.getElementById('vmtrc-scr') || document.getElementById('vmtrc-scr-js')) {
      return;
    }

    if (isOffline()) {
      this.waitForOnline(options);
      return;
    }

    const script = this.createScriptElement(options);
    script.onload = () => {
      this.clearRetryState();
    };
    script.onerror = () => {
      script.parentNode?.removeChild(script);
      this.waitForOnline(options);

      if (isOffline()) {
        this.retryCount = 0;
        return;
      }

      if (this.retryCount < MAX_RETRY_ATTEMPTS) {
        const delay = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** this.retryCount, MAX_RETRY_DELAY_MS);
        this.retryCount += 1;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined;
          this.loadScript(options);
        }, delay);
      }
    };

    const head = document.head || document.getElementsByTagName('head')[0];
    head.appendChild(script);
  }

  init(options: Options): boolean {
    if (this.isInitialized || document.getElementById('vmtrc-scr') || document.getElementById('vmtrc-scr-js')) {
      return false;
    }

    this.isInitialized = true;
    window.vmtrcOptions = { sdk: 'web', ...options };
    this.loadScript(options);

    return true;
  }
  async trackPageView(path?: string): Promise<void> {
    if (path !== undefined) {
      await window.vmtrc?.('trackPageView', path);
    } else {
      await window.vmtrc?.('trackPageView');
    }
  }
  trackPageLeave(): void {
    window.vmtrc?.('trackPageLeave');
  }
  async trackEvent(eventName: string, props: EventProps = {}): Promise<void> {
    await window.vmtrc?.('trackEvent', eventName, props);
  }
  getUserIdentifier() {
    return getUserIdentifier();
  }
  async identify(props: IdentifyProps): Promise<void> {
    await window.vmtrc?.('identify', props);
  }
  async updateUser(data: UpdateUserProps): Promise<void> {
    await window.vmtrc?.('updateUser', data);
  }
  async resetUser(): Promise<void> {
    await window.vmtrc?.('resetUser');
  }
  enableTrackPageViews(): void {
    window.vmtrc?.('enableTrackPageViews');
  }
  enableTrackOutboundLinks(): void {
    window.vmtrc?.('enableTrackOutboundLinks');
  }
  enableTrackDataAttributes(): void {
    window.vmtrc?.('enableTrackDataAttributes');
  }
}

const vemetric = new Vemetric();

export { vemetric, type Options };
