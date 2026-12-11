/**
 * 用临时数据目录 + 本地 http server 直接跑通宿主端新接口：
 * - Markdown 保存（PUT documents/markdown）
 * - 非 PDF 资料的高亮（无 rects 也应允许）
 * - 回答模式 prompt 差异
 * - “整本资料”与“当前页+前后页”的上下文差异
 * 不接触 GUI 与真实学习数据。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";

const tmpHome = await mkdtemp(path.join(os.tmpdir(), "dsh-lwb-smoke-"));
process.env.DSH_HOME = tmpHome;

const { apply } = await import("../index.js");

const calls = [];
let planReply = "good";
let rawHandler = null;
let dispose = null;
const ctx = {
  get(name) {
    if (name === "webServer") {
      return {
        register(options) {
          rawHandler = options.handler;
          return () => {};
        },
      };
    }
    if (name === "llm") {
      return {
        stream(options) {
          calls.push(options);
          const system = String(options.system || "");
          const text = system.includes("判断学生对这张知识卡")
            ? '{"score":2,"verdict":"基本正确","reason":"定义说对了，但没说明适用条件","advice":"补一句适用条件，并举一个身边的例子"}'
            : system.includes("出题助教")
              ? "请用你自己的话解释这张卡片的核心概念，并举一个你身边的例子。"
              : system.includes("每日学习建议教练")
                ? '{"advice":"明天先清到期卡，再推进资料，最后闭卷复述。","tomorrow":[{"title":"清到期卡","detail":"复习 1 张到期卡，答错就写错因。","minutes":15},{"title":"推进资料","detail":"读《手写笔记.md》下一节，存 2 张卡。","minutes":20}],"focus":["机会成本"]}'
                : system.includes("学习计划教练")
                ? planReply === "good"
                  ? '{"note":"先把框架搭起来，再逐步补薄弱。","stages":[{"title":"搭框架","principle":"通读章节，每节存 1-2 张卡。"},{"title":"精读补卡","principle":"逐节精读，用自己的话写卡。"},{"title":"回忆自测","principle":"合上资料逐张测，答不出的立刻补。"}]}'
                  : "抱歉，我暂时无法给出结构化计划。"
                : "这是测试回答。";
          return (async function* () {
            yield { type: "text-delta", text };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    }
    if (name === "agentDefaultModel") {
      return { currentSelection: () => ({ provider: "test-provider", model: "test-model" }) };
    }
    return null;
  },
  effect(fn) {
    dispose = fn();
  },
};

apply(ctx);
if (!rawHandler) throw new Error("路由未注册");

const server = http.createServer((req, res) => rawHandler(req, res));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;

let failures = 0;
function check(label, ok, detail) {
  if (ok) console.log("  ✓", label);
  else {
    failures += 1;
    console.log("  ✗", label, detail === undefined ? "" : "→ " + JSON.stringify(detail));
  }
}

async function jsonFetch(url, options) {
  const response = await fetch(base + url, options);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

async function ask({ courseId, documentId = null, page = null, question, mode = "mixed", scope = "page" }) {
  calls.length = 0;
  const response = await fetch(base + "/learning-workbench/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ courseId, documentId, page, question, mode, scope }),
  });
  await response.text();
  const call = calls[0] || null;
  const prompt = call ? call.messages[0].content[0].text : "";
  return { status: response.status, system: call ? call.system : "", prompt };
}

console.log("1) 建课程");
const course = await jsonFetch("/learning-workbench/courses", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "冒烟测试课程" }),
});
check("课程创建", course.status === 201, course.data);
const courseId = course.data.course.id;

console.log("2) 上传 Markdown 笔记并保存修改");
const original = "# 第一章\n\n原始内容。\n";
const upload = await jsonFetch("/learning-workbench/documents?courseId=" + encodeURIComponent(courseId), {
  method: "POST",
  headers: { "content-type": "text/markdown", "x-file-name": encodeURIComponent("手写笔记.md") },
  body: Buffer.from(original, "utf8"),
});
check("上传成功并抽取文本", upload.status === 201 && upload.data.document.hasMarkdown, upload.data);
const docId = upload.data.document.id;

const before = await (await fetch(base + "/learning-workbench/documents/markdown?id=" + encodeURIComponent(docId))).text();
check("读取原文", before.includes("原始内容"), before.slice(0, 60));

const edited = original + "\n## 我的笔记\n\n补充一段新内容。\n";
const put = await jsonFetch("/learning-workbench/documents/markdown", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: docId, markdown: edited }),
});
check("保存修改", put.status === 200 && put.data.saved, put.data);

const after = await (await fetch(base + "/learning-workbench/documents/markdown?id=" + encodeURIComponent(docId))).text();
check("改后内容已生效", after.includes("补充一段新内容") && after.length > before.length);

console.log("3) 非 PDF 高亮（无 rects）");
const ann = await jsonFetch("/learning-workbench/annotations", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ documentId: docId, page: 1, type: "highlight", text: "原始内容", rects: [] }),
});
check("高亮保存成功", ann.status === 201, ann.data);
const annId = ann.data.annotation && ann.data.annotation.id;

const noteAnn = await jsonFetch("/learning-workbench/annotations", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ documentId: docId, page: 1, type: "note", text: "原始内容", comment: "这里是重点", rects: [] }),
});
check("带备注的笔记保存成功", noteAnn.status === 201, noteAnn.data);

const list = await jsonFetch("/learning-workbench/annotations?documentId=" + encodeURIComponent(docId));
check("批注列表返回 2 条", list.status === 200 && list.data.annotations.length === 2, list.data);

const removed = await jsonFetch("/learning-workbench/annotations?id=" + encodeURIComponent(annId), { method: "DELETE" });
check("删除批注", removed.status === 200 && removed.data.deleted, removed.data);

console.log("4) 三种回答模式的系统提示词");
const strict = await ask({ courseId, question: "什么是机会成本？", mode: "strict" });
check("strict 提示词禁止补充", strict.system.includes("只依据提供的【课程资料】"), strict.system.slice(0, 80));
const free = await ask({ courseId, question: "什么是机会成本？", mode: "free" });
check("free 提示词允许自由讲解", free.system.includes("自由讲解"), free.system.slice(0, 80));
const mixed = await ask({ courseId, question: "什么是机会成本？", mode: "mixed" });
check("mixed 提示词允许专业补充", mixed.system.includes("【专业补充】"), mixed.system.slice(0, 80));
check("无资料也能正常问答", strict.status === 200, strict.status);
check("无资料时提示可自由发挥", mixed.prompt.includes("没有检索到可用的课程资料"), mixed.prompt.slice(-160));

console.log("5) PDF 整本 / 当前位置上下文");
const pdfPath = "C:/Users/张静怡/OneDrive/Desktop/个人学习工作台/_testdata/微观经济学-测试教材.pdf";
let pdfDocId = null;
if (existsSync(pdfPath)) {
  const pdfBytes = await readFile(pdfPath);
  const pdfUpload = await jsonFetch("/learning-workbench/documents?courseId=" + encodeURIComponent(courseId), {
    method: "POST",
    headers: { "content-type": "application/pdf", "x-file-name": encodeURIComponent("测试教材.pdf") },
    body: pdfBytes,
  });
  check("PDF 上传成功", pdfUpload.status === 201, pdfUpload.data);
  pdfDocId = pdfUpload.data.document && pdfUpload.data.document.id;

  const pages = [
    { page: 1, text: "第一章 稀缺性与机会成本。选择意味着放弃。" },
    { page: 2, text: "第二章 供给与需求。价格由市场均衡决定。" },
    { page: 3, text: "第三章 弹性。需求价格弹性衡量数量对价格的反应。" },
    { page: 4, text: "第四章 消费者剩余。意愿支付与实际支付之差。" },
  ];
  const texts = await jsonFetch("/learning-workbench/documents/text", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: pdfDocId, pageCount: 4, pages }),
  });
  check("写入页文本索引", texts.status === 200 && texts.data.textPages === 4, texts.data);

  const pageScope = await ask({
    courseId, documentId: pdfDocId, page: 2, question: "这一页在讲什么？", mode: "mixed", scope: "page",
  });
  check("当前页模式带上了下一页", pageScope.prompt.includes("第三章"), pageScope.prompt.slice(0, 120));
  check("当前页模式没有整本", !pageScope.prompt.includes("整本内容"));
  check("当前页模式带上了上一页", pageScope.prompt.includes("第一章"));

  const docScope = await ask({
    courseId, documentId: pdfDocId, page: 2, question: "把整本书的知识点串联起来", mode: "mixed", scope: "document",
  });
  check("整本模式标注了整本内容", docScope.prompt.includes("整本内容"), docScope.prompt.slice(0, 120));
  check("整本模式包含最后一页", docScope.prompt.includes("第四章"), docScope.prompt.slice(-200));
  check("整本模式包含页范围说明", /共 4 页/.test(docScope.prompt));
} else {
  console.log("  - 跳过：测试 PDF 不存在");
}

console.log("6) 知识卡与掌握度");
const madeCard = await jsonFetch("/learning-workbench/cards", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    courseId,
    documentId: docId,
    page: 1,
    front: "机会成本是什么？",
    back: "选择一种方案时放弃的次优方案的价值。",
    sourceText: "选择意味着放弃。",
  }),
});
check("创建知识卡", madeCard.status === 201 && madeCard.data.card.level === "new", madeCard.data);
const cardId = madeCard.data.card.id;

const listBefore = await jsonFetch("/learning-workbench/cards?courseId=" + encodeURIComponent(courseId));
check("卡片列表与统计", listBefore.status === 200 && listBefore.data.cards.length === 1 && listBefore.data.summary.due === 1, listBefore.data.summary);

const quiz = await jsonFetch("/learning-workbench/cards/quiz", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: cardId }),
});
check("AI 出题", quiz.status === 200 && quiz.data.question.includes("例子"), quiz.data);

const graded = await jsonFetch("/learning-workbench/cards/grade", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: cardId, question: quiz.data.question, answer: "就是放弃的东西的价值" }),
});
check("AI 判分并更新掌握度", graded.status === 200 && graded.data.score === 2 && graded.data.card.box === 1, graded.data);
check("判分后明天再复习", graded.data.card.due === false, graded.data.card.dueAt);
check("判分给出错因", String(graded.data.feedback.reason || "").includes("适用条件"), graded.data.feedback);

const weak = await jsonFetch("/learning-workbench/cards/schedule", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: cardId, grade: 0 }),
});
check("自评不会后变薄弱且立刻到期", weak.status === 200 && weak.data.card.level === "weak" && weak.data.card.due === true, weak.data.card);

const listAfter = await jsonFetch("/learning-workbench/cards?courseId=" + encodeURIComponent(courseId));
check("统计包含薄弱数", listAfter.data.summary.weak === 1, listAfter.data.summary);

const patched = await jsonFetch("/learning-workbench/cards", {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: cardId, front: "机会成本（改）" }),
});
check("编辑卡片", patched.status === 200 && patched.data.card.front === "机会成本（改）", patched.data);

const deletedCard = await jsonFetch("/learning-workbench/cards?id=" + encodeURIComponent(cardId), { method: "DELETE" });
check("删除卡片", deletedCard.status === 200 && deletedCard.data.deleted, deletedCard.data);

console.log("7) 学习计划");
const noPlan = await jsonFetch("/learning-workbench/plan?courseId=" + encodeURIComponent(courseId));
check("新课程还没有计划", noPlan.status === 200 && noPlan.data.plan === null, noPlan.data);

const examDate = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);
planReply = "bad";
const fallbackPlan = await jsonFetch("/learning-workbench/plan/generate", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId, examDate, dailyMinutes: 30, level: "concept", status: "seen", concern: "概念太多", focusPoints: ["机会成本定义"], reviewIncludeFocus: true }),
});
check("模型返回非 JSON 时用兜底阶段", fallbackPlan.status === 200 && fallbackPlan.data.plan.generatedBy === "fallback" && fallbackPlan.data.plan.stages.length >= 2, fallbackPlan.data.plan);
check("记录考试天数与每日时间", fallbackPlan.data.plan.dailyMinutes === 30 && fallbackPlan.data.daysLeft >= 19, { daysLeft: fallbackPlan.data.daysLeft, minutes: fallbackPlan.data.plan.dailyMinutes });

planReply = "good";
const aiPlan = await jsonFetch("/learning-workbench/plan/generate", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId, examDate, dailyMinutes: 60, level: "teach", status: "forgetful", concern: "公式总记混", focusPoints: ["机会成本", "边际效用递减"], reviewIncludeFocus: true }),
});
check("模型可用时采用 AI 阶段", aiPlan.status === 200 && aiPlan.data.plan.generatedBy === "ai" && aiPlan.data.plan.stages.length === 3, aiPlan.data.plan);
check("阶段含标题与说明", Boolean(aiPlan.data.plan.stages[0].title) && Boolean(aiPlan.data.plan.stages[0].principle), aiPlan.data.plan.stages[0]);
check("AI 总览已保存", String(aiPlan.data.plan.note).includes("框架"), aiPlan.data.plan.note);
check("重点与复习开关已保存", aiPlan.data.plan.focusPoints.length === 2 && aiPlan.data.plan.reviewIncludeFocus === true, { focusPoints: aiPlan.data.plan.focusPoints, reviewIncludeFocus: aiPlan.data.plan.reviewIncludeFocus });

const readPlan = await jsonFetch("/learning-workbench/plan?courseId=" + encodeURIComponent(courseId));
check("读回计划与统计", readPlan.status === 200 && readPlan.data.plan.dailyMinutes === 60 && readPlan.data.stats.documents >= 2, readPlan.data.stats);

const updatedPlan = await jsonFetch("/learning-workbench/plan", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId, examDate: null, dailyMinutes: 15, level: "pass", status: "fresh", concern: "", focusPoints: ["边际效用递减"], reviewIncludeFocus: false }),
});
check("改计划保留阶段", updatedPlan.status === 200 && updatedPlan.data.plan.dailyMinutes === 15 && updatedPlan.data.plan.stages.length === 3, updatedPlan.data.plan);
check("清空考试日期", updatedPlan.data.plan.examDate === null && updatedPlan.data.daysLeft === null, updatedPlan.data);
check("调整重点与复习开关", updatedPlan.data.plan.focusPoints.length === 1 && updatedPlan.data.plan.focusPoints[0] === "边际效用递减" && updatedPlan.data.plan.reviewIncludeFocus === false, updatedPlan.data.plan);

const firstReport = await jsonFetch("/learning-workbench/plan/report", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId, mode: "start" }),
});
check("生成第一天学习建议", firstReport.status === 200 && firstReport.data.report && firstReport.data.report.generatedBy === "ai", firstReport.data);
check("建议含可直接执行的建议", Boolean(firstReport.data.report.advice), firstReport.data.report);
check("建议含明日任务", firstReport.data.report.tomorrow.length >= 2 && Boolean(firstReport.data.report.tomorrow[0].title), firstReport.data.report.tomorrow);
check("不再返回诊断报告", firstReport.data.report.diagnosis === undefined, firstReport.data.report);

const againReport = await jsonFetch("/learning-workbench/plan/report", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId }),
});
check("同一天建议幂等", againReport.data.report.id === firstReport.data.report.id, againReport.data.report);

const pageView = await jsonFetch("/learning-workbench/progress", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: docId, page: 2, zoom: 1 }),
});
check("记录阅读页", pageView.status === 200 && pageView.data.progress.page === 2, pageView.data);

const activityReport = await jsonFetch("/learning-workbench/plan/report", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ courseId, force: true }),
});
check("建议写入今日阅读量", activityReport.status === 200 && activityReport.data.report.stats.pagesToday === 1, activityReport.data.report && activityReport.data.report.stats);
check("建议保存到计划", activityReport.data.plan.reports.length === 1 && activityReport.data.plan.lastReportDate === activityReport.data.report.date, activityReport.data.plan);

const planWithToday = await jsonFetch("/learning-workbench/plan?courseId=" + encodeURIComponent(courseId));
check("计划接口返回今日记录", planWithToday.status === 200 && planWithToday.data.today.pagesToday === 1, planWithToday.data.today);

const droppedPlan = await jsonFetch("/learning-workbench/plan?courseId=" + encodeURIComponent(courseId), { method: "DELETE" });
check("删除计划", droppedPlan.status === 200 && droppedPlan.data.deleted, droppedPlan.data);

console.log("8) 旁注页");
const companion = await fetch(base + "/learning-workbench/companion");
const companionHtml = await companion.text();
check("旁注页可访问", companion.status === 200 && /text\/html/.test(companion.headers.get("content-type") || ""), companion.status);
check("旁注页含存卡与测验", companionHtml.includes("存成知识卡") && companionHtml.includes("开始测验"), companionHtml.length);
check("旁注页调用知识卡接口", companionHtml.includes("/cards") && companionHtml.includes("/cards/grade"), true);

console.log("9) 清理");
const cleanup = await jsonFetch("/learning-workbench/courses?id=" + encodeURIComponent(courseId), { method: "DELETE" });
check("删除测试课程", cleanup.status === 200, cleanup.data);

await new Promise((resolve) => server.close(resolve));
if (dispose) dispose();
await rm(tmpHome, { recursive: true, force: true });

console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
