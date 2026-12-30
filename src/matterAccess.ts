/**
 * @file src/matterAccess.ts
 * @description Access of one LED device to its Matter accessory in Homebridge.
 * @author Roman Schlich
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type { ClusterStateMap, Logging, MatterAPI } from 'homebridge';

/** Clusters of the extended color light the plugin reads and writes. */
export type LightCluster = 'onOff' | 'levelControl' | 'colorControl';

/** Logger of one device. */
export type DeviceLog = Record<'debug' | 'info' | 'warn' | 'error', (message: string) => void>;

/** What an LED device needs from Matter. */
export interface MatterAccess {
  /** Device logger. */
  readonly log: DeviceLog;
  /** Read the current attributes of a cluster, undefined when not available. */
  getState<K extends LightCluster>(cluster: K): Promise<Partial<ClusterStateMap[K]> | undefined>;
  /** Write attributes of a cluster. Never rejects. */
  updateState<K extends LightCluster>(cluster: K, attributes: Partial<ClusterStateMap[K]>): Promise<void>;
  /** Report whether the controller is reachable. Never rejects. */
  setReachable(reachable: boolean): Promise<void>;
}

/**
 * Create a logger that prefixes messages with the device name.
 *
 * @param {Logging} log Platform logger.
 * @param {string} name Device name.
 * @returns {DeviceLog} The device logger.
 */
export function createDeviceLog(log: Logging, name: string): DeviceLog {
  return {
    debug: (message) => log.debug(`[${name}] ${message}`),
    info: (message) => log.info(`[${name}] ${message}`),
    warn: (message) => log.warn(`[${name}] ${message}`),
    error: (message) => log.error(`[${name}] ${message}`),
  };
}

/** {@link MatterAccess} backed by the Homebridge Matter API. */
export class HomebridgeMatterAccess implements MatterAccess {
  /**
   * Runs a function in the async context of the constructor.
   *
   * Homebridge does not wait for state updates made inside a command handler and tracks that with an
   * AsyncLocalStorage. Timers started by a handler inherit it, so updates made long after the command would
   * not be waited for either.
   */
  private readonly runOutsideHandler = AsyncLocalStorage.snapshot();

  /**
   * Create the access for one accessory.
   *
   * @param {MatterAPI} matter Homebridge Matter API.
   * @param {string} uuid Accessory UUID.
   * @param {DeviceLog} log Device logger.
   */
  constructor(
    private readonly matter: MatterAPI,
    private readonly uuid: string,
    readonly log: DeviceLog,
  ) {}

  async getState<K extends LightCluster>(cluster: K): Promise<Partial<ClusterStateMap[K]> | undefined> {
    return this.matter.getAccessoryState(this.uuid, cluster);
  }

  async updateState<K extends LightCluster>(cluster: K, attributes: Partial<ClusterStateMap[K]>): Promise<void> {
    await this.write(cluster, attributes);
  }

  async setReachable(reachable: boolean): Promise<void> {
    // Works with Homebridge 2.6.0 but is not documented, check it with every Homebridge update.
    await this.write('bridgedDeviceBasicInformation', { reachable });
  }

  /**
   * Write attributes. Must not be awaited by a command handler: the command holds the cluster until it returns.
   *
   * @param {string} cluster Cluster name.
   * @param {Record<string, unknown>} attributes Attribute values.
   */
  private async write(cluster: string, attributes: Record<string, unknown>): Promise<void> {
    try {
      await this.runOutsideHandler(async () => this.matter.updateAccessoryState(this.uuid, cluster, attributes));
    } catch (error) {
      this.log.warn(`Updating ${cluster} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
