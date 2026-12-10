# 学习工作台 · Learning Workbench

一个 DeepSeek Harness（DSH）插件：在左侧栏增加「学习工作台」，按课程管理 PDF / DOCX / PPTX / TXT / Markdown 资料，阅读时选中文字直接向 AI 助教提问。

A DSH plugin that adds a study workbench page: manage course materials, read PDFs in place, convert DOCX/PPTX/TXT/Markdown to Markdown, and ask the AI tutor about selected text.

## 功能 / Features

- 课程管理：新建、切换、删除课程
- 多格式上传：PDF / DOCX / PPTX / TXT / Markdown（80 MB 上限）
- PDF 原样阅读：翻页、页码跳转、缩放、适合宽度
- 其他格式通过 [MarkItDown](https://github.com/microsoft/markitdown) 转成 Markdown 阅读（PPTX 保留「幻灯片 N」）
- Markdown 资料可直接在页面内编辑、文末追加并保存（不改动上传的原文件）
- 选中文字快捷操作：解释 / 总结 / 高亮 / 下划线 / 记笔记 / 提问
- 高亮、下划线与批注按页保存，右侧「笔记」可一键定位回原文
- 便利贴：点工具栏「便签」后，在页面任意位置点一下即可贴一张便签，点便签图标可再查看和修改
- AI 回答一键「存为笔记」，可与批注一起「汇总成章节笔记」
- 三种回答模式：只用资料 / 资料+补充（默认）/ 自由讲解；没有资料也能直接问
- 「整本资料」开关：长文档按页均匀抽样进上下文，适合串联全书知识点
- 流式 AI 回答，优先引用课程资料并标注文件名与页码（幻灯片）
- 阅读进度、课程、资料、对话、笔记持久化在本机
- 底部状态与错误提示；PDF 渲染失败可打开原始文件

## 安装 / Install

### 从本地目录安装

1. 下载或 clone 本仓库。
2. 打开 DSH → 左侧栏 **Plugins** → **Add plugin** → 本地目录，选择包含 `package.json` 的仓库根目录。
3. 安装后刷新页面（Ctrl+R / Cmd+R），左侧栏出现「学习工作台」。

### 依赖

- DSH（Web / Desktop，插件使用 `main` 与 `sidebar.panellist` 插槽）
- 仅非 PDF 转换需要 Python 3.10+ 与 MarkItDown：

```bash
python -m pip install "markitdown[pdf,docx,pptx]"
```

插件会依次寻找：环境变量 `DSH_LW_PYTHON`、DSH 自带运行时 Python、`python` / `py`。

## 使用 / Usage

1. 打开「学习工作台」，新建课程。
2. 上传资料：PDF 保持原版式；DOCX / PPTX / TXT / MD 自动转 Markdown。
3. 阅读时选中文字，使用「解释 / 总结 / 高亮 / 下划线 / 笔记 / 提问」；也可在右侧直接提问。
4. 想贴便签：点工具栏「便签」，再点页面任意位置，写下内容即可；点页面上的便签图标可再看或改。
5. AI 回答下方有「＋ 存为笔记」；打开「笔记」面板可「汇总成章节笔记」（AI 把该资料的批注和笔记整理成一份结构化笔记）。
6. 输入框上方选择回答模式：**只用资料** 只在资料里找依据；**资料+补充** 优先引用资料并用专业知识补充；**自由讲解** 不依赖资料。旁边的 **整本资料** 开关会让 AI 读整份文档，适合串联章节。
7. Markdown 资料可点工具栏「编辑」直接修改或用「追加」在文末补内容，保存后 AI 读到的是最新内容。
8. 对话、批注、笔记与进度会自动保存。

## 数据位置 / Data

- Windows：`%USERPROFILE%\.dsh\learning-workbench\`
- macOS / Linux：`~/.dsh/learning-workbench/`

包含 `state.json`、原始文件、PDF 页面文本与 Markdown 解析结果。卸载插件不会删除这些数据。

## 开发 / Development

```bash
pnpm install
node build.mjs     # 生成 client.js 并复制 PDF worker
```

源码在 `src/client-app.jsx`，Host 半在 `index.js`。`client.js` 是构建产物，安装时不会执行构建，所以修改源码后需要重新运行 `node build.mjs` 并提交 `client.js`。

## 当前限制 / Limitations

- 还没有测试与诊断、学习计划；对话记录暂未做会话分类与全文检索
- 批注是页内高亮 / 下划线 / 便签，暂不支持自由画笔与多色标记
- 检索为关键词检索，不是向量检索
- 扫描版 PDF 没有文字层，无法建立文本索引
- MarkItDown 只保留内容，不保留 Office 原排版
- AI 回答使用 DSH 当前默认模型

## License

MIT
