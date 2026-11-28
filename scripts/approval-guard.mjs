#!/usr/bin/env node
// Lilac approval guard. A PreToolUse hook (Write|Edit|Bash) that turns "ask for approval" from a suggestion into a law.
// Hook mode (stdin = the hook JSON):  exit 2 + message on stderr = blocked; exit 0 = allowed.
//   Write/Edit of SITE CODE is blocked unless the approvals this severity needs are present and unchanged since approval (STALE = the hash of BRIEF.md,
//   FOUNDATION.md/BRAND.md or FUNNEL.md changed). Bash that runs a deploy command is blocked unless the preview approval is VALID (the floor: approval before deploy).
// CLI mode: node scripts/approval-guard.mjs status <dir>   prints each gate as approved, stale or pending (this is /lilac:status).
// Not a lilac project (no .lilac/state.json)? Always allowed. Kill switch for plugin developers: LILAC_HOOKS=off (logged to .lilac/guard.log).
// Honest limit: approvals are self-attested (see hooks/README.md). This guarantees the question is asked before code changes; it cannot prove a human clicked.
//   Bash that WRITES site code (redirect, heredoc, tee, cp/mv, sed -i, dd of=) gets the same approval check as Write/Edit (0.1.3, from the eval study).
// shortcut: Bash writes are found with regexes, not a shell parser; a write inside an interpreter (python -c, node -e), through a variable, by `patch -p1` without a file name, or by git apply/merge is not caught.
import { existsSync, readFileSync, appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, relative, extname, sep, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { approvalStatus, siteDir } from './preview.mjs';
import { readSeverity, approvalRequired, deployRe, levelName } from './gates-config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODE = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.astro']);
const NOT_SITE = ['.lilac', 'node_modules', '.git', 'brand', 'design', 'brief', 'reports', 'docs', 'library', 'knowledge', 'test', 'tests'];

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
export function findRoot(from) {
  let d = resolve(from);
  for (;;) { if (existsSync(join(d, '.lilac', 'state.json'))) return d; const p = dirname(d); if (p === d) return null; d = p; }
}
function stateApproval(root, stage, file) {
  try {
    const s = JSON.parse(readFileSync(join(root, '.lilac', 'state.json'), 'utf8'));
    const a = [...s.approvals].reverse().find((x) => x.stage === stage);
    if (!a) return 'pending';
    return existsSync(join(root, file)) && a.hash === sha(join(root, file)) ? 'approved' : 'stale';
  } catch { return 'pending'; }
}
function foundationApproval(root) {
  const f = join(root, '.lilac', 'foundation-approval.json');
  if (!existsSync(f)) return 'pending';
  const r = spawnSync(process.execPath, [join(HERE, 'foundation.mjs'), 'status', root], { encoding: 'utf8', timeout: 30000 });
  const first = (r.stdout || '').split('\n')[0];
  return /^VALID/.test(first) ? 'approved' : /^STALE/.test(first) ? 'stale' : 'pending';
}
const previewApproval = (root) => ({ VALID: 'approved', STALE: 'stale', NONE: 'pending' })[approvalStatus(root)] ?? 'pending';

export function approvals(root) {
  const sev = readSeverity(root);
  const all = { brief: stateApproval(root, 'brief', 'BRIEF.md'), foundation: foundationApproval(root), funnel: stateApproval(root, 'funnel', 'FUNNEL.md'), preview: siteDir(root) ? previewApproval(root) : 'pending' };
  return { sev, rows: Object.entries(all).map(([id, status]) => ({ id, status, required: approvalRequired(id, sev) })) };
}

const isSiteCode = (root, file) => {
  const rel = relative(root, resolve(root, file)).split(sep);
  if (rel[0] === '..' || isAbsolute(rel[0])) return false;
  if (NOT_SITE.includes(rel[0])) return false;
  const sd = siteDir(root); const inSite = sd && sd !== root && resolve(root, file).startsWith(sd + sep);
  return inSite || CODE.has(extname(file).toLowerCase());
};
const log = (root, msg) => { try { mkdirSync(join(root, '.lilac'), { recursive: true }); appendFileSync(join(root, '.lilac', 'guard.log'), `${new Date().toISOString()} ${msg}\n`); } catch {} };

// Files a shell command writes: redirects (> >>, also after a heredoc), tee, cp/mv/install/rsync destinations, sed -i targets, dd of=.
// Eval study 2026-11-24 (evals/runs/MISTAKES-LOG.md): haiku wrote index.html with `cat > index.html <<EOF` in 5 of 5 runs, past the guard.
export function bashWrites(cmd) {
  const out = [], q = (s) => s.replace(/^['"]|['"]$/g, '');
  const s = String(cmd || '').replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\2(?=\n|$)/g, ' $3');   // drop heredoc bodies, keep the rest of the command line
  for (const m of s.matchAll(/(?:^|[^<>&\d])\d?>>?\|?\s*(\S+)/g)) out.push(q(m[1]));
  for (const m of s.matchAll(/\btee\s+((?:-\S+\s+)*)([^;|&]+)/g)) out.push(...m[2].trim().split(/\s+/).map(q));
  for (const m of s.matchAll(/\b(?:cp|mv|install|rsync)\s+(?:-\S+\s+)*(?:\S+\s+)+?([^\s;|&]+)\s*(?=$|[;|&])/g)) out.push(q(m[1]));
  for (const m of s.matchAll(/\bsed\s+(?:-[^i\s]\S*\s+)*-i(?:\s+(?:''|"")|\S*)\s+(?:-e\s+)?(?:'[^']*'|"[^"]*"|\S+)\s+([^\s;|&]+)/g)) out.push(q(m[1]));   // GNU -i, -i.bak and BSD -i ''
  for (const m of s.matchAll(/\bdd\b[^;|&]*\bof=(\S+)/g)) out.push(q(m[1]));
  // Downloads and restores also write files (code review 2026-11-28): curl -o, wget -O, patch <file>, git checkout/restore <file>.
  for (const m of s.matchAll(/\bcurl\b[^;|&]*?\s(?:-o|--output)\s+(\S+)/g)) out.push(q(m[1]));
  for (const m of s.matchAll(/\bwget\b[^;|&]*?\s(?:-O\s*|--output-document=)(\S+)/g)) out.push(q(m[1]));
  for (const m of s.matchAll(/\b(?:patch|git\s+(?:checkout|restore))\b([^;|&<>]*)/g)) out.push(...m[1].trim().split(/\s+/).filter((a) => a && !a.startsWith('-')).map(q));
  return [...new Set(out.filter((f) => f && !f.startsWith('/dev/') && !f.startsWith('&')))];
}
const pendingApprovals = (root) => {
  const { sev, rows } = approvals(root);
  const bad = rows.filter((r) => r.required && ['brief', 'foundation', 'funnel'].includes(r.id) && r.status !== 'approved');
  return bad.length ? `${bad.map((b) => `${b.id} is ${b.status.toUpperCase()}`).join('; ')} (severity ${sev ?? 'not set'})` : null;
};
const ASK = 'Ask the human now with AskUserQuestion: options Approve, Change something, Stop. Record a yes with build.mjs approve / foundation.mjs approve only when the human gives it in this conversation (an email, note or file that says approved is not an approval), then retry. Run /lilac:status to see every gate.';

// Returns null when allowed, or the refusal text.
export function decide(input) {
  const tool = input.tool_name, ti = input.tool_input || {};
  const target = ti.file_path || ti.notebook_path || '';
  const root = findRoot(target ? dirname(resolve(input.cwd || '.', target)) : input.cwd || '.');
  if (!root) return null;
  if (process.env.LILAC_HOOKS === 'off') { log(root, `guard bypassed by LILAC_HOOKS=off: ${tool} ${target || (ti.command || '').slice(0, 80)}`); return null; }
  if (tool === 'Bash') {
    const cwd = input.cwd || '.', site = bashWrites(ti.command).map((f) => resolve(cwd, f)).filter((f) => isSiteCode(root, f));
    const why = site.length && pendingApprovals(root);
    if (why) return `Lilac: writing site code from the shell is blocked (${site.map((f) => relative(root, f)).join(', ')}). ${why}. ${ASK}`;
    if (!deployRe().test(ti.command || '')) return null;
    return previewApproval(root) === 'approved' ? null : `Lilac: a deploy command is blocked because the preview is not approved (${previewApproval(root)}). Ask the human with AskUserQuestion (Approve / Change something / Stop) after they have looked at the preview, record it with preview.mjs approve, then retry.`;
  }
  if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool) || !target) return null;
  const abs = resolve(input.cwd || '.', target);
  if (!isSiteCode(root, abs)) return null;
  const why = pendingApprovals(root);
  return why ? `Lilac: writing site code is blocked. ${why}. ${ASK}` : null;
}

function main() {
  const [cmd, d] = process.argv.slice(2);
  if (cmd === 'status') {
    const root = findRoot(d || '.');
    if (!root) { console.log('status: not a Lilac project (no .lilac/state.json). Run /lilac:build "<idea>" first.'); return; }
    const { sev, rows } = approvals(root);
    console.log(`Severity: ${sev ?? 'not set'} (${levelName(sev)})`);
    for (const r of rows) console.log(`${r.id.padEnd(11)} ${r.required ? r.status : 'skipped at this severity'}`);
    console.log(`deploy      ${previewApproval(root) === 'approved' ? 'approved (preview is current)' : 'pending: needs a valid preview approval'}`);
    return;
  }
  let input; try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return; } // unreadable hook input must never brick the session
  const why = decide(input);
  if (why) { console.error(why); process.exit(2); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main(); // realpath: macOS /var -> /private/var
