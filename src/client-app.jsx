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

function sumPages(items) {
  return items.map((item) => Number(item) || 0).join(" + ");
}

/* ---------------- 轻量 Markdown 渲染 ---------------- */

function renderInline(text, prefix) {
  const nodes = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = prefix + "-i" + index;
    index += 1;
    if (token.startsWith("**")) {
      nodes.push(h("strong", { key }, token.slice(2, -2)));
    } else if (token.startsWith("`")) {
      nodes.push(h("code", { key }, token.slice(1, -1)));
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        nodes.push(h("a", { key, href: linkMatch[2], target: "_blank", rel: "noreferrer" }, linkMatch[1]));
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function Markdown(props) {
  const source = String(props.text || "");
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
      blocks.push(h("pre", { key: "pre-" + blocks.length }, h("code", null, code.join("\n"))));
      continue;
    }

    // 标题
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(h("h" + level, { key: "h-" + blocks.length }, renderInline(heading[2], "h-" + blocks.length)));
      index += 1;
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      blocks.push(h("hr", { key: "hr-" + blocks.length }));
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
      blocks.push(h("blockquote", { key: "q-" + blocks.length }, renderInline(quote.join(" "), "q-" + blocks.length)));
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
      blocks.push(
        h(
          "table",
          { key: "t-" + blocks.length },
          h("thead", null, h("tr", null, header.map((cell, cellIndex) => h("th", { key: cellIndex }, renderInline(cell, "th" + cellIndex))))),
          h(
            "tbody",
            null,
            rows.map((row, rowIndex) =>
              h(
                "tr",
                { key: rowIndex },
                header.map((_, cellIndex) =>
                  h("td", { key: cellIndex }, renderInline(row[cellIndex] || "", "td" + rowIndex + "-" + cellIndex)),
                ),
              ),
            ),
          ),
        ),
      );
      continue;
    }

    // 列表
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const items = [];
      while (index < lines.length) {
        const nextBullet = /^\s*[-*+]\s+(.*)$/.exec(lines[index]);
        const nextOrdered = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index]);
        if (isOrdered ? !nextOrdered : !nextBullet) break;
        items.push(isOrdered ? nextOrdered[1] : nextBullet[1]);
        index += 1;
      }
      const listTag = isOrdered ? "ol" : "ul";
      const keyBase = "list-" + blocks.length;
      blocks.push(
        h(
          listTag,
          { key: keyBase },
          items.map((item, itemIndex) => h("li", { key: itemIndex }, renderInline(item, keyBase + "-" + itemIndex))),
        ),
      );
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
    const text = paragraph.join(" ");
    blocks.push(h("p", { key: "p-" + blocks.length }, renderInline(text, "p-" + blocks.length)));
  }

  return h("div", { className: "lwb-markdown" }, blocks.length ? blocks : h("p", null, source));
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

function Spinner(props) {
  return h("span", { className: "lwb-spin", "aria-hidden": true, style: props.style });
}

/* ---------------- 课程与资料 ---------------- */

function Sidebar(props) {
  const {
    courses, documents, courseId, docId, onPickCourse, onCreateCourse, onDeleteCourse,
    onPickDoc, onUpload, onDeleteDoc, uploads, collapsed, onToggle, width, onResizeStart,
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
        h("p", { className: "lwb-tiny" }, "支持 PDF / DOCX / PPTX / TXT / Markdown。非 PDF 会自动转成 Markdown 阅读。"),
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

function Reader(props) {
  const { doc, page, zoom, onPageChange, onZoomChange, onSelectionAsk, onSelectionQuote, onTextReady, onError } = props;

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
    setSelection({
      text: text.slice(0, 3000),
      left: clamp(rect.left - host.left + rect.width / 2, 120, Math.max(120, pageSize.width - 120)),
      top: top < 64 ? top + rect.height + 10 : top - 8,
      below: top < 64,
    });
  };

  const clearSelection = () => {
    const active = window.getSelection();
    if (active) active.removeAllRanges();
    setSelection(null);
  };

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
    ),

    extract && !extract.saved && extract.done < extract.total
      ? h("div", { className: "lwb-extract" }, "正在建立文本索引 " + extract.done + " / " + extract.total + " 页…（完成后 AI 才能检索全文）")
      : null,

    h("div", { ref: scrollRef, className: "lwb-scroll" },
      h("div", { className: "lwb-page-wrap" },
        h("div", {
          ref: pageRef,
          className: "lwb-page",
          style: { width: pageSize.width || 620, height: pageSize.height || 820 },
          onMouseUp: handleMouseUp,
        },
          h("canvas", { ref: canvasRef, className: "lwb-canvas" }),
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
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("example", selection.text); clearSelection(); } }, "举例"),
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
      h("span", null, "选中文字后可直接向 AI 提问 · ← → 翻页 · 拖动右侧栏可调宽度"),
      h("span", null, page + " / " + (numPages || "—")),
    ),
  );
}

/* ---------------- Markdown 阅读（非 PDF） ---------------- */

const FORMAT_LABELS = { pdf: "PDF", docx: "DOCX", pptx: "PPTX", txt: "TXT", md: "Markdown" };

function MarkdownReader(props) {
  const { doc, onSelectionAsk, onSelectionQuote } = props;
  const [text, setText] = React.useState("");
  const [phase, setPhase] = React.useState("loading");
  const [error, setError] = React.useState(null);
  const [selection, setSelection] = React.useState(null);
  const [reloadToken, setReloadToken] = React.useState(0);
  const scrollRef = React.useRef(null);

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
      ),
      h("span", { className: "lwb-tiny" }, text.length ? text.length + " 字 Markdown" : ""),
    ),
    h(
      "div",
      { ref: scrollRef, className: "lwb-md-scroll", onMouseUp: handleMouseUp },
      phase === "loading"
        ? h("div", { className: "lwb-md-state" }, h(Spinner), h("p", { className: "lwb-hint" }, "正在加载 Markdown…"))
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
      phase === "ready"
        ? h(
            "div",
            { className: "lwb-md-content lwb-answer" },
            h(Markdown, { text }),
          )
        : null,
      selection
        ? h(
            "div",
            {
              className: "lwb-selection-bar",
              style: { left: selection.left, top: selection.top, transform: "translate(-50%, -100%)" },
              onMouseDown: (event) => event.preventDefault(),
            },
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("explain", selection.text); clearSelection(); } }, "解释"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("summarize", selection.text); clearSelection(); } }, "总结"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionAsk("example", selection.text); clearSelection(); } }, "举例"),
            h("button", { className: "lwb-sel-btn", onClick: () => { onSelectionQuote(selection.text); clearSelection(); } }, "提问"),
          )
        : null,
    ),
    h(
      "div",
      { className: "lwb-reader-foot" },
      h("span", null, "Markdown 阅读 · 选中文字可直接向 AI 提问"),
      h("span", null, FORMAT_LABELS[doc.format] || doc.format),
    ),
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

function ChatPanel(props) {
  const {
    messages, streaming, streamText, chatError, doc, page, model,
    quote, onClearQuote, onSend, onStop, onClearChat, onQuick, onOpenKeyHelp,
    width, onResizeStart, collapsed, onToggle,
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
          h("p", { className: "lwb-empty-title" }, hasDoc ? "围绕当前资料提问" : "选择资料后提问"),
          h("p", { className: "lwb-hint" }, "AI 会优先依据你上传的课程资料回答，并标出页码范围；资料没有依据时会明确说明。"),
          h("div", { className: "lwb-quick" },
            QUICK_PROMPTS.map((item) => h("button", {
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
          return h("div", { key: message.id, className: "lwb-msg lwb-msg-assistant" },
            h("div", { className: "lwb-assistant-mark" }, h(IconSpark, { size: 12 })),
            h("div", { className: "lwb-answer" },
              h(Markdown, { text: message.content }),
              message.interrupted ? h("p", { className: "lwb-tiny" }, "（此回答被中断，内容可能不完整）") : null,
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
                : h("span", { className: "lwb-tiny" }, "正在检索课程资料并思考…"),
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
      h("div", { className: "lwb-context" },
        hasDoc ? h("span", { className: "lwb-ellipsis", title: doc.name }, "《" + doc.name + "》") : h("span", null, "未打开资料"),
        hasDoc ? h("span", null, doc.format !== "pdf" ? "Markdown 阅读" : "第 " + page + " 页") : null,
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
          placeholder: hasDoc ? "针对当前资料提问，Enter 发送，Shift+Enter 换行" : "先选择一份资料，再开始提问",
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
            QUICK_PROMPTS.slice(0, 3).map((item) => h("button", {
              key: item.intent,
              className: "lwb-chip",
              onClick: () => onQuick(item.question, item.intent),
            }, item.label)),
          ),
          streaming
            ? h("button", { className: "lwb-btn lwb-btn-outline lwb-send", onClick: onStop }, h(IconStop), " 停止")
            : h("button", { className: "lwb-btn lwb-btn-primary lwb-send", title: "发送（Enter）", disabled: !draft.trim() || !hasDoc, onClick: submit }, h(IconSend)),
        ),
      ),
    ),
    h("div", { className: "lwb-resize-hit", onPointerDown: onResizeStart, title: "拖动调整宽度" }),
  );
}

/* ---------------- 主页面 ---------------- */

function WorkbenchPage() {
  const [phase, setPhase] = React.useState("loading");
  const [bootError, setBootError] = React.useState(null);
  const [courses, setCourses] = React.useState([]);
  const [documents, setDocuments] = React.useState([]);
  const [courseId, setCourseId] = React.useState(null);
  const [docId, setDocId] = React.useState(null);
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
    if (!courseId || streaming) return;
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
    if (!docId) {
      notify("请先打开一份资料，再对选中内容提问。");
      return;
    }
    if (!selectedText) return;
    sendQuestion(INTENT_QUESTIONS[intent], intent, selectedText);
  }

  function quick(question, intent) {
    if (!docId) {
      notify("请先选择一份资料。");
      return;
    }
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

  return h("div", { className: "lwb-page" },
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
        doc ? h("span", { className: "lwb-tiny lwb-ellipsis", title: doc.name }, "《" + doc.name + "》 · " + (doc.format !== "pdf" ? "Markdown" : "第 " + page + " 页")) : null,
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
              onSelectionAsk: askSelection,
              onSelectionQuote: (text) => { setQuote(text); setRightCollapsed(false); },
            })
          : h(Reader, {
              doc,
              page,
              zoom,
              onPageChange: setPage,
              onZoomChange: setZoom,
              onSelectionAsk: askSelection,
              onSelectionQuote: (text) => { setQuote(text); setRightCollapsed(false); },
              onTextReady,
              onError: notify,
            }),
      ),

      h(ChatPanel, {
        messages, streaming, streamText, chatError, doc, page, model,
        quote,
        onClearQuote: () => setQuote(""),
        onSend: (question, intent) => sendQuestion(question, intent, ""),
        onStop: stop,
        onClearChat: clearChat,
        onQuick: quick,
        onOpenKeyHelp: () => notify("模型由 Harness 的默认模型设置提供，请在 Harness 设置的 Models 中选择可用模型。"),
        width: rightWidth,
        onResizeStart: startResize("right"),
        collapsed: rightCollapsed,
        onToggle: () => setRightCollapsed((value) => !value),
      }),
    ),

    toast ? h("div", { className: "lwb-toast" }, toast) : null,
  );
}

/* ---------------- 样式 ---------------- */

const CSS = `
.lwb-page *{box-sizing:border-box}
.lwb-page{position:relative;width:100%;height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6;font-family:var(--dsw-font-sans,inherit)}
.lwb-center{align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px}
.lwb-header{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;height:48px;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.lwb-brand{display:flex;align-items:center;gap:8px;min-width:0}
.lwb-brand-mark{width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:8px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);flex:none}
.lwb-brand-name{font-size:13.5px;font-weight:600;line-height:1.2}
.lwb-header-meta{display:flex;align-items:center;gap:12px;min-width:0}
.lwb-tiny{font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.4}
.lwb-pill{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.lwb-dot{width:6px;height:6px;border-radius:999px;background:var(--dsw-alias-state-success-primary)}
.lwb-body{flex:1;min-height:0;display:flex;overflow:hidden}

.lwb-side{flex:none;display:flex;flex-direction:column;min-width:0;border-right:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);position:relative}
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
.lwb-btn-primary{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-brand-primary)}
.lwb-btn-primary:hover:not(:disabled){filter:brightness(1.05);background:var(--dsw-alias-brand-primary)}
.lwb-btn-outline{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.lwb-error-text{margin:6px 0 0;font-size:11.5px;color:var(--dsw-alias-state-error-primary);line-height:1.5}
.lwb-hint{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6}
.lwb-course-list{max-height:34%;overflow:auto;padding:2px 8px 4px}
.lwb-course{display:flex;align-items:center;gap:8px;padding:6px 6px;border-radius:8px;cursor:pointer;margin-bottom:2px}
.lwb-course:hover{background:var(--dsw-alias-bg-layer-2)}
.lwb-course.is-active{background:var(--dsw-alias-bg-layer-2)}
.lwb-course-bar{width:3px;height:24px;border-radius:999px;flex:none}
.lwb-course-text{min-width:0;flex:1}
.lwb-course-name{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lwb-course.is-active .lwb-course-name{font-weight:600}
.lwb-course-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.lwb-docs-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 4px;border-top:1px solid var(--dsw-alias-border-l1);margin-top:4px}
.lwb-doc-list{flex:1;min-height:0;overflow:auto;padding:2px 8px 10px}
.lwb-doc{display:flex;align-items:flex-start;gap:7px;padding:6px;border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-secondary);margin-bottom:2px}
.lwb-doc:hover{background:var(--dsw-alias-bg-layer-2)}
.lwb-doc.is-active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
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
.lwb-bubble{max-width:92%;border-radius:14px 14px 4px 14px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);padding:7px 11px;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word}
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
