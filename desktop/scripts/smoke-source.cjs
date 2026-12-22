'use strict';

const path = require('node:path');
const archive = process.env.IP_TEST_ARCHIVE;
if (archive) {
  // Electron runs the synthetic harness, so point resource lookups at the build under test.
  Object.defineProperty(process, 'resourcesPath', { value: path.dirname(archive) });
}
module.exports = path.join(archive || path.resolve(__dirname, '..'), 'src');
