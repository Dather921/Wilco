const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {promisify} = require('node:util');
const run = promisify(execFile);

// WindowsApps may be unreadable and can contain staged versions. Ask Windows
// which package belongs to this user, then open only the requested file.
async function registeredCodexDirectory() {
  if (process.platform !== 'win32') return null;
  const powershell = path.join(process.env.WINDIR || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const query = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
    '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation';
  try {
    const {stdout} = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', query],
      {windowsHide: true, timeout: 4000, encoding: 'utf8'});
    const directory = stdout.trim();
    if (path.isAbsolute(directory) && /^OpenAI\.Codex_\d/iu.test(path.basename(directory))) return directory;
  } catch {}
  return null;
}

async function windowsCodexCli(findPackage = registeredCodexDirectory) {
  // Read PATH as Unicode. where.exe can corrupt non-ASCII install paths.
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const folder = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(folder)) continue;
    const file = path.join(folder, 'codex.exe');
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return file;
  }
  const directory = await findPackage();
  if (directory) {
    // The manifest starts the GUI. Only the bundled CLI speaks app-server.
    const file = path.join(directory, 'app', 'resources', 'codex.exe');
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return file;
  }
  throw Error('找不到 Codex 命令行程序。请安装或更新 Codex 桌面版，或在设置的“模型与连接”中指定 Codex 程序路径。');
}

module.exports = {registeredCodexDirectory, windowsCodexCli};
