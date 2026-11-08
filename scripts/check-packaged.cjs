/**
 * Packaging guard: every runtime dependency in package.json must be inside the
 * built asar. This catches electron-builder pruning a module (for example a
 * package accidentally listed in both dependencies and devDependencies), which
 * otherwise only shows up as ERR_MODULE_NOT_FOUND on a user's first launch.
 *
 * Usage: node scripts/check-packaged.cjs [path-to-app.asar]
 */
const asar = require('@electron/asar')
const path = require('node:path')
const pkg = require('../package.json')

const BACKSLASH = String.fromCharCode(92)
const asarPath =
  process.argv[2] ?? path.join(__dirname, '..', 'release', 'win-unpacked', 'resources', 'app.asar')

const overlap = Object.keys(pkg.dependencies).filter((dep) => dep in pkg.devDependencies)
if (overlap.length) {
  console.error(`Dependencies listed in both dependencies and devDependencies: ${overlap.join(', ')}`)
  process.exit(1)
}

const files = asar.listPackage(asarPath)
const entries = new Set(files.map((file) => file.split(BACKSLASH).join('/').replace(/^\/+/, '')))
const missing = Object.keys(pkg.dependencies).filter(
  (dep) => !entries.has(`node_modules/${dep}/package.json`)
)

if (missing.length) {
  console.error(`Runtime dependencies missing from ${asarPath}: ${missing.join(', ')}`)
  process.exit(1)
}

console.log(
  `Packaging check passed: ${Object.keys(pkg.dependencies).length} runtime dependencies present in app.asar`
)
