/**
 * 真实环境端到端验证：调用正在运行的 DSH 插件（默认 127.0.0.1:32083），
 * 建一个临时课程与知识卡，走真实模型的出题与判分，最后删除临时课程。
 * 会消耗少量模型调用；失败时也会清理临时课程。
 *
 * 用法：node scripts/e2e-cards-live.mjs [baseUrl]
 */
const BASE = (process.argv[2] || "http://127.0.0.1:32083") + "/learning-workbench";
const NAME = "__e2e_" + Date.now().toString(36) + "__";

async function call(path, options) {
  const response = await fetch(BASE + path, {
    ...options,
    headers: { "content-type": "application/json", ...(options && options.headers) },
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const message = (data && data.error && data.error.message) || "HTTP " + response.status;
    const error = new Error(message);
    error.code = data && data.error ? data.error.code : "HTTP_ERROR";
    throw error;
  }
  return data;
}

let courseId = null;
let failures = 0;
function check(label, ok, detail) {
  if (ok) console.log("  ✓", label);
  else {
    failures += 1;
    console.log("  ✗", label, detail === undefined ? "" : "→ " + JSON.stringify(detail).slice(0, 400));
  }
}

try {
  console.log("0) 插件在线检查");
  const health = await call("/health");
  check("health 正常", health.ok === true, health);

  console.log("1) 建临时课程与知识卡");
  const course = await call("/courses", {
    method: "POST",
    body: JSON.stringify({ name: NAME }),
  });
  courseId = course.course.id;
  const made = await call("/cards", {
    method: "POST",
    body: JSON.stringify({
      courseId,
      front: "为什么边际成本曲线与平均总成本曲线相交于平均总成本的最低点？",
      back: "当边际成本低于平均总成本时，平均总成本被拉低；高于时被抬高；所以交于最低点。",
      sourceText: "",
    }),
  });
  const cardId = made.card.id;
  check("卡片已创建", made.card.level === "new", made.card);

  console.log("2) 真实模型出题");
  const quiz = await call("/cards/quiz", {
    method: "POST",
    body: JSON.stringify({ id: cardId }),
  });
  check("模型返回了题目", typeof quiz.question === "string" && quiz.question.length >= 6, quiz);
  console.log("    题目：" + quiz.question);

  console.log("3) 真实模型判分（故意答得含糊）");
  const graded = await call("/cards/grade", {
    method: "POST",
    body: JSON.stringify({
      id: cardId,
      question: quiz.question,
      answer: "因为边际成本穿过平均成本的最低点，这是数学上的必然。",
    }),
  });
  check("拿到 0-3 分", Number.isInteger(graded.score) && graded.score >= 0 && graded.score <= 3, graded);
  check("给出错因或建议", Boolean((graded.feedback.reason || "").trim() || (graded.feedback.advice || "").trim()), graded.feedback);
  check("掌握度已更新", graded.card.lastReviewedAt && graded.card.box >= 0, graded.card);
  console.log("    分数：" + graded.score + " · " + (graded.feedback.verdict || ""));
  console.log("    错因：" + (graded.feedback.reason || ""));

  console.log("4) 列表与统计可见");
  const list = await call("/cards?courseId=" + encodeURIComponent(courseId));
  check("列表包含这张卡", list.cards.some((card) => card.id === cardId), list.summary);
} catch (error) {
  failures += 1;
  console.log("  ✗ 流程中断：" + error.message, error.code || "");
} finally {
  if (courseId) {
    try {
      await call("/courses?id=" + encodeURIComponent(courseId), { method: "DELETE" });
      console.log("5) 已删除临时课程与卡片");
    } catch (error) {
      console.log("  ! 清理失败，请手动删除课程 " + NAME + "：" + error.message);
      failures += 1;
    }
  }
}

console.log(failures === 0 ? "\n真实环境验证通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
