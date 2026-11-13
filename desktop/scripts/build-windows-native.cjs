/** Cross-build the Windows x64 Node-API addon with MinGW-w64.
 * Usage: node scripts/build-windows-native.cjs <Electron headers/include/node> <node-addon-api directory>
 * Supply headers for the Electron version declared in package.json. The Node-API
 * import list is derived from the object, then delay-loaded from the running EXE.
 * Static C++ linkage avoids shipping compiler DLLs. Native Windows builds can
 * continue using ensure-native.cjs and the official node-gyp delay-load hook.
 */
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const [headers, napi] = process.argv.slice(2);
if (!headers || !napi || !fs.existsSync(path.join(headers, 'node_api.h')) || !fs.existsSync(path.join(napi, 'napi.h'))) throw new Error('Provide Electron Node headers and node-addon-api headers');
const root = path.resolve(__dirname, '..');
const native = path.join(root, 'electron/audio/native');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyan-native-'));
const destination = path.join(root, 'dist-electron/audio/native/build/Release');
function run(tool, args) {
  const result = spawnSync(`x86_64-w64-mingw32-${tool}`, args, {encoding: 'utf8', cwd: temp});
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr);
  return result.stdout;
}
try {
  const object = path.join(temp, 'wasapi.o');
  run('g++', ['-c', '-std=c++17', '-O2', '-DNAPI_VERSION=8', '-DNAPI_DISABLE_CPP_EXCEPTIONS', `-I${path.resolve(headers)}`, `-I${path.resolve(napi)}`, path.join(native, 'wasapi_loopback.cc'), '-o', object]);
  const symbols = run('nm', ['-u', object]).split('\n').map(line => line.trim().split(/\s+/).at(-1)).filter(name => /^(napi_|node_api_)/.test(name));
  if (!symbols.length) throw new Error('Node-API imports missing');
  const def = path.join(temp, 'node.def'), lib = path.join(temp, 'libnode-delay.a');
  fs.writeFileSync(def, 'LIBRARY node.exe\nEXPORTS\n' + symbols.join('\n') + '\n');
  run('dlltool', ['-d', def, '-D', 'node.exe', '-y', lib]);
  fs.mkdirSync(destination, {recursive: true});
  const output = path.join(destination, 'wasapi_loopback.node');
  run('g++', ['-shared', '-O2', '-static', '-static-libgcc', '-static-libstdc++', object, path.join(native, 'win-delay-load-hook.cc'), lib, '-lole32', '-luuid', '-lksuser', '-lwinmm', '-ldelayimp', '-o', output]);
  const pe = run('objdump', ['-p', output]);
  if (!pe.includes('napi_register_module_v1') || /DLL Name: (node|libstdc|libgcc|libwinpthread)/i.test(pe)) throw new Error('Invalid addon exports or dynamic compiler dependency');
  fs.writeFileSync(path.join(destination, '.electron-target'), require('../package.json').devDependencies.electron);
  console.log(`Windows x64 addon built (${symbols.length} delayed Node-API imports): ${output}`);
} finally { fs.rmSync(temp, {recursive: true, force: true}); }
