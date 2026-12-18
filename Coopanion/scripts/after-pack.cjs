/**
 * Offline build hardening: electron-builder's default macOS Info.plist adds usage descriptions for
 * permissions this build never requests (microphone, camera, screen/audio capture, Apple Events,
 * Bluetooth). Remove them after packing, before the ad-hoc signature is applied.
 */
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const KEYS = [
  'NSMicrophoneUsageDescription',
  'NSAudioCaptureUsageDescription',
  'NSCameraUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
  'NSAppleEventsUsageDescription',
  'NSScreenCaptureUsageDescription',
  'NSAccessibilityUsageDescription',
  'NSInputMonitoringUsageDescription',
  'NSLocalNetworkUsageDescription',
];

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = context.packager.appInfo.productFilename;
  const plist = join(context.appOutDir, `${appName}.app`, 'Contents', 'Info.plist');
  if (!existsSync(plist)) return;
  for (const key of KEYS) {
    try {
      execFileSync('/usr/bin/plutil', ['-remove', key, plist], { stdio: 'ignore' });
    } catch {
      // key absent
    }
  }
};
