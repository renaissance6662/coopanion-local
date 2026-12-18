/**
 * 用量报告的汇率:离线构建只使用内置的静态汇率表，不请求任何实时汇率接口。
 */
import { USAGE_RATES, USAGE_RATES_DATE } from './config.ts';

/** 一个币种汇率的出处。`live` 带接口名、主页和接口给的日期。 */
export type UsageRateSource =
  | { kind: 'live'; feed: string; site: string; date: string }
  | { kind: 'builtin'; date: string };

export interface ResolvedUsageRates {
  rates: Record<string, number>;
  sources: Record<string, UsageRateSource>;
}

/** Offline build: no remote rate feeds are requested. */
export const RATE_FEEDS: readonly unknown[] = [];

export interface UsageRatesOptions {
  fetch?: typeof fetch;
  feeds?: readonly unknown[];
  now?: () => number;
}

export interface UsageRates {
  /** USAGE_RATES 里每个币种的汇率与出处。 */
  resolve(): Promise<ResolvedUsageRates>;
}

export function createUsageRates(_options: UsageRatesOptions = {}): UsageRates {
  return {
    async resolve() {
      const rates: Record<string, number> = {};
      const sources: Record<string, UsageRateSource> = {};
      for (const code of Object.keys(USAGE_RATES)) {
        rates[code] = USAGE_RATES[code]!;
        sources[code] = { kind: 'builtin', date: USAGE_RATES_DATE };
      }
      return { rates, sources };
    },
  };
}
