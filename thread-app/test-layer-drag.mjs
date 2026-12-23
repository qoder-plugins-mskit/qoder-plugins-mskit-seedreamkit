import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";

// Exercise the UI handlers with Konva reporting a transparent, full-canvas top layer.
const source = readFileSync(new URL("./app.js",import.meta.url),"utf8").replaceAll("\r\n","\n");
const handlers = {};
const on = (key, fn) => { handlers[key] = fn; };
const makeNode = i => ({
  on, id: () => "layer-" + i, name: () => "bitmap-layer", visible: () => true,
  x: () => 50, y: () => 50, width: () => 100, height: () => 100,
  position(p) { this.x = () => p.x; this.y = () => p.y; }
});
const lower = makeNode(0), top = makeNode(4);
let point = {x:100,y:80}, saved, locked = false, view = {x:100,y:80};
const ctx = {
  stage: {on, getPointerPosition: () => point, scaleX: () => 0.2,
    x:()=>view.x, y:()=>view.y, position:p=>{view=p;}}, window: {addEventListener:on},
  canvasSize:{w:100,h:100}, setTool:next=>{ctx.tool=next;}, saveView(){}, updateZoom(){}, maskDrawing:null,
  transformer:{isAncestorOf:()=>false},vecTransform:null,vecLocalOf:()=>[50,50],
  node:top, l:{index:4}, layerNodes:new Map([[0,lower],[4,top]]), selectedIndex:0,
  tool:null, layerDrag:null, suppressLayerClick:false, findLayer:()=>({locked}),
  selectLayer:i=>{ctx.selectedIndex=i;}, saveLayerOffset:(...args)=>{saved=args;},
  uiLayer:{batchDraw(){}}, imageLayer:{batchDraw(){}}, setSendStatus(){},
  PAINT_TOOLS:[], standalone:false, cropMode:false, cropDrag:null, vecDrag:null, text:{}, paint:{}, drag:null, drawing:false
};
const localStart = source.indexOf("function toLocal(pointer)");
runInNewContext(source.slice(localStart, source.indexOf("\n  }",localStart)+4),ctx);
runInNewContext(source.slice(source.indexOf("function movePan(point)"),source.indexOf('stage.on("touchend"')),ctx);
for (const start of ['stage.on("mousedown touchstart"', 'window.addEventListener("mousemove"', 'window.addEventListener("mouseup"', 'node.on("click tap"']) {
  const i = source.indexOf(start);
  assert.ok(i >= 0);
  const end = source.indexOf(start.startsWith("node") ? "\n      });" : "\n    });",i);
  assert.ok(end > i);
  runInNewContext(source.slice(i,source.indexOf(";",end)+1),ctx);
}
const down = (target=top,evt={}) => handlers["mousedown touchstart"]({target,evt:{type:"mousedown",clientX:point.x,clientY:point.y,...evt}});
const click = () => handlers["click tap"]({});
down();
point = {x:108,y:77};
handlers.mousemove({});
click();
handlers.mouseup();
click();
assert.deepEqual(saved,[0,40,-15]);
assert.equal(ctx.selectedIndex,0);
assert.equal(top.x(),50);
assert.equal(ctx.tool,null);
point = {x:104,y:84};
locked = true;
down(); click();
assert.equal(ctx.layerDrag,null);
assert.equal(ctx.selectedIndex,0);
locked = false;
down(); click(); handlers.mouseup();
assert.equal(ctx.selectedIndex,4);
const margin = {name:()=>""};
point = {x:119,y:99};
down({name:()=>"canvas-surface"}); handlers.mouseup();
assert.equal(ctx.tool,null);
point.x = 120;
down(margin,{button:2});
assert.equal(ctx.tool,null);
down(margin);
assert.equal(ctx.tool,"pan");
assert.equal(ctx.layerDrag,null);
handlers.mousemove({clientX:146,clientY:90});
handlers.mouseup();
assert.deepEqual([view.x,view.y],[126,71]);
assert.equal(ctx.drag,null);
assert.equal(ctx.tool,"pan");
ctx.tool=null;
point = {x:125,y:80};
down(margin,{type:"touchstart",touches:[{clientX:125,clientY:80}]});
handlers.touchmove({evt:{touches:[{clientX:110,clientY:77}],preventDefault(){}}});
handlers.touchend();
assert.deepEqual([view.x,view.y],[111,68]);
assert.equal(ctx.drag,null);
assert.equal(ctx.selectedIndex,4);
console.log("Passed: layer drag, click suppression, lock, normal click, outside-canvas pan at 20% zoom");

