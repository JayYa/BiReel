import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  axTree,
  describe,
  findNodes,
  findOne,
  centerOf,
  mouseClick,
  pressKey,
  renderTree,
  waitFor,
  waitGone,
  withPage,
} from './cdp.mjs';
import { die, log, opts, paths, positional, readState, runId } from './runtime.mjs';

export function queryFromOpts() {
  const q = {};
  if (opts.role && opts.role !== true) q.role = opts.role;
  if (opts.name !== undefined && opts.name !== true) q.name = opts.name;
  if (opts['name-contains'] && opts['name-contains'] !== true) q.nameContains = opts['name-contains'];
  if (opts.within && opts.within !== true) q.within = opts.within;
  if (opts.nth !== undefined) q.nth = opts.nth;
  if (!q.role && q.name === undefined && q.nameContains === undefined)
    die('give --role and/or --name / --name-contains');
  return q;
}
export function evidencePath(id, file) {
  if (!file || file === true) die('missing --out <file> (relative paths land in the run evidence dir)');
  const out = path.isAbsolute(file) ? file : path.join(paths(id).evidence, file);
  mkdirSync(path.dirname(out), { recursive: true });
  return out;
}

async function readNetworkEntries(page, urlFilter) {
  const { result } = await page.send('Runtime.evaluate', {
    expression: 'Promise.resolve().then(() => window.__bireelVerifyNetwork ?? [])',
    awaitPromise: true,
    returnByValue: true,
  });
  let entries = Array.isArray(result.value) ? result.value : [];
  if (urlFilter) entries = entries.filter((e) => e.url.includes(urlFilter));
  return entries;
}

function assertNotMsysPath(value, flag) {
  if (/^[A-Za-z]:[\\/]/.test(value)) {
    die(
      `${flag} received Windows path ${JSON.stringify(value)} (likely rewritten by Git Bash from a leading "/"); pass it without a leading slash (e.g. "api/environment-check" or "settings")`,
    );
  }
}

export async function browserCmd() {
  const id = runId();
  const s = readState(id);
  const sub = positional[0];
  const timeout = Number(opts.timeout ?? 10000);
  await withPage(s, async (page) => {
    switch (sub) {
      case 'goto': {
        if (positional[1]) assertNotMsysPath(positional[1], 'goto');
        const target = positional[1] ? new URL(positional[1], s.url).href : s.url;
        await page.goto(target);
        log(`at ${target}`);
        break;
      }
      case 'snapshot': {
        const text = renderTree(await axTree(page));
        if (opts.out) {
          const out = evidencePath(id, opts.out);
          writeFileSync(out, text);
          log(`aria snapshot -> ${out}`);
        } else console.log(text);
        break;
      }
      case 'text': {
        const { result } = await page.send('Runtime.evaluate', {
          expression: 'document.body.innerText',
          returnByValue: true,
        });
        if (opts.out) {
          const out = evidencePath(id, opts.out);
          writeFileSync(out, result.value);
          log(`page text -> ${out}`);
        } else console.log(result.value);
        break;
      }
      case 'screenshot': {
        const out = evidencePath(id, opts.out);
        const { data } = await page.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: Boolean(opts.full),
        });
        writeFileSync(out, Buffer.from(data, 'base64'));
        log(`screenshot -> ${out}`);
        break;
      }
      case 'click': {
        const node = await findOne(page, queryFromOpts(), timeout);
        await mouseClick(page, await centerOf(page, node.backendDOMNodeId));
        log(`clicked ${describe(queryFromOpts())}`);
        break;
      }
      case 'fill': {
        if (opts.value === undefined) die('fill needs --value <text> (use --value "" to clear)');
        const value = opts.value === true ? '' : opts.value;
        const node = await findOne(page, queryFromOpts(), timeout);
        await mouseClick(page, await centerOf(page, node.backendDOMNodeId));
        await page.send('DOM.focus', { backendNodeId: node.backendDOMNodeId });
        await pressKey(page, 'a', process.platform === 'darwin' ? 4 : 2);
        await pressKey(page, 'Backspace');
        if (value) await page.send('Input.insertText', { text: value });
        log(`filled ${describe(queryFromOpts())} with ${JSON.stringify(value)}`);
        break;
      }
      case 'press': {
        if (!opts.key || opts.key === true) die('press needs --key Enter|Tab|Escape|Space|ArrowDown|ArrowUp|Backspace');
        await pressKey(page, opts.key);
        log(`pressed ${opts.key}`);
        break;
      }
      case 'wait': {
        const q = queryFromOpts();
        const ok = opts.gone ? await waitGone(page, q, timeout) : await waitFor(page, q, timeout);
        if (!ok) die(`timed out after ${timeout}ms waiting for ${opts.gone ? 'absence of ' : ''}${describe(q)}`);
        log(`${opts.gone ? 'gone' : 'present'}: ${describe(q)}`);
        break;
      }
      case 'count': {
        console.log((await findNodes(page, queryFromOpts())).length);
        break;
      }
      case 'network': {
        if (opts.clear) {
          await page.send('Runtime.evaluate', {
            expression: 'if (Array.isArray(window.__bireelVerifyNetwork)) window.__bireelVerifyNetwork.length = 0;',
            returnByValue: true,
          });
          log('cleared network log');
          break;
        }
        const urlFilter = opts.url && opts.url !== true ? opts.url : null;
        if (urlFilter) assertNotMsysPath(urlFilter, '--url');
        let entries = await readNetworkEntries(page, urlFilter);
        if (opts.wait && entries.length === 0) {
          const deadline = Date.now() + timeout;
          while (entries.length === 0 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 100));
            entries = await readNetworkEntries(page, urlFilter);
          }
          if (entries.length === 0) {
            die(
              `timed out after ${timeout}ms waiting for network entry matching ${urlFilter ? JSON.stringify(urlFilter) : 'any request'}`,
            );
          }
        }
        if (opts.last !== undefined && opts.last !== true) {
          const count = Number(opts.last);
          if (!Number.isInteger(count) || count < 1) die('--last needs a positive integer');
          entries = entries.slice(-count);
        }
        const text = JSON.stringify(entries, null, 2);
        if (opts.out) {
          const out = evidencePath(id, opts.out);
          writeFileSync(out, text);
          log(`network log (${entries.length}) -> ${out}`);
        } else console.log(text);
        break;
      }
      default:
        die(
          'browser subcommands: goto [path] | snapshot [--out f] | text [--out f] | screenshot --out f [--full] | click | fill --value v | press --key k | wait [--gone] | count | network [--wait] [--timeout ms] [--last N] [--url s] [--clear] [--out f]',
        );
    }
  });
}
