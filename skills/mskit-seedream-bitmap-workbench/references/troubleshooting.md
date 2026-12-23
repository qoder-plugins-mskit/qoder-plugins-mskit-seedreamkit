# 故障排查

按「症状 → 原因 → 动作」查。先看症状表，需要细节再看后面的分节。

## 症状速查

| 症状 / 报错 | 原因 | 动作 |
| --- | --- | --- |
| `mode=single` 报错 | 目标是分层图标签页，没有成品单图 | 换 `mode:"merged"` |
| 「未知图层 / index 不存在」 | `index` 不属于当前标签页，或用了层内序号 | `list_bitmap_pages` 重新取全局 `index` |
| `mode=layer` 缺少 `layerIndex` | 该模式必须显式指定层 | 补 `layerIndex` |
| 单图页取 `layers` 只有一张 | 单图页本来就只有一层 | 正常，`single` 与 `layers` 等价 |
| `curves` 被拒绝 | 控制点少于 2 个 | 至少给 `[[0,0],[1,1]]` 这类两端点 |
| `scaleX/scaleY` 被拒绝 | 超出 0.01~20 | 值夹到范围内 |
| 混合模式「设置成功但没变化」 | libvips 不认该 blend 名时退化为正常叠加，不报错 | 换 `multiply` / `screen` / `overlay` / `soft-light` 验证；确认该层不是 `normal` 覆盖底层 |
| 裁完再调影调，效果翻倍或消失 | 裁剪把影调烘焙进像素并清空了 `adjustments` | 属预期。要保留就早于裁剪处理，或先导出 |
| 图层面板显示 `-6°` 但画面没转 | 视图状态已写入，前端未刷新 | `get_bitmap_state` 拿 `revision`，或 `wait_for_change{sinceRevision}` |
| 合并结果尺寸不是画布尺寸 | 画布尺寸由标签页决定，`merged` 按画布输出 | 先 `resize_canvas` 改画布 |
| 分层图像素错位 | 各层尺寸不一致，且被 `offsetX/offsetY` 之外的变换影响 | 用 `set_layer_transform` 对齐；`merged` 以画布左上角为原点 |
| 图层尺寸读成 `undefined` | 非 PNG（jpg/webp）在文件头里取不到尺寸 | 已由注册表兜底；仍为空就 `get_bitmap_image` 取一次真实尺寸 |
| 导入图片失败 | data URL 格式不对或超 8MB | `data:image/png;base64,…`；先压缩 |
| 导入「下载」目录里的图没反应 | 该目录没有图片、或图片超 8MB | 先 `import_bitmap_images { fromDownloads: 12 }` 看返回的 `downloadsDir` / `warnings`；裸文件名也会在下载目录里找 |
| 关掉的标签页想找回来 | 关闭只是归档，PNG 还在会话目录 | `close_bitmap_document { documentId, restore: true }` |
| 文字落笔后改不了内容 | 落笔即栅格化成像素，文字对象已释放 | 预期行为。`undo_layer_paint` 回退这一笔，或 `add_layer` 重开一层再打 |
| 字体换了但字形没变 | 开源字体没加载成功（离线 / CSP 拦截 / CDN 不可达） | 工具条右下角会写「回退系统字体」；联网重选一次，或改用系统字体 |
| 文字一半在画布外看不见 | 画布 clip 掉了超出部分 | 拖动文字框收回画布内，或用 `resize_canvas` 扩画布 |
| 描边/阴影不生效 | 描边粗细=0，或阴影开关没勾 | 描边要设 >0（颜色取背景色）；阴影勾上后模糊/偏移才有意义 |
| 「减去」运算后文字变成洞 | 布尔运算选的是 `destination-out` | 改回「合并」再落笔；已落笔可 `undo_layer_paint` |
| 新建的图层重启后没了 | 矢量层默认是内存草稿（`draft: true`），没保存就不落盘 | 预期行为。`save_bitmap_documents` 或界面 `Ctrl+S` |
| 标签页一直有 `*` | 该页还有 `draft` 图层；保存后又改过内容会再出现 | `get_bitmap_state` 看哪层 `draft:true`，再 `save_bitmap_documents` |
| 矢量层写 `write_layer_pixels` 报错 | 格式不匹配：矢量层只收 SVG | 用 `write_layer_svg`；或先 `rasterize_layer` 转位图 |
| 矢量层按像素容差填充 / 裁剪被拒 | 这些是纯像素操作 | 先 `rasterize_layer`（原 `.svg` 保留），再操作 |
| 保存报「SVG 无法解析」 | 提交的 SVG 不合法（属性没闭合 / 非法字符） | 修 `write_layer_svg` 的入参；坏内容不会写入磁盘 |
| 合并报「只有 N 个图层，没有可合并的内容」 | 只剩 1 层，压平没意义 | 单层要转位图用 `rasterize_layer`；要多层就先 `add_layer` |
| 合并后图层/撤销都没了 | 压平是破坏性的：原图层归档、草稿丢弃、历史清空 | 这是设计如此；会话目录里的旧 PNG / SVG 仍在，可用 `add_layer{source:"duplicate"}` 或重新导入找回 |
| 合并后标签页换位置 / 改名 | 不该发生：`doc_name` / `doc_order` 会沿用原名与原位 | 若真换了，检查 `images.json` 里新条目是否带 `doc_name` / `doc_order` |

## 写盘操作的恢复路径

写盘工具（`generate_bitmap`、`replace_layer_image`、`import_bitmap_images`、`merge_layers_to_single`、`crop_canvas`、`resize_canvas(syncLayers)`）**不在撤销历史里**。`undo_bitmap_edit` 只回滚视图编辑，对它们无效；其中 `merge_layers_to_single` 还会**主动清空**撤销 / 重做历史（历史里的快照指向已归档图层，留着只会把空图层撤销回来）。

需要回退时的实际手段：

1. `replace_layer_image` 返回的 `previous_file_name` —— 旧文件仍在会话目录里，可再 `replace_layer_image{sourcePath:"<会话目录>/<previous_file_name>"}` 换回来。
2. 会话目录 `~/.mskit/seedream/<sessionHash>/` 下未被删除的历史 PNG（裁剪与替换都写新文件，旧文件保留）。
3. 已合并或已裁剪的像素**无法还原**——操作前先 `get_bitmap_image{mode:"merged"}` 留一份参考，或让用户在工作台里导出。

所以写盘前先明确告知用户：这一步改文件、不能用撤销回退。

## 图层索引与标签页

- `index` 全局面标，跨标签页连续，**不是层内序号**。
- 切换标签页后 `documentId` 变，但 `index` 不变；不要用「第 0 层」「第 1 层」这种说法定位。
- `list_bitmap_pages` 的 `layers[].documentId` 正好把层反查回标签页，跨页操作时先用它确认归属。

## 渲染与合成不一致

设计上前后端共用同一套算法：单通道 LUT（色阶 → 曲线 → 伽马 → 亮度 → 对比度 → 反相）+ HSV 饱和度/色相，前端 Konva 自定义滤镜、服务端 sharp raw 逐像素。若出现不一致：

1. 确认调的是同一层（`index` 对得上）。
2. 确认没有在调整之后做过裁剪 / `syncLayers`（那会烘焙并清空状态）。
3. 混合模式在 sharp 侧是 `composite({blend})`，`color-dodge` / `color-burn` 会映射成 libvips 的 `colour-*`；映射失败会退化为正常叠加而不报错 —— 这类「看起来没生效」优先怀疑它。

## 生成相关错误

401 / 402 / 403 / 413 / 429、`InvalidEndpointOrModel.NotFound`、`ModelNotOpen` 等属于生成服务器与配置层的问题，按技能 `mskit-seedream-image-generation` 的故障排查处理，不要在位图工作台里找配置入口 —— 两个 server 共用同一份 `~/.mskit/.env`。

## 会话定位

会话目录 = `~/.mskit/seedream/<sha256(sessionId)>/`。定位优先级：

1. 工具参数的 `sessionHash`
2. `QODER_SESSION_ID` / `SEEDREAM_SESSION_ID` 环境变量（走 sha256 派生）
3. `~/.mskit/seedream/current-session.json`
4. 最新修改的会话目录

`list_bitmap_sessions` 可列出全部含 `images.json` 的会话与图片数；`select_bitmap_session` 切换当前会话。工具返回的 `sessionHash` 一定是实际生效的那个，跨会话操作时以它为准，不要复述用户口头的 hash。
| 生图回执里看不到图 | 预期行为：回执只有文档模型结构 + 落盘字节数，像素不随回执返回 | 要看图调 `get_bitmap_image`；要看界面调 `get_bitmap_state` |
| 生图报「图层文件字节数不一致 / 尺寸读不出来」 | 落盘被外部打断（磁盘满、文件被删改），校验没通过 | 重跑一次生成；确认 `~/.mskit/seedream/<hash>/` 可写、磁盘有余量 |
| `replaceIndex` 报「不存在或已归档」 | 指定的 index 已被删除/合并归档 | 用 `list_bitmap_pages` 重新拿当前可见层的 index；确实想新建就别传 `replaceIndex` |
| 换了图想退回原图 | 替换是另存新文件，旧文件名留在 `previous_file_name` | 按 `previous_file_name` 把该层指回旧文件（`replace_layer_image` 或直接改注册表后 `get_bitmap_state`） |
| 「改这个矩形」被整层重写、其他图形丢了 | 用了 `write_layer_svg` 替换整份 SVG | 改成元素级：`list_vector_elements` 拿 `elementId` 再 `update_vector_element`；界面用 `A` 箭头点选，提示词会自动带上目标元素 |
| `update_vector_element` 报「不支持改 points」 | 字段与元素类型不匹配（`points` 只属于 `path`） | 按类型选字段：rect 用 x/y/width/height，ellipse 用 cx/cy/rx/ry，path 用 points，line 用 x1/y1/x2/y2 |
| 元素工具报「SVG 里没有元素模型」 | 这层是外部导入的 SVG，不是工作台生成的矢量层 | `write_layer_svg` 整体替换，或先 `rasterize_layer` 转位图 |
| 元素工具报「还有没元素快照的文字」 | 文字元素缺少排版快照（旧数据） | 在界面里打开这层保存一次（`Ctrl+S`）让它补上快照，再做元素级编辑 |
| 箭头点不中图形 | 只对**可见且未锁定**的矢量层生效；或点在了空白处 | 看图层面板的眼睛/锁；填充图形按内部判定、描边图形要贴着边线点 |
