// tests/boundary.test.mjs —— 阶段3（B1~B5）：扫描器文件系统边界行为。
// 这些场景无法用仓库内静态夹具表达（符号链接不宜入 git、5MB 文件不宜提交），故用临时目录现场构造。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanProject, MAX_FILE_BYTES } from "../src/scanner.mjs";
import { runCheck } from "../src/check.mjs";
import { runCLI } from "../src/cli.mjs";

const mktmp = () => mkdtempSync(join(tmpdir(), "ws-boundary-"));

test("miniprogramRoot isolates the selected app and preserves workspace evidence paths", t => {
  const dir = mktmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const conf = join(dir, "project.config.json");
  const observed = [];
  const original = fs.readFileSync;
  const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file === "string" && file.startsWith(dir)) observed.push(file);
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  try {
    mkdirSync(join(dir, "demo"));
    writeFileSync(join(dir, "demo/app.json"), '{"requiredPrivateInfos":["getLocation"]}');
    writeFileSync(join(dir, "demo/index.js"), "wx.chooseMedia()");
    for (const app of ["mini", "dist/mp-weixin", "unpackage/dist/build/mp-weixin"]) {
      mkdirSync(join(dir, app), { recursive: true });
      writeFileSync(conf, JSON.stringify({ miniprogramRoot: "./" + app + "/" }));
      writeFileSync(join(dir, app, "app.json"), "{}");
      writeFileSync(join(dir, app, "index.js"), "wx.getLocation()");
      writeFileSync(join(dir, app, "secret-ignore.js"), "wx.request()");
      observed.length = 0;
      const report = runCheck(dir, { evidence: true });
      const scan = report.meta.scan;
      assert.deepEqual(observed.sort(), [conf, join(dir, app, "app.json"), join(dir, app, "index.js")].sort());
      assert.equal(scan.scope.root, dir);
      assert.equal(scan.scope.complete, true);
      assert.deepEqual(scan.apis, ["wx.getLocation"]);
      assert.ok(report.items.some(item => item.ruleId === "consistency.requiredPrivateInfos"));
      assert.equal(report.items.find(item => item.ruleId === "privacy.getLocation").evidence.locations[0].file, app + "/index.js");
      assert.ok(report.notes.some(note => note.includes(app)));
    }
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});

test("invalid, missing and linked launch roots stay incomplete without scanning a sibling", t => {
  const dir = mktmp(), outside = mktmp();
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const conf = join(dir, "project.config.json");
  writeFileSync(join(dir, "index.js"), "wx.getLocation()");
  writeFileSync(join(outside, "index.js"), "wx.getLocation()");
  mkdirSync(join(dir, "dist"));
  symlinkSync(outside, join(dir, "dist/link"), "junction");
  for (const root of [null, 42, "../other", "dist/../other", outside, "/abs", "C:folder", "dist//inner",
    "missing", "index.js", "dist/link", "dist/link/inner", "node_modules/sdk", ".git", ".env", "secret-src"]) {
    writeFileSync(conf, JSON.stringify({ miniprogramRoot: root }));
    const scan = scanProject(dir);
    assert.equal(scan.scope.complete, false, String(root));
    assert.deepEqual(scan.apis, []);
    assert.equal(scan.configErrors[0].file, "project.config.json");
    assert.match(scan.configErrors[0].reason, /miniprogramRoot/);
    if (String(root).startsWith("dist/link")) assert.equal(scan.skippedLinks, 1);
  }
  writeFileSync(conf, '{"miniprogramRoot":');
  assert.equal(scanProject(dir).scope.complete, false);
  writeFileSync(conf, " ".repeat(MAX_FILE_BYTES + 1));
  assert.equal(scanProject(dir).skippedLargeFiles, 1);
  rmSync(conf);
  symlinkSync(outside, conf, "junction");
  assert.equal(scanProject(dir).skippedLinks, 1);
});

test("unresolved app roots do not lend each other declarations or claim a complete scan", t => {
  const dir = mktmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const app of ["first", "second"]) mkdirSync(join(dir, app));
  writeFileSync(join(dir, "first/app.json"), "{}");
  writeFileSync(join(dir, "first/index.js"), "wx.getLocation()");
  writeFileSync(join(dir, "second/app.json"), '{"requiredPrivateInfos":["getLocation"]}');
  const report = runCheck(dir);
  assert.equal(report.meta.scan.scope.complete, false);
  assert.ok(report.notes.some(note => note.includes("多个")));
  writeFileSync(join(dir, "project.config.json"), '{"miniprogramRoot":"first"}');
  assert.equal(scanProject(dir, { maxEntries: 2 }).truncated, true);
  assert.equal(scanProject(dir, { maxEntries: 4 }).scope.complete, true);
  rmSync(join(dir, "first/app.json"));
  assert.equal(scanProject(dir).scope.complete, false);
});

test("B1: junction/符号链接自环不再膨胀 filesScanned（FX-12，此前 2 文件项目实测膨胀到 64）", () => {
  const dir = mktmp();
  try {
    writeFileSync(join(dir, "a.js"), "wx.getLocation()");
    writeFileSync(join(dir, "b.js"), "wx.request({ url: 'https://x.example.com/a' })");
    let linked = true;
    try { symlinkSync(dir, join(dir, "self"), "junction"); } catch { linked = false; }
    const r = scanProject(dir);
    assert.equal(r.filesScanned, 2, linked ? "自环链接不得被跟随" : "无链接基线也应为 2");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B1: 指向项目外的链接不得把外部代码的 API 带进合规报告", () => {
  const outside = mktmp();
  const dir = mktmp();
  try {
    writeFileSync(join(outside, "foreign.js"), "wx.chooseAddress()");
    writeFileSync(join(dir, "a.js"), "wx.getLocation()");
    let linked = true;
    try { symlinkSync(outside, join(dir, "vendor"), "junction"); } catch { linked = false; }
    const r = scanProject(dir);
    assert.ok(r.apis.includes("wx.getLocation"));
    if (linked) assert.ok(!r.apis.includes("wx.chooseAddress"), "越界链接目标的 API 不得进扫描事实");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("B2: 超过上限的文件跳过并计数，不整读入内存", () => {
  const dir = mktmp();
  try {
    const big = Buffer.alloc(MAX_FILE_BYTES + 1, 0x20);
    big.write("wx.getLocation();", 0);
    writeFileSync(join(dir, "big.js"), big);
    writeFileSync(join(dir, "small.js"), "wx.getUserProfile()");
    const r = scanProject(dir);
    assert.equal(r.skippedLargeFiles, 1);
    assert.ok(!r.apis.includes("wx.getLocation"), "超大文件不应被读取，其 API 不进事实");
    assert.ok(r.apis.includes("wx.getUserProfile"));
    assert.equal(r.filesScanned, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("阶段4：遍历预算覆盖不可扫描文件与目录项，耗尽后显式截断", () => {
  const dir = mktmp();
  try {
    for (let i = 0; i < 8; i++) {
      const sub = join(dir, `ignored-${i}`);
      mkdirSync(sub);
      writeFileSync(join(sub, "note.txt"), "不属于扫描扩展名");
    }
    const r = scanProject(dir, { maxEntries: 3 });
    assert.equal(r.filesScanned, 0);
    assert.equal(r.truncated, true, "不可扫描的 Dirent 也必须消耗遍历预算");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("阶段4：目录项总数恰好等于预算时不误报截断", () => {
  const dir = mktmp();
  try {
    const sub = join(dir, "only-dir");
    mkdirSync(sub);
    writeFileSync(join(sub, "note.txt"), "两个目录项：目录 + 文件");
    const r = scanProject(dir, { maxEntries: 2 });
    assert.equal(r.filesScanned, 0);
    assert.equal(r.truncated, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B4: 嵌套 pages/test/ 会被扫描（随包上传的业务代码），根层 test/ 仍被忽略（工具惯例位）", () => {
  const dir = mktmp();
  try {
    mkdirSync(join(dir, "pages", "test"), { recursive: true });
    mkdirSync(join(dir, "test"));
    writeFileSync(join(dir, "pages", "test", "page.js"), "wx.getLocation()");
    writeFileSync(join(dir, "test", "helper.js"), "wx.chooseAddress()");
    const r = scanProject(dir);
    assert.ok(r.apis.includes("wx.getLocation"), "嵌套 test/ 漏扫是假阴性（此前任意深度裸名匹配）");
    assert.ok(!r.apis.includes("wx.chooseAddress"), "根层 test/ 扫了是误报源");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B5: 文件名里的反引号在 secretHints 路径中被净化（防 markdown/提示词注入）", () => {
  const dir = mktmp();
  const BT = "\x60"; // 反引号
  try {
    let created = true;
    try { writeFileSync(join(dir, "a" + BT + "b.js"), 'const appsecret = "abcdef123456";'); } catch { created = false; }
    if (!created) return; // 文件系统不允许该字符时无法构造场景
    const r = scanProject(dir);
    assert.equal(r.secretHints.length, 1);
    assert.ok(!r.secretHints[0].file.includes(BT), "路径应净化：" + r.secretHints[0].file);
    assert.ok(r.secretHints[0].file.includes("?"), "被净化字符应以 ? 占位");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B3 边界: 顶层目录不存在仍显性抛错——e2e 的 exit-1 契约不被子目录容错破坏", () => {
  assert.throws(() => scanProject(join(tmpdir(), "ws-no-such-dir-xyz")), /ENOENT/);
});

test("configuration lookup cannot hide a top-level permission failure", async t => {
  const dir = mktmp();
  const blocked = join(dir, "project.config.json");
  const mocks = ["lstatSync", "opendirSync", "readdirSync"].map(name => {
    const original = fs[name];
    return t.mock.method(fs, name, (path, ...args) => {
      if (path === blocked || (name !== "lstatSync" && path === dir))
        throw Object.assign(new Error("Fixture directory is unreadable"), {
          code: "EACCES", syscall: name === "opendirSync" ? "opendir" : name === "readdirSync" ? "scandir" : "lstat",
        });
      return original(path, ...args);
    });
  });
  try {
    syncBuiltinESMExports();
    let output = "", error = "";
    const status = await runCLI(["node", "cli", "check", dir, "--json"],
      { write(text) { output += text; } }, { write(text) { error += text; } });
    assert.equal(status, 1);
    assert.equal(output, "");
    assert.match(error, /没有权限读取目录/);
    assert.ok(error.includes(dir));
    assert.doesNotMatch(error, /EACCES|Fixture directory/);
    for (const mock of mocks.slice(1)) mock.mock.restore();
    syncBuiltinESMExports();
    const scan = scanProject(dir);
    assert.equal(scan.readErrors, 1);
    assert.equal(scan.configErrors[0].file, "project.config.json");
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

// 阶段3复核 MINOR：拒权子目录只跳不崩是 B3 本意，但"跳过"必须计数并出注记——
// 静默跳过会让"没扫到"伪装成"没问题"（与 B2 超大文件/截断同一原则）。
test("B3: 拒权子目录跳过但显性计数 + 报告注记，不再全静默", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-boundary-"));
  const denied = join(dir, "denied");
  const readdirSync = fs.readdirSync;
  let deniedReads = 0;
  try {
    mkdirSync(denied);
    writeFileSync(join(denied, "hidden.js"), "wx.chooseAddress()");
    writeFileSync(join(dir, "a.js"), "wx.getLocation()");
    // Inject the filesystem error for one directory so the assertion also runs under CI service accounts.
    fs.readdirSync = (path, options) => {
      if (path !== denied) return readdirSync(path, options);
      deniedReads++;
      throw Object.assign(new Error("Fixture directory is unreadable"), { code: "EACCES" });
    };
    syncBuiltinESMExports();
    const r = scanProject(dir);
    assert.ok(r.apis.includes("wx.getLocation"), "可读部分照常扫描");
    assert.ok(!r.apis.includes("wx.chooseAddress"), "拒权目录内容不可见");
    assert.equal(r.skippedDirs, 1, "跳过的子目录必须计数");
    const rc = runCheck(dir, {});
    assert.ok(rc.notes.some((n) => n.includes("子目录无法读取")), "报告须有未覆盖面注记");
    assert.equal(deniedReads, 2, "扫描和报告应各遇到一次目录读取错误");
  } finally {
    fs.readdirSync = readdirSync;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});
