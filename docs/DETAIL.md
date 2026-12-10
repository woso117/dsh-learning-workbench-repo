# 学习工作台

在 Harness 左侧栏打开「学习工作台」，即可在同一个页面里完成：按课程管理资料、阅读教材、选中文字向 AI 助教提问。

## 当前能力

- **课程管理**：新建、切换、删除课程；每门课程拥有独立的资料与对话。
- **多格式资料**：上传 PDF / DOCX / PPTX / TXT / Markdown（上传时校验文件类型与 80 MB 上限）。
- **统一解析**：非 PDF 资料通过 [MarkItDown](https://github.com/microsoft/markitdown) 自动转换成 Markdown 保存；PPTX 会保留「幻灯片 N」标题，便于引用。
- **阅读**：PDF 保持原始版式，支持翻页、页码跳转、缩放与适合宽度；DOCX / PPTX / TXT / MD 使用 Markdown 阅读视图。
- **AI 助教**：基于当前页 / 当前选中的文字与本课程资料回答，流式输出；要求标注文件名与页码（幻灯片），并区分「资料明确记载 / 专业补充 / 基于资料的推断」。
- **持久化**：课程、资料、阅读进度、对话记录都保存在本机；重新打开会回到上次位置。

## 使用方式

1. 打开「学习工作台」，点击课程栏的 **+** 新建课程。
2. 点击资料栏的上传按钮，选择文件。非 PDF 会在上传时自动转成 Markdown。
3. 在中间阅读，选中文字后出现「解释 / 总结 / 举例 / 提问」，或直接在右侧输入问题。
4. 对话会保存在当前资料下；切换资料会切换到对应对话。

## 环境依赖（仅非 PDF 需要）

PDF 阅读与 AI 对话只需要 Harness 本身；DOCX / PPTX / TXT / MD 的转换需要 Python 与 MarkItDown：

```powershell
python -m pip install "markitdown[pdf,docx,pptx]"
```

插件会依次尝试：环境变量 `DSH_LW_PYTHON` 指定的 Python、Harness 自带的运行时 Python（`~/.dsh/dsh-runtimes/.../python.exe`）、`python` / `py`。转换失败时上传会直接报错并提示安装命令。

## 分享给朋友

1. 把整个 `learning-workbench-plugin` 目录打包（可排除 `node_modules`、`src`、`scripts/smoke-*.mjs` 等开发文件，但必须保留 `index.js`、`client.js`、`assets/`、`scripts/markitdown_cli.py`、`locale/`、`docs/`、`icon.svg`、`cordis.patch.yml`、`package.json`）。
2. 朋友在 Harness 的 **Plugins** 页面选择 **Add plugin** → 本地目录，选中解压后的插件目录（含 `package.json` 的那一层）。
3. 安装后刷新页面，左侧栏会出现「学习工作台」。
4. 如果朋友也要传 DOCX/PPTX，先安装 Python 依赖（见上一节）；只读 PDF 不需要。

## 数据位置

本机配置目录下的 `learning-workbench/`：

- `state.json`：课程、资料元数据、对话、阅读进度
- `docs/<id>.<ext>`：上传的原始文件
- `texts/<id>.json`：PDF 提取的页面文本
- `markdowns/<id>.md`：MarkItDown 转换的 Markdown

删除插件不会自动清理这些文件。

## 当前限制

- 已经有高亮、下划线、页内批注、便利贴、AI 回答存笔记与章节笔记汇总；测试与学习诊断还没做。
- 检索是关键词检索（非向量检索）。
- 扫描版 PDF 没有文字层，无法建立文本索引，AI 会明确说明资料不足。
- MarkItDown 只保留内容，不保留 PPT/Word 的原始排版；需要原版式时请用 PDF。
- PDF 渲染失败时，阅读区提供「打开原始 PDF」兜底。
