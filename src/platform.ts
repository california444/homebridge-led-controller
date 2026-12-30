/**
 * @file src/platform.ts
 * @description Homebridge platform exposing every configured LED controller as Matter extended color light.
 * @author Roman Schlich
 */

import type { API, DynamicPlatformPlugin, Logging, MatterAccessory, MatterAPI, PlatformAccessory, PlatformConfig } from 'homebridge';

import { LedControllerClient } from './ledClient.js';
import { COLOR_MODE_COLOR_TEMPERATURE, RgbwwLedDevice } from './ledDevice.js';
import { DEFAULT_COLOR_TEMPERATURE_KELVIN, kelvinToMireds, MAX_COLOR_TEMPERATURE_MIREDS, MAX_LEVEL, MIN_COLOR_TEMPERATURE_MIREDS, MIN_LEVEL } from './mapping.js';
import { createDeviceLog, HomebridgeMatterAccess } from './matterAccess.js';
import { type LedControllerConfig, parseSettings, PLATFORM_NAME, type PlatformSettings, PLUGIN_NAME } from './settings.js';

const MAX_SERIAL_NUMBER_LENGTH = 32;
/** Short timeout: until the accessories are registered, commands for restored lights reach no handler. */
const INFO_TIMEOUT_MS = 2000;

/** One LED device with the accessory to register for it. */
interface PreparedDevice {
  accessory: MatterAccessory;
  device: RgbwwLedDevice;
  matterAccess: HomebridgeMatterAccess;
}

/** Matter-only dynamic platform. */
export class RgbwwPlatform implements DynamicPlatformPlugin {
  private readonly settings: PlatformSettings;
  private readonly cachedAccessories = new Map<string, MatterAccessory>();
  private readonly devices: RgbwwLedDevice[] = [];
  private isShutDown = false;

  /**
   * Create the platform.
   *
   * @param {Logging} log Platform logger.
   * @param {PlatformConfig} config Platform config.
   * @param {API} api Homebridge API.
   */
  constructor(
    private readonly log: Logging,
    config: PlatformConfig,
    private readonly api: API,
  ) {
    this.settings = parseSettings(config, log);
    api.on('didFinishLaunching', () => {
      this.start().catch((error: unknown) => this.log.error(`Starting failed: ${error instanceof Error ? error.message : String(error)}`));
    });
    api.on('shutdown', () => this.stop());
  }

  /**
   * Required by Homebridge for restored HomeKit accessories. The plugin registers none.
   *
   * @param {PlatformAccessory} accessory The restored accessory.
   */
  configureAccessory(accessory: PlatformAccessory): void {
    this.log.debug(`Ignoring HomeKit accessory ${accessory.displayName}`);
  }

  /**
   * Remember an accessory restored from the Matter cache.
   *
   * @param {MatterAccessory} accessory Copy of the cached accessory.
   */
  configureMatterAccessory(accessory: MatterAccessory): void {
    this.cachedAccessories.set(accessory.UUID, accessory);
  }

  /**
   * Register all configured devices, remove the others and start polling.
   *
   * @returns {Promise<void>} Resolves when all devices are started.
   */
  private async start(): Promise<void> {
    const { matter } = this.api;
    if (!matter) {
      this.log.error(
        'Matter is not enabled for this bridge, no lights are available. This plugin only supports Matter since version 3: enable Matter for the bridge or child bridge of the plugin and restart Homebridge.',
      );
      return;
    }
    const { controllers } = this.settings;
    if (controllers.length === 0) this.log.warn('No LED controllers configured');

    const prepared = await Promise.all(controllers.map(async (controller) => this.prepareDevice(matter, controller)));
    if (this.isShutDown) return;

    const configured = new Set(prepared.map(({ accessory }) => accessory.UUID));
    const removed = [...this.cachedAccessories.values()].filter(({ UUID }) => !configured.has(UUID));
    if (removed.length > 0) {
      this.log.info(`Removing devices that are no longer configured: ${removed.map(({ displayName }) => displayName).join(', ')}`);
      await matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removed);
    }
    if (prepared.length === 0) return;

    // Registered on every start, also when restored from the cache: handlers are not cached.
    await matter.registerPlatformAccessories(
      PLUGIN_NAME,
      PLATFORM_NAME,
      prepared.map(({ accessory }) => accessory),
    );
    for (const { accessory, device, matterAccess } of prepared) {
      if (this.isShutDown) return;
      // Homebridge logs a failed registration and resolves nevertheless.
      if ((await matterAccess.getState('onOff')) === undefined) {
        this.log.error(`Device ${accessory.displayName} could not be registered`);
        continue;
      }
      this.devices.push(device);
      device.start();
    }
    this.log.info(`Started with ${this.devices.length} device(s)`);
  }

  /** Stop polling and event connections of all devices. */
  private stop(): void {
    this.isShutDown = true;
    for (const device of this.devices) device.stop();
  }

  /**
   * Create the LED device and the Matter accessory for one controller.
   *
   * @param {MatterAPI} matter Homebridge Matter API.
   * @param {LedControllerConfig} controller Controller config.
   * @returns {Promise<PreparedDevice>} The device, also when the controller is offline.
   */
  private async prepareDevice(matter: MatterAPI, controller: LedControllerConfig): Promise<PreparedDevice> {
    const { name, host } = controller;
    // The host is the identity of the device: it is known even when the controller is offline at startup.
    const uuid = matter.uuid.generate(`${PLUGIN_NAME}:${host}`);
    const cached = this.cachedAccessories.get(uuid);
    const cachedLevel = cached?.clusters?.levelControl?.currentLevel;
    const matterAccess = new HomebridgeMatterAccess(matter, uuid, createDeviceLog(this.log, name));
    const device = new RgbwwLedDevice(
      {
        transitionMs: this.settings.transitionMs,
        pollIntervalMs: this.settings.pollIntervalMs,
        useEventServer: this.settings.useEventServer,
        initialLevel: typeof cachedLevel === 'number' ? cachedLevel : undefined,
      },
      new LedControllerClient(host),
      matterAccess,
    );
    const accessory: MatterAccessory = {
      UUID: uuid,
      displayName: name,
      deviceType: matter.deviceTypes.ExtendedColorLight,
      serialNumber: host.slice(0, MAX_SERIAL_NUMBER_LENGTH),
      manufacturer: 'Selbstbau',
      model: 'RGBWW Wifi Led Controller',
      firmwareRevision: (await this.readFirmwareVersion(controller)) ?? cached?.firmwareRevision,
      context: {},
      // Initial values only, Homebridge replaces them with the cached state.
      clusters: {
        onOff: { onOff: false },
        levelControl: { currentLevel: MAX_LEVEL, minLevel: MIN_LEVEL, maxLevel: MAX_LEVEL },
        colorControl: {
          currentHue: 0,
          currentSaturation: 0,
          colorTemperatureMireds: kelvinToMireds(DEFAULT_COLOR_TEMPERATURE_KELVIN),
          colorTempPhysicalMinMireds: MIN_COLOR_TEMPERATURE_MIREDS,
          colorTempPhysicalMaxMireds: MAX_COLOR_TEMPERATURE_MIREDS,
          // Matter rejects the default 0: the value must not be below the physical minimum.
          coupleColorTempToLevelMinMireds: MIN_COLOR_TEMPERATURE_MIREDS,
          colorMode: COLOR_MODE_COLOR_TEMPERATURE,
          enhancedColorMode: COLOR_MODE_COLOR_TEMPERATURE,
        },
      },
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handler interfaces lack the index signature of the target type
      handlers: device.handlers as MatterAccessory['handlers'],
    };
    return { accessory, device, matterAccess };
  }

  /**
   * Read the firmware version of a controller.
   *
   * @param {LedControllerConfig} controller Controller config.
   * @returns {Promise<string | undefined>} The version, undefined when unknown or offline.
   */
  private async readFirmwareVersion({ name, host }: LedControllerConfig): Promise<string | undefined> {
    try {
      const { deviceId, macAddress, firmwareVersion } = await new LedControllerClient(host, INFO_TIMEOUT_MS).getInfo();
      this.log.info(`Found controller ${name} at ${host} (id ${deviceId ?? '?'}, mac ${macAddress ?? '?'}, firmware ${firmwareVersion ?? '?'})`);
      return firmwareVersion;
    } catch (error) {
      this.log.warn(`Controller ${name} at ${host} not reachable at startup: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }
}
