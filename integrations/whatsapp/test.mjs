import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import vm from 'node:vm';
import handler from '../../netlify/functions/whatsapp-webhook.mjs';

Object.assign(process.env, {
  WHATSAPP_VERIFY_TOKEN: 'test-verification', WHATSAPP_APP_SECRET: 'test-meta',
  WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_SHEETS_SECRET: 'test-sheets',
  WHATSAPP_SHEETS_URL: 'https://script.google.com/macros/s/test/exec',
});

const headers = ['Name', 'Mobile Number', 'First Message Date', 'Last Message Date',
  'Lead Source', 'Assigned Recruiter', 'Status'];
const rows = [headers];
let locked = false;
const storedText = ({ text }) => {
  if (text.startsWith("'")) return text.slice(1);
  return text.startsWith('+') ? '=' + text : text;
};
const sheet = {
  getLastRow: () => rows.length,
  getMaxRows: () => 100,
  getRange(row, col, height = 1, width = 1) {
    const range = {
      getValues: () => rows.slice(row - 1, row - 1 + height).map(r => r.slice(col - 1, col - 1 + width)),
      setNumberFormat() { return range; },
      setRichTextValue(value) { range.setValues([[storedText(value)]]); },
      setRichTextValues(values) {
        range.setValues(values.map(valuesRow => valuesRow.map(storedText)));
      },
      setValues(values) {
        assert(locked);
        for (const [offset, valuesRow] of values.entries()) {
          const dest = rows[row - 1 + offset] ??= [];
          dest.splice(col - 1, width, ...valuesRow);
        }
      },
    };
    return range;
  },
};
const apps = vm.createContext({
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => process.env[k] ?? 'test' }) },
  ContentService: { createTextOutput: body => ({ setMimeType: () => body }), MimeType: {} },
  LockService: { getScriptLock: () => ({
    tryLock() { assert(!locked); return locked = true; },
    releaseLock() { locked = false; },
  }) },
  SpreadsheetApp: {
    openById: () => ({ getSheetByName: () => sheet }),
    flush: () => assert(locked),
    newRichTextValue: () => ({ setText: text => ({ build: () => ({ text }) }) }),
  },
});
vm.runInContext(readFileSync(new URL('./Code.gs', import.meta.url), 'utf8'), apps);
let writes = 0;
const sheetsFetch = async (_url, options) => {
  writes++;
  return new Response(apps.doPost({ postData: { contents: options.body } }));
};
globalThis.fetch = sheetsFetch;

const url = 'https://example.test/.netlify/functions/whatsapp-webhook';
const verify = token => handler(new Request(url + '?hub.mode=subscribe&hub.challenge=42&hub.verify_token=' + token));
assert.equal(await (await verify('test-verification')).text(), '42');
assert.equal((await verify('incorrect')).status, 403);

const mobile = '919999000001';
function post(seconds, { secret = 'test-meta', phone = '123', messages = true } = {}) {
  const value = { metadata: { phone_number_id: phone }, contacts: [{ wa_id: mobile, profile: { name: '=1+1' } }] };
  if (messages) value.messages = [{ id: 'test-' + seconds, from: mobile, timestamp: String(seconds), type: 'text' }];
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value }] }] });
  const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  return handler(new Request(url, { method: 'POST', body, headers: { 'x-hub-signature-256': signature } }));
}
assert.equal((await post(2, { secret: 'incorrect' })).status, 401);
assert.equal((await post(2, { phone: '456' })).status, 200);
assert.equal((await post(2, { messages: false })).status, 200);
assert.equal(writes, 0);
for (const response of await Promise.all([post(2), post(2), post(3), post(1)])) assert.equal(response.status, 200);
assert.equal(rows.length, 2);
assert.deepEqual(rows[1], ['=1+1', '+' + mobile, new Date(1000).toISOString(),
  new Date(3000).toISOString(), 'WhatsApp', '', 'New']);
rows[1][5] = 'Recruiter';
rows[1][6] = 'Contacted';
rows[1][1] = '=+' + mobile;
globalThis.fetch = async () => new Response('{"ok":false}');
assert.equal((await post(4)).status, 503);
globalThis.fetch = sheetsFetch;
assert.equal((await post(4)).status, 200);
assert.equal(rows.length, 2);
assert.equal(rows[1][1], '+' + mobile);
assert.deepEqual(rows[1].slice(3), [new Date(4000).toISOString(), 'WhatsApp', 'Recruiter', 'Contacted']);
console.log('WhatsApp webhook and Sheets upsert checks passed');
