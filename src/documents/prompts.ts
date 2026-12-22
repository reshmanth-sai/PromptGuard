import { detectType, LIMITS, ScanError } from './extract.js';

export interface PromptRow {
  index: number;
  text: string;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
    cell = '';
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && cell === '') {
      quoted = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      endRow();
    } else {
      cell += c;
    }
  }
  if (quoted) throw new ScanError(422, 'UNPARSEABLE', 'CSV has a quoted field that is never closed.');
  endRow();
  return rows;
}

function csvPrompts(text: string): string[] {
  const rows = parseCsv(text);
  const column = rows[0]?.findIndex((c) => c.trim().toLowerCase() === 'prompt') ?? -1;
  // With no prompt column, screen whole rows (first one included) so nothing is skipped unseen.
  if (column === -1) return rows.map((r) => r.join(', '));
  return rows.slice(1).map((r) => r[column] ?? '');
}

function jsonlPrompts(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line, i) => {
      let value: unknown;
      try {
        const obj = JSON.parse(line);
        value = obj?.prompt ?? obj?.text;
      } catch {
        // Reported below with the row number.
      }
      if (typeof value !== 'string') {
        throw new ScanError(422, 'UNPARSEABLE', `JSONL row ${i + 1} needs a "prompt" or "text" string.`);
      }
      return value;
    });
}

function isJsonArray(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

/** Reads an uploaded CSV or JSONL prompt list. Blank prompts are dropped; `index` is the 0-based data row. */
export function extractPrompts(bytes: Buffer): PromptRow[] {
  if (detectType(bytes) !== 'text') {
    throw new ScanError(415, 'UNSUPPORTED_TYPE', 'A prompt list must be a CSV or JSONL file.');
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  if (text.length > LIMITS.maxChars) {
    throw new ScanError(413, 'TEXT_LIMIT', `Prompt list has ${text.length} characters, exceeding the limit of ${LIMITS.maxChars}.`);
  }
  if (isJsonArray(text)) {
    throw new ScanError(422, 'UNPARSEABLE', 'JSON arrays are not supported. Use JSONL: one object per line.');
  }

  const prompts = text.trimStart().startsWith('{') ? jsonlPrompts(text) : csvPrompts(text);
  if (prompts.length > LIMITS.maxPromptRows) {
    throw new ScanError(413, 'ROW_LIMIT', `Prompt list has ${prompts.length} rows, exceeding the limit of ${LIMITS.maxPromptRows}.`);
  }
  return prompts.map((p, index) => ({ index, text: p })).filter((r) => r.text.trim() !== '');
}
