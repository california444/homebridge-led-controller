# homebridge-rgbww-led-controller

[![npm version](https://badgen.net/npm/v/homebridge-rgbww-led-controller)](https://www.npmjs.com/package/homebridge-rgbww-led-controller)

Homebridge plugin for the [ESP RGBWW LED controller](https://forum.fhem.de/index.php?topic=70738.0) running the [esp_rgbww_firmware](https://github.com/verybadsoldier/esp_rgbww_firmware).
Each controller is exposed via **Matter** as an Extended Color Light (on/off, brightness, hue/saturation, color temperature).

> **Version 3 only supports Matter.** HomeKit accessories (HAP) are gone. Updating from 2.x needs a new configuration and new pairing, see [Migration](#migration). If you cannot use Matter, stay on 2.0.0: `npm install -g homebridge-rgbww-led-controller@2.0.0`.

## Features

- Any number of LED controllers in one platform.
- Smooth fades for all changes with a configurable duration.
- Immediate state updates via the event server of the firmware (TCP port 9090), with polling as fallback.
- Switching on restores the last brightness, also after a restart of Homebridge.
- Color temperature commands use the white channels.
- The light is reported as unreachable when the controller does not respond.

## Requirements

- Homebridge 2.6.0 or newer with Matter enabled for the bridge of this plugin. Homebridge describes its Matter support as experimental / beta.
- Node.js 22.20, 24 or 26
- ESP RGBWW firmware with HTTP API (tested with `vbs35`)
- Working mDNS and IPv6 between Homebridge and the Matter controller, e.g. the Apple home hub

## Setup

1. Install `homebridge-rgbww-led-controller` in the Homebridge UI, or with `npm install -g homebridge-rgbww-led-controller`.
2. Add the platform to `config.json`. A child bridge is recommended:

   ```json
   {
     "platforms": [
       {
         "platform": "RGBWW-LED-Controller",
         "name": "RGBWW LED Controller",
         "devices": [
           { "name": "LED Kitchen", "hostName": "192.168.1.50" },
           { "name": "LED Living Room", "hostName": "192.168.1.51" }
         ],
         "transitionMs": 600,
         "useEventServer": true,
         "pollIntervalSeconds": 300,
         "_bridge": {
           "username": "0E:AA:BB:CC:DD:01",
           "hap": { "enabled": false },
           "matter": { "port": 5541 }
         }
       }
     ]
   }
   ```

   `username` and `port` are examples and must be unique in your installation. `matter` enables Matter for the child bridge. `hap.enabled: false` switches off its HomeKit side, which this plugin does not use.

3. Restart Homebridge.
4. Pair the bridge with the **Matter** code from the Homebridge log or UI. In Apple Home: _Add Accessory_, then scan the code. All lights of the bridge are added at once.

See [Enabling Matter](https://github.com/homebridge-plugins/homebridge-matter/wiki/Enabling-Matter) in the Homebridge wiki for details.

## Options

| Option                | Default | Description                                                                             |
| --------------------- | ------- | --------------------------------------------------------------------------------------- |
| `devices`             | `[]`    | Controllers with `name` and `hostName` (IP address or host name).                       |
| `transitionMs`        | `600`   | Fade duration in milliseconds. The transition time of Matter commands is ignored.       |
| `useEventServer`      | `true`  | Receive state changes from the event server on port 9090. Falls back to polling.        |
| `pollIntervalSeconds` | `300`   | Interval for reading the state (minimum 10). Use a lower value without an event server. |

`hostName` identifies the light. Changing it creates a new light and removes the old one, including its room and automations. Use a DHCP reservation or a fixed host name.

## Migration

The lights appear as new devices in both cases. Assign rooms, scenes and automations again.

### From version 2.x

Version 2 used one entry in `accessories` per controller:

```json
{ "accessory": "RGBWW-LED-Controller", "name": "LED Kitchen", "hostName": "192.168.1.50" }
```

Remove these entries, add each one to `devices` of the platform with the same `name` and `hostName`, then follow [Setup](#setup).

### From matterbridge-rgbww-led-controller

Copy `devices`, `transitionMs`, `useEventServer` and `pollIntervalSeconds`. `whiteList`, `blackList` and `unregisterOnShutdown` no longer exist. Remove the controllers from Matterbridge before adding them here.

## Troubleshooting

**`Matter is not enabled for this bridge`**: add `matter` to `_bridge` of the platform, or to `bridge` when the plugin runs on the main bridge.

**Changes made outside of Homebridge show up late**: check the event server with `nc -v 192.168.1.50 9090`. If the connection is refused, enable `events/server_enabled` in the controller configuration or lower `pollIntervalSeconds`. The firmware accepts at most 4 event clients.

**Colors or state look wrong**: run Homebridge in debug mode. The plugin logs every push update, status poll and the resulting Matter state.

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

### Releases

The `Release` workflow runs on every push to `master`. If the version in `package.json` has no tag yet, it creates the tag with a GitHub release and publishes to npm. Versions with a `-` (e.g. `3.0.0-beta.0`) go to the npm tag `beta`, all others to `latest`.

Every npm publish waits for approval in the GitHub environment `npm`. An existing tag can be published again with _Run workflow_ on the `Release` workflow.

One-time setup: configure trusted publishing on npmjs.com for `california444/homebridge-led-controller` with the workflow `release.yml` and the environment `npm`.
