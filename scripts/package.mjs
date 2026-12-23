#!/usr/bin/env node
/**
 * 生成可直接放入 Qoder 测试的插件 ZIP（不依赖 zip / 7z）。
 * 用法：node scripts/package.mjs [--market] [--output <zip路径>]
 * --market 只打包运行文件，Qoder 清单直接位于 ZIP 根目录。
 * 默认输出：releases/mskit-seedream-<version>-universal.zip
 */
import { prepareRuntime, targets } from "./runtime.mjs";
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const market = args.includes("--market");
const outputIndex = args.indexOf("--output");
if (outputIndex >= 0 && !args[outputIndex + 1]) {
  console.error("--output 后需要 ZIP 路径");
  process.exit(1);
}
const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"));
const mcpConfig = readFileSync(join(root, ".mcp.json"), "utf8");
if (mcpConfig.includes("${CLAUDE_PLUGIN_ROOT}")) {
  console.error(".mcp.json 仍使用 CLAUDE_PLUGIN_ROOT；Qoder 需要 QODER_PLUGIN_ROOT。");
  process.exit(1);
}
if (!plugin.hooks) {
  console.error("plugin.json 缺少 hooks 声明，SessionStart 钩子不会运行。");
  process.exit(1);
}
const folder = `mskit-seedream-${plugin.version}`;
const defaultPath = market ? `release/${folder}-qoder-market.zip` : `releases/${folder}-universal.zip`;
const output = resolve(root, outputIndex >= 0 ? args[outputIndex + 1] : defaultPath);

const manifest = join(root, ".claude-plugin", "plugin.json");
const services = ["scripts/mskit-mcp-seedream.js", "scripts/mskit-seedream-bitmap.js"];
const includedRoots = market ? [
  ".claude-plugin/plugin.json", ".mcp.json", "LICENSE", "README.md", "assets/icon.jpg",
  "hooks", "skills", "scripts/package.json", ...services,
] : [
  ".claude-plugin", ".mcp.json", ".gitignore", "LICENSE", "README.md", "QODER-TEST.md",
  "assets", "hooks", "node-server", "scripts", "skills", "thread-app",
];
const excludedDirs = new Set([
  ".git", ".workbuddy", "node_modules", "dist", "dist-modules", "build",
  "lib", "libs", ".venv", "venv", "__pycache__", "releases",
]);
const excludedFiles = new Set([".DS_Store", "Thumbs.db", ".npmrc"]);

function excludedFile(name) {
  return excludedFiles.has(name) || /\.(log|zip|pyc|pyo|swp|swo)$/i.test(name)
    || name.startsWith("_confirm-check") || name === ".env" || name.startsWith(".env.");
}

function walk(dir, out = [], runtime = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if ((excludedDirs.has(entry.name) && !(runtime && entry.name === "lib")) || excludedFile(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(full, out, runtime);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const files = includedRoots.flatMap((name) => {
  const full = join(root, name);
  try {
    return statSync(full).isDirectory() ? walk(full) : [full];
  } catch {
    return [];
  }
}).sort();

const requiredFiles = market ? [
  ...includedRoots.filter(p => p !== "hooks" && p !== "skills"),
  "hooks/hooks.json", "hooks/scripts/session_start.mjs", "hooks/references/config_prompt.md",
  "skills/mskit-seedream-image-generation/SKILL.md", "skills/mskit-seedream-bitmap-workbench/SKILL.md",
] : [...services, "thread-app/vendor/konva.min.js", "thread-app/preview.html", ".mcp.json", ".claude-plugin/plugin.json"];
for (const required of requiredFiles) {
  if (!files.includes(join(root, required))) {
    console.error(`缺少构建产物 ${required}，请先在 node-server 和 thread-app 中分别执行 npm run build。`);
    process.exit(1);
  }
}

// All platforms share the JS code. Keep each native module under its own npm package name.
const modules = join(root, "node-server", "node_modules");
for (const dep of ["sharp", "semver", "detect-libc", "@img/colour", "dotenv"]) {
  const dir = join(modules, dep);
  files.push(...walk(dir, [], true).filter(file => !market || dep !== "sharp" ||
    !["src", "install"].includes(relative(dir, file).split(sep)[0])));
}
const runtime = await prepareRuntime(root);
const paths = new Map();
if (market) paths.set(manifest, ".qoder-plugin/plugin.json");
for (const dep of runtime.names) {
  const nativeFiles = walk(join(runtime.dest, dep), [], true);
  const library = dep.includes("libvips") ? /\.(dylib|so(\.\d+)*)$/ : /\.node$/;
  if (!nativeFiles.some(f => library.test(f))) throw Error("缺少运行库 " + dep);
  if (dep.includes("win32") && !nativeFiles.some(f => f.endsWith(".dll"))) throw Error("缺少 Windows libvips " + dep);
  for (const file of nativeFiles) {
    paths.set(file, join("node-server", "node_modules", relative(runtime.dest, file)));
    files.push(file);
  }
}
console.log("Sharp runtimes: " + targets.join(", "));

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return { time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate() };
}
function header({ name, crc, size, compressedSize, offset, date }) {
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(0x800, 6);
  h.writeUInt16LE(8, 8);
  h.writeUInt16LE(date.time, 10);
  h.writeUInt16LE(date.date, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(compressedSize, 18);
  h.writeUInt32LE(size, 22);
  h.writeUInt16LE(Buffer.byteLength(name), 26);
  h.writeUInt16LE(0, 28);
  return h;
}

const locals = [];
const centrals = [];
let offset = 0;
let totalSize = 0;
for (const file of files) {
  const data = market && file === manifest
    ? Buffer.from(JSON.stringify({...plugin, displayName:"SeedreamKit"}, null, 2) + "\n")
    : readFileSync(file);
  const compressed = deflateRawSync(data, { level: 9 });
  const crc = crc32(data);
  const stat = statSync(file);
  const date = dosDateTime(stat.mtime);
  const relativeName = (paths.get(file) ?? relative(root, file)).split(sep).join("/");
  const name = Buffer.from(market ? relativeName : `${folder}/${relativeName}`, "utf8");
  const local = Buffer.concat([header({ name, crc, size: data.length, compressedSize: compressed.length, offset, date }), name, compressed]);
  locals.push(local);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(date.time, 12);
  central.writeUInt16LE(date.date, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);
  centrals.push(Buffer.concat([central, name]));
  offset += local.length;
  totalSize += data.length;
}

const centralBuffer = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuffer.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

if (market && offset + centralBuffer.length + end.length > 100_000_000) throw Error("市场包超过 100 MB");
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, Buffer.concat([...locals, centralBuffer, end]));
console.log(`已生成：${output}`);
console.log(`文件数：${files.length}；压缩包：${(statSync(output).size / 1024).toFixed(1)} KB；源文件：${(totalSize / 1024).toFixed(1)} KB`);
console.log(market ? "Qoder 市场包，含两个 MCP 服务、技能、钩子和跨平台原生 Sharp 运行库。" :
  "含跨平台 Sharp 运行库、完整源码、Konva、独立预览页与两个 MCP 服务。");
