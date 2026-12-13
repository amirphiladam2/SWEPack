const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const backendDir = path.resolve(__dirname, '..');
const repositoryDir = path.resolve(backendDir, '..');
const packageLockPath = path.join(backendDir, 'package-lock.json');

function runGit(args) {
  const result = spawnSync('git', args, {
    cwd: repositoryDir,
    encoding: 'utf8',
    windowsHide: true,
  });

  if (result.status !== 0 || result.error) {
    return null;
  }

  return String(result.stdout ?? '').trim();
}

const commitSha = runGit(['rev-parse', 'HEAD']);
const workingTreeStatus = runGit([
  'status',
  '--porcelain',
  '--untracked-files=all',
]);
const manifest = {
  gitCommitSha: commitSha || 'unknown',
  gitWorkingTreeDirty:
    workingTreeStatus === null ? null : workingTreeStatus.length > 0,
  packageLockSha256: createHash('sha256')
    .update(readFileSync(packageLockPath))
    .digest('hex'),
  nodeVersion: process.version,
  buildTimestamp: new Date().toISOString(),
};

const distDir = path.join(backendDir, 'dist');
mkdirSync(distDir, { recursive: true });
writeFileSync(
  path.join(distDir, 'build-info.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
