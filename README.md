# SeedreamKit

Seedream 图像生成插件，**纯 Node.js 实现**（v5.0 起已移除全部 Python 代码）。提供两大能力：

1. **生成服务器**（`node-server/`）—— MCP 工具：文生图、图生图、多图融合、组图生成、图层拆分、图片浏览、模型能力查询、对话内嵌配置面板。
2. **位图工作台**（`thread-app/`）—— Qoder `thread` 类型 MCP App：Konva.js 画布，组图多标签浏览、多 PNG 分层叠加、图层管理、选区工具、页面内对话框。

## 会话删除、剪切蒙版与 SVG 填色

- 在「会话项目」中点击「删除」，核对目录后选择「永久删除」。这会删除 `~/.mskit/seedream/<sessionHash>/` 下的所有内容，无法撤销。独立项目文件夹与共享项目库不受影响。继续在同一会话生成图片时，服务可能重新创建目录。
- 在图层管理底部选「剪切蒙版」，当前层只在下方基底层有像素的地方显示。可连续剪切多层，隐藏基底会同时隐藏剪切内容。再次点击可释放，支持撤销和重做。
- 在 SVG 层按 K，点击矩形、椭圆或多边形即可用前景色替换填充。已选中图形时优先填该对象。未选中时点击空白处会在底部添加铺满图层的可编辑矩形。

## 橡皮擦（5.10.9）

按 `E` 或点击画笔下方的橡皮擦，拖动擦除笔迹。按 `[` 和 `]` 调整大小，按 `B` 切回画笔。位图选区有效时，擦除只影响选区内的像素。

- **仅擦笔迹**会恢复本版本记录的位图底图，保留后续绘制的文字和图形。旧版已合入位图的内容、导出后重新导入的平面图像没有笔迹记录。
- **擦至透明**可直接擦掉位图像素，包括底图。重新进入橡皮擦时默认回到仅擦笔迹。
- SVG 图层只擦除工作台中的画笔路径，文字和几何图形保持可编辑。用 `Ctrl / ⌘ + S` 保存擦除结果。

## 选区、打组与混合模式（5.10.8）

- 按 `A` 在位图图层拖出像素选区，按 `B` 在选区内绘画。按 `Esc` 或 `Ctrl / ⌘ + D` 取消选择后可继续在整层绘画。
- 在 SVG 图层用 `A` 点选、框选或按住 Shift 多选。矩形、多边形和手绘选区也会选择相交的 SVG 元素。黄色高亮只显示在工作台。
- 同一 SVG 图层多选后按 `Ctrl / ⌘ + G` 打组，拖动组内元素移动整组，拖动四角等比缩放，拖顶部手柄旋转。按 `Ctrl / ⌘ + Shift + G` 取消编组。保存 SVG 时保留分组。
- 在图层面板的“混合模式”选择叠加方式。内容图层先应用自身的调色参数，再按所选模式与下方图层合成。底部工具栏可创建或释放剪切蒙版，也可新建、复制和删除图层。

## 调色和选择（5.10.7）

- **调整图层**插入所选层上方，对下方可见内容的合成结果调色。左侧编辑蒙版，右侧编辑参数。每层使用一种调整，多种调整按堆叠顺序生效。
- **图层调整**附属于指定内容层，跟随该层移动，仅改变这一层。
- **图层选择器 V** 移动、旋转或缩放内容层。**对象选择器 A** 变换 SVG 内的选中元素。两者都保持画布尺寸和原点不变。

## 本地项目（5.9.0）

启动时自动恢复当前会话绑定的项目，未绑定则检查会话目录中已有的 seedream.project.json。没有可用项目时直接进入空面板，按需点击顶部“打开文件夹”选择目录或输入绝对路径。Windows 和 macOS 可点击“浏览”选择目录。新建时会忽略 Finder 的 .DS_Store 文件。根目录的 seedream.project.json 保存标签页清单、图层布局与视图，.seedream 子目录保存素材、草稿和版本。新项目默认创建 1920 × 1080 的透明 SVG 画布。迁移、备份时请复制整个文件夹，包括隐藏目录。旧版会话仍可从“打开文件夹 → 旧会话”访问。旧项目可通过工作台的项目 JSON 导出和导入迁移。

Agent 调用 bitmap_workspace，传 {"action":"current"} 获取 workingDirectory 和 projectFile。用户明确指定文件夹后传 {"action":"open","directory":"D:/Design/Banner"}。在目录改变后重新读取 get_bitmap_state。按 QODER_SESSION_ID 记住选择，缺省时共用本机默认绑定。此设置提供 MCP 的文件基准路径，不改变 Qoder 终端的进程目录。不要在多个窗口同时写入同一项目。

## 原始图和图层导入（5.9.1）

工作台和独立生图服务都在项目文件夹内的“原始图”保存每次生成结果。旧会话模式保存在相应会话的“原始图”中。关闭 auto_save 只关闭工作副本，原件仍保留。导入外部图片不移动源文件。保留原件会占用额外空间，备份时复制整个项目目录。

在图层面板选中 SVG，点“栅格化 SVG”，同名的 PNG 和 SVG 会写入“原始图”。点“导入为图层”选择 PNG、JPEG 或 WebP，可多选，大图自动等比缩小显示。Agent 可调用 rasterize_layer 或使用 add_layer 的 source=image，配合 sourcePath 或 dataUrl。已有本地原图时优先从文件导入，避免重复请求模型。

## 目录结构

```
.
├── .mcp.json                    # 注册两个 Node MCP server
├── .claude-plugin/plugin.json   # 插件清单
├── node-server/                 # ① 生成服务器（TypeScript）
│   ├── src/                     # 源码：config / client / tools / utils / app
│   ├── scripts/                 # 冒烟测试 / 集成测试
│   └── README.md                # 生成服务器详细文档
├── thread-app/                  # ② 位图工作台（ESM + Konva）
│   ├── server.mjs               # 开发入口
│   ├── store.mjs                # 读 images.json，构造标签页分组
│   ├── app.html / app.js        # 工作台界面 + 交互
│   ├── preview.html             # 独立演示页（双击可看）
│   └── README.md                # 位图工作台详细文档
├── scripts/                     # 两个 Vite 单文件产物（MCP 启动入口）
│   ├── mskit-mcp-seedream.js     # 生成服务器
│   └── mskit-seedream-bitmap.js  # 位图工作台
├── hooks/                       # SessionStart 配置检查钩子（Node.js）
├── skills/                      # 两个技能：image-generation（生成服务器）/ bitmap-workbench（工作台）
└── assets/                      # 图标
```

两个 server 各自独立、职责不同，都在根 `.mcp.json` 里注册：

| server 名 | 职责 | 入口 |
|---|---|---|
| `mskit-mcp-seedream` | 生成图片 / 配置 / 浏览 / 会话目录 | `scripts/mskit-mcp-seedream.js` |
| `mskit-seedream-bitmap` | 位图浏览工作台（Qoder thread 侧栏） | `scripts/mskit-seedream-bitmap.js` |

## 安装与启动

从 Qoder 市场安装 SeedreamKit，或在本地导入 `mskit-seedream-<版本>-qoder-market.zip`。重新加载插件后输入「打开 SeedreamKit 工作台」。本地编辑无需 API Key。使用火山方舟生图前，请先在配置面板填写自己的 API Key、请求地址与模型 ID。

市场包在 ZIP 顶层提供 `.qoder-plugin/plugin.json` 和 `.mcp.json`。两个服务通过 Qoder 内置 Node.js 启动。会话启动提示钩子使用系统路径中的 `node`。包内自带 Sharp 和 libvips，覆盖 Windows、macOS 和 Linux（glibc / musl）各自的 x64 与 ARM64。无需执行 npm 安装或首次联网下载运行库。请保留隐藏文件和 `node-server/node_modules`。

## 从源码构建

以下命令仅用于开发副本。两个项目分别使用 Vite 构建。

```bash
cd node-server
npm install
npm run build        # Vite → ../scripts/mskit-mcp-seedream.js
npm test             # 可选：冒烟 + 集成测试

cd ../thread-app
npm install
npm run build        # Vite → ../scripts/mskit-seedream-bitmap.js
npm test             # 可选：483 项断言
```

产物不依赖源码目录：

- `scripts/mskit-mcp-seedream.js`：MCP SDK、zod、配置面板 HTML、技能 Markdown 全部内联。
- `scripts/mskit-seedream-bitmap.js`：服务端代码、`node-server` 的配置/HTTP 模块、`app.html`、`app.js`、Konva 全部内联。
- 除 `sharp` 的原生二进制外，两个 bundle 只外置 Node 内建模块；`sharp` 无法打进单个 JS，继续作为图片处理运行期依赖使用。

构建完成后，宿主按 `.mcp.json` 自动启动两个 server（stdio）。

在仓库根目录执行 `node scripts/package.mjs --market` 生成 `release/mskit-seedream-<version>-qoder-market.zip`。打包脚本按锁文件下载并校验八种平台的原生依赖。开发归档用 `node scripts/package.mjs` 生成，额外包含源码、测试和独立预览页，带外层目录，仅用于本地解压。

## 配置

配置统一存放在用户主目录 `~/.mskit/.env`，三个键：`ARK_API_KEY`、`ARK_BASE_URL`、`SEEDREAM_MODEL_ID`。可用对话内的 `open_config_panel` / `configure` 等工具写入，无需手动编辑文件。会话开始时显示插件版本、功能简介和「打开 SeedreamKit 工作台」口令。启动钩子只向助手提供缺失项名称，不传入配置值。仅在用户明确要求配置时打开面板。生图时 `get_generation_status` 静默检查本地配置，不发起付费请求。火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。工作台可通过 `register_generated_images` 接收其他工具生成的本地图片并保存原始图。本地编辑无需 API Key。

## 图片与会话目录

每创建一个新的生成会话，建立独立目录：

```
~/.mskit/seedream/
├── current-session.json          # {"sessionHash": "<64位 hex>"}
├── <sessionHash>/                # sha256(sessionId)
│   ├── images.json               # 该会话全部图片的注册信息
│   └── <生成的图片>
└── <另一个 sessionHash>/ ...
```

`images.json` 每条记录含文件名、路径、大小、MIME、工具、prompt、时间，以及分组元数据 `group_id` / `group_kind`（`single` / `sequence` / `layer-stack`）/ `group_index`——位图工作台据此决定"组图→多标签页"还是"分层图→单标签叠加"。

## 位图工作台行为

- **组图 / 单图**：每张图一个标签页，单选浏览。
- **每页独立画布**：每个标签页保存自己的宽高，不是全局统一尺寸；导入图片按图片自身像素建立画布，切换标签页时画布和信息卡同步改变。
- **分层图**（layer-stack）：一个标签页内多 PNG 按 `group_index` 顺序像素级叠加。
- **图层 = 一个文件**：位图 `.png` 或矢量 `.svg`；可新建 / 复制 / 删除（删除只归档，不重排 index）。
- **新建图层是矢量（SVG）**：几何存成元素、只活在内存里，标签页显示 `*`，`Ctrl+S`（`save_bitmap_documents`）才落成 `.svg`；模型生成 / 导入 / 替换回来的都是位图 PNG。
- 落笔工具：画笔 B / 图形 U / 填充 K / 渐变 G / 文字 T。位图层写像素（`write_layer_pixels`），矢量层写 SVG 元素（`write_layer_svg`）；同图层内支持布尔运算（矢量层只支持合并），容差填充 / 裁剪这类像素操作先 `rasterize_layer` 转位图。
- **矢量层当参考图时自动栅格化**：`get_bitmap_image` 先把 `.svg` 转成 PNG 再交给模型。
- **矢量元素级编辑**：矢量层里每个图形有稳定 `elementId`（`e0`/`e1`…）。Agent 用 `list_vector_elements` 看元素、再用 `update_vector_element` / `move_vector_element` / `add_vector_element` / `delete_vector_element` **只改那一个图形**，不必整层重写；界面上按 `A` 切到对象选择箭头，点哪个图形就选中哪个，拖动移动、方向键微移、`Del` 删除，选中后提要求会带 `elementId` 进提示词。
- **文字工具 + 字体库**：字号 / 字重 / 斜体 / 下划线 / 删除线 / 对齐 / 字距 / 行高 / 描边 / 阴影 / 不透明度 / 旋转；字体含 5 个跨平台系统字体与 9 个 SIL OFL 开源字体（思源黑体、思源宋体、霞鹜文楷、站酷快乐体、站酷小薇、马善政毛笔楷书、Inter、JetBrains Mono、Bebas Neue）。
- 选区工具（矩形 M / 多边形 L / 手绘 Q）与当前文档上下文随对话框提示词一起发到 Qoder 会话。

详细见 [`thread-app/README.md`](thread-app/README.md) 与 [`node-server/README.md`](node-server/README.md)。

## 技能

| 技能 | 覆盖 | 何时触发 |
|---|---|---|
| `mskit-seedream-image-generation` | 生成服务器：配置与密钥、文生图 / 图生图 / 多图融合 / 组图 / 图层拆分、模型能力、保存与复用、错误码 | 用户要「画 / 改 / 换风格 / 做连环画」，或要配置 API Key |
| `mskit-seedream-bitmap-workbench` | 位图工作台：标签页与图层增删、按粒度取图、局部重绘、替换单层、非破坏调整（变换/混合/影调）、落笔与文字/字体库、矢量 SVG 图层与 Ctrl+S 保存、矢量元素级编辑与对象选择箭头（A）、裁剪与合并、写盘边界 | 用户对着侧栏工作台说「只改这一层 / B 图 / 把分层图合成一张 / 裁一圈 / 调亮这层」 |

两个技能互相路由：涉及工作台图层级操作时，生成技能会在描述里直接让位给工作台技能；工作台技能则说明「工作台里的生成走 `generate_bitmap`，产物进会话目录；纯生成走 `text_to_image`，产物进图片目录」，避免把图生成到工作台外面去。

工作台技能带两份按需加载的参考：

- `references/workflows.md` — 7 条端到端流程（局部重绘、整体重画、拆层合并、跨标签页取参考、裁切尺寸、外部素材换层、批量调色），可直接照抄调用序列。
- `references/troubleshooting.md` — 症状表、写盘后的恢复路径、渲染与合成不一致的排查、图层索引语义。

工具目录本身不写进技能：Agent 应先调 `describe_bitmap_tools` 拿实时场景索引，避免技能里的清单和代码漂移。

## 单独预览

不安装 Qoder 也能查看位图工作台界面：双击 `thread-app/preview.html`，内含演示数据（1 个分层文档 + 3 个组图文档），可实测标签切换、图层控制、选区与对话框。重建命令：`node thread-app/build-preview.mjs`（需 node-server 已 `npm install` 以使用其 sharp）。

## 运行要求

- Node.js >= 20
- 网络可访问火山方舟 `images/generations` 端点（生成图片时）

## 许可证

MIT

## 项目 JSON 备份与恢复

在工作台「标签页管理」选择「导出当前项目」。每个 .seedream.json 只保存当前标签页，包含位图、SVG（包括当前草稿）、画布尺寸、图层名称、叠放顺序、可见性、锁定、透明度、偏移、变换、混合模式和影调。文件内含原始素材，分享前请确认内容。导出后应检查文件已经保存到会话目录以外。后续修改请重新导出，撤销记录不随项目迁移。

新会话中打开 SeedreamKit 工作台，点「标签页管理 → 导入项目 JSON」。项目作为独立新标签页恢复，不覆盖同名标签页。支持版本 1，最多 128 MB、256 层，单层和画布边长最多 16384 像素，面积最多 6400 万像素，图层总计最多 2.56 亿像素。引用外部资源的 SVG 请先转成位图。

旧 images.json 是会话索引。选择该文件会按 sessionHash 切回本机原会话，要求原目录、索引及图片仍存在。选择原标签页后即可导出独立备份。

## 5.8 项目库和版本

打开位图工作台后，本机项目库自动接管当前会话中的标签页。旧项目需先在新版工作台中打开一次。项目库位于用户数据根目录下的 .mskit/seedream-projects，与 .mskit/seedream 下的会话分开。切换会话后点击「项目库 → 打开」继续编辑。同一项目请在一个会话中编辑，发现版本冲突时从项目库重开。项目库保留实际素材，删除聊天或关闭标签页不会清除这些文件。未使用的素材不会自动回收，需预留磁盘空间。

「历史版本」保留最近 100 个编辑版本、最近 20 个分支末端和单独的命名快照。Ctrl+Z 撤销，Ctrl+Shift+Z 重做。新建项目、关闭标签页、平移缩放不进入内容历史。Ctrl+S 写出当前标签页 SVG。未提交的输入框文字和未完成笔触不属于已提交版本。

选中图层后，可以用选区创建蒙版、反相、暂停或移除；可叠加单层亮度、对比度、饱和度调整并独立编辑或开关。智能对象保留转换时的素材，支持替换和恢复原件，解除保护后才能直接落笔。完整项目 JSON 包含效果与智能对象原件，不含历史。项目库只在本机，换设备请导出 JSON。
