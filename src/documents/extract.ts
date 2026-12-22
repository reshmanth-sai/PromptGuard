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
    throw new ScanError(415, 'UNSUPPORTED_TYPE', 'DOCX support arrives in Task 7');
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
