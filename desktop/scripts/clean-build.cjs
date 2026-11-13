const fs = require('node:fs');
const path = require('node:path');
// Only generated output. Prevent retired modules/tests from surviving a rebuild.
for (const name of ['dist-renderer', 'dist-electron']) {
  fs.rmSync(path.resolve(__dirname, '..', name), { recursive: true, force: true });
}
