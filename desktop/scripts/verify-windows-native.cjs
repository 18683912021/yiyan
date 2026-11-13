const fs = require('node:fs');
const path = require('node:path');
// Refuse Windows packages that would fail when the user selects system audio.
module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  const root = context.packager.projectDir;
  const addon = path.join(root, 'dist-electron/audio/native/build/Release/wasapi_loopback.node');
  if (!fs.existsSync(addon)) throw new Error('Windows WASAPI addon is missing. Run ensure-native.cjs on Windows, or build-windows-native.cjs for cross builds.');
  const bytes = fs.readFileSync(addon);
  const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : -1;
  if (pe < 0 || pe + 6 > bytes.length || bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' || bytes.readUInt16LE(pe + 4) !== 0x8664) throw new Error('WASAPI addon must be a Windows x64 PE binary');
  if (fs.statSync(path.join(root, 'electron/audio/native/wasapi_loopback.cc')).mtimeMs > fs.statSync(addon).mtimeMs) throw new Error('WASAPI source changed after compilation; rebuild the addon');
};
