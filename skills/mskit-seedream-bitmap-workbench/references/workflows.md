# 端到端流程

每个流程给出可直接照抄的调用序列。`sessionHash` 可省略（默认当前会话），`documentId` 可省略（默认当前标签页），下面省略不写。

---

## 1. 局部重绘：只改一层

**适用**：用户框了选区说「把这块的猫换成狗」，或「只改这个图层」。

```json
// ① 看清结构
list_bitmap_pages {}
// → pages: [{ id, tabLabel:"B", kind:"stack", layerIndexes:[6,7,8] }]
//   layers: [{ index:7, path:"…/layer-2.png", width, height, offsetX, offsetY }]

// ② 只取这一层当参考
get_bitmap_image { documentId:"B-id", mode:"layer", layerIndex:7 }

// ③ 生成并直接替换这一层
generate_bitmap {
  tool:"image_to_image",
  prompt:"把画面中央的猫换成一只橘猫，光影与周围保持一致",
  referenceIndexes:[7],
  resultKind:"single",
  replaceIndex:7,
  region:{ type:"rect", x:120, y:80, width:300, height:240, bbox:{…} }
}

// ④ 校验：图层数、标签页分组都没变
get_bitmap_state {}
```

**注意**
- `resultKind:"single"` + `replaceIndex` 是「原地改一层」的组合，不会新增标签页。
- 这一步写盘且不可撤销。用户若可能反悔，改走「先生成到新标签页 → 满意后 `replace_layer_image`」。
- `region` 用宿主给的画布内部坐标原样传，不要按 `offsetX` 自己平移。

---

## 2. 整体重画：保留原图

**适用**：「照着这张再画一版」「换个风格重画」。

```json
get_bitmap_image { mode:"merged" }                       // 分层页先合成当前样子
generate_bitmap {
  tool:"image_to_image",
  prompt:"保持构图与配色，改成厚涂油画质感",
  referenceIndexes:[<merged 对应的层，或省略改为纯文本>],
  resultKind:"single"
}
```

**注意**
- `mode:"merged"` 产物是 `ref-merge-*.png`，**不注册进 `images.json`**，所以不会多出标签页。
- 不带 `referenceIndexes` 就是纯文本生图；带则用参考图。
- `resultKind:"sequence"` 时每张结果各占一个标签页，`layer-stack` 时一组 PNG 在一个标签页里叠加。

---

## 3. 拆层 → 逐层调 → 合并

```json
// ① 拆图（一张图变成 1 底图 + N 透明层，同一个标签页）
generate_bitmap { tool:"image_to_image", prompt:"…", resultKind:"layer-stack", layer_decomposition:true }

// ② 逐层看，确认哪层是哪层
get_bitmap_image { mode:"layers" }

// ③ 调整（非破坏，随时可 undo）
set_layer_transform { index:9, rotation:-6, scaleX:0.92, scaleY:0.92 }
set_layer_blend     { index:10, mode:"screen" }
set_layer_adjustments { index:9, adjustments:{ brightness:0.15, saturation:0.2 } }

// ④ 确认合成结果
get_bitmap_image { mode:"merged" }

// ⑤ 满意后压成单图（原地压平：原图层归档、标签页只剩这一张，不可撤回——先跟用户确认）
merge_layers_to_single { documentId:"B-id", name:"B-合成" }
```

**注意**
- 没有「新增图层 / 删除图层」工具。想少一层就调整透明度或隐藏，或重新拆一次。
- 合并是**原地压平**：原图层条目归档、标签页只剩合并后的那张位图，草稿与撤销历史一起清空。不可修改、不可撤回，调之前必须让用户明确同意。想保留可编辑的分层版本，就先用 `add_layer{source:"duplicate"}` 复制一份，或干脆不合并、直接 `get_bitmap_image{mode:"merged"}` 取合成分辨率当参考。

---

## 4. 跨标签页取参考

**适用**：「用 A 图这个角色，画进 B 图的场景」。

```json
list_bitmap_pages {}                                  // 找到 A 与 B 的 documentId 与层 index
get_bitmap_image { documentId:"A-id", mode:"merged" }  // A 的成品（路径可直接当参考图）
get_bitmap_image { documentId:"B-id", mode:"merged" }  // B 的成品
generate_bitmap {
  tool:"multi_image_fusion",
  prompt:"图1 的角色放进图2 的场景，视角与光源跟随图2",
  referenceIndexes:[<A 的层 index>, <B 的层 index>],
  resultKind:"single"
}
```

**注意**
- `referenceIndexes` 是**图层 index**，不是 `documentId`；最多 10 个。
- 多图融合用「图1 / 图2」指代输入顺序，提示词里按这个编号写。

---

## 5. 裁切 / 改尺寸

**顺序很重要**：先确认调整（影调/变换）是否满意 → 需要保留就先导出 → 再裁。

```json
// 只改画布，图层像素不动（超出部分只是不显示）
resize_canvas { documentId:"B-id", width:1024, height:1024 }

// 画布连图层一起等比缩放（真改像素）
resize_canvas { documentId:"B-id", width:1024, height:1024, syncLayers:true }

// 裁剪：画布与所有图层同步裁到该矩形
crop_canvas { documentId:"B-id", x:120, y:60, width:800, height:800 }
```

**注意**
- `crop_canvas` 与 `resize_canvas(syncLayers:true)` 会把 `transforms` / `adjustments` 烘焙进像素后清空（返回 `bakedEffects: true`），`blends` 保留。
- 烘焙后再调影调 = 在新像素上重新开始，不是叠加在旧参数上。
- 坐标是画布内部坐标，左下角不参与；`width`/`height` 至少 1。

---

## 6. 外部素材替换一层

**适用**：用户直接给了一张图（或给了本地路径），只想换掉某一层，不需要生成。

```json
list_bitmap_pages {}                                   // 确认目标层 index 与当前尺寸
replace_layer_image { index:7, sourcePath:"D:/assets/new-layer.png" }
// 或直接给 data URL
replace_layer_image { index:7, dataUrl:"data:image/png;base64,…" }
```

**注意**
- 支持 PNG / JPEG / WebP / GIF / BMP，服务端用 sharp 嗅探真实格式，不依赖扩展名。
- `index`、图层数量、`group_id` / `group_kind` / `group_index` 全不变，所以分层图不会退化成多张单图。
- 旧文件保留，文件名记进 `previous_file_name` —— 这是唯一还能找回原图的线索。
- 新图尺寸与层尺寸不同时，工作台按新图尺寸显示；需要对齐就先 `set_layer_transform` 摆位。

---

## 7. 批量调色（多层同参数）

```json
list_bitmap_pages {}                       // 拿到该页所有 layerIndexes
// 对每一层依次调用，不要并发猜测 index
set_layer_adjustments { index:6, adjustments:{ contrast:0.1, saturation:-0.15 } }
set_layer_adjustments { index:7, adjustments:{ contrast:0.1, saturation:-0.15 } }
set_layer_adjustments { index:8, adjustments:{ contrast:0.1, saturation:-0.15 } }
get_bitmap_image { mode:"merged" }         // 一次合成结果确认
```

**注意**
- 字段是**增量合并**：只传要改的键，未传的保持原值。`adjustments:null` 才是清除。
- 全部改完看一张 `merged` 就够，不必每层都取图。

---

## 8. 在图上加字（文字工具 + 字体库）

**适用**：标题、海报文案、标注。「加字」是**界面工具**，不是生图任务——模型生成的文字经常是糊的，别用 `generate_bitmap` 去做排版。

**推荐顺序**

1. 单独开一层放文字，方便整体挪动/删除/重来：

```json
add_layer { documentId:"B-id", name:"标题文字" }
```

2. 让用户在工作台里操作（这几步只有界面能做）：
   - 按 `T` 或点工具轨的「文字」→ 画布上点一下得到文字框（打开工具时会预置一个）
   - 内容框里输入，`Enter` 换行；`Ctrl+B / Ctrl+I / Ctrl+U` 切粗体 / 斜体 / 下划线
   - 选字体：系统字体（黑体/宋体/楷体/圆体/等宽，免联网）或开源字体（思源黑体、思源宋体、霞鹜文楷、站酷快乐体、站酷小薇、马善政毛笔楷书、Inter、JetBrains Mono、Bebas Neue，SIL OFL 1.1 可商用，首次选择需联网下载）
   - 调字号 / 字重 / 对齐 / 字距 / 行高 / 描边（颜色=背景色）/ 阴影（颜色+模糊+偏移）/ 不透明度 / 旋转
   - 拖文字框移动位置；再点空白处可加第二段字（同一图层里可以摆多段）
   - `Ctrl+Enter` 或「落笔」写进图层

3. 落笔后校验合成结果：

```json
get_bitmap_state {}                      // 图层数与尺寸没变
get_bitmap_image { mode:"merged" }       // 看最终叠出来的样子
```

**注意**
- 落笔走 `write_layer_pixels`：文字按**图层分辨率**栅格化，之后就是像素——想改字就 `undo_layer_paint` 回退，或重新开一层再打一遍。要留底稿先 `add_layer { source:"duplicate" }`。
- 「运算」选**减去**会把字从该层挖空（`destination-out`），适合做镂空标题；选「交叉」只保留字与原有像素重叠的部分。
- 字体加载失败（离线 / CSP 拦截）时工具条会显示「回退系统字体」，画面用系统字排——这时告诉用户「联网后可换回原字体重排」，不要解释成 bug。
- 文字框是**视图内的临时对象**，切标签页时未落笔的文字会自动落笔（避免写错页），刷新后只剩像素。

---

## 9. 新建矢量层 → 落笔 → 保存（`.svg`）

**适用**：用户说「加一层画个框 / 做标注 / 加几个字」，或关心「存成什么格式」。

新建图层默认是**矢量（SVG）**：几何以元素形式存在进程内存里，标签页显示 `*`，`Ctrl+S` 才落成 `.svg`。

**推荐顺序**

1. 开一层：

```json
add_layer { documentId:"B-id", name:"标注", mode:"vector" }
```

返回里 `format:"svg"`、`draft:true`、`fileName:"layer-xxxx-标注.svg"` —— 此时磁盘上**还没有**这个文件。

2. 界面操作（只有界面能做）：

| 工具 | 落到 SVG 里是什么 |
| --- | --- |
| 画笔 `B` | `<path d="M… L…" stroke stroke-width stroke-linecap="round">` |
| 图形 `U` | `<rect>` / `<ellipse>` / `<line>`（填充=前景色、边框=背景色） |
| 渐变 `G` | `<linearGradient>` / `<radialGradient>` + 铺满整层的 `<rect>` |
| 文字 `T` | `<text>`（字体/字号/字重/斜体/字距/描边/阴影/旋转/不透明度都在） |

3. 保存（两种写法等价）：

```json
save_bitmap_documents {}
```
或界面上按 `Ctrl/Cmd+S`。返回 `saved.saved[]` 列出写了哪些文件；`*` 消失，`draft` 清空。

4. 需要像素操作时再转位图：

```json
rasterize_layer { index: <层> }
```

之后填充、布尔运算（减去/交叉/异或）、`crop_canvas`、`resize_canvas{syncLayers:true}` 都能用。原 `.svg` 留在会话目录。

**边界**

- **SVG 填色**可直接修改图形的 fill。空白处用 K 添加底色矩形，容差填充需先转位图。
- **布尔运算只支持合并**：矢量层是元素累加，减去/交叉/异或要作用在像素上。
- **保存前会校验**：`save_bitmap_documents` 先用 librsvg 解析每份 SVG，解析失败直接报错、不写坏文件。
- **没保存就重启 = 丢**：`draft` 图层只活在内存里，重启进程后标签页与图层一起消失。要留住必须先保存。
- **参考图自动转 PNG**：把矢量层喂给模型时 `get_bitmap_image` 会先栅格化，返回 `mime:"image/png"`，`sourceFileName` 保留 `.svg` 原名。

## 10. 改矢量图层里的某一个图形（元素级，不整层重写）

**触发**：用户说「这个矩形改成蓝的」「把那行字往左挪一点」「删掉那个圈」，或在界面上用箭头（`A`）点选了一个图形后提要求。

```
list_vector_elements { index }                      → 拿 elementId / 类型 / bbox / 文字内容
update_vector_element { index, elementId, fill:"#3B82F6" }
move_vector_element   { index, elementId, dx:-12, dy:0 }
delete_vector_element { index, elementId }
save_bitmap_documents                               → 落成 .svg（不保存就只是内存草稿，标签页带 *）
```

要点：

- **先 list 再改**。`elementId` 是稳定标识（`e0`/`e1`…），不要凭 bbox 猜；列表里的 `bbox` 已经含 `tx/ty` 位移。
- 字段必须与类型匹配，写错会明确报错而不是静默忽略：`rect` → `x/y/width/height`，`ellipse` → `cx/cy/rx/ry`，`line` → `x1/y1/x2/y2`，`path` → `points/stroke/strokeWidth`，`gradient` → `from/to/kind/r`。
- 文字元素只能改 `fill` / `stroke` / `strokeWidth` / `opacity`；改字号、字体、文案会重排版，**回界面用文字工具（`T`）**。
- 只改一个图形时不要用 `write_layer_svg`——那会把整层换掉，其他图形容易丢。
- 界面上按 `A` 切箭头：点图形选中（琥珀虚线框），拖动移动、方向键微移、`Del` 删除；选中后写要求，提示词里会带 `index + elementId + 类型 + bbox`，并显式要求「只改这一个元素」。
- 所有元素级写操作都只动内存草稿：要留住先 `save_bitmap_documents`；改错了用 `undo_layer_paint` 回退。
