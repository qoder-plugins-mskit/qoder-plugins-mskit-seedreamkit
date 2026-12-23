import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
const source = readFileSync(new URL("./app.js",import.meta.url),"utf8");
const pixelLoader=source.slice(source.indexOf("  function createPixelCache("),source.indexOf("  async function callTool("));
// Delayed pixel reads must not override the last tab click.
{
  const calls = [], applied = [], errors = [];
  let release,loaded;
  const started=new Promise(resolve=>{loaded=resolve;});
  const ctx = {
    setTimeout,$:()=>({querySelectorAll:()=>[]}),
    sessionHash:"local", activeDocId:"A", refreshId:0, refreshing:true,
    standalone:false, disposed:false, text:{items:[]},
    rpcTool:async (_, {documentId:id}) => {
      calls.push(id);
      if (id==="bad") throw Error("timeout");
      return {structuredContent:{activeDocumentId:id, sessionHash:"local", layers:[]}};
    },
    loadPixels:s=>s.activeDocumentId==="B" ? new Promise(resolve=>{release=resolve;loaded();}) : Promise.resolve(),
    applyState:s=>{applied.push(s.activeDocumentId);ctx.activeDocId=s.activeDocumentId;},
    setSendStatus:msg=>errors.push(msg)
  };
  runInNewContext(source.slice(source.indexOf("  let tabSwitch ="),source.indexOf("  function selectLayer(index)")),ctx);
  const roundTrip=ctx.selectDocument("B");
  ctx.selectDocument("A");
  await roundTrip;
  assert.deepEqual(calls,[]);
  const first=ctx.selectDocument("B");
  await Promise.resolve();
  assert.deepEqual(calls,["B"],"a single click after settling must start without a timer");
  await started;
  ctx.selectDocument("C");
  ctx.selectDocument("A");
  release();
  await first;
  assert.deepEqual(calls,["B","A"]);
  assert.deepEqual(applied,["A"]);
  await ctx.selectDocument("bad");
  assert.match(errors[0],/timeout/);
  await ctx.selectDocument("C");
  assert.deepEqual(applied,["A","C"]);
  calls.length=0;
  const burst=Array.from({length:100},(_,i)=>ctx.selectDocument(i%2?"A":"B"));
  await Promise.all(burst);
  assert.deepEqual(calls,["A"]);
  let rendered,finishRender;
  const rendering=new Promise(resolve=>{rendered=resolve;});
  ctx.applyState=async s=>{
    ctx.activeDocId=s.activeDocumentId;
    if(s.activeDocumentId==="C")await new Promise(resolve=>{finishRender=resolve;rendered();});
  };
  const switching=ctx.selectDocument("C");
  await rendering;
  ctx.selectDocument("A");
  await new Promise(resolve=>setTimeout(resolve,160));
  assert.deepEqual(calls,["A","C"]);
  finishRender();
  await switching;
  assert.deepEqual(calls,["A","C","A"]);
}
console.log('Tab switching passed');
// The host serializes RPCs. Never enqueue more chunks for a superseded document.
{
  let active=true;
  const calls=[];
  const ctx={state:null,disposed:false,rpcTool:async(_,args)=>{
    calls.push(args.index);active=false;
    return {structuredContent:{data:"YWJj",next:24576}};
  }};
  runInNewContext(pixelLoader,ctx);
  const s={pixelsLoaded:false,activeDocumentId:"A",documents:[{id:"A",layerIndexes:[0,1,2,3]}],
    layers:[0,1,2,3].map(index=>({index,stamp:"stamp"}))};
  await ctx.loadPixels(s,()=>active);
  assert.deepEqual(calls,[0]);
  assert.equal(s.pixelsLoaded,false);
  assert.ok(s.layers.every(l=>!l.src));
}
console.log("Stale pixel chunk cancellation passed");
{
  let reads=0;
  const ctx={state:null,disposed:false,rpcTool:async()=>{
    reads++;
    return {structuredContent:{data:"YWJj",next:null}};
  }};
  runInNewContext(pixelLoader,ctx);
  async function visit(index,stamp="v1",sessionHash="one",fileName=index+".png"){
    const s={sessionHash,activeDocumentId:"doc",pixelsLoaded:false,
      documents:[{id:"doc",layerIndexes:[index]}],layers:[{index,stamp,fileName,mime:"image/png"}]};
    await ctx.loadPixels(s);
    assert.equal(s.layers[0].src,"data:image/png;base64,YWJj");
    ctx.state=s;
  }
  await visit(0);
  ctx.state.layers[0].src="local draft";
  await visit(1);
  await visit(0);
  assert.equal(reads,2,"returning to an unchanged layer reuses the file, never an unsaved draft");
  await visit(0,"v2");
  await visit(0,"v2","one","renamed.png");
  await visit(0,"v2","two","renamed.png");
  await visit(0,"v2","one","renamed.png");
  assert.equal(reads,6,"file changes and switching sessions invalidate cached pixels");
  const cache=ctx.createPixelCache("one",6);
  const layers=[0,1,2].map(index=>({index,src:"abc",stamp:"v1",fileName:index+".png"}));
  cache.put(layers[0]);cache.put(layers[1]);
  assert.equal(cache.get(layers[0]),"abc");
  cache.put(layers[2]);
  assert.equal(cache.get(layers[1]),undefined);
  cache.put({...layers[1],src:"oversize"});
  assert.equal(cache.get(layers[1]),undefined);
  assert.equal(cache.get(layers[0]),"abc");
  assert.equal(cache.get(layers[2]),"abc");
}
console.log("Tab pixel cache, version checks, session isolation and eviction passed");
// Keep the active selection tool when re-clicked on a fresh tab, with one region per tab.
{
  const documents=[{id:"A",layerIndexes:[0]},{id:"B",layerIndexes:[1]}];
  const ctx={
    state:{documents},activeDocId:"A",selectedIndex:0,standalone:true,disposed:false,
    selection:{kind:"rect",points:[[5,8],[25,38]],bbox:{x:5,y:8,width:20,height:30},closed:true},
    tool:"rect",drawing:false,refreshId:0,refreshing:false,paint:{},maskDrawing:null,maskTarget:null,
    currentDoc:()=>documents.find(d=>d.id===ctx.activeDocId),
    selectionLayer:()=>({index:ctx.currentDoc().layerIndexes[0],format:"png"}),
    selectLayer:i=>ctx.selectedIndex=i,findLayer:()=>ctx.selectionLayer(),layerShown:()=>true,
    drawSelection(){},setSendStatus(){},fitView(){},syncPixelSelection(){},
    applyState(s){
      ctx.state=s;ctx.activeDocId=s.activeDocumentId;ctx.selectedIndex=s.selected;
      ctx.selection=null;
    }
  };
  for(const [start,end] of [
    ["  function setTool(next,","  // ---- 撤销/重做"],
    ["  const previewSelections=","  function selectLayer(index)"],
    ["  function onSelectionDown(","  function clearSelection()"],
    ["  function downsample(","  function describeRegion("]
  ])runInNewContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))),ctx);
  await ctx.switchDocument("B");
  assert.equal(ctx.state.selection,null);
  for(const tool of ["poly","free","pick","rect"]){
    ctx.tool=tool;
    ctx.setTool(tool);
    assert.equal(ctx.tool,tool);
  }
  ctx.onSelectionDown({evt:{}},{x:10,y:15},[10,15]);
  ctx.selection.points[1]=[60,80];ctx.drawing=false;
  ctx.finishSelection();
  assert.equal(ctx.selection.layerIndex,1);
  assert.equal(ctx.regionForMessage().width,50);
  await ctx.switchDocument("A");
  assert.equal(ctx.state.selection.region.width,20);
  assert.equal(ctx.selectedIndex,0);
}
console.log("Independent tab selections and repeated tool activation passed");
const markup = readFileSync(new URL("./app.html",import.meta.url),"utf8");
const element = () => ({
  children:[], append(...items){this.children.push(...items);},replaceChildren(){this.children=[];},
  select(){}, setAttribute(){}, showModal(){this.open=true;}, close(){this.open=false;},
  _events:{}, addEventListener(type,fn){(this._events??={})[type]=fn;},
  getContext(){
    const noop=()=>{};
    return {clearRect:noop,fillRect:noop,beginPath:noop,moveTo:noop,lineTo:noop,stroke:noop,arc:noop,fill:noop,setLineDash:noop};
  },
  getBoundingClientRect(){return {left:0,top:0,width:288,height:168};},
  get valueAsNumber(){return Number(this.value);}
});
const nodes = new Map();
const $ = id => {
  assert.ok(markup.includes('id="'+id+'"'));
  if (!nodes.has(id)) nodes.set(id,element());
  return nodes.get(id);
};
const calls = [];
const docs = ["A","B"].map(id=>({id,tabLabel:id,name:id,width:800,height:600,kind:"single"}));
const ctx = {$,sessionHash:"abc",activeDocId:"A",currentDoc:()=>docs[0],text:{items:[]},
  document:{createElement:element},state:{documents:docs,archivedDocuments:[{id:"C",name:"C",layerCount:2}]},
  callTool:async(name,args)=>{calls.push({name,...args});return {structuredContent:{}};},
  applyState(){},selectDocument:async id=>calls.push({open:id}),closeDocumentTab:async id=>calls.push({archive:id})
};
runInNewContext(source.slice(source.indexOf('  const projects = $("projects")'),source.indexOf("  async function closeDocumentTab")),ctx);
$("new-tab").onclick();
assert.ok($("projects").open);
const rows = ()=>$("project-list").children;
const click = async (row,label)=>rows()[row].children.find(el=>el.textContent===label).onclick();
rows()[0].children[1].value="Cover";
await click(0,"改名");
assert.equal(calls.pop().name,"Cover");
await click(0,"↓"); assert.equal(calls.pop().position,2);
await click(1,"归档"); assert.equal(calls.pop().archive,"B");
await click(3,"恢复"); assert.equal(calls.pop().restore,true);
await click(1,"打开"); assert.equal(calls.pop().open,"B");
$("new-tab").onclick();
$("project-form").onsubmit({preventDefault(){}});
await new Promise(resolve=>setImmediate(resolve));
const create = calls.pop();
assert.ok(create.action==="create" && create.width===800 && create.height===600);
assert.equal($("projects").open,false);
console.log("Project manager actions passed");

// Exercise the delegated double-click handler without a browser host.
{
  const layer={index:0,name:"产品"};
  const row={dataset:{index:"0"},draggable:true,querySelector:()=>label};
  let editor, dblclick;
  const label={replaceWith(el){editor=el;}};
  const events={};
  const list={addEventListener(name,fn){if(name==="dblclick") dblclick=fn;}};
  const requests=[];
  const context={
    $:()=>list,document:{createElement:()=>({setAttribute(){},focus(){},select(){},replaceWith(){},
      addEventListener(type,fn){events[type]=fn;}})},
    findLayer:()=>layer, sessionHash:"abc",activeDocId:"stack-a",standalone:false,
    rpcTool:async(tool,args)=>requests.push([tool,args]),setSendStatus(){},updateTargetLabel(){}
  };
  const start=source.indexOf("  let layerEditor = null;");
  runInNewContext(source.slice(start,source.indexOf('  $("layers").addEventListener("click"',start)),context);
  const begin=()=>dblclick({target:{closest:q=>q===".layer-row"?row:null},preventDefault(){}});
  const key=(key,isComposing=false)=>events.keydown({key,isComposing,preventDefault(){},stopPropagation(){}});
  begin(); assert.equal(row.draggable,false);
  editor.value="正文"; key("Enter",true); assert.equal(requests.length,0);
  key("Enter"); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(layer.name,"正文");assert.equal(requests[0][0],"rename_layer");assert.ok(row.draggable);
  begin(); editor.value="取消"; key("Escape"); events.blur(); assert.equal(requests.length,1);
  begin(); editor.value="主标题"; events.blur(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(layer.name,"主标题");assert.equal(requests.length,2);
  console.log("Layer double-click, IME, Enter, Escape and blur passed");
}


// Legacy indices only select an existing local session. Never open paths from user JSON.
{
  const hash = "a".repeat(64);
  const file = {size:200,text:async()=>JSON.stringify({sessionHash:hash,images:[{path:"ignored"}]})};
  const invoked=[];
  let available=false;
  ctx.rpcTool=async (name,args)=>{
    invoked.push(name);
    assert.equal(args.sessionHash,hash);
    return {structuredContent:{documents:available?docs:[],warnings:[]}};
  };
  ctx.loadPixels=async()=>{};
  ctx.setSendStatus=()=>{};
  runInNewContext(source.slice(source.indexOf("  async function importProjectFile("),source.indexOf('  $("project-export").onclick')),ctx);
  await assert.rejects(ctx.importProjectFile(file),/原会话文件缺失/);
  assert.deepEqual(invoked,["get_bitmap_state"]);
  available=true;
  await ctx.importProjectFile(file);
  assert.equal(invoked.at(-1),"select_bitmap_session");
  console.log("Legacy JSON reconnect and missing-directory checks passed");
}

// Exercise the real dialog handlers against a mock host.
{
  const studioSource=source.slice(source.indexOf("  const studio=$"),source.lastIndexOf("  boot();"));
  const l={name:"图层",index:0,effects:{adjustments:[]}};
  const actions=[];
  const ctx={
    $,document:{createElement:element},text:{items:[]},paint:{session:null},maskTarget:null,selectedIndex:0,
    currentDoc:()=>({name:"示例",layerIndexes:[0]}),findLayer:()=>l,
    selection:{kind:"rect",points:[[1,2],[5,7]]},layerNodes:new Map([[0,{getTransform:()=>({copy:()=>({invert:()=>({point:p=>p})})})}]]),
    ADJ_LABELS:{brightness:"亮度",contrast:"对比度",saturation:"饱和度",hue:"色相"},
    downsample:p=>p,adjustmentLabels:()=>[],setSendStatus(){},applyState(){},teardownPaint(){},
    clamp01:v=>Math.min(1,Math.max(0,v)),evalCurve:(pts,x)=>{if(x<=pts[0][0])return pts[0][1];for(let i=1;i<pts.length;i++){const[x0,y0]=pts[i-1],[x1,y1]=pts[i];if(x<=x1)return x1===x0?y1:y0+((y1-y0)*(x-x0))/(x1-x0);}return pts[pts.length-1][1];},
    callTool:async(name,args)=>{
      actions.push({name,...args});
      if(args.action==="list")return {structuredContent:{projects:[{name:"示例",key:"abc",width:2,height:2,count:1,updated:new Date()}]}};
      return {structuredContent:{activeDocument:{name:"示例"},versions:[],snapshots:[]}};
    },
    rpcTool:async(name,args)=>{
      actions.push({name,...args});
      if(name==="list_bitmap_sessions")return {structuredContent:{sessions:[{hash:"a".repeat(64),imageCount:2,mtime:Date.now(),current:true}]}};
      return {structuredContent:{documents:[docs[0]]}};
    },
    loadPixels:async()=>{},bakeTexts:async()=>{}
  };
  runInNewContext(studioSource,ctx);
  const press=async label=>{
    const buttons=$("studio-body").children.flatMap(n=>n.children);
    const b=buttons.find(n=>n.textContent===label);
    assert.ok(b,label);await b.onclick();
  };
  await $("library-open").onclick();await press("打开");
  assert.equal(actions.at(-1).name,"select_bitmap_session");
  assert.equal(actions.at(-1).sessionHash,"a".repeat(64));
  // 历史版本入口已从顶栏移除；直接调用 openHistory 验证快照仍可用
  await ctx.studioRun(()=>ctx.studioStart(ctx.openHistory));await press("创建快照");
  assert.ok(actions.some(a=>a.action==="snapshot"));
  ctx.layerShown=()=>true;
  ctx.setTool=(...args)=>ctx.brush=args;
  ctx.currentDoc=()=>({layerIndexes:[1,0]});
  await $("fx-mask").onclick();await press("黑色蒙版");
  assert.equal(actions.at(-1).below,true);
  assert.equal(actions.at(-1).color,"black");
  assert.equal(ctx.brush[1],"reveal");
  assert.equal(actions.at(-1).points.length,4);
  ctx.selection=null;
  await $("fx-mask").onclick();await press("白色蒙版");
  assert.equal(actions.at(-1).color,"white");
  assert.equal(actions.at(-1).points,undefined);
  assert.equal(ctx.brush[1],"hide");
  ctx.requestAnimationFrame=()=>1;
  await $("fx-adjust").onclick();
  const adjRow=label=>$("studio-body").children.find(n=>n.children?.[0]?.textContent===label);
  for(const [label,value] of [["黑场",10],["白场",90],["中间调",150]]){
    const input=adjRow(label).children[1];
    input.value=value;input.oninput();
  }
  const curveCanvas=$("studio-body").children.find(n=>n.className==="curve-wrap").children[0];
  curveCanvas._events.pointerdown({clientX:144,clientY:84,pointerId:1,preventDefault(){}});
  curveCanvas._events.pointermove({clientX:144,clientY:42,pointerId:1});
  curveCanvas._events.pointerup({clientX:144,clientY:42,pointerId:1});
  await press("添加本层调整");
  assert.equal(actions.at(-1).action,"adjust");
  assert.equal(actions.at(-1).values.levels.black,0.1);
  assert.equal(actions.at(-1).values.levels.white,0.9);
  assert.equal(actions.at(-1).values.levels.gamma,1.5);
  assert.equal(actions.at(-1).values.curves.length,3);
  assert.ok(Math.abs(actions.at(-1).values.curves[1][0]-0.5)<0.01 && actions.at(-1).values.curves[1][1]>0.7,"曲线拖动写入中间点");
  l.effects.adjustments=[{id:"adj",enabled:true,values:{brightness:0.3},mask:{enabled:true}}];
  ctx.maskTarget=null;
  ctx.selectLayer=()=>{};
  ctx.layerShown=()=>true;
  ctx.ADJ_LABELS={brightness:"亮度"};
  ctx.makeCanvas=()=>({getContext:()=>({fillRect(){},drawImage(){}})});
  ctx.maskStencil=()=>({});
  ctx.setTool=(tool,mode,id)=>actions.push({tool,mode,id});
  runInNewContext(source.slice(source.indexOf("  function adjustmentRow("),source.indexOf("  function renderSessions(")),ctx);
  const row=ctx.adjustmentRow(l,l.effects.adjustments[0],0);
  await row.children[1].onclick();
  assert.deepEqual(actions.at(-1),{tool:"brush",mode:"hide",id:"adj"});
  await row.children[2].onclick();
  await press("更新调整 1");
  assert.equal(actions.at(-1).id,"adj");
  assert.equal(actions.at(-1).values.brightness,0.3);
  await $("fx-smart").onclick();await press("转为智能对象");
  assert.equal(actions.at(-1).action,"smart");
  console.log("Project library, snapshots, mask, adjustment and smart object controls passed");
}

{
  const ring={style:{}},host={classList:{toggle(){}}};
  const ctx={tool:"brush",stage:{},hoverPoint:{x:22,y:41},maskDrawing:null,maskTarget:{index:0},
    paint:{brush:{size:100}},$:id=>id==="brush-ring"?ring:host,
    layerNodes:new Map([[0,{getAbsoluteScale:()=>({x:.2,y:.2}),getAbsoluteRotation:()=>0}]])};
  runInNewContext(source.slice(source.indexOf("  function updateRing()"),source.indexOf('  $("stage-host").addEventListener("mousemove"')),ctx);
  ctx.updateRing();
  assert.equal(ring.style.width,"20px");assert.equal(ring.style.height,"20px");
  ctx.tool=null;ctx.updateRing();assert.equal(ring.hidden,true);
  console.log("Adjustment mask, parameters and brush cursor at 20% zoom passed");
}

{
  const events={},writes=[],layer={opacity:1},label={},status={};
  const row={dataset:{index:"2"},querySelector:q=>q.includes("opacity")?label:status};
  const target={type:"range",closest:()=>row};
  const context={$:()=>({addEventListener:(type,fn)=>events[type]=fn}),refreshId:1,refreshing:true,
    standalone:false,pushLocalEdit(){},findLayer:()=>layer,docLayers:()=>[layer],layerShown:()=>true,
    layerNodes:new Map([[2,{opacity:v=>context.preview=v}]]),callTool:async(name,args)=>writes.push(args)};
  const start=source.indexOf("  let opacityWrites=");
  runInNewContext(source.slice(start,source.indexOf("  // ----",start)),context);
  assert.ok(!source.includes("row.draggable = total > 1"));
  assert.ok(source.includes("thumb.draggable = name.draggable = total > 1"));
  events.pointerdown({target});
  for(const value of [0,15,54]){
    target.value=value;
    events.input({target});
    assert.equal(context.preview,value/100);
    assert.equal(label.textContent,value+"%");
  }
  assert.equal(writes.length,0);
  await events.change({target});
  assert.equal(writes.length,1);
  assert.equal(writes[0].index,2);
  assert.equal(writes[0].opacity,.54);
  console.log("Opacity preview and single commit passed");
}

{
  const calls=[],dialog=$("folder-dialog");
  $("folder-form").elements=[];
  const ctx={$,refreshId:1,refreshing:false,tool:null,text:{items:[]},state:{requiresFolder:true},
    request:async()=>({structuredContent:{directory:"D:/测试 空格"}}),
    rpcTool:async(name,args)=>{calls.push({name,args});return {structuredContent:{workingDirectory:args.directory}};},
    loadPixels:async()=>{},applyState:s=>{ctx.state=s;},setSendStatus(){}};
  runInNewContext(source.slice(source.indexOf("  const folderDialog="),source.indexOf("  async function boot()")),ctx);
  ctx.standalone=false;
  for(const s of [{requiresFolder:true},{requiresFolder:true,folderError:"missing"},{workspaceMode:"folder",workingDirectory:"D:/测试 空格"}]){
    ctx.renderFolderState(s);
    assert.ok(!dialog.open);assert.equal(calls.length,0);
  }
  assert.ok($("folder-open").title.includes("测试 空格"));
  $("folder-open").onclick();assert.equal(dialog.open,true);
  assert.equal($("folder-cancel").hidden,false);
  assert.equal($("folder-submit").textContent,"打开项目");
  $("folder-cancel").onclick();assert.equal(dialog.open,false);
  $("folder-open").onclick();
  await $("folder-browse").onclick();
  assert.equal(ctx.state.workingDirectory,"D:/测试 空格");assert.equal(dialog.open,false);
  $("folder-open").onclick();assert.equal($("folder-cancel").hidden,false);
  $("folder-path").value="D:/another";
  $("folder-form").onsubmit({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.at(-1).name,"bitmap_workspace");assert.equal(calls.at(-1).args.directory,"D:/another");
  assert.equal(calls.at(-1).args.action,"open");
  // 新建项目：空文件夹校验由服务端负责，前端传 action=create
  $("new-project").onclick();assert.equal(dialog.open,true);
  assert.equal($("folder-submit").textContent,"新建项目");
  $("folder-path").value="D:/fresh";
  $("folder-form").onsubmit({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.at(-1).args.action,"create");assert.equal(calls.at(-1).args.directory,"D:/fresh");
  console.log("Folder open/create modes, cancel, picker and manual directory passed");
}

// Host image export dispatch: only the local writer can confirm the byte count.
{
  const start = source.indexOf("  function blobToDataUrl(blob)");
  const end = source.indexOf("  async function saveViaPicker(");
  const sent = [];
  const ctx = {
    hostCapabilities: { downloadFile: {} }, crypto: globalThis.crypto, sessionHash: null, disposed: false,
    FileReader: class {
      readAsDataURL(blob) {
        this.result = "data:" + blob.type + ";base64," + blob.data;
        this.onload();
      }
    },
    request: async (method, params, timeout) => {
      sent.push({ method, params, timeout });
      if (ctx.failHost) throw new Error("host boom");
      return ctx.hostResponse ?? {};
    },
    callTool: async (name, args) => {
      sent.push({ name, args });
      if (ctx.failServer) throw new Error("server boom");
      return { structuredContent: { saved: true, bytes: 7, fileName: "海报.png", directory: "/Downloads" } };
    },
  };
  runInNewContext(source.slice(start, end), ctx);
  const blob = { type: "image/png", size: 7, data: "UE5HREFUQQ==" };
  const r1 = await ctx.saveInHost("海报.png", blob);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, "save_export_image");
  assert.equal(sent[0].args.fileName, "海报.png");
  assert.equal(sent[0].args.dataUrl, "data:image/png;base64," + blob.data);
  assert.equal(r1.directory, "/Downloads");
  sent.length = 0;
  ctx.failServer = true;
  await assert.rejects(ctx.saveInHost("海报.png", blob), /server boom/);
  assert.equal(sent.length, 1);
  console.log("Host image export dispatch (server only) passed");
}
