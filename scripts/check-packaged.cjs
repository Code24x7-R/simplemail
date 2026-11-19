/**
 * Packaging guard:
 *  - every runtime dependency in package.json must be inside the built asar;
 *  - the shipped executable must have the expected Electron fuses (UPD-09).
 *
 * The dependency check catches electron-builder pruning a module (for example a
 * package accidentally listed in both dependencies and devDependencies), which
 * otherwise only shows up as ERR_MODULE_NOT_FOUND on a user's first launch.
 *
 * Usage: node scripts/check-packaged.cjs [path-to-app.asar] [path-to-exe]
 */
const asar = require('@electron/asar')
const path = require('node:path')
const pkg = require('../package.json')
const { FuseV1Options, getCurrentFuseWire } = require('@electron/fuses')

const BACKSLASH = String.fromCharCode(92)
const FUSE_DISABLED = 48
const FUSE_ENABLED = 49

const asarPath =
  process.argv[2] ?? path.join(__dirname, '..', 'release', 'win-unpacked', 'resources', 'app.asar')
const exePath =
  process.argv[3] ?? path.join(__dirname, '..', 'release', 'win-unpacked', 'SimpleMail.exe')

async function main() {
  const overlap = Object.keys(pkg.dependencies).filter((dep) => dep in pkg.devDependencies)
  if (overlap.length) {
    throw new Error(`Dependencies listed in both dependencies and devDependencies: ${overlap.join(', ')}`)
  }

  const files = asar.listPackage(asarPath)
  const entries = new Set(files.map((file) => file.split(BACKSLASH).join('/').replace(/^\/+/, '')))
  const missing = Object.keys(pkg.dependencies).filter(
    (dep) => !entries.has(`node_modules/${dep}/package.json`)
  )
  if (missing.length) {
    throw new Error(`Runtime dependencies missing from ${asarPath}: ${missing.join(', ')}`)
  }

  const requiredAssets = ['manual.md', 'out/help/index.html']
  const missingAssets = requiredAssets.filter((asset) => !entries.has(asset))
  if (missingAssets.length) {
    throw new Error(`Bundled documentation missing from ${asarPath}: ${missingAssets.join(', ')}`)
  }

  const wire = await getCurrentFuseWire(exePath)
  const expected = new Map([
    ['RunAsNode', [FuseV1Options.RunAsNode, FUSE_DISABLED]],
    ['EnableCookieEncryption', [FuseV1Options.EnableCookieEncryption, FUSE_ENABLED]],
    ['EnableNodeOptionsEnvironmentVariable', [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FUSE_DISABLED]],
    ['EnableNodeCliInspectArguments', [FuseV1Options.EnableNodeCliInspectArguments, FUSE_DISABLED]],
    ['EnableEmbeddedAsarIntegrityValidation', [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FUSE_ENABLED]],
    ['OnlyLoadAppFromAsar', [FuseV1Options.OnlyLoadAppFromAsar, FUSE_ENABLED]]
  ])
  const wrong = []
  for (const [name, [option, wanted]] of expected) {
    if (wire[option] !== wanted) {
      wrong.push(`${name}=${wire[option]} (expected ${wanted})`)
    }
  }
  if (wrong.length) {
    throw new Error(`Electron fuses are not hardened in ${exePath}: ${wrong.join(', ')}`)
  }

  console.log(
    `Packaging check passed: ${Object.keys(pkg.dependencies).length} runtime dependencies present; Electron fuses hardened`
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
