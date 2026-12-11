/** @jsx h */
/**
 * Learning Workbench — client half.
 *
 * A global page in the Harness Web GUI: courses and PDFs on the left,
 * the PDF reader in the middle, and the AI tutor on the right.
 * All reading, selection and chat state lives in the Host half.
 */
import React from "react";

const h = React.createElement;
const Fragment = React.Fragment;
const API = "/learning-workbench";
const NS = "learningWorkbench";
const PANEL_ID = "learning-workbench";

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((module) => {
      module.GlobalWorkerOptions.workerSrc = API + "/assets/pdf.worker.min.mjs";
      return module;
    });
  }
  return pdfjsPromise;
}

/* ---------------- 基础工具 ---------------- */

async function request(path, options = {}) {
  const response = await fetch(API + "/" + path, {
    cache: "no-store",
    ...options,
    headers: {
      ...(options.body !== undefined && !(options.body instanceof Blob) ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error((data && data.error && data.error.message) || `请求失败（HTTP ${response.status}）`);
    error.code = data && data.error ? data.error.code : "HTTP_ERROR";
    throw error;
  }
  return data;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024 * 1024) return Math.max(1, Math.round(value / 1024)) + " KB";
  return (value / 1024 / 1024).toFixed(1) + " MB";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/* ---------------- 自选配色 ---------------- */

const DEFAULT_ACCENT = "#16a34a";
const THEME_PRESETS = [
  { name: "纯绿", value: "#16a34a" },
  { name: "嫩绿", value: "#22c55e" },
  { name: "森林", value: "#15803d" },
  { name: "青绿", value: "#0d9488" },
  { name: "海蓝", value: "#2563eb" },
  { name: "靛紫", value: "#6d28d9" },
  { name: "暖橙", value: "#ea580c" },
  { name: "玫红", value: "#db2777" },
  { name: "石墨", value: "#475569" },
];

function normalizeHex(value) {
  let text = String(value || "").trim();
  if (!text) return null;
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    text = "#" + text.slice(1).split("").map((character) => character + character).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : null;
}

function hexToHsl(hex) {
  const clean = normalizeHex(hex) || DEFAULT_ACCENT;
  const red = parseInt(clean.slice(1, 3), 16) / 255;
  const green = parseInt(clean.slice(3, 5), 16) / 255;
  const blue = parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  let hue = 0;
  let saturation = 0;
  if (max !== min) {
    const delta = max - min;
    saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    if (max === red) hue = (green - blue) / delta + (green < blue ? 6 : 0);
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
    hue *= 60;
  }
  return { h: hue, s: saturation * 100, l: lightness * 100 };
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const saturation = clamp(s, 0, 100) / 100;
  const lightness = clamp(l, 0, 100) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - chroma / 2;
  let red = 0;
  let green = 0;
  let blue = 0;
  if (hue < 60) { red = chroma; green = x; }
  else if (hue < 120) { red = x; green = chroma; }
  else if (hue < 180) { green = chroma; blue = x; }
  else if (hue < 240) { green = x; blue = chroma; }
  else if (hue < 300) { red = x; blue = chroma; }
  else { red = chroma; blue = x; }
  const toHex = (value) => Math.round((value + m) * 255).toString(16).padStart(2, "0");
  return "#" + toHex(red) + toHex(green) + toHex(blue);
}

function themeFromColor(value) {
  const accent = normalizeHex(value) || DEFAULT_ACCENT;
  const hsl = hexToHsl(accent);
  const accent2 = hslToHex((hsl.h + 22) % 360, Math.min(92, hsl.s + 6), Math.min(70, Math.max(38, hsl.l + 10)));
  return { accent, accent2, accent3: "#f59e0b" };
}

function sumPages(items) {
  return items.map((item) => Number(item) || 0).join(" + ");
}

/* ---------------- 轻量 Markdown 渲染 ---------------- */

/* 把 Markdown 行内标记（**、*、`、链接）去掉，并记录每个字符在原文里的位置 */
function plainProjection(text) {
  const pattern = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let plain = "";
  const map = [];
  let last = 0;
  let match;
  const push = (value, offset) => {
    for (let i = 0; i < value.length; i += 1) {
      plain += value[i];
      map.push(offset + i);
    }
  };
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) push(text.slice(last, match.index), last);
    const token = match[0];
    if (token.startsWith("**")) push(token.slice(2, -2), match.index + 2);
    else if (token.startsWith("*")) push(token.slice(1, -1), match.index + 1);
    else if (token.startsWith("`")) push(token.slice(1, -1), match.index + 1);
    else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link) push(link[1], match.index + 1);
      else push(token, match.index);
    }
    last = match.index + token.length;
  }
  if (last < text.length) push(text.slice(last), last);
  return { plain, map };
}

/* 跨段落的批注：DOM 选中文字会把多个段落用空格连起来，而 markdown 原文里
   段落之间是空行、列表项还带 * / - 前缀。这里把各段落的「纯文字」拼起来找，
   再把命中的区间拆回每个段落，长选区和 Word 文档也能稳定显示高亮/下划线。 */
function buildMarkRanges(blocks, marks) {
  const rangesByBlock = blocks.map(() => []);
  if (!marks || marks.length === 0) return rangesByBlock;

  const annotated = [];
  blocks.forEach((block, index) => {
    if (block && typeof block.text === "string" && block.text) {
      annotated.push({ index, projection: plainProjection(block.text) });
    }
  });
  if (annotated.length === 0) return rangesByBlock;

  let joined = "";
  const inverse = [];
  let lastSpace = true;
  for (const item of annotated) {
    if (!lastSpace) {
      joined += " ";
      inverse.push(null);
      lastSpace = true;
    }
    for (let offset = 0; offset < item.projection.plain.length; offset += 1) {
      const character = item.projection.plain[offset];
      if (/\s/.test(character)) {
        if (!lastSpace) {
          joined += " ";
          inverse.push({ block: item.index, offset });
          lastSpace = true;
        }
      } else {
        joined += character;
        inverse.push({ block: item.index, offset });
        lastSpace = false;
      }
    }
  }

  for (const mark of marks) {
    const snippet = String(mark.text || "").replace(/\s+/g, " ").trim();
    if (snippet.length < 2) continue;
    const found = joined.indexOf(snippet);
    if (found < 0) continue;
    const end = found + snippet.length;

    const groups = [];
    let group = null;
    for (let cursor = found; cursor < end; cursor += 1) {
      const entry = inverse[cursor];
      if (!entry) continue;
      if (!group || group.block !== entry.block) {
        if (group) groups.push(group);
        group = { block: entry.block, start: entry.offset, end: entry.offset + 1 };
      } else {
        group.end = entry.offset + 1;
      }
    }
    if (group) groups.push(group);

    groups.forEach((part, partIndex) => {
      const annotatedBlock = annotated.find((item) => item.index === part.block);
      if (!annotatedBlock) return;
      const map = annotatedBlock.projection.map;
      const start = map[part.start];
      const final = map[part.end - 1];
      const rawEnd = Number.isFinite(final) ? final + 1 : final;
      if (!Number.isFinite(start) || !Number.isFinite(rawEnd)) return;
      const list = rangesByBlock[part.block];
      list.push({
        start,
        end: rawEnd,
        mark,
        showPin: partIndex === groups.length - 1,
      });
    });
  }

  for (const list of rangesByBlock) list.sort((left, right) => left.start - right.start);
  return rangesByBlock;
}

/* 把批注套在一段纯文字上；同一段文字可以同时有高亮和下划线（嵌套显示）。 */
function renderPlainSegment(text, absoluteStart, prefix, ranges, onMarkClick) {
  if (!text) return [];
  const absoluteEnd = absoluteStart + text.length;
  const overlapping = (ranges || [])
    .filter((range) => range.start < absoluteEnd && range.end > absoluteStart);
  if (overlapping.length === 0) return [text];

  const boundaries = new Set([absoluteStart, absoluteEnd]);
  for (const range of overlapping) {
    boundaries.add(Math.max(absoluteStart, range.start));
    boundaries.add(Math.min(absoluteEnd, range.end));
  }
  const points = [...boundaries].sort((left, right) => left - right);
  const nodes = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (to <= from) continue;
    const body = text.slice(from - absoluteStart, to - absoluteStart);
    const active = overlapping
      .filter((range) => range.start <= from && range.end >= to)
      .sort((left, right) => left.start - right.start || left.end - right.end);
    if (active.length === 0) {
      nodes.push(body);
      continue;
    }
    let node = body;
    for (const range of active) {
      const mark = range.mark;
      const key = prefix + "-m" + index + "-" + (mark.id || "x");
      if (mark.type === "underline") {
        node = h("u", { key, className: "lwb-md-ul" }, node);
      } else if (mark.type === "note") {
        node = h("span", { key, className: "lwb-md-note", title: mark.comment || "" }, node);
      } else if (mark.type === "sticky") {
        const pin = range.showPin && to >= Math.min(range.end, absoluteEnd)
          ? h("button", {
              className: "lwb-md-pin",
              title: mark.comment || "查看便签",
              onClick: (event) => {
                event.preventDefault();
                if (onMarkClick) onMarkClick(mark);
              },
            }, h(IconNote, { size: 11 }))
          : null;
        node = h("span", { key, className: "lwb-md-note" }, node, pin);
      } else {
        node = h("mark", { key, className: "lwb-md-hl" }, node);
      }
    }
    nodes.push(node);
  }
  return nodes;
}

function renderInlineWithOffset(text, prefix, ranges, onMarkClick, offset) {
  const nodes = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderPlainSegment(text.slice(lastIndex, match.index), offset + lastIndex, prefix + "-t" + index, ranges, onMarkClick));
    }
    const token = match[0];
    const key = prefix + "-i" + index;
    if (token.startsWith("**")) {
      nodes.push(h("strong", { key }, renderInlineWithOffset(token.slice(2, -2), prefix + "-b" + index, ranges, onMarkClick, offset + match.index + 2)));
    } else if (token.startsWith("*")) {
      nodes.push(h("em", { key }, renderInlineWithOffset(token.slice(1, -1), prefix + "-e" + index, ranges, onMarkClick, offset + match.index + 1)));
    } else if (token.startsWith("`")) {
      nodes.push(h("code", { key }, token.slice(1, -1)));
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        nodes.push(
          h("a", { key, href: linkMatch[2], target: "_blank", rel: "noreferrer" },
            renderInlineWithOffset(linkMatch[1], prefix + "-a" + index, ranges, onMarkClick, offset + match.index + 1),
          ),
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
    index += 1;
  }
  if (lastIndex < text.length) {
    nodes.push(...renderPlainSegment(text.slice(lastIndex), offset + lastIndex, prefix + "-tail", ranges, onMarkClick));
  }
  return nodes;
}

/* 把批注套在文字上：高亮、下划线、带备注的批注、便签图标 */
function renderInline(text, prefix, ranges, onMarkClick) {
  return renderInlineWithOffset(text, prefix, ranges, onMarkClick, 0);
}

function Markdown(props) {
  const source = String(props.text || "");
  const marks = props.marks;
  const onMarkClick = props.onMarkClick;
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }

    // 代码块
    const fence = /^```([A-Za-z0-9+#.-]*)\s*$/.exec(line.trim());
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }

    // 标题
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      index += 1;
      continue;
    }

    // 引用
    if (/^>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push({ kind: "quote", text: quote.join(" ") });
      continue;
    }

    // 表格
    if (/^\s*\|.*\|\s*$/.test(line) && index + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[index + 1])) {
      const splitRow = (row) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());
      const header = splitRow(line);
      index += 2;
      const rows = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        rows.push(splitRow(lines[index]));
        index += 1;
      }
      blocks.push({ kind: "table", header, rows });
      continue;
    }

    // 列表
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      while (index < lines.length) {
        const nextBullet = /^\s*[-*+]\s+(.*)$/.exec(lines[index]);
        const nextOrdered = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index]);
        if (isOrdered ? !nextOrdered : !nextBullet) break;
        blocks.push({ kind: "listItem", ordered: isOrdered, text: isOrdered ? nextOrdered[1] : nextBullet[1] });
        index += 1;
      }
      continue;
    }

    // 段落（连续非空行）
    const paragraph = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() !== "" &&
      !/^```/.test(lines[index].trim()) &&
      !/^(#{1,4})\s+/.test(lines[index]) &&
      !/^>\s?/.test(lines[index]) &&
      !/^\s*[-*+]\s+/.test(lines[index]) &&
      !/^\s*\d+[.)]\s+/.test(lines[index]) &&
      !/^\s*\|.*\|\s*$/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
  }

  const rangesByBlock = buildMarkRanges(blocks, marks);
  const rendered = [];
  let cursor = 0;
  while (cursor < blocks.length) {
    const block = blocks[cursor];
    const key = "b-" + cursor;

    if (block.kind === "listItem") {
      const ordered = block.ordered;
      const items = [];
      while (cursor < blocks.length && blocks[cursor].kind === "listItem" && blocks[cursor].ordered === ordered) {
        const item = blocks[cursor];
        items.push(h("li", { key: "li-" + cursor }, renderInline(item.text, "li-" + cursor, rangesByBlock[cursor], onMarkClick)));
        cursor += 1;
      }
      rendered.push(h(ordered ? "ol" : "ul", { key }, items));
      continue;
    }

    if (block.kind === "code") {
      rendered.push(h("pre", { key }, h("code", null, block.text)));
    } else if (block.kind === "heading") {
      rendered.push(h("h" + block.level, { key }, renderInline(block.text, "h-" + cursor, rangesByBlock[cursor], onMarkClick)));
    } else if (block.kind === "hr") {
      rendered.push(h("hr", { key }));
    } else if (block.kind === "quote") {
      rendered.push(h("blockquote", { key }, renderInline(block.text, "q-" + cursor, rangesByBlock[cursor], onMarkClick)));
    } else if (block.kind === "table") {
      const header = block.header;
      const rows = block.rows;
      rendered.push(
        h(
          "table",
          { key },
          h("thead", null, h("tr", null, header.map((cell, cellIndex) => h("th", { key: cellIndex }, cell)))),
          h(
            "tbody",
            null,
            rows.map((row, rowIndex) =>
              h(
                "tr",
                { key: rowIndex },
                header.map((_, cellIndex) => h("td", { key: cellIndex }, row[cellIndex] || "")),
              ),
            ),
          ),
        ),
      );
    } else {
      rendered.push(h("p", { key }, renderInline(block.text, "p-" + cursor, rangesByBlock[cursor], onMarkClick)));
    }
    cursor += 1;
  }

  return h("div", { className: "lwb-markdown" }, rendered.length ? rendered : h("p", null, source));
}

/* ---------------- 图标 ---------------- */

function IconBook(props) {
  const size = props.size || 18;
  return h(
    "svg",
    { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5V5.5z" }),
    h("path", { d: "M4 20.5A2.5 2.5 0 016.5 18H20" }),
  );
}

function IconPlus(props) {
  return h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", "aria-hidden": true }, h("path", { d: "M12 5v14M5 12h14" }));
}

function IconTrash(props) {
  return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" }));
}

function IconUpload(props) {
  return h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M12 16V4M7 9l5-5 5 5M4 20h16" }));
}

function IconLeft(props) {
  return h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M15 6l-6 6 6 6" }));
}

function IconRight(props) {
  return h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M9 6l6 6-6 6" }));
}

function IconSpark(props) {
  const size = props.size || 16;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" }),
    h("path", { d: "M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2z" }),
  );
}

function IconSend(props) {
  return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M4 12l16-8-5.5 16-3-6.5L4 12z" }));
}

function IconStop(props) {
  return h("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, "aria-hidden": true }, h("rect", { x: 6, y: 6, width: 12, height: 12, rx: 2 }));
}

function IconFile(props) {
  const size = props.size || 14;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M6 3h8l4 4v14H6V3z" }),
    h("path", { d: "M14 3v4h4" }),
  );
}

function IconWarning(props) {
  return h("svg", { width: props.size || 15, height: props.size || 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M12 4l9 16H3L12 4z" }),
    h("path", { d: "M12 10v4M12 17h.01" }),
  );
}

function IconEdit(props) {
  const size = props.size || 14;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M4 20h4l10-10-4-4L4 16v4z" }),
    h("path", { d: "M13.5 6.5l4 4" }),
  );
}

function IconNote(props) {
  const size = props.size || 14;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M5 4h11l3 3v13H5V4z" }),
    h("path", { d: "M8 10h8M8 14h6" }),
  );
}

function IconExternal(props) {
  const size = props.size || 14;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: "M14 4h6v6" }),
    h("path", { d: "M20 4l-9 9" }),
    h("path", { d: "M19 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1h5" }),
  );
}

function IconCheck(props) {
  return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M5 13l4 4L19 7" }));
}

function IconTarget(props) {
  const size = props.size || 15;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    h("circle", { cx: 12, cy: 12, r: 8 }),
    h("circle", { cx: 12, cy: 12, r: 4.2 }),
    h("circle", { cx: 12, cy: 12, r: 1, fill: "currentColor", stroke: "none" }),
  );
}

/* ---------------- 配色选择器 ---------------- */

function ThemePicker(props) {
  const { accent, onChange } = props;
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState(accent);
  const ref = React.useRef(null);

  React.useEffect(() => {
    setText(accent);
  }, [accent]);

  React.useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  function apply(value) {
    const next = normalizeHex(value);
    if (!next) return;
    onChange(next);
    setText(next);
  }

  const theme = themeFromColor(accent);

  return h("div", { className: "lwb-theme", ref },
    h("button", {
      className: "lwb-theme-btn",
      title: "自选配色",
      onClick: () => setOpen((value) => !value),
    },
      h("span", {
        className: "lwb-theme-dot",
        style: { background: "linear-gradient(135deg," + theme.accent + "," + theme.accent2 + ")" },
      }),
      h("span", null, "配色"),
    ),
    open ? h("div", { className: "lwb-theme-pop" },
      h("div", { className: "lwb-theme-pop-head" },
        h("span", { className: "lwb-caption" }, "自选配色"),
        h("button", { className: "lwb-mini-btn", onClick: () => apply(DEFAULT_ACCENT) }, "恢复默认"),
      ),
      h("div", { className: "lwb-theme-grid" },
        THEME_PRESETS.map((preset) => h("button", {
          key: preset.value,
          type: "button",
          title: preset.name,
          className: "lwb-theme-swatch" + (accent === preset.value ? " is-active" : ""),
          style: { background: preset.value },
          onClick: () => apply(preset.value),
        })),
      ),
      h("div", { className: "lwb-theme-custom" },
        h("input", {
          className: "lwb-theme-color",
          type: "color",
          value: theme.accent,
          title: "自定义颜色",
          onChange: (event) => apply(event.target.value),
        }),
        h("input", {
          className: "lwb-input lwb-theme-hex",
          value: text,
          maxLength: 7,
          spellCheck: false,
          placeholder: "#16a34a",
          onChange: (event) => {
            setText(event.target.value);
            const next = normalizeHex(event.target.value);
            if (next) onChange(next);
          },
        }),
      ),
      h("p", { className: "lwb-tiny" }, "颜色保存在本机；换课程或下次打开仍然生效。"),
    ) : null,
  );
}

function IconClose(props) {  return h("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", "aria-hidden": true }, h("path", { d: "M6 6l12 12M18 6L6 18" }));
}

/* 写笔记的小卡片：选中文字后弹出，可填写备注再保存 */
function NoteComposer(props) {
  const { text, page, draft, onDraft, onCancel, onSave, busy, sticky, editing } = props;
  const areaRef = React.useRef(null);
  const canSave = !busy && (!sticky || Boolean(String(draft || "").trim()));
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (areaRef.current) areaRef.current.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, []);
  const caption = sticky ? (editing ? "编辑便签" : "贴便签") : editing ? "编辑笔记" : "记笔记";
  return h("div", { className: "lwb-composer-mask", onMouseDown: (event) => event.stopPropagation() },
    h("div", { className: "lwb-composer-card" },
      h("div", { className: "lwb-composer-head" },
        h("span", { className: "lwb-caption" }, caption + (page ? " · 第 " + page + " 页" : "")),
        h("button", { className: "lwb-icon-btn", title: "关闭", onClick: onCancel }, h(IconClose)),
      ),
      text ? h("div", { className: "lwb-composer-quote" }, text) : null,
      h("textarea", {
        ref: areaRef,
        className: "lwb-textarea lwb-composer-area",
        rows: 4,
        maxLength: 2000,
        placeholder: sticky
          ? "这张便签记什么？例如：这里没听懂 / 考前重点看 / 和上一章的关系"
          : "写下你的理解、疑问或补充说明（可留空，只做高亮）",
        value: draft,
        onChange: (event) => onDraft(event.target.value),
        onKeyDown: (event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSave();
          if (event.key === "Escape") onCancel();
        },
      }),
      h("div", { className: "lwb-composer-actions" },
        h("span", { className: "lwb-tiny" }, sticky ? "贴在页面上，点图标可再看" : "Ctrl+Enter 保存"),
        h("div", { className: "lwb-row" },
          h("button", { className: "lwb-btn", onClick: onCancel }, "取消"),
          h("button", { className: "lwb-btn lwb-btn-primary", disabled: !canSave, onClick: onSave },
            busy ? "保存中…" : sticky ? "保存便签" : editing ? "保存修改" : "保存笔记"),
        ),
      ),
    ),
  );
}

function Spinner(props) {
  return h("span", { className: "lwb-spin", "aria-hidden": true, style: props.style });
}

/* ---------------- 课程与资料 ---------------- */

function Sidebar(props) {
  const {
    courses, documents, courseId, docId, onPickCourse, onCreateCourse, onDeleteCourse,
    onPickDoc, onUpload, onDeleteDoc, uploads, collapsed, onToggle, width, onResizeStart,
    planCard,
  } = props;
  const [adding, setAdding] = React.useState(false);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const fileRef = React.useRef(null);

  const courseDocs = documents.filter((doc) => doc.courseId === courseId);
  const activeCourse = courses.find((course) => course.id === courseId) || null;

  if (collapsed) {
    return h("aside", { className: "lwb-side lwb-side-collapsed" },
      h("button", { className: "lwb-icon-btn", title: "展开课程栏", onClick: onToggle }, h(IconBook, { size: 16 })),
    );
  }

  async function submit() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreateCourse(name.trim());
      setName("");
      setAdding(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return h("aside", { className: "lwb-side", style: { width } },
    h("div", { className: "lwb-side-head" },
      h("span", { className: "lwb-caption" }, "课程"),
      h("div", { className: "lwb-row" },
        h("button", { className: "lwb-icon-btn", title: "新建课程", onClick: () => setAdding((value) => !value) }, h(IconPlus)),
        h("button", { className: "lwb-icon-btn", title: "收起课程栏", onClick: onToggle }, h(IconLeft)),
      ),
    ),

    adding && h("div", { className: "lwb-form" },
      h("input", {
        className: "lwb-input",
        autoFocus: true,
        maxLength: 40,
        placeholder: "课程名称，如：微观经济学",
        value: name,
        onChange: (event) => setName(event.target.value),
        onKeyDown: (event) => {
          if (event.key === "Enter") submit();
          if (event.key === "Escape") setAdding(false);
        },
      }),
      error && h("p", { className: "lwb-error-text" }, error),
      h("div", { className: "lwb-form-actions" },
        h("button", { className: "lwb-btn", onClick: () => setAdding(false) }, "取消"),
        h("button", { className: "lwb-btn lwb-btn-primary", disabled: !name.trim() || busy, onClick: submit }, busy ? "创建中…" : "创建"),
      ),
    ),

    h("div", { className: "lwb-course-list" },
      courses.length === 0 && h("p", { className: "lwb-hint" }, "还没有课程。点击 + 新建第一门课程。"),
      courses.map((course) => {
        const active = course.id === courseId;
        const count = documents.filter((doc) => doc.courseId === course.id).length;
        return h("div", {
          key: course.id,
          className: "lwb-course" + (active ? " is-active" : ""),
          onClick: () => onPickCourse(course.id),
        },
          h("span", { className: "lwb-course-bar", style: { background: course.color } }),
          h("div", { className: "lwb-course-text" },
            h("div", { className: "lwb-course-name" }, course.name),
            h("div", { className: "lwb-course-meta" }, count + " 份资料"),
          ),
          h("button", { className: "lwb-icon-btn lwb-hover-only", title: "删除课程", onClick: (event) => { event.stopPropagation(); onDeleteCourse(course); } }, h(IconTrash)),
        );
      }),
    ),

    planCard || null,

    h("div", { className: "lwb-docs-head" },
      h("span", { className: "lwb-caption" }, activeCourse ? "资料 · " + activeCourse.name : "资料"),
      h("button", { className: "lwb-icon-btn", title: activeCourse ? "上传 PDF" : "先选择课程", disabled: !activeCourse, onClick: () => fileRef.current && fileRef.current.click() }, h(IconUpload)),
    ),
    h("input", {
      ref: fileRef,
      type: "file",
      accept: ".pdf,.docx,.pptx,.txt,.md,.markdown",
      multiple: true,
      className: "lwb-hidden",
      onChange: (event) => {
        const files = Array.from(event.target.files || []);
        if (files.length) onUpload(files);
        event.target.value = "";
      },
    }),

    h("div", { className: "lwb-doc-list" },
      !activeCourse && h("p", { className: "lwb-hint" }, "选择左侧课程以查看资料。"),
      activeCourse && courseDocs.length === 0 && uploads.length === 0 && h("div", { className: "lwb-empty-box" },
        h("p", { className: "lwb-hint" }, "这门课程还没有资料"),
        h("button", { className: "lwb-btn lwb-btn-outline", onClick: () => fileRef.current && fileRef.current.click() }, h(IconUpload), " 上传 PDF"),
        h("p", { className: "lwb-tiny" }, "支持 PDF / DOCX / PPTX / TXT / Markdown。非 PDF 会直接抽取纯文本阅读，无需额外安装 Python。"),
      ),

      uploads.map((item) => h("div", { key: item.key, className: "lwb-upload" },
        h("div", { className: "lwb-row" },
          h(Spinner, { style: { width: 12, height: 12 } }),
          h("span", { className: "lwb-upload-name" }, item.name),
          h("span", { className: "lwb-tiny" }, item.status === "error" ? "失败" : item.progress + "%"),
        ),
        item.status !== "error" && h("div", { className: "lwb-progress" },
          h("div", { className: "lwb-progress-bar", style: { width: item.progress + "%" } }),
        ),
        item.error && h("p", { className: "lwb-error-text" }, item.error),
      )),

      courseDocs.map((doc) => {
        const active = doc.id === docId;
        return h("div", {
          key: doc.id,
          className: "lwb-doc" + (active ? " is-active" : ""),
          onClick: () => onPickDoc(doc),
        },
          h(IconFile, { size: 14 }),
          h("div", { className: "lwb-doc-text" },
            h("div", { className: "lwb-doc-name", title: doc.name }, doc.name),
            h("div", { className: "lwb-doc-meta" },
              (doc.pageCount ? doc.pageCount + (doc.format === "pptx" ? " 张幻灯片 · " : " 页 · ") : "") +
              formatBytes(doc.size) +
              (doc.format === "pdf"
                ? doc.hasText
                  ? " · 已索引"
                  : " · 未索引"
                : " · 已转 Markdown"),
            ),
          ),
          h("button", { className: "lwb-icon-btn lwb-hover-only", title: "删除资料", onClick: (event) => { event.stopPropagation(); onDeleteDoc(doc); } }, h(IconTrash)),
        );
      }),
    ),
    h("div", { className: "lwb-splitter", onPointerDown: onResizeStart, title: "拖动调整宽度" }),
  );
}

/* ---------------- PDF 阅读器 ---------------- */

function itemsToText(items) {
  const pieces = [];
  for (const item of items) {
    if (!item || typeof item.str !== "string" || item.str === "") continue;
    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    const size = Math.hypot(transform[2] || 0, transform[3] || 1) || 10;
    pieces.push({ str: item.str, x: transform[4] || 0, y: transform[5] || 0, size, width: Number(item.width) || 0 });
  }
  if (pieces.length === 0) return "";
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  let group = [];
  let groupY = pieces[0].y;
  const flush = () => {
    if (!group.length) return;
    group.sort((a, b) => a.x - b.x);
    let text = "";
    let prev = null;
    for (const piece of group) {
      if (prev) {
        const gap = piece.x - (prev.x + prev.width);
        if (gap > Math.max(2, piece.size * 0.35)) text += " ";
      }
      text += piece.str;
      prev = piece;
    }
    if (text.trim()) lines.push(text.trim());
    group = [];
  };
  for (const piece of pieces) {
    if (Math.abs(piece.y - groupY) > Math.max(2, piece.size * 0.4)) {
      flush();
      groupY = piece.y;
      group = [piece];
    } else {
      group.push(piece);
    }
  }
  flush();
  return lines.join("\n");
}

function typeLabel(type) {
  if (type === "underline") return "下划线";
  if (type === "note") return "笔记";
  if (type === "sticky") return "便签";
  return "高亮";
}

function Reader(props) {
  const {
    doc, page, zoom, onPageChange, onZoomChange, onSelectionAsk, onSelectionQuote,
    onTextReady, onError, annotations, onCreateAnnotation, onUpdateAnnotation, onOpenNotes,
    onSelectionCard,
  } = props;

  const [pdf, setPdf] = React.useState(null);
  const [numPages, setNumPages] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState(null);
  const [rendering, setRendering] = React.useState(false);
  const [pageSize, setPageSize] = React.useState({ width: 0, height: 0 });
  const [containerWidth, setContainerWidth] = React.useState(0);
  const [selection, setSelection] = React.useState(null);
  const [pageInput, setPageInput] = React.useState("1");
  const [extract, setExtract] = React.useState(null);
  const [reloadToken, setReloadToken] = React.useState(0);
  const [noteTarget, setNoteTarget] = React.useState(null);
  const [noteDraft, setNoteDraft] = React.useState("");
  const [noteBusy, setNoteBusy] = React.useState(false);
  const [stickyMode, setStickyMode] = React.useState(false);

  const scrollRef = React.useRef(null);
  const pageRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const textLayerRef = React.useRef(null);
  const renderTaskRef = React.useRef(null);
  const extractedDocs = React.useRef(new Set());
  const docId = doc ? doc.id : null;

  React.useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  React.useEffect(() => {
    const node = scrollRef.current;
    if (!node) return undefined;
    const observer = new ResizeObserver((entries) => {
      setContainerWidth((entries[0] && entries[0].contentRect.width) || node.clientWidth);
    });
    observer.observe(node);
    setContainerWidth(node.clientWidth);
    return () => observer.disconnect();
  }, [docId]);

  React.useEffect(() => {
    if (!docId) {
      setPdf(null);
      setNumPages(0);
      return undefined;
    }
    let alive = true;
    let task = null;
    setLoading(true);
    setLoadError(null);
    setPdf(null);
    setSelection(null);
    setExtract(doc && doc.hasText ? { done: true, total: doc.pageCount || 0 } : null);
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        if (!alive) return;
        task = pdfjs.getDocument({
          url: API + "/documents/file?id=" + encodeURIComponent(docId),
          isEvalSupported: false,
        });
        const loaded = await task.promise;
        if (!alive) {
          loaded.destroy();
          return;
        }
        setPdf(loaded);
        setNumPages(loaded.numPages);
        setLoading(false);
      } catch (error) {
        if (!alive) return;
        setLoading(false);
        setLoadError(error && error.message ? error.message : String(error));
      }
    })();
    return () => {
      alive = false;
      try {
        if (task) task.destroy();
      } catch {
        /* ignore */
      }
    };
  }, [docId, reloadToken]);

  React.useEffect(() => {
    if (!pdf || !containerWidth) return undefined;
    let cancelled = false;
    (async () => {
      setRendering(true);
      try {
        const current = await pdf.getPage(page);
        const pdfjs = await loadPdfjs();
        if (cancelled) return;
        const base = current.getViewport({ scale: 1 });
        const available = Math.max(240, containerWidth - 64);
        const viewport = current.getViewport({ scale: (available / base.width) * zoom });
        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = Math.floor(viewport.width) + "px";
        canvas.style.height = Math.floor(viewport.height) + "px";
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法初始化 Canvas");
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.clearRect(0, 0, viewport.width, viewport.height);
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            /* ignore */
          }
        }
        const task = current.render({ canvasContext: context, viewport });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;
        setPageSize({ width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
        textLayerDiv.innerHTML = "";
        textLayerDiv.style.width = Math.floor(viewport.width) + "px";
        textLayerDiv.style.height = Math.floor(viewport.height) + "px";
        const layer = new pdfjs.TextLayer({ textContentSource: current.streamTextContent(), container: textLayerDiv, viewport });
        await layer.render();
      } catch (error) {
        if (cancelled) return;
        if (error && error.name === "RenderingCancelledException") return;
        setLoadError(error && error.message ? error.message : String(error));
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          /* ignore */
        }
      }
    };
  }, [pdf, page, zoom, containerWidth]);

  /* 提取全文，交给 Host 做检索 */
  React.useEffect(() => {
    if (!pdf || !docId || doc?.hasText) return undefined;
    if (extractedDocs.current.has(docId)) return undefined;
    extractedDocs.current.add(docId);
    let cancelled = false;
    (async () => {
      const total = pdf.numPages;
      const pages = [];
      setExtract({ done: 0, total });
      for (let number = 1; number <= total; number += 1) {
        if (cancelled) return;
        try {
          const current = await pdf.getPage(number);
          const content = await current.getTextContent();
          const text = itemsToText(content.items || []);
          if (text.trim()) pages.push({ page: number, text });
          current.cleanup();
        } catch {
          /* 单页失败不阻断 */
        }
        if (number % 3 === 0 || number === total) setExtract({ done: number, total });
      }
      if (cancelled) return;
      try {
        await request("documents/text", {
          method: "POST",
          body: JSON.stringify({ id: docId, pageCount: total, pages }),
        });
        setExtract({ done: total, total, saved: true });
        onTextReady(docId, total);
      } catch (error) {
        extractedDocs.current.delete(docId);
        onError("文本索引保存失败：" + error.message);
        setExtract({ done: total, total, saved: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, docId, doc?.hasText, onTextReady, onError]);

  const goPage = (next) => {
    if (!numPages) return;
    onPageChange(clamp(next, 1, numPages));
    setSelection(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const handleMouseUp = () => {
    const active = window.getSelection();
    if (!active || active.isCollapsed || active.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const text = active.toString().replace(/\s+/g, " ").trim();
    if (!text) {
      setSelection(null);
      return;
    }
    const range = active.getRangeAt(0);
    const host = pageRef.current ? pageRef.current.getBoundingClientRect() : null;
    if (!host) return;
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const top = rect.top - host.top;
    const normalized = [];
    for (const piece of rects) {
      if (piece.width < 1 || piece.height < 1) continue;
      const w = Math.min(1, piece.width / host.width);
      const h = Math.min(1, piece.height / host.height);
      const x = Math.max(0, Math.min(1 - w, (piece.left - host.left) / host.width));
      const y = Math.max(0, Math.min(1 - h, (piece.top - host.top) / host.height));
      if (w <= 0 || h <= 0) continue;
      normalized.push({ x, y, w, h });
      if (normalized.length >= 60) break;
    }
    setSelection({
      text: text.slice(0, 3000),
      left: clamp(rect.left - host.left + rect.width / 2, 120, Math.max(120, pageSize.width - 120)),
      top: top < 64 ? top + rect.height + 10 : top - 8,
      below: top < 64,
      rects: normalized,
      page,
    });
  };

  const clearSelection = () => {
    const active = window.getSelection();
    if (active) active.removeAllRanges();
    setSelection(null);
  };

  async function addHighlight(target) {
    if (!target || noteBusy) return;
    setNoteBusy(true);
    try {
      await onCreateAnnotation({
        text: target.text,
        page: target.page || page,
        rects: target.rects || [],
        type: "highlight",
        comment: "",
      });
      clearSelection();
    } catch (error) {
      onError("保存高亮失败：" + (error && error.message ? error.message : String(error)));
    } finally {
      setNoteBusy(false);
    }
  }

  async function addUnderline(target) {
    if (!target || noteBusy) return;
    setNoteBusy(true);
    try {
      await onCreateAnnotation({
        text: target.text,
        page: target.page || page,
        rects: target.rects || [],
        type: "underline",
        color: "#5b7f9e",
        comment: "",
      });
      clearSelection();
    } catch (error) {
      onError("保存下划线失败：" + (error && error.message ? error.message : String(error)));
    } finally {
      setNoteBusy(false);
    }
  }

  /* 便签模式：在页面上点一下，就在那个位置贴一张便签 */
  function handlePageClick(event) {
    if (!stickyMode || noteTarget) return;
    if (event.target && event.target.closest && event.target.closest(".lwb-pin")) return;
    const node = pageRef.current;
    if (!node) return;
    const host = node.getBoundingClientRect();
    if (!host.width || !host.height) return;
    const x = clamp((event.clientX - host.left) / host.width, 0.01, 0.95);
    const y = clamp((event.clientY - host.top) / host.height, 0.01, 0.94);
    setNoteTarget({ text: "", page, rects: [{ x, y, w: 0.022, h: 0.03 }], sticky: true });
    setNoteDraft("");
    setStickyMode(false);
    setSelection(null);
  }

  function openSticky(item) {
    setNoteTarget({ id: item.id, text: item.text || "", page: item.page, rects: item.rects || [], sticky: true });
    setNoteDraft(item.comment || "");
  }

  async function saveNote() {
    if (!noteTarget || noteBusy) return;
    if (noteTarget.sticky && !noteDraft.trim()) return;
    setNoteBusy(true);
    try {
      if (noteTarget.id) {
        await onUpdateAnnotation({ id: noteTarget.id, comment: noteDraft.trim() });
      } else {
        await onCreateAnnotation({
          text: noteTarget.text,
          page: noteTarget.page || page,
          rects: noteTarget.rects || [],
          type: noteTarget.sticky ? "sticky" : noteDraft.trim() ? "note" : "highlight",
          comment: noteDraft.trim(),
        });
      }
      setNoteTarget(null);
      setNoteDraft("");
      clearSelection();
    } catch (error) {
      onError("保存笔记失败：" + (error && error.message ? error.message : String(error)));
    } finally {
      setNoteBusy(false);
    }
  }

  const pageAnnotations = (annotations || []).filter((item) => Number(item.page) === Number(page));

  if (!doc) {
    return h("section", { className: "lwb-reader" },
      h("div", { className: "lwb-empty-page" },
        h("div", { className: "lwb-empty-icon" }, h(IconBook, { size: 26 })),
        h("p", { className: "lwb-empty-title" }, "选择一份资料开始阅读"),
        h("p", { className: "lwb-hint" }, "在左侧创建课程并上传 PDF，选中文字即可向 AI 助教提问。"),
      ),
    );
  }

  const zoomLabel = Math.round(zoom * 100) + "%";

  return h("section", { className: "lwb-reader" },
    h("div", { className: "lwb-toolbar" },
      h("div", { className: "lwb-toolbar-title" },
        h(IconFile, { size: 14 }),
        h("span", { className: "lwb-ellipsis", title: doc.name }, doc.name),
        h("span", { className: "lwb-tiny" }, doc.pageCount ? doc.pageCount + " 页" : ""),
      ),
      h("div", { className: "lwb-toolbar-group" },
        h("button", { className: "lwb-icon-btn", title: "上一页", disabled: page <= 1, onClick: () => goPage(page - 1) }, h(IconLeft)),
        h("input", {
          className: "lwb-page-input",
          value: pageInput,
          onChange: (event) => setPageInput(event.target.value.replace(/[^\d]/g, "")),
          onKeyDown: (event) => {
            if (event.key === "Enter") {
              const value = Number(pageInput);
              if (Number.isFinite(value)) goPage(value);
            }
          },
          "aria-label": "页码",
        }),
        h("span", { className: "lwb-tiny" }, "/ " + (numPages || "—")),
        h("button", { className: "lwb-icon-btn", title: "下一页", disabled: !numPages || page >= numPages, onClick: () => goPage(page + 1) }, h(IconRight)),
      ),
      h("div", { className: "lwb-toolbar-group" },
        h("button", { className: "lwb-icon-btn lwb-zoom-btn", title: "缩小", onClick: () => onZoomChange(clamp(zoom / 1.15, 0.6, 3)) }, "−"),
        h("button", { className: "lwb-icon-btn lwb-zoom-btn", title: "适合宽度", onClick: () => onZoomChange(1) }, zoomLabel),
        h("button", { className: "lwb-icon-btn lwb-zoom-btn", title: "放大", onClick: () => onZoomChange(clamp(zoom * 1.15, 0.6, 3)) }, "+"),
      ),
      h("div", { className: "lwb-toolbar-group" },
        h("button", {
          className: "lwb-icon-btn" + (stickyMode ? " is-active" : ""),
          title: stickyMode ? "便签模式已开启：点页面任意位置" : "贴便签：点一下后在页面任意位置点",
          onClick: () => { setStickyMode((value) => !value); setSelection(null); },
        }, h(IconNote, { size: 14 }), "便签"),
        h("button", {
          className: "lwb-icon-btn lwb-note-btn",
          title: "查看这份资料的笔记与高亮",
          onClick: onOpenNotes,
        },
          h(IconNote, { size: 14 }),
          (annotations || []).length ? h("span", { className: "lwb-note-count" }, String((annotations || []).length)) : null,
        ),
      ),
    ),

    extract && !extract.saved && extract.done < extract.total
      ? h("div", { className: "lwb-extract" }, "正在建立文本索引 " + extract.done + " / " + extract.total + " 页…（完成后 AI 才能检索全文）")
      : null,

    h("div", { ref: scrollRef, className: "lwb-scroll" },
      h("div", { className: "lwb-page-wrap" },
        h("div", {
          ref: pageRef,
          className: "lwb-page" + (stickyMode ? " lwb-page-sticky" : ""),
          style: { width: pageSize.width || 620, height: pageSize.height || 820 },
          onMouseUp: handleMouseUp,
          onClick: handlePageClick,
        },
          h("canvas", { ref: canvasRef, className: "lwb-canvas" }),
          pageAnnotations.map((item) =>
            item.type === "sticky"
              ? (item.rects || []).slice(0, 1).map((rect) =>
                h("button", {
                  key: item.id,
                  className: "lwb-pin",
                  title: item.comment || "便签",
                  style: { left: rect.x * 100 + "%", top: rect.y * 100 + "%" },
                  onClick: (event) => { event.stopPropagation(); openSticky(item); },
                }),
              )
              : (item.rects || []).map((rect, index) =>
                h("div", {
                  key: item.id + "-" + index,
                  className:
                    "lwb-hl" +
                    (item.type === "underline" ? " lwb-hl-underline" : item.type === "note" ? " lwb-hl-note" : ""),
                  title: item.comment || item.text,
                  style: {
                    left: rect.x * 100 + "%",
                    top: rect.y * 100 + "%",
                    width: rect.w * 100 + "%",
                    height: rect.h * 100 + "%",
                    ...(item.type === "underline"
                      ? { background: "transparent", borderBottomColor: item.color || "#5b7f9e" }
                      : { background: item.color || "#e0b95c" }),
                  },
                }),
              ),
          ),
          h("div", { ref: textLayerRef, className: "textLayer" }),
          selection && h("div", {
            className: "lwb-selection-bar",
            style: {
              left: selection.left,
              top: selection.top,
              transform: selection.below ? "translate(-50%, 0)" : "translate(-50%, -100%)",
            },
            onMouseDown: (event) => event.preventDefault(),
          },
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("explain", selection.text); clearSelection(); } }, "解释"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("summarize", selection.text); clearSelection(); } }, "总结"),
            h("button", { className: "lwb-sel-btn", onClick: () => { addHighlight(selection); } }, "高亮"),
            h("button", { className: "lwb-sel-btn", onClick: () => { addUnderline(selection); } }, "下划线"),
            h("button", { className: "lwb-sel-btn", onClick: () => { setNoteTarget({ text: selection.text, page: selection.page || page, rects: selection.rects }); setNoteDraft(""); } }, "笔记"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionCard(selection.text); clearSelection(); } }, "存卡"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionQuote(selection.text); clearSelection(); } }, "提问"),
          ),
        ),
        loading && h("div", { className: "lwb-overlay" }, h(Spinner), " 正在加载 PDF…"),
        loadError && !loading && h("div", { className: "lwb-overlay lwb-overlay-error" },
          h(IconWarning, { size: 18 }),
          h("p", null, "PDF 渲染失败"),
          h("p", { className: "lwb-tiny" }, loadError),
          h("div", { className: "lwb-row" },
            h("button", { className: "lwb-btn lwb-btn-outline", onClick: () => setReloadToken((value) => value + 1) }, "重试"),
            h("button", {
              className: "lwb-btn lwb-btn-outline",
              onClick: () => window.open(API + "/documents/file?id=" + encodeURIComponent(docId), "_blank"),
            }, "打开原始 PDF"),
          ),
        ),
        rendering && h("div", { className: "lwb-rendering" }),
      ),
    ),

    h("div", { className: "lwb-reader-foot" },
      h("span", null, "选中文字可提问、高亮、下划线、记笔记；点「便签」再点页面可贴便签 · ← → 翻页"),
      h("span", null, page + " / " + (numPages || "—")),
    ),

    noteTarget && h(NoteComposer, {
      text: noteTarget.text,
      page: noteTarget.page,
      draft: noteDraft,
      onDraft: setNoteDraft,
      onCancel: () => { setNoteTarget(null); setNoteDraft(""); },
      onSave: saveNote,
      busy: noteBusy,
      sticky: Boolean(noteTarget.sticky),
      editing: Boolean(noteTarget.id),
    }),
  );
}

/* ---------------- 文本阅读（非 PDF） ---------------- */

const FORMAT_LABELS = { pdf: "PDF", docx: "DOCX", pptx: "PPTX", txt: "TXT", md: "Markdown" };

function MarkdownReader(props) {
  const {
    doc, onSelectionAsk, onSelectionQuote, annotations, onCreateAnnotation, onUpdateAnnotation,
    onOpenNotes, onNotify, jump, onSelectionCard,
  } = props;
  const [text, setText] = React.useState("");
  const [savedText, setSavedText] = React.useState("");
  const [phase, setPhase] = React.useState("loading");
  const [error, setError] = React.useState(null);
  const [selection, setSelection] = React.useState(null);
  const [reloadToken, setReloadToken] = React.useState(0);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [noteTarget, setNoteTarget] = React.useState(null);
  const [noteDraft, setNoteDraft] = React.useState("");
  const [noteBusy, setNoteBusy] = React.useState(false);
  const scrollRef = React.useRef(null);
  const contentRef = React.useRef(null);
  const editRef = React.useRef(null);

  React.useEffect(() => {
    let alive = true;
    setPhase("loading");
    setError(null);
    (async () => {
      try {
        const response = await fetch(
          API + "/documents/markdown?id=" + encodeURIComponent(doc.id),
        );
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error((data && data.error && data.error.message) || "HTTP " + response.status);
        }
        const markdown = await response.text();
        if (!alive) return;
        setText(markdown);
        setSavedText(markdown);
        setDraft(markdown);
        setPhase("ready");
      } catch (err) {
        if (!alive) return;
        setPhase("error");
        setError(err && err.message ? err.message : String(err));
      }
    })();
    return () => {
      alive = false;
    };
  }, [doc.id, reloadToken]);

  const handleMouseUp = () => {
    const active = window.getSelection();
    if (!active || active.isCollapsed || active.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const selected = active.toString().replace(/\s+/g, " ").trim();
    if (!selected) {
      setSelection(null);
      return;
    }
    const range = active.getRangeAt(0);
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const host = scrollRef.current ? scrollRef.current.getBoundingClientRect() : null;
    if (!host) return;
    const scrollTop = scrollRef.current ? scrollRef.current.scrollTop : 0;
    setSelection({
      text: selected.slice(0, 3000),
      left: clamp(rect.left - host.left + rect.width / 2, 120, Math.max(120, host.width - 120)),
      top: rect.top - host.top + scrollTop - 8,
    });
  };

  const clearSelection = () => {
    const active = window.getSelection();
    if (active) active.removeAllRanges();
    setSelection(null);
  };

  const dirty = editing ? draft !== savedText : draft !== text;

  async function saveEdits() {
    if (saving) return;
    if (!draft.trim()) {
      onNotify("内容不能为空");
      return;
    }
    setSaving(true);
    try {
      const data = await request("documents/markdown", {
        method: "PUT",
        body: JSON.stringify({ id: doc.id, markdown: draft }),
      });
      setText(draft);
      setSavedText(draft);
      setEditing(false);
      onNotify("已保存（" + (data && data.chars ? data.chars : draft.length) + " 字）");
    } catch (err) {
      onNotify("保存失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  }

  function startEditing() {
    setDraft(text);
    setEditing(true);
    requestAnimationFrame(() => {
      if (editRef.current) editRef.current.focus();
    });
  }

  function appendSection() {
    const next = (draft.replace(/\s+$/, "") || draft) + "\n\n## 我的笔记\n\n";
    setDraft(next);
    requestAnimationFrame(() => {
      const node = editRef.current;
      if (!node) return;
      node.focus();
      node.selectionStart = node.value.length;
      node.selectionEnd = node.value.length;
      node.scrollTop = node.scrollHeight;
    });
  }

  async function createAnnotation(type, comment) {
    return onCreateAnnotation({
      text: selection ? selection.text : "",
      page: 1,
      rects: [],
      type,
      comment: comment || "",
    });
  }

  async function addHighlight() {
    if (!selection || noteBusy) return;
    setNoteBusy(true);
    try {
      await createAnnotation("highlight", "");
      clearSelection();
      onNotify("已高亮选中内容，可在“笔记”里查看");
    } catch (err) {
      onNotify("保存高亮失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setNoteBusy(false);
    }
  }

  async function addUnderline() {
    if (!selection || noteBusy) return;
    setNoteBusy(true);
    try {
      await createAnnotation("underline", "");
      clearSelection();
      onNotify("已给选中内容加下划线，可在“笔记”里查看");
    } catch (err) {
      onNotify("保存下划线失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setNoteBusy(false);
    }
  }

  async function saveNote() {
    if (!noteTarget || noteBusy) return;
    if (noteTarget.sticky && !noteDraft.trim()) return;
    setNoteBusy(true);
    try {
      if (noteTarget.id) {
        await onUpdateAnnotation({ id: noteTarget.id, comment: noteDraft.trim() });
      } else {
        await createAnnotation(
          noteTarget.sticky ? "sticky" : noteDraft.trim() ? "note" : "highlight",
          noteDraft.trim(),
        );
      }
      setNoteTarget(null);
      setNoteDraft("");
      clearSelection();
      onNotify(noteTarget.id ? "便签已更新" : "笔记已保存");
    } catch (err) {
      onNotify("保存笔记失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setNoteBusy(false);
    }
  }

  /* 点正文里的便签图标：查看 / 修改 */
  function openSticky(mark) {
    setNoteTarget({ id: mark.id, text: mark.text, sticky: true });
    setNoteDraft(mark.comment || "");
    setSelection(null);
  }

  function startSticky() {
    if (!selection) {
      onNotify("先选中一段文字，再点「便签」");
      return;
    }
    setNoteTarget({ text: selection.text, sticky: true });
    setNoteDraft("");
  }

  /* 点击笔记条目后，把原文滚到视野中央并闪一下 */
  React.useEffect(() => {
    if (!jump || !jump.text || phase !== "ready" || editing) return;
    const root = contentRef.current;
    if (!root) return;
    const snippet = String(jump.text).replace(/\s+/g, " ").trim().slice(0, 16);
    if (!snippet) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const value = (node.textContent || "").replace(/\s+/g, " ");
      if (value.includes(snippet)) {
        let target = node.parentElement;
        while (target && target !== root && target.childElementCount === 0) target = target.parentElement;
        if (target) {
          target.scrollIntoView({ block: "center", behavior: "smooth" });
          target.classList.add("lwb-jump-flash");
          setTimeout(() => target.classList.remove("lwb-jump-flash"), 1900);
        }
        return;
      }
      node = walker.nextNode();
    }
    if (scrollRef.current) scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    onNotify("这段原文可能已被编辑，只定位到开头");
  }, [jump, phase, editing, onNotify]);

  return h(
    "section",
    { className: "lwb-reader" },
    h(
      "div",
      { className: "lwb-toolbar" },
      h(
        "div",
        { className: "lwb-toolbar-title" },
        h(IconFile, { size: 14 }),
        h("span", { className: "lwb-ellipsis", title: doc.name }, doc.name),
        h("span", { className: "lwb-tiny" }, FORMAT_LABELS[doc.format] || doc.format),
        dirty ? h("span", { className: "lwb-tiny lwb-dirty" }, "· 未保存") : null,
      ),
      h("div", { className: "lwb-toolbar-group" },
        h("span", { className: "lwb-tiny" }, (editing ? draft : text).length + " 字"),
        h("button", {
          className: "lwb-icon-btn",
          title: "先选中文字，再点这里贴一张便签",
          disabled: editing,
          onClick: startSticky,
        }, h(IconNote, { size: 14 }), "便签"),
        h("button", {
          className: "lwb-icon-btn lwb-note-btn",
          title: "查看笔记与高亮",
          onClick: onOpenNotes,
        },
          h(IconNote, { size: 14 }),
          (annotations || []).length ? h("span", { className: "lwb-note-count" }, String((annotations || []).length)) : null,
        ),
        editing
          ? h(Fragment, null,
            h("button", { className: "lwb-btn lwb-btn-outline", title: "在文末追加一节", onClick: appendSection }, "追加"),
            h("button", {
              className: "lwb-btn",
              onClick: () => { setDraft(text); setEditing(false); },
              disabled: saving,
            }, "取消"),
            h("button", { className: "lwb-btn lwb-btn-primary", onClick: saveEdits, disabled: saving }, saving ? "保存中…" : "保存"),
          )
          : h("button", { className: "lwb-btn lwb-btn-outline", title: "编辑这份文本", onClick: startEditing }, h(IconEdit, { size: 13 }), " 编辑"),
      ),
    ),
    h(
      "div",
      { ref: scrollRef, className: "lwb-md-scroll" + (editing ? " lwb-md-editing" : ""), onMouseUp: handleMouseUp },
      phase === "loading"
        ? h("div", { className: "lwb-md-state" }, h(Spinner), h("p", { className: "lwb-hint" }, "正在加载文本…"))
        : null,
      phase === "error"
        ? h(
            "div",
            { className: "lwb-md-state" },
            h(IconWarning, { size: 18 }),
            h("p", { className: "lwb-hint" }, error),
            h("button", { className: "lwb-btn lwb-btn-outline", onClick: () => setReloadToken((value) => value + 1) }, "重试"),
          )
        : null,
      phase === "ready" && editing
        ? h(Fragment, null,
          h("p", { className: "lwb-tiny lwb-editor-hint" }, "编辑的是抽取出的文本副本，不会改动上传的原文件；Ctrl+S 保存。"),
          h("textarea", {
            ref: editRef,
            className: "lwb-md-editor",
            value: draft,
            spellCheck: false,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                saveEdits();
              }
            },
          }),
        )
        : null,
      phase === "ready" && !editing
        ? h(
            "div",
            { ref: contentRef, className: "lwb-md-content lwb-answer" },
            h(Markdown, { text, marks: annotations, onMarkClick: openSticky }),
          )
        : null,
      selection && !editing
        ? h(
            "div",
            {
              className: "lwb-selection-bar",
              style: { left: selection.left, top: selection.top, transform: "translate(-50%, -100%)" },
              onMouseDown: (event) => event.preventDefault(),
            },
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("explain", selection.text); clearSelection(); } }, "解释"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("summarize", selection.text); clearSelection(); } }, "总结"),
            h("button", { className: "lwb-sel-btn", onClick: addHighlight }, "高亮"),
            h("button", { className: "lwb-sel-btn", onClick: addUnderline }, "下划线"),
            h("button", { className: "lwb-sel-btn", onClick: () => { setNoteTarget({ text: selection.text }); setNoteDraft(""); } }, "笔记"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionCard(selection.text); clearSelection(); } }, "存卡"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionQuote(selection.text); clearSelection(); } }, "提问"),
          )
        : null,
    ),
    h(
      "div",
      { className: "lwb-reader-foot" },
      h("span", null, editing ? "编辑模式 · 保存后 AI 会读到最新内容" : "文本阅读 · 选中文字可提问、高亮、下划线、记笔记；选中后点「便签」可贴便签"),
      h("span", null, FORMAT_LABELS[doc.format] || doc.format),
    ),

    noteTarget ? h(NoteComposer, {
      text: noteTarget.text,
      page: null,
      draft: noteDraft,
      onDraft: setNoteDraft,
      onCancel: () => { setNoteTarget(null); setNoteDraft(""); },
      onSave: saveNote,
      busy: noteBusy,
      sticky: Boolean(noteTarget.sticky),
      editing: Boolean(noteTarget.id),
    }) : null,
  );
}

/* ---------------- AI 助教 ---------------- */

const QUICK_PROMPTS = [  { label: "总结本页", question: "请总结当前页面的主要内容，列出关键结论。", intent: "summarize" },
  { label: "举例说明", question: "请用具体、贴近生活的例子说明当前页面的核心概念。", intent: "example" },
  { label: "知识串联", question: "请把当前页面的知识点与本课程其他章节的内容联系起来，说明它们的关联和区别。", intent: "relate" },
  { label: "考考我", question: "请根据当前页面内容出一道题考我，先只给题目，不要给答案。", intent: "quiz" },
];

const INTENT_QUESTIONS = {
  explain: "请解释我选中的这段内容：先给出一句话定义，再说明它的作用、适用条件和常见误区。",
  summarize: "请总结我选中的这段内容的核心意思，并说明它在当前页面中的作用。",
  example: "请用一个具体、贴近生活的例子说明我选中的这段内容。",
};

const MODE_OPTIONS = [
  { value: "strict", label: "只用资料", hint: "只在课程资料里找依据，找不到就直说没有" },
  { value: "mixed", label: "资料+补充", hint: "优先用资料，覆盖不到的地方用专业知识补充并标注" },
  { value: "free", label: "自由讲解", hint: "不依赖资料，像老师一样把知识点讲透" },
];

const FREE_PROMPTS = [
  { label: "讲核心概念", question: "帮我梳理这门课目前最核心的几个概念，并说明它们之间的关系。", intent: "relate" },
  { label: "举个例子", question: "用具体、贴近生活的例子讲清楚这门课的重点概念。", intent: "example" },
  { label: "出题考我", question: "根据这门课的知识点出一道题考我，先只给题目，不要给答案。", intent: "quiz" },
];

function ChatPanel(props) {
  const {
    messages, streaming, streamText, chatError, doc, page, model,
    quote, onClearQuote, onSend, onStop, onClearChat, onQuick, onOpenKeyHelp,
    onSaveAnswer, onSaveCard, onJumpPage, onOpenCompanion,
    width, onResizeStart, collapsed, onToggle, mode, onModeChange, scope, onScopeChange,
    tab, onTabChange, dueCount,
  } = props;

  const [draft, setDraft] = React.useState("");
  const scrollRef = React.useRef(null);
  const bottomRef = React.useRef(null);
  const textareaRef = React.useRef(null);
  const stick = React.useRef(true);

  React.useEffect(() => {
    if (quote) {
      requestAnimationFrame(() => {
        if (textareaRef.current) textareaRef.current.focus();
      });
    }
  }, [quote]);

  React.useEffect(() => {
    if (stick.current && bottomRef.current) bottomRef.current.scrollIntoView({ block: "end" });
  }, [messages, streamText, streaming]);

  if (collapsed) {
    return h("aside", { className: "lwb-chat lwb-chat-collapsed" },
      h("button", { className: "lwb-icon-btn", title: "展开 AI 助教", onClick: onToggle }, h(IconSpark, { size: 16 })),
    );
  }

  const hasDoc = Boolean(doc);
  const quickList = hasDoc ? QUICK_PROMPTS : FREE_PROMPTS;
  const modeInfo = MODE_OPTIONS.find((item) => item.value === mode) || MODE_OPTIONS[1];

  function submit() {
    const text = draft.trim();
    if (!text || streaming) return;
    onSend(text, "ask");
    setDraft("");
    stick.current = true;
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    });
  }

  return h("aside", { className: "lwb-chat", style: { width } },
    h("div", { className: "lwb-chat-head" },
      h("div", { className: "lwb-chat-title" },
        h("span", { className: "lwb-chat-mark" }, h(IconSpark, { size: 14 })),
        h("div", null,
          h("div", { className: "lwb-chat-name" }, "AI 助教"),
          h("div", { className: "lwb-tiny" }, model ? "模型：" + model : "复用 Harness 默认模型"),
        ),
      ),
      h("div", { className: "lwb-row" },
        h("button", {
          className: "lwb-icon-btn",
          title: "掌握情况与今日复习",
          onClick: () => onTabChange("cards"),
        },
          h(IconNote, { size: 14 }),
          dueCount ? h("span", { className: "lwb-note-count" }, String(dueCount)) : null,
        ),
        h("button", {
          className: "lwb-icon-btn",
          title: "打开旁注页：只做存卡和测验，可以和 WPS 并排",
          onClick: onOpenCompanion,
        }, h(IconExternal, { size: 14 })),
        h("button", {
          className: "lwb-icon-btn",
          title: "清空当前资料的对话",
          disabled: messages.length === 0 || streaming,
          onClick: () => {
            if (window.confirm("清空当前资料的对话记录？此操作不可恢复。")) onClearChat();
          },
        }, h(IconTrash)),
        h("button", { className: "lwb-icon-btn", title: "收起 AI 助教", onClick: onToggle }, h(IconRight)),
      ),
    ),

    h("div", {
      ref: scrollRef,
      className: "lwb-chat-scroll",
      onScroll: (event) => {
        const node = event.currentTarget;
        stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
      },
    },
      messages.length === 0 && !streaming
        ? h("div", { className: "lwb-chat-empty" },
          h("div", { className: "lwb-empty-icon" }, h(IconSpark, { size: 22 })),
          h("p", { className: "lwb-empty-title" }, hasDoc ? "围绕当前资料提问" : "直接问我，不用先传资料"),
          h("p", { className: "lwb-hint" },
            mode === "strict"
              ? "当前是「只用资料」：只从课程资料里找依据，找不到就直说没有。"
              : mode === "free"
                ? "当前是「自由讲解」：不要求有资料；打开资料时会优先引用原文。"
                : "当前是「资料+补充」：优先用你的资料回答并标页码，覆盖不到的地方会用专业知识补充并标注。",
          ),
          h("div", { className: "lwb-quick" },
            quickList.map((item) => h("button", {
              key: item.intent,
              className: "lwb-quick-btn",
              onClick: () => onQuick(item.question, item.intent),
            }, item.label)),
          ),
        )
        : null,

      h("div", { className: "lwb-messages" },
        messages.map((message) => {
          if (message.role === "user") {
            return h("div", { key: message.id, className: "lwb-msg lwb-msg-user" },
              message.selectedText
                ? h("div", { className: "lwb-quote" },
                  h("span", { className: "lwb-tiny" }, "引用" + (message.page ? "第 " + message.page + " 页" : "")),
                  h("span", { className: "lwb-quote-text" }, message.selectedText),
                )
                : null,
              h("div", { className: "lwb-bubble" }, message.content),
            );
          }
          const citedPages = (() => {
            const found = String(message.content || "").match(/第\s*(\d+)\s*页/g) || [];
            const unique = new Set();
            for (const token of found) {
              const number = Number(String(token).replace(/\D/g, ""));
              if (Number.isFinite(number) && number >= 1) unique.add(number);
            }
            return [...unique].slice(0, 5);
          })();
          const jumpable = doc && doc.format === "pdf" && citedPages.length > 0;
          return h("div", { key: message.id, className: "lwb-msg lwb-msg-assistant" },
            h("div", { className: "lwb-assistant-mark" }, h(IconSpark, { size: 12 })),
            h("div", { className: "lwb-answer" },
              h(Markdown, { text: message.content }),
              message.interrupted ? h("p", { className: "lwb-tiny" }, "（此回答被中断，内容可能不完整）") : null,
              jumpable
                ? h("div", { className: "lwb-cite-row" },
                  h("span", { className: "lwb-tiny" }, "跳回原文："),
                  citedPages.map((number) => h("button", {
                    key: number,
                    className: "lwb-cite-btn",
                    title: "翻到第 " + number + " 页",
                    onClick: () => onJumpPage(number),
                  }, "第 " + number + " 页")),
                )
                : null,
              String(message.content || "").trim().length > 24
                ? h("div", { className: "lwb-answer-actions" },
                  h("button", {
                    className: "lwb-mini-btn",
                    title: "把这条回答存成一张知识卡，进入掌握清单",
                    onClick: () => onSaveCard(message),
                  }, "＋ 存为知识卡"),
                  h("button", {
                    className: "lwb-mini-btn",
                    title: "把这条回答存进本资料的笔记",
                    onClick: () => onSaveAnswer(message),
                  }, "存为笔记"),
                )
                : null,
            ),
          );
        }),

        streaming
          ? h("div", { className: "lwb-msg lwb-msg-assistant" },
            h("div", { className: "lwb-assistant-mark" }, h(IconSpark, { size: 12 })),
            h("div", { className: "lwb-answer" },
              streamText
                ? h(Fragment, null,
                  h(Markdown, { text: streamText }),
                  h("span", { className: "lwb-caret" }),
                )
                : h("span", { className: "lwb-tiny" }, mode === "free" ? "正在思考…" : "正在检索课程资料并思考…"),
            ),
          )
          : null,

        chatError && h("div", { className: "lwb-chat-error" },
          h(IconWarning, { size: 14 }),
          h("div", null,
            h("p", null, chatError.message),
            chatError.code === "NO_LLM" ? h("button", { className: "lwb-btn lwb-btn-outline", onClick: onOpenKeyHelp }, "了解如何配置模型") : null,
          ),
        ),
        h("div", { ref: bottomRef }),
      ),
    ),

    h("div", { className: "lwb-composer" },
      h("div", { className: "lwb-modes", title: modeInfo.hint },
        MODE_OPTIONS.map((item) => h("button", {
          key: item.value,
          className: "lwb-mode" + (mode === item.value ? " is-active" : ""),
          title: item.hint,
          onClick: () => onModeChange(item.value),
        }, item.label)),
        h("span", { className: "lwb-mode-sep" }),
        h("button", {
          className: "lwb-mode" + (scope === "document" ? " is-active" : ""),
          title: scope === "document"
            ? "当前把整份资料的文字都交给 AI（长文档会按页抽样），适合串联知识点；点一下回到只看当前页"
            : "现在只带当前页和前后页；点一下让 AI 读整份资料，串联知识点更准，但更慢",
          disabled: !hasDoc,
          onClick: () => onScopeChange(scope === "document" ? "page" : "document"),
        }, "整本资料"),
      ),
      h("div", { className: "lwb-context" },
        hasDoc ? h("span", { className: "lwb-ellipsis", title: doc.name }, "《" + doc.name + "》") : h("span", null, "未打开资料"),
        hasDoc ? h("span", null, doc.format !== "pdf" ? "文本阅读" : "第 " + page + " 页") : null,
      ),
      quote
        ? h("div", { className: "lwb-quote lwb-quote-draft" },
          h("div", { className: "lwb-quote-text" }, quote),
          h("button", { className: "lwb-icon-btn", title: "移除引用", onClick: onClearQuote }, "×"),
        )
        : null,
      h("div", { className: "lwb-input-box" },
        h("textarea", {
          ref: textareaRef,
          className: "lwb-textarea",
          rows: 1,
          maxLength: 4000,
          placeholder: (hasDoc ? "针对当前资料提问" : mode === "strict" ? "先打开资料，或切到「资料+补充」直接问" : "想问什么都可以") + "，Enter 发送，Shift+Enter 换行",
          value: draft,
          onChange: (event) => {
            setDraft(event.target.value);
            const node = event.target;
            node.style.height = "auto";
            node.style.height = Math.min(160, node.scrollHeight) + "px";
          },
          onKeyDown: (event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          },
        }),
        h("div", { className: "lwb-input-actions" },
          h("div", { className: "lwb-quick-inline" },
            quickList.slice(0, 3).map((item) => h("button", {
              key: item.intent,
              className: "lwb-chip",
              onClick: () => onQuick(item.question, item.intent),
            }, item.label)),
          ),
          streaming
            ? h("button", { className: "lwb-btn lwb-btn-outline lwb-send", onClick: onStop }, h(IconStop), " 停止")
            : h("button", { className: "lwb-btn lwb-btn-primary lwb-send", title: "发送（Enter）", disabled: !draft.trim(), onClick: submit }, h(IconSend)),
        ),
      ),
    ),
    h("div", { className: "lwb-resize-hit", onPointerDown: onResizeStart, title: "拖动调整宽度" }),
  );
}

/* ---------------- 笔记抽屉 ---------------- */

function NotesDrawer(props) {
  const {
    doc, annotations, notes, onJump, onDelete, onDeleteNote, onCardFromNote, onCardFromAnnotation,
    onClose, onRefresh, onSummarize, summarizing,
  } = props;
  const isPdf = Boolean(doc && doc.format === "pdf");
  const list = (annotations || [])
    .slice()
    .sort((a, b) => Number(a.page) - Number(b.page) || String(a.createdAt).localeCompare(String(b.createdAt)));
  const noteList = (notes || [])
    .slice()
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const total = list.length + noteList.length;
  const sourceLabel = (note) => {
    if (note.source === "summary") return "章节笔记 · AI 汇总";
    if (note.source === "ai") return "AI 回答" + (note.page ? " · 第 " + note.page + " 页" : "");
    return "我的笔记" + (note.page ? " · 第 " + note.page + " 页" : "");
  };
  return h("div", { className: "lwb-notes" },
    h("div", { className: "lwb-notes-head" },
      h("span", { className: "lwb-caption" }, "笔记 " + total + " · 高亮批注 " + list.length),
      h("div", { className: "lwb-row" },
        h("button", { className: "lwb-icon-btn", title: "刷新", onClick: onRefresh }, "刷新"),
        h("button", { className: "lwb-icon-btn", title: "关闭", onClick: onClose }, h(IconClose)),
      ),
    ),
    h("div", { className: "lwb-notes-tools" },
      h("button", {
        className: "lwb-mini-btn",
        title: "把这份资料里的批注和笔记整理成一份章节笔记",
        disabled: summarizing || list.length + noteList.length === 0,
        onClick: onSummarize,
      }, summarizing ? h(Fragment, null, h(Spinner, { style: { marginRight: 4 } }), "汇总中…") : "汇总成章节笔记"),
    ),
    h("div", { className: "lwb-notes-list" },
      noteList.length > 0
        ? h("div", { className: "lwb-notes-section" },
          h("span", { className: "lwb-caption" }, "我的笔记"),
          noteList.map((note) => h("div", { key: note.id, className: "lwb-note-card" },
            h("div", { className: "lwb-note-card-head" },
              h("span", { className: "lwb-ellipsis", title: note.title }, note.title),
              h("div", { className: "lwb-row" },
                h("span", null, sourceLabel(note)),
                h("button", { className: "lwb-mini-btn", title: "把这条笔记变成一张知识卡", onClick: () => onCardFromNote(note) }, "存卡"),
                h("button", { className: "lwb-icon-btn", title: "删除这条笔记", onClick: () => onDeleteNote(note) }, h(IconTrash)),
              ),
            ),
            h("div", { className: "lwb-note-card-body lwb-answer" }, h(Markdown, { text: note.content })),
          )),
        )
        : null,
      h("div", { className: "lwb-notes-section" },
        h("span", { className: "lwb-caption" }, "高亮与批注"),
        list.length === 0
          ? h("p", { className: "lwb-hint" }, isPdf
            ? "在页面上选中文字，点「高亮」或「下划线」，或用「笔记」写一句；点「便签」还能在页面任意位置贴便签。"
            : "选中文字，点「高亮」「下划线」或「笔记」，记录会出现在这里。")
          : list.map((item) => h("div", { key: item.id, className: "lwb-note-item" },
            h("div", { className: "lwb-note-meta" },
              h("span", null, (isPdf ? "第 " + item.page + " 页" : "摘录") + " · " + typeLabel(item.type)),
              h("div", { className: "lwb-row" },
                h("button", { className: "lwb-mini-btn", title: "把这段批注存成知识卡", onClick: () => onCardFromAnnotation(item) }, "存卡"),
                h("button", { className: "lwb-mini-btn", title: "定位原文", onClick: () => onJump(item) }, "定位"),
                h("button", { className: "lwb-icon-btn", title: "删除", onClick: () => onDelete(item) }, h(IconTrash)),
              ),
            ),
            item.text ? h("div", { className: "lwb-note-text" }, item.text) : null,
            item.comment ? h("div", { className: "lwb-note-comment" }, item.comment) : null,
          )),
      ),
    ),
  );
}

/* ---------------- 掌握情况与测验 ---------------- */

const CARD_LEVELS = {
  new: { label: "未学", color: "#8b8b8b" },
  learning: { label: "在学", color: "#5b7f9e" },
  familiar: { label: "熟悉", color: "#6f8f7a" },
  mastered: { label: "掌握", color: "#3f7a52" },
  weak: { label: "薄弱", color: "#c05c4a" },
};

function dueLabel(card) {
  if (!card.due) {
    const at = Date.parse(card.dueAt || "");
    if (!Number.isFinite(at)) return "待复习";
    const days = Math.max(1, Math.round((at - Date.now()) / 86400000));
    return days + " 天后复习";
  }
  return "今天该复习";
}

function CardItem(props) {
  const { card, onQuiz, onDelete, onUpdate, busy } = props;
  const [editing, setEditing] = React.useState(false);
  const [front, setFront] = React.useState(card.front);
  const [back, setBack] = React.useState(card.back);
  React.useEffect(() => {
    setFront(card.front);
    setBack(card.back);
  }, [card.id, card.front, card.back]);
  const level = CARD_LEVELS[card.level] || CARD_LEVELS.new;

  return h("div", { className: "lwb-card" + (editing ? " is-editing" : "") },
    h("div", { className: "lwb-card-head" },
      h("span", { className: "lwb-card-badge", style: { color: level.color, borderColor: level.color } },
        level.label,
        card.lapses ? " · 错 " + card.lapses : "",
      ),
      h("span", { className: "lwb-tiny" }, dueLabel(card)),
    ),
    editing
      ? h(Fragment, null,
        h("input", {
          className: "lwb-input",
          value: front,
          maxLength: 300,
          placeholder: "卡片正面：概念或问题",
          onChange: (event) => setFront(event.target.value),
        }),
        h("textarea", {
          className: "lwb-textarea lwb-card-edit",
          value: back,
          rows: 4,
          maxLength: 4000,
          onChange: (event) => setBack(event.target.value),
        }),
        h("div", { className: "lwb-row lwb-card-actions" },
          h("button", { className: "lwb-btn", onClick: () => { setEditing(false); setFront(card.front); setBack(card.back); } }, "取消"),
          h("button", {
            className: "lwb-btn lwb-btn-primary",
            disabled: !back.trim(),
            onClick: () => { onUpdate(card, { front: front.trim(), back: back.trim() }); setEditing(false); },
          }, "保存"),
        ),
      )
      : h(Fragment, null,
        h("div", { className: "lwb-card-front" }, card.front || "（无标题）"),
        h("div", { className: "lwb-card-back" }, card.back),
        h("div", { className: "lwb-row lwb-card-actions" },
          h("button", { className: "lwb-mini-btn", disabled: busy, onClick: () => onQuiz(card) }, "测一测"),
          h("button", { className: "lwb-mini-btn", onClick: () => setEditing(true) }, "编辑"),
          h("button", { className: "lwb-icon-btn", title: "删除这张卡", onClick: () => onDelete(card) }, h(IconTrash)),
        ),
      ),
  );
}

function QuizView(props) {
  const { quiz, onAnswer, onSubmit, onSelfGrade, onClose, onNext } = props;
  const card = quiz.card;
  if (!card) return null;
  const score = quiz.result ? quiz.result.score : null;
  return h("div", { className: "lwb-quiz" },
    h("div", { className: "lwb-quiz-head" },
      h("span", { className: "lwb-caption" }, quiz.phase === "done" ? "小测结果" : "小测中"),
      h("button", { className: "lwb-icon-btn", title: "退出小测", onClick: onClose }, h(IconClose)),
    ),
    h("div", { className: "lwb-quiz-front" }, card.front),
    quiz.phase === "loading"
      ? h("p", { className: "lwb-hint" }, h(Spinner), " 正在出题…")
      : null,
    quiz.phase !== "done" && quiz.question
      ? h(Fragment, null,
        h("div", { className: "lwb-quiz-question" }, quiz.question),
        h("textarea", {
          className: "lwb-textarea lwb-quiz-answer",
          rows: 4,
          maxLength: 4000,
          placeholder: "用你自己的话回答（答不上来就直接写不会，也是一种诚实）",
          value: quiz.answer || "",
          onChange: (event) => onAnswer(event.target.value),
          onKeyDown: (event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSubmit();
          },
        }),
        quiz.error ? h("p", { className: "lwb-error-text" }, quiz.error) : null,
        h("div", { className: "lwb-row lwb-quiz-actions" },
          h("button", { className: "lwb-btn lwb-btn-primary", disabled: quiz.busy || !(quiz.answer || "").trim(), onClick: onSubmit }, quiz.busy ? "判分中…" : "提交给 AI 判分"),
        ),
        h("div", { className: "lwb-quiz-self" },
          h("span", { className: "lwb-tiny" }, "或者自评："),
          [0, 1, 2, 3].map((grade) => h("button", {
            key: grade,
            className: "lwb-mini-btn",
            onClick: () => onSelfGrade(card, grade),
          }, ["完全不会", "有印象", "基本会", "很熟"][grade])),
        ),
      )
      : null,
    quiz.phase === "done" && quiz.result
      ? h("div", { className: "lwb-quiz-result" },
        h("div", { className: "lwb-quiz-score" + (score >= 2 ? " is-good" : " is-bad") },
          ["还不对", "有误解", "基本正确", "理解得不错"][score] || "已记录"),
        quiz.result.feedback && quiz.result.feedback.reason
          ? h("p", { className: "lwb-quiz-reason" }, quiz.result.feedback.reason)
          : null,
        quiz.result.feedback && quiz.result.feedback.advice
          ? h("p", { className: "lwb-hint" }, "建议：" + quiz.result.feedback.advice)
          : null,
        h("div", { className: "lwb-row lwb-quiz-actions" },
          h("button", { className: "lwb-btn lwb-btn-outline", onClick: onClose }, "结束"),
          h("button", { className: "lwb-btn lwb-btn-primary", onClick: onNext }, "下一张"),
        ),
      )
      : null,
  );
}

function CardsPanel(props) {
  const {
    cards, summary, filter, onFilter, quiz, busy,
    onQuiz, onSelfGrade, onDelete, onUpdate, onAnswer, onSubmit, onNext, onCloseQuiz,
    onStartReview, width, onResizeStart, collapsed, onToggle, onSwitchChat,
  } = props;

  if (collapsed) {
    return h("aside", { className: "lwb-chat lwb-chat-collapsed" },
      h("button", { className: "lwb-icon-btn", title: "展开掌握情况", onClick: onToggle }, h(IconNote, { size: 16 })),
    );
  }

  const visible = (cards || []).filter((card) => {
    if (filter === "due") return card.due;
    if (filter === "weak") return card.level === "weak";
    return true;
  });

  return h("aside", { className: "lwb-chat", style: { width } },
    h("div", { className: "lwb-chat-head" },
      h("div", { className: "lwb-chat-title" },
        h("span", { className: "lwb-chat-mark" }, h(IconNote, { size: 14 })),
        h("div", null,
          h("div", { className: "lwb-chat-name" }, "掌握情况"),
          h("div", { className: "lwb-tiny" },
            "共 " + summary.total + " 张 · 待复习 " + summary.due + " · 薄弱 " + summary.weak),
        ),
      ),
      h("div", { className: "lwb-row" },
        h("button", { className: "lwb-icon-btn", title: "回到讲解", onClick: onSwitchChat }, h(IconSpark, { size: 14 })),
        h("button", { className: "lwb-icon-btn", title: "收起", onClick: onToggle }, h(IconRight)),
      ),
    ),

    h("div", { className: "lwb-card-filters" },
      [
        { key: "all", label: "全部 " + summary.total },
        { key: "due", label: "待复习 " + summary.due },
        { key: "weak", label: "薄弱 " + summary.weak },
      ].map((item) => h("button", {
        key: item.key,
        className: "lwb-mode" + (filter === item.key ? " is-active" : ""),
        onClick: () => onFilter(item.key),
      }, item.label)),
      h("button", {
        className: "lwb-mini-btn lwb-review-start",
        disabled: !(summary.due || summary.weak),
        title: "从待复习和薄弱的卡片开始小测",
        onClick: onStartReview,
      }, "开始复习"),
    ),

    h("div", { className: "lwb-cards-scroll" },
      quiz
        ? h(QuizView, {
          quiz,
          onAnswer,
          onSubmit,
          onSelfGrade,
          onClose: onCloseQuiz,
          onNext,
        })
        : null,

      !quiz && visible.length === 0
        ? h("div", { className: "lwb-chat-empty" },
          h("div", { className: "lwb-empty-icon" }, h(IconNote, { size: 22 })),
          h("p", { className: "lwb-empty-title" }, filter === "all" ? "还没有知识卡" : "这里暂时是空的"),
          h("p", { className: "lwb-hint" }, "阅读时选中文字点「存卡」，或把 AI 回答「存为知识卡」，它们就会出现在这里，并记录你的掌握程度。"),
        )
        : null,

      !quiz && visible.map((card) => h(CardItem, {
        key: card.id,
        card,
        busy,
        onQuiz,
        onDelete,
        onUpdate,
      })),
    ),

    h("div", { className: "lwb-resize-hit", onPointerDown: onResizeStart, title: "拖动调整宽度" }),
  );
}

/* ---------------- 学习计划 ---------------- */

const PLAN_LEVEL_OPTIONS = [
  { value: "pass", label: "及格过关" },
  { value: "concept", label: "弄懂概念" },
  { value: "teach", label: "能讲给别人" },
  { value: "score", label: "冲高分" },
];

const PLAN_STATUS_OPTIONS = [
  { value: "fresh", label: "没学过" },
  { value: "seen", label: "看过一遍" },
  { value: "forgetful", label: "学过但记不住" },
  { value: "advanced", label: "想拔高" },
];

const PLAN_MINUTES = [15, 30, 60, 90];

function localDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

function planReports(plan) {
  if (!plan || !Array.isArray(plan.reports)) return [];
  return [...plan.reports].filter((report) => report && report.date).sort((left, right) => left.date.localeCompare(right.date));
}

function reportForToday(plan) {
  const today = localDateKey();
  return planReports(plan).filter((report) => report.date === today).slice(-1)[0] || null;
}

function latestReport(plan) {
  return planReports(plan).slice(-1)[0] || null;
}

/* 今日任务：页数按剩余页与剩余天数算，新卡按每天时间算，复习取到期卡 */
function planToday(plan, stats, documents, courseId) {
  const daysLeft = plan && plan.examDate
    ? Math.max(1, Math.ceil((Date.parse(plan.examDate + "T23:59:59") - Date.now()) / 86400000))
    : null;
  const docs = (documents || []).filter((doc) => doc.courseId === courseId);
  const totalPages = docs.reduce((sum, doc) => sum + (Number(doc.pageCount) || 0), 0);
  const readPages = docs.reduce((sum, doc) => sum + (Number(doc.progress && doc.progress.page) || 0), 0);
  const remain = Math.max(0, totalPages - readPages);
  const span = daysLeft || 14;
  const pagesToday = remain > 0 ? Math.max(1, Math.min(20, Math.ceil(remain / span))) : 0;
  const minutes = plan && plan.dailyMinutes ? plan.dailyMinutes : 30;
  const newCards = minutes >= 60 ? 4 : minutes >= 30 ? 3 : 2;
  return { daysLeft, pagesToday, newCards, reviewDue: (stats && stats.due) || 0 };
}

function PlanModal(props) {
  const { open, plan, stats, today, documents, courseId, onClose, onGenerate, onSave, onEndDay, busy, reportBusy } = props;
  const [form, setForm] = React.useState({
    examDate: "",
    dailyMinutes: 30,
    level: "concept",
    status: "fresh",
    concern: "",
  });
  const [editing, setEditing] = React.useState(false);
  const [focusText, setFocusText] = React.useState("");
  const [includeFocus, setIncludeFocus] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setEditing(false);
    setForm({
      examDate: (plan && plan.examDate) || "",
      dailyMinutes: (plan && plan.dailyMinutes) || 30,
      level: (plan && plan.level) || "concept",
      status: (plan && plan.status) || "fresh",
      concern: (plan && plan.concern) || "",
    });
    setFocusText((plan && Array.isArray(plan.focusPoints) ? plan.focusPoints : []).join("\n"));
    setIncludeFocus(Boolean(plan && plan.reviewIncludeFocus));
  }, [open, plan]);

  if (!open) return null;

  const suggestion = planToday(plan, stats, documents, courseId);
  const hasPlan = Boolean(plan && plan.stages && plan.stages.length);
  const reports = planReports(plan);
  const todayReport = reportForToday(plan);
  const shownReport = todayReport || latestReport(plan);
  const live = today || {
    pagesToday: 0,
    cardsReviewed: 0,
    cardsCreated: 0,
    questions: 0,
    notes: 0,
    annotations: 0,
    due: (stats && stats.due) || 0,
    weak: (stats && stats.weak) || 0,
  };
  const todayKey = localDateKey();

  function planPayload() {
    const focusPoints = focusText
      .split(/\r?\n/)
      .map((point) => point.trim())
      .filter(Boolean)
      .slice(0, 20);
    return { ...form, focusPoints, reviewIncludeFocus: includeFocus };
  }

  async function submitPlan(mode) {
    if (busy) return;
    const payload = planPayload();
    const result = mode === "regenerate"
      ? await onGenerate(payload)
      : await onSave(payload);
    if (result !== false) setEditing(false);
  }

  function planForm() {
    return h(Fragment, null,
      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "考试日期（可暂不确定）"),
        h("div", { className: "lwb-row" },
          h("input", {
            className: "lwb-input",
            type: "date",
            value: form.examDate || "",
            onChange: (event) => setForm((prev) => ({ ...prev, examDate: event.target.value })),
            style: { maxWidth: 180 },
          }),
          h("button", { className: "lwb-mini-btn", onClick: () => setForm((prev) => ({ ...prev, examDate: "" })) }, "暂不确定"),
        ),
      ),

      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "每天给这门课投入"),
        h("div", { className: "lwb-chip-row" },
          PLAN_MINUTES.map((minutes) => h("button", {
            key: minutes,
            className: "lwb-mode" + (form.dailyMinutes === minutes ? " is-active" : ""),
            onClick: () => setForm((prev) => ({ ...prev, dailyMinutes: minutes })),
          }, minutes + " 分钟")),
        ),
        h("div", { className: "lwb-row lwb-plan-minutes" },
          h("span", { className: "lwb-tiny" }, "自定义"),
          h("input", {
            className: "lwb-input lwb-minutes-input",
            type: "number",
            min: 5,
            max: 240,
            step: 5,
            value: form.dailyMinutes,
            onChange: (event) => setForm((prev) => ({
              ...prev,
              dailyMinutes: clamp(Number(event.target.value) || 5, 5, 240),
            })),
          }),
          h("span", { className: "lwb-tiny" }, "分钟"),
        ),
      ),

      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "想达到什么程度"),
        h("div", { className: "lwb-chip-row" },
          PLAN_LEVEL_OPTIONS.map((item) => h("button", {
            key: item.value,
            className: "lwb-mode" + (form.level === item.value ? " is-active" : ""),
            onClick: () => setForm((prev) => ({ ...prev, level: item.value })),
          }, item.label)),
        ),
      ),

      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "现在的状态"),
        h("div", { className: "lwb-chip-row" },
          PLAN_STATUS_OPTIONS.map((item) => h("button", {
            key: item.value,
            className: "lwb-mode" + (form.status === item.value ? " is-active" : ""),
            onClick: () => setForm((prev) => ({ ...prev, status: item.value })),
          }, item.label)),
        ),
      ),

      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "最担心什么（可选）"),
        h("textarea", {
          className: "lwb-textarea lwb-plan-concern",
          rows: 2,
          maxLength: 400,
          placeholder: "比如：概念太多记不住 / 计算题总错 / 老师强调的部分没听懂",
          value: form.concern,
          onChange: (event) => setForm((prev) => ({ ...prev, concern: event.target.value })),
        }),
      ),

      h("div", { className: "lwb-form-row" },
        h("span", { className: "lwb-caption" }, "重点 / 不会的点（每行一个，最多 20 行）"),
        h("textarea", {
          className: "lwb-textarea lwb-plan-focus-input",
          rows: 4,
          maxLength: 1600,
          placeholder: "比如：\n机会成本的定义\n边际效用递减\n计算题先写公式",
          value: focusText,
          onChange: (event) => setFocusText(event.target.value),
        }),
        h("label", { className: "lwb-check-row" },
          h("input", {
            type: "checkbox",
            checked: includeFocus,
            onChange: (event) => setIncludeFocus(event.target.checked),
          }),
          h("span", null, "复习时带上这些重点（每日建议和测一测优先覆盖）"),
        ),
      ),
    );
  }

  function reportBlock(report) {
    if (!report) return null;
    return h("div", { className: "lwb-report" },
      h("div", { className: "lwb-report-head" },
        h("span", { className: "lwb-report-title" }, h(IconSpark, { size: 14 }), " ",
          report.date === todayKey ? "今日学习建议" : "最近建议 · " + report.date),
        h("span", { className: "lwb-report-tag" + (report.generatedBy === "fallback" ? " is-fallback" : "") },
          report.generatedBy === "fallback" ? "通用建议" : "AI 生成"),
      ),
      h("div", { className: "lwb-report-block" },
        h("span", { className: "lwb-report-label" }, "学习建议"),
        h("p", { className: "lwb-report-text" }, report.advice),
      ),
      h("div", { className: "lwb-report-block" },
        h("span", { className: "lwb-report-label" }, "明天做什么"),
        h("div", { className: "lwb-report-tasks" },
          (report.tomorrow || []).map((task, index) => h("div", { key: index, className: "lwb-report-task" },
            h("div", { className: "lwb-report-task-head" },
              h("span", { className: "lwb-report-task-no" }, String(index + 1)),
              h("span", { className: "lwb-report-task-title" }, task.title),
              h("span", { className: "lwb-report-minutes" }, "约 " + task.minutes + " 分钟"),
            ),
            h("div", { className: "lwb-report-task-detail" }, task.detail),
          )),
        ),
      ),
      (report.focus || []).length > 0 ? h("div", { className: "lwb-report-focus" },
        h("span", { className: "lwb-report-label" }, "重点"),
        h("div", { className: "lwb-row lwb-plan-meta" },
          report.focus.map((item, index) => h("span", { key: index, className: "lwb-pill lwb-focus-pill" }, item)),
        ),
      ) : null,
      h("div", { className: "lwb-report-actions" },
        h("button", {
          className: "lwb-btn lwb-btn-outline",
          disabled: reportBusy,
          onClick: () => onEndDay({ force: true }),
        }, reportBusy ? "AI 正在生成…" : "重新生成今日建议"),
      ),
    );
  }

  return h("div", { className: "lwb-modal-mask" },
    h("div", { className: "lwb-modal" },
      h("div", { className: "lwb-modal-head" },
        h("div", null,
          h("div", { className: "lwb-chat-name" }, hasPlan ? "学习计划" : "先定个计划，再开始学"),
          h("div", { className: "lwb-tiny" }, hasPlan
            ? "AI 每天结合剩余天数、掌握度和当天记录，直接给出学习建议和明日任务"
            : "花 30 秒告诉我目标和节奏，AI 会给出阶段安排和第一天的起步建议"),
        ),
        h("button", { className: "lwb-icon-btn", title: "关闭", onClick: onClose }, h(IconClose)),
      ),

      hasPlan
        ? editing
          ? h(Fragment, null,
            h("p", { className: "lwb-tiny" }, "调整后会保存到这份计划。改了目标或重点，也可以顺手重新生成阶段；今日建议可在保存后点「重新生成今日建议」。"),
            planForm(),
            h("div", { className: "lwb-row lwb-modal-actions" },
              h("button", { className: "lwb-btn lwb-btn-outline", disabled: busy, onClick: () => setEditing(false) }, "取消"),
              h("button", { className: "lwb-btn lwb-btn-outline", disabled: busy, onClick: () => submitPlan("regenerate") },
                busy ? "处理中…" : "保存并重新生成阶段"),
              h("button", { className: "lwb-btn lwb-btn-primary", disabled: busy, onClick: () => submitPlan("save") },
                busy ? "保存中…" : "保存调整"),
            ),
          )
          : h(Fragment, null,
            plan.note ? h("p", { className: "lwb-plan-note" }, plan.note) : null,
            h("div", { className: "lwb-plan-meta" },
              h("span", { className: "lwb-pill lwb-exam-pill" }, plan.examDate ? (suggestion.daysLeft === null ? "考试日期已设" : "距考试 " + suggestion.daysLeft + " 天") : "未设考试日期"),
              h("span", { className: "lwb-pill" }, "每天 " + plan.dailyMinutes + " 分钟"),
              h("span", { className: "lwb-pill" }, "目标：" + ((PLAN_LEVEL_OPTIONS.find((item) => item.value === plan.level) || {}).label || "弄懂概念")),
              plan.generatedBy === "fallback" ? h("span", { className: "lwb-tiny" }, "（模型不可用，按通用节奏生成）") : null,
            ),

            (plan.focusPoints || []).length > 0
              ? h("div", { className: "lwb-plan-focus" },
                h("div", { className: "lwb-plan-focus-head" },
                  h("span", { className: "lwb-caption" }, "重点 / 不会的点"),
                  plan.reviewIncludeFocus ? h("span", { className: "lwb-pill lwb-focus-pill" }, "复习会带上") : null,
                ),
                h("div", { className: "lwb-row lwb-plan-meta" },
                  plan.focusPoints.map((point, index) => h("span", { key: index, className: "lwb-pill lwb-focus-pill" }, point)),
                ),
              )
              : null,

            h("div", { className: "lwb-plan-today" },
              h("div", { className: "lwb-plan-today-head" },
                h("span", { className: "lwb-caption" }, "今天的学习"),
                h("span", { className: "lwb-plan-status" + (todayReport ? " is-done" : "") },
                  todayReport ? h(Fragment, null, h(IconCheck, { size: 11 }), " 已生成建议") : "结束学习后生成建议"),
              ),
              h("div", { className: "lwb-plan-stats" },
                h("div", { className: "lwb-plan-stat" }, h("b", null, String(live.pagesToday || 0)), h("span", null, "页阅读")),
                h("div", { className: "lwb-plan-stat" }, h("b", null, String(live.cardsReviewed || 0)), h("span", null, "张复习")),
                h("div", { className: "lwb-plan-stat" }, h("b", null, String(live.cardsCreated || 0)), h("span", null, "张新卡")),
                h("div", { className: "lwb-plan-stat" }, h("b", null, String(live.questions || 0)), h("span", null, "次提问")),
              ),
              h("div", { className: "lwb-plan-tasks" },
                h("span", null, suggestion.pagesToday ? "建议读 " + suggestion.pagesToday + " 页" : "资料已读完"),
                h("span", null, "存 " + suggestion.newCards + " 张新卡"),
                h("span", null, "复习 " + suggestion.reviewDue + " 张到期卡"),
              ),
            ),

            shownReport
              ? reportBlock(shownReport)
              : h("div", { className: "lwb-report lwb-report-empty" },
                h("div", { className: "lwb-report-head" },
                  h("span", { className: "lwb-report-title" }, h(IconSpark, { size: 14 }), " 每日学习建议"),
                  h("span", { className: "lwb-report-tag" }, "待生成"),
                ),
                h("p", { className: "lwb-report-text" },
                  reports.length === 0
                    ? "计划刚开始。点下面的按钮，AI 会直接告诉你今天先学什么、怎么起步，以及明天从哪继续。"
                    : "今天还没生成建议。学完今天的内容后点下面按钮，AI 会直接给出学习建议和明日任务。"),
                h("div", { className: "lwb-report-actions" },
                  h("button", {
                    className: "lwb-btn lwb-btn-primary",
                    disabled: reportBusy,
                    onClick: () => onEndDay({ mode: reports.length === 0 ? "start" : "" }),
                  }, reportBusy ? "AI 正在整理…" : reports.length === 0 ? "生成第一天建议" : "结束今天学习，生成建议"),
                ),
              ),

            h("div", { className: "lwb-plan-stages" },
              h("span", { className: "lwb-caption" }, "阶段推进"),
              plan.stages.map((stage, index) => h("div", { key: index, className: "lwb-plan-stage" },
                h("span", { className: "lwb-plan-stage-no" }, String(index + 1)),
                h("div", null,
                  h("div", { className: "lwb-plan-stage-title" }, stage.title),
                  h("div", { className: "lwb-plan-stage-text" }, stage.principle),
                ),
              )),
            ),
            h("div", { className: "lwb-row lwb-modal-actions" },
              h("button", { className: "lwb-btn lwb-btn-outline", onClick: () => setEditing(true), disabled: busy }, h(IconEdit, { size: 13 }), " 调整计划"),
              h("button", { className: "lwb-btn lwb-btn-primary", onClick: onClose }, "开始学习"),
            ),
          )
        : h(Fragment, null,
          planForm(),
          h("div", { className: "lwb-row lwb-modal-actions" },
            h("button", { className: "lwb-btn lwb-btn-primary", disabled: busy, onClick: () => submitPlan("regenerate") },
              busy ? "正在生成计划…" : "生成我的计划"),
          ),
        ),
    ),
  );
}

/* ---------------- 主页面 ---------------- */

function WorkbenchPage() {
  const [phase, setPhase] = React.useState("loading");
  const [bootError, setBootError] = React.useState(null);
  const [accent, setAccent] = React.useState(() => {
    try {
      return normalizeHex(localStorage.getItem("alw.accent")) || DEFAULT_ACCENT;
    } catch {
      return DEFAULT_ACCENT;
    }
  });
  const theme = React.useMemo(() => themeFromColor(accent), [accent]);
  const [courses, setCourses] = React.useState([]);
  const [documents, setDocuments] = React.useState([]);
  const [courseId, setCourseId] = React.useState(null);
  const [docId, setDocId] = React.useState(null);
  const [mode, setMode] = React.useState(() => {
    try {
      const saved = localStorage.getItem("alw.mode");
      return MODE_OPTIONS.some((item) => item.value === saved) ? saved : "mixed";
    } catch {
      return "mixed";
    }
  });
  const [annotations, setAnnotations] = React.useState([]);
  const [notes, setNotes] = React.useState([]);
  const [notesBusy, setNotesBusy] = React.useState(false);
  const [notesOpen, setNotesOpen] = React.useState(false);
  const [jump, setJump] = React.useState(null);
  const [tab, setTab] = React.useState(() => {
    try {
      return localStorage.getItem("alw.tab") === "cards" ? "cards" : "chat";
    } catch {
      return "chat";
    }
  });
  const [cards, setCards] = React.useState([]);
  const [cardSummary, setCardSummary] = React.useState({ total: 0, due: 0, weak: 0, mastered: 0 });
  const [cardFilter, setCardFilter] = React.useState("all");
  const [quiz, setQuiz] = React.useState(null);
  const [cardsBusy, setCardsBusy] = React.useState(false);
  const [planInfo, setPlanInfo] = React.useState(null);
  const [planOpen, setPlanOpen] = React.useState(false);
  const [planBusy, setPlanBusy] = React.useState(false);
  const [reportBusy, setReportBusy] = React.useState(false);
  const [scope, setScope] = React.useState(() => {
    try {
      return localStorage.getItem("alw.scope") === "document" ? "document" : "page";
    } catch {
      return "page";
    }
  });
  const [page, setPage] = React.useState(1);
  const [zoom, setZoom] = React.useState(1);
  const [messages, setMessages] = React.useState([]);
  const [streaming, setStreaming] = React.useState(false);
  const [streamText, setStreamText] = React.useState("");
  const [chatError, setChatError] = React.useState(null);
  const [quote, setQuote] = React.useState("");
  const [uploads, setUploads] = React.useState([]);
  const [model, setModel] = React.useState("");
  const [toast, setToast] = React.useState(null);
  const [leftCollapsed, setLeftCollapsed] = React.useState(false);
  const [rightCollapsed, setRightCollapsed] = React.useState(false);
  const [leftWidth, setLeftWidth] = React.useState(248);
  const [rightWidth, setRightWidth] = React.useState(392);

  const abortRef = React.useRef(null);
  const progressTimer = React.useRef(null);
  const toastTimer = React.useRef(null);

  const doc = React.useMemo(() => documents.find((item) => item.id === docId) || null, [documents, docId]);

  const notify = React.useCallback((message) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  const applyState = React.useCallback((state) => {
    setCourses(state.courses || []);
    setDocuments(state.documents || []);
    return state;
  }, []);

  const refresh = React.useCallback(async () => {
    const state = await request("state");
    applyState(state);
    return state;
  }, [applyState]);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [state, health] = await Promise.all([request("state"), request("health").catch(() => null)]);
        if (!alive) return;
        applyState(state);
        setModel(health && health.model ? health.model.model : "");
        const savedCourse = localStorage.getItem("alw.courseId");
        const savedDoc = localStorage.getItem("alw.docId");
        const pickCourse = (state.courses.find((item) => item.id === savedCourse) || state.courses[0] || null);
        if (pickCourse) {
          setCourseId(pickCourse.id);
          const docs = state.documents.filter((item) => item.courseId === pickCourse.id);
          const pickDoc = docs.find((item) => item.id === savedDoc) || docs[0] || null;
          if (pickDoc) openDoc(pickDoc);
        }
        const savedLeft = Number(localStorage.getItem("alw.leftWidth"));
        const savedRight = Number(localStorage.getItem("alw.rightWidth"));
        if (Number.isFinite(savedLeft) && savedLeft >= 200) setLeftWidth(savedLeft);
        if (Number.isFinite(savedRight) && savedRight >= 300) setRightWidth(savedRight);
        setLeftCollapsed(localStorage.getItem("alw.leftCollapsed") === "1");
        setRightCollapsed(localStorage.getItem("alw.rightCollapsed") === "1");
        setPhase("ready");
      } catch (error) {
        if (!alive) return;
        setBootError(error.message);
        setPhase("error");
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    localStorage.setItem("alw.leftWidth", String(leftWidth));
    localStorage.setItem("alw.rightWidth", String(rightWidth));
    localStorage.setItem("alw.leftCollapsed", leftCollapsed ? "1" : "0");
    localStorage.setItem("alw.rightCollapsed", rightCollapsed ? "1" : "0");
  }, [leftWidth, rightWidth, leftCollapsed, rightCollapsed]);

  const loadChat = React.useCallback(async (nextCourseId, nextDocId) => {
    if (!nextCourseId) {
      setMessages([]);
      return;
    }
    try {
      const query = "chat?courseId=" + encodeURIComponent(nextCourseId) + (nextDocId ? "&documentId=" + encodeURIComponent(nextDocId) : "");
      const data = await request(query);
      setMessages(data.messages || []);
      setChatError(null);
    } catch (error) {
      setMessages([]);
      setChatError({ code: "LOAD_FAILED", message: "读取对话失败：" + error.message });
    }
  }, []);

  React.useEffect(() => {
    loadChat(courseId, docId);
  }, [courseId, docId, loadChat]);

  React.useEffect(() => {
    try {
      localStorage.setItem("alw.mode", mode);
      localStorage.setItem("alw.scope", scope);
      localStorage.setItem("alw.tab", tab);
    } catch {
      /* ignore */
    }
  }, [mode, scope, tab]);

  React.useEffect(() => {
    try {
      localStorage.setItem("alw.accent", accent);
    } catch {
      /* ignore */
    }
  }, [accent]);

  const loadAnnotations = React.useCallback(async (nextDocId) => {
    if (!nextDocId) {
      setAnnotations([]);
      return;
    }
    try {
      const data = await request("annotations?documentId=" + encodeURIComponent(nextDocId));
      setAnnotations(data.annotations || []);
    } catch {
      setAnnotations([]);
    }
  }, []);

  const loadNotes = React.useCallback(async (nextCourseId, nextDocId) => {
    if (!nextCourseId || !nextDocId) {
      setNotes([]);
      return;
    }
    try {
      const query =
        "notes?courseId=" + encodeURIComponent(nextCourseId) + "&documentId=" + encodeURIComponent(nextDocId);
      const data = await request(query);
      setNotes(data.notes || []);
    } catch {
      setNotes([]);
    }
  }, []);

  React.useEffect(() => {
    loadAnnotations(docId);
    loadNotes(courseId, docId);
    setNotesOpen(false);
    setJump(null);
  }, [docId, courseId, loadAnnotations, loadNotes]);

  const loadCards = React.useCallback(async (nextCourseId) => {
    if (!nextCourseId) {
      setCards([]);
      setCardSummary({ total: 0, due: 0, weak: 0, mastered: 0 });
      return;
    }
    try {
      const data = await request("cards?courseId=" + encodeURIComponent(nextCourseId));
      setCards(data.cards || []);
      setCardSummary(data.summary || { total: 0, due: 0, weak: 0, mastered: 0 });
    } catch {
      setCards([]);
    }
  }, []);

  React.useEffect(() => {
    loadCards(courseId);
    setQuiz(null);
  }, [courseId, loadCards]);

  const loadPlan = React.useCallback(async (nextCourseId) => {
    if (!nextCourseId) {
      setPlanInfo(null);
      return;
    }
    try {
      const data = await request("plan?courseId=" + encodeURIComponent(nextCourseId));
      setPlanInfo(data);
    } catch {
      setPlanInfo(null);
    }
  }, []);

  React.useEffect(() => {
    loadPlan(courseId);
    setPlanOpen(false);
  }, [courseId, loadPlan]);

  async function openPlan() {
    if (courseId) await loadPlan(courseId);
    setPlanOpen(true);
  }

  async function generatePlan(form) {
    if (!courseId || planBusy) return false;
    setPlanBusy(true);
    let autoStart = false;
    let ok = false;
    try {
      const data = await request("plan/generate", {
        method: "POST",
        body: JSON.stringify({ courseId, ...form }),
      });
      setPlanInfo(data);
      autoStart = !(Array.isArray(data.plan.reports) && data.plan.reports.length > 0);
      notify(data.plan && data.plan.generatedBy === "fallback"
        ? "模型暂时不可用，已按通用节奏生成一份计划。"
        : autoStart ? "计划已生成，AI 正在给第一天建议…" : "计划已重新生成。");
      ok = true;
    } catch (error) {
      notify("生成计划失败：" + error.message);
    } finally {
      setPlanBusy(false);
    }
    if (autoStart) generateDailyReport({ mode: "start" });
    return ok;
  }

  async function savePlan(form) {
    if (!courseId || planBusy) return false;
    setPlanBusy(true);
    try {
      const data = await request("plan", {
        method: "PUT",
        body: JSON.stringify({ courseId, ...form }),
      });
      setPlanInfo(data);
      notify("学习计划已更新。");
      return true;
    } catch (error) {
      notify("保存计划失败：" + error.message);
      return false;
    } finally {
      setPlanBusy(false);
    }
  }

  async function generateDailyReport(options = {}) {
    if (!courseId || reportBusy) return;
    setReportBusy(true);
    try {
      const data = await request("plan/report", {
        method: "POST",
        body: JSON.stringify({
          courseId,
          force: Boolean(options.force),
          mode: options.mode || "",
        }),
      });
      setPlanInfo(data);
      setPlanOpen(true);
      notify(data.report && data.report.generatedBy === "fallback"
        ? "学习建议已生成（模型不可用，按通用建议）。"
        : "学习建议和明日任务已生成。");
    } catch (error) {
      notify("生成学习建议失败：" + error.message);
    } finally {
      setReportBusy(false);
    }
  }

  /* 每天第一次打开时提醒到期的卡片 */
  React.useEffect(() => {
    if (!cardSummary.due) return;
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (localStorage.getItem("alw.reviewNotified") === today) return;
      localStorage.setItem("alw.reviewNotified", today);
    } catch {
      return;
    }
    notify("今天有 " + cardSummary.due + " 张卡该复习了：右栏「掌握」→「开始复习」");
  }, [cardSummary.due, notify]);

  async function createCard(payload) {
    if (!courseId) {
      notify("先选一门课程，知识卡会按课程归档。");
      return null;
    }
    try {
      const data = await request("cards", {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          courseId,
          documentId: payload.documentId === undefined ? docId : payload.documentId,
          page: payload.page === undefined ? page : payload.page,
        }),
      });
      await loadCards(courseId);
      notify("已存入掌握清单");
      return data.card;
    } catch (error) {
      notify("存卡失败：" + error.message);
      return null;
    }
  }

  function saveCardSelection(text) {
    const clean = String(text || "").trim();
    if (!clean) return null;
    return createCard({
      front: clean.replace(/\s+/g, " ").slice(0, 80),
      back: clean,
      sourceText: clean,
    });
  }

  function saveCardAnswer(message) {
    const index = messages.findIndex((item) => item.id === message.id);
    const previous = index > 0 ? [...messages.slice(0, index)].reverse().find((item) => item.role === "user") : null;
    const question = previous && previous.content ? String(previous.content) : "";
    return createCard({
      front: question ? question.replace(/\s+/g, " ").slice(0, 120) : String(message.content).replace(/\s+/g, " ").slice(0, 80),
      back: String(message.content),
      sourceText: previous && previous.selectedText ? String(previous.selectedText) : "",
      page: previous && previous.page ? previous.page : null,
    });
  }

  function cardFromNote(note) {
    if (!note) return null;
    const back = String(note.content || "").trim();
    return createCard({
      front: String(note.title || back).replace(/\s+/g, " ").slice(0, 80),
      back: back || String(note.title || ""),
      sourceText: "",
      page: note.page || null,
      documentId: note.documentId || docId,
      noteId: note.id,
    });
  }

  function cardFromAnnotation(item) {
    if (!item) return null;
    const back = [item.text, item.comment].filter(Boolean).join("\n\n");
    return createCard({
      front: String(item.comment || item.text || "").replace(/\s+/g, " ").slice(0, 80),
      back,
      sourceText: item.text || "",
      page: item.page || null,
      documentId: item.documentId || docId,
    });
  }

  async function startQuiz(card) {
    if (!card) return;
    setTab("cards");
    setQuiz({ card, question: "", answer: "", phase: "loading", busy: false, error: null, result: null });
    try {
      const data = await request("cards/quiz", {
        method: "POST",
        body: JSON.stringify({ id: card.id }),
      });
      setQuiz((prev) => (prev && prev.card.id === card.id ? { ...prev, question: data.question || "", phase: "asking" } : prev));
    } catch (error) {
      setQuiz((prev) =>
        prev && prev.card.id === card.id
          ? { ...prev, phase: "asking", error: "出题失败：" + error.message + "（可以直接自评）" }
          : prev,
      );
    }
  }

  async function submitQuizAnswer() {
    if (!quiz || quiz.phase !== "asking" || !String(quiz.answer || "").trim()) return;
    setQuiz((prev) => ({ ...prev, busy: true, error: null }));
    try {
      const data = await request("cards/grade", {
        method: "POST",
        body: JSON.stringify({ id: quiz.card.id, question: quiz.question, answer: quiz.answer }),
      });
      setQuiz((prev) => ({
        ...prev,
        busy: false,
        phase: "done",
        result: { score: data.score, feedback: data.feedback },
      }));
      await loadCards(courseId);
    } catch (error) {
      setQuiz((prev) => ({
        ...prev,
        busy: false,
        error: "判分失败：" + error.message + "（可以先自评）",
      }));
    }
  }

  async function selfGradeCard(card, grade) {
    if (!card) return;
    try {
      await request("cards/schedule", {
        method: "POST",
        body: JSON.stringify({ id: card.id, grade }),
      });
      await loadCards(courseId);
      if (quiz && quiz.card.id === card.id) {
        setQuiz((prev) => ({
          ...prev,
          busy: false,
          phase: "done",
          result: { score: grade, feedback: { verdict: "已按自评记录", reason: "", advice: "" } },
        }));
      } else {
        notify("已记录：" + ["完全不会", "有印象", "基本会", "很熟"][grade]);
      }
    } catch (error) {
      notify("记录失败：" + error.message);
    }
  }

  async function nextQuizCard() {
    const pool = cards.filter((card) => (card.due || card.level === "weak") && (!quiz || card.id !== quiz.card.id));
    if (pool.length === 0) {
      setQuiz(null);
      notify("暂时没有待测的卡片，先去读点东西吧。");
      return;
    }
    await startQuiz(pool[0]);
  }

  async function updateCard(card, patch) {
    try {
      await request("cards", {
        method: "PATCH",
        body: JSON.stringify({ id: card.id, ...patch }),
      });
      await loadCards(courseId);
    } catch (error) {
      notify("保存失败：" + error.message);
    }
  }

  async function deleteCard(card) {
    if (!window.confirm("删除这张知识卡？掌握记录也会一起删除。")) return;
    try {
      await request("cards?id=" + encodeURIComponent(card.id), { method: "DELETE" });
      await loadCards(courseId);
    } catch (error) {
      notify("删除失败：" + error.message);
    }
  }

  async function createAnnotation(payload) {
    if (!docId) throw new Error("请先打开一份资料");
    const data = await request("annotations", {
      method: "POST",
      body: JSON.stringify({ ...payload, documentId: docId }),
    });
    await loadAnnotations(docId);
    return data.annotation;
  }

  async function updateAnnotation(payload) {
    const data = await request("annotations", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    await loadAnnotations(docId);
    return data.annotation;
  }

  async function removeAnnotation(item) {
    if (!window.confirm("删除这条笔记/高亮？")) return;
    try {
      await request("annotations?id=" + encodeURIComponent(item.id), { method: "DELETE" });
      await loadAnnotations(docId);
    } catch (error) {
      notify("删除失败：" + error.message);
    }
  }

  async function deleteNote(note) {
    if (!window.confirm("删除这条笔记？")) return;
    try {
      await request("notes?id=" + encodeURIComponent(note.id), { method: "DELETE" });
      await loadNotes(courseId, docId);
      notify("笔记已删除");
    } catch (error) {
      notify("删除失败：" + error.message);
    }
  }

  async function createNote(payload) {
    if (!courseId) throw new Error("请先选择一门课程");
    const data = await request("notes", {
      method: "POST",
      body: JSON.stringify({ courseId, documentId: docId || null, ...payload }),
    });
    await loadNotes(courseId, docId);
    return data.note;
  }

  /* 把 AI 的回答存进笔记 */
  async function saveAnswer(message) {
    try {
      const plain = String(message.content || "").replace(/[#*`>\n]/g, " ").replace(/\s+/g, " ").trim();
      await createNote({
        title: "AI 回答 · " + (plain.slice(0, 24) || "讲解"),
        content: message.content,
        page: message.page || page,
        source: "ai",
        tags: ["AI补充"],
      });
      notify("已存进笔记，可在「笔记」面板查看");
    } catch (error) {
      notify("保存失败：" + error.message);
    }
  }

  /* 把当前资料的批注整理成章节笔记 */
  async function summarizeNotes() {
    if (!docId || !courseId || notesBusy) return;
    setNotesBusy(true);
    try {
      const data = await request("notes/summarize", {
        method: "POST",
        body: JSON.stringify({ courseId, documentId: docId }),
      });
      await loadNotes(courseId, docId);
      notify("章节笔记已生成" + (data.note && data.note.title ? "：" + data.note.title : ""));
      setNotesOpen(true);
    } catch (error) {
      notify("汇总失败：" + error.message);
    } finally {
      setNotesBusy(false);
    }
  }

  function jumpToAnnotation(item) {
    if (doc && doc.format === "pdf") setPage(Number(item.page) || 1);
    setJump({ id: item.id, text: item.text, token: Date.now() });
    if (!doc || doc.format !== "pdf") setNotesOpen(false);
  }

  function openDoc(nextDoc) {
    setDocId(nextDoc.id);
    setPage((nextDoc.progress && nextDoc.progress.page) || 1);
    setZoom((nextDoc.progress && nextDoc.progress.zoom) || 1);
    setQuote("");
    localStorage.setItem("alw.docId", nextDoc.id);
  }

  function pickCourse(nextCourseId) {
    setCourseId(nextCourseId);
    localStorage.setItem("alw.courseId", nextCourseId);
    const docs = documents.filter((item) => item.courseId === nextCourseId);
    if (docs.length > 0) openDoc(docs[0]);
    else {
      setDocId(null);
      setPage(1);
      setZoom(1);
    }
  }

  /* 阅读进度 */
  React.useEffect(() => {
    if (!docId) return undefined;
    setDocuments((prev) => prev.map((item) => (item.id === docId ? { ...item, progress: { page, zoom } } : item)));
    if (progressTimer.current) clearTimeout(progressTimer.current);
    progressTimer.current = setTimeout(() => {
      request("progress", {
        method: "PUT",
        body: JSON.stringify({ id: docId, page, zoom }),
      }).catch(() => undefined);
    }, 700);
    return () => {
      if (progressTimer.current) clearTimeout(progressTimer.current);
    };
  }, [docId, page, zoom]);

  async function createCourse(name) {
    const data = await request("courses", { method: "POST", body: JSON.stringify({ name }) });
    setCourses((prev) => [...prev, data.course]);
    pickCourse(data.course.id);
  }

  async function deleteCourse(course) {
    if (!window.confirm("删除课程「" + course.name + "」？其中的资料、对话和阅读记录都会删除。")) return;
    try {
      await request("courses?id=" + encodeURIComponent(course.id), { method: "DELETE" });
      await refresh();
      if (course.id === courseId) {
        const rest = courses.filter((item) => item.id !== course.id);
        setCourseId(rest.length ? rest[0].id : null);
        setDocId(null);
        setMessages([]);
      }
      notify("课程已删除");
    } catch (error) {
      notify("删除失败：" + error.message);
    }
  }

  async function deleteDoc(target) {
    if (!window.confirm("删除资料「" + target.name + "」？相关对话也会删除。")) return;
    try {
      await request("documents?id=" + encodeURIComponent(target.id), { method: "DELETE" });
      await refresh();
      if (target.id === docId) {
        setDocId(null);
        setMessages([]);
      }
      notify("资料已删除");
    } catch (error) {
      notify("删除失败：" + error.message);
    }
  }

  function uploadFiles(files) {
    if (!courseId) return;
    for (const file of files) {
      const key = Date.now() + "-" + Math.random().toString(36).slice(2, 7);
      setUploads((prev) => [...prev, { key, name: file.name, progress: 0, status: "uploading" }]);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", API + "/documents?courseId=" + encodeURIComponent(courseId));
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return;
        const percent = Math.round((event.loaded / event.total) * 95);
        setUploads((prev) => prev.map((item) => (item.key === key ? { ...item, progress: percent } : item)));
      };
      xhr.onload = async () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          let created = null;
          try {
            created = JSON.parse(xhr.responseText).document;
          } catch {
            created = null;
          }
          setUploads((prev) => prev.map((item) => (item.key === key ? { ...item, progress: 100, status: "done" } : item)));
          try {
            await refresh();
          } catch {
            /* ignore */
          }
          if (created) openDoc(created);
          setTimeout(() => setUploads((prev) => prev.filter((item) => item.key !== key)), 2500);
        } else {
          let message = "上传失败（HTTP " + xhr.status + "）";
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed && parsed.error) message = parsed.error.message;
          } catch {
            /* ignore */
          }
          setUploads((prev) => prev.map((item) => (item.key === key ? { ...item, status: "error", error: message } : item)));
          setTimeout(() => setUploads((prev) => prev.filter((item) => item.key !== key)), 8000);
        }
      };
      xhr.onerror = () => {
        setUploads((prev) => prev.map((item) => (item.key === key ? { ...item, status: "error", error: "网络错误" } : item)));
      };
      xhr.send(file);
    }
  }

  async function sendQuestion(question, intent, selectedText) {
    if (streaming) return;
    if (!courseId) {
      notify("先建一门课程：AI 助教按课程保存对话。");
      return;
    }
    setChatError(null);
    setStreaming(true);
    setStreamText("");
    setQuote("");
    const temp = {
      id: "tmp-" + Date.now(),
      role: "user",
      content: question,
      page,
      selectedText: selectedText || "",
      intent: intent || "ask",
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, temp]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch(API + "/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          courseId,
          documentId: docId,
          page: doc && doc.format !== "pdf" ? null : page,
          selectedText: selectedText || "",
          question,
          intent: intent || "ask",
          mode,
          scope,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error((data && data.error && data.error.message) || "请求失败（HTTP " + response.status + "）");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const raw = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of raw.split("\n")) {
            const text = line.trim();
            if (!text.startsWith("data:")) continue;
            try {
              const event = JSON.parse(text.slice(5).trim());
              if (event.type === "delta" && event.text) {
                answer += event.text;
                setStreamText(answer);
              } else if (event.type === "error") {
                setChatError({ code: "STREAM_ERROR", message: event.message || "生成失败" });
              }
            } catch {
              /* ignore */
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setChatError({ code: error.code || "NETWORK_ERROR", message: error.message });
      }
    } finally {
      setStreaming(false);
      setStreamText("");
      abortRef.current = null;
      setTimeout(() => {
        loadChat(courseId, docId);
      }, 300);
    }
  }

  function askSelection(intent, selectedText) {
    if (!selectedText) return;
    sendQuestion(INTENT_QUESTIONS[intent], intent, selectedText);
  }

  function quick(question, intent) {
    sendQuestion(question, intent, "");
  }

  function stop() {
    if (abortRef.current) abortRef.current.abort();
  }

  async function clearChat() {
    if (!courseId) return;
    try {
      await request("chat?courseId=" + encodeURIComponent(courseId) + (docId ? "&documentId=" + encodeURIComponent(docId) : ""), { method: "DELETE" });
      setMessages([]);
      setChatError(null);
    } catch (error) {
      notify("清空失败：" + error.message);
    }
  }

  function onTextReady(id, pageCount) {
    setDocuments((prev) => prev.map((item) => (item.id === id ? { ...item, hasText: true, pageCount } : item)));
  }

  function startResize(side) {
    return (event) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = side === "left" ? leftWidth : rightWidth;
      const move = (moveEvent) => {
        const delta = moveEvent.clientX - startX;
        if (side === "left") setLeftWidth(clamp(startWidth + delta, 200, 460));
        else setRightWidth(clamp(startWidth - delta, 300, 680));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
  }

  const planActive = Boolean(planInfo && planInfo.plan && Array.isArray(planInfo.plan.stages) && planInfo.plan.stages.length);
  const planTodayData = planActive ? planToday(planInfo.plan, planInfo.stats, documents, courseId) : null;
  const todayReport = planActive ? reportForToday(planInfo.plan) : null;
  const lastReport = planActive ? latestReport(planInfo.plan) : null;
  const planCard = courseId
    ? h("div", {
      className: "lwb-plan-card" + (planActive ? "" : " is-empty"),
      role: "button",
      tabIndex: 0,
      title: planActive ? "查看学习计划、今日建议与明日任务" : "制定学习计划",
      onClick: () => openPlan(),
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openPlan();
        }
      },
    },
      h("div", { className: "lwb-plan-card-top" },
        h("span", { className: "lwb-plan-card-icon" }, h(IconTarget, { size: 15 })),
        h("span", { className: "lwb-plan-card-title" }, planActive ? "学习计划" : "制定学习计划"),
        h("span", { className: "lwb-plan-card-badge" },
          planActive ? (planTodayData.daysLeft ? "距考 " + planTodayData.daysLeft + " 天" : "进行中") : "30 秒"),
      ),
      h("div", { className: "lwb-plan-card-body" },
        planActive
          ? h(Fragment, null,
            h("div", { className: "lwb-plan-card-line" },
              "今日建议：读 " + planTodayData.pagesToday + " 页 · 复习 " + planTodayData.reviewDue + " 张"),
            h("div", { className: "lwb-plan-card-sub" },
              todayReport
                ? "今日建议已生成 · 点开看明日任务"
                : lastReport
                  ? "最近建议 " + lastReport.date + " · 今天还没生成"
                  : "学完点“生成今日建议”，AI 直接给建议和明日任务"),
          )
          : "设好考试日期和目标，AI 每天直接给你学习建议和明日任务。",
      ),
      planActive
        ? h("div", { className: "lwb-plan-card-foot" },
          h("span", { className: "lwb-plan-card-hint" }, todayReport ? "已生成建议" : "结束学习后点这里"),
          h("button", {
            className: "lwb-plan-card-cta",
            disabled: reportBusy,
            onClick: (event) => {
              event.stopPropagation();
              generateDailyReport({ mode: lastReport ? "" : "start" });
            },
          }, reportBusy ? "生成中…" : todayReport ? "重新建议" : "生成今日建议"),
        )
        : h("div", { className: "lwb-plan-card-foot" },
          h("span", { className: "lwb-plan-card-hint" }, "目标 · 倒计时 · 每日任务"),
          h("span", { className: "lwb-plan-card-cta" }, "去设置 →"),
        ),
    )
    : null;

  if (phase === "loading") {
    return h("div", { className: "lwb-page lwb-center" }, h(Spinner), h("p", { className: "lwb-hint" }, "正在加载学习工作台…"));
  }

  if (phase === "error") {
    return h("div", { className: "lwb-page lwb-center" },
      h(IconWarning, { size: 20 }),
      h("p", { className: "lwb-empty-title" }, "工作台加载失败"),
      h("p", { className: "lwb-hint" }, bootError || "未知错误"),
      h("button", { className: "lwb-btn lwb-btn-outline", onClick: () => window.location.reload() }, "刷新页面"),
    );
  }

  return h("div", {
    className: "lwb-page",
    style: {
      "--lwb-accent": theme.accent,
      "--lwb-accent-2": theme.accent2,
      "--lwb-accent-3": theme.accent3,
    },
  },
    h("style", null, CSS),
    h("header", { className: "lwb-header" },
      h("div", { className: "lwb-brand" },
        h("span", { className: "lwb-brand-mark" }, h(IconBook, { size: 16 })),
        h("div", null,
          h("div", { className: "lwb-brand-name" }, "学习工作台"),
          h("div", { className: "lwb-tiny" }, "AI Learning Workspace"),
        ),
      ),
      h("div", { className: "lwb-header-meta" },
        doc ? h("span", { className: "lwb-tiny lwb-ellipsis", title: doc.name }, "《" + doc.name + "》 · " + (doc.format !== "pdf" ? "文本" : "第 " + page + " 页")) : null,
        h(ThemePicker, { accent, onChange: setAccent }),
        h("span", { className: "lwb-pill" }, h("span", { className: "lwb-dot" }), "AI 就绪"),
      ),
    ),

    h("div", { className: "lwb-body" },
      h(Sidebar, {
        courses, documents, courseId, docId,
        onPickCourse: pickCourse,
        onCreateCourse: createCourse,
        onDeleteCourse: deleteCourse,
        onPickDoc: openDoc,
        onUpload: uploadFiles,
        onDeleteDoc: deleteDoc,
        uploads,
        planCard,
        collapsed: leftCollapsed,
        onToggle: () => setLeftCollapsed((value) => !value),
        width: leftWidth,
        onResizeStart: startResize("left"),
      }),

      h("main", { className: "lwb-main" },
        doc && doc.format && doc.format !== "pdf"
          ? h(MarkdownReader, {
              key: doc.id,
              doc,
              annotations,
              onCreateAnnotation: createAnnotation,
              onUpdateAnnotation: updateAnnotation,
              onOpenNotes: () => setNotesOpen(true),
              onNotify: notify,
              jump,
              onSelectionAsk: askSelection,
              onSelectionQuote: (text) => { setQuote(text); setRightCollapsed(false); },
              onSelectionCard: saveCardSelection,
            })
          : h(Reader, {
              doc,
              page,
              zoom,
              annotations,
              onCreateAnnotation: createAnnotation,
              onUpdateAnnotation: updateAnnotation,
              onOpenNotes: () => setNotesOpen(true),
              onPageChange: setPage,
              onZoomChange: setZoom,
              onSelectionAsk: askSelection,
              onSelectionQuote: (text) => { setQuote(text); setRightCollapsed(false); },
              onSelectionCard: saveCardSelection,
              onTextReady,
              onError: notify,
            }),
        doc && notesOpen ? h(NotesDrawer, {
          doc,
          annotations,
          notes,
          onJump: jumpToAnnotation,
          onDelete: removeAnnotation,
          onDeleteNote: deleteNote,
          onCardFromNote: cardFromNote,
          onCardFromAnnotation: cardFromAnnotation,
          onClose: () => setNotesOpen(false),
          onRefresh: () => {
            loadAnnotations(docId);
            loadNotes(courseId, docId);
          },
          onSummarize: summarizeNotes,
          summarizing: notesBusy,
        }) : null,
      ),

      tab === "cards"
        ? h(CardsPanel, {
            cards, summary: cardSummary, filter: cardFilter, onFilter: setCardFilter,
            quiz, busy: cardsBusy,
            onQuiz: startQuiz,
            onSelfGrade: selfGradeCard,
            onDelete: deleteCard,
            onUpdate: updateCard,
            onStartReview: nextQuizCard,
            onAnswer: (value) => setQuiz((prev) => (prev ? { ...prev, answer: value } : prev)),
            onSubmit: submitQuizAnswer,
            onNext: nextQuizCard,
            onCloseQuiz: () => setQuiz(null),
            width: rightWidth,
            onResizeStart: startResize("right"),
            collapsed: rightCollapsed,
            onToggle: () => setRightCollapsed((value) => !value),
            onSwitchChat: () => setTab("chat"),
          })
        : h(ChatPanel, {
            messages, streaming, streamText, chatError, doc, page, model,
            quote,
            onClearQuote: () => setQuote(""),
            onSend: (question, intent) => sendQuestion(question, intent, ""),
            onStop: stop,
            onClearChat: clearChat,
            onQuick: quick,
            onSaveAnswer: saveAnswer,
            onSaveCard: saveCardAnswer,
            onJumpPage: (number) => {
              if (!doc || doc.format !== "pdf") return;
              setPage(clamp(Number(number) || 1, 1, Math.max(1, doc.pageCount || 9999)));
            },
            onOpenCompanion: () => {
              window.open(API + "/companion", "lwb-companion", "width=420,height=800");
            },
            mode,
            onModeChange: setMode,
            scope,
            onScopeChange: setScope,
            tab,
            onTabChange: setTab,
            dueCount: cardSummary.due,
            onOpenKeyHelp: () => notify("模型由 Harness 的默认模型设置提供，请在 Harness 设置的 Models 中选择可用模型。"),
            width: rightWidth,
            onResizeStart: startResize("right"),
            collapsed: rightCollapsed,
            onToggle: () => setRightCollapsed((value) => !value),
          }),
    ),

    h(PlanModal, {
      open: planOpen,
      plan: planInfo ? planInfo.plan : null,
      stats: planInfo ? planInfo.stats : null,
      today: planInfo ? planInfo.today : null,
      documents,
      courseId,
      busy: planBusy,
      reportBusy,
      onClose: () => setPlanOpen(false),
      onGenerate: generatePlan,
      onSave: savePlan,
      onEndDay: generateDailyReport,
    }),

    toast ? h("div", { className: "lwb-toast" }, toast) : null,
  );
}

/* ---------------- 样式 ---------------- */

const CSS = `
.lwb-page *{box-sizing:border-box}
.lwb-page{--lwb-accent:#16a34a;--lwb-accent-2:#0d9488;--lwb-accent-3:#f59e0b;--dsw-alias-brand-primary:var(--lwb-accent);position:relative;width:100%;height:100%;display:flex;flex-direction:column;overflow:hidden;background:linear-gradient(180deg,color-mix(in srgb,var(--lwb-accent) 6%,var(--dsw-alias-bg-base)) 0,var(--dsw-alias-bg-base) 220px);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6;font-family:var(--dsw-font-sans,inherit)}
.lwb-center{align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px}
.lwb-header{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;height:48px;padding:0 16px;border-bottom:1px solid color-mix(in srgb,var(--lwb-accent) 18%,var(--dsw-alias-border-l1));background:linear-gradient(180deg,color-mix(in srgb,var(--lwb-accent) 7%,var(--dsw-alias-bg-layer-1)),var(--dsw-alias-bg-layer-1))}
.lwb-brand{display:flex;align-items:center;gap:8px;min-width:0}
.lwb-brand-mark{width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:8px;background:linear-gradient(135deg,var(--lwb-accent),var(--lwb-accent-2));color:#fff;flex:none;box-shadow:0 2px 8px color-mix(in srgb,var(--lwb-accent) 35%,transparent)}
.lwb-brand-name{font-size:13.5px;font-weight:600;line-height:1.2}
.lwb-header-meta{display:flex;align-items:center;gap:12px;min-width:0}
.lwb-theme{position:relative;flex:none}
.lwb-theme-btn{appearance:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11px;cursor:pointer;white-space:nowrap}
.lwb-theme-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.lwb-theme-dot{width:12px;height:12px;border-radius:999px;flex:none;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.lwb-theme-pop{position:absolute;right:0;top:32px;z-index:90;width:238px;padding:11px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 14px 34px rgba(0,0,0,.24);display:flex;flex-direction:column;gap:9px}
.lwb-theme-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lwb-theme-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
.lwb-theme-swatch{appearance:none;width:100%;aspect-ratio:1;border-radius:8px;border:2px solid transparent;cursor:pointer;padding:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.25)}
.lwb-theme-swatch:hover{transform:translateY(-1px)}
.lwb-theme-swatch.is-active{border-color:var(--dsw-alias-label-primary);outline:2px solid var(--lwb-accent);outline-offset:1px}
.lwb-theme-custom{display:flex;align-items:center;gap:6px}
.lwb-theme-color{appearance:none;width:42px;height:32px;padding:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-base);cursor:pointer;flex:none}
.lwb-theme-hex{height:32px;flex:1;min-width:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.lwb-tiny{font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.4}
.lwb-pill{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.lwb-dot{width:6px;height:6px;border-radius:999px;background:var(--dsw-alias-state-success-primary)}
.lwb-body{flex:1;min-height:0;display:flex;overflow:hidden}

.lwb-side{flex:none;display:flex;flex-direction:column;min-width:0;border-right:1px solid color-mix(in srgb,var(--lwb-accent) 12%,var(--dsw-alias-border-l1));background:linear-gradient(180deg,color-mix(in srgb,var(--lwb-accent) 4%,var(--dsw-alias-bg-layer-1)) 0,var(--dsw-alias-bg-layer-1) 240px);position:relative}
.lwb-side-collapsed{width:44px;align-items:center;padding-top:12px}
.lwb-side-head{display:flex;align-items:center;justify-content:space-between;padding:10px 10px 4px}
.lwb-caption{font-size:11px;letter-spacing:.06em;font-weight:600;color:var(--dsw-alias-label-secondary)}
.lwb-row{display:flex;align-items:center;gap:4px}
.lwb-icon-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;padding:4px 6px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background .12s,color .12s;line-height:1}
.lwb-icon-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.lwb-icon-btn:disabled{opacity:.4;cursor:not-allowed}
.lwb-hover-only{opacity:0}
.lwb-course:hover .lwb-hover-only,.lwb-doc:hover .lwb-hover-only{opacity:1}
.lwb-form{margin:6px 8px 4px;padding:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
.lwb-input{width:100%;height:32px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;outline:none}
.lwb-input:focus{border-color:var(--dsw-alias-brand-primary)}
.lwb-form-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:6px}
.lwb-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 10px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;white-space:nowrap}
.lwb-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.lwb-btn:disabled{opacity:.45;cursor:not-allowed}
.lwb-btn-primary{background:linear-gradient(135deg,var(--lwb-accent),color-mix(in srgb,var(--lwb-accent) 62%,var(--lwb-accent-2)));color:#fff;border-color:transparent;box-shadow:0 2px 8px color-mix(in srgb,var(--lwb-accent) 24%,transparent)}
.lwb-btn-primary:hover:not(:disabled){filter:brightness(1.06);background:linear-gradient(135deg,var(--lwb-accent),color-mix(in srgb,var(--lwb-accent) 55%,var(--lwb-accent-2)))}
.lwb-btn-outline{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.lwb-error-text{margin:6px 0 0;font-size:11.5px;color:var(--dsw-alias-state-error-primary);line-height:1.5}
.lwb-hint{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6}
.lwb-course-list{max-height:34%;overflow:auto;padding:2px 8px 4px}
.lwb-plan-card{position:relative;flex:none;margin:6px 8px 8px;padding:10px 11px 9px;border-radius:13px;cursor:pointer;overflow:hidden;color:#fff;background:linear-gradient(135deg,color-mix(in srgb,var(--lwb-accent) 72%,#0b1220) 0%,var(--lwb-accent) 46%,var(--lwb-accent-2) 100%);box-shadow:0 6px 18px color-mix(in srgb,var(--lwb-accent) 26%,transparent);transition:transform .14s ease,box-shadow .14s ease}
.lwb-plan-card::after{content:"";position:absolute;right:-28px;top:-34px;width:92px;height:92px;border-radius:999px;background:rgba(255,255,255,.14);pointer-events:none}
.lwb-plan-card:hover{transform:translateY(-1px);box-shadow:0 9px 22px color-mix(in srgb,var(--lwb-accent) 34%,transparent)}
.lwb-plan-card.is-empty{color:var(--dsw-alias-label-primary);background:linear-gradient(135deg,color-mix(in srgb,var(--lwb-accent) 13%,var(--dsw-alias-bg-layer-1)),color-mix(in srgb,var(--lwb-accent-2) 12%,var(--dsw-alias-bg-layer-1)));border:1px dashed color-mix(in srgb,var(--lwb-accent) 42%,transparent);box-shadow:none}
.lwb-plan-card.is-empty::after{background:color-mix(in srgb,var(--lwb-accent) 10%,transparent)}
.lwb-plan-card-top{display:flex;align-items:center;gap:6px;position:relative;z-index:1}
.lwb-plan-card-icon{width:22px;height:22px;border-radius:7px;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.18);flex:none}
.lwb-plan-card.is-empty .lwb-plan-card-icon{background:color-mix(in srgb,var(--lwb-accent) 14%,transparent);color:var(--lwb-accent)}
.lwb-plan-card-title{font-size:12.5px;font-weight:700;letter-spacing:.02em;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lwb-plan-card-badge{flex:none;font-size:9.5px;padding:2px 6px;border-radius:999px;background:rgba(255,255,255,.2);color:#fff;white-space:nowrap}
.lwb-plan-card.is-empty .lwb-plan-card-badge{background:color-mix(in srgb,var(--lwb-accent) 14%,transparent);color:var(--lwb-accent)}
.lwb-plan-card-body{position:relative;z-index:1;margin-top:7px;font-size:10.5px;line-height:1.5;opacity:.92}
.lwb-plan-card.is-empty .lwb-plan-card-body{color:var(--dsw-alias-label-secondary);opacity:1}
.lwb-plan-card-line{font-size:11px;font-weight:600;letter-spacing:.01em}
.lwb-plan-card-sub{margin-top:3px;font-size:10px;opacity:.76;line-height:1.5}
.lwb-plan-card.is-empty .lwb-plan-card-sub{opacity:1;color:var(--dsw-alias-label-secondary)}
.lwb-plan-card-foot{position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:8px;padding-top:7px;border-top:1px solid rgba(255,255,255,.18)}
.lwb-plan-card.is-empty .lwb-plan-card-foot{border-top-color:color-mix(in srgb,var(--lwb-accent) 16%,transparent)}
.lwb-plan-card-hint{font-size:9.5px;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lwb-plan-card.is-empty .lwb-plan-card-hint{color:var(--dsw-alias-label-secondary);opacity:1}
.lwb-plan-card-cta{appearance:none;border:0;border-radius:999px;padding:3px 8px;font-size:9.5px;font-weight:600;background:rgba(255,255,255,.9);color:var(--lwb-accent);cursor:pointer;white-space:nowrap}
.lwb-plan-card-cta:hover:not(:disabled){background:#fff}
.lwb-plan-card-cta:disabled{opacity:.55;cursor:not-allowed}
.lwb-plan-card.is-empty .lwb-plan-card-cta{background:linear-gradient(135deg,var(--lwb-accent),var(--lwb-accent-2));color:#fff;border:0}
.lwb-course{display:flex;align-items:center;gap:8px;padding:6px 6px;border-radius:8px;cursor:pointer;margin-bottom:2px}
.lwb-course:hover{background:var(--dsw-alias-bg-layer-2)}
.lwb-course.is-active{background:color-mix(in srgb,var(--lwb-accent) 9%,transparent);box-shadow:inset 2px 0 0 var(--lwb-accent)}
.lwb-course-bar{width:3px;height:24px;border-radius:999px;flex:none}
.lwb-course-text{min-width:0;flex:1}
.lwb-course-name{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lwb-course.is-active .lwb-course-name{font-weight:600}
.lwb-course-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.lwb-docs-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 4px;border-top:1px solid var(--dsw-alias-border-l1);margin-top:4px}
.lwb-doc-list{flex:1;min-height:0;overflow:auto;padding:2px 8px 10px}
.lwb-doc{display:flex;align-items:flex-start;gap:7px;padding:6px;border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-secondary);margin-bottom:2px}
.lwb-doc:hover{background:var(--dsw-alias-bg-layer-2)}
.lwb-doc.is-active{background:color-mix(in srgb,var(--lwb-accent) 9%,transparent);color:var(--dsw-alias-label-primary);box-shadow:inset 2px 0 0 color-mix(in srgb,var(--lwb-accent) 75%,transparent)}
.lwb-doc-text{min-width:0;flex:1}
.lwb-doc-name{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lwb-doc.is-active .lwb-doc-name{font-weight:600;color:var(--dsw-alias-label-primary)}
.lwb-doc-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lwb-empty-box{margin:8px 4px;padding:16px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;text-align:center;display:flex;flex-direction:column;gap:8px;align-items:center}
.lwb-upload{padding:6px 6px;margin-bottom:4px}
.lwb-upload-name{flex:1;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.lwb-progress{height:3px;border-radius:999px;background:var(--dsw-alias-border-l1);overflow:hidden;margin-top:5px}
.lwb-progress-bar{height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s}
.lwb-splitter{position:absolute;top:0;right:-3px;width:6px;height:100%;cursor:col-resize;z-index:5}
.lwb-splitter:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,transparent)}

.lwb-main{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base)}
.lwb-reader{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.lwb-empty-page{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;padding:24px}
.lwb-empty-icon{width:48px;height:48px;border-radius:14px;background:var(--dsw-alias-bg-layer-2);display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary)}
.lwb-empty-title{margin:0;font-size:14px;font-weight:600}
.lwb-toolbar{flex:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.lwb-toolbar-title{display:flex;align-items:center;gap:6px;min-width:0;flex:1;color:var(--dsw-alias-label-primary)}
.lwb-toolbar-title .lwb-ellipsis{font-size:12.5px;font-weight:500}
.lwb-toolbar-group{display:flex;align-items:center;gap:2px}
.lwb-page-input{width:42px;height:24px;text-align:center;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12px;outline:none}
.lwb-zoom-btn{min-width:34px;font-size:11.5px}
.lwb-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;display:inline-block}
.lwb-extract{flex:none;padding:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1)}
.lwb-scroll{flex:1;min-height:0;overflow:auto;position:relative}
.lwb-page-wrap{display:flex;justify-content:center;padding:16px 24px 24px;min-height:100%}
.lwb-page{position:relative;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.14);flex:none}
.lwb-canvas{display:block}
.lwb-page .textLayer{position:absolute;inset:0;overflow:hidden;line-height:1;text-align:initial;-webkit-text-size-adjust:none;text-size-adjust:none;transform-origin:0 0;z-index:2;opacity:1;caret-color:CanvasText}
.lwb-page .textLayer span,.lwb-page .textLayer br{color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0 0}
.lwb-page .textLayer ::selection{background:rgba(111,143,122,.32)}
.lwb-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 82%,transparent);color:var(--dsw-alias-label-secondary);font-size:12px;z-index:6;text-align:center;padding:20px}
.lwb-overlay-error{color:var(--dsw-alias-label-primary)}
.lwb-rendering{position:absolute;inset:0;background:color-mix(in srgb,var(--dsw-alias-bg-base) 25%,transparent);pointer-events:none}
.lwb-selection-bar{position:absolute;z-index:20;display:flex;align-items:center;gap:2px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 4px 14px rgba(0,0,0,.16)}
.lwb-sel-btn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;padding:4px 8px;border-radius:6px;cursor:pointer;white-space:nowrap}
.lwb-sel-btn:hover{background:var(--dsw-alias-bg-layer-2)}
.lwb-reader-foot{flex:none;display:flex;justify-content:space-between;gap:10px;padding:3px 12px;font-size:10.5px;color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.lwb-md-scroll{flex:1;min-height:0;overflow:auto;position:relative;padding:20px 28px 48px}
.lwb-md-content{max-width:820px;margin:0 auto}
.lwb-md-content.lwb-answer{font-size:14px;line-height:1.9}
.lwb-md-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:64px 24px;color:var(--dsw-alias-label-secondary);text-align:center}

.lwb-chat{flex:none;display:flex;flex-direction:column;min-width:0;border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);position:relative}
.lwb-chat-collapsed{width:44px;align-items:center;padding-top:12px}
.lwb-chat-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.lwb-chat-title{display:flex;align-items:center;gap:7px;min-width:0}
.lwb-chat-mark{width:24px;height:24px;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);display:flex;align-items:center;justify-content:center;flex:none}
.lwb-chat-name{font-size:12.5px;font-weight:600;line-height:1.2}
.lwb-chat-scroll{flex:1;min-height:0;overflow:auto;padding:12px}
.lwb-chat-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:28px 8px}
.lwb-quick{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:8px}
.lwb-quick-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:999px;font-size:11.5px;padding:4px 10px;cursor:pointer}
.lwb-quick-btn:hover{border-color:var(--dsw-alias-brand-primary)}
.lwb-messages{display:flex;flex-direction:column;gap:12px}
.lwb-msg-user{display:flex;flex-direction:column;align-items:flex-end;gap:4px}
.lwb-bubble{max-width:92%;border-radius:14px 14px 4px 14px;background:linear-gradient(135deg,var(--lwb-accent),color-mix(in srgb,var(--lwb-accent) 55%,var(--lwb-accent-2)));color:#fff;padding:7px 11px;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word;box-shadow:0 2px 8px color-mix(in srgb,var(--lwb-accent) 18%,transparent)}
.lwb-quote{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:5px 8px;max-width:92%;font-size:11.5px;color:var(--dsw-alias-label-secondary);display:flex;flex-direction:column;gap:2px}
.lwb-quote-text{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;word-break:break-word}
.lwb-msg-assistant{display:flex;gap:7px}
.lwb-assistant-mark{width:20px;height:20px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);display:flex;align-items:center;justify-content:center;flex:none;margin-top:2px}
.lwb-answer{min-width:0;flex:1;font-size:13px;line-height:1.8;word-break:break-word;overflow-wrap:anywhere}
.lwb-answer>*:first-child{margin-top:0}
.lwb-answer>*:last-child{margin-bottom:0}
.lwb-answer p{margin:.5em 0}
.lwb-answer h1,.lwb-answer h2,.lwb-answer h3,.lwb-answer h4{font-size:1.05em;margin:.9em 0 .35em;font-weight:650;line-height:1.5}
.lwb-answer ul,.lwb-answer ol{margin:.4em 0;padding-left:1.3em}
.lwb-answer ul{list-style:disc}.lwb-answer ol{list-style:decimal}
.lwb-answer li{margin:.18em 0}
.lwb-answer strong{font-weight:650}
.lwb-answer code{font-family:var(--dsw-font-mono,monospace);font-size:.88em;background:var(--dsw-alias-bg-layer-2);border-radius:4px;padding:1px 4px}
.lwb-answer pre{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;overflow:auto;margin:.6em 0}
.lwb-answer pre code{background:transparent;padding:0}
.lwb-answer table{border-collapse:collapse;width:100%;margin:.6em 0;font-size:12px;display:block;overflow-x:auto}
.lwb-answer th,.lwb-answer td{border:1px solid var(--dsw-alias-border-l2);padding:4px 6px;text-align:left;vertical-align:top}
.lwb-answer th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.lwb-answer blockquote{margin:.6em 0;padding-left:10px;border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.lwb-answer a{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px}
.lwb-caret{display:inline-block;width:5px;height:14px;margin-left:2px;vertical-align:-2px;background:var(--dsw-alias-brand-primary);animation:lwb-blink 1s steps(2,start) infinite}
@keyframes lwb-blink{to{visibility:hidden}}
.lwb-chat-error{display:flex;gap:6px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;padding:8px 10px;font-size:12px;color:var(--dsw-alias-label-primary)}
.lwb-chat-error p{margin:0 0 4px}
.lwb-chat-error svg{flex:none;color:var(--dsw-alias-state-error-primary);margin-top:2px}
.lwb-composer{flex:none;border-top:1px solid var(--dsw-alias-border-l1);padding:8px 10px 10px}
.lwb-context{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-bottom:5px;min-height:14px}
.lwb-quote-draft{max-width:100%;margin-bottom:6px;flex-direction:row;align-items:flex-start;gap:6px}
.lwb-quote-draft .lwb-quote-text{flex:1}
.lwb-input-box{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);padding:4px 6px 5px}
.lwb-input-box:focus-within{border-color:var(--dsw-alias-brand-primary)}
.lwb-textarea{display:block;width:100%;min-height:34px;max-height:160px;resize:none;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.6;padding:4px 3px;font-family:inherit}
.lwb-textarea::placeholder{color:var(--dsw-alias-label-secondary);opacity:.8}
.lwb-input-actions{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:1px 1px 0}
.lwb-quick-inline{display:flex;gap:2px;flex-wrap:wrap}
.lwb-chip{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:10.5px;padding:2px 5px;border-radius:5px;cursor:pointer}
.lwb-chip:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.lwb-send{height:26px;min-width:28px;padding:0 9px}
.lwb-resize-hit{position:absolute;left:-3px;top:0;width:6px;height:100%;cursor:col-resize}
.lwb-resize-hit:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,transparent)}
.lwb-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:50;max-width:70vw;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:7px 12px;font-size:12px;box-shadow:0 6px 18px rgba(0,0,0,.16)}
.lwb-spin{display:inline-block;width:13px;height:13px;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);border-radius:999px;animation:lwb-rotate .8s linear infinite}
@keyframes lwb-rotate{to{transform:rotate(360deg)}}

/* 高亮与笔记 */
.lwb-hl{position:absolute;z-index:1;opacity:.3;border-radius:2px;pointer-events:none}
.lwb-hl-note{opacity:.42;box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent)}
.lwb-hl-underline{opacity:1;border-radius:0;border-bottom:2px solid currentColor}
.lwb-icon-btn.is-active{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.lwb-page-sticky{cursor:crosshair}
.lwb-pin{position:absolute;z-index:3;width:18px;height:18px;margin:0;padding:0;transform:translate(-50%,-50%);border-radius:999px;border:1px solid var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,#fff);cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.22);display:flex;align-items:center;justify-content:center}
.lwb-pin::after{content:"";width:6px;height:6px;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.lwb-pin:hover{transform:translate(-50%,-50%) scale(1.15)}
.lwb-answer-actions{display:flex;justify-content:flex-end;margin-top:2px;opacity:.75}
.lwb-answer-actions:hover{opacity:1}
.lwb-notes-tools{flex:none;display:flex;justify-content:flex-end;padding:6px 10px 2px;border-bottom:1px dashed var(--dsw-alias-border-l1)}
.lwb-notes-section{display:flex;flex-direction:column;gap:6px}
.lwb-note-card{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);overflow:hidden}
.lwb-note-card-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;font-size:10.5px;color:var(--dsw-alias-label-secondary);border-bottom:1px dashed var(--dsw-alias-border-l1)}
.lwb-note-card-body{padding:7px 9px;font-size:12px;line-height:1.7;max-height:240px;overflow:auto}
/* Markdown 正文里的批注标记 */
.lwb-md-hl{background:color-mix(in srgb,#e0b95c 45%,transparent);color:inherit;border-radius:2px;padding:0 1px}
.lwb-md-ul{text-decoration:underline;text-decoration-color:#5b7f9e;text-decoration-thickness:2px;text-underline-offset:3px;color:inherit}
.lwb-md-note{border-bottom:1px dashed color-mix(in srgb,var(--dsw-alias-brand-primary) 65%,transparent);cursor:help}
.lwb-md-pin{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;margin:0 2px;padding:0;border-radius:999px;border:1px solid var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);color:var(--dsw-alias-brand-primary);cursor:pointer;vertical-align:-3px}
.lwb-md-pin:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 32%,transparent)}
.lwb-note-btn{gap:4px}
.lwb-note-count{font-size:10px;min-width:15px;height:15px;line-height:15px;text-align:center;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);padding:0 4px}
.lwb-main{position:relative}
.lwb-notes{position:absolute;top:48px;right:12px;bottom:14px;width:300px;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 10px 28px rgba(0,0,0,.18);z-index:40;overflow:hidden}
.lwb-notes-head{flex:none;display:flex;align-items:center;justify-content:space-between;padding:8px 8px 8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.lwb-notes-list{flex:1;min-height:0;overflow:auto;padding:8px 10px 12px;display:flex;flex-direction:column;gap:8px}
.lwb-note-item{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:7px 9px;background:var(--dsw-alias-bg-base)}
.lwb-note-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.lwb-note-text{margin-top:4px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.lwb-note-comment{margin-top:5px;padding-top:5px;border-top:1px dashed var(--dsw-alias-border-l1);font-size:12px;line-height:1.6;white-space:pre-wrap;color:var(--dsw-alias-label-primary)}
.lwb-mini-btn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font-size:11px;padding:2px 5px;border-radius:5px;cursor:pointer}
.lwb-mini-btn:hover{background:var(--dsw-alias-bg-layer-2)}

/* 编辑 Markdown */
.lwb-md-editing{padding:14px 20px 20px}
.lwb-editor-hint{margin:0 0 8px}
.lwb-md-editor{display:block;width:100%;min-height:calc(100vh - 320px);resize:vertical;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-mono,monospace);font-size:13px;line-height:1.75;padding:10px 12px;outline:none;white-space:pre-wrap}
.lwb-md-editor:focus{border-color:var(--dsw-alias-brand-primary)}
.lwb-dirty{color:var(--dsw-alias-state-warning-primary,#d08b2c)}

/* 回答模式 */
.lwb-modes{display:flex;gap:3px;margin-bottom:6px;flex-wrap:wrap}
.lwb-mode{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font-size:10.5px;padding:2px 8px;border-radius:999px;cursor:pointer}
.lwb-mode:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.lwb-mode.is-active{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.lwb-mode:disabled{opacity:.4;cursor:not-allowed}
.lwb-mode-sep{width:1px;height:12px;background:var(--dsw-alias-border-l1);align-self:center;margin:0 2px}

/* 写笔记卡片 */
.lwb-composer-mask{position:absolute;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--dsw-alias-bg-base) 45%,transparent);padding:20px}
.lwb-composer-card{width:min(480px,100%);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,.24);padding:12px;display:flex;flex-direction:column;gap:8px}
.lwb-composer-head{display:flex;align-items:center;justify-content:space-between}
.lwb-composer-quote{max-height:88px;overflow:auto;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);border-left:2px solid var(--dsw-alias-border-l2);padding-left:8px;white-space:pre-wrap}
.lwb-composer-area{min-height:88px;max-height:200px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px;resize:vertical}
.lwb-composer-actions{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lwb-jump-flash{animation:lwb-flash 1.8s ease-out}
@keyframes lwb-flash{0%{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,transparent)}100%{background:transparent}}
.lwb-selection-bar{max-width:min(94%,560px);overflow-x:auto;overflow-y:hidden}
.lwb-cite-row{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:4px}
.lwb-cite-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-brand-primary);font-size:10.5px;padding:1px 7px;border-radius:999px;cursor:pointer}
.lwb-cite-btn:hover{background:var(--dsw-alias-bg-layer-2)}

/* 学习计划 */
.lwb-modal-mask{position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.34);display:flex;align-items:center;justify-content:center;padding:24px}
.lwb-modal{width:min(560px,100%);max-height:86vh;overflow:auto;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,.28);padding:16px;display:flex;flex-direction:column;gap:10px}
.lwb-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.lwb-modal-actions{justify-content:flex-end;margin-top:4px}
.lwb-form-row{display:flex;flex-direction:column;gap:5px}
.lwb-chip-row{display:flex;gap:4px;flex-wrap:wrap}
.lwb-plan-concern{min-height:48px;max-height:96px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px}
.lwb-plan-note{margin:0;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-primary);border-left:2px solid var(--lwb-accent);padding-left:8px}
.lwb-plan-focus{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:10px;border:1px dashed color-mix(in srgb,var(--lwb-accent) 28%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--lwb-accent) 4%,transparent)}
.lwb-plan-focus-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lwb-plan-focus .lwb-pill{white-space:normal;height:auto;line-height:1.35;padding:3px 8px}
.lwb-check-row{display:flex;align-items:flex-start;gap:6px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);cursor:pointer}
.lwb-check-row input{margin:2px 0 0;accent-color:var(--lwb-accent);flex:none}
.lwb-plan-minutes{margin-top:2px}
.lwb-minutes-input{width:76px;height:28px;flex:none;padding:0 7px}
.lwb-plan-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.lwb-plan-today{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:7px 9px;display:flex;flex-direction:column;gap:4px}
.lwb-plan-tasks{display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-primary)}
.lwb-plan-stages{display:flex;flex-direction:column;gap:8px}
.lwb-plan-stage{display:flex;gap:8px;align-items:flex-start}
.lwb-plan-stage-no{flex:none;width:18px;height:18px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);font-size:10.5px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.lwb-plan-stage-title{font-size:12.5px;font-weight:600}
.lwb-plan-stage-text{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary)}
.lwb-plan-today{border:1px solid color-mix(in srgb,var(--lwb-accent) 18%,var(--dsw-alias-border-l1));border-radius:12px;background:linear-gradient(135deg,color-mix(in srgb,var(--lwb-accent) 7%,var(--dsw-alias-bg-layer-1)),color-mix(in srgb,var(--lwb-accent-2) 5%,var(--dsw-alias-bg-layer-1)));padding:10px 11px;display:flex;flex-direction:column;gap:7px}
.lwb-plan-today-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lwb-plan-status{font-size:10px;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.lwb-plan-status.is-done{color:#0f9f6e}
.lwb-plan-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.lwb-plan-stat{display:flex;flex-direction:column;align-items:center;gap:0;padding:6px 4px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 72%,transparent);border:1px solid color-mix(in srgb,var(--lwb-accent) 10%,transparent)}
.lwb-plan-stat b{font-size:17px;line-height:1.15;color:var(--lwb-accent);font-weight:700}
.lwb-plan-stat span{font-size:9.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.lwb-report{position:relative;overflow:hidden;border:1px solid color-mix(in srgb,var(--lwb-accent) 16%,var(--dsw-alias-border-l1));border-radius:13px;background:var(--dsw-alias-bg-layer-1);padding:12px 12px 10px;display:flex;flex-direction:column;gap:9px;box-shadow:0 4px 14px color-mix(in srgb,var(--lwb-accent) 8%,transparent)}
.lwb-report::before{content:"";position:absolute;inset:0 0 auto;height:3px;background:linear-gradient(90deg,var(--lwb-accent),var(--lwb-accent-2),var(--lwb-accent-3))}
.lwb-report-empty{background:linear-gradient(135deg,color-mix(in srgb,var(--lwb-accent) 6%,var(--dsw-alias-bg-layer-1)),color-mix(in srgb,var(--lwb-accent-2) 5%,var(--dsw-alias-bg-layer-1)))}
.lwb-report-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:2px}
.lwb-report-title{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:700;color:var(--dsw-alias-label-primary)}
.lwb-report-tag{font-size:9.5px;padding:2px 7px;border-radius:999px;background:color-mix(in srgb,var(--lwb-accent) 11%,transparent);color:var(--lwb-accent);white-space:nowrap}
.lwb-report-tag.is-fallback{background:color-mix(in srgb,var(--lwb-accent-3) 14%,transparent);color:#a16207}
.lwb-report-block{display:flex;flex-direction:column;gap:3px}
.lwb-report-label{font-size:9.5px;letter-spacing:.08em;font-weight:700;color:var(--lwb-accent);text-transform:uppercase}
.lwb-report-text{margin:0;font-size:12px;line-height:1.68;color:var(--dsw-alias-label-primary);white-space:pre-wrap}
.lwb-report-tasks{display:flex;flex-direction:column;gap:6px}
.lwb-report-task{border-left:2px solid color-mix(in srgb,var(--lwb-accent) 45%,transparent);padding:2px 0 2px 8px}
.lwb-report-task-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.lwb-report-task-no{width:15px;height:15px;border-radius:999px;background:linear-gradient(135deg,var(--lwb-accent),var(--lwb-accent-2));color:#fff;font-size:9px;display:inline-flex;align-items:center;justify-content:center;flex:none}
.lwb-report-task-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.lwb-report-minutes{margin-left:auto;font-size:9.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.lwb-report-task-detail{font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);margin-top:2px}
.lwb-report-focus{display:flex;flex-direction:column;gap:4px}
.lwb-focus-pill{background:color-mix(in srgb,var(--lwb-accent) 7%,transparent);border-color:color-mix(in srgb,var(--lwb-accent) 18%,transparent)}
.lwb-report-actions{display:flex;justify-content:flex-end;margin-top:1px}
.lwb-plan-actions{display:flex;justify-content:space-between;gap:8px;align-items:center}

/* 掌握情况 / 知识卡 */
.lwb-card-filters{flex:none;display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.lwb-review-start{margin-left:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 9px}
.lwb-review-start:disabled{opacity:.45;cursor:not-allowed}
.lwb-cards-scroll{flex:1;min-height:0;overflow:auto;padding:10px 10px 16px;display:flex;flex-direction:column;gap:8px}
.lwb-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);padding:8px 10px;display:flex;flex-direction:column;gap:4px}
.lwb-card.is-editing{gap:6px}
.lwb-card-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.lwb-card-badge{font-size:10px;line-height:1;border:1px solid currentColor;border-radius:999px;padding:2px 6px;opacity:.9}
.lwb-card-front{font-size:12.5px;font-weight:600;line-height:1.55;word-break:break-word}
.lwb-card-back{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap}
.lwb-card-actions{justify-content:flex-end;margin-top:2px;gap:2px}
.lwb-card-edit{min-height:76px;max-height:180px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px}

/* 小测 */
.lwb-quiz{border:1px solid var(--dsw-alias-border-l2);border-radius:11px;padding:10px;background:var(--dsw-alias-bg-base);display:flex;flex-direction:column;gap:7px}
.lwb-quiz-head{display:flex;align-items:center;justify-content:space-between}
.lwb-quiz-front{font-size:13px;font-weight:600;line-height:1.55}
.lwb-quiz-question{border-left:2px solid var(--dsw-alias-brand-primary);padding:2px 0 2px 8px;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-primary)}
.lwb-quiz-answer{min-height:76px;max-height:180px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px}
.lwb-quiz-actions{justify-content:flex-end;gap:4px}
.lwb-quiz-self{display:flex;align-items:center;gap:2px;flex-wrap:wrap;border-top:1px dashed var(--dsw-alias-border-l1);padding-top:6px}
.lwb-quiz-result{display:flex;flex-direction:column;gap:5px}
.lwb-quiz-score{font-size:13px;font-weight:600;border-radius:8px;padding:5px 9px;border:1px solid var(--dsw-alias-border-l2)}
.lwb-quiz-score.is-good{color:var(--dsw-alias-state-success-primary,#3f7a52);border-color:currentColor;background:color-mix(in srgb,currentColor 10%,transparent)}
.lwb-quiz-score.is-bad{color:var(--dsw-alias-state-warning-primary,#c08a2c);border-color:currentColor;background:color-mix(in srgb,currentColor 10%,transparent)}
.lwb-quiz-reason{margin:0;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-primary);white-space:pre-wrap}
`;

/* ---------------- 插件导出 ---------------- */

const ZH = { panel: "学习工作台", title: "学习工作台", subtitle: "课程资料、PDF 阅读与 AI 助教" };
const EN = { panel: "Learning workbench", title: "Learning workbench", subtitle: "Course material, PDF reading, and an AI tutor" };

export const inject = ["slots", "locale"];

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, "zh", ZH), "learning-workbench/locale-zh");
  ctx.effect(() => ctx.locale.register(NS, "en", EN), "learning-workbench/locale-en");
  const t = ctx.locale.bind(NS);

  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: PANEL_ID }, WorkbenchPage),
  );
  ctx.slots.inject("sidebar.panellist", () =>
    ctx.slots.register(
      { name: "sidebar.panellist", id: PANEL_ID, order: 18, label: () => t("panel") },
      (props) => h(IconBook, { size: typeof props.size === "number" ? props.size : 20 }),
    ),
  );
}
