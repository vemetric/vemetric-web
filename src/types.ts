import { vemetric } from './index';

export type Options = {
  token: string;
  host?: string;
  trackPageViews?: boolean;
  trackOutboundLinks?: boolean;
  trackDataAttributes?: boolean;
  allowCookies?: boolean;
  allowLocalhost?: boolean;
  /**
   * Patterns for masking URL path segments and/or path-scoped query parameters.
   *
   * - Path only: `'/product/*'` masks the pathname while preserving query parameters.
   * - Mask specific query params: `'/reset-password?token=*'` replaces matching values with `'*'`.
   * - Strip specific query params: `'/reset-password?token'` removes matching parameters.
   * - Strip all query params: `'/oauth/consent?*'` removes the entire query string (`'?*'` applies to all paths).
   * - Mask all query param values: `'/oauth/consent?*=*'` replaces every parameter value with `'*'`.
   */
  maskPaths?: string[];
  /**
   * Query parameter names (or wildcard patterns such as `'*_token'` or `'*'`)
   * whose values should be masked to `'*'` across all paths. Matching is case-insensitive.
   */
  maskQueryParams?: string[];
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
  trackPageView(): Promise<void>;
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

declare global {
  interface Window {
    vmtrcOptions?: Options;
    vmtrcq?: QueueItem[];
    vmtrc?: (...args: QueueItem) => void;
    Vemetric?: typeof vemetric;
  }
}
