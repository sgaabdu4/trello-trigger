import type http from 'node:http';
import type {
  createCfAccessVerifier,
  createRateLimiter,
} from '../src/auth.mjs';
import type {
  copyProjectLogo,
  discoverBoards,
  saveTargetsFile,
} from '../src/discover.mjs';
import type { createNotifier } from '../src/notify.mjs';
import type { createOtpManager } from '../src/otp.mjs';
import type { createCoordinatorManager } from '../src/state.mjs';
import type { createT3Client } from '../src/t3.mjs';

export interface ErrorLogger {
  error: (...args: unknown[]) => void;
}

export interface MinimalLogger extends ErrorLogger {
  info: (...args: unknown[]) => void;
  log?: (...args: unknown[]) => void;
}

export interface EmailConfig {
  enabled?: boolean;
  provider?: string | null;
  to?: string[];
  from?: string;
  resendApiKey?: string;
  smtp?: {
    host?: string;
    port?: number;
    user?: string;
    pass?: string;
  };
  [key: string]: unknown;
}

export interface TargetEntry {
  id: string;
  name: string;
  logoUrl?: string | null;
  description?: string;
  trelloUrl: string;
  projectPath: string;
  threadId: string;
  everyMinutes: number;
  prompt?: string;
  [key: string]: unknown;
}

export interface T3ClientOptions {
  t3Bin: string;
  execFileImpl?: (
    file: string,
    args: string[],
    options?: Record<string, unknown>
  ) => Promise<{ stdout: string }>;
  readLeaseImpl?: (
    projectPath: string,
    everyMinutes: number,
    nowMs?: number
  ) => { live: boolean; runId: string | null; startedAt: string | null };
  timeoutMs?: number;
}

export type T3Client = ReturnType<typeof createT3Client>;

export interface SmtpSendParams {
  email: EmailConfig;
  subject: string;
  text: string;
  html: string;
}

export interface EmailContent {
  subject: string;
  title: string;
  summary: string;
  trelloUrl?: string;
  actionLabel?: string;
}

export interface NotifierOptions {
  email?: EmailConfig;
  ownerName?: string;
  fetchImpl?: (
    url: string,
    init?: RequestInit
  ) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
  smtpSendImpl?: (params: SmtpSendParams) => Promise<void>;
  logger?: ErrorLogger;
}

export type Notifier = ReturnType<typeof createNotifier>;

export interface DiscoverBoardsOptions {
  scanDirs?: string[];
  t3Client?: Partial<Pick<T3Client, 'listProjectThreads'>> | null;
  existingTargets?: TargetEntry[];
}

export interface OtpManagerOptions {
  allowedEmails?: string[];
  notifier: {
    sendOtp: (params: {
      to: string;
      code: string;
    }) => Promise<{ sent: boolean; error?: string }>;
  };
  ttlMs?: number;
  maxAttempts?: number;
  now?: () => number;
  logger?: MinimalLogger;
}

export interface CfAccessVerifierOptions {
  teamDomain?: string;
  aud?: string;
  allowedEmails?: string[];
  fetchImpl?: (
    url: string,
    init?: RequestInit
  ) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
  now?: () => number;
  cacheTtlMs?: number;
}

export interface CoordinatorManagerOptions {
  targets: TargetEntry[];
  t3Client: Pick<T3Client, 'inspectTarget' | 'triggerTarget'>;
  notifier: Pick<Notifier, 'notifyFinished'> & Partial<Notifier>;
  ownerName?: string;
  pollActiveMs?: number;
  pollWatchedIdleMs?: number;
  settlePolls?: number;
  startTimeoutMs?: number;
  cooldownMs?: number;
  now?: () => number;
  logger?: MinimalLogger;
}

export type RunPhase =
  'idle' | 'starting' | 'checking' | 'working' | 'waiting_owner';

export interface RunState {
  target: TargetEntry;
  phase: RunPhase;
  startedAt: string | null;
  lastCompletedAt: string | null;
  lastDurationMs: number | null;
  lastOutcome: string | null;
  lastUpdatedAt: string | null;
  cooldownUntil: number | null;
  activeTaskCount: number;
  watchedPrCount: number;
  leaseLive: boolean;
  hostOnline: boolean;
  errorMessage: string | null;
  _latestRunId: string | null;
  _baselineRunId: string | null;
  _sawRunStart: boolean;
  _notifyOnFinish: boolean;
  _settleCount: number;
  _consecutiveErrors: number;
  _triggerSentAtMs: number | null;
  _startedBy: string | null;
}

export interface TargetView {
  id: string;
  name: string;
  logoUrl: string | null;
  description?: string;
  trelloUrl: string;
  phase: RunPhase;
  busy: boolean;
  startedAt: string | null;
  lastCompletedAt: string | null;
  lastDurationMs: number | null;
  lastOutcome: string | null;
  cooldownUntil: string | null;
  activeTaskCount: number;
  watchedPrCount: number;
  hostOnline: boolean;
  errorMessage: string | null;
}

export interface CardView {
  mode: string;
  phase: string;
  tone: string;
  pillLabel: string;
  showFlow: boolean;
  nodes?: string[];
  segments?: string[];
  cooldownSec?: number;
  busy: boolean;
  justFinished: boolean;
}

export interface ManagedBoard {
  id: string;
  name: string;
  enabled: boolean;
  ready: boolean;
}

export interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<unknown>;
}

export interface ServerReply {
  error?: string;
  ownerName?: string;
  isAdmin?: boolean;
  canSignOut?: boolean;
  notifications?: { enabled: boolean } | null;
  targets?: TargetView[];
  boards?: ManagedBoard[];
  snapshot?: ServerReply;
  target?: TargetView;
}

export interface PageState {
  targets: TargetView[];
  ownerName: string;
  isAdmin: boolean;
  manageBoards: ManagedBoard[];
  manageLoading: boolean;
  manageBusyIds: Set<string>;
  lastRenderedSignature: string;
  pendingStartIds: Set<string>;
  justFinishedIds: Map<string, number>;
  notifications: { enabled: boolean } | null;
  deferredInstallPrompt: InstallPromptEvent | null;
  eventSource: EventSource | null;
  clockTimer: ReturnType<typeof setInterval> | null;
}

export interface ServiceWorkerScope {
  skipWaiting: () => Promise<void>;
  clients: { claim: () => Promise<void> };
  addEventListener: (
    type: 'install' | 'activate' | 'fetch',
    listener: (event: {
      request: Request;
      waitUntil: (work: Promise<unknown>) => void;
      respondWith: (response: Promise<Response>) => void;
    }) => void
  ) => void;
}

export interface ManagerEventData {
  serverTime?: string;
  targets?: TargetView[];
  target?: TargetView;
  snapshot?: ManagerEventData;
}

export interface ManagerEvent {
  type: string;
  data: ManagerEventData;
}

export type CoordinatorManager = ReturnType<typeof createCoordinatorManager>;
export type OtpManager = ReturnType<typeof createOtpManager>;
export type CfAccessVerifier = ReturnType<typeof createCfAccessVerifier>;
export type RateLimiter = ReturnType<typeof createRateLimiter>;

export interface AppConfig {
  targetsFile: string;
  scanDirs?: string[];
  appUrl?: string;
  ownerName?: string;
  requireCfAccess?: boolean;
  cfAccessTeamDomain?: string;
  cfAccessAud?: string;
  originSharedSecret?: string;
  requireOriginToken?: boolean;
  allowedEmails?: string[];
  adminEmails?: string[];
  targets: TargetEntry[];
  [key: string]: unknown;
}

export interface AppServerOptions {
  config: AppConfig;
  manager: CoordinatorManager;
  notifier: Notifier;
  publicDir: string;
  t3Client?:
    | (Pick<T3Client, 'inspectTarget' | 'triggerTarget'> &
        Partial<Pick<T3Client, 'listProjectThreads'>>)
    | null;
  discoverBoardsImpl?: (
    options: DiscoverBoardsOptions & { existingTargets: TargetEntry[] }
  ) => ReturnType<typeof discoverBoards>;
  saveTargetsImpl?: typeof saveTargetsFile;
  copyLogoImpl?: typeof copyProjectLogo;
  otpManager?: OtpManager;
  authVerifier?: CfAccessVerifier;
  triggerRateLimiter?: RateLimiter;
  testEmailRateLimiter?: RateLimiter;
  logger?: MinimalLogger;
}

export type AppServer = http.Server & { reloadLogos: () => void };

export interface StartAppOptions {
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  port?: number;
  t3Client?: T3Client;
  registerSignals?: boolean;
  logger?: MinimalLogger & { log: (...args: unknown[]) => void };
}

export interface RegisterArgs {
  remove?: boolean;
  help?: boolean;
  project?: string;
  id?: string;
  name?: string;
  board?: string;
  thread?: string;
  logo?: string;
  every?: string;
  [key: string]: string | boolean | undefined;
}

export interface RunRegisterOptions {
  args: RegisterArgs;
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  t3ClientFactory?: (t3Bin: string) => Pick<T3Client, 'listProjectThreads'>;
  signalServer?: () => boolean;
}

export interface MockElement {
  id: string;
  innerHTML: string;
  textContent: string;
  disabled: boolean;
  dataset: Record<string, string>;
  classList: {
    add: (c: string) => void;
    remove: (c: string) => void;
    toggle: (c: string, force?: boolean) => void;
    contains: (c: string) => boolean;
  };
  addEventListener: (
    type: string,
    fn: (event?: Record<string, unknown>) => unknown
  ) => void;
  trigger: (type: string, event?: Record<string, unknown>) => unknown;
  appendChild: () => void;
  remove: () => void;
  querySelector: () => null;
  querySelectorAll: () => never[];
}

export interface OriginCall {
  url: string;
  method: string;
  originToken: string | null;
  authEmail: string | null;
  contentType: string | null;
  body: unknown;
}

export interface WorkerEnv {
  ORIGIN_SHARED_SECRET?: string;
  SESSION_SECRET?: string;
  VPC_ORIGIN?: {
    fetch: (url: string, init?: RequestInit) => Promise<Response>;
  };
}

export interface ThreadSummary {
  threadId?: string;
  title?: string;
  status?: string;
  archived?: boolean;
  parentThreadId?: string | null;
  activeRunId?: string | null;
  latestRunId?: string | null;
  updatedAt?: string | null;
  pendingBackgroundTasks?: unknown[];
  pullRequests?: Array<{ watching?: boolean }>;
  blockedOnThreadWait?: boolean;
  waitingForInput?: boolean;
  pendingRequestCount?: number;
}

export interface CoordinatorLease {
  live: boolean;
  runId: string | null;
  startedAt: string | null;
}

export interface SetupArgs {
  help?: boolean;
  installService?: boolean;
  json?: boolean;
  project?: string;
  id?: string;
  name?: string;
  board?: string;
  thread?: string;
  logo?: string;
  every?: string;
  port?: string;
  't3-bin'?: string;
  'app-url'?: string;
  'owner-name'?: string;
  'allowed-emails'?: string;
  'admin-emails'?: string;
  'scan-dirs'?: string;
  'email-to'?: string;
  'email-from'?: string;
  'resend-key-file'?: string;
  'smtp-host'?: string;
  'smtp-port'?: string;
  'smtp-user'?: string;
  'smtp-pass-file'?: string;
}

export interface RunSetupOptions {
  args: SetupArgs;
  rootDir?: string;
  platform?: NodeJS.Platform;
  t3ClientFactory?: (t3Bin: string) => Pick<T3Client, 'listProjectThreads'>;
  runServiceScript?: (scriptPath: string) => void;
}
