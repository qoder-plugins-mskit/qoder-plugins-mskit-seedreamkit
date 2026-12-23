// Session-independent projects. Revision records reference immutable content by SHA-256.
import fs from "node:fs";
import path from "node:path";
import {createHash, randomUUID} from "node:crypto";
import {maskStroke,seedreamRoot, readDocumentModel, readRegistry, writeRegistry, writeFileAtomic,
  projectStyle, focusProject, mountRevision, restoreWorkspaceView, normalizeAdjustments, singleTone} from "./store.mjs";

const digest=data=>createHash("sha256").update(data).digest("hex");
const base=()=>path.join(path.dirname(seedreamRoot()),"seedream-projects");
const valid=id=>typeof id==="string" && /^[a-f0-9]{64}$/.test(id);
function file(id,type="projects"){
  if(!valid(id)) throw Error("无效的项目或素材编号");
  return path.join(base(),type,id+(type==="projects"?".json":""));
}
const bindings=new Map(), cache=new Map();
const binding=(hash,key)=>hash+"/"+key;
export const keyFor=(hash,d)=>d.libraryKey || digest(JSON.stringify([hash,d.projectId]));
function manifest(key){
  const p=file(key);
  return fs.existsSync(p)?JSON.parse(fs.readFileSync(p,"utf8")):null;
}
function save(m){
  fs.mkdirSync(path.join(base(),"projects"),{recursive:true});
  m.updated=new Date().toISOString();
  m.generation=randomUUID();
  writeFileAtomic(file(m.key),JSON.stringify(m));
}
function asset(id){
  const buf=fs.readFileSync(file(id,"objects"));
  if(digest(buf)!==id) throw Error("素材校验失败，已停止恢复");
  return buf;
}
function archive(dir,l){
  const p=path.join(dir,path.basename(l.fileName));
  const prior=cache.get(p);
  if(l.format!=="svg" && l.stamp && prior?.stamp===l.stamp && fs.existsSync(file(prior.id,"objects"))) return prior.id;
  const data=l.format==="svg"?Buffer.from(l.svg||""):fs.readFileSync(p);
  if(!data.length) throw Error("图层内容缺失，无法保存版本");
  const id=digest(data),target=file(id,"objects");
  if(!fs.existsSync(target)){
    fs.mkdirSync(path.dirname(target),{recursive:true});
    writeFileAtomic(target,data);
  }
  if(l.format!=="svg") cache.set(p,{stamp:l.stamp,id});
  return id;
}
const head=m=>m.timeline[m.cursor];
function capture(hash,state,d){
  const {dir,reg}=readRegistry(hash);
  let dirty=false;
  const layers=d.layerIndexes.map(i=>{
    const l=state.layers.find(l=>l.index===i),img=reg.images[i];
    const ext=l.format==="svg"?".svg":path.extname(l.fileName).toLowerCase();
    const ref=archive(dir,l);
    if(l.draft && img.saved_draft!==ref){img.saved_draft=ref;dirty=true;}
    return {draft:l.draft,uid:img.library_layer||img.id||String(i),asset:ref,name:l.name,format:l.format,
      ext:/^\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/.test(ext)?ext:".png",
      tool:l.tool,createdAt:l.createdAt,width:l.width,height:l.height,style:projectStyle(l),effects:l.effects||null};
  });
  if(dirty) writeRegistry(hash,reg);
  return {name:d.name,kind:d.kind,width:d.width,height:d.height,layers,
    selected:d.layerIndexes.indexOf(state.selected),region:state.selection?.documentId===d.id?state.selection.region:null};
}
function append(m,data,label){
  const signature=digest(JSON.stringify({...data,selected:null,layers:data.layers.map(({draft,...layer})=>layer)}));
  if(m.timeline[m.cursor]?.signature===signature) return;
  // Keep named snapshots and the abandoned branch available after an undo + edit.
  if(m.cursor<m.timeline.length-1) m.branches.unshift(m.timeline.at(-1));
  m.branches.length=Math.min(m.branches.length,20);
  m.timeline.splice(m.cursor+1);
  m.timeline.push({id:randomUUID(),at:new Date().toISOString(),label,signature,data});
  if(m.timeline.length>100) m.timeline.shift();
  m.cursor=m.timeline.length-1;
  save(m);
}
function linkPath(hash,key){
  if(!valid(hash)||!valid(key)) throw Error("无效的会话或项目");
  return path.join(seedreamRoot(),hash,".versions",key);
}
function mark(hash,m){
  const p=linkPath(hash,m.key);
  fs.mkdirSync(path.dirname(p),{recursive:true});
  writeFileAtomic(p,m.generation);
  bindings.set(binding(hash,m.key),m.generation);
}
export function ensureProjects(hash){
  if(!hash) return;
  const state=readDocumentModel(hash);
  for(const d of state.documents){
    const key=keyFor(hash,d);
    if(bindings.has(binding(hash,key))) continue;
    let m=manifest(key);
    if(!m){
      m={key,cursor:-1,timeline:[],snapshots:[],branches:[]};
      if(d.layerIndexes.some(i=>{const l=state.layers.find(l=>l.index===i);return !l.stamp&&!l.svg;})) continue;
      append(m,capture(hash,state,d),"初始版本");
    } else {
      const p=linkPath(hash,key);
      if(fs.existsSync(p) && fs.readFileSync(p,"utf8")!==m.generation){
        bindings.set(binding(hash,key),"stale");
        continue;
      }
      restoreWorkspaceView(hash,d,head(m).data);
    }
    mark(hash,m);
  }
}
export function libraryList(){
  const dir=path.join(base(),"projects");
  if(!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).flatMap(n=>{
    try {
      const m=manifest(n.slice(0,64)),d=head(m).data;
      return [{key:m.key,name:d.name,width:d.width,height:d.height,count:d.layers.length,updated:m.updated}];
    } catch {return [];}
  }).sort((a,b)=>b.updated.localeCompare(a.updated));
}
export function history(hash,d,full=false){
  if(!d) return {canUndo:false,canRedo:false};
  const m=manifest(keyFor(hash,d));
  if(!m) return {canUndo:false,canRedo:false};
  const brief=({id,label,at})=>({id,label,at});
  return {key:m.key,canUndo:m.cursor>0,canRedo:m.cursor+1<m.timeline.length,undoDepth:m.cursor,
    redoDepth:m.timeline.length-1-m.cursor,current:head(m).id,
    ...(full?{versions:m.timeline.map(brief).reverse(),snapshots:m.snapshots.map(brief),branches:m.branches.map(brief)}:{})};
}
export function startEdit(hash,args){
  if(!hash) return null;
  const s=readDocumentModel(hash);
  const i=args.index??args.replaceIndex;
  const d=s.documents.find(d=>i!=null?d.layerIndexes.includes(i):d.id===(args.documentId||s.activeDocumentId));
  if(!d) return null;
  const key=keyFor(hash,d),m=manifest(key);
  if(!m) throw Error("项目素材缺失，无法建立编辑前版本");
  if(bindings.get(binding(hash,key))!==m.generation) throw Error("项目在另一会话中已更新，请从项目库重新打开");
  return {key,projectId:d.projectId,generation:m.generation};
}
export function finishEdit(hash,before,label){
  if(!hash) return;
  ensureProjects(hash);
  if(!before) return;
  const s=readDocumentModel(hash),d=s.documents.find(d=>d.projectId===before.projectId);
  if(!d) return;
  const m=manifest(before.key);
  if(m.generation!==before.generation) throw Error("版本发生冲突，已保留项目库中的版本");
  append(m,capture(hash,s,d),label);
  mark(hash,m);
}
export function revisionAction(hash,args){
  if(args.action==="open"){
    const m=manifest(args.key);
    if(!m) throw Error("找不到该项目");
    const existing=hash?readDocumentModel(hash).documents.find(d=>keyFor(hash,d)===m.key):null;
    if(existing && bindings.get(binding(hash,m.key))===m.generation){
      focusProject(hash,existing.id);
      return hash;
    }
    const target=mountRevision(hash,m.key,head(m).data,existing,asset);
    mark(target,m);
    return target;
  }
  const state=readDocumentModel(hash),doc=state.documents.find(d=>d.id===state.activeDocumentId);
  if(!doc) throw Error("先打开一个项目");
  const m=manifest(keyFor(hash,doc));
  if(!m || bindings.get(binding(hash,m.key))!==m.generation) throw Error("请从项目库重新打开最新版本");
  if(args.action==="snapshot"){
    const label=String(args.label||"").trim().slice(0,80)||"手动快照";
    m.snapshots.unshift({...head(m),id:randomUUID(),label,at:new Date().toISOString()});
    save(m);
  } else if(args.action==="restore"){
    const target=[...m.timeline,...m.snapshots,...m.branches].find(v=>v.id===args.versionId);
    if(!target) throw Error("找不到该版本");
    mountRevision(hash,m.key,target.data,doc,asset);
    append(m,target.data,"恢复 · "+target.label);
  } else {
    const next=m.cursor+(args.action==="undo"?-1:1);
    if(!m.timeline[next]) return hash;
    mountRevision(hash,m.key,m.timeline[next].data,doc,asset);
    m.cursor=next;
    save(m);
  }
  mark(hash,m);
  return hash;
}

export function editEffects(hash,args){
  const state=readDocumentModel(hash), l=state.layers.find(x=>x.index===args.index);
  const doc=state.documents.find(d=>d.layerIndexes.includes(args.index));
  if(!l||!doc||doc.id!==state.activeDocumentId) throw Error("请选择当前项目中的图层");
  const {dir,reg}=readRegistry(hash),img=reg.images[l.index];
  const fx=img.effects ||= {adjustments:[]};
  if(fx.stackAdjustment){
    if(l.locked)throw Error("请先解锁调整图层");
    if(args.id||args.below||!["setAdjustmentLayer","mask","paintMask","invertMask","toggleMask","removeMask"].includes(args.action))throw Error("调整图层仅支持自身蒙版与参数");
    l.width=doc.width;l.height=doc.height;
  }
  const list=fx.adjustments ||= [];
  const item=list.find(a=>a.id===args.id);
  const maskOwner=args.id && ["mask","maskScope","paintMask","invertMask","toggleMask","removeMask"].includes(args.action)?item:fx;
  if(!maskOwner) throw Error("调整层不存在");
  if(fx.clipped && args.below)throw Error("剪切层只支持本层蒙版");
  switch(args.action){
    case "clip":
    case "unclip": {
      if(l.locked)throw Error("请先解锁图层");
      if(args.action==="unclip"){delete fx.clipped;break;}
      const below=doc.layerIndexes[doc.layerIndexes.indexOf(l.index)-1];
      if(below==null || reg.images[below]?.effects?.stackAdjustment)throw Error("剪切蒙版需要下方紧邻内容图层");
      if(fx.mask?.below)throw Error("请先将跨层蒙版改为仅本层");
      fx.clipped=true;
      break;
    }
    case "maskScope":
      if(args.id||!fx.mask||typeof args.below!=="boolean")throw Error("请选择已有的图层蒙版");
      fx.mask.below=args.below;break;
    case "mask": {
      let p=args.points;
      if(args.useSelection){
        if(p!==undefined)throw Error("useSelection 与 points 不能同时指定");
        const region=state.selection?.documentId===doc.id && state.selection.region;
        if(!region)throw Error("当前标签页没有选区");
        const {x,y,width:w,height:h}=region;
        const points=region.type==="rect"?[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]:region.points;
        if(!Array.isArray(points)||!points.every(t=>Array.isArray(t)&&t.length===2&&t.every(Number.isFinite)))throw Error("无效的画布选区");
        const rad=(l.rotation||0)*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
        p=points.map(([a,b])=>{
          const dx=a-(l.offsetX||0)-l.width/2,dy=b-(l.offsetY||0)-l.height/2;
          return [(dx*c+dy*s)/(l.scaleX||1)+l.width/2,(dy*c-dx*s)/(l.scaleY||1)+l.height/2];
        });
      }
      if(args.color!==undefined&&!["black","white"].includes(args.color))throw Error("无效蒙版颜色");
      if(p===undefined && args.color){
        maskOwner.mask={points:null,invert:args.color==="black",enabled:true,below:!args.id&&args.below===true};break;
      }
      if(!Array.isArray(p)||p.length<3||p.length>1024||!p.every(t=>Array.isArray(t)&&t.length===2&&t.every(n=>Number.isFinite(n)&&Math.abs(n)<10000000))) throw Error("请先绘制选区");
      maskOwner.mask={points:p,invert:args.color==="black",enabled:true,below:!args.id&&args.below===true};break;
    }
    case "paintMask": {
      if(l.locked || !l.visible) throw Error("请先解锁并显示图层");
      const mask=maskOwner.mask ||= {points:null,invert:false};
      const mark=maskStroke(args);
      if(mask.invert) mark.mode=mark.mode==="hide"?"reveal":"hide";
      mask.enabled=true;
      (mask.strokes ||= []).push(mark);
      break;
    }
    case "invertMask": case "toggleMask":
      if(!maskOwner.mask) throw Error("尚无蒙版");
      if(args.action==="invertMask") maskOwner.mask.invert=!maskOwner.mask.invert;
      else maskOwner.mask.enabled=!maskOwner.mask.enabled;
      break;
    case "removeMask": delete maskOwner.mask;break;
    case "setAdjustmentLayer": {
      if(!fx.stackAdjustment)throw Error("请选择独立调整图层");
      const tone=singleTone(args.values);
      if(Object.keys(tone)[0]!==Object.keys(fx.stackAdjustment)[0])throw Error("新增其他参数请叠加调整图层");
      fx.stackAdjustment=tone;
      break;
    }
    case "adjust": {
      const values=normalizeAdjustments(args.values);
      if(values && (values.blur || values.sharpen)) throw Error("模糊与锐化请使用图层影调设置");
      if(!values) throw Error("缺少调整参数");
      if(args.id&&!item) throw Error("调整层不存在");
      if(!item&&list.length>=24) throw Error("单个图层最多可添加 24 个调整层");
      if(item) item.values=values;
      else list.push({id:randomUUID(),enabled:true,values});
      break;
    }
    case "toggleAdjustment": case "removeAdjustment":
      if(!item) throw Error("找不到调整层");
      if(args.action==="toggleAdjustment") item.enabled=!item.enabled;
      else list.splice(list.indexOf(item),1);
      break;
    case "smart":
      if(!fx.original) fx.original={asset:archive(dir,l),format:l.format,ext:path.extname(l.fileName),width:l.width,height:l.height};
      break;
    case "restoreOriginal": {
      if(!fx.original) throw Error("尚未转为智能对象");
      const data=capture(hash,state,doc),source=fx.original;
      const target=data.layers[doc.layerIndexes.indexOf(l.index)];
      Object.assign(target,source,{draft:false});
      mountRevision(hash,keyFor(hash,doc),data,doc,asset);
      return;
    }
    case "detach": delete fx.original; break;
    default: throw Error("未知的图层操作");
  }
  writeRegistry(hash,reg);
}

export function forgetFolderBindings(hash){
  for(const key of bindings.keys())if(key.startsWith(hash+"/"))bindings.delete(key);
}
