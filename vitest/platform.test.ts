/**
 * @file vitest/platform.test.ts
 * @description Tests for the platform lifecycle against a fake Homebridge API and a local fake LED controller.
 * @author Roman Schlich
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { API, Logging, MatterAccessory } from 'homebridge';

import registerPlugin from '../src/index.js';
import { RgbwwPlatform } from '../src/platform.js';
import { parseSettings } from '../src/settings.js';

const PLUGIN = 'homebridge-rgbww-led-controller';
const PLATFORM = 'RGBWW-LED-Controller';

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/**
 * Create a fake Homebridge API.
 *
 * @returns {object} The API, its Matter part and a function to emit events.
 */
function createApi() {
  const listeners = new Map<string, () => void>();
  const registered = new Set<string>();
  const matter = {
    uuid: { generate: (value: string) => `uuid:${value}` },
    deviceTypes: { ExtendedColorLight: { name: 'ExtendedColorLight' } },
    registerPlatformAccessories: vi.fn(async (_plugin: string, _platform: string, accessories: MatterAccessory[]) => {
      for (const { UUID } of accessories) registered.add(UUID);
    }),
    unregisterPlatformAccessories: vi.fn(async () => {}),
    updateAccessoryState: vi.fn(async (_uuid: string, _cluster: string, _attributes: object) => {}),
    getAccessoryState: vi.fn(async (uuid: string): Promise<object | undefined> => (registered.has(uuid) ? {} : undefined)),
  };
  const api = { matter, registerPlatform: vi.fn(), on: (event: string, listener: () => void) => listeners.set(event, listener) };
  return { api: api as unknown as API, matter, registerPlatform: api.registerPlatform, emit: (event: string) => listeners.get(event)?.() };
}

describe('RgbwwPlatform', () => {
  let server: Server;
  let host: string;
  let polls: number;
  let fake: ReturnType<typeof createApi>;

  /**
   * Create a platform with the fake API.
   *
   * @param {object} config Config overrides.
   * @returns {RgbwwPlatform} The platform.
   */
  function createPlatform(config: object): RgbwwPlatform {
    return new RgbwwPlatform(log as unknown as Logging, { platform: PLATFORM, useEventServer: false, ...config }, fake.api);
  }

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/info') {
        response.end('{"deviceid":"12345678","git_version":"vbs35","connection":{"mac":"aabbccddeeff"}}');
        return;
      }
      polls++;
      response.end('{"hsv":{"h":120,"s":50,"v":20,"ct":0}}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    polls = 0;
    fake = createApi();
  });

  afterEach(() => fake.emit('shutdown'));

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('should register the platform with Homebridge', () => {
    registerPlugin(fake.api);
    expect(fake.registerPlatform).toHaveBeenCalledWith(PLUGIN, PLATFORM, RgbwwPlatform);
  });

  test('should skip invalid and duplicate devices and apply defaults', () => {
    const devices = [{ name: ' A ', hostName: ' http://Led.local/ ' }, { name: 'B', hostName: 'led.local' }, { name: '', hostName: 'x' }, { name: 'C', hostName: 'a b' }, 'x'];
    expect(parseSettings({ platform: PLATFORM, devices }, log)).toEqual({
      controllers: [{ name: 'A', host: 'led.local' }],
      transitionMs: 600,
      useEventServer: true,
      pollIntervalMs: 300_000,
    });
    expect(log.warn).toHaveBeenCalledTimes(4);
    expect(parseSettings({ platform: PLATFORM, transitionMs: -1, pollIntervalSeconds: 1, useEventServer: false }, log)).toEqual({
      controllers: [],
      transitionMs: 0,
      useEventServer: false,
      pollIntervalMs: 10_000,
    });
  });

  test('should log an error and start nothing when Matter is not enabled', async () => {
    (fake.api as { matter?: unknown }).matter = undefined;
    createPlatform({ devices: [{ name: 'LED', hostName: host }] });
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Matter is not enabled')));
    expect(fake.matter.registerPlatformAccessories).not.toHaveBeenCalled();
    expect(polls).toBe(0);
  });

  test('should register the device, apply the polled state and stop on shutdown', async () => {
    createPlatform({ devices: [{ name: 'LED', hostName: `http://${host}/` }] });
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('Started with 1 device(s)'));
    const [plugin, platform, [accessory]] = fake.matter.registerPlatformAccessories.mock.calls[0];
    expect([plugin, platform]).toEqual([PLUGIN, PLATFORM]);
    expect(accessory).toMatchObject({ UUID: `uuid:${PLUGIN}:${host}`, displayName: 'LED', serialNumber: host, firmwareRevision: 'vbs35' });
    // Matter rejects the accessory when this is below the physical minimum.
    expect(accessory.clusters?.colorControl).toMatchObject({ coupleColorTempToLevelMinMireds: 154, colorTempPhysicalMinMireds: 154 });
    await vi.waitFor(() => expect(fake.matter.updateAccessoryState).toHaveBeenCalledWith(accessory.UUID, 'levelControl', { currentLevel: 51 }));
    fake.emit('shutdown');
    expect(polls).toBe(1);
  });

  test('should register an offline controller with the cached firmware version and level', async () => {
    const platform = createPlatform({ devices: [{ name: 'Offline', hostName: '127.0.0.1:1' }] });
    const cached = { UUID: `uuid:${PLUGIN}:127.0.0.1:1`, displayName: 'Offline', firmwareRevision: 'vbs34', clusters: { levelControl: { currentLevel: 127 } } };
    platform.configureMatterAccessory(cached as unknown as MatterAccessory);
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('Started with 1 device(s)'));
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Controller Offline at 127.0.0.1:1 not reachable at startup'));
    const [accessory] = fake.matter.registerPlatformAccessories.mock.calls[0][2];
    expect(accessory.firmwareRevision).toBe('vbs34');
    await accessory.handlers?.onOff?.on?.(undefined, { uuid: accessory.UUID });
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Setting color h:0 s:0 v:50')));
    expect(fake.matter.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  test('should unregister a cached device that is no longer configured', async () => {
    const platform = createPlatform({});
    const cached = { UUID: 'old', displayName: 'Old' } as MatterAccessory;
    platform.configureMatterAccessory(cached);
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(fake.matter.unregisterPlatformAccessories).toHaveBeenCalledWith(PLUGIN, PLATFORM, [cached]));
    expect(log.warn).toHaveBeenCalledWith('No LED controllers configured');
    expect(fake.matter.registerPlatformAccessories).not.toHaveBeenCalled();
  });

  test('should not start a device that Homebridge failed to register', async () => {
    fake.matter.registerPlatformAccessories.mockResolvedValueOnce();
    createPlatform({ devices: [{ name: 'LED', hostName: host }] });
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('Device LED could not be registered'));
    expect(polls).toBe(0);
  });

  test('should log a rejected registration and failing state updates', async () => {
    fake.matter.registerPlatformAccessories.mockRejectedValueOnce(new Error('server failed'));
    createPlatform({ devices: [{ name: 'LED', hostName: host }] });
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('Starting failed: server failed'));

    fake = createApi();
    fake.matter.updateAccessoryState.mockRejectedValue(new Error('not ready'));
    createPlatform({ devices: [{ name: 'LED', hostName: host }] });
    fake.emit('didFinishLaunching');
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith('[LED] Updating colorControl failed: not ready'));
  });

  test('should register nothing when shut down while starting', async () => {
    createPlatform({ devices: [{ name: 'LED', hostName: host }] });
    fake.emit('didFinishLaunching');
    fake.emit('shutdown');
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Found controller LED')));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake.matter.registerPlatformAccessories).not.toHaveBeenCalled();
  });
});
