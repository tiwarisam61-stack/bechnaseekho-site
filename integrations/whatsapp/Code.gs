const HEADERS = ['Name', 'Mobile Number', 'First Message Date', 'Last Message Date',
  'Lead Source', 'Assigned Recruiter', 'Status'];

function doPost(e) {
  const reply = ok => ContentService.createTextOutput(JSON.stringify({ ok }))
    .setMimeType(ContentService.MimeType.JSON);
  try {
    const config = PropertiesService.getScriptProperties();
    const expected = config.getProperty('WHATSAPP_SHEETS_SECRET');
    const { secret, leads } = JSON.parse(e.postData.contents);
    if (!expected || typeof secret !== 'string' || secret.length !== expected.length) return reply(false);
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ secret.charCodeAt(i);
    if (mismatch || !Array.isArray(leads) || !leads.every(validLead)) return reply(false);

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(4000)) return reply(false);
    try {
      const id = config.getProperty('WHATSAPP_SPREADSHEET_ID');
      const tab = config.getProperty('WHATSAPP_SHEET_TAB');
      if (!id || !tab) return reply(false);
      const sheet = SpreadsheetApp.openById(id).getSheetByName(tab);
      if (!sheet || sheet.getRange(1, 1, 1, 7).getValues()[0].some((v, i) => v !== HEADERS[i])) {
        return reply(false);
      }
      upsertLeads(sheet, leads);
      SpreadsheetApp.flush();
      return reply(true);
    } finally {
      lock.releaseLock();
    }
  } catch {
    console.error('WhatsApp contact sync failed');
    return reply(false);
  }
}

function validLead(lead) {
  return lead && typeof lead.mobile === 'string' && /^[1-9][0-9]{6,14}$/.test(lead.mobile) &&
    typeof lead.name === 'string' && lead.name.length <= 200 &&
    typeof lead.time === 'string' && Number.isFinite(Date.parse(lead.time));
}

function literalText(value) {
  // Sheets can interpret leading + or = even when a rich-text value is supplied.
  const text = /^['=+\-@]/.test(value) ? "'" + value : value;
  return SpreadsheetApp.newRichTextValue().setText(text).build();
}

function upsertLeads(sheet, leads) {
  const lastRow = sheet.getLastRow();
  const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 4).getValues() : [];
  const contacts = new Map();
  for (const [i, row] of rows.entries()) {
    // Earlier writes could store an international number with a literal "=+" prefix.
    const number = String(row[1]).trim().replace(/^'?(?:=\s*)?\+/, '').replace(/[\s()-]/g, '');
    if (!number) continue;
    if (contacts.has(number)) throw new Error('Duplicate mobile in destination');
    contacts.set(number, { index: i + 2, row, previous: row.slice() });
  }
  let nextRow = lastRow + 1;
  for (const { mobile, name, time } of leads) {
    if (!contacts.has(mobile)) {
      contacts.set(mobile, { index: nextRow++, row: ['', '+' + mobile, time, time] });
    }
    const { row } = contacts.get(mobile);
    if (!row[0] && name) row[0] = name;
    row[1] = '+' + mobile;
    if (!Number.isFinite(Date.parse(row[2])) || Date.parse(time) < Date.parse(row[2])) row[2] = time;
    if (!Number.isFinite(Date.parse(row[3])) || Date.parse(time) > Date.parse(row[3])) row[3] = time;
  }

  const added = [];
  for (const { index, row, previous } of contacts.values()) {
    if (!previous) {
      added.push([...row, 'WhatsApp', '', 'New']);
      continue;
    }
    if (row[0] !== previous[0]) sheet.getRange(index, 1).setRichTextValue(literalText(row[0]));
    if (row[1] !== previous[1]) {
      sheet.getRange(index, 2).setNumberFormat('@').setRichTextValue(literalText(row[1]));
    }
    if (row[2] !== previous[2] || row[3] !== previous[3]) {
      sheet.getRange(index, 3, 1, 2).setValues([[row[2], row[3]]]);
    }
  }
  if (added.length) {
    const endRow = lastRow + added.length;
    if (endRow > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), endRow - sheet.getMaxRows());
    sheet.getRange(lastRow + 1, 2, added.length, 1).setNumberFormat('@');
    sheet.getRange(lastRow + 1, 1, added.length, 7).setRichTextValues(
      added.map(row => row.map(literalText)),
    );
  }
}
