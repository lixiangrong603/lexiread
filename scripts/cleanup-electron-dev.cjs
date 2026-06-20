const { execFileSync, spawnSync } = require('child_process');

const workspacePath = process.cwd();
const selfPid = process.pid;

function parseJsonArray(raw) {
  if (!raw.trim()) {
    return [];
  }

  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function getWindowsProcesses() {
  const escapedWorkspacePath = workspacePath.replace(/'/g, "''");
  const script = [
    `$workspace = '${escapedWorkspacePath}'`,
    `$selfPid = ${selfPid}`,
    "$processes = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $selfPid -and ($_.Name -eq 'node.exe' -or $_.Name -eq 'electron.exe') -and $_.CommandLine -and $_.CommandLine.Contains($workspace) } | Select-Object ProcessId, Name, CommandLine",
    "$processes | ConvertTo-Json -Compress",
  ].join('; ');

  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });

  return parseJsonArray(output);
}

function getPosixProcesses() {
  const output = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });

  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const firstSpace = line.indexOf(' ');
      if (firstSpace === -1) {
        return null;
      }

      const processId = Number.parseInt(line.slice(0, firstSpace), 10);
      const commandLine = line.slice(firstSpace + 1);

      if (!Number.isFinite(processId)) {
        return null;
      }

      return {
        ProcessId: processId,
        Name: commandLine.includes('electron') ? 'electron' : 'node',
        CommandLine: commandLine,
      };
    })
    .filter(Boolean);
}

function isElectronDevProcess(processInfo) {
  const commandLine = processInfo.CommandLine || '';

  if (!commandLine.includes(workspacePath)) {
    return false;
  }

  if (processInfo.Name === 'electron.exe' || processInfo.Name === 'electron') {
    return commandLine.includes('node_modules') && commandLine.includes('electron');
  }

  return commandLine.includes('vite/bin/vite.js')
    || commandLine.includes('vite\\bin\\vite.js')
    || commandLine.includes('scripts/electron-dev.cjs')
    || commandLine.includes('scripts\\electron-dev.cjs')
    || commandLine.includes('concurrently/dist/bin/index.js')
    || commandLine.includes('concurrently\\dist\\bin\\index.js');
}

function listProcesses() {
  return process.platform === 'win32' ? getWindowsProcesses() : getPosixProcesses();
}

function killProcesses(processIds) {
  if (processIds.length === 0) {
    return;
  }

  if (process.platform === 'win32') {
    const idList = processIds.join(',');
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Stop-Process -Id ${idList} -Force -ErrorAction SilentlyContinue`], {
      stdio: 'ignore',
    });
    return;
  }

  spawnSync('kill', ['-TERM', ...processIds.map(String)], { stdio: 'ignore' });
}

function main() {
  try {
    const staleProcesses = listProcesses()
      .filter(isElectronDevProcess)
      .map((processInfo) => ({
        processId: Number(processInfo.ProcessId),
        name: processInfo.Name,
        commandLine: processInfo.CommandLine,
      }))
      .filter((processInfo) => Number.isFinite(processInfo.processId) && processInfo.processId !== selfPid);

    if (staleProcesses.length === 0) {
      console.log('[electron:dev] No stale dev processes found.');
      return;
    }

    const processIds = staleProcesses.map((processInfo) => processInfo.processId);
    killProcesses(processIds);

    console.log(`[electron:dev] Cleaned stale dev processes: ${processIds.join(', ')}`);
  } catch (error) {
    console.warn('[electron:dev] Failed to clean stale dev processes:', error);
    process.exitCode = 1;
  }
}

main();