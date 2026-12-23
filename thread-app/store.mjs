import {workspace} from "./workspace.mjs";
/**
 * 位图工作台数据层：读取 ~/.mskit/seedream/<sessionHash>/images.json 与图片文件。
 * 会话 hash 规则与 seedream Node 版一致：sha256(sessionId)。
 * 图层顺序、可见/锁定/透明度/画布内位置等视图状态仅存在本进程内存（浏览工具，不污染 images.json）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  parseVectorModel, vectorSvgText, describeElement, elementBBox, findElement,
  elementIndex, missingSnapshots, makeElement, updateElement, moveElement, removeElement,
  booleanCombine, scaleElementGeometry, rotateElement, elementCenter, nextElementId,
} from "./vector.mjs";

const DATA_DIR = ".mskit";
const ROOT_DIR = "seedream";
const REGISTRY = "images.json";

export function hashSession(sessionId) {
  return createHash("sha256").update(String(sessionId || ""), "utf8").digest("hex");
}

function dataRoot() {
  const configured = process.env.SEEDREAM_DATA_ROOT;
  if (configured && configured.trim()) {
    const raw = configured.trim();
    return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(process.cwd(), raw);
  }
  return path.resolve(os.homedir());
}

export function seedreamRoot() {
  return workspace()?.root ?? path.join(dataRoot(), DATA_DIR, ROOT_DIR);
}

const HASH_RE = /^[a-f0-9]{64}$/i;
const PLACEHOLDER_RE = /^\$\{[^{}]+\}$/;

function sessionIdFromEnv() {
  const sid = process.env.QODER_SESSION_ID || process.env.SEEDREAM_SESSION_ID;
  if (!sid || !sid.trim() || PLACEHOLDER_RE.test(sid.trim())) return null;
  return sid.trim();
}

function workbenchPointerPath() {
  return path.join(seedreamRoot(), "workbench-session.json");
}

/** 工作台当前查看的会话：写入共享指针，让助手界面与其他工作台进程看到同一选择。 */
export function setWorkbenchSessionHash(hash) {
  if (!HASH_RE.test(String(hash || "").trim())) throw new Error("无效的 sessionHash");
  writeFileAtomic(workbenchPointerPath(), JSON.stringify({
    sessionId: sessionIdFromEnv(),
    sessionHash: String(hash).trim().toLowerCase(),
    updatedAt: new Date().toISOString(),
  }, null, 2));
}

function selectedWorkbenchHash() {
  try {
    const p = JSON.parse(fs.readFileSync(workbenchPointerPath(), "utf8"));
    // 指针只在同一个 Qoder 会话内生效，避免旧会话的选择污染新会话。
    const sid = sessionIdFromEnv();
    if (sid && p?.sessionId !== sid) return null;
    if (typeof p.sessionHash !== "string" || !HASH_RE.test(p.sessionHash.trim())) return null;
    const h = p.sessionHash.trim().toLowerCase();
    return fs.existsSync(path.join(seedreamRoot(), h, REGISTRY)) ? h : null;
  } catch { return null; }
}

/** 当前会话 hash：显式入参 > 工作台共享选择 > QODER_SESSION_ID > current-session.json > 最新目录。 */
export function resolveSessionHash(explicit) {
  const w=workspace();
  if(w){
    if(explicit && explicit!==w.id)throw Error("项目目录已切换，请刷新工作台");
    return w.id;
  }
  if (typeof explicit === "string" && HASH_RE.test(explicit.trim())) return explicit.trim().toLowerCase();
  const selected = selectedWorkbenchHash();
  if (selected) return selected;
  const sid = sessionIdFromEnv();
  if (sid) return hashSession(sid);
  const root = seedreamRoot();
  let fallback = null;
  const populated = h => {
    try { return JSON.parse(fs.readFileSync(path.join(root, h, REGISTRY), "utf8")).images.some(i => i && !i.archived); }
    catch { return false; }
  };
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(root, "current-session.json"), "utf8"));
    if (typeof cur.sessionHash === "string" && /^[a-f0-9]{64}$/i.test(cur.sessionHash)) {
      fallback = cur.sessionHash.toLowerCase();
      if (populated(fallback)) return fallback;
    }
  } catch { /* 无指针则回退扫描 */ }
  try {
    const dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-f0-9]{64}$/i.test(d.name))
      .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(root, d.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return dirs.find(d => populated(d.name))?.name || fallback || dirs[0]?.name || null;
  } catch { /* 无目录 */ }
  return null;
}

function sessionStamp(stat) {
  return [stat.dev,stat.ino,stat.birthtimeMs,stat.mtimeMs].join(":");
}

// Only remove the exact directory shown in the workbench. Never follow a folder binding.
export function deleteSession(hash, stamp) {
  if (workspace() || typeof hash !== "string" || !HASH_RE.test(hash))
    throw Error("只能删除会话列表中的项目");
  const root = path.join(dataRoot(), DATA_DIR, ROOT_DIR);
  const dir = path.join(root, hash);
  for (const p of [path.dirname(root),root,dir]) {
    const stat = fs.lstatSync(p);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("不能删除链接或非会话目录");
    if (p === dir && sessionStamp(stat) !== stamp) throw Error("会话目录已变化，请刷新列表后重新确认");
  }
  fs.rmSync(dir, { recursive:true });
  resetFolderState(hash);
  for (const file of ["current-session.json","workbench-session.json"]) {
    const pointer=path.join(root,file);
    try {
      if (fs.lstatSync(pointer).isFile() && JSON.parse(fs.readFileSync(pointer,"utf8")).sessionHash === hash)
        fs.unlinkSync(pointer);
    } catch { /* 指针可能不存在或已失效 */ }
  }
}

export function listSessions() {
  if(workspace())return {sessions:[],current:workspace().id};
  const root = seedreamRoot();
  const current = resolveSessionHash();
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-f0-9]{64}$/i.test(d.name))
      .map((d) => {
        const dir = path.join(root, d.name);
        let count = 0;
        try {
          const reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
          count = Array.isArray(reg.images) ? reg.images.length : 0;
        } catch { /* 无注册表 */ }
        const stat=fs.lstatSync(dir);
        return { hash: d.name, imageCount: count, mtime: stat.mtimeMs, current: d.name === current,
          directory:dir, stamp:sessionStamp(stat) };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch { /* 根目录不存在 */ }
  return { current, sessions: dirs };
}

const MIME_BY_EXT = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
  ".avif": "image/avif", ".heic": "image/heic", ".heif": "image/heif",
};

/** 读取会话内图片为 data URI；单张上限 12MB 以内联进 MCP 消息。 */
const MAX_INLINE_BYTES = 12 * 1024 * 1024;

// 24 KiB is divisible by three, so successive base64 chunks concatenate directly.
export function bitmapChunk({ sessionHash, index, offset = 0, stamp, original = false, brushBase = false }) {
  const { dir, reg } = readRegistry(sessionHash);
  const img = reg?.images?.[index];
  if (!Number.isSafeInteger(index) || index < 0 || !img || img.archived || (!original && img.format === "svg"))
    throw new Error("无效的位图图层");
  const file = path.basename(String(img.file_name || img.relative_path || ""));
  const archived=brushBase||original;
  if(archived && (!/^[0-9a-f]{64}$/.test(stamp) || stamp!==img.effects?.[brushBase?"brushBase":"original"]?.asset)) throw Error("底图或智能对象原件不可用");
  const fd = fs.openSync(archived ? path.join(path.dirname(seedreamRoot()),"seedream-projects","objects",stamp) : path.join(dir, file), "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!archived && stamp !== pixelStamp(stat)) throw new Error("图片已更新，请刷新");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= stat.size || offset % 24576)
      throw new Error("无效的分块位置");
    const buf = Buffer.alloc(Math.min(24576, stat.size - offset));
    if (fs.readSync(fd, buf, 0, buf.length, offset) !== buf.length) throw new Error("图片读取不完整");
    const next = offset + buf.length;
    return { data: buf.toString("base64"), next: next < stat.size ? next : null };
  } finally { fs.closeSync(fd); }
}
function pixelStamp(stat) { return [stat.size, stat.mtimeMs, stat.ctimeMs].join(":"); }

export function readSessionState(sessionHash, viewState, options = {}) {
  // inline=false 用于只需要图层元数据（标签页列表 / 参考图路径）的场景，避免把 base64 读进内存。
  const inline = options.inline !== false;
  const hash = resolveSessionHash(sessionHash);
  if (!hash) return emptyState();
  const dir = path.join(seedreamRoot(), hash);
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8")); }
  catch { return { ...emptyState(), sessionHash: hash }; }

  const entries = Array.isArray(reg.images) ? reg.images : [];
  restoreProjectLayout(viewState,entries);
  const savedOrder = viewState?.order;
  const indexed = entries.map((img, i) => ({ img, i }));
  if (Array.isArray(savedOrder)) {
    indexed.sort((a, b) => {
      const pa = savedOrder.indexOf(a.i), pb = savedOrder.indexOf(b.i);
      return (pa < 0 ? a.i : pa) - (pb < 0 ? b.i : pb);
    });
  }

  const layers = [];
  const warnings = [];
  const drafts = draftFor(hash);
  for (const { img, i } of indexed) {
    // 合并成单图后，原始层被归档：保留文件与条目但不参与图层/标签构建。
    if (img.archived === true) continue;
    const fileName = path.basename(String(img.file_name || img.relative_path || ""));
    if (!fileName) continue;
    const file = path.join(dir, fileName);
    const format = img.format === "svg" ? "svg" : "png";
    let src = null, stamp = null;
    let width = null, height = null;
    let svg = null;
    try {
      if (format === "svg") {
        // 矢量层：内容先取内存草稿，其次读 .svg 文件；两者都没有说明草稿随进程消失了。
        svg = (img.draft === true ? drafts?.get(i) : null) || null;
        if (!svg && img.draft && img.saved_draft && /^[a-f0-9]{64}$/.test(img.saved_draft)) {
          try {
            svg=fs.readFileSync(path.join(path.dirname(seedreamRoot()),"seedream-projects","objects",img.saved_draft),"utf8");
            draftFor(hash,true).set(i,svg);
          } catch { /* Try the ordinary SVG file next. */ }
        }
        if (!svg) { try { svg = fs.readFileSync(file, "utf8"); } catch { svg = null; } }
        if (img.draft === true && !svg) continue;
        const dim = svg ? svgSize(svg) : null;
        width = dim?.width || Number(img.width) || null;
        height = dim?.height || Number(img.height) || null;
        if (inline && svg) src = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
      } else if (!inline) {
        // 只读文件头解析 PNG 尺寸，不内联图片。
        const fd = fs.openSync(file, "r");
        try {
          const stat = fs.fstatSync(fd);
          if (stat.size) stamp = pixelStamp(stat);
          const head = Buffer.alloc(64);
          const n = fs.readSync(fd, head, 0, 64, 0);
          const dim = pngSize(head.subarray(0, n));
          if (dim) { width = dim.width; height = dim.height; }
        } finally { fs.closeSync(fd); }
      } else {
        const size = fs.statSync(file).size;
        if (size > MAX_INLINE_BYTES) {
          warnings.push(`${fileName} 超过 ${Math.round(MAX_INLINE_BYTES / 1024 / 1024)}MB，未内联`);
        } else {
          const buf = fs.readFileSync(file);
          const mime = MIME_BY_EXT[path.extname(fileName).toLowerCase()] || "image/png";
          src = `data:${mime};base64,${buf.toString("base64")}`;
          const dim = pngSize(buf);
          if (dim) { width = dim.width; height = dim.height; }
        }
      }
    } catch { warnings.push(`${fileName} 读取失败`); }
    // 非 PNG（jpg/webp）无法从文件头取尺寸时，用注册表里记录的宽高兜底。
    if (!width && Number(img.width) > 0) width = Number(img.width);
    if (!height && Number(img.height) > 0) height = Number(img.height);
    layers.push({
      // index 是 images.json 中的原始下标，作为视图状态与工具的稳定标识（重排不影响）。
      index: i,
      id: String(img.id || `layer-${i}`),
      name: fileName.replace(/\.[^.]+$/, ""),
      fileName,
      format,
      draft: img.draft === true,
      // SVG 文本本身很小（几 KB），非内联时也带上：栅格化 / 合成都要用，缺了就得回头读文件
      svg,
      tool: img.tool || "seedream",
      prompt: img.prompt || null,
      mime: MIME_BY_EXT[path.extname(fileName).toLowerCase()] || "image/png",
      size: img.size || 0,
      createdAt: img.created_at || null,
      src, stamp, width, height, effects:img.effects||null,
      groupId: img.group_id || null,
      groupKind: img.group_kind || null,
      groupIndex: typeof img.group_index === "number" ? img.group_index : i,
      // 压平后的单图要沿用原标签页的名字与位置，否则会变成一个新的标签页掉到最右边。
      docName: img.doc_name || null,
      docOrder: Number.isFinite(img.doc_order) ? Number(img.doc_order) : null,
      visible: viewState?.hidden?.includes(i) ? false : true,
      locked: !!viewState?.locked?.includes(i),
      opacity: typeof viewState?.opacity?.[i] === "number" ? viewState.opacity[i] : 1,
      // 图层在固定画布内的位置偏移；画布外的部分由前端裁剪，不显示。
      offsetX: Number(viewState?.offsets?.[i]?.x) || 0,
      offsetY: Number(viewState?.offsets?.[i]?.y) || 0,
      // 非破坏性变换与影调：只存视图状态，合并/取参考图时按同参数合成。
      rotation: Number(viewState?.transforms?.[i]?.rotation) || 0,
      scaleX: Number(viewState?.transforms?.[i]?.scaleX) > 0 ? Number(viewState.transforms[i].scaleX) : 1,
      scaleY: Number(viewState?.transforms?.[i]?.scaleY) > 0 ? Number(viewState.transforms[i].scaleY) : 1,
      blend: viewState?.blends?.[i] || "normal",
      adjustments: viewState?.adjustments?.[i] || null,
    });
  }
  const documents = buildDocuments(layers, viewState);
  // Apply display names after grouping so renaming a layer never renames the tab.
  for (const l of layers) l.name = entries[l.index].layer_name || l.name;
  // Old sessions need no migration. The first structural edit carries the original identity forward.
  for (const doc of documents) {
    doc.projectId = reg.images[doc.layerIndexes[0]].project_id || doc.id;
    const meta = reg.projects?.[doc.projectId];
    if (meta?.name) doc.name = meta.name;
    if (meta?.libraryKey) doc.libraryKey = meta.libraryKey;
    if (Number.isFinite(meta?.order)) doc.order = meta.order;
  }
  documents.sort((a,b) => a.order - b.order);
  documents.forEach((d,i) => { d.tabLabel = i < 26 ? String.fromCharCode(65+i) : String(i+1); });
  const closed = new Map();
  for (const img of entries) {
    if (!img.archived || !img.archived_doc || img.archived_reason !== "tab-closed" || img.files_deleted) continue;
    const id = img.archived_doc, projectId = img.project_id || id;
    if (!closed.has(id)) closed.set(id, { id, projectId, name: reg.projects?.[projectId]?.name || img.doc_name || img.file_name, layerCount: 0 });
    closed.get(id).layerCount++;
  }
  const activeDocumentId = pickActiveDocument(documents, viewState?.activeDocumentId ||
    documents.find(d => d.projectId === reg.activeProjectId)?.id);
  const current = documents.find(d => d.id === activeDocumentId);
  // 「未保存」= 该标签页里还有只在内存里的矢量图层（标签页上显示 *）。
  const draftSet = new Set(layers.filter((l) => l.draft).map((l) => l.index));
  for (const doc of documents) doc.unsaved = doc.layerIndexes.some((i) => draftSet.has(i));
  // 画布尺寸可被 resize_canvas 覆盖：只改画布，不改图层本身尺寸。
  const canvasSizes = viewState?.canvasSizes || {};
  for (const doc of documents) {
    const ov = canvasSizes[doc.id] || reg.projects?.[doc.projectId]?.canvas;
    if (ov && Number(ov.width) > 0 && Number(ov.height) > 0) {
      doc.width = Number(ov.width);
      doc.height = Number(ov.height);
      doc.canvasOverridden = true;
    }
  }
  if (documents.length > 26) warnings.push("标签页超过 26 个，A-Z 标签不足：超出部分使用数字标签");
  return {
    sessionHash: hash,
    sessionId: reg.sessionId || null,
    registryPath: path.join(dir, REGISTRY),
    directory: dir.replace(/\\/g, "/"),
    layers,
    documents,
    activeDocumentId, activeProjectId: current?.projectId || null, archivedDocuments: [...closed.values()],
    warnings,
    view: viewState?.view || { panX: 0, panY: 0, zoom: 1 },
    selected: current?.layerIndexes.includes(viewState?.selected) ? viewState.selected : null,
    selection: viewState?.selection ?? null,
  };
}

/**
 * 只读「文档模型」：走 images.json + 视图状态算出标签页/图层结构，但不内联像素
 * （inline:false 只读文件头拿尺寸）。生成流程落盘并写完 JSON 后调它，
 * 确认模型真的建出来了，再把结构摘要回给上层。
 */
export function readDocumentModel(sessionHash) {
  return readSessionState(sessionHash, getView(sessionHash), { inline: false });
}

/** 文档模型摘要：只留结构（标签页 → 图层 index），给生成回执 / 日志用，不带像素。 */
export function documentModelSummary(state) {
  return {
    totalDocuments: state.documents.length,
    totalLayers: state.layers.length,
    activeDocumentId: state.activeDocumentId,
    documents: state.documents.map((d) => ({
      id: d.id,
      tabLabel: d.tabLabel,
      name: d.name,
      kind: d.kind,
      groupKind: d.groupKind || null,
      layerCount: d.layerCount,
      layerIndexes: d.layerIndexes,
      unsaved: d.unsaved === true,
    })),
  };
}

/**
 * 把扁平图层组织成标签页（documents）：
 *  - layer-stack（图层拆分）：同一次生成的多个 PNG 是同一张图的层 → 1 个标签页，按 group_index 顺序叠加
 *  - sequence（组图 / 并行候选）：每张都是独立成品 → 每张图 1 个标签页
 *  - single / 无元数据：每张图 1 个标签页；旧数据若同 prompt、同尺寸且来自图文生图，则启发式合并为叠加组
 * 标签页只是视图分组，图层总数始终等于 PNG 图数，不新增也不删除图层。
 */
export function buildDocuments(layers, viewState) {
  const stackGroups = new Map();
  const singles = [];
  const legacyStack = new Map();
  for (const layer of layers) {
    if (layer.groupKind === "layer-stack" && layer.groupId) {
      if (!stackGroups.has(layer.groupId)) stackGroups.set(layer.groupId, []);
      stackGroups.get(layer.groupId).push(layer);
    } else if (!layer.groupKind && layer.tool === "image_to_image" && layer.width && layer.height) {
      // 兼容没有分组元数据的旧注册表：同提示词、同尺寸的图文生图多张 PNG 视作分层图。
      const key = `legacy:${layer.prompt || ""}:${layer.width}x${layer.height}`;
      if (!legacyStack.has(key)) legacyStack.set(key, []);
      legacyStack.get(key).push(layer);
    } else {
      singles.push(layer);
    }
  }
  for (const [key, group] of legacyStack) {
    if (group.length < 2) { singles.push(...group); continue; }
    stackGroups.set(key, group);
  }

  const docs = [];
  for (const [groupId, group] of stackGroups) {
    // 叠加顺序默认按生成时的 group_index；用户重排后按视图 order 覆盖。
    const order = Array.isArray(viewState?.order) ? viewState.order : null;
    const rank = (l) => order ? (order.indexOf(l.index) < 0 ? 100000 + l.groupIndex : order.indexOf(l.index)) : l.groupIndex;
    const ordered = [...group].sort((a, b) => rank(a) - rank(b));
    const first = ordered.find(l=>!l.effects?.stackAdjustment) || ordered[0];
    const label = first.prompt ? String(first.prompt).slice(0, 18) : first.name;
    docs.push({
      id: `stack-${groupId}`,
      name: first.docName || `分层图 · ${label}`,
      kind: "stack",
      groupKind: "layer-stack",
      groupId,
      layerCount: ordered.length,
      // 只存图层 index，避免 base64 在 documents 与 layers 中重复内联。
      layerIndexes: ordered.map((l) => l.index),
      // 压平出来的单图带 docOrder（原标签页的位置），排序时优先用它。
      order: Math.min(...ordered.map((l) => (l.docOrder != null ? l.docOrder : l.index))),
      width: first.width, height: first.height,
    });
  }
  for (const layer of singles) {
    docs.push({
      id: `single-${layer.index}`,
      name: layer.docName || layer.name,
      kind: "single",
      groupKind: layer.groupKind === "sequence" ? "sequence" : "single",
      groupId: layer.groupId,
      layerCount: 1,
      layerIndexes: [layer.index],
      order: layer.docOrder != null ? layer.docOrder : layer.index,
      width: layer.width, height: layer.height,
    });
  }
  docs.sort((a, b) => a.order - b.order);
  // 标签 A-Z，最多 26 个；超出用数字兜底（不隐藏文档，只换标签文案）。
  docs.forEach((d, i) => { d.tabLabel = i < 26 ? String.fromCharCode(65 + i) : String(i + 1); });
  return docs;
}

function pickActiveDocument(documents, wanted) {
  if (documents.length === 0) return null;
  if (wanted && documents.some((d) => d.id === wanted)) return wanted;
  return documents[0].id;
}

function emptyState() {
  return {
    sessionHash: null, layers: [], documents: [], activeDocumentId: null,
    warnings: [], view: { panX: 0, panY: 0, zoom: 1 }, selected: null, selection: null,
  };
}

/** 仅解析 PNG IHDR，避免引入图像库。 */
function pngSize(buf) {
  if (buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return null;
  if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * 读图片真实尺寸：PNG 走文件头（零依赖），其余格式（jpg/webp）用 sharp 兜底。
 * 只在「落盘写注册表」时用一次，避免注册表里尺寸缺失导致文档模型画布算错。
 */
export async function imageSizeOf(buf) {
  const quick = pngSize(buf);
  if (quick) return quick;
  try {
    const sharp = sharpLib();
    const meta = await sharp(buf).metadata();
    if (meta?.width > 0 && meta?.height > 0) return { width: meta.width, height: meta.height };
  } catch { /* 解不出来就交给上层兜底：注册表原有宽高 / 前端按文件头 */ }
  return null;
}

/** 矢量图转 PNG：参考图、合成、转位图都走这一条（libvips 原生解码 SVG）。 */
export async function svgToPngBuffer(svgText, density = 72) {
  const text = String(svgText || "").trim();
  if (!/<svg[\s>]/i.test(text)) throw new Error("SVG 内容为空或不合法，无法转成位图");
  const sharp = sharpLib();
  try {
    return await sharp(Buffer.from(text, "utf8"), { density }).png().toBuffer();
  } catch (e) {
    throw new Error(`SVG 转 PNG 失败：${e.message}`);
  }
}

/**
 * 原子写一个文件：先写 `<file>.part`，fsync，再 rename 到目标名，最后按字节数复核。
 * 崩在中途只会留下一个 .part，不会让半截文件被当成成品；字节数不对直接抛错。
 */
export function writeFileAtomic(file, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
  const tmp = `${file}.part`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  const size = fs.statSync(file).size;
  if (size !== buf.length) {
    try { fs.unlinkSync(file); } catch { /* 删不掉也要报错 */ }
    throw new Error(`落盘校验失败：${path.basename(file)} 期望 ${buf.length} 字节，实际 ${size} 字节`);
  }
  return file;
}

// ---- 视图状态（进程内存，按会话隔离） ----
const views = new Map();

export function getView(hash) {
  if (!views.has(hash)) views.set(hash, {
    hidden: [], locked: [], opacity: {}, offsets: {}, order: null, selected: null,
    // 图层视觉：transforms{index:{rotation,scaleX,scaleY}} / blends{index:mode} / adjustments{index:{...}}
    transforms: {}, blends: {}, adjustments: {},
    activeDocumentId: null, selection: null, canvasSizes: {},
    view: { panX: 0, panY: 0, zoom: 1 },
  });
  return views.get(hash);
}

export function mutateView(hash, fn) {
  const v = getView(hash);
  fn(v);
  return v;
}

// ---- 矢量（SVG）图层：未保存的内容只活在进程内存里 ----
// 新建图层默认走 SVG：落盘后是 .svg 文件；没保存前文件并不存在，
// 标签页显示 *，saveDocuments 才真正写盘。进程重启后草稿消失（这就是「内存模式」的代价）。
const svgDrafts = new Map();   // hash -> Map(index -> svgText)

function draftFor(hash, create = false) {
  if (!hash) return null;
  let m = svgDrafts.get(hash);
  if (!m && create) { m = new Map(); svgDrafts.set(hash, m); }
  return m || null;
}

/** 当前会话里还有哪些图层是内存草稿。 */
export function draftIndexes(hash) {
  return [...(draftFor(hash)?.keys() || [])];
}

/** 丢弃某个图层的矢量草稿：图层被换成位图 / 删除 / 栅格化后，草稿不能再留着。 */
export function dropDraft(hash, index) {
  draftFor(hash)?.delete(index);
}

/** 从 SVG 头里取尺寸：优先 width/height，其次 viewBox。 */
export function svgSize(text) {
  const s = String(text || "");
  const wm = /\bwidth\s*=\s*"([\d.]+)/i.exec(s);
  const hm = /\bheight\s*=\s*"([\d.]+)/i.exec(s);
  if (wm && hm) return { width: Math.round(Number(wm[1])), height: Math.round(Number(hm[1])) };
  const vm = /viewBox\s*=\s*"\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  if (vm) return { width: Math.round(Number(vm[1])), height: Math.round(Number(vm[2])) };
  return null;
}

function escapeXml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 空白矢量层：图形模型内嵌在 <desc> 里，前端解析回来还能继续矢量编辑。 */
function emptyVectorSvg(width, height, fill = null) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const elements = fill
    ? [{ t: "rect", x: 0, y: 0, w, h, fill, stroke: null, sw: 0, alpha: 1 }]
    : [];
  const rect = fill ? `  <rect x="0" y="0" width="${w}" height="${h}" fill="${fill}"/>` : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<desc id="mskit-vector">${escapeXml(JSON.stringify({ v: 1, w, h, elements }))}</desc>`,
    ...(rect ? [rect] : []),
    `</svg>`,
    ``,
  ].join("\n");
}

// ---- 编辑历史：只记录图层编辑与选区，不记录平移缩放（避免滚轮污染撤销栈） ----
const EDIT_KEYS = ["hidden", "locked", "opacity", "offsets", "transforms", "blends", "adjustments", "order", "selection", "activeDocumentId", "selected"];
const HISTORY_LIMIT = 50;

function cloneEditValue(key, value) {
  if (value !== undefined && value !== null && typeof value === "object") {
    return JSON.parse(JSON.stringify(value));
  }
  if (value !== undefined) return value;
  if (key === "hidden" || key === "locked") return [];
  if (["opacity", "offsets", "transforms", "blends", "adjustments"].includes(key)) return {};
  return null;
}

function editSnapshot(hash) {
  const v = getView(hash);
  const snap = {};
  for (const key of EDIT_KEYS) snap[key] = cloneEditValue(key, v[key]);
  return snap;
}

function historyFor(hash, index) {
  const v = getView(hash);
  const state = readDocumentModel(hash);
  const doc = state.documents.find(d => index == null ? d.id === state.activeDocumentId : d.layerIndexes.includes(index));
  v.histories ||= new Map();
  const key = doc?.projectId || null;
  if (!v.histories.has(key)) v.histories.set(key, {undo:[],redo:[]});
  return v.histories.get(key);
}

export function recordEdit(hash,index) {
  const h = historyFor(hash,index);
  h.undo.push(editSnapshot(hash));
  if (h.undo.length > HISTORY_LIMIT) h.undo.shift();
  h.redo.length = 0;
}

// Merge only the active project's portion of a snapshot. Other tabs may have changed since.
function applyEditSnapshot(hash, snap) {
  const v = getView(hash);
  const state = readDocumentModel(hash);
  const doc = state.documents.find(d => d.id === state.activeDocumentId);
  if (!doc) return;
  const ids = new Set(doc.layerIndexes);
  for (const key of EDIT_VIEW_KEYS) {
    if (Array.isArray(v[key])) {
      v[key] = [...v[key].filter(i => !ids.has(i)), ...snap[key].filter(i => ids.has(i))];
    } else {
      for (const i of ids) {
        if (Object.hasOwn(snap[key],i)) v[key][i] = cloneEditValue(key,snap[key][i]);
        else delete v[key][i];
      }
    }
  }
  const original = snap.order || state.layers.filter(l => ids.has(l.index)).sort((a,b)=>a.groupIndex-b.groupIndex).map(l=>l.index);
  const restored = [...new Set([...original.filter(i=>ids.has(i)), ...ids])];
  v.order = state.documents.flatMap(d=>d === doc ? restored : d.layerIndexes);
  v.selected = ids.has(snap.selected) ? snap.selected : null;
  v.selection = snap.selection?.documentId === doc.id ? snap.selection : null;
}

export function undoEdit(hash) {
  const h = historyFor(hash);
  if (!h.undo.length) return false;
  h.redo.push(editSnapshot(hash));
  applyEditSnapshot(hash, h.undo.pop());
  return true;
}

export function redoEdit(hash) {
  const h = historyFor(hash);
  if (!h.redo.length) return false;
  h.undo.push(editSnapshot(hash));
  applyEditSnapshot(hash, h.redo.pop());
  return true;
}

export function editHistoryState(hash) {
  const h = historyFor(hash);
  return { canUndo: h.undo.length > 0, canRedo: h.redo.length > 0, undoDepth: h.undo.length, redoDepth: h.redo.length };
}

/** 清空撤销 / 重做：破坏性操作（如压平）后历史里只剩指向已归档图层的快照，留着会把空图层撤销回来。 */
export function clearEditHistory(hash) {
  const h = historyFor(hash);
  h.undo.length = 0;
  h.redo.length = 0;
}

// ---- 导入本地图片：写入会话目录并注册 images.json（图层数恒等于 PNG 数） ----
const IMPORT_MAX_BYTES = 8 * 1024 * 1024;
const EXT_BY_MIME = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp",
  "image/gif": ".gif", "image/bmp": ".bmp", "image/avif": ".avif",
};
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif"]);

/**
 * 系统「下载」目录候选（跨平台）：
 *  - Windows：%USERPROFILE%\Downloads；OneDrive 把「下载」重定向时在 %OneDrive%\Downloads
 *  - macOS：~/Downloads
 *  - Linux：先问 xdg-user-dir（本地化后可能是 ~/下载），再退回 ~/Downloads
 * 只返回真实存在的目录，顺序即优先级。
 */
export function downloadsDirs() {
  const home = os.homedir();
  const raw = [];
  if (process.platform === "win32") {
    const profile = process.env.USERPROFILE || home;
    raw.push(path.join(profile, "Downloads"));
    if (process.env.OneDrive) raw.push(path.join(process.env.OneDrive, "Downloads"));
    raw.push(path.join(profile, "OneDrive", "Downloads"));
  } else if (process.platform === "darwin") {
    raw.push(path.join(home, "Downloads"));
  } else {
    try {
      const out = execFileSync("xdg-user-dir", ["DOWNLOAD"], { encoding: "utf8", timeout: 1500 }).trim();
      if (out && out !== home && path.isAbsolute(out)) raw.push(out);
    } catch { /* 没装 xdg-user-dirs：退回默认名 */ }
    raw.push(path.join(home, "Downloads"), path.join(home, "下载"));
  }
  const seen = new Set();
  const dirs = [];
  for (const candidate of raw) {
    const abs = path.resolve(candidate);
    if (seen.has(abs)) continue;
    seen.add(abs);
    try { if (fs.statSync(abs).isDirectory()) dirs.push(abs); } catch { /* 不存在就跳过 */ }
  }
  return dirs;
}

// 每个上传仅保留临时文件和传输进度。文件完整后才在下载目录发布最终文件名。
const exportUploads = new Map();
const maxExportBytes = 256 * 1024 * 1024;

function discardExport(job) {
  clearTimeout(job.timer);
  exportUploads.delete(job.id);
  if (job.fd != null) {
    try { fs.closeSync(job.fd); } catch {}
  }
  try { fs.unlinkSync(job.tmp); } catch {}
}
process.once("exit", () => {
  for (const job of exportUploads.values()) discardExport(job);
});

function publishExport(job) {
  const { dir, mime, fileName, tmp, total, fd, targetPath } = job;
  fs.fsyncSync(fd);
  const bytes = fs.fstatSync(fd).size;
  if (bytes !== total) throw new Error("导出文件大小校验失败");
  const head = Buffer.alloc(12), tail = Buffer.alloc(12);
  if (bytes < 12 || fs.readSync(fd, head, 0, 12, 0) !== 12 ||
      fs.readSync(fd, tail, 0, 12, bytes - 12) !== 12 || sniffMime(head) !== mime ||
      (mime === "image/png" && tail.toString("hex") !== "0000000049454e44ae426082") ||
      (mime === "image/jpeg" && tail.readUInt16BE(10) !== 0xffd9) ||
      (mime === "image/webp" && head.readUInt32LE(4) + 8 !== bytes))
    throw new Error("图片格式不符或数据不完整");
  fs.closeSync(fd);
  job.fd = null;
  if (targetPath) {
    fs.renameSync(tmp, targetPath);
    if (fs.statSync(targetPath).size !== bytes) throw new Error("导出文件大小校验失败");
    return { saved: true, filePath: targetPath, fileName: path.basename(targetPath), directory: path.dirname(targetPath), bytes, mime };
  }
  const ext = mime === "image/png" ? ".png" : mime === "image/jpeg" ? ".jpg" : ".webp";
  const base = String(fileName || "export").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim()
    .replace(/\.(png|jpe?g|webp)$/i, "").slice(0, 120) || "export";
  for (let i = 0; i < 1000; i++) {
    const target = path.join(dir, base + (i ? " (" + i + ")" : "") + ext);
    try {
      // 硬链接一次性公开已写完的文件，并拒绝覆盖并发生成的同名文件。
      try { fs.linkSync(tmp, target); }
      catch (e) {
        if (!["EPERM", "ENOTSUP", "ENOSYS", "EOPNOTSUPP"].includes(e.code)) throw e;
        fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL);
      }
    } catch (e) {
      if (e.code === "EEXIST") continue;
      throw e;
    }
    if (fs.statSync(target).size !== bytes) throw new Error("导出文件大小校验失败");
    return { saved: true, filePath: target, fileName: path.basename(target), directory: dir, bytes, mime };
  }
  throw new Error("同名文件过多，请修改导出文件名");
}

export function saveExportImage(fileName, dataUrl, { uploadId, offset, totalBytes, sessionHash, targetPath } = {}) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!m) throw new Error("导出数据必须是 PNG / JPEG / WebP 的 data URL");
  const buf = Buffer.from(m[2], "base64");
  if (!buf.length) throw new Error("导出数据为空，未生成文件");
  const chunked = uploadId !== undefined || offset !== undefined || totalBytes !== undefined;
  if (!chunked) {
    // 兼容原有单次调用。
    uploadId = randomUUID();
    offset = 0;
    totalBytes = buf.length;
  }
  if (typeof uploadId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(uploadId) ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(totalBytes) ||
      totalBytes > maxExportBytes || offset + buf.length > totalBytes ||
      (chunked && buf.length > 96 * 1024))
    throw new Error("导出分块无效或图片超过 256 MB");
  if (targetPath !== undefined && (typeof targetPath !== "string" || !path.isAbsolute(targetPath)))
    throw new Error("导出目标路径必须是绝对路径");
  const mime = m[1];
  let job = exportUploads.get(uploadId);
  if (!job && offset === 0) {
    if (exportUploads.size >= 8) throw new Error("正在导出的图片过多，请稍后重试");
    const dir = targetPath ? path.dirname(targetPath) : (downloadsDirs()[0] || path.join(os.homedir(), "Downloads"));
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, ".seedream-" + randomUUID() + ".part");
    job = { id: uploadId, sessionHash, fileName, mime, total: totalBytes, next: 0, targetPath,
      dir, tmp, fd: fs.openSync(tmp, "wx+", 0o600) };
    exportUploads.set(uploadId, job);
  }
  if (!job || job.sessionHash !== sessionHash || job.fileName !== fileName ||
      job.mime !== mime || job.total !== totalBytes || job.next !== offset || job.targetPath !== targetPath)
    throw new Error("图片传输已中断，请重新导出");
  clearTimeout(job.timer);
  try {
    fs.writeFileSync(job.fd, buf);
    job.next += buf.length;
    if (job.next < totalBytes) {
      job.timer = setTimeout(() => discardExport(job), 120000);
      job.timer.unref();
      return { saved: false, next: job.next };
    }
    return publishExport(job);
  } finally {
    if (job.next === totalBytes || job.next === offset) discardExport(job);
  }
}

/** 「下载」目录里最新的图片（默认 12 张），按修改时间倒序。 */
export function listDownloadsImages(limit = 12) {
  const found = [];
  for (const dir of downloadsDirs()) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!IMAGE_EXTS.has(path.extname(name).toLowerCase())) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || !st.size || st.size > IMPORT_MAX_BYTES) continue;
        found.push({ path: full, name, size: st.size, mtime: st.mtimeMs });
      } catch { /* 读不到就跳过 */ }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, Math.max(1, Math.min(50, Number(limit) || 12)));
}

/** 绝对路径直接用；裸文件名先在「下载」目录里找（跨平台默认位置）。 */
export function resolveImportPath(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if(workspace()&&!path.isAbsolute(raw)){
    const local=path.resolve(workspace().directory,raw);
    return fs.existsSync(local)&&fs.statSync(local).isFile()?local:null;
  }
  if (path.isAbsolute(raw)) {
    try { if (fs.statSync(raw).isFile()) return path.resolve(raw); } catch { /* 继续按裸名找 */ }
  }
  for (const dir of downloadsDirs()) {
    const candidate = path.join(dir, raw);
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* 下一个目录 */ }
  }
  return null;
}

/** 打开（或新建）会话注册表用于写入。 */
function registryForWrite(sessionHash) {
  let hash = resolveSessionHash(sessionHash);
  if (!hash) {
    hash = hashSession(randomUUID());
    fs.mkdirSync(path.join(seedreamRoot(), hash), { recursive: true });
    fs.writeFileSync(path.join(seedreamRoot(), "current-session.json"),
      JSON.stringify({ sessionHash: hash }), { encoding: "utf8", mode: 0o600 });
  }
  const dir = path.join(seedreamRoot(), hash);
  fs.mkdirSync(dir, { recursive: true });
  const regPath = path.join(dir, REGISTRY);
  let reg;
  try { reg = JSON.parse(fs.readFileSync(regPath, "utf8")); }
  catch {
    if(workspace())throw Error("项目索引读取失败，已停止写入");
    reg = { version: 1, sessionHash: hash, sessionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), count: 0, images: [] };
  }
  if (!Array.isArray(reg.images)) reg.images = [];
  return { hash, dir, regPath, reg };
}

/** 把一张图片写进会话目录并登记成 single 图层（导入的唯一落盘口）。 */
async function addImportedImage({ dir, reg }, { buf, mime, label, originPath = null }) {
  const ext = EXT_BY_MIME[mime] || ".png";
  const safe = String(label || "imported").replace(/[\\/:*?"<>|]/g, "_").replace(/\.[^.]+$/, "").slice(0, 60) || "imported";
  const fileName = `import-${randomUUID().slice(0, 8)}-${safe}${ext}`;
  fs.writeFileSync(path.join(dir, fileName), buf, { mode: 0o600 });
  // 画布尺寸必须跟随图片本身：PNG 读文件头，JPEG/WebP/GIF/BMP 用 sharp 读元数据。
  // 尺寸落进 images.json 后，切换标签页时文档模型才能给出各自的宽高。
  const dim = await imageSizeOf(buf);
  const entry = {
    id: `img_${randomUUID().slice(0, 8)}`,
    file_name: fileName,
    path: path.join(dir, fileName).replace(/\\/g, "/"),
    relative_path: fileName,
    size: buf.length,
    mime_type: mime,
    created_at: new Date().toISOString(),
    tool: "imported",
    prompt: null,
    source: "local-import",
    status: "saved",
    group_kind: "single",
    ...(dim ? { width: dim.width, height: dim.height } : {}),
  };
  if (originPath) entry.origin_path = String(originPath).replace(/\\/g, "/");
  reg.images.push(entry);
  return fileName;
}

export async function importImages(sessionHash, files) {
  const ctx = registryForWrite(sessionHash);
  const { hash, dir, reg } = ctx;
  const added = [], warnings = [];
  for (const file of Array.isArray(files) ? files : []) {
    const label = String(file?.name || "未命名图片");
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(file?.dataUrl || ""));
    if (!match) { warnings.push(`${label}：不是有效的图片 data URL`); continue; }
    const mime = match[1].toLowerCase();
    let buf;
    try { buf = Buffer.from(match[2].replace(/\s/g, ""), "base64"); }
    catch { warnings.push(`${label}：base64 解码失败`); continue; }
    if (!buf.length || buf.length > IMPORT_MAX_BYTES) {
      warnings.push(`${label}：超过 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB 或为空`);
      continue;
    }
    added.push(await addImportedImage(ctx, { buf, mime, label }));
  }
  if (added.length) writeRegistry(hash, reg);
  return { hash, added, warnings };
}

/**
 * 从本地路径导入（不给路径时取「下载」目录里最新的 N 张）。
 * 与 data URL 导入同一条落盘路径：每张图 = 一个 single 图层 = 一个标签页。
 */
export async function importImagePaths(explicit, opts = {}) {
  const ctx = registryForWrite(explicit);
  const { hash, dir, reg } = ctx;
  const downloads = downloadsDirs();
  let targets = [];
  const warnings = [];

  if (opts.fromDownloads) {
    targets = listDownloadsImages(opts.limit || 12).map((f) => f.path);
    if (!targets.length) {
      warnings.push(downloads.length ? `「下载」目录里没有可导入的图片：${downloads[0]}` : "找不到系统「下载」目录");
    }
  } else {
    for (const p of Array.isArray(opts.paths) ? opts.paths : []) {
      const abs = resolveImportPath(p);
      if (abs) targets.push(abs);
      else warnings.push(`${p}：文件不存在（裸文件名会在「下载」目录里找）`);
    }
  }

  const added = [], origins = [];
  for (const abs of targets) {
    const label = path.basename(abs);
    let buf;
    try { buf = fs.readFileSync(abs); }
    catch (e) { warnings.push(`${label}：读取失败（${e.message}）`); continue; }
    if (!buf.length || buf.length > IMPORT_MAX_BYTES) { warnings.push(`${label}：为空或超过 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB`); continue; }
    const byExt = MIME_BY_EXT[path.extname(abs).toLowerCase()];
    const mime = byExt || sniffMime(buf) || "image/png";
    const fileName = await addImportedImage(ctx, { buf, mime, label, originPath: abs });
    added.push(fileName);
    origins.push({ fileName, from: abs });
  }
  if (added.length) writeRegistry(hash, reg);
  return { hash, added, origins, warnings, downloadsDir: downloads[0] || null, searched: downloads, dir };
}

/**
 * 关闭标签页：把该页的图片条目标记为已归档，标签页从视图消失。
 * PNG 默认保留（restore:true 可恢复，deleteFiles:true 才真删）。
 * 归档不改变 index（index 是 images.json 原始下标），所以其余标签页的视图状态不会错位。
 */
// A tab is a project inside the current session. Only metadata is changed when moving or naming it.
export function manageProject(explicit, args) {
  const name = String(args.name || "").trim();
  if (["create","rename"].includes(args.action) && (!name || name.length > 80))
    throw new Error("项目名称需要 1–80 个字符");
  if (args.action === "create") {
    const {width, height} = args;
    if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 16384) || width*height > 64000000)
      throw new Error("画布边长需为 1–16384，面积不超过 6400 万像素");
    const {hash, dir, reg} = registryForWrite(explicit);
    const projectId = randomUUID(), id = "single-" + reg.images.length;
    const file = "canvas-" + projectId + ".svg";
    const svg = emptyVectorSvg(width,height);
    writeFileAtomic(path.join(dir,file), svg);
    reg.images.push({ id:randomUUID(), project_id:projectId, file_name:file, relative_path:file,
      path:path.join(dir,file), format:"svg", mime_type:"image/svg+xml", size:Buffer.byteLength(svg),
      width,height, tool:"canvas", group_kind:"single", created_at:new Date().toISOString(), status:"saved" });
    reg.projects ||= {};
    reg.projects[projectId] = {name, order:reg.images.length-1};
    writeRegistry(hash,reg);
    focusProject(hash,id);
    return hash;
  }
  const {hash,reg} = readRegistry(explicit);
  if (!reg) throw new Error("会话不存在");
  const snapshot = readDocumentModel(hash);
  const docs = snapshot.documents;
  reg.activeProjectId = snapshot.activeProjectId;
  const doc = docs.find(d => d.id === args.documentId);
  if (!doc) throw new Error("当前会话中找不到该标签页");
  reg.projects ||= {};
  if (args.action === "rename") {
    reg.projects[doc.projectId] = { ...reg.projects[doc.projectId], name, order:doc.order };
  } else if (args.action === "move") {
    const to = args.position - 1;
    if (!Number.isInteger(args.position) || to < 0 || to >= docs.length) throw new Error("标签页位置超出范围");
    docs.splice(docs.indexOf(doc),1);
    docs.splice(to,0,doc);
    docs.forEach((d,order) => { reg.projects[d.projectId] = {...reg.projects[d.projectId],name:d.name, order}; });
  } else throw new Error("未知项目操作");
  writeRegistry(hash,reg);
  return hash;
}

export function focusProject(hash,id) {
  const snap = readDocumentModel(hash);
  const doc = snap.documents.find(d => d.id === id);
  if (!doc) throw new Error("找不到标签页：" + id);
  const v = getView(hash);
  v.tabs ||= new Map();
  if (snap.activeProjectId && snap.activeProjectId !== doc.projectId) {
    v.tabs.set(snap.activeProjectId, {view:v.view,selected:v.selected,selection:v.selection});
    const saved = v.tabs.get(doc.projectId);
    v.view = saved ? {...saved.view,restored:true} : {panX:0,panY:0,zoom:1};
    v.selected = saved?.selected ?? null;
    v.selection = saved?.selection || null;
  }
  v.activeDocumentId = id;
  const {reg} = readRegistry(hash);
  if (reg.activeProjectId !== doc.projectId) {
    reg.activeProjectId = doc.projectId;
    writeRegistry(hash,reg);
  }
}

export function closeDocument(explicit, documentId, opts = {}) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
  const id = String(documentId || "");
  if (!id) throw new Error("缺少 documentId");
  const restore = opts.restore === true;

  if (restore) {
    const target = reg.images.filter((img) => img.archived === true && img.archived_doc === id && img.archived_reason === "tab-closed");
    if (!target.length) throw new Error(`没有已关闭的标签页可恢复：${id}`);
    for (const img of target) {
      delete img.archived; delete img.archived_at; delete img.archived_doc; delete img.archived_reason;
    }
    writeRegistry(hash, reg);
    return { hash, documentId: id, closed: 0, restored: target.length, filesDeleted: 0 };
  }

  const snap = readSessionState(hash, getView(hash), { inline: false });
  const doc = snap.documents.find((d) => d.id === id);
  if (!doc) {
    const closedBefore = reg.images.some((img) => img.archived === true && img.archived_doc === id);
    throw new Error(closedBefore ? `标签页 ${id} 已关闭，可用 restore:true 恢复` : `未知标签页：${id}`);
  }

  reg.projects ||= {};
  reg.projects[doc.projectId] = { ...reg.projects[doc.projectId], name: doc.name, order: doc.order };
  if (snap.activeDocumentId === id) reg.activeProjectId = snap.documents.find(d=>d.id!==id)?.projectId || null;
  const files = [];
  let closed = 0;
  for (const index of doc.layerIndexes) {
    const img = reg.images[index];
    if (!img || img.archived === true) continue;
    img.archived = true;
    img.archived_at = new Date().toISOString();
    img.archived_doc = id;
    img.archived_reason = "tab-closed";
    closed += 1;
    if (img.file_name) files.push(path.join(dir, path.basename(String(img.file_name))));
  }
  if (!closed) throw new Error("该标签页没有可关闭的图层");

  let filesDeleted = 0;
  if (opts.deleteFiles === true) {
    for (const file of files) {
      try { fs.unlinkSync(file); filesDeleted += 1; } catch { /* 文件已不在就算了 */ }
    }
    for (const index of doc.layerIndexes) if (filesDeleted) reg.images[index].files_deleted = true;
  }
  writeRegistry(hash, reg);

  // 只清掉指向这个标签页的视图状态，其他标签页的偏移/变换不动。
  mutateView(hash, (v) => {
    if (snap.activeDocumentId === id) {
      v.tabs ||= new Map();
      v.tabs.set(doc.projectId,{view:v.view,selected:v.selected,selection:v.selection});
      const next = snap.documents.find(d=>d.id!==id);
      const saved = v.tabs.get(next?.projectId);
      v.activeDocumentId = next?.id || null;
      v.view = saved ? {...saved.view,restored:true} : {panX:0,panY:0,zoom:1};
      v.selected = saved?.selected ?? null;
      v.selection = saved?.selection || null;
    }
    if (v.selection?.documentId === id) v.selection = null;
    if (v.selected != null && doc.layerIndexes.includes(v.selected)) v.selected = null;

  });

  return { hash, documentId: id, name: doc.name, closed, restored: 0, filesDeleted, archivedFiles: files.map((f) => f.replace(/\\/g, "/")) };
}

// ---- 注册表读写辅助（生成替换 / 裁剪 / 合并共用） ----
export function resolveSessionDir(explicit) {
  const hash = resolveSessionHash(explicit);
  return hash ? path.join(seedreamRoot(), hash) : null;
}

export function readRegistry(explicit) {
  const dir = resolveSessionDir(explicit);
  if (!dir) return { hash: null, dir: null, reg: null };
  try {
    return { hash: resolveSessionHash(explicit), dir, reg: JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8")) };
  } catch {
    return { hash: resolveSessionHash(explicit), dir, reg: null };
  }
}

export function writeRegistry(hash, reg) {
  const dir = path.join(seedreamRoot(), hash);
  fs.mkdirSync(dir, { recursive: true });
  reg.count = Array.isArray(reg.images) ? reg.images.length : 0;
  reg.updatedAt = new Date().toISOString();
  const regPath = path.join(dir, REGISTRY);
  const tmp = `${regPath}.part`;
  fs.writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, regPath);
  return regPath;
}

// ---- 图层像素操作：裁剪 / 合并（用 sharp，按字节魔数嗅探真实格式） ----
let _sharp = null;
function sharpLib() {
  if (_sharp) return _sharp;
  try {
    const root = process.env.SEEDREAM_PLUGIN_ROOT
      || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    _sharp = createRequire(path.join(root, "node-server", "package.json"))("sharp");
  } catch (e) {
    throw new Error(`图片处理需要 sharp 依赖：${e.message}`);
  }
  return _sharp;
}

function layerFile(dir, layer) {
  return path.join(dir, path.basename(String(layer.fileName || layer.relativePath || "")));
}

function decodeDataUrl(dataUrl) {
  const m = /^data:image\/([^;]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!m) throw new Error("不是有效的图片 data URL");
  return { mime: `image/${m[1].toLowerCase()}`, buf: Buffer.from(m[2].replace(/\s/g, ""), "base64") };
}

// 备用生图工具只传本次产物，禁止猜测下载目录或请求远端 URL。
export async function readGeneratedImage(input) {
  const limit = 24 * 1024 * 1024;
  const {sourcePath, dataUrl} = input ?? {};
  if ((sourcePath != null) === (dataUrl != null)) throw Error("每张图片须提供 sourcePath 或 dataUrl，二选一");
  let buf;
  if (sourcePath != null) {
    if (typeof sourcePath !== "string" || !path.isAbsolute(sourcePath) || /^[\\/]{2}/.test(sourcePath))
      throw Error("请提供生成结果的本地绝对路径");
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile() || stat.size > limit) throw Error("生成结果须为不超过 24 MB 的本地文件");
    buf = fs.readFileSync(sourcePath);
  } else {
    if (typeof dataUrl !== "string" || dataUrl.length > limit * 4 / 3 + 128) throw Error("图片数据无效或过大");
    buf = decodeDataUrl(dataUrl).buf;
  }
  if (!buf.length || buf.length > limit || !["image/png","image/jpeg","image/webp"].includes(sniffMime(buf)))
    throw Error("生成结果须为非空的 PNG、JPEG 或 WebP，单张不超过 24 MB");
  const image = sharpLib()(buf, {limitInputPixels:64000000, failOn:"error"});
  const meta = await image.metadata();
  if (!["png","jpeg","webp"].includes(meta.format) || (meta.pages || 1) > 1) throw Error("仅支持静态位图");
  checkCanvas(meta.width,meta.height);
  await image.resize(1,1).png().toBuffer();
  return buf;
}

// ---- 图层视觉：影调调整（LUT + HSV）/ 混合模式 / 缩放旋转 ----
// 前端用同一套算法渲染（见 app.js 的 layerLut/adjustmentsFilter），保证「所见即所得」。
export const BLEND_MODES = [
  "normal", "multiply", "screen", "overlay", "darken", "lighten",
  "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion",
];

// sharp/libvips 的混合名与 CSS 略有差异。
const SHARP_BLEND = { "color-dodge": "colour-dodge", "color-burn": "colour-burn" };

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 校验并规整影调参数；无有效字段返回 null（等于清除）。 */
export function normalizeAdjustments(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("adjustments 必须是对象");
  const out = {};
  const num = (key, lo, hi) => {
    if (input[key] === undefined || input[key] === null) return;
    const v = Number(input[key]);
    if (!Number.isFinite(v)) throw new Error(`adjustments.${key} 必须是数字`);
    out[key] = clampNum(v, lo, hi);
  };
  num("brightness", -1, 1);
  num("contrast", -1, 1);
  num("saturation", -1, 1);
  num("hue", -180, 180);
  num("gamma", 0.1, 5);
  num("blur", 0, 40);
  num("sharpen", 0, 2);
  if (input.invert !== undefined) out.invert = !!input.invert;
  if (input.grayscale !== undefined) out.grayscale = !!input.grayscale;
  if (input.levels !== undefined && input.levels !== null) {
    const l = input.levels || {};
    let black = clamp01(Number(l.black ?? 0) || 0);
    let white = clamp01(Number(l.white ?? 1) || 1);
    if (white - black < 0.002) white = Math.min(1, black + 0.002);
    out.levels = { black, white, gamma: clampNum(Number(l.gamma ?? 1) || 1, 0.1, 5) };
  }
  if (Array.isArray(input.curves)) {
    const pts = input.curves.map((p) => {
      const x = Array.isArray(p) ? p[0] : p?.x;
      const y = Array.isArray(p) ? p[1] : p?.y;
      const nx = Number(x), ny = Number(y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error("curves 的点必须是 [x,y]（0~1）");
      return [clamp01(nx), clamp01(ny)];
    }).sort((a, b) => a[0] - b[0]);
    if (pts.length < 2) throw new Error("curves 至少需要两个点，例如 [[0,0],[1,1]]");
    out.curves = pts;
  }
  return Object.keys(out).length ? out : null;
}

/** 曲线：折线插值（与前端一致）。 */
export function evalCurve(pts, x) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    if (x <= x1) return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
}

/** 单通道 LUT：色阶 → 曲线 → 伽马 → 亮度 → 对比度 → 反相。 */
export function buildChannelLut(adj = {}) {
  const lv = adj.levels || null;
  const curves = adj.curves || null;
  const gamma = adj.gamma ?? 1;
  const bright = adj.brightness ?? 0;
  const contrast = adj.contrast ?? 0;
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    let v = i / 255;
    if (lv) {
      v = clamp01((v - lv.black) / Math.max(1e-6, lv.white - lv.black));
      v = Math.pow(v, 1 / (lv.gamma ?? 1));
    }
    if (curves) v = evalCurve(curves, clamp01(v));
    v = Math.pow(clamp01(v), 1 / gamma);
    v += bright;
    if (contrast) v = (v - 0.5) * (1 + contrast) + 0.5;
    if (adj.invert) v = 1 - v;
    lut[i] = Math.round(clamp01(v) * 255);
  }
  return lut;
}

/** 是否存在逐像素工作（LUT 恒等 + 无饱和度/色相/灰度时可跳过）。 */
export function hasPixelWork(adj) {
  if (!adj) return false;
  if (adj.saturation || adj.hue || adj.grayscale) return true;
  const lut = buildChannelLut(adj);
  for (let i = 0; i < 256; i++) if (lut[i] !== i) return true;
  return false;
}

function rgbToHsv(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return [h, max ? d / max : 0, max];
}

function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const m = ((i % 6) + 6) % 6;
  const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][m];
  return rgb.map((x) => Math.round(clamp01(x) * 255));
}

/** 把影调参数应用到 PNG buffer（逐像素 LUT + HSV，模糊/锐化交给 sharp）。 */
export async function applyAdjustmentsToBuffer(sharp, buf, adj) {
  if (!adj) return buf;
  let out = buf;
  if (hasPixelWork(adj)) {
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const lut = buildChannelLut(adj);
    const sat = adj.saturation || 0, hue = adj.hue || 0;
    const ch = info.channels;
    for (let i = 0; i < data.length; i += ch) {
      let r = lut[data[i]], g = lut[data[i + 1]], b = lut[data[i + 2]];
      if (adj.grayscale) {
        const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        r = g = b = y;
      } else if (sat || hue) {
        const [h0, s0, v0] = rgbToHsv(r, g, b);
        const h = ((h0 + hue / 360) % 1 + 1) % 1;
        const s = clamp01(s0 * (1 + sat));
        [r, g, b] = hsvToRgb(h, s, v0);
      }
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    }
    out = await sharp(data, { raw: { width: info.width, height: info.height, channels: ch } }).png().toBuffer();
  }
  if (adj.blur > 0) out = await sharp(out).blur(adj.blur / 2).png().toBuffer();
  if (adj.sharpen > 0) out = await sharp(out).sharpen({ sigma: 0.5 + adj.sharpen }).png().toBuffer();
  return out;
}

/**
 * 把图层渲染成「画布坐标系下的一张图」：先按 scaleX/scaleY 缩放、再烘焙影调、最后绕中心旋转。
 * 返回 buffer 与其在画布中的 left/top，供合成、裁剪、等比缩放共用。
 */
function clearBakedEffects(img){
  if(img.effects?.stackAdjustment)return;
  if(img.effects?.clipped)img.effects={clipped:true};
  else delete img.effects;
}
function remapStackMask(img,sx,sy,dx,dy){
  const mask=img.effects.mask;
  if(!mask)return;
  const map=([x,y])=>[x*sx+dx,y*sy+dy];
  if(mask.points)mask.points=mask.points.map(map);
  for(const stroke of mask.strokes||[]){stroke.points=stroke.points.map(map);stroke.size*=Math.sqrt(sx*sy);}
}
function maskSvg(mask,meta){
    const coords=p=>p.map(t=>t.join(",")).join(" ");
    const base=mask.points?'<polygon fill="white" fill-rule="evenodd" points="'+coords(mask.points)+'"/>':'<rect width="100%" height="100%" fill="white"/>';
    const marks=(mask.strokes||[]).map(({points,size,mode})=>{
      const color=mode==="hide"?"black":"white";
      return points.length===1?'<circle cx="'+points[0][0]+'" cy="'+points[0][1]+'" r="'+size/2+'" fill="'+color+'"/>':
        '<polyline points="'+coords(points)+'" fill="none" stroke="'+color+'" stroke-width="'+size+'" stroke-linecap="round" stroke-linejoin="round"/>';
    }).join("");
    const stencil=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+meta.width+'" height="'+meta.height+'"><defs><mask id="m">'+base+marks+'</mask></defs><rect width="100%" height="100%" fill="white" mask="url(#m)"/></svg>');
    return stencil;
}

async function renderLayerBuffer(sharp, dir, layer, cutout=false) {
  const file = layerFile(dir, layer);
  // 矢量层先按自身尺寸栅格化（libvips 自带 SVG 解码），后续流程与 PNG 完全一致。
  let src = file;
  if(cutout){
    src=await sharp({create:{width:layer.width,height:layer.height,channels:4,background:"white"}}).png().toBuffer();
    layer={...layer,adjustments:null,effects:{mask:{...layer.effects.mask,invert:!layer.effects.mask.invert}}};
  }else if (layer.format === "svg") {
    let text = layer.svg || null;
    if (!text) { try { text = fs.readFileSync(file, "utf8"); } catch { text = null; } }
    if (!text) return null;
    try { src = await sharp(Buffer.from(text, "utf8"), { density: 72 }).png().toBuffer(); }
    catch { return null; }
  }
  let meta;
  try { meta = await sharp(src).metadata(); } catch { return null; }
  if (!meta.width || !meta.height) return null;
  const mask=layer.effects?.mask;
  if(mask?.enabled){
    const stencil=maskSvg(mask,meta);
    src=await sharp(src).ensureAlpha().composite([{input:stencil,blend:mask.invert?"dest-out":"dest-in"}]).png().toBuffer();
  }
  const sx = Number(layer.scaleX) > 0 ? Number(layer.scaleX) : 1;
  const sy = Number(layer.scaleY) > 0 ? Number(layer.scaleY) : 1;
  const w0 = Math.max(1, Math.round(meta.width * sx));
  const h0 = Math.max(1, Math.round(meta.height * sy));
  let buf;
  if (w0 !== meta.width || h0 !== meta.height) {
    buf = await sharp(src).ensureAlpha().resize(w0, h0, { fit: "fill" }).png().toBuffer();
  } else {
    buf = await sharp(src).ensureAlpha().png().toBuffer();
  }
  buf = await applyAdjustmentsToBuffer(sharp, buf, layer.adjustments);
  for(const a of layer.effects?.adjustments||[]){
    if(!a.enabled)continue;
    const adjusted=await applyAdjustmentsToBuffer(sharp,buf,a.values);
    if(!a.mask?.enabled){buf=adjusted;continue;}
    // Blend RGB only. Compositing two translucent copies would change the image alpha.
    const rgba=input=>sharp(input).toColourspace("srgb").ensureAlpha().raw().toBuffer();
    const [before,after,alpha]=await Promise.all([rgba(buf),rgba(adjusted),
      sharp(maskSvg(a.mask,meta)).resize(w0,h0,{fit:"fill"}).extractChannel(3).raw().toBuffer()]);
    for(let i=0;i<alpha.length;i++){
      const weight=(a.mask.invert?255-alpha[i]:alpha[i])/255;
      for(let j=i*4;j<i*4+3;j++)before[j]=Math.round(before[j]+(after[j]-before[j])*weight);
    }
    buf=await sharp(before,{raw:{width:w0,height:h0,channels:4}}).png().toBuffer();
  }
  const rot = Number(layer.rotation) || 0;
  if (rot) {
    buf = await sharp(buf).rotate(rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  }
  const out = await sharp(buf).metadata();
  // x/y 是 1× 缩放时的左上角；缩放与旋转都绕图层中心，所以中心取原始尺寸的一半。
  const cx = (layer.offsetX || 0) + meta.width / 2;
  const cy = (layer.offsetY || 0) + meta.height / 2;
  return {
    buffer: buf, width: out.width, height: out.height,
    left: Math.round(cx - out.width / 2), top: Math.round(cy - out.height / 2),
    originWidth: w0, originHeight: h0,
  };
}

/**
 * 裁剪画布并同步裁剪每个图层，统一到画布尺寸。
 * rect 用画布内部坐标；图层按自身 offset 与 rect 求交后提取，透明补齐到目标尺寸。
 */
export async function cropCanvasLayers(explicit, documentId, rect) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const view = getView(hash);
  const snap = readSessionState(hash, view);
  const doc = snap.documents.find((d) => d.id === (documentId || snap.activeDocumentId));
  if (!doc) throw new Error("未知标签页");
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) || width < 1 || height < 1) {
    throw new Error("裁剪区域必须是正数有限数值");
  }
  const sharp = sharpLib();
  const layers = snap.layers.filter((l) => doc.layerIndexes.includes(l.index));
  if(layers.some(l=>l.effects?.mask?.enabled&&l.effects.mask.below))throw Error("跨层蒙版需要先合并为单图再改写各层像素，以保留遮盖效果");
  if (layers.some((l) => l.format === "svg")) {
    throw new Error("这个标签页里有矢量（SVG）图层：裁剪要逐层改写像素。先 save_bitmap_documents 保存，再 rasterize_layer 转位图；或先 merge_layers_to_single 拍成一张");
  }
  const blank = () => ({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
  for (const l of layers) {
    if(l.effects?.stackAdjustment){remapStackMask(reg.images[l.index],1,1,-x,-y);continue;}
    const file = layerFile(dir, l);
    // 先按变换与影调渲染成画布坐标系下的图，再与裁剪框求交；变换/影调随像素一起烘焙，随后清空。
    const rendered = await renderLayerBuffer(sharp, dir, l);
    if (!rendered) continue;
    const ox = rendered.left, oy = rendered.top;
    const iLeft = Math.max(ox, x), iTop = Math.max(oy, y);
    const iRight = Math.min(ox + rendered.width, x + width), iBottom = Math.min(oy + rendered.height, y + height);
    let composites = [];
    if (iRight > iLeft && iBottom > iTop) {
      const piece = await sharp(rendered.buffer)
        .extract({ left: iLeft - ox, top: iTop - oy, width: iRight - iLeft, height: iBottom - iTop })
        .ensureAlpha().png().toBuffer();
      composites = [{ input: piece, left: Math.round(iLeft - x), top: Math.round(iTop - y) }];
    }
    const out = await sharp(blank()).composite(composites).png().toBuffer();
    fs.writeFileSync(file, out, { mode: 0o600 });
    const info = reg.images[l.index];
    if (info) { info.size = out.length; info.width = width; info.height = height; }
  }
  // 更新视图：画布尺寸、清空图层偏移、写入新的 width/height 覆盖。
  mutateView(hash, (v) => {
    if (!v.canvasSizes || typeof v.canvasSizes !== "object") v.canvasSizes = {};
    v.canvasSizes[doc.id] = { width, height };
    // 变换与影调已烘焙进像素，清空避免二次应用；混合模式仍用于图层间叠加。
    for (const i of doc.layerIndexes) { clearBakedEffects(reg.images[i]); delete v.offsets[i]; delete v.transforms[i]; delete v.adjustments[i]; }
  });
  writeRegistry(hash, reg);
  return { hash, width, height, cropped: layers.length, bakedEffects: true };
}

/**
 * 调整画布尺寸。syncLayers=false 时只改画布（图层像素与位置不变）；
 * syncLayers=true 时按新旧画布比例缩放每个图层的像素与偏移，保持构图比例。
 */
export async function resizeCanvas(explicit, documentId, { width, height, syncLayers = false }) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const snap = readSessionState(hash, getView(hash));
  const doc = snap.documents.find((d) => d.id === (documentId || snap.activeDocumentId));
  if (!doc) throw new Error("未知标签页");
  const oldW = doc.width || width, oldH = doc.height || height;
  const sx = width / oldW, sy = height / oldH;
  const shouldScale = !!syncLayers && (sx !== 1 || sy !== 1);
  let scaled = 0;
  const nextOffsets = {};

  if (shouldScale) {
    const sharp = sharpLib();
    const layers = snap.layers.filter((l) => doc.layerIndexes.includes(l.index));
    if(layers.some(l=>l.effects?.mask?.enabled&&l.effects.mask.below))throw Error("跨层蒙版需要先合并为单图再改写各层像素，以保留遮盖效果");
  if (layers.some((l) => l.format === "svg")) {
      throw new Error("这个标签页里有矢量（SVG）图层：同步缩放要改写像素。先保存并 rasterize_layer 转位图，或改用 syncLayers:false 只改画布");
    }
    for (const l of layers) {
      const file = layerFile(dir, l);
      if(l.effects?.stackAdjustment){remapStackMask(reg.images[l.index],sx,sy,0,0);continue;}
      // 先把变换/影调烘焙成画布坐标系下的整图，再按画布比例整体缩放，保持构图比例。
      const rendered = await renderLayerBuffer(sharp, dir, l);
      if (!rendered) continue;
      const w = Math.max(1, Math.round(rendered.width * sx));
      const h = Math.max(1, Math.round(rendered.height * sy));
      const out = await sharp(rendered.buffer).resize(w, h, { fit: "fill" }).ensureAlpha().png().toBuffer();
      fs.writeFileSync(file, out, { mode: 0o600 });
      const info = reg.images[l.index];
      if (info) { info.size = out.length; info.width = w; info.height = h; }
      nextOffsets[l.index] = { x: Math.round(rendered.left * sx), y: Math.round(rendered.top * sy) };
      scaled += 1;
    }
  }

  mutateView(hash, (v) => {
    if (!v.canvasSizes || typeof v.canvasSizes !== "object") v.canvasSizes = {};
    v.canvasSizes[doc.id] = { width, height };
    if (shouldScale) {
      v.offsets = { ...(v.offsets || {}), ...nextOffsets };
      // 变换与影调已烘焙进像素，清空避免二次应用。
      for (const i of doc.layerIndexes) { clearBakedEffects(reg.images[i]); delete v.transforms[i]; delete v.adjustments[i]; }
    }
  });
  if (shouldScale) writeRegistry(hash, reg);
  return { hash, width, height, syncLayers: shouldScale, scaledLayers: scaled, bakedEffects: shouldScale };
}

/** 把当前标签页可见图层合成为单张 PNG，写回会话并注册为 single 图。 */
// ---- 图层管理：新建 / 复制 / 删除 / 落笔像素（画笔 · 图形 · 填充 · 渐变） ----
const EDIT_VIEW_KEYS = ["hidden", "locked", "opacity", "offsets", "transforms", "blends", "adjustments"];

/** 把图层 index 从所有视图状态里摘干净，避免 index 被复用后串上旧状态。 */
function forgetLayerInView(view, index) {
  for (const key of EDIT_VIEW_KEYS) {
    const v = view[key];
    if (Array.isArray(v)) {
      const at = v.indexOf(index);
      if (at >= 0) v.splice(at, 1);
    } else if (v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, String(index))) {
      delete v[String(index)];
    }
  }
  if (Array.isArray(view.order)) view.order = view.order.filter((i) => i !== index);
  if (view.selected === index) view.selected = null;
}

function parseHexColor(input) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(input || "").trim());
  if (!m) return null;
  const hex = m[1];
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
    a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

/**
 * 把标签页统一成 layer-stack 分组，返回分组信息。
 * 单图标签页加图层时会「升级」成分层图：旧条目改成 layer-stack 并分配 group_id，
 * 标签页 id 由 single-N 变成 stack-<groupId>（文档会随之变成「分层图 · 名称」）。
 */
function ensureStackGroup(reg, doc) {
  const positions = doc.layerIndexes || [];
  const existing = doc.kind === "stack" && doc.groupId ? doc.groupId : null;
  const groupId = existing || `grp_${randomUUID().slice(0, 8)}`;
  let maxIndex = -1;
  for (const i of positions) {
    const img = reg.images[i];
    if (!img) continue;
    if (typeof img.group_index === "number") maxIndex = Math.max(maxIndex, img.group_index);
    img.project_id = doc.projectId || doc.id;
    img.group_kind = "layer-stack";
    img.group_id = groupId;
    if (typeof img.group_index !== "number") img.group_index = positions.indexOf(i);
  }
  return { projectId: doc.projectId || doc.id, groupId, nextGroupIndex: maxIndex + 1, docId: `stack-${groupId}`, converted: !existing };
}

function appendLayerEntry(reg, dir, { fileName, buf, width, height, group, name, tool, format = "png", draft = false }) {
  const entry = {
    id: `img_${randomUUID().slice(0, 8)}`,
    file_name: fileName,
    path: path.join(dir, fileName).replace(/\\/g, "/"),
    relative_path: fileName,
    size: buf ? buf.length : 0,
    mime_type: format === "svg" ? "image/svg+xml" : "image/png",
    width, height,
    created_at: new Date().toISOString(),
    tool: tool || "paint",
    prompt: null,
    source: "workbench-layer",
    status: "saved",
    label: name || null,
    group_kind: "layer-stack",
    project_id: group.projectId,
    group_id: group.groupId,
    group_index: group.nextGroupIndex,
  };
  if (format === "svg") entry.format = "svg";
  if (draft) entry.draft = true;
  reg.images.push(entry);
  return reg.images.length - 1;
}

function rgbaToHex(c) {
  if (!c) return null;
  const hex = [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  const a = c.a === undefined || c.a >= 1 ? "" : Math.round(Math.max(0, c.a) * 255).toString(16).padStart(2, "0");
  return `#${hex}${a}`.toUpperCase();
}

/**
 * 新建图层（空白矢量层 / 空白位图层）或复制图层。
 * 新条目一律**追加到 images.json 末尾**——index 是数组下标，插到中间会让其余图层的
 * 偏移/变换/混合/影调全部错位。叠加顺序靠 group_index（+视图 order）表达，不需要动数组。
 *
 * mode:
 *  - "vector"（默认）：新层是 SVG 图层，内容先只在内存里（draft），Ctrl+S 才写 .svg
 *  - "bitmap"：旧行为，立刻落一张空白 PNG
 */
const toneNames = {brightness:"亮度",contrast:"对比度",saturation:"饱和度",hue:"色相",levels:"色阶",curves:"曲线"};
export function singleTone(input) {
  const values=normalizeAdjustments(input);
  const keys=Object.keys(values||{});
  if(keys.length!==1 || !Object.hasOwn(toneNames,keys[0]) || Object.keys(input).length!==1)
    throw Error("每个调整图层只能设置一种调色参数，请叠加多个调整图层");
  return values;
}

export async function addLayer(explicit, options = {}) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const view = getView(hash);
  const snap = readSessionState(hash, view, { inline: false });
  const wanted = options.documentId || snap.activeDocumentId;
  const doc = snap.documents.find((d) => d.id === wanted);
  if (!doc) throw new Error("没有可添加图层的标签页（先生成或导入一张图）");

  const stack = options.stackAdjustment ? singleTone(options.stackAdjustment) : null;
  if(stack && !doc.layerIndexes.includes(options.above)) throw Error("请选择调整图层下方的目标图层");
  const duplicating = options.source === "duplicate";
  const mode = options.mode === "bitmap" ? "bitmap" : "vector";
  let buf = null, svg = null, width, height, name, format = "png";
  if(stack){
    // 透明底仅复用素材归档和版本管理，实际效果在合成时计算。
    width=doc.width||512; height=doc.height||512;
    name=toneNames[Object.keys(stack)[0]];
    buf=await sharpLib()({create:{width,height,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
  }else if(options.source==="image"){
    if(!!options.dataUrl===!!options.sourcePath)throw Error("请选择一张图片，或指定一个本地路径");
    const local=options.sourcePath?resolveImportPath(options.sourcePath):null;
    if(options.sourcePath&&!local)throw Error("找不到要导入的图片");
    const raw=local?fs.readFileSync(local):decodeDataUrl(options.dataUrl).buf;
    const image=sharpLib()(raw,{limitInputPixels:64000000});
    const meta=await image.metadata();
    if(!["png","jpeg","webp"].includes(meta.format))throw Error("图层导入支持 PNG、JPEG 或 WebP");
    const converted=await image.rotate().png().toBuffer({resolveWithObject:true});
    buf=converted.data;width=converted.info.width;height=converted.info.height;
    name=String(options.name||"").trim()||(local?path.parse(local).name:"导入图片");
  }else if (duplicating) {
    const from = Number(options.fromIndex ?? doc.layerIndexes[doc.layerIndexes.length - 1]);
    if (!doc.layerIndexes.includes(from)) throw new Error(`图层 ${from} 不在当前标签页里`);
    const src = reg.images[from];
    if (!src || src.archived === true) throw new Error(`没有可复制的图层：${from}`);
    const srcFile = path.join(dir, path.basename(String(src.file_name || "")));
    if (src.format === "svg") {
      format = "svg";
      svg = (src.draft === true ? draftFor(hash)?.get(from) : null) || null;
      if (!svg) { try { svg = fs.readFileSync(srcFile, "utf8"); } catch { svg = null; } }
      if (!svg) throw new Error("源图层的 SVG 内容读不到，无法复制");
      const dim = svgSize(svg);
      width = dim?.width || Number(src.width) || doc.width || 512;
      height = dim?.height || Number(src.height) || doc.height || 512;
    } else {
      try { buf = fs.readFileSync(srcFile); } catch { throw new Error(`读不到图层文件：${path.basename(srcFile)}`); }
      const dim = pngSize(buf);
      width = dim?.width || Number(src.width) || doc.width || 512;
      height = dim?.height || Number(src.height) || doc.height || 512;
    }
    name = `${src.layer_name || String(src.label || src.file_name || "图层").replace(/\.[^.]+$/, "")} 副本`;
  } else if (mode === "vector") {
    format = "svg";
    width = Math.max(1, Math.min(8192, Number(options.width) || Number(doc.width) || 512));
    height = Math.max(1, Math.min(8192, Number(options.height) || Number(doc.height) || 512));
    svg = emptyVectorSvg(width, height, rgbaToHex(parseHexColor(options.fillColor)));
    name = String(options.name || "").trim() || `图层 ${doc.layerCount + 1}`;
  } else {
    width = Math.max(1, Math.min(8192, Number(options.width) || Number(doc.width) || 512));
    height = Math.max(1, Math.min(8192, Number(options.height) || Number(doc.height) || 512));
    const color = parseHexColor(options.fillColor);
    const sharp = sharpLib();
    buf = await sharp({
      create: { width, height, channels: 4, background: color || { r: 0, g: 0, b: 0, alpha: 0 } },
    }).png().toBuffer();
    name = String(options.name || "").trim() || `图层 ${doc.layerCount + 1}`;
  }

  const group = ensureStackGroup(reg, doc);
  reg.activeProjectId = doc.projectId;
  const safe = String(name).replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "-").slice(0, 40) || "layer";
  const fileName = `layer-${randomUUID().slice(0, 8)}-${safe}${format === "svg" ? ".svg" : ".png"}`;
  const isDraft = format === "svg";
  const index = appendLayerEntry(reg, dir, {
    fileName, buf, width, height, group, name,
    tool:options.source==="image"?"import":undefined,format, draft: isDraft,
  });
  if(stack){
    reg.images[index].layer_name=name;
    reg.images[index].effects={stackAdjustment:stack,mask:{enabled:true,invert:false,points:null}};
  }else if(duplicating){
    const source=reg.images[Number(options.fromIndex ?? doc.layerIndexes.at(-1))];
    if(source.effects?.stackAdjustment)reg.images[index].effects=structuredClone(source.effects);
    else if(source.effects?.brushBase)reg.images[index].effects={brushBase:structuredClone(source.effects.brushBase)};
  }
  if(options.source==="image")reg.images[index].layer_name=name.slice(0,80);
  if (isDraft) draftFor(hash, true).set(index, svg);
  else fs.writeFileSync(path.join(dir, fileName), buf, { mode: 0o600 });
  writeRegistry(hash, reg);

  mutateView(hash, (v) => {
    if(stack){
      const chain=doc.layerIndexes.slice();
      chain.splice(chain.indexOf(options.above)+1,0,index);
      v.order=snap.documents.flatMap(d=>d===doc?chain:d.layerIndexes);
      v.canvasSizes[group.docId]={width,height};
    }else if (Array.isArray(v.order)) v.order.push(index);
    // 单图升级成分层图后 doc id 变了，必须把活动标签页指过去，否则界面停在已消失的标签上。
    if (group.converted && v.canvasSizes[doc.id]) {
      v.canvasSizes[group.docId] = v.canvasSizes[doc.id];
      delete v.canvasSizes[doc.id];
    }
    v.activeDocumentId = group.docId;
    if(options.source==="image"){
      const cw=doc.width||width,ch=doc.height||height;
      const scale=Math.min(1,cw/width,ch/height);
      v.canvasSizes[group.docId]={width:cw,height:ch};
      v.offsets[index]={x:Math.round((cw-width)/2),y:Math.round((ch-height)/2)};
      if(scale<1)v.transforms[index]={scaleX:scale,scaleY:scale,rotation:0};
    }
    v.selected = index;
  });

  return {
    hash, index, fileName, width, height, name, format, draft: isDraft,
    documentId: group.docId, converted: group.converted,
    layerCount: doc.layerCount + 1, duplicated: duplicating,
  };
}

/** 删除图层：归档该条目（PNG 保留在会话目录），index 不变、其余图层状态不受影响。 */
export function renameLayer(explicit, index, value, documentId) {
  const { hash, reg } = readRegistry(explicit);
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error("图层名称须为 1–80 个字符，不能包含控制字符");
  const doc = readDocumentModel(hash).documents.find(d => d.layerIndexes.includes(index));
  if (!reg || !doc || (documentId && doc.id !== documentId)) throw new Error("目标图层不在指定标签页，请刷新后重试");
  reg.images[index].layer_name = name;
  writeRegistry(hash,reg);
  return {index,name,documentId:doc.id};
}

export function deleteLayer(explicit, index) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= reg.images.length) throw new Error(`未知图层：${index}`);
  const img = reg.images[i];
  if (img.archived === true) throw new Error(`图层 ${i} 已删除`);
  const snap = readSessionState(hash, getView(hash), { inline: false });
  const doc = snap.documents.find((d) => d.layerIndexes.includes(i));
  if (!doc) throw new Error(`图层 ${i} 不在任何标签页里`);
  if(!img.effects?.stackAdjustment && doc.layerCount>1 && !doc.layerIndexes.some(j=>j!==i&&!reg.images[j].effects?.stackAdjustment))throw Error("请保留至少一个内容图层");
  if (doc.layerCount <= 1) {
    throw new Error("这是该标签页唯一的图层；整页移除请用 close_bitmap_document");
  }
  img.archived = true;
  img.archived_at = new Date().toISOString();
  img.archived_doc = doc.id;
  img.archived_reason = "layer-deleted";
  writeRegistry(hash, reg);
  mutateView(hash, (v) => forgetLayerInView(v, i));
  return { hash, index: i, documentId: doc.id, name: img.file_name, layerCount: doc.layerCount - 1 };
}

const PAINT_HISTORY_LIMIT = 24;
// 笔触撤销栈：位图存上一版 PNG 字节，矢量存上一版 SVG 文本。进程重启即失效（故意不落盘）。
const paintHistory = new Map();

function pushPaintHistory(hash, item) {
  const stack = paintHistory.get(hash) || [];
  stack.push(item);
  while (stack.length > PAINT_HISTORY_LIMIT) stack.shift();
  paintHistory.set(hash, stack);
  return stack.length;
}

/**
 * 写入图层像素（画笔 / 图形 / 填充 / 渐变统一入口）。
 * 只接受 PNG data URL —— JPEG 会把透明区域压成黑底，落笔必然是 PNG。
 */
export function writeLayerPixels(explicit, index, dataUrl, brushBase) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const i = Number(index);
  const img = reg.images?.[i];
  if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
  if (img.format === "svg") {
    throw new Error(`图层 index=${i} 是矢量（SVG）图层：用 write_layer_svg，或先 rasterize_layer 转成位图再落笔`);
  }
  const decoded = decodeDataUrl(dataUrl);
  if (!/png/i.test(decoded.mime)) throw new Error("只接受 PNG 像素（data:image/png;base64,...）");
  const buf = decoded.buf;
  if (!buf.length) throw new Error("像素为空");
  if (buf.length > 24 * 1024 * 1024) throw new Error("图层像素超过 24MB");
  const dim = pngSize(buf);
  if (!dim || !dim.width || !dim.height) throw new Error("只接受 PNG 像素（data:image/png;base64,...）");
  const fileName = path.basename(String(img.file_name || ""));
  if (!fileName) throw new Error("图层没有文件名");
  const file = path.join(dir, fileName);
  let prev = null;
  try { prev = fs.readFileSync(file); } catch { prev = null; }
  // 无笔迹底图与项目历史共用内容寻址存储，连续画笔操作只保存一次。
  const priorBase=img.effects?.brushBase;
  let nextBase=null;
  if(brushBase==="keep"||(brushBase==="capture"&&priorBase)){
    if(!priorBase||priorBase.width!==dim.width||priorBase.height!==dim.height)throw Error("笔迹底图已改变，请重新加载");
    nextBase=priorBase;
  }else if(brushBase!=null){
    const clean=brushBase==="capture"?{mime:"image/png",buf:prev}:decodeDataUrl(brushBase);
    if(!clean.buf)throw Error("无法取得画笔下的原图");
    const size=pngSize(clean.buf);
    if(clean.mime!=="image/png"||clean.buf.length>24*1024*1024||size?.width!==dim.width||size?.height!==dim.height)
      throw Error("笔迹底图必须为同尺寸的 PNG，最大 24 MB");
    const asset=createHash("sha256").update(clean.buf).digest("hex");
    const target=path.join(path.dirname(seedreamRoot()),"seedream-projects","objects",asset);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    if(!fs.existsSync(target))writeFileAtomic(target,clean.buf);
    nextBase={asset,width:dim.width,height:dim.height,format:"bitmap",ext:".png"};
  }
  writeFileAtomic(file,buf);
  if(nextBase)(img.effects??={}).brushBase=nextBase;
  else if(img.effects)delete img.effects.brushBase;
  if (prev) pushPaintHistory(hash, { index: i, kind: "png", fileName, prev, priorBase });
  img.size = buf.length;
  img.width = dim.width;
  img.height = dim.height;
  img.mime_type = "image/png";
  img.updated_at = new Date().toISOString();
  writeRegistry(hash, reg);
  return {
    hash, index: i, fileName, bytes: buf.length, width: dim.width, height: dim.height, brushBase:nextBase,
    depth: (paintHistory.get(hash) || []).length,
  };
}

/** 撤销上一笔：位图换回上一版 PNG 字节，矢量换回上一版 SVG 文本。 */
export function undoLayerPaint(explicit) {
  const hash = resolveSessionHash(explicit);
  const stack = paintHistory.get(hash);
  if (!stack || !stack.length) return { hash, restored: 0, depth: 0 };
  const dir = path.join(seedreamRoot(), hash);
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8")); } catch { reg = null; }
  // 图层被删 / 被栅格化之后，旧格式的历史就作废：别把 SVG 内容写回 PNG 图层上
  while (stack.length) {
    const top = stack[stack.length - 1];
    const img = reg?.images?.[top.index];
    const dead = !img || img.archived === true || (top.kind === "svg" && img.format !== "svg");
    if (!dead) break;
    stack.pop();
  }
  if (!stack.length) return { hash, restored: 0, depth: 0 };
  const item = stack.pop();
  const { index, prev } = item;
  if (item.kind === "svg") {
    const drafts = draftFor(hash, true);
    drafts.set(index, prev);
    try {
      const live = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
      const img = live.images?.[index];
      if (img) {
        const dim = svgSize(prev);
        img.format = "svg";
        img.draft = true;
        img.size = Buffer.byteLength(prev, "utf8");
        img.mime_type = "image/svg+xml";
        if (dim) { img.width = dim.width; img.height = dim.height; }
        writeRegistry(hash, live);
      }
    } catch { /* 注册表读不到不影响内容回滚 */ }
    return { hash, index, kind: "svg", restored: 1, depth: stack.length };
  }
  const { fileName } = item;
  fs.writeFileSync(path.join(dir, fileName), prev, { mode: 0o600 });
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
    const img = reg.images?.[index];
    if (img) {
      const dim = pngSize(prev);
      if(item.priorBase)(img.effects??={}).brushBase=item.priorBase;
      else if(img.effects)delete img.effects.brushBase;
      img.size = prev.length;
      if (dim) { img.width = dim.width; img.height = dim.height; }
      writeRegistry(hash, reg);
    }
  } catch { /* 注册表读不到不影响像素回滚 */ }
  return { hash, index, kind: "png", fileName, restored: 1, depth: stack.length };
}

/**
 * 写入矢量图层内容（SVG 文本）。
 * 只进内存（草稿）——标签页会显示 *，`save_bitmap_documents` / Ctrl+S 才写 .svg 文件。
 * 传进来的 SVG 必须自带 width/height（或 viewBox），尺寸决定图层像素大小。
 */
export function writeLayerSvg(explicit, index, svg) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const i = Number(index);
  const img = reg.images?.[i];
  if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
  if (img.format !== "svg") {
    throw new Error(`图层 index=${i} 是位图图层：用 write_layer_pixels；想改成矢量请 add_layer {mode:"vector"}`);
  }
  const text = String(svg || "");
  if (!/<svg[\s>]/i.test(text)) throw new Error("svg 必须是完整的 <svg>…</svg> 文本");
  if (text.length > 8 * 1024 * 1024) throw new Error("SVG 内容超过 8MB");
  const dim = svgSize(text);
  if (!dim) throw new Error("SVG 缺少 width/height 或 viewBox，无法确定图层尺寸");

  const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
  const drafts = draftFor(hash, true);
  const prev = drafts.has(i)
    ? drafts.get(i)
    : (() => { try { return fs.readFileSync(path.join(dir, fileName), "utf8"); } catch { return null; } })();
  drafts.set(i, text);
  if (prev) pushPaintHistory(hash, { index: i, kind: "svg", prev });

  img.format = "svg";
  img.draft = true;
  img.file_name = fileName;
  img.size = Buffer.byteLength(text, "utf8");
  img.mime_type = "image/svg+xml";
  img.width = dim.width;
  img.height = dim.height;
  img.updated_at = new Date().toISOString();
  writeRegistry(hash, reg);
  return {
    hash, index: i, fileName, width: dim.width, height: dim.height,
    bytes: img.size, draft: true, depth: (paintHistory.get(hash) || []).length,
  };
}

/**
 * 读某个矢量图层当前的 SVG 文本：草稿优先，其次文件。
 * 元素级工具（改一个图形）都从这里出发，避免整层覆盖。
 */
export function readLayerSvg(explicit, index) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const i = Number(index);
  const img = reg.images?.[i];
  if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
  if (img.format !== "svg") {
    throw new Error(`图层 index=${i} 是位图图层：矢量元素工具只作用于 SVG 图层（add_layer {mode:"vector"} 新建）`);
  }
  const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
  const draft = draftFor(hash)?.get(i);
  const width = Number(img.width) || null;
  const height = Number(img.height) || null;
  if (typeof draft === "string") return { hash, index: i, fileName, svg: draft, draft: true, width, height };
  try {
    return { hash, index: i, fileName, svg: fs.readFileSync(path.join(dir, fileName), "utf8"), draft: false, width, height };
  } catch {
    throw new Error(`图层 index=${i} 的 SVG 内容读不到（草稿已随进程消失，文件也不存在）：请在界面里重新保存一次`);
  }
}

function loadEditableVector(explicit, index) {
  const info = readLayerSvg(explicit, index);
  const model = parseVectorModel(info.svg, info.width, info.height);
  if (!model.embedded) {
    throw new Error(`图层 index=${info.index} 的 SVG 里没有元素模型（不是本工作台生成的矢量层）：用 write_layer_svg 整体替换，或先 rasterize_layer 转位图`);
  }
  return { info, model };
}

function commitVectorModel(info, model, extra = {}) {
  const missing = missingSnapshots(model);
  if (missing.length) {
    throw new Error(`图层里还有没元素快照的文字（${missing.join(", ")}）：先在界面里保存一次（Ctrl+S）补上快照，再做元素级编辑`);
  }
  const svg = vectorSvgText(model);
  const saved = writeLayerSvg(info.hash, info.index, svg);
  return {
    ...saved,
    elements: model.elements.map((el, i) => describeElement(el, i)),
    elementCount: model.elements.length,
    ...extra,
  };
}

/** 列出图层里的图形元素（Agent 先看这个，才知道要改哪个 elementId）。 */
export function listVectorElements(explicit, index) {
  const info = readLayerSvg(explicit, index);
  const model = parseVectorModel(info.svg, info.width, info.height);
  return {
    hash: info.hash, index: info.index, fileName: info.fileName, draft: info.draft,
    width: model.w, height: model.h, embedded: model.embedded,
    elementCount: model.elements.length,
    elements: model.elements.map((el, i) => describeElement(el, i)),
    missingSnapshots: missingSnapshots(model),
    note: model.embedded ? null : "该 SVG 没有元素模型：只能用 write_layer_svg 整体替换",
  };
}

export function addVectorElement(explicit, index, spec) {
  const { info, model } = loadEditableVector(explicit, index);
  const el = makeElement(spec, model);
  return commitVectorModel(info, model, { added: describeElement(el, model.elements.length - 1) });
}

export function updateVectorElement(explicit, index, elementId, patch) {
  const { info, model } = loadEditableVector(explicit, index);
  const el = findElement(model, elementId);
  if (!el) throw new Error(`没有元素 ${elementId}：先 list_vector_elements 看当前元素`);
  const { before } = updateElement(el, patch);
  return commitVectorModel(info, model, {
    updated: describeElement(el, elementIndex(model, elementId)),
    before: describeElement(before, -1),
  });
}

export function moveVectorElement(explicit, index, elementId, dx, dy) {
  const { info, model } = loadEditableVector(explicit, index);
  const el = findElement(model, elementId);
  if (!el) throw new Error(`没有元素 ${elementId}：先 list_vector_elements 看当前元素`);
  moveElement(el, dx, dy);
  return commitVectorModel(info, model, { moved: describeElement(el, elementIndex(model, elementId)) });
}

export function deleteVectorElement(explicit, index, elementId) {
  const { info, model } = loadEditableVector(explicit, index);
  const removed = removeElement(model, elementId);
  return commitVectorModel(info, model, { removed: describeElement(removed, -1) });
}

/** 删多个元素；返回剩余数量。 */
export function deleteVectorElements(explicit, index, elementIds) {
  const { info, model } = loadEditableVector(explicit, index);
  const ids = new Set((elementIds || []).map(String));
  if (!ids.size) throw new Error("elementIds 至少要一个");
  const removed = model.elements.filter((e) => ids.has(e.id)).map((e) => describeElement(e, -1));
  if (!removed.length) throw new Error("没有找到这些 elementId");
  model.elements = model.elements.filter((e) => !ids.has(e.id));
  return commitVectorModel(info, model, { removed, requested: [...ids] });
}

/** 批量变形：平移 (dx,dy) + 以 (ox,oy) 为中心的缩放 + 追加旋转角。 */
export function transformVectorElements(explicit, index, args = {}) {
  const { info, model } = loadEditableVector(explicit, index);
  const ids = new Set((args.elementIds || []).map(String));
  if (!ids.size) throw new Error("elementIds 至少要一个");
  const chosen=model.elements.filter(e=>ids.has(e.id));
  if(!chosen.length||chosen.length!==ids.size)throw Error("部分 SVG 元素已不存在，请重新选择");
  const groups=new Set(chosen.map(e=>e.groupId).filter(Boolean));
  const targets=model.elements.filter(e=>ids.has(e.id)||groups.has(e.groupId));
  if(args.operation==="group"||args.operation==="ungroup"){
    if(targets.length<2)throw Error("请至少选择两个 SVG 元素");
    if(args.operation==="ungroup"&&(groups.size!==1||targets.some(el=>!el.groupId)))throw Error("请选择同一个组");
    const groupId=args.operation==="group"?"g-"+randomUUID():null;
    for(const el of targets){
      if(groupId)el.groupId=groupId;
      else delete el.groupId;
    }
    return commitVectorModel(info,model,{operation:args.operation,groupId,elementIds:targets.map(e=>e.id)});
  }
  if(args.operation&&args.operation!=="transform")throw Error("未知的 SVG 编组操作");
  const dx = Number(args.dx) || 0, dy = Number(args.dy) || 0;
  const sx = args.sx === undefined ? 1 : Number(args.sx);
  const sy = args.sy === undefined ? 1 : Number(args.sy);
  let ox=Number(args.ox)||0,oy=Number(args.oy)||0;
  const rotation=Number(args.rotation)||0;
  const oneGroup=groups.size===1 && targets.every(e=>e.groupId);
  if(oneGroup && (args.ox===undefined||args.oy===undefined)){
    const bounds=targets.map(el=>{
      const b=elementBBox(el),c=elementCenter(el),r=(el.rot||0)*Math.PI/180;
      if(!b)return null;
      const w=(Math.abs(Math.cos(r))*b.width+Math.abs(Math.sin(r))*b.height)/2;
      const h=(Math.abs(Math.sin(r))*b.width+Math.abs(Math.cos(r))*b.height)/2;
      const x=c.x+(Number(el.tx)||0),y=c.y+(Number(el.ty)||0);
      return {left:x-w,right:x+w,top:y-h,bottom:y+h};
    }).filter(Boolean);
    if(bounds.length){
      if(args.ox===undefined)ox=(Math.min(...bounds.map(b=>b.left))+Math.max(...bounds.map(b=>b.right)))/2;
      if(args.oy===undefined)oy=(Math.min(...bounds.map(b=>b.top))+Math.max(...bounds.map(b=>b.bottom)))/2;
    }
  }
  if (!(sx > 0) || !(sy > 0)) throw new Error("sx / sy 必须大于 0");
  const before = targets.map((e) => ({ id: e.id, bbox: elementBBox(e) }));
  for (const el of targets) {
    const tx=Number(el.tx)||0, ty=Number(el.ty)||0;
    if (sx !== 1 || sy !== 1) scaleElementGeometry(el, sx, sy, ox-tx, oy-ty);
    let mx=dx, my=dy;
    if (rotation) {
      if (oneGroup || (args.ox !== undefined && args.oy !== undefined)) {
        const c=elementCenter(el), u=c.x+tx-ox, v=c.y+ty-oy, r=rotation*Math.PI/180;
        mx+=u*(Math.cos(r)-1)-v*Math.sin(r);
        my+=v*(Math.cos(r)-1)+u*Math.sin(r);
      }
      rotateElement(el, (Number(el.rot) || 0) + rotation);
    }
    if (mx || my) moveElement(el,mx,my);
  }
  return commitVectorModel(info, model, {
    transformed: targets.map((e, i) => ({ ...describeElement(e, model.elements.indexOf(e)), before: before[i] })),
  });
}

/** 多图形布尔：产物作为一个/多个 polygon 元素写回同层，原图形被移除。 */
export function booleanVectorElements(explicit, index, elementIds, operation) {
  const { info, model } = loadEditableVector(explicit, index);
  const ids = new Set((elementIds || []).map(String));
  const targets = model.elements.filter((e) => ids.has(e.id));
  if (targets.length < 2) throw new Error("至少选中两个图形才能做布尔运算");
  const specs = booleanCombine(targets, operation);
  model.elements = model.elements.filter((e) => !ids.has(e.id));
  const added = specs.map((spec) => {
    const el = { ...spec, id: nextElementId(model), tx: 0, ty: 0 };
    model.elements.push(el);
    return describeElement(el, model.elements.length - 1);
  });
  return commitVectorModel(info, model, { added, removedIds: [...ids], operation });
}

/**
 * 把内存里的矢量草稿写进磁盘（Ctrl+S）。
 * 一次把所有 draft 图层落成 .svg，然后清空草稿、去掉 draft 标记；标签页上的 * 随之消失。
 */
export async function saveDocuments(explicit, opts = {}) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const drafts = draftFor(hash);
  const saved = [];
  if (!drafts || !drafts.size) return { hash, saved, total: 0, documentId: opts.documentId || null };

  let only = null;
  if (opts.documentId) {
    const snap = readSessionState(hash, getView(hash), { inline: false });
    const doc = snap.documents.find((d) => d.id === String(opts.documentId));
    if (!doc) throw new Error(`未知标签页: ${opts.documentId}`);
    only = new Set(doc.layerIndexes);
  }

  // 落盘前先确认每份 SVG 真能被解析（libvips/librsvg）：宁可报错，也别往磁盘写坏文件
  const sharp = sharpLib();
  for (const [i, text] of [...drafts]) {
    const img = reg.images?.[i];
    // 图层已被删 / 已被转成位图：这份草稿作废，别再写回去
    if (!img || img.archived === true || img.format !== "svg") { drafts.delete(i); continue; }
    if (only && !only.has(i)) continue;
    try { await sharp(Buffer.from(text, "utf8")).metadata(); }
    catch (e) { throw new Error(`图层 index=${i} 的 SVG 无法解析，未写入磁盘：${e.message}`); }
  }

  for (const [i, text] of [...drafts]) {
    const img = reg.images?.[i];
    if (!img || img.archived === true || img.format !== "svg") { drafts.delete(i); continue; }
    if (only && !only.has(i)) continue;
    const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
    const file = path.join(dir, fileName);
    // 先写 .part 再改名：中途崩掉不会留下半截 SVG 被当成成品
    writeFileAtomic(file, text);
    const dim = svgSize(text);
    img.format = "svg";
    delete img.draft; delete img.saved_draft;
    img.file_name = fileName;
    img.path = file.replace(/\\/g, "/");
    img.relative_path = fileName;
    img.size = Buffer.byteLength(text, "utf8");
    img.mime_type = "image/svg+xml";
    if (dim) { img.width = dim.width; img.height = dim.height; }
    img.saved_at = new Date().toISOString();
    saved.push({ index: i, fileName, bytes: img.size, width: img.width || null, height: img.height || null });
    drafts.delete(i);
  }
  if (saved.length) writeRegistry(hash, reg);
  return { hash, saved, total: saved.length, documentId: opts.documentId || null };
}

/**
 * 矢量层转位图：SVG 按图层尺寸栅格化成 PNG，之后就能用填充 / 布尔运算 / 裁剪。
 * 原来的 .svg 文件保留在会话目录（不删）。
 */
export function originalsDir(dir){
  const target=path.join(workspace()?.directory||dir,"原始图");
  fs.mkdirSync(target,{recursive:true});
  if(fs.lstatSync(target).isSymbolicLink())throw Error("原始图目录不能是链接");
  fs.accessSync(target,fs.constants.W_OK);
  return target;
}

export function archiveOriginal(dir,stem,ext,bytes){
  return writeFileAtomic(path.join(originalsDir(dir),stem+ext),bytes);
}

export async function rasterizeLayer(explicit, index) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg) throw new Error("会话或 images.json 不存在");
  const i = Number(index);
  const img = reg.images?.[i];
  if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
  if (img.format !== "svg") throw new Error(`图层 index=${i} 已经是位图，不需要栅格化`);
  const fileName0 = path.basename(String(img.file_name || `layer-${i}.svg`));
  let text = draftFor(hash)?.get(i) || null;
  if (!text) { try { text = fs.readFileSync(path.join(dir, fileName0), "utf8"); } catch { text = null; } }
  if (!text) throw new Error("读不到该图层的 SVG 内容（草稿可能随进程重启丢了）");
  const dim = svgSize(text) || { width: Number(img.width) || 512, height: Number(img.height) || 512 };
  const sharp = sharpLib();
  const buf = await sharp(Buffer.from(text, "utf8"), { density: 72 })
    .resize(dim.width, dim.height, { fit: "fill" })
    .png()
    .toBuffer();
  const stem = fileName0.replace(/\.[^.]+$/, "");
  const key="栅格化-"+Date.now()+"-"+randomUUID().slice(0,8);
  const originalPath=archiveOriginal(dir,key,".png",buf);
  const sourcePath=archiveOriginal(dir,key,".svg",text);
  const fileName = "layer-"+key+".png";
  fs.writeFileSync(path.join(dir, fileName), buf, { mode: 0o600 });
  img.layer_name ||= img.label || stem;
  img.previous_file_name = fileName0;
  img.file_name = fileName;
  img.path = path.join(dir, fileName).replace(/\\/g, "/");
  img.relative_path = fileName;
  img.size = buf.length;
  img.mime_type = "image/png";
  img.width = dim.width;
  img.height = dim.height;
  img.updated_at = new Date().toISOString();
  delete img.format;
  delete img.draft;
  writeRegistry(hash, reg);
  draftFor(hash)?.delete(i);
  return { hash, index: i, fileName, width: dim.width, height: dim.height, bytes: buf.length, originalPath, sourcePath, from: fileName0 };
}

/**
 * 合并为单图 = 原地压平当前标签页：
 *   可见图层按叠加顺序 / 透明度 / 画布内位置合成一张 PNG → 原图层条目全部归档（文件保留、不再显示）
 *   → 草稿丢弃 → 撤销历史清空。
 * 所以压平之后这一页只剩一张位图：不能再分层修改，也不能撤回（要改就基于这张单图重画）。
 * 标签页的名字与位置沿用原来的（doc_name / doc_order），不会跳到最右边变成新标签。
 */
export async function mergeLayersToSingle(explicit, documentId, name) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
  const snap = readSessionState(hash, getView(hash), { inline: false });
  const doc = snap.documents.find((d) => d.id === (documentId || snap.activeDocumentId));
  if (!doc) throw new Error("未知标签页");
  const total = doc.layerIndexes.length;
  if (total < 2) {
    throw new Error(`标签页「${doc.name}」只有 ${total} 个图层，没有可合并的内容（单层要转位图请用 rasterize_layer）`);
  }
  const hidden = doc.layerIndexes.filter((i) => {
    const l = snap.layers.find((x) => x.index === i);
    return !l || l.visible === false;
  }).length;
  const composite = await compositeVisibleLayers(dir, snap, doc);
  if (!composite) throw new Error("没有可见图层可合并：先把要合并的图层打开可见");

  const safe = String(name || doc.name || "合并图").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || "merged";
  const fileName = `merged-${randomUUID().slice(0, 8)}-${safe}.png`;
  const filePath = path.join(dir, fileName);
  // 先落盘再改文案：合并图写不出来就什么都不动，不留半成品状态。
  writeFileAtomic(filePath, composite.buffer);

  const newIndex = reg.images.length;
  reg.images.push({
    id: `img_${randomUUID().slice(0, 8)}`, file_name: fileName,
    path: filePath.replace(/\\/g, "/"), relative_path: fileName,
    size: composite.buffer.length, mime_type: "image/png",
    width: composite.width, height: composite.height,
    created_at: new Date().toISOString(),
    tool: "merged", prompt: null, source: "local-merge", status: "saved",
    group_id: null, group_kind: "single", group_index: 0,
    doc_name: doc.name, doc_order: Number.isFinite(doc.order) ? doc.order : null,
    project_id: doc.projectId || doc.id,
    flattened_from: doc.id,
  });

  reg.activeProjectId = doc.projectId;
  let archived = 0, droppedDrafts = 0;
  for (const index of doc.layerIndexes) {
    const img = reg.images[index];
    if (!img || img.archived === true) continue;
    img.archived = true;
    img.archived_at = new Date().toISOString();
    img.archived_doc = doc.id;
    img.archived_reason = "merged-flat";
    if (draftFor(hash)?.has(index)) droppedDrafts += 1;
    dropDraft(hash, index);   // 图层没了，草稿不能留（标签页上的 * 也随之消失）
    archived += 1;
  }
  writeRegistry(hash, reg);

  // 清掉指向已归档图层的视图状态，别让 hidden / opacity 这些键无限累积。
  mutateView(hash, (v) => {
    for (const index of doc.layerIndexes) {
      if (Array.isArray(v.hidden)) v.hidden = v.hidden.filter((i) => i !== index);
      if (Array.isArray(v.locked)) v.locked = v.locked.filter((i) => i !== index);
      if (Array.isArray(v.order)) v.order = v.order.filter((i) => i !== index);
      for (const key of ["opacity", "offsets", "transforms", "blends", "adjustments"]) {
        if (v[key] && typeof v[key] === "object") delete v[key][index];
      }
    }
    if (v.selected != null && doc.layerIndexes.includes(v.selected)) v.selected = null;
    if (v.selection?.documentId === doc.id) v.selection = null;
    if (v.canvasSizes && Object.prototype.hasOwnProperty.call(v.canvasSizes, doc.id)) delete v.canvasSizes[doc.id];
    v.activeDocumentId = null;
  });

  // 压平后标签页 id 由新图层决定（single-<index>）：重建一次模型把它捞出来。
  const after = readSessionState(hash, getView(hash), { inline: false });
  const newDoc = after.documents.find((d) => d.layerIndexes.includes(newIndex)) || null;
  const mergedDocId = newDoc?.id || null;
  mutateView(hash, (v) => {
    v.activeDocumentId = mergedDocId;
    if (mergedDocId) {
      v.canvasSizes = v.canvasSizes || {};
      v.canvasSizes[mergedDocId] = { width: composite.width, height: composite.height };
    }
  });

  // 不可撤回：历史快照里存着已归档图层的 index，留着只会让撤销把空图层拉回来。
  clearEditHistory(hash);

  return {
    hash, documentId: mergedDocId, index: newIndex, fileName,
    width: composite.width, height: composite.height,
    mergedFrom: composite.mergedFrom, archived, hidden, droppedDrafts, flattened: true,
  };
}

/**
 * 把一张图层缓冲裁剪到画布范围内（sharp composite 不接受负 left/top，也不该把画布外的像素算进去）。
 * 完全在画布外时返回 null。
 */
async function clipToCanvas(sharp, buf, left, top, W, H) {
  const meta = await sharp(buf).metadata();
  const x0 = Math.max(0, -left), y0 = Math.max(0, -top);
  const x1 = Math.min(meta.width, W - left), y1 = Math.min(meta.height, H - top);
  if (x1 <= x0 || y1 <= y0) return null;
  let piece = buf;
  if (x0 || y0 || x1 !== meta.width || y1 !== meta.height) {
    piece = await sharp(buf).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 }).png().toBuffer();
  }
  return { input: piece, left: Math.max(0, left), top: Math.max(0, top) };
}

/** 合成当前标签页可见图层（叠加顺序 + 变换 + 影调 + 混合模式 + 透明度），不落盘。 */
async function toneComposite(sharp,buf,values,mask,opacity,width,height) {
  const adjusted=await applyAdjustmentsToBuffer(sharp,buf,values);
  const needsMask=mask?.enabled&&(mask.points||mask.strokes?.length);
  if(!needsMask && mask?.enabled && mask.invert)return buf;
  if(!needsMask && opacity===1)return adjusted;
  const rgba=input=>sharp(input).toColourspace("srgb").ensureAlpha().raw().toBuffer();
  const [before,after,alpha]=await Promise.all([rgba(buf),rgba(adjusted),
    needsMask?sharp(maskSvg(mask,{width,height})).extractChannel(3).raw().toBuffer():null]);
  for(let i=0;i<width*height;i++){
    const weight=opacity*(alpha?(mask.invert?255-alpha[i]:alpha[i])/255:1);
    for(let j=i*4;j<i*4+3;j++)before[j]=Math.round(before[j]+(after[j]-before[j])*weight);
  }
  return sharp(before,{raw:{width,height,channels:4}}).png().toBuffer();
}

async function compositeVisibleLayers(dir, snap, doc) {
  // Group before filtering visibility: a hidden base must hide its clipped siblings.
  const groups=[];
  for(const i of doc.layerIndexes){
    const l=snap.layers.find(l=>l.index===i);
    if(!l)continue;
    const prior=groups.at(-1);
    if(l.effects?.clipped && prior && !prior.base.effects?.stackAdjustment)prior.clips.push(l);
    else groups.push({base:l,clips:[]});
  }
  const sharp = sharpLib();
  const W = doc.width || 512, H = doc.height || 512;
  const composites = [];
  async function flatten(){
    const blank={create:{width:W,height:H,channels:4,background:{r:0,g:0,b:0,alpha:0}}};
    try{return await sharp(blank).composite(composites).png().toBuffer();}
    catch{return sharp(blank).composite(composites.map(({blend,...piece})=>blend==="dest-out"?{...piece,blend}:piece)).png().toBuffer();}
  }
  let mergedFrom=0;
  for (const {base:l,clips} of groups) {
    if(l.visible===false)continue;
    try {
      if(l.effects?.stackAdjustment){
        if(!composites.length || l.opacity===0)continue;
        const lower=await flatten();
        const result=await toneComposite(sharp,lower,l.effects.stackAdjustment,l.effects.mask,l.opacity??1,W,H);
        composites.splice(0,composites.length,{input:result,left:0,top:0});
        continue;
      }
      const rendered = await renderLayerBuffer(sharp, dir, l);
      if (!rendered) throw new Error("无法读取图层像素");
      let buf = rendered.buffer;
      const opacity = typeof l.opacity === "number" ? l.opacity : 1;
      if (opacity < 1) buf = await scaleAlpha(sharp, buf, opacity);
      const placed = await clipToCanvas(sharp, buf, rendered.left, rendered.top, W, H);
      if (!placed) continue;
      if(mergedFrom && l.effects?.mask?.enabled && l.effects.mask.below){
        const cut=await renderLayerBuffer(sharp,dir,l,true);
        const erased=await clipToCanvas(sharp,opacity<1?await scaleAlpha(sharp,cut.buffer,opacity):cut.buffer,cut.left,cut.top,W,H);
        if(erased)composites.push({...erased,blend:"dest-out"});
      }
      const overlays=[];
      for(const clip of clips){
        if(clip.visible===false)continue;
        const upper=await renderLayerBuffer(sharp,dir,clip);
        if(!upper)throw Error("无法读取剪切层 "+clip.name);
        const pixels=clip.opacity<1?await scaleAlpha(sharp,upper.buffer,clip.opacity):upper.buffer;
        const piece=await clipToCanvas(sharp,pixels,upper.left,upper.top,W,H);
        if(piece)overlays.push({...piece,blend:clip.blend && clip.blend!=="normal" ? (SHARP_BLEND[clip.blend]||clip.blend) : "over"});
      }
      if(overlays.length){
        // Blend against the base RGB in isolation, then restore its exact alpha once.
        const blank={create:{width:W,height:H,channels:4,background:"#00000000"}};
        const base=await sharp(blank).composite([placed]).png().toBuffer();
        const opaque=await sharp(base).removeAlpha().png().toBuffer();
        const painted=await sharp(opaque).composite(overlays).png().toBuffer();
        placed.input=await sharp(painted).ensureAlpha().composite([{input:base,blend:"dest-in"}]).png().toBuffer();
        placed.left=placed.top=0;
        mergedFrom+=overlays.length;
      }
      mergedFrom++;
      const blend = l.blend && l.blend !== "normal" ? (SHARP_BLEND[l.blend] || l.blend) : "over";
      composites.push({ ...placed, blend });
    } catch (e) { throw new Error("合成图层失败 "+l.name+": "+e.message); }
  }
  if (!composites.length) return null;
  const buffer=await flatten();
  return { buffer, width: W, height: H, mergedFrom };
}

/** 按比例缩放整张图的 alpha（图层透明度）。 */
async function scaleAlpha(sharp, buf, opacity) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  for (let i = 0; i < data.length; i += ch) data[i + 3] = Math.round(data[i + 3] * opacity);
  return sharp(data, { raw: { width: info.width, height: info.height, channels: ch } }).png().toBuffer();
}

/**
 * 取图给 Agent 作为参考：三种粒度
 *  - single：标签页本身就是单图 → 返回该 PNG
 *  - layers：该标签页的每一层 PNG（多图参考 / 逐层观察）
 *  - merged：把该标签页可见层合并成一张参考单图（临时文件，不注册进 images.json，不新增标签页）
 *  - layer：只取指定 index 的那一层
 *  - auto（默认）：单图标签页按 single、分层图按 merged
 */
export async function getImageRefs(explicit, opts = {}) {
  const { hash, dir } = readRegistry(explicit);
  if (!hash) throw new Error("会话不存在");
  const snap = readSessionState(hash, getView(hash), { inline: false });
  if (!snap.documents.length) throw new Error("当前会话没有图片");
  const doc = opts.documentId
    ? snap.documents.find((d) => d.id === String(opts.documentId))
    : snap.documents.find((d) => d.id === snap.activeDocumentId);
  if (!doc) throw new Error(`未知标签页: ${opts.documentId}`);
  const inline = opts.inline !== false;
  const hasLayer = opts.layerIndex !== undefined && opts.layerIndex !== null;
  const requested = opts.mode && opts.mode !== "auto" ? String(opts.mode) : null;
  const mode = requested || (doc.kind === "stack" ? "merged" : "single");

  if (mode === "single" && doc.kind === "stack") {
    throw new Error("该标签页是分层图，没有成品单图：请用 mode=merged 取合并单图，或 mode=layers 取每一层");
  }
  if (mode === "layer" && !hasLayer) throw new Error("mode=layer 需要同时给 layerIndex");
  if (mode === "layers" && !doc.layerIndexes.length) throw new Error("该标签页没有图层");

  const pageLayers = snap.layers.filter((l) => doc.layerIndexes.includes(l.index));
  let picked;
  if (mode === "layer") {
    const one = pageLayers.find((l) => l.index === Number(opts.layerIndex));
    if (!one) throw new Error(`图层 index=${opts.layerIndex} 不属于该标签页`);
    if(one.effects?.stackAdjustment)throw Error('独立调整图层没有单独的图像，请用 mode=merged 获取合成结果');
    picked = [one];
  } else if (mode === "layers") {
    picked = pageLayers.filter(l=>!l.effects?.stackAdjustment);
  } else if (mode === "single") {
    picked = pageLayers.slice(0, 1);
  } else {
    picked = [];
  }

  const images = await Promise.all(picked.map((l) => layerImageDescriptor(dir, l, inline)));
  let merged = null;
  if (mode === "merged") {
    const composite = await compositeVisibleLayers(dir, snap, doc);
    if (!composite) throw new Error("该标签页没有可见图层可合并");
    const fileName = `ref-merge-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}.png`;
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, composite.buffer, { mode: 0o600 });
    merged = {
      fileName, path: file.replace(/\\/g, "/"), width: composite.width, height: composite.height,
      from: composite.mergedFrom, bytes: composite.buffer.length, registered: false,
      base64: inline && composite.buffer.length <= MAX_INLINE_BYTES ? composite.buffer.toString("base64") : null,
    };
  }

  return {
    sessionHash: hash, documentId: doc.id, tabLabel: doc.tabLabel || null,
    pageName: doc.name, pageKind: doc.kind, mode,
    canvas: { width: doc.width, height: doc.height },
    totalPages: snap.documents.length, pageLayerCount: pageLayers.length,
    images, merged,
    note: merged
      ? "merged 是本次临时生成的参考单图，未注册到 images.json，不新增标签页/图层。"
      : "images 是标签页内真实存在的图层 PNG，可直接作为参考图使用。",
  };
}

/**
 * 图层 → 参考图描述。模型只吃位图：矢量（SVG）图层先栅格化成 PNG 临时文件再交出去
 * ——返回的 fileName/path 都指向那张 PNG，sourceFileName 才是原始的 .svg。
 */
async function layerImageDescriptor(dir, layer, inline) {
  let fileName = layer.fileName;
  let file = layerFile(dir, layer);
  let mime = layer.mime;
  let rasterized = false;
  if (layer.format === "svg") {
    let text = layer.svg || null;
    if (!text) { try { text = fs.readFileSync(file, "utf8"); } catch { text = null; } }
    if (!text) throw new Error(`图层 index=${layer.index} 的 SVG 内容读不到`);
    const sharp = sharpLib();
    const buf = await sharp(Buffer.from(text, "utf8"), { density: 72 }).png().toBuffer();
    fileName = `ref-svg-${layer.index}-${randomUUID().slice(0, 6)}.png`;
    file = path.join(dir, fileName);
    fs.writeFileSync(file, buf, { mode: 0o600 });
    mime = "image/png";
    rasterized = true;
  }
  const out = {
    layerIndex: layer.index, name: layer.name, fileName,
    path: file.replace(/\\/g, "/"), mime,
    format: layer.format || "png",
    sourceFileName: rasterized ? layer.fileName : undefined,
    draft: layer.draft === true,
    width: layer.width, height: layer.height,
    offsetX: layer.offsetX || 0, offsetY: layer.offsetY || 0,
    rotation: layer.rotation || 0, scaleX: layer.scaleX ?? 1, scaleY: layer.scaleY ?? 1,
    blend: layer.blend || "normal", adjustments: layer.adjustments || null,
    visible: layer.visible !== false, bytes: 0, base64: null,
  };
  try {
    const size = fs.statSync(file).size;
    out.bytes = size;
    if (inline && size <= MAX_INLINE_BYTES) out.base64 = fs.readFileSync(file).toString("base64");
  } catch { /* 文件缺失时只返回路径 */ }
  return out;
}

function sniffMime(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString("ascii") === "PNG") return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.subarray(0, 3).toString("ascii") === "GIF") return "image/gif";
  if (buf[0] === 0x42 && buf[1] === 0x4d) return "image/bmp";
  return null;
}

/**
 * 用新图替换某个图层：index 与图层数量保持不变，只换该层的图片文件。
 * 保留分组元数据（group_id / group_kind / group_index），所以标签页结构与叠加位置不变。
 * source 支持本地绝对路径（Agent 生成后落盘的文件）或 data URL。
 */
export async function replaceLayerImage(explicit, opts = {}) {
  const { hash, dir, reg } = readRegistry(explicit);
  if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
  const i = Number(opts.index);
  if (!Number.isInteger(i) || i < 0 || i >= reg.images.length) throw new Error(`未知图层 index: ${opts.index}`);
  const info = reg.images[i];
  if (info.archived === true) throw new Error("该图层已归档（合并后不再显示），不能替换");

  let buf = null, mime = null;
  if (opts.dataUrl) {
    ({ buf, mime } = decodeDataUrl(opts.dataUrl));
  } else if (opts.sourcePath) {
    const src = path.resolve(workspace()?.directory||process.cwd(),String(opts.sourcePath));
    if (!fs.existsSync(src)) throw new Error(`新图文件不存在: ${src}`);
    buf = fs.readFileSync(src);
    mime = sniffMime(buf) || MIME_BY_EXT[path.extname(src).toLowerCase()] || "image/png";
  } else {
    throw new Error("需要 sourcePath（本地图片路径）或 dataUrl");
  }
  if (!buf || !buf.length) throw new Error("新图为空");

  const sharp = sharpLib();
  let meta;
  try { meta = await sharp(buf).metadata(); }
  catch { throw new Error("新图无法解码，仅支持 PNG/JPEG/WebP/GIF/BMP"); }
  const ext = EXT_BY_MIME[mime] || (meta.format === "jpeg" ? ".jpg" : `.${meta.format || "png"}`);
  const stem = String(info.file_name || `layer-${i}`).replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || `layer-${i}`;
  const fileName = `${stem}-r${randomUUID().slice(0, 8)}${ext}`;
  const file = path.join(dir, fileName);
  fs.writeFileSync(file, buf, { mode: 0o600 });

  const previous = String(info.file_name || "");
  info.previous_file_name = previous;
  if(info.effects)delete info.effects.brushBase;
  info.file_name = fileName;
  info.path = file.replace(/\\/g, "/");
  info.relative_path = fileName;
  info.size = buf.length;
  info.mime_type = mime;
  info.width = meta.width;
  info.height = meta.height;
  // 换上来的是像素图：矢量标记与内存草稿一并作废（模型回来的东西一定是位图）。
  delete info.format;
  delete info.draft;
  draftFor(hash)?.delete(i);
  info.updated_at = new Date().toISOString();
  info.replaced_at = info.updated_at;
  writeRegistry(hash, reg);

  return {
    hash, index: i, fileName, path: info.path,
    width: meta.width, height: meta.height, bytes: buf.length,
    previousFileName: previous, layerCount: reg.images.length,
  };
}

export { MAX_INLINE_BYTES, decodeDataUrl };

// Portable projects contain data, never external file paths. Validate all layers
// before allocating registry indices or writing anything into a session.
function checkCanvas(w,h) {
  if (![w,h].every(n=>Number.isInteger(n)&&n>0&&n<=16384) || w*h>64000000)
    throw new Error("项目尺寸无效或超过 6400 万像素");
}

function projectStyle(l) {
  const number = (v,def,min,max) => Number.isFinite(v) ? Math.min(max,Math.max(min,v)) : def;
  return {
    visible:l.visible!==false, locked:l.locked===true, opacity:number(l.opacity,1,0,1),
    x:number(l.offsetX,0,-1000000,1000000), y:number(l.offsetY,0,-1000000,1000000),
    rotation:number(l.rotation,0,-3600,3600), scaleX:number(l.scaleX,1,.01,20), scaleY:number(l.scaleY,1,.01,20),
    blend:BLEND_MODES.includes(l.blend)?l.blend:"normal", adjustments:normalizeAdjustments(l.adjustments)
  };
}

function restoreProjectLayout(view,entries) {
  if (!view) return;
  view.importedLayers ||= new Set();
  entries.forEach((img,i)=>{
    if (!img?.project_layout || img.archived || view.importedLayers.has(i)) return;
    view.importedLayers.add(i);
    const p=img.project_layout;
    if (!p.visible) view.hidden.push(i);
    if (p.locked) view.locked.push(i);
    view.opacity[i]=p.opacity;
    view.offsets[i]={x:p.x,y:p.y};
    view.transforms[i]={rotation:p.rotation,scaleX:p.scaleX,scaleY:p.scaleY};
    view.blends[i]=p.blend;
    if (p.adjustments) view.adjustments[i]=p.adjustments;
  });
}

export async function importPortableProject(sessionHash,file) {
  if (file?.format!=="SeedreamKit.project" || file.version!==1 || !Array.isArray(file.layers) ||
      !file.layers.length || file.layers.length>256) throw new Error("不支持的项目格式、版本或图层数量");
  checkCanvas(file.width,file.height);
  const name=String(file.name || "导入项目").trim().slice(0,160) || "导入项目";
  const prepared=[];
  let pixels=0;
  async function decodeSource(l) {
    const vector=l.format==="svg";
    let buf,ext,mime;
    if (vector) {
      if (typeof l.svg!=="string" || l.svg.length>8388608 || !/<svg[\s>]/i.test(l.svg) ||
          /<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|\bon\w+\s*=|\bhref\s*=\s*["'](?!#)|@import|url\(\s*["']?(?!#)[^)]*:/i.test(l.svg))
        throw new Error("SVG 无效或包含外部资源，请先转为位图");
      buf=Buffer.from(l.svg); ext=".svg"; mime="image/svg+xml";
    } else {
      if (l.format!=="bitmap" || typeof l.base64!=="string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(l.base64) || l.base64.length%4)
        throw new Error("位图数据不完整");
      buf=Buffer.from(l.base64,"base64");
      mime=sniffMime(buf);
      if (!mime && buf.toString("ascii",4,8)==="ftyp") mime="image/avif";
      ext=EXT_BY_MIME[mime];
      if (!ext) throw new Error("项目包含不支持的图片格式");
    }
    const image=sharpLib()(buf,{limitInputPixels:64000000,failOn:"error"});
    const meta=await image.metadata();
    checkCanvas(meta.width,meta.height);
    pixels+=meta.width*meta.height;
    if (pixels>256000000) throw new Error("图层总像素超过上限");
    if (vector !== (meta.format==="svg")) throw new Error("图层格式与内容不符");
    await image.resize(1,1).png().toBuffer();
    return {buf,ext,mime,vector,width:meta.width,height:meta.height};
  }
  for(const l of file.layers){
    if(!l || typeof l.name!=="string") throw Error("缺少图层信息");
    const source=await decodeSource(l);
    const effects={adjustments:[]};
    if(l.effects?.mask){
      effects.mask=importMask(l.effects.mask);
    }
    if(l.effects?.clipped===true){
      if(l.effects.stackAdjustment||effects.mask?.below)throw Error("剪切蒙版与跨层蒙版或调整图层冲突");
      effects.clipped=true;
    }
    if(l.effects?.stackAdjustment){
      effects.stackAdjustment=singleTone(l.effects.stackAdjustment);
      if(source.vector||effects.mask?.below||l.effects.original||l.effects.adjustments?.length)throw Error("调整图层数据无效");
    }
    if(l.effects?.adjustments){
      if(!Array.isArray(l.effects.adjustments)||l.effects.adjustments.length>24) throw Error("调整层数据无效");
      for(const a of l.effects.adjustments){
        const values=normalizeAdjustments(a.values);
        if(!values) throw Error("调整层参数无效");
        effects.adjustments.push({id:randomUUID(),enabled:!!a.enabled,values,...(a.mask?{mask:importMask(a.mask)}:{})});
      }
    }
    let original;
    if(l.effects?.original){
      original=await decodeSource(l.effects.original);
      effects.original={asset:createHash("sha256").update(original.buf).digest("hex"),format:original.vector?"svg":"png",ext:original.ext,width:original.width,height:original.height};
    }
    let brushBase;
    if(l.effects?.brushBase){
      brushBase=await decodeSource(l.effects.brushBase);
      if(source.vector||effects.stackAdjustment||brushBase.mime!=="image/png"||brushBase.width!==source.width||brushBase.height!==source.height)throw Error("笔迹底图与内容图层不匹配");
      effects.brushBase={format:"bitmap",asset:createHash("sha256").update(brushBase.buf).digest("hex"),ext:".png",width:source.width,height:source.height};
    }
    prepared.push({...source,original,brushBase,effects:l.effects?effects:null,label:l.name.trim().slice(0,256)||"图层",layout:projectStyle(l)});
  }
  const original=readRegistry(sessionHash);
  if (original.dir && fs.existsSync(path.join(original.dir,REGISTRY)) && !Array.isArray(original.reg?.images))
    throw new Error("当前会话索引无法读取，已停止导入以保护原项目");
  const {hash,dir,reg}=registryForWrite(sessionHash);
  const previous=readDocumentModel(hash);
  const start=reg.images.length;
  const projectId=randomUUID(),groupId=randomUUID(),stack=prepared.length>1;
  const docId=stack?"stack-"+groupId:"single-"+start;
  const created=[];
  try {
    for (const [i,l] of prepared.entries()) {
      for(const key of ["original","brushBase"]){
        if(!l[key])continue;
        const dir=path.join(path.dirname(seedreamRoot()),"seedream-projects","objects");
        fs.mkdirSync(dir,{recursive:true});
        const asset=path.join(dir,l.effects[key].asset);
        if(!fs.existsSync(asset)) writeFileAtomic(asset,l[key].buf);
      }
      const fileName="project-"+randomUUID()+l.ext;
      const target=path.join(dir,fileName);
      created.push(target);
      writeFileAtomic(target,l.buf);
      reg.images.push({id:randomUUID(),project_id:projectId,file_name:fileName,relative_path:fileName,
        path:target.replaceAll("\\","/"),size:l.buf.length,mime_type:l.mime,width:l.width,height:l.height,
        layer_name:l.label,project_layout:l.layout,effects:l.effects,created_at:new Date().toISOString(),tool:"project-import",
        group_kind:stack?"layer-stack":"single",group_id:stack?groupId:null,group_index:i,status:"saved",
        ...(l.vector?{format:"svg"}:{})});
    }
    reg.projects ||= {};
    reg.projects[projectId]={name,order:start,canvas:{width:file.width,height:file.height}};
    reg.activeProjectId=projectId;
    writeRegistry(hash,reg);
  } catch(err) {
    for (const target of created) for (const f of [target,target+".part"]) {
      try { fs.unlinkSync(f); } catch {}
    }
    throw err;
  }
  const view=getView(hash);
  view.activeDocumentId=previous.activeDocumentId;
  if (view.order) view.order.push(...prepared.map((_,i)=>start+i));
  focusProject(hash,docId);
  view.selected=start+(Number.isInteger(file.selected)&&file.selected>=0&&file.selected<prepared.length?file.selected:prepared.length-1);
  view.selection=null;
  return {hash,docId,projectId};
}

// Load a revision into a session. Existing registry indices are never reused for
// unrelated layers; old image files are retained for references outside the app.
export function mountRevision(explicit, key, rev, existing, content) {
  const oldRegistry=readRegistry(explicit);
  if(oldRegistry.dir && fs.existsSync(path.join(oldRegistry.dir,REGISTRY)) && !Array.isArray(oldRegistry.reg?.images)) throw Error("当前会话索引损坏，已停止恢复");
  const {hash,dir,reg}=registryForWrite(explicit);
  const view=getView(hash);
  const projectId=existing?.projectId || randomUUID();
  const old=new Set(existing?.layerIndexes || []);
  const indices=[], files=[];
  const group=existing?.groupId && existing.kind==="stack" ? existing.groupId : randomUUID();
  const stack=rev.layers.length>1 || rev.kind==="stack";
  const prepared=rev.layers.map(l=>({l,buf:content(l.asset)}));
  try {
    for (const [pos,{l,buf}] of prepared.entries()) {
      let i=reg.images.findIndex((img,n)=> (old.has(n) || img.library_key===key && img.archived_reason==="revision") &&
        (img.library_layer || img.id || String(n))===l.uid);
      if(i<0) i=reg.images.length;
      old.delete(i);
      const prev=reg.images[i];
      let fileName="version-"+randomUUID()+(/^\.[a-z0-9]{1,6}$/i.test(l.ext)?l.ext:".png");
      const oldName=path.basename(prev?.file_name||"");
      const oldPath=path.join(dir,oldName);
      if(oldName && fs.existsSync(oldPath) && fs.readFileSync(oldPath).equals(buf)) fileName=oldName;
      const file=path.join(dir,fileName);
      if(fileName!==oldName){files.push(file);writeFileAtomic(file,buf);}
      reg.images[i]={id:prev?.id || randomUUID(),library_layer:l.uid,library_key:key,project_id:projectId,
        file_name:fileName,relative_path:fileName,path:file.split(path.sep).join("/"),size:buf.length,
        width:l.width,height:l.height,layer_name:l.name,project_layout:l.style,effects:l.effects,
        group_kind:stack?"layer-stack":"single",group_id:stack?group:null,group_index:pos,
        mime_type:l.format==="svg"?"image/svg+xml":MIME_BY_EXT[l.ext]||"image/png",
        tool:l.tool||"project",status:"saved",created_at:l.createdAt||new Date().toISOString(),
        ...(l.format==="svg"?{format:"svg",draft:!!l.draft}:{})};
      indices.push(i);
    }
    for(const i of old) Object.assign(reg.images[i],{archived:true,archived_reason:"revision",library_key:key});
    reg.projects ||= {};
    reg.projects[projectId]={name:rev.name,order:existing?.order??indices[0],libraryKey:key,canvas:{width:rev.width,height:rev.height}};
    reg.activeProjectId=projectId;
    writeRegistry(hash,reg);
  } catch(e) {
    for (const file of files) try {fs.unlinkSync(file);} catch {}
    throw e;
  }
  const affected=new Set([...old,...indices]);
  const orderBefore=view.order?.slice();
  for(const i of affected) {
    forgetLayerInView(view,i);
    view.importedLayers?.delete(i);
    dropDraft(hash,i);
  }
  for(const [pos,{l,buf}] of prepared.entries()) if(l.draft){
    draftFor(hash,true).set(indices[pos],buf.toString("utf8"));
  }
  paintHistory.set(hash,(paintHistory.get(hash)||[]).filter(item=>!affected.has(item.index)));
  if(orderBefore){
    const at=orderBefore.findIndex(i=>affected.has(i));
    view.order=orderBefore.filter(i=>!affected.has(i));
    view.order.splice(at<0?view.order.length:at,0,...indices);
  }
  if(existing) delete view.canvasSizes[existing.id];
  const id=stack?"stack-"+group:"single-"+indices[0];
  view.activeDocumentId=id;
  view.selected=indices[rev.selected]??null;
  view.selection=rev.region?{documentId:id,region:rev.region}:null;
  view.canvasSizes[id]={width:rev.width,height:rev.height};
  restoreProjectLayout(view,reg.images);
  return hash;
}

export function restoreWorkspaceView(hash,doc,rev) {
  const v=getView(hash),{reg}=readRegistry(hash);
  const order=[];
  for (const l of rev.layers) {
    const i=doc.layerIndexes.find(n=>(reg.images[n].library_layer||reg.images[n].id||String(n))===l.uid);
    if(i===undefined) return;
    order.push(i);
  }
  if (order.length!==doc.layerIndexes.length) return;
  v.order=(v.order||[]).filter(i=>!order.includes(i)).concat(order);
  v.canvasSizes[doc.id]={width:rev.width,height:rev.height};
  for (const [pos,i] of order.entries()) {
    const p=rev.layers[pos].style;
    v.hidden=v.hidden.filter(n=>n!==i);
    v.locked=v.locked.filter(n=>n!==i);
    if(!p.visible) v.hidden.push(i);
    if(p.locked) v.locked.push(i);
    v.offsets[i]={x:p.x,y:p.y}; v.opacity[i]=p.opacity;
    v.transforms[i]={rotation:p.rotation,scaleX:p.scaleX,scaleY:p.scaleY};
    v.blends[i]=p.blend; v.adjustments[i]=p.adjustments;
  }
}
export {projectStyle};


function importMask({points,invert,enabled,below,strokes=[]}){
  if(!Array.isArray(strokes)) throw Error("无效笔触");
  if(points!==null){
    if(!Array.isArray(points)||points.length<3||points.length>1024||
       !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7))) throw Error("无效蒙版");
  }
  return {points,invert:!!invert,enabled:!!enabled,below:below===true,strokes:strokes.map(maskStroke)};
}
export function maskStroke({mode,size,points}){
  if(!["hide","reveal"].includes(mode)||!Number.isFinite(size)||size<1||size>600||
    !Array.isArray(points)||!points.length||points.length>8192||
    !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7))) throw Error("无效蒙版笔触");
  return {mode,size,points};
}

export function resetFolderState(hash){
  views.delete(hash);svgDrafts.delete(hash);paintHistory.delete(hash);
}
export function loadFolderView(w){
  const data=w.meta.layout;
  if(!data)return;
  const v=getView(w.id);
  for(const key of Object.keys(v))if(Object.hasOwn(data,key))v[key]=data[key];
  if(v.view)v.view.restored=true;
  v.tabs=new Map(data.tabs||[]);
  v.importedLayers=new Set(data.importedLayers||[]);
}
export function saveFolderView(w){
  const v=getView(w.id);
  const latest=JSON.parse(fs.readFileSync(w.projectFile,"utf8"));
  if(latest.id!==w.id||latest.revision!==w.meta.revision)throw Error("项目文件已被其他窗口修改，请刷新");
  const docs=readDocumentModel(w.id).documents;
  w.meta={...latest,revision:randomUUID(),updatedAt:new Date().toISOString(),
    documents:docs.map(({id,name,width,height,layerIndexes})=>({id,name,width,height,layerIndexes})),
    layout:{...v,tabs:[...(v.tabs||[])],importedLayers:[...(v.importedLayers||[])]}};
  writeFileAtomic(w.projectFile,JSON.stringify(w.meta,null,2)+"\n");
}
