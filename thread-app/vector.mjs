/**
 * 矢量图层的「元素模型」——纯函数，不碰文件系统，前后端各有一份同构实现。
 *
 * 一个矢量图层 = 一份 SVG + 一个图形模型。模型 JSON 内嵌在
 * `<desc id="mskit-vector">` 里，结构是 `{ v:1, w, h, elements:[…] }`；
 * 每个元素带一个稳定的 `id`（如 `e3`），Agent 与界面都用它定位「要改哪一个图形」。
 *
 * 元素类型与字段（与 app.js 的 drawVectorElement / elementToSvg 一一对应）：
 *   path    { pts:[[x,y]…], stroke, width, alpha }
 *   rect    { x, y, w, h, fill, grad?, stroke, sw, alpha }   fill 为纯色；grad 存在时优先渲染渐变填充
 *   ellipse { cx, cy, rx, ry, fill, grad?, stroke, sw, alpha }
 *     grad: { kind:"linear"|"radial", x1,y1,x2,y2,r, from, to } —— 填充/渐变工具作用于选中图形时写入
 *   line    { x1, y1, x2, y2, stroke, sw, alpha }
 *   polygon { pts:[[x,y]…], holes?:[[[x,y]…]…], fill, grad?, stroke, sw, alpha }
 *             —— 三角形是恰好 3 个点的 polygon；多边形是 3 个以上的 polygon。
 *   gradient{ kind:"linear"|"radial", x, y, w, h, x1, y1, x2, y2, r, from, to, alpha }
 *   text    { x, y, props:{…}, bbox:{x,y,width,height}?, svg:"<原样标记>" }
 *
 * 位移用 `tx` / `ty`（相对原始位置的平移），序列化时包一层
 * `<g transform="translate(tx ty)">`——这样任何类型（含无法在服务端重排版的中文文字）
 * 都能平移而不需要重新排版。
 * 旋转用 `rot`（度）+ `rcx/rcy`（旋转中心，图层像素坐标；缺省为元素几何中心），
 * 位移与旋转合在同一层 <g transform> 里。变形/布尔运算见文件末尾的导出函数。
 */

export const VECTOR_TYPES = ["path", "rect", "ellipse", "line", "polygon", "gradient", "text"];

const round1 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

export function escapeXmlText(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function unescapeXmlText(text) {
  return String(text).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

/** 从 SVG 文本解析出模型；没有内嵌模型时返回空模型（调用方决定是否可编辑）。 */
export function parseVectorModel(svgText, fallbackW = 512, fallbackH = 512) {
  const model = { v: 1, w: Math.max(1, Math.round(fallbackW || 512)), h: Math.max(1, Math.round(fallbackH || 512)), elements: [], embedded: false };
  const svg = String(svgText || "");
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
      if (Array.isArray(json?.elements)) model.elements = json.elements;
      if (Number(json?.w) > 0) model.w = Math.round(Number(json.w));
      if (Number(json?.h) > 0) model.h = Math.round(Number(json.h));
      model.embedded = true;
    } catch { /* 只有画面没有模型：当空层处理，别把整层弄丢 */ }
  }
  return normalizeModel(model);
}

/**
 * 补齐 id 与默认值。缺 id 的元素按出现顺序分配最小的空闲 `e<k>`，
 * 所以同一份模型每次规范化结果一致（前后端、多次调用之间都稳定）。
 */
export function normalizeModel(model) {
  const out = {
    v: 1,
    w: Math.max(1, Math.round(num(model?.w, 512))),
    h: Math.max(1, Math.round(num(model?.h, 512))),
    elements: Array.isArray(model?.elements) ? model.elements.filter((e) => e && VECTOR_TYPES.includes(e.t)) : [],
    // 是否内嵌过模型：规范化不改这个事实，否则元素级编辑会误判成「外部 SVG」
    embedded: model?.embedded === true,
  };
  const used = new Set(out.elements.map((e) => e.id).filter(Boolean));
  let next = 0;
  for (const el of out.elements) {
    if (!el.id) {
      while (used.has(`e${next}`)) next++;
      el.id = `e${next}`;
      used.add(el.id);
      next++;
    }
    if (el.tx === undefined) el.tx = 0;
    if (el.ty === undefined) el.ty = 0;
  }
  return out;
}

export function nextElementId(model) {
  const used = new Set((model?.elements || []).map((e) => e.id));
  let i = 0;
  while (used.has(`e${i}`)) i++;
  return `e${i}`;
}

export function findElement(model, elementId) {
  const id = String(elementId || "");
  return (model?.elements || []).find((e) => e.id === id) || null;
}

export function elementIndex(model, elementId) {
  const id = String(elementId || "");
  return (model?.elements || []).findIndex((e) => e.id === id);
}

/** 元素包围盒（含 tx/ty 位移），取不到时返回 null。 */
export function elementBBox(el) {
  if (!el) return null;
  const dx = num(el.tx), dy = num(el.ty);
  let box = null;
  if (el.t === "path") {
    const pts = Array.isArray(el.pts) ? el.pts : [];
    if (!pts.length) return null;
    const xs = pts.map((p) => num(p[0])), ys = pts.map((p) => num(p[1]));
    const half = Math.max(0.5, num(el.width, 2)) / 2;
    box = { x: Math.min(...xs) - half, y: Math.min(...ys) - half, width: Math.max(...xs) - Math.min(...xs) + half * 2, height: Math.max(...ys) - Math.min(...ys) + half * 2 };
  } else if (el.t === "rect" || el.t === "gradient") {
    box = { x: num(el.x), y: num(el.y), width: Math.max(0.5, num(el.w)), height: Math.max(0.5, num(el.h)) };
  } else if (el.t === "ellipse") {
    box = { x: num(el.cx) - num(el.rx), y: num(el.cy) - num(el.ry), width: Math.max(0.5, num(el.rx) * 2), height: Math.max(0.5, num(el.ry) * 2) };
  } else if (el.t === "polygon") {
    const pts = Array.isArray(el.pts) ? el.pts : [];
    if (pts.length < 2) return null;
    const xs = pts.map((p) => num(p[0])), ys = pts.map((p) => num(p[1]));
    const half = Math.max(0, num(el.sw)) / 2;
    box = { x: Math.min(...xs) - half, y: Math.min(...ys) - half, width: Math.max(...xs) - Math.min(...xs) + half * 2, height: Math.max(...ys) - Math.min(...ys) + half * 2 };
  } else if (el.t === "line") {
    const x1 = num(el.x1), y1 = num(el.y1), x2 = num(el.x2), y2 = num(el.y2), half = Math.max(0.5, num(el.sw, 2)) / 2;
    box = { x: Math.min(x1, x2) - half, y: Math.min(y1, y2) - half, width: Math.abs(x2 - x1) + half * 2, height: Math.abs(y2 - y1) + half * 2 };
  } else if (el.t === "text") {
    const b = el.bbox;
    if (!b) return null;
    box = { x: num(b.x), y: num(b.y), width: Math.max(1, num(b.width)), height: Math.max(1, num(b.height)) };
  }
  if (!box) return null;
  return { x: round1(box.x + dx), y: round1(box.y + dy), width: round1(box.width), height: round1(box.height) };
}

/** 一句话描述，给 Agent 看（不知道元素长什么样时靠它决定改哪个）。 */
export function describeElement(el, index) {
  const bbox = elementBBox(el);
  const base = {
    elementId: el.id,
    elementIndex: index,
    ...(el.groupId?{groupId:el.groupId}:{}),
    type: el.t,
    bbox,
    moved: num(el.tx) || num(el.ty) ? { dx: round1(num(el.tx)), dy: round1(num(el.ty)) } : null,
  };
  if (el.t === "text") {
    const p = el.props || {};
    return {
      ...base,
      text: String(p.text ?? p.value ?? "").slice(0, 80) || null,
      color: p.color || null,
      fontSize: num(p.fontSize) || null,
      fontFamily: p.fontFamily || null,
    };
  }
  if (el.t === "path") return { ...base, stroke: el.stroke || null, strokeWidth: num(el.width, 2), pointCount: (el.pts || []).length };
  if (el.t === "polygon") return {
    ...base, fill: el.fill || null, stroke: el.stroke || null, strokeWidth: el.sw ? num(el.sw) : null,
    pointCount: (el.pts || []).length, holeCount: (el.holes || []).length, rotation: num(el.rot),
  };
  if (el.t === "gradient") return { ...base, kind: el.kind || "linear", from: el.from || null, to: el.to || null };
  return { ...base, fill: el.fill || null, stroke: el.stroke || null, strokeWidth: el.t === "line" ? num(el.sw, 2) : (el.sw ? num(el.sw) : null) };
}

const OP = (el) => (Number.isFinite(el.alpha) && el.alpha < 1 ? ` opacity="${round1(el.alpha)}"` : "");

/** 多个环拼成一条 SVG path（外环 + 洞，配合 fill-rule="evenodd"）。 */
function ringPath(pts) {
  if (!Array.isArray(pts) || !pts.length) return "";
  return pts.map((p, i) => `${i ? "L" : "M"}${round1(p[0])} ${round1(p[1])}`).join(" ") + " Z";
}

/** 元素几何中心（不含 tx/ty 位移），旋转默认绕它进行。 */
export function elementCenter(el) {
  if (!el) return { x: 0, y: 0 };
  if (Number.isFinite(num(el.rcx, NaN)) && Number.isFinite(num(el.rcy, NaN)) && (el.rcx !== undefined || el.rcy !== undefined)) {
    return { x: num(el.rcx), y: num(el.rcy) };
  }
  const b = elementBBox({ ...el, tx: 0, ty: 0 });
  return b ? { x: round1(b.x + b.width / 2), y: round1(b.y + b.height / 2) } : { x: 0, y: 0 };
}

/** 位移 + 旋转的合成 transform。位移在外层，旋转在几何中心周围。 */
function elementTransform(el) {
  const dx = num(el.tx), dy = num(el.ty);
  const rot = num(el.rot);
  const parts = [];
  if (dx || dy) parts.push(`translate(${round1(dx)} ${round1(dy)})`);
  if (rot) {
    const c = elementCenter(el);
    parts.push(`translate(${round1(c.x)} ${round1(c.y)})`, `rotate(${round1(rot)})`, `translate(${-round1(c.x)} ${-round1(c.y)})`);
  }
  if (el.t==="text" && Array.isArray(el.textMatrix) && el.textMatrix.length===4 && el.textMatrix.every(Number.isFinite)) {
    const [a,d,x,y]=el.textMatrix;
    parts.push("matrix("+[a,0,0,d,x,y].join(" ")+")");
  }
  return parts.length ? ` transform="${parts.join(" ")}"` : "";
}

/** 单个元素 → SVG 标记。文字用保存时的原样快照（服务端没有排版能力，不能重算）。 */
export function elementSvg(el) {
  const inner = elementInner(el);
  if (!inner) return "";
  const tr = elementTransform(el);
  return tr ? `<g${tr}>${inner}</g>` : inner;
}

/** 图形级渐变填充的 <defs>（与 app.js 的 gradSvgDefs 一一对应）。 */
function gradDefs(id, g) {
  const stops = `<stop offset="0" stop-color="${g.from || "#ffffff"}"/><stop offset="1" stop-color="${g.to || "#000000"}"/>`;
  return g.kind === "radial"
    ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(num(g.x1))}" cy="${round1(num(g.y1))}" r="${round1(Math.max(1, num(g.r, 1)))}">${stops}</radialGradient>`
    : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(num(g.x1))}" y1="${round1(num(g.y1))}" x2="${round1(num(g.x2))}" y2="${round1(num(g.y2))}">${stops}</linearGradient>`;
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

function elementInner(el) {
  const op = OP(el);
  if (el.t === "path") return inkMarkup(el,op);
  if (el.t === "rect" || el.t === "ellipse") {
    const g = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
    const gid = `gf-${el.id || "x"}`;
    const defs = g ? `<defs>${gradDefs(gid, g)}</defs>` : "";
    const fill = g ? `url(#${gid})` : (el.fill || "none");
    const stroke = el.stroke ? ` stroke="${el.stroke}" stroke-width="${round1(num(el.sw))}"` : "";
    const shape = el.t === "rect"
      ? `<rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(Math.max(0.5, num(el.w)))}" height="${round1(Math.max(0.5, num(el.h)))}" fill="${fill}"${stroke}${op}/>`
      : `<ellipse cx="${round1(el.cx)}" cy="${round1(el.cy)}" rx="${round1(Math.max(0.5, num(el.rx)))}" ry="${round1(Math.max(0.5, num(el.ry)))}" fill="${fill}"${stroke}${op}/>`;
    return defs + shape;
  }
  if (el.t === "polygon") {
    const pts = Array.isArray(el.pts) ? el.pts : [];
    if (pts.length < 2) return "";
    const g = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
    const gid = `gf-${el.id || "x"}`;
    const defs = g ? `<defs>${gradDefs(gid, g)}</defs>` : "";
    const fill = g ? `url(#${gid})` : (el.fill || "none");
    const d = ringPath(pts) + (Array.isArray(el.holes) ? el.holes.filter((h) => Array.isArray(h) && h.length >= 3).map(ringPath).join(" ") : "");
    const stroke = el.stroke ? ` stroke="${el.stroke}" stroke-width="${round1(num(el.sw))}"` : "";
    return `${defs}<path d="${d}" fill="${fill}" fill-rule="evenodd"${stroke} stroke-linejoin="round"${op}/>`;
  }
  if (el.t === "line") {
    return `<line x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}"`
      + ` stroke="${el.stroke || "#000000"}" stroke-width="${round1(num(el.sw, 2))}" stroke-linecap="round"${op}/>`;
  }
  if (el.t === "gradient") {
    const id = `grad-${el.id || "x"}`;
    const stops = `<stop offset="0" stop-color="${el.from || "#ffffff"}"/><stop offset="1" stop-color="${el.to || "#000000"}"/>`;
    const paint = el.kind === "radial"
      ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(el.x1)}" cy="${round1(el.y1)}" r="${round1(Math.max(1, num(el.r, 1)))}">${stops}</radialGradient>`
      : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}">${stops}</linearGradient>`;
    return `<defs>${paint}</defs><rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(Math.max(0.5, num(el.w)))}" height="${round1(Math.max(0.5, num(el.h)))}" fill="url(#${id})"${op}/>`;
  }
  if (el.t === "text") {
    // 文字：原样快照。没有快照说明是旧模型或外部 SVG，返回空（调用方会拦下来，避免丢字）。
    return typeof el.svg === "string" && el.svg.trim() ? el.svg : "";
  }
  return "";
}

/** 模型 → SVG（落盘内容）。desc 里存整份模型，供下次继续矢量编辑。 */
export function vectorSvgText(model) {
  const m = normalizeModel(model);
  const w = Math.max(1, Math.round(m.w));
  const h = Math.max(1, Math.round(m.h));
  let body="",activeGroup=null;
  for (const el of m.elements) {
    const group=typeof el.groupId==="string"&&el.groupId?el.groupId:null;
    // 不相邻的成员用相同的标识分段输出，保持与未入组对象的绘制顺序。
    if (group!==activeGroup) {
      if (activeGroup) body+="</g>";
      if (group) body+='<g data-mskit-group="'+escapeXmlText(group)+'">';
      activeGroup=group;
    }
    body+=elementSvg(el)||"";
  }
  if(activeGroup)body+="</g>";
  const json = JSON.stringify({ v: 1, w, h, elements: m.elements });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    + `<desc id="mskit-vector">${escapeXmlText(json)}</desc>${body}</svg>`;
}

/** 用模型自身的元素拼一遍，看会不会丢内容：文字元素必须有快照。 */
export function missingSnapshots(model) {
  return (model?.elements || []).filter((el) => el.t === "text" && !(typeof el.svg === "string" && el.svg.trim())).map((el) => el.id);
}

// ---- 元素级变更（供 MCP 工具调用；都直接改传入的 model） ----

const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|none|transparent|[a-zA-Z]{3,20})$/;
function ensureColor(value, field) {
  const v = String(value).trim();
  if (!COLOR_RE.test(v)) throw new Error(`${field} 不是合法颜色：${value}`);
  return v;
}

/** 支持的补丁字段（按类型），未知字段直接报错，避免「以为改了其实没改」。 */
const PATCH_FIELDS = {
  rect: ["x", "y", "width", "height", "fill", "grad", "stroke", "strokeWidth", "opacity", "rotation"],
  ellipse: ["cx", "cy", "rx", "ry", "fill", "grad", "stroke", "strokeWidth", "opacity", "rotation"],
  line: ["x1", "y1", "x2", "y2", "stroke", "strokeWidth", "opacity", "rotation"],
  polygon: ["fill", "grad", "stroke", "strokeWidth", "opacity", "points", "holes", "rotation"],
  path: ["stroke", "strokeWidth", "opacity", "points"],
  gradient: ["x", "y", "width", "height", "x1", "y1", "x2", "y2", "r", "from", "to", "kind", "opacity"],
  text: ["fill", "stroke", "strokeWidth", "opacity"],
};

/** 图形级渐变填充：{ kind, x1, y1, x2, y2, r, from, to }；null/空对象表示清除，回到纯色 fill。 */
function normalizeGrad(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw new Error(`grad 必须是对象或 null`);
  const g = v;
  if (!g.from && !g.to) return null;
  return {
    kind: g.kind === "radial" ? "radial" : "linear",
    x1: num(g.x1), y1: num(g.y1), x2: num(g.x2), y2: num(g.y2),
    r: Math.max(1, num(g.r, 1)),
    from: g.from ? ensureColor(g.from, "grad.from") : "#ffffff",
    to: g.to ? ensureColor(g.to, "grad.to") : "#000000",
  };
}

export function updateElement(el, patch) {
  const solidRect = el.t==="gradient" && patch?.fill!=null;
  const fields = PATCH_FIELDS[solidRect?"rect":el.t] || [];
  const given = Object.keys(patch || {}).filter((k) => patch[k] !== undefined && patch[k] !== null);
  if (!given.length) throw new Error("patch 至少要给一个字段");
  const unknown = given.filter((k) => !fields.includes(k));
  if (unknown.length) {
    throw new Error(`元素 ${el.id}（${el.t}）不支持改 ${unknown.join(", ")}；可改字段：${fields.join(", ")}`);
  }
  const before = structuredCloneish(el);
  if(solidRect){
    el.t="rect";
    for(const k of ["from","to","kind","x1","y1","x2","y2","r"])delete el[k];
  }
  for (const key of given) {
    const v = patch[key];
    if (key === "fill" || key === "stroke" || key === "from" || key === "to") {
      const color = ensureColor(v, key);
      if (key === "fill") { el.fill = color; delete el.grad; } // 纯色填充会清掉渐变
      else if (key === "stroke") el.stroke = color;
      else if (key === "from") el.from = color;
      else el.to = color;
    } else if (key === "grad") {
      const g = normalizeGrad(v);
      if (g) { el.grad = g; delete el.fill; } // 渐变填充会覆盖纯色
      else delete el.grad; // 传空对象 {} 清除渐变，回到无填充/原 fill
    } else if (key === "opacity") {
      const n = Number(v);
      if (!(n >= 0 && n <= 1)) throw new Error("opacity 必须在 0~1");
      el.alpha = n;
    } else if (key === "strokeWidth") {
      const n = Number(v);
      if (!(n >= 0 && n <= 1000)) throw new Error("strokeWidth 必须在 0~1000");
      if (el.t === "path") el.width = n; else el.sw = n;
    } else if (key === "points") {
      if (!Array.isArray(v) || v.length < 2) throw new Error("points 至少两个点");
      el.pts = v.map((p) => [Number(p[0]) || 0, Number(p[1]) || 0]);
    } else if (key === "holes") {
      if (!Array.isArray(v)) throw new Error("holes 必须是环数组");
      el.holes = v.filter((h) => Array.isArray(h) && h.length >= 3).map((h) => h.map((p) => [Number(p[0]) || 0, Number(p[1]) || 0]));
      if (!el.holes.length) delete el.holes;
    } else if (key === "rotation") {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error("rotation 必须是数字（度）");
      if (n) { el.rot = n; const c = elementCenter(el); el.rcx = c.x; el.rcy = c.y; }
      else { delete el.rot; delete el.rcx; delete el.rcy; }
    } else if (key === "width" || key === "height") {
      const n = Number(v);
      if (!(n > 0)) throw new Error(`${key} 必须大于 0`);
      if (key === "width") { if (el.t === "path") el.width = n; else el.w = n; } else el.h = n;
    } else if (key === "kind") {
      if (v !== "linear" && v !== "radial") throw new Error('kind 只能是 "linear" 或 "radial"');
      el.kind = v;
    } else {
      el[key] = Number(v);
    }
  }
  if (el.t === "text") el.svg = patchTextMarkup(el.svg, patch);
  return { element: el, before };
}

function structuredCloneish(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * 文字元素没有排版能力，只能改「不影响字宽」的属性：直接改快照里的属性值。
 * 改字号 / 字体 / 文案会改变排版，要回界面用文字工具改。
 */
function patchTextMarkup(svg, patch) {
  let out = String(svg || "");
  const setAttr = (markup, attr, value) => {
    const re = new RegExp(`(<text\\b[^>]*?)\\s${attr}="[^"]*"`, "gi");
    if (re.test(markup)) return markup.replace(re, `$1 ${attr}="${value}"`);
    return markup.replace(/<text\b/gi, (m) => `${m} ${attr}="${value}"`);
  };
  if (patch.fill !== undefined && patch.fill !== null) out = setAttr(out, "fill", ensureColor(patch.fill, "fill"));
  if (patch.stroke !== undefined && patch.stroke !== null) out = setAttr(out, "stroke", ensureColor(patch.stroke, "stroke"));
  if (patch.strokeWidth !== undefined && patch.strokeWidth !== null) {
    out = setAttr(out, "stroke-width", String(Number(patch.strokeWidth)));
    out = setAttr(out, "stroke-linejoin", "round");
    out = setAttr(out, "paint-order", "stroke");
  }
  if (patch.opacity !== undefined && patch.opacity !== null) {
    const v = Number(patch.opacity);
    if (!(v >= 0 && v <= 1)) throw new Error("opacity 必须在 0~1");
    out = /^<g\b[^>]*\bopacity="[^"]*"/i.test(out)
      ? out.replace(/^(<g\b[^>]*?)\sopacity="[^"]*"/i, `$1 opacity="${v}"`)
      : `<g opacity="${v}">${out}</g>`;
  }
  return out;
}

export function moveElement(el, dx, dy) {
  const x = Number(dx) || 0, y = Number(dy) || 0;
  if (!x && !y) throw new Error("dx / dy 不能都为 0");
  el.tx = round1(num(el.tx) + x);
  el.ty = round1(num(el.ty) + y);
  return el;
}

export function removeElement(model, elementId) {
  const i = elementIndex(model, elementId);
  if (i < 0) throw new Error(`没有元素 ${elementId}`);
  const [removed] = model.elements.splice(i, 1);
  return removed;
}

/** 新增元素：只接受几何类（文字要排版，回界面用文字工具）。 */
export function makeElement(spec, model) {
  const t = String(spec?.type || spec?.t || "");
  if (!["rect", "ellipse", "line", "polygon", "triangle", "path", "gradient"].includes(t)) {
    throw new Error(`add 只支持 rect / ellipse / line / polygon / triangle / path / gradient${t === "text" ? "（文字请用界面文字工具 T 排版后落笔）" : ""}`);
  }
  const el = { t: t === "triangle" ? "polygon" : t, id: nextElementId(model), tx: 0, ty: 0 };
  const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  if (t === "polygon" || t === "triangle") {
    const pts = Array.isArray(spec.points) ? spec.points : [];
    if (pts.length < (t === "triangle" ? 3 : 3)) throw new Error(`${t} 需要 points:[[x,y],…]，至少 3 个点`);
    if (t === "triangle" && pts.length !== 3) throw new Error("triangle 必须恰好 3 个点");
    el.pts = pts.map((p) => [n(p[0]), n(p[1])]);
    el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
    if (spec.stroke) { el.stroke = ensureColor(spec.stroke, "stroke"); el.sw = Math.max(0, n(spec.strokeWidth, 2)); }
  } else if (t === "rect" || t === "gradient") {
    el.x = n(spec.x); el.y = n(spec.y);
    el.w = Math.max(0.5, n(spec.width, 100)); el.h = Math.max(0.5, n(spec.height, 100));
    if (t === "rect") {
      el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
      if (spec.stroke) { el.stroke = ensureColor(spec.stroke, "stroke"); el.sw = Math.max(0, n(spec.strokeWidth, 2)); }
    } else {
      el.kind = spec.kind === "radial" ? "radial" : "linear";
      el.from = ensureColor(spec.from ?? spec.fill ?? "#4C8DFF", "from");
      el.to = ensureColor(spec.to ?? spec.stroke ?? "#000000", "to");
      el.x1 = n(spec.x1, el.x); el.y1 = n(spec.y1, el.y);
      el.x2 = n(spec.x2, el.x + el.w); el.y2 = n(spec.y2, el.y + el.h);
      el.r = Math.max(1, n(spec.r, Math.max(el.w, el.h) / 2));
    }
  } else if (t === "ellipse") {
    el.cx = n(spec.cx); el.cy = n(spec.cy);
    el.rx = Math.max(0.5, n(spec.rx, 50)); el.ry = Math.max(0.5, n(spec.ry, 50));
    el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
    if (spec.stroke) { el.stroke = ensureColor(spec.stroke, "stroke"); el.sw = Math.max(0, n(spec.strokeWidth, 2)); }
  } else if (t === "line") {
    el.x1 = n(spec.x1); el.y1 = n(spec.y1);
    el.x2 = n(spec.x2, el.x1 + 100); el.y2 = n(spec.y2, el.y1);
    el.stroke = ensureColor(spec.stroke ?? spec.fill ?? "#111111", "stroke");
    el.sw = Math.max(0.5, n(spec.strokeWidth, 2));
  } else if (t === "path") {
    const pts = Array.isArray(spec.points) ? spec.points : [];
    if (pts.length < 2) throw new Error("path 需要 points:[[x,y],…]，至少两个点");
    el.pts = pts.map((p) => [n(p[0]), n(p[1])]);
    el.stroke = ensureColor(spec.stroke ?? spec.fill ?? "#111111", "stroke");
    el.width = Math.max(0.5, n(spec.strokeWidth, 2));
  }
  if (spec.opacity !== undefined && spec.opacity !== null) {
    const o = Number(spec.opacity);
    if (!(o >= 0 && o <= 1)) throw new Error("opacity 必须在 0~1");
    el.alpha = o;
  }
  model.elements.push(el);
  return el;
}

// ============================================================================
// 图形变形 / 多图形布尔运算 —— 纯函数，前后端共用
// ============================================================================

const EPS = 1e-7;
const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ringArea = (ring) => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
};

/** 把一个图形（含位移/旋转）摊平成若干环：外环 + 洞。用于布尔运算与顶点编辑。 */
export function shapeRings(el) {
  if (!el) return [];
  const raw = [];
  if (el.t === "rect" || el.t === "gradient") {
    const x = num(el.x), y = num(el.y), w = Math.max(0.5, num(el.w)), h = Math.max(0.5, num(el.h));
    raw.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  } else if (el.t === "ellipse") {
    const cx = num(el.cx), cy = num(el.cy), rx = Math.max(0.5, num(el.rx)), ry = Math.max(0.5, num(el.ry));
    const n = 48, ring = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ring.push([round1(cx + Math.cos(a) * rx), round1(cy + Math.sin(a) * ry)]);
    }
    raw.push(ring);
  } else if (el.t === "line") {
    const x1 = num(el.x1), y1 = num(el.y1), x2 = num(el.x2), y2 = num(el.y2);
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
    const half = Math.max(0.5, num(el.sw, 2)) / 2;
    raw.push([[x1 + nx * half, y1 + ny * half], [x2 + nx * half, y2 + ny * half],
      [x2 - nx * half, y2 - ny * half], [x1 - nx * half, y1 - ny * half]]);
  } else if (el.t === "polygon" || el.t === "path") {
    if (Array.isArray(el.pts) && el.pts.length >= 3) raw.push(el.pts.map((p) => [num(p[0]), num(p[1])]));
    if (el.t === "polygon" && Array.isArray(el.holes)) {
      for (const h of el.holes) if (Array.isArray(h) && h.length >= 3) raw.push(h.map((p) => [num(p[0]), num(p[1])]));
    }
  } else if (el.t === "text" && el.bbox) {
    const b = el.bbox;
    raw.push([[num(b.x), num(b.y)], [num(b.x + b.width), num(b.y)],
      [num(b.x + b.width), num(b.y + b.height)], [num(b.x), num(b.y + b.height)]]);
  }
  const rings = raw.map((r) => (ringArea(r) < 0 ? [...r].reverse() : r));
  const dx = num(el.tx), dy = num(el.ty), rot = num(el.rot);
  if (!dx && !dy && !rot) return rings;
  const c = elementCenter(el);
  const rad = rot * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  return rings.map((ring) => ring.map(([x, y]) => {
    let px = x, py = y;
    if (rot) { const ox = px - c.x, oy = py - c.y; px = c.x + ox * cos - oy * sin; py = c.y + ox * sin + oy * cos; }
    return [round1(px + dx), round1(py + dy)];
  }));
}

function pointInRings(p, rings) {
  let inside = false;
  const x = p[0], y = p[1];
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

function segIntersection(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const sx = d[0] - c[0], sy = d[1] - c[1];
  const den = cross2(rx, ry, sx, sy);
  if (Math.abs(den) < EPS) return null;
  const qx = c[0] - a[0], qy = c[1] - a[1];
  const t = cross2(qx, qy, sx, sy) / den;
  const u = cross2(qx, qy, rx, ry) / den;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return { t, x: a[0] + t * rx, y: a[1] + t * ry };
}

/** 按与另一组环的交点切开所有边。 */
function splitEdges(rings, other) {
  const otherEdges = [];
  for (const r of other) for (let i = 0; i < r.length; i++) otherEdges.push([r[i], r[(i + 1) % r.length]]);
  const out = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const cuts = [{ t: 0, p: a }, { t: 1, p: b }];
      for (const [c, d] of otherEdges) {
        const it = segIntersection(a, b, c, d);
        if (it) cuts.push({ t: it.t, p: [round1(it.x), round1(it.y)] });
      }
      cuts.sort((p, q) => p.t - q.t);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const p = cuts[k].p, q = cuts[k + 1].p;
        if (dist2(p, q) > 0.001) out.push({ a: p, b: q });
      }
    }
  }
  return out;
}

const segKey = (p) => `${round1(p[0])}:${round1(p[1])}`;

/** 把留下的有向边串成闭合环。 */
function linkEdges(edges) {
  const byStart = new Map();
  edges.forEach((e, i) => {
    const k = segKey(e.a);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(i);
  });
  const used = new Set();
  const rings = [];
  for (let i = 0; i < edges.length; i++) {
    if (used.has(i)) continue;
    const ring = [edges[i].a];
    let cur = i, guard = 0;
    while (guard++ <= edges.length + 2) {
      used.add(cur);
      ring.push(edges[cur].b);
      if (segKey(edges[cur].b) === segKey(ring[0])) break;
      const next = (byStart.get(segKey(edges[cur].b)) || []).find((id) => !used.has(id));
      if (next === undefined) break;
      cur = next;
    }
    if (ring.length >= 4 && segKey(ring[0]) === segKey(ring[ring.length - 1])) {
      ring.pop();
      if (Math.abs(ringArea(ring)) > 0.01) rings.push(ring);
    }
  }
  return rings;
}

/** 两团环做布尔；A 为「主体」，op 为 union / subtract / intersect / xor。 */
export function booleanRings(A, B, op) {
  if (!A.length) return op === "union" || op === "xor" ? B.map((r) => [...r]) : [];
  if (!B.length) return op === "intersect" ? [] : A.map((r) => [...r]);
  const aEdges = splitEdges(A, B);
  const bEdges = splitEdges(B, A);
  const keep = [];
  const rev = (e) => ({ a: e.b, b: e.a });
  for (const e of aEdges) {
    const inside = pointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], B);
    if (op === "union" && !inside) keep.push(e);
    else if (op === "intersect" && inside) keep.push(e);
    else if (op === "subtract" && !inside) keep.push(e);
    else if (op === "xor") keep.push(inside ? rev(e) : e);
  }
  for (const e of bEdges) {
    const inside = pointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], A);
    if (op === "union" && !inside) keep.push(e);
    else if (op === "intersect" && inside) keep.push(e);
    else if (op === "subtract" && inside) keep.push(rev(e));
    else if (op === "xor") keep.push(inside ? rev(e) : e);
  }
  return linkEdges(keep);
}

/**
 * 多个图形（必须同一图层）做布尔，返回新的 polygon 元素规格。
 * subtract 用「第一个 − 其余的并集」；xor 依次两两异或。
 */
export function booleanCombine(elements, op) {
  const ops = ["union", "subtract", "intersect", "xor"];
  if (!ops.includes(op)) throw new Error(`布尔运算只支持 ${ops.join(" / ")}`);
  const list = (elements || []).filter(Boolean);
  if (list.length < 2) throw new Error("至少选中两个图形才能做布尔运算");
  const style = list[0].grad ? { grad: { ...list[0].grad } } : { fill: list[0].fill || "#4C8DFF" };
  if (list[0].stroke) { style.stroke = list[0].stroke; style.sw = num(list[0].sw); }
  style.alpha = Number.isFinite(list[0].alpha) ? list[0].alpha : 1;

  // 微小错开：两图形恰好共边 / 顶点相切时，边交点会退化成 4 度顶点，
  // 串环时可能把两块结果连成一个自交环。0.01px 的错位肉眼不可见，但能消掉退化。
  const ringsOf = (el, i) => shapeRings(el).map((r) => r.map((p) => [round1(p[0] + i * 0.01), round1(p[1] + i * 0.01)]));
  let rings = ringsOf(list[0], 0);
  const rest = list.slice(1);
  if (op === "subtract") {
    let cut = [];
    for (let i = 0; i < rest.length; i++) cut = booleanRings(cut, ringsOf(rest[i], i + 1), "union");
    rings = booleanRings(rings, cut, "subtract");
  } else if (op === "xor") {
    // XOR = (A−B) ∪ (B−A)，比逐段反伏更不容易在相切顶点串错环
    const others = [];
    for (let i = 0; i < rest.length; i++) others.push(ringsOf(rest[i], i + 1));
    const onlyA = booleanRings(rings, others.flat(), "subtract");
    let onlyB = [];
    for (let i = 0; i < others.length; i++) {
      const minus = [rings, ...others.filter((_, k) => k !== i)].flat();
      onlyB = booleanRings(onlyB, booleanRings(others[i], minus, "subtract"), "union");
    }
    rings = booleanRings(onlyA, onlyB, "union");
  } else {
    for (let i = 0; i < rest.length; i++) rings = booleanRings(rings, ringsOf(rest[i], i + 1), op);
  }
  const outers = rings.filter((r) => ringArea(r) > 0);
  const holes = rings.filter((r) => ringArea(r) < 0);
  const specs = [];
  for (const outer of outers) {
    const own = holes.filter((h) => pointInRings([h[0][0], h[0][1]], [outer]));
    specs.push({ t: "polygon", pts: outer.map((p) => [round1(p[0]), round1(p[1])]),
      ...(own.length ? { holes: own.map((h) => h.map((p) => [round1(p[0]), round1(p[1])])) } : {}),
      ...structuredCloneish(style), tx: 0, ty: 0 });
  }
  for (const h of holes) {
    if (outers.some((o) => pointInRings([h[0][0], h[0][1]], [o]))) continue;
    specs.push({ t: "polygon", pts: [...h].reverse().map((p) => [round1(p[0]), round1(p[1])]),
      ...structuredCloneish(style), tx: 0, ty: 0 });
  }
  return specs;
}

/** 变形：把元素几何按 (ox,oy) 为中心缩放；位移与旋转保持。 */
export function scaleElementGeometry(el, sx, sy, ox, oy) {
  if (!el || !Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return el;
  const X = (v) => round1(ox + (num(v) - ox) * sx);
  const Y = (v) => round1(oy + (num(v) - oy) * sy);
  const scalePts = (pts) => (pts || []).map((p) => [X(p[0]), Y(p[1])]);
  if (el.t === "rect" || el.t === "gradient") {
    const x = X(el.x), y = Y(el.y), x2 = X(num(el.x) + num(el.w)), y2 = Y(num(el.y) + num(el.h));
    el.x = Math.min(x, x2); el.y = Math.min(y, y2); el.w = Math.max(0.5, Math.abs(x2 - x)); el.h = Math.max(0.5, Math.abs(y2 - y));
    if (el.t === "gradient") { el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2); if (el.r) el.r = round1(num(el.r) * (Math.abs(sx) + Math.abs(sy)) / 2); }
  } else if (el.t === "ellipse") {
    el.cx = X(el.cx); el.cy = Y(el.cy); el.rx = Math.max(0.5, round1(num(el.rx) * Math.abs(sx))); el.ry = Math.max(0.5, round1(num(el.ry) * Math.abs(sy)));
  } else if (el.t === "line") {
    el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2);
    el.sw = Math.max(0.5, round1(num(el.sw, 2) * Math.min(Math.abs(sx), Math.abs(sy))));
  } else if (el.t === "polygon" || el.t === "path") {
    el.pts = scalePts(el.pts);
    if (el.t === "polygon" && el.holes) el.holes = el.holes.map(scalePts);
    if (el.t === "path") el.width = Math.max(0.5, round1(num(el.width, 2) * Math.min(Math.abs(sx), Math.abs(sy))));
    else if (el.sw) el.sw = Math.max(0, round1(num(el.sw) * Math.min(Math.abs(sx), Math.abs(sy))));
  }
  if(el.t==="path"&&el.cuts)for(const cut of el.cuts){
    cut.pts=cut.pts.map(([x,y])=>[X(x),Y(y)]);
    cut.size=Math.max(.5,round1(cut.size*Math.min(sx,sy)));
  }
  if ((el.t==="rect"||el.t==="ellipse")&&el.sw)el.sw=Math.max(.5,round1(el.sw*Math.min(sx,sy)));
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

/** 旋转元素（度）；第一次旋转时把当前几何中心固化为旋转中心。 */
export function rotateElement(el, deg) {
  if (!el) return el;
  const n = Number(deg);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-6) { delete el.rot; delete el.rcx; delete el.rcy; return el; }
  if (!el.rot) { const c = elementCenter(el); el.rcx = c.x; el.rcy = c.y; }
  el.rot = ((n % 360) + 360) % 360;
  return el;
}

/** 顶点编辑后写回几何；只作用于 polygon / path / line。 */
export function setElementPoints(el, pts, holes) {
  if (!el) throw new Error("没有元素");
  if (!Array.isArray(pts) || pts.length < 2) throw new Error("顶点至少两个");
  const clean = (h) => h.map((p) => [round1(num(p[0])), round1(num(p[1]))]);
  if (el.t === "polygon" || el.t === "path") {
    el.pts = clean(pts);
    if (el.t === "polygon") {
      if (Array.isArray(holes) && holes.length) el.holes = holes.filter((h) => Array.isArray(h) && h.length >= 3).map(clean);
      else delete el.holes;
    }
    return el;
  }
  if (el.t === "line") {
    if (pts.length !== 2) throw new Error("直线只能有两个端点");
    const c = clean(pts);
    el.x1 = c[0][0]; el.y1 = c[0][1]; el.x2 = c[1][0]; el.y2 = c[1][1];
    return el;
  }
  throw new Error(`${el.t} 不支持顶点编辑；先用「转成多边形」按钮转换`);
}

/** 多元素合并包围盒（含位移，忽略旋转，仅用于选取框/变换原点）。 */
export function elementsBBox(els) {
  const boxes = (els || []).map(elementBBox).filter(Boolean);
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.width)), y2 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: round1(x), y: round1(y), width: round1(x2 - x), height: round1(y2 - y) };
}
