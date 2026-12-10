/**
 * Native text extraction for non-PDF study materials.
 *
 * The plugin used to shell out to Python + MarkItDown for DOCX / PPTX / TXT / MD.
 * That made plain-text uploads fail on machines without the optional Python
 * dependency. This module keeps everything in-process:
 *
 *  - DOCX / PPTX: read the OOXML ZIP, pull the visible text out of the XML
 *  - TXT / MD: decode the bytes with a UTF-8 / GB18030 fallback
 *
 * The output is intentionally plain Markdown-ish text (headings, lists, slide
 * separators). Formatting such as bold/highlight is not reproduced; the
 * Learning Workbench keeps its own highlights and notes on top of the text.
 */
import { inflateRawSync } from "node:zlib";

const ZIP_EOCD = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;

function fail(message) {
  const error = new Error(message);
  error.code = "DOC_TEXT_ERROR";
  return error;
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_match, decimal) => {
      const code = Number.parseInt(decimal, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&");
}

function readZipEntries(buffer) {
  const minEocd = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minEocd; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw fail("无法读取 Office 文件（缺少 ZIP 结束记录）");

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let pointer = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== ZIP_CENTRAL) break;
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const uncompressedSize = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString("utf8", pointer + 46, pointer + 46 + nameLength);
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function readZipEntry(buffer, entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  const local = entry.localOffset;
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== ZIP_LOCAL) {
    throw fail(`Office 文件已损坏（${name} 数据头无效）`);
  }
  const nameLength = buffer.readUInt16LE(local + 26);
  const extraLength = buffer.readUInt16LE(local + 28);
  const dataStart = local + 30 + nameLength + extraLength;
  const data = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    try {
      return inflateRawSync(data);
    } catch {
      throw fail(`Office 文件已损坏（${name} 无法解压）`);
    }
  }
  throw fail(`Office 文件使用了不支持的压缩方式（${entry.method}）`);
}

/* ---------------- Word (.docx) ---------------- */

function extractParagraphText(xml) {
  let text = "";
  const runPattern = /<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g;
  let run;
  while ((run = runPattern.exec(xml)) !== null) {
    const body = run[1];
    const tokenPattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
    let token;
    while ((token = tokenPattern.exec(body)) !== null) {
      if (token[1] !== undefined) text += decodeXmlEntities(token[1]);
      else if (token[0].startsWith("<w:tab")) text += "\t";
      else text += " ";
    }
  }
  return text.replace(/\u0000/g, "");
}

function headingLevelOf(paragraphXml) {
  const style = /<w:pStyle\s+w:val="([^"]+)"/i.exec(paragraphXml);
  if (style) {
    const value = style[1].trim();
    const match = /^heading\s*([1-6])$/i.exec(value) || /^([1-6])$/.exec(value);
    if (match) return Number(match[1]);
  }
  const outline = /<w:outlineLvl\s+w:val="([0-8])"/i.exec(paragraphXml);
  if (outline) return Math.min(6, Number(outline[1]) + 1);
  return 0;
}

function paragraphToMarkdown(paragraphXml) {
  const text = extractParagraphText(paragraphXml).replace(/\s+/g, " ").trim();
  if (!text) return "";
  const level = headingLevelOf(paragraphXml);
  if (level > 0) return `${"#".repeat(level)} ${text}`;
  if (/<w:numPr\b/i.test(paragraphXml)) return `- ${text}`;
  return text;
}

function tableToMarkdown(tableXml) {
  const rows = [];
  const rowPattern = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/gi;
  let rowMatch;
  while ((rowMatch = rowPattern.exec(tableXml)) !== null) {
    const cells = [];
    const cellPattern = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/gi;
    let cellMatch;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      const cellXml = cellMatch[1];
      const paragraphs = [];
      const paragraphPattern = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/gi;
      let paragraphMatch;
      while ((paragraphMatch = paragraphPattern.exec(cellXml)) !== null) {
        const text = extractParagraphText(paragraphMatch[1]).replace(/\s+/g, " ").trim();
        if (text) paragraphs.push(text);
      }
      cells.push(paragraphs.join(" ").replace(/\|/g, "\\|"));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return "";

  const columns = Math.max(...rows.map((row) => row.length));
  const pad = (row) => {
    const copy = row.slice();
    while (copy.length < columns) copy.push("");
    return copy;
  };
  const line = (cells) => `| ${pad(cells).join(" | ")} |`;
  const separator = `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`;
  return [line(rows[0]), separator, ...rows.slice(1).map(line)].join("\n");
}

function docxToMarkdown(buffer) {
  const entries = readZipEntries(buffer);
  const raw = readZipEntry(buffer, entries, "word/document.xml");
  if (!raw) throw fail("这个 DOCX 里没有正文（word/document.xml）");
  const xml = raw.toString("utf8");
  const bodyMatch = /<w:body(?:\s[^>]*)?>([\s\S]*?)<\/w:body>/i.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;

  const blocks = [];
  const tagPattern = /<w:(p|tbl)(?:\s[^>]*)?>/gi;
  let match;
  while ((match = tagPattern.exec(body)) !== null) {
    const tag = match[1].toLowerCase();
    const start = match.index;
    if (tag === "tbl") {
      const close = body.indexOf("</w:tbl>", start);
      if (close < 0) break;
      const table = tableToMarkdown(body.slice(start, close + "</w:tbl>".length));
      if (table) blocks.push(table);
      tagPattern.lastIndex = close + "</w:tbl>".length;
    } else {
      const close = body.indexOf("</w:p>", start);
      if (close < 0) break;
      const paragraph = paragraphToMarkdown(body.slice(start, close + "</w:p>".length));
      if (paragraph) blocks.push(paragraph);
      tagPattern.lastIndex = close + "</w:p>".length;
    }
  }

  return { markdown: blocks.join("\n\n"), pageCount: 0 };
}

/* ---------------- PowerPoint (.pptx) ---------------- */

function pptxToMarkdown(buffer) {
  const entries = readZipEntries(buffer);
  const slides = [];
  for (const name of entries.keys()) {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
    if (match) slides.push({ name, number: Number(match[1]) });
  }
  slides.sort((left, right) => left.number - right.number);
  if (slides.length === 0) throw fail("这个 PPTX 里没有幻灯片");

  const sections = [];
  for (const slide of slides) {
    const raw = readZipEntry(buffer, entries, slide.name);
    if (!raw) continue;
    const xml = raw.toString("utf8");
    const paragraphs = [];
    const paragraphPattern = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/gi;
    let paragraphMatch;
    while ((paragraphMatch = paragraphPattern.exec(xml)) !== null) {
      let text = "";
      const tokenPattern = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br(?:\s[^>]*)?\/>/gi;
      let token;
      while ((token = tokenPattern.exec(paragraphMatch[1])) !== null) {
        if (token[1] !== undefined) text += decodeXmlEntities(token[1]);
        else text += " ";
      }
      text = text.replace(/\s+/g, " ").trim();
      if (text) paragraphs.push(text);
    }
    if (paragraphs.length === 0) {
      const fallback = [];
      const tokenPattern = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi;
      let token;
      while ((token = tokenPattern.exec(xml)) !== null) {
        const text = decodeXmlEntities(token[1]).replace(/\s+/g, " ").trim();
        if (text) fallback.push(text);
      }
      if (fallback.length > 0) paragraphs.push(fallback.join(" "));
    }
    if (paragraphs.length === 0) continue;
    sections.push(`## 幻灯片 ${slide.number}\n\n${paragraphs.join("\n\n")}`);
  }

  return { markdown: sections.join("\n\n"), pageCount: sections.length };
}

/* ---------------- Plain text ---------------- */

function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(buffer.subarray(3));
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(buffer.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      return buffer.toString("latin1");
    }
  }
}

function plainTextToMarkdown(buffer) {
  return { markdown: decodeText(buffer).replace(/\r\n?/g, "\n"), pageCount: 0 };
}

/**
 * Extract a readable Markdown-ish text copy of an uploaded non-PDF file.
 * Pure JS: no Python, no MarkItDown, no network.
 *
 * @param {Buffer} buffer uploaded bytes
 * @param {{ format?: string, ext?: string }} meta
 * @returns {{ markdown: string, pageCount: number }}
 */
export function extractDocumentText(buffer, meta = {}) {
  const format = String(meta.format || "").toLowerCase();
  if (format === "docx") return docxToMarkdown(buffer);
  if (format === "pptx") return pptxToMarkdown(buffer);
  if (format === "txt" || format === "md") return plainTextToMarkdown(buffer);
  throw fail(`不支持的资料格式：${format || meta.ext || "未知"}`);
}
