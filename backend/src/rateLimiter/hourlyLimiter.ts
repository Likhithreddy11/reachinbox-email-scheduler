import Redis from 'ioredis';
import { getEnv } from '../config/env';

/**
 * Atomic Lua script using Redis server TIME to enforce:
 *  1. Global hourly cap
 *  2. Per-sender hourly cap
 *  3. Per-campaign hourly cap
 *  4. Minimum gap between global send starts
 *  5. Minimum gap between per-sender send starts (respecting campaign delay & server min delay)
 *
 * KEYS:
 *  1 - global hourly counter key (prefix:global:{hourBucket})
 *  2 - sender hourly counter key (prefix:sender:{senderId}:{hourBucket})
 *  3 - campaign hourly counter key (prefix:campaign:{campaignId}:{hourBucket})
 *  4 - global last send timestamp key (prefix:gap:global)
 *  5 - sender last send timestamp key (prefix:gap:sender:{senderId})
 *
 * ARGV:
 *  1 - globalHourlyLimit
 *  2 - senderHourlyLimit
 *  3 - campaignHourlyLimit
 *  4 - minGlobalGapMs
 *  5 - minSenderGapMs
 *  6 - counterTtlSeconds
 *
 * Returns:
 *  Allowed: {1, "ALLOWED", nowMs, globalCount, senderCount, campaignCount}
 *  Denied:  {0, reason, retryAtMs, globalCount, senderCount, campaignCount}
 */
export const ACQUIRE_PERMIT_LUA = `
local timeParts = redis.call('TIME')
local sec = tonumber(timeParts[1])
local usec = tonumber(timeParts[2])
local nowMs = (sec * 1000) + math.floor(usec / 1000)

local globalLimit = tonumber(ARGV[1])
local senderLimit = tonumber(ARGV[2])
local campaignLimit = tonumber(ARGV[3])
local minGlobalGapMs = tonumber(ARGV[4])
local minSenderGapMs = tonumber(ARGV[5])
local counterTtlSec = tonumber(ARGV[6])

local globalCount = tonumber(redis.call('GET', KEYS[1]) or '0')
local senderCount = tonumber(redis.call('GET', KEYS[2]) or '0')
local campaignCount = tonumber(redis.call('GET', KEYS[3]) or '0')

local msInHour = 3600000
local nextHourMs = (math.floor(nowMs / msInHour) + 1) * msInHour

if globalCount >= globalLimit then
  return {0, 'GLOBAL_HOURLY_LIMIT', nextHourMs, globalCount, senderCount, campaignCount}
end

if senderCount >= senderLimit then
  return {0, 'SENDER_HOURLY_LIMIT', nextHourMs, globalCount, senderCount, campaignCount}
end

if campaignCount >= campaignLimit then
  return {0, 'CAMPAIGN_HOURLY_LIMIT', nextHourMs, globalCount, senderCount, campaignCount}
end

local lastGlobalMs = tonumber(redis.call('GET', KEYS[4]) or '0')
local lastSenderMs = tonumber(redis.call('GET', KEYS[5]) or '0')

local globalReadyAt = 0
if minGlobalGapMs > 0 and lastGlobalMs > 0 then
  globalReadyAt = lastGlobalMs + minGlobalGapMs
end

local senderReadyAt = 0
if minSenderGapMs > 0 and lastSenderMs > 0 then
  senderReadyAt = lastSenderMs + minSenderGapMs
end

local earliestReadyAt = math.max(globalReadyAt, senderReadyAt)
if earliestReadyAt > nowMs then
  return {0, 'MIN_DELAY', earliestReadyAt, globalCount, senderCount, campaignCount}
end

-- All checks passed: atomically consume permits and stamp send-start times
local newGlobal = redis.call('INCR', KEYS[1])
if newGlobal == 1 then
  redis.call('EXPIRE', KEYS[1], counterTtlSec)
end

local newSender = redis.call('INCR', KEYS[2])
if newSender == 1 then
  redis.call('EXPIRE', KEYS[2], counterTtlSec)
end

local newCampaign = redis.call('INCR', KEYS[3])
if newCampaign == 1 then
  redis.call('EXPIRE', KEYS[3], counterTtlSec)
end

local gapTtlMs = math.max(minGlobalGapMs, minSenderGapMs, 60000) * 2
if minGlobalGapMs > 0 then
  redis.call('SET', KEYS[4], tostring(nowMs), 'PX', gapTtlMs)
end
if minSenderGapMs > 0 then
  redis.call('SET', KEYS[5], tostring(nowMs), 'PX', gapTtlMs)
end

return {1, 'ALLOWED', nowMs, newGlobal, newSender, newCampaign}
`;

export type PermitDenialReason =
  | 'GLOBAL_HOURLY_LIMIT'
  | 'SENDER_HOURLY_LIMIT'
  | 'CAMPAIGN_HOURLY_LIMIT'
  | 'MIN_DELAY';

export interface PermitResult {
  allowed: boolean;
  reason: 'ALLOWED' | PermitDenialReason;
  timestampMs: number;
  hourWindow: string;
  counts: {
    global: number;
    sender: number;
    campaign: number;
  };
}

export interface AcquirePermitInput {
  senderId: string;
  campaignId: string;
  campaignHourlyLimit: number;
  campaignDelayMs: number;
  globalHourlyLimit?: number;
  senderHourlyLimit?: number;
  minGlobalGapMs?: number;
  prefix?: string;
}

export function formatUtcHourWindow(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  return `${y}${m}${day}${h}`;
}

export class DistributedRateLimiter {
  private readonly redis: Redis;
  private readonly defaultPrefix: string;

  constructor(redis: Redis, prefix?: string) {
    this.redis = redis;
    this.defaultPrefix = prefix ?? getEnv().RATE_LIMIT_PREFIX;
  }

  /**
   * Fetches Redis server time (ms) to compute the active UTC hour bucket consistently
   * across all workers. Falls back to Date.now() only if TIME response is malformed.
   */
  public async getServerTimeMs(): Promise<number> {
    const timeParts = (await this.redis.time()) as unknown as [string | number, string | number];
    const sec = Number(timeParts[0]);
    const usec = Number(timeParts[1]);
    if (!Number.isFinite(sec) || !Number.isFinite(usec)) {
      return Date.now();
    }
    return sec * 1000 + Math.floor(usec / 1000);
  }

  public async acquirePermit(input: AcquirePermitInput): Promise<PermitResult> {
    const env = getEnv();
    const prefix = input.prefix ?? this.defaultPrefix;
    const globalLimit = input.globalHourlyLimit ?? env.MAX_EMAILS_PER_HOUR;
    const senderLimit = input.senderHourlyLimit ?? env.MAX_EMAILS_PER_HOUR_PER_SENDER;
    const campaignLimit = Math.min(input.campaignHourlyLimit, senderLimit, globalLimit);
    const minGlobalGapMs = input.minGlobalGapMs ?? env.MIN_EMAIL_DELAY_MS;
    const minSenderGapMs = Math.max(minGlobalGapMs, input.campaignDelayMs);

    const serverNowMs = await this.getServerTimeMs();
    const hourWindow = formatUtcHourWindow(serverNowMs);

    const keys = [
      `${prefix}:global:${hourWindow}`,
      `${prefix}:sender:${input.senderId}:${hourWindow}`,
      `${prefix}:campaign:${input.campaignId}:${hourWindow}`,
      `${prefix}:gap:global`,
      `${prefix}:gap:sender:${input.senderId}`,
    ];

    const args = [
      String(globalLimit),
      String(senderLimit),
      String(campaignLimit),
      String(minGlobalGapMs),
      String(minSenderGapMs),
      '7200', // Keep hourly counters 2 hours for auditing/debugging after window rollover
    ];

    const raw = (await this.redis.eval(ACQUIRE_PERMIT_LUA, 5, ...keys, ...args)) as [
      number,
      'ALLOWED' | PermitDenialReason,
      number,
      number,
      number,
      number,
    ];

    const [allowedFlag, reason, tsMs, globalCount, senderCount, campaignCount] = raw;

    return {
      allowed: allowedFlag === 1,
      reason,
      timestampMs: Number(tsMs),
      hourWindow,
      counts: {
        global: Number(globalCount),
        sender: Number(senderCount),
        campaign: Number(campaignCount),
      },
    };
  }
}
