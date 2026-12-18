const maxRows = 5_001;
const maxColumns = 100;

const columnAliases: Record<string, string[]> = {
  external_candidate_id: ["customer id", "lead id"],
  name: ["name", "full name", "candidate name", "candidate full name", "applicant name", "job seeker name", "contact name"],
  phone: ["number", "mobile", "mobile number", "mobile no", "phone number", "phone no", "contact number", "contact no", "primary mobile", "primary mobile number"],
  alternate_phone: ["alternate mobile number", "alternate phone", "alternate phone number", "secondary mobile", "secondary phone"],
  email: ["mail id", "email id", "email address", "e mail id"],
  experience: ["total experience", "work experience"],
  skills: ["key skills", "skill set", "technical skills"],
  source_resume_url: ["resume url", "cv link", "cv url"],
};

export function spreadsheetColumnIndex(columns: string[], field: string, label: string) {
  const normalize = (value: string) => value.toLowerCase().replace(/[_.-]+/g, " ").trim().replace(/\s+/g, " ");
  const headers = columns.map(normalize);
  const exact = headers.findIndex((header) => header === normalize(field) || header === normalize(label));
  if (exact !== -1) return exact;
  return headers.findIndex((header) => columnAliases[field]?.includes(header));
}

export function candidateImportRow(row: readonly string[], mapping: Record<string, string>) {
  const fields: Record<string, string> = {};
  for (const [field, column] of Object.entries(mapping)) {
    if (column === "") continue;
    const value = row[Number(column)]?.trim();
    if (value && !/^(?:n\/?a|not available|not shared|[-–—]+)$/i.test(value)) fields[field] = value;
  }
  if (!fields.name && (fields.phone || fields.alternate_phone || fields.email)) fields.name = "NA";
  return fields;
}

export function safeSpreadsheetResumeLink(raw?: string) {
  if (!raw?.trim() || !/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#][^\s\u0000-\u001f\u007f]*)?$/i.test(raw.trim()))
    return undefined;
  return raw.trim();
}

export function parseCsv(source: string) {
  const result: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  const finishField = () => {
    if (row.length >= maxColumns) throw new Error("Use at most 100 columns.");
    row.push(field.trim());
    field = "";
    closed = false;
  };
  const finishRow = () => {
    finishField();
    if (row.some(Boolean)) result.push(row);
    if (result.length > maxRows) throw new Error("Use at most 5,000 candidate rows.");
    row = [];
  };
  for (let i = source.charCodeAt(0) === 0xfeff ? 1 : 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[i + 1] === '"') {
        field += char;
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      finishRow();
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (closed || char === '"') throw new Error("The CSV contains an invalid quote.");
    else field += char;
  }
  if (quoted) throw new Error("The CSV has an unclosed quoted field.");
  finishRow();
  return result;
}

function checkZipSize(data: ArrayBuffer) {
  const view = new DataView(data);
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 65_557); i--) {
    if (
      view.getUint32(i, true) !== 0x06054b50 ||
      i + 22 + view.getUint16(i + 20, true) !== view.byteLength
    )
      continue;
    const count = view.getUint16(i + 10, true);
    if (count > 500 || view.getUint16(i + 4, true) !== 0 || view.getUint16(i + 6, true) !== 0)
      break;
    let offset = view.getUint32(i + 16, true);
    let size = 0;
    for (let entry = 0; entry < count; entry++) {
      if (offset + 46 > i || view.getUint32(offset, true) !== 0x02014b50)
        throw new Error("Invalid XLSX archive.");
      size += view.getUint32(offset + 24, true);
      if (size > 15_000_000) throw new Error("The uncompressed workbook is too large.");
      offset +=
        46 +
        view.getUint16(offset + 28, true) +
        view.getUint16(offset + 30, true) +
        view.getUint16(offset + 32, true);
    }
    if (offset === i) return;
    break;
  }
  throw new Error("Unsupported XLSX archive.");
}

async function parseWorkbook(bytes: ArrayBuffer) {
  checkZipSize(bytes);
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(bytes);
  const xml = async (path: string) => {
    const file = zip.file(path);
    if (!file) throw new Error("The workbook is missing a required file.");
    const source = await file.async("text");
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("Unsupported XML in workbook.");
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Invalid workbook XML.");
    return doc;
  };
  const workbook = await xml("xl/workbook.xml");
  const relation = workbook.querySelector("sheet")?.getAttribute("r:id");
  const relationships = await xml("xl/_rels/workbook.xml.rels");
  const target = Array.from(relationships.querySelectorAll("Relationship"))
    .find((item) => item.getAttribute("Id") === relation)
    ?.getAttribute("Target");
  const path = target?.startsWith("/") ? target.slice(1) : "xl/" + target;
  if (!/^xl\/worksheets\/[\w.-]+\.xml$/.test(path)) throw new Error("No worksheet found.");
  const sheet = await xml(path);
  const text = (node: Element) =>
    Array.from(node.querySelectorAll("t"), (part) => part.textContent ?? "").join("");
  const shared = zip.file("xl/sharedStrings.xml")
    ? Array.from((await xml("xl/sharedStrings.xml")).querySelectorAll("si"), text)
    : [];
  const rows = Array.from(sheet.querySelectorAll("sheetData > row"));
  if (rows.length > maxRows) throw new Error("Use at most 5,000 candidate rows.");
  const parsed = rows.map((row) => {
      const result: string[] = [];
      for (const cell of row.querySelectorAll("c")) {
        const letters = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0] ?? "A";
        const column =
          Array.from(letters).reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) -
          1;
        if (column >= maxColumns) throw new Error("Use at most 100 columns.");
        const value = cell.querySelector("v")?.textContent ?? "";
        const type = cell.getAttribute("t");
        result[column] = cell.querySelector("f")
          ? ""
          : (type === "s"
              ? (shared[Number(value)] ?? "")
              : type === "inlineStr"
                ? text(cell)
                : value
            ).trim();
      }
      return Array.from(result, (value) => value ?? "");
    });
  const heading = parsed.findIndex((row) => row.some(Boolean));
  if (heading < 0) return [];
  const resumeColumn = spreadsheetColumnIndex(parsed[heading], "source_resume_url", "Resume Link");
  const sheetRelationships = path.replace(/([^/]+)$/, "_rels/$1.rels");
  if (resumeColumn >= 0 && zip.file(sheetRelationships)) {
    const links = new Map(
      Array.from((await xml(sheetRelationships)).querySelectorAll("Relationship"))
        .filter((item) => item.getAttribute("TargetMode") === "External" && item.getAttribute("Type")?.endsWith("/hyperlink"))
        .map((item) => [item.getAttribute("Id"), safeSpreadsheetResumeLink(item.getAttribute("Target") ?? undefined)]),
    );
    const targets = new Map(
      Array.from(sheet.querySelectorAll("hyperlinks > hyperlink"))
        .map((item) => [item.getAttribute("ref"), links.get(item.getAttribute("r:id"))]),
    );
    for (let index = heading + 1; index < rows.length; index++) {
      const cell = Array.from(rows[index].querySelectorAll("c")).find((item) => {
        const letters = item.getAttribute("r")?.match(/^[A-Z]+/)?.[0] ?? "";
        return Array.from(letters).reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1 === resumeColumn;
      });
      const target = targets.get(cell?.getAttribute("r") ?? null);
      if (target) parsed[index][resumeColumn] = target;
    }
  }
  return parsed.filter((row) => row.some(Boolean));
}

export async function readSpreadsheet(file: File) {
  if (file.size > 2_000_000) throw new Error("Use a spreadsheet smaller than 2 MB.");
  const rows = /\.csv$/i.test(file.name)
    ? parseCsv(await file.text())
    : /\.xlsx$/i.test(file.name)
      ? await parseWorkbook(await file.arrayBuffer())
      : null;
  if (!rows || rows.length < 2)
    throw new Error("Select a CSV or XLSX file with headings and at least one candidate.");
  return { columns: rows[0], rows: rows.slice(1) };
}

export function csvCell(raw: unknown) {
  const value = String(raw ?? "");
  const safe = /^[\u0000-\u0020]*[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function markSpreadsheetDuplicates(rows: Record<string, string>[], outcomes: string[]) {
  const keys = new Set<string>();
  return rows.map((row, index) => {
    const outcome = outcomes[index];
    if (outcome === "invalid") return outcome;
    const phones = [row.phone, row.alternate_phone]
      .filter(Boolean)
      .map((phone) => phone.replace(/\D/g, "").slice(-10));
    const email = row.email?.trim().toLowerCase();
    const contacts = phones.map((phone) => "phone:" + phone);
    if (email) contacts.push("email:" + email);
    const duplicate = contacts.some((key) => keys.has(key));
    for (const key of contacts) keys.add(key);
    return duplicate ? "duplicate in file" : outcome;
  });
}
