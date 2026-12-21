#!/usr/bin/env node
// placeholder
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const helper = path.join(here, 'awaifs-cljc-helper.cljs');
const cmd = process.argv[2];
const rest = process.argv.slice(3);
if (!cmd) { console.error('usage: awaifs-cljc save|save-dir|list|cat|verify|serve|ask ...'); process.exit(2); }
function fail(m) { console.error('awaifs-cljc: ' + m); process.exit(1); }
function runHelper(op, args) {
  return new Promise((resolve) => {
    const nbb = process.env.NBB || '/opt/itonami-node-v22.23.3/bin/node --no-warnings /usr/local/lib/node_modules/nbb/lib/nbb_main.js';
    const parts = nbb.split(/\s+/); const p = spawn(parts[0], [...parts.slice(1), '-cp', path.join(repoRoot, 'src'), '-cp', path.join(repoRoot, 'native'), helper, op, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', (e) => resolve({ status: 1, stdout: Buffer.alloc(0), stderr: e.message }));
    p.on('close', (code) => resolve({ status: code ?? 1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }));
  });
}
function askOnce(sock, words) {
  return new Promise((resolve) => {
    const c = net.createConnection(sock);
    const chunks = [];
    c.on('connect', () => { c.write(Buffer.concat(words.map((w) => Buffer.concat([Buffer.from(w, 'utf8'), Buffer.from([0])])))); c.end(); });
    c.on('data', (d) => chunks.push(d));
    c.on('end', () => resolve(Buffer.concat(chunks)));
    c.on('error', () => resolve(Buffer.alloc(0)));
  });
}
async function askReadSession(sock, words) {
  await new Promise((resolve) => {
    const c = net.createConnection(sock);
    c.on('connect', () => { c.write(Buffer.concat(words.map((w) => Buffer.concat([Buffer.from(w, 'utf8'), Buffer.from([0])])))); });
    c.on('data', (d) => { process.stdout.write(d); });
    process.stdin.on('data', (d) => { c.write(d); });
    process.stdin.on('end', () => { try { c.end(); } catch {} });
    c.on('end', () => resolve());
    c.on('error', () => resolve());
  });
}
async function main() {
  if (cmd === 'save' || cmd === 'save-dir' || cmd === 'list' || cmd === 'cat' || cmd === 'verify') {
    const r = await runHelper(cmd, rest);
    process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    process.exit(r.status === 0 ? 0 : 1);
  }
  if (cmd === 'serve') {
    const drive = rest[0]; const key = rest[1]; const sock = rest[2];
    if (!drive || !key || !sock) fail('serve DRIVE KEY SOCKET');
    const nbb = process.env.NBB || '/opt/itonami-node-v22.23.3/bin/node --no-warnings /usr/local/lib/node_modules/nbb/lib/nbb_main.js';
    const parts = nbb.split(/\s+/); const p = spawn(parts[0], [...parts.slice(1), '-cp', path.join(repoRoot, 'src'), '-cp', path.join(repoRoot, 'native'), helper, 'serve', drive, key, sock], { stdio: 'inherit' });
    const code = await new Promise((resolve) => { p.on('close', (c) => resolve(c ?? 1)); p.on('error', () => resolve(1)); });
    process.exit(code);
  }
  if (cmd === 'ask') {
    const sock = rest[0]; const q = rest.slice(1);
    if (!sock || q.length === 0) fail('ask SOCKET COMMAND ...');
    if (q[0] === 'read-session') { await askReadSession(sock, q); return; }
    const r = await askOnce(sock, q);
    process.stdout.write(r);
    return;
  }
  fail('unknown command: ' + cmd);
}
main().catch((e) => fail(String(e && e.message ? e.message : e)));
