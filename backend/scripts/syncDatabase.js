'use strict';

/**
 * Syncs Member 4's database/src module into backend/src/db/member4 so
 * `sam build` (whose CodeUri is `backend/`) includes it in every Lambda
 * deployment package without duplicating source logic manually.
 */

const fs = require('fs');
const path = require('path');

const sourceDir = path.resolve(__dirname, '../../database/src');
const targetDir = path.resolve(__dirname, '../src/db/member4');

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

if (fs.existsSync(sourceDir)) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  copyDirRecursive(sourceDir, targetDir);
  console.log(`Synced database/src -> ${path.relative(process.cwd(), targetDir)}`);
} else if (!fs.existsSync(targetDir)) {
  throw new Error('Could not find database/src or backend/src/db/member4.');
}
