/* SeedreamKit 位图工作台 —— MCP Apps 2026-01-26 页面侧（Konva.js）
 *
 *  - 组图（sequence）：每张独立 PNG 一个标签页
 *  - 分层图（layer-stack）：一个标签页内按生成顺序像素级叠加，图层数恒等于 PNG 数
 *  - 底部对话框：每次生成都自动投递到 Agent 会话（选区坐标 + 操作图层 PNG + 提示词）
 *  - 选区工具：矩形 / 多边形 / 手绘；裁剪工具在第一组末尾，按选区裁画布与图层
 *  - 固定画布：画布尺寸由标签页决定且不可移动；图层可在画布内拖动，超出部分裁剪不显示
 *  - 箭头=选择/拖动图层，抓手=任意位置拖动画布视图；深色标尺常驻，随缩放平移联动
 *  - 图层面板自顶向下排列（最上层在最前），上移/下移与画面叠放方向一致
 */
(() => {
  "use strict";

  const PROTOCOL_VERSION = "2026-01-26";
  const $ = (id) => document.getElementById(id);
  let nextId = 0;
  const pending = new Map();
  let queue = Promise.resolve();
  let hostCapabilities = {};
  let sessionHash = null;
  let hostReady = false;
  let disposed = false;
  let standalone = false;
  let state = null;
  let pollTimer = null;

  // ---- 宿主桥接 ----
  window.addEventListener("message", onMessage);

  function post(msg, force = false) {
    if (disposed && !force) return;
    window.parent.postMessage(msg, "*");
  }

  function send(method, params = {}, timeout = 9000) {
    if (disposed) return Promise.reject(new Error("工作台已关闭"));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`请求超时：${method}`)); }, timeout);
      pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); }, timer });
      post({ jsonrpc: "2.0", id, method, params });
    });
  }

  function request(method, params = {}, timeout = 9000) {
    const run = () => send(method, params, timeout);
    const p = queue.then(run, run);
    // 串行队列只记录完成状态，不保留上一份完整图层数据。
    queue = p.then(() => {}, () => {});
    return p;
  }

  async function rpcTool(name, args = {}, timeout) {
    const r = await request("tools/call", { name, arguments: args }, timeout);
    if (r?.isError) throw new Error(r.content?.map(c => c.text).join("\n") || name + " 失败");
    return r;
  }

  // 仅保留最近读取的编码数据，不缓存解码图、画布或可变的图层对象。
  function createPixelCache(scope, limit = 32 * 1024 * 1024) {
    const entries = new Map();
    let used = 0;
    function remove(index) {
      const entry = entries.get(index);
      if (!entry) return;
      entries.delete(index);
      used -= entry.src.length;
    }
    return {
      scope,
      get({index, fileName, stamp}) {
        const entry = entries.get(index);
        if (!entry || entry.fileName !== fileName || entry.stamp !== stamp) return;
        entries.delete(index);
        entries.set(index, entry);
        return entry.src;
      },
      put({index, fileName, stamp, src}) {
        remove(index);
        if (!scope || src.length > limit) return;
        while (used + src.length > limit) remove(entries.keys().next().value);
        entries.set(index, {fileName, stamp, src});
        used += src.length;
      }
    };
  }
  let pixelCache = null;

  async function loadPixels(s, isCurrent = () => true) {
    if (!s?.layers || s.pixelsLoaded !== false) return;
    if (!pixelCache || pixelCache.scope !== s.sessionHash) pixelCache = createPixelCache(s.sessionHash);
    const cache = pixelCache;
    const prior = state && state.sessionHash === s.sessionHash ? state.layers : [];
    const visible = new Set(s.documents?.find(d => d.id === s.activeDocumentId)?.layerIndexes || []);
    const pending = s.layers.filter(l => visible.has(l.index));
    async function worker() {
      while (pending.length && !disposed && isCurrent()) {
        const l = pending.shift();
        if (l.svg) {
          l.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(l.svg);
          continue;
        }
        if (!l.stamp) continue;
        const cached = prior.find(p => p.index === l.index && p.fileName === l.fileName && p.stamp === l.stamp);
        const src = cached?.src || cache.get(l);
        if (src) { l.src = src; continue; }
        try {
          const parts = [];
          let offset = 0;
          do {
            if (disposed || !isCurrent()) return;
            const { structuredContent: chunk } = await rpcTool("read_bitmap_chunk", {
              sessionHash: s.sessionHash, index: l.index, stamp: l.stamp, offset
            });
            if (disposed || !isCurrent()) return;
            parts.push(chunk.data);
            offset = chunk.next;
          } while (offset != null);
          l.src = "data:" + l.mime + ";base64," + parts.join("");
          cache.put(l);
        } catch (error) {
          (s.warnings ||= []).push(l.fileName + " 加载失败：" + error.message);
          l.stamp = null; // retry on next poll
        }
      }
    }
    // 宿主请求本身串行。一次只排入一个分块，切页时不再等待旧图层排队。
    await worker();
    if (!disposed && isCurrent()) s.pixelsLoaded = true;
  }

  async function callTool(name, args = {}, timeout) {
    const r = await rpcTool(name, { ...(sessionHash ? { sessionHash } : {}), ...args }, timeout);
    if (state && r.structuredContent?.history && r.structuredContent.sessionHash===sessionHash) {
      state.history=r.structuredContent.history; updateHistoryButtons();
    }
    await loadPixels(r.structuredContent);
    return r;
  }

  function onMessage(e) {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && m.method === "ui/resource-teardown") {
      cleanup();
      post({ jsonrpc: "2.0", id: m.id, result: {} }, true);
      return;
    }
    if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error?.message || `宿主错误：${m.error?.code ?? ""}`));
      else p.resolve(m.result);
      return;
    }
    if (m.method) handleNotification(m.method, m.params || {});
  }

  function handleNotification(method, params) {
    switch (method) {
      case "ui/notifications/tool-result": {
        if (params?.isError) break;
        const sc = params?.structuredContent;
        if (!sc) break;
        // 生图回执只带文档模型结构（像素已落盘、在模型里）：按模型重新加载，不用回执里的图层。
        if (sc.generation) {
          const g = sc.generation;
          const n = g.replaced ? 1 : (g.created?.length || 0);
          setSendStatus(g.replaced ? "已落盘并替换图层，正在从文档模型加载…" : `已落盘 ${n} 张，正在从文档模型加载…`);
          refresh()
            .then(() => setSendStatus(g.replaced ? "已落盘 · 图层已更新" : `已落盘 · 新建 ${n} 个标签页`))
            .catch(() => setSendStatus("图片已落盘，加载失败，点刷新重试"));
          break;
        }
        if (tabSwitch) break;
        if (sc.layers && sc.pixelsLoaded === false) refresh().catch(e => setSendStatus(e.message));
        else if (sc.layers) applyState(sc);
        break;
      }
      case "ui/notifications/host-context-changed":
        if (params?.theme === "light" || params?.theme === "dark") document.documentElement.dataset.theme = params.theme;
        break;
      default: break;
    }
  }

  function cleanup() {
    disposed = true;
    ++renderEpoch;
    ++refreshId;
    renderAbort?.abort();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    window.removeEventListener("message", onMessage);
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error("页面实例已关闭")); }
    pending.clear();
    pixelCache = null;
    releaseLayerImages();
    if (stage) stage.destroy();
    stage = null; imageLayer = null; uiLayer = null; cropGroup = null; cropDrag = null;
  }

  const folderDialog=$("folder-dialog");
  let folderBusy=false, folderMode="open";
  function renderFolderState(s){
    $("folder-open").hidden=standalone;
    if(standalone)return;
    $("folder-open").title=s.workingDirectory?"当前项目："+s.workingDirectory:"打开已有本地项目（需含项目 JSON）";
    $("empty-title").textContent=s.requiresFolder?"尚未打开本地项目":"当前没有可显示的图片";
    $("empty-hint").textContent=s.requiresFolder
      ?(s.folderError?"原项目不可用，可从顶部「打开项目」重新指定路径":"用「新建项目」建空文件夹项目，或用「打开项目」打开已有项目；「会话项目」回到 Agent 会话目录")
      :"顶部「会话项目」可切回 Agent 会话目录，或点标签条上的 ＋ 新建子项目";
  }
  /** 新建/打开共用一个目录对话框，只是校验规则和文案不同。 */
  function showFolder(mode="open",error=""){
    folderMode=mode==="create"?"create":"open";
    $("folder-title").textContent=folderMode==="create"?"新建项目":"打开项目";
    $("folder-desc").textContent=folderMode==="create"
      ?"选择一个空文件夹，在其中建立 seedream.project.json 和 .seedream 数据目录。文件夹里已有内容时不会新建。"
      :"选择含 seedream.project.json 的项目文件夹；没有项目文件的文件夹无法打开。";
    $("folder-submit").textContent=folderMode==="create"?"新建项目":"打开项目";
    $("folder-error").textContent=error;
    $("folder-cancel").hidden=false;
    if(folderMode==="create")$("folder-path").value="";
    else if(!folderDialog.open)$("folder-path").value=state?.workingDirectory||"";
    if(!folderDialog.open)folderDialog.showModal();
  }
  folderDialog.oncancel=e=>{if(folderBusy)e.preventDefault();};
  $("folder-open").onclick=()=>showFolder("open",state?.folderError);
  $("new-project").onclick=()=>showFolder("create");
  $("folder-cancel").onclick=()=>folderDialog.close();
  async function folderAction(action){
    if(folderBusy)return;
    folderBusy=true;
    ++refreshId;refreshing=false;
    $("folder-error").textContent="";
    for(const el of $("folder-form").elements)el.disabled=true;
    try{
      let directory;
      if(action==="browse"){
        const r=await request("tools/call",{name:"pick_bitmap_folder",arguments:{}},120000);
        if(r?.isError)throw Error(r.content?.[0]?.text||"无法打开文件夹选择器");
        directory=r?.structuredContent?.directory;
        if(!directory)return;
        $("folder-path").value=directory;
        action=folderMode;
      }else{
        directory=$("folder-path").value.trim().replace(/^"|"$/g,"");
      }
      if(action!=="legacy"&&!directory)throw Error("请选择文件夹或填写完整路径");
      if(text.items.length)await bakeTexts({reason:"save"});
      if(tool)setTool(null);
      const r=await rpcTool("bitmap_workspace",{action,directory});
      const s=r.structuredContent;
      await loadPixels(s);
      applyState(s);
      folderDialog.close();
      setSendStatus(action==="create"?"已新建项目 "+s.workingDirectory
        :s.workingDirectory?"已打开 "+s.workingDirectory:"已返回 Agent 会话目录");
    }catch(e){
      const prefix=folderMode==="create"?"新建失败：":"打开失败：";
      const text=e.message||"未知错误";
      $("folder-error").textContent=text.startsWith(prefix)?text:prefix+text;
    }
    finally{folderBusy=false;for(const el of $("folder-form").elements)el.disabled=false;}
  }
  $("folder-browse").onclick=()=>folderAction("browse");
  $("folder-form").onsubmit=e=>{e.preventDefault();folderAction(folderMode);};

  async function boot() {
    // 独立预览模式：宿主预置 window.__BITMAP_PREVIEW_STATE__ 时直接渲染，跳过桥接。
    if (window.__BITMAP_PREVIEW_STATE__) {
      standalone = true;
      hostReady = false;
      applyState(window.__BITMAP_PREVIEW_STATE__);
      $("sync-status").textContent = "独立预览";
      $("sync-status").classList.add("ready");
      setTimeout(() => fitView(), 160);
      return;
    }
    try {
      const r = await request("ui/initialize", {
        protocolVersion: PROTOCOL_VERSION,
        appInfo: { name: "SeedreamKit Bitmap", version: "1.0.0" },
        clientInfo: { name: "SeedreamKit Bitmap", version: "1.0.0" },
        appCapabilities: { availableDisplayModes: ["fullscreen"] },
        capabilities: {},
      });
      hostCapabilities = r?.hostCapabilities || {};
      post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
      hostReady = true;
      $("sync-status").textContent = "实时连接";
      $("sync-status").classList.add("ready");
      await refresh().catch(e => setSendStatus("读取工作台失败：" + e.message));
      startPoll();
    } catch (e) {
      $("sync-status").textContent = "连接未完成";
      setSendStatus(`无法连接宿主：${e.message}`);
      enableStandalone();
    }
  }

  let refreshing = false;
  let refreshId = 0;
  async function refresh(poll = false) {
    if (layerEditor && !layerEditor.isConnected) layerEditor = null;
    if(folderBusy || tabSwitch || disposed)return;
    if (poll && ($("layers").querySelector(".layer-opacity input:active") || opacityWrites || blendBusy || selectionPending || drawing || selection?.closed===false || paint.session?.drawing || groupBusy || $("studio").open || refreshing || layerDrag || vecDrag || transformer?.isTransforming() || vecTransform?.isTransforming() || projects.open || layerEditor)) return;
    const id = ++refreshId;
    refreshing = true;
    try {
      // Follow the shared selection, including changes made by another client.
      const s = (await rpcTool("get_bitmap_state")).structuredContent;
      if (!s?.layers || id !== refreshId) return;
      if (poll && s.folderError===state?.folderError && s.workingDirectory===state?.workingDirectory && s.workspaceMode===state?.workspaceMode && s.revision === state?.revision && s.sessionHash === state?.sessionHash &&
          s.activeDocumentId === state?.activeDocumentId &&
          JSON.stringify(s.documents) === JSON.stringify(state.documents) &&
          JSON.stringify(s.archivedDocuments) === JSON.stringify(state.archivedDocuments) && s.layers.length === state.layers.length &&
          s.layers.every((l, i) => l.name === state.layers[i].name && l.stamp === state.layers[i].stamp && l.index === state.layers[i].index)) return;
      await loadPixels(s, () => id === refreshId);
      if (id === refreshId && !disposed) applyState(s);
    } finally { if (id === refreshId) refreshing = false; }
  }

  function startPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!disposed && !sending) refresh(true).catch(() => {});
    }, 3000);
  }

  async function refreshFromCall() { await refresh(); }

  // ---- 文档（标签页）与图层选择 ----
  let activeDocId = null;
  let selectedIndex = null;   // images.json 原始下标，重排不影响
  let tool = null;            // null | pan | rect | poly | free
  let flatten = false;
  let checker = true;
  let sending = false;
  // 独立预览没有宿主历史栈，用本地快照实现撤销/重做（只含可编辑视图状态）。
  let localHistory = { past: [], future: [] };

  function currentDoc() {
    const docs = state?.documents || [];
    return docs.find((d) => d.id === activeDocId) || docs[0] || null;
  }
  function findLayer(index) { return (state?.layers || []).find((l) => l.index === index) || null; }
  function docLayers() {
    const d = currentDoc();
    if (!d) return [];
    return (d.layerIndexes || []).map(findLayer).filter(Boolean);
  }

  // ---- Konva 画布 ----
  let stage = null;
  let imageLayer = null;
  let uiLayer = null;
  let canvasGroup = null;     // 固定画布：clip 到画布尺寸，画布外内容不显示
  let surfaceLayer=null;
  let canvasSurface = null;   // 画布底纹（棋盘 / 纯色）
  let canvasFrame = null;     // 画布边界
  let checkerPattern = null;
  let transformer = null;
  let layerNodes = new Map();  // index -> Konva.Image
  let selectionNode = null;
  let drag = null;             // 抓手 / 空白处平移视口
  let suppressLayerClick = false;
  let layerDrag = null;        // 选择工具下拖动图层在画布内的位置
  let drawing = false;
  let selection = null;       // { kind, points:[[x,y]], bbox?, closed? }
  let selectionPending=0,selectionSerial=0,selectionRevision=0;
  function syncPixelSelection(region){
    const doc=activeDocId, scope=sessionHash, serial=++selectionSerial;
    if(state)state.selection=region?{documentId:doc,region}:null;
    if(standalone||!doc||!scope)return;
    ++refreshId;refreshing=false;selectionPending++;
    rpcTool("set_bitmap_selection",{sessionHash:scope,documentId:doc,region}).then(r=>{
      if(serial!==selectionSerial || doc!==activeDocId || scope!==sessionHash)return;
      const sc=r.structuredContent;
      selectionRevision=sc?.revision||0;
      if(state&&sc?.history){state.history=sc.history;updateHistoryButtons();}
    }).catch(e=>{
      if(serial===selectionSerial)setSendStatus("同步选区失败，"+e.message);
    }).finally(()=>{selectionPending--;});
  }
  function selectionLayer(){
    return findLayer(selectedIndex)||docLayers().filter(l=>layerShown(l)&&!l.effects?.stackAdjustment).at(-1);
  }
  function selectionRing(s){
    if(s.kind!=="rect")return s.points;
    const [[x,y],[r,b]]=s.points;
    return [[x,y],[r,y],[r,b],[x,b]];
  }
  let lastPolyDown = { t: 0, x: 0, y: 0 };
  let canvasSize = { w: 0, h: 0 };
  // 裁剪工具：画布内可拖拽的裁剪框（画布像素坐标）。Enter 应用并同步画布尺寸，Esc 取消。
  let cropMode = false;
  let cropRect = null;        // { x, y, w, h }
  let cropRatio = null;       // null = 自由比例；number = 宽 / 高
  let cropDrag = null;        // { dir, start:[x,y], orig:{...}, prev:{...} }
  let cropGroup = null;
  const CROP_MIN = 8;
  const CROP_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  const CROP_CURSORS = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move" };

  function toLocal(pointer) {
    if (!pointer || !stage) return null;
    const s = stage.scaleX() || 1;
    return [(pointer.x - stage.x()) / s, (pointer.y - stage.y()) / s];
  }

  /** 画布内的棋盘底纹，随画布一起缩放平移；画布外由 workspace 的深灰背景区分。 */
  function makeCheckerPattern() {
    const c = document.createElement("canvas");
    c.width = 16; c.height = 16;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = "#dedede"; ctx.fillRect(0, 0, 8, 8); ctx.fillRect(8, 8, 8, 8);
    return c;
  }

  // ---- 图层视觉：影调（LUT + HSV）、混合模式、缩放旋转 ----
  // 算法与 store.mjs 的 buildChannelLut/applyAdjustmentsToBuffer 一致，保证渲染与合并结果对齐。
  const BLEND_MAP = {
    normal: "source-over", multiply: "multiply", screen: "screen", overlay: "overlay",
    darken: "darken", lighten: "lighten", "color-dodge": "color-dodge", "color-burn": "color-burn",
    "hard-light": "hard-light", "soft-light": "soft-light", difference: "difference", exclusion: "exclusion",
  };
  const BLEND_NAMES = {
    normal:"正常",multiply:"正片叠底",screen:"滤色",overlay:"叠加",darken:"变暗",lighten:"变亮",
    "color-dodge":"颜色减淡","color-burn":"颜色加深","hard-light":"强光","soft-light":"柔光",difference:"差值",exclusion:"排除"
  };
  const blendSelect=$("layer-blend");
  for(const mode of Object.keys(BLEND_MAP))blendSelect.add(new Option(BLEND_NAMES[mode],mode));
  let blendBusy=false;
  function syncBlend(){
    const l=findLayer(selectedIndex);
    blendSelect.value=l?.blend||"normal";
    blendSelect.disabled=blendBusy||!l||l.locked||!!l.effects?.stackAdjustment;
  }
  blendSelect.addEventListener("change",async()=>{
    const l=findLayer(selectedIndex),mode=blendSelect.value;
    if(!l||l.locked||l.effects?.stackAdjustment||blendBusy||l.blend===mode){syncBlend();return;}
    const old=l.blend,scope=sessionHash,doc=activeDocId;
    if(standalone)pushLocalEdit();
    ++refreshId;refreshing=false;blendBusy=true;
    const show=value=>{
      l.blend=value;
      const node=layerNodes.get(l.index);
      (node?.clipGroup||node)?.globalCompositeOperation(BLEND_MAP[value]||"source-over");
      imageLayer?.batchDraw();
      for(const row of docLayers())delete row.report;
      renderPanel();
    };
    try{
      show(mode);
      if(!standalone)await callTool("set_layer_blend",{index:l.index,mode});
      if(scope===sessionHash&&doc===activeDocId)setSendStatus("「"+l.name+"」混合模式 · "+BLEND_NAMES[mode]);
    }catch(error){
      if(l===findLayer(l.index))show(old);
      setSendStatus("混合模式未保存，"+error.message);
    }finally{blendBusy=false;syncBlend();blendSelect.blur();}
  });
  const clamp01 = (v) => Math.min(1, Math.max(0, v));

  function evalCurve(pts, x) {
    if (x <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      if (x <= x1) return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
    return pts[pts.length - 1][1];
  }

  function layerLut(adj) {
    const lv = adj.levels || null, curves = adj.curves || null;
    const gamma = adj.gamma ?? 1, bright = adj.brightness ?? 0, contrast = adj.contrast ?? 0;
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

  function hasPixelWork(adj) {
    if (!adj) return false;
    if (adj.saturation || adj.hue || adj.grayscale) return true;
    const lut = layerLut(adj);
    for (let i = 0; i < 256; i++) if (lut[i] !== i) return true;
    return false;
  }

  function rgbToHsv(r, g, b) {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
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
    const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
    return rgb.map((x) => Math.round(clamp01(x) * 255));
  }

  /** Konva 自定义滤镜：LUT（色阶/曲线/伽马/亮度/对比度/反相）+ 饱和度/色相/去色。 */
  function adjustmentFilter(adj,mask,layer,amount=1,stencil=null) {
    const lut = layerLut(adj);
    const identity = Array.prototype.every.call(lut, (v, i) => v === i);
    const sat = adj.saturation || 0, hue = adj.hue || 0, gray = !!adj.grayscale;
    return function filter(imageData) {
      const d = imageData.data;
      const alpha=stencil || (mask?.enabled?maskStencil(mask,layer,imageData).getContext("2d").getImageData(0,0,imageData.width,imageData.height).data:null);
      for (let i = 0; i < d.length; i += 4) {
        let r = identity ? d[i] : lut[d[i]];
        let g = identity ? d[i + 1] : lut[d[i + 1]];
        let b = identity ? d[i + 2] : lut[d[i + 2]];
        if (gray) {
          const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          r = g = b = y;
        } else if (sat || hue) {
          const [h0, s0, v0] = rgbToHsv(r, g, b);
          const h = (((h0 + hue / 360) % 1) + 1) % 1;
          [r, g, b] = hsvToRgb(h, clamp01(s0 * (1 + sat)), v0);
        }
        if(alpha || amount!==1){
          const weight=amount*(alpha?(mask.invert?255-alpha[i+3]:alpha[i+3])/255:1);
          r=d[i]+(r-d[i])*weight;g=d[i+1]+(g-d[i+1])*weight;b=d[i+2]+(b-d[i+2])*weight;
        }
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
      }
    };
  }

  /** 把混合模式与影调挂到 Konva 节点上（有滤镜时必须 cache）。 */
  function applyLayerVisual(node, l) {
    const adj = l.adjustments || null;
    const filters = [];
    if (hasPixelWork(adj)) filters.push(adjustmentFilter(adj));
    if (adj && adj.blur > 0) { node.blurRadius(adj.blur); filters.push(Konva.Filters.Blur); }
    if (adj && adj.sharpen > 0) filters.push(Konva.Filters.Sharpen);
    for (const a of l.effects?.adjustments || []) if (a.enabled) {
      filters.push(adjustmentFilter(a.values,a.mask,l));
    }
    node.filters(filters);
    (node.clipGroup||node).globalCompositeOperation(BLEND_MAP[l.blend] || "source-over");
    try { if (filters.length) node.cache({pixelRatio:1,x:0,y:0,width:node.width(),height:node.height()}); else node.clearCache(); } catch { /* 图片未就绪时忽略 */ }
  }

  function syncLayerHandles(){
    if(!transformer)return;
    const l=findLayer(selectedIndex),node=layerNodes.get(selectedIndex);
    const allowed=!tool && node && node.visible() && l && !l.locked && !l.effects?.stackAdjustment;
    transformer.nodes(allowed?[node]:[]);
    uiLayer?.batchDraw();
  }

  async function commitLayerTransform(node,index){
    const layer=findLayer(index);
    if(!layer || layer.locked || layerNodes.get(index)!==node)return;
    const scope=sessionHash, doc=activeDocId;
    const args={index, x:round1(node.x()-node.width()/2), y:round1(node.y()-node.height()/2),
      rotation:round1(node.rotation()),scaleX:Math.min(20,Math.max(.01,node.scaleX())),scaleY:Math.min(20,Math.max(.01,node.scaleY()))};
    if(standalone)pushLocalEdit();
    const previous={offsetX:layer.offsetX,offsetY:layer.offsetY,rotation:layer.rotation,scaleX:layer.scaleX,scaleY:layer.scaleY};
    Object.assign(layer,{offsetX:args.x,offsetY:args.y,rotation:args.rotation,scaleX:args.scaleX,scaleY:args.scaleY});
    node.setAttrs({x:args.x+node.width()/2,y:args.y+node.height()/2,rotation:args.rotation,scaleX:args.scaleX,scaleY:args.scaleY});
    for(const item of docLayers())delete item.report;
    renderPanel();
    if(standalone)return;
    try{
      await callTool("set_layer_transform",args);
    }catch(error){
      if(scope===sessionHash&&doc===activeDocId&&layer===findLayer(index)){
        Object.assign(layer,previous);renderPanel();await renderLayers();
        setSendStatus("图层变换未保存："+error.message);
      }
    }
  }

  function ensureStage() {
    if (stage) return;
    cropGroup = null;
    const host = $("stage-host");
    stage = new Konva.Stage({ container: host, width: host.clientWidth || 800, height: host.clientHeight || 600 });
    imageLayer = new Konva.Layer();
    uiLayer = new Konva.Layer();
    surfaceLayer=new Konva.Layer();
    stage.add(surfaceLayer,imageLayer, uiLayer);
    checkerPattern = makeCheckerPattern();
    transformer = new Konva.Transformer({
      rotateEnabled:true,resizeEnabled:true,keepRatio:true,flipEnabled:false,ignoreStroke:true,
      anchorSize:8,anchorStroke:"#8daeff",anchorFill:"#1f2a3d",rotateAnchorOffset:22,
      borderStroke:"#8daeff",borderStrokeWidth:1.5,strokeScaleEnabled:false,
      boundBoxFunc:(old,box)=>box.width<2||box.height<2?old:box,
    });
    uiLayer.add(transformer);
    transformer.on("transformstart",()=>{++refreshId;refreshing=false;layerDrag=null;drag=null;});
    transformer.on("transformend",()=>{
      const node=transformer.nodes()[0];
      if(node)commitLayerTransform(node,Number(node.id().slice(6))).catch(e=>setSendStatus(e.message));
    });

    stage.on("wheel", (e) => {
      e.evt.preventDefault();
      const old = stage.scaleX();
      const pointer = stage.getPointerPosition();
      if (!pointer) return;
      const dir = e.evt.deltaY > 0 ? -1 : 1;
      const factor = dir > 0 ? 1.08 : 1 / 1.08;
      const next = Math.max(0.05, Math.min(8, old * factor));
      const mousePointTo = { x: (pointer.x - stage.x()) / old, y: (pointer.y - stage.y()) / old };
      stage.scale({ x: next, y: next });
      stage.position({ x: pointer.x - mousePointTo.x * next, y: pointer.y - mousePointTo.y * next });
      updateZoom(); saveView();
    });

    stage.on("mousedown touchstart", (e) => {
      const p = stage.getPointerPosition();
      if (!p) return;
      if(transformer.isAncestorOf(e.target)||vecTransform?.isAncestorOf(e.target)||e.target.name?.()==="vec-vertex")return;
      const local = toLocal(p);
      if (tool === "pick") {
        const target=selectionLayer();
        if(groupBusy)return;
        if(!target||!layerShown(target)||target.effects?.stackAdjustment){
          setSendStatus("请选择可见的内容图层"); return;
        }
        if(target.index!==selectedIndex)selectLayer(target.index);
        const hit=target.format==="svg" ? vecPickAt(p,target) : null;
        const additive=!!(e.evt?.shiftKey||e.evt?.ctrlKey||e.evt?.metaKey);
        if(hit){
          if(selection)clearSelection();
          if(additive||!canTransformObjects(vecSelectedElements())||!vecSelectedElements().some(it=>it.el.id===hit.el.id))
            selectVectorElement(hit.layer.index, hit.el.id, additive);
          const items=vecSelectedElements(),ready=canTransformObjects(items);
          vecDrag=!additive&&ready ? {layerIndex:hit.layer.index,elementId:hit.el.id,startLocal:hit.local,dx:0,dy:0} : null;
          setSendStatus(!items.length?"已取消选择":ready?
            (items.length>1?"已选中组 · "+items.length+" 个对象":"已选中 "+hit.el.id)+" · 拖动移动，手柄旋转和缩放":
            "已选中 "+items.length+" 个对象，打组后可一起变换");
          e.evt.preventDefault?.();
          return;
        }
        if(!additive)clearVectorSelection();
        onSelectionDown(e,p,local);
        return;
      }
      if (tool === "text") {
        // 文字落笔在图层像素空间，取点必须用图层逆变换（旋转/缩放的图层才不会放偏）
        onTextDown(e, paintLocalPoint() || local);
        return;
      }
      if (tool === "shape" && paint.shape?.kind === "polygon" && paint.session?.vector) {
        addPolygonVertex(local);
        return;
      }
      if (PAINT_TOOLS.includes(tool)) {
        if(tool==="brush" && maskTarget){beginMask();return;}
        startStroke();
        return;
      }
      if (tool === "crop") {
        onCropDown(e, local);
        return;
      }
      if (tool === "rect" || tool === "poly" || tool === "free") {
        onSelectionDown(e, p, local);
        return;
      }
      if (e.evt.touches?.length > 1) return;
      const name = e.target.name();
      // 只在按下时判断画布边界，拖动图层越界仍保持原操作。
      if (!tool && canvasSize.w > 0 && canvasSize.h > 0 &&
          (e.evt.button ?? 0) === 0 &&
          (local[0] < 0 || local[1] < 0 || local[0] >= canvasSize.w || local[1] >= canvasSize.h)) {
        setTool("pan");
      }
      // Konva.Image 的矩形命中区包含透明像素。按下时固定拖动目标，单击才允许改选。
      suppressLayerClick = false;
      if (!tool && (name === "bitmap-layer" || name === "canvas-surface")) {
        const selected=layerNodes.get(selectedIndex);
        const point=selected?.visible()&&!findLayer(selectedIndex)?.effects?.stackAdjustment?vecLocalOf(selected,p):null;
        const active=point&&point[0]>=0&&point[1]>=0&&point[0]<=selected.width()&&point[1]<=selected.height()?selected:null;
        const node = active || (name === "bitmap-layer" ? e.target : null);
        if (node) {
          const index = active ? selectedIndex : Number(node.id().slice(6));
          const layer = findLayer(index);
          if (layer?.effects?.stackAdjustment) return;
          if (!layer || layer.locked || !node.visible()) {
            suppressLayerClick = true;
            setSendStatus("请先解锁或显示选中的图层");
            return;
          }
          if (!active) selectLayer(index);
          if (e.evt.type !== "touchstart") {
            layerDrag = { node, index, start: local, originX: node.x(), originY: node.y(), moved: false };
          }
          return;
        }
      }
      // 抓手工具：点在任何位置（包括图层上）都拖动画布视图。
      if (tool === "pan") {
        drag = { startX: e.evt.clientX ?? e.evt.touches?.[0]?.clientX, startY: e.evt.clientY ?? e.evt.touches?.[0]?.clientY, panX: stage.x(), panY: stage.y() };
        return;
      }
    });

    function movePan(point) {
      stage.position({ x: drag.panX + (point.clientX - drag.startX), y: drag.panY + (point.clientY - drag.startY) });
      updateZoom();
    }
    function finishPan() {
      if (drag) { drag = null; saveView(); }
    }
    stage.on("touchmove", (e) => {
      if (maskDrawing) moveMask();
      else if (drag && e.evt.touches.length === 1) {
        e.evt.preventDefault();
        movePan(e.evt.touches[0]);
      }
    });
    window.addEventListener("touchend", finishPan);
    window.addEventListener("touchcancel", finishPan);
    stage.on("touchend",()=>{if(maskDrawing)finishMask();});
    stage.on("dblclick", () => {
      if (tool === "poly" && selection) { removeDuplicatePolyPoint(); finishSelection(); }
      if (tool === "shape" && paint.shape?.kind === "polygon" && paint.polyPts?.length >= 3) { finishPolygon(); return; }
    });

    window.addEventListener("mousemove", (e) => {
      if (cropMode && stage) {
        const p = stage.getPointerPosition();
        if (p) stage.container().style.cursor = CROP_CURSORS[cropDrag ? cropDrag.dir : hitCropDir(toLocal(p))] || "crosshair";
      }
      if (cropDrag && cropMode && stage && cropRect) {
        const p = stage.getPointerPosition();
        if (p) updateCropDrag(toLocal(p));
        return;
      }
      if (vecDrag && stage) {
        const node = layerNodes.get(vecDrag.layerIndex);
        const abs = stage.getPointerPosition();
        const local = abs ? vecLocalOf(node, abs) : null;
        if (!local) return;
        vecDrag.dx = local[0] - vecDrag.startLocal[0];
        vecDrag.dy = local[1] - vecDrag.startLocal[1];
        if(vecBoxNode && vecTransform){
          const box=vecElementsBBox(vecSelectedElements().map(it=>it.el));
          if(!box)return;
          const cx=box.x+box.width/2,cy=box.y+box.height/2;
          vecBoxNode.position({x:cx+vecDrag.dx,y:cy+vecDrag.dy});
          for(const dot of vecVertexNodes)dot.hide();
          previewVectorChange(vecBoxNode,cx,cy,vecBoxNode.rotation());
        }
        return;
      }
      if (text.drag) {
        moveTextDrag();
        return;
      }
      if(tool==="brush" && maskDrawing){moveMask();return;}
      paint.shift = !!e.shiftKey;
      if (tool === "shape" && paint.shape?.kind === "polygon" && paint.polyPts?.length) {
        drawPolygonPreview(paintLocalPoint());
        renderPaintView();
        return;
      }
      if (paint.session?.drawing) {
        moveStroke();
        return;
      }
      if (drag && stage && !drawing) {
        movePan(e);
        return;
      }
      if (layerDrag && stage && !drawing) {
        const p = stage.getPointerPosition();
        if (p) {
          const now = toLocal(p);
          const dx = now[0] - layerDrag.start[0], dy = now[1] - layerDrag.start[1];
          if (!layerDrag.moved && Math.hypot(dx, dy) * stage.scaleX() < 2) return;
          suppressLayerClick = layerDrag.moved = true;
          layerDrag.node.position({ x: layerDrag.originX + dx, y: layerDrag.originY + dy });
          imageLayer.batchDraw();
          uiLayer.batchDraw();
        }
        return;
      }
      if (!drawing || !stage || !selection) return;
      const p = stage.getPointerPosition();
      if (!p) return;
      const local = toLocal(p);
      if (selection.kind === "rect") { selection.points[1] = local; drawSelection(); }
      else if (tool === "free") {
        const last = selection.points.at(-1);
        if (Math.hypot(local[0] - last[0], local[1] - last[1]) > 1.5) { selection.points.push(local); drawSelection(); }
      }
    });
    window.addEventListener("mouseup", () => {
      if (vecDrag) {
        const d = vecDrag;
        vecDrag = null;
        const dx = round1(d.dx), dy = round1(d.dy);
        if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) moveSelectedElement(dx, dy).catch(() => {});
        else {if(d.dx||d.dy)rerenderLayerNode(d.layerIndex);drawVecSelection();}
        return;
      }
      if (text.drag) { text.drag = null; return; }
      if(tool==="brush" && maskDrawing){finishMask();return;}
      if (paint.session?.drawing) { endStroke(); return; }
      if (cropDrag) {
        // 框外轻点不算重画，恢复原来的裁剪框
        if (cropDrag.dir === "new" && cropRect && (cropRect.w < 16 || cropRect.h < 16)) cropRect = fitCropRect(cropDrag.prev);
        cropDrag = null;
        drawCrop(); updateCropBar();
        return;
      }
      finishPan();
      if (layerDrag) {
        const { node, index, moved } = layerDrag;
        layerDrag = null;
        if (moved) {
          if (standalone) pushLocalEdit();
          // node.x() 是图层中心（旋转/缩放锚点），保存回左上角画布坐标。
          saveLayerOffset(index, node.x() - node.width() / 2, node.y() - node.height() / 2);
        }
      }
      if (drawing) { drawing = false; if (selection?.kind === "rect" || selection?.kind === "free") finishSelection(); }
    });

    const ro = new ResizeObserver(() => {
      if (!stage) return;
      const h = $("stage-host");
      stage.width(h.clientWidth || 800);
      stage.height(h.clientHeight || 600);
      drawSelection();
      updateZoom();
    });
    ro.observe($("stage-host"));
  }

  function updateZoom() {
    if(tool==="brush"||tool==="eraser")updateRing();
    const pct = `${Math.round((stage ? stage.scaleX() : 1) * 100)}%`;
    $("zoom-level").textContent = pct;
    const cz = $("ci-zoom"); if (cz) cz.textContent = pct;
    drawRulers();
    // 裁剪框 / 文字框的边框与控制点按屏幕像素固定大小，缩放后必须重绘
    if (cropMode) drawCrop();
    if (tool === "text") drawTextFrame();
  }

  // ---- 画布信息：宽高可编辑 + 颜色模式/背景/显示模式/缩放/标签页/图层 ----
  function renderCanvasInfo() {
    const doc = currentDoc();
    const layers = docLayers();
    const docs = state?.documents || [];
    const w = Math.round(canvasSize.w || 0), h = Math.round(canvasSize.h || 0);
    const cw = $("ci-w"), ch = $("ci-h");
    if (cw && document.activeElement !== cw) cw.value = w || "";
    if (ch && document.activeElement !== ch) ch.value = h || "";
    const mime = (layers.find((l) => l.mime)?.mime || "image/png").split("/")[1] || "png";
    const alpha = layers.length > 1 || mime !== "jpeg";
    $("ci-color").textContent = `${alpha ? "RGBA" : "RGB"} · 8bit`;
    $("ci-bg").textContent = checker ? "透明" : "白色";
    $("ci-mode").textContent = doc?.kind === "stack" ? `叠加 · ${doc.layerCount || layers.length} 层` : (layers.length ? "单图浏览" : "空");
    $("ci-tabs").textContent = `${docs.length} 个`;
    $("ci-layers").textContent = `${layers.length} 个`;
    $("dim-label").textContent = w && h ? `${w} × ${h} px` : "—";
    $("ci-mega").textContent = w && h ? `${(w * h / 1e6).toFixed(2)} MP` : "—";
    updateCanvasValidation();
  }

  function updateCanvasValidation() {
    for (const id of ["ci-w", "ci-h"]) {
      const input = $(id);
      input.classList.toggle("invalid", !input.validity.valid);
    }
  }

  async function applyCanvasSize() {
    const doc = currentDoc();
    if (!doc) { setSendStatus("没有可调整的画布"); return; }
    const width = $("ci-w").valueAsNumber, height = $("ci-h").valueAsNumber;
    if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 8192)) {
      setSendStatus("请输入 1–8192 之间的整数宽高");
      return;
    }
    if (width === Math.round(canvasSize.w) && height === Math.round(canvasSize.h)) return;
    if (standalone) {
      const d = currentDoc(); if (d) { d.width = width; d.height = height; }
      renderLayers(); applyState(state); fitView(); renderCanvasInfo();
      setSendStatus(`独立预览：画布已调整为 ${width}×${height}`);
      return;
    }
    try {
      const r = await callTool("resize_canvas", { documentId: doc.id, width, height });
      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
      setSendStatus(`画布已调整为 ${width}×${height}，图层大小保持不变`);
    } catch (e) {
      setSendStatus(`调整画布失败：${e.message}`);
    } finally {
      renderCanvasInfo();
    }
  }

  /** 顶部“调整画布”按钮：展开画布信息卡片并聚焦宽度输入。 */
  function focusCanvasSize() {
    const box = $("canvas-info");
    if (box.classList.contains("collapsed")) {
      box.classList.remove("collapsed");
      $("canvas-heading").setAttribute("aria-expanded", "true");
    }
    const w = $("ci-w");
    w.focus(); w.select();
    setSendStatus("输入宽高后按 Enter 调整画布，图层大小保持不变");
  }

  function saveView() {
    if(state?.requiresFolder)return;
    if (!stage || !hostReady) return;
    callTool("set_bitmap_view", { quiet:true, documentId:activeDocId, panX: stage.x(), panY: stage.y(), zoom: stage.scaleX(), selected: selectedIndex }).catch(() => {});
  }

  /** 保存图层在固定画布内的位置；坐标取整，避免视图状态被浮点噪声污染。 */
  function saveLayerOffset(index, x, y) {
    const px = Math.round(x), py = Math.round(y);
    const l = findLayer(index);
    if (l) { l.offsetX = px; l.offsetY = py; for (const item of docLayers()) delete item.report; renderPanel(); }
    if (!standalone) callTool("set_layer_offset", { index, x: px, y: py }).catch(error => {
      if(l===findLayer(index)){setSendStatus("图层位置未保存："+error.message);refresh().catch(()=>{});}
    });
  }

  function loadImage(src,signal) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      function finish(error){
        img.onload=img.onerror=null;
        signal?.removeEventListener("abort",cancel);
        if(error)reject(error);
        else resolve(img);
      }
      function cancel(){
        finish(new Error("已停止加载旧画布"));
        img.removeAttribute("src");
      }
      if(signal?.aborted)return cancel();
      signal?.addEventListener("abort",cancel,{once:true});
      img.onload = () => finish();
      img.onerror = () => finish(new Error("图片加载失败"));
      img.src = src;
    });
  }

  function layerShown(l) {
    if (l.visible===false || !flatten) return l.visible!==false;
    const order=currentDoc()?.layerIndexes||[];
    if(findLayer(selectedIndex)?.effects?.stackAdjustment)return order.indexOf(l.index)<=order.indexOf(selectedIndex);
    return l.index===selectedIndex;
  }
  function syncVisibility(redrawPanel = true) {
    const layers = docLayers();
    for (const l of layers) { delete l.report; layerNodes.get(l.index)?.visible(layerShown(l)); }
    $("flatten-toggle").setAttribute("aria-pressed", String(flatten));
    $("flatten-toggle").textContent = flatten ? "退出单层预览" : "仅显示当前层";
    $("empty-state").hidden = layers.some(l => layerNodes.get(l.index)?.visible());
    imageLayer?.batchDraw();
    syncLayerHandles();
    if (redrawPanel) renderPanel();
  }

  // Inspect raw alpha in horizontal strips, never modify the live canvas or the source.
  function alphaStats(data, cover, start, opaqueLayer) {
    let ink = 0, exposed = 0;
    for (let p=3, k=start; p<data.length; p+=4,k++) {
      const a = data[p];
      if (!a) continue;
      ink++;
      if (!cover[k]) exposed++;
      if (a === 255 && opaqueLayer) cover[k] = 1;
    }
    return {ink,exposed};
  }

  function inspectLayers() {
    if (!layerNodes.size) return setSendStatus("图层尚未加载，请稍后重试");
    const {w,h} = canvasSize;
    const layers = docLayers().reverse();
    if (!w || !h || !layers.length) return;
    if (w*h > 64000000) return setSendStatus("画布太大，暂不支持像素检查");
    const mask = new Uint8Array(w*h);
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d",{willReadFrequently:true});
    function scan(width,height,draw,coverage,opaque) {
      cv.width = width; cv.height = Math.min(height,256);
      let ink=0, exposed=0;
      if (!cv.width || !cv.height) throw new Error("图层尺寸无效");
      for (let y=0;y<height;y+=cv.height) {
        ctx.setTransform(1,0,0,1,0,0);
        ctx.clearRect(0,0,width,cv.height);
        ctx.save(); ctx.translate(0,-y); draw(ctx); ctx.restore();
        const pixels = ctx.getImageData(0,0,width,Math.min(cv.height,height-y)).data;
        if (!coverage) {
          for (let j=3;j<pixels.length;j+=4) if (pixels[j]) return true;
        } else {
          const result = alphaStats(pixels,coverage,y*width,opaque);
          ink+=result.ink; exposed+=result.exposed;
        }
      }
      return coverage ? {ink,exposed} : false;
    }
    for (const l of layers) {
      const node = layerNodes.get(l.index);
      if (!node) { l.report = "未加载，点刷新重试"; continue; }
      if (!layerShown(l) || !l.opacity) { l.report = ""; continue; }
      if(l.effects?.stackAdjustment){l.report="调整下方合成结果";continue;}
      const img = node.image();
      try {
        const {ink,exposed} = scan(w,h,c=>{
          c.translate(node.x(),node.y()); c.rotate(node.rotation()*Math.PI/180);
          c.scale(node.scaleX(),node.scaleY());
          c.drawImage(img,-node.offsetX(),-node.offsetY(),node.width(),node.height());
        },mask,l.opacity === 1 && (!l.blend || l.blend === "normal") && !l.adjustments?.blur);
        if (!ink) {
          const hasPixels = scan(img.naturalWidth || img.width,img.naturalHeight || img.height,c=>c.drawImage(img,0,0));
          l.report = hasPixels ? "内容在画布外" : "全透明，无可见像素";
        } else l.report = exposed ? "有可见内容" : "被上层完全遮挡";
      } catch { l.report = "无法检查像素"; }
    }
    cv.width = cv.height = 0;
    renderPanel();
    setSendStatus("检查完成，结果见左侧图层列表。按当前图层位置和原始透明度估算，不含滤镜效果。");
  }

  let renderEpoch = 0;
  let renderAbort = null;
  function releaseLayerImages(){
    // 清理旧页专用的解码图与离屏画布，不改动 state 中的原图、SVG 或历史。
    for(const node of layerNodes.values()){
      for(const img of new Set([node.maskSource,node.image?.()])){
        if(img instanceof HTMLCanvasElement)img.width=img.height=0;
        else if(img instanceof HTMLImageElement)img.removeAttribute("src");
      }
    }
  }
  function maskStencil(mask,l,cv,buffers={},viewport=null){
    const stencil=buffers.stencil??=makeCanvas(cv.width,cv.height),m=stencil.getContext("2d");
    m.globalCompositeOperation="source-over";
    m.clearRect(0,0,cv.width,cv.height);
    m.save();
    if(viewport)m.setTransform(viewport[0],0,0,viewport[1],viewport[2],viewport[3]);
    else m.scale(cv.width/l.width,cv.height/l.height);
    if(mask.points){
      m.beginPath();
      for(const [x,y] of mask.points) m.lineTo(x,y);
      m.closePath();m.fill("evenodd");
    }else m.fillRect(0,0,cv.width,cv.height);
    m.lineCap=m.lineJoin="round";
    for(const {points,size,mode} of mask.strokes||[]){
      m.globalCompositeOperation=mode==="hide"?"destination-out":"source-over";
      m.beginPath();
      if(points.length===1){m.arc(...points[0],size/2,0,Math.PI*2);m.fill();}
      else {m.lineWidth=size;for(const p of points)m.lineTo(...p);m.stroke();}
    }
    m.restore();
    return stencil;
  }
  function maskImage(l,img,buffers={}) {
    const mask=l?.effects?.mask;
    if (!mask?.enabled) return img;
    const cv=buffers.view??=makeCanvas(l.width,l.height),ctx=cv.getContext("2d");
    ctx.globalCompositeOperation="copy";
    ctx.drawImage(img,0,0,cv.width,cv.height);
    const stencil=maskStencil(mask,l,cv,buffers);
    ctx.globalCompositeOperation=mask.invert?"destination-out":"destination-in";
    ctx.drawImage(stencil,0,0);
    return cv;
  }
  // 在图层的堆叠位置处理已经绘制的像素，后续图层、底纹和操作手柄都不参与。
  function stackToneNode(l) {
    const node=new Konva.Shape({
      listening:false,visible:layerShown(l),opacity:l.opacity??1,width:canvasSize.w,height:canvasSize.h,
      name:"adjustment-layer",id:"layer-"+l.index,perfectDrawEnabled:false,
      sceneFunc(context,shape){
        const ctx=context._context, m=ctx.getTransform();
        const x=Math.max(0,Math.floor(m.e)), y=Math.max(0,Math.floor(m.f));
        const w=Math.min(ctx.canvas.width,Math.ceil(m.e+m.a*shape.width()))-x;
        const h=Math.min(ctx.canvas.height,Math.ceil(m.f+m.d*shape.height()))-y;
        if(w<=0||h<=0||!shape.opacity())return;
        const mask=shape.toneMask;
        const pixels=ctx.getImageData(x,y,w,h);
        let alpha=null;
        if(mask?.enabled&&(mask.points||mask.strokes?.length)){
          const stencil=maskStencil(mask,{width:shape.width(),height:shape.height()},pixels,{},[m.a,m.d,m.e-x,m.f-y]);
          alpha=stencil.getContext("2d").getImageData(0,0,w,h).data;
        }else if(mask?.enabled&&mask.invert)return;
        adjustmentFilter(shape.tone,alpha?mask:null,null,shape.opacity(),alpha)(pixels);
        ctx.putImageData(pixels,x,y);
      }
    });
    node.tone=l.effects.stackAdjustment;
    node.toneMask=l.effects.mask;
    return node;
  }

  // Isolate the base and consecutive clipped layers. Drawing source-atop directly
  // on imageLayer would also expose the upper pixels over unrelated backgrounds.
  const clipBuffers = new WeakMap();
  function clippingGroup(base){
    const group=new Konva.Group({globalCompositeOperation:base.globalCompositeOperation()});
    base.clipGroup=group;
    base.globalCompositeOperation("source-over");
    group.drawScene=function(canvas,top,buffer){
      const [bottom,...clips]=this.getChildren();
      if(!bottom)return this;
      if(flatten && !findLayer(selectedIndex)?.effects?.stackAdjustment){
        return Konva.Group.prototype.drawScene.call(this,canvas,top,buffer);
      }
      if(!bottom.visible()||!bottom.opacity())return this;
      const target=canvas.getContext()._context;
      const {width,height}=target.canvas;
      if(!width||!height)return this;
      // 同一个目标画布上的剪切组按顺序绘制，共用一块临时缓冲区。
      let scratch=clipBuffers.get(canvas);
      if(!scratch){
        scratch=new canvas.constructor({width,height,pixelRatio:1});
        clipBuffers.set(canvas,scratch);
      }else if(scratch.width!==width||scratch.height!==height)scratch.setSize(width,height);
      const ctx=scratch.getContext()._context;
      ctx.resetTransform();
      ctx.clearRect(0,0,width,height);
      ctx.globalCompositeOperation="source-over";
      ctx.setTransform(target.getTransform());
      bottom.drawScene(scratch,top,buffer);
      const mixed=clips.some(n=>n.visible()&&n.globalCompositeOperation()!=="source-over");
      let alpha;
      if(mixed){
        // Blend modes need an opaque backdrop. Keep the base alpha for the final pass.
        const pixels=ctx.getImageData(0,0,width,height);
        alpha=new Uint8Array(width*height);
        for(let j=0;j<alpha.length;j++){
          alpha[j]=pixels.data[4*j+3];
          pixels.data[4*j+3]=255;
        }
        ctx.putImageData(pixels,0,0);
      }else ctx.globalCompositeOperation="source-atop";
      for(const node of clips)node.drawScene(scratch,top,buffer);
      if(alpha){
        const pixels=ctx.getImageData(0,0,width,height);
        for(let j=0;j<alpha.length;j++)pixels.data[4*j+3]=alpha[j];
        ctx.putImageData(pixels,0,0);
      }
      target.save();
      target.resetTransform();
      target.globalCompositeOperation=this.globalCompositeOperation();
      target.drawImage(ctx.canvas,0,0);
      target.restore();
      return this;
    };
    return group;
  }

  async function renderLayers() {
    if(disposed)return;
    renderAbort?.abort();
    renderAbort=new AbortController();
    const {signal}=renderAbort;
    const epoch = ++renderEpoch;
    ensureStage();
    transformer.nodes([]);
    surfaceLayer.destroyChildren();
    imageLayer.destroyChildren();
    if(vecTransform){vecTransform.destroy();vecTransform=null;}
    if(vecSelNode){vecSelNode.destroy();vecSelNode=vecBoxNode=null;}
    for(const dot of vecVertexNodes)dot.destroy();
    vecVertexNodes=[];
    canvasGroup = new Konva.Group({ x: 0, y: 0, name: "canvas-group" });
    imageLayer.add(canvasGroup);
    layerNodes = new Map();
    const layers = docLayers();
      if (!layers.length) {
        canvasSize = { w: 0, h: 0 };
        $("empty-state").hidden = false;
        cropRect = null;
        updateZoom();
        drawSelection();
        drawCrop();
        return;
      }
    $("empty-state").hidden = true;

    // 先解码图片拿真实尺寸：旧注册表可能没有 width/height（尤其是 JPEG/WebP），
    // 不能因此把每个标签都退回成 512×512 或沿用上一个标签的画布。
    const doc = currentDoc();
    const loaded = [];
    for (const l of layers) {
      if(l.effects?.stackAdjustment){loaded.push({l});continue;}
      if (!l.src && l.format !== "svg") continue;
      try {
        const img = l.format === "svg" ? vectorCanvasFor(l) : await loadImage(l.src,signal);
        if (signal.aborted || epoch !== renderEpoch) return;
        const w = l.width || img.naturalWidth || img.width || 512;
        const h = l.height || img.naturalHeight || img.height || 512;
        if (!l.width) l.width = w;
        if (!l.height) l.height = h;
        loaded.push({ l, img, w, h });
      } catch (e) {
        if(signal.aborted || epoch!==renderEpoch)return;
        setSendStatus(`图层渲染失败（index=${l.index}）：${e.message}`);
      }
    }

    if (epoch !== renderEpoch) return;
    // 固定画布：每个标签页各自保存尺寸；单图标签默认就等于这张图本身的尺寸。
    const sized = layers.filter((l) => l.width && l.height);
    let W = doc?.width || (layers.length === 1 ? sized[0]?.width : 0)
      || (sized.length ? Math.max(...sized.map((l) => l.width)) : 0);
    let H = doc?.height || (layers.length === 1 ? sized[0]?.height : 0)
      || (sized.length ? Math.max(...sized.map((l) => l.height)) : 0);
    if (doc && layers.length === 1 && sized.length === 1) {
      W = doc.width || W; H = doc.height || H;
      doc.width = W; doc.height = H;
    }
    canvasSize = { w: W || 512, h: H || 512 };

    canvasSurface = new Konva.Rect({
      x: 0, y: 0, width: canvasSize.w, height: canvasSize.h,
      ...(checker ? { fillPatternImage: checkerPattern } : { fill: "#ffffff" }),
      listening: true, name: "canvas-surface",
    });
    surfaceLayer.add(canvasSurface);
    // 画布外内容一律不显示；图层只能在画布内移动布局。
    canvasGroup.clip({ x: 0, y: 0, width: canvasSize.w, height: canvasSize.h });

    let clipGroup=null;
    const decoded=new Map(loaded.map(item=>[item.l.index,item]));
    for (const [pos,l] of layers.entries()) {
      const clipped=l.effects?.clipped && pos>0 && !layers[pos-1].effects?.stackAdjustment;
      if(!clipped)clipGroup=null;
      if(!decoded.has(l.index) || (clipped&&!clipGroup))continue;
      const {img,w,h}=decoded.get(l.index);
      if(l.effects?.stackAdjustment){
        const node=stackToneNode(l);
        canvasGroup.add(node);
        layerNodes.set(l.index,node);
        continue;
      }
      const visible = layerShown(l);
      // 绕图层中心旋转/缩放：位置给中心点，offset 给半尺寸，left = x - offset*scale。
      const sx = Number(l.scaleX) > 0 ? Number(l.scaleX) : 1;
      const sy = Number(l.scaleY) > 0 ? Number(l.scaleY) : 1;
      const node = new Konva.Image({
        image: maskImage(l,img), width: w, height: h,
        x: (l.offsetX || 0) + w / 2, y: (l.offsetY || 0) + h / 2,
        offsetX: w / 2, offsetY: h / 2,
        rotation: Number(l.rotation) || 0, scaleX: sx, scaleY: sy,
        visible, opacity: l.opacity, id: `layer-${l.index}`, name: "bitmap-layer",
      });
      node.maskSource=img;
      applyLayerVisual(node, l);
      node.on("click tap", (e) => {
        if (tool || suppressLayerClick || l.index === selectedIndex) return;
        e.cancelBubble = true;
        selectLayer(l.index);
      });
      if(l.effects?.mask?.enabled && l.effects.mask.below){
        // Erase only earlier siblings. The checkerboard lives on its own canvas.
        const cut=new Konva.Image({width:w,height:h,listening:false,globalCompositeOperation:"destination-out"});
        const sync=()=>cut.setAttrs({x:node.x(),y:node.y(),offsetX:w/2,offsetY:h/2,
          rotation:node.rotation(),scaleX:node.scaleX(),scaleY:node.scaleY(),opacity:node.opacity(),visible:node.visible()});
        node.on("xChange yChange rotationChange scaleXChange scaleYChange opacityChange visibleChange",sync);
        sync();
        node.updateCut=mask=>{
          const stencil=maskStencil(mask,l,{width:w,height:h});
          if(mask.invert)cut.image(stencil);
          else{
            const inverse=makeCanvas(w,h),ctx=inverse.getContext("2d");
            ctx.fillRect(0,0,w,h);ctx.globalCompositeOperation="destination-out";ctx.drawImage(stencil,0,0);
            cut.image(inverse);
          }
        };
        node.updateCut(l.effects.mask);
        canvasGroup.add(cut);
      }
      if(!clipped && layers[pos+1]?.effects?.clipped){
        clipGroup=clippingGroup(node);
        canvasGroup.add(clipGroup);
      }
      (clipGroup||canvasGroup).add(node);
      layerNodes.set(l.index, node);
    }

    // 边界画在裁剪组之外，始终可见，用来区分画布内外。
    canvasFrame = new Konva.Rect({
      x: 0, y: 0, width: canvasSize.w, height: canvasSize.h,
      stroke: "#8daeff", strokeWidth: 2, strokeScaleEnabled: false,
      listening: false, name: "canvas-frame",
    });
    imageLayer.add(canvasFrame);

    syncLayerHandles();
    $("empty-state").hidden = [...layerNodes.values()].some((n) => n.visible());
    // 画布尺寸可能因裁剪/调整而变化，裁剪框跟着收进新画布
    if (cropMode && cropRect) { cropRect = fitCropRect(cropRect); updateCropBar(); }
    updateZoom();
    drawSelection();
    drawCrop();
    // 节点是重建过的：箭头选中的元素框也要跟着重画（模型变了就自然消失）
    if(vecSel){
      if(vecSelectedTarget()&&vecSel.layerIndex===selectedIndex&&layerNodes.get(selectedIndex)?.visible()){
        setObjectIds(findLayer(selectedIndex),[vecSel.elementId,...vecMultiIds]);
      }else clearVectorSelection(true);
    }
    // 节点是重建过的：落笔会话要把本地 canvas 重新挂到新节点上，否则画的东西看不见
    if (paint.session) {
      if (layerNodes.has(paint.session.index)) rebindPaintNode();
      else teardownPaint();
    }
  }

  function fitView() {
    if (!stage) return;
    // 以固定画布为基准适配窗口，而不是以可能被移出画布的图层为基准。
    const w = canvasSize.w, h = canvasSize.h;
    if (!w || !h) return;
    const sw = stage.width(), sh = stage.height();
    const s = Math.max(0.05, Math.min((sw - 48) / w, (sh - 76) / h, 1));
    stage.scale({ x: s, y: s });
    stage.position({ x: (sw - w * s) / 2, y: (sh - h * s) / 2 });
    updateZoom(); saveView();
  }

  function zoomAt(factor) {
    if (!stage) return;
    const cx = stage.width() / 2, cy = stage.height() / 2;
    const old = stage.scaleX();
    const next = Math.max(0.05, Math.min(8, old * factor));
    const p = { x: (cx - stage.x()) / old, y: (cy - stage.y()) / old };
    stage.scale({ x: next, y: next });
    stage.position({ x: cx - p.x * next, y: cy - p.y * next });
    updateZoom(); saveView();
  }

  // ---- 标尺：显示画布内部坐标，随视口缩放 / 平移实时联动 ----
  const RULER_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

  function rulerStep(scale) {
    return RULER_STEPS.find((v) => v * scale >= 64) || RULER_STEPS[RULER_STEPS.length - 1];
  }

  function rulerCanvas(canvas, w, h, dpr) {
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#2b2b2b"; ctx.fillRect(0, 0, w, h);
    return ctx;
  }

  function drawRulers() {
    const rh = $("ruler-h"), rv = $("ruler-v");
    if (!rh || !rv) return;
    const w = rh.clientWidth, h = rh.clientHeight, vw = rv.clientWidth, vh = rv.clientHeight;
    if (!w || !h || !vw || !vh) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const s = stage ? stage.scaleX() || 1 : 1;
    const ox = stage ? stage.x() : 0, oy = stage ? stage.y() : 0;
    const step = rulerStep(s), minor = step / 5;

    // 水平标尺：数字在上，刻度自底边向上；主刻度 7px，次刻度 3px
    const hc = rulerCanvas(rh, w, h, dpr);
    hc.lineWidth = 1; hc.font = "9px sans-serif"; hc.textBaseline = "top";
    hc.strokeStyle = "#565656"; hc.beginPath();
    const hmFrom = Math.floor((-ox / s) / minor) * minor, hmTo = Math.ceil(((w - ox) / s) / minor) * minor;
    for (let v = hmFrom; v <= hmTo; v += minor) {
      if (Math.abs(v / step - Math.round(v / step)) < 1e-6) continue;
      const x = Math.round(ox + v * s) + 0.5;
      if (x >= 0 && x <= w) { hc.moveTo(x, h); hc.lineTo(x, h - 3); }
    }
    hc.stroke();
    hc.strokeStyle = "#8a8a8a"; hc.fillStyle = "#bdbdbd"; hc.beginPath();
    const hFrom = Math.floor((-ox / s) / step) * step, hTo = Math.ceil(((w - ox) / s) / step) * step;
    for (let v = hFrom; v <= hTo; v += step) {
      const x = Math.round(ox + v * s) + 0.5;
      if (x < 0 || x > w) continue;
      hc.moveTo(x, h); hc.lineTo(x, h - 7);
      hc.fillText(String(v), x + 2, 1);
    }
    hc.stroke();
    const hOrigin = Math.round(ox);
    if (hOrigin >= 0 && hOrigin <= w) {
      hc.fillStyle = "#8daeff"; hc.beginPath();
      hc.moveTo(hOrigin - 4, 0); hc.lineTo(hOrigin + 4, 0); hc.lineTo(hOrigin, 6);
      hc.closePath(); hc.fill();
    }

    // 垂直标尺：数字竖排（旋转 -90°），刻度自右边向左
    const vc = rulerCanvas(rv, vw, vh, dpr);
    vc.lineWidth = 1; vc.font = "9px sans-serif"; vc.textBaseline = "middle";
    vc.strokeStyle = "#565656"; vc.beginPath();
    const vmFrom = Math.floor((-oy / s) / minor) * minor, vmTo = Math.ceil(((vh - oy) / s) / minor) * minor;
    for (let v = vmFrom; v <= vmTo; v += minor) {
      if (Math.abs(v / step - Math.round(v / step)) < 1e-6) continue;
      const y = Math.round(oy + v * s) + 0.5;
      if (y >= 0 && y <= vh) { vc.moveTo(vw, y); vc.lineTo(vw - 3, y); }
    }
    vc.stroke();
    vc.strokeStyle = "#8a8a8a"; vc.fillStyle = "#bdbdbd"; vc.beginPath();
    const vFrom = Math.floor((-oy / s) / step) * step, vTo = Math.ceil(((vh - oy) / s) / step) * step;
    for (let v = vFrom; v <= vTo; v += step) {
      const y = Math.round(oy + v * s) + 0.5;
      if (y < 0 || y > vh) continue;
      vc.moveTo(vw, y); vc.lineTo(vw - 7, y);
      vc.save(); vc.translate(vw - 10, y); vc.rotate(-Math.PI / 2); vc.fillText(String(v), 0, 0); vc.restore();
    }
    vc.stroke();
    const vOrigin = Math.round(oy);
    if (vOrigin >= 0 && vOrigin <= vh) {
      vc.fillStyle = "#8daeff"; vc.beginPath();
      vc.moveTo(0, vOrigin - 4); vc.lineTo(0, vOrigin + 4); vc.lineTo(6, vOrigin);
      vc.closePath(); vc.fill();
    }
  }

  // ---- 选区工具（画布内部坐标，随对话一起发给 Qoder） ----
  function onSelectionDown(e, p, local) {
    const layer=selectionLayer();
    if(!layer||!layerShown(layer))return;
    if(layer.index!==selectedIndex)selectLayer(layer.index);
    if(selection?.closed)clearSelection();
    const intent={layerIndex:layer.index,additive:!!(e.evt?.shiftKey||e.evt?.ctrlKey||e.evt?.metaKey)};
    ++refreshId;refreshing=false;
    if (tool === "poly") {
      const now = Date.now();
      const isDouble = selection && selection.kind === "poly" && now - lastPolyDown.t < 350
        && Math.hypot(p.x - lastPolyDown.x, p.y - lastPolyDown.y) < 8;
      lastPolyDown = { t: now, x: p.x, y: p.y };
      if (isDouble) { removeDuplicatePolyPoint(); finishSelection(); return; }
      if (!selection || selection.kind !== "poly") {
        selection = { ...intent,kind: "poly", points: [local], closed: false };
        setSendStatus("继续点击添加顶点，双击或点回起点闭合");
      } else {
        const first = selection.points[0];
        if (selection.points.length >= 3 && Math.hypot(local[0] - first[0], local[1] - first[1]) * (stage.scaleX() || 1) <= 10) {
          finishSelection(); return;
        }
        const last = selection.points.at(-1);
        if (Math.hypot(local[0] - last[0], local[1] - last[1]) < 0.5) return;
        selection.points.push(local);
      }
      drawSelection();
      return;
    }
    drawing = true;
    selection = tool === "free" ? {...intent,kind:"free",points:[local],closed:false} :
      {...intent,kind:"rect",points:[local,local],closed:false};
    drawSelection();
  }

  function removeDuplicatePolyPoint() {
    if (!selection || selection.kind !== "poly" || selection.points.length < 2) return;
    const a = selection.points.at(-1), b = selection.points.at(-2);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) * (stage.scaleX() || 1) < 8) selection.points.pop();
  }

  function finishSelection() {
    if (!selection || selection.closed) return;
    const pts = selection.points;
    const need = selection.kind === "rect" ? 2 : 3;
    if (pts.length < need) { clearSelection(); setSendStatus("选区点太少，请重试"); return; }
    {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const minX = Math.floor(Math.min(...xs)), minY = Math.floor(Math.min(...ys));
      const maxX = Math.ceil(Math.max(...xs)), maxY = Math.ceil(Math.max(...ys));
      selection.bbox = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
      if (selection.bbox.width < 3 || selection.bbox.height < 3) { clearSelection(); setSendStatus("选区太小，请重试"); return; }
    }
    selection.closed=true;
    const layer=findLayer(selection.layerIndex);
    if(layer?.format==="svg"&&!layer.effects?.stackAdjustment){
      const region=selection;
      selection=null; drawing=false;drawSelection();
      if(tool!=="pick")setTool("pick");
      selectVectorRegion(layer,region);
      return;
    }
    drawSelection();
    setSendStatus("像素选区已就绪 · 可用画笔在选区内编辑，取消选择后恢复整层绘制");
    syncPixelSelection(regionForMessage());
  }

  function clearSelection(){
    const synced=selection?.closed||state?.selection?.documentId===activeDocId;
    selection=null;drawing=false;
    lastPolyDown={t:0,x:0,y:0};
    drawSelection();
    if(synced)syncPixelSelection(null);
    setSendStatus("选区已清除");
  }

  function deselectAll(){
    if(vecDrag||vecBoxNode?.scratch)rerenderLayerNode(vecSel?.layerIndex);
    clearVectorSelection(true);
    clearSelection();
    if(paint.session?.touched)renderPaintView();
  }

  function drawSelection() {
    if (selectionNode) { selectionNode.destroy(); selectionNode = null; }
    if (!uiLayer) return;
    if (selection && selection.points.length) {
      const pts = selection.points;
      const common = { stroke: "#a8b9ff", strokeWidth: 1.5 / (stage.scaleX() || 1), dash: [6, 4], listening: false };
      if (selection.kind === "rect" && pts.length >= 2) {
        const [a, b] = pts;
        selectionNode = new Konva.Rect({ ...common, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]) });
      } else {
        selectionNode = new Konva.Line({ ...common, points: pts.flat(), closed: !!selection.closed, fill: selection.closed ? "#8daeff14" : undefined });
      }
      uiLayer.add(selectionNode);
    }
    uiLayer.batchDraw();
    updateSelInfo();
  }

  function downsample(points, max) {
    if (points.length <= max) return points;
    const step = points.length / max;
    const out = [];
    for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)]);
    return out;
  }

  function regionForMessage() {
    if (!selection?.closed) return null;
    const pts = downsample(selection.points.map(([x, y]) => [Math.round(x), Math.round(y)]), 600);
    if (selection.kind === "rect") return { type: "rect", ...selection.bbox };
    if (selection.kind === "poly") return { type: "polygon", points: pts, bbox: selection.bbox };
    return { type: "freehand", points: pts };
  }

  function describeRegion(r) {
    if (!r) return "未指定选区，可修改整张图片。";
    if (r.type === "rect") return `矩形选区（图片内部坐标）：x=${r.x}, y=${r.y}, width=${r.width}, height=${r.height}。请重点修改该区域，区域外保持不变。`;
    if (r.type === "polygon") return `多边形选区顶点（图片内部坐标，依次连接并闭合）：${JSON.stringify(r.points)}。请只修改该多边形围成的区域，区域外保持不变。`;
    return `手绘选区轮廓点（图片内部坐标，按绘制顺序依次连接并闭合）：${JSON.stringify(r.points)}。这是用户手绘的精确轮廓，请按轮廓范围修改，不要用外接矩形代替，区域外保持不变。`;
  }

  /** 「对象选择」箭头选中的元素 → 随提示词一起发给 Agent 的目标描述。 */
  function vecTargetForMessage() {
    if (tool !== "pick") return null;
    const hit = vecSelectedTarget();
    if (!hit) return null;
    const items=vecSelectedElements(),b=items.length>1?vecElementsBBox(items.map(i=>i.el)):hit.bbox;
    return {
      elementIds:items.map(i=>i.el.id),groupId:objectGroup(items),
      documentId: currentDoc()?.id || null,
      layerIndex: hit.layer.index,
      elementId: hit.el.id,
      tag: items.length===1?hit.el.t:objectGroup(items)?"group":"selection",
      bbox: b ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null,
      text: hit.el.t === "text" ? String(hit.el.props?.text || "").slice(0, 40) : null,
    };
  }

  function updateSelInfo() {
    const el = $("sel-info");
    if (!selection) { if(vecSel)updateVecInfo();else el.textContent = "未选择区域"; return; }
    const n = selection.points.length;
    if (selection.kind === "rect") el.textContent = selection.bbox ? `矩形选区 (${selection.bbox.x},${selection.bbox.y}) ${selection.bbox.width}×${selection.bbox.height}` : "矩形选区：拖动中";
    else if (selection.kind === "poly") el.textContent = `多边形选区：${n} 顶点${selection.bbox ? ` · ${selection.bbox.width}×${selection.bbox.height}` : " · 未闭合"}`;
    else el.textContent = `手绘选区：${n} 点 · 轮廓原样发送`;
  }

  const TOOL_NAMES = { rect: "矩形选区", poly: "多边形选区", free: "手绘选区", pan: "抓手工具", crop: "裁剪", brush: "画笔", eraser: "橡皮擦", shape: "图形", fill: "填充", gradient: "渐变", text: "文字", pick: "像素 / 对象选择" };
  function setTool(next,mode=null,id=null) {
    // 选区工具跨标签页保持激活。重复点击或按快捷键时仍准备框选，退出用 V / Esc。
    if(next===tool && ["rect","poly","free","pick"].includes(next))return;
    if(paint.session?.drawing)endStroke();
    if(next==="eraser"&&tool!=="eraser")paint.eraser.mode="brush";
    if(maskDrawing){maskDrawing=null;renderLayers();}
    if(maskTarget){
      $("paint-bar").hidden=true;
      document.querySelectorAll(".adj-row.active").forEach(row=>row.classList.remove("active"));
    }
    maskTarget=mode?{index:selectedIndex,mode,id}:null;
    // 进入裁剪时优先沿用已有的矩形选区作为初始裁剪框
    const prefill = next === "crop" && tool !== "crop" && selection?.kind === "rect" && selection.bbox ? { ...selection.bbox } : null;
    tool = tool === next && !mode ? null : next;
    updateRing();
    layerDrag = null;
    drawing = false;
    if (selection && !(selection.closed && (tool==="brush"||tool==="eraser") && !maskTarget && selectionLayer()?.format!=="svg")) clearSelection();
    for (const btn of document.querySelectorAll(".tool[data-tool]")) btn.setAttribute("aria-pressed", String(btn.dataset.tool === tool));
    $("pan-tool").setAttribute("aria-pressed", String(tool === "pan"));
    $("crop-tool").setAttribute("aria-pressed", String(tool === "crop"));
    $("select-tool").setAttribute("aria-pressed", String(!tool));
    syncLayerHandles();
    if(vecSel&&["fill","gradient","pick"].includes(tool))drawVecSelection();
    if (tool === "crop") enterCrop(prefill);
    else if (cropMode) exitCrop();
    uiLayer.batchDraw();
    const doc = currentDoc();
    $("tool-label").textContent = tool ? TOOL_NAMES[tool] : `选择图层 · ${doc?.kind === "stack" ? "叠加模式" : "浏览模式"}`;
    $("workspace").dataset.mode = ["text", "pick"].includes(tool) ? tool : ["rect", "poly", "free", "crop", "brush", "eraser", "shape", "fill", "gradient"].includes(tool) ? "select" : (tool === "pan" ? "pan" : "browse");
    // 填充 / 渐变作用于「选中的图形」，所以切到这两个工具时保留对象选中，其余工具照旧清空。
    if (tool !== "pick" && tool !== "fill" && tool !== "gradient") clearVectorSelection(true);
    if (tool !== "shape") paint.polyPts = [];
    $("vec-bool-bar").hidden = true;
    if(vecSel)updateVecInfo();
    $("hint").textContent = tool === "rect" ? "按住拖动拉出矩形选区，选区坐标会随提示词发送"
      : tool === "poly" ? "依次点击顶点，双击或点回起点闭合"
      : tool === "free" ? "按住自由描绘，轮廓点会原样发给模型"
      : tool === "crop" ? "拖动白点调整裁剪框 · 框内拖动移动 · 框外拖动重画 · 方向键微调 · Enter 裁剪 · Esc 取消"
      : tool === "pick" ? "位图拖出像素选区 · SVG 点选或框选对象 · Shift 多选 · 打组后整体变换"
      : tool === "eraser" ? "拖动擦除当前层笔迹 · [ ] 调整大小 · B 切回画笔 · Esc 退出"
      : tool === "brush" ? "按住拖动落笔 · [ ] 调笔刷大小 · X 交换色 · Shift 直线（松开前）· Esc 退出"
      : tool === "shape" ? "拖出图形 · 填充用前景色、边框用背景色 · 运算可选合并/减去/交叉/异或"
      : tool === "fill" ? (vecSel ? "点击画布，用前景色填充选中的图形" : paintTargetLayer()?.format==="svg" ? "点击闭合图形填色，点击空白处添加整层底色" : "点一下用前景色填充相近色区域 · 容差可调 · 减去=挖空")
      : tool === "gradient" ? (vecSel ? "在选中的图形上拖动，把渐变填进这个图形 · 未选中时新建整层渐变" : "从起点拖到终点拉渐变（前景→背景）· Esc 退出")
      : tool === "text" ? "点画布放文字框 · 拖动移动 · 面板调字体/字号/描边/阴影 · Ctrl+Enter 落笔 · Esc 退出"
      : tool === "pan" ? "拖动平移视图 · 滚轮缩放视图 · V 切回图层选择"
      : "拖动图层移动 · 边角缩放 · 顶部手柄旋转 · 点击画布外切换抓手";
    $("composer").classList.toggle("ai-target", ["rect", "poly", "free"].includes(tool));
    updateTargetLabel();
    // 落笔工具需要一个「本地 canvas 会话」，选中即准备好目标图层；退出即还原节点。
    if(maskTarget){
      if(paint.session)teardownPaint();
      $("tool-label").textContent=id?"本层调整蒙版":"蒙版画笔";
      $("hint").textContent="硬边圆笔 · X 切换隐藏/恢复 · [ ] 调大小 · Esc 完成";
      $("mask-mode").value=mode;
      updatePaintBar();syncPaintInputs();
    }else if (EDIT_TOOLS.includes(tool)) {
      preparePaint()
        .then(() => { syncPaintInputs(); if (tool === "text") enterText(); })
        .catch((e) => setSendStatus(`准备落笔失败：${e.message}`));
    } else if (paint.session) teardownPaint();
  }

  // ---- 撤销/重做：宿主用服务端历史栈，独立预览用本地快照 ----
  function updateHistoryButtons() {
    const h = standalone ? localHistory : (state?.history || { canUndo: false, canRedo: false });
    const canUndo = standalone ? h.past.length > 0 : !!h.canUndo;
    const canRedo = standalone ? h.future.length > 0 : !!h.canRedo;
    $("undo-edit").disabled = !canUndo;
    $("redo-edit").disabled = !canRedo;
  }

  function localSnapshot() {
    if (!state) return null;
    return {
      layers: (state.layers || []).map((l) => ({ index: l.index, effects:l.effects, visible: l.visible, locked: l.locked, opacity: l.opacity, offsetX: l.offsetX || 0, offsetY: l.offsetY || 0, blend:l.blend||"normal",rotation:l.rotation||0,scaleX:l.scaleX||1,scaleY:l.scaleY||1,...(l.format==="svg"?{svg:l.svg,draft:l.draft}:{}) })),
      documents: (state.documents || []).map((d) => ({
        id: d.id, layerIndexes: [...(d.layerIndexes || [])],
        width: d.width || (d.id === activeDocId ? canvasSize.w : d.width),
        height: d.height || (d.id === activeDocId ? canvasSize.h : d.height),
      })),
      activeDocId, selected: selectedIndex,
      selection: selection ? JSON.parse(JSON.stringify(selection)) : null,
    };
  }

  function pushLocalEdit() {
    if (!standalone || !state) return;
    localHistory.past.push(localSnapshot());
    if (localHistory.past.length > 50) localHistory.past.shift();
    localHistory.future = [];
    updateHistoryButtons();
  }

  function applyLocalSnapshot(snap) {
    if (!snap || !state) return;
    for (const l of state.layers || []) {
      const v = snap.layers.find((x) => x.index === l.index);
      if (v) Object.assign(l,v);
    }
    for (const d of state.documents || []) {
      const v = snap.documents.find((x) => x.id === d.id);
      if (v) {
        d.layerIndexes = [...v.layerIndexes];
        if (typeof v.width === "number" && v.width > 0) d.width = v.width;
        if (typeof v.height === "number" && v.height > 0) d.height = v.height;
      }
    }
    activeDocId = snap.activeDocId;
    selectedIndex = snap.selected;
    vecModels.clear();clearVectorSelection(true);
    selection = snap.selection ? JSON.parse(JSON.stringify(snap.selection)) : null;
    renderTabs(); renderLayers(); renderPanel(); renderCanvasInfo(); drawSelection(); updateTargetLabel(); updateHistoryButtons();
  }

  async function undoAction() {
    if (standalone) {
      if (!localHistory.past.length) return;
      localHistory.future.push(localSnapshot());
      applyLocalSnapshot(localHistory.past.pop());
      setSendStatus("已撤销上一步编辑");
      return;
    }
    try {
      if(text.items.length) await bakeTexts({reason:"save"});
      if(paint.session) setTool(null);
      const r = await callTool("undo_bitmap_edit");
      if (r?.structuredContent) { applyState(r.structuredContent); setSendStatus("已撤销上一步编辑"); }
    } catch (e) { setSendStatus(`撤销失败：${e.message}`); }
  }

  async function redoAction() {
    if (standalone) {
      if (!localHistory.future.length) return;
      localHistory.past.push(localSnapshot());
      applyLocalSnapshot(localHistory.future.pop());
      setSendStatus("已重做编辑");
      return;
    }
    try {
      if(paint.session) setTool(null);
      const r = await callTool("redo_bitmap_edit");
      if (r?.structuredContent) { applyState(r.structuredContent); setSendStatus("已重做编辑"); }
    } catch (e) { setSendStatus(`重做失败：${e.message}`); }
  }

  // ---- 导入 / 导出 ----
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
      reader.readAsDataURL(file);
    });
  }

  // ---- 导入来源：默认系统「下载」目录（Windows / macOS / Linux 各自解析） ----
  const IMAGE_PICKER_TYPES = [{
    description: "图片",
    accept: {
      "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"],
      "image/gif": [".gif"], "image/bmp": [".bmp"],
    },
  }];

  /**
   * 能否让选择器从「下载」开始：需要 File System Access API，且必须是顶层页面。
   * 跨源 iframe（宿主侧栏）里浏览器会拒绝弹选择器，只能回退到 <input type=file>。
   */
  function canStartInDownloads() {
    try { return typeof window.showOpenFilePicker === "function" && window.self === window.top; }
    catch { return false; }
  }

  async function pickImagesAtDownloads() {
    const handles = await window.showOpenFilePicker({ multiple: true, startIn: "downloads", types: IMAGE_PICKER_TYPES });
    return Promise.all(handles.map((h) => h.getFile()));
  }

  async function openImportPicker() {
    setImportMenu(false);
    if (canStartInDownloads()) {
      try {
        const files = await pickImagesAtDownloads();
        if (files?.length) await importFiles(files);
        return;
      } catch (err) {
        if (err?.name === "AbortError") return; // 用户自己取消，不用提示
        // 宿主策略/权限拒绝 → 回退系统文件框
      }
    }
    $("file-input").click();
    setSendStatus("已打开系统文件选择器：宿主不允许指定起始目录，请切到「下载」；或用下拉里的「从下载目录导入」");
  }

  /** 由服务器读「下载」目录（%USERPROFILE%\Downloads / ~/Downloads / xdg-user-dir DOWNLOAD），不受 iframe 限制。 */
  async function importFromDownloads() {
    setImportMenu(false);
    if (standalone) { setSendStatus("独立预览没有服务器，读不到下载目录；请用「选择图片」"); return; }
    try {
      const r = await callTool("import_bitmap_images", { fromDownloads: 12 });
      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
      const imported = r?.structuredContent?.imported || [];
      const dir = r?.structuredContent?.downloadsDir || "下载目录";
      setSendStatus(imported.length ? `已从 ${dir} 导入 ${imported.length} 张图片` : `「下载」目录没有可导入的图片（${dir}）`);
    } catch (e) { setSendStatus(`导入失败：${e.message}`); }
  }

  /** visible 显式设置；不传则切换。菜单开合只改 hidden，不做位移计算。 */
  function setImportMenu(visible) {
    const menu = $("import-menu");
    if (!menu) return;
    menu.hidden = !visible;
    $("import-menu-btn").setAttribute("aria-expanded", String(visible));
  }
  function toggleImportMenu() {
    const menu = $("import-menu");
    if (!menu) return;
    setImportMenu(menu.hidden);
  }

  async function importFiles(fileList) {
    const files = [...(fileList || [])].filter((f) => /^image\//i.test(f.type));
    if (!files.length) { setSendStatus("请选择图片文件"); return; }
    const images = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { setSendStatus(`${f.name} 超过 8MB，未导入`); continue; }
      images.push({ name: f.name, dataUrl: await readFileAsDataUrl(f) });
    }
    if (!images.length) return;
    const MAX = 50;
    if (!standalone) {
      try {
        const r = await callTool("import_bitmap_images", { images });
        if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
        const imported = r?.structuredContent?.imported || [];
        setSendStatus(`已导入 ${imported.length} 张图片${r?.structuredContent?.warnings?.length ? `：${r.structuredContent.warnings.join("；")}` : ""}`);
      } catch (e) { setSendStatus(`导入失败：${e.message}`); }
      return;
    }
    // 独立预览：直接追加到内存状态，不写磁盘；导入不计入撤销历史。
    const base = (state?.layers?.length) || 0;
    const added = images.map((im, k) => ({
      index: base + k, id: im.name, name: im.name.replace(/\.[^.]+$/, ""), fileName: im.name,
      tool: "imported", prompt: null,
      mime: /^data:([^;]+);/.exec(im.dataUrl)?.[1] || "image/png",
      size: Math.round(im.dataUrl.length * 0.75), createdAt: null, src: im.dataUrl,
      width: null, height: null, visible: true, locked: false, opacity: 1, offsetX: 0, offsetY: 0,
      groupKind: "single",
    }));
    state = state || { sessions: [], warnings: [], view: { panX: 0, panY: 0, zoom: 1 } };
    state.layers = [...(state.layers || []), ...added];
    state.documents = [
      ...(state.documents || []),
      ...added.map((l) => ({ id: `single-${l.index}`, name: l.name, kind: "single", groupKind: "single", groupId: null, layerCount: 1, layerIndexes: [l.index], width: null, height: null })),
    ];
    state.activeDocumentId = `single-${base}`;
    localHistory = { past: [], future: [] };
    selectedIndex = base; selection = null;
    applyState(state); fitView();
    setSendStatus(`独立预览：已载入 ${added.length} 张本地图片`);
  }

  // ---- 导出：模态框设置格式 / 质量 / 倍率 / 背景 / 文件名 / 存储位置 ----
  const EXPORT_FORMATS = {
    png: { mime: "image/png", ext: "png", alpha: true, label: "PNG" },
    jpeg: { mime: "image/jpeg", ext: "jpg", alpha: false, label: "JPEG" },
    webp: { mime: "image/webp", ext: "webp", alpha: true, label: "WebP" },
  };
  let exportPickedName = null;
  let exportNameAuto = true;
  let exportLastAlphaBg = "transparent";

  function exportNameFor(doc, w, h) {
    const base = (doc?.name || "bitmap").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60) || "bitmap";
    return `${base}-${Math.round(w || canvasSize.w)}x${Math.round(h || canvasSize.h)}`;
  }

  function exportOptions() {
    const format = $("export-format").value;
    const fmt = EXPORT_FORMATS[format] || EXPORT_FORMATS.png;
    const scale = Number($("export-scale").value) || 1;
    const quality = Number($("export-quality").value) || 92;
    let bg = $("export-bg").value;
    if (!fmt.alpha && bg === "transparent") bg = "white";
    return {
      format, fmt, scale, quality, bg,
      bgColor: $("export-bg-color").value || "#ffffff",
      name: ($("export-name").value || "").trim(),
      location: document.querySelector('input[name="export-loc"]:checked')?.value || "download",
      width: Math.max(1, Math.round(canvasSize.w * scale)),
      height: Math.max(1, Math.round(canvasSize.h * scale)),
    };
  }

  function estimateExportSize(o) {
    const px = o.width * o.height;
    if (o.format === "png") return px * 0.8; // 无损 + alpha 的粗略均值
    const q = Math.max(0.4, Math.min(1, o.quality / 100));
    return px * (o.format === "webp" ? 0.22 : 0.35) * q * q;
  }

  function formatBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return "未知";
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function updateExportForm() {
    const scale = Number($("export-scale").value) || 1;
    const outW = Math.max(1, Math.round(canvasSize.w * scale));
    const outH = Math.max(1, Math.round(canvasSize.h * scale));
    // 文件名跟随倍率自动更新；用户手动改过就不再覆盖。
    if (exportNameAuto) $("export-name").value = exportNameFor(currentDoc(), outW, outH);
    const o = exportOptions();
    const isPng = o.format === "png";
    $("quality-field").classList.toggle("is-disabled", isPng);
    $("export-quality").disabled = isPng;
    $("quality-value").textContent = isPng ? "无损" : String(o.quality);
    const bgSel = $("export-bg");
    const transparentOpt = bgSel.querySelector('option[value="transparent"]');
    if (transparentOpt) transparentOpt.disabled = !o.fmt.alpha;
    $("bg-color-row").hidden = bgSel.value !== "custom";
    const bgLabel = { transparent: "透明", white: "白色", black: "黑色", custom: o.bgColor }[o.bg] || "透明";
    const layers = docLayers().filter((l) => l.visible && l.src && !l.effects?.stackAdjustment).length;
    $("export-summary").textContent =
      `${o.width} × ${o.height} px · ${o.fmt.label} · 背景${bgLabel} · ${layers} 个可见图层 · 约 ${formatBytes(estimateExportSize(o))} · 文件名 ${(o.name || exportNameFor(currentDoc(), o.width, o.height))}.${o.fmt.ext}`;
    return o;
  }

  /** 切换格式：JPEG 不支持透明，自动落回白色；切回支持透明的格式时恢复用户原本的选择。 */
  function onExportFormatChange() {
    const fmt = EXPORT_FORMATS[$("export-format").value] || EXPORT_FORMATS.png;
    const bg = $("export-bg");
    const alphaBefore = bg.value;
    if (!fmt.alpha && bg.value === "transparent") {
      exportLastAlphaBg = "transparent";
      bg.value = "white";
    } else if (fmt.alpha && bg.value === "white" && exportLastAlphaBg === "transparent") {
      bg.value = "transparent";
    } else if (fmt.alpha && alphaBefore !== "transparent") {
      exportLastAlphaBg = alphaBefore;
    }
    updateExportForm();
  }

  function openExportDialog() {
    const doc = currentDoc();
    if (!doc || !canvasSize.w || !canvasSize.h) { setSendStatus("没有可导出的画布"); return; }
    if (!docLayers().some((l) => l.visible && l.src && !l.effects?.stackAdjustment)) { setSendStatus("当前标签页没有可见图层"); return; }
    $("export-name").value = exportNameFor(doc);
    exportNameAuto = true;
    $("export-progress").textContent = "";
    updateExportLocation();
    $("export-mask").hidden = false;
    $("export-confirm").focus();
    updateExportForm();
  }

  function closeExportDialog() {
    $("export-mask").hidden = true;
    $("export-images")?.focus();
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      const done = (blob) => blob?.size
        ? resolve(blob)
        : reject(new Error(`画布无法编码为 ${mime}（生成的图片为空）`));
      if (mime === "image/png") { canvas.toBlob(done, mime); return; }
      canvas.toBlob(done, mime, quality);
    });
  }

  // 下载用的 blob: URL 必须等浏览器真正读完才能撤销。
  // 宿主 webview / 慢磁盘下下载可能延迟数秒才启动，旧版固定 1s revoke 会让
  // 浏览器拿到已失效的 URL，落盘得到 0 字节文件（表现就是“图片损坏、打不开”）。
  const liveObjectUrls = new Set();
  window.addEventListener("pagehide", () => {
    for (const url of liveObjectUrls) URL.revokeObjectURL(url);
    liveObjectUrls.clear();
  });

  async function downloadBlob(blob, fileName) {
    if (!standalone || window.parent !== window) throw new Error("工作台未连接，无法下载，请重新打开工作台");
    if (!blob?.size) throw new Error("导出数据为空，未生成文件");
    const url = URL.createObjectURL(blob);
    liveObjectUrls.add(url);
    const a = document.createElement("a");
    a.href = url; a.download = fileName;
    document.body.appendChild(a);
    try {
      a.click();
    } catch (err) {
      a.remove();
      liveObjectUrls.delete(url);
      URL.revokeObjectURL(url);
      throw err;
    }
    // 同步 remove() 在部分宿主里会连带取消下载，晚一点再摘掉锚点。
    setTimeout(() => a.remove(), 2000);
    // 兜底回收：页面关闭时由 pagehide 统一处理，这里给下载留足时间。
    setTimeout(() => {
      if (liveObjectUrls.delete(url)) URL.revokeObjectURL(url);
    }, 5 * 60 * 1000);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("读取导出数据失败"));
      r.readAsDataURL(blob);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const s = String(r.result || "");
        const i = s.indexOf(",");
        resolve(i >= 0 ? s.slice(i + 1) : "");
      };
      r.onerror = () => reject(new Error("读取导出数据失败"));
      r.readAsDataURL(blob);
    });
  }

  /** 宿主代下载（MCP Apps ui/download-file）：由宿主原生落盘，不在 iframe 里点 <a download>。 */
  async function saveViaHostDownload(fileName, blob) {
    if (!hostCapabilities?.downloadFile) throw new Error("宿主不支持直接下载");
    const base64 = await blobToBase64(blob);
    if (!base64) throw new Error("导出数据为空，未生成文件");
    const r = await request("ui/download-file", {
      contents: [{
        type: "resource",
        resource: {
          uri: "file:///" + encodeURIComponent(fileName),
          mimeType: blob.type || "application/octet-stream",
          blob: base64,
        },
      }],
    }, 120000);
    if (r?.isError) {
      throw new Error((r.content || []).map((c) => c.text).filter(Boolean).join("\n") || "宿主下载失败");
    }
    return { fileName, via: "host-download" };
  }

  // 图片直接交给本地服务。分块编码，避免一次在 WebView 和宿主之间复制整张图的 base64。
  async function saveInHost(fileName, blob, targetPath = null) {
    if (!blob.size || blob.size > 256 * 1024 * 1024) throw new Error("图片为空或超过 256 MB");
    const size = 96 * 1024;
    const scope = sessionHash;
    const uploadId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
    for (let offset = 0; offset < blob.size; offset += size) {
      if (disposed || scope !== sessionHash) throw new Error("会话已切换，请重新导出");
      const end = Math.min(offset + size, blob.size);
      const dataUrl = await blobToDataUrl(blob.size <= size ? blob : blob.slice(offset, end, blob.type));
      const args = { fileName, dataUrl, uploadId, offset, totalBytes: blob.size };
      if (scope) args.sessionHash = scope;
      if (targetPath) args.targetPath = targetPath;
      const { structuredContent: result } = await callTool("save_export_image", args, 60000);
      if (end === blob.size) {
        if (!result?.saved || result.bytes !== blob.size || !result.fileName)
          throw new Error("未能确认文件完整写入，请检查下载目录");
        return result;
      }
      if (result?.next !== end || result.saved) throw new Error("图片传输中断，请重新导出");
      $("export-progress").textContent = "正在保存 " + Math.floor(end * 100 / blob.size) + "%";
    }
  }

  async function saveViaPicker(blob, fileName, fmt) {
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        startIn: "downloads",
        types: [{ description: `${fmt.label} 图片`, accept: { [fmt.mime]: [`.${fmt.ext}`] } }],
      });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      throw Object.assign(new Error(err?.message || "无法打开保存对话框"), { fallback: true });
    }
    // 桌面宿主 / WebView2 下 writable.write(Blob) 常出现假成功但落盘 0 字节；
    // 改写 ArrayBuffer 并在 close() 后读回校验，异常时再用 Uint8Array 重试一次。
    const expected = blob?.size || 0;
    const buffer = await blob.arrayBuffer();
    let lastErr = null;
    for (const data of [buffer, new Uint8Array(buffer)]) {
      const writable = await handle.createWritable();
      try {
        await writable.write(data);
        await writable.close();
        let writtenSize = expected;
        if (typeof handle.getFile === "function") {
          const written = await handle.getFile();
          writtenSize = written?.size ?? 0;
        }
        if (writtenSize > 0 && writtenSize === expected) {
          exportPickedName = handle.name || fileName;
          $("export-picked").textContent = exportPickedName;
          return handle.name || fileName;
        }
        lastErr = new Error(`写入后文件为 ${writtenSize} 字节（应为 ${expected} 字节）`);
      } catch (err) {
        await writable.abort().catch(() => {});
        lastErr = err;
      }
    }
    throw Object.assign(lastErr || new Error("所选位置写入失败"), { fallback: true });
  }

  /** 把当前画布组栅格化成一张 canvas（所见即所得：含变换、混合模式、影调滤镜）。 */
  function rasterizeCanvas(ratio) {
    if (!stage || !imageLayer || !canvasSize.w) return null;
    const hidden = [canvasSurface, canvasFrame].filter((n) => n && n.visible());
    hidden.forEach((n) => n.visible(false));
    // toCanvas 会把节点的绝对变换烘焙进去：导出前把舞台复位到 0,0 / 100%，导出后再还原。
    const prev = { x: stage.x(), y: stage.y(), sx: stage.scaleX(), sy: stage.scaleY() };
    stage.position({ x: 0, y: 0 });
    stage.scale({ x: 1, y: 1 });
    let out = null;
    try {
      out = imageLayer.toCanvas({ x: 0, y: 0, width: canvasSize.w, height: canvasSize.h, pixelRatio: ratio });
    } catch { out = null; }
    stage.position({ x: prev.x, y: prev.y });
    stage.scale({ x: prev.sx, y: prev.sy });
    hidden.forEach((n) => n.visible(true));
    imageLayer.draw();
    return out;
  }

  async function runExport() {
    const button = $("export-confirm");
    if (button.disabled) return;
    button.disabled = true;
    $("export-progress").textContent = "正在生成图片…";
    try {
      await exportImage();
    } catch (err) {
      const message = err.name === "AbortError" ? "已取消保存" : "导出失败：" + err.message;
      $("export-progress").textContent = message;
      setSendStatus(message);
    } finally {
      button.disabled = false;
    }
  }

  async function exportImage() {
    const o = updateExportForm();
    const doc = currentDoc();
    if (!doc) throw new Error("没有可导出的画布");
    const layers = docLayers().filter((l) => l.visible && l.src && !l.effects?.stackAdjustment);
    if (!layers.length) throw new Error("当前标签页没有可见图层");
    if (standalone && window.parent !== window) throw new Error("工作台连接已断开，请重新打开工作台");
    // 尽量复用 Konva 输出，避免高清导出时同时保留两张全尺寸画布。
    const raster = rasterizeCanvas(o.scale);
    const exact = raster && raster.width === o.width && raster.height === o.height;
    const canvas = exact ? raster : document.createElement("canvas");
    if (!exact) { canvas.width = o.width; canvas.height = o.height; }
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画布过大，请降低导出倍率");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (raster && !exact) {
      ctx.drawImage(raster, 0, 0, o.width, o.height);
      raster.width = 0;
    }
    if (!raster) {
      if (docLayers().some(l=>l.visible&&l.effects)) throw new Error("效果尚未渲染完成，请刷新后重试");
      // 兜底：没有 Konva 场景时按图层位置直接合成（不含变换与滤镜）。
      ctx.setTransform(o.scale, 0, 0, o.scale, 0, 0);
      for (const l of layers) {
        try {
          const img = await loadImage(l.src);
          ctx.save();
          ctx.globalAlpha = typeof l.opacity === "number" ? l.opacity : 1;
          ctx.drawImage(img, l.offsetX || 0, l.offsetY || 0, l.width || img.naturalWidth || canvasSize.w, l.height || img.naturalHeight || canvasSize.h);
          ctx.restore();
        } catch { /* 单张失败不影响其他层 */ }
      }
    }

    if (o.bg !== "transparent") {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = o.bg === "white" ? "#ffffff" : o.bg === "black" ? "#000000" : o.bgColor;
      ctx.fillRect(0, 0, o.width, o.height);
    }
    let blob;
    try {
      blob = await canvasToBlob(canvas, o.fmt.mime, Math.max(0.4, Math.min(1, o.quality / 100)));
    } finally {
      canvas.width = 0;
    }
    if (blob.type !== o.fmt.mime) throw new Error("当前环境不支持该图片格式，请改用 PNG");

    const fileName = `${(o.name || exportNameFor(doc)).replace(/[\\/:*?"<>|]/g, "_").replace(/\.(png|jpe?g|webp)$/i, "")}.${o.fmt.ext}`;
    const info = o.width + "×" + o.height + " · " + o.fmt.label + " · " + formatBytes(blob.size);
    $("export-progress").textContent = "正在保存…";
    let pickerFallbackMsg = "";
    let pickedTargetPath = null;
    if (o.location === "picker") {
      if (!standalone) {
        try {
          $("export-progress").textContent = "请在系统保存对话框中选择保存位置…";
          const picked = await callTool("pick_export_path", { fileName, ext: o.fmt.ext }, 120000);
          const chosen = String(picked?.structuredContent?.filePath || "").trim();
          if (!chosen) throw Object.assign(new Error("已取消保存"), { name: "AbortError" });
          pickedTargetPath = chosen;
          exportPickedName = chosen.split(/[\\/]/).pop() || fileName;
          $("export-picked").textContent = exportPickedName;
          $("export-progress").textContent = "正在保存…";
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          pickerFallbackMsg = `无法打开保存对话框（${err.message}），已改存到`;
          $("export-progress").textContent = "正在改存到下载目录…";
        }
      } else if (typeof window.showSaveFilePicker === "function") {
        try {
          const name = await saveViaPicker(blob, fileName, o.fmt);
          setSendStatus("已保存 " + name + "（" + info + "）");
          closeExportDialog();
          return;
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          pickerFallbackMsg = `无法写入所选位置（${err.message}），已改存到`;
          $("export-progress").textContent = "所选位置写入异常，正在改存到下载目录…";
        }
      }
    }
    if (standalone) {
      await downloadBlob(blob, fileName);
      setSendStatus((pickerFallbackMsg ? pickerFallbackMsg + "浏览器下载目录：" : "已请求下载 ") + fileName + "（" + info + "）");
    } else {
      const saved = await saveInHost(fileName, blob, pickedTargetPath);
      setSendStatus((pickerFallbackMsg ? pickerFallbackMsg : "已导出 ") + (saved.filePath || saved.fileName) + "（" + info + "）");
    }
    closeExportDialog();
  }

  // ---- 底部对话框：把「选区 + 操作图层 + 意图」交给 Agent，取图/生成方式由 Agent 判断 ----
  function setSendStatus(text) { $("send-status").textContent = text; }

  let clipBusy=false;
  function syncClipButton(){
    const button=$("layer-clip"), layers=docLayers();
    const pos=layers.findIndex(l=>l.index===selectedIndex), layer=layers[pos], below=layers[pos-1];
    const active=!!layer?.effects?.clipped;
    const reason=!layer||layer.effects?.stackAdjustment?"请选择内容图层":layer.locked?"请先解锁图层":
      active?"":layer.effects?.mask?.below?"请先将跨层蒙版改为仅本层":
      !below||below.effects?.stackAdjustment?"需要下方紧邻内容图层":"";
    button.disabled=!!reason||clipBusy;
    button.setAttribute("aria-pressed",String(active));
    button.title=reason?"剪切蒙版 · "+reason:active?"释放剪切蒙版":"创建剪切蒙版 · 仅在下方基底层的不透明区域显示";
  }
  $("layer-clip").onclick=async()=>{
    const layer=findLayer(selectedIndex);
    if(!layer||$("layer-clip").disabled)return;
    const clip=!layer.effects?.clipped,scope=sessionHash,doc=activeDocId;
    clipBusy=true;
    syncClipButton();
    try{
      await studioStart(async()=>{
        if(standalone){
          pushLocalEdit();
          layer.effects={...layer.effects,clipped:clip};
          await renderLayers();
          renderPanel();
        }else{
          const r=await callTool("layer_effects",{index:layer.index,action:clip?"clip":"unclip"});
          if(scope!==sessionHash||doc!==activeDocId)return;
          applyState(r.structuredContent);
        }
        setSendStatus(clip?"已创建剪切蒙版 · 再次点击可释放":"已释放剪切蒙版");
      });
    }catch(e){setSendStatus("剪切蒙版操作失败："+e.message);}
    finally{clipBusy=false;syncClipButton();}
  };

  function updateTargetLabel() {
    syncClipButton();
    syncBlend();
    const raster=$("layer-raster"),target=findLayer(selectedIndex);
    $("layer-file-tools").hidden=standalone;
    $("layer-import").disabled=!currentDoc();
    $("fx-adjust").disabled=$("fx-smart").disabled=!target||!!target.effects?.stackAdjustment;
    raster.disabled=target?.format!=="svg"||!!target.locked||!!target.effects?.original;
    raster.title=target?.format!=="svg"?"请选择 SVG 图层":target.locked?"请先解锁图层":target.effects?.original?"请先解除智能对象保护":"转为 PNG 并保存原始图和 SVG 源文件";
    const doc = currentDoc();
    const layers = docLayers();
    const sel = selectedIndex != null ? findLayer(selectedIndex) : null;
    const parts = [];
    if (doc) parts.push(`标签页「${doc.tabLabel ? `${doc.tabLabel} · ` : ""}${doc.name}」`);
    if (layers.length) parts.push(doc?.kind === "stack" ? `分层图 ${layers.length} 层` : "单图");
    if (sel) parts.push(`选中 ${sel.name}`);
    if (["rect", "poly", "free"].includes(tool)) parts.push(TOOL_NAMES[tool]);
    $("edit-target").textContent = parts.length ? parts.join(" · ") : "选择图层或圈选区域后，在下方描述修改要求";
  }

  /** 操作图层：优先选中层；未选中则取标签页最上层（视觉上最前面的那一层）。 */
  function targetLayer() {
    const sel = selectedIndex != null ? findLayer(selectedIndex) : null;
    if (sel) return sel;
    return docLayers().filter(l=>!l.effects?.stackAdjustment).at(-1) || null;
  }

  /** 图层 PNG 的绝对路径：Agent 可以直接读这张图当参考。 */
  function layerPath(layer) {
    if (layer?.effects?.stackAdjustment || !layer?.fileName || !state?.directory) return null;
    return `${String(state.directory).replace(/\/+$/, "")}/${layer.fileName}`;
  }

  /**
   * 组装发到 Agent 会话的修改请求。
   * 局部修改靠两件事定位：选区在画布内的坐标 + 被操作图层的 PNG（带绝对路径）。
   * 取哪张图当参考（单图 / 每层 / 合并单图）与生成方式都由 Agent 判断，所以这里只陈述事实 + 工具入口。
   */
  function buildEditMessage(text) {
    const doc = currentDoc();
    const layers = docLayers();
    const selected=findLayer(selectedIndex);
    if(selected?.effects?.stackAdjustment)return [
      "[独立调整图层] sessionHash="+sessionHash+"，index="+selected.index+"，当前参数 "+JSON.stringify(selected.effects.stackAdjustment),
      "本层影响下方合成结果。修改现有参数用 layer_effects 的 setAdjustmentLayer，增加另一种参数用 addAdjustmentLayer。",text
    ].join("\n");
    const layer = targetLayer();
    const region = regionForMessage();
    const dir = state?.directory || null;
    const q = (v) => JSON.stringify(v);
    const out = [];

    out.push("[位图局部修改] 优先使用本地工具完成编辑，需要生图时取图、生成并回写。");
    out.push(`画布：标签页「${doc?.tabLabel ? `${doc.tabLabel} · ` : ""}${doc?.name || "位图画布"}」${doc?.width || "?"}×${doc?.height || "?"}（${doc?.kind === "stack" ? `分层图 ${doc?.layerCount ?? layers.length} 层` : "单图"}）；sessionHash=${sessionHash}；projectId=${doc?.projectId || "无"}；documentId=${doc?.id || "无"}；会话目录 ${dir || "未知"}。`);

    out.push("");
    if (region) {
      const b = region.bbox;
      out.push(`【选区 · 最重要】${region.type === "rect" ? "矩形" : region.type === "polygon" ? "多边形" : "手绘轮廓"}${b ? ` · 画布内 x=${b.x} y=${b.y} w=${b.width} h=${b.height}` : ""}（左上角原点，单位 px）`);
      if (region.type === "rect") out.push(`  region = ${q({ type: "rect", x: region.x, y: region.y, width: region.width, height: region.height })}`);
      else out.push(`  轮廓点 ${region.points.length} 个（按顺序连接闭合，不要用外接矩形替代）：${q(region.points)}`);
    } else {
      out.push("【选区】本次没有选区，按整张画布处理。");
    }

    out.push("");
    if (layer) {
      const abs = layerPath(layer);
      out.push(`【操作图层 · 最重要】「${layer.name}」index=${layer.index}，${layer.width || "?"}×${layer.height || "?"}，画布内偏移 (${layer.offsetX || 0}, ${layer.offsetY || 0})。`);
      out.push(abs ? `  PNG 文件：${abs}　修改只影响这一层，可直接读这张图作为参考。` : "  该层图片已内联在状态中（无本地路径）。");
      if (region?.bbox) {
        const ox = layer.offsetX || 0, oy = layer.offsetY || 0;
        out.push(`  选区换算到该层像素坐标约 (${Math.round(region.bbox.x - ox)}, ${Math.round(region.bbox.y - oy)}) ${Math.round(region.bbox.width)}×${Math.round(region.bbox.height)}。`);
      }
    } else {
      out.push("【操作图层】当前标签页没有可操作图层。");
    }

    const vTarget = vecTargetForMessage();
    if(vTarget?.elementIds.length>1){
      out.push("【SVG 对象选择】"+q(vTarget));
      out.push("编辑范围为 elementIds 中的全部元素。保持各元素独立和既有分组关系。"+
        (vTarget.groupId?"使用 transform_vector_elements 整体变换此组，旋转和缩放以组选框中心为原点。":"需要一起变换时先用 transform_vector_elements 的 operation=group 打组。"));
    }else if (vTarget) {
      out.push("");
      out.push("【本次修改目标 · 最重要】用户用「对象选择」箭头在画布上点选了一个图形，只改这一个元素，同层其他图形不要动。");
      out.push(`  目标元素：图层 index=${vTarget.layerIndex}，elementId=${q(vTarget.elementId)}，类型=${vTarget.tag}${vTarget.bbox ? `，包围盒 x=${vTarget.bbox.x} y=${vTarget.bbox.y} w=${vTarget.bbox.width} h=${vTarget.bbox.height}` : ""}${vTarget.text ? `，文字内容「${vTarget.text}」` : ""}。`);
      out.push(`  做法：先 list_vector_elements({ index: ${vTarget.layerIndex} }) 确认 elementId，再改这一个元素——`);
      out.push(`    改颜色/几何：update_vector_element({ index: ${vTarget.layerIndex}, elementId: ${q(vTarget.elementId)}, fill|stroke|strokeWidth|opacity|x|y|width|height… })`);
      out.push(`    移动：move_vector_element({ index: ${vTarget.layerIndex}, elementId: ${q(vTarget.elementId)}, dx, dy })；删除：delete_vector_element({ index, elementId })`);
      out.push("  不要用 write_layer_svg 整层重写，也不要动同层的其他图形；改完仍在内存草稿里，需要落盘时提醒我 Ctrl+S（save_bitmap_documents）。");
    }

    out.push("");
    const layerList = layers
      .map((l, i) => `#${i + 1}「${l.name}」index=${l.index}${l.locked ? "，已锁定" : ""}${!l.visible ? "，已隐藏" : ""} → ${layerPath(l) || "（无本地路径）"}`)
      .join("\n  ");
    out.push(`【图层栈】共 ${layers.length} 个 PNG（从底到顶）：\n  ${layerList || "无"}`);
    out.push("图层数量恒等于 PNG 数：不要虚增或删除图层，除非我明确要求拆图。");

    out.push("");
    out.push(`【用户要求】${text}`);

    out.push("");
    out.push(`【参考图 · 由你判断该取哪一种】get_bitmap_image({ sessionHash, documentId: ${q(doc?.id || null)}, mode })`);
    out.push(`  - 只改这一层、只要这一层当参考 → mode:"layer", layerIndex:${layer?.index ?? "?"}`);
    out.push('  - 要看整张成品（分层图所有可见层合并后的单图）→ mode:"merged"');
    out.push('  - 要每层各自作为参考（多图参考 / 逐层理解）→ mode:"layers"');
    out.push('  - 单图标签页就取那张图 → mode:"single"；拿不准 → mode:"auto"（单图给图、分层图给合并图）');
    out.push("  返回里带本地绝对路径，可直接作为 Seedream 的参考图。");

    out.push("");
    out.push("火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。审核拒绝不得换工具绕过。保留参考图、选区、尺寸、透明度和数量。");
    out.push('【方舟可用时】generate_bitmap({ tool, prompt, referenceIndexes, resultKind, replaceIndex })：tool 与 resultKind 由你决定——参考图 1 张用 image_to_image、多张用 multi_image_fusion、纯提示词用 text_to_image；需要拆成多层用 resultKind:"layer-stack"。');

    out.push("【外部生图回写】只将本次真实结果传给 register_generated_images，images 每项填 sourcePath 绝对路径或 dataUrl。单图 single，组图 sequence，拆层 layer-stack。generate_bitmap 成功后无需再次导入。");
    out.push(`  - 替换当前层时附上 sessionHash、documentId=${doc?.id || "请先查询"} 和 replaceIndex=${layer?.index ?? "请先查询"}。没有可读文件时交付已有结果并说明未写回，勿重复生成。`);
    out.push("  - 想把分层图固化成单图（新增一张，不动原层）：merge_layers_to_single({ documentId })。");
    out.push("  - 画布：resize_canvas({ documentId, width, height, syncLayers }) / crop_canvas({ documentId, x, y, width, height })。");
    out.push("");
    out.push("【图层编辑 · 需要时用】");
    out.push("  - 移动 / 旋转 / 缩放：set_layer_transform({ index, x, y, rotation, scaleX, scaleY }) —— rotation 绕图层中心（度，正数顺时针），scale 也绕中心；reset:true 复位。");
    out.push("  - 混合模式：set_layer_blend({ index, mode }) —— multiply / screen / overlay / soft-light / color-dodge …");
    out.push("  - 影调与效果：set_layer_adjustments({ index, adjustments:{ brightness, contrast, saturation, hue, gamma, levels:{black,white,gamma}, curves:[[x,y],…], invert, grayscale, blur, sharpen } })");
    out.push("  - 重置：reset_layer_effects({ index })。以上都是非破坏性的，随时可改；crop_canvas / resize_canvas(syncLayers) 会把它们烘焙进像素并清空。");
    out.push("【可用工具】describe_bitmap_tools（场景索引与调用链，拿不准先用它）· list_bitmap_pages · get_bitmap_image · replace_layer_image · import_bitmap_images · merge_layers_to_single · resize_canvas · crop_canvas · set_layer_transform · set_layer_blend · set_layer_adjustments · reset_layer_effects · list_vector_elements · update_vector_element · move_vector_element · add_vector_element · delete_vector_element · write_layer_svg · save_bitmap_documents");
    return out.join("\n");
  }

  /** 生成入口：把「选区坐标 + 操作图层 PNG + 意图」投递到 Agent 会话。 */
  async function sendEdit() {
    if (sending) return;
    const text = $("prompt").value.trim();
    if (!text) { setSendStatus("请先写提示词"); return; }
    const message = buildEditMessage(text);
    if (standalone) {
      $("prompt").value = message;
      setSendStatus("独立预览不调用 API：已生成完整提示词，可复制到 Qoder 会话发送");
      try { await navigator.clipboard?.writeText(message); } catch { /* 忽略剪贴板权限 */ }
      return;
    }
    await sendToAgent(message);
  }

  /** 投递到 Agent 会话；宿主不支持时保留完整提示词让用户手动发送。 */
  async function sendToAgent(message) {
    const region = regionForMessage();
    const doc = currentDoc();
    const layer = targetLayer();
    const objects=vecTargetForMessage();
    sending = true;
    $("send").disabled = true;
    setSendStatus("正在把选区与操作图层发送到会话…");
    try {
      if (hostCapabilities.updateModelContext) {
        await request("ui/update-model-context", {
          content: [{
            type: "text",
            text: objects
              ? `SVG ${objects.groupId?"组":"对象"} · ${objects.elementIds.join("、")}`
              : region
              ? `位图局部修改 · ${region.type === "freehand" ? "手绘轮廓" : region.type === "polygon" ? "多边形选区" : "矩形选区"} · ${doc?.name || "画布"}`
              : `位图画布：${doc?.name || "无"} ${doc?.width || "?"}×${doc?.height || "?"}`,
            _meta: { "qoder/title": "位图选区", "qoder/group": { title: "Seedream 位图修改" } },
          }],
          structuredContent: {
            plugin: "seedream-bitmap-workbench", sessionHash,
            projectId: doc?.projectId || null, documentId: doc?.id || null, documentKind: doc?.kind || null,
            layerIndexes: doc?.layerIndexes || [], layerCount: docLayers().length,
            selectedIndex, region,
            targetLayer: layer ? { index: layer.index, name: layer.name, path: layerPath(layer) } : null,
            ...(layer?.effects?.stackAdjustment ? {editMode:"adjustment",values:layer.effects.stackAdjustment} : objects ? { editMode: objects.groupId?"group":"element", vectorTarget: objects } : {}),
            generationPolicy: { preferred:"volcengine_ark", onUnavailable:"use_agent_image_tool", onNoTool:"report_unavailable", writeBack:"register_generated_images" },
            imageTools: ["generate_bitmap", "register_generated_images", "list_bitmap_pages", "get_bitmap_image", "replace_layer_image"],
            layerTools: ["layer_effects", "set_layer_transform", "set_layer_blend", "set_layer_adjustments", "reset_layer_effects"],
            vectorTools: ["list_vector_elements", "transform_vector_elements", "update_vector_element", "move_vector_element", "add_vector_element", "delete_vector_element", "write_layer_svg"],
          },
        }, 12000);
      }
      if (!hostCapabilities.message) throw new Error("宿主不支持直接发送到会话");
      await request("ui/message", {
        role: "user", content: [{ type: "text", text: message }],
        _meta: { "qoder/message": { target: "active", send: true } },
      }, 12000);
      setSendStatus(layer?.effects?.stackAdjustment?"已向会话发送调整图层和当前参数":"已发送到会话，修改目标为当前选择的内容。");
      $("prompt").value = "";
    } catch (err) {
      $("prompt").value = message;
      setSendStatus(`发送失败：${err.message}；完整提示词已留在输入框，可手动发送。`);
    } finally {
      sending = false;
      $("send").disabled = false;
    }
  }

  // ---- 状态应用与面板 ----
  function applyState(s) {
    if(disposed)return;
    ++refreshId; refreshing = false;
    const prevDoc = activeDocId;
    const prevSession = sessionHash;
    state = s;
    renderFolderState(s);
    // 矢量模型以服务端 SVG 为唯一来源：每次整份状态回来都重解析（保存 / 撤销后模型会变）
    vecModels.clear();
    sessionHash = s.workspaceMode ? s.sessionHash : s.sessionHash || sessionHash;
    const docs = s.documents || [];
    activeDocId = docs.some((d) => d.id === s.activeDocumentId) ? s.activeDocumentId : (docs[0]?.id || null);
    selectedIndex = typeof s.selected === "number" ? s.selected : null;
    const changedTab=prevDoc!==activeDocId || prevSession!==sessionHash;
    if(changedTab || s.revisionApplied){
      // 只丢弃旧页面的交互状态，不能用 clearSelection 向新页面提交空选区。
      selection=null;
      drawing=false;
      lastPolyDown={t:0,x:0,y:0};
      selectionRevision=0;
      ++selectionSerial;
      clearVectorSelection(true);
      drawSelection();
    }
    if(tool==="brush" && maskTarget){
      if(changedTab || !findLayer(maskTarget.index) || (maskTarget.id && !findLayer(maskTarget.index).effects?.adjustments?.some(a=>a.id===maskTarget.id)))setTool(null);
      else selectedIndex=maskTarget.index;
    }
    if (changedTab || selectedIndex == null) {
      flatten = false;
    }
    if (changedTab) {
      teardownPaint(true);
      releaseLayerImages();
      layerDrag = null; drag = null;
      // 换了标签页：未落笔的文字属于旧图层，直接丢弃，避免写到别的标签页上
      if (text.items.length) {
        text.items = []; text.sel = null; text.drag = null;
        $("text-bar").hidden = true;
        text.group?.destroyChildren();
      }
    }
    const region = s.selection?.documentId === activeDocId && s.selection.region;
    const acceptSelection=s.revisionApplied||changedTab||
      (!drawing && selection?.closed!==false && !selectionPending && (s.revision??0)>=selectionRevision);
    if(acceptSelection&&!region)selection=null;
    if(acceptSelection && region && !drawing){
      const {x,y,width,height} = region;
      selection = region.type === "rect"
        ? {kind:"rect",points:[[x,y],[x+width,y+height]],bbox:{x,y,width,height},closed:true}
        : {kind:region.type === "polygon" ? "poly" : "free",points:region.points || [],bbox:region.bbox,closed:true};
      selection.layerIndex=selectedIndex;
    }
    if(s.workspaceMode==="folder" && !stage)ensureStage();
    if (s.view && stage) {
      stage.position({ x: s.view.panX || 0, y: s.view.panY || 0 });
      stage.scale({ x: s.view.zoom || 1, y: s.view.zoom || 1 });
    }
    renderTabs();
    const rendering = renderLayers().then(()=>{
      if(disposed || state!==s)return;
      if(changedTab && !s.view?.restored && !standalone)fitView();
    }).catch(error=>{
      if(disposed || state!==s)return;
      setSendStatus("画布加载失败，请点击刷新重试："+error.message);
    });
    renderPanel();
    renderSessions();
    const doc = currentDoc();
    $("status-dimensions").textContent = `${docs.length} 标签页 · ${s.layers?.length || 0} 图层`;
    $("tool-label").textContent = tool ? TOOL_NAMES[tool] : `选择图层 · ${doc?.kind === "stack" ? "叠加模式" : "浏览模式"}`;
    if(tool==="brush" && maskTarget)$("tool-label").textContent=maskTarget.id?"本层调整蒙版":"蒙版画笔";
    renderCanvasInfo();
    syncLayerHandles();
    $("notice").hidden = !(s.warnings && s.warnings.length);
    $("notice").textContent = s.warnings?.join("；") || "";
    updateTargetLabel();
    updateHistoryButtons();
    updateMergeButton();
    return rendering;
  }

  function renderTabs() {
    $("fx-tools").hidden = standalone;
    $("library-open").hidden = $("new-project").hidden = standalone;
    $("new-tab").hidden = standalone;
    const box = $("doc-tabs");
    box.replaceChildren();
    const docs = state?.documents || [];
    if (!docs.length) {
      const span = document.createElement("span");
      span.className = "doc-title";
      span.textContent = "位图画布";
      box.appendChild(span);
    }
    for (const d of docs) {
      const wrap = document.createElement("div");
      wrap.className = `doc-tab${d.id === activeDocId ? " active" : ""}`;
      const btn = document.createElement("button");
      btn.className = "doc-title";
      btn.dataset.docId = d.id;
      if(tabSwitch?.target===d.id)btn.setAttribute("aria-busy","true");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(d.id === activeDocId));
      btn.title = (d.kind === "stack"
        ? `分层叠加：${d.layerCount} 个图层${d.unsaved ? "（有未保存的矢量图层：Ctrl+S 存成 .svg）" : ""}`
        : `独立图片（组图标签页）${d.unsaved ? "（未保存：Ctrl+S 存成 .svg）" : ""}`)
        + (d.width && d.height ? ` · 画布 ${d.width}×${d.height}` : "");
      const tag = document.createElement("span"); tag.className = "tab-tag"; tag.textContent = d.tabLabel || String.fromCharCode(65 + docs.indexOf(d));
      btn.append(tag);
      if (d.unsaved) {
        // 内存模式：内容还没落到磁盘，标签上挂一个 *（Ctrl+S 后消失）
        const star = document.createElement("span");
        star.className = "tab-dirty";
        star.textContent = "*";
        star.title = "有未保存的矢量图层：Ctrl+S 存成 .svg";
        btn.append(star);
      }
      const name = document.createElement("span"); name.className = "tab-name"; name.textContent = d.name;
      btn.append(name);
      // 关闭标签页：放在标签右侧，独立按钮（不嵌套在标签按钮里，避免点击冲突）。
      const close = document.createElement("button");
      close.className = "tab-close";
      close.dataset.closeDoc = d.id;
      close.setAttribute("aria-label", `关闭标签页 ${d.name}`);
      close.title = `关闭标签页「${d.tabLabel ? `${d.tabLabel} · ` : ""}${d.name}」：PNG 文件保留在会话目录，可用 close_bitmap_document {restore:true} 恢复`;
      close.innerHTML = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6"/></svg>';
      wrap.append(btn, close);
      box.appendChild(wrap);
    }
  }

  /** 关闭标签页：宿主态交给 close_bitmap_document（归档、PNG 保留可恢复）；独立预览只从内存移除。 */
  const projects = $("projects");
  let projectBusy = false;
  async function projectAction(fn) {
    if (projectBusy) return;
    projectBusy = true;
    $("project-error").textContent = "";
    try {
      await fn();
      if (projects.open) renderProjects();
    } catch (err) { $("project-progress").textContent = ""; $("project-error").textContent = err.message; }
    finally { projectBusy = false; }
  }
  async function changeProject(args) {
    if (args.action === "create" && text.items.length) await bakeTexts({reason:"switch-doc"});
    const r = await callTool("manage_bitmap_project",args);
    applyState(r.structuredContent);
  }
  function renderProjects() {
    const docs = state?.documents || [];
    $("project-export").disabled = !currentDoc();
    const list = $("project-list");
    list.replaceChildren();
    $("project-heading").textContent = "会话 " + (sessionHash?.slice(0,8) || "未命名") + "  /  " + docs.length + " 个标签页";
    function button(row,label,action,disabled=false) {
      const b = document.createElement("button");
      b.textContent = label;
      b.disabled = disabled;
      b.onclick = () => projectAction(action);
      row.append(b);
    }
    docs.forEach((d,i) => {
      const row = document.createElement("div");
      row.className = "project-row" + (d.id === activeDocId ? " active" : "");
      const name = document.createElement("input");
      name.className = "project-name"; name.value = d.name; name.maxLength = 80;
      name.setAttribute("aria-label",d.tabLabel + " 项目名称");
      const info = document.createElement("small");
      info.textContent = (d.kind === "single" ? "单图" : d.layerCount + " 层") + " · " + d.width + "×" + d.height;
      row.append(d.tabLabel + (d.unsaved ? " *" : ""),name,info);
      const rename = () => changeProject({action:"rename",documentId:d.id,name:name.value});
      name.onkeydown = e => { if (e.key === "Enter") projectAction(rename); };
      button(row,"改名",rename);
      button(row,"↑",()=>changeProject({action:"move",documentId:d.id,position:i}),!i);
      button(row,"↓",()=>changeProject({action:"move",documentId:d.id,position:i+2}),i===docs.length-1);
      button(row,d.id === activeDocId ? "当前" : "打开",async()=>{await selectDocument(d.id); projects.close();});
      button(row,d.unsaved ? "保存并归档" : "归档",()=>closeDocumentTab(d.id));
      list.append(row);
    });
    const closed = state?.archivedDocuments || [];
    if (closed.length) {
      const h = document.createElement("h3"); h.textContent = "已归档"; list.append(h);
      for (const d of closed) {
        const row = document.createElement("div"); row.className = "project-row";
        const label = document.createElement("span"); label.className = "project-name";
        label.textContent = d.name + " · " + d.layerCount + " 层"; row.append(label);
        button(row,"恢复",async()=>{
          const r = await callTool("close_bitmap_document",{documentId:d.id,restore:true});
          applyState(r.structuredContent);
        });
        list.append(row);
      }
    }
  }
  function openProjects() {
    $("project-progress").textContent = "";
    $("project-error").textContent = "";
    $("project-name").value = "项目 " + ((state?.documents?.length || 0)+1);
    $("project-width").value = currentDoc()?.width || 1920;
    $("project-height").value = currentDoc()?.height || 1080;
    renderProjects(); projects.showModal(); $("project-name").select();
  }
  $("new-tab").onclick = openProjects;
  $("projects-close").onclick = () => projects.close();
  $("project-form").onsubmit = e => {
    e.preventDefault();
    projectAction(async()=>{
      await changeProject({action:"create",name:$("project-name").value,
        width:$("project-width").valueAsNumber,height:$("project-height").valueAsNumber});
      projects.close();
    });
  };

  // Self-contained snapshot of one tab. No local paths, session credentials or other tabs.
  function portableSnapshot(s) {
    const doc = s.documents.find(d=>d.id===s.activeDocumentId);
    if (!doc || !doc.layerIndexes.length) throw new Error("请先打开要导出的标签页");
    const layers = doc.layerIndexes.map(index=>{
      const l = s.layers.find(item=>item.index===index);
      if (!l || (l.format==="svg" ? !l.svg : !l.src?.includes(";base64,")))
        throw new Error("图层未加载完整，请先刷新工作台");
      const {name,visible,locked,opacity,offsetX,offsetY,rotation,scaleX,scaleY,blend,adjustments}=l;
      return {name,visible,locked,opacity,offsetX,offsetY,rotation,scaleX,scaleY,blend,adjustments,effects:l.effects||null,
        ...(l.format==="svg" ? {format:"svg",svg:l.svg} : {format:"bitmap",base64:l.src.split(",")[1]})};
    });
    return {format:"SeedreamKit.project",version:1,name:doc.name,width:doc.width,height:doc.height,
      selected:doc.layerIndexes.indexOf(s.selected),layers};
  }

  async function exportProjectFile() {
    const target = currentDoc();
    if (!target) throw new Error("请先选择标签页");
    if (!target.width || !target.height || target.width>16384 || target.height>16384 || target.width*target.height>64000000) throw new Error("当前画布尺寸不支持项目备份");
    const fileName = target.name.replace(/[\\/:*?"<>|]/g,"-").slice(0,72)+".seedream.json";
    let handle;
    if (typeof window.showSaveFilePicker==="function") {
      try {
        handle=await window.showSaveFilePicker({suggestedName:fileName,types:[{description:"SeedreamKit 项目",accept:{"application/json":[".json"]}}]});
      } catch (e) { if (e.name==="AbortError") return; if (!["SecurityError","NotAllowedError"].includes(e.name)) throw e; }
    }
    $("project-progress").textContent="正在读取当前标签页…";
    if (text.items.length) await bakeTexts({reason:"save"});
    const snapshot=(await callTool("get_bitmap_state")).structuredContent;
    if (snapshot.activeDocumentId!==target.id || snapshot.sessionHash!==sessionHash) throw new Error("标签页已切换，请重新导出");
    for(const i of target.layerIndexes){
      const l=snapshot.layers.find(l=>l.index===i);
      const source=l?.effects?.original;
      if(l?.effects?.brushBase)l.effects.brushBase={format:"bitmap",base64:await readBrushBase(i,l.effects.brushBase.asset)};
      if(!source) continue;
      let offset=0;
      const chunks=[];
      do {
        const r=await rpcTool("read_bitmap_chunk",{sessionHash,index:i,original:true,stamp:source.asset,offset});
        chunks.push(r.structuredContent.data);
        offset=r.structuredContent.next;
      } while(offset!=null);
      const base64=chunks.join("");
      l.effects.original=source.format==="svg"?
        {format:"svg",svg:new TextDecoder().decode(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)))}:
        {format:"bitmap",base64};
    }
    const file=portableSnapshot(snapshot);
    if (snapshot.warnings?.some(w=>w.includes("读取失败"))) {
      const failed=snapshot.layers.filter(l=>target.layerIndexes.includes(l.index)&&!l.src&&!l.svg);
      if (failed.length) throw new Error("请先恢复缺少的图层文件");
    }
    const pixels=snapshot.layers.filter(l=>target.layerIndexes.includes(l.index)).reduce((sum,l)=>{
      if(l.width>16384 || l.height>16384 || l.width*l.height>64000000) throw new Error("图层尺寸超过备份上限");
      return sum+l.width*l.height;
    },0);
    if (pixels>256000000) throw new Error("图层总像素超过备份上限");
    const blob=new Blob([JSON.stringify(file)],{type:"application/json"});
    if (blob.size>128*1024*1024 || file.layers.length>256) throw new Error("超出项目上限（128 MB、256 个图层）");
    if (handle) {
      const stream=await handle.createWritable();
      try { await stream.write(blob); await stream.close(); }
      catch (err) { await stream.abort().catch(()=>{}); throw err; }
    } else if (!standalone) {
      // 宿主 iframe 里不点 <a download>：会被拦截成 0 字节并可能把工作台跳走。
      if (hostCapabilities?.downloadFile) await saveViaHostDownload(fileName, blob);
      else throw new Error("当前宿主不支持直接保存，请使用「选择保存位置」另存项目备份");
    } else await downloadBlob(blob,fileName);
    $("project-progress").textContent=(handle?"已保存 ":standalone?"已请求下载，请确认文件已保存 ":"已交给宿主保存 ")+(handle?.name||fileName)+" · "+file.layers.length+" 层";
  }

  async function importProjectFile(file) {
    if (!file || file.size>128*1024*1024) throw new Error("请选择不超过 128 MB 的项目 JSON");
    const raw=(await file.text()).replace(/^\uFEFF/,"");
    let project;
    try { project=JSON.parse(raw); } catch { throw new Error("无法读取 JSON，请检查文件是否完整"); }
    if (text.items.length) await bakeTexts({reason:"switch-doc"});
    if (project?.format==="SeedreamKit.project") {
      const uploadId=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
      const hash=sessionHash;
      let result;
      for (let offset=0;offset<raw.length;) {
        const data=raw.slice(offset,offset+131072);
        const last=offset+data.length===raw.length;
        $("project-progress").textContent=last?"正在校验并恢复图层…":"正在导入 "+Math.floor(offset/raw.length*100)+"%";
        result=await request("tools/call",{name:"import_project_chunk",arguments:{
          ...(hash?{sessionHash:hash}:{}),uploadId,offset,data,last}},last?120000:15000);
        if (result?.isError) throw new Error(result.content?.[0]?.text || "项目导入失败");
        offset+=data.length;
      }
      const restored=result.structuredContent;
      const r=await rpcTool("get_bitmap_state",{sessionHash:restored.sessionHash});
      await loadPixels(r.structuredContent);
      applyState(r.structuredContent);
      setSendStatus("项目已导入为新标签页，原项目未被覆盖");
    } else if (Array.isArray(project?.images) && /^[a-f0-9]{64}$/i.test(project.sessionHash)) {
      // Legacy registries are pointers, never trust the paths inside the selected JSON.
      const hash=project.sessionHash.toLowerCase();
      const local=(await rpcTool("get_bitmap_state",{sessionHash:hash})).structuredContent;
      if (!local?.documents?.length || local.warnings?.some(w=>w.includes("读取失败")))
        throw new Error("原会话文件缺失。旧 images.json 只有索引，需要原图目录或完整项目 JSON。");
      const r=await rpcTool("select_bitmap_session",{sessionHash:hash});
      await loadPixels(r.structuredContent);
      applyState(r.structuredContent);
      setSendStatus("已重新连接本机原会话，可选择标签页导出独立备份");
    } else throw new Error("请选择 SeedreamKit 项目 JSON 或原会话的 images.json");
    projects.close();
  }
  $("project-export").onclick=()=>projectAction(exportProjectFile);
  $("project-import").onclick=()=>{ if (!projectBusy) $("project-file").click(); };
  $("project-file").onchange=e=>{
    const file=e.target.files?.[0]; e.target.value="";
    if (file) projectAction(()=>importProjectFile(file));
  };

  async function closeDocumentTab(id) {
    const docs = state?.documents || [];
    const doc = docs.find((d) => d.id === id);
    if (!doc) return;
    const label = `${doc.tabLabel ? `${doc.tabLabel} · ` : ""}${doc.name}`;
    if (standalone) {
      const left = docs.filter((d) => d.id !== id);
      state.documents = left;
      state.activeDocumentId = left[0]?.id || null;
      selectedIndex = null; selection = null;
      applyState(state); fitView();
      setSendStatus(`已关闭标签页「${label}」（独立预览只在视图里移除，未写盘）`);
      return;
    }
    try {
      if (id === activeDocId && text.items.length) await bakeTexts({reason:"switch-doc"});
      const r = await callTool("close_bitmap_document", { documentId: id });
      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
      const closed = r?.closed?.closed ?? doc.layerCount;
      setSendStatus(`已关闭标签页「${label}」：${closed} 个图层已归档，可在标签页管理中恢复`);
    } catch (e) { if (projects.open) throw e; setSendStatus(`关闭失败：${e.message}`); }
  }

  /**
   * Ctrl+S：把内存里的矢量草稿落成 .svg（位图图层本来就是即时落盘的）。
   * 先把手上没落笔的文字写进图层，再让服务端统一写盘——否则刚打的字会漏存。
   */
  async function saveDocuments(quiet = false) {
    if (standalone) {
      setSendStatus("独立预览不写盘：用「导出图片」拿像素，或在宿主里打开工作台再保存");
      return;
    }
    if (text.items.length) await bakeTexts({ reason: "save" });
    try {
      const r = await callTool("save_bitmap_documents", {documentId: activeDocId});
      const res = r?.structuredContent?.saved;
      if (r?.structuredContent) applyState(r.structuredContent);
      const saved = res?.saved || [];
      if (saved.length) {
        const bytes = saved.reduce((n, s) => n + (s.bytes || 0), 0);
        setSendStatus(`已保存 ${saved.length} 个矢量图层到磁盘（${Math.round(bytes / 1024)}KB）：${saved.map((s) => s.fileName).join("、")}`);
      } else if (!quiet) {
        setSendStatus("没有未保存的矢量图层（位图图层落笔即写盘）");
      }
    } catch (e) { setSendStatus(`保存失败：${e.message}`); }
  }

  let tabSwitch = null;
  let lastTabClick = 0;
  const TAB_SETTLE_MS=125;
  function markPendingTab(id){
    for(const button of $("doc-tabs").querySelectorAll("[data-doc-id]")){
      if(button.dataset.docId===id)button.setAttribute("aria-busy","true");
      else button.removeAttribute("aria-busy");
    }
  }
  async function selectDocument(id) {
    if (!id || disposed) return;
    const now = Date.now();
    const rapid = now - lastTabClick < 80;
    lastTabClick = now;
    // A → B → A 时，服务端可能已经选中 B，必须把最后一次点击也送达。
    if (tabSwitch && tabSwitch.scope === sessionHash) {
      if(tabSwitch.target===id)return tabSwitch.done;
      tabSwitch.target = id;
      tabSwitch.readyAt=now+TAB_SETTLE_MS;
      markPendingTab(id);
      return tabSwitch.done;
    }
    if (id === activeDocId) return;
    // 单次点击立即请求。即使缓存命中很快，连续点击仍合并，避免反复创建大画布。
    const job = tabSwitch = { scope: sessionHash, target: id, readyAt:rapid ? now+TAB_SETTLE_MS : now };
    markPendingTab(id);
    ++refreshId;
    refreshing = false;
    job.done = Promise.resolve().then(async () => {
      const current = () => !disposed && tabSwitch === job && sessionHash === job.scope;
      try {
        if (!current()) return;
        let dispatched=false;
        while (current()) {
          // 合并连续点击。只有未发过切页请求时，切回原页才可以完全跳过。
          const delay=job.readyAt-Date.now();
          if(delay>0){
            await new Promise(resolve=>setTimeout(resolve,delay));
            continue;
          }
          if(!dispatched && job.target===activeDocId)break;
          if(!dispatched && text.items.length){
            await bakeTexts({reason:"switch-doc"});
            if(!current())return;
          }
          const target = job.target;
          dispatched=true;
          try {
            await switchDocument(target, () => current() && target === job.target);
          } catch (error) {
            if (target !== job.target) continue;
            throw error;
          }
          if (target === job.target) break;
        }
      } catch (error) {
        if (current()) setSendStatus("切换标签页失败：" + error.message);
      } finally {
        if (tabSwitch === job) {
          tabSwitch = null;
          if(!disposed)markPendingTab(null);
        }
      }
    });
    return job.done;
  }

  const previewSelections=new WeakMap();
  async function switchDocument(id, isCurrent) {
    if (standalone) {
      const from=currentDoc(),to=state.documents.find(d=>d.id===id);
      if(!to)return;
      if(from)previewSelections.set(from,{selected:selectedIndex,region:regionForMessage()});
      const saved=previewSelections.get(to);
      await applyState({...state,activeDocumentId:id,activeDocument:to,selected:saved?.selected??null,
        selection:saved?.region?{documentId:id,region:saved.region}:null});
      if(!disposed)fitView();
      return;
    }
    const r = await rpcTool("select_bitmap_document", { ...(sessionHash ? { sessionHash } : {}), documentId: id });
    if (!isCurrent()) return;
    const s = r?.structuredContent;
    if (!s?.layers || s.activeDocumentId !== id || s.sessionHash !== sessionHash)
      throw new Error("未收到目标标签页数据，请重试");
    await loadPixels(s, isCurrent);
    if (isCurrent()) await applyState(s);
  }

  function selectLayer(index) {
    selectedIndex = index;
    if (flatten) syncVisibility(false);
    if(vecSel&&vecSel.layerIndex!==index)clearVectorSelection(true);
    if(selection&&selection.layerIndex!=null&&selection.layerIndex!==index)clearSelection();
    syncLayerHandles();
    uiLayer.batchDraw();
    // Keep the same DOM target through both clicks of a double-click.
    for (const row of $("layers").querySelectorAll(".layer-row")) {
      const l = findLayer(Number(row.dataset.index));
      if (!l) continue;
      row.classList.toggle("selected",l.index === index);
      row.classList.toggle("is-hidden",!layerShown(l));
      row.querySelector(".layer-dot").hidden = l.index !== index;
      if (flatten) row.querySelector(".layer-report span").textContent = l.visible && !layerShown(l) ? "单层预览中暂隐" : "";
    }
    updateTargetLabel();
    saveView();
    // 落笔工具下换图层＝换落笔目标（旧会话的未提交笔触直接丢弃）
    if(tool==="brush" && maskTarget && maskTarget.index!==index) setTool(null);
    if (PAINT_TOOLS.includes(tool) && paint.session?.index !== index) {
      preparePaint().catch((e) => setSendStatus(`切换落笔目标失败：${e.message}`));
    }
  }

  const round2 = (v) => Math.round((Number(v) || 1) * 100) / 100;

  const ADJ_LABELS = {
    brightness: "亮度", contrast: "对比度", saturation: "饱和度", hue: "色相",
    gamma: "伽马", invert: "反相", grayscale: "去色", blur: "模糊", sharpen: "锐化",
    levels: "色阶", curves: "曲线",
  };
  function adjustmentLabels(adj) {
    return Object.keys(adj || {}).map((k) => ADJ_LABELS[k] || k);
  }

  function renderPanel() {
    syncBlend();
    syncClipButton();
    const list = $("layers");
    $("flatten-toggle").setAttribute("aria-pressed", String(flatten));
    $("flatten-toggle").textContent = flatten ? "退出单层预览" : "仅显示当前层";
    list.replaceChildren();
    const layers = docLayers();
    $("layer-count").textContent = `${layers.length} 个图层`;
    if (!layers.length) {
      const empty = document.createElement("div");
      empty.className = "empty-layers";
      empty.innerHTML = "<strong>暂无图层</strong><span>图层由 PNG 图数决定<br>生成图片后自动出现</span>";
      list.appendChild(empty);
      return;
    }
    // 面板按画图软件习惯自顶向下排列：最上层在最前；docLayers() 是底→顶的叠加顺序。
    // 这样「上移」按钮朝顶层方向走，行也朝上走，与画面叠放顺序一致。
    const total = layers.length;
    layers.slice().reverse().forEach((l, rev) => {
      const z = total - rev;                 // 1 = 最底层，total = 最顶层
      const row = document.createElement("div");
      row.className = `layer-row${l.index === selectedIndex ? " selected" : ""}${!layerShown(l) ? " is-hidden" : ""}`;
      row.dataset.index = String(l.index);
      const dragType = "application/x-seedream-layer";
      row.addEventListener("dragstart", e => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(dragType, JSON.stringify([sessionHash, activeDocId, l.index]));
      });
      row.addEventListener("dragover", e => {
        if (!e.dataTransfer.types.includes(dragType)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        row.style.outline = "1px solid currentColor";
      });
      row.addEventListener("dragleave", () => { row.style.outline = ""; });
      row.addEventListener("drop", e => {
        row.style.outline = "";
        if (!e.dataTransfer.types.includes(dragType)) return;
        e.preventDefault(); e.stopPropagation();
        const [hash, doc, index] = JSON.parse(e.dataTransfer.getData(dragType));
        if (hash !== sessionHash || doc !== activeDocId || index === l.index) return;
        const from = currentDoc().layerIndexes.indexOf(index);
        if (from < 0) return;
        moveSelected(from < z - 1 ? "up" : "down", l.index, index)
          .catch(err => setSendStatus("调整图层顺序失败：" + err.message));
      });
      row.setAttribute("role", "listitem");
      row.tabIndex = 0;

      const controls = document.createElement("div");
      controls.className = "layer-controls";
      for (const action of ["visible", "locked"]) {
        const btn = document.createElement("button");
        const on = action === "visible" ? l.visible : l.locked;
        btn.className = `layer-toggle${action === "visible" && !on ? " is-off" : ""}${action === "locked" && on ? " is-locked" : ""}`;
        btn.dataset.action = action;
        btn.title = action === "visible" ? (on ? "隐藏图层" : "显示图层") : (on ? "解锁图层" : "锁定图层");
        btn.setAttribute("aria-label", `${btn.title}：${l.name}`);
        btn.innerHTML = action === "visible"
          ? (on ? '<svg viewBox="0 0 20 20"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z"/><circle cx="10" cy="10" r="2.5"/></svg>'
               : '<svg viewBox="0 0 20 20"><path d="M3 3l14 14M8 5.3A8 8 0 0 1 10 5c5 0 8 5 8 5a13 13 0 0 1-2.5 2.9M5.5 7.2A13 13 0 0 0 2 10s3 5 8 5a8 8 0 0 0 3-.5"/></svg>')
          : (on ? '<svg viewBox="0 0 20 20"><rect x="4" y="9" width="12" height="8" rx="1"/><path d="M7 9V6a3 3 0 0 1 6 0v3"/></svg>'
               : '<svg viewBox="0 0 20 20"><rect x="4" y="9" width="12" height="8" rx="1"/><path d="M7 9V6a3 3 0 0 1 5.5-1.7"/></svg>');
        controls.appendChild(btn);
      }

      const thumb = document.createElement("div");
      thumb.className = "layer-thumb";
      if (l.src && !l.effects?.stackAdjustment) { const img = document.createElement("img"); img.src = l.src; img.alt = ""; img.draggable = false; thumb.appendChild(img); }

      const copy = document.createElement("div");
      copy.className = "layer-copy";
      const name = document.createElement("div");
      name.className = "layer-name";
      name.textContent = l.name;
      thumb.draggable = name.draggable = total > 1;
      thumb.title = total > 1 ? "拖动缩略图调整图层顺序" : l.name;
      name.title = l.name + " · 双击重命名" + (total > 1 ? " · 拖动排序" : "");
      const type = document.createElement("div");
      const parts = [`#${z}`, l.format === "svg" ? (l.draft ? "SVG*" : "SVG") : "PNG", l.width && l.height ? `${l.width}×${l.height}` : "位图"];
      if (total > 1 && z === total) parts.push("顶层");
      else if (total > 1 && z === 1) parts.push("底层");
      if (l.locked) parts.push("已锁定");
      if (!l.visible) parts.push("已隐藏");
      type.className = "layer-type";
      type.textContent = parts.join(" · ");
      const op = document.createElement("div");
      op.className = "layer-opacity";
      const slider = document.createElement("input");
      slider.type = "range"; slider.min = "0"; slider.max = "100"; slider.value = String(Math.round(l.opacity * 100));
      slider.setAttribute("aria-label", `${l.name} 透明度`);
      const label = document.createElement("span");
      label.textContent = `${Math.round(l.opacity * 100)}%`;
      op.append(slider, label);
      // 变换 / 混合 / 影调用短标签单独一行，避免把图层信息行挤到省略号。
      const fx = [];
      if(l.effects?.clipped) fx.push(z>1&&!layers[z-2].effects?.stackAdjustment?"↳ 剪切蒙版":"剪切蒙版 · 缺少基底");
      if(l.effects?.original) fx.push("智能对象");
      if(l.effects?.mask) fx.push(l.effects.mask.enabled?(l.effects.mask.below?"跨层蒙版":"蒙版"):"蒙版停用");
      if(l.effects?.adjustments?.length) fx.push("图层调整 ×"+l.effects.adjustments.length);
      if (Math.round(Number(l.rotation) || 0)) fx.push(`${Math.round(l.rotation)}°`);
      if ((Number(l.scaleX) || 1) !== 1 || (Number(l.scaleY) || 1) !== 1) fx.push(`${round2(l.scaleX)}×${round2(l.scaleY)}`);
      if (l.blend && l.blend !== "normal") fx.push(BLEND_NAMES[l.blend]||l.blend);
      if (l.adjustments) fx.push(...adjustmentLabels(l.adjustments).slice(0, 4));
      copy.append(name, type);
      if (fx.length) {
        const fxRow = document.createElement("div");
        fxRow.className = "layer-fx";
        for (const label of fx) {
          const chip = document.createElement("span");
          chip.className = "fx-chip";
          chip.textContent = label;
          fxRow.appendChild(chip);
        }
        copy.appendChild(fxRow);
      }
      const report = document.createElement("div");
      report.className = "layer-report";
      const offset = l.offsetX || l.offsetY;
      const status = document.createElement("span");
      report.append(status);
      status.textContent = !l.visible ? "" : !layerShown(l) ? "单层预览中暂隐" :
        l.opacity === 0 ? "不透明度为 0" : l.report || "";
      if (offset) {
        const reset = document.createElement("button");
        reset.dataset.action = "reset-position";
        reset.textContent = "位置归零";
        reset.disabled = !!l.locked;
        report.append(" 偏移 " + (l.offsetX || 0) + ", " + (l.offsetY || 0),reset);
      }
      copy.append(report);
      copy.append(op);

      row.append(controls, thumb, copy);
      const dot = document.createElement("span"); dot.className = "layer-dot"; dot.hidden = l.index !== selectedIndex; row.appendChild(dot);
      if(l.effects?.stackAdjustment){
        row.classList.add("tone-row");
        const mask=l.effects.mask;
        const badge=makeCanvas(72,72),ctx=badge.getContext("2d");
        ctx.fillStyle="#fff";ctx.fillRect(0,0,72,72);
        if(mask){
          ctx.globalCompositeOperation=mask.invert?"destination-out":"destination-in";
          ctx.drawImage(maskStencil(mask,{width:currentDoc().width,height:currentDoc().height},badge),0,0);
          badge.style.opacity=mask.enabled?"1":".45";
        }
        const brush=document.createElement("button");
        brush.className="tone-mask";brush.title="涂抹蒙版 · 黑色隐藏调整，白色恢复";
        brush.setAttribute("aria-label","编辑"+l.name+"蒙版");
        brush.append(badge);thumb.append(brush);
        brush.onclick=e=>{
          e.stopPropagation();
          selectLayer(l.index);
          if(l.locked||!layerShown(l)){setSendStatus("请先解锁并显示调整图层");return;}
          setTool("brush",mask?.invert?"reveal":"hide");
        };
        const param=document.createElement("button");
        param.className="tone-param";
        const [key,value]=Object.entries(l.effects.stackAdjustment)[0];
        const suffix=key==="hue"?value+"°":typeof value==="number"?Math.round(value*100)+"%":"编辑";
        param.textContent=ADJ_LABELS[key]+"  "+suffix;
        param.title="修改参数 · 影响下方所有图层";
        param.onclick=e=>{
          e.stopPropagation();
          studioRun(()=>studioStart(()=>{selectLayer(l.index);showEffects("stack",l.index);}));
        };
        copy.querySelector(".layer-fx")?.remove();
        type.replaceWith(param);
      }
      list.appendChild(row);
      const items=l.effects?.adjustments||[];
      for(let i=items.length-1;i>=0;i--)list.appendChild(adjustmentRow(l,items[i],i));
    });
  }

  function adjustmentRow(l,a,i){
    const row=document.createElement("div");
    row.className="adj-row"+(maskTarget?.id===a.id?" active":"");
    const button=(label,title,fn)=>{
      const b=document.createElement("button");
      b.textContent=label;b.title=title;b.setAttribute("aria-label",title);
      b.onclick=()=>studioRun(()=>studioStart(async()=>{selectLayer(l.index);await fn();}));
      row.append(b);return b;
    };
    button(a.enabled?"●":"○",a.enabled?"停用本层调整":"启用本层调整",async()=>{
      const r=await callTool("layer_effects",{index:l.index,id:a.id,action:"toggleAdjustment"});
      applyState(r.structuredContent);
    });
    const left=button("","编辑本层调整 "+(i+1)+" 的蒙版",()=>{
      if(!a.enabled||l.locked||!layerShown(l))throw Error("请先启用图层调整并解锁、显示原图层");
      setTool("brush",a.mask?.invert?"reveal":"hide",a.id);row.classList.add("active");
    });
    const thumb=makeCanvas(72,72),ctx=thumb.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,72,72);
    if(a.mask){
      ctx.globalCompositeOperation=a.mask.invert?"destination-out":"destination-in";
      ctx.drawImage(maskStencil(a.mask,l,thumb),0,0);
      if(!a.mask.enabled)thumb.style.opacity=".4";
    }
    left.append(thumb);
    const right=button("本层调整 "+(i+1),"编辑图层调整参数",()=>showEffects("adjust",a.id));
    const desc=document.createElement("small");
    const descParts=[];
    for(const [key,val] of Object.entries(a.values)){
      if(["brightness","contrast","saturation"].includes(key)){if(val)descParts.push((ADJ_LABELS[key]||key)+Math.round(val*100)+"%");}
      else if(key==="hue"&&!val)continue;
      else if(["hue","gamma","levels","curves","invert","grayscale"].includes(key))descParts.push(ADJ_LABELS[key]||key);
    }
    desc.textContent=descParts.join(" · ")||"调整参数";
    right.append(desc);
    return row;
  }

  // 会话下拉已从顶栏移除：切换会话走「打开项目 → 旧会话」入口。
  function renderSessions() {}

  // ================= 落笔：画笔 / 图形 / 填充 / 渐变 =================
  // 设计：编辑在本地 canvas 上完成，落笔后把整层 PNG 写回服务端（write_layer_pixels）。
  // 这样服务端看到的永远是真实像素，合成参考图 / 导出 / Agent 取图都不需要第二套算法。
  // 图层内的布尔运算用 canvas 的 globalCompositeOperation 表达，对形状与既有像素一视同仁。
  const PAINT_TOOLS = ["brush", "eraser", "shape", "fill", "gradient"];
  const PAINT_LABELS = { brush: "画笔", eraser: "橡皮擦", shape: "图形", fill: "填充", gradient: "渐变", text: "文字" };
  // 文字和四种落笔工具共用同一套「本地 canvas → 整层 PNG 写回」的会话，所以一起算编辑工具。
  const EDIT_TOOLS = [...PAINT_TOOLS, "text"];
  const BOOL_LABELS = { union: "合并", subtract: "减去", intersect: "交叉", xor: "异或" };
  const BOOL_GCO = {
    union: "source-over", subtract: "destination-out",
    intersect: "destination-in", xor: "xor", atop: "source-atop",
  };

  const paint = {
    fg: "#111111",
    bg: "#FFFFFF",
    shadowColor: "#00000099",
    brush: { size: 14, hardness: 100, alpha: 100 },
    eraser:{size:28,mode:"brush"},
    shape: { kind: "rect", fill: true, stroke: true, width: 4 },
    fill: { tol: 24, contiguous: true },
    gradient: { kind: "linear", toAlpha: false, atop: false },
    // 文字默认样式：新文字框复制这一份，面板改动同时写回这里（下一段文字继承同样的样子）
    text: {
      text: "", fontId: "sans", size: 64, weight: 400, italic: false, underline: false, strike: false,
      align: "left", letter: 0, lineHeight: 1.35, strokeWidth: 0, opacity: 100, rotate: 0,
      shadow: { on: false, blur: 10, dx: 0, dy: 6 },
    },
    boolOp: "union",
    polyPts: [],
    shift: false,
    session: null,
    colorTarget: "fg",
  };

  function normalizeHex(input) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(input || "").trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return `#${h.slice(0, 6).toUpperCase()}`;
  }

  /** 阴影色支持 8 位带 alpha（#RRGGBBAA），其余颜色仍收敛到 6 位。 */
  function normalizeHexA(input) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(input || "").trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return `#${h.toUpperCase()}`;
  }

  function hexToRgba(hex, alpha = 1) {
    const h = normalizeHex(hex) || "#000000";
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function hexToRgbTuple(hex) {
    const h = normalizeHex(hex) || "#000000";
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
  }

  function renderSwatches() {
    const fg = $("fg-color"), bg = $("bg-color");
    if (fg) fg.style.background = paint.fg;
    if (bg) bg.style.background = paint.bg;
    const tf = $("tb-fg"), tb = $("tb-bg"), ts = $("tb-shadow");
    if (tf) tf.style.background = paint.fg;
    if (tb) tb.style.background = paint.bg;
    if (ts) ts.style.background = paint.shadowColor;
  }

  function setColor(target, hex) {
    const norm = target === "shadow" ? normalizeHexA(hex) : normalizeHex(hex);
    if (!norm) return;
    if (target === "shadow") paint.shadowColor = norm;
    else if (target === "fg" || target === "bg") paint[target] = norm;
    else return;
    // 文字颜色/描边色/阴影色都直接取前景、背景与阴影色，改完立刻重画当前文字框
    if (tool === "text") drawTextPreview();
    renderSwatches();
    $("cp-native").value = norm.slice(0, 7);
    $("cp-hex").value = norm.slice(1);
  }

  // ---- 落笔会话 ----
  // ================= 矢量图层（SVG 模式） =================
  // 新建图层默认是 SVG：图形以「元素」形式存在内存里（未保存时只在标签页的 * 上体现），
  // 保存时序列化成 .svg 文件；显示与预览都在本地 canvas 上按模型重画，
  // 所以「边画边看」和「存成文件后」是同一份几何，不存在两套渲染算法打架。
  const vecModels = new Map();   // index -> { w, h, elements: [] }
  const round1 = (v) => Math.round((Number(v) || 0) * 100) / 100;

  function escapeXmlText(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function unescapeXmlText(text) {
    return String(text).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  }

  /** 解析 .svg：尺寸取 width/height，图形模型取 <desc id="mskit-vector"> 里的 JSON。 */
  function parseVectorModel(svg, fw, fh) {
    const model = { w: Math.max(1, Math.round(fw || 512)), h: Math.max(1, Math.round(fh || 512)), elements: [] };
    if (!svg) return model;
    const head = /<svg[^>]*>/i.exec(svg);
    if (head) {
      const w = /\bwidth\s*=\s*"([\d.]+)"/i.exec(head[0]);
      const h = /\bheight\s*=\s*"([\d.]+)"/i.exec(head[0]);
      if (w) model.w = Math.max(1, Math.round(Number(w[1])));
      if (h) model.h = Math.max(1, Math.round(Number(h[1])));
    }
    const desc = /<desc[^>]*id="mskit-vector"[^>]*>([\s\S]*?)<\/desc>/i.exec(svg);
    if (desc) {
      try {
        const json = JSON.parse(unescapeXmlText(desc[1]));
        if (Array.isArray(json?.elements)) {
          // id 是 Agent 与箭头工具共用的元素标识；缺 id 的老数据按顺序补 e0/e1…
          model.elements = json.elements.map((el, i) => ({ ...el, id: el.id || `e${i}`, tx: Number(el.tx) || 0, ty: Number(el.ty) || 0 }));
        }
        if (Number(json?.w) > 0) model.w = Math.round(Number(json.w));
        if (Number(json?.h) > 0) model.h = Math.round(Number(json.h));
      } catch { /* 只认画面、不认模型：当空层处理，别把整层弄丢 */ }
    }
    return model;
  }

  function vecModelFor(layer) {
    if (!layer) return { w: 512, h: 512, elements: [] };
    let m = vecModels.get(layer.index);
    if (!m) { m = parseVectorModel(layer.svg, layer.width, layer.height); vecModels.set(layer.index, m); }
    return m;
  }

  function nextVecId(model) {
    const used = new Set((model?.elements || []).map((e) => e.id));
    let i = 0;
    while (used.has(`e${i}`)) i++;
    return `e${i}`;
  }

  /** 往模型里塞一个元素：统一补 id 与位移，保证「界面画的」和「Agent 改的」是同一套标识。 */
  function pushVectorElement(model, el) {
    el.id = el.id || nextVecId(model);
    if (el.tx === undefined) el.tx = 0;
    if (el.ty === undefined) el.ty = 0;
    model.elements.push(el);
    return el;
  }

  /** 几何中心（不含位移），旋转围绕它进行；rcx/rcy 一旦固化就沿用。 */
  function vecElementCenter(el) {
    if (!el) return { x: 0, y: 0 };
    if (el.rcx !== undefined && el.rcy !== undefined) return { x: Number(el.rcx) || 0, y: Number(el.rcy) || 0 };
    const b = vecElRawBBox(el);
    return b ? { x: round1(b.x + b.width / 2), y: round1(b.y + b.height / 2) } : { x: 0, y: 0 };
  }

  function inkStroke(ctx,pts,size,color){
    if(!pts?.length)return;
    ctx.beginPath();
    ctx.strokeStyle=ctx.fillStyle=color;
    ctx.lineCap=ctx.lineJoin="round";
    ctx.lineWidth=Math.max(.5,size||2);
    if(pts.length===1){ctx.arc(...pts[0],ctx.lineWidth/2,0,2*Math.PI);ctx.fill();return;}
    ctx.moveTo(...pts[0]);
    for(let i=1;i<pts.length;i++)ctx.lineTo(...pts[i]);
    ctx.stroke();
  }

  // 仅在笔迹自己的缓冲区擦除，保证下方重叠对象不受影响。
  let inkBuffer;
  function drawInk(ctx,el){
    if(!el.cuts?.length){inkStroke(ctx,el.pts,el.width,el.stroke||"#000");return;}
    const m=ctx.getTransform(),pad=(Number(el.width)||2)/2+2;
    let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;
    for(const [a,d] of el.pts){
      const px=m.a*a+m.c*d+m.e,py=m.b*a+m.d*d+m.f;
      x=Math.min(x,px);y=Math.min(y,py);r=Math.max(r,px);b=Math.max(b,py);
    }
    const px=pad*Math.hypot(m.a,m.c),py=pad*Math.hypot(m.b,m.d);
    x=Math.max(0,Math.floor(x-px));y=Math.max(0,Math.floor(y-py));
    const w=Math.min(ctx.canvas.width,Math.ceil(r+px))-x,h=Math.min(ctx.canvas.height,Math.ceil(b+py))-y;
    if(w<=0||h<=0)return;
    if(!inkBuffer||inkBuffer.width<w||inkBuffer.height<h)inkBuffer=makeCanvas(w,h);
    const c=inkBuffer.getContext("2d");
    c.save();c.clearRect(0,0,w,h);
    c.setTransform(m.a,m.b,m.c,m.d,m.e-x,m.f-y);
    inkStroke(c,el.pts,el.width,el.stroke||"#000");
    c.globalCompositeOperation="destination-out";
    for(const cut of el.cuts)inkStroke(c,cut.pts,cut.size,"black");
    c.restore();
    ctx.save();ctx.resetTransform();ctx.drawImage(inkBuffer,0,0,w,h,x,y,w,h);ctx.restore();
  }

  function drawVectorElement(ctx, el) {
    if (!el || !el.t) return;
    const dx = Number(el.tx) || 0, dy = Number(el.ty) || 0;
    const rot = Number(el.rot) || 0;
    const shifted = !!(dx || dy || rot);
    if (shifted) {
      ctx.save(); ctx.translate(dx, dy);
      if (rot) { const c = vecElementCenter(el); ctx.translate(c.x, c.y); ctx.rotate(rot * Math.PI / 180); ctx.translate(-c.x, -c.y); }
    }
    if (el.t === "text") {
      ctx.save();
      if (el.t==="text" && Array.isArray(el.textMatrix) && el.textMatrix.length===4 && el.textMatrix.every(Number.isFinite)) {
        const [a,d,x,y]=el.textMatrix;
        ctx.transform(a,0,0,d,x,y);
      }
      paintTextBlock(ctx, { x: el.x, y: el.y, props: el.props || {} });
      ctx.restore();
      if (shifted) ctx.restore();
      return;
    }
    ctx.save();
    ctx.globalAlpha = Number.isFinite(el.alpha) ? Math.max(0, Math.min(1, el.alpha)) : 1;
    ctx.globalCompositeOperation = "source-over";
    if (el.t === "path") {
      drawInk(ctx,el);
    } else if (el.t === "rect" || el.t === "ellipse" || el.t === "polygon") {
      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
      let g = null;
      if (grad) {
        if (grad.kind === "radial") g = ctx.createRadialGradient(grad.x1, grad.y1, 0, grad.x1, grad.y1, Math.max(1, grad.r));
        else g = ctx.createLinearGradient(grad.x1, grad.y1, grad.x2, grad.y2);
        g.addColorStop(0, grad.from || "#ffffff");
        g.addColorStop(1, grad.to || "#000000");
      }
      const fillShape = () => {
        ctx.beginPath();
        if (el.t === "rect") ctx.rect(el.x, el.y, Math.max(0.5, el.w), Math.max(0.5, el.h));
        else if (el.t === "ellipse") ctx.ellipse(el.cx, el.cy, Math.max(0.5, el.rx), Math.max(0.5, el.ry), 0, 0, Math.PI * 2);
        else {
          const pts = el.pts || [];
          if (pts.length < 2) return false;
          const ring = (r) => { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); ctx.closePath(); };
          ring(pts);
          for (const h of el.holes || []) if (Array.isArray(h) && h.length >= 3) ring(h);
        }
        if (g) { ctx.fillStyle = g; ctx.fill(el.t === "polygon" ? "evenodd" : undefined); }
        else if (el.fill && el.fill !== "none" && el.fill !== "transparent") { ctx.fillStyle = el.fill; ctx.fill(el.t === "polygon" ? "evenodd" : undefined); }
        if (el.stroke && el.stroke !== "none" && el.stroke !== "transparent" && Number(el.sw) > 0) { ctx.lineWidth = Number(el.sw); ctx.lineJoin = "round"; ctx.strokeStyle = el.stroke; ctx.stroke(); }
        return true;
      };
      fillShape();
    } else if (el.t === "line") {
      ctx.strokeStyle = el.stroke || "#000000";
      ctx.lineWidth = Math.max(0.5, Number(el.sw) || 2);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(el.x1, el.y1);
      ctx.lineTo(el.x2, el.y2);
      ctx.stroke();
    } else if (el.t === "gradient") {
      let grad;
      if (el.kind === "radial") grad = ctx.createRadialGradient(el.x1, el.y1, 0, el.x1, el.y1, Math.max(1, el.r || 1));
      else grad = ctx.createLinearGradient(el.x1, el.y1, el.x2, el.y2);
      grad.addColorStop(0, el.from);
      grad.addColorStop(1, el.to);
      ctx.fillStyle = grad;
      ctx.fillRect(el.x, el.y, el.w, el.h);
    }
    ctx.restore();
    if (shifted) ctx.restore();
  }

  /** 渐变的 <defs> 内容（图形级渐变填充用，坐标沿用图层像素空间）。 */
  function gradSvgDefs(id, grad) {
    const stops = `<stop offset="0" stop-color="${grad.from || "#ffffff"}"/><stop offset="1" stop-color="${grad.to || "#000000"}"/>`;
    return grad.kind === "radial"
      ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(grad.x1)}" cy="${round1(grad.y1)}" r="${round1(Math.max(1, grad.r))}">${stops}</radialGradient>`
      : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(grad.x1)}" y1="${round1(grad.y1)}" x2="${round1(grad.x2)}" y2="${round1(grad.y2)}">${stops}</linearGradient>`;
  }

  function drawVectorModel(ctx, model) {
    for (const el of model?.elements || []) drawVectorElement(ctx, el);
  }

  /** 单个元素 → SVG 标记；位移用外层 <g transform="translate">，任何类型都不用重排版。 */
  function elementToSvg(el) {
    const inner = elementInnerSvg(el);
    if (!inner) return "";
    const parts = [];
    const dx = round1(el.tx || 0), dy = round1(el.ty || 0);
    if (dx || dy) parts.push(`translate(${dx} ${dy})`);
    const rot = Number(el.rot) || 0;
    if (rot) { const c = vecElementCenter(el); parts.push(`translate(${round1(c.x)} ${round1(c.y)}) rotate(${round1(rot)}) translate(${-round1(c.x)} ${-round1(c.y)})`); }
    if (el.t==="text" && Array.isArray(el.textMatrix) && el.textMatrix.length===4 && el.textMatrix.every(Number.isFinite)) {
      const [a,d,x,y]=el.textMatrix;
      parts.push("matrix("+[a,0,0,d,x,y].join(" ")+")");
    }
    return parts.length ? `<g transform="${parts.join(" ")}">${inner}</g>` : inner;
  }

  function inkMarkup(el,op) {
    const points=el.pts||[];
    if(!points.length)return "";
    const mark=(pts,width,color,alpha="")=>{
      if(!pts?.length)return "";
      const w=Math.max(.5,Number(width)||2);
      if(pts.length===1)return '<circle cx="'+round1(pts[0][0])+'" cy="'+round1(pts[0][1])+'" r="'+w/2+'" fill="'+color+'"'+alpha+'/>';
      const d=pts.map(([x,y],i)=>(i?"L":"M")+round1(x)+" "+round1(y)).join(" ");
      return '<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="'+w+'" stroke-linecap="round" stroke-linejoin="round"'+alpha+'/>';
    };
    const ink=mark(points,el.width,escapeXmlText(el.stroke||"#000000"),op);
    if(!el.cuts?.length)return ink;
    const id="erase-"+Array.from(String(el.id),ch=>ch.codePointAt(0).toString(16)).join("-");
    let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;
    for(const [px,py] of points){x=Math.min(x,px);y=Math.min(y,py);r=Math.max(r,px);b=Math.max(b,py);}
    const pad=(Number(el.width)||2)/2+2;
    const area=' x="'+(x-pad)+'" y="'+(y-pad)+'" width="'+(r-x+2*pad)+'" height="'+(b-y+2*pad)+'"';
    const holes=el.cuts.map(c=>mark(c.pts,c.size,"black")).join("");
    return '<defs><mask maskUnits="userSpaceOnUse" id="'+id+'"'+area+'><rect'+area+' fill="white"/>'+holes+'</mask></defs><g mask="url(#'+id+')">'+ink+'</g>';
  }
  
  function elementInnerSvg(el) {
    const op = Number.isFinite(el.alpha) && el.alpha < 1 ? ` opacity="${round1(el.alpha)}"` : "";
    if (el.t === "path") return inkMarkup(el,op);
    if (el.t === "rect" || el.t === "ellipse") {
      // 图形填充可以是纯色 fill，也可以是渐变 grad（填充/渐变工具作用于选中图形时写入）。
      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
      const gid = `gf-${el.id || "x"}`;
      const defs = grad ? `<defs>${gradSvgDefs(gid, grad)}</defs>` : "";
      const fill = grad ? `url(#${gid})` : (el.fill || "none");
      const stroke = el.stroke && el.stroke !== "none" ? ` stroke="${el.stroke}" stroke-width="${round1(el.sw)}"` : "";
      const shape = el.t === "rect"
        ? `<rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(el.w)}" height="${round1(el.h)}" fill="${fill}"${stroke}${op}/>`
        : `<ellipse cx="${round1(el.cx)}" cy="${round1(el.cy)}" rx="${round1(el.rx)}" ry="${round1(el.ry)}" fill="${fill}"${stroke}${op}/>`;
      return defs + shape;
    }
    if (el.t === "polygon") {
      const pts = el.pts || [];
      if (pts.length < 2) return "";
      const ring = (r) => r.map((p, i) => `${i ? "L" : "M"}${round1(p[0])} ${round1(p[1])}`).join(" ") + " Z";
      const d = ring(pts) + (el.holes || []).filter((h) => h.length >= 3).map(ring).join(" ");
      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
      const gid = `gf-${el.id || "x"}`;
      const defs = grad ? `<defs>${gradSvgDefs(gid, grad)}</defs>` : "";
      const fill = grad ? `url(#${gid})` : (el.fill || "none");
      const stroke = el.stroke && el.stroke !== "none" ? ` stroke="${el.stroke}" stroke-width="${round1(el.sw)}"` : "";
      return `${defs}<path d="${d}" fill="${fill}" fill-rule="evenodd"${stroke} stroke-linejoin="round"${op}/>`;
    }
    if (el.t === "line") {
      return `<line x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}"`
        + ` stroke="${el.stroke}" stroke-width="${round1(el.sw)}" stroke-linecap="round"${op}/>`;
    }
    if (el.t === "gradient") {
      const id = `grad-${Math.abs(Math.round((el.x1 + el.y1 + el.x2 + el.y2 + (el.r || 0)) * 1000))}`;
      const stops = `<stop offset="0" stop-color="${el.from}"/><stop offset="1" stop-color="${el.to}"/>`;
      const paint = el.kind === "radial"
        ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(el.x1)}" cy="${round1(el.y1)}" r="${round1(el.r || 1)}">${stops}</radialGradient>`
        : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}">${stops}</linearGradient>`;
      return `<defs>${paint}</defs><rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(el.w)}" height="${round1(el.h)}" fill="url(#${id})"${op}/>`;
    }
    if (el.t === "text") {
      // 文字保留首次排版时的原样快照：服务端没有字体度量，靠它才能在不丢字的前提下做元素级编辑
      if (el.svg) {
        if (!el.bbox) {
          try {
            const mm = textMetrics(measureCtx, { x: el.x, y: el.y, props: el.props || {} });
            el.bbox = { x: el.x, y: el.y, width: mm.w, height: mm.h };
          } catch { /* 字体还没加载就先不给 bbox */ }
        }
        return el.svg;
      }
      const p = el.props || {};
      const m = textMetrics(measureCtx, { x: el.x, y: el.y, props: p });
      el.bbox = { x: el.x, y: el.y, width: m.w, height: m.h };
      const cx = el.x + m.w / 2, cy = el.y + m.h / 2;
      const strokeW = Math.max(0, Number(p.strokeWidth) || 0);
      const letter = Number(p.letter) || 0;
      const rot = Number(p.rotate) || 0;
      const alpha = Math.max(0.02, Math.min(1, Number(p.opacity ?? 100) / 100));
      const sh = p.shadow || {};
      const filter = sh.on
        ? `<defs><filter id="txt-shadow" x="-50%" y="-50%" width="200%" height="200%">`
          + `<feDropShadow dx="${round1(sh.dx)}" dy="${round1(sh.dy)}" stdDeviation="${round1((Number(sh.blur) || 0) / 2)}" flood-color="${p.shadowColor || "#000000"}"/></filter></defs>`
        : "";
      const body = m.lines.map((line, i) => {
        if (!line.length) return "";
        const lw = m.widths[i];
        const x0 = el.x + (p.align === "center" ? (m.w - lw) / 2 : p.align === "right" ? m.w - lw : 0);
        const yb = el.y + (i + 0.5) * m.lineH + m.size * 0.32;
        const deco = [p.underline ? "underline" : "", p.strike ? "line-through" : ""].filter(Boolean).join(" ");
        const attrs = [
          `x="${round1(x0)}"`, `y="${round1(yb)}"`,
          `font-family="${escapeXmlText(fontEntry(p.fontId).family)}"`,
          `font-size="${round1(m.size)}"`,
          `font-weight="${Number(p.weight) || 400}"`,
          p.italic ? 'font-style="italic"' : "",
          `fill="${p.color || "#111111"}"`,
          letter ? `letter-spacing="${round1(letter)}"` : "",
          strokeW > 0 ? `stroke="${p.strokeColor || "#FFFFFF"}" stroke-width="${round1(strokeW)}" stroke-linejoin="round" paint-order="stroke"` : "",
          deco ? `text-decoration="${deco}"` : "",
        ].filter(Boolean).join(" ");
        return `<text ${attrs}>${escapeXmlText(line)}</text>`;
      }).join("");
      const transform = rot ? ` transform="rotate(${round1(rot)} ${round1(cx)} ${round1(cy)})"` : "";
      const markup = `<g${transform}${alpha < 1 ? ` opacity="${round1(alpha)}"` : ""}${sh.on ? ' filter="url(#txt-shadow)"' : ""}>${filter}${body}</g>`;
      el.svg = markup;
      return markup;
    }
    return "";
  }

  function vectorSvgText(model) {
    const w = Math.max(1, Math.round(model.w || 1));
    const h = Math.max(1, Math.round(model.h || 1));
    let body="",activeGroup=null;
    for (const el of model.elements||[]) {
      const group=typeof el.groupId==="string"&&el.groupId?el.groupId:null;
      // 不相邻的成员用相同的标识分段输出，保持与未入组对象的绘制顺序。
      if (group!==activeGroup) {
        if (activeGroup) body+="</g>";
        if (group) body+='<g data-mskit-group="'+escapeXmlText(group)+'">';
        activeGroup=group;
      }
      body+=elementToSvg(el)||"";
    }
    if(activeGroup)body+="</g>";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
      + `<desc id="mskit-vector">${escapeXmlText(JSON.stringify({ v: 1, w, h, elements: model.elements || [] }))}</desc>`
      + body
      + `</svg>`;
  }

  // ---- 矢量几何：布尔 / 变形（与 vector.mjs 同构，单文件里没有 import） ----
  const vecNum = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const vecCross = (ax, ay, bx, by) => ax * by - ay * bx;
  function vecRingArea(r) { let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
  function vecShapeRings(el) {
    if (!el) return [];
    const raw = [];
    if (el.t === "rect" || el.t === "gradient") {
      const x = vecNum(el.x), y = vecNum(el.y), w = Math.max(0.5, vecNum(el.w)), h = Math.max(0.5, vecNum(el.h));
      raw.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
    } else if (el.t === "ellipse") {
      const cx = vecNum(el.cx), cy = vecNum(el.cy), rx = Math.max(0.5, vecNum(el.rx)), ry = Math.max(0.5, vecNum(el.ry));
      const ring = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; ring.push([round1(cx + Math.cos(a) * rx), round1(cy + Math.sin(a) * ry)]); }
      raw.push(ring);
    } else if (el.t === "line") {
      const x1 = vecNum(el.x1), y1 = vecNum(el.y1), x2 = vecNum(el.x2), y2 = vecNum(el.y2), len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const nx = -(y2 - y1) / len, ny = (x2 - x1) / len, half = Math.max(0.5, vecNum(el.sw, 2)) / 2;
      raw.push([[x1 + nx * half, y1 + ny * half], [x2 + nx * half, y2 + ny * half], [x2 - nx * half, y2 - ny * half], [x1 - nx * half, y1 - ny * half]]);
    } else if (el.t === "polygon" || el.t === "path") {
      if (Array.isArray(el.pts) && el.pts.length >= 3) raw.push(el.pts.map((p) => [vecNum(p[0]), vecNum(p[1])]));
      if (el.t === "polygon" && Array.isArray(el.holes)) for (const h of el.holes) if (h.length >= 3) raw.push(h.map((p) => [vecNum(p[0]), vecNum(p[1])]));
    } else if (el.t === "text" && el.bbox) {
      const b = el.bbox; raw.push([[vecNum(b.x), vecNum(b.y)], [vecNum(b.x + b.width), vecNum(b.y)], [vecNum(b.x + b.width), vecNum(b.y + b.height)], [vecNum(b.x), vecNum(b.y + b.height)]]);
    }
    const rings = raw.map((r) => (vecRingArea(r) < 0 ? [...r].reverse() : r));
    const dx = vecNum(el.tx), dy = vecNum(el.ty), rot = vecNum(el.rot);
    if (!dx && !dy && !rot) return rings;
    const c = vecElementCenter(el), rad = rot * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    return rings.map((ring) => ring.map(([x, y]) => {
      let px = x, py = y;
      if (rot) { const ox = px - c.x, oy = py - c.y; px = c.x + ox * cos - oy * sin; py = c.y + ox * sin + oy * cos; }
      return [round1(px + dx), round1(py + dy)];
    }));
  }
  function vecPointInRings(p, rings) {
    let inside = false;
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }
  function vecSegHit(a, b, c, d) {
    const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = vecCross(rx, ry, sx, sy);
    if (Math.abs(den) < 1e-7) return null;
    const qx = c[0] - a[0], qy = c[1] - a[1], t = vecCross(qx, qy, sx, sy) / den, u = vecCross(qx, qy, rx, ry) / den;
    return t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7 ? { t, x: a[0] + t * rx, y: a[1] + t * ry } : null;
  }
  function vecSplitEdges(rings, other) {
    const oe = []; for (const r of other) for (let i = 0; i < r.length; i++) oe.push([r[i], r[(i + 1) % r.length]]);
    const out = [];
    for (const ring of rings) for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], cuts = [{ t: 0, p: a }, { t: 1, p: b }];
      for (const [c, d] of oe) { const it = vecSegHit(a, b, c, d); if (it) cuts.push({ t: it.t, p: [round1(it.x), round1(it.y)] }); }
      cuts.sort((p, q) => p.t - q.t);
      for (let k = 0; k + 1 < cuts.length; k++) if (Math.hypot(cuts[k].p[0] - cuts[k + 1].p[0], cuts[k].p[1] - cuts[k + 1].p[1]) > 0.001) out.push({ a: cuts[k].p, b: cuts[k + 1].p });
    }
    return out;
  }
  const vecSegKey = (p) => `${round1(p[0])}:${round1(p[1])}`;
  function vecLinkEdges(edges) {
    const byStart = new Map();
    edges.forEach((e, i) => { const k = vecSegKey(e.a); if (!byStart.has(k)) byStart.set(k, []); byStart.get(k).push(i); });
    const used = new Set(), rings = [];
    for (let i = 0; i < edges.length; i++) {
      if (used.has(i)) continue;
      const ring = [edges[i].a]; let cur = i, guard = 0;
      while (guard++ <= edges.length + 2) {
        used.add(cur); ring.push(edges[cur].b);
        if (vecSegKey(edges[cur].b) === vecSegKey(ring[0])) break;
        const next = (byStart.get(vecSegKey(edges[cur].b)) || []).find((id) => !used.has(id));
        if (next === undefined) break; cur = next;
      }
      if (ring.length >= 4 && vecSegKey(ring[0]) === vecSegKey(ring[ring.length - 1])) { ring.pop(); if (Math.abs(vecRingArea(ring)) > 0.01) rings.push(ring); }
    }
    return rings;
  }
  function vecBooleanRings(A, B, op) {
    if (!A.length) return op === "union" || op === "xor" ? B.map((r) => [...r]) : [];
    if (!B.length) return op === "intersect" ? [] : A.map((r) => [...r]);
    const ae = vecSplitEdges(A, B), be = vecSplitEdges(B, A), keep = [], rev = (e) => ({ a: e.b, b: e.a });
    for (const e of ae) {
      const inside = vecPointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], B);
      if ((op === "union" || op === "subtract") && !inside) keep.push(e);
      else if (op === "intersect" && inside) keep.push(e);
    }
    for (const e of be) {
      const inside = vecPointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], A);
      if (op === "union" && !inside) keep.push(e);
      else if (op === "intersect" && inside) keep.push(e);
      else if (op === "subtract" && inside) keep.push(rev(e));
    }
    return vecLinkEdges(keep);
  }
  function vecBooleanCombine(els, op) {
    const list = (els || []).filter(Boolean);
    if (list.length < 2) throw new Error("至少选中两个图形才能做布尔运算");
    const style = list[0].grad ? { grad: { ...list[0].grad } } : { fill: list[0].fill || "#4C8DFF" };
    if (list[0].stroke) { style.stroke = list[0].stroke; style.sw = vecNum(list[0].sw); }
    style.alpha = Number.isFinite(list[0].alpha) ? list[0].alpha : 1;
    const ringsOf = (el, i) => vecShapeRings(el).map((r) => r.map((p) => [round1(p[0] + i * 0.01), round1(p[1] + i * 0.01)]));
    let rings = ringsOf(list[0], 0);
    const rest = list.slice(1);
    if (op === "subtract") {
      let cut = [];
      for (let i = 0; i < rest.length; i++) cut = vecBooleanRings(cut, ringsOf(rest[i], i + 1), "union");
      rings = vecBooleanRings(rings, cut, "subtract");
    } else if (op === "xor") {
      const others = rest.map((el, i) => ringsOf(el, i + 1));
      const onlyA = vecBooleanRings(rings, others.flat(), "subtract");
      let onlyB = [];
      for (let i = 0; i < others.length; i++) onlyB = vecBooleanRings(onlyB, vecBooleanRings(others[i], [rings, ...others.filter((_, k) => k !== i)].flat(), "subtract"), "union");
      rings = vecBooleanRings(onlyA, onlyB, "union");
    } else for (let i = 0; i < rest.length; i++) rings = vecBooleanRings(rings, ringsOf(rest[i], i + 1), op);
    const outers = rings.filter((r) => vecRingArea(r) > 0), holes = rings.filter((r) => vecRingArea(r) < 0), specs = [];
    for (const outer of outers) {
      const own = holes.filter((h) => vecPointInRings([h[0][0], h[0][1]], [outer]));
      specs.push({ t: "polygon", pts: outer.map((p) => [round1(p[0]), round1(p[1])]), ...(own.length ? { holes: own.map((h) => h.map((p) => [round1(p[0]), round1(p[1])])) } : {}), ...JSON.parse(JSON.stringify(style)), tx: 0, ty: 0 });
    }
    for (const h of holes) if (!outers.some((o) => vecPointInRings([h[0][0], h[0][1]], [o]))) specs.push({ t: "polygon", pts: [...h].reverse().map((p) => [round1(p[0]), round1(p[1])]), ...JSON.parse(JSON.stringify(style)), tx: 0, ty: 0 });
    return specs;
  }
  function vecScaleGeometry(el, sx, sy, ox, oy) {
    if (!el || !(sx > 0) || !(sy > 0)) return el;
    const X = (v) => round1(ox + (vecNum(v) - ox) * sx), Y = (v) => round1(oy + (vecNum(v) - oy) * sy);
    if (el.t === "rect" || el.t === "gradient") {
      const x = X(el.x), y = Y(el.y), x2 = X(vecNum(el.x) + vecNum(el.w)), y2 = Y(vecNum(el.y) + vecNum(el.h));
      el.x = Math.min(x, x2); el.y = Math.min(y, y2); el.w = Math.max(0.5, Math.abs(x2 - x)); el.h = Math.max(0.5, Math.abs(y2 - y));
      if (el.t === "gradient") { el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2); if(el.r) el.r=round1(el.r*(sx+sy)/2); }
    } else if (el.t === "ellipse") { el.cx = X(el.cx); el.cy = Y(el.cy); el.rx = Math.max(0.5, round1(vecNum(el.rx) * sx)); el.ry = Math.max(0.5, round1(vecNum(el.ry) * sy)); }
    else if (el.t === "line") { el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2); }
    else if (el.t === "polygon" || el.t === "path") {
      const sc = (pts) => (pts || []).map((p) => [X(p[0]), Y(p[1])]);
      el.pts = sc(el.pts); if (el.t === "polygon" && el.holes) el.holes = el.holes.map(sc);
    }
    if(el.t==="path"&&el.cuts)for(const cut of el.cuts){
      cut.pts=cut.pts.map(([x,y])=>[X(x),Y(y)]);
      cut.size=Math.max(.5,round1(cut.size*Math.min(sx,sy)));
    }
    if(el.t==="path")el.width=Math.max(.5,round1(vecNum(el.width,2)*Math.min(sx,sy)));
    if(el.t==="line"||el.sw)el.sw=Math.max(.5,round1(vecNum(el.sw,2)*Math.min(sx,sy)));
    if (el.t==="text") {
      const b=el.bbox;
      if (b) el.bbox={x:X(b.x),y:Y(b.y),width:b.width*sx,height:b.height*sy};
      const [a,d,x,y]=el.textMatrix||[1,1,0,0];
      el.textMatrix=[a*sx,d*sy,ox+(x-ox)*sx,oy+(y-oy)*sy];
    }
    if (el.grad) {
      const g=el.grad;
      g.x1=X(g.x1); g.x2=X(g.x2); g.y1=Y(g.y1); g.y2=Y(g.y2);
      if (g.r) g.r=round1(g.r*(sx+sy)/2);
    }
    if (el.rcx !== undefined) { el.rcx = X(el.rcx); el.rcy = Y(el.rcy); }
    return el;
  }
  function vecElementsBBox(els) {
    const boxes = (els || []).map(el=>{
      const b=vecElBBox(el);
      if(!b||els.length===1||!el.rot)return b;
      const c=vecElementCenter(el),r=el.rot*Math.PI/180;
      const w=Math.abs(Math.cos(r))*b.width+Math.abs(Math.sin(r))*b.height;
      const h=Math.abs(Math.sin(r))*b.width+Math.abs(Math.cos(r))*b.height;
      return {x:c.x+vecNum(el.tx)-w/2,y:c.y+vecNum(el.ty)-h/2,width:w,height:h};
    }).filter(Boolean);
    if (!boxes.length) return null;
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    const x2 = Math.max(...boxes.map((b) => b.x + b.width)), y2 = Math.max(...boxes.map((b) => b.y + b.height));
    return { x: round1(x), y: round1(y), width: round1(x2 - x), height: round1(y2 - y) };
  }

  /** 矢量层 → 一张 canvas（给 Konva.Image 直接当图像用，落笔会话也挂在同一张上面）。 */
  function vectorCanvasFor(layer) {
    const m = vecModelFor(layer);
    const c = makeCanvas(layer.width || m.w, layer.height || m.h);
    const ctx = c.getContext("2d");
    ctx.globalCompositeOperation = "source-over";
    drawVectorModel(ctx, m);
    return c;
  }

  /** 矢量层：按模型重画底图（不经过 stroke 层，落笔预览仍然走 renderPaintView）。 */
  function rerenderVectorSession() {
    const s = paint.session;
    if (!s) return;
    const layer = findLayer(s.index);
    if (!layer) return;
    const ctx = s.base.getContext("2d");
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, s.w, s.h);
    drawVectorModel(ctx, vecModelFor(layer));
    ctx.restore();
    renderPaintView();
  }

  function markUnsaved(index) {
    const doc = (state?.documents || []).find((d) => (d.layerIndexes || []).includes(index));
    if (doc) doc.unsaved = true;
    renderTabs();
  }

  // ================= 对象选择箭头（A）：直接点选矢量图层里的一个图形 =================
  // 选中的元素会带着 elementId 一起进提示词，Agent 就能用 update_vector_element 之类
  // 的工具只改这一个图形，不用整层重写；拖动 / 方向键 / Delete 也能直接改。
  let vecSel = null;        // { layerIndex, elementId } —— 主选中（第一个点的）
  let vecDrag = null;       // { layerIndex, elementId, startLocal, dx, dy, node }
  let vecSelNode = null;    // SVG 操作框的局部坐标系

  let vecMultiIds = [];     // Shift 追加的 elementId（同一图层）
  let vecBoxNode = null;    // 合并包围盒上的变换代理（8 缩放点 + 旋转点）
  let vecTransform = null;  // Konva.Transformer
  let vecVertexNodes = [];  // 顶点编辑小圆点
  let vecVertexTarget = null; // { layerIndex, elementId, ring }

  /** 所有选中元素（同层），返回 [{layer,el,bbox}]；vecSel 永远排第一。 */
  function vecSelectedElements() {
    if (!vecSel) return [];
    const ids = [vecSel.elementId, ...vecMultiIds.filter((id) => id !== vecSel.elementId)];
    const layer = findLayer(vecSel.layerIndex);
    if (!layer || layer.format !== "svg") return [];
    const out = [];
    for (const id of ids) {
      const el = (vecModelFor(layer).elements || []).find((e) => e.id === id);
      if (el) out.push({ layer, el, bbox: vecElBBox(el) });
    }
    return out;
  }

  function vecFindEl(layerIndex, elementId) {
    const layer = findLayer(layerIndex);
    if (!layer || layer.format !== "svg") return null;
    return (vecModelFor(layer).elements || []).find((e) => e.id === elementId) || null;
  }

  function vecElBBox(el) {
    if (!el) return null;
    const dx = Number(el.tx) || 0, dy = Number(el.ty) || 0;
    let box = null;
    if (el.t === "rect" || el.t === "gradient") box = { x: el.x, y: el.y, width: Math.max(0.5, el.w), height: Math.max(0.5, el.h) };
    else if (el.t === "ellipse") box = { x: el.cx - el.rx, y: el.cy - el.ry, width: Math.max(0.5, el.rx * 2), height: Math.max(0.5, el.ry * 2) };
    else if (el.t === "line") box = { x: Math.min(el.x1, el.x2), y: Math.min(el.y1, el.y2), width: Math.abs(el.x2 - el.x1), height: Math.abs(el.y2 - el.y1) };
    else if (el.t === "polygon" || el.t === "path") {
      const pts = el.pts || [];
      if (!pts.length) return null;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const pad = Math.max(0, Number(el.t==="path"?el.width:el.sw) || 0) / 2;
      box = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + pad * 2, height: Math.max(...ys) - Math.min(...ys) + pad * 2 };
    } else if (el.t === "text") {
      if (el.bbox) box = { ...el.bbox };
      else {
        try { const m = textMetrics(measureCtx, { x: el.x, y: el.y, props: el.props || {} }); box = { x: el.x, y: el.y, width: m.w, height: m.h }; } catch { return null; }
      }
    }
    if (!box) return null;
    // 细线也要能点到：给最小 2px 的边框
    return { x: box.x + dx, y: box.y + dy, width: Math.max(2, box.width), height: Math.max(2, box.height) };
  }

  /** 不含 tx/ty 的原始包围盒（旋转中心用）。 */
  function vecElRawBBox(el) {
    if (!el) return null;
    return vecElBBox({ ...el, tx: 0, ty: 0 });
  }

  function distToSeg(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1, vy = y2 - y1;
    const len2 = vx * vx + vy * vy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2)) : 0;
    return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
  }

  /** 点到某个元素上了吗：填充按内部判定，只有描边的按边线判定，容差随缩放走。 */
  function vecHitElement(el, px, py) {
    const tol = Math.max(3, 6 / (stage?.scaleX() || 1));
    let x = px - (Number(el.tx) || 0), y = py - (Number(el.ty) || 0);
    const rot = Number(el.rot) || 0;
    if (rot) { const c = vecElementCenter(el), a = -rot * Math.PI / 180, ox = x - c.x, oy = y - c.y; x = c.x + ox * Math.cos(a) - oy * Math.sin(a); y = c.y + ox * Math.sin(a) + oy * Math.cos(a); }
    const filled = !!el.grad || el.t === "gradient" || (el.t === "polygon" && (!!el.grad || (el.fill && el.fill !== "none" && el.fill !== "transparent"))) || (el.fill && el.fill !== "none" && el.fill !== "transparent");
    if (el.t === "rect" || el.t === "gradient") {
      const l = el.x, t = el.y, r = el.x + el.w, b = el.y + el.h;
      if (filled) return x >= l - tol && x <= r + tol && y >= t - tol && y <= b + tol;
      const nearV = Math.min(Math.abs(x - l), Math.abs(x - r)) <= tol && y >= t - tol && y <= b + tol;
      const nearH = Math.min(Math.abs(y - t), Math.abs(y - b)) <= tol && x >= l - tol && x <= r + tol;
      return nearV || nearH;
    }
    if (el.t === "ellipse") {
      const rx = Math.max(1, el.rx), ry = Math.max(1, el.ry);
      const d = ((x - el.cx) ** 2) / (rx * rx) + ((y - el.cy) ** 2) / (ry * ry);
      const band = tol / Math.min(rx, ry);
      if (filled) return d <= 1 + band;
      return Math.abs(Math.sqrt(d) - 1) <= band;
    }
    if (el.t === "polygon") {
      const pts = el.pts || [];
      if (pts.length < 2) return false;
      const inside = vecPointInRings([x, y], [pts.map((p) => [Number(p[0]), Number(p[1])])]);
      if (filled && inside && !(el.holes || []).some((h) => vecPointInRings([x, y], [h]))) return true;
      const reach = Math.max(tol, (Number(el.sw) || 0) / 2 + tol);
      for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= reach) return true; }
      for (const h of el.holes || []) for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= reach) return true; }
      return false;
    }
    if (el.t === "line") return distToSeg(x, y, el.x1, el.y1, el.x2, el.y2) <= Math.max(tol, (Number(el.sw) || 2) / 2 + tol);
    if (el.t === "path") {
      if(el.cuts?.some(c=>inkIntersects(c.pts,[x,y],[x,y],c.size/2)))return false;
      const pts = el.pts || [], reach = Math.max(tol, (Number(el.width) || 2) / 2 + tol);
      if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach;
      for (let i = 1; i < pts.length; i++) if (distToSeg(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= reach) return true;
      return false;
    }
    if (el.t === "text") {
      const b = vecElRawBBox(el);
      return !!b && x >= b.x - tol && x <= b.x + b.width + tol && y >= b.y - tol && y <= b.y + b.height + tol;
    }
    return false;
  }

  function vecLocalOf(node, abs) {
    if (!node || !abs) return null;
    const p = node.getAbsoluteTransform().copy().invert().point(abs);
    return [p.x, p.y];
  }

  /** 在当前 SVG 内从上往下命中元素，位图不会穿透到其他图层。 */
  function vecPickAt(abs,layer) {
    if(!layer||layer.format!=="svg"||!layerShown(layer)||layer.locked||layer.opacity===0)return null;
    const node=layerNodes.get(layer.index),local=vecLocalOf(node,abs);
    if(!local||local[0]<0||local[1]<0||local[0]>node.width()||local[1]>node.height())return null;
    const els=vecModelFor(layer).elements||[];
    for(let k=els.length-1;k>=0;k--){
      if(els[k].alpha!==0&&vecHitElement(els[k],...local))return {layer,el:els[k],local};
    }
    return null;
  }

  function vecSelectedTarget() {
    if (!vecSel) return null;
    const layer = findLayer(vecSel.layerIndex);
    const el = vecFindEl(vecSel.layerIndex, vecSel.elementId);
    if (!layer || !el || !layerShown(layer) || layer.locked) return null;
    return { layer, el, bbox: vecElBBox(el) };
  }

  function vertexPoint(el,x,y,inverse=false){
    const c=vecElementCenter(el),tx=vecNum(el.tx),ty=vecNum(el.ty);
    const a=vecNum(el.rot)*Math.PI/180*(inverse?-1:1);
    x-=c.x+(inverse?tx:0);y-=c.y+(inverse?ty:0);
    return [c.x+x*Math.cos(a)-y*Math.sin(a)+(inverse?0:tx),
            c.y+x*Math.sin(a)+y*Math.cos(a)+(inverse?0:ty)];
  }

  // 操作框在独立 UI 层中，局部坐标跟随 SVG 图层。不会被画布裁切或写进导出图。
  function previewVectorChange(proxy,cx,cy,angle){
    if(proxy.previewFrame)return;
    proxy.previewFrame=requestAnimationFrame(()=>{
      proxy.previewFrame=0;
      if(proxy!==vecBoxNode || !vecSel || (!vecDrag&&!vecTransform?.isTransforming()))return;
      const layer=findLayer(vecSel.layerIndex),node=layerNodes.get(layer?.index);
      if(!node || !layer || layer.locked)return;
      const selected=new Set(vecSelectedElements().map(it=>it.el));
      const scratch=proxy.scratch??={};
      const cv=scratch.source??=makeCanvas(node.width(),node.height());
      const ctx=cv.getContext("2d");
      ctx.clearRect(0,0,cv.width,cv.height);
      for(const el of vecModelFor(layer).elements){
        if(!selected.has(el)){drawVectorElement(ctx,el);continue;}
        ctx.save();
        ctx.translate(proxy.x(),proxy.y());
        ctx.rotate(proxy.rotation()*Math.PI/180);
        ctx.scale(proxy.scaleX(),proxy.scaleY());
        ctx.rotate(-angle*Math.PI/180);
        ctx.translate(-cx,-cy);
        drawVectorElement(ctx,el);
        ctx.restore();
      }
      node.image(maskImage(layer,cv,scratch));
      applyLayerVisual(node,layer);
      node.getLayer()?.batchDraw();
    });
  }

  function drawVecSelection() {
    if (!uiLayer) return;
    if(vecTransform)vecTransform.destroy();
    if(vecSelNode)vecSelNode.destroy();
    vecSelNode=vecBoxNode=vecTransform=null;
    for(const dot of vecVertexNodes)dot.destroy();
    vecVertexNodes=[];
    const items=vecSelectedElements().filter(it=>it.bbox);
    const layer=items[0]?.layer, source=layerNodes.get(layer?.index);
    if(!source||layer.locked||!source.visible()){uiLayer.batchDraw();return;}
    const host=vecSelNode=new Konva.Group({...source.getTransform().decompose(),name:"vector-controls"});
    uiLayer.add(host);
    const box=vecElementsBBox(items.map(it=>it.el));
    if(!box)return;
    const cx=box.x+box.width/2,cy=box.y+box.height/2;
    const angle=items.length===1?vecNum(items[0].el.rot):0;
    const ready=canTransformObjects(items);
    const proxy=vecBoxNode=new Konva.Rect({
      x:cx,y:cy,offsetX:box.width/2,offsetY:box.height/2,
      width:box.width,height:box.height,rotation:angle,strokeWidth:1.5,strokeScaleEnabled:false,
      stroke:tool!=="pick"||!ready?"#ffc94d":undefined,listening:false,name:"vec-transform-proxy"
    });
    // 轮廓只绘制在 UI 层。跟随代理变换，不改图形的描边、填充或导出像素。
    const outlines=items.map(({el})=>({rings:objectContours(el),open:el.t==="path"}));
    host.add(new Konva.Shape({listening:false,perfectDrawEnabled:false,sceneFunc(context){
      const ctx=context._context;
      ctx.save();
      ctx.translate(proxy.x(),proxy.y());ctx.rotate(proxy.rotation()*Math.PI/180);
      ctx.scale(proxy.scaleX(),proxy.scaleY());ctx.rotate(-angle*Math.PI/180);ctx.translate(-cx,-cy);
      const m=ctx.getTransform(),unit=(window.devicePixelRatio||1)/Math.max(.001,Math.hypot(m.a,m.b));
      ctx.lineJoin="round";ctx.lineCap="round";
      for(const {rings,open} of outlines){
        ctx.beginPath();
        for(const ring of rings){
          ring.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
          if(!open)ctx.closePath();
          else if(ring.length===1)ctx.arc(...ring[0],2*unit,0,Math.PI*2);
        }
        if(!open){ctx.fillStyle="rgba(255,199,65,.15)";ctx.fill("evenodd");}
        ctx.lineWidth=3.5*unit;ctx.strokeStyle="rgba(30,22,5,.65)";ctx.stroke();
        ctx.lineWidth=1.7*unit;ctx.strokeStyle="#ffd160";ctx.stroke();
      }
      ctx.restore();
    }}));
    host.add(proxy);
    if(tool==="pick"&&ready){
      vecTransform=new Konva.Transformer({
        rotateEnabled:true,resizeEnabled:true,keepRatio:true,flipEnabled:false,ignoreStroke:true,
        ...(items.length>1?{enabledAnchors:["top-left","top-right","bottom-left","bottom-right"],shiftBehavior:"none"}:{}),
        anchorSize:8,anchorStroke:"#ffc94d",anchorFill:"#30281b",borderStroke:"#ffc94d",
        rotateAnchorOffset:24,strokeScaleEnabled:false,
        boundBoxFunc:(prev,next)=>next.width<1||next.height<1?prev:next
      });
      uiLayer.add(vecTransform);
      vecTransform.nodes([proxy]);
      vecTransform.on("transformstart",()=>{
        ++refreshId;refreshing=false;vecDrag=null;
        for(const dot of vecVertexNodes)dot.hide();
      });
      vecTransform.on("transform",()=>previewVectorChange(proxy,cx,cy,angle));
      vecTransform.on("transformend",()=>{
        const rotation=proxy.rotation()-angle;
        applyVecTransform(proxy.scaleX(),proxy.scaleY(),rotation,proxy.x()-cx,proxy.y()-cy)
          .catch(e=>{drawVecSelection();setSendStatus(e.message);});
      });
      const only=items.length===1?items[0]:null;
      if(only&&["polygon","line","path"].includes(only.el.t))drawVecVertices(only);
      vecTransform.moveToTop();
    }
    uiLayer.batchDraw();
  }

  function drawVecVertices(item) {
    const { layer, el } = item;
    const rings = [el.pts || [], ...(el.holes || [])];
    rings.forEach((pts, ring) => {
      pts.forEach((p, i) => {
        const [vx,vy]=vertexPoint(el,...p);
        const at=layerNodes.get(layer.index).getTransform().point({x:vx,y:vy});
        const dot = new Konva.Circle({
          x: at.x, y: at.y, radius: 4 / (stage.scaleX() || 1),
          fill: "#ffc94d", stroke: "#1a1a1a", strokeWidth: 1.5, draggable: true, name: "vec-vertex",
        });
        dot.on("dragmove", () => {
          const point=vecLocalOf(layerNodes.get(layer.index),dot.getAbsolutePosition());
          const local=point&&vertexPoint(el,...point,true);
          if (!local) return;
          const model = vecModelFor(layer);
          const target = (model.elements || []).find((e) => e.id === el.id);
          if (!target) return;
          const r = ring === 0 ? target.pts : (target.holes || [])[ring - 1];
          if (r && r[i]) { r[i] = [round1(local[0]), round1(local[1])]; rerenderLayerNode(layer.index); }
        });
        dot.on("dragend", () => {
          const model = vecModelFor(layer);
          const target = (model.elements || []).find((e) => e.id === el.id);
          if (!target) return;
          vecVertexTarget = { layerIndex: layer.index, elementId: el.id };
          commitVecVertexEdit(layer, target).catch(() => {});
        });
        uiLayer.add(dot); vecVertexNodes.push(dot);
      });
    });
  }

  /** 顶点拖动结束：独立预览直接写盘草稿；宿主模式走 update_vector_element(points/holes)。 */
  async function commitVecVertexEdit(layer, el) {
    const points = { points: (el.pts || []).map((p) => [Number(p[0]), Number(p[1])]) };
    if (el.t === "polygon" && el.holes) points.holes = el.holes.map((h) => h.map((p) => [Number(p[0]), Number(p[1])]));
    if (standalone) {
      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);
      setSendStatus(`已改 ${el.id} 的顶点（独立预览不写盘）`);
      return;
    }
    try {
      await callTool("update_vector_element", { index: layer.index, elementId: el.id, ...points });
      setSendStatus(`已改 ${el.id} 的顶点（草稿 · Ctrl+S 落盘）`);
    } catch (e) { setSendStatus(`改顶点失败：${e.message}`); }
  }

  /** 缩放 / 旋转选中的图形：独立预览直接改内存；宿主模式走 transform_vector_elements。 */
  async function applyVecTransform(sx, sy, rotDelta,dx=0,dy=0) {
    const items = vecSelectedElements();
    if (!canTransformObjects(items)) return;
    const layer = items[0].layer;
    const box = vecElementsBBox(items.map((i) => i.el));
    const ox = box.x + box.width / 2, oy = box.y + box.height / 2;
    const ids = items.map((i) => i.el.id);
    if (standalone) {
      pushLocalEdit();
      for (const it of items) {
        const tx=vecNum(it.el.tx),ty=vecNum(it.el.ty);
        if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) vecScaleGeometry(it.el,sx,sy,ox-tx,oy-ty);
        const c=vecElementCenter(it.el),u=c.x+tx-ox,v=c.y+ty-oy,rad=rotDelta*Math.PI/180;
        it.el.tx=round1(tx+dx+u*(Math.cos(rad)-1)-v*Math.sin(rad));
        it.el.ty=round1(ty+dy+v*(Math.cos(rad)-1)+u*Math.sin(rad));
        if (Math.abs(rotDelta) > 1e-6) {
          const next = (((Number(it.el.rot) || 0) + rotDelta) % 360 + 360) % 360;
          if (!next) { delete it.el.rot; delete it.el.rcx; delete it.el.rcy; }
          else {
            if (!it.el.rot) { const c = vecElementCenter(it.el); it.el.rcx = c.x; it.el.rcy = c.y; }
            it.el.rot = round1(next);
          }
        }
      }
      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);
      rerenderLayerNode(layer.index); drawVecSelection(); updateVecInfo();
      setSendStatus(`已变形 ${ids.join(",")}（独立预览不写盘）`);
      return;
    }
    try {
      const r = await callTool("transform_vector_elements", { index: layer.index, elementIds: ids, sx, sy, ox, oy, dx, dy, rotation: rotDelta });
      if (r?.structuredContent?.vectorEdit) {
        vecModels.delete(layer.index); await refresh();
        if (vecSel?.layerIndex===layer.index) {drawVecSelection();updateVecInfo();}
        setSendStatus(`已变形 ${ids.join(",")}（草稿 · Ctrl+S 落盘）`);
      }
    } catch (e) { rerenderLayerNode(layer.index);drawVecSelection();setSendStatus(`变形失败：${e.message}`); }
  }

  // 组成员保持原来的绘制顺序。组 ID 只在所属 SVG 图层内有效。
  function objectGroup(items) {
    const id=items[0]?.el.groupId;
    return items.length>1 && id && items.every(({el})=>el.groupId===id) ? id : null;
  }
  function canTransformObjects(items) {
    return !groupBusy && (items.length===1 || !!objectGroup(items)) &&
      !items[0].layer.locked && !items[0].layer.effects?.original && layerShown(items[0].layer);
  }
  function setObjectIds(layer,ids) {
    const elements=vecModelFor(layer).elements, wanted=new Set(ids);
    const groups=new Set(elements.filter(el=>wanted.has(el.id)&&el.groupId).map(el=>el.groupId));
    for(const el of elements)if(el.groupId&&groups.has(el.groupId))wanted.add(el.id);
    const known=new Set(elements.map(el=>el.id));
    const selected=[...wanted].filter(id=>known.has(id));
    if(!selected.length){clearVectorSelection();return;}
    vecSel={layerIndex:layer.index,elementId:selected[0]};
    vecMultiIds=selected.slice(1);
    drawVecSelection();updateVecInfo();
  }
  function selectVectorElement(layerIndex,elementId,additive=false){
    const layer=findLayer(layerIndex),el=vecFindEl(layerIndex,elementId);
    if(!layer||!el)return;
    const ids=additive&&vecSel?.layerIndex===layerIndex ? vecSelectedElements().map(it=>it.el.id) : [];
    if(ids.includes(elementId)){
      const remove=new Set(vecModelFor(layer).elements.filter(e=>e.id===elementId||(el.groupId&&e.groupId===el.groupId)).map(e=>e.id));
      setObjectIds(layer,ids.filter(id=>!remove.has(id)));
    }else setObjectIds(layer,[...ids,elementId]);
  }
  function objectContours(el){
    if(el.t==="path")return [(el.pts||[]).map(([x,y])=>vertexPoint(el,x,y))];
    const rings=vecShapeRings(el);
    if(rings.length)return rings;
    const b=vecElRawBBox(el);
    return b?[[[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]].map(p=>vertexPoint(el,...p))]:[];
  }
  function selectVectorRegion(layer,region){
    const source=layerNodes.get(layer.index);
    if(!source?.visible()||layer.locked){clearVectorSelection();setSendStatus("请先解锁并显示 SVG 图层");return;}
    const inv=source.getTransform().copy().invert();
    const boundary=downsample(selectionRing(region),600).map(([x,y])=>{
      const p=inv.point({x,y});return [p.x,p.y];
    });
    const xs=boundary.map(p=>p[0]),ys=boundary.map(p=>p[1]);
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    const overlaps=el=>{
      const box=vecElBBox(el);
      if(!box||el.alpha===0)return false;
      const rings=objectContours(el);
      for(const ring of rings){
        for(let i=0;i<ring.length;i++){
          const a=ring[i],b=ring[(i+1)%ring.length];
          if(a[0]>=left&&a[0]<=right&&a[1]>=top&&a[1]<=bottom&&vecPointInRings(a,[boundary]))return true;
          if((el.t==="path"&&i===ring.length-1)||Math.max(a[0],b[0])<left||Math.min(a[0],b[0])>right||
             Math.max(a[1],b[1])<top||Math.min(a[1],b[1])>bottom)continue;
          if(boundary.some((p,j)=>vecSegHit(a,b,p,boundary[(j+1)%boundary.length])))return true;
        }
      }
      return el.t!=="path"&&vecHitElement(el,...boundary[0]);
    };
    const ids=region.additive&&vecSel?.layerIndex===layer.index?vecSelectedElements().map(it=>it.el.id):[];
    for(const el of vecModelFor(layer).elements)if(overlaps(el))ids.push(el.id);
    setObjectIds(layer,ids);
    const hits=vecSelectedElements();
    setSendStatus(hits.length?"选中 "+hits.length+" 个 SVG 元素"+(canTransformObjects(hits)?"":" · 打组后可一起变换"):"没有选中 SVG 元素");
  }
  let groupBusy=false;
  async function changeObjectGroup(ungroup){
    const items=vecSelectedElements(),layer=items[0]?.layer;
    if(groupBusy||!layer||items.length<2||!!objectGroup(items)!==ungroup)return;
    if(layer.locked||layer.effects?.original||!layerShown(layer)){setSendStatus("请先解锁、显示图层并解除智能对象保护");return;}
    const ids=items.map(it=>it.el.id),doc=activeDocId,scope=sessionHash;
    groupBusy=true; ++refreshId;refreshing=false;
    try{
      if(standalone){
        pushLocalEdit();
        const groupId=ungroup?null:"g-"+Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
        for(const {el} of items)if(ungroup)delete el.groupId;else el.groupId=groupId;
        layer.svg=vectorSvgText(vecModelFor(layer));layer.draft=true;markUnsaved(layer.index);
      }else{
        await callTool("transform_vector_elements",{index:layer.index,elementIds:ids,operation:ungroup?"ungroup":"group"});
        if(doc!==activeDocId||scope!==sessionHash)return;
        await refresh();
      }
      if(doc===activeDocId&&scope===sessionHash&&tool==="pick"&&vecSel?.layerIndex===layer.index){
        groupBusy=false;
        setObjectIds(findLayer(layer.index),ids);
        setSendStatus(ungroup?"已取消编组，可单独选择元素":"已将 "+ids.length+" 个元素打组 · 拖动移动，四角缩放，顶部旋转");
      }
    }catch(e){setSendStatus("编组操作失败，"+e.message);}
    finally{groupBusy=false;}
  }

  function clearVectorSelection(silent) {
    vecSel = null;
    vecMultiIds = [];
    vecDrag = null;
    vecVertexTarget = null;
    if (vecTransform) { vecTransform.destroy(); vecTransform = null; }
    if (vecSelNode) { vecSelNode.destroy(); vecSelNode = vecBoxNode = null; }
    for (const n of vecVertexNodes) n.destroy();
    vecVertexNodes = [];
    if (uiLayer) uiLayer.batchDraw();
    $("vec-bar").hidden = true; $("vec-bool-bar").hidden=true;
    if (!silent) updateVecInfo();
  }

  function updateVecInfo() {
    const el = $("sel-info");
    if (!el) return;
    const hits = vecSelectedElements();
    if (!hits.length) {
      $("vec-bar").hidden = true;
      $("vec-bool-bar").hidden=true;
      if(tool==="pick"&&!selection)el.textContent="位图拖出选区 · SVG 点选或框选 · Shift 多选";
      else if (!selection) el.textContent = "未选择区域";
      return;
    }
    const hit = hits[0], el2 = hit.el, b = hit.bbox;
    const label = el2.t === "text" ? `文字「${String(el2.props?.text || "").slice(0, 12)}」` : el2.t === "polygon" && el2.pts?.length === 3 ? "三角形" : el2.t;
    const grouped=objectGroup(hits);
    el.textContent=hits.length===1 ? "已选中 "+el2.id+" · "+label+" · "+Math.round(b?.width||0)+"×"+Math.round(b?.height||0) :
      grouped ? "组 · "+hits.length+" 个元素 · 拖动移动，顶部旋转，四角缩放" : "已选中 "+hits.length+" 个元素 · 打组后一起变换";
    syncVecBar(hits.length===1?hit:null);
    const bar=$("vec-bool-bar");
    bar.hidden=tool!=="pick"||hits.length<2;
    bar.classList.toggle("multi",hits.length>1);
    $("vec-group").hidden=!!grouped;
    $("vec-ungroup").hidden=!grouped;
    $("vec-bool-label").textContent=(grouped?"组 · ":"已选 ")+hits.length+" 个元素";
    for(const btn of bar.querySelectorAll("[data-vec-bool],.cb-hint"))btn.hidden=!!grouped;
  }

  /** 选中矢量图形后，顶部属性条显示并同步该元素的填充 / 边框 / 透明度。 */
  function vecColorHex(v, fallback) {
    if (typeof v !== "string" || v === "none" || v === "transparent") return fallback;
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + v.slice(1).split("").map(c => c + c).join("");
    return fallback;
  }
  function syncVecBar(hit) {
    const bar = $("vec-bar");
    if (!bar) return;
    if (!hit || tool !== "pick") { bar.hidden = true; return; }
    bar.hidden = false;
    const e = hit.el;
    $("vec-bar-title").textContent = `选中 ${e.id} · ${e.t === "text" ? "文字" : e.t}`;
    const fill = e.fill && e.fill !== "none" && e.fill !== "transparent" ? e.fill : null;
    const stroke = e.stroke && e.stroke !== "none" && e.stroke !== "transparent" ? e.stroke : null;
    $("vec-fill-on").checked = !!fill || !!e.grad || e.t==="gradient";
    $("vec-fill").value = vecColorHex(fill, "#111111");
    $("vec-stroke-on").checked = !!stroke;
    $("vec-stroke").value = vecColorHex(stroke, "#000000");
    $("vec-stroke-w").value = String(Math.round(Number(e.sw ?? e.width ?? 2)) || 2);
    const alpha = Number.isFinite(e.alpha) ? Math.max(0.05, Math.min(1, e.alpha)) : 1;
    $("vec-opacity").value = String(Math.round(alpha * 100));
    $("vec-opacity-v").textContent = String(Math.round(alpha * 100));
  }

  /** 属性条改动 → 独立预览改内存模型；宿主模式走 update_vector_element 只改这一个元素。 */
  async function applyVecElementStyle(control) {
    const hit = vecSelectedTarget();
    if (!hit) return;
    const e = hit.el;
    const changeFill=control==="vec-fill"||control==="vec-fill-on";
    if(control==="vec-fill") $("vec-fill-on").checked=true;
    const fill = $("vec-fill-on").checked ? $("vec-fill").value : "none";
    const stroke = $("vec-stroke-on").checked ? $("vec-stroke").value : "none";
    const sw = Math.max(0, Number($("vec-stroke-w").value) || 0);
    const opacity = Math.max(0.05, Math.min(1, Number($("vec-opacity").value) / 100));
    if (standalone) {
      if (changeFill) {
        if(fillable(e) || e.t==="text")setSolidFill(e,fill);
      } else if (control==="vec-opacity") e.alpha=opacity;
      else {
        e.stroke = stroke === "none" ? null : stroke;
        if (e.t === "path") e.width = sw || 2; else e.sw = sw;
      }
      rerenderLayerNode(hit.layer.index);
      drawVecSelection();
      updateVecInfo();
      hit.layer.svg = vectorSvgText(vecModelFor(hit.layer));
      hit.layer.draft = true;
      markUnsaved(hit.layer.index);
      setSendStatus(`已修改 ${e.id} 的填充 / 边框（独立预览不写盘）`);
      return;
    }
    try {
      const r = await callTool("update_vector_element", {
        index: hit.layer.index, elementId: e.id,
        ...(changeFill ? {fill} : control==="vec-opacity" ? {opacity} : {stroke,strokeWidth:sw}),
      });
      if (r?.structuredContent?.vectorEdit) {
        vecModels.delete(hit.layer.index);
        await refresh();
        selectVectorElement(hit.layer.index, e.id);
        setSendStatus(`已修改 ${e.id} 的填充 / 边框（草稿 · Ctrl+S 落盘）`);
      }
    } catch (err) { setSendStatus(`修改图形失败：${err.message}`); }
  }

  /** 只重画某一层（矢量层按模型重拼 canvas；位图或找不到节点时整页重画兜底）。 */
  function rerenderLayerNode(index) {
    const layer = findLayer(index);
    const node = layerNodes.get(index);
    if (!layer || !node || layer.format !== "svg") { renderLayers().catch(() => {}); return; }
    try {
      node.maskSource=vectorCanvasFor(layer);
      node.image(maskImage(layer,node.maskSource));
      applyLayerVisual(node,layer);
      node.getLayer()?.batchDraw();
    } catch { renderLayers().catch(() => {}); }
  }

  async function moveSelectedElement(dx, dy) {
    const hits = vecSelectedElements();
    if(!canTransformObjects(hits)){setSendStatus("请先将选中的多个元素打组");return;}
    const ids = hits.map((h) => h.el.id), layer = hits[0].layer;
    if (standalone) {
      pushLocalEdit();
      for (const h of hits) { h.el.tx = round1((Number(h.el.tx) || 0) + dx); h.el.ty = round1((Number(h.el.ty) || 0) + dy); }
      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);
      rerenderLayerNode(layer.index); drawVecSelection(); updateVecInfo();
      setSendStatus(`已移动 ${ids.join(",")}（独立预览不写盘）`);
      return;
    }
    try {
      const r = await callTool("transform_vector_elements", { index: layer.index, elementIds: ids, dx, dy });
      if (r?.structuredContent?.vectorEdit) {
        vecModels.delete(layer.index); await refresh();
        if (vecSel?.layerIndex===layer.index) {drawVecSelection();updateVecInfo();}
        setSendStatus(`已移动 ${ids.join(",")}（草稿 · Ctrl+S 落盘）`);
      }
    } catch (e) { rerenderLayerNode(layer.index);drawVecSelection();setSendStatus(`移动元素失败：${e.message}`); }
  }

  async function deleteSelectedElement() {
    const hits = vecSelectedElements();
    if (!hits.length) { setSendStatus("先用箭头（A）点选一个图形"); return; }
    const ids = hits.map((h) => h.el.id), layer = hits[0].layer;
    if (standalone) {
      const model = vecModelFor(layer);
      model.elements = model.elements.filter((e) => !ids.includes(e.id));
      clearVectorSelection(true);
      layer.svg = vectorSvgText(model); layer.draft = true; markUnsaved(layer.index);
      rerenderLayerNode(hitLayerIndex(layer));
      setSendStatus(`已删除 ${ids.join(",")}（独立预览不写盘）`);
      return;
    }
    try {
      const r = await callTool("delete_vector_elements", { index: layer.index, elementIds: ids });
      clearVectorSelection(true);
      await refresh();
      setSendStatus(r?.structuredContent?.vectorEdit ? `已删除 ${ids.join(",")}（草稿 · Ctrl+S 落盘）` : "已删除选中元素");
    } catch (e) { setSendStatus(`删除元素失败：${e.message}`); }
  }
  function hitLayerIndex(layer) { return layer?.index; }

  /** 多图形布尔：合并 / 减去 / 交叉 / 异或，结果作为一个可继续编辑的多边形写回同层。 */
  async function applyVecBoolean(op) {
    const hits = vecSelectedElements();
    if (hits.length < 2) { setSendStatus("按住 Shift 再选中至少一个图形，才能做布尔运算"); return; }
    const layer = hits[0].layer, ids = hits.map((h) => h.el.id);
    try {
      const specs = vecBooleanCombine(hits.map((h) => h.el), op);
      if (standalone) {
        const model = vecModelFor(layer);
        model.elements = model.elements.filter((e) => !ids.includes(e.id));
        const added = specs.map((s) => pushVectorElement(model, s).id);
        layer.svg = vectorSvgText(model); layer.draft = true; markUnsaved(layer.index);
        clearVectorSelection(true);
        rerenderLayerNode(layer.index);
        selectVectorElement(layer.index, added[0]);
        setSendStatus(`已布尔运算（${BOOL_VEC_LABELS[op]}）：${ids.join(",")} → ${added.join(",")}（独立预览不写盘）`);
        return;
      }
      const r = await callTool("boolean_vector_elements", { index: layer.index, elementIds: ids, operation: op });
      if (r?.structuredContent?.vectorEdit) {
        const edit = r.structuredContent.vectorEdit;
        vecModels.delete(layer.index); await refresh();
        const first = edit.added?.[0]?.elementId;
        if (first) selectVectorElement(layer.index, first);
        setSendStatus(`已布尔运算（${BOOL_VEC_LABELS[op]}）：${ids.join(",")} → ${(edit.added || []).map((a) => a.elementId).join(",")}（草稿 · Ctrl+S 落盘）`);
      }
    } catch (e) { setSendStatus(`布尔运算失败：${e.message}`); }
  }
  const BOOL_VEC_LABELS = { union: "合并", subtract: "减去", intersect: "交叉", xor: "异或" };

  function paintTargetLayer() {
    const layers = docLayers();
    if (!layers.length) return null;
    if (selectedIndex != null) {
      const picked = findLayer(selectedIndex);
      if (picked && picked.visible && !picked.locked) return picked;
      if(tool==="eraser"||tool==="fill"||tool==="gradient")return null;
    }
    const usable = layers.filter((l) => !l.effects?.stackAdjustment && l.visible && !l.locked);
    return usable.length ? usable[usable.length - 1] : null;
  }

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  const cleanSources=new WeakMap();
  async function readBrushBase(index,stamp){
    const scope=sessionHash,chunks=[];
    let offset=0;
    do{
      const r=await rpcTool("read_bitmap_chunk",{sessionHash:scope,index,stamp,offset,brushBase:true});
      chunks.push(r.structuredContent.data);
      offset=r.structuredContent.next;
    }while(offset!=null);
    return chunks.join("");
  }
  let paintEpoch=0;
  async function preparePaint() {
    if (maskTarget || !EDIT_TOOLS.includes(tool)) return;
    const layer = paintTargetLayer();
    if(tool==="eraser"&&!layer){teardownPaint();setSendStatus("请先选择可见且未锁定的内容图层");return;}
    if (layer?.effects?.stackAdjustment) { teardownPaint();setSendStatus("请点调整图层左侧蒙版涂抹，或选择内容图层绘制");return; }
    if (layer?.effects?.original) { teardownPaint();setSendStatus("智能对象保留原件，请使用替换内容或解除保护后落笔");return; }
    if (!layer) {
      teardownPaint();
      if (tool === "text") { $("text-bar").hidden = false; $("tb-font-state").textContent = "无可落笔图层"; }
      else {
        $("paint-bar").hidden = false;
        $("pb-title").textContent = `${PAINT_LABELS[tool]} · 无可落笔图层`;
        $("pb-layer").textContent = "—";
      }
      setSendStatus("当前标签页没有可落笔的图层：先新建一个图层，或选中一个可见且未锁定的图层");
      return;
    }
    const cur = paint.session;
    if (cur && cur.index === layer.index && layerNodes.has(layer.index)) {
      rebindPaintNode();
      renderPaintView();
      if (tool === "text") { $("text-bar").hidden = false; syncTextInputs(); }
      else updatePaintBar();
      return;
    }
    if (cur) teardownPaint();
    const epoch=++paintEpoch;
    const w = layer.width || Math.round(canvasSize.w) || 512;
    const h = layer.height || Math.round(canvasSize.h) || 512;
    const base = makeCanvas(w, h), stroke = makeCanvas(w, h), view = makeCanvas(w, h);
    const isVec = layer.format === "svg";
    if (isVec) {
      const m = vecModelFor(layer);
      m.w = base.width;
      m.h = base.height;
      drawVectorModel(base.getContext("2d"), m);
    } else if (layer.src) {
      try {
        const node=layerNodes.get(layer.index);
        const img=node?.maskSource||await loadImage(layer.src);
        if(layer!==findLayer(layer.index)||paintTargetLayer()?.index!==layer.index)return;
        base.getContext("2d").drawImage(img,0,0,base.width,base.height);
      } catch {setSendStatus("图层像素还未加载，请稍后重试");return;}
    }
    let clean=cleanSources.get(layer)||null;
    if(!isVec&&!clean&&layer.effects?.brushBase){
      setSendStatus("正在读取笔迹下的底图…");
      const img=await loadImage("data:image/png;base64,"+await readBrushBase(layer.index,layer.effects.brushBase.asset));
      clean=makeCanvas(w,h);
      clean.getContext("2d").drawImage(img,0,0);
      cleanSources.set(layer,clean);
    }
    if(epoch!==paintEpoch||maskTarget||!EDIT_TOOLS.includes(tool))return;
    if(layer!==findLayer(layer.index))return preparePaint();
    paint.session = {
      clean,cleanDirty:!!clean&&!layer.effects?.brushBase,
      index: layer.index, name: layer.name, vector: isVec,
      w: base.width, h: base.height,
      base, stroke, view, node: null,
      drawing: null, touched: false, committed: false,
      curOp: "union", curAlpha: 1, curBlur: 0,
      strokeColor: paint.fg, brushSize: paint.brush.size,
      brushAlpha: Math.max(0.05, paint.brush.alpha / 100),
    };
    rebindPaintNode();
    // 新会话的 view 还是空白画布；必须先把 base（含已有矢量图形）合成过去，
    // 否则重新选中图层再进入图形工具时，节点会显示空白，看起来像图形全丢了。
    renderPaintView();
    if (tool === "text") { $("text-bar").hidden = false; syncTextInputs(); }
    else updatePaintBar();
    setSendStatus(tool === "text"
      ? `${isVec ? "矢量文字" : "文字"}落笔目标：图层「${layer.name}」${base.width}×${base.height}${layerTransformNote(layer)}`
      : `落笔目标：图层「${layer.name}」${base.width}×${base.height}${isVec ? "（矢量 SVG：几何存成元素，Ctrl+S 落 .svg）" : ""}`);
  }

  /** 文字画在图层像素空间，图层被旋转/缩放时字会跟着变——提前说一声，免得以为是 bug。 */
  function layerTransformNote(layer) {
    const bits = [];
    const rot = Number(layer?.rotation) || 0;
    const sx = Number(layer?.scaleX) || 1, sy = Number(layer?.scaleY) || 1;
    if (Math.abs(rot) > 0.01) bits.push(`旋转 ${Math.abs(rot % 1) > 0.01 ? rot.toFixed(1) : Math.round(rot)}°`);
    if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) bits.push(`缩放 ${Math.round(sx * 100)}%`);
    return bits.length ? `（该图层已${bits.join("、")}，文字会跟着图层一起变）` : "";
  }

  /**
   * 让画布节点直接显示本地 canvas。
   * 落笔期间必须关掉 Konva 滤镜缓存：缓存是「按需重算」的，每笔都 cache 一次太贵，
   * 而且滤镜会把中间态算成上一帧的结果，看上去像没画上。
   */
  function rebindPaintNode() {
    const s = paint.session;
    if (!s) return;
    const node = layerNodes.get(s.index);
    if (!node) { s.node = null; return; }
    node.filters([]);
    node.clearCache();
    const l=findLayer(s.index);
    node.image(maskImage(l,s.view));
    if(l?.effects||l?.adjustments) applyLayerVisual(node,l);
    s.node = node;
    node.getLayer()?.batchDraw();
  }

  function teardownPaint(leavingDocument=false) {
    const s = paint.session;
    // 切工具 / 切标签页前先把没落笔的文字写回，避免白打一遍字
    if (s && text.items.length) bakeTexts({ reason: "teardown" });
    $("text-bar").hidden = true;
    $("paint-bar").hidden = true;
    text.items = [];
    text.sel = null;
    text.drag = null;
    text.group?.destroyChildren();
    uiLayer?.batchDraw();
    if (!s) return;
    paint.session = null;
    if(leavingDocument)return;
    const layer = findLayer(s.index);
    const node = layerNodes.get(s.index);
    if (!layer || !node) return;
    // 立即显示已提交的底图，避免异步解码旧图覆盖新画笔会话。
    node.maskSource=layer.format==="svg"?vectorCanvasFor(layer):s.base;
    node.image(maskImage(layer,node.maskSource));
    applyLayerVisual(node,layer);
    node.getLayer()?.batchDraw();
  }

  /**
   * 把当前这一笔按布尔运算叠到目标画布上。
   * 注意：绝不先 clear —— base 自己就是目标，清空后 drawImage(base) 拿到的是空画布，
   * 会把图层已有像素整层抹掉（最容易写错、而且「看起来像正常」的那个 bug）。
   */
  function blendStroke(ctx, s) {
    if (!s.touched) return;
    ctx.save();
    // 每笔独立建立裁剪路径，restore 后不在底图或预览上保留裁剪状态。
    if((tool==="brush"||tool==="eraser")&&!s.vector&&selection?.closed&&s.node&&
        (selection.layerIndex==null||selection.layerIndex===s.index)){
      const inverse=s.node.getTransform().copy().invert();
      ctx.beginPath();
      selectionRing(selection).forEach(([x,y],i)=>{
        const p=inverse.point({x,y});
        if(i===0)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y);
      });
      ctx.closePath();ctx.clip("evenodd");ctx.beginPath();
    }
    if(s.curOp==="restore"&&s.clean){
      // 先减掉擦除范围内的原像素，再加回同等覆盖率的底图，保留半透明边缘。
      const patch=s.patch??=makeCanvas(s.w,s.h),c=patch.getContext("2d");
      c.globalCompositeOperation="copy";c.drawImage(s.clean,0,0);
      c.globalCompositeOperation="destination-in";c.drawImage(s.stroke,0,0);
      ctx.globalCompositeOperation="destination-out";ctx.drawImage(s.stroke,0,0);
      ctx.globalCompositeOperation="lighter";ctx.drawImage(patch,0,0);
      ctx.restore();return;
    }
    ctx.globalAlpha = s.curAlpha;
    ctx.globalCompositeOperation = BOOL_GCO[s.curOp] || "source-over";
    if (s.curBlur > 0 && "filter" in ctx) ctx.filter = `blur(${s.curBlur.toFixed(2)}px)`;
    ctx.drawImage(s.stroke, 0, 0);
    ctx.restore();
  }

  /** 预览 = 底图 + 这一笔；view 是独立画布，清空是安全的。 */
  function renderPaintView() {
    const s = paint.session;
    if (!s) return;
    const ctx = s.view.getContext("2d");
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, s.w, s.h);
    ctx.drawImage(s.base, 0, 0);
    ctx.restore();
    blendStroke(ctx, s);
    const l=findLayer(s.index);
    if(s.node && (l?.effects||l?.adjustments)){s.node.image(maskImage(l,s.view));applyLayerVisual(s.node,l);}
    s.node?.getLayer()?.batchDraw();
  }

  function applyBitmapStroke(s,kind=tool){
    if(kind==="brush"&&!s.clean){
      s.clean=makeCanvas(s.w,s.h);
      s.clean.getContext("2d").drawImage(s.base,0,0);
      s.cleanDirty=findLayer(s.index)?.mime==="image/png"?"capture":true;
    }else if(s.clean&&kind!=="brush"&&s.curOp!=="restore"){
      // 后续文字、图形、填充以及主动擦透明同样作用到底图，不会被还原笔迹操作覆盖。
      blendStroke(s.clean.getContext("2d"),s);
      s.cleanDirty=true;
    }
    const layer=findLayer(s.index);
    if(s.clean&&layer)cleanSources.set(layer,s.clean);
    blendStroke(s.base.getContext("2d"),s);
  }
  async function writePaintPixels(s,dataUrl){
    const layer=findLayer(s.index);
    const args={index:s.index,dataUrl};
    if(s.clean)args.brushBase=s.cleanDirty==="capture"?"capture":s.cleanDirty?s.clean.toDataURL("image/png"):"keep";
    const serial=s.writeSerial=(s.writeSerial||0)+1;
    const r=await callTool("write_layer_pixels",args);
    const ref=r.structuredContent?.painted?.brushBase;
    if(ref&&serial===s.writeSerial&&layer===findLayer(s.index)){
      (layer.effects??={}).brushBase=ref;
      s.cleanDirty=false;
    }
    return r;
  }

  async function commitPaint() {
    const s = paint.session;
    if (!s) return null;
    if (s.vector) return commitVectorPaint();
    const erasing=tool==="eraser";
    if (s.touched) {
      // 真正的落笔：把 stroke 合成进 base（此时才不可逆）
      applyBitmapStroke(s);
      s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
      s.touched = false;
      s.curAlpha = 1;
      s.curBlur = 0;
      s.committed = true;
      renderPaintView();
    }
    const dataUrl = s.base.toDataURL("image/png");
    const layer = findLayer(s.index);
    if (layer) layer.src = dataUrl;
    if(s.node)s.node.maskSource=s.base;
    if (standalone) {
      setSendStatus(`已落笔到「${s.name}」（独立预览不写盘，导出时才算数）`);
      return;
    }
    try {
      const r = await writePaintPixels(s,dataUrl);
      const done = r?.structuredContent?.painted||r?.painted;
      setSendStatus(`${erasing?"已擦除":"已落笔到"}「${s.name}」（${done?.width}×${done?.height}，笔触栈深 ${done?.depth ?? "?"}）`);
    } catch (e) {
      setSendStatus(`落笔失败：${e.message}`);
    }
  }

  /**
   * 矢量落笔：不发像素，发整份 SVG（几何 + 内嵌模型）。
   * 服务端把它当内存草稿存着——标签页出现 *，Ctrl+S 才变成磁盘上的 .svg。
   */
  async function commitVectorPaint() {
    const s = paint.session;
    if (!s) return null;
    const layer = findLayer(s.index);
    if (!layer) return null;
    const model = vecModelFor(layer);
    const svg = vectorSvgText(model);
    layer.svg = svg;
    layer.format = "svg";
    layer.draft = true;
    s.committed = true;
    markUnsaved(s.index);
    if (standalone) {
      setSendStatus(`已落笔到「${s.name}」（独立预览不写盘：${model.elements.length} 个矢量图形）`);
      return null;
    }
    try {
      const r = await callTool("write_layer_svg", { index: s.index, svg });
      const done = r?.structuredContent?.svgPainted||r?.svgPainted;
      setSendStatus(`已写入矢量层「${s.name}」：${model.elements.length} 个图形（${done?.width}×${done?.height}，内存草稿 · Ctrl+S 存成 .svg）`);
      return r;
    } catch (e) {
      setSendStatus(`矢量落笔失败：${e.message}`);
      return null;
    }
  }

  /** 指针 → 图层本地像素坐标（图层可能被旋转/缩放，必须用节点逆变换，不能只减偏移）。 */
  function paintLocalPoint() {
    const s = paint.session;
    if (!s || !stage) return null;
    const abs = stage.getPointerPosition();
    if (!abs) return null;
    if (!s.node) return toLocal(abs);
    const p = s.node.getAbsoluteTransform().copy().invert().point(abs);
    return [p.x, p.y];
  }

  function stampBrush(p, prev) {
    const s = paint.session;
    const ctx = s.stroke.getContext("2d");
    const size = Math.max(1, s.brushSize);
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = ctx.fillStyle = tool==="eraser"?"#000":s.strokeColor;
    if (prev) {
      ctx.lineWidth = size;
      ctx.beginPath();
      ctx.moveTo(prev[0], prev[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(p[0], p[1], size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    s.touched = true;
  }

  /** Shift 约束：矩形→正方形，椭圆→正圆，三角形→正方形外框，直线→45° 吸附。 */
  function shapeDragPoints(a, b, kind, shift) {
    let x2 = b[0], y2 = b[1];
    if (shift) {
      if (kind === "rect" || kind === "ellipse" || kind === "triangle") {
        const side = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
        x2 = a[0] + (b[0] >= a[0] ? side : -side);
        y2 = a[1] + (b[1] >= a[1] ? side : -side);
      } else if (kind === "line") {
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        x2 = a[0] + Math.cos(ang) * len; y2 = a[1] + Math.sin(ang) * len;
      }
    }
    return [x2, y2];
  }

  function trianglePts(x, y, w, h) {
    return [[round1(x + w / 2), round1(y)], [round1(x + w), round1(y + h)], [round1(x), round1(y + h)]];
  }

  function drawShape(a, b) {
    const s = paint.session;
    const ctx = s.stroke.getContext("2d");
    ctx.clearRect(0, 0, s.w, s.h);
    const cfg = paint.shape;
    const [ex, ey] = shapeDragPoints(a, b, cfg.kind, !!paint.shift);
    const x = Math.min(a[0], ex), y = Math.min(a[1], ey);
    const w = Math.abs(ex - a[0]), h = Math.abs(ey - a[1]);
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.beginPath();
    if (cfg.kind === "rect") ctx.rect(x, y, Math.max(w, 0.5), Math.max(h, 0.5));
    else if (cfg.kind === "ellipse") ctx.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
    else if (cfg.kind === "triangle") {
      const pts = trianglePts(x, y, w, h);
      ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); ctx.lineTo(pts[2][0], pts[2][1]); ctx.closePath();
    } else { ctx.moveTo(a[0], a[1]); ctx.lineTo(ex, ey); }
    if (cfg.kind === "line") {
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(1, cfg.width || 2);
      ctx.strokeStyle = paint.fg;
      ctx.stroke();
    } else {
      if (cfg.fill) { ctx.fillStyle = paint.fg; ctx.fill(); }
      if (cfg.stroke && cfg.width > 0) { ctx.lineWidth = cfg.width; ctx.strokeStyle = paint.bg; ctx.stroke(); }
    }
    ctx.restore();
    s.touched = w > 1 || h > 1;
  }

  /** 多边形逐点点击：点回起点（或 >=3 点后双击 / Enter）闭合落笔。 */
  function addPolygonVertex() {
    const s = paint.session;
    const p = paintLocalPoint();
    if (!s || !p) return;
    paint.polyPts = paint.polyPts || [];
    if (paint.polyPts.length >= 3 && Math.hypot(p[0] - paint.polyPts[0][0], p[1] - paint.polyPts[0][1]) <= 10) { finishPolygon(); return; }
    paint.polyPts.push([round1(p[0]), round1(p[1])]);
    drawPolygonPreview(p);
    renderPaintView();
    setSendStatus(`多边形第 ${paint.polyPts.length} 个点 · 点回起点 / 双击 / Enter 闭合 · Esc 取消`);
  }

  function finishPolygon() {
    const pts = paint.polyPts || [];
    if (pts.length < 3) { setSendStatus("多边形至少要 3 个顶点"); return; }
    const s = paint.session;
    const layer = findLayer(s?.index);
    const model = layer ? vecModelFor(layer) : null;
    if (!model) { setSendStatus("没有可落的矢量图层"); return; }
    const cfg = paint.shape;
    const fill = cfg.fill ? paint.fg : null, stroke = cfg.stroke && cfg.width > 0 ? paint.bg : null;
    pushVectorElement(model, { t: "polygon", pts: pts.map((p) => [...p]), fill, stroke, sw: cfg.width, alpha: 1 });
    paint.polyPts = [];
    s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
    s.touched = false;
    rerenderVectorSession();
    commitPaint().catch(() => {});
    setSendStatus(`已落多边形（${pts.length} 点）`);
  }

  /** 多边形：逐点点击，预览已落点与跟随鼠标的最后一段。 */
  function drawPolygonPreview(cursor) {
    const s = paint.session;
    if (!s) return;
    const ctx = s.stroke.getContext("2d");
    ctx.clearRect(0, 0, s.w, s.h);
    const pts = paint.polyPts || [];
    if (!pts.length) { s.touched = false; return; }
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (cursor) ctx.lineTo(cursor[0], cursor[1]);
    ctx.strokeStyle = paint.bg || paint.fg;
    ctx.lineWidth = Math.max(1, paint.shape.width || 2);
    ctx.lineJoin = "round";
    ctx.stroke();
    for (const p of pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 3, 0, Math.PI * 2); ctx.fillStyle = paint.fg; ctx.fill(); }
    if (pts.length >= 3) {
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], 6, 0, Math.PI * 2);
      ctx.strokeStyle = "#ffc94d"; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.restore();
    s.touched = pts.length >= 3;
  }


  function drawGradient(a, b) {
    const s = paint.session;
    const ctx = s.stroke.getContext("2d");
    ctx.clearRect(0, 0, s.w, s.h);
    const cfg = paint.gradient;
    ctx.save();
    // 选中图形时预览也只落在图形范围内，和松手后的结果一致
    const hit = s.vector ? vecSelectedTarget() : null;
    if (hit && fillable(hit.el)) {
      const box = vecElBBox(hit.el);
      if (box) { ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip(); }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    let grad;
    if (cfg.kind === "radial") {
      const r = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));
      grad = ctx.createRadialGradient(a[0], a[1], 0, a[0], a[1], r);
    } else {
      grad = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);
    }
    grad.addColorStop(0, paint.fg);
    grad.addColorStop(1, cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s.w, s.h);
    ctx.restore();
    s.touched = Math.hypot(b[0] - a[0], b[1] - a[1]) > 1;
    s.curOp = cfg.atop ? "atop" : "union";
  }

  /** 扫描线种子填充：只返回区域掩码，颜色在合成阶段由 stroke 图层提供，便于复用布尔运算。 */
  function floodMask(data, W, H, sx, sy, tolerance) {
    const tol = Math.max(0, Math.min(100, tolerance)) / 100 * 510;
    const at = (x, y) => (y * W + x) * 4;
    const si = at(sx, sy);
    const sr = data[si], sg = data[si + 1], sb = data[si + 2], sa = data[si + 3];
    const near = (i) => Math.abs(data[i] - sr) + Math.abs(data[i + 1] - sg) + Math.abs(data[i + 2] - sb) + Math.abs(data[i + 3] - sa) <= tol;
    const mask = new Uint8Array(W * H);
    if (!near(si)) return mask;
    const stack = [[sx, sy]];
    while (stack.length) {
      const [x0, y] = stack.pop();
      const row = y * W;
      let xl = x0;
      while (xl >= 0 && !mask[row + xl] && near((row + xl) * 4)) xl--;
      xl++;
      let xr = x0;
      while (xr < W && !mask[row + xr] && near((row + xr) * 4)) xr++;
      xr--;
      if (xl > xr) continue;
      for (let x = xl; x <= xr; x++) mask[row + x] = 1;
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= H) continue;
        const nrow = ny * W;
        let inSpan = false;
        for (let x = xl; x <= xr; x++) {
          const ok = !mask[nrow + x] && near((nrow + x) * 4);
          if (ok && !inSpan) { stack.push([x, ny]); inSpan = true; }
          else if (!ok) inSpan = false;
        }
      }
    }
    return mask;
  }

  function doFill(p) {
    const s = paint.session;
    const x = Math.round(p[0]), y = Math.round(p[1]);
    if (x < 0 || y < 0 || x >= s.w || y >= s.h) { setSendStatus("点在图层外面了"); return false; }
    const baseCtx = s.base.getContext("2d");
    const img = baseCtx.getImageData(0, 0, s.w, s.h);
    let mask;
    if (paint.fill.contiguous) {
      mask = floodMask(img.data, s.w, s.h, x, y, paint.fill.tol);
    } else {
      mask = new Uint8Array(s.w * s.h);
      const tol = Math.max(0, Math.min(100, paint.fill.tol)) / 100 * 510;
      const si = (y * s.w + x) * 4;
      for (let i = 0; i < mask.length; i++) {
        const o = i * 4;
        const d = Math.abs(img.data[o] - img.data[si]) + Math.abs(img.data[o + 1] - img.data[si + 1])
          + Math.abs(img.data[o + 2] - img.data[si + 2]) + Math.abs(img.data[o + 3] - img.data[si + 3]);
        if (d <= tol) mask[i] = 1;
      }
    }
    let count = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) count++;
    if (!count) { setSendStatus("容差内没有可填充的区域（试试调大容差）"); return false; }
    const paintImg = new ImageData(s.w, s.h);
    const [r, g, b] = hexToRgbTuple(paint.fg);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const o = i * 4;
      paintImg.data[o] = r; paintImg.data[o + 1] = g; paintImg.data[o + 2] = b; paintImg.data[o + 3] = 255;
    }
    const strokeCtx = s.stroke.getContext("2d");
    strokeCtx.clearRect(0, 0, s.w, s.h);
    strokeCtx.putImageData(paintImg, 0, 0);
    s.touched = true;
    s.curOp = paint.boolOp;
    s.curAlpha = 1;
    s.curBlur = 0;
    setSendStatus(`填充 ${count} 个像素（${BOOL_LABELS[paint.boolOp] || paint.boolOp}）`);
    commitPaint().catch(() => {});
    return true;
  }

  let maskTarget=null,maskDrawing=null,maskSaving=false,hoverPoint=null;
  function updateRing(){
    const ring=$("brush-ring"),host=$("stage-host");
    const active=(tool==="brush"||tool==="eraser") && !!hoverPoint && !!stage;
    host.classList.toggle("round-brush",active);
    ring.hidden=!active;
    if(!active)return;
    const node=layerNodes.get(maskTarget?.index??paint.session?.index??selectedIndex);
    const scale=node?.getAbsoluteScale()||stage.scale();
    const size=maskDrawing?.size??(tool==="eraser"?paint.eraser.size:paint.brush.size);
    Object.assign(ring.style,{left:hoverPoint.x+"px",top:hoverPoint.y+"px",
      width:Math.max(3,size*Math.abs(scale.x))+"px",height:Math.max(3,size*Math.abs(scale.y))+"px",
      transform:"translate(-50%,-50%) rotate("+(node?.getAbsoluteRotation()||0)+"deg)"});
  }
  $("stage-host").addEventListener("mousemove",e=>{
    hoverPoint={x:e.clientX,y:e.clientY};
    if(tool==="brush"||tool==="eraser")updateRing();
  });
  $("stage-host").addEventListener("mouseleave",()=>{hoverPoint=null;updateRing();});
  $("mask-mode").onchange=e=>{if(maskTarget)maskTarget.mode=e.target.value;};
  $("mask-invert").onclick=()=>studioRun(async()=>{
    const target=maskTarget;
    if(!target||maskDrawing||maskSaving)throw Error("请等待当前笔触保存");
    const {index,id}=target,fx=findLayer(index).effects;
    const mask=id?fx?.adjustments?.find(a=>a.id===id)?.mask:fx?.mask;
    const args=mask?{action:"invertMask"}:{action:"mask",color:"black"};
    const r=await callTool("layer_effects",{index,...(id?{id}:{}),...args});
    if(maskTarget!==target)return;
    applyState(r.structuredContent);
    target.mode=mask?.invert?"hide":"reveal";
    $("mask-mode").value=target.mode;
  });
  $("mask-done").onclick=()=>setTool(null);
  function beginMask(){
    if(maskSaving){setSendStatus("正在保存上一笔，请稍候");return;}
    const {index,mode,id}=maskTarget,l=findLayer(index),node=layerNodes.get(index);
    if(!node||(!node.maskSource&&!l?.effects?.stackAdjustment)||!l||l.locked||!layerShown(l)){setSendStatus("请先解锁并显示目标图层");return;}
    if(id&&!l.effects?.adjustments?.find(a=>a.id===id)?.enabled){setSendStatus("请先启用本层调整");return;}
    maskDrawing={index,mode,id,buffers:{},size:paint.brush.size,points:[]};
    moveMask();
  }
  function moveMask(){
    const d=maskDrawing,node=layerNodes.get(d.index);
    const p=vecLocalOf(node,stage.getPointerPosition())?.map(round1);
    if(!p)return;
    const last=d.points.at(-1);
    if(last && Math.hypot(p[0]-last[0],p[1]-last[1])<0.5)return;
    if(d.points.length>=8192){finishMask();return;}
    d.points.push(p);
    if(d.frame)return;
    d.frame=requestAnimationFrame(()=>{
      d.frame=null;
      if(maskDrawing!==d || layerNodes.get(d.index)!==node)return;
      const l=findLayer(d.index),owner=d.id?l.effects.adjustments.find(a=>a.id===d.id):l.effects;
      const mask=owner?.mask||{};
      const mode=mask.invert?(d.mode==="hide"?"reveal":"hide"):d.mode;
      const preview={...mask,enabled:true,strokes:[...(mask.strokes||[]),{...d,mode}]};
      if(l.effects?.stackAdjustment){
        node.toneMask=preview;
      }else if(d.id){
        const adjustments=l.effects.adjustments.map(a=>a.id===d.id?{...a,mask:preview}:a);
        applyLayerVisual(node,{...l,effects:{...l.effects,adjustments}});
      }else{
        node.updateCut?.(preview);
        node.image(maskImage({...l,effects:{mask:preview}},node.maskSource,d.buffers));
        applyLayerVisual(node,l);
      }
      node.getLayer()?.batchDraw();
    });
  }
  async function finishMask(){
    const d=maskDrawing,doc=activeDocId,hash=sessionHash;
    maskDrawing=null;
    if(!d?.points.length)return;
    maskSaving=true;
    try{
      const r=await callTool("layer_effects",{action:"paintMask",...(d.id?{id:d.id}:{}),index:d.index,mode:d.mode,size:d.size,points:d.points});
      if(doc===activeDocId && hash===sessionHash){
        applyState(r.structuredContent);
        setSendStatus("已保存蒙版笔触");
      }
    }catch(e){renderLayers();setSendStatus("蒙版未保存："+e.message);}
    finally{maskSaving=false;}
  }

  const fillable=el=>["rect","ellipse","polygon","gradient"].includes(el.t);
  function setSolidFill(el,color){
    if(el.t==="gradient"){
      el.t="rect";
      for(const k of ["from","to","kind","x1","y1","x2","y2","r"])delete el[k];
    }
    delete el.grad;
    el.fill=color;
  }
  function fillVectorAt(layer,p){
    const model=vecModelFor(layer), hit=vecSelectedTarget();
    if(hit && (hit.layer!==layer || !fillable(hit.el))){
      setSendStatus("请选中当前层的矩形、椭圆或多边形，或取消选择后点击空白处填充底色");
      return;
    }
    // 点击无填充图形的内部也能上色，孔洞仍使用偶奇规则。
    const el=hit?.el || model.elements.findLast(e=>fillable(e)&&e.alpha!==0&&vecHitElement({...e,fill:paint.fg},...p));
    if(el)setSolidFill(el,paint.fg);
    else model.elements.unshift({id:nextVecId(model),t:"rect",x:0,y:0,w:model.w,h:model.h,fill:paint.fg,alpha:1,tx:0,ty:0});
    rerenderVectorSession();
    drawVecSelection();
    updateVecInfo();
    commitPaint().catch(e=>setSendStatus("填充失败："+e.message));
  }

  function startStroke() {
    const s = paint.session;
    if (!s) { setSendStatus("图层还没准备好，稍等一下再落笔"); return; }
    if(tool==="eraser"){
      const target=paintTargetLayer();
      if(!target||target.index!==s.index||!s.node?.visible()||target.effects?.original||target.effects?.stackAdjustment){
        setSendStatus("请先选择可见且未锁定的内容图层");return;
      }
    }
    const p = paintLocalPoint();
    if (!p) return;
    if(s.vector && (tool==="fill"||tool==="gradient") && vecSelectedElements().length>1){
      setSendStatus("请先取消编组并选择一个对象，再编辑填充");return;
    }
    if (s.vector && tool === "fill") {
      s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
      s.touched = false;
      const layer=findLayer(s.index);
      if(!layer || layer.locked || !layerShown(layer) || layer.effects?.original)return;
      if(!vecSel && (p[0]<0 || p[1]<0 || p[0]>=s.w || p[1]>=s.h))return;
      fillVectorAt(layer,p);
      return;
    }
    if (s.vector && tool !== "gradient" && tool!=="eraser" && paint.boolOp !== "union") {
      setSendStatus(`矢量层只支持「合并」：${BOOL_LABELS[paint.boolOp]} 要作用在像素上，先把这一层转位图`);
      return;
    }
    s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
    s.touched = false;
    s.committed = false;
    if(tool==="eraser"&&!s.vector&&paint.eraser.mode==="brush"&&!s.clean){
      setSendStatus("此层没有可还原的画笔记录。要擦除位图本身，请选择「擦至透明」。");return;
    }
    s.curOp = tool==="eraser" ? (s.vector||paint.eraser.mode==="brush"?"restore":"subtract") : paint.boolOp;
    s.curAlpha = tool === "brush" ? Math.max(0.05, paint.brush.alpha / 100) : 1;
    s.curBlur = tool === "brush" && paint.brush.hardness < 100
      ? Math.max(0.4, (1 - paint.brush.hardness / 100) * paint.brush.size * 0.3)
      : 0;
    // 落笔期间改颜色/改粗细不该影响这一笔：开头就把参数记住（矢量元素直接引用这份快照）
    s.strokeColor = paint.fg;
    s.brushSize = tool==="eraser"?paint.eraser.size:paint.brush.size;
    s.brushAlpha = s.curAlpha;
    if (tool === "fill") { doFill(p); return; }
    s.drawing = { start: p, last: p, end: p, pts: [p] };
    if(tool==="eraser"&&s.vector){extendVectorEraser(s,p);return;}
    if (tool === "brush"||tool==="eraser") stampBrush(p, null);
    renderPaintView();
  }

  function moveStroke() {
    const s = paint.session;
    if (!s || !s.drawing) return;
    const p = paintLocalPoint();
    if (!p) return;
    s.drawing.end = p;
    if(tool==="eraser"&&s.vector){extendVectorEraser(s,p);return;}
    if (tool === "brush"||tool==="eraser") {
      stampBrush(p, s.drawing.last);
      const last = s.drawing.pts[s.drawing.pts.length - 1];
      // 1px 内不记点：SVG 路径点少一半，画出来没区别
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1) s.drawing.pts.push(p);
      s.drawing.last = p;
      renderPaintView();
      return;
    }
    if (tool === "shape") { drawShape(s.drawing.start, p); renderPaintView(); return; }
    if (tool === "gradient") { drawGradient(s.drawing.start, p); renderPaintView(); return; }
  }

  /** 把刚画完的这一笔转成矢量元素（矢量层专用）。 */
  function commitVectorStroke(d) {
    const s = paint.session;
    const layer = findLayer(s.index);
    if (!layer) return;
    const model = vecModelFor(layer);
    if (tool === "brush") {
      if (!d.pts.length) return;
      pushVectorElement(model, {
        t: "path", pts: d.pts.map((p) => [round1(p[0]), round1(p[1])]),
        stroke: s.strokeColor, width: s.brushSize, alpha: s.brushAlpha,
      });
    } else if (tool === "shape") {
      const el = shapeElement(d.start, d.end);
      if (!el) return;
      pushVectorElement(model, el);
    } else if (tool === "gradient") {
      const hit = vecSelectedTarget();
      if (hit && fillable(hit.el)) {
        if(hit.el.t==="gradient")setSolidFill(hit.el,paint.fg);
        // 选中图形：渐变作用于这个图形的填充，而不是新建一整层渐变
        const cfg = paint.gradient;
        hit.el.grad = {
          kind: cfg.kind === "radial" ? "radial" : "linear",
          x1: round1(d.start[0]), y1: round1(d.start[1]),
          x2: round1(d.end[0]), y2: round1(d.end[1]),
          r: round1(Math.max(1, Math.hypot(d.end[0] - d.start[0], d.end[1] - d.start[1]))),
          from: paint.fg,
          to: cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg,
        };
        delete hit.el.fill;
        drawVecSelection();
        updateVecInfo();
      } else {
        pushVectorElement(model, gradientElement(d.start, d.end));
      }
    } else {
      return;
    }
    s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
    s.touched = false;
    rerenderVectorSession();
    commitPaint().catch(() => {});
  }

  function shapeElement(a, b) {
    const cfg = paint.shape;
    const [ex, ey] = shapeDragPoints(a, b, cfg.kind, !!paint.shift);
    const x = Math.min(a[0], ex), y = Math.min(a[1], ey);
    const w = Math.abs(ex - a[0]), h = Math.abs(ey - a[1]);
    const fill = cfg.fill ? paint.fg : null;
    const stroke = cfg.stroke && cfg.width > 0 ? paint.bg : null;
    if (cfg.kind === "line") {
      if (Math.hypot(ex - a[0], ey - a[1]) < 1) return null;
      return { t: "line", x1: round1(a[0]), y1: round1(a[1]), x2: round1(ex), y2: round1(ey), stroke: paint.fg, sw: Math.max(1, cfg.width || 2), alpha: 1 };
    }
    if (w < 1 && h < 1) return null;
    if (cfg.kind === "ellipse") return { t: "ellipse", cx: round1(x + w / 2), cy: round1(y + h / 2), rx: round1(Math.max(0.5, w / 2)), ry: round1(Math.max(0.5, h / 2)), fill, stroke, sw: cfg.width, alpha: 1 };
    if (cfg.kind === "triangle") return { t: "polygon", pts: trianglePts(x, y, w, h), fill, stroke, sw: cfg.width, alpha: 1 };
    return { t: "rect", x: round1(x), y: round1(y), w: round1(Math.max(0.5, w)), h: round1(Math.max(0.5, h)), fill, stroke, sw: cfg.width, alpha: 1 };
  }

  function gradientElement(a, b) {
    const s = paint.session;
    const cfg = paint.gradient;
    const el = {
      t: "gradient", kind: cfg.kind === "radial" ? "radial" : "linear",
      x: 0, y: 0, w: s.w, h: s.h,
      x1: round1(a[0]), y1: round1(a[1]), x2: round1(b[0]), y2: round1(b[1]),
      from: paint.fg, to: cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg, alpha: 1,
    };
    if (el.kind === "radial") el.r = round1(Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])));
    return el;
  }

  function inkIntersects(pts,a,b,radius){
    for(let i=0;i<pts.length;i++){
      const p=pts[i],q=pts[i+1]||p;
      if(distToSeg(...p,...a,...b)<=radius||distToSeg(...a,...p,...q)<=radius||
         distToSeg(...b,...p,...q)<=radius||vecSegHit(a,b,p,q))return true;
    }
    return false;
  }

  function extendVectorEraser(s,p){
    const d=s.drawing;
    if(!d.ink){
      const model=vecModelFor(findLayer(s.index));
      d.ink=model.elements.filter(el=>el.t==="path"&&el.pts?.length).map(el=>{
        const center=vecElementCenter(el),rad=-(el.rot||0)*Math.PI/180;
        const cos=Math.cos(rad),sin=Math.sin(rad);
        return {el,local:([x,y])=>{
          const dx=x-(el.tx||0)-center.x,dy=y-(el.ty||0)-center.y;
          return [round1(center.x+dx*cos-dy*sin),round1(center.y+dx*sin+dy*cos)];
        }};
      });
      d.cuts=new Map();
    }
    for(const {el,local} of d.ink){
      const a=local(d.last),b=local(p);
      if(!inkIntersects(el.pts,a,b,(s.brushSize+(Number(el.width)||2))/2))continue;
      let cuts=d.cuts.get(el);
      if(!cuts){cuts=[];d.cuts.set(el,cuts);}
      const last=cuts.at(-1)?.pts.at(-1);
      if(!last||last[0]!==a[0]||last[1]!==a[1])cuts.push({size:s.brushSize,pts:[a]});
      if(a[0]!==b[0]||a[1]!==b[1])cuts.at(-1).pts.push(b);
      s.touched=true;
    }
    d.last=p;
    if(!s.touched||d.frame)return;
    d.frame=requestAnimationFrame(()=>{
      d.frame=null;
      if(paint.session!==s||s.drawing!==d)return;
      const ctx=s.view.getContext("2d"),layer=findLayer(s.index);
      ctx.clearRect(0,0,s.w,s.h);
      for(const el of vecModelFor(layer).elements){
        const pending=d.cuts.get(el);
        drawVectorElement(ctx,pending?{...el,cuts:[...(el.cuts||[]),...pending]}:el);
      }
      if(s.node){
        s.node.image(maskImage(layer,s.view));applyLayerVisual(s.node,layer);
        s.node.getLayer()?.batchDraw();
      }
    });
  }
  function finishVectorEraser(s,d){
    if(d.frame)cancelAnimationFrame(d.frame);
    for(const [el,cuts] of d.cuts)(el.cuts??=[]).push(...cuts);
    s.touched=false;
    rerenderVectorSession();
    commitVectorPaint().catch(e=>setSendStatus(e.message));
  }

  function endStroke() {
    const s = paint.session;
    if (!s || !s.drawing) return;
    const d = s.drawing;
    s.drawing = null;
    if (!s.touched) { renderPaintView(); if(tool==="eraser"&&s.vector)setSendStatus("未碰到画笔笔迹，其他 SVG 对象已保留");return; }
    if(s.vector&&tool==="eraser"){finishVectorEraser(s,d);return;}
    if (s.vector) { commitVectorStroke(d); return; }
    commitPaint().catch(() => {});
  }

  async function undoPaint() {
    if (standalone) { setSendStatus("独立预览没有笔触栈；重新进入工具会从磁盘像素重建"); return; }
    try {
      const r = await callTool("undo_layer_paint", {});
      const res = r?.structuredContent?.paintUndo||r?.paintUndo;
      if (!res?.restored) { setSendStatus("没有可回退的笔触"); return; }
      setSendStatus(`已回退图层 index=${res.index} 的上一笔（剩余栈深 ${res.depth}）`);
      // 先卸载旧笔迹会话，避免覆盖撤销后的图层。
      teardownPaint();await refresh();
      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === "text") enterText(); }
    } catch (e) { setSendStatus(`回退失败：${e.message}`); }
  }

  // ---- 落笔工具条 ----
  function updatePaintBar() {
    const bar = $("paint-bar");
    const on = PAINT_TOOLS.includes(tool);
    bar.classList.toggle("masking",!!maskTarget);
    bar.hidden = !on;
    if (!on) return;
    $("pb-title").textContent = PAINT_LABELS[tool] || "落笔";
    for (const group of bar.querySelectorAll(".pb-group")) {
      const key = group.dataset.for;
      group.hidden = maskTarget ? !["mask","brush"].includes(key) : !(key === tool || (key === "boolean" && tool !== "gradient" && tool!=="eraser"));
    }
    const s = paint.session;
    $("pb-layer").textContent = s ? `${s.name} · ${s.w}×${s.h}` : "未选中图层";
    $("pb-undo").disabled = !!standalone;
    // SVG 按对象填色，不使用像素容差或位图布尔运算。
    const vec = !!s?.vector;
    $("pb-title").textContent = `${PAINT_LABELS[tool] || "落笔"}${vec ? " · 矢量" : ""}`;
    $("pb-raster").hidden = !vec || tool==="eraser";
    $("pb-eraser-mode").hidden=vec;
    if(tool==="fill"&&vec){
      for(const group of bar.querySelectorAll('[data-for="fill"],[data-for="boolean"]'))group.hidden=true;
      $("pb-title").textContent=vecSel?"填充所选图形":"点击图形填色 · 空白处添加底色";
    }
    if(tool==="eraser"&&vec)$("pb-title").textContent="橡皮擦 · 仅擦笔迹";
    if(tool==="eraser"&&!vec)$("pb-title").textContent="橡皮擦 · 位图";
    if(maskTarget){
      $("pb-title").textContent=maskTarget.id?"本层调整蒙版":"蒙版画笔";
      $("pb-layer").textContent=findLayer(maskTarget.index).name;
    }
  }

  function syncPaintInputs() {
    $("pb-eraser-size").value=String(paint.eraser.size);
    $("pb-eraser-mode").value=paint.eraser.mode;
    $("pb-brush-size").value = String(paint.brush.size);
    $("pb-brush-hard").value = String(paint.brush.hardness);
    $("pb-brush-hard-v").textContent = String(paint.brush.hardness);
    $("pb-brush-alpha").value = String(paint.brush.alpha);
    $("pb-brush-alpha-v").textContent = String(paint.brush.alpha);
    $("pb-stroke-w").value = String(paint.shape.width);
    $("pb-fill-on").setAttribute("aria-pressed", String(paint.shape.fill));
    $("pb-stroke-on").setAttribute("aria-pressed", String(paint.shape.stroke));
    $("pb-tol").value = String(paint.fill.tol);
    $("pb-tol-v").textContent = String(paint.fill.tol);
    $("pb-contiguous").checked = paint.fill.contiguous;
    $("pb-grad-alpha").checked = paint.gradient.toAlpha;
    $("pb-grad-atop").checked = paint.gradient.atop;
    $("pb-bool").value = paint.boolOp;
    for (const b of document.querySelectorAll("[data-shape]")) b.setAttribute("aria-pressed", String(b.dataset.shape === paint.shape.kind));
    for (const b of document.querySelectorAll("[data-grad]")) b.setAttribute("aria-pressed", String(b.dataset.grad === paint.gradient.kind));
  }

  // ================= 文字：字体库 + 可编辑文字框 =================
  // 与画笔同一条落笔路径：先在本地 canvas 上排版渲染，落笔时整层 PNG 写回（write_layer_pixels），
  // 服务端看到的始终是真实像素。字体分两层：
  //   · 系统字体（免联网，跨平台保留字族名，缺字由系统回退）
  //   · 开源字体（SIL OFL 1.1，可商用；按需从 CDN 取 woff2，失败自动回退系统字体并在工具条上提示）
  const FONT_CDN = "https://cdn.jsdelivr.net/npm/";
  const FONT_SAMPLE = "Aa文字设计字体库0123";
  const FONT_LIBRARY = [
    { id: "sans", label: "系统黑体", kind: "system", license: "系统内置", weights: [400, 700],
      family: '-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC","WenQuanYi Micro Hei",sans-serif' },
    { id: "serif", label: "系统宋体", kind: "system", license: "系统内置", weights: [400, 700],
      family: '"Songti SC","STSong","SimSun","Noto Serif CJK SC","Source Han Serif SC",Georgia,serif' },
    { id: "kai", label: "系统楷体", kind: "system", license: "系统内置", weights: [400],
      family: '"Kaiti SC","STKaiti","KaiTi","AR PL UKai CN","Noto Serif CJK SC",serif' },
    { id: "yuanti", label: "系统圆体", kind: "system", license: "系统内置", weights: [400],
      family: '"Yuanti SC","YouYuan","PingFang SC","Microsoft YaHei",sans-serif' },
    { id: "mono", label: "系统等宽", kind: "system", license: "系统内置", weights: [400, 700],
      family: 'ui-monospace,Menlo,Consolas,"DejaVu Sans Mono","Noto Sans Mono CJK SC",monospace' },
    { id: "noto-sans-sc", label: "思源黑体 Noto Sans SC", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/noto-sans-sc@5", family: '"Noto Sans SC"', weights: [400, 700] },
    { id: "noto-serif-sc", label: "思源宋体 Noto Serif SC", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/noto-serif-sc@5", family: '"Noto Serif SC"', weights: [400, 700] },
    { id: "lxgw-wenkai", label: "霞鹜文楷 LXGW WenKai", kind: "web", license: "SIL OFL 1.1",
      pkg: "lxgw-wenkai-webfont@1.7.0", family: '"LXGW WenKai"', weights: [400, 700],
      css: ["lxgwwenkai-regular.css", "lxgwwenkai-bold.css"] },
    { id: "zcool-kuaile", label: "站酷快乐体 ZCOOL KuaiLe", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/zcool-kuaile@5", family: '"ZCOOL KuaiLe"', weights: [400] },
    { id: "zcool-xiaowei", label: "站酷小薇 ZCOOL XiaoWei", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/zcool-xiaowei@5", family: '"ZCOOL XiaoWei"', weights: [400] },
    { id: "ma-shan-zheng", label: "马善政毛笔楷书", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/ma-shan-zheng@5", family: '"Ma Shan Zheng"', weights: [400] },
    { id: "inter", label: "Inter（西文）", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/inter@5", family: 'Inter,"Noto Sans SC"', weights: [400, 700] },
    { id: "jetbrains-mono", label: "JetBrains Mono（等宽）", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/jetbrains-mono@5", family: '"JetBrains Mono",ui-monospace,monospace', weights: [400, 700] },
    { id: "bebas-neue", label: "Bebas Neue（标题）", kind: "web", license: "SIL OFL 1.1",
      pkg: "@fontsource/bebas-neue@5", family: '"Bebas Neue","Noto Sans SC",sans-serif', weights: [400] },
  ];
  const fontStatus = new Map();     // id -> loading | ready | failed
  const fontCssReady = new Map();   // id -> Promise<boolean>
  const text = { items: [], sel: null, drag: null, seq: 0, group: null };
  const measureCtx = makeCanvas(8, 8).getContext("2d");

  const fontEntry = (id) => FONT_LIBRARY.find((f) => f.id === id) || FONT_LIBRARY[0];

  function paintFontState(fontId) {
    const el = $("tb-font-state");
    if (!el) return;
    const entry = fontEntry(fontId);
    const state = fontStatus.get(entry.id) || "idle";
    if (entry.kind === "system") { el.textContent = "系统字体 · 免联网"; el.className = "tb-state"; }
    else if (state === "ready") { el.textContent = `${entry.license} · 已加载`; el.className = "tb-state ok"; }
    else if (state === "loading") { el.textContent = "字体加载中…"; el.className = "tb-state"; }
    else if (state === "failed") { el.textContent = "字体加载失败 · 回退系统字体"; el.className = "tb-state warn"; }
    else { el.textContent = `${entry.license} · 首次使用需联网`; el.className = "tb-state"; }
    el.title = `${entry.label} · ${entry.license}`;
  }

  /** 注入字体 CSS（每个字族只注入一次），返回「CSS 是否真的加载成功」的 Promise。
   *  必须先等 @font-face 注册好，document.fonts.load 才认得这个字族——否则会误判成加载失败。 */
  function loadFontCss(entry) {
    if (entry.kind !== "web") return Promise.resolve(true);
    if (fontCssReady.has(entry.id)) return fontCssReady.get(entry.id);
    const files = entry.css || ["index.css", ...(entry.weights.includes(700) ? ["700.css"] : [])];
    const tasks = files.map((file) => new Promise((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = `${FONT_CDN}${entry.pkg}/${file}`;
      link.dataset.fontId = entry.id;
      link.addEventListener("load", () => resolve(true));
      link.addEventListener("error", () => resolve(false));
      document.head.appendChild(link);
      setTimeout(() => resolve(false), 8000);   // 网络挂住时别把界面卡死
    }));
    const ready = Promise.all(tasks).then((results) => results.some(Boolean));
    fontCssReady.set(entry.id, ready);
    return ready;
  }

  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
  }

  /** 确保字体可用（首次会下载 woff2）。返回是否真的用上了这个字体。 */
  async function ensureFont(entry, sample = FONT_SAMPLE) {
    if (!entry || entry.kind === "system") return true;
    if (fontStatus.get(entry.id) === "ready") return true;
    fontStatus.set(entry.id, "loading");
    if (activeTextProps().fontId === entry.id) paintFontState(entry.id);
    const cssOk = await loadFontCss(entry);
    let faces = 0;
    if (cssOk) {
      for (let attempt = 0; attempt < 2 && !faces; attempt++) {
        for (const weight of entry.weights) {
          try {
            const loaded = await withTimeout(document.fonts.load(`${weight} 48px ${entry.family}`, sample), 6000);
            faces += loaded?.length || 0;
          } catch { /* 单个字重失败不致命：浏览器会合成，或整族回退 */ }
        }
        if (!faces) await new Promise((r) => setTimeout(r, 260));
      }
    }
    const ok = faces > 0;
    fontStatus.set(entry.id, ok ? "ready" : "failed");
    if (activeTextProps().fontId === entry.id) { paintFontState(entry.id); drawTextPreview(); }
    return ok;
  }

  let fontTimer = 0;
  function scheduleFontLoad(props) {
    const entry = fontEntry(props.fontId);
    if (entry.kind === "system") return;
    clearTimeout(fontTimer);
    fontTimer = setTimeout(() => {
      ensureFont(entry, `${FONT_SAMPLE}${props.text || ""}`.slice(0, 64)).catch(() => {});
    }, 240);
  }

  // ---- 文字排版：内容按 \n 分行，字间距逐字绘制，下划线/删除线按字号比例画线 ----
  function textLines(p) { return String(p.text ?? "").replace(/\r\n?/g, "\n").split("\n"); }

  function textFontCss(p) {
    const weight = Math.max(100, Math.min(900, Number(p.weight) || 400));
    return `${p.italic ? "italic " : ""}${weight} ${Math.max(1, Number(p.size) || 12)}px ${fontEntry(p.fontId).family}`;
  }

  function textMetrics(ctx, item) {
    const p = item.props;
    const lines = textLines(p);
    const letter = Number(p.letter) || 0;
    ctx.save();
    ctx.font = textFontCss(p);
    const widths = lines.map((line) => {
      let w = 0;
      for (const ch of line) w += ctx.measureText(ch).width + letter;
      return line.length ? Math.max(0, w - letter) : 0;
    });
    ctx.restore();
    const size = Math.max(1, Number(p.size) || 12);
    const lineH = size * Math.max(0.5, Math.min(4, Number(p.lineHeight) || 1.35));
    // 空文字框也要看得见（1px 宽的框等于看不见）：按一个字的宽度给个占位
    const empty = !lines.some((line) => line.length);
    const w = empty ? Math.max(1, size * 1.1) : Math.max(1, ...widths);
    return { lines, widths, w, h: Math.max(1, lineH * Math.max(1, lines.length)), lineH, size };
  }

  /**
   * 把一段文字画进目标 ctx。
   * 先画到离屏 canvas（描边/下划线/删除线都在里面），再整体 drawImage 一次：
   * 这样阴影只作用一次（否则逐字描边+填充会让阴影像素叠两遍），透明度也不会被重复乘。
   */
  function paintTextBlock(ctx, item) {
    const p = item.props;
    const m = textMetrics(ctx, item);
    const strokeW = Math.max(0, Number(p.strokeWidth) || 0);
    const sh = p.shadow || {};
    const shadowPad = sh.on ? Math.ceil((Number(sh.blur) || 0) + Math.abs(Number(sh.dx) || 0) + Math.abs(Number(sh.dy) || 0)) : 0;
    const pad = Math.ceil(strokeW / 2) + shadowPad + 2;
    const layer = makeCanvas(m.w + pad * 2, m.h + pad * 2);
    const tc = layer.getContext("2d");
    tc.font = textFontCss(p);
    tc.textBaseline = "middle";
    tc.textAlign = "left";
    // 颜色优先取元素里烘焙过的值：矢量层落盘后再读回来，颜色不能跟着当前前景色跑
    tc.fillStyle = p.color || paint.fg;
    tc.strokeStyle = p.strokeColor || paint.bg;
    tc.lineWidth = strokeW;
    tc.lineJoin = "round";
    tc.miterLimit = 2;
    const letter = Number(p.letter) || 0;
    const rule = Math.max(1, Math.round(m.size * 0.055));
    m.lines.forEach((line, i) => {
      const lw = m.widths[i];
      const x0 = pad + (p.align === "center" ? (m.w - lw) / 2 : p.align === "right" ? m.w - lw : 0);
      const cy = pad + (i + 0.5) * m.lineH;
      let x = x0;
      for (const ch of line) {
        if (strokeW > 0) tc.strokeText(ch, x, cy);
        tc.fillText(ch, x, cy);
        x += tc.measureText(ch).width + letter;
      }
      const baseline = cy + m.size * 0.32;
      if (p.underline && lw > 0) tc.fillRect(x0, baseline + m.size * 0.1, lw, rule);
      if (p.strike && lw > 0) tc.fillRect(x0, baseline - m.size * 0.26, lw, rule);
    });
    ctx.save();
    ctx.globalAlpha = Math.max(0.02, Math.min(1, (Number(p.opacity) ?? 100) / 100));
    ctx.globalCompositeOperation = "source-over";
    ctx.translate(item.x + m.w / 2, item.y + m.h / 2);
    if (Number(p.rotate)) ctx.rotate((Number(p.rotate) * Math.PI) / 180);
    ctx.translate(-m.w / 2, -m.h / 2);
    if (sh.on) {
      ctx.shadowColor = p.shadowColor || paint.shadowColor;
      ctx.shadowBlur = Math.max(0, Number(sh.blur) || 0);
      ctx.shadowOffsetX = Number(sh.dx) || 0;
      ctx.shadowOffsetY = Number(sh.dy) || 0;
    }
    ctx.drawImage(layer, -pad, -pad);
    ctx.restore();
    return m;
  }

  function drawTextPreview() {
    const s = paint.session;
    if (!s) return;
    const ctx = s.stroke.getContext("2d");
    ctx.clearRect(0, 0, s.w, s.h);
    let any = false;
    for (const item of text.items) {
      if (!String(item.props.text || "").trim()) continue;
      paintTextBlock(ctx, item);
      any = true;
    }
    s.touched = any;
    s.curOp = paint.boolOp;
    s.curAlpha = 1;
    s.curBlur = 0;
    renderPaintView();
    drawTextFrame();
  }

  /** 文字框：选中显示实线 + 四角点，未选中显示虚线，便于同时摆几段字。
   *  文字画在图层本地像素空间里（落笔画布就是这个空间），所以框也要带上图层自身的
   *  位移/旋转/缩放，否则带变换的图层上「框」和「字」会分开。 */
  function drawTextFrame() {
    if (!uiLayer || !stage || stage.isDestroyed?.()) return;
    if (!text.group) { text.group = new Konva.Group({ name: "text-group", listening: false }); uiLayer.add(text.group); }
    if (!text.space) { text.space = new Konva.Group({ name: "text-space", listening: false }); text.group.add(text.space); }
    text.space.destroyChildren();
    if (tool !== "text") { uiLayer.batchDraw(); return; }
    const node = paint.session?.node;
    if (node) {
      text.space.setAttrs({
        x: node.x(), y: node.y(), offsetX: node.offsetX(), offsetY: node.offsetY(),
        rotation: node.rotation(), scaleX: node.scaleX(), scaleY: node.scaleY(),
      });
    }
    const s = (stage.scaleX() || 1) * Math.abs(node?.scaleX() || 1);
    for (const item of text.items) {
      const m = textMetrics(measureCtx, item);
      const on = item.id === text.sel;
      const g = new Konva.Group({ x: item.x + m.w / 2, y: item.y + m.h / 2, rotation: Number(item.props.rotate) || 0, listening: false });
      g.add(new Konva.Rect({
        x: -m.w / 2, y: -m.h / 2, width: m.w, height: m.h,
        stroke: on ? "#8daeff" : "#ffffff8c", strokeWidth: (on ? 1.5 : 1) / s,
        dash: on ? undefined : [4 / s, 3 / s], listening: false,
      }));
      if (on) {
        for (const [hx, hy] of [[-m.w / 2, -m.h / 2], [m.w / 2, -m.h / 2], [m.w / 2, m.h / 2], [-m.w / 2, m.h / 2]]) {
          g.add(new Konva.Rect({ x: hx - 3 / s, y: hy - 3 / s, width: 6 / s, height: 6 / s, fill: "#8daeff", listening: false }));
        }
      }
      text.space.add(g);
    }
    uiLayer.batchDraw();
  }

  function activeTextProps() {
    return text.items.find((i) => i.id === text.sel)?.props || paint.text;
  }

  function newTextItem(x, y, content = "") {
    const props = JSON.parse(JSON.stringify(paint.text));
    props.text = content;
    return { id: `t${++text.seq}`, x, y, props };
  }

  function syncTextInputs() {
    const p = activeTextProps();
    const ae = document.activeElement;
    // 正在输入的控件不回写（否则打一半就被格式化/夹断），其余一律跟着当前文字框走
    const set = (el, v) => { if (el && el !== ae) el.value = v; };
    set($("tb-text"), p.text || "");
    set($("tb-font"), p.fontId);
    set($("tb-size"), String(p.size));
    set($("tb-weight"), String(p.weight));
    set($("tb-letter"), String(p.letter));
    set($("tb-line"), String(p.lineHeight));
    set($("tb-stroke-w"), String(p.strokeWidth));
    set($("tb-opacity"), String(p.opacity));
    set($("tb-rotate"), String(p.rotate));
    set($("tb-shadow-blur"), String(p.shadow?.blur ?? 10));
    set($("tb-shadow-dx"), String(p.shadow?.dx ?? 0));
    set($("tb-shadow-dy"), String(p.shadow?.dy ?? 6));
    $("tb-bold").setAttribute("aria-pressed", String(Number(p.weight) >= 600));
    $("tb-italic").setAttribute("aria-pressed", String(!!p.italic));
    $("tb-underline").setAttribute("aria-pressed", String(!!p.underline));
    $("tb-strike").setAttribute("aria-pressed", String(!!p.strike));
    for (const b of document.querySelectorAll("[data-align]")) b.setAttribute("aria-pressed", String(b.dataset.align === p.align));
    if ($("tb-opacity-v")) $("tb-opacity-v").textContent = String(p.opacity);
    $("tb-shadow-on").checked = !!p.shadow?.on;
    if ($("tb-bool").value !== paint.boolOp) $("tb-bool").value = paint.boolOp;
    $("tb-del").disabled = !text.sel;
    $("tb-undo").disabled = !!standalone;
    renderSwatches();
    paintFontState(p.fontId);
  }

  /** 改属性：同时写进「默认样式」和当前文字框，下一段文字自然继承同样的样子。 */
  function setTextProp(key, value) {
    paint.text[key] = value;
    const item = text.items.find((i) => i.id === text.sel);
    if (item) item.props[key] = value;
    if (key === "fontId") {
      const entry = fontEntry(value);
      ensureFont(entry).then((ok) => {
        if (!ok) setSendStatus(`字体「${entry.label}」没加载成功（可能没联网），已回退系统字体`);
        drawTextPreview();
      }).catch(() => {});
    }
    drawTextPreview();
    syncTextInputs();
  }

  function setTextShadow(patch) {
    const target = text.items.find((i) => i.id === text.sel);
    paint.text.shadow = { ...paint.text.shadow, ...patch };
    if (target) target.props.shadow = { ...(target.props.shadow || {}), ...patch };
    drawTextPreview();
    syncTextInputs();
  }

  function selectTextItem(item, { focus = false } = {}) {
    text.sel = item ? item.id : null;
    syncTextInputs();
    drawTextPreview();
    if (focus) setTimeout(focusTextInput, 0);
  }

  function focusTextInput() {
    const el = $("tb-text");
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }

  function newTextAt(x, y) {
    // 点在画布外时收进边界内，否则字被 clip 掉、用户以为没生效
    const s = paint.session;
    const maxX = Math.max(0, (s?.w || 1) - 2), maxY = Math.max(0, (s?.h || 1) - 2);
    x = Math.max(0, Math.min(x, maxX));
    y = Math.max(0, Math.min(y, maxY));
    // 当前选中的文字框还是空的：直接挪过去，避免点几下攒一堆看不见的空框
    const cur = text.items.find((i) => i.id === text.sel);
    if (cur && !String(cur.props.text || "").trim()) { cur.x = x; cur.y = y; selectTextItem(cur, { focus: true }); return cur; }
    const item = newTextItem(x, y, "");
    text.items.push(item);
    selectTextItem(item, { focus: true });
    setSendStatus(`文字框 #${text.items.length}（${Math.round(x)}, ${Math.round(y)}）：输入内容 · 拖动可移动 · Ctrl+Enter 落笔`);
    return item;
  }

  /** 几何命中（Konva 命中图对动态叠加层不可靠，与裁剪框一致的做法）；带旋转时先反旋转。 */
  function hitTextItem(local) {
    for (let i = text.items.length - 1; i >= 0; i--) {
      const item = text.items[i];
      const m = textMetrics(measureCtx, item);
      let x = local[0], y = local[1];
      const rot = Number(item.props.rotate) || 0;
      if (rot) {
        const cx = item.x + m.w / 2, cy = item.y + m.h / 2, a = (-rot * Math.PI) / 180;
        const dx = x - cx, dy = y - cy;
        x = cx + dx * Math.cos(a) - dy * Math.sin(a);
        y = cy + dx * Math.sin(a) + dy * Math.cos(a);
      }
      if (x >= item.x - 4 && x <= item.x + m.w + 4 && y >= item.y - 4 && y <= item.y + m.h + 4) return item;
    }
    return null;
  }

  function onTextDown(e, local) {
    if (!paint.session) { setSendStatus("当前没有可落笔的图层：先新建图层，或选中一个可见且未锁定的图层"); return; }
    const hit = hitTextItem(local);
    if (hit) {
      selectTextItem(hit, { focus: true });
      text.drag = { id: hit.id, start: local, origin: { x: hit.x, y: hit.y } };
    } else {
      newTextAt(local[0], local[1]);
    }
    if (e) e.cancelBubble = true;
  }

  function moveTextDrag() {
    const s = paint.session;
    if (!text.drag || !stage) return;
    const now = paintLocalPoint();   // 图层本地坐标：与落笔画布同一空间
    if (!now) return;
    const item = text.items.find((i) => i.id === text.drag.id);
    if (!item) return;
    item.x = text.drag.origin.x + (now[0] - text.drag.start[0]);
    item.y = text.drag.origin.y + (now[1] - text.drag.start[1]);
    drawTextPreview();
  }

  function deleteTextItem() {
    if (!text.sel) { setSendStatus("先点选一个文字框"); return; }
    text.items = text.items.filter((i) => i.id !== text.sel);
    text.sel = text.items.at(-1)?.id || null;
    syncTextInputs();
    drawTextPreview();
    setSendStatus("已删除文字框（还没落笔，图层像素没动）");
  }

  /** 文字落笔：矢量层写成 <text> 元素（还能再编辑），位图层合成进像素整层写回。 */
  async function bakeTexts(opts = {}) {
    const s = paint.session;
    if (!s || !text.items.length) return;
    const drawn = text.items.filter((i) => String(i.props.text || "").trim());
    if (!drawn.length) { text.items = []; text.sel = null; drawTextPreview(); syncTextInputs(); return; }
    const count = drawn.length;
    const chars = drawn.reduce((n, i) => n + String(i.props.text || "").replace(/\s/g, "").length, 0);
    const name = s.name;
    if (s.vector) {
      const model = vecModelFor(findLayer(s.index));
      for (const item of drawn) {
        pushVectorElement(model, {
          t: "text", x: item.x, y: item.y,
          props: { ...JSON.parse(JSON.stringify(item.props)), color: paint.fg, strokeColor: paint.bg, shadowColor: paint.shadowColor },
        });
      }
      text.items = [];
      text.sel = null;
      s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
      s.touched = false;
      rerenderVectorSession();
      drawTextPreview();
      syncTextInputs();
      await commitPaint();
      setSendStatus(`文字已写进矢量层「${name}」：${count} 段 ${chars} 字（仍是可编辑的 <text> 元素，Ctrl+S 存成 .svg）`);
      return;
    }
    drawTextPreview();
    if (s.touched) {
      applyBitmapStroke(s,"text");
      s.stroke.getContext("2d").clearRect(0, 0, s.w, s.h);
      s.touched = false;
      s.committed = true;
    }
    const dataUrl = s.base.toDataURL("image/png");
    const layer = findLayer(s.index);
    if (layer) layer.src = dataUrl;
    if(s.node)s.node.maskSource=s.base;
    text.items = [];
    text.sel = null;
    drawTextPreview();
    syncTextInputs();
    if (standalone) { setSendStatus(`已把 ${count} 段文字（${chars} 字）合成到「${name}」（独立预览不写盘）`); return; }
    try {
      const r = await writePaintPixels(s,dataUrl);
      setSendStatus(`文字已落笔到「${name}」：${count} 段 ${chars} 字（${r?.painted?.width}×${r?.painted?.height}，笔触栈深 ${r?.painted?.depth ?? "?"}）`);
    } catch (e) { setSendStatus(`文字落笔失败：${e.message}`); }
  }

  function enterText() {
    $("text-bar").hidden = false;
    syncTextInputs();
    if (!paint.session) return;   // 没有可落笔的图层时只显示面板，不建空气泡
    if (!text.items.length) {
      // 预置一个文字框：打开工具就能直接打字，点画布可换位置（坐标用图层像素空间）
      const s = paint.session;
      const w = s.w || canvasSize.w || 480, h = s.h || canvasSize.h || 320;
      const item = newTextItem(w * 0.1, Math.max(8, h * 0.36), "");
      text.items.push(item);
      selectTextItem(item);
    }
    drawTextPreview();
    focusTextInput();
  }

  // ---- 前景 / 背景色 ----
  const COLOR_PRESETS = [
    "#000000", "#404040", "#808080", "#BFBFBF", "#FFFFFF", "#FF4D4F", "#FF9F1C", "#FFD166",
    "#B7EB8F", "#52C41A", "#13C2C2", "#1677FF", "#2F54EB", "#722ED1", "#EB2F96", "#8B5A2B",
  ];

  function openColorPop(target) {
    paint.colorTarget = target === "bg" || target === "shadow" ? target : "fg";
    const pop = $("color-pop");
    const anchorId = paint.colorTarget === "fg" ? "fg-color" : paint.colorTarget === "bg" ? "bg-color" : "tb-shadow";
    const anchor = $(anchorId).getBoundingClientRect();
    pop.hidden = false;
    const w = pop.offsetWidth || 198, h = pop.offsetHeight || 190;
    let left = anchor.right + 10;
    if (left + w > window.innerWidth - 8) left = Math.max(8, anchor.left - w - 10);
    const top = Math.min(Math.max(8, window.innerHeight - h - 8), Math.max(8, anchor.top - h / 2));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    $("cp-title").textContent = paint.colorTarget === "fg" ? "前景色 / 文字色" : paint.colorTarget === "bg" ? "背景色 / 描边" : "阴影颜色";
    const cur = paint.colorTarget === "shadow" ? paint.shadowColor : paint[paint.colorTarget];
    $("cp-native").value = cur.slice(0, 7);
    $("cp-hex").value = cur.slice(1);
  }

  function closeColorPop() { $("color-pop").hidden = true; }

  function swapColors() {
    const t = paint.fg;
    paint.fg = paint.bg;
    paint.bg = t;
    renderSwatches();
    if (!$("color-pop").hidden) openColorPop(paint.colorTarget);
  }

  function resetColors() {
    paint.fg = "#111111";
    paint.bg = "#FFFFFF";
    renderSwatches();
    if (!$("color-pop").hidden) openColorPop(paint.colorTarget);
  }

  // ---- 图层管理 ----
  async function layerAction(kind) {
    if (standalone) { setSendStatus("独立预览不能改图层结构（新建/复制/删除都需要服务端写 PNG）"); return; }
    if (kind === "delete") {
      if (selectedIndex == null) { setSendStatus("先在图层面板里选中要删除的图层"); return; }
      try {
        const r = await callTool("delete_layer", { index: selectedIndex });
        if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
        selectedIndex = null;
        setSendStatus("已删除图层：PNG 归档保留在会话目录，可用 close_bitmap_document 之外的路径手动找回");
      } catch (e) { setSendStatus(`删除失败：${e.message}`); }
      return;
    }
    const doc = currentDoc();
    if (!doc) { setSendStatus("先打开一个标签页"); return; }
    // 新建层默认走矢量（SVG）：内容只在内存里，标签页带 *，Ctrl+S 才落 .svg
    const args = { documentId: doc.id, mode: "vector" };
    if (kind === "duplicate") {
      if (selectedIndex == null) { setSendStatus("先选中要复制的图层"); return; }
      args.source = "duplicate";
      args.fromIndex = selectedIndex;
    }
    try {
      const r = await callTool("add_layer", args);
      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
      const added = r?.structuredContent?.addedLayer;
      if (added) { selectedIndex = added.index; renderPanel(); }
      if (added?.converted) setSendStatus(`已新建图层「${added.name}」：标签页已升级为分层图（${added.documentId}）`);
      else setSendStatus(`${added?.duplicated ? "已复制" : "已新建"}图层「${added?.name}」（index=${added?.index}，${added?.width}×${added?.height}，${added?.format === "svg" ? "矢量 SVG" : "位图"}）`
        + (added?.draft ? " · 还没落盘，Ctrl+S 存成 .svg" : ""));
      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === "text") enterText(); }
    } catch (e) { setSendStatus(`新建图层失败：${e.message}`); }
  }

  // ---- 事件 ----
  $("doc-tabs").addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-close-doc]");
    if (closeBtn) { e.stopPropagation(); closeDocumentTab(closeBtn.dataset.closeDoc).catch(() => {}); return; }
    const btn = e.target.closest("[data-doc-id]");
    if (btn) void selectDocument(btn.dataset.docId);
  });

  let layerEditor = null;
  function editLayerName(row) {
    const index = Number(row.dataset.index);
    const layer = findLayer(index);
    const label = row.querySelector(".layer-name");
    if (!layer || !label || layerEditor) return;
    const hash = sessionHash, documentId = activeDocId;
    const input = document.createElement("input");
    input.className = "layer-rename";
    input.setAttribute("aria-label","图层名称");
    input.maxLength = 80;
    input.value = layer.name;
    layerEditor = input;
    const draggable = row.draggable;
    row.draggable = false;
    label.replaceWith(input);
    async function finish(save) {
      if (layerEditor !== input) return;
      layerEditor = null;
      const name = input.value.trim();
      input.replaceWith(label);
      row.draggable = draggable;
      if (!save || !name || name === layer.name) return;
      try {
        if (!standalone) await rpcTool("rename_layer",{sessionHash:hash,documentId,index,name});
        if (hash !== sessionHash || documentId !== activeDocId) return;
        const current = findLayer(index);
        if (current) current.name = name;
        label.textContent = name;
        label.title = name + " · 双击重命名";
        updateTargetLabel();
        setSendStatus("图层已重命名为「" + name + "」");
      } catch (err) { setSendStatus("重命名失败：" + err.message); }
    }
    input.addEventListener("keydown",e=>{
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault(); finish(e.key === "Enter");
      }
    });
    input.addEventListener("blur",()=>finish(true));
    input.focus(); input.select();
  }
  $("layers").addEventListener("dblclick", e=>{
    if (e.target.closest("input,button,.layer-controls,.layer-opacity")) return;
    const row = e.target.closest(".layer-row");
    if (row) { e.preventDefault(); editLayerName(row); }
  });
  $("layers").addEventListener("click", async (e) => {
    if (e.target.closest(".layer-rename, .layer-opacity")) return;
    const row = e.target.closest(".layer-row");
    if (!row) return;
    const i = Number(row.dataset.index);
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action === "reset-position") {
      const l = findLayer(i);
      if (!l || l.locked) return;
      if (standalone) { pushLocalEdit(); l.offsetX = l.offsetY = 0; renderLayers(); renderPanel(); }
      else {
        try { applyState((await callTool("set_layer_offset",{index:i,x:0,y:0})).structuredContent); }
        catch (err) { setSendStatus(err.message); }
      }
      return;
    }
    if (action === "visible") {
      if (flatten) { flatten = false; syncVisibility(); if (i !== selectedIndex && findLayer(i).visible) return; }
      const next = !findLayer(i).visible;
      if (standalone) { pushLocalEdit(); findLayer(i).visible = next; renderLayers(); renderPanel(); }
      else { await callTool("set_layer_visibility", { index: i, visible: next }); await refreshFromCall(); }
    } else if (action === "locked") {
      const next = !findLayer(i).locked;
      if (standalone) { pushLocalEdit(); findLayer(i).locked = next; syncLayerHandles(); renderPanel(); }
      else { await callTool("set_layer_properties", { index: i, locked: next }); await refreshFromCall(); }
    } else {
      selectLayer(i);
    }
  });

  let opacityWrites=0;
  $("layers").addEventListener("pointerdown", (e) => {
    if(e.target.type!=="range")return;
    ++refreshId; refreshing=false;
    pushLocalEdit();
  });
  $("layers").addEventListener("keydown", (e) => {
    if (e.target.type === "range" && !e.repeat && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) pushLocalEdit();
  });
  $("layers").addEventListener("change", async (e) => {
    if(e.target.type!=="range" || standalone)return;
    const index=Number(e.target.closest(".layer-row").dataset.index);
    opacityWrites++;
    try{
      await callTool("set_layer_properties",{index,opacity:Number(e.target.value)/100});
    }catch(err){
      setSendStatus("透明度保存失败："+err.message);
      await refreshFromCall();
    }finally{opacityWrites--;}
  });
  $("layers").addEventListener("input", (e) => {
    if (e.target.type !== "range") return;
    const row = e.target.closest(".layer-row");
    if (!row) return;
    const i = Number(row.dataset.index);
    const v = Number(e.target.value) / 100;
    row.querySelector(".layer-opacity span").textContent = `${Math.round(v * 100)}%`;
    const node = layerNodes.get(i);
    if (node) node.opacity(v);
    const l = findLayer(i);
    if (l) l.opacity = v;
    for (const item of docLayers()) delete item.report;
    const status=row.querySelector(".layer-report span");
    if(status && l && layerShown(l))status.textContent=v===0?"不透明度为 0":"";
  });

  // ---- 落笔工具：工具条参数 / 前景背景色 / 图层管理 ----
  renderSwatches();
  syncPaintInputs();
  for (const hex of COLOR_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.style.background = hex;
    btn.dataset.hex = hex;
    btn.title = hex;
    btn.setAttribute("aria-label", `使用颜色 ${hex}`);
    $("cp-swatches").appendChild(btn);
  }
  $("fg-color").addEventListener("click", () => openColorPop("fg"));
  $("bg-color").addEventListener("click", () => openColorPop("bg"));
  $("swap-colors").addEventListener("click", swapColors);
  $("reset-colors").addEventListener("click", resetColors);
  $("cp-close").addEventListener("click", closeColorPop);
  $("cp-native").addEventListener("input", (e) => setColor(paint.colorTarget, e.target.value));
  $("cp-hex").addEventListener("input", (e) => {
    const norm = normalizeHex(e.target.value);
    if (!norm) return;
    // 只改色值，不回写输入框——否则用户打到第三个字符就被格式化，没法继续输入。
    paint[paint.colorTarget] = norm;
    renderSwatches();
    $("cp-native").value = norm;
  });
  $("cp-swatches").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hex]");
    if (btn) setColor(paint.colorTarget, btn.dataset.hex);
  });
  document.addEventListener("click", (e) => {
    if ($("color-pop").hidden) return;
    if (e.target.closest("#color-pop") || e.target.closest("#fg-color") || e.target.closest("#bg-color") || e.target.closest("#tb-fg") || e.target.closest("#tb-bg") || e.target.closest("#tb-shadow")) return;
    closeColorPop();
  });

  $("pb-eraser-size").oninput=e=>{paint.eraser.size=Math.max(1,Math.min(600,Number(e.target.value)||1));updateRing();};
  $("pb-eraser-size").onchange=syncPaintInputs;
  $("pb-eraser-mode").onchange=e=>{paint.eraser.mode=e.target.value;e.target.blur();};
  $("pb-brush-size").addEventListener("input", (e) => { paint.brush.size = Math.max(1, Math.min(600, Number(e.target.value) || 1));updateRing(); });
  $("pb-brush-hard").addEventListener("input", (e) => {
    paint.brush.hardness = Number(e.target.value);
    $("pb-brush-hard-v").textContent = String(paint.brush.hardness);
  });
  $("pb-brush-alpha").addEventListener("input", (e) => {
    paint.brush.alpha = Number(e.target.value);
    $("pb-brush-alpha-v").textContent = String(paint.brush.alpha);
  });
  $("pb-stroke-w").addEventListener("input", (e) => { paint.shape.width = Math.max(0, Number(e.target.value) || 0); });
  $("pb-fill-on").addEventListener("click", () => { paint.shape.fill = !paint.shape.fill; syncPaintInputs(); });
  $("pb-stroke-on").addEventListener("click", () => { paint.shape.stroke = !paint.shape.stroke; syncPaintInputs(); });
  for (const btn of document.querySelectorAll("[data-shape]")) {
    btn.addEventListener("click", () => {
      paint.shape.kind = btn.dataset.shape;
      paint.polyPts = [];
      if (paint.session) { paint.session.stroke.getContext("2d").clearRect(0, 0, paint.session.w, paint.session.h); renderPaintView(); }
      syncPaintInputs();
    });
  }
  for (const btn of document.querySelectorAll("[data-vec-bool]")) {
    btn.addEventListener("click", () => applyVecBoolean(btn.dataset.vecBool));
  }
  for (const btn of document.querySelectorAll("[data-grad]")) {
    btn.addEventListener("click", () => { paint.gradient.kind = btn.dataset.grad; syncPaintInputs(); });
  }
  $("pb-tol").addEventListener("input", (e) => {
    paint.fill.tol = Number(e.target.value);
    $("pb-tol-v").textContent = String(paint.fill.tol);
  });
  $("pb-contiguous").addEventListener("change", (e) => { paint.fill.contiguous = e.target.checked; });
  $("pb-grad-alpha").addEventListener("change", (e) => { paint.gradient.toAlpha = e.target.checked; });
  $("pb-grad-atop").addEventListener("change", (e) => { paint.gradient.atop = e.target.checked; });
  $("pb-bool").addEventListener("change", (e) => {
    paint.boolOp = e.target.value;
    if ($("tb-bool")) $("tb-bool").value = paint.boolOp;
  });
  $("pb-undo").addEventListener("click", () => undoAction().catch(() => {}));
  $("pb-raster").addEventListener("click", () => rasterizeCurrentLayer().catch(() => {}));
  // 对象选择：选中图形后直接改填充 / 边框 / 粗细 / 透明度
  for (const id of ["vec-fill-on", "vec-stroke-on", "vec-fill", "vec-stroke", "vec-stroke-w"]) {
    $(id).addEventListener("change", () => applyVecElementStyle(id));
  }
  $("vec-opacity").addEventListener("input", (e) => { $("vec-opacity-v").textContent = e.target.value; });
  $("vec-opacity").addEventListener("change", () => applyVecElementStyle("vec-opacity"));
  $("vec-done").addEventListener("click",deselectAll);
  $("vec-clear").addEventListener("click",deselectAll);
  $("vec-group").onclick=()=>changeObjectGroup(false);
  $("vec-ungroup").onclick=()=>changeObjectGroup(true);

  /** 矢量层 → 位图：之后填充 / 布尔运算 / 裁剪都能用（原 .svg 保留）。 */
  async function rasterizeCurrentLayer(index=paint.session?.index??selectedIndex) {
    const s=findLayer(index);
    if(!s||s.locked){setSendStatus("请先选中未锁定的 SVG 图层");return;}
    if (s.format!=="svg") { setSendStatus("这个图层已经是位图了"); return; }
    if (standalone) { setSendStatus("独立预览不写盘，没法栅格化"); return; }
    // 先把手上没落笔的文字写进 SVG，否则转位图会把它们丢掉
    if (text.items.length) await bakeTexts({ reason: "rasterize" });
    try {
      const r=await callTool("rasterize_layer", { index: s.index });
      teardownPaint();
      clearVectorSelection(true);
      applyState(r.structuredContent);
      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === "text") enterText(); }
      setSendStatus("已栅格化「"+s.name+"」，PNG 和 SVG 已留存："+r.structuredContent.rasterized.originalPath);
    } catch (e) { setSendStatus(`转位图失败：${e.message}`); }
  }

  // ---- 文字工具：字体库下拉 + 属性面板 + 落笔 ----
  (function initFontPicker() {
    const sel = $("tb-font");
    const sys = document.createElement("optgroup");
    sys.label = "系统字体（免联网）";
    const web = document.createElement("optgroup");
    web.label = "开源字体 · SIL OFL 1.1（可商用，首次需联网）";
    for (const f of FONT_LIBRARY) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.kind === "web" ? `${f.label} · ${f.license}` : f.label;
      opt.style.fontFamily = f.family;
      (f.kind === "web" ? web : sys).appendChild(opt);
    }
    sel.append(sys, web);
    sel.value = paint.text.fontId;
  })();

  const textNum = (id, key, min, max, fallback) => {
    $(id).addEventListener("input", (e) => {
      const raw = Number(e.target.value);
      if (e.target.value === "") return;              // 清空输入框时不夹断
      const v = Number.isFinite(raw) ? Math.max(min, Math.min(max, raw)) : fallback;
      setTextProp(key, v);
    });
    // number 输入框会留下 "12-3" 这种中间态，离开时按真实值纠正回来
    $(id).addEventListener("blur", () => {
      const v = Number($(id).value);
      if (!Number.isFinite(v)) syncTextInputs();
    });
  };
  textNum("tb-size", "size", 4, 800, 64);
  textNum("tb-letter", "letter", -100, 300, 0);
  textNum("tb-line", "lineHeight", 0.6, 3, 1.35);
  textNum("tb-stroke-w", "strokeWidth", 0, 80, 0);
  textNum("tb-rotate", "rotate", -180, 180, 0);

  $("tb-text").addEventListener("input", (e) => {
    const props = activeTextProps();
    props.text = e.target.value;
    paint.text.text = e.target.value;
    scheduleFontLoad(props);
    drawTextPreview();
  });
  $("tb-text").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTool(null); return; }
    if (!(e.ctrlKey || e.metaKey)) return;
    if (folderDialog.open || projects.open || $("studio").open) return;
    const key = e.key.toLowerCase();
    if (key === "enter") { e.preventDefault(); e.stopPropagation(); bakeTexts().catch(() => {}); return; }
    if (key === "b") { e.preventDefault(); setTextProp("weight", Number(activeTextProps().weight) >= 600 ? 400 : 700); }
    else if (key === "i") { e.preventDefault(); setTextProp("italic", !activeTextProps().italic); }
    else if (key === "u") { e.preventDefault(); setTextProp("underline", !activeTextProps().underline); }
  });
  $("tb-font").addEventListener("change", (e) => setTextProp("fontId", e.target.value));
  $("tb-weight").addEventListener("change", (e) => setTextProp("weight", Number(e.target.value)));
  $("tb-bold").addEventListener("click", () => setTextProp("weight", Number(activeTextProps().weight) >= 600 ? 400 : 700));
  $("tb-italic").addEventListener("click", () => setTextProp("italic", !activeTextProps().italic));
  $("tb-underline").addEventListener("click", () => setTextProp("underline", !activeTextProps().underline));
  $("tb-strike").addEventListener("click", () => setTextProp("strike", !activeTextProps().strike));
  for (const b of document.querySelectorAll("[data-align]")) {
    b.addEventListener("click", () => setTextProp("align", b.dataset.align));
  }
  $("tb-opacity").addEventListener("input", (e) => {
    paint.text.opacity = Number(e.target.value);
    const item = text.items.find((i) => i.id === text.sel);
    if (item) item.props.opacity = paint.text.opacity;
    $("tb-opacity-v").textContent = String(paint.text.opacity);
    drawTextPreview();
  });
  $("tb-shadow-on").addEventListener("change", (e) => setTextShadow({ on: e.target.checked }));
  for (const [id, key] of [["tb-shadow-blur", "blur"], ["tb-shadow-dx", "dx"], ["tb-shadow-dy", "dy"]]) {
    $(id).addEventListener("input", (e) => {
      if (e.target.value === "") return;
      setTextShadow({ [key]: Math.max(-80, Math.min(80, Number(e.target.value) || 0)) });
    });
  }
  $("tb-bool").addEventListener("change", (e) => {
    paint.boolOp = e.target.value;
    if ($("pb-bool")) $("pb-bool").value = paint.boolOp;
    drawTextPreview();
  });
  $("tb-fg").addEventListener("click", () => openColorPop("fg"));
  $("tb-bg").addEventListener("click", () => openColorPop("bg"));
  $("tb-shadow").addEventListener("click", () => openColorPop("shadow"));
  $("tb-new").addEventListener("click", () => {
    const s = paint.session;
    const x = s ? s.w * 0.12 + (text.items.length % 5) * 16 : 40;
    const y = s ? s.h * 0.2 + (text.items.length % 5) * 24 : 40;
    newTextAt(Math.round(x), Math.round(y));
  });
  $("tb-del").addEventListener("click", deleteTextItem);
  $("tb-undo").addEventListener("click", () => undoAction().catch(() => {}));
  $("tb-apply").addEventListener("click", () => { bakeTexts().catch(() => {}); });

  $("layer-raster").onclick=()=>studioRun(()=>studioStart(()=>rasterizeCurrentLayer(selectedIndex)));
  $("layer-import").onclick=()=>$("layer-import-files").click();
  $("layer-import-files").onchange=e=>{
    const files=Array.from(e.target.files||[]);
    e.target.value="";
    if(!files.length)return;
    studioRun(()=>studioStart(async()=>{
      const hash=sessionHash;
      let doc=activeDocId,done=0;
      if(tool)setTool(null);
      for(const f of files){
        const dataUrl=await readFileAsDataUrl(f);
        if(hash!==sessionHash||doc!==activeDocId)throw Error("项目或标签页已切换，已停止导入");
        const r=await callTool("add_layer",{source:"image",documentId:doc,name:f.name.replace(/\.[^.]+$/,""),dataUrl});
        const next=r.structuredContent;
        doc=next.addedLayer.documentId;
        flatten=false;
        applyState(next);
        done++;
      }
      setSendStatus("已在当前标签页添加 "+done+" 个图片图层");
    }));
  };
  $("layer-add").addEventListener("click", () => layerAction("add").catch(() => {}));
  $("layer-dup").addEventListener("click", () => layerAction("duplicate").catch(() => {}));
  $("layer-del").addEventListener("click", () => layerAction("delete").catch(() => {}));

  // ---- 裁剪工具：画布上的可拖拽裁剪框（8 个控制点）+ 预设比例/尺寸，Enter 应用 ----
  function cropHandleSize() { return 9 / (stage?.scaleX() || 1); }

  /** 把裁剪框收进画布内并满足比例约束；返回画布像素矩形（保留小数，应用时再取整）。 */
  function fitCropRect(rect, ratio = cropRatio) {
    const W = Math.max(1, canvasSize.w), H = Math.max(1, canvasSize.h);
    let w = Number(rect?.w) || 0, h = Number(rect?.h) || 0;
    if (ratio) {
      if (w / ratio > h) w = h * ratio; else h = w / ratio;
      if (w > W) { w = W; h = w / ratio; }
      if (h > H) { h = H; w = h * ratio; }
    }
    w = Math.min(Math.max(CROP_MIN, w), W);
    h = Math.min(Math.max(CROP_MIN, h), H);
    if (ratio && w / ratio > h) w = h * ratio;
    else if (ratio) h = w / ratio;
    const x = Math.min(Math.max(0, Number(rect?.x) || 0), Math.max(0, W - w));
    const y = Math.min(Math.max(0, Number(rect?.y) || 0), Math.max(0, H - h));
    return { x, y, w, h };
  }

  function syncRatioButtons() {
    for (const b of document.querySelectorAll(".cb-opt")) {
      const v = b.dataset.ratio === "free" ? null : Number(b.dataset.ratio);
      b.setAttribute("aria-pressed", String(v === cropRatio));
    }
  }

  function updateCropBar() {
    if (!cropRect) return;
    const el = $("crop-dim");
    if (el) el.textContent = `${Math.round(cropRect.w)} × ${Math.round(cropRect.h)}`;
  }

  /** 以某个锚点（对边/对角）为基准，按指针位置算出新矩形；比例锁定时另一条边跟随。 */
  function resizeCrop(orig, dir, px, py) {
    let left = orig.x, top = orig.y, right = orig.x + orig.w, bottom = orig.y + orig.h;
    if (dir.includes("w")) left = px;
    if (dir.includes("e")) right = px;
    if (dir.includes("n")) top = py;
    if (dir.includes("s")) bottom = py;
    let x = Math.min(left, right), y = Math.min(top, bottom);
    let w = Math.max(CROP_MIN, Math.abs(right - left));
    let h = Math.max(CROP_MIN, Math.abs(bottom - top));
    if (cropRatio) {
      if (dir === "n" || dir === "s") { w = h * cropRatio; x = orig.x + orig.w / 2 - w / 2; }
      else if (dir === "e" || dir === "w") { h = w / cropRatio; y = orig.y + orig.h / 2 - h / 2; }
      else {
        if (w / cropRatio > h) w = h * cropRatio; else h = w / cropRatio;
        if (dir.includes("w")) x = Math.max(left, right) - w;
        if (dir.includes("n")) y = Math.max(top, bottom) - h;
      }
    }
    return fitCropRect({ x, y, w, h });
  }

  /** 重绘裁剪框：框外压暗、三分线、白边、8 个控制点、尺寸标签。 */
  function drawCrop() {
    if (!uiLayer || !stage || stage.isDestroyed?.()) return;
    if (!cropGroup) { cropGroup = new Konva.Group({ name: "crop-group" }); uiLayer.add(cropGroup); }
    cropGroup.destroyChildren();
    if (!cropMode || !cropRect || !stage) { cropGroup.listening(false); uiLayer.batchDraw(); return; }
    cropGroup.listening(true);
    const s = stage.scaleX() || 1;
    const W = canvasSize.w, H = canvasSize.h;
    const { x, y, w, h } = cropRect;
    const masks = [
      { x: 0, y: 0, width: W, height: y },
      { x: 0, y: y + h, width: W, height: Math.max(0, H - y - h) },
      { x: 0, y, width: x, height: h },
      { x: x + w, y, width: Math.max(0, W - x - w), height: h },
    ];
    for (const m of masks) {
      if (m.width <= 0 || m.height <= 0) continue;
      cropGroup.add(new Konva.Rect({ ...m, fill: "#000000b8", listening: false }));
    }
    // 框内透明区：按住拖动整个裁剪框
    cropGroup.add(new Konva.Rect({ x, y, width: w, height: h, fill: "#ffffff01", name: "crop-body" }));
    for (let i = 1; i <= 2; i++) {
      cropGroup.add(new Konva.Line({ points: [x + (w * i) / 3, y, x + (w * i) / 3, y + h], stroke: "#ffffff55", strokeWidth: 1 / s, listening: false }));
      cropGroup.add(new Konva.Line({ points: [x, y + (h * i) / 3, x + w, y + (h * i) / 3], stroke: "#ffffff55", strokeWidth: 1 / s, listening: false }));
    }
    cropGroup.add(new Konva.Rect({ x, y, width: w, height: h, stroke: "#ffffff", strokeWidth: 1.5 / s, listening: false }));
    const hs = cropHandleSize();
    const anchors = {
      nw: [x, y], n: [x + w / 2, y], ne: [x + w, y], e: [x + w, y + h / 2],
      se: [x + w, y + h], s: [x + w / 2, y + h], sw: [x, y + h], w: [x, y + h / 2],
    };
    for (const dir of CROP_HANDLES) {
      const [cx, cy] = anchors[dir];
      const hd = new Konva.Rect({
        x: cx - hs / 2, y: cy - hs / 2, width: hs, height: hs,
        fill: "#ffffff", stroke: "#171717", strokeWidth: 1 / s, name: `crop-handle-${dir}`,
      });
      cropGroup.add(hd);
    }
    const label = new Konva.Label({ x: x + w / 2, y: y - 20 / s, listening: false });
    label.add(new Konva.Tag({ fill: "#111111dd", pointerDirection: "down", pointerWidth: 7 / s, pointerHeight: 5 / s }));
    label.add(new Konva.Text({ text: `${Math.round(w)} × ${Math.round(h)}`, fontSize: 11 / s, fontFamily: "ui-monospace,Menlo,Consolas,monospace", fill: "#e8ecff", padding: 5 / s }));
    label.offsetX(label.width() / 2);
    if (y - 20 / s < 0) { label.y(y + 4 / s); }
    cropGroup.add(label);
    uiLayer.batchDraw();
  }

  function enterCrop(prefill) {
    const W = canvasSize.w, H = canvasSize.h;
    cropMode = true;
    cropRatio = null;
    cropRect = fitCropRect(prefill || { x: 0, y: 0, w: W, h: H }, null);
    $("crop-bar").hidden = false;
    $("crop-size").value = "";
    syncRatioButtons();
    if (stage) stage.container().style.cursor = "crosshair";
    drawCrop(); updateCropBar();
  }

  function exitCrop() {
    cropMode = false; cropRect = null; cropDrag = null;
    $("crop-bar").hidden = true;
    if (stage) stage.container().style.cursor = "";
    drawCrop();
  }

  /** 用几何判断指针落在裁剪框的哪个部位（Konva 命中图对动态叠加层不可靠）。
   *  返回 nw/n/ne/e/se/s/sw/w（控制点）、move（框内）、new（框外）。 */
  function hitCropDir(local) {
    if (!cropRect || !stage) return "new";
    const tol = 8 / (stage.scaleX() || 1);
    const { x, y, w, h } = cropRect;
    const [px, py] = local;
    const nearL = Math.abs(px - x) <= tol, nearR = Math.abs(px - (x + w)) <= tol;
    const nearT = Math.abs(py - y) <= tol, nearB = Math.abs(py - (y + h)) <= tol;
    const spanX = px >= x - tol && px <= x + w + tol;
    const spanY = py >= y - tol && py <= y + h + tol;
    if (nearL && nearT) return "nw";
    if (nearR && nearT) return "ne";
    if (nearR && nearB) return "se";
    if (nearL && nearB) return "sw";
    if (nearT && spanX) return "n";
    if (nearB && spanX) return "s";
    if (nearL && spanY) return "w";
    if (nearR && spanY) return "e";
    if (px > x && px < x + w && py > y && py < y + h) return "move";
    return "new";
  }

  function onCropDown(e, local) {
    const dir = hitCropDir(local);
    cropDrag = { dir, start: local, orig: { ...cropRect }, prev: { ...cropRect } };
    if (e) e.cancelBubble = true;
  }

  function updateCropDrag(local) {
    if (!cropRect) return;
    const { dir, start, orig } = cropDrag;
    const [px, py] = local;
    if (dir === "move") {
      cropRect = fitCropRect({ x: orig.x + (px - start[0]), y: orig.y + (py - start[1]), w: orig.w, h: orig.h });
    } else if (dir === "new") {
      cropRect = fitCropRect({ x: Math.min(start[0], px), y: Math.min(start[1], py), w: Math.abs(px - start[0]), h: Math.abs(py - start[1]) });
    } else {
      cropRect = resizeCrop(orig, dir, px, py);
    }
    drawCrop(); updateCropBar();
  }

  function applyCropRatio(ratio) {
    cropRatio = ratio || null;
    syncRatioButtons();
    if (!cropRect) return;
    const cx = cropRect.x + cropRect.w / 2, cy = cropRect.y + cropRect.h / 2;
    // 以当前宽度为基准套用比例，再整体收进画布
    const w = cropRatio ? Math.min(cropRect.w, cropRect.h * cropRatio) : cropRect.w;
    const h = cropRatio ? w / cropRatio : cropRect.h;
    cropRect = fitCropRect({ x: cx - w / 2, y: cy - h / 2, w, h });
    drawCrop(); updateCropBar();
  }

  function applyCropSizePreset(value) {
    const W = canvasSize.w, H = canvasSize.h;
    if (!value) {
      cropRatio = null; syncRatioButtons();
      cropRect = fitCropRect({ x: 0, y: 0, w: W, h: H }, null);
      drawCrop(); updateCropBar(); return;
    }
    const [pw, ph] = value.split("x").map(Number);
    if (!pw || !ph) return;
    cropRatio = pw / ph;
    syncRatioButtons();
    // 目标尺寸超过画布时等比缩小，保证裁剪框始终在画布内
    const k = Math.min(1, W / pw, H / ph);
    const w = pw * k, h = ph * k;
    cropRect = fitCropRect({ x: (W - w) / 2, y: (H - h) / 2, w, h });
    drawCrop(); updateCropBar();
  }

  async function applyCrop() {
    const doc = currentDoc();
    if (!doc || !cropRect) { setSendStatus("没有可裁剪的画布"); return; }
    const W = Math.round(canvasSize.w), H = Math.round(canvasSize.h);
    const x = Math.round(cropRect.x), y = Math.round(cropRect.y);
    const width = Math.max(1, Math.round(cropRect.w)), height = Math.max(1, Math.round(cropRect.h));
    if (width >= W && height >= H) { setSendStatus("裁剪框覆盖整块画布，没有可裁掉的部分"); return; }
    if (standalone) {
      // 独立预览没有写盘能力：只做视图级裁剪，方便确认框选效果
      pushLocalEdit();
      doc.width = width; doc.height = height;
      for (const idx of doc.layerIndexes) {
        const l = findLayer(idx);
        if (l) { l.offsetX = (l.offsetX || 0) - x; l.offsetY = (l.offsetY || 0) - y; }
      }
      setTool(null);
      renderLayers(); fitView(); renderCanvasInfo();
      setSendStatus(`独立预览：画布已裁到 ${width}×${height}（仅视图，未写盘）`);
      return;
    }
    setTool(null);
    setSendStatus("正在裁剪…");
    try {
      const r = await callTool("crop_canvas", { documentId: doc.id, x, y, width, height });
      if (r?.structuredContent) applyState(r.structuredContent);
      fitView();
      setSendStatus(`画布与 ${r?.crop?.cropped ?? "?"} 个图层已裁剪到 ${width}×${height}（原图已写盘，可用撤销恢复视图）`);
    } catch (e) { setSendStatus(`裁剪失败：${e.message}`); }
  }

  // ---- 画布工具：调整画布（画布信息卡片）、合并为单图 ----

  // 通用确认框：压平这类不可撤回的操作，先让用户看清后果再动手。
  let confirmResolve = null;
  function openConfirm({ title, text, warn, confirmText = "确定", danger = false }) {
    $("confirm-title").textContent = title || "确认";
    $("confirm-text").textContent = text || "";
    const warnEl = $("confirm-warn");
    warnEl.textContent = warn || "";
    warnEl.hidden = !warn;
    const okBtn = $("confirm-ok");
    okBtn.textContent = confirmText;
    okBtn.classList.toggle("danger", !!danger);
    okBtn.classList.toggle("primary", !danger);
    $("confirm-mask").hidden = false;
    okBtn.focus?.();
    return new Promise((resolve) => { confirmResolve = resolve; });
  }
  function closeConfirm(result) {
    if ($("confirm-mask").hidden) return;
    $("confirm-mask").hidden = true;
    const resolve = confirmResolve;
    confirmResolve = null;
    if (resolve) resolve(result);
  }
  $("confirm-cancel").addEventListener("click", () => closeConfirm(false));
  $("confirm-ok").addEventListener("click", () => closeConfirm(true));
  $("confirm-mask").addEventListener("click", (e) => { if (e.target === $("confirm-mask")) closeConfirm(false); });
  window.addEventListener("keydown", (e) => {
    if (folderDialog.open || projects.open || $("studio").open) return;
    if ($("confirm-mask").hidden) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeConfirm(false); }
    else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); closeConfirm(true); }
  }, true);

  /** 只有当前标签页 ≥2 个图层时才能压平：1 层没有可合并的内容。 */
  function updateMergeButton() {
    const btn = $("merge-layers");
    if (!btn) return;
    const doc = currentDoc();
    const n = doc?.layerIndexes?.length || 0;
    const visible = (state?.layers || []).filter((l) => doc?.layerIndexes?.includes(l.index) && l.visible !== false).length;
    btn.disabled = n < 2;
    btn.title = n < 2 ? "当前标签页只有 1 个图层，没有可合并的内容（单层转位图用图层面板的「转为位图」）"
      : `把「${doc?.name || "当前标签页"}」的 ${visible} 个可见图层压平成一张 PNG：可在历史版本中恢复合并前的图层`
        + (standalone ? "（独立预览只在视图里压平，不写盘）" : "");
  }

  async function mergeVisibleLayers() {
    const doc = currentDoc();
    if (!doc) { setSendStatus("没有可合并的图层"); return; }
    const layers = (state?.layers || []).filter((l) => doc.layerIndexes.includes(l.index));
    if (layers.length < 2) {
      setSendStatus("这个标签页只有 1 个图层，没有可合并的内容");
      return;
    }
    const visibles = layers.filter((l) => l.visible !== false);
    const hidden = layers.length - visibles.length;
    if (!visibles.length) { setSendStatus("没有可见图层可合并：先把要合并的图层打开可见"); return; }
    const unsaved = layers.some((l) => l.draft);
    const ok = await openConfirm({
      title: "合并为单图（原地压平）",
      text: `「${doc.name}」的 ${visibles.length} 个可见图层会按叠加顺序、透明度和画布内位置合成一张 PNG，然后替换掉整叠图层。`
        + (hidden ? `\n另有 ${hidden} 个隐藏图层不会参与合并，会一起被丢弃（PNG / SVG 文件仍保留在会话目录）。` : "")
        + (unsaved ? `\n这个标签页还有未保存的矢量草稿，压平后它们会随图层一起消失。` : "")
        + "\n合并出的单图可以作为下一次生图的参考图。",
      warn: standalone ? "独立预览压平后无法撤销。" : "原图层将归档。可撤销合并或从历史版本恢复。",
      confirmText: "合并并压平",
      danger: true,
    });
    if (!ok) return;
    if (standalone) { await flattenLocally(doc); return; }
    setSendStatus("正在压平可见图层…");
    try {
      const r = await callTool("merge_layers_to_single", { documentId: doc.id, name: `${doc.name}-合并` });
      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }
      clearSelection();
      clearVectorSelection(true);
      const m = r?.merged || {};
      setSendStatus(`已压平 ${m.mergedFrom ?? "?"} 层为单图（${m.width || "?"}×${m.height || "?"}）· 原图层已归档，可撤销`);
    } catch (e) { setSendStatus(`合并失败：${e.message}`); }
  }

  /**
   * 独立预览（没有宿主服务器）的压平：在本地 canvas 上按叠加顺序 / 透明度 / 位置合成，
   * 然后只在视图里把这一页换成单图层——语义与真实压平一致，只是不写盘。
   */
  async function flattenLocally(doc) {
    const W = doc.width || canvasSize.w, H = doc.height || canvasSize.h;
    const cv=rasterizeCanvas(1);
    if(!cv){setSendStatus("画布尚未就绪，请重试");return;}
    const merged=docLayers().filter(layerShown).length;
    if (!merged) { setSendStatus("没有可见图层可合并"); return; }
    const newIndex = Math.max(-1, ...(state?.layers || []).map((l) => l.index)) + 1;
    const mergedLayer = {
      index: newIndex, name: `${doc.name}-合并`, fileName: `${doc.name}-合并.png`,
      format: "png", draft: false, src: cv.toDataURL("image/png"), width: cv.width, height: cv.height,
      tool: "merged", prompt: null, mime: "image/png", size: 0, createdAt: new Date().toISOString(),
      groupId: null, groupKind: "single", groupIndex: 0,
      visible: true, locked: false, opacity: 1, offsetX: 0, offsetY: 0,
      rotation: 0, scaleX: 1, scaleY: 1, blend: "normal", adjustments: null,
    };
    state.layers = [...(state.layers || []), mergedLayer];
    state.documents = (state.documents || []).map((d) => (d.id === doc.id
      ? { ...d, kind: "single", groupKind: "single", groupId: null, layerCount: 1, layerIndexes: [newIndex], width: cv.width, height: cv.height, unsaved: false }
      : d));
    state.activeDocumentId = doc.id;
    // 不可撤回：本地撤销栈一起清掉，与真实压平保持一致的语义。
    localHistory.past.length = 0;
    localHistory.future = [];
    selectedIndex = null;
    selection = null;
    applyState(state);
    fitView();
    clearSelection();
    clearVectorSelection(true);
    setSendStatus(`已压平 ${merged} 层为单图（${cv.width}×${cv.height}）· 独立预览只在视图里压平，未写盘`);
  }

  /** @deprecated 保留旧入口名，裁剪已改为画布上的可拖拽裁剪框 */
  function requestCrop() { setTool("crop"); }

  $("resize-canvas").addEventListener("click", focusCanvasSize);
  $("crop-tool").addEventListener("click", requestCrop);
  $("merge-layers").addEventListener("click", () => mergeVisibleLayers().catch(() => {}));
  // 裁剪条：预设比例 / 预设尺寸 / 应用 / 取消
  for (const b of document.querySelectorAll(".cb-opt")) {
    b.addEventListener("click", () => {
      const free = b.dataset.ratio === "free";
      applyCropRatio(free ? null : Number(b.dataset.ratio));
      $("crop-size").value = "";
    });
  }
  $("crop-size").addEventListener("change", (e) => applyCropSizePreset(e.target.value));
  $("crop-apply").addEventListener("click", () => applyCrop().catch((e) => setSendStatus(`裁剪失败：${e.message}`)));
  $("crop-cancel").addEventListener("click", () => setTool(null));
  $("crop-bar").addEventListener("pointerdown", (e) => e.stopPropagation());

  // 画布信息卡片
  $("canvas-heading").addEventListener("click", () => {
    const box = $("canvas-info");
    const collapsed = box.classList.toggle("collapsed");
    $("canvas-heading").setAttribute("aria-expanded", String(!collapsed));
  });
  $("canvas-heading").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("canvas-heading").click(); }
  });
  for (const id of ["ci-w", "ci-h"]) {
    $(id).addEventListener("input", updateCanvasValidation);
    $(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); applyCanvasSize().catch(() => {}); }
    });
  }

  // 导出模态框
  $("export-images").addEventListener("click", openExportDialog);
  $("save-docs").addEventListener("click", () => saveDocuments().catch(() => {}));
  $("export-close").addEventListener("click", closeExportDialog);
  $("export-cancel").addEventListener("click", closeExportDialog);
  $("export-confirm").addEventListener("click", runExport);
  $("export-mask").addEventListener("click", (e) => { if (e.target === $("export-mask")) closeExportDialog(); });
  for (const id of ["export-scale", "export-bg", "export-bg-color"]) {
    $(id).addEventListener("change", updateExportForm);
  }
  $("export-format").addEventListener("change", onExportFormatChange);
  $("export-name").addEventListener("input", () => { exportNameAuto = false; });
  $("export-quality").addEventListener("input", updateExportForm);
  function updateExportLocation() {
    const picker = document.querySelector('input[name="export-loc"]:checked')?.value === "picker";
    const location = standalone ? "浏览器下载目录" : "本机下载目录";
    $("export-download-label").textContent = location;
    $("export-loc-hint").textContent = picker
      ? "将弹出系统保存对话框。若当前环境不支持，将保存到" + location + "。"
      : standalone ? "保存路径由浏览器设置决定。" : "文件将保存到系统的下载文件夹，同名文件自动加序号。";
  }
  for (const r of document.querySelectorAll('input[name="export-loc"]')) {
    r.addEventListener("change", updateExportLocation);
  }
  // 模态框内的 Esc 必须在输入框聚焦时也生效，用捕获阶段优先处理。
  window.addEventListener("keydown", (e) => {
    if (folderDialog.open || projects.open || $("studio").open) return;
    if (e.key !== "Escape" || $("export-mask").hidden) return;
    e.preventDefault(); e.stopPropagation();
    closeExportDialog();
  }, true);

  $("undo-edit").addEventListener("click", () => undoAction().catch(() => {}));
  $("redo-edit").addEventListener("click", () => redoAction().catch(() => {}));
  $("import-images").addEventListener("click", () => { openImportPicker().catch(() => {}); });
  $("import-menu-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleImportMenu(); });
  $("import-menu").addEventListener("click", (e) => {
    const item = e.target.closest("[data-import]");
    if (!item) return;
    if (item.dataset.import === "downloads") importFromDownloads().catch(() => {});
    else openImportPicker().catch(() => {});
  });
  document.addEventListener("click", (e) => {
    if (!$("import-menu").hidden && !e.target.closest(".import-wrap")) setImportMenu(false);
  });
  $("file-input").addEventListener("change", (e) => { importFiles(e.target.files).catch(() => {}); e.target.value = ""; });
  $("refresh").addEventListener("click", () => refresh().catch(() => {}));
  $("fit").addEventListener("click", fitView);
  $("actual").addEventListener("click", () => { if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } });
  $("zoom-in").addEventListener("click", () => zoomAt(1.2));
  $("zoom-out").addEventListener("click", () => zoomAt(1 / 1.2));
  $("zoom-level").addEventListener("click", () => { if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } });
  $("checker-toggle").addEventListener("click", (e) => {
    checker = !checker;
    if (canvasSurface) {
      canvasSurface.setAttrs(checker
        ? { fill: undefined, fillPatternImage: checkerPattern }
        : { fill: "#ffffff", fillPatternImage: null });
      surfaceLayer.batchDraw();
    }
    $("workspace").classList.toggle("checker", checker);
    e.currentTarget.setAttribute("aria-pressed", String(checker));
    renderCanvasInfo();
  });
  $("inspect-layers").addEventListener("click",inspectLayers);
  $("flatten-toggle").addEventListener("click", () => {
    if (!flatten && selectedIndex == null) {
      const top = docLayers().reverse().find(l => l.visible);
      if (!top) return setSendStatus("请先显示一个图层");
      selectLayer(top.index);
    }
    if (!flatten && !findLayer(selectedIndex)?.visible) return setSendStatus("选中层已隐藏，请先点眼睛显示");
    flatten = !flatten;
    syncVisibility();
  });
  $("clear-selection").addEventListener("click", deselectAll);
  $("up-tool").addEventListener("click", () => moveSelected("up").catch(() => {}));
  $("down-tool").addEventListener("click", () => moveSelected("down").catch(() => {}));
  $("select-tool").addEventListener("click", () => setTool(null));
  $("pan-tool").addEventListener("click", () => setTool("pan"));
  for (const btn of document.querySelectorAll(".tool[data-tool]")) btn.addEventListener("click", () => setTool(btn.dataset.tool));

  $("send").addEventListener("click", sendEdit);
  let composing = false;
  $("prompt").addEventListener("compositionstart", () => { composing = true; });
  $("prompt").addEventListener("compositionend", () => { composing = false; });
  $("prompt").addEventListener("keydown", (e) => {
    if (composing || e.key !== "Enter") return;
    if (e.shiftKey || e.isComposing) return; // Shift+Enter 换行
    e.preventDefault(); e.stopPropagation();
    sendEdit();
  });
  window.addEventListener("keydown", (e) => {
    if (folderDialog.open || projects.open || $("studio").open) return;
    if (e.target === $("prompt") || e.target?.tagName === "TEXTAREA" || e.target?.tagName === "INPUT" || e.target?.tagName === "SELECT") return;
    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) redoAction().catch(() => {});
        else undoAction().catch(() => {});
        return;
      }
      if (key === "y") { e.preventDefault(); redoAction().catch(() => {}); return; }
      if (key === "o") { e.preventDefault(); openImportPicker().catch(() => {}); return; }
      // Ctrl+S = 保存（矢量草稿落成 .svg）；Shift+Ctrl+S 还是导出图片
      if (key === "s" && !e.shiftKey) { e.preventDefault(); saveDocuments().catch(() => {}); return; }
      if (key === "s") { e.preventDefault(); openExportDialog(); return; }
      if (key === "0") { e.preventDefault(); fitView(); return; }
      if (key === "1") { e.preventDefault(); if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } return; }
      if (key === "=" || key === "+") { e.preventDefault(); zoomAt(1.2); return; }
      if (key === "-") { e.preventDefault(); zoomAt(1 / 1.2); return; }
      if (key==="d" || (e.shiftKey && key === "a")) { e.preventDefault(); deselectAll(); return; }
      if(key==="g"&&tool==="pick"&&vecSel){e.preventDefault();changeObjectGroup(e.shiftKey);return;}
      // 图层顺序：Ctrl+] 向顶层、Ctrl+[ 向底层（与面板自顶向下的排列一致）
      if (key === "]" || key === "}") { e.preventDefault(); moveSelected("up").catch(() => {}); return; }
      if (key === "[" || key === "{") { e.preventDefault(); moveSelected("down").catch(() => {}); return; }
      return;
    }
    // 对象选择：方向键微移选中图形，Delete / Backspace 删除（只对矢量层生效）
    if (tool === "pick" && vecSel) {
      if(groupBusy)return;
      const step = e.shiftKey ? 10 : 1;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelectedElement().catch(() => {});
        return;
      }
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        moveSelectedElement(dx, dy).catch(() => {});
        return;
      }
    }
    if (!tool && !cropMode && e.key.startsWith("Arrow") && selectedIndex != null) {
      const l = findLayer(selectedIndex);
      const node = layerNodes.get(selectedIndex);
      if (!node || !l || l.locked || l.effects?.stackAdjustment || !node.visible()) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      if (standalone) pushLocalEdit();
      node.move({ x: dx, y: dy });
      saveLayerOffset(l.index, (l.offsetX || 0) + dx, (l.offsetY || 0) + dy);
      imageLayer.batchDraw(); uiLayer.batchDraw();
      return;
    }
    if (cropMode) {
      // 裁剪模式：Enter 应用、方向键微调（Shift 加速）、Esc 取消
      if (e.key === "Enter" || e.key === "NumpadEnter") { e.preventDefault(); applyCrop().catch((err) => setSendStatus(`裁剪失败：${err.message}`)); return; }
      if (e.key.startsWith("Arrow") && cropRect) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        cropRect = fitCropRect({ ...cropRect, x: cropRect.x + dx, y: cropRect.y + dy });
        drawCrop(); updateCropBar();
        return;
      }
    }
    if (tool === "shape" && paint.shape?.kind === "polygon" && paint.polyPts?.length) {
      if (e.key === "Enter" || e.key === "NumpadEnter") { e.preventDefault(); finishPolygon(); return; }
      if (e.key === "Escape") {
        e.preventDefault(); paint.polyPts = [];
        if (paint.session) { paint.session.stroke.getContext("2d").clearRect(0, 0, paint.session.w, paint.session.h); renderPaintView(); }
        return;
      }
    }
    if (e.key === "Escape") { if (selection||vecSel) deselectAll(); else if (tool) setTool(null); return; }
    // Adobe 风格快捷键：V 选择/移动、H 抓手、M 矩形选区、L 多边形、B 手绘、C 裁剪；
    // 同时保留 R/P/Q 旧别名。
    if (key === "v") setTool(null);
    else if (key === "h") setTool("pan");
    else if (key === "m" || key === "r") setTool("rect");
    else if (key === "l" || key === "p") setTool("poly");
    else if (key === "q") setTool("free");
    else if (key === "c") requestCrop();
    else if (key === "b") setTool("brush");
    else if (key === "e") setTool("eraser");
    else if (key === "u") setTool("shape");
    else if (key === "k") setTool("fill");
    else if (key === "g") setTool("gradient");
    // T 会聚焦文字输入框：不 preventDefault 的话这个 "t" 会被打进文本框里
    else if (key === "t") { e.preventDefault(); setTool("text"); }
    else if (key === "a") { e.preventDefault(); setTool("pick"); }
    else if(key==="x" && maskTarget){
      maskTarget.mode=maskTarget.mode==="hide"?"reveal":"hide";
      $("mask-mode").value=maskTarget.mode;
    }
    else if (key === "x") swapColors();
    else if (key === "d") resetColors();
    else if (key === "[" || key === "]") {
      if (!PAINT_TOOLS.includes(tool)) return;
      e.preventDefault();
      const step = (e.shiftKey ? 5 : 1) * (key === "]" ? 1 : -1);
      const tip=tool==="eraser"?paint.eraser:paint.brush;
      tip.size = Math.max(1, Math.min(600, tip.size + step));updateRing();
      syncPaintInputs();
    }
  });

  async function moveSelected(direction, targetIndex, index = selectedIndex) {
    const doc = currentDoc();
    if (!doc || index == null) return;
    const ids = doc.layerIndexes;
    const pos = ids.indexOf(index);
    const target = targetIndex == null ? pos + (direction === "up" ? 1 : -1) : ids.indexOf(targetIndex);
    if (pos < 0 || target < 0 || target >= ids.length || target === pos) return;
    if (standalone) {
      pushLocalEdit();
      ids.splice(pos, 1);
      ids.splice(target, 0, index);
      selectedIndex = index;
      renderLayers(); renderPanel();
      return;
    }
    const r = await callTool("move_layer", { index, direction, targetIndex });
    applyState(r.structuredContent);
  }

  // 独立预览（无宿主时）：允许拖拽本地图片即时体验，不写回任何数据
  function enableStandalone() {
    standalone = true;
    setSendStatus("独立预览 · 拖入图片体验");
    $("hint").textContent = "拖入本地 PNG 体验叠加预览（不依赖宿主）";
    const ws = $("workspace");
    ws.addEventListener("dragover", (e) => { e.preventDefault(); });
    ws.addEventListener("drop", (e) => {
      e.preventDefault();
      importFiles(e.dataTransfer?.files).catch(() => {});
    });
  }

  // Project library, revision browser and non-destructive layer controls.
  const studio=$("studio"), studioBody=$("studio-body");
  let studioBusy=false;
  function studioText(tag,value,parent=studioBody){
    const node=document.createElement(tag);
    node.textContent=value;
    parent.append(node);
    return node;
  }
  function line(label){
    const row=studioText("div","");
    row.className="studio-line";
    if(label) studioText("span",label,row);
    return row;
  }
  async function studioRun(fn){
    if(studioBusy) return;
    studioBusy=true;
    $("studio-error").textContent="";
    try { await fn(); }
    catch(e) { $("studio-error").textContent=e.message; setSendStatus(e.message); }
    finally { studioBusy=false; }
  }
  function studioButton(row,label,fn,primary=false){
    const b=studioText("button",label,row);
    if(primary) b.className="primary";
    b.onclick=()=>studioRun(fn);
    return b;
  }
  function studioPage(title){
    studio.className="";
    studioBody.replaceChildren();
    $("studio-title").textContent=title;
    if(!studio.open) studio.showModal();
  }
  $("studio-close").onclick=()=>{if(!studioBusy)studio.close();};
  studio.oncancel=e=>{if(studioBusy)e.preventDefault();};

  const versions=async args=>(await callTool("project_versions",args)).structuredContent;
  async function displayRevision(args){
    const data=await versions(args);
    teardownPaint();
    applyState(data);
    studio.close();
    setSendStatus("已打开「"+data.activeDocument.name+"」");
  }
  function localTime(at){return new Date(at).toLocaleString("zh-CN",{hour12:false});}
  /** 会话项目 = Agent 会话目录里的项目，不是独立本地项目文件夹。 */
  async function openSessionLibrary(){
    const legacy=await rpcTool("bitmap_workspace",{action:"legacy"});
    await loadPixels(legacy.structuredContent);
    applyState(legacy.structuredContent);
    await showSessionList();
  }
  async function showSessionList(){
    studioPage("会话项目");
    studioText("small","Agent 会话目录下的项目（会话项目，不是独立本地项目）。选中一个即可切换工作台。");
    const r=await rpcTool("list_bitmap_sessions");
    const list=r.structuredContent?.sessions||[];
    if(!list.length) studioText("p","暂无会话项目。先用 Agent 生成图片，或从「打开项目」回到本地项目。");
    for(const item of list){
      const row=line(item.hash.slice(0,10)+"…");
      studioText("small",item.imageCount+" 张图 · "+localTime(item.mtime)+(item.current?" · 当前":""),row);
      studioButton(row,"打开",async()=>{
        const opened=await rpcTool("select_bitmap_session",{sessionHash:item.hash});
        await loadPixels(opened.structuredContent);
        applyState(opened.structuredContent);
        studio.close();
        setSendStatus("已打开会话项目 "+item.hash.slice(0,10)+"…");
      },true);
      studioButton(row,"删除",()=>confirmDeleteSession(item)).className="danger";
    }
  }
  function confirmDeleteSession(item){
    studioPage("删除"+(item.current?"当前":"")+"会话项目？");
    studioText("p","将永久删除以下目录及全部内容，包括原始图、草稿和未保存的编辑。此操作无法撤销。");
    studioText("code",item.directory).className="session-path";
    studioText("p",item.imageCount+" 张图 · "+localTime(item.mtime));
    const row=line();
    studioButton(row,"取消",showSessionList).focus();
    studioButton(row,"永久删除",async()=>{
      const r=await rpcTool("delete_bitmap_session",{sessionHash:item.hash,stamp:item.stamp,confirm:true},60000);
      const next=r.structuredContent;
      if(sessionHash===item.hash || sessionHash!==next.sessionHash){
        teardownPaint();
        await loadPixels(next);
        applyState(next);
      }
      setSendStatus("已删除会话项目 "+item.hash.slice(0,10)+"…");
      await showSessionList();
    }).className="danger";
  }
  async function openHistory(){
    studioPage("历史版本 · "+(currentDoc()?.name||"未打开项目"));
    if(!currentDoc()){studioText("p","先从项目库打开项目。");return;}
    const h=await versions({action:"history"});
    const bar=line("");
    const name=studioText("input","",bar);
    name.placeholder="快照名称";name.maxLength=80;
    studioButton(bar,"创建快照",async()=>{
      await versions({action:"snapshot",label:name.value});
      await openHistory();
    },true);
    studioText("small","最近 100 个编辑版本。命名快照单独保留，恢复会新增一个版本。");
    for(const [title,items] of [["命名快照",h.snapshots],["编辑记录",h.versions],["其他分支",h.branches]]){
      if(!items?.length)continue;
      studioText("h4",title);
      for(const v of items){
        const row=line(v.label);
        studioText("small",localTime(v.at),row);
        if(v.id===h.current) studioText("strong","当前",row);
        else studioButton(row,"恢复",()=>displayRevision({action:"restore",versionId:v.id}));
      }
    }
  }
  async function studioStart(fn){
    if(text.items.length) await bakeTexts({reason:"save"});
    if(paint.session || maskTarget) setTool(null);
    await fn();
  }
  $("library-open").onclick=()=>studioRun(()=>studioStart(openSessionLibrary));

  function maskPoints(l){
    if(!selection?.points?.length) throw Error("请先在画布绘制矩形、多边形或手绘选区");
    let pts=selection.points;
    if(selection.kind==="rect"){
      const [[x,y],[r,b]]=pts;
      pts=[[x,y],[r,y],[r,b],[x,b]];
    }
    const transform=layerNodes.get(l.index).getTransform().copy().invert();
    return downsample(pts,600).map(([x,y])=>{
      const p=transform.point({x,y});
      return [p.x,p.y];
    });
  }
  function showEffects(mode,focusId=null){
    const stack=mode==="stack", updating=stack && focusId!=null;
    if(stack&&flatten){flatten=false;syncVisibility();}
    const l=findLayer(selectedIndex)||(stack?docLayers().at(-1):null);
    if(!l || !currentDoc()?.layerIndexes.includes(l.index)) throw Error("请先在左侧选择目标图层");
    const fx=l.effects||{};
    if(fx.stackAdjustment&&!stack&&mode!=="mask")throw Error("请选择内容图层");
    if(updating && l.locked)throw Error("请先解锁调整图层");
    const titles={mask:fx.stackAdjustment?"调整图层蒙版":"图层蒙版",adjust:"图层调整",stack:updating?"调整图层":"在此层上方添加调整图层",smart:"智能对象"};
    studioPage(titles[mode]+" · "+l.name);
    if(stack||mode==="adjust")studio.className="adjust-dialog";
    async function change(action,params={}){
      const r=await callTool("layer_effects",{index:l.index,action,...params});
      applyState(r.structuredContent);
      if(stack||action==="adjust"){studio.close();return;}
      showEffects(mode);
    }
    const hasBelow=currentDoc().layerIndexes.indexOf(l.index)>0;
    let below=!fx.stackAdjustment && !fx.clipped && (fx.mask?!!fx.mask.below:hasBelow);
    function maskColors(owner,id){
      const selected=!!selection?.points?.length;
      const row=line((owner.mask?"替换":"创建")+(selected?" · 选区":" · 整层"));
      for(const [color,label] of [["black","黑色蒙版"],["white","白色蒙版"]]){
        const black=color==="black";
        const b=studioButton(row,label,async()=>{
          const args={index:l.index,action:"mask",color,...(id?{id}:{below})};
          if(selected)args.points=maskPoints(l);
          const r=await callTool("layer_effects",args);
          applyState(r.structuredContent);
          studio.close();
          if(!l.locked && layerShown(l) && (!id||owner.enabled)){
            setTool("brush",black?"reveal":"hide",id);
            setSendStatus(label+"已应用 · "+(black?"白笔恢复":"黑笔隐藏")+" · X 切换黑白笔");
          }else setSendStatus("已应用"+label+"，请启用调整并显示、解锁图层后涂抹");
        });
        b.className="mask-"+color;
        b.title=(selected?(black?"选区内隐藏，外部显示":"选区内显示，外部隐藏"):(black?"全部隐藏":"全部显示"))+(owner.mask?"，替换原蒙版及笔触":"");
      }
    }
    if(mode==="mask"){
      studioText("small",selection?.points?.length?"黑色隐藏选区内、显示外部，白色相反。创建后可反相。":"黑色隐藏整层，白色显示整层。也可以先绘制选区。");
      if(!fx.stackAdjustment&&!fx.clipped&&(hasBelow||fx.mask?.below)){
        const scope=line("作用范围");
        const select=studioText("select","",scope);
        for(const [value,label] of [["all","当前层及下方图层"],["self","仅当前层"]]){
          studioText("option",label,select).value=value;
        }
        select.value=below?"all":"self";
        select.onchange=()=>studioRun(async()=>{
          below=select.value==="all";
          if(fx.mask)await change("maskScope",{below});
        });
        studioText("small","跨层蒙版在当前图层边界内生效。切换范围保留原有笔触。");
      }
      maskColors(fx);
      const brushes=line("画笔");
      for(const [mode,label] of [["hide","黑笔隐藏"],["reveal","白笔恢复"]]){
        studioButton(brushes,label,async()=>{
          if(l.locked||!layerShown(l))throw Error("请先解锁并显示图层");
          if(!fx.mask && below){
            const r=await callTool("layer_effects",{index:l.index,action:"mask",color:mode==="hide"?"white":"black",below});
            applyState(r.structuredContent);
          }
          studio.close();setTool("brush",mode);
        },mode===(fx.mask?.invert?"reveal":"hide"));
      }
      const row=line(fx.mask?(fx.mask.enabled?"已启用":"已停用"):"尚未添加");

      if(fx.mask){
        studioButton(row,"反相",()=>change("invertMask"));
        studioButton(row,fx.mask.enabled?"停用":"启用",()=>change("toggleMask"));
        studioButton(row,"移除",()=>change("removeMask"));
      }
    }else if(stack || mode==="adjust"){
      studioText("small",stack?"影响下方全部可见图层。每层一种调整，左侧编辑蒙版，右侧编辑参数。":"仅作用于当前内容图层。");
      let editing=updating?{values:fx.stackAdjustment}:null,frame=0,previewNode=null;
      const groups=new Map();
      const field=(key,element)=>{
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(element);
        return element;
      };
      let kind;
      if(stack){
        kind=studioText("select","",line("调色参数"));
        for(const key of ["brightness","contrast","saturation","hue","levels","curves"])
          studioText("option",ADJ_LABELS[key],kind).value=key;
        kind.value=updating?Object.keys(fx.stackAdjustment)[0]:"brightness";
        kind.disabled=updating;
      }
      let curvePts=null,curveCanvas=null,curveHint=null,curveDrag=null;
      const schedule=()=>{if(!frame)frame=requestAnimationFrame(preview);};
      const readLevels=()=>({
        black:Number(levelControls.black.value)/100,
        white:Number(levelControls.white.value)/100,
        gamma:Number(levelControls.gamma.value)/100
      });
      const curveCustom=()=>{
        if(!curvePts||curvePts.length<2)return false;
        return curvePts.length>2||curvePts.some(([x,y])=>Math.abs(x-y)>0.002);
      };
      const readValues=()=>{
        const values={...editing?.values,...Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,Number(v.value)/(k==="hue"?1:100)]))};
        const lv=readLevels();
        if(lv.black>0.0005||lv.white<0.9995||Math.abs(lv.gamma-1)>0.0005)values.levels=lv;
        else delete values.levels;
        if(curveCustom())values.curves=curvePts.map(([x,y])=>[Math.round(x*1000)/1000,Math.round(y*1000)/1000]).sort((a,b)=>a[0]-b[0]);
        else delete values.curves;
        if(stack){
          const key=kind.value;
          return {[key]:key==="levels"?lv:key==="curves"?(values.curves||[[0,0],[1,1]]):values[key]};
        }
        return values;
      };
      function preview(){
        frame=0;
        const node=layerNodes.get(l.index);
        if(!node||!studio.open||findLayer(l.index)!==l)return;
        const items=fx.adjustments||[],values=readValues();
        if(stack){
          if(updating)node.tone=values;
          else {
            if(!previewNode){
              previewNode=stackToneNode({visible:true,index:-1,effects:{stackAdjustment:values}});
              canvasGroup.add(previewNode);
              previewNode.zIndex(node.zIndex()+1);
            }
            previewNode.tone=values;
          }
          imageLayer.batchDraw();
          return;
        }
        const adjustments=editing?items.map(a=>a.id===editing.id?{...a,values}:a):[...items,{enabled:true,values}];
        applyLayerVisual(node,{...l,effects:{...fx,adjustments}});
        node.getLayer()?.batchDraw();
      }
      studio.onclose=()=>{
        if(frame)cancelAnimationFrame(frame);
        studio.onclose=null;
        const node=layerNodes.get(l.index);
        if(previewNode){previewNode.destroy();imageLayer.batchDraw();}
        if(node && findLayer(l.index)===l){
          if(stack){if(updating)node.tone=fx.stackAdjustment;}
          else applyLayerVisual(node,l);
          node.getLayer()?.batchDraw();
        }
      };
      const controls={},levelControls={};
      for(const key of ["brightness","contrast","saturation","hue"]){
        const row=field(key,line(ADJ_LABELS[key]));
        const slider=studioText("input","",row);
        const max=key==="hue"?180:100;
        slider.type="range";slider.min=-max;slider.max=max;slider.value=0;
        const val=studioText("output","0",row);
        slider._sync=()=>{val.textContent=slider.value+(key==="hue"?"°":"%");};
        slider.oninput=()=>{slider._sync();schedule();};
        controls[key]=slider;
      }
      // 色阶：黑场 / 白场 / 中间调（gamma）
      field("levels",studioText("h4","色阶"));
      for(const [key,label,min,max,step,def,fmt] of [
        ["black","黑场",0,100,1,0,v=>Math.round(v)+"%"],
        ["white","白场",0,100,1,100,v=>Math.round(v)+"%"],
        ["gamma","中间调",20,300,5,100,v=>(v/100).toFixed(2)],
      ]){
        const row=field("levels",line(label));
        const slider=studioText("input","",row);
        slider.type="range";slider.min=min;slider.max=max;slider.step=step;slider.value=def;
        const val=studioText("output",fmt(def),row);
        slider.oninput=()=>{val.textContent=fmt(Number(slider.value));schedule();};
        slider._sync=()=>{val.textContent=fmt(Number(slider.value));};
        levelControls[key]=slider;
      }
      // 曲线：点击加点、拖动改点、右键/双击删点；y 轴向上代表输出亮度
      field("curves",studioText("h4","曲线"));
      function drawCurve(){
        if(!curveCanvas)return;
        const c=curveCanvas.getContext?.("2d");
        if(!c)return;
        const W=curveCanvas.width,H=curveCanvas.height;
        c.clearRect(0,0,W,H);
        c.fillStyle="#1b1b1b";c.fillRect(0,0,W,H);
        c.strokeStyle="#333";c.lineWidth=1;
        for(let i=1;i<4;i++){
          const gx=Math.round(W*i/4)+0.5,gy=Math.round(H*i/4)+0.5;
          c.beginPath();c.moveTo(gx,0);c.lineTo(gx,H);c.stroke();
          c.beginPath();c.moveTo(0,gy);c.lineTo(W,gy);c.stroke();
        }
        c.strokeStyle="#555";c.setLineDash?.([4,4]);
        c.beginPath();c.moveTo(0,H);c.lineTo(W,0);c.stroke();
        c.setLineDash?.([]);
        const pts=curvePts&&curvePts.length>=2?curvePts:[[0,0],[1,1]];
        const px=x=>x*W,py=y=>H-y*H;
        c.strokeStyle="#ffc94d";c.lineWidth=2;c.beginPath();
        for(let i=0;i<=128;i++){
          const x=i/128,y=clamp01(evalCurve(pts,x));
          if(i===0)c.moveTo(px(x),py(y));else c.lineTo(px(x),py(y));
        }
        c.stroke();
        for(let i=0;i<pts.length;i++){
          c.beginPath();c.arc(px(pts[i][0]),py(pts[i][1]),curveDrag?.index===i?5:4,0,Math.PI*2);
          c.fillStyle=curveDrag?.index===i?"#fff":"#ffc94d";c.fill();
          c.strokeStyle="#222";c.lineWidth=1;c.stroke();
        }
        if(curveHint)curveHint.textContent=(curvePts?"控制点 "+(curvePts.length-2)+" 个":"默认直线")+" · 点击添加 · 拖动调整 · 右键/双击删除";
      }
      function setupCurve(canvas){
        curveCanvas=canvas;
        const pos=e=>{
          const r=canvas.getBoundingClientRect();
          return [clamp01((e.clientX-r.left)/Math.max(1,r.width)),clamp01(1-(e.clientY-r.top)/Math.max(1,r.height))];
        };
        const nearest=(x,y)=>{
          if(!curvePts)return -1;
          const r=canvas.getBoundingClientRect(),sx=r.width||canvas.width,sy=r.height||canvas.height;
          let best=-1,bd=14;
          curvePts.forEach((p,i)=>{
            const d=Math.hypot((p[0]-x)*sx,(p[1]-y)*sy);
            if(d<bd){bd=d;best=i;}
          });
          return best;
        };
        const start=e=>{
          e.preventDefault?.();
          const [x,y]=pos(e);
          let idx=nearest(x,y);
          if(idx<0){
            if(!curvePts)curvePts=[[0,0],[1,1]];
            const nx=Math.min(0.995,Math.max(0.005,x));
            curvePts.push([nx,y]);
            curvePts.sort((a,b)=>a[0]-b[0]);
            idx=curvePts.findIndex(p=>p[0]===nx&&p[1]===y);
          }
          curveDrag={index:idx,pointerId:e.pointerId};
          canvas.setPointerCapture?.(e.pointerId);
          drawCurve();
        };
        const move=e=>{
          if(!curveDrag||!curvePts)return;
          const i=curveDrag.index,[x,y]=pos(e),p=curvePts[i];
          if(i===0||i===curvePts.length-1){
            p[1]=y; // 端点 x 固定 0 / 1，只改输出
          }else{
            const min=curvePts[i-1][0]+0.004,max=curvePts[i+1][0]-0.004;
            p[0]=Math.min(max,Math.max(min,x));
            p[1]=y;
          }
          drawCurve();schedule();
        };
        const end=e=>{
          if(!curveDrag)return;
          curveDrag=null;
          canvas.releasePointerCapture?.(e.pointerId);
          drawCurve();schedule();
        };
        const removeAt=e=>{
          if(!curvePts||curvePts.length<=2)return false;
          const [x,y]=pos(e);
          const idx=nearest(x,y);
          if(idx<=0||idx>=curvePts.length-1)return false;
          curvePts.splice(idx,1);
          drawCurve();schedule();
          return true;
        };
        canvas.addEventListener?.("pointerdown",start);
        canvas.addEventListener?.("pointermove",move);
        canvas.addEventListener?.("pointerup",end);
        canvas.addEventListener?.("pointercancel",end);
        canvas.addEventListener?.("dblclick",e=>{e.preventDefault?.();removeAt(e);});
        canvas.addEventListener?.("contextmenu",e=>{if(removeAt(e))e.preventDefault?.();});
      }
      const curveWrap=studioText("div","");
      curveWrap.className="curve-wrap";
      curveCanvas=document.createElement("canvas");
      curveCanvas.className="curve-editor";
      curveCanvas.width=288;curveCanvas.height=168;
      curveWrap.append(curveCanvas);
      field("curves",curveWrap);
      const curveRow=field("curves",line(""));
      curveHint=studioText("small","",curveRow);
      curveHint.className="curve-hint";
      studioButton(curveRow,"重置曲线",()=>{curvePts=null;drawCurve();schedule();});
      setupCurve(curveCanvas);
      drawCurve();
      const syncAdjustInputs=()=>{
        const v=editing?.values||{};
        for(const [k,c] of Object.entries(controls)){c.value=Math.round((v[k]||0)*(k==="hue"?1:100));c._sync?.();}
        const lv=v.levels||{black:0,white:1,gamma:1};
        levelControls.black.value=Math.round((lv.black??0)*100);
        levelControls.white.value=Math.round((lv.white??1)*100);
        levelControls.gamma.value=Math.round((lv.gamma??1)*100);
        for(const c of Object.values(levelControls))c._sync?.();
        curvePts=v.curves?v.curves.map(p=>[Number(p[0])||0,Number(p[1])||0]):null;
        drawCurve();schedule();
      };
      if(stack){
        kind.onchange=()=>{
          for(const [key,elements] of groups)for(const el of elements)el.hidden=key!==kind.value;
          schedule();
        };
        syncAdjustInputs();kind.onchange();
        studioButton(line(""),updating?"保存参数":"添加调整图层",()=>change(updating?"setAdjustmentLayer":"addAdjustmentLayer",{values:readValues()}),true);
        return;
      }
      const add=studioButton(line(""),"添加本层调整",()=>change("adjust",{
        ...(editing?{id:editing.id}:{}),
        values:readValues()
      }),true);
      for(const [i,item] of (fx.adjustments||[]).entries()){
        const row=line("调整 "+(i+1)+" · "+adjustmentLabels(item.values).join(" "));
        function editItem(){
          editing=item;add.textContent="更新调整 "+(i+1);
          syncAdjustInputs();
        }
        studioButton(row,"编辑",editItem);
        if(item.id===focusId)editItem();
        maskColors(item,item.id);
        if(item.mask){
          studioButton(row,"反相蒙版",()=>change("invertMask",{id:item.id}));
          studioButton(row,item.mask.enabled?"停用蒙版":"启用蒙版",()=>change("toggleMask",{id:item.id}));
          studioButton(row,"重置蒙版",()=>change("removeMask",{id:item.id}));
        }
        studioButton(row,item.enabled?"停用":"启用",()=>change("toggleAdjustment",{id:item.id}));
        studioButton(row,"移除",()=>change("removeAdjustment",{id:item.id}));
      }
    }else{
      studioText("small","保留转换时的原件。替换内容后仍可恢复原件，图层位置和效果保留。");
      const row=line(fx.original?"原件已保护":"普通图层");
      if(!fx.original) studioButton(row,"转为智能对象",()=>change("smart"),true);
      else {
        const input=studioText("input","",row);
        input.type="file";input.accept="image/png,image/jpeg,image/webp";input.hidden=true;
        input.onchange=()=>studioRun(async()=>{
          const file=input.files[0]; if(!file)return;
          const r=await callTool("replace_layer_image",{index:l.index,dataUrl:await readFileAsDataUrl(file)});
          applyState(r.structuredContent);showEffects(mode);
        });
        studioButton(row,"替换内容",()=>input.click(),true);
        studioButton(row,"恢复原件",()=>change("restoreOriginal"));
        studioButton(row,"解除保护",()=>change("detach"));
      }
    }
  }
  for(const mode of ["mask","adjust","stack","smart"]) $("fx-"+mode).onclick=()=>studioRun(()=>studioStart(()=>showEffects(mode)));

  boot();
})();

