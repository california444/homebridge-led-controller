/**
 * @file vitest/ledDevice.test.ts
 * @description Tests for the LED device: push updates, fade handling, request serialization, retries and reachability.
 * @author Roman Schlich
 */

import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';

import type { LedControllerClient } from '../src/ledClient.js';
import { COLOR_MODE_COLOR_TEMPERATURE, COLOR_MODE_HUE_SATURATION, type LedDeviceSettings, RgbwwLedDevice } from '../src/ledDevice.js';
import type { HsvColor } from '../src/mapping.js';
import type { MatterAccess } from '../src/matterAccess.js';

/** Receives (level, message) of every log call. */
const logSpy = vi.fn<(level: string, message: string) => void>();
/** Receives (cluster, attribute, value) of every attribute write. */
const attributeSpy = vi.fn<(cluster: string, attribute: string, value: unknown) => void>();

const matter: MatterAccess = {
  log: {
    debug: (message) => logSpy('debug', message),
    info: (message) => logSpy('info', message),
    warn: (message) => logSpy('warn', message),
    error: (message) => logSpy('error', message),
  },
  getState: async () => ({}),
  updateState: async (cluster, attributes) => {
    for (const [attribute, value] of Object.entries(attributes)) attributeSpy(cluster, attribute, value);
  },
  setReachable: async (reachable) => attributeSpy('bridgedDeviceBasicInformation', 'reachable', reachable),
};

const RED: HsvColor = { h: 0, s: 100, v: 100, ct: 2700 };

/**
 * Build a firmware color_event message.
 *
 * @param {HsvColor} hsv Color.
 * @returns {string} The JSON-RPC message.
 */
function colorEvent(hsv: HsvColor): string {
  return JSON.stringify({ jsonrpc: '2.0', method: 'color_event', params: { mode: 'hsv', hsv }, id: 1 });
}

/**
 * Wait for a number of milliseconds.
 *
 * @param {number} ms Delay.
 * @returns {Promise<void>} Resolves after the delay.
 */
async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('RgbwwLedDevice', () => {
  let server: Server;
  let port: number;
  let sockets: Socket[];
  let device: RgbwwLedDevice | undefined;
  let client: {
    host: string;
    getColor: ReturnType<typeof vi.fn<() => Promise<HsvColor>>>;
    setColor: ReturnType<typeof vi.fn<(color: HsvColor, transitionMs: number) => Promise<void>>>;
  };

  /**
   * Create a device with a recording Matter access.
   *
   * @param {Partial<LedDeviceSettings>} settings Settings overrides.
   * @returns {RgbwwLedDevice} The device.
   */
  function createDevice(settings: Partial<LedDeviceSettings> = {}): RgbwwLedDevice {
    return new RgbwwLedDevice({ transitionMs: 200, pollIntervalMs: 60_000, useEventServer: true, eventPort: port, ...settings }, client as unknown as LedControllerClient, matter);
  }

  /**
   * Count how often a remote color was applied to the attributes.
   *
   * @returns {number} Number of applies.
   */
  function countApplies(): number {
    return attributeSpy.mock.calls.filter(([, attribute]) => attribute === 'colorMode').length;
  }

  /**
   * Execute a command handler on the device.
   *
   * @param {string} command Handler name.
   * @param {object} request Command request.
   * @param {string} cluster Cluster name.
   */
  async function executeCommand(command: string, request: object, cluster: string): Promise<void> {
    if (!device) throw new Error('Device not created');
    await (device.handlers as any)[cluster][command](request, { uuid: 'test' });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    client = { host: '127.0.0.1', getColor: vi.fn(async () => RED), setColor: vi.fn(async () => {}) };
    sockets = [];
    server = createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    device?.stop();
    device = undefined;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('should update the attributes when the controller pushes a color', async () => {
    device = createDevice();
    device.start();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].write(colorEvent({ h: 161.58, s: 62.37, v: 100, ct: 2746 }));
    await vi.waitFor(() => expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'currentHue', 114));
    expect(attributeSpy).toHaveBeenCalledWith('onOff', 'onOff', true);
    expect(attributeSpy).toHaveBeenCalledWith('levelControl', 'currentLevel', 254);
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'currentSaturation', 158);
    // In hue/saturation mode the color temperature of the firmware says nothing about the shown color.
    expect(attributeSpy).not.toHaveBeenCalledWith('colorControl', 'colorTemperatureMireds', expect.anything());
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'colorMode', COLOR_MODE_HUE_SATURATION);
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'enhancedColorMode', COLOR_MODE_HUE_SATURATION);
    expect(logSpy).toHaveBeenCalledWith('info', 'Connected to event server, using push updates');
    expect(device.currentColor).toEqual({ h: 161.58, s: 62.37, v: 100, ct: 2746 });
  });

  test('should use color temperature mode and keep the level when a white color is reported before any command', async () => {
    client.getColor.mockResolvedValue({ h: 0, s: 0, v: 0, ct: 6135 });
    const created = createDevice();
    device = created;
    device.start();
    await vi.waitFor(() => expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'colorMode', COLOR_MODE_COLOR_TEMPERATURE));
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'colorTemperatureMireds', 163);
    expect(attributeSpy).toHaveBeenCalledWith('onOff', 'onOff', false);
    expect(attributeSpy).not.toHaveBeenCalledWith('levelControl', 'currentLevel', expect.anything());
  });

  test('should keep hue and saturation mode when a command drags the saturation to zero', async () => {
    const created = createDevice();
    device = created;
    device.start();
    await vi.waitFor(() => expect(countApplies()).toBe(1));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', 'Connected to event server, using push updates'));
    attributeSpy.mockClear();

    // The white center of the color wheel is still a hue/saturation selection, not a color temperature one.
    client.getColor.mockResolvedValue({ h: 92.14, s: 0, v: 100, ct: 2700 });
    await executeCommand('moveToHueAndSaturationLogic', { hue: 65, saturation: 0, transitionTime: 0 }, 'colorControl');
    await vi.waitFor(() => expect(countApplies()).toBe(1), { timeout: 5000 });
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'colorMode', COLOR_MODE_HUE_SATURATION);
    expect(attributeSpy).not.toHaveBeenCalledWith('colorControl', 'colorMode', COLOR_MODE_COLOR_TEMPERATURE);

    // A color temperature command switches the mode, and a later white color keeps it.
    await executeCommand('moveToColorTemperatureLogic', { colorTemperatureMireds: 370, transitionTime: 0 }, 'colorControl');
    await vi.waitFor(() => expect(countApplies()).toBe(2), { timeout: 5000 });
    expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'colorMode', COLOR_MODE_COLOR_TEMPERATURE);
  });

  test('should drop pushed colors while an own fade is running and poll the settled color afterwards', async () => {
    const created = createDevice();
    device = created;
    device.start();
    await vi.waitFor(() => expect(countApplies()).toBe(1));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', 'Connected to event server, using push updates'));

    client.getColor.mockResolvedValue({ h: 0, s: 100, v: 0, ct: 2700 });
    await executeCommand('off', {}, 'onOff');
    await vi.waitFor(() => expect(client.setColor).toHaveBeenCalledWith({ h: 0, s: 100, v: 0, ct: 2700 }, 200));
    // The firmware reports intermediate fade values, they must never reach the attributes.
    sockets[0].write(colorEvent({ h: 0, s: 100, v: 40, ct: 2700 }));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('debug', 'Ignoring color during fade h:0 s:100 v:40 ct:2700'));

    await vi.waitFor(() => expect(countApplies()).toBe(2), { timeout: 5000 });
    expect(created.currentColor.v).toBe(0);
    expect(attributeSpy).not.toHaveBeenCalledWith('levelControl', 'currentLevel', 102);
    expect(client.getColor).toHaveBeenCalledTimes(2);
  });

  test('should keep the full saturation of a command when the fade reports a less saturated color last', async () => {
    const created = createDevice();
    device = created;
    device.start();
    await vi.waitFor(() => expect(countApplies()).toBe(1));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', 'Connected to event server, using push updates'));
    attributeSpy.mockClear();

    // A slow settling poll leaves the intermediate fade value enough time to be applied first.
    client.getColor.mockImplementation(async () => {
      await sleep(400);
      return { h: 0, s: 100, v: 100, ct: 2700 };
    });
    await executeCommand('moveToHueAndSaturationLogic', { hue: 0, saturation: 254, transitionTime: 0 }, 'colorControl');
    await vi.waitFor(() => expect(client.setColor).toHaveBeenCalledWith({ h: 0, s: 100, v: 100, ct: 2700 }, 200));
    // Last event of the fade, still on the way to full saturation.
    sockets[0].write(colorEvent({ h: 0, s: 71.5, v: 100, ct: 2700 }));

    await vi.waitFor(() => expect(attributeSpy).toHaveBeenCalledWith('colorControl', 'currentSaturation', 254), { timeout: 5000 });
    expect(attributeSpy).not.toHaveBeenCalledWith('colorControl', 'currentSaturation', 182);
    expect(created.currentColor.s).toBe(100);
  });

  test('should discard a pushed color when a command is sent before the debounce elapsed', async () => {
    const created = createDevice();
    device = created;
    device.start();
    await vi.waitFor(() => expect(countApplies()).toBe(1));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', 'Connected to event server, using push updates'));
    attributeSpy.mockClear();

    sockets[0].write(colorEvent({ h: 120, s: 50, v: 80, ct: 2700 }));
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('debug', 'Push update h:120 s:50 v:80 ct:2700'));
    await executeCommand('off', {}, 'onOff');
    await sleep(500);
    expect(attributeSpy).not.toHaveBeenCalledWith('colorControl', 'currentHue', 85);
    expect(created.currentColor.h).toBe(0);
  });

  test('should send one request at a time and coalesce commands to the latest color', async () => {
    let active = 0;
    let maxActive = 0;
    client.setColor.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(500);
      active--;
    });
    device = createDevice({ useEventServer: false });
    await executeCommand('moveToHueAndSaturationLogic', { hue: 0, saturation: 254, transitionTime: 0 }, 'colorControl');
    await sleep(150);
    await executeCommand('moveToHueAndSaturationLogic', { hue: 127, saturation: 254, transitionTime: 0 }, 'colorControl');
    await sleep(150);
    await executeCommand('moveToHueAndSaturationLogic', { hue: 254, saturation: 254, transitionTime: 0 }, 'colorControl');
    await vi.waitFor(() => expect(client.setColor).toHaveBeenCalledTimes(2), { timeout: 2000 });
    await sleep(600);
    expect(client.setColor).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
    expect(client.setColor).toHaveBeenLastCalledWith({ h: 360, s: 100, v: 0, ct: 2700 }, 200);
  });

  test('should retry a failed send and stay reachable when a retry succeeds', async () => {
    client.setColor.mockRejectedValueOnce(new Error('socket hang up'));
    device = createDevice({ useEventServer: false, sendRetryMs: 50 });
    await executeCommand('on', {}, 'onOff');
    await vi.waitFor(() => expect(client.setColor).toHaveBeenCalledTimes(2));
    expect(logSpy).toHaveBeenCalledWith('warn', 'Set color failed, retrying: socket hang up');
    expect(logSpy).toHaveBeenCalledWith('info', 'Setting color h:0 s:0 v:100 ct:2700 t:200 (attempt 2/3)');
    expect(attributeSpy).not.toHaveBeenCalledWith('bridgedDeviceBasicInformation', 'reachable', false);
  });

  test('should report unreachable after repeated failures and recover by polling', async () => {
    client.setColor.mockRejectedValue(new Error('ECONNREFUSED'));
    client.getColor.mockRejectedValue(new Error('offline'));
    const created = createDevice({ useEventServer: false, transitionMs: 0, sendRetryMs: 50, recoveryPollMs: 100 });
    device = created;
    await executeCommand('on', {}, 'onOff');
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('error', 'Set color failed after 3 attempts: ECONNREFUSED'));
    expect(attributeSpy).toHaveBeenCalledWith('bridgedDeviceBasicInformation', 'reachable', false);
    expect(logSpy).toHaveBeenCalledWith('warn', 'Controller not reachable, retrying every 0 s');

    client.getColor.mockResolvedValue(RED);
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', 'Controller reachable again'));
    expect(attributeSpy).toHaveBeenCalledWith('bridgedDeviceBasicInformation', 'reachable', true);
    const pollsAfterRecovery = client.getColor.mock.calls.length;
    await sleep(300);
    expect(client.getColor).toHaveBeenCalledTimes(pollsAfterRecovery);
  });

  test('should log a failed poll only once while failing', async () => {
    client.getColor.mockRejectedValue(new Error('offline'));
    device = createDevice({ useEventServer: false, recoveryPollMs: 50 });
    device.start();
    await vi.waitFor(() => expect(client.getColor.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(logSpy.mock.calls.filter(([level, message]) => level === 'warn' && message.startsWith('Status poll failed'))).toHaveLength(1);
  });

  test.each([
    { title: 'the level of the last run', initialLevel: 127, brightness: 50 },
    { title: 'full brightness when the last run left the minimum level', initialLevel: 1, brightness: 100 },
    { title: 'full brightness when no level is known', initialLevel: undefined, brightness: 100 },
  ])('should switch on with $title', async ({ initialLevel, brightness }) => {
    client.getColor.mockResolvedValue({ h: 0, s: 0, v: 0, ct: 2700 });
    device = createDevice({ useEventServer: false, initialLevel });
    device.start();
    await vi.waitFor(() => expect(attributeSpy).toHaveBeenCalledWith('onOff', 'onOff', false));
    await executeCommand('on', {}, 'onOff');
    await vi.waitFor(() => expect(client.setColor).toHaveBeenCalledWith({ h: 0, s: 0, v: brightness, ct: 2700 }, 200));
  });

  test('should debounce commands sent in quick succession', async () => {
    device = createDevice({ useEventServer: false });
    await executeCommand('on', {}, 'onOff');
    await executeCommand('moveToLevelWithOnOff', { level: 127 }, 'levelControl');
    await executeCommand('moveToHueLogic', { targetHue: 254 }, 'colorControl');
    await executeCommand('moveToSaturationLogic', { targetSaturation: 127 }, 'colorControl');
    await sleep(300);
    expect(client.setColor.mock.calls).toEqual([[{ h: 360, s: 50, v: 50, ct: 2700 }, 200]]);
  });

  test('should restore the brightness after switching off by command or minimum level', async () => {
    device = createDevice({ useEventServer: false });
    await executeCommand('moveToLevelWithOnOff', { level: 200 }, 'levelControl');
    expect(device.currentColor.v).toBe(78.74);
    await executeCommand('off', {}, 'onOff');
    expect(device.currentColor.v).toBe(0);
    await executeCommand('on', {}, 'onOff');
    expect(device.currentColor.v).toBe(78.74);
    await executeCommand('moveToLevelWithOnOff', { level: 1 }, 'levelControl');
    expect(device.currentColor.v).toBe(0);
    await executeCommand('moveToLevel', { level: 254 }, 'levelControl');
    expect(device.currentColor.v).toBe(0);
    await executeCommand('on', {}, 'onOff');
    expect(device.currentColor.v).toBe(100);
  });

  test('should use the white channels for a color temperature and log identify', async () => {
    device = createDevice({ useEventServer: false });
    await executeCommand('moveToColorTemperatureLogic', { colorTemperatureMireds: 370 }, 'colorControl');
    expect(device.currentColor).toMatchObject({ s: 0, ct: 2703 });
    await executeCommand('identify', { identifyTime: 5 }, 'identify');
    expect(logSpy).toHaveBeenCalledWith('info', 'Identify called with identifyTime 5');
  });

  test('should not offer handlers that change the feature set', () => {
    device = createDevice();
    expect(device.handlers.colorControl).not.toHaveProperty('moveToColorLogic');
  });

  test('should log once when the event server is not available', async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    device = createDevice();
    device.start();
    await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('info', expect.stringMatching(/^Event server not available \(.*ECONNREFUSED.*\), using polling every 60 s$/)));
    expect(logSpy.mock.calls.filter(([, message]) => message.startsWith('Event server not available'))).toHaveLength(1);
    device.stop();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  });
});
