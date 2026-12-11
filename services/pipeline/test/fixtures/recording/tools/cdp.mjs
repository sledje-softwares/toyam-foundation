// Test tool (D86 piece A): drive the installed Google Chrome headless over the DevTools protocol (Node 22 WebSocket).
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
// WebCodecs needs a secure context: a file:// page is one, about:blank is not.
function blankPage(dir) { const f = join(dir, 'blank.html'); writeFileSync(f, '<!doctype html><title>t</title>'); return 'file://' + f; }
export async function openChrome() {
  const dir = mkdtempSync(join(tmpdir(), 'toyam-chrome-'));
  const proc = spawn('google-chrome', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--autoplay-policy=no-user-gesture-required', blankPage(dir)], { stdio: 'ignore' });
  const portFile = join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise(r => setTimeout(r, 100));
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  async function evaluate(expression) {
    const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 2000));
    if (m.error) throw new Error(JSON.stringify(m.error));
    return m.result.result.value;
  }
  async function close() { ws.close(); proc.kill(); await new Promise(r => setTimeout(r, 300)); rmSync(dir, { recursive: true, force: true }); }
  return { evaluate, close };
}
