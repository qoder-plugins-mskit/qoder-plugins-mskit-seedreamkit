// Download only the pinned native artifacts needed by the cross-platform release.
// The installed development dependencies stay untouched.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const targets = ["darwin-arm64", "darwin-x64", "win32-x64", "win32-arm64",
  "linux-x64", "linux-arm64", "linuxmusl-x64", "linuxmusl-arm64"];

export async function prepareRuntime(root) {
  const lock = JSON.parse(readFileSync(join(root, "node-server", "package-lock.json"), "utf8"));
  const dest = mkdtempSync(join(tmpdir(), "mskit-seedream-runtime-"));
  // The packaging CLI needs these files until the ZIP is written, including on Windows.
  process.once("exit", () => rmSync(dest, { recursive: true, force: true }));
  const names = targets.flatMap(t => t.startsWith("win32-")
    ? ["@img/sharp-" + t] : ["@img/sharp-" + t, "@img/sharp-libvips-" + t]);
  const queue = [...names];
  async function worker() {
    while (queue.length) {
      const name = queue.shift();
      const entry = lock.packages["node_modules/" + name];
      if (!entry || new URL(entry.resolved).origin !== "https://registry.npmjs.org" ||
          !entry.integrity?.startsWith("sha512-")) throw Error("无效的依赖锁定记录 " + name);
      const response = await fetch(entry.resolved, { signal: AbortSignal.timeout(90000) });
      if (!response.ok) throw Error(name + " 下载失败 " + response.status);
      const data = Buffer.from(await response.arrayBuffer());
      if ("sha512-" + createHash("sha512").update(data).digest("base64") !== entry.integrity)
        throw Error(name + " SHA-512 不匹配");
      const dir = join(dest, name);
      mkdirSync(dir, { recursive: true });
      execFileSync("tar", ["-xzf", "-", "--strip-components=1", "-C", dir], { input: data, windowsHide: true });
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (pkg.name !== name || pkg.version !== entry.version) throw Error("包名或版本不一致 " + name);
      console.log(name, pkg.version, data.length);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return { dest, names };
}
