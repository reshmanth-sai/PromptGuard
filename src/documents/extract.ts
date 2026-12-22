import JSZip from 'jszip';
import { extractTextItems, getDocumentProxy, getMeta, inspectPages } from 'unpdf';

export const LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 50,
  maxChars: 200_000,
  maxUnzippedBytes: 20 * 1024 * 1024,
  maxRemoteJudgeCalls: 5,
  chunkSize: 1500,
  chunkOverlap: 200,
  excerptChars: 300,
  filenameChars: 200,
} as const;

export type DocType = 'pdf' | 'docx' | 'text';

export interface HiddenSignals {
  tinyText: number;
  invisibleText: number;
  whiteText: number;
  offPage: number;
  vanished: number;
}

export interface ExtractedDocument {
  type: DocType;
  pages: number | null;
  text: string;
  pageStarts: number[];
  hidden: HiddenSignals;
}

export class ScanError extends Error {
  constructor(
    readonly status: 400 | 413 | 415 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ScanError';
  }
}

export function hiddenTotal(h: HiddenSignals): number {
  return h.tinyText + h.invisibleText + h.whiteText + h.offPage + h.vanished;
}

function emptyHidden(): HiddenSignals {
  return { tinyText: 0, invisibleText: 0, whiteText: 0, offPage: 0, vanished: 0 };
}

// JSZip's internalStream exists at runtime (it is in JSZip's API docs) but jszip's .d.ts omits it.
// Use it, not nodeStream(): destroying a nodeStream mid-read crashes the process.
interface ZipStream {
  on(event: 'data', cb: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', cb: (err: Error) => void): ZipStream;
  on(event: 'end', cb: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
}

/** Reads one zip entry as UTF-8, refusing to inflate more than maxBytes (zip-bomb guard). null when absent. */
async function readZipEntry(zip: JSZip, name: string, maxBytes: number): Promise<string | null> {
  const entry = zip.file(name);
  if (!entry || entry.dir) return null;
  return new Promise((resolve, reject) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    let settled = false;
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): ZipStream }).internalStream('uint8array');
    stream.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        stream.pause();
        reject(new ScanError(413, 'UNZIPPED_LIMIT', `${name} expands past ${maxBytes} bytes.`));
        return;
      }
      parts.push(chunk);
    });
    stream.on('error', (err) => { if (!settled) { settled = true; reject(new ScanError(422, 'UNPARSEABLE', err.message)); } });
    stream.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(parts).toString('utf8')); } });
    stream.resume();
  });
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (entity) => {
    switch (entity) {
      case '&lt;':
        return '<';
      case '&gt;':
        return '>';
      case '&amp;':
        return '&';
      case '&quot;':
        return '"';
      case '&apos;':
        return "'";
      default: {
        const code = entity.startsWith('&#x')
          ? parseInt(entity.slice(3, -1), 16)
          : parseInt(entity.slice(2, -1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : entity;
      }
    }
  });
}

function extractRunText(xmlFragment: string): string {
  const tokenRe = /<w:t(?:\s[^>]*[^/])?>([\s\S]*?)<\/w:t>|<w:(tab|br)(?:\s[^>]*)?(?:\/>|><\/w:\2>)/g;
  let out = '';
  for (const m of xmlFragment.matchAll(tokenRe)) {
    if (m[1] !== undefined) {
      out += decodeXmlEntities(m[1]);
    } else if (m[2] === 'tab') {
      out += '\t';
    } else if (m[2] === 'br') {
      out += '\n';
    }
  }
  return out;
}

function extractDocxPart(xml: string, hidden: HiddenSignals): string {
  const paragraphs: string[] = [];
  for (const pMatch of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    paragraphs.push(extractRunText(pMatch[0]));
  }

  for (const rMatch of xml.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)) {
    const runXml = rMatch[0];
    let runText = '';
    for (const tMatch of runXml.matchAll(/<w:t(?:\s[^>]*[^/])?>([\s\S]*?)<\/w:t>/g)) {
      runText += decodeXmlEntities(tMatch[1]);
    }
    if (runText.trim() === '') continue;

    const rPrMatch = runXml.match(/<w:rPr(?:\s[^>]*)?>([\s\S]*?)<\/w:rPr>/);
    if (!rPrMatch) continue;
    const rPr = rPrMatch[1];

    const vanishMatch = rPr.match(/<w:vanish(?=\s|\/|>)(?:[^>]*?\/>|[^>]*><\/w:vanish>)/i);
    if (vanishMatch) {
      const valMatch = vanishMatch[0].match(/\bw:val=["']([^"']*)["']/i);
      const val = valMatch?.[1].toLowerCase();
      if (val === undefined || (val !== '0' && val !== 'false' && val !== 'off')) {
        hidden.vanished += 1;
      }
    }

    if (/<w:color\b[^>]*\bw:val=["']ffffff["']/i.test(rPr)) {
      hidden.whiteText += 1;
    }

    const szMatch = rPr.match(/<w:sz(?=\s)[^>]*\bw:val=["'](\d+(?:\.\d+)?)["']/i);
    if (szMatch && Number(szMatch[1]) <= 2) {
      hidden.tinyText += 1;
    }
  }

  return paragraphs.join('\n');
}

async function extractDocx(bytes: Buffer): Promise<ExtractedDocument> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (err) {
    throw new ScanError(422, 'UNPARSEABLE', err instanceof Error ? err.message : 'Unable to parse DOCX archive.');
  }

  const docEntry = zip.file('word/document.xml');
  if (!docEntry || docEntry.dir) {
    throw new ScanError(415, 'UNSUPPORTED_TYPE', 'ZIP archive is not a DOCX file.');
  }

  const headerFooterParts = Object.keys(zip.files)
    .filter((name) => /^word\/(header|footer)\d*\.xml$/.test(name) && !zip.files[name].dir)
    .sort();

  const partNames = [
    'word/document.xml',
    ...headerFooterParts,
    'word/footnotes.xml',
    'word/endnotes.xml',
    'word/comments.xml',
  ];

  const hidden = emptyHidden();
  const partTexts: string[] = [];

  for (const name of partNames) {
    const xml = await readZipEntry(zip, name, LIMITS.maxUnzippedBytes);
    if (xml === null) continue;
    const partText = extractDocxPart(xml, hidden);
    if (partText !== '') {
      partTexts.push(partText);
    }
  }

  let text = partTexts.join('\n\n');

  const coreXml = await readZipEntry(zip, 'docProps/core.xml', LIMITS.maxUnzippedBytes);
  if (coreXml !== null) {
    const metaValues: string[] = [];
    for (const tag of ['dc:title', 'dc:subject', 'dc:description', 'cp:keywords', 'dc:creator']) {
      const match = coreXml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`));
      if (match) {
        const value = decodeXmlEntities(match[1]).trim();
        if (value !== '') metaValues.push(value);
      }
    }
    if (metaValues.length > 0) {
      text += `\n\n[metadata] ${metaValues.join(' | ')}`;
    }
  }

  return {
    type: 'docx',
    pages: null,
    text,
    pageStarts: [],
    hidden,
  };
}

export function detectType(bytes: Buffer): DocType {
  if (bytes.length === 0) {
    throw new ScanError(400, 'EMPTY_FILE', 'Uploaded file is empty.');
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'pdf';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return 'docx';
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!decoded.includes('\u0000')) {
      return 'text';
    }
  } catch {
    // Not valid UTF-8; falls through to UNSUPPORTED_TYPE.
  }
  throw new ScanError(415, 'UNSUPPORTED_TYPE', 'Unsupported file type. Expected PDF, DOCX, or UTF-8 text.');
}

async function extractPdf(bytes: Buffer): Promise<ExtractedDocument> {
  let doc: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    doc = await getDocumentProxy(new Uint8Array(bytes));
  } catch (err) {
    throw new ScanError(422, 'UNPARSEABLE', err instanceof Error ? err.message : 'Unable to parse PDF.');
  }

  try {
    if (doc.numPages > LIMITS.maxPages) {
      throw new ScanError(
        413,
        'PAGE_LIMIT',
        `PDF has ${doc.numPages} pages, exceeding the limit of ${LIMITS.maxPages}.`,
      );
    }

    const { items: pagesItems } = await extractTextItems(doc);
    let tinyText = 0;
    const pageTexts: string[] = [];

    for (const items of pagesItems) {
      const pageText = items
        .map((item) => {
          if (item.str.trim() !== '' && item.fontSize > 0 && item.fontSize < 1) {
            tinyText += 1;
          }
          return item.str + (item.hasEOL ? '\n' : ' ');
        })
        .join('')
        .trim();
      pageTexts.push(pageText);
    }

    const pageStarts: number[] = [];
    let text = '';
    for (let i = 0; i < pageTexts.length; i++) {
      if (i > 0) text += '\n\n';
      pageStarts.push(text.length);
      text += pageTexts[i];
    }

    const inspection = await inspectPages(doc);
    let invisibleText = 0;
    for (const page of inspection.pages) {
      if (page.imageCoverage < 0.5) {
        invisibleText += page.invisibleTextLength;
      }
    }

    const meta = await getMeta(doc);
    const metaValues = [meta.info.Title, meta.info.Subject, meta.info.Keywords, meta.info.Author]
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim());
    if (metaValues.length > 0) {
      text += `\n\n[metadata] ${metaValues.join(' | ')}`;
    }

    const hidden = emptyHidden();
    hidden.tinyText = tinyText;
    hidden.invisibleText = invisibleText;

    return {
      type: 'pdf',
      pages: doc.numPages,
      text,
      pageStarts,
      hidden,
    };
  } catch (err) {
    if (err instanceof ScanError) throw err;
    throw new ScanError(422, 'UNPARSEABLE', err instanceof Error ? err.message : 'Unable to extract PDF text.');
  } finally {
    await doc.loadingTask.destroy();
  }
}

export async function extractDocument(bytes: Buffer): Promise<ExtractedDocument> {
  const type = detectType(bytes);
  let result: ExtractedDocument;

  if (type === 'text') {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
    result = {
      type: 'text',
      pages: null,
      text,
      pageStarts: [],
      hidden: emptyHidden(),
    };
  } else if (type === 'pdf') {
    result = await extractPdf(bytes);
  } else {
    result = await extractDocx(bytes);
  }

  if (result.text.length > LIMITS.maxChars) {
    throw new ScanError(
      413,
      'TEXT_LIMIT',
      `Extracted text has ${result.text.length} characters, exceeding the limit of ${LIMITS.maxChars}.`,
    );
  }

  return result;
}
