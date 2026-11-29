'use strict';
// A mock of the Google Apps Script services used by apps-script/Code.gs (SpreadsheetApp,
// LockService, ContentService), strict enough to catch the mistakes that matter:
//  - ranges outside the sheet's size throw, like the real thing
//  - strings written to a cell that is not text-formatted are parsed (=formula, numbers, dates)
//  - text-formatted cells ('@') keep strings exactly as sent
// It exposes the same `tabs[title].rows` shape as the Sheets API fake, so the same tests run on both.
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const sheets = require('../lib/sheets');

const CODE_PATH = path.join(__dirname, '..', 'apps-script', 'Code.gs');
const PLACEHOLDER = "const TOKEN = 'PASTE-YOUR-LONG-RANDOM-TEXT-HERE';";

function serialOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

function makeBook(opts) {
  const tabs = {};
  const order = [];
  let nextId = 100;
  const styles = [];

  function trim(t) {
    while (t.rows.length) {
      const last = t.rows[t.rows.length - 1];
      if (last && last.some((v) => v !== '' && v !== undefined)) break;
      t.rows.pop();
    }
  }
  function key(r, c) { return r + ',' + c; }

  function newTab(title) {
    const t = { id: nextId++, title, rows: [], fmt: {}, kind: {}, maxRows: 1000, maxCols: 26, frozen: 0, widths: {} };
    tabs[title] = t;
    order.push(t);
    const sh = {
      getSheetName: () => t.title,
      getSheetId: () => t.id,
      getLastRow: () => t.rows.length,
      getMaxRows: () => t.maxRows,
      getMaxColumns: () => t.maxCols,
      insertRowsAfter: (pos, n) => { t.maxRows += n; },
      insertColumnsAfter: (pos, n) => { t.maxCols += n; },
      setFrozenRows: (n) => { t.frozen = n; },
      autoResizeColumns: () => {},
      setColumnWidths: (start, n, px) => { t.widths[start] = px; },
      getRange: (r, c, nr, nc) => {
        nr = nr || 1; nc = nc || 1;
        if (r < 1 || c < 1 || nr < 1 || nc < 1 || r + nr - 1 > t.maxRows || c + nc - 1 > t.maxCols) {
          throw new Error('The coordinates or dimensions of the range are invalid (' + t.title + ' r' + r + ' c' + c + ' ' + nr + 'x' + nc + ', sheet is ' + t.maxRows + 'x' + t.maxCols + ')');
        }
        const each = (fn) => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fn(r + i, c + j, i, j); };
        const cell = (rr, cc) => (t.rows[rr - 1] && t.rows[rr - 1][cc - 1] !== undefined ? t.rows[rr - 1][cc - 1] : '');
        const put = (rr, cc, v) => {
          while (t.rows.length < rr) t.rows.push([]);
          const row = t.rows[rr - 1];
          while (row.length < cc) row.push('');
          row[cc - 1] = v;
        };
        return {
          getValues: () => { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(cell(r + i, c + j)); out.push(row); } return out; },
          setValues: (vals) => {
            if (vals.length !== nr || vals.some((x) => x.length !== nc)) throw new Error('The number of rows or columns in the data does not match the range.');
            each((rr, cc, i, j) => {
              let v = vals[i][j];
              const text = t.fmt[key(rr, cc)] === '@';
              let kind = 'text';
              if (typeof v === 'number') kind = 'number';
              else if (v === '') kind = 'empty';
              else if (typeof v === 'string' && !text) {
                if (v[0] === '=') kind = 'formula';
                else if (/^-?\d+(\.\d+)?$/.test(v)) { v = Number(v); kind = 'number'; }
                else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { v = serialOf(v); kind = 'number'; }
              }
              put(rr, cc, v);
              t.kind[key(rr, cc)] = kind;
            });
            trim(t);
          },
          getNumberFormats: () => { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(t.fmt[key(r + i, c + j)] || 'General'); out.push(row); } return out; },
          setNumberFormats: (f) => { each((rr, cc, i, j) => { t.fmt[key(rr, cc)] = f[i][j]; }); },
          setNumberFormat: (p) => { each((rr, cc) => { t.fmt[key(rr, cc)] = p; }); styles.push([t.title, 'numberFormat', p]); },
          clearContent: () => { each((rr, cc) => { if (t.rows[rr - 1] && t.rows[rr - 1][cc - 1] !== undefined) t.rows[rr - 1][cc - 1] = ''; delete t.kind[key(rr, cc)]; }); trim(t); },
          clear: () => { each((rr, cc) => { if (t.rows[rr - 1] && t.rows[rr - 1][cc - 1] !== undefined) t.rows[rr - 1][cc - 1] = ''; delete t.kind[key(rr, cc)]; delete t.fmt[key(rr, cc)]; }); trim(t); },
          setFontWeight: (w) => { styles.push([t.title, 'weight', w, r, c, nr, nc]); },
          setBackground: (b) => { styles.push([t.title, 'background', b]); },
          setHorizontalAlignment: (a) => { styles.push([t.title, 'align', a]); }
        };
      }
    };
    t.sheet = sh;
    return sh;
  }

  if (opts && opts.withSheet1) newTab('Sheet1');
  const ss = {
    getSheets: () => order.map((t) => t.sheet),
    getSheetByName: (n) => (tabs[n] ? tabs[n].sheet : null),
    insertSheet: (n) => newTab(n)
  };
  return { tabs, ss, styles };
}

function loadScript(book, token, locks) {
  let code = fs.readFileSync(CODE_PATH, 'utf8');
  if (token) {
    if (!code.includes(PLACEHOLDER)) throw new Error('Code.gs TOKEN line changed: update dev/script-fake.js');
    code = code.replace(PLACEHOLDER, "const TOKEN = '" + token + "';");
  }
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => book.ss },
    LockService: { getScriptLock: () => ({ waitLock: () => { locks.n++; }, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; }, getContent() { return this.text; } })
    }
  });
  vm.runInContext(code, ctx);
  return ctx;
}

// Wires lib/sheets.js to Code.gs running against the mock. Returns {tabs, calls, styles, send}.
function useScriptSheets(opts) {
  opts = opts || {};
  const token = opts.token || 'test-token-0123456789abcdef';
  const book = makeBook(opts);
  const locks = { n: 0 };
  const ctx = loadScript(book, opts.rawCode ? null : token, locks);
  const calls = [];
  const send = async (method, p, body, tokenOverride) => {
    calls.push(method + ' ' + decodeURIComponent(p).slice(0, 80));
    const out = ctx.doPost({ postData: { contents: JSON.stringify({ token: tokenOverride === undefined ? token : tokenOverride, method, path: p, body: body || null }) } });
    const data = JSON.parse(out.getContent());
    if (data.error) throw new Error(data.error);
    return data.data || {};
  };
  if (!opts.noWire) sheets.setRequester((m, p, b) => send(m, p, b), { script: true });
  return { tabs: book.tabs, calls, styles: book.styles, send, locks };
}

module.exports = { useScriptSheets };
