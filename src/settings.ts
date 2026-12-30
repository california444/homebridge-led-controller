/**
 * @file src/settings.ts
 * @description Plugin identifiers and config parsing.
 * @author Roman Schlich
 */

import type { Logging, PlatformConfig } from 'homebridge';

import { normalizeHostName } from './ledClient.js';
import { isRecord } from './mapping.js';

/** npm package name, must match package.json. */
export const PLUGIN_NAME = 'homebridge-rgbww-led-controller';
/** Platform name in the Homebridge config, must match `pluginAlias` in config.schema.json. */
export const PLATFORM_NAME = 'RGBWW-LED-Controller';

export const DEFAULT_POLL_INTERVAL_SECONDS = 300;
export const DEFAULT_TRANSITION_MS = 600;
const MIN_POLL_INTERVAL_SECONDS = 10;

/** One configured LED controller. */
export interface LedControllerConfig {
  /** Device name. */
  name: string;
  /** Normalized host name or IP address, optionally with port. */
  host: string;
}

/** Validated platform settings. */
export interface PlatformSettings {
  /** Configured controllers. */
  controllers: LedControllerConfig[];
  /** Fade duration in milliseconds. */
  transitionMs: number;
  /** Connect to the event server of the controllers. */
  useEventServer: boolean;
  /** Poll interval in milliseconds. */
  pollIntervalMs: number;
}

/**
 * Read a number from the config.
 *
 * @param {unknown} value Config value.
 * @param {number} fallback Used when the value is missing or not a finite number.
 * @param {number} min Lower bound.
 * @returns {number} The number.
 */
function parseNumber(value: unknown, fallback: number, min: number): number {
  return Math.max(typeof value === 'number' && Number.isFinite(value) ? value : fallback, min);
}

/**
 * Check whether a normalized host can be used in a request URL.
 *
 * @param {string} host Normalized host.
 * @returns {boolean} True when it is a host name or IP address with an optional port.
 */
function isValidHost(host: string): boolean {
  return host !== '' && !/[\s/?#@]/.test(host) && URL.canParse(`http://${host}`);
}

/**
 * Extract the valid, unique LED controller entries from the config.
 *
 * Edge cases:
 *  - entries without a non-empty name or a valid hostName are skipped
 *  - duplicate hosts are skipped, compared without scheme, trailing slash and case
 *
 * @param {unknown} devices The `devices` config value.
 * @param {Logging} log Logger for skipped entries.
 * @returns {LedControllerConfig[]} Valid entries with normalized values.
 */
export function getControllerConfigs(devices: unknown, log: Pick<Logging, 'warn'>): LedControllerConfig[] {
  if (!Array.isArray(devices)) return [];
  const result: LedControllerConfig[] = [];
  const hosts = new Set<string>();
  for (const entry of devices as unknown[]) {
    const name = isRecord(entry) && typeof entry.name === 'string' ? entry.name.trim() : '';
    const host = isRecord(entry) && typeof entry.hostName === 'string' ? normalizeHostName(entry.hostName).toLowerCase() : '';
    if (name === '' || !isValidHost(host)) {
      log.warn(`Skipping invalid device config ${JSON.stringify(entry)}: name and a valid hostName are required`);
      continue;
    }
    if (hosts.has(host)) {
      log.warn(`Skipping device ${name}: host ${host} is configured more than once`);
      continue;
    }
    hosts.add(host);
    result.push({ name, host });
  }
  return result;
}

/**
 * Validate the platform config and apply defaults.
 *
 * @param {PlatformConfig} config Platform config from Homebridge.
 * @param {Logging} log Logger for skipped entries.
 * @returns {PlatformSettings} The settings.
 */
export function parseSettings(config: PlatformConfig, log: Pick<Logging, 'warn'>): PlatformSettings {
  return {
    controllers: getControllerConfigs(config.devices, log),
    transitionMs: parseNumber(config.transitionMs, DEFAULT_TRANSITION_MS, 0),
    useEventServer: config.useEventServer !== false,
    pollIntervalMs: parseNumber(config.pollIntervalSeconds, DEFAULT_POLL_INTERVAL_SECONDS, MIN_POLL_INTERVAL_SECONDS) * 1000,
  };
}
