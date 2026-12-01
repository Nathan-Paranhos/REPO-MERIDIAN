import { spawn, spawnSync } from 'node:child_process';

const build = spawnSync('dotnet', ['build', 'server/RepoMeridian.csproj'], { stdio: 'inherit' });
if (build.error) console.error(build.error.message);
if (build.status !== 0) process.exit(build.status ?? 1);

const processes = [
  spawn('dotnet', ['bin/Debug/net10.0/RepoMeridian.dll', '--urls', 'http://127.0.0.1:5098'], { cwd: 'server', stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }),
];

function stop(code) {
  process.exitCode = code;
  for (const child of processes) if (child.exitCode === null) child.kill();
}

for (const child of processes) {
  child.on('error', (error) => { console.error(error.message); stop(1); });
  child.on('exit', (code) => { if (process.exitCode === undefined) stop(code ?? 1); });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
