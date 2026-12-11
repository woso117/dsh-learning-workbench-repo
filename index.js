/**
 * Host half of the Learning Workbench plugin.
 *
 * Owns everything that must live outside the browser:
 *  - the JSON state file (courses, documents, chats, reading progress)
 *  - uploaded PDF bytes and extracted page text
 *  - HTTP routes under /api/learning-workbench/*
 *  - streaming answers through the Harness `llm` service
 */
import { promises as fsp } from "node:fs";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { extractDocumentText } from "./lib/doc-text.js";

const ROUTE_PREFIX = "/learning-workbench";
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_PDF_BYTES = 80 * 1024 * 1024;
const MAX_PAGES_TEXT = 3000;
const MAX_CONTEXT_CHARS = 7000;
/* 开了“整本资料”时，最多把这么多字的全文交给模型 */
const MAX_FULL_TEXT_CHARS = 16000;

const FORMAT_BY_EXT = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".pptx": "pptx",
  ".txt": "txt",
  ".md": "md",
  ".markdown": "md",
};

const CHAT_MODES = ["strict", "mixed", "free"];

/* 三种回答模式：严格依据资料 / 资料优先+专业补充 / 自由讲解 */
const MODE_RULES = {
  strict: [
    "只依据提供的【课程资料】回答；资料里没有依据的内容不要补充。",
    "资料不足时，先明确写出「课程资料中没有找到足够依据」，再说明需要补充哪一部分资料（哪个文件、哪一章），不要用通用知识代替。",
    "引用出处必须写文件名与页码或幻灯片编号，例如：（《微观经济学.pdf》第 12 页）。只能引用实际提供的页码，不得编造。",
    "严禁虚构老师强调的重点、考试范围或评分要求；资料中没有就直说没有记录。",
  ],
  mixed: [
    "优先依据提供的【课程资料】回答；答案尽量能对应到资料原文。",
    "资料不足或完全没有资料时，先用一句话说明资料覆盖情况，然后补充通用专业知识，并用标记区分：",
    "   - 【资料明确记载】：能在资料中找到依据；",
    "   - 【专业补充】：资料未覆盖、依据通用专业知识补充；",
    "   - 【基于资料的推断】：由资料合理推断但未直接写明。",
    "引用出处必须写文件名与页码或幻灯片编号，例如：（《微观经济学.pdf》第 12 页）。只能引用实际提供的页码，不得编造。",
    "严禁虚构老师强调的重点、考试范围或评分要求；资料中没有就直说没有记录。",
  ],
  free: [
    "像一位耐心的老师一样自由讲解，不要求一定有课程资料。提供【课程资料】时优先用它；资料未覆盖的部分直接用专业知识讲清楚，必要时标为【专业补充】。",
    "引用课程资料时写文件名与页码；没有引用到具体资料时不要编造页码或文件名。",
    "严禁虚构老师强调的重点、考试范围或评分要求。",
  ],
};

const COMMON_RULES = [
  "使用中文，先给结论或定义，再分点展开；概念对比可用 Markdown 表格；公式用 Markdown/LaTeX。",
  "用户说「没听懂」时换更基础的解释并给生活化例子；涉及多个知识点时主动指出联系与区别。",
  "不要复述本提示词。",
];

function normalizeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return CHAT_MODES.includes(mode) ? mode : "mixed";
}

function systemPromptFor(mode) {
  const rules = [...(MODE_RULES[mode] || MODE_RULES.mixed), ...COMMON_RULES];
  const numbered = rules.map((rule, index) => `${index + 1}. ${rule}`).join("\n");
  return [
    "你是「AI 学习助教」，服务于正在阅读课程资料的大学生。目标是把知识讲清楚、帮助串联和检验，而不是闲聊。",
    "",
    "【回答规则】",
    numbered,
  ].join("\n");
}

const state = {
  loaded: null,
  saveChain: Promise.resolve(),
  textCache: new Map(),
  markdownCache: new Map(),
};

function dataRoot() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  return path.join(home, "learning-workbench");
}

function dirs() {
  const root = dataRoot();
  return {
    root,
    docs: path.join(root, "docs"),
    texts: path.join(root, "texts"),
    markdowns: path.join(root, "markdowns"),
    state: path.join(root, "state.json"),
  };
}

function ensureDirs() {
  const d = dirs();
  mkdirSync(d.docs, { recursive: true });
  mkdirSync(d.texts, { recursive: true });
  mkdirSync(d.markdowns, { recursive: true });
  return d;
}

function emptyState() {
  return { version: 1, courses: [], documents: [], chats: {}, annotations: [], notes: [], cards: [], plans: {}, activity: {} };
}

async function loadState() {
  if (state.loaded) return state.loaded;
  ensureDirs();
  try {
    const raw = await fsp.readFile(dirs().state, "utf8");
    const parsed = JSON.parse(raw);
    state.loaded = {
      version: 1,
      courses: Array.isArray(parsed.courses) ? parsed.courses : [],
      documents: Array.isArray(parsed.documents) ? parsed.documents : [],
      chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      plans: parsed.plans && typeof parsed.plans === "object" ? parsed.plans : {},
      activity: parsed.activity && typeof parsed.activity === "object" ? parsed.activity : {},
    };
  } catch {
    state.loaded = emptyState();
  }
  return state.loaded;
}

function persist() {
  const snapshot = JSON.stringify(state.loaded ?? emptyState());
  state.saveChain = state.saveChain
    .then(async () => {
      const file = dirs().state;
      const temp = `${file}.tmp`;
      await fsp.writeFile(temp, snapshot, "utf8");
      await fsp.rename(temp, file);
    })
    .catch(() => undefined);
  return state.saveChain;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function fail(message, status = 400, code = "ERROR") {
  return json({ error: { code, message } }, status);
}

function idOk(id) {
  return typeof id === "string" && /^[a-zA-Z0-9-]{6,64}$/.test(id);
}

function safeName(name, ext) {
  const base = String(name || `未命名资料${ext || ".pdf"}`)
    .replace(/[\\/:*?"<>|]/g, "_")
    .slice(0, 160);
  return base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`;
}

function originalPath(docId, ext) {
  return path.join(dirs().docs, `${docId}${ext || ".pdf"}`);
}

function markdownPath(docId) {
  return path.join(dirs().markdowns, `${docId}.md`);
}

function readMarkdown(docId) {
  if (state.markdownCache.has(docId)) return state.markdownCache.get(docId);
  let value = "";
  try {
    value = readFileSync(markdownPath(docId), "utf8");
  } catch {
    value = "";
  }
  state.markdownCache.set(docId, value);
  return value;
}

function textPath(docId) {
  return path.join(dirs().texts, `${docId}.json`);
}

async function readTexts(docId) {
  if (state.textCache.has(docId)) return state.textCache.get(docId);
  let value = { pageCount: 0, pages: {} };
  try {
    const raw = await fsp.readFile(textPath(docId), "utf8");
    const parsed = JSON.parse(raw);
    value = {
      pageCount: Number(parsed.pageCount) || 0,
      pages: parsed.pages && typeof parsed.pages === "object" ? parsed.pages : {},
    };
  } catch {
    value = { pageCount: 0, pages: {} };
  }
  state.textCache.set(docId, value);
  return value;
}

function courseOf(s, courseId) {
  return s.courses.find((c) => c.id === courseId) || null;
}

function docOf(s, docId) {
  return s.documents.find((d) => d.id === docId) || null;
}

function chatKey(documentId, courseId) {
  return documentId || `course:${courseId}`;
}

function getChats(s, courseId, documentId) {
  return s.chats[chatKey(documentId, courseId)] ?? [];
}

/* ---------------- 知识卡与掌握度 ---------------- */

const CARD_MAX_FRONT = 300;
const CARD_MAX_BACK = 4000;

function cardOf(s, cardId) {
  return (s.cards || []).find((card) => card.id === cardId) || null;
}

/* box 0-5：0 未学，1-2 在学，3-4 熟悉，5 掌握；lapses 多且 box 低视为薄弱 */
function cardLevel(card) {
  const box = Number(card.box) || 0;
  if (box >= 5) return "mastered";
  if (box >= 3) return "familiar";
  if (box >= 1) return "learning";
  return Number(card.lapses) > 0 ? "weak" : "new";
}

function isDue(card, now = Date.now()) {
  if (!card.dueAt) return true;
  const at = Date.parse(card.dueAt);
  return !Number.isFinite(at) || at <= now;
}

/* 简化 SM-2：grade 0 完全不会 / 1 有印象 / 2 基本会 / 3 很熟 */
function scheduleCard(card, grade) {
  const g = Math.max(0, Math.min(3, Math.floor(Number(grade) || 0)));
  let box = Number(card.box) || 0;
  let ease = Number(card.ease) || 2.5;
  let intervalDays = Number(card.intervalDays) || 0;
  const reps = (Number(card.reps) || 0) + 1;
  let lapses = Number(card.lapses) || 0;

  if (g <= 1) {
    box = 0;
    /* 完全不会：立刻回到待复习队列，今天反复练到会为止；只是有印象：明天再见 */
    intervalDays = g === 0 ? 0 : 1;
    lapses += 1;
    ease = Math.max(1.3, ease - 0.2);
  } else {
    box = Math.min(5, box + 1);
    if (g === 3) ease = Math.min(2.8, ease + 0.1);
    intervalDays = box === 1 ? 1 : Math.min(120, Math.round(Math.max(1, intervalDays || 1) * ease));
  }

  const now = Date.now();
  return {
    box,
    ease: Math.round(ease * 100) / 100,
    intervalDays,
    reps,
    lapses,
    lastGrade: g,
    lastReviewedAt: new Date(now).toISOString(),
    dueAt: new Date(now + intervalDays * 86400000).toISOString(),
  };
}

function cardSummary(s, courseId) {
  const list = (s.cards || []).filter((card) => !courseId || card.courseId === courseId);
  const now = Date.now();
  return {
    total: list.length,
    due: list.filter((card) => isDue(card, now)).length,
    weak: list.filter((card) => cardLevel(card) === "weak").length,
    mastered: list.filter((card) => cardLevel(card) === "mastered").length,
  };
}

function parseJsonLoose(text) {
  const source = String(text || "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    return null;
  }
}

/* ---------------- 学习计划 ---------------- */

const PLAN_LEVELS = ["pass", "concept", "teach", "score"];
const PLAN_STATUS = ["fresh", "seen", "forgetful", "advanced"];
const LEVEL_TEXT = { pass: "及格过关", concept: "弄懂概念", teach: "能讲给别人", score: "冲高分" };
const STATUS_TEXT = { fresh: "完全没学过", seen: "粗略看过一遍", forgetful: "学过但记不住", advanced: "想拔高" };

function planOf(s, courseId) {
  return (s.plans || {})[courseId] || null;
}

function normalizeExamDate(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const at = Date.parse(text + "T00:00:00");
  return Number.isFinite(at) ? text : null;
}

const PLAN_FOCUS_MAX = 20;

function normalizeFocusPoints(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/\r?\n/);
  const seen = new Set();
  const points = [];
  for (const item of list) {
    const text = String(item || "").trim().replace(/\s+/g, " ").slice(0, 80);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    points.push(text);
    if (points.length >= PLAN_FOCUS_MAX) break;
  }
  return points;
}

function clampInt(value, min, max, fallbackValue) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallbackValue;
  return Math.min(max, Math.max(min, number));
}

function planDaysLeft(plan) {
  if (!plan || !plan.examDate) return null;
  const at = Date.parse(plan.examDate + "T23:59:59");
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - Date.now()) / 86400000));
}

/* ---------------- 每日学习记录 ---------------- */

/* 用本地日期，避免 UTC 在早上 8 点前把“今天”算成昨天 */
function localDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isoDateKey(value) {
  if (!value) return "";
  return localDateKey(new Date(value));
}

function dayNumberSince(startIso, dateKey) {
  const start = localDateKey(new Date(startIso));
  if (!start || !dateKey) return 1;
  const startParts = start.split("-").map(Number);
  const dateParts = dateKey.split("-").map(Number);
  const startAt = Date.UTC(startParts[0], startParts[1] - 1, startParts[2]);
  const dateAt = Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2]);
  if (![startAt, dateAt].every(Number.isFinite)) return 1;
  return Math.max(1, Math.round((dateAt - startAt) / 86400000) + 1);
}

function activityKey(courseId, date) {
  return `${courseId}|${date}`;
}

function activityOf(s, courseId, date = localDateKey()) {
  if (!s.activity || typeof s.activity !== "object") s.activity = {};
  const key = activityKey(courseId, date);
  let entry = s.activity[key];
  if (!entry || typeof entry !== "object") {
    entry = { courseId, date, pages: {}, updatedAt: new Date().toISOString() };
    s.activity[key] = entry;
  }
  if (!entry.pages || typeof entry.pages !== "object") entry.pages = {};
  return entry;
}

function recordPageView(s, doc, page) {
  const entry = activityOf(s, doc.courseId);
  entry.pages[`${doc.id}:${page}`] = true;
  entry.updatedAt = new Date().toISOString();
  const keys = Object.keys(s.activity).sort();
  while (keys.length > 60) delete s.activity[keys.shift()];
}

/* 今天真实发生了什么：页数来自阅读进度，其余来自卡片/对话/笔记的时间戳 */
function studySnapshot(s, courseId, date = localDateKey()) {
  const docs = s.documents.filter((doc) => doc.courseId === courseId);
  const cards = (s.cards || []).filter((card) => card.courseId === courseId);
  const activity = activityOf(s, courseId, date);
  const pageKeys = Object.keys(activity.pages || {});
  const docIds = new Set(docs.map((doc) => doc.id));

  let questions = 0;
  for (const [key, list] of Object.entries(s.chats || {})) {
    if (key !== `course:${courseId}` && !docIds.has(key)) continue;
    for (const message of list || []) {
      if (message && message.role === "user" && isoDateKey(message.createdAt) === date) questions += 1;
    }
  }

  const reviewed = cards.filter((card) => isoDateKey(card.lastReviewedAt) === date);
  const created = cards.filter((card) => isoDateKey(card.createdAt) === date);
  const notes = (s.notes || []).filter(
    (note) => note.courseId === courseId && isoDateKey(note.createdAt) === date,
  );
  const annotations = (s.annotations || []).filter(
    (item) => item.courseId === courseId && isoDateKey(item.createdAt) === date,
  );
  const totalPages = docs.reduce((sum, doc) => sum + (Number(doc.pageCount) || 0), 0);
  const readPages = docs.reduce((sum, doc) => sum + (Number(doc.progress && doc.progress.page) || 0), 0);

  return {
    date,
    documents: docs.length,
    totalPages,
    readPages,
    remainPages: Math.max(0, totalPages - readPages),
    pagesToday: pageKeys.length,
    documentsTouched: new Set(pageKeys.map((key) => key.split(":")[0])).size,
    questions,
    notes: notes.length,
    annotations: annotations.length,
    cards: cards.length,
    cardsReviewed: reviewed.length,
    cardsCreated: created.length,
    mastered: cards.filter((card) => cardLevel(card) === "mastered").length,
    weak: cards.filter((card) => cardLevel(card) === "weak").length,
    due: cards.filter((card) => isDue(card)).length,
    weakCards: cards
      .filter((card) => cardLevel(card) === "weak")
      .slice(0, 6)
      .map((card) => ({
        front: String(card.front || "").slice(0, 90),
        lapses: Number(card.lapses) || 0,
        box: Number(card.box) || 0,
      })),
    dueCards: cards.filter((card) => isDue(card)).slice(0, 8).map((card) => String(card.front || "").slice(0, 90)),
    reviewedCards: reviewed.slice(0, 8).map((card) => ({
      front: String(card.front || "").slice(0, 90),
      grade: Number.isFinite(Number(card.lastGrade)) ? Number(card.lastGrade) : null,
      box: Number(card.box) || 0,
    })),
    documentsProgress: docs.slice(0, 10).map((doc) => ({
      name: String(doc.name || "").slice(0, 120),
      format: doc.format,
      page: Math.max(1, Number(doc.progress && doc.progress.page) || 1),
      pageCount: Number(doc.pageCount) || 0,
    })),
    hasActivity: pageKeys.length + questions + reviewed.length + created.length + notes.length + annotations.length > 0,
  };
}

function courseTotals(s, courseId) {
  const docs = s.documents.filter((doc) => doc.courseId === courseId);
  const pages = docs.reduce((sum, doc) => sum + (Number(doc.pageCount) || 0), 0);
  const cards = (s.cards || []).filter((card) => card.courseId === courseId);
  return {
    documents: docs.length,
    pages,
    cards: cards.length,
    mastered: cards.filter((card) => cardLevel(card) === "mastered").length,
    weak: cards.filter((card) => cardLevel(card) === "weak").length,
    due: cards.filter((card) => isDue(card)).length,
  };
}

/* 模型不可用时的兜底阶段，保证计划永远可用 */
function fallbackStages({ days, level }) {
  const stages = [
    { title: "先搭框架", principle: "先通读要用的章节，每节挑 1-2 个核心概念存成卡；这一遍不追求记住细节。" },
    { title: "精读与补卡", principle: "逐节精读，把讲不清的地方补成卡；卡片背面用自己的话写，不抄原文。" },
  ];
  if (days === null || days > 10) {
    stages.push({ title: "补薄弱", principle: "只看薄弱卡与答错的题，把错因写进卡片背面；同类错误连续两次就重读原文。" });
  }
  if (days === null || days > 4) {
    stages.push({ title: "回忆式自测", principle: "合上资料，用「测一测」逐张过；先回忆再看答案，答不出的立刻标记。" });
  }
  if (level === "score" || level === "teach") {
    stages.push({ title: "讲给别人听", principle: "每张卡假装讲给同学听：定义、为什么、举一个反例；讲不出来的就是没掌握。" });
  }
  return stages;
}

/* 模型不可用时的兜底建议：仍然给出可以直接执行的动作 */
function fallbackDailyReport({ plan, snapshot, courseName, dayNumber, isFirst }) {
  const minutes = Number(plan.dailyMinutes) || 30;
  const docs = snapshot.documentsProgress || [];
  const nextDoc = docs.find((doc) => (doc.pageCount || 0) > (doc.page || 1)) || docs[0] || null;
  const nextPage = nextDoc ? Math.max(1, Math.min(nextDoc.pageCount || 9999, (nextDoc.page || 1) + 1)) : 1;
  const docLabel = nextDoc ? `《${nextDoc.name}》` : "课程资料";
  const emptyDay = !snapshot.hasActivity;

  let advice = "";
  if (isFirst && emptyDay) {
    advice = `今天是计划第 ${dayNumber} 天，先用 ${Math.min(minutes, 30)} 分钟打开${docLabel}，读完一小节就停下来，用自己的话存 2 张卡；结束前合上资料复述一遍。`;
  } else if (emptyDay) {
    advice = `今天还没有学习记录。明天先用 10 分钟清掉 ${snapshot.due} 张到期卡，再打开${docLabel}读一小节；只求启动，不求学完。`;
  } else if (snapshot.due > 0) {
    advice = `今天已经推进了 ${snapshot.pagesToday} 页。明天先把 ${snapshot.due} 张到期卡清掉，再推进${docLabel}的下一节；到期卡答错时把错因写进卡片背面。`;
  } else if (snapshot.weak > 0) {
    advice = `明天优先补 ${snapshot.weak} 张薄弱卡：先回忆再看答案，连续两次答对才算过；然后回到${docLabel}把没读懂的那一节重读一遍。`;
  } else {
    advice = `保持当前节奏。明天先推进${docLabel}的新内容，再用 10 分钟闭卷回忆今天学过的概念。`;
  }

  const markedFocus = plan.reviewIncludeFocus && Array.isArray(plan.focusPoints)
    ? plan.focusPoints.slice(0, 5)
    : [];
  if (markedFocus.length > 0 && !advice.includes("标记")) {
    advice += ` 明天复习先过你标记的「${markedFocus.slice(0, 3).join("、")}」。`;
  }
  const tomorrow = [];
  if (snapshot.due > 0) {
    tomorrow.push({
      title: "清掉到期卡",
      detail: `复习 ${snapshot.due} 张到期卡：先合上答案回忆，再对照卡片背面；答错的写下错因。`,
      minutes: Math.min(25, Math.max(10, minutes)),
    });
  }
  if (markedFocus.length > 0) {
    tomorrow.push({
      title: "复习标记重点",
      detail: `先过这些点：${markedFocus.slice(0, 3).join("、")}${markedFocus.length > 3 ? " 等" : ""}。每个点合上资料用自己的话讲一遍，讲不出的标记为薄弱卡。`,
      minutes: 15,
    });
  }
  if (isFirst && emptyDay) {
    tomorrow.push({
      title: "先读一小节",
      detail: `打开${docLabel}${nextDoc && nextDoc.pageCount ? `，从第 ${nextPage} 页开始` : ""}，读 ${Math.min(5, Math.max(2, Math.ceil(minutes / 10)))} 页或一小节，别做笔记，先看懂。`,
      minutes: Math.min(30, Math.max(10, minutes)),
    });
    tomorrow.push({
      title: "存 2 张卡并复述",
      detail: "读完停下来，用自己的话写 2 张卡；最后合上资料，把这一节讲给自己听一遍。",
      minutes: 10,
    });
  } else {
    tomorrow.push({
      title: "推进资料",
      detail: `打开${docLabel}${nextDoc && nextDoc.pageCount ? `，从第 ${nextPage} 页读起` : ""}，读 ${Math.min(8, Math.max(2, Math.ceil(minutes / 8)))} 页，中途至少停下复述一次。`,
      minutes: Math.min(35, Math.max(10, minutes)),
    });
    tomorrow.push({
      title: snapshot.weak > 0 ? "补薄弱卡" : "闭卷自测",
      detail: snapshot.weak > 0
        ? `挑 ${Math.max(2, Math.min(5, snapshot.weak))} 张薄弱卡做闭卷自测，连续两次答对才算过。`
        : "合上资料，用「测一测」抽 3 张卡自测；答不出的标记出来，明天先补。",
      minutes: 15,
    });
  }

  return {
    advice: advice.slice(0, 600),
    tomorrow: tomorrow.slice(0, 4),
    focus: (markedFocus.length > 0
      ? markedFocus
      : snapshot.weakCards.length > 0
        ? snapshot.weakCards.map((card) => card.front)
        : [courseName]
    ).slice(0, 3),
  };
}

/* ---------------- 每日学习建议 ---------------- */

function normalizeTomorrow(items) {
  if (!Array.isArray(items)) return [];
  return items
    .slice(0, 4)
    .map((item) => ({
      title: String(item && item.title ? item.title : "").trim().slice(0, 40),
      detail: String(item && item.detail ? item.detail : "").trim().slice(0, 240),
      minutes: clampInt(item && item.minutes, 5, 180, 20),
    }))
    .filter((item) => item.title && item.detail);
}

function normalizeFocus(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => String(item || "").trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 3);
}

async function generateDailyReport(ctx, s, course, plan, date, options = {}) {
  const reports = Array.isArray(plan.reports) ? plan.reports : [];
  const existing = reports.find((report) => report && report.date === date);
  if (existing && !options.force) return existing;

  const snapshot = studySnapshot(s, course.id, date);
  const dayNumber = dayNumberSince(plan.startedAt, date);
  const isFirst = reports.length === 0;
  const previous = reports
    .filter((report) => report && report.date < date)
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-1)[0] || null;
  const daysLeft = planDaysLeft(plan);

  const context = {
    course: course.name,
    date,
    dayNumber,
    isFirstDay: isFirst,
    exam: plan.examDate ? { examDate: plan.examDate, daysLeft } : null,
    plan: {
      dailyMinutes: Number(plan.dailyMinutes) || 30,
      level: LEVEL_TEXT[plan.level] || LEVEL_TEXT.concept,
      status: STATUS_TEXT[plan.status] || STATUS_TEXT.fresh,
      concern: plan.concern || "",
      note: plan.note || "",
      stages: (plan.stages || []).map((stage) => String(stage.title || "")).filter(Boolean),
      focusPoints: plan.focusPoints || [],
      reviewIncludeFocus: Boolean(plan.reviewIncludeFocus),
    },
    today: snapshot,
    previousReport: previous
      ? {
          date: previous.date,
          advice: previous.advice,
          tomorrow: (previous.tomorrow || []).map((item) => item.title + "：" + item.detail),
        }
      : null,
  };

  let parsed = null;
  try {
    const raw = await generateText(ctx, {
      system: [
        "你是「每日学习建议教练」，在一天的学习结束后直接给学生可以执行的学习建议和明日任务。",
        "不要写诊断、总结或复盘报告，只给建议。",
        "只输出 JSON，不要其他文字，格式：",
        '{"advice":"2-4 句可直接执行的学习建议","tomorrow":[{"title":"任务名，不超过 16 字","detail":"具体做什么、做到什么程度，不超过 120 字","minutes":20}],"focus":["1-3 个重点概念"]}',
        "硬性要求：",
        "- 只使用给定数据，不编造今天没有发生的学习行为。",
        "- 如果 isFirstDay 或今天没有记录，直接给“今天/明天先学什么”的最小启动建议。",
        "- 明日任务 2-4 条，每条包含动作、范围、验收标准和预计分钟，不要空话。",
        "- 距考试 <=3 天只安排高频考点、错题和薄弱卡；<=7 天压缩范围；>7 天按阶段推进。",
        "- 如果 reviewIncludeFocus 为 true，明日任务必须覆盖 focusPoints 里的学生重点/不会的点；不要编造没有给的内容。",
        "- 数字只能使用给定的页数、卡片数和天数，不要编造。",
        "- 语气像教练：直接、温和、具体，不夸张。",
      ].join("\n"),
      user: [
        options.mode === "start" ? "这是一次「第一天启动」请求：请重点告诉学生今天先学什么。" : "",
        "以下是今天的学习数据（JSON）：",
        JSON.stringify(context, null, 2),
      ].filter(Boolean).join("\n"),
      temperature: 0.45,
    });
    parsed = parseJsonLoose(raw);
  } catch {
    parsed = null;
  }

  const fallback = fallbackDailyReport({ plan, snapshot, courseName: course.name, dayNumber, isFirst });
  const advice = String((parsed && parsed.advice) || "").trim().slice(0, 800) || fallback.advice;
  const tomorrow = normalizeTomorrow(parsed && parsed.tomorrow);
  const focus = normalizeFocus(parsed && parsed.focus);
  const generatedBy = parsed && parsed.advice && tomorrow.length > 0 ? "ai" : "fallback";

  const now = new Date().toISOString();
  const report = {
    id: existing ? existing.id : randomUUID(),
    date,
    dayNumber,
    createdAt: now,
    generatedBy,
    stats: snapshot,
    advice,
    tomorrow: tomorrow.length > 0 ? tomorrow : fallback.tomorrow,
    focus: focus.length > 0 ? focus : fallback.focus,
  };

  plan.reports = reports
    .filter((item) => item && item.date !== date)
    .concat(report)
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-30);
  plan.lastReportDate = plan.reports[plan.reports.length - 1].date;
  plan.updatedAt = now;
  await persist();
  return report;
}

/* ---------------- 检索 ---------------- */

function queryTerms(query) {
  const cleaned = String(query || "")
    .toLowerCase()
    .replace(/[\s，。！？；：、“”‘’（）《》【】,.;:!?()[\]{}"'`~@#$%^&*+=|\\/<>-]+/g, " ")
    .trim();
  const parts = cleaned.split(/\s+/).filter((p) => p.length >= 2);
  const terms = new Set();
  for (const part of parts.slice(0, 6)) {
    if (part.length <= 10) terms.add(part);
    if (/[\u4e00-\u9fa5]/.test(part)) {
      for (let i = 0; i + 2 <= part.length && i < 24; i += 2) terms.add(part.slice(i, i + 2));
    }
  }
  return [...terms].slice(0, 16);
}

async function retrieve(s, courseId, query, excludeDocId, limit = 4) {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const docs = s.documents.filter((d) => d.courseId === courseId && d.hasText && d.id !== excludeDocId);
  const hits = [];
  for (const doc of docs.slice(0, 12)) {
    const texts = await readTexts(doc.id);
    for (const [page, text] of Object.entries(texts.pages)) {
      const lower = String(text).toLowerCase();
      let score = 0;
      for (const term of terms) {
        let at = lower.indexOf(term);
        while (at !== -1 && score < 40) {
          score += term.length;
          at = lower.indexOf(term, at + term.length);
        }
      }
      if (score > 0) {
        hits.push({
          documentId: doc.id,
          name: doc.name,
          page: Number(page),
          text: String(text).slice(0, 1400),
          score,
        });
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

function retrieveMarkdown(s, courseId, query, excludeDocId, limit = 3) {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const docs = s.documents.filter(
    (doc) => doc.courseId === courseId && doc.hasMarkdown && doc.id !== excludeDocId,
  );
  const hits = [];
  for (const doc of docs.slice(0, 12)) {
    const markdown = readMarkdown(doc.id);
    if (!markdown) continue;
    const lower = markdown.toLowerCase();
    let score = 0;
    let firstAt = -1;
    for (const term of terms) {
      let at = lower.indexOf(term);
      while (at !== -1 && score < 40) {
        score += term.length;
        if (firstAt === -1 || at < firstAt) firstAt = at;
        at = lower.indexOf(term, at + term.length);
      }
    }
    if (score > 0) {
      const start = Math.max(0, firstAt - 300);
      hits.push({
        documentId: doc.id,
        name: doc.name,
        text: markdown.slice(start, start + 1600),
        score,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

function pickSamplePages(pageNumbers, maxPages) {
  if (pageNumbers.length <= maxPages) return pageNumbers;
  const picked = new Set();
  const step = (pageNumbers.length - 1) / Math.max(1, maxPages - 1);
  for (let index = 0; index < maxPages; index += 1) {
    picked.add(pageNumbers[Math.round(index * step)]);
  }
  picked.add(pageNumbers[pageNumbers.length - 1]);
  return [...picked].sort((a, b) => a - b);
}

/* 把整份资料的页文本拼起来；页数过多时按页均匀抽样，避免超出上下文预算 */
function buildDocumentText(texts, budget) {
  const pageNumbers = Object.keys(texts.pages)
    .map(Number)
    .filter((number) => Number.isFinite(number) && number >= 1)
    .sort((a, b) => a - b);
  if (pageNumbers.length === 0) return "";
  const perPage = 900;
  const maxPages = Math.max(1, Math.floor(budget / perPage));
  const picked = pickSamplePages(pageNumbers, maxPages);
  const omitted = pageNumbers.length - picked.length;
  const header =
    omitted > 0
      ? `（共 ${pageNumbers.length} 页，内容较长，已按页均匀选取 ${picked.length} 页；未选中的页可以翻到后单独提问）`
      : `（共 ${picked.length} 页，全文）`;
  const blocks = picked.map(
    (number) =>
      `--- 第 ${number} 页 ---\n${String(texts.pages[String(number)] || "").replace(/\s+/g, " ").trim().slice(0, perPage)}`,
  );
  return header + "\n\n" + blocks.join("\n\n");
}

async function buildPrompt(s, { courseId, documentId, page, selectedText, question, history, mode, scope }) {
  const course = courseOf(s, courseId);
  const doc = documentId ? docOf(s, documentId) : null;
  const parts = [`【学习上下文】`, `当前课程：${course ? course.name : "未选择"}`];
  let hasMaterial = false;
  if (doc) parts.push(`当前文件：${doc.name}`);

  if (documentId && scope === "document") {
    const texts = await readTexts(documentId);
    const full = buildDocumentText(texts, MAX_FULL_TEXT_CHARS);
    if (full) {
      hasMaterial = true;
      parts.push(`【课程资料 · 整本内容】（${doc ? doc.name : "当前文件"}）\n${full}`);
    }
    if (page) parts.push(`用户当前停留在第 ${page} 页，问题多半与这一页有关。`);
  } else if (documentId && page) {
    parts.push(`当前页码：第 ${page} 页`);
    const texts = await readTexts(documentId);
    const pageText = texts.pages[String(page)];
    if (pageText && String(pageText).trim()) {
      hasMaterial = true;
      parts.push(
        `【课程资料 · 当前页原文】（${doc ? doc.name : "当前文件"} 第 ${page} 页）\n${String(pageText).trim().slice(0, Math.floor(MAX_CONTEXT_CHARS * 0.45))}`,
      );
    }
    for (const offset of [-1, 1]) {
      const neighbour = page + offset;
      const neighbourText = texts.pages[String(neighbour)];
      if (!neighbourText || !String(neighbourText).trim()) continue;
      hasMaterial = true;
      parts.push(
        `【课程资料 · ${offset < 0 ? "上一页" : "下一页"}（第 ${neighbour} 页）】\n${String(neighbourText).trim().slice(0, 1400)}`,
      );
    }
  }

  if (selectedText && String(selectedText).trim()) {
    hasMaterial = true;
    parts.push(`用户选中的文字：\n"""\n${String(selectedText).trim().slice(0, 2000)}\n"""`);
  }

  const plan = planOf(s, courseId);
  if (plan && plan.reviewIncludeFocus && Array.isArray(plan.focusPoints) && plan.focusPoints.length > 0) {
    parts.push(
      `【学生标记的重点 / 不会的点】\n${plan.focusPoints
        .slice(0, 12)
        .map((point) => "- " + point)
        .join("\n")}\n讲解和复习时优先覆盖这些点；资料里没有依据时不要编造。`,
    );
  }

  if (doc && doc.format !== "pdf" && doc.hasMarkdown) {
    const markdown = readMarkdown(doc.id);
    if (markdown) {
      hasMaterial = true;
      parts.push(
        `【课程资料 · 文本解析】（${doc.name}）\n${markdown.slice(0, Math.floor(MAX_CONTEXT_CHARS * 0.7))}`,
      );
    }
  }

  const query = `${selectedText || ""} ${question || ""}`.trim();
  const hits = await retrieve(s, courseId, query, documentId, 4);
  if (hits.length > 0) {
    hasMaterial = true;
    let used = 0;
    const blocks = [];
    for (const hit of hits) {
      const block = `--- 资料片段：《${hit.name}》第 ${hit.page} 页 ---\n${hit.text}`;
      if (used + block.length > MAX_CONTEXT_CHARS) break;
      used += block.length;
      blocks.push(block);
    }
    if (blocks.length) parts.push(`【课程资料 · 相关片段】\n${blocks.join("\n\n")}`);
  }

  const markdownHits = retrieveMarkdown(s, courseId, query, documentId, 3);
  if (markdownHits.length > 0) {
    hasMaterial = true;
    let used = 0;
    const blocks = [];
    for (const hit of markdownHits) {
      const block = `--- 资料片段：《${hit.name}》Markdown 摘录 ---\n${hit.text}`;
      if (used + block.length > MAX_CONTEXT_CHARS) break;
      used += block.length;
      blocks.push(block);
    }
    if (blocks.length) parts.push(`【课程资料 · Markdown 相关片段】\n${blocks.join("\n\n")}`);
  }

  if (!hasMaterial) {
    parts.push(
      mode === "strict"
        ? "【课程资料】这次没有检索到可用的课程资料内容。按规则 2 说明资料不足，不要凭空补充。"
        : "【课程资料】这次没有检索到可用的课程资料内容。请直接依据你的专业知识讲解，需要时标为【专业补充】，不要谎称资料里有依据。",
    );
  }

  const historyText = (history || [])
    .slice(-6)
    .map((m) => `${m.role === "user" ? "学生" : "助教"}：${String(m.content || "").slice(0, 600)}`)
    .join("\n");

  if (historyText) parts.push(`【对话历史】\n${historyText}`);

  parts.push(`【用户问题】\n${question}`);
  return parts.join("\n\n");
}

/* ---------------- LLM ---------------- */

function resolveModel(ctx) {
  try {
    const selection = ctx.get("agentDefaultModel")?.currentSelection();
    if (selection && selection.provider && selection.model) {
      return { provider: selection.provider, model: selection.model };
    }
  } catch {
    /* 继续回退 */
  }
  return {
    provider: process.env.DSH_LW_PROVIDER || "deepseek-account",
    model: process.env.DSH_LW_MODEL || "deepseek-flash",
  };
}

async function generateText(ctx, { system, user, temperature = 0.3 }) {
  const llm = ctx.get("llm");
  if (!llm) {
    const error = new Error("模型服务不可用");
    error.status = 503;
    throw error;
  }
  const selection = resolveModel(ctx);
  let output = "";
  const stream = llm.stream({
    provider: selection.provider,
    model: selection.model,
    system,
    messages: [{ role: "user", content: [{ type: "text", text: user }] }],
    temperature,
    signal: AbortSignal.timeout(180_000),
  });
  for await (const chunk of stream) {
    if (chunk && chunk.type === "text-delta" && chunk.text) output += chunk.text;
    else if (chunk && chunk.type === "finish" && chunk.reason && chunk.reason.kind === "error") {
      throw new Error(chunk.reason.failure?.message || "模型返回错误");
    }
  }
  return output.trim();
}

function sseResponse(stream, request) {  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

async function handleChat(ctx, s, request) {
  const llm = ctx.get("llm");
  if (!llm) return fail("模型服务不可用，无法进行 AI 对话。", 503, "NO_LLM");

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
  }

  const courseId = String(body.courseId || "");
  const documentId = body.documentId ? String(body.documentId) : null;
  const question = String(body.question || "").trim();
  const selectedText = String(body.selectedText || "").trim();
  const page = Number.isFinite(Number(body.page)) ? Math.max(1, Math.floor(Number(body.page))) : null;
  const intent = String(body.intent || "ask");
  const mode = normalizeMode(body.mode);
  const scope = body.scope === "document" ? "document" : "page";

  if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
  if (!question) return fail("问题不能为空", 400, "EMPTY_QUESTION");
  if (question.length > 4000) return fail("问题过长（上限 4000 字）", 400, "QUESTION_TOO_LONG");
  if (documentId && !docOf(s, documentId)) return fail("资料不存在", 404, "NO_DOCUMENT");

  const key = chatKey(documentId, courseId);
  const history = Array.isArray(s.chats[key]) ? s.chats[key] : [];

  const userMessage = {
    id: randomUUID(),
    role: "user",
    content: question,
    page,
    selectedText: selectedText.slice(0, 600),
    intent,
    mode,
    scope,
    createdAt: new Date().toISOString(),
  };
  s.chats[key] = [...history, userMessage].slice(-80);
  await persist();

  const prompt = await buildPrompt(s, { courseId, documentId, page, selectedText, question, history, mode, scope });
  const selection = resolveModel(ctx);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      send({ type: "meta", model: selection.model, userMessageId: userMessage.id });

      let answer = "";
      let failure = null;
      try {
        const output = llm.stream({
          provider: selection.provider,
          model: selection.model,
          system: systemPromptFor(mode),
          messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
          temperature: 0.3,
          signal: request.signal,
        });
        for await (const chunk of output) {
          if (!chunk) continue;
          if (chunk.type === "text-delta" && chunk.text) {
            answer += chunk.text;
            send({ type: "delta", text: chunk.text });
          } else if (chunk.type === "finish") {
            const reason = chunk.reason;
            if (reason && reason.kind === "error") {
              failure = reason.failure?.message || "模型返回错误";
            } else if (reason && reason.kind === "aborted" && !answer.trim()) {
              failure = "生成已中止";
            }
          }
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }

      if (answer.trim()) {
        const assistant = {
          id: randomUUID(),
          role: "assistant",
          content: answer,
          page,
          model: selection.model,
          interrupted: Boolean(failure),
          createdAt: new Date().toISOString(),
        };
        s.chats[key] = [...(s.chats[key] || []), assistant].slice(-80);
        await persist();
        send({ type: "done", messageId: assistant.id, interrupted: Boolean(failure) });
      } else {
        send({ type: "error", message: failure || "模型没有返回内容，请稍后重试" });
      }
      controller.close();
    },
  });

  return sseResponse(stream, request);
}

/* ---------------- 路由 ---------------- */

function createHandler(ctx) {
  return async function route(request) {
    const url = new URL(request.url);
    const rawPath = url.pathname;
    const relative =
      rawPath === ROUTE_PREFIX
        ? ""
        : rawPath.startsWith(`${ROUTE_PREFIX}/`)
          ? rawPath.slice(ROUTE_PREFIX.length + 1)
          : "";
    const route = decodeURIComponent(relative);
    const method = request.method.toUpperCase();
    const s = await loadState();

    /* ---- 健康检查 ---- */
    if (method === "GET" && route === "health") {
      return json({
        ok: true,
        dataRoot: dataRoot(),
        model: resolveModel(ctx),
        counts: { courses: s.courses.length, documents: s.documents.length },
      });
    }

    /* ---- 状态 ---- */
    if (method === "GET" && route === "state") {
      return json({ courses: s.courses, documents: s.documents });
    }

    /* ---- 课程 ---- */
    if (method === "POST" && route === "courses") {
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || "").trim();
      if (!name) return fail("课程名称不能为空", 400, "INVALID_NAME");
      if (name.length > 40) return fail("课程名称不能超过 40 个字符", 400, "INVALID_NAME");
      const now = new Date().toISOString();
      const course = {
        id: randomUUID(),
        name,
        description: String(body.description || "").trim().slice(0, 120),
        color: String(body.color || "#6f8f7a"),
        createdAt: now,
        updatedAt: now,
      };
      s.courses.push(course);
      await persist();
      return json({ course }, 201);
    }

    if (method === "PATCH" && route === "courses") {
      const body = await request.json().catch(() => ({}));
      const course = courseOf(s, String(body.id || ""));
      if (!course) return fail("课程不存在", 404, "NO_COURSE");
      if (typeof body.name === "string" && body.name.trim()) course.name = body.name.trim().slice(0, 40);
      if (typeof body.description === "string") course.description = body.description.trim().slice(0, 120);
      course.updatedAt = new Date().toISOString();
      await persist();
      return json({ course });
    }

    if (method === "DELETE" && route === "courses") {
      const courseId = String(url.searchParams.get("id") || "");
      const index = s.courses.findIndex((c) => c.id === courseId);
      if (index === -1) return fail("课程不存在", 404, "NO_COURSE");
      s.courses.splice(index, 1);
      const removed = s.documents.filter((d) => d.courseId === courseId);
      s.documents = s.documents.filter((d) => d.courseId !== courseId);
      s.annotations = (s.annotations || []).filter((a) => a.courseId !== courseId);
      s.notes = (s.notes || []).filter((n) => n.courseId !== courseId);
      s.cards = (s.cards || []).filter((c) => c.courseId !== courseId);
      for (const doc of removed) {
        delete s.chats[doc.id];
        await fsp.rm(originalPath(doc.id, doc.ext || ".pdf"), { force: true }).catch(() => undefined);
        await fsp.rm(textPath(doc.id), { force: true }).catch(() => undefined);
        await fsp.rm(markdownPath(doc.id), { force: true }).catch(() => undefined);
        state.textCache.delete(doc.id);
        state.markdownCache.delete(doc.id);
      }
      delete s.chats[`course:${courseId}`];
      delete s.plans[courseId];
      await persist();
      return json({ deleted: true });
    }

    /* ---- 资料 ---- */
    if (method === "POST" && route === "documents") {
      const courseId = url.searchParams.get("courseId") || "";
      const course = courseOf(s, courseId);
      if (!course) return fail("课程不存在", 404, "NO_COURSE");
      const declared = Number(request.headers.get("content-length") || 0);
      if (declared > MAX_PDF_BYTES) return fail("文件超过 80 MB 上限", 413, "TOO_LARGE");
      const buffer = Buffer.from(await request.arrayBuffer());
      if (buffer.length === 0) return fail("文件为空", 400, "EMPTY_FILE");
      if (buffer.length > MAX_PDF_BYTES) return fail("文件超过 80 MB 上限", 413, "TOO_LARGE");

      const rawName = String(request.headers.get("x-file-name") || "");
      let decodedName = rawName;
      try {
        decodedName = decodeURIComponent(rawName);
      } catch {
        decodedName = rawName;
      }
      const ext = path.extname(decodedName).toLowerCase();
      const format = FORMAT_BY_EXT[ext];
      if (!format) {
        return fail("仅支持 PDF / DOCX / PPTX / TXT / Markdown 文件", 415, "UNSUPPORTED_TYPE");
      }
      if (format === "pdf" && buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
        return fail("文件不是有效的 PDF", 415, "INVALID_PDF");
      }
      if ((format === "docx" || format === "pptx") && !(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
        return fail("文件不是有效的 Office 文档（缺少 ZIP 文件头）", 415, "INVALID_OFFICE");
      }

      const name = safeName(decodedName, ext);
      const docId = randomUUID();
      ensureDirs();
      const filePath = originalPath(docId, ext);
      await fsp.writeFile(filePath, buffer);

      let markdown = null;
      let pageCount = 0;
      if (format !== "pdf") {
        try {
          /* 非 PDF 直接在 Node 里抽文本：不依赖 Python / MarkItDown，纯文本也不需要 Markdown 转换。 */
          const extracted = extractDocumentText(buffer, { format, ext });
          markdown = String(extracted.markdown || "").trim();
          if (!markdown) throw new Error("没有提取到文字，可能是空文档或文件已损坏");
          pageCount = Number(extracted.pageCount) || 0;
          await fsp.writeFile(markdownPath(docId), markdown, "utf8");
          state.markdownCache.set(docId, markdown);
        } catch (error) {
          await fsp.rm(filePath, { force: true }).catch(() => undefined);
          return fail(
            `解析失败：${error instanceof Error ? error.message : String(error)}`,
            422,
            "CONVERT_FAILED",
          );
        }
      }

      const now = new Date().toISOString();
      const document = {
        id: docId,
        courseId,
        name,
        size: buffer.length,
        ext,
        format,
        pageCount,
        hasText: false,
        hasMarkdown: Boolean(markdown),
        markdownChars: markdown ? markdown.length : 0,
        progress: { page: 1, zoom: 1 },
        createdAt: now,
        updatedAt: now,
      };
      s.documents.push(document);
      await persist();
      return json({ document }, 201);
    }

    if (method === "DELETE" && route === "documents") {
      const docId = String(url.searchParams.get("id") || "");
      const doc = docOf(s, docId);
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      s.documents = s.documents.filter((d) => d.id !== docId);
      s.annotations = (s.annotations || []).filter((a) => a.documentId !== docId);
      s.notes = (s.notes || []).filter((n) => n.documentId !== docId);
      s.cards = (s.cards || []).filter((c) => c.documentId !== docId);
      delete s.chats[docId];
      await fsp.rm(originalPath(doc.id, doc.ext || ".pdf"), { force: true }).catch(() => undefined);
      await fsp.rm(textPath(docId), { force: true }).catch(() => undefined);
      await fsp.rm(markdownPath(docId), { force: true }).catch(() => undefined);
      state.textCache.delete(docId);
      state.markdownCache.delete(docId);
      await persist();
      return json({ deleted: true });
    }

    if (method === "GET" && route === "documents/file") {
      const docId = String(url.searchParams.get("id") || "");
      const doc = docOf(s, docId);
      if (!idOk(docId) || !doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const ext = doc.ext || ".pdf";
      let bytes;
      try {
        bytes = await fsp.readFile(originalPath(docId, ext));
      } catch {
        return fail("原始文件已丢失，请重新上传该资料", 404, "FILE_MISSING");
      }
      const contentType =
        ext === ".pdf"
          ? "application/pdf"
          : ext === ".docx"
            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            : ext === ".pptx"
              ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
              : ext === ".md" || ext === ".markdown"
                ? "text/markdown; charset=utf-8"
                : "text/plain; charset=utf-8";
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": contentType,
          "content-length": String(bytes.byteLength),
          "cache-control": "private, max-age=600",
        },
      });
    }

    if (method === "GET" && route === "documents/markdown") {
      const docId = String(url.searchParams.get("id") || "");
      const doc = docOf(s, docId);
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const markdown = readMarkdown(docId);
      if (!markdown) return fail("这份资料没有文本解析结果", 404, "NO_MARKDOWN");
      return new Response(markdown, {
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    if (method === "PUT" && route === "documents/markdown") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const doc = docOf(s, String(body.id || ""));
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const markdown = String(body.markdown ?? "");
      if (!markdown.trim()) return fail("内容不能为空", 400, "EMPTY_MARKDOWN");
      if (markdown.length > 400_000) return fail("内容过长（上限 40 万字）", 413, "MARKDOWN_TOO_LONG");
      ensureDirs();
      await fsp.writeFile(markdownPath(doc.id), markdown, "utf8");
      state.markdownCache.set(doc.id, markdown);
      doc.hasMarkdown = true;
      doc.markdownChars = markdown.length;
      doc.updatedAt = new Date().toISOString();
      await persist();
      return json({ saved: true, chars: markdown.length });
    }

    if (method === "POST" && route === "documents/text") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const doc = docOf(s, String(body.id || ""));
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const pages = {};
      const list = Array.isArray(body.pages) ? body.pages.slice(0, MAX_PAGES_TEXT) : [];
      for (const item of list) {
        const page = Number(item?.page);
        if (!Number.isFinite(page) || page < 1) continue;
        const text = String(item?.text || "").slice(0, 20000);
        if (text.trim()) pages[String(page)] = text;
      }
      const pageCount = Math.max(0, Number(body.pageCount) || list.length);
      ensureDirs();
      await fsp.writeFile(textPath(doc.id), JSON.stringify({ pageCount, pages }), "utf8");
      state.textCache.set(doc.id, { pageCount, pages });
      doc.pageCount = pageCount;
      doc.hasText = Object.keys(pages).length > 0;
      doc.updatedAt = new Date().toISOString();
      await persist();
      return json({ saved: true, pageCount, textPages: Object.keys(pages).length });
    }

    if (method === "GET" && route === "documents/text") {
      const docId = String(url.searchParams.get("id") || "");
      if (!docOf(s, docId)) return fail("资料不存在", 404, "NO_DOCUMENT");
      const page = Number(url.searchParams.get("page") || 1);
      const texts = await readTexts(docId);
      return json({
        page,
        text: texts.pages[String(page)] || "",
        pageCount: texts.pageCount,
      });
    }

    /* ---- 批注 ---- */
    if (method === "GET" && route === "annotations") {
      const documentId = String(url.searchParams.get("documentId") || "");
      if (!docOf(s, documentId)) return fail("资料不存在", 404, "NO_DOCUMENT");
      const list = (s.annotations || [])
        .filter((item) => item.documentId === documentId)
        .sort((a, b) => a.page - b.page || String(a.createdAt).localeCompare(String(b.createdAt)));
      return json({ annotations: list });
    }

    if (method === "POST" && route === "annotations") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const doc = docOf(s, String(body.documentId || ""));
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const page = Math.max(1, Math.floor(Number(body.page) || 1));
      const type = ["highlight", "underline", "note", "sticky"].includes(String(body.type))
        ? String(body.type)
        : "highlight";
      const rects = Array.isArray(body.rects)
        ? body.rects
            .slice(0, 120)
            .map((rect) => ({
              x: Number(rect && rect.x),
              y: Number(rect && rect.y),
              w: Number(rect && rect.w),
              h: Number(rect && rect.h),
            }))
            .filter(
              (rect) =>
                [rect.x, rect.y, rect.w, rect.h].every((value) => Number.isFinite(value)) &&
                rect.x >= 0 &&
                rect.y >= 0 &&
                rect.w > 0 &&
                rect.h > 0 &&
                rect.x + rect.w <= 1.02 &&
                rect.y + rect.h <= 1.02,
            )
        : [];
      const text = String(body.text || "").trim().slice(0, 4000);
      const comment = String(body.comment || "").trim().slice(0, 2000);
      if (!text && !comment) return fail("批注内容不能为空", 400, "EMPTY_ANNOTATION");
      if (rects.length === 0 && doc.format === "pdf" && type !== "note" && type !== "sticky") {
        return fail("缺少选区位置", 400, "INVALID_RECTS");
      }
      const now = new Date().toISOString();
      const annotation = {
        id: randomUUID(),
        courseId: doc.courseId,
        documentId: doc.id,
        page,
        type,
        color: String(body.color || (type === "underline" ? "#5b7f9e" : "#e0b95c")).slice(0, 20),
        text,
        comment,
        rects,
        createdAt: now,
        updatedAt: now,
      };
      s.annotations = [...(s.annotations || []), annotation];
      await persist();
      return json({ annotation }, 201);
    }

    if (method === "PATCH" && route === "annotations") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const annotation = (s.annotations || []).find((item) => item.id === String(body.id || ""));
      if (!annotation) return fail("批注不存在", 404, "NO_ANNOTATION");
      if (typeof body.comment === "string") annotation.comment = body.comment.trim().slice(0, 2000);
      if (typeof body.color === "string" && body.color.trim()) annotation.color = body.color.trim().slice(0, 20);
      annotation.updatedAt = new Date().toISOString();
      await persist();
      return json({ annotation });
    }

    if (method === "DELETE" && route === "annotations") {
      const annotationId = String(url.searchParams.get("id") || "");
      const before = (s.annotations || []).length;
      s.annotations = (s.annotations || []).filter((item) => item.id !== annotationId);
      if (s.annotations.length === before) return fail("批注不存在", 404, "NO_ANNOTATION");
      await persist();
      return json({ deleted: true });
    }

    /* ---- 笔记 ---- */
    if (method === "GET" && route === "notes") {
      const courseId = String(url.searchParams.get("courseId") || "");
      const documentId = url.searchParams.get("documentId");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const list = (s.notes || [])
        .filter((note) => note.courseId === courseId)
        .filter((note) => (documentId ? note.documentId === documentId : true))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return json({ notes: list });
    }

    if (method === "POST" && route === "notes") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const documentId = body.documentId ? String(body.documentId) : null;
      if (documentId && !docOf(s, documentId)) return fail("资料不存在", 404, "NO_DOCUMENT");
      const content = String(body.content || "").trim().slice(0, 30000);
      if (!content) return fail("笔记内容不能为空", 400, "EMPTY_NOTE");
      const tags = Array.isArray(body.tags)
        ? body.tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean).slice(0, 8)
        : [];
      const now = new Date().toISOString();
      const note = {
        id: randomUUID(),
        courseId,
        documentId,
        page: Number.isFinite(Number(body.page)) ? Math.max(1, Math.floor(Number(body.page))) : null,
        title: String(body.title || "未命名笔记").trim().slice(0, 120) || "未命名笔记",
        content,
        tags,
        source: ["ai", "user", "summary", "annotation"].includes(String(body.source)) ? String(body.source) : "user",
        createdAt: now,
        updatedAt: now,
      };
      s.notes = [...(s.notes || []), note];
      await persist();
      return json({ note }, 201);
    }

    if (method === "PATCH" && route === "notes") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const note = (s.notes || []).find((item) => item.id === String(body.id || ""));
      if (!note) return fail("笔记不存在", 404, "NO_NOTE");
      if (typeof body.title === "string" && body.title.trim()) note.title = body.title.trim().slice(0, 120);
      if (typeof body.content === "string" && body.content.trim()) note.content = body.content.trim().slice(0, 30000);
      if (Array.isArray(body.tags)) {
        note.tags = body.tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean).slice(0, 8);
      }
      note.updatedAt = new Date().toISOString();
      await persist();
      return json({ note });
    }

    if (method === "DELETE" && route === "notes") {
      const noteId = String(url.searchParams.get("id") || "");
      const before = (s.notes || []).length;
      s.notes = (s.notes || []).filter((item) => item.id !== noteId);
      if (s.notes.length === before) return fail("笔记不存在", 404, "NO_NOTE");
      await persist();
      return json({ deleted: true });
    }

    /* ---- 汇总本章笔记 ---- */
    if (method === "POST" && route === "notes/summarize") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      const documentId = String(body.documentId || "");
      const course = courseOf(s, courseId);
      const doc = docOf(s, documentId);
      if (!course) return fail("课程不存在", 404, "NO_COURSE");
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const docNotes = (s.notes || []).filter((note) => note.documentId === documentId);
      const docAnnotations = (s.annotations || []).filter((item) => item.documentId === documentId);
      if (docNotes.length === 0 && docAnnotations.length === 0) {
        return fail("当前资料还没有笔记或批注，先阅读并记录一些内容吧", 400, "NO_MATERIAL");
      }
      const lines = [];
      for (const annotation of docAnnotations) {
        const pageLabel = `第 ${annotation.page} 页`;
        lines.push(
          `[批注 · ${pageLabel}] ${annotation.text}${annotation.comment ? `\n批注备注：${annotation.comment}` : ""}`,
        );
      }
      for (const note of docNotes) {
        lines.push(`[笔记 · ${note.page ? `第 ${note.page} 页 · ` : ""}${note.title}]\n${note.content}`);
      }
      const material = lines.join("\n\n").slice(0, 12000);
      let summary;
      try {
        summary = await generateText(ctx, {
          system:
            "你是学习助理。请把学生的零散批注与笔记整理成一份结构化的章节笔记（Markdown），要求：合并重复内容，按主题分组，保留页码依据，明确标出学生还没有掌握或容易混淆的点；不得编造资料之外的知识或考试重点。",
          user: `课程：${course.name}\n资料：${doc.name}\n\n以下是我的批注与笔记：\n\n${material}`,
          temperature: 0.3,
        });
      } catch (error) {
        return fail(`汇总失败：${error instanceof Error ? error.message : String(error)}`, 502, "SUMMARY_FAILED");
      }
      if (!summary.trim()) return fail("模型没有返回内容", 502, "SUMMARY_EMPTY");
      const now = new Date().toISOString();
      const note = {
        id: randomUUID(),
        courseId,
        documentId,
        page: null,
        title: `${doc.name.replace(/\.pdf$/i, "")} · 章节笔记`,
        content: summary.trim().slice(0, 30000),
        tags: ["章节笔记", "AI汇总"],
        source: "summary",
        createdAt: now,
        updatedAt: now,
      };
      s.notes = [...(s.notes || []), note];
      await persist();
      return json({ note }, 201);
    }

    /* ---- 知识卡 ---- */
    if (method === "GET" && route === "cards") {
      const courseId = String(url.searchParams.get("courseId") || "");
      const documentId = String(url.searchParams.get("documentId") || "");
      const onlyDue = url.searchParams.get("due") === "1";
      const now = Date.now();
      let list = (s.cards || []).slice();
      if (courseId) list = list.filter((card) => card.courseId === courseId);
      if (documentId) list = list.filter((card) => card.documentId === documentId);
      if (onlyDue) list = list.filter((card) => isDue(card, now));
      const rank = { weak: 0, new: 1, learning: 2, familiar: 3, mastered: 4 };
      list = list
        .map((card) => ({ ...card, level: cardLevel(card), due: isDue(card, now) }))
        .sort(
          (a, b) =>
            (rank[a.level] ?? 9) - (rank[b.level] ?? 9) ||
            String(a.dueAt || "").localeCompare(String(b.dueAt || "")),
        );
      return json({ cards: list, summary: cardSummary(s, courseId) });
    }

    if (method === "POST" && route === "cards") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const documentId = body.documentId ? String(body.documentId) : null;
      if (documentId && !docOf(s, documentId)) return fail("资料不存在", 404, "NO_DOCUMENT");
      const back = String(body.back || "").trim().slice(0, CARD_MAX_BACK);
      const front =
        String(body.front || "").trim().slice(0, CARD_MAX_FRONT) ||
        (back ? back.replace(/\s+/g, " ").slice(0, 80) : "");
      if (!front && !back) return fail("卡片内容不能为空", 400, "EMPTY_CARD");
      const tags = Array.isArray(body.tags)
        ? body.tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean).slice(0, 8)
        : [];
      const now = new Date().toISOString();
      const card = {
        id: randomUUID(),
        courseId,
        documentId,
        page: Number.isFinite(Number(body.page)) ? Math.max(1, Math.floor(Number(body.page))) : null,
        front,
        back: back || front,
        sourceText: String(body.sourceText || "").trim().slice(0, 2000),
        tags,
        noteId: body.noteId ? String(body.noteId) : null,
        box: 0,
        ease: 2.5,
        intervalDays: 0,
        reps: 0,
        lapses: 0,
        dueAt: now,
        createdAt: now,
        updatedAt: now,
      };
      s.cards = [...(s.cards || []), card];
      await persist();
      return json({ card: { ...card, level: cardLevel(card), due: true } }, 201);
    }

    if (method === "PATCH" && route === "cards") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const card = cardOf(s, String(body.id || ""));
      if (!card) return fail("知识卡不存在", 404, "NO_CARD");
      if (typeof body.front === "string" && body.front.trim()) {
        card.front = body.front.trim().slice(0, CARD_MAX_FRONT);
      }
      if (typeof body.back === "string" && body.back.trim()) {
        card.back = body.back.trim().slice(0, CARD_MAX_BACK);
      }
      if (Array.isArray(body.tags)) {
        card.tags = body.tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean).slice(0, 8);
      }
      card.updatedAt = new Date().toISOString();
      await persist();
      return json({ card: { ...card, level: cardLevel(card), due: isDue(card) } });
    }

    if (method === "DELETE" && route === "cards") {
      const cardId = String(url.searchParams.get("id") || "");
      const before = (s.cards || []).length;
      s.cards = (s.cards || []).filter((card) => card.id !== cardId);
      if (s.cards.length === before) return fail("知识卡不存在", 404, "NO_CARD");
      await persist();
      return json({ deleted: true });
    }

    /* 自评或判分之后落一次复习结果 */
    if (method === "POST" && route === "cards/schedule") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const card = cardOf(s, String(body.id || ""));
      if (!card) return fail("知识卡不存在", 404, "NO_CARD");
      Object.assign(card, scheduleCard(card, body.grade), { updatedAt: new Date().toISOString() });
      await persist();
      return json({ card: { ...card, level: cardLevel(card), due: isDue(card) } });
    }

    /* 基于卡片出一道题（不落库，不影响掌握度） */
    if (method === "POST" && route === "cards/quiz") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const card = cardOf(s, String(body.id || ""));
      if (!card) return fail("知识卡不存在", 404, "NO_CARD");
      const plan = planOf(s, card.courseId);
      const focusPoints = plan && plan.reviewIncludeFocus && Array.isArray(plan.focusPoints)
        ? plan.focusPoints.slice(0, 8)
        : [];
      let question;
      try {
        question = await generateText(ctx, {
          system:
            "你是出题助教。根据给定的知识卡出一道题，考察学生是否真正理解、能否用自己的话解释或应用，不要考死记硬背。只输出题干本身，不超过 120 字；不要给答案、不要编号、不要任何解释或前后缀。如果给了学生标记的重点/不会的点，优先围绕这些点出题，但不要编造卡片之外的知识。",
          user: [
            `【知识卡】${card.front}`,
            `【卡片内容】${card.back}`,
            card.sourceText ? `【原文摘录】${card.sourceText}` : "",
            focusPoints.length > 0 ? `【学生标记的重点 / 不会的点】\n${focusPoints.map((point) => "- " + point).join("\n")}` : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
          temperature: 0.6,
        });
      } catch (error) {
        return fail(`出题失败：${error instanceof Error ? error.message : String(error)}`, 502, "QUIZ_FAILED");
      }
      const cleaned = String(question || "")
        .replace(/^["'“”\s]+|["'“”\s]+$/g, "")
        .slice(0, 400);
      if (!cleaned) return fail("模型没有返回题目", 502, "QUIZ_EMPTY");
      return json({ question: cleaned });
    }

    /* 判分 + 更新掌握度 */
    if (method === "POST" && route === "cards/grade") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const card = cardOf(s, String(body.id || ""));
      if (!card) return fail("知识卡不存在", 404, "NO_CARD");
      const question = String(body.question || "").trim().slice(0, 600);
      const answer = String(body.answer || "").trim().slice(0, 4000);
      if (!answer) return fail("先写下你的回答再提交", 400, "EMPTY_ANSWER");
      let raw;
      try {
        raw = await generateText(ctx, {
          system: [
            "你是严格但鼓励学生的助教。判断学生对这张知识卡的回答是否真正理解。",
            "只输出 JSON，不要任何其他文字，格式：",
            '{"score":0,"verdict":"一句话结论","reason":"对在哪/错在哪","advice":"下一步怎么练"}',
            "score 取值：0=完全不对或答非所问；1=只记住字面或有明显误解；2=基本正确但缺关键点；3=准确且能说清为什么。",
          ].join("\n"),
          user: [
            `【知识卡】${card.front}`,
            `【卡片内容】${card.back}`,
            question ? `【题目】${question}` : "",
            `【学生回答】${answer}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          temperature: 0.2,
        });
      } catch (error) {
        return fail(`判分失败：${error instanceof Error ? error.message : String(error)}`, 502, "GRADE_FAILED");
      }
      const parsed = parseJsonLoose(raw);
      const score = Math.max(0, Math.min(3, Math.floor(Number(parsed?.score)) || 0));
      const feedback = {
        verdict: String(parsed?.verdict || "").slice(0, 120),
        reason: String(parsed?.reason || "").slice(0, 600),
        advice: String(parsed?.advice || "").slice(0, 600),
      };
      Object.assign(card, scheduleCard(card, score), {
        lastFeedback: { ...feedback, score, question, answer: answer.slice(0, 600), at: new Date().toISOString() },
        updatedAt: new Date().toISOString(),
      });
      await persist();
      return json({
        score,
        feedback,
        card: { ...card, level: cardLevel(card), due: isDue(card) },
      });
    }

    /* ---- 学习计划 ---- */
    if (method === "GET" && route === "plan") {
      const courseId = String(url.searchParams.get("courseId") || "");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const plan = planOf(s, courseId);
      return json({
        plan,
        stats: courseTotals(s, courseId),
        daysLeft: planDaysLeft(plan),
        today: studySnapshot(s, courseId),
      });
    }

    if (method === "PUT" && route === "plan") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const now = new Date().toISOString();
      const previous = planOf(s, courseId) || {};
      const plan = {
        examDate: normalizeExamDate(body.examDate),
        dailyMinutes: clampInt(body.dailyMinutes, 5, 240, 30),
        level: PLAN_LEVELS.includes(String(body.level)) ? String(body.level) : "concept",
        status: PLAN_STATUS.includes(String(body.status)) ? String(body.status) : "fresh",
        concern: String(body.concern || "").trim().slice(0, 400),
        focusPoints: normalizeFocusPoints(
          body.focusPoints === undefined ? previous.focusPoints : body.focusPoints,
        ),
        reviewIncludeFocus:
          body.reviewIncludeFocus === undefined
            ? Boolean(previous.reviewIncludeFocus)
            : Boolean(body.reviewIncludeFocus),
        note: String(previous.note || ""),
        stages: Array.isArray(previous.stages) ? previous.stages : [],
        reports: Array.isArray(previous.reports) ? previous.reports : [],
        lastReportDate: previous.lastReportDate || null,
        startedAt: previous.startedAt || now,
        createdAt: previous.createdAt || now,
        updatedAt: now,
        generatedBy: previous.generatedBy || "none",
      };
      s.plans[courseId] = plan;
      await persist();
      return json({ plan, stats: courseTotals(s, courseId), daysLeft: planDaysLeft(plan), today: studySnapshot(s, courseId) });
    }

    if (method === "DELETE" && route === "plan") {
      const courseId = String(url.searchParams.get("courseId") || "");
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      delete s.plans[courseId];
      await persist();
      return json({ deleted: true });
    }

    /* 让 AI 基于目标与课程规模给阶段策略；失败时用本地兜底，计划不会没有 */
    if (method === "POST" && route === "plan/generate") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      const course = courseOf(s, courseId);
      if (!course) return fail("课程不存在", 404, "NO_COURSE");
      const previous = planOf(s, courseId) || {};
      const draft = {
        examDate: normalizeExamDate(body.examDate),
        dailyMinutes: clampInt(body.dailyMinutes, 5, 240, 30),
        level: PLAN_LEVELS.includes(String(body.level)) ? String(body.level) : "concept",
        status: PLAN_STATUS.includes(String(body.status)) ? String(body.status) : "fresh",
        concern: String(body.concern || "").trim().slice(0, 400),
        focusPoints: normalizeFocusPoints(
          body.focusPoints === undefined ? previous.focusPoints : body.focusPoints,
        ),
        reviewIncludeFocus:
          body.reviewIncludeFocus === undefined
            ? Boolean(previous.reviewIncludeFocus)
            : Boolean(body.reviewIncludeFocus),
      };
      const stats = courseTotals(s, courseId);
      const days = planDaysLeft(draft);

      let note = "";
      let stages = [];
      try {
        const raw = await generateText(ctx, {
          system: [
            "你是学习计划教练。根据学生的目标、可投入时间和课程规模，给出 2-5 个阶段的学习策略。",
            "只输出 JSON，不要其他文字，格式：",
            '{"note":"一句话总览，不超过 60 字","stages":[{"title":"阶段名，不超过 12 字","principle":"这一阶段怎么做、为什么，不超过 100 字"}]}',
            "硬性要求：",
            "- 不要编造具体日期、页数、题量；只给顺序、重点与方法。",
            "- 阶段要有递进：先框架，再精读，再补薄弱，最后回忆自测。",
            "- 距离考试 <=7 天时压缩为 2-3 个阶段，优先能拿分的内容。",
            "- 学生已说明的顾虑要在某个阶段里被回应。",
            "- 如果学生列了重点/不会的点，阶段安排要覆盖这些点；不要编造学生没写的内容。",
          ].join("\n"),
          user: [
            `课程：${course.name}`,
            `目标掌握程度：${LEVEL_TEXT[draft.level]}`,
            `当前状态：${STATUS_TEXT[draft.status]}`,
            `每天可投入：${draft.dailyMinutes} 分钟`,
            days === null ? "距离考试：未设置" : `距离考试：${days} 天`,
            `资料：${stats.documents} 份，共 ${stats.pages} 页`,
            `已有知识卡：${stats.cards} 张（已掌握 ${stats.mastered}，薄弱 ${stats.weak}）`,
            `学生最担心的：${draft.concern || "未填写"}`,
            `重点 / 不会的点：${draft.focusPoints.length ? draft.focusPoints.join("、") : "未填写"}`,
            `复习时是否带上这些重点：${draft.reviewIncludeFocus ? "是" : "否"}`,
          ].join("\n"),
          temperature: 0.4,
        });
        const parsed = parseJsonLoose(raw);
        if (parsed && Array.isArray(parsed.stages) && parsed.stages.length > 0) {
          note = String(parsed.note || "").slice(0, 200);
          stages = parsed.stages
            .slice(0, 5)
            .map((item) => ({
              title: String(item.title || "").trim().slice(0, 30),
              principle: String(item.principle || "").trim().slice(0, 240),
            }))
            .filter((item) => item.title && item.principle);
        }
      } catch {
        /* 回退到本地模板 */
      }

      let generatedBy = "ai";
      if (stages.length === 0) {
        stages = fallbackStages({ days, level: draft.level });
        note = "按可投入时间与课程规模生成的通用节奏。";
        generatedBy = "fallback";
      }

      const now = new Date().toISOString();
      const plan = {
        ...draft,
        note,
        stages,
        reports: Array.isArray(previous.reports) ? previous.reports : [],
        lastReportDate: previous.lastReportDate || null,
        startedAt: previous.startedAt || now,
        createdAt: previous.createdAt || now,
        updatedAt: now,
        generatedBy,
      };
      s.plans[courseId] = plan;
      await persist();
      return json({ plan, stats, daysLeft: days, today: studySnapshot(s, courseId) });
    }

    /* 结束今天的学习：直接生成「学习建议 + 明日任务」 */
    if (method === "POST" && route === "plan/report") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const courseId = String(body.courseId || "");
      const course = courseOf(s, courseId);
      if (!course) return fail("课程不存在", 404, "NO_COURSE");
      const plan = planOf(s, courseId);
      if (!plan) return fail("还没有学习计划", 404, "NO_PLAN");
      const date = normalizeExamDate(body.date) || localDateKey();
      if (date > localDateKey()) return fail("不能给未来的日期生成建议", 400, "FUTURE_DATE");
      try {
        const report = await generateDailyReport(ctx, s, course, plan, date, {
          force: Boolean(body.force),
          mode: String(body.mode || ""),
        });
        return json({
          plan,
          report,
          stats: studySnapshot(s, courseId, date),
          today: studySnapshot(s, courseId),
          daysLeft: planDaysLeft(plan),
        });
      } catch (error) {
        return fail(
          `生成学习建议失败：${error instanceof Error ? error.message : String(error)}`,
          500,
          "REPORT_FAILED",
        );
      }
    }

    /* ---- 阅读进度 ---- */
    if (method === "PUT" && route === "progress") {
      const body = await request.json().catch(() => null);
      if (!body) return fail("请求体不是合法 JSON", 400, "INVALID_BODY");
      const doc = docOf(s, String(body.id || ""));
      if (!doc) return fail("资料不存在", 404, "NO_DOCUMENT");
      const page = Math.max(1, Math.floor(Number(body.page) || 1));
      const zoom = Math.min(3, Math.max(0.5, Number(body.zoom) || 1));
      doc.progress = { page, zoom };
      doc.updatedAt = new Date().toISOString();
      recordPageView(s, doc, page);
      await persist();
      return json({ progress: doc.progress });
    }

    /* ---- 对话 ---- */
    if (method === "GET" && route === "chat") {
      const courseId = String(url.searchParams.get("courseId") || "");
      const docId = url.searchParams.get("documentId") || null;
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      const messages = getChats(s, courseId, docId);
      return json({ messages });
    }

    if (method === "DELETE" && route === "chat") {
      const courseId = String(url.searchParams.get("courseId") || "");
      const docId = url.searchParams.get("documentId") || null;
      if (!courseOf(s, courseId)) return fail("课程不存在", 404, "NO_COURSE");
      s.chats[chatKey(docId, courseId)] = [];
      await persist();
      return json({ cleared: true });
    }

    if (method === "POST" && route === "chat") {
      return handleChat(ctx, s, request);
    }

    /* ---- 旁注页（独立网页，可在浏览器里和 WPS 并排） ---- */
    if (method === "GET" && route === "companion") {
      try {
        const html = await fsp.readFile(path.join(PLUGIN_DIR, "assets", "companion.html"), "utf8");
        return new Response(html, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      } catch {
        return fail("旁注页资源缺失，请重新安装插件", 404, "ASSET_MISSING");
      }
    }

    /* ---- 静态资源（PDF worker） ---- */
    if (method === "GET" && route === "assets/pdf.worker.min.mjs") {
      try {
        const bytes = await fsp.readFile(path.join(PLUGIN_DIR, "assets", "pdf.worker.min.mjs"));
        return new Response(new Uint8Array(bytes), {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "public, max-age=86400",
          },
        });
      } catch {
        return fail("PDF worker 资源缺失", 404, "ASSET_MISSING");
      }
    }

    return fail(`未知接口：${method} ${route}`, 404, "NOT_FOUND");
  };
}

function debugLog(message) {
  try {
    const d = dirs();
    mkdirSync(d.root, { recursive: true });
    appendFileSync(path.join(d.root, "debug.log"), `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {
    /* 日志失败不影响插件 */
  }
}

/* 等待 webServer 服务就绪再激活；DSH 启动时插件可能先于 webServer 加载 */
export const inject = ["webServer"];

export function apply(ctx) {
  const tryRegister = () => {
    const webServer = ctx.get("webServer");
    debugLog(`apply() called; webServer=${Boolean(webServer)}`);
    if (!webServer) return false;
    const route = createHandler(ctx);
    try {
      const dispose = webServer.register({
        kind: "prefix",
        path: ROUTE_PREFIX,
        handler: (req, res) => nodeHandler(route, req, res),
      });
      debugLog(`route registered at ${ROUTE_PREFIX}`);
      ctx.effect(() => dispose, "learning-workbench/routes");
      return true;
    } catch (error) {
      debugLog(`route registration failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };

  if (tryRegister()) return;

  /* 兜底：万一 inject 没有生效，最多重试 20 次（10 秒） */
  let attempts = 0;
  const timer = setInterval(() => {
    attempts += 1;
    let ok = false;
    try {
      ok = tryRegister();
    } catch {
      ok = true;
    }
    if (ok || attempts >= 20) {
      clearInterval(timer);
      if (!ok) debugLog("10 秒内 webServer 仍未就绪，插件未激活；请重载插件");
    }
  }, 500);
  if (typeof timer.unref === "function") timer.unref();
  ctx.effect(() => () => clearInterval(timer), "learning-workbench/retry");
}

/* ---------------- Node HTTP 适配层 ---------------- */

function isLoopbackHost(hostHeader) {
  const hostname = String(hostHeader || "")
    .replace(/:\d+$/, "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return hostname === "localhost" || hostname === "::1" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

async function readBody(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) {
      const error = new Error("请求体过大");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function nodeHandler(route, req, res) {
  // 仅接受本机来源，避免任意局域网客户端读写学习资料
  if (!isLoopbackHost(req.headers.host)) {
    res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { code: "FORBIDDEN_HOST", message: "只允许本机访问" } }));
    return;
  }

  const controller = new AbortController();
  req.on("aborted", () => controller.abort());
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  const host = String(req.headers.host || "127.0.0.1");
  const method = String(req.method || "GET").toUpperCase();
  const url = new URL(String(req.url || "/"), `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }

  let body;
  if (method !== "GET" && method !== "HEAD") {
    try {
      body = await readBody(req, 95 * 1024 * 1024);
    } catch (error) {
      if (error && error.status === 413) {
        res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: { code: "TOO_LARGE", message: "请求体超过上限" } }));
        return;
      }
      throw error;
    }
  }

  let response;
  try {
    const request = new Request(url, { method, headers, body, signal: controller.signal });
    response = await route(request);
  } catch (error) {
    response = fail(error instanceof Error ? error.message : String(error), 500, "INTERNAL");
  }

  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
    } catch {
      /* 客户端断开或流被取消 */
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
  }
  res.end();
}
