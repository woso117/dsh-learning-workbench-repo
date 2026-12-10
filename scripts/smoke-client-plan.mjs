import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const pluginRoot = "C:/Users/张静怡/OneDrive/Desktop/个人学习工作台/learning-workbench-plugin";
const appPkg = "C:/Users/张静怡/OneDrive/Desktop/个人学习工作台/ai-learning-workspace/package.json";
const requireFromApp = createRequire(appPkg);
const React = requireFromApp("react");
const { createRoot } = requireFromApp("react-dom/client");

function localDateKey(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86400000);
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

const today = localDateKey();
const examDate = localDateKey(21);
const course = { id: "course-1", name: "微观经济学（测试）", description: "", color: "#6f8f7a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
const doc = {
  id: "doc-1", courseId: course.id, name: "课堂讲义.docx", size: 2048, format: "docx", ext: ".docx",
  pageCount: 12, hasText: false, hasMarkdown: true, markdownChars: 120,
  progress: { page: 4, zoom: 1 }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};
const plan = {
  examDate, dailyMinutes: 30, level: "concept", status: "seen", concern: "概念太多",
  note: "先搭框架，再补薄弱。", stages: [
    { title: "搭框架", principle: "通读章节，每节存 1-2 张卡。" },
    { title: "精读补卡", principle: "逐节精读，用自己的话写卡。" },
  ],
  focusPoints: ["机会成本", "边际效用递减"],
  reviewIncludeFocus: true,
  startedAt: new Date(Date.now() - 86400000).toISOString(),
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), generatedBy: "ai",
  reports: [{
    id: "report-1", date: today, dayNumber: 2, createdAt: new Date().toISOString(), generatedBy: "ai",
    advice: "明天先清到期卡，再把机会成本讲一遍。",
    tomorrow: [
      { title: "清到期卡", detail: "复习 3 张到期卡，答错就写错因。", minutes: 15 },
      { title: "推进资料", detail: "读《课堂讲义.docx》第 5-8 页，存 2 张卡。", minutes: 25 },
    ],
    focus: ["机会成本"],
  }],
};

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: "http://127.0.0.1:32083/", pretendToBeVisual: true,
});
const { window } = dom;
window.Element.prototype.scrollIntoView = () => {};
window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.window = window;
globalThis.document = window.document;
globalThis.ResizeObserver = window.ResizeObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });

const calls = [];
const routes = {
  "/learning-workbench/health": { ok: true, model: { provider: "deepseek-account", model: "deepseek-flash" }, counts: { courses: 1, documents: 1 } },
  "/learning-workbench/state": { courses: [course], documents: [doc] },
  ["/learning-workbench/documents/markdown?id=" + doc.id]: "# 需求与供给\n\n需求定律：价格上升，需求量减少。",
  ["/learning-workbench/annotations?documentId=" + doc.id]: { annotations: [] },
  ["/learning-workbench/chat?courseId=" + course.id + "&documentId=" + doc.id]: { messages: [] },
  ["/learning-workbench/notes?courseId=" + course.id + "&documentId=" + doc.id]: { notes: [] },
  ["/learning-workbench/cards?courseId=" + course.id]: { cards: [], summary: { total: 0, due: 3, weak: 1, mastered: 0 } },
  ["/learning-workbench/plan?courseId=" + course.id]: {
    plan,
    stats: { documents: 1, pages: 12, cards: 3, mastered: 0, weak: 1, due: 3 },
    daysLeft: 21,
    today: { date: today, pagesToday: 4, cardsReviewed: 3, cardsCreated: 1, questions: 2, notes: 1, annotations: 0 },
  },
};

const nextPlan = {
  ...plan,
  reports: [{
    ...plan.reports[0],
    id: "report-2",
    advice: "重新生成后的建议：明天先做薄弱卡自测，再读下一页。",
    tomorrow: [{ title: "薄弱卡自测", detail: "闭卷测 3 张薄弱卡，连续两次答对才算过。", minutes: 20 }],
  }],
};

let savedPlan = plan;

globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(String(url), "http://127.0.0.1:32083");
  const key = parsed.pathname + (parsed.search || "");
  if (key === "/learning-workbench/plan" && String(options.method || "").toUpperCase() === "PUT") {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ url: key, method: "PUT", body });
    savedPlan = { ...plan, ...body, updatedAt: new Date().toISOString() };
    routes["/learning-workbench/plan?courseId=" + course.id] = {
      ...routes["/learning-workbench/plan?courseId=" + course.id],
      plan: savedPlan,
    };
    return new Response(JSON.stringify({ plan: savedPlan, stats: routes["/learning-workbench/plan?courseId=" + course.id].stats, daysLeft: 21, today: routes["/learning-workbench/plan?courseId=" + course.id].today }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (key === "/learning-workbench/plan/report") {
    calls.push({ url: key, body: options.body ? JSON.parse(options.body) : null });
    return new Response(JSON.stringify({ plan: nextPlan, report: nextPlan.reports[0], stats: routes["/learning-workbench/plan?courseId=" + course.id].stats, daysLeft: 21, today: routes["/learning-workbench/plan?courseId=" + course.id].today }), { status: 200, headers: { "content-type": "application/json" } });
  }
  const body = routes[key] ?? routes[parsed.pathname];
  if (typeof body === "string") return new Response(body, { status: 200, headers: { "content-type": "text/markdown" } });
  const payload = body ?? { error: { message: "not found: " + key } };
  return new Response(JSON.stringify(payload), { status: payload.error ? 404 : 200, headers: { "content-type": "application/json" } });
};

let captured = null;
window.__ModuleLoader__ = { load(spec) { captured = spec; } };
await import(pathToFileURL(pluginRoot + "/client.js").href);
const plugin = captured.factory((name) => {
  if (name === "react") return React;
  throw new Error("unexpected require: " + name);
});

let pageComponent = null;
const ctx = {
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: { inject(slot, callback) { return callback(); }, register(options, component) { if (options.name === "main") pageComponent = component; return () => {}; } },
  effect(callback) { callback(); return () => {}; },
};
plugin.apply(ctx);
if (!pageComponent) throw new Error("main panel missing");

window.localStorage.setItem("alw.courseId", course.id);
window.localStorage.setItem("alw.docId", doc.id);
const container = document.getElementById("root");
const root = createRoot(container);
await React.act(async () => { root.render(React.createElement(pageComponent, {})); });
await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });

let failures = 0;
function check(label, ok, detail) {
  if (ok) console.log("PASS -", label);
  else { failures += 1; console.log("FAIL -", label, detail === undefined ? "" : JSON.stringify(detail)); }
}

const html = container.innerHTML;
check("左侧出现学习计划卡片", html.includes('class="lwb-plan-card"') && html.includes("学习计划"));
check("计划卡片显示倒计时", /距考 \d+ 天/.test(html));
check("计划卡片显示今日阅读", html.includes("今日建议：读") && html.includes("复习 3 张"));
check("计划卡片显示已生成建议", html.includes("今日建议已生成"));

const card = container.querySelector(".lwb-plan-card");
check("计划卡片可点击", Boolean(card));
await React.act(async () => { card && card.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
const modalHtml = container.innerHTML;
check("打开计划弹窗", modalHtml.includes("今日学习建议"));
check("显示今日真实阅读量", modalHtml.includes("页阅读") && modalHtml.includes("4"));
check("显示明日任务", modalHtml.includes("明天做什么") && modalHtml.includes("清到期卡") && modalHtml.includes("约 15 分钟"));
check("显示重点与复习开关", modalHtml.includes("重点 / 不会的点") && modalHtml.includes("机会成本") && modalHtml.includes("复习会带上"));
check("显示重生成建议按钮", modalHtml.includes("重新生成今日建议"));

const adjust = [...container.querySelectorAll("button")].find((node) => (node.textContent || "").includes("调整计划"));
check("找到调整计划按钮", Boolean(adjust));
await React.act(async () => {
  if (adjust) adjust.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
});
const editHtml = container.innerHTML;
check("打开调整表单", editHtml.includes("每天给这门课投入") && editHtml.includes("复习时带上这些重点"));
const saveEdit = [...container.querySelectorAll("button")].find((node) => (node.textContent || "").includes("保存调整"));
check("找到保存调整按钮", Boolean(saveEdit));
await React.act(async () => {
  if (saveEdit) saveEdit.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 80));
});
const saveCall = calls.find((call) => call.method === "PUT");
check("保存调整提交重点与开关", Boolean(saveCall) && saveCall.body.dailyMinutes === 30 && saveCall.body.focusPoints.length === 2 && saveCall.body.reviewIncludeFocus === true, saveCall);
const afterSaveHtml = container.innerHTML;
check("保存后回到计划视图", afterSaveHtml.includes("每天 30 分钟") && afterSaveHtml.includes("机会成本"));

const regen = [...container.querySelectorAll("button")].find((node) => (node.textContent || "").includes("重新生成今日建议"));
check("找到重生成按钮", Boolean(regen));
await React.act(async () => {
  if (regen) regen.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 120));
});
const afterHtml = container.innerHTML;
const reportCalls = calls.filter((call) => call.url === "/learning-workbench/plan/report");
check("调用建议接口并带 force", reportCalls.length === 1 && reportCalls[0].body && reportCalls[0].body.force === true, reportCalls);
check("刷新为新的建议内容", afterHtml.includes("重新生成后的建议"));

if (failures > 0) process.exit(1);
