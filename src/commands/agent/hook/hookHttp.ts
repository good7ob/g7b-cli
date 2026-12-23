/**
 * HTTP for the hooks: same headers as ApiClient (Bearer key, User-Agent, epoch-ms, X-G7B-Session) but no response
 * interceptors. ApiClient prints on 401 / 403 / 404 and exits the process on 426 (ApiClient.ts response interceptor);
 * a hook must stay silent and always exit 0, so it gets its own axios instance. Every failure becomes a
 * HookHttpError with a kind the caller logs; nothing here writes to stdout / stderr or exits.
 */

import axios, { AxiosInstance } from 'axios';
import configService from '../../../services/ConfigService';
import { TIME_FORMAT_EPOCH_MS, TIME_FORMAT_HEADER, resolveApiKey } from '../../../services/ApiClient';
import { CredentialVault } from '../../../services/credentials';
import { SESSION_HEADER, sessionHeaderValue } from '../../../services/session';
import { USER_AGENT } from '../../../services/version';
import { longSafeTransformResponse } from '../../../utils/longSafeJson';
import { Budget } from './budget';
import { childLookup } from './dnsLookup';

/** `exhausted` = the budget was used up before the request could be sent (12-16 review M2). */
export type HookErrorKind = 'timeout' | 'exhausted' | 'network' | 'auth' | 'upgrade' | 'http' | 'biz';

export class HookHttpError extends Error {
  kind: HookErrorKind;
  status?: number;
  code?: number | string;
  payload?: any;

  constructor(kind: HookErrorKind, message: string, extra: { status?: number; code?: number | string; payload?: any } = {}) {
    super(message);
    this.name = 'HookHttpError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

export interface HookHttp {
  hasKey(): boolean;
  /** Returns the envelope's `data`. */
  get(url: string, params: Record<string, unknown>, budget: Budget, capMs?: number): Promise<any>;
  post(url: string, body: unknown, budget: Budget): Promise<any>;
}

function classify(e: any): HookHttpError {
  if (e instanceof HookHttpError) return e;
  if (axios.isCancel(e) || e?.code === 'ERR_CANCELED' || e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT') {
    return new HookHttpError('timeout', 'timeout');
  }
  const status: number | undefined = e?.response?.status;
  if (status == null) return new HookHttpError('network', `network ${e?.code ?? e?.message ?? 'error'}`);
  const body = e.response.data;
  const extra = { status, code: body?.code ?? status, payload: body };
  if (status === 401) return new HookHttpError('auth', 'HTTP 401', extra);
  if (status === 426) return new HookHttpError('upgrade', 'HTTP 426', extra);
  return new HookHttpError('http', `HTTP ${status}${body?.code != null ? ` code=${body.code}` : ''}`, extra);
}

function unwrap(body: any): any {
  const code = body?.code;
  if (code != null && code !== 200) {
    throw new HookHttpError('biz', `code=${code} ${body?.msg ?? body?.message ?? ''}`.trim(), { code, payload: body });
  }
  return body?.data;
}

export function createHookHttp(o: { apiUrl?: string; apiKey?: string; env?: NodeJS.ProcessEnv } = {}): HookHttp {
  const env = o.env ?? process.env;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
    [TIME_FORMAT_HEADER]: TIME_FORMAT_EPOCH_MS,
  };
  const session = sessionHeaderValue(env);
  if (session) headers[SESSION_HEADER] = session;
  // arc-0015: the stored key may be in the keychain (async); a Runner child has it in GOOD7OB_MCP_KEY (§5.3)
  let apiKey: Promise<string> | undefined;
  const keyFor = (timeoutMs: number) => (apiKey ??= o.apiKey !== undefined ? Promise.resolve(o.apiKey) : resolveApiKey(configService, env, { timeoutMs }));
  let instance: AxiosInstance | undefined;
  const http = async (timeoutMs: number) => {
    if (instance) return instance;
    const key = await keyFor(timeoutMs);
    return (instance ??= axios.create({
      baseURL: o.apiUrl ?? configService.get('apiUrl'),
      headers: key ? { ...headers, Authorization: `Bearer ${key}` } : headers,
      transformResponse: [longSafeTransformResponse],
    }));
  };
  const hasKey = () =>
    o.apiKey !== undefined
      ? !!o.apiKey
      : !!(env.GOOD7OB_PROFILE_LOCK?.trim() && env.GOOD7OB_MCP_KEY) || !!env.GOOD7OB_API_KEY || new CredentialVault(configService, { env }).hasApiKey();

  const send = async (budget: Budget, capMs: number | undefined, run: (i: AxiosInstance, timeout: number) => Promise<any>) => {
    const timeout = budget.timeoutFor(capMs);
    if (timeout <= 0 || budget.signal.aborted) throw new HookHttpError('exhausted', 'budget exhausted');
    try {
      const res = await run(await http(timeout), timeout);
      return unwrap(res.data);
    } catch (e) {
      throw classify(e);
    }
  };

  return {
    hasKey,
    get: (url, params, budget, capMs) => send(budget, capMs, (i, timeout) => i.get(url, { params, timeout, signal: budget.signal, lookup: childLookup(timeout) })),
    post: (url, body, budget) => send(budget, undefined, (i, timeout) => i.post(url, body, { timeout, signal: budget.signal, lookup: childLookup(timeout) })),
  };
}
