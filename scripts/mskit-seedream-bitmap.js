#!/usr/bin/env node
import fs, { existsSync, readFileSync } from "node:fs";
import path, { join } from "node:path";
import os, { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import readline from "node:readline";
// \0rolldown/runtime.js
var __defProp = Object.defineProperty;
var __exportAll = (all, flags) => {
	let target = Object.setPrototypeOf({}, null);
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!(flags & 1)) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return flags & 2 ? target : Object.preventExtensions(target);
};
// workspace.mjs
var context = new AsyncLocalStorage();
var workspace = () => context.getStore();
var inWorkspace = (w, fn) => context.run(w, fn);
var filename = "seedream.project.json";
function pointer() {
	const sid = process.env.QODER_SESSION_ID || process.env.SEEDREAM_SESSION_ID || "local";
	return path.join(os.homedir(), ".mskit", "seedream-workspaces", createHash("sha256").update(sid).digest("hex") + ".json");
}
function bindWorkspace(w) {
	const p = pointer(), tmp = p + "." + randomUUID();
	fs.mkdirSync(path.dirname(p), { recursive: true });
	fs.writeFileSync(tmp, JSON.stringify(w ? {
		directory: w.directory,
		id: w.id
	} : { legacy: true }), { mode: 384 });
	fs.renameSync(tmp, p);
}
function checkDir(dir) {
	if (typeof dir !== "string" || !path.isAbsolute(dir)) throw Error("请选择本机文件夹或输入绝对路径");
	const root = fs.realpathSync(dir);
	if (!fs.statSync(root).isDirectory()) throw Error("请选择文件夹");
	return root;
}
function noLink(p) {
	try {
		if (fs.lstatSync(p).isSymbolicLink()) throw Error("项目数据不能使用符号链接或联接点");
	} catch (e) {
		if (e.code !== "ENOENT") throw e;
	}
}
function openFolder(input, create = false) {
	const directory = checkDir(input), projectFile = path.join(directory, filename);
	const base = path.join(directory, ".seedream"), root = path.join(base, "seedream");
	noLink(projectFile);
	noLink(base);
	noLink(root);
	noLink(path.join(base, "seedream-projects"));
	let meta, created = false;
	if (!fs.existsSync(projectFile)) {
		if (!create) throw Error("打开失败：文件夹下没有 seedream.project.json 项目文件");
		if (fs.existsSync(base)) throw Error("已有 .seedream 数据但缺少项目文件，请先恢复 seedream.project.json");
		meta = {
			format: "SeedreamKit.workspace",
			version: 1,
			id: createHash("sha256").update(randomUUID()).digest("hex"),
			createdAt: (/* @__PURE__ */ new Date()).toISOString()
		};
		created = true;
	} else {
		meta = JSON.parse(fs.readFileSync(projectFile, "utf8"));
		if (typeof meta?.id !== "string" || meta?.format !== "SeedreamKit.workspace" || meta.version !== 1 || !/^[a-f0-9]{64}$/.test(meta.id)) throw Error("项目文件格式或版本不正确，已停止加载");
	}
	const id = meta.id, assets = path.join(root, id), registry = path.join(assets, "images.json");
	noLink(assets);
	noLink(registry);
	noLink(projectFile + ".part");
	noLink(registry + ".part");
	noLink(path.join(assets, ".versions"));
	if (created) {
		fs.mkdirSync(base);
		fs.mkdirSync(assets, { recursive: true });
		fs.writeFileSync(registry, JSON.stringify({
			version: 1,
			sessionHash: id,
			images: [],
			count: 0,
			createdAt: meta.createdAt
		}), { flag: "wx" });
		fs.writeFileSync(projectFile, JSON.stringify(meta, null, 2) + "\n", { flag: "wx" });
	}
	const reg = JSON.parse(fs.readFileSync(registry, "utf8"));
	if (reg.sessionHash !== id || !Array.isArray(reg.images)) throw Error("项目素材索引损坏，未覆盖原文件");
	for (const img of reg.images) {
		if (!img) continue;
		const n = img.file_name;
		if (typeof n !== "string" || !n || /[\\/:]/.test(n) || n === "." || n === "..") throw Error("项目素材路径无效");
		noLink(path.join(assets, n));
	}
	return {
		directory,
		projectFile,
		root,
		assets,
		id,
		created,
		meta
	};
}
/** 新建项目：只允许在空文件夹里初始化，绝不往已有资料的目录写项目索引。 */
function createFolderProject(input) {
	const directory = checkDir(input);
	if (fs.readdirSync(directory, { withFileTypes: true }).some((entry) => entry.name !== ".DS_Store" || !entry.isFile())) throw Error("新建项目失败：文件夹不为空，请选择一个空文件夹");
	return openFolder(directory, true);
}
function currentFolder() {
	const p = pointer();
	if (!fs.existsSync(p)) {
		const sid = process.env.QODER_SESSION_ID || process.env.SEEDREAM_SESSION_ID;
		if (!sid || !sid.trim() || sid.startsWith("${")) return void 0;
		const hash = createHash("sha256").update(sid.trim()).digest("hex");
		const dir = path.resolve(process.env.SEEDREAM_DATA_ROOT?.trim() || os.homedir(), ".mskit", "seedream", hash);
		if (!fs.existsSync(path.join(dir, filename))) return void 0;
		const w = openFolder(dir);
		bindWorkspace(w);
		return w;
	}
	const data = JSON.parse(fs.readFileSync(p, "utf8"));
	if (data.legacy) return null;
	const w = openFolder(data.directory);
	if (w.id !== data.id) throw Error("目录中的项目已更换，请重新选择");
	return w;
}
async function chooseFolder() {
	if (process.platform === "darwin") {
		const script = `try
      set pickedFolder to choose folder with prompt "SeedreamKit · 选择项目文件夹"
      return POSIX path of pickedFolder
    on error number -128
      return ""
    end try`;
		try {
			const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-e", script], {
				encoding: "utf8",
				timeout: 115e3
			});
			return stdout.replace(/\r?\n$/, "");
		} catch (error) {
			if (error.killed) throw Error("选择文件夹超时，请重新点击「浏览」");
			const reason = error.stderr?.trim() || error.code || "未知错误";
			throw Error(`无法打开 macOS 文件夹选择器（${reason}），请在输入框粘贴文件夹的完整路径`);
		}
	}
	if (process.platform !== "win32") throw Error("请在下方输入本机项目文件夹的绝对路径");
	const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;$f=New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description='SeedreamKit - Open project folder';if($f.ShowDialog() -eq 'OK'){[Console]::Write($f.SelectedPath)};$f.Dispose()";
	const exe = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const { stdout } = await promisify(execFile)(exe, [
		"-NoProfile",
		"-STA",
		"-NonInteractive",
		"-Command",
		script
	], {
		windowsHide: true,
		timeout: 115e3
	});
	return stdout.trim();
}
async function chooseSaveFile({ fileName = "export.png", ext = "png" } = {}) {
	const safeExt = [
		"png",
		"jpg",
		"webp"
	].includes(String(ext).toLowerCase()) ? String(ext).toLowerCase() : "png";
	const safeName = (String(fileName || "export").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().replace(/\.(png|jpe?g|webp)$/i, "") || "export") + "." + safeExt;
	if (process.platform === "darwin") {
		const script = `on run argv
      set defaultName to item 1 of argv
      try
        set pickedFile to choose file name with prompt "SeedreamKit · 选择保存位置" default name defaultName
        return POSIX path of pickedFile
      on error number -128
        return ""
      end try
    end run`;
		try {
			const { stdout } = await promisify(execFile)("/usr/bin/osascript", [
				"-e",
				script,
				safeName
			], {
				encoding: "utf8",
				timeout: 115e3
			});
			return stdout.replace(/\r?\n$/, "");
		} catch (error) {
			if (error.killed) throw Error("选择保存位置超时，请重试");
			const reason = error.stderr?.trim() || error.code || "未知错误";
			throw Error(`无法打开 macOS 保存对话框（${reason}）`);
		}
	}
	if (process.platform !== "win32") throw Error("当前平台不支持原生保存对话框");
	const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;$d=New-Object System.Windows.Forms.SaveFileDialog;$d.Title='SeedreamKit - Choose save location';$d.FileName=$env:SEEDREAM_SAVE_NAME;$ext=$env:SEEDREAM_SAVE_EXT;$d.Filter=\"$($ext.ToUpper()) (*.$ext)|*.$ext|All files (*.*)|*.*\";$d.DefaultExt=$ext;$d.AddExtension=$true;$d.OverwritePrompt=$true;if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.FileName)};$d.Dispose()";
	const exe = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const { stdout } = await promisify(execFile)(exe, [
		"-NoProfile",
		"-STA",
		"-NonInteractive",
		"-Command",
		script
	], {
		env: {
			...process.env,
			SEEDREAM_SAVE_NAME: safeName,
			SEEDREAM_SAVE_EXT: safeExt
		},
		windowsHide: true,
		timeout: 115e3
	});
	return stdout.trim();
}
// vector.mjs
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
var VECTOR_TYPES = [
	"path",
	"rect",
	"ellipse",
	"line",
	"polygon",
	"gradient",
	"text"
];
var round1 = (v) => Math.round((Number(v) || 0) * 100) / 100;
var num = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
function escapeXmlText(text) {
	return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function unescapeXmlText(text) {
	return String(text).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
}
/** 从 SVG 文本解析出模型；没有内嵌模型时返回空模型（调用方决定是否可编辑）。 */
function parseVectorModel(svgText, fallbackW = 512, fallbackH = 512) {
	const model = {
		v: 1,
		w: Math.max(1, Math.round(fallbackW || 512)),
		h: Math.max(1, Math.round(fallbackH || 512)),
		elements: [],
		embedded: false
	};
	const svg = String(svgText || "");
	const head = /<svg[^>]*>/i.exec(svg);
	if (head) {
		const w = /\bwidth\s*=\s*"([\d.]+)"/i.exec(head[0]);
		const h = /\bheight\s*=\s*"([\d.]+)"/i.exec(head[0]);
		if (w) model.w = Math.max(1, Math.round(Number(w[1])));
		if (h) model.h = Math.max(1, Math.round(Number(h[1])));
	}
	const desc = /<desc[^>]*id="mskit-vector"[^>]*>([\s\S]*?)<\/desc>/i.exec(svg);
	if (desc) try {
		const json = JSON.parse(unescapeXmlText(desc[1]));
		if (Array.isArray(json?.elements)) model.elements = json.elements;
		if (Number(json?.w) > 0) model.w = Math.round(Number(json.w));
		if (Number(json?.h) > 0) model.h = Math.round(Number(json.h));
		model.embedded = true;
	} catch {}
	return normalizeModel(model);
}
/**
* 补齐 id 与默认值。缺 id 的元素按出现顺序分配最小的空闲 `e<k>`，
* 所以同一份模型每次规范化结果一致（前后端、多次调用之间都稳定）。
*/
function normalizeModel(model) {
	const out = {
		v: 1,
		w: Math.max(1, Math.round(num(model?.w, 512))),
		h: Math.max(1, Math.round(num(model?.h, 512))),
		elements: Array.isArray(model?.elements) ? model.elements.filter((e) => e && VECTOR_TYPES.includes(e.t)) : [],
		embedded: model?.embedded === true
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
		if (el.tx === void 0) el.tx = 0;
		if (el.ty === void 0) el.ty = 0;
	}
	return out;
}
function nextElementId(model) {
	const used = new Set((model?.elements || []).map((e) => e.id));
	let i = 0;
	while (used.has(`e${i}`)) i++;
	return `e${i}`;
}
function findElement(model, elementId) {
	const id = String(elementId || "");
	return (model?.elements || []).find((e) => e.id === id) || null;
}
function elementIndex(model, elementId) {
	const id = String(elementId || "");
	return (model?.elements || []).findIndex((e) => e.id === id);
}
/** 元素包围盒（含 tx/ty 位移），取不到时返回 null。 */
function elementBBox(el) {
	if (!el) return null;
	const dx = num(el.tx), dy = num(el.ty);
	let box = null;
	if (el.t === "path") {
		const pts = Array.isArray(el.pts) ? el.pts : [];
		if (!pts.length) return null;
		const xs = pts.map((p) => num(p[0])), ys = pts.map((p) => num(p[1]));
		const half = Math.max(.5, num(el.width, 2)) / 2;
		box = {
			x: Math.min(...xs) - half,
			y: Math.min(...ys) - half,
			width: Math.max(...xs) - Math.min(...xs) + half * 2,
			height: Math.max(...ys) - Math.min(...ys) + half * 2
		};
	} else if (el.t === "rect" || el.t === "gradient") box = {
		x: num(el.x),
		y: num(el.y),
		width: Math.max(.5, num(el.w)),
		height: Math.max(.5, num(el.h))
	};
	else if (el.t === "ellipse") box = {
		x: num(el.cx) - num(el.rx),
		y: num(el.cy) - num(el.ry),
		width: Math.max(.5, num(el.rx) * 2),
		height: Math.max(.5, num(el.ry) * 2)
	};
	else if (el.t === "polygon") {
		const pts = Array.isArray(el.pts) ? el.pts : [];
		if (pts.length < 2) return null;
		const xs = pts.map((p) => num(p[0])), ys = pts.map((p) => num(p[1]));
		const half = Math.max(0, num(el.sw)) / 2;
		box = {
			x: Math.min(...xs) - half,
			y: Math.min(...ys) - half,
			width: Math.max(...xs) - Math.min(...xs) + half * 2,
			height: Math.max(...ys) - Math.min(...ys) + half * 2
		};
	} else if (el.t === "line") {
		const x1 = num(el.x1), y1 = num(el.y1), x2 = num(el.x2), y2 = num(el.y2), half = Math.max(.5, num(el.sw, 2)) / 2;
		box = {
			x: Math.min(x1, x2) - half,
			y: Math.min(y1, y2) - half,
			width: Math.abs(x2 - x1) + half * 2,
			height: Math.abs(y2 - y1) + half * 2
		};
	} else if (el.t === "text") {
		const b = el.bbox;
		if (!b) return null;
		box = {
			x: num(b.x),
			y: num(b.y),
			width: Math.max(1, num(b.width)),
			height: Math.max(1, num(b.height))
		};
	}
	if (!box) return null;
	return {
		x: round1(box.x + dx),
		y: round1(box.y + dy),
		width: round1(box.width),
		height: round1(box.height)
	};
}
/** 一句话描述，给 Agent 看（不知道元素长什么样时靠它决定改哪个）。 */
function describeElement(el, index) {
	const bbox = elementBBox(el);
	const base = {
		elementId: el.id,
		elementIndex: index,
		...el.groupId ? { groupId: el.groupId } : {},
		type: el.t,
		bbox,
		moved: num(el.tx) || num(el.ty) ? {
			dx: round1(num(el.tx)),
			dy: round1(num(el.ty))
		} : null
	};
	if (el.t === "text") {
		const p = el.props || {};
		return {
			...base,
			text: String(p.text ?? p.value ?? "").slice(0, 80) || null,
			color: p.color || null,
			fontSize: num(p.fontSize) || null,
			fontFamily: p.fontFamily || null
		};
	}
	if (el.t === "path") return {
		...base,
		stroke: el.stroke || null,
		strokeWidth: num(el.width, 2),
		pointCount: (el.pts || []).length
	};
	if (el.t === "polygon") return {
		...base,
		fill: el.fill || null,
		stroke: el.stroke || null,
		strokeWidth: el.sw ? num(el.sw) : null,
		pointCount: (el.pts || []).length,
		holeCount: (el.holes || []).length,
		rotation: num(el.rot)
	};
	if (el.t === "gradient") return {
		...base,
		kind: el.kind || "linear",
		from: el.from || null,
		to: el.to || null
	};
	return {
		...base,
		fill: el.fill || null,
		stroke: el.stroke || null,
		strokeWidth: el.t === "line" ? num(el.sw, 2) : el.sw ? num(el.sw) : null
	};
}
var OP = (el) => Number.isFinite(el.alpha) && el.alpha < 1 ? ` opacity="${round1(el.alpha)}"` : "";
/** 多个环拼成一条 SVG path（外环 + 洞，配合 fill-rule="evenodd"）。 */
function ringPath(pts) {
	if (!Array.isArray(pts) || !pts.length) return "";
	return pts.map((p, i) => `${i ? "L" : "M"}${round1(p[0])} ${round1(p[1])}`).join(" ") + " Z";
}
/** 元素几何中心（不含 tx/ty 位移），旋转默认绕它进行。 */
function elementCenter(el) {
	if (!el) return {
		x: 0,
		y: 0
	};
	if (Number.isFinite(num(el.rcx, NaN)) && Number.isFinite(num(el.rcy, NaN)) && (el.rcx !== void 0 || el.rcy !== void 0)) return {
		x: num(el.rcx),
		y: num(el.rcy)
	};
	const b = elementBBox({
		...el,
		tx: 0,
		ty: 0
	});
	return b ? {
		x: round1(b.x + b.width / 2),
		y: round1(b.y + b.height / 2)
	} : {
		x: 0,
		y: 0
	};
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
	if (el.t === "text" && Array.isArray(el.textMatrix) && el.textMatrix.length === 4 && el.textMatrix.every(Number.isFinite)) {
		const [a, d, x, y] = el.textMatrix;
		parts.push("matrix(" + [
			a,
			0,
			0,
			d,
			x,
			y
		].join(" ") + ")");
	}
	return parts.length ? ` transform="${parts.join(" ")}"` : "";
}
/** 单个元素 → SVG 标记。文字用保存时的原样快照（服务端没有排版能力，不能重算）。 */
function elementSvg(el) {
	const inner = elementInner(el);
	if (!inner) return "";
	const tr = elementTransform(el);
	return tr ? `<g${tr}>${inner}</g>` : inner;
}
/** 图形级渐变填充的 <defs>（与 app.js 的 gradSvgDefs 一一对应）。 */
function gradDefs(id, g) {
	const stops = `<stop offset="0" stop-color="${g.from || "#ffffff"}"/><stop offset="1" stop-color="${g.to || "#000000"}"/>`;
	return g.kind === "radial" ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(num(g.x1))}" cy="${round1(num(g.y1))}" r="${round1(Math.max(1, num(g.r, 1)))}">${stops}</radialGradient>` : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(num(g.x1))}" y1="${round1(num(g.y1))}" x2="${round1(num(g.x2))}" y2="${round1(num(g.y2))}">${stops}</linearGradient>`;
}
function inkMarkup(el, op) {
	const points = el.pts || [];
	if (!points.length) return "";
	const mark = (pts, width, color, alpha = "") => {
		if (!pts?.length) return "";
		const w = Math.max(.5, Number(width) || 2);
		if (pts.length === 1) return "<circle cx=\"" + round1(pts[0][0]) + "\" cy=\"" + round1(pts[0][1]) + "\" r=\"" + w / 2 + "\" fill=\"" + color + "\"" + alpha + "/>";
		return "<path d=\"" + pts.map(([x, y], i) => (i ? "L" : "M") + round1(x) + " " + round1(y)).join(" ") + "\" fill=\"none\" stroke=\"" + color + "\" stroke-width=\"" + w + "\" stroke-linecap=\"round\" stroke-linejoin=\"round\"" + alpha + "/>";
	};
	const ink = mark(points, el.width, escapeXmlText(el.stroke || "#000000"), op);
	if (!el.cuts?.length) return ink;
	const id = "erase-" + Array.from(String(el.id), (ch) => ch.codePointAt(0).toString(16)).join("-");
	let x = 1e400, y = 1e400, r = -1e400, b = -1e400;
	for (const [px, py] of points) {
		x = Math.min(x, px);
		y = Math.min(y, py);
		r = Math.max(r, px);
		b = Math.max(b, py);
	}
	const pad = (Number(el.width) || 2) / 2 + 2;
	const area = " x=\"" + (x - pad) + "\" y=\"" + (y - pad) + "\" width=\"" + (r - x + 2 * pad) + "\" height=\"" + (b - y + 2 * pad) + "\"";
	const holes = el.cuts.map((c) => mark(c.pts, c.size, "black")).join("");
	return "<defs><mask maskUnits=\"userSpaceOnUse\" id=\"" + id + "\"" + area + "><rect" + area + " fill=\"white\"/>" + holes + "</mask></defs><g mask=\"url(#" + id + ")\">" + ink + "</g>";
}
function elementInner(el) {
	const op = OP(el);
	if (el.t === "path") return inkMarkup(el, op);
	if (el.t === "rect" || el.t === "ellipse") {
		const g = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
		const gid = `gf-${el.id || "x"}`;
		const defs = g ? `<defs>${gradDefs(gid, g)}</defs>` : "";
		const fill = g ? `url(#${gid})` : el.fill || "none";
		const stroke = el.stroke ? ` stroke="${el.stroke}" stroke-width="${round1(num(el.sw))}"` : "";
		return defs + (el.t === "rect" ? `<rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(Math.max(.5, num(el.w)))}" height="${round1(Math.max(.5, num(el.h)))}" fill="${fill}"${stroke}${op}/>` : `<ellipse cx="${round1(el.cx)}" cy="${round1(el.cy)}" rx="${round1(Math.max(.5, num(el.rx)))}" ry="${round1(Math.max(.5, num(el.ry)))}" fill="${fill}"${stroke}${op}/>`);
	}
	if (el.t === "polygon") {
		const pts = Array.isArray(el.pts) ? el.pts : [];
		if (pts.length < 2) return "";
		const g = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;
		const gid = `gf-${el.id || "x"}`;
		const defs = g ? `<defs>${gradDefs(gid, g)}</defs>` : "";
		const fill = g ? `url(#${gid})` : el.fill || "none";
		return `${defs}<path d="${ringPath(pts) + (Array.isArray(el.holes) ? el.holes.filter((h) => Array.isArray(h) && h.length >= 3).map(ringPath).join(" ") : "")}" fill="${fill}" fill-rule="evenodd"${el.stroke ? ` stroke="${el.stroke}" stroke-width="${round1(num(el.sw))}"` : ""} stroke-linejoin="round"${op}/>`;
	}
	if (el.t === "line") return `<line x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}" stroke="${el.stroke || "#000000"}" stroke-width="${round1(num(el.sw, 2))}" stroke-linecap="round"${op}/>`;
	if (el.t === "gradient") {
		const id = `grad-${el.id || "x"}`;
		const stops = `<stop offset="0" stop-color="${el.from || "#ffffff"}"/><stop offset="1" stop-color="${el.to || "#000000"}"/>`;
		return `<defs>${el.kind === "radial" ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round1(el.x1)}" cy="${round1(el.y1)}" r="${round1(Math.max(1, num(el.r, 1)))}">${stops}</radialGradient>` : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round1(el.x1)}" y1="${round1(el.y1)}" x2="${round1(el.x2)}" y2="${round1(el.y2)}">${stops}</linearGradient>`}</defs><rect x="${round1(el.x)}" y="${round1(el.y)}" width="${round1(Math.max(.5, num(el.w)))}" height="${round1(Math.max(.5, num(el.h)))}" fill="url(#${id})"${op}/>`;
	}
	if (el.t === "text") return typeof el.svg === "string" && el.svg.trim() ? el.svg : "";
	return "";
}
/** 模型 → SVG（落盘内容）。desc 里存整份模型，供下次继续矢量编辑。 */
function vectorSvgText(model) {
	const m = normalizeModel(model);
	const w = Math.max(1, Math.round(m.w));
	const h = Math.max(1, Math.round(m.h));
	let body = "", activeGroup = null;
	for (const el of m.elements) {
		const group = typeof el.groupId === "string" && el.groupId ? el.groupId : null;
		if (group !== activeGroup) {
			if (activeGroup) body += "</g>";
			if (group) body += "<g data-mskit-group=\"" + escapeXmlText(group) + "\">";
			activeGroup = group;
		}
		body += elementSvg(el) || "";
	}
	if (activeGroup) body += "</g>";
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><desc id="mskit-vector">${escapeXmlText(JSON.stringify({
		v: 1,
		w,
		h,
		elements: m.elements
	}))}</desc>${body}</svg>`;
}
/** 用模型自身的元素拼一遍，看会不会丢内容：文字元素必须有快照。 */
function missingSnapshots(model) {
	return (model?.elements || []).filter((el) => el.t === "text" && !(typeof el.svg === "string" && el.svg.trim())).map((el) => el.id);
}
var COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|none|transparent|[a-zA-Z]{3,20})$/;
function ensureColor(value, field) {
	const v = String(value).trim();
	if (!COLOR_RE.test(v)) throw new Error(`${field} 不是合法颜色：${value}`);
	return v;
}
/** 支持的补丁字段（按类型），未知字段直接报错，避免「以为改了其实没改」。 */
var PATCH_FIELDS = {
	rect: [
		"x",
		"y",
		"width",
		"height",
		"fill",
		"grad",
		"stroke",
		"strokeWidth",
		"opacity",
		"rotation"
	],
	ellipse: [
		"cx",
		"cy",
		"rx",
		"ry",
		"fill",
		"grad",
		"stroke",
		"strokeWidth",
		"opacity",
		"rotation"
	],
	line: [
		"x1",
		"y1",
		"x2",
		"y2",
		"stroke",
		"strokeWidth",
		"opacity",
		"rotation"
	],
	polygon: [
		"fill",
		"grad",
		"stroke",
		"strokeWidth",
		"opacity",
		"points",
		"holes",
		"rotation"
	],
	path: [
		"stroke",
		"strokeWidth",
		"opacity",
		"points"
	],
	gradient: [
		"x",
		"y",
		"width",
		"height",
		"x1",
		"y1",
		"x2",
		"y2",
		"r",
		"from",
		"to",
		"kind",
		"opacity"
	],
	text: [
		"fill",
		"stroke",
		"strokeWidth",
		"opacity"
	]
};
/** 图形级渐变填充：{ kind, x1, y1, x2, y2, r, from, to }；null/空对象表示清除，回到纯色 fill。 */
function normalizeGrad(v) {
	if (v === null || v === void 0) return null;
	if (typeof v !== "object" || Array.isArray(v)) throw new Error(`grad 必须是对象或 null`);
	const g = v;
	if (!g.from && !g.to) return null;
	return {
		kind: g.kind === "radial" ? "radial" : "linear",
		x1: num(g.x1),
		y1: num(g.y1),
		x2: num(g.x2),
		y2: num(g.y2),
		r: Math.max(1, num(g.r, 1)),
		from: g.from ? ensureColor(g.from, "grad.from") : "#ffffff",
		to: g.to ? ensureColor(g.to, "grad.to") : "#000000"
	};
}
function updateElement(el, patch) {
	const solidRect = el.t === "gradient" && patch?.fill != null;
	const fields = PATCH_FIELDS[solidRect ? "rect" : el.t] || [];
	const given = Object.keys(patch || {}).filter((k) => patch[k] !== void 0 && patch[k] !== null);
	if (!given.length) throw new Error("patch 至少要给一个字段");
	const unknown = given.filter((k) => !fields.includes(k));
	if (unknown.length) throw new Error(`元素 ${el.id}（${el.t}）不支持改 ${unknown.join(", ")}；可改字段：${fields.join(", ")}`);
	const before = structuredCloneish(el);
	if (solidRect) {
		el.t = "rect";
		for (const k of [
			"from",
			"to",
			"kind",
			"x1",
			"y1",
			"x2",
			"y2",
			"r"
		]) delete el[k];
	}
	for (const key of given) {
		const v = patch[key];
		if (key === "fill" || key === "stroke" || key === "from" || key === "to") {
			const color = ensureColor(v, key);
			if (key === "fill") {
				el.fill = color;
				delete el.grad;
			} else if (key === "stroke") el.stroke = color;
			else if (key === "from") el.from = color;
			else el.to = color;
		} else if (key === "grad") {
			const g = normalizeGrad(v);
			if (g) {
				el.grad = g;
				delete el.fill;
			} else delete el.grad;
		} else if (key === "opacity") {
			const n = Number(v);
			if (!(n >= 0 && n <= 1)) throw new Error("opacity 必须在 0~1");
			el.alpha = n;
		} else if (key === "strokeWidth") {
			const n = Number(v);
			if (!(n >= 0 && n <= 1e3)) throw new Error("strokeWidth 必须在 0~1000");
			if (el.t === "path") el.width = n;
			else el.sw = n;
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
			if (n) {
				el.rot = n;
				const c = elementCenter(el);
				el.rcx = c.x;
				el.rcy = c.y;
			} else {
				delete el.rot;
				delete el.rcx;
				delete el.rcy;
			}
		} else if (key === "width" || key === "height") {
			const n = Number(v);
			if (!(n > 0)) throw new Error(`${key} 必须大于 0`);
			if (key === "width") {
				if (el.t === "path") el.width = n;
				else el.w = n;
			} else el.h = n;
		} else if (key === "kind") {
			if (v !== "linear" && v !== "radial") throw new Error("kind 只能是 \"linear\" 或 \"radial\"");
			el.kind = v;
		} else el[key] = Number(v);
	}
	if (el.t === "text") el.svg = patchTextMarkup(el.svg, patch);
	return {
		element: el,
		before
	};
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
	if (patch.fill !== void 0 && patch.fill !== null) out = setAttr(out, "fill", ensureColor(patch.fill, "fill"));
	if (patch.stroke !== void 0 && patch.stroke !== null) out = setAttr(out, "stroke", ensureColor(patch.stroke, "stroke"));
	if (patch.strokeWidth !== void 0 && patch.strokeWidth !== null) {
		out = setAttr(out, "stroke-width", String(Number(patch.strokeWidth)));
		out = setAttr(out, "stroke-linejoin", "round");
		out = setAttr(out, "paint-order", "stroke");
	}
	if (patch.opacity !== void 0 && patch.opacity !== null) {
		const v = Number(patch.opacity);
		if (!(v >= 0 && v <= 1)) throw new Error("opacity 必须在 0~1");
		out = /^<g\b[^>]*\bopacity="[^"]*"/i.test(out) ? out.replace(/^(<g\b[^>]*?)\sopacity="[^"]*"/i, `$1 opacity="${v}"`) : `<g opacity="${v}">${out}</g>`;
	}
	return out;
}
function moveElement(el, dx, dy) {
	const x = Number(dx) || 0, y = Number(dy) || 0;
	if (!x && !y) throw new Error("dx / dy 不能都为 0");
	el.tx = round1(num(el.tx) + x);
	el.ty = round1(num(el.ty) + y);
	return el;
}
function removeElement(model, elementId) {
	const i = elementIndex(model, elementId);
	if (i < 0) throw new Error(`没有元素 ${elementId}`);
	const [removed] = model.elements.splice(i, 1);
	return removed;
}
/** 新增元素：只接受几何类（文字要排版，回界面用文字工具）。 */
function makeElement(spec, model) {
	const t = String(spec?.type || spec?.t || "");
	if (![
		"rect",
		"ellipse",
		"line",
		"polygon",
		"triangle",
		"path",
		"gradient"
	].includes(t)) throw new Error(`add 只支持 rect / ellipse / line / polygon / triangle / path / gradient${t === "text" ? "（文字请用界面文字工具 T 排版后落笔）" : ""}`);
	const el = {
		t: t === "triangle" ? "polygon" : t,
		id: nextElementId(model),
		tx: 0,
		ty: 0
	};
	const n = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d;
	if (t === "polygon" || t === "triangle") {
		const pts = Array.isArray(spec.points) ? spec.points : [];
		if (pts.length < (t === "triangle" ? 3 : 3)) throw new Error(`${t} 需要 points:[[x,y],…]，至少 3 个点`);
		if (t === "triangle" && pts.length !== 3) throw new Error("triangle 必须恰好 3 个点");
		el.pts = pts.map((p) => [n(p[0]), n(p[1])]);
		el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
		if (spec.stroke) {
			el.stroke = ensureColor(spec.stroke, "stroke");
			el.sw = Math.max(0, n(spec.strokeWidth, 2));
		}
	} else if (t === "rect" || t === "gradient") {
		el.x = n(spec.x);
		el.y = n(spec.y);
		el.w = Math.max(.5, n(spec.width, 100));
		el.h = Math.max(.5, n(spec.height, 100));
		if (t === "rect") {
			el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
			if (spec.stroke) {
				el.stroke = ensureColor(spec.stroke, "stroke");
				el.sw = Math.max(0, n(spec.strokeWidth, 2));
			}
		} else {
			el.kind = spec.kind === "radial" ? "radial" : "linear";
			el.from = ensureColor(spec.from ?? spec.fill ?? "#4C8DFF", "from");
			el.to = ensureColor(spec.to ?? spec.stroke ?? "#000000", "to");
			el.x1 = n(spec.x1, el.x);
			el.y1 = n(spec.y1, el.y);
			el.x2 = n(spec.x2, el.x + el.w);
			el.y2 = n(spec.y2, el.y + el.h);
			el.r = Math.max(1, n(spec.r, Math.max(el.w, el.h) / 2));
		}
	} else if (t === "ellipse") {
		el.cx = n(spec.cx);
		el.cy = n(spec.cy);
		el.rx = Math.max(.5, n(spec.rx, 50));
		el.ry = Math.max(.5, n(spec.ry, 50));
		el.fill = ensureColor(spec.fill ?? "#4C8DFF", "fill");
		if (spec.stroke) {
			el.stroke = ensureColor(spec.stroke, "stroke");
			el.sw = Math.max(0, n(spec.strokeWidth, 2));
		}
	} else if (t === "line") {
		el.x1 = n(spec.x1);
		el.y1 = n(spec.y1);
		el.x2 = n(spec.x2, el.x1 + 100);
		el.y2 = n(spec.y2, el.y1);
		el.stroke = ensureColor(spec.stroke ?? spec.fill ?? "#111111", "stroke");
		el.sw = Math.max(.5, n(spec.strokeWidth, 2));
	} else if (t === "path") {
		const pts = Array.isArray(spec.points) ? spec.points : [];
		if (pts.length < 2) throw new Error("path 需要 points:[[x,y],…]，至少两个点");
		el.pts = pts.map((p) => [n(p[0]), n(p[1])]);
		el.stroke = ensureColor(spec.stroke ?? spec.fill ?? "#111111", "stroke");
		el.width = Math.max(.5, n(spec.strokeWidth, 2));
	}
	if (spec.opacity !== void 0 && spec.opacity !== null) {
		const o = Number(spec.opacity);
		if (!(o >= 0 && o <= 1)) throw new Error("opacity 必须在 0~1");
		el.alpha = o;
	}
	model.elements.push(el);
	return el;
}
var EPS = 1e-7;
var cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
var dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
var ringArea = (ring) => {
	let s = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i], b = ring[(i + 1) % ring.length];
		s += a[0] * b[1] - b[0] * a[1];
	}
	return s / 2;
};
/** 把一个图形（含位移/旋转）摊平成若干环：外环 + 洞。用于布尔运算与顶点编辑。 */
function shapeRings(el) {
	if (!el) return [];
	const raw = [];
	if (el.t === "rect" || el.t === "gradient") {
		const x = num(el.x), y = num(el.y), w = Math.max(.5, num(el.w)), h = Math.max(.5, num(el.h));
		raw.push([
			[x, y],
			[x + w, y],
			[x + w, y + h],
			[x, y + h]
		]);
	} else if (el.t === "ellipse") {
		const cx = num(el.cx), cy = num(el.cy), rx = Math.max(.5, num(el.rx)), ry = Math.max(.5, num(el.ry));
		const n = 48, ring = [];
		for (let i = 0; i < n; i++) {
			const a = i / n * Math.PI * 2;
			ring.push([round1(cx + Math.cos(a) * rx), round1(cy + Math.sin(a) * ry)]);
		}
		raw.push(ring);
	} else if (el.t === "line") {
		const x1 = num(el.x1), y1 = num(el.y1), x2 = num(el.x2), y2 = num(el.y2);
		const len = Math.hypot(x2 - x1, y2 - y1) || 1;
		const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
		const half = Math.max(.5, num(el.sw, 2)) / 2;
		raw.push([
			[x1 + nx * half, y1 + ny * half],
			[x2 + nx * half, y2 + ny * half],
			[x2 - nx * half, y2 - ny * half],
			[x1 - nx * half, y1 - ny * half]
		]);
	} else if (el.t === "polygon" || el.t === "path") {
		if (Array.isArray(el.pts) && el.pts.length >= 3) raw.push(el.pts.map((p) => [num(p[0]), num(p[1])]));
		if (el.t === "polygon" && Array.isArray(el.holes)) {
			for (const h of el.holes) if (Array.isArray(h) && h.length >= 3) raw.push(h.map((p) => [num(p[0]), num(p[1])]));
		}
	} else if (el.t === "text" && el.bbox) {
		const b = el.bbox;
		raw.push([
			[num(b.x), num(b.y)],
			[num(b.x + b.width), num(b.y)],
			[num(b.x + b.width), num(b.y + b.height)],
			[num(b.x), num(b.y + b.height)]
		]);
	}
	const rings = raw.map((r) => ringArea(r) < 0 ? [...r].reverse() : r);
	const dx = num(el.tx), dy = num(el.ty), rot = num(el.rot);
	if (!dx && !dy && !rot) return rings;
	const c = elementCenter(el);
	const rad = rot * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
	return rings.map((ring) => ring.map(([x, y]) => {
		let px = x, py = y;
		if (rot) {
			const ox = px - c.x, oy = py - c.y;
			px = c.x + ox * cos - oy * sin;
			py = c.y + ox * sin + oy * cos;
		}
		return [round1(px + dx), round1(py + dy)];
	}));
}
function pointInRings(p, rings) {
	let inside = false;
	const x = p[0], y = p[1];
	for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const a = ring[i], b = ring[j];
		if (a[1] > y !== b[1] > y && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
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
	if (t < -1e-7 || t > 1.0000001 || u < -1e-7 || u > 1.0000001) return null;
	return {
		t,
		x: a[0] + t * rx,
		y: a[1] + t * ry
	};
}
/** 按与另一组环的交点切开所有边。 */
function splitEdges(rings, other) {
	const otherEdges = [];
	for (const r of other) for (let i = 0; i < r.length; i++) otherEdges.push([r[i], r[(i + 1) % r.length]]);
	const out = [];
	for (const ring of rings) for (let i = 0; i < ring.length; i++) {
		const a = ring[i], b = ring[(i + 1) % ring.length];
		const cuts = [{
			t: 0,
			p: a
		}, {
			t: 1,
			p: b
		}];
		for (const [c, d] of otherEdges) {
			const it = segIntersection(a, b, c, d);
			if (it) cuts.push({
				t: it.t,
				p: [round1(it.x), round1(it.y)]
			});
		}
		cuts.sort((p, q) => p.t - q.t);
		for (let k = 0; k + 1 < cuts.length; k++) {
			const p = cuts[k].p, q = cuts[k + 1].p;
			if (dist2(p, q) > .001) out.push({
				a: p,
				b: q
			});
		}
	}
	return out;
}
var segKey = (p) => `${round1(p[0])}:${round1(p[1])}`;
/** 把留下的有向边串成闭合环。 */
function linkEdges(edges) {
	const byStart = /* @__PURE__ */ new Map();
	edges.forEach((e, i) => {
		const k = segKey(e.a);
		if (!byStart.has(k)) byStart.set(k, []);
		byStart.get(k).push(i);
	});
	const used = /* @__PURE__ */ new Set();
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
			if (next === void 0) break;
			cur = next;
		}
		if (ring.length >= 4 && segKey(ring[0]) === segKey(ring[ring.length - 1])) {
			ring.pop();
			if (Math.abs(ringArea(ring)) > .01) rings.push(ring);
		}
	}
	return rings;
}
/** 两团环做布尔；A 为「主体」，op 为 union / subtract / intersect / xor。 */
function booleanRings(A, B, op) {
	if (!A.length) return op === "union" || op === "xor" ? B.map((r) => [...r]) : [];
	if (!B.length) return op === "intersect" ? [] : A.map((r) => [...r]);
	const aEdges = splitEdges(A, B);
	const bEdges = splitEdges(B, A);
	const keep = [];
	const rev = (e) => ({
		a: e.b,
		b: e.a
	});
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
function booleanCombine(elements, op) {
	const ops = [
		"union",
		"subtract",
		"intersect",
		"xor"
	];
	if (!ops.includes(op)) throw new Error(`布尔运算只支持 ${ops.join(" / ")}`);
	const list = (elements || []).filter(Boolean);
	if (list.length < 2) throw new Error("至少选中两个图形才能做布尔运算");
	const style = list[0].grad ? { grad: { ...list[0].grad } } : { fill: list[0].fill || "#4C8DFF" };
	if (list[0].stroke) {
		style.stroke = list[0].stroke;
		style.sw = num(list[0].sw);
	}
	style.alpha = Number.isFinite(list[0].alpha) ? list[0].alpha : 1;
	const ringsOf = (el, i) => shapeRings(el).map((r) => r.map((p) => [round1(p[0] + i * .01), round1(p[1] + i * .01)]));
	let rings = ringsOf(list[0], 0);
	const rest = list.slice(1);
	if (op === "subtract") {
		let cut = [];
		for (let i = 0; i < rest.length; i++) cut = booleanRings(cut, ringsOf(rest[i], i + 1), "union");
		rings = booleanRings(rings, cut, "subtract");
	} else if (op === "xor") {
		const others = [];
		for (let i = 0; i < rest.length; i++) others.push(ringsOf(rest[i], i + 1));
		const onlyA = booleanRings(rings, others.flat(), "subtract");
		let onlyB = [];
		for (let i = 0; i < others.length; i++) {
			const minus = [rings, ...others.filter((_, k) => k !== i)].flat();
			onlyB = booleanRings(onlyB, booleanRings(others[i], minus, "subtract"), "union");
		}
		rings = booleanRings(onlyA, onlyB, "union");
	} else for (let i = 0; i < rest.length; i++) rings = booleanRings(rings, ringsOf(rest[i], i + 1), op);
	const outers = rings.filter((r) => ringArea(r) > 0);
	const holes = rings.filter((r) => ringArea(r) < 0);
	const specs = [];
	for (const outer of outers) {
		const own = holes.filter((h) => pointInRings([h[0][0], h[0][1]], [outer]));
		specs.push({
			t: "polygon",
			pts: outer.map((p) => [round1(p[0]), round1(p[1])]),
			...own.length ? { holes: own.map((h) => h.map((p) => [round1(p[0]), round1(p[1])])) } : {},
			...structuredCloneish(style),
			tx: 0,
			ty: 0
		});
	}
	for (const h of holes) {
		if (outers.some((o) => pointInRings([h[0][0], h[0][1]], [o]))) continue;
		specs.push({
			t: "polygon",
			pts: [...h].reverse().map((p) => [round1(p[0]), round1(p[1])]),
			...structuredCloneish(style),
			tx: 0,
			ty: 0
		});
	}
	return specs;
}
/** 变形：把元素几何按 (ox,oy) 为中心缩放；位移与旋转保持。 */
function scaleElementGeometry(el, sx, sy, ox, oy) {
	if (!el || !Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return el;
	const X = (v) => round1(ox + (num(v) - ox) * sx);
	const Y = (v) => round1(oy + (num(v) - oy) * sy);
	const scalePts = (pts) => (pts || []).map((p) => [X(p[0]), Y(p[1])]);
	if (el.t === "rect" || el.t === "gradient") {
		const x = X(el.x), y = Y(el.y), x2 = X(num(el.x) + num(el.w)), y2 = Y(num(el.y) + num(el.h));
		el.x = Math.min(x, x2);
		el.y = Math.min(y, y2);
		el.w = Math.max(.5, Math.abs(x2 - x));
		el.h = Math.max(.5, Math.abs(y2 - y));
		if (el.t === "gradient") {
			el.x1 = X(el.x1);
			el.y1 = Y(el.y1);
			el.x2 = X(el.x2);
			el.y2 = Y(el.y2);
			if (el.r) el.r = round1(num(el.r) * (Math.abs(sx) + Math.abs(sy)) / 2);
		}
	} else if (el.t === "ellipse") {
		el.cx = X(el.cx);
		el.cy = Y(el.cy);
		el.rx = Math.max(.5, round1(num(el.rx) * Math.abs(sx)));
		el.ry = Math.max(.5, round1(num(el.ry) * Math.abs(sy)));
	} else if (el.t === "line") {
		el.x1 = X(el.x1);
		el.y1 = Y(el.y1);
		el.x2 = X(el.x2);
		el.y2 = Y(el.y2);
		el.sw = Math.max(.5, round1(num(el.sw, 2) * Math.min(Math.abs(sx), Math.abs(sy))));
	} else if (el.t === "polygon" || el.t === "path") {
		el.pts = scalePts(el.pts);
		if (el.t === "polygon" && el.holes) el.holes = el.holes.map(scalePts);
		if (el.t === "path") el.width = Math.max(.5, round1(num(el.width, 2) * Math.min(Math.abs(sx), Math.abs(sy))));
		else if (el.sw) el.sw = Math.max(0, round1(num(el.sw) * Math.min(Math.abs(sx), Math.abs(sy))));
	}
	if (el.t === "path" && el.cuts) for (const cut of el.cuts) {
		cut.pts = cut.pts.map(([x, y]) => [X(x), Y(y)]);
		cut.size = Math.max(.5, round1(cut.size * Math.min(sx, sy)));
	}
	if ((el.t === "rect" || el.t === "ellipse") && el.sw) el.sw = Math.max(.5, round1(el.sw * Math.min(sx, sy)));
	if (el.t === "text") {
		const b = el.bbox;
		if (b) el.bbox = {
			x: X(b.x),
			y: Y(b.y),
			width: b.width * sx,
			height: b.height * sy
		};
		const [a, d, x, y] = el.textMatrix || [
			1,
			1,
			0,
			0
		];
		el.textMatrix = [
			a * sx,
			d * sy,
			ox + (x - ox) * sx,
			oy + (y - oy) * sy
		];
	}
	if (el.grad) {
		const g = el.grad;
		g.x1 = X(g.x1);
		g.x2 = X(g.x2);
		g.y1 = Y(g.y1);
		g.y2 = Y(g.y2);
		if (g.r) g.r = round1(g.r * (sx + sy) / 2);
	}
	if (el.rcx !== void 0) {
		el.rcx = X(el.rcx);
		el.rcy = Y(el.rcy);
	}
	return el;
}
/** 旋转元素（度）；第一次旋转时把当前几何中心固化为旋转中心。 */
function rotateElement(el, deg) {
	if (!el) return el;
	const n = Number(deg);
	if (!Number.isFinite(n) || Math.abs(n) < 1e-6) {
		delete el.rot;
		delete el.rcx;
		delete el.rcy;
		return el;
	}
	if (!el.rot) {
		const c = elementCenter(el);
		el.rcx = c.x;
		el.rcy = c.y;
	}
	el.rot = (n % 360 + 360) % 360;
	return el;
}
// store.mjs
/**
* 位图工作台数据层：读取 ~/.mskit/seedream/<sessionHash>/images.json 与图片文件。
* 会话 hash 规则与 seedream Node 版一致：sha256(sessionId)。
* 图层顺序、可见/锁定/透明度/画布内位置等视图状态仅存在本进程内存（浏览工具，不污染 images.json）。
*/
var DATA_DIR = ".mskit";
var ROOT_DIR = "seedream";
var REGISTRY = "images.json";
function hashSession(sessionId) {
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
function seedreamRoot() {
	return workspace()?.root ?? path.join(dataRoot(), DATA_DIR, ROOT_DIR);
}
var HASH_RE = /^[a-f0-9]{64}$/i;
var PLACEHOLDER_RE = /^\$\{[^{}]+\}$/;
function sessionIdFromEnv() {
	const sid = process.env.QODER_SESSION_ID || process.env.SEEDREAM_SESSION_ID;
	if (!sid || !sid.trim() || PLACEHOLDER_RE.test(sid.trim())) return null;
	return sid.trim();
}
function workbenchPointerPath() {
	return path.join(seedreamRoot(), "workbench-session.json");
}
/** 工作台当前查看的会话：写入共享指针，让助手界面与其他工作台进程看到同一选择。 */
function setWorkbenchSessionHash(hash) {
	if (!HASH_RE.test(String(hash || "").trim())) throw new Error("无效的 sessionHash");
	writeFileAtomic(workbenchPointerPath(), JSON.stringify({
		sessionId: sessionIdFromEnv(),
		sessionHash: String(hash).trim().toLowerCase(),
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	}, null, 2));
}
function selectedWorkbenchHash() {
	try {
		const p = JSON.parse(fs.readFileSync(workbenchPointerPath(), "utf8"));
		const sid = sessionIdFromEnv();
		if (sid && p?.sessionId !== sid) return null;
		if (typeof p.sessionHash !== "string" || !HASH_RE.test(p.sessionHash.trim())) return null;
		const h = p.sessionHash.trim().toLowerCase();
		return fs.existsSync(path.join(seedreamRoot(), h, REGISTRY)) ? h : null;
	} catch {
		return null;
	}
}
/** 当前会话 hash：显式入参 > 工作台共享选择 > QODER_SESSION_ID > current-session.json > 最新目录。 */
function resolveSessionHash(explicit) {
	const w = workspace();
	if (w) {
		if (explicit && explicit !== w.id) throw Error("项目目录已切换，请刷新工作台");
		return w.id;
	}
	if (typeof explicit === "string" && HASH_RE.test(explicit.trim())) return explicit.trim().toLowerCase();
	const selected = selectedWorkbenchHash();
	if (selected) return selected;
	const sid = sessionIdFromEnv();
	if (sid) return hashSession(sid);
	const root = seedreamRoot();
	let fallback = null;
	const populated = (h) => {
		try {
			return JSON.parse(fs.readFileSync(path.join(root, h, REGISTRY), "utf8")).images.some((i) => i && !i.archived);
		} catch {
			return false;
		}
	};
	try {
		const cur = JSON.parse(fs.readFileSync(path.join(root, "current-session.json"), "utf8"));
		if (typeof cur.sessionHash === "string" && /^[a-f0-9]{64}$/i.test(cur.sessionHash)) {
			fallback = cur.sessionHash.toLowerCase();
			if (populated(fallback)) return fallback;
		}
	} catch {}
	try {
		const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-f0-9]{64}$/i.test(d.name)).map((d) => ({
			name: d.name,
			mtime: fs.statSync(path.join(root, d.name)).mtimeMs
		})).sort((a, b) => b.mtime - a.mtime);
		return dirs.find((d) => populated(d.name))?.name || fallback || dirs[0]?.name || null;
	} catch {}
	return null;
}
function sessionStamp(stat) {
	return [
		stat.dev,
		stat.ino,
		stat.birthtimeMs,
		stat.mtimeMs
	].join(":");
}
function deleteSession(hash, stamp) {
	if (workspace() || typeof hash !== "string" || !HASH_RE.test(hash)) throw Error("只能删除会话列表中的项目");
	const root = path.join(dataRoot(), DATA_DIR, ROOT_DIR);
	const dir = path.join(root, hash);
	for (const p of [
		path.dirname(root),
		root,
		dir
	]) {
		const stat = fs.lstatSync(p);
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("不能删除链接或非会话目录");
		if (p === dir && sessionStamp(stat) !== stamp) throw Error("会话目录已变化，请刷新列表后重新确认");
	}
	fs.rmSync(dir, { recursive: true });
	resetFolderState(hash);
	for (const file of ["current-session.json", "workbench-session.json"]) {
		const pointer = path.join(root, file);
		try {
			if (fs.lstatSync(pointer).isFile() && JSON.parse(fs.readFileSync(pointer, "utf8")).sessionHash === hash) fs.unlinkSync(pointer);
		} catch {}
	}
}
function listSessions() {
	if (workspace()) return {
		sessions: [],
		current: workspace().id
	};
	const root = seedreamRoot();
	const current = resolveSessionHash();
	let dirs = [];
	try {
		dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-f0-9]{64}$/i.test(d.name)).map((d) => {
			const dir = path.join(root, d.name);
			let count = 0;
			try {
				const reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
				count = Array.isArray(reg.images) ? reg.images.length : 0;
			} catch {}
			const stat = fs.lstatSync(dir);
			return {
				hash: d.name,
				imageCount: count,
				mtime: stat.mtimeMs,
				current: d.name === current,
				directory: dir,
				stamp: sessionStamp(stat)
			};
		}).sort((a, b) => b.mtime - a.mtime);
	} catch {}
	return {
		current,
		sessions: dirs
	};
}
var MIME_BY_EXT = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".bmp": "image/bmp",
	".avif": "image/avif",
	".heic": "image/heic",
	".heif": "image/heif"
};
/** 读取会话内图片为 data URI；单张上限 12MB 以内联进 MCP 消息。 */
var MAX_INLINE_BYTES = 0xc00000;
function bitmapChunk({ sessionHash, index, offset = 0, stamp, original = false, brushBase = false }) {
	const { dir, reg } = readRegistry(sessionHash);
	const img = reg?.images?.[index];
	if (!Number.isSafeInteger(index) || index < 0 || !img || img.archived || !original && img.format === "svg") throw new Error("无效的位图图层");
	const file = path.basename(String(img.file_name || img.relative_path || ""));
	const archived = brushBase || original;
	if (archived && (!/^[0-9a-f]{64}$/.test(stamp) || stamp !== img.effects?.[brushBase ? "brushBase" : "original"]?.asset)) throw Error("底图或智能对象原件不可用");
	const fd = fs.openSync(archived ? path.join(path.dirname(seedreamRoot()), "seedream-projects", "objects", stamp) : path.join(dir, file), "r");
	try {
		const stat = fs.fstatSync(fd);
		if (!archived && stamp !== pixelStamp(stat)) throw new Error("图片已更新，请刷新");
		if (!Number.isSafeInteger(offset) || offset < 0 || offset >= stat.size || offset % 24576) throw new Error("无效的分块位置");
		const buf = Buffer.alloc(Math.min(24576, stat.size - offset));
		if (fs.readSync(fd, buf, 0, buf.length, offset) !== buf.length) throw new Error("图片读取不完整");
		const next = offset + buf.length;
		return {
			data: buf.toString("base64"),
			next: next < stat.size ? next : null
		};
	} finally {
		fs.closeSync(fd);
	}
}
function pixelStamp(stat) {
	return [
		stat.size,
		stat.mtimeMs,
		stat.ctimeMs
	].join(":");
}
function readSessionState(sessionHash, viewState, options = {}) {
	const inline = options.inline !== false;
	const hash = resolveSessionHash(sessionHash);
	if (!hash) return emptyState();
	const dir = path.join(seedreamRoot(), hash);
	let reg = null;
	try {
		reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
	} catch {
		return {
			...emptyState(),
			sessionHash: hash
		};
	}
	const entries = Array.isArray(reg.images) ? reg.images : [];
	restoreProjectLayout(viewState, entries);
	const savedOrder = viewState?.order;
	const indexed = entries.map((img, i) => ({
		img,
		i
	}));
	if (Array.isArray(savedOrder)) indexed.sort((a, b) => {
		const pa = savedOrder.indexOf(a.i), pb = savedOrder.indexOf(b.i);
		return (pa < 0 ? a.i : pa) - (pb < 0 ? b.i : pb);
	});
	const layers = [];
	const warnings = [];
	const drafts = draftFor(hash);
	for (const { img, i } of indexed) {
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
				svg = (img.draft === true ? drafts?.get(i) : null) || null;
				if (!svg && img.draft && img.saved_draft && /^[a-f0-9]{64}$/.test(img.saved_draft)) try {
					svg = fs.readFileSync(path.join(path.dirname(seedreamRoot()), "seedream-projects", "objects", img.saved_draft), "utf8");
					draftFor(hash, true).set(i, svg);
				} catch {}
				if (!svg) try {
					svg = fs.readFileSync(file, "utf8");
				} catch {
					svg = null;
				}
				if (img.draft === true && !svg) continue;
				const dim = svg ? svgSize(svg) : null;
				width = dim?.width || Number(img.width) || null;
				height = dim?.height || Number(img.height) || null;
				if (inline && svg) src = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
			} else if (!inline) {
				const fd = fs.openSync(file, "r");
				try {
					const stat = fs.fstatSync(fd);
					if (stat.size) stamp = pixelStamp(stat);
					const head = Buffer.alloc(64);
					const n = fs.readSync(fd, head, 0, 64, 0);
					const dim = pngSize(head.subarray(0, n));
					if (dim) {
						width = dim.width;
						height = dim.height;
					}
				} finally {
					fs.closeSync(fd);
				}
			} else if (fs.statSync(file).size > 0xc00000) warnings.push(`${fileName} 超过 ${Math.round(MAX_INLINE_BYTES / 1024 / 1024)}MB，未内联`);
			else {
				const buf = fs.readFileSync(file);
				src = `data:${MIME_BY_EXT[path.extname(fileName).toLowerCase()] || "image/png"};base64,${buf.toString("base64")}`;
				const dim = pngSize(buf);
				if (dim) {
					width = dim.width;
					height = dim.height;
				}
			}
		} catch {
			warnings.push(`${fileName} 读取失败`);
		}
		if (!width && Number(img.width) > 0) width = Number(img.width);
		if (!height && Number(img.height) > 0) height = Number(img.height);
		layers.push({
			index: i,
			id: String(img.id || `layer-${i}`),
			name: fileName.replace(/\.[^.]+$/, ""),
			fileName,
			format,
			draft: img.draft === true,
			svg,
			tool: img.tool || "seedream",
			prompt: img.prompt || null,
			mime: MIME_BY_EXT[path.extname(fileName).toLowerCase()] || "image/png",
			size: img.size || 0,
			createdAt: img.created_at || null,
			src,
			stamp,
			width,
			height,
			effects: img.effects || null,
			groupId: img.group_id || null,
			groupKind: img.group_kind || null,
			groupIndex: typeof img.group_index === "number" ? img.group_index : i,
			docName: img.doc_name || null,
			docOrder: Number.isFinite(img.doc_order) ? Number(img.doc_order) : null,
			visible: viewState?.hidden?.includes(i) ? false : true,
			locked: !!viewState?.locked?.includes(i),
			opacity: typeof viewState?.opacity?.[i] === "number" ? viewState.opacity[i] : 1,
			offsetX: Number(viewState?.offsets?.[i]?.x) || 0,
			offsetY: Number(viewState?.offsets?.[i]?.y) || 0,
			rotation: Number(viewState?.transforms?.[i]?.rotation) || 0,
			scaleX: Number(viewState?.transforms?.[i]?.scaleX) > 0 ? Number(viewState.transforms[i].scaleX) : 1,
			scaleY: Number(viewState?.transforms?.[i]?.scaleY) > 0 ? Number(viewState.transforms[i].scaleY) : 1,
			blend: viewState?.blends?.[i] || "normal",
			adjustments: viewState?.adjustments?.[i] || null
		});
	}
	const documents = buildDocuments(layers, viewState);
	for (const l of layers) l.name = entries[l.index].layer_name || l.name;
	for (const doc of documents) {
		doc.projectId = reg.images[doc.layerIndexes[0]].project_id || doc.id;
		const meta = reg.projects?.[doc.projectId];
		if (meta?.name) doc.name = meta.name;
		if (meta?.libraryKey) doc.libraryKey = meta.libraryKey;
		if (Number.isFinite(meta?.order)) doc.order = meta.order;
	}
	documents.sort((a, b) => a.order - b.order);
	documents.forEach((d, i) => {
		d.tabLabel = i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
	});
	const closed = /* @__PURE__ */ new Map();
	for (const img of entries) {
		if (!img.archived || !img.archived_doc || img.archived_reason !== "tab-closed" || img.files_deleted) continue;
		const id = img.archived_doc, projectId = img.project_id || id;
		if (!closed.has(id)) closed.set(id, {
			id,
			projectId,
			name: reg.projects?.[projectId]?.name || img.doc_name || img.file_name,
			layerCount: 0
		});
		closed.get(id).layerCount++;
	}
	const activeDocumentId = pickActiveDocument(documents, viewState?.activeDocumentId || documents.find((d) => d.projectId === reg.activeProjectId)?.id);
	const current = documents.find((d) => d.id === activeDocumentId);
	const draftSet = new Set(layers.filter((l) => l.draft).map((l) => l.index));
	for (const doc of documents) doc.unsaved = doc.layerIndexes.some((i) => draftSet.has(i));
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
		activeDocumentId,
		activeProjectId: current?.projectId || null,
		archivedDocuments: [...closed.values()],
		warnings,
		view: viewState?.view || {
			panX: 0,
			panY: 0,
			zoom: 1
		},
		selected: current?.layerIndexes.includes(viewState?.selected) ? viewState.selected : null,
		selection: viewState?.selection ?? null
	};
}
/**
* 只读「文档模型」：走 images.json + 视图状态算出标签页/图层结构，但不内联像素
* （inline:false 只读文件头拿尺寸）。生成流程落盘并写完 JSON 后调它，
* 确认模型真的建出来了，再把结构摘要回给上层。
*/
function readDocumentModel(sessionHash) {
	return readSessionState(sessionHash, getView(sessionHash), { inline: false });
}
/** 文档模型摘要：只留结构（标签页 → 图层 index），给生成回执 / 日志用，不带像素。 */
function documentModelSummary(state) {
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
			unsaved: d.unsaved === true
		}))
	};
}
/**
* 把扁平图层组织成标签页（documents）：
*  - layer-stack（图层拆分）：同一次生成的多个 PNG 是同一张图的层 → 1 个标签页，按 group_index 顺序叠加
*  - sequence（组图 / 并行候选）：每张都是独立成品 → 每张图 1 个标签页
*  - single / 无元数据：每张图 1 个标签页；旧数据若同 prompt、同尺寸且来自图文生图，则启发式合并为叠加组
* 标签页只是视图分组，图层总数始终等于 PNG 图数，不新增也不删除图层。
*/
function buildDocuments(layers, viewState) {
	const stackGroups = /* @__PURE__ */ new Map();
	const singles = [];
	const legacyStack = /* @__PURE__ */ new Map();
	for (const layer of layers) if (layer.groupKind === "layer-stack" && layer.groupId) {
		if (!stackGroups.has(layer.groupId)) stackGroups.set(layer.groupId, []);
		stackGroups.get(layer.groupId).push(layer);
	} else if (!layer.groupKind && layer.tool === "image_to_image" && layer.width && layer.height) {
		const key = `legacy:${layer.prompt || ""}:${layer.width}x${layer.height}`;
		if (!legacyStack.has(key)) legacyStack.set(key, []);
		legacyStack.get(key).push(layer);
	} else singles.push(layer);
	for (const [key, group] of legacyStack) {
		if (group.length < 2) {
			singles.push(...group);
			continue;
		}
		stackGroups.set(key, group);
	}
	const docs = [];
	for (const [groupId, group] of stackGroups) {
		const order = Array.isArray(viewState?.order) ? viewState.order : null;
		const rank = (l) => order ? order.indexOf(l.index) < 0 ? 1e5 + l.groupIndex : order.indexOf(l.index) : l.groupIndex;
		const ordered = [...group].sort((a, b) => rank(a) - rank(b));
		const first = ordered.find((l) => !l.effects?.stackAdjustment) || ordered[0];
		const label = first.prompt ? String(first.prompt).slice(0, 18) : first.name;
		docs.push({
			id: `stack-${groupId}`,
			name: first.docName || `分层图 · ${label}`,
			kind: "stack",
			groupKind: "layer-stack",
			groupId,
			layerCount: ordered.length,
			layerIndexes: ordered.map((l) => l.index),
			order: Math.min(...ordered.map((l) => l.docOrder != null ? l.docOrder : l.index)),
			width: first.width,
			height: first.height
		});
	}
	for (const layer of singles) docs.push({
		id: `single-${layer.index}`,
		name: layer.docName || layer.name,
		kind: "single",
		groupKind: layer.groupKind === "sequence" ? "sequence" : "single",
		groupId: layer.groupId,
		layerCount: 1,
		layerIndexes: [layer.index],
		order: layer.docOrder != null ? layer.docOrder : layer.index,
		width: layer.width,
		height: layer.height
	});
	docs.sort((a, b) => a.order - b.order);
	docs.forEach((d, i) => {
		d.tabLabel = i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
	});
	return docs;
}
function pickActiveDocument(documents, wanted) {
	if (documents.length === 0) return null;
	if (wanted && documents.some((d) => d.id === wanted)) return wanted;
	return documents[0].id;
}
function emptyState() {
	return {
		sessionHash: null,
		layers: [],
		documents: [],
		activeDocumentId: null,
		warnings: [],
		view: {
			panX: 0,
			panY: 0,
			zoom: 1
		},
		selected: null,
		selection: null
	};
}
/** 仅解析 PNG IHDR，避免引入图像库。 */
function pngSize(buf) {
	if (buf.length < 24) return null;
	const sig = [
		137,
		80,
		78,
		71,
		13,
		10,
		26,
		10
	];
	for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return null;
	if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
	return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20)
	};
}
/**
* 读图片真实尺寸：PNG 走文件头（零依赖），其余格式（jpg/webp）用 sharp 兜底。
* 只在「落盘写注册表」时用一次，避免注册表里尺寸缺失导致文档模型画布算错。
*/
async function imageSizeOf(buf) {
	const quick = pngSize(buf);
	if (quick) return quick;
	try {
		const meta = await sharpLib()(buf).metadata();
		if (meta?.width > 0 && meta?.height > 0) return {
			width: meta.width,
			height: meta.height
		};
	} catch {}
	return null;
}
/** 矢量图转 PNG：参考图、合成、转位图都走这一条（libvips 原生解码 SVG）。 */
async function svgToPngBuffer(svgText, density = 72) {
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
function writeFileAtomic(file, data) {
	const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
	const tmp = `${file}.part`;
	const fd = fs.openSync(tmp, "w", 384);
	try {
		fs.writeSync(fd, buf);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	fs.renameSync(tmp, file);
	const size = fs.statSync(file).size;
	if (size !== buf.length) {
		try {
			fs.unlinkSync(file);
		} catch {}
		throw new Error(`落盘校验失败：${path.basename(file)} 期望 ${buf.length} 字节，实际 ${size} 字节`);
	}
	return file;
}
var views = /* @__PURE__ */ new Map();
function getView(hash) {
	if (!views.has(hash)) views.set(hash, {
		hidden: [],
		locked: [],
		opacity: {},
		offsets: {},
		order: null,
		selected: null,
		transforms: {},
		blends: {},
		adjustments: {},
		activeDocumentId: null,
		selection: null,
		canvasSizes: {},
		view: {
			panX: 0,
			panY: 0,
			zoom: 1
		}
	});
	return views.get(hash);
}
function mutateView(hash, fn) {
	const v = getView(hash);
	fn(v);
	return v;
}
var svgDrafts = /* @__PURE__ */ new Map();
function draftFor(hash, create = false) {
	if (!hash) return null;
	let m = svgDrafts.get(hash);
	if (!m && create) {
		m = /* @__PURE__ */ new Map();
		svgDrafts.set(hash, m);
	}
	return m || null;
}
/** 丢弃某个图层的矢量草稿：图层被换成位图 / 删除 / 栅格化后，草稿不能再留着。 */
function dropDraft(hash, index) {
	draftFor(hash)?.delete(index);
}
/** 从 SVG 头里取尺寸：优先 width/height，其次 viewBox。 */
function svgSize(text) {
	const s = String(text || "");
	const wm = /\bwidth\s*=\s*"([\d.]+)/i.exec(s);
	const hm = /\bheight\s*=\s*"([\d.]+)/i.exec(s);
	if (wm && hm) return {
		width: Math.round(Number(wm[1])),
		height: Math.round(Number(hm[1]))
	};
	const vm = /viewBox\s*=\s*"\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
	if (vm) return {
		width: Math.round(Number(vm[1])),
		height: Math.round(Number(vm[2]))
	};
	return null;
}
function escapeXml(text) {
	return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/** 空白矢量层：图形模型内嵌在 <desc> 里，前端解析回来还能继续矢量编辑。 */
function emptyVectorSvg(width, height, fill = null) {
	const w = Math.max(1, Math.round(width));
	const h = Math.max(1, Math.round(height));
	const elements = fill ? [{
		t: "rect",
		x: 0,
		y: 0,
		w,
		h,
		fill,
		stroke: null,
		sw: 0,
		alpha: 1
	}] : [];
	const rect = fill ? `  <rect x="0" y="0" width="${w}" height="${h}" fill="${fill}"/>` : "";
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
		`<desc id="mskit-vector">${escapeXml(JSON.stringify({
			v: 1,
			w,
			h,
			elements
		}))}</desc>`,
		...rect ? [rect] : [],
		`</svg>`,
		``
	].join("\n");
}
function historyFor(hash, index) {
	const v = getView(hash);
	const state = readDocumentModel(hash);
	const doc = state.documents.find((d) => index == null ? d.id === state.activeDocumentId : d.layerIndexes.includes(index));
	v.histories ||= /* @__PURE__ */ new Map();
	const key = doc?.projectId || null;
	if (!v.histories.has(key)) v.histories.set(key, {
		undo: [],
		redo: []
	});
	return v.histories.get(key);
}
/** 清空撤销 / 重做：破坏性操作（如压平）后历史里只剩指向已归档图层的快照，留着会把空图层撤销回来。 */
function clearEditHistory(hash) {
	const h = historyFor(hash);
	h.undo.length = 0;
	h.redo.length = 0;
}
var IMPORT_MAX_BYTES = 8388608;
var EXT_BY_MIME = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
	"image/bmp": ".bmp",
	"image/avif": ".avif"
};
var IMAGE_EXTS = /* @__PURE__ */ new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif",
	".bmp",
	".avif"
]);
/**
* 系统「下载」目录候选（跨平台）：
*  - Windows：%USERPROFILE%\Downloads；OneDrive 把「下载」重定向时在 %OneDrive%\Downloads
*  - macOS：~/Downloads
*  - Linux：先问 xdg-user-dir（本地化后可能是 ~/下载），再退回 ~/Downloads
* 只返回真实存在的目录，顺序即优先级。
*/
function downloadsDirs() {
	const home = os.homedir();
	const raw = [];
	if (process.platform === "win32") {
		const profile = process.env.USERPROFILE || home;
		raw.push(path.join(profile, "Downloads"));
		if (process.env.OneDrive) raw.push(path.join(process.env.OneDrive, "Downloads"));
		raw.push(path.join(profile, "OneDrive", "Downloads"));
	} else if (process.platform === "darwin") raw.push(path.join(home, "Downloads"));
	else {
		try {
			const out = execFileSync("xdg-user-dir", ["DOWNLOAD"], {
				encoding: "utf8",
				timeout: 1500
			}).trim();
			if (out && out !== home && path.isAbsolute(out)) raw.push(out);
		} catch {}
		raw.push(path.join(home, "Downloads"), path.join(home, "下载"));
	}
	const seen = /* @__PURE__ */ new Set();
	const dirs = [];
	for (const candidate of raw) {
		const abs = path.resolve(candidate);
		if (seen.has(abs)) continue;
		seen.add(abs);
		try {
			if (fs.statSync(abs).isDirectory()) dirs.push(abs);
		} catch {}
	}
	return dirs;
}
var exportUploads = /* @__PURE__ */ new Map();
var maxExportBytes = 268435456;
function discardExport(job) {
	clearTimeout(job.timer);
	exportUploads.delete(job.id);
	if (job.fd != null) try {
		fs.closeSync(job.fd);
	} catch {}
	try {
		fs.unlinkSync(job.tmp);
	} catch {}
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
	if (bytes < 12 || fs.readSync(fd, head, 0, 12, 0) !== 12 || fs.readSync(fd, tail, 0, 12, bytes - 12) !== 12 || sniffMime(head) !== mime || mime === "image/png" && tail.toString("hex") !== "0000000049454e44ae426082" || mime === "image/jpeg" && tail.readUInt16BE(10) !== 65497 || mime === "image/webp" && head.readUInt32LE(4) + 8 !== bytes) throw new Error("图片格式不符或数据不完整");
	fs.closeSync(fd);
	job.fd = null;
	if (targetPath) {
		fs.renameSync(tmp, targetPath);
		if (fs.statSync(targetPath).size !== bytes) throw new Error("导出文件大小校验失败");
		return {
			saved: true,
			filePath: targetPath,
			fileName: path.basename(targetPath),
			directory: path.dirname(targetPath),
			bytes,
			mime
		};
	}
	const ext = mime === "image/png" ? ".png" : mime === "image/jpeg" ? ".jpg" : ".webp";
	const base = String(fileName || "export").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().replace(/\.(png|jpe?g|webp)$/i, "").slice(0, 120) || "export";
	for (let i = 0; i < 1e3; i++) {
		const target = path.join(dir, base + (i ? " (" + i + ")" : "") + ext);
		try {
			try {
				fs.linkSync(tmp, target);
			} catch (e) {
				if (![
					"EPERM",
					"ENOTSUP",
					"ENOSYS",
					"EOPNOTSUPP"
				].includes(e.code)) throw e;
				fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL);
			}
		} catch (e) {
			if (e.code === "EEXIST") continue;
			throw e;
		}
		if (fs.statSync(target).size !== bytes) throw new Error("导出文件大小校验失败");
		return {
			saved: true,
			filePath: target,
			fileName: path.basename(target),
			directory: dir,
			bytes,
			mime
		};
	}
	throw new Error("同名文件过多，请修改导出文件名");
}
function saveExportImage(fileName, dataUrl, { uploadId, offset, totalBytes, sessionHash, targetPath } = {}) {
	const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
	if (!m) throw new Error("导出数据必须是 PNG / JPEG / WebP 的 data URL");
	const buf = Buffer.from(m[2], "base64");
	if (!buf.length) throw new Error("导出数据为空，未生成文件");
	const chunked = uploadId !== void 0 || offset !== void 0 || totalBytes !== void 0;
	if (!chunked) {
		uploadId = randomUUID();
		offset = 0;
		totalBytes = buf.length;
	}
	if (typeof uploadId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(uploadId) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(totalBytes) || totalBytes > maxExportBytes || offset + buf.length > totalBytes || chunked && buf.length > 98304) throw new Error("导出分块无效或图片超过 256 MB");
	if (targetPath !== void 0 && (typeof targetPath !== "string" || !path.isAbsolute(targetPath))) throw new Error("导出目标路径必须是绝对路径");
	const mime = m[1];
	let job = exportUploads.get(uploadId);
	if (!job && offset === 0) {
		if (exportUploads.size >= 8) throw new Error("正在导出的图片过多，请稍后重试");
		const dir = targetPath ? path.dirname(targetPath) : downloadsDirs()[0] || path.join(os.homedir(), "Downloads");
		fs.mkdirSync(dir, { recursive: true });
		const tmp = path.join(dir, ".seedream-" + randomUUID() + ".part");
		job = {
			id: uploadId,
			sessionHash,
			fileName,
			mime,
			total: totalBytes,
			next: 0,
			targetPath,
			dir,
			tmp,
			fd: fs.openSync(tmp, "wx+", 384)
		};
		exportUploads.set(uploadId, job);
	}
	if (!job || job.sessionHash !== sessionHash || job.fileName !== fileName || job.mime !== mime || job.total !== totalBytes || job.next !== offset || job.targetPath !== targetPath) throw new Error("图片传输已中断，请重新导出");
	clearTimeout(job.timer);
	try {
		fs.writeFileSync(job.fd, buf);
		job.next += buf.length;
		if (job.next < totalBytes) {
			job.timer = setTimeout(() => discardExport(job), 12e4);
			job.timer.unref();
			return {
				saved: false,
				next: job.next
			};
		}
		return publishExport(job);
	} finally {
		if (job.next === totalBytes || job.next === offset) discardExport(job);
	}
}
/** 「下载」目录里最新的图片（默认 12 张），按修改时间倒序。 */
function listDownloadsImages(limit = 12) {
	const found = [];
	for (const dir of downloadsDirs()) {
		let names = [];
		try {
			names = fs.readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!IMAGE_EXTS.has(path.extname(name).toLowerCase())) continue;
			const full = path.join(dir, name);
			try {
				const st = fs.statSync(full);
				if (!st.isFile() || !st.size || st.size > IMPORT_MAX_BYTES) continue;
				found.push({
					path: full,
					name,
					size: st.size,
					mtime: st.mtimeMs
				});
			} catch {}
		}
	}
	found.sort((a, b) => b.mtime - a.mtime);
	return found.slice(0, Math.max(1, Math.min(50, Number(limit) || 12)));
}
/** 绝对路径直接用；裸文件名先在「下载」目录里找（跨平台默认位置）。 */
function resolveImportPath(input) {
	const raw = String(input || "").trim();
	if (!raw) return null;
	if (workspace() && !path.isAbsolute(raw)) {
		const local = path.resolve(workspace().directory, raw);
		return fs.existsSync(local) && fs.statSync(local).isFile() ? local : null;
	}
	if (path.isAbsolute(raw)) try {
		if (fs.statSync(raw).isFile()) return path.resolve(raw);
	} catch {}
	for (const dir of downloadsDirs()) {
		const candidate = path.join(dir, raw);
		try {
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch {}
	}
	return null;
}
/** 打开（或新建）会话注册表用于写入。 */
function registryForWrite(sessionHash) {
	let hash = resolveSessionHash(sessionHash);
	if (!hash) {
		hash = hashSession(randomUUID());
		fs.mkdirSync(path.join(seedreamRoot(), hash), { recursive: true });
		fs.writeFileSync(path.join(seedreamRoot(), "current-session.json"), JSON.stringify({ sessionHash: hash }), {
			encoding: "utf8",
			mode: 384
		});
	}
	const dir = path.join(seedreamRoot(), hash);
	fs.mkdirSync(dir, { recursive: true });
	const regPath = path.join(dir, REGISTRY);
	let reg;
	try {
		reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
	} catch {
		if (workspace()) throw Error("项目索引读取失败，已停止写入");
		reg = {
			version: 1,
			sessionHash: hash,
			sessionId: null,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
			count: 0,
			images: []
		};
	}
	if (!Array.isArray(reg.images)) reg.images = [];
	return {
		hash,
		dir,
		regPath,
		reg
	};
}
/** 把一张图片写进会话目录并登记成 single 图层（导入的唯一落盘口）。 */
async function addImportedImage({ dir, reg }, { buf, mime, label, originPath = null }) {
	const ext = EXT_BY_MIME[mime] || ".png";
	const safe = String(label || "imported").replace(/[\\/:*?"<>|]/g, "_").replace(/\.[^.]+$/, "").slice(0, 60) || "imported";
	const fileName = `import-${randomUUID().slice(0, 8)}-${safe}${ext}`;
	fs.writeFileSync(path.join(dir, fileName), buf, { mode: 384 });
	const dim = await imageSizeOf(buf);
	const entry = {
		id: `img_${randomUUID().slice(0, 8)}`,
		file_name: fileName,
		path: path.join(dir, fileName).replace(/\\/g, "/"),
		relative_path: fileName,
		size: buf.length,
		mime_type: mime,
		created_at: (/* @__PURE__ */ new Date()).toISOString(),
		tool: "imported",
		prompt: null,
		source: "local-import",
		status: "saved",
		group_kind: "single",
		...dim ? {
			width: dim.width,
			height: dim.height
		} : {}
	};
	if (originPath) entry.origin_path = String(originPath).replace(/\\/g, "/");
	reg.images.push(entry);
	return fileName;
}
async function importImages(sessionHash, files) {
	const ctx = registryForWrite(sessionHash);
	const { hash, dir, reg } = ctx;
	const added = [], warnings = [];
	for (const file of Array.isArray(files) ? files : []) {
		const label = String(file?.name || "未命名图片");
		const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(file?.dataUrl || ""));
		if (!match) {
			warnings.push(`${label}：不是有效的图片 data URL`);
			continue;
		}
		const mime = match[1].toLowerCase();
		let buf;
		try {
			buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
		} catch {
			warnings.push(`${label}：base64 解码失败`);
			continue;
		}
		if (!buf.length || buf.length > IMPORT_MAX_BYTES) {
			warnings.push(`${label}：超过 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB 或为空`);
			continue;
		}
		added.push(await addImportedImage(ctx, {
			buf,
			mime,
			label
		}));
	}
	if (added.length) writeRegistry(hash, reg);
	return {
		hash,
		added,
		warnings
	};
}
/**
* 从本地路径导入（不给路径时取「下载」目录里最新的 N 张）。
* 与 data URL 导入同一条落盘路径：每张图 = 一个 single 图层 = 一个标签页。
*/
async function importImagePaths(explicit, opts = {}) {
	const ctx = registryForWrite(explicit);
	const { hash, dir, reg } = ctx;
	const downloads = downloadsDirs();
	let targets = [];
	const warnings = [];
	if (opts.fromDownloads) {
		targets = listDownloadsImages(opts.limit || 12).map((f) => f.path);
		if (!targets.length) warnings.push(downloads.length ? `「下载」目录里没有可导入的图片：${downloads[0]}` : "找不到系统「下载」目录");
	} else for (const p of Array.isArray(opts.paths) ? opts.paths : []) {
		const abs = resolveImportPath(p);
		if (abs) targets.push(abs);
		else warnings.push(`${p}：文件不存在（裸文件名会在「下载」目录里找）`);
	}
	const added = [], origins = [];
	for (const abs of targets) {
		const label = path.basename(abs);
		let buf;
		try {
			buf = fs.readFileSync(abs);
		} catch (e) {
			warnings.push(`${label}：读取失败（${e.message}）`);
			continue;
		}
		if (!buf.length || buf.length > IMPORT_MAX_BYTES) {
			warnings.push(`${label}：为空或超过 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB`);
			continue;
		}
		const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()] || sniffMime(buf) || "image/png";
		const fileName = await addImportedImage(ctx, {
			buf,
			mime,
			label,
			originPath: abs
		});
		added.push(fileName);
		origins.push({
			fileName,
			from: abs
		});
	}
	if (added.length) writeRegistry(hash, reg);
	return {
		hash,
		added,
		origins,
		warnings,
		downloadsDir: downloads[0] || null,
		searched: downloads,
		dir
	};
}
/**
* 关闭标签页：把该页的图片条目标记为已归档，标签页从视图消失。
* PNG 默认保留（restore:true 可恢复，deleteFiles:true 才真删）。
* 归档不改变 index（index 是 images.json 原始下标），所以其余标签页的视图状态不会错位。
*/
function manageProject(explicit, args) {
	const name = String(args.name || "").trim();
	if (["create", "rename"].includes(args.action) && (!name || name.length > 80)) throw new Error("项目名称需要 1–80 个字符");
	if (args.action === "create") {
		const { width, height } = args;
		if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 16384) || width * height > 64e6) throw new Error("画布边长需为 1–16384，面积不超过 6400 万像素");
		const { hash, dir, reg } = registryForWrite(explicit);
		const projectId = randomUUID(), id = "single-" + reg.images.length;
		const file = "canvas-" + projectId + ".svg";
		const svg = emptyVectorSvg(width, height);
		writeFileAtomic(path.join(dir, file), svg);
		reg.images.push({
			id: randomUUID(),
			project_id: projectId,
			file_name: file,
			relative_path: file,
			path: path.join(dir, file),
			format: "svg",
			mime_type: "image/svg+xml",
			size: Buffer.byteLength(svg),
			width,
			height,
			tool: "canvas",
			group_kind: "single",
			created_at: (/* @__PURE__ */ new Date()).toISOString(),
			status: "saved"
		});
		reg.projects ||= {};
		reg.projects[projectId] = {
			name,
			order: reg.images.length - 1
		};
		writeRegistry(hash, reg);
		focusProject(hash, id);
		return hash;
	}
	const { hash, reg } = readRegistry(explicit);
	if (!reg) throw new Error("会话不存在");
	const snapshot = readDocumentModel(hash);
	const docs = snapshot.documents;
	reg.activeProjectId = snapshot.activeProjectId;
	const doc = docs.find((d) => d.id === args.documentId);
	if (!doc) throw new Error("当前会话中找不到该标签页");
	reg.projects ||= {};
	if (args.action === "rename") reg.projects[doc.projectId] = {
		...reg.projects[doc.projectId],
		name,
		order: doc.order
	};
	else if (args.action === "move") {
		const to = args.position - 1;
		if (!Number.isInteger(args.position) || to < 0 || to >= docs.length) throw new Error("标签页位置超出范围");
		docs.splice(docs.indexOf(doc), 1);
		docs.splice(to, 0, doc);
		docs.forEach((d, order) => {
			reg.projects[d.projectId] = {
				...reg.projects[d.projectId],
				name: d.name,
				order
			};
		});
	} else throw new Error("未知项目操作");
	writeRegistry(hash, reg);
	return hash;
}
function focusProject(hash, id) {
	const snap = readDocumentModel(hash);
	const doc = snap.documents.find((d) => d.id === id);
	if (!doc) throw new Error("找不到标签页：" + id);
	const v = getView(hash);
	v.tabs ||= /* @__PURE__ */ new Map();
	if (snap.activeProjectId && snap.activeProjectId !== doc.projectId) {
		v.tabs.set(snap.activeProjectId, {
			view: v.view,
			selected: v.selected,
			selection: v.selection
		});
		const saved = v.tabs.get(doc.projectId);
		v.view = saved ? {
			...saved.view,
			restored: true
		} : {
			panX: 0,
			panY: 0,
			zoom: 1
		};
		v.selected = saved?.selected ?? null;
		v.selection = saved?.selection || null;
	}
	v.activeDocumentId = id;
	const { reg } = readRegistry(hash);
	if (reg.activeProjectId !== doc.projectId) {
		reg.activeProjectId = doc.projectId;
		writeRegistry(hash, reg);
	}
}
function closeDocument(explicit, documentId, opts = {}) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
	const id = String(documentId || "");
	if (!id) throw new Error("缺少 documentId");
	if (opts.restore === true) {
		const target = reg.images.filter((img) => img.archived === true && img.archived_doc === id && img.archived_reason === "tab-closed");
		if (!target.length) throw new Error(`没有已关闭的标签页可恢复：${id}`);
		for (const img of target) {
			delete img.archived;
			delete img.archived_at;
			delete img.archived_doc;
			delete img.archived_reason;
		}
		writeRegistry(hash, reg);
		return {
			hash,
			documentId: id,
			closed: 0,
			restored: target.length,
			filesDeleted: 0
		};
	}
	const snap = readSessionState(hash, getView(hash), { inline: false });
	const doc = snap.documents.find((d) => d.id === id);
	if (!doc) {
		const closedBefore = reg.images.some((img) => img.archived === true && img.archived_doc === id);
		throw new Error(closedBefore ? `标签页 ${id} 已关闭，可用 restore:true 恢复` : `未知标签页：${id}`);
	}
	reg.projects ||= {};
	reg.projects[doc.projectId] = {
		...reg.projects[doc.projectId],
		name: doc.name,
		order: doc.order
	};
	if (snap.activeDocumentId === id) reg.activeProjectId = snap.documents.find((d) => d.id !== id)?.projectId || null;
	const files = [];
	let closed = 0;
	for (const index of doc.layerIndexes) {
		const img = reg.images[index];
		if (!img || img.archived === true) continue;
		img.archived = true;
		img.archived_at = (/* @__PURE__ */ new Date()).toISOString();
		img.archived_doc = id;
		img.archived_reason = "tab-closed";
		closed += 1;
		if (img.file_name) files.push(path.join(dir, path.basename(String(img.file_name))));
	}
	if (!closed) throw new Error("该标签页没有可关闭的图层");
	let filesDeleted = 0;
	if (opts.deleteFiles === true) {
		for (const file of files) try {
			fs.unlinkSync(file);
			filesDeleted += 1;
		} catch {}
		for (const index of doc.layerIndexes) if (filesDeleted) reg.images[index].files_deleted = true;
	}
	writeRegistry(hash, reg);
	mutateView(hash, (v) => {
		if (snap.activeDocumentId === id) {
			v.tabs ||= /* @__PURE__ */ new Map();
			v.tabs.set(doc.projectId, {
				view: v.view,
				selected: v.selected,
				selection: v.selection
			});
			const next = snap.documents.find((d) => d.id !== id);
			const saved = v.tabs.get(next?.projectId);
			v.activeDocumentId = next?.id || null;
			v.view = saved ? {
				...saved.view,
				restored: true
			} : {
				panX: 0,
				panY: 0,
				zoom: 1
			};
			v.selected = saved?.selected ?? null;
			v.selection = saved?.selection || null;
		}
		if (v.selection?.documentId === id) v.selection = null;
		if (v.selected != null && doc.layerIndexes.includes(v.selected)) v.selected = null;
	});
	return {
		hash,
		documentId: id,
		name: doc.name,
		closed,
		restored: 0,
		filesDeleted,
		archivedFiles: files.map((f) => f.replace(/\\/g, "/"))
	};
}
function resolveSessionDir(explicit) {
	const hash = resolveSessionHash(explicit);
	return hash ? path.join(seedreamRoot(), hash) : null;
}
function readRegistry(explicit) {
	const dir = resolveSessionDir(explicit);
	if (!dir) return {
		hash: null,
		dir: null,
		reg: null
	};
	try {
		return {
			hash: resolveSessionHash(explicit),
			dir,
			reg: JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"))
		};
	} catch {
		return {
			hash: resolveSessionHash(explicit),
			dir,
			reg: null
		};
	}
}
function writeRegistry(hash, reg) {
	const dir = path.join(seedreamRoot(), hash);
	fs.mkdirSync(dir, { recursive: true });
	reg.count = Array.isArray(reg.images) ? reg.images.length : 0;
	reg.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
	const regPath = path.join(dir, REGISTRY);
	const tmp = `${regPath}.part`;
	fs.writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`, {
		encoding: "utf8",
		mode: 384
	});
	fs.renameSync(tmp, regPath);
	return regPath;
}
var _sharp = null;
function sharpLib() {
	if (_sharp) return _sharp;
	try {
		const root = process.env.SEEDREAM_PLUGIN_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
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
	return {
		mime: `image/${m[1].toLowerCase()}`,
		buf: Buffer.from(m[2].replace(/\s/g, ""), "base64")
	};
}
async function readGeneratedImage(input) {
	const limit = 25165824;
	const { sourcePath, dataUrl } = input ?? {};
	if (sourcePath != null === (dataUrl != null)) throw Error("每张图片须提供 sourcePath 或 dataUrl，二选一");
	let buf;
	if (sourcePath != null) {
		if (typeof sourcePath !== "string" || !path.isAbsolute(sourcePath) || /^[\\/]{2}/.test(sourcePath)) throw Error("请提供生成结果的本地绝对路径");
		const stat = fs.statSync(sourcePath);
		if (!stat.isFile() || stat.size > limit) throw Error("生成结果须为不超过 24 MB 的本地文件");
		buf = fs.readFileSync(sourcePath);
	} else {
		if (typeof dataUrl !== "string" || dataUrl.length > 33554560) throw Error("图片数据无效或过大");
		buf = decodeDataUrl(dataUrl).buf;
	}
	if (!buf.length || buf.length > limit || ![
		"image/png",
		"image/jpeg",
		"image/webp"
	].includes(sniffMime(buf))) throw Error("生成结果须为非空的 PNG、JPEG 或 WebP，单张不超过 24 MB");
	const image = sharpLib()(buf, {
		limitInputPixels: 64e6,
		failOn: "error"
	});
	const meta = await image.metadata();
	if (![
		"png",
		"jpeg",
		"webp"
	].includes(meta.format) || (meta.pages || 1) > 1) throw Error("仅支持静态位图");
	checkCanvas(meta.width, meta.height);
	await image.resize(1, 1).png().toBuffer();
	return buf;
}
var BLEND_MODES = [
	"normal",
	"multiply",
	"screen",
	"overlay",
	"darken",
	"lighten",
	"color-dodge",
	"color-burn",
	"hard-light",
	"soft-light",
	"difference",
	"exclusion"
];
var SHARP_BLEND = {
	"color-dodge": "colour-dodge",
	"color-burn": "colour-burn"
};
var clamp01 = (v) => Math.min(1, Math.max(0, v));
var clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** 校验并规整影调参数；无有效字段返回 null（等于清除）。 */
function normalizeAdjustments(input) {
	if (input === null || input === void 0) return null;
	if (typeof input !== "object" || Array.isArray(input)) throw new Error("adjustments 必须是对象");
	const out = {};
	const num = (key, lo, hi) => {
		if (input[key] === void 0 || input[key] === null) return;
		const v = Number(input[key]);
		if (!Number.isFinite(v)) throw new Error(`adjustments.${key} 必须是数字`);
		out[key] = clampNum(v, lo, hi);
	};
	num("brightness", -1, 1);
	num("contrast", -1, 1);
	num("saturation", -1, 1);
	num("hue", -180, 180);
	num("gamma", .1, 5);
	num("blur", 0, 40);
	num("sharpen", 0, 2);
	if (input.invert !== void 0) out.invert = !!input.invert;
	if (input.grayscale !== void 0) out.grayscale = !!input.grayscale;
	if (input.levels !== void 0 && input.levels !== null) {
		const l = input.levels || {};
		let black = clamp01(Number(l.black ?? 0) || 0);
		let white = clamp01(Number(l.white ?? 1) || 1);
		if (white - black < .002) white = Math.min(1, black + .002);
		out.levels = {
			black,
			white,
			gamma: clampNum(Number(l.gamma ?? 1) || 1, .1, 5)
		};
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
function evalCurve(pts, x) {
	if (x <= pts[0][0]) return pts[0][1];
	for (let i = 1; i < pts.length; i++) {
		const [x0, y0] = pts[i - 1];
		const [x1, y1] = pts[i];
		if (x <= x1) return x1 === x0 ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
	}
	return pts[pts.length - 1][1];
}
/** 单通道 LUT：色阶 → 曲线 → 伽马 → 亮度 → 对比度 → 反相。 */
function buildChannelLut(adj = {}) {
	const lv = adj.levels || null;
	const curves = adj.curves || null;
	const gamma = adj.gamma ?? 1;
	const bright = adj.brightness ?? 0;
	const contrast = adj.contrast ?? 0;
	const lut = /* @__PURE__ */ new Uint8ClampedArray(256);
	for (let i = 0; i < 256; i++) {
		let v = i / 255;
		if (lv) {
			v = clamp01((v - lv.black) / Math.max(1e-6, lv.white - lv.black));
			v = Math.pow(v, 1 / (lv.gamma ?? 1));
		}
		if (curves) v = evalCurve(curves, clamp01(v));
		v = Math.pow(clamp01(v), 1 / gamma);
		v += bright;
		if (contrast) v = (v - .5) * (1 + contrast) + .5;
		if (adj.invert) v = 1 - v;
		lut[i] = Math.round(clamp01(v) * 255);
	}
	return lut;
}
/** 是否存在逐像素工作（LUT 恒等 + 无饱和度/色相/灰度时可跳过）。 */
function hasPixelWork(adj) {
	if (!adj) return false;
	if (adj.saturation || adj.hue || adj.grayscale) return true;
	const lut = buildChannelLut(adj);
	for (let i = 0; i < 256; i++) if (lut[i] !== i) return true;
	return false;
}
function rgbToHsv(r, g, b) {
	const rn = r / 255, gn = g / 255, bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const d = max - Math.min(rn, gn, bn);
	let h = 0;
	if (d) {
		if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
		else if (max === gn) h = ((bn - rn) / d + 2) / 6;
		else h = ((rn - gn) / d + 4) / 6;
	}
	return [
		h,
		max ? d / max : 0,
		max
	];
}
function hsvToRgb(h, s, v) {
	const i = Math.floor(h * 6), f = h * 6 - i;
	const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
	const m = (i % 6 + 6) % 6;
	return [
		[
			v,
			t,
			p
		],
		[
			q,
			v,
			p
		],
		[
			p,
			v,
			t
		],
		[
			p,
			q,
			v
		],
		[
			t,
			p,
			v
		],
		[
			v,
			p,
			q
		]
	][m].map((x) => Math.round(clamp01(x) * 255));
}
/** 把影调参数应用到 PNG buffer（逐像素 LUT + HSV，模糊/锐化交给 sharp）。 */
async function applyAdjustmentsToBuffer(sharp, buf, adj) {
	if (!adj) return buf;
	let out = buf;
	if (hasPixelWork(adj)) {
		const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
		const lut = buildChannelLut(adj);
		const sat = adj.saturation || 0, hue = adj.hue || 0;
		const ch = info.channels;
		for (let i = 0; i < data.length; i += ch) {
			let r = lut[data[i]], g = lut[data[i + 1]], b = lut[data[i + 2]];
			if (adj.grayscale) r = g = b = Math.round(.299 * r + .587 * g + .114 * b);
			else if (sat || hue) {
				const [h0, s0, v0] = rgbToHsv(r, g, b);
				const h = ((h0 + hue / 360) % 1 + 1) % 1;
				const s = clamp01(s0 * (1 + sat));
				[r, g, b] = hsvToRgb(h, s, v0);
			}
			data[i] = r;
			data[i + 1] = g;
			data[i + 2] = b;
		}
		out = await sharp(data, { raw: {
			width: info.width,
			height: info.height,
			channels: ch
		} }).png().toBuffer();
	}
	if (adj.blur > 0) out = await sharp(out).blur(adj.blur / 2).png().toBuffer();
	if (adj.sharpen > 0) out = await sharp(out).sharpen({ sigma: .5 + adj.sharpen }).png().toBuffer();
	return out;
}
/**
* 把图层渲染成「画布坐标系下的一张图」：先按 scaleX/scaleY 缩放、再烘焙影调、最后绕中心旋转。
* 返回 buffer 与其在画布中的 left/top，供合成、裁剪、等比缩放共用。
*/
function clearBakedEffects(img) {
	if (img.effects?.stackAdjustment) return;
	if (img.effects?.clipped) img.effects = { clipped: true };
	else delete img.effects;
}
function remapStackMask(img, sx, sy, dx, dy) {
	const mask = img.effects.mask;
	if (!mask) return;
	const map = ([x, y]) => [x * sx + dx, y * sy + dy];
	if (mask.points) mask.points = mask.points.map(map);
	for (const stroke of mask.strokes || []) {
		stroke.points = stroke.points.map(map);
		stroke.size *= Math.sqrt(sx * sy);
	}
}
function maskSvg(mask, meta) {
	const coords = (p) => p.map((t) => t.join(",")).join(" ");
	const base = mask.points ? "<polygon fill=\"white\" fill-rule=\"evenodd\" points=\"" + coords(mask.points) + "\"/>" : "<rect width=\"100%\" height=\"100%\" fill=\"white\"/>";
	const marks = (mask.strokes || []).map(({ points, size, mode }) => {
		const color = mode === "hide" ? "black" : "white";
		return points.length === 1 ? "<circle cx=\"" + points[0][0] + "\" cy=\"" + points[0][1] + "\" r=\"" + size / 2 + "\" fill=\"" + color + "\"/>" : "<polyline points=\"" + coords(points) + "\" fill=\"none\" stroke=\"" + color + "\" stroke-width=\"" + size + "\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>";
	}).join("");
	return Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"" + meta.width + "\" height=\"" + meta.height + "\"><defs><mask id=\"m\">" + base + marks + "</mask></defs><rect width=\"100%\" height=\"100%\" fill=\"white\" mask=\"url(#m)\"/></svg>");
}
async function renderLayerBuffer(sharp, dir, layer, cutout = false) {
	const file = layerFile(dir, layer);
	let src = file;
	if (cutout) {
		src = await sharp({ create: {
			width: layer.width,
			height: layer.height,
			channels: 4,
			background: "white"
		} }).png().toBuffer();
		layer = {
			...layer,
			adjustments: null,
			effects: { mask: {
				...layer.effects.mask,
				invert: !layer.effects.mask.invert
			} }
		};
	} else if (layer.format === "svg") {
		let text = layer.svg || null;
		if (!text) try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			text = null;
		}
		if (!text) return null;
		try {
			src = await sharp(Buffer.from(text, "utf8"), { density: 72 }).png().toBuffer();
		} catch {
			return null;
		}
	}
	let meta;
	try {
		meta = await sharp(src).metadata();
	} catch {
		return null;
	}
	if (!meta.width || !meta.height) return null;
	const mask = layer.effects?.mask;
	if (mask?.enabled) {
		const stencil = maskSvg(mask, meta);
		src = await sharp(src).ensureAlpha().composite([{
			input: stencil,
			blend: mask.invert ? "dest-out" : "dest-in"
		}]).png().toBuffer();
	}
	const sx = Number(layer.scaleX) > 0 ? Number(layer.scaleX) : 1;
	const sy = Number(layer.scaleY) > 0 ? Number(layer.scaleY) : 1;
	const w0 = Math.max(1, Math.round(meta.width * sx));
	const h0 = Math.max(1, Math.round(meta.height * sy));
	let buf;
	if (w0 !== meta.width || h0 !== meta.height) buf = await sharp(src).ensureAlpha().resize(w0, h0, { fit: "fill" }).png().toBuffer();
	else buf = await sharp(src).ensureAlpha().png().toBuffer();
	buf = await applyAdjustmentsToBuffer(sharp, buf, layer.adjustments);
	for (const a of layer.effects?.adjustments || []) {
		if (!a.enabled) continue;
		const adjusted = await applyAdjustmentsToBuffer(sharp, buf, a.values);
		if (!a.mask?.enabled) {
			buf = adjusted;
			continue;
		}
		const rgba = (input) => sharp(input).toColourspace("srgb").ensureAlpha().raw().toBuffer();
		const [before, after, alpha] = await Promise.all([
			rgba(buf),
			rgba(adjusted),
			sharp(maskSvg(a.mask, meta)).resize(w0, h0, { fit: "fill" }).extractChannel(3).raw().toBuffer()
		]);
		for (let i = 0; i < alpha.length; i++) {
			const weight = (a.mask.invert ? 255 - alpha[i] : alpha[i]) / 255;
			for (let j = i * 4; j < i * 4 + 3; j++) before[j] = Math.round(before[j] + (after[j] - before[j]) * weight);
		}
		buf = await sharp(before, { raw: {
			width: w0,
			height: h0,
			channels: 4
		} }).png().toBuffer();
	}
	const rot = Number(layer.rotation) || 0;
	if (rot) buf = await sharp(buf).rotate(rot, { background: {
		r: 0,
		g: 0,
		b: 0,
		alpha: 0
	} }).png().toBuffer();
	const out = await sharp(buf).metadata();
	const cx = (layer.offsetX || 0) + meta.width / 2;
	const cy = (layer.offsetY || 0) + meta.height / 2;
	return {
		buffer: buf,
		width: out.width,
		height: out.height,
		left: Math.round(cx - out.width / 2),
		top: Math.round(cy - out.height / 2),
		originWidth: w0,
		originHeight: h0
	};
}
/**
* 裁剪画布并同步裁剪每个图层，统一到画布尺寸。
* rect 用画布内部坐标；图层按自身 offset 与 rect 求交后提取，透明补齐到目标尺寸。
*/
async function cropCanvasLayers(explicit, documentId, rect) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const snap = readSessionState(hash, getView(hash));
	const doc = snap.documents.find((d) => d.id === (documentId || snap.activeDocumentId));
	if (!doc) throw new Error("未知标签页");
	const { x, y, width, height } = rect;
	if (![
		x,
		y,
		width,
		height
	].every((n) => typeof n === "number" && Number.isFinite(n)) || width < 1 || height < 1) throw new Error("裁剪区域必须是正数有限数值");
	const sharp = sharpLib();
	const layers = snap.layers.filter((l) => doc.layerIndexes.includes(l.index));
	if (layers.some((l) => l.effects?.mask?.enabled && l.effects.mask.below)) throw Error("跨层蒙版需要先合并为单图再改写各层像素，以保留遮盖效果");
	if (layers.some((l) => l.format === "svg")) throw new Error("这个标签页里有矢量（SVG）图层：裁剪要逐层改写像素。先 save_bitmap_documents 保存，再 rasterize_layer 转位图；或先 merge_layers_to_single 拍成一张");
	const blank = () => ({ create: {
		width,
		height,
		channels: 4,
		background: {
			r: 0,
			g: 0,
			b: 0,
			alpha: 0
		}
	} });
	for (const l of layers) {
		if (l.effects?.stackAdjustment) {
			remapStackMask(reg.images[l.index], 1, 1, -x, -y);
			continue;
		}
		const file = layerFile(dir, l);
		const rendered = await renderLayerBuffer(sharp, dir, l);
		if (!rendered) continue;
		const ox = rendered.left, oy = rendered.top;
		const iLeft = Math.max(ox, x), iTop = Math.max(oy, y);
		const iRight = Math.min(ox + rendered.width, x + width), iBottom = Math.min(oy + rendered.height, y + height);
		let composites = [];
		if (iRight > iLeft && iBottom > iTop) composites = [{
			input: await sharp(rendered.buffer).extract({
				left: iLeft - ox,
				top: iTop - oy,
				width: iRight - iLeft,
				height: iBottom - iTop
			}).ensureAlpha().png().toBuffer(),
			left: Math.round(iLeft - x),
			top: Math.round(iTop - y)
		}];
		const out = await sharp(blank()).composite(composites).png().toBuffer();
		fs.writeFileSync(file, out, { mode: 384 });
		const info = reg.images[l.index];
		if (info) {
			info.size = out.length;
			info.width = width;
			info.height = height;
		}
	}
	mutateView(hash, (v) => {
		if (!v.canvasSizes || typeof v.canvasSizes !== "object") v.canvasSizes = {};
		v.canvasSizes[doc.id] = {
			width,
			height
		};
		for (const i of doc.layerIndexes) {
			clearBakedEffects(reg.images[i]);
			delete v.offsets[i];
			delete v.transforms[i];
			delete v.adjustments[i];
		}
	});
	writeRegistry(hash, reg);
	return {
		hash,
		width,
		height,
		cropped: layers.length,
		bakedEffects: true
	};
}
/**
* 调整画布尺寸。syncLayers=false 时只改画布（图层像素与位置不变）；
* syncLayers=true 时按新旧画布比例缩放每个图层的像素与偏移，保持构图比例。
*/
async function resizeCanvas(explicit, documentId, { width, height, syncLayers = false }) {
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
		if (layers.some((l) => l.effects?.mask?.enabled && l.effects.mask.below)) throw Error("跨层蒙版需要先合并为单图再改写各层像素，以保留遮盖效果");
		if (layers.some((l) => l.format === "svg")) throw new Error("这个标签页里有矢量（SVG）图层：同步缩放要改写像素。先保存并 rasterize_layer 转位图，或改用 syncLayers:false 只改画布");
		for (const l of layers) {
			const file = layerFile(dir, l);
			if (l.effects?.stackAdjustment) {
				remapStackMask(reg.images[l.index], sx, sy, 0, 0);
				continue;
			}
			const rendered = await renderLayerBuffer(sharp, dir, l);
			if (!rendered) continue;
			const w = Math.max(1, Math.round(rendered.width * sx));
			const h = Math.max(1, Math.round(rendered.height * sy));
			const out = await sharp(rendered.buffer).resize(w, h, { fit: "fill" }).ensureAlpha().png().toBuffer();
			fs.writeFileSync(file, out, { mode: 384 });
			const info = reg.images[l.index];
			if (info) {
				info.size = out.length;
				info.width = w;
				info.height = h;
			}
			nextOffsets[l.index] = {
				x: Math.round(rendered.left * sx),
				y: Math.round(rendered.top * sy)
			};
			scaled += 1;
		}
	}
	mutateView(hash, (v) => {
		if (!v.canvasSizes || typeof v.canvasSizes !== "object") v.canvasSizes = {};
		v.canvasSizes[doc.id] = {
			width,
			height
		};
		if (shouldScale) {
			v.offsets = {
				...v.offsets || {},
				...nextOffsets
			};
			for (const i of doc.layerIndexes) {
				clearBakedEffects(reg.images[i]);
				delete v.transforms[i];
				delete v.adjustments[i];
			}
		}
	});
	if (shouldScale) writeRegistry(hash, reg);
	return {
		hash,
		width,
		height,
		syncLayers: shouldScale,
		scaledLayers: scaled,
		bakedEffects: shouldScale
	};
}
/** 把当前标签页可见图层合成为单张 PNG，写回会话并注册为 single 图。 */
var EDIT_VIEW_KEYS = [
	"hidden",
	"locked",
	"opacity",
	"offsets",
	"transforms",
	"blends",
	"adjustments"
];
/** 把图层 index 从所有视图状态里摘干净，避免 index 被复用后串上旧状态。 */
function forgetLayerInView(view, index) {
	for (const key of EDIT_VIEW_KEYS) {
		const v = view[key];
		if (Array.isArray(v)) {
			const at = v.indexOf(index);
			if (at >= 0) v.splice(at, 1);
		} else if (v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, String(index))) delete v[String(index)];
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
		a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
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
	return {
		projectId: doc.projectId || doc.id,
		groupId,
		nextGroupIndex: maxIndex + 1,
		docId: `stack-${groupId}`,
		converted: !existing
	};
}
function appendLayerEntry(reg, dir, { fileName, buf, width, height, group, name, tool, format = "png", draft = false }) {
	const entry = {
		id: `img_${randomUUID().slice(0, 8)}`,
		file_name: fileName,
		path: path.join(dir, fileName).replace(/\\/g, "/"),
		relative_path: fileName,
		size: buf ? buf.length : 0,
		mime_type: format === "svg" ? "image/svg+xml" : "image/png",
		width,
		height,
		created_at: (/* @__PURE__ */ new Date()).toISOString(),
		tool: tool || "paint",
		prompt: null,
		source: "workbench-layer",
		status: "saved",
		label: name || null,
		group_kind: "layer-stack",
		project_id: group.projectId,
		group_id: group.groupId,
		group_index: group.nextGroupIndex
	};
	if (format === "svg") entry.format = "svg";
	if (draft) entry.draft = true;
	reg.images.push(entry);
	return reg.images.length - 1;
}
function rgbaToHex(c) {
	if (!c) return null;
	return `#${[
		c.r,
		c.g,
		c.b
	].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}${c.a === void 0 || c.a >= 1 ? "" : Math.round(Math.max(0, c.a) * 255).toString(16).padStart(2, "0")}`.toUpperCase();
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
var toneNames = {
	brightness: "亮度",
	contrast: "对比度",
	saturation: "饱和度",
	hue: "色相",
	levels: "色阶",
	curves: "曲线"
};
function singleTone(input) {
	const values = normalizeAdjustments(input);
	const keys = Object.keys(values || {});
	if (keys.length !== 1 || !Object.hasOwn(toneNames, keys[0]) || Object.keys(input).length !== 1) throw Error("每个调整图层只能设置一种调色参数，请叠加多个调整图层");
	return values;
}
async function addLayer(explicit, options = {}) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const snap = readSessionState(hash, getView(hash), { inline: false });
	const wanted = options.documentId || snap.activeDocumentId;
	const doc = snap.documents.find((d) => d.id === wanted);
	if (!doc) throw new Error("没有可添加图层的标签页（先生成或导入一张图）");
	const stack = options.stackAdjustment ? singleTone(options.stackAdjustment) : null;
	if (stack && !doc.layerIndexes.includes(options.above)) throw Error("请选择调整图层下方的目标图层");
	const duplicating = options.source === "duplicate";
	const mode = options.mode === "bitmap" ? "bitmap" : "vector";
	let buf = null, svg = null, width, height, name, format = "png";
	if (stack) {
		width = doc.width || 512;
		height = doc.height || 512;
		name = toneNames[Object.keys(stack)[0]];
		buf = await sharpLib()({ create: {
			width,
			height,
			channels: 4,
			background: {
				r: 0,
				g: 0,
				b: 0,
				alpha: 0
			}
		} }).png().toBuffer();
	} else if (options.source === "image") {
		if (!!options.dataUrl === !!options.sourcePath) throw Error("请选择一张图片，或指定一个本地路径");
		const local = options.sourcePath ? resolveImportPath(options.sourcePath) : null;
		if (options.sourcePath && !local) throw Error("找不到要导入的图片");
		const raw = local ? fs.readFileSync(local) : decodeDataUrl(options.dataUrl).buf;
		const image = sharpLib()(raw, { limitInputPixels: 64e6 });
		const meta = await image.metadata();
		if (![
			"png",
			"jpeg",
			"webp"
		].includes(meta.format)) throw Error("图层导入支持 PNG、JPEG 或 WebP");
		const converted = await image.rotate().png().toBuffer({ resolveWithObject: true });
		buf = converted.data;
		width = converted.info.width;
		height = converted.info.height;
		name = String(options.name || "").trim() || (local ? path.parse(local).name : "导入图片");
	} else if (duplicating) {
		const from = Number(options.fromIndex ?? doc.layerIndexes[doc.layerIndexes.length - 1]);
		if (!doc.layerIndexes.includes(from)) throw new Error(`图层 ${from} 不在当前标签页里`);
		const src = reg.images[from];
		if (!src || src.archived === true) throw new Error(`没有可复制的图层：${from}`);
		const srcFile = path.join(dir, path.basename(String(src.file_name || "")));
		if (src.format === "svg") {
			format = "svg";
			svg = (src.draft === true ? draftFor(hash)?.get(from) : null) || null;
			if (!svg) try {
				svg = fs.readFileSync(srcFile, "utf8");
			} catch {
				svg = null;
			}
			if (!svg) throw new Error("源图层的 SVG 内容读不到，无法复制");
			const dim = svgSize(svg);
			width = dim?.width || Number(src.width) || doc.width || 512;
			height = dim?.height || Number(src.height) || doc.height || 512;
		} else {
			try {
				buf = fs.readFileSync(srcFile);
			} catch {
				throw new Error(`读不到图层文件：${path.basename(srcFile)}`);
			}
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
		buf = await sharpLib()({ create: {
			width,
			height,
			channels: 4,
			background: color || {
				r: 0,
				g: 0,
				b: 0,
				alpha: 0
			}
		} }).png().toBuffer();
		name = String(options.name || "").trim() || `图层 ${doc.layerCount + 1}`;
	}
	const group = ensureStackGroup(reg, doc);
	reg.activeProjectId = doc.projectId;
	const safe = String(name).replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "-").slice(0, 40) || "layer";
	const fileName = `layer-${randomUUID().slice(0, 8)}-${safe}${format === "svg" ? ".svg" : ".png"}`;
	const isDraft = format === "svg";
	const index = appendLayerEntry(reg, dir, {
		fileName,
		buf,
		width,
		height,
		group,
		name,
		tool: options.source === "image" ? "import" : void 0,
		format,
		draft: isDraft
	});
	if (stack) {
		reg.images[index].layer_name = name;
		reg.images[index].effects = {
			stackAdjustment: stack,
			mask: {
				enabled: true,
				invert: false,
				points: null
			}
		};
	} else if (duplicating) {
		const source = reg.images[Number(options.fromIndex ?? doc.layerIndexes.at(-1))];
		if (source.effects?.stackAdjustment) reg.images[index].effects = structuredClone(source.effects);
		else if (source.effects?.brushBase) reg.images[index].effects = { brushBase: structuredClone(source.effects.brushBase) };
	}
	if (options.source === "image") reg.images[index].layer_name = name.slice(0, 80);
	if (isDraft) draftFor(hash, true).set(index, svg);
	else fs.writeFileSync(path.join(dir, fileName), buf, { mode: 384 });
	writeRegistry(hash, reg);
	mutateView(hash, (v) => {
		if (stack) {
			const chain = doc.layerIndexes.slice();
			chain.splice(chain.indexOf(options.above) + 1, 0, index);
			v.order = snap.documents.flatMap((d) => d === doc ? chain : d.layerIndexes);
			v.canvasSizes[group.docId] = {
				width,
				height
			};
		} else if (Array.isArray(v.order)) v.order.push(index);
		if (group.converted && v.canvasSizes[doc.id]) {
			v.canvasSizes[group.docId] = v.canvasSizes[doc.id];
			delete v.canvasSizes[doc.id];
		}
		v.activeDocumentId = group.docId;
		if (options.source === "image") {
			const cw = doc.width || width, ch = doc.height || height;
			const scale = Math.min(1, cw / width, ch / height);
			v.canvasSizes[group.docId] = {
				width: cw,
				height: ch
			};
			v.offsets[index] = {
				x: Math.round((cw - width) / 2),
				y: Math.round((ch - height) / 2)
			};
			if (scale < 1) v.transforms[index] = {
				scaleX: scale,
				scaleY: scale,
				rotation: 0
			};
		}
		v.selected = index;
	});
	return {
		hash,
		index,
		fileName,
		width,
		height,
		name,
		format,
		draft: isDraft,
		documentId: group.docId,
		converted: group.converted,
		layerCount: doc.layerCount + 1,
		duplicated: duplicating
	};
}
/** 删除图层：归档该条目（PNG 保留在会话目录），index 不变、其余图层状态不受影响。 */
function renameLayer(explicit, index, value, documentId) {
	const { hash, reg } = readRegistry(explicit);
	const name = typeof value === "string" ? value.trim() : "";
	if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error("图层名称须为 1–80 个字符，不能包含控制字符");
	const doc = readDocumentModel(hash).documents.find((d) => d.layerIndexes.includes(index));
	if (!reg || !doc || documentId && doc.id !== documentId) throw new Error("目标图层不在指定标签页，请刷新后重试");
	reg.images[index].layer_name = name;
	writeRegistry(hash, reg);
	return {
		index,
		name,
		documentId: doc.id
	};
}
function deleteLayer(explicit, index) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const i = Number(index);
	if (!Number.isInteger(i) || i < 0 || i >= reg.images.length) throw new Error(`未知图层：${index}`);
	const img = reg.images[i];
	if (img.archived === true) throw new Error(`图层 ${i} 已删除`);
	const doc = readSessionState(hash, getView(hash), { inline: false }).documents.find((d) => d.layerIndexes.includes(i));
	if (!doc) throw new Error(`图层 ${i} 不在任何标签页里`);
	if (!img.effects?.stackAdjustment && doc.layerCount > 1 && !doc.layerIndexes.some((j) => j !== i && !reg.images[j].effects?.stackAdjustment)) throw Error("请保留至少一个内容图层");
	if (doc.layerCount <= 1) throw new Error("这是该标签页唯一的图层；整页移除请用 close_bitmap_document");
	img.archived = true;
	img.archived_at = (/* @__PURE__ */ new Date()).toISOString();
	img.archived_doc = doc.id;
	img.archived_reason = "layer-deleted";
	writeRegistry(hash, reg);
	mutateView(hash, (v) => forgetLayerInView(v, i));
	return {
		hash,
		index: i,
		documentId: doc.id,
		name: img.file_name,
		layerCount: doc.layerCount - 1
	};
}
var PAINT_HISTORY_LIMIT = 24;
var paintHistory = /* @__PURE__ */ new Map();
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
function writeLayerPixels(explicit, index, dataUrl, brushBase) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const i = Number(index);
	const img = reg.images?.[i];
	if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
	if (img.format === "svg") throw new Error(`图层 index=${i} 是矢量（SVG）图层：用 write_layer_svg，或先 rasterize_layer 转成位图再落笔`);
	const decoded = decodeDataUrl(dataUrl);
	if (!/png/i.test(decoded.mime)) throw new Error("只接受 PNG 像素（data:image/png;base64,...）");
	const buf = decoded.buf;
	if (!buf.length) throw new Error("像素为空");
	if (buf.length > 25165824) throw new Error("图层像素超过 24MB");
	const dim = pngSize(buf);
	if (!dim || !dim.width || !dim.height) throw new Error("只接受 PNG 像素（data:image/png;base64,...）");
	const fileName = path.basename(String(img.file_name || ""));
	if (!fileName) throw new Error("图层没有文件名");
	const file = path.join(dir, fileName);
	let prev = null;
	try {
		prev = fs.readFileSync(file);
	} catch {
		prev = null;
	}
	const priorBase = img.effects?.brushBase;
	let nextBase = null;
	if (brushBase === "keep" || brushBase === "capture" && priorBase) {
		if (!priorBase || priorBase.width !== dim.width || priorBase.height !== dim.height) throw Error("笔迹底图已改变，请重新加载");
		nextBase = priorBase;
	} else if (brushBase != null) {
		const clean = brushBase === "capture" ? {
			mime: "image/png",
			buf: prev
		} : decodeDataUrl(brushBase);
		if (!clean.buf) throw Error("无法取得画笔下的原图");
		const size = pngSize(clean.buf);
		if (clean.mime !== "image/png" || clean.buf.length > 25165824 || size?.width !== dim.width || size?.height !== dim.height) throw Error("笔迹底图必须为同尺寸的 PNG，最大 24 MB");
		const asset = createHash("sha256").update(clean.buf).digest("hex");
		const target = path.join(path.dirname(seedreamRoot()), "seedream-projects", "objects", asset);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		if (!fs.existsSync(target)) writeFileAtomic(target, clean.buf);
		nextBase = {
			asset,
			width: dim.width,
			height: dim.height,
			format: "bitmap",
			ext: ".png"
		};
	}
	writeFileAtomic(file, buf);
	if (nextBase) (img.effects ??= {}).brushBase = nextBase;
	else if (img.effects) delete img.effects.brushBase;
	if (prev) pushPaintHistory(hash, {
		index: i,
		kind: "png",
		fileName,
		prev,
		priorBase
	});
	img.size = buf.length;
	img.width = dim.width;
	img.height = dim.height;
	img.mime_type = "image/png";
	img.updated_at = (/* @__PURE__ */ new Date()).toISOString();
	writeRegistry(hash, reg);
	return {
		hash,
		index: i,
		fileName,
		bytes: buf.length,
		width: dim.width,
		height: dim.height,
		brushBase: nextBase,
		depth: (paintHistory.get(hash) || []).length
	};
}
/** 撤销上一笔：位图换回上一版 PNG 字节，矢量换回上一版 SVG 文本。 */
function undoLayerPaint(explicit) {
	const hash = resolveSessionHash(explicit);
	const stack = paintHistory.get(hash);
	if (!stack || !stack.length) return {
		hash,
		restored: 0,
		depth: 0
	};
	const dir = path.join(seedreamRoot(), hash);
	let reg = null;
	try {
		reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
	} catch {
		reg = null;
	}
	while (stack.length) {
		const top = stack[stack.length - 1];
		const img = reg?.images?.[top.index];
		if (!(!img || img.archived === true || top.kind === "svg" && img.format !== "svg")) break;
		stack.pop();
	}
	if (!stack.length) return {
		hash,
		restored: 0,
		depth: 0
	};
	const item = stack.pop();
	const { index, prev } = item;
	if (item.kind === "svg") {
		draftFor(hash, true).set(index, prev);
		try {
			const live = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
			const img = live.images?.[index];
			if (img) {
				const dim = svgSize(prev);
				img.format = "svg";
				img.draft = true;
				img.size = Buffer.byteLength(prev, "utf8");
				img.mime_type = "image/svg+xml";
				if (dim) {
					img.width = dim.width;
					img.height = dim.height;
				}
				writeRegistry(hash, live);
			}
		} catch {}
		return {
			hash,
			index,
			kind: "svg",
			restored: 1,
			depth: stack.length
		};
	}
	const { fileName } = item;
	fs.writeFileSync(path.join(dir, fileName), prev, { mode: 384 });
	try {
		const reg = JSON.parse(fs.readFileSync(path.join(dir, REGISTRY), "utf8"));
		const img = reg.images?.[index];
		if (img) {
			const dim = pngSize(prev);
			if (item.priorBase) (img.effects ??= {}).brushBase = item.priorBase;
			else if (img.effects) delete img.effects.brushBase;
			img.size = prev.length;
			if (dim) {
				img.width = dim.width;
				img.height = dim.height;
			}
			writeRegistry(hash, reg);
		}
	} catch {}
	return {
		hash,
		index,
		kind: "png",
		fileName,
		restored: 1,
		depth: stack.length
	};
}
/**
* 写入矢量图层内容（SVG 文本）。
* 只进内存（草稿）——标签页会显示 *，`save_bitmap_documents` / Ctrl+S 才写 .svg 文件。
* 传进来的 SVG 必须自带 width/height（或 viewBox），尺寸决定图层像素大小。
*/
function writeLayerSvg(explicit, index, svg) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const i = Number(index);
	const img = reg.images?.[i];
	if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
	if (img.format !== "svg") throw new Error(`图层 index=${i} 是位图图层：用 write_layer_pixels；想改成矢量请 add_layer {mode:"vector"}`);
	const text = String(svg || "");
	if (!/<svg[\s>]/i.test(text)) throw new Error("svg 必须是完整的 <svg>…</svg> 文本");
	if (text.length > 8388608) throw new Error("SVG 内容超过 8MB");
	const dim = svgSize(text);
	if (!dim) throw new Error("SVG 缺少 width/height 或 viewBox，无法确定图层尺寸");
	const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
	const drafts = draftFor(hash, true);
	const prev = drafts.has(i) ? drafts.get(i) : (() => {
		try {
			return fs.readFileSync(path.join(dir, fileName), "utf8");
		} catch {
			return null;
		}
	})();
	drafts.set(i, text);
	if (prev) pushPaintHistory(hash, {
		index: i,
		kind: "svg",
		prev
	});
	img.format = "svg";
	img.draft = true;
	img.file_name = fileName;
	img.size = Buffer.byteLength(text, "utf8");
	img.mime_type = "image/svg+xml";
	img.width = dim.width;
	img.height = dim.height;
	img.updated_at = (/* @__PURE__ */ new Date()).toISOString();
	writeRegistry(hash, reg);
	return {
		hash,
		index: i,
		fileName,
		width: dim.width,
		height: dim.height,
		bytes: img.size,
		draft: true,
		depth: (paintHistory.get(hash) || []).length
	};
}
/**
* 读某个矢量图层当前的 SVG 文本：草稿优先，其次文件。
* 元素级工具（改一个图形）都从这里出发，避免整层覆盖。
*/
function readLayerSvg(explicit, index) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const i = Number(index);
	const img = reg.images?.[i];
	if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
	if (img.format !== "svg") throw new Error(`图层 index=${i} 是位图图层：矢量元素工具只作用于 SVG 图层（add_layer {mode:"vector"} 新建）`);
	const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
	const draft = draftFor(hash)?.get(i);
	const width = Number(img.width) || null;
	const height = Number(img.height) || null;
	if (typeof draft === "string") return {
		hash,
		index: i,
		fileName,
		svg: draft,
		draft: true,
		width,
		height
	};
	try {
		return {
			hash,
			index: i,
			fileName,
			svg: fs.readFileSync(path.join(dir, fileName), "utf8"),
			draft: false,
			width,
			height
		};
	} catch {
		throw new Error(`图层 index=${i} 的 SVG 内容读不到（草稿已随进程消失，文件也不存在）：请在界面里重新保存一次`);
	}
}
function loadEditableVector(explicit, index) {
	const info = readLayerSvg(explicit, index);
	const model = parseVectorModel(info.svg, info.width, info.height);
	if (!model.embedded) throw new Error(`图层 index=${info.index} 的 SVG 里没有元素模型（不是本工作台生成的矢量层）：用 write_layer_svg 整体替换，或先 rasterize_layer 转位图`);
	return {
		info,
		model
	};
}
function commitVectorModel(info, model, extra = {}) {
	const missing = missingSnapshots(model);
	if (missing.length) throw new Error(`图层里还有没元素快照的文字（${missing.join(", ")}）：先在界面里保存一次（Ctrl+S）补上快照，再做元素级编辑`);
	const svg = vectorSvgText(model);
	return {
		...writeLayerSvg(info.hash, info.index, svg),
		elements: model.elements.map((el, i) => describeElement(el, i)),
		elementCount: model.elements.length,
		...extra
	};
}
/** 列出图层里的图形元素（Agent 先看这个，才知道要改哪个 elementId）。 */
function listVectorElements(explicit, index) {
	const info = readLayerSvg(explicit, index);
	const model = parseVectorModel(info.svg, info.width, info.height);
	return {
		hash: info.hash,
		index: info.index,
		fileName: info.fileName,
		draft: info.draft,
		width: model.w,
		height: model.h,
		embedded: model.embedded,
		elementCount: model.elements.length,
		elements: model.elements.map((el, i) => describeElement(el, i)),
		missingSnapshots: missingSnapshots(model),
		note: model.embedded ? null : "该 SVG 没有元素模型：只能用 write_layer_svg 整体替换"
	};
}
function addVectorElement(explicit, index, spec) {
	const { info, model } = loadEditableVector(explicit, index);
	return commitVectorModel(info, model, { added: describeElement(makeElement(spec, model), model.elements.length - 1) });
}
function updateVectorElement(explicit, index, elementId, patch) {
	const { info, model } = loadEditableVector(explicit, index);
	const el = findElement(model, elementId);
	if (!el) throw new Error(`没有元素 ${elementId}：先 list_vector_elements 看当前元素`);
	const { before } = updateElement(el, patch);
	return commitVectorModel(info, model, {
		updated: describeElement(el, elementIndex(model, elementId)),
		before: describeElement(before, -1)
	});
}
function moveVectorElement(explicit, index, elementId, dx, dy) {
	const { info, model } = loadEditableVector(explicit, index);
	const el = findElement(model, elementId);
	if (!el) throw new Error(`没有元素 ${elementId}：先 list_vector_elements 看当前元素`);
	moveElement(el, dx, dy);
	return commitVectorModel(info, model, { moved: describeElement(el, elementIndex(model, elementId)) });
}
function deleteVectorElement(explicit, index, elementId) {
	const { info, model } = loadEditableVector(explicit, index);
	return commitVectorModel(info, model, { removed: describeElement(removeElement(model, elementId), -1) });
}
/** 删多个元素；返回剩余数量。 */
function deleteVectorElements(explicit, index, elementIds) {
	const { info, model } = loadEditableVector(explicit, index);
	const ids = new Set((elementIds || []).map(String));
	if (!ids.size) throw new Error("elementIds 至少要一个");
	const removed = model.elements.filter((e) => ids.has(e.id)).map((e) => describeElement(e, -1));
	if (!removed.length) throw new Error("没有找到这些 elementId");
	model.elements = model.elements.filter((e) => !ids.has(e.id));
	return commitVectorModel(info, model, {
		removed,
		requested: [...ids]
	});
}
/** 批量变形：平移 (dx,dy) + 以 (ox,oy) 为中心的缩放 + 追加旋转角。 */
function transformVectorElements(explicit, index, args = {}) {
	const { info, model } = loadEditableVector(explicit, index);
	const ids = new Set((args.elementIds || []).map(String));
	if (!ids.size) throw new Error("elementIds 至少要一个");
	const chosen = model.elements.filter((e) => ids.has(e.id));
	if (!chosen.length || chosen.length !== ids.size) throw Error("部分 SVG 元素已不存在，请重新选择");
	const groups = new Set(chosen.map((e) => e.groupId).filter(Boolean));
	const targets = model.elements.filter((e) => ids.has(e.id) || groups.has(e.groupId));
	if (args.operation === "group" || args.operation === "ungroup") {
		if (targets.length < 2) throw Error("请至少选择两个 SVG 元素");
		if (args.operation === "ungroup" && (groups.size !== 1 || targets.some((el) => !el.groupId))) throw Error("请选择同一个组");
		const groupId = args.operation === "group" ? "g-" + randomUUID() : null;
		for (const el of targets) if (groupId) el.groupId = groupId;
		else delete el.groupId;
		return commitVectorModel(info, model, {
			operation: args.operation,
			groupId,
			elementIds: targets.map((e) => e.id)
		});
	}
	if (args.operation && args.operation !== "transform") throw Error("未知的 SVG 编组操作");
	const dx = Number(args.dx) || 0, dy = Number(args.dy) || 0;
	const sx = args.sx === void 0 ? 1 : Number(args.sx);
	const sy = args.sy === void 0 ? 1 : Number(args.sy);
	let ox = Number(args.ox) || 0, oy = Number(args.oy) || 0;
	const rotation = Number(args.rotation) || 0;
	const oneGroup = groups.size === 1 && targets.every((e) => e.groupId);
	if (oneGroup && (args.ox === void 0 || args.oy === void 0)) {
		const bounds = targets.map((el) => {
			const b = elementBBox(el), c = elementCenter(el), r = (el.rot || 0) * Math.PI / 180;
			if (!b) return null;
			const w = (Math.abs(Math.cos(r)) * b.width + Math.abs(Math.sin(r)) * b.height) / 2;
			const h = (Math.abs(Math.sin(r)) * b.width + Math.abs(Math.cos(r)) * b.height) / 2;
			const x = c.x + (Number(el.tx) || 0), y = c.y + (Number(el.ty) || 0);
			return {
				left: x - w,
				right: x + w,
				top: y - h,
				bottom: y + h
			};
		}).filter(Boolean);
		if (bounds.length) {
			if (args.ox === void 0) ox = (Math.min(...bounds.map((b) => b.left)) + Math.max(...bounds.map((b) => b.right))) / 2;
			if (args.oy === void 0) oy = (Math.min(...bounds.map((b) => b.top)) + Math.max(...bounds.map((b) => b.bottom))) / 2;
		}
	}
	if (!(sx > 0) || !(sy > 0)) throw new Error("sx / sy 必须大于 0");
	const before = targets.map((e) => ({
		id: e.id,
		bbox: elementBBox(e)
	}));
	for (const el of targets) {
		const tx = Number(el.tx) || 0, ty = Number(el.ty) || 0;
		if (sx !== 1 || sy !== 1) scaleElementGeometry(el, sx, sy, ox - tx, oy - ty);
		let mx = dx, my = dy;
		if (rotation) {
			if (oneGroup || args.ox !== void 0 && args.oy !== void 0) {
				const c = elementCenter(el), u = c.x + tx - ox, v = c.y + ty - oy, r = rotation * Math.PI / 180;
				mx += u * (Math.cos(r) - 1) - v * Math.sin(r);
				my += v * (Math.cos(r) - 1) + u * Math.sin(r);
			}
			rotateElement(el, (Number(el.rot) || 0) + rotation);
		}
		if (mx || my) moveElement(el, mx, my);
	}
	return commitVectorModel(info, model, { transformed: targets.map((e, i) => ({
		...describeElement(e, model.elements.indexOf(e)),
		before: before[i]
	})) });
}
/** 多图形布尔：产物作为一个/多个 polygon 元素写回同层，原图形被移除。 */
function booleanVectorElements(explicit, index, elementIds, operation) {
	const { info, model } = loadEditableVector(explicit, index);
	const ids = new Set((elementIds || []).map(String));
	const targets = model.elements.filter((e) => ids.has(e.id));
	if (targets.length < 2) throw new Error("至少选中两个图形才能做布尔运算");
	const specs = booleanCombine(targets, operation);
	model.elements = model.elements.filter((e) => !ids.has(e.id));
	return commitVectorModel(info, model, {
		added: specs.map((spec) => {
			const el = {
				...spec,
				id: nextElementId(model),
				tx: 0,
				ty: 0
			};
			model.elements.push(el);
			return describeElement(el, model.elements.length - 1);
		}),
		removedIds: [...ids],
		operation
	});
}
/**
* 把内存里的矢量草稿写进磁盘（Ctrl+S）。
* 一次把所有 draft 图层落成 .svg，然后清空草稿、去掉 draft 标记；标签页上的 * 随之消失。
*/
async function saveDocuments(explicit, opts = {}) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const drafts = draftFor(hash);
	const saved = [];
	if (!drafts || !drafts.size) return {
		hash,
		saved,
		total: 0,
		documentId: opts.documentId || null
	};
	let only = null;
	if (opts.documentId) {
		const doc = readSessionState(hash, getView(hash), { inline: false }).documents.find((d) => d.id === String(opts.documentId));
		if (!doc) throw new Error(`未知标签页: ${opts.documentId}`);
		only = new Set(doc.layerIndexes);
	}
	const sharp = sharpLib();
	for (const [i, text] of [...drafts]) {
		const img = reg.images?.[i];
		if (!img || img.archived === true || img.format !== "svg") {
			drafts.delete(i);
			continue;
		}
		if (only && !only.has(i)) continue;
		try {
			await sharp(Buffer.from(text, "utf8")).metadata();
		} catch (e) {
			throw new Error(`图层 index=${i} 的 SVG 无法解析，未写入磁盘：${e.message}`);
		}
	}
	for (const [i, text] of [...drafts]) {
		const img = reg.images?.[i];
		if (!img || img.archived === true || img.format !== "svg") {
			drafts.delete(i);
			continue;
		}
		if (only && !only.has(i)) continue;
		const fileName = path.basename(String(img.file_name || `layer-${i}.svg`));
		const file = path.join(dir, fileName);
		writeFileAtomic(file, text);
		const dim = svgSize(text);
		img.format = "svg";
		delete img.draft;
		delete img.saved_draft;
		img.file_name = fileName;
		img.path = file.replace(/\\/g, "/");
		img.relative_path = fileName;
		img.size = Buffer.byteLength(text, "utf8");
		img.mime_type = "image/svg+xml";
		if (dim) {
			img.width = dim.width;
			img.height = dim.height;
		}
		img.saved_at = (/* @__PURE__ */ new Date()).toISOString();
		saved.push({
			index: i,
			fileName,
			bytes: img.size,
			width: img.width || null,
			height: img.height || null
		});
		drafts.delete(i);
	}
	if (saved.length) writeRegistry(hash, reg);
	return {
		hash,
		saved,
		total: saved.length,
		documentId: opts.documentId || null
	};
}
/**
* 矢量层转位图：SVG 按图层尺寸栅格化成 PNG，之后就能用填充 / 布尔运算 / 裁剪。
* 原来的 .svg 文件保留在会话目录（不删）。
*/
function originalsDir(dir) {
	const target = path.join(workspace()?.directory || dir, "原始图");
	fs.mkdirSync(target, { recursive: true });
	if (fs.lstatSync(target).isSymbolicLink()) throw Error("原始图目录不能是链接");
	fs.accessSync(target, fs.constants.W_OK);
	return target;
}
function archiveOriginal(dir, stem, ext, bytes) {
	return writeFileAtomic(path.join(originalsDir(dir), stem + ext), bytes);
}
async function rasterizeLayer(explicit, index) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg) throw new Error("会话或 images.json 不存在");
	const i = Number(index);
	const img = reg.images?.[i];
	if (!img || img.archived === true) throw new Error(`未知图层：${index}`);
	if (img.format !== "svg") throw new Error(`图层 index=${i} 已经是位图，不需要栅格化`);
	const fileName0 = path.basename(String(img.file_name || `layer-${i}.svg`));
	let text = draftFor(hash)?.get(i) || null;
	if (!text) try {
		text = fs.readFileSync(path.join(dir, fileName0), "utf8");
	} catch {
		text = null;
	}
	if (!text) throw new Error("读不到该图层的 SVG 内容（草稿可能随进程重启丢了）");
	const dim = svgSize(text) || {
		width: Number(img.width) || 512,
		height: Number(img.height) || 512
	};
	const buf = await sharpLib()(Buffer.from(text, "utf8"), { density: 72 }).resize(dim.width, dim.height, { fit: "fill" }).png().toBuffer();
	const stem = fileName0.replace(/\.[^.]+$/, "");
	const key = "栅格化-" + Date.now() + "-" + randomUUID().slice(0, 8);
	const originalPath = archiveOriginal(dir, key, ".png", buf);
	const sourcePath = archiveOriginal(dir, key, ".svg", text);
	const fileName = "layer-" + key + ".png";
	fs.writeFileSync(path.join(dir, fileName), buf, { mode: 384 });
	img.layer_name ||= img.label || stem;
	img.previous_file_name = fileName0;
	img.file_name = fileName;
	img.path = path.join(dir, fileName).replace(/\\/g, "/");
	img.relative_path = fileName;
	img.size = buf.length;
	img.mime_type = "image/png";
	img.width = dim.width;
	img.height = dim.height;
	img.updated_at = (/* @__PURE__ */ new Date()).toISOString();
	delete img.format;
	delete img.draft;
	writeRegistry(hash, reg);
	draftFor(hash)?.delete(i);
	return {
		hash,
		index: i,
		fileName,
		width: dim.width,
		height: dim.height,
		bytes: buf.length,
		originalPath,
		sourcePath,
		from: fileName0
	};
}
/**
* 合并为单图 = 原地压平当前标签页：
*   可见图层按叠加顺序 / 透明度 / 画布内位置合成一张 PNG → 原图层条目全部归档（文件保留、不再显示）
*   → 草稿丢弃 → 撤销历史清空。
* 所以压平之后这一页只剩一张位图：不能再分层修改，也不能撤回（要改就基于这张单图重画）。
* 标签页的名字与位置沿用原来的（doc_name / doc_order），不会跳到最右边变成新标签。
*/
async function mergeLayersToSingle(explicit, documentId, name) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
	const snap = readSessionState(hash, getView(hash), { inline: false });
	const doc = snap.documents.find((d) => d.id === (documentId || snap.activeDocumentId));
	if (!doc) throw new Error("未知标签页");
	const total = doc.layerIndexes.length;
	if (total < 2) throw new Error(`标签页「${doc.name}」只有 ${total} 个图层，没有可合并的内容（单层要转位图请用 rasterize_layer）`);
	const hidden = doc.layerIndexes.filter((i) => {
		const l = snap.layers.find((x) => x.index === i);
		return !l || l.visible === false;
	}).length;
	const composite = await compositeVisibleLayers(dir, snap, doc);
	if (!composite) throw new Error("没有可见图层可合并：先把要合并的图层打开可见");
	const safe = String(name || doc.name || "合并图").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || "merged";
	const fileName = `merged-${randomUUID().slice(0, 8)}-${safe}.png`;
	const filePath = path.join(dir, fileName);
	writeFileAtomic(filePath, composite.buffer);
	const newIndex = reg.images.length;
	reg.images.push({
		id: `img_${randomUUID().slice(0, 8)}`,
		file_name: fileName,
		path: filePath.replace(/\\/g, "/"),
		relative_path: fileName,
		size: composite.buffer.length,
		mime_type: "image/png",
		width: composite.width,
		height: composite.height,
		created_at: (/* @__PURE__ */ new Date()).toISOString(),
		tool: "merged",
		prompt: null,
		source: "local-merge",
		status: "saved",
		group_id: null,
		group_kind: "single",
		group_index: 0,
		doc_name: doc.name,
		doc_order: Number.isFinite(doc.order) ? doc.order : null,
		project_id: doc.projectId || doc.id,
		flattened_from: doc.id
	});
	reg.activeProjectId = doc.projectId;
	let archived = 0, droppedDrafts = 0;
	for (const index of doc.layerIndexes) {
		const img = reg.images[index];
		if (!img || img.archived === true) continue;
		img.archived = true;
		img.archived_at = (/* @__PURE__ */ new Date()).toISOString();
		img.archived_doc = doc.id;
		img.archived_reason = "merged-flat";
		if (draftFor(hash)?.has(index)) droppedDrafts += 1;
		dropDraft(hash, index);
		archived += 1;
	}
	writeRegistry(hash, reg);
	mutateView(hash, (v) => {
		for (const index of doc.layerIndexes) {
			if (Array.isArray(v.hidden)) v.hidden = v.hidden.filter((i) => i !== index);
			if (Array.isArray(v.locked)) v.locked = v.locked.filter((i) => i !== index);
			if (Array.isArray(v.order)) v.order = v.order.filter((i) => i !== index);
			for (const key of [
				"opacity",
				"offsets",
				"transforms",
				"blends",
				"adjustments"
			]) if (v[key] && typeof v[key] === "object") delete v[key][index];
		}
		if (v.selected != null && doc.layerIndexes.includes(v.selected)) v.selected = null;
		if (v.selection?.documentId === doc.id) v.selection = null;
		if (v.canvasSizes && Object.prototype.hasOwnProperty.call(v.canvasSizes, doc.id)) delete v.canvasSizes[doc.id];
		v.activeDocumentId = null;
	});
	const mergedDocId = (readSessionState(hash, getView(hash), { inline: false }).documents.find((d) => d.layerIndexes.includes(newIndex)) || null)?.id || null;
	mutateView(hash, (v) => {
		v.activeDocumentId = mergedDocId;
		if (mergedDocId) {
			v.canvasSizes = v.canvasSizes || {};
			v.canvasSizes[mergedDocId] = {
				width: composite.width,
				height: composite.height
			};
		}
	});
	clearEditHistory(hash);
	return {
		hash,
		documentId: mergedDocId,
		index: newIndex,
		fileName,
		width: composite.width,
		height: composite.height,
		mergedFrom: composite.mergedFrom,
		archived,
		hidden,
		droppedDrafts,
		flattened: true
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
	if (x0 || y0 || x1 !== meta.width || y1 !== meta.height) piece = await sharp(buf).extract({
		left: x0,
		top: y0,
		width: x1 - x0,
		height: y1 - y0
	}).png().toBuffer();
	return {
		input: piece,
		left: Math.max(0, left),
		top: Math.max(0, top)
	};
}
/** 合成当前标签页可见图层（叠加顺序 + 变换 + 影调 + 混合模式 + 透明度），不落盘。 */
async function toneComposite(sharp, buf, values, mask, opacity, width, height) {
	const adjusted = await applyAdjustmentsToBuffer(sharp, buf, values);
	const needsMask = mask?.enabled && (mask.points || mask.strokes?.length);
	if (!needsMask && mask?.enabled && mask.invert) return buf;
	if (!needsMask && opacity === 1) return adjusted;
	const rgba = (input) => sharp(input).toColourspace("srgb").ensureAlpha().raw().toBuffer();
	const [before, after, alpha] = await Promise.all([
		rgba(buf),
		rgba(adjusted),
		needsMask ? sharp(maskSvg(mask, {
			width,
			height
		})).extractChannel(3).raw().toBuffer() : null
	]);
	for (let i = 0; i < width * height; i++) {
		const weight = opacity * (alpha ? (mask.invert ? 255 - alpha[i] : alpha[i]) / 255 : 1);
		for (let j = i * 4; j < i * 4 + 3; j++) before[j] = Math.round(before[j] + (after[j] - before[j]) * weight);
	}
	return sharp(before, { raw: {
		width,
		height,
		channels: 4
	} }).png().toBuffer();
}
async function compositeVisibleLayers(dir, snap, doc) {
	const groups = [];
	for (const i of doc.layerIndexes) {
		const l = snap.layers.find((l) => l.index === i);
		if (!l) continue;
		const prior = groups.at(-1);
		if (l.effects?.clipped && prior && !prior.base.effects?.stackAdjustment) prior.clips.push(l);
		else groups.push({
			base: l,
			clips: []
		});
	}
	const sharp = sharpLib();
	const W = doc.width || 512, H = doc.height || 512;
	const composites = [];
	async function flatten() {
		const blank = { create: {
			width: W,
			height: H,
			channels: 4,
			background: {
				r: 0,
				g: 0,
				b: 0,
				alpha: 0
			}
		} };
		try {
			return await sharp(blank).composite(composites).png().toBuffer();
		} catch {
			return sharp(blank).composite(composites.map(({ blend, ...piece }) => blend === "dest-out" ? {
				...piece,
				blend
			} : piece)).png().toBuffer();
		}
	}
	let mergedFrom = 0;
	for (const { base: l, clips } of groups) {
		if (l.visible === false) continue;
		try {
			if (l.effects?.stackAdjustment) {
				if (!composites.length || l.opacity === 0) continue;
				const result = await toneComposite(sharp, await flatten(), l.effects.stackAdjustment, l.effects.mask, l.opacity ?? 1, W, H);
				composites.splice(0, composites.length, {
					input: result,
					left: 0,
					top: 0
				});
				continue;
			}
			const rendered = await renderLayerBuffer(sharp, dir, l);
			if (!rendered) throw new Error("无法读取图层像素");
			let buf = rendered.buffer;
			const opacity = typeof l.opacity === "number" ? l.opacity : 1;
			if (opacity < 1) buf = await scaleAlpha(sharp, buf, opacity);
			const placed = await clipToCanvas(sharp, buf, rendered.left, rendered.top, W, H);
			if (!placed) continue;
			if (mergedFrom && l.effects?.mask?.enabled && l.effects.mask.below) {
				const cut = await renderLayerBuffer(sharp, dir, l, true);
				const erased = await clipToCanvas(sharp, opacity < 1 ? await scaleAlpha(sharp, cut.buffer, opacity) : cut.buffer, cut.left, cut.top, W, H);
				if (erased) composites.push({
					...erased,
					blend: "dest-out"
				});
			}
			const overlays = [];
			for (const clip of clips) {
				if (clip.visible === false) continue;
				const upper = await renderLayerBuffer(sharp, dir, clip);
				if (!upper) throw Error("无法读取剪切层 " + clip.name);
				const piece = await clipToCanvas(sharp, clip.opacity < 1 ? await scaleAlpha(sharp, upper.buffer, clip.opacity) : upper.buffer, upper.left, upper.top, W, H);
				if (piece) overlays.push({
					...piece,
					blend: clip.blend && clip.blend !== "normal" ? SHARP_BLEND[clip.blend] || clip.blend : "over"
				});
			}
			if (overlays.length) {
				const base = await sharp({ create: {
					width: W,
					height: H,
					channels: 4,
					background: "#00000000"
				} }).composite([placed]).png().toBuffer();
				placed.input = await sharp(await sharp(await sharp(base).removeAlpha().png().toBuffer()).composite(overlays).png().toBuffer()).ensureAlpha().composite([{
					input: base,
					blend: "dest-in"
				}]).png().toBuffer();
				placed.left = placed.top = 0;
				mergedFrom += overlays.length;
			}
			mergedFrom++;
			const blend = l.blend && l.blend !== "normal" ? SHARP_BLEND[l.blend] || l.blend : "over";
			composites.push({
				...placed,
				blend
			});
		} catch (e) {
			throw new Error("合成图层失败 " + l.name + ": " + e.message);
		}
	}
	if (!composites.length) return null;
	return {
		buffer: await flatten(),
		width: W,
		height: H,
		mergedFrom
	};
}
/** 按比例缩放整张图的 alpha（图层透明度）。 */
async function scaleAlpha(sharp, buf, opacity) {
	const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const ch = info.channels;
	for (let i = 0; i < data.length; i += ch) data[i + 3] = Math.round(data[i + 3] * opacity);
	return sharp(data, { raw: {
		width: info.width,
		height: info.height,
		channels: ch
	} }).png().toBuffer();
}
/**
* 取图给 Agent 作为参考：三种粒度
*  - single：标签页本身就是单图 → 返回该 PNG
*  - layers：该标签页的每一层 PNG（多图参考 / 逐层观察）
*  - merged：把该标签页可见层合并成一张参考单图（临时文件，不注册进 images.json，不新增标签页）
*  - layer：只取指定 index 的那一层
*  - auto（默认）：单图标签页按 single、分层图按 merged
*/
async function getImageRefs(explicit, opts = {}) {
	const { hash, dir } = readRegistry(explicit);
	if (!hash) throw new Error("会话不存在");
	const snap = readSessionState(hash, getView(hash), { inline: false });
	if (!snap.documents.length) throw new Error("当前会话没有图片");
	const doc = opts.documentId ? snap.documents.find((d) => d.id === String(opts.documentId)) : snap.documents.find((d) => d.id === snap.activeDocumentId);
	if (!doc) throw new Error(`未知标签页: ${opts.documentId}`);
	const inline = opts.inline !== false;
	const hasLayer = opts.layerIndex !== void 0 && opts.layerIndex !== null;
	const mode = (opts.mode && opts.mode !== "auto" ? String(opts.mode) : null) || (doc.kind === "stack" ? "merged" : "single");
	if (mode === "single" && doc.kind === "stack") throw new Error("该标签页是分层图，没有成品单图：请用 mode=merged 取合并单图，或 mode=layers 取每一层");
	if (mode === "layer" && !hasLayer) throw new Error("mode=layer 需要同时给 layerIndex");
	if (mode === "layers" && !doc.layerIndexes.length) throw new Error("该标签页没有图层");
	const pageLayers = snap.layers.filter((l) => doc.layerIndexes.includes(l.index));
	let picked;
	if (mode === "layer") {
		const one = pageLayers.find((l) => l.index === Number(opts.layerIndex));
		if (!one) throw new Error(`图层 index=${opts.layerIndex} 不属于该标签页`);
		if (one.effects?.stackAdjustment) throw Error("独立调整图层没有单独的图像，请用 mode=merged 获取合成结果");
		picked = [one];
	} else if (mode === "layers") picked = pageLayers.filter((l) => !l.effects?.stackAdjustment);
	else if (mode === "single") picked = pageLayers.slice(0, 1);
	else picked = [];
	const images = await Promise.all(picked.map((l) => layerImageDescriptor(dir, l, inline)));
	let merged = null;
	if (mode === "merged") {
		const composite = await compositeVisibleLayers(dir, snap, doc);
		if (!composite) throw new Error("该标签页没有可见图层可合并");
		const fileName = `ref-merge-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}.png`;
		const file = path.join(dir, fileName);
		fs.writeFileSync(file, composite.buffer, { mode: 384 });
		merged = {
			fileName,
			path: file.replace(/\\/g, "/"),
			width: composite.width,
			height: composite.height,
			from: composite.mergedFrom,
			bytes: composite.buffer.length,
			registered: false,
			base64: inline && composite.buffer.length <= 0xc00000 ? composite.buffer.toString("base64") : null
		};
	}
	return {
		sessionHash: hash,
		documentId: doc.id,
		tabLabel: doc.tabLabel || null,
		pageName: doc.name,
		pageKind: doc.kind,
		mode,
		canvas: {
			width: doc.width,
			height: doc.height
		},
		totalPages: snap.documents.length,
		pageLayerCount: pageLayers.length,
		images,
		merged,
		note: merged ? "merged 是本次临时生成的参考单图，未注册到 images.json，不新增标签页/图层。" : "images 是标签页内真实存在的图层 PNG，可直接作为参考图使用。"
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
		if (!text) try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			text = null;
		}
		if (!text) throw new Error(`图层 index=${layer.index} 的 SVG 内容读不到`);
		const buf = await sharpLib()(Buffer.from(text, "utf8"), { density: 72 }).png().toBuffer();
		fileName = `ref-svg-${layer.index}-${randomUUID().slice(0, 6)}.png`;
		file = path.join(dir, fileName);
		fs.writeFileSync(file, buf, { mode: 384 });
		mime = "image/png";
		rasterized = true;
	}
	const out = {
		layerIndex: layer.index,
		name: layer.name,
		fileName,
		path: file.replace(/\\/g, "/"),
		mime,
		format: layer.format || "png",
		sourceFileName: rasterized ? layer.fileName : void 0,
		draft: layer.draft === true,
		width: layer.width,
		height: layer.height,
		offsetX: layer.offsetX || 0,
		offsetY: layer.offsetY || 0,
		rotation: layer.rotation || 0,
		scaleX: layer.scaleX ?? 1,
		scaleY: layer.scaleY ?? 1,
		blend: layer.blend || "normal",
		adjustments: layer.adjustments || null,
		visible: layer.visible !== false,
		bytes: 0,
		base64: null
	};
	try {
		const size = fs.statSync(file).size;
		out.bytes = size;
		if (inline && size <= 0xc00000) out.base64 = fs.readFileSync(file).toString("base64");
	} catch {}
	return out;
}
function sniffMime(buf) {
	if (!buf || buf.length < 4) return null;
	if (buf[0] === 137 && buf.subarray(1, 4).toString("ascii") === "PNG") return "image/png";
	if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) return "image/jpeg";
	if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
	if (buf.subarray(0, 3).toString("ascii") === "GIF") return "image/gif";
	if (buf[0] === 66 && buf[1] === 77) return "image/bmp";
	return null;
}
/**
* 用新图替换某个图层：index 与图层数量保持不变，只换该层的图片文件。
* 保留分组元数据（group_id / group_kind / group_index），所以标签页结构与叠加位置不变。
* source 支持本地绝对路径（Agent 生成后落盘的文件）或 data URL。
*/
async function replaceLayerImage(explicit, opts = {}) {
	const { hash, dir, reg } = readRegistry(explicit);
	if (!hash || !reg || !Array.isArray(reg.images)) throw new Error("会话或 images.json 不存在");
	const i = Number(opts.index);
	if (!Number.isInteger(i) || i < 0 || i >= reg.images.length) throw new Error(`未知图层 index: ${opts.index}`);
	const info = reg.images[i];
	if (info.archived === true) throw new Error("该图层已归档（合并后不再显示），不能替换");
	let buf = null, mime = null;
	if (opts.dataUrl) ({buf, mime} = decodeDataUrl(opts.dataUrl));
	else if (opts.sourcePath) {
		const src = path.resolve(workspace()?.directory || process.cwd(), String(opts.sourcePath));
		if (!fs.existsSync(src)) throw new Error(`新图文件不存在: ${src}`);
		buf = fs.readFileSync(src);
		mime = sniffMime(buf) || MIME_BY_EXT[path.extname(src).toLowerCase()] || "image/png";
	} else throw new Error("需要 sourcePath（本地图片路径）或 dataUrl");
	if (!buf || !buf.length) throw new Error("新图为空");
	const sharp = sharpLib();
	let meta;
	try {
		meta = await sharp(buf).metadata();
	} catch {
		throw new Error("新图无法解码，仅支持 PNG/JPEG/WebP/GIF/BMP");
	}
	const ext = EXT_BY_MIME[mime] || (meta.format === "jpeg" ? ".jpg" : `.${meta.format || "png"}`);
	const fileName = `${String(info.file_name || `layer-${i}`).replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || `layer-${i}`}-r${randomUUID().slice(0, 8)}${ext}`;
	const file = path.join(dir, fileName);
	fs.writeFileSync(file, buf, { mode: 384 });
	const previous = String(info.file_name || "");
	info.previous_file_name = previous;
	if (info.effects) delete info.effects.brushBase;
	info.file_name = fileName;
	info.path = file.replace(/\\/g, "/");
	info.relative_path = fileName;
	info.size = buf.length;
	info.mime_type = mime;
	info.width = meta.width;
	info.height = meta.height;
	delete info.format;
	delete info.draft;
	draftFor(hash)?.delete(i);
	info.updated_at = (/* @__PURE__ */ new Date()).toISOString();
	info.replaced_at = info.updated_at;
	writeRegistry(hash, reg);
	return {
		hash,
		index: i,
		fileName,
		path: info.path,
		width: meta.width,
		height: meta.height,
		bytes: buf.length,
		previousFileName: previous,
		layerCount: reg.images.length
	};
}
function checkCanvas(w, h) {
	if (![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 16384) || w * h > 64e6) throw new Error("项目尺寸无效或超过 6400 万像素");
}
function projectStyle(l) {
	const number = (v, def, min, max) => Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
	return {
		visible: l.visible !== false,
		locked: l.locked === true,
		opacity: number(l.opacity, 1, 0, 1),
		x: number(l.offsetX, 0, -1e6, 1e6),
		y: number(l.offsetY, 0, -1e6, 1e6),
		rotation: number(l.rotation, 0, -3600, 3600),
		scaleX: number(l.scaleX, 1, .01, 20),
		scaleY: number(l.scaleY, 1, .01, 20),
		blend: BLEND_MODES.includes(l.blend) ? l.blend : "normal",
		adjustments: normalizeAdjustments(l.adjustments)
	};
}
function restoreProjectLayout(view, entries) {
	if (!view) return;
	view.importedLayers ||= /* @__PURE__ */ new Set();
	entries.forEach((img, i) => {
		if (!img?.project_layout || img.archived || view.importedLayers.has(i)) return;
		view.importedLayers.add(i);
		const p = img.project_layout;
		if (!p.visible) view.hidden.push(i);
		if (p.locked) view.locked.push(i);
		view.opacity[i] = p.opacity;
		view.offsets[i] = {
			x: p.x,
			y: p.y
		};
		view.transforms[i] = {
			rotation: p.rotation,
			scaleX: p.scaleX,
			scaleY: p.scaleY
		};
		view.blends[i] = p.blend;
		if (p.adjustments) view.adjustments[i] = p.adjustments;
	});
}
async function importPortableProject(sessionHash, file) {
	if (file?.format !== "SeedreamKit.project" || file.version !== 1 || !Array.isArray(file.layers) || !file.layers.length || file.layers.length > 256) throw new Error("不支持的项目格式、版本或图层数量");
	checkCanvas(file.width, file.height);
	const name = String(file.name || "导入项目").trim().slice(0, 160) || "导入项目";
	const prepared = [];
	let pixels = 0;
	async function decodeSource(l) {
		const vector = l.format === "svg";
		let buf, ext, mime;
		if (vector) {
			if (typeof l.svg !== "string" || l.svg.length > 8388608 || !/<svg[\s>]/i.test(l.svg) || /<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|\bon\w+\s*=|\bhref\s*=\s*["'](?!#)|@import|url\(\s*["']?(?!#)[^)]*:/i.test(l.svg)) throw new Error("SVG 无效或包含外部资源，请先转为位图");
			buf = Buffer.from(l.svg);
			ext = ".svg";
			mime = "image/svg+xml";
		} else {
			if (l.format !== "bitmap" || typeof l.base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(l.base64) || l.base64.length % 4) throw new Error("位图数据不完整");
			buf = Buffer.from(l.base64, "base64");
			mime = sniffMime(buf);
			if (!mime && buf.toString("ascii", 4, 8) === "ftyp") mime = "image/avif";
			ext = EXT_BY_MIME[mime];
			if (!ext) throw new Error("项目包含不支持的图片格式");
		}
		const image = sharpLib()(buf, {
			limitInputPixels: 64e6,
			failOn: "error"
		});
		const meta = await image.metadata();
		checkCanvas(meta.width, meta.height);
		pixels += meta.width * meta.height;
		if (pixels > 256e6) throw new Error("图层总像素超过上限");
		if (vector !== (meta.format === "svg")) throw new Error("图层格式与内容不符");
		await image.resize(1, 1).png().toBuffer();
		return {
			buf,
			ext,
			mime,
			vector,
			width: meta.width,
			height: meta.height
		};
	}
	for (const l of file.layers) {
		if (!l || typeof l.name !== "string") throw Error("缺少图层信息");
		const source = await decodeSource(l);
		const effects = { adjustments: [] };
		if (l.effects?.mask) effects.mask = importMask(l.effects.mask);
		if (l.effects?.clipped === true) {
			if (l.effects.stackAdjustment || effects.mask?.below) throw Error("剪切蒙版与跨层蒙版或调整图层冲突");
			effects.clipped = true;
		}
		if (l.effects?.stackAdjustment) {
			effects.stackAdjustment = singleTone(l.effects.stackAdjustment);
			if (source.vector || effects.mask?.below || l.effects.original || l.effects.adjustments?.length) throw Error("调整图层数据无效");
		}
		if (l.effects?.adjustments) {
			if (!Array.isArray(l.effects.adjustments) || l.effects.adjustments.length > 24) throw Error("调整层数据无效");
			for (const a of l.effects.adjustments) {
				const values = normalizeAdjustments(a.values);
				if (!values) throw Error("调整层参数无效");
				effects.adjustments.push({
					id: randomUUID(),
					enabled: !!a.enabled,
					values,
					...a.mask ? { mask: importMask(a.mask) } : {}
				});
			}
		}
		let original;
		if (l.effects?.original) {
			original = await decodeSource(l.effects.original);
			effects.original = {
				asset: createHash("sha256").update(original.buf).digest("hex"),
				format: original.vector ? "svg" : "png",
				ext: original.ext,
				width: original.width,
				height: original.height
			};
		}
		let brushBase;
		if (l.effects?.brushBase) {
			brushBase = await decodeSource(l.effects.brushBase);
			if (source.vector || effects.stackAdjustment || brushBase.mime !== "image/png" || brushBase.width !== source.width || brushBase.height !== source.height) throw Error("笔迹底图与内容图层不匹配");
			effects.brushBase = {
				format: "bitmap",
				asset: createHash("sha256").update(brushBase.buf).digest("hex"),
				ext: ".png",
				width: source.width,
				height: source.height
			};
		}
		prepared.push({
			...source,
			original,
			brushBase,
			effects: l.effects ? effects : null,
			label: l.name.trim().slice(0, 256) || "图层",
			layout: projectStyle(l)
		});
	}
	const original = readRegistry(sessionHash);
	if (original.dir && fs.existsSync(path.join(original.dir, REGISTRY)) && !Array.isArray(original.reg?.images)) throw new Error("当前会话索引无法读取，已停止导入以保护原项目");
	const { hash, dir, reg } = registryForWrite(sessionHash);
	const previous = readDocumentModel(hash);
	const start = reg.images.length;
	const projectId = randomUUID(), groupId = randomUUID(), stack = prepared.length > 1;
	const docId = stack ? "stack-" + groupId : "single-" + start;
	const created = [];
	try {
		for (const [i, l] of prepared.entries()) {
			for (const key of ["original", "brushBase"]) {
				if (!l[key]) continue;
				const dir = path.join(path.dirname(seedreamRoot()), "seedream-projects", "objects");
				fs.mkdirSync(dir, { recursive: true });
				const asset = path.join(dir, l.effects[key].asset);
				if (!fs.existsSync(asset)) writeFileAtomic(asset, l[key].buf);
			}
			const fileName = "project-" + randomUUID() + l.ext;
			const target = path.join(dir, fileName);
			created.push(target);
			writeFileAtomic(target, l.buf);
			reg.images.push({
				id: randomUUID(),
				project_id: projectId,
				file_name: fileName,
				relative_path: fileName,
				path: target.replaceAll("\\", "/"),
				size: l.buf.length,
				mime_type: l.mime,
				width: l.width,
				height: l.height,
				layer_name: l.label,
				project_layout: l.layout,
				effects: l.effects,
				created_at: (/* @__PURE__ */ new Date()).toISOString(),
				tool: "project-import",
				group_kind: stack ? "layer-stack" : "single",
				group_id: stack ? groupId : null,
				group_index: i,
				status: "saved",
				...l.vector ? { format: "svg" } : {}
			});
		}
		reg.projects ||= {};
		reg.projects[projectId] = {
			name,
			order: start,
			canvas: {
				width: file.width,
				height: file.height
			}
		};
		reg.activeProjectId = projectId;
		writeRegistry(hash, reg);
	} catch (err) {
		for (const target of created) for (const f of [target, target + ".part"]) try {
			fs.unlinkSync(f);
		} catch {}
		throw err;
	}
	const view = getView(hash);
	view.activeDocumentId = previous.activeDocumentId;
	if (view.order) view.order.push(...prepared.map((_, i) => start + i));
	focusProject(hash, docId);
	view.selected = start + (Number.isInteger(file.selected) && file.selected >= 0 && file.selected < prepared.length ? file.selected : prepared.length - 1);
	view.selection = null;
	return {
		hash,
		docId,
		projectId
	};
}
function mountRevision(explicit, key, rev, existing, content) {
	const oldRegistry = readRegistry(explicit);
	if (oldRegistry.dir && fs.existsSync(path.join(oldRegistry.dir, REGISTRY)) && !Array.isArray(oldRegistry.reg?.images)) throw Error("当前会话索引损坏，已停止恢复");
	const { hash, dir, reg } = registryForWrite(explicit);
	const view = getView(hash);
	const projectId = existing?.projectId || randomUUID();
	const old = new Set(existing?.layerIndexes || []);
	const indices = [], files = [];
	const group = existing?.groupId && existing.kind === "stack" ? existing.groupId : randomUUID();
	const stack = rev.layers.length > 1 || rev.kind === "stack";
	const prepared = rev.layers.map((l) => ({
		l,
		buf: content(l.asset)
	}));
	try {
		for (const [pos, { l, buf }] of prepared.entries()) {
			let i = reg.images.findIndex((img, n) => (old.has(n) || img.library_key === key && img.archived_reason === "revision") && (img.library_layer || img.id || String(n)) === l.uid);
			if (i < 0) i = reg.images.length;
			old.delete(i);
			const prev = reg.images[i];
			let fileName = "version-" + randomUUID() + (/^\.[a-z0-9]{1,6}$/i.test(l.ext) ? l.ext : ".png");
			const oldName = path.basename(prev?.file_name || "");
			const oldPath = path.join(dir, oldName);
			if (oldName && fs.existsSync(oldPath) && fs.readFileSync(oldPath).equals(buf)) fileName = oldName;
			const file = path.join(dir, fileName);
			if (fileName !== oldName) {
				files.push(file);
				writeFileAtomic(file, buf);
			}
			reg.images[i] = {
				id: prev?.id || randomUUID(),
				library_layer: l.uid,
				library_key: key,
				project_id: projectId,
				file_name: fileName,
				relative_path: fileName,
				path: file.split(path.sep).join("/"),
				size: buf.length,
				width: l.width,
				height: l.height,
				layer_name: l.name,
				project_layout: l.style,
				effects: l.effects,
				group_kind: stack ? "layer-stack" : "single",
				group_id: stack ? group : null,
				group_index: pos,
				mime_type: l.format === "svg" ? "image/svg+xml" : MIME_BY_EXT[l.ext] || "image/png",
				tool: l.tool || "project",
				status: "saved",
				created_at: l.createdAt || (/* @__PURE__ */ new Date()).toISOString(),
				...l.format === "svg" ? {
					format: "svg",
					draft: !!l.draft
				} : {}
			};
			indices.push(i);
		}
		for (const i of old) Object.assign(reg.images[i], {
			archived: true,
			archived_reason: "revision",
			library_key: key
		});
		reg.projects ||= {};
		reg.projects[projectId] = {
			name: rev.name,
			order: existing?.order ?? indices[0],
			libraryKey: key,
			canvas: {
				width: rev.width,
				height: rev.height
			}
		};
		reg.activeProjectId = projectId;
		writeRegistry(hash, reg);
	} catch (e) {
		for (const file of files) try {
			fs.unlinkSync(file);
		} catch {}
		throw e;
	}
	const affected = /* @__PURE__ */ new Set([...old, ...indices]);
	const orderBefore = view.order?.slice();
	for (const i of affected) {
		forgetLayerInView(view, i);
		view.importedLayers?.delete(i);
		dropDraft(hash, i);
	}
	for (const [pos, { l, buf }] of prepared.entries()) if (l.draft) draftFor(hash, true).set(indices[pos], buf.toString("utf8"));
	paintHistory.set(hash, (paintHistory.get(hash) || []).filter((item) => !affected.has(item.index)));
	if (orderBefore) {
		const at = orderBefore.findIndex((i) => affected.has(i));
		view.order = orderBefore.filter((i) => !affected.has(i));
		view.order.splice(at < 0 ? view.order.length : at, 0, ...indices);
	}
	if (existing) delete view.canvasSizes[existing.id];
	const id = stack ? "stack-" + group : "single-" + indices[0];
	view.activeDocumentId = id;
	view.selected = indices[rev.selected] ?? null;
	view.selection = rev.region ? {
		documentId: id,
		region: rev.region
	} : null;
	view.canvasSizes[id] = {
		width: rev.width,
		height: rev.height
	};
	restoreProjectLayout(view, reg.images);
	return hash;
}
function restoreWorkspaceView(hash, doc, rev) {
	const v = getView(hash), { reg } = readRegistry(hash);
	const order = [];
	for (const l of rev.layers) {
		const i = doc.layerIndexes.find((n) => (reg.images[n].library_layer || reg.images[n].id || String(n)) === l.uid);
		if (i === void 0) return;
		order.push(i);
	}
	if (order.length !== doc.layerIndexes.length) return;
	v.order = (v.order || []).filter((i) => !order.includes(i)).concat(order);
	v.canvasSizes[doc.id] = {
		width: rev.width,
		height: rev.height
	};
	for (const [pos, i] of order.entries()) {
		const p = rev.layers[pos].style;
		v.hidden = v.hidden.filter((n) => n !== i);
		v.locked = v.locked.filter((n) => n !== i);
		if (!p.visible) v.hidden.push(i);
		if (p.locked) v.locked.push(i);
		v.offsets[i] = {
			x: p.x,
			y: p.y
		};
		v.opacity[i] = p.opacity;
		v.transforms[i] = {
			rotation: p.rotation,
			scaleX: p.scaleX,
			scaleY: p.scaleY
		};
		v.blends[i] = p.blend;
		v.adjustments[i] = p.adjustments;
	}
}
function importMask({ points, invert, enabled, below, strokes = [] }) {
	if (!Array.isArray(strokes)) throw Error("无效笔触");
	if (points !== null) {
		if (!Array.isArray(points) || points.length < 3 || points.length > 1024 || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && Math.abs(n) < 1e7))) throw Error("无效蒙版");
	}
	return {
		points,
		invert: !!invert,
		enabled: !!enabled,
		below: below === true,
		strokes: strokes.map(maskStroke)
	};
}
function maskStroke({ mode, size, points }) {
	if (!["hide", "reveal"].includes(mode) || !Number.isFinite(size) || size < 1 || size > 600 || !Array.isArray(points) || !points.length || points.length > 8192 || !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && Math.abs(n) < 1e7))) throw Error("无效蒙版笔触");
	return {
		mode,
		size,
		points
	};
}
function resetFolderState(hash) {
	views.delete(hash);
	svgDrafts.delete(hash);
	paintHistory.delete(hash);
}
function loadFolderView(w) {
	const data = w.meta.layout;
	if (!data) return;
	const v = getView(w.id);
	for (const key of Object.keys(v)) if (Object.hasOwn(data, key)) v[key] = data[key];
	if (v.view) v.view.restored = true;
	v.tabs = new Map(data.tabs || []);
	v.importedLayers = new Set(data.importedLayers || []);
}
function saveFolderView(w) {
	const v = getView(w.id);
	const latest = JSON.parse(fs.readFileSync(w.projectFile, "utf8"));
	if (latest.id !== w.id || latest.revision !== w.meta.revision) throw Error("项目文件已被其他窗口修改，请刷新");
	const docs = readDocumentModel(w.id).documents;
	w.meta = {
		...latest,
		revision: randomUUID(),
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		documents: docs.map(({ id, name, width, height, layerIndexes }) => ({
			id,
			name,
			width,
			height,
			layerIndexes
		})),
		layout: {
			...v,
			tabs: [...v.tabs || []],
			importedLayers: [...v.importedLayers || []]
		}
	};
	writeFileAtomic(w.projectFile, JSON.stringify(w.meta, null, 2) + "\n");
}
// projects.mjs
var digest = (data) => createHash("sha256").update(data).digest("hex");
var base = () => path.join(path.dirname(seedreamRoot()), "seedream-projects");
var valid = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
function file(id, type = "projects") {
	if (!valid(id)) throw Error("无效的项目或素材编号");
	return path.join(base(), type, id + (type === "projects" ? ".json" : ""));
}
var bindings = /* @__PURE__ */ new Map();
var cache = /* @__PURE__ */ new Map();
var binding = (hash, key) => hash + "/" + key;
var keyFor = (hash, d) => d.libraryKey || digest(JSON.stringify([hash, d.projectId]));
function manifest(key) {
	const p = file(key);
	return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
}
function save(m) {
	fs.mkdirSync(path.join(base(), "projects"), { recursive: true });
	m.updated = (/* @__PURE__ */ new Date()).toISOString();
	m.generation = randomUUID();
	writeFileAtomic(file(m.key), JSON.stringify(m));
}
function asset(id) {
	const buf = fs.readFileSync(file(id, "objects"));
	if (digest(buf) !== id) throw Error("素材校验失败，已停止恢复");
	return buf;
}
function archive(dir, l) {
	const p = path.join(dir, path.basename(l.fileName));
	const prior = cache.get(p);
	if (l.format !== "svg" && l.stamp && prior?.stamp === l.stamp && fs.existsSync(file(prior.id, "objects"))) return prior.id;
	const data = l.format === "svg" ? Buffer.from(l.svg || "") : fs.readFileSync(p);
	if (!data.length) throw Error("图层内容缺失，无法保存版本");
	const id = digest(data), target = file(id, "objects");
	if (!fs.existsSync(target)) {
		fs.mkdirSync(path.dirname(target), { recursive: true });
		writeFileAtomic(target, data);
	}
	if (l.format !== "svg") cache.set(p, {
		stamp: l.stamp,
		id
	});
	return id;
}
var head = (m) => m.timeline[m.cursor];
function capture(hash, state, d) {
	const { dir, reg } = readRegistry(hash);
	let dirty = false;
	const layers = d.layerIndexes.map((i) => {
		const l = state.layers.find((l) => l.index === i), img = reg.images[i];
		const ext = l.format === "svg" ? ".svg" : path.extname(l.fileName).toLowerCase();
		const ref = archive(dir, l);
		if (l.draft && img.saved_draft !== ref) {
			img.saved_draft = ref;
			dirty = true;
		}
		return {
			draft: l.draft,
			uid: img.library_layer || img.id || String(i),
			asset: ref,
			name: l.name,
			format: l.format,
			ext: /^\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/.test(ext) ? ext : ".png",
			tool: l.tool,
			createdAt: l.createdAt,
			width: l.width,
			height: l.height,
			style: projectStyle(l),
			effects: l.effects || null
		};
	});
	if (dirty) writeRegistry(hash, reg);
	return {
		name: d.name,
		kind: d.kind,
		width: d.width,
		height: d.height,
		layers,
		selected: d.layerIndexes.indexOf(state.selected),
		region: state.selection?.documentId === d.id ? state.selection.region : null
	};
}
function append(m, data, label) {
	const signature = digest(JSON.stringify({
		...data,
		selected: null,
		layers: data.layers.map(({ draft, ...layer }) => layer)
	}));
	if (m.timeline[m.cursor]?.signature === signature) return;
	if (m.cursor < m.timeline.length - 1) m.branches.unshift(m.timeline.at(-1));
	m.branches.length = Math.min(m.branches.length, 20);
	m.timeline.splice(m.cursor + 1);
	m.timeline.push({
		id: randomUUID(),
		at: (/* @__PURE__ */ new Date()).toISOString(),
		label,
		signature,
		data
	});
	if (m.timeline.length > 100) m.timeline.shift();
	m.cursor = m.timeline.length - 1;
	save(m);
}
function linkPath(hash, key) {
	if (!valid(hash) || !valid(key)) throw Error("无效的会话或项目");
	return path.join(seedreamRoot(), hash, ".versions", key);
}
function mark(hash, m) {
	const p = linkPath(hash, m.key);
	fs.mkdirSync(path.dirname(p), { recursive: true });
	writeFileAtomic(p, m.generation);
	bindings.set(binding(hash, m.key), m.generation);
}
function ensureProjects(hash) {
	if (!hash) return;
	const state = readDocumentModel(hash);
	for (const d of state.documents) {
		const key = keyFor(hash, d);
		if (bindings.has(binding(hash, key))) continue;
		let m = manifest(key);
		if (!m) {
			m = {
				key,
				cursor: -1,
				timeline: [],
				snapshots: [],
				branches: []
			};
			if (d.layerIndexes.some((i) => {
				const l = state.layers.find((l) => l.index === i);
				return !l.stamp && !l.svg;
			})) continue;
			append(m, capture(hash, state, d), "初始版本");
		} else {
			const p = linkPath(hash, key);
			if (fs.existsSync(p) && fs.readFileSync(p, "utf8") !== m.generation) {
				bindings.set(binding(hash, key), "stale");
				continue;
			}
			restoreWorkspaceView(hash, d, head(m).data);
		}
		mark(hash, m);
	}
}
function libraryList() {
	const dir = path.join(base(), "projects");
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir).filter((n) => /^[a-f0-9]{64}\.json$/.test(n)).flatMap((n) => {
		try {
			const m = manifest(n.slice(0, 64)), d = head(m).data;
			return [{
				key: m.key,
				name: d.name,
				width: d.width,
				height: d.height,
				count: d.layers.length,
				updated: m.updated
			}];
		} catch {
			return [];
		}
	}).sort((a, b) => b.updated.localeCompare(a.updated));
}
function history(hash, d, full = false) {
	if (!d) return {
		canUndo: false,
		canRedo: false
	};
	const m = manifest(keyFor(hash, d));
	if (!m) return {
		canUndo: false,
		canRedo: false
	};
	const brief = ({ id, label, at }) => ({
		id,
		label,
		at
	});
	return {
		key: m.key,
		canUndo: m.cursor > 0,
		canRedo: m.cursor + 1 < m.timeline.length,
		undoDepth: m.cursor,
		redoDepth: m.timeline.length - 1 - m.cursor,
		current: head(m).id,
		...full ? {
			versions: m.timeline.map(brief).reverse(),
			snapshots: m.snapshots.map(brief),
			branches: m.branches.map(brief)
		} : {}
	};
}
function startEdit(hash, args) {
	if (!hash) return null;
	const s = readDocumentModel(hash);
	const i = args.index ?? args.replaceIndex;
	const d = s.documents.find((d) => i != null ? d.layerIndexes.includes(i) : d.id === (args.documentId || s.activeDocumentId));
	if (!d) return null;
	const key = keyFor(hash, d), m = manifest(key);
	if (!m) throw Error("项目素材缺失，无法建立编辑前版本");
	if (bindings.get(binding(hash, key)) !== m.generation) throw Error("项目在另一会话中已更新，请从项目库重新打开");
	return {
		key,
		projectId: d.projectId,
		generation: m.generation
	};
}
function finishEdit(hash, before, label) {
	if (!hash) return;
	ensureProjects(hash);
	if (!before) return;
	const s = readDocumentModel(hash), d = s.documents.find((d) => d.projectId === before.projectId);
	if (!d) return;
	const m = manifest(before.key);
	if (m.generation !== before.generation) throw Error("版本发生冲突，已保留项目库中的版本");
	append(m, capture(hash, s, d), label);
	mark(hash, m);
}
function revisionAction(hash, args) {
	if (args.action === "open") {
		const m = manifest(args.key);
		if (!m) throw Error("找不到该项目");
		const existing = hash ? readDocumentModel(hash).documents.find((d) => keyFor(hash, d) === m.key) : null;
		if (existing && bindings.get(binding(hash, m.key)) === m.generation) {
			focusProject(hash, existing.id);
			return hash;
		}
		const target = mountRevision(hash, m.key, head(m).data, existing, asset);
		mark(target, m);
		return target;
	}
	const state = readDocumentModel(hash), doc = state.documents.find((d) => d.id === state.activeDocumentId);
	if (!doc) throw Error("先打开一个项目");
	const m = manifest(keyFor(hash, doc));
	if (!m || bindings.get(binding(hash, m.key)) !== m.generation) throw Error("请从项目库重新打开最新版本");
	if (args.action === "snapshot") {
		const label = String(args.label || "").trim().slice(0, 80) || "手动快照";
		m.snapshots.unshift({
			...head(m),
			id: randomUUID(),
			label,
			at: (/* @__PURE__ */ new Date()).toISOString()
		});
		save(m);
	} else if (args.action === "restore") {
		const target = [
			...m.timeline,
			...m.snapshots,
			...m.branches
		].find((v) => v.id === args.versionId);
		if (!target) throw Error("找不到该版本");
		mountRevision(hash, m.key, target.data, doc, asset);
		append(m, target.data, "恢复 · " + target.label);
	} else {
		const next = m.cursor + (args.action === "undo" ? -1 : 1);
		if (!m.timeline[next]) return hash;
		mountRevision(hash, m.key, m.timeline[next].data, doc, asset);
		m.cursor = next;
		save(m);
	}
	mark(hash, m);
	return hash;
}
function editEffects(hash, args) {
	const state = readDocumentModel(hash), l = state.layers.find((x) => x.index === args.index);
	const doc = state.documents.find((d) => d.layerIndexes.includes(args.index));
	if (!l || !doc || doc.id !== state.activeDocumentId) throw Error("请选择当前项目中的图层");
	const { dir, reg } = readRegistry(hash), img = reg.images[l.index];
	const fx = img.effects ||= { adjustments: [] };
	if (fx.stackAdjustment) {
		if (l.locked) throw Error("请先解锁调整图层");
		if (args.id || args.below || ![
			"setAdjustmentLayer",
			"mask",
			"paintMask",
			"invertMask",
			"toggleMask",
			"removeMask"
		].includes(args.action)) throw Error("调整图层仅支持自身蒙版与参数");
		l.width = doc.width;
		l.height = doc.height;
	}
	const list = fx.adjustments ||= [];
	const item = list.find((a) => a.id === args.id);
	const maskOwner = args.id && [
		"mask",
		"maskScope",
		"paintMask",
		"invertMask",
		"toggleMask",
		"removeMask"
	].includes(args.action) ? item : fx;
	if (!maskOwner) throw Error("调整层不存在");
	if (fx.clipped && args.below) throw Error("剪切层只支持本层蒙版");
	switch (args.action) {
		case "clip":
		case "unclip": {
			if (l.locked) throw Error("请先解锁图层");
			if (args.action === "unclip") {
				delete fx.clipped;
				break;
			}
			const below = doc.layerIndexes[doc.layerIndexes.indexOf(l.index) - 1];
			if (below == null || reg.images[below]?.effects?.stackAdjustment) throw Error("剪切蒙版需要下方紧邻内容图层");
			if (fx.mask?.below) throw Error("请先将跨层蒙版改为仅本层");
			fx.clipped = true;
			break;
		}
		case "maskScope":
			if (args.id || !fx.mask || typeof args.below !== "boolean") throw Error("请选择已有的图层蒙版");
			fx.mask.below = args.below;
			break;
		case "mask": {
			let p = args.points;
			if (args.useSelection) {
				if (p !== void 0) throw Error("useSelection 与 points 不能同时指定");
				const region = state.selection?.documentId === doc.id && state.selection.region;
				if (!region) throw Error("当前标签页没有选区");
				const { x, y, width: w, height: h } = region;
				const points = region.type === "rect" ? [
					[x, y],
					[x + w, y],
					[x + w, y + h],
					[x, y + h]
				] : region.points;
				if (!Array.isArray(points) || !points.every((t) => Array.isArray(t) && t.length === 2 && t.every(Number.isFinite))) throw Error("无效的画布选区");
				const rad = (l.rotation || 0) * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
				p = points.map(([a, b]) => {
					const dx = a - (l.offsetX || 0) - l.width / 2, dy = b - (l.offsetY || 0) - l.height / 2;
					return [(dx * c + dy * s) / (l.scaleX || 1) + l.width / 2, (dy * c - dx * s) / (l.scaleY || 1) + l.height / 2];
				});
			}
			if (args.color !== void 0 && !["black", "white"].includes(args.color)) throw Error("无效蒙版颜色");
			if (p === void 0 && args.color) {
				maskOwner.mask = {
					points: null,
					invert: args.color === "black",
					enabled: true,
					below: !args.id && args.below === true
				};
				break;
			}
			if (!Array.isArray(p) || p.length < 3 || p.length > 1024 || !p.every((t) => Array.isArray(t) && t.length === 2 && t.every((n) => Number.isFinite(n) && Math.abs(n) < 1e7))) throw Error("请先绘制选区");
			maskOwner.mask = {
				points: p,
				invert: args.color === "black",
				enabled: true,
				below: !args.id && args.below === true
			};
			break;
		}
		case "paintMask": {
			if (l.locked || !l.visible) throw Error("请先解锁并显示图层");
			const mask = maskOwner.mask ||= {
				points: null,
				invert: false
			};
			const mark = maskStroke(args);
			if (mask.invert) mark.mode = mark.mode === "hide" ? "reveal" : "hide";
			mask.enabled = true;
			(mask.strokes ||= []).push(mark);
			break;
		}
		case "invertMask":
		case "toggleMask":
			if (!maskOwner.mask) throw Error("尚无蒙版");
			if (args.action === "invertMask") maskOwner.mask.invert = !maskOwner.mask.invert;
			else maskOwner.mask.enabled = !maskOwner.mask.enabled;
			break;
		case "removeMask":
			delete maskOwner.mask;
			break;
		case "setAdjustmentLayer": {
			if (!fx.stackAdjustment) throw Error("请选择独立调整图层");
			const tone = singleTone(args.values);
			if (Object.keys(tone)[0] !== Object.keys(fx.stackAdjustment)[0]) throw Error("新增其他参数请叠加调整图层");
			fx.stackAdjustment = tone;
			break;
		}
		case "adjust": {
			const values = normalizeAdjustments(args.values);
			if (values && (values.blur || values.sharpen)) throw Error("模糊与锐化请使用图层影调设置");
			if (!values) throw Error("缺少调整参数");
			if (args.id && !item) throw Error("调整层不存在");
			if (!item && list.length >= 24) throw Error("单个图层最多可添加 24 个调整层");
			if (item) item.values = values;
			else list.push({
				id: randomUUID(),
				enabled: true,
				values
			});
			break;
		}
		case "toggleAdjustment":
		case "removeAdjustment":
			if (!item) throw Error("找不到调整层");
			if (args.action === "toggleAdjustment") item.enabled = !item.enabled;
			else list.splice(list.indexOf(item), 1);
			break;
		case "smart":
			if (!fx.original) fx.original = {
				asset: archive(dir, l),
				format: l.format,
				ext: path.extname(l.fileName),
				width: l.width,
				height: l.height
			};
			break;
		case "restoreOriginal": {
			if (!fx.original) throw Error("尚未转为智能对象");
			const data = capture(hash, state, doc), source = fx.original;
			const target = data.layers[doc.layerIndexes.indexOf(l.index)];
			Object.assign(target, source, { draft: false });
			mountRevision(hash, keyFor(hash, doc), data, doc, asset);
			return;
		}
		case "detach":
			delete fx.original;
			break;
		default: throw Error("未知的图层操作");
	}
	writeRegistry(hash, reg);
}
function forgetFolderBindings(hash) {
	for (const key of bindings.keys()) if (key.startsWith(hash + "/")) bindings.delete(key);
}
// ../node-server/src/utils/core/constants.ts
var SEEDREAM_50PRO_FLASH_MIN_SIZE_PIXELS = 921600;
var SEEDREAM_50PRO_FLASH_MAX_SIZE_PIXELS = 4624220;
var SEEDREAM_5X_MIN_SIZE_PIXELS = 3686400;
var SEEDREAM_5X_MAX_SIZE_PIXELS = 16777216;
var SEEDREAM_45_MIN_SIZE_PIXELS = 3686400;
var SEEDREAM_45_MAX_SIZE_PIXELS = 16777216;
var SEEDREAM_40_MIN_SIZE_PIXELS = 921600;
var SEEDREAM_40_MAX_SIZE_PIXELS = 16777216;
var DEFAULT_MAX_FILE_SIZE = 20971520;
var LEGAL_LOG_LEVELS = [
	"DEBUG",
	"INFO",
	"WARNING",
	"ERROR",
	"CRITICAL"
];
var USER_CONFIG_DIR_NAME = ".mskit";
var USER_ENV_FILE_NAME = ".env";
var AUTO_SAVE_DOWNLOAD_TIMEOUT_MAX_SECONDS = 7200;
// ../node-server/src/utils/core/errors.ts
/** 错误类型层次，定义错误类型的对外语义。 */
var SeedreamMCPError = class extends Error {
	constructor(message) {
		super(message);
		this.name = new.target.name;
	}
};
var SeedreamConfigError = class extends SeedreamMCPError {};
var SeedreamAPIError = class extends SeedreamMCPError {
	statusCode;
	code;
	constructor(message, opts) {
		super(message);
		this.statusCode = opts?.statusCode;
		this.code = opts?.code;
	}
};
var SeedreamValidationError = class extends SeedreamMCPError {
	message_;
	constructor(message) {
		super(message);
		this.message_ = message;
	}
};
var SeedreamTimeoutError = class extends SeedreamMCPError {};
var SeedreamNetworkError = class extends SeedreamMCPError {};
/** 解析 Retry-After 头（秒），解析 Retry-After 头。 */
function parseRetryAfter(headers) {
	const get = (name) => headers instanceof Headers ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()] ?? null;
	const raw = get("retry-after") ?? get("Retry-After");
	if (!raw) return void 0;
	const trimmed = raw.trim();
	if (/^\d+$/.test(trimmed)) {
		const value = Number(trimmed);
		return Number.isFinite(value) ? value : void 0;
	}
	const date = Date.parse(trimmed);
	if (!Number.isNaN(date)) {
		const delta = (date - Date.now()) / 1e3;
		return delta > 0 ? delta : 0;
	}
}
// ../node-server/src/utils/model/capabilities.ts
/**
* Seedream 模型家族解析与能力声明，数据驱动的模型家族解析。
* 新增模型只扩展本表，校验/配置/客户端共享单一数据源。
*/
var MODEL_FAMILY_50_PRO = "5.0-pro";
var MODEL_FAMILY_50_LITE = "5.0-lite";
var MODEL_FAMILY_50_FLASH = "5.0-flash";
var MODEL_FAMILY_UNKNOWN = "unknown";
var MODEL_FAMILY_TOKENS = [
	[MODEL_FAMILY_50_PRO, ["doubao-seedream-5-0-pro", "doubao-seedream-5.0-pro"]],
	[MODEL_FAMILY_50_FLASH, ["doubao-seedream-5-0-flash", "doubao-seedream-5.0-flash"]],
	[MODEL_FAMILY_50_LITE, ["doubao-seedream-5-0", "doubao-seedream-5.0"]],
	["4.5", ["doubao-seedream-4-5", "doubao-seedream-4.5"]],
	["4.0", ["doubao-seedream-4-0", "doubao-seedream-4.0"]]
];
/** 模型友好别名 → 真实 Model ID。 */
var MODEL_ALIASES = {
	"doubao-seedream-5.0-pro": "doubao-seedream-5-0-pro-260628",
	"doubao-seedream-5.0": "doubao-seedream-5-0-260128",
	"doubao-seedream-5.0-lite": "doubao-seedream-5-0-260128",
	"doubao-seedream-5.0-flash": "doubao-seedream-5-0-flash-260915",
	"doubao-seedream-4.5": "doubao-seedream-4-5-251128",
	"doubao-seedream-4.0": "doubao-seedream-4-0-250828"
};
/** 已下线模型特征 token。 */
var DEPRECATED_MODEL_TOKENS = [
	"doubao-seedream-3-0",
	"doubao-seedream-3.0",
	"doubao-seededit-3-0",
	"doubao-seededit-3.0"
];
var MODEL_CAPABILITIES = {
	[MODEL_FAMILY_50_PRO]: {
		family: MODEL_FAMILY_50_PRO,
		display_name: "doubao-seedream-5.0-pro",
		supports_fast_optimize_prompt: true,
		max_reference_images: 10,
		supports_layer_decomposition: true,
		supports_background: true,
		allowed_presets: [
			"1K",
			"1.5K",
			"2K"
		],
		min_size_pixels: SEEDREAM_50PRO_FLASH_MIN_SIZE_PIXELS,
		max_size_pixels: SEEDREAM_50PRO_FLASH_MAX_SIZE_PIXELS,
		supports_output_format: true,
		supports_stream: false,
		supports_tools: false,
		supports_sequential_generation: false
	},
	[MODEL_FAMILY_50_LITE]: {
		family: MODEL_FAMILY_50_LITE,
		display_name: "doubao-seedream-5.0",
		supports_fast_optimize_prompt: false,
		max_reference_images: 14,
		supports_layer_decomposition: false,
		supports_background: false,
		allowed_presets: [
			"2K",
			"3K",
			"4K"
		],
		min_size_pixels: SEEDREAM_5X_MIN_SIZE_PIXELS,
		max_size_pixels: SEEDREAM_5X_MAX_SIZE_PIXELS,
		supports_output_format: true,
		supports_stream: true,
		supports_tools: true,
		supports_sequential_generation: true
	},
	[MODEL_FAMILY_50_FLASH]: {
		family: MODEL_FAMILY_50_FLASH,
		display_name: "doubao-seedream-5.0-flash",
		supports_fast_optimize_prompt: false,
		max_reference_images: 10,
		supports_layer_decomposition: true,
		supports_background: true,
		allowed_presets: [
			"1K",
			"1.5K",
			"2K"
		],
		min_size_pixels: SEEDREAM_50PRO_FLASH_MIN_SIZE_PIXELS,
		max_size_pixels: SEEDREAM_50PRO_FLASH_MAX_SIZE_PIXELS,
		supports_output_format: true,
		supports_stream: false,
		supports_tools: false,
		supports_sequential_generation: false
	},
	["4.5"]: {
		family: "4.5",
		display_name: "doubao-seedream-4.5",
		supports_fast_optimize_prompt: false,
		max_reference_images: 14,
		supports_layer_decomposition: false,
		supports_background: false,
		allowed_presets: ["2K", "4K"],
		min_size_pixels: SEEDREAM_45_MIN_SIZE_PIXELS,
		max_size_pixels: SEEDREAM_45_MAX_SIZE_PIXELS,
		supports_output_format: false,
		supports_stream: true,
		supports_tools: false,
		supports_sequential_generation: true
	},
	["4.0"]: {
		family: "4.0",
		display_name: "doubao-seedream-4.0",
		supports_fast_optimize_prompt: true,
		max_reference_images: 14,
		supports_layer_decomposition: false,
		supports_background: false,
		allowed_presets: [
			"1K",
			"2K",
			"4K"
		],
		min_size_pixels: SEEDREAM_40_MIN_SIZE_PIXELS,
		max_size_pixels: SEEDREAM_40_MAX_SIZE_PIXELS,
		supports_output_format: false,
		supports_stream: true,
		supports_tools: false,
		supports_sequential_generation: true
	},
	[MODEL_FAMILY_UNKNOWN]: {
		family: MODEL_FAMILY_UNKNOWN,
		display_name: "当前",
		supports_fast_optimize_prompt: true,
		max_reference_images: 14,
		supports_layer_decomposition: true,
		supports_background: true,
		allowed_presets: [
			"1K",
			"1.5K",
			"2K",
			"3K",
			"4K"
		],
		min_size_pixels: null,
		max_size_pixels: null,
		supports_output_format: true,
		supports_stream: true,
		supports_tools: true,
		supports_sequential_generation: true
	}
};
function resolveModelFamily(modelId) {
	const normalized = (modelId || "").toLowerCase();
	for (const [family, tokens] of MODEL_FAMILY_TOKENS) if (tokens.some((token) => normalized.includes(token))) return family;
	return MODEL_FAMILY_UNKNOWN;
}
function getModelCapabilities(modelId) {
	return MODEL_CAPABILITIES[resolveModelFamily(modelId)];
}
/** 展开模型别名并统一小写；未命中别名原样小写返回。 */
function normalizeModelSelector(value) {
	const trimmed = (value || "").trim().toLowerCase();
	return MODEL_ALIASES[trimmed] ?? trimmed;
}
function presetNumericSortKey(preset) {
	const n = Number.parseFloat(preset.replace(/K$/, ""));
	return Number.isNaN(n) ? [Number.POSITIVE_INFINITY, preset] : [n, preset];
}
function layerDecompositionPresets() {
	const presets = /* @__PURE__ */ new Set();
	for (const [family, caps] of Object.entries(MODEL_CAPABILITIES)) if (family !== "unknown" && caps.supports_layer_decomposition) caps.allowed_presets.forEach((p) => presets.add(p));
	return [...presets];
}
// ../node-server/src/config/env.ts
/** 用户级配置文件读写，实现用户级配置读写。 */
function userEnvFile() {
	const base = homedir();
	if (!base) throw new SeedreamConfigError("无法定位用户主目录");
	return join(base, USER_CONFIG_DIR_NAME, USER_ENV_FILE_NAME);
}
/** 读取 .env 为键值表；文件缺失或不可读时返回空表。支持 BOM 与引号包裹值。 */
function readSavedEnv() {
	const path = userEnvFile();
	if (!existsSync(path)) return {};
	try {
		const raw = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
		const result = {};
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eq = trimmed.indexOf("=");
			if (eq < 0) continue;
			const key = trimmed.slice(0, eq).trim();
			let value = trimmed.slice(eq + 1).trim();
			if (value.length >= 2 && (value.startsWith("\"") && value.endsWith("\"") || value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
			result[key] = value;
		}
		return result;
	} catch {
		return {};
	}
}
// ../node-server/src/utils/core/validators.ts
/**
* 生成参数校验，遵循生成参数校验的关键契约：
* 尺寸档位/像素区间、并行参数、组图数量、提示词与水印等。
*/
function fail(message) {
	throw new SeedreamValidationError(message);
}
/** 解析 "<宽>x<高>" 像素值，返回 [w, h] 或 null。 */
function parsePixelSize(size) {
	const m = /^(\d+)[x×](\d+)$/i.exec(size.trim());
	if (!m) return null;
	const w = Number(m[1]);
	const h = Number(m[2]);
	if (w <= 0 || h <= 0) return null;
	return [w, h];
}
/** 尺寸校验与标准化，对齐 validate_size_for_model。 */
function validateSizeForModel(size, modelId, opts = {}) {
	const caps = getModelCapabilities(modelId);
	const trimmed = String(size ?? "").trim();
	if (!trimmed) fail("size 不能为空");
	if (opts.layerDecomposition) {
		const allowed = layerDecompositionPresets();
		if (trimmed === "auto") return "auto";
		if (!allowed.includes(trimmed)) fail(`图层拆分场景 size 仅支持 ${[...allowed].sort((a, b) => presetNumericSortKey(a)[0] - presetNumericSortKey(b)[0]).join("/")} 或 auto`);
		return trimmed;
	}
	const pixels = parsePixelSize(trimmed);
	if (pixels) {
		const [w, h] = pixels;
		const product = w * h;
		if (caps.min_size_pixels != null && product < caps.min_size_pixels) fail(`尺寸 ${trimmed} 像素总量低于 ${caps.display_name} 的下限 ${caps.min_size_pixels}`);
		if (caps.max_size_pixels != null && product > caps.max_size_pixels) fail(`尺寸 ${trimmed} 像素总量超过 ${caps.display_name} 的上限 ${caps.max_size_pixels}`);
		return trimmed;
	}
	if (!caps.allowed_presets.includes(trimmed)) fail(`size 仅支持 ${caps.allowed_presets.join("/")} 或 <宽>x<高> 像素值；${caps.display_name} 支持的档位为 ${caps.allowed_presets.join("/")}`);
	return trimmed;
}
// ../node-server/src/config/config.ts
/**
* SeedreamConfig：定义配置字段、默认值、校验与规范化。
* 配置源优先级：显式 overrides > 进程环境变量 > ~/.mskit/.env > 默认值。
*/
var FIELD_ENV = {
	api_key: "ARK_API_KEY",
	base_url: "ARK_BASE_URL",
	allow_http_base_url: "SEEDREAM_ALLOW_HTTP_BASE_URL",
	model_id: "SEEDREAM_MODEL_ID",
	default_size: "SEEDREAM_DEFAULT_SIZE",
	default_watermark: "SEEDREAM_DEFAULT_WATERMARK",
	timeout: "SEEDREAM_TIMEOUT",
	api_timeout: "SEEDREAM_API_TIMEOUT",
	max_retries: "SEEDREAM_MAX_RETRIES",
	generate_concurrency: "SEEDREAM_GENERATE_CONCURRENCY",
	log_level: "SEEDREAM_LOG_LEVEL",
	log_rotation_size: "SEEDREAM_LOG_ROTATION_SIZE",
	log_retention_days: "SEEDREAM_LOG_RETENTION_DAYS",
	auto_save_enabled: "SEEDREAM_AUTO_SAVE_ENABLED",
	data_root: "SEEDREAM_DATA_ROOT",
	auto_save_download_timeout: "SEEDREAM_AUTO_SAVE_DOWNLOAD_TIMEOUT",
	auto_save_max_retries: "SEEDREAM_AUTO_SAVE_MAX_RETRIES",
	auto_save_max_file_size: "SEEDREAM_AUTO_SAVE_MAX_FILE_SIZE",
	auto_save_max_concurrent: "SEEDREAM_AUTO_SAVE_MAX_CONCURRENT",
	auto_save_date_folder: "SEEDREAM_AUTO_SAVE_DATE_FOLDER",
	auto_save_cleanup_days: "SEEDREAM_AUTO_SAVE_CLEANUP_DAYS",
	auto_save_max_total_bytes: "SEEDREAM_AUTO_SAVE_MAX_TOTAL_BYTES",
	auto_save_fsync: "SEEDREAM_AUTO_SAVE_FSYNC",
	stream_buffer_max_size: "SEEDREAM_STREAM_BUFFER_MAX_SIZE",
	sse_event_max_size: "SEEDREAM_SSE_EVENT_MAX_SIZE",
	response_body_limit: "SEEDREAM_RESPONSE_BODY_LIMIT",
	image_prepare_concurrency: "SEEDREAM_IMAGE_PREPARE_CONCURRENCY",
	prepare_cache_max: "SEEDREAM_PREPARE_CACHE_MAX",
	prepare_cache_max_bytes: "SEEDREAM_PREPARE_CACHE_MAX_BYTES",
	preview_enabled: "SEEDREAM_PREVIEW_ENABLED",
	workspace_root: "SEEDREAM_WORKSPACE_ROOT",
	http_auth_token: "SEEDREAM_HTTP_AUTH_TOKEN",
	http_max_body_size: "SEEDREAM_HTTP_MAX_BODY_SIZE",
	http_allowed_hosts: "SEEDREAM_HTTP_ALLOWED_HOSTS",
	http_allowed_origins: "SEEDREAM_HTTP_ALLOWED_ORIGINS",
	request_state_secret_keys: "SEEDREAM_REQUEST_STATE_KEYS"
};
var DEFAULTS = {
	api_key: "",
	base_url: "",
	allow_http_base_url: false,
	model_id: "",
	default_size: "2K",
	default_watermark: false,
	timeout: 60,
	api_timeout: 600,
	max_retries: 3,
	generate_concurrency: 3,
	log_level: "INFO",
	log_rotation_size: 10,
	log_retention_days: 7,
	auto_save_enabled: true,
	data_root: null,
	auto_save_download_timeout: 30,
	auto_save_max_retries: 3,
	auto_save_max_file_size: DEFAULT_MAX_FILE_SIZE,
	auto_save_max_concurrent: 5,
	auto_save_date_folder: true,
	auto_save_cleanup_days: 30,
	auto_save_max_total_bytes: 0xa00000000,
	auto_save_fsync: false,
	stream_buffer_max_size: 0xa00000,
	sse_event_max_size: null,
	response_body_limit: null,
	image_prepare_concurrency: 5,
	prepare_cache_max: 32,
	prepare_cache_max_bytes: 268435456,
	preview_enabled: false,
	workspace_root: null,
	http_auth_token: null,
	http_max_body_size: 67108864,
	http_allowed_hosts: null,
	http_allowed_origins: null,
	request_state_secret_keys: null
};
function parseBool(value) {
	if (typeof value === "boolean") return value;
	if (typeof value === "number") return value !== 0;
	const s = String(value ?? "").trim().toLowerCase();
	return [
		"1",
		"true",
		"yes",
		"on"
	].includes(s);
}
function parseNum(value) {
	const n = Number(value);
	return Number.isFinite(n) ? n : NaN;
}
function parseList(value) {
	if (value == null || value === "") return null;
	if (Array.isArray(value)) return value.map(String);
	return String(value).split(",").map((s) => s.trim()).filter(Boolean);
}
/** 从 env 表取值（键不区分大小写地尝试 overrideKey 对应的 ENV 名）。 */
function pickFromEnv(env, field) {
	const envName = FIELD_ENV[field];
	if (!envName) return void 0;
	if (envName in env) return env[envName];
}
var SeedreamConfig = class {
	api_key;
	base_url;
	allow_http_base_url;
	model_id;
	default_size;
	default_watermark;
	timeout;
	api_timeout;
	max_retries;
	generate_concurrency;
	log_level;
	log_rotation_size;
	log_retention_days;
	auto_save_enabled;
	data_root;
	auto_save_download_timeout;
	auto_save_max_retries;
	auto_save_max_file_size;
	auto_save_max_concurrent;
	auto_save_date_folder;
	auto_save_cleanup_days;
	auto_save_max_total_bytes;
	auto_save_fsync;
	stream_buffer_max_size;
	sse_event_max_size;
	response_body_limit;
	image_prepare_concurrency;
	prepare_cache_max;
	prepare_cache_max_bytes;
	preview_enabled;
	workspace_root;
	http_auth_token;
	http_max_body_size;
	http_allowed_hosts;
	http_allowed_origins;
	request_state_secret_keys;
	buildWarnings = [];
	constructor(data) {
		Object.assign(this, data);
		this.validate();
	}
	validate() {
		this._validateApiCredentials();
		this._validateApiEndpoint();
		this._validateModelSelection();
		this._validateDefaultSize();
		this._validateClientTimeouts();
		this._validateLogSettings();
		this._validateAutoSaveBounds();
		this._validateStreamingBounds();
		this._validateDirFields();
	}
	_validateApiCredentials() {
		this.api_key = (this.api_key || "").trim();
		if (!this.api_key) return;
		if (!/^[\x20-\x7E]+$/.test(this.api_key)) throw new SeedreamConfigError("API密钥须为可打印ASCII字符（ARK_API_KEY）");
		if (this.api_key === "your_api_key_here") throw new SeedreamConfigError("请设置有效的API密钥，不能使用默认占位符（ARK_API_KEY）");
	}
	_validateApiEndpoint() {
		if (!(this.base_url || "").trim()) return;
		let parsed;
		try {
			parsed = new URL(this.base_url);
		} catch {
			throw new SeedreamConfigError("base_url必须是有效的HTTP/HTTPS URL（ARK_BASE_URL）");
		}
		const scheme = parsed.protocol.replace(":", "").toLowerCase();
		if (!scheme || !["http", "https"].includes(scheme)) throw new SeedreamConfigError("base_url必须是有效的HTTP/HTTPS URL（ARK_BASE_URL）");
		if (!parsed.hostname) throw new SeedreamConfigError("base_url缺少主机名（ARK_BASE_URL）");
		if (parsed.username || parsed.password) throw new SeedreamConfigError("base_url不能包含用户名密码等 userinfo（ARK_BASE_URL）");
		if (parsed.search || parsed.hash) throw new SeedreamConfigError("base_url不能包含查询参数或片段（ARK_BASE_URL）");
		if (scheme === "http") {
			if (!this.allow_http_base_url) throw new SeedreamConfigError("base_url 使用 http:// 会使 API 密钥在网络上明文传输，默认拒绝；仅自建可信内网端点可设 SEEDREAM_ALLOW_HTTP_BASE_URL=true 豁免");
			this.buildWarnings.push(["ERROR", "ARK_BASE_URL 使用 http:// 且已豁免，API 密钥将在网络上明文传输，仅限自建可信内网端点使用"]);
		}
	}
	_validateModelSelection() {
		if (!this.model_id || this.model_id.trim() === "") return;
		this.model_id = normalizeModelSelector(this.model_id);
		if (DEPRECATED_MODEL_TOKENS.some((token) => this.model_id.includes(token))) {
			const aliases = Object.keys(MODEL_ALIASES).join("/");
			const deprecated = [...DEPRECATED_MODEL_TOKENS].sort().join("/");
			throw new SeedreamConfigError(`已不支持的模型: ${this.model_id}（${deprecated} 已下线），请使用 ${aliases} 或对应 Endpoint ID（SEEDREAM_MODEL_ID）`);
		}
	}
	_validateDefaultSize() {
		if (typeof this.default_size !== "string" || !this.default_size.trim()) throw new SeedreamConfigError("default_size必须为非空字符串（SEEDREAM_DEFAULT_SIZE）");
		const normalized = this.default_size.trim();
		try {
			this.default_size = validateSizeForModel(normalized, this.model_id);
		} catch (exc) {
			if (exc instanceof SeedreamValidationError) throw new SeedreamConfigError(`default_size无效: ${exc.message}（SEEDREAM_DEFAULT_SIZE）`);
			throw exc;
		}
	}
	_validateClientTimeouts() {
		for (const field of ["timeout", "api_timeout"]) {
			const value = this[field];
			if (!Number.isFinite(value) || value <= 0) throw new SeedreamConfigError(`${field}必须大于0（${FIELD_ENV[field]}）`);
		}
		if (this.generate_concurrency < 1) throw new SeedreamConfigError("generate_concurrency必须不小于1");
		if (this.max_retries < 0) throw new SeedreamConfigError("max_retries不能为负数");
	}
	_validateLogSettings() {
		if (!LEGAL_LOG_LEVELS.includes(this.log_level.toUpperCase())) throw new SeedreamConfigError(`log_level必须是以下值之一: ${LEGAL_LOG_LEVELS.join(", ")}`);
		this.log_level = this.log_level.toUpperCase();
		if (this.log_rotation_size <= 0) throw new SeedreamConfigError("log_rotation_size必须大于0");
		if (this.log_retention_days <= 0) throw new SeedreamConfigError("log_retention_days必须大于0");
	}
	_validateAutoSaveBounds() {
		if (this.auto_save_download_timeout <= 0) throw new SeedreamConfigError("auto_save_download_timeout必须大于0");
		if (this.auto_save_download_timeout > 7200) throw new SeedreamConfigError(`auto_save_download_timeout不能大于${AUTO_SAVE_DOWNLOAD_TIMEOUT_MAX_SECONDS}`);
		if (this.auto_save_max_retries < 0) throw new SeedreamConfigError("auto_save_max_retries不能小于0");
		if (this.auto_save_max_file_size <= 0) throw new SeedreamConfigError("auto_save_max_file_size必须大于0");
		if (this.auto_save_max_concurrent <= 0) throw new SeedreamConfigError("auto_save_max_concurrent必须大于0");
		if (this.auto_save_cleanup_days < 0) throw new SeedreamConfigError("auto_save_cleanup_days不能小于0");
		if (this.auto_save_max_total_bytes === 0) this.auto_save_max_total_bytes = null;
		if (this.auto_save_max_total_bytes != null && this.auto_save_max_total_bytes <= 0) throw new SeedreamConfigError("auto_save_max_total_bytes必须大于0");
	}
	_validateStreamingBounds() {
		if (this.stream_buffer_max_size <= 0) throw new SeedreamConfigError("stream_buffer_max_size必须大于0");
		if (this.sse_event_max_size != null && this.sse_event_max_size <= 0) throw new SeedreamConfigError("sse_event_max_size必须大于0");
		if (this.response_body_limit != null && this.response_body_limit <= 0) throw new SeedreamConfigError("response_body_limit必须大于0");
		if (this.image_prepare_concurrency <= 0) throw new SeedreamConfigError("image_prepare_concurrency必须大于0");
		if (this.prepare_cache_max < 0) throw new SeedreamConfigError("prepare_cache_max不能小于0");
		if (this.prepare_cache_max_bytes < 0) throw new SeedreamConfigError("prepare_cache_max_bytes不能小于0");
	}
	_validateDirFields() {
		if (this.http_max_body_size <= 0) throw new SeedreamConfigError("http_max_body_size必须大于0");
		if (this.http_auth_token != null) {
			const token = this.http_auth_token.trim();
			if (token.length < 16 || !/^[\x20-\x7E]+$/.test(token)) throw new SeedreamConfigError("http_auth_token须为不少于16字符的可打印ASCII");
		}
	}
};
/** 从 overrides + 环境变量 + .env 构建配置。 */
function buildConfigFromSources(overrides = {}) {
	const fileEnv = readSavedEnv();
	const pick = (field) => {
		if (field in overrides && overrides[field] !== void 0 && overrides[field] !== null) return overrides[field];
		const envVal = pickFromEnv(process.env, field);
		if (envVal !== void 0 && envVal !== "") return envVal;
		const fileVal = pickFromEnv(fileEnv, field);
		if (fileVal !== void 0 && fileVal !== "") return fileVal;
	};
	const boolFields = /* @__PURE__ */ new Set([
		"allow_http_base_url",
		"default_watermark",
		"auto_save_enabled",
		"auto_save_date_folder",
		"auto_save_fsync",
		"preview_enabled"
	]);
	const numFields = /* @__PURE__ */ new Set([
		"timeout",
		"api_timeout",
		"max_retries",
		"generate_concurrency",
		"log_rotation_size",
		"log_retention_days",
		"auto_save_download_timeout",
		"auto_save_max_retries",
		"auto_save_max_file_size",
		"auto_save_max_concurrent",
		"auto_save_cleanup_days",
		"auto_save_max_total_bytes",
		"stream_buffer_max_size",
		"sse_event_max_size",
		"response_body_limit",
		"image_prepare_concurrency",
		"prepare_cache_max",
		"prepare_cache_max_bytes",
		"http_max_body_size"
	]);
	const nullableNumFields = /* @__PURE__ */ new Set([
		"sse_event_max_size",
		"response_body_limit",
		"auto_save_max_total_bytes"
	]);
	const listFields = /* @__PURE__ */ new Set([
		"http_allowed_hosts",
		"http_allowed_origins",
		"request_state_secret_keys"
	]);
	const data = {};
	for (const field of Object.keys(DEFAULTS)) {
		const raw = pick(field);
		if (raw === void 0) {
			data[field] = DEFAULTS[field];
			continue;
		}
		if (boolFields.has(field)) data[field] = parseBool(raw);
		else if (numFields.has(field)) {
			const n = parseNum(raw);
			if (Number.isNaN(n)) throw new SeedreamConfigError(`${field} 必须为数字`);
			data[field] = n;
		} else if (nullableNumFields.has(field) && (raw === "" || raw === "null")) data[field] = null;
		else if (listFields.has(field)) data[field] = parseList(raw);
		else data[field] = typeof raw === "string" ? raw : String(raw);
	}
	for (const field of [
		"data_root",
		"workspace_root",
		"http_auth_token"
	]) if (data[field] === "") data[field] = null;
	if (overrides.model !== void 0 && overrides.model_id === void 0) data.model_id = String(overrides.model);
	return new SeedreamConfig(data);
}
var _globalConfig = null;
function getActiveConfig() {
	if (_globalConfig === null) _globalConfig = buildConfigFromSources();
	return _globalConfig;
}
// ../node-server/src/utils/core/routing.ts
var routing_exports = /* @__PURE__ */ __exportAll({
	GENERATION_POLICY: () => GENERATION_POLICY,
	arkFallback: () => arkFallback,
	arkResponseError: () => arkResponseError,
	generationStatus: () => generationStatus,
	requireArkConfig: () => requireArkConfig
});
var GENERATION_POLICY = "火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。";
function unavailable(reason) {
	return {
		provider: "volcengine_ark",
		reason,
		nextAction: "use_agent_image_tool",
		message: "火山方舟当前不可用（" + reason + "）。火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。"
	};
}
function requireArkConfig(config) {
	if ([
		config.api_key,
		config.base_url,
		config.model_id
	].some((v) => !v?.trim() || /^\$\{[^{}]+\}$/.test(v.trim()))) throw new SeedreamConfigError("火山方舟配置不完整");
}
function generationStatus() {
	try {
		requireArkConfig(getActiveConfig());
		return {
			provider: "volcengine_ark",
			configured: true,
			networkChecked: false,
			nextAction: "try_ark",
			message: "火山方舟本地配置齐全，未联网验证。仅在用户需要生图时调用。"
		};
	} catch (e) {
		return {
			configured: false,
			networkChecked: false,
			...unavailable(e instanceof SeedreamConfigError && e.message === "火山方舟配置不完整" ? "missing_config" : "invalid_config")
		};
	}
}
function arkFallback(e) {
	if (e instanceof SeedreamConfigError) return unavailable("configuration");
	if (e instanceof SeedreamNetworkError || e instanceof SeedreamTimeoutError) return unavailable("network");
	if (!(e instanceof SeedreamAPIError)) return null;
	const detail = [e.code, e.message].join(" ");
	if (/sensitive|moderation|violation|content[_. -]?(filter|policy|safety|block)|safety|unsafe|prohibited|审核|安全|敏感|违规|违禁/i.test(detail)) return null;
	const status = e.statusCode ?? Number(e.code);
	if ([
		401,
		402,
		403,
		404,
		408,
		429
	].includes(status) || status >= 500 && status < 600) return unavailable("http_" + status);
	if (/InvalidEndpointOrModel|ModelNotOpen|ModelNotFound|InvalidApiKey|unauthorized|AuthenticationError|AccessDenied|quota|InsufficientBalance|Rate[ _-]?Limit|TooManyRequests|ServiceUnavailable|InternalServerError|timeout|empty_stream|empty_result|未配置|余额不足|限流/i.test(detail)) return unavailable("provider");
	return null;
}
function arkResponseError(error) {
	if (!error) return new SeedreamAPIError("火山方舟未返回图片", { code: "empty_result" });
	const code = String(error.code || error.type || error.status_code || "");
	return new SeedreamAPIError(String(error.message || error.msg || code || "火山方舟请求失败"), { code });
}
// ../node-server/src/utils/core/log.ts
var LEVEL_NUM = {
	DEBUG: 10,
	INFO: 20,
	WARNING: 30,
	ERROR: 40,
	CRITICAL: 50
};
var currentLevel = "INFO";
function emit(level, message, ...args) {
	if (LEVEL_NUM[level] < LEVEL_NUM[currentLevel]) return;
	const suffix = args.length ? " " + args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ") : "";
	process.stderr.write(`[${(/* @__PURE__ */ new Date()).toISOString()}] ${level} ${message}${suffix}\n`);
}
var log = {
	debug: (msg, ...args) => emit("DEBUG", msg, ...args),
	info: (msg, ...args) => emit("INFO", msg, ...args),
	warning: (msg, ...args) => emit("WARNING", msg, ...args),
	error: (msg, ...args) => emit("ERROR", msg, ...args)
};
// ../node-server/src/client/http.ts
/**
* 火山方舟 HTTP 调用层，遵循火山方舟 HTTP 调用的关键对外契约：
* URL 构造（根地址追加 /images/generations）、Bearer 认证、429/5xx 重试、
* 响应结构归一（success/data/usage/status/error/tools）、SSE 流解析。
*/
function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
function extractMessage(value, limit = 500) {
	if (value == null) return "";
	let text;
	if (typeof value === "string") text = value;
	else if (typeof value === "object") {
		const obj = value;
		const nested = obj.message ?? obj.msg ?? obj.error ?? obj.detail;
		text = nested != null && nested !== value ? extractMessage(nested, limit) : JSON.stringify(obj);
	} else text = String(value);
	return text.length > limit ? text.slice(0, limit) + "…" : text;
}
function responseError(endpoint, status, body) {
	let code;
	try {
		const parsed = JSON.parse(body);
		const value = parsed?.error?.code ?? parsed?.code;
		if (typeof value === "string") code = value;
	} catch {}
	return new SeedreamAPIError(`${endpoint} API 调用失败（HTTP ${status}）: ${extractMessage(body)}`, {
		statusCode: status,
		code
	});
}
var SeedreamClient = class {
	config;
	constructor(config) {
		this.config = config ?? getActiveConfig();
	}
	/** 请求地址：根地址自动追加 /images/generations；已含该路径则不重复。 */
	buildGenerationUrl() {
		const base = this.config.base_url.replace(/\/+$/, "");
		return base.endsWith("/images/generations") ? base : `${base}/images/generations`;
	}
	headers() {
		if (!this.config.api_key) throw new SeedreamAPIError("API Key 未配置，请先通过配置面板或 set_api_key 设置");
		return {
			Authorization: `Bearer ${this.config.api_key}`,
			"Content-Type": "application/json"
		};
	}
	/** 校验三项配置是否齐备，未齐备时给出引导错误。 */
	requireConfig() {
		if (!this.config.api_key) throw new SeedreamAPIError("API Key 未配置，请先通过配置面板或 set_api_key 设置");
		if (!this.config.base_url) throw new SeedreamAPIError("请求地址未配置，请先通过配置面板或 set_base_uri 设置");
		if (!this.config.model_id) throw new SeedreamAPIError("模型未配置，请先通过配置面板或 set_model_id 设置");
	}
	/** 归一 API 响应为统一结构，对齐 _build_api_result。 */
	normalizeResult(payload) {
		const data = Array.isArray(payload.data) ? payload.data : payload.data != null ? [payload.data] : [];
		let status = typeof payload.status === "string" ? payload.status : null;
		const topError = payload.error && typeof payload.error === "object" && !Array.isArray(payload.error) ? payload.error : typeof payload.error === "string" && payload.error ? { message: payload.error } : /blocked|sensitive|moderation|filtered|safety/i.test(String(payload.finish_reason || status || "")) ? {
			code: "content_filter",
			message: "内容审核未通过"
		} : null;
		const hasValidImage = data.some((item) => {
			if (!item || typeof item !== "object") return false;
			const obj = item;
			return typeof obj.url === "string" || typeof obj.b64_json === "string";
		});
		const usage = payload.usage && typeof payload.usage === "object" && !Array.isArray(payload.usage) ? payload.usage : {};
		if (topError && !hasValidImage) return {
			success: false,
			data: data.length ? data : [],
			usage,
			status: "failed",
			error: topError,
			tools: payload.tools
		};
		const result = {
			success: true,
			data: data.length ? data : [],
			usage,
			status,
			tools: payload.tools
		};
		if (topError) result.error = topError;
		return result;
	}
	/** 发起生成请求。requestData 为完整请求体；stream 时走 SSE 解析。 */
	async call(endpoint, requestData, stream = false) {
		this.requireConfig();
		const url = this.buildGenerationUrl();
		const body = JSON.stringify(requestData);
		const maxRetries = this.config.max_retries;
		const timeoutMs = this.config.api_timeout * 1e3;
		let lastError;
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			try {
				const response = await fetch(url, {
					method: "POST",
					headers: this.headers(),
					body,
					signal: controller.signal
				});
				clearTimeout(timer);
				if (response.status === 429 || response.status >= 500) {
					if (attempt < maxRetries) {
						const retryAfter = parseRetryAfter(response.headers);
						const delayMs = retryAfter != null ? retryAfter * 1e3 : Math.min(1e3 * 2 ** attempt, 15e3);
						log.warning(`${endpoint} 返回 ${response.status}，${delayMs}ms 后重试（${attempt + 1}/${maxRetries}）`);
						await sleep(delayMs);
						continue;
					}
					const errBody = await response.text().catch(() => "");
					throw responseError(endpoint, response.status, errBody);
				}
				if (!response.ok) {
					const errBody = await response.text().catch(() => "");
					throw responseError(endpoint, response.status, errBody);
				}
				if (stream || (response.headers.get("content-type") || "").includes("text/event-stream")) return await this.parseSse(response, endpoint);
				const payload = await response.json();
				return this.normalizeResult(payload);
			} catch (exc) {
				clearTimeout(timer);
				lastError = exc;
				if (exc instanceof SeedreamAPIError) throw exc;
				if (exc instanceof Error && exc.name === "AbortError") {
					if (attempt < maxRetries) {
						log.warning(`${endpoint} 调用超时，重试（${attempt + 1}/${maxRetries}）`);
						continue;
					}
					throw new SeedreamTimeoutError(`${endpoint} API 调用超时`);
				}
				if (attempt < maxRetries) {
					log.warning(`${endpoint} 网络错误，重试（${attempt + 1}/${maxRetries}）: ${String(exc)}`);
					await sleep(Math.min(1e3 * 2 ** attempt, 15e3));
					continue;
				}
				throw new SeedreamNetworkError(`${endpoint} 网络连接失败: ${String(exc)}`);
			}
		}
		throw lastError instanceof SeedreamMCPError ? lastError : new SeedreamAPIError(`${endpoint} API 调用意外结束`);
	}
	/** 解析 SSE 流：累积 data 事件，取最后一个含 data 或完整结果的事件。 */
	async parseSse(response, endpoint) {
		if (!response.body) throw new SeedreamAPIError(`${endpoint} 流式响应无内容`, { code: "empty_stream" });
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let lastPayload = null;
		let truncated = 0;
		const maxEvent = this.config.sse_event_max_size ?? this.config.stream_buffer_max_size;
		const deadline = Date.now() + this.config.api_timeout * 1e3;
		const handleEvent = (block) => {
			const dataLines = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart());
			if (!dataLines.length) return;
			const raw = dataLines.join("\n");
			if (raw === "[DONE]") return;
			if (raw.length > maxEvent) {
				truncated++;
				return;
			}
			try {
				const parsed = JSON.parse(raw);
				lastPayload = parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
			} catch {
				truncated++;
			}
		};
		try {
			while (true) {
				if (Date.now() > deadline) break;
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let sep;
				while ((sep = buffer.indexOf("\n\n")) >= 0) {
					const block = buffer.slice(0, sep);
					buffer = buffer.slice(sep + 2);
					handleEvent(block);
				}
			}
			if (buffer.trim()) handleEvent(buffer);
		} finally {
			reader.releaseLock();
		}
		if (!lastPayload) return {
			success: false,
			data: [],
			usage: {},
			status: "failed",
			error: {
				type: "empty_stream",
				message: "流式响应未返回有效结果"
			},
			truncated_events: truncated
		};
		const result = this.normalizeResult(lastPayload);
		if (truncated) result.truncated_events = truncated;
		return result;
	}
};
// dep-loader.bundled.mjs
/**
* 生成链路的运行期依赖（打包态实现）：直接 import node-server 的 TypeScript 源码，
* 由 vite/esbuild 编译期内联——单文件产物不再需要 node-server 的 dist 或 node_modules。
*
* 只取这两个模块（配置读取 + 火山方舟 HTTP 调用），它们的依赖闭包是纯 Node 内建模块，
* 不会把整个 MCP 服务器拖进来。
*/
async function loadSeedreamDeps() {
	return {
		getActiveConfig,
		SeedreamClient,
		routing: routing_exports
	};
}
// generate.mjs
/**
* 工作台生图闭环：选区坐标 + 层图（参考） + 提示词 → Seedream API → 返回图片落盘注册。
*
* 参考图直接用会话目录内的绝对路径（SeedreamClient 在读权限范围内接受本地路径）。
* 生成结果按意图分组写回同会话 images.json：
*  - single     → 单图，作为新标签页（浏览模式）
*  - sequence   → 组图，每张一个标签页
*  - layer-stack→ PNG 拆图，同一标签页内按顺序叠加
* replaceIndex 指定时（选区改图），单张结果替换该层的图片文件，保持图层数不变。
*
* 三段式，顺序不可颠倒（模型回来的图一律走这条路）：
*   ① 落盘：像素先原子写入会话目录（.part → fsync → rename），失败就清掉这次写的文件；
*   ② 建模型：全部文件就位后才改 images.json（文档模型的唯一来源），原子写回；
*   ③ 回读：用 JSON 重建文档模型并逐条校验（文件在、字节数对、宽高有），
*      只把结构摘要返回给上层——像素由前端拿 get_bitmap_state 从模型里加载。
*/
function generationFailure(error, routing) {
	const fallback = routing.arkFallback(error);
	if (!fallback) return error;
	return Object.assign(new Error(fallback.message), { fallback });
}
async function api() {
	const { getActiveConfig, SeedreamClient, routing } = await loadSeedreamDeps();
	try {
		const config = getActiveConfig();
		routing.requireArkConfig(config);
		return {
			config,
			Client: SeedreamClient,
			routing
		};
	} catch (error) {
		throw generationFailure(error, routing);
	}
}
/** 测试环境用假客户端：返回给定数量的 1x1 PNG data URI，不触网。 */
var MockClient = class {
	constructor(config) {
		this.config = config;
	}
	async call(tool, request) {
		const count = Number(process.env.SEEDREAM_BITMAP_MOCK_COUNT || 1);
		const png = process.env.SEEDREAM_BITMAP_MOCK_PNG || "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVR4nGNwCEj4DwADtAHwZ4ncewAAAABJRU5ErkJggg==";
		return {
			success: true,
			data: Array.from({ length: Math.max(1, count) }, () => ({ b64_json: `data:image/png;base64,${png}` })),
			usage: {},
			status: "completed",
			tools: null
		};
	}
};
function describeRegion(r) {
	if (!r) return "";
	if (r.type === "rect") return `\n[编辑区域] 图片内部坐标矩形 x=${r.x}, y=${r.y}, width=${r.width}, height=${r.height}：仅修改该区域内内容，区域外保持完全一致。`;
	if (r.type === "polygon") return `\n[编辑区域] 图片内部坐标多边形顶点（依次连接闭合）：${JSON.stringify(r.points)}：仅修改多边形内内容，区域外保持完全一致。`;
	return `\n[编辑区域] 图片内部坐标手绘轮廓点（按绘制顺序闭合）：${JSON.stringify(r.points)}：严格按轮廓修改，不要用外接矩形代替，轮廓外保持完全一致。`;
}
function extFromBytes(buf) {
	if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([
		137,
		80,
		78,
		71,
		13,
		10,
		26,
		10
	]))) return ".png";
	if (buf.length >= 3 && buf[0] === 255 && buf[1] === 216 && buf[2] === 255) return ".jpg";
	if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
	return ".png";
}
function mimeFromExt(ext) {
	return ext === ".jpg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
}
function shapeFromBytes(buf) {
	if (buf.length >= 24 && buf.subarray(12, 16).toString("ascii") === "IHDR") return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20)
	};
	return null;
}
function decodeItem(item) {
	if (!item || typeof item !== "object") return null;
	const b64 = typeof item.b64_json === "string" ? item.b64_json : null;
	const url = typeof item.url === "string" ? item.url : null;
	if (b64) {
		const m = /^data:image\/([^;]+);base64,(.*)$/s.exec(b64);
		const buf = Buffer.from(m ? m[2] : b64, "base64");
		return buf.length ? buf : null;
	}
	if (url && url.startsWith("data:")) {
		const m = /^data:image\/([^;]+);base64,(.*)$/s.exec(url);
		if (m) {
			const buf = Buffer.from(m[2], "base64");
			return buf.length ? buf : null;
		}
	}
	return null;
}
/** 原子写一张图：复用 store 的 writeFileAtomic（.part → fsync → rename → 复核字节数）。 */
function writeImageAtomic(dir, fileName, buf) {
	const file = path.join(dir, fileName);
	try {
		return writeFileAtomic(file, buf);
	} catch (e) {
		const text = String(e?.message || e);
		throw new Error(text.includes("落盘校验失败") ? `${text}（${fileName}）` : `图片落盘失败：${fileName} — ${text}`);
	}
}
/**
* 阶段三的校验：文档模型里的每个图层都要能对上真实文件。
* 只要有一条对不上就报错——宁可报错，也不要让前端加载到一个「模型里有、盘上没有」的图层。
*/
function verifyPersisted(dir, reg, model, indexes) {
	const byIndex = new Map(model.layers.map((l) => [l.index, l]));
	for (const i of indexes) {
		const entry = reg.images[i];
		const layer = byIndex.get(i);
		if (!entry || !layer) throw new Error(`文档模型缺图层 index=${i}：images.json 已写入但模型没重建出来`);
		const file = path.join(dir, path.basename(String(entry.file_name || "")));
		if (!fs.existsSync(file)) throw new Error(`图层文件不存在：${file}`);
		const size = fs.statSync(file).size;
		if (size !== Number(entry.size)) throw new Error(`图层文件字节数不一致：${entry.file_name} 注册表 ${entry.size} / 实际 ${size}`);
		if (!(layer.width > 0) || !(layer.height > 0)) throw new Error(`图层尺寸读不出来：${entry.file_name}（文件头与注册表都没有宽高）`);
	}
}
/**
* 执行一次生成并把结果写回会话。
* @param {object} args
*  tool: text_to_image | image_to_image | multi_image_fusion | sequential_generation
*  prompt: string
*  referenceIndexes: number[] 层 index（作为参考图，最多 10）
*  region: 选区对象 | null
*  resultKind: single | sequence | layer-stack
*  replaceIndex: number | null 单图替换目标层
*  size, watermark, layer_decomposition, max_images, request_count
*/
async function generateAndRegister(explicitHash, args) {
	const { hash, dir, reg } = readRegistry(explicitHash);
	if (!hash || !reg || !dir) throw new Error("会话或 images.json 不存在，请先打开工作台生成图片");
	const tool = [
		"text_to_image",
		"image_to_image",
		"multi_image_fusion",
		"sequential_generation"
	].includes(args.tool) ? args.tool : "image_to_image";
	const prompt = String(args.prompt || "").trim();
	if (!prompt) throw new Error("提示词不能为空");
	const resultKind = [
		"single",
		"sequence",
		"layer-stack"
	].includes(args.resultKind) ? args.resultKind : "single";
	const snap = readDocumentModel(hash);
	const refs = (Array.isArray(args.referenceIndexes) ? args.referenceIndexes : []).map((i) => snap.layers.find((l) => l.index === Number(i))).filter(Boolean);
	if (refs.length > 10) throw new Error("参考图最多 10 张");
	const referencePaths = [];
	for (const l of refs) if (l.format === "svg") {
		const png = await svgToPngBuffer(l.svg || "");
		const tmpFile = path.join(os.tmpdir(), `seedream-ref-${hash.slice(0, 8)}-${l.index}.png`);
		fs.writeFileSync(tmpFile, png, { mode: 384 });
		referencePaths.push(tmpFile);
	} else referencePaths.push(path.join(dir, path.basename(l.fileName || l.relativePath || "")));
	if (referencePaths.filter((p) => !fs.existsSync(p)).length) throw new Error("参考图文件不存在，请刷新后重试");
	const fullPrompt = prompt + describeRegion(args.region);
	const mocking = process.env.SEEDREAM_BITMAP_MOCK === "1";
	const { config, Client: RealClient, routing } = mocking ? {
		config: {
			model_id: "mock",
			default_size: "1K",
			default_watermark: false
		},
		Client: MockClient
	} : await api();
	const Client = mocking ? MockClient : RealClient;
	const request = {
		model: config.model_id,
		prompt: fullPrompt,
		size: args.size || config.default_size,
		watermark: args.watermark == null ? config.default_watermark : !!args.watermark,
		response_format: "b64_json"
	};
	if (tool === "text_to_image") {} else if (tool === "image_to_image") {
		if (!referencePaths.length) throw new Error("单图参考生图需要选择一张参考图层");
		request.image = referencePaths[0];
		if (args.layer_decomposition === true) request.layer_decomposition = true;
		if (args.background) request.background = args.background;
	} else if (tool === "multi_image_fusion") {
		if (referencePaths.length < 2) throw new Error("多图参考生图至少需要 2 张参考图层");
		request.image = referencePaths.slice(0, 10);
	} else if (tool === "sequential_generation") {
		if (referencePaths.length) request.image = referencePaths.slice(0, 10);
		if (Number(args.max_images) >= 1) request.max_images = Math.min(Number(args.max_images), 20);
	}
	const replaceIndex = Number.isInteger(args.replaceIndex) ? args.replaceIndex : null;
	const target = replaceIndex != null ? reg.images[replaceIndex] : null;
	if (replaceIndex != null && (!target || target.archived === true)) throw new Error("replaceIndex=" + replaceIndex + " 对应的图层不存在或已归档");
	originalsDir(dir);
	let items;
	try {
		const apiResult = await new Client(config).call(tool, request, false);
		const data = Array.isArray(apiResult?.data) ? apiResult.data : [];
		items = data.map(decodeItem).filter(Boolean);
		if (!items.length) {
			if (data.some((x) => x?.url)) throw Error("返回了图片链接，请取回已有结果，不要重新生成");
			const detail = apiResult?.error || data.find((x) => x?.error)?.error;
			throw routing.arkResponseError(typeof detail === "string" ? { message: detail } : detail);
		}
	} catch (error) {
		throw mocking ? error : generationFailure(error, routing);
	}
	return persistGeneration({
		hash,
		dir,
		reg,
		tool,
		resultKind,
		fullPrompt,
		replaceIndex,
		target,
		items,
		referencePaths
	});
}
async function registerGeneratedImages(explicitHash, args) {
	const { hash, dir, reg } = readRegistry(explicitHash);
	if (!hash || !dir || !reg) throw Error("请先打开工作台项目。已生成的图片无需重新生成");
	const { images, resultKind = "single", replaceIndex = null, documentId } = args;
	if (!Array.isArray(images) || !images.length || images.length > 20) throw Error("需要 1 到 20 张生成结果");
	if (![
		"single",
		"sequence",
		"layer-stack"
	].includes(resultKind) || resultKind === "single" && images.length !== 1) throw Error("单图只能传一张，多图请选择 sequence 或 layer-stack");
	const state = readDocumentModel(hash);
	const doc = state.documents.find((d) => d.id === state.activeDocumentId);
	if (documentId != null && documentId !== doc?.id) throw Error("当前标签页已切换，请重新核对生成结果的目标");
	let target = null;
	if (replaceIndex != null) {
		if (!Number.isInteger(replaceIndex) || resultKind !== "single" || !documentId || !doc?.layerIndexes.includes(replaceIndex)) throw Error("替换仅支持当前 documentId 内的单个图层");
		const layer = state.layers.find((l) => l.index === replaceIndex);
		if (!layer || layer.locked || layer.effects?.stackAdjustment || layer.effects?.original) throw Error("请选择当前项目中未锁定、未保护的内容图层");
		target = reg.images[replaceIndex];
	}
	const items = [];
	let bytes = 0;
	for (const image of images) {
		const buf = await readGeneratedImage(image);
		bytes += buf.length;
		if (bytes > 0x8000000) throw Error("单次回写上限 128 MB");
		items.push(buf);
	}
	return persistGeneration({
		hash,
		dir,
		reg,
		tool: "agent_image",
		resultKind,
		fullPrompt: String(args.prompt || ""),
		replaceIndex,
		target,
		items,
		referencePaths: []
	});
}
async function persistGeneration({ hash, dir, reg, tool, resultKind, fullPrompt, replaceIndex, target, items, referencePaths }) {
	const batch = "模型-" + Date.now() + "-" + randomUUID();
	const originals = items.map((buf, i) => archiveOriginal(dir, batch + "-" + (i + 1), extFromBytes(buf), buf));
	if (resultKind === "single") items = items.slice(0, 1);
	const groupId = randomUUID();
	const groupKind = resultKind === "layer-stack" ? "layer-stack" : resultKind === "sequence" ? "sequence" : "single";
	const created = [];
	let replaced = null;
	const plans = [];
	if (target) {
		const buf = items[0];
		const ext = extFromBytes(buf);
		const stem = path.basename(String(target.file_name || `layer-${replaceIndex}`)).replace(/\.[^.]+$/, "");
		plans.push({
			buf,
			ext,
			fileName: `${stem}-gen${randomUUID().slice(0, 6)}${ext}`
		});
	} else for (const buf of items) {
		const ext = extFromBytes(buf);
		const safe = (fullPrompt || "image").replace(/[^\w\u4e00-\u9fa5-]/g, "_").slice(0, 24) || "image";
		plans.push({
			buf,
			ext,
			fileName: `gen-${randomUUID().slice(0, 8)}-${safe}${ext}`
		});
	}
	const written = [];
	try {
		for (const p of plans) written.push({
			...p,
			file: writeImageAtomic(dir, p.fileName, p.buf)
		});
	} catch (e) {
		for (const w of written) try {
			fs.unlinkSync(w.file);
		} catch {}
		throw e;
	}
	for (let i = 0; i < written.length; i++) {
		const w = written[i];
		const shape = await imageSizeOf(w.buf) || shapeFromBytes(w.buf);
		if (target) {
			const previous = String(target.file_name || target.relative_path || "");
			const wasVector = target.format === "svg";
			target.previous_file_name = previous;
			target.file_name = w.fileName;
			target.relative_path = w.fileName;
			target.path = w.file.replace(/\\/g, "/");
			target.size = w.buf.length;
			target.mime_type = mimeFromExt(w.ext);
			target.prompt = fullPrompt;
			target.tool = tool;
			target.updated_at = (/* @__PURE__ */ new Date()).toISOString();
			delete target.format;
			delete target.draft;
			if (target.effects) delete target.effects.brushBase;
			if (shape) {
				target.width = shape.width;
				target.height = shape.height;
			}
			if (wasVector) dropDraft(hash, replaceIndex);
			replaced = {
				index: replaceIndex,
				fileName: w.fileName,
				previousFileName: previous,
				tool,
				fromVector: wasVector,
				bytes: w.buf.length,
				width: shape?.width ?? null,
				height: shape?.height ?? null
			};
		} else {
			const entry = {
				id: `img_${randomUUID().slice(0, 8)}`,
				file_name: w.fileName,
				path: w.file.replace(/\\/g, "/"),
				relative_path: w.fileName,
				size: w.buf.length,
				mime_type: mimeFromExt(w.ext),
				created_at: (/* @__PURE__ */ new Date()).toISOString(),
				tool,
				prompt: fullPrompt,
				source: "seedream-workbench",
				status: "saved",
				group_id: groupId,
				group_kind: groupKind,
				group_index: i
			};
			if (shape) {
				entry.width = shape.width;
				entry.height = shape.height;
			}
			reg.images.push(entry);
			created.push({
				index: reg.images.length - 1,
				fileName: w.fileName,
				bytes: w.buf.length,
				width: shape?.width ?? null,
				height: shape?.height ?? null
			});
		}
	}
	writeRegistry(hash, reg);
	const model = readDocumentModel(hash);
	verifyPersisted(dir, reg, model, replaced ? [replaced.index] : created.map((c) => c.index));
	return {
		hash,
		tool,
		resultKind,
		created,
		replaced,
		originals,
		requestCount: items.length,
		prompt: fullPrompt,
		refs: {
			replaceIndex,
			referenceCount: referencePaths.length
		},
		model: documentModelSummary(model)
	};
}
// app.html?raw
var app_default$1 = "<!doctype html>\n<html lang=\"zh-CN\" data-theme=\"dark\">\n<head>\n<meta charset=\"utf-8\" />\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n<title>SeedreamKit · 位图工作台</title>\n<style>\n  :root { color-scheme: dark; --blank:#252525; --panel:#303030; --bar:#323232; --edge:#1c1c1c; --line:#454545; --hover:#454545; --fg:#e3e3e3; --muted:#999; --accent:#8daeff; --selected:#3c4c67; --danger:#f28888; --shadow:0 5px 24px #0004; --sidebar:250px; --composer:104px; }\n  * { box-sizing:border-box; }\n  [hidden] { display:none !important; }\n  html,body { width:100%; height:100%; margin:0; }\n  body { background:var(--blank); color:var(--fg); overflow:hidden; font:12px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",sans-serif; }\n  button,input,select,textarea { font:inherit; }\n  button { color:var(--fg); cursor:pointer; }\n  button:disabled { opacity:.3; cursor:default; }\n  button:focus-visible,[tabindex]:focus-visible { outline:1px solid var(--accent); outline-offset:-2px; }\n  button svg,.icon svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; flex:none; }\n  .icon-button { width:28px; height:28px; border:0; background:transparent; display:grid; place-items:center; padding:0; border-radius:2px; }\n  .icon-button:hover { background:var(--hover); }\n  .divider { height:17px; width:1px; flex:none; background:var(--line); margin:0 5px; }\n  #topbar { position:absolute; inset:0 0 auto; height:44px; display:flex; align-items:center; gap:10px; padding:0 14px; background:#292929; border-bottom:1px solid var(--edge); }\n  .brand { display:flex; align-items:center; font-size:13px; font-weight:650; letter-spacing:.2px; white-space:nowrap; }\n  .top-left-actions { display:flex; align-items:center; gap:6px; }\n  .top-label { color:var(--muted); font-size:11px; white-space:nowrap; }\n  .top-actions { display:flex; gap:6px; align-items:center; margin-left:auto; }\n  .text-button { display:flex; align-items:center; gap:6px; height:27px; padding:0 10px; border:1px solid #535353; border-radius:2px; background:#393939; white-space:nowrap; }\n  .text-button:hover { background:#484848; }\n  .text-button.primary { background:#e5e5e5; border-color:#e5e5e5; color:#222; }\n  .import-wrap { position:relative; display:flex; align-items:center; }\n  .import-wrap #import-images { border-radius:2px 0 0 2px; }\n  .import-caret { width:17px; height:27px; flex:none; display:grid; place-items:center; border:1px solid #535353; border-left:0; border-radius:0 2px 2px 0; background:#393939; color:#cfcfcf; cursor:pointer; padding:0; }\n  .import-caret:hover { background:#484848; }\n  .import-caret svg { width:9px; height:9px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; }\n  #import-menu { position:absolute; top:calc(100% + 4px); right:0; z-index:70; min-width:196px; background:#2f2f2f; border:1px solid #1b1b1b; border-radius:5px; padding:4px; display:flex; flex-direction:column; gap:2px; box-shadow:0 10px 26px rgba(0,0,0,.5); }\n  #import-menu[hidden] { display:none; }\n  #import-menu button { display:flex; flex-direction:column; gap:2px; align-items:flex-start; width:100%; padding:6px 8px; border:0; border-radius:4px; background:transparent; color:#ddd; font-size:11px; text-align:left; cursor:pointer; }\n  #import-menu button:hover { background:#3d3d3d; color:#fff; }\n  #import-menu small { color:#8f9bb3; font-size:9px; }\n  #folder-open {max-width:155px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}\n  #folder-dialog {width:min(450px,92vw);padding:22px;color:#eee;background:#262626;border:1px solid #505050;box-shadow:0 16px 48px #0006}\n  #folder-dialog::backdrop {background:#111b}\n  #folder-dialog h2 {margin:0;font-size:17px;font-weight:600}\n  #folder-dialog p {font-size:12px;color:#bbb;line-height:1.7;margin:10px 0 16px}\n  #folder-dialog input {background:#181818;color:#eee;border:1px solid #555;padding:8px;width:100%;font-size:12px}\n  #folder-dialog footer {display:flex;align-items:center;gap:8px;margin-top:16px}\n  #folder-dialog button {height:31px;padding:0 12px;border:1px solid #555;background:#343434;color:#eee;cursor:pointer}\n  #folder-dialog button.primary {background:#47639d;border-color:#617fbe;color:white}\n  #folder-dialog button:disabled {opacity:.5}\n  #folder-error {display:block;color:#ffb39a;overflow-wrap:anywhere;margin-top:8px}\n  #folder-cancel {margin-right:auto}\n  #contextbar { position:absolute; top:44px; left:0; right:0; height:39px; background:var(--bar); border-bottom:1px solid var(--edge); display:flex; align-items:center; gap:8px; padding:0 12px; white-space:nowrap; overflow-x:auto; scrollbar-width:thin; }\n  #tool-label { color:#d2d2d2; font-size:11px; }\n  #hint { color:var(--muted); font-size:11px; overflow:hidden; text-overflow:ellipsis; }\n  .opt { background:transparent; border:1px solid #555; padding:3px 8px; border-radius:2px; font-size:11px; }\n  .opt[aria-pressed=\"true\"] { color:var(--accent); border-color:var(--accent); background:#3e485a; }\n  #toolrail { position:absolute; left:0; top:83px; bottom:24px; width:42px; background:#303030; border-right:1px solid var(--edge); display:flex; align-items:center; flex-direction:column; padding-top:12px; gap:5px; overflow-y:auto; scrollbar-width:none; }\n  #toolrail::-webkit-scrollbar { display:none; }\n  .tool { width:32px; height:33px; border:1px solid transparent; border-radius:2px; background:transparent; display:grid; place-items:center; padding:0; color:#c4c4c4; flex:none; }\n  .tool svg { width:19px; height:19px; }\n  .tool:hover { background:#444; }\n  .tool[aria-pressed=\"true\"] { background:#3c4c67; border-color:var(--accent); color:#fff; box-shadow:inset 3px 0 0 var(--accent), 0 0 0 1px #8daeff55; }\n  .rail-sep { height:1px; width:25px; background:var(--line); margin:7px 0; flex:none; }\n  /* 前景 / 背景色：钉在工具轨最下面，两块色块叠放（Photospace 习惯：前景在上、背景在下） */\n  .rail-colors { margin-top:auto; flex:none; width:100%; padding:10px 0 8px; display:flex; flex-direction:column; align-items:center; gap:4px; position:relative; }\n  .rail-colors::before { content:\"\"; position:absolute; top:0; left:9px; right:9px; height:1px; background:var(--line); }\n  .swatch-stack { position:relative; width:32px; height:32px; }\n  .swatch { position:absolute; width:21px; height:21px; border:1px solid #0d0d0d; border-radius:2px; cursor:pointer; padding:0; box-shadow:0 0 0 1px #747474 inset; }\n  .swatch:hover { box-shadow:0 0 0 1px #b9b9b9 inset; }\n  #fg-color { left:0; top:0; z-index:2; }\n  #bg-color { right:0; bottom:0; z-index:1; }\n  .swatch-tools { display:flex; gap:3px; }\n  .swatch-mini { width:14px; height:14px; padding:0; border:0; background:transparent; color:#9a9a9a; cursor:pointer; display:grid; place-items:center; }\n  .swatch-mini svg { width:11px; height:11px; fill:none; stroke:currentColor; stroke-width:1.4; stroke-linecap:round; }\n  .swatch-mini:hover { color:#fff; }\n  #color-pop { position:fixed; z-index:80; width:198px; background:#2e2e2e; border:1px solid #151515; border-radius:5px; box-shadow:0 12px 30px #000a; padding:8px; display:flex; flex-direction:column; gap:7px; }\n  #color-pop[hidden] { display:none; }\n  .cp-head { display:flex; align-items:center; font-size:11px; color:#ddd; }\n  .cp-head button { margin-left:auto; width:16px; height:16px; padding:0; border:0; background:transparent; color:#9a9a9a; cursor:pointer; font-size:13px; line-height:1; }\n  .cp-head button:hover { color:#fff; }\n  .cp-body { display:flex; gap:6px; align-items:center; }\n  #cp-native { width:36px; height:26px; padding:0; border:1px solid #4d4d4d; background:#222; border-radius:2px; cursor:pointer; }\n  .cp-hex { display:flex; align-items:center; gap:2px; flex:1; height:26px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; padding:0 6px; font-size:11px; color:#8f8f8f; }\n  .cp-hex input { flex:1; min-width:0; background:transparent; border:0; color:#e6e6e6; font-size:11px; outline:none; text-transform:uppercase; }\n  .cp-swatches { display:grid; grid-template-columns:repeat(8,1fr); gap:3px; }\n  .cp-swatches button { aspect-ratio:1; border:1px solid #111; border-radius:2px; padding:0; cursor:pointer; }\n  .cp-swatches button:hover { outline:1px solid #cfcfcf; }\n  .cp-foot { color:#7e8a9e; font-size:9px; line-height:1.45; }\n  #sidebar { position:absolute; left:42px; top:83px; bottom:24px; width:var(--sidebar); background:var(--panel); border-right:1px solid var(--edge); display:flex; flex-direction:column; }\n  .panel-heading { height:39px; flex:none; display:flex; align-items:center; padding:0 13px; gap:8px; border-bottom:1px solid var(--edge); }\n  .panel-heading strong { font-size:12px; font-weight:600; }\n  .count { margin-left:auto; color:var(--muted); font-size:10px; font-variant-numeric:tabular-nums; }\n  .panel-caption { height:28px; display:flex; align-items:center; justify-content:space-between; padding:0 12px; color:#858585; font-size:10px; border-bottom:1px solid #3b3b3b; }\n  #layer-file-tools {display:flex;gap:4px;padding:0 8px 5px}\n  #layer-file-tools button {flex:1}\n  #layers { flex:1; overflow:auto; min-height:90px; padding:5px 0; scrollbar-width:thin; }\n  .adj-row { display:flex;align-items:center;gap:6px;padding:5px 8px 5px 15px;border-left:3px solid transparent;background:#292929 }\n  .adj-row.active { background:var(--selected);border-color:var(--accent) }\n  .adj-row button { background:transparent;border:0;color:#ddd;padding:2px;cursor:pointer;font-size:11px }\n  .adj-row button:hover,.adj-row.active button:nth-child(2) { outline:1px solid var(--accent) }\n  .adj-row canvas { display:block;width:36px;height:26px;background:black }\n  .adj-row button:last-child { text-align:left;flex:1;min-width:0 }\n  .adj-row small { display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#aaa;margin-top:3px }\n  .layer-row { min-height:56px; display:flex; align-items:center; gap:7px; padding:5px 9px 5px 7px; border-left:3px solid transparent; cursor:pointer; position:relative; }\n  .layer-row:hover { background:#383838; }\n  .layer-row.selected { background:var(--selected); border-left-color:var(--accent); }\n  .layer-row.is-hidden .layer-thumb,.layer-row.is-hidden .layer-copy { opacity:.4; }\n  .layer-controls { display:flex; align-items:center; }\n  .layer-toggle { width:20px; height:25px; background:none; border:0; padding:0; display:grid; place-items:center; color:#aaa; }\n  .layer-toggle svg { width:13px; height:13px; }\n  .layer-toggle:hover { color:white; }\n  .layer-toggle.is-off { color:#707070; }\n  .layer-toggle.is-locked { color:#d4b77e; }\n  .layer-thumb { flex:none; width:36px; height:36px; border:1px solid #747474; background-color:#fff; background-image:conic-gradient(#ddd 25%,transparent 0 50%,#ddd 0 75%,transparent 0); background-size:8px 8px; display:grid; place-items:center; overflow:hidden; }\n  .layer-thumb img { width:100%; height:100%; object-fit:contain; display:block; }\n  .layer-copy { min-width:0; flex:1; }\n  .layer-rename {width:100%;min-width:0;background:#202020;color:var(--fg);border:1px solid var(--accent);padding:1px 3px;font-size:11px;outline:none}\n  .layer-name { font-size:11px; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }\n  .layer-type { color:#a1acbf; font-size:9px; letter-spacing:.4px; margin-top:1px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .layer-fx { display:flex; flex-wrap:wrap; gap:3px; margin:1px 0 2px; }\n  .layer-report {color:#f4cd88;font-size:10px;line-height:16px;white-space:normal}\n  .layer-report button {color:#bcd2ff;background:none;border:0;padding:0 4px;cursor:pointer}\n  .fx-chip { font-size:9px; line-height:1; padding:2px 4px; border-radius:2px; background:#3a4560; color:#c9d6f5; border:1px solid #4d5a78; white-space:nowrap; }\n  .layer-opacity { display:flex; align-items:center; gap:4px; margin-top:3px; }\n  .layer-thumb[draggable=\"true\"],.layer-name[draggable=\"true\"] { cursor:grab;user-select:none; }\n  .layer-opacity input { width:88px; min-width:0; height:18px; margin:0; cursor:ew-resize; touch-action:none; accent-color:var(--accent); }\n  .layer-opacity span { color:var(--muted); font-size:9px; font-variant-numeric:tabular-nums; }\n  .layer-dot { width:5px; height:5px; background:var(--accent); flex:none; }\n  .empty-layers { padding:42px 17px; text-align:center; color:var(--muted); font-size:11px; }\n  .empty-layers strong { display:block; color:#ccc; font-weight:500; margin-bottom:5px; }\n  .layer-actions { display:flex; align-items:center; justify-content:flex-end; padding:3px 7px; border-top:1px solid var(--edge); min-height:34px; gap:2px; }\n  .layer-actions .label { margin-right:auto; color:#858585; font-size:10px; padding-left:5px; }\n  .layer-actions .act { width:29px;height:27px;display:grid;place-items:center;flex:none;padding:0;background:transparent;border:1px solid transparent;color:#ccc;cursor:pointer }\n  #blend-row {display:flex;align-items:center;gap:9px;margin:3px 8px 1px;font-size:11px;color:#bbb}\n  #layer-blend {flex:1;min-width:0;height:25px;border:1px solid #505050;background:#303030;color:#ddd;font-size:11px;border-radius:1px;padding:0 5px}\n  #layer-blend:disabled {opacity:.48}\n  .layer-actions .act:hover { background:#484848; color:#fff; }\n  #layer-clip {width:auto;display:flex;align-items:center;gap:4px;padding:0 6px;font-size:11px;margin-right:5px}\n  .layer-actions .act[aria-pressed=\"true\"] {background:#364869;color:#bcd1ff;border-color:var(--accent)}\n  .layer-actions .act[disabled] { opacity:.4; cursor:default; }\n  .layer-actions .act.danger:hover { background:#5a2a2a; border-color:#7a3a3a; color:#ffd9d9; }\n  .layer-actions .act svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; }\n  .notice { color:#f0c674; font-size:10px; padding:6px 12px; border-top:1px solid var(--edge); background:#3a3320; }\n  #editor { position:absolute; top:83px; left:calc(42px + var(--sidebar)); right:0; bottom:24px; display:flex; flex-direction:column; }\n  #studio {width:min(540px,95vw);max-height:85vh;overflow:auto;padding:16px;border:1px solid #565656;background:#292929;color:var(--fg);box-shadow:var(--shadow)}\n  #studio::backdrop {background:#0007}\n  #studio.adjust-dialog { margin:70px 12px auto auto;width:min(380px,92vw);max-height:calc(100vh - 95px) }\n  #studio.adjust-dialog::backdrop { background:transparent }\n  #studio.adjust-dialog input[type=range] { flex:1;width:auto;min-width:80px;accent-color:var(--accent) }\n  #studio.adjust-dialog output { width:42px;text-align:right }\n  #studio .curve-wrap { padding:8px 0 4px;border-bottom:1px solid var(--line) }\n  #studio canvas.curve-editor { display:block;width:100%;height:168px;background:#1b1b1b;border:1px solid #4a4a4a;cursor:crosshair;touch-action:none }\n  #studio .curve-hint { flex:1;min-width:120px;color:#aaa;font-size:10px;line-height:1.5 }\n  #studio .mask-black::before,#studio .mask-white::before {content:\"\";display:inline-block;width:12px;height:12px;margin-right:6px;vertical-align:-2px;border:1px solid #999;background:#000}\n  #studio .mask-white::before {background:white}\n  #studio header,.studio-line {display:flex;align-items:center;gap:7px;flex-wrap:wrap}\n  #studio header {justify-content:space-between;margin-bottom:12px}\n  .studio-line {padding:8px 0;border-bottom:1px solid var(--line)}\n  .studio-line span {flex:1;min-width:100px;overflow-wrap:anywhere}\n  #studio button,#studio input,#studio select {background:#353535;border:1px solid #555;padding:5px 9px;color:var(--fg);min-width:0}\n  #studio button:hover {border-color:var(--accent)}\n  #studio button.primary {background:var(--accent);color:#121923}\n  #studio button.danger {color:#ffb6ac;border-color:#80504b}\n  #studio button.danger:hover {background:#632f2b;color:#fff}\n  #studio .session-path {display:block;overflow-wrap:anywhere;padding:10px;background:#202020;user-select:text}\n  #studio input[type=range] {flex:1;accent-color:var(--accent)}\n  #studio h4 {margin:14px 0 4px;color:var(--accent)}\n  #studio small {color:#bbb}\n  #studio-error {color:#ffad98;margin-top:7px}\n  #fx-tools {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:5px 8px;background:#242424}\n  #studio.adjust-dialog [hidden] {display:none!important}\n  #studio.adjust-dialog .studio-line {display:grid;grid-template-columns:76px minmax(0,1fr) 48px;gap:8px;align-items:center}\n  #studio.adjust-dialog .studio-line:has(button),#studio.adjust-dialog .studio-line:has(select){display:flex}\n  #studio.adjust-dialog .studio-line input[type=range]{width:100%;margin:0}\n  #studio.adjust-dialog output {font-variant-numeric:tabular-nums}\n  .tone-row .layer-thumb {background:#101010}\n  .tone-mask,.tone-param {border:none;background:transparent;cursor:pointer;padding:0;display:block}\n  .tone-mask,.tone-mask canvas {width:100%;height:100%;display:block}\n  .tone-mask:hover {outline:2px solid var(--accent);outline-offset:-2px}\n  .tone-param {color:#b8cdf5;font-size:11px;text-align:left;font-variant-numeric:tabular-nums;line-height:18px;white-space:nowrap}\n  .tone-param:hover {text-decoration:underline}\n  .adj-row {border-left:2px solid #636363;margin-left:32px;padding:4px 8px;gap:6px}\n  .adj-row canvas {width:30px;height:30px}\n  .layer-controls {width:40px;flex:none}\n  .layer-thumb {box-sizing:border-box}\n  .layer-toggle {flex:none}\n  #fx-tools button {flex:1;padding:4px 1px;min-width:0}\n  #tab-strip {display:flex;flex:none;min-width:0;background:#202020}\n  #new-tab {border:0;border-right:1px solid var(--edge);padding:0 12px;background:var(--bar);color:var(--fg);white-space:nowrap}\n  #new-tab:hover,#projects button:hover {background:var(--hover)}\n  #projects {width:min(680px,94vw);max-height:86vh;background:var(--panel);color:var(--fg);border:1px solid #555;padding:16px;box-shadow:var(--shadow)}\n  #projects::backdrop {background:#0007}\n  #projects header,#projects form,.project-row {display:flex;align-items:center;gap:6px}\n  #projects header {justify-content:space-between;margin-bottom:14px}\n  .project-files {display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:12px}\n  #project-progress:not(:empty) {margin-bottom:10px;color:var(--accent)}\n  #projects form {flex-wrap:wrap;padding-bottom:12px}\n  #projects input,#projects button {background:#242424;color:var(--fg);border:1px solid #515151;padding:5px 8px;min-width:0}\n  #projects input[type=number] {width:74px}\n  #projects button:disabled {opacity:.35}\n  #projects .project-name {flex:1;min-width:90px}\n  #projects .project-row {padding:7px 4px;border-top:1px solid var(--line);flex-wrap:wrap}\n  #projects .project-row.active {background:var(--selected)}\n  #projects small {color:#bbb;font-size:11px}\n  #projects h3 {margin:14px 0 5px;font-size:12px}\n  #projects #project-error {color:var(--danger)}\n  #projects #project-create {background:#8daeff;color:#151922}\n  #doc-tabs { flex:1; min-width:0; height:32px; flex:none; background:#202020; display:flex; align-items:stretch; border-bottom:1px solid #171717; overflow-x:auto; scrollbar-width:thin; }\n  #doc-tabs::-webkit-scrollbar { height:3px; }\n  .doc-tab { display:flex; align-items:stretch; flex:none; background:#353535; border-right:1px solid #171717; max-width:220px; }\n  .doc-tab:hover { background:#404040; }\n  .doc-tab.active { background:#3b3b3b; box-shadow:inset 0 2px 0 var(--accent); }\n  .doc-title { background:transparent; display:flex; align-items:center; gap:7px; padding:0 4px 0 13px; border:0; font-size:11px; white-space:nowrap; flex:0 1 auto; min-width:0; max-width:190px; color:inherit; cursor:pointer; text-align:left; }\n  .doc-tab.active .doc-title { color:#fff; }\n  .doc-title[aria-busy=\"true\"] {color:var(--accent);box-shadow:inset 0 -2px var(--accent);cursor:progress}\n  .doc-title .tab-name { overflow:hidden; text-overflow:ellipsis; }\n  .tab-tag { width:15px; height:15px; flex:none; display:grid; place-items:center; background:#4a5a78; color:#dce8ff; border-radius:2px; font-size:10px; font-weight:700; }\n  .doc-tab.active .tab-tag { background:var(--accent); color:#1c1c1c; }\n  /* 未保存标记：内容还在内存里（矢量图层没落成 .svg），Ctrl+S 后消失 */\n  .tab-dirty { flex:none; color:#f0b429; font-size:14px; line-height:1; font-weight:700; margin-left:-3px; padding-right:2px; }\n  /* 关闭按钮：默认半透明，hover/选中时显形，避免标签栏过度噪杂 */\n  .tab-close { flex:none; width:18px; border:0; background:transparent; color:#9a9a9a; cursor:pointer; padding:0; display:grid; place-items:center; opacity:.5; transition:opacity .12s, color .12s; }  .tab-close svg { width:9px; height:9px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; }\n  .doc-tab:hover .tab-close, .doc-tab.active .tab-close, .tab-close:focus-visible { opacity:1; }\n  .tab-close:hover { color:#fff; background:#4d4d4d; }\n  .doc-meta { color:#858585; font-size:10px; font-variant-numeric:tabular-nums; margin-left:auto; padding:0 12px; display:flex; align-items:center; white-space:nowrap; flex:none; }\n  #workspace { position:relative; flex:1; min-height:0; overflow:hidden; touch-action:none; user-select:none; background:#3a3a3a; cursor:grab; }\n  #workspace:active { cursor:grabbing; }\n  #workspace[data-mode=\"select\"] { cursor:crosshair; }\n  #workspace[data-mode=\"pick\"] { cursor:default; }\n  #workspace[data-mode=\"pan\"] { cursor:grab; }\n  #workspace[data-mode=\"pan\"]:active { cursor:grabbing; }\n  /* 深色标尺：仿 Qoder 编辑器，主/次刻度 + 蓝色原点标记，常驻显示 */\n  .ruler { position:absolute; background:#2b2b2b; z-index:3; pointer-events:none; }\n  #ruler-h { top:0; left:16px; width:calc(100% - 16px); height:20px; box-shadow:0 1px 0 #171717; }\n  #ruler-v { top:20px; left:0; width:16px; height:calc(100% - 20px); box-shadow:1px 0 0 #171717; }\n  #ruler-corner { position:absolute; top:0; left:0; width:16px; height:20px; background:#262626; z-index:4; border-right:1px solid #171717; border-bottom:1px solid #171717; }\n  #stage-host { position:absolute; top:20px; left:16px; right:0; bottom:0; }\n  #empty-state { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; flex-direction:column; gap:10px; color:#b6b6b6; font-size:12px; pointer-events:none; }\n  #empty-state strong { color:#ddd; font-size:13px; }\n  /* 底部对话框：仿 creativity 的 AI 编辑 composer，与 Qoder 会话通信 */\n  #composer { height:var(--composer); flex:none; padding:9px 14px 8px; background:#303030; border-top:1px solid #202020; display:flex; flex-direction:column; gap:6px; }\n  #composer.ai-target { border-top-color:#8daeff; box-shadow:inset 0 2px 0 #8daeff33; }\n  #composer.ai-target .composer-label { color:#b5c8ff; }\n  .composer-heading { display:flex; align-items:center; gap:8px; min-height:15px; }\n  .composer-label { color:#d5d5d5; font-size:10px; font-weight:600; letter-spacing:.4px; flex:none; }\n  #edit-target { color:#8f8f8f; font-size:10px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .composer-shortcut { margin-left:auto; color:#777; font-size:10px; white-space:nowrap; flex:none; }\n  /* 生图方式 / 结果形态 / 参考图选择都由 Agent 判断，对话框只负责把意图说清楚 */\n  .c-row { display:flex; gap:8px; align-items:stretch; flex:1; min-height:0; }\n  #prompt { flex:1; min-width:0; resize:none; background:#252525; color:var(--fg); border:1px solid #515151; border-radius:2px; padding:7px 10px; outline:none; font-size:11px; line-height:1.45; }\n  #prompt::placeholder { color:#777; }\n  #prompt:focus { border-color:#8daeff; }\n  #send { display:flex; align-items:center; gap:6px; padding:0 14px; border:1px solid #5b6b8c; background:#3f4a63; color:#eaf0ff; border-radius:2px; font-size:11px; white-space:nowrap; }\n  #send:hover { background:#4b5875; }\n  #send svg { width:14px; height:14px; }\n  .composer-footer { display:flex; align-items:center; gap:16px; min-width:0; font-size:10px; }\n  #send-status { color:#b5b5b5; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  #sel-info { color:#9aa9c4; margin-left:auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:none; }\n  #statusbar { position:absolute; bottom:0; left:0; right:0; height:24px; background:#2b2b2b; border-top:1px solid #1b1b1b; display:flex; align-items:center; gap:12px; padding:0 12px; color:#8d8d8d; font-size:10px; }\n  .status-brand { width:calc(42px + var(--sidebar)); color:#aaa; }\n  #zoom-level { color:#ccc; background:none; border:0; padding:0 4px; width:47px; text-align:left; font-size:10px; }\n  .status-sep { height:11px; width:1px; background:#505050; }\n  #sync-status { margin-left:auto; display:flex; align-items:center; gap:6px; }\n  #sync-status::before { content:\"\"; width:4px; height:4px; border-radius:50%; background:#8a8a8a; }\n  #sync-status.ready::before { background:#8eae94; }\n  /* 画布信息卡片：宽高可编辑 + 颜色模式/背景/模式/缩放/标签页/图层 */\n  .canvas-heading { cursor:pointer; user-select:none; }\n  .ci-caret { width:13px; height:13px; fill:none; stroke:#8a8a8a; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; transition:transform .15s; }\n  #canvas-heading[aria-expanded=\"false\"] .ci-caret { transform:rotate(-90deg); }\n  #canvas-info { flex:none; padding:8px 12px 9px; border-bottom:1px solid #3b3b3b; display:flex; flex-direction:column; gap:7px; }\n  #canvas-info.collapsed { display:none; }\n  .ci-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }\n  .ci-field { display:flex; flex-direction:column; gap:3px; min-width:0; }\n  .ci-field span { color:#8d8d8d; font-size:10px; }\n  .ci-field input { width:100%; height:24px; background:#252525; border:1px solid #4d4d4d; border-radius:2px; color:var(--fg); font-size:11px; padding:0 7px; font-variant-numeric:tabular-nums; }\n  .ci-field input:focus { border-color:var(--accent); outline:none; }\n  .ci-field input.invalid { border-color:var(--danger); }\n  .ci-pairs { display:grid; grid-template-columns:1fr 1fr; gap:8px; }\n  .ci-pair { display:flex; flex-direction:column; gap:1px; min-width:0; }\n  .ci-key { color:#8d8d8d; font-size:10px; }\n  .ci-pair b { font-weight:500; font-size:11px; color:#dcdcdc; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .ci-foot { display:flex; justify-content:space-between; gap:8px; color:#7d7d7d; font-size:10px; border-top:1px solid #3b3b3b; padding-top:6px; font-variant-numeric:tabular-nums; }\n  /* 裁剪：画布上的可拖拽裁剪框 + 顶部预设比例/尺寸条 */\n  #crop-bar { position:absolute; top:28px; left:50%; transform:translateX(-50%); z-index:6; display:flex; align-items:center; gap:6px; padding:5px 8px; background:#2a2a2aee; border:1px solid #4a4a4a; border-radius:3px; box-shadow:0 8px 24px #0008; white-space:nowrap; max-width:calc(100% - 20px); overflow-x:auto; scrollbar-width:none; }\n  #crop-bar::-webkit-scrollbar { display:none; }\n  .cb-label { color:#cfd8ff; font-size:10px; font-weight:600; letter-spacing:.4px; padding-right:1px; }\n  .cb-ratios { display:flex; gap:2px; }\n  .cb-opt { height:22px; padding:0 7px; background:transparent; border:1px solid #4d4d4d; border-radius:2px; font-size:10px; color:#c8c8c8; font-variant-numeric:tabular-nums; }\n  .cb-opt:hover { background:#3a3a3a; }\n  .cb-opt[aria-pressed=\"true\"] { color:#fff; border-color:var(--accent); background:#47639d; box-shadow:inset 0 -2px 0 var(--accent); font-weight:600; }\n  .cb-sep { width:1px; height:16px; background:#4a4a4a; flex:none; }\n  .cb-size { display:flex; align-items:center; gap:4px; color:#8f8f8f; font-size:10px; }\n  #paint-bar { position:absolute; top:28px; left:50%; transform:translateX(-50%); z-index:6; display:flex; align-items:center; gap:6px; padding:5px 8px; background:#2a2a2aee; border:1px solid #4a4a4a; border-radius:3px; box-shadow:0 8px 24px #0008; white-space:nowrap; max-width:calc(100% - 20px); overflow-x:auto; scrollbar-width:none; }\n  #paint-bar::-webkit-scrollbar { display:none; }\n  #paint-bar[hidden] { display:none; }\n  #vec-bar { position:absolute; top:28px; left:50%; transform:translateX(-50%); z-index:6; display:flex; align-items:center; gap:6px; padding:5px 8px; background:#2a2a2aee; border:1px solid #617fbe; border-radius:3px; box-shadow:0 8px 24px #0008; white-space:nowrap; max-width:calc(100% - 20px); overflow-x:auto; scrollbar-width:none; }\n  #vec-bar[hidden] { display:none; }\n  #vec-bool-bar { position:absolute; top:62px; left:50%; transform:translateX(-50%); z-index:6; display:flex; align-items:center; gap:6px; padding:4px 8px; background:#252b38ee; border:1px solid #617fbe; border-radius:3px; box-shadow:0 8px 24px #0008; white-space:nowrap; max-width:calc(100% - 20px); overflow-x:auto; scrollbar-width:none; }\n  #vec-bool-bar.multi {top:28px;flex-wrap:wrap;justify-content:center}\n  #vec-bool-bar .cb-opt {flex:none}\n  #vec-bool-bar #vec-group {border-color:#ae9559;color:#ffdb87}\n  #vec-bool-bar[hidden] { display:none; }\n  .cb-hint { color:#8c9bb8; font-size:10px; padding-left:4px; }\n  #vec-bool-bar .cb-opt:disabled { opacity:.4; cursor:not-allowed; }\n  #vec-bar input[type=\"color\"] { width:26px; height:22px; padding:0; border:1px solid #4d4d4d; border-radius:2px; background:#232323; cursor:pointer; }\n  .pb-group { display:flex; align-items:center; gap:6px; flex:none; }\n  .pb-group[hidden] { display:none; }\n  .pb-field { display:flex; align-items:center; gap:4px; color:#9a9a9a; font-size:10px; }\n  .pb-field input[type=\"number\"] { width:48px; height:22px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#e0e0e0; font-size:10px; padding:0 4px; }\n  .pb-field input[type=\"range\"] { width:56px; accent-color:var(--accent); }\n  .pb-field b { color:#cfcfcf; font-weight:600; min-width:22px; text-align:right; font-variant-numeric:tabular-nums; }\n  .pb-field select { height:22px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#dcdcdc; font-size:10px; padding:0 2px; }\n  .pb-check { display:flex; align-items:center; gap:3px; color:#9a9a9a; font-size:10px; }\n  .pb-check input { accent-color:var(--accent); }\n  .pb-read { color:#8f8f8f; font-size:10px; }\n  .pb-read b { color:#cfd8ff; font-weight:600; }\n  .cb-size select { height:22px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#dcdcdc; font-size:10px; padding:0 3px; }\n  .cb-dim { color:#b9c9ff; font-size:10px; font-variant-numeric:tabular-nums; min-width:78px; text-align:center; }\n  .cb-apply { height:22px; padding:0 9px; background:#3f4a63; border:1px solid #5b6b8c; border-radius:2px; color:#eaf0ff; font-size:10px; }\n  .cb-apply:hover { background:#4b5875; }\n  .cb-cancel { height:22px; padding:0 8px; background:transparent; border:1px solid #4d4d4d; border-radius:2px; color:#b9b9b9; font-size:10px; }\n  .cb-cancel:hover { background:#3a3a3a; }\n  /* 文字工具条：内容框 + 字体/字号/字重/样式/对齐 + 字距/行高/描边/透明/旋转 + 三色/阴影/布尔运算 */\n  #text-bar { position:absolute; top:28px; left:50%; transform:translateX(-50%); z-index:6; display:flex; flex-direction:column; gap:5px; padding:6px 8px; background:#2a2a2aee; border:1px solid #4a4a4a; border-radius:3px; box-shadow:0 8px 24px #0008; width:min(772px, calc(100% - 20px)); }\n  #text-bar[hidden] { display:none; }\n  .tb-main { display:flex; gap:8px; align-items:stretch; min-width:0; }\n  #tb-text { width:176px; flex:none; height:52px; resize:none; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#efefef; font-size:11px; line-height:1.42; padding:5px 7px; outline:none; }\n  #tb-text:focus { border-color:var(--accent); }\n  .tb-controls { display:flex; flex-direction:column; justify-content:center; gap:5px; min-width:0; flex:1; }\n  .tb-line { display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; }\n  #tb-font { height:22px; max-width:140px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#dcdcdc; font-size:10px; padding:0 2px; }\n  #tb-font optgroup { color:#8f9bb3; font-style:normal; font-size:10px; }\n  #tb-font option { color:#dcdcdc; background:#232323; }\n  #tb-weight { height:22px; background:#232323; border:1px solid #4d4d4d; border-radius:2px; color:#dcdcdc; font-size:10px; padding:0 2px; }\n  .tb-toggle { width:21px; height:21px; padding:0; border:1px solid #4d4d4d; border-radius:2px; background:transparent; color:#c8c8c8; font-size:11px; font-weight:600; }\n  .tb-toggle:hover { background:#3a3a3a; }\n  .tb-toggle[aria-pressed=\"true\"] { color:#cfdcff; border-color:var(--accent); background:#3a465c; }\n  #tb-italic { font-family:Georgia,\"Times New Roman\",serif; font-style:italic; }\n  #tb-underline { text-decoration:underline; }\n  #tb-strike { text-decoration:line-through; }\n  .tb-foot { display:flex; align-items:center; gap:6px; flex-wrap:wrap; border-top:1px solid #3d3d3d; padding-top:5px; }\n  .tb-swatch { width:22px; height:22px; padding:0; border:1px solid #0d0d0d; border-radius:2px; box-shadow:0 0 0 1px #747474 inset; cursor:pointer; flex:none; }\n  .tb-swatch:hover { box-shadow:0 0 0 1px #c4c4c4 inset; }\n  .tb-state { margin-left:auto; color:#8f8f8f; font-size:9px; white-space:nowrap; }\n  .tb-state.warn { color:#f0c674; }\n  .tb-state.ok { color:#8eae94; }\n  #workspace[data-mode=\"text\"] { cursor:text; }\n  /* 导出模态框 */\n  .modal-mask { position:fixed; inset:0; background:#000000a6; display:flex; align-items:center; justify-content:center; z-index:60; }\n  .modal { width:430px; max-width:calc(100vw - 28px); max-height:calc(100vh - 48px); background:#2e2e2e; border:1px solid #4a4a4a; border-radius:3px; box-shadow:0 18px 50px #0009; display:flex; flex-direction:column; }\n  .modal-head { height:40px; flex:none; display:flex; align-items:center; padding:0 8px 0 14px; border-bottom:1px solid #202020; }\n  .modal-head strong { font-size:12px; font-weight:600; }\n  .modal-head .icon-button { margin-left:auto; }\n  .modal-body { padding:14px; display:flex; flex-direction:column; gap:11px; overflow:auto; }\n  .field-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }\n  .field { display:flex; flex-direction:column; gap:4px; font-size:10px; color:#909090; min-width:0; }\n  .field.wide { grid-column:1 / -1; }\n  .field > span b { color:#dcdcdc; font-weight:600; }\n  .field select,.field input[type=\"text\"] { height:26px; background:#252525; border:1px solid #4d4d4d; border-radius:2px; color:var(--fg); font-size:11px; padding:0 7px; }\n  .field input[type=\"range\"] { accent-color:var(--accent); height:22px; }\n  .field select:focus,.field input:focus { border-color:var(--accent); outline:none; }\n  .field.is-disabled { opacity:.4; }\n  fieldset.loc { border:1px solid #414141; border-radius:2px; padding:8px 10px; margin:0; display:flex; flex-direction:column; gap:6px; }\n  fieldset.loc legend { color:#909090; font-size:10px; padding:0 4px; }\n  .radio { display:flex; align-items:center; gap:6px; font-size:11px; color:#d0d0d0; }\n  .radio input { accent-color:var(--accent); margin:0; }\n  .radio small { color:#7d7d7d; font-size:10px; margin-left:auto; }\n  .hint-line { margin:0; color:#7d7d7d; font-size:10px; line-height:1.45; }\n  .export-summary { background:#262626; border:1px solid #3c3c3c; border-radius:2px; padding:7px 9px; color:#adadad; font-size:10px; font-variant-numeric:tabular-nums; }\n  .modal-foot { height:48px; flex:none; display:flex; align-items:center; justify-content:flex-end; gap:8px; padding:0 14px; border-top:1px solid #202020; background:#292929; }\n  /* 确认框：破坏性操作（压平等）用红字把后果说清楚 */\n  .confirm-text { margin:0; font-size:12px; line-height:1.75; color:#dcdcdc; white-space:pre-wrap; }\n  .confirm-warn { margin:0; display:flex; gap:7px; font-size:12px; line-height:1.7; color:#ffc2c2; background:#4d1f1f; border:1px solid #7d2c2c; border-left:3px solid #c94848; border-radius:2px; padding:8px 10px; }\n  .confirm-warn::before { content:\"!\"; flex:none; width:14px; height:14px; margin-top:2px; border-radius:50%; background:#c94848; color:#2a0f0f; font-size:10px; font-weight:700; display:flex; align-items:center; justify-content:center; }\n  .text-button.danger { background:#8f2f2f; border-color:#a53a3a; color:#fff; }\n  .text-button.danger:hover { background:#a13a3a; }\n  @media(max-width:820px) { :root { --sidebar:200px; } .top-label,.composer-shortcut { display:none; } }\n  @media(max-width:560px) { :root { --sidebar:150px; --composer:96px; } .status-brand,.doc-meta,.top-label { display:none; } .top-left-actions .text-button { padding:0 6px; } #sel-info { display:none; } }\n\n  #stage-host.round-brush, #stage-host.round-brush * { cursor:none!important }\n  #brush-ring { position:fixed;pointer-events:none;z-index:9999;border-radius:50%;border:1px solid white;box-shadow:0 0 0 1px #111,inset 0 0 0 1px #111;box-sizing:border-box }\n  #paint-bar.masking .pb-field:has(input[type=range]) { display:none }\n  </style>\n</head>\n<body>\n<div id=\"topbar\">\n  <div class=\"brand\">SeedreamKit</div>\n  <div class=\"top-left-actions\">\n    <button id=\"library-open\" class=\"text-button\" title=\"会话项目：管理 Agent 会话目录下的项目\">会话项目</button>\n    <button id=\"new-project\" class=\"text-button\" title=\"在空文件夹里新建本地项目\">新建项目</button>\n    <button id=\"folder-open\" class=\"text-button\" title=\"打开已有本地项目（需含项目 JSON）\">打开项目</button>\n  </div>\n  <span class=\"divider\"></span><span class=\"top-label\">位图工作台 · 浏览与分图叠加</span>\n  <div class=\"top-actions\">\n    <button id=\"undo-edit\" class=\"icon-button\" title=\"撤销 (Ctrl+Z)\" aria-label=\"撤销\" disabled><svg viewBox=\"0 0 20 20\"><path d=\"M7 6 3 10l4 4M3 10h9a5 5 0 0 1 0 10\"/></svg></button>\n    <button id=\"redo-edit\" class=\"icon-button\" title=\"重做 (Ctrl+Shift+Z)\" aria-label=\"重做\" disabled><svg viewBox=\"0 0 20 20\"><path d=\"m13 6 4 4-4 4M17 10H8a5 5 0 0 0 0 10\"/></svg></button>\n    <span class=\"divider\"></span>\n    <div class=\"import-wrap\">\n      <button id=\"import-images\" class=\"text-button\" title=\"导入本地图片 (Ctrl+O)：默认从系统「下载」目录开始\"><svg viewBox=\"0 0 20 20\"><path d=\"M10 3v9m0 0 3-3m-3 3L7 9M4 14v3h12v-3\"/></svg>导入图片</button>\n      <button id=\"import-menu-btn\" class=\"import-caret\" title=\"更多导入方式\" aria-label=\"更多导入方式\" aria-haspopup=\"menu\" aria-expanded=\"false\"><svg viewBox=\"0 0 10 10\"><path d=\"M2 4l3 3 3-3\"/></svg></button>\n      <div id=\"import-menu\" role=\"menu\" hidden>\n        <button role=\"menuitem\" data-import=\"picker\">选择图片…<small>默认「下载」目录，跨平台一致</small></button>\n        <button role=\"menuitem\" data-import=\"downloads\">从下载目录导入<small>服务器直读「下载」最新 12 张</small></button>\n      </div>\n    </div>\n    <button id=\"save-docs\" class=\"text-button\" title=\"保存当前标签页 (Ctrl+S)：把本页内存里的矢量图层落成 .svg，标签页上的 * 消失\"><svg viewBox=\"0 0 20 20\"><path d=\"M4 3h9l3 3v11H4z\"/><path d=\"M7 3v5h6V3M7 14h6\"/></svg>保存</button>\n    <button id=\"export-images\" class=\"text-button primary\" title=\"导出当前画布为 PNG (Shift+Ctrl+S)\"><svg viewBox=\"0 0 20 20\"><path d=\"M10 13V4m0 0L7 7m3-3 3 3M4 14v3h12v-3\"/></svg>导出图片</button>\n    <input id=\"file-input\" type=\"file\" accept=\"image/*\" multiple hidden>\n    <button id=\"refresh\" class=\"icon-button\" title=\"刷新图层\" aria-label=\"刷新图层\"><svg viewBox=\"0 0 20 20\"><path d=\"M16 7a6 6 0 1 0 1 5M16 3v4h-4\"/></svg></button>\n    <span class=\"divider\"></span>\n    <button id=\"fit\" class=\"icon-button\" title=\"适合窗口 (Ctrl+0)\" aria-label=\"适合窗口\"><svg viewBox=\"0 0 20 20\"><path d=\"M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4\"/><rect x=\"6\" y=\"6\" width=\"8\" height=\"8\"/></svg></button>\n    <button id=\"actual\" class=\"icon-button\" title=\"实际大小 (Ctrl+1)\" aria-label=\"实际大小\"><svg viewBox=\"0 0 20 20\"><path d=\"M4 4h5M4 4v5M16 16h-5m5 0v-5M4 4l4 4m8 8-4-4\"/></svg></button>\n    <button id=\"zoom-in\" class=\"icon-button\" title=\"放大 (Ctrl+=)\" aria-label=\"放大\"><svg viewBox=\"0 0 20 20\"><path d=\"M10 4v12M4 10h12\"/></svg></button>\n    <button id=\"zoom-out\" class=\"icon-button\" title=\"缩小 (Ctrl+-)\" aria-label=\"缩小\"><svg viewBox=\"0 0 20 20\"><path d=\"M4 10h12\"/></svg></button>\n  </div>\n</div>\n<div id=\"contextbar\">\n  <span id=\"tool-label\">浏览模式</span><span class=\"divider\"></span>\n  <button class=\"opt\" id=\"checker-toggle\" aria-pressed=\"false\">透明棋盘</button>\n  <button class=\"opt\" id=\"flatten-toggle\" aria-pressed=\"false\">仅显示当前层</button>\n  <button class=\"opt\" id=\"clear-selection\" aria-pressed=\"false\" title=\"取消像素或对象选择（Esc、Ctrl / ⌘ + D）\">取消选择</button>\n  <span class=\"divider\"></span>\n  <button class=\"opt\" id=\"resize-canvas\" title=\"只调整画布尺寸，图层大小不变\">调整画布</button>\n  <button class=\"opt\" id=\"merge-layers\" title=\"合并可见图层为单图，可作为参考图\">合并为单图</button>\n  <span class=\"divider\"></span>\n  <span id=\"hint\">滚轮缩放 · 点击画布外切换抓手 · V 选择图层 · C 裁剪</span>\n</div>\n<div id=\"toolrail\" role=\"toolbar\" aria-label=\"视图与选区工具\">\n  <button id=\"select-tool\" class=\"tool\" aria-label=\"选择图层\" title=\"选择图层（V）· 拖动移动，控制点缩放和旋转\" aria-pressed=\"true\"><svg viewBox=\"0 0 24 24\"><path d=\"m5 3 14 10-7 1-3 7Z\"/></svg></button>\n  <button id=\"pan-tool\" class=\"tool\" aria-label=\"平移\" title=\"平移\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v7-3a1.5 1.5 0 0 1 3 0v7c0 4-3 6-6 6h-1c-2 0-3-1-4-2l-5-6a1.5 1.5 0 0 1 2-2z\"/></svg></button>\n  <button id=\"crop-tool\" class=\"tool\" aria-label=\"裁剪\" title=\"裁剪（C）：拖出裁剪框，Enter 应用并同步画布尺寸\"><svg viewBox=\"0 0 24 24\"><path d=\"M6 2v14a2 2 0 0 0 2 2h14\"/><path d=\"M2 6h14a2 2 0 0 1 2 2v14\"/></svg></button>\n  <span class=\"rail-sep\"></span>\n  <button class=\"tool\" data-tool=\"pick\" aria-label=\"像素或对象选择\" title=\"选择（A）· 位图拖出像素选区，SVG 点选或框选对象，Shift 多选后可打组\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M5 3.5v16.2l4.3-4.1 2.7 5.4 2.6-1.3-2.7-5.3 5.9-.6z\"/></svg></button>\n  <button class=\"tool\" data-tool=\"rect\" aria-label=\"矩形选区\" title=\"矩形选区（R）\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" stroke-dasharray=\"3 3\"/></svg></button>\n  <button class=\"tool\" data-tool=\"poly\" aria-label=\"多边形选区\" title=\"多边形选区（P）\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"m4 17 3-12 13 4-4 11z\"/><rect x=\"5.5\" y=\"3.5\" width=\"3\" height=\"3\" fill=\"currentColor\" stroke=\"none\"/><rect x=\"18.5\" y=\"7.5\" width=\"3\" height=\"3\" fill=\"currentColor\" stroke=\"none\"/></svg></button>\n  <button class=\"tool\" data-tool=\"free\" aria-label=\"手绘选区\" title=\"手绘选区（Q）\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M7 17C0 14 4 3 11 5c5-6 14 3 8 9-1 4-9 8-12 3Zm0 0 1 5 3-4\"/></svg></button>\n  <span class=\"rail-sep\"></span>\n  <button class=\"tool\" data-tool=\"brush\" aria-label=\"画笔\" title=\"画笔（B）：使用前景色手绘\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M14.5 4.5l5 5-8.5 8.5-4.5 1 1-4.5 7-10Z\"/><path d=\"M4 20.5l3.5-3.5\"/></svg></button>\n  <button class=\"tool\" data-tool=\"eraser\" aria-label=\"橡皮擦\" title=\"橡皮擦（E）· 擦除当前图层的画笔笔迹\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"m3 14 11-11 7 7-10 10H9L3 14Zm5-5 7 7M10 20h11\"/></svg></button>\n  <button class=\"tool\" data-tool=\"text\" aria-label=\"文字\" title=\"文字（T）：点画布输入，字体库 / 字号 / 字重 / 斜体 / 下划线 / 删除线 / 对齐 / 字距 / 行高 / 描边 / 阴影 / 不透明度 / 旋转 / 布尔运算\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M4.5 4.5h15M12 4.5v15M8.5 19.5h7\"/></svg></button>\n  <button class=\"tool\" data-tool=\"shape\" aria-label=\"图形\" title=\"图形（U）：矩形/椭圆/直线，支持填充、边框与同图层布尔运算\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><rect x=\"3.5\" y=\"3.5\" width=\"10.5\" height=\"10.5\"/><circle cx=\"15\" cy=\"15\" r=\"5.5\"/></svg></button>\n  <button class=\"tool\" data-tool=\"fill\" aria-label=\"填充\" title=\"填充（K）：用前景色填充 SVG 图形、底色或位图相近色区域\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><path d=\"M9 3.2 18.8 13 11 20.8 1.2 11Z\"/><path d=\"M4.5 8.5 13 17\"/><path d=\"M20.5 14.5c1.4 2 2 3.1 2 4.1a2 2 0 1 1-4 0c0-1 .6-2.1 2-4.1Z\"/></svg></button>\n  <button class=\"tool\" data-tool=\"gradient\" aria-label=\"渐变\" title=\"渐变（G）：从前景色拉到背景色，可设为前景→透明\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\"><rect x=\"3.5\" y=\"3.5\" width=\"17\" height=\"17\"/><path d=\"M20.5 3.5v17h-17Z\" fill=\"currentColor\" stroke=\"none\" opacity=\".4\"/><path d=\"M20.5 3.5 3.5 20.5\" opacity=\".55\"/></svg></button>\n  <span class=\"rail-sep\"></span>\n  <button id=\"up-tool\" class=\"tool\" aria-label=\"上移图层\" title=\"上移图层：向顶层方向（Ctrl+]）\"><svg viewBox=\"0 0 24 24\"><path d=\"m6 15 6-6 6 6\"/></svg></button>\n  <button id=\"down-tool\" class=\"tool\" aria-label=\"下移图层\" title=\"下移图层：向底层方向（Ctrl+[）\"><svg viewBox=\"0 0 24 24\"><path d=\"m6 9 6 6 6-6\"/></svg></button>\n  <div class=\"rail-colors\" aria-label=\"前景色与背景色\">\n    <div class=\"swatch-stack\">\n      <button id=\"fg-color\" class=\"swatch\" aria-label=\"前景色\" title=\"前景色：画笔 / 填充 / 图形填充 / 文字颜色 · 点击配置\"></button>\n      <button id=\"bg-color\" class=\"swatch\" aria-label=\"背景色\" title=\"背景色：图形边框 / 文字描边 / 渐变终点 · 点击配置\"></button>\n    </div>\n    <div class=\"swatch-tools\">\n      <button id=\"swap-colors\" class=\"swatch-mini\" aria-label=\"交换前景与背景色\" title=\"交换前景 / 背景色（X）\"><svg viewBox=\"0 0 12 12\"><path d=\"M2 4.2h5.2V2.4L10 5 7.2 7.6V5.8H2z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M10 8.2H4.8v-1.4L2 9.2l2.8 2.4v-1.4H10z\" fill=\"currentColor\" stroke=\"none\"/></svg></button>\n      <button id=\"reset-colors\" class=\"swatch-mini\" aria-label=\"恢复默认黑白\" title=\"恢复默认黑 / 白（D）\"><svg viewBox=\"0 0 12 12\"><rect x=\"2.2\" y=\"2.2\" width=\"7.6\" height=\"7.6\" rx=\"1\"/></svg></button>\n    </div>\n  </div>\n</div>\n<aside id=\"sidebar\" aria-label=\"图层管理\">\n  <div class=\"document-panel\">\n    <div class=\"panel-heading canvas-heading\" id=\"canvas-heading\" role=\"button\" tabindex=\"0\" aria-expanded=\"true\">\n      <strong>画布信息</strong><span class=\"count\" id=\"ci-unit\">像素</span>\n      <svg class=\"ci-caret\" viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"m6 8 4 4 4-4\"/></svg>\n    </div>\n    <div id=\"canvas-info\">\n      <div class=\"ci-grid\">\n        <label class=\"ci-field\"><span>宽度</span><input id=\"ci-w\" type=\"number\" min=\"1\" max=\"8192\" step=\"1\" inputmode=\"numeric\" title=\"按 Enter 调整画布，图层大小不变\" aria-label=\"画布宽度\"></label>\n        <label class=\"ci-field\"><span>高度</span><input id=\"ci-h\" type=\"number\" min=\"1\" max=\"8192\" step=\"1\" inputmode=\"numeric\" title=\"按 Enter 调整画布，图层大小不变\" aria-label=\"画布高度\"></label>\n      </div>\n      <div class=\"ci-pairs\">\n        <div class=\"ci-pair\"><span class=\"ci-key\">颜色模式</span><b id=\"ci-color\">RGB · 8bit</b></div>\n        <div class=\"ci-pair\"><span class=\"ci-key\">背景</span><b id=\"ci-bg\">透明</b></div>\n      </div>\n      <div class=\"ci-pairs\">\n        <div class=\"ci-pair\"><span class=\"ci-key\">显示模式</span><b id=\"ci-mode\">—</b></div>\n        <div class=\"ci-pair\"><span class=\"ci-key\">缩放</span><b id=\"ci-zoom\">100%</b></div>\n      </div>\n      <div class=\"ci-pairs\">\n        <div class=\"ci-pair\"><span class=\"ci-key\">标签页</span><b id=\"ci-tabs\">—</b></div>\n        <div class=\"ci-pair\"><span class=\"ci-key\">图层</span><b id=\"ci-layers\">—</b></div>\n      </div>\n      <div class=\"ci-foot\"><span id=\"dim-label\">—</span><span id=\"ci-mega\">—</span></div>\n    </div>\n  </div>\n  <div class=\"panel-heading\"><strong>图层管理</strong><span id=\"layer-count\" class=\"count\">0 个图层</span></div>\n  <div class=\"panel-caption\"><span>可见 / 锁定 / 透明度</span><button id=\"inspect-layers\" class=\"opt\" title=\"检查透明像素、画布范围和图层遮挡\">检查图层</button></div>\n  <label id=\"blend-row\" for=\"layer-blend\">混合模式<select id=\"layer-blend\" title=\"可与图层调整同时使用\" disabled></select></label>\n  <div id=\"fx-tools\"><button class=\"opt\" id=\"fx-stack\" title=\"在所选层上方新建，影响下方所有图层\">＋ 调整图层</button><button class=\"opt\" id=\"fx-adjust\" title=\"仅调整所选内容图层\">图层调整</button><button class=\"opt\" id=\"fx-mask\">蒙版</button><button class=\"opt\" id=\"fx-smart\">智能对象</button></div>\n  <div id=\"layer-file-tools\">\n    <button class=\"opt\" id=\"layer-import\" title=\"在本页顶层添加 PNG、JPEG 或 WebP，可多选\">导入为图层</button>\n    <button class=\"opt\" id=\"layer-raster\" disabled title=\"按原尺寸转为 PNG，同时保留 SVG 源文件\">栅格化 SVG</button>\n    <input type=\"file\" id=\"layer-import-files\" accept=\"image/png,image/jpeg,image/webp\" multiple hidden>\n  </div>\n  <div id=\"layers\" role=\"list\" aria-label=\"图层列表\"></div>\n  <div class=\"layer-actions\">\n    <span class=\"label\" id=\"layer-actions-label\" aria-hidden=\"true\"></span>\n    <button class=\"act\" id=\"layer-clip\" aria-label=\"剪切蒙版\" aria-pressed=\"false\" title=\"剪切蒙版\" disabled><svg aria-hidden=\"true\" viewBox=\"0 0 20 20\"><path d=\"M3 3v7h5m-3-3 3 3-3 3M10 8h7v9h-7z\"/></svg>剪切蒙版</button>\n    <button class=\"act\" id=\"layer-add\" aria-label=\"新建图层\" title=\"新建透明 SVG 图层\"><svg aria-hidden=\"true\" viewBox=\"0 0 20 20\"><path d=\"M3 3h14v14H3zM6.5 10h7M10 6.5v7\"/></svg></button>\n    <button class=\"act\" id=\"layer-dup\" aria-label=\"复制图层\" title=\"复制选中图层\"><svg aria-hidden=\"true\" viewBox=\"0 0 20 20\"><path d=\"M7 7h10v10H7zM4.5 13H3V3h10v1.5\"/></svg></button>\n    <button class=\"act danger\" id=\"layer-del\" aria-label=\"删除图层\" title=\"删除选中图层\"><svg aria-hidden=\"true\" viewBox=\"0 0 20 20\"><path d=\"M2.5 5h15M7.5 5V2.5h5V5M5 5l1 12h8l1-12M8.5 8v6M11.5 8v6\"/></svg></button>\n  </div>\n  <div id=\"notice\" class=\"notice\" hidden></div>\n</aside>\n<main id=\"editor\">\n  <div id=\"tab-strip\">\n    <div id=\"doc-tabs\" role=\"tablist\" aria-label=\"图片标签页\"></div>\n    <button id=\"new-tab\" title=\"新建子项目\" aria-label=\"新建子项目\">＋</button>\n  </div>\n  <dialog id=\"folder-dialog\" aria-labelledby=\"folder-title\">\n    <form id=\"folder-form\">\n      <h2 id=\"folder-title\">打开项目</h2>\n      <p id=\"folder-desc\">选择含 seedream.project.json 的项目文件夹；没有项目文件的文件夹无法打开。</p>\n      <input id=\"folder-path\" aria-label=\"项目文件夹绝对路径\" placeholder=\"选择文件夹，或粘贴本地绝对路径\" autocomplete=\"off\">\n      <output id=\"folder-error\" role=\"alert\"></output>\n      <footer>\n        <button type=\"button\" id=\"folder-cancel\">取消</button>\n        <button type=\"button\" id=\"folder-browse\">浏览…</button>\n        <button type=\"submit\" id=\"folder-submit\" class=\"primary\">打开项目</button>\n      </footer>\n    </form>\n  </dialog>\n  <dialog id=\"studio\" aria-labelledby=\"studio-title\">\n    <header><strong id=\"studio-title\"></strong><button id=\"studio-close\">完成</button></header>\n    <div id=\"studio-body\"></div><div id=\"studio-error\" role=\"alert\"></div>\n  </dialog>\n  <dialog id=\"projects\" aria-labelledby=\"project-heading\">\n    <header><strong id=\"project-heading\">标签页管理</strong><button id=\"projects-close\">完成</button></header>\n    <div class=\"project-files\">\n      <button id=\"project-import\">导入项目 JSON</button>\n      <button id=\"project-export\">导出当前项目</button>\n      <input type=\"file\" id=\"project-file\" accept=\".json,application/json\" hidden>\n      <small>备份含图片与 SVG，修改后请重新导出。旧 images.json 仅用于连接本机原目录。</small>\n    </div>\n    <div id=\"project-progress\" role=\"status\"></div>\n    <form id=\"project-form\">\n      <input class=\"project-name\" id=\"project-name\" placeholder=\"新项目名称\" aria-label=\"项目名称\" maxlength=\"80\" required>\n      <input id=\"project-width\" type=\"number\" aria-label=\"宽度\" required min=\"1\" max=\"16384\" value=\"1920\"> ×\n      <input id=\"project-height\" type=\"number\" aria-label=\"高度\" required min=\"1\" max=\"16384\" value=\"1080\"> px\n      <button id=\"project-create\">新建画布</button>\n    </form>\n    <div id=\"project-error\" role=\"alert\"></div>\n    <div id=\"project-list\"></div>\n  </dialog>\n  <div id=\"workspace\" class=\"checker\" data-mode=\"browse\">\n    <canvas id=\"ruler-h\" class=\"ruler\" aria-hidden=\"true\"></canvas>\n    <canvas id=\"ruler-v\" class=\"ruler\" aria-hidden=\"true\"></canvas>\n    <div id=\"ruler-corner\" aria-hidden=\"true\"></div>\n    <div id=\"brush-ring\" hidden></div><div id=\"stage-host\"></div>\n    <div id=\"paint-bar\" hidden>\n      <span class=\"cb-label\" id=\"pb-title\">画笔</span>\n      <div class=\"pb-group\" data-for=\"mask\"><select id=\"mask-mode\" aria-label=\"蒙版画笔\"><option value=\"hide\">黑笔 · 隐藏</option><option value=\"reveal\">白笔 · 恢复</option></select><button id=\"mask-invert\">反相</button><button id=\"mask-done\">完成</button></div>\n      <div class=\"pb-group\" data-for=\"brush\">\n        <label class=\"pb-field\">大小<input id=\"pb-brush-size\" type=\"number\" min=\"1\" max=\"600\" step=\"1\" value=\"12\" aria-label=\"笔刷大小\"></label>\n        <label class=\"pb-field\">硬度<input id=\"pb-brush-hard\" type=\"range\" min=\"0\" max=\"100\" step=\"5\" value=\"100\" aria-label=\"笔刷硬度\"><b id=\"pb-brush-hard-v\">100</b></label>\n        <label class=\"pb-field\">透明<input id=\"pb-brush-alpha\" type=\"range\" min=\"5\" max=\"100\" step=\"5\" value=\"100\" aria-label=\"笔刷不透明度\"><b id=\"pb-brush-alpha-v\">100</b></label>\n      </div>\n      <div class=\"pb-group\" data-for=\"eraser\" hidden>\n        <label class=\"pb-field\">大小<input id=\"pb-eraser-size\" type=\"number\" min=\"1\" max=\"600\" value=\"28\" aria-label=\"橡皮擦大小\"></label>\n        <select id=\"pb-eraser-mode\" aria-label=\"擦除方式\" title=\"仅擦笔迹会保留画笔下方的内容\">\n          <option value=\"brush\">仅擦笔迹</option><option value=\"pixels\">擦至透明</option>\n        </select>\n      </div>\n      <div class=\"pb-group\" data-for=\"shape\">\n        <div class=\"cb-ratios\" role=\"group\" aria-label=\"图形类型\">\n          <button class=\"cb-opt\" data-shape=\"line\" aria-pressed=\"false\" title=\"直线：拖动绘制 · Shift 吸附 45°\">直线</button>\n          <button class=\"cb-opt\" data-shape=\"triangle\" aria-pressed=\"false\" title=\"三角形：拖动绘制 · Shift 正方形外框\">三角形</button>\n          <button class=\"cb-opt\" data-shape=\"rect\" aria-pressed=\"true\" title=\"矩形：拖动绘制 · Shift 正方形\">矩形</button>\n          <button class=\"cb-opt\" data-shape=\"ellipse\" aria-pressed=\"false\" title=\"椭圆：拖动绘制 · Shift 正圆\">椭圆</button>\n          <button class=\"cb-opt\" data-shape=\"polygon\" aria-pressed=\"false\" title=\"多边形：逐点点击，点回起点 / 双击 / Enter 闭合\">多边形</button>\n        </div>\n        <span class=\"cb-sep\"></span>\n        <button class=\"cb-opt\" id=\"pb-fill-on\" aria-pressed=\"true\" title=\"用前景色填充内部\">填充</button>\n        <button class=\"cb-opt\" id=\"pb-stroke-on\" aria-pressed=\"true\" title=\"用背景色描边\">边框</button>\n        <label class=\"pb-field\">粗细<input id=\"pb-stroke-w\" type=\"number\" min=\"0\" max=\"200\" step=\"1\" value=\"4\" aria-label=\"边框粗细\"></label>\n      </div>\n      <div class=\"pb-group\" data-for=\"fill\">\n        <label class=\"pb-field\">容差<input id=\"pb-tol\" type=\"range\" min=\"0\" max=\"100\" step=\"2\" value=\"24\" aria-label=\"填充容差\"><b id=\"pb-tol-v\">24</b></label>\n        <label class=\"pb-check\"><input type=\"checkbox\" id=\"pb-contiguous\" checked>仅连续区域</label>\n      </div>\n      <div class=\"pb-group\" data-for=\"gradient\">\n        <div class=\"cb-ratios\" role=\"group\" aria-label=\"渐变类型\">\n          <button class=\"cb-opt\" data-grad=\"linear\" aria-pressed=\"true\" title=\"线性渐变\">线性</button>\n          <button class=\"cb-opt\" data-grad=\"radial\" aria-pressed=\"false\" title=\"径向渐变\">径向</button>\n        </div>\n        <label class=\"pb-check\"><input type=\"checkbox\" id=\"pb-grad-alpha\">前景→透明</label>\n        <label class=\"pb-check\"><input type=\"checkbox\" id=\"pb-grad-atop\">仅在有像素处</label>\n      </div>\n      <div class=\"pb-group\" data-for=\"boolean\">\n        <span class=\"cb-sep\"></span>\n        <label class=\"pb-field\">运算<select id=\"pb-bool\" aria-label=\"与图层内已有像素的布尔运算\" title=\"同一图层内的布尔运算：用新内容替换/挖空/求交/异或已有像素\">\n          <option value=\"union\">合并</option>\n          <option value=\"subtract\">减去</option>\n          <option value=\"intersect\">交叉</option>\n          <option value=\"xor\">异或</option>\n        </select></label>\n      </div>\n      <span class=\"cb-sep\"></span>\n      <span class=\"pb-read\">图层 <b id=\"pb-layer\">—</b></span>\n      <button class=\"cb-opt\" id=\"pb-raster\" hidden title=\"把这个矢量（SVG）图层按原尺寸栅格化成 PNG：之后可按像素容差填充、布尔运算、裁剪；PNG 和 SVG 备份至原始图目录\">转位图</button>\n      <button class=\"cb-opt\" id=\"pb-undo\" title=\"撤销上一笔（画笔/橡皮擦/图形/填充/渐变）\">撤销笔触</button>\n    </div>\n    <div id=\"vec-bar\" hidden>\n      <span class=\"cb-label\" id=\"vec-bar-title\">选中图形</span>\n      <label class=\"pb-check\"><input type=\"checkbox\" id=\"vec-fill-on\" checked>填充</label>\n      <input type=\"color\" id=\"vec-fill\" value=\"#111111\" aria-label=\"填充颜色\" title=\"填充颜色\">\n      <label class=\"pb-check\"><input type=\"checkbox\" id=\"vec-stroke-on\">边框</label>\n      <input type=\"color\" id=\"vec-stroke\" value=\"#000000\" aria-label=\"边框颜色\" title=\"边框颜色\">\n      <label class=\"pb-field\">粗细<input id=\"vec-stroke-w\" type=\"number\" min=\"0\" max=\"200\" step=\"1\" value=\"2\" aria-label=\"边框粗细\"></label>\n      <label class=\"pb-field\">透明<input id=\"vec-opacity\" type=\"range\" min=\"5\" max=\"100\" step=\"5\" value=\"100\" aria-label=\"不透明度\"><b id=\"vec-opacity-v\">100</b></label>\n      <button class=\"cb-opt\" id=\"vec-done\" title=\"取消选中图形\">取消选中</button>\n    </div>\n    <div id=\"vec-bool-bar\" hidden>\n      <button class=\"cb-opt\" id=\"vec-group\" title=\"打组（Ctrl / ⌘ + G）\">打组</button>\n      <button class=\"cb-opt\" id=\"vec-ungroup\" title=\"取消编组（Ctrl / ⌘ + Shift + G）\">取消编组</button>\n      <button class=\"cb-opt\" id=\"vec-clear\">取消选择</button>\n      <span class=\"cb-label\" id=\"vec-bool-label\">布尔运算</span>\n      <button class=\"cb-opt\" data-vec-bool=\"union\" title=\"合并：多个图形并成一个\">合并</button>\n      <button class=\"cb-opt\" data-vec-bool=\"subtract\" title=\"减去：第一个图形减去其余\">减去</button>\n      <button class=\"cb-opt\" data-vec-bool=\"intersect\" title=\"交叉：只保留重叠部分\">交叉</button>\n      <button class=\"cb-opt\" data-vec-bool=\"xor\" title=\"异或：去掉重叠部分\">异或</button>\n      <span class=\"cb-hint\">打组后可整体移动、旋转和缩放</span>\n    </div>\n    <div id=\"text-bar\" hidden>\n      <div class=\"tb-main\">\n        <textarea id=\"tb-text\" rows=\"3\" spellcheck=\"false\" aria-label=\"文字内容\" placeholder=\"输入文字：Enter 换行 · Ctrl+Enter 落笔\"></textarea>\n        <div class=\"tb-controls\">\n          <div class=\"tb-line\">\n            <select id=\"tb-font\" aria-label=\"字体\" title=\"字体库：系统字体 + 开源字体（SIL OFL，可商用）\"></select>\n            <label class=\"pb-field\">字号<input id=\"tb-size\" type=\"number\" min=\"4\" max=\"800\" step=\"1\" value=\"64\" aria-label=\"字号（像素）\"></label>\n            <select id=\"tb-weight\" aria-label=\"字重\" title=\"字重\">\n              <option value=\"300\">细</option>\n              <option value=\"400\" selected>常规</option>\n              <option value=\"500\">中</option>\n              <option value=\"700\">粗</option>\n              <option value=\"900\">特粗</option>\n            </select>\n            <button class=\"tb-toggle\" id=\"tb-bold\" aria-pressed=\"false\" aria-label=\"粗体\" title=\"粗体（Ctrl+B）\">B</button>\n            <button class=\"tb-toggle\" id=\"tb-italic\" aria-pressed=\"false\" aria-label=\"斜体\" title=\"斜体（Ctrl+I）\">I</button>\n            <button class=\"tb-toggle\" id=\"tb-underline\" aria-pressed=\"false\" aria-label=\"下划线\" title=\"下划线（Ctrl+U）\">U</button>\n            <button class=\"tb-toggle\" id=\"tb-strike\" aria-pressed=\"false\" aria-label=\"删除线\" title=\"删除线\">S</button>\n            <span class=\"cb-sep\"></span>\n            <span class=\"cb-ratios\" role=\"group\" aria-label=\"对齐\">\n              <button class=\"cb-opt\" data-align=\"left\" aria-pressed=\"true\" title=\"左对齐\">左</button>\n              <button class=\"cb-opt\" data-align=\"center\" aria-pressed=\"false\" title=\"居中\">中</button>\n              <button class=\"cb-opt\" data-align=\"right\" aria-pressed=\"false\" title=\"右对齐\">右</button>\n            </span>\n          </div>\n          <div class=\"tb-line\">\n            <label class=\"pb-field\">字距<input id=\"tb-letter\" type=\"number\" min=\"-100\" max=\"300\" step=\"1\" value=\"0\" aria-label=\"字间距\"></label>\n            <label class=\"pb-field\">行高<input id=\"tb-line\" type=\"number\" min=\"0.6\" max=\"3\" step=\"0.05\" value=\"1.35\" aria-label=\"行高倍数\"></label>\n            <label class=\"pb-field\">描边<input id=\"tb-stroke-w\" type=\"number\" min=\"0\" max=\"80\" step=\"0.5\" value=\"0\" aria-label=\"描边粗细\"></label>\n            <label class=\"pb-field\">透明<input id=\"tb-opacity\" type=\"range\" min=\"5\" max=\"100\" step=\"5\" value=\"100\" aria-label=\"文字不透明度\"><b id=\"tb-opacity-v\">100</b></label>\n            <label class=\"pb-field\">旋转<input id=\"tb-rotate\" type=\"number\" min=\"-180\" max=\"180\" step=\"1\" value=\"0\" aria-label=\"旋转角度\"></label>\n          </div>\n        </div>\n      </div>\n      <div class=\"tb-foot\">\n        <button class=\"tb-swatch\" id=\"tb-fg\" title=\"文字颜色（前景色）\" aria-label=\"文字颜色\"></button>\n        <button class=\"tb-swatch\" id=\"tb-bg\" title=\"描边颜色（背景色）\" aria-label=\"描边颜色\"></button>\n        <button class=\"tb-swatch\" id=\"tb-shadow\" title=\"阴影颜色\" aria-label=\"阴影颜色\"></button>\n        <label class=\"pb-check\"><input type=\"checkbox\" id=\"tb-shadow-on\">阴影</label>\n        <label class=\"pb-field\">模糊<input id=\"tb-shadow-blur\" type=\"number\" min=\"0\" max=\"80\" step=\"1\" value=\"10\" aria-label=\"阴影模糊\"></label>\n        <label class=\"pb-field\">偏移<input id=\"tb-shadow-dx\" type=\"number\" min=\"-80\" max=\"80\" step=\"1\" value=\"0\" aria-label=\"阴影水平偏移\"><input id=\"tb-shadow-dy\" type=\"number\" min=\"-80\" max=\"80\" step=\"1\" value=\"6\" aria-label=\"阴影垂直偏移\"></label>\n        <span class=\"cb-sep\"></span>\n        <label class=\"pb-field\">运算<select id=\"tb-bool\" aria-label=\"与图层内已有像素的布尔运算\" title=\"同一图层内的布尔运算：减去=把文字从该层挖空\">\n          <option value=\"union\">合并</option>\n          <option value=\"subtract\">减去</option>\n          <option value=\"intersect\">交叉</option>\n          <option value=\"xor\">异或</option>\n        </select></label>\n        <button class=\"cb-opt\" id=\"tb-new\" title=\"新建一个文字框（也可在画布空白处点一下）\">新建</button>\n        <button class=\"cb-opt\" id=\"tb-del\" title=\"删除当前文字框（未落笔时直接丢弃）\">删除</button>\n        <button class=\"cb-opt\" id=\"tb-undo\" title=\"撤销上一笔落笔\">撤销笔触</button>\n        <button class=\"cb-apply\" id=\"tb-apply\" title=\"把文字写进图层像素（Ctrl+Enter）\">落笔 ⏎</button>\n        <span class=\"tb-state\" id=\"tb-font-state\">系统字体</span>\n      </div>\n    </div>\n    <div id=\"color-pop\" hidden>\n      <div class=\"cp-head\"><strong id=\"cp-title\">前景色</strong><button id=\"cp-close\" aria-label=\"关闭颜色面板\">×</button></div>\n      <div class=\"cp-body\">\n        <input type=\"color\" id=\"cp-native\" aria-label=\"取色器\">\n        <label class=\"cp-hex\"><span>#</span><input id=\"cp-hex\" maxlength=\"8\" spellcheck=\"false\" aria-label=\"十六进制颜色值\"></label>\n      </div>\n      <div class=\"cp-swatches\" id=\"cp-swatches\"></div>\n      <div class=\"cp-foot\">前景色：画笔 · 填充 · 图形填充<br>背景色：图形边框 · 渐变终点</div>\n    </div>\n    <div id=\"crop-bar\" hidden>\n      <span class=\"cb-label\">裁剪</span>\n      <div class=\"cb-ratios\" role=\"group\" aria-label=\"裁剪比例\">\n        <button class=\"cb-opt\" data-ratio=\"free\" aria-pressed=\"true\" title=\"自由比例\">自由</button>\n        <button class=\"cb-opt\" data-ratio=\"1\" aria-pressed=\"false\" title=\"1:1 方形\">1:1</button>\n        <button class=\"cb-opt\" data-ratio=\"1.3333333\" aria-pressed=\"false\" title=\"4:3 横向\">4:3</button>\n        <button class=\"cb-opt\" data-ratio=\"0.75\" aria-pressed=\"false\" title=\"3:4 纵向\">3:4</button>\n        <button class=\"cb-opt\" data-ratio=\"1.7777778\" aria-pressed=\"false\" title=\"16:9 宽屏\">16:9</button>\n        <button class=\"cb-opt\" data-ratio=\"0.5625\" aria-pressed=\"false\" title=\"9:16 竖屏\">9:16</button>\n        <button class=\"cb-opt\" data-ratio=\"1.5\" aria-pressed=\"false\" title=\"3:2 摄影\">3:2</button>\n        <button class=\"cb-opt\" data-ratio=\"0.6666667\" aria-pressed=\"false\" title=\"2:3 摄影竖幅\">2:3</button>\n      </div>\n      <span class=\"cb-sep\"></span>\n      <label class=\"cb-size\">尺寸<select id=\"crop-size\" aria-label=\"裁剪目标尺寸\">\n        <option value=\"\">画布全幅</option>\n        <option value=\"512x512\">512 × 512</option>\n        <option value=\"768x768\">768 × 768</option>\n        <option value=\"1024x1024\">1024 × 1024</option>\n        <option value=\"1024x1536\">1024 × 1536</option>\n        <option value=\"1536x1024\">1536 × 1024</option>\n        <option value=\"1080x1920\">1080 × 1920</option>\n        <option value=\"1920x1080\">1920 × 1080</option>\n      </select></label>\n      <span class=\"cb-dim\" id=\"crop-dim\">—</span>\n      <span class=\"cb-sep\"></span>\n      <button id=\"crop-apply\" class=\"cb-apply\" title=\"应用裁剪并同步画布尺寸（Enter）\">裁剪 ⏎</button>\n      <button id=\"crop-cancel\" class=\"cb-cancel\" title=\"退出裁剪（Esc）\">取消</button>\n    </div>\n    <div id=\"empty-state\" hidden><strong id=\"empty-title\">当前会话没有可显示的图片</strong><span id=\"empty-hint\">打开「项目库」继续编辑，或从「标签页管理」导入 JSON</span></div>\n  </div>\n  <div id=\"composer\">\n    <div class=\"composer-heading\"><span class=\"composer-label\">AI 生图</span><span id=\"edit-target\">选择图层或圈选区域后，在下方描述修改要求</span><span class=\"composer-shortcut\">Enter 生成 · Shift+Enter 换行</span></div>\n    <div class=\"c-row\"><textarea id=\"prompt\" aria-label=\"生成提示词\" placeholder=\"描述要生成或修改的内容，例如「把背景改成夜景」，圈选区域后仅修改选区内…\"></textarea><button id=\"send\"><svg viewBox=\"0 0 20 20\"><path d=\"m10 3 1.8 5.2L17 10l-5.2 1.8L10 17l-1.8-5.2L3 10l5.2-1.8z\"/></svg>生成</button></div>\n    <div class=\"composer-footer\"><span id=\"send-status\" role=\"status\" aria-live=\"polite\">就绪</span><span id=\"sel-info\" role=\"status\" aria-live=\"polite\">未选择区域</span></div>\n  </div>\n</main>\n<div id=\"statusbar\">\n  <span class=\"status-brand\">SeedreamKit 位图空间</span>\n  <button id=\"zoom-level\" title=\"点击恢复 100%\">100%</button>\n  <span class=\"status-sep\"></span>\n  <span id=\"status-dimensions\">—</span>\n  <span id=\"sync-status\">正在连接</span>\n</div>\n<div id=\"export-mask\" class=\"modal-mask\" hidden>\n  <div class=\"modal\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"export-title\">\n    <div class=\"modal-head\"><strong id=\"export-title\">导出图片</strong>\n      <button id=\"export-close\" class=\"icon-button\" aria-label=\"关闭\"><svg viewBox=\"0 0 20 20\"><path d=\"m5 5 10 10M15 5 5 15\"/></svg></button>\n    </div>\n    <div class=\"modal-body\">\n      <div class=\"field-row\">\n        <label class=\"field\"><span>格式</span>\n          <select id=\"export-format\">\n            <option value=\"png\">PNG · 无损 / 支持透明</option>\n            <option value=\"jpeg\">JPEG · 有损 / 体积小</option>\n            <option value=\"webp\">WebP · 现代压缩</option>\n          </select>\n        </label>\n        <label class=\"field\" id=\"quality-field\"><span>质量 <b id=\"quality-value\">92</b></span>\n          <input id=\"export-quality\" type=\"range\" min=\"40\" max=\"100\" step=\"1\" value=\"92\">\n        </label>\n      </div>\n      <div class=\"field-row\">\n        <label class=\"field\"><span>倍率</span>\n          <select id=\"export-scale\">\n            <option value=\"1\">1× · 画布原尺寸</option>\n            <option value=\"2\">2× · 高清</option>\n            <option value=\"0.5\">0.5× · 轻量</option>\n          </select>\n        </label>\n        <label class=\"field\"><span>背景</span>\n          <select id=\"export-bg\">\n            <option value=\"transparent\">透明</option>\n            <option value=\"white\">白色</option>\n            <option value=\"black\">黑色</option>\n            <option value=\"custom\">自定义颜色</option>\n          </select>\n        </label>\n      </div>\n      <div class=\"field-row\" id=\"bg-color-row\" hidden>\n        <label class=\"field wide\"><span>自定义背景</span><input id=\"export-bg-color\" type=\"color\" value=\"#ffffff\" style=\"height:26px;padding:2px 4px;\"></label>\n      </div>\n      <label class=\"field wide\"><span>文件名</span><input id=\"export-name\" type=\"text\" spellcheck=\"false\"></label>\n      <fieldset class=\"loc\">\n        <legend>存储位置</legend>\n        <label class=\"radio\"><input type=\"radio\" name=\"export-loc\" value=\"download\" checked> <span id=\"export-download-label\">本机下载目录</span></label>\n        <label class=\"radio\"><input type=\"radio\" name=\"export-loc\" value=\"picker\"> 选择保存位置…<small id=\"export-picked\">未选择</small></label>\n        <p class=\"hint-line\" id=\"export-loc-hint\">「选择保存位置」需要 Chrome / Edge 等支持文件系统访问的浏览器；不可用时自动回退到下载目录。</p>\n      </fieldset>\n      <div class=\"export-summary\" id=\"export-summary\">—</div>\n      <div class=\"hint-line\" id=\"export-progress\" role=\"status\"></div>\n    </div>\n    <div class=\"modal-foot\">\n      <button id=\"export-cancel\" class=\"text-button\">取消</button>\n      <button id=\"export-confirm\" class=\"text-button primary\">导出</button>\n    </div>\n  </div>\n</div>\n<div id=\"confirm-mask\" class=\"modal-mask\" hidden>\n  <div class=\"modal\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"confirm-title\" style=\"width:410px\">\n    <div class=\"modal-head\"><strong id=\"confirm-title\">确认</strong></div>\n    <div class=\"modal-body\">\n      <p id=\"confirm-text\" class=\"confirm-text\"></p>\n      <p id=\"confirm-warn\" class=\"confirm-warn\" hidden></p>\n    </div>\n    <div class=\"modal-foot\">\n      <button id=\"confirm-cancel\" class=\"text-button\">取消</button>\n      <button id=\"confirm-ok\" class=\"text-button danger\">确定</button>\n    </div>\n  </div>\n</div>\n<script>/*__KONVA__*/<\/script>\n<script>/*__APP_JS__*/<\/script>\n</body>\n</html>\n";
// app.js?raw
var app_default = "/* SeedreamKit 位图工作台 —— MCP Apps 2026-01-26 页面侧（Konva.js）\n *\n *  - 组图（sequence）：每张独立 PNG 一个标签页\n *  - 分层图（layer-stack）：一个标签页内按生成顺序像素级叠加，图层数恒等于 PNG 数\n *  - 底部对话框：每次生成都自动投递到 Agent 会话（选区坐标 + 操作图层 PNG + 提示词）\n *  - 选区工具：矩形 / 多边形 / 手绘；裁剪工具在第一组末尾，按选区裁画布与图层\n *  - 固定画布：画布尺寸由标签页决定且不可移动；图层可在画布内拖动，超出部分裁剪不显示\n *  - 箭头=选择/拖动图层，抓手=任意位置拖动画布视图；深色标尺常驻，随缩放平移联动\n *  - 图层面板自顶向下排列（最上层在最前），上移/下移与画面叠放方向一致\n */\n(() => {\n  \"use strict\";\n\n  const PROTOCOL_VERSION = \"2026-01-26\";\n  const $ = (id) => document.getElementById(id);\n  let nextId = 0;\n  const pending = new Map();\n  let queue = Promise.resolve();\n  let hostCapabilities = {};\n  let sessionHash = null;\n  let hostReady = false;\n  let disposed = false;\n  let standalone = false;\n  let state = null;\n  let pollTimer = null;\n\n  // ---- 宿主桥接 ----\n  window.addEventListener(\"message\", onMessage);\n\n  function post(msg, force = false) {\n    if (disposed && !force) return;\n    window.parent.postMessage(msg, \"*\");\n  }\n\n  function send(method, params = {}, timeout = 9000) {\n    if (disposed) return Promise.reject(new Error(\"工作台已关闭\"));\n    const id = ++nextId;\n    return new Promise((resolve, reject) => {\n      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`请求超时：${method}`)); }, timeout);\n      pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); }, timer });\n      post({ jsonrpc: \"2.0\", id, method, params });\n    });\n  }\n\n  function request(method, params = {}, timeout = 9000) {\n    const run = () => send(method, params, timeout);\n    const p = queue.then(run, run);\n    // 串行队列只记录完成状态，不保留上一份完整图层数据。\n    queue = p.then(() => {}, () => {});\n    return p;\n  }\n\n  async function rpcTool(name, args = {}, timeout) {\n    const r = await request(\"tools/call\", { name, arguments: args }, timeout);\n    if (r?.isError) throw new Error(r.content?.map(c => c.text).join(\"\\n\") || name + \" 失败\");\n    return r;\n  }\n\n  // 仅保留最近读取的编码数据，不缓存解码图、画布或可变的图层对象。\n  function createPixelCache(scope, limit = 32 * 1024 * 1024) {\n    const entries = new Map();\n    let used = 0;\n    function remove(index) {\n      const entry = entries.get(index);\n      if (!entry) return;\n      entries.delete(index);\n      used -= entry.src.length;\n    }\n    return {\n      scope,\n      get({index, fileName, stamp}) {\n        const entry = entries.get(index);\n        if (!entry || entry.fileName !== fileName || entry.stamp !== stamp) return;\n        entries.delete(index);\n        entries.set(index, entry);\n        return entry.src;\n      },\n      put({index, fileName, stamp, src}) {\n        remove(index);\n        if (!scope || src.length > limit) return;\n        while (used + src.length > limit) remove(entries.keys().next().value);\n        entries.set(index, {fileName, stamp, src});\n        used += src.length;\n      }\n    };\n  }\n  let pixelCache = null;\n\n  async function loadPixels(s, isCurrent = () => true) {\n    if (!s?.layers || s.pixelsLoaded !== false) return;\n    if (!pixelCache || pixelCache.scope !== s.sessionHash) pixelCache = createPixelCache(s.sessionHash);\n    const cache = pixelCache;\n    const prior = state && state.sessionHash === s.sessionHash ? state.layers : [];\n    const visible = new Set(s.documents?.find(d => d.id === s.activeDocumentId)?.layerIndexes || []);\n    const pending = s.layers.filter(l => visible.has(l.index));\n    async function worker() {\n      while (pending.length && !disposed && isCurrent()) {\n        const l = pending.shift();\n        if (l.svg) {\n          l.src = \"data:image/svg+xml;charset=utf-8,\" + encodeURIComponent(l.svg);\n          continue;\n        }\n        if (!l.stamp) continue;\n        const cached = prior.find(p => p.index === l.index && p.fileName === l.fileName && p.stamp === l.stamp);\n        const src = cached?.src || cache.get(l);\n        if (src) { l.src = src; continue; }\n        try {\n          const parts = [];\n          let offset = 0;\n          do {\n            if (disposed || !isCurrent()) return;\n            const { structuredContent: chunk } = await rpcTool(\"read_bitmap_chunk\", {\n              sessionHash: s.sessionHash, index: l.index, stamp: l.stamp, offset\n            });\n            if (disposed || !isCurrent()) return;\n            parts.push(chunk.data);\n            offset = chunk.next;\n          } while (offset != null);\n          l.src = \"data:\" + l.mime + \";base64,\" + parts.join(\"\");\n          cache.put(l);\n        } catch (error) {\n          (s.warnings ||= []).push(l.fileName + \" 加载失败：\" + error.message);\n          l.stamp = null; // retry on next poll\n        }\n      }\n    }\n    // 宿主请求本身串行。一次只排入一个分块，切页时不再等待旧图层排队。\n    await worker();\n    if (!disposed && isCurrent()) s.pixelsLoaded = true;\n  }\n\n  async function callTool(name, args = {}, timeout) {\n    const r = await rpcTool(name, { ...(sessionHash ? { sessionHash } : {}), ...args }, timeout);\n    if (state && r.structuredContent?.history && r.structuredContent.sessionHash===sessionHash) {\n      state.history=r.structuredContent.history; updateHistoryButtons();\n    }\n    await loadPixels(r.structuredContent);\n    return r;\n  }\n\n  function onMessage(e) {\n    if (e.source !== window.parent) return;\n    const m = e.data;\n    if (!m || typeof m !== \"object\" || m.jsonrpc !== \"2.0\") return;\n    if (m.id !== undefined && m.method === \"ui/resource-teardown\") {\n      cleanup();\n      post({ jsonrpc: \"2.0\", id: m.id, result: {} }, true);\n      return;\n    }\n    if (m.id !== undefined && pending.has(m.id)) {\n      const p = pending.get(m.id);\n      pending.delete(m.id);\n      if (m.error) p.reject(new Error(m.error?.message || `宿主错误：${m.error?.code ?? \"\"}`));\n      else p.resolve(m.result);\n      return;\n    }\n    if (m.method) handleNotification(m.method, m.params || {});\n  }\n\n  function handleNotification(method, params) {\n    switch (method) {\n      case \"ui/notifications/tool-result\": {\n        if (params?.isError) break;\n        const sc = params?.structuredContent;\n        if (!sc) break;\n        // 生图回执只带文档模型结构（像素已落盘、在模型里）：按模型重新加载，不用回执里的图层。\n        if (sc.generation) {\n          const g = sc.generation;\n          const n = g.replaced ? 1 : (g.created?.length || 0);\n          setSendStatus(g.replaced ? \"已落盘并替换图层，正在从文档模型加载…\" : `已落盘 ${n} 张，正在从文档模型加载…`);\n          refresh()\n            .then(() => setSendStatus(g.replaced ? \"已落盘 · 图层已更新\" : `已落盘 · 新建 ${n} 个标签页`))\n            .catch(() => setSendStatus(\"图片已落盘，加载失败，点刷新重试\"));\n          break;\n        }\n        if (tabSwitch) break;\n        if (sc.layers && sc.pixelsLoaded === false) refresh().catch(e => setSendStatus(e.message));\n        else if (sc.layers) applyState(sc);\n        break;\n      }\n      case \"ui/notifications/host-context-changed\":\n        if (params?.theme === \"light\" || params?.theme === \"dark\") document.documentElement.dataset.theme = params.theme;\n        break;\n      default: break;\n    }\n  }\n\n  function cleanup() {\n    disposed = true;\n    ++renderEpoch;\n    ++refreshId;\n    renderAbort?.abort();\n    if (pollTimer) clearInterval(pollTimer);\n    pollTimer = null;\n    window.removeEventListener(\"message\", onMessage);\n    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(\"页面实例已关闭\")); }\n    pending.clear();\n    pixelCache = null;\n    releaseLayerImages();\n    if (stage) stage.destroy();\n    stage = null; imageLayer = null; uiLayer = null; cropGroup = null; cropDrag = null;\n  }\n\n  const folderDialog=$(\"folder-dialog\");\n  let folderBusy=false, folderMode=\"open\";\n  function renderFolderState(s){\n    $(\"folder-open\").hidden=standalone;\n    if(standalone)return;\n    $(\"folder-open\").title=s.workingDirectory?\"当前项目：\"+s.workingDirectory:\"打开已有本地项目（需含项目 JSON）\";\n    $(\"empty-title\").textContent=s.requiresFolder?\"尚未打开本地项目\":\"当前没有可显示的图片\";\n    $(\"empty-hint\").textContent=s.requiresFolder\n      ?(s.folderError?\"原项目不可用，可从顶部「打开项目」重新指定路径\":\"用「新建项目」建空文件夹项目，或用「打开项目」打开已有项目；「会话项目」回到 Agent 会话目录\")\n      :\"顶部「会话项目」可切回 Agent 会话目录，或点标签条上的 ＋ 新建子项目\";\n  }\n  /** 新建/打开共用一个目录对话框，只是校验规则和文案不同。 */\n  function showFolder(mode=\"open\",error=\"\"){\n    folderMode=mode===\"create\"?\"create\":\"open\";\n    $(\"folder-title\").textContent=folderMode===\"create\"?\"新建项目\":\"打开项目\";\n    $(\"folder-desc\").textContent=folderMode===\"create\"\n      ?\"选择一个空文件夹，在其中建立 seedream.project.json 和 .seedream 数据目录。文件夹里已有内容时不会新建。\"\n      :\"选择含 seedream.project.json 的项目文件夹；没有项目文件的文件夹无法打开。\";\n    $(\"folder-submit\").textContent=folderMode===\"create\"?\"新建项目\":\"打开项目\";\n    $(\"folder-error\").textContent=error;\n    $(\"folder-cancel\").hidden=false;\n    if(folderMode===\"create\")$(\"folder-path\").value=\"\";\n    else if(!folderDialog.open)$(\"folder-path\").value=state?.workingDirectory||\"\";\n    if(!folderDialog.open)folderDialog.showModal();\n  }\n  folderDialog.oncancel=e=>{if(folderBusy)e.preventDefault();};\n  $(\"folder-open\").onclick=()=>showFolder(\"open\",state?.folderError);\n  $(\"new-project\").onclick=()=>showFolder(\"create\");\n  $(\"folder-cancel\").onclick=()=>folderDialog.close();\n  async function folderAction(action){\n    if(folderBusy)return;\n    folderBusy=true;\n    ++refreshId;refreshing=false;\n    $(\"folder-error\").textContent=\"\";\n    for(const el of $(\"folder-form\").elements)el.disabled=true;\n    try{\n      let directory;\n      if(action===\"browse\"){\n        const r=await request(\"tools/call\",{name:\"pick_bitmap_folder\",arguments:{}},120000);\n        if(r?.isError)throw Error(r.content?.[0]?.text||\"无法打开文件夹选择器\");\n        directory=r?.structuredContent?.directory;\n        if(!directory)return;\n        $(\"folder-path\").value=directory;\n        action=folderMode;\n      }else{\n        directory=$(\"folder-path\").value.trim().replace(/^\"|\"$/g,\"\");\n      }\n      if(action!==\"legacy\"&&!directory)throw Error(\"请选择文件夹或填写完整路径\");\n      if(text.items.length)await bakeTexts({reason:\"save\"});\n      if(tool)setTool(null);\n      const r=await rpcTool(\"bitmap_workspace\",{action,directory});\n      const s=r.structuredContent;\n      await loadPixels(s);\n      applyState(s);\n      folderDialog.close();\n      setSendStatus(action===\"create\"?\"已新建项目 \"+s.workingDirectory\n        :s.workingDirectory?\"已打开 \"+s.workingDirectory:\"已返回 Agent 会话目录\");\n    }catch(e){\n      const prefix=folderMode===\"create\"?\"新建失败：\":\"打开失败：\";\n      const text=e.message||\"未知错误\";\n      $(\"folder-error\").textContent=text.startsWith(prefix)?text:prefix+text;\n    }\n    finally{folderBusy=false;for(const el of $(\"folder-form\").elements)el.disabled=false;}\n  }\n  $(\"folder-browse\").onclick=()=>folderAction(\"browse\");\n  $(\"folder-form\").onsubmit=e=>{e.preventDefault();folderAction(folderMode);};\n\n  async function boot() {\n    // 独立预览模式：宿主预置 window.__BITMAP_PREVIEW_STATE__ 时直接渲染，跳过桥接。\n    if (window.__BITMAP_PREVIEW_STATE__) {\n      standalone = true;\n      hostReady = false;\n      applyState(window.__BITMAP_PREVIEW_STATE__);\n      $(\"sync-status\").textContent = \"独立预览\";\n      $(\"sync-status\").classList.add(\"ready\");\n      setTimeout(() => fitView(), 160);\n      return;\n    }\n    try {\n      const r = await request(\"ui/initialize\", {\n        protocolVersion: PROTOCOL_VERSION,\n        appInfo: { name: \"SeedreamKit Bitmap\", version: \"1.0.0\" },\n        clientInfo: { name: \"SeedreamKit Bitmap\", version: \"1.0.0\" },\n        appCapabilities: { availableDisplayModes: [\"fullscreen\"] },\n        capabilities: {},\n      });\n      hostCapabilities = r?.hostCapabilities || {};\n      post({ jsonrpc: \"2.0\", method: \"ui/notifications/initialized\" });\n      hostReady = true;\n      $(\"sync-status\").textContent = \"实时连接\";\n      $(\"sync-status\").classList.add(\"ready\");\n      await refresh().catch(e => setSendStatus(\"读取工作台失败：\" + e.message));\n      startPoll();\n    } catch (e) {\n      $(\"sync-status\").textContent = \"连接未完成\";\n      setSendStatus(`无法连接宿主：${e.message}`);\n      enableStandalone();\n    }\n  }\n\n  let refreshing = false;\n  let refreshId = 0;\n  async function refresh(poll = false) {\n    if (layerEditor && !layerEditor.isConnected) layerEditor = null;\n    if(folderBusy || tabSwitch || disposed)return;\n    if (poll && ($(\"layers\").querySelector(\".layer-opacity input:active\") || opacityWrites || blendBusy || selectionPending || drawing || selection?.closed===false || paint.session?.drawing || groupBusy || $(\"studio\").open || refreshing || layerDrag || vecDrag || transformer?.isTransforming() || vecTransform?.isTransforming() || projects.open || layerEditor)) return;\n    const id = ++refreshId;\n    refreshing = true;\n    try {\n      // Follow the shared selection, including changes made by another client.\n      const s = (await rpcTool(\"get_bitmap_state\")).structuredContent;\n      if (!s?.layers || id !== refreshId) return;\n      if (poll && s.folderError===state?.folderError && s.workingDirectory===state?.workingDirectory && s.workspaceMode===state?.workspaceMode && s.revision === state?.revision && s.sessionHash === state?.sessionHash &&\n          s.activeDocumentId === state?.activeDocumentId &&\n          JSON.stringify(s.documents) === JSON.stringify(state.documents) &&\n          JSON.stringify(s.archivedDocuments) === JSON.stringify(state.archivedDocuments) && s.layers.length === state.layers.length &&\n          s.layers.every((l, i) => l.name === state.layers[i].name && l.stamp === state.layers[i].stamp && l.index === state.layers[i].index)) return;\n      await loadPixels(s, () => id === refreshId);\n      if (id === refreshId && !disposed) applyState(s);\n    } finally { if (id === refreshId) refreshing = false; }\n  }\n\n  function startPoll() {\n    if (pollTimer) clearInterval(pollTimer);\n    pollTimer = setInterval(() => {\n      if (!disposed && !sending) refresh(true).catch(() => {});\n    }, 3000);\n  }\n\n  async function refreshFromCall() { await refresh(); }\n\n  // ---- 文档（标签页）与图层选择 ----\n  let activeDocId = null;\n  let selectedIndex = null;   // images.json 原始下标，重排不影响\n  let tool = null;            // null | pan | rect | poly | free\n  let flatten = false;\n  let checker = true;\n  let sending = false;\n  // 独立预览没有宿主历史栈，用本地快照实现撤销/重做（只含可编辑视图状态）。\n  let localHistory = { past: [], future: [] };\n\n  function currentDoc() {\n    const docs = state?.documents || [];\n    return docs.find((d) => d.id === activeDocId) || docs[0] || null;\n  }\n  function findLayer(index) { return (state?.layers || []).find((l) => l.index === index) || null; }\n  function docLayers() {\n    const d = currentDoc();\n    if (!d) return [];\n    return (d.layerIndexes || []).map(findLayer).filter(Boolean);\n  }\n\n  // ---- Konva 画布 ----\n  let stage = null;\n  let imageLayer = null;\n  let uiLayer = null;\n  let canvasGroup = null;     // 固定画布：clip 到画布尺寸，画布外内容不显示\n  let surfaceLayer=null;\n  let canvasSurface = null;   // 画布底纹（棋盘 / 纯色）\n  let canvasFrame = null;     // 画布边界\n  let checkerPattern = null;\n  let transformer = null;\n  let layerNodes = new Map();  // index -> Konva.Image\n  let selectionNode = null;\n  let drag = null;             // 抓手 / 空白处平移视口\n  let suppressLayerClick = false;\n  let layerDrag = null;        // 选择工具下拖动图层在画布内的位置\n  let drawing = false;\n  let selection = null;       // { kind, points:[[x,y]], bbox?, closed? }\n  let selectionPending=0,selectionSerial=0,selectionRevision=0;\n  function syncPixelSelection(region){\n    const doc=activeDocId, scope=sessionHash, serial=++selectionSerial;\n    if(state)state.selection=region?{documentId:doc,region}:null;\n    if(standalone||!doc||!scope)return;\n    ++refreshId;refreshing=false;selectionPending++;\n    rpcTool(\"set_bitmap_selection\",{sessionHash:scope,documentId:doc,region}).then(r=>{\n      if(serial!==selectionSerial || doc!==activeDocId || scope!==sessionHash)return;\n      const sc=r.structuredContent;\n      selectionRevision=sc?.revision||0;\n      if(state&&sc?.history){state.history=sc.history;updateHistoryButtons();}\n    }).catch(e=>{\n      if(serial===selectionSerial)setSendStatus(\"同步选区失败，\"+e.message);\n    }).finally(()=>{selectionPending--;});\n  }\n  function selectionLayer(){\n    return findLayer(selectedIndex)||docLayers().filter(l=>layerShown(l)&&!l.effects?.stackAdjustment).at(-1);\n  }\n  function selectionRing(s){\n    if(s.kind!==\"rect\")return s.points;\n    const [[x,y],[r,b]]=s.points;\n    return [[x,y],[r,y],[r,b],[x,b]];\n  }\n  let lastPolyDown = { t: 0, x: 0, y: 0 };\n  let canvasSize = { w: 0, h: 0 };\n  // 裁剪工具：画布内可拖拽的裁剪框（画布像素坐标）。Enter 应用并同步画布尺寸，Esc 取消。\n  let cropMode = false;\n  let cropRect = null;        // { x, y, w, h }\n  let cropRatio = null;       // null = 自由比例；number = 宽 / 高\n  let cropDrag = null;        // { dir, start:[x,y], orig:{...}, prev:{...} }\n  let cropGroup = null;\n  const CROP_MIN = 8;\n  const CROP_HANDLES = [\"nw\", \"n\", \"ne\", \"e\", \"se\", \"s\", \"sw\", \"w\"];\n  const CROP_CURSORS = { nw: \"nwse-resize\", se: \"nwse-resize\", ne: \"nesw-resize\", sw: \"nesw-resize\", n: \"ns-resize\", s: \"ns-resize\", e: \"ew-resize\", w: \"ew-resize\", move: \"move\" };\n\n  function toLocal(pointer) {\n    if (!pointer || !stage) return null;\n    const s = stage.scaleX() || 1;\n    return [(pointer.x - stage.x()) / s, (pointer.y - stage.y()) / s];\n  }\n\n  /** 画布内的棋盘底纹，随画布一起缩放平移；画布外由 workspace 的深灰背景区分。 */\n  function makeCheckerPattern() {\n    const c = document.createElement(\"canvas\");\n    c.width = 16; c.height = 16;\n    const ctx = c.getContext(\"2d\");\n    ctx.fillStyle = \"#ffffff\"; ctx.fillRect(0, 0, 16, 16);\n    ctx.fillStyle = \"#dedede\"; ctx.fillRect(0, 0, 8, 8); ctx.fillRect(8, 8, 8, 8);\n    return c;\n  }\n\n  // ---- 图层视觉：影调（LUT + HSV）、混合模式、缩放旋转 ----\n  // 算法与 store.mjs 的 buildChannelLut/applyAdjustmentsToBuffer 一致，保证渲染与合并结果对齐。\n  const BLEND_MAP = {\n    normal: \"source-over\", multiply: \"multiply\", screen: \"screen\", overlay: \"overlay\",\n    darken: \"darken\", lighten: \"lighten\", \"color-dodge\": \"color-dodge\", \"color-burn\": \"color-burn\",\n    \"hard-light\": \"hard-light\", \"soft-light\": \"soft-light\", difference: \"difference\", exclusion: \"exclusion\",\n  };\n  const BLEND_NAMES = {\n    normal:\"正常\",multiply:\"正片叠底\",screen:\"滤色\",overlay:\"叠加\",darken:\"变暗\",lighten:\"变亮\",\n    \"color-dodge\":\"颜色减淡\",\"color-burn\":\"颜色加深\",\"hard-light\":\"强光\",\"soft-light\":\"柔光\",difference:\"差值\",exclusion:\"排除\"\n  };\n  const blendSelect=$(\"layer-blend\");\n  for(const mode of Object.keys(BLEND_MAP))blendSelect.add(new Option(BLEND_NAMES[mode],mode));\n  let blendBusy=false;\n  function syncBlend(){\n    const l=findLayer(selectedIndex);\n    blendSelect.value=l?.blend||\"normal\";\n    blendSelect.disabled=blendBusy||!l||l.locked||!!l.effects?.stackAdjustment;\n  }\n  blendSelect.addEventListener(\"change\",async()=>{\n    const l=findLayer(selectedIndex),mode=blendSelect.value;\n    if(!l||l.locked||l.effects?.stackAdjustment||blendBusy||l.blend===mode){syncBlend();return;}\n    const old=l.blend,scope=sessionHash,doc=activeDocId;\n    if(standalone)pushLocalEdit();\n    ++refreshId;refreshing=false;blendBusy=true;\n    const show=value=>{\n      l.blend=value;\n      const node=layerNodes.get(l.index);\n      (node?.clipGroup||node)?.globalCompositeOperation(BLEND_MAP[value]||\"source-over\");\n      imageLayer?.batchDraw();\n      for(const row of docLayers())delete row.report;\n      renderPanel();\n    };\n    try{\n      show(mode);\n      if(!standalone)await callTool(\"set_layer_blend\",{index:l.index,mode});\n      if(scope===sessionHash&&doc===activeDocId)setSendStatus(\"「\"+l.name+\"」混合模式 · \"+BLEND_NAMES[mode]);\n    }catch(error){\n      if(l===findLayer(l.index))show(old);\n      setSendStatus(\"混合模式未保存，\"+error.message);\n    }finally{blendBusy=false;syncBlend();blendSelect.blur();}\n  });\n  const clamp01 = (v) => Math.min(1, Math.max(0, v));\n\n  function evalCurve(pts, x) {\n    if (x <= pts[0][0]) return pts[0][1];\n    for (let i = 1; i < pts.length; i++) {\n      const [x0, y0] = pts[i - 1];\n      const [x1, y1] = pts[i];\n      if (x <= x1) return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);\n    }\n    return pts[pts.length - 1][1];\n  }\n\n  function layerLut(adj) {\n    const lv = adj.levels || null, curves = adj.curves || null;\n    const gamma = adj.gamma ?? 1, bright = adj.brightness ?? 0, contrast = adj.contrast ?? 0;\n    const lut = new Uint8ClampedArray(256);\n    for (let i = 0; i < 256; i++) {\n      let v = i / 255;\n      if (lv) {\n        v = clamp01((v - lv.black) / Math.max(1e-6, lv.white - lv.black));\n        v = Math.pow(v, 1 / (lv.gamma ?? 1));\n      }\n      if (curves) v = evalCurve(curves, clamp01(v));\n      v = Math.pow(clamp01(v), 1 / gamma);\n      v += bright;\n      if (contrast) v = (v - 0.5) * (1 + contrast) + 0.5;\n      if (adj.invert) v = 1 - v;\n      lut[i] = Math.round(clamp01(v) * 255);\n    }\n    return lut;\n  }\n\n  function hasPixelWork(adj) {\n    if (!adj) return false;\n    if (adj.saturation || adj.hue || adj.grayscale) return true;\n    const lut = layerLut(adj);\n    for (let i = 0; i < 256; i++) if (lut[i] !== i) return true;\n    return false;\n  }\n\n  function rgbToHsv(r, g, b) {\n    const rn = r / 255, gn = g / 255, bn = b / 255;\n    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;\n    let h = 0;\n    if (d) {\n      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;\n      else if (max === gn) h = ((bn - rn) / d + 2) / 6;\n      else h = ((rn - gn) / d + 4) / 6;\n    }\n    return [h, max ? d / max : 0, max];\n  }\n\n  function hsvToRgb(h, s, v) {\n    const i = Math.floor(h * 6), f = h * 6 - i;\n    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);\n    const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];\n    return rgb.map((x) => Math.round(clamp01(x) * 255));\n  }\n\n  /** Konva 自定义滤镜：LUT（色阶/曲线/伽马/亮度/对比度/反相）+ 饱和度/色相/去色。 */\n  function adjustmentFilter(adj,mask,layer,amount=1,stencil=null) {\n    const lut = layerLut(adj);\n    const identity = Array.prototype.every.call(lut, (v, i) => v === i);\n    const sat = adj.saturation || 0, hue = adj.hue || 0, gray = !!adj.grayscale;\n    return function filter(imageData) {\n      const d = imageData.data;\n      const alpha=stencil || (mask?.enabled?maskStencil(mask,layer,imageData).getContext(\"2d\").getImageData(0,0,imageData.width,imageData.height).data:null);\n      for (let i = 0; i < d.length; i += 4) {\n        let r = identity ? d[i] : lut[d[i]];\n        let g = identity ? d[i + 1] : lut[d[i + 1]];\n        let b = identity ? d[i + 2] : lut[d[i + 2]];\n        if (gray) {\n          const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);\n          r = g = b = y;\n        } else if (sat || hue) {\n          const [h0, s0, v0] = rgbToHsv(r, g, b);\n          const h = (((h0 + hue / 360) % 1) + 1) % 1;\n          [r, g, b] = hsvToRgb(h, clamp01(s0 * (1 + sat)), v0);\n        }\n        if(alpha || amount!==1){\n          const weight=amount*(alpha?(mask.invert?255-alpha[i+3]:alpha[i+3])/255:1);\n          r=d[i]+(r-d[i])*weight;g=d[i+1]+(g-d[i+1])*weight;b=d[i+2]+(b-d[i+2])*weight;\n        }\n        d[i] = r; d[i + 1] = g; d[i + 2] = b;\n      }\n    };\n  }\n\n  /** 把混合模式与影调挂到 Konva 节点上（有滤镜时必须 cache）。 */\n  function applyLayerVisual(node, l) {\n    const adj = l.adjustments || null;\n    const filters = [];\n    if (hasPixelWork(adj)) filters.push(adjustmentFilter(adj));\n    if (adj && adj.blur > 0) { node.blurRadius(adj.blur); filters.push(Konva.Filters.Blur); }\n    if (adj && adj.sharpen > 0) filters.push(Konva.Filters.Sharpen);\n    for (const a of l.effects?.adjustments || []) if (a.enabled) {\n      filters.push(adjustmentFilter(a.values,a.mask,l));\n    }\n    node.filters(filters);\n    (node.clipGroup||node).globalCompositeOperation(BLEND_MAP[l.blend] || \"source-over\");\n    try { if (filters.length) node.cache({pixelRatio:1,x:0,y:0,width:node.width(),height:node.height()}); else node.clearCache(); } catch { /* 图片未就绪时忽略 */ }\n  }\n\n  function syncLayerHandles(){\n    if(!transformer)return;\n    const l=findLayer(selectedIndex),node=layerNodes.get(selectedIndex);\n    const allowed=!tool && node && node.visible() && l && !l.locked && !l.effects?.stackAdjustment;\n    transformer.nodes(allowed?[node]:[]);\n    uiLayer?.batchDraw();\n  }\n\n  async function commitLayerTransform(node,index){\n    const layer=findLayer(index);\n    if(!layer || layer.locked || layerNodes.get(index)!==node)return;\n    const scope=sessionHash, doc=activeDocId;\n    const args={index, x:round1(node.x()-node.width()/2), y:round1(node.y()-node.height()/2),\n      rotation:round1(node.rotation()),scaleX:Math.min(20,Math.max(.01,node.scaleX())),scaleY:Math.min(20,Math.max(.01,node.scaleY()))};\n    if(standalone)pushLocalEdit();\n    const previous={offsetX:layer.offsetX,offsetY:layer.offsetY,rotation:layer.rotation,scaleX:layer.scaleX,scaleY:layer.scaleY};\n    Object.assign(layer,{offsetX:args.x,offsetY:args.y,rotation:args.rotation,scaleX:args.scaleX,scaleY:args.scaleY});\n    node.setAttrs({x:args.x+node.width()/2,y:args.y+node.height()/2,rotation:args.rotation,scaleX:args.scaleX,scaleY:args.scaleY});\n    for(const item of docLayers())delete item.report;\n    renderPanel();\n    if(standalone)return;\n    try{\n      await callTool(\"set_layer_transform\",args);\n    }catch(error){\n      if(scope===sessionHash&&doc===activeDocId&&layer===findLayer(index)){\n        Object.assign(layer,previous);renderPanel();await renderLayers();\n        setSendStatus(\"图层变换未保存：\"+error.message);\n      }\n    }\n  }\n\n  function ensureStage() {\n    if (stage) return;\n    cropGroup = null;\n    const host = $(\"stage-host\");\n    stage = new Konva.Stage({ container: host, width: host.clientWidth || 800, height: host.clientHeight || 600 });\n    imageLayer = new Konva.Layer();\n    uiLayer = new Konva.Layer();\n    surfaceLayer=new Konva.Layer();\n    stage.add(surfaceLayer,imageLayer, uiLayer);\n    checkerPattern = makeCheckerPattern();\n    transformer = new Konva.Transformer({\n      rotateEnabled:true,resizeEnabled:true,keepRatio:true,flipEnabled:false,ignoreStroke:true,\n      anchorSize:8,anchorStroke:\"#8daeff\",anchorFill:\"#1f2a3d\",rotateAnchorOffset:22,\n      borderStroke:\"#8daeff\",borderStrokeWidth:1.5,strokeScaleEnabled:false,\n      boundBoxFunc:(old,box)=>box.width<2||box.height<2?old:box,\n    });\n    uiLayer.add(transformer);\n    transformer.on(\"transformstart\",()=>{++refreshId;refreshing=false;layerDrag=null;drag=null;});\n    transformer.on(\"transformend\",()=>{\n      const node=transformer.nodes()[0];\n      if(node)commitLayerTransform(node,Number(node.id().slice(6))).catch(e=>setSendStatus(e.message));\n    });\n\n    stage.on(\"wheel\", (e) => {\n      e.evt.preventDefault();\n      const old = stage.scaleX();\n      const pointer = stage.getPointerPosition();\n      if (!pointer) return;\n      const dir = e.evt.deltaY > 0 ? -1 : 1;\n      const factor = dir > 0 ? 1.08 : 1 / 1.08;\n      const next = Math.max(0.05, Math.min(8, old * factor));\n      const mousePointTo = { x: (pointer.x - stage.x()) / old, y: (pointer.y - stage.y()) / old };\n      stage.scale({ x: next, y: next });\n      stage.position({ x: pointer.x - mousePointTo.x * next, y: pointer.y - mousePointTo.y * next });\n      updateZoom(); saveView();\n    });\n\n    stage.on(\"mousedown touchstart\", (e) => {\n      const p = stage.getPointerPosition();\n      if (!p) return;\n      if(transformer.isAncestorOf(e.target)||vecTransform?.isAncestorOf(e.target)||e.target.name?.()===\"vec-vertex\")return;\n      const local = toLocal(p);\n      if (tool === \"pick\") {\n        const target=selectionLayer();\n        if(groupBusy)return;\n        if(!target||!layerShown(target)||target.effects?.stackAdjustment){\n          setSendStatus(\"请选择可见的内容图层\"); return;\n        }\n        if(target.index!==selectedIndex)selectLayer(target.index);\n        const hit=target.format===\"svg\" ? vecPickAt(p,target) : null;\n        const additive=!!(e.evt?.shiftKey||e.evt?.ctrlKey||e.evt?.metaKey);\n        if(hit){\n          if(selection)clearSelection();\n          if(additive||!canTransformObjects(vecSelectedElements())||!vecSelectedElements().some(it=>it.el.id===hit.el.id))\n            selectVectorElement(hit.layer.index, hit.el.id, additive);\n          const items=vecSelectedElements(),ready=canTransformObjects(items);\n          vecDrag=!additive&&ready ? {layerIndex:hit.layer.index,elementId:hit.el.id,startLocal:hit.local,dx:0,dy:0} : null;\n          setSendStatus(!items.length?\"已取消选择\":ready?\n            (items.length>1?\"已选中组 · \"+items.length+\" 个对象\":\"已选中 \"+hit.el.id)+\" · 拖动移动，手柄旋转和缩放\":\n            \"已选中 \"+items.length+\" 个对象，打组后可一起变换\");\n          e.evt.preventDefault?.();\n          return;\n        }\n        if(!additive)clearVectorSelection();\n        onSelectionDown(e,p,local);\n        return;\n      }\n      if (tool === \"text\") {\n        // 文字落笔在图层像素空间，取点必须用图层逆变换（旋转/缩放的图层才不会放偏）\n        onTextDown(e, paintLocalPoint() || local);\n        return;\n      }\n      if (tool === \"shape\" && paint.shape?.kind === \"polygon\" && paint.session?.vector) {\n        addPolygonVertex(local);\n        return;\n      }\n      if (PAINT_TOOLS.includes(tool)) {\n        if(tool===\"brush\" && maskTarget){beginMask();return;}\n        startStroke();\n        return;\n      }\n      if (tool === \"crop\") {\n        onCropDown(e, local);\n        return;\n      }\n      if (tool === \"rect\" || tool === \"poly\" || tool === \"free\") {\n        onSelectionDown(e, p, local);\n        return;\n      }\n      if (e.evt.touches?.length > 1) return;\n      const name = e.target.name();\n      // 只在按下时判断画布边界，拖动图层越界仍保持原操作。\n      if (!tool && canvasSize.w > 0 && canvasSize.h > 0 &&\n          (e.evt.button ?? 0) === 0 &&\n          (local[0] < 0 || local[1] < 0 || local[0] >= canvasSize.w || local[1] >= canvasSize.h)) {\n        setTool(\"pan\");\n      }\n      // Konva.Image 的矩形命中区包含透明像素。按下时固定拖动目标，单击才允许改选。\n      suppressLayerClick = false;\n      if (!tool && (name === \"bitmap-layer\" || name === \"canvas-surface\")) {\n        const selected=layerNodes.get(selectedIndex);\n        const point=selected?.visible()&&!findLayer(selectedIndex)?.effects?.stackAdjustment?vecLocalOf(selected,p):null;\n        const active=point&&point[0]>=0&&point[1]>=0&&point[0]<=selected.width()&&point[1]<=selected.height()?selected:null;\n        const node = active || (name === \"bitmap-layer\" ? e.target : null);\n        if (node) {\n          const index = active ? selectedIndex : Number(node.id().slice(6));\n          const layer = findLayer(index);\n          if (layer?.effects?.stackAdjustment) return;\n          if (!layer || layer.locked || !node.visible()) {\n            suppressLayerClick = true;\n            setSendStatus(\"请先解锁或显示选中的图层\");\n            return;\n          }\n          if (!active) selectLayer(index);\n          if (e.evt.type !== \"touchstart\") {\n            layerDrag = { node, index, start: local, originX: node.x(), originY: node.y(), moved: false };\n          }\n          return;\n        }\n      }\n      // 抓手工具：点在任何位置（包括图层上）都拖动画布视图。\n      if (tool === \"pan\") {\n        drag = { startX: e.evt.clientX ?? e.evt.touches?.[0]?.clientX, startY: e.evt.clientY ?? e.evt.touches?.[0]?.clientY, panX: stage.x(), panY: stage.y() };\n        return;\n      }\n    });\n\n    function movePan(point) {\n      stage.position({ x: drag.panX + (point.clientX - drag.startX), y: drag.panY + (point.clientY - drag.startY) });\n      updateZoom();\n    }\n    function finishPan() {\n      if (drag) { drag = null; saveView(); }\n    }\n    stage.on(\"touchmove\", (e) => {\n      if (maskDrawing) moveMask();\n      else if (drag && e.evt.touches.length === 1) {\n        e.evt.preventDefault();\n        movePan(e.evt.touches[0]);\n      }\n    });\n    window.addEventListener(\"touchend\", finishPan);\n    window.addEventListener(\"touchcancel\", finishPan);\n    stage.on(\"touchend\",()=>{if(maskDrawing)finishMask();});\n    stage.on(\"dblclick\", () => {\n      if (tool === \"poly\" && selection) { removeDuplicatePolyPoint(); finishSelection(); }\n      if (tool === \"shape\" && paint.shape?.kind === \"polygon\" && paint.polyPts?.length >= 3) { finishPolygon(); return; }\n    });\n\n    window.addEventListener(\"mousemove\", (e) => {\n      if (cropMode && stage) {\n        const p = stage.getPointerPosition();\n        if (p) stage.container().style.cursor = CROP_CURSORS[cropDrag ? cropDrag.dir : hitCropDir(toLocal(p))] || \"crosshair\";\n      }\n      if (cropDrag && cropMode && stage && cropRect) {\n        const p = stage.getPointerPosition();\n        if (p) updateCropDrag(toLocal(p));\n        return;\n      }\n      if (vecDrag && stage) {\n        const node = layerNodes.get(vecDrag.layerIndex);\n        const abs = stage.getPointerPosition();\n        const local = abs ? vecLocalOf(node, abs) : null;\n        if (!local) return;\n        vecDrag.dx = local[0] - vecDrag.startLocal[0];\n        vecDrag.dy = local[1] - vecDrag.startLocal[1];\n        if(vecBoxNode && vecTransform){\n          const box=vecElementsBBox(vecSelectedElements().map(it=>it.el));\n          if(!box)return;\n          const cx=box.x+box.width/2,cy=box.y+box.height/2;\n          vecBoxNode.position({x:cx+vecDrag.dx,y:cy+vecDrag.dy});\n          for(const dot of vecVertexNodes)dot.hide();\n          previewVectorChange(vecBoxNode,cx,cy,vecBoxNode.rotation());\n        }\n        return;\n      }\n      if (text.drag) {\n        moveTextDrag();\n        return;\n      }\n      if(tool===\"brush\" && maskDrawing){moveMask();return;}\n      paint.shift = !!e.shiftKey;\n      if (tool === \"shape\" && paint.shape?.kind === \"polygon\" && paint.polyPts?.length) {\n        drawPolygonPreview(paintLocalPoint());\n        renderPaintView();\n        return;\n      }\n      if (paint.session?.drawing) {\n        moveStroke();\n        return;\n      }\n      if (drag && stage && !drawing) {\n        movePan(e);\n        return;\n      }\n      if (layerDrag && stage && !drawing) {\n        const p = stage.getPointerPosition();\n        if (p) {\n          const now = toLocal(p);\n          const dx = now[0] - layerDrag.start[0], dy = now[1] - layerDrag.start[1];\n          if (!layerDrag.moved && Math.hypot(dx, dy) * stage.scaleX() < 2) return;\n          suppressLayerClick = layerDrag.moved = true;\n          layerDrag.node.position({ x: layerDrag.originX + dx, y: layerDrag.originY + dy });\n          imageLayer.batchDraw();\n          uiLayer.batchDraw();\n        }\n        return;\n      }\n      if (!drawing || !stage || !selection) return;\n      const p = stage.getPointerPosition();\n      if (!p) return;\n      const local = toLocal(p);\n      if (selection.kind === \"rect\") { selection.points[1] = local; drawSelection(); }\n      else if (tool === \"free\") {\n        const last = selection.points.at(-1);\n        if (Math.hypot(local[0] - last[0], local[1] - last[1]) > 1.5) { selection.points.push(local); drawSelection(); }\n      }\n    });\n    window.addEventListener(\"mouseup\", () => {\n      if (vecDrag) {\n        const d = vecDrag;\n        vecDrag = null;\n        const dx = round1(d.dx), dy = round1(d.dy);\n        if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) moveSelectedElement(dx, dy).catch(() => {});\n        else {if(d.dx||d.dy)rerenderLayerNode(d.layerIndex);drawVecSelection();}\n        return;\n      }\n      if (text.drag) { text.drag = null; return; }\n      if(tool===\"brush\" && maskDrawing){finishMask();return;}\n      if (paint.session?.drawing) { endStroke(); return; }\n      if (cropDrag) {\n        // 框外轻点不算重画，恢复原来的裁剪框\n        if (cropDrag.dir === \"new\" && cropRect && (cropRect.w < 16 || cropRect.h < 16)) cropRect = fitCropRect(cropDrag.prev);\n        cropDrag = null;\n        drawCrop(); updateCropBar();\n        return;\n      }\n      finishPan();\n      if (layerDrag) {\n        const { node, index, moved } = layerDrag;\n        layerDrag = null;\n        if (moved) {\n          if (standalone) pushLocalEdit();\n          // node.x() 是图层中心（旋转/缩放锚点），保存回左上角画布坐标。\n          saveLayerOffset(index, node.x() - node.width() / 2, node.y() - node.height() / 2);\n        }\n      }\n      if (drawing) { drawing = false; if (selection?.kind === \"rect\" || selection?.kind === \"free\") finishSelection(); }\n    });\n\n    const ro = new ResizeObserver(() => {\n      if (!stage) return;\n      const h = $(\"stage-host\");\n      stage.width(h.clientWidth || 800);\n      stage.height(h.clientHeight || 600);\n      drawSelection();\n      updateZoom();\n    });\n    ro.observe($(\"stage-host\"));\n  }\n\n  function updateZoom() {\n    if(tool===\"brush\"||tool===\"eraser\")updateRing();\n    const pct = `${Math.round((stage ? stage.scaleX() : 1) * 100)}%`;\n    $(\"zoom-level\").textContent = pct;\n    const cz = $(\"ci-zoom\"); if (cz) cz.textContent = pct;\n    drawRulers();\n    // 裁剪框 / 文字框的边框与控制点按屏幕像素固定大小，缩放后必须重绘\n    if (cropMode) drawCrop();\n    if (tool === \"text\") drawTextFrame();\n  }\n\n  // ---- 画布信息：宽高可编辑 + 颜色模式/背景/显示模式/缩放/标签页/图层 ----\n  function renderCanvasInfo() {\n    const doc = currentDoc();\n    const layers = docLayers();\n    const docs = state?.documents || [];\n    const w = Math.round(canvasSize.w || 0), h = Math.round(canvasSize.h || 0);\n    const cw = $(\"ci-w\"), ch = $(\"ci-h\");\n    if (cw && document.activeElement !== cw) cw.value = w || \"\";\n    if (ch && document.activeElement !== ch) ch.value = h || \"\";\n    const mime = (layers.find((l) => l.mime)?.mime || \"image/png\").split(\"/\")[1] || \"png\";\n    const alpha = layers.length > 1 || mime !== \"jpeg\";\n    $(\"ci-color\").textContent = `${alpha ? \"RGBA\" : \"RGB\"} · 8bit`;\n    $(\"ci-bg\").textContent = checker ? \"透明\" : \"白色\";\n    $(\"ci-mode\").textContent = doc?.kind === \"stack\" ? `叠加 · ${doc.layerCount || layers.length} 层` : (layers.length ? \"单图浏览\" : \"空\");\n    $(\"ci-tabs\").textContent = `${docs.length} 个`;\n    $(\"ci-layers\").textContent = `${layers.length} 个`;\n    $(\"dim-label\").textContent = w && h ? `${w} × ${h} px` : \"—\";\n    $(\"ci-mega\").textContent = w && h ? `${(w * h / 1e6).toFixed(2)} MP` : \"—\";\n    updateCanvasValidation();\n  }\n\n  function updateCanvasValidation() {\n    for (const id of [\"ci-w\", \"ci-h\"]) {\n      const input = $(id);\n      input.classList.toggle(\"invalid\", !input.validity.valid);\n    }\n  }\n\n  async function applyCanvasSize() {\n    const doc = currentDoc();\n    if (!doc) { setSendStatus(\"没有可调整的画布\"); return; }\n    const width = $(\"ci-w\").valueAsNumber, height = $(\"ci-h\").valueAsNumber;\n    if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 8192)) {\n      setSendStatus(\"请输入 1–8192 之间的整数宽高\");\n      return;\n    }\n    if (width === Math.round(canvasSize.w) && height === Math.round(canvasSize.h)) return;\n    if (standalone) {\n      const d = currentDoc(); if (d) { d.width = width; d.height = height; }\n      renderLayers(); applyState(state); fitView(); renderCanvasInfo();\n      setSendStatus(`独立预览：画布已调整为 ${width}×${height}`);\n      return;\n    }\n    try {\n      const r = await callTool(\"resize_canvas\", { documentId: doc.id, width, height });\n      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n      setSendStatus(`画布已调整为 ${width}×${height}，图层大小保持不变`);\n    } catch (e) {\n      setSendStatus(`调整画布失败：${e.message}`);\n    } finally {\n      renderCanvasInfo();\n    }\n  }\n\n  /** 顶部“调整画布”按钮：展开画布信息卡片并聚焦宽度输入。 */\n  function focusCanvasSize() {\n    const box = $(\"canvas-info\");\n    if (box.classList.contains(\"collapsed\")) {\n      box.classList.remove(\"collapsed\");\n      $(\"canvas-heading\").setAttribute(\"aria-expanded\", \"true\");\n    }\n    const w = $(\"ci-w\");\n    w.focus(); w.select();\n    setSendStatus(\"输入宽高后按 Enter 调整画布，图层大小保持不变\");\n  }\n\n  function saveView() {\n    if(state?.requiresFolder)return;\n    if (!stage || !hostReady) return;\n    callTool(\"set_bitmap_view\", { quiet:true, documentId:activeDocId, panX: stage.x(), panY: stage.y(), zoom: stage.scaleX(), selected: selectedIndex }).catch(() => {});\n  }\n\n  /** 保存图层在固定画布内的位置；坐标取整，避免视图状态被浮点噪声污染。 */\n  function saveLayerOffset(index, x, y) {\n    const px = Math.round(x), py = Math.round(y);\n    const l = findLayer(index);\n    if (l) { l.offsetX = px; l.offsetY = py; for (const item of docLayers()) delete item.report; renderPanel(); }\n    if (!standalone) callTool(\"set_layer_offset\", { index, x: px, y: py }).catch(error => {\n      if(l===findLayer(index)){setSendStatus(\"图层位置未保存：\"+error.message);refresh().catch(()=>{});}\n    });\n  }\n\n  function loadImage(src,signal) {\n    return new Promise((resolve, reject) => {\n      const img = new Image();\n      function finish(error){\n        img.onload=img.onerror=null;\n        signal?.removeEventListener(\"abort\",cancel);\n        if(error)reject(error);\n        else resolve(img);\n      }\n      function cancel(){\n        finish(new Error(\"已停止加载旧画布\"));\n        img.removeAttribute(\"src\");\n      }\n      if(signal?.aborted)return cancel();\n      signal?.addEventListener(\"abort\",cancel,{once:true});\n      img.onload = () => finish();\n      img.onerror = () => finish(new Error(\"图片加载失败\"));\n      img.src = src;\n    });\n  }\n\n  function layerShown(l) {\n    if (l.visible===false || !flatten) return l.visible!==false;\n    const order=currentDoc()?.layerIndexes||[];\n    if(findLayer(selectedIndex)?.effects?.stackAdjustment)return order.indexOf(l.index)<=order.indexOf(selectedIndex);\n    return l.index===selectedIndex;\n  }\n  function syncVisibility(redrawPanel = true) {\n    const layers = docLayers();\n    for (const l of layers) { delete l.report; layerNodes.get(l.index)?.visible(layerShown(l)); }\n    $(\"flatten-toggle\").setAttribute(\"aria-pressed\", String(flatten));\n    $(\"flatten-toggle\").textContent = flatten ? \"退出单层预览\" : \"仅显示当前层\";\n    $(\"empty-state\").hidden = layers.some(l => layerNodes.get(l.index)?.visible());\n    imageLayer?.batchDraw();\n    syncLayerHandles();\n    if (redrawPanel) renderPanel();\n  }\n\n  // Inspect raw alpha in horizontal strips, never modify the live canvas or the source.\n  function alphaStats(data, cover, start, opaqueLayer) {\n    let ink = 0, exposed = 0;\n    for (let p=3, k=start; p<data.length; p+=4,k++) {\n      const a = data[p];\n      if (!a) continue;\n      ink++;\n      if (!cover[k]) exposed++;\n      if (a === 255 && opaqueLayer) cover[k] = 1;\n    }\n    return {ink,exposed};\n  }\n\n  function inspectLayers() {\n    if (!layerNodes.size) return setSendStatus(\"图层尚未加载，请稍后重试\");\n    const {w,h} = canvasSize;\n    const layers = docLayers().reverse();\n    if (!w || !h || !layers.length) return;\n    if (w*h > 64000000) return setSendStatus(\"画布太大，暂不支持像素检查\");\n    const mask = new Uint8Array(w*h);\n    const cv = document.createElement(\"canvas\");\n    const ctx = cv.getContext(\"2d\",{willReadFrequently:true});\n    function scan(width,height,draw,coverage,opaque) {\n      cv.width = width; cv.height = Math.min(height,256);\n      let ink=0, exposed=0;\n      if (!cv.width || !cv.height) throw new Error(\"图层尺寸无效\");\n      for (let y=0;y<height;y+=cv.height) {\n        ctx.setTransform(1,0,0,1,0,0);\n        ctx.clearRect(0,0,width,cv.height);\n        ctx.save(); ctx.translate(0,-y); draw(ctx); ctx.restore();\n        const pixels = ctx.getImageData(0,0,width,Math.min(cv.height,height-y)).data;\n        if (!coverage) {\n          for (let j=3;j<pixels.length;j+=4) if (pixels[j]) return true;\n        } else {\n          const result = alphaStats(pixels,coverage,y*width,opaque);\n          ink+=result.ink; exposed+=result.exposed;\n        }\n      }\n      return coverage ? {ink,exposed} : false;\n    }\n    for (const l of layers) {\n      const node = layerNodes.get(l.index);\n      if (!node) { l.report = \"未加载，点刷新重试\"; continue; }\n      if (!layerShown(l) || !l.opacity) { l.report = \"\"; continue; }\n      if(l.effects?.stackAdjustment){l.report=\"调整下方合成结果\";continue;}\n      const img = node.image();\n      try {\n        const {ink,exposed} = scan(w,h,c=>{\n          c.translate(node.x(),node.y()); c.rotate(node.rotation()*Math.PI/180);\n          c.scale(node.scaleX(),node.scaleY());\n          c.drawImage(img,-node.offsetX(),-node.offsetY(),node.width(),node.height());\n        },mask,l.opacity === 1 && (!l.blend || l.blend === \"normal\") && !l.adjustments?.blur);\n        if (!ink) {\n          const hasPixels = scan(img.naturalWidth || img.width,img.naturalHeight || img.height,c=>c.drawImage(img,0,0));\n          l.report = hasPixels ? \"内容在画布外\" : \"全透明，无可见像素\";\n        } else l.report = exposed ? \"有可见内容\" : \"被上层完全遮挡\";\n      } catch { l.report = \"无法检查像素\"; }\n    }\n    cv.width = cv.height = 0;\n    renderPanel();\n    setSendStatus(\"检查完成，结果见左侧图层列表。按当前图层位置和原始透明度估算，不含滤镜效果。\");\n  }\n\n  let renderEpoch = 0;\n  let renderAbort = null;\n  function releaseLayerImages(){\n    // 清理旧页专用的解码图与离屏画布，不改动 state 中的原图、SVG 或历史。\n    for(const node of layerNodes.values()){\n      for(const img of new Set([node.maskSource,node.image?.()])){\n        if(img instanceof HTMLCanvasElement)img.width=img.height=0;\n        else if(img instanceof HTMLImageElement)img.removeAttribute(\"src\");\n      }\n    }\n  }\n  function maskStencil(mask,l,cv,buffers={},viewport=null){\n    const stencil=buffers.stencil??=makeCanvas(cv.width,cv.height),m=stencil.getContext(\"2d\");\n    m.globalCompositeOperation=\"source-over\";\n    m.clearRect(0,0,cv.width,cv.height);\n    m.save();\n    if(viewport)m.setTransform(viewport[0],0,0,viewport[1],viewport[2],viewport[3]);\n    else m.scale(cv.width/l.width,cv.height/l.height);\n    if(mask.points){\n      m.beginPath();\n      for(const [x,y] of mask.points) m.lineTo(x,y);\n      m.closePath();m.fill(\"evenodd\");\n    }else m.fillRect(0,0,cv.width,cv.height);\n    m.lineCap=m.lineJoin=\"round\";\n    for(const {points,size,mode} of mask.strokes||[]){\n      m.globalCompositeOperation=mode===\"hide\"?\"destination-out\":\"source-over\";\n      m.beginPath();\n      if(points.length===1){m.arc(...points[0],size/2,0,Math.PI*2);m.fill();}\n      else {m.lineWidth=size;for(const p of points)m.lineTo(...p);m.stroke();}\n    }\n    m.restore();\n    return stencil;\n  }\n  function maskImage(l,img,buffers={}) {\n    const mask=l?.effects?.mask;\n    if (!mask?.enabled) return img;\n    const cv=buffers.view??=makeCanvas(l.width,l.height),ctx=cv.getContext(\"2d\");\n    ctx.globalCompositeOperation=\"copy\";\n    ctx.drawImage(img,0,0,cv.width,cv.height);\n    const stencil=maskStencil(mask,l,cv,buffers);\n    ctx.globalCompositeOperation=mask.invert?\"destination-out\":\"destination-in\";\n    ctx.drawImage(stencil,0,0);\n    return cv;\n  }\n  // 在图层的堆叠位置处理已经绘制的像素，后续图层、底纹和操作手柄都不参与。\n  function stackToneNode(l) {\n    const node=new Konva.Shape({\n      listening:false,visible:layerShown(l),opacity:l.opacity??1,width:canvasSize.w,height:canvasSize.h,\n      name:\"adjustment-layer\",id:\"layer-\"+l.index,perfectDrawEnabled:false,\n      sceneFunc(context,shape){\n        const ctx=context._context, m=ctx.getTransform();\n        const x=Math.max(0,Math.floor(m.e)), y=Math.max(0,Math.floor(m.f));\n        const w=Math.min(ctx.canvas.width,Math.ceil(m.e+m.a*shape.width()))-x;\n        const h=Math.min(ctx.canvas.height,Math.ceil(m.f+m.d*shape.height()))-y;\n        if(w<=0||h<=0||!shape.opacity())return;\n        const mask=shape.toneMask;\n        const pixels=ctx.getImageData(x,y,w,h);\n        let alpha=null;\n        if(mask?.enabled&&(mask.points||mask.strokes?.length)){\n          const stencil=maskStencil(mask,{width:shape.width(),height:shape.height()},pixels,{},[m.a,m.d,m.e-x,m.f-y]);\n          alpha=stencil.getContext(\"2d\").getImageData(0,0,w,h).data;\n        }else if(mask?.enabled&&mask.invert)return;\n        adjustmentFilter(shape.tone,alpha?mask:null,null,shape.opacity(),alpha)(pixels);\n        ctx.putImageData(pixels,x,y);\n      }\n    });\n    node.tone=l.effects.stackAdjustment;\n    node.toneMask=l.effects.mask;\n    return node;\n  }\n\n  // Isolate the base and consecutive clipped layers. Drawing source-atop directly\n  // on imageLayer would also expose the upper pixels over unrelated backgrounds.\n  const clipBuffers = new WeakMap();\n  function clippingGroup(base){\n    const group=new Konva.Group({globalCompositeOperation:base.globalCompositeOperation()});\n    base.clipGroup=group;\n    base.globalCompositeOperation(\"source-over\");\n    group.drawScene=function(canvas,top,buffer){\n      const [bottom,...clips]=this.getChildren();\n      if(!bottom)return this;\n      if(flatten && !findLayer(selectedIndex)?.effects?.stackAdjustment){\n        return Konva.Group.prototype.drawScene.call(this,canvas,top,buffer);\n      }\n      if(!bottom.visible()||!bottom.opacity())return this;\n      const target=canvas.getContext()._context;\n      const {width,height}=target.canvas;\n      if(!width||!height)return this;\n      // 同一个目标画布上的剪切组按顺序绘制，共用一块临时缓冲区。\n      let scratch=clipBuffers.get(canvas);\n      if(!scratch){\n        scratch=new canvas.constructor({width,height,pixelRatio:1});\n        clipBuffers.set(canvas,scratch);\n      }else if(scratch.width!==width||scratch.height!==height)scratch.setSize(width,height);\n      const ctx=scratch.getContext()._context;\n      ctx.resetTransform();\n      ctx.clearRect(0,0,width,height);\n      ctx.globalCompositeOperation=\"source-over\";\n      ctx.setTransform(target.getTransform());\n      bottom.drawScene(scratch,top,buffer);\n      const mixed=clips.some(n=>n.visible()&&n.globalCompositeOperation()!==\"source-over\");\n      let alpha;\n      if(mixed){\n        // Blend modes need an opaque backdrop. Keep the base alpha for the final pass.\n        const pixels=ctx.getImageData(0,0,width,height);\n        alpha=new Uint8Array(width*height);\n        for(let j=0;j<alpha.length;j++){\n          alpha[j]=pixels.data[4*j+3];\n          pixels.data[4*j+3]=255;\n        }\n        ctx.putImageData(pixels,0,0);\n      }else ctx.globalCompositeOperation=\"source-atop\";\n      for(const node of clips)node.drawScene(scratch,top,buffer);\n      if(alpha){\n        const pixels=ctx.getImageData(0,0,width,height);\n        for(let j=0;j<alpha.length;j++)pixels.data[4*j+3]=alpha[j];\n        ctx.putImageData(pixels,0,0);\n      }\n      target.save();\n      target.resetTransform();\n      target.globalCompositeOperation=this.globalCompositeOperation();\n      target.drawImage(ctx.canvas,0,0);\n      target.restore();\n      return this;\n    };\n    return group;\n  }\n\n  async function renderLayers() {\n    if(disposed)return;\n    renderAbort?.abort();\n    renderAbort=new AbortController();\n    const {signal}=renderAbort;\n    const epoch = ++renderEpoch;\n    ensureStage();\n    transformer.nodes([]);\n    surfaceLayer.destroyChildren();\n    imageLayer.destroyChildren();\n    if(vecTransform){vecTransform.destroy();vecTransform=null;}\n    if(vecSelNode){vecSelNode.destroy();vecSelNode=vecBoxNode=null;}\n    for(const dot of vecVertexNodes)dot.destroy();\n    vecVertexNodes=[];\n    canvasGroup = new Konva.Group({ x: 0, y: 0, name: \"canvas-group\" });\n    imageLayer.add(canvasGroup);\n    layerNodes = new Map();\n    const layers = docLayers();\n      if (!layers.length) {\n        canvasSize = { w: 0, h: 0 };\n        $(\"empty-state\").hidden = false;\n        cropRect = null;\n        updateZoom();\n        drawSelection();\n        drawCrop();\n        return;\n      }\n    $(\"empty-state\").hidden = true;\n\n    // 先解码图片拿真实尺寸：旧注册表可能没有 width/height（尤其是 JPEG/WebP），\n    // 不能因此把每个标签都退回成 512×512 或沿用上一个标签的画布。\n    const doc = currentDoc();\n    const loaded = [];\n    for (const l of layers) {\n      if(l.effects?.stackAdjustment){loaded.push({l});continue;}\n      if (!l.src && l.format !== \"svg\") continue;\n      try {\n        const img = l.format === \"svg\" ? vectorCanvasFor(l) : await loadImage(l.src,signal);\n        if (signal.aborted || epoch !== renderEpoch) return;\n        const w = l.width || img.naturalWidth || img.width || 512;\n        const h = l.height || img.naturalHeight || img.height || 512;\n        if (!l.width) l.width = w;\n        if (!l.height) l.height = h;\n        loaded.push({ l, img, w, h });\n      } catch (e) {\n        if(signal.aborted || epoch!==renderEpoch)return;\n        setSendStatus(`图层渲染失败（index=${l.index}）：${e.message}`);\n      }\n    }\n\n    if (epoch !== renderEpoch) return;\n    // 固定画布：每个标签页各自保存尺寸；单图标签默认就等于这张图本身的尺寸。\n    const sized = layers.filter((l) => l.width && l.height);\n    let W = doc?.width || (layers.length === 1 ? sized[0]?.width : 0)\n      || (sized.length ? Math.max(...sized.map((l) => l.width)) : 0);\n    let H = doc?.height || (layers.length === 1 ? sized[0]?.height : 0)\n      || (sized.length ? Math.max(...sized.map((l) => l.height)) : 0);\n    if (doc && layers.length === 1 && sized.length === 1) {\n      W = doc.width || W; H = doc.height || H;\n      doc.width = W; doc.height = H;\n    }\n    canvasSize = { w: W || 512, h: H || 512 };\n\n    canvasSurface = new Konva.Rect({\n      x: 0, y: 0, width: canvasSize.w, height: canvasSize.h,\n      ...(checker ? { fillPatternImage: checkerPattern } : { fill: \"#ffffff\" }),\n      listening: true, name: \"canvas-surface\",\n    });\n    surfaceLayer.add(canvasSurface);\n    // 画布外内容一律不显示；图层只能在画布内移动布局。\n    canvasGroup.clip({ x: 0, y: 0, width: canvasSize.w, height: canvasSize.h });\n\n    let clipGroup=null;\n    const decoded=new Map(loaded.map(item=>[item.l.index,item]));\n    for (const [pos,l] of layers.entries()) {\n      const clipped=l.effects?.clipped && pos>0 && !layers[pos-1].effects?.stackAdjustment;\n      if(!clipped)clipGroup=null;\n      if(!decoded.has(l.index) || (clipped&&!clipGroup))continue;\n      const {img,w,h}=decoded.get(l.index);\n      if(l.effects?.stackAdjustment){\n        const node=stackToneNode(l);\n        canvasGroup.add(node);\n        layerNodes.set(l.index,node);\n        continue;\n      }\n      const visible = layerShown(l);\n      // 绕图层中心旋转/缩放：位置给中心点，offset 给半尺寸，left = x - offset*scale。\n      const sx = Number(l.scaleX) > 0 ? Number(l.scaleX) : 1;\n      const sy = Number(l.scaleY) > 0 ? Number(l.scaleY) : 1;\n      const node = new Konva.Image({\n        image: maskImage(l,img), width: w, height: h,\n        x: (l.offsetX || 0) + w / 2, y: (l.offsetY || 0) + h / 2,\n        offsetX: w / 2, offsetY: h / 2,\n        rotation: Number(l.rotation) || 0, scaleX: sx, scaleY: sy,\n        visible, opacity: l.opacity, id: `layer-${l.index}`, name: \"bitmap-layer\",\n      });\n      node.maskSource=img;\n      applyLayerVisual(node, l);\n      node.on(\"click tap\", (e) => {\n        if (tool || suppressLayerClick || l.index === selectedIndex) return;\n        e.cancelBubble = true;\n        selectLayer(l.index);\n      });\n      if(l.effects?.mask?.enabled && l.effects.mask.below){\n        // Erase only earlier siblings. The checkerboard lives on its own canvas.\n        const cut=new Konva.Image({width:w,height:h,listening:false,globalCompositeOperation:\"destination-out\"});\n        const sync=()=>cut.setAttrs({x:node.x(),y:node.y(),offsetX:w/2,offsetY:h/2,\n          rotation:node.rotation(),scaleX:node.scaleX(),scaleY:node.scaleY(),opacity:node.opacity(),visible:node.visible()});\n        node.on(\"xChange yChange rotationChange scaleXChange scaleYChange opacityChange visibleChange\",sync);\n        sync();\n        node.updateCut=mask=>{\n          const stencil=maskStencil(mask,l,{width:w,height:h});\n          if(mask.invert)cut.image(stencil);\n          else{\n            const inverse=makeCanvas(w,h),ctx=inverse.getContext(\"2d\");\n            ctx.fillRect(0,0,w,h);ctx.globalCompositeOperation=\"destination-out\";ctx.drawImage(stencil,0,0);\n            cut.image(inverse);\n          }\n        };\n        node.updateCut(l.effects.mask);\n        canvasGroup.add(cut);\n      }\n      if(!clipped && layers[pos+1]?.effects?.clipped){\n        clipGroup=clippingGroup(node);\n        canvasGroup.add(clipGroup);\n      }\n      (clipGroup||canvasGroup).add(node);\n      layerNodes.set(l.index, node);\n    }\n\n    // 边界画在裁剪组之外，始终可见，用来区分画布内外。\n    canvasFrame = new Konva.Rect({\n      x: 0, y: 0, width: canvasSize.w, height: canvasSize.h,\n      stroke: \"#8daeff\", strokeWidth: 2, strokeScaleEnabled: false,\n      listening: false, name: \"canvas-frame\",\n    });\n    imageLayer.add(canvasFrame);\n\n    syncLayerHandles();\n    $(\"empty-state\").hidden = [...layerNodes.values()].some((n) => n.visible());\n    // 画布尺寸可能因裁剪/调整而变化，裁剪框跟着收进新画布\n    if (cropMode && cropRect) { cropRect = fitCropRect(cropRect); updateCropBar(); }\n    updateZoom();\n    drawSelection();\n    drawCrop();\n    // 节点是重建过的：箭头选中的元素框也要跟着重画（模型变了就自然消失）\n    if(vecSel){\n      if(vecSelectedTarget()&&vecSel.layerIndex===selectedIndex&&layerNodes.get(selectedIndex)?.visible()){\n        setObjectIds(findLayer(selectedIndex),[vecSel.elementId,...vecMultiIds]);\n      }else clearVectorSelection(true);\n    }\n    // 节点是重建过的：落笔会话要把本地 canvas 重新挂到新节点上，否则画的东西看不见\n    if (paint.session) {\n      if (layerNodes.has(paint.session.index)) rebindPaintNode();\n      else teardownPaint();\n    }\n  }\n\n  function fitView() {\n    if (!stage) return;\n    // 以固定画布为基准适配窗口，而不是以可能被移出画布的图层为基准。\n    const w = canvasSize.w, h = canvasSize.h;\n    if (!w || !h) return;\n    const sw = stage.width(), sh = stage.height();\n    const s = Math.max(0.05, Math.min((sw - 48) / w, (sh - 76) / h, 1));\n    stage.scale({ x: s, y: s });\n    stage.position({ x: (sw - w * s) / 2, y: (sh - h * s) / 2 });\n    updateZoom(); saveView();\n  }\n\n  function zoomAt(factor) {\n    if (!stage) return;\n    const cx = stage.width() / 2, cy = stage.height() / 2;\n    const old = stage.scaleX();\n    const next = Math.max(0.05, Math.min(8, old * factor));\n    const p = { x: (cx - stage.x()) / old, y: (cy - stage.y()) / old };\n    stage.scale({ x: next, y: next });\n    stage.position({ x: cx - p.x * next, y: cy - p.y * next });\n    updateZoom(); saveView();\n  }\n\n  // ---- 标尺：显示画布内部坐标，随视口缩放 / 平移实时联动 ----\n  const RULER_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];\n\n  function rulerStep(scale) {\n    return RULER_STEPS.find((v) => v * scale >= 64) || RULER_STEPS[RULER_STEPS.length - 1];\n  }\n\n  function rulerCanvas(canvas, w, h, dpr) {\n    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);\n    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }\n    const ctx = canvas.getContext(\"2d\");\n    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);\n    ctx.clearRect(0, 0, w, h);\n    ctx.fillStyle = \"#2b2b2b\"; ctx.fillRect(0, 0, w, h);\n    return ctx;\n  }\n\n  function drawRulers() {\n    const rh = $(\"ruler-h\"), rv = $(\"ruler-v\");\n    if (!rh || !rv) return;\n    const w = rh.clientWidth, h = rh.clientHeight, vw = rv.clientWidth, vh = rv.clientHeight;\n    if (!w || !h || !vw || !vh) return;\n    const dpr = Math.min(window.devicePixelRatio || 1, 2);\n    const s = stage ? stage.scaleX() || 1 : 1;\n    const ox = stage ? stage.x() : 0, oy = stage ? stage.y() : 0;\n    const step = rulerStep(s), minor = step / 5;\n\n    // 水平标尺：数字在上，刻度自底边向上；主刻度 7px，次刻度 3px\n    const hc = rulerCanvas(rh, w, h, dpr);\n    hc.lineWidth = 1; hc.font = \"9px sans-serif\"; hc.textBaseline = \"top\";\n    hc.strokeStyle = \"#565656\"; hc.beginPath();\n    const hmFrom = Math.floor((-ox / s) / minor) * minor, hmTo = Math.ceil(((w - ox) / s) / minor) * minor;\n    for (let v = hmFrom; v <= hmTo; v += minor) {\n      if (Math.abs(v / step - Math.round(v / step)) < 1e-6) continue;\n      const x = Math.round(ox + v * s) + 0.5;\n      if (x >= 0 && x <= w) { hc.moveTo(x, h); hc.lineTo(x, h - 3); }\n    }\n    hc.stroke();\n    hc.strokeStyle = \"#8a8a8a\"; hc.fillStyle = \"#bdbdbd\"; hc.beginPath();\n    const hFrom = Math.floor((-ox / s) / step) * step, hTo = Math.ceil(((w - ox) / s) / step) * step;\n    for (let v = hFrom; v <= hTo; v += step) {\n      const x = Math.round(ox + v * s) + 0.5;\n      if (x < 0 || x > w) continue;\n      hc.moveTo(x, h); hc.lineTo(x, h - 7);\n      hc.fillText(String(v), x + 2, 1);\n    }\n    hc.stroke();\n    const hOrigin = Math.round(ox);\n    if (hOrigin >= 0 && hOrigin <= w) {\n      hc.fillStyle = \"#8daeff\"; hc.beginPath();\n      hc.moveTo(hOrigin - 4, 0); hc.lineTo(hOrigin + 4, 0); hc.lineTo(hOrigin, 6);\n      hc.closePath(); hc.fill();\n    }\n\n    // 垂直标尺：数字竖排（旋转 -90°），刻度自右边向左\n    const vc = rulerCanvas(rv, vw, vh, dpr);\n    vc.lineWidth = 1; vc.font = \"9px sans-serif\"; vc.textBaseline = \"middle\";\n    vc.strokeStyle = \"#565656\"; vc.beginPath();\n    const vmFrom = Math.floor((-oy / s) / minor) * minor, vmTo = Math.ceil(((vh - oy) / s) / minor) * minor;\n    for (let v = vmFrom; v <= vmTo; v += minor) {\n      if (Math.abs(v / step - Math.round(v / step)) < 1e-6) continue;\n      const y = Math.round(oy + v * s) + 0.5;\n      if (y >= 0 && y <= vh) { vc.moveTo(vw, y); vc.lineTo(vw - 3, y); }\n    }\n    vc.stroke();\n    vc.strokeStyle = \"#8a8a8a\"; vc.fillStyle = \"#bdbdbd\"; vc.beginPath();\n    const vFrom = Math.floor((-oy / s) / step) * step, vTo = Math.ceil(((vh - oy) / s) / step) * step;\n    for (let v = vFrom; v <= vTo; v += step) {\n      const y = Math.round(oy + v * s) + 0.5;\n      if (y < 0 || y > vh) continue;\n      vc.moveTo(vw, y); vc.lineTo(vw - 7, y);\n      vc.save(); vc.translate(vw - 10, y); vc.rotate(-Math.PI / 2); vc.fillText(String(v), 0, 0); vc.restore();\n    }\n    vc.stroke();\n    const vOrigin = Math.round(oy);\n    if (vOrigin >= 0 && vOrigin <= vh) {\n      vc.fillStyle = \"#8daeff\"; vc.beginPath();\n      vc.moveTo(0, vOrigin - 4); vc.lineTo(0, vOrigin + 4); vc.lineTo(6, vOrigin);\n      vc.closePath(); vc.fill();\n    }\n  }\n\n  // ---- 选区工具（画布内部坐标，随对话一起发给 Qoder） ----\n  function onSelectionDown(e, p, local) {\n    const layer=selectionLayer();\n    if(!layer||!layerShown(layer))return;\n    if(layer.index!==selectedIndex)selectLayer(layer.index);\n    if(selection?.closed)clearSelection();\n    const intent={layerIndex:layer.index,additive:!!(e.evt?.shiftKey||e.evt?.ctrlKey||e.evt?.metaKey)};\n    ++refreshId;refreshing=false;\n    if (tool === \"poly\") {\n      const now = Date.now();\n      const isDouble = selection && selection.kind === \"poly\" && now - lastPolyDown.t < 350\n        && Math.hypot(p.x - lastPolyDown.x, p.y - lastPolyDown.y) < 8;\n      lastPolyDown = { t: now, x: p.x, y: p.y };\n      if (isDouble) { removeDuplicatePolyPoint(); finishSelection(); return; }\n      if (!selection || selection.kind !== \"poly\") {\n        selection = { ...intent,kind: \"poly\", points: [local], closed: false };\n        setSendStatus(\"继续点击添加顶点，双击或点回起点闭合\");\n      } else {\n        const first = selection.points[0];\n        if (selection.points.length >= 3 && Math.hypot(local[0] - first[0], local[1] - first[1]) * (stage.scaleX() || 1) <= 10) {\n          finishSelection(); return;\n        }\n        const last = selection.points.at(-1);\n        if (Math.hypot(local[0] - last[0], local[1] - last[1]) < 0.5) return;\n        selection.points.push(local);\n      }\n      drawSelection();\n      return;\n    }\n    drawing = true;\n    selection = tool === \"free\" ? {...intent,kind:\"free\",points:[local],closed:false} :\n      {...intent,kind:\"rect\",points:[local,local],closed:false};\n    drawSelection();\n  }\n\n  function removeDuplicatePolyPoint() {\n    if (!selection || selection.kind !== \"poly\" || selection.points.length < 2) return;\n    const a = selection.points.at(-1), b = selection.points.at(-2);\n    if (Math.hypot(a[0] - b[0], a[1] - b[1]) * (stage.scaleX() || 1) < 8) selection.points.pop();\n  }\n\n  function finishSelection() {\n    if (!selection || selection.closed) return;\n    const pts = selection.points;\n    const need = selection.kind === \"rect\" ? 2 : 3;\n    if (pts.length < need) { clearSelection(); setSendStatus(\"选区点太少，请重试\"); return; }\n    {\n      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);\n      const minX = Math.floor(Math.min(...xs)), minY = Math.floor(Math.min(...ys));\n      const maxX = Math.ceil(Math.max(...xs)), maxY = Math.ceil(Math.max(...ys));\n      selection.bbox = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };\n      if (selection.bbox.width < 3 || selection.bbox.height < 3) { clearSelection(); setSendStatus(\"选区太小，请重试\"); return; }\n    }\n    selection.closed=true;\n    const layer=findLayer(selection.layerIndex);\n    if(layer?.format===\"svg\"&&!layer.effects?.stackAdjustment){\n      const region=selection;\n      selection=null; drawing=false;drawSelection();\n      if(tool!==\"pick\")setTool(\"pick\");\n      selectVectorRegion(layer,region);\n      return;\n    }\n    drawSelection();\n    setSendStatus(\"像素选区已就绪 · 可用画笔在选区内编辑，取消选择后恢复整层绘制\");\n    syncPixelSelection(regionForMessage());\n  }\n\n  function clearSelection(){\n    const synced=selection?.closed||state?.selection?.documentId===activeDocId;\n    selection=null;drawing=false;\n    lastPolyDown={t:0,x:0,y:0};\n    drawSelection();\n    if(synced)syncPixelSelection(null);\n    setSendStatus(\"选区已清除\");\n  }\n\n  function deselectAll(){\n    if(vecDrag||vecBoxNode?.scratch)rerenderLayerNode(vecSel?.layerIndex);\n    clearVectorSelection(true);\n    clearSelection();\n    if(paint.session?.touched)renderPaintView();\n  }\n\n  function drawSelection() {\n    if (selectionNode) { selectionNode.destroy(); selectionNode = null; }\n    if (!uiLayer) return;\n    if (selection && selection.points.length) {\n      const pts = selection.points;\n      const common = { stroke: \"#a8b9ff\", strokeWidth: 1.5 / (stage.scaleX() || 1), dash: [6, 4], listening: false };\n      if (selection.kind === \"rect\" && pts.length >= 2) {\n        const [a, b] = pts;\n        selectionNode = new Konva.Rect({ ...common, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]) });\n      } else {\n        selectionNode = new Konva.Line({ ...common, points: pts.flat(), closed: !!selection.closed, fill: selection.closed ? \"#8daeff14\" : undefined });\n      }\n      uiLayer.add(selectionNode);\n    }\n    uiLayer.batchDraw();\n    updateSelInfo();\n  }\n\n  function downsample(points, max) {\n    if (points.length <= max) return points;\n    const step = points.length / max;\n    const out = [];\n    for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)]);\n    return out;\n  }\n\n  function regionForMessage() {\n    if (!selection?.closed) return null;\n    const pts = downsample(selection.points.map(([x, y]) => [Math.round(x), Math.round(y)]), 600);\n    if (selection.kind === \"rect\") return { type: \"rect\", ...selection.bbox };\n    if (selection.kind === \"poly\") return { type: \"polygon\", points: pts, bbox: selection.bbox };\n    return { type: \"freehand\", points: pts };\n  }\n\n  function describeRegion(r) {\n    if (!r) return \"未指定选区，可修改整张图片。\";\n    if (r.type === \"rect\") return `矩形选区（图片内部坐标）：x=${r.x}, y=${r.y}, width=${r.width}, height=${r.height}。请重点修改该区域，区域外保持不变。`;\n    if (r.type === \"polygon\") return `多边形选区顶点（图片内部坐标，依次连接并闭合）：${JSON.stringify(r.points)}。请只修改该多边形围成的区域，区域外保持不变。`;\n    return `手绘选区轮廓点（图片内部坐标，按绘制顺序依次连接并闭合）：${JSON.stringify(r.points)}。这是用户手绘的精确轮廓，请按轮廓范围修改，不要用外接矩形代替，区域外保持不变。`;\n  }\n\n  /** 「对象选择」箭头选中的元素 → 随提示词一起发给 Agent 的目标描述。 */\n  function vecTargetForMessage() {\n    if (tool !== \"pick\") return null;\n    const hit = vecSelectedTarget();\n    if (!hit) return null;\n    const items=vecSelectedElements(),b=items.length>1?vecElementsBBox(items.map(i=>i.el)):hit.bbox;\n    return {\n      elementIds:items.map(i=>i.el.id),groupId:objectGroup(items),\n      documentId: currentDoc()?.id || null,\n      layerIndex: hit.layer.index,\n      elementId: hit.el.id,\n      tag: items.length===1?hit.el.t:objectGroup(items)?\"group\":\"selection\",\n      bbox: b ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null,\n      text: hit.el.t === \"text\" ? String(hit.el.props?.text || \"\").slice(0, 40) : null,\n    };\n  }\n\n  function updateSelInfo() {\n    const el = $(\"sel-info\");\n    if (!selection) { if(vecSel)updateVecInfo();else el.textContent = \"未选择区域\"; return; }\n    const n = selection.points.length;\n    if (selection.kind === \"rect\") el.textContent = selection.bbox ? `矩形选区 (${selection.bbox.x},${selection.bbox.y}) ${selection.bbox.width}×${selection.bbox.height}` : \"矩形选区：拖动中\";\n    else if (selection.kind === \"poly\") el.textContent = `多边形选区：${n} 顶点${selection.bbox ? ` · ${selection.bbox.width}×${selection.bbox.height}` : \" · 未闭合\"}`;\n    else el.textContent = `手绘选区：${n} 点 · 轮廓原样发送`;\n  }\n\n  const TOOL_NAMES = { rect: \"矩形选区\", poly: \"多边形选区\", free: \"手绘选区\", pan: \"抓手工具\", crop: \"裁剪\", brush: \"画笔\", eraser: \"橡皮擦\", shape: \"图形\", fill: \"填充\", gradient: \"渐变\", text: \"文字\", pick: \"像素 / 对象选择\" };\n  function setTool(next,mode=null,id=null) {\n    // 选区工具跨标签页保持激活。重复点击或按快捷键时仍准备框选，退出用 V / Esc。\n    if(next===tool && [\"rect\",\"poly\",\"free\",\"pick\"].includes(next))return;\n    if(paint.session?.drawing)endStroke();\n    if(next===\"eraser\"&&tool!==\"eraser\")paint.eraser.mode=\"brush\";\n    if(maskDrawing){maskDrawing=null;renderLayers();}\n    if(maskTarget){\n      $(\"paint-bar\").hidden=true;\n      document.querySelectorAll(\".adj-row.active\").forEach(row=>row.classList.remove(\"active\"));\n    }\n    maskTarget=mode?{index:selectedIndex,mode,id}:null;\n    // 进入裁剪时优先沿用已有的矩形选区作为初始裁剪框\n    const prefill = next === \"crop\" && tool !== \"crop\" && selection?.kind === \"rect\" && selection.bbox ? { ...selection.bbox } : null;\n    tool = tool === next && !mode ? null : next;\n    updateRing();\n    layerDrag = null;\n    drawing = false;\n    if (selection && !(selection.closed && (tool===\"brush\"||tool===\"eraser\") && !maskTarget && selectionLayer()?.format!==\"svg\")) clearSelection();\n    for (const btn of document.querySelectorAll(\".tool[data-tool]\")) btn.setAttribute(\"aria-pressed\", String(btn.dataset.tool === tool));\n    $(\"pan-tool\").setAttribute(\"aria-pressed\", String(tool === \"pan\"));\n    $(\"crop-tool\").setAttribute(\"aria-pressed\", String(tool === \"crop\"));\n    $(\"select-tool\").setAttribute(\"aria-pressed\", String(!tool));\n    syncLayerHandles();\n    if(vecSel&&[\"fill\",\"gradient\",\"pick\"].includes(tool))drawVecSelection();\n    if (tool === \"crop\") enterCrop(prefill);\n    else if (cropMode) exitCrop();\n    uiLayer.batchDraw();\n    const doc = currentDoc();\n    $(\"tool-label\").textContent = tool ? TOOL_NAMES[tool] : `选择图层 · ${doc?.kind === \"stack\" ? \"叠加模式\" : \"浏览模式\"}`;\n    $(\"workspace\").dataset.mode = [\"text\", \"pick\"].includes(tool) ? tool : [\"rect\", \"poly\", \"free\", \"crop\", \"brush\", \"eraser\", \"shape\", \"fill\", \"gradient\"].includes(tool) ? \"select\" : (tool === \"pan\" ? \"pan\" : \"browse\");\n    // 填充 / 渐变作用于「选中的图形」，所以切到这两个工具时保留对象选中，其余工具照旧清空。\n    if (tool !== \"pick\" && tool !== \"fill\" && tool !== \"gradient\") clearVectorSelection(true);\n    if (tool !== \"shape\") paint.polyPts = [];\n    $(\"vec-bool-bar\").hidden = true;\n    if(vecSel)updateVecInfo();\n    $(\"hint\").textContent = tool === \"rect\" ? \"按住拖动拉出矩形选区，选区坐标会随提示词发送\"\n      : tool === \"poly\" ? \"依次点击顶点，双击或点回起点闭合\"\n      : tool === \"free\" ? \"按住自由描绘，轮廓点会原样发给模型\"\n      : tool === \"crop\" ? \"拖动白点调整裁剪框 · 框内拖动移动 · 框外拖动重画 · 方向键微调 · Enter 裁剪 · Esc 取消\"\n      : tool === \"pick\" ? \"位图拖出像素选区 · SVG 点选或框选对象 · Shift 多选 · 打组后整体变换\"\n      : tool === \"eraser\" ? \"拖动擦除当前层笔迹 · [ ] 调整大小 · B 切回画笔 · Esc 退出\"\n      : tool === \"brush\" ? \"按住拖动落笔 · [ ] 调笔刷大小 · X 交换色 · Shift 直线（松开前）· Esc 退出\"\n      : tool === \"shape\" ? \"拖出图形 · 填充用前景色、边框用背景色 · 运算可选合并/减去/交叉/异或\"\n      : tool === \"fill\" ? (vecSel ? \"点击画布，用前景色填充选中的图形\" : paintTargetLayer()?.format===\"svg\" ? \"点击闭合图形填色，点击空白处添加整层底色\" : \"点一下用前景色填充相近色区域 · 容差可调 · 减去=挖空\")\n      : tool === \"gradient\" ? (vecSel ? \"在选中的图形上拖动，把渐变填进这个图形 · 未选中时新建整层渐变\" : \"从起点拖到终点拉渐变（前景→背景）· Esc 退出\")\n      : tool === \"text\" ? \"点画布放文字框 · 拖动移动 · 面板调字体/字号/描边/阴影 · Ctrl+Enter 落笔 · Esc 退出\"\n      : tool === \"pan\" ? \"拖动平移视图 · 滚轮缩放视图 · V 切回图层选择\"\n      : \"拖动图层移动 · 边角缩放 · 顶部手柄旋转 · 点击画布外切换抓手\";\n    $(\"composer\").classList.toggle(\"ai-target\", [\"rect\", \"poly\", \"free\"].includes(tool));\n    updateTargetLabel();\n    // 落笔工具需要一个「本地 canvas 会话」，选中即准备好目标图层；退出即还原节点。\n    if(maskTarget){\n      if(paint.session)teardownPaint();\n      $(\"tool-label\").textContent=id?\"本层调整蒙版\":\"蒙版画笔\";\n      $(\"hint\").textContent=\"硬边圆笔 · X 切换隐藏/恢复 · [ ] 调大小 · Esc 完成\";\n      $(\"mask-mode\").value=mode;\n      updatePaintBar();syncPaintInputs();\n    }else if (EDIT_TOOLS.includes(tool)) {\n      preparePaint()\n        .then(() => { syncPaintInputs(); if (tool === \"text\") enterText(); })\n        .catch((e) => setSendStatus(`准备落笔失败：${e.message}`));\n    } else if (paint.session) teardownPaint();\n  }\n\n  // ---- 撤销/重做：宿主用服务端历史栈，独立预览用本地快照 ----\n  function updateHistoryButtons() {\n    const h = standalone ? localHistory : (state?.history || { canUndo: false, canRedo: false });\n    const canUndo = standalone ? h.past.length > 0 : !!h.canUndo;\n    const canRedo = standalone ? h.future.length > 0 : !!h.canRedo;\n    $(\"undo-edit\").disabled = !canUndo;\n    $(\"redo-edit\").disabled = !canRedo;\n  }\n\n  function localSnapshot() {\n    if (!state) return null;\n    return {\n      layers: (state.layers || []).map((l) => ({ index: l.index, effects:l.effects, visible: l.visible, locked: l.locked, opacity: l.opacity, offsetX: l.offsetX || 0, offsetY: l.offsetY || 0, blend:l.blend||\"normal\",rotation:l.rotation||0,scaleX:l.scaleX||1,scaleY:l.scaleY||1,...(l.format===\"svg\"?{svg:l.svg,draft:l.draft}:{}) })),\n      documents: (state.documents || []).map((d) => ({\n        id: d.id, layerIndexes: [...(d.layerIndexes || [])],\n        width: d.width || (d.id === activeDocId ? canvasSize.w : d.width),\n        height: d.height || (d.id === activeDocId ? canvasSize.h : d.height),\n      })),\n      activeDocId, selected: selectedIndex,\n      selection: selection ? JSON.parse(JSON.stringify(selection)) : null,\n    };\n  }\n\n  function pushLocalEdit() {\n    if (!standalone || !state) return;\n    localHistory.past.push(localSnapshot());\n    if (localHistory.past.length > 50) localHistory.past.shift();\n    localHistory.future = [];\n    updateHistoryButtons();\n  }\n\n  function applyLocalSnapshot(snap) {\n    if (!snap || !state) return;\n    for (const l of state.layers || []) {\n      const v = snap.layers.find((x) => x.index === l.index);\n      if (v) Object.assign(l,v);\n    }\n    for (const d of state.documents || []) {\n      const v = snap.documents.find((x) => x.id === d.id);\n      if (v) {\n        d.layerIndexes = [...v.layerIndexes];\n        if (typeof v.width === \"number\" && v.width > 0) d.width = v.width;\n        if (typeof v.height === \"number\" && v.height > 0) d.height = v.height;\n      }\n    }\n    activeDocId = snap.activeDocId;\n    selectedIndex = snap.selected;\n    vecModels.clear();clearVectorSelection(true);\n    selection = snap.selection ? JSON.parse(JSON.stringify(snap.selection)) : null;\n    renderTabs(); renderLayers(); renderPanel(); renderCanvasInfo(); drawSelection(); updateTargetLabel(); updateHistoryButtons();\n  }\n\n  async function undoAction() {\n    if (standalone) {\n      if (!localHistory.past.length) return;\n      localHistory.future.push(localSnapshot());\n      applyLocalSnapshot(localHistory.past.pop());\n      setSendStatus(\"已撤销上一步编辑\");\n      return;\n    }\n    try {\n      if(text.items.length) await bakeTexts({reason:\"save\"});\n      if(paint.session) setTool(null);\n      const r = await callTool(\"undo_bitmap_edit\");\n      if (r?.structuredContent) { applyState(r.structuredContent); setSendStatus(\"已撤销上一步编辑\"); }\n    } catch (e) { setSendStatus(`撤销失败：${e.message}`); }\n  }\n\n  async function redoAction() {\n    if (standalone) {\n      if (!localHistory.future.length) return;\n      localHistory.past.push(localSnapshot());\n      applyLocalSnapshot(localHistory.future.pop());\n      setSendStatus(\"已重做编辑\");\n      return;\n    }\n    try {\n      if(paint.session) setTool(null);\n      const r = await callTool(\"redo_bitmap_edit\");\n      if (r?.structuredContent) { applyState(r.structuredContent); setSendStatus(\"已重做编辑\"); }\n    } catch (e) { setSendStatus(`重做失败：${e.message}`); }\n  }\n\n  // ---- 导入 / 导出 ----\n  function readFileAsDataUrl(file) {\n    return new Promise((resolve, reject) => {\n      const reader = new FileReader();\n      reader.onload = () => resolve(reader.result);\n      reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));\n      reader.readAsDataURL(file);\n    });\n  }\n\n  // ---- 导入来源：默认系统「下载」目录（Windows / macOS / Linux 各自解析） ----\n  const IMAGE_PICKER_TYPES = [{\n    description: \"图片\",\n    accept: {\n      \"image/png\": [\".png\"], \"image/jpeg\": [\".jpg\", \".jpeg\"], \"image/webp\": [\".webp\"],\n      \"image/gif\": [\".gif\"], \"image/bmp\": [\".bmp\"],\n    },\n  }];\n\n  /**\n   * 能否让选择器从「下载」开始：需要 File System Access API，且必须是顶层页面。\n   * 跨源 iframe（宿主侧栏）里浏览器会拒绝弹选择器，只能回退到 <input type=file>。\n   */\n  function canStartInDownloads() {\n    try { return typeof window.showOpenFilePicker === \"function\" && window.self === window.top; }\n    catch { return false; }\n  }\n\n  async function pickImagesAtDownloads() {\n    const handles = await window.showOpenFilePicker({ multiple: true, startIn: \"downloads\", types: IMAGE_PICKER_TYPES });\n    return Promise.all(handles.map((h) => h.getFile()));\n  }\n\n  async function openImportPicker() {\n    setImportMenu(false);\n    if (canStartInDownloads()) {\n      try {\n        const files = await pickImagesAtDownloads();\n        if (files?.length) await importFiles(files);\n        return;\n      } catch (err) {\n        if (err?.name === \"AbortError\") return; // 用户自己取消，不用提示\n        // 宿主策略/权限拒绝 → 回退系统文件框\n      }\n    }\n    $(\"file-input\").click();\n    setSendStatus(\"已打开系统文件选择器：宿主不允许指定起始目录，请切到「下载」；或用下拉里的「从下载目录导入」\");\n  }\n\n  /** 由服务器读「下载」目录（%USERPROFILE%\\Downloads / ~/Downloads / xdg-user-dir DOWNLOAD），不受 iframe 限制。 */\n  async function importFromDownloads() {\n    setImportMenu(false);\n    if (standalone) { setSendStatus(\"独立预览没有服务器，读不到下载目录；请用「选择图片」\"); return; }\n    try {\n      const r = await callTool(\"import_bitmap_images\", { fromDownloads: 12 });\n      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n      const imported = r?.structuredContent?.imported || [];\n      const dir = r?.structuredContent?.downloadsDir || \"下载目录\";\n      setSendStatus(imported.length ? `已从 ${dir} 导入 ${imported.length} 张图片` : `「下载」目录没有可导入的图片（${dir}）`);\n    } catch (e) { setSendStatus(`导入失败：${e.message}`); }\n  }\n\n  /** visible 显式设置；不传则切换。菜单开合只改 hidden，不做位移计算。 */\n  function setImportMenu(visible) {\n    const menu = $(\"import-menu\");\n    if (!menu) return;\n    menu.hidden = !visible;\n    $(\"import-menu-btn\").setAttribute(\"aria-expanded\", String(visible));\n  }\n  function toggleImportMenu() {\n    const menu = $(\"import-menu\");\n    if (!menu) return;\n    setImportMenu(menu.hidden);\n  }\n\n  async function importFiles(fileList) {\n    const files = [...(fileList || [])].filter((f) => /^image\\//i.test(f.type));\n    if (!files.length) { setSendStatus(\"请选择图片文件\"); return; }\n    const images = [];\n    for (const f of files) {\n      if (f.size > 8 * 1024 * 1024) { setSendStatus(`${f.name} 超过 8MB，未导入`); continue; }\n      images.push({ name: f.name, dataUrl: await readFileAsDataUrl(f) });\n    }\n    if (!images.length) return;\n    const MAX = 50;\n    if (!standalone) {\n      try {\n        const r = await callTool(\"import_bitmap_images\", { images });\n        if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n        const imported = r?.structuredContent?.imported || [];\n        setSendStatus(`已导入 ${imported.length} 张图片${r?.structuredContent?.warnings?.length ? `：${r.structuredContent.warnings.join(\"；\")}` : \"\"}`);\n      } catch (e) { setSendStatus(`导入失败：${e.message}`); }\n      return;\n    }\n    // 独立预览：直接追加到内存状态，不写磁盘；导入不计入撤销历史。\n    const base = (state?.layers?.length) || 0;\n    const added = images.map((im, k) => ({\n      index: base + k, id: im.name, name: im.name.replace(/\\.[^.]+$/, \"\"), fileName: im.name,\n      tool: \"imported\", prompt: null,\n      mime: /^data:([^;]+);/.exec(im.dataUrl)?.[1] || \"image/png\",\n      size: Math.round(im.dataUrl.length * 0.75), createdAt: null, src: im.dataUrl,\n      width: null, height: null, visible: true, locked: false, opacity: 1, offsetX: 0, offsetY: 0,\n      groupKind: \"single\",\n    }));\n    state = state || { sessions: [], warnings: [], view: { panX: 0, panY: 0, zoom: 1 } };\n    state.layers = [...(state.layers || []), ...added];\n    state.documents = [\n      ...(state.documents || []),\n      ...added.map((l) => ({ id: `single-${l.index}`, name: l.name, kind: \"single\", groupKind: \"single\", groupId: null, layerCount: 1, layerIndexes: [l.index], width: null, height: null })),\n    ];\n    state.activeDocumentId = `single-${base}`;\n    localHistory = { past: [], future: [] };\n    selectedIndex = base; selection = null;\n    applyState(state); fitView();\n    setSendStatus(`独立预览：已载入 ${added.length} 张本地图片`);\n  }\n\n  // ---- 导出：模态框设置格式 / 质量 / 倍率 / 背景 / 文件名 / 存储位置 ----\n  const EXPORT_FORMATS = {\n    png: { mime: \"image/png\", ext: \"png\", alpha: true, label: \"PNG\" },\n    jpeg: { mime: \"image/jpeg\", ext: \"jpg\", alpha: false, label: \"JPEG\" },\n    webp: { mime: \"image/webp\", ext: \"webp\", alpha: true, label: \"WebP\" },\n  };\n  let exportPickedName = null;\n  let exportNameAuto = true;\n  let exportLastAlphaBg = \"transparent\";\n\n  function exportNameFor(doc, w, h) {\n    const base = (doc?.name || \"bitmap\").replace(/[\\\\/:*?\"<>|]/g, \"_\").slice(0, 60) || \"bitmap\";\n    return `${base}-${Math.round(w || canvasSize.w)}x${Math.round(h || canvasSize.h)}`;\n  }\n\n  function exportOptions() {\n    const format = $(\"export-format\").value;\n    const fmt = EXPORT_FORMATS[format] || EXPORT_FORMATS.png;\n    const scale = Number($(\"export-scale\").value) || 1;\n    const quality = Number($(\"export-quality\").value) || 92;\n    let bg = $(\"export-bg\").value;\n    if (!fmt.alpha && bg === \"transparent\") bg = \"white\";\n    return {\n      format, fmt, scale, quality, bg,\n      bgColor: $(\"export-bg-color\").value || \"#ffffff\",\n      name: ($(\"export-name\").value || \"\").trim(),\n      location: document.querySelector('input[name=\"export-loc\"]:checked')?.value || \"download\",\n      width: Math.max(1, Math.round(canvasSize.w * scale)),\n      height: Math.max(1, Math.round(canvasSize.h * scale)),\n    };\n  }\n\n  function estimateExportSize(o) {\n    const px = o.width * o.height;\n    if (o.format === \"png\") return px * 0.8; // 无损 + alpha 的粗略均值\n    const q = Math.max(0.4, Math.min(1, o.quality / 100));\n    return px * (o.format === \"webp\" ? 0.22 : 0.35) * q * q;\n  }\n\n  function formatBytes(n) {\n    if (!Number.isFinite(n) || n <= 0) return \"未知\";\n    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;\n    return `${(n / 1024 / 1024).toFixed(1)} MB`;\n  }\n\n  function updateExportForm() {\n    const scale = Number($(\"export-scale\").value) || 1;\n    const outW = Math.max(1, Math.round(canvasSize.w * scale));\n    const outH = Math.max(1, Math.round(canvasSize.h * scale));\n    // 文件名跟随倍率自动更新；用户手动改过就不再覆盖。\n    if (exportNameAuto) $(\"export-name\").value = exportNameFor(currentDoc(), outW, outH);\n    const o = exportOptions();\n    const isPng = o.format === \"png\";\n    $(\"quality-field\").classList.toggle(\"is-disabled\", isPng);\n    $(\"export-quality\").disabled = isPng;\n    $(\"quality-value\").textContent = isPng ? \"无损\" : String(o.quality);\n    const bgSel = $(\"export-bg\");\n    const transparentOpt = bgSel.querySelector('option[value=\"transparent\"]');\n    if (transparentOpt) transparentOpt.disabled = !o.fmt.alpha;\n    $(\"bg-color-row\").hidden = bgSel.value !== \"custom\";\n    const bgLabel = { transparent: \"透明\", white: \"白色\", black: \"黑色\", custom: o.bgColor }[o.bg] || \"透明\";\n    const layers = docLayers().filter((l) => l.visible && l.src && !l.effects?.stackAdjustment).length;\n    $(\"export-summary\").textContent =\n      `${o.width} × ${o.height} px · ${o.fmt.label} · 背景${bgLabel} · ${layers} 个可见图层 · 约 ${formatBytes(estimateExportSize(o))} · 文件名 ${(o.name || exportNameFor(currentDoc(), o.width, o.height))}.${o.fmt.ext}`;\n    return o;\n  }\n\n  /** 切换格式：JPEG 不支持透明，自动落回白色；切回支持透明的格式时恢复用户原本的选择。 */\n  function onExportFormatChange() {\n    const fmt = EXPORT_FORMATS[$(\"export-format\").value] || EXPORT_FORMATS.png;\n    const bg = $(\"export-bg\");\n    const alphaBefore = bg.value;\n    if (!fmt.alpha && bg.value === \"transparent\") {\n      exportLastAlphaBg = \"transparent\";\n      bg.value = \"white\";\n    } else if (fmt.alpha && bg.value === \"white\" && exportLastAlphaBg === \"transparent\") {\n      bg.value = \"transparent\";\n    } else if (fmt.alpha && alphaBefore !== \"transparent\") {\n      exportLastAlphaBg = alphaBefore;\n    }\n    updateExportForm();\n  }\n\n  function openExportDialog() {\n    const doc = currentDoc();\n    if (!doc || !canvasSize.w || !canvasSize.h) { setSendStatus(\"没有可导出的画布\"); return; }\n    if (!docLayers().some((l) => l.visible && l.src && !l.effects?.stackAdjustment)) { setSendStatus(\"当前标签页没有可见图层\"); return; }\n    $(\"export-name\").value = exportNameFor(doc);\n    exportNameAuto = true;\n    $(\"export-progress\").textContent = \"\";\n    updateExportLocation();\n    $(\"export-mask\").hidden = false;\n    $(\"export-confirm\").focus();\n    updateExportForm();\n  }\n\n  function closeExportDialog() {\n    $(\"export-mask\").hidden = true;\n    $(\"export-images\")?.focus();\n  }\n\n  function canvasToBlob(canvas, mime, quality) {\n    return new Promise((resolve, reject) => {\n      const done = (blob) => blob?.size\n        ? resolve(blob)\n        : reject(new Error(`画布无法编码为 ${mime}（生成的图片为空）`));\n      if (mime === \"image/png\") { canvas.toBlob(done, mime); return; }\n      canvas.toBlob(done, mime, quality);\n    });\n  }\n\n  // 下载用的 blob: URL 必须等浏览器真正读完才能撤销。\n  // 宿主 webview / 慢磁盘下下载可能延迟数秒才启动，旧版固定 1s revoke 会让\n  // 浏览器拿到已失效的 URL，落盘得到 0 字节文件（表现就是“图片损坏、打不开”）。\n  const liveObjectUrls = new Set();\n  window.addEventListener(\"pagehide\", () => {\n    for (const url of liveObjectUrls) URL.revokeObjectURL(url);\n    liveObjectUrls.clear();\n  });\n\n  async function downloadBlob(blob, fileName) {\n    if (!standalone || window.parent !== window) throw new Error(\"工作台未连接，无法下载，请重新打开工作台\");\n    if (!blob?.size) throw new Error(\"导出数据为空，未生成文件\");\n    const url = URL.createObjectURL(blob);\n    liveObjectUrls.add(url);\n    const a = document.createElement(\"a\");\n    a.href = url; a.download = fileName;\n    document.body.appendChild(a);\n    try {\n      a.click();\n    } catch (err) {\n      a.remove();\n      liveObjectUrls.delete(url);\n      URL.revokeObjectURL(url);\n      throw err;\n    }\n    // 同步 remove() 在部分宿主里会连带取消下载，晚一点再摘掉锚点。\n    setTimeout(() => a.remove(), 2000);\n    // 兜底回收：页面关闭时由 pagehide 统一处理，这里给下载留足时间。\n    setTimeout(() => {\n      if (liveObjectUrls.delete(url)) URL.revokeObjectURL(url);\n    }, 5 * 60 * 1000);\n  }\n\n  function blobToDataUrl(blob) {\n    return new Promise((resolve, reject) => {\n      const r = new FileReader();\n      r.onload = () => resolve(String(r.result || \"\"));\n      r.onerror = () => reject(new Error(\"读取导出数据失败\"));\n      r.readAsDataURL(blob);\n    });\n  }\n\n  function blobToBase64(blob) {\n    return new Promise((resolve, reject) => {\n      const r = new FileReader();\n      r.onload = () => {\n        const s = String(r.result || \"\");\n        const i = s.indexOf(\",\");\n        resolve(i >= 0 ? s.slice(i + 1) : \"\");\n      };\n      r.onerror = () => reject(new Error(\"读取导出数据失败\"));\n      r.readAsDataURL(blob);\n    });\n  }\n\n  /** 宿主代下载（MCP Apps ui/download-file）：由宿主原生落盘，不在 iframe 里点 <a download>。 */\n  async function saveViaHostDownload(fileName, blob) {\n    if (!hostCapabilities?.downloadFile) throw new Error(\"宿主不支持直接下载\");\n    const base64 = await blobToBase64(blob);\n    if (!base64) throw new Error(\"导出数据为空，未生成文件\");\n    const r = await request(\"ui/download-file\", {\n      contents: [{\n        type: \"resource\",\n        resource: {\n          uri: \"file:///\" + encodeURIComponent(fileName),\n          mimeType: blob.type || \"application/octet-stream\",\n          blob: base64,\n        },\n      }],\n    }, 120000);\n    if (r?.isError) {\n      throw new Error((r.content || []).map((c) => c.text).filter(Boolean).join(\"\\n\") || \"宿主下载失败\");\n    }\n    return { fileName, via: \"host-download\" };\n  }\n\n  // 图片直接交给本地服务。分块编码，避免一次在 WebView 和宿主之间复制整张图的 base64。\n  async function saveInHost(fileName, blob, targetPath = null) {\n    if (!blob.size || blob.size > 256 * 1024 * 1024) throw new Error(\"图片为空或超过 256 MB\");\n    const size = 96 * 1024;\n    const scope = sessionHash;\n    const uploadId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, \"0\")).join(\"\");\n    for (let offset = 0; offset < blob.size; offset += size) {\n      if (disposed || scope !== sessionHash) throw new Error(\"会话已切换，请重新导出\");\n      const end = Math.min(offset + size, blob.size);\n      const dataUrl = await blobToDataUrl(blob.size <= size ? blob : blob.slice(offset, end, blob.type));\n      const args = { fileName, dataUrl, uploadId, offset, totalBytes: blob.size };\n      if (scope) args.sessionHash = scope;\n      if (targetPath) args.targetPath = targetPath;\n      const { structuredContent: result } = await callTool(\"save_export_image\", args, 60000);\n      if (end === blob.size) {\n        if (!result?.saved || result.bytes !== blob.size || !result.fileName)\n          throw new Error(\"未能确认文件完整写入，请检查下载目录\");\n        return result;\n      }\n      if (result?.next !== end || result.saved) throw new Error(\"图片传输中断，请重新导出\");\n      $(\"export-progress\").textContent = \"正在保存 \" + Math.floor(end * 100 / blob.size) + \"%\";\n    }\n  }\n\n  async function saveViaPicker(blob, fileName, fmt) {\n    let handle;\n    try {\n      handle = await window.showSaveFilePicker({\n        suggestedName: fileName,\n        startIn: \"downloads\",\n        types: [{ description: `${fmt.label} 图片`, accept: { [fmt.mime]: [`.${fmt.ext}`] } }],\n      });\n    } catch (err) {\n      if (err?.name === \"AbortError\") throw err;\n      throw Object.assign(new Error(err?.message || \"无法打开保存对话框\"), { fallback: true });\n    }\n    // 桌面宿主 / WebView2 下 writable.write(Blob) 常出现假成功但落盘 0 字节；\n    // 改写 ArrayBuffer 并在 close() 后读回校验，异常时再用 Uint8Array 重试一次。\n    const expected = blob?.size || 0;\n    const buffer = await blob.arrayBuffer();\n    let lastErr = null;\n    for (const data of [buffer, new Uint8Array(buffer)]) {\n      const writable = await handle.createWritable();\n      try {\n        await writable.write(data);\n        await writable.close();\n        let writtenSize = expected;\n        if (typeof handle.getFile === \"function\") {\n          const written = await handle.getFile();\n          writtenSize = written?.size ?? 0;\n        }\n        if (writtenSize > 0 && writtenSize === expected) {\n          exportPickedName = handle.name || fileName;\n          $(\"export-picked\").textContent = exportPickedName;\n          return handle.name || fileName;\n        }\n        lastErr = new Error(`写入后文件为 ${writtenSize} 字节（应为 ${expected} 字节）`);\n      } catch (err) {\n        await writable.abort().catch(() => {});\n        lastErr = err;\n      }\n    }\n    throw Object.assign(lastErr || new Error(\"所选位置写入失败\"), { fallback: true });\n  }\n\n  /** 把当前画布组栅格化成一张 canvas（所见即所得：含变换、混合模式、影调滤镜）。 */\n  function rasterizeCanvas(ratio) {\n    if (!stage || !imageLayer || !canvasSize.w) return null;\n    const hidden = [canvasSurface, canvasFrame].filter((n) => n && n.visible());\n    hidden.forEach((n) => n.visible(false));\n    // toCanvas 会把节点的绝对变换烘焙进去：导出前把舞台复位到 0,0 / 100%，导出后再还原。\n    const prev = { x: stage.x(), y: stage.y(), sx: stage.scaleX(), sy: stage.scaleY() };\n    stage.position({ x: 0, y: 0 });\n    stage.scale({ x: 1, y: 1 });\n    let out = null;\n    try {\n      out = imageLayer.toCanvas({ x: 0, y: 0, width: canvasSize.w, height: canvasSize.h, pixelRatio: ratio });\n    } catch { out = null; }\n    stage.position({ x: prev.x, y: prev.y });\n    stage.scale({ x: prev.sx, y: prev.sy });\n    hidden.forEach((n) => n.visible(true));\n    imageLayer.draw();\n    return out;\n  }\n\n  async function runExport() {\n    const button = $(\"export-confirm\");\n    if (button.disabled) return;\n    button.disabled = true;\n    $(\"export-progress\").textContent = \"正在生成图片…\";\n    try {\n      await exportImage();\n    } catch (err) {\n      const message = err.name === \"AbortError\" ? \"已取消保存\" : \"导出失败：\" + err.message;\n      $(\"export-progress\").textContent = message;\n      setSendStatus(message);\n    } finally {\n      button.disabled = false;\n    }\n  }\n\n  async function exportImage() {\n    const o = updateExportForm();\n    const doc = currentDoc();\n    if (!doc) throw new Error(\"没有可导出的画布\");\n    const layers = docLayers().filter((l) => l.visible && l.src && !l.effects?.stackAdjustment);\n    if (!layers.length) throw new Error(\"当前标签页没有可见图层\");\n    if (standalone && window.parent !== window) throw new Error(\"工作台连接已断开，请重新打开工作台\");\n    // 尽量复用 Konva 输出，避免高清导出时同时保留两张全尺寸画布。\n    const raster = rasterizeCanvas(o.scale);\n    const exact = raster && raster.width === o.width && raster.height === o.height;\n    const canvas = exact ? raster : document.createElement(\"canvas\");\n    if (!exact) { canvas.width = o.width; canvas.height = o.height; }\n    const ctx = canvas.getContext(\"2d\");\n    if (!ctx) throw new Error(\"画布过大，请降低导出倍率\");\n    ctx.setTransform(1, 0, 0, 1, 0, 0);\n    ctx.globalAlpha = 1;\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.imageSmoothingEnabled = true;\n    ctx.imageSmoothingQuality = \"high\";\n    if (raster && !exact) {\n      ctx.drawImage(raster, 0, 0, o.width, o.height);\n      raster.width = 0;\n    }\n    if (!raster) {\n      if (docLayers().some(l=>l.visible&&l.effects)) throw new Error(\"效果尚未渲染完成，请刷新后重试\");\n      // 兜底：没有 Konva 场景时按图层位置直接合成（不含变换与滤镜）。\n      ctx.setTransform(o.scale, 0, 0, o.scale, 0, 0);\n      for (const l of layers) {\n        try {\n          const img = await loadImage(l.src);\n          ctx.save();\n          ctx.globalAlpha = typeof l.opacity === \"number\" ? l.opacity : 1;\n          ctx.drawImage(img, l.offsetX || 0, l.offsetY || 0, l.width || img.naturalWidth || canvasSize.w, l.height || img.naturalHeight || canvasSize.h);\n          ctx.restore();\n        } catch { /* 单张失败不影响其他层 */ }\n      }\n    }\n\n    if (o.bg !== \"transparent\") {\n      ctx.setTransform(1, 0, 0, 1, 0, 0);\n      ctx.globalCompositeOperation = \"destination-over\";\n      ctx.fillStyle = o.bg === \"white\" ? \"#ffffff\" : o.bg === \"black\" ? \"#000000\" : o.bgColor;\n      ctx.fillRect(0, 0, o.width, o.height);\n    }\n    let blob;\n    try {\n      blob = await canvasToBlob(canvas, o.fmt.mime, Math.max(0.4, Math.min(1, o.quality / 100)));\n    } finally {\n      canvas.width = 0;\n    }\n    if (blob.type !== o.fmt.mime) throw new Error(\"当前环境不支持该图片格式，请改用 PNG\");\n\n    const fileName = `${(o.name || exportNameFor(doc)).replace(/[\\\\/:*?\"<>|]/g, \"_\").replace(/\\.(png|jpe?g|webp)$/i, \"\")}.${o.fmt.ext}`;\n    const info = o.width + \"×\" + o.height + \" · \" + o.fmt.label + \" · \" + formatBytes(blob.size);\n    $(\"export-progress\").textContent = \"正在保存…\";\n    let pickerFallbackMsg = \"\";\n    let pickedTargetPath = null;\n    if (o.location === \"picker\") {\n      if (!standalone) {\n        try {\n          $(\"export-progress\").textContent = \"请在系统保存对话框中选择保存位置…\";\n          const picked = await callTool(\"pick_export_path\", { fileName, ext: o.fmt.ext }, 120000);\n          const chosen = String(picked?.structuredContent?.filePath || \"\").trim();\n          if (!chosen) throw Object.assign(new Error(\"已取消保存\"), { name: \"AbortError\" });\n          pickedTargetPath = chosen;\n          exportPickedName = chosen.split(/[\\\\/]/).pop() || fileName;\n          $(\"export-picked\").textContent = exportPickedName;\n          $(\"export-progress\").textContent = \"正在保存…\";\n        } catch (err) {\n          if (err?.name === \"AbortError\") throw err;\n          pickerFallbackMsg = `无法打开保存对话框（${err.message}），已改存到`;\n          $(\"export-progress\").textContent = \"正在改存到下载目录…\";\n        }\n      } else if (typeof window.showSaveFilePicker === \"function\") {\n        try {\n          const name = await saveViaPicker(blob, fileName, o.fmt);\n          setSendStatus(\"已保存 \" + name + \"（\" + info + \"）\");\n          closeExportDialog();\n          return;\n        } catch (err) {\n          if (err?.name === \"AbortError\") throw err;\n          pickerFallbackMsg = `无法写入所选位置（${err.message}），已改存到`;\n          $(\"export-progress\").textContent = \"所选位置写入异常，正在改存到下载目录…\";\n        }\n      }\n    }\n    if (standalone) {\n      await downloadBlob(blob, fileName);\n      setSendStatus((pickerFallbackMsg ? pickerFallbackMsg + \"浏览器下载目录：\" : \"已请求下载 \") + fileName + \"（\" + info + \"）\");\n    } else {\n      const saved = await saveInHost(fileName, blob, pickedTargetPath);\n      setSendStatus((pickerFallbackMsg ? pickerFallbackMsg : \"已导出 \") + (saved.filePath || saved.fileName) + \"（\" + info + \"）\");\n    }\n    closeExportDialog();\n  }\n\n  // ---- 底部对话框：把「选区 + 操作图层 + 意图」交给 Agent，取图/生成方式由 Agent 判断 ----\n  function setSendStatus(text) { $(\"send-status\").textContent = text; }\n\n  let clipBusy=false;\n  function syncClipButton(){\n    const button=$(\"layer-clip\"), layers=docLayers();\n    const pos=layers.findIndex(l=>l.index===selectedIndex), layer=layers[pos], below=layers[pos-1];\n    const active=!!layer?.effects?.clipped;\n    const reason=!layer||layer.effects?.stackAdjustment?\"请选择内容图层\":layer.locked?\"请先解锁图层\":\n      active?\"\":layer.effects?.mask?.below?\"请先将跨层蒙版改为仅本层\":\n      !below||below.effects?.stackAdjustment?\"需要下方紧邻内容图层\":\"\";\n    button.disabled=!!reason||clipBusy;\n    button.setAttribute(\"aria-pressed\",String(active));\n    button.title=reason?\"剪切蒙版 · \"+reason:active?\"释放剪切蒙版\":\"创建剪切蒙版 · 仅在下方基底层的不透明区域显示\";\n  }\n  $(\"layer-clip\").onclick=async()=>{\n    const layer=findLayer(selectedIndex);\n    if(!layer||$(\"layer-clip\").disabled)return;\n    const clip=!layer.effects?.clipped,scope=sessionHash,doc=activeDocId;\n    clipBusy=true;\n    syncClipButton();\n    try{\n      await studioStart(async()=>{\n        if(standalone){\n          pushLocalEdit();\n          layer.effects={...layer.effects,clipped:clip};\n          await renderLayers();\n          renderPanel();\n        }else{\n          const r=await callTool(\"layer_effects\",{index:layer.index,action:clip?\"clip\":\"unclip\"});\n          if(scope!==sessionHash||doc!==activeDocId)return;\n          applyState(r.structuredContent);\n        }\n        setSendStatus(clip?\"已创建剪切蒙版 · 再次点击可释放\":\"已释放剪切蒙版\");\n      });\n    }catch(e){setSendStatus(\"剪切蒙版操作失败：\"+e.message);}\n    finally{clipBusy=false;syncClipButton();}\n  };\n\n  function updateTargetLabel() {\n    syncClipButton();\n    syncBlend();\n    const raster=$(\"layer-raster\"),target=findLayer(selectedIndex);\n    $(\"layer-file-tools\").hidden=standalone;\n    $(\"layer-import\").disabled=!currentDoc();\n    $(\"fx-adjust\").disabled=$(\"fx-smart\").disabled=!target||!!target.effects?.stackAdjustment;\n    raster.disabled=target?.format!==\"svg\"||!!target.locked||!!target.effects?.original;\n    raster.title=target?.format!==\"svg\"?\"请选择 SVG 图层\":target.locked?\"请先解锁图层\":target.effects?.original?\"请先解除智能对象保护\":\"转为 PNG 并保存原始图和 SVG 源文件\";\n    const doc = currentDoc();\n    const layers = docLayers();\n    const sel = selectedIndex != null ? findLayer(selectedIndex) : null;\n    const parts = [];\n    if (doc) parts.push(`标签页「${doc.tabLabel ? `${doc.tabLabel} · ` : \"\"}${doc.name}」`);\n    if (layers.length) parts.push(doc?.kind === \"stack\" ? `分层图 ${layers.length} 层` : \"单图\");\n    if (sel) parts.push(`选中 ${sel.name}`);\n    if ([\"rect\", \"poly\", \"free\"].includes(tool)) parts.push(TOOL_NAMES[tool]);\n    $(\"edit-target\").textContent = parts.length ? parts.join(\" · \") : \"选择图层或圈选区域后，在下方描述修改要求\";\n  }\n\n  /** 操作图层：优先选中层；未选中则取标签页最上层（视觉上最前面的那一层）。 */\n  function targetLayer() {\n    const sel = selectedIndex != null ? findLayer(selectedIndex) : null;\n    if (sel) return sel;\n    return docLayers().filter(l=>!l.effects?.stackAdjustment).at(-1) || null;\n  }\n\n  /** 图层 PNG 的绝对路径：Agent 可以直接读这张图当参考。 */\n  function layerPath(layer) {\n    if (layer?.effects?.stackAdjustment || !layer?.fileName || !state?.directory) return null;\n    return `${String(state.directory).replace(/\\/+$/, \"\")}/${layer.fileName}`;\n  }\n\n  /**\n   * 组装发到 Agent 会话的修改请求。\n   * 局部修改靠两件事定位：选区在画布内的坐标 + 被操作图层的 PNG（带绝对路径）。\n   * 取哪张图当参考（单图 / 每层 / 合并单图）与生成方式都由 Agent 判断，所以这里只陈述事实 + 工具入口。\n   */\n  function buildEditMessage(text) {\n    const doc = currentDoc();\n    const layers = docLayers();\n    const selected=findLayer(selectedIndex);\n    if(selected?.effects?.stackAdjustment)return [\n      \"[独立调整图层] sessionHash=\"+sessionHash+\"，index=\"+selected.index+\"，当前参数 \"+JSON.stringify(selected.effects.stackAdjustment),\n      \"本层影响下方合成结果。修改现有参数用 layer_effects 的 setAdjustmentLayer，增加另一种参数用 addAdjustmentLayer。\",text\n    ].join(\"\\n\");\n    const layer = targetLayer();\n    const region = regionForMessage();\n    const dir = state?.directory || null;\n    const q = (v) => JSON.stringify(v);\n    const out = [];\n\n    out.push(\"[位图局部修改] 优先使用本地工具完成编辑，需要生图时取图、生成并回写。\");\n    out.push(`画布：标签页「${doc?.tabLabel ? `${doc.tabLabel} · ` : \"\"}${doc?.name || \"位图画布\"}」${doc?.width || \"?\"}×${doc?.height || \"?\"}（${doc?.kind === \"stack\" ? `分层图 ${doc?.layerCount ?? layers.length} 层` : \"单图\"}）；sessionHash=${sessionHash}；projectId=${doc?.projectId || \"无\"}；documentId=${doc?.id || \"无\"}；会话目录 ${dir || \"未知\"}。`);\n\n    out.push(\"\");\n    if (region) {\n      const b = region.bbox;\n      out.push(`【选区 · 最重要】${region.type === \"rect\" ? \"矩形\" : region.type === \"polygon\" ? \"多边形\" : \"手绘轮廓\"}${b ? ` · 画布内 x=${b.x} y=${b.y} w=${b.width} h=${b.height}` : \"\"}（左上角原点，单位 px）`);\n      if (region.type === \"rect\") out.push(`  region = ${q({ type: \"rect\", x: region.x, y: region.y, width: region.width, height: region.height })}`);\n      else out.push(`  轮廓点 ${region.points.length} 个（按顺序连接闭合，不要用外接矩形替代）：${q(region.points)}`);\n    } else {\n      out.push(\"【选区】本次没有选区，按整张画布处理。\");\n    }\n\n    out.push(\"\");\n    if (layer) {\n      const abs = layerPath(layer);\n      out.push(`【操作图层 · 最重要】「${layer.name}」index=${layer.index}，${layer.width || \"?\"}×${layer.height || \"?\"}，画布内偏移 (${layer.offsetX || 0}, ${layer.offsetY || 0})。`);\n      out.push(abs ? `  PNG 文件：${abs}　修改只影响这一层，可直接读这张图作为参考。` : \"  该层图片已内联在状态中（无本地路径）。\");\n      if (region?.bbox) {\n        const ox = layer.offsetX || 0, oy = layer.offsetY || 0;\n        out.push(`  选区换算到该层像素坐标约 (${Math.round(region.bbox.x - ox)}, ${Math.round(region.bbox.y - oy)}) ${Math.round(region.bbox.width)}×${Math.round(region.bbox.height)}。`);\n      }\n    } else {\n      out.push(\"【操作图层】当前标签页没有可操作图层。\");\n    }\n\n    const vTarget = vecTargetForMessage();\n    if(vTarget?.elementIds.length>1){\n      out.push(\"【SVG 对象选择】\"+q(vTarget));\n      out.push(\"编辑范围为 elementIds 中的全部元素。保持各元素独立和既有分组关系。\"+\n        (vTarget.groupId?\"使用 transform_vector_elements 整体变换此组，旋转和缩放以组选框中心为原点。\":\"需要一起变换时先用 transform_vector_elements 的 operation=group 打组。\"));\n    }else if (vTarget) {\n      out.push(\"\");\n      out.push(\"【本次修改目标 · 最重要】用户用「对象选择」箭头在画布上点选了一个图形，只改这一个元素，同层其他图形不要动。\");\n      out.push(`  目标元素：图层 index=${vTarget.layerIndex}，elementId=${q(vTarget.elementId)}，类型=${vTarget.tag}${vTarget.bbox ? `，包围盒 x=${vTarget.bbox.x} y=${vTarget.bbox.y} w=${vTarget.bbox.width} h=${vTarget.bbox.height}` : \"\"}${vTarget.text ? `，文字内容「${vTarget.text}」` : \"\"}。`);\n      out.push(`  做法：先 list_vector_elements({ index: ${vTarget.layerIndex} }) 确认 elementId，再改这一个元素——`);\n      out.push(`    改颜色/几何：update_vector_element({ index: ${vTarget.layerIndex}, elementId: ${q(vTarget.elementId)}, fill|stroke|strokeWidth|opacity|x|y|width|height… })`);\n      out.push(`    移动：move_vector_element({ index: ${vTarget.layerIndex}, elementId: ${q(vTarget.elementId)}, dx, dy })；删除：delete_vector_element({ index, elementId })`);\n      out.push(\"  不要用 write_layer_svg 整层重写，也不要动同层的其他图形；改完仍在内存草稿里，需要落盘时提醒我 Ctrl+S（save_bitmap_documents）。\");\n    }\n\n    out.push(\"\");\n    const layerList = layers\n      .map((l, i) => `#${i + 1}「${l.name}」index=${l.index}${l.locked ? \"，已锁定\" : \"\"}${!l.visible ? \"，已隐藏\" : \"\"} → ${layerPath(l) || \"（无本地路径）\"}`)\n      .join(\"\\n  \");\n    out.push(`【图层栈】共 ${layers.length} 个 PNG（从底到顶）：\\n  ${layerList || \"无\"}`);\n    out.push(\"图层数量恒等于 PNG 数：不要虚增或删除图层，除非我明确要求拆图。\");\n\n    out.push(\"\");\n    out.push(`【用户要求】${text}`);\n\n    out.push(\"\");\n    out.push(`【参考图 · 由你判断该取哪一种】get_bitmap_image({ sessionHash, documentId: ${q(doc?.id || null)}, mode })`);\n    out.push(`  - 只改这一层、只要这一层当参考 → mode:\"layer\", layerIndex:${layer?.index ?? \"?\"}`);\n    out.push('  - 要看整张成品（分层图所有可见层合并后的单图）→ mode:\"merged\"');\n    out.push('  - 要每层各自作为参考（多图参考 / 逐层理解）→ mode:\"layers\"');\n    out.push('  - 单图标签页就取那张图 → mode:\"single\"；拿不准 → mode:\"auto\"（单图给图、分层图给合并图）');\n    out.push(\"  返回里带本地绝对路径，可直接作为 Seedream 的参考图。\");\n\n    out.push(\"\");\n    out.push(\"火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。审核拒绝不得换工具绕过。保留参考图、选区、尺寸、透明度和数量。\");\n    out.push('【方舟可用时】generate_bitmap({ tool, prompt, referenceIndexes, resultKind, replaceIndex })：tool 与 resultKind 由你决定——参考图 1 张用 image_to_image、多张用 multi_image_fusion、纯提示词用 text_to_image；需要拆成多层用 resultKind:\"layer-stack\"。');\n\n    out.push(\"【外部生图回写】只将本次真实结果传给 register_generated_images，images 每项填 sourcePath 绝对路径或 dataUrl。单图 single，组图 sequence，拆层 layer-stack。generate_bitmap 成功后无需再次导入。\");\n    out.push(`  - 替换当前层时附上 sessionHash、documentId=${doc?.id || \"请先查询\"} 和 replaceIndex=${layer?.index ?? \"请先查询\"}。没有可读文件时交付已有结果并说明未写回，勿重复生成。`);\n    out.push(\"  - 想把分层图固化成单图（新增一张，不动原层）：merge_layers_to_single({ documentId })。\");\n    out.push(\"  - 画布：resize_canvas({ documentId, width, height, syncLayers }) / crop_canvas({ documentId, x, y, width, height })。\");\n    out.push(\"\");\n    out.push(\"【图层编辑 · 需要时用】\");\n    out.push(\"  - 移动 / 旋转 / 缩放：set_layer_transform({ index, x, y, rotation, scaleX, scaleY }) —— rotation 绕图层中心（度，正数顺时针），scale 也绕中心；reset:true 复位。\");\n    out.push(\"  - 混合模式：set_layer_blend({ index, mode }) —— multiply / screen / overlay / soft-light / color-dodge …\");\n    out.push(\"  - 影调与效果：set_layer_adjustments({ index, adjustments:{ brightness, contrast, saturation, hue, gamma, levels:{black,white,gamma}, curves:[[x,y],…], invert, grayscale, blur, sharpen } })\");\n    out.push(\"  - 重置：reset_layer_effects({ index })。以上都是非破坏性的，随时可改；crop_canvas / resize_canvas(syncLayers) 会把它们烘焙进像素并清空。\");\n    out.push(\"【可用工具】describe_bitmap_tools（场景索引与调用链，拿不准先用它）· list_bitmap_pages · get_bitmap_image · replace_layer_image · import_bitmap_images · merge_layers_to_single · resize_canvas · crop_canvas · set_layer_transform · set_layer_blend · set_layer_adjustments · reset_layer_effects · list_vector_elements · update_vector_element · move_vector_element · add_vector_element · delete_vector_element · write_layer_svg · save_bitmap_documents\");\n    return out.join(\"\\n\");\n  }\n\n  /** 生成入口：把「选区坐标 + 操作图层 PNG + 意图」投递到 Agent 会话。 */\n  async function sendEdit() {\n    if (sending) return;\n    const text = $(\"prompt\").value.trim();\n    if (!text) { setSendStatus(\"请先写提示词\"); return; }\n    const message = buildEditMessage(text);\n    if (standalone) {\n      $(\"prompt\").value = message;\n      setSendStatus(\"独立预览不调用 API：已生成完整提示词，可复制到 Qoder 会话发送\");\n      try { await navigator.clipboard?.writeText(message); } catch { /* 忽略剪贴板权限 */ }\n      return;\n    }\n    await sendToAgent(message);\n  }\n\n  /** 投递到 Agent 会话；宿主不支持时保留完整提示词让用户手动发送。 */\n  async function sendToAgent(message) {\n    const region = regionForMessage();\n    const doc = currentDoc();\n    const layer = targetLayer();\n    const objects=vecTargetForMessage();\n    sending = true;\n    $(\"send\").disabled = true;\n    setSendStatus(\"正在把选区与操作图层发送到会话…\");\n    try {\n      if (hostCapabilities.updateModelContext) {\n        await request(\"ui/update-model-context\", {\n          content: [{\n            type: \"text\",\n            text: objects\n              ? `SVG ${objects.groupId?\"组\":\"对象\"} · ${objects.elementIds.join(\"、\")}`\n              : region\n              ? `位图局部修改 · ${region.type === \"freehand\" ? \"手绘轮廓\" : region.type === \"polygon\" ? \"多边形选区\" : \"矩形选区\"} · ${doc?.name || \"画布\"}`\n              : `位图画布：${doc?.name || \"无\"} ${doc?.width || \"?\"}×${doc?.height || \"?\"}`,\n            _meta: { \"qoder/title\": \"位图选区\", \"qoder/group\": { title: \"Seedream 位图修改\" } },\n          }],\n          structuredContent: {\n            plugin: \"seedream-bitmap-workbench\", sessionHash,\n            projectId: doc?.projectId || null, documentId: doc?.id || null, documentKind: doc?.kind || null,\n            layerIndexes: doc?.layerIndexes || [], layerCount: docLayers().length,\n            selectedIndex, region,\n            targetLayer: layer ? { index: layer.index, name: layer.name, path: layerPath(layer) } : null,\n            ...(layer?.effects?.stackAdjustment ? {editMode:\"adjustment\",values:layer.effects.stackAdjustment} : objects ? { editMode: objects.groupId?\"group\":\"element\", vectorTarget: objects } : {}),\n            generationPolicy: { preferred:\"volcengine_ark\", onUnavailable:\"use_agent_image_tool\", onNoTool:\"report_unavailable\", writeBack:\"register_generated_images\" },\n            imageTools: [\"generate_bitmap\", \"register_generated_images\", \"list_bitmap_pages\", \"get_bitmap_image\", \"replace_layer_image\"],\n            layerTools: [\"layer_effects\", \"set_layer_transform\", \"set_layer_blend\", \"set_layer_adjustments\", \"reset_layer_effects\"],\n            vectorTools: [\"list_vector_elements\", \"transform_vector_elements\", \"update_vector_element\", \"move_vector_element\", \"add_vector_element\", \"delete_vector_element\", \"write_layer_svg\"],\n          },\n        }, 12000);\n      }\n      if (!hostCapabilities.message) throw new Error(\"宿主不支持直接发送到会话\");\n      await request(\"ui/message\", {\n        role: \"user\", content: [{ type: \"text\", text: message }],\n        _meta: { \"qoder/message\": { target: \"active\", send: true } },\n      }, 12000);\n      setSendStatus(layer?.effects?.stackAdjustment?\"已向会话发送调整图层和当前参数\":\"已发送到会话，修改目标为当前选择的内容。\");\n      $(\"prompt\").value = \"\";\n    } catch (err) {\n      $(\"prompt\").value = message;\n      setSendStatus(`发送失败：${err.message}；完整提示词已留在输入框，可手动发送。`);\n    } finally {\n      sending = false;\n      $(\"send\").disabled = false;\n    }\n  }\n\n  // ---- 状态应用与面板 ----\n  function applyState(s) {\n    if(disposed)return;\n    ++refreshId; refreshing = false;\n    const prevDoc = activeDocId;\n    const prevSession = sessionHash;\n    state = s;\n    renderFolderState(s);\n    // 矢量模型以服务端 SVG 为唯一来源：每次整份状态回来都重解析（保存 / 撤销后模型会变）\n    vecModels.clear();\n    sessionHash = s.workspaceMode ? s.sessionHash : s.sessionHash || sessionHash;\n    const docs = s.documents || [];\n    activeDocId = docs.some((d) => d.id === s.activeDocumentId) ? s.activeDocumentId : (docs[0]?.id || null);\n    selectedIndex = typeof s.selected === \"number\" ? s.selected : null;\n    const changedTab=prevDoc!==activeDocId || prevSession!==sessionHash;\n    if(changedTab || s.revisionApplied){\n      // 只丢弃旧页面的交互状态，不能用 clearSelection 向新页面提交空选区。\n      selection=null;\n      drawing=false;\n      lastPolyDown={t:0,x:0,y:0};\n      selectionRevision=0;\n      ++selectionSerial;\n      clearVectorSelection(true);\n      drawSelection();\n    }\n    if(tool===\"brush\" && maskTarget){\n      if(changedTab || !findLayer(maskTarget.index) || (maskTarget.id && !findLayer(maskTarget.index).effects?.adjustments?.some(a=>a.id===maskTarget.id)))setTool(null);\n      else selectedIndex=maskTarget.index;\n    }\n    if (changedTab || selectedIndex == null) {\n      flatten = false;\n    }\n    if (changedTab) {\n      teardownPaint(true);\n      releaseLayerImages();\n      layerDrag = null; drag = null;\n      // 换了标签页：未落笔的文字属于旧图层，直接丢弃，避免写到别的标签页上\n      if (text.items.length) {\n        text.items = []; text.sel = null; text.drag = null;\n        $(\"text-bar\").hidden = true;\n        text.group?.destroyChildren();\n      }\n    }\n    const region = s.selection?.documentId === activeDocId && s.selection.region;\n    const acceptSelection=s.revisionApplied||changedTab||\n      (!drawing && selection?.closed!==false && !selectionPending && (s.revision??0)>=selectionRevision);\n    if(acceptSelection&&!region)selection=null;\n    if(acceptSelection && region && !drawing){\n      const {x,y,width,height} = region;\n      selection = region.type === \"rect\"\n        ? {kind:\"rect\",points:[[x,y],[x+width,y+height]],bbox:{x,y,width,height},closed:true}\n        : {kind:region.type === \"polygon\" ? \"poly\" : \"free\",points:region.points || [],bbox:region.bbox,closed:true};\n      selection.layerIndex=selectedIndex;\n    }\n    if(s.workspaceMode===\"folder\" && !stage)ensureStage();\n    if (s.view && stage) {\n      stage.position({ x: s.view.panX || 0, y: s.view.panY || 0 });\n      stage.scale({ x: s.view.zoom || 1, y: s.view.zoom || 1 });\n    }\n    renderTabs();\n    const rendering = renderLayers().then(()=>{\n      if(disposed || state!==s)return;\n      if(changedTab && !s.view?.restored && !standalone)fitView();\n    }).catch(error=>{\n      if(disposed || state!==s)return;\n      setSendStatus(\"画布加载失败，请点击刷新重试：\"+error.message);\n    });\n    renderPanel();\n    renderSessions();\n    const doc = currentDoc();\n    $(\"status-dimensions\").textContent = `${docs.length} 标签页 · ${s.layers?.length || 0} 图层`;\n    $(\"tool-label\").textContent = tool ? TOOL_NAMES[tool] : `选择图层 · ${doc?.kind === \"stack\" ? \"叠加模式\" : \"浏览模式\"}`;\n    if(tool===\"brush\" && maskTarget)$(\"tool-label\").textContent=maskTarget.id?\"本层调整蒙版\":\"蒙版画笔\";\n    renderCanvasInfo();\n    syncLayerHandles();\n    $(\"notice\").hidden = !(s.warnings && s.warnings.length);\n    $(\"notice\").textContent = s.warnings?.join(\"；\") || \"\";\n    updateTargetLabel();\n    updateHistoryButtons();\n    updateMergeButton();\n    return rendering;\n  }\n\n  function renderTabs() {\n    $(\"fx-tools\").hidden = standalone;\n    $(\"library-open\").hidden = $(\"new-project\").hidden = standalone;\n    $(\"new-tab\").hidden = standalone;\n    const box = $(\"doc-tabs\");\n    box.replaceChildren();\n    const docs = state?.documents || [];\n    if (!docs.length) {\n      const span = document.createElement(\"span\");\n      span.className = \"doc-title\";\n      span.textContent = \"位图画布\";\n      box.appendChild(span);\n    }\n    for (const d of docs) {\n      const wrap = document.createElement(\"div\");\n      wrap.className = `doc-tab${d.id === activeDocId ? \" active\" : \"\"}`;\n      const btn = document.createElement(\"button\");\n      btn.className = \"doc-title\";\n      btn.dataset.docId = d.id;\n      if(tabSwitch?.target===d.id)btn.setAttribute(\"aria-busy\",\"true\");\n      btn.setAttribute(\"role\", \"tab\");\n      btn.setAttribute(\"aria-selected\", String(d.id === activeDocId));\n      btn.title = (d.kind === \"stack\"\n        ? `分层叠加：${d.layerCount} 个图层${d.unsaved ? \"（有未保存的矢量图层：Ctrl+S 存成 .svg）\" : \"\"}`\n        : `独立图片（组图标签页）${d.unsaved ? \"（未保存：Ctrl+S 存成 .svg）\" : \"\"}`)\n        + (d.width && d.height ? ` · 画布 ${d.width}×${d.height}` : \"\");\n      const tag = document.createElement(\"span\"); tag.className = \"tab-tag\"; tag.textContent = d.tabLabel || String.fromCharCode(65 + docs.indexOf(d));\n      btn.append(tag);\n      if (d.unsaved) {\n        // 内存模式：内容还没落到磁盘，标签上挂一个 *（Ctrl+S 后消失）\n        const star = document.createElement(\"span\");\n        star.className = \"tab-dirty\";\n        star.textContent = \"*\";\n        star.title = \"有未保存的矢量图层：Ctrl+S 存成 .svg\";\n        btn.append(star);\n      }\n      const name = document.createElement(\"span\"); name.className = \"tab-name\"; name.textContent = d.name;\n      btn.append(name);\n      // 关闭标签页：放在标签右侧，独立按钮（不嵌套在标签按钮里，避免点击冲突）。\n      const close = document.createElement(\"button\");\n      close.className = \"tab-close\";\n      close.dataset.closeDoc = d.id;\n      close.setAttribute(\"aria-label\", `关闭标签页 ${d.name}`);\n      close.title = `关闭标签页「${d.tabLabel ? `${d.tabLabel} · ` : \"\"}${d.name}」：PNG 文件保留在会话目录，可用 close_bitmap_document {restore:true} 恢复`;\n      close.innerHTML = '<svg viewBox=\"0 0 10 10\" aria-hidden=\"true\"><path d=\"M2 2l6 6M8 2l-6 6\"/></svg>';\n      wrap.append(btn, close);\n      box.appendChild(wrap);\n    }\n  }\n\n  /** 关闭标签页：宿主态交给 close_bitmap_document（归档、PNG 保留可恢复）；独立预览只从内存移除。 */\n  const projects = $(\"projects\");\n  let projectBusy = false;\n  async function projectAction(fn) {\n    if (projectBusy) return;\n    projectBusy = true;\n    $(\"project-error\").textContent = \"\";\n    try {\n      await fn();\n      if (projects.open) renderProjects();\n    } catch (err) { $(\"project-progress\").textContent = \"\"; $(\"project-error\").textContent = err.message; }\n    finally { projectBusy = false; }\n  }\n  async function changeProject(args) {\n    if (args.action === \"create\" && text.items.length) await bakeTexts({reason:\"switch-doc\"});\n    const r = await callTool(\"manage_bitmap_project\",args);\n    applyState(r.structuredContent);\n  }\n  function renderProjects() {\n    const docs = state?.documents || [];\n    $(\"project-export\").disabled = !currentDoc();\n    const list = $(\"project-list\");\n    list.replaceChildren();\n    $(\"project-heading\").textContent = \"会话 \" + (sessionHash?.slice(0,8) || \"未命名\") + \"  /  \" + docs.length + \" 个标签页\";\n    function button(row,label,action,disabled=false) {\n      const b = document.createElement(\"button\");\n      b.textContent = label;\n      b.disabled = disabled;\n      b.onclick = () => projectAction(action);\n      row.append(b);\n    }\n    docs.forEach((d,i) => {\n      const row = document.createElement(\"div\");\n      row.className = \"project-row\" + (d.id === activeDocId ? \" active\" : \"\");\n      const name = document.createElement(\"input\");\n      name.className = \"project-name\"; name.value = d.name; name.maxLength = 80;\n      name.setAttribute(\"aria-label\",d.tabLabel + \" 项目名称\");\n      const info = document.createElement(\"small\");\n      info.textContent = (d.kind === \"single\" ? \"单图\" : d.layerCount + \" 层\") + \" · \" + d.width + \"×\" + d.height;\n      row.append(d.tabLabel + (d.unsaved ? \" *\" : \"\"),name,info);\n      const rename = () => changeProject({action:\"rename\",documentId:d.id,name:name.value});\n      name.onkeydown = e => { if (e.key === \"Enter\") projectAction(rename); };\n      button(row,\"改名\",rename);\n      button(row,\"↑\",()=>changeProject({action:\"move\",documentId:d.id,position:i}),!i);\n      button(row,\"↓\",()=>changeProject({action:\"move\",documentId:d.id,position:i+2}),i===docs.length-1);\n      button(row,d.id === activeDocId ? \"当前\" : \"打开\",async()=>{await selectDocument(d.id); projects.close();});\n      button(row,d.unsaved ? \"保存并归档\" : \"归档\",()=>closeDocumentTab(d.id));\n      list.append(row);\n    });\n    const closed = state?.archivedDocuments || [];\n    if (closed.length) {\n      const h = document.createElement(\"h3\"); h.textContent = \"已归档\"; list.append(h);\n      for (const d of closed) {\n        const row = document.createElement(\"div\"); row.className = \"project-row\";\n        const label = document.createElement(\"span\"); label.className = \"project-name\";\n        label.textContent = d.name + \" · \" + d.layerCount + \" 层\"; row.append(label);\n        button(row,\"恢复\",async()=>{\n          const r = await callTool(\"close_bitmap_document\",{documentId:d.id,restore:true});\n          applyState(r.structuredContent);\n        });\n        list.append(row);\n      }\n    }\n  }\n  function openProjects() {\n    $(\"project-progress\").textContent = \"\";\n    $(\"project-error\").textContent = \"\";\n    $(\"project-name\").value = \"项目 \" + ((state?.documents?.length || 0)+1);\n    $(\"project-width\").value = currentDoc()?.width || 1920;\n    $(\"project-height\").value = currentDoc()?.height || 1080;\n    renderProjects(); projects.showModal(); $(\"project-name\").select();\n  }\n  $(\"new-tab\").onclick = openProjects;\n  $(\"projects-close\").onclick = () => projects.close();\n  $(\"project-form\").onsubmit = e => {\n    e.preventDefault();\n    projectAction(async()=>{\n      await changeProject({action:\"create\",name:$(\"project-name\").value,\n        width:$(\"project-width\").valueAsNumber,height:$(\"project-height\").valueAsNumber});\n      projects.close();\n    });\n  };\n\n  // Self-contained snapshot of one tab. No local paths, session credentials or other tabs.\n  function portableSnapshot(s) {\n    const doc = s.documents.find(d=>d.id===s.activeDocumentId);\n    if (!doc || !doc.layerIndexes.length) throw new Error(\"请先打开要导出的标签页\");\n    const layers = doc.layerIndexes.map(index=>{\n      const l = s.layers.find(item=>item.index===index);\n      if (!l || (l.format===\"svg\" ? !l.svg : !l.src?.includes(\";base64,\")))\n        throw new Error(\"图层未加载完整，请先刷新工作台\");\n      const {name,visible,locked,opacity,offsetX,offsetY,rotation,scaleX,scaleY,blend,adjustments}=l;\n      return {name,visible,locked,opacity,offsetX,offsetY,rotation,scaleX,scaleY,blend,adjustments,effects:l.effects||null,\n        ...(l.format===\"svg\" ? {format:\"svg\",svg:l.svg} : {format:\"bitmap\",base64:l.src.split(\",\")[1]})};\n    });\n    return {format:\"SeedreamKit.project\",version:1,name:doc.name,width:doc.width,height:doc.height,\n      selected:doc.layerIndexes.indexOf(s.selected),layers};\n  }\n\n  async function exportProjectFile() {\n    const target = currentDoc();\n    if (!target) throw new Error(\"请先选择标签页\");\n    if (!target.width || !target.height || target.width>16384 || target.height>16384 || target.width*target.height>64000000) throw new Error(\"当前画布尺寸不支持项目备份\");\n    const fileName = target.name.replace(/[\\\\/:*?\"<>|]/g,\"-\").slice(0,72)+\".seedream.json\";\n    let handle;\n    if (typeof window.showSaveFilePicker===\"function\") {\n      try {\n        handle=await window.showSaveFilePicker({suggestedName:fileName,types:[{description:\"SeedreamKit 项目\",accept:{\"application/json\":[\".json\"]}}]});\n      } catch (e) { if (e.name===\"AbortError\") return; if (![\"SecurityError\",\"NotAllowedError\"].includes(e.name)) throw e; }\n    }\n    $(\"project-progress\").textContent=\"正在读取当前标签页…\";\n    if (text.items.length) await bakeTexts({reason:\"save\"});\n    const snapshot=(await callTool(\"get_bitmap_state\")).structuredContent;\n    if (snapshot.activeDocumentId!==target.id || snapshot.sessionHash!==sessionHash) throw new Error(\"标签页已切换，请重新导出\");\n    for(const i of target.layerIndexes){\n      const l=snapshot.layers.find(l=>l.index===i);\n      const source=l?.effects?.original;\n      if(l?.effects?.brushBase)l.effects.brushBase={format:\"bitmap\",base64:await readBrushBase(i,l.effects.brushBase.asset)};\n      if(!source) continue;\n      let offset=0;\n      const chunks=[];\n      do {\n        const r=await rpcTool(\"read_bitmap_chunk\",{sessionHash,index:i,original:true,stamp:source.asset,offset});\n        chunks.push(r.structuredContent.data);\n        offset=r.structuredContent.next;\n      } while(offset!=null);\n      const base64=chunks.join(\"\");\n      l.effects.original=source.format===\"svg\"?\n        {format:\"svg\",svg:new TextDecoder().decode(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)))}:\n        {format:\"bitmap\",base64};\n    }\n    const file=portableSnapshot(snapshot);\n    if (snapshot.warnings?.some(w=>w.includes(\"读取失败\"))) {\n      const failed=snapshot.layers.filter(l=>target.layerIndexes.includes(l.index)&&!l.src&&!l.svg);\n      if (failed.length) throw new Error(\"请先恢复缺少的图层文件\");\n    }\n    const pixels=snapshot.layers.filter(l=>target.layerIndexes.includes(l.index)).reduce((sum,l)=>{\n      if(l.width>16384 || l.height>16384 || l.width*l.height>64000000) throw new Error(\"图层尺寸超过备份上限\");\n      return sum+l.width*l.height;\n    },0);\n    if (pixels>256000000) throw new Error(\"图层总像素超过备份上限\");\n    const blob=new Blob([JSON.stringify(file)],{type:\"application/json\"});\n    if (blob.size>128*1024*1024 || file.layers.length>256) throw new Error(\"超出项目上限（128 MB、256 个图层）\");\n    if (handle) {\n      const stream=await handle.createWritable();\n      try { await stream.write(blob); await stream.close(); }\n      catch (err) { await stream.abort().catch(()=>{}); throw err; }\n    } else if (!standalone) {\n      // 宿主 iframe 里不点 <a download>：会被拦截成 0 字节并可能把工作台跳走。\n      if (hostCapabilities?.downloadFile) await saveViaHostDownload(fileName, blob);\n      else throw new Error(\"当前宿主不支持直接保存，请使用「选择保存位置」另存项目备份\");\n    } else await downloadBlob(blob,fileName);\n    $(\"project-progress\").textContent=(handle?\"已保存 \":standalone?\"已请求下载，请确认文件已保存 \":\"已交给宿主保存 \")+(handle?.name||fileName)+\" · \"+file.layers.length+\" 层\";\n  }\n\n  async function importProjectFile(file) {\n    if (!file || file.size>128*1024*1024) throw new Error(\"请选择不超过 128 MB 的项目 JSON\");\n    const raw=(await file.text()).replace(/^\\uFEFF/,\"\");\n    let project;\n    try { project=JSON.parse(raw); } catch { throw new Error(\"无法读取 JSON，请检查文件是否完整\"); }\n    if (text.items.length) await bakeTexts({reason:\"switch-doc\"});\n    if (project?.format===\"SeedreamKit.project\") {\n      const uploadId=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,\"0\")).join(\"\");\n      const hash=sessionHash;\n      let result;\n      for (let offset=0;offset<raw.length;) {\n        const data=raw.slice(offset,offset+131072);\n        const last=offset+data.length===raw.length;\n        $(\"project-progress\").textContent=last?\"正在校验并恢复图层…\":\"正在导入 \"+Math.floor(offset/raw.length*100)+\"%\";\n        result=await request(\"tools/call\",{name:\"import_project_chunk\",arguments:{\n          ...(hash?{sessionHash:hash}:{}),uploadId,offset,data,last}},last?120000:15000);\n        if (result?.isError) throw new Error(result.content?.[0]?.text || \"项目导入失败\");\n        offset+=data.length;\n      }\n      const restored=result.structuredContent;\n      const r=await rpcTool(\"get_bitmap_state\",{sessionHash:restored.sessionHash});\n      await loadPixels(r.structuredContent);\n      applyState(r.structuredContent);\n      setSendStatus(\"项目已导入为新标签页，原项目未被覆盖\");\n    } else if (Array.isArray(project?.images) && /^[a-f0-9]{64}$/i.test(project.sessionHash)) {\n      // Legacy registries are pointers, never trust the paths inside the selected JSON.\n      const hash=project.sessionHash.toLowerCase();\n      const local=(await rpcTool(\"get_bitmap_state\",{sessionHash:hash})).structuredContent;\n      if (!local?.documents?.length || local.warnings?.some(w=>w.includes(\"读取失败\")))\n        throw new Error(\"原会话文件缺失。旧 images.json 只有索引，需要原图目录或完整项目 JSON。\");\n      const r=await rpcTool(\"select_bitmap_session\",{sessionHash:hash});\n      await loadPixels(r.structuredContent);\n      applyState(r.structuredContent);\n      setSendStatus(\"已重新连接本机原会话，可选择标签页导出独立备份\");\n    } else throw new Error(\"请选择 SeedreamKit 项目 JSON 或原会话的 images.json\");\n    projects.close();\n  }\n  $(\"project-export\").onclick=()=>projectAction(exportProjectFile);\n  $(\"project-import\").onclick=()=>{ if (!projectBusy) $(\"project-file\").click(); };\n  $(\"project-file\").onchange=e=>{\n    const file=e.target.files?.[0]; e.target.value=\"\";\n    if (file) projectAction(()=>importProjectFile(file));\n  };\n\n  async function closeDocumentTab(id) {\n    const docs = state?.documents || [];\n    const doc = docs.find((d) => d.id === id);\n    if (!doc) return;\n    const label = `${doc.tabLabel ? `${doc.tabLabel} · ` : \"\"}${doc.name}`;\n    if (standalone) {\n      const left = docs.filter((d) => d.id !== id);\n      state.documents = left;\n      state.activeDocumentId = left[0]?.id || null;\n      selectedIndex = null; selection = null;\n      applyState(state); fitView();\n      setSendStatus(`已关闭标签页「${label}」（独立预览只在视图里移除，未写盘）`);\n      return;\n    }\n    try {\n      if (id === activeDocId && text.items.length) await bakeTexts({reason:\"switch-doc\"});\n      const r = await callTool(\"close_bitmap_document\", { documentId: id });\n      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n      const closed = r?.closed?.closed ?? doc.layerCount;\n      setSendStatus(`已关闭标签页「${label}」：${closed} 个图层已归档，可在标签页管理中恢复`);\n    } catch (e) { if (projects.open) throw e; setSendStatus(`关闭失败：${e.message}`); }\n  }\n\n  /**\n   * Ctrl+S：把内存里的矢量草稿落成 .svg（位图图层本来就是即时落盘的）。\n   * 先把手上没落笔的文字写进图层，再让服务端统一写盘——否则刚打的字会漏存。\n   */\n  async function saveDocuments(quiet = false) {\n    if (standalone) {\n      setSendStatus(\"独立预览不写盘：用「导出图片」拿像素，或在宿主里打开工作台再保存\");\n      return;\n    }\n    if (text.items.length) await bakeTexts({ reason: \"save\" });\n    try {\n      const r = await callTool(\"save_bitmap_documents\", {documentId: activeDocId});\n      const res = r?.structuredContent?.saved;\n      if (r?.structuredContent) applyState(r.structuredContent);\n      const saved = res?.saved || [];\n      if (saved.length) {\n        const bytes = saved.reduce((n, s) => n + (s.bytes || 0), 0);\n        setSendStatus(`已保存 ${saved.length} 个矢量图层到磁盘（${Math.round(bytes / 1024)}KB）：${saved.map((s) => s.fileName).join(\"、\")}`);\n      } else if (!quiet) {\n        setSendStatus(\"没有未保存的矢量图层（位图图层落笔即写盘）\");\n      }\n    } catch (e) { setSendStatus(`保存失败：${e.message}`); }\n  }\n\n  let tabSwitch = null;\n  let lastTabClick = 0;\n  const TAB_SETTLE_MS=125;\n  function markPendingTab(id){\n    for(const button of $(\"doc-tabs\").querySelectorAll(\"[data-doc-id]\")){\n      if(button.dataset.docId===id)button.setAttribute(\"aria-busy\",\"true\");\n      else button.removeAttribute(\"aria-busy\");\n    }\n  }\n  async function selectDocument(id) {\n    if (!id || disposed) return;\n    const now = Date.now();\n    const rapid = now - lastTabClick < 80;\n    lastTabClick = now;\n    // A → B → A 时，服务端可能已经选中 B，必须把最后一次点击也送达。\n    if (tabSwitch && tabSwitch.scope === sessionHash) {\n      if(tabSwitch.target===id)return tabSwitch.done;\n      tabSwitch.target = id;\n      tabSwitch.readyAt=now+TAB_SETTLE_MS;\n      markPendingTab(id);\n      return tabSwitch.done;\n    }\n    if (id === activeDocId) return;\n    // 单次点击立即请求。即使缓存命中很快，连续点击仍合并，避免反复创建大画布。\n    const job = tabSwitch = { scope: sessionHash, target: id, readyAt:rapid ? now+TAB_SETTLE_MS : now };\n    markPendingTab(id);\n    ++refreshId;\n    refreshing = false;\n    job.done = Promise.resolve().then(async () => {\n      const current = () => !disposed && tabSwitch === job && sessionHash === job.scope;\n      try {\n        if (!current()) return;\n        let dispatched=false;\n        while (current()) {\n          // 合并连续点击。只有未发过切页请求时，切回原页才可以完全跳过。\n          const delay=job.readyAt-Date.now();\n          if(delay>0){\n            await new Promise(resolve=>setTimeout(resolve,delay));\n            continue;\n          }\n          if(!dispatched && job.target===activeDocId)break;\n          if(!dispatched && text.items.length){\n            await bakeTexts({reason:\"switch-doc\"});\n            if(!current())return;\n          }\n          const target = job.target;\n          dispatched=true;\n          try {\n            await switchDocument(target, () => current() && target === job.target);\n          } catch (error) {\n            if (target !== job.target) continue;\n            throw error;\n          }\n          if (target === job.target) break;\n        }\n      } catch (error) {\n        if (current()) setSendStatus(\"切换标签页失败：\" + error.message);\n      } finally {\n        if (tabSwitch === job) {\n          tabSwitch = null;\n          if(!disposed)markPendingTab(null);\n        }\n      }\n    });\n    return job.done;\n  }\n\n  const previewSelections=new WeakMap();\n  async function switchDocument(id, isCurrent) {\n    if (standalone) {\n      const from=currentDoc(),to=state.documents.find(d=>d.id===id);\n      if(!to)return;\n      if(from)previewSelections.set(from,{selected:selectedIndex,region:regionForMessage()});\n      const saved=previewSelections.get(to);\n      await applyState({...state,activeDocumentId:id,activeDocument:to,selected:saved?.selected??null,\n        selection:saved?.region?{documentId:id,region:saved.region}:null});\n      if(!disposed)fitView();\n      return;\n    }\n    const r = await rpcTool(\"select_bitmap_document\", { ...(sessionHash ? { sessionHash } : {}), documentId: id });\n    if (!isCurrent()) return;\n    const s = r?.structuredContent;\n    if (!s?.layers || s.activeDocumentId !== id || s.sessionHash !== sessionHash)\n      throw new Error(\"未收到目标标签页数据，请重试\");\n    await loadPixels(s, isCurrent);\n    if (isCurrent()) await applyState(s);\n  }\n\n  function selectLayer(index) {\n    selectedIndex = index;\n    if (flatten) syncVisibility(false);\n    if(vecSel&&vecSel.layerIndex!==index)clearVectorSelection(true);\n    if(selection&&selection.layerIndex!=null&&selection.layerIndex!==index)clearSelection();\n    syncLayerHandles();\n    uiLayer.batchDraw();\n    // Keep the same DOM target through both clicks of a double-click.\n    for (const row of $(\"layers\").querySelectorAll(\".layer-row\")) {\n      const l = findLayer(Number(row.dataset.index));\n      if (!l) continue;\n      row.classList.toggle(\"selected\",l.index === index);\n      row.classList.toggle(\"is-hidden\",!layerShown(l));\n      row.querySelector(\".layer-dot\").hidden = l.index !== index;\n      if (flatten) row.querySelector(\".layer-report span\").textContent = l.visible && !layerShown(l) ? \"单层预览中暂隐\" : \"\";\n    }\n    updateTargetLabel();\n    saveView();\n    // 落笔工具下换图层＝换落笔目标（旧会话的未提交笔触直接丢弃）\n    if(tool===\"brush\" && maskTarget && maskTarget.index!==index) setTool(null);\n    if (PAINT_TOOLS.includes(tool) && paint.session?.index !== index) {\n      preparePaint().catch((e) => setSendStatus(`切换落笔目标失败：${e.message}`));\n    }\n  }\n\n  const round2 = (v) => Math.round((Number(v) || 1) * 100) / 100;\n\n  const ADJ_LABELS = {\n    brightness: \"亮度\", contrast: \"对比度\", saturation: \"饱和度\", hue: \"色相\",\n    gamma: \"伽马\", invert: \"反相\", grayscale: \"去色\", blur: \"模糊\", sharpen: \"锐化\",\n    levels: \"色阶\", curves: \"曲线\",\n  };\n  function adjustmentLabels(adj) {\n    return Object.keys(adj || {}).map((k) => ADJ_LABELS[k] || k);\n  }\n\n  function renderPanel() {\n    syncBlend();\n    syncClipButton();\n    const list = $(\"layers\");\n    $(\"flatten-toggle\").setAttribute(\"aria-pressed\", String(flatten));\n    $(\"flatten-toggle\").textContent = flatten ? \"退出单层预览\" : \"仅显示当前层\";\n    list.replaceChildren();\n    const layers = docLayers();\n    $(\"layer-count\").textContent = `${layers.length} 个图层`;\n    if (!layers.length) {\n      const empty = document.createElement(\"div\");\n      empty.className = \"empty-layers\";\n      empty.innerHTML = \"<strong>暂无图层</strong><span>图层由 PNG 图数决定<br>生成图片后自动出现</span>\";\n      list.appendChild(empty);\n      return;\n    }\n    // 面板按画图软件习惯自顶向下排列：最上层在最前；docLayers() 是底→顶的叠加顺序。\n    // 这样「上移」按钮朝顶层方向走，行也朝上走，与画面叠放顺序一致。\n    const total = layers.length;\n    layers.slice().reverse().forEach((l, rev) => {\n      const z = total - rev;                 // 1 = 最底层，total = 最顶层\n      const row = document.createElement(\"div\");\n      row.className = `layer-row${l.index === selectedIndex ? \" selected\" : \"\"}${!layerShown(l) ? \" is-hidden\" : \"\"}`;\n      row.dataset.index = String(l.index);\n      const dragType = \"application/x-seedream-layer\";\n      row.addEventListener(\"dragstart\", e => {\n        e.dataTransfer.effectAllowed = \"move\";\n        e.dataTransfer.setData(dragType, JSON.stringify([sessionHash, activeDocId, l.index]));\n      });\n      row.addEventListener(\"dragover\", e => {\n        if (!e.dataTransfer.types.includes(dragType)) return;\n        e.preventDefault();\n        e.dataTransfer.dropEffect = \"move\";\n        row.style.outline = \"1px solid currentColor\";\n      });\n      row.addEventListener(\"dragleave\", () => { row.style.outline = \"\"; });\n      row.addEventListener(\"drop\", e => {\n        row.style.outline = \"\";\n        if (!e.dataTransfer.types.includes(dragType)) return;\n        e.preventDefault(); e.stopPropagation();\n        const [hash, doc, index] = JSON.parse(e.dataTransfer.getData(dragType));\n        if (hash !== sessionHash || doc !== activeDocId || index === l.index) return;\n        const from = currentDoc().layerIndexes.indexOf(index);\n        if (from < 0) return;\n        moveSelected(from < z - 1 ? \"up\" : \"down\", l.index, index)\n          .catch(err => setSendStatus(\"调整图层顺序失败：\" + err.message));\n      });\n      row.setAttribute(\"role\", \"listitem\");\n      row.tabIndex = 0;\n\n      const controls = document.createElement(\"div\");\n      controls.className = \"layer-controls\";\n      for (const action of [\"visible\", \"locked\"]) {\n        const btn = document.createElement(\"button\");\n        const on = action === \"visible\" ? l.visible : l.locked;\n        btn.className = `layer-toggle${action === \"visible\" && !on ? \" is-off\" : \"\"}${action === \"locked\" && on ? \" is-locked\" : \"\"}`;\n        btn.dataset.action = action;\n        btn.title = action === \"visible\" ? (on ? \"隐藏图层\" : \"显示图层\") : (on ? \"解锁图层\" : \"锁定图层\");\n        btn.setAttribute(\"aria-label\", `${btn.title}：${l.name}`);\n        btn.innerHTML = action === \"visible\"\n          ? (on ? '<svg viewBox=\"0 0 20 20\"><path d=\"M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z\"/><circle cx=\"10\" cy=\"10\" r=\"2.5\"/></svg>'\n               : '<svg viewBox=\"0 0 20 20\"><path d=\"M3 3l14 14M8 5.3A8 8 0 0 1 10 5c5 0 8 5 8 5a13 13 0 0 1-2.5 2.9M5.5 7.2A13 13 0 0 0 2 10s3 5 8 5a8 8 0 0 0 3-.5\"/></svg>')\n          : (on ? '<svg viewBox=\"0 0 20 20\"><rect x=\"4\" y=\"9\" width=\"12\" height=\"8\" rx=\"1\"/><path d=\"M7 9V6a3 3 0 0 1 6 0v3\"/></svg>'\n               : '<svg viewBox=\"0 0 20 20\"><rect x=\"4\" y=\"9\" width=\"12\" height=\"8\" rx=\"1\"/><path d=\"M7 9V6a3 3 0 0 1 5.5-1.7\"/></svg>');\n        controls.appendChild(btn);\n      }\n\n      const thumb = document.createElement(\"div\");\n      thumb.className = \"layer-thumb\";\n      if (l.src && !l.effects?.stackAdjustment) { const img = document.createElement(\"img\"); img.src = l.src; img.alt = \"\"; img.draggable = false; thumb.appendChild(img); }\n\n      const copy = document.createElement(\"div\");\n      copy.className = \"layer-copy\";\n      const name = document.createElement(\"div\");\n      name.className = \"layer-name\";\n      name.textContent = l.name;\n      thumb.draggable = name.draggable = total > 1;\n      thumb.title = total > 1 ? \"拖动缩略图调整图层顺序\" : l.name;\n      name.title = l.name + \" · 双击重命名\" + (total > 1 ? \" · 拖动排序\" : \"\");\n      const type = document.createElement(\"div\");\n      const parts = [`#${z}`, l.format === \"svg\" ? (l.draft ? \"SVG*\" : \"SVG\") : \"PNG\", l.width && l.height ? `${l.width}×${l.height}` : \"位图\"];\n      if (total > 1 && z === total) parts.push(\"顶层\");\n      else if (total > 1 && z === 1) parts.push(\"底层\");\n      if (l.locked) parts.push(\"已锁定\");\n      if (!l.visible) parts.push(\"已隐藏\");\n      type.className = \"layer-type\";\n      type.textContent = parts.join(\" · \");\n      const op = document.createElement(\"div\");\n      op.className = \"layer-opacity\";\n      const slider = document.createElement(\"input\");\n      slider.type = \"range\"; slider.min = \"0\"; slider.max = \"100\"; slider.value = String(Math.round(l.opacity * 100));\n      slider.setAttribute(\"aria-label\", `${l.name} 透明度`);\n      const label = document.createElement(\"span\");\n      label.textContent = `${Math.round(l.opacity * 100)}%`;\n      op.append(slider, label);\n      // 变换 / 混合 / 影调用短标签单独一行，避免把图层信息行挤到省略号。\n      const fx = [];\n      if(l.effects?.clipped) fx.push(z>1&&!layers[z-2].effects?.stackAdjustment?\"↳ 剪切蒙版\":\"剪切蒙版 · 缺少基底\");\n      if(l.effects?.original) fx.push(\"智能对象\");\n      if(l.effects?.mask) fx.push(l.effects.mask.enabled?(l.effects.mask.below?\"跨层蒙版\":\"蒙版\"):\"蒙版停用\");\n      if(l.effects?.adjustments?.length) fx.push(\"图层调整 ×\"+l.effects.adjustments.length);\n      if (Math.round(Number(l.rotation) || 0)) fx.push(`${Math.round(l.rotation)}°`);\n      if ((Number(l.scaleX) || 1) !== 1 || (Number(l.scaleY) || 1) !== 1) fx.push(`${round2(l.scaleX)}×${round2(l.scaleY)}`);\n      if (l.blend && l.blend !== \"normal\") fx.push(BLEND_NAMES[l.blend]||l.blend);\n      if (l.adjustments) fx.push(...adjustmentLabels(l.adjustments).slice(0, 4));\n      copy.append(name, type);\n      if (fx.length) {\n        const fxRow = document.createElement(\"div\");\n        fxRow.className = \"layer-fx\";\n        for (const label of fx) {\n          const chip = document.createElement(\"span\");\n          chip.className = \"fx-chip\";\n          chip.textContent = label;\n          fxRow.appendChild(chip);\n        }\n        copy.appendChild(fxRow);\n      }\n      const report = document.createElement(\"div\");\n      report.className = \"layer-report\";\n      const offset = l.offsetX || l.offsetY;\n      const status = document.createElement(\"span\");\n      report.append(status);\n      status.textContent = !l.visible ? \"\" : !layerShown(l) ? \"单层预览中暂隐\" :\n        l.opacity === 0 ? \"不透明度为 0\" : l.report || \"\";\n      if (offset) {\n        const reset = document.createElement(\"button\");\n        reset.dataset.action = \"reset-position\";\n        reset.textContent = \"位置归零\";\n        reset.disabled = !!l.locked;\n        report.append(\" 偏移 \" + (l.offsetX || 0) + \", \" + (l.offsetY || 0),reset);\n      }\n      copy.append(report);\n      copy.append(op);\n\n      row.append(controls, thumb, copy);\n      const dot = document.createElement(\"span\"); dot.className = \"layer-dot\"; dot.hidden = l.index !== selectedIndex; row.appendChild(dot);\n      if(l.effects?.stackAdjustment){\n        row.classList.add(\"tone-row\");\n        const mask=l.effects.mask;\n        const badge=makeCanvas(72,72),ctx=badge.getContext(\"2d\");\n        ctx.fillStyle=\"#fff\";ctx.fillRect(0,0,72,72);\n        if(mask){\n          ctx.globalCompositeOperation=mask.invert?\"destination-out\":\"destination-in\";\n          ctx.drawImage(maskStencil(mask,{width:currentDoc().width,height:currentDoc().height},badge),0,0);\n          badge.style.opacity=mask.enabled?\"1\":\".45\";\n        }\n        const brush=document.createElement(\"button\");\n        brush.className=\"tone-mask\";brush.title=\"涂抹蒙版 · 黑色隐藏调整，白色恢复\";\n        brush.setAttribute(\"aria-label\",\"编辑\"+l.name+\"蒙版\");\n        brush.append(badge);thumb.append(brush);\n        brush.onclick=e=>{\n          e.stopPropagation();\n          selectLayer(l.index);\n          if(l.locked||!layerShown(l)){setSendStatus(\"请先解锁并显示调整图层\");return;}\n          setTool(\"brush\",mask?.invert?\"reveal\":\"hide\");\n        };\n        const param=document.createElement(\"button\");\n        param.className=\"tone-param\";\n        const [key,value]=Object.entries(l.effects.stackAdjustment)[0];\n        const suffix=key===\"hue\"?value+\"°\":typeof value===\"number\"?Math.round(value*100)+\"%\":\"编辑\";\n        param.textContent=ADJ_LABELS[key]+\"  \"+suffix;\n        param.title=\"修改参数 · 影响下方所有图层\";\n        param.onclick=e=>{\n          e.stopPropagation();\n          studioRun(()=>studioStart(()=>{selectLayer(l.index);showEffects(\"stack\",l.index);}));\n        };\n        copy.querySelector(\".layer-fx\")?.remove();\n        type.replaceWith(param);\n      }\n      list.appendChild(row);\n      const items=l.effects?.adjustments||[];\n      for(let i=items.length-1;i>=0;i--)list.appendChild(adjustmentRow(l,items[i],i));\n    });\n  }\n\n  function adjustmentRow(l,a,i){\n    const row=document.createElement(\"div\");\n    row.className=\"adj-row\"+(maskTarget?.id===a.id?\" active\":\"\");\n    const button=(label,title,fn)=>{\n      const b=document.createElement(\"button\");\n      b.textContent=label;b.title=title;b.setAttribute(\"aria-label\",title);\n      b.onclick=()=>studioRun(()=>studioStart(async()=>{selectLayer(l.index);await fn();}));\n      row.append(b);return b;\n    };\n    button(a.enabled?\"●\":\"○\",a.enabled?\"停用本层调整\":\"启用本层调整\",async()=>{\n      const r=await callTool(\"layer_effects\",{index:l.index,id:a.id,action:\"toggleAdjustment\"});\n      applyState(r.structuredContent);\n    });\n    const left=button(\"\",\"编辑本层调整 \"+(i+1)+\" 的蒙版\",()=>{\n      if(!a.enabled||l.locked||!layerShown(l))throw Error(\"请先启用图层调整并解锁、显示原图层\");\n      setTool(\"brush\",a.mask?.invert?\"reveal\":\"hide\",a.id);row.classList.add(\"active\");\n    });\n    const thumb=makeCanvas(72,72),ctx=thumb.getContext(\"2d\");\n    ctx.fillStyle=\"white\";ctx.fillRect(0,0,72,72);\n    if(a.mask){\n      ctx.globalCompositeOperation=a.mask.invert?\"destination-out\":\"destination-in\";\n      ctx.drawImage(maskStencil(a.mask,l,thumb),0,0);\n      if(!a.mask.enabled)thumb.style.opacity=\".4\";\n    }\n    left.append(thumb);\n    const right=button(\"本层调整 \"+(i+1),\"编辑图层调整参数\",()=>showEffects(\"adjust\",a.id));\n    const desc=document.createElement(\"small\");\n    const descParts=[];\n    for(const [key,val] of Object.entries(a.values)){\n      if([\"brightness\",\"contrast\",\"saturation\"].includes(key)){if(val)descParts.push((ADJ_LABELS[key]||key)+Math.round(val*100)+\"%\");}\n      else if(key===\"hue\"&&!val)continue;\n      else if([\"hue\",\"gamma\",\"levels\",\"curves\",\"invert\",\"grayscale\"].includes(key))descParts.push(ADJ_LABELS[key]||key);\n    }\n    desc.textContent=descParts.join(\" · \")||\"调整参数\";\n    right.append(desc);\n    return row;\n  }\n\n  // 会话下拉已从顶栏移除：切换会话走「打开项目 → 旧会话」入口。\n  function renderSessions() {}\n\n  // ================= 落笔：画笔 / 图形 / 填充 / 渐变 =================\n  // 设计：编辑在本地 canvas 上完成，落笔后把整层 PNG 写回服务端（write_layer_pixels）。\n  // 这样服务端看到的永远是真实像素，合成参考图 / 导出 / Agent 取图都不需要第二套算法。\n  // 图层内的布尔运算用 canvas 的 globalCompositeOperation 表达，对形状与既有像素一视同仁。\n  const PAINT_TOOLS = [\"brush\", \"eraser\", \"shape\", \"fill\", \"gradient\"];\n  const PAINT_LABELS = { brush: \"画笔\", eraser: \"橡皮擦\", shape: \"图形\", fill: \"填充\", gradient: \"渐变\", text: \"文字\" };\n  // 文字和四种落笔工具共用同一套「本地 canvas → 整层 PNG 写回」的会话，所以一起算编辑工具。\n  const EDIT_TOOLS = [...PAINT_TOOLS, \"text\"];\n  const BOOL_LABELS = { union: \"合并\", subtract: \"减去\", intersect: \"交叉\", xor: \"异或\" };\n  const BOOL_GCO = {\n    union: \"source-over\", subtract: \"destination-out\",\n    intersect: \"destination-in\", xor: \"xor\", atop: \"source-atop\",\n  };\n\n  const paint = {\n    fg: \"#111111\",\n    bg: \"#FFFFFF\",\n    shadowColor: \"#00000099\",\n    brush: { size: 14, hardness: 100, alpha: 100 },\n    eraser:{size:28,mode:\"brush\"},\n    shape: { kind: \"rect\", fill: true, stroke: true, width: 4 },\n    fill: { tol: 24, contiguous: true },\n    gradient: { kind: \"linear\", toAlpha: false, atop: false },\n    // 文字默认样式：新文字框复制这一份，面板改动同时写回这里（下一段文字继承同样的样子）\n    text: {\n      text: \"\", fontId: \"sans\", size: 64, weight: 400, italic: false, underline: false, strike: false,\n      align: \"left\", letter: 0, lineHeight: 1.35, strokeWidth: 0, opacity: 100, rotate: 0,\n      shadow: { on: false, blur: 10, dx: 0, dy: 6 },\n    },\n    boolOp: \"union\",\n    polyPts: [],\n    shift: false,\n    session: null,\n    colorTarget: \"fg\",\n  };\n\n  function normalizeHex(input) {\n    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(input || \"\").trim());\n    if (!m) return null;\n    let h = m[1];\n    if (h.length === 3) h = h.split(\"\").map((c) => c + c).join(\"\");\n    return `#${h.slice(0, 6).toUpperCase()}`;\n  }\n\n  /** 阴影色支持 8 位带 alpha（#RRGGBBAA），其余颜色仍收敛到 6 位。 */\n  function normalizeHexA(input) {\n    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(input || \"\").trim());\n    if (!m) return null;\n    let h = m[1];\n    if (h.length === 3) h = h.split(\"\").map((c) => c + c).join(\"\");\n    return `#${h.toUpperCase()}`;\n  }\n\n  function hexToRgba(hex, alpha = 1) {\n    const h = normalizeHex(hex) || \"#000000\";\n    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);\n    return `rgba(${r},${g},${b},${alpha})`;\n  }\n\n  function hexToRgbTuple(hex) {\n    const h = normalizeHex(hex) || \"#000000\";\n    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];\n  }\n\n  function renderSwatches() {\n    const fg = $(\"fg-color\"), bg = $(\"bg-color\");\n    if (fg) fg.style.background = paint.fg;\n    if (bg) bg.style.background = paint.bg;\n    const tf = $(\"tb-fg\"), tb = $(\"tb-bg\"), ts = $(\"tb-shadow\");\n    if (tf) tf.style.background = paint.fg;\n    if (tb) tb.style.background = paint.bg;\n    if (ts) ts.style.background = paint.shadowColor;\n  }\n\n  function setColor(target, hex) {\n    const norm = target === \"shadow\" ? normalizeHexA(hex) : normalizeHex(hex);\n    if (!norm) return;\n    if (target === \"shadow\") paint.shadowColor = norm;\n    else if (target === \"fg\" || target === \"bg\") paint[target] = norm;\n    else return;\n    // 文字颜色/描边色/阴影色都直接取前景、背景与阴影色，改完立刻重画当前文字框\n    if (tool === \"text\") drawTextPreview();\n    renderSwatches();\n    $(\"cp-native\").value = norm.slice(0, 7);\n    $(\"cp-hex\").value = norm.slice(1);\n  }\n\n  // ---- 落笔会话 ----\n  // ================= 矢量图层（SVG 模式） =================\n  // 新建图层默认是 SVG：图形以「元素」形式存在内存里（未保存时只在标签页的 * 上体现），\n  // 保存时序列化成 .svg 文件；显示与预览都在本地 canvas 上按模型重画，\n  // 所以「边画边看」和「存成文件后」是同一份几何，不存在两套渲染算法打架。\n  const vecModels = new Map();   // index -> { w, h, elements: [] }\n  const round1 = (v) => Math.round((Number(v) || 0) * 100) / 100;\n\n  function escapeXmlText(text) {\n    return String(text).replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\");\n  }\n\n  function unescapeXmlText(text) {\n    return String(text).replace(/&lt;/g, \"<\").replace(/&gt;/g, \">\").replace(/&quot;/g, '\"').replace(/&amp;/g, \"&\");\n  }\n\n  /** 解析 .svg：尺寸取 width/height，图形模型取 <desc id=\"mskit-vector\"> 里的 JSON。 */\n  function parseVectorModel(svg, fw, fh) {\n    const model = { w: Math.max(1, Math.round(fw || 512)), h: Math.max(1, Math.round(fh || 512)), elements: [] };\n    if (!svg) return model;\n    const head = /<svg[^>]*>/i.exec(svg);\n    if (head) {\n      const w = /\\bwidth\\s*=\\s*\"([\\d.]+)\"/i.exec(head[0]);\n      const h = /\\bheight\\s*=\\s*\"([\\d.]+)\"/i.exec(head[0]);\n      if (w) model.w = Math.max(1, Math.round(Number(w[1])));\n      if (h) model.h = Math.max(1, Math.round(Number(h[1])));\n    }\n    const desc = /<desc[^>]*id=\"mskit-vector\"[^>]*>([\\s\\S]*?)<\\/desc>/i.exec(svg);\n    if (desc) {\n      try {\n        const json = JSON.parse(unescapeXmlText(desc[1]));\n        if (Array.isArray(json?.elements)) {\n          // id 是 Agent 与箭头工具共用的元素标识；缺 id 的老数据按顺序补 e0/e1…\n          model.elements = json.elements.map((el, i) => ({ ...el, id: el.id || `e${i}`, tx: Number(el.tx) || 0, ty: Number(el.ty) || 0 }));\n        }\n        if (Number(json?.w) > 0) model.w = Math.round(Number(json.w));\n        if (Number(json?.h) > 0) model.h = Math.round(Number(json.h));\n      } catch { /* 只认画面、不认模型：当空层处理，别把整层弄丢 */ }\n    }\n    return model;\n  }\n\n  function vecModelFor(layer) {\n    if (!layer) return { w: 512, h: 512, elements: [] };\n    let m = vecModels.get(layer.index);\n    if (!m) { m = parseVectorModel(layer.svg, layer.width, layer.height); vecModels.set(layer.index, m); }\n    return m;\n  }\n\n  function nextVecId(model) {\n    const used = new Set((model?.elements || []).map((e) => e.id));\n    let i = 0;\n    while (used.has(`e${i}`)) i++;\n    return `e${i}`;\n  }\n\n  /** 往模型里塞一个元素：统一补 id 与位移，保证「界面画的」和「Agent 改的」是同一套标识。 */\n  function pushVectorElement(model, el) {\n    el.id = el.id || nextVecId(model);\n    if (el.tx === undefined) el.tx = 0;\n    if (el.ty === undefined) el.ty = 0;\n    model.elements.push(el);\n    return el;\n  }\n\n  /** 几何中心（不含位移），旋转围绕它进行；rcx/rcy 一旦固化就沿用。 */\n  function vecElementCenter(el) {\n    if (!el) return { x: 0, y: 0 };\n    if (el.rcx !== undefined && el.rcy !== undefined) return { x: Number(el.rcx) || 0, y: Number(el.rcy) || 0 };\n    const b = vecElRawBBox(el);\n    return b ? { x: round1(b.x + b.width / 2), y: round1(b.y + b.height / 2) } : { x: 0, y: 0 };\n  }\n\n  function inkStroke(ctx,pts,size,color){\n    if(!pts?.length)return;\n    ctx.beginPath();\n    ctx.strokeStyle=ctx.fillStyle=color;\n    ctx.lineCap=ctx.lineJoin=\"round\";\n    ctx.lineWidth=Math.max(.5,size||2);\n    if(pts.length===1){ctx.arc(...pts[0],ctx.lineWidth/2,0,2*Math.PI);ctx.fill();return;}\n    ctx.moveTo(...pts[0]);\n    for(let i=1;i<pts.length;i++)ctx.lineTo(...pts[i]);\n    ctx.stroke();\n  }\n\n  // 仅在笔迹自己的缓冲区擦除，保证下方重叠对象不受影响。\n  let inkBuffer;\n  function drawInk(ctx,el){\n    if(!el.cuts?.length){inkStroke(ctx,el.pts,el.width,el.stroke||\"#000\");return;}\n    const m=ctx.getTransform(),pad=(Number(el.width)||2)/2+2;\n    let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;\n    for(const [a,d] of el.pts){\n      const px=m.a*a+m.c*d+m.e,py=m.b*a+m.d*d+m.f;\n      x=Math.min(x,px);y=Math.min(y,py);r=Math.max(r,px);b=Math.max(b,py);\n    }\n    const px=pad*Math.hypot(m.a,m.c),py=pad*Math.hypot(m.b,m.d);\n    x=Math.max(0,Math.floor(x-px));y=Math.max(0,Math.floor(y-py));\n    const w=Math.min(ctx.canvas.width,Math.ceil(r+px))-x,h=Math.min(ctx.canvas.height,Math.ceil(b+py))-y;\n    if(w<=0||h<=0)return;\n    if(!inkBuffer||inkBuffer.width<w||inkBuffer.height<h)inkBuffer=makeCanvas(w,h);\n    const c=inkBuffer.getContext(\"2d\");\n    c.save();c.clearRect(0,0,w,h);\n    c.setTransform(m.a,m.b,m.c,m.d,m.e-x,m.f-y);\n    inkStroke(c,el.pts,el.width,el.stroke||\"#000\");\n    c.globalCompositeOperation=\"destination-out\";\n    for(const cut of el.cuts)inkStroke(c,cut.pts,cut.size,\"black\");\n    c.restore();\n    ctx.save();ctx.resetTransform();ctx.drawImage(inkBuffer,0,0,w,h,x,y,w,h);ctx.restore();\n  }\n\n  function drawVectorElement(ctx, el) {\n    if (!el || !el.t) return;\n    const dx = Number(el.tx) || 0, dy = Number(el.ty) || 0;\n    const rot = Number(el.rot) || 0;\n    const shifted = !!(dx || dy || rot);\n    if (shifted) {\n      ctx.save(); ctx.translate(dx, dy);\n      if (rot) { const c = vecElementCenter(el); ctx.translate(c.x, c.y); ctx.rotate(rot * Math.PI / 180); ctx.translate(-c.x, -c.y); }\n    }\n    if (el.t === \"text\") {\n      ctx.save();\n      if (el.t===\"text\" && Array.isArray(el.textMatrix) && el.textMatrix.length===4 && el.textMatrix.every(Number.isFinite)) {\n        const [a,d,x,y]=el.textMatrix;\n        ctx.transform(a,0,0,d,x,y);\n      }\n      paintTextBlock(ctx, { x: el.x, y: el.y, props: el.props || {} });\n      ctx.restore();\n      if (shifted) ctx.restore();\n      return;\n    }\n    ctx.save();\n    ctx.globalAlpha = Number.isFinite(el.alpha) ? Math.max(0, Math.min(1, el.alpha)) : 1;\n    ctx.globalCompositeOperation = \"source-over\";\n    if (el.t === \"path\") {\n      drawInk(ctx,el);\n    } else if (el.t === \"rect\" || el.t === \"ellipse\" || el.t === \"polygon\") {\n      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;\n      let g = null;\n      if (grad) {\n        if (grad.kind === \"radial\") g = ctx.createRadialGradient(grad.x1, grad.y1, 0, grad.x1, grad.y1, Math.max(1, grad.r));\n        else g = ctx.createLinearGradient(grad.x1, grad.y1, grad.x2, grad.y2);\n        g.addColorStop(0, grad.from || \"#ffffff\");\n        g.addColorStop(1, grad.to || \"#000000\");\n      }\n      const fillShape = () => {\n        ctx.beginPath();\n        if (el.t === \"rect\") ctx.rect(el.x, el.y, Math.max(0.5, el.w), Math.max(0.5, el.h));\n        else if (el.t === \"ellipse\") ctx.ellipse(el.cx, el.cy, Math.max(0.5, el.rx), Math.max(0.5, el.ry), 0, 0, Math.PI * 2);\n        else {\n          const pts = el.pts || [];\n          if (pts.length < 2) return false;\n          const ring = (r) => { ctx.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]); ctx.closePath(); };\n          ring(pts);\n          for (const h of el.holes || []) if (Array.isArray(h) && h.length >= 3) ring(h);\n        }\n        if (g) { ctx.fillStyle = g; ctx.fill(el.t === \"polygon\" ? \"evenodd\" : undefined); }\n        else if (el.fill && el.fill !== \"none\" && el.fill !== \"transparent\") { ctx.fillStyle = el.fill; ctx.fill(el.t === \"polygon\" ? \"evenodd\" : undefined); }\n        if (el.stroke && el.stroke !== \"none\" && el.stroke !== \"transparent\" && Number(el.sw) > 0) { ctx.lineWidth = Number(el.sw); ctx.lineJoin = \"round\"; ctx.strokeStyle = el.stroke; ctx.stroke(); }\n        return true;\n      };\n      fillShape();\n    } else if (el.t === \"line\") {\n      ctx.strokeStyle = el.stroke || \"#000000\";\n      ctx.lineWidth = Math.max(0.5, Number(el.sw) || 2);\n      ctx.lineCap = \"round\";\n      ctx.beginPath();\n      ctx.moveTo(el.x1, el.y1);\n      ctx.lineTo(el.x2, el.y2);\n      ctx.stroke();\n    } else if (el.t === \"gradient\") {\n      let grad;\n      if (el.kind === \"radial\") grad = ctx.createRadialGradient(el.x1, el.y1, 0, el.x1, el.y1, Math.max(1, el.r || 1));\n      else grad = ctx.createLinearGradient(el.x1, el.y1, el.x2, el.y2);\n      grad.addColorStop(0, el.from);\n      grad.addColorStop(1, el.to);\n      ctx.fillStyle = grad;\n      ctx.fillRect(el.x, el.y, el.w, el.h);\n    }\n    ctx.restore();\n    if (shifted) ctx.restore();\n  }\n\n  /** 渐变的 <defs> 内容（图形级渐变填充用，坐标沿用图层像素空间）。 */\n  function gradSvgDefs(id, grad) {\n    const stops = `<stop offset=\"0\" stop-color=\"${grad.from || \"#ffffff\"}\"/><stop offset=\"1\" stop-color=\"${grad.to || \"#000000\"}\"/>`;\n    return grad.kind === \"radial\"\n      ? `<radialGradient id=\"${id}\" gradientUnits=\"userSpaceOnUse\" cx=\"${round1(grad.x1)}\" cy=\"${round1(grad.y1)}\" r=\"${round1(Math.max(1, grad.r))}\">${stops}</radialGradient>`\n      : `<linearGradient id=\"${id}\" gradientUnits=\"userSpaceOnUse\" x1=\"${round1(grad.x1)}\" y1=\"${round1(grad.y1)}\" x2=\"${round1(grad.x2)}\" y2=\"${round1(grad.y2)}\">${stops}</linearGradient>`;\n  }\n\n  function drawVectorModel(ctx, model) {\n    for (const el of model?.elements || []) drawVectorElement(ctx, el);\n  }\n\n  /** 单个元素 → SVG 标记；位移用外层 <g transform=\"translate\">，任何类型都不用重排版。 */\n  function elementToSvg(el) {\n    const inner = elementInnerSvg(el);\n    if (!inner) return \"\";\n    const parts = [];\n    const dx = round1(el.tx || 0), dy = round1(el.ty || 0);\n    if (dx || dy) parts.push(`translate(${dx} ${dy})`);\n    const rot = Number(el.rot) || 0;\n    if (rot) { const c = vecElementCenter(el); parts.push(`translate(${round1(c.x)} ${round1(c.y)}) rotate(${round1(rot)}) translate(${-round1(c.x)} ${-round1(c.y)})`); }\n    if (el.t===\"text\" && Array.isArray(el.textMatrix) && el.textMatrix.length===4 && el.textMatrix.every(Number.isFinite)) {\n      const [a,d,x,y]=el.textMatrix;\n      parts.push(\"matrix(\"+[a,0,0,d,x,y].join(\" \")+\")\");\n    }\n    return parts.length ? `<g transform=\"${parts.join(\" \")}\">${inner}</g>` : inner;\n  }\n\n  function inkMarkup(el,op) {\n    const points=el.pts||[];\n    if(!points.length)return \"\";\n    const mark=(pts,width,color,alpha=\"\")=>{\n      if(!pts?.length)return \"\";\n      const w=Math.max(.5,Number(width)||2);\n      if(pts.length===1)return '<circle cx=\"'+round1(pts[0][0])+'\" cy=\"'+round1(pts[0][1])+'\" r=\"'+w/2+'\" fill=\"'+color+'\"'+alpha+'/>';\n      const d=pts.map(([x,y],i)=>(i?\"L\":\"M\")+round1(x)+\" \"+round1(y)).join(\" \");\n      return '<path d=\"'+d+'\" fill=\"none\" stroke=\"'+color+'\" stroke-width=\"'+w+'\" stroke-linecap=\"round\" stroke-linejoin=\"round\"'+alpha+'/>';\n    };\n    const ink=mark(points,el.width,escapeXmlText(el.stroke||\"#000000\"),op);\n    if(!el.cuts?.length)return ink;\n    const id=\"erase-\"+Array.from(String(el.id),ch=>ch.codePointAt(0).toString(16)).join(\"-\");\n    let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;\n    for(const [px,py] of points){x=Math.min(x,px);y=Math.min(y,py);r=Math.max(r,px);b=Math.max(b,py);}\n    const pad=(Number(el.width)||2)/2+2;\n    const area=' x=\"'+(x-pad)+'\" y=\"'+(y-pad)+'\" width=\"'+(r-x+2*pad)+'\" height=\"'+(b-y+2*pad)+'\"';\n    const holes=el.cuts.map(c=>mark(c.pts,c.size,\"black\")).join(\"\");\n    return '<defs><mask maskUnits=\"userSpaceOnUse\" id=\"'+id+'\"'+area+'><rect'+area+' fill=\"white\"/>'+holes+'</mask></defs><g mask=\"url(#'+id+')\">'+ink+'</g>';\n  }\n  \n  function elementInnerSvg(el) {\n    const op = Number.isFinite(el.alpha) && el.alpha < 1 ? ` opacity=\"${round1(el.alpha)}\"` : \"\";\n    if (el.t === \"path\") return inkMarkup(el,op);\n    if (el.t === \"rect\" || el.t === \"ellipse\") {\n      // 图形填充可以是纯色 fill，也可以是渐变 grad（填充/渐变工具作用于选中图形时写入）。\n      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;\n      const gid = `gf-${el.id || \"x\"}`;\n      const defs = grad ? `<defs>${gradSvgDefs(gid, grad)}</defs>` : \"\";\n      const fill = grad ? `url(#${gid})` : (el.fill || \"none\");\n      const stroke = el.stroke && el.stroke !== \"none\" ? ` stroke=\"${el.stroke}\" stroke-width=\"${round1(el.sw)}\"` : \"\";\n      const shape = el.t === \"rect\"\n        ? `<rect x=\"${round1(el.x)}\" y=\"${round1(el.y)}\" width=\"${round1(el.w)}\" height=\"${round1(el.h)}\" fill=\"${fill}\"${stroke}${op}/>`\n        : `<ellipse cx=\"${round1(el.cx)}\" cy=\"${round1(el.cy)}\" rx=\"${round1(el.rx)}\" ry=\"${round1(el.ry)}\" fill=\"${fill}\"${stroke}${op}/>`;\n      return defs + shape;\n    }\n    if (el.t === \"polygon\") {\n      const pts = el.pts || [];\n      if (pts.length < 2) return \"\";\n      const ring = (r) => r.map((p, i) => `${i ? \"L\" : \"M\"}${round1(p[0])} ${round1(p[1])}`).join(\" \") + \" Z\";\n      const d = ring(pts) + (el.holes || []).filter((h) => h.length >= 3).map(ring).join(\" \");\n      const grad = el.grad && (el.grad.from || el.grad.to) ? el.grad : null;\n      const gid = `gf-${el.id || \"x\"}`;\n      const defs = grad ? `<defs>${gradSvgDefs(gid, grad)}</defs>` : \"\";\n      const fill = grad ? `url(#${gid})` : (el.fill || \"none\");\n      const stroke = el.stroke && el.stroke !== \"none\" ? ` stroke=\"${el.stroke}\" stroke-width=\"${round1(el.sw)}\"` : \"\";\n      return `${defs}<path d=\"${d}\" fill=\"${fill}\" fill-rule=\"evenodd\"${stroke} stroke-linejoin=\"round\"${op}/>`;\n    }\n    if (el.t === \"line\") {\n      return `<line x1=\"${round1(el.x1)}\" y1=\"${round1(el.y1)}\" x2=\"${round1(el.x2)}\" y2=\"${round1(el.y2)}\"`\n        + ` stroke=\"${el.stroke}\" stroke-width=\"${round1(el.sw)}\" stroke-linecap=\"round\"${op}/>`;\n    }\n    if (el.t === \"gradient\") {\n      const id = `grad-${Math.abs(Math.round((el.x1 + el.y1 + el.x2 + el.y2 + (el.r || 0)) * 1000))}`;\n      const stops = `<stop offset=\"0\" stop-color=\"${el.from}\"/><stop offset=\"1\" stop-color=\"${el.to}\"/>`;\n      const paint = el.kind === \"radial\"\n        ? `<radialGradient id=\"${id}\" gradientUnits=\"userSpaceOnUse\" cx=\"${round1(el.x1)}\" cy=\"${round1(el.y1)}\" r=\"${round1(el.r || 1)}\">${stops}</radialGradient>`\n        : `<linearGradient id=\"${id}\" gradientUnits=\"userSpaceOnUse\" x1=\"${round1(el.x1)}\" y1=\"${round1(el.y1)}\" x2=\"${round1(el.x2)}\" y2=\"${round1(el.y2)}\">${stops}</linearGradient>`;\n      return `<defs>${paint}</defs><rect x=\"${round1(el.x)}\" y=\"${round1(el.y)}\" width=\"${round1(el.w)}\" height=\"${round1(el.h)}\" fill=\"url(#${id})\"${op}/>`;\n    }\n    if (el.t === \"text\") {\n      // 文字保留首次排版时的原样快照：服务端没有字体度量，靠它才能在不丢字的前提下做元素级编辑\n      if (el.svg) {\n        if (!el.bbox) {\n          try {\n            const mm = textMetrics(measureCtx, { x: el.x, y: el.y, props: el.props || {} });\n            el.bbox = { x: el.x, y: el.y, width: mm.w, height: mm.h };\n          } catch { /* 字体还没加载就先不给 bbox */ }\n        }\n        return el.svg;\n      }\n      const p = el.props || {};\n      const m = textMetrics(measureCtx, { x: el.x, y: el.y, props: p });\n      el.bbox = { x: el.x, y: el.y, width: m.w, height: m.h };\n      const cx = el.x + m.w / 2, cy = el.y + m.h / 2;\n      const strokeW = Math.max(0, Number(p.strokeWidth) || 0);\n      const letter = Number(p.letter) || 0;\n      const rot = Number(p.rotate) || 0;\n      const alpha = Math.max(0.02, Math.min(1, Number(p.opacity ?? 100) / 100));\n      const sh = p.shadow || {};\n      const filter = sh.on\n        ? `<defs><filter id=\"txt-shadow\" x=\"-50%\" y=\"-50%\" width=\"200%\" height=\"200%\">`\n          + `<feDropShadow dx=\"${round1(sh.dx)}\" dy=\"${round1(sh.dy)}\" stdDeviation=\"${round1((Number(sh.blur) || 0) / 2)}\" flood-color=\"${p.shadowColor || \"#000000\"}\"/></filter></defs>`\n        : \"\";\n      const body = m.lines.map((line, i) => {\n        if (!line.length) return \"\";\n        const lw = m.widths[i];\n        const x0 = el.x + (p.align === \"center\" ? (m.w - lw) / 2 : p.align === \"right\" ? m.w - lw : 0);\n        const yb = el.y + (i + 0.5) * m.lineH + m.size * 0.32;\n        const deco = [p.underline ? \"underline\" : \"\", p.strike ? \"line-through\" : \"\"].filter(Boolean).join(\" \");\n        const attrs = [\n          `x=\"${round1(x0)}\"`, `y=\"${round1(yb)}\"`,\n          `font-family=\"${escapeXmlText(fontEntry(p.fontId).family)}\"`,\n          `font-size=\"${round1(m.size)}\"`,\n          `font-weight=\"${Number(p.weight) || 400}\"`,\n          p.italic ? 'font-style=\"italic\"' : \"\",\n          `fill=\"${p.color || \"#111111\"}\"`,\n          letter ? `letter-spacing=\"${round1(letter)}\"` : \"\",\n          strokeW > 0 ? `stroke=\"${p.strokeColor || \"#FFFFFF\"}\" stroke-width=\"${round1(strokeW)}\" stroke-linejoin=\"round\" paint-order=\"stroke\"` : \"\",\n          deco ? `text-decoration=\"${deco}\"` : \"\",\n        ].filter(Boolean).join(\" \");\n        return `<text ${attrs}>${escapeXmlText(line)}</text>`;\n      }).join(\"\");\n      const transform = rot ? ` transform=\"rotate(${round1(rot)} ${round1(cx)} ${round1(cy)})\"` : \"\";\n      const markup = `<g${transform}${alpha < 1 ? ` opacity=\"${round1(alpha)}\"` : \"\"}${sh.on ? ' filter=\"url(#txt-shadow)\"' : \"\"}>${filter}${body}</g>`;\n      el.svg = markup;\n      return markup;\n    }\n    return \"\";\n  }\n\n  function vectorSvgText(model) {\n    const w = Math.max(1, Math.round(model.w || 1));\n    const h = Math.max(1, Math.round(model.h || 1));\n    let body=\"\",activeGroup=null;\n    for (const el of model.elements||[]) {\n      const group=typeof el.groupId===\"string\"&&el.groupId?el.groupId:null;\n      // 不相邻的成员用相同的标识分段输出，保持与未入组对象的绘制顺序。\n      if (group!==activeGroup) {\n        if (activeGroup) body+=\"</g>\";\n        if (group) body+='<g data-mskit-group=\"'+escapeXmlText(group)+'\">';\n        activeGroup=group;\n      }\n      body+=elementToSvg(el)||\"\";\n    }\n    if(activeGroup)body+=\"</g>\";\n    return `<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"${w}\" height=\"${h}\" viewBox=\"0 0 ${w} ${h}\">`\n      + `<desc id=\"mskit-vector\">${escapeXmlText(JSON.stringify({ v: 1, w, h, elements: model.elements || [] }))}</desc>`\n      + body\n      + `</svg>`;\n  }\n\n  // ---- 矢量几何：布尔 / 变形（与 vector.mjs 同构，单文件里没有 import） ----\n  const vecNum = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);\n  const vecCross = (ax, ay, bx, by) => ax * by - ay * bx;\n  function vecRingArea(r) { let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }\n  function vecShapeRings(el) {\n    if (!el) return [];\n    const raw = [];\n    if (el.t === \"rect\" || el.t === \"gradient\") {\n      const x = vecNum(el.x), y = vecNum(el.y), w = Math.max(0.5, vecNum(el.w)), h = Math.max(0.5, vecNum(el.h));\n      raw.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);\n    } else if (el.t === \"ellipse\") {\n      const cx = vecNum(el.cx), cy = vecNum(el.cy), rx = Math.max(0.5, vecNum(el.rx)), ry = Math.max(0.5, vecNum(el.ry));\n      const ring = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; ring.push([round1(cx + Math.cos(a) * rx), round1(cy + Math.sin(a) * ry)]); }\n      raw.push(ring);\n    } else if (el.t === \"line\") {\n      const x1 = vecNum(el.x1), y1 = vecNum(el.y1), x2 = vecNum(el.x2), y2 = vecNum(el.y2), len = Math.hypot(x2 - x1, y2 - y1) || 1;\n      const nx = -(y2 - y1) / len, ny = (x2 - x1) / len, half = Math.max(0.5, vecNum(el.sw, 2)) / 2;\n      raw.push([[x1 + nx * half, y1 + ny * half], [x2 + nx * half, y2 + ny * half], [x2 - nx * half, y2 - ny * half], [x1 - nx * half, y1 - ny * half]]);\n    } else if (el.t === \"polygon\" || el.t === \"path\") {\n      if (Array.isArray(el.pts) && el.pts.length >= 3) raw.push(el.pts.map((p) => [vecNum(p[0]), vecNum(p[1])]));\n      if (el.t === \"polygon\" && Array.isArray(el.holes)) for (const h of el.holes) if (h.length >= 3) raw.push(h.map((p) => [vecNum(p[0]), vecNum(p[1])]));\n    } else if (el.t === \"text\" && el.bbox) {\n      const b = el.bbox; raw.push([[vecNum(b.x), vecNum(b.y)], [vecNum(b.x + b.width), vecNum(b.y)], [vecNum(b.x + b.width), vecNum(b.y + b.height)], [vecNum(b.x), vecNum(b.y + b.height)]]);\n    }\n    const rings = raw.map((r) => (vecRingArea(r) < 0 ? [...r].reverse() : r));\n    const dx = vecNum(el.tx), dy = vecNum(el.ty), rot = vecNum(el.rot);\n    if (!dx && !dy && !rot) return rings;\n    const c = vecElementCenter(el), rad = rot * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);\n    return rings.map((ring) => ring.map(([x, y]) => {\n      let px = x, py = y;\n      if (rot) { const ox = px - c.x, oy = py - c.y; px = c.x + ox * cos - oy * sin; py = c.y + ox * sin + oy * cos; }\n      return [round1(px + dx), round1(py + dy)];\n    }));\n  }\n  function vecPointInRings(p, rings) {\n    let inside = false;\n    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {\n      const a = ring[i], b = ring[j];\n      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;\n    }\n    return inside;\n  }\n  function vecSegHit(a, b, c, d) {\n    const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = vecCross(rx, ry, sx, sy);\n    if (Math.abs(den) < 1e-7) return null;\n    const qx = c[0] - a[0], qy = c[1] - a[1], t = vecCross(qx, qy, sx, sy) / den, u = vecCross(qx, qy, rx, ry) / den;\n    return t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7 ? { t, x: a[0] + t * rx, y: a[1] + t * ry } : null;\n  }\n  function vecSplitEdges(rings, other) {\n    const oe = []; for (const r of other) for (let i = 0; i < r.length; i++) oe.push([r[i], r[(i + 1) % r.length]]);\n    const out = [];\n    for (const ring of rings) for (let i = 0; i < ring.length; i++) {\n      const a = ring[i], b = ring[(i + 1) % ring.length], cuts = [{ t: 0, p: a }, { t: 1, p: b }];\n      for (const [c, d] of oe) { const it = vecSegHit(a, b, c, d); if (it) cuts.push({ t: it.t, p: [round1(it.x), round1(it.y)] }); }\n      cuts.sort((p, q) => p.t - q.t);\n      for (let k = 0; k + 1 < cuts.length; k++) if (Math.hypot(cuts[k].p[0] - cuts[k + 1].p[0], cuts[k].p[1] - cuts[k + 1].p[1]) > 0.001) out.push({ a: cuts[k].p, b: cuts[k + 1].p });\n    }\n    return out;\n  }\n  const vecSegKey = (p) => `${round1(p[0])}:${round1(p[1])}`;\n  function vecLinkEdges(edges) {\n    const byStart = new Map();\n    edges.forEach((e, i) => { const k = vecSegKey(e.a); if (!byStart.has(k)) byStart.set(k, []); byStart.get(k).push(i); });\n    const used = new Set(), rings = [];\n    for (let i = 0; i < edges.length; i++) {\n      if (used.has(i)) continue;\n      const ring = [edges[i].a]; let cur = i, guard = 0;\n      while (guard++ <= edges.length + 2) {\n        used.add(cur); ring.push(edges[cur].b);\n        if (vecSegKey(edges[cur].b) === vecSegKey(ring[0])) break;\n        const next = (byStart.get(vecSegKey(edges[cur].b)) || []).find((id) => !used.has(id));\n        if (next === undefined) break; cur = next;\n      }\n      if (ring.length >= 4 && vecSegKey(ring[0]) === vecSegKey(ring[ring.length - 1])) { ring.pop(); if (Math.abs(vecRingArea(ring)) > 0.01) rings.push(ring); }\n    }\n    return rings;\n  }\n  function vecBooleanRings(A, B, op) {\n    if (!A.length) return op === \"union\" || op === \"xor\" ? B.map((r) => [...r]) : [];\n    if (!B.length) return op === \"intersect\" ? [] : A.map((r) => [...r]);\n    const ae = vecSplitEdges(A, B), be = vecSplitEdges(B, A), keep = [], rev = (e) => ({ a: e.b, b: e.a });\n    for (const e of ae) {\n      const inside = vecPointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], B);\n      if ((op === \"union\" || op === \"subtract\") && !inside) keep.push(e);\n      else if (op === \"intersect\" && inside) keep.push(e);\n    }\n    for (const e of be) {\n      const inside = vecPointInRings([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], A);\n      if (op === \"union\" && !inside) keep.push(e);\n      else if (op === \"intersect\" && inside) keep.push(e);\n      else if (op === \"subtract\" && inside) keep.push(rev(e));\n    }\n    return vecLinkEdges(keep);\n  }\n  function vecBooleanCombine(els, op) {\n    const list = (els || []).filter(Boolean);\n    if (list.length < 2) throw new Error(\"至少选中两个图形才能做布尔运算\");\n    const style = list[0].grad ? { grad: { ...list[0].grad } } : { fill: list[0].fill || \"#4C8DFF\" };\n    if (list[0].stroke) { style.stroke = list[0].stroke; style.sw = vecNum(list[0].sw); }\n    style.alpha = Number.isFinite(list[0].alpha) ? list[0].alpha : 1;\n    const ringsOf = (el, i) => vecShapeRings(el).map((r) => r.map((p) => [round1(p[0] + i * 0.01), round1(p[1] + i * 0.01)]));\n    let rings = ringsOf(list[0], 0);\n    const rest = list.slice(1);\n    if (op === \"subtract\") {\n      let cut = [];\n      for (let i = 0; i < rest.length; i++) cut = vecBooleanRings(cut, ringsOf(rest[i], i + 1), \"union\");\n      rings = vecBooleanRings(rings, cut, \"subtract\");\n    } else if (op === \"xor\") {\n      const others = rest.map((el, i) => ringsOf(el, i + 1));\n      const onlyA = vecBooleanRings(rings, others.flat(), \"subtract\");\n      let onlyB = [];\n      for (let i = 0; i < others.length; i++) onlyB = vecBooleanRings(onlyB, vecBooleanRings(others[i], [rings, ...others.filter((_, k) => k !== i)].flat(), \"subtract\"), \"union\");\n      rings = vecBooleanRings(onlyA, onlyB, \"union\");\n    } else for (let i = 0; i < rest.length; i++) rings = vecBooleanRings(rings, ringsOf(rest[i], i + 1), op);\n    const outers = rings.filter((r) => vecRingArea(r) > 0), holes = rings.filter((r) => vecRingArea(r) < 0), specs = [];\n    for (const outer of outers) {\n      const own = holes.filter((h) => vecPointInRings([h[0][0], h[0][1]], [outer]));\n      specs.push({ t: \"polygon\", pts: outer.map((p) => [round1(p[0]), round1(p[1])]), ...(own.length ? { holes: own.map((h) => h.map((p) => [round1(p[0]), round1(p[1])])) } : {}), ...JSON.parse(JSON.stringify(style)), tx: 0, ty: 0 });\n    }\n    for (const h of holes) if (!outers.some((o) => vecPointInRings([h[0][0], h[0][1]], [o]))) specs.push({ t: \"polygon\", pts: [...h].reverse().map((p) => [round1(p[0]), round1(p[1])]), ...JSON.parse(JSON.stringify(style)), tx: 0, ty: 0 });\n    return specs;\n  }\n  function vecScaleGeometry(el, sx, sy, ox, oy) {\n    if (!el || !(sx > 0) || !(sy > 0)) return el;\n    const X = (v) => round1(ox + (vecNum(v) - ox) * sx), Y = (v) => round1(oy + (vecNum(v) - oy) * sy);\n    if (el.t === \"rect\" || el.t === \"gradient\") {\n      const x = X(el.x), y = Y(el.y), x2 = X(vecNum(el.x) + vecNum(el.w)), y2 = Y(vecNum(el.y) + vecNum(el.h));\n      el.x = Math.min(x, x2); el.y = Math.min(y, y2); el.w = Math.max(0.5, Math.abs(x2 - x)); el.h = Math.max(0.5, Math.abs(y2 - y));\n      if (el.t === \"gradient\") { el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2); if(el.r) el.r=round1(el.r*(sx+sy)/2); }\n    } else if (el.t === \"ellipse\") { el.cx = X(el.cx); el.cy = Y(el.cy); el.rx = Math.max(0.5, round1(vecNum(el.rx) * sx)); el.ry = Math.max(0.5, round1(vecNum(el.ry) * sy)); }\n    else if (el.t === \"line\") { el.x1 = X(el.x1); el.y1 = Y(el.y1); el.x2 = X(el.x2); el.y2 = Y(el.y2); }\n    else if (el.t === \"polygon\" || el.t === \"path\") {\n      const sc = (pts) => (pts || []).map((p) => [X(p[0]), Y(p[1])]);\n      el.pts = sc(el.pts); if (el.t === \"polygon\" && el.holes) el.holes = el.holes.map(sc);\n    }\n    if(el.t===\"path\"&&el.cuts)for(const cut of el.cuts){\n      cut.pts=cut.pts.map(([x,y])=>[X(x),Y(y)]);\n      cut.size=Math.max(.5,round1(cut.size*Math.min(sx,sy)));\n    }\n    if(el.t===\"path\")el.width=Math.max(.5,round1(vecNum(el.width,2)*Math.min(sx,sy)));\n    if(el.t===\"line\"||el.sw)el.sw=Math.max(.5,round1(vecNum(el.sw,2)*Math.min(sx,sy)));\n    if (el.t===\"text\") {\n      const b=el.bbox;\n      if (b) el.bbox={x:X(b.x),y:Y(b.y),width:b.width*sx,height:b.height*sy};\n      const [a,d,x,y]=el.textMatrix||[1,1,0,0];\n      el.textMatrix=[a*sx,d*sy,ox+(x-ox)*sx,oy+(y-oy)*sy];\n    }\n    if (el.grad) {\n      const g=el.grad;\n      g.x1=X(g.x1); g.x2=X(g.x2); g.y1=Y(g.y1); g.y2=Y(g.y2);\n      if (g.r) g.r=round1(g.r*(sx+sy)/2);\n    }\n    if (el.rcx !== undefined) { el.rcx = X(el.rcx); el.rcy = Y(el.rcy); }\n    return el;\n  }\n  function vecElementsBBox(els) {\n    const boxes = (els || []).map(el=>{\n      const b=vecElBBox(el);\n      if(!b||els.length===1||!el.rot)return b;\n      const c=vecElementCenter(el),r=el.rot*Math.PI/180;\n      const w=Math.abs(Math.cos(r))*b.width+Math.abs(Math.sin(r))*b.height;\n      const h=Math.abs(Math.sin(r))*b.width+Math.abs(Math.cos(r))*b.height;\n      return {x:c.x+vecNum(el.tx)-w/2,y:c.y+vecNum(el.ty)-h/2,width:w,height:h};\n    }).filter(Boolean);\n    if (!boxes.length) return null;\n    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));\n    const x2 = Math.max(...boxes.map((b) => b.x + b.width)), y2 = Math.max(...boxes.map((b) => b.y + b.height));\n    return { x: round1(x), y: round1(y), width: round1(x2 - x), height: round1(y2 - y) };\n  }\n\n  /** 矢量层 → 一张 canvas（给 Konva.Image 直接当图像用，落笔会话也挂在同一张上面）。 */\n  function vectorCanvasFor(layer) {\n    const m = vecModelFor(layer);\n    const c = makeCanvas(layer.width || m.w, layer.height || m.h);\n    const ctx = c.getContext(\"2d\");\n    ctx.globalCompositeOperation = \"source-over\";\n    drawVectorModel(ctx, m);\n    return c;\n  }\n\n  /** 矢量层：按模型重画底图（不经过 stroke 层，落笔预览仍然走 renderPaintView）。 */\n  function rerenderVectorSession() {\n    const s = paint.session;\n    if (!s) return;\n    const layer = findLayer(s.index);\n    if (!layer) return;\n    const ctx = s.base.getContext(\"2d\");\n    ctx.save();\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    ctx.clearRect(0, 0, s.w, s.h);\n    drawVectorModel(ctx, vecModelFor(layer));\n    ctx.restore();\n    renderPaintView();\n  }\n\n  function markUnsaved(index) {\n    const doc = (state?.documents || []).find((d) => (d.layerIndexes || []).includes(index));\n    if (doc) doc.unsaved = true;\n    renderTabs();\n  }\n\n  // ================= 对象选择箭头（A）：直接点选矢量图层里的一个图形 =================\n  // 选中的元素会带着 elementId 一起进提示词，Agent 就能用 update_vector_element 之类\n  // 的工具只改这一个图形，不用整层重写；拖动 / 方向键 / Delete 也能直接改。\n  let vecSel = null;        // { layerIndex, elementId } —— 主选中（第一个点的）\n  let vecDrag = null;       // { layerIndex, elementId, startLocal, dx, dy, node }\n  let vecSelNode = null;    // SVG 操作框的局部坐标系\n\n  let vecMultiIds = [];     // Shift 追加的 elementId（同一图层）\n  let vecBoxNode = null;    // 合并包围盒上的变换代理（8 缩放点 + 旋转点）\n  let vecTransform = null;  // Konva.Transformer\n  let vecVertexNodes = [];  // 顶点编辑小圆点\n  let vecVertexTarget = null; // { layerIndex, elementId, ring }\n\n  /** 所有选中元素（同层），返回 [{layer,el,bbox}]；vecSel 永远排第一。 */\n  function vecSelectedElements() {\n    if (!vecSel) return [];\n    const ids = [vecSel.elementId, ...vecMultiIds.filter((id) => id !== vecSel.elementId)];\n    const layer = findLayer(vecSel.layerIndex);\n    if (!layer || layer.format !== \"svg\") return [];\n    const out = [];\n    for (const id of ids) {\n      const el = (vecModelFor(layer).elements || []).find((e) => e.id === id);\n      if (el) out.push({ layer, el, bbox: vecElBBox(el) });\n    }\n    return out;\n  }\n\n  function vecFindEl(layerIndex, elementId) {\n    const layer = findLayer(layerIndex);\n    if (!layer || layer.format !== \"svg\") return null;\n    return (vecModelFor(layer).elements || []).find((e) => e.id === elementId) || null;\n  }\n\n  function vecElBBox(el) {\n    if (!el) return null;\n    const dx = Number(el.tx) || 0, dy = Number(el.ty) || 0;\n    let box = null;\n    if (el.t === \"rect\" || el.t === \"gradient\") box = { x: el.x, y: el.y, width: Math.max(0.5, el.w), height: Math.max(0.5, el.h) };\n    else if (el.t === \"ellipse\") box = { x: el.cx - el.rx, y: el.cy - el.ry, width: Math.max(0.5, el.rx * 2), height: Math.max(0.5, el.ry * 2) };\n    else if (el.t === \"line\") box = { x: Math.min(el.x1, el.x2), y: Math.min(el.y1, el.y2), width: Math.abs(el.x2 - el.x1), height: Math.abs(el.y2 - el.y1) };\n    else if (el.t === \"polygon\" || el.t === \"path\") {\n      const pts = el.pts || [];\n      if (!pts.length) return null;\n      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);\n      const pad = Math.max(0, Number(el.t===\"path\"?el.width:el.sw) || 0) / 2;\n      box = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + pad * 2, height: Math.max(...ys) - Math.min(...ys) + pad * 2 };\n    } else if (el.t === \"text\") {\n      if (el.bbox) box = { ...el.bbox };\n      else {\n        try { const m = textMetrics(measureCtx, { x: el.x, y: el.y, props: el.props || {} }); box = { x: el.x, y: el.y, width: m.w, height: m.h }; } catch { return null; }\n      }\n    }\n    if (!box) return null;\n    // 细线也要能点到：给最小 2px 的边框\n    return { x: box.x + dx, y: box.y + dy, width: Math.max(2, box.width), height: Math.max(2, box.height) };\n  }\n\n  /** 不含 tx/ty 的原始包围盒（旋转中心用）。 */\n  function vecElRawBBox(el) {\n    if (!el) return null;\n    return vecElBBox({ ...el, tx: 0, ty: 0 });\n  }\n\n  function distToSeg(px, py, x1, y1, x2, y2) {\n    const vx = x2 - x1, vy = y2 - y1;\n    const len2 = vx * vx + vy * vy;\n    const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2)) : 0;\n    return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));\n  }\n\n  /** 点到某个元素上了吗：填充按内部判定，只有描边的按边线判定，容差随缩放走。 */\n  function vecHitElement(el, px, py) {\n    const tol = Math.max(3, 6 / (stage?.scaleX() || 1));\n    let x = px - (Number(el.tx) || 0), y = py - (Number(el.ty) || 0);\n    const rot = Number(el.rot) || 0;\n    if (rot) { const c = vecElementCenter(el), a = -rot * Math.PI / 180, ox = x - c.x, oy = y - c.y; x = c.x + ox * Math.cos(a) - oy * Math.sin(a); y = c.y + ox * Math.sin(a) + oy * Math.cos(a); }\n    const filled = !!el.grad || el.t === \"gradient\" || (el.t === \"polygon\" && (!!el.grad || (el.fill && el.fill !== \"none\" && el.fill !== \"transparent\"))) || (el.fill && el.fill !== \"none\" && el.fill !== \"transparent\");\n    if (el.t === \"rect\" || el.t === \"gradient\") {\n      const l = el.x, t = el.y, r = el.x + el.w, b = el.y + el.h;\n      if (filled) return x >= l - tol && x <= r + tol && y >= t - tol && y <= b + tol;\n      const nearV = Math.min(Math.abs(x - l), Math.abs(x - r)) <= tol && y >= t - tol && y <= b + tol;\n      const nearH = Math.min(Math.abs(y - t), Math.abs(y - b)) <= tol && x >= l - tol && x <= r + tol;\n      return nearV || nearH;\n    }\n    if (el.t === \"ellipse\") {\n      const rx = Math.max(1, el.rx), ry = Math.max(1, el.ry);\n      const d = ((x - el.cx) ** 2) / (rx * rx) + ((y - el.cy) ** 2) / (ry * ry);\n      const band = tol / Math.min(rx, ry);\n      if (filled) return d <= 1 + band;\n      return Math.abs(Math.sqrt(d) - 1) <= band;\n    }\n    if (el.t === \"polygon\") {\n      const pts = el.pts || [];\n      if (pts.length < 2) return false;\n      const inside = vecPointInRings([x, y], [pts.map((p) => [Number(p[0]), Number(p[1])])]);\n      if (filled && inside && !(el.holes || []).some((h) => vecPointInRings([x, y], [h]))) return true;\n      const reach = Math.max(tol, (Number(el.sw) || 0) / 2 + tol);\n      for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= reach) return true; }\n      for (const h of el.holes || []) for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= reach) return true; }\n      return false;\n    }\n    if (el.t === \"line\") return distToSeg(x, y, el.x1, el.y1, el.x2, el.y2) <= Math.max(tol, (Number(el.sw) || 2) / 2 + tol);\n    if (el.t === \"path\") {\n      if(el.cuts?.some(c=>inkIntersects(c.pts,[x,y],[x,y],c.size/2)))return false;\n      const pts = el.pts || [], reach = Math.max(tol, (Number(el.width) || 2) / 2 + tol);\n      if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach;\n      for (let i = 1; i < pts.length; i++) if (distToSeg(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= reach) return true;\n      return false;\n    }\n    if (el.t === \"text\") {\n      const b = vecElRawBBox(el);\n      return !!b && x >= b.x - tol && x <= b.x + b.width + tol && y >= b.y - tol && y <= b.y + b.height + tol;\n    }\n    return false;\n  }\n\n  function vecLocalOf(node, abs) {\n    if (!node || !abs) return null;\n    const p = node.getAbsoluteTransform().copy().invert().point(abs);\n    return [p.x, p.y];\n  }\n\n  /** 在当前 SVG 内从上往下命中元素，位图不会穿透到其他图层。 */\n  function vecPickAt(abs,layer) {\n    if(!layer||layer.format!==\"svg\"||!layerShown(layer)||layer.locked||layer.opacity===0)return null;\n    const node=layerNodes.get(layer.index),local=vecLocalOf(node,abs);\n    if(!local||local[0]<0||local[1]<0||local[0]>node.width()||local[1]>node.height())return null;\n    const els=vecModelFor(layer).elements||[];\n    for(let k=els.length-1;k>=0;k--){\n      if(els[k].alpha!==0&&vecHitElement(els[k],...local))return {layer,el:els[k],local};\n    }\n    return null;\n  }\n\n  function vecSelectedTarget() {\n    if (!vecSel) return null;\n    const layer = findLayer(vecSel.layerIndex);\n    const el = vecFindEl(vecSel.layerIndex, vecSel.elementId);\n    if (!layer || !el || !layerShown(layer) || layer.locked) return null;\n    return { layer, el, bbox: vecElBBox(el) };\n  }\n\n  function vertexPoint(el,x,y,inverse=false){\n    const c=vecElementCenter(el),tx=vecNum(el.tx),ty=vecNum(el.ty);\n    const a=vecNum(el.rot)*Math.PI/180*(inverse?-1:1);\n    x-=c.x+(inverse?tx:0);y-=c.y+(inverse?ty:0);\n    return [c.x+x*Math.cos(a)-y*Math.sin(a)+(inverse?0:tx),\n            c.y+x*Math.sin(a)+y*Math.cos(a)+(inverse?0:ty)];\n  }\n\n  // 操作框在独立 UI 层中，局部坐标跟随 SVG 图层。不会被画布裁切或写进导出图。\n  function previewVectorChange(proxy,cx,cy,angle){\n    if(proxy.previewFrame)return;\n    proxy.previewFrame=requestAnimationFrame(()=>{\n      proxy.previewFrame=0;\n      if(proxy!==vecBoxNode || !vecSel || (!vecDrag&&!vecTransform?.isTransforming()))return;\n      const layer=findLayer(vecSel.layerIndex),node=layerNodes.get(layer?.index);\n      if(!node || !layer || layer.locked)return;\n      const selected=new Set(vecSelectedElements().map(it=>it.el));\n      const scratch=proxy.scratch??={};\n      const cv=scratch.source??=makeCanvas(node.width(),node.height());\n      const ctx=cv.getContext(\"2d\");\n      ctx.clearRect(0,0,cv.width,cv.height);\n      for(const el of vecModelFor(layer).elements){\n        if(!selected.has(el)){drawVectorElement(ctx,el);continue;}\n        ctx.save();\n        ctx.translate(proxy.x(),proxy.y());\n        ctx.rotate(proxy.rotation()*Math.PI/180);\n        ctx.scale(proxy.scaleX(),proxy.scaleY());\n        ctx.rotate(-angle*Math.PI/180);\n        ctx.translate(-cx,-cy);\n        drawVectorElement(ctx,el);\n        ctx.restore();\n      }\n      node.image(maskImage(layer,cv,scratch));\n      applyLayerVisual(node,layer);\n      node.getLayer()?.batchDraw();\n    });\n  }\n\n  function drawVecSelection() {\n    if (!uiLayer) return;\n    if(vecTransform)vecTransform.destroy();\n    if(vecSelNode)vecSelNode.destroy();\n    vecSelNode=vecBoxNode=vecTransform=null;\n    for(const dot of vecVertexNodes)dot.destroy();\n    vecVertexNodes=[];\n    const items=vecSelectedElements().filter(it=>it.bbox);\n    const layer=items[0]?.layer, source=layerNodes.get(layer?.index);\n    if(!source||layer.locked||!source.visible()){uiLayer.batchDraw();return;}\n    const host=vecSelNode=new Konva.Group({...source.getTransform().decompose(),name:\"vector-controls\"});\n    uiLayer.add(host);\n    const box=vecElementsBBox(items.map(it=>it.el));\n    if(!box)return;\n    const cx=box.x+box.width/2,cy=box.y+box.height/2;\n    const angle=items.length===1?vecNum(items[0].el.rot):0;\n    const ready=canTransformObjects(items);\n    const proxy=vecBoxNode=new Konva.Rect({\n      x:cx,y:cy,offsetX:box.width/2,offsetY:box.height/2,\n      width:box.width,height:box.height,rotation:angle,strokeWidth:1.5,strokeScaleEnabled:false,\n      stroke:tool!==\"pick\"||!ready?\"#ffc94d\":undefined,listening:false,name:\"vec-transform-proxy\"\n    });\n    // 轮廓只绘制在 UI 层。跟随代理变换，不改图形的描边、填充或导出像素。\n    const outlines=items.map(({el})=>({rings:objectContours(el),open:el.t===\"path\"}));\n    host.add(new Konva.Shape({listening:false,perfectDrawEnabled:false,sceneFunc(context){\n      const ctx=context._context;\n      ctx.save();\n      ctx.translate(proxy.x(),proxy.y());ctx.rotate(proxy.rotation()*Math.PI/180);\n      ctx.scale(proxy.scaleX(),proxy.scaleY());ctx.rotate(-angle*Math.PI/180);ctx.translate(-cx,-cy);\n      const m=ctx.getTransform(),unit=(window.devicePixelRatio||1)/Math.max(.001,Math.hypot(m.a,m.b));\n      ctx.lineJoin=\"round\";ctx.lineCap=\"round\";\n      for(const {rings,open} of outlines){\n        ctx.beginPath();\n        for(const ring of rings){\n          ring.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));\n          if(!open)ctx.closePath();\n          else if(ring.length===1)ctx.arc(...ring[0],2*unit,0,Math.PI*2);\n        }\n        if(!open){ctx.fillStyle=\"rgba(255,199,65,.15)\";ctx.fill(\"evenodd\");}\n        ctx.lineWidth=3.5*unit;ctx.strokeStyle=\"rgba(30,22,5,.65)\";ctx.stroke();\n        ctx.lineWidth=1.7*unit;ctx.strokeStyle=\"#ffd160\";ctx.stroke();\n      }\n      ctx.restore();\n    }}));\n    host.add(proxy);\n    if(tool===\"pick\"&&ready){\n      vecTransform=new Konva.Transformer({\n        rotateEnabled:true,resizeEnabled:true,keepRatio:true,flipEnabled:false,ignoreStroke:true,\n        ...(items.length>1?{enabledAnchors:[\"top-left\",\"top-right\",\"bottom-left\",\"bottom-right\"],shiftBehavior:\"none\"}:{}),\n        anchorSize:8,anchorStroke:\"#ffc94d\",anchorFill:\"#30281b\",borderStroke:\"#ffc94d\",\n        rotateAnchorOffset:24,strokeScaleEnabled:false,\n        boundBoxFunc:(prev,next)=>next.width<1||next.height<1?prev:next\n      });\n      uiLayer.add(vecTransform);\n      vecTransform.nodes([proxy]);\n      vecTransform.on(\"transformstart\",()=>{\n        ++refreshId;refreshing=false;vecDrag=null;\n        for(const dot of vecVertexNodes)dot.hide();\n      });\n      vecTransform.on(\"transform\",()=>previewVectorChange(proxy,cx,cy,angle));\n      vecTransform.on(\"transformend\",()=>{\n        const rotation=proxy.rotation()-angle;\n        applyVecTransform(proxy.scaleX(),proxy.scaleY(),rotation,proxy.x()-cx,proxy.y()-cy)\n          .catch(e=>{drawVecSelection();setSendStatus(e.message);});\n      });\n      const only=items.length===1?items[0]:null;\n      if(only&&[\"polygon\",\"line\",\"path\"].includes(only.el.t))drawVecVertices(only);\n      vecTransform.moveToTop();\n    }\n    uiLayer.batchDraw();\n  }\n\n  function drawVecVertices(item) {\n    const { layer, el } = item;\n    const rings = [el.pts || [], ...(el.holes || [])];\n    rings.forEach((pts, ring) => {\n      pts.forEach((p, i) => {\n        const [vx,vy]=vertexPoint(el,...p);\n        const at=layerNodes.get(layer.index).getTransform().point({x:vx,y:vy});\n        const dot = new Konva.Circle({\n          x: at.x, y: at.y, radius: 4 / (stage.scaleX() || 1),\n          fill: \"#ffc94d\", stroke: \"#1a1a1a\", strokeWidth: 1.5, draggable: true, name: \"vec-vertex\",\n        });\n        dot.on(\"dragmove\", () => {\n          const point=vecLocalOf(layerNodes.get(layer.index),dot.getAbsolutePosition());\n          const local=point&&vertexPoint(el,...point,true);\n          if (!local) return;\n          const model = vecModelFor(layer);\n          const target = (model.elements || []).find((e) => e.id === el.id);\n          if (!target) return;\n          const r = ring === 0 ? target.pts : (target.holes || [])[ring - 1];\n          if (r && r[i]) { r[i] = [round1(local[0]), round1(local[1])]; rerenderLayerNode(layer.index); }\n        });\n        dot.on(\"dragend\", () => {\n          const model = vecModelFor(layer);\n          const target = (model.elements || []).find((e) => e.id === el.id);\n          if (!target) return;\n          vecVertexTarget = { layerIndex: layer.index, elementId: el.id };\n          commitVecVertexEdit(layer, target).catch(() => {});\n        });\n        uiLayer.add(dot); vecVertexNodes.push(dot);\n      });\n    });\n  }\n\n  /** 顶点拖动结束：独立预览直接写盘草稿；宿主模式走 update_vector_element(points/holes)。 */\n  async function commitVecVertexEdit(layer, el) {\n    const points = { points: (el.pts || []).map((p) => [Number(p[0]), Number(p[1])]) };\n    if (el.t === \"polygon\" && el.holes) points.holes = el.holes.map((h) => h.map((p) => [Number(p[0]), Number(p[1])]));\n    if (standalone) {\n      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);\n      setSendStatus(`已改 ${el.id} 的顶点（独立预览不写盘）`);\n      return;\n    }\n    try {\n      await callTool(\"update_vector_element\", { index: layer.index, elementId: el.id, ...points });\n      setSendStatus(`已改 ${el.id} 的顶点（草稿 · Ctrl+S 落盘）`);\n    } catch (e) { setSendStatus(`改顶点失败：${e.message}`); }\n  }\n\n  /** 缩放 / 旋转选中的图形：独立预览直接改内存；宿主模式走 transform_vector_elements。 */\n  async function applyVecTransform(sx, sy, rotDelta,dx=0,dy=0) {\n    const items = vecSelectedElements();\n    if (!canTransformObjects(items)) return;\n    const layer = items[0].layer;\n    const box = vecElementsBBox(items.map((i) => i.el));\n    const ox = box.x + box.width / 2, oy = box.y + box.height / 2;\n    const ids = items.map((i) => i.el.id);\n    if (standalone) {\n      pushLocalEdit();\n      for (const it of items) {\n        const tx=vecNum(it.el.tx),ty=vecNum(it.el.ty);\n        if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) vecScaleGeometry(it.el,sx,sy,ox-tx,oy-ty);\n        const c=vecElementCenter(it.el),u=c.x+tx-ox,v=c.y+ty-oy,rad=rotDelta*Math.PI/180;\n        it.el.tx=round1(tx+dx+u*(Math.cos(rad)-1)-v*Math.sin(rad));\n        it.el.ty=round1(ty+dy+v*(Math.cos(rad)-1)+u*Math.sin(rad));\n        if (Math.abs(rotDelta) > 1e-6) {\n          const next = (((Number(it.el.rot) || 0) + rotDelta) % 360 + 360) % 360;\n          if (!next) { delete it.el.rot; delete it.el.rcx; delete it.el.rcy; }\n          else {\n            if (!it.el.rot) { const c = vecElementCenter(it.el); it.el.rcx = c.x; it.el.rcy = c.y; }\n            it.el.rot = round1(next);\n          }\n        }\n      }\n      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);\n      rerenderLayerNode(layer.index); drawVecSelection(); updateVecInfo();\n      setSendStatus(`已变形 ${ids.join(\",\")}（独立预览不写盘）`);\n      return;\n    }\n    try {\n      const r = await callTool(\"transform_vector_elements\", { index: layer.index, elementIds: ids, sx, sy, ox, oy, dx, dy, rotation: rotDelta });\n      if (r?.structuredContent?.vectorEdit) {\n        vecModels.delete(layer.index); await refresh();\n        if (vecSel?.layerIndex===layer.index) {drawVecSelection();updateVecInfo();}\n        setSendStatus(`已变形 ${ids.join(\",\")}（草稿 · Ctrl+S 落盘）`);\n      }\n    } catch (e) { rerenderLayerNode(layer.index);drawVecSelection();setSendStatus(`变形失败：${e.message}`); }\n  }\n\n  // 组成员保持原来的绘制顺序。组 ID 只在所属 SVG 图层内有效。\n  function objectGroup(items) {\n    const id=items[0]?.el.groupId;\n    return items.length>1 && id && items.every(({el})=>el.groupId===id) ? id : null;\n  }\n  function canTransformObjects(items) {\n    return !groupBusy && (items.length===1 || !!objectGroup(items)) &&\n      !items[0].layer.locked && !items[0].layer.effects?.original && layerShown(items[0].layer);\n  }\n  function setObjectIds(layer,ids) {\n    const elements=vecModelFor(layer).elements, wanted=new Set(ids);\n    const groups=new Set(elements.filter(el=>wanted.has(el.id)&&el.groupId).map(el=>el.groupId));\n    for(const el of elements)if(el.groupId&&groups.has(el.groupId))wanted.add(el.id);\n    const known=new Set(elements.map(el=>el.id));\n    const selected=[...wanted].filter(id=>known.has(id));\n    if(!selected.length){clearVectorSelection();return;}\n    vecSel={layerIndex:layer.index,elementId:selected[0]};\n    vecMultiIds=selected.slice(1);\n    drawVecSelection();updateVecInfo();\n  }\n  function selectVectorElement(layerIndex,elementId,additive=false){\n    const layer=findLayer(layerIndex),el=vecFindEl(layerIndex,elementId);\n    if(!layer||!el)return;\n    const ids=additive&&vecSel?.layerIndex===layerIndex ? vecSelectedElements().map(it=>it.el.id) : [];\n    if(ids.includes(elementId)){\n      const remove=new Set(vecModelFor(layer).elements.filter(e=>e.id===elementId||(el.groupId&&e.groupId===el.groupId)).map(e=>e.id));\n      setObjectIds(layer,ids.filter(id=>!remove.has(id)));\n    }else setObjectIds(layer,[...ids,elementId]);\n  }\n  function objectContours(el){\n    if(el.t===\"path\")return [(el.pts||[]).map(([x,y])=>vertexPoint(el,x,y))];\n    const rings=vecShapeRings(el);\n    if(rings.length)return rings;\n    const b=vecElRawBBox(el);\n    return b?[[[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]].map(p=>vertexPoint(el,...p))]:[];\n  }\n  function selectVectorRegion(layer,region){\n    const source=layerNodes.get(layer.index);\n    if(!source?.visible()||layer.locked){clearVectorSelection();setSendStatus(\"请先解锁并显示 SVG 图层\");return;}\n    const inv=source.getTransform().copy().invert();\n    const boundary=downsample(selectionRing(region),600).map(([x,y])=>{\n      const p=inv.point({x,y});return [p.x,p.y];\n    });\n    const xs=boundary.map(p=>p[0]),ys=boundary.map(p=>p[1]);\n    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);\n    const overlaps=el=>{\n      const box=vecElBBox(el);\n      if(!box||el.alpha===0)return false;\n      const rings=objectContours(el);\n      for(const ring of rings){\n        for(let i=0;i<ring.length;i++){\n          const a=ring[i],b=ring[(i+1)%ring.length];\n          if(a[0]>=left&&a[0]<=right&&a[1]>=top&&a[1]<=bottom&&vecPointInRings(a,[boundary]))return true;\n          if((el.t===\"path\"&&i===ring.length-1)||Math.max(a[0],b[0])<left||Math.min(a[0],b[0])>right||\n             Math.max(a[1],b[1])<top||Math.min(a[1],b[1])>bottom)continue;\n          if(boundary.some((p,j)=>vecSegHit(a,b,p,boundary[(j+1)%boundary.length])))return true;\n        }\n      }\n      return el.t!==\"path\"&&vecHitElement(el,...boundary[0]);\n    };\n    const ids=region.additive&&vecSel?.layerIndex===layer.index?vecSelectedElements().map(it=>it.el.id):[];\n    for(const el of vecModelFor(layer).elements)if(overlaps(el))ids.push(el.id);\n    setObjectIds(layer,ids);\n    const hits=vecSelectedElements();\n    setSendStatus(hits.length?\"选中 \"+hits.length+\" 个 SVG 元素\"+(canTransformObjects(hits)?\"\":\" · 打组后可一起变换\"):\"没有选中 SVG 元素\");\n  }\n  let groupBusy=false;\n  async function changeObjectGroup(ungroup){\n    const items=vecSelectedElements(),layer=items[0]?.layer;\n    if(groupBusy||!layer||items.length<2||!!objectGroup(items)!==ungroup)return;\n    if(layer.locked||layer.effects?.original||!layerShown(layer)){setSendStatus(\"请先解锁、显示图层并解除智能对象保护\");return;}\n    const ids=items.map(it=>it.el.id),doc=activeDocId,scope=sessionHash;\n    groupBusy=true; ++refreshId;refreshing=false;\n    try{\n      if(standalone){\n        pushLocalEdit();\n        const groupId=ungroup?null:\"g-\"+Array.from(crypto.getRandomValues(new Uint32Array(4))).join(\"-\");\n        for(const {el} of items)if(ungroup)delete el.groupId;else el.groupId=groupId;\n        layer.svg=vectorSvgText(vecModelFor(layer));layer.draft=true;markUnsaved(layer.index);\n      }else{\n        await callTool(\"transform_vector_elements\",{index:layer.index,elementIds:ids,operation:ungroup?\"ungroup\":\"group\"});\n        if(doc!==activeDocId||scope!==sessionHash)return;\n        await refresh();\n      }\n      if(doc===activeDocId&&scope===sessionHash&&tool===\"pick\"&&vecSel?.layerIndex===layer.index){\n        groupBusy=false;\n        setObjectIds(findLayer(layer.index),ids);\n        setSendStatus(ungroup?\"已取消编组，可单独选择元素\":\"已将 \"+ids.length+\" 个元素打组 · 拖动移动，四角缩放，顶部旋转\");\n      }\n    }catch(e){setSendStatus(\"编组操作失败，\"+e.message);}\n    finally{groupBusy=false;}\n  }\n\n  function clearVectorSelection(silent) {\n    vecSel = null;\n    vecMultiIds = [];\n    vecDrag = null;\n    vecVertexTarget = null;\n    if (vecTransform) { vecTransform.destroy(); vecTransform = null; }\n    if (vecSelNode) { vecSelNode.destroy(); vecSelNode = vecBoxNode = null; }\n    for (const n of vecVertexNodes) n.destroy();\n    vecVertexNodes = [];\n    if (uiLayer) uiLayer.batchDraw();\n    $(\"vec-bar\").hidden = true; $(\"vec-bool-bar\").hidden=true;\n    if (!silent) updateVecInfo();\n  }\n\n  function updateVecInfo() {\n    const el = $(\"sel-info\");\n    if (!el) return;\n    const hits = vecSelectedElements();\n    if (!hits.length) {\n      $(\"vec-bar\").hidden = true;\n      $(\"vec-bool-bar\").hidden=true;\n      if(tool===\"pick\"&&!selection)el.textContent=\"位图拖出选区 · SVG 点选或框选 · Shift 多选\";\n      else if (!selection) el.textContent = \"未选择区域\";\n      return;\n    }\n    const hit = hits[0], el2 = hit.el, b = hit.bbox;\n    const label = el2.t === \"text\" ? `文字「${String(el2.props?.text || \"\").slice(0, 12)}」` : el2.t === \"polygon\" && el2.pts?.length === 3 ? \"三角形\" : el2.t;\n    const grouped=objectGroup(hits);\n    el.textContent=hits.length===1 ? \"已选中 \"+el2.id+\" · \"+label+\" · \"+Math.round(b?.width||0)+\"×\"+Math.round(b?.height||0) :\n      grouped ? \"组 · \"+hits.length+\" 个元素 · 拖动移动，顶部旋转，四角缩放\" : \"已选中 \"+hits.length+\" 个元素 · 打组后一起变换\";\n    syncVecBar(hits.length===1?hit:null);\n    const bar=$(\"vec-bool-bar\");\n    bar.hidden=tool!==\"pick\"||hits.length<2;\n    bar.classList.toggle(\"multi\",hits.length>1);\n    $(\"vec-group\").hidden=!!grouped;\n    $(\"vec-ungroup\").hidden=!grouped;\n    $(\"vec-bool-label\").textContent=(grouped?\"组 · \":\"已选 \")+hits.length+\" 个元素\";\n    for(const btn of bar.querySelectorAll(\"[data-vec-bool],.cb-hint\"))btn.hidden=!!grouped;\n  }\n\n  /** 选中矢量图形后，顶部属性条显示并同步该元素的填充 / 边框 / 透明度。 */\n  function vecColorHex(v, fallback) {\n    if (typeof v !== \"string\" || v === \"none\" || v === \"transparent\") return fallback;\n    if (/^#[0-9a-f]{6}$/i.test(v)) return v;\n    if (/^#[0-9a-f]{3}$/i.test(v)) return \"#\" + v.slice(1).split(\"\").map(c => c + c).join(\"\");\n    return fallback;\n  }\n  function syncVecBar(hit) {\n    const bar = $(\"vec-bar\");\n    if (!bar) return;\n    if (!hit || tool !== \"pick\") { bar.hidden = true; return; }\n    bar.hidden = false;\n    const e = hit.el;\n    $(\"vec-bar-title\").textContent = `选中 ${e.id} · ${e.t === \"text\" ? \"文字\" : e.t}`;\n    const fill = e.fill && e.fill !== \"none\" && e.fill !== \"transparent\" ? e.fill : null;\n    const stroke = e.stroke && e.stroke !== \"none\" && e.stroke !== \"transparent\" ? e.stroke : null;\n    $(\"vec-fill-on\").checked = !!fill || !!e.grad || e.t===\"gradient\";\n    $(\"vec-fill\").value = vecColorHex(fill, \"#111111\");\n    $(\"vec-stroke-on\").checked = !!stroke;\n    $(\"vec-stroke\").value = vecColorHex(stroke, \"#000000\");\n    $(\"vec-stroke-w\").value = String(Math.round(Number(e.sw ?? e.width ?? 2)) || 2);\n    const alpha = Number.isFinite(e.alpha) ? Math.max(0.05, Math.min(1, e.alpha)) : 1;\n    $(\"vec-opacity\").value = String(Math.round(alpha * 100));\n    $(\"vec-opacity-v\").textContent = String(Math.round(alpha * 100));\n  }\n\n  /** 属性条改动 → 独立预览改内存模型；宿主模式走 update_vector_element 只改这一个元素。 */\n  async function applyVecElementStyle(control) {\n    const hit = vecSelectedTarget();\n    if (!hit) return;\n    const e = hit.el;\n    const changeFill=control===\"vec-fill\"||control===\"vec-fill-on\";\n    if(control===\"vec-fill\") $(\"vec-fill-on\").checked=true;\n    const fill = $(\"vec-fill-on\").checked ? $(\"vec-fill\").value : \"none\";\n    const stroke = $(\"vec-stroke-on\").checked ? $(\"vec-stroke\").value : \"none\";\n    const sw = Math.max(0, Number($(\"vec-stroke-w\").value) || 0);\n    const opacity = Math.max(0.05, Math.min(1, Number($(\"vec-opacity\").value) / 100));\n    if (standalone) {\n      if (changeFill) {\n        if(fillable(e) || e.t===\"text\")setSolidFill(e,fill);\n      } else if (control===\"vec-opacity\") e.alpha=opacity;\n      else {\n        e.stroke = stroke === \"none\" ? null : stroke;\n        if (e.t === \"path\") e.width = sw || 2; else e.sw = sw;\n      }\n      rerenderLayerNode(hit.layer.index);\n      drawVecSelection();\n      updateVecInfo();\n      hit.layer.svg = vectorSvgText(vecModelFor(hit.layer));\n      hit.layer.draft = true;\n      markUnsaved(hit.layer.index);\n      setSendStatus(`已修改 ${e.id} 的填充 / 边框（独立预览不写盘）`);\n      return;\n    }\n    try {\n      const r = await callTool(\"update_vector_element\", {\n        index: hit.layer.index, elementId: e.id,\n        ...(changeFill ? {fill} : control===\"vec-opacity\" ? {opacity} : {stroke,strokeWidth:sw}),\n      });\n      if (r?.structuredContent?.vectorEdit) {\n        vecModels.delete(hit.layer.index);\n        await refresh();\n        selectVectorElement(hit.layer.index, e.id);\n        setSendStatus(`已修改 ${e.id} 的填充 / 边框（草稿 · Ctrl+S 落盘）`);\n      }\n    } catch (err) { setSendStatus(`修改图形失败：${err.message}`); }\n  }\n\n  /** 只重画某一层（矢量层按模型重拼 canvas；位图或找不到节点时整页重画兜底）。 */\n  function rerenderLayerNode(index) {\n    const layer = findLayer(index);\n    const node = layerNodes.get(index);\n    if (!layer || !node || layer.format !== \"svg\") { renderLayers().catch(() => {}); return; }\n    try {\n      node.maskSource=vectorCanvasFor(layer);\n      node.image(maskImage(layer,node.maskSource));\n      applyLayerVisual(node,layer);\n      node.getLayer()?.batchDraw();\n    } catch { renderLayers().catch(() => {}); }\n  }\n\n  async function moveSelectedElement(dx, dy) {\n    const hits = vecSelectedElements();\n    if(!canTransformObjects(hits)){setSendStatus(\"请先将选中的多个元素打组\");return;}\n    const ids = hits.map((h) => h.el.id), layer = hits[0].layer;\n    if (standalone) {\n      pushLocalEdit();\n      for (const h of hits) { h.el.tx = round1((Number(h.el.tx) || 0) + dx); h.el.ty = round1((Number(h.el.ty) || 0) + dy); }\n      layer.svg = vectorSvgText(vecModelFor(layer)); layer.draft = true; markUnsaved(layer.index);\n      rerenderLayerNode(layer.index); drawVecSelection(); updateVecInfo();\n      setSendStatus(`已移动 ${ids.join(\",\")}（独立预览不写盘）`);\n      return;\n    }\n    try {\n      const r = await callTool(\"transform_vector_elements\", { index: layer.index, elementIds: ids, dx, dy });\n      if (r?.structuredContent?.vectorEdit) {\n        vecModels.delete(layer.index); await refresh();\n        if (vecSel?.layerIndex===layer.index) {drawVecSelection();updateVecInfo();}\n        setSendStatus(`已移动 ${ids.join(\",\")}（草稿 · Ctrl+S 落盘）`);\n      }\n    } catch (e) { rerenderLayerNode(layer.index);drawVecSelection();setSendStatus(`移动元素失败：${e.message}`); }\n  }\n\n  async function deleteSelectedElement() {\n    const hits = vecSelectedElements();\n    if (!hits.length) { setSendStatus(\"先用箭头（A）点选一个图形\"); return; }\n    const ids = hits.map((h) => h.el.id), layer = hits[0].layer;\n    if (standalone) {\n      const model = vecModelFor(layer);\n      model.elements = model.elements.filter((e) => !ids.includes(e.id));\n      clearVectorSelection(true);\n      layer.svg = vectorSvgText(model); layer.draft = true; markUnsaved(layer.index);\n      rerenderLayerNode(hitLayerIndex(layer));\n      setSendStatus(`已删除 ${ids.join(\",\")}（独立预览不写盘）`);\n      return;\n    }\n    try {\n      const r = await callTool(\"delete_vector_elements\", { index: layer.index, elementIds: ids });\n      clearVectorSelection(true);\n      await refresh();\n      setSendStatus(r?.structuredContent?.vectorEdit ? `已删除 ${ids.join(\",\")}（草稿 · Ctrl+S 落盘）` : \"已删除选中元素\");\n    } catch (e) { setSendStatus(`删除元素失败：${e.message}`); }\n  }\n  function hitLayerIndex(layer) { return layer?.index; }\n\n  /** 多图形布尔：合并 / 减去 / 交叉 / 异或，结果作为一个可继续编辑的多边形写回同层。 */\n  async function applyVecBoolean(op) {\n    const hits = vecSelectedElements();\n    if (hits.length < 2) { setSendStatus(\"按住 Shift 再选中至少一个图形，才能做布尔运算\"); return; }\n    const layer = hits[0].layer, ids = hits.map((h) => h.el.id);\n    try {\n      const specs = vecBooleanCombine(hits.map((h) => h.el), op);\n      if (standalone) {\n        const model = vecModelFor(layer);\n        model.elements = model.elements.filter((e) => !ids.includes(e.id));\n        const added = specs.map((s) => pushVectorElement(model, s).id);\n        layer.svg = vectorSvgText(model); layer.draft = true; markUnsaved(layer.index);\n        clearVectorSelection(true);\n        rerenderLayerNode(layer.index);\n        selectVectorElement(layer.index, added[0]);\n        setSendStatus(`已布尔运算（${BOOL_VEC_LABELS[op]}）：${ids.join(\",\")} → ${added.join(\",\")}（独立预览不写盘）`);\n        return;\n      }\n      const r = await callTool(\"boolean_vector_elements\", { index: layer.index, elementIds: ids, operation: op });\n      if (r?.structuredContent?.vectorEdit) {\n        const edit = r.structuredContent.vectorEdit;\n        vecModels.delete(layer.index); await refresh();\n        const first = edit.added?.[0]?.elementId;\n        if (first) selectVectorElement(layer.index, first);\n        setSendStatus(`已布尔运算（${BOOL_VEC_LABELS[op]}）：${ids.join(\",\")} → ${(edit.added || []).map((a) => a.elementId).join(\",\")}（草稿 · Ctrl+S 落盘）`);\n      }\n    } catch (e) { setSendStatus(`布尔运算失败：${e.message}`); }\n  }\n  const BOOL_VEC_LABELS = { union: \"合并\", subtract: \"减去\", intersect: \"交叉\", xor: \"异或\" };\n\n  function paintTargetLayer() {\n    const layers = docLayers();\n    if (!layers.length) return null;\n    if (selectedIndex != null) {\n      const picked = findLayer(selectedIndex);\n      if (picked && picked.visible && !picked.locked) return picked;\n      if(tool===\"eraser\"||tool===\"fill\"||tool===\"gradient\")return null;\n    }\n    const usable = layers.filter((l) => !l.effects?.stackAdjustment && l.visible && !l.locked);\n    return usable.length ? usable[usable.length - 1] : null;\n  }\n\n  function makeCanvas(w, h) {\n    const c = document.createElement(\"canvas\");\n    c.width = Math.max(1, Math.round(w));\n    c.height = Math.max(1, Math.round(h));\n    return c;\n  }\n\n  const cleanSources=new WeakMap();\n  async function readBrushBase(index,stamp){\n    const scope=sessionHash,chunks=[];\n    let offset=0;\n    do{\n      const r=await rpcTool(\"read_bitmap_chunk\",{sessionHash:scope,index,stamp,offset,brushBase:true});\n      chunks.push(r.structuredContent.data);\n      offset=r.structuredContent.next;\n    }while(offset!=null);\n    return chunks.join(\"\");\n  }\n  let paintEpoch=0;\n  async function preparePaint() {\n    if (maskTarget || !EDIT_TOOLS.includes(tool)) return;\n    const layer = paintTargetLayer();\n    if(tool===\"eraser\"&&!layer){teardownPaint();setSendStatus(\"请先选择可见且未锁定的内容图层\");return;}\n    if (layer?.effects?.stackAdjustment) { teardownPaint();setSendStatus(\"请点调整图层左侧蒙版涂抹，或选择内容图层绘制\");return; }\n    if (layer?.effects?.original) { teardownPaint();setSendStatus(\"智能对象保留原件，请使用替换内容或解除保护后落笔\");return; }\n    if (!layer) {\n      teardownPaint();\n      if (tool === \"text\") { $(\"text-bar\").hidden = false; $(\"tb-font-state\").textContent = \"无可落笔图层\"; }\n      else {\n        $(\"paint-bar\").hidden = false;\n        $(\"pb-title\").textContent = `${PAINT_LABELS[tool]} · 无可落笔图层`;\n        $(\"pb-layer\").textContent = \"—\";\n      }\n      setSendStatus(\"当前标签页没有可落笔的图层：先新建一个图层，或选中一个可见且未锁定的图层\");\n      return;\n    }\n    const cur = paint.session;\n    if (cur && cur.index === layer.index && layerNodes.has(layer.index)) {\n      rebindPaintNode();\n      renderPaintView();\n      if (tool === \"text\") { $(\"text-bar\").hidden = false; syncTextInputs(); }\n      else updatePaintBar();\n      return;\n    }\n    if (cur) teardownPaint();\n    const epoch=++paintEpoch;\n    const w = layer.width || Math.round(canvasSize.w) || 512;\n    const h = layer.height || Math.round(canvasSize.h) || 512;\n    const base = makeCanvas(w, h), stroke = makeCanvas(w, h), view = makeCanvas(w, h);\n    const isVec = layer.format === \"svg\";\n    if (isVec) {\n      const m = vecModelFor(layer);\n      m.w = base.width;\n      m.h = base.height;\n      drawVectorModel(base.getContext(\"2d\"), m);\n    } else if (layer.src) {\n      try {\n        const node=layerNodes.get(layer.index);\n        const img=node?.maskSource||await loadImage(layer.src);\n        if(layer!==findLayer(layer.index)||paintTargetLayer()?.index!==layer.index)return;\n        base.getContext(\"2d\").drawImage(img,0,0,base.width,base.height);\n      } catch {setSendStatus(\"图层像素还未加载，请稍后重试\");return;}\n    }\n    let clean=cleanSources.get(layer)||null;\n    if(!isVec&&!clean&&layer.effects?.brushBase){\n      setSendStatus(\"正在读取笔迹下的底图…\");\n      const img=await loadImage(\"data:image/png;base64,\"+await readBrushBase(layer.index,layer.effects.brushBase.asset));\n      clean=makeCanvas(w,h);\n      clean.getContext(\"2d\").drawImage(img,0,0);\n      cleanSources.set(layer,clean);\n    }\n    if(epoch!==paintEpoch||maskTarget||!EDIT_TOOLS.includes(tool))return;\n    if(layer!==findLayer(layer.index))return preparePaint();\n    paint.session = {\n      clean,cleanDirty:!!clean&&!layer.effects?.brushBase,\n      index: layer.index, name: layer.name, vector: isVec,\n      w: base.width, h: base.height,\n      base, stroke, view, node: null,\n      drawing: null, touched: false, committed: false,\n      curOp: \"union\", curAlpha: 1, curBlur: 0,\n      strokeColor: paint.fg, brushSize: paint.brush.size,\n      brushAlpha: Math.max(0.05, paint.brush.alpha / 100),\n    };\n    rebindPaintNode();\n    // 新会话的 view 还是空白画布；必须先把 base（含已有矢量图形）合成过去，\n    // 否则重新选中图层再进入图形工具时，节点会显示空白，看起来像图形全丢了。\n    renderPaintView();\n    if (tool === \"text\") { $(\"text-bar\").hidden = false; syncTextInputs(); }\n    else updatePaintBar();\n    setSendStatus(tool === \"text\"\n      ? `${isVec ? \"矢量文字\" : \"文字\"}落笔目标：图层「${layer.name}」${base.width}×${base.height}${layerTransformNote(layer)}`\n      : `落笔目标：图层「${layer.name}」${base.width}×${base.height}${isVec ? \"（矢量 SVG：几何存成元素，Ctrl+S 落 .svg）\" : \"\"}`);\n  }\n\n  /** 文字画在图层像素空间，图层被旋转/缩放时字会跟着变——提前说一声，免得以为是 bug。 */\n  function layerTransformNote(layer) {\n    const bits = [];\n    const rot = Number(layer?.rotation) || 0;\n    const sx = Number(layer?.scaleX) || 1, sy = Number(layer?.scaleY) || 1;\n    if (Math.abs(rot) > 0.01) bits.push(`旋转 ${Math.abs(rot % 1) > 0.01 ? rot.toFixed(1) : Math.round(rot)}°`);\n    if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) bits.push(`缩放 ${Math.round(sx * 100)}%`);\n    return bits.length ? `（该图层已${bits.join(\"、\")}，文字会跟着图层一起变）` : \"\";\n  }\n\n  /**\n   * 让画布节点直接显示本地 canvas。\n   * 落笔期间必须关掉 Konva 滤镜缓存：缓存是「按需重算」的，每笔都 cache 一次太贵，\n   * 而且滤镜会把中间态算成上一帧的结果，看上去像没画上。\n   */\n  function rebindPaintNode() {\n    const s = paint.session;\n    if (!s) return;\n    const node = layerNodes.get(s.index);\n    if (!node) { s.node = null; return; }\n    node.filters([]);\n    node.clearCache();\n    const l=findLayer(s.index);\n    node.image(maskImage(l,s.view));\n    if(l?.effects||l?.adjustments) applyLayerVisual(node,l);\n    s.node = node;\n    node.getLayer()?.batchDraw();\n  }\n\n  function teardownPaint(leavingDocument=false) {\n    const s = paint.session;\n    // 切工具 / 切标签页前先把没落笔的文字写回，避免白打一遍字\n    if (s && text.items.length) bakeTexts({ reason: \"teardown\" });\n    $(\"text-bar\").hidden = true;\n    $(\"paint-bar\").hidden = true;\n    text.items = [];\n    text.sel = null;\n    text.drag = null;\n    text.group?.destroyChildren();\n    uiLayer?.batchDraw();\n    if (!s) return;\n    paint.session = null;\n    if(leavingDocument)return;\n    const layer = findLayer(s.index);\n    const node = layerNodes.get(s.index);\n    if (!layer || !node) return;\n    // 立即显示已提交的底图，避免异步解码旧图覆盖新画笔会话。\n    node.maskSource=layer.format===\"svg\"?vectorCanvasFor(layer):s.base;\n    node.image(maskImage(layer,node.maskSource));\n    applyLayerVisual(node,layer);\n    node.getLayer()?.batchDraw();\n  }\n\n  /**\n   * 把当前这一笔按布尔运算叠到目标画布上。\n   * 注意：绝不先 clear —— base 自己就是目标，清空后 drawImage(base) 拿到的是空画布，\n   * 会把图层已有像素整层抹掉（最容易写错、而且「看起来像正常」的那个 bug）。\n   */\n  function blendStroke(ctx, s) {\n    if (!s.touched) return;\n    ctx.save();\n    // 每笔独立建立裁剪路径，restore 后不在底图或预览上保留裁剪状态。\n    if((tool===\"brush\"||tool===\"eraser\")&&!s.vector&&selection?.closed&&s.node&&\n        (selection.layerIndex==null||selection.layerIndex===s.index)){\n      const inverse=s.node.getTransform().copy().invert();\n      ctx.beginPath();\n      selectionRing(selection).forEach(([x,y],i)=>{\n        const p=inverse.point({x,y});\n        if(i===0)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y);\n      });\n      ctx.closePath();ctx.clip(\"evenodd\");ctx.beginPath();\n    }\n    if(s.curOp===\"restore\"&&s.clean){\n      // 先减掉擦除范围内的原像素，再加回同等覆盖率的底图，保留半透明边缘。\n      const patch=s.patch??=makeCanvas(s.w,s.h),c=patch.getContext(\"2d\");\n      c.globalCompositeOperation=\"copy\";c.drawImage(s.clean,0,0);\n      c.globalCompositeOperation=\"destination-in\";c.drawImage(s.stroke,0,0);\n      ctx.globalCompositeOperation=\"destination-out\";ctx.drawImage(s.stroke,0,0);\n      ctx.globalCompositeOperation=\"lighter\";ctx.drawImage(patch,0,0);\n      ctx.restore();return;\n    }\n    ctx.globalAlpha = s.curAlpha;\n    ctx.globalCompositeOperation = BOOL_GCO[s.curOp] || \"source-over\";\n    if (s.curBlur > 0 && \"filter\" in ctx) ctx.filter = `blur(${s.curBlur.toFixed(2)}px)`;\n    ctx.drawImage(s.stroke, 0, 0);\n    ctx.restore();\n  }\n\n  /** 预览 = 底图 + 这一笔；view 是独立画布，清空是安全的。 */\n  function renderPaintView() {\n    const s = paint.session;\n    if (!s) return;\n    const ctx = s.view.getContext(\"2d\");\n    ctx.save();\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    ctx.clearRect(0, 0, s.w, s.h);\n    ctx.drawImage(s.base, 0, 0);\n    ctx.restore();\n    blendStroke(ctx, s);\n    const l=findLayer(s.index);\n    if(s.node && (l?.effects||l?.adjustments)){s.node.image(maskImage(l,s.view));applyLayerVisual(s.node,l);}\n    s.node?.getLayer()?.batchDraw();\n  }\n\n  function applyBitmapStroke(s,kind=tool){\n    if(kind===\"brush\"&&!s.clean){\n      s.clean=makeCanvas(s.w,s.h);\n      s.clean.getContext(\"2d\").drawImage(s.base,0,0);\n      s.cleanDirty=findLayer(s.index)?.mime===\"image/png\"?\"capture\":true;\n    }else if(s.clean&&kind!==\"brush\"&&s.curOp!==\"restore\"){\n      // 后续文字、图形、填充以及主动擦透明同样作用到底图，不会被还原笔迹操作覆盖。\n      blendStroke(s.clean.getContext(\"2d\"),s);\n      s.cleanDirty=true;\n    }\n    const layer=findLayer(s.index);\n    if(s.clean&&layer)cleanSources.set(layer,s.clean);\n    blendStroke(s.base.getContext(\"2d\"),s);\n  }\n  async function writePaintPixels(s,dataUrl){\n    const layer=findLayer(s.index);\n    const args={index:s.index,dataUrl};\n    if(s.clean)args.brushBase=s.cleanDirty===\"capture\"?\"capture\":s.cleanDirty?s.clean.toDataURL(\"image/png\"):\"keep\";\n    const serial=s.writeSerial=(s.writeSerial||0)+1;\n    const r=await callTool(\"write_layer_pixels\",args);\n    const ref=r.structuredContent?.painted?.brushBase;\n    if(ref&&serial===s.writeSerial&&layer===findLayer(s.index)){\n      (layer.effects??={}).brushBase=ref;\n      s.cleanDirty=false;\n    }\n    return r;\n  }\n\n  async function commitPaint() {\n    const s = paint.session;\n    if (!s) return null;\n    if (s.vector) return commitVectorPaint();\n    const erasing=tool===\"eraser\";\n    if (s.touched) {\n      // 真正的落笔：把 stroke 合成进 base（此时才不可逆）\n      applyBitmapStroke(s);\n      s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n      s.touched = false;\n      s.curAlpha = 1;\n      s.curBlur = 0;\n      s.committed = true;\n      renderPaintView();\n    }\n    const dataUrl = s.base.toDataURL(\"image/png\");\n    const layer = findLayer(s.index);\n    if (layer) layer.src = dataUrl;\n    if(s.node)s.node.maskSource=s.base;\n    if (standalone) {\n      setSendStatus(`已落笔到「${s.name}」（独立预览不写盘，导出时才算数）`);\n      return;\n    }\n    try {\n      const r = await writePaintPixels(s,dataUrl);\n      const done = r?.structuredContent?.painted||r?.painted;\n      setSendStatus(`${erasing?\"已擦除\":\"已落笔到\"}「${s.name}」（${done?.width}×${done?.height}，笔触栈深 ${done?.depth ?? \"?\"}）`);\n    } catch (e) {\n      setSendStatus(`落笔失败：${e.message}`);\n    }\n  }\n\n  /**\n   * 矢量落笔：不发像素，发整份 SVG（几何 + 内嵌模型）。\n   * 服务端把它当内存草稿存着——标签页出现 *，Ctrl+S 才变成磁盘上的 .svg。\n   */\n  async function commitVectorPaint() {\n    const s = paint.session;\n    if (!s) return null;\n    const layer = findLayer(s.index);\n    if (!layer) return null;\n    const model = vecModelFor(layer);\n    const svg = vectorSvgText(model);\n    layer.svg = svg;\n    layer.format = \"svg\";\n    layer.draft = true;\n    s.committed = true;\n    markUnsaved(s.index);\n    if (standalone) {\n      setSendStatus(`已落笔到「${s.name}」（独立预览不写盘：${model.elements.length} 个矢量图形）`);\n      return null;\n    }\n    try {\n      const r = await callTool(\"write_layer_svg\", { index: s.index, svg });\n      const done = r?.structuredContent?.svgPainted||r?.svgPainted;\n      setSendStatus(`已写入矢量层「${s.name}」：${model.elements.length} 个图形（${done?.width}×${done?.height}，内存草稿 · Ctrl+S 存成 .svg）`);\n      return r;\n    } catch (e) {\n      setSendStatus(`矢量落笔失败：${e.message}`);\n      return null;\n    }\n  }\n\n  /** 指针 → 图层本地像素坐标（图层可能被旋转/缩放，必须用节点逆变换，不能只减偏移）。 */\n  function paintLocalPoint() {\n    const s = paint.session;\n    if (!s || !stage) return null;\n    const abs = stage.getPointerPosition();\n    if (!abs) return null;\n    if (!s.node) return toLocal(abs);\n    const p = s.node.getAbsoluteTransform().copy().invert().point(abs);\n    return [p.x, p.y];\n  }\n\n  function stampBrush(p, prev) {\n    const s = paint.session;\n    const ctx = s.stroke.getContext(\"2d\");\n    const size = Math.max(1, s.brushSize);\n    ctx.save();\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    ctx.lineCap = \"round\";\n    ctx.lineJoin = \"round\";\n    ctx.strokeStyle = ctx.fillStyle = tool===\"eraser\"?\"#000\":s.strokeColor;\n    if (prev) {\n      ctx.lineWidth = size;\n      ctx.beginPath();\n      ctx.moveTo(prev[0], prev[1]);\n      ctx.lineTo(p[0], p[1]);\n      ctx.stroke();\n    } else {\n      ctx.beginPath();\n      ctx.arc(p[0], p[1], size / 2, 0, Math.PI * 2);\n      ctx.fill();\n    }\n    ctx.restore();\n    s.touched = true;\n  }\n\n  /** Shift 约束：矩形→正方形，椭圆→正圆，三角形→正方形外框，直线→45° 吸附。 */\n  function shapeDragPoints(a, b, kind, shift) {\n    let x2 = b[0], y2 = b[1];\n    if (shift) {\n      if (kind === \"rect\" || kind === \"ellipse\" || kind === \"triangle\") {\n        const side = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));\n        x2 = a[0] + (b[0] >= a[0] ? side : -side);\n        y2 = a[1] + (b[1] >= a[1] ? side : -side);\n      } else if (kind === \"line\") {\n        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);\n        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);\n        x2 = a[0] + Math.cos(ang) * len; y2 = a[1] + Math.sin(ang) * len;\n      }\n    }\n    return [x2, y2];\n  }\n\n  function trianglePts(x, y, w, h) {\n    return [[round1(x + w / 2), round1(y)], [round1(x + w), round1(y + h)], [round1(x), round1(y + h)]];\n  }\n\n  function drawShape(a, b) {\n    const s = paint.session;\n    const ctx = s.stroke.getContext(\"2d\");\n    ctx.clearRect(0, 0, s.w, s.h);\n    const cfg = paint.shape;\n    const [ex, ey] = shapeDragPoints(a, b, cfg.kind, !!paint.shift);\n    const x = Math.min(a[0], ex), y = Math.min(a[1], ey);\n    const w = Math.abs(ex - a[0]), h = Math.abs(ey - a[1]);\n    ctx.save();\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    ctx.beginPath();\n    if (cfg.kind === \"rect\") ctx.rect(x, y, Math.max(w, 0.5), Math.max(h, 0.5));\n    else if (cfg.kind === \"ellipse\") ctx.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);\n    else if (cfg.kind === \"triangle\") {\n      const pts = trianglePts(x, y, w, h);\n      ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); ctx.lineTo(pts[2][0], pts[2][1]); ctx.closePath();\n    } else { ctx.moveTo(a[0], a[1]); ctx.lineTo(ex, ey); }\n    if (cfg.kind === \"line\") {\n      ctx.lineCap = \"round\";\n      ctx.lineWidth = Math.max(1, cfg.width || 2);\n      ctx.strokeStyle = paint.fg;\n      ctx.stroke();\n    } else {\n      if (cfg.fill) { ctx.fillStyle = paint.fg; ctx.fill(); }\n      if (cfg.stroke && cfg.width > 0) { ctx.lineWidth = cfg.width; ctx.strokeStyle = paint.bg; ctx.stroke(); }\n    }\n    ctx.restore();\n    s.touched = w > 1 || h > 1;\n  }\n\n  /** 多边形逐点点击：点回起点（或 >=3 点后双击 / Enter）闭合落笔。 */\n  function addPolygonVertex() {\n    const s = paint.session;\n    const p = paintLocalPoint();\n    if (!s || !p) return;\n    paint.polyPts = paint.polyPts || [];\n    if (paint.polyPts.length >= 3 && Math.hypot(p[0] - paint.polyPts[0][0], p[1] - paint.polyPts[0][1]) <= 10) { finishPolygon(); return; }\n    paint.polyPts.push([round1(p[0]), round1(p[1])]);\n    drawPolygonPreview(p);\n    renderPaintView();\n    setSendStatus(`多边形第 ${paint.polyPts.length} 个点 · 点回起点 / 双击 / Enter 闭合 · Esc 取消`);\n  }\n\n  function finishPolygon() {\n    const pts = paint.polyPts || [];\n    if (pts.length < 3) { setSendStatus(\"多边形至少要 3 个顶点\"); return; }\n    const s = paint.session;\n    const layer = findLayer(s?.index);\n    const model = layer ? vecModelFor(layer) : null;\n    if (!model) { setSendStatus(\"没有可落的矢量图层\"); return; }\n    const cfg = paint.shape;\n    const fill = cfg.fill ? paint.fg : null, stroke = cfg.stroke && cfg.width > 0 ? paint.bg : null;\n    pushVectorElement(model, { t: \"polygon\", pts: pts.map((p) => [...p]), fill, stroke, sw: cfg.width, alpha: 1 });\n    paint.polyPts = [];\n    s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n    s.touched = false;\n    rerenderVectorSession();\n    commitPaint().catch(() => {});\n    setSendStatus(`已落多边形（${pts.length} 点）`);\n  }\n\n  /** 多边形：逐点点击，预览已落点与跟随鼠标的最后一段。 */\n  function drawPolygonPreview(cursor) {\n    const s = paint.session;\n    if (!s) return;\n    const ctx = s.stroke.getContext(\"2d\");\n    ctx.clearRect(0, 0, s.w, s.h);\n    const pts = paint.polyPts || [];\n    if (!pts.length) { s.touched = false; return; }\n    ctx.save();\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    ctx.beginPath();\n    ctx.moveTo(pts[0][0], pts[0][1]);\n    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);\n    if (cursor) ctx.lineTo(cursor[0], cursor[1]);\n    ctx.strokeStyle = paint.bg || paint.fg;\n    ctx.lineWidth = Math.max(1, paint.shape.width || 2);\n    ctx.lineJoin = \"round\";\n    ctx.stroke();\n    for (const p of pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 3, 0, Math.PI * 2); ctx.fillStyle = paint.fg; ctx.fill(); }\n    if (pts.length >= 3) {\n      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], 6, 0, Math.PI * 2);\n      ctx.strokeStyle = \"#ffc94d\"; ctx.lineWidth = 2; ctx.stroke();\n    }\n    ctx.restore();\n    s.touched = pts.length >= 3;\n  }\n\n\n  function drawGradient(a, b) {\n    const s = paint.session;\n    const ctx = s.stroke.getContext(\"2d\");\n    ctx.clearRect(0, 0, s.w, s.h);\n    const cfg = paint.gradient;\n    ctx.save();\n    // 选中图形时预览也只落在图形范围内，和松手后的结果一致\n    const hit = s.vector ? vecSelectedTarget() : null;\n    if (hit && fillable(hit.el)) {\n      const box = vecElBBox(hit.el);\n      if (box) { ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip(); }\n    }\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.globalAlpha = 1;\n    let grad;\n    if (cfg.kind === \"radial\") {\n      const r = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));\n      grad = ctx.createRadialGradient(a[0], a[1], 0, a[0], a[1], r);\n    } else {\n      grad = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);\n    }\n    grad.addColorStop(0, paint.fg);\n    grad.addColorStop(1, cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg);\n    ctx.fillStyle = grad;\n    ctx.fillRect(0, 0, s.w, s.h);\n    ctx.restore();\n    s.touched = Math.hypot(b[0] - a[0], b[1] - a[1]) > 1;\n    s.curOp = cfg.atop ? \"atop\" : \"union\";\n  }\n\n  /** 扫描线种子填充：只返回区域掩码，颜色在合成阶段由 stroke 图层提供，便于复用布尔运算。 */\n  function floodMask(data, W, H, sx, sy, tolerance) {\n    const tol = Math.max(0, Math.min(100, tolerance)) / 100 * 510;\n    const at = (x, y) => (y * W + x) * 4;\n    const si = at(sx, sy);\n    const sr = data[si], sg = data[si + 1], sb = data[si + 2], sa = data[si + 3];\n    const near = (i) => Math.abs(data[i] - sr) + Math.abs(data[i + 1] - sg) + Math.abs(data[i + 2] - sb) + Math.abs(data[i + 3] - sa) <= tol;\n    const mask = new Uint8Array(W * H);\n    if (!near(si)) return mask;\n    const stack = [[sx, sy]];\n    while (stack.length) {\n      const [x0, y] = stack.pop();\n      const row = y * W;\n      let xl = x0;\n      while (xl >= 0 && !mask[row + xl] && near((row + xl) * 4)) xl--;\n      xl++;\n      let xr = x0;\n      while (xr < W && !mask[row + xr] && near((row + xr) * 4)) xr++;\n      xr--;\n      if (xl > xr) continue;\n      for (let x = xl; x <= xr; x++) mask[row + x] = 1;\n      for (const ny of [y - 1, y + 1]) {\n        if (ny < 0 || ny >= H) continue;\n        const nrow = ny * W;\n        let inSpan = false;\n        for (let x = xl; x <= xr; x++) {\n          const ok = !mask[nrow + x] && near((nrow + x) * 4);\n          if (ok && !inSpan) { stack.push([x, ny]); inSpan = true; }\n          else if (!ok) inSpan = false;\n        }\n      }\n    }\n    return mask;\n  }\n\n  function doFill(p) {\n    const s = paint.session;\n    const x = Math.round(p[0]), y = Math.round(p[1]);\n    if (x < 0 || y < 0 || x >= s.w || y >= s.h) { setSendStatus(\"点在图层外面了\"); return false; }\n    const baseCtx = s.base.getContext(\"2d\");\n    const img = baseCtx.getImageData(0, 0, s.w, s.h);\n    let mask;\n    if (paint.fill.contiguous) {\n      mask = floodMask(img.data, s.w, s.h, x, y, paint.fill.tol);\n    } else {\n      mask = new Uint8Array(s.w * s.h);\n      const tol = Math.max(0, Math.min(100, paint.fill.tol)) / 100 * 510;\n      const si = (y * s.w + x) * 4;\n      for (let i = 0; i < mask.length; i++) {\n        const o = i * 4;\n        const d = Math.abs(img.data[o] - img.data[si]) + Math.abs(img.data[o + 1] - img.data[si + 1])\n          + Math.abs(img.data[o + 2] - img.data[si + 2]) + Math.abs(img.data[o + 3] - img.data[si + 3]);\n        if (d <= tol) mask[i] = 1;\n      }\n    }\n    let count = 0;\n    for (let i = 0; i < mask.length; i++) if (mask[i]) count++;\n    if (!count) { setSendStatus(\"容差内没有可填充的区域（试试调大容差）\"); return false; }\n    const paintImg = new ImageData(s.w, s.h);\n    const [r, g, b] = hexToRgbTuple(paint.fg);\n    for (let i = 0; i < mask.length; i++) {\n      if (!mask[i]) continue;\n      const o = i * 4;\n      paintImg.data[o] = r; paintImg.data[o + 1] = g; paintImg.data[o + 2] = b; paintImg.data[o + 3] = 255;\n    }\n    const strokeCtx = s.stroke.getContext(\"2d\");\n    strokeCtx.clearRect(0, 0, s.w, s.h);\n    strokeCtx.putImageData(paintImg, 0, 0);\n    s.touched = true;\n    s.curOp = paint.boolOp;\n    s.curAlpha = 1;\n    s.curBlur = 0;\n    setSendStatus(`填充 ${count} 个像素（${BOOL_LABELS[paint.boolOp] || paint.boolOp}）`);\n    commitPaint().catch(() => {});\n    return true;\n  }\n\n  let maskTarget=null,maskDrawing=null,maskSaving=false,hoverPoint=null;\n  function updateRing(){\n    const ring=$(\"brush-ring\"),host=$(\"stage-host\");\n    const active=(tool===\"brush\"||tool===\"eraser\") && !!hoverPoint && !!stage;\n    host.classList.toggle(\"round-brush\",active);\n    ring.hidden=!active;\n    if(!active)return;\n    const node=layerNodes.get(maskTarget?.index??paint.session?.index??selectedIndex);\n    const scale=node?.getAbsoluteScale()||stage.scale();\n    const size=maskDrawing?.size??(tool===\"eraser\"?paint.eraser.size:paint.brush.size);\n    Object.assign(ring.style,{left:hoverPoint.x+\"px\",top:hoverPoint.y+\"px\",\n      width:Math.max(3,size*Math.abs(scale.x))+\"px\",height:Math.max(3,size*Math.abs(scale.y))+\"px\",\n      transform:\"translate(-50%,-50%) rotate(\"+(node?.getAbsoluteRotation()||0)+\"deg)\"});\n  }\n  $(\"stage-host\").addEventListener(\"mousemove\",e=>{\n    hoverPoint={x:e.clientX,y:e.clientY};\n    if(tool===\"brush\"||tool===\"eraser\")updateRing();\n  });\n  $(\"stage-host\").addEventListener(\"mouseleave\",()=>{hoverPoint=null;updateRing();});\n  $(\"mask-mode\").onchange=e=>{if(maskTarget)maskTarget.mode=e.target.value;};\n  $(\"mask-invert\").onclick=()=>studioRun(async()=>{\n    const target=maskTarget;\n    if(!target||maskDrawing||maskSaving)throw Error(\"请等待当前笔触保存\");\n    const {index,id}=target,fx=findLayer(index).effects;\n    const mask=id?fx?.adjustments?.find(a=>a.id===id)?.mask:fx?.mask;\n    const args=mask?{action:\"invertMask\"}:{action:\"mask\",color:\"black\"};\n    const r=await callTool(\"layer_effects\",{index,...(id?{id}:{}),...args});\n    if(maskTarget!==target)return;\n    applyState(r.structuredContent);\n    target.mode=mask?.invert?\"hide\":\"reveal\";\n    $(\"mask-mode\").value=target.mode;\n  });\n  $(\"mask-done\").onclick=()=>setTool(null);\n  function beginMask(){\n    if(maskSaving){setSendStatus(\"正在保存上一笔，请稍候\");return;}\n    const {index,mode,id}=maskTarget,l=findLayer(index),node=layerNodes.get(index);\n    if(!node||(!node.maskSource&&!l?.effects?.stackAdjustment)||!l||l.locked||!layerShown(l)){setSendStatus(\"请先解锁并显示目标图层\");return;}\n    if(id&&!l.effects?.adjustments?.find(a=>a.id===id)?.enabled){setSendStatus(\"请先启用本层调整\");return;}\n    maskDrawing={index,mode,id,buffers:{},size:paint.brush.size,points:[]};\n    moveMask();\n  }\n  function moveMask(){\n    const d=maskDrawing,node=layerNodes.get(d.index);\n    const p=vecLocalOf(node,stage.getPointerPosition())?.map(round1);\n    if(!p)return;\n    const last=d.points.at(-1);\n    if(last && Math.hypot(p[0]-last[0],p[1]-last[1])<0.5)return;\n    if(d.points.length>=8192){finishMask();return;}\n    d.points.push(p);\n    if(d.frame)return;\n    d.frame=requestAnimationFrame(()=>{\n      d.frame=null;\n      if(maskDrawing!==d || layerNodes.get(d.index)!==node)return;\n      const l=findLayer(d.index),owner=d.id?l.effects.adjustments.find(a=>a.id===d.id):l.effects;\n      const mask=owner?.mask||{};\n      const mode=mask.invert?(d.mode===\"hide\"?\"reveal\":\"hide\"):d.mode;\n      const preview={...mask,enabled:true,strokes:[...(mask.strokes||[]),{...d,mode}]};\n      if(l.effects?.stackAdjustment){\n        node.toneMask=preview;\n      }else if(d.id){\n        const adjustments=l.effects.adjustments.map(a=>a.id===d.id?{...a,mask:preview}:a);\n        applyLayerVisual(node,{...l,effects:{...l.effects,adjustments}});\n      }else{\n        node.updateCut?.(preview);\n        node.image(maskImage({...l,effects:{mask:preview}},node.maskSource,d.buffers));\n        applyLayerVisual(node,l);\n      }\n      node.getLayer()?.batchDraw();\n    });\n  }\n  async function finishMask(){\n    const d=maskDrawing,doc=activeDocId,hash=sessionHash;\n    maskDrawing=null;\n    if(!d?.points.length)return;\n    maskSaving=true;\n    try{\n      const r=await callTool(\"layer_effects\",{action:\"paintMask\",...(d.id?{id:d.id}:{}),index:d.index,mode:d.mode,size:d.size,points:d.points});\n      if(doc===activeDocId && hash===sessionHash){\n        applyState(r.structuredContent);\n        setSendStatus(\"已保存蒙版笔触\");\n      }\n    }catch(e){renderLayers();setSendStatus(\"蒙版未保存：\"+e.message);}\n    finally{maskSaving=false;}\n  }\n\n  const fillable=el=>[\"rect\",\"ellipse\",\"polygon\",\"gradient\"].includes(el.t);\n  function setSolidFill(el,color){\n    if(el.t===\"gradient\"){\n      el.t=\"rect\";\n      for(const k of [\"from\",\"to\",\"kind\",\"x1\",\"y1\",\"x2\",\"y2\",\"r\"])delete el[k];\n    }\n    delete el.grad;\n    el.fill=color;\n  }\n  function fillVectorAt(layer,p){\n    const model=vecModelFor(layer), hit=vecSelectedTarget();\n    if(hit && (hit.layer!==layer || !fillable(hit.el))){\n      setSendStatus(\"请选中当前层的矩形、椭圆或多边形，或取消选择后点击空白处填充底色\");\n      return;\n    }\n    // 点击无填充图形的内部也能上色，孔洞仍使用偶奇规则。\n    const el=hit?.el || model.elements.findLast(e=>fillable(e)&&e.alpha!==0&&vecHitElement({...e,fill:paint.fg},...p));\n    if(el)setSolidFill(el,paint.fg);\n    else model.elements.unshift({id:nextVecId(model),t:\"rect\",x:0,y:0,w:model.w,h:model.h,fill:paint.fg,alpha:1,tx:0,ty:0});\n    rerenderVectorSession();\n    drawVecSelection();\n    updateVecInfo();\n    commitPaint().catch(e=>setSendStatus(\"填充失败：\"+e.message));\n  }\n\n  function startStroke() {\n    const s = paint.session;\n    if (!s) { setSendStatus(\"图层还没准备好，稍等一下再落笔\"); return; }\n    if(tool===\"eraser\"){\n      const target=paintTargetLayer();\n      if(!target||target.index!==s.index||!s.node?.visible()||target.effects?.original||target.effects?.stackAdjustment){\n        setSendStatus(\"请先选择可见且未锁定的内容图层\");return;\n      }\n    }\n    const p = paintLocalPoint();\n    if (!p) return;\n    if(s.vector && (tool===\"fill\"||tool===\"gradient\") && vecSelectedElements().length>1){\n      setSendStatus(\"请先取消编组并选择一个对象，再编辑填充\");return;\n    }\n    if (s.vector && tool === \"fill\") {\n      s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n      s.touched = false;\n      const layer=findLayer(s.index);\n      if(!layer || layer.locked || !layerShown(layer) || layer.effects?.original)return;\n      if(!vecSel && (p[0]<0 || p[1]<0 || p[0]>=s.w || p[1]>=s.h))return;\n      fillVectorAt(layer,p);\n      return;\n    }\n    if (s.vector && tool !== \"gradient\" && tool!==\"eraser\" && paint.boolOp !== \"union\") {\n      setSendStatus(`矢量层只支持「合并」：${BOOL_LABELS[paint.boolOp]} 要作用在像素上，先把这一层转位图`);\n      return;\n    }\n    s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n    s.touched = false;\n    s.committed = false;\n    if(tool===\"eraser\"&&!s.vector&&paint.eraser.mode===\"brush\"&&!s.clean){\n      setSendStatus(\"此层没有可还原的画笔记录。要擦除位图本身，请选择「擦至透明」。\");return;\n    }\n    s.curOp = tool===\"eraser\" ? (s.vector||paint.eraser.mode===\"brush\"?\"restore\":\"subtract\") : paint.boolOp;\n    s.curAlpha = tool === \"brush\" ? Math.max(0.05, paint.brush.alpha / 100) : 1;\n    s.curBlur = tool === \"brush\" && paint.brush.hardness < 100\n      ? Math.max(0.4, (1 - paint.brush.hardness / 100) * paint.brush.size * 0.3)\n      : 0;\n    // 落笔期间改颜色/改粗细不该影响这一笔：开头就把参数记住（矢量元素直接引用这份快照）\n    s.strokeColor = paint.fg;\n    s.brushSize = tool===\"eraser\"?paint.eraser.size:paint.brush.size;\n    s.brushAlpha = s.curAlpha;\n    if (tool === \"fill\") { doFill(p); return; }\n    s.drawing = { start: p, last: p, end: p, pts: [p] };\n    if(tool===\"eraser\"&&s.vector){extendVectorEraser(s,p);return;}\n    if (tool === \"brush\"||tool===\"eraser\") stampBrush(p, null);\n    renderPaintView();\n  }\n\n  function moveStroke() {\n    const s = paint.session;\n    if (!s || !s.drawing) return;\n    const p = paintLocalPoint();\n    if (!p) return;\n    s.drawing.end = p;\n    if(tool===\"eraser\"&&s.vector){extendVectorEraser(s,p);return;}\n    if (tool === \"brush\"||tool===\"eraser\") {\n      stampBrush(p, s.drawing.last);\n      const last = s.drawing.pts[s.drawing.pts.length - 1];\n      // 1px 内不记点：SVG 路径点少一半，画出来没区别\n      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1) s.drawing.pts.push(p);\n      s.drawing.last = p;\n      renderPaintView();\n      return;\n    }\n    if (tool === \"shape\") { drawShape(s.drawing.start, p); renderPaintView(); return; }\n    if (tool === \"gradient\") { drawGradient(s.drawing.start, p); renderPaintView(); return; }\n  }\n\n  /** 把刚画完的这一笔转成矢量元素（矢量层专用）。 */\n  function commitVectorStroke(d) {\n    const s = paint.session;\n    const layer = findLayer(s.index);\n    if (!layer) return;\n    const model = vecModelFor(layer);\n    if (tool === \"brush\") {\n      if (!d.pts.length) return;\n      pushVectorElement(model, {\n        t: \"path\", pts: d.pts.map((p) => [round1(p[0]), round1(p[1])]),\n        stroke: s.strokeColor, width: s.brushSize, alpha: s.brushAlpha,\n      });\n    } else if (tool === \"shape\") {\n      const el = shapeElement(d.start, d.end);\n      if (!el) return;\n      pushVectorElement(model, el);\n    } else if (tool === \"gradient\") {\n      const hit = vecSelectedTarget();\n      if (hit && fillable(hit.el)) {\n        if(hit.el.t===\"gradient\")setSolidFill(hit.el,paint.fg);\n        // 选中图形：渐变作用于这个图形的填充，而不是新建一整层渐变\n        const cfg = paint.gradient;\n        hit.el.grad = {\n          kind: cfg.kind === \"radial\" ? \"radial\" : \"linear\",\n          x1: round1(d.start[0]), y1: round1(d.start[1]),\n          x2: round1(d.end[0]), y2: round1(d.end[1]),\n          r: round1(Math.max(1, Math.hypot(d.end[0] - d.start[0], d.end[1] - d.start[1]))),\n          from: paint.fg,\n          to: cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg,\n        };\n        delete hit.el.fill;\n        drawVecSelection();\n        updateVecInfo();\n      } else {\n        pushVectorElement(model, gradientElement(d.start, d.end));\n      }\n    } else {\n      return;\n    }\n    s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n    s.touched = false;\n    rerenderVectorSession();\n    commitPaint().catch(() => {});\n  }\n\n  function shapeElement(a, b) {\n    const cfg = paint.shape;\n    const [ex, ey] = shapeDragPoints(a, b, cfg.kind, !!paint.shift);\n    const x = Math.min(a[0], ex), y = Math.min(a[1], ey);\n    const w = Math.abs(ex - a[0]), h = Math.abs(ey - a[1]);\n    const fill = cfg.fill ? paint.fg : null;\n    const stroke = cfg.stroke && cfg.width > 0 ? paint.bg : null;\n    if (cfg.kind === \"line\") {\n      if (Math.hypot(ex - a[0], ey - a[1]) < 1) return null;\n      return { t: \"line\", x1: round1(a[0]), y1: round1(a[1]), x2: round1(ex), y2: round1(ey), stroke: paint.fg, sw: Math.max(1, cfg.width || 2), alpha: 1 };\n    }\n    if (w < 1 && h < 1) return null;\n    if (cfg.kind === \"ellipse\") return { t: \"ellipse\", cx: round1(x + w / 2), cy: round1(y + h / 2), rx: round1(Math.max(0.5, w / 2)), ry: round1(Math.max(0.5, h / 2)), fill, stroke, sw: cfg.width, alpha: 1 };\n    if (cfg.kind === \"triangle\") return { t: \"polygon\", pts: trianglePts(x, y, w, h), fill, stroke, sw: cfg.width, alpha: 1 };\n    return { t: \"rect\", x: round1(x), y: round1(y), w: round1(Math.max(0.5, w)), h: round1(Math.max(0.5, h)), fill, stroke, sw: cfg.width, alpha: 1 };\n  }\n\n  function gradientElement(a, b) {\n    const s = paint.session;\n    const cfg = paint.gradient;\n    const el = {\n      t: \"gradient\", kind: cfg.kind === \"radial\" ? \"radial\" : \"linear\",\n      x: 0, y: 0, w: s.w, h: s.h,\n      x1: round1(a[0]), y1: round1(a[1]), x2: round1(b[0]), y2: round1(b[1]),\n      from: paint.fg, to: cfg.toAlpha ? hexToRgba(paint.fg, 0) : paint.bg, alpha: 1,\n    };\n    if (el.kind === \"radial\") el.r = round1(Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])));\n    return el;\n  }\n\n  function inkIntersects(pts,a,b,radius){\n    for(let i=0;i<pts.length;i++){\n      const p=pts[i],q=pts[i+1]||p;\n      if(distToSeg(...p,...a,...b)<=radius||distToSeg(...a,...p,...q)<=radius||\n         distToSeg(...b,...p,...q)<=radius||vecSegHit(a,b,p,q))return true;\n    }\n    return false;\n  }\n\n  function extendVectorEraser(s,p){\n    const d=s.drawing;\n    if(!d.ink){\n      const model=vecModelFor(findLayer(s.index));\n      d.ink=model.elements.filter(el=>el.t===\"path\"&&el.pts?.length).map(el=>{\n        const center=vecElementCenter(el),rad=-(el.rot||0)*Math.PI/180;\n        const cos=Math.cos(rad),sin=Math.sin(rad);\n        return {el,local:([x,y])=>{\n          const dx=x-(el.tx||0)-center.x,dy=y-(el.ty||0)-center.y;\n          return [round1(center.x+dx*cos-dy*sin),round1(center.y+dx*sin+dy*cos)];\n        }};\n      });\n      d.cuts=new Map();\n    }\n    for(const {el,local} of d.ink){\n      const a=local(d.last),b=local(p);\n      if(!inkIntersects(el.pts,a,b,(s.brushSize+(Number(el.width)||2))/2))continue;\n      let cuts=d.cuts.get(el);\n      if(!cuts){cuts=[];d.cuts.set(el,cuts);}\n      const last=cuts.at(-1)?.pts.at(-1);\n      if(!last||last[0]!==a[0]||last[1]!==a[1])cuts.push({size:s.brushSize,pts:[a]});\n      if(a[0]!==b[0]||a[1]!==b[1])cuts.at(-1).pts.push(b);\n      s.touched=true;\n    }\n    d.last=p;\n    if(!s.touched||d.frame)return;\n    d.frame=requestAnimationFrame(()=>{\n      d.frame=null;\n      if(paint.session!==s||s.drawing!==d)return;\n      const ctx=s.view.getContext(\"2d\"),layer=findLayer(s.index);\n      ctx.clearRect(0,0,s.w,s.h);\n      for(const el of vecModelFor(layer).elements){\n        const pending=d.cuts.get(el);\n        drawVectorElement(ctx,pending?{...el,cuts:[...(el.cuts||[]),...pending]}:el);\n      }\n      if(s.node){\n        s.node.image(maskImage(layer,s.view));applyLayerVisual(s.node,layer);\n        s.node.getLayer()?.batchDraw();\n      }\n    });\n  }\n  function finishVectorEraser(s,d){\n    if(d.frame)cancelAnimationFrame(d.frame);\n    for(const [el,cuts] of d.cuts)(el.cuts??=[]).push(...cuts);\n    s.touched=false;\n    rerenderVectorSession();\n    commitVectorPaint().catch(e=>setSendStatus(e.message));\n  }\n\n  function endStroke() {\n    const s = paint.session;\n    if (!s || !s.drawing) return;\n    const d = s.drawing;\n    s.drawing = null;\n    if (!s.touched) { renderPaintView(); if(tool===\"eraser\"&&s.vector)setSendStatus(\"未碰到画笔笔迹，其他 SVG 对象已保留\");return; }\n    if(s.vector&&tool===\"eraser\"){finishVectorEraser(s,d);return;}\n    if (s.vector) { commitVectorStroke(d); return; }\n    commitPaint().catch(() => {});\n  }\n\n  async function undoPaint() {\n    if (standalone) { setSendStatus(\"独立预览没有笔触栈；重新进入工具会从磁盘像素重建\"); return; }\n    try {\n      const r = await callTool(\"undo_layer_paint\", {});\n      const res = r?.structuredContent?.paintUndo||r?.paintUndo;\n      if (!res?.restored) { setSendStatus(\"没有可回退的笔触\"); return; }\n      setSendStatus(`已回退图层 index=${res.index} 的上一笔（剩余栈深 ${res.depth}）`);\n      // 先卸载旧笔迹会话，避免覆盖撤销后的图层。\n      teardownPaint();await refresh();\n      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === \"text\") enterText(); }\n    } catch (e) { setSendStatus(`回退失败：${e.message}`); }\n  }\n\n  // ---- 落笔工具条 ----\n  function updatePaintBar() {\n    const bar = $(\"paint-bar\");\n    const on = PAINT_TOOLS.includes(tool);\n    bar.classList.toggle(\"masking\",!!maskTarget);\n    bar.hidden = !on;\n    if (!on) return;\n    $(\"pb-title\").textContent = PAINT_LABELS[tool] || \"落笔\";\n    for (const group of bar.querySelectorAll(\".pb-group\")) {\n      const key = group.dataset.for;\n      group.hidden = maskTarget ? ![\"mask\",\"brush\"].includes(key) : !(key === tool || (key === \"boolean\" && tool !== \"gradient\" && tool!==\"eraser\"));\n    }\n    const s = paint.session;\n    $(\"pb-layer\").textContent = s ? `${s.name} · ${s.w}×${s.h}` : \"未选中图层\";\n    $(\"pb-undo\").disabled = !!standalone;\n    // SVG 按对象填色，不使用像素容差或位图布尔运算。\n    const vec = !!s?.vector;\n    $(\"pb-title\").textContent = `${PAINT_LABELS[tool] || \"落笔\"}${vec ? \" · 矢量\" : \"\"}`;\n    $(\"pb-raster\").hidden = !vec || tool===\"eraser\";\n    $(\"pb-eraser-mode\").hidden=vec;\n    if(tool===\"fill\"&&vec){\n      for(const group of bar.querySelectorAll('[data-for=\"fill\"],[data-for=\"boolean\"]'))group.hidden=true;\n      $(\"pb-title\").textContent=vecSel?\"填充所选图形\":\"点击图形填色 · 空白处添加底色\";\n    }\n    if(tool===\"eraser\"&&vec)$(\"pb-title\").textContent=\"橡皮擦 · 仅擦笔迹\";\n    if(tool===\"eraser\"&&!vec)$(\"pb-title\").textContent=\"橡皮擦 · 位图\";\n    if(maskTarget){\n      $(\"pb-title\").textContent=maskTarget.id?\"本层调整蒙版\":\"蒙版画笔\";\n      $(\"pb-layer\").textContent=findLayer(maskTarget.index).name;\n    }\n  }\n\n  function syncPaintInputs() {\n    $(\"pb-eraser-size\").value=String(paint.eraser.size);\n    $(\"pb-eraser-mode\").value=paint.eraser.mode;\n    $(\"pb-brush-size\").value = String(paint.brush.size);\n    $(\"pb-brush-hard\").value = String(paint.brush.hardness);\n    $(\"pb-brush-hard-v\").textContent = String(paint.brush.hardness);\n    $(\"pb-brush-alpha\").value = String(paint.brush.alpha);\n    $(\"pb-brush-alpha-v\").textContent = String(paint.brush.alpha);\n    $(\"pb-stroke-w\").value = String(paint.shape.width);\n    $(\"pb-fill-on\").setAttribute(\"aria-pressed\", String(paint.shape.fill));\n    $(\"pb-stroke-on\").setAttribute(\"aria-pressed\", String(paint.shape.stroke));\n    $(\"pb-tol\").value = String(paint.fill.tol);\n    $(\"pb-tol-v\").textContent = String(paint.fill.tol);\n    $(\"pb-contiguous\").checked = paint.fill.contiguous;\n    $(\"pb-grad-alpha\").checked = paint.gradient.toAlpha;\n    $(\"pb-grad-atop\").checked = paint.gradient.atop;\n    $(\"pb-bool\").value = paint.boolOp;\n    for (const b of document.querySelectorAll(\"[data-shape]\")) b.setAttribute(\"aria-pressed\", String(b.dataset.shape === paint.shape.kind));\n    for (const b of document.querySelectorAll(\"[data-grad]\")) b.setAttribute(\"aria-pressed\", String(b.dataset.grad === paint.gradient.kind));\n  }\n\n  // ================= 文字：字体库 + 可编辑文字框 =================\n  // 与画笔同一条落笔路径：先在本地 canvas 上排版渲染，落笔时整层 PNG 写回（write_layer_pixels），\n  // 服务端看到的始终是真实像素。字体分两层：\n  //   · 系统字体（免联网，跨平台保留字族名，缺字由系统回退）\n  //   · 开源字体（SIL OFL 1.1，可商用；按需从 CDN 取 woff2，失败自动回退系统字体并在工具条上提示）\n  const FONT_CDN = \"https://cdn.jsdelivr.net/npm/\";\n  const FONT_SAMPLE = \"Aa文字设计字体库0123\";\n  const FONT_LIBRARY = [\n    { id: \"sans\", label: \"系统黑体\", kind: \"system\", license: \"系统内置\", weights: [400, 700],\n      family: '-apple-system,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",\"Noto Sans CJK SC\",\"Source Han Sans SC\",\"WenQuanYi Micro Hei\",sans-serif' },\n    { id: \"serif\", label: \"系统宋体\", kind: \"system\", license: \"系统内置\", weights: [400, 700],\n      family: '\"Songti SC\",\"STSong\",\"SimSun\",\"Noto Serif CJK SC\",\"Source Han Serif SC\",Georgia,serif' },\n    { id: \"kai\", label: \"系统楷体\", kind: \"system\", license: \"系统内置\", weights: [400],\n      family: '\"Kaiti SC\",\"STKaiti\",\"KaiTi\",\"AR PL UKai CN\",\"Noto Serif CJK SC\",serif' },\n    { id: \"yuanti\", label: \"系统圆体\", kind: \"system\", license: \"系统内置\", weights: [400],\n      family: '\"Yuanti SC\",\"YouYuan\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif' },\n    { id: \"mono\", label: \"系统等宽\", kind: \"system\", license: \"系统内置\", weights: [400, 700],\n      family: 'ui-monospace,Menlo,Consolas,\"DejaVu Sans Mono\",\"Noto Sans Mono CJK SC\",monospace' },\n    { id: \"noto-sans-sc\", label: \"思源黑体 Noto Sans SC\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/noto-sans-sc@5\", family: '\"Noto Sans SC\"', weights: [400, 700] },\n    { id: \"noto-serif-sc\", label: \"思源宋体 Noto Serif SC\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/noto-serif-sc@5\", family: '\"Noto Serif SC\"', weights: [400, 700] },\n    { id: \"lxgw-wenkai\", label: \"霞鹜文楷 LXGW WenKai\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"lxgw-wenkai-webfont@1.7.0\", family: '\"LXGW WenKai\"', weights: [400, 700],\n      css: [\"lxgwwenkai-regular.css\", \"lxgwwenkai-bold.css\"] },\n    { id: \"zcool-kuaile\", label: \"站酷快乐体 ZCOOL KuaiLe\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/zcool-kuaile@5\", family: '\"ZCOOL KuaiLe\"', weights: [400] },\n    { id: \"zcool-xiaowei\", label: \"站酷小薇 ZCOOL XiaoWei\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/zcool-xiaowei@5\", family: '\"ZCOOL XiaoWei\"', weights: [400] },\n    { id: \"ma-shan-zheng\", label: \"马善政毛笔楷书\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/ma-shan-zheng@5\", family: '\"Ma Shan Zheng\"', weights: [400] },\n    { id: \"inter\", label: \"Inter（西文）\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/inter@5\", family: 'Inter,\"Noto Sans SC\"', weights: [400, 700] },\n    { id: \"jetbrains-mono\", label: \"JetBrains Mono（等宽）\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/jetbrains-mono@5\", family: '\"JetBrains Mono\",ui-monospace,monospace', weights: [400, 700] },\n    { id: \"bebas-neue\", label: \"Bebas Neue（标题）\", kind: \"web\", license: \"SIL OFL 1.1\",\n      pkg: \"@fontsource/bebas-neue@5\", family: '\"Bebas Neue\",\"Noto Sans SC\",sans-serif', weights: [400] },\n  ];\n  const fontStatus = new Map();     // id -> loading | ready | failed\n  const fontCssReady = new Map();   // id -> Promise<boolean>\n  const text = { items: [], sel: null, drag: null, seq: 0, group: null };\n  const measureCtx = makeCanvas(8, 8).getContext(\"2d\");\n\n  const fontEntry = (id) => FONT_LIBRARY.find((f) => f.id === id) || FONT_LIBRARY[0];\n\n  function paintFontState(fontId) {\n    const el = $(\"tb-font-state\");\n    if (!el) return;\n    const entry = fontEntry(fontId);\n    const state = fontStatus.get(entry.id) || \"idle\";\n    if (entry.kind === \"system\") { el.textContent = \"系统字体 · 免联网\"; el.className = \"tb-state\"; }\n    else if (state === \"ready\") { el.textContent = `${entry.license} · 已加载`; el.className = \"tb-state ok\"; }\n    else if (state === \"loading\") { el.textContent = \"字体加载中…\"; el.className = \"tb-state\"; }\n    else if (state === \"failed\") { el.textContent = \"字体加载失败 · 回退系统字体\"; el.className = \"tb-state warn\"; }\n    else { el.textContent = `${entry.license} · 首次使用需联网`; el.className = \"tb-state\"; }\n    el.title = `${entry.label} · ${entry.license}`;\n  }\n\n  /** 注入字体 CSS（每个字族只注入一次），返回「CSS 是否真的加载成功」的 Promise。\n   *  必须先等 @font-face 注册好，document.fonts.load 才认得这个字族——否则会误判成加载失败。 */\n  function loadFontCss(entry) {\n    if (entry.kind !== \"web\") return Promise.resolve(true);\n    if (fontCssReady.has(entry.id)) return fontCssReady.get(entry.id);\n    const files = entry.css || [\"index.css\", ...(entry.weights.includes(700) ? [\"700.css\"] : [])];\n    const tasks = files.map((file) => new Promise((resolve) => {\n      const link = document.createElement(\"link\");\n      link.rel = \"stylesheet\";\n      link.href = `${FONT_CDN}${entry.pkg}/${file}`;\n      link.dataset.fontId = entry.id;\n      link.addEventListener(\"load\", () => resolve(true));\n      link.addEventListener(\"error\", () => resolve(false));\n      document.head.appendChild(link);\n      setTimeout(() => resolve(false), 8000);   // 网络挂住时别把界面卡死\n    }));\n    const ready = Promise.all(tasks).then((results) => results.some(Boolean));\n    fontCssReady.set(entry.id, ready);\n    return ready;\n  }\n\n  function withTimeout(promise, ms) {\n    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(\"timeout\")), ms))]);\n  }\n\n  /** 确保字体可用（首次会下载 woff2）。返回是否真的用上了这个字体。 */\n  async function ensureFont(entry, sample = FONT_SAMPLE) {\n    if (!entry || entry.kind === \"system\") return true;\n    if (fontStatus.get(entry.id) === \"ready\") return true;\n    fontStatus.set(entry.id, \"loading\");\n    if (activeTextProps().fontId === entry.id) paintFontState(entry.id);\n    const cssOk = await loadFontCss(entry);\n    let faces = 0;\n    if (cssOk) {\n      for (let attempt = 0; attempt < 2 && !faces; attempt++) {\n        for (const weight of entry.weights) {\n          try {\n            const loaded = await withTimeout(document.fonts.load(`${weight} 48px ${entry.family}`, sample), 6000);\n            faces += loaded?.length || 0;\n          } catch { /* 单个字重失败不致命：浏览器会合成，或整族回退 */ }\n        }\n        if (!faces) await new Promise((r) => setTimeout(r, 260));\n      }\n    }\n    const ok = faces > 0;\n    fontStatus.set(entry.id, ok ? \"ready\" : \"failed\");\n    if (activeTextProps().fontId === entry.id) { paintFontState(entry.id); drawTextPreview(); }\n    return ok;\n  }\n\n  let fontTimer = 0;\n  function scheduleFontLoad(props) {\n    const entry = fontEntry(props.fontId);\n    if (entry.kind === \"system\") return;\n    clearTimeout(fontTimer);\n    fontTimer = setTimeout(() => {\n      ensureFont(entry, `${FONT_SAMPLE}${props.text || \"\"}`.slice(0, 64)).catch(() => {});\n    }, 240);\n  }\n\n  // ---- 文字排版：内容按 \\n 分行，字间距逐字绘制，下划线/删除线按字号比例画线 ----\n  function textLines(p) { return String(p.text ?? \"\").replace(/\\r\\n?/g, \"\\n\").split(\"\\n\"); }\n\n  function textFontCss(p) {\n    const weight = Math.max(100, Math.min(900, Number(p.weight) || 400));\n    return `${p.italic ? \"italic \" : \"\"}${weight} ${Math.max(1, Number(p.size) || 12)}px ${fontEntry(p.fontId).family}`;\n  }\n\n  function textMetrics(ctx, item) {\n    const p = item.props;\n    const lines = textLines(p);\n    const letter = Number(p.letter) || 0;\n    ctx.save();\n    ctx.font = textFontCss(p);\n    const widths = lines.map((line) => {\n      let w = 0;\n      for (const ch of line) w += ctx.measureText(ch).width + letter;\n      return line.length ? Math.max(0, w - letter) : 0;\n    });\n    ctx.restore();\n    const size = Math.max(1, Number(p.size) || 12);\n    const lineH = size * Math.max(0.5, Math.min(4, Number(p.lineHeight) || 1.35));\n    // 空文字框也要看得见（1px 宽的框等于看不见）：按一个字的宽度给个占位\n    const empty = !lines.some((line) => line.length);\n    const w = empty ? Math.max(1, size * 1.1) : Math.max(1, ...widths);\n    return { lines, widths, w, h: Math.max(1, lineH * Math.max(1, lines.length)), lineH, size };\n  }\n\n  /**\n   * 把一段文字画进目标 ctx。\n   * 先画到离屏 canvas（描边/下划线/删除线都在里面），再整体 drawImage 一次：\n   * 这样阴影只作用一次（否则逐字描边+填充会让阴影像素叠两遍），透明度也不会被重复乘。\n   */\n  function paintTextBlock(ctx, item) {\n    const p = item.props;\n    const m = textMetrics(ctx, item);\n    const strokeW = Math.max(0, Number(p.strokeWidth) || 0);\n    const sh = p.shadow || {};\n    const shadowPad = sh.on ? Math.ceil((Number(sh.blur) || 0) + Math.abs(Number(sh.dx) || 0) + Math.abs(Number(sh.dy) || 0)) : 0;\n    const pad = Math.ceil(strokeW / 2) + shadowPad + 2;\n    const layer = makeCanvas(m.w + pad * 2, m.h + pad * 2);\n    const tc = layer.getContext(\"2d\");\n    tc.font = textFontCss(p);\n    tc.textBaseline = \"middle\";\n    tc.textAlign = \"left\";\n    // 颜色优先取元素里烘焙过的值：矢量层落盘后再读回来，颜色不能跟着当前前景色跑\n    tc.fillStyle = p.color || paint.fg;\n    tc.strokeStyle = p.strokeColor || paint.bg;\n    tc.lineWidth = strokeW;\n    tc.lineJoin = \"round\";\n    tc.miterLimit = 2;\n    const letter = Number(p.letter) || 0;\n    const rule = Math.max(1, Math.round(m.size * 0.055));\n    m.lines.forEach((line, i) => {\n      const lw = m.widths[i];\n      const x0 = pad + (p.align === \"center\" ? (m.w - lw) / 2 : p.align === \"right\" ? m.w - lw : 0);\n      const cy = pad + (i + 0.5) * m.lineH;\n      let x = x0;\n      for (const ch of line) {\n        if (strokeW > 0) tc.strokeText(ch, x, cy);\n        tc.fillText(ch, x, cy);\n        x += tc.measureText(ch).width + letter;\n      }\n      const baseline = cy + m.size * 0.32;\n      if (p.underline && lw > 0) tc.fillRect(x0, baseline + m.size * 0.1, lw, rule);\n      if (p.strike && lw > 0) tc.fillRect(x0, baseline - m.size * 0.26, lw, rule);\n    });\n    ctx.save();\n    ctx.globalAlpha = Math.max(0.02, Math.min(1, (Number(p.opacity) ?? 100) / 100));\n    ctx.globalCompositeOperation = \"source-over\";\n    ctx.translate(item.x + m.w / 2, item.y + m.h / 2);\n    if (Number(p.rotate)) ctx.rotate((Number(p.rotate) * Math.PI) / 180);\n    ctx.translate(-m.w / 2, -m.h / 2);\n    if (sh.on) {\n      ctx.shadowColor = p.shadowColor || paint.shadowColor;\n      ctx.shadowBlur = Math.max(0, Number(sh.blur) || 0);\n      ctx.shadowOffsetX = Number(sh.dx) || 0;\n      ctx.shadowOffsetY = Number(sh.dy) || 0;\n    }\n    ctx.drawImage(layer, -pad, -pad);\n    ctx.restore();\n    return m;\n  }\n\n  function drawTextPreview() {\n    const s = paint.session;\n    if (!s) return;\n    const ctx = s.stroke.getContext(\"2d\");\n    ctx.clearRect(0, 0, s.w, s.h);\n    let any = false;\n    for (const item of text.items) {\n      if (!String(item.props.text || \"\").trim()) continue;\n      paintTextBlock(ctx, item);\n      any = true;\n    }\n    s.touched = any;\n    s.curOp = paint.boolOp;\n    s.curAlpha = 1;\n    s.curBlur = 0;\n    renderPaintView();\n    drawTextFrame();\n  }\n\n  /** 文字框：选中显示实线 + 四角点，未选中显示虚线，便于同时摆几段字。\n   *  文字画在图层本地像素空间里（落笔画布就是这个空间），所以框也要带上图层自身的\n   *  位移/旋转/缩放，否则带变换的图层上「框」和「字」会分开。 */\n  function drawTextFrame() {\n    if (!uiLayer || !stage || stage.isDestroyed?.()) return;\n    if (!text.group) { text.group = new Konva.Group({ name: \"text-group\", listening: false }); uiLayer.add(text.group); }\n    if (!text.space) { text.space = new Konva.Group({ name: \"text-space\", listening: false }); text.group.add(text.space); }\n    text.space.destroyChildren();\n    if (tool !== \"text\") { uiLayer.batchDraw(); return; }\n    const node = paint.session?.node;\n    if (node) {\n      text.space.setAttrs({\n        x: node.x(), y: node.y(), offsetX: node.offsetX(), offsetY: node.offsetY(),\n        rotation: node.rotation(), scaleX: node.scaleX(), scaleY: node.scaleY(),\n      });\n    }\n    const s = (stage.scaleX() || 1) * Math.abs(node?.scaleX() || 1);\n    for (const item of text.items) {\n      const m = textMetrics(measureCtx, item);\n      const on = item.id === text.sel;\n      const g = new Konva.Group({ x: item.x + m.w / 2, y: item.y + m.h / 2, rotation: Number(item.props.rotate) || 0, listening: false });\n      g.add(new Konva.Rect({\n        x: -m.w / 2, y: -m.h / 2, width: m.w, height: m.h,\n        stroke: on ? \"#8daeff\" : \"#ffffff8c\", strokeWidth: (on ? 1.5 : 1) / s,\n        dash: on ? undefined : [4 / s, 3 / s], listening: false,\n      }));\n      if (on) {\n        for (const [hx, hy] of [[-m.w / 2, -m.h / 2], [m.w / 2, -m.h / 2], [m.w / 2, m.h / 2], [-m.w / 2, m.h / 2]]) {\n          g.add(new Konva.Rect({ x: hx - 3 / s, y: hy - 3 / s, width: 6 / s, height: 6 / s, fill: \"#8daeff\", listening: false }));\n        }\n      }\n      text.space.add(g);\n    }\n    uiLayer.batchDraw();\n  }\n\n  function activeTextProps() {\n    return text.items.find((i) => i.id === text.sel)?.props || paint.text;\n  }\n\n  function newTextItem(x, y, content = \"\") {\n    const props = JSON.parse(JSON.stringify(paint.text));\n    props.text = content;\n    return { id: `t${++text.seq}`, x, y, props };\n  }\n\n  function syncTextInputs() {\n    const p = activeTextProps();\n    const ae = document.activeElement;\n    // 正在输入的控件不回写（否则打一半就被格式化/夹断），其余一律跟着当前文字框走\n    const set = (el, v) => { if (el && el !== ae) el.value = v; };\n    set($(\"tb-text\"), p.text || \"\");\n    set($(\"tb-font\"), p.fontId);\n    set($(\"tb-size\"), String(p.size));\n    set($(\"tb-weight\"), String(p.weight));\n    set($(\"tb-letter\"), String(p.letter));\n    set($(\"tb-line\"), String(p.lineHeight));\n    set($(\"tb-stroke-w\"), String(p.strokeWidth));\n    set($(\"tb-opacity\"), String(p.opacity));\n    set($(\"tb-rotate\"), String(p.rotate));\n    set($(\"tb-shadow-blur\"), String(p.shadow?.blur ?? 10));\n    set($(\"tb-shadow-dx\"), String(p.shadow?.dx ?? 0));\n    set($(\"tb-shadow-dy\"), String(p.shadow?.dy ?? 6));\n    $(\"tb-bold\").setAttribute(\"aria-pressed\", String(Number(p.weight) >= 600));\n    $(\"tb-italic\").setAttribute(\"aria-pressed\", String(!!p.italic));\n    $(\"tb-underline\").setAttribute(\"aria-pressed\", String(!!p.underline));\n    $(\"tb-strike\").setAttribute(\"aria-pressed\", String(!!p.strike));\n    for (const b of document.querySelectorAll(\"[data-align]\")) b.setAttribute(\"aria-pressed\", String(b.dataset.align === p.align));\n    if ($(\"tb-opacity-v\")) $(\"tb-opacity-v\").textContent = String(p.opacity);\n    $(\"tb-shadow-on\").checked = !!p.shadow?.on;\n    if ($(\"tb-bool\").value !== paint.boolOp) $(\"tb-bool\").value = paint.boolOp;\n    $(\"tb-del\").disabled = !text.sel;\n    $(\"tb-undo\").disabled = !!standalone;\n    renderSwatches();\n    paintFontState(p.fontId);\n  }\n\n  /** 改属性：同时写进「默认样式」和当前文字框，下一段文字自然继承同样的样子。 */\n  function setTextProp(key, value) {\n    paint.text[key] = value;\n    const item = text.items.find((i) => i.id === text.sel);\n    if (item) item.props[key] = value;\n    if (key === \"fontId\") {\n      const entry = fontEntry(value);\n      ensureFont(entry).then((ok) => {\n        if (!ok) setSendStatus(`字体「${entry.label}」没加载成功（可能没联网），已回退系统字体`);\n        drawTextPreview();\n      }).catch(() => {});\n    }\n    drawTextPreview();\n    syncTextInputs();\n  }\n\n  function setTextShadow(patch) {\n    const target = text.items.find((i) => i.id === text.sel);\n    paint.text.shadow = { ...paint.text.shadow, ...patch };\n    if (target) target.props.shadow = { ...(target.props.shadow || {}), ...patch };\n    drawTextPreview();\n    syncTextInputs();\n  }\n\n  function selectTextItem(item, { focus = false } = {}) {\n    text.sel = item ? item.id : null;\n    syncTextInputs();\n    drawTextPreview();\n    if (focus) setTimeout(focusTextInput, 0);\n  }\n\n  function focusTextInput() {\n    const el = $(\"tb-text\");\n    if (!el) return;\n    el.focus();\n    el.setSelectionRange(el.value.length, el.value.length);\n  }\n\n  function newTextAt(x, y) {\n    // 点在画布外时收进边界内，否则字被 clip 掉、用户以为没生效\n    const s = paint.session;\n    const maxX = Math.max(0, (s?.w || 1) - 2), maxY = Math.max(0, (s?.h || 1) - 2);\n    x = Math.max(0, Math.min(x, maxX));\n    y = Math.max(0, Math.min(y, maxY));\n    // 当前选中的文字框还是空的：直接挪过去，避免点几下攒一堆看不见的空框\n    const cur = text.items.find((i) => i.id === text.sel);\n    if (cur && !String(cur.props.text || \"\").trim()) { cur.x = x; cur.y = y; selectTextItem(cur, { focus: true }); return cur; }\n    const item = newTextItem(x, y, \"\");\n    text.items.push(item);\n    selectTextItem(item, { focus: true });\n    setSendStatus(`文字框 #${text.items.length}（${Math.round(x)}, ${Math.round(y)}）：输入内容 · 拖动可移动 · Ctrl+Enter 落笔`);\n    return item;\n  }\n\n  /** 几何命中（Konva 命中图对动态叠加层不可靠，与裁剪框一致的做法）；带旋转时先反旋转。 */\n  function hitTextItem(local) {\n    for (let i = text.items.length - 1; i >= 0; i--) {\n      const item = text.items[i];\n      const m = textMetrics(measureCtx, item);\n      let x = local[0], y = local[1];\n      const rot = Number(item.props.rotate) || 0;\n      if (rot) {\n        const cx = item.x + m.w / 2, cy = item.y + m.h / 2, a = (-rot * Math.PI) / 180;\n        const dx = x - cx, dy = y - cy;\n        x = cx + dx * Math.cos(a) - dy * Math.sin(a);\n        y = cy + dx * Math.sin(a) + dy * Math.cos(a);\n      }\n      if (x >= item.x - 4 && x <= item.x + m.w + 4 && y >= item.y - 4 && y <= item.y + m.h + 4) return item;\n    }\n    return null;\n  }\n\n  function onTextDown(e, local) {\n    if (!paint.session) { setSendStatus(\"当前没有可落笔的图层：先新建图层，或选中一个可见且未锁定的图层\"); return; }\n    const hit = hitTextItem(local);\n    if (hit) {\n      selectTextItem(hit, { focus: true });\n      text.drag = { id: hit.id, start: local, origin: { x: hit.x, y: hit.y } };\n    } else {\n      newTextAt(local[0], local[1]);\n    }\n    if (e) e.cancelBubble = true;\n  }\n\n  function moveTextDrag() {\n    const s = paint.session;\n    if (!text.drag || !stage) return;\n    const now = paintLocalPoint();   // 图层本地坐标：与落笔画布同一空间\n    if (!now) return;\n    const item = text.items.find((i) => i.id === text.drag.id);\n    if (!item) return;\n    item.x = text.drag.origin.x + (now[0] - text.drag.start[0]);\n    item.y = text.drag.origin.y + (now[1] - text.drag.start[1]);\n    drawTextPreview();\n  }\n\n  function deleteTextItem() {\n    if (!text.sel) { setSendStatus(\"先点选一个文字框\"); return; }\n    text.items = text.items.filter((i) => i.id !== text.sel);\n    text.sel = text.items.at(-1)?.id || null;\n    syncTextInputs();\n    drawTextPreview();\n    setSendStatus(\"已删除文字框（还没落笔，图层像素没动）\");\n  }\n\n  /** 文字落笔：矢量层写成 <text> 元素（还能再编辑），位图层合成进像素整层写回。 */\n  async function bakeTexts(opts = {}) {\n    const s = paint.session;\n    if (!s || !text.items.length) return;\n    const drawn = text.items.filter((i) => String(i.props.text || \"\").trim());\n    if (!drawn.length) { text.items = []; text.sel = null; drawTextPreview(); syncTextInputs(); return; }\n    const count = drawn.length;\n    const chars = drawn.reduce((n, i) => n + String(i.props.text || \"\").replace(/\\s/g, \"\").length, 0);\n    const name = s.name;\n    if (s.vector) {\n      const model = vecModelFor(findLayer(s.index));\n      for (const item of drawn) {\n        pushVectorElement(model, {\n          t: \"text\", x: item.x, y: item.y,\n          props: { ...JSON.parse(JSON.stringify(item.props)), color: paint.fg, strokeColor: paint.bg, shadowColor: paint.shadowColor },\n        });\n      }\n      text.items = [];\n      text.sel = null;\n      s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n      s.touched = false;\n      rerenderVectorSession();\n      drawTextPreview();\n      syncTextInputs();\n      await commitPaint();\n      setSendStatus(`文字已写进矢量层「${name}」：${count} 段 ${chars} 字（仍是可编辑的 <text> 元素，Ctrl+S 存成 .svg）`);\n      return;\n    }\n    drawTextPreview();\n    if (s.touched) {\n      applyBitmapStroke(s,\"text\");\n      s.stroke.getContext(\"2d\").clearRect(0, 0, s.w, s.h);\n      s.touched = false;\n      s.committed = true;\n    }\n    const dataUrl = s.base.toDataURL(\"image/png\");\n    const layer = findLayer(s.index);\n    if (layer) layer.src = dataUrl;\n    if(s.node)s.node.maskSource=s.base;\n    text.items = [];\n    text.sel = null;\n    drawTextPreview();\n    syncTextInputs();\n    if (standalone) { setSendStatus(`已把 ${count} 段文字（${chars} 字）合成到「${name}」（独立预览不写盘）`); return; }\n    try {\n      const r = await writePaintPixels(s,dataUrl);\n      setSendStatus(`文字已落笔到「${name}」：${count} 段 ${chars} 字（${r?.painted?.width}×${r?.painted?.height}，笔触栈深 ${r?.painted?.depth ?? \"?\"}）`);\n    } catch (e) { setSendStatus(`文字落笔失败：${e.message}`); }\n  }\n\n  function enterText() {\n    $(\"text-bar\").hidden = false;\n    syncTextInputs();\n    if (!paint.session) return;   // 没有可落笔的图层时只显示面板，不建空气泡\n    if (!text.items.length) {\n      // 预置一个文字框：打开工具就能直接打字，点画布可换位置（坐标用图层像素空间）\n      const s = paint.session;\n      const w = s.w || canvasSize.w || 480, h = s.h || canvasSize.h || 320;\n      const item = newTextItem(w * 0.1, Math.max(8, h * 0.36), \"\");\n      text.items.push(item);\n      selectTextItem(item);\n    }\n    drawTextPreview();\n    focusTextInput();\n  }\n\n  // ---- 前景 / 背景色 ----\n  const COLOR_PRESETS = [\n    \"#000000\", \"#404040\", \"#808080\", \"#BFBFBF\", \"#FFFFFF\", \"#FF4D4F\", \"#FF9F1C\", \"#FFD166\",\n    \"#B7EB8F\", \"#52C41A\", \"#13C2C2\", \"#1677FF\", \"#2F54EB\", \"#722ED1\", \"#EB2F96\", \"#8B5A2B\",\n  ];\n\n  function openColorPop(target) {\n    paint.colorTarget = target === \"bg\" || target === \"shadow\" ? target : \"fg\";\n    const pop = $(\"color-pop\");\n    const anchorId = paint.colorTarget === \"fg\" ? \"fg-color\" : paint.colorTarget === \"bg\" ? \"bg-color\" : \"tb-shadow\";\n    const anchor = $(anchorId).getBoundingClientRect();\n    pop.hidden = false;\n    const w = pop.offsetWidth || 198, h = pop.offsetHeight || 190;\n    let left = anchor.right + 10;\n    if (left + w > window.innerWidth - 8) left = Math.max(8, anchor.left - w - 10);\n    const top = Math.min(Math.max(8, window.innerHeight - h - 8), Math.max(8, anchor.top - h / 2));\n    pop.style.left = `${left}px`;\n    pop.style.top = `${top}px`;\n    $(\"cp-title\").textContent = paint.colorTarget === \"fg\" ? \"前景色 / 文字色\" : paint.colorTarget === \"bg\" ? \"背景色 / 描边\" : \"阴影颜色\";\n    const cur = paint.colorTarget === \"shadow\" ? paint.shadowColor : paint[paint.colorTarget];\n    $(\"cp-native\").value = cur.slice(0, 7);\n    $(\"cp-hex\").value = cur.slice(1);\n  }\n\n  function closeColorPop() { $(\"color-pop\").hidden = true; }\n\n  function swapColors() {\n    const t = paint.fg;\n    paint.fg = paint.bg;\n    paint.bg = t;\n    renderSwatches();\n    if (!$(\"color-pop\").hidden) openColorPop(paint.colorTarget);\n  }\n\n  function resetColors() {\n    paint.fg = \"#111111\";\n    paint.bg = \"#FFFFFF\";\n    renderSwatches();\n    if (!$(\"color-pop\").hidden) openColorPop(paint.colorTarget);\n  }\n\n  // ---- 图层管理 ----\n  async function layerAction(kind) {\n    if (standalone) { setSendStatus(\"独立预览不能改图层结构（新建/复制/删除都需要服务端写 PNG）\"); return; }\n    if (kind === \"delete\") {\n      if (selectedIndex == null) { setSendStatus(\"先在图层面板里选中要删除的图层\"); return; }\n      try {\n        const r = await callTool(\"delete_layer\", { index: selectedIndex });\n        if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n        selectedIndex = null;\n        setSendStatus(\"已删除图层：PNG 归档保留在会话目录，可用 close_bitmap_document 之外的路径手动找回\");\n      } catch (e) { setSendStatus(`删除失败：${e.message}`); }\n      return;\n    }\n    const doc = currentDoc();\n    if (!doc) { setSendStatus(\"先打开一个标签页\"); return; }\n    // 新建层默认走矢量（SVG）：内容只在内存里，标签页带 *，Ctrl+S 才落 .svg\n    const args = { documentId: doc.id, mode: \"vector\" };\n    if (kind === \"duplicate\") {\n      if (selectedIndex == null) { setSendStatus(\"先选中要复制的图层\"); return; }\n      args.source = \"duplicate\";\n      args.fromIndex = selectedIndex;\n    }\n    try {\n      const r = await callTool(\"add_layer\", args);\n      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n      const added = r?.structuredContent?.addedLayer;\n      if (added) { selectedIndex = added.index; renderPanel(); }\n      if (added?.converted) setSendStatus(`已新建图层「${added.name}」：标签页已升级为分层图（${added.documentId}）`);\n      else setSendStatus(`${added?.duplicated ? \"已复制\" : \"已新建\"}图层「${added?.name}」（index=${added?.index}，${added?.width}×${added?.height}，${added?.format === \"svg\" ? \"矢量 SVG\" : \"位图\"}）`\n        + (added?.draft ? \" · 还没落盘，Ctrl+S 存成 .svg\" : \"\"));\n      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === \"text\") enterText(); }\n    } catch (e) { setSendStatus(`新建图层失败：${e.message}`); }\n  }\n\n  // ---- 事件 ----\n  $(\"doc-tabs\").addEventListener(\"click\", (e) => {\n    const closeBtn = e.target.closest(\"[data-close-doc]\");\n    if (closeBtn) { e.stopPropagation(); closeDocumentTab(closeBtn.dataset.closeDoc).catch(() => {}); return; }\n    const btn = e.target.closest(\"[data-doc-id]\");\n    if (btn) void selectDocument(btn.dataset.docId);\n  });\n\n  let layerEditor = null;\n  function editLayerName(row) {\n    const index = Number(row.dataset.index);\n    const layer = findLayer(index);\n    const label = row.querySelector(\".layer-name\");\n    if (!layer || !label || layerEditor) return;\n    const hash = sessionHash, documentId = activeDocId;\n    const input = document.createElement(\"input\");\n    input.className = \"layer-rename\";\n    input.setAttribute(\"aria-label\",\"图层名称\");\n    input.maxLength = 80;\n    input.value = layer.name;\n    layerEditor = input;\n    const draggable = row.draggable;\n    row.draggable = false;\n    label.replaceWith(input);\n    async function finish(save) {\n      if (layerEditor !== input) return;\n      layerEditor = null;\n      const name = input.value.trim();\n      input.replaceWith(label);\n      row.draggable = draggable;\n      if (!save || !name || name === layer.name) return;\n      try {\n        if (!standalone) await rpcTool(\"rename_layer\",{sessionHash:hash,documentId,index,name});\n        if (hash !== sessionHash || documentId !== activeDocId) return;\n        const current = findLayer(index);\n        if (current) current.name = name;\n        label.textContent = name;\n        label.title = name + \" · 双击重命名\";\n        updateTargetLabel();\n        setSendStatus(\"图层已重命名为「\" + name + \"」\");\n      } catch (err) { setSendStatus(\"重命名失败：\" + err.message); }\n    }\n    input.addEventListener(\"keydown\",e=>{\n      e.stopPropagation();\n      if (e.isComposing || e.keyCode === 229) return;\n      if (e.key === \"Enter\" || e.key === \"Escape\") {\n        e.preventDefault(); finish(e.key === \"Enter\");\n      }\n    });\n    input.addEventListener(\"blur\",()=>finish(true));\n    input.focus(); input.select();\n  }\n  $(\"layers\").addEventListener(\"dblclick\", e=>{\n    if (e.target.closest(\"input,button,.layer-controls,.layer-opacity\")) return;\n    const row = e.target.closest(\".layer-row\");\n    if (row) { e.preventDefault(); editLayerName(row); }\n  });\n  $(\"layers\").addEventListener(\"click\", async (e) => {\n    if (e.target.closest(\".layer-rename, .layer-opacity\")) return;\n    const row = e.target.closest(\".layer-row\");\n    if (!row) return;\n    const i = Number(row.dataset.index);\n    const action = e.target.closest(\"[data-action]\")?.dataset.action;\n    if (action === \"reset-position\") {\n      const l = findLayer(i);\n      if (!l || l.locked) return;\n      if (standalone) { pushLocalEdit(); l.offsetX = l.offsetY = 0; renderLayers(); renderPanel(); }\n      else {\n        try { applyState((await callTool(\"set_layer_offset\",{index:i,x:0,y:0})).structuredContent); }\n        catch (err) { setSendStatus(err.message); }\n      }\n      return;\n    }\n    if (action === \"visible\") {\n      if (flatten) { flatten = false; syncVisibility(); if (i !== selectedIndex && findLayer(i).visible) return; }\n      const next = !findLayer(i).visible;\n      if (standalone) { pushLocalEdit(); findLayer(i).visible = next; renderLayers(); renderPanel(); }\n      else { await callTool(\"set_layer_visibility\", { index: i, visible: next }); await refreshFromCall(); }\n    } else if (action === \"locked\") {\n      const next = !findLayer(i).locked;\n      if (standalone) { pushLocalEdit(); findLayer(i).locked = next; syncLayerHandles(); renderPanel(); }\n      else { await callTool(\"set_layer_properties\", { index: i, locked: next }); await refreshFromCall(); }\n    } else {\n      selectLayer(i);\n    }\n  });\n\n  let opacityWrites=0;\n  $(\"layers\").addEventListener(\"pointerdown\", (e) => {\n    if(e.target.type!==\"range\")return;\n    ++refreshId; refreshing=false;\n    pushLocalEdit();\n  });\n  $(\"layers\").addEventListener(\"keydown\", (e) => {\n    if (e.target.type === \"range\" && !e.repeat && [\"ArrowLeft\", \"ArrowRight\", \"Home\", \"End\"].includes(e.key)) pushLocalEdit();\n  });\n  $(\"layers\").addEventListener(\"change\", async (e) => {\n    if(e.target.type!==\"range\" || standalone)return;\n    const index=Number(e.target.closest(\".layer-row\").dataset.index);\n    opacityWrites++;\n    try{\n      await callTool(\"set_layer_properties\",{index,opacity:Number(e.target.value)/100});\n    }catch(err){\n      setSendStatus(\"透明度保存失败：\"+err.message);\n      await refreshFromCall();\n    }finally{opacityWrites--;}\n  });\n  $(\"layers\").addEventListener(\"input\", (e) => {\n    if (e.target.type !== \"range\") return;\n    const row = e.target.closest(\".layer-row\");\n    if (!row) return;\n    const i = Number(row.dataset.index);\n    const v = Number(e.target.value) / 100;\n    row.querySelector(\".layer-opacity span\").textContent = `${Math.round(v * 100)}%`;\n    const node = layerNodes.get(i);\n    if (node) node.opacity(v);\n    const l = findLayer(i);\n    if (l) l.opacity = v;\n    for (const item of docLayers()) delete item.report;\n    const status=row.querySelector(\".layer-report span\");\n    if(status && l && layerShown(l))status.textContent=v===0?\"不透明度为 0\":\"\";\n  });\n\n  // ---- 落笔工具：工具条参数 / 前景背景色 / 图层管理 ----\n  renderSwatches();\n  syncPaintInputs();\n  for (const hex of COLOR_PRESETS) {\n    const btn = document.createElement(\"button\");\n    btn.type = \"button\";\n    btn.style.background = hex;\n    btn.dataset.hex = hex;\n    btn.title = hex;\n    btn.setAttribute(\"aria-label\", `使用颜色 ${hex}`);\n    $(\"cp-swatches\").appendChild(btn);\n  }\n  $(\"fg-color\").addEventListener(\"click\", () => openColorPop(\"fg\"));\n  $(\"bg-color\").addEventListener(\"click\", () => openColorPop(\"bg\"));\n  $(\"swap-colors\").addEventListener(\"click\", swapColors);\n  $(\"reset-colors\").addEventListener(\"click\", resetColors);\n  $(\"cp-close\").addEventListener(\"click\", closeColorPop);\n  $(\"cp-native\").addEventListener(\"input\", (e) => setColor(paint.colorTarget, e.target.value));\n  $(\"cp-hex\").addEventListener(\"input\", (e) => {\n    const norm = normalizeHex(e.target.value);\n    if (!norm) return;\n    // 只改色值，不回写输入框——否则用户打到第三个字符就被格式化，没法继续输入。\n    paint[paint.colorTarget] = norm;\n    renderSwatches();\n    $(\"cp-native\").value = norm;\n  });\n  $(\"cp-swatches\").addEventListener(\"click\", (e) => {\n    const btn = e.target.closest(\"[data-hex]\");\n    if (btn) setColor(paint.colorTarget, btn.dataset.hex);\n  });\n  document.addEventListener(\"click\", (e) => {\n    if ($(\"color-pop\").hidden) return;\n    if (e.target.closest(\"#color-pop\") || e.target.closest(\"#fg-color\") || e.target.closest(\"#bg-color\") || e.target.closest(\"#tb-fg\") || e.target.closest(\"#tb-bg\") || e.target.closest(\"#tb-shadow\")) return;\n    closeColorPop();\n  });\n\n  $(\"pb-eraser-size\").oninput=e=>{paint.eraser.size=Math.max(1,Math.min(600,Number(e.target.value)||1));updateRing();};\n  $(\"pb-eraser-size\").onchange=syncPaintInputs;\n  $(\"pb-eraser-mode\").onchange=e=>{paint.eraser.mode=e.target.value;e.target.blur();};\n  $(\"pb-brush-size\").addEventListener(\"input\", (e) => { paint.brush.size = Math.max(1, Math.min(600, Number(e.target.value) || 1));updateRing(); });\n  $(\"pb-brush-hard\").addEventListener(\"input\", (e) => {\n    paint.brush.hardness = Number(e.target.value);\n    $(\"pb-brush-hard-v\").textContent = String(paint.brush.hardness);\n  });\n  $(\"pb-brush-alpha\").addEventListener(\"input\", (e) => {\n    paint.brush.alpha = Number(e.target.value);\n    $(\"pb-brush-alpha-v\").textContent = String(paint.brush.alpha);\n  });\n  $(\"pb-stroke-w\").addEventListener(\"input\", (e) => { paint.shape.width = Math.max(0, Number(e.target.value) || 0); });\n  $(\"pb-fill-on\").addEventListener(\"click\", () => { paint.shape.fill = !paint.shape.fill; syncPaintInputs(); });\n  $(\"pb-stroke-on\").addEventListener(\"click\", () => { paint.shape.stroke = !paint.shape.stroke; syncPaintInputs(); });\n  for (const btn of document.querySelectorAll(\"[data-shape]\")) {\n    btn.addEventListener(\"click\", () => {\n      paint.shape.kind = btn.dataset.shape;\n      paint.polyPts = [];\n      if (paint.session) { paint.session.stroke.getContext(\"2d\").clearRect(0, 0, paint.session.w, paint.session.h); renderPaintView(); }\n      syncPaintInputs();\n    });\n  }\n  for (const btn of document.querySelectorAll(\"[data-vec-bool]\")) {\n    btn.addEventListener(\"click\", () => applyVecBoolean(btn.dataset.vecBool));\n  }\n  for (const btn of document.querySelectorAll(\"[data-grad]\")) {\n    btn.addEventListener(\"click\", () => { paint.gradient.kind = btn.dataset.grad; syncPaintInputs(); });\n  }\n  $(\"pb-tol\").addEventListener(\"input\", (e) => {\n    paint.fill.tol = Number(e.target.value);\n    $(\"pb-tol-v\").textContent = String(paint.fill.tol);\n  });\n  $(\"pb-contiguous\").addEventListener(\"change\", (e) => { paint.fill.contiguous = e.target.checked; });\n  $(\"pb-grad-alpha\").addEventListener(\"change\", (e) => { paint.gradient.toAlpha = e.target.checked; });\n  $(\"pb-grad-atop\").addEventListener(\"change\", (e) => { paint.gradient.atop = e.target.checked; });\n  $(\"pb-bool\").addEventListener(\"change\", (e) => {\n    paint.boolOp = e.target.value;\n    if ($(\"tb-bool\")) $(\"tb-bool\").value = paint.boolOp;\n  });\n  $(\"pb-undo\").addEventListener(\"click\", () => undoAction().catch(() => {}));\n  $(\"pb-raster\").addEventListener(\"click\", () => rasterizeCurrentLayer().catch(() => {}));\n  // 对象选择：选中图形后直接改填充 / 边框 / 粗细 / 透明度\n  for (const id of [\"vec-fill-on\", \"vec-stroke-on\", \"vec-fill\", \"vec-stroke\", \"vec-stroke-w\"]) {\n    $(id).addEventListener(\"change\", () => applyVecElementStyle(id));\n  }\n  $(\"vec-opacity\").addEventListener(\"input\", (e) => { $(\"vec-opacity-v\").textContent = e.target.value; });\n  $(\"vec-opacity\").addEventListener(\"change\", () => applyVecElementStyle(\"vec-opacity\"));\n  $(\"vec-done\").addEventListener(\"click\",deselectAll);\n  $(\"vec-clear\").addEventListener(\"click\",deselectAll);\n  $(\"vec-group\").onclick=()=>changeObjectGroup(false);\n  $(\"vec-ungroup\").onclick=()=>changeObjectGroup(true);\n\n  /** 矢量层 → 位图：之后填充 / 布尔运算 / 裁剪都能用（原 .svg 保留）。 */\n  async function rasterizeCurrentLayer(index=paint.session?.index??selectedIndex) {\n    const s=findLayer(index);\n    if(!s||s.locked){setSendStatus(\"请先选中未锁定的 SVG 图层\");return;}\n    if (s.format!==\"svg\") { setSendStatus(\"这个图层已经是位图了\"); return; }\n    if (standalone) { setSendStatus(\"独立预览不写盘，没法栅格化\"); return; }\n    // 先把手上没落笔的文字写进 SVG，否则转位图会把它们丢掉\n    if (text.items.length) await bakeTexts({ reason: \"rasterize\" });\n    try {\n      const r=await callTool(\"rasterize_layer\", { index: s.index });\n      teardownPaint();\n      clearVectorSelection(true);\n      applyState(r.structuredContent);\n      if (EDIT_TOOLS.includes(tool)) { await preparePaint(); if (tool === \"text\") enterText(); }\n      setSendStatus(\"已栅格化「\"+s.name+\"」，PNG 和 SVG 已留存：\"+r.structuredContent.rasterized.originalPath);\n    } catch (e) { setSendStatus(`转位图失败：${e.message}`); }\n  }\n\n  // ---- 文字工具：字体库下拉 + 属性面板 + 落笔 ----\n  (function initFontPicker() {\n    const sel = $(\"tb-font\");\n    const sys = document.createElement(\"optgroup\");\n    sys.label = \"系统字体（免联网）\";\n    const web = document.createElement(\"optgroup\");\n    web.label = \"开源字体 · SIL OFL 1.1（可商用，首次需联网）\";\n    for (const f of FONT_LIBRARY) {\n      const opt = document.createElement(\"option\");\n      opt.value = f.id;\n      opt.textContent = f.kind === \"web\" ? `${f.label} · ${f.license}` : f.label;\n      opt.style.fontFamily = f.family;\n      (f.kind === \"web\" ? web : sys).appendChild(opt);\n    }\n    sel.append(sys, web);\n    sel.value = paint.text.fontId;\n  })();\n\n  const textNum = (id, key, min, max, fallback) => {\n    $(id).addEventListener(\"input\", (e) => {\n      const raw = Number(e.target.value);\n      if (e.target.value === \"\") return;              // 清空输入框时不夹断\n      const v = Number.isFinite(raw) ? Math.max(min, Math.min(max, raw)) : fallback;\n      setTextProp(key, v);\n    });\n    // number 输入框会留下 \"12-3\" 这种中间态，离开时按真实值纠正回来\n    $(id).addEventListener(\"blur\", () => {\n      const v = Number($(id).value);\n      if (!Number.isFinite(v)) syncTextInputs();\n    });\n  };\n  textNum(\"tb-size\", \"size\", 4, 800, 64);\n  textNum(\"tb-letter\", \"letter\", -100, 300, 0);\n  textNum(\"tb-line\", \"lineHeight\", 0.6, 3, 1.35);\n  textNum(\"tb-stroke-w\", \"strokeWidth\", 0, 80, 0);\n  textNum(\"tb-rotate\", \"rotate\", -180, 180, 0);\n\n  $(\"tb-text\").addEventListener(\"input\", (e) => {\n    const props = activeTextProps();\n    props.text = e.target.value;\n    paint.text.text = e.target.value;\n    scheduleFontLoad(props);\n    drawTextPreview();\n  });\n  $(\"tb-text\").addEventListener(\"keydown\", (e) => {\n    if (e.key === \"Escape\") { e.preventDefault(); e.stopPropagation(); setTool(null); return; }\n    if (!(e.ctrlKey || e.metaKey)) return;\n    if (folderDialog.open || projects.open || $(\"studio\").open) return;\n    const key = e.key.toLowerCase();\n    if (key === \"enter\") { e.preventDefault(); e.stopPropagation(); bakeTexts().catch(() => {}); return; }\n    if (key === \"b\") { e.preventDefault(); setTextProp(\"weight\", Number(activeTextProps().weight) >= 600 ? 400 : 700); }\n    else if (key === \"i\") { e.preventDefault(); setTextProp(\"italic\", !activeTextProps().italic); }\n    else if (key === \"u\") { e.preventDefault(); setTextProp(\"underline\", !activeTextProps().underline); }\n  });\n  $(\"tb-font\").addEventListener(\"change\", (e) => setTextProp(\"fontId\", e.target.value));\n  $(\"tb-weight\").addEventListener(\"change\", (e) => setTextProp(\"weight\", Number(e.target.value)));\n  $(\"tb-bold\").addEventListener(\"click\", () => setTextProp(\"weight\", Number(activeTextProps().weight) >= 600 ? 400 : 700));\n  $(\"tb-italic\").addEventListener(\"click\", () => setTextProp(\"italic\", !activeTextProps().italic));\n  $(\"tb-underline\").addEventListener(\"click\", () => setTextProp(\"underline\", !activeTextProps().underline));\n  $(\"tb-strike\").addEventListener(\"click\", () => setTextProp(\"strike\", !activeTextProps().strike));\n  for (const b of document.querySelectorAll(\"[data-align]\")) {\n    b.addEventListener(\"click\", () => setTextProp(\"align\", b.dataset.align));\n  }\n  $(\"tb-opacity\").addEventListener(\"input\", (e) => {\n    paint.text.opacity = Number(e.target.value);\n    const item = text.items.find((i) => i.id === text.sel);\n    if (item) item.props.opacity = paint.text.opacity;\n    $(\"tb-opacity-v\").textContent = String(paint.text.opacity);\n    drawTextPreview();\n  });\n  $(\"tb-shadow-on\").addEventListener(\"change\", (e) => setTextShadow({ on: e.target.checked }));\n  for (const [id, key] of [[\"tb-shadow-blur\", \"blur\"], [\"tb-shadow-dx\", \"dx\"], [\"tb-shadow-dy\", \"dy\"]]) {\n    $(id).addEventListener(\"input\", (e) => {\n      if (e.target.value === \"\") return;\n      setTextShadow({ [key]: Math.max(-80, Math.min(80, Number(e.target.value) || 0)) });\n    });\n  }\n  $(\"tb-bool\").addEventListener(\"change\", (e) => {\n    paint.boolOp = e.target.value;\n    if ($(\"pb-bool\")) $(\"pb-bool\").value = paint.boolOp;\n    drawTextPreview();\n  });\n  $(\"tb-fg\").addEventListener(\"click\", () => openColorPop(\"fg\"));\n  $(\"tb-bg\").addEventListener(\"click\", () => openColorPop(\"bg\"));\n  $(\"tb-shadow\").addEventListener(\"click\", () => openColorPop(\"shadow\"));\n  $(\"tb-new\").addEventListener(\"click\", () => {\n    const s = paint.session;\n    const x = s ? s.w * 0.12 + (text.items.length % 5) * 16 : 40;\n    const y = s ? s.h * 0.2 + (text.items.length % 5) * 24 : 40;\n    newTextAt(Math.round(x), Math.round(y));\n  });\n  $(\"tb-del\").addEventListener(\"click\", deleteTextItem);\n  $(\"tb-undo\").addEventListener(\"click\", () => undoAction().catch(() => {}));\n  $(\"tb-apply\").addEventListener(\"click\", () => { bakeTexts().catch(() => {}); });\n\n  $(\"layer-raster\").onclick=()=>studioRun(()=>studioStart(()=>rasterizeCurrentLayer(selectedIndex)));\n  $(\"layer-import\").onclick=()=>$(\"layer-import-files\").click();\n  $(\"layer-import-files\").onchange=e=>{\n    const files=Array.from(e.target.files||[]);\n    e.target.value=\"\";\n    if(!files.length)return;\n    studioRun(()=>studioStart(async()=>{\n      const hash=sessionHash;\n      let doc=activeDocId,done=0;\n      if(tool)setTool(null);\n      for(const f of files){\n        const dataUrl=await readFileAsDataUrl(f);\n        if(hash!==sessionHash||doc!==activeDocId)throw Error(\"项目或标签页已切换，已停止导入\");\n        const r=await callTool(\"add_layer\",{source:\"image\",documentId:doc,name:f.name.replace(/\\.[^.]+$/,\"\"),dataUrl});\n        const next=r.structuredContent;\n        doc=next.addedLayer.documentId;\n        flatten=false;\n        applyState(next);\n        done++;\n      }\n      setSendStatus(\"已在当前标签页添加 \"+done+\" 个图片图层\");\n    }));\n  };\n  $(\"layer-add\").addEventListener(\"click\", () => layerAction(\"add\").catch(() => {}));\n  $(\"layer-dup\").addEventListener(\"click\", () => layerAction(\"duplicate\").catch(() => {}));\n  $(\"layer-del\").addEventListener(\"click\", () => layerAction(\"delete\").catch(() => {}));\n\n  // ---- 裁剪工具：画布上的可拖拽裁剪框（8 个控制点）+ 预设比例/尺寸，Enter 应用 ----\n  function cropHandleSize() { return 9 / (stage?.scaleX() || 1); }\n\n  /** 把裁剪框收进画布内并满足比例约束；返回画布像素矩形（保留小数，应用时再取整）。 */\n  function fitCropRect(rect, ratio = cropRatio) {\n    const W = Math.max(1, canvasSize.w), H = Math.max(1, canvasSize.h);\n    let w = Number(rect?.w) || 0, h = Number(rect?.h) || 0;\n    if (ratio) {\n      if (w / ratio > h) w = h * ratio; else h = w / ratio;\n      if (w > W) { w = W; h = w / ratio; }\n      if (h > H) { h = H; w = h * ratio; }\n    }\n    w = Math.min(Math.max(CROP_MIN, w), W);\n    h = Math.min(Math.max(CROP_MIN, h), H);\n    if (ratio && w / ratio > h) w = h * ratio;\n    else if (ratio) h = w / ratio;\n    const x = Math.min(Math.max(0, Number(rect?.x) || 0), Math.max(0, W - w));\n    const y = Math.min(Math.max(0, Number(rect?.y) || 0), Math.max(0, H - h));\n    return { x, y, w, h };\n  }\n\n  function syncRatioButtons() {\n    for (const b of document.querySelectorAll(\".cb-opt\")) {\n      const v = b.dataset.ratio === \"free\" ? null : Number(b.dataset.ratio);\n      b.setAttribute(\"aria-pressed\", String(v === cropRatio));\n    }\n  }\n\n  function updateCropBar() {\n    if (!cropRect) return;\n    const el = $(\"crop-dim\");\n    if (el) el.textContent = `${Math.round(cropRect.w)} × ${Math.round(cropRect.h)}`;\n  }\n\n  /** 以某个锚点（对边/对角）为基准，按指针位置算出新矩形；比例锁定时另一条边跟随。 */\n  function resizeCrop(orig, dir, px, py) {\n    let left = orig.x, top = orig.y, right = orig.x + orig.w, bottom = orig.y + orig.h;\n    if (dir.includes(\"w\")) left = px;\n    if (dir.includes(\"e\")) right = px;\n    if (dir.includes(\"n\")) top = py;\n    if (dir.includes(\"s\")) bottom = py;\n    let x = Math.min(left, right), y = Math.min(top, bottom);\n    let w = Math.max(CROP_MIN, Math.abs(right - left));\n    let h = Math.max(CROP_MIN, Math.abs(bottom - top));\n    if (cropRatio) {\n      if (dir === \"n\" || dir === \"s\") { w = h * cropRatio; x = orig.x + orig.w / 2 - w / 2; }\n      else if (dir === \"e\" || dir === \"w\") { h = w / cropRatio; y = orig.y + orig.h / 2 - h / 2; }\n      else {\n        if (w / cropRatio > h) w = h * cropRatio; else h = w / cropRatio;\n        if (dir.includes(\"w\")) x = Math.max(left, right) - w;\n        if (dir.includes(\"n\")) y = Math.max(top, bottom) - h;\n      }\n    }\n    return fitCropRect({ x, y, w, h });\n  }\n\n  /** 重绘裁剪框：框外压暗、三分线、白边、8 个控制点、尺寸标签。 */\n  function drawCrop() {\n    if (!uiLayer || !stage || stage.isDestroyed?.()) return;\n    if (!cropGroup) { cropGroup = new Konva.Group({ name: \"crop-group\" }); uiLayer.add(cropGroup); }\n    cropGroup.destroyChildren();\n    if (!cropMode || !cropRect || !stage) { cropGroup.listening(false); uiLayer.batchDraw(); return; }\n    cropGroup.listening(true);\n    const s = stage.scaleX() || 1;\n    const W = canvasSize.w, H = canvasSize.h;\n    const { x, y, w, h } = cropRect;\n    const masks = [\n      { x: 0, y: 0, width: W, height: y },\n      { x: 0, y: y + h, width: W, height: Math.max(0, H - y - h) },\n      { x: 0, y, width: x, height: h },\n      { x: x + w, y, width: Math.max(0, W - x - w), height: h },\n    ];\n    for (const m of masks) {\n      if (m.width <= 0 || m.height <= 0) continue;\n      cropGroup.add(new Konva.Rect({ ...m, fill: \"#000000b8\", listening: false }));\n    }\n    // 框内透明区：按住拖动整个裁剪框\n    cropGroup.add(new Konva.Rect({ x, y, width: w, height: h, fill: \"#ffffff01\", name: \"crop-body\" }));\n    for (let i = 1; i <= 2; i++) {\n      cropGroup.add(new Konva.Line({ points: [x + (w * i) / 3, y, x + (w * i) / 3, y + h], stroke: \"#ffffff55\", strokeWidth: 1 / s, listening: false }));\n      cropGroup.add(new Konva.Line({ points: [x, y + (h * i) / 3, x + w, y + (h * i) / 3], stroke: \"#ffffff55\", strokeWidth: 1 / s, listening: false }));\n    }\n    cropGroup.add(new Konva.Rect({ x, y, width: w, height: h, stroke: \"#ffffff\", strokeWidth: 1.5 / s, listening: false }));\n    const hs = cropHandleSize();\n    const anchors = {\n      nw: [x, y], n: [x + w / 2, y], ne: [x + w, y], e: [x + w, y + h / 2],\n      se: [x + w, y + h], s: [x + w / 2, y + h], sw: [x, y + h], w: [x, y + h / 2],\n    };\n    for (const dir of CROP_HANDLES) {\n      const [cx, cy] = anchors[dir];\n      const hd = new Konva.Rect({\n        x: cx - hs / 2, y: cy - hs / 2, width: hs, height: hs,\n        fill: \"#ffffff\", stroke: \"#171717\", strokeWidth: 1 / s, name: `crop-handle-${dir}`,\n      });\n      cropGroup.add(hd);\n    }\n    const label = new Konva.Label({ x: x + w / 2, y: y - 20 / s, listening: false });\n    label.add(new Konva.Tag({ fill: \"#111111dd\", pointerDirection: \"down\", pointerWidth: 7 / s, pointerHeight: 5 / s }));\n    label.add(new Konva.Text({ text: `${Math.round(w)} × ${Math.round(h)}`, fontSize: 11 / s, fontFamily: \"ui-monospace,Menlo,Consolas,monospace\", fill: \"#e8ecff\", padding: 5 / s }));\n    label.offsetX(label.width() / 2);\n    if (y - 20 / s < 0) { label.y(y + 4 / s); }\n    cropGroup.add(label);\n    uiLayer.batchDraw();\n  }\n\n  function enterCrop(prefill) {\n    const W = canvasSize.w, H = canvasSize.h;\n    cropMode = true;\n    cropRatio = null;\n    cropRect = fitCropRect(prefill || { x: 0, y: 0, w: W, h: H }, null);\n    $(\"crop-bar\").hidden = false;\n    $(\"crop-size\").value = \"\";\n    syncRatioButtons();\n    if (stage) stage.container().style.cursor = \"crosshair\";\n    drawCrop(); updateCropBar();\n  }\n\n  function exitCrop() {\n    cropMode = false; cropRect = null; cropDrag = null;\n    $(\"crop-bar\").hidden = true;\n    if (stage) stage.container().style.cursor = \"\";\n    drawCrop();\n  }\n\n  /** 用几何判断指针落在裁剪框的哪个部位（Konva 命中图对动态叠加层不可靠）。\n   *  返回 nw/n/ne/e/se/s/sw/w（控制点）、move（框内）、new（框外）。 */\n  function hitCropDir(local) {\n    if (!cropRect || !stage) return \"new\";\n    const tol = 8 / (stage.scaleX() || 1);\n    const { x, y, w, h } = cropRect;\n    const [px, py] = local;\n    const nearL = Math.abs(px - x) <= tol, nearR = Math.abs(px - (x + w)) <= tol;\n    const nearT = Math.abs(py - y) <= tol, nearB = Math.abs(py - (y + h)) <= tol;\n    const spanX = px >= x - tol && px <= x + w + tol;\n    const spanY = py >= y - tol && py <= y + h + tol;\n    if (nearL && nearT) return \"nw\";\n    if (nearR && nearT) return \"ne\";\n    if (nearR && nearB) return \"se\";\n    if (nearL && nearB) return \"sw\";\n    if (nearT && spanX) return \"n\";\n    if (nearB && spanX) return \"s\";\n    if (nearL && spanY) return \"w\";\n    if (nearR && spanY) return \"e\";\n    if (px > x && px < x + w && py > y && py < y + h) return \"move\";\n    return \"new\";\n  }\n\n  function onCropDown(e, local) {\n    const dir = hitCropDir(local);\n    cropDrag = { dir, start: local, orig: { ...cropRect }, prev: { ...cropRect } };\n    if (e) e.cancelBubble = true;\n  }\n\n  function updateCropDrag(local) {\n    if (!cropRect) return;\n    const { dir, start, orig } = cropDrag;\n    const [px, py] = local;\n    if (dir === \"move\") {\n      cropRect = fitCropRect({ x: orig.x + (px - start[0]), y: orig.y + (py - start[1]), w: orig.w, h: orig.h });\n    } else if (dir === \"new\") {\n      cropRect = fitCropRect({ x: Math.min(start[0], px), y: Math.min(start[1], py), w: Math.abs(px - start[0]), h: Math.abs(py - start[1]) });\n    } else {\n      cropRect = resizeCrop(orig, dir, px, py);\n    }\n    drawCrop(); updateCropBar();\n  }\n\n  function applyCropRatio(ratio) {\n    cropRatio = ratio || null;\n    syncRatioButtons();\n    if (!cropRect) return;\n    const cx = cropRect.x + cropRect.w / 2, cy = cropRect.y + cropRect.h / 2;\n    // 以当前宽度为基准套用比例，再整体收进画布\n    const w = cropRatio ? Math.min(cropRect.w, cropRect.h * cropRatio) : cropRect.w;\n    const h = cropRatio ? w / cropRatio : cropRect.h;\n    cropRect = fitCropRect({ x: cx - w / 2, y: cy - h / 2, w, h });\n    drawCrop(); updateCropBar();\n  }\n\n  function applyCropSizePreset(value) {\n    const W = canvasSize.w, H = canvasSize.h;\n    if (!value) {\n      cropRatio = null; syncRatioButtons();\n      cropRect = fitCropRect({ x: 0, y: 0, w: W, h: H }, null);\n      drawCrop(); updateCropBar(); return;\n    }\n    const [pw, ph] = value.split(\"x\").map(Number);\n    if (!pw || !ph) return;\n    cropRatio = pw / ph;\n    syncRatioButtons();\n    // 目标尺寸超过画布时等比缩小，保证裁剪框始终在画布内\n    const k = Math.min(1, W / pw, H / ph);\n    const w = pw * k, h = ph * k;\n    cropRect = fitCropRect({ x: (W - w) / 2, y: (H - h) / 2, w, h });\n    drawCrop(); updateCropBar();\n  }\n\n  async function applyCrop() {\n    const doc = currentDoc();\n    if (!doc || !cropRect) { setSendStatus(\"没有可裁剪的画布\"); return; }\n    const W = Math.round(canvasSize.w), H = Math.round(canvasSize.h);\n    const x = Math.round(cropRect.x), y = Math.round(cropRect.y);\n    const width = Math.max(1, Math.round(cropRect.w)), height = Math.max(1, Math.round(cropRect.h));\n    if (width >= W && height >= H) { setSendStatus(\"裁剪框覆盖整块画布，没有可裁掉的部分\"); return; }\n    if (standalone) {\n      // 独立预览没有写盘能力：只做视图级裁剪，方便确认框选效果\n      pushLocalEdit();\n      doc.width = width; doc.height = height;\n      for (const idx of doc.layerIndexes) {\n        const l = findLayer(idx);\n        if (l) { l.offsetX = (l.offsetX || 0) - x; l.offsetY = (l.offsetY || 0) - y; }\n      }\n      setTool(null);\n      renderLayers(); fitView(); renderCanvasInfo();\n      setSendStatus(`独立预览：画布已裁到 ${width}×${height}（仅视图，未写盘）`);\n      return;\n    }\n    setTool(null);\n    setSendStatus(\"正在裁剪…\");\n    try {\n      const r = await callTool(\"crop_canvas\", { documentId: doc.id, x, y, width, height });\n      if (r?.structuredContent) applyState(r.structuredContent);\n      fitView();\n      setSendStatus(`画布与 ${r?.crop?.cropped ?? \"?\"} 个图层已裁剪到 ${width}×${height}（原图已写盘，可用撤销恢复视图）`);\n    } catch (e) { setSendStatus(`裁剪失败：${e.message}`); }\n  }\n\n  // ---- 画布工具：调整画布（画布信息卡片）、合并为单图 ----\n\n  // 通用确认框：压平这类不可撤回的操作，先让用户看清后果再动手。\n  let confirmResolve = null;\n  function openConfirm({ title, text, warn, confirmText = \"确定\", danger = false }) {\n    $(\"confirm-title\").textContent = title || \"确认\";\n    $(\"confirm-text\").textContent = text || \"\";\n    const warnEl = $(\"confirm-warn\");\n    warnEl.textContent = warn || \"\";\n    warnEl.hidden = !warn;\n    const okBtn = $(\"confirm-ok\");\n    okBtn.textContent = confirmText;\n    okBtn.classList.toggle(\"danger\", !!danger);\n    okBtn.classList.toggle(\"primary\", !danger);\n    $(\"confirm-mask\").hidden = false;\n    okBtn.focus?.();\n    return new Promise((resolve) => { confirmResolve = resolve; });\n  }\n  function closeConfirm(result) {\n    if ($(\"confirm-mask\").hidden) return;\n    $(\"confirm-mask\").hidden = true;\n    const resolve = confirmResolve;\n    confirmResolve = null;\n    if (resolve) resolve(result);\n  }\n  $(\"confirm-cancel\").addEventListener(\"click\", () => closeConfirm(false));\n  $(\"confirm-ok\").addEventListener(\"click\", () => closeConfirm(true));\n  $(\"confirm-mask\").addEventListener(\"click\", (e) => { if (e.target === $(\"confirm-mask\")) closeConfirm(false); });\n  window.addEventListener(\"keydown\", (e) => {\n    if (folderDialog.open || projects.open || $(\"studio\").open) return;\n    if ($(\"confirm-mask\").hidden) return;\n    if (e.key === \"Escape\") { e.preventDefault(); e.stopPropagation(); closeConfirm(false); }\n    else if (e.key === \"Enter\") { e.preventDefault(); e.stopPropagation(); closeConfirm(true); }\n  }, true);\n\n  /** 只有当前标签页 ≥2 个图层时才能压平：1 层没有可合并的内容。 */\n  function updateMergeButton() {\n    const btn = $(\"merge-layers\");\n    if (!btn) return;\n    const doc = currentDoc();\n    const n = doc?.layerIndexes?.length || 0;\n    const visible = (state?.layers || []).filter((l) => doc?.layerIndexes?.includes(l.index) && l.visible !== false).length;\n    btn.disabled = n < 2;\n    btn.title = n < 2 ? \"当前标签页只有 1 个图层，没有可合并的内容（单层转位图用图层面板的「转为位图」）\"\n      : `把「${doc?.name || \"当前标签页\"}」的 ${visible} 个可见图层压平成一张 PNG：可在历史版本中恢复合并前的图层`\n        + (standalone ? \"（独立预览只在视图里压平，不写盘）\" : \"\");\n  }\n\n  async function mergeVisibleLayers() {\n    const doc = currentDoc();\n    if (!doc) { setSendStatus(\"没有可合并的图层\"); return; }\n    const layers = (state?.layers || []).filter((l) => doc.layerIndexes.includes(l.index));\n    if (layers.length < 2) {\n      setSendStatus(\"这个标签页只有 1 个图层，没有可合并的内容\");\n      return;\n    }\n    const visibles = layers.filter((l) => l.visible !== false);\n    const hidden = layers.length - visibles.length;\n    if (!visibles.length) { setSendStatus(\"没有可见图层可合并：先把要合并的图层打开可见\"); return; }\n    const unsaved = layers.some((l) => l.draft);\n    const ok = await openConfirm({\n      title: \"合并为单图（原地压平）\",\n      text: `「${doc.name}」的 ${visibles.length} 个可见图层会按叠加顺序、透明度和画布内位置合成一张 PNG，然后替换掉整叠图层。`\n        + (hidden ? `\\n另有 ${hidden} 个隐藏图层不会参与合并，会一起被丢弃（PNG / SVG 文件仍保留在会话目录）。` : \"\")\n        + (unsaved ? `\\n这个标签页还有未保存的矢量草稿，压平后它们会随图层一起消失。` : \"\")\n        + \"\\n合并出的单图可以作为下一次生图的参考图。\",\n      warn: standalone ? \"独立预览压平后无法撤销。\" : \"原图层将归档。可撤销合并或从历史版本恢复。\",\n      confirmText: \"合并并压平\",\n      danger: true,\n    });\n    if (!ok) return;\n    if (standalone) { await flattenLocally(doc); return; }\n    setSendStatus(\"正在压平可见图层…\");\n    try {\n      const r = await callTool(\"merge_layers_to_single\", { documentId: doc.id, name: `${doc.name}-合并` });\n      if (r?.structuredContent) { applyState(r.structuredContent); fitView(); }\n      clearSelection();\n      clearVectorSelection(true);\n      const m = r?.merged || {};\n      setSendStatus(`已压平 ${m.mergedFrom ?? \"?\"} 层为单图（${m.width || \"?\"}×${m.height || \"?\"}）· 原图层已归档，可撤销`);\n    } catch (e) { setSendStatus(`合并失败：${e.message}`); }\n  }\n\n  /**\n   * 独立预览（没有宿主服务器）的压平：在本地 canvas 上按叠加顺序 / 透明度 / 位置合成，\n   * 然后只在视图里把这一页换成单图层——语义与真实压平一致，只是不写盘。\n   */\n  async function flattenLocally(doc) {\n    const W = doc.width || canvasSize.w, H = doc.height || canvasSize.h;\n    const cv=rasterizeCanvas(1);\n    if(!cv){setSendStatus(\"画布尚未就绪，请重试\");return;}\n    const merged=docLayers().filter(layerShown).length;\n    if (!merged) { setSendStatus(\"没有可见图层可合并\"); return; }\n    const newIndex = Math.max(-1, ...(state?.layers || []).map((l) => l.index)) + 1;\n    const mergedLayer = {\n      index: newIndex, name: `${doc.name}-合并`, fileName: `${doc.name}-合并.png`,\n      format: \"png\", draft: false, src: cv.toDataURL(\"image/png\"), width: cv.width, height: cv.height,\n      tool: \"merged\", prompt: null, mime: \"image/png\", size: 0, createdAt: new Date().toISOString(),\n      groupId: null, groupKind: \"single\", groupIndex: 0,\n      visible: true, locked: false, opacity: 1, offsetX: 0, offsetY: 0,\n      rotation: 0, scaleX: 1, scaleY: 1, blend: \"normal\", adjustments: null,\n    };\n    state.layers = [...(state.layers || []), mergedLayer];\n    state.documents = (state.documents || []).map((d) => (d.id === doc.id\n      ? { ...d, kind: \"single\", groupKind: \"single\", groupId: null, layerCount: 1, layerIndexes: [newIndex], width: cv.width, height: cv.height, unsaved: false }\n      : d));\n    state.activeDocumentId = doc.id;\n    // 不可撤回：本地撤销栈一起清掉，与真实压平保持一致的语义。\n    localHistory.past.length = 0;\n    localHistory.future = [];\n    selectedIndex = null;\n    selection = null;\n    applyState(state);\n    fitView();\n    clearSelection();\n    clearVectorSelection(true);\n    setSendStatus(`已压平 ${merged} 层为单图（${cv.width}×${cv.height}）· 独立预览只在视图里压平，未写盘`);\n  }\n\n  /** @deprecated 保留旧入口名，裁剪已改为画布上的可拖拽裁剪框 */\n  function requestCrop() { setTool(\"crop\"); }\n\n  $(\"resize-canvas\").addEventListener(\"click\", focusCanvasSize);\n  $(\"crop-tool\").addEventListener(\"click\", requestCrop);\n  $(\"merge-layers\").addEventListener(\"click\", () => mergeVisibleLayers().catch(() => {}));\n  // 裁剪条：预设比例 / 预设尺寸 / 应用 / 取消\n  for (const b of document.querySelectorAll(\".cb-opt\")) {\n    b.addEventListener(\"click\", () => {\n      const free = b.dataset.ratio === \"free\";\n      applyCropRatio(free ? null : Number(b.dataset.ratio));\n      $(\"crop-size\").value = \"\";\n    });\n  }\n  $(\"crop-size\").addEventListener(\"change\", (e) => applyCropSizePreset(e.target.value));\n  $(\"crop-apply\").addEventListener(\"click\", () => applyCrop().catch((e) => setSendStatus(`裁剪失败：${e.message}`)));\n  $(\"crop-cancel\").addEventListener(\"click\", () => setTool(null));\n  $(\"crop-bar\").addEventListener(\"pointerdown\", (e) => e.stopPropagation());\n\n  // 画布信息卡片\n  $(\"canvas-heading\").addEventListener(\"click\", () => {\n    const box = $(\"canvas-info\");\n    const collapsed = box.classList.toggle(\"collapsed\");\n    $(\"canvas-heading\").setAttribute(\"aria-expanded\", String(!collapsed));\n  });\n  $(\"canvas-heading\").addEventListener(\"keydown\", (e) => {\n    if (e.key === \"Enter\" || e.key === \" \") { e.preventDefault(); $(\"canvas-heading\").click(); }\n  });\n  for (const id of [\"ci-w\", \"ci-h\"]) {\n    $(id).addEventListener(\"input\", updateCanvasValidation);\n    $(id).addEventListener(\"keydown\", (e) => {\n      if (e.key === \"Enter\") { e.preventDefault(); applyCanvasSize().catch(() => {}); }\n    });\n  }\n\n  // 导出模态框\n  $(\"export-images\").addEventListener(\"click\", openExportDialog);\n  $(\"save-docs\").addEventListener(\"click\", () => saveDocuments().catch(() => {}));\n  $(\"export-close\").addEventListener(\"click\", closeExportDialog);\n  $(\"export-cancel\").addEventListener(\"click\", closeExportDialog);\n  $(\"export-confirm\").addEventListener(\"click\", runExport);\n  $(\"export-mask\").addEventListener(\"click\", (e) => { if (e.target === $(\"export-mask\")) closeExportDialog(); });\n  for (const id of [\"export-scale\", \"export-bg\", \"export-bg-color\"]) {\n    $(id).addEventListener(\"change\", updateExportForm);\n  }\n  $(\"export-format\").addEventListener(\"change\", onExportFormatChange);\n  $(\"export-name\").addEventListener(\"input\", () => { exportNameAuto = false; });\n  $(\"export-quality\").addEventListener(\"input\", updateExportForm);\n  function updateExportLocation() {\n    const picker = document.querySelector('input[name=\"export-loc\"]:checked')?.value === \"picker\";\n    const location = standalone ? \"浏览器下载目录\" : \"本机下载目录\";\n    $(\"export-download-label\").textContent = location;\n    $(\"export-loc-hint\").textContent = picker\n      ? \"将弹出系统保存对话框。若当前环境不支持，将保存到\" + location + \"。\"\n      : standalone ? \"保存路径由浏览器设置决定。\" : \"文件将保存到系统的下载文件夹，同名文件自动加序号。\";\n  }\n  for (const r of document.querySelectorAll('input[name=\"export-loc\"]')) {\n    r.addEventListener(\"change\", updateExportLocation);\n  }\n  // 模态框内的 Esc 必须在输入框聚焦时也生效，用捕获阶段优先处理。\n  window.addEventListener(\"keydown\", (e) => {\n    if (folderDialog.open || projects.open || $(\"studio\").open) return;\n    if (e.key !== \"Escape\" || $(\"export-mask\").hidden) return;\n    e.preventDefault(); e.stopPropagation();\n    closeExportDialog();\n  }, true);\n\n  $(\"undo-edit\").addEventListener(\"click\", () => undoAction().catch(() => {}));\n  $(\"redo-edit\").addEventListener(\"click\", () => redoAction().catch(() => {}));\n  $(\"import-images\").addEventListener(\"click\", () => { openImportPicker().catch(() => {}); });\n  $(\"import-menu-btn\").addEventListener(\"click\", (e) => { e.stopPropagation(); toggleImportMenu(); });\n  $(\"import-menu\").addEventListener(\"click\", (e) => {\n    const item = e.target.closest(\"[data-import]\");\n    if (!item) return;\n    if (item.dataset.import === \"downloads\") importFromDownloads().catch(() => {});\n    else openImportPicker().catch(() => {});\n  });\n  document.addEventListener(\"click\", (e) => {\n    if (!$(\"import-menu\").hidden && !e.target.closest(\".import-wrap\")) setImportMenu(false);\n  });\n  $(\"file-input\").addEventListener(\"change\", (e) => { importFiles(e.target.files).catch(() => {}); e.target.value = \"\"; });\n  $(\"refresh\").addEventListener(\"click\", () => refresh().catch(() => {}));\n  $(\"fit\").addEventListener(\"click\", fitView);\n  $(\"actual\").addEventListener(\"click\", () => { if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } });\n  $(\"zoom-in\").addEventListener(\"click\", () => zoomAt(1.2));\n  $(\"zoom-out\").addEventListener(\"click\", () => zoomAt(1 / 1.2));\n  $(\"zoom-level\").addEventListener(\"click\", () => { if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } });\n  $(\"checker-toggle\").addEventListener(\"click\", (e) => {\n    checker = !checker;\n    if (canvasSurface) {\n      canvasSurface.setAttrs(checker\n        ? { fill: undefined, fillPatternImage: checkerPattern }\n        : { fill: \"#ffffff\", fillPatternImage: null });\n      surfaceLayer.batchDraw();\n    }\n    $(\"workspace\").classList.toggle(\"checker\", checker);\n    e.currentTarget.setAttribute(\"aria-pressed\", String(checker));\n    renderCanvasInfo();\n  });\n  $(\"inspect-layers\").addEventListener(\"click\",inspectLayers);\n  $(\"flatten-toggle\").addEventListener(\"click\", () => {\n    if (!flatten && selectedIndex == null) {\n      const top = docLayers().reverse().find(l => l.visible);\n      if (!top) return setSendStatus(\"请先显示一个图层\");\n      selectLayer(top.index);\n    }\n    if (!flatten && !findLayer(selectedIndex)?.visible) return setSendStatus(\"选中层已隐藏，请先点眼睛显示\");\n    flatten = !flatten;\n    syncVisibility();\n  });\n  $(\"clear-selection\").addEventListener(\"click\", deselectAll);\n  $(\"up-tool\").addEventListener(\"click\", () => moveSelected(\"up\").catch(() => {}));\n  $(\"down-tool\").addEventListener(\"click\", () => moveSelected(\"down\").catch(() => {}));\n  $(\"select-tool\").addEventListener(\"click\", () => setTool(null));\n  $(\"pan-tool\").addEventListener(\"click\", () => setTool(\"pan\"));\n  for (const btn of document.querySelectorAll(\".tool[data-tool]\")) btn.addEventListener(\"click\", () => setTool(btn.dataset.tool));\n\n  $(\"send\").addEventListener(\"click\", sendEdit);\n  let composing = false;\n  $(\"prompt\").addEventListener(\"compositionstart\", () => { composing = true; });\n  $(\"prompt\").addEventListener(\"compositionend\", () => { composing = false; });\n  $(\"prompt\").addEventListener(\"keydown\", (e) => {\n    if (composing || e.key !== \"Enter\") return;\n    if (e.shiftKey || e.isComposing) return; // Shift+Enter 换行\n    e.preventDefault(); e.stopPropagation();\n    sendEdit();\n  });\n  window.addEventListener(\"keydown\", (e) => {\n    if (folderDialog.open || projects.open || $(\"studio\").open) return;\n    if (e.target === $(\"prompt\") || e.target?.tagName === \"TEXTAREA\" || e.target?.tagName === \"INPUT\" || e.target?.tagName === \"SELECT\") return;\n    const key = e.key.toLowerCase();\n    const mod = e.ctrlKey || e.metaKey;\n    if (mod) {\n      if (key === \"z\") {\n        e.preventDefault();\n        if (e.shiftKey) redoAction().catch(() => {});\n        else undoAction().catch(() => {});\n        return;\n      }\n      if (key === \"y\") { e.preventDefault(); redoAction().catch(() => {}); return; }\n      if (key === \"o\") { e.preventDefault(); openImportPicker().catch(() => {}); return; }\n      // Ctrl+S = 保存（矢量草稿落成 .svg）；Shift+Ctrl+S 还是导出图片\n      if (key === \"s\" && !e.shiftKey) { e.preventDefault(); saveDocuments().catch(() => {}); return; }\n      if (key === \"s\") { e.preventDefault(); openExportDialog(); return; }\n      if (key === \"0\") { e.preventDefault(); fitView(); return; }\n      if (key === \"1\") { e.preventDefault(); if (stage) { stage.scale({ x: 1, y: 1 }); updateZoom(); saveView(); } return; }\n      if (key === \"=\" || key === \"+\") { e.preventDefault(); zoomAt(1.2); return; }\n      if (key === \"-\") { e.preventDefault(); zoomAt(1 / 1.2); return; }\n      if (key===\"d\" || (e.shiftKey && key === \"a\")) { e.preventDefault(); deselectAll(); return; }\n      if(key===\"g\"&&tool===\"pick\"&&vecSel){e.preventDefault();changeObjectGroup(e.shiftKey);return;}\n      // 图层顺序：Ctrl+] 向顶层、Ctrl+[ 向底层（与面板自顶向下的排列一致）\n      if (key === \"]\" || key === \"}\") { e.preventDefault(); moveSelected(\"up\").catch(() => {}); return; }\n      if (key === \"[\" || key === \"{\") { e.preventDefault(); moveSelected(\"down\").catch(() => {}); return; }\n      return;\n    }\n    // 对象选择：方向键微移选中图形，Delete / Backspace 删除（只对矢量层生效）\n    if (tool === \"pick\" && vecSel) {\n      if(groupBusy)return;\n      const step = e.shiftKey ? 10 : 1;\n      if (e.key === \"Delete\" || e.key === \"Backspace\") {\n        e.preventDefault();\n        deleteSelectedElement().catch(() => {});\n        return;\n      }\n      if (e.key.startsWith(\"Arrow\")) {\n        e.preventDefault();\n        const dx = e.key === \"ArrowLeft\" ? -step : e.key === \"ArrowRight\" ? step : 0;\n        const dy = e.key === \"ArrowUp\" ? -step : e.key === \"ArrowDown\" ? step : 0;\n        moveSelectedElement(dx, dy).catch(() => {});\n        return;\n      }\n    }\n    if (!tool && !cropMode && e.key.startsWith(\"Arrow\") && selectedIndex != null) {\n      const l = findLayer(selectedIndex);\n      const node = layerNodes.get(selectedIndex);\n      if (!node || !l || l.locked || l.effects?.stackAdjustment || !node.visible()) return;\n      e.preventDefault();\n      const step = e.shiftKey ? 10 : 1;\n      const dx = e.key === \"ArrowLeft\" ? -step : e.key === \"ArrowRight\" ? step : 0;\n      const dy = e.key === \"ArrowUp\" ? -step : e.key === \"ArrowDown\" ? step : 0;\n      if (standalone) pushLocalEdit();\n      node.move({ x: dx, y: dy });\n      saveLayerOffset(l.index, (l.offsetX || 0) + dx, (l.offsetY || 0) + dy);\n      imageLayer.batchDraw(); uiLayer.batchDraw();\n      return;\n    }\n    if (cropMode) {\n      // 裁剪模式：Enter 应用、方向键微调（Shift 加速）、Esc 取消\n      if (e.key === \"Enter\" || e.key === \"NumpadEnter\") { e.preventDefault(); applyCrop().catch((err) => setSendStatus(`裁剪失败：${err.message}`)); return; }\n      if (e.key.startsWith(\"Arrow\") && cropRect) {\n        e.preventDefault();\n        const step = e.shiftKey ? 10 : 1;\n        const dx = e.key === \"ArrowLeft\" ? -step : e.key === \"ArrowRight\" ? step : 0;\n        const dy = e.key === \"ArrowUp\" ? -step : e.key === \"ArrowDown\" ? step : 0;\n        cropRect = fitCropRect({ ...cropRect, x: cropRect.x + dx, y: cropRect.y + dy });\n        drawCrop(); updateCropBar();\n        return;\n      }\n    }\n    if (tool === \"shape\" && paint.shape?.kind === \"polygon\" && paint.polyPts?.length) {\n      if (e.key === \"Enter\" || e.key === \"NumpadEnter\") { e.preventDefault(); finishPolygon(); return; }\n      if (e.key === \"Escape\") {\n        e.preventDefault(); paint.polyPts = [];\n        if (paint.session) { paint.session.stroke.getContext(\"2d\").clearRect(0, 0, paint.session.w, paint.session.h); renderPaintView(); }\n        return;\n      }\n    }\n    if (e.key === \"Escape\") { if (selection||vecSel) deselectAll(); else if (tool) setTool(null); return; }\n    // Adobe 风格快捷键：V 选择/移动、H 抓手、M 矩形选区、L 多边形、B 手绘、C 裁剪；\n    // 同时保留 R/P/Q 旧别名。\n    if (key === \"v\") setTool(null);\n    else if (key === \"h\") setTool(\"pan\");\n    else if (key === \"m\" || key === \"r\") setTool(\"rect\");\n    else if (key === \"l\" || key === \"p\") setTool(\"poly\");\n    else if (key === \"q\") setTool(\"free\");\n    else if (key === \"c\") requestCrop();\n    else if (key === \"b\") setTool(\"brush\");\n    else if (key === \"e\") setTool(\"eraser\");\n    else if (key === \"u\") setTool(\"shape\");\n    else if (key === \"k\") setTool(\"fill\");\n    else if (key === \"g\") setTool(\"gradient\");\n    // T 会聚焦文字输入框：不 preventDefault 的话这个 \"t\" 会被打进文本框里\n    else if (key === \"t\") { e.preventDefault(); setTool(\"text\"); }\n    else if (key === \"a\") { e.preventDefault(); setTool(\"pick\"); }\n    else if(key===\"x\" && maskTarget){\n      maskTarget.mode=maskTarget.mode===\"hide\"?\"reveal\":\"hide\";\n      $(\"mask-mode\").value=maskTarget.mode;\n    }\n    else if (key === \"x\") swapColors();\n    else if (key === \"d\") resetColors();\n    else if (key === \"[\" || key === \"]\") {\n      if (!PAINT_TOOLS.includes(tool)) return;\n      e.preventDefault();\n      const step = (e.shiftKey ? 5 : 1) * (key === \"]\" ? 1 : -1);\n      const tip=tool===\"eraser\"?paint.eraser:paint.brush;\n      tip.size = Math.max(1, Math.min(600, tip.size + step));updateRing();\n      syncPaintInputs();\n    }\n  });\n\n  async function moveSelected(direction, targetIndex, index = selectedIndex) {\n    const doc = currentDoc();\n    if (!doc || index == null) return;\n    const ids = doc.layerIndexes;\n    const pos = ids.indexOf(index);\n    const target = targetIndex == null ? pos + (direction === \"up\" ? 1 : -1) : ids.indexOf(targetIndex);\n    if (pos < 0 || target < 0 || target >= ids.length || target === pos) return;\n    if (standalone) {\n      pushLocalEdit();\n      ids.splice(pos, 1);\n      ids.splice(target, 0, index);\n      selectedIndex = index;\n      renderLayers(); renderPanel();\n      return;\n    }\n    const r = await callTool(\"move_layer\", { index, direction, targetIndex });\n    applyState(r.structuredContent);\n  }\n\n  // 独立预览（无宿主时）：允许拖拽本地图片即时体验，不写回任何数据\n  function enableStandalone() {\n    standalone = true;\n    setSendStatus(\"独立预览 · 拖入图片体验\");\n    $(\"hint\").textContent = \"拖入本地 PNG 体验叠加预览（不依赖宿主）\";\n    const ws = $(\"workspace\");\n    ws.addEventListener(\"dragover\", (e) => { e.preventDefault(); });\n    ws.addEventListener(\"drop\", (e) => {\n      e.preventDefault();\n      importFiles(e.dataTransfer?.files).catch(() => {});\n    });\n  }\n\n  // Project library, revision browser and non-destructive layer controls.\n  const studio=$(\"studio\"), studioBody=$(\"studio-body\");\n  let studioBusy=false;\n  function studioText(tag,value,parent=studioBody){\n    const node=document.createElement(tag);\n    node.textContent=value;\n    parent.append(node);\n    return node;\n  }\n  function line(label){\n    const row=studioText(\"div\",\"\");\n    row.className=\"studio-line\";\n    if(label) studioText(\"span\",label,row);\n    return row;\n  }\n  async function studioRun(fn){\n    if(studioBusy) return;\n    studioBusy=true;\n    $(\"studio-error\").textContent=\"\";\n    try { await fn(); }\n    catch(e) { $(\"studio-error\").textContent=e.message; setSendStatus(e.message); }\n    finally { studioBusy=false; }\n  }\n  function studioButton(row,label,fn,primary=false){\n    const b=studioText(\"button\",label,row);\n    if(primary) b.className=\"primary\";\n    b.onclick=()=>studioRun(fn);\n    return b;\n  }\n  function studioPage(title){\n    studio.className=\"\";\n    studioBody.replaceChildren();\n    $(\"studio-title\").textContent=title;\n    if(!studio.open) studio.showModal();\n  }\n  $(\"studio-close\").onclick=()=>{if(!studioBusy)studio.close();};\n  studio.oncancel=e=>{if(studioBusy)e.preventDefault();};\n\n  const versions=async args=>(await callTool(\"project_versions\",args)).structuredContent;\n  async function displayRevision(args){\n    const data=await versions(args);\n    teardownPaint();\n    applyState(data);\n    studio.close();\n    setSendStatus(\"已打开「\"+data.activeDocument.name+\"」\");\n  }\n  function localTime(at){return new Date(at).toLocaleString(\"zh-CN\",{hour12:false});}\n  /** 会话项目 = Agent 会话目录里的项目，不是独立本地项目文件夹。 */\n  async function openSessionLibrary(){\n    const legacy=await rpcTool(\"bitmap_workspace\",{action:\"legacy\"});\n    await loadPixels(legacy.structuredContent);\n    applyState(legacy.structuredContent);\n    await showSessionList();\n  }\n  async function showSessionList(){\n    studioPage(\"会话项目\");\n    studioText(\"small\",\"Agent 会话目录下的项目（会话项目，不是独立本地项目）。选中一个即可切换工作台。\");\n    const r=await rpcTool(\"list_bitmap_sessions\");\n    const list=r.structuredContent?.sessions||[];\n    if(!list.length) studioText(\"p\",\"暂无会话项目。先用 Agent 生成图片，或从「打开项目」回到本地项目。\");\n    for(const item of list){\n      const row=line(item.hash.slice(0,10)+\"…\");\n      studioText(\"small\",item.imageCount+\" 张图 · \"+localTime(item.mtime)+(item.current?\" · 当前\":\"\"),row);\n      studioButton(row,\"打开\",async()=>{\n        const opened=await rpcTool(\"select_bitmap_session\",{sessionHash:item.hash});\n        await loadPixels(opened.structuredContent);\n        applyState(opened.structuredContent);\n        studio.close();\n        setSendStatus(\"已打开会话项目 \"+item.hash.slice(0,10)+\"…\");\n      },true);\n      studioButton(row,\"删除\",()=>confirmDeleteSession(item)).className=\"danger\";\n    }\n  }\n  function confirmDeleteSession(item){\n    studioPage(\"删除\"+(item.current?\"当前\":\"\")+\"会话项目？\");\n    studioText(\"p\",\"将永久删除以下目录及全部内容，包括原始图、草稿和未保存的编辑。此操作无法撤销。\");\n    studioText(\"code\",item.directory).className=\"session-path\";\n    studioText(\"p\",item.imageCount+\" 张图 · \"+localTime(item.mtime));\n    const row=line();\n    studioButton(row,\"取消\",showSessionList).focus();\n    studioButton(row,\"永久删除\",async()=>{\n      const r=await rpcTool(\"delete_bitmap_session\",{sessionHash:item.hash,stamp:item.stamp,confirm:true},60000);\n      const next=r.structuredContent;\n      if(sessionHash===item.hash || sessionHash!==next.sessionHash){\n        teardownPaint();\n        await loadPixels(next);\n        applyState(next);\n      }\n      setSendStatus(\"已删除会话项目 \"+item.hash.slice(0,10)+\"…\");\n      await showSessionList();\n    }).className=\"danger\";\n  }\n  async function openHistory(){\n    studioPage(\"历史版本 · \"+(currentDoc()?.name||\"未打开项目\"));\n    if(!currentDoc()){studioText(\"p\",\"先从项目库打开项目。\");return;}\n    const h=await versions({action:\"history\"});\n    const bar=line(\"\");\n    const name=studioText(\"input\",\"\",bar);\n    name.placeholder=\"快照名称\";name.maxLength=80;\n    studioButton(bar,\"创建快照\",async()=>{\n      await versions({action:\"snapshot\",label:name.value});\n      await openHistory();\n    },true);\n    studioText(\"small\",\"最近 100 个编辑版本。命名快照单独保留，恢复会新增一个版本。\");\n    for(const [title,items] of [[\"命名快照\",h.snapshots],[\"编辑记录\",h.versions],[\"其他分支\",h.branches]]){\n      if(!items?.length)continue;\n      studioText(\"h4\",title);\n      for(const v of items){\n        const row=line(v.label);\n        studioText(\"small\",localTime(v.at),row);\n        if(v.id===h.current) studioText(\"strong\",\"当前\",row);\n        else studioButton(row,\"恢复\",()=>displayRevision({action:\"restore\",versionId:v.id}));\n      }\n    }\n  }\n  async function studioStart(fn){\n    if(text.items.length) await bakeTexts({reason:\"save\"});\n    if(paint.session || maskTarget) setTool(null);\n    await fn();\n  }\n  $(\"library-open\").onclick=()=>studioRun(()=>studioStart(openSessionLibrary));\n\n  function maskPoints(l){\n    if(!selection?.points?.length) throw Error(\"请先在画布绘制矩形、多边形或手绘选区\");\n    let pts=selection.points;\n    if(selection.kind===\"rect\"){\n      const [[x,y],[r,b]]=pts;\n      pts=[[x,y],[r,y],[r,b],[x,b]];\n    }\n    const transform=layerNodes.get(l.index).getTransform().copy().invert();\n    return downsample(pts,600).map(([x,y])=>{\n      const p=transform.point({x,y});\n      return [p.x,p.y];\n    });\n  }\n  function showEffects(mode,focusId=null){\n    const stack=mode===\"stack\", updating=stack && focusId!=null;\n    if(stack&&flatten){flatten=false;syncVisibility();}\n    const l=findLayer(selectedIndex)||(stack?docLayers().at(-1):null);\n    if(!l || !currentDoc()?.layerIndexes.includes(l.index)) throw Error(\"请先在左侧选择目标图层\");\n    const fx=l.effects||{};\n    if(fx.stackAdjustment&&!stack&&mode!==\"mask\")throw Error(\"请选择内容图层\");\n    if(updating && l.locked)throw Error(\"请先解锁调整图层\");\n    const titles={mask:fx.stackAdjustment?\"调整图层蒙版\":\"图层蒙版\",adjust:\"图层调整\",stack:updating?\"调整图层\":\"在此层上方添加调整图层\",smart:\"智能对象\"};\n    studioPage(titles[mode]+\" · \"+l.name);\n    if(stack||mode===\"adjust\")studio.className=\"adjust-dialog\";\n    async function change(action,params={}){\n      const r=await callTool(\"layer_effects\",{index:l.index,action,...params});\n      applyState(r.structuredContent);\n      if(stack||action===\"adjust\"){studio.close();return;}\n      showEffects(mode);\n    }\n    const hasBelow=currentDoc().layerIndexes.indexOf(l.index)>0;\n    let below=!fx.stackAdjustment && !fx.clipped && (fx.mask?!!fx.mask.below:hasBelow);\n    function maskColors(owner,id){\n      const selected=!!selection?.points?.length;\n      const row=line((owner.mask?\"替换\":\"创建\")+(selected?\" · 选区\":\" · 整层\"));\n      for(const [color,label] of [[\"black\",\"黑色蒙版\"],[\"white\",\"白色蒙版\"]]){\n        const black=color===\"black\";\n        const b=studioButton(row,label,async()=>{\n          const args={index:l.index,action:\"mask\",color,...(id?{id}:{below})};\n          if(selected)args.points=maskPoints(l);\n          const r=await callTool(\"layer_effects\",args);\n          applyState(r.structuredContent);\n          studio.close();\n          if(!l.locked && layerShown(l) && (!id||owner.enabled)){\n            setTool(\"brush\",black?\"reveal\":\"hide\",id);\n            setSendStatus(label+\"已应用 · \"+(black?\"白笔恢复\":\"黑笔隐藏\")+\" · X 切换黑白笔\");\n          }else setSendStatus(\"已应用\"+label+\"，请启用调整并显示、解锁图层后涂抹\");\n        });\n        b.className=\"mask-\"+color;\n        b.title=(selected?(black?\"选区内隐藏，外部显示\":\"选区内显示，外部隐藏\"):(black?\"全部隐藏\":\"全部显示\"))+(owner.mask?\"，替换原蒙版及笔触\":\"\");\n      }\n    }\n    if(mode===\"mask\"){\n      studioText(\"small\",selection?.points?.length?\"黑色隐藏选区内、显示外部，白色相反。创建后可反相。\":\"黑色隐藏整层，白色显示整层。也可以先绘制选区。\");\n      if(!fx.stackAdjustment&&!fx.clipped&&(hasBelow||fx.mask?.below)){\n        const scope=line(\"作用范围\");\n        const select=studioText(\"select\",\"\",scope);\n        for(const [value,label] of [[\"all\",\"当前层及下方图层\"],[\"self\",\"仅当前层\"]]){\n          studioText(\"option\",label,select).value=value;\n        }\n        select.value=below?\"all\":\"self\";\n        select.onchange=()=>studioRun(async()=>{\n          below=select.value===\"all\";\n          if(fx.mask)await change(\"maskScope\",{below});\n        });\n        studioText(\"small\",\"跨层蒙版在当前图层边界内生效。切换范围保留原有笔触。\");\n      }\n      maskColors(fx);\n      const brushes=line(\"画笔\");\n      for(const [mode,label] of [[\"hide\",\"黑笔隐藏\"],[\"reveal\",\"白笔恢复\"]]){\n        studioButton(brushes,label,async()=>{\n          if(l.locked||!layerShown(l))throw Error(\"请先解锁并显示图层\");\n          if(!fx.mask && below){\n            const r=await callTool(\"layer_effects\",{index:l.index,action:\"mask\",color:mode===\"hide\"?\"white\":\"black\",below});\n            applyState(r.structuredContent);\n          }\n          studio.close();setTool(\"brush\",mode);\n        },mode===(fx.mask?.invert?\"reveal\":\"hide\"));\n      }\n      const row=line(fx.mask?(fx.mask.enabled?\"已启用\":\"已停用\"):\"尚未添加\");\n\n      if(fx.mask){\n        studioButton(row,\"反相\",()=>change(\"invertMask\"));\n        studioButton(row,fx.mask.enabled?\"停用\":\"启用\",()=>change(\"toggleMask\"));\n        studioButton(row,\"移除\",()=>change(\"removeMask\"));\n      }\n    }else if(stack || mode===\"adjust\"){\n      studioText(\"small\",stack?\"影响下方全部可见图层。每层一种调整，左侧编辑蒙版，右侧编辑参数。\":\"仅作用于当前内容图层。\");\n      let editing=updating?{values:fx.stackAdjustment}:null,frame=0,previewNode=null;\n      const groups=new Map();\n      const field=(key,element)=>{\n        if(!groups.has(key))groups.set(key,[]);\n        groups.get(key).push(element);\n        return element;\n      };\n      let kind;\n      if(stack){\n        kind=studioText(\"select\",\"\",line(\"调色参数\"));\n        for(const key of [\"brightness\",\"contrast\",\"saturation\",\"hue\",\"levels\",\"curves\"])\n          studioText(\"option\",ADJ_LABELS[key],kind).value=key;\n        kind.value=updating?Object.keys(fx.stackAdjustment)[0]:\"brightness\";\n        kind.disabled=updating;\n      }\n      let curvePts=null,curveCanvas=null,curveHint=null,curveDrag=null;\n      const schedule=()=>{if(!frame)frame=requestAnimationFrame(preview);};\n      const readLevels=()=>({\n        black:Number(levelControls.black.value)/100,\n        white:Number(levelControls.white.value)/100,\n        gamma:Number(levelControls.gamma.value)/100\n      });\n      const curveCustom=()=>{\n        if(!curvePts||curvePts.length<2)return false;\n        return curvePts.length>2||curvePts.some(([x,y])=>Math.abs(x-y)>0.002);\n      };\n      const readValues=()=>{\n        const values={...editing?.values,...Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,Number(v.value)/(k===\"hue\"?1:100)]))};\n        const lv=readLevels();\n        if(lv.black>0.0005||lv.white<0.9995||Math.abs(lv.gamma-1)>0.0005)values.levels=lv;\n        else delete values.levels;\n        if(curveCustom())values.curves=curvePts.map(([x,y])=>[Math.round(x*1000)/1000,Math.round(y*1000)/1000]).sort((a,b)=>a[0]-b[0]);\n        else delete values.curves;\n        if(stack){\n          const key=kind.value;\n          return {[key]:key===\"levels\"?lv:key===\"curves\"?(values.curves||[[0,0],[1,1]]):values[key]};\n        }\n        return values;\n      };\n      function preview(){\n        frame=0;\n        const node=layerNodes.get(l.index);\n        if(!node||!studio.open||findLayer(l.index)!==l)return;\n        const items=fx.adjustments||[],values=readValues();\n        if(stack){\n          if(updating)node.tone=values;\n          else {\n            if(!previewNode){\n              previewNode=stackToneNode({visible:true,index:-1,effects:{stackAdjustment:values}});\n              canvasGroup.add(previewNode);\n              previewNode.zIndex(node.zIndex()+1);\n            }\n            previewNode.tone=values;\n          }\n          imageLayer.batchDraw();\n          return;\n        }\n        const adjustments=editing?items.map(a=>a.id===editing.id?{...a,values}:a):[...items,{enabled:true,values}];\n        applyLayerVisual(node,{...l,effects:{...fx,adjustments}});\n        node.getLayer()?.batchDraw();\n      }\n      studio.onclose=()=>{\n        if(frame)cancelAnimationFrame(frame);\n        studio.onclose=null;\n        const node=layerNodes.get(l.index);\n        if(previewNode){previewNode.destroy();imageLayer.batchDraw();}\n        if(node && findLayer(l.index)===l){\n          if(stack){if(updating)node.tone=fx.stackAdjustment;}\n          else applyLayerVisual(node,l);\n          node.getLayer()?.batchDraw();\n        }\n      };\n      const controls={},levelControls={};\n      for(const key of [\"brightness\",\"contrast\",\"saturation\",\"hue\"]){\n        const row=field(key,line(ADJ_LABELS[key]));\n        const slider=studioText(\"input\",\"\",row);\n        const max=key===\"hue\"?180:100;\n        slider.type=\"range\";slider.min=-max;slider.max=max;slider.value=0;\n        const val=studioText(\"output\",\"0\",row);\n        slider._sync=()=>{val.textContent=slider.value+(key===\"hue\"?\"°\":\"%\");};\n        slider.oninput=()=>{slider._sync();schedule();};\n        controls[key]=slider;\n      }\n      // 色阶：黑场 / 白场 / 中间调（gamma）\n      field(\"levels\",studioText(\"h4\",\"色阶\"));\n      for(const [key,label,min,max,step,def,fmt] of [\n        [\"black\",\"黑场\",0,100,1,0,v=>Math.round(v)+\"%\"],\n        [\"white\",\"白场\",0,100,1,100,v=>Math.round(v)+\"%\"],\n        [\"gamma\",\"中间调\",20,300,5,100,v=>(v/100).toFixed(2)],\n      ]){\n        const row=field(\"levels\",line(label));\n        const slider=studioText(\"input\",\"\",row);\n        slider.type=\"range\";slider.min=min;slider.max=max;slider.step=step;slider.value=def;\n        const val=studioText(\"output\",fmt(def),row);\n        slider.oninput=()=>{val.textContent=fmt(Number(slider.value));schedule();};\n        slider._sync=()=>{val.textContent=fmt(Number(slider.value));};\n        levelControls[key]=slider;\n      }\n      // 曲线：点击加点、拖动改点、右键/双击删点；y 轴向上代表输出亮度\n      field(\"curves\",studioText(\"h4\",\"曲线\"));\n      function drawCurve(){\n        if(!curveCanvas)return;\n        const c=curveCanvas.getContext?.(\"2d\");\n        if(!c)return;\n        const W=curveCanvas.width,H=curveCanvas.height;\n        c.clearRect(0,0,W,H);\n        c.fillStyle=\"#1b1b1b\";c.fillRect(0,0,W,H);\n        c.strokeStyle=\"#333\";c.lineWidth=1;\n        for(let i=1;i<4;i++){\n          const gx=Math.round(W*i/4)+0.5,gy=Math.round(H*i/4)+0.5;\n          c.beginPath();c.moveTo(gx,0);c.lineTo(gx,H);c.stroke();\n          c.beginPath();c.moveTo(0,gy);c.lineTo(W,gy);c.stroke();\n        }\n        c.strokeStyle=\"#555\";c.setLineDash?.([4,4]);\n        c.beginPath();c.moveTo(0,H);c.lineTo(W,0);c.stroke();\n        c.setLineDash?.([]);\n        const pts=curvePts&&curvePts.length>=2?curvePts:[[0,0],[1,1]];\n        const px=x=>x*W,py=y=>H-y*H;\n        c.strokeStyle=\"#ffc94d\";c.lineWidth=2;c.beginPath();\n        for(let i=0;i<=128;i++){\n          const x=i/128,y=clamp01(evalCurve(pts,x));\n          if(i===0)c.moveTo(px(x),py(y));else c.lineTo(px(x),py(y));\n        }\n        c.stroke();\n        for(let i=0;i<pts.length;i++){\n          c.beginPath();c.arc(px(pts[i][0]),py(pts[i][1]),curveDrag?.index===i?5:4,0,Math.PI*2);\n          c.fillStyle=curveDrag?.index===i?\"#fff\":\"#ffc94d\";c.fill();\n          c.strokeStyle=\"#222\";c.lineWidth=1;c.stroke();\n        }\n        if(curveHint)curveHint.textContent=(curvePts?\"控制点 \"+(curvePts.length-2)+\" 个\":\"默认直线\")+\" · 点击添加 · 拖动调整 · 右键/双击删除\";\n      }\n      function setupCurve(canvas){\n        curveCanvas=canvas;\n        const pos=e=>{\n          const r=canvas.getBoundingClientRect();\n          return [clamp01((e.clientX-r.left)/Math.max(1,r.width)),clamp01(1-(e.clientY-r.top)/Math.max(1,r.height))];\n        };\n        const nearest=(x,y)=>{\n          if(!curvePts)return -1;\n          const r=canvas.getBoundingClientRect(),sx=r.width||canvas.width,sy=r.height||canvas.height;\n          let best=-1,bd=14;\n          curvePts.forEach((p,i)=>{\n            const d=Math.hypot((p[0]-x)*sx,(p[1]-y)*sy);\n            if(d<bd){bd=d;best=i;}\n          });\n          return best;\n        };\n        const start=e=>{\n          e.preventDefault?.();\n          const [x,y]=pos(e);\n          let idx=nearest(x,y);\n          if(idx<0){\n            if(!curvePts)curvePts=[[0,0],[1,1]];\n            const nx=Math.min(0.995,Math.max(0.005,x));\n            curvePts.push([nx,y]);\n            curvePts.sort((a,b)=>a[0]-b[0]);\n            idx=curvePts.findIndex(p=>p[0]===nx&&p[1]===y);\n          }\n          curveDrag={index:idx,pointerId:e.pointerId};\n          canvas.setPointerCapture?.(e.pointerId);\n          drawCurve();\n        };\n        const move=e=>{\n          if(!curveDrag||!curvePts)return;\n          const i=curveDrag.index,[x,y]=pos(e),p=curvePts[i];\n          if(i===0||i===curvePts.length-1){\n            p[1]=y; // 端点 x 固定 0 / 1，只改输出\n          }else{\n            const min=curvePts[i-1][0]+0.004,max=curvePts[i+1][0]-0.004;\n            p[0]=Math.min(max,Math.max(min,x));\n            p[1]=y;\n          }\n          drawCurve();schedule();\n        };\n        const end=e=>{\n          if(!curveDrag)return;\n          curveDrag=null;\n          canvas.releasePointerCapture?.(e.pointerId);\n          drawCurve();schedule();\n        };\n        const removeAt=e=>{\n          if(!curvePts||curvePts.length<=2)return false;\n          const [x,y]=pos(e);\n          const idx=nearest(x,y);\n          if(idx<=0||idx>=curvePts.length-1)return false;\n          curvePts.splice(idx,1);\n          drawCurve();schedule();\n          return true;\n        };\n        canvas.addEventListener?.(\"pointerdown\",start);\n        canvas.addEventListener?.(\"pointermove\",move);\n        canvas.addEventListener?.(\"pointerup\",end);\n        canvas.addEventListener?.(\"pointercancel\",end);\n        canvas.addEventListener?.(\"dblclick\",e=>{e.preventDefault?.();removeAt(e);});\n        canvas.addEventListener?.(\"contextmenu\",e=>{if(removeAt(e))e.preventDefault?.();});\n      }\n      const curveWrap=studioText(\"div\",\"\");\n      curveWrap.className=\"curve-wrap\";\n      curveCanvas=document.createElement(\"canvas\");\n      curveCanvas.className=\"curve-editor\";\n      curveCanvas.width=288;curveCanvas.height=168;\n      curveWrap.append(curveCanvas);\n      field(\"curves\",curveWrap);\n      const curveRow=field(\"curves\",line(\"\"));\n      curveHint=studioText(\"small\",\"\",curveRow);\n      curveHint.className=\"curve-hint\";\n      studioButton(curveRow,\"重置曲线\",()=>{curvePts=null;drawCurve();schedule();});\n      setupCurve(curveCanvas);\n      drawCurve();\n      const syncAdjustInputs=()=>{\n        const v=editing?.values||{};\n        for(const [k,c] of Object.entries(controls)){c.value=Math.round((v[k]||0)*(k===\"hue\"?1:100));c._sync?.();}\n        const lv=v.levels||{black:0,white:1,gamma:1};\n        levelControls.black.value=Math.round((lv.black??0)*100);\n        levelControls.white.value=Math.round((lv.white??1)*100);\n        levelControls.gamma.value=Math.round((lv.gamma??1)*100);\n        for(const c of Object.values(levelControls))c._sync?.();\n        curvePts=v.curves?v.curves.map(p=>[Number(p[0])||0,Number(p[1])||0]):null;\n        drawCurve();schedule();\n      };\n      if(stack){\n        kind.onchange=()=>{\n          for(const [key,elements] of groups)for(const el of elements)el.hidden=key!==kind.value;\n          schedule();\n        };\n        syncAdjustInputs();kind.onchange();\n        studioButton(line(\"\"),updating?\"保存参数\":\"添加调整图层\",()=>change(updating?\"setAdjustmentLayer\":\"addAdjustmentLayer\",{values:readValues()}),true);\n        return;\n      }\n      const add=studioButton(line(\"\"),\"添加本层调整\",()=>change(\"adjust\",{\n        ...(editing?{id:editing.id}:{}),\n        values:readValues()\n      }),true);\n      for(const [i,item] of (fx.adjustments||[]).entries()){\n        const row=line(\"调整 \"+(i+1)+\" · \"+adjustmentLabels(item.values).join(\" \"));\n        function editItem(){\n          editing=item;add.textContent=\"更新调整 \"+(i+1);\n          syncAdjustInputs();\n        }\n        studioButton(row,\"编辑\",editItem);\n        if(item.id===focusId)editItem();\n        maskColors(item,item.id);\n        if(item.mask){\n          studioButton(row,\"反相蒙版\",()=>change(\"invertMask\",{id:item.id}));\n          studioButton(row,item.mask.enabled?\"停用蒙版\":\"启用蒙版\",()=>change(\"toggleMask\",{id:item.id}));\n          studioButton(row,\"重置蒙版\",()=>change(\"removeMask\",{id:item.id}));\n        }\n        studioButton(row,item.enabled?\"停用\":\"启用\",()=>change(\"toggleAdjustment\",{id:item.id}));\n        studioButton(row,\"移除\",()=>change(\"removeAdjustment\",{id:item.id}));\n      }\n    }else{\n      studioText(\"small\",\"保留转换时的原件。替换内容后仍可恢复原件，图层位置和效果保留。\");\n      const row=line(fx.original?\"原件已保护\":\"普通图层\");\n      if(!fx.original) studioButton(row,\"转为智能对象\",()=>change(\"smart\"),true);\n      else {\n        const input=studioText(\"input\",\"\",row);\n        input.type=\"file\";input.accept=\"image/png,image/jpeg,image/webp\";input.hidden=true;\n        input.onchange=()=>studioRun(async()=>{\n          const file=input.files[0]; if(!file)return;\n          const r=await callTool(\"replace_layer_image\",{index:l.index,dataUrl:await readFileAsDataUrl(file)});\n          applyState(r.structuredContent);showEffects(mode);\n        });\n        studioButton(row,\"替换内容\",()=>input.click(),true);\n        studioButton(row,\"恢复原件\",()=>change(\"restoreOriginal\"));\n        studioButton(row,\"解除保护\",()=>change(\"detach\"));\n      }\n    }\n  }\n  for(const mode of [\"mask\",\"adjust\",\"stack\",\"smart\"]) $(\"fx-\"+mode).onclick=()=>studioRun(()=>studioStart(()=>showEffects(mode)));\n\n  boot();\n})();\n\n";
// vendor/konva.min.js?raw
var konva_min_default = "!function(t,e){\"object\"==typeof exports&&\"undefined\"!=typeof module?module.exports=e():\"function\"==typeof define&&define.amd?define(e):(t=\"undefined\"!=typeof globalThis?globalThis:t||self).Konva=e()}(this,(function(){\"use strict\";\n/*\n   * Konva JavaScript Framework v9.3.22\n   * http://konvajs.org/\n   * Licensed under the MIT\n   * Date: Tue Jul 08 2025\n   *\n   * Original work Copyright (C) 2011 - 2013 by Eric Rowell (KineticJS)\n   * Modified work Copyright (C) 2014 - present by Anton Lavrenov (Konva)\n   *\n   * @license\n   */const t=Math.PI/180;const e=\"undefined\"!=typeof global?global:\"undefined\"!=typeof window?window:\"undefined\"!=typeof WorkerGlobalScope?self:{},i={_global:e,version:\"9.3.22\",isBrowser:\"undefined\"!=typeof window&&(\"[object Window]\"==={}.toString.call(window)||\"[object global]\"==={}.toString.call(window)),isUnminified:/param/.test(function(t){}.toString()),dblClickWindow:400,getAngle:e=>i.angleDeg?e*t:e,enableTrace:!1,pointerEventsEnabled:!0,autoDrawEnabled:!0,hitOnDragEnabled:!1,capturePointerEventsEnabled:!1,_mouseListenClick:!1,_touchListenClick:!1,_pointerListenClick:!1,_mouseInDblClickWindow:!1,_touchInDblClickWindow:!1,_pointerInDblClickWindow:!1,_mouseDblClickPointerId:null,_touchDblClickPointerId:null,_pointerDblClickPointerId:null,_fixTextRendering:!1,pixelRatio:\"undefined\"!=typeof window&&window.devicePixelRatio||1,dragDistance:3,angleDeg:!0,showWarnings:!0,dragButtons:[0,1],isDragging:()=>i.DD.isDragging,isTransforming(){var t;return null===(t=i.Transformer)||void 0===t?void 0:t.isTransforming()},isDragReady:()=>!!i.DD.node,releaseCanvasOnDestroy:!0,document:e.document,_injectGlobal(t){e.Konva=t}},n=t=>{i[t.prototype.getClassName()]=t};i._injectGlobal(i);class s{constructor(t=[1,0,0,1,0,0]){this.dirty=!1,this.m=t&&t.slice()||[1,0,0,1,0,0]}reset(){this.m[0]=1,this.m[1]=0,this.m[2]=0,this.m[3]=1,this.m[4]=0,this.m[5]=0}copy(){return new s(this.m)}copyInto(t){t.m[0]=this.m[0],t.m[1]=this.m[1],t.m[2]=this.m[2],t.m[3]=this.m[3],t.m[4]=this.m[4],t.m[5]=this.m[5]}point(t){const e=this.m;return{x:e[0]*t.x+e[2]*t.y+e[4],y:e[1]*t.x+e[3]*t.y+e[5]}}translate(t,e){return this.m[4]+=this.m[0]*t+this.m[2]*e,this.m[5]+=this.m[1]*t+this.m[3]*e,this}scale(t,e){return this.m[0]*=t,this.m[1]*=t,this.m[2]*=e,this.m[3]*=e,this}rotate(t){const e=Math.cos(t),i=Math.sin(t),n=this.m[0]*e+this.m[2]*i,s=this.m[1]*e+this.m[3]*i,r=this.m[0]*-i+this.m[2]*e,a=this.m[1]*-i+this.m[3]*e;return this.m[0]=n,this.m[1]=s,this.m[2]=r,this.m[3]=a,this}getTranslation(){return{x:this.m[4],y:this.m[5]}}skew(t,e){const i=this.m[0]+this.m[2]*e,n=this.m[1]+this.m[3]*e,s=this.m[2]+this.m[0]*t,r=this.m[3]+this.m[1]*t;return this.m[0]=i,this.m[1]=n,this.m[2]=s,this.m[3]=r,this}multiply(t){const e=this.m[0]*t.m[0]+this.m[2]*t.m[1],i=this.m[1]*t.m[0]+this.m[3]*t.m[1],n=this.m[0]*t.m[2]+this.m[2]*t.m[3],s=this.m[1]*t.m[2]+this.m[3]*t.m[3],r=this.m[0]*t.m[4]+this.m[2]*t.m[5]+this.m[4],a=this.m[1]*t.m[4]+this.m[3]*t.m[5]+this.m[5];return this.m[0]=e,this.m[1]=i,this.m[2]=n,this.m[3]=s,this.m[4]=r,this.m[5]=a,this}invert(){const t=1/(this.m[0]*this.m[3]-this.m[1]*this.m[2]),e=this.m[3]*t,i=-this.m[1]*t,n=-this.m[2]*t,s=this.m[0]*t,r=t*(this.m[2]*this.m[5]-this.m[3]*this.m[4]),a=t*(this.m[1]*this.m[4]-this.m[0]*this.m[5]);return this.m[0]=e,this.m[1]=i,this.m[2]=n,this.m[3]=s,this.m[4]=r,this.m[5]=a,this}getMatrix(){return this.m}decompose(){const t=this.m[0],e=this.m[1],i=this.m[2],n=this.m[3],s=t*n-e*i,r={x:this.m[4],y:this.m[5],rotation:0,scaleX:0,scaleY:0,skewX:0,skewY:0};if(0!=t||0!=e){const a=Math.sqrt(t*t+e*e);r.rotation=e>0?Math.acos(t/a):-Math.acos(t/a),r.scaleX=a,r.scaleY=s/a,r.skewX=(t*i+e*n)/s,r.skewY=0}else if(0!=i||0!=n){const a=Math.sqrt(i*i+n*n);r.rotation=Math.PI/2-(n>0?Math.acos(-i/a):-Math.acos(i/a)),r.scaleX=s/a,r.scaleY=a,r.skewX=0,r.skewY=(t*i+e*n)/s}return r.rotation=g._getRotation(r.rotation),r}}const r=Math.PI/180,a=180/Math.PI,o=\"Konva error: \",h={aliceblue:[240,248,255],antiquewhite:[250,235,215],aqua:[0,255,255],aquamarine:[127,255,212],azure:[240,255,255],beige:[245,245,220],bisque:[255,228,196],black:[0,0,0],blanchedalmond:[255,235,205],blue:[0,0,255],blueviolet:[138,43,226],brown:[165,42,42],burlywood:[222,184,135],cadetblue:[95,158,160],chartreuse:[127,255,0],chocolate:[210,105,30],coral:[255,127,80],cornflowerblue:[100,149,237],cornsilk:[255,248,220],crimson:[220,20,60],cyan:[0,255,255],darkblue:[0,0,139],darkcyan:[0,139,139],darkgoldenrod:[184,132,11],darkgray:[169,169,169],darkgreen:[0,100,0],darkgrey:[169,169,169],darkkhaki:[189,183,107],darkmagenta:[139,0,139],darkolivegreen:[85,107,47],darkorange:[255,140,0],darkorchid:[153,50,204],darkred:[139,0,0],darksalmon:[233,150,122],darkseagreen:[143,188,143],darkslateblue:[72,61,139],darkslategray:[47,79,79],darkslategrey:[47,79,79],darkturquoise:[0,206,209],darkviolet:[148,0,211],deeppink:[255,20,147],deepskyblue:[0,191,255],dimgray:[105,105,105],dimgrey:[105,105,105],dodgerblue:[30,144,255],firebrick:[178,34,34],floralwhite:[255,255,240],forestgreen:[34,139,34],fuchsia:[255,0,255],gainsboro:[220,220,220],ghostwhite:[248,248,255],gold:[255,215,0],goldenrod:[218,165,32],gray:[128,128,128],green:[0,128,0],greenyellow:[173,255,47],grey:[128,128,128],honeydew:[240,255,240],hotpink:[255,105,180],indianred:[205,92,92],indigo:[75,0,130],ivory:[255,255,240],khaki:[240,230,140],lavender:[230,230,250],lavenderblush:[255,240,245],lawngreen:[124,252,0],lemonchiffon:[255,250,205],lightblue:[173,216,230],lightcoral:[240,128,128],lightcyan:[224,255,255],lightgoldenrodyellow:[250,250,210],lightgray:[211,211,211],lightgreen:[144,238,144],lightgrey:[211,211,211],lightpink:[255,182,193],lightsalmon:[255,160,122],lightseagreen:[32,178,170],lightskyblue:[135,206,250],lightslategray:[119,136,153],lightslategrey:[119,136,153],lightsteelblue:[176,196,222],lightyellow:[255,255,224],lime:[0,255,0],limegreen:[50,205,50],linen:[250,240,230],magenta:[255,0,255],maroon:[128,0,0],mediumaquamarine:[102,205,170],mediumblue:[0,0,205],mediumorchid:[186,85,211],mediumpurple:[147,112,219],mediumseagreen:[60,179,113],mediumslateblue:[123,104,238],mediumspringgreen:[0,250,154],mediumturquoise:[72,209,204],mediumvioletred:[199,21,133],midnightblue:[25,25,112],mintcream:[245,255,250],mistyrose:[255,228,225],moccasin:[255,228,181],navajowhite:[255,222,173],navy:[0,0,128],oldlace:[253,245,230],olive:[128,128,0],olivedrab:[107,142,35],orange:[255,165,0],orangered:[255,69,0],orchid:[218,112,214],palegoldenrod:[238,232,170],palegreen:[152,251,152],paleturquoise:[175,238,238],palevioletred:[219,112,147],papayawhip:[255,239,213],peachpuff:[255,218,185],peru:[205,133,63],pink:[255,192,203],plum:[221,160,203],powderblue:[176,224,230],purple:[128,0,128],rebeccapurple:[102,51,153],red:[255,0,0],rosybrown:[188,143,143],royalblue:[65,105,225],saddlebrown:[139,69,19],salmon:[250,128,114],sandybrown:[244,164,96],seagreen:[46,139,87],seashell:[255,245,238],sienna:[160,82,45],silver:[192,192,192],skyblue:[135,206,235],slateblue:[106,90,205],slategray:[119,128,144],slategrey:[119,128,144],snow:[255,255,250],springgreen:[0,255,127],steelblue:[70,130,180],tan:[210,180,140],teal:[0,128,128],thistle:[216,191,216],transparent:[255,255,255,0],tomato:[255,99,71],turquoise:[64,224,208],violet:[238,130,238],wheat:[245,222,179],white:[255,255,255],whitesmoke:[245,245,245],yellow:[255,255,0],yellowgreen:[154,205,5]},l=/rgb\\((\\d{1,3}),(\\d{1,3}),(\\d{1,3})\\)/;let d=[];const c=\"undefined\"!=typeof requestAnimationFrame&&requestAnimationFrame||function(t){setTimeout(t,60)},g={_isElement:t=>!(!t||1!=t.nodeType),_isFunction:t=>!!(t&&t.constructor&&t.call&&t.apply),_isPlainObject:t=>!!t&&t.constructor===Object,_isArray:t=>\"[object Array]\"===Object.prototype.toString.call(t),_isNumber:t=>\"[object Number]\"===Object.prototype.toString.call(t)&&!isNaN(t)&&isFinite(t),_isString:t=>\"[object String]\"===Object.prototype.toString.call(t),_isBoolean:t=>\"[object Boolean]\"===Object.prototype.toString.call(t),isObject:t=>t instanceof Object,isValidSelector(t){if(\"string\"!=typeof t)return!1;const e=t[0];return\"#\"===e||\".\"===e||e===e.toUpperCase()},_sign:t=>0===t||t>0?1:-1,requestAnimFrame(t){d.push(t),1===d.length&&c((function(){const t=d;d=[],t.forEach((function(t){t()}))}))},createCanvasElement(){const t=document.createElement(\"canvas\");try{t.style=t.style||{}}catch(t){}return t},createImageElement:()=>document.createElement(\"img\"),_isInDocument(t){for(;t=t.parentNode;)if(t==document)return!0;return!1},_urlToImage(t,e){const i=g.createImageElement();i.onload=function(){e(i)},i.src=t},_rgbToHex:(t,e,i)=>((1<<24)+(t<<16)+(e<<8)+i).toString(16).slice(1),_hexToRgb(t){t=t.replace(\"#\",\"\");const e=parseInt(t,16);return{r:e>>16&255,g:e>>8&255,b:255&e}},getRandomColor(){let t=(16777215*Math.random()|0).toString(16);for(;t.length<6;)t=\"0\"+t;return\"#\"+t},getRGB(t){let e;return t in h?(e=h[t],{r:e[0],g:e[1],b:e[2]}):\"#\"===t[0]?this._hexToRgb(t.substring(1)):\"rgb(\"===t.substr(0,4)?(e=l.exec(t.replace(/ /g,\"\")),{r:parseInt(e[1],10),g:parseInt(e[2],10),b:parseInt(e[3],10)}):{r:0,g:0,b:0}},colorToRGBA:t=>(t=t||\"black\",g._namedColorToRBA(t)||g._hex3ColorToRGBA(t)||g._hex4ColorToRGBA(t)||g._hex6ColorToRGBA(t)||g._hex8ColorToRGBA(t)||g._rgbColorToRGBA(t)||g._rgbaColorToRGBA(t)||g._hslColorToRGBA(t)),_namedColorToRBA(t){const e=h[t.toLowerCase()];return e?{r:e[0],g:e[1],b:e[2],a:1}:null},_rgbColorToRGBA(t){if(0===t.indexOf(\"rgb(\")){const e=(t=t.match(/rgb\\(([^)]+)\\)/)[1]).split(/ *, */).map(Number);return{r:e[0],g:e[1],b:e[2],a:1}}},_rgbaColorToRGBA(t){if(0===t.indexOf(\"rgba(\")){const e=(t=t.match(/rgba\\(([^)]+)\\)/)[1]).split(/ *, */).map(((t,e)=>\"%\"===t.slice(-1)?3===e?parseInt(t)/100:parseInt(t)/100*255:Number(t)));return{r:e[0],g:e[1],b:e[2],a:e[3]}}},_hex8ColorToRGBA(t){if(\"#\"===t[0]&&9===t.length)return{r:parseInt(t.slice(1,3),16),g:parseInt(t.slice(3,5),16),b:parseInt(t.slice(5,7),16),a:parseInt(t.slice(7,9),16)/255}},_hex6ColorToRGBA(t){if(\"#\"===t[0]&&7===t.length)return{r:parseInt(t.slice(1,3),16),g:parseInt(t.slice(3,5),16),b:parseInt(t.slice(5,7),16),a:1}},_hex4ColorToRGBA(t){if(\"#\"===t[0]&&5===t.length)return{r:parseInt(t[1]+t[1],16),g:parseInt(t[2]+t[2],16),b:parseInt(t[3]+t[3],16),a:parseInt(t[4]+t[4],16)/255}},_hex3ColorToRGBA(t){if(\"#\"===t[0]&&4===t.length)return{r:parseInt(t[1]+t[1],16),g:parseInt(t[2]+t[2],16),b:parseInt(t[3]+t[3],16),a:1}},_hslColorToRGBA(t){if(/hsl\\((\\d+),\\s*([\\d.]+)%,\\s*([\\d.]+)%\\)/g.test(t)){const[e,...i]=/hsl\\((\\d+),\\s*([\\d.]+)%,\\s*([\\d.]+)%\\)/g.exec(t),n=Number(i[0])/360,s=Number(i[1])/100,r=Number(i[2])/100;let a,o,h;if(0===s)return h=255*r,{r:Math.round(h),g:Math.round(h),b:Math.round(h),a:1};a=r<.5?r*(1+s):r+s-r*s;const l=2*r-a,d=[0,0,0];for(let t=0;t<3;t++)o=n+1/3*-(t-1),o<0&&o++,o>1&&o--,h=6*o<1?l+6*(a-l)*o:2*o<1?a:3*o<2?l+(a-l)*(2/3-o)*6:l,d[t]=255*h;return{r:Math.round(d[0]),g:Math.round(d[1]),b:Math.round(d[2]),a:1}}},haveIntersection:(t,e)=>!(e.x>t.x+t.width||e.x+e.width<t.x||e.y>t.y+t.height||e.y+e.height<t.y),cloneObject(t){const e={};for(const i in t)this._isPlainObject(t[i])?e[i]=this.cloneObject(t[i]):this._isArray(t[i])?e[i]=this.cloneArray(t[i]):e[i]=t[i];return e},cloneArray:t=>t.slice(0),degToRad:t=>t*r,radToDeg:t=>t*a,_degToRad:t=>(g.warn(\"Util._degToRad is removed. Please use public Util.degToRad instead.\"),g.degToRad(t)),_radToDeg:t=>(g.warn(\"Util._radToDeg is removed. Please use public Util.radToDeg instead.\"),g.radToDeg(t)),_getRotation:t=>i.angleDeg?g.radToDeg(t):t,_capitalize:t=>t.charAt(0).toUpperCase()+t.slice(1),throw(t){throw new Error(o+t)},error(t){console.error(o+t)},warn(t){i.showWarnings&&console.warn(\"Konva warning: \"+t)},each(t,e){for(const i in t)e(i,t[i])},_inRange:(t,e,i)=>e<=t&&t<i,_getProjectionToSegment(t,e,i,n,s,r){let a,o,h;const l=(t-i)*(t-i)+(e-n)*(e-n);if(0==l)a=t,o=e,h=(s-i)*(s-i)+(r-n)*(r-n);else{const d=((s-t)*(i-t)+(r-e)*(n-e))/l;d<0?(a=t,o=e,h=(t-s)*(t-s)+(e-r)*(e-r)):d>1?(a=i,o=n,h=(i-s)*(i-s)+(n-r)*(n-r)):(a=t+d*(i-t),o=e+d*(n-e),h=(a-s)*(a-s)+(o-r)*(o-r))}return[a,o,h]},_getProjectionToLine(t,e,i){const n=g.cloneObject(t);let s=Number.MAX_VALUE;return e.forEach((function(r,a){if(!i&&a===e.length-1)return;const o=e[(a+1)%e.length],h=g._getProjectionToSegment(r.x,r.y,o.x,o.y,t.x,t.y),l=h[0],d=h[1],c=h[2];c<s&&(n.x=l,n.y=d,s=c)})),n},_prepareArrayForTween(t,e,i){const n=[],s=[];if(t.length>e.length){const i=e;e=t,t=i}for(let e=0;e<t.length;e+=2)n.push({x:t[e],y:t[e+1]});for(let t=0;t<e.length;t+=2)s.push({x:e[t],y:e[t+1]});const r=[];return s.forEach((function(t){const e=g._getProjectionToLine(t,n,i);r.push(e.x),r.push(e.y)})),r},_prepareToStringify(t){let e;t.visitedByCircularReferenceRemoval=!0;for(const i in t)if(t.hasOwnProperty(i)&&t[i]&&\"object\"==typeof t[i])if(e=Object.getOwnPropertyDescriptor(t,i),t[i].visitedByCircularReferenceRemoval||g._isElement(t[i])){if(!e.configurable)return null;delete t[i]}else if(null===g._prepareToStringify(t[i])){if(!e.configurable)return null;delete t[i]}return delete t.visitedByCircularReferenceRemoval,t},_assign(t,e){for(const i in e)t[i]=e[i];return t},_getFirstPointerId:t=>t.touches?t.changedTouches[0].identifier:t.pointerId||999,releaseCanvas(...t){i.releaseCanvasOnDestroy&&t.forEach((t=>{t.width=0,t.height=0}))},drawRoundedRectPath(t,e,i,n){let s=0,r=0,a=0,o=0;\"number\"==typeof n?s=r=a=o=Math.min(n,e/2,i/2):(s=Math.min(n[0]||0,e/2,i/2),r=Math.min(n[1]||0,e/2,i/2),o=Math.min(n[2]||0,e/2,i/2),a=Math.min(n[3]||0,e/2,i/2)),t.moveTo(s,0),t.lineTo(e-r,0),t.arc(e-r,r,r,3*Math.PI/2,0,!1),t.lineTo(e,i-o),t.arc(e-o,i-o,o,0,Math.PI/2,!1),t.lineTo(a,i),t.arc(a,i-a,a,Math.PI/2,Math.PI,!1),t.lineTo(0,s),t.arc(s,s,s,Math.PI,3*Math.PI/2,!1)}};const u=[\"arc\",\"arcTo\",\"beginPath\",\"bezierCurveTo\",\"clearRect\",\"clip\",\"closePath\",\"createLinearGradient\",\"createPattern\",\"createRadialGradient\",\"drawImage\",\"ellipse\",\"fill\",\"fillText\",\"getImageData\",\"createImageData\",\"lineTo\",\"moveTo\",\"putImageData\",\"quadraticCurveTo\",\"rect\",\"roundRect\",\"restore\",\"rotate\",\"save\",\"scale\",\"setLineDash\",\"setTransform\",\"stroke\",\"strokeText\",\"transform\",\"translate\"];class f{constructor(t){this.canvas=t,i.enableTrace&&(this.traceArr=[],this._enableTrace())}fillShape(t){t.fillEnabled()&&this._fill(t)}_fill(t){}strokeShape(t){t.hasStroke()&&this._stroke(t)}_stroke(t){}fillStrokeShape(t){t.attrs.fillAfterStrokeEnabled?(this.strokeShape(t),this.fillShape(t)):(this.fillShape(t),this.strokeShape(t))}getTrace(t,e){let i,n,s,r,a=this.traceArr,o=a.length,h=\"\";for(i=0;i<o;i++)n=a[i],s=n.method,s?(r=n.args,h+=s,t?h+=\"()\":g._isArray(r[0])?h+=\"([\"+r.join(\",\")+\"])\":(e&&(r=r.map((t=>\"number\"==typeof t?Math.floor(t):t))),h+=\"(\"+r.join(\",\")+\")\")):(h+=n.property,t||(h+=\"=\"+n.val)),h+=\";\";return h}clearTrace(){this.traceArr=[]}_trace(t){let e,i=this.traceArr;i.push(t),e=i.length,e>=100&&i.shift()}reset(){const t=this.getCanvas().getPixelRatio();this.setTransform(1*t,0,0,1*t,0,0)}getCanvas(){return this.canvas}clear(t){const e=this.getCanvas();t?this.clearRect(t.x||0,t.y||0,t.width||0,t.height||0):this.clearRect(0,0,e.getWidth()/e.pixelRatio,e.getHeight()/e.pixelRatio)}_applyLineCap(t){const e=t.attrs.lineCap;e&&this.setAttr(\"lineCap\",e)}_applyOpacity(t){const e=t.getAbsoluteOpacity();1!==e&&this.setAttr(\"globalAlpha\",e)}_applyLineJoin(t){const e=t.attrs.lineJoin;e&&this.setAttr(\"lineJoin\",e)}setAttr(t,e){this._context[t]=e}arc(t,e,i,n,s,r){this._context.arc(t,e,i,n,s,r)}arcTo(t,e,i,n,s){this._context.arcTo(t,e,i,n,s)}beginPath(){this._context.beginPath()}bezierCurveTo(t,e,i,n,s,r){this._context.bezierCurveTo(t,e,i,n,s,r)}clearRect(t,e,i,n){this._context.clearRect(t,e,i,n)}clip(...t){this._context.clip.apply(this._context,t)}closePath(){this._context.closePath()}createImageData(t,e){const i=arguments;return 2===i.length?this._context.createImageData(t,e):1===i.length?this._context.createImageData(t):void 0}createLinearGradient(t,e,i,n){return this._context.createLinearGradient(t,e,i,n)}createPattern(t,e){return this._context.createPattern(t,e)}createRadialGradient(t,e,i,n,s,r){return this._context.createRadialGradient(t,e,i,n,s,r)}drawImage(t,e,i,n,s,r,a,o,h){const l=arguments,d=this._context;3===l.length?d.drawImage(t,e,i):5===l.length?d.drawImage(t,e,i,n,s):9===l.length&&d.drawImage(t,e,i,n,s,r,a,o,h)}ellipse(t,e,i,n,s,r,a,o){this._context.ellipse(t,e,i,n,s,r,a,o)}isPointInPath(t,e,i,n){return i?this._context.isPointInPath(i,t,e,n):this._context.isPointInPath(t,e,n)}fill(...t){this._context.fill.apply(this._context,t)}fillRect(t,e,i,n){this._context.fillRect(t,e,i,n)}strokeRect(t,e,i,n){this._context.strokeRect(t,e,i,n)}fillText(t,e,i,n){n?this._context.fillText(t,e,i,n):this._context.fillText(t,e,i)}measureText(t){return this._context.measureText(t)}getImageData(t,e,i,n){return this._context.getImageData(t,e,i,n)}lineTo(t,e){this._context.lineTo(t,e)}moveTo(t,e){this._context.moveTo(t,e)}rect(t,e,i,n){this._context.rect(t,e,i,n)}roundRect(t,e,i,n,s){this._context.roundRect(t,e,i,n,s)}putImageData(t,e,i){this._context.putImageData(t,e,i)}quadraticCurveTo(t,e,i,n){this._context.quadraticCurveTo(t,e,i,n)}restore(){this._context.restore()}rotate(t){this._context.rotate(t)}save(){this._context.save()}scale(t,e){this._context.scale(t,e)}setLineDash(t){this._context.setLineDash?this._context.setLineDash(t):\"mozDash\"in this._context?this._context.mozDash=t:\"webkitLineDash\"in this._context&&(this._context.webkitLineDash=t)}getLineDash(){return this._context.getLineDash()}setTransform(t,e,i,n,s,r){this._context.setTransform(t,e,i,n,s,r)}stroke(t){t?this._context.stroke(t):this._context.stroke()}strokeText(t,e,i,n){this._context.strokeText(t,e,i,n)}transform(t,e,i,n,s,r){this._context.transform(t,e,i,n,s,r)}translate(t,e){this._context.translate(t,e)}_enableTrace(){let t,e,i=this,n=u.length,s=this.setAttr;const r=function(t){let n,s=i[t];i[t]=function(){return e=function(t){const e=[],i=t.length,n=g;for(let s=0;s<i;s++){let i=t[s];n._isNumber(i)?i=Math.round(1e3*i)/1e3:n._isString(i)||(i+=\"\"),e.push(i)}return e}(Array.prototype.slice.call(arguments,0)),n=s.apply(i,arguments),i._trace({method:t,args:e}),n}};for(t=0;t<n;t++)r(u[t]);i.setAttr=function(){s.apply(i,arguments);const t=arguments[0];let e=arguments[1];\"shadowOffsetX\"!==t&&\"shadowOffsetY\"!==t&&\"shadowBlur\"!==t||(e/=this.canvas.getPixelRatio()),i._trace({property:t,val:e})}}_applyGlobalCompositeOperation(t){const e=t.attrs.globalCompositeOperation;!e||\"source-over\"===e||this.setAttr(\"globalCompositeOperation\",e)}}[\"fillStyle\",\"strokeStyle\",\"shadowColor\",\"shadowBlur\",\"shadowOffsetX\",\"shadowOffsetY\",\"letterSpacing\",\"lineCap\",\"lineDashOffset\",\"lineJoin\",\"lineWidth\",\"miterLimit\",\"direction\",\"font\",\"textAlign\",\"textBaseline\",\"globalAlpha\",\"globalCompositeOperation\",\"imageSmoothingEnabled\"].forEach((function(t){Object.defineProperty(f.prototype,t,{get(){return this._context[t]},set(e){this._context[t]=e}})}));class p extends f{constructor(t,{willReadFrequently:e=!1}={}){super(t),this._context=t._canvas.getContext(\"2d\",{willReadFrequently:e})}_fillColor(t){const e=t.fill();this.setAttr(\"fillStyle\",e),t._fillFunc(this)}_fillPattern(t){this.setAttr(\"fillStyle\",t._getFillPattern()),t._fillFunc(this)}_fillLinearGradient(t){const e=t._getLinearGradient();e&&(this.setAttr(\"fillStyle\",e),t._fillFunc(this))}_fillRadialGradient(t){const e=t._getRadialGradient();e&&(this.setAttr(\"fillStyle\",e),t._fillFunc(this))}_fill(t){const e=t.fill(),i=t.getFillPriority();if(e&&\"color\"===i)return void this._fillColor(t);const n=t.getFillPatternImage();if(n&&\"pattern\"===i)return void this._fillPattern(t);const s=t.getFillLinearGradientColorStops();if(s&&\"linear-gradient\"===i)return void this._fillLinearGradient(t);const r=t.getFillRadialGradientColorStops();r&&\"radial-gradient\"===i?this._fillRadialGradient(t):e?this._fillColor(t):n?this._fillPattern(t):s?this._fillLinearGradient(t):r&&this._fillRadialGradient(t)}_strokeLinearGradient(t){const e=t.getStrokeLinearGradientStartPoint(),i=t.getStrokeLinearGradientEndPoint(),n=t.getStrokeLinearGradientColorStops(),s=this.createLinearGradient(e.x,e.y,i.x,i.y);if(n){for(let t=0;t<n.length;t+=2)s.addColorStop(n[t],n[t+1]);this.setAttr(\"strokeStyle\",s)}}_stroke(t){const e=t.dash(),i=t.getStrokeScaleEnabled();if(t.hasStroke()){if(!i){this.save();const t=this.getCanvas().getPixelRatio();this.setTransform(t,0,0,t,0,0)}this._applyLineCap(t),e&&t.dashEnabled()&&(this.setLineDash(e),this.setAttr(\"lineDashOffset\",t.dashOffset())),this.setAttr(\"lineWidth\",t.strokeWidth()),t.getShadowForStrokeEnabled()||this.setAttr(\"shadowColor\",\"rgba(0,0,0,0)\");t.getStrokeLinearGradientColorStops()?this._strokeLinearGradient(t):this.setAttr(\"strokeStyle\",t.stroke()),t._strokeFunc(this),i||this.restore()}}_applyShadow(t){var e,i,n;const s=null!==(e=t.getShadowRGBA())&&void 0!==e?e:\"black\",r=null!==(i=t.getShadowBlur())&&void 0!==i?i:5,a=null!==(n=t.getShadowOffset())&&void 0!==n?n:{x:0,y:0},o=t.getAbsoluteScale(),h=this.canvas.getPixelRatio(),l=o.x*h,d=o.y*h;this.setAttr(\"shadowColor\",s),this.setAttr(\"shadowBlur\",r*Math.min(Math.abs(l),Math.abs(d))),this.setAttr(\"shadowOffsetX\",a.x*l),this.setAttr(\"shadowOffsetY\",a.y*d)}}class m extends f{constructor(t){super(t),this._context=t._canvas.getContext(\"2d\",{willReadFrequently:!0})}_fill(t){this.save(),this.setAttr(\"fillStyle\",t.colorKey),t._fillFuncHit(this),this.restore()}strokeShape(t){t.hasHitStroke()&&this._stroke(t)}_stroke(t){if(t.hasHitStroke()){const e=t.getStrokeScaleEnabled();if(!e){this.save();const t=this.getCanvas().getPixelRatio();this.setTransform(t,0,0,t,0,0)}this._applyLineCap(t);const i=t.hitStrokeWidth(),n=\"auto\"===i?t.strokeWidth():i;this.setAttr(\"lineWidth\",n),this.setAttr(\"strokeStyle\",t.colorKey),t._strokeFuncHit(this),e||this.restore()}}}let _;class y{constructor(t){this.pixelRatio=1,this.width=0,this.height=0,this.isCache=!1;const e=(t||{}).pixelRatio||i.pixelRatio||function(){if(_)return _;const t=g.createCanvasElement(),e=t.getContext(\"2d\");return _=(i._global.devicePixelRatio||1)/(e.webkitBackingStorePixelRatio||e.mozBackingStorePixelRatio||e.msBackingStorePixelRatio||e.oBackingStorePixelRatio||e.backingStorePixelRatio||1),g.releaseCanvas(t),_}();this.pixelRatio=e,this._canvas=g.createCanvasElement(),this._canvas.style.padding=\"0\",this._canvas.style.margin=\"0\",this._canvas.style.border=\"0\",this._canvas.style.background=\"transparent\",this._canvas.style.position=\"absolute\",this._canvas.style.top=\"0\",this._canvas.style.left=\"0\"}getContext(){return this.context}getPixelRatio(){return this.pixelRatio}setPixelRatio(t){const e=this.pixelRatio;this.pixelRatio=t,this.setSize(this.getWidth()/e,this.getHeight()/e)}setWidth(t){this.width=this._canvas.width=t*this.pixelRatio,this._canvas.style.width=t+\"px\";const e=this.pixelRatio;this.getContext()._context.scale(e,e)}setHeight(t){this.height=this._canvas.height=t*this.pixelRatio,this._canvas.style.height=t+\"px\";const e=this.pixelRatio;this.getContext()._context.scale(e,e)}getWidth(){return this.width}getHeight(){return this.height}setSize(t,e){this.setWidth(t||0),this.setHeight(e||0)}toDataURL(t,e){try{return this._canvas.toDataURL(t,e)}catch(t){try{return this._canvas.toDataURL()}catch(t){return g.error(\"Unable to get data URL. \"+t.message+\" For more info read https://konvajs.org/docs/posts/Tainted_Canvas.html.\"),\"\"}}}}class v extends y{constructor(t={width:0,height:0,willReadFrequently:!1}){super(t),this.context=new p(this,{willReadFrequently:t.willReadFrequently}),this.setSize(t.width,t.height)}}class x extends y{constructor(t={width:0,height:0}){super(t),this.hitCanvas=!0,this.context=new m(this),this.setSize(t.width,t.height)}}const b={get isDragging(){let t=!1;return b._dragElements.forEach((e=>{\"dragging\"===e.dragStatus&&(t=!0)})),t},justDragged:!1,get node(){let t;return b._dragElements.forEach((e=>{t=e.node})),t},_dragElements:new Map,_drag(t){const e=[];b._dragElements.forEach(((i,n)=>{const{node:s}=i,r=s.getStage();r.setPointersPositions(t),void 0===i.pointerId&&(i.pointerId=g._getFirstPointerId(t));const a=r._changedPointerPositions.find((t=>t.id===i.pointerId));if(a){if(\"dragging\"!==i.dragStatus){const e=s.dragDistance();if(Math.max(Math.abs(a.x-i.startPointerPos.x),Math.abs(a.y-i.startPointerPos.y))<e)return;if(s.startDrag({evt:t}),!s.isDragging())return}s._setDragPosition(t,i),e.push(s)}})),e.forEach((e=>{e.fire(\"dragmove\",{type:\"dragmove\",target:e,evt:t},!0)}))},_endDragBefore(t){const e=[];b._dragElements.forEach((n=>{const{node:s}=n,r=s.getStage();t&&r.setPointersPositions(t);if(!r._changedPointerPositions.find((t=>t.id===n.pointerId)))return;\"dragging\"!==n.dragStatus&&\"stopped\"!==n.dragStatus||(b.justDragged=!0,i._mouseListenClick=!1,i._touchListenClick=!1,i._pointerListenClick=!1,n.dragStatus=\"stopped\");const a=n.node.getLayer()||n.node instanceof i.Stage&&n.node;a&&-1===e.indexOf(a)&&e.push(a)})),e.forEach((t=>{t.draw()}))},_endDragAfter(t){b._dragElements.forEach(((e,i)=>{\"stopped\"===e.dragStatus&&e.node.fire(\"dragend\",{type:\"dragend\",target:e.node,evt:t},!0),\"dragging\"!==e.dragStatus&&b._dragElements.delete(i)}))}};function S(t){return g._isString(t)?'\"'+t+'\"':\"[object Number]\"===Object.prototype.toString.call(t)||g._isBoolean(t)?t:Object.prototype.toString.call(t)}function w(t){return t>255?255:t<0?0:Math.round(t)}function C(){if(i.isUnminified)return function(t,e){return g._isNumber(t)||g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a number.'),t}}function P(t){if(i.isUnminified)return function(e,i){let n=g._isNumber(e),s=g._isArray(e)&&e.length==t;return n||s||g.warn(S(e)+' is a not valid value for \"'+i+'\" attribute. The value should be a number or Array<number>('+t+\")\"),e}}function k(){if(i.isUnminified)return function(t,e){return g._isNumber(t)||\"auto\"===t||g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a number or \"auto\".'),t}}function A(){if(i.isUnminified)return function(t,e){return g._isString(t)||g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a string.'),t}}function T(){if(i.isUnminified)return function(t,e){const i=g._isString(t),n=\"[object CanvasGradient]\"===Object.prototype.toString.call(t)||t&&t.addColorStop;return i||n||g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a string or a native gradient.'),t}}function M(){if(i.isUnminified)return function(t,e){return!0===t||!1===t||g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a boolean.'),t}}i.isBrowser&&(window.addEventListener(\"mouseup\",b._endDragBefore,!0),window.addEventListener(\"touchend\",b._endDragBefore,!0),window.addEventListener(\"touchcancel\",b._endDragBefore,!0),window.addEventListener(\"mousemove\",b._drag),window.addEventListener(\"touchmove\",b._drag),window.addEventListener(\"mouseup\",b._endDragAfter,!1),window.addEventListener(\"touchend\",b._endDragAfter,!1),window.addEventListener(\"touchcancel\",b._endDragAfter,!1));const G=\"get\",R=\"set\",E={addGetterSetter(t,e,i,n,s){E.addGetter(t,e,i),E.addSetter(t,e,n,s),E.addOverloadedGetterSetter(t,e)},addGetter(t,e,i){const n=G+g._capitalize(e);t.prototype[n]=t.prototype[n]||function(){const t=this.attrs[e];return void 0===t?i:t}},addSetter(t,e,i,n){const s=R+g._capitalize(e);t.prototype[s]||E.overWriteSetter(t,e,i,n)},overWriteSetter(t,e,i,n){const s=R+g._capitalize(e);t.prototype[s]=function(t){return i&&null!=t&&(t=i.call(this,t,e)),this._setAttr(e,t),n&&n.call(this),this}},addComponentsGetterSetter(t,e,n,s,r){const a=n.length,o=g._capitalize,h=G+o(e),l=R+o(e);t.prototype[h]=function(){const t={};for(let i=0;i<a;i++){const s=n[i];t[s]=this.getAttr(e+o(s))}return t};const d=function(t){if(i.isUnminified)return function(e,i){return null==e||g.isObject(e)||g.warn(S(e)+' is a not valid value for \"'+i+'\" attribute. The value should be an object with properties '+t),e}}(n);t.prototype[l]=function(t){const i=this.attrs[e];s&&(t=s.call(this,t,e)),d&&d.call(this,t,e);for(const i in t)t.hasOwnProperty(i)&&this._setAttr(e+o(i),t[i]);return t||n.forEach((t=>{this._setAttr(e+o(t),void 0)})),this._fireChangeEvent(e,i,t),r&&r.call(this),this},E.addOverloadedGetterSetter(t,e)},addOverloadedGetterSetter(t,e){const i=g._capitalize(e),n=R+i,s=G+i;t.prototype[e]=function(){return arguments.length?(this[n](arguments[0]),this):this[s]()}},addDeprecatedGetterSetter(t,e,i,n){g.error(\"Adding deprecated \"+e);const s=G+g._capitalize(e),r=e+\" property is deprecated and will be removed soon. Look at Konva change log for more information.\";t.prototype[s]=function(){g.error(r);const t=this.attrs[e];return void 0===t?i:t},E.addSetter(t,e,n,(function(){g.error(r)})),E.addOverloadedGetterSetter(t,e)},backCompat(t,e){g.each(e,(function(e,i){const n=t.prototype[i],s=G+g._capitalize(e),r=R+g._capitalize(e);function a(){n.apply(this,arguments),g.error('\"'+e+'\" method is deprecated and will be removed soon. Use \"\"'+i+'\" instead.')}t.prototype[e]=a,t.prototype[s]=a,t.prototype[r]=a}))},afterSetFilter(){this._filterUpToDate=!1}},D=\"absoluteOpacity\",L=\"allEventListeners\",O=\"absoluteTransform\",I=\"absoluteScale\",F=\"canvas\",B=\"listening\",N=\"Shape\",H=\" \",z=\"stage\",W=\"transform\",Y=\"visible\",X=[\"xChange.konva\",\"yChange.konva\",\"scaleXChange.konva\",\"scaleYChange.konva\",\"skewXChange.konva\",\"skewYChange.konva\",\"rotationChange.konva\",\"offsetXChange.konva\",\"offsetYChange.konva\",\"transformsEnabledChange.konva\"].join(H);let j=1;class q{constructor(t){this._id=j++,this.eventListeners={},this.attrs={},this.index=0,this._allEventListeners=null,this.parent=null,this._cache=new Map,this._attachedDepsListeners=new Map,this._lastPos=null,this._batchingTransformChange=!1,this._needClearTransformCache=!1,this._filterUpToDate=!1,this._isUnderCache=!1,this._dragEventId=null,this._shouldFireChangeEvents=!1,this.setAttrs(t),this._shouldFireChangeEvents=!0}hasChildren(){return!1}_clearCache(t){t!==W&&t!==O||!this._cache.get(t)?t?this._cache.delete(t):this._cache.clear():this._cache.get(t).dirty=!0}_getCache(t,e){let i=this._cache.get(t);return(void 0===i||(t===W||t===O)&&!0===i.dirty)&&(i=e.call(this),this._cache.set(t,i)),i}_calculate(t,e,i){if(!this._attachedDepsListeners.get(t)){const i=e.map((t=>t+\"Change.konva\")).join(H);this.on(i,(()=>{this._clearCache(t)})),this._attachedDepsListeners.set(t,!0)}return this._getCache(t,i)}_getCanvasCache(){return this._cache.get(F)}_clearSelfAndDescendantCache(t){this._clearCache(t),t===O&&this.fire(\"absoluteTransformChange\")}clearCache(){if(this._cache.has(F)){const{scene:t,filter:e,hit:i,buffer:n}=this._cache.get(F);g.releaseCanvas(t,e,i,n),this._cache.delete(F)}return this._clearSelfAndDescendantCache(),this._requestDraw(),this}cache(t){const e=t||{};let i={};void 0!==e.x&&void 0!==e.y&&void 0!==e.width&&void 0!==e.height||(i=this.getClientRect({skipTransform:!0,relativeTo:this.getParent()||void 0}));let n=Math.ceil(e.width||i.width),s=Math.ceil(e.height||i.height),r=e.pixelRatio,a=void 0===e.x?Math.floor(i.x):e.x,o=void 0===e.y?Math.floor(i.y):e.y,h=e.offset||0,l=e.drawBorder||!1,d=e.hitCanvasPixelRatio||1;if(!n||!s)return void g.error(\"Can not cache the node. Width or height of the node equals 0. Caching is skipped.\");n+=2*h+(Math.abs(Math.round(i.x)-a)>.5?1:0),s+=2*h+(Math.abs(Math.round(i.y)-o)>.5?1:0),a-=h,o-=h;const c=new v({pixelRatio:r,width:n,height:s}),u=new v({pixelRatio:r,width:0,height:0,willReadFrequently:!0}),f=new x({pixelRatio:d,width:n,height:s}),p=c.getContext(),m=f.getContext(),_=new v({width:c.width/c.pixelRatio+Math.abs(a),height:c.height/c.pixelRatio+Math.abs(o),pixelRatio:c.pixelRatio}),y=_.getContext();return f.isCache=!0,c.isCache=!0,this._cache.delete(F),this._filterUpToDate=!1,!1===e.imageSmoothingEnabled&&(c.getContext()._context.imageSmoothingEnabled=!1,u.getContext()._context.imageSmoothingEnabled=!1),p.save(),m.save(),y.save(),p.translate(-a,-o),m.translate(-a,-o),y.translate(-a,-o),_.x=a,_.y=o,this._isUnderCache=!0,this._clearSelfAndDescendantCache(D),this._clearSelfAndDescendantCache(I),this.drawScene(c,this,_),this.drawHit(f,this),this._isUnderCache=!1,p.restore(),m.restore(),l&&(p.save(),p.beginPath(),p.rect(0,0,n,s),p.closePath(),p.setAttr(\"strokeStyle\",\"red\"),p.setAttr(\"lineWidth\",5),p.stroke(),p.restore()),this._cache.set(F,{scene:c,filter:u,hit:f,buffer:_,x:a,y:o}),this._requestDraw(),this}isCached(){return this._cache.has(F)}getClientRect(t){throw new Error('abstract \"getClientRect\" method call')}_transformedRect(t,e){const i=[{x:t.x,y:t.y},{x:t.x+t.width,y:t.y},{x:t.x+t.width,y:t.y+t.height},{x:t.x,y:t.y+t.height}];let n=1/0,s=1/0,r=-1/0,a=-1/0;const o=this.getAbsoluteTransform(e);return i.forEach((function(t){const e=o.point(t);void 0===n&&(n=r=e.x,s=a=e.y),n=Math.min(n,e.x),s=Math.min(s,e.y),r=Math.max(r,e.x),a=Math.max(a,e.y)})),{x:n,y:s,width:r-n,height:a-s}}_drawCachedSceneCanvas(t){t.save(),t._applyOpacity(this),t._applyGlobalCompositeOperation(this);const e=this._getCanvasCache();t.translate(e.x,e.y);const i=this._getCachedSceneCanvas(),n=i.pixelRatio;t.drawImage(i._canvas,0,0,i.width/n,i.height/n),t.restore()}_drawCachedHitCanvas(t){const e=this._getCanvasCache(),i=e.hit;t.save(),t.translate(e.x,e.y),t.drawImage(i._canvas,0,0,i.width/i.pixelRatio,i.height/i.pixelRatio),t.restore()}_getCachedSceneCanvas(){let t,e,i,n,s=this.filters(),r=this._getCanvasCache(),a=r.scene,o=r.filter,h=o.getContext();if(s){if(!this._filterUpToDate){const r=a.pixelRatio;o.setSize(a.width/a.pixelRatio,a.height/a.pixelRatio);try{for(t=s.length,h.clear(),h.drawImage(a._canvas,0,0,a.getWidth()/r,a.getHeight()/r),e=h.getImageData(0,0,o.getWidth(),o.getHeight()),i=0;i<t;i++)n=s[i],\"function\"==typeof n?(n.call(this,e),h.putImageData(e,0,0)):g.error(\"Filter should be type of function, but got \"+typeof n+\" instead. Please check correct filters\")}catch(t){g.error(\"Unable to apply filter. \"+t.message+\" This post my help you https://konvajs.org/docs/posts/Tainted_Canvas.html.\")}this._filterUpToDate=!0}return o}return a}on(t,e){if(this._cache&&this._cache.delete(L),3===arguments.length)return this._delegate.apply(this,arguments);const i=t.split(H);for(let t=0;t<i.length;t++){const n=i[t].split(\".\"),s=n[0],r=n[1]||\"\";this.eventListeners[s]||(this.eventListeners[s]=[]),this.eventListeners[s].push({name:r,handler:e})}return this}off(t,e){let i,n,s,r,a,o,h=(t||\"\").split(H),l=h.length;if(this._cache&&this._cache.delete(L),!t)for(n in this.eventListeners)this._off(n);for(i=0;i<l;i++)if(s=h[i],r=s.split(\".\"),a=r[0],o=r[1],a)this.eventListeners[a]&&this._off(a,o,e);else for(n in this.eventListeners)this._off(n,o,e);return this}dispatchEvent(t){const e={target:this,type:t.type,evt:t};return this.fire(t.type,e),this}addEventListener(t,e){return this.on(t,(function(t){e.call(this,t.evt)})),this}removeEventListener(t){return this.off(t),this}_delegate(t,e,i){const n=this;this.on(t,(function(t){const s=t.target.findAncestors(e,!0,n);for(let e=0;e<s.length;e++)(t=g.cloneObject(t)).currentTarget=s[e],i.call(s[e],t)}))}remove(){return this.isDragging()&&this.stopDrag(),b._dragElements.delete(this._id),this._remove(),this}_clearCaches(){this._clearSelfAndDescendantCache(O),this._clearSelfAndDescendantCache(D),this._clearSelfAndDescendantCache(I),this._clearSelfAndDescendantCache(z),this._clearSelfAndDescendantCache(Y),this._clearSelfAndDescendantCache(B)}_remove(){this._clearCaches();const t=this.getParent();t&&t.children&&(t.children.splice(this.index,1),t._setChildrenIndices(),this.parent=null)}destroy(){return this.remove(),this.clearCache(),this}getAttr(t){const e=\"get\"+g._capitalize(t);return g._isFunction(this[e])?this[e]():this.attrs[t]}getAncestors(){let t=this.getParent(),e=[];for(;t;)e.push(t),t=t.getParent();return e}getAttrs(){return this.attrs||{}}setAttrs(t){return this._batchTransformChanges((()=>{let e,i;if(!t)return this;for(e in t)\"children\"!==e&&(i=\"set\"+g._capitalize(e),g._isFunction(this[i])?this[i](t[e]):this._setAttr(e,t[e]))})),this}isListening(){return this._getCache(B,this._isListening)}_isListening(t){if(!this.listening())return!1;const e=this.getParent();return!e||e===t||this===t||e._isListening(t)}isVisible(){return this._getCache(Y,this._isVisible)}_isVisible(t){if(!this.visible())return!1;const e=this.getParent();return!e||e===t||this===t||e._isVisible(t)}shouldDrawHit(t,e=!1){if(t)return this._isVisible(t)&&this._isListening(t);const n=this.getLayer();let s=!1;b._dragElements.forEach((t=>{\"dragging\"===t.dragStatus&&(\"Stage\"===t.node.nodeType||t.node.getLayer()===n)&&(s=!0)}));const r=!e&&!i.hitOnDragEnabled&&(s||i.isTransforming());return this.isListening()&&this.isVisible()&&!r}show(){return this.visible(!0),this}hide(){return this.visible(!1),this}getZIndex(){return this.index||0}getAbsoluteZIndex(){let t,e,i,n,s=this.getDepth(),r=this,a=0;const o=this.getStage();return\"Stage\"!==r.nodeType&&o&&function o(h){for(t=[],e=h.length,i=0;i<e;i++)n=h[i],a++,n.nodeType!==N&&(t=t.concat(n.getChildren().slice())),n._id===r._id&&(i=e);t.length>0&&t[0].getDepth()<=s&&o(t)}(o.getChildren()),a}getDepth(){let t=0,e=this.parent;for(;e;)t++,e=e.parent;return t}_batchTransformChanges(t){this._batchingTransformChange=!0,t(),this._batchingTransformChange=!1,this._needClearTransformCache&&(this._clearCache(W),this._clearSelfAndDescendantCache(O)),this._needClearTransformCache=!1}setPosition(t){return this._batchTransformChanges((()=>{this.x(t.x),this.y(t.y)})),this}getPosition(){return{x:this.x(),y:this.y()}}getRelativePointerPosition(){const t=this.getStage();if(!t)return null;const e=t.getPointerPosition();if(!e)return null;const i=this.getAbsoluteTransform().copy();return i.invert(),i.point(e)}getAbsolutePosition(t){let e=!1,i=this.parent;for(;i;){if(i.isCached()){e=!0;break}i=i.parent}e&&!t&&(t=!0);const n=this.getAbsoluteTransform(t).getMatrix(),r=new s,a=this.offset();return r.m=n.slice(),r.translate(a.x,a.y),r.getTranslation()}setAbsolutePosition(t){const{x:e,y:i,...n}=this._clearTransform();this.attrs.x=e,this.attrs.y=i,this._clearCache(W);const s=this._getAbsoluteTransform().copy();return s.invert(),s.translate(t.x,t.y),t={x:this.attrs.x+s.getTranslation().x,y:this.attrs.y+s.getTranslation().y},this._setTransform(n),this.setPosition({x:t.x,y:t.y}),this._clearCache(W),this._clearSelfAndDescendantCache(O),this}_setTransform(t){let e;for(e in t)this.attrs[e]=t[e]}_clearTransform(){const t={x:this.x(),y:this.y(),rotation:this.rotation(),scaleX:this.scaleX(),scaleY:this.scaleY(),offsetX:this.offsetX(),offsetY:this.offsetY(),skewX:this.skewX(),skewY:this.skewY()};return this.attrs.x=0,this.attrs.y=0,this.attrs.rotation=0,this.attrs.scaleX=1,this.attrs.scaleY=1,this.attrs.offsetX=0,this.attrs.offsetY=0,this.attrs.skewX=0,this.attrs.skewY=0,t}move(t){let e=t.x,i=t.y,n=this.x(),s=this.y();return void 0!==e&&(n+=e),void 0!==i&&(s+=i),this.setPosition({x:n,y:s}),this}_eachAncestorReverse(t,e){let i,n,s=[],r=this.getParent();if(!e||e._id!==this._id){for(s.unshift(this);r&&(!e||r._id!==e._id);)s.unshift(r),r=r.parent;for(i=s.length,n=0;n<i;n++)t(s[n])}}rotate(t){return this.rotation(this.rotation()+t),this}moveToTop(){if(!this.parent)return g.warn(\"Node has no parent. moveToTop function is ignored.\"),!1;const t=this.index;return t<this.parent.getChildren().length-1&&(this.parent.children.splice(t,1),this.parent.children.push(this),this.parent._setChildrenIndices(),!0)}moveUp(){if(!this.parent)return g.warn(\"Node has no parent. moveUp function is ignored.\"),!1;const t=this.index;return t<this.parent.getChildren().length-1&&(this.parent.children.splice(t,1),this.parent.children.splice(t+1,0,this),this.parent._setChildrenIndices(),!0)}moveDown(){if(!this.parent)return g.warn(\"Node has no parent. moveDown function is ignored.\"),!1;const t=this.index;return t>0&&(this.parent.children.splice(t,1),this.parent.children.splice(t-1,0,this),this.parent._setChildrenIndices(),!0)}moveToBottom(){if(!this.parent)return g.warn(\"Node has no parent. moveToBottom function is ignored.\"),!1;const t=this.index;return t>0&&(this.parent.children.splice(t,1),this.parent.children.unshift(this),this.parent._setChildrenIndices(),!0)}setZIndex(t){if(!this.parent)return g.warn(\"Node has no parent. zIndex parameter is ignored.\"),this;(t<0||t>=this.parent.children.length)&&g.warn(\"Unexpected value \"+t+\" for zIndex property. zIndex is just index of a node in children of its parent. Expected value is from 0 to \"+(this.parent.children.length-1)+\".\");const e=this.index;return this.parent.children.splice(e,1),this.parent.children.splice(t,0,this),this.parent._setChildrenIndices(),this}getAbsoluteOpacity(){return this._getCache(D,this._getAbsoluteOpacity)}_getAbsoluteOpacity(){let t=this.opacity();const e=this.getParent();return e&&!e._isUnderCache&&(t*=e.getAbsoluteOpacity()),t}moveTo(t){return this.getParent()!==t&&(this._remove(),t.add(this)),this}toObject(){let t,e,i,n,s,r=this.getAttrs();const a={attrs:{},className:this.getClassName()};for(t in r)e=r[t],s=g.isObject(e)&&!g._isPlainObject(e)&&!g._isArray(e),s||(i=\"function\"==typeof this[t]&&this[t],delete r[t],n=i?i.call(this):null,r[t]=e,n!==e&&(a.attrs[t]=e));return g._prepareToStringify(a)}toJSON(){return JSON.stringify(this.toObject())}getParent(){return this.parent}findAncestors(t,e,i){const n=[];e&&this._isMatch(t)&&n.push(this);let s=this.parent;for(;s;){if(s===i)return n;s._isMatch(t)&&n.push(s),s=s.parent}return n}isAncestorOf(t){return!1}findAncestor(t,e,i){return this.findAncestors(t,e,i)[0]}_isMatch(t){if(!t)return!1;if(\"function\"==typeof t)return t(this);let e,i,n=t.replace(/ /g,\"\").split(\",\"),s=n.length;for(e=0;e<s;e++)if(i=n[e],g.isValidSelector(i)||(g.warn('Selector \"'+i+'\" is invalid. Allowed selectors examples are \"#foo\", \".bar\" or \"Group\".'),g.warn('If you have a custom shape with such className, please change it to start with upper letter like \"Triangle\".'),g.warn(\"Konva is awesome, right?\")),\"#\"===i.charAt(0)){if(this.id()===i.slice(1))return!0}else if(\".\"===i.charAt(0)){if(this.hasName(i.slice(1)))return!0}else if(this.className===i||this.nodeType===i)return!0;return!1}getLayer(){const t=this.getParent();return t?t.getLayer():null}getStage(){return this._getCache(z,this._getStage)}_getStage(){const t=this.getParent();return t?t.getStage():null}fire(t,e={},i){return e.target=e.target||this,i?this._fireAndBubble(t,e):this._fire(t,e),this}getAbsoluteTransform(t){return t?this._getAbsoluteTransform(t):this._getCache(O,this._getAbsoluteTransform)}_getAbsoluteTransform(t){let e;if(t)return e=new s,this._eachAncestorReverse((function(t){const i=t.transformsEnabled();\"all\"===i?e.multiply(t.getTransform()):\"position\"===i&&e.translate(t.x()-t.offsetX(),t.y()-t.offsetY())}),t),e;{e=this._cache.get(O)||new s,this.parent?this.parent.getAbsoluteTransform().copyInto(e):e.reset();const t=this.transformsEnabled();if(\"all\"===t)e.multiply(this.getTransform());else if(\"position\"===t){const t=this.attrs.x||0,i=this.attrs.y||0,n=this.attrs.offsetX||0,s=this.attrs.offsetY||0;e.translate(t-n,i-s)}return e.dirty=!1,e}}getAbsoluteScale(t){let e=this;for(;e;)e._isUnderCache&&(t=e),e=e.getParent();const i=this.getAbsoluteTransform(t).decompose();return{x:i.scaleX,y:i.scaleY}}getAbsoluteRotation(){return this.getAbsoluteTransform().decompose().rotation}getTransform(){return this._getCache(W,this._getTransform)}_getTransform(){var t,e;const n=this._cache.get(W)||new s;n.reset();const r=this.x(),a=this.y(),o=i.getAngle(this.rotation()),h=null!==(t=this.attrs.scaleX)&&void 0!==t?t:1,l=null!==(e=this.attrs.scaleY)&&void 0!==e?e:1,d=this.attrs.skewX||0,c=this.attrs.skewY||0,g=this.attrs.offsetX||0,u=this.attrs.offsetY||0;return 0===r&&0===a||n.translate(r,a),0!==o&&n.rotate(o),0===d&&0===c||n.skew(d,c),1===h&&1===l||n.scale(h,l),0===g&&0===u||n.translate(-1*g,-1*u),n.dirty=!1,n}clone(t){let e,i,n,s,r,a=g.cloneObject(this.attrs);for(e in t)a[e]=t[e];const o=new this.constructor(a);for(e in this.eventListeners)for(i=this.eventListeners[e],n=i.length,s=0;s<n;s++)r=i[s],r.name.indexOf(\"konva\")<0&&(o.eventListeners[e]||(o.eventListeners[e]=[]),o.eventListeners[e].push(r));return o}_toKonvaCanvas(t){t=t||{};const e=this.getClientRect(),i=this.getStage(),n=void 0!==t.x?t.x:Math.floor(e.x),s=void 0!==t.y?t.y:Math.floor(e.y),r=t.pixelRatio||1,a=new v({width:t.width||Math.ceil(e.width)||(i?i.width():0),height:t.height||Math.ceil(e.height)||(i?i.height():0),pixelRatio:r}),o=a.getContext(),h=new v({width:a.width/a.pixelRatio+Math.abs(n),height:a.height/a.pixelRatio+Math.abs(s),pixelRatio:a.pixelRatio});return!1===t.imageSmoothingEnabled&&(o._context.imageSmoothingEnabled=!1),o.save(),(n||s)&&o.translate(-1*n,-1*s),this.drawScene(a,void 0,h),o.restore(),a}toCanvas(t){return this._toKonvaCanvas(t)._canvas}toDataURL(t){const e=(t=t||{}).mimeType||null,i=t.quality||null,n=this._toKonvaCanvas(t).toDataURL(e,i);return t.callback&&t.callback(n),n}toImage(t){return new Promise(((e,i)=>{try{const i=null==t?void 0:t.callback;i&&delete t.callback,g._urlToImage(this.toDataURL(t),(function(t){e(t),null==i||i(t)}))}catch(t){i(t)}}))}toBlob(t){return new Promise(((e,i)=>{try{const i=null==t?void 0:t.callback;i&&delete t.callback,this.toCanvas(t).toBlob((t=>{e(t),null==i||i(t)}),null==t?void 0:t.mimeType,null==t?void 0:t.quality)}catch(t){i(t)}}))}setSize(t){return this.width(t.width),this.height(t.height),this}getSize(){return{width:this.width(),height:this.height()}}getClassName(){return this.className||this.nodeType}getType(){return this.nodeType}getDragDistance(){return void 0!==this.attrs.dragDistance?this.attrs.dragDistance:this.parent?this.parent.getDragDistance():i.dragDistance}_off(t,e,i){let n,s,r,a=this.eventListeners[t];for(n=0;n<a.length;n++)if(s=a[n].name,r=a[n].handler,!(\"konva\"===s&&\"konva\"!==e||e&&s!==e||i&&i!==r)){if(a.splice(n,1),0===a.length){delete this.eventListeners[t];break}n--}}_fireChangeEvent(t,e,i){this._fire(t+\"Change\",{oldVal:e,newVal:i})}addName(t){if(!this.hasName(t)){const e=this.name(),i=e?e+\" \"+t:t;this.name(i)}return this}hasName(t){if(!t)return!1;const e=this.name();if(!e)return!1;return-1!==(e||\"\").split(/\\s/g).indexOf(t)}removeName(t){const e=(this.name()||\"\").split(/\\s/g),i=e.indexOf(t);return-1!==i&&(e.splice(i,1),this.name(e.join(\" \"))),this}setAttr(t,e){const i=this[\"set\"+g._capitalize(t)];return g._isFunction(i)?i.call(this,e):this._setAttr(t,e),this}_requestDraw(){if(i.autoDrawEnabled){const t=this.getLayer()||this.getStage();null==t||t.batchDraw()}}_setAttr(t,e){const i=this.attrs[t];(i!==e||g.isObject(e))&&(null==e?delete this.attrs[t]:this.attrs[t]=e,this._shouldFireChangeEvents&&this._fireChangeEvent(t,i,e),this._requestDraw())}_setComponentAttr(t,e,i){let n;void 0!==i&&(n=this.attrs[t],n||(this.attrs[t]=this.getAttr(t)),this.attrs[t][e]=i,this._fireChangeEvent(t,n,i))}_fireAndBubble(t,e,i){e&&this.nodeType===N&&(e.target=this);const n=[\"mouseenter\",\"mouseleave\",\"pointerenter\",\"pointerleave\",\"touchenter\",\"touchleave\"];if(!(-1!==n.indexOf(t)&&(i&&(this===i||this.isAncestorOf&&this.isAncestorOf(i))||\"Stage\"===this.nodeType&&!i))){this._fire(t,e);const s=-1!==n.indexOf(t)&&i&&i.isAncestorOf&&i.isAncestorOf(this)&&!i.isAncestorOf(this.parent);(e&&!e.cancelBubble||!e)&&this.parent&&this.parent.isListening()&&!s&&(i&&i.parent?this._fireAndBubble.call(this.parent,t,e,i):this._fireAndBubble.call(this.parent,t,e))}}_getProtoListeners(t){var e,i,n;const s=null!==(e=this._cache.get(L))&&void 0!==e?e:{};let r=null==s?void 0:s[t];if(void 0===r){r=[];let e=Object.getPrototypeOf(this);for(;e;){const s=null!==(n=null===(i=e.eventListeners)||void 0===i?void 0:i[t])&&void 0!==n?n:[];r.push(...s),e=Object.getPrototypeOf(e)}s[t]=r,this._cache.set(L,s)}return r}_fire(t,e){(e=e||{}).currentTarget=this,e.type=t;const i=this._getProtoListeners(t);if(i)for(let t=0;t<i.length;t++)i[t].handler.call(this,e);const n=this.eventListeners[t];if(n)for(let t=0;t<n.length;t++)n[t].handler.call(this,e)}draw(){return this.drawScene(),this.drawHit(),this}_createDragElement(t){const e=t?t.pointerId:void 0,i=this.getStage(),n=this.getAbsolutePosition();if(!i)return;const s=i._getPointerById(e)||i._changedPointerPositions[0]||n;b._dragElements.set(this._id,{node:this,startPointerPos:s,offset:{x:s.x-n.x,y:s.y-n.y},dragStatus:\"ready\",pointerId:e})}startDrag(t,e=!0){b._dragElements.has(this._id)||this._createDragElement(t);b._dragElements.get(this._id).dragStatus=\"dragging\",this.fire(\"dragstart\",{type:\"dragstart\",target:this,evt:t&&t.evt},e)}_setDragPosition(t,e){const i=this.getStage()._getPointerById(e.pointerId);if(!i)return;let n={x:i.x-e.offset.x,y:i.y-e.offset.y};const s=this.dragBoundFunc();if(void 0!==s){const e=s.call(this,n,t);e?n=e:g.warn(\"dragBoundFunc did not return any value. That is unexpected behavior. You must return new absolute position from dragBoundFunc.\")}this._lastPos&&this._lastPos.x===n.x&&this._lastPos.y===n.y||(this.setAbsolutePosition(n),this._requestDraw()),this._lastPos=n}stopDrag(t){const e=b._dragElements.get(this._id);e&&(e.dragStatus=\"stopped\"),b._endDragBefore(t),b._endDragAfter(t)}setDraggable(t){this._setAttr(\"draggable\",t),this._dragChange()}isDragging(){const t=b._dragElements.get(this._id);return!!t&&\"dragging\"===t.dragStatus}_listenDrag(){this._dragCleanup(),this.on(\"mousedown.konva touchstart.konva\",(function(t){if(!(!(void 0!==t.evt.button)||i.dragButtons.indexOf(t.evt.button)>=0))return;if(this.isDragging())return;let e=!1;b._dragElements.forEach((t=>{this.isAncestorOf(t.node)&&(e=!0)})),e||this._createDragElement(t)}))}_dragChange(){if(this.attrs.draggable)this._listenDrag();else{this._dragCleanup();if(!this.getStage())return;const t=b._dragElements.get(this._id),e=t&&\"dragging\"===t.dragStatus,i=t&&\"ready\"===t.dragStatus;e?this.stopDrag():i&&b._dragElements.delete(this._id)}}_dragCleanup(){this.off(\"mousedown.konva\"),this.off(\"touchstart.konva\")}isClientRectOnScreen(t={x:0,y:0}){const e=this.getStage();if(!e)return!1;const i={x:-t.x,y:-t.y,width:e.width()+2*t.x,height:e.height()+2*t.y};return g.haveIntersection(i,this.getClientRect())}static create(t,e){return g._isString(t)&&(t=JSON.parse(t)),this._createNode(t,e)}static _createNode(t,e){let n,s,r,a=q.prototype.getClassName.call(t),o=t.children;e&&(t.attrs.container=e),i[a]||(g.warn('Can not find a node with class name \"'+a+'\". Fallback to \"Shape\".'),a=\"Shape\");if(n=new(0,i[a])(t.attrs),o)for(s=o.length,r=0;r<s;r++)n.add(q._createNode(o[r]));return n}}q.prototype.nodeType=\"Node\",q.prototype._attrsAffectingSize=[],q.prototype.eventListeners={},q.prototype.on.call(q.prototype,X,(function(){this._batchingTransformChange?this._needClearTransformCache=!0:(this._clearCache(W),this._clearSelfAndDescendantCache(O))})),q.prototype.on.call(q.prototype,\"visibleChange.konva\",(function(){this._clearSelfAndDescendantCache(Y)})),q.prototype.on.call(q.prototype,\"listeningChange.konva\",(function(){this._clearSelfAndDescendantCache(B)})),q.prototype.on.call(q.prototype,\"opacityChange.konva\",(function(){this._clearSelfAndDescendantCache(D)}));const U=E.addGetterSetter;U(q,\"zIndex\"),U(q,\"absolutePosition\"),U(q,\"position\"),U(q,\"x\",0,C()),U(q,\"y\",0,C()),U(q,\"globalCompositeOperation\",\"source-over\",A()),U(q,\"opacity\",1,C()),U(q,\"name\",\"\",A()),U(q,\"id\",\"\",A()),U(q,\"rotation\",0,C()),E.addComponentsGetterSetter(q,\"scale\",[\"x\",\"y\"]),U(q,\"scaleX\",1,C()),U(q,\"scaleY\",1,C()),E.addComponentsGetterSetter(q,\"skew\",[\"x\",\"y\"]),U(q,\"skewX\",0,C()),U(q,\"skewY\",0,C()),E.addComponentsGetterSetter(q,\"offset\",[\"x\",\"y\"]),U(q,\"offsetX\",0,C()),U(q,\"offsetY\",0,C()),U(q,\"dragDistance\",void 0,C()),U(q,\"width\",0,C()),U(q,\"height\",0,C()),U(q,\"listening\",!0,M()),U(q,\"preventDefault\",!0,M()),U(q,\"filters\",void 0,(function(t){return this._filterUpToDate=!1,t})),U(q,\"visible\",!0,M()),U(q,\"transformsEnabled\",\"all\",A()),U(q,\"size\"),U(q,\"dragBoundFunc\"),U(q,\"draggable\",!1,M()),E.backCompat(q,{rotateDeg:\"rotate\",setRotationDeg:\"setRotation\",getRotationDeg:\"getRotation\"});class V extends q{constructor(){super(...arguments),this.children=[]}getChildren(t){const e=this.children||[];return t?e.filter(t):e}hasChildren(){return this.getChildren().length>0}removeChildren(){return this.getChildren().forEach((t=>{t.parent=null,t.index=0,t.remove()})),this.children=[],this._requestDraw(),this}destroyChildren(){return this.getChildren().forEach((t=>{t.parent=null,t.index=0,t.destroy()})),this.children=[],this._requestDraw(),this}add(...t){if(0===t.length)return this;if(t.length>1){for(let e=0;e<t.length;e++)this.add(t[e]);return this}const e=t[0];return e.getParent()?(e.moveTo(this),this):(this._validateAdd(e),e.index=this.getChildren().length,e.parent=this,e._clearCaches(),this.getChildren().push(e),this._fire(\"add\",{child:e}),this._requestDraw(),this)}destroy(){return this.hasChildren()&&this.destroyChildren(),super.destroy(),this}find(t){return this._generalFind(t,!1)}findOne(t){const e=this._generalFind(t,!0);return e.length>0?e[0]:void 0}_generalFind(t,e){const i=[];return this._descendants((n=>{const s=n._isMatch(t);return s&&i.push(n),!(!s||!e)})),i}_descendants(t){let e=!1;const i=this.getChildren();for(const n of i){if(e=t(n),e)return!0;if(n.hasChildren()&&(e=n._descendants(t),e))return!0}return!1}toObject(){const t=q.prototype.toObject.call(this);return t.children=[],this.getChildren().forEach((e=>{t.children.push(e.toObject())})),t}isAncestorOf(t){let e=t.getParent();for(;e;){if(e._id===this._id)return!0;e=e.getParent()}return!1}clone(t){const e=q.prototype.clone.call(this,t);return this.getChildren().forEach((function(t){e.add(t.clone())})),e}getAllIntersections(t){const e=[];return this.find(\"Shape\").forEach((i=>{i.isVisible()&&i.intersects(t)&&e.push(i)})),e}_clearSelfAndDescendantCache(t){var e;super._clearSelfAndDescendantCache(t),this.isCached()||null===(e=this.children)||void 0===e||e.forEach((function(e){e._clearSelfAndDescendantCache(t)}))}_setChildrenIndices(){var t;null===(t=this.children)||void 0===t||t.forEach((function(t,e){t.index=e})),this._requestDraw()}drawScene(t,e,i){const n=this.getLayer(),s=t||n&&n.getCanvas(),r=s&&s.getContext(),a=this._getCanvasCache(),o=a&&a.scene,h=s&&s.isCache;if(!this.isVisible()&&!h)return this;if(o){r.save();const t=this.getAbsoluteTransform(e).getMatrix();r.transform(t[0],t[1],t[2],t[3],t[4],t[5]),this._drawCachedSceneCanvas(r),r.restore()}else this._drawChildren(\"drawScene\",s,e,i);return this}drawHit(t,e){if(!this.shouldDrawHit(e))return this;const i=this.getLayer(),n=t||i&&i.hitCanvas,s=n&&n.getContext(),r=this._getCanvasCache();if(r&&r.hit){s.save();const t=this.getAbsoluteTransform(e).getMatrix();s.transform(t[0],t[1],t[2],t[3],t[4],t[5]),this._drawCachedHitCanvas(s),s.restore()}else this._drawChildren(\"drawHit\",n,e);return this}_drawChildren(t,e,i,n){var s;const r=e&&e.getContext(),a=this.clipWidth(),o=this.clipHeight(),h=this.clipFunc(),l=\"number\"==typeof a&&\"number\"==typeof o||h,d=i===this;if(l){r.save();const t=this.getAbsoluteTransform(i);let e,n=t.getMatrix();if(r.transform(n[0],n[1],n[2],n[3],n[4],n[5]),r.beginPath(),h)e=h.call(this,r,this);else{const t=this.clipX(),e=this.clipY();r.rect(t||0,e||0,a,o)}r.clip.apply(r,e),n=t.copy().invert().getMatrix(),r.transform(n[0],n[1],n[2],n[3],n[4],n[5])}const c=!d&&\"source-over\"!==this.globalCompositeOperation()&&\"drawScene\"===t;c&&(r.save(),r._applyGlobalCompositeOperation(this)),null===(s=this.children)||void 0===s||s.forEach((function(s){s[t](e,i,n)})),c&&r.restore(),l&&r.restore()}getClientRect(t={}){var e;const i=t.skipTransform,n=t.relativeTo;let s,r,a,o,h={x:1/0,y:1/0,width:0,height:0};const l=this;null===(e=this.children)||void 0===e||e.forEach((function(e){if(!e.visible())return;const i=e.getClientRect({relativeTo:l,skipShadow:t.skipShadow,skipStroke:t.skipStroke});0===i.width&&0===i.height||(void 0===s?(s=i.x,r=i.y,a=i.x+i.width,o=i.y+i.height):(s=Math.min(s,i.x),r=Math.min(r,i.y),a=Math.max(a,i.x+i.width),o=Math.max(o,i.y+i.height)))}));const d=this.find(\"Shape\");let c=!1;for(let t=0;t<d.length;t++){if(d[t]._isVisible(this)){c=!0;break}}return h=c&&void 0!==s?{x:s,y:r,width:a-s,height:o-r}:{x:0,y:0,width:0,height:0},i?h:this._transformedRect(h,n)}}E.addComponentsGetterSetter(V,\"clip\",[\"x\",\"y\",\"width\",\"height\"]),E.addGetterSetter(V,\"clipX\",void 0,C()),E.addGetterSetter(V,\"clipY\",void 0,C()),E.addGetterSetter(V,\"clipWidth\",void 0,C()),E.addGetterSetter(V,\"clipHeight\",void 0,C()),E.addGetterSetter(V,\"clipFunc\");const K=new Map,Q=void 0!==i._global.PointerEvent;function J(t){return K.get(t)}function $(t){return{evt:t,pointerId:t.pointerId}}function Z(t,e){return K.get(t)===e}function tt(t,e){et(t);e.getStage()&&(K.set(t,e),Q&&e._fire(\"gotpointercapture\",$(new PointerEvent(\"gotpointercapture\"))))}function et(t,e){const i=K.get(t);if(!i)return;const n=i.getStage();n&&n.content,K.delete(t),Q&&i._fire(\"lostpointercapture\",$(new PointerEvent(\"lostpointercapture\")))}const it=\"mouseleave\",nt=\"mouseover\",st=\"mouseenter\",rt=\"mousemove\",at=\"mousedown\",ot=\"mouseup\",ht=\"pointermove\",lt=\"pointerdown\",dt=\"pointerup\",ct=\"pointercancel\",gt=\"pointerout\",ut=\"pointerleave\",ft=\"pointerover\",pt=\"pointerenter\",mt=\"contextmenu\",_t=\"touchstart\",yt=\"touchend\",vt=\"touchmove\",xt=\"touchcancel\",bt=\"wheel\",St=[[st,\"_pointerenter\"],[at,\"_pointerdown\"],[rt,\"_pointermove\"],[ot,\"_pointerup\"],[it,\"_pointerleave\"],[_t,\"_pointerdown\"],[vt,\"_pointermove\"],[yt,\"_pointerup\"],[xt,\"_pointercancel\"],[nt,\"_pointerover\"],[bt,\"_wheel\"],[mt,\"_contextmenu\"],[lt,\"_pointerdown\"],[ht,\"_pointermove\"],[dt,\"_pointerup\"],[ct,\"_pointercancel\"],[ut,\"_pointerleave\"],[\"lostpointercapture\",\"_lostpointercapture\"]],wt={mouse:{[gt]:\"mouseout\",[ut]:it,[ft]:nt,[pt]:st,[ht]:rt,[lt]:at,[dt]:ot,[ct]:\"mousecancel\",pointerclick:\"click\",pointerdblclick:\"dblclick\"},touch:{[gt]:\"touchout\",[ut]:\"touchleave\",[ft]:\"touchover\",[pt]:\"touchenter\",[ht]:vt,[lt]:_t,[dt]:yt,[ct]:xt,pointerclick:\"tap\",pointerdblclick:\"dbltap\"},pointer:{[gt]:gt,[ut]:ut,[ft]:ft,[pt]:pt,[ht]:ht,[lt]:lt,[dt]:dt,[ct]:ct,pointerclick:\"pointerclick\",pointerdblclick:\"pointerdblclick\"}},Ct=t=>t.indexOf(\"pointer\")>=0?\"pointer\":t.indexOf(\"touch\")>=0?\"touch\":\"mouse\",Pt=t=>{const e=Ct(t);return\"pointer\"===e?i.pointerEventsEnabled&&wt.pointer:\"touch\"===e?wt.touch:\"mouse\"===e?wt.mouse:void 0};function kt(t={}){return(t.clipFunc||t.clipWidth||t.clipHeight)&&g.warn(\"Stage does not support clipping. Please use clip for Layers or Groups.\"),t}const At=[];class Tt extends V{constructor(t){super(kt(t)),this._pointerPositions=[],this._changedPointerPositions=[],this._buildDOM(),this._bindContentEvents(),At.push(this),this.on(\"widthChange.konva heightChange.konva\",this._resizeDOM),this.on(\"visibleChange.konva\",this._checkVisibility),this.on(\"clipWidthChange.konva clipHeightChange.konva clipFuncChange.konva\",(()=>{kt(this.attrs)})),this._checkVisibility()}_validateAdd(t){const e=\"Layer\"===t.getType(),i=\"FastLayer\"===t.getType();e||i||g.throw(\"You may only add layers to the stage.\")}_checkVisibility(){if(!this.content)return;const t=this.visible()?\"\":\"none\";this.content.style.display=t}setContainer(t){if(\"string\"==typeof t){let e;if(\".\"===t.charAt(0)){const e=t.slice(1);t=document.getElementsByClassName(e)[0]}else e=\"#\"!==t.charAt(0)?t:t.slice(1),t=document.getElementById(e);if(!t)throw\"Can not find container in document with id \"+e}return this._setAttr(\"container\",t),this.content&&(this.content.parentElement&&this.content.parentElement.removeChild(this.content),t.appendChild(this.content)),this}shouldDrawHit(){return!0}clear(){const t=this.children,e=t.length;for(let i=0;i<e;i++)t[i].clear();return this}clone(t){return t||(t={}),t.container=\"undefined\"!=typeof document&&document.createElement(\"div\"),V.prototype.clone.call(this,t)}destroy(){super.destroy();const t=this.content;t&&g._isInDocument(t)&&this.container().removeChild(t);const e=At.indexOf(this);return e>-1&&At.splice(e,1),g.releaseCanvas(this.bufferCanvas._canvas,this.bufferHitCanvas._canvas),this}getPointerPosition(){const t=this._pointerPositions[0]||this._changedPointerPositions[0];return t?{x:t.x,y:t.y}:(g.warn(\"Pointer position is missing and not registered by the stage. Looks like it is outside of the stage container. You can set it manually from event: stage.setPointersPositions(event);\"),null)}_getPointerById(t){return this._pointerPositions.find((e=>e.id===t))}getPointersPositions(){return this._pointerPositions}getStage(){return this}getContent(){return this.content}_toKonvaCanvas(t){(t=t||{}).x=t.x||0,t.y=t.y||0,t.width=t.width||this.width(),t.height=t.height||this.height();const e=new v({width:t.width,height:t.height,pixelRatio:t.pixelRatio||1}),i=e.getContext()._context,n=this.children;return(t.x||t.y)&&i.translate(-1*t.x,-1*t.y),n.forEach((function(e){if(!e.isVisible())return;const n=e._toKonvaCanvas(t);i.drawImage(n._canvas,t.x,t.y,n.getWidth()/n.getPixelRatio(),n.getHeight()/n.getPixelRatio())})),e}getIntersection(t){if(!t)return null;const e=this.children;for(let i=e.length-1;i>=0;i--){const n=e[i].getIntersection(t);if(n)return n}return null}_resizeDOM(){const t=this.width(),e=this.height();this.content&&(this.content.style.width=t+\"px\",this.content.style.height=e+\"px\"),this.bufferCanvas.setSize(t,e),this.bufferHitCanvas.setSize(t,e),this.children.forEach((i=>{i.setSize({width:t,height:e}),i.draw()}))}add(t,...e){if(arguments.length>1){for(let t=0;t<arguments.length;t++)this.add(arguments[t]);return this}super.add(t);const n=this.children.length;return n>5&&g.warn(\"The stage has \"+n+\" layers. Recommended maximum number of layers is 3-5. Adding more layers into the stage may drop the performance. Rethink your tree structure, you can use Konva.Group.\"),t.setSize({width:this.width(),height:this.height()}),t.draw(),i.isBrowser&&this.content.appendChild(t.canvas._canvas),this}getParent(){return null}getLayer(){return null}hasPointerCapture(t){return Z(t,this)}setPointerCapture(t){tt(t,this)}releaseCapture(t){et(t)}getLayers(){return this.children}_bindContentEvents(){i.isBrowser&&St.forEach((([t,e])=>{this.content.addEventListener(t,(t=>{this[e](t)}),{passive:!1})}))}_pointerenter(t){this.setPointersPositions(t);const e=Pt(t.type);e&&this._fire(e.pointerenter,{evt:t,target:this,currentTarget:this})}_pointerover(t){this.setPointersPositions(t);const e=Pt(t.type);e&&this._fire(e.pointerover,{evt:t,target:this,currentTarget:this})}_getTargetShape(t){let e=this[t+\"targetShape\"];return e&&!e.getStage()&&(e=null),e}_pointerleave(t){const e=Pt(t.type),n=Ct(t.type);if(!e)return;this.setPointersPositions(t);const s=this._getTargetShape(n),r=!(i.isDragging()||i.isTransforming())||i.hitOnDragEnabled;s&&r?(s._fireAndBubble(e.pointerout,{evt:t}),s._fireAndBubble(e.pointerleave,{evt:t}),this._fire(e.pointerleave,{evt:t,target:this,currentTarget:this}),this[n+\"targetShape\"]=null):r&&(this._fire(e.pointerleave,{evt:t,target:this,currentTarget:this}),this._fire(e.pointerout,{evt:t,target:this,currentTarget:this})),this.pointerPos=null,this._pointerPositions=[]}_pointerdown(t){const e=Pt(t.type),n=Ct(t.type);if(!e)return;this.setPointersPositions(t);let s=!1;this._changedPointerPositions.forEach((r=>{const a=this.getIntersection(r);if(b.justDragged=!1,i[\"_\"+n+\"ListenClick\"]=!0,!a||!a.isListening())return void(this[n+\"ClickStartShape\"]=void 0);i.capturePointerEventsEnabled&&a.setPointerCapture(r.id),this[n+\"ClickStartShape\"]=a,a._fireAndBubble(e.pointerdown,{evt:t,pointerId:r.id}),s=!0;const o=t.type.indexOf(\"touch\")>=0;a.preventDefault()&&t.cancelable&&o&&t.preventDefault()})),s||this._fire(e.pointerdown,{evt:t,target:this,currentTarget:this,pointerId:this._pointerPositions[0].id})}_pointermove(t){const e=Pt(t.type),n=Ct(t.type);if(!e)return;i.isDragging()&&b.node.preventDefault()&&t.cancelable&&t.preventDefault(),this.setPointersPositions(t);if(!(!(i.isDragging()||i.isTransforming())||i.hitOnDragEnabled))return;const s={};let r=!1;const a=this._getTargetShape(n);this._changedPointerPositions.forEach((i=>{const o=J(i.id)||this.getIntersection(i),h=i.id,l={evt:t,pointerId:h},d=a!==o;if(d&&a&&(a._fireAndBubble(e.pointerout,{...l},o),a._fireAndBubble(e.pointerleave,{...l},o)),o){if(s[o._id])return;s[o._id]=!0}o&&o.isListening()?(r=!0,d&&(o._fireAndBubble(e.pointerover,{...l},a),o._fireAndBubble(e.pointerenter,{...l},a),this[n+\"targetShape\"]=o),o._fireAndBubble(e.pointermove,{...l})):a&&(this._fire(e.pointerover,{evt:t,target:this,currentTarget:this,pointerId:h}),this[n+\"targetShape\"]=null)})),r||this._fire(e.pointermove,{evt:t,target:this,currentTarget:this,pointerId:this._changedPointerPositions[0].id})}_pointerup(t){const e=Pt(t.type),n=Ct(t.type);if(!e)return;this.setPointersPositions(t);const s=this[n+\"ClickStartShape\"],r=this[n+\"ClickEndShape\"],a={};let o=!1;this._changedPointerPositions.forEach((h=>{const l=J(h.id)||this.getIntersection(h);if(l){if(l.releaseCapture(h.id),a[l._id])return;a[l._id]=!0}const d=h.id,c={evt:t,pointerId:d};let g=!1;i[\"_\"+n+\"InDblClickWindow\"]?(g=!0,clearTimeout(this[n+\"DblTimeout\"])):b.justDragged||(i[\"_\"+n+\"InDblClickWindow\"]=!0,clearTimeout(this[n+\"DblTimeout\"])),this[n+\"DblTimeout\"]=setTimeout((function(){i[\"_\"+n+\"InDblClickWindow\"]=!1}),i.dblClickWindow),l&&l.isListening()?(o=!0,this[n+\"ClickEndShape\"]=l,l._fireAndBubble(e.pointerup,{...c}),i[\"_\"+n+\"ListenClick\"]&&s&&s===l&&(l._fireAndBubble(e.pointerclick,{...c}),g&&r&&r===l&&l._fireAndBubble(e.pointerdblclick,{...c}))):(this[n+\"ClickEndShape\"]=null,i[\"_\"+n+\"ListenClick\"]&&this._fire(e.pointerclick,{evt:t,target:this,currentTarget:this,pointerId:d}),g&&this._fire(e.pointerdblclick,{evt:t,target:this,currentTarget:this,pointerId:d}))})),o||this._fire(e.pointerup,{evt:t,target:this,currentTarget:this,pointerId:this._changedPointerPositions[0].id}),i[\"_\"+n+\"ListenClick\"]=!1,t.cancelable&&\"touch\"!==n&&\"pointer\"!==n&&t.preventDefault()}_contextmenu(t){this.setPointersPositions(t);const e=this.getIntersection(this.getPointerPosition());e&&e.isListening()?e._fireAndBubble(mt,{evt:t}):this._fire(mt,{evt:t,target:this,currentTarget:this})}_wheel(t){this.setPointersPositions(t);const e=this.getIntersection(this.getPointerPosition());e&&e.isListening()?e._fireAndBubble(bt,{evt:t}):this._fire(bt,{evt:t,target:this,currentTarget:this})}_pointercancel(t){this.setPointersPositions(t);const e=J(t.pointerId)||this.getIntersection(this.getPointerPosition());e&&e._fireAndBubble(dt,$(t)),et(t.pointerId)}_lostpointercapture(t){et(t.pointerId)}setPointersPositions(t){const e=this._getContentPosition();let i=null,n=null;void 0!==(t=t||window.event).touches?(this._pointerPositions=[],this._changedPointerPositions=[],Array.prototype.forEach.call(t.touches,(t=>{this._pointerPositions.push({id:t.identifier,x:(t.clientX-e.left)/e.scaleX,y:(t.clientY-e.top)/e.scaleY})})),Array.prototype.forEach.call(t.changedTouches||t.touches,(t=>{this._changedPointerPositions.push({id:t.identifier,x:(t.clientX-e.left)/e.scaleX,y:(t.clientY-e.top)/e.scaleY})}))):(i=(t.clientX-e.left)/e.scaleX,n=(t.clientY-e.top)/e.scaleY,this.pointerPos={x:i,y:n},this._pointerPositions=[{x:i,y:n,id:g._getFirstPointerId(t)}],this._changedPointerPositions=[{x:i,y:n,id:g._getFirstPointerId(t)}])}_setPointerPosition(t){g.warn('Method _setPointerPosition is deprecated. Use \"stage.setPointersPositions(event)\" instead.'),this.setPointersPositions(t)}_getContentPosition(){if(!this.content||!this.content.getBoundingClientRect)return{top:0,left:0,scaleX:1,scaleY:1};const t=this.content.getBoundingClientRect();return{top:t.top,left:t.left,scaleX:t.width/this.content.clientWidth||1,scaleY:t.height/this.content.clientHeight||1}}_buildDOM(){if(this.bufferCanvas=new v({width:this.width(),height:this.height()}),this.bufferHitCanvas=new x({pixelRatio:1,width:this.width(),height:this.height()}),!i.isBrowser)return;const t=this.container();if(!t)throw\"Stage has no container. A container is required.\";t.innerHTML=\"\",this.content=document.createElement(\"div\"),this.content.style.position=\"relative\",this.content.style.userSelect=\"none\",this.content.className=\"konvajs-content\",this.content.setAttribute(\"role\",\"presentation\"),t.appendChild(this.content),this._resizeDOM()}cache(){return g.warn(\"Cache function is not allowed for stage. You may use cache only for layers, groups and shapes.\"),this}clearCache(){return this}batchDraw(){return this.getChildren().forEach((function(t){t.batchDraw()})),this}}Tt.prototype.nodeType=\"Stage\",n(Tt),E.addGetterSetter(Tt,\"container\"),i.isBrowser&&document.addEventListener(\"visibilitychange\",(()=>{At.forEach((t=>{t.batchDraw()}))}));const Mt=\"hasShadow\",Gt=\"shadowRGBA\",Rt=\"patternImage\",Et=\"linearGradient\",Dt=\"radialGradient\";let Lt;function Ot(){return Lt||(Lt=g.createCanvasElement().getContext(\"2d\"),Lt)}const It={};class Ft extends q{constructor(t){let e;for(super(t);e=g.getRandomColor(),!e||e in It;);this.colorKey=e,It[e]=this}getContext(){return g.warn(\"shape.getContext() method is deprecated. Please do not use it.\"),this.getLayer().getContext()}getCanvas(){return g.warn(\"shape.getCanvas() method is deprecated. Please do not use it.\"),this.getLayer().getCanvas()}getSceneFunc(){return this.attrs.sceneFunc||this._sceneFunc}getHitFunc(){return this.attrs.hitFunc||this._hitFunc}hasShadow(){return this._getCache(Mt,this._hasShadow)}_hasShadow(){return this.shadowEnabled()&&0!==this.shadowOpacity()&&!!(this.shadowColor()||this.shadowBlur()||this.shadowOffsetX()||this.shadowOffsetY())}_getFillPattern(){return this._getCache(Rt,this.__getFillPattern)}__getFillPattern(){if(this.fillPatternImage()){const t=Ot().createPattern(this.fillPatternImage(),this.fillPatternRepeat()||\"repeat\");if(t&&t.setTransform){const e=new s;e.translate(this.fillPatternX(),this.fillPatternY()),e.rotate(i.getAngle(this.fillPatternRotation())),e.scale(this.fillPatternScaleX(),this.fillPatternScaleY()),e.translate(-1*this.fillPatternOffsetX(),-1*this.fillPatternOffsetY());const n=e.getMatrix(),r=\"undefined\"==typeof DOMMatrix?{a:n[0],b:n[1],c:n[2],d:n[3],e:n[4],f:n[5]}:new DOMMatrix(n);t.setTransform(r)}return t}}_getLinearGradient(){return this._getCache(Et,this.__getLinearGradient)}__getLinearGradient(){const t=this.fillLinearGradientColorStops();if(t){const e=Ot(),i=this.fillLinearGradientStartPoint(),n=this.fillLinearGradientEndPoint(),s=e.createLinearGradient(i.x,i.y,n.x,n.y);for(let e=0;e<t.length;e+=2)s.addColorStop(t[e],t[e+1]);return s}}_getRadialGradient(){return this._getCache(Dt,this.__getRadialGradient)}__getRadialGradient(){const t=this.fillRadialGradientColorStops();if(t){const e=Ot(),i=this.fillRadialGradientStartPoint(),n=this.fillRadialGradientEndPoint(),s=e.createRadialGradient(i.x,i.y,this.fillRadialGradientStartRadius(),n.x,n.y,this.fillRadialGradientEndRadius());for(let e=0;e<t.length;e+=2)s.addColorStop(t[e],t[e+1]);return s}}getShadowRGBA(){return this._getCache(Gt,this._getShadowRGBA)}_getShadowRGBA(){if(!this.hasShadow())return;const t=g.colorToRGBA(this.shadowColor());return t?\"rgba(\"+t.r+\",\"+t.g+\",\"+t.b+\",\"+t.a*(this.shadowOpacity()||1)+\")\":void 0}hasFill(){return this._calculate(\"hasFill\",[\"fillEnabled\",\"fill\",\"fillPatternImage\",\"fillLinearGradientColorStops\",\"fillRadialGradientColorStops\"],(()=>this.fillEnabled()&&!!(this.fill()||this.fillPatternImage()||this.fillLinearGradientColorStops()||this.fillRadialGradientColorStops())))}hasStroke(){return this._calculate(\"hasStroke\",[\"strokeEnabled\",\"strokeWidth\",\"stroke\",\"strokeLinearGradientColorStops\"],(()=>this.strokeEnabled()&&this.strokeWidth()&&!(!this.stroke()&&!this.strokeLinearGradientColorStops())))}hasHitStroke(){const t=this.hitStrokeWidth();return\"auto\"===t?this.hasStroke():this.strokeEnabled()&&!!t}intersects(t){const e=this.getStage();if(!e)return!1;const i=e.bufferHitCanvas;i.getContext().clear(),this.drawHit(i,void 0,!0);return i.context.getImageData(Math.round(t.x),Math.round(t.y),1,1).data[3]>0}destroy(){return q.prototype.destroy.call(this),delete It[this.colorKey],delete this.colorKey,this}_useBufferCanvas(t){var e;if(!(null===(e=this.attrs.perfectDrawEnabled)||void 0===e||e))return!1;const i=t||this.hasFill(),n=this.hasStroke(),s=1!==this.getAbsoluteOpacity();if(i&&n&&s)return!0;const r=this.hasShadow(),a=this.shadowForStrokeEnabled();return!!(i&&n&&r&&a)}setStrokeHitEnabled(t){g.warn(\"strokeHitEnabled property is deprecated. Please use hitStrokeWidth instead.\"),t?this.hitStrokeWidth(\"auto\"):this.hitStrokeWidth(0)}getStrokeHitEnabled(){return 0!==this.hitStrokeWidth()}getSelfRect(){const t=this.size();return{x:this._centroid?-t.width/2:0,y:this._centroid?-t.height/2:0,width:t.width,height:t.height}}getClientRect(t={}){let e=!1,i=this.getParent();for(;i;){if(i.isCached()){e=!0;break}i=i.getParent()}const n=t.skipTransform,s=t.relativeTo||e&&this.getStage()||void 0,r=this.getSelfRect(),a=!t.skipStroke&&this.hasStroke()&&this.strokeWidth()||0,o=r.width+a,h=r.height+a,l=!t.skipShadow&&this.hasShadow(),d=l?this.shadowOffsetX():0,c=l?this.shadowOffsetY():0,g=o+Math.abs(d),u=h+Math.abs(c),f=l&&this.shadowBlur()||0,p={width:g+2*f,height:u+2*f,x:-(a/2+f)+Math.min(d,0)+r.x,y:-(a/2+f)+Math.min(c,0)+r.y};return n?p:this._transformedRect(p,s)}drawScene(t,e,i){const n=this.getLayer(),s=(t||n.getCanvas()).getContext(),r=this._getCanvasCache(),a=this.getSceneFunc(),o=this.hasShadow();let h;const l=e===this;if(!this.isVisible()&&!l)return this;if(r){s.save();const t=this.getAbsoluteTransform(e).getMatrix();return s.transform(t[0],t[1],t[2],t[3],t[4],t[5]),this._drawCachedSceneCanvas(s),s.restore(),this}if(!a)return this;if(s.save(),this._useBufferCanvas()){h=this.getStage();const t=i||h.bufferCanvas,n=t.getContext();n.clear(),n.save(),n._applyLineJoin(this);const r=this.getAbsoluteTransform(e).getMatrix();n.transform(r[0],r[1],r[2],r[3],r[4],r[5]),a.call(this,n,this),n.restore();const l=t.pixelRatio;o&&s._applyShadow(this),s._applyOpacity(this),s._applyGlobalCompositeOperation(this),s.drawImage(t._canvas,t.x||0,t.y||0,t.width/l,t.height/l)}else{if(s._applyLineJoin(this),!l){const t=this.getAbsoluteTransform(e).getMatrix();s.transform(t[0],t[1],t[2],t[3],t[4],t[5]),s._applyOpacity(this),s._applyGlobalCompositeOperation(this)}o&&s._applyShadow(this),a.call(this,s,this)}return s.restore(),this}drawHit(t,e,i=!1){if(!this.shouldDrawHit(e,i))return this;const n=this.getLayer(),s=t||n.hitCanvas,r=s&&s.getContext(),a=this.hitFunc()||this.sceneFunc(),o=this._getCanvasCache(),h=o&&o.hit;if(this.colorKey||g.warn(\"Looks like your canvas has a destroyed shape in it. Do not reuse shape after you destroyed it. If you want to reuse shape you should call remove() instead of destroy()\"),h){r.save();const t=this.getAbsoluteTransform(e).getMatrix();return r.transform(t[0],t[1],t[2],t[3],t[4],t[5]),this._drawCachedHitCanvas(r),r.restore(),this}if(!a)return this;r.save(),r._applyLineJoin(this);if(!(this===e)){const t=this.getAbsoluteTransform(e).getMatrix();r.transform(t[0],t[1],t[2],t[3],t[4],t[5])}return a.call(this,r,this),r.restore(),this}drawHitFromCache(t=0){const e=this._getCanvasCache(),i=this._getCachedSceneCanvas(),n=e.hit,s=n.getContext(),r=n.getWidth(),a=n.getHeight();s.clear(),s.drawImage(i._canvas,0,0,r,a);try{const e=s.getImageData(0,0,r,a),i=e.data,n=i.length,o=g._hexToRgb(this.colorKey);for(let e=0;e<n;e+=4){i[e+3]>t?(i[e]=o.r,i[e+1]=o.g,i[e+2]=o.b,i[e+3]=255):i[e+3]=0}s.putImageData(e,0,0)}catch(t){g.error(\"Unable to draw hit graph from cached scene canvas. \"+t.message)}return this}hasPointerCapture(t){return Z(t,this)}setPointerCapture(t){tt(t,this)}releaseCapture(t){et(t)}}Ft.prototype._fillFunc=function(t){const e=this.attrs.fillRule;e?t.fill(e):t.fill()},Ft.prototype._strokeFunc=function(t){t.stroke()},Ft.prototype._fillFuncHit=function(t){const e=this.attrs.fillRule;e?t.fill(e):t.fill()},Ft.prototype._strokeFuncHit=function(t){t.stroke()},Ft.prototype._centroid=!1,Ft.prototype.nodeType=\"Shape\",n(Ft),Ft.prototype.eventListeners={},Ft.prototype.on.call(Ft.prototype,\"shadowColorChange.konva shadowBlurChange.konva shadowOffsetChange.konva shadowOpacityChange.konva shadowEnabledChange.konva\",(function(){this._clearCache(Mt)})),Ft.prototype.on.call(Ft.prototype,\"shadowColorChange.konva shadowOpacityChange.konva shadowEnabledChange.konva\",(function(){this._clearCache(Gt)})),Ft.prototype.on.call(Ft.prototype,\"fillPriorityChange.konva fillPatternImageChange.konva fillPatternRepeatChange.konva fillPatternScaleXChange.konva fillPatternScaleYChange.konva fillPatternOffsetXChange.konva fillPatternOffsetYChange.konva fillPatternXChange.konva fillPatternYChange.konva fillPatternRotationChange.konva\",(function(){this._clearCache(Rt)})),Ft.prototype.on.call(Ft.prototype,\"fillPriorityChange.konva fillLinearGradientColorStopsChange.konva fillLinearGradientStartPointXChange.konva fillLinearGradientStartPointYChange.konva fillLinearGradientEndPointXChange.konva fillLinearGradientEndPointYChange.konva\",(function(){this._clearCache(Et)})),Ft.prototype.on.call(Ft.prototype,\"fillPriorityChange.konva fillRadialGradientColorStopsChange.konva fillRadialGradientStartPointXChange.konva fillRadialGradientStartPointYChange.konva fillRadialGradientEndPointXChange.konva fillRadialGradientEndPointYChange.konva fillRadialGradientStartRadiusChange.konva fillRadialGradientEndRadiusChange.konva\",(function(){this._clearCache(Dt)})),E.addGetterSetter(Ft,\"stroke\",void 0,T()),E.addGetterSetter(Ft,\"strokeWidth\",2,C()),E.addGetterSetter(Ft,\"fillAfterStrokeEnabled\",!1),E.addGetterSetter(Ft,\"hitStrokeWidth\",\"auto\",k()),E.addGetterSetter(Ft,\"strokeHitEnabled\",!0,M()),E.addGetterSetter(Ft,\"perfectDrawEnabled\",!0,M()),E.addGetterSetter(Ft,\"shadowForStrokeEnabled\",!0,M()),E.addGetterSetter(Ft,\"lineJoin\"),E.addGetterSetter(Ft,\"lineCap\"),E.addGetterSetter(Ft,\"sceneFunc\"),E.addGetterSetter(Ft,\"hitFunc\"),E.addGetterSetter(Ft,\"dash\"),E.addGetterSetter(Ft,\"dashOffset\",0,C()),E.addGetterSetter(Ft,\"shadowColor\",void 0,A()),E.addGetterSetter(Ft,\"shadowBlur\",0,C()),E.addGetterSetter(Ft,\"shadowOpacity\",1,C()),E.addComponentsGetterSetter(Ft,\"shadowOffset\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"shadowOffsetX\",0,C()),E.addGetterSetter(Ft,\"shadowOffsetY\",0,C()),E.addGetterSetter(Ft,\"fillPatternImage\"),E.addGetterSetter(Ft,\"fill\",void 0,T()),E.addGetterSetter(Ft,\"fillPatternX\",0,C()),E.addGetterSetter(Ft,\"fillPatternY\",0,C()),E.addGetterSetter(Ft,\"fillLinearGradientColorStops\"),E.addGetterSetter(Ft,\"strokeLinearGradientColorStops\"),E.addGetterSetter(Ft,\"fillRadialGradientStartRadius\",0),E.addGetterSetter(Ft,\"fillRadialGradientEndRadius\",0),E.addGetterSetter(Ft,\"fillRadialGradientColorStops\"),E.addGetterSetter(Ft,\"fillPatternRepeat\",\"repeat\"),E.addGetterSetter(Ft,\"fillEnabled\",!0),E.addGetterSetter(Ft,\"strokeEnabled\",!0),E.addGetterSetter(Ft,\"shadowEnabled\",!0),E.addGetterSetter(Ft,\"dashEnabled\",!0),E.addGetterSetter(Ft,\"strokeScaleEnabled\",!0),E.addGetterSetter(Ft,\"fillPriority\",\"color\"),E.addComponentsGetterSetter(Ft,\"fillPatternOffset\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillPatternOffsetX\",0,C()),E.addGetterSetter(Ft,\"fillPatternOffsetY\",0,C()),E.addComponentsGetterSetter(Ft,\"fillPatternScale\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillPatternScaleX\",1,C()),E.addGetterSetter(Ft,\"fillPatternScaleY\",1,C()),E.addComponentsGetterSetter(Ft,\"fillLinearGradientStartPoint\",[\"x\",\"y\"]),E.addComponentsGetterSetter(Ft,\"strokeLinearGradientStartPoint\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillLinearGradientStartPointX\",0),E.addGetterSetter(Ft,\"strokeLinearGradientStartPointX\",0),E.addGetterSetter(Ft,\"fillLinearGradientStartPointY\",0),E.addGetterSetter(Ft,\"strokeLinearGradientStartPointY\",0),E.addComponentsGetterSetter(Ft,\"fillLinearGradientEndPoint\",[\"x\",\"y\"]),E.addComponentsGetterSetter(Ft,\"strokeLinearGradientEndPoint\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillLinearGradientEndPointX\",0),E.addGetterSetter(Ft,\"strokeLinearGradientEndPointX\",0),E.addGetterSetter(Ft,\"fillLinearGradientEndPointY\",0),E.addGetterSetter(Ft,\"strokeLinearGradientEndPointY\",0),E.addComponentsGetterSetter(Ft,\"fillRadialGradientStartPoint\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillRadialGradientStartPointX\",0),E.addGetterSetter(Ft,\"fillRadialGradientStartPointY\",0),E.addComponentsGetterSetter(Ft,\"fillRadialGradientEndPoint\",[\"x\",\"y\"]),E.addGetterSetter(Ft,\"fillRadialGradientEndPointX\",0),E.addGetterSetter(Ft,\"fillRadialGradientEndPointY\",0),E.addGetterSetter(Ft,\"fillPatternRotation\",0),E.addGetterSetter(Ft,\"fillRule\",void 0,A()),E.backCompat(Ft,{dashArray:\"dash\",getDashArray:\"getDash\",setDashArray:\"getDash\",drawFunc:\"sceneFunc\",getDrawFunc:\"getSceneFunc\",setDrawFunc:\"setSceneFunc\",drawHitFunc:\"hitFunc\",getDrawHitFunc:\"getHitFunc\",setDrawHitFunc:\"setHitFunc\"});const Bt=[{x:0,y:0},{x:-1,y:-1},{x:1,y:-1},{x:1,y:1},{x:-1,y:1}],Nt=Bt.length;class Ht extends V{constructor(t){super(t),this.canvas=new v,this.hitCanvas=new x({pixelRatio:1}),this._waitingForDraw=!1,this.on(\"visibleChange.konva\",this._checkVisibility),this._checkVisibility(),this.on(\"imageSmoothingEnabledChange.konva\",this._setSmoothEnabled),this._setSmoothEnabled()}createPNGStream(){return this.canvas._canvas.createPNGStream()}getCanvas(){return this.canvas}getNativeCanvasElement(){return this.canvas._canvas}getHitCanvas(){return this.hitCanvas}getContext(){return this.getCanvas().getContext()}clear(t){return this.getContext().clear(t),this.getHitCanvas().getContext().clear(t),this}setZIndex(t){super.setZIndex(t);const e=this.getStage();return e&&e.content&&(e.content.removeChild(this.getNativeCanvasElement()),t<e.children.length-1?e.content.insertBefore(this.getNativeCanvasElement(),e.children[t+1].getCanvas()._canvas):e.content.appendChild(this.getNativeCanvasElement())),this}moveToTop(){q.prototype.moveToTop.call(this);const t=this.getStage();return t&&t.content&&(t.content.removeChild(this.getNativeCanvasElement()),t.content.appendChild(this.getNativeCanvasElement())),!0}moveUp(){if(!q.prototype.moveUp.call(this))return!1;const t=this.getStage();return!(!t||!t.content)&&(t.content.removeChild(this.getNativeCanvasElement()),this.index<t.children.length-1?t.content.insertBefore(this.getNativeCanvasElement(),t.children[this.index+1].getCanvas()._canvas):t.content.appendChild(this.getNativeCanvasElement()),!0)}moveDown(){if(q.prototype.moveDown.call(this)){const t=this.getStage();if(t){const e=t.children;t.content&&(t.content.removeChild(this.getNativeCanvasElement()),t.content.insertBefore(this.getNativeCanvasElement(),e[this.index+1].getCanvas()._canvas))}return!0}return!1}moveToBottom(){if(q.prototype.moveToBottom.call(this)){const t=this.getStage();if(t){const e=t.children;t.content&&(t.content.removeChild(this.getNativeCanvasElement()),t.content.insertBefore(this.getNativeCanvasElement(),e[1].getCanvas()._canvas))}return!0}return!1}getLayer(){return this}remove(){const t=this.getNativeCanvasElement();return q.prototype.remove.call(this),t&&t.parentNode&&g._isInDocument(t)&&t.parentNode.removeChild(t),this}getStage(){return this.parent}setSize({width:t,height:e}){return this.canvas.setSize(t,e),this.hitCanvas.setSize(t,e),this._setSmoothEnabled(),this}_validateAdd(t){const e=t.getType();\"Group\"!==e&&\"Shape\"!==e&&g.throw(\"You may only add groups and shapes to a layer.\")}_toKonvaCanvas(t){return(t=t||{}).width=t.width||this.getWidth(),t.height=t.height||this.getHeight(),t.x=void 0!==t.x?t.x:this.x(),t.y=void 0!==t.y?t.y:this.y(),q.prototype._toKonvaCanvas.call(this,t)}_checkVisibility(){const t=this.visible();this.canvas._canvas.style.display=t?\"block\":\"none\"}_setSmoothEnabled(){this.getContext()._context.imageSmoothingEnabled=this.imageSmoothingEnabled()}getWidth(){if(this.parent)return this.parent.width()}setWidth(){g.warn('Can not change width of layer. Use \"stage.width(value)\" function instead.')}getHeight(){if(this.parent)return this.parent.height()}setHeight(){g.warn('Can not change height of layer. Use \"stage.height(value)\" function instead.')}batchDraw(){return this._waitingForDraw||(this._waitingForDraw=!0,g.requestAnimFrame((()=>{this.draw(),this._waitingForDraw=!1}))),this}getIntersection(t){if(!this.isListening()||!this.isVisible())return null;let e=1,i=!1;for(;;){for(let n=0;n<Nt;n++){const s=Bt[n],r=this._getIntersection({x:t.x+s.x*e,y:t.y+s.y*e}),a=r.shape;if(a)return a;if(i=!!r.antialiased,!r.antialiased)break}if(!i)return null;e+=1}}_getIntersection(t){const e=this.hitCanvas.pixelRatio,i=this.hitCanvas.context.getImageData(Math.round(t.x*e),Math.round(t.y*e),1,1).data,n=i[3];if(255===n){const t=g._rgbToHex(i[0],i[1],i[2]),e=It[\"#\"+t];return e?{shape:e}:{antialiased:!0}}return n>0?{antialiased:!0}:{}}drawScene(t,e,i){const n=this.getLayer(),s=t||n&&n.getCanvas();return this._fire(\"beforeDraw\",{node:this}),this.clearBeforeDraw()&&s.getContext().clear(),V.prototype.drawScene.call(this,s,e,i),this._fire(\"draw\",{node:this}),this}drawHit(t,e){const i=this.getLayer(),n=t||i&&i.hitCanvas;return i&&i.clearBeforeDraw()&&i.getHitCanvas().getContext().clear(),V.prototype.drawHit.call(this,n,e),this}enableHitGraph(){return this.hitGraphEnabled(!0),this}disableHitGraph(){return this.hitGraphEnabled(!1),this}setHitGraphEnabled(t){g.warn(\"hitGraphEnabled method is deprecated. Please use layer.listening() instead.\"),this.listening(t)}getHitGraphEnabled(t){return g.warn(\"hitGraphEnabled method is deprecated. Please use layer.listening() instead.\"),this.listening()}toggleHitCanvas(){if(!this.parent||!this.parent.content)return;const t=this.parent;!!this.hitCanvas._canvas.parentNode?t.content.removeChild(this.hitCanvas._canvas):t.content.appendChild(this.hitCanvas._canvas)}destroy(){return g.releaseCanvas(this.getNativeCanvasElement(),this.getHitCanvas()._canvas),super.destroy()}}Ht.prototype.nodeType=\"Layer\",n(Ht),E.addGetterSetter(Ht,\"imageSmoothingEnabled\",!0),E.addGetterSetter(Ht,\"clearBeforeDraw\",!0),E.addGetterSetter(Ht,\"hitGraphEnabled\",!0,M());class zt extends Ht{constructor(t){super(t),this.listening(!1),g.warn('Konva.Fast layer is deprecated. Please use \"new Konva.Layer({ listening: false })\" instead.')}}zt.prototype.nodeType=\"FastLayer\",n(zt);class Wt extends V{_validateAdd(t){const e=t.getType();\"Group\"!==e&&\"Shape\"!==e&&g.throw(\"You may only add groups and shapes to groups.\")}}Wt.prototype.nodeType=\"Group\",n(Wt);const Yt=e.performance&&e.performance.now?function(){return e.performance.now()}:function(){return(new Date).getTime()};class Xt{constructor(t,e){this.id=Xt.animIdCounter++,this.frame={time:0,timeDiff:0,lastTime:Yt(),frameRate:0},this.func=t,this.setLayers(e)}setLayers(t){let e=[];return t&&(e=Array.isArray(t)?t:[t]),this.layers=e,this}getLayers(){return this.layers}addLayer(t){const e=this.layers,i=e.length;for(let n=0;n<i;n++)if(e[n]._id===t._id)return!1;return this.layers.push(t),!0}isRunning(){const t=Xt.animations,e=t.length;for(let i=0;i<e;i++)if(t[i].id===this.id)return!0;return!1}start(){return this.stop(),this.frame.timeDiff=0,this.frame.lastTime=Yt(),Xt._addAnimation(this),this}stop(){return Xt._removeAnimation(this),this}_updateFrameObject(t){this.frame.timeDiff=t-this.frame.lastTime,this.frame.lastTime=t,this.frame.time+=this.frame.timeDiff,this.frame.frameRate=1e3/this.frame.timeDiff}static _addAnimation(t){this.animations.push(t),this._handleAnimation()}static _removeAnimation(t){const e=t.id,i=this.animations,n=i.length;for(let t=0;t<n;t++)if(i[t].id===e){this.animations.splice(t,1);break}}static _runFrames(){const t={},e=this.animations;for(let i=0;i<e.length;i++){const n=e[i],s=n.layers,r=n.func;n._updateFrameObject(Yt());const a=s.length;let o;if(o=!r||!1!==r.call(n,n.frame),o)for(let e=0;e<a;e++){const i=s[e];void 0!==i._id&&(t[i._id]=i)}}for(const e in t)t.hasOwnProperty(e)&&t[e].batchDraw()}static _animationLoop(){const t=Xt;t.animations.length?(t._runFrames(),g.requestAnimFrame(t._animationLoop)):t.animRunning=!1}static _handleAnimation(){this.animRunning||(this.animRunning=!0,g.requestAnimFrame(this._animationLoop))}}Xt.animations=[],Xt.animIdCounter=0,Xt.animRunning=!1;const jt={node:1,duration:1,easing:1,onFinish:1,yoyo:1},qt=[\"fill\",\"stroke\",\"shadowColor\"];let Ut=0;class Vt{constructor(t,e,i,n,s,r,a){this.prop=t,this.propFunc=e,this.begin=n,this._pos=n,this.duration=r,this._change=0,this.prevPos=0,this.yoyo=a,this._time=0,this._position=0,this._startTime=0,this._finish=0,this.func=i,this._change=s-this.begin,this.pause()}fire(t){const e=this[t];e&&e()}setTime(t){t>this.duration?this.yoyo?(this._time=this.duration,this.reverse()):this.finish():t<0?this.yoyo?(this._time=0,this.play()):this.reset():(this._time=t,this.update())}getTime(){return this._time}setPosition(t){this.prevPos=this._pos,this.propFunc(t),this._pos=t}getPosition(t){return void 0===t&&(t=this._time),this.func(t,this.begin,this._change,this.duration)}play(){this.state=2,this._startTime=this.getTimer()-this._time,this.onEnterFrame(),this.fire(\"onPlay\")}reverse(){this.state=3,this._time=this.duration-this._time,this._startTime=this.getTimer()-this._time,this.onEnterFrame(),this.fire(\"onReverse\")}seek(t){this.pause(),this._time=t,this.update(),this.fire(\"onSeek\")}reset(){this.pause(),this._time=0,this.update(),this.fire(\"onReset\")}finish(){this.pause(),this._time=this.duration,this.update(),this.fire(\"onFinish\")}update(){this.setPosition(this.getPosition(this._time)),this.fire(\"onUpdate\")}onEnterFrame(){const t=this.getTimer()-this._startTime;2===this.state?this.setTime(t):3===this.state&&this.setTime(this.duration-t)}pause(){this.state=1,this.fire(\"onPause\")}getTimer(){return(new Date).getTime()}}class Kt{constructor(t){const e=this,n=t.node,s=n._id,r=t.easing||Qt.Linear,a=!!t.yoyo;let o,h;o=void 0===t.duration?.3:0===t.duration?.001:t.duration,this.node=n,this._id=Ut++;const l=n.getLayer()||(n instanceof i.Stage?n.getLayers():null);for(h in l||g.error(\"Tween constructor have `node` that is not in a layer. Please add node into layer first.\"),this.anim=new Xt((function(){e.tween.onEnterFrame()}),l),this.tween=new Vt(h,(function(t){e._tweenFunc(t)}),r,0,1,1e3*o,a),this._addListeners(),Kt.attrs[s]||(Kt.attrs[s]={}),Kt.attrs[s][this._id]||(Kt.attrs[s][this._id]={}),Kt.tweens[s]||(Kt.tweens[s]={}),t)void 0===jt[h]&&this._addAttr(h,t[h]);this.reset(),this.onFinish=t.onFinish,this.onReset=t.onReset,this.onUpdate=t.onUpdate}_addAttr(t,e){const i=this.node,n=i._id;let s,r,a,o,h;const l=Kt.tweens[n][t];l&&delete Kt.attrs[n][l][t];let d=i.getAttr(t);if(g._isArray(e))if(s=[],r=Math.max(e.length,d.length),\"points\"===t&&e.length!==d.length&&(e.length>d.length?(o=d,d=g._prepareArrayForTween(d,e,i.closed())):(a=e,e=g._prepareArrayForTween(e,d,i.closed()))),0===t.indexOf(\"fill\"))for(let t=0;t<r;t++)if(t%2==0)s.push(e[t]-d[t]);else{const i=g.colorToRGBA(d[t]);h=g.colorToRGBA(e[t]),d[t]=i,s.push({r:h.r-i.r,g:h.g-i.g,b:h.b-i.b,a:h.a-i.a})}else for(let t=0;t<r;t++)s.push(e[t]-d[t]);else-1!==qt.indexOf(t)?(d=g.colorToRGBA(d),h=g.colorToRGBA(e),s={r:h.r-d.r,g:h.g-d.g,b:h.b-d.b,a:h.a-d.a}):s=e-d;Kt.attrs[n][this._id][t]={start:d,diff:s,end:e,trueEnd:a,trueStart:o},Kt.tweens[n][t]=this._id}_tweenFunc(t){const e=this.node,i=Kt.attrs[e._id][this._id];let n,s,r,a,o,h,l,d;for(n in i){if(s=i[n],r=s.start,a=s.diff,d=s.end,g._isArray(r))if(o=[],l=Math.max(r.length,d.length),0===n.indexOf(\"fill\"))for(h=0;h<l;h++)h%2==0?o.push((r[h]||0)+a[h]*t):o.push(\"rgba(\"+Math.round(r[h].r+a[h].r*t)+\",\"+Math.round(r[h].g+a[h].g*t)+\",\"+Math.round(r[h].b+a[h].b*t)+\",\"+(r[h].a+a[h].a*t)+\")\");else for(h=0;h<l;h++)o.push((r[h]||0)+a[h]*t);else o=-1!==qt.indexOf(n)?\"rgba(\"+Math.round(r.r+a.r*t)+\",\"+Math.round(r.g+a.g*t)+\",\"+Math.round(r.b+a.b*t)+\",\"+(r.a+a.a*t)+\")\":r+a*t;e.setAttr(n,o)}}_addListeners(){this.tween.onPlay=()=>{this.anim.start()},this.tween.onReverse=()=>{this.anim.start()},this.tween.onPause=()=>{this.anim.stop()},this.tween.onFinish=()=>{const t=this.node,e=Kt.attrs[t._id][this._id];e.points&&e.points.trueEnd&&t.setAttr(\"points\",e.points.trueEnd),this.onFinish&&this.onFinish.call(this)},this.tween.onReset=()=>{const t=this.node,e=Kt.attrs[t._id][this._id];e.points&&e.points.trueStart&&t.points(e.points.trueStart),this.onReset&&this.onReset()},this.tween.onUpdate=()=>{this.onUpdate&&this.onUpdate.call(this)}}play(){return this.tween.play(),this}reverse(){return this.tween.reverse(),this}reset(){return this.tween.reset(),this}seek(t){return this.tween.seek(1e3*t),this}pause(){return this.tween.pause(),this}finish(){return this.tween.finish(),this}destroy(){const t=this.node._id,e=this._id,i=Kt.tweens[t];this.pause(),this.anim&&this.anim.stop();for(const e in i)delete Kt.tweens[t][e];delete Kt.attrs[t][e],Kt.tweens[t]&&(0===Object.keys(Kt.tweens[t]).length&&delete Kt.tweens[t],0===Object.keys(Kt.attrs[t]).length&&delete Kt.attrs[t])}}Kt.attrs={},Kt.tweens={},q.prototype.to=function(t){const e=t.onFinish;t.node=this,t.onFinish=function(){this.destroy(),e&&e()};new Kt(t).play()};const Qt={BackEaseIn(t,e,i,n){const s=1.70158;return i*(t/=n)*t*((s+1)*t-s)+e},BackEaseOut(t,e,i,n){const s=1.70158;return i*((t=t/n-1)*t*((s+1)*t+s)+1)+e},BackEaseInOut(t,e,i,n){let s=1.70158;return(t/=n/2)<1?i/2*(t*t*((1+(s*=1.525))*t-s))+e:i/2*((t-=2)*t*((1+(s*=1.525))*t+s)+2)+e},ElasticEaseIn(t,e,i,n,s,r){let a=0;return 0===t?e:1==(t/=n)?e+i:(r||(r=.3*n),!s||s<Math.abs(i)?(s=i,a=r/4):a=r/(2*Math.PI)*Math.asin(i/s),-s*Math.pow(2,10*(t-=1))*Math.sin((t*n-a)*(2*Math.PI)/r)+e)},ElasticEaseOut(t,e,i,n,s,r){let a=0;return 0===t?e:1==(t/=n)?e+i:(r||(r=.3*n),!s||s<Math.abs(i)?(s=i,a=r/4):a=r/(2*Math.PI)*Math.asin(i/s),s*Math.pow(2,-10*t)*Math.sin((t*n-a)*(2*Math.PI)/r)+i+e)},ElasticEaseInOut(t,e,i,n,s,r){let a=0;return 0===t?e:2==(t/=n/2)?e+i:(r||(r=n*(.3*1.5)),!s||s<Math.abs(i)?(s=i,a=r/4):a=r/(2*Math.PI)*Math.asin(i/s),t<1?s*Math.pow(2,10*(t-=1))*Math.sin((t*n-a)*(2*Math.PI)/r)*-.5+e:s*Math.pow(2,-10*(t-=1))*Math.sin((t*n-a)*(2*Math.PI)/r)*.5+i+e)},BounceEaseOut:(t,e,i,n)=>(t/=n)<1/2.75?i*(7.5625*t*t)+e:t<2/2.75?i*(7.5625*(t-=1.5/2.75)*t+.75)+e:t<2.5/2.75?i*(7.5625*(t-=2.25/2.75)*t+.9375)+e:i*(7.5625*(t-=2.625/2.75)*t+.984375)+e,BounceEaseIn:(t,e,i,n)=>i-Qt.BounceEaseOut(n-t,0,i,n)+e,BounceEaseInOut:(t,e,i,n)=>t<n/2?.5*Qt.BounceEaseIn(2*t,0,i,n)+e:.5*Qt.BounceEaseOut(2*t-n,0,i,n)+.5*i+e,EaseIn:(t,e,i,n)=>i*(t/=n)*t+e,EaseOut:(t,e,i,n)=>-i*(t/=n)*(t-2)+e,EaseInOut:(t,e,i,n)=>(t/=n/2)<1?i/2*t*t+e:-i/2*(--t*(t-2)-1)+e,StrongEaseIn:(t,e,i,n)=>i*(t/=n)*t*t*t*t+e,StrongEaseOut:(t,e,i,n)=>i*((t=t/n-1)*t*t*t*t+1)+e,StrongEaseInOut:(t,e,i,n)=>(t/=n/2)<1?i/2*t*t*t*t*t+e:i/2*((t-=2)*t*t*t*t+2)+e,Linear:(t,e,i,n)=>i*t/n+e},Jt=g._assign(i,{Util:g,Transform:s,Node:q,Container:V,Stage:Tt,stages:At,Layer:Ht,FastLayer:zt,Group:Wt,DD:b,Shape:Ft,shapes:It,Animation:Xt,Tween:Kt,Easings:Qt,Context:f,Canvas:y});class $t extends Ft{_sceneFunc(t){const e=i.getAngle(this.angle()),n=this.clockwise();t.beginPath(),t.arc(0,0,this.outerRadius(),0,e,n),t.arc(0,0,this.innerRadius(),e,0,!n),t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.outerRadius()}getHeight(){return 2*this.outerRadius()}setWidth(t){this.outerRadius(t/2)}setHeight(t){this.outerRadius(t/2)}getSelfRect(){const t=this.innerRadius(),e=this.outerRadius(),n=this.clockwise(),s=i.getAngle(n?360-this.angle():this.angle()),r=Math.cos(Math.min(s,Math.PI)),a=Math.sin(Math.min(Math.max(Math.PI,s),3*Math.PI/2)),o=Math.sin(Math.min(s,Math.PI/2)),h=r*(r>0?t:e),l=a*(a>0?t:e),d=o*(o>0?e:t);return{x:h,y:n?-1*d:l,width:1*e-h,height:d-l}}}function Zt(t,e,i,n,s,r,a){const o=Math.sqrt(Math.pow(i-t,2)+Math.pow(n-e,2)),h=Math.sqrt(Math.pow(s-i,2)+Math.pow(r-n,2)),l=a*o/(o+h),d=a*h/(o+h);return[i-l*(s-t),n-l*(r-e),i+d*(s-t),n+d*(r-e)]}function te(t,e){const i=t.length,n=[];for(let s=2;s<i-2;s+=2){const i=Zt(t[s-2],t[s-1],t[s],t[s+1],t[s+2],t[s+3],e);isNaN(i[0])||(n.push(i[0]),n.push(i[1]),n.push(t[s]),n.push(t[s+1]),n.push(i[2]),n.push(i[3]))}return n}$t.prototype._centroid=!0,$t.prototype.className=\"Arc\",$t.prototype._attrsAffectingSize=[\"innerRadius\",\"outerRadius\",\"angle\",\"clockwise\"],n($t),E.addGetterSetter($t,\"innerRadius\",0,C()),E.addGetterSetter($t,\"outerRadius\",0,C()),E.addGetterSetter($t,\"angle\",0,C()),E.addGetterSetter($t,\"clockwise\",!1,M());class ee extends Ft{constructor(t){super(t),this.on(\"pointsChange.konva tensionChange.konva closedChange.konva bezierChange.konva\",(function(){this._clearCache(\"tensionPoints\")}))}_sceneFunc(t){const e=this.points(),i=e.length,n=this.tension(),s=this.closed(),r=this.bezier();if(!i)return;let a=0;if(t.beginPath(),t.moveTo(e[0],e[1]),0!==n&&i>4){const n=this.getTensionPoints(),r=n.length;for(a=s?0:4,s||t.quadraticCurveTo(n[0],n[1],n[2],n[3]);a<r-2;)t.bezierCurveTo(n[a++],n[a++],n[a++],n[a++],n[a++],n[a++]);s||t.quadraticCurveTo(n[r-2],n[r-1],e[i-2],e[i-1])}else if(r)for(a=2;a<i;)t.bezierCurveTo(e[a++],e[a++],e[a++],e[a++],e[a++],e[a++]);else for(a=2;a<i;a+=2)t.lineTo(e[a],e[a+1]);s?(t.closePath(),t.fillStrokeShape(this)):t.strokeShape(this)}getTensionPoints(){return this._getCache(\"tensionPoints\",this._getTensionPoints)}_getTensionPoints(){return this.closed()?this._getTensionPointsClosed():te(this.points(),this.tension())}_getTensionPointsClosed(){const t=this.points(),e=t.length,i=this.tension(),n=Zt(t[e-2],t[e-1],t[0],t[1],t[2],t[3],i),s=Zt(t[e-4],t[e-3],t[e-2],t[e-1],t[0],t[1],i),r=te(t,i);return[n[2],n[3]].concat(r).concat([s[0],s[1],t[e-2],t[e-1],s[2],s[3],n[0],n[1],t[0],t[1]])}getWidth(){return this.getSelfRect().width}getHeight(){return this.getSelfRect().height}getSelfRect(){let t=this.points();if(t.length<4)return{x:t[0]||0,y:t[1]||0,width:0,height:0};t=0!==this.tension()?[t[0],t[1],...this._getTensionPoints(),t[t.length-2],t[t.length-1]]:this.points();let e,i,n=t[0],s=t[0],r=t[1],a=t[1];for(let o=0;o<t.length/2;o++)e=t[2*o],i=t[2*o+1],n=Math.min(n,e),s=Math.max(s,e),r=Math.min(r,i),a=Math.max(a,i);return{x:n,y:r,width:s-n,height:a-r}}}ee.prototype.className=\"Line\",ee.prototype._attrsAffectingSize=[\"points\",\"bezier\",\"tension\"],n(ee),E.addGetterSetter(ee,\"closed\",!1),E.addGetterSetter(ee,\"bezier\",!1),E.addGetterSetter(ee,\"tension\",0,C()),E.addGetterSetter(ee,\"points\",[],function(){if(i.isUnminified)return function(t,e){const i=Int8Array?Object.getPrototypeOf(Int8Array):null;return i&&t instanceof i||(g._isArray(t)?t.forEach((function(t){g._isNumber(t)||g.warn('\"'+e+'\" attribute has non numeric element '+t+\". Make sure that all elements are numbers.\")})):g.warn(S(t)+' is a not valid value for \"'+e+'\" attribute. The value should be a array of numbers.')),t}}());const ie=[[],[],[-.5773502691896257,.5773502691896257],[0,-.7745966692414834,.7745966692414834],[-.33998104358485626,.33998104358485626,-.8611363115940526,.8611363115940526],[0,-.5384693101056831,.5384693101056831,-.906179845938664,.906179845938664],[.6612093864662645,-.6612093864662645,-.2386191860831969,.2386191860831969,-.932469514203152,.932469514203152],[0,.4058451513773972,-.4058451513773972,-.7415311855993945,.7415311855993945,-.9491079123427585,.9491079123427585],[-.1834346424956498,.1834346424956498,-.525532409916329,.525532409916329,-.7966664774136267,.7966664774136267,-.9602898564975363,.9602898564975363],[0,-.8360311073266358,.8360311073266358,-.9681602395076261,.9681602395076261,-.3242534234038089,.3242534234038089,-.6133714327005904,.6133714327005904],[-.14887433898163122,.14887433898163122,-.4333953941292472,.4333953941292472,-.6794095682990244,.6794095682990244,-.8650633666889845,.8650633666889845,-.9739065285171717,.9739065285171717],[0,-.26954315595234496,.26954315595234496,-.5190961292068118,.5190961292068118,-.7301520055740494,.7301520055740494,-.8870625997680953,.8870625997680953,-.978228658146057,.978228658146057],[-.1252334085114689,.1252334085114689,-.3678314989981802,.3678314989981802,-.5873179542866175,.5873179542866175,-.7699026741943047,.7699026741943047,-.9041172563704749,.9041172563704749,-.9815606342467192,.9815606342467192],[0,-.2304583159551348,.2304583159551348,-.44849275103644687,.44849275103644687,-.6423493394403402,.6423493394403402,-.8015780907333099,.8015780907333099,-.9175983992229779,.9175983992229779,-.9841830547185881,.9841830547185881],[-.10805494870734367,.10805494870734367,-.31911236892788974,.31911236892788974,-.5152486363581541,.5152486363581541,-.6872929048116855,.6872929048116855,-.827201315069765,.827201315069765,-.9284348836635735,.9284348836635735,-.9862838086968123,.9862838086968123],[0,-.20119409399743451,.20119409399743451,-.3941513470775634,.3941513470775634,-.5709721726085388,.5709721726085388,-.7244177313601701,.7244177313601701,-.8482065834104272,.8482065834104272,-.937273392400706,.937273392400706,-.9879925180204854,.9879925180204854],[-.09501250983763744,.09501250983763744,-.2816035507792589,.2816035507792589,-.45801677765722737,.45801677765722737,-.6178762444026438,.6178762444026438,-.755404408355003,.755404408355003,-.8656312023878318,.8656312023878318,-.9445750230732326,.9445750230732326,-.9894009349916499,.9894009349916499],[0,-.17848418149584785,.17848418149584785,-.3512317634538763,.3512317634538763,-.5126905370864769,.5126905370864769,-.6576711592166907,.6576711592166907,-.7815140038968014,.7815140038968014,-.8802391537269859,.8802391537269859,-.9506755217687678,.9506755217687678,-.9905754753144174,.9905754753144174],[-.0847750130417353,.0847750130417353,-.2518862256915055,.2518862256915055,-.41175116146284263,.41175116146284263,-.5597708310739475,.5597708310739475,-.6916870430603532,.6916870430603532,-.8037049589725231,.8037049589725231,-.8926024664975557,.8926024664975557,-.9558239495713977,.9558239495713977,-.9915651684209309,.9915651684209309],[0,-.16035864564022537,.16035864564022537,-.31656409996362983,.31656409996362983,-.46457074137596094,.46457074137596094,-.600545304661681,.600545304661681,-.7209661773352294,.7209661773352294,-.8227146565371428,.8227146565371428,-.9031559036148179,.9031559036148179,-.96020815213483,.96020815213483,-.9924068438435844,.9924068438435844],[-.07652652113349734,.07652652113349734,-.22778585114164507,.22778585114164507,-.37370608871541955,.37370608871541955,-.5108670019508271,.5108670019508271,-.636053680726515,.636053680726515,-.7463319064601508,.7463319064601508,-.8391169718222188,.8391169718222188,-.912234428251326,.912234428251326,-.9639719272779138,.9639719272779138,-.9931285991850949,.9931285991850949],[0,-.1455618541608951,.1455618541608951,-.2880213168024011,.2880213168024011,-.4243421202074388,.4243421202074388,-.5516188358872198,.5516188358872198,-.6671388041974123,.6671388041974123,-.7684399634756779,.7684399634756779,-.8533633645833173,.8533633645833173,-.9200993341504008,.9200993341504008,-.9672268385663063,.9672268385663063,-.9937521706203895,.9937521706203895],[-.06973927331972223,.06973927331972223,-.20786042668822127,.20786042668822127,-.34193582089208424,.34193582089208424,-.469355837986757,.469355837986757,-.5876404035069116,.5876404035069116,-.6944872631866827,.6944872631866827,-.7878168059792081,.7878168059792081,-.8658125777203002,.8658125777203002,-.926956772187174,.926956772187174,-.9700604978354287,.9700604978354287,-.9942945854823992,.9942945854823992],[0,-.1332568242984661,.1332568242984661,-.26413568097034495,.26413568097034495,-.3903010380302908,.3903010380302908,-.5095014778460075,.5095014778460075,-.6196098757636461,.6196098757636461,-.7186613631319502,.7186613631319502,-.8048884016188399,.8048884016188399,-.8767523582704416,.8767523582704416,-.9329710868260161,.9329710868260161,-.9725424712181152,.9725424712181152,-.9947693349975522,.9947693349975522],[-.06405689286260563,.06405689286260563,-.1911188674736163,.1911188674736163,-.3150426796961634,.3150426796961634,-.4337935076260451,.4337935076260451,-.5454214713888396,.5454214713888396,-.6480936519369755,.6480936519369755,-.7401241915785544,.7401241915785544,-.820001985973903,.820001985973903,-.8864155270044011,.8864155270044011,-.9382745520027328,.9382745520027328,-.9747285559713095,.9747285559713095,-.9951872199970213,.9951872199970213]],ne=[[],[],[1,1],[.8888888888888888,.5555555555555556,.5555555555555556],[.6521451548625461,.6521451548625461,.34785484513745385,.34785484513745385],[.5688888888888889,.47862867049936647,.47862867049936647,.23692688505618908,.23692688505618908],[.3607615730481386,.3607615730481386,.46791393457269104,.46791393457269104,.17132449237917036,.17132449237917036],[.4179591836734694,.3818300505051189,.3818300505051189,.27970539148927664,.27970539148927664,.1294849661688697,.1294849661688697],[.362683783378362,.362683783378362,.31370664587788727,.31370664587788727,.22238103445337448,.22238103445337448,.10122853629037626,.10122853629037626],[.3302393550012598,.1806481606948574,.1806481606948574,.08127438836157441,.08127438836157441,.31234707704000286,.31234707704000286,.26061069640293544,.26061069640293544],[.29552422471475287,.29552422471475287,.26926671930999635,.26926671930999635,.21908636251598204,.21908636251598204,.1494513491505806,.1494513491505806,.06667134430868814,.06667134430868814],[.2729250867779006,.26280454451024665,.26280454451024665,.23319376459199048,.23319376459199048,.18629021092773426,.18629021092773426,.1255803694649046,.1255803694649046,.05566856711617366,.05566856711617366],[.24914704581340277,.24914704581340277,.2334925365383548,.2334925365383548,.20316742672306592,.20316742672306592,.16007832854334622,.16007832854334622,.10693932599531843,.10693932599531843,.04717533638651183,.04717533638651183],[.2325515532308739,.22628318026289723,.22628318026289723,.2078160475368885,.2078160475368885,.17814598076194574,.17814598076194574,.13887351021978725,.13887351021978725,.09212149983772845,.09212149983772845,.04048400476531588,.04048400476531588],[.2152638534631578,.2152638534631578,.2051984637212956,.2051984637212956,.18553839747793782,.18553839747793782,.15720316715819355,.15720316715819355,.12151857068790319,.12151857068790319,.08015808715976021,.08015808715976021,.03511946033175186,.03511946033175186],[.2025782419255613,.19843148532711158,.19843148532711158,.1861610000155622,.1861610000155622,.16626920581699392,.16626920581699392,.13957067792615432,.13957067792615432,.10715922046717194,.10715922046717194,.07036604748810812,.07036604748810812,.03075324199611727,.03075324199611727],[.1894506104550685,.1894506104550685,.18260341504492358,.18260341504492358,.16915651939500254,.16915651939500254,.14959598881657674,.14959598881657674,.12462897125553388,.12462897125553388,.09515851168249279,.09515851168249279,.062253523938647894,.062253523938647894,.027152459411754096,.027152459411754096],[.17944647035620653,.17656270536699264,.17656270536699264,.16800410215645004,.16800410215645004,.15404576107681028,.15404576107681028,.13513636846852548,.13513636846852548,.11188384719340397,.11188384719340397,.08503614831717918,.08503614831717918,.0554595293739872,.0554595293739872,.02414830286854793,.02414830286854793],[.1691423829631436,.1691423829631436,.16427648374583273,.16427648374583273,.15468467512626524,.15468467512626524,.14064291467065065,.14064291467065065,.12255520671147846,.12255520671147846,.10094204410628717,.10094204410628717,.07642573025488905,.07642573025488905,.0497145488949698,.0497145488949698,.02161601352648331,.02161601352648331],[.1610544498487837,.15896884339395434,.15896884339395434,.15276604206585967,.15276604206585967,.1426067021736066,.1426067021736066,.12875396253933621,.12875396253933621,.11156664554733399,.11156664554733399,.09149002162245,.09149002162245,.06904454273764123,.06904454273764123,.0448142267656996,.0448142267656996,.019461788229726478,.019461788229726478],[.15275338713072584,.15275338713072584,.14917298647260374,.14917298647260374,.14209610931838204,.14209610931838204,.13168863844917664,.13168863844917664,.11819453196151841,.11819453196151841,.10193011981724044,.10193011981724044,.08327674157670475,.08327674157670475,.06267204833410907,.06267204833410907,.04060142980038694,.04060142980038694,.017614007139152118,.017614007139152118],[.14608113364969041,.14452440398997005,.14452440398997005,.13988739479107315,.13988739479107315,.13226893863333747,.13226893863333747,.12183141605372853,.12183141605372853,.10879729916714838,.10879729916714838,.09344442345603386,.09344442345603386,.0761001136283793,.0761001136283793,.057134425426857205,.057134425426857205,.036953789770852494,.036953789770852494,.016017228257774335,.016017228257774335],[.13925187285563198,.13925187285563198,.13654149834601517,.13654149834601517,.13117350478706238,.13117350478706238,.12325237681051242,.12325237681051242,.11293229608053922,.11293229608053922,.10041414444288096,.10041414444288096,.08594160621706773,.08594160621706773,.06979646842452049,.06979646842452049,.052293335152683286,.052293335152683286,.03377490158481415,.03377490158481415,.0146279952982722,.0146279952982722],[.13365457218610619,.1324620394046966,.1324620394046966,.12890572218808216,.12890572218808216,.12304908430672953,.12304908430672953,.11499664022241136,.11499664022241136,.10489209146454141,.10489209146454141,.09291576606003515,.09291576606003515,.07928141177671895,.07928141177671895,.06423242140852585,.06423242140852585,.04803767173108467,.04803767173108467,.030988005856979445,.030988005856979445,.013411859487141771,.013411859487141771],[.12793819534675216,.12793819534675216,.1258374563468283,.1258374563468283,.12167047292780339,.12167047292780339,.1155056680537256,.1155056680537256,.10744427011596563,.10744427011596563,.09761865210411388,.09761865210411388,.08619016153195327,.08619016153195327,.0733464814110803,.0733464814110803,.05929858491543678,.05929858491543678,.04427743881741981,.04427743881741981,.028531388628933663,.028531388628933663,.0123412297999872,.0123412297999872]],se=[[1],[1,1],[1,2,1],[1,3,3,1]],re=(t,e,i)=>{let n,s;const r=i/2;n=0;for(let i=0;i<20;i++)s=r*ie[20][i]+r,n+=ne[20][i]*oe(t,e,s);return r*n},ae=(t,e,i)=>{void 0===i&&(i=1);const n=t[0]-2*t[1]+t[2],s=e[0]-2*e[1]+e[2],r=2*t[1]-2*t[0],a=2*e[1]-2*e[0],o=4*(n*n+s*s),h=4*(n*r+s*a),l=r*r+a*a;if(0===o)return i*Math.sqrt(Math.pow(t[2]-t[0],2)+Math.pow(e[2]-e[0],2));const d=h/(2*o),c=i+d,g=l/o-d*d,u=c*c+g>0?Math.sqrt(c*c+g):0,f=d*d+g>0?Math.sqrt(d*d+g):0,p=d+Math.sqrt(d*d+g)!==0?g*Math.log(Math.abs((c+u)/(d+f))):0;return Math.sqrt(o)/2*(c*u-d*f+p)};function oe(t,e,i){const n=he(1,i,t),s=he(1,i,e),r=n*n+s*s;return Math.sqrt(r)}const he=(t,e,i)=>{const n=i.length-1;let s,r;if(0===n)return 0;if(0===t){r=0;for(let t=0;t<=n;t++)r+=se[n][t]*Math.pow(1-e,n-t)*Math.pow(e,t)*i[t];return r}s=new Array(n);for(let t=0;t<n;t++)s[t]=n*(i[t+1]-i[t]);return he(t-1,e,s)},le=(t,e,i)=>{let n=1,s=t/e,r=(t-i(s))/e,a=0;for(;n>.001;){const o=i(s+r),h=Math.abs(t-o)/e;if(h<n)n=h,s+=r;else{const a=i(s-r),o=Math.abs(t-a)/e;o<n?(n=o,s-=r):r/=2}if(a++,a>500)break}return s};class de extends Ft{constructor(t){super(t),this.dataArray=[],this.pathLength=0,this._readDataAttribute(),this.on(\"dataChange.konva\",(function(){this._readDataAttribute()}))}_readDataAttribute(){this.dataArray=de.parsePathData(this.data()),this.pathLength=de.getPathLength(this.dataArray)}_sceneFunc(t){const e=this.dataArray;t.beginPath();let i=!1;for(let n=0;n<e.length;n++){const s=e[n].command,r=e[n].points;switch(s){case\"L\":t.lineTo(r[0],r[1]);break;case\"M\":t.moveTo(r[0],r[1]);break;case\"C\":t.bezierCurveTo(r[0],r[1],r[2],r[3],r[4],r[5]);break;case\"Q\":t.quadraticCurveTo(r[0],r[1],r[2],r[3]);break;case\"A\":const e=r[0],n=r[1],s=r[2],a=r[3],o=r[4],h=r[5],l=r[6],d=r[7],c=s>a?s:a,g=s>a?1:s/a,u=s>a?a/s:1;t.translate(e,n),t.rotate(l),t.scale(g,u),t.arc(0,0,c,o,o+h,1-d),t.scale(1/g,1/u),t.rotate(-l),t.translate(-e,-n);break;case\"z\":i=!0,t.closePath()}}i||this.hasFill()?t.fillStrokeShape(this):t.strokeShape(this)}getSelfRect(){let t=[];this.dataArray.forEach((function(e){if(\"A\"===e.command){const i=e.points[4],n=e.points[5],s=e.points[4]+n;let r=Math.PI/180;if(Math.abs(i-s)<r&&(r=Math.abs(i-s)),n<0)for(let n=i-r;n>s;n-=r){const i=de.getPointOnEllipticalArc(e.points[0],e.points[1],e.points[2],e.points[3],n,0);t.push(i.x,i.y)}else for(let n=i+r;n<s;n+=r){const i=de.getPointOnEllipticalArc(e.points[0],e.points[1],e.points[2],e.points[3],n,0);t.push(i.x,i.y)}}else if(\"C\"===e.command)for(let i=0;i<=1;i+=.01){const n=de.getPointOnCubicBezier(i,e.start.x,e.start.y,e.points[0],e.points[1],e.points[2],e.points[3],e.points[4],e.points[5]);t.push(n.x,n.y)}else t=t.concat(e.points)}));let e,i,n=t[0],s=t[0],r=t[1],a=t[1];for(let o=0;o<t.length/2;o++)e=t[2*o],i=t[2*o+1],isNaN(e)||(n=Math.min(n,e),s=Math.max(s,e)),isNaN(i)||(r=Math.min(r,i),a=Math.max(a,i));return{x:n,y:r,width:s-n,height:a-r}}getLength(){return this.pathLength}getPointAtLength(t){return de.getPointAtLengthOfDataArray(t,this.dataArray)}static getLineLength(t,e,i,n){return Math.sqrt((i-t)*(i-t)+(n-e)*(n-e))}static getPathLength(t){let e=0;for(let i=0;i<t.length;++i)e+=t[i].pathLength;return e}static getPointAtLengthOfDataArray(t,e){let i,n=0,s=e.length;if(!s)return null;for(;n<s&&t>e[n].pathLength;)t-=e[n].pathLength,++n;if(n===s)return i=e[n-1].points.slice(-2),{x:i[0],y:i[1]};if(t<.01){return\"M\"===e[n].command?(i=e[n].points.slice(0,2),{x:i[0],y:i[1]}):{x:e[n].start.x,y:e[n].start.y}}const r=e[n],a=r.points;switch(r.command){case\"L\":return de.getPointOnLine(t,r.start.x,r.start.y,a[0],a[1]);case\"C\":return de.getPointOnCubicBezier(le(t,de.getPathLength(e),(t=>re([r.start.x,a[0],a[2],a[4]],[r.start.y,a[1],a[3],a[5]],t))),r.start.x,r.start.y,a[0],a[1],a[2],a[3],a[4],a[5]);case\"Q\":return de.getPointOnQuadraticBezier(le(t,de.getPathLength(e),(t=>ae([r.start.x,a[0],a[2]],[r.start.y,a[1],a[3]],t))),r.start.x,r.start.y,a[0],a[1],a[2],a[3]);case\"A\":const i=a[0],n=a[1],s=a[2],o=a[3],h=a[5],l=a[6];let d=a[4];return d+=h*t/r.pathLength,de.getPointOnEllipticalArc(i,n,s,o,d,l)}return null}static getPointOnLine(t,e,i,n,s,r,a){r=null!=r?r:e,a=null!=a?a:i;const o=this.getLineLength(e,i,n,s);if(o<1e-10)return{x:e,y:i};if(n===e)return{x:r,y:a+(s>i?t:-t)};const h=(s-i)/(n-e),l=Math.sqrt(t*t/(1+h*h))*(n<e?-1:1),d=h*l;if(Math.abs(a-i-h*(r-e))<1e-10)return{x:r+l,y:a+d};const c=((r-e)*(n-e)+(a-i)*(s-i))/(o*o),g=e+c*(n-e),u=i+c*(s-i),f=this.getLineLength(r,a,g,u),p=Math.sqrt(t*t-f*f),m=Math.sqrt(p*p/(1+h*h))*(n<e?-1:1);return{x:g+m,y:u+h*m}}static getPointOnCubicBezier(t,e,i,n,s,r,a,o,h){function l(t){return t*t*t}function d(t){return 3*t*t*(1-t)}function c(t){return 3*t*(1-t)*(1-t)}function g(t){return(1-t)*(1-t)*(1-t)}return{x:o*l(t)+r*d(t)+n*c(t)+e*g(t),y:h*l(t)+a*d(t)+s*c(t)+i*g(t)}}static getPointOnQuadraticBezier(t,e,i,n,s,r,a){function o(t){return t*t}function h(t){return 2*t*(1-t)}function l(t){return(1-t)*(1-t)}return{x:r*o(t)+n*h(t)+e*l(t),y:a*o(t)+s*h(t)+i*l(t)}}static getPointOnEllipticalArc(t,e,i,n,s,r){const a=Math.cos(r),o=Math.sin(r),h=i*Math.cos(s),l=n*Math.sin(s);return{x:t+(h*a-l*o),y:e+(h*o+l*a)}}static parsePathData(t){if(!t)return[];let e=t;const i=[\"m\",\"M\",\"l\",\"L\",\"v\",\"V\",\"h\",\"H\",\"z\",\"Z\",\"c\",\"C\",\"q\",\"Q\",\"t\",\"T\",\"s\",\"S\",\"a\",\"A\"];e=e.replace(new RegExp(\" \",\"g\"),\",\");for(let t=0;t<i.length;t++)e=e.replace(new RegExp(i[t],\"g\"),\"|\"+i[t]);const n=e.split(\"|\"),s=[],r=[];let a=0,o=0;const h=/([-+]?((\\d+\\.\\d+)|((\\d+)|(\\.\\d+)))(?:e[-+]?\\d+)?)/gi;let l;for(let t=1;t<n.length;t++){let e=n[t],i=e.charAt(0);for(e=e.slice(1),r.length=0;l=h.exec(e);)r.push(l[0]);const d=[];for(let t=0,e=r.length;t<e;t++){if(\"00\"===r[t]){d.push(0,0);continue}const e=parseFloat(r[t]);isNaN(e)?d.push(0):d.push(e)}for(;d.length>0&&!isNaN(d[0]);){let t=\"\",e=[];const n=a,r=o;let h,l,c,g,u,f,p,m,_,y;switch(i){case\"l\":a+=d.shift(),o+=d.shift(),t=\"L\",e.push(a,o);break;case\"L\":a=d.shift(),o=d.shift(),e.push(a,o);break;case\"m\":const n=d.shift(),r=d.shift();if(a+=n,o+=r,t=\"M\",s.length>2&&\"z\"===s[s.length-1].command)for(let t=s.length-2;t>=0;t--)if(\"M\"===s[t].command){a=s[t].points[0]+n,o=s[t].points[1]+r;break}e.push(a,o),i=\"l\";break;case\"M\":a=d.shift(),o=d.shift(),t=\"M\",e.push(a,o),i=\"L\";break;case\"h\":a+=d.shift(),t=\"L\",e.push(a,o);break;case\"H\":a=d.shift(),t=\"L\",e.push(a,o);break;case\"v\":o+=d.shift(),t=\"L\",e.push(a,o);break;case\"V\":o=d.shift(),t=\"L\",e.push(a,o);break;case\"C\":e.push(d.shift(),d.shift(),d.shift(),d.shift()),a=d.shift(),o=d.shift(),e.push(a,o);break;case\"c\":e.push(a+d.shift(),o+d.shift(),a+d.shift(),o+d.shift()),a+=d.shift(),o+=d.shift(),t=\"C\",e.push(a,o);break;case\"S\":l=a,c=o,h=s[s.length-1],\"C\"===h.command&&(l=a+(a-h.points[2]),c=o+(o-h.points[3])),e.push(l,c,d.shift(),d.shift()),a=d.shift(),o=d.shift(),t=\"C\",e.push(a,o);break;case\"s\":l=a,c=o,h=s[s.length-1],\"C\"===h.command&&(l=a+(a-h.points[2]),c=o+(o-h.points[3])),e.push(l,c,a+d.shift(),o+d.shift()),a+=d.shift(),o+=d.shift(),t=\"C\",e.push(a,o);break;case\"Q\":e.push(d.shift(),d.shift()),a=d.shift(),o=d.shift(),e.push(a,o);break;case\"q\":e.push(a+d.shift(),o+d.shift()),a+=d.shift(),o+=d.shift(),t=\"Q\",e.push(a,o);break;case\"T\":l=a,c=o,h=s[s.length-1],\"Q\"===h.command&&(l=a+(a-h.points[0]),c=o+(o-h.points[1])),a=d.shift(),o=d.shift(),t=\"Q\",e.push(l,c,a,o);break;case\"t\":l=a,c=o,h=s[s.length-1],\"Q\"===h.command&&(l=a+(a-h.points[0]),c=o+(o-h.points[1])),a+=d.shift(),o+=d.shift(),t=\"Q\",e.push(l,c,a,o);break;case\"A\":g=d.shift(),u=d.shift(),f=d.shift(),p=d.shift(),m=d.shift(),_=a,y=o,a=d.shift(),o=d.shift(),t=\"A\",e=this.convertEndpointToCenterParameterization(_,y,a,o,p,m,g,u,f);break;case\"a\":g=d.shift(),u=d.shift(),f=d.shift(),p=d.shift(),m=d.shift(),_=a,y=o,a+=d.shift(),o+=d.shift(),t=\"A\",e=this.convertEndpointToCenterParameterization(_,y,a,o,p,m,g,u,f)}s.push({command:t||i,points:e,start:{x:n,y:r},pathLength:this.calcLength(n,r,t||i,e)})}\"z\"!==i&&\"Z\"!==i||s.push({command:\"z\",points:[],start:void 0,pathLength:0})}return s}static calcLength(t,e,i,n){let s,r,a,o;const h=de;switch(i){case\"L\":return h.getLineLength(t,e,n[0],n[1]);case\"C\":return re([t,n[0],n[2],n[4]],[e,n[1],n[3],n[5]],1);case\"Q\":return ae([t,n[0],n[2]],[e,n[1],n[3]],1);case\"A\":s=0;const i=n[4],l=n[5],d=n[4]+l;let c=Math.PI/180;if(Math.abs(i-d)<c&&(c=Math.abs(i-d)),r=h.getPointOnEllipticalArc(n[0],n[1],n[2],n[3],i,0),l<0)for(o=i-c;o>d;o-=c)a=h.getPointOnEllipticalArc(n[0],n[1],n[2],n[3],o,0),s+=h.getLineLength(r.x,r.y,a.x,a.y),r=a;else for(o=i+c;o<d;o+=c)a=h.getPointOnEllipticalArc(n[0],n[1],n[2],n[3],o,0),s+=h.getLineLength(r.x,r.y,a.x,a.y),r=a;return a=h.getPointOnEllipticalArc(n[0],n[1],n[2],n[3],d,0),s+=h.getLineLength(r.x,r.y,a.x,a.y),s}return 0}static convertEndpointToCenterParameterization(t,e,i,n,s,r,a,o,h){const l=h*(Math.PI/180),d=Math.cos(l)*(t-i)/2+Math.sin(l)*(e-n)/2,c=-1*Math.sin(l)*(t-i)/2+Math.cos(l)*(e-n)/2,g=d*d/(a*a)+c*c/(o*o);g>1&&(a*=Math.sqrt(g),o*=Math.sqrt(g));let u=Math.sqrt((a*a*(o*o)-a*a*(c*c)-o*o*(d*d))/(a*a*(c*c)+o*o*(d*d)));s===r&&(u*=-1),isNaN(u)&&(u=0);const f=u*a*c/o,p=u*-o*d/a,m=(t+i)/2+Math.cos(l)*f-Math.sin(l)*p,_=(e+n)/2+Math.sin(l)*f+Math.cos(l)*p,y=function(t){return Math.sqrt(t[0]*t[0]+t[1]*t[1])},v=function(t,e){return(t[0]*e[0]+t[1]*e[1])/(y(t)*y(e))},x=function(t,e){return(t[0]*e[1]<t[1]*e[0]?-1:1)*Math.acos(v(t,e))},b=x([1,0],[(d-f)/a,(c-p)/o]),S=[(d-f)/a,(c-p)/o],w=[(-1*d-f)/a,(-1*c-p)/o];let C=x(S,w);return v(S,w)<=-1&&(C=Math.PI),v(S,w)>=1&&(C=0),0===r&&C>0&&(C-=2*Math.PI),1===r&&C<0&&(C+=2*Math.PI),[m,_,a,o,b,C,l,r]}}de.prototype.className=\"Path\",de.prototype._attrsAffectingSize=[\"data\"],n(de),E.addGetterSetter(de,\"data\");class ce extends ee{_sceneFunc(t){super._sceneFunc(t);const e=2*Math.PI,i=this.points();let n=i;const s=0!==this.tension()&&i.length>4;s&&(n=this.getTensionPoints());const r=this.pointerLength(),a=i.length;let o,h;if(s){const t=[n[n.length-4],n[n.length-3],n[n.length-2],n[n.length-1],i[a-2],i[a-1]],e=de.calcLength(n[n.length-4],n[n.length-3],\"C\",t),s=de.getPointOnQuadraticBezier(Math.min(1,1-r/e),t[0],t[1],t[2],t[3],t[4],t[5]);o=i[a-2]-s.x,h=i[a-1]-s.y}else o=i[a-2]-i[a-4],h=i[a-1]-i[a-3];const l=(Math.atan2(h,o)+e)%e,d=this.pointerWidth();this.pointerAtEnding()&&(t.save(),t.beginPath(),t.translate(i[a-2],i[a-1]),t.rotate(l),t.moveTo(0,0),t.lineTo(-r,d/2),t.lineTo(-r,-d/2),t.closePath(),t.restore(),this.__fillStroke(t)),this.pointerAtBeginning()&&(t.save(),t.beginPath(),t.translate(i[0],i[1]),s?(o=(n[0]+n[2])/2-i[0],h=(n[1]+n[3])/2-i[1]):(o=i[2]-i[0],h=i[3]-i[1]),t.rotate((Math.atan2(-h,-o)+e)%e),t.moveTo(0,0),t.lineTo(-r,d/2),t.lineTo(-r,-d/2),t.closePath(),t.restore(),this.__fillStroke(t))}__fillStroke(t){const e=this.dashEnabled();e&&(this.attrs.dashEnabled=!1,t.setLineDash([])),t.fillStrokeShape(this),e&&(this.attrs.dashEnabled=!0)}getSelfRect(){const t=super.getSelfRect(),e=this.pointerWidth()/2;return{x:t.x,y:t.y-e,width:t.width,height:t.height+2*e}}}ce.prototype.className=\"Arrow\",n(ce),E.addGetterSetter(ce,\"pointerLength\",10,C()),E.addGetterSetter(ce,\"pointerWidth\",10,C()),E.addGetterSetter(ce,\"pointerAtBeginning\",!1),E.addGetterSetter(ce,\"pointerAtEnding\",!0);class ge extends Ft{_sceneFunc(t){t.beginPath(),t.arc(0,0,this.attrs.radius||0,0,2*Math.PI,!1),t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.radius()}getHeight(){return 2*this.radius()}setWidth(t){this.radius()!==t/2&&this.radius(t/2)}setHeight(t){this.radius()!==t/2&&this.radius(t/2)}}ge.prototype._centroid=!0,ge.prototype.className=\"Circle\",ge.prototype._attrsAffectingSize=[\"radius\"],n(ge),E.addGetterSetter(ge,\"radius\",0,C());class ue extends Ft{_sceneFunc(t){const e=this.radiusX(),i=this.radiusY();t.beginPath(),t.save(),e!==i&&t.scale(1,i/e),t.arc(0,0,e,0,2*Math.PI,!1),t.restore(),t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.radiusX()}getHeight(){return 2*this.radiusY()}setWidth(t){this.radiusX(t/2)}setHeight(t){this.radiusY(t/2)}}ue.prototype.className=\"Ellipse\",ue.prototype._centroid=!0,ue.prototype._attrsAffectingSize=[\"radiusX\",\"radiusY\"],n(ue),E.addComponentsGetterSetter(ue,\"radius\",[\"x\",\"y\"]),E.addGetterSetter(ue,\"radiusX\",0,C()),E.addGetterSetter(ue,\"radiusY\",0,C());class fe extends Ft{constructor(t){super(t),this._loadListener=()=>{this._requestDraw()},this.on(\"imageChange.konva\",(t=>{this._removeImageLoad(t.oldVal),this._setImageLoad()})),this._setImageLoad()}_setImageLoad(){const t=this.image();t&&t.complete||t&&4===t.readyState||t&&t.addEventListener&&t.addEventListener(\"load\",this._loadListener)}_removeImageLoad(t){t&&t.removeEventListener&&t.removeEventListener(\"load\",this._loadListener)}destroy(){return this._removeImageLoad(this.image()),super.destroy(),this}_useBufferCanvas(){const t=!!this.cornerRadius(),e=this.hasShadow();return!(!t||!e)||super._useBufferCanvas(!0)}_sceneFunc(t){const e=this.getWidth(),i=this.getHeight(),n=this.cornerRadius(),s=this.attrs.image;let r;if(s){const t=this.attrs.cropWidth,n=this.attrs.cropHeight;r=t&&n?[s,this.cropX(),this.cropY(),t,n,0,0,e,i]:[s,0,0,e,i]}(this.hasFill()||this.hasStroke()||n)&&(t.beginPath(),n?g.drawRoundedRectPath(t,e,i,n):t.rect(0,0,e,i),t.closePath(),t.fillStrokeShape(this)),s&&(n&&t.clip(),t.drawImage.apply(t,r))}_hitFunc(t){const e=this.width(),i=this.height(),n=this.cornerRadius();t.beginPath(),n?g.drawRoundedRectPath(t,e,i,n):t.rect(0,0,e,i),t.closePath(),t.fillStrokeShape(this)}getWidth(){var t,e;return null!==(t=this.attrs.width)&&void 0!==t?t:null===(e=this.image())||void 0===e?void 0:e.width}getHeight(){var t,e;return null!==(t=this.attrs.height)&&void 0!==t?t:null===(e=this.image())||void 0===e?void 0:e.height}static fromURL(t,e,i=null){const n=g.createImageElement();n.onload=function(){const t=new fe({image:n});e(t)},n.onerror=i,n.crossOrigin=\"Anonymous\",n.src=t}}fe.prototype.className=\"Image\",n(fe),E.addGetterSetter(fe,\"cornerRadius\",0,P(4)),E.addGetterSetter(fe,\"image\"),E.addComponentsGetterSetter(fe,\"crop\",[\"x\",\"y\",\"width\",\"height\"]),E.addGetterSetter(fe,\"cropX\",0,C()),E.addGetterSetter(fe,\"cropY\",0,C()),E.addGetterSetter(fe,\"cropWidth\",0,C()),E.addGetterSetter(fe,\"cropHeight\",0,C());const pe=[\"fontFamily\",\"fontSize\",\"fontStyle\",\"padding\",\"lineHeight\",\"text\",\"width\",\"height\",\"pointerDirection\",\"pointerWidth\",\"pointerHeight\"],me=\"up\",_e=\"right\",ye=\"down\",ve=\"left\",xe=pe.length;class be extends Wt{constructor(t){super(t),this.on(\"add.konva\",(function(t){this._addListeners(t.child),this._sync()}))}getText(){return this.find(\"Text\")[0]}getTag(){return this.find(\"Tag\")[0]}_addListeners(t){let e,i=this;const n=function(){i._sync()};for(e=0;e<xe;e++)t.on(pe[e]+\"Change.konva\",n)}getWidth(){return this.getText().width()}getHeight(){return this.getText().height()}_sync(){let t,e,i,n,s,r,a,o=this.getText(),h=this.getTag();if(o&&h){switch(t=o.width(),e=o.height(),i=h.pointerDirection(),n=h.pointerWidth(),a=h.pointerHeight(),s=0,r=0,i){case me:s=t/2,r=-1*a;break;case _e:s=t+n,r=e/2;break;case ye:s=t/2,r=e+a;break;case ve:s=-1*n,r=e/2}h.setAttrs({x:-1*s,y:-1*r,width:t,height:e}),o.setAttrs({x:-1*s,y:-1*r})}}}be.prototype.className=\"Label\",n(be);class Se extends Ft{_sceneFunc(t){const e=this.width(),i=this.height(),n=this.pointerDirection(),s=this.pointerWidth(),r=this.pointerHeight(),a=this.cornerRadius();let o=0,h=0,l=0,d=0;\"number\"==typeof a?o=h=l=d=Math.min(a,e/2,i/2):(o=Math.min(a[0]||0,e/2,i/2),h=Math.min(a[1]||0,e/2,i/2),d=Math.min(a[2]||0,e/2,i/2),l=Math.min(a[3]||0,e/2,i/2)),t.beginPath(),t.moveTo(o,0),n===me&&(t.lineTo((e-s)/2,0),t.lineTo(e/2,-1*r),t.lineTo((e+s)/2,0)),t.lineTo(e-h,0),t.arc(e-h,h,h,3*Math.PI/2,0,!1),n===_e&&(t.lineTo(e,(i-r)/2),t.lineTo(e+s,i/2),t.lineTo(e,(i+r)/2)),t.lineTo(e,i-d),t.arc(e-d,i-d,d,0,Math.PI/2,!1),n===ye&&(t.lineTo((e+s)/2,i),t.lineTo(e/2,i+r),t.lineTo((e-s)/2,i)),t.lineTo(l,i),t.arc(l,i-l,l,Math.PI/2,Math.PI,!1),n===ve&&(t.lineTo(0,(i+r)/2),t.lineTo(-1*s,i/2),t.lineTo(0,(i-r)/2)),t.lineTo(0,o),t.arc(o,o,o,Math.PI,3*Math.PI/2,!1),t.closePath(),t.fillStrokeShape(this)}getSelfRect(){let t=0,e=0,i=this.pointerWidth(),n=this.pointerHeight(),s=this.pointerDirection(),r=this.width(),a=this.height();return s===me?(e-=n,a+=n):s===ye?a+=n:s===ve?(t-=1.5*i,r+=i):s===_e&&(r+=1.5*i),{x:t,y:e,width:r,height:a}}}Se.prototype.className=\"Tag\",n(Se),E.addGetterSetter(Se,\"pointerDirection\",\"none\"),E.addGetterSetter(Se,\"pointerWidth\",0,C()),E.addGetterSetter(Se,\"pointerHeight\",0,C()),E.addGetterSetter(Se,\"cornerRadius\",0,P(4));class we extends Ft{_sceneFunc(t){const e=this.cornerRadius(),i=this.width(),n=this.height();t.beginPath(),e?g.drawRoundedRectPath(t,i,n,e):t.rect(0,0,i,n),t.closePath(),t.fillStrokeShape(this)}}we.prototype.className=\"Rect\",n(we),E.addGetterSetter(we,\"cornerRadius\",0,P(4));class Ce extends Ft{_sceneFunc(t){const e=this._getPoints();t.beginPath(),t.moveTo(e[0].x,e[0].y);for(let i=1;i<e.length;i++)t.lineTo(e[i].x,e[i].y);t.closePath(),t.fillStrokeShape(this)}_getPoints(){const t=this.attrs.sides,e=this.attrs.radius||0,i=[];for(let n=0;n<t;n++)i.push({x:e*Math.sin(2*n*Math.PI/t),y:-1*e*Math.cos(2*n*Math.PI/t)});return i}getSelfRect(){const t=this._getPoints();let e=t[0].x,i=t[0].y,n=t[0].x,s=t[0].y;return t.forEach((t=>{e=Math.min(e,t.x),i=Math.max(i,t.x),n=Math.min(n,t.y),s=Math.max(s,t.y)})),{x:e,y:n,width:i-e,height:s-n}}getWidth(){return 2*this.radius()}getHeight(){return 2*this.radius()}setWidth(t){this.radius(t/2)}setHeight(t){this.radius(t/2)}}Ce.prototype.className=\"RegularPolygon\",Ce.prototype._centroid=!0,Ce.prototype._attrsAffectingSize=[\"radius\"],n(Ce),E.addGetterSetter(Ce,\"radius\",0,C()),E.addGetterSetter(Ce,\"sides\",0,C());const Pe=2*Math.PI;class ke extends Ft{_sceneFunc(t){t.beginPath(),t.arc(0,0,this.innerRadius(),0,Pe,!1),t.moveTo(this.outerRadius(),0),t.arc(0,0,this.outerRadius(),Pe,0,!0),t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.outerRadius()}getHeight(){return 2*this.outerRadius()}setWidth(t){this.outerRadius(t/2)}setHeight(t){this.outerRadius(t/2)}}ke.prototype.className=\"Ring\",ke.prototype._centroid=!0,ke.prototype._attrsAffectingSize=[\"innerRadius\",\"outerRadius\"],n(ke),E.addGetterSetter(ke,\"innerRadius\",0,C()),E.addGetterSetter(ke,\"outerRadius\",0,C());class Ae extends Ft{constructor(t){super(t),this._updated=!0,this.anim=new Xt((()=>{const t=this._updated;return this._updated=!1,t})),this.on(\"animationChange.konva\",(function(){this.frameIndex(0)})),this.on(\"frameIndexChange.konva\",(function(){this._updated=!0})),this.on(\"frameRateChange.konva\",(function(){this.anim.isRunning()&&(clearInterval(this.interval),this._setInterval())}))}_sceneFunc(t){const e=this.animation(),i=this.frameIndex(),n=4*i,s=this.animations()[e],r=this.frameOffsets(),a=s[n+0],o=s[n+1],h=s[n+2],l=s[n+3],d=this.image();if((this.hasFill()||this.hasStroke())&&(t.beginPath(),t.rect(0,0,h,l),t.closePath(),t.fillStrokeShape(this)),d)if(r){const n=r[e],s=2*i;t.drawImage(d,a,o,h,l,n[s+0],n[s+1],h,l)}else t.drawImage(d,a,o,h,l,0,0,h,l)}_hitFunc(t){const e=this.animation(),i=this.frameIndex(),n=4*i,s=this.animations()[e],r=this.frameOffsets(),a=s[n+2],o=s[n+3];if(t.beginPath(),r){const n=r[e],s=2*i;t.rect(n[s+0],n[s+1],a,o)}else t.rect(0,0,a,o);t.closePath(),t.fillShape(this)}_useBufferCanvas(){return super._useBufferCanvas(!0)}_setInterval(){const t=this;this.interval=setInterval((function(){t._updateIndex()}),1e3/this.frameRate())}start(){if(this.isRunning())return;const t=this.getLayer();this.anim.setLayers(t),this._setInterval(),this.anim.start()}stop(){this.anim.stop(),clearInterval(this.interval)}isRunning(){return this.anim.isRunning()}_updateIndex(){const t=this.frameIndex(),e=this.animation();t<this.animations()[e].length/4-1?this.frameIndex(t+1):this.frameIndex(0)}}Ae.prototype.className=\"Sprite\",n(Ae),E.addGetterSetter(Ae,\"animation\"),E.addGetterSetter(Ae,\"animations\"),E.addGetterSetter(Ae,\"frameOffsets\"),E.addGetterSetter(Ae,\"image\"),E.addGetterSetter(Ae,\"frameIndex\",0,C()),E.addGetterSetter(Ae,\"frameRate\",17,C()),E.backCompat(Ae,{index:\"frameIndex\",getIndex:\"getFrameIndex\",setIndex:\"setFrameIndex\"});class Te extends Ft{_sceneFunc(t){const e=this.innerRadius(),i=this.outerRadius(),n=this.numPoints();t.beginPath(),t.moveTo(0,0-i);for(let s=1;s<2*n;s++){const r=s%2==0?i:e,a=r*Math.sin(s*Math.PI/n),o=-1*r*Math.cos(s*Math.PI/n);t.lineTo(a,o)}t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.outerRadius()}getHeight(){return 2*this.outerRadius()}setWidth(t){this.outerRadius(t/2)}setHeight(t){this.outerRadius(t/2)}}function Me(t){return[...t].reduce(((t,e,i,n)=>{if(/\\p{Emoji}/u.test(e)){const s=n[i+1];s&&/\\p{Emoji_Modifier}|\\u200D/u.test(s)?(t.push(e+s),n[i+1]=\"\"):t.push(e)}else/\\p{Regional_Indicator}{2}/u.test(e+(n[i+1]||\"\"))?t.push(e+n[i+1]):i>0&&/\\p{Mn}|\\p{Me}|\\p{Mc}/u.test(e)?t[t.length-1]+=e:e&&t.push(e);return t}),[])}Te.prototype.className=\"Star\",Te.prototype._centroid=!0,Te.prototype._attrsAffectingSize=[\"innerRadius\",\"outerRadius\"],n(Te),E.addGetterSetter(Te,\"numPoints\",5,C()),E.addGetterSetter(Te,\"innerRadius\",0,C()),E.addGetterSetter(Te,\"outerRadius\",0,C());const Ge=\"auto\",Re=\"inherit\",Ee=\"justify\",De=\"left\",Le=\"middle\",Oe=\"normal\",Ie=\" \",Fe=\"none\",Be=[\"direction\",\"fontFamily\",\"fontSize\",\"fontStyle\",\"fontVariant\",\"padding\",\"align\",\"verticalAlign\",\"lineHeight\",\"text\",\"width\",\"height\",\"wrap\",\"ellipsis\",\"letterSpacing\"],Ne=Be.length;let He;function ze(){return He||(He=g.createCanvasElement().getContext(\"2d\"),He)}class We extends Ft{constructor(t){super(function(t){return(t=t||{}).fillLinearGradientColorStops||t.fillRadialGradientColorStops||t.fillPatternImage||(t.fill=t.fill||\"black\"),t}(t)),this._partialTextX=0,this._partialTextY=0;for(let t=0;t<Ne;t++)this.on(Be[t]+\"Change.konva\",this._setTextData);this._setTextData()}_sceneFunc(t){const e=this.textArr,n=e.length;if(!this.text())return;let s,r=this.padding(),a=this.fontSize(),o=this.lineHeight()*a,h=this.verticalAlign(),l=this.direction(),d=0,c=this.align(),g=this.getWidth(),u=this.letterSpacing(),f=this.fill(),p=this.textDecoration(),m=-1!==p.indexOf(\"underline\"),_=-1!==p.indexOf(\"line-through\");l=l===Re?t.direction:l;let y=o/2,v=Le;if(i._fixTextRendering){const t=this.measureSize(\"M\");v=\"alphabetic\",y=(t.fontBoundingBoxAscent-t.fontBoundingBoxDescent)/2+o/2}for(\"rtl\"===l&&t.setAttr(\"direction\",l),t.setAttr(\"font\",this._getContextFont()),t.setAttr(\"textBaseline\",v),t.setAttr(\"textAlign\",De),h===Le?d=(this.getHeight()-n*o-2*r)/2:\"bottom\"===h&&(d=this.getHeight()-n*o-2*r),t.translate(r,d+r),s=0;s<n;s++){let h=0,d=0;const p=e[s],v=p.text,x=p.width,b=p.lastInParagraph;if(t.save(),\"right\"===c?h+=g-x-2*r:\"center\"===c&&(h+=(g-x-2*r)/2),m){t.save(),t.beginPath();const e=h,n=y+d+(i._fixTextRendering?Math.round(a/4):Math.round(a/2));t.moveTo(e,n);const s=c!==Ee||b?x:g-2*r;t.lineTo(e+Math.round(s),n),t.lineWidth=a/15;const o=this._getLinearGradient();t.strokeStyle=o||f,t.stroke(),t.restore()}if(_){t.save(),t.beginPath();const e=i._fixTextRendering?-Math.round(a/4):0;t.moveTo(h,y+d+e);const n=c!==Ee||b?x:g-2*r;t.lineTo(h+Math.round(n),y+d+e),t.lineWidth=a/15;const s=this._getLinearGradient();t.strokeStyle=s||f,t.stroke(),t.restore()}if(\"rtl\"===l||0===u&&c!==Ee)0!==u&&t.setAttr(\"letterSpacing\",`${u}px`),this._partialTextX=h,this._partialTextY=y+d,this._partialText=v,t.fillStrokeShape(this);else{const e=v.split(\" \").length-1,i=Me(v);for(let n=0;n<i.length;n++){const s=i[n];\" \"!==s||b||c!==Ee||(h+=(g-2*r-x)/e),this._partialTextX=h,this._partialTextY=y+d,this._partialText=s,t.fillStrokeShape(this),h+=this.measureSize(s).width+u}}t.restore(),n>1&&(y+=o)}}_hitFunc(t){const e=this.getWidth(),i=this.getHeight();t.beginPath(),t.rect(0,0,e,i),t.closePath(),t.fillStrokeShape(this)}setText(t){const e=g._isString(t)?t:null==t?\"\":t+\"\";return this._setAttr(\"text\",e),this}getWidth(){return this.attrs.width===Ge||void 0===this.attrs.width?this.getTextWidth()+2*this.padding():this.attrs.width}getHeight(){return this.attrs.height===Ge||void 0===this.attrs.height?this.fontSize()*this.textArr.length*this.lineHeight()+2*this.padding():this.attrs.height}getTextWidth(){return this.textWidth}getTextHeight(){return g.warn(\"text.getTextHeight() method is deprecated. Use text.height() - for full height and text.fontSize() - for one line height.\"),this.textHeight}measureSize(t){var e,i,n,s,r,a,o,h,l,d,c;let g,u=ze(),f=this.fontSize();u.save(),u.font=this._getContextFont(),g=u.measureText(t),u.restore();const p=f/100;return{actualBoundingBoxAscent:null!==(e=g.actualBoundingBoxAscent)&&void 0!==e?e:71.58203125*p,actualBoundingBoxDescent:null!==(i=g.actualBoundingBoxDescent)&&void 0!==i?i:0,actualBoundingBoxLeft:null!==(n=g.actualBoundingBoxLeft)&&void 0!==n?n:-7.421875*p,actualBoundingBoxRight:null!==(s=g.actualBoundingBoxRight)&&void 0!==s?s:75.732421875*p,alphabeticBaseline:null!==(r=g.alphabeticBaseline)&&void 0!==r?r:0,emHeightAscent:null!==(a=g.emHeightAscent)&&void 0!==a?a:100*p,emHeightDescent:null!==(o=g.emHeightDescent)&&void 0!==o?o:-20*p,fontBoundingBoxAscent:null!==(h=g.fontBoundingBoxAscent)&&void 0!==h?h:91*p,fontBoundingBoxDescent:null!==(l=g.fontBoundingBoxDescent)&&void 0!==l?l:21*p,hangingBaseline:null!==(d=g.hangingBaseline)&&void 0!==d?d:72.80000305175781*p,ideographicBaseline:null!==(c=g.ideographicBaseline)&&void 0!==c?c:-21*p,width:g.width,height:f}}_getContextFont(){return this.fontStyle()+Ie+this.fontVariant()+Ie+(this.fontSize()+\"px \")+this.fontFamily().split(\",\").map((t=>{const e=(t=t.trim()).indexOf(\" \")>=0,i=t.indexOf('\"')>=0||t.indexOf(\"'\")>=0;return e&&!i&&(t=`\"${t}\"`),t})).join(\", \")}_addTextLine(t){this.align()===Ee&&(t=t.trim());const e=this._getTextWidth(t);return this.textArr.push({text:t,width:e,lastInParagraph:!1})}_getTextWidth(t){const e=this.letterSpacing(),i=t.length;return ze().measureText(t).width+e*i}_setTextData(){let t=this.text().split(\"\\n\"),e=+this.fontSize(),i=0,n=this.lineHeight()*e,s=this.attrs.width,r=this.attrs.height,a=s!==Ge&&void 0!==s,o=r!==Ge&&void 0!==r,h=this.padding(),l=s-2*h,d=r-2*h,c=0,g=this.wrap(),u=\"char\"!==g&&g!==Fe,f=this.ellipsis();this.textArr=[],ze().font=this._getContextFont();const p=f?this._getTextWidth(\"…\"):0;for(let e=0,s=t.length;e<s;++e){let r=t[e],h=this._getTextWidth(r);if(a&&h>l)for(;r.length>0;){let t=0,e=Me(r).length,s=\"\",a=0;for(;t<e;){const i=t+e>>>1,h=Me(r).slice(0,i+1).join(\"\"),g=this._getTextWidth(h);(f&&o&&c+n>d?g+p:g)<=l?(t=i+1,s=h,a=g):e=i}if(!s)break;if(u){const e=Me(r),i=Me(s),n=e[i.length];let o;if((n===Ie||\"-\"===n)&&a<=l)o=i.length;else{const t=i.lastIndexOf(Ie),e=i.lastIndexOf(\"-\");o=Math.max(t,e)+1}o>0&&(t=o,s=e.slice(0,t).join(\"\"),a=this._getTextWidth(s))}s=s.trimRight(),this._addTextLine(s),i=Math.max(i,a),c+=n;if(this._shouldHandleEllipsis(c)){this._tryToAddEllipsisToLastLine();break}if(r=Me(r).slice(t).join(\"\").trimLeft(),r.length>0&&(h=this._getTextWidth(r),h<=l)){this._addTextLine(r),c+=n,i=Math.max(i,h);break}}else this._addTextLine(r),c+=n,i=Math.max(i,h),this._shouldHandleEllipsis(c)&&e<s-1&&this._tryToAddEllipsisToLastLine();if(this.textArr[this.textArr.length-1]&&(this.textArr[this.textArr.length-1].lastInParagraph=!0),o&&c+n>d)break}this.textHeight=e,this.textWidth=i}_shouldHandleEllipsis(t){const e=+this.fontSize(),i=this.lineHeight()*e,n=this.attrs.height,s=n!==Ge&&void 0!==n,r=n-2*this.padding();return!(this.wrap()!==Fe)||s&&t+i>r}_tryToAddEllipsisToLastLine(){const t=this.attrs.width,e=t!==Ge&&void 0!==t,i=t-2*this.padding(),n=this.ellipsis(),s=this.textArr[this.textArr.length-1];if(s&&n){if(e){this._getTextWidth(s.text+\"…\")<i||(s.text=s.text.slice(0,s.text.length-3))}this.textArr.splice(this.textArr.length-1,1),this._addTextLine(s.text+\"…\")}}getStrokeScaleEnabled(){return!0}_useBufferCanvas(){const t=-1!==this.textDecoration().indexOf(\"underline\")||-1!==this.textDecoration().indexOf(\"line-through\"),e=this.hasShadow();return!(!t||!e)||super._useBufferCanvas()}}We.prototype._fillFunc=function(t){t.fillText(this._partialText,this._partialTextX,this._partialTextY)},We.prototype._strokeFunc=function(t){t.setAttr(\"miterLimit\",2),t.strokeText(this._partialText,this._partialTextX,this._partialTextY)},We.prototype.className=\"Text\",We.prototype._attrsAffectingSize=[\"text\",\"fontSize\",\"padding\",\"wrap\",\"lineHeight\",\"letterSpacing\"],n(We),E.overWriteSetter(We,\"width\",k()),E.overWriteSetter(We,\"height\",k()),E.addGetterSetter(We,\"direction\",Re),E.addGetterSetter(We,\"fontFamily\",\"Arial\"),E.addGetterSetter(We,\"fontSize\",12,C()),E.addGetterSetter(We,\"fontStyle\",Oe),E.addGetterSetter(We,\"fontVariant\",Oe),E.addGetterSetter(We,\"padding\",0,C()),E.addGetterSetter(We,\"align\",De),E.addGetterSetter(We,\"verticalAlign\",\"top\"),E.addGetterSetter(We,\"lineHeight\",1,C()),E.addGetterSetter(We,\"wrap\",\"word\"),E.addGetterSetter(We,\"ellipsis\",!1,M()),E.addGetterSetter(We,\"letterSpacing\",0,C()),E.addGetterSetter(We,\"text\",\"\",A()),E.addGetterSetter(We,\"textDecoration\",\"\");const Ye=\"normal\";function Xe(t){t.fillText(this.partialText,0,0)}function je(t){t.strokeText(this.partialText,0,0)}class qe extends Ft{constructor(t){super(t),this.dummyCanvas=g.createCanvasElement(),this.dataArray=[],this._readDataAttribute(),this.on(\"dataChange.konva\",(function(){this._readDataAttribute(),this._setTextData()})),this.on(\"textChange.konva alignChange.konva letterSpacingChange.konva kerningFuncChange.konva fontSizeChange.konva fontFamilyChange.konva\",this._setTextData),this._setTextData()}_getTextPathLength(){return de.getPathLength(this.dataArray)}_getPointAtLength(t){if(!this.attrs.data)return null;return t-1>this.pathLength?null:de.getPointAtLengthOfDataArray(t,this.dataArray)}_readDataAttribute(){this.dataArray=de.parsePathData(this.attrs.data),this.pathLength=this._getTextPathLength()}_sceneFunc(t){t.setAttr(\"font\",this._getContextFont()),t.setAttr(\"textBaseline\",this.textBaseline()),t.setAttr(\"textAlign\",\"left\"),t.save();const e=this.textDecoration(),i=this.fill(),n=this.fontSize(),s=this.glyphInfo;\"underline\"===e&&t.beginPath();for(let i=0;i<s.length;i++){t.save();const r=s[i].p0;t.translate(r.x,r.y),t.rotate(s[i].rotation),this.partialText=s[i].text,t.fillStrokeShape(this),\"underline\"===e&&(0===i&&t.moveTo(0,n/2+1),t.lineTo(n,n/2+1)),t.restore()}\"underline\"===e&&(t.strokeStyle=i,t.lineWidth=n/20,t.stroke()),t.restore()}_hitFunc(t){t.beginPath();const e=this.glyphInfo;if(e.length>=1){const i=e[0].p0;t.moveTo(i.x,i.y)}for(let i=0;i<e.length;i++){const n=e[i].p1;t.lineTo(n.x,n.y)}t.setAttr(\"lineWidth\",this.fontSize()),t.setAttr(\"strokeStyle\",this.colorKey),t.stroke()}getTextWidth(){return this.textWidth}getTextHeight(){return g.warn(\"text.getTextHeight() method is deprecated. Use text.height() - for full height and text.fontSize() - for one line height.\"),this.textHeight}setText(t){return We.prototype.setText.call(this,t)}_getContextFont(){return We.prototype._getContextFont.call(this)}_getTextSize(t){const e=this.dummyCanvas.getContext(\"2d\");e.save(),e.font=this._getContextFont();const i=e.measureText(t);return e.restore(),{width:i.width,height:parseInt(`${this.fontSize()}`,10)}}_setTextData(){const{width:t,height:e}=this._getTextSize(this.attrs.text);if(this.textWidth=t,this.textHeight=e,this.glyphInfo=[],!this.attrs.data)return null;const i=this.letterSpacing(),n=this.align(),s=this.kerningFunc(),r=Math.max(this.textWidth+((this.attrs.text||\"\").length-1)*i,0);let a=0;\"center\"===n&&(a=Math.max(0,this.pathLength/2-r/2)),\"right\"===n&&(a=Math.max(0,this.pathLength-r));const o=Me(this.text());let h=a;for(let t=0;t<o.length;t++){const e=this._getPointAtLength(h);if(!e)return;let a=this._getTextSize(o[t]).width+i;if(\" \"===o[t]&&\"justify\"===n){const t=this.text().split(\" \").length-1;a+=(this.pathLength-r)/t}const l=this._getPointAtLength(h+a);if(!l)return;const d=de.getLineLength(e.x,e.y,l.x,l.y);let c=0;if(s)try{c=s(o[t-1],o[t])*this.fontSize()}catch(t){c=0}e.x+=c,l.x+=c,this.textWidth+=c;const g=de.getPointOnLine(c+d/2,e.x,e.y,l.x,l.y),u=Math.atan2(l.y-e.y,l.x-e.x);this.glyphInfo.push({transposeX:g.x,transposeY:g.y,text:o[t],rotation:u,p0:e,p1:l}),h+=a}}getSelfRect(){if(!this.glyphInfo.length)return{x:0,y:0,width:0,height:0};const t=[];this.glyphInfo.forEach((function(e){t.push(e.p0.x),t.push(e.p0.y),t.push(e.p1.x),t.push(e.p1.y)}));let e,i,n=t[0]||0,s=t[0]||0,r=t[1]||0,a=t[1]||0;for(let o=0;o<t.length/2;o++)e=t[2*o],i=t[2*o+1],n=Math.min(n,e),s=Math.max(s,e),r=Math.min(r,i),a=Math.max(a,i);const o=this.fontSize();return{x:n-o/2,y:r-o/2,width:s-n+o,height:a-r+o}}destroy(){return g.releaseCanvas(this.dummyCanvas),super.destroy()}}qe.prototype._fillFunc=Xe,qe.prototype._strokeFunc=je,qe.prototype._fillFuncHit=Xe,qe.prototype._strokeFuncHit=je,qe.prototype.className=\"TextPath\",qe.prototype._attrsAffectingSize=[\"text\",\"fontSize\",\"data\"],n(qe),E.addGetterSetter(qe,\"data\"),E.addGetterSetter(qe,\"fontFamily\",\"Arial\"),E.addGetterSetter(qe,\"fontSize\",12,C()),E.addGetterSetter(qe,\"fontStyle\",Ye),E.addGetterSetter(qe,\"align\",\"left\"),E.addGetterSetter(qe,\"letterSpacing\",0,C()),E.addGetterSetter(qe,\"textBaseline\",\"middle\"),E.addGetterSetter(qe,\"fontVariant\",Ye),E.addGetterSetter(qe,\"text\",\"\"),E.addGetterSetter(qe,\"textDecoration\",\"\"),E.addGetterSetter(qe,\"kerningFunc\",void 0);const Ue=\"tr-konva\",Ve=[\"resizeEnabledChange\",\"rotateAnchorOffsetChange\",\"rotateEnabledChange\",\"enabledAnchorsChange\",\"anchorSizeChange\",\"borderEnabledChange\",\"borderStrokeChange\",\"borderStrokeWidthChange\",\"borderDashChange\",\"anchorStrokeChange\",\"anchorStrokeWidthChange\",\"anchorFillChange\",\"anchorCornerRadiusChange\",\"ignoreStrokeChange\",\"anchorStyleFuncChange\"].map((t=>t+`.${Ue}`)).join(\" \"),Ke=\"nodesRect\",Qe=[\"widthChange\",\"heightChange\",\"scaleXChange\",\"scaleYChange\",\"skewXChange\",\"skewYChange\",\"rotationChange\",\"offsetXChange\",\"offsetYChange\",\"transformsEnabledChange\",\"strokeWidthChange\"],Je={\"top-left\":-45,\"top-center\":0,\"top-right\":45,\"middle-right\":-90,\"middle-left\":90,\"bottom-left\":-135,\"bottom-center\":180,\"bottom-right\":135},$e=\"ontouchstart\"in i._global;const Ze=[\"top-left\",\"top-center\",\"top-right\",\"middle-right\",\"middle-left\",\"bottom-left\",\"bottom-center\",\"bottom-right\"];function ti(t,e,i){const n=i.x+(t.x-i.x)*Math.cos(e)-(t.y-i.y)*Math.sin(e),s=i.y+(t.x-i.x)*Math.sin(e)+(t.y-i.y)*Math.cos(e);return{...t,rotation:t.rotation+e,x:n,y:s}}function ei(t,e){const i=function(t){return{x:t.x+t.width/2*Math.cos(t.rotation)+t.height/2*Math.sin(-t.rotation),y:t.y+t.height/2*Math.cos(t.rotation)+t.width/2*Math.sin(t.rotation)}}(t);return ti(t,e,i)}let ii=0;class ni extends Wt{constructor(t){super(t),this._movingAnchorName=null,this._transforming=!1,this._createElements(),this._handleMouseMove=this._handleMouseMove.bind(this),this._handleMouseUp=this._handleMouseUp.bind(this),this.update=this.update.bind(this),this.on(Ve,this.update),this.getNode()&&this.update()}attachTo(t){return this.setNode(t),this}setNode(t){return g.warn(\"tr.setNode(shape), tr.node(shape) and tr.attachTo(shape) methods are deprecated. Please use tr.nodes(nodesArray) instead.\"),this.setNodes([t])}getNode(){return this._nodes&&this._nodes[0]}_getEventNamespace(){return Ue+this._id}setNodes(t=[]){this._nodes&&this._nodes.length&&this.detach();const e=t.filter((t=>!t.isAncestorOf(this)||(g.error(\"Konva.Transformer cannot be an a child of the node you are trying to attach\"),!1)));this._nodes=t=e,1===t.length&&this.useSingleNodeRotation()?this.rotation(t[0].getAbsoluteRotation()):this.rotation(0),this._nodes.forEach((t=>{const e=()=>{1===this.nodes().length&&this.useSingleNodeRotation()&&this.rotation(this.nodes()[0].getAbsoluteRotation()),this._resetTransformCache(),this._transforming||this.isDragging()||this.update()};if(t._attrsAffectingSize.length){const i=t._attrsAffectingSize.map((t=>t+\"Change.\"+this._getEventNamespace())).join(\" \");t.on(i,e)}t.on(Qe.map((t=>t+`.${this._getEventNamespace()}`)).join(\" \"),e),t.on(`absoluteTransformChange.${this._getEventNamespace()}`,e),this._proxyDrag(t)})),this._resetTransformCache();return!!this.findOne(\".top-left\")&&this.update(),this}_proxyDrag(t){let e;t.on(`dragstart.${this._getEventNamespace()}`,(i=>{e=t.getAbsolutePosition(),this.isDragging()||t===this.findOne(\".back\")||this.startDrag(i,!1)})),t.on(`dragmove.${this._getEventNamespace()}`,(i=>{if(!e)return;const n=t.getAbsolutePosition(),s=n.x-e.x,r=n.y-e.y;this.nodes().forEach((e=>{if(e===t)return;if(e.isDragging())return;const n=e.getAbsolutePosition();e.setAbsolutePosition({x:n.x+s,y:n.y+r}),e.startDrag(i)})),e=null}))}getNodes(){return this._nodes||[]}getActiveAnchor(){return this._movingAnchorName}detach(){this._nodes&&this._nodes.forEach((t=>{t.off(\".\"+this._getEventNamespace())})),this._nodes=[],this._resetTransformCache()}_resetTransformCache(){this._clearCache(Ke),this._clearCache(\"transform\"),this._clearSelfAndDescendantCache(\"absoluteTransform\")}_getNodeRect(){return this._getCache(Ke,this.__getNodeRect)}__getNodeShape(t,e=this.rotation(),n){const s=t.getClientRect({skipTransform:!0,skipShadow:!0,skipStroke:this.ignoreStroke()}),r=t.getAbsoluteScale(n),a=t.getAbsolutePosition(n),o=s.x*r.x-t.offsetX()*r.x,h=s.y*r.y-t.offsetY()*r.y,l=(i.getAngle(t.getAbsoluteRotation())+2*Math.PI)%(2*Math.PI);return ti({x:a.x+o*Math.cos(l)+h*Math.sin(-l),y:a.y+h*Math.cos(l)+o*Math.sin(l),width:s.width*r.x,height:s.height*r.y,rotation:l},-i.getAngle(e),{x:0,y:0})}__getNodeRect(){if(!this.getNode())return{x:-1e8,y:-1e8,width:0,height:0,rotation:0};const t=[];this.nodes().map((e=>{const i=e.getClientRect({skipTransform:!0,skipShadow:!0,skipStroke:this.ignoreStroke()}),n=[{x:i.x,y:i.y},{x:i.x+i.width,y:i.y},{x:i.x+i.width,y:i.y+i.height},{x:i.x,y:i.y+i.height}],s=e.getAbsoluteTransform();n.forEach((function(e){const i=s.point(e);t.push(i)}))}));const e=new s;e.rotate(-i.getAngle(this.rotation()));let n=1/0,r=1/0,a=-1/0,o=-1/0;t.forEach((function(t){const i=e.point(t);void 0===n&&(n=a=i.x,r=o=i.y),n=Math.min(n,i.x),r=Math.min(r,i.y),a=Math.max(a,i.x),o=Math.max(o,i.y)})),e.invert();const h=e.point({x:n,y:r});return{x:h.x,y:h.y,width:a-n,height:o-r,rotation:i.getAngle(this.rotation())}}getX(){return this._getNodeRect().x}getY(){return this._getNodeRect().y}getWidth(){return this._getNodeRect().width}getHeight(){return this._getNodeRect().height}_createElements(){this._createBack(),Ze.forEach((t=>{this._createAnchor(t)})),this._createAnchor(\"rotater\")}_createAnchor(t){const e=new we({stroke:\"rgb(0, 161, 255)\",fill:\"white\",strokeWidth:1,name:t+\" _anchor\",dragDistance:0,draggable:!0,hitStrokeWidth:$e?10:\"auto\"}),n=this;e.on(\"mousedown touchstart\",(function(t){n._handleMouseDown(t)})),e.on(\"dragstart\",(t=>{e.stopDrag(),t.cancelBubble=!0})),e.on(\"dragend\",(t=>{t.cancelBubble=!0})),e.on(\"mouseenter\",(()=>{const n=i.getAngle(this.rotation()),s=this.rotateAnchorCursor(),r=function(t,e,i){if(\"rotater\"===t)return i;e+=g.degToRad(Je[t]||0);const n=(g.radToDeg(e)%360+360)%360;return g._inRange(n,337.5,360)||g._inRange(n,0,22.5)?\"ns-resize\":g._inRange(n,22.5,67.5)?\"nesw-resize\":g._inRange(n,67.5,112.5)?\"ew-resize\":g._inRange(n,112.5,157.5)?\"nwse-resize\":g._inRange(n,157.5,202.5)?\"ns-resize\":g._inRange(n,202.5,247.5)?\"nesw-resize\":g._inRange(n,247.5,292.5)?\"ew-resize\":g._inRange(n,292.5,337.5)?\"nwse-resize\":(g.error(\"Transformer has unknown angle for cursor detection: \"+n),\"pointer\")}(t,n,s);e.getStage().content&&(e.getStage().content.style.cursor=r),this._cursorChange=!0})),e.on(\"mouseout\",(()=>{e.getStage().content&&(e.getStage().content.style.cursor=\"\"),this._cursorChange=!1})),this.add(e)}_createBack(){const t=new Ft({name:\"back\",width:0,height:0,draggable:!0,sceneFunc(t,e){const i=e.getParent(),n=i.padding();t.beginPath(),t.rect(-n,-n,e.width()+2*n,e.height()+2*n),t.moveTo(e.width()/2,-n),i.rotateEnabled()&&i.rotateLineVisible()&&t.lineTo(e.width()/2,-i.rotateAnchorOffset()*g._sign(e.height())-n),t.fillStrokeShape(e)},hitFunc:(t,e)=>{if(!this.shouldOverdrawWholeArea())return;const i=this.padding();t.beginPath(),t.rect(-i,-i,e.width()+2*i,e.height()+2*i),t.fillStrokeShape(e)}});this.add(t),this._proxyDrag(t),t.on(\"dragstart\",(t=>{t.cancelBubble=!0})),t.on(\"dragmove\",(t=>{t.cancelBubble=!0})),t.on(\"dragend\",(t=>{t.cancelBubble=!0})),this.on(\"dragmove\",(t=>{this.update()}))}_handleMouseDown(t){if(this._transforming)return;this._movingAnchorName=t.target.name().split(\" \")[0];const e=this._getNodeRect(),i=e.width,n=e.height,s=Math.sqrt(Math.pow(i,2)+Math.pow(n,2));this.sin=Math.abs(n/s),this.cos=Math.abs(i/s),\"undefined\"!=typeof window&&(window.addEventListener(\"mousemove\",this._handleMouseMove),window.addEventListener(\"touchmove\",this._handleMouseMove),window.addEventListener(\"mouseup\",this._handleMouseUp,!0),window.addEventListener(\"touchend\",this._handleMouseUp,!0)),this._transforming=!0;const r=t.target.getAbsolutePosition(),a=t.target.getStage().getPointerPosition();this._anchorDragOffset={x:a.x-r.x,y:a.y-r.y},ii++,this._fire(\"transformstart\",{evt:t.evt,target:this.getNode()}),this._nodes.forEach((e=>{e._fire(\"transformstart\",{evt:t.evt,target:e})}))}_handleMouseMove(t){let e,n,s;const r=this.findOne(\".\"+this._movingAnchorName),a=r.getStage();a.setPointersPositions(t);const o=a.getPointerPosition();let h={x:o.x-this._anchorDragOffset.x,y:o.y-this._anchorDragOffset.y};const l=r.getAbsolutePosition();this.anchorDragBoundFunc()&&(h=this.anchorDragBoundFunc()(l,h,t)),r.setAbsolutePosition(h);const d=r.getAbsolutePosition();if(l.x===d.x&&l.y===d.y)return;if(\"rotater\"===this._movingAnchorName){const s=this._getNodeRect();e=r.x()-s.width/2,n=-r.y()+s.height/2;let a=Math.atan2(-n,e)+Math.PI/2;s.height<0&&(a-=Math.PI);const o=i.getAngle(this.rotation())+a,h=i.getAngle(this.rotationSnapTolerance()),l=function(t,e,n){let s=e;for(let r=0;r<t.length;r++){const a=i.getAngle(t[r]),o=Math.abs(a-e)%(2*Math.PI);Math.min(o,2*Math.PI-o)<n&&(s=a)}return s}(this.rotationSnaps(),o,h),d=ei(s,l-s.rotation);return void this._fitNodesInto(d,t)}const c=this.shiftBehavior();let g;g=\"inverted\"===c?this.keepRatio()&&!t.shiftKey:\"none\"===c?this.keepRatio():this.keepRatio()||t.shiftKey;let u=this.centeredScaling()||t.altKey;if(\"top-left\"===this._movingAnchorName){if(g){const t=u?{x:this.width()/2,y:this.height()/2}:{x:this.findOne(\".bottom-right\").x(),y:this.findOne(\".bottom-right\").y()};s=Math.sqrt(Math.pow(t.x-r.x(),2)+Math.pow(t.y-r.y(),2));const i=this.findOne(\".top-left\").x()>t.x?-1:1,a=this.findOne(\".top-left\").y()>t.y?-1:1;e=s*this.cos*i,n=s*this.sin*a,this.findOne(\".top-left\").x(t.x-e),this.findOne(\".top-left\").y(t.y-n)}}else if(\"top-center\"===this._movingAnchorName)this.findOne(\".top-left\").y(r.y());else if(\"top-right\"===this._movingAnchorName){if(g){const t=u?{x:this.width()/2,y:this.height()/2}:{x:this.findOne(\".bottom-left\").x(),y:this.findOne(\".bottom-left\").y()};s=Math.sqrt(Math.pow(r.x()-t.x,2)+Math.pow(t.y-r.y(),2));const i=this.findOne(\".top-right\").x()<t.x?-1:1,a=this.findOne(\".top-right\").y()>t.y?-1:1;e=s*this.cos*i,n=s*this.sin*a,this.findOne(\".top-right\").x(t.x+e),this.findOne(\".top-right\").y(t.y-n)}var f=r.position();this.findOne(\".top-left\").y(f.y),this.findOne(\".bottom-right\").x(f.x)}else if(\"middle-left\"===this._movingAnchorName)this.findOne(\".top-left\").x(r.x());else if(\"middle-right\"===this._movingAnchorName)this.findOne(\".bottom-right\").x(r.x());else if(\"bottom-left\"===this._movingAnchorName){if(g){const t=u?{x:this.width()/2,y:this.height()/2}:{x:this.findOne(\".top-right\").x(),y:this.findOne(\".top-right\").y()};s=Math.sqrt(Math.pow(t.x-r.x(),2)+Math.pow(r.y()-t.y,2));const i=t.x<r.x()?-1:1,a=r.y()<t.y?-1:1;e=s*this.cos*i,n=s*this.sin*a,r.x(t.x-e),r.y(t.y+n)}f=r.position(),this.findOne(\".top-left\").x(f.x),this.findOne(\".bottom-right\").y(f.y)}else if(\"bottom-center\"===this._movingAnchorName)this.findOne(\".bottom-right\").y(r.y());else if(\"bottom-right\"===this._movingAnchorName){if(g){const t=u?{x:this.width()/2,y:this.height()/2}:{x:this.findOne(\".top-left\").x(),y:this.findOne(\".top-left\").y()};s=Math.sqrt(Math.pow(r.x()-t.x,2)+Math.pow(r.y()-t.y,2));const i=this.findOne(\".bottom-right\").x()<t.x?-1:1,a=this.findOne(\".bottom-right\").y()<t.y?-1:1;e=s*this.cos*i,n=s*this.sin*a,this.findOne(\".bottom-right\").x(t.x+e),this.findOne(\".bottom-right\").y(t.y+n)}}else console.error(new Error(\"Wrong position argument of selection resizer: \"+this._movingAnchorName));if(u=this.centeredScaling()||t.altKey,u){const t=this.findOne(\".top-left\"),e=this.findOne(\".bottom-right\"),i=t.x(),n=t.y(),s=this.getWidth()-e.x(),r=this.getHeight()-e.y();e.move({x:-i,y:-n}),t.move({x:s,y:r})}const p=this.findOne(\".top-left\").getAbsolutePosition();e=p.x,n=p.y;const m=this.findOne(\".bottom-right\").x()-this.findOne(\".top-left\").x(),_=this.findOne(\".bottom-right\").y()-this.findOne(\".top-left\").y();this._fitNodesInto({x:e,y:n,width:m,height:_,rotation:i.getAngle(this.rotation())},t)}_handleMouseUp(t){this._removeEvents(t)}getAbsoluteTransform(){return this.getTransform()}_removeEvents(t){var e;if(this._transforming){this._transforming=!1,\"undefined\"!=typeof window&&(window.removeEventListener(\"mousemove\",this._handleMouseMove),window.removeEventListener(\"touchmove\",this._handleMouseMove),window.removeEventListener(\"mouseup\",this._handleMouseUp,!0),window.removeEventListener(\"touchend\",this._handleMouseUp,!0));const i=this.getNode();ii--,this._fire(\"transformend\",{evt:t,target:i}),null===(e=this.getLayer())||void 0===e||e.batchDraw(),i&&this._nodes.forEach((e=>{var i;e._fire(\"transformend\",{evt:t,target:e}),null===(i=e.getLayer())||void 0===i||i.batchDraw()})),this._movingAnchorName=null}}_fitNodesInto(t,e){const n=this._getNodeRect();if(g._inRange(t.width,2*-this.padding()-1,1))return void this.update();if(g._inRange(t.height,2*-this.padding()-1,1))return void this.update();const r=new s;if(r.rotate(i.getAngle(this.rotation())),this._movingAnchorName&&t.width<0&&this._movingAnchorName.indexOf(\"left\")>=0){const e=r.point({x:2*-this.padding(),y:0});t.x+=e.x,t.y+=e.y,t.width+=2*this.padding(),this._movingAnchorName=this._movingAnchorName.replace(\"left\",\"right\"),this._anchorDragOffset.x-=e.x,this._anchorDragOffset.y-=e.y}else if(this._movingAnchorName&&t.width<0&&this._movingAnchorName.indexOf(\"right\")>=0){const e=r.point({x:2*this.padding(),y:0});this._movingAnchorName=this._movingAnchorName.replace(\"right\",\"left\"),this._anchorDragOffset.x-=e.x,this._anchorDragOffset.y-=e.y,t.width+=2*this.padding()}if(this._movingAnchorName&&t.height<0&&this._movingAnchorName.indexOf(\"top\")>=0){const e=r.point({x:0,y:2*-this.padding()});t.x+=e.x,t.y+=e.y,this._movingAnchorName=this._movingAnchorName.replace(\"top\",\"bottom\"),this._anchorDragOffset.x-=e.x,this._anchorDragOffset.y-=e.y,t.height+=2*this.padding()}else if(this._movingAnchorName&&t.height<0&&this._movingAnchorName.indexOf(\"bottom\")>=0){const e=r.point({x:0,y:2*this.padding()});this._movingAnchorName=this._movingAnchorName.replace(\"bottom\",\"top\"),this._anchorDragOffset.x-=e.x,this._anchorDragOffset.y-=e.y,t.height+=2*this.padding()}if(this.boundBoxFunc()){const e=this.boundBoxFunc()(n,t);e?t=e:g.warn(\"boundBoxFunc returned falsy. You should return new bound rect from it!\")}const a=1e7,o=new s;o.translate(n.x,n.y),o.rotate(n.rotation),o.scale(n.width/a,n.height/a);const h=new s,l=t.width/a,d=t.height/a;!1===this.flipEnabled()?(h.translate(t.x,t.y),h.rotate(t.rotation),h.translate(t.width<0?t.width:0,t.height<0?t.height:0),h.scale(Math.abs(l),Math.abs(d))):(h.translate(t.x,t.y),h.rotate(t.rotation),h.scale(l,d));const c=h.multiply(o.invert());this._nodes.forEach((t=>{var e;const i=t.getParent().getAbsoluteTransform(),n=t.getTransform().copy();n.translate(t.offsetX(),t.offsetY());const r=new s;r.multiply(i.copy().invert()).multiply(c).multiply(i).multiply(n);const a=r.decompose();t.setAttrs(a),null===(e=t.getLayer())||void 0===e||e.batchDraw()})),this.rotation(g._getRotation(t.rotation)),this._nodes.forEach((t=>{this._fire(\"transform\",{evt:e,target:t}),t._fire(\"transform\",{evt:e,target:t})})),this._resetTransformCache(),this.update(),this.getLayer().batchDraw()}forceUpdate(){this._resetTransformCache(),this.update()}_batchChangeChild(t,e){this.findOne(t).setAttrs(e)}update(){var t;const e=this._getNodeRect();this.rotation(g._getRotation(e.rotation));const i=e.width,n=e.height,s=this.enabledAnchors(),r=this.resizeEnabled(),a=this.padding(),o=this.anchorSize(),h=this.find(\"._anchor\");h.forEach((t=>{t.setAttrs({width:o,height:o,offsetX:o/2,offsetY:o/2,stroke:this.anchorStroke(),strokeWidth:this.anchorStrokeWidth(),fill:this.anchorFill(),cornerRadius:this.anchorCornerRadius()})})),this._batchChangeChild(\".top-left\",{x:0,y:0,offsetX:o/2+a,offsetY:o/2+a,visible:r&&s.indexOf(\"top-left\")>=0}),this._batchChangeChild(\".top-center\",{x:i/2,y:0,offsetY:o/2+a,visible:r&&s.indexOf(\"top-center\")>=0}),this._batchChangeChild(\".top-right\",{x:i,y:0,offsetX:o/2-a,offsetY:o/2+a,visible:r&&s.indexOf(\"top-right\")>=0}),this._batchChangeChild(\".middle-left\",{x:0,y:n/2,offsetX:o/2+a,visible:r&&s.indexOf(\"middle-left\")>=0}),this._batchChangeChild(\".middle-right\",{x:i,y:n/2,offsetX:o/2-a,visible:r&&s.indexOf(\"middle-right\")>=0}),this._batchChangeChild(\".bottom-left\",{x:0,y:n,offsetX:o/2+a,offsetY:o/2-a,visible:r&&s.indexOf(\"bottom-left\")>=0}),this._batchChangeChild(\".bottom-center\",{x:i/2,y:n,offsetY:o/2-a,visible:r&&s.indexOf(\"bottom-center\")>=0}),this._batchChangeChild(\".bottom-right\",{x:i,y:n,offsetX:o/2-a,offsetY:o/2-a,visible:r&&s.indexOf(\"bottom-right\")>=0}),this._batchChangeChild(\".rotater\",{x:i/2,y:-this.rotateAnchorOffset()*g._sign(n)-a,visible:this.rotateEnabled()}),this._batchChangeChild(\".back\",{width:i,height:n,visible:this.borderEnabled(),stroke:this.borderStroke(),strokeWidth:this.borderStrokeWidth(),dash:this.borderDash(),x:0,y:0});const l=this.anchorStyleFunc();l&&h.forEach((t=>{l(t)})),null===(t=this.getLayer())||void 0===t||t.batchDraw()}isTransforming(){return this._transforming}stopTransform(){if(this._transforming){this._removeEvents();const t=this.findOne(\".\"+this._movingAnchorName);t&&t.stopDrag()}}destroy(){return this.getStage()&&this._cursorChange&&this.getStage().content&&(this.getStage().content.style.cursor=\"\"),Wt.prototype.destroy.call(this),this.detach(),this._removeEvents(),this}toObject(){return q.prototype.toObject.call(this)}clone(t){return q.prototype.clone.call(this,t)}getClientRect(){return this.nodes().length>0?super.getClientRect():{x:0,y:0,width:0,height:0}}}ni.isTransforming=()=>ii>0,ni.prototype.className=\"Transformer\",n(ni),E.addGetterSetter(ni,\"enabledAnchors\",Ze,(function(t){return t instanceof Array||g.warn(\"enabledAnchors value should be an array\"),t instanceof Array&&t.forEach((function(t){-1===Ze.indexOf(t)&&g.warn(\"Unknown anchor name: \"+t+\". Available names are: \"+Ze.join(\", \"))})),t||[]})),E.addGetterSetter(ni,\"flipEnabled\",!0,M()),E.addGetterSetter(ni,\"resizeEnabled\",!0),E.addGetterSetter(ni,\"anchorSize\",10,C()),E.addGetterSetter(ni,\"rotateEnabled\",!0),E.addGetterSetter(ni,\"rotateLineVisible\",!0),E.addGetterSetter(ni,\"rotationSnaps\",[]),E.addGetterSetter(ni,\"rotateAnchorOffset\",50,C()),E.addGetterSetter(ni,\"rotateAnchorCursor\",\"crosshair\"),E.addGetterSetter(ni,\"rotationSnapTolerance\",5,C()),E.addGetterSetter(ni,\"borderEnabled\",!0),E.addGetterSetter(ni,\"anchorStroke\",\"rgb(0, 161, 255)\"),E.addGetterSetter(ni,\"anchorStrokeWidth\",1,C()),E.addGetterSetter(ni,\"anchorFill\",\"white\"),E.addGetterSetter(ni,\"anchorCornerRadius\",0,C()),E.addGetterSetter(ni,\"borderStroke\",\"rgb(0, 161, 255)\"),E.addGetterSetter(ni,\"borderStrokeWidth\",1,C()),E.addGetterSetter(ni,\"borderDash\"),E.addGetterSetter(ni,\"keepRatio\",!0),E.addGetterSetter(ni,\"shiftBehavior\",\"default\"),E.addGetterSetter(ni,\"centeredScaling\",!1),E.addGetterSetter(ni,\"ignoreStroke\",!1),E.addGetterSetter(ni,\"padding\",0,C()),E.addGetterSetter(ni,\"nodes\"),E.addGetterSetter(ni,\"node\"),E.addGetterSetter(ni,\"boundBoxFunc\"),E.addGetterSetter(ni,\"anchorDragBoundFunc\"),E.addGetterSetter(ni,\"anchorStyleFunc\"),E.addGetterSetter(ni,\"shouldOverdrawWholeArea\",!1),E.addGetterSetter(ni,\"useSingleNodeRotation\",!0),E.backCompat(ni,{lineEnabled:\"borderEnabled\",rotateHandlerOffset:\"rotateAnchorOffset\",enabledHandlers:\"enabledAnchors\"});class si extends Ft{_sceneFunc(t){t.beginPath(),t.arc(0,0,this.radius(),0,i.getAngle(this.angle()),this.clockwise()),t.lineTo(0,0),t.closePath(),t.fillStrokeShape(this)}getWidth(){return 2*this.radius()}getHeight(){return 2*this.radius()}setWidth(t){this.radius(t/2)}setHeight(t){this.radius(t/2)}}function ri(){this.r=0,this.g=0,this.b=0,this.a=0,this.next=null}si.prototype.className=\"Wedge\",si.prototype._centroid=!0,si.prototype._attrsAffectingSize=[\"radius\"],n(si),E.addGetterSetter(si,\"radius\",0,C()),E.addGetterSetter(si,\"angle\",0,C()),E.addGetterSetter(si,\"clockwise\",!1),E.backCompat(si,{angleDeg:\"angle\",getAngleDeg:\"getAngle\",setAngleDeg:\"setAngle\"});const ai=[512,512,456,512,328,456,335,512,405,328,271,456,388,335,292,512,454,405,364,328,298,271,496,456,420,388,360,335,312,292,273,512,482,454,428,405,383,364,345,328,312,298,284,271,259,496,475,456,437,420,404,388,374,360,347,335,323,312,302,292,282,273,265,512,497,482,468,454,441,428,417,405,394,383,373,364,354,345,337,328,320,312,305,298,291,284,278,271,265,259,507,496,485,475,465,456,446,437,428,420,412,404,396,388,381,374,367,360,354,347,341,335,329,323,318,312,307,302,297,292,287,282,278,273,269,265,261,512,505,497,489,482,475,468,461,454,447,441,435,428,422,417,411,405,399,394,389,383,378,373,368,364,359,354,350,345,341,337,332,328,324,320,316,312,309,305,301,298,294,291,287,284,281,278,274,271,268,265,262,259,257,507,501,496,491,485,480,475,470,465,460,456,451,446,442,437,433,428,424,420,416,412,408,404,400,396,392,388,385,381,377,374,370,367,363,360,357,354,350,347,344,341,338,335,332,329,326,323,320,318,315,312,310,307,304,302,299,297,294,292,289,287,285,282,280,278,275,273,271,269,267,265,263,261,259],oi=[9,11,12,13,13,14,14,15,15,15,15,16,16,16,16,17,17,17,17,17,17,17,18,18,18,18,18,18,18,18,18,19,19,19,19,19,19,19,19,19,19,19,19,19,19,20,20,20,20,20,20,20,20,20,20,20,20,20,20,20,20,20,20,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,21,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,22,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,23,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24,24];E.addGetterSetter(q,\"blurRadius\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"brightness\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"contrast\",0,C(),E.afterSetFilter);function hi(t,e,i,n,s){const r=i-e,a=s-n;if(0===r)return n+a/2;if(0===a)return n;let o=(t-e)/r;return o=a*o+n,o}E.addGetterSetter(q,\"embossStrength\",.5,C(),E.afterSetFilter),E.addGetterSetter(q,\"embossWhiteLevel\",.5,C(),E.afterSetFilter),E.addGetterSetter(q,\"embossDirection\",\"top-left\",void 0,E.afterSetFilter),E.addGetterSetter(q,\"embossBlend\",!1,void 0,E.afterSetFilter);E.addGetterSetter(q,\"enhance\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"hue\",0,C(),E.afterSetFilter),E.addGetterSetter(q,\"saturation\",0,C(),E.afterSetFilter),E.addGetterSetter(q,\"luminance\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"hue\",0,C(),E.afterSetFilter),E.addGetterSetter(q,\"saturation\",0,C(),E.afterSetFilter),E.addGetterSetter(q,\"value\",0,C(),E.afterSetFilter);function li(t,e,i){let n=4*(i*t.width+e);const s=[];return s.push(t.data[n++],t.data[n++],t.data[n++],t.data[n++]),s}function di(t,e){return Math.sqrt(Math.pow(t[0]-e[0],2)+Math.pow(t[1]-e[1],2)+Math.pow(t[2]-e[2],2))}E.addGetterSetter(q,\"kaleidoscopePower\",2,C(),E.afterSetFilter),E.addGetterSetter(q,\"kaleidoscopeAngle\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"threshold\",0,C(),E.afterSetFilter);E.addGetterSetter(q,\"noise\",.2,C(),E.afterSetFilter);E.addGetterSetter(q,\"pixelSize\",8,C(),E.afterSetFilter);E.addGetterSetter(q,\"levels\",.5,C(),E.afterSetFilter);E.addGetterSetter(q,\"red\",0,(function(t){return this._filterUpToDate=!1,t>255?255:t<0?0:Math.round(t)})),E.addGetterSetter(q,\"green\",0,(function(t){return this._filterUpToDate=!1,t>255?255:t<0?0:Math.round(t)})),E.addGetterSetter(q,\"blue\",0,w,E.afterSetFilter);E.addGetterSetter(q,\"red\",0,(function(t){return this._filterUpToDate=!1,t>255?255:t<0?0:Math.round(t)})),E.addGetterSetter(q,\"green\",0,(function(t){return this._filterUpToDate=!1,t>255?255:t<0?0:Math.round(t)})),E.addGetterSetter(q,\"blue\",0,w,E.afterSetFilter),E.addGetterSetter(q,\"alpha\",1,(function(t){return this._filterUpToDate=!1,t>1?1:t<0?0:t}));E.addGetterSetter(q,\"threshold\",.5,C(),E.afterSetFilter);return Jt.Util._assign(Jt,{Arc:$t,Arrow:ce,Circle:ge,Ellipse:ue,Image:fe,Label:be,Tag:Se,Line:ee,Path:de,Rect:we,RegularPolygon:Ce,Ring:ke,Sprite:Ae,Star:Te,Text:We,TextPath:qe,Transformer:ni,Wedge:si,Filters:{Blur:function(t){const e=Math.round(this.blurRadius());e>0&&function(t,e){const i=t.data,n=t.width,s=t.height;let r,a,o,h,l,d,c,g,u,f,p,m,_,y,v,x,b,S,w,C;const P=e+e+1,k=n-1,A=s-1,T=e+1,M=T*(T+1)/2,G=new ri,R=ai[e],E=oi[e];let D=null,L=G,O=null,I=null;for(let t=1;t<P;t++)L=L.next=new ri,t===T&&(D=L);L.next=G,o=a=0;for(let t=0;t<s;t++){m=_=y=v=h=l=d=c=0,g=T*(x=i[a]),u=T*(b=i[a+1]),f=T*(S=i[a+2]),p=T*(w=i[a+3]),h+=M*x,l+=M*b,d+=M*S,c+=M*w,L=G;for(let t=0;t<T;t++)L.r=x,L.g=b,L.b=S,L.a=w,L=L.next;for(let t=1;t<T;t++)r=a+((k<t?k:t)<<2),h+=(L.r=x=i[r])*(C=T-t),l+=(L.g=b=i[r+1])*C,d+=(L.b=S=i[r+2])*C,c+=(L.a=w=i[r+3])*C,m+=x,_+=b,y+=S,v+=w,L=L.next;O=G,I=D;for(let t=0;t<n;t++)i[a+3]=w=c*R>>E,0!==w?(w=255/w,i[a]=(h*R>>E)*w,i[a+1]=(l*R>>E)*w,i[a+2]=(d*R>>E)*w):i[a]=i[a+1]=i[a+2]=0,h-=g,l-=u,d-=f,c-=p,g-=O.r,u-=O.g,f-=O.b,p-=O.a,r=o+((r=t+e+1)<k?r:k)<<2,m+=O.r=i[r],_+=O.g=i[r+1],y+=O.b=i[r+2],v+=O.a=i[r+3],h+=m,l+=_,d+=y,c+=v,O=O.next,g+=x=I.r,u+=b=I.g,f+=S=I.b,p+=w=I.a,m-=x,_-=b,y-=S,v-=w,I=I.next,a+=4;o+=n}for(let t=0;t<n;t++){_=y=v=m=l=d=c=h=0,a=t<<2,g=T*(x=i[a]),u=T*(b=i[a+1]),f=T*(S=i[a+2]),p=T*(w=i[a+3]),h+=M*x,l+=M*b,d+=M*S,c+=M*w,L=G;for(let t=0;t<T;t++)L.r=x,L.g=b,L.b=S,L.a=w,L=L.next;let o=n;for(let s=1;s<=e;s++)a=o+t<<2,h+=(L.r=x=i[a])*(C=T-s),l+=(L.g=b=i[a+1])*C,d+=(L.b=S=i[a+2])*C,c+=(L.a=w=i[a+3])*C,m+=x,_+=b,y+=S,v+=w,L=L.next,s<A&&(o+=n);a=t,O=G,I=D;for(let e=0;e<s;e++)r=a<<2,i[r+3]=w=c*R>>E,w>0?(w=255/w,i[r]=(h*R>>E)*w,i[r+1]=(l*R>>E)*w,i[r+2]=(d*R>>E)*w):i[r]=i[r+1]=i[r+2]=0,h-=g,l-=u,d-=f,c-=p,g-=O.r,u-=O.g,f-=O.b,p-=O.a,r=t+((r=e+T)<A?r:A)*n<<2,h+=m+=O.r=i[r],l+=_+=O.g=i[r+1],d+=y+=O.b=i[r+2],c+=v+=O.a=i[r+3],O=O.next,g+=x=I.r,u+=b=I.g,f+=S=I.b,p+=w=I.a,m-=x,_-=b,y-=S,v-=w,I=I.next,a+=n}}(t,e)},Brighten:function(t){const e=255*this.brightness(),i=t.data,n=i.length;for(let t=0;t<n;t+=4)i[t]+=e,i[t+1]+=e,i[t+2]+=e},Contrast:function(t){const e=Math.pow((this.contrast()+100)/100,2),i=t.data,n=i.length;let s=150,r=150,a=150;for(let t=0;t<n;t+=4)s=i[t],r=i[t+1],a=i[t+2],s/=255,s-=.5,s*=e,s+=.5,s*=255,r/=255,r-=.5,r*=e,r+=.5,r*=255,a/=255,a-=.5,a*=e,a+=.5,a*=255,s=s<0?0:s>255?255:s,r=r<0?0:r>255?255:r,a=a<0?0:a>255?255:a,i[t]=s,i[t+1]=r,i[t+2]=a},Emboss:function(t){const e=10*this.embossStrength(),i=255*this.embossWhiteLevel(),n=this.embossDirection(),s=this.embossBlend(),r=t.data,a=t.width,o=t.height,h=4*a;let l=0,d=0,c=o;switch(n){case\"top-left\":l=-1,d=-1;break;case\"top\":l=-1,d=0;break;case\"top-right\":l=-1,d=1;break;case\"right\":l=0,d=1;break;case\"bottom-right\":l=1,d=1;break;case\"bottom\":l=1,d=0;break;case\"bottom-left\":l=1,d=-1;break;case\"left\":l=0,d=-1;break;default:g.error(\"Unknown emboss direction: \"+n)}do{const t=(c-1)*h;let n=l;c+n<1&&(n=0),c+n>o&&(n=0);const g=(c-1+n)*a*4;let u=a;do{const n=t+4*(u-1);let o=d;u+o<1&&(o=0),u+o>a&&(o=0);const h=g+4*(u-1+o),l=r[n]-r[h],c=r[n+1]-r[h+1],f=r[n+2]-r[h+2];let p=l;const m=p>0?p:-p;if((c>0?c:-c)>m&&(p=c),(f>0?f:-f)>m&&(p=f),p*=e,s){const t=r[n]+p,e=r[n+1]+p,i=r[n+2]+p;r[n]=t>255?255:t<0?0:t,r[n+1]=e>255?255:e<0?0:e,r[n+2]=i>255?255:i<0?0:i}else{let t=i-p;t<0?t=0:t>255&&(t=255),r[n]=r[n+1]=r[n+2]=t}}while(--u)}while(--c)},Enhance:function(t){const e=t.data,i=e.length;let n,s,r,a=e[0],o=a,h=e[1],l=h,d=e[2],c=d;const g=this.enhance();if(0===g)return;for(let t=0;t<i;t+=4)n=e[t+0],n<a?a=n:n>o&&(o=n),s=e[t+1],s<h?h=s:s>l&&(l=s),r=e[t+2],r<d?d=r:r>c&&(c=r);let u,f,p,m,_,y;if(o===a&&(o=255,a=0),l===h&&(l=255,h=0),c===d&&(c=255,d=0),g>0)u=o+g*(255-o),f=a-g*(a-0),p=l+g*(255-l),m=h-g*(h-0),_=c+g*(255-c),y=d-g*(d-0);else{const t=.5*(o+a);u=o+g*(o-t),f=a+g*(a-t);const e=.5*(l+h);p=l+g*(l-e),m=h+g*(h-e);const i=.5*(c+d);_=c+g*(c-i),y=d+g*(d-i)}for(let t=0;t<i;t+=4)e[t+0]=hi(e[t+0],a,o,f,u),e[t+1]=hi(e[t+1],h,l,m,p),e[t+2]=hi(e[t+2],d,c,y,_)},Grayscale:function(t){const e=t.data,i=e.length;for(let t=0;t<i;t+=4){const i=.34*e[t]+.5*e[t+1]+.16*e[t+2];e[t]=i,e[t+1]=i,e[t+2]=i}},HSL:function(t){const e=t.data,i=e.length,n=Math.pow(2,this.saturation()),s=Math.abs(this.hue()+360)%360,r=127*this.luminance(),a=1*n*Math.cos(s*Math.PI/180),o=1*n*Math.sin(s*Math.PI/180),h=.299+.701*a+.167*o,l=.587-.587*a+.33*o,d=.114-.114*a-.497*o,c=.299-.299*a-.328*o,g=.587+.413*a+.035*o,u=.114-.114*a+.293*o,f=.299-.3*a+1.25*o,p=.587-.586*a-1.05*o,m=.114+.886*a-.2*o;let _,y,v,x;for(let t=0;t<i;t+=4)_=e[t+0],y=e[t+1],v=e[t+2],x=e[t+3],e[t+0]=h*_+l*y+d*v+r,e[t+1]=c*_+g*y+u*v+r,e[t+2]=f*_+p*y+m*v+r,e[t+3]=x},HSV:function(t){const e=t.data,i=e.length,n=Math.pow(2,this.value()),s=Math.pow(2,this.saturation()),r=Math.abs(this.hue()+360)%360,a=n*s*Math.cos(r*Math.PI/180),o=n*s*Math.sin(r*Math.PI/180),h=.299*n+.701*a+.167*o,l=.587*n-.587*a+.33*o,d=.114*n-.114*a-.497*o,c=.299*n-.299*a-.328*o,g=.587*n+.413*a+.035*o,u=.114*n-.114*a+.293*o,f=.299*n-.3*a+1.25*o,p=.587*n-.586*a-1.05*o,m=.114*n+.886*a-.2*o;for(let t=0;t<i;t+=4){const i=e[t+0],n=e[t+1],s=e[t+2],r=e[t+3];e[t+0]=h*i+l*n+d*s,e[t+1]=c*i+g*n+u*s,e[t+2]=f*i+p*n+m*s,e[t+3]=r}},Invert:function(t){const e=t.data,i=e.length;for(let t=0;t<i;t+=4)e[t]=255-e[t],e[t+1]=255-e[t+1],e[t+2]=255-e[t+2]},Kaleidoscope:function(t){const e=t.width,i=t.height;let n,s,r,a,o,h,l,d,c,u,f=Math.round(this.kaleidoscopePower());const p=Math.round(this.kaleidoscopeAngle()),m=Math.floor(e*(p%360)/360);if(f<1)return;const _=g.createCanvasElement();_.width=e,_.height=i;const y=_.getContext(\"2d\").getImageData(0,0,e,i);g.releaseCanvas(_),function(t,e,i){const n=t.data,s=e.data,r=t.width,a=t.height,o=i.polarCenterX||r/2,h=i.polarCenterY||a/2;let l=Math.sqrt(o*o+h*h),d=r-o,c=a-h;const g=Math.sqrt(d*d+c*c);l=g>l?g:l;const u=a,f=r,p=360/f*Math.PI/180;for(let t=0;t<f;t+=1){const e=Math.sin(t*p),i=Math.cos(t*p);for(let a=0;a<u;a+=1){d=Math.floor(o+l*a/u*i),c=Math.floor(h+l*a/u*e);let g=4*(c*r+d);const f=n[g+0],p=n[g+1],m=n[g+2],_=n[g+3];g=4*(t+a*r),s[g+0]=f,s[g+1]=p,s[g+2]=m,s[g+3]=_}}}(t,y,{polarCenterX:e/2,polarCenterY:i/2});let v=e/Math.pow(2,f);for(;v<=8;)v*=2,f-=1;v=Math.ceil(v);let x=v,b=0,S=x,w=1;for(m+v>e&&(b=x,S=0,w=-1),s=0;s<i;s+=1)for(n=b;n!==S;n+=w)r=Math.round(n+m)%e,c=4*(e*s+r),o=y.data[c+0],h=y.data[c+1],l=y.data[c+2],d=y.data[c+3],u=4*(e*s+n),y.data[u+0]=o,y.data[u+1]=h,y.data[u+2]=l,y.data[u+3]=d;for(s=0;s<i;s+=1)for(x=Math.floor(v),a=0;a<f;a+=1){for(n=0;n<x+1;n+=1)c=4*(e*s+n),o=y.data[c+0],h=y.data[c+1],l=y.data[c+2],d=y.data[c+3],u=4*(e*s+2*x-n-1),y.data[u+0]=o,y.data[u+1]=h,y.data[u+2]=l,y.data[u+3]=d;x*=2}!function(t,e,i){const n=t.data,s=e.data,r=t.width,a=t.height,o=i.polarCenterX||r/2,h=i.polarCenterY||a/2;let l=Math.sqrt(o*o+h*h),d=r-o,c=a-h;const g=Math.sqrt(d*d+c*c);l=g>l?g:l;const u=a,f=r;let p,m;for(d=0;d<r;d+=1)for(c=0;c<a;c+=1){const t=d-o,e=c-h,i=Math.sqrt(t*t+e*e)*u/l;let a=(180*Math.atan2(e,t)/Math.PI+360+0)%360;a=a*f/360,p=Math.floor(a),m=Math.floor(i);let g=4*(m*r+p);const _=n[g+0],y=n[g+1],v=n[g+2],x=n[g+3];g=4*(c*r+d),s[g+0]=_,s[g+1]=y,s[g+2]=v,s[g+3]=x}}(y,t,{})},Mask:function(t){let e=function(t,e){const i=li(t,0,0),n=li(t,t.width-1,0),s=li(t,0,t.height-1),r=li(t,t.width-1,t.height-1),a=e||10;if(di(i,n)<a&&di(n,r)<a&&di(r,s)<a&&di(s,i)<a){const e=function(t){const e=[0,0,0];for(let i=0;i<t.length;i++)e[0]+=t[i][0],e[1]+=t[i][1],e[2]+=t[i][2];return e[0]/=t.length,e[1]/=t.length,e[2]/=t.length,e}([n,i,r,s]),o=[];for(let i=0;i<t.width*t.height;i++){const n=di(e,[t.data[4*i],t.data[4*i+1],t.data[4*i+2]]);o[i]=n<a?0:255}return o}}(t,this.threshold());return e&&(e=function(t,e,i){const n=[1,1,1,1,0,1,1,1,1],s=Math.round(Math.sqrt(n.length)),r=Math.floor(s/2),a=[];for(let o=0;o<i;o++)for(let h=0;h<e;h++){const l=o*e+h;let d=0;for(let a=0;a<s;a++)for(let l=0;l<s;l++){const c=o+a-r,g=h+l-r;if(c>=0&&c<i&&g>=0&&g<e){const i=n[a*s+l];d+=t[c*e+g]*i}}a[l]=2040===d?255:0}return a}(e,t.width,t.height),e=function(t,e,i){const n=[1,1,1,1,1,1,1,1,1],s=Math.round(Math.sqrt(n.length)),r=Math.floor(s/2),a=[];for(let o=0;o<i;o++)for(let h=0;h<e;h++){const l=o*e+h;let d=0;for(let a=0;a<s;a++)for(let l=0;l<s;l++){const c=o+a-r,g=h+l-r;if(c>=0&&c<i&&g>=0&&g<e){const i=n[a*s+l];d+=t[c*e+g]*i}}a[l]=d>=1020?255:0}return a}(e,t.width,t.height),e=function(t,e,i){const n=[1/9,1/9,1/9,1/9,1/9,1/9,1/9,1/9,1/9],s=Math.round(Math.sqrt(n.length)),r=Math.floor(s/2),a=[];for(let o=0;o<i;o++)for(let h=0;h<e;h++){const l=o*e+h;let d=0;for(let a=0;a<s;a++)for(let l=0;l<s;l++){const c=o+a-r,g=h+l-r;if(c>=0&&c<i&&g>=0&&g<e){const i=n[a*s+l];d+=t[c*e+g]*i}}a[l]=d}return a}(e,t.width,t.height),function(t,e){for(let i=0;i<t.width*t.height;i++)t.data[4*i+3]=e[i]}(t,e)),t},Noise:function(t){const e=255*this.noise(),i=t.data,n=i.length,s=e/2;for(let t=0;t<n;t+=4)i[t+0]+=s-2*s*Math.random(),i[t+1]+=s-2*s*Math.random(),i[t+2]+=s-2*s*Math.random()},Pixelate:function(t){let e=Math.ceil(this.pixelSize()),i=t.width,n=t.height,s=Math.ceil(i/e),r=Math.ceil(n/e),a=t.data;if(e<=0)g.error(\"pixelSize value can not be <= 0\");else for(let t=0;t<s;t+=1)for(let s=0;s<r;s+=1){let r=0,o=0,h=0,l=0;const d=t*e,c=d+e,g=s*e,u=g+e;let f=0;for(let t=d;t<c;t+=1)if(!(t>=i))for(let e=g;e<u;e+=1){if(e>=n)continue;const s=4*(i*e+t);r+=a[s+0],o+=a[s+1],h+=a[s+2],l+=a[s+3],f+=1}r/=f,o/=f,h/=f,l/=f;for(let t=d;t<c;t+=1)if(!(t>=i))for(let e=g;e<u;e+=1){if(e>=n)continue;const s=4*(i*e+t);a[s+0]=r,a[s+1]=o,a[s+2]=h,a[s+3]=l}}},Posterize:function(t){const e=Math.round(254*this.levels())+1,i=t.data,n=i.length,s=255/e;for(let t=0;t<n;t+=1)i[t]=Math.floor(i[t]/s)*s},RGB:function(t){const e=t.data,i=e.length,n=this.red(),s=this.green(),r=this.blue();for(let t=0;t<i;t+=4){const i=(.34*e[t]+.5*e[t+1]+.16*e[t+2])/255;e[t]=i*n,e[t+1]=i*s,e[t+2]=i*r,e[t+3]=e[t+3]}},RGBA:function(t){const e=t.data,i=e.length,n=this.red(),s=this.green(),r=this.blue(),a=this.alpha();for(let t=0;t<i;t+=4){const i=1-a;e[t]=n*a+e[t]*i,e[t+1]=s*a+e[t+1]*i,e[t+2]=r*a+e[t+2]*i}},Sepia:function(t){const e=t.data,i=e.length;for(let t=0;t<i;t+=4){const i=e[t+0],n=e[t+1],s=e[t+2];e[t+0]=Math.min(255,.393*i+.769*n+.189*s),e[t+1]=Math.min(255,.349*i+.686*n+.168*s),e[t+2]=Math.min(255,.272*i+.534*n+.131*s)}},Solarize:function(t){const e=t.data,i=t.width,n=4*i;let s=t.height;do{const t=(s-1)*n;let r=i;do{const i=t+4*(r-1);let n=e[i],s=e[i+1],a=e[i+2];n>127&&(n=255-n),s>127&&(s=255-s),a>127&&(a=255-a),e[i]=n,e[i+1]=s,e[i+2]=a}while(--r)}while(--s)},Threshold:function(t){const e=255*this.threshold(),i=t.data,n=i.length;for(let t=0;t<n;t+=1)i[t]=i[t]<e?0:255}}})}));";
// ui-assets.bundled.mjs
/**
* 界面资源（打包态实现）：`?raw` 由 vite 在编译期替换成文件内容字符串。
* 单文件产物里没有 app.html / app.js / vendor/konva.min.js 可读，只能这么内联。
* 由 vite.config.mjs 的 seedream-inline-variants 插件把 "./ui-assets.mjs" 换成本文件。
*/
function uiAssets() {
	return {
		html: app_default$1,
		js: app_default,
		konva: konva_min_default
	};
}
// server.mjs
/**
* SeedreamKit 位图工作台 —— Qoder thread 类型 MCP App。
*
* 参照 mskit-creativity 的 thread 应用形态：
*  - 资源 ui://seedream-bitmap/workbench.html，mimeType text/html;profile=mcp-app
*  - 入口工具通过 _meta["qoder/ui"].entrypoints=[{type:"thread"}] 挂到会话侧栏
*  - 页面用 postMessage 走 MCP Apps ui/initialize + tools/call 桥接
*  - 图片来自 ~/.mskit/seedream/<sessionHash>/images.json，以 data URI 内联
*
* 图层：一个图层恒等于一个 PNG。新增/删除走 add_layer/delete_layer（追加条目、归档不重排，index 稳定）；
*       可见/锁定/透明度/位置/变换/混合/影调仍是进程内视图状态。
*/
var HERE = path.dirname(fileURLToPath(import.meta.url));
path.dirname(HERE);
var RESOURCE_URI = "ui://seedream-bitmap/workbench.html";
var MIME = "text/html;profile=mcp-app";
var PROTOCOL = "2026-01-26";
var SERVER_INFO = {
	name: "mskit-seedream-bitmap",
	version: "1.0.0"
};
var RpcError = class extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
};
function okResult(text, structured = {}) {
	return {
		content: [{
			type: "text",
			text
		}],
		structuredContent: structured
	};
}
var uiApp = { ui: {
	resourceUri: RESOURCE_URI,
	visibility: ["app"]
} };
var both = { ui: { visibility: ["app", "model"] } };
var entryMeta = {
	ui: {
		resourceUri: RESOURCE_URI,
		visibility: ["app", "model"]
	},
	"qoder/ui": { entrypoints: [{ type: "thread" }] }
};
var emptySchema = {
	type: "object",
	properties: {},
	additionalProperties: false
};
var TOOLS = [
	{
		name: "bitmap_workspace",
		title: "打开本地项目文件夹或查询工作目录",
		description: "先用 action=current 查询 workingDirectory，后续文件操作以此绝对路径为基准。未选择时直接打开工作台，等用户指定路径。create 只接受空文件夹并在其中初始化 seedream.project.json；open 只打开已有项目文件，缺少则报「打开失败」；legacy 返回 Agent 会话目录模式。",
		inputSchema: {
			type: "object",
			properties: {
				action: {
					type: "string",
					enum: [
						"current",
						"create",
						"open",
						"legacy"
					]
				},
				directory: {
					type: "string",
					description: "用户选择的现有文件夹绝对路径"
				}
			},
			required: ["action"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "pick_bitmap_folder",
		title: "选择本地文件夹",
		description: "工作台调用本机文件夹选择器",
		inputSchema: emptySchema,
		_meta: uiApp
	},
	{
		name: "pick_export_path",
		title: "选择导出保存位置",
		description: "工作台调用本机保存对话框选择导出图片路径",
		inputSchema: {
			type: "object",
			properties: {
				fileName: { type: "string" },
				ext: {
					type: "string",
					enum: [
						"png",
						"jpg",
						"webp"
					]
				}
			},
			additionalProperties: false
		},
		_meta: uiApp
	},
	{
		name: "open_bitmap_workbench",
		title: "SeedreamKit 位图工作台",
		description: "打开会话右侧的 SeedreamKit 位图工作台，按当前会话 images.json 展示生成图片；单张为浏览，多 PNG 为像素级叠加，图层数恒等于图片数。模型可以直接调用此工具打开/聚焦工作台，无需改调其他图层工具。",
		inputSchema: emptySchema,
		annotations: { readOnlyHint: true },
		_meta: entryMeta
	},
	{
		name: "get_bitmap_state",
		title: "读取位图工作台状态",
		description: "只读返回当前会话的图层列表（每张 PNG 一个图层）、图片尺寸、视图状态与会话列表。供内嵌界面首屏与刷新使用。",
		inputSchema: {
			type: "object",
			properties: { sessionHash: {
				type: "string",
				description: "可选：指定会话 hash；缺省为当前会话"
			} },
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		_meta: both
	},
	{
		name: "import_project_chunk",
		title: "导入项目 JSON 分块",
		description: "上传项目 JSON 文本，uploadId 为 8–80 位字母数字或短横线。offset 从 0 开始，按响应 next 续传，最后一块 last=true。不会覆盖已有项目。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				uploadId: { type: "string" },
				offset: {
					type: "integer",
					minimum: 0
				},
				data: {
					type: "string",
					maxLength: 131072
				},
				last: { type: "boolean" }
			},
			required: [
				"uploadId",
				"offset",
				"data",
				"last"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "read_bitmap_chunk",
		title: "读取位图分块",
		description: "仅供面板按图层读取像素。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "integer",
					minimum: 0
				},
				original: { type: "boolean" },
				brushBase: { type: "boolean" },
				stamp: { type: "string" },
				offset: {
					type: "integer",
					minimum: 0
				}
			},
			required: [
				"sessionHash",
				"index",
				"stamp"
			],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		_meta: uiApp
	},
	{
		name: "list_bitmap_pages",
		title: "列出标签页与图层",
		description: "只读列出工作台的标签页与图层：每个标签页是单图（kind=single）或分层图（kind=stack，多个 PNG 叠加）。返回 documentId、A-Z 标签、画布尺寸、图层 index 与该层 PNG 的本地绝对路径（不含图片数据，体积很小）。Agent 用它决定后续取哪张图。",
		inputSchema: {
			type: "object",
			properties: { sessionHash: {
				type: "string",
				description: "可选：指定会话 hash；缺省为当前会话"
			} },
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		_meta: both
	},
	{
		name: "get_bitmap_image",
		title: "取参考图（单图 / 每层 / 合并单图）",
		description: "取图给 Agent 作为生图参考或观察，由 Agent 决定粒度：mode=single 取该标签页的成品单图（单图标签页）；mode=layers 取该标签页每一层的 PNG（多图参考 / 逐层查看）；mode=merged 把分层图可见层合并成一张参考单图（临时文件，不新增标签页）；mode=layer + layerIndex 只取某一层；mode=auto（默认）单图标签页给该图、分层图给合并图。返回本地绝对路径（可直接给 Seedream 当参考图）并内联图片。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: {
					type: "string",
					description: "标签页 id（状态中 documents[].id）；缺省为当前标签页"
				},
				mode: {
					type: "string",
					enum: [
						"auto",
						"single",
						"layers",
						"merged",
						"layer"
					],
					description: "取图粒度，默认 auto"
				},
				layerIndex: {
					type: "number",
					description: "mode=layer 时指定图层 index"
				},
				inline: {
					type: "boolean",
					description: "是否内联图片数据（默认 true）；只要路径时可传 false"
				}
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		_meta: both
	},
	{
		name: "replace_layer_image",
		title: "用新图替换图层",
		description: "用新的图片替换某个图层：图层 index、图层数量、标签页结构与叠加位置都不变，只换这一层的图片文件。普通文件用 sourcePath 或 dataUrl。其他生图工具的结果请用 register_generated_images 保存原始图。真实改动图片文件，记录项目版本。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "要替换的图层 index（状态中 layers[].index）"
				},
				sourcePath: {
					type: "string",
					description: "新图本地绝对路径（PNG/JPEG/WebP/GIF/BMP）"
				},
				dataUrl: {
					type: "string",
					description: "或直接传 data URL（data:image/png;base64,...）"
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "list_bitmap_sessions",
		title: "列出位图会话",
		description: "列出 seedream 工作目录下所有含 images.json 的会话 hash 及图片数，供工作台切换会话。",
		inputSchema: emptySchema,
		annotations: { readOnlyHint: true },
		_meta: both
	},
	{
		name: "delete_bitmap_session",
		title: "删除会话项目",
		description: "工作台确认后永久删除指定的本地会话目录。仅限会话模式。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: {
					type: "string",
					pattern: "^[0-9a-fA-F]{64}$"
				},
				stamp: { type: "string" },
				confirm: {
					const: true,
					type: "boolean"
				}
			},
			required: [
				"sessionHash",
				"stamp",
				"confirm"
			],
			additionalProperties: false
		},
		annotations: {
			destructiveHint: true,
			readOnlyHint: false,
			openWorldHint: false
		},
		_meta: uiApp
	},
	{
		name: "set_layer_visibility",
		title: "切换图层可见性",
		description: "切换某图层可见性，参与画布预览与合并，不改原图。",
		inputSchema: {
			type: "object",
			properties: {
				index: {
					type: "number",
					description: "图层索引（从 0 开始，对应状态中的 index）"
				},
				visible: {
					type: "boolean",
					description: "目标可见性"
				}
			},
			required: ["index", "visible"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_layer_properties",
		title: "设置图层属性",
		description: "设置图层锁定状态或透明度；opacity 为不透明度，0 全透明，1 完全不透明。",
		inputSchema: {
			type: "object",
			properties: {
				index: { type: "number" },
				locked: { type: "boolean" },
				opacity: {
					type: "number",
					minimum: 0,
					maximum: 1
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_layer_offset",
		title: "移动图层位置",
		description: "设置图层在固定画布内的偏移（像素）；超出画布的部分不显示。仅影响工作台显示，不改动图片文件与 images.json。",
		inputSchema: {
			type: "object",
			properties: {
				index: {
					type: "number",
					description: "图层索引（images.json 原始下标）"
				},
				x: {
					type: "number",
					description: "画布内横向偏移（像素）"
				},
				y: {
					type: "number",
					description: "画布内纵向偏移（像素）"
				}
			},
			required: [
				"index",
				"x",
				"y"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_layer_transform",
		title: "变换图层（移动 / 旋转 / 缩放）",
		description: "非破坏性设置图层变换：x/y 是图层左上角在画布内的位置（px，x=图层中心偏移前的左上角），rotation 为旋转角度（度，正数顺时针，绕图层中心），scaleX/scaleY 为绕中心的缩放倍率（0.01~20）。只改视图状态、不动图片文件；工作台即时渲染，合并/取参考图时按同参数合成。reset=true 恢复位置与缩放旋转默认值。",
		inputSchema: {
			type: "object",
			properties: {
				index: {
					type: "number",
					description: "图层 index（状态中 layers[].index）"
				},
				x: {
					type: "number",
					description: "画布内横向位置（px，未缩放时的左上角）"
				},
				y: {
					type: "number",
					description: "画布内纵向位置（px）"
				},
				rotation: {
					type: "number",
					description: "旋转角度（度，绕图层中心，正数顺时针）"
				},
				scaleX: {
					type: "number",
					description: "横向缩放倍率（1 = 原始像素）"
				},
				scaleY: {
					type: "number",
					description: "纵向缩放倍率"
				},
				reset: {
					type: "boolean",
					description: "true 时恢复位置 0,0 与缩放旋转默认值"
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_layer_blend",
		title: "设置图层混合模式",
		description: "设置图层混合模式，与 Photoshop 同名：normal / multiply / screen / overlay / darken / lighten / color-dodge / color-burn / hard-light / soft-light / difference / exclusion。参与工作台渲染与合并/取参考图合成。",
		inputSchema: {
			type: "object",
			properties: {
				index: { type: "number" },
				mode: {
					type: "string",
					enum: BLEND_MODES
				}
			},
			required: ["index", "mode"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_layer_adjustments",
		title: "设置图层影调（饱和度 / 曲线 / 色阶等）",
		description: "非破坏性影调调整，字段可与已有值合并（同名覆盖）：brightness -1~1、contrast -1~1、saturation -1~1、hue -180~180（度）、gamma 0.1~5、levels{black,white,gamma}（色阶：黑场/白场 0~1 + 中间调伽马）、curves[[x,y],…]（曲线，至少两点，0~1）、invert、grayscale、blur 0~40（px）、sharpen 0~2。传 adjustments:null 清除全部调整。工作台即时渲染，合并/取参考图时同样生效（crop/resize 同步图层时会烘焙进像素并清空）。",
		inputSchema: {
			type: "object",
			properties: {
				index: { type: "number" },
				adjustments: {
					type: ["object", "null"],
					description: "影调参数；null 清除",
					properties: {
						brightness: { type: "number" },
						contrast: { type: "number" },
						saturation: { type: "number" },
						hue: { type: "number" },
						gamma: { type: "number" },
						invert: { type: "boolean" },
						grayscale: { type: "boolean" },
						blur: { type: "number" },
						sharpen: { type: "number" },
						levels: {
							type: "object",
							properties: {
								black: { type: "number" },
								white: { type: "number" },
								gamma: { type: "number" }
							},
							additionalProperties: false
						},
						curves: {
							type: "array",
							items: {
								type: "array",
								items: { type: "number" }
							}
						}
					},
					additionalProperties: false
				}
			},
			required: ["index", "adjustments"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "reset_layer_effects",
		title: "重置图层效果",
		description: "清除该图层的影调调整、混合模式与缩放旋转（画布内位置保留）。",
		inputSchema: {
			type: "object",
			properties: { index: { type: "number" } },
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "move_layer",
		title: "调整图层顺序",
		description: "在固定图层集合内上移/下移图层，不新增也不删除图层。",
		inputSchema: {
			type: "object",
			properties: {
				index: { type: "number" },
				direction: {
					type: "string",
					enum: ["up", "down"]
				},
				targetIndex: {
					type: "integer",
					minimum: 0,
					description: "直接移到同一标签页内目标层的原位置"
				},
				sessionHash: { type: "string" }
			},
			required: ["index", "direction"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_bitmap_view",
		title: "保存视图状态",
		description: "设置当前标签页选中图层 selected、平移或缩放，zoom=1 为原尺寸。",
		inputSchema: {
			type: "object",
			properties: {
				documentId: { type: "string" },
				sessionHash: { type: "string" },
				panX: { type: "number" },
				panY: { type: "number" },
				zoom: {
					type: "number",
					exclusiveMinimum: 0
				},
				quiet: {
					type: "boolean",
					description: "面板自动保存时避免重复刷新"
				},
				selected: { type: ["number", "null"] }
			},
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "select_bitmap_session",
		title: "切换工作台会话",
		description: "切换工作台到指定会话 hash，返回该会话首屏快照。",
		inputSchema: {
			type: "object",
			properties: { sessionHash: { type: "string" } },
			required: ["sessionHash"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "manage_bitmap_project",
		title: "管理会话内的标签页项目",
		description: "每个标签页是独立项目。create 新建空白 SVG 画布（name,width,height），rename 重命名（documentId,name），move 排序（documentId,position 从 1 开始）。用 list_bitmap_pages 查询项目和归档，用 select_bitmap_document 切换，用 close_bitmap_document 归档或恢复。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				action: {
					type: "string",
					enum: [
						"create",
						"rename",
						"move"
					]
				},
				documentId: { type: "string" },
				name: {
					type: "string",
					minLength: 1,
					maxLength: 80
				},
				width: {
					type: "integer",
					minimum: 1,
					maximum: 16384
				},
				height: {
					type: "integer",
					minimum: 1,
					maximum: 16384
				},
				position: {
					type: "integer",
					minimum: 1
				}
			},
			required: ["action"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "select_bitmap_document",
		title: "切换工作台标签页",
		description: "切换当前显示的文档标签页。组图时每张独立图片一个标签页；分层图时同组 PNG 在单个标签页内叠加。仅视图操作。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: {
					type: "string",
					description: "状态中 documents[].id"
				}
			},
			required: ["documentId"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "project_versions",
		title: "项目库与历史版本",
		description: "list 列出独立项目，open 用 key 在当前会话打开，history 查询当前项目历史，snapshot 创建命名快照，restore 用 versionId 恢复。恢复本身可撤销。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				action: {
					type: "string",
					enum: [
						"list",
						"open",
						"history",
						"snapshot",
						"restore"
					]
				},
				key: { type: "string" },
				label: { type: "string" },
				versionId: { type: "string" }
			},
			required: ["action"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "layer_effects",
		title: "蒙版、图层调整、调整图层与智能对象",
		description: "在当前标签页指定层上添加或编辑非破坏效果。clip 将当前内容图层剪切到下方基底层的不透明区域，unclip 释放剪切蒙版。mask 或 maskScope 传 below:true 可同时遮盖下方图层。mask 传 useSelection:true 直接使用当前标签页选区，自动换算坐标，与 points 互斥。mask 指定 color 为 black 或 white，选区内分别隐藏或显示，省略 points 时覆盖整层。points 为图层本地坐标。paintMask 用 size、points 和 mode（hide/reveal）涂抹，所有蒙版操作传 id 时针对对应调整层，不传则针对原图层。adjust 仅附属到指定内容图层，传 id 更新。addAdjustmentLayer 在 index 上方插入独立调整图层，对下方合成结果调色，setAdjustmentLayer 通过独立图层 index 修改参数。每层 values 只允许 brightness、contrast、saturation、hue、levels、curves 中一项。多种调整须叠加多层。smart 保留原始素材，restoreOriginal 恢复原件。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: { type: "integer" },
				action: {
					type: "string",
					enum: [
						"clip",
						"unclip",
						"mask",
						"maskScope",
						"paintMask",
						"invertMask",
						"toggleMask",
						"removeMask",
						"addAdjustmentLayer",
						"setAdjustmentLayer",
						"adjust",
						"toggleAdjustment",
						"removeAdjustment",
						"smart",
						"restoreOriginal",
						"detach"
					]
				},
				useSelection: { type: "boolean" },
				below: { type: "boolean" },
				color: {
					type: "string",
					enum: ["black", "white"]
				},
				size: {
					type: "number",
					minimum: 1,
					maximum: 600,
					description: "圆笔直径（图层像素）"
				},
				mode: {
					type: "string",
					enum: ["hide", "reveal"],
					description: "hide 黑笔隐藏，reveal 白笔恢复"
				},
				points: {
					type: "array",
					items: {
						type: "array",
						items: { type: "number" }
					}
				},
				values: {
					type: "object",
					description: "brightness、contrast、saturation 各为 -1 到 1，例如亮度 +20% 传 0.2；levels:{black,white,gamma} 色阶；curves:[[x,y],…] 曲线（0~1，至少两点）"
				},
				id: {
					type: "string",
					description: "附属的图层调整 ID，取自 layers[].effects.adjustments[].id，独立调整图层只传 index"
				}
			},
			required: ["index", "action"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "undo_bitmap_edit",
		title: "撤销上一步编辑",
		description: "恢复当前项目上一版本，包括图层结构、素材、画布和效果。",
		inputSchema: emptySchema,
		_meta: both
	},
	{
		name: "redo_bitmap_edit",
		title: "重做已撤销的编辑",
		description: "重做当前项目最近一次撤销的编辑。",
		inputSchema: emptySchema,
		_meta: both
	},
	{
		name: "import_bitmap_images",
		title: "导入图片到工作台",
		description: "把本地图片导入当前会话目录并注册到 images.json，导入后作为独立标签页显示；每张真实图片对应一个图层。三种来源任选其一：images（data URL，界面上传用）、paths（本地路径；裸文件名按系统「下载」目录解析）、fromDownloads（直接取系统「下载」目录里最新的若干张，跨 Windows / macOS / Linux）。导入不是视图操作，不进入撤销历史。",
		inputSchema: {
			type: "object",
			properties: {
				images: {
					type: "array",
					description: "待导入图片列表，每项含 name 与 dataUrl（data:image/...;base64,...）",
					items: {
						type: "object",
						properties: {
							name: { type: "string" },
							dataUrl: { type: "string" }
						},
						required: ["name", "dataUrl"],
						additionalProperties: false
					}
				},
				paths: {
					type: "array",
					items: { type: "string" },
					description: "本地图片路径：绝对路径直接用；只给文件名时在系统「下载」目录里找"
				},
				fromDownloads: {
					type: ["boolean", "number"],
					description: "true 或数量 N：导入系统「下载」目录里最新的 N 张图片（默认 12）"
				}
			},
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "register_generated_images",
		title: "将其他生图工具的结果写回工作台",
		description: "仅用于本次已生成的本地图片，不调用火山方舟。按传入顺序保存原始图并注册。single 新建单图，sequence 多标签，layer-stack 同页多层。替换需指定当前 documentId 和 replaceIndex。先核对 list_bitmap_pages，回写失败时保留已有结果，不重复生图。",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["images"],
			properties: {
				sessionHash: { type: "string" },
				documentId: { type: "string" },
				prompt: { type: "string" },
				resultKind: {
					type: "string",
					enum: [
						"single",
						"sequence",
						"layer-stack"
					],
					default: "single"
				},
				replaceIndex: {
					type: "integer",
					minimum: 0
				},
				images: {
					type: "array",
					minItems: 1,
					maxItems: 20,
					items: {
						type: "object",
						additionalProperties: false,
						oneOf: [{ required: ["sourcePath"] }, { required: ["dataUrl"] }],
						properties: {
							sourcePath: {
								type: "string",
								description: "本次生成的 PNG、JPEG 或 WebP 的本地绝对路径，优先使用"
							},
							dataUrl: {
								type: "string",
								description: "真实返回的图片 data URL，与 sourcePath 二选一"
							}
						}
					}
				}
			}
		},
		_meta: both
	},
	{
		name: "generate_bitmap",
		title: "在工作台内生图并替换/分组",
		description: "火山方舟专用。服务不可用时由 Agent 改用会话中可用的其他生图工具，再用 register_generated_images 回写。把选区坐标、参考图层与提示词发到 Seedream 生图，支持提示词生图、单图参考、多图（≤10）参考、图+提示词组图；结果按 single（单图浏览）/sequence（组图多标签）/layer-stack（PNG 拆图叠加）写回当前会话，指定 replaceIndex 时单张结果替换该图层（另存新文件，旧文件名进 previous_file_name）。完整链路固定三段：模型返回的每张图先原子落盘（.part→fsync→rename）→ 全部就位后才写 images.json 并重建文档模型 → 校验文件/字节数/宽高，回执只带结构不带像素，界面按模型加载。参考图层若是 SVG 会先转成 PNG 再发；模型回来的永远是位图。",
		inputSchema: {
			type: "object",
			properties: {
				tool: {
					type: "string",
					enum: [
						"text_to_image",
						"image_to_image",
						"multi_image_fusion",
						"sequential_generation"
					]
				},
				prompt: {
					type: "string",
					description: "生图提示词"
				},
				referenceIndexes: {
					type: "array",
					items: { type: "number" },
					description: "作为参考图的图层 index（最多 10）"
				},
				region: {
					type: ["object", "null"],
					description: "选区坐标（画布内部坐标），随提示词发送"
				},
				resultKind: {
					type: "string",
					enum: [
						"single",
						"sequence",
						"layer-stack"
					]
				},
				replaceIndex: {
					type: ["number", "null"],
					description: "单图改图时替换的目标层 index"
				},
				size: { type: "string" },
				watermark: { type: "boolean" },
				layer_decomposition: { type: "boolean" },
				background: {
					type: "string",
					enum: ["transparent", "opaque"]
				},
				max_images: { type: "number" }
			},
			required: [
				"tool",
				"prompt",
				"resultKind"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "resize_canvas",
		title: "调整画布大小",
		description: "调整标签页画布尺寸（宽高像素）。默认只改画布、图层自身大小不变；syncLayers=true 时按新旧画布比例等比缩放该标签页所有图层的像素与位置（真实改图）。",
		inputSchema: {
			type: "object",
			properties: {
				documentId: { type: "string" },
				width: {
					type: "number",
					minimum: 1
				},
				height: {
					type: "number",
					minimum: 1
				},
				syncLayers: {
					type: "boolean",
					description: "同步所有图层：按比例缩放图层像素与偏移"
				}
			},
			required: [
				"documentId",
				"width",
				"height"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "crop_canvas",
		title: "裁剪画布与图层",
		description: "按画布内部坐标矩形裁剪画布，同时裁剪该标签页每个图层的像素并统一到裁剪后的画布尺寸；真实改动图片文件。",
		inputSchema: {
			type: "object",
			properties: {
				documentId: { type: "string" },
				x: { type: "number" },
				y: { type: "number" },
				width: {
					type: "number",
					minimum: 1
				},
				height: {
					type: "number",
					minimum: 1
				}
			},
			required: [
				"documentId",
				"x",
				"y",
				"width",
				"height"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "merge_layers_to_single",
		title: "合并为单图（可恢复分层版本）",
		description: "把当前标签页的可见图层按叠加顺序、透明度与画布内位置合成一张 PNG，然后原地压平：原图层全部归档（文件保留、不再显示），标签页只剩这一张位图。合并前的分层状态可以从历史版本恢复；合并结果可作为下一次生图的参考。调用前必须先告诉用户后果并得到确认。",
		inputSchema: {
			type: "object",
			properties: {
				documentId: { type: "string" },
				name: {
					type: "string",
					description: "合并图文件名里的说明文案（可选，默认用标签页名）"
				}
			},
			required: ["documentId"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "close_bitmap_document",
		title: "关闭标签页（可恢复）",
		description: "关闭一个标签页：该页图片条目被标记为已归档，标签页从视图消失，PNG 文件默认保留（restore:true 可恢复；deleteFiles:true 才真删）。归档不改变图层 index，其他标签页的偏移/变换/影调不受影响。",
		inputSchema: {
			type: "object",
			properties: {
				documentId: {
					type: "string",
					description: "标签页 id，如 single-3 / stack-<groupId>"
				},
				restore: {
					type: "boolean",
					description: "true 时恢复这个已关闭的标签页"
				},
				deleteFiles: {
					type: "boolean",
					description: "关闭时连同 PNG 一起删除（不可恢复，默认 false）"
				}
			},
			required: ["documentId"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "add_layer",
		title: "新建、导入或复制图层",
		description: "source=image 时传 sourcePath 或 dataUrl，把 PNG/JPEG/WebP 导入指定标签页顶层，大图等比缩小并居中，保留分辨率。默认是**矢量（SVG）空白层**——内容先只在内存里，标签页显示 *，Ctrl+S / save_bitmap_documents 才落成 .svg；mode:\"bitmap\" 则立刻落一张空白 PNG。source=\"duplicate\" 时复制某一层的像素或 SVG（保持原格式）。新层追加到 images.json 末尾并叠在顶层，其余图层的 index、偏移、变换、混合、影调全部不动。单图标签页会被升级成分层图（id 从 single-N 变成 stack-<groupId>），返回里给出新的 documentId。记录项目版本。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: {
					type: "string",
					description: "目标标签页；省略时用当前活动标签页"
				},
				name: {
					type: "string",
					description: "图层名（默认「图层 N」）"
				},
				width: {
					type: "number",
					description: "新层宽度，默认跟画布"
				},
				height: {
					type: "number",
					description: "新层高度，默认跟画布"
				},
				fillColor: {
					type: "string",
					description: "底色 #RRGGBB 或 #RRGGBBAA；省略=全透明"
				},
				mode: {
					type: "string",
					enum: ["vector", "bitmap"],
					description: "vector：SVG 图层（默认，可继续矢量编辑）｜bitmap：位图 PNG 图层"
				},
				source: {
					type: "string",
					enum: [
						"empty",
						"duplicate",
						"image"
					],
					description: "empty 新建空白层（默认）｜duplicate 复制已有层"
				},
				sourcePath: {
					type: "string",
					description: "本地图片路径，相对路径以项目文件夹为基准"
				},
				dataUrl: {
					type: "string",
					description: "图片 data URL"
				},
				fromIndex: {
					type: "number",
					description: "source=duplicate 时要复制的图层 index，默认最顶层"
				}
			},
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "rename_layer",
		title: "重命名图层",
		description: "设置 PNG 或 SVG 图层的显示名称，保留原始文件名和标签页名称。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: { type: "string" },
				index: {
					type: "integer",
					minimum: 0
				},
				name: {
					type: "string",
					minLength: 1,
					maxLength: 80
				}
			},
			required: ["index", "name"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "delete_layer",
		title: "删除图层（归档，可恢复）",
		description: "从标签页里移除一层：该图片条目标记为已归档（PNG 仍留在会话目录），index 不变、其他图层的偏移/变换/混合/影调不受影响。标签页只剩一层时拒绝——整页移除请用 close_bitmap_document。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "要删除的图层 index"
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "write_layer_pixels",
		title: "写入图层像素（画笔 / 图形 / 填充 / 渐变 / 文字落笔）",
		description: "把一张 PNG 像素写进指定**位图**图层，替换该层原有的像素。工作台在位图图层上的画笔、图形、填充、渐变、文字都走这个入口；图形之间的布尔运算（合并 / 减去 / 交叉 / 异或）与文字排版在前端用 canvas 合成后一并写进来。只接受 PNG data URL（JPEG 会把透明区域压成黑底）。写盘，可用 undo_layer_paint 回退。矢量（SVG）图层不接受——那类图层用 write_layer_svg。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "要改写的图层 index"
				},
				dataUrl: {
					type: "string",
					description: "data:image/png;base64,...（尺寸建议与图层原尺寸一致）"
				},
				brushBase: {
					type: "string",
					description: "工作台保存的无画笔底图 PNG，同尺寸。传 capture 记录当前底图，keep 沿用，省略会重置。"
				}
			},
			required: ["index", "dataUrl"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "undo_layer_paint",
		title: "撤销上一笔落笔",
		description: "把最近一次 write_layer_pixels 改动的图层像素换回上一版。只覆盖落笔（画笔/图形/填充/渐变/文字）的写盘，不含 generate_bitmap 等其它写盘；栈深 24，进程重启后清空。",
		inputSchema: {
			type: "object",
			properties: { sessionHash: { type: "string" } },
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "write_layer_svg",
		title: "写入矢量图层内容（SVG · 内存草稿）",
		description: "改写一个矢量（SVG）图层的图形内容：传一段完整 <svg>（必须带 width/height 或 viewBox，尺寸就是图层像素大小）。内容先进**内存草稿**——标签页显示 *，save_bitmap_documents（Ctrl+S）才落成 .svg 文件，进程重启前没保存就会丢。工作台的画笔 / 图形 / 渐变 / 文字在矢量层上都会序列化成 SVG 元素，并把结构化模型塞进 <desc id=\"mskit-vector\">，所以下次打开还能继续矢量编辑。位图图层请用 write_layer_pixels。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层的 index"
				},
				svg: {
					type: "string",
					description: "完整的 <svg>…</svg> 文本（8MB 以内）"
				}
			},
			required: ["index", "svg"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "list_vector_elements",
		title: "列出矢量图层的图形元素",
		description: "读取一个矢量（SVG）图层里的每个图形元素：elementId、类型（path/rect/ellipse/line/gradient/text）、包围盒 bbox、填充/描边/文字内容。改单个图形之前先调它拿 elementId——所有元素级工具都用 elementId 定位，不再需要整层重写。只读，不改任何内容。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层 index"
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "add_vector_element",
		title: "往矢量图层加一个图形",
		description: "在矢量图层末尾追加一个图形元素（rect / ellipse / line / path / gradient），只动这一层，其他图层不变。内容进内存草稿（标签页显示 *），save_bitmap_documents / Ctrl+S 才落盘。文字不在本工具范围（要排版与字体度量）：让用户在界面用文字工具（T）排版落笔。返回新元素的 elementId。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层 index"
				},
				element: {
					type: "object",
					description: "要加的元素；坐标是图层像素坐标",
					properties: {
						type: {
							type: "string",
							enum: [
								"rect",
								"ellipse",
								"line",
								"polygon",
								"triangle",
								"path",
								"gradient"
							]
						},
						x: { type: "number" },
						y: { type: "number" },
						width: { type: "number" },
						height: { type: "number" },
						cx: { type: "number" },
						cy: { type: "number" },
						rx: { type: "number" },
						ry: { type: "number" },
						x1: { type: "number" },
						y1: { type: "number" },
						x2: { type: "number" },
						y2: { type: "number" },
						points: {
							type: "array",
							items: {
								type: "array",
								items: { type: "number" }
							},
							description: "path 折线点：[[x,y],…]"
						},
						fill: {
							type: "string",
							description: "填充色（rect/ellipse；gradient 的起始色别名）"
						},
						stroke: {
							type: "string",
							description: "描边色（line/path 必填，其余可选）"
						},
						strokeWidth: {
							type: "number",
							minimum: 0,
							maximum: 1e3
						},
						from: {
							type: "string",
							description: "gradient 起始色"
						},
						to: {
							type: "string",
							description: "gradient 结束色"
						},
						kind: {
							type: "string",
							enum: ["linear", "radial"]
						},
						r: {
							type: "number",
							description: "radial 渐变半径"
						},
						opacity: {
							type: "number",
							minimum: 0,
							maximum: 1
						}
					},
					required: ["type"],
					additionalProperties: false
				}
			},
			required: ["index", "element"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "update_vector_element",
		title: "修改矢量图层里的一个图形",
		description: "按 elementId 改**单个元素**的几何或颜色：填充、描边、描边宽度、透明度，以及位置/尺寸（rect: x/y/width/height；ellipse: cx/cy/rx/ry；line: x1/y1/x2/y2；path: points/stroke/strokeWidth；gradient: from/to/kind 等）。同层其他元素完全不动——这是「改这一个图形」的首选工具，不要用 write_layer_svg 整层重写。改完进内存草稿（*），Ctrl+S 落盘，可用 undo_layer_paint 回退。文字元素只能改 fill / stroke / strokeWidth / opacity（改字号/字体/文案会重排版，回界面用文字工具）。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层 index"
				},
				elementId: {
					type: "string",
					description: "list_vector_elements 给出的 elementId，如 e3"
				},
				fill: { type: "string" },
				stroke: { type: "string" },
				grad: {
					type: "object",
					description: "图形级渐变填充：{kind,x1,y1,x2,y2,r,from,to}；传 {} 清除渐变回到纯色"
				},
				strokeWidth: {
					type: "number",
					minimum: 0,
					maximum: 1e3
				},
				opacity: {
					type: "number",
					minimum: 0,
					maximum: 1
				},
				x: { type: "number" },
				y: { type: "number" },
				width: { type: "number" },
				height: { type: "number" },
				cx: { type: "number" },
				cy: { type: "number" },
				rx: { type: "number" },
				ry: { type: "number" },
				x1: { type: "number" },
				y1: { type: "number" },
				x2: { type: "number" },
				y2: { type: "number" },
				r: { type: "number" },
				from: { type: "string" },
				to: { type: "string" },
				kind: {
					type: "string",
					enum: ["linear", "radial"]
				},
				points: {
					type: "array",
					items: {
						type: "array",
						items: { type: "number" }
					}
				},
				holes: {
					type: "array",
					items: {
						type: "array",
						items: {
							type: "array",
							items: { type: "number" }
						}
					}
				},
				rotation: {
					type: "number",
					description: "绕元素中心旋转的度数；0 清除旋转"
				}
			},
			required: ["index", "elementId"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "move_vector_element",
		title: "移动矢量图层里的一个图形",
		description: "把某个元素按 (dx, dy) 平移，单位是图层像素；保留它自己的样式与同层其他元素。位移存在元素的 tx/ty 上（序列化成 <g transform=\"translate\">），所以对中文文字也安全——不需要重新排版。进内存草稿（*），Ctrl+S 落盘，可 undo_layer_paint 回退。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层 index"
				},
				elementId: { type: "string" },
				dx: {
					type: "number",
					description: "水平位移（正数向右）"
				},
				dy: {
					type: "number",
					description: "垂直位移（正数向下）"
				}
			},
			required: [
				"index",
				"elementId",
				"dx",
				"dy"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "delete_vector_element",
		title: "删除矢量图层里的一个图形",
		description: "删掉指定 elementId 的元素，同层其他元素与其位移都保留。进内存草稿（*），Ctrl+S 落盘，可 undo_layer_paint 回退。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "矢量图层 index"
				},
				elementId: { type: "string" }
			},
			required: ["index", "elementId"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "delete_vector_elements",
		title: "批量删除矢量图形",
		description: "按 elementIds 一次删掉多个图形（同一图层），其余元素不动。进内存草稿（*），Ctrl+S 落盘。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: { type: "number" },
				elementIds: {
					type: "array",
					items: { type: "string" },
					minItems: 1
				}
			},
			required: ["index", "elementIds"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "transform_vector_elements",
		title: "矢量元素打组、取消编组与变换",
		description: "operation=group 将同层多元素打组，ungroup 取消该组。省略 operation 或使用 transform 时，选中组内元素会整体变换。dx/dy 平移、以 (ox,oy) 为中心的 sx/sy 缩放、追加 rotation 度旋转。元素几何按各自类型更新，样式保留。进内存草稿（*），Ctrl+S 落盘。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: { type: "number" },
				elementIds: {
					type: "array",
					items: { type: "string" },
					minItems: 1
				},
				operation: {
					type: "string",
					enum: [
						"transform",
						"group",
						"ungroup"
					]
				},
				dx: { type: "number" },
				dy: { type: "number" },
				sx: {
					type: "number",
					exclusiveMinimum: 0
				},
				sy: {
					type: "number",
					exclusiveMinimum: 0
				},
				ox: { type: "number" },
				oy: { type: "number" },
				rotation: {
					type: "number",
					description: "在现有旋转角上追加的度数"
				}
			},
			required: ["index", "elementIds"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "boolean_vector_elements",
		title: "多图形布尔运算",
		description: "对同一图层选中的多个图形做布尔运算：union 合并 / subtract 第一个减去其余 / intersect 只留重叠 / xor 去掉重叠。结果以可继续编辑的 polygon 元素（支持洞）写回同层，原图形被移除。至少两个图形。进内存草稿（*），Ctrl+S 落盘。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: { type: "number" },
				elementIds: {
					type: "array",
					items: { type: "string" },
					minItems: 2
				},
				operation: {
					type: "string",
					enum: [
						"union",
						"subtract",
						"intersect",
						"xor"
					]
				}
			},
			required: [
				"index",
				"elementIds",
				"operation"
			],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "save_export_image",
		title: "保存导出图片到本地",
		description: "把工作台导出的合成图（PNG / JPEG / WebP data URL）直接写入系统「下载」目录，不经过浏览器下载。桌面宿主 / webview 常拦截 a[download] 导致 0 字节或损坏文件，界面在宿主模式下会自动走这个工具；同名文件自动加 (1)(2) 后缀。必填 fileName、dataUrl。大图可按顺序分块，每次传同一 uploadId、totalBytes 和本块起始字节 offset，以 next 为下一块偏移。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				fileName: {
					type: "string",
					description: "期望文件名（可带或不带扩展名）"
				},
				dataUrl: {
					type: "string",
					description: "data:image/png;base64,...（PNG / JPEG / WebP）"
				},
				uploadId: {
					type: "string",
					pattern: "^[a-zA-Z0-9-]{8,80}$"
				},
				offset: {
					type: "integer",
					minimum: 0
				},
				totalBytes: {
					type: "integer",
					minimum: 1,
					maximum: 268435456
				},
				targetPath: {
					type: "string",
					description: "可选：通过原生保存对话框选定的目标文件绝对路径"
				}
			},
			required: ["fileName", "dataUrl"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "save_bitmap_documents",
		title: "保存到磁盘（SVG 落盘，* 消失）",
		description: "把内存里的矢量草稿写进会话目录：每个 draft 图层落成一个 .svg 文件（先写 .part 再改名，避免半截文件），清掉 draft 标记，标签页上的 * 消失。省略 documentId 就保存整个会话。位图图层是即时落盘的，不在此列。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: {
					type: "string",
					description: "只保存这个标签页；省略=整个会话"
				}
			},
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "rasterize_layer",
		title: "矢量图层转位图（SVG → PNG）",
		description: "把一个矢量（SVG）图层按自身尺寸栅格化成 PNG，之后就能用像素容差填充、图层内布尔运算、裁剪这些只对像素生效的操作。原 .svg 文件保留在会话目录（不删），图层从此变成位图（再落笔走 write_layer_pixels）。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				index: {
					type: "number",
					description: "要转换的矢量图层 index"
				}
			},
			required: ["index"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "set_bitmap_selection",
		title: "保存画布选区",
		description: "保存位图的矩形、多边形或手绘像素选区，传 null 取消。SVG 对象选择独立处理。",
		inputSchema: {
			type: "object",
			properties: {
				sessionHash: { type: "string" },
				documentId: { type: "string" },
				region: {
					type: ["object", "null"],
					description: "选区（画布内部坐标）；传 null 清除选区。",
					properties: {
						type: {
							type: "string",
							enum: [
								"rect",
								"polygon",
								"freehand"
							]
						},
						x: { type: "number" },
						y: { type: "number" },
						width: { type: "number" },
						height: { type: "number" },
						points: {
							type: "array",
							items: {
								type: "array",
								items: { type: "number" }
							}
						},
						bbox: { type: "object" }
					},
					additionalProperties: false
				}
			},
			required: ["region"],
			additionalProperties: false
		},
		_meta: both
	},
	{
		name: "describe_bitmap_tools",
		title: "按场景查工具（入口）",
		description: "位图工作台的工具目录。工具按「入口 / 打开·保存·切换 / 预览与取图 / 生图与回写 / 图层调整 / 图层结构 / 矢量元素 / 落笔 / 画布操作 / 撤销重做」十个场景分组，给出每个工具的用途、是否写盘、以及常见任务的调用链。不确定该用哪个工具、或想少试错时，先调它一次再动手。scenario 可只看某一组，tool 可查单个工具的完整说明。",
		inputSchema: {
			type: "object",
			properties: {
				scenario: {
					type: "string",
					enum: [
						"all",
						"help",
						"session",
						"preview",
						"generate",
						"adjust",
						"layers",
						"vector",
						"paint",
						"canvas",
						"history"
					],
					description: "只看某一组，默认 all"
				},
				tool: {
					type: "string",
					description: "只查某个工具的完整说明与参数"
				}
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		_meta: both
	}
];
var TOOL_GROUPS = [
	{
		id: "help",
		title: "入口：不知道用哪个工具时",
		goal: "按场景查工具与调用链，少试错",
		when: "刚接手这个会话，或不确定该调哪个工具",
		tools: ["describe_bitmap_tools"]
	},
	{
		id: "session",
		title: "打开 / 保存 / 切换",
		goal: "把工作台 / 会话 / 标签页定位到正确的上下文，并把内存草稿落到磁盘",
		when: "用户提到「B 图」「另一张」「上一个会话」，或说「保存 / Ctrl+S」",
		tools: [
			"open_bitmap_workbench",
			"bitmap_workspace",
			"pick_bitmap_folder",
			"pick_export_path",
			"get_bitmap_state",
			"list_bitmap_sessions",
			"delete_bitmap_session",
			"select_bitmap_session",
			"select_bitmap_document",
			"manage_bitmap_project",
			"import_project_chunk",
			"close_bitmap_document",
			"save_bitmap_documents",
			"save_export_image"
		]
	},
	{
		id: "preview",
		title: "预览与取图",
		goal: "看清现在有什么，并把图取给模型或人看",
		when: "任何生图 / 修改动作之前——先看清楚再动手",
		tools: [
			"list_bitmap_pages",
			"read_bitmap_chunk",
			"get_bitmap_image",
			"set_bitmap_view",
			"set_bitmap_selection"
		]
	},
	{
		id: "generate",
		title: "生图与回写",
		goal: "得到新像素，并决定它落到哪个图层 / 标签页",
		when: "用户要「画一张 / 改这块 / 加个东西」",
		tools: [
			"generate_bitmap",
			"register_generated_images",
			"replace_layer_image",
			"import_bitmap_images",
			"merge_layers_to_single"
		]
	},
	{
		id: "adjust",
		title: "图层调整（非破坏）",
		goal: "不动像素地改构图、叠加方式与影调，随时可撤销",
		when: "用户说「挪一下 / 转一下 / 调亮 / 加点对比 / 换成叠加」",
		tools: [
			"set_layer_transform",
			"set_layer_offset",
			"set_layer_blend",
			"set_layer_adjustments",
			"reset_layer_effects",
			"set_layer_visibility",
			"set_layer_properties",
			"move_layer"
		]
	},
	{
		id: "canvas",
		title: "画布操作（写盘）",
		goal: "改画布尺寸与裁切，图层的像素会被真的重写",
		when: "用户要「裁掉一块 / 改成方图 / 尺寸调整一下」",
		tools: ["resize_canvas", "crop_canvas"]
	},
	{
		id: "layers",
		title: "图层结构（新建即 SVG 草稿）",
		goal: "新建、复制、删除图层，改变图层的数量、格式（矢量 / 位图）与叠放结构",
		when: "用户说「加一层 / 复制这层 / 把这层删掉」",
		tools: [
			"layer_effects",
			"add_layer",
			"rename_layer",
			"delete_layer",
			"rasterize_layer"
		]
	},
	{
		id: "vector",
		title: "矢量元素（改单个图形，不用整层重写）",
		goal: "用 elementId 定位矢量图层里的一个图形，改颜色/几何/位置，或增删单个元素",
		when: "用户说「这个矩形改蓝的 / 把这行字往左移 / 删掉那个圈」，或界面箭头选中了某个图形",
		tools: [
			"list_vector_elements",
			"add_vector_element",
			"update_vector_element",
			"move_vector_element",
			"delete_vector_element",
			"delete_vector_elements",
			"transform_vector_elements",
			"boolean_vector_elements"
		]
	},
	{
		id: "paint",
		title: "落笔（画笔 · 图形 · 填充 · 渐变 · 文字）",
		goal: "位图图层写像素、矢量图层写 SVG，两者都支持图层内布尔运算（矢量只支持合并）",
		when: "用户要「画两笔 / 画个框 / 填个色 / 拉个渐变 / 在这张图上加几个字」",
		tools: [
			"write_layer_pixels",
			"write_layer_svg",
			"undo_layer_paint"
		]
	},
	{
		id: "history",
		title: "撤销与重做",
		goal: "跨操作历史与独立项目库",
		when: "用户说「刚才那步不要了」",
		tools: [
			"undo_bitmap_edit",
			"redo_bitmap_edit",
			"project_versions"
		]
	}
];
var TOOL_WRITES = {
	delete_bitmap_session: "always",
	generate_bitmap: "always",
	register_generated_images: "always",
	replace_layer_image: "always",
	import_bitmap_images: "always",
	merge_layers_to_single: "always",
	crop_canvas: "always",
	resize_canvas: "conditional",
	project_versions: "conditional",
	layer_effects: "always",
	bitmap_workspace: "conditional",
	import_project_chunk: "conditional",
	manage_bitmap_project: "always",
	close_bitmap_document: "conditional",
	add_layer: "always",
	rename_layer: "always",
	delete_layer: "conditional",
	write_layer_pixels: "always",
	undo_layer_paint: "always",
	write_layer_svg: "never",
	list_vector_elements: "never",
	add_vector_element: "never",
	update_vector_element: "never",
	move_vector_element: "never",
	delete_vector_element: "never",
	delete_vector_elements: "never",
	transform_vector_elements: "never",
	boolean_vector_elements: "never",
	save_bitmap_documents: "always",
	save_export_image: "always",
	rasterize_layer: "always"
};
var TOOL_WRITE_NOTE = {
	resize_canvas: "传 syncLayers:true 时改写图层像素；否则只改画布",
	merge_layers_to_single: "原地压平：原图层归档（文件保留、不再显示）、可从历史版本恢复",
	manage_bitmap_project: "新建写入 SVG，改名和排序只更新会话元数据",
	close_bitmap_document: "归档前保存当前项目草稿，默认只归档（PNG 保留、可 restore）；deleteFiles:true 才真删",
	add_layer: "新建的矢量层自动备份为草稿（标签页显示 *）；bitmap 模式或复制位图层才立刻落 PNG。记录项目版本",
	rename_layer: "只写入显示名称，保留原文件和像素",
	delete_layer: "只归档（PNG / SVG 保留在会话目录），不改像素、记录项目版本",
	write_layer_pixels: "覆盖该图层 PNG，可 undo_layer_paint 回退",
	undo_layer_paint: "把上一版 PNG 字节 / 上一版 SVG 文本换回去",
	write_layer_svg: "只写内存草稿（标签页出现 *），save_bitmap_documents 才落成 .svg",
	list_vector_elements: "只读：列出元素与 elementId，不改内容",
	add_vector_element: "只进内存草稿（*），保存时才落 .svg",
	update_vector_element: "只改这一个元素，进内存草稿（*）；可 undo_layer_paint 回退",
	move_vector_element: "只改位移（tx/ty），进内存草稿（*）；可 undo_layer_paint 回退",
	delete_vector_element: "只删这一个元素，进内存草稿（*）；可 undo_layer_paint 回退",
	delete_vector_elements: "一次删多个图形，进内存草稿（*）；可 undo_layer_paint 回退",
	transform_vector_elements: "批量移动/缩放/旋转图形，进内存草稿（*）；可 undo_layer_paint 回退",
	boolean_vector_elements: "多图形合并/减去/交叉/异或，产物仍是可编辑矢量，进内存草稿（*）",
	save_bitmap_documents: "把内存草稿写成 .svg 文件，清掉 *",
	save_export_image: "把导出的合成图写入系统「下载」目录（同名自动加序号），不改项目文件",
	rasterize_layer: "把 .svg 栅格化成 PNG，图层从此变位图（原 .svg 保留）"
};
var writeDetail = (name) => TOOL_WRITE_NOTE[name] || WRITE_DETAIL[TOOL_WRITES[name] || "never"];
var RECIPES = [
	{
		id: "mask",
		name: "选区蒙版与调整层",
		when: "用户要求遮盖下方、恢复局部或只调整一小块",
		steps: [
			"get_bitmap_state 获取当前标签页、图层 index、selection 和 effects",
			"layer_effects 用 addAdjustmentLayer 叠加单项全局调色，adjust 是内容层局部调整，局部调整 id 取自 effects.adjustments",
			"layer_effects 用 mask、color:black、useSelection:true 隐藏选区。原图层需要遮盖下方时传 below:true，已有蒙版用 maskScope 保留笔触",
			"layer_effects 用 paintMask、mode:reveal、size 和局部坐标 points 恢复，hide 隐藏",
			"get_bitmap_image 用 merged 检查合成结果"
		],
		note: "mask 会替换现有蒙版。只改调整效果时传调整层 id，不传 below。撤销使用 undo_bitmap_edit。"
	},
	{
		id: "local-edit",
		name: "局部重绘：只改一层",
		when: "用户要改某个图层的局部，选区越准越好",
		steps: [
			"list_bitmap_pages —— 找到目标标签页与图层 index",
			"get_bitmap_image {mode:\"layer\", layerIndex} —— 只拿这一层当参考",
			"generate_bitmap {tool:\"image_to_image\", replaceIndex:<层>, region:<选区>}",
			"get_bitmap_state —— 确认图层数与尺寸没变"
		],
		note: "方舟服务不可用时，Agent 自选并调用会话中可用的其他生图工具，再用 register_generated_images 回写。generate_bitmap 先落盘再写 images.json、记录项目版本；带 replaceIndex 会另存新文件并把旧文件名记进 previous_file_name（可回退），不想动原层就先不带 replaceIndex，再用 replace_layer_image 落位。"
	},
	{
		id: "regen",
		name: "整体重画一张",
		when: "用户要「照着这张再画一版」或大改构图",
		steps: ["get_bitmap_image {mode:\"merged\"} —— 分层页先合成当前样子的单图当参考", "generate_bitmap {tool:\"image_to_image\", resultKind:\"single\"} —— 新图成为新标签页"],
		note: "不给 referenceIndexes 就是纯文本生图；resultKind 决定新图怎么组织。"
	},
	{
		id: "layerize",
		name: "拆层再叠加",
		when: "用户要「把元素拆开、分别调整」",
		steps: [
			"generate_bitmap {resultKind:\"layer-stack\", layer_decomposition:true} —— 一张图拆成多张 PNG，同标签页叠加",
			"get_bitmap_image {mode:\"layers\"} —— 逐层查看",
			"set_layer_transform / set_layer_blend —— 逐层调",
			"merge_layers_to_single —— 满意后原地压平（先跟用户确认压平范围）"
		],
		note: "压平将可见图层合成单图，确认后执行。恢复分层请用历史版本。"
	},
	{
		id: "grade",
		name: "调色不改像素",
		when: "用户说「亮一点 / 加点对比 / 换成叠加 / 转个角度」",
		steps: [
			"set_layer_adjustments {saturation/levels/curves/brightness/contrast…}",
			"set_layer_blend {mode:\"screen|multiply|overlay…\"}",
			"set_layer_transform {rotation, scaleX, scaleY}",
			"get_bitmap_image {mode:\"merged\"} —— 确认合成结果"
		],
		note: "全是非破坏视图状态，可 undo；裁剪或 resize(syncLayers) 会把它们烘焙进像素并清空。"
	},
	{
		id: "text",
		name: "在图上加字",
		when: "用户要「加个标题 / 打一行字 / 做海报文案」",
		steps: [
			"add_layer —— 单独开一层放文字（可选：直接写在现有图层上）",
			"让用户在工作台按 T（文字工具）点画布输入，面板调字体 / 字号 / 字重 / 斜体 / 下划线 / 对齐 / 字距 / 行高 / 描边 / 阴影 / 不透明度 / 旋转",
			"Ctrl+Enter 落笔 —— 矢量层把文字写成 <text> 元素（write_layer_svg），位图层才栅格化走 write_layer_pixels",
			"save_bitmap_documents —— 把矢量草稿落成 .svg；get_bitmap_image {mode:\"merged\"} 确认合成效果（矢量层会自动栅格化成 PNG）"
		],
		note: "文字只在界面里排版（字体库=系统字体 + SIL OFL 开源字体）。矢量层里文字仍是可编辑的 <text>；写错了用 undo_layer_paint 回退，或复制图层留一版底稿。"
	},
	{
		id: "vector-element",
		name: "改矢量图层里的某一个图形（不用整层重写）",
		when: "用户说「这个矩形改蓝的 / 把那行字往左挪 / 删掉那个圈」，或界面箭头（A）选中了图形",
		steps: [
			"list_vector_elements { index } —— 拿 elementId、类型、bbox，确认要改哪一个",
			"update_vector_element { index, elementId, fill|stroke|strokeWidth|opacity|x|y|width|height… } —— 只改这一个元素",
			"move_vector_element { index, elementId, dx, dy } / delete_vector_element —— 移动或删除这一个元素",
			"save_bitmap_documents —— 落成 .svg（不保存就只是内存草稿，标签页带 *）"
		],
		note: "元素级工具保留同层其他图形；只有必须整层替换时才 write_layer_svg。文字元素只能改颜色/描边/透明度，改字号或文案要回界面用文字工具。"
	},
	{
		id: "vector-save",
		name: "新建矢量层 → 落笔 → 保存",
		when: "用户说「加一层画点东西 / 加字」，或关心文件格式与保存",
		steps: [
			"add_layer {mode:\"vector\"} —— 新层是 SVG 图层（内存草稿，标签页出现 *）",
			"界面落笔：画笔 / 图形 / 渐变 / 文字都写成 SVG 元素。纯色填充直接改图形，空白处添加底色矩形",
			"save_bitmap_documents —— 落成 <name>.svg，* 消失",
			"rasterize_layer —— 需要填充 / 裁剪 / 布尔运算时，再把它转成 PNG"
		],
		note: "落盘规则：矢量走 .svg、位图走 .png；把图当参考图交给模型时矢量层先栅格化成 PNG，模型回来的结果一律是位图。"
	},
	{
		id: "crop",
		name: "裁切 / 改尺寸",
		when: "用户要「裁掉一圈」「换成 1:1」",
		steps: [
			"crop_canvas {x,y,width,height} —— 画布与所有图层同步裁剪",
			"resize_canvas {width,height,syncLayers} —— 只改画布，或连带等比缩放图层",
			"get_bitmap_state —— 检查 bakedEffects 与新的画布尺寸"
		],
		note: "两者都真写盘；会把变换与影调烘焙进像素后清空，避免二次应用。"
	},
	{
		id: "swap",
		name: "用外部素材换一层",
		when: "用户直接给了一张图，只想替换某一层，不需要生成",
		steps: ["list_bitmap_pages —— 确认目标层 index", "replace_layer_image {index, sourcePath} —— 只换该层像素"],
		note: "图层 index、数量、标签页分组都不变；旧文件保留并记为 previous_file_name。"
	}
];
var TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
var TOOL_GROUP_OF = /* @__PURE__ */ new Map();
var TOOL_GROUP_RANK = /* @__PURE__ */ new Map();
for (const [rank, g] of TOOL_GROUPS.entries()) for (const n of g.tools) {
	if (!TOOL_BY_NAME.has(n)) throw new Error(`工具分组 ${g.id} 引用了不存在的工具：${n}`);
	if (TOOL_GROUP_OF.has(n)) throw new Error(`工具 ${n} 被分到了多个分组`);
	TOOL_GROUP_OF.set(n, g.id);
	TOOL_GROUP_RANK.set(n, rank * 100 + g.tools.indexOf(n));
	const t = TOOL_BY_NAME.get(n);
	if ([
		"set_layer_visibility",
		"set_layer_properties",
		"set_layer_offset",
		"set_layer_transform",
		"set_layer_blend",
		"set_layer_adjustments",
		"reset_layer_effects",
		"set_bitmap_selection",
		"undo_bitmap_edit",
		"redo_bitmap_edit"
	].includes(n)) t.inputSchema = {
		...t.inputSchema,
		properties: {
			sessionHash: { type: "string" },
			...t.inputSchema.properties
		}
	};
	t._meta = {
		...t._meta || {},
		group: g.id
	};
}
var ungrouped = TOOLS.filter((t) => !TOOL_GROUP_OF.has(t.name)).map((t) => t.name);
if (ungrouped.length) throw new Error(`有工具还没分组：${ungrouped.join(", ")}`);
var orderedTools = () => [...TOOLS].sort((a, b) => (TOOL_GROUP_RANK.get(a.name) ?? 9999) - (TOOL_GROUP_RANK.get(b.name) ?? 9999));
var waiters = /* @__PURE__ */ new Map();
function stateFor(hash) {
	const h = resolveSessionHash(hash);
	const state = readDocumentModel(h);
	const sessions = listSessions();
	const doc = state.documents.find((d) => d.id === state.activeDocumentId);
	return {
		...state,
		pixelsLoaded: false,
		sessions: sessions.sessions,
		mode: doc?.kind === "stack" ? "stack" : "browse",
		activeDocument: doc || null,
		revision: revisionFor(h),
		history: history(h, doc)
	};
}
var revisionCounter = 0;
var revisions = /* @__PURE__ */ new Map();
function revisionFor(hash) {
	if (!revisions.has(hash)) revisions.set(hash, ++revisionCounter);
	return revisions.get(hash);
}
function bumpRevision(hash) {
	revisions.set(hash, revisionFor(hash) + 1);
	const r = revisions.get(hash);
	const list = waiters.get(hash);
	if (list) {
		for (const w of list) clearTimeout(w.timer);
		waiters.delete(hash);
	}
	return r;
}
function waitForChange(hash, since, timeoutMs) {
	const h = resolveSessionHash(hash);
	if (revisionFor(h) > since) return Promise.resolve({
		changed: true,
		state: stateFor(h)
	});
	return new Promise((resolve) => {
		const ms = Math.max(1e3, Math.min(25e3, Number(timeoutMs) || 2e4));
		const w = {
			resolve,
			timer: null
		};
		w.timer = setTimeout(() => {
			const list = waiters.get(h);
			if (list) {
				const idx = list.indexOf(w);
				if (idx >= 0) list.splice(idx, 1);
			}
			resolve({ changed: false });
		}, ms);
		if (!waiters.has(h)) waiters.set(h, []);
		waiters.get(h).push(w);
	});
}
function validHash(h) {
	return typeof h === "string" && /^[a-f0-9]{64}$/i.test(h.trim());
}
var WRITE_LABEL = {
	always: "写盘",
	conditional: "视参数写盘",
	never: "仅视图"
};
var WRITE_DETAIL = {
	always: "会改写图片文件，且记录项目版本",
	conditional: "传 syncLayers:true 时改写图层像素；否则只改画布",
	never: "不改图片文件，只改视图状态（可 undo）"
};
function toolPurpose(t) {
	const s = String(t.description || "").split(/[。．]/)[0].trim();
	return s.length > 76 ? `${s.slice(0, 76)}…` : s;
}
function describeCatalog(args = {}) {
	const scenario = String(args.scenario || "all");
	const onlyTool = args.tool ? TOOL_BY_NAME.get(String(args.tool)) : null;
	if (args.tool && !onlyTool) throw new RpcError(-32602, `未知工具：${args.tool}`);
	const groups = TOOL_GROUPS.filter((g) => onlyTool ? g.id === TOOL_GROUP_OF.get(onlyTool.name) : scenario === "all" || g.id === scenario).map((g) => ({
		id: g.id,
		title: g.title,
		goal: g.goal,
		when: g.when,
		tools: g.tools.filter((n) => !onlyTool || n === onlyTool.name).map((n) => {
			const t = TOOL_BY_NAME.get(n);
			return {
				name: n,
				title: t.title,
				purpose: toolPurpose(t),
				writes: TOOL_WRITES[n] || "never",
				readOnly: !!t.annotations?.readOnlyHint,
				visibleToModel: (t._meta?.ui?.visibility || []).includes("model")
			};
		})
	}));
	if (!groups.length) throw new RpcError(-32602, `未知场景：${scenario}（可选 all / ${TOOL_GROUPS.map((g) => g.id).join(" / ")}）`);
	const names = new Set(groups.flatMap((g) => g.tools.map((t) => t.name)));
	const recipes = onlyTool || scenario === "all" ? RECIPES : RECIPES.filter((r) => r.steps.some((s) => names.has(s.split(/[ {]/)[0])));
	const detail = onlyTool ? {
		name: onlyTool.name,
		group: TOOL_GROUP_OF.get(onlyTool.name),
		title: onlyTool.title,
		description: onlyTool.description,
		writes: TOOL_WRITES[onlyTool.name] || "never",
		params: Object.keys(onlyTool.inputSchema?.properties || {}),
		required: onlyTool.inputSchema?.required || []
	} : null;
	return {
		total: TOOLS.length,
		groupCount: TOOL_GROUPS.length,
		groups,
		recipes,
		detail,
		legend: {
			writes: "会改写图片文件、记录项目版本",
			view: "只改视图状态、可 undo"
		}
	};
}
function describeText(cat) {
	if (cat.detail) {
		const d = cat.detail;
		const g = TOOL_GROUPS.find((x) => x.id === d.group);
		return [
			`${d.name} —— ${d.title}`,
			`场景：${g?.title || d.group}（${g?.goal || ""}）`,
			`写盘：${writeDetail(d.name)}`,
			`说明：${d.description}`,
			`参数：${d.params.length ? d.params.join(", ") : "无"}`,
			`必填：${d.required.length ? d.required.join(", ") : "无"}`
		].join("\n");
	}
	const lines = [`SeedreamKit 位图工作台 · ${cat.total} 个工具 / ${cat.groupCount} 个场景（tools/list 也按此顺序输出）`];
	for (const g of cat.groups) {
		lines.push("");
		lines.push(`【${g.title}】${g.goal}`);
		lines.push(`何时用：${g.when}`);
		for (const t of g.tools) lines.push(`· ${t.name} —— ${t.title}｜${t.readOnly ? "只读" : WRITE_LABEL[t.writes]}${t.visibleToModel ? "" : "｜仅界面"}`);
	}
	if (cat.recipes.length) {
		lines.push("");
		lines.push("常见任务（照这个顺序调）：");
		cat.recipes.forEach((r, i) => {
			lines.push(`${i + 1}. ${r.name} —— ${r.when}`);
			for (const s of r.steps) lines.push(`   → ${s}`);
			lines.push(`   注意：${r.note}`);
		});
	}
	lines.push("");
	lines.push("写盘提醒：编辑会写入项目库，导入和新建会创建独立项目。");
	lines.push("压平提醒：确认用户同意后才合并。历史版本可以恢复分层。");
	return lines.join("\n");
}
var upload = null;
async function receiveProject(args) {
	const { uploadId, offset, data, last } = args;
	if (typeof uploadId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(uploadId) || typeof data !== "string" || !data.length || data.length > 131072 || typeof last !== "boolean") throw new Error("项目数据分块无效");
	if (offset === 0) {
		if (upload) clearTimeout(upload.timer);
		upload = {
			id: uploadId,
			hash: args.sessionHash || resolveSessionHash(),
			scope: args.sessionHash,
			parts: [],
			size: 0,
			bytes: 0
		};
	}
	const u = upload;
	if (!u || u.id !== uploadId || u.scope !== args.sessionHash || offset !== u.size) throw new Error("项目传输中断，请重新选择文件");
	clearTimeout(u.timer);
	u.bytes += Buffer.byteLength(data);
	if (u.bytes > 0x8000000) {
		upload = null;
		throw new Error("项目文件超过 128 MB");
	}
	u.parts.push(data);
	u.size += data.length;
	if (!last) {
		u.timer = setTimeout(() => {
			if (upload === u) upload = null;
		}, 6e4);
		u.timer.unref();
		return okResult("继续上传", { next: u.size });
	}
	upload = null;
	let file;
	try {
		file = JSON.parse(u.parts.join(""));
	} catch {
		throw new Error("项目 JSON 损坏");
	}
	const result = await importPortableProject(u.hash, file);
	bumpRevision(result.hash);
	return okResult("已恢复项目", {
		sessionHash: result.hash,
		documentId: result.docId,
		projectId: result.projectId
	});
}
var editLabels = {
	set_layer_visibility: "显示与隐藏",
	set_layer_properties: "图层属性",
	set_layer_offset: "移动图层",
	set_layer_transform: "变换",
	set_layer_blend: "混合模式",
	set_layer_adjustments: "调整影调",
	reset_layer_effects: "重置效果",
	move_layer: "重排图层",
	set_bitmap_selection: "编辑选区",
	add_layer: "新增图层",
	delete_layer: "删除图层",
	rename_layer: "重命名图层",
	write_layer_pixels: "位图落笔",
	write_layer_svg: "矢量落笔",
	undo_layer_paint: "回退笔触",
	add_vector_element: "添加元素",
	update_vector_element: "编辑元素",
	move_vector_element: "移动元素",
	delete_vector_element: "删除元素",
	delete_vector_elements: "批量删除元素",
	transform_vector_elements: "变形图形",
	boolean_vector_elements: "图形布尔运算",
	rasterize_layer: "栅格化",
	replace_layer_image: "替换素材",
	resize_canvas: "调整画布",
	crop_canvas: "裁剪画布",
	merge_layers_to_single: "合并图层",
	layer_effects: "非破坏效果"
};
var edits = Promise.resolve();
var loadedFolder = null;
var loadedRevision = null;
var folderQueue = Promise.resolve();
function folderInfo(w) {
	return {
		originalsDirectory: w ? path.join(w.directory, "原始图") : null,
		workingDirectory: w?.directory ?? null,
		projectFile: w?.projectFile ?? null,
		workspaceMode: w ? "folder" : w === null ? "legacy" : "choose",
		requiresFolder: w === void 0
	};
}
function chooseState(error) {
	return okResult(error || "SeedreamKit 工作台已打开，当前未绑定项目目录", {
		...folderInfo(void 0),
		folderError: error,
		sessionHash: null,
		documents: [],
		layers: [],
		sessions: [],
		pixelsLoaded: false,
		activeDocumentId: null,
		revision: 0
	});
}
function invokeTool(name, args) {
	if (name === "pick_bitmap_folder") return chooseFolder().then((directory) => okResult("目录选择完成", { directory }));
	if (name === "pick_export_path") return chooseSaveFile(args).then((filePath) => okResult("保存位置选择完成", { filePath }));
	const run = async () => {
		const manager = name === "bitmap_workspace";
		const entry = ["open_bitmap_workbench", "get_bitmap_state"].includes(name);
		let w;
		if (manager && args.action === "create") w = createFolderProject(args.directory);
		else if (manager && args.action === "open") w = openFolder(args.directory);
		else if (manager && args.action === "legacy") w = null;
		else try {
			w = currentFolder();
		} catch (e) {
			if (entry || manager) return chooseState(e.message);
			throw e;
		}
		if (manager && ![
			"current",
			"create",
			"open",
			"legacy"
		].includes(args.action)) throw Error("未知的目录操作");
		if (manager && args.action === "current") return okResult(w?.directory || "尚未绑定本地目录", {
			...folderInfo(w),
			sessionHash: w?.id ?? null
		});
		if (w === void 0 && name !== "describe_bitmap_tools") {
			if (entry) return chooseState();
			throw Error("请先选择项目文件夹，再执行操作");
		}
		return inWorkspace(w, async () => {
			if (w && (loadedFolder !== w.directory || loadedRevision !== w.meta.revision || manager)) {
				resetFolderState(w.id);
				forgetFolderBindings(w.id);
				ensureProjects(w.id);
				loadFolderView(w);
				loadedFolder = w.directory;
				loadedRevision = w.meta.revision;
				bumpRevision(w.id);
			}
			if (!w) loadedFolder = null;
			if (manager) {
				const hash = resolveSessionHash();
				if (w?.created) {
					manageProject(hash, {
						action: "create",
						name: (path.basename(w.directory) || "未命名").slice(0, 80),
						width: 1920,
						height: 1080
					});
					ensureProjects(hash);
					saveFolderView(w);
					loadedRevision = w.meta.revision;
				}
				const state = stateFor(hash);
				bindWorkspace(w);
				bumpRevision(hash);
				upload = null;
				return okResult(w ? "工作目录 " + w.directory : "已打开旧会话", {
					...state,
					...folderInfo(w),
					created: !!w?.created,
					revision: revisionFor(hash)
				});
			}
			if (w && name === "select_bitmap_session") throw Error("请先切换到旧会话模式");
			if (name === "delete_bitmap_session") {
				if (w || args.confirm !== true) throw Error("请在会话项目列表中确认删除");
				deleteSession(args.sessionHash, args.stamp);
				forgetFolderBindings(args.sessionHash);
				bumpRevision(args.sessionHash);
				if (upload?.hash === args.sessionHash) upload = null;
				return okResult("已删除会话目录", {
					...stateFor(),
					...folderInfo(w)
				});
			}
			const r = await runBoundTool(name, args);
			if (w && (editLabels[name] || [
				"select_bitmap_document",
				"set_bitmap_view",
				"manage_bitmap_project",
				"undo_bitmap_edit",
				"redo_bitmap_edit",
				"close_bitmap_document",
				"import_bitmap_images",
				"generate_bitmap",
				"register_generated_images",
				"save_bitmap_documents"
			].includes(name) || name === "project_versions" && args.action !== "list" && args.action !== "history" || name === "import_project_chunk" && args.last)) {
				saveFolderView(w);
				loadedRevision = w.meta.revision;
			}
			if (r?.structuredContent) {
				r.structuredContent = {
					sessionHash: resolveSessionHash(args.sessionHash),
					...r.structuredContent,
					...folderInfo(w)
				};
				if (w && entry) r.content[0].text += " · 工作目录 " + w.directory;
			}
			return r;
		});
	};
	if (name === "wait_for_change") return run();
	const job = folderQueue.then(run);
	folderQueue = job.catch(() => {});
	return job;
}
function runBoundTool(name, args) {
	if ([
		"save_export_image",
		"read_bitmap_chunk",
		"wait_for_change",
		"describe_bitmap_tools",
		"get_bitmap_image",
		"list_bitmap_sessions"
	].includes(name)) return executeTool(name, args);
	const run = async () => {
		const h = resolveSessionHash(args.sessionHash);
		if (h && name !== "set_bitmap_view" && name !== "import_project_chunk" && !(name === "project_versions" && ["open", "list"].includes(args.action))) ensureProjects(h);
		const label = name === "transform_vector_elements" && ["group", "ungroup"].includes(args.operation) ? args.operation === "group" ? "SVG 打组" : "SVG 取消编组" : editLabels[name] || (name === "manage_bitmap_project" && args.action === "rename" ? "项目改名" : ["generate_bitmap", "register_generated_images"].includes(name) && args.replaceIndex != null ? "AI 重绘" : null);
		if (label && Number.isInteger(args.index) && [
			"write_layer_pixels",
			"replace_layer_image",
			"set_layer_offset",
			"set_layer_transform",
			"set_layer_blend",
			"set_layer_adjustments",
			"reset_layer_effects"
		].includes(name)) {
			if (readDocumentModel(h).layers.find((l) => l.index === args.index)?.effects?.stackAdjustment) throw Error("请选择内容图层。调整图层可单独编辑蒙版和调色参数");
		}
		const before = label ? startEdit(h, args) : null;
		if (name === "crop_canvas" || name === "resize_canvas" && args.syncLayers) {
			const state = readDocumentModel(h), doc = state.documents.find((d) => d.id === (args.documentId || state.activeDocumentId));
			if (state.layers.some((l) => doc?.layerIndexes.includes(l.index) && l.effects?.original)) throw Error("该项目含智能对象，请先解除保护或仅调整画布尺寸");
		}
		if (label && [
			"write_layer_pixels",
			"write_layer_svg",
			"add_vector_element",
			"update_vector_element",
			"move_vector_element",
			"delete_vector_element",
			"delete_vector_elements",
			"transform_vector_elements",
			"boolean_vector_elements",
			"rasterize_layer"
		].includes(name)) {
			if (readDocumentModel(h).layers.find((l) => l.index === args.index)?.effects?.original) throw Error("请先解除智能对象保护，或使用替换内容");
		}
		const r = await executeTool(name, args);
		const sc = r?.structuredContent;
		const target = sc?.sessionHash || h || resolveSessionHash();
		if (label) {
			finishEdit(target, before, label);
			if (sc && !sc.documents && target) sc.history = history(target, stateFor(target).activeDocument);
		} else if ([
			"generate_bitmap",
			"register_generated_images",
			"manage_bitmap_project",
			"import_bitmap_images",
			"select_bitmap_session",
			"close_bitmap_document"
		].includes(name) || name === "import_project_chunk" && args.last) ensureProjects(target);
		if (sc?.documents && sc.activeDocument) sc.history = history(target, sc.activeDocument);
		if (sc && (name === "undo_bitmap_edit" || name === "redo_bitmap_edit" || name === "project_versions")) sc.revisionApplied = !!sc.documents;
		return r;
	};
	const job = edits.then(run);
	edits = job.catch(() => {});
	return job;
}
async function executeTool(name, args) {
	switch (name) {
		case "open_bitmap_workbench": {
			const s = stateFor();
			return okResult(`SeedreamKit 位图工作台：${s.layers.length} 个图层（${s.mode === "stack" ? "叠加" : "浏览"}模式）`, s);
		}
		case "get_bitmap_state": {
			const s = stateFor(args.sessionHash);
			return okResult(`当前会话 ${s.sessionHash || "无"}，${s.layers.length} 个图层`, s);
		}
		case "import_project_chunk": return receiveProject(args);
		case "read_bitmap_chunk": return okResult("图层分块", bitmapChunk(args));
		case "list_bitmap_pages": {
			const h = resolveSessionHash(args.sessionHash);
			const snap = readSessionState(h, getView(h), { inline: false });
			const dir = snap.directory || null;
			const pageOf = /* @__PURE__ */ new Map();
			for (const d of snap.documents) for (const i of d.layerIndexes) pageOf.set(i, d);
			const layers = snap.layers.map((l) => ({
				index: l.index,
				name: l.name,
				fileName: l.fileName,
				path: dir ? `${dir}/${l.fileName}` : null,
				width: l.width,
				height: l.height,
				offsetX: l.offsetX,
				offsetY: l.offsetY,
				rotation: l.rotation || 0,
				scaleX: l.scaleX ?? 1,
				scaleY: l.scaleY ?? 1,
				blend: l.blend || "normal",
				adjustments: l.adjustments || null,
				visible: l.visible,
				locked: l.locked,
				opacity: l.opacity,
				documentId: pageOf.get(l.index)?.id || null
			}));
			const pages = snap.documents.map((d) => ({
				id: d.id,
				projectId: d.projectId,
				tabLabel: d.tabLabel,
				name: d.name,
				kind: d.kind,
				groupKind: d.groupKind,
				layerCount: d.layerCount,
				layerIndexes: d.layerIndexes,
				width: d.width,
				height: d.height,
				active: d.id === snap.activeDocumentId
			}));
			if (!pages.length) return okResult("当前会话没有图片", {
				sessionHash: h,
				directory: dir,
				activeProjectId: snap.activeProjectId,
				archivedDocuments: snap.archivedDocuments || [],
				pages,
				layers
			});
			return okResult(`当前会话 ${pages.length} 个标签页、${layers.length} 个图层：\n${pages.map((p) => `${p.tabLabel}「${p.name}」${p.kind === "stack" ? `分层图 ${p.layerCount} 层` : "单图"} ${p.width || "?"}×${p.height || "?"}（documentId=${p.id}${p.active ? "，当前" : ""}）`).join("\n")}`, {
				sessionHash: h,
				directory: dir,
				activeProjectId: snap.activeProjectId,
				archivedDocuments: snap.archivedDocuments || [],
				pages,
				layers,
				totalLayers: layers.length
			});
		}
		case "get_bitmap_image": {
			const r = await getImageRefs(resolveSessionHash(args.sessionHash), {
				documentId: args.documentId,
				mode: args.mode,
				layerIndex: args.layerIndex,
				inline: args.inline !== false
			});
			const strip = (o) => {
				if (!o) return o;
				const { base64, ...rest } = o;
				return rest;
			};
			const lines = [`标签页 ${r.tabLabel || ""}「${r.pageName}」${r.pageKind === "stack" ? `分层图 ${r.pageLayerCount} 层` : "单图"} ${r.canvas.width || "?"}×${r.canvas.height || "?"}，mode=${r.mode}。`];
			for (const img of r.images) lines.push(`- 图层 index=${img.layerIndex}「${img.name}」${img.width || "?"}×${img.height || "?"}，画布内偏移 (${img.offsetX}, ${img.offsetY})，文件 ${img.path}`);
			if (r.merged) lines.push(`- 合并参考单图 ${r.merged.width}×${r.merged.height}（${r.merged.from} 层合成，未注册）：${r.merged.path}`);
			lines.push(r.note);
			const content = [{
				type: "text",
				text: lines.join("\n")
			}];
			for (const img of r.images) if (img.base64) content.push({
				type: "image",
				data: img.base64,
				mimeType: img.mime || "image/png"
			});
			if (r.merged?.base64) content.push({
				type: "image",
				data: r.merged.base64,
				mimeType: "image/png"
			});
			return {
				content,
				structuredContent: {
					...r,
					images: r.images.map(strip),
					merged: strip(r.merged)
				}
			};
		}
		case "replace_layer_image": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await replaceLayerImage(h, {
				index: args.index,
				sourcePath: args.sourcePath,
				dataUrl: args.dataUrl
			});
			bumpRevision(h);
			return okResult(`已用新图替换图层 index=${r.index}（${r.width}×${r.height}，${r.fileName}），图层数仍为 ${r.layerCount}`, {
				...stateFor(h),
				replaced: r
			});
		}
		case "add_layer": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await addLayer(h, {
				documentId: args.documentId,
				name: args.name,
				width: args.width,
				height: args.height,
				fillColor: args.fillColor,
				source: args.source,
				sourcePath: args.sourcePath,
				dataUrl: args.dataUrl,
				fromIndex: args.fromIndex,
				mode: args.mode
			});
			bumpRevision(h);
			return okResult(`${r.duplicated ? "已复制图层" : "已新建图层"}「${r.name}」（index=${r.index}，${r.width}×${r.height}，${r.format === "svg" ? "矢量 SVG" : "位图 PNG"}）` + (r.converted ? `；标签页已升级为分层图 ${r.documentId}` : "") + (r.draft ? "；内容在内存里（标签页显示 *），Ctrl+S / save_bitmap_documents 才落盘" : "") + `；当前 ${r.layerCount} 层`, {
				...stateFor(h),
				addedLayer: r
			});
		}
		case "rename_layer": {
			const h = resolveSessionHash(args.sessionHash);
			const result = renameLayer(h, args.index, args.name, args.documentId);
			bumpRevision(h);
			return okResult("图层已重命名", result);
		}
		case "delete_layer": {
			const h = resolveSessionHash(args.sessionHash);
			const r = deleteLayer(h, args.index);
			bumpRevision(h);
			return okResult(`已删除图层 index=${r.index}（${r.name}）；PNG 保留在会话目录，该标签页剩 ${r.layerCount} 层`, {
				...stateFor(h),
				deletedLayer: r
			});
		}
		case "write_layer_pixels": {
			const r = writeLayerPixels(resolveSessionHash(args.sessionHash), args.index, args.dataUrl, args.brushBase);
			return okResult(`已写入图层 index=${r.index}（${r.width}×${r.height}，${Math.round(r.bytes / 1024)}KB），笔触栈深 ${r.depth}`, { painted: r });
		}
		case "undo_layer_paint": {
			const r = undoLayerPaint(resolveSessionHash(args.sessionHash));
			return okResult(r.restored ? `已回退图层 index=${r.index} 的上一笔（${r.kind === "svg" ? "SVG 内容" : "像素"}，剩余栈深 ${r.depth}）` : "没有可回退的笔触", { paintUndo: r });
		}
		case "write_layer_svg": {
			const r = writeLayerSvg(resolveSessionHash(args.sessionHash), args.index, args.svg);
			return okResult(`已更新图层 index=${r.index} 的矢量内容（${r.width}×${r.height}，${Math.round(r.bytes / 1024)}KB，内存草稿 · 标签页显示 *）；要落盘请 save_bitmap_documents（Ctrl+S）`, { svgPainted: r });
		}
		case "list_vector_elements": {
			const r = listVectorElements(resolveSessionHash(args.sessionHash), args.index);
			return okResult(`图层 index=${r.index}（${r.width}×${r.height}）有 ${r.elementCount} 个图形元素` + (r.elementCount ? `：${r.elements.map((e) => `${e.elementId} ${e.type}`).join("、")}` : "") + (r.note ? `。${r.note}` : ""), { vectorElements: r });
		}
		case "add_vector_element": {
			const h = resolveSessionHash(args.sessionHash);
			const r = addVectorElement(h, args.index, args.element);
			bumpRevision(h);
			const a = r.added;
			return okResult(`已在图层 index=${r.index} 加了 ${a.type} 元素 ${a.elementId}（草稿 · 标签页显示 *；Ctrl+S 存成 .svg）`, { vectorEdit: {
				...r,
				action: "add"
			} });
		}
		case "update_vector_element": {
			const h = resolveSessionHash(args.sessionHash);
			const patch = {};
			for (const k of [
				"fill",
				"grad",
				"stroke",
				"strokeWidth",
				"opacity",
				"x",
				"y",
				"width",
				"height",
				"cx",
				"cy",
				"rx",
				"ry",
				"x1",
				"y1",
				"x2",
				"y2",
				"r",
				"from",
				"to",
				"kind",
				"points",
				"holes",
				"rotation"
			]) if (args[k] !== void 0 && args[k] !== null) patch[k] = args[k];
			const r = updateVectorElement(h, args.index, args.elementId, patch);
			bumpRevision(h);
			return okResult(`已修改元素 ${r.updated.elementId}（${r.updated.type}）：改了 ${Object.keys(patch).join("、")}（草稿 · 标签页显示 *；Ctrl+S 落盘，undo_layer_paint 可回退）`, { vectorEdit: {
				...r,
				action: "update"
			} });
		}
		case "move_vector_element": {
			const h = resolveSessionHash(args.sessionHash);
			const r = moveVectorElement(h, args.index, args.elementId, args.dx, args.dy);
			bumpRevision(h);
			const m = r.moved;
			return okResult(`已移动元素 ${m.elementId}（${m.type}）：位移累计 (${m.moved?.dx ?? 0}, ${m.moved?.dy ?? 0})，现在位置 x=${m.bbox?.x ?? "?"} y=${m.bbox?.y ?? "?"}（草稿 · Ctrl+S 落盘）`, { vectorEdit: {
				...r,
				action: "move"
			} });
		}
		case "delete_vector_element": {
			const h = resolveSessionHash(args.sessionHash);
			const r = deleteVectorElement(h, args.index, args.elementId);
			bumpRevision(h);
			return okResult(`已删除元素 ${r.removed.elementId}（${r.removed.type}），该层还剩 ${r.elementCount} 个元素（草稿 · Ctrl+S 落盘，undo_layer_paint 可回退）`, { vectorEdit: {
				...r,
				action: "delete"
			} });
		}
		case "delete_vector_elements": {
			const h = resolveSessionHash(args.sessionHash);
			const r = deleteVectorElements(h, args.index, args.elementIds);
			bumpRevision(h);
			return okResult(`已删除 ${r.removed.length} 个图形，该层还剩 ${r.elementCount} 个（草稿 · Ctrl+S 落盘）`, { vectorEdit: {
				...r,
				action: "delete-many"
			} });
		}
		case "transform_vector_elements": {
			const h = resolveSessionHash(args.sessionHash);
			const r = transformVectorElements(h, args.index, args);
			bumpRevision(h);
			if (r.operation) return okResult((r.operation === "group" ? "已打组" : "已取消编组") + " · " + r.elementIds.length + " 个元素", { vectorEdit: {
				...r,
				action: r.operation
			} });
			return okResult(`已变形 ${r.transformed.length} 个图形（草稿 · Ctrl+S 落盘）`, { vectorEdit: {
				...r,
				action: "transform"
			} });
		}
		case "boolean_vector_elements": {
			const h = resolveSessionHash(args.sessionHash);
			const r = booleanVectorElements(h, args.index, args.elementIds, args.operation);
			bumpRevision(h);
			return okResult(`布尔 ${args.operation}：${r.removedIds.length} 个图形 → ${r.added.length} 个多边形（草稿 · Ctrl+S 落盘）`, { vectorEdit: {
				...r,
				action: "boolean"
			} });
		}
		case "save_export_image": {
			const saved = saveExportImage(args.fileName, args.dataUrl, args);
			if (!saved.saved) return okResult("正在接收图片", saved);
			return okResult(`已保存到 ${saved.filePath}（${Math.round(saved.bytes / 1024)} KB）`, saved);
		}
		case "save_bitmap_documents": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await saveDocuments(h, { documentId: args.documentId });
			bumpRevision(h);
			return okResult(r.total ? `已保存 ${r.total} 个矢量图层到磁盘：${r.saved.map((s) => `${s.fileName}（${Math.round(s.bytes / 1024)}KB）`).join("、")}；* 已清除` : "没有未保存的矢量图层（位图图层是即时落盘的）", {
				...stateFor(h),
				saved: r
			});
		}
		case "rasterize_layer": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await rasterizeLayer(h, args.index);
			bumpRevision(h);
			return okResult(`图层 index=${r.index} 已转成位图（${r.width}×${r.height}，${r.fileName}）；原始图已保存到 ${r.originalPath}，SVG 源文件 ${r.sourcePath}`, {
				...stateFor(h),
				rasterized: r
			});
		}
		case "list_bitmap_sessions": {
			const list = listSessions();
			return okResult(`${list.sessions.length} 个会话`, {
				sessions: list.sessions,
				current: list.current
			});
		}
		case "set_layer_visibility": {
			const h = resolveSessionHash(args.sessionHash);
			mutateView(h, (v) => {
				const i = Number(args.index);
				v.hidden = v.hidden.filter((n) => n !== i);
				if (!args.visible) v.hidden.push(i);
			});
			bumpRevision(h);
			return okResult("图层可见性已更新", stateFor(h));
		}
		case "set_layer_properties": {
			const h = resolveSessionHash(args.sessionHash);
			mutateView(h, (v) => {
				const i = Number(args.index);
				if (typeof args.locked === "boolean") {
					v.locked = v.locked.filter((n) => n !== i);
					if (args.locked) v.locked.push(i);
				}
				if (typeof args.opacity === "number") {
					if (!v.opacity || typeof v.opacity !== "object") v.opacity = {};
					v.opacity[i] = Math.max(0, Math.min(1, args.opacity));
				}
			});
			bumpRevision(h);
			return okResult("图层属性已更新", stateFor(h));
		}
		case "set_layer_offset": {
			const h = resolveSessionHash(args.sessionHash);
			if (![
				args.index,
				args.x,
				args.y
			].every((n) => typeof n === "number" && Number.isFinite(n))) throw new RpcError(-32602, "index/x/y 必须是有限数字");
			mutateView(h, (v) => {
				if (!v.offsets || typeof v.offsets !== "object") v.offsets = {};
				v.offsets[args.index] = {
					x: args.x,
					y: args.y
				};
			});
			bumpRevision(h);
			return okResult("图层位置已更新", stateFor(h));
		}
		case "set_layer_transform": {
			const h = resolveSessionHash(args.sessionHash);
			const i = Number(args.index);
			if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
			const layer = readSessionState(h, getView(h), { inline: false }).layers.find((l) => l.index === i);
			if (!layer) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
			const finite = (v) => typeof v === "number" && Number.isFinite(v);
			mutateView(h, (v) => {
				if (!v.transforms || typeof v.transforms !== "object") v.transforms = {};
				if (!v.offsets || typeof v.offsets !== "object") v.offsets = {};
				if (args.reset === true) {
					delete v.transforms[i];
					v.offsets[i] = {
						x: 0,
						y: 0
					};
					return;
				}
				const cur = {
					rotation: layer.rotation || 0,
					scaleX: layer.scaleX || 1,
					scaleY: layer.scaleY || 1,
					...v.transforms[i] || {}
				};
				if (finite(args.rotation)) cur.rotation = Math.max(-3600, Math.min(3600, args.rotation));
				if (finite(args.scaleX)) cur.scaleX = Math.max(.01, Math.min(20, args.scaleX));
				if (finite(args.scaleY)) cur.scaleY = Math.max(.01, Math.min(20, args.scaleY));
				v.transforms[i] = cur;
				const pos = v.offsets[i] || {
					x: layer.offsetX || 0,
					y: layer.offsetY || 0
				};
				v.offsets[i] = {
					x: finite(args.x) ? args.x : pos.x,
					y: finite(args.y) ? args.y : pos.y
				};
			});
			bumpRevision(h);
			const st = stateFor(h);
			const now = st.layers.find((l) => l.index === i);
			return okResult(`图层「${now.name}」位置 (${now.offsetX}, ${now.offsetY})，旋转 ${Math.round(now.rotation)}°，缩放 ${now.scaleX}×${now.scaleY}`, st);
		}
		case "set_layer_blend": {
			const h = resolveSessionHash(args.sessionHash);
			const i = Number(args.index);
			if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
			if (!BLEND_MODES.includes(args.mode)) throw new RpcError(-32602, `mode 必须是 ${BLEND_MODES.join(" / ")}`);
			if (!readSessionState(h, getView(h), { inline: false }).layers.some((l) => l.index === i)) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
			mutateView(h, (v) => {
				if (!v.blends || typeof v.blends !== "object") v.blends = {};
				if (args.mode === "normal") delete v.blends[i];
				else v.blends[i] = args.mode;
			});
			bumpRevision(h);
			return okResult(`图层 index=${i} 混合模式：${args.mode}`, stateFor(h));
		}
		case "set_layer_adjustments": {
			const h = resolveSessionHash(args.sessionHash);
			const i = Number(args.index);
			if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
			const layer = readSessionState(h, getView(h), { inline: false }).layers.find((l) => l.index === i);
			if (!layer) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
			let patch;
			try {
				patch = normalizeAdjustments(args.adjustments ?? null);
			} catch (e) {
				throw new RpcError(-32602, e.message);
			}
			const next = patch === null ? null : normalizeAdjustments({
				...layer.adjustments || {},
				...patch
			});
			mutateView(h, (v) => {
				if (!v.adjustments || typeof v.adjustments !== "object") v.adjustments = {};
				if (next) v.adjustments[i] = next;
				else delete v.adjustments[i];
			});
			bumpRevision(h);
			const keys = next ? Object.keys(next) : [];
			return okResult(keys.length ? `图层「${layer.name}」影调已更新：${keys.join("、")}` : `图层「${layer.name}」影调已清除`, stateFor(h));
		}
		case "reset_layer_effects": {
			const h = resolveSessionHash(args.sessionHash);
			const i = Number(args.index);
			if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
			mutateView(h, (v) => {
				if (v.adjustments) delete v.adjustments[i];
				if (v.blends) delete v.blends[i];
				if (v.transforms) delete v.transforms[i];
			});
			bumpRevision(h);
			return okResult(`图层 index=${i} 的效果与变换已重置`, stateFor(h));
		}
		case "move_layer": {
			const h = resolveSessionHash(args.sessionHash);
			const snap = readDocumentModel(h);
			const doc = snap.documents.find((d) => d.layerIndexes.includes(args.index));
			if (!doc) throw new RpcError(-32602, "图层不存在或已归档");
			const chain = [...doc.layerIndexes];
			const pos = chain.indexOf(args.index);
			const target = args.targetIndex == null ? pos + (args.direction === "up" ? 1 : -1) : chain.indexOf(args.targetIndex);
			if (args.targetIndex != null && target < 0) throw new RpcError(-32602, "目标必须在同一标签页");
			if (target < 0 || target >= chain.length || target === pos) return okResult("图层已在目标位置", stateFor(h));
			chain.splice(pos, 1);
			chain.splice(target, 0, args.index);
			mutateView(h, (v) => {
				if (doc.width && doc.height) v.canvasSizes[doc.id] = {
					width: doc.width,
					height: doc.height
				};
				v.order = snap.documents.flatMap((d) => d === doc ? chain : d.layerIndexes);
				v.selected = args.index;
			});
			bumpRevision(h);
			return okResult("图层顺序已更新", stateFor(h));
		}
		case "set_bitmap_view": {
			const h = resolveSessionHash(args.sessionHash);
			if (args.zoom !== void 0 && !(Number.isFinite(args.zoom) && args.zoom > 0)) throw new RpcError(-32602, "缩放必须大于零");
			if (args.documentId && args.documentId !== readDocumentModel(h).activeDocumentId) return okResult("已忽略旧标签页的视图更新");
			mutateView(h, (v) => {
				if (typeof args.panX === "number") v.view.panX = args.panX;
				if (typeof args.panY === "number") v.view.panY = args.panY;
				if (typeof args.zoom === "number") v.view.zoom = args.zoom;
				if (args.selected !== void 0) v.selected = args.selected;
			});
			if (!args.quiet) bumpRevision(h);
			return okResult("视图状态已保存", { ok: true });
		}
		case "select_bitmap_session": {
			if (!validHash(args.sessionHash)) throw new RpcError(-32602, "无效的 sessionHash");
			const h = args.sessionHash.trim().toLowerCase();
			setWorkbenchSessionHash(h);
			return okResult("会话已切换（已同步到所有工作台进程）", stateFor(h));
		}
		case "manage_bitmap_project": {
			const h = manageProject(args.sessionHash, args);
			bumpRevision(h);
			return okResult("标签页项目已更新", stateFor(h));
		}
		case "select_bitmap_document": {
			const h = resolveSessionHash(args.sessionHash);
			const id = String(args.documentId || "");
			if (!readDocumentModel(h).documents.some((d) => d.id === id)) throw new RpcError(-32602, `未知标签页: ${id}`);
			focusProject(h, id);
			bumpRevision(h);
			return okResult("标签页已切换", stateFor(h));
		}
		case "set_bitmap_selection": {
			const h = resolveSessionHash(args.sessionHash);
			const region = args.region === null ? null : args.region && typeof args.region === "object" ? args.region : void 0;
			if (region === void 0) throw new RpcError(-32602, "无效的选区");
			if (region && ![
				"rect",
				"polygon",
				"freehand"
			].includes(region.type)) throw new RpcError(-32602, "无效的选区类型");
			const documentId = args.documentId || readDocumentModel(h).activeDocumentId;
			if (documentId !== readDocumentModel(h).activeDocumentId) throw Error("当前标签页已切换，未改变新标签页的选区");
			mutateView(h, (v) => {
				v.selection = region ? {
					documentId,
					region
				} : null;
			});
			bumpRevision(h);
			return okResult(region ? "选区已保存" : "选区已清除", stateFor(h));
		}
		case "layer_effects": {
			const h = resolveSessionHash(args.sessionHash);
			if (args.action === "addAdjustmentLayer") {
				const state = readDocumentModel(h);
				const doc = state.documents.find((d) => d.id === state.activeDocumentId);
				if (!doc?.layerIndexes.includes(args.index) || !args.values) throw Error("请选择当前项目图层并提供调整参数");
				await addLayer(h, {
					documentId: doc.id,
					above: args.index,
					stackAdjustment: args.values
				});
			} else editEffects(h, args);
			bumpRevision(h);
			return okResult("图层效果已更新", stateFor(h));
		}
		case "project_versions":
		case "undo_bitmap_edit":
		case "redo_bitmap_edit": {
			const h = resolveSessionHash(args.sessionHash);
			if (name === "project_versions") {
				if (args.action === "list") return okResult("项目库", { projects: libraryList() });
				if (args.action === "history") return okResult("版本记录", history(h, stateFor(h).activeDocument, true));
				if (![
					"open",
					"restore",
					"snapshot"
				].includes(args.action)) throw Error("未知的项目操作");
			}
			const target = revisionAction(h, name === "project_versions" ? args : { action: name === "undo_bitmap_edit" ? "undo" : "redo" });
			bumpRevision(target);
			return okResult("项目版本已更新", stateFor(target));
		}
		case "import_bitmap_images": {
			const h = resolveSessionHash(args.sessionHash);
			const hasDataUrls = Array.isArray(args.images) && args.images.length > 0;
			const hasPaths = Array.isArray(args.paths) && args.paths.length > 0;
			const wantsDownloads = args.fromDownloads === true || typeof args.fromDownloads === "number" && args.fromDownloads > 0;
			if (!hasDataUrls && !hasPaths && !wantsDownloads) throw new RpcError(-32602, "需要 images（data URL）、paths（本地路径）或 fromDownloads（下载目录）之一");
			let result = {
				hash: h,
				added: [],
				origins: [],
				warnings: [],
				downloadsDir: downloadsDirs()[0] || null
			};
			if (hasDataUrls) {
				const r = await importImages(h, args.images);
				result = {
					...result,
					...r,
					warnings: r.warnings
				};
			}
			if (hasPaths || wantsDownloads) {
				const limit = typeof args.fromDownloads === "number" ? args.fromDownloads : 12;
				const r = await importImagePaths(result.hash || h, {
					paths: args.paths,
					fromDownloads: wantsDownloads,
					limit
				});
				if (!r.added.length) throw new RpcError(-32602, `导入失败：${r.warnings.length ? r.warnings.join("；") : "没有可导入的图片"}${r.downloadsDir ? `（下载目录：${r.downloadsDir}）` : ""}`);
				result = {
					...result,
					...r,
					added: [...result.added, ...r.added],
					origins: [...result.origins || [], ...r.origins || []],
					warnings: [...result.warnings, ...r.warnings]
				};
			}
			bumpRevision(result.hash);
			const s = stateFor(result.hash);
			return okResult(`已导入 ${result.added.length} 张图片${result.warnings.length ? `；${result.warnings.join("；")}` : ""}`, {
				...s,
				imported: result.added,
				origins: result.origins || [],
				downloadsDir: result.downloadsDir || null,
				searchedDirs: result.searched || [],
				warnings: [...s.warnings || [], ...result.warnings]
			});
		}
		case "close_bitmap_document": {
			const h = resolveSessionHash(args.sessionHash);
			if (!args.restore && !args.deleteFiles && readDocumentModel(h).documents.find((d) => d.id === args.documentId)?.unsaved) await saveDocuments(h, { documentId: args.documentId });
			const r = closeDocument(h, args.documentId, {
				restore: args.restore === true,
				deleteFiles: args.deleteFiles === true
			});
			bumpRevision(h);
			const s = stateFor(h);
			return okResult(r.restored ? `已恢复标签页 ${r.documentId}（${r.restored} 张图片）` : `已关闭标签页 ${r.name || r.documentId}（${r.closed} 张图片${r.filesDeleted ? `，已删除 ${r.filesDeleted} 个文件` : "，PNG 保留可恢复"}）`, {
				...s,
				closedDocumentId: r.restored ? null : r.documentId,
				closed: r
			});
		}
		case "register_generated_images":
		case "generate_bitmap": {
			const h = resolveSessionHash(args.sessionHash);
			const r = name === "register_generated_images" ? await registerGeneratedImages(h, args) : await generateAndRegister(h, args);
			bumpRevision(h);
			const s = stateFor(h);
			return okResult(`${r.replaced ? `已生成并替换图层「${r.replaced.fileName}」（${r.replaced.bytes} 字节已落盘）` : `已生成 ${r.created.length} 张图片（${r.resultKind}），共 ${r.created.reduce((n, c) => n + c.bytes, 0)} 字节已落盘`}，已写入 images.json 并重建文档模型（${r.model.totalDocuments} 个标签页 / ${r.model.totalLayers} 层）。像素未随回执返回，前端按模型加载。`, {
				...s,
				generation: r,
				pixelsLoaded: false,
				loadWith: "get_bitmap_state"
			});
		}
		case "resize_canvas": {
			const h = resolveSessionHash(args.sessionHash);
			const id = String(args.documentId || "");
			if (!Number.isFinite(args.width) || !Number.isFinite(args.height) || args.width < 1 || args.height < 1) throw new RpcError(-32602, "width/height 必须是正数");
			const width = Math.round(args.width), height = Math.round(args.height);
			const r = await resizeCanvas(h, id, {
				width,
				height,
				syncLayers: args.syncLayers === true
			});
			bumpRevision(h);
			return okResult(r.syncLayers ? `画布调整为 ${width}×${height}，${r.scaledLayers} 个图层已等比同步` : `画布已调整为 ${width}×${height}（图层大小不变）`, {
				...stateFor(h),
				resize: r
			});
		}
		case "crop_canvas": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await cropCanvasLayers(h, String(args.documentId || ""), {
				x: Number(args.x),
				y: Number(args.y),
				width: Number(args.width),
				height: Number(args.height)
			});
			bumpRevision(h);
			return okResult(`画布与图层已裁剪到 ${r.width}×${r.height}（${r.cropped} 层）`, {
				...stateFor(h),
				crop: r
			});
		}
		case "merge_layers_to_single": {
			const h = resolveSessionHash(args.sessionHash);
			const r = await mergeLayersToSingle(h, String(args.documentId || ""), args.name);
			bumpRevision(h);
			const hiddenNote = r.hidden ? `，另有 ${r.hidden} 个隐藏图层被丢弃` : "";
			return okResult(`已压平 ${r.mergedFrom} 层为单图 ${r.fileName}（${r.width}×${r.height}）：原 ${r.archived} 个图层已归档${hiddenNote}，可从项目历史恢复。标签页 ${r.documentId || "（当前页）"} 现在只剩这一张位图；要接着改就基于它重画，或 add_layer 新开一层。`, {
				...stateFor(h),
				merged: r
			});
		}
		case "wait_for_change": return waitForChange(args.sessionHash, Number(args.sinceRevision) || 0, args.timeoutMs).then((r) => okResult(r.changed ? "状态已变化" : "无变化", r));
		case "describe_bitmap_tools": {
			const cat = describeCatalog(args);
			return okResult(describeText(cat), {
				...cat,
				sessionHash: resolveSessionHash()
			});
		}
		default: throw new RpcError(-32601, `未知工具: ${name}`);
	}
}
function buildHtml() {
	const { html, js: appJs, konva: konvaJs } = uiAssets();
	const js = appJs.replace(/<\/script/gi, "<\\/script");
	const konva = konvaJs.replace(/<\/script/gi, "<\\/script");
	if (!html.includes("/*__APP_JS__*/")) throw new Error("app.html 缺少 /*__APP_JS__*/ 占位符");
	if (!html.includes("/*__KONVA__*/")) throw new Error("app.html 缺少 /*__KONVA__*/ 占位符");
	return html.replace("/*__KONVA__*/", () => konva).replace("/*__APP_JS__*/", () => js);
}
function readResource(params) {
	if (params?.uri !== RESOURCE_URI) throw new RpcError(-32602, `Unknown resource: ${params?.uri}`);
	return { contents: [{
		uri: RESOURCE_URI,
		mimeType: MIME,
		text: buildHtml(),
		_meta: { "qoder/ui": {
			availableDisplayModes: ["fullscreen"],
			preferredDisplayMode: "fullscreen"
		} }
	}] };
}
function initializeResult(params) {
	const ext = (params?.capabilities?.extensions ?? params?.clientCapabilities?.extensions)?.["io.modelcontextprotocol/ui"];
	const mimeTypes = Array.isArray(ext?.mimeTypes) ? ext.mimeTypes : [];
	uiSupported = !!(mimeTypes.includes(MIME) || mimeTypes.length === 0);
	return {
		protocolVersion: params?.protocolVersion || PROTOCOL,
		capabilities: {
			tools: { listChanged: false },
			resources: { listChanged: false },
			extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MIME] } }
		},
		serverInfo: SERVER_INFO,
		instructions: "火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。内容审核拒绝不得换工具重试。工作台外部生图结果只用 register_generated_images 回写一次。项目库和历史由 project_versions 管理，非破坏编辑用 layer_effects。会话下每个标签页都是独立子项目，含一张图或多层图。先 list_bitmap_pages 核对当前项目，按 documentId 定位，不跨项目混用图层。用 manage_bitmap_project 新建、改名、排序。这是 SeedreamKit 位图工作台。工具按场景分 10 组（入口 / 打开·保存·切换 / 预览与取图 / 生图与回写 / 图层调整 / 图层结构 / 落笔 / 画布操作 / 撤销重做）。不确定该用哪个工具时，先调 describe_bitmap_tools 看场景索引与调用链。动手前先 list_bitmap_pages 看清标签页与图层（层上带 format:svg 的是矢量层、带 draft:true 的是还没落盘的内存草稿），取图用 get_bitmap_image（矢量层会自动栅格化成 PNG 再给你）。图层分两种格式：新建图层默认是 SVG 矢量层（add_layer 传 mode:vector），内容先进内存、标签页显示 *，save_bitmap_documents（Ctrl+S）才落成 .svg；模型生成结果为位图。矢量层可以精确到单个图形：先 list_vector_elements({index}) 拿 elementId 与 bbox，再用 update_vector_element（改填充/描边/几何）/ move_vector_element（dx,dy 平移）/ delete_vector_element 只改那一个元素，同层其他图形不受影响——不要为了改一个矩形去 write_layer_svg 整层重写；界面上按 A 切到对象选择箭头，点画布里的图形即可选中，拖动微移、Delete 删除，选中后提要求会自动把图层与 elementId 带给 Agent。同一层内的落笔：位图走 write_layer_pixels，矢量走 write_layer_svg；SVG 纯色填充可直接修改图形或添加底色矩形。像素区域填充、裁剪、同步缩放要求位图，先 rasterize_layer 转换。真正改写磁盘的只有 generate_bitmap / replace_layer_image / import_bitmap_images / merge_layers_to_single / crop_canvas / resize_canvas(syncLayers) / write_layer_pixels / save_bitmap_documents / rasterize_layer，其余是可撤销的视图状态或内存草稿（落笔可用 undo_layer_paint 回退）。模型返回的图片一律先落盘、再写 images.json 建文档模型、最后才加载到界面（generate_bitmap 回执只含结构与字节数，不含像素；要看图调 get_bitmap_image，要看界面调 get_bitmap_state）。绘画与排版在界面里完成：文字工具（T）支持字体库、字号、字重、斜体、下划线、删除线、对齐、字距、行高、描边、阴影、不透明度、旋转。"
	};
}
var uiSupported = false;
function handleRpc(msg) {
	if (!msg || msg.jsonrpc !== "2.0") return rpcError(msg?.id ?? null, -32600, "Invalid Request");
	const { id, method } = msg;
	const isNotification = id === void 0 || id === null;
	const params = msg.params && typeof msg.params === "object" ? msg.params : {};
	try {
		let result;
		switch (method) {
			case "initialize":
				result = initializeResult(params);
				break;
			case "notifications/initialized":
			case "notifications/cancelled":
			case "notifications/progress": return null;
			case "ping":
				result = {};
				break;
			case "tools/list": {
				const list = orderedTools();
				result = { tools: uiSupported ? list : list.filter((t) => (t._meta?.ui?.visibility || []).includes("model")) };
				break;
			}
			case "tools/call": {
				const args = params?.arguments || {};
				if (args.sessionHash !== void 0 && !validHash(args.sessionHash)) throw new RpcError(-32602, "无效的 sessionHash");
				result = invokeTool(params?.name, args);
				break;
			}
			case "resources/list":
				result = { resources: [{
					uri: RESOURCE_URI,
					name: "SeedreamKit 位图工作台",
					mimeType: MIME,
					description: "图片浏览与 PNG 分图叠加显示"
				}] };
				break;
			case "resources/read":
				result = readResource(params);
				break;
			default:
				if (isNotification) return null;
				return rpcError(id, -32601, `Method not found: ${method}`);
		}
		const finish = (r) => isNotification ? null : {
			jsonrpc: "2.0",
			id,
			result: r
		};
		if (result && typeof result.then === "function") return result.then(finish, (e) => {
			if (e?.fallback) return finish({
				isError: true,
				content: [{
					type: "text",
					text: e.fallback.message
				}],
				structuredContent: {
					success: false,
					error: e.fallback
				}
			});
			process.stderr.write(`[SeedreamKit] ${method} failed: ${e?.stack || e?.message}\n`);
			return isNotification ? null : rpcError(id, e?.code || -32603, e?.message || "Internal error");
		});
		return finish(result);
	} catch (e) {
		process.stderr.write(`[SeedreamKit] ${method} failed: ${e.stack || e.message}\n`);
		return isNotification ? null : rpcError(id, e.code || -32603, e.message || "Internal error");
	}
}
function rpcError(id, code, message) {
	return {
		jsonrpc: "2.0",
		id,
		error: {
			code,
			message
		}
	};
}
/** 启动 stdio 传输。 */
function startStdio() {
	const rl = readline.createInterface({
		input: process.stdin,
		crlfDelay: 1e400
	});
	rl.on("line", (line) => {
		if (!line.trim()) return;
		let msg;
		try {
			msg = JSON.parse(line);
		} catch (e) {
			process.stderr.write(`[SeedreamKit] bad JSON: ${e.message}\n`);
			return;
		}
		const write = (r) => {
			if (r) process.stdout.write(`${JSON.stringify(r)}\n`);
		};
		const res = handleRpc(msg);
		if (res && typeof res.then === "function") res.then(write);
		else write(res);
	});
	rl.on("close", () => {
		for (const list of waiters.values()) for (const w of list) clearTimeout(w.timer);
		waiters.clear();
		process.exit(0);
	});
	process.stderr.write(`[SeedreamKit] stdio ready; root=${seedreamRoot()}\n`);
}
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) startStdio();
export { TOOLS, handleRpc, startStdio };
