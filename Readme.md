# Homebridge RGBWW LED Controller

[![npm version](https://badgen.net/npm/v/homebridge-rgbww-led-controller)](https://www.npmjs.com/package/homebridge-rgbww-led-controller)

Control [ESP RGBWW LED controllers](https://forum.fhem.de/index.php?topic=70738.0) running the [esp_rgbww_firmware](https://github.com/verybadsoldier/esp_rgbww_firmware) from Apple Home and other Matter apps.
The plugin talks to the controllers directly in your local network and exposes each one via **Matter** as a color light.

> **Version 3 is in beta and only supports Matter.** HomeKit accessories (HAP) are gone. Updating from 2.x needs a new configuration and new pairing, see [Migration](#migration). If you cannot use Matter, stay on 2.0.0.

## Features

- On/off, brightness, color, and color temperature from 2000 to 6500 K using the white channels
- Smooth fades with a configurable duration
- Changes made elsewhere show up immediately, using the event server of the firmware
- Switching on restores the last brightness, also after a restart of Homebridge
- A controller that does not respond is shown as unreachable and recovers on its own

## Requirements

- Homebridge 2.6.0 or newer. Its Matter support is still marked as experimental / beta.
- Node.js 22.20, 24 or 26
- A controller with the HTTP API of the firmware (tested with `vbs35`)
- A Matter controller, e.g. an Apple home hub, that reaches Homebridge via mDNS and IPv6
- A fixed IP address or host name for every LED controller, e.g. a DHCP reservation

## Setup

### 1. Install the plugin

```sh
npm install -g homebridge-rgbww-led-controller@beta
```

In the Homebridge UI, search for `homebridge-rgbww-led-controller` and pick the `beta` version. Without `beta` you get version 2, which does not support the configuration below.

### 2. Add your controllers

**In the Homebridge UI:** open the settings of the plugin, add a name and an IP address for every controller and save. Then enable the child bridge of the plugin and turn on **Enable Matter** in its settings.

**Or in `config.json`:** add this entry to `platforms`:

```json
{
  "platform": "RGBWW-LED-Controller",
  "name": "RGBWW LED Controller",
  "devices": [
    { "name": "LED Kitchen", "hostName": "192.168.1.50" },
    { "name": "LED Living Room", "hostName": "192.168.1.51" }
  ],
  "_bridge": {
    "username": "0E:AA:BB:CC:DD:01",
    "hap": { "enabled": false },
    "matter": { "port": 5541 }
  }
}
```

`_bridge` runs the plugin as a child bridge. Choose a `username` and a Matter `port` that nothing else in your installation uses. `"hap": { "enabled": false }` turns off the HomeKit side of the bridge, which the plugin does not need.

### 3. Pair

Restart Homebridge and add the bridge to your app with its **Matter** code. The code is in the Homebridge log and in the bridge settings of the plugin in the UI. All lights of the bridge are added at once.

This is a separate pairing: the HomeKit code of Homebridge does not work here. More details are in the Homebridge guide [Enabling Matter](https://github.com/homebridge-plugins/homebridge-matter/wiki/Enabling-Matter).

## Options

| Option                | Default | Description                                                                             |
| --------------------- | ------- | --------------------------------------------------------------------------------------- |
| `devices`             | `[]`    | Controllers with `name` and `hostName` (IP address or host name).                       |
| `transitionMs`        | `600`   | Fade duration in milliseconds. The transition time of Matter commands is ignored.       |
| `useEventServer`      | `true`  | Receive state changes from the event server on port 9090. Falls back to polling.        |
| `pollIntervalSeconds` | `300`   | Interval for reading the state (minimum 10). Use a lower value without an event server. |

**Changing `hostName` replaces the light:** the old one disappears together with its room and automations, and a new one is added. Changing `name` is safe.

## Migration

The lights appear as new devices in both cases. Assign rooms, scenes and automations again.

### From version 2.x

Version 2 used one entry in `accessories` per controller:

```json
{ "accessory": "RGBWW-LED-Controller", "name": "LED Kitchen", "hostName": "192.168.1.50" }
```

Remove these entries and use their `name` and `hostName` in the `devices` list of the new platform, see [Setup](#setup).

### From matterbridge-rgbww-led-controller

Copy `devices`, `transitionMs`, `useEventServer` and `pollIntervalSeconds`. `whiteList`, `blackList` and `unregisterOnShutdown` no longer exist. Remove the controllers from Matterbridge before adding them here.

## Troubleshooting

### The log says `Matter is not enabled for this bridge`

Turn on Matter for the bridge the plugin runs on: in `_bridge` of the platform for a child bridge, or in the Matter settings of Homebridge for the main bridge.

### The log says `Controller … not reachable at startup`

Open `http://<hostName>/info` in a browser on the same network. If nothing answers, check the power supply and the IP address of the controller. The plugin keeps trying, a restart is not needed.

### Changes made elsewhere show up late

Check the event server of the controller:

```sh
nc -v 192.168.1.50 9090
```

If the connection is refused, enable `events/server_enabled` in the controller configuration, or lower `pollIntervalSeconds`. The firmware accepts at most 4 event clients.

### Colors or state look wrong

Turn on debug mode in Homebridge and reproduce the problem. The log then shows every command, every state reported by the controller and the resulting Matter state. Please include it when you [open an issue](https://github.com/california444/homebridge-led-controller/issues).

## Development

```sh
npm ci
npm run check    # format, lint, typecheck, tests with coverage
npm run build
```

| File                  | Purpose                                                      |
| --------------------- | ------------------------------------------------------------ |
| `src/platform.ts`     | Platform: device registration and lifecycle.                 |
| `src/settings.ts`     | Plugin identifiers and config parsing.                       |
| `src/ledDevice.ts`    | Command handlers, state sync, debouncing and retries.        |
| `src/matterAccess.ts` | Access to the Homebridge Matter API.                         |
| `src/ledClient.ts`    | HTTP client for `/color` and `/info`.                        |
| `src/eventClient.ts`  | Event server client with stream parser, reconnect, watchdog. |
| `src/mapping.ts`      | Value conversions between Matter and the firmware.           |

## License

[ISC](LICENSE)
