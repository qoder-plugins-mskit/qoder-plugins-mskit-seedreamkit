# SeedreamKit 位图工作台（Qoder thread 类型 MCP App）

仿 mskit-creativity 的 thread 应用形态做的**位图**版本，用 Konva.js 渲染。挂到 Qoder 会话右侧栏，用于生成图片的浏览、分图叠加查看，以及直接在页面内与 Qoder 会话对话继续生成/修改。

## 能力

### 标签页：切换与关闭
每个标签页右侧带一个 **×** 关闭按钮（`close_bitmap_document`）：关闭只是把该页的图片条目**归档**，标签页从视图消失，**PNG 文件仍留在会话目录**，需要时可 `{ documentId, restore: true }` 恢复；`deleteFiles: true` 才会真删（不可恢复）。归档不改变图层 `index`，所以其他标签页的偏移/变换/混合/影调都不会错位。

### 标签页分组（组图 vs 分层图）
- **分层图**（`group_kind = layer-stack`）：一个图拆成多张 PNG → **一个标签页**，多图层按顺序像素级叠加（左上角对齐、统一尺寸）。
- **组图 / 单图**（`sequence` / `single`）：每张图**各占一个标签页**，单选浏览。
- 标签按 **A、B、C…Z** 编号，最多 26 个；超过 26 个时用数字兜底并给出提示。
- 顶部标签条显示字母编号、图片数与类型，可切换；无分组元数据时按 tool/prompt/尺寸启发式回退。
- 切换标签只改当前文档，图层面板随文档变化。
- 单次点击立即请求目标页，连续快速点击会合并请求，以最后一次点击为准。工作台最多缓存 32 MiB 的 Base64 图片数据，优先保留最近访问的图层。切回时按会话、图层编号、文件名和版本校验，图片有变化就重新读取。离开标签页时释放解码图和离屏画布。

### 画布与图层
- **每页独立画布**：每个标签页保存自己的画布尺寸，不是全局统一尺寸。导入 PNG / JPEG / WebP 等图片时按图片真实像素建立画布，并把宽高写进 `images.json`；旧数据缺少宽高时前端会在解码后补算。切换标签页后画布、标尺、信息卡与导出尺寸一起对应该页。原点固定不可移动；图层只能在画布内移动布局，**超出画布的部分裁剪不显示**。透明棋盘只铺在画布内，画布外为深灰背景，边界清晰可辨。
- **箭头工具**：点击画布上的图层即选中（图层面板同步高亮），按住拖动可调整该图层在画布内的位置；锁定图层不可拖动。
- **抓手工具**：按住任意位置（包括图层上）拖动画布视图；另有滚轮缩放、适应窗口、实际大小。
- **标尺**：深色标尺常驻显示（无开关），顶部水平 / 左侧垂直标尺显示画布内部坐标与主/次刻度和蓝色原点标记，随缩放平移实时联动。
- **一个图层 = 一张图**：每个图层对应一个文件（位图 `.png` 或矢量 `.svg`），提供可见性、锁定、透明度、画布内位置、上下重排。
- **图层可以自己加**：新建图层默认是**矢量（SVG）层**、复制保持源层格式，删除是把条目归档、文件保留。三条不变量见下面「图层管理」一节——核心是**只追加不插队**，所以 index 永远稳定，别的图层的编辑状态不会错位。
- 仍然**没有"虚拟图层"**：不存在只活在内存、没有文件对应的图层，所以 Agent 取图 / 合并 / 导出看到的内容与人看到的一致。

### 图层管理：新建 / 复制 / 删除

侧栏图层面板底部三个按钮，对应 `add_layer` / `add_layer{source:"duplicate"}` / `delete_layer`：

- **新建**：加一层透明图层，尺寸跟随画布（`fillColor` 可给底色），叠在最顶层。
- **复制**：复制选中图层的像素（1:1 拷贝文件），同样叠在最顶层。
- **删除**：把该层条目标记为归档，标签页图层数减一。**PNG 不删**，仍然留在会话目录；标签页只剩一层时拒绝，整页移除走 `close_bitmap_document`。

三条不变量（这三条决定了它不会把已有编辑搅乱）：

1. **新条目一律追加到 `images.json` 末尾**。`index` 就是数组下标，插到中间会让其余图层的偏移 / 变换 / 混合 / 影调全部错位。叠加顺序由 `group_index`（以及视图 `order`）表达，不需要动数组。
2. **单图标签页加图层会「升级」成分层图**：旧条目改成 `layer-stack` 并分配 `group_id`，标签页 id 从 `single-N` 变成 `stack-<groupId>`，返回里给出新的 `documentId`，界面自动切过去。
3. **删除只归档、不重排**，所以别的标签页的 index 与视图状态完全不受影响。

### 图层格式：矢量（SVG）与位图

两类图层，落盘各走各的格式：

| | 新建图层（默认） | 模型生成 / 导入 / 替换 |
| --- | --- | --- |
| 格式 | **SVG 矢量** | **PNG 位图** |
| 磁盘文件 | `<name>.svg` | `<name>.png` |
| 内容 | 图形元素（路径 / 矩形 / 椭圆 / 直线 / 渐变 / 文字） | 像素 |
| 可编辑性 | 几何仍在，可继续改 | 只能改像素 |

- **为什么新建走矢量**：加一层画框、加字、画标注这类工作本质是几何，存成 `.svg` 既小又能在 Illustrator / Figma / 浏览器里继续编辑，不会因为反复缩放糊掉。
- **SVG 里内嵌了图形模型**：`<desc id="mskit-vector">` 里放一份 JSON（元素数组），所以工作台重新打开这个 `.svg` 时还能逐元素继续编辑，而不是当成一张图。
- **落笔分支**：矢量层上画笔写成 `<path>`、图形写成 `<rect>/<ellipse>/<line>`、渐变写成 `<linearGradient>/<radialGradient>`、文字写成 `<text>`（保留字体、字号、字重、字距、描边、阴影、旋转）；位图层仍走 `write_layer_pixels` 写像素。
- **SVG 填充**。按 K 可直接为闭合图形填色或在空白处添加底色矩形。需要按像素容差填充时，先用 `rasterize_layer` 转为位图。
- **剪切蒙版**。选中上层后点击底部「剪切蒙版」，或用 `layer_effects` 的 `clip` 和 `unclip`。连续的剪切层共用下方基底的透明度，基底由图层顺序确定。调整图层会断开剪切组。
- **把图交给模型时一律先转 PNG**：`get_bitmap_image` 遇到矢量层会先用 librsvg 栅格化成 PNG 再返回（`mime: image/png`，`sourceFileName` 里保留原始 `.svg` 名）。模型回来的结果永远是位图，落回图层也就变成位图了。

### 未保存 = 内存模式（`*` 与 Ctrl+S）

- 新建 / 编辑的矢量图层，内容**只活在进程内存里**：磁盘上还没有文件，`images.json` 里该条目带 `draft: true`。
- 这样的标签页在标签卡上显示一个 **`*`**（图层行显示 `SVG*`），提醒你还没落盘。
- **`Ctrl/Cmd+S`**（或工具栏「保存」）调 `save_bitmap_documents`：把每个草稿写成 `.svg`（先写 `.part` 再改名，避免半截文件），清掉 `draft`，`*` 消失。写盘前会先用 librsvg 解析一次，解析不了直接报错、不写坏文件。
- 位图图层不受影响：落笔即写盘（像素太大不适合放内存），所以它们不产生 `*`。
- 未另存的 SVG 自动进入本机版本库。Ctrl+S 将当前页草稿另存为 SVG。

### 矢量元素：改单个图形，不用整层重写

矢量图层的每个图形都是一个**带稳定 `elementId` 的元素**（`e0`、`e1`…），模型 JSON 存在 SVG 的 `<desc id="mskit-vector">` 里。所以「把第三个矩形改成蓝色」不必重写整份 SVG：

| 工具 | 作用 |
| --- | --- |
| `list_vector_elements({ index })` | 列出元素：`elementId`、类型、包围盒 `bbox`、填充/描边/文字内容。只读，改之前先看它 |
| `update_vector_element({ index, elementId, fill, stroke, strokeWidth, opacity, x, y, width, height … })` | 改**这一个**元素的颜色或几何；字段按类型收（`rect` 用 x/y/width/height，`ellipse` 用 cx/cy/rx/ry，`path` 用 points/stroke/strokeWidth，`gradient` 用 from/to/kind），给错字段会明确报错而不是静默忽略 |
| `move_vector_element({ index, elementId, dx, dy })` | 平移一个元素；位移存在 `tx/ty` 上，序列化成 `<g transform="translate(…)">`——**中文文字也不用重新排版** |
| `add_vector_element({ index, element })` | 追加一个图形（rect/ellipse/line/path/gradient）；文字不收（要字体度量，回界面用文字工具） |
| `delete_vector_element({ index, elementId })` | 删掉一个元素，同层其他元素与位移都保留 |

四个写操作都只动**内存草稿**（标签页仍是 `*`），`Ctrl+S` 才落 `.svg`，`undo_layer_paint` 可回退。

两条边界写在这里，免得踩：
- 文字元素只能改 `fill` / `stroke` / `strokeWidth` / `opacity`（改的是 SVG 快照里的属性）；改字号、字体、文案会重排版，请回界面用文字工具（`T`）。
- 元素级工具要求这一层是**本工作台生成的**矢量层（SVG 里带元素模型）；对「外部导入的 SVG」会明确拒绝，让你用 `write_layer_svg` 整体替换或 `rasterize_layer` 转位图。

### 图层和对象选择

- 按 `V` 选择整个内容图层，拖动移动、边角缩放、顶部手柄旋转。画布保持固定，抓手只平移视图。
- 按 `A` 在位图上选择像素，在 SVG 上选择高亮对象。Shift 可在同层多选，打组后可整体变换，取消选择会保留编组关系。
- 工具 `transform_vector_elements` 接受 `operation=group` 和 `operation=ungroup`。组成员共用 `groupId`，默认变换作用于整组。
- 选中后在下面对话框写要求，提示词会带上「图层 index + elementId + 类型 + 包围盒」，让 Agent 用 `update_vector_element` / `move_vector_element` 只改这一个图形，并要求它不要整层重写；`ui/update-model-context` 里同时带 `editMode: "element"` 与 `vectorTarget`。
- 命中判定按类型走：填充图形按内部判定、只有描边的按边线判定（容差随缩放变化），`path` 按折线距离、`text` 按排版包围盒；只命中**可见且未锁定**的矢量层，从最上层往下找。

### 落笔工具：画笔 / 文字 / 图形 / 填充 / 渐变

五个工具按工具轨顺序排列（画笔、文字、图形、填充、渐变），都在本地 canvas 上编辑，落笔完成才把整层 PNG 写回服务端（`write_layer_pixels`）。这样做的好处是**服务端永远看到真实像素**——合成参考图、导出、Agent 取图都不需要第二套算法。

| 工具 | 快捷键 | 说明 |
| --- | --- | --- |
| 画笔 | `B` | 前景色手绘，大小 / 硬度 / 不透明度可调；`[` `]` 调大小，`Shift` 步进 ×5 |
| 文字 | `T` | 点画布放文字框，字体库 + 字号 / 字重 / 斜体 / 下划线 / 删除线 / 对齐 / 字距 / 行高 / 描边 / 阴影 / 不透明度 / 旋转；拖动移动，`Ctrl+Enter` 落笔 |
| 图形 | `U` | 矩形 / 椭圆 / 直线；**填充用前景色、边框用背景色**，边框粗细可设 0 |
| 填充 | `K` | 扫描线种子填充，容差 0-100，可限定「仅连续区域」 |
| 渐变 | `G` | 线性 / 径向；前景→背景，或「前景→透明」；可勾「仅在有像素处」（`source-atop`） |

落笔工具条浮在画布顶部，只显示当前工具需要的参数；右侧常驻「图层 · 宽×高」与「撤销笔触」。

### 文字工具与字体库

文字是**可反复编辑的文字框**，不是一个字一个字往上盖：进入工具后在画布上点一下得到文字框，面板里所有属性改动都实时重排、实时预览；`落笔`（或 `Ctrl+Enter` / 切换工具 / 切标签页，会自动落笔）时才按画布分辨率栅格化，走 `write_layer_pixels` 写进图层。落笔后就是像素，写错了用「撤销笔触」（`undo_layer_paint`）回退，或先复制图层留一版底稿。

支持的属性：内容（多行）、字体、字号 4–800px、字重 300/400/500/700/900（`B` 在 400↔700 间切换）、斜体、下划线、删除线、左/中/右对齐、字间距 −100~300、行高 0.6–3、描边粗细（颜色取背景色）、文字颜色（取前景色）、阴影（颜色 + 模糊 + X/Y 偏移，颜色支持 `#RRGGBBAA`）、不透明度 5–100%、旋转 ±180°。文字同样参与**同图层布尔运算**——选「减去」落笔就是把字从该层挖空。

字体库分两层，共 14 个：

| 层 | 字体 | 许可 |
| --- | --- | --- |
| 系统字体（免联网） | 系统黑体 / 宋体 / 楷体 / 圆体 / 等宽 | 系统内置，按 `PingFang SC` / `Microsoft YaHei` / `Noto Sans CJK` / `WenQuanYi` 等字族名跨平台回退 |
| 开源字体 | 思源黑体 Noto Sans SC、思源宋体 Noto Serif SC、霞鹜文楷 LXGW WenKai、站酷快乐体 ZCOOL KuaiLe、站酷小薇 ZCOOL XiaoWei、马善政毛笔楷书、Inter、JetBrains Mono、Bebas Neue | **SIL OFL 1.1（可商用）**，首次选择时按需从 jsDelivr 取 woff2 |

开源字体是**懒加载**：选中才注入 `@font-face` CSS，并 `await document.fonts.load()` 确认字面可用（必须先等 CSS 注册，否则会把「还没注册」误判成加载失败）；工具条右下角显示 `SIL OFL 1.1 · 已加载 / 加载中… / 加载失败 · 回退系统字体`。离线或被 CSP 拦截时会回退系统字体并显式提示，不会静默换字。

排版是自己算的：按 `\n` 分行、逐字绘制以支持字间距，行高按字号倍数、下划线/删除线按字号比例画线；整块文字先画到离屏 canvas，再**整体 `drawImage` 一次**叠加——这样阴影只作用一次（逐字描边+填充会把阴影叠两遍），半透明文字也不会被重复乘 alpha。

### 同图层内的布尔运算

图形 / 画笔 / 填充 / 文字都对**该图层已有的像素**做布尔运算，而不是简单地盖上去：

| 运算 | canvas `globalCompositeOperation` | 效果 |
| --- | --- | --- |
| 合并 | `source-over` | 新内容盖在旧像素上 |
| 减去 | `destination-out` | 用新内容挖空旧像素（画笔选它＝橡皮） |
| 交叉 | `destination-in` | 只保留与新内容重叠的部分 |
| 异或 | `xor` | 重叠处被挖掉 |

位图图层走 `blendStroke`（预览与提交同一段合成逻辑，拖拽时看到的就是落笔结果）；矢量图层只支持「合并」——其它运算要作用在像素上，先「转位图」。这里有个坑值得记：**提交时绝不能先 `clearRect` 再 `drawImage(base)`**——目标画布就是 base 自己，清空后读到的是空画布，会把整层已有像素抹掉，而且界面上「看起来还挺正常」。

### 前景色 / 背景色

工具轨最下面两块叠放的色块（前景在上、背景在下）+ 交换（`X`）+ 恢复黑白（`D`）。点任一块弹出颜色面板：系统取色器、十六进制输入、16 个预置色。

- **前景色** → 画笔、填充、图形填充、文字颜色、渐变起点
- **背景色** → 图形边框、文字描边、渐变终点

两者独立配置，互不影响；文字工具条里另有阴影色（支持 8 位 alpha）。

### 画布信息卡片（侧栏顶部，可折叠）
- **宽度 / 高度**可直接输入（1–8192），按 Enter 调整画布。图层像素与位置保持不变。
- 同时展示**颜色模式**（RGBA/RGB · 8bit）、**背景**（透明 / 白色，随透明棋盘开关联动）、**显示模式**（叠加 N 层 / 单图浏览）、**缩放**、**标签页数**、**图层数**，以及底部「宽 × 高 px · 总像素 MP」。
- 顶部「调整画布」按钮等价于展开该卡片并聚焦宽度输入框。

### 工具栏：撤销 / 重做 / 导入 / 导出
- 右上角：`撤销`、`重做` 图标按钮，`导入图片`、`保存`、`导出图片` 按钮，后接会话选择与缩放控件；左上角只保留文字标识，无 Logo 图标。
- **撤销 / 重做**：只回滚视图编辑（可见性、锁定、透明度、画布内位置、叠加顺序、选区），不回滚平移缩放，也不改动图片文件；服务端按会话维护 50 步历史栈（`undo_bitmap_edit` / `redo_bitmap_edit`），独立预览用本地快照。
- **导入图片**：选择本地图片（单张 ≤ 8MB），写入当前会话目录并注册到 `images.json`，每张真实 PNG 作为独立标签页导入（不是虚拟图层）；`import_bitmap_images` 不计入撤销历史。工作台内拖入图片同样走导入流程。
  - **默认目录是系统「下载」**：顶层页面里用 File System Access API 的 `showOpenFilePicker({ startIn: "downloads" })` 直接落在下载目录；跨源 iframe（宿主侧栏）里浏览器不允许指定起始目录，此时退回系统文件框并给出提示。
  - 按钮右侧的小箭头展开第二个入口 **「从下载目录导入」**：由服务器直接扫描下载目录、取最新的 12 张（`import_bitmap_images { fromDownloads: 12 }`），不受 iframe 限制。目录按平台解析：Windows `%USERPROFILE%\Downloads`（OneDrive 重定向时 `%OneDrive%\Downloads`）、macOS `~/Downloads`、Linux 先 `xdg-user-dir DOWNLOAD` 再退回 `~/Downloads`。
  - Agent 也可以用 `paths` 按路径导入：绝对路径直接用，**只给文件名时在下载目录里找**。
- **保存**（`Ctrl/Cmd+S`）：把内存里的矢量草稿落成 `.svg`，标签页上的 `*` 消失；没有草稿时提示「没有未保存的矢量图层」。
- **导出图片**（`Ctrl/Cmd+Shift+S` 或点击按钮）弹出**模态窗口**，可设置：
  - **格式**：PNG（无损 / 支持透明）、JPEG（有损 / 体积小）、WebP（现代压缩）；
  - **质量**：40–100，PNG 显示"无损"并禁用滑块；
  - **倍率**：1× / 2× / 0.5×，按画布尺寸等比放大或缩小渲染；
  - **背景**：透明（仅 PNG/WebP）、白色、黑色、自定义颜色；切到 JPEG 会自动落回白色，切回支持透明的格式再恢复原选择；
  - **文件名**：默认「标签页名-宽x高」并随倍率自动更新，手动改名后不再覆盖；
  - **存储位置**默认为系统下载目录。Qoder 内分块传给本机服务，核对落盘大小后显示路径。同名文件自动加序号。支持系统另存对话框时可以选择保存位置。独立预览使用浏览器下载。
  - 底部实时汇总「输出尺寸 · 格式 · 背景 · 可见图层数 · 预估体积 · 完整文件名」。
- 导出按可见图层的叠加顺序、透明度与画布内位置合成，纯前端完成，不改变会话数据；缩放合成使用 `imageSmoothingQuality = high`。

### Adobe 风格快捷键
- `Ctrl/Cmd+Z` 撤销，`Ctrl/Cmd+Shift+Z` 或 `Ctrl+Y` 重做。
- `Ctrl/Cmd+O` 导入图片，`Ctrl/Cmd+S` **保存到磁盘**（矢量草稿落成 `.svg`），`Ctrl/Cmd+Shift+S` 打开导出窗口（设置格式与存储位置）。
- `Ctrl/Cmd+0` 适合窗口，`Ctrl/Cmd+1` 实际大小，`Ctrl/Cmd+=` / `Ctrl/Cmd+-` 缩放，`Ctrl/Cmd+Shift+A` 清除选区。
- `A` **对象选择箭头**（点图形选中、拖动移动、方向键微移、`Del` 删除）、`V` 选择/移动、`H` 抓手、`M` 矩形选区、`L` 多边形选区、`Q` 手绘选区、`C` 裁剪；保留 `R`/`P` 旧别名，`Esc` 取消选区或退出工具；裁剪模式下 `Enter` 应用、方向键微调裁剪框。
- 落笔：`B` 画笔、`U` 图形、`K` 填充、`G` 渐变、`T` 文字，`[` / `]` 调笔刷大小（`Shift` 步进 ×5），`X` 交换前景 / 背景色，`D` 恢复黑白；落笔工具下 `Ctrl+Z` 先回退笔触（`undo_layer_paint`）。
- 文字工具：`Ctrl+Enter` 落笔、`Ctrl+B` / `Ctrl+I` / `Ctrl+U` 切换粗体 / 斜体 / 下划线、`Esc` 落笔并退出；`Enter` 在内容框里是换行。
- `Ctrl/Cmd+]` 上移图层（向顶层）、`Ctrl/Cmd+[` 下移图层（向底层）。
- 输入框内不拦截快捷键（保留浏览器原生文本编辑行为）。

### 选区工具（随生图请求发给 Agent）
- 左侧工具轨分四组：①视图（箭头=选择/移动图层、抓手=拖动画布、**裁剪 C**）；②对象与选区（**对象选择 A**、矩形 M/R、多边形 L/P、手绘 B/Q）；③落笔（**画笔 B、文字 T**、图形 U、填充 K、渐变 G）；④上移/下移图层 + 前景/背景色。
- 选区坐标用**画布内部坐标**记录，文档尺寸变化时仍准确；支持清除选区。
- 图层面板按**最上层在最前**排列（与画面叠放顺序一致），条目上的 `#1` 是最底层，并标注顶层/底层。

### 对话框（只说意图，取图与生成方式由 Agent 判断）
- 底部 composer 只有三样东西：提示词输入框 + "生成"按钮 + 状态提示。**没有**生图方式、结果形态、参考图层、"替换选中层"这些控件——它们属于 Agent 的判断，不该让用户先选一遍。
- 点"生成"一律投递到 Agent 会话，消息按重要性排序：
  1. `【选区 · 最重要】` 画布内矩形坐标或轮廓点（左上角原点、px）。
  2. `【操作图层 · 最重要】` 图层名、`index`、尺寸、画布内偏移、**该层 PNG 的绝对路径**，以及选区换算到该层的像素坐标。
  3. `【图层栈】` 每个图层的 `index` 与 PNG 绝对路径（从底到顶）。
  4. `【用户要求】` 原话。
  5. `【参考图 · 由你判断该取哪一种】` 列出 `get_bitmap_image` 的三种粒度及各自适用场景。
  6. `【生成】` `generate_bitmap` 的 `tool`/`resultKind` 由 Agent 决定。
  7. `【改完怎么回写】` 单层替换 / 新图导入 / 合并 / 画布操作的调用方式。
- 同时通过 `ui/update-model-context` 上报 `sessionHash` / `documentId` / `selectedIndex` / `region` / `targetLayer{index,name,path}` / `imageTools`，再用 `ui/message`（`qoder/message` + `send: true`）把消息发给 Agent。
- 宿主未声明 `ui/message` 能力时不静默失败：完整提示词留在输入框并提示手动发送。

### 生图结果的三段式：先落盘 → 建 JSON 模型 → 再加载到界面
模型返回的图**一律**走这一条路，顺序不可颠倒（`generate.mjs`）：

1. **落盘**：每张返回图先写 `<文件名>.part` → `fsync` → `rename`（`0600`），写完立刻按字节数复核；中途任何一张失败，会把这次已写的文件清掉，不在会话目录留孤儿图。
2. **建模型**：全部文件就位后**才**改 `images.json`（同样是 `.part` → `rename` 原子写）。条目里记 `file_name` / `path` / `size` / `mime_type` / `width`/`height`（PNG 读文件头，JPEG/WebP 用 sharp 兜底）/ `group_id` / `group_kind` / `group_index`；标签页（文档模型）由 `images.json` + 视图状态实时构建。
3. **加载**：写完注册表后回读一遍模型并校验——文件在、字节数与条目一致、宽高读得出来，任一不满足直接报错（宁可报错，也不让界面加载到「模型里有、盘上没有」的图层）。

因此 `generate_bitmap` 的**回执里没有像素**：只给 `created[{ index, fileName, bytes, width, height }]` / `replaced` / `model`（文档模型摘要：标签页 → 图层 index）/ `pixelsLoaded: false`。界面收到回执后自己调 `get_bitmap_state` 按模型加载，状态栏会显示「已落盘 · 新建 N 个标签页」。

配套两条语义变化：
- **替换不再破坏性覆盖**：`replaceIndex` 另存 `<stem>-gen<rand>.png` 并让该层指向新文件，旧文件名进 `previous_file_name`（旧文件保留，可回退）；`replaceIndex` 指向不存在/已归档的图层会明确报错，不再静默改成新建标签页。
- **参考图先转位图**：参考图层是矢量层时，先 `svgToPngBuffer` 栅格化成临时 PNG 再发给模型（`sourceFileName` 仍指向原层）；模型回来的永远是位图。

### 取图工具：单图 / 每一层 / 合并单图
- `list_bitmap_pages`：轻量列出标签页与图层（`documentId`、A-Z 标签、`kind: single|stack`、画布尺寸、每层 `index` 与 PNG 绝对路径），不内联 base64。
- `get_bitmap_image`：Agent 按需选粒度，返回**本地绝对路径 + 内联图片**：
  - `mode: "single"` —— 单图标签页的那张成品图（分层图标签页会报错：它没有成品单图）。
  - `mode: "layers"` —— 该标签页每一层的 PNG（多图参考 / 逐层观察）。
  - `mode: "merged"` —— 把该标签页可见层按叠加顺序、透明度、偏移合成一张参考单图，写到会话目录的 `ref-merge-*.png`；**不注册进 images.json**，因此不新增标签页、不改变图层数。
  - `mode: "layer"` + `layerIndex` —— 只取某一层（局部修改只拿这一层当参考）。
  - `mode: "auto"`（默认）—— 单图标签页给该图，分层图给合并单图。
- 内联图片在 `content` 的 image part 里（模型可直接看），`structuredContent` 里只有元数据与路径，避免 base64 重复传输。

### 替换图层：只换这一层
- `replace_layer_image({ index, sourcePath | dataUrl })`：用新图替换该图层的图片文件，**index、图层数量、标签页分组与叠加顺序都不变**（`group_id`/`group_kind`/`group_index` 原样保留），所以"只改一层"不会把分层图变成两张单图。
- `sourcePath` 支持 Agent 生成后落盘的任意本地路径（PNG/JPEG/WebP/GIF/BMP，用 sharp 嗅探真实格式），也支持 `dataUrl`。
- 替换写入新文件，项目历史可恢复原图及变换。

### 画布工具：调整大小 / 裁剪 / 合并
- **调整画布**（`resize_canvas`）：默认只改画布尺寸，**图层自身大小不变**，超出画布的部分裁剪不显示；传 `syncLayers: true` 时按新旧画布比例**等比缩放该标签页所有图层的像素与偏移**（真实改图，保持构图比例）。
- **裁剪**（`crop_canvas`，侧边工具组的裁剪按钮 / `C`）：进入裁剪模式后画布上出现**可拖拽的裁剪框**——8 个控制点调整四边四角、框内拖动整体平移、框外拖动重新拉框、方向键微调（`Shift` 加速）；画布顶部出现裁剪条，含 **8 种预设比例**（自由 / 1:1 / 4:3 / 3:4 / 16:9 / 9:16 / 3:2 / 2:3）与**预设尺寸**（512² ~ 1920×1080，超出画布时等比缩小），比例锁定时另一条边自动跟随。**Enter 应用裁剪**（或点「裁剪 ⏎」）、`Esc` 取消；应用后画布与每个图层的像素**同步裁剪并统一到新画布尺寸**，画布信息与标签页尺寸立刻刷新（真实改动图片文件，操作前请备份）。
  独立预览（无宿主的 `preview.html`）下裁剪只做视图级模拟，不写盘，方便先确认框选范围。
- **合并为单图**（`merge_layers_to_single`）：**原地压平当前标签页**——可见图层按叠加顺序、透明度、画布内位置合成为一张 PNG，替换掉整叠图层；原图层条目全部归档（PNG / SVG 文件保留在会话目录、不再显示），未保存的矢量草稿一并丢弃，撤销 / 重做历史清空。标签页的名字与位置沿用原来的（靠 `doc_name` / `doc_order`，不会跳到最右边变成新标签），合并后的单图可作下一次生图的参考图。
  压平会归档原图层。工作台先弹出确认框，合并后可从历史版本恢复。独立预览不保存版本。
  独立预览（无宿主的 `preview.html`）下同样会走确认框，压平在本地 canvas 完成、只在视图里替换图层，不写盘。

### 图层编辑：变换 / 混合模式 / 影调
四个非破坏性工具（都只写视图状态，随时可改、可撤销）：
- `set_layer_transform({ index, x, y, rotation, scaleX, scaleY })`：`x/y` 是 1× 缩放时图层左上角在画布内的位置；`rotation`（度，正数顺时针）与 `scaleX/scaleY`（0.01~20）**都以图层中心为锚点**——所以放大不会把图层推离画布中心。`reset:true` 复位位置与变换。
- `set_layer_blend({ index, mode })`：`normal / multiply / screen / overlay / darken / lighten / color-dodge / color-burn / hard-light / soft-light / difference / exclusion`（与 Photoshop 同名；`normal` 清除）。
- `set_layer_adjustments({ index, adjustments })`：`brightness`(-1~1)、`contrast`(-1~1)、`saturation`(-1~1)、`hue`(-180~180)、`gamma`(0.1~5)、`levels{black,white,gamma}`（色阶）、`curves[[x,y],…]`（曲线，≥2 点）、`invert`、`grayscale`、`blur`(0~40)、`sharpen`(0~2)；字段与已有值**增量合并**，`adjustments:null` 清除。
- `reset_layer_effects({ index })`：清空影调、混合模式与缩放旋转（位置保留）。

实现要点：
- 影调是「单通道 LUT（色阶 → 曲线 → 伽马 → 亮度 → 对比度 → 反相）+ HSV 饱和度/色相」；前端用 Konva 自定义滤镜（`node.filters([fn]) + cache()`），服务端用 sharp raw 像素走**同一套算法**，所以合并/取参考图的结果与画布所见一致。
- 混合模式前端映射到 Konva `globalCompositeOperation`，服务端映射到 sharp `composite({blend})`（`color-dodge/color-burn` 需转成 libvips 的 `colour-*`）。
- 合成（`merge_layers_to_single`、`get_bitmap_image mode=merged`）会按缩放→影调→旋转→画布内位置逐层渲染，并且**先裁到画布范围**再叠加（sharp 不接受负的 left/top，画布外像素也不该参与）。
- `crop_canvas` 与 `resize_canvas(syncLayers:true)` 会把变换与影调**烘焙进像素**，然后清空对应视图状态（避免二次应用）；混合模式仍保留用于图层间叠加。
- 导出改为把画布组交给 Konva 直接栅格化（`imageLayer.toCanvas({pixelRatio})`），所以旋转、混合模式、滤镜都能所见即所得地导出。
- 图层面板用短标签显示 `-6°`、`0.92×0.92`、`screen`、`饱和度` 等，一眼能看出这层被改过什么。

### 数据来源
- `~/.mskit/seedream/<sessionHash>/images.json` 与同目录图片；图片以 data URI 内联返回，不依赖本地文件服务。
- 视图状态（可见/锁定/透明度/画布内位置/顺序/平移缩放/选区/当前文档/画布尺寸覆盖）存在 server 进程内存，不写回 images.json、不动原图；`set_layer_offset` 只记录位置。
- 项目内容编辑自动写入本机版本库，最多保留 100 个连续版本，命名快照独立保留。
- SVG 草稿由项目库备份。Ctrl+S 写出独立 SVG 文件。

### 工具分组与 describe 入口
39 个工具按「用户想干什么」而不是按实现分层分成 10 个场景，每个工具用 `_meta.group` 标所属场景，`tools/list` 也按场景顺序输出（入口在最前）：

| 场景 | 数量 | 包含 |
| --- | --- | --- |
| `help` | 1 | `describe_bitmap_tools` |
| `session` | 7 | `open_bitmap_workbench`、`get_bitmap_state`、`list_bitmap_sessions`、`select_bitmap_session`、`select_bitmap_document`、`close_bitmap_document`、`save_bitmap_documents` |
| `preview` | 4 | `list_bitmap_pages`、`get_bitmap_image`、`set_bitmap_view`、`set_bitmap_selection` |
| `generate` | 4 | `generate_bitmap`、`replace_layer_image`、`import_bitmap_images`、`merge_layers_to_single` |
| `adjust` | 8 | `set_layer_transform`、`set_layer_offset`、`set_layer_blend`、`set_layer_adjustments`、`reset_layer_effects`、`set_layer_visibility`、`set_layer_properties`、`move_layer` |
| `canvas` | 2 | `resize_canvas`、`crop_canvas` |
| `layers` | 3 | `add_layer`（默认矢量）、`delete_layer`、`rasterize_layer` |
| `vector` | 5 | `list_vector_elements`、`add_vector_element`、`update_vector_element`、`move_vector_element`、`delete_vector_element` |
| `paint` | 3 | `write_layer_pixels`（位图落笔）、`write_layer_svg`（矢量落笔）、`undo_layer_paint` |
| `history` | 2 | `undo_bitmap_edit`、`redo_bitmap_edit` |

`describe_bitmap_tools` 是这套工具的目录入口，Agent 拿不准时先调它，不用在工具列表里试错：

- 不传参 → 十个场景的「目标 + 何时用」、每个工具的用途与写盘属性（只读 / 仅视图 / 视参数写盘 / 写盘），外加 9 条常见任务的调用链（局部重绘、整体重画、拆层叠加、调色、加字、改矢量图层里的某一个图形、新建矢量层并保存、裁切、外部素材换层）。
- `{ scenario: "adjust" }` → 只看一个场景；`{ tool: "crop_canvas" }` → 单个工具的完整说明、参数名与必填项。
- 返回同时有 `content` 文本（给人看/给模型读）与 `structuredContent`（`groups` / `recipes` / `detail`，给程序用）。

配套两点：
- `initialize` 返回 `instructions`，第一次连接就告诉模型「不确定先调 describe、动手前先 `list_bitmap_pages`、哪些工具会写盘」，把次序写进协议层而不是只写在提示词里。
- 分组在 server 启动时校验：有工具漏分组、被分到两组、或分组引用了不存在的工具名，直接抛错，不会静默漏掉一个工具。
- `generate_bitmap` / `replace_layer_image` / `import_bitmap_images` / `merge_layers_to_single` / `crop_canvas` / `resize_canvas` / `add_layer` / `write_layer_pixels` / `write_layer_svg` / `save_bitmap_documents` / `rasterize_layer` / `undo_layer_paint` 这些会改文件的工具现在都对 `model` 可见——对话框的提示词本来就让 Agent 直接调它们做回写，之前只对 `app` 可见是错配。

## 与 seedream 会话的对应关系

会话 hash 与 Node 版一致：`sha256(sessionId)`。当前会话来源优先级：
1. 工具参数 `sessionHash`
2. `QODER_SESSION_ID` / `SEEDREAM_SESSION_ID` 环境变量（走 sha256 派生）
3. `~/.mskit/seedream/current-session.json`
4. 最新修改的会话目录

`images.json` 中每个图片可带分组元数据：`group_id`、`group_kind`（`single` / `sequence` / `layer-stack`）、`group_index`，由 node-server 的生成注册链路写入，决定标签页如何组织。

## 构建

```bash
cd thread-app
npm install
npm run build        # Vite → ../scripts/mskit-seedream-bitmap.js（唯一产物）
npm test             # 483 项断言
```

开发态运行 `npm run dev`：先让 `node-server` 输出模块文件，再启动 `server.mjs`。正式运行直接使用根目录的 `scripts/mskit-seedream-bitmap.js`，不需要 `node-server` 的源码或模块目录；`sharp` 原生二进制除外。

## 接入 Qoder

本目录自带 `.mcp.json`（thread 入口）：

```json
{
  "mcpServers": {
    "mskit-seedream-bitmap": {
      "command": "${QODER_NODE_RUNTIME}",
      "args": ["${QODER_PLUGIN_ROOT}/scripts/mskit-seedream-bitmap.js"],
      "env": { "QODER_SESSION_ID": "${QODER_SESSION_ID}" }
    }
  }
}
```

入口工具 `open_bitmap_workbench` 带 `_meta["qoder/ui"].entrypoints = [{ type: "thread" }]`，宿主据此挂到会话侧栏；其 `_meta.ui.visibility` 同时包含 `app` 与 `model`，助手可以直接调用它打开工作台，无需改调其他图层工具；资源 `ui://seedream-bitmap/workbench.html` 返回内联 Konva 的完整 HTML（`text/html;profile=mcp-app`）。页面用 MCP Apps `ui/initialize` + `tools/call` 走 postMessage 桥接，与 creativity 一致。

> 根目录 `.mcp.json` 已同时注册本 server（`mskit-seedream-bitmap`）与生成服务器（`mskit-mcp-seedream`），无需手动并入。首次使用先在本目录执行 `npm install && npm run build`；Vite 会把服务端代码、`node-server` 的配置/HTTP 模块、`app.html`、`app.js` 与 Konva 全部内联为根目录唯一的 `scripts/mskit-seedream-bitmap.js`。`sharp` 的原生二进制保持外置。

## 单独预览（不装 Qoder 也能看）

`preview.html` 是自带演示数据的独立页面，双击即可打开：6 张 PNG → 4 个标签页（1 个分层叠加文档 3 层 + 3 个组图单图文档），可实测标签切换、图层可见/锁定/透明度、选区工具与对话框（演示模式走本地逻辑，不连 Qoder、不改数据）。重建命令：

```bash
node thread-app/build-preview.mjs
```

（构建脚本用 node-server 的 sharp 生成演示 PNG，需先 `cd node-server && npm install`。）

## 测试

```bash
node thread-app/test.mjs
```

隔离 HOME + 构造分层图与组图两套 images.json + mock 生图客户端（不触网），**483 项断言**：thread entrypoint 元数据、ui:// 资源与内联 Konva、深色常驻标尺与固定画布裁剪、工具栏按钮与画布控件、裁剪工具位于侧边第一组末尾、工具轨顺序（对象选择为第二组第一位、文字紧跟画笔且同组）、裁剪框（8 控制点/框内移动/框外重画/比例与尺寸预设/Enter 应用）、对话框只保留提示词（无生成方式/结果形态/替换开关）、图层面板顶层在前、`Ctrl+]`/`Ctrl+[` 快捷键、导出模态框（格式/质量/倍率/背景/文件名/存储位置）、画布信息卡片（可编辑宽高、颜色模式、背景）、Adobe 快捷键、标签页 A-Z 编号与分组（layer-stack→1 tab 叠加 / sequence→每图 1 tab）、图层数=PNG 数、data URI 内联、图层可见/锁定/透明度/画布内位置、选区（矩形/多边形/手绘/清除）、撤销/重做、导入图片写盘与注册、调整画布（图层不变）、调整画布 + 同步所有图层（等比缩放）、裁剪（画布与图层同步）、合并为单图（原地压平：原图层归档 / 草稿清空 / 历史清空 / 标签页不新增也不换位 / 单层拒绝合并）、四种生图（提示词/单图/多图/组图）、选区坐标入提示词、单图替换旧层、参考图上限、对话框通信协议与上下文组装、取图三粒度（single/layers/merged/layer/auto，merged 不注册新标签页）、替换图层（dataUrl 与本地路径、尺寸更新、索引不变、拒绝非法 index）、图层变换（旋转/缩放/位置/复位/未知图层拒绝）、混合模式（设置/清除/非法值拒绝）、影调（饱和度+色阶+曲线增量合并、null 清除、曲线少于两点拒绝）、影调与变换真实参与合并输出（亮度提升体现在参考单图、带旋转缩放可合成）、裁剪后效果烘焙并清空、工具场景分组（10 组 / 39 个工具 / 每个只归一组 / 入口排在最前 / 列表顺序与目录一致）、describe 目录（全量、scenario、tool 三种查询与写盘标注、调用链、未知场景拒绝）、关闭标签页（归档不删文件 / 标签页与图层数同步减少 / PNG 仍在 / restore 完整恢复 / 未知标签页拒绝）、导入来源（fromDownloads 读「下载」目录并按平台解析、绝对路径、裸文件名在下载目录解析、找不到路径报错、三源全空报错）、图层结构（add_layer 追加到末尾 / 单图升级为分层图 / 新层尺寸跟画布 / 复制像素一致 / delete_layer 归档不删 PNG / 标签页图层数同步 / 拒绝删最后一层）、落笔像素（write_layer_pixels 更新尺寸与栈深 / 真实写回文件 / 拒绝非 PNG / 拒绝未知图层 / undo_layer_paint 恢复上一版 / 栈空返回 0）、前端落笔控件（四个工具按钮、前景背景色与取色面板、布尔运算四项、填充与边框开关、图层面板增删复制）、矢量层与内存草稿（默认 SVG 草稿 / `unsaved` 标记 / `.svg` 未落盘 / 参考图栅格化 / `rasterize_layer`）、生图三段式（先落盘字节数一致 / 落盘后才写 images.json / 回执不含 base64 / `previous_file_name` 可回退 / `replaceIndex` 越界报错）。全部通过。

> 真实生图需在 `~/.mskit/.env` 配置 `ARK_API_KEY` / `ARK_BASE_URL` / `SEEDREAM_MODEL_ID`（node-server 同一份配置）；开发态工作台通过 `dep-loader.mjs` 复用 `node-server` 的模块产物，打包态则由 Vite 直接内联对应 TypeScript 模块。测试通过 `SEEDREAM_BITMAP_MOCK=1` 走假客户端。

## 文件

- `server.mjs` — MCP server（stdio；JSON-RPC 路由、工具、UI 资源、对话框消息协议）
- `store.mjs` — 读取会话目录 / images.json，按分组元数据构造 documents 标签页与视图状态
- `app.html` — 工作台界面骨架（深色，仿 creativity 布局：顶栏 + 标签条 + 工具轨 + 图层面板 + 画布 + composer + 状态栏）
- `app.js` — 宿主桥接 + Konva Stage 渲染 + 标签切换 + 选区工具 + 落笔引擎（画笔/图形/填充/渐变/文字 + 字体库）+ 对话框通信
- `vendor/konva.min.js` — 本地 Konva 9.3.22（无运行时 CDN 依赖）
- `build-preview.mjs` / `preview.html` — 独立演示页与生成脚本
- `test.mjs` — 端到端测试
