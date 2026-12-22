import JSZip from 'jszip';
import { extractTextItems, getDocumentProxy, getMeta, getResolvedPDFJS, inspectPages } from 'unpdf';

export const LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 50,
  maxChars: 200_000,
  maxUnzippedBytes: 20 * 1024 * 1024,
  chunkSize: 1500,
  chunkOverlap: 200,
  excerptChars: 300,
  filenameChars: 200,
  maxPromptRows: 2000,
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

export function emptyHidden(): HiddenSignals {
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

/** Whether a run sits on a coloured background (its own, its paragraph's or its table cell's), so white text is readable. */
function isShaded(xml: string, runStart: number, rPr: string): boolean {
  const before = xml.slice(0, runStart);
  const enclosing = (tag: string) => {
    const open = Math.max(before.lastIndexOf(`<w:${tag}>`), before.lastIndexOf(`<w:${tag} `));
    if (open < before.lastIndexOf(`</w:${tag}>`)) return '';
    return before.slice(open).match(new RegExp(`<w:${tag}Pr>[\\s\\S]*?</w:${tag}Pr>`))?.[0] ?? '';
  };
  return [rPr, enclosing('p'), enclosing('tc')].some((props) => {
    const fill = props.match(/<w:shd\b[^>]*\bw:fill=["']([0-9a-f]{6})["']/i)?.[1];
    return fill !== undefined && isDark(`#${fill}`);
  });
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

    if (/<w:color\b[^>]*\bw:val=["']ffffff["']/i.test(rPr) && !isShaded(xml, rMatch.index, rPr)) {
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

type TextMatrix = [number, number, number, number, number, number];
type PdfPageProxy = Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>;
type PdfOps = Awaited<ReturnType<typeof getResolvedPDFJS>>['OPS'];

interface PageOperatorScan {
  whiteText: number;
  offPage: number;
  offPageTexts: string[];
}

function isOutsideView(x: number, y: number, view: number[], margin = 0): boolean {
  if (view.length < 4) return false;
  const minX = Math.min(view[0], view[2]);
  const maxX = Math.max(view[0], view[2]);
  const minY = Math.min(view[1], view[3]);
  const maxY = Math.max(view[1], view[3]);
  return x < minX - margin || x > maxX + margin || y < minY - margin || y > maxY + margin;
}

function advanceTextLine(tm: TextMatrix, tx: number, ty: number): void {
  tm[4] += tm[0] * tx + tm[2] * ty;
  tm[5] += tm[1] * tx + tm[3] * ty;
}

interface FilledBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dark: boolean;
}

/** Dark enough for white text to be readable on it. */
function isDark(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 180;
}

/** The page box a PDF.js path fills when it is a plain rectangle; null for any other path. */
function filledRect(args: any, ops: PdfOps, ctm: TextMatrix, fill: string): FilledBox | null {
  const fills = [ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke];
  const path = args?.[1]?.[0];
  // moveTo, three lineTo, close: [0,x,y, 1,x,y, 1,x,y, 1,x,y, 4]
  if (!fills.includes(args?.[0]) || path?.length !== 13) return null;
  const at = (i: number) => {
    const [, , , , x, y] = concatMatrix([1, 0, 0, 1, path[i], path[i + 1]], ctm);
    return [x, y];
  };
  const corners = [at(1), at(4), at(7), at(10)];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
    dark: isDark(fill),
  };
}

/** Returns the matrix that applies `m` first, then `ctm`. */
function concatMatrix(m: number[], ctm: TextMatrix): TextMatrix {
  return [
    m[0] * ctm[0] + m[1] * ctm[2],
    m[0] * ctm[1] + m[1] * ctm[3],
    m[2] * ctm[0] + m[3] * ctm[2],
    m[2] * ctm[1] + m[3] * ctm[3],
    m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
    m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
  ];
}

/** Walks one page's PDF.js operator list to count white text and collect off-page text. */
async function scanPageOperatorList(page: PdfPageProxy, ops: PdfOps): Promise<PageOperatorScan> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const view = page.view;
  const offPageTexts: string[] = [];
  let whiteText = 0;
  let offPage = 0;

  let fill = '#000000';
  let leading = 0;
  // Browser-made PDFs scale and flip the whole page with `cm`, so raw text coordinates look off-page without it.
  let ctm: TextMatrix = [1, 0, 0, 1, 0, 0];
  const stateStack: Array<{ fill: string; leading: number; ctm: TextMatrix }> = [];
  let tm: TextMatrix = [1, 0, 0, 1, 0, 0];
  const boxes: FilledBox[] = [];

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === ops.save || fn === ops.paintFormXObjectBegin || fn === ops.beginAnnotation) {
      stateStack.push({ fill, leading, ctm });
      if (fn === ops.paintFormXObjectBegin && args?.[0]?.length >= 6) {
        ctm = concatMatrix(args[0], ctm);
      }
    } else if (fn === ops.transform && args?.length >= 6) {
      ctm = concatMatrix(args, ctm);
    } else if (fn === ops.restore || fn === ops.paintFormXObjectEnd || fn === ops.endAnnotation) {
      const prev = stateStack.pop();
      if (prev) {
        fill = prev.fill;
        leading = prev.leading;
        ctm = prev.ctm;
      }
    } else if (fn === ops.setFillRGBColor && typeof args?.[0] === 'string') {
      fill = args[0].toLowerCase();
    } else if (fn === ops.constructPath) {
      const box = filledRect(args, ops, ctm, fill);
      if (box) boxes.push(box);
    } else if (fn === ops.beginText) {
      tm = [1, 0, 0, 1, 0, 0];
    } else if (fn === ops.setTextMatrix && args?.[0] && args[0].length >= 6) {
      const m = args[0];
      tm = [m[0], m[1], m[2], m[3], m[4], m[5]];
    } else if (fn === ops.moveText && Array.isArray(args)) {
      advanceTextLine(tm, Number(args[0] ?? 0), Number(args[1] ?? 0));
    } else if (fn === ops.setLeading && Array.isArray(args)) {
      leading = Number(args[0] ?? 0);
    } else if (fn === ops.setLeadingMoveText && Array.isArray(args)) {
      const ty = Number(args[1] ?? 0);
      leading = -ty;
      advanceTextLine(tm, Number(args[0] ?? 0), ty);
    } else if (fn === ops.nextLine) {
      advanceTextLine(tm, 0, -leading);
    } else if (fn === ops.showText) {
      const glyphs: Array<{ unicode?: string } | null> = Array.isArray(args?.[0]) ? args[0] : [];
      const s = glyphs.map((g) => g?.unicode ?? '').join('');
      if (s.trim() === '') continue;

      const [, , , , x, y] = concatMatrix(tm, ctm);
      // The last box painted under the text is its background.
      // shortcut: ignores transparency, clipping and non-rectangles; render the page if white text must be judged exactly.
      const background = boxes.filter((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1).at(-1);
      if (fill === '#ffffff' && !background?.dark) {
        whiteText += 1;
      }
      if (isOutsideView(x, y, view)) {
        // Letter tails (g, p, y) of a line cut by a page break poke out a little: read them, but they are not hidden.
        if (isOutsideView(x, y, view, 4)) offPage += 1;
        offPageTexts.push(s.trim());
      }
    }
  }

  return { whiteText, offPage, offPageTexts };
}

/** Walks each page's PDF.js operator list to detect white fill text and off-page text. */
async function scanPdfOperatorLists(
  doc: Awaited<ReturnType<typeof getDocumentProxy>>,
): Promise<{ whiteText: number; offPage: number; offPageTexts: string[][] }> {
  const { OPS } = await getResolvedPDFJS();
  let whiteText = 0;
  let offPage = 0;
  const offPageTexts: string[][] = [];

  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const pageScan = await scanPageOperatorList(await doc.getPage(pageNumber), OPS);
    whiteText += pageScan.whiteText;
    offPage += pageScan.offPage;
    offPageTexts.push(pageScan.offPageTexts);
  }

  return { whiteText, offPage, offPageTexts };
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
    const opScan = await scanPdfOperatorLists(doc);
    let tinyText = 0;
    const pageTexts: string[] = [];

    for (let i = 0; i < pagesItems.length; i++) {
      const items = pagesItems[i];
      const baseText = items
        .map((item) => {
          if (item.str.trim() !== '' && item.fontSize > 0 && item.fontSize < 1) {
            tinyText += 1;
          }
          return item.str + (item.hasEOL ? '\n' : ' ');
        })
        .join('')
        .trim();
      const extraOffPage = (opScan.offPageTexts[i] ?? []).join('\n');
      const pageText = [baseText, extraOffPage].filter((part) => part !== '').join('\n');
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
    hidden.whiteText = opScan.whiteText;
    hidden.offPage = opScan.offPage;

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
