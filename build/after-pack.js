'use strict';
// electron-builder, before signing: node-pty's published macOS helper has lost its permission to run, and an installed,
// signed app can't put that right later (main/terminal.js does it when run from source).
const fs = require('fs');
const path = require('path');

exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  const prebuilds = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds');
  for (const dir of fs.readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
};
