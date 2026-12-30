/**
 * @file src/index.ts
 * @description Entry point of the Homebridge plugin for ESP RGBWW LED controllers.
 * @author Roman Schlich
 */

import type { API } from 'homebridge';

import { RgbwwPlatform } from './platform.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

/**
 * Register the platform with Homebridge.
 *
 * @param {API} api Homebridge API.
 */
export default function registerPlugin(api: API): void {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, RgbwwPlatform);
}
