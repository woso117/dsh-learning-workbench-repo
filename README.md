# 学习工作台 · AI 伴读 / Learning Workbench

一个 DeepSeek Harness（DSH）插件：在左侧栏增加「学习工作台」。它不只是「带资料的问答」——你的高亮、笔记、知识卡和答题记录才是主数据，AI 围绕它们讲解、出题、判分，并记录你哪里没掌握。

A DSH plugin that turns the sidebar into an AI study companion: your highlights, notes, knowledge cards and quiz history are the primary data; the AI explains around them, quizzes you, grades your answers, and tracks what you have not mastered.

## 功能 / Features

- 课程管理：新建、切换、删除课程
- 多格式上传：PDF / DOCX / PPTX / TXT / Markdown（80 MB 上限）
- PDF 原样阅读：翻页、页码跳转、缩放、适合宽度
- 其他格式（DOCX / PPTX / TXT / Markdown）由插件在本机直接抽取为纯文本阅读（PPTX 保留「幻灯片 N」），不需要 Python / MarkItDown
- Markdown 资料可直接在页面内编辑、文末追加并保存（不改动上传的原文件）
- 选中文字快捷操作：解释 / 总结 / 高亮 / 下划线 / 记笔记 / 存卡 / 提问
- 高亮、下划线与批注按页保存，右侧「笔记」可一键定位回原文
- 便利贴：点工具栏「便签」后，在页面任意位置点一下即可贴一张便签
- AI 回答一键「存为知识卡」或「存为笔记」，可与批注一起「汇总成章节笔记」
- **知识卡与掌握度**：一张卡 = 一个要掌握的概念；状态分 未学 / 在学 / 熟悉 / 掌握 / 薄弱，记录错误次数
- **AI 出题判分**：卡片「测一测」→ AI 针对这张卡出考理解的题 → 你用自己的话回答 → AI 判 0–3 分并给出错因和下一步建议，自动更新掌握度；也可直接自评
- **间隔复习**：完全不会立刻回到待复习，有印象明天再见，基本会/很熟按间隔递增（简化 SM-2）；「开始复习」从待复习与薄弱里依次抽卡
- **学习计划**：进入课程时填考试日期、每天可投入时间、目标程度与顾虑，AI 生成 2–5 个递进阶段（框架 → 精读成讲稿 → 补易混 → 闭卷自测）；右栏常驻「今日：读 N 页 / 新卡 N 张 / 复习 N 张」，阶段策略由 AI 给、任务量按真实进度算
- 三种回答模式：只用资料 / 资料+补充（默认）/ 自由讲解；没有资料也能直接问
- 「整本资料」开关：长文档按页均匀抽样进上下文，适合串联全书知识点
- 流式 AI 回答，优先引用课程资料并标注文件名与页码（幻灯片）
- 阅读进度、课程、资料、对话、笔记、知识卡与答题记录持久化在本机
- 底部状态与错误提示；PDF 渲染失败可打开原始文件

## 安装 / Install

### 从本地目录安装

1. 下载或 clone 本仓库。
2. 打开 DSH → 左侧栏 **Plugins** → **Add plugin** → 本地目录，选择包含 `package.json` 的仓库根目录。
3. 安装后刷新页面（Ctrl+R / Cmd+R），左侧栏出现「学习工作台」。

### 依赖

- DSH（Web / Desktop，插件使用 `main` 与 `sidebar.panellist` 插槽）
- 无需额外安装 Python；DOCX / PPTX / TXT / Markdown 的文本抽取全部在插件内完成。

## 使用 / Usage

1. 打开「学习工作台」，新建课程。
2. 上传资料：PDF 保持原版式；DOCX / PPTX / TXT / MD 自动抽取纯文本（不再经过 MarkItDown）。
3. 进入课程后，右栏顶部会提示「还没有学习计划」：点一下填目标与节奏，AI 给出阶段安排与今日任务；之后随时点这条可以重设。
4. 阅读时选中文字，使用「解释 / 总结 / 高亮 / 下划线 / 笔记 / 存卡 / 提问」；也可在右侧直接提问。
5. 右栏「讲解」里提问；右上角带数字的图标切到「掌握」。
6. 在「掌握」里点「测一测」：AI 出题，你回答，它判分并告诉你错在哪；也可以直接自评。
7. 点「开始复习」依次复习待复习与薄弱的卡片；卡片状态会随答题自动变化。
8. 输入框上方选择回答模式：**只用资料** 只在资料里找依据；**资料+补充** 优先引用资料并用专业知识补充；**自由讲解** 不依赖资料。旁边的 **整本资料** 开关会让 AI 读整份文档，适合串联章节。
9. Markdown 资料可点工具栏「编辑」直接修改或用「追加」在文末补内容，保存后 AI 读到的是最新内容。
10. 对话、批注、笔记、知识卡、学习计划与进度会自动保存。

## 数据位置 / Data

- Windows：`%USERPROFILE%\.dsh\learning-workbench\`
- macOS / Linux：`~/.dsh/learning-workbench/`

包含 `state.json`（课程、对话、笔记、知识卡、答题记录与学习计划）、原始文件、PDF 页面文本与 Markdown 解析结果。卸载插件不会删除这些数据。

## 开发 / Development

```bash
pnpm install
node build.mjs     # 生成 client.js 并复制 PDF worker
```

源码在 `src/client-app.jsx`，Host 半在 `index.js`。`client.js` 是构建产物，安装时不会执行构建，所以修改源码后需要重新运行 `node build.mjs` 并提交 `client.js`。

冒烟测试（不碰真实数据）：

```bash
node scripts/smoke-modes.mjs       # 后端接口：模式、整本上下文、知识卡、判分、调度、学习计划
node scripts/smoke-client-dom.mjs  # 前端渲染：讲解面板 + 掌握面板 + 计划问卷
node scripts/e2e-cards-live.mjs    # 真实环境：知识卡出题判分（会调用模型，用完自动清理）
node scripts/e2e-plan-live.mjs     # 真实环境：学习计划生成（会调用模型，用完自动清理）
```

## 当前限制 / Limitations

- 复习调度是简化的 SM-2（不是完整 FSRS）
- 检索为关键词检索，不是向量检索；跨章节目前靠「整本资料」
- 对话记录暂未做会话分类与全文检索
- 批注是页内高亮 / 下划线 / 便签，暂不支持自由画笔与多色标记
- 扫描版 PDF 没有文字层，无法建立文本索引
- 所有数据在单个 `state.json`，资料与知识卡非常多时会变慢
- 非 PDF 资料只抽取文字内容，不保留 Office 原排版；需要原版式时请用 PDF
- AI 回答使用 DSH 当前默认模型

## License

MIT
