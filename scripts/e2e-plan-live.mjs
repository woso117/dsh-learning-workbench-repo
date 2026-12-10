/**
 * 真实环境验证「学习计划」：建临时课程 → 上传一份资料建立页数 → 让真实模型生成阶段 →
 * 检查阶段/今日任务 → 删除临时课程。会消耗少量模型调用。
 *
 * 用法：node scripts/e2e-plan-live.mjs [baseUrl]
 */
const BASE = (process.argv[2] || "http://127.0.0.1:32083") + "/learning-workbench";
const NAME = "__plan_e2e_" + Date.now().toString(36) + "__";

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
    const error = new Error((data && data.error && data.error.message) || "HTTP " + response.status);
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
    console.log("  ✗", label, detail === undefined ? "" : "→ " + JSON.stringify(detail).slice(0, 500));
  }
}

try {
  console.log("0) 插件在线");
  const health = await call("/health");
  check("health 正常", health.ok === true, health);

  console.log("1) 建临时课程并上传资料");
  const course = await call("/courses", {
    method: "POST",
    body: JSON.stringify({ name: NAME }),
  });
  courseId = course.course.id;
  const upload = await fetch(BASE + "/documents?courseId=" + encodeURIComponent(courseId), {
    method: "POST",
    headers: { "content-type": "text/markdown", "x-file-name": encodeURIComponent("测试讲义.md") },
    body: Buffer.from("# 第一章\n\n需求定律：价格上升，需求量减少。\n", "utf8"),
  });
  check("资料上传", upload.status === 201, upload.status);

  console.log("2) 让真实模型生成学习计划");
  const examDate = new Date(Date.now() + 18 * 86400000).toISOString().slice(0, 10);
  const generated = await call("/plan/generate", {
    method: "POST",
    body: JSON.stringify({
      courseId,
      examDate,
      dailyMinutes: 60,
      level: "teach",
      status: "seen",
      concern: "概念多、容易混，想能讲给别人听",
    }),
  });
  const plan = generated.plan;
  check("返回了计划", Boolean(plan), generated);
  check("至少 2 个阶段", Array.isArray(plan.stages) && plan.stages.length >= 2, plan.stages);
  check("每个阶段有标题和做法", plan.stages.every((stage) => stage.title && stage.principle), plan.stages);
  check("阶段数不超过 5", plan.stages.length <= 5, plan.stages.length);
  check("有总览", Boolean(String(plan.note || "").trim()), plan.note);
  check("记录了剩余天数", Number.isFinite(generated.daysLeft) && generated.daysLeft >= 16, generated.daysLeft);
  console.log("    总览：" + plan.note);
  for (const [index, stage] of plan.stages.entries()) {
    console.log(`    ${index + 1}. ${stage.title} — ${stage.principle}`);
  }

  console.log("3) 读回与改计划");
  const read = await call("/plan?courseId=" + encodeURIComponent(courseId));
  check("读回计划一致", read.plan && read.plan.stages.length === plan.stages.length, read.plan && read.plan.stages.length);
  const updated = await call("/plan", {
    method: "PUT",
    body: JSON.stringify({ courseId, examDate, dailyMinutes: 30, level: "concept", status: "forgetful", concern: "" }),
  });
  check("改计划保留阶段", updated.plan.stages.length === plan.stages.length && updated.plan.dailyMinutes === 30, updated.plan);
} catch (error) {
  failures += 1;
  console.log("  ✗ 流程中断：" + error.message, error.code || "");
} finally {
  if (courseId) {
    try {
      await call("/courses?id=" + encodeURIComponent(courseId), { method: "DELETE" });
      console.log("4) 已删除临时课程与计划");
    } catch (error) {
      failures += 1;
      console.log("  ! 清理失败，请手动删除课程 " + NAME + "：" + error.message);
    }
  }
}

console.log(failures === 0 ? "\n真实环境计划验证通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
