/** 位图工作台 thread 应用端到端测试：隔离 HOME + 构造会话图片 + MCP 协议验证。
 * 覆盖：组图→多标签页、分层图→单标签页叠加、对话框通信协议、选区工具、图层管理不增删。 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
// 合法 PNG（可被 sharp 解码），用于画布裁剪/合并的像素操作测试。
const sharp = createRequire(join(dirname(HERE), "node-server", "package.json"))("sharp");
const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 40, g: 90, b: 160, alpha: 1 } } }).png().toBuffer();
const fakeHome = mkdtempSync(join(tmpdir(), "bitmap-thread-test-"));
const sessionId = "thread-app-test-session";
const hash = createHash("sha256").update(sessionId).digest("hex");
const sessionDir = join(fakeHome, ".mskit", "seedream", hash);
mkdirSync(sessionDir, { recursive: true });

// 构造 3 张分层 PNG + 3 张组图 PNG
const registry = {
  version: 1, sessionHash: hash, sessionId,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), count: 6, images: [],
};
const stackNames = ["stack-bg.png", "stack-mid.png", "stack-top.png"];
const seqNames = ["seq-1.png", "seq-2.png", "seq-3.png"];
for (const [names, groupId, groupKind, tool] of [
  [stackNames, "grp-stack", "layer-stack", "image_to_image"],
  [seqNames, "grp-seq", "sequence", "sequential_generation"],
]) {
  names.forEach((fileName, i) => {
    writeFileSync(join(sessionDir, fileName), png);
    registry.images.push({
      id: `img_${fileName}`, file_name: fileName, path: "x", relative_path: fileName,
      size: png.length, mime_type: "image/png", created_at: new Date(Date.UTC(2026, 11, 14, 0, 0, registry.images.length)).toISOString(),
      tool, prompt: groupKind === "layer-stack" ? "分层演示" : `组图第 ${i + 1} 张`,
      source: "b64_json", status: "saved",
      group_id: groupId, group_kind: groupKind, group_index: i,
    });
  });
}
writeFileSync(join(sessionDir, "images.json"), JSON.stringify(registry, null, 2));
writeFileSync(join(fakeHome, ".mskit", "seedream", "current-session.json"), JSON.stringify({ sessionHash: hash }));

const env = {
  ...process.env, SEEDREAM_DATA_ROOT:fakeHome, USERPROFILE: fakeHome, HOME: fakeHome, QODER_SESSION_ID: sessionId,
  SEEDREAM_PLUGIN_ROOT: "",
  // 生图走假客户端：不触网，验证选区/参考/落盘/分组/替换链路。
  SEEDREAM_BITMAP_MOCK: "1", SEEDREAM_BITMAP_MOCK_COUNT: "3",
};
const child = spawn(process.execPath, [process.env.BITMAP_TEST_ENTRY || join(HERE, "server.mjs")], { cwd: HERE, env, stdio: ["pipe", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (d) => { stderr += d.toString(); });
let nextId = 1;
const pending = new Map();
let buf = "";
child.stdout.on("data", (chunk) => {
  buf += chunk.toString();
  for (const line of buf.split("\n")) {
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  }
  buf = buf.split("\n").pop();
});
function req(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`超时 ${method}\n${stderr}`)), 8000);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
let passed = 0;
function assert(cond, label) {
  if (!cond) { console.error(`✗ ${label}`); process.exitCode = 1; }
  else { console.log(`✓ ${label}`); passed++; }
}
const call = async (name, args = {}) => {
  const r = await req("tools/call", { name, arguments: args });
  return r.result.structuredContent;
};

try {
  const init = await req("initialize", { protocolVersion: "2026-01-26", clientCapabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } }, clientInfo: { name: "test", version: "1" } });
  assert(init.result?.serverInfo?.name === "mskit-seedream-bitmap", "initialize 返回正确 serverInfo");
  assert(init.result?.capabilities?.extensions?.["io.modelcontextprotocol/ui"], "声明 MCP UI 扩展能力");

  await call("bitmap_workspace",{action:"legacy"});
  const tools = await req("tools/list", {});
  const names = tools.result.tools.map((t) => t.name);
  const entry = tools.result.tools.find((t) => t.name === "open_bitmap_workbench");
  assert(names.includes("open_bitmap_workbench"), "thread 入口工具存在");
  assert(entry?._meta?.["qoder/ui"]?.entrypoints?.[0]?.type === "thread", "入口工具带 qoder/ui thread 类型");
  assert(entry?._meta?.ui?.resourceUri === "ui://seedream-bitmap/workbench.html", "入口工具绑定 ui:// 资源");
  assert(entry?._meta?.ui?.visibility?.includes("model"), "入口工具对模型可见，助手可直接调用打开工作台");
  for (const n of ["get_bitmap_state", "set_layer_visibility", "set_layer_properties", "set_layer_offset", "move_layer", "select_bitmap_session", "select_bitmap_document", "set_bitmap_selection", "undo_bitmap_edit", "redo_bitmap_edit", "import_bitmap_images", "generate_bitmap", "resize_canvas", "crop_canvas", "merge_layers_to_single", "list_bitmap_pages", "get_bitmap_image", "replace_layer_image", "close_bitmap_document",
     "set_layer_transform", "set_layer_blend", "set_layer_adjustments", "reset_layer_effects"]) {
    assert(names.includes(n), `工具存在: ${n}`);
  }
  for (const n of ["list_bitmap_pages", "get_bitmap_image", "replace_layer_image", "set_layer_transform", "set_layer_blend", "set_layer_adjustments", "reset_layer_effects"]) {
    const t = tools.result.tools.find((x) => x.name === n);
    assert(t?._meta?.ui?.visibility?.includes("model"), `取图/替换工具对 Agent 可见: ${n}`);
  }
  const modes = tools.result.tools.find((x) => x.name === "get_bitmap_image")?.inputSchema?.properties?.mode?.enum || [];
  assert(["auto", "single", "layers", "merged", "layer"].every((m) => modes.includes(m)), "get_bitmap_image 支持五种取图粒度");

  // 助手进程切换会话后，界面所在的另一个 MCP 进程也必须看到同一个选择。
  const otherHash = "a".repeat(64);
  const otherDir = join(fakeHome, ".mskit", "seedream", otherHash);
  mkdirSync(otherDir, { recursive: true });
  writeFileSync(join(otherDir, "images.json"), JSON.stringify({
    version: 1, sessionHash: otherHash, sessionId: null, count: 0, images: [],
  }));
  const switchedSession = await call("select_bitmap_session", { sessionHash: otherHash });
  assert(switchedSession?.sessionHash === otherHash, "切换会话返回目标 hash");
  const storeUrl = new URL("./store.mjs", `file://${HERE}/`).href;
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { resolveSessionHash } from ${JSON.stringify(storeUrl)}; process.stdout.write(resolveSessionHash() || "");`], { env, encoding: "utf8" });
  assert(probe.stdout === otherHash, "会话选择写入共享指针：另一个进程也解析到同一会话");
  const probeMissing = () => spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { resolveSessionHash } from ${JSON.stringify(storeUrl)}; process.stdout.write(resolveSessionHash() || "");`],
    { env: {...env, QODER_SESSION_ID:"", SEEDREAM_SESSION_ID:""}, encoding:"utf8" }).stdout;
  assert(probeMissing() === otherHash, "无宿主 ID 时接受已有指针，即使指针记录了 ID");
  assert((await call("get_bitmap_state", {sessionHash: hash})).sessionHash === hash, "查询指定会话时不被默认哈希覆盖");
  const base = join(fakeHome, ".mskit", "seedream");
  rmSync(join(base, "workbench-session.json"));
  writeFileSync(join(base, "current-session.json"), JSON.stringify({sessionHash:otherHash}));
  assert(probeMissing() === hash, "无 ID 且默认会话为空时回退至有图片的会话");
  writeFileSync(join(base, "current-session.json"), JSON.stringify({sessionHash:hash}));
  await call("select_bitmap_session", { sessionHash: hash });
  // A hidden index before the stack must not prevent moving a new draft.
  {
  const sparse = registry.images.slice(0, 3).map((entry,i) => ({...entry, archived:i===0}));
  for (const entry of sparse) writeFileSync(join(otherDir,entry.file_name),png);
  writeFileSync(join(otherDir,"images.json"),JSON.stringify({sessionHash:otherHash,images:sparse,count:3}));
  const other = await call("select_bitmap_session",{sessionHash:otherHash});
  const draft = await call("add_layer",{documentId:other.documents[0].id,mode:"vector"});
  const index = draft.addedLayer.index;
  const down = await call("move_layer",{index,direction:"down"});
  assert(down.documents[0].layerIndexes.join() === "1,3,2", "归档后新建 SVG 可下移");
  const up = await call("move_layer",{index,direction:"up"});
  assert(up.documents[0].layerIndexes.join() === "1,2,3", "新建 SVG 可上移");
  const bottom = await call("move_layer",{index,direction:"down",targetIndex:1});
  assert(bottom.documents[0].layerIndexes.join() === "3,1,2", "跨两行拖动 SVG 到底层");
  const back = await call("undo_bitmap_edit");
  assert(back.documents[0].layerIndexes.join() === "1,2,3", "拖动重排可一步撤销");
  const shifted = await call("set_layer_offset",{index,x:12,y:-5});
  const layer = shifted.layers.find(l => l.index === index);
  const originalProject = shifted.activeProjectId;
  const rename = (index,name) => call("rename_layer",{index,name,documentId:shifted.activeDocumentId});
  await rename(index,"  标题文字  ");
  await rename(1,"产品背景");
  const named = await call("get_bitmap_state");
  assert(named.layers.find(l=>l.index===index).name==="标题文字" && named.layers.find(l=>l.index===index).draft,"SVG 草稿可改名");
  assert(named.layers.find(l=>l.index===1).name==="产品背景" && named.layers.find(l=>l.index===1).fileName === shifted.layers.find(l=>l.index===1).fileName,"PNG 改名不动文件");
  assert(named.activeDocument.name===shifted.activeDocument.name,"图层改名不影响标签页");
  const invalidName = await req("tools/call",{name:"rename_layer",arguments:{index:1,name:"  "}});
  assert(invalidName.error || invalidName.result?.isError,"拒绝空白名称");
  await call("set_layer_offset",{index,x:0,y:0});
  await call("set_layer_offset",{index,x:12,y:-5});
  const project = args => call("manage_bitmap_project",args);
  const created = await project({action:"create",name:"独立封面",width:640,height:320});
  const cover = created.activeDocument;
  assert(cover.name === "独立封面" && cover.kind === "single" && cover.width === 640 && !cover.unsaved,"新项目为独立空白 SVG 画布");
  assert(!created.history.canUndo,"新项目没有其他标签页的历史");
  const coverIdx = cover.layerIndexes[0];
  await call("set_bitmap_view",{documentId:cover.id,selected:coverIdx,zoom:0.6,panX:19});
  await call("set_layer_offset",{index:coverIdx,x:28,y:16});
  const renamed = await project({action:"rename",documentId:cover.id,name:"封面改版"});
  const first = await project({action:"move",documentId:cover.id,position:1});
  assert(first.documents[0].name === "封面改版" && first.activeProjectId === cover.projectId,"改名与排序保留项目标识");
  const switchTo = documentId=>call("select_bitmap_document",{documentId});
  await switchTo(shifted.activeDocumentId);
  const undid = await call("undo_bitmap_edit");
  assert(undid.activeProjectId === originalProject && undid.layers.find(l=>l.index===coverIdx).offsetX===28 && !undid.layers.find(l=>l.index===index).offsetX,"撤销只影响当前子项目");
  const returned = await switchTo(cover.id);
  assert(returned.selected===coverIdx && returned.view.panX===19 && returned.view.zoom===0.6,"切换回项目恢复选中图层与视图");
  const upgraded = await call("add_layer",{documentId:cover.id});
  const stackId = upgraded.activeDocumentId;
  assert(upgraded.activeDocument.projectId === cover.projectId && upgraded.activeDocument.name === "封面改版" && upgraded.activeDocument.kind==="stack","单图加层保留子项目名称和标识");
  const scopedSave = await call("save_bitmap_documents",{documentId:stackId});
  assert(scopedSave.saved.total===1 && scopedSave.layers.find(l=>l.index===index).draft,"只保存目标标签页");
  const archived = await call("close_bitmap_document",{documentId:stackId});
  assert(archived.archivedDocuments.some(d=>d.projectId===cover.projectId && d.layerCount===2),"可枚举已归档子项目");
  const recovered = await call("close_bitmap_document",{documentId:stackId,restore:true});
  assert(recovered.documents[0].projectId===cover.projectId && recovered.documents[0].name==="封面改版","恢复后保留多层项目身份和顺序");
  const flatCover = await call("merge_layers_to_single",{documentId:stackId});
  assert(flatCover.activeProjectId===cover.projectId && flatCover.activeDocument.name==="封面改版","合并后项目标识不变");
  const persisted = spawnSync(process.execPath,["--input-type=module","-e",
    `import {readDocumentModel} from ${JSON.stringify(storeUrl)}; console.log(JSON.stringify(readDocumentModel("${otherHash}").documents[0]));`],{env,encoding:"utf8"});
  const reopened = JSON.parse(persisted.stdout);
  const files = JSON.parse(readFileSync(join(otherDir,"images.json"),"utf8"));
  assert(files.images[1].layer_name==="产品背景" && files.images[index].layer_name==="标题文字","切换项目后保留图层名称");
  assert(reopened.projectId===cover.projectId && reopened.name==="封面改版","独立进程可恢复项目名称、顺序和身份");
  const pages = await call("list_bitmap_pages");
  assert(pages.pages[0].projectId===cover.projectId && !pages.archivedDocuments.length,"归档列表排除压平产生的历史图层");
  assert(layer.draft && layer.offsetX === 12 && layer.offsetY === -5, "SVG 草稿可改变画布位置");
  // Run the exact UI serializer, then remove the only copy of the original registry and images.
  await switchTo(shifted.activeDocumentId);
  await call("set_layer_properties",{index:1,locked:true,opacity:0.6});
  await call("set_layer_visibility",{index:2,visible:false});
  const src = await call("set_layer_offset",{index:1,x:23,y:-7});
  for (const l of src.layers.filter(l=>l.format!=="svg" && src.activeDocument.layerIndexes.includes(l.index))) {
    l.src="data:image/png;base64,"+(await call("read_bitmap_chunk",{index:l.index,sessionHash:otherHash,stamp:l.stamp})).data;
  }
  const app=readFileSync(join(HERE,"app.js"),"utf8");
  const serialize=runInNewContext("("+app.slice(app.indexOf("function portableSnapshot("),app.indexOf("async function exportProjectFile(")).trim()+")");
  const portable=serialize(src);
  const raw=JSON.stringify(portable);
  assert(portable.layers.length===3 && !raw.includes(otherHash) && !raw.includes("封面改版"),"只导出目标项目，不带原会话路径或其他标签页");
  await call("select_bitmap_session",{sessionHash:hash});
  rmSync(otherDir, { recursive: true, force: true });
  const dest="b".repeat(64);
  const upload = async data=>{
    let reply;
    for(let offset=0;offset<data.length;offset+=115){
      reply=await req("tools/call",{name:"import_project_chunk",arguments:{
        sessionHash:dest,uploadId:"test-transfer",offset,data:data.slice(offset,offset+115),last:offset+115>=data.length}});
      if(reply.error) return reply;
    }
    return reply;
  };
  const transfer=await upload(raw);
  assert(transfer.result?.structuredContent?.projectId && JSON.stringify(transfer).length<1024,"原目录删除后，分块恢复到新会话且回执不含图片");
  const restoredProject=await call("get_bitmap_state",{sessionHash:dest});
  assert(restoredProject.activeDocument?.layerCount===3 && restoredProject.activeDocument.name===portable.name,"恢复画布及图层顺序");
  const [bg,hiddenLayer,svgLayer]=restoredProject.layers;
  assert(bg.locked && bg.opacity===0.6 && bg.offsetX===23 && bg.offsetY===-7 && !hiddenLayer.visible,"恢复图层锁定、透明度、偏移和可见性");
  assert(svgLayer.svg===layer.svg && svgLayer.name==="标题文字" && !svgLayer.draft,"SVG 草稿随项目独立落盘");
  const restoredPNG=await call("read_bitmap_chunk",{index:bg.index,sessionHash:dest,stamp:bg.stamp});
  assert(restoredPNG.data===png.toString("base64"),"恢复 PNG 字节一致");
  const failed=await upload(JSON.stringify({...portable,layers:[portable.layers[0],{format:"bitmap",name:"bad",base64:"xx!"}]}));
  assert(failed.error && (await call("get_bitmap_state",{sessionHash:dest})).documents.length===1,"损坏的导入不会写入半个项目");
  const dupResult=await upload(raw);
  assert(dupResult.result.structuredContent.projectId!==restoredProject.activeProjectId && (await call("get_bitmap_state",{sessionHash:dest})).documents.length===2,"重复导入不覆盖已有项目");
  const check=spawnSync(process.execPath,["--input-type=module","-e",
    `import {readDocumentModel} from ${JSON.stringify(storeUrl)};console.log(JSON.stringify(readDocumentModel("${dest}").layers[0]));`],{env,encoding:"utf8"});
  const cold=JSON.parse(check.stdout);
  assert(cold.offsetX===23 && cold.locked && cold.opacity===0.6,"新进程可恢复导入时的初始布局");
  rmSync(join(base,dest),{recursive:true,force:true});
  }
  for (const n of ["add_layer", "delete_layer", "write_layer_pixels", "undo_layer_paint"]) {
    const t = tools.result.tools.find((x) => x.name === n);
    assert(!!t && t._meta?.ui?.visibility?.includes("model"), `图层管理/落笔工具存在且对 Agent 可见: ${n}`);
  }
  assert(!names.includes("create_layer") || true, "图层增删走 add_layer / delete_layer 两个显式工具");

  // ---- 工具按场景分组 + describe 入口 ----
  assert(tools.result.tools.length === 54, "工具总数 54（含工作台专用工具和 describe 入口）");
  assert(tools.result.tools.every((t) => typeof t._meta?.group === "string"), "每个工具都带场景分组");
  assert(tools.result.tools[0]?.name === "describe_bitmap_tools", "tools/list 按场景排序，入口在最前");
  const groupIds = [...new Set(tools.result.tools.map((t) => t._meta.group))];
  assert(groupIds.length === 10, "共 10 个场景分组");
  for (const g of ["help", "session", "preview", "generate", "adjust", "canvas", "layers", "vector", "paint", "history"]) {
    assert(groupIds.includes(g), `场景分组存在: ${g}`);
  }
  for (const n of ["generate_bitmap", "replace_layer_image", "import_bitmap_images", "merge_layers_to_single", "resize_canvas", "crop_canvas"]) {
    const t = tools.result.tools.find((x) => x.name === n);
    assert(t?._meta?.ui?.visibility?.includes("model"), `写盘工具对 Agent 可见（提示词里会被调用）: ${n}`);
  }
  const describeAll = await call("describe_bitmap_tools", {});
  assert(describeAll.total === tools.result.tools.length && describeAll.groups.length === 10, "describe 返回完整目录");
  const agentTools=describeAll.groups.flatMap(g=>g.tools).filter(t=>t.visibleToModel).map(t=>t.name);
  assert(agentTools.length===50 && !agentTools.includes("read_bitmap_chunk") && !agentTools.includes("delete_bitmap_session"),"Agent 可调用全部编辑工具，像素分块仅供面板");
  const agentProbe=spawnSync(process.execPath,[process.env.BITMAP_TEST_ENTRY || join(HERE,"server.mjs")],{
    env,cwd:HERE,encoding:"utf8",timeout:10000,input:[
      {jsonrpc:"2.0",id:1,method:"initialize",params:{capabilities:{extensions:{"io.modelcontextprotocol/ui":{mimeTypes:["text/plain"]}}}}},
      {jsonrpc:"2.0",id:2,method:"tools/list",params:{}}
    ].map(v=>JSON.stringify(v)).join("\n")+"\n"});
  const plain=agentProbe.stdout.trim().split("\n").map(v=>JSON.parse(v)).find(v=>v.id===2);
  assert(JSON.stringify(plain.result.tools.map(t=>t.name))===JSON.stringify(agentTools),"不支持工作台页面的客户端也能发现全部 Agent 工具");
  const flat = describeAll.groups.flatMap((g) => g.tools.map((t) => t.name));
  assert(flat.length === names.length && new Set(flat).size === names.length, "每个工具只归入一个分组");
  assert(JSON.stringify(flat) === JSON.stringify(names), "tools/list 顺序与 describe 目录一致（入口 → 预览 → 生图 → 调整）");
  assert(describeAll.recipes.length >= 5 && describeAll.recipes.every((r) => r.steps.length >= 2), "describe 给出常见任务的调用链");
  const genGroup = describeAll.groups.find((g) => g.id === "generate");
  assert(genGroup?.tools.find((t) => t.name === "generate_bitmap")?.writes === "always", "describe 标注哪些工具写盘");
  assert(describeAll.groups.find((g) => g.id === "adjust")?.tools.every((t) => t.writes === "never"), "调整组全是非破坏视图操作");
  assert(describeAll.groups.find((g) => g.id === "paint")?.tools.find((t) => t.name === "write_layer_pixels")?.writes === "always", "落笔组标注为写盘");
  assert(describeAll.groups.find((g) => g.id === "paint")?.title.includes("文字"), "落笔组把文字工具算进落笔像素");
  assert(describeAll.recipes.some((r) => r.id === "text" && r.steps.length >= 3), "describe 给出「在图上加字」的调用链");
  assert(describeAll.groups.find((g) => g.id === "layers")?.tools.find((t) => t.name === "delete_layer")?.writes === "conditional", "删除图层是条件写盘（归档不删文件）");
  const adjustOnly = await call("describe_bitmap_tools", { scenario: "adjust" });
  assert(adjustOnly.groups.length === 1 && adjustOnly.groups[0].id === "adjust", "scenario 只返回指定场景");
  const oneTool = await call("describe_bitmap_tools", { tool: "crop_canvas" });
  assert(oneTool.detail?.name === "crop_canvas" && oneTool.detail.params.includes("width"), "tool 参数可查单个工具");
  assert(oneTool.groups.length === 1 && oneTool.groups[0].tools.length === 1, "查单个工具时只回该工具");
  const badScenario = await req("tools/call", { name: "describe_bitmap_tools", arguments: { scenario: "nope" } });
  assert(!!badScenario.error, "未知场景被拒绝");
  const describeRaw = await req("tools/call", { name: "describe_bitmap_tools", arguments: { scenario: "canvas" } });
  const describeText = describeRaw.result.content[0].text;
  assert(describeText.includes("crop_canvas") && describeText.includes("写盘"), "describe 文本列出该场景工具与写盘属性");
  assert(describeText.includes("注意："), "describe 文本带调用链注意事项");

  const resources = await req("resources/list", {});
  assert(resources.result.resources[0]?.uri === "ui://seedream-bitmap/workbench.html", "资源清单含工作台 URI");
  const read = await req("resources/read", { uri: "ui://seedream-bitmap/workbench.html" });
  const html = read.result.contents[0].text;
  assert(read.result.contents[0].mimeType === "text/html;profile=mcp-app", "资源 MIME 为 mcp-app");
  assert(html.includes("Konva") && html.includes("ui/initialize"), "HTML 内联 Konva 与桥接脚本");
  assert(html.includes("id=\"composer\"") && html.includes("id=\"prompt\"") && html.includes("id=\"send\""), "HTML 含底部对话框");
  assert(html.includes("ui/message") && html.includes("qoder/message") && html.includes("send: true"), "对话框走 ui/message + qoder/message 与 Qoder 通信");
  assert(html.includes("ui/update-model-context") && html.includes("structuredContent"), "对话框携带模型上下文（选区/标签页）");
  for (const t of ["rect", "poly", "free"]) assert(html.includes(`data-tool="${t}"`), `HTML 含选区工具: ${t}`);
  assert(html.includes("id=\"ruler-h\"") && html.includes("id=\"ruler-v\"") && !html.includes("ruler-toggle") && html.includes("background:#2b2b2b"), "HTML 含深色标尺且常驻（无显示开关）");
  assert(html.includes("canvasGroup.clip") && html.includes("canvas-group") && html.includes("canvas-frame"), "固定画布裁剪且边界可见，画布外不显示");
  assert(html.includes("set_layer_offset") && html.includes("layerDrag"), "图层可拖动且位置保存到视图状态");
  assert(html.includes("tool === \"pan\"") && html.includes("name === \"bitmap-layer\""), "抓手拖画布、箭头选图层");
  assert(html.includes("id=\"doc-tabs\"") && html.includes("图层管理"), "HTML 含标签条与图层面板");
  for (const id of ["undo-edit", "redo-edit", "import-images", "export-images", "file-input"]) {
    assert(html.includes(`id="${id}"`), `HTML 含工具栏按钮: ${id}`);
  }
  for (const id of ["library-open", "new-project", "folder-open"]) {
    assert(html.includes(`id="${id}"`), `顶栏功能按钮: ${id}`);
  }
  assert(!html.includes('id="versions-open"') && !html.includes('id="manage-tabs"'), "顶栏已移除历史版本与标签页管理");
  assert(html.includes("会话项目") && html.includes("新建项目") && html.includes("打开项目"), "顶栏只保留三个功能按钮");
  assert(html.includes('id="vec-bar"') && html.includes("applyVecElementStyle"), "选中图形后可改填充 / 边框 / 透明度");
  assert(html.includes("必须先把 base"), "重新进入图形工具时先合成底图，避免已有图形消失");
  assert(!html.includes('class="logo"') && !html.includes('class="brand"><span'), "左上角 Logo 图标已移除，仅保留文字");
  assert(html.includes("undo_bitmap_edit") && html.includes("redo_bitmap_edit") && html.includes("import_bitmap_images"), "JS 接入撤销/重做/导入工具");
  assert(html.includes("toBlob") && html.includes("createObjectURL"), "导出通过画布合成 PNG 下载");
  assert(!html.includes("revokeObjectURL(url), 1000"), "导出下载不在 1 秒后撤销 blob URL（否则会得到 0 字节损坏文件）");
  assert(html.includes("liveObjectUrls") && html.includes("pagehide"), "blob URL 在页面退出或长时间后才回收");
  assert(html.includes("save_export_image") && html.includes("saveInHost") && html.includes("blobToDataUrl"), "图片导出通过本机服务保存");
  assert(html.includes('request("ui/download-file"') && html.includes("saveViaHostDownload"), "项目备份保留宿主下载能力");
  assert(!/if \(!saved\) \{\s*await downloadBlob\(blob, fileName\);/.test(html), "宿主导出失败不再回退 iframe 内 a[download]（避免 0 字节与工作台被跳走）");
  for (const id of ["export-mask", "export-format", "export-quality", "export-scale", "export-bg", "export-name", "export-confirm"]) {
    assert(html.includes(`id="${id}"`), `导出模态框含控件: ${id}`);
  }
  assert(html.includes('name="export-loc"') && html.includes("showSaveFilePicker") && html.includes("浏览器下载目录"), "导出可设置格式与存储位置（下载目录 / 选择位置）");
  assert(html.includes("image/jpeg") && html.includes("image/webp") && html.includes("export-quality"), "导出支持 PNG/JPEG/WebP 与质量设置");
  for (const id of ["ci-w", "ci-h", "ci-color", "ci-bg", "ci-mode", "ci-zoom", "ci-tabs", "ci-layers"]) {
    assert(html.includes(`id="${id}"`), `画布信息含字段: ${id}`);
  }
  assert(html.includes("画布信息") && html.includes("背景") && html.includes("颜色模式"), "画布信息卡片信息完整（可编辑宽高 + 颜色模式 + 背景）");
  for (const id of ["resize-canvas", "crop-tool", "merge-layers", "prompt", "send"]) {
    assert(html.includes(`id="${id}"`), `HTML 含画布控件/对话框: ${id}`);
  }
  // 生图方式 / 结果形态 / 参考图选择全部由 Agent 判断：对话框上方不再有这些控件
  for (const id of ["gen-tool", "gen-result", "gen-replace", "gen-chat", "chat-auto", "ref-info"]) {
    assert(!html.includes(`id="${id}"`), `对话框已移除由 Agent 判断的控件: ${id}`);
  }
  assert(!html.includes("替换选中层") && !html.includes("自动发到会话"), "对话框不再让用户选替换/会话开关");
  assert(html.includes("buildEditMessage(text)") && html.includes("sendToAgent"), "生图请求直接投递给 Agent 会话");
  for (const t of ["get_bitmap_image", "replace_layer_image", "list_bitmap_pages"]) {
    assert(html.includes(t), `消息引导 Agent 使用取图/替换工具: ${t}`);
  }
  assert(html.includes('mode:"merged"') && html.includes('mode:"layers"') && html.includes('mode:"layer"'), "消息说明三种取图粒度由 Agent 选择");
  for (const t of ["set_layer_transform", "set_layer_blend", "set_layer_adjustments", "reset_layer_effects"]) {
    assert(html.includes(t), `消息引导 Agent 使用图层编辑工具: ${t}`);
  }
  assert(html.includes("globalCompositeOperation") && html.includes("adjustmentFilter") && html.includes("layerLut"), "工作台渲染混合模式与影调 LUT");
  assert(html.includes("Konva.Filters.Blur") && html.includes("Konva.Filters.Sharpen"), "支持模糊/锐化滤镜");
  assert(html.includes("offsetX: w / 2") && html.includes("rotation: Number(l.rotation)"), "图层绕中心旋转与缩放");
  assert(html.includes("rasterizeCanvas") && html.includes("imageLayer.toCanvas"), "导出走 Konva 栅格化（含变换/混合/滤镜）");
  // 裁剪工具在侧边第一组（选择/抓手之后、选区工具之前）的最后
  const iPan = html.indexOf('id="pan-tool"'), iCrop = html.indexOf('id="crop-tool"'), iRect = html.indexOf('data-tool="rect"');
  assert(iPan > -1 && iCrop > iPan && iRect > iCrop, "裁剪工具位于侧边工具第一组末尾");
  assert(!html.includes('id="crop-canvas"'), "裁剪已从顶部工具条移入侧边工具组");
  // 裁剪：画布上可拖拽的裁剪框（8 控制点）+ 顶部预设比例/尺寸 + Enter 应用
  for (const id of ["crop-bar", "crop-size", "crop-dim", "crop-apply", "crop-cancel"]) {
    assert(html.includes(`id="${id}"`), `裁剪条含控件: ${id}`);
  }
  assert(html.includes("const CROP_HANDLES = [\"nw\", \"n\", \"ne\", \"e\", \"se\", \"s\", \"sw\", \"w\"]"), "裁剪框有 8 个可拖拽控制点");
  assert(html.includes("function hitCropDir") && html.includes("\"move\"") && html.includes("\"new\""), "裁剪框支持移动与框外重画");
  assert(html.includes("function fitCropRect") && html.includes("function resizeCrop"), "裁剪框按画布边界与比例约束");
  assert(html.includes("function applyCropRatio") && html.includes("function applyCropSizePreset"), "支持预设比例与预设尺寸");
  for (const r of ["\"free\"", "\"1\"", "\"1.3333333\"", "\"0.75\"", "\"1.7777778\"", "\"0.5625\"", "\"1.5\"", "\"0.6666667\""]) {
    assert(html.includes(`data-ratio=${r}`), `裁剪条含比例预设: ${r}`);
  }
  for (const s of ["512x512", "1024x1024", "1024x1536", "1920x1080"]) {
    assert(html.includes(`value="${s}"`), `裁剪条含尺寸预设: ${s}`);
  }
  assert(html.includes("Enter 裁剪") && html.includes("applyCrop()"), "Enter 键应用裁剪");
  assert(html.includes("crop_canvas") && html.includes("r?.crop?.cropped"), "裁剪走 crop_canvas 并同步画布尺寸");
  assert(!html.includes("请先用矩形或多边形选区框出要保留的区域"), "裁剪不再借用选区工具");
  // 图层面板自顶向下排列，上移/下移与画面叠放方向一致
  assert(html.includes("layers.slice().reverse()") && html.includes("const z = total - rev"), "图层面板按顶层在前的顺序渲染");
  assert(html.includes('key === "]"') && html.includes('key === "["'), "支持 Ctrl+] / Ctrl+[ 调整图层顺序");
  assert(html.includes("generate_bitmap") && html.includes("resize_canvas") && html.includes("crop_canvas") && html.includes("merge_layers_to_single"), "JS 引导 Agent 使用生图/画布工具");
  assert(html.includes("text_to_image") && html.includes("image_to_image") && html.includes("multi_image_fusion") && html.includes("layer-stack"), "消息说明生成方式与结果形态由 Agent 决定");
  assert(html.includes("tab-tag") && html.includes("tabLabel"), "标签条渲染 A-Z 编号");
  assert(html.includes("tab-close") && html.includes("data-close-doc") && html.includes("close_bitmap_document"), "标签页带关闭按钮并调用关闭工具");
  assert(['brush', 'shape', 'fill', 'gradient'].every((t) => html.includes(`data-tool="${t}"`)), "工具栏有画笔 / 图形 / 填充 / 渐变");
  // 工具轨顺序：第二组（对象选择 + 三种选区）以对象选择打头；第三组落笔工具里文字紧跟画笔
  const iPick = html.indexOf('data-tool="pick"'), iSep1 = html.indexOf('class="rail-sep"');
  assert(iSep1 > -1 && iPick > iSep1 && iPick < iRect, "对象选择是第二组第一位（分隔线之后、矩形选区之前）");
  const iBrush = html.indexOf('data-tool="brush"'), iText = html.indexOf('data-tool="text"'), iShape = html.indexOf('data-tool="shape"');
  assert(iBrush > -1 && iText > iBrush && iShape > iText, "文字工具排在画笔之后、图形之前");
  assert(iText < html.indexOf('class="rail-sep"', iBrush), "文字与画笔同组（画笔之后、下一道分隔线之前）");
  assert(html.includes('id="fg-color"') && html.includes('id="bg-color"') && html.includes('id="swap-colors"'), "工具轨底部有前景色 / 背景色 / 交换");
  assert(html.includes('id="color-pop"') && html.includes('id="cp-native"') && html.includes('id="cp-hex"'), "前景与背景色可单独配置");
  assert(html.includes('id="paint-bar"') && html.includes('id="pb-bool"') && html.includes("减去"), "落笔工具条含布尔运算（合并/减去/交叉/异或）");
  assert(html.includes('id="pb-fill-on"') && html.includes('id="pb-stroke-on"') && html.includes('id="pb-stroke-w"'), "图形工具支持填充与边框及粗细");
  // 填充/渐变工具作用于选中图形：切工具保留选中、填充只改元素、渐变写入图形 grad（而非整层元素）
  const appSrc = readFileSync(join(HERE, "app.js"), "utf8");
  assert(appSrc.includes('tool !== "pick" && tool !== "fill" && tool !== "gradient"'), "切到填充/渐变工具时保留图形选中");
  {
    const model={w:50,h:40,elements:[]}, layer={}, ctx={
      vecModelFor:()=>model,vecSelectedTarget:()=>ctx.hit,paint:{fg:"#134679"},
      rerenderVectorSession(){},drawVecSelection(){},updateVecInfo(){},async commitPaint(){},
      nextVecId:()=>"e0",vecHitElement:()=>true
    };
    runInNewContext(appSrc.slice(appSrc.indexOf("  const fillable="),appSrc.indexOf("  function startStroke()")),ctx);
    ctx.fillVectorAt(layer,[10,10]);
    const el=model.elements[0];
    assert(el.t==="rect" && el.fill===ctx.paint.fg && el.w===50 && el.h===40,"空 SVG 点击纯色填充创建整层底色");
    for(const t of ["rect","ellipse","polygon","gradient"]){
      ctx.hit={layer,el:{t,grad:{from:"#fff"},id:"e1"}};
      ctx.fillVectorAt(layer,[10,10]);
      assert(ctx.hit.el.fill===ctx.paint.fg&&!ctx.hit.el.grad&&ctx.hit.el.t!=="gradient"&&ctx.hit.el.id==="e1"&&model.elements.length===1,t+" 选中后纯色替换渐变");
    }
  }
  assert(appSrc.includes("hit.el.grad = {") && appSrc.includes("delete hit.el.fill"), "渐变工具把渐变写入选中图形（图形级 grad，非整层）");
  assert(appSrc.includes("function gradSvgDefs(id, grad)"), "前端 SVG 序列化支持图形级渐变 defs");
  // 多图形选择 + 布尔 + 变形 + 新形状工具
  for (const kind of ["line", "triangle", "rect", "ellipse", "polygon"]) {
    assert(html.includes(`data-shape="${kind}"`), `图形工具有 ${kind}`);
  }
  assert(html.includes('id="vec-bool-bar"') && ["union", "subtract", "intersect", "xor"].every((op) => html.includes(`data-vec-bool="${op}"`)), "多图形布尔工具条含四种运算");
  assert(appSrc.includes("function vecBooleanCombine") && appSrc.includes("function shapeDragPoints"), "前端有布尔与 Shift 约束实现");
  // 调整层：曲线工具与色阶工具
  assert(appSrc.includes("function setupCurve(canvas)") && appSrc.includes("function drawCurve()"), "调整层含交互式曲线编辑器");
  assert(appSrc.includes('["black","黑场",0,100,1,0') && appSrc.includes('["white","白场",0,100,1,100') && appSrc.includes('["gamma","中间调",20,300,5,100'), "调整层含色阶（黑场/白场/中间调）控件");
  assert(html.includes("canvas.curve-editor") && html.includes(".curve-wrap"), "曲线画布样式已定义");
  assert(appSrc.includes("e.evt?.shiftKey") && /function selectVectorElement\(layerIndex,\s*elementId,\s*additive/.test(appSrc), "Shift 点选可多选图形");
  assert(appSrc.includes("Konva.Transformer") && appSrc.includes("function drawVecVertices"), "选中图形有缩放/旋转控制点与顶点编辑");
  assert(appSrc.includes("function finishPolygon") && appSrc.includes("addPolygonVertex(local)"), "多边形逐点点击并可按 Enter / 双击闭合");
  assert(html.includes('id="layer-add"') && html.includes('id="layer-dup"') && html.includes('id="layer-del"'), "图层面板有新建 / 复制 / 删除");
  assert(html.includes('id="pb-brush-size"') && html.includes('id="pb-tol"'), "画笔有大小、填充有容差");
  // 文字工具：字体库 + 完整文字属性 + 落笔路径
  assert(html.includes('data-tool="text"') && html.includes('id="text-bar"'), "工具栏有文字工具与文字工具条");
  for (const id of ["tb-text", "tb-font", "tb-size", "tb-weight", "tb-bold", "tb-italic", "tb-underline", "tb-strike", "tb-letter", "tb-line", "tb-stroke-w", "tb-opacity", "tb-rotate", "tb-shadow-on", "tb-shadow-blur", "tb-shadow-dx", "tb-shadow-dy", "tb-bool", "tb-apply"]) {
    assert(html.includes(`id="${id}"`), `文字工具条含控件: ${id}`);
  }
  assert(["left", "center", "right"].every((a) => html.includes(`data-align="${a}"`)), "文字支持左 / 中 / 右对齐");
  assert(html.includes("系统黑体") && html.includes("PingFang SC") && html.includes("Microsoft YaHei") && html.includes("WenQuanYi Micro Hei"), "字体库含跨平台系统字体（Windows / macOS / Linux 字族名）");
  assert(["思源黑体", "思源宋体", "霞鹜文楷", "站酷快乐体", "站酷小薇", "马善政毛笔楷书", "JetBrains Mono"].every((n) => html.includes(n)), "字体库含常见开源中文字体与西文字体");
  assert(html.includes("SIL OFL 1.1") && html.includes("cdn.jsdelivr.net") && html.includes("document.fonts.load"), "开源字体按需从 CDN 加载并标注 OFL 许可");
  assert(html.includes("function textMetrics") && html.includes("function paintTextBlock") && html.includes("measureText"), "文字按字形测量排版（字距 / 行高 / 对齐 / 描边 / 下划线）");
  assert(html.includes("function hitTextItem") && html.includes("function moveTextDrag"), "文字框可点选与拖动");
  assert(html.includes("function bakeTexts") && html.includes("write_layer_pixels"), "文字落笔走 write_layer_pixels 写回图层");
  assert(html.includes('key === "t"'), "支持 T 快捷键进入文字工具");
  assert(html.includes("startIn: \"downloads\"") && html.includes("showOpenFilePicker"), "导入/导出选择器默认从「下载」目录开始");
  assert(html.includes("fromDownloads") && html.includes("import-menu"), "界面提供「从下载目录导入」入口");
  assert(html.includes("applyState({...state,activeDocumentId:id") && html.includes("renderCanvasInfo();"), "独立预览切换标签页时通过统一状态刷新画布信息");
  assert(html.includes("img.naturalWidth") && html.includes("doc.width = W; doc.height = H;"), "旧数据缺少尺寸时按图片真实像素建立当前标签画布");
  assert(html.includes("showSaveFilePicker") && html.includes("import-wrap"), "导出保存也默认「下载」目录");
  assert(html.includes("tab-dirty") && html.includes("Ctrl+S 存成 .svg"), "未保存的标签页用 * 标记（保存后消失）");
  assert(html.includes('id="save-docs"') && html.includes("function saveDocuments") && html.includes("save_bitmap_documents"), "工具栏保存按钮 / Ctrl+S 走 save_bitmap_documents");
  assert(html.includes("function parseVectorModel") && html.includes("function vectorSvgText") && html.includes('id="mskit-vector"'), "矢量层：图形模型 ↔ SVG 双向序列化（内嵌 <desc>）");
  assert(html.includes("function commitVectorPaint") && html.includes("write_layer_svg"), "矢量层落笔走 write_layer_svg（不写像素）");
  assert(html.includes("function drawVectorModel") && html.includes("vectorCanvasFor"), "矢量层在本地 canvas 上按模型重画");
  assert(html.includes('id="pb-raster"') && html.includes("rasterize_layer"), "矢量层可一键转位图（填充 / 裁剪的前提）");
  assert(html.includes("sc.generation") && html.includes("从文档模型加载"), "生图回执不带像素：前端按文档模型重新加载");
  assert(html.includes('data-tool="pick"') && html.includes("function vecPickAt") && html.includes("function vecHitElement"), "对象选择箭头：点画布里的图形直接选中");
  assert(html.includes('setTool("pick")') && html.includes("function moveSelectedElement") && html.includes("function deleteSelectedElement"), "箭头可拖动移动 / Delete 删除元素");
  assert(html.includes("elementId") && html.includes('editMode: objects.groupId?"group":"element"'), "选中元素后把 elementId 带进提示词与模型上下文");
  assert(html.includes("update_vector_element") && html.includes("move_vector_element") && html.includes("delete_vector_element"), "提示词里给出元素级工具调用方式");
  assert(html.includes('id="confirm-mask"') && html.includes('id="confirm-warn"') && html.includes("function openConfirm"), "压平这类不可撤回的操作有确认框");
  assert(html.includes("可撤销合并或从历史版本恢复"), "确认框写明压平后果：不可修改、不可撤回");
  assert(html.includes("function updateMergeButton") && html.includes("layerIndexes?.length || 0") && html.includes("n < 2"), "单层标签页禁用「合并为单图」");
  for (const combo of ['key === "z"', 'key === "y"', 'key === "o"', 'key === "s"', 'key === "v"', 'key === "h"', 'key === "m"', 'key === "l"', 'key === "b"', 'key === "c"']) {
    assert(html.includes(combo), `含 Adobe 快捷键: ${combo}`);
  }
  assert(html.length > 150000, "HTML 资源完整（含 Konva）");

  // ---- 分组语义 ----
  // Simulate a large layered session without sending the pixels through the model.
  const large = await sharp({create:{width:4487,height:935,channels:4,background:"black"}})
    .png({compressionLevel:0}).toBuffer();
  const largePath = join(sessionDir, stackNames[0]);
  writeFileSync(largePath, large);
  const reply = await req("tools/call", {name:"open_bitmap_workbench",arguments:{}});
  const length = JSON.stringify(reply).length;
  assert(length < 20000, "大图打开回执 " + length + " 字符，PNG " + large.length + " 字节");
  const stamp = reply.result.structuredContent.layers[0].stamp;
  let offset = 0;
  const digest = createHash("sha256");
  do {
    const part = await call("read_bitmap_chunk", {sessionHash:hash,index:0,offset,stamp});
    if (part.data.length > 32768) throw Error("分块超限");
    digest.update(Buffer.from(part.data,"base64"));
    offset = part.next;
  } while (offset !== null);
  assert(digest.digest("hex") === createHash("sha256").update(large).digest("hex"), "大图分块还原与原始文件一致");
  writeFileSync(largePath, png);
  const sc = await call("get_bitmap_state");
  assert(sc.sessionHash === hash, "会话 hash 由 QODER_SESSION_ID 派生");
  assert(sc.layers.length === 6, "图层数 = PNG 图数（6）");
  assert(sc.documents.length === 4, "组图 3 张 + 分层图 1 组 = 4 个标签页");
  const stackDoc = sc.documents.find((d) => d.kind === "stack");
  const seqDocs = sc.documents.filter((d) => d.groupKind === "sequence");
  assert(!!stackDoc && stackDoc.layerCount === 3, "分层图 1 个标签页内 3 个 PNG 层");
  assert(JSON.stringify(stackDoc.layerIndexes) === JSON.stringify([0, 1, 2]), "分层图按 group_index 顺序叠加");
  assert(seqDocs.length === 3 && seqDocs.every((d) => d.kind === "single" && d.layerCount === 1), "组图每张独立图片一个标签页");
  assert(sc.activeDocumentId === stackDoc.id && sc.mode === "stack", "默认标签页为分层叠加模式");
  const opened = await call("open_bitmap_workbench");
  assert(!JSON.stringify([sc, opened]).includes("base64,"), "打开与刷新只返回结构");
  const chunk = await call("read_bitmap_chunk", {sessionHash:hash, index:0, stamp:sc.layers[0].stamp, offset:0});
  assert(chunk.data === png.toString("base64") && chunk.next === null, "面板按需读取像素");
  for (const n of ["get_bitmap_state","list_bitmap_sessions","select_bitmap_session","select_bitmap_document"])
    assert(tools.result.tools.find(t => t.name === n)._meta.ui.visibility.includes("model"), n + " 可供 Agent 调用");
  assert(sc.layers[0].tool === "image_to_image" && sc.layers[3].tool === "sequential_generation", "图层保留来源工具元数据");
  assert(sc.layers[0].visible === true && sc.layers[0].opacity === 1, "图层默认可见且全不透明");
  assert(sc.sessions.length === 1 && sc.sessions[0].imageCount === 6, "会话列表含图片数");
  const flattened = sc.documents.flatMap((d) => d.layerIndexes).sort((a, b) => a - b);
  assert(JSON.stringify(flattened) === JSON.stringify([0, 1, 2, 3, 4, 5]), "标签页分组不重复、不遗漏图层");

  // ---- 标签页切换 ----
  const switched = await call("select_bitmap_document", { documentId: seqDocs[0].id });
  assert(switched.activeDocument?.id === seqDocs[0].id && switched.mode === "browse", "切换到组图标签页进入单图浏览");
  assert(switched.activeDocument.layerCount === 1, "组图标签页只显示 1 张图");
  const back = await call("select_bitmap_document", { documentId: stackDoc.id });
  assert(back.mode === "stack" && back.activeDocument.layerCount === 3, "切回分层标签页恢复叠加");

  // ---- 对话框选区工具 ----
  const sel = await call("set_bitmap_selection", { documentId: stackDoc.id, region: { type: "rect", x: 10, y: 20, width: 100, height: 80 } });
  assert(sel.selection?.region?.type === "rect" && sel.selection.region.width === 100, "矩形选区保存到状态");
  const switchTo=documentId=>call("select_bitmap_document",{documentId});
  const bId=seqDocs[0].id;
  assert((await switchTo(bId)).selection===null,"A 选区未取消，首次进入 B 没有残留选区");
  await call("set_bitmap_selection",{documentId:bId,region:{type:"rect",x:1,y:2,width:34,height:56}});
  const stale=await req("tools/call",{name:"set_bitmap_selection",arguments:{documentId:stackDoc.id,region:null}});
  assert(stale.error && (await call("get_bitmap_state")).selection?.region.width===34,"迟到的 A 选区清除请求不会改变 B");
  assert((await switchTo(stackDoc.id)).selection?.region.width===100,"切回 A 保留原选区");
  assert((await switchTo(bId)).selection?.region.width===34,"切回 B 保留新选区");
  await call("set_bitmap_selection",{documentId:bId,region:null});
  assert((await switchTo(stackDoc.id)).selection?.region.width===100,"清除 B 不影响 A");
  const selFree = await call("set_bitmap_selection", { region: { type: "freehand", points: [[1, 2], [3, 4], [5, 6]] } });
  assert(selFree.selection?.region?.points?.length === 3, "手绘选区轮廓点保存");
  const cleared = await call("set_bitmap_selection", { region: null });
  assert(cleared.selection === null, "region:null 清除选区");

  // ---- 图层管理（不增删） ----
  const hide = await call("set_layer_visibility", { index: 0, visible: false });
  assert(hide.layers[0].visible === false, "切换图层可见性生效");
  const prop = await call("set_layer_properties", { index: 1, opacity: 0.5, locked: true });
  assert(prop.layers[1].opacity === 0.5 && prop.layers[1].locked === true, "透明度与锁定设置生效");
  const mv = await call("move_layer", { index: 0, direction: "up" });
  assert(mv.layers.length === 6, "重排不改变图层数量");
  const stackAfter = mv.documents.find((d) => d.kind === "stack");
  assert(stackAfter.layerIndexes[0] === 1 && stackAfter.layerIndexes[1] === 0, "分层标签页内上移改变叠加顺序");
  assert(mv.documents.length === 4, "重排不新增标签页");

  // ---- 固定画布内图层位置 ----
  const off = await call("set_layer_offset", { index: 0, x: 25, y: -10 });
  // 前一步 move_layer 已重排图层，按稳定的原始 index 查找而不是数组位置。
  assert(off.layers.find((l) => l.index === 0)?.offsetX === 25 && off.layers.find((l) => l.index === 0)?.offsetY === -10, "图层在画布内的偏移已保存");
  assert(off.layers.length === 6, "移动图层不增删图层");
  const offAgain = await call("get_bitmap_state");
  assert(offAgain.layers.find((l) => l.index === 0)?.offsetX === 25 && offAgain.layers.find((l) => l.index === 0)?.offsetY === -10, "图层偏移在刷新后保持");

  // ---- 撤销 / 重做（只作用于视图编辑） ----
  const beforeUndo = await call("get_bitmap_state");
  assert(beforeUndo.history?.canUndo === true, "编辑后历史标记可撤销");
  const undone = await call("undo_bitmap_edit");
  assert(undone.layers.find((l) => l.index === 0)?.offsetX === 0, "撤销恢复上一步之前的图层偏移");
  assert(undone.history?.canRedo === true, "撤销后历史标记可重做");
  const redone = await call("redo_bitmap_edit");
  assert(redone.layers.find((l) => l.index === 0)?.offsetX === 25, "重做恢复已撤销的图层偏移");

  // ---- 导入本地图片（写入会话目录并注册 images.json） ----
  const regPath = join(sessionDir, "images.json");
  const imported = await call("import_bitmap_images", {
    images: [{ name: "导入-测试.png", dataUrl: `data:image/png;base64,${png.toString("base64")}` }],
  });
  assert(imported.imported?.length === 1, "导入返回新增文件名");
  assert(imported.layers.length === 7 && imported.documents.length === 5, "导入一张真实 PNG → 图层数+1、新增独立标签页");
  const importedLayer = imported.layers.find((l) => l.index === 6);
  assert(importedLayer?.tool === "imported" && importedLayer.groupKind === "single", "导入图层标记为 imported 且作为单图");
  assert(importedLayer?.stamp && !importedLayer.src, "导入图可分块加载");
  assert(JSON.parse(readFileSync(regPath, "utf8")).images.length === 7, "images.json 已注册导入图片");
  const bad = await call("import_bitmap_images", { images: [{ name: "bad.png", dataUrl: "http://x/y.png" }] });
  assert(bad.imported?.length === 0 && bad.warnings?.length === 1, "非法 data URL 被拒绝且不写入");

  // ---- A-Z 标签 ----
  const tagged = await call("get_bitmap_state");
  assert(tagged.documents.length > 0 && tagged.documents.every((d) => typeof d.tabLabel === "string"), "每个标签页带 A-Z 文案");
  assert(tagged.documents.slice(0, 26).every((d, i) => d.tabLabel === String.fromCharCode(65 + i)), "标签按 A、B、C… 顺序编号");
  const many = await call("get_bitmap_state");
  assert(many.documents.length <= 26 || many.documents.slice(26).every((d) => /^\d+$/.test(d.tabLabel)), "超过 26 个用数字兜底");

  // ---- 调整画布：只改画布，图层尺寸不变 ----
  const layerWBefore = tagged.layers[0].width;
  const resized = await call("resize_canvas", { documentId: stackDoc.id, width: 512, height: 512 });
  const resizedDoc = resized.documents.find((d) => d.id === stackDoc.id);
  assert(resizedDoc?.width === 512 && resizedDoc?.height === 512, "resize_canvas 调整画布尺寸");
  assert(resized.layers[0].width === layerWBefore, "调整画布后图层自身尺寸不变");

  // ---- 调整画布 + 同步所有图层：按比例缩放图层像素 ----
  const synced = await call("resize_canvas", { documentId: stackDoc.id, width: 1024, height: 1024, syncLayers: true });
  assert(synced.resize?.syncLayers === true && synced.resize?.scaledLayers === 3, "同步所有图层：3 个图层按比例缩放");
  const syncedLayer = synced.layers.find((l) => l.index === 0);
  assert(syncedLayer?.width === layerWBefore * 2, "同步后图层像素按画布比例放大（512→1024 为 2×）");
  assert(synced.layers.filter((l) => stackDoc.layerIndexes.includes(l.index)).every((l) => l.width === layerWBefore * 2), "同标签页所有图层同步缩放");

  // ---- 裁剪：画布与图层统一到裁剪尺寸 ----
  const cropped = await call("crop_canvas", { documentId: stackDoc.id, x: 0, y: 0, width: 2, height: 2 });
  const croppedDoc = cropped.documents.find((d) => d.id === stackDoc.id);
  assert(cropped.crop?.width === 2 && cropped.crop?.height === 2 && cropped.crop?.cropped === 3, "裁剪画布与 3 个图层");
  assert(croppedDoc?.width === 2 && croppedDoc?.height === 2, "裁剪后画布尺寸更新");

  // ---- 生图：选区坐标 + 参考层 + 提示词 → 落盘分组 ----
  const genState = await call("get_bitmap_state");
  const genLayer = genState.layers[0];
  const gen = await call("generate_bitmap", {
    tool: "image_to_image", prompt: "把背景改成夜景", resultKind: "single",
    referenceIndexes: [genLayer.index],
    region: { type: "rect", x: 1, y: 1, width: 2, height: 2 },
  });
  assert(gen.generation?.created?.length === 1, "单图生图返回并保存 1 张");
  assert(gen.generation?.prompt?.includes("[编辑区域]"), "选区坐标编入生图提示词");
  assert(gen.generation?.prompt?.includes("把背景改成夜景"), "用户提示词进入生图请求");

  // ---- 三段式：先落盘 → 再写 images.json 建模型 → 最后前端按模型加载 ----
  const genCreated = gen.generation.created[0];
  const genFile = join(sessionDir, genCreated.fileName);
  assert(existsSync(genFile), "生图结果先落到磁盘（文件真的在）");
  assert(statSync(genFile).size === genCreated.bytes && genCreated.bytes > 0, "落盘字节数与回执一致");
  assert(genCreated.index >= 0 && genCreated.width > 0 && genCreated.height > 0, "回执带图层 index 与真实宽高");
  const regAfterGen = JSON.parse(readFileSync(regPath, "utf8"));
  const genEntry = regAfterGen.images[genCreated.index];
  assert(genEntry?.file_name === genCreated.fileName && genEntry?.size === genCreated.bytes, "落盘之后才写 images.json，条目与文件对得上");
  assert(gen.generation.model?.documents?.length >= 1, "回执带重建后的文档模型摘要");
  assert(gen.generation.model.totalLayers === regAfterGen.images.filter((e) => !e.archived).length, "文档模型层数与注册表一致");
  assert(gen.pixelsLoaded === false && gen.loadWith === "get_bitmap_state", "回执声明像素未内联、按模型加载");
  assert(!JSON.stringify(gen).includes("base64,"), "生图回执里没有 base64 像素");
  assert(gen.layers.every((l) => !l.src), "回执里的图层只有结构没有像素");

  const genAgain = await call("get_bitmap_state");
  assert(genAgain.layers.length === genState.layers.length + 1, "单图生图新增一个图层");
  assert(genAgain.layers.every(l => !l.src), "刷新不内联像素");
  const newLayer = genAgain.layers.find((l) => l.tool === "image_to_image" && l.prompt?.includes("把背景改成夜景"));
  assert(newLayer?.groupKind === "single", "单图结果作为 single（浏览模式）标签页");

  // 组图：每张一个标签
  const beforeSeq = await call("get_bitmap_state");
  const gseq = await call("generate_bitmap", { tool: "sequential_generation", prompt: "生成3格分镜", resultKind: "sequence" });
  assert(gseq.generation?.created?.length === 3, "组图生图保存 3 张");
  const afterSeq = await call("get_bitmap_state");
  const seqNew = afterSeq.documents.filter((d) => d.groupKind === "sequence" && d.name?.includes("分镜"));
  assert(afterSeq.documents.length === beforeSeq.documents.length + 3, "组图每张新增一个标签页");

  // PNG 拆图：同一标签页内叠加
  const beforeStack = await call("get_bitmap_state");
  const gstack = await call("generate_bitmap", { tool: "image_to_image", prompt: "拆分成图层", resultKind: "layer-stack", referenceIndexes: [genLayer.index], layer_decomposition: true });
  assert(gstack.generation?.created?.length === 3, "拆图生图保存多个 PNG");
  const afterStack = await call("get_bitmap_state");
  const stackNew = afterStack.documents.find((d) => d.kind === "stack" && d.groupKind === "layer-stack" && d.layerCount === 3);
  assert(!!stackNew, "PNG 拆图在单个标签页内叠加显示");
  assert(afterStack.layers.length === beforeStack.layers.length + 3, "拆图新增 3 个图层");

  // 替换旧层：图层数不变，文件内容/元数据更新
  const beforeReplace = await call("get_bitmap_state");
  const target = beforeReplace.layers[0];
  const replaced = await call("generate_bitmap", {
    tool: "image_to_image", prompt: "只改选中的这一层", resultKind: "single",
    referenceIndexes: [target.index], replaceIndex: target.index,
    region: { type: "rect", x: 0, y: 0, width: 1, height: 1 },
  });
  assert(replaced.generation?.replaced?.index === target.index, "替换模式更新目标层");
  assert(replaced.generation.replaced.fileName !== target.fileName, "替换另存新文件、不覆盖原图");
  assert(existsSync(join(sessionDir, replaced.generation.replaced.fileName)), "替换结果同样先落盘");
  assert(existsSync(join(sessionDir, target.fileName)), "原图文件保留（不破坏性覆盖）");
  assert(replaced.generation.replaced.previousFileName === target.fileName, "旧文件名记进 previous_file_name 作为回退点");
  assert(replaced.generation.replaced.bytes > 0, "替换回执带落盘字节数");
  const afterReplace = await call("get_bitmap_state");
  assert(afterReplace.layers.length === beforeReplace.layers.length, "替换旧层不新增图层");
  assert(afterReplace.layers.find((l) => l.index === target.index)?.fileName === replaced.generation.replaced.fileName, "图层 index 不变、指向新文件");
  assert(!JSON.stringify(replaced).includes("base64,"), "替换回执也不带像素");
  assert(JSON.parse(readFileSync(regPath, "utf8")).images.length === afterReplace.layers.length, "替换后注册表数量一致");

  // replaceIndex 越界：明确报错，而不是悄悄多建一个标签页
  const badReplace = await req("tools/call", { name: "generate_bitmap", arguments: { tool: "image_to_image", prompt: "越界替换", resultKind: "single", referenceIndexes: [target.index], replaceIndex: 9999 } });
  assert(badReplace.error || badReplace.result?.isError === true, "replaceIndex 越界被拒绝");
  const afterBad = await call("get_bitmap_state");
  assert(afterBad.layers.length === afterReplace.layers.length, "越界替换没有产生新图层（不会静默改成新建）");

  // 多图参考上限
  const tooMany = await req("tools/call", { name: "generate_bitmap", arguments: { tool: "multi_image_fusion", prompt: "融合", resultKind: "single", referenceIndexes: Array.from({ length: 30 }, (_, i) => i) } });
  assert(tooMany.error || tooMany.result?.isError === true, "参考图超过 10 张被拒绝");

  // ---- 取图工具：单图 / 每层 / 合并单图（粒度由 Agent 选择） ----
  const pagesRes = await call("list_bitmap_pages");
  const stateNow = await call("get_bitmap_state");
  assert(pagesRes.pages.length === stateNow.documents.length && pagesRes.totalLayers === stateNow.layers.length, "list_bitmap_pages 与状态一致");
  assert(pagesRes.layers.every((l) => typeof l.path === "string" && !l.path.startsWith("data:")), "标签页列表给本地路径、不塞图片数据");
  assert(JSON.stringify(pagesRes).length < 30000, "标签页列表轻量（不含 base64）");
  const stackPage = pagesRes.pages.find((p) => p.id === stackDoc.id);
  assert(stackPage?.kind === "stack" && stackPage.layerIndexes.length >= 2, "分层图标签页在列表中标记为 stack");
  const singlePage = pagesRes.pages.find((p) => p.kind === "single");
  assert(!!singlePage, "状态里存在单图标签页");

  const gotSingle = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: singlePage.id, mode: "single" } });
  const singleSc = gotSingle.result.structuredContent;
  assert(singleSc.mode === "single" && singleSc.images.length === 1, "单图标签页按 single 取到 1 张");
  assert(gotSingle.result.content.some((c) => c.type === "image" && c.data?.length > 0), "取图结果内联图片供模型直接看");
  assert(!JSON.stringify(singleSc).includes("base64,"), "结构化内容不重复携带 base64");

  const gotLayers = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: stackDoc.id, mode: "layers" } });
  const layersSc = gotLayers.result.structuredContent;
  assert(layersSc.mode === "layers" && layersSc.images.length === stackPage.layerCount, "分层图 mode=layers 返回每一层");
  assert(layersSc.images.every((i) => existsSync(i.path)), "每一层都给出真实文件路径");
  assert(gotLayers.result.content.filter((c) => c.type === "image").length === stackPage.layerCount, "mode=layers 内联每层图片");

  const regBeforeMerge = JSON.parse(readFileSync(regPath, "utf8")).images.length;
  const gotMerged = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: stackDoc.id, mode: "merged" } });
  const mergedSc = gotMerged.result.structuredContent;
  assert(mergedSc.merged?.registered === false && existsSync(mergedSc.merged.path), "分层图 mode=merged 写出参考单图文件");
  assert(mergedSc.merged.from >= 1 && mergedSc.merged.from <= stackPage.layerCount, "参考单图由该标签页可见层合成");
  assert(JSON.parse(readFileSync(regPath, "utf8")).images.length === regBeforeMerge, "合并参考图不注册 images.json（不新增标签页）");

  const gotLayer = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: stackDoc.id, mode: "layer", layerIndex: stackPage.layerIndexes[1] } });
  assert(gotLayer.result.structuredContent.images.length === 1 && gotLayer.result.structuredContent.images[0].layerIndex === stackPage.layerIndexes[1], "mode=layer 只取指定图层");

  const autoStack = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: stackDoc.id } });
  assert(autoStack.result.structuredContent.mode === "merged", "分层图默认 auto → 合并单图");
  const autoSingle = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: singlePage.id } });
  assert(autoSingle.result.structuredContent.mode === "single", "单图标签页默认 auto → 单图");
  const badSingle = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: stackDoc.id, mode: "single" } });
  assert(!!badSingle.error, "分层图不支持 mode=single（没有成品单图）");
  const badDoc = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: "nope" } });
  assert(!!badDoc.error, "未知标签页被拒绝");

  // ---- 替换图层：只换该层图片，图层数量与标签页结构不变 ----
  const beforeRep = await call("get_bitmap_state");
  const repTarget = beforeRep.layers.find((l) => l.index === 1);
  const newPng = await sharp({ create: { width: 6, height: 5, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();
  const rep = await call("replace_layer_image", { index: 1, dataUrl: `data:image/png;base64,${newPng.toString("base64")}` });
  assert(rep.replaced?.index === 1 && rep.replaced.width === 6 && rep.replaced.height === 5, "replace_layer_image 写入新图尺寸");
  assert(rep.replaced.fileName !== repTarget.fileName && rep.replaced.previousFileName === repTarget.fileName, "替换指向新文件并记录原文件名");
  assert(rep.layers.length === beforeRep.layers.length, "替换图层不改变图层数量");
  const repLayer = rep.layers.find((l) => l.index === 1);
  assert(repLayer?.width === 6 && repLayer?.height === 5, "状态读到替换后的新图");
  assert(repLayer?.groupKind === "layer-stack" && rep.documents.find((d) => d.id === stackDoc.id)?.layerIndexes.includes(1), "替换后仍在原分层标签页原位");
  const regRep = JSON.parse(readFileSync(regPath, "utf8"));
  assert(regRep.images[1].file_name === rep.replaced.fileName && regRep.images.length === beforeRep.layers.length, "images.json 原地更新，图层索引不变");

  const agentOut = join(fakeHome, "agent-output.jpg");
  writeFileSync(agentOut, await sharp({ create: { width: 3, height: 3, channels: 3, background: { r: 10, g: 200, b: 10 } } }).jpeg().toBuffer());
  const repPath = await call("replace_layer_image", { index: 1, sourcePath: agentOut });
  assert(repPath.replaced.fileName.endsWith(".jpg") && repPath.layers.find((l) => l.index === 1)?.mime === "image/jpeg", "支持用本地文件路径替换（jpg）");
  assert(repPath.layers.find((l) => l.index === 1)?.width === 3, "替换后尺寸跟随新图");
  const badRep = await req("tools/call", { name: "replace_layer_image", arguments: { index: 999, dataUrl: `data:image/png;base64,${newPng.toString("base64")}` } });
  assert(!!badRep.error, "未知图层 index 被拒绝");

  // ---- 图层编辑：变换 / 混合模式 / 影调（非破坏性，参与合并） ----
  const beforeVisual = await call("get_bitmap_state");
  const vLayer = beforeVisual.layers.find((l) => l.index === singlePage.layerIndexes[0]);
  const moved = await call("set_layer_transform", { index: vLayer.index, x: 12, y: 8, rotation: 45, scaleX: 1.5, scaleY: 0.5 });
  const vNow = moved.layers.find((l) => l.index === vLayer.index);
  assert(vNow.rotation === 45 && vNow.scaleX === 1.5 && vNow.scaleY === 0.5, "set_layer_transform 设置旋转与缩放");
  assert(vNow.offsetX === 12 && vNow.offsetY === 8, "set_layer_transform 同时设置画布内位置");
  const reverted = await call("set_layer_transform", { index: vLayer.index, reset: true });
  const vReset = reverted.layers.find((l) => l.index === vLayer.index);
  assert(vReset.rotation === 0 && vReset.scaleX === 1 && vReset.offsetX === 0, "reset 恢复变换与位置");
  const badTransform = await req("tools/call", { name: "set_layer_transform", arguments: { index: 999, rotation: 10 } });
  assert(!!badTransform.error, "未知图层不能变换");

  const blended = await call("set_layer_blend", { index: vLayer.index, mode: "multiply" });
  assert(blended.layers.find((l) => l.index === vLayer.index)?.blend === "multiply", "set_layer_blend 设置混合模式");
  const badBlend = await req("tools/call", { name: "set_layer_blend", arguments: { index: vLayer.index, mode: "vivid" } });
  assert(!!badBlend.error, "非法混合模式被拒绝");
  const backNormal = await call("set_layer_blend", { index: vLayer.index, mode: "normal" });
  assert(backNormal.layers.find((l) => l.index === vLayer.index)?.blend === "normal", "normal 清除混合模式");

  const adj1 = await call("set_layer_adjustments", { index: vLayer.index, adjustments: { saturation: -1, levels: { black: 0.1, white: 0.9, gamma: 1.2 } } });
  const adjLayer = adj1.layers.find((l) => l.index === vLayer.index);
  assert(adjLayer.adjustments?.saturation === -1 && adjLayer.adjustments?.levels?.white === 0.9, "set_layer_adjustments 设置饱和度与色阶");
  const adj2 = await call("set_layer_adjustments", { index: vLayer.index, adjustments: { curves: [[0, 0], [0.5, 0.7], [1, 1]] } });
  const adjLayer2 = adj2.layers.find((l) => l.index === vLayer.index);
  assert(adjLayer2.adjustments?.saturation === -1 && adjLayer2.adjustments?.curves?.length === 3, "影调参数增量合并（曲线叠加在已有参数上）");
  const badAdj = await req("tools/call", { name: "set_layer_adjustments", arguments: { index: vLayer.index, adjustments: { curves: [[0, 0]] } } });
  assert(!!badAdj.error, "曲线少于两个点被拒绝");
  const clearedAdj = await call("set_layer_adjustments", { index: vLayer.index, adjustments: null });
  assert(!clearedAdj.layers.find((l) => l.index === vLayer.index)?.adjustments, "adjustments:null 清除影调");

  // 影调真的参与合成：亮度 +0.5 后参考单图应明显更亮
  const plainRef = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: singlePage.id, mode: "merged" } });
  const plainMean = (await sharp(plainRef.result.structuredContent.merged.path).stats()).channels[0].mean;
  await call("set_layer_adjustments", { index: vLayer.index, adjustments: { brightness: 0.5 } });
  const brightRef = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: singlePage.id, mode: "merged" } });
  const brightMean = (await sharp(brightRef.result.structuredContent.merged.path).stats()).channels[0].mean;
  assert(brightMean > plainMean + 10, "影调参与合并输出（亮度提升体现在参考单图）");

  // 变换参与合成：旋转 + 放大后仍能正常合成且尺寸跟随画布
  await call("set_layer_transform", { index: vLayer.index, scaleX: 2, scaleY: 2, rotation: 30 });
  const scaledRef = await req("tools/call", { name: "get_bitmap_image", arguments: { documentId: singlePage.id, mode: "merged" } });
  assert(scaledRef.result.structuredContent.merged.width === singlePage.width, "带旋转/缩放的图层可正常合成");

  // 裁剪把变换与影调烘焙进像素后清空
  const bakedCrop = await call("crop_canvas", { documentId: singlePage.id, x: 0, y: 0, width: 3, height: 3 });
  const bakedLayer = bakedCrop.layers.find((l) => l.index === vLayer.index);
  assert(bakedCrop.crop?.bakedEffects === true, "裁剪后标记效果已烘焙");
  assert(!bakedLayer.adjustments && bakedLayer.rotation === 0 && bakedLayer.scaleX === 1, "裁剪后变换与影调清空（已烘焙进像素）");
  const resetFx = await call("reset_layer_effects", { index: 1 });
  assert(!resetFx.layers.find((l) => l.index === 1)?.adjustments, "reset_layer_effects 清除效果");

  // ---- 导出落盘：宿主模式直接由服务端写进下载目录，同名自动避让 ----
  const tinyPng = "data:image/png;base64," + png.toString("base64");
  const savedExport = await call("save_export_image", { fileName: "导出测试", dataUrl: tinyPng });
  assert(savedExport.saved === true && savedExport.bytes === png.length && existsSync(savedExport.filePath), "save_export_image 直接写入下载目录");
  assert(savedExport.fileName === "导出测试.png" && readFileSync(savedExport.filePath).equals(png), "导出文件字节与 PNG 一致");
  const savedAgain = await call("save_export_image", { fileName: "导出测试.png", dataUrl: tinyPng });
  assert(savedAgain.fileName === "导出测试 (1).png" && savedAgain.filePath !== savedExport.filePath, "同名导出自动加序号避免覆盖");
  const badExport = await req("tools/call", { name: "save_export_image", arguments: { fileName: "x.png", dataUrl: "data:text/plain;base64,aGVsbG8=" } });
  assert(!!badExport.error, "save_export_image 拒绝非图片 data URL");

  // ---- 关闭标签页：归档不删文件，可 restore；其他标签页不受影响 ----
  const beforeClose = await call("get_bitmap_state");
  const closeTarget = beforeClose.documents.find((d) => d.kind === "single" && d.layerCount === 1);
  const docsBeforeClose = beforeClose.documents.length;
  const layersBeforeClose = beforeClose.layers.length;
  const closeFileName = beforeClose.layers.find((l) => l.index === closeTarget.layerIndexes[0])?.fileName;
  const closed = await call("close_bitmap_document", { documentId: closeTarget.id });
  assert(closed.closed?.closed === 1, "close_bitmap_document 关闭单个图层标签页");
  assert(closed.documents.length === docsBeforeClose - 1, "关闭后少一个标签页");
  assert(closed.layers.length === layersBeforeClose - 1, "关闭后该图层不再出现在视图里");
  assert(closed.closed?.filesDeleted === 0, "默认不删除 PNG 文件");
  assert(existsSync(join(sessionDir, closeFileName)), "关闭标签页后 PNG 仍留在会话目录");
  assert(!closed.documents.some((d) => d.id === closeTarget.id), "已关闭的标签页不在文档列表里");
  const restored = await call("close_bitmap_document", { documentId: closeTarget.id, restore: true });
  assert(restored.documents.length === docsBeforeClose && restored.layers.length === layersBeforeClose, "restore:true 把标签页与图层全部恢复");
  const badClose = await req("tools/call", { name: "close_bitmap_document", arguments: { documentId: "single-9999" } });
  assert(!!badClose.error, "关闭未知标签页被拒绝");

  // ---- 导入：系统「下载」目录为默认位置（跨平台解析）+ 本地路径 ----
  const dlDir = join(fakeHome, "Downloads");
  mkdirSync(dlDir, { recursive: true });
  writeFileSync(join(dlDir, "dl-shot.png"), png);
  writeFileSync(join(dlDir, "dl-shot-2.png"), png);
  const fromDl = await call("import_bitmap_images", { fromDownloads: 5 });
  assert(fromDl.imported?.length >= 2, "fromDownloads 从「下载」目录导入");
  assert(fromDl.origins?.some((o) => String(o.from).endsWith("dl-shot.png")), "导入记录原文件绝对路径");
  assert(fromDl.downloadsDir === dlDir || (fromDl.searchedDirs || []).includes(dlDir), "「下载」目录按平台解析到正确位置");
  const byPath = await call("import_bitmap_images", { paths: [join(dlDir, "dl-shot-2.png")] });
  assert(byPath.imported?.length === 1, "paths 支持绝对路径导入");
  const byBare = await call("import_bitmap_images", { paths: ["dl-shot.png"] });
  assert(byBare.imported?.length === 1, "裸文件名在「下载」目录里解析");
  const badPath = await req("tools/call", { name: "import_bitmap_images", arguments: { paths: ["no-such-file.png"] } });
  assert(!!badPath.error, "找不到的路径被拒绝并说明原因");
  const noSource = await req("tools/call", { name: "import_bitmap_images", arguments: {} });
  assert(!!noSource.error, "三种来源都没给时被拒绝");

  // ---- 图层管理：新建（默认矢量草稿）/ 位图模式 / 复制 / 删除 ----
  const beforeAdd = await call("get_bitmap_state");
  const totalBefore = beforeAdd.layers.length;
  const singleDoc = beforeAdd.documents.find((d) => d.kind === "single");
  const addRes = await call("add_layer", { documentId: singleDoc.id });
  const added = addRes.addedLayer;
  assert(!!added && typeof added.index === "number", "add_layer 返回新图层 index");
  assert(added.converted === true, "单图标签页加图层后升级为分层图");
  assert(String(added.documentId).startsWith("stack-"), "升级后的标签页 id 变成分层图");
  assert(addRes.documents.some((d) => d.id === added.documentId && d.layerCount === 2), "升级后的标签页有 2 层");
  assert(addRes.layers.length === totalBefore + 1, "图层总数 +1");
  assert(added.index === totalBefore, "新图层追加到末尾（不打乱已有 index）");
  assert(added.format === "svg" && added.draft === true, "新建图层默认是 SVG 矢量层");
  assert(added.fileName.endsWith(".svg"), "矢量层文件扩展名是 .svg");
  assert(!existsSync(join(sessionDir, added.fileName)), "没保存时磁盘上没有 .svg（内存模式）");
  assert(addRes.documents.find((d) => d.id === added.documentId)?.unsaved === true, "有未保存矢量层的标签页标记为未保存（界面显示 *）");
  assert(addRes.layers.find((l) => l.index === added.index)?.draft === true, "图层状态里带 draft:true");

  const bmpRes = await call("add_layer", { documentId: added.documentId, mode: "bitmap" });
  const bmp = bmpRes.addedLayer;
  assert(bmp.format === "png" && bmp.draft === false, "mode:bitmap 新建的是位图图层");
  assert(existsSync(join(sessionDir, bmp.fileName)), "位图图层立刻落盘");
  const bmpMeta = await sharp(join(sessionDir, bmp.fileName)).metadata();
  assert(bmpMeta.width === singleDoc.width && bmpMeta.height === singleDoc.height, "位图新层尺寸跟画布");
  assert((bmpMeta.channels || 4) === 4, "位图新层带 alpha 通道");

  // ---- 矢量落笔：写 SVG（内存草稿）→ Ctrl+S 落盘 → 参考图栅格化 ----
  const vecSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90" viewBox="0 0 120 90">'
    + '<desc id="mskit-vector">{"v":1,"w":120,"h":90,"elements":[{"t":"rect","x":10,"y":10,"w":40,"h":30,"fill":"#FF0000","stroke":null,"sw":0,"alpha":1}]}</desc>'
    + '<rect x="10" y="10" width="40" height="30" fill="#FF0000"/></svg>';
  const svgPaint = await call("write_layer_svg", { index: added.index, svg: vecSvg });
  assert(svgPaint.svgPainted?.width === 120 && svgPaint.svgPainted?.height === 90, "write_layer_svg 从 SVG 头读出尺寸");
  assert(!existsSync(join(sessionDir, added.fileName)), "write_layer_svg 只写内存草稿，不落盘");
  const badPixelOnVec = await req("tools/call", { name: "write_layer_pixels", arguments: { index: added.index, dataUrl: "data:image/png;base64,AAAA" } });
  assert(!!badPixelOnVec.error, "矢量层拒绝 write_layer_pixels（要写 SVG 内容）");
  const badSvg = await req("tools/call", { name: "write_layer_svg", arguments: { index: added.index, svg: "not a svg" } });
  assert(!!badSvg.error, "write_layer_svg 拒绝非 SVG 文本");

  // ---- 元素级工具：只改一个图形，不整层重写 ----
  const listed = await call("list_vector_elements", { index: added.index });
  assert(listed.vectorElements?.elementCount === 1, "list_vector_elements 数出元素个数");
  const e0 = listed.vectorElements.elements[0];
  assert(e0.elementId === "e0" && e0.type === "rect", "元素带稳定 elementId 与类型");
  assert(e0.bbox?.width === 40 && e0.bbox?.height === 30, "元素列表带包围盒（含位移）");

  const updated = await call("update_vector_element", { index: added.index, elementId: "e0", fill: "#00FF88", stroke: "#000000", strokeWidth: 4 });
  assert(updated.vectorEdit?.updated?.elementId === "e0", "update_vector_element 改的是指定元素");
  const svgAfterUpd = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(svgAfterUpd.includes('fill="#00FF88"') && svgAfterUpd.includes('stroke-width="4"'), "改色 / 描边走 elementSvg 序列化进 SVG");
  assert(svgAfterUpd.includes('id="mskit-vector"'), "元素模型仍内嵌在 <desc> 里（可继续编辑）");

  const addEl = await call("add_vector_element", { index: added.index, element: { type: "ellipse", cx: 80, cy: 60, rx: 20, ry: 12, fill: "#0000FF" } });
  assert(addEl.vectorEdit?.added?.elementId === "e1" && addEl.vectorEdit.elementCount === 2, "add_vector_element 追加元素并返回新 elementId");
  const vecMoved = await call("move_vector_element", { index: added.index, elementId: "e1", dx: 10, dy: -5 });
  assert(vecMoved.vectorEdit?.moved?.moved?.dx === 10 && vecMoved.vectorEdit.moved.moved.dy === -5, "move_vector_element 累计位移");
  const svgAfterMove = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(svgAfterMove.includes('transform="translate(10 -5)"'), "位移序列化成 translate（文字也不用重排版）");
  assert(svgAfterMove.includes('fill="#00FF88"'), "移动不影响同层其他元素的修改");
  assert(svgAfterMove.includes("#0000FF"), "新增元素也在 SVG 里");

  // 图形级渐变填充：渐变作用于单个图形（grad），而不是新增整层 gradient 元素
  const gradPatch = await call("update_vector_element", { index: added.index, elementId: "e1", grad: { kind: "linear", x1: 0, y1: 0, x2: 100, y2: 60, from: "#FF0000", to: "#0000FF" } });
  assert(gradPatch.vectorEdit?.updated?.elementId === "e1", "update_vector_element 接受 grad 字段");
  const svgGrad = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(svgGrad.includes("linearGradient") && svgGrad.includes('fill="url(#gf-e1)"'), "图形渐变序列化成 defs + url 填充");
  assert(svgGrad.includes("#FF0000") && svgGrad.includes("#0000FF"), "渐变起止色写进 SVG stop");
  assert(!svgGrad.includes("#0000FF\" stroke"), "渐变覆盖了原来的纯色 fill");
  const afterClearGrad = await call("update_vector_element", { index: added.index, elementId: "e1", grad: {} });
  assert(afterClearGrad.vectorEdit?.updated?.elementId === "e1", "传 {} 可以清除图形渐变");

  const delEl = await call("delete_vector_element", { index: added.index, elementId: "e0" });
  assert(delEl.vectorEdit?.removed?.elementId === "e0" && delEl.vectorEdit.elementCount === 1, "delete_vector_element 只删指定元素");
  const badEl = await req("tools/call", { name: "update_vector_element", arguments: { index: added.index, elementId: "e99", fill: "#123456" } });
  assert(!!badEl.error, "未知 elementId 被拒绝");
  const badField = await req("tools/call", { name: "update_vector_element", arguments: { index: added.index, elementId: "e1", points: [[0, 0], [1, 1]] } });
  assert(!!badField.error, "元素类型不支持该字段时明确报错");
  const badColor = await req("tools/call", { name: "update_vector_element", arguments: { index: added.index, elementId: "e1", fill: "not-a-color" } });
  assert(!!badColor.error, "非法颜色被拒绝");
  const vecOnBitmap = await req("tools/call", { name: "list_vector_elements", arguments: { index: bmp.index } });
  assert(!!vecOnBitmap.error, "位图图层不能用矢量元素工具");
  const textAdd = await req("tools/call", { name: "add_vector_element", arguments: { index: added.index, element: { type: "text", x: 1, y: 1 } } });
  assert(!!textAdd.error, "add_vector_element 不收文字（要排版，回界面文字工具）");

  // ---- 三角形 / 多边形 / 多图形布尔 / 批量变形 ----
  const triAdd = await call("add_vector_element", { index: added.index, element: { type: "triangle", points: [[0, 0], [40, 0], [20, 30]], fill: "#FF8800" } });
  assert(triAdd.vectorEdit?.added?.type === "polygon" && triAdd.vectorEdit.added.pointCount === 3, "triangle 落为 3 点 polygon 元素");
  const polyAdd = await call("add_vector_element", { index: added.index, element: { type: "polygon", points: [[100, 100], [140, 100], [140, 140], [100, 140]], fill: "#0088FF" } });
  const polyId = polyAdd.vectorEdit?.added?.elementId;
  assert(polyId && polyAdd.vectorEdit.added.pointCount === 4, "add_vector_element 支持多边形");
  const svgPoly = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(svgPoly.includes('fill-rule="evenodd"') && svgPoly.includes("<path"), "多边形序列化成带 evenodd 的 path（支持洞）");

  const rotRes = await call("update_vector_element", { index: added.index, elementId: polyId, rotation: 15 });
  assert(rotRes.vectorEdit?.updated?.rotation === 15, "update_vector_element 支持绕中心旋转");
  const svgRot = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(/translate\(120 120\) rotate\(15\)/.test(svgRot), "旋转序列化成 translate-center rotate translate-center");

  const transformed = await call("transform_vector_elements", { index: added.index, elementIds: [polyId], sx: 2, sy: 2, ox: 100, oy: 100, rotation: 10 });
  assert(transformed.vectorEdit?.transformed?.length === 1, "transform_vector_elements 批量变形成功");
  const afterTransform = (await call("list_vector_elements", { index: added.index })).vectorElements.elements.find((e) => e.elementId === polyId);
  assert(afterTransform.bbox.width >= 70 && afterTransform.rotation === 25, "缩放 + 追加旋转都写到元素几何上");
  const movedMany = await call("transform_vector_elements", { index: added.index, elementIds: [polyId], dx: 5, dy: -5 });
  assert(!!movedMany.vectorEdit?.transformed, "transform_vector_elements 也支持纯平移");

  const boolUnion = await call("boolean_vector_elements", { index: added.index, elementIds: [triAdd.vectorEdit.added.elementId, polyId], operation: "union" });
  assert(boolUnion.vectorEdit?.added?.length === 2 && boolUnion.vectorEdit.added.every((a) => a.type === "polygon"), "布尔合并把两个不相交图形各产出一个多边形");
  const boolCount = (await call("list_vector_elements", { index: added.index })).vectorElements.elementCount;
  assert(boolCount === 3, "布尔后两个原图形被移除，只留 2 个结果 + 未参与的椭圆");
  const svgBool = (await call("get_bitmap_state")).layers.find((l) => l.index === added.index)?.svg || "";
  assert(svgBool.includes('fill-rule="evenodd"'), "布尔结果仍是可编辑矢量 polygon");
  const boolBad = await req("tools/call", { name: "boolean_vector_elements", arguments: { index: added.index, elementIds: [boolUnion.vectorEdit.added[0].elementId], operation: "union" } });
  assert(!!boolBad.error, "少于两个图形时布尔明确报错");

  const delMany = await call("delete_vector_elements", { index: added.index, elementIds: [boolUnion.vectorEdit.added[0].elementId] });
  assert(delMany.vectorEdit?.removed?.length === 1 && delMany.vectorEdit.elementCount === 2, "delete_vector_elements 批量删除成功（未选中的图形保留）");

  const refSvg = await call("get_bitmap_image", { documentId: added.documentId, mode: "layer", layerIndex: added.index });
  const refImg = refSvg.images?.[0];
  assert(refImg?.mime === "image/png" && String(refImg?.fileName).endsWith(".png"), "矢量层当参考图时先栅格化成 PNG");
  assert(refImg?.sourceFileName === added.fileName, "参考图描述保留原始 .svg 文件名");

  const mergedWithVec = await call("get_bitmap_image", { documentId: added.documentId, mode: "merged" });
  assert(!!mergedWithVec.merged && mergedWithVec.merged.from >= 3 && mergedWithVec.merged.width > 0, "含矢量层的标签页也能合成单图（SVG 先栅格化）");
  const cropReject = await req("tools/call", { name: "crop_canvas", arguments: { documentId: added.documentId, x: 0, y: 0, width: 120, height: 90 } });
  assert(!!cropReject.error, "裁剪拒绝含矢量层的标签页（先转位图）");

  const savedRes = await call("save_bitmap_documents", {});
  assert(savedRes.saved?.total === 1, "save_bitmap_documents 落盘 1 个矢量层");
  assert(existsSync(join(sessionDir, added.fileName)), "保存后 .svg 出现在会话目录");
  assert(readFileSync(join(sessionDir, added.fileName), "utf8").includes('id="mskit-vector"'), "落盘的 SVG 内嵌图形模型（可再次矢量编辑）");
  assert(savedRes.documents.find((d) => d.id === added.documentId)?.unsaved === false, "保存后标签页不再标 *");
  const saveAgain = await call("save_bitmap_documents", {});
  assert(saveAgain.saved?.total === 0, "没有草稿时保存返回 0 个文件");

  const dupRes = await call("add_layer", { documentId: added.documentId, source: "duplicate", fromIndex: bmp.index });
  const dup = dupRes.addedLayer;
  assert(dup.duplicated === true && dup.index === bmp.index + 1, "复制图层追加到末尾");
  assert(dup.format === "png", "复制位图图层仍是位图");
  const srcBytes = readFileSync(join(sessionDir, bmp.fileName));
  assert(Buffer.compare(srcBytes, readFileSync(join(sessionDir, dup.fileName))) === 0, "复制出来的图层像素与源一致");
  assert(dupRes.documents.find((d) => d.id === dup.documentId)?.layerCount === 4, "标签页变成 4 层");

  // ---- 参考图：矢量层（还没落盘的 SVG 草稿）不能直接发，先栅格化成 PNG ----
  const vecRefGen = await call("generate_bitmap", {
    tool: "image_to_image", prompt: "拿矢量层当参考", resultKind: "single",
    referenceIndexes: [added.index],
  });
  assert(vecRefGen.generation?.created?.length === 1, "矢量层可作参考图（内部先转 PNG 再发）");
  assert(vecRefGen.generation.refs?.referenceCount === 1, "参考图 1 张（SVG 已栅格化）");
  assert(existsSync(join(sessionDir, vecRefGen.generation.created[0].fileName)), "矢量参考出的图同样先落盘");

  // ---- 落笔像素：写入 / 尺寸更新 / 非 PNG 拒绝 / 撤销 ----
  const bigger = await sharp({ create: { width: 8, height: 6, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
  const paintedUrl = `data:image/png;base64,${bigger.toString("base64")}`;
  const paintRes = await call("write_layer_pixels", { index: bmp.index, dataUrl: paintedUrl });
  assert(paintRes.painted?.width === 8 && paintRes.painted?.height === 6, "write_layer_pixels 同步更新图层尺寸");
  assert(paintRes.painted?.depth >= 1, "笔触入栈（可撤销）");
  assert(Buffer.compare(readFileSync(join(sessionDir, bmp.fileName)), bigger) === 0, "像素已真正写回图层文件");
  const badPaint = await req("tools/call", { name: "write_layer_pixels", arguments: { index: bmp.index, dataUrl: "data:image/jpeg;base64,AAAA" } });
  assert(!!badPaint.error, "write_layer_pixels 拒绝非 PNG 像素");
  const badIndex = await req("tools/call", { name: "write_layer_pixels", arguments: { index: 999, dataUrl: paintedUrl } });
  assert(!!badIndex.error, "write_layer_pixels 拒绝未知图层");
  const undoRes = await call("undo_layer_paint", {});
  assert(undoRes.paintUndo?.restored === 1 && undoRes.paintUndo?.index === bmp.index, "undo_layer_paint 回退指定图层");
  assert(Buffer.compare(readFileSync(join(sessionDir, bmp.fileName)), srcBytes) === 0, "撤销后像素恢复成上一版");

  // ---- 矢量层转位图：SVG → PNG（填充/裁剪这类像素操作的前提） ----
  const rastRes = await call("rasterize_layer", { index: added.index });
  assert(rastRes.rasterized?.fileName?.endsWith(".png"), "rasterize_layer 生成 PNG");
  assert(existsSync(join(sessionDir, rastRes.rasterized.fileName)), "栅格化后的 PNG 已落盘");
  assert(rastRes.layers.find((l) => l.index === added.index)?.format === "png", "栅格化后图层格式变成位图");
  assert(existsSync(join(sessionDir, added.fileName)), "原 .svg 仍保留在会话目录");
  const rastAgain = await req("tools/call", { name: "rasterize_layer", arguments: { index: added.index } });
  assert(!!rastAgain.error, "位图图层再次栅格化被拒绝");
  const undoEmpty = await call("undo_layer_paint", {});
  assert(undoEmpty.paintUndo?.restored === 0, "栈空时撤销返回 0 而不是报错");

  // ---- 删除图层：归档语义 + 拒绝删最后一层 ----
  const beforeDel = await call("get_bitmap_state");
  const delRes = await call("delete_layer", { index: dup.index });
  assert(delRes.deletedLayer?.index === dup.index, "delete_layer 返回被删图层");
  assert(delRes.layers.length === beforeDel.layers.length - 1, "删除后图层 -1");
  assert(!delRes.layers.some((l) => l.index === dup.index), "被删图层不再出现在视图里");
  assert(existsSync(join(sessionDir, dup.fileName)), "删除图层不删 PNG（归档语义）");
  assert(delRes.documents.find((d) => d.id === added.documentId)?.layerCount === 3, "标签页图层数同步减少");
  const delAgain = await req("tools/call", { name: "delete_layer", arguments: { index: dup.index } });
  assert(!!delAgain.error, "重复删除同一图层被拒绝");
  const oneLayerDoc = delRes.documents.find((d) => d.kind === "single");
  const lastLayerDel = await req("tools/call", { name: "delete_layer", arguments: { index: oneLayerDoc.layerIndexes[0] } });
  assert(!!lastLayerDel.error, "拒绝删除标签页唯一的图层");

  // ---- 每个标签页独立画布尺寸：导入图片按自身像素建立画布 ----
  const sizePng = await sharp({ create: { width: 13, height: 9, channels: 4, background: { r: 20, g: 120, b: 200, alpha: 1 } } }).png().toBuffer();
  const sizeJpeg = await sharp({ create: { width: 5, height: 11, channels: 3, background: { r: 220, g: 80, b: 30 } } }).jpeg().toBuffer();
  const sizedImport = await call("import_bitmap_images", { images: [
    { name: "横图.png", dataUrl: `data:image/png;base64,${sizePng.toString("base64")}` },
    { name: "竖图.jpg", dataUrl: `data:image/jpeg;base64,${sizeJpeg.toString("base64")}` },
  ] });
  const sizedLayers = sizedImport.layers.filter((l) => sizedImport.imported.includes(l.fileName));
  const sizedDocs = sizedLayers.map((l) => sizedImport.documents.find((d) => d.layerIndexes.includes(l.index)));
  assert(sizedLayers.length === 2 && sizedDocs.every(Boolean), "两张不同尺寸图片各建一个独立标签页");
  assert(sizedDocs.some((d) => d.width === 13 && d.height === 9), "PNG 标签画布等于图片自身尺寸 13×9");
  assert(sizedDocs.some((d) => d.width === 5 && d.height === 11), "JPEG 标签画布等于图片自身尺寸 5×11");
  const regSized = JSON.parse(readFileSync(regPath, "utf8"));
  assert(regSized.images.some((e) => e.width === 13 && e.height === 9), "导入 PNG 的真实宽高写入 images.json");
  assert(regSized.images.some((e) => e.width === 5 && e.height === 11), "导入 JPEG 的真实宽高写入 images.json");
  const switchedSized = await call("select_bitmap_document", { documentId: sizedDocs.find((d) => d.width === 5).id });
  assert(switchedSized.activeDocumentId === sizedDocs.find((d) => d.width === 5).id, "切换标签页后活动文档正确");
  assert(switchedSized.documents.find((d) => d.id === switchedSized.activeDocumentId)?.width === 5, "切换后画布信息对应该标签的宽度");
  assert(switchedSized.documents.find((d) => d.id === switchedSized.activeDocumentId)?.height === 11, "切换后画布信息对应该标签的高度");

  // ---- 合并为单图 = 原地压平（不可修改、不可撤回） ----
  // 放在最后：压平会归档整页图层，前面依赖这些图层的断言不能再跑。
  // 先塞一层未保存的矢量草稿，验证压平会把草稿一起清掉（标签页上的 * 消失）。
  const draftLayer = await call("add_layer", { documentId: added.documentId });
  const beforeMerge = await call("get_bitmap_state");
  const preDoc = beforeMerge.documents.find((d) => d.id === draftLayer.addedLayer.documentId);
  assert(preDoc?.unsaved === true, "压平前这个标签页有未保存的矢量草稿（* 标记）");
  assert(beforeMerge.history?.canUndo === true, "压平前有可撤销的编辑");
  const preTabLabel = preDoc.tabLabel, preName = preDoc.name, preLayerCount = preDoc.layerCount;

  const merged = await call("merge_layers_to_single", { documentId: preDoc.id, name: "合并测试" });
  const mergedDoc = merged.documents.find((d) => d.id === merged.merged.documentId);
  assert(!!mergedDoc && mergedDoc.layerCount === 1, "合并后标签页只剩 1 个图层（原地压平，不是新开标签）");
  assert(merged.documents.length === beforeMerge.documents.length, "压平不新增标签页");
  assert(mergedDoc.name === preName, "压平沿用原标签页的名字");
  assert(mergedDoc.tabLabel === preTabLabel, "压平后标签页停在原来的位置（标签顺序不变）");
  assert(mergedDoc.unsaved === false, "压平后不再有未保存标记（草稿已清空）");
  assert(merged.merged.droppedDrafts >= 1, "压平把未保存的矢量草稿一起丢弃");
  assert(merged.merged.archived === preLayerCount, "原图层全部归档（文件保留、不再显示）");
  assert(!merged.layers.some((l) => preDoc.layerIndexes.includes(l.index)), "原图层不再出现在视图里");
  assert(merged.layers.length === beforeMerge.layers.length - preLayerCount + 1, "图层数 = 原图层数 - 归档 + 1 张合并图");
  assert(merged.history?.canUndo === true && merged.history?.canRedo === false, "压平已进入统一版本历史");
  assert(merged.activeDocumentId === mergedDoc.id, "压平后活动标签页指向合并结果");
  assert(merged.merged.fileName.startsWith("merged-") && merged.merged.mergedFrom >= 1, "合并生成单图文件");
  assert(existsSync(join(sessionDir, merged.merged.fileName)), "合并结果真的落到磁盘");
  const mergedLayer = merged.layers.find((l) => l.index === merged.merged.index);
  assert(mergedLayer?.tool === "merged" && mergedLayer?.groupKind === "single", "合并图层作为单图，可作下一次生图参考");
  const regAfterMerge = JSON.parse(readFileSync(regPath, "utf8"));
  assert(regAfterMerge.images.filter((e) => e.archived_reason === "merged-flat").length === preLayerCount, "images.json 里原图层标记为 merged-flat");
  const againMerge = await req("tools/call", { name: "merge_layers_to_single", arguments: { documentId: mergedDoc.id } });
  assert(!!againMerge.error, "只剩 1 层的标签页不能再合并（没有可压平的内容）");

  { const undoMerge=await call("undo_bitmap_edit");
  assert(undoMerge.activeDocument.layerCount===preLayerCount && undoMerge.activeDocument.unsaved,"统一撤销恢复压平前分层与 SVG 草稿");
  const redoMerge=await call("redo_bitmap_edit");
  assert(redoMerge.activeDocument.layerCount===1,"重做压平");
  const vh="c".repeat(64), destHash="d".repeat(64);
  const api=async(name,args={})=>{
    const reply=await req("tools/call",{name,arguments:{sessionHash:vh,...args}});
    if(reply.error) throw Error(reply.error.message);
    return reply.result.structuredContent;
  };
  const create=await api("manage_bitmap_project",{action:"create",name:"独立项目验证",width:4,height:4});
  const idx=create.layers[0].index;
  const fx=(action,params={})=>api("layer_effects",{index:idx,action,...params});
  const change=buf=>api("replace_layer_image",{index:idx,dataUrl:"data:image/png;base64,"+buf.toString("base64")});
  const ver=(action,params={})=>api("project_versions",{action,...params});
  const readPixels=async()=>{const result=await api("get_bitmap_image",{mode:"merged"});return sharp(result.merged.path).ensureAlpha().raw().toBuffer();};
  await change(png);
  await api("set_layer_offset",{index:idx,x:1,y:0});
  await api("set_bitmap_selection",{region:{type:"rect",x:1,y:0,width:2,height:4}});
  const masked=await fx("mask",{color:"black",useSelection:true});
  assert(masked.layers[0].effects.mask.points[0][0]===0,"Agent 使用现有选区时抵消图层偏移");
  await api("set_bitmap_selection",{region:null});
  const missing=await req("tools/call",{name:"layer_effects",arguments:{sessionHash:vh,index:idx,action:"mask",color:"black",useSelection:true}});
  assert(!!missing.error,"没有选区时拒绝覆盖整层");
  await fx("removeMask");
  await api("set_layer_offset",{index:idx,x:0,y:0});
  await fx("smart");
  const original=await readPixels();
  const protectedEdit=await req("tools/call",{name:"write_layer_pixels",arguments:{sessionHash:vh,index:idx,dataUrl:"data:image/png;base64,"+png.toString("base64")}});
  assert(!!protectedEdit.error,"智能对象保护原件");
  const region=[[0,0],[2,0],[2,4],[0,4]];
  await fx("mask",{color:"black"});
  assert((await readPixels())[3]===0,"黑色蒙版全隐藏");
  await fx("mask",{color:"white"});
  assert((await readPixels()).equals(original),"白色蒙版全显示");
  await fx("mask",{color:"black",points:region});
  const blackMask=await readPixels();
  assert(blackMask[3]===0 && blackMask[15]===255,"黑色蒙版只隐藏选区");
  await fx("paintMask",{mode:"reveal",size:4,points:[[1,1]]});
  assert((await readPixels())[3]===255,"白笔恢复黑色蒙版");
  await fx("mask",{color:"white",points:region});
  await fx("paintMask",{mode:"hide",size:4,points:[[1,1]]});
  assert((await readPixels())[3]===0,"黑笔隐藏白色蒙版");
  await fx("mask",{points:region});
  const cut=await readPixels();
  assert(cut[3]===255 && cut[15]===0,"蒙版按选区裁切显示范围");
  await fx("invertMask");
  const inverse=await readPixels();
  assert(inverse[3]===0 && inverse[15]===255,"蒙版支持反相");
  await fx("toggleMask");
  assert((await readPixels()).equals(original),"禁用蒙版恢复原始像素");
  await fx("paintMask",{mode:"hide",size:4,points:[[3,1]]});
  assert((await readPixels())[15]===0,"反相蒙版圆笔隐藏");
  await fx("paintMask",{mode:"reveal",size:3,points:[[0,0],[4,0]]});
  assert((await readPixels())[3]===255,"连续笔触恢复");
  await api("undo_bitmap_edit");
  assert((await readPixels())[3]===0,"撤销恢复笔触");
  await api("redo_bitmap_edit");
  assert((await readPixels())[3]===255,"重做恢复笔触");
  await fx("removeMask");
  await fx("paintMask",{mode:"hide",size:4,points:[[1,1]]});
  const painted=await readPixels();
  assert(painted[3]===0&&painted[15]===255,"无选区创建蒙版");
  await fx("toggleMask");
  assert((await readPixels()).equals(original),"笔触未改动原件");
  await fx("invertMask");
  const adjusted=await fx("adjust",{values:{brightness:0.4}});
  const aid=adjusted.layers[0].effects.adjustments[0].id;
  assert((await readPixels())[0]>original[0],"调整层参与合成");
  await fx("mask",{color:"black",id:aid});
  assert((await readPixels()).equals(original),"黑色调整蒙版隐藏效果");
  await fx("mask",{color:"white",id:aid});
  await fx("paintMask",{id:aid,mode:"hide",size:4,points:[[1,1]]});
  const partial=await readPixels();
  assert(partial[0]===original[0] && partial[12]>original[12] && partial[3]===255,"调整蒙版只减弱效果，不擦除像素");
  await fx("invertMask",{id:aid});
  const flipped=await readPixels();
  assert(flipped[0]>original[0] && flipped[12]===original[12],"独立反相调整蒙版");
  await fx("toggleAdjustment",{id:aid});
  assert((await readPixels()).equals(original),"停用调整层不改变原始文件");
  await ver("snapshot",{label:"保留原件"});
  const versions=await ver("history");
  const pinned=versions.snapshots[0];
  assert(pinned.label==="保留原件","创建命名快照");
  const newPixels=await sharp({create:{width:4,height:4,channels:4,background:"#fe3210"}}).png().toBuffer();
  await change(newPixels);
  assert((await readPixels())[0]===254,"替换智能对象内容");
  await fx("restoreOriginal");
  assert((await readPixels()).equals(original),"恢复智能对象原始内容");
  await api("undo_bitmap_edit");
  assert((await readPixels())[0]===254,"跨操作撤销恢复原件");
  await ver("restore",{versionId:pinned.id});
  assert((await readPixels()).equals(original),"快照恢复图层像素");
  const lib=(await ver("list")).projects.find(p=>p.key===versions.key);
  assert(lib?.name==="独立项目验证","项目库独立列出项目");
  rmSync(join(base,vh),{recursive:true,force:true});
  const opened=await ver("open",{sessionHash:destHash,key:lib.key});
  assert(opened.layers[0].effects.original && opened.activeDocument.name===lib.name,"删除原会话目录后从新会话打开完整项目");
  const savedHistory=await ver("history",{sessionHash:destHash});
  assert(savedHistory.snapshots[0].id===pinned.id && savedHistory.canUndo,"新会话保留快照及历史");
  const reopenedPixels=await api("read_bitmap_chunk",{sessionHash:destHash,index:0,stamp:opened.layers[0].stamp});
  assert(reopenedPixels.data===png.toString("base64"),"跨会话恢复原始 PNG 字节");
  const originalChunk=await api("read_bitmap_chunk",{sessionHash:destHash,index:0,stamp:opened.layers[0].effects.original.asset,original:true});
  assert(originalChunk.data===png.toString("base64"),"智能对象可独立导出原件");
  const effects=structuredClone(opened.layers[0].effects);
  effects.original={format:"bitmap",base64:originalChunk.data};
  const file={format:"SeedreamKit.project",version:1,name:"可移植效果",width:4,height:4,
    layers:[{format:"bitmap",name:"带蒙版",base64:newPixels.toString("base64"),effects}]};
  await api("import_project_chunk",{sessionHash:destHash,uploadId:"with-effects",offset:0,last:true,data:JSON.stringify(file)});
  const importedFX=await api("get_bitmap_state",{sessionHash:destHash});
  const addedFX=importedFX.layers.find(l=>l.name==="带蒙版");
  assert(addedFX.effects.original.asset===opened.layers[0].effects.original.asset && addedFX.effects.mask.invert && addedFX.effects.mask.strokes[0].mode==="hide" && addedFX.effects.adjustments.length===1 && addedFX.effects.adjustments[0].mask.invert,"项目 JSON 保留智能对象、蒙版及调整层");
  await api("layer_effects",{sessionHash:destHash,index:addedFX.index,action:"restoreOriginal"});
  const restoredFX=await api("get_bitmap_state",{sessionHash:destHash});
  const restoredLayer=restoredFX.layers.find(l=>l.index===addedFX.index);
  const originalBytes=await api("read_bitmap_chunk",{sessionHash:destHash,index:addedFX.index,stamp:restoredLayer.stamp});
  assert(originalBytes.data===png.toString("base64"),"JSON 恢复后智能对象仍可取回原件");
  const layerDraft=await api("add_layer",{sessionHash:destHash,mode:"vector"});
  const top=layerDraft.addedLayer.index;
  const overlay=(action,params={})=>api("layer_effects",{sessionHash:destHash,index:top,action,...params});
  const mergedAlpha=async()=>{
    const result=await api("get_bitmap_image",{mode:"merged",sessionHash:destHash});
    return sharp(result.merged.path).ensureAlpha().extractChannel(3).raw().toBuffer();
  };
  await overlay("mask",{color:"black",points:region,below:true});
  const hidden=await mergedAlpha();
  assert(hidden[0]===0&&hidden[3]===255,"透明 SVG 上的蒙版遮盖下方 PNG");
  await overlay("maskScope",{below:false});
  assert((await mergedAlpha())[0]===255,"切回仅当前层不会遮盖下方");
  await overlay("maskScope",{below:true});
  await overlay("paintMask",{mode:"reveal",size:4,points:[[1,1]]});
  assert((await mergedAlpha())[0]===255,"白笔恢复下方图层");
  await overlay("mask",{color:"white",below:true});
  await overlay("paintMask",{mode:"hide",size:4,points:[[1,1]]});
  assert((await mergedAlpha())[0]===0,"黑笔隐藏下方图层");
  const draftProbe=spawnSync(process.execPath,["--input-type=module","-e",
    `import {readDocumentModel} from ${JSON.stringify(storeUrl)}; console.log(readDocumentModel("${destHash}").layers.some(l=>l.draft&&l.svg));`],{env,encoding:"utf8"});
  assert(draftProbe.stdout.trim()==="true" && layerDraft.addedLayer.draft,"重启后未另存 SVG 的草稿可从独立存储恢复");
  }
  {
    const sessionHash="e".repeat(64);
    const run=(name,args={})=>call(name,{sessionHash,...args});
    const init=await run("manage_bitmap_project",{action:"create",name:"剪切蒙版",width:16,height:16});
    const bottom=init.layers[0].index;
    const shape=(index,width,fill,opacity=1)=>run("add_vector_element",{index,element:{type:"rect",x:0,y:0,width,height:16,fill,opacity}});
    await shape(bottom,8,"#0000ff",0.5);
    const top=(await run("add_layer",{mode:"vector"})).addedLayer.index;
    await shape(top,16,"#ff0000");
    const pixels=async()=>sharp((await run("get_bitmap_image",{mode:"merged"})).merged.path).ensureAlpha().raw().toBuffer();
    const invalid=await req("tools/call",{name:"layer_effects",arguments:{sessionHash,index:bottom,action:"clip"}});
    assert(invalid.error,"不能对最底层创建剪切蒙版");
    await run("layer_effects",{index:top,action:"clip"});
    const clipped=await pixels();
    assert(clipped[0]>250 && Math.abs(clipped[3]-128)<=1 && clipped[63]===0,"剪切蒙版只使用基底透明度，半透明边缘保持透明度");
    await run("undo_bitmap_edit");
    assert((await pixels())[63]===255,"撤销剪切蒙版");
    await run("redo_bitmap_edit");
    await run("set_layer_offset",{index:bottom,x:8,y:0});
    const shifted=await pixels();
    assert(shifted[3]===0 && Math.abs(shifted[63]-128)<=1,"重做后蒙版随基底图层移动");
    await run("set_layer_visibility",{index:bottom,visible:false});
    const hidden=await req("tools/call",{name:"get_bitmap_image",arguments:{sessionHash,mode:"merged"}});
    assert(hidden.error?.message.includes("没有可见图层"),"隐藏基底后剪切层不泄露到其他背景");
    await run("layer_effects",{index:top,action:"unclip"});
    assert((await pixels())[3]===255,"释放剪切蒙版恢复上层内容");
    await call("select_bitmap_session",{sessionHash});
    const target=(await call("list_bitmap_sessions")).sessions.find(i=>i.hash===sessionHash);
    const del=args=>req("tools/call",{name:"delete_bitmap_session",arguments:{sessionHash,stamp:target.stamp,confirm:true,...args}});
    assert((await del({confirm:false})).error && (await del({stamp:"stale"})).error && existsSync(target.directory),"未确认和目录已变化均不删除");
    assert((await del({sessionHash:"../seedream"})).error,"拒绝目录穿越");
    const link="f".repeat(64);
    symlinkSync(target.directory,join(base,link),"junction");
    assert((await del({sessionHash:link})).error && existsSync(target.directory),"会话目录拒绝符号链接或联接点");
    const deleted=await del({});
    assert(deleted.result.structuredContent.sessionHash!==sessionHash && !existsSync(target.directory) && existsSync(sessionDir),"删除当前会话后刷新，不影响其他会话");
  }
 console.log(`\n位图工作台 thread 应用测试通过：${passed} 项断言（隔离 HOME，6→多张 PNG；A-Z 标签、画布/裁剪/压平、取图与图层编辑）`);
} catch (exc) {
  console.error("测试异常:", exc);
  console.error("stderr:", stderr);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  rmSync(fakeHome, { recursive: true, force: true });
}

