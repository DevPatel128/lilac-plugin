// Chrome leaves a com.google.Chrome.* folder (its SingletonSocket) in the system temp dir after every run, even a clean exit (L-0033).
// Linux honours TMPDIR, so chromeEnv() puts it inside our own temp dir. macOS ignores TMPDIR, so removeChromeScratch() follows the
// profile's SingletonSocket link and removes exactly that folder. It never touches a folder another Chrome (the user's own) owns.
import { mkdirSync, readlinkSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';

export function chromeEnv(tmp) {
  const ctmp = join(tmp, 'chrome-tmp'); mkdirSync(ctmp, { recursive: true, mode: 0o700 });
  return { ...process.env, TMPDIR: ctmp, TMP: ctmp, TEMP: ctmp };
}

// Call after Chrome has exited and before tmp is deleted. Looks for profiles at tmp/* and tmp/*/*.
export function removeChromeScratch(tmp) {
  const profiles = [];
  try {
    for (const a of readdirSync(tmp, { withFileTypes: true })) if (a.isDirectory()) {
      profiles.push(join(tmp, a.name));
      try { for (const b of readdirSync(join(tmp, a.name), { withFileTypes: true })) if (b.isDirectory()) profiles.push(join(tmp, a.name, b.name)); } catch {}
    }
  } catch { return; }
  for (const p of profiles) {
    let target; try { target = readlinkSync(join(p, 'SingletonSocket')); } catch { continue; }
    const dir = dirname(target);
    if (/^com\.google\.Chrome\.\w+$/.test(basename(dir))) try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// On SIGINT/SIGTERM/SIGHUP: SIGKILL Chrome's process group, wait for it to exit (max 3 s), then exit so the 'exit' cleanup runs.
// Exiting at once let a still-dying Chrome rewrite its profile after rmSync, leaving the temp dir behind.
export function exitOnSignal(getChrome, code = 130) {
  const stop = () => {
    const c = getChrome();
    if (!c?.pid || c.exitCode !== null || c.signalCode !== null) process.exit(code);
    try { process.kill(process.platform === 'win32' ? c.pid : -c.pid, 'SIGKILL'); } catch {}
    c.once('exit', () => process.exit(code)); setTimeout(() => process.exit(code), 3000).unref();
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
}
