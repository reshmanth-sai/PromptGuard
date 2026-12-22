/**
 * Test-only builders for PDF and DOCX fixtures, so tests need no binary files.
 * Not imported by production code.
 */
import JSZip from 'jszip';

export interface PdfText { text: string; size?: number; x?: number; y?: number; white?: boolean; invisible?: boolean }

const pdfEsc = (s: string) => s.replace(/[\\()]/g, (c) => '\\' + c);

/** One line of text as a PDF content-stream snippet (Helvetica, US Letter coordinates). */
export function pdfText(t: PdfText): string {
  const { size = 12, x = 72, y = 720, white = false, invisible = false } = t;
  return `BT ${white ? '1 1 1 rg ' : ''}${invisible ? '3 Tr ' : ''}/F1 ${size} Tf ${x} ${y} Td (${pdfEsc(t.text)}) Tj ET`;
}

/** A grey inline image: small by default, or covering the whole page (a scanned page). */
export function pdfImage(opts: { fullPage?: boolean } = {}): string {
  const cm = opts.fullPage ? '612 0 0 792 0 0' : '100 0 0 100 72 600';
  return `q ${cm} cm BI /W 1 /H 1 /CS /G /BPC 8 /F /AHx ID 80> EI Q`;
}

/** Builds a valid PDF; each page is a list of content-stream snippets. */
export function makePdf(pages: string[][], opts: { title?: string } = {}): Buffer {
  const objs: string[] = [];
  const pageIds: number[] = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let next = 4;
  for (const ops of pages) {
    const content = ops.join('\n');
    const pageId = next++;
    const contentId = next++;
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objs[contentId] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
    pageIds.push(pageId);
  }
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let infoId: number | undefined;
  if (opts.title !== undefined) {
    infoId = next++;
    objs[infoId] = `<< /Title (${pdfEsc(opts.title)}) >>`;
  }

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = Buffer.byteLength(out, 'latin1');
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R${infoId ? ` /Info ${infoId} 0 R` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export interface DocxRun { text: string; vanish?: boolean; color?: string; halfPoints?: number; shade?: string }

export const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const xmlEsc = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Builds a minimal valid .docx; each paragraph is a list of runs. extraParts adds raw zip entries. */
export async function makeDocx(
  paragraphs: DocxRun[][],
  opts: { title?: string; extraParts?: Record<string, string | Buffer> } = {},
): Promise<Buffer> {
  const run = (r: DocxRun) => {
    const props = [
      r.vanish ? '<w:vanish/>' : '',
      r.color ? `<w:color w:val="${r.color}"/>` : '',
      r.shade ? `<w:shd w:val="clear" w:fill="${r.shade}"/>` : '',
      r.halfPoints ? `<w:sz w:val="${r.halfPoints}"/>` : '',
    ].join('');
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(r.text)}</w:t></w:r>`;
  };
  const body = paragraphs.map((p) => `<w:p>${p.map(run).join('')}</w:p>`).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`);
  if (opts.title !== undefined) {
    zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEsc(opts.title)}</dc:title></cp:coreProperties>`);
  }
  for (const [name, content] of Object.entries(opts.extraParts ?? {})) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
