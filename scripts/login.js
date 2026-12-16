const {spawnSync} = require('node:child_process');
const {claudeExecutable} = require('../src/platform');
const result = spawnSync(claudeExecutable(), ['auth', 'login'], {stdio: 'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
