---
name: mskit-seedream-bitmap-workbench
description: SeedreamKit 位图工作台（Qoder thread 侧栏 MCP App）的操作指南，覆盖标签页与分层图的组织方式、按粒度取参考图（单图/每层/合并/单层）、局部重绘与图层替换、非破坏性的移动旋转缩放/混合模式/影调调整、画布裁切与尺寸调整、合并为单图、选区坐标回传，图层内布尔运算、文字工具与开源字体库（字体/字号/字重/斜体/下划线/对齐/字距/行高/描边/阴影/旋转）、矢量（SVG）图层与「内存草稿 → Ctrl+S 落盘」的保存语义、矢量元素级编辑（用 elementId 只改一个图形：list_vector_elements / update_vector_element / move_vector_element / add_vector_element / delete_vector_element，界面上按 A 用对象选择箭头直接点选图形），以及区分「会写盘的工具」「只在内存里的工具」与「只改视图状态的工具」。当会话侧栏打开位图工作台，或用户说「改第 B 张」「只改这个图层」「把分层图合成一张」「裁掉一圈」「调亮这一层」「换掉这层素材」「左边那块改成…」，或需要「在图上加字 / 改字体 / 加描边阴影 / 新建一层做矢量标注 / 保存成 SVG」，或需要「只改这个矩形 / 删掉那个圈 / 把这行字挪一下」，或需要调用 describe_bitmap_tools、list_bitmap_pages、get_bitmap_image、generate_bitmap、list_vector_elements、update_vector_element、replace_layer_image、set_layer_transform、set_layer_blend、set_layer_adjustments、crop_canvas、resize_canvas、merge_layers_to_single 时使用本技能。Use when operating the Seedream bitmap workbench MCP App — reading layers, fetching reference images at a chosen granularity, editing layers non-destructively, cropping or resizing the canvas, and writing results back to the right layer.
---

# SeedreamKit 位图工作台

位图工作台把「生图、预览、调整」做成同一个数据闭环：`~/.mskit/seedream/<sessionHash>/` 下的真实 PNG 是唯一真相，内存里的视图状态（变换/混合/影调）是可撤销的草稿层。所有操作都围绕这两层展开。

生成能力本身（文生图、图生图、配置、模型查询）属于另一个技能 `mskit-seedream-image-generation`，见文末分工。

## 何时使用

- 会话侧栏出现位图工作台，用户对着画布提要求
- 用户用「第几张 / A 图 / B 图 / 这张分层图 / 顶层底层」指代目标
- 需要判断该拿哪张图当参考：整张成品、某一层、还是每层
- 需要把改完的结果写回：替换一层、导入为新标签页、合并成单图
- 需要不改像素地调构图与颜色（挪、转、缩放、混合、影调）

## 第一步永远是看，不是动

1. 不确定用哪个工具 → `describe_bitmap_tools`（不传参给全景 + 6 条调用链；`{scenario}` 看一组；`{tool}` 看单个工具参数）。调一次就够，不要反复调。
2. 看清结构 → `list_bitmap_pages`：返回每个标签页（`documentId`、A-Z 标签、`kind: single|stack`、画布尺寸）与每一层（`index`、PNG 绝对路径、尺寸、偏移、变换/混合/影调状态）。
3. 再决定取哪张图、改哪一层。

每个会话包含多个标签页，每个标签页是独立子项目。用 `list_bitmap_pages` 读取 pages 和 archivedDocuments。projectId 是会话内稳定标识，单图加层或合并后 documentId 可能改变，按 projectId 重新查询。用 `manage_bitmap_project` 新建（action=create，name、width、height）、改名（rename，documentId、name）和排序（move，documentId、position 从 1 开始）。切换使用 select_bitmap_document。只保存目标页时给 save_bitmap_documents 传 documentId。用 close_bitmap_document 归档，restore:true 恢复。未经用户明确要求不要删除文件。

不要凭宿主上报的 `documentId` 或记忆里的 `index` 直接动手：图层索引是跨标签页的全局下标，换了标签页就变。

## 心智模型

| 概念 | 规则 |
| --- | --- |
| 标签页 | 一个 `document`。组图每张图各占一个；分层图一组共用一个 |
| 图层 | 数量**恒等于**当前标签页的文件数——每层一个真实文件：位图 `.png` 或矢量 `.svg`。新增用 `add_layer`（默认新建 SVG 层；`mode:"bitmap"` 新建位图层），删除用 `delete_layer`（只归档、不重排 `index`，最后一层拒绝删） |
| 图层格式 | `format` 缺省=位图；`format:"svg"` = 矢量层，内容是一组图形元素（`<desc id="mskit-vector">` 里存着可再编辑的模型） |
| 内存草稿 | `draft: true` = 内容只在进程内存里，磁盘上还没有文件，标签页显示 `*`。`save_bitmap_documents`（界面 `Ctrl+S`）才落成 `.svg`；进程重启就没了 |
| 矢量元素 | 矢量层里的每个图形有稳定 `elementId`（`e0`/`e1`…），能用 `update_vector_element` / `move_vector_element` / `delete_vector_element` 只改这一个；文字只能改颜色/描边/透明度（字号字体文案要回界面文字工具） |
| 图层顺序 | `index` 是 `images.json` 里的原始下标，跨标签页全局唯一；叠放从底到顶 |
| 分组元数据 | `group_id` / `group_kind`（`single` / `sequence` / `layer-stack`）/ `group_index` 决定标签页怎么组织，改动时必须保留 |
| 双通道 | **真实像素**（写盘）与**视图状态**（变换/混合/影调，可撤销）分开存放，合成与导出时才合并 |
| 生图三段式 | 模型回来的图**只走这一条路**：① 原子落盘 → ② 全部就位后才写 `images.json` 建文档模型 → ③ 回读校验（文件在、字节数对、宽高有）后回执只带结构。面板用 `get_bitmap_state` 读取结构，再用仅限 App 的 `read_bitmap_chunk` 分块加载位图，回执里没有 base64 |

## 取图决策树（最高频的判断）

`get_bitmap_image` 的 `mode` 由「这次要看什么」决定，不要一律 `merged`：

| 情况 | mode | 说明 |
| --- | --- | --- |
| 只改这一层、只要这层细节 | `layer` + `layerIndex` | 局部修改的唯一正确选择，别把整张成品喂给模型 |
| 要看整张成品 | `merged` | 分层图按叠加顺序、透明度、偏移合成一张临时图；**不注册新标签页** |
| 每层各自作参考（多图参考 / 逐层理解） | `layers` | 返回该页所有层的 PNG |
| 单图标签页 | `single` | ⚠️ 对 `kind: stack` 的标签页会报错，它没有成品单图 |
| 拿不准 | `auto` | 单图页给该图，分层页给合并图 |

返回里既有本地绝对路径（可直接作为 Seedream 的参考图），也有内联图片（模型能直接看）；只要路径时传 `inline:false` 省体积。

## 写盘边界（最容易出错的地方）

项目库与工作会话分开。使用 project_versions 的 list、open（key）、history、snapshot（label）、restore（versionId）操作当前项目。切换版本前核实目标。跨操作撤销包括压平、像素、SVG、结构和图层效果，视图平移和缩放不入栈。SVG 草稿有本地版本备份，Ctrl+S 写出 SVG。
剪切蒙版用 `layer_effects` 的 `clip` 和 `unclip`，按下方基底的透明度裁切显示。用 layer_effects 添加图层局部坐标蒙版和调整层或转换智能对象。保护状态下使用替换内容，保留原件。未经要求不要解除保护。

**会改写图片文件的操作**：

| 工具 | 写什么 |
| --- | --- |
| `register_generated_images` | 其他工具生图后，传入 `images` 列表，每项含 `sourcePath` 绝对路径或 `dataUrl`。单图 single，组图 sequence，拆层 layer-stack。原位替换需带当前 `documentId` 和 `replaceIndex`。 |
| `generate_bitmap` | 模型返回的每张图**先原子落盘**（`.part`→fsync→rename），全部就位后才写 `images.json` 建文档模型；`replaceIndex` 时另存新文件、旧名进 `previous_file_name`（不破坏原图）。回执**不含像素**，界面靠 `get_bitmap_state` 按模型加载 |
| `replace_layer_image` | 只换该层像素，`index`/层数/分组不变 |
| `import_bitmap_images` | 导入为新的单图标签页；来源可为 data URL、本地 `paths`、或系统「下载」目录（`fromDownloads`） |
| `merge_layers_to_single` | 合并前确认。原图层归档，可从历史版本恢复。 |
| `crop_canvas` | 画布与所有图层同步裁剪 |
| `resize_canvas` | 只有 `syncLayers:true` 才改图层像素 |
| `add_layer` | 新建空白层或复制某层：**追加**一个新 PNG 条目（单图标签页会升级成分层图） |
| `write_layer_pixels` | 落笔：用一张 PNG 覆盖该层像素（画笔 / 图形 / 填充 / 渐变 / 文字都走它） |
| `write_layer_svg` | 矢量层落笔：只写**内存草稿**（标签页出现 `*`），不落盘 |
| `list_vector_elements` | 只读：列出元素与 `elementId`，不改内容 |
| `add_vector_element` / `update_vector_element` / `move_vector_element` / `delete_vector_element` | 元素级编辑（只动一个图形），同样只写内存草稿，`Ctrl+S` 才落盘；`undo_layer_paint` 可回退 |
| `save_bitmap_documents` | 把内存草稿写成 `.svg`（写盘前用 librsvg 校验），清掉 `*` |
| `rasterize_layer` | `.svg` → `.png` 栅格化（原 `.svg` 保留），之后才能按像素容差填充 / 裁剪 / 布尔运算 |
| `undo_layer_paint` | 把最近一次落笔换回上一版（位图回 PNG 字节、矢量回 SVG 文本；内存栈，深 24，进程重启清空） |

**只改视图状态、可 undo**：`set_layer_transform` / `set_layer_offset` / `set_layer_blend` / `set_layer_adjustments` / `reset_layer_effects` / `set_layer_visibility` / `set_layer_properties` / `move_layer` / `set_bitmap_view` / `set_bitmap_selection`。

例外与补充：

- `close_bitmap_document` 与 `delete_layer` 都只把条目**归档**（PNG 默认保留、前者可 `restore:true` 恢复），标签页用恢复功能，删除图层可撤销。
- `write_layer_pixels` / `write_layer_svg` 都是「能回退的落笔」：`undo_layer_paint` 拿的是进程内上一版字节 / SVG 文本，所以只回退落笔，且服务重启后失效。
- **矢量层不接受 `write_layer_pixels`**（反之亦然），报错会直接告诉你该用哪个；像素容差填充、裁剪、`syncLayers` 这类纯像素操作遇到矢量层会拒绝，先 `rasterize_layer`。
- 把矢量层当参考图交给模型时不用手动转换：`get_bitmap_image` 会先栅格化成 PNG（`mime: image/png`，`sourceFileName` 里保留原始 `.svg`）。模型回来的结果永远是位图。
- 图层结构的三条不变量：新增一律**追加到 `images.json` 末尾**（`index` 是数组下标，插队会让其他图层的变换/影调全部错位）；删除只归档不重排；标签页只剩一层时 `delete_layer` 会拒绝，整页移除用 `close_bitmap_document`。

两条硬规则：

1. 调写盘工具前，先告诉用户这一步会改文件、且不能用撤销回退。要保住原图就先不带 `replaceIndex` 生成到新标签页，确认满意再用 `replace_layer_image` 落位。
2. `crop_canvas` 与 `resize_canvas(syncLayers:true)` 会把变换与影调**烘焙进像素并清空**（返回 `bakedEffects: true`）。烘焙之后再加影调是「重新开始」，不是「叠加」；要保留调整，就先合成 / 导出，再裁剪。

## 九条任务流

详细步骤见 [references/workflows.md](references/workflows.md)，这里是判断入口：

1. **局部重绘（只改一层）** — `list_bitmap_pages` → `get_bitmap_image{mode:"layer"}` → `generate_bitmap{tool:"image_to_image", replaceIndex, region}` → `get_bitmap_state` 校验层数不变。
2. **整体重画一张** — `get_bitmap_image{mode:"merged"}` → `generate_bitmap{tool:"image_to_image", resultKind:"single"}`，结果成为新标签页，原图不动。
3. **拆层再叠加** — `generate_bitmap{resultKind:"layer-stack", layer_decomposition:true}` → `get_bitmap_image{mode:"layers"}` 逐层看 → `set_layer_transform` / `set_layer_blend` 逐层调 → 满意后 `merge_layers_to_single`（**先说明压平后原层归档，可从项目版本恢复**，用户同意再调）。
4. **调色不改像素** — `set_layer_adjustments` / `set_layer_blend` / `set_layer_transform`，全程可 `undo_bitmap_edit`。
5. **裁切 / 改尺寸** — `crop_canvas` 或 `resize_canvas`，注意烘焙与写盘。
6. **在图层上手绘 / 画形状 / 加字** — 界面上的画笔·图形·填充·渐变·文字在本地 canvas 合成后调 `write_layer_pixels` 落盘。这些像素可通过项目历史恢复，且同图层内支持布尔运算（合并 / 减去 / 交叉 / 异或）。文字是界面工具（`T`）：要让用户自己排版，就把「先 `add_layer` 单开一层、`T` 点画布输入、面板调字体与描边、`Ctrl+Enter` 落笔」讲清楚；不要试图用 `generate_bitmap` 去「生成字」，模型画出来的文字常常是糊的。
7. **矢量标注 / 加字并保存** — `add_layer`（默认 SVG）→ 界面里画框 / 加字 → `save_bitmap_documents` 落成 `.svg`；需要按像素容差填充或裁剪时再 `rasterize_layer`。判断「存了没有」看标签页的 `*` 与图层上的 `draft`。
8. **改矢量图层里的某一个图形** — `list_vector_elements{index}` 拿 `elementId` 与 bbox → `update_vector_element`（颜色/几何）/ `move_vector_element`（dx,dy）/ `delete_vector_element`；只改这一个元素，同层其他图形不动，别用 `write_layer_svg` 整层重写。界面上按 `A` 切到对象选择箭头，点图形即可指定目标，提示词里会自动带 `elementId`。
9. **外部素材换一层** — 用户给了图，不需要生成，直接 `replace_layer_image{index, sourcePath}`。

## 选区怎么用

- 宿主会把用户在画布上框出的选区以**画布内部坐标**（左上角原点、px）放进上下文；`region` 原样传给 `generate_bitmap`，不要自己换算或缩放。
- 需要「层内坐标」时才减 `offsetX` / `offsetY`；旋转与缩放过的图层不要做逆向换算，直接把 `region` 交给 `generate_bitmap`，由它在画布坐标系里处理。
- 选区优先于文字描述：有选区时，提示词写「这个区域改成什么」，不要重复描述位置。

## 常见失败与对策

| 症状 | 原因与对策 |
| --- | --- |
| `mode=single` 报错 | 该标签页是分层图，没有成品单图；改用 `merged` |
| 「未知图层」 | `index` 不属于当前标签页；重新 `list_bitmap_pages` 取 |
| 混合模式没生效 | libvips 不认某个 blend 时会退化为正常叠加，不报错；换 `multiply` / `screen` / `overlay` 等常见值验证 |
| 曲线被拒 | `curves` 至少 2 个控制点 |
| 调完再裁，效果翻倍或消失 | 裁剪把影调烘焙进像素并清空状态，属预期；先导出再裁 |
| 会话为空或标签页不对 | 用 `list_bitmap_sessions` 核对会话，确定目标后调用 `select_bitmap_session`，再用 `list_bitmap_pages` 和 `select_bitmap_document` 定位标签页。保留归档状态，无需改指针文件。 |
| 改完画布上没变化 | 工作台靠 revision 刷新；写完调一次 `get_bitmap_state` 或 `wait_for_change` 确认 |
| 保存后标签页还有 `*` | 只存了别的标签页（默认存整个会话，传 `documentId` 只存一页）；或该层又改了内容产生新草稿 |
| 重启后新建的图层不见了 | 它是内存草稿（`draft: true`），没按 `Ctrl+S` 就没落盘——这是预期行为，先保存再用 |
| 矢量层点填充没反应 | 按 K 点击闭合图形或空白处，也可用 `update_vector_element` 设置 fill。容差填充才需先转位图 |

完整错误表见 [references/troubleshooting.md](references/troubleshooting.md)。

## 与生成服务器的分工

同一个插件里有两个 MCP server，产物落点不同，别混用：

| server | 工具 | 产物去向 |
| --- | --- | --- |
| `mskit-seedream-bitmap`（本技能） | `generate_bitmap`、`register_generated_images` 等 | 当前位图会话目录 `~/.mskit/seedream/<hash>/`，注册进 `images.json`，**出现在工作台标签页里** |
| `mskit-mcp-seedream` | `text_to_image` / `image_to_image` / `multi_image_fusion` / `sequential_generation` | 图片目录 `~/.mskit/images/<日期>/<工具>/`，**不进工作台** |

- 用户在工作台里改图 → 用 `generate_bitmap`，别再调 `text_to_image`（产物会落在工作台外面）。
- 用户只是要一张图、没有工作台上下文 → 用生成服务器，见技能 `mskit-seedream-image-generation`。
- 两者共用同一份 `ARK_API_KEY` / `ARK_BASE_URL` / `SEEDREAM_MODEL_ID` 配置；火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。使用 get_bitmap_image 取参考图，保留选区和尺寸。外部工具的真实结果用 register_generated_images 写回一次，失败后保留已有图片，不重复生成。内容审核拒绝不得绕过。
