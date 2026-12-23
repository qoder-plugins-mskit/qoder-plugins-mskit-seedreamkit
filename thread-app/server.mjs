#!/usr/bin/env node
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
import fs from "node:fs";
import {workspace,inWorkspace,currentFolder,openFolder,createFolderProject,bindWorkspace,chooseFolder,chooseSaveFile} from "./workspace.mjs";
import {resetFolderState,loadFolderView,saveFolderView} from "./store.mjs";
import {forgetFolderBindings} from "./projects.mjs";
import {ensureProjects,libraryList,history as projectHistory,startEdit,finishEdit,revisionAction,editEffects} from "./projects.mjs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  bitmapChunk, hashSession, resolveSessionHash, setWorkbenchSessionHash, listSessions, deleteSession, readSessionState,
  getView, mutateView, seedreamRoot, readDocumentModel,
  importImages,
  cropCanvasLayers, mergeLayersToSingle, resizeCanvas,
  getImageRefs, replaceLayerImage,
  importImagePaths, importPortableProject, manageProject, focusProject, closeDocument, downloadsDirs, saveExportImage,
  addLayer, renameLayer, deleteLayer, writeLayerPixels, undoLayerPaint,
  writeLayerSvg, saveDocuments, rasterizeLayer,
  listVectorElements, addVectorElement, updateVectorElement, moveVectorElement, deleteVectorElement,
  deleteVectorElements, transformVectorElements, booleanVectorElements,
  BLEND_MODES, normalizeAdjustments,
} from "./store.mjs";
import { generateAndRegister, registerGeneratedImages } from "./generate.mjs";
import { uiAssets } from "./ui-assets.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const RESOURCE_URI = "ui://seedream-bitmap/workbench.html";
const MIME = "text/html;profile=mcp-app";
const PROTOCOL = "2026-01-26";
const SERVER_INFO = { name: "mskit-seedream-bitmap", version: "1.0.0" };

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function okResult(text, structured = {}) {
  return {
    content: [{ type: "text", text }],
    structuredContent: structured,
  };
}

// ---- 工具定义 ----
const uiApp = { ui: { resourceUri: RESOURCE_URI, visibility: ["app"] } };
const both = { ui: { visibility: ["app", "model"] } };
const entryMeta = {
  // 同时暴露给模型和 App：否则 Qoder 把它视为纯 UI 工具，助手无法直接调用来打开工作台。
  ui: { resourceUri: RESOURCE_URI, visibility: ["app", "model"] },
  "qoder/ui": { entrypoints: [{ type: "thread" }] },
};
const emptySchema = { type: "object", properties: {}, additionalProperties: false };

export const TOOLS = [
  {
    name:"bitmap_workspace",title:"打开本地项目文件夹或查询工作目录",
    description:"先用 action=current 查询 workingDirectory，后续文件操作以此绝对路径为基准。未选择时直接打开工作台，等用户指定路径。create 只接受空文件夹并在其中初始化 seedream.project.json；open 只打开已有项目文件，缺少则报「打开失败」；legacy 返回 Agent 会话目录模式。",
    inputSchema:{type:"object",properties:{action:{type:"string",enum:["current","create","open","legacy"]},directory:{type:"string",description:"用户选择的现有文件夹绝对路径"}},required:["action"],additionalProperties:false},_meta:both
  },
  {name:"pick_bitmap_folder",title:"选择本地文件夹",description:"工作台调用本机文件夹选择器",inputSchema:emptySchema,_meta:uiApp},
  {name:"pick_export_path",title:"选择导出保存位置",description:"工作台调用本机保存对话框选择导出图片路径",inputSchema:{type:"object",properties:{fileName:{type:"string"},ext:{type:"string",enum:["png","jpg","webp"]}},additionalProperties:false},_meta:uiApp},
  {
    name: "open_bitmap_workbench",
    title: "SeedreamKit 位图工作台",
    description: "打开会话右侧的 SeedreamKit 位图工作台，按当前会话 images.json 展示生成图片；单张为浏览，多 PNG 为像素级叠加，图层数恒等于图片数。模型可以直接调用此工具打开/聚焦工作台，无需改调其他图层工具。",
    inputSchema: emptySchema,
    annotations: { readOnlyHint: true },
    _meta: entryMeta,
  },
  {
    name: "get_bitmap_state",
    title: "读取位图工作台状态",
    description: "只读返回当前会话的图层列表（每张 PNG 一个图层）、图片尺寸、视图状态与会话列表。供内嵌界面首屏与刷新使用。",
    inputSchema: {
      type: "object",
      properties: { sessionHash: { type: "string", description: "可选：指定会话 hash；缺省为当前会话" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: both,
  },
  {
    name: "import_project_chunk",
    title: "导入项目 JSON 分块",
    description: "上传项目 JSON 文本，uploadId 为 8–80 位字母数字或短横线。offset 从 0 开始，按响应 next 续传，最后一块 last=true。不会覆盖已有项目。",
    inputSchema: {type:"object",properties:{
      sessionHash:{type:"string"},uploadId:{type:"string"},offset:{type:"integer",minimum:0},
      data:{type:"string",maxLength:131072},last:{type:"boolean"}
    },required:["uploadId","offset","data","last"],additionalProperties:false},
    _meta: both,
  },
  {
    name: "read_bitmap_chunk",
    title: "读取位图分块",
    description: "仅供面板按图层读取像素。",
    inputSchema: { type: "object", properties: {
      sessionHash: { type: "string" }, index: { type: "integer", minimum: 0 },
      original:{type:"boolean"}, brushBase:{type:"boolean"}, stamp: { type: "string" }, offset: { type: "integer", minimum: 0 },
    }, required: ["sessionHash", "index", "stamp"], additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: uiApp,
  },
  {
    name: "list_bitmap_pages",
    title: "列出标签页与图层",
    description: "只读列出工作台的标签页与图层：每个标签页是单图（kind=single）或分层图（kind=stack，多个 PNG 叠加）。返回 documentId、A-Z 标签、画布尺寸、图层 index 与该层 PNG 的本地绝对路径（不含图片数据，体积很小）。Agent 用它决定后续取哪张图。",
    inputSchema: {
      type: "object",
      properties: { sessionHash: { type: "string", description: "可选：指定会话 hash；缺省为当前会话" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: both,
  },
  {
    name: "get_bitmap_image",
    title: "取参考图（单图 / 每层 / 合并单图）",
    description: "取图给 Agent 作为生图参考或观察，由 Agent 决定粒度：mode=single 取该标签页的成品单图（单图标签页）；mode=layers 取该标签页每一层的 PNG（多图参考 / 逐层查看）；mode=merged 把分层图可见层合并成一张参考单图（临时文件，不新增标签页）；mode=layer + layerIndex 只取某一层；mode=auto（默认）单图标签页给该图、分层图给合并图。返回本地绝对路径（可直接给 Seedream 当参考图）并内联图片。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        documentId: { type: "string", description: "标签页 id（状态中 documents[].id）；缺省为当前标签页" },
        mode: { type: "string", enum: ["auto", "single", "layers", "merged", "layer"], description: "取图粒度，默认 auto" },
        layerIndex: { type: "number", description: "mode=layer 时指定图层 index" },
        inline: { type: "boolean", description: "是否内联图片数据（默认 true）；只要路径时可传 false" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: both,
  },
  {
    name: "replace_layer_image",
    title: "用新图替换图层",
    description: "用新的图片替换某个图层：图层 index、图层数量、标签页结构与叠加位置都不变，只换这一层的图片文件。普通文件用 sourcePath 或 dataUrl。其他生图工具的结果请用 register_generated_images 保存原始图。真实改动图片文件，记录项目版本。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "要替换的图层 index（状态中 layers[].index）" },
        sourcePath: { type: "string", description: "新图本地绝对路径（PNG/JPEG/WebP/GIF/BMP）" },
        dataUrl: { type: "string", description: "或直接传 data URL（data:image/png;base64,...）" },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "list_bitmap_sessions",
    title: "列出位图会话",
    description: "列出 seedream 工作目录下所有含 images.json 的会话 hash 及图片数，供工作台切换会话。",
    inputSchema: emptySchema,
    annotations: { readOnlyHint: true },
    _meta: both,
  },
  {
    name: "delete_bitmap_session",
    title: "删除会话项目",
    description: "工作台确认后永久删除指定的本地会话目录。仅限会话模式。",
    inputSchema: {type:"object",properties:{sessionHash:{type:"string",pattern:"^[0-9a-fA-F]{64}$"},stamp:{type:"string"},confirm:{const:true,type:"boolean"}},required:["sessionHash","stamp","confirm"],additionalProperties:false},
    annotations: {destructiveHint:true,readOnlyHint:false,openWorldHint:false},
    _meta: uiApp,
  },
  {
    name: "set_layer_visibility",
    title: "切换图层可见性",
    description: "切换某图层可见性，参与画布预览与合并，不改原图。",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "number", description: "图层索引（从 0 开始，对应状态中的 index）" },
        visible: { type: "boolean", description: "目标可见性" },
      },
      required: ["index", "visible"],
      additionalProperties: false,
    },
    _meta: both,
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
        opacity: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "set_layer_offset",
    title: "移动图层位置",
    description: "设置图层在固定画布内的偏移（像素）；超出画布的部分不显示。仅影响工作台显示，不改动图片文件与 images.json。",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "number", description: "图层索引（images.json 原始下标）" },
        x: { type: "number", description: "画布内横向偏移（像素）" },
        y: { type: "number", description: "画布内纵向偏移（像素）" },
      },
      required: ["index", "x", "y"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "set_layer_transform",
    title: "变换图层（移动 / 旋转 / 缩放）",
    description: "非破坏性设置图层变换：x/y 是图层左上角在画布内的位置（px，x=图层中心偏移前的左上角），rotation 为旋转角度（度，正数顺时针，绕图层中心），scaleX/scaleY 为绕中心的缩放倍率（0.01~20）。只改视图状态、不动图片文件；工作台即时渲染，合并/取参考图时按同参数合成。reset=true 恢复位置与缩放旋转默认值。",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "number", description: "图层 index（状态中 layers[].index）" },
        x: { type: "number", description: "画布内横向位置（px，未缩放时的左上角）" },
        y: { type: "number", description: "画布内纵向位置（px）" },
        rotation: { type: "number", description: "旋转角度（度，绕图层中心，正数顺时针）" },
        scaleX: { type: "number", description: "横向缩放倍率（1 = 原始像素）" },
        scaleY: { type: "number", description: "纵向缩放倍率" },
        reset: { type: "boolean", description: "true 时恢复位置 0,0 与缩放旋转默认值" },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "set_layer_blend",
    title: "设置图层混合模式",
    description: "设置图层混合模式，与 Photoshop 同名：normal / multiply / screen / overlay / darken / lighten / color-dodge / color-burn / hard-light / soft-light / difference / exclusion。参与工作台渲染与合并/取参考图合成。",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "number" },
        mode: { type: "string", enum: BLEND_MODES },
      },
      required: ["index", "mode"],
      additionalProperties: false,
    },
    _meta: both,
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
            brightness: { type: "number" }, contrast: { type: "number" },
            saturation: { type: "number" }, hue: { type: "number" },
            gamma: { type: "number" }, invert: { type: "boolean" }, grayscale: { type: "boolean" },
            blur: { type: "number" }, sharpen: { type: "number" },
            levels: {
              type: "object",
              properties: { black: { type: "number" }, white: { type: "number" }, gamma: { type: "number" } },
              additionalProperties: false,
            },
            curves: { type: "array", items: { type: "array", items: { type: "number" } } },
          },
          additionalProperties: false,
        },
      },
      required: ["index", "adjustments"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "reset_layer_effects",
    title: "重置图层效果",
    description: "清除该图层的影调调整、混合模式与缩放旋转（画布内位置保留）。",
    inputSchema: {
      type: "object",
      properties: { index: { type: "number" } },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "move_layer",
    title: "调整图层顺序",
    description: "在固定图层集合内上移/下移图层，不新增也不删除图层。",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "number" },
        direction: { type: "string", enum: ["up", "down"] },
        targetIndex: { type: "integer", minimum: 0, description: "直接移到同一标签页内目标层的原位置" },
        sessionHash: { type: "string" },
      },
      required: ["index", "direction"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "set_bitmap_view",
    title: "保存视图状态",
    description: "设置当前标签页选中图层 selected、平移或缩放，zoom=1 为原尺寸。",
    inputSchema: {
      type: "object",
      properties: {
        documentId: {type:"string"}, sessionHash:{type:"string"},
        panX: { type: "number" }, panY: { type: "number" }, zoom: { type: "number",exclusiveMinimum:0 }, quiet:{type:"boolean",description:"面板自动保存时避免重复刷新"},
        selected: { type: ["number","null"] },
      },
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "select_bitmap_session",
    title: "切换工作台会话",
    description: "切换工作台到指定会话 hash，返回该会话首屏快照。",
    inputSchema: {
      type: "object",
      properties: { sessionHash: { type: "string" } },
      required: ["sessionHash"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "manage_bitmap_project",
    title: "管理会话内的标签页项目",
    description: "每个标签页是独立项目。create 新建空白 SVG 画布（name,width,height），rename 重命名（documentId,name），move 排序（documentId,position 从 1 开始）。用 list_bitmap_pages 查询项目和归档，用 select_bitmap_document 切换，用 close_bitmap_document 归档或恢复。",
    inputSchema: { type:"object", properties:{
      sessionHash:{type:"string"}, action:{type:"string",enum:["create","rename","move"]},
      documentId:{type:"string"}, name:{type:"string",minLength:1,maxLength:80},
      width:{type:"integer",minimum:1,maximum:16384}, height:{type:"integer",minimum:1,maximum:16384},
      position:{type:"integer",minimum:1}
    },required:["action"],additionalProperties:false },
    _meta: both,
  },
  {
    name: "select_bitmap_document",
    title: "切换工作台标签页",
    description: "切换当前显示的文档标签页。组图时每张独立图片一个标签页；分层图时同组 PNG 在单个标签页内叠加。仅视图操作。",
    inputSchema: {
      type: "object",
      properties: { sessionHash: { type: "string" }, documentId: { type: "string", description: "状态中 documents[].id" } },
      required: ["documentId"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name:"project_versions",title:"项目库与历史版本",
    description:"list 列出独立项目，open 用 key 在当前会话打开，history 查询当前项目历史，snapshot 创建命名快照，restore 用 versionId 恢复。恢复本身可撤销。",
    inputSchema:{type:"object",properties:{sessionHash:{type:"string"},action:{type:"string",enum:["list","open","history","snapshot","restore"]},key:{type:"string"},label:{type:"string"},versionId:{type:"string"}},required:["action"],additionalProperties:false},
    _meta:both,
  },
  {
    name:"layer_effects",title:"蒙版、图层调整、调整图层与智能对象",
    description:"在当前标签页指定层上添加或编辑非破坏效果。clip 将当前内容图层剪切到下方基底层的不透明区域，unclip 释放剪切蒙版。mask 或 maskScope 传 below:true 可同时遮盖下方图层。mask 传 useSelection:true 直接使用当前标签页选区，自动换算坐标，与 points 互斥。mask 指定 color 为 black 或 white，选区内分别隐藏或显示，省略 points 时覆盖整层。points 为图层本地坐标。paintMask 用 size、points 和 mode（hide/reveal）涂抹，所有蒙版操作传 id 时针对对应调整层，不传则针对原图层。adjust 仅附属到指定内容图层，传 id 更新。addAdjustmentLayer 在 index 上方插入独立调整图层，对下方合成结果调色，setAdjustmentLayer 通过独立图层 index 修改参数。每层 values 只允许 brightness、contrast、saturation、hue、levels、curves 中一项。多种调整须叠加多层。smart 保留原始素材，restoreOriginal 恢复原件。",
    inputSchema:{type:"object",properties:{sessionHash:{type:"string"},index:{type:"integer"},action:{type:"string",enum:["clip","unclip","mask","maskScope","paintMask","invertMask","toggleMask","removeMask","addAdjustmentLayer","setAdjustmentLayer","adjust","toggleAdjustment","removeAdjustment","smart","restoreOriginal","detach"]},useSelection:{type:"boolean"},below:{type:"boolean"},color:{type:"string",enum:["black","white"]},size:{type:"number",minimum:1,maximum:600,description:"圆笔直径（图层像素）"},mode:{type:"string",enum:["hide","reveal"],description:"hide 黑笔隐藏，reveal 白笔恢复"},points:{type:"array",items:{type:"array",items:{type:"number"}}},values:{type:"object",description:"brightness、contrast、saturation 各为 -1 到 1，例如亮度 +20% 传 0.2；levels:{black,white,gamma} 色阶；curves:[[x,y],…] 曲线（0~1，至少两点）"},id:{type:"string",description:"附属的图层调整 ID，取自 layers[].effects.adjustments[].id，独立调整图层只传 index"}},required:["index","action"],additionalProperties:false},
    _meta:both,
  },
  {
    name: "undo_bitmap_edit",
    title: "撤销上一步编辑",
    description: "恢复当前项目上一版本，包括图层结构、素材、画布和效果。",
    inputSchema: emptySchema,
    _meta: both,
  },
  {
    name: "redo_bitmap_edit",
    title: "重做已撤销的编辑",
    description: "重做当前项目最近一次撤销的编辑。",
    inputSchema: emptySchema,
    _meta: both,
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
              dataUrl: { type: "string" },
            },
            required: ["name", "dataUrl"],
            additionalProperties: false,
          },
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "本地图片路径：绝对路径直接用；只给文件名时在系统「下载」目录里找",
        },
        fromDownloads: {
          type: ["boolean", "number"],
          description: "true 或数量 N：导入系统「下载」目录里最新的 N 张图片（默认 12）",
        },
      },
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "register_generated_images",
    title: "将其他生图工具的结果写回工作台",
    description: "仅用于本次已生成的本地图片，不调用火山方舟。按传入顺序保存原始图并注册。single 新建单图，sequence 多标签，layer-stack 同页多层。替换需指定当前 documentId 和 replaceIndex。先核对 list_bitmap_pages，回写失败时保留已有结果，不重复生图。",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["images"],
      properties: {
        sessionHash: {type:"string"}, documentId: {type:"string"}, prompt: {type:"string"},
        resultKind: {type:"string",enum:["single","sequence","layer-stack"],default:"single"},
        replaceIndex: {type:"integer",minimum:0},
        images: {type:"array",minItems:1,maxItems:20,items:{
          type:"object",additionalProperties:false,oneOf:[{required:["sourcePath"]},{required:["dataUrl"]}],
          properties:{
            sourcePath:{type:"string",description:"本次生成的 PNG、JPEG 或 WebP 的本地绝对路径，优先使用"},
            dataUrl:{type:"string",description:"真实返回的图片 data URL，与 sourcePath 二选一"}
          }
        }}
      }
    },
    _meta: both,
  },
  {
    name: "generate_bitmap",
    title: "在工作台内生图并替换/分组",
    description: "火山方舟专用。服务不可用时由 Agent 改用会话中可用的其他生图工具，再用 register_generated_images 回写。把选区坐标、参考图层与提示词发到 Seedream 生图，支持提示词生图、单图参考、多图（≤10）参考、图+提示词组图；结果按 single（单图浏览）/sequence（组图多标签）/layer-stack（PNG 拆图叠加）写回当前会话，指定 replaceIndex 时单张结果替换该图层（另存新文件，旧文件名进 previous_file_name）。完整链路固定三段：模型返回的每张图先原子落盘（.part→fsync→rename）→ 全部就位后才写 images.json 并重建文档模型 → 校验文件/字节数/宽高，回执只带结构不带像素，界面按模型加载。参考图层若是 SVG 会先转成 PNG 再发；模型回来的永远是位图。",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", enum: ["text_to_image", "image_to_image", "multi_image_fusion", "sequential_generation"] },
        prompt: { type: "string", description: "生图提示词" },
        referenceIndexes: { type: "array", items: { type: "number" }, description: "作为参考图的图层 index（最多 10）" },
        region: { type: ["object", "null"], description: "选区坐标（画布内部坐标），随提示词发送" },
        resultKind: { type: "string", enum: ["single", "sequence", "layer-stack"] },
        replaceIndex: { type: ["number", "null"], description: "单图改图时替换的目标层 index" },
        size: { type: "string" },
        watermark: { type: "boolean" },
        layer_decomposition: { type: "boolean" },
        background: { type: "string", enum: ["transparent", "opaque"] },
        max_images: { type: "number" },
      },
      required: ["tool", "prompt", "resultKind"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "resize_canvas",
    title: "调整画布大小",
    description: "调整标签页画布尺寸（宽高像素）。默认只改画布、图层自身大小不变；syncLayers=true 时按新旧画布比例等比缩放该标签页所有图层的像素与位置（真实改图）。",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string" },
        width: { type: "number", minimum: 1 },
        height: { type: "number", minimum: 1 },
        syncLayers: { type: "boolean", description: "同步所有图层：按比例缩放图层像素与偏移" },
      },
      required: ["documentId", "width", "height"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "crop_canvas",
    title: "裁剪画布与图层",
    description: "按画布内部坐标矩形裁剪画布，同时裁剪该标签页每个图层的像素并统一到裁剪后的画布尺寸；真实改动图片文件。",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string" },
        x: { type: "number" }, y: { type: "number" },
        width: { type: "number", minimum: 1 }, height: { type: "number", minimum: 1 },
      },
      required: ["documentId", "x", "y", "width", "height"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "merge_layers_to_single",
    title: "合并为单图（可恢复分层版本）",
    description: "把当前标签页的可见图层按叠加顺序、透明度与画布内位置合成一张 PNG，然后原地压平：原图层全部归档（文件保留、不再显示），标签页只剩这一张位图。合并前的分层状态可以从历史版本恢复；合并结果可作为下一次生图的参考。调用前必须先告诉用户后果并得到确认。",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string" },
        name: { type: "string", description: "合并图文件名里的说明文案（可选，默认用标签页名）" },
      },
      required: ["documentId"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "close_bitmap_document",
    title: "关闭标签页（可恢复）",
    description: "关闭一个标签页：该页图片条目被标记为已归档，标签页从视图消失，PNG 文件默认保留（restore:true 可恢复；deleteFiles:true 才真删）。归档不改变图层 index，其他标签页的偏移/变换/影调不受影响。",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "标签页 id，如 single-3 / stack-<groupId>" },
        restore: { type: "boolean", description: "true 时恢复这个已关闭的标签页" },
        deleteFiles: { type: "boolean", description: "关闭时连同 PNG 一起删除（不可恢复，默认 false）" },
      },
      required: ["documentId"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "add_layer",
    title: "新建、导入或复制图层",
    description: "source=image 时传 sourcePath 或 dataUrl，把 PNG/JPEG/WebP 导入指定标签页顶层，大图等比缩小并居中，保留分辨率。默认是**矢量（SVG）空白层**——内容先只在内存里，标签页显示 *，Ctrl+S / save_bitmap_documents 才落成 .svg；mode:\"bitmap\" 则立刻落一张空白 PNG。source=\"duplicate\" 时复制某一层的像素或 SVG（保持原格式）。新层追加到 images.json 末尾并叠在顶层，其余图层的 index、偏移、变换、混合、影调全部不动。单图标签页会被升级成分层图（id 从 single-N 变成 stack-<groupId>），返回里给出新的 documentId。记录项目版本。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        documentId: { type: "string", description: "目标标签页；省略时用当前活动标签页" },
        name: { type: "string", description: "图层名（默认「图层 N」）" },
        width: { type: "number", description: "新层宽度，默认跟画布" },
        height: { type: "number", description: "新层高度，默认跟画布" },
        fillColor: { type: "string", description: "底色 #RRGGBB 或 #RRGGBBAA；省略=全透明" },
        mode: { type: "string", enum: ["vector", "bitmap"], description: "vector：SVG 图层（默认，可继续矢量编辑）｜bitmap：位图 PNG 图层" },
        source: { type: "string", enum: ["empty", "duplicate","image"], description: "empty 新建空白层（默认）｜duplicate 复制已有层" },
        sourcePath:{type:"string",description:"本地图片路径，相对路径以项目文件夹为基准"},dataUrl:{type:"string",description:"图片 data URL"},
        fromIndex: { type: "number", description: "source=duplicate 时要复制的图层 index，默认最顶层" },
      },
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "rename_layer",
    title: "重命名图层",
    description: "设置 PNG 或 SVG 图层的显示名称，保留原始文件名和标签页名称。",
    inputSchema: { type:"object", properties:{
      sessionHash:{type:"string"}, documentId:{type:"string"}, index:{type:"integer",minimum:0},
      name:{type:"string",minLength:1,maxLength:80}
    }, required:["index","name"], additionalProperties:false },
    _meta: both,
  },
  {
    name: "delete_layer",
    title: "删除图层（归档，可恢复）",
    description: "从标签页里移除一层：该图片条目标记为已归档（PNG 仍留在会话目录），index 不变、其他图层的偏移/变换/混合/影调不受影响。标签页只剩一层时拒绝——整页移除请用 close_bitmap_document。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "要删除的图层 index" },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "write_layer_pixels",
    title: "写入图层像素（画笔 / 图形 / 填充 / 渐变 / 文字落笔）",
    description: "把一张 PNG 像素写进指定**位图**图层，替换该层原有的像素。工作台在位图图层上的画笔、图形、填充、渐变、文字都走这个入口；图形之间的布尔运算（合并 / 减去 / 交叉 / 异或）与文字排版在前端用 canvas 合成后一并写进来。只接受 PNG data URL（JPEG 会把透明区域压成黑底）。写盘，可用 undo_layer_paint 回退。矢量（SVG）图层不接受——那类图层用 write_layer_svg。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "要改写的图层 index" },
        dataUrl: { type: "string", description: "data:image/png;base64,...（尺寸建议与图层原尺寸一致）" },
        brushBase: {type:"string",description:"工作台保存的无画笔底图 PNG，同尺寸。传 capture 记录当前底图，keep 沿用，省略会重置。"},
      },
      required: ["index", "dataUrl"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "undo_layer_paint",
    title: "撤销上一笔落笔",
    description: "把最近一次 write_layer_pixels 改动的图层像素换回上一版。只覆盖落笔（画笔/图形/填充/渐变/文字）的写盘，不含 generate_bitmap 等其它写盘；栈深 24，进程重启后清空。",
    inputSchema: {
      type: "object",
      properties: { sessionHash: { type: "string" } },
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "write_layer_svg",
    title: "写入矢量图层内容（SVG · 内存草稿）",
    description: "改写一个矢量（SVG）图层的图形内容：传一段完整 <svg>（必须带 width/height 或 viewBox，尺寸就是图层像素大小）。内容先进**内存草稿**——标签页显示 *，save_bitmap_documents（Ctrl+S）才落成 .svg 文件，进程重启前没保存就会丢。工作台的画笔 / 图形 / 渐变 / 文字在矢量层上都会序列化成 SVG 元素，并把结构化模型塞进 <desc id=\"mskit-vector\">，所以下次打开还能继续矢量编辑。位图图层请用 write_layer_pixels。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层的 index" },
        svg: { type: "string", description: "完整的 <svg>…</svg> 文本（8MB 以内）" },
      },
      required: ["index", "svg"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "list_vector_elements",
    title: "列出矢量图层的图形元素",
    description: "读取一个矢量（SVG）图层里的每个图形元素：elementId、类型（path/rect/ellipse/line/gradient/text）、包围盒 bbox、填充/描边/文字内容。改单个图形之前先调它拿 elementId——所有元素级工具都用 elementId 定位，不再需要整层重写。只读，不改任何内容。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层 index" },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "add_vector_element",
    title: "往矢量图层加一个图形",
    description: "在矢量图层末尾追加一个图形元素（rect / ellipse / line / path / gradient），只动这一层，其他图层不变。内容进内存草稿（标签页显示 *），save_bitmap_documents / Ctrl+S 才落盘。文字不在本工具范围（要排版与字体度量）：让用户在界面用文字工具（T）排版落笔。返回新元素的 elementId。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层 index" },
        element: {
          type: "object",
          description: "要加的元素；坐标是图层像素坐标",
          properties: {
            type: { type: "string", enum: ["rect", "ellipse", "line", "polygon", "triangle", "path", "gradient"] },
            x: { type: "number" }, y: { type: "number" },
            width: { type: "number" }, height: { type: "number" },
            cx: { type: "number" }, cy: { type: "number" },
            rx: { type: "number" }, ry: { type: "number" },
            x1: { type: "number" }, y1: { type: "number" }, x2: { type: "number" }, y2: { type: "number" },
            points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "path 折线点：[[x,y],…]" },
            fill: { type: "string", description: "填充色（rect/ellipse；gradient 的起始色别名）" },
            stroke: { type: "string", description: "描边色（line/path 必填，其余可选）" },
            strokeWidth: { type: "number", minimum: 0, maximum: 1000 },
            from: { type: "string", description: "gradient 起始色" },
            to: { type: "string", description: "gradient 结束色" },
            kind: { type: "string", enum: ["linear", "radial"] },
            r: { type: "number", description: "radial 渐变半径" },
            opacity: { type: "number", minimum: 0, maximum: 1 },
          },
          required: ["type"],
          additionalProperties: false,
        },
      },
      required: ["index", "element"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "update_vector_element",
    title: "修改矢量图层里的一个图形",
    description: "按 elementId 改**单个元素**的几何或颜色：填充、描边、描边宽度、透明度，以及位置/尺寸（rect: x/y/width/height；ellipse: cx/cy/rx/ry；line: x1/y1/x2/y2；path: points/stroke/strokeWidth；gradient: from/to/kind 等）。同层其他元素完全不动——这是「改这一个图形」的首选工具，不要用 write_layer_svg 整层重写。改完进内存草稿（*），Ctrl+S 落盘，可用 undo_layer_paint 回退。文字元素只能改 fill / stroke / strokeWidth / opacity（改字号/字体/文案会重排版，回界面用文字工具）。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层 index" },
        elementId: { type: "string", description: "list_vector_elements 给出的 elementId，如 e3" },
        fill: { type: "string" }, stroke: { type: "string" },
        grad: { type: "object", description: "图形级渐变填充：{kind,x1,y1,x2,y2,r,from,to}；传 {} 清除渐变回到纯色" },
        strokeWidth: { type: "number", minimum: 0, maximum: 1000 },
        opacity: { type: "number", minimum: 0, maximum: 1 },
        x: { type: "number" }, y: { type: "number" },
        width: { type: "number" }, height: { type: "number" },
        cx: { type: "number" }, cy: { type: "number" }, rx: { type: "number" }, ry: { type: "number" },
        x1: { type: "number" }, y1: { type: "number" }, x2: { type: "number" }, y2: { type: "number" },
        r: { type: "number" },
        from: { type: "string" }, to: { type: "string" },
        kind: { type: "string", enum: ["linear", "radial"] },
            points: { type: "array", items: { type: "array", items: { type: "number" } } },
            holes: { type: "array", items: { type: "array", items: { type: "array", items: { type: "number" } } } },
            rotation: { type: "number", description: "绕元素中心旋转的度数；0 清除旋转" },
          },
          required: ["index", "elementId"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "move_vector_element",
    title: "移动矢量图层里的一个图形",
    description: "把某个元素按 (dx, dy) 平移，单位是图层像素；保留它自己的样式与同层其他元素。位移存在元素的 tx/ty 上（序列化成 <g transform=\"translate\">），所以对中文文字也安全——不需要重新排版。进内存草稿（*），Ctrl+S 落盘，可 undo_layer_paint 回退。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层 index" },
        elementId: { type: "string" },
        dx: { type: "number", description: "水平位移（正数向右）" },
        dy: { type: "number", description: "垂直位移（正数向下）" },
      },
      required: ["index", "elementId", "dx", "dy"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "delete_vector_element",
    title: "删除矢量图层里的一个图形",
    description: "删掉指定 elementId 的元素，同层其他元素与其位移都保留。进内存草稿（*），Ctrl+S 落盘，可 undo_layer_paint 回退。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "矢量图层 index" },
        elementId: { type: "string" },
      },
      required: ["index", "elementId"],
      additionalProperties: false,
    },
    _meta: both,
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
        elementIds: { type: "array", items: { type: "string" }, minItems: 1 },
      },
      required: ["index", "elementIds"],
      additionalProperties: false,
    },
    _meta: both,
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
        elementIds: { type: "array", items: { type: "string" }, minItems: 1 },
        operation: { type:"string",enum:["transform","group","ungroup"] },
        dx: { type: "number" }, dy: { type: "number" },
        sx: { type: "number", exclusiveMinimum: 0 }, sy: { type: "number", exclusiveMinimum: 0 },
        ox: { type: "number" }, oy: { type: "number" },
        rotation: { type: "number", description: "在现有旋转角上追加的度数" },
      },
      required: ["index", "elementIds"],
      additionalProperties: false,
    },
    _meta: both,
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
        elementIds: { type: "array", items: { type: "string" }, minItems: 2 },
        operation: { type: "string", enum: ["union", "subtract", "intersect", "xor"] },
      },
      required: ["index", "elementIds", "operation"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "save_export_image",
    title: "保存导出图片到本地",
    description: "把工作台导出的合成图（PNG / JPEG / WebP data URL）直接写入系统「下载」目录，不经过浏览器下载。桌面宿主 / webview 常拦截 a[download] 导致 0 字节或损坏文件，界面在宿主模式下会自动走这个工具；同名文件自动加 (1)(2) 后缀。必填 fileName、dataUrl。大图可按顺序分块，每次传同一 uploadId、totalBytes 和本块起始字节 offset，以 next 为下一块偏移。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        fileName: { type: "string", description: "期望文件名（可带或不带扩展名）" },
        dataUrl: { type: "string", description: "data:image/png;base64,...（PNG / JPEG / WebP）" },
        uploadId: { type: "string", pattern: "^[a-zA-Z0-9-]{8,80}$" },
        offset: { type: "integer", minimum: 0 },
        totalBytes: { type: "integer", minimum: 1, maximum: 268435456 },
        targetPath: { type: "string", description: "可选：通过原生保存对话框选定的目标文件绝对路径" },
      },
      required: ["fileName", "dataUrl"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "save_bitmap_documents",
    title: "保存到磁盘（SVG 落盘，* 消失）",
    description: "把内存里的矢量草稿写进会话目录：每个 draft 图层落成一个 .svg 文件（先写 .part 再改名，避免半截文件），清掉 draft 标记，标签页上的 * 消失。省略 documentId 就保存整个会话。位图图层是即时落盘的，不在此列。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        documentId: { type: "string", description: "只保存这个标签页；省略=整个会话" },
      },
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "rasterize_layer",
    title: "矢量图层转位图（SVG → PNG）",
    description: "把一个矢量（SVG）图层按自身尺寸栅格化成 PNG，之后就能用像素容差填充、图层内布尔运算、裁剪这些只对像素生效的操作。原 .svg 文件保留在会话目录（不删），图层从此变成位图（再落笔走 write_layer_pixels）。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: { type: "string" },
        index: { type: "number", description: "要转换的矢量图层 index" },
      },
      required: ["index"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "set_bitmap_selection",
    title: "保存画布选区",
    description: "保存位图的矩形、多边形或手绘像素选区，传 null 取消。SVG 对象选择独立处理。",
    inputSchema: {
      type: "object",
      properties: {
        sessionHash: {type:"string"},
        documentId: { type: "string" },
        region: {
          type: ["object", "null"],
          description: "选区（画布内部坐标）；传 null 清除选区。",
          properties: {
            type: { type: "string", enum: ["rect", "polygon", "freehand"] },
            x: { type: "number" }, y: { type: "number" },
            width: { type: "number" }, height: { type: "number" },
            points: { type: "array", items: { type: "array", items: { type: "number" } } },
            bbox: { type: "object" },
          },
          additionalProperties: false,
        },
      },
      required: ["region"],
      additionalProperties: false,
    },
    _meta: both,
  },
  {
    name: "describe_bitmap_tools",
    title: "按场景查工具（入口）",
    description: "位图工作台的工具目录。工具按「入口 / 打开·保存·切换 / 预览与取图 / 生图与回写 / 图层调整 / 图层结构 / 矢量元素 / 落笔 / 画布操作 / 撤销重做」十个场景分组，给出每个工具的用途、是否写盘、以及常见任务的调用链。不确定该用哪个工具、或想少试错时，先调它一次再动手。scenario 可只看某一组，tool 可查单个工具的完整说明。",
    inputSchema: {
      type: "object",
      properties: {
        scenario: { type: "string", enum: ["all", "help", "session", "preview", "generate", "adjust", "layers", "vector", "paint", "canvas", "history"], description: "只看某一组，默认 all" },
        tool: { type: "string", description: "只查某个工具的完整说明与参数" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    _meta: both,
  },
];

// ---- 工具分组：按「用户想干什么」而不是按实现分层 ----
const TOOL_GROUPS = [
  {
    id: "help",
    title: "入口：不知道用哪个工具时",
    goal: "按场景查工具与调用链，少试错",
    when: "刚接手这个会话，或不确定该调哪个工具",
    tools: ["describe_bitmap_tools"],
  },
  {
    id: "session",
    title: "打开 / 保存 / 切换",
    goal: "把工作台 / 会话 / 标签页定位到正确的上下文，并把内存草稿落到磁盘",
    when: "用户提到「B 图」「另一张」「上一个会话」，或说「保存 / Ctrl+S」",
    tools: ["open_bitmap_workbench","bitmap_workspace","pick_bitmap_folder","pick_export_path", "get_bitmap_state", "list_bitmap_sessions", "delete_bitmap_session", "select_bitmap_session", "select_bitmap_document", "manage_bitmap_project", "import_project_chunk", "close_bitmap_document", "save_bitmap_documents", "save_export_image"],
  },
  {
    id: "preview",
    title: "预览与取图",
    goal: "看清现在有什么，并把图取给模型或人看",
    when: "任何生图 / 修改动作之前——先看清楚再动手",
    tools: ["list_bitmap_pages", "read_bitmap_chunk", "get_bitmap_image", "set_bitmap_view", "set_bitmap_selection"],
  },
  {
    id: "generate",
    title: "生图与回写",
    goal: "得到新像素，并决定它落到哪个图层 / 标签页",
    when: "用户要「画一张 / 改这块 / 加个东西」",
    tools: ["generate_bitmap", "register_generated_images", "replace_layer_image", "import_bitmap_images", "merge_layers_to_single"],
  },
  {
    id: "adjust",
    title: "图层调整（非破坏）",
    goal: "不动像素地改构图、叠加方式与影调，随时可撤销",
    when: "用户说「挪一下 / 转一下 / 调亮 / 加点对比 / 换成叠加」",
    tools: ["set_layer_transform", "set_layer_offset", "set_layer_blend", "set_layer_adjustments", "reset_layer_effects", "set_layer_visibility", "set_layer_properties", "move_layer"],
  },
  {
    id: "canvas",
    title: "画布操作（写盘）",
    goal: "改画布尺寸与裁切，图层的像素会被真的重写",
    when: "用户要「裁掉一块 / 改成方图 / 尺寸调整一下」",
    tools: ["resize_canvas", "crop_canvas"],
  },
  {
    id: "layers",
    title: "图层结构（新建即 SVG 草稿）",
    goal: "新建、复制、删除图层，改变图层的数量、格式（矢量 / 位图）与叠放结构",
    when: "用户说「加一层 / 复制这层 / 把这层删掉」",
    tools: ["layer_effects", "add_layer", "rename_layer", "delete_layer", "rasterize_layer"],
  },
  {
    id: "vector",
    title: "矢量元素（改单个图形，不用整层重写）",
    goal: "用 elementId 定位矢量图层里的一个图形，改颜色/几何/位置，或增删单个元素",
    when: "用户说「这个矩形改蓝的 / 把这行字往左移 / 删掉那个圈」，或界面箭头选中了某个图形",
    tools: ["list_vector_elements", "add_vector_element", "update_vector_element", "move_vector_element", "delete_vector_element", "delete_vector_elements", "transform_vector_elements", "boolean_vector_elements"],
  },
  {
    id: "paint",
    title: "落笔（画笔 · 图形 · 填充 · 渐变 · 文字）",
    goal: "位图图层写像素、矢量图层写 SVG，两者都支持图层内布尔运算（矢量只支持合并）",
    when: "用户要「画两笔 / 画个框 / 填个色 / 拉个渐变 / 在这张图上加几个字」",
    tools: ["write_layer_pixels", "write_layer_svg", "undo_layer_paint"],
  },
  {
    id: "history",
    title: "撤销与重做",
    goal: "跨操作历史与独立项目库",
    when: "用户说「刚才那步不要了」",
    tools: ["undo_bitmap_edit", "redo_bitmap_edit", "project_versions"],
  },
];

// 哪些工具会真的改图片文件：always 一定写盘，conditional 视参数，其余只改视图状态。
const TOOL_WRITES = {
  delete_bitmap_session:"always",
  generate_bitmap: "always",
  register_generated_images: "always",
  replace_layer_image: "always",
  import_bitmap_images: "always",
  merge_layers_to_single: "always",
  crop_canvas: "always",
  resize_canvas: "conditional",
  project_versions:"conditional", layer_effects:"always",
  bitmap_workspace:"conditional",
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
  rasterize_layer: "always",
};

// 少数工具的「写盘」性质不能用分类说清，单独给一句人话。
const TOOL_WRITE_NOTE = {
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
  rasterize_layer: "把 .svg 栅格化成 PNG，图层从此变位图（原 .svg 保留）",
};
const writeDetail = (name) => TOOL_WRITE_NOTE[name] || WRITE_DETAIL[TOOL_WRITES[name] || "never"];

const RECIPES = [
  {
    id:"mask",name:"选区蒙版与调整层",when:"用户要求遮盖下方、恢复局部或只调整一小块",
    steps:[
      "get_bitmap_state 获取当前标签页、图层 index、selection 和 effects",
      "layer_effects 用 addAdjustmentLayer 叠加单项全局调色，adjust 是内容层局部调整，局部调整 id 取自 effects.adjustments",
      "layer_effects 用 mask、color:black、useSelection:true 隐藏选区。原图层需要遮盖下方时传 below:true，已有蒙版用 maskScope 保留笔触",
      "layer_effects 用 paintMask、mode:reveal、size 和局部坐标 points 恢复，hide 隐藏",
      "get_bitmap_image 用 merged 检查合成结果"
    ],note:"mask 会替换现有蒙版。只改调整效果时传调整层 id，不传 below。撤销使用 undo_bitmap_edit。"
  },
  {
    id: "local-edit",
    name: "局部重绘：只改一层",
    when: "用户要改某个图层的局部，选区越准越好",
    steps: [
      "list_bitmap_pages —— 找到目标标签页与图层 index",
      "get_bitmap_image {mode:\"layer\", layerIndex} —— 只拿这一层当参考",
      "generate_bitmap {tool:\"image_to_image\", replaceIndex:<层>, region:<选区>}",
      "get_bitmap_state —— 确认图层数与尺寸没变",
    ],
    note: "方舟服务不可用时，Agent 自选并调用会话中可用的其他生图工具，再用 register_generated_images 回写。generate_bitmap 先落盘再写 images.json、记录项目版本；带 replaceIndex 会另存新文件并把旧文件名记进 previous_file_name（可回退），不想动原层就先不带 replaceIndex，再用 replace_layer_image 落位。",
  },
  {
    id: "regen",
    name: "整体重画一张",
    when: "用户要「照着这张再画一版」或大改构图",
    steps: [
      "get_bitmap_image {mode:\"merged\"} —— 分层页先合成当前样子的单图当参考",
      "generate_bitmap {tool:\"image_to_image\", resultKind:\"single\"} —— 新图成为新标签页",
    ],
    note: "不给 referenceIndexes 就是纯文本生图；resultKind 决定新图怎么组织。",
  },
  {
    id: "layerize",
    name: "拆层再叠加",
    when: "用户要「把元素拆开、分别调整」",
    steps: [
      "generate_bitmap {resultKind:\"layer-stack\", layer_decomposition:true} —— 一张图拆成多张 PNG，同标签页叠加",
      "get_bitmap_image {mode:\"layers\"} —— 逐层查看",
      "set_layer_transform / set_layer_blend —— 逐层调",
      "merge_layers_to_single —— 满意后原地压平（先跟用户确认压平范围）",
    ],
    note: "压平将可见图层合成单图，确认后执行。恢复分层请用历史版本。",
  },
  {
    id: "grade",
    name: "调色不改像素",
    when: "用户说「亮一点 / 加点对比 / 换成叠加 / 转个角度」",
    steps: [
      "set_layer_adjustments {saturation/levels/curves/brightness/contrast…}",
      "set_layer_blend {mode:\"screen|multiply|overlay…\"}",
      "set_layer_transform {rotation, scaleX, scaleY}",
      "get_bitmap_image {mode:\"merged\"} —— 确认合成结果",
    ],
    note: "全是非破坏视图状态，可 undo；裁剪或 resize(syncLayers) 会把它们烘焙进像素并清空。",
  },
  {
    id: "text",
    name: "在图上加字",
    when: "用户要「加个标题 / 打一行字 / 做海报文案」",
    steps: [
      "add_layer —— 单独开一层放文字（可选：直接写在现有图层上）",
      "让用户在工作台按 T（文字工具）点画布输入，面板调字体 / 字号 / 字重 / 斜体 / 下划线 / 对齐 / 字距 / 行高 / 描边 / 阴影 / 不透明度 / 旋转",
      "Ctrl+Enter 落笔 —— 矢量层把文字写成 <text> 元素（write_layer_svg），位图层才栅格化走 write_layer_pixels",
      "save_bitmap_documents —— 把矢量草稿落成 .svg；get_bitmap_image {mode:\"merged\"} 确认合成效果（矢量层会自动栅格化成 PNG）",
    ],
    note: "文字只在界面里排版（字体库=系统字体 + SIL OFL 开源字体）。矢量层里文字仍是可编辑的 <text>；写错了用 undo_layer_paint 回退，或复制图层留一版底稿。",
  },
  {
    id: "vector-element",
    name: "改矢量图层里的某一个图形（不用整层重写）",
    when: "用户说「这个矩形改蓝的 / 把那行字往左挪 / 删掉那个圈」，或界面箭头（A）选中了图形",
    steps: [
      "list_vector_elements { index } —— 拿 elementId、类型、bbox，确认要改哪一个",
      "update_vector_element { index, elementId, fill|stroke|strokeWidth|opacity|x|y|width|height… } —— 只改这一个元素",
      "move_vector_element { index, elementId, dx, dy } / delete_vector_element —— 移动或删除这一个元素",
      "save_bitmap_documents —— 落成 .svg（不保存就只是内存草稿，标签页带 *）",
    ],
    note: "元素级工具保留同层其他图形；只有必须整层替换时才 write_layer_svg。文字元素只能改颜色/描边/透明度，改字号或文案要回界面用文字工具。",
  },
  {
    id: "vector-save",
    name: "新建矢量层 → 落笔 → 保存",
    when: "用户说「加一层画点东西 / 加字」，或关心文件格式与保存",
    steps: [
      "add_layer {mode:\"vector\"} —— 新层是 SVG 图层（内存草稿，标签页出现 *）",
      "界面落笔：画笔 / 图形 / 渐变 / 文字都写成 SVG 元素。纯色填充直接改图形，空白处添加底色矩形",
      "save_bitmap_documents —— 落成 <name>.svg，* 消失",
      "rasterize_layer —— 需要填充 / 裁剪 / 布尔运算时，再把它转成 PNG",
    ],
    note: "落盘规则：矢量走 .svg、位图走 .png；把图当参考图交给模型时矢量层先栅格化成 PNG，模型回来的结果一律是位图。",
  },
  {
    id: "crop",
    name: "裁切 / 改尺寸",
    when: "用户要「裁掉一圈」「换成 1:1」",
    steps: [
      "crop_canvas {x,y,width,height} —— 画布与所有图层同步裁剪",
      "resize_canvas {width,height,syncLayers} —— 只改画布，或连带等比缩放图层",
      "get_bitmap_state —— 检查 bakedEffects 与新的画布尺寸",
    ],
    note: "两者都真写盘；会把变换与影调烘焙进像素后清空，避免二次应用。",
  },
  {
    id: "swap",
    name: "用外部素材换一层",
    when: "用户直接给了一张图，只想替换某一层，不需要生成",
    steps: [
      "list_bitmap_pages —— 确认目标层 index",
      "replace_layer_image {index, sourcePath} —— 只换该层像素",
    ],
    note: "图层 index、数量、标签页分组都不变；旧文件保留并记为 previous_file_name。",
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
const TOOL_GROUP_OF = new Map();
const TOOL_GROUP_RANK = new Map();
for (const [rank, g] of TOOL_GROUPS.entries()) {
  for (const n of g.tools) {
    if (!TOOL_BY_NAME.has(n)) throw new Error(`工具分组 ${g.id} 引用了不存在的工具：${n}`);
    if (TOOL_GROUP_OF.has(n)) throw new Error(`工具 ${n} 被分到了多个分组`);
    TOOL_GROUP_OF.set(n, g.id);
    TOOL_GROUP_RANK.set(n, rank * 100 + g.tools.indexOf(n));
    const t = TOOL_BY_NAME.get(n);
    if(["set_layer_visibility","set_layer_properties","set_layer_offset","set_layer_transform","set_layer_blend","set_layer_adjustments","reset_layer_effects","set_bitmap_selection","undo_bitmap_edit","redo_bitmap_edit"].includes(n)){
      t.inputSchema={...t.inputSchema,properties:{sessionHash:{type:"string"},...t.inputSchema.properties}};
    }
    t._meta = { ...(t._meta || {}), group: g.id };
  }
}
const ungrouped = TOOLS.filter((t) => !TOOL_GROUP_OF.has(t.name)).map((t) => t.name);
if (ungrouped.length) throw new Error(`有工具还没分组：${ungrouped.join(", ")}`);

// tools/list 按分组顺序输出，让模型一眼看到「入口 → 预览 → 生图 → 调整」的次序。
const orderedTools = () => [...TOOLS].sort((a, b) => (TOOL_GROUP_RANK.get(a.name) ?? 9999) - (TOOL_GROUP_RANK.get(b.name) ?? 9999));

// ---- 状态与会话上下文 ----
// 会话选择放在共享指针里，不用进程内变量：Qoder 会为入口工具和界面分别启动 MCP 进程。
const waiters = new Map();

function stateFor(hash) {
  const h = resolveSessionHash(hash);
  const state = readDocumentModel(h);
  const sessions = listSessions();
  const doc = state.documents.find((d) => d.id === state.activeDocumentId);
  return {
    ...state,
    pixelsLoaded: false,
    sessions: sessions.sessions,
    // mode 由当前标签页决定：叠加标签页=stack，其余=browse（组图每张一个标签页）。
    mode: doc?.kind === "stack" ? "stack" : "browse",
    activeDocument: doc || null,
    revision: revisionFor(h),
    history: projectHistory(h,doc),
  };
}

let revisionCounter = 0;
const revisions = new Map();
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
  if (revisionFor(h) > since) return Promise.resolve({ changed: true, state: stateFor(h) });
  return new Promise((resolve) => {
    const ms = Math.max(1000, Math.min(25000, Number(timeoutMs) || 20000));
    const w = { resolve, timer: null };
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

function validHash(h) { return typeof h === "string" && /^[a-f0-9]{64}$/i.test(h.trim()); }

// ---- 工具目录（describe_bitmap_tools 的数据源）----
const WRITE_LABEL = { always: "写盘", conditional: "视参数写盘", never: "仅视图" };
const WRITE_DETAIL = {
  always: "会改写图片文件，且记录项目版本",
  conditional: "传 syncLayers:true 时改写图层像素；否则只改画布",
  never: "不改图片文件，只改视图状态（可 undo）",
};

function toolPurpose(t) {
  const s = String(t.description || "").split(/[。．]/)[0].trim();
  return s.length > 76 ? `${s.slice(0, 76)}…` : s;
}

function describeCatalog(args = {}) {
  const scenario = String(args.scenario || "all");
  const onlyTool = args.tool ? TOOL_BY_NAME.get(String(args.tool)) : null;
  if (args.tool && !onlyTool) throw new RpcError(-32602, `未知工具：${args.tool}`);
  const groups = TOOL_GROUPS
    .filter((g) => (onlyTool ? g.id === TOOL_GROUP_OF.get(onlyTool.name) : scenario === "all" || g.id === scenario))
    .map((g) => ({
      id: g.id, title: g.title, goal: g.goal, when: g.when,
      tools: g.tools
        .filter((n) => !onlyTool || n === onlyTool.name)
        .map((n) => {
          const t = TOOL_BY_NAME.get(n);
          return {
            name: n, title: t.title, purpose: toolPurpose(t),
            writes: TOOL_WRITES[n] || "never",
            readOnly: !!t.annotations?.readOnlyHint,
            visibleToModel: (t._meta?.ui?.visibility || []).includes("model"),
          };
        }),
    }));
  if (!groups.length) throw new RpcError(-32602, `未知场景：${scenario}（可选 all / ${TOOL_GROUPS.map((g) => g.id).join(" / ")}）`);
  const names = new Set(groups.flatMap((g) => g.tools.map((t) => t.name)));
  const recipes = onlyTool || scenario === "all"
    ? RECIPES
    : RECIPES.filter((r) => r.steps.some((s) => names.has(s.split(/[ {]/)[0])));
  const detail = onlyTool ? {
    name: onlyTool.name, group: TOOL_GROUP_OF.get(onlyTool.name), title: onlyTool.title,
    description: onlyTool.description,
    writes: TOOL_WRITES[onlyTool.name] || "never",
    params: Object.keys(onlyTool.inputSchema?.properties || {}),
    required: onlyTool.inputSchema?.required || [],
  } : null;
  return {
    total: TOOLS.length, groupCount: TOOL_GROUPS.length,
    groups, recipes, detail,
    legend: { writes: "会改写图片文件、记录项目版本", view: "只改视图状态、可 undo" },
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
      `必填：${d.required.length ? d.required.join(", ") : "无"}`,
    ].join("\n");
  }
  const lines = [`SeedreamKit 位图工作台 · ${cat.total} 个工具 / ${cat.groupCount} 个场景（tools/list 也按此顺序输出）`];
  for (const g of cat.groups) {
    lines.push("");
    lines.push(`【${g.title}】${g.goal}`);
    lines.push(`何时用：${g.when}`);
    for (const t of g.tools) {
      lines.push(`· ${t.name} —— ${t.title}｜${t.readOnly ? "只读" : WRITE_LABEL[t.writes]}${t.visibleToModel ? "" : "｜仅界面"}`);
    }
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

// ---- 工具执行 ----
// One bounded, sequential upload per workbench process. No project payload is echoed.
let upload = null;
async function receiveProject(args) {
  const {uploadId,offset,data,last}=args;
  if (typeof uploadId!=="string" || !/^[a-zA-Z0-9-]{8,80}$/.test(uploadId) ||
      typeof data!=="string" || !data.length || data.length>131072 || typeof last!=="boolean")
    throw new Error("项目数据分块无效");
  if (offset===0) {
    if (upload) clearTimeout(upload.timer);
    upload={id:uploadId,hash:args.sessionHash || resolveSessionHash(),scope:args.sessionHash,parts:[],size:0,bytes:0};
  }
  const u=upload;
  if (!u || u.id!==uploadId || u.scope!==args.sessionHash || offset!==u.size) throw new Error("项目传输中断，请重新选择文件");
  clearTimeout(u.timer);
  u.bytes+=Buffer.byteLength(data);
  if (u.bytes>128*1024*1024) { upload=null; throw new Error("项目文件超过 128 MB"); }
  u.parts.push(data); u.size+=data.length;
  if (!last) {
    u.timer=setTimeout(()=>{if(upload===u) upload=null;},60000);
    u.timer.unref();
    return okResult("继续上传",{next:u.size});
  }
  upload=null;
  let file;
  try { file=JSON.parse(u.parts.join("")); } catch { throw new Error("项目 JSON 损坏"); }
  const result=await importPortableProject(u.hash,file);
  bumpRevision(result.hash);
  return okResult("已恢复项目",{sessionHash:result.hash,documentId:result.docId,projectId:result.projectId});
}

const editLabels={
  set_layer_visibility:"显示与隐藏",set_layer_properties:"图层属性",set_layer_offset:"移动图层",
  set_layer_transform:"变换",set_layer_blend:"混合模式",set_layer_adjustments:"调整影调",reset_layer_effects:"重置效果",
  move_layer:"重排图层",set_bitmap_selection:"编辑选区",add_layer:"新增图层",delete_layer:"删除图层",
  rename_layer:"重命名图层",write_layer_pixels:"位图落笔",write_layer_svg:"矢量落笔",undo_layer_paint:"回退笔触",
  add_vector_element:"添加元素",update_vector_element:"编辑元素",move_vector_element:"移动元素",delete_vector_element:"删除元素",
  delete_vector_elements:"批量删除元素",transform_vector_elements:"变形图形",boolean_vector_elements:"图形布尔运算",
  rasterize_layer:"栅格化",replace_layer_image:"替换素材",resize_canvas:"调整画布",crop_canvas:"裁剪画布",
  merge_layers_to_single:"合并图层",layer_effects:"非破坏效果"
};
let edits=Promise.resolve();
let loadedFolder=null,loadedRevision=null,folderQueue=Promise.resolve();
function folderInfo(w){
  return {originalsDirectory:w?path.join(w.directory,"原始图"):null,workingDirectory:w?.directory??null,projectFile:w?.projectFile??null,
    workspaceMode:w?"folder":w===null?"legacy":"choose",requiresFolder:w===undefined};
}
function chooseState(error){
  return okResult(error||"SeedreamKit 工作台已打开，当前未绑定项目目录",{...folderInfo(undefined),folderError:error,sessionHash:null,
    documents:[],layers:[],sessions:[],pixelsLoaded:false,activeDocumentId:null,revision:0});
}
function invokeTool(name,args){
  if(name==="pick_bitmap_folder")return chooseFolder().then(directory=>okResult("目录选择完成",{directory}));
  if(name==="pick_export_path")return chooseSaveFile(args).then(filePath=>okResult("保存位置选择完成",{filePath}));
  const run=async()=>{
    const manager=name==="bitmap_workspace";
    const entry=["open_bitmap_workbench","get_bitmap_state"].includes(name);
    let w;
    if(manager&&args.action==="create")w=createFolderProject(args.directory);
    else if(manager&&args.action==="open")w=openFolder(args.directory);
    else if(manager&&args.action==="legacy")w=null;
    else{
      try{w=currentFolder();}
      catch(e){if(entry||manager)return chooseState(e.message);throw e;}
    }
    if(manager&&!["current","create","open","legacy"].includes(args.action))throw Error("未知的目录操作");
    if(manager&&args.action==="current")return okResult(w?.directory||"尚未绑定本地目录",{...folderInfo(w),sessionHash:w?.id??null});
    if(w===undefined && name!=="describe_bitmap_tools"){
      if(entry)return chooseState();
      throw Error("请先选择项目文件夹，再执行操作");
    }
    return inWorkspace(w,async()=>{
      if(w && (loadedFolder!==w.directory || loadedRevision!==w.meta.revision || manager)){
        resetFolderState(w.id);forgetFolderBindings(w.id);
        ensureProjects(w.id);loadFolderView(w);
        loadedFolder=w.directory;loadedRevision=w.meta.revision;bumpRevision(w.id);
      }
      if(!w)loadedFolder=null;
      if(manager){
        const hash=resolveSessionHash();
        if(w?.created){
          manageProject(hash,{action:"create",name:(path.basename(w.directory)||"未命名").slice(0,80),width:1920,height:1080});
          ensureProjects(hash);saveFolderView(w);loadedRevision=w.meta.revision;
        }
        const state=stateFor(hash);
        bindWorkspace(w);bumpRevision(hash);upload=null;
        return okResult(w?"工作目录 "+w.directory:"已打开旧会话",{...state,...folderInfo(w),created:!!w?.created,revision:revisionFor(hash)});
      }
      if(w&&name==="select_bitmap_session")throw Error("请先切换到旧会话模式");
      if(name==="delete_bitmap_session"){
        if(w || args.confirm!==true)throw Error("请在会话项目列表中确认删除");
        deleteSession(args.sessionHash,args.stamp);
        forgetFolderBindings(args.sessionHash);
        bumpRevision(args.sessionHash);
        if(upload?.hash===args.sessionHash)upload=null;
        return okResult("已删除会话目录",{...stateFor(),...folderInfo(w)});
      }
      const r=await runBoundTool(name,args);
      if(w && (editLabels[name] || ["select_bitmap_document","set_bitmap_view","manage_bitmap_project","undo_bitmap_edit","redo_bitmap_edit","close_bitmap_document","import_bitmap_images","generate_bitmap","register_generated_images","save_bitmap_documents"].includes(name) || (name==="project_versions"&&args.action!=="list"&&args.action!=="history") || (name==="import_project_chunk"&&args.last))){saveFolderView(w);loadedRevision=w.meta.revision;}
      if(r?.structuredContent){
        r.structuredContent={sessionHash:resolveSessionHash(args.sessionHash),...r.structuredContent,...folderInfo(w)};
        if(w&&entry)r.content[0].text+=" · 工作目录 "+w.directory;
      }
      return r;
    });
  };
  if(name==="wait_for_change")return run();
  const job=folderQueue.then(run);folderQueue=job.catch(()=>{});return job;
}
function runBoundTool(name,args){
  if(["save_export_image","read_bitmap_chunk","wait_for_change","describe_bitmap_tools","get_bitmap_image","list_bitmap_sessions"].includes(name))
    return executeTool(name,args);
  const run=async()=>{
    const h=resolveSessionHash(args.sessionHash);
    if(h && name!=="set_bitmap_view" && name!=="import_project_chunk" && !(name==="project_versions" && ["open","list"].includes(args.action))) ensureProjects(h);
    const grouping=name==="transform_vector_elements" && ["group","ungroup"].includes(args.operation);
    const label=grouping?(args.operation==="group"?"SVG 打组":"SVG 取消编组"):editLabels[name] || (name==="manage_bitmap_project"&&args.action==="rename"?"项目改名":
      ["generate_bitmap","register_generated_images"].includes(name)&&args.replaceIndex!=null?"AI 重绘":null);
    if(label && Number.isInteger(args.index) && ["write_layer_pixels","replace_layer_image","set_layer_offset","set_layer_transform","set_layer_blend","set_layer_adjustments","reset_layer_effects"].includes(name)){
      const layer=readDocumentModel(h).layers.find(l=>l.index===args.index);
      if(layer?.effects?.stackAdjustment)throw Error("请选择内容图层。调整图层可单独编辑蒙版和调色参数");
    }
    const before=label?startEdit(h,args):null;
    if(name==="crop_canvas" || (name==="resize_canvas" && args.syncLayers)){
      const state=readDocumentModel(h),doc=state.documents.find(d=>d.id===(args.documentId||state.activeDocumentId));
      if(state.layers.some(l=>doc?.layerIndexes.includes(l.index) && l.effects?.original))
        throw Error("该项目含智能对象，请先解除保护或仅调整画布尺寸");
    }
    if(label && ["write_layer_pixels","write_layer_svg","add_vector_element","update_vector_element","move_vector_element","delete_vector_element","delete_vector_elements","transform_vector_elements","boolean_vector_elements","rasterize_layer"].includes(name)){
      if(readDocumentModel(h).layers.find(l=>l.index===args.index)?.effects?.original) throw Error("请先解除智能对象保护，或使用替换内容");
    }
    const r=await executeTool(name,args);
    const sc=r?.structuredContent;
    const target=sc?.sessionHash || h || resolveSessionHash();
    if(label) {
      finishEdit(target,before,label);
      if(sc && !sc.documents && target) sc.history=projectHistory(target,stateFor(target).activeDocument);
    }
    else if(["generate_bitmap","register_generated_images","manage_bitmap_project","import_bitmap_images","select_bitmap_session","close_bitmap_document"].includes(name) ||
      (name==="import_project_chunk"&&args.last)) ensureProjects(target);
    if(sc?.documents && sc.activeDocument) sc.history=projectHistory(target,sc.activeDocument);
    if(sc && (name==="undo_bitmap_edit"||name==="redo_bitmap_edit"||name==="project_versions")) sc.revisionApplied=!!sc.documents;
    return r;
  };
  const job=edits.then(run);
  edits=job.catch(()=>{});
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
      // 只读元数据：不内联 base64，Agent 可安全地先看一眼标签页/图层结构。
      const snap = readSessionState(h, getView(h), { inline: false });
      const dir = snap.directory || null;
      const pageOf = new Map();
      for (const d of snap.documents) for (const i of d.layerIndexes) pageOf.set(i, d);
      const layers = snap.layers.map((l) => ({
        index: l.index, name: l.name, fileName: l.fileName,
        path: dir ? `${dir}/${l.fileName}` : null,
        width: l.width, height: l.height, offsetX: l.offsetX, offsetY: l.offsetY,
        rotation: l.rotation || 0, scaleX: l.scaleX ?? 1, scaleY: l.scaleY ?? 1,
        blend: l.blend || "normal", adjustments: l.adjustments || null,
        visible: l.visible, locked: l.locked, opacity: l.opacity,
        documentId: pageOf.get(l.index)?.id || null,
      }));
      const pages = snap.documents.map((d) => ({
        id: d.id, projectId: d.projectId, tabLabel: d.tabLabel, name: d.name, kind: d.kind, groupKind: d.groupKind,
        layerCount: d.layerCount, layerIndexes: d.layerIndexes,
        width: d.width, height: d.height, active: d.id === snap.activeDocumentId,
      }));
      if (!pages.length) return okResult("当前会话没有图片", { sessionHash: h, directory: dir, activeProjectId:snap.activeProjectId, archivedDocuments:snap.archivedDocuments || [], pages, layers });
      const text = `当前会话 ${pages.length} 个标签页、${layers.length} 个图层：\n${pages.map((p) => `${p.tabLabel}「${p.name}」${p.kind === "stack" ? `分层图 ${p.layerCount} 层` : "单图"} ${p.width || "?"}×${p.height || "?"}（documentId=${p.id}${p.active ? "，当前" : ""}）`).join("\n")}`;
      return okResult(text, { sessionHash: h, directory: dir, activeProjectId:snap.activeProjectId, archivedDocuments:snap.archivedDocuments || [], pages, layers, totalLayers: layers.length });
    }
    case "get_bitmap_image": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await getImageRefs(h, {
        documentId: args.documentId, mode: args.mode, layerIndex: args.layerIndex,
        inline: args.inline !== false,
      });
      const strip = (o) => { if (!o) return o; const { base64, ...rest } = o; return rest; };
      const lines = [`标签页 ${r.tabLabel || ""}「${r.pageName}」${r.pageKind === "stack" ? `分层图 ${r.pageLayerCount} 层` : "单图"} ${r.canvas.width || "?"}×${r.canvas.height || "?"}，mode=${r.mode}。`];
      for (const img of r.images) lines.push(`- 图层 index=${img.layerIndex}「${img.name}」${img.width || "?"}×${img.height || "?"}，画布内偏移 (${img.offsetX}, ${img.offsetY})，文件 ${img.path}`);
      if (r.merged) lines.push(`- 合并参考单图 ${r.merged.width}×${r.merged.height}（${r.merged.from} 层合成，未注册）：${r.merged.path}`);
      lines.push(r.note);
      const content = [{ type: "text", text: lines.join("\n") }];
      for (const img of r.images) {
        if (img.base64) content.push({ type: "image", data: img.base64, mimeType: img.mime || "image/png" });
      }
      if (r.merged?.base64) content.push({ type: "image", data: r.merged.base64, mimeType: "image/png" });
      return { content, structuredContent: { ...r, images: r.images.map(strip), merged: strip(r.merged) } };
    }
    case "replace_layer_image": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await replaceLayerImage(h, { index: args.index, sourcePath: args.sourcePath, dataUrl: args.dataUrl });
      bumpRevision(h);
      return okResult(
        `已用新图替换图层 index=${r.index}（${r.width}×${r.height}，${r.fileName}），图层数仍为 ${r.layerCount}`,
        { ...stateFor(h), replaced: r },
      );
    }
    case "add_layer": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await addLayer(h, {
        documentId: args.documentId, name: args.name, width: args.width, height: args.height,
        fillColor: args.fillColor, source: args.source,sourcePath:args.sourcePath,dataUrl:args.dataUrl, fromIndex: args.fromIndex, mode: args.mode,
      });
      bumpRevision(h);
      const text = `${r.duplicated ? "已复制图层" : "已新建图层"}「${r.name}」（index=${r.index}，${r.width}×${r.height}，${r.format === "svg" ? "矢量 SVG" : "位图 PNG"}）`
        + (r.converted ? `；标签页已升级为分层图 ${r.documentId}` : "")
        + (r.draft ? "；内容在内存里（标签页显示 *），Ctrl+S / save_bitmap_documents 才落盘" : "")
        + `；当前 ${r.layerCount} 层`;
      return okResult(text, { ...stateFor(h), addedLayer: r });
    }
    case "rename_layer": {
      const h = resolveSessionHash(args.sessionHash);
      const result = renameLayer(h,args.index,args.name,args.documentId);
      bumpRevision(h);
      return okResult("图层已重命名",result);
    }
    case "delete_layer": {
      const h = resolveSessionHash(args.sessionHash);
      const r = deleteLayer(h, args.index);
      bumpRevision(h);
      return okResult(
        `已删除图层 index=${r.index}（${r.name}）；PNG 保留在会话目录，该标签页剩 ${r.layerCount} 层`,
        { ...stateFor(h), deletedLayer: r },
      );
    }
    case "write_layer_pixels": {
      const h = resolveSessionHash(args.sessionHash);
      const r = writeLayerPixels(h, args.index, args.dataUrl, args.brushBase);
      // 故意不 bumpRevision：落笔方已经把画布换成本地 canvas，回推整份内联状态只会白烧带宽。
      return okResult(
        `已写入图层 index=${r.index}（${r.width}×${r.height}，${Math.round(r.bytes / 1024)}KB），笔触栈深 ${r.depth}`,
        { painted: r },
      );
    }
    case "undo_layer_paint": {
      const h = resolveSessionHash(args.sessionHash);
      const r = undoLayerPaint(h);
      return okResult(
        r.restored ? `已回退图层 index=${r.index} 的上一笔（${r.kind === "svg" ? "SVG 内容" : "像素"}，剩余栈深 ${r.depth}）` : "没有可回退的笔触",
        { paintUndo: r },
      );
    }
    case "write_layer_svg": {
      const h = resolveSessionHash(args.sessionHash);
      const r = writeLayerSvg(h, args.index, args.svg);
      return okResult(
        `已更新图层 index=${r.index} 的矢量内容（${r.width}×${r.height}，${Math.round(r.bytes / 1024)}KB，内存草稿 · 标签页显示 *）`
        + `；要落盘请 save_bitmap_documents（Ctrl+S）`,
        { svgPainted: r },
      );
    }
    case "list_vector_elements": {
      const h = resolveSessionHash(args.sessionHash);
      const r = listVectorElements(h, args.index);
      return okResult(
        `图层 index=${r.index}（${r.width}×${r.height}）有 ${r.elementCount} 个图形元素`
        + (r.elementCount ? `：${r.elements.map((e) => `${e.elementId} ${e.type}`).join("、")}` : "")
        + (r.note ? `。${r.note}` : ""),
        { vectorElements: r },
      );
    }
    case "add_vector_element": {
      const h = resolveSessionHash(args.sessionHash);
      const r = addVectorElement(h, args.index, args.element);
      bumpRevision(h);
      const a = r.added;
      return okResult(
        `已在图层 index=${r.index} 加了 ${a.type} 元素 ${a.elementId}（草稿 · 标签页显示 *；Ctrl+S 存成 .svg）`,
        { vectorEdit: { ...r, action: "add" } },
      );
    }
    case "update_vector_element": {
      const h = resolveSessionHash(args.sessionHash);
      const patch = {};
      for (const k of ["fill", "grad", "stroke", "strokeWidth", "opacity", "x", "y", "width", "height", "cx", "cy", "rx", "ry", "x1", "y1", "x2", "y2", "r", "from", "to", "kind", "points", "holes", "rotation"]) {
        if (args[k] !== undefined && args[k] !== null) patch[k] = args[k];
      }
      const r = updateVectorElement(h, args.index, args.elementId, patch);
      bumpRevision(h);
      return okResult(
        `已修改元素 ${r.updated.elementId}（${r.updated.type}）：改了 ${Object.keys(patch).join("、")}`
        + `（草稿 · 标签页显示 *；Ctrl+S 落盘，undo_layer_paint 可回退）`,
        { vectorEdit: { ...r, action: "update" } },
      );
    }
    case "move_vector_element": {
      const h = resolveSessionHash(args.sessionHash);
      const r = moveVectorElement(h, args.index, args.elementId, args.dx, args.dy);
      bumpRevision(h);
      const m = r.moved;
      return okResult(
        `已移动元素 ${m.elementId}（${m.type}）：位移累计 (${m.moved?.dx ?? 0}, ${m.moved?.dy ?? 0})，`
        + `现在位置 x=${m.bbox?.x ?? "?"} y=${m.bbox?.y ?? "?"}（草稿 · Ctrl+S 落盘）`,
        { vectorEdit: { ...r, action: "move" } },
      );
    }
    case "delete_vector_element": {
      const h = resolveSessionHash(args.sessionHash);
      const r = deleteVectorElement(h, args.index, args.elementId);
      bumpRevision(h);
      return okResult(
        `已删除元素 ${r.removed.elementId}（${r.removed.type}），该层还剩 ${r.elementCount} 个元素（草稿 · Ctrl+S 落盘，undo_layer_paint 可回退）`,
        { vectorEdit: { ...r, action: "delete" } },
      );
    }
    case "delete_vector_elements": {
      const h = resolveSessionHash(args.sessionHash);
      const r = deleteVectorElements(h, args.index, args.elementIds);
      bumpRevision(h);
      return okResult(`已删除 ${r.removed.length} 个图形，该层还剩 ${r.elementCount} 个（草稿 · Ctrl+S 落盘）`,
        { vectorEdit: { ...r, action: "delete-many" } });
    }
    case "transform_vector_elements": {
      const h = resolveSessionHash(args.sessionHash);
      const r = transformVectorElements(h, args.index, args);
      bumpRevision(h);
      if(r.operation)return okResult((r.operation==="group"?"已打组":"已取消编组")+" · "+r.elementIds.length+" 个元素",{vectorEdit:{...r,action:r.operation}});
      return okResult(`已变形 ${r.transformed.length} 个图形（草稿 · Ctrl+S 落盘）`,
        { vectorEdit: { ...r, action: "transform" } });
    }
    case "boolean_vector_elements": {
      const h = resolveSessionHash(args.sessionHash);
      const r = booleanVectorElements(h, args.index, args.elementIds, args.operation);
      bumpRevision(h);
      return okResult(`布尔 ${args.operation}：${r.removedIds.length} 个图形 → ${r.added.length} 个多边形（草稿 · Ctrl+S 落盘）`,
        { vectorEdit: { ...r, action: "boolean" } });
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
      const text = r.total
        ? `已保存 ${r.total} 个矢量图层到磁盘：${r.saved.map((s) => `${s.fileName}（${Math.round(s.bytes / 1024)}KB）`).join("、")}；* 已清除`
        : "没有未保存的矢量图层（位图图层是即时落盘的）";
      return okResult(text, { ...stateFor(h), saved: r });
    }
    case "rasterize_layer": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await rasterizeLayer(h, args.index);
      bumpRevision(h);
      return okResult(
        `图层 index=${r.index} 已转成位图（${r.width}×${r.height}，${r.fileName}）；原始图已保存到 ${r.originalPath}，SVG 源文件 ${r.sourcePath}`,
        { ...stateFor(h), rasterized: r },
      );
    }
    case "list_bitmap_sessions": {
      const list = listSessions();
      return okResult(`${list.sessions.length} 个会话`, { sessions: list.sessions, current: list.current });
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
      if (![args.index, args.x, args.y].every((n) => typeof n === "number" && Number.isFinite(n))) {
        throw new RpcError(-32602, "index/x/y 必须是有限数字");
      }
      mutateView(h, (v) => {
        if (!v.offsets || typeof v.offsets !== "object") v.offsets = {};
        v.offsets[args.index] = { x: args.x, y: args.y };
      });
      bumpRevision(h);
      return okResult("图层位置已更新", stateFor(h));
    }
    case "set_layer_transform": {
      const h = resolveSessionHash(args.sessionHash);
      const i = Number(args.index);
      if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
      const snap = readSessionState(h, getView(h), { inline: false });
      const layer = snap.layers.find((l) => l.index === i);
      if (!layer) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
      const finite = (v) => typeof v === "number" && Number.isFinite(v);
      mutateView(h, (v) => {
        if (!v.transforms || typeof v.transforms !== "object") v.transforms = {};
        if (!v.offsets || typeof v.offsets !== "object") v.offsets = {};
        if (args.reset === true) {
          delete v.transforms[i];
          v.offsets[i] = { x: 0, y: 0 };
          return;
        }
        const cur = { rotation: layer.rotation || 0, scaleX: layer.scaleX || 1, scaleY: layer.scaleY || 1, ...(v.transforms[i] || {}) };
        if (finite(args.rotation)) cur.rotation = Math.max(-3600, Math.min(3600, args.rotation));
        if (finite(args.scaleX)) cur.scaleX = Math.max(0.01, Math.min(20, args.scaleX));
        if (finite(args.scaleY)) cur.scaleY = Math.max(0.01, Math.min(20, args.scaleY));
        v.transforms[i] = cur;
        const pos = v.offsets[i] || { x: layer.offsetX || 0, y: layer.offsetY || 0 };
        v.offsets[i] = { x: finite(args.x) ? args.x : pos.x, y: finite(args.y) ? args.y : pos.y };
      });
      bumpRevision(h);
      const st = stateFor(h);
      const now = st.layers.find((l) => l.index === i);
      return okResult(
        `图层「${now.name}」位置 (${now.offsetX}, ${now.offsetY})，旋转 ${Math.round(now.rotation)}°，缩放 ${now.scaleX}×${now.scaleY}`,
        st,
      );
    }
    case "set_layer_blend": {
      const h = resolveSessionHash(args.sessionHash);
      const i = Number(args.index);
      if (!Number.isInteger(i) || i < 0) throw new RpcError(-32602, "index 必须是非负整数");
      if (!BLEND_MODES.includes(args.mode)) throw new RpcError(-32602, `mode 必须是 ${BLEND_MODES.join(" / ")}`);
      const snap = readSessionState(h, getView(h), { inline: false });
      if (!snap.layers.some((l) => l.index === i)) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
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
      const snap = readSessionState(h, getView(h), { inline: false });
      const layer = snap.layers.find((l) => l.index === i);
      if (!layer) throw new RpcError(-32602, `未知图层 index: ${args.index}`);
      let patch;
      try { patch = normalizeAdjustments(args.adjustments ?? null); }
      catch (e) { throw new RpcError(-32602, e.message); }
      const next = patch === null ? null : normalizeAdjustments({ ...(layer.adjustments || {}), ...patch });
      mutateView(h, (v) => {
        if (!v.adjustments || typeof v.adjustments !== "object") v.adjustments = {};
        if (next) v.adjustments[i] = next;
        else delete v.adjustments[i];
      });
      bumpRevision(h);
      const keys = next ? Object.keys(next) : [];
      return okResult(
        keys.length ? `图层「${layer.name}」影调已更新：${keys.join("、")}` : `图层「${layer.name}」影调已清除`,
        stateFor(h),
      );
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
      const doc = snap.documents.find(d => d.layerIndexes.includes(args.index));
      if (!doc) throw new RpcError(-32602, "图层不存在或已归档");
      const chain = [...doc.layerIndexes];
      const pos = chain.indexOf(args.index);
      const target = args.targetIndex == null
        ? pos + (args.direction === "up" ? 1 : -1)
        : chain.indexOf(args.targetIndex);
      if (args.targetIndex != null && target < 0) throw new RpcError(-32602, "目标必须在同一标签页");
      if (target < 0 || target >= chain.length || target === pos)
        return okResult("图层已在目标位置", stateFor(h));
      chain.splice(pos, 1);
      chain.splice(target, 0, args.index);
      // Registry indices have gaps after archiving. Preserve each tab's actual stacking order.
      mutateView(h, v => {
        if(doc.width&&doc.height)v.canvasSizes[doc.id]={width:doc.width,height:doc.height};
        v.order = snap.documents.flatMap(d => d === doc ? chain : d.layerIndexes);
        v.selected = args.index;
      });
      bumpRevision(h);
      return okResult("图层顺序已更新", stateFor(h));
    }
    case "set_bitmap_view": {
      const h = resolveSessionHash(args.sessionHash);
      if(args.zoom!==undefined && !(Number.isFinite(args.zoom)&&args.zoom>0))throw new RpcError(-32602,"缩放必须大于零");
      if (args.documentId && args.documentId !== readDocumentModel(h).activeDocumentId) return okResult("已忽略旧标签页的视图更新");
      mutateView(h, (v) => {
        if (typeof args.panX === "number") v.view.panX = args.panX;
        if (typeof args.panY === "number") v.view.panY = args.panY;
        if (typeof args.zoom === "number") v.view.zoom = args.zoom;
        if (args.selected !== undefined) v.selected = args.selected;
      });
      if(!args.quiet)bumpRevision(h);
      return okResult("视图状态已保存", { ok: true });
    }
    case "select_bitmap_session": {
      if (!validHash(args.sessionHash)) throw new RpcError(-32602, "无效的 sessionHash");
      const h = args.sessionHash.trim().toLowerCase();
      setWorkbenchSessionHash(h);
      return okResult("会话已切换（已同步到所有工作台进程）", stateFor(h));
    }
    case "manage_bitmap_project": {
      const h = manageProject(args.sessionHash,args);
      bumpRevision(h);
      return okResult("标签页项目已更新",stateFor(h));
    }
    case "select_bitmap_document": {
      const h = resolveSessionHash(args.sessionHash);
      const id = String(args.documentId || "");
      const docs = readDocumentModel(h).documents;
      if (!docs.some((d) => d.id === id)) throw new RpcError(-32602, `未知标签页: ${id}`);
      focusProject(h,id);
      bumpRevision(h);
      return okResult("标签页已切换", stateFor(h));
    }
    case "set_bitmap_selection": {
      const h = resolveSessionHash(args.sessionHash);
      const region = args.region === null ? null : (args.region && typeof args.region === "object" ? args.region : undefined);
      if (region === undefined) throw new RpcError(-32602, "无效的选区");
      if (region && !["rect", "polygon", "freehand"].includes(region.type)) throw new RpcError(-32602, "无效的选区类型");
      const documentId=args.documentId || readDocumentModel(h).activeDocumentId;
      if(documentId!==readDocumentModel(h).activeDocumentId)throw Error("当前标签页已切换，未改变新标签页的选区");
      mutateView(h, (v) => { v.selection = region ? { documentId, region } : null; });
      bumpRevision(h);
      return okResult(region ? "选区已保存" : "选区已清除", stateFor(h));
    }
    case "layer_effects": {
      const h=resolveSessionHash(args.sessionHash);
      if(args.action==="addAdjustmentLayer"){
        const state=readDocumentModel(h);
        const doc=state.documents.find(d=>d.id===state.activeDocumentId);
        if(!doc?.layerIndexes.includes(args.index)||!args.values)throw Error("请选择当前项目图层并提供调整参数");
        await addLayer(h,{documentId:doc.id,above:args.index,stackAdjustment:args.values});
      }else editEffects(h,args);
      bumpRevision(h);
      return okResult("图层效果已更新",stateFor(h));
    }
    case "project_versions":
    case "undo_bitmap_edit":
    case "redo_bitmap_edit": {
      const h=resolveSessionHash(args.sessionHash);
      if(name==="project_versions"){
        if(args.action==="list") return okResult("项目库",{projects:libraryList()});
        if(args.action==="history") return okResult("版本记录",projectHistory(h,stateFor(h).activeDocument,true));
        if(!["open","restore","snapshot"].includes(args.action)) throw Error("未知的项目操作");
      }
      const target=revisionAction(h,name==="project_versions"?args:{action:name==="undo_bitmap_edit"?"undo":"redo"});
      bumpRevision(target);
      return okResult("项目版本已更新",stateFor(target));
    }
    case "import_bitmap_images": {
      const h = resolveSessionHash(args.sessionHash);
      const hasDataUrls = Array.isArray(args.images) && args.images.length > 0;
      const hasPaths = Array.isArray(args.paths) && args.paths.length > 0;
      const wantsDownloads = args.fromDownloads === true || (typeof args.fromDownloads === "number" && args.fromDownloads > 0);
      if (!hasDataUrls && !hasPaths && !wantsDownloads) {
        throw new RpcError(-32602, "需要 images（data URL）、paths（本地路径）或 fromDownloads（下载目录）之一");
      }
      let result = { hash: h, added: [], origins: [], warnings: [], downloadsDir: downloadsDirs()[0] || null };
      if (hasDataUrls) {
        const r = await importImages(h, args.images);
        result = { ...result, ...r, warnings: r.warnings };
      }
      if (hasPaths || wantsDownloads) {
        const limit = typeof args.fromDownloads === "number" ? args.fromDownloads : 12;
        const r = await importImagePaths(result.hash || h, { paths: args.paths, fromDownloads: wantsDownloads, limit });
        // 路径/下载目录这一路是"点名的目标"：一个都没读到就报错，别静默成功。
        if (!r.added.length) {
          const reason = r.warnings.length ? r.warnings.join("；") : "没有可导入的图片";
          throw new RpcError(-32602, `导入失败：${reason}${r.downloadsDir ? `（下载目录：${r.downloadsDir}）` : ""}`);
        }
        result = {
          ...result, ...r,
          added: [...result.added, ...r.added],
          origins: [...(result.origins || []), ...(r.origins || [])],
          warnings: [...result.warnings, ...r.warnings],
        };
      }
      bumpRevision(result.hash);
      const s = stateFor(result.hash);
      return okResult(
        `已导入 ${result.added.length} 张图片${result.warnings.length ? `；${result.warnings.join("；")}` : ""}`,
        {
          ...s, imported: result.added, origins: result.origins || [],
          downloadsDir: result.downloadsDir || null, searchedDirs: result.searched || [],
          warnings: [...(s.warnings || []), ...result.warnings],
        },
      );
    }
    case "close_bitmap_document": {
      const h = resolveSessionHash(args.sessionHash);
      if (!args.restore && !args.deleteFiles && readDocumentModel(h).documents.find(d=>d.id===args.documentId)?.unsaved)
        await saveDocuments(h,{documentId:args.documentId});
      const r = closeDocument(h, args.documentId, { restore: args.restore === true, deleteFiles: args.deleteFiles === true });
      bumpRevision(h);
      const s = stateFor(h);
      const text = r.restored
        ? `已恢复标签页 ${r.documentId}（${r.restored} 张图片）`
        : `已关闭标签页 ${r.name || r.documentId}（${r.closed} 张图片${r.filesDeleted ? `，已删除 ${r.filesDeleted} 个文件` : "，PNG 保留可恢复"}）`;
      return okResult(text, { ...s, closedDocumentId: r.restored ? null : r.documentId, closed: r });
    }
    case "register_generated_images":
    case "generate_bitmap": {
      const h = resolveSessionHash(args.sessionHash);
      // generateAndRegister 已经把像素落盘、写进 images.json 并重建了文档模型；
      // 这里只回「模型结构 + 落盘回执」，不回像素：前端拿到后自己按模型加载。
      const r = name === "register_generated_images" ? await registerGeneratedImages(h,args) : await generateAndRegister(h,args);
      bumpRevision(h);
      const s = stateFor(h);
      const head = r.replaced
        ? `已生成并替换图层「${r.replaced.fileName}」（${r.replaced.bytes} 字节已落盘）`
        : `已生成 ${r.created.length} 张图片（${r.resultKind}），共 ${r.created.reduce((n, c) => n + c.bytes, 0)} 字节已落盘`;
      return okResult(
        `${head}，已写入 images.json 并重建文档模型（${r.model.totalDocuments} 个标签页 / ${r.model.totalLayers} 层）。像素未随回执返回，前端按模型加载。`,
        { ...s, generation: r, pixelsLoaded: false, loadWith: "get_bitmap_state" },
      );
    }
    case "resize_canvas": {
      const h = resolveSessionHash(args.sessionHash);
      const id = String(args.documentId || "");
      if (!Number.isFinite(args.width) || !Number.isFinite(args.height) || args.width < 1 || args.height < 1) {
        throw new RpcError(-32602, "width/height 必须是正数");
      }
      const width = Math.round(args.width), height = Math.round(args.height);
      // 同步所有图层：按比例缩放图层像素与偏移（真实改图）；否则只改画布。
      const r = await resizeCanvas(h, id, { width, height, syncLayers: args.syncLayers === true });
      bumpRevision(h);
      return okResult(
        r.syncLayers
          ? `画布调整为 ${width}×${height}，${r.scaledLayers} 个图层已等比同步`
          : `画布已调整为 ${width}×${height}（图层大小不变）`,
        { ...stateFor(h), resize: r },
      );
    }
    case "crop_canvas": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await cropCanvasLayers(h, String(args.documentId || ""), {
        x: Number(args.x), y: Number(args.y), width: Number(args.width), height: Number(args.height),
      });
      bumpRevision(h);
      return okResult(`画布与图层已裁剪到 ${r.width}×${r.height}（${r.cropped} 层）`, { ...stateFor(h), crop: r });
    }
    case "merge_layers_to_single": {
      const h = resolveSessionHash(args.sessionHash);
      const r = await mergeLayersToSingle(h, String(args.documentId || ""), args.name);
      bumpRevision(h);
      const hiddenNote = r.hidden ? `，另有 ${r.hidden} 个隐藏图层被丢弃` : "";
      return okResult(
        `已压平 ${r.mergedFrom} 层为单图 ${r.fileName}（${r.width}×${r.height}）：原 ${r.archived} 个图层已归档${hiddenNote}，可从项目历史恢复。`
        + `标签页 ${r.documentId || "（当前页）"} 现在只剩这一张位图；要接着改就基于它重画，或 add_layer 新开一层。`,
        { ...stateFor(h), merged: r },
      );
    }
    case "wait_for_change":
      return waitForChange(args.sessionHash, Number(args.sinceRevision) || 0, args.timeoutMs).then((r) => okResult(r.changed ? "状态已变化" : "无变化", r));
    case "describe_bitmap_tools": {
      const cat = describeCatalog(args);
      return okResult(describeText(cat), { ...cat, sessionHash: resolveSessionHash() });
    }
    default:
      throw new RpcError(-32601, `未知工具: ${name}`);
  }
}

// ---- HTML 资源 ----
// 界面资源通过 ui-assets 取：开发态读磁盘文件，打包态由 vite 换成 ?raw 内联（单文件里没有 app.html）。
function buildHtml() {
  const { html, js: appJs, konva: konvaJs } = uiAssets();
  const js = appJs.replace(/<\/script/gi, "<\\/script");
  const konva = konvaJs.replace(/<\/script/gi, "<\\/script");
  if (!html.includes("/*__APP_JS__*/")) throw new Error("app.html 缺少 /*__APP_JS__*/ 占位符");
  if (!html.includes("/*__KONVA__*/")) throw new Error("app.html 缺少 /*__KONVA__*/ 占位符");
  return html.replace("/*__KONVA__*/", ()=>konva).replace("/*__APP_JS__*/", ()=>js);
}

function readResource(params) {
  if (params?.uri !== RESOURCE_URI) throw new RpcError(-32602, `Unknown resource: ${params?.uri}`);
  return {
    contents: [{
      uri: RESOURCE_URI,
      mimeType: MIME,
      text: buildHtml(),
      _meta: { "qoder/ui": { availableDisplayModes: ["fullscreen"], preferredDisplayMode: "fullscreen" } },
    }],
  };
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
      extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MIME] } },
    },
    serverInfo: SERVER_INFO,
    instructions: "火山方舟不可用时，除非用户限定服务商，Agent 应自行选择并调用当前会话已授权、能完成任务的原生或其他 MCP 生图工具。仅在没有可用工具时提示「当前会话没有可用的生图工具，暂时无法生图。」不要自动弹配置面板。内容审核拒绝不得换工具重试。工作台外部生图结果只用 register_generated_images 回写一次。项目库和历史由 project_versions 管理，非破坏编辑用 layer_effects。会话下每个标签页都是独立子项目，含一张图或多层图。先 list_bitmap_pages 核对当前项目，按 documentId 定位，不跨项目混用图层。用 manage_bitmap_project 新建、改名、排序。这是 SeedreamKit 位图工作台。工具按场景分 10 组（入口 / 打开·保存·切换 / 预览与取图 / 生图与回写 / 图层调整 / 图层结构 / 落笔 / 画布操作 / 撤销重做）。不确定该用哪个工具时，先调 describe_bitmap_tools 看场景索引与调用链。动手前先 list_bitmap_pages 看清标签页与图层（层上带 format:svg 的是矢量层、带 draft:true 的是还没落盘的内存草稿），取图用 get_bitmap_image（矢量层会自动栅格化成 PNG 再给你）。图层分两种格式：新建图层默认是 SVG 矢量层（add_layer 传 mode:vector），内容先进内存、标签页显示 *，save_bitmap_documents（Ctrl+S）才落成 .svg；模型生成结果为位图。矢量层可以精确到单个图形：先 list_vector_elements({index}) 拿 elementId 与 bbox，再用 update_vector_element（改填充/描边/几何）/ move_vector_element（dx,dy 平移）/ delete_vector_element 只改那一个元素，同层其他图形不受影响——不要为了改一个矩形去 write_layer_svg 整层重写；界面上按 A 切到对象选择箭头，点画布里的图形即可选中，拖动微移、Delete 删除，选中后提要求会自动把图层与 elementId 带给 Agent。同一层内的落笔：位图走 write_layer_pixels，矢量走 write_layer_svg；SVG 纯色填充可直接修改图形或添加底色矩形。像素区域填充、裁剪、同步缩放要求位图，先 rasterize_layer 转换。真正改写磁盘的只有 generate_bitmap / replace_layer_image / import_bitmap_images / merge_layers_to_single / crop_canvas / resize_canvas(syncLayers) / write_layer_pixels / save_bitmap_documents / rasterize_layer，其余是可撤销的视图状态或内存草稿（落笔可用 undo_layer_paint 回退）。模型返回的图片一律先落盘、再写 images.json 建文档模型、最后才加载到界面（generate_bitmap 回执只含结构与字节数，不含像素；要看图调 get_bitmap_image，要看界面调 get_bitmap_state）。绘画与排版在界面里完成：文字工具（T）支持字体库、字号、字重、斜体、下划线、删除线、对齐、字距、行高、描边、阴影、不透明度、旋转。"
  };
}

let uiSupported = false;

export function handleRpc(msg) {
  if (!msg || msg.jsonrpc !== "2.0") return rpcError(msg?.id ?? null, -32600, "Invalid Request");
  const { id, method } = msg;
  const isNotification = id === undefined || id === null;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};
  try {
    let result;
    switch (method) {
      case "initialize": result = initializeResult(params); break;
      case "notifications/initialized":
      case "notifications/cancelled":
      case "notifications/progress": return null;
      case "ping": result = {}; break;
      case "tools/list": {
        const list = orderedTools();
        result = { tools: uiSupported ? list : list.filter((t) => (t._meta?.ui?.visibility || []).includes("model")) };
        break;
      }
      case "tools/call": {
        const args = params?.arguments || {};
        if (args.sessionHash !== undefined && !validHash(args.sessionHash)) throw new RpcError(-32602, "无效的 sessionHash");
        result = invokeTool(params?.name,args);
        break;
      }
      case "resources/list":
        result = { resources: [{ uri: RESOURCE_URI, name: "SeedreamKit 位图工作台", mimeType: MIME, description: "图片浏览与 PNG 分图叠加显示" }] };
        break;
      case "resources/read": result = readResource(params); break;
      default:
        if (isNotification) return null;
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
    const finish = (r) => isNotification ? null : { jsonrpc: "2.0", id, result: r };
    if (result && typeof result.then === "function") {
      return result.then(finish, (e) => {
        if (e?.fallback) return finish({
          isError:true, content:[{type:"text",text:e.fallback.message}],
          structuredContent:{success:false,error:e.fallback}
        });
        process.stderr.write(`[SeedreamKit] ${method} failed: ${e?.stack || e?.message}\n`);
        return isNotification ? null : rpcError(id, e?.code || -32603, e?.message || "Internal error");
      });
    }
    return finish(result);
  } catch (e) {
    process.stderr.write(`[SeedreamKit] ${method} failed: ${e.stack || e.message}\n`);
    return isNotification ? null : rpcError(id, e.code || -32603, e.message || "Internal error");
  }
}

function rpcError(id, code, message) { return { jsonrpc: "2.0", id, error: { code, message } }; }

/** 启动 stdio 传输。 */
export function startStdio() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { process.stderr.write(`[SeedreamKit] bad JSON: ${e.message}\n`); return; }
    const write = (r) => { if (r) process.stdout.write(`${JSON.stringify(r)}\n`); };
    const res = handleRpc(msg);
    if (res && typeof res.then === "function") res.then(write); else write(res);
  });
  rl.on("close", () => {
    for (const list of waiters.values()) for (const w of list) clearTimeout(w.timer);
    waiters.clear();
    process.exit(0);
  });
  process.stderr.write(`[SeedreamKit] stdio ready; root=${seedreamRoot()}\n`);
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  startStdio();
}
