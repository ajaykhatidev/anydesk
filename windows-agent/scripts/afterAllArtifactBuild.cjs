const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterAllArtifactBuild(buildResult) {
  const outDir = buildResult && buildResult.outDir;
  if (outDir && fs.existsSync(outDir)) {
    // Remove unpacked mac/mac-arm64 .app bundles so macOS Spotlight/Launchpad only lists /Applications
    for (const dirName of ['mac', 'mac-arm64', 'win-unpacked']) {
      const target = path.join(outDir, dirName);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
  }
  return [];
};
