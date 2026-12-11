import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const appPkg = "C:/Users/张静怡/OneDrive/Desktop/个人学习工作台/ai-learning-workspace/package.json";
const requireFromApp = createRequire(appPkg);
const React = requireFromApp("react");
const { createRoot } = requireFromApp("react-dom/client");

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: "http://127.0.0.1:32083/",
  pretendToBeVisual: true,
});
const { window } = dom;
window.Element.prototype.scrollIntoView = () => {};
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.window = window;
globalThis.document = window.document;
globalThis.ResizeObserver = window.ResizeObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "localStorage", {
  value: window.localStorage,
  configurable: true,
});

const routes = {
  "/learning-workbench/health": {
    ok: true,
    model: { provider: "deepseek-account", model: "deepseek-flash" },
    counts: { courses: 1, documents: 0 },
  },
  "/learning-workbench/state": {
    courses: [
      {
        id: "course-1",
        name: "微观经济学（测试）",
        description: "",
        color: "#6f8f7a",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    documents: [
      {
        id: "doc-1",
        courseId: "course-1",
        name: "课堂讲义.docx",
        size: 2048,
        format: "docx",
        ext: ".docx",
        pageCount: 0,
        hasText: false,
        hasMarkdown: true,
        markdownChars: 120,
        progress: { page: 1, zoom: 1 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  },
  "/learning-workbench/documents/markdown?id=doc-1": "# 需求与供给\n\n需求定律：价格上升，需求量减少。",
  "/learning-workbench/chat?courseId=course-1&documentId=doc-1": { messages: [] },
  "/learning-workbench/annotations?documentId=doc-1": {
    annotations: [
      { id: "ann-1", documentId: "doc-1", page: 1, type: "underline", text: "需求与供给 需求定律", comment: "", rects: [] },
      { id: "ann-2", documentId: "doc-1", page: 1, type: "highlight", text: "价格上升", comment: "", rects: [] },
    ],
  },
  "/learning-workbench/notes?courseId=course-1&documentId=doc-1": { notes: [] },
  "/learning-workbench/cards?courseId=course-1": {
    cards: [
      {
        id: "card-1",
        courseId: "course-1",
        documentId: "doc-1",
        page: 1,
        front: "需求定律是什么？",
        back: "价格上升，需求量减少。",
        sourceText: "",
        tags: [],
        noteId: null,
        box: 1,
        ease: 2.5,
        intervalDays: 1,
        reps: 1,
        lapses: 0,
        dueAt: new Date(Date.now() + 86400000).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        level: "learning",
        due: false,
      },
    ],
    summary: { total: 1, due: 0, weak: 0, mastered: 0 },
  },
  "/learning-workbench/plan?courseId=course-1": {
    plan: null,
    stats: { documents: 1, pages: 4, cards: 1, mastered: 0, weak: 0, due: 0 },
    daysLeft: null,
  },
};

globalThis.fetch = async (url) => {
  const parsed = new URL(String(url), "http://127.0.0.1:32083");
  const key = parsed.pathname + (parsed.search || "");
  const body = routes[key] ?? routes[parsed.pathname];
  if (typeof body === "string") {
    return new Response(body, { status: 200, headers: { "content-type": "text/markdown" } });
  }
  const payload = body ?? { error: { message: "not found: " + key } };
  return new Response(JSON.stringify(payload), {
    status: payload.error ? 404 : 200,
    headers: { "content-type": "application/json" },
  });
};

let captured = null;
window.__ModuleLoader__ = {
  load(spec) {
    captured = spec;
  },
};

await import(
  pathToFileURL(
    "C:/Users/张静怡/OneDrive/Desktop/个人学习工作台/learning-workbench-plugin/client.js",
  ).href
);

const plugin = captured.factory((name) => {
  if (name === "react") return React;
  throw new Error("unexpected require: " + name);
});

let pageComponent = null;
const ctx = {
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: {
    inject(slot, callback) {
      return callback();
    },
    register(options, component) {
      if (options.name === "main") pageComponent = component;
      return () => {};
    },
  },
  effect(callback) {
    callback();
    return () => {};
  },
};

plugin.apply(ctx);
if (!pageComponent) throw new Error("main panel component was not registered");

const container = document.getElementById("root");
const root = createRoot(container);
await React.act(async () => {
  root.render(React.createElement(pageComponent, {}));
});
await React.act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 120));
});

const html = container.innerHTML;
const checks = [
  ["renders page shell", html.includes("学习工作台")],
  ["renders brand subtitle", html.includes("AI Learning Workspace")],
  ["renders course from state", html.includes("微观经济学（测试）")],
  ["renders text reader", html.includes("文本阅读")],
  ["renders converted content", html.includes("需求定律")],
  ["renders cross-paragraph underline", html.includes('class="lwb-md-ul"')],
  ["renders highlight", html.includes('class="lwb-md-hl"')],
  ["shows AI panel", html.includes("AI 助教")],
  ["shows underline hint", html.includes("下划线")],
  ["shows mode switch", html.includes("资料+补充")],
  ["shows whole-doc toggle", html.includes("整本资料")],
  ["shows plan entry", html.includes("制定学习计划")],
  ["shows companion entry", html.includes("打开旁注页")],
];

/* 自选配色：打开取色器，选海蓝，确认 CSS 变量与本地保存都更新 */
const themeButton = container.querySelector(".lwb-theme-btn");
checks.push(["shows theme picker", Boolean(themeButton) && html.includes("配色")]);
if (themeButton) {
  await React.act(async () => {
    themeButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
  const swatch = [...container.querySelectorAll(".lwb-theme-swatch")].find((node) => node.getAttribute("title") === "海蓝");
  if (swatch) {
    await React.act(async () => {
      swatch.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
  }
  const pageNode = container.querySelector(".lwb-page");
  checks.push(["applies custom accent", Boolean(pageNode) && pageNode.style.getPropertyValue("--lwb-accent") === "#2563eb"]);
  checks.push(["saves custom accent", window.localStorage.getItem("alw.accent") === "#2563eb"]);
  await React.act(async () => {
    themeButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

/* 打开学习计划问卷 */
const planEntry = container.querySelector(".lwb-plan-card");
if (planEntry) {
  await React.act(async () => {
    planEntry.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}
const planHtml = container.innerHTML;
checks.push(["opens plan survey", planHtml.includes("考试日期")]);
checks.push(["shows plan generate button", planHtml.includes("生成我的计划")]);

const planClose = [...container.querySelectorAll("button")].find((node) => (node.getAttribute("title") || "") === "关闭");
if (planClose) {
  await React.act(async () => {
    planClose.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

/* 切到「掌握」面板，验证知识卡渲染 */
const toggle = [...container.querySelectorAll("button")].find((node) => (node.getAttribute("title") || "") === "掌握情况与今日复习");
if (toggle) {
  await React.act(async () => {
    toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
}
const cardsHtml = container.innerHTML;
checks.push(["opens mastery panel", cardsHtml.includes("掌握情况")]);
checks.push(["renders knowledge card", cardsHtml.includes("需求定律是什么？")]);
checks.push(["shows review action", cardsHtml.includes("开始复习")]);
checks.push(["shows card level", cardsHtml.includes("在学")]);

for (const [label, passed] of checks) console.log(passed ? "PASS" : "FAIL", "-", label);
console.log("html length:", html.length, "->", cardsHtml.length);
if (checks.some(([, passed]) => !passed)) process.exit(1);
