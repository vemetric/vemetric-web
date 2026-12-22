import { vemetric } from './index';

export type Options = {
  token: string;
  host?: string;
  baseUrl?: string;
  appName?: string;
  appVersion?: string;
  trackPageViews?: boolean;
  trackOutboundLinks?: boolean;
  trackDataAttributes?: boolean;
  allowCookies?: boolean;
  allowLocalhost?: boolean;
  maskPaths?: string[];
  sdk?: string;
  sdkVersion?: string;
};

export type UserDataProps = {
  set?: object;
  setOnce?: object;
  unset?: Array<string>;
};

export type UpdateUserProps = UserDataProps & {
  displayName?: string;
  avatarUrl?: string;
};

export type IdentifyProps = {
  identifier: string;
  displayName?: string;
  avatarUrl?: string;
  data?: UserDataProps;
  allowCookies?: boolean;
};

export type EventProps = {
  eventData?: Record<string, unknown>;
  userData?: UserDataProps;
  beacon?: boolean;
};

export interface IVemetric {
  init(options: Options): boolean;
  trackPageView(path?: string): Promise<void>;
  trackPageLeave(): void;
  trackEvent(eventName: string, props?: EventProps): Promise<void>;
  getUserIdentifier(): string | undefined;
  identify(props: IdentifyProps): Promise<void>;
  updateUser(data: UserDataProps): Promise<void>;
  resetUser(): Promise<void>;
  enableTrackPageViews(): void;
  enableTrackOutboundLinks(): void;
  enableTrackDataAttributes(): void;
}

export type VemetricMethod = keyof IVemetric;
export type QueueItem = {
  [K in VemetricMethod]: [K, ...Parameters<IVemetric[K]>];
}[VemetricMethod];
export type QueuedItem = QueueItem & { _ts?: number };

declare global {
  interface Window {
    vmtrcOptions?: Options;
    vmtrcq?: QueuedItem[];
    vmtrc?: (...args: QueueItem) => void;
    Vemetric?: typeof vemetric;
  }
}
