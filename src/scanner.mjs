// src/scanner.mjs —— 本地源码静态扫描器（不懂合规，只提取事实）
// 安全：默认 local-only；忽略密钥/证照/私有配置；只输出 API 名、域名 host、配置键、文件路径，
//       绝不回显文件内容、Token、手机号、身份证号等（见 SECURITY.md）。
import { readFileSync, readdirSync, statSync, lstatSync, opendirSync } from "node:fs";
import { join, basename, dirname, extname, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { mapText, removeMapped, createEvidenceCollector } from "./scanner-evidence.mjs";

// 目录忽略
const IGNORE_DIRS = new Set([
  "node_modules", ".git", ".github", "miniprogram_npm", "dist", "build", ".omc", ".claude",
  // 构建/编译产物、发布与临时目录（含 uni-app 的 unpackage、HBuilderX 的 _mp_devtools）——
  // 扫了会把框架运行时（wx.createSubpackageApp 等）与占位 host 当成真实事实。
  "unpackage", "_mp_devtools", "releases", "coverage",
  // 工具/缓存目录
  ".omx", ".npm-cache", ".wxci", ".vscode", ".idea",
  // 云函数：服务端代码，不随小程序包上传；后端持有密钥、直调服务端 API 属正常，扫了只会误报。
  "cloudfunctions",
  // uni-app 的非微信端代码（5+App / H5），编译到微信时不参与，扫了会把 plus.*、App/H5 域名误当微信代码。
  "platforms",
]);
// B4：歧义目录名只在项目根层忽略——小程序包内 pages/test/、组件目录 windows/ 是会随包上传的
// 业务代码，任意深度裸名匹配会把它们整个静默漏扫（假阴性）。根层的 test/ scripts/ windows/（uni-app
// 非微信端）等才是工具/脚手架惯例位置。
const ROOT_ONLY_IGNORE = new Set([
  "scripts", "test", "tests", "__tests__", "__mocks__", "e2e", "output", "tmp", "windows",
]);
// 两端都先把文件名转为小写，再按清单匹配。本地预检只使用「不读」一档。
const { noRead } = JSON.parse(readFileSync(new URL("./private-files.json", import.meta.url), "utf8"));
function privateFile(name) {
  const lower = name.toLowerCase();
  return noRead.exact?.includes(lower)
    || noRead.prefix?.some((prefix) => lower.startsWith(prefix))
    || noRead.suffix?.some((suffix) => lower.endsWith(suffix))
    || noRead.contains?.some((part) => lower.includes(part))
    || noRead.prefixSuffix?.some(({ prefix, suffix }) =>
      lower.length >= prefix.length + suffix.length && lower.startsWith(prefix) && lower.endsWith(suffix));
}
const IGNORE_FILE = [
  /-lock\.json$/, /^pnpm-lock\.yaml$/, /^yarn\.lock$/, // lock 文件：纯依赖元数据，含大量募捐/registry 域名
  /\.d\.ts$/,                                          // 类型声明：只有类型、无运行时调用
];
// 参与扫描的文本扩展名。各跨端框架的单文件源码：.jsx/.tsx（Taro/React）、.mpx（mpx）、
// .wpy（wepy）、.vue/.uvue/.nvue（uni-app）——这些文件里同样有 wx.*/uni.*/Taro.* 调用。
const SCAN_EXT = new Set([
  ".js", ".ts", ".jsx", ".tsx", ".mjs", ".wxml", ".wxs", ".json", ".vue", ".uvue", ".nvue", ".mpx", ".wpy",
]);

const ignored = (name) => privateFile(name) || IGNORE_FILE.some((re) => re.test(name));

// Shared watcher eligibility only; walk keeps its existing traversal and accounting.
export function isScanPathEligible(parts, kind = "file") {
  if (!Array.isArray(parts) || !parts.length || parts.some((part) =>
    typeof part !== "string" || !part || part === "." || part === ".." || /[\\/:\0]/.test(part))) return false;
  const directories = kind === "directory" || kind === "missing" ? parts : parts.slice(0, -1);
  if (directories.some((part, index) => IGNORE_DIRS.has(part) || (index === 0 && ROOT_ONLY_IGNORE.has(part)))) return false;
  if (kind === "directory") return true;
  const name = parts.at(-1);
  return !ignored(name) && (kind === "missing" || SCAN_EXT.has(extname(name)));
}

// B2：资源上限——单文件超限视为构建产物/数据文件跳过并计数，遍历目录项超限截断；两者都在报告注记显性化。
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_WALK_ENTRIES = 20000;
// 保留既有导出，避免外部消费者因常量改名中断；扫描文件数天然不可能超过目录项预算。
export const MAX_FILES = MAX_WALK_ENTRIES;

const PROJECT_CONFIG = "project.config.json";
// 只有显式选作微信根时才允许进入这些构建目录。根内的普通遍历仍使用完整忽略清单。
const BUILD_ROOTS = new Set(["dist", "build", "unpackage"]);

// 只读固定的公开项目配置，不读取私有配置，也不跟随配置文件链接。
// 监听器仅保存校验后的目录段，扫描器复用本次内容，避免两次读取不同的根配置。
export function readProjectRoot(dir) {
  const file = join(dir, PROJECT_CONFIG);
  let text;
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { parts: [] };
    if (stat.isSymbolicLink()) return { error: "项目配置不能是链接", skippedLinks: 1 };
    if (!stat.isFile()) return { error: "项目配置必须是普通文件" };
    if (stat.size > MAX_FILE_BYTES) return { error: "项目配置超过 5 MiB", skippedLargeFiles: 1 };
    text = readFileSync(file, "utf8");
  } catch { return { error: "项目配置读取失败", readErrors: 1 }; }

  let config;
  try { config = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { return { error: "项目配置不是有效 JSON" }; }
  if (!config || typeof config !== "object" || Array.isArray(config)) return { error: "项目配置必须是对象" };
  const root = config.miniprogramRoot;
  if (root === undefined || ["", ".", "./"].includes(root)) return { parts: [], text };

  const invalid = { error: "miniprogramRoot 必须是项目内可扫描的相对目录" };
  if (typeof root !== "string" || root.length > 32768) return invalid;
  const parts = root.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "").split("/");
  for (const [index, part] of parts.entries()) {
    const name = part.toLowerCase();
    if (!part || part.startsWith(".") || /[. ]$|[<>:"|?*\x60\p{Cc}\p{Bidi_Control}]/u.test(part) || privateFile(part)
      || (IGNORE_DIRS.has(name) && !BUILD_ROOTS.has(name)) || (!index && ROOT_ONLY_IGNORE.has(name))) return invalid;
  }
  return { parts };
}

function selectRoot(dir, selection, stats) {
  if (selection.error) return selection;
  let root = dir;
  if (selection.parts.length) stats.entriesVisited++; // project.config.json 在所选源目录外
  for (const part of selection.parts) {
    if (stats.entriesVisited >= stats.maxEntries) { stats.truncated = true; return {}; }
    stats.entriesVisited++;
    root = join(root, part);
    let stat;
    try { stat = lstatSync(root, { throwIfNoEntry: false }); }
    catch { return { error: "miniprogramRoot 目录不可读", readErrors: 1 }; }
    if (stat?.isSymbolicLink()) return { error: "miniprogramRoot 不能经过链接或目录联接", skippedLinks: 1 };
    if (!stat?.isDirectory()) return { error: "miniprogramRoot 目录不存在，请检查构建结果或选择实际源码目录" };
  }
  return { root };
}

function* walk(dir, depth = 0, stats = null) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    // 顶层失败（目录不存在/不可读）必须显性抛出——静默返回 0 文件是伪清白（e2e 锁定 exit 1 契约）；
    // B3：嵌套子目录拒权（EPERM 等）只跳过该目录，不再让整个扫描崩掉；
    // 跳过必须计数（阶段3复核 MINOR）——静默跳过会让"没扫到"伪装成"没问题"。
    if (depth === 0) throw e;
    if (stats) { stats.skippedDirs++; stats.readErrors++; }
    return;
  }
  for (const e of entries) {
    // 预算覆盖每个实际遇到的 Dirent，包括目录、忽略文件和不可扫描扩展名；否则它们可在
    // filesScanned 不增长时无界消耗遍历时间。readdirSync 仍会一次加载当前单目录，故这不是硬内存上限。
    if (stats && stats.entriesVisited >= stats.maxEntries) {
      stats.truncated = true;
      return;
    }
    if (stats) stats.entriesVisited++;
    const full = join(dir, e.name);
    // B1（FX-12）：不跟符号链接/junction（Windows junction 的 dirent 同样报 isSymbolicLink，已实测）——
    // 链接指向项目外会把外部代码的 API/域名带进合规报告；自环会让 filesScanned 无限膨胀直至路径长度崩溃。
    if (e.isSymbolicLink()) { if (stats) stats.skippedLinks++; continue; }
    if (e.isDirectory()) {
      if (IGNORE_DIRS.has(e.name)) continue;
      if (depth === 0 && ROOT_ONLY_IGNORE.has(e.name)) continue; // B4：歧义名仅根层忽略
      yield* walk(full, depth + 1, stats);
      if (stats?.truncated) return;
    } else if (e.isFile() && SCAN_EXT.has(extname(e.name)) && !ignored(e.name)) {
      let st;
      try { st = statSync(full); } catch { if (stats) stats.readErrors++; continue; }
      yield { file: full, size: st.size };
    }
  }
}

const API_RE = /\b(wx|uni|Taro|wepy)\.([a-zA-Z][a-zA-Z0-9]*)/g; // 跨端框架的 API 命名空间（Taro/wepy 等）
const URL_RE = /(["'`])(https?:\/\/|wss?:\/\/)([^"'`\s/?#]+)/g;
// 请求 API 调用前缀与"选项对象里的 url:"上下文——动态/明文正则的单一派生源。
// V4 的教训：同一命名空间清单散落多处内联时，框架间口径会静默漂移（wx≡uni≡Taro≡wepy 是 data.mjs 的等价契约）。
// 选项对象扫描片段容忍一层嵌套（header:{...} 前置是封装 request 工具的普遍写法，否则漏报）；
// 空白必须并入否定 lookahead（写成 :\s*(?!["'`]) 时 \s* 可回溯为零宽，静态 `url: "..."` 会被误判为动态）。
// TS 泛型实参（Taro.request<Res>(cfg)）不得挡住匹配（复核 P2）：有界字符类、无嵌套，无回溯风险。
const REQUEST_CALL_SRC = String.raw`\b(?:wx|uni|Taro|wepy)\.(?:request|connectSocket|uploadFile|downloadFile)(?:<[^<>(){}\n]{1,200}>)?`;
const REQUEST_URL_KEY_SRC = REQUEST_CALL_SRC + String.raw`\s*\(\s*\{(?:[^{}]|\{[^{}]*\})*?\burl\s*:`;
// A1（2026-07-16 审计）：「引号/反引号开头即静态可提取」的前提不成立——判定信号（引号）与
// 真实语义（host 是否静态可得）脱钩。此前 ①②③④ 四种高频形态静默漏报且补偿注记不触发：
//   ① url: `https://${HOST}/...`   模板字面量插值（现代 uni-app/Taro 最常见写法）
//   ② url: "https://" + host        引号字面量闭合后拼接
//   ③ wx.request(cfg)               变量配置对象，url 完全不在调用点
//   ④ wx.request({ url })           ES6 简写属性——按定义取同名变量，host 静态不可得
// 运行副本分工（复核 P2：文案诱饵）：0/②/③/④ 跑在 blankStrings 置空副本上——字符串/正则
// 字面量里提及 "wx.request(cfg)" 的日志/报错文案不是真实调用（置空后定界符保留、调用结构不变）；
// 仅①必须留在原文上：blankStrings 会把模板字面量内容连同 ${ 一并置空。
// 已知限制（有意取舍，均由测试或注记显性化）：
//   - ② 形态里字面量 scheme 为 http:// 时 host 不在字面量内，insecureHosts 无从记录，
//     由 dynamicRequest 的"人工核对全部出站域名"注记兜底；
//   - ① 对"真实请求选项对象内的字符串文案恰好嵌着 url: `${...}`"的诱饵仍会误触（走廊极窄）；
//   - 带引号的 url 键（{"url": getUrl()}）在置空副本上随字符串内容消失，动态族不可见——与
//     INSECURE_REQUEST_RE（跑原文、容忍引号键）存在有意不对称；
//   - 展开形态 wx.request({ ...cfg }) 不检测（展开后可能仍有静态 url: 覆盖，误报代价更高），
//     已在 known-gaps 钉板显性化。
const REQUEST_DYNAMIC_ON_BLANKED = [
  // 0：url: 后不是字符串/模板字面量 → 变量/函数表达式
  new RegExp(REQUEST_URL_KEY_SRC + String.raw`(?!\s*["'\x60])`),
  // ②：引号字面量闭合后紧跟 + → 拼接（置空后 url: "" + h 形状保留）
  new RegExp(REQUEST_URL_KEY_SRC + String.raw`\s*(["'])(?:(?!\1)[^\\\n]|\\.)*\1\s*\+`),
  // ③：调用参数既不是对象字面量也不是空参 → url 不在调用点，域名/明文检测全部失明。
  // 空白必须并入否定 lookahead（与 bare 形态同一教训）：写成 \s*(?![{)]) 时 \s* 可回溯少吃
  // 一个空白，让 lookahead 落在空白字符上假成功——换行的对象字面量会被误判为动态。
  new RegExp(REQUEST_CALL_SRC + String.raw`\s*\(\s*(?![\s{)])`),
  // ④：选项对象里出现简写 url 属性（url 后跟 , 或 } 而非 :）
  new RegExp(REQUEST_CALL_SRC + String.raw`\s*\(\s*\{(?:[^{}]|\{[^{}]*\})*?\burl\s*[,}]`),
];
const REQUEST_DYNAMIC_ON_CODE = [
  // ①：反引号字面量在闭合前出现 ${ → 插值，host 静态不可得
  new RegExp(REQUEST_URL_KEY_SRC + String.raw`\s*\x60(?:[^\x60\\]|\\[\s\S])*?\$\{`),
];
// 明文请求：http/ws 作为 *请求 API 调用* 的 url: 参数（不是任意 url 字段、不是 <image src>/媒体数据）。
// 微信只对 request/connectSocket/uploadFile/downloadFile 强制 https/wss；据此精确定位，避免对图片数据误报。
const INSECURE_REQUEST_RE = new RegExp(
  REQUEST_CALL_SRC + String.raw`\s*\(\s*\{(?:[^{}]|\{[^{}]*\})*?\burl["'\x60]?\s*:\s*["'\x60](http|ws):\/\/([^"'\x60\s/?#]+)`,
  "g",
);
const PHONE_BTN_RE = /open-?type\s*=\s*["']getPhoneNumber["']/;
// 模板级隐私入口（JS 调用扫不到，须从模板属性/组件标签识别）：
const AVATAR_BTN_RE = /open-?type\s*=\s*["']chooseAvatar["']/; // 头像填写能力（收集头像 PII）
const CAMERA_TAG_RE = /<camera[\s/>]/;          // <camera> 组件 → 摄像头
const LIVE_PUSHER_TAG_RE = /<live-pusher[\s/>]/; // <live-pusher> 直播推流 → 摄像头 + 麦克风
const WEB_VIEW_TAG_RE = /<web-view[\s/>]/;       // <web-view> → 业务域名白名单（个人主体不支持）
// 疑似硬编码的微信密钥（AppSecret/商户密钥等后端专用）。捕获组只取键名，绝不记录密钥值。
const SECRET_RE = /\b(appsecret|app_secret|mch_?key|partner_?key|apiclient_key)\b\s*[:=]\s*["'`][^"'`]{6,}["'`]/gi;
// Taro 的 app.config.ts/js 是 TS/JS 模块（非 JSON），requiredPrivateInfos 以数组字面量声明。
const REQUIRED_PRIVATE_RE = /requiredPrivateInfos\s*:\s*\[([^\]]*)\]/;
const QUOTED_NAME_RE = /["'`]([a-zA-Z][a-zA-Z0-9]*)["'`]/g;
// R4（D2 拍板）：Taro 具名导入是摇树惯用法——import { getLocation } from "@tarojs/taro" 后直接
// getLocation() 调用，API_RE 的命名空间形式对其完全不可见（整类静默漏报）。把具名导入映射为 wx.* 事实；
// 导入未调用属罕见且报告本就是"待确认清单"，可接受的过近似。default-only 导入走 API_RE 原路径。
// 同类过近似（阶段4复核 NOTE-3）：字符串字面量里的 import 文案（文档/代码生成场景）也会被匹配——
// 本正则有意跑在未置空字符串的 code 上（模块名本身是字符串），接受此噪声换取零解析成本。
const TARO_IMPORT_RE = /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["']@tarojs\/taro["']/g;
// mpx 的 app.mpx 把应用配置放在内嵌的 <script type="application/json"> 块里（非独立 app.json）。
const MPX_JSON_BLOCK_RE = /<script[^>]*application\/json[^>]*>([\s\S]*?)<\/script>/i;
// 模板类单文件的 HTML/WXML 注释须在提取信号前剥离：注释掉的 <camera>/<web-view> 是调试遗留常态，
// 扫了会误报组件信号，注释里的域名也会污染白名单清单。顺序约束：须在 stripUniConditional 之后
// （uni 条件编译标记本身写在 <!-- #ifdef --> 里），在 stripComments 之前（注释里的撇号会破坏字符串跟踪）。
const TEMPLATE_EXT = new Set([".wxml", ".vue", ".uvue", ".nvue", ".mpx", ".wpy"]);
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

// ── R3（阶段4，D2 拍板）：正则字面量感知 ──
// 不识别正则会毒化字符串/注释跟踪：s.split(/"/) 让后续代码被当字符串吞掉、/\// 让行尾被当
// // 注释吞掉——同段真实隐私 API 调用静默消失，是合规工具最坏的失效模式（勘察实证）。
// 仅对纯 JS 扩展名启用（JS_EXT）：模板文件里 </view> 的 `/` 同样处于"表达式位置"，
// 启用会把闭合标签误判为正则、吞掉标签间内容；模板内嵌 script 保持旧行为（已知限制）。
// 另一已知限制（阶段4复核 NOTE-4，非回归）：语句位置的正则（如 `if (a) /x/.test(s)`）
// 因 prev-token 启发式把 `)` 后判为除号而漏识别——与 R3 之前行为一致。
const JS_EXT = new Set([".js", ".ts", ".jsx", ".tsx", ".mjs", ".wxs"]);
const REGEX_POS_KEYWORDS = new Set([
  "return", "typeof", "case", "in", "of", "new", "delete", "void", "do", "else", "instanceof", "yield", "await",
]);

/** 依据已产出的前文（注释/字符串已处理）判断当前 `/` 是否处于正则字面量位置（标准除号/正则启发式）。 */
function inRegexPosition(prev) {
  let k = prev.length - 1;
  while (k >= 0 && /\s/.test(prev[k])) k--;
  if (k < 0) return true; // 文件首
  const c = prev[k];
  // 字符串字面量之后的 / 必为除号（JS 文法）——一行式 JSX 的 <Icon type="a"/> 曾被误判为
  // 正则起点，吞掉同行后续内容里的真实调用（阶段4复核 MINOR-1，探针确认的静默 FN 走廊）。
  if (c === '"' || c === "'" || c === "`") return false;
  if (c === ">") return prev[k - 1] === "="; // 箭头函数 => 后是正则位置；其余 > 按除号处理
  if (c === "<") return false;
  if (/[A-Za-z0-9_$)\]}]/.test(c)) {
    // 标识符/字面量/闭括号后是除号——但 return/typeof/case 等关键字后仍是正则位置
    const m = prev.slice(Math.max(0, k - 11), k + 1).match(/([A-Za-z_$][A-Za-z0-9_$]*)$/);
    if (!m || !REGEX_POS_KEYWORDS.has(m[1])) return false;
    const before = prev[k - m[1].length];
    return before === undefined || !/[A-Za-z0-9_$.]/.test(before);
  }
  return true; // 运算符/分隔符（= ( , : [ ! & | ? { ; 等）后 → 正则
}

/** 从 text[i]（`/`）扫过整个正则字面量（含字符类与 flags）。跨行/未闭合视为误判（除号），返回 -1。 */
function scanRegexLiteral(text, i) {
  const n = text.length;
  let k = i + 1;
  let inClass = false;
  let closed = false;
  for (; k < n; k++) {
    const c = text[k];
    if (c === "\\") { k++; continue; }
    if (c === "\n") return -1;
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) { closed = true; k++; break; }
  }
  if (!closed) return -1;
  while (k < n && /[a-z]/i.test(text[k])) k++; // flags
  return k;
}

/**
 * 字符串感知地剥离 // 行注释与 / * * / 块注释，但完整保留字符串字面量内容
 * （含其中的 https:// 与 //）。这是可信度的关键：被注释掉的 wx.getLocation() 不应再触发
 * 隐私/域名预检；而朴素的「//→行尾」剥离会破坏 "https://x" 反而引入新错误，故必须感知字符串。
 * regexAware=true（仅 JS_EXT 文件）时额外识别并原样跳过正则字面量（R3）；
 * WXML/HTML 注释由 scanProject 对模板类文件先行剥离——
 * 对模板级信号（组件标签/属性）而言，注释掉的组件不剥会直接产生误报，不是"少剥一处"。
 */
export function stripComments(text, regexAware = false, emit) {
  let out = "";
  const append = (start, end) => { out += text.slice(start, end); emit?.(start, end); };
  let str = null;
  for (let i = 0, n = text.length; i < n; ) {
    const c = text[i];
    if (str) {
      append(i, i + 1);
      if (c === "\\") { if (i + 1 < n) append(i + 1, i + 2); i += 2; continue; }
      if (c === str) str = null;
      i += 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < n && text[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) { if (text[i] === "\n") append(i, i + 1); i += 1; }
      i += 2;
      continue;
    }
    if (regexAware && c === "/" && inRegexPosition(out)) {
      const end = scanRegexLiteral(text, i);
      if (end > 0) { append(i, end); i = end; continue; }
    }
    if (c === '"' || c === "'" || c === "\x60") str = c;
    append(i, i + 1);
    i += 1;
  }
  return out;
}

/** 把字符串字面量内容置空但保留定界符——仅供 API 提取（API_RE）使用。
 *  已知取舍：模板字面量 ${} 插值里的真实调用会被一并置空（罕见写法，接受 FN 换取
 *  文案/日志引用 API 名这一常见场景不误报）。
 *  regexAware=true（仅 JS_EXT 文件）时整个正则字面量置为中性 token `0`（R3）——
 *  正则文本里的 API 名不是真实调用，且 `0` 保持后续 `/` 的除号语义与字面量后一致。 */
export function blankStrings(text, regexAware = false, emit) {
  let out = "";
  const append = i => { out += text[i]; emit?.(i, i + 1); };
  let str = null;
  for (let i = 0, n = text.length; i < n; ) {
    const c = text[i];
    if (str) {
      if (c === "\\") { i += 2; continue; }
      if (c === str) { append(i); str = null; }
      i += 1;
      continue;
    }
    if (regexAware && c === "/" && inRegexPosition(out)) {
      const end = scanRegexLiteral(text, i);
      if (end > 0) { out += "0"; emit?.(i, i + 1); i = end; continue; }
    }
    if (c === '"' || c === "'" || c === "\x60") str = c;
    append(i);
    i += 1;
  }
  return out;
}

/** JSON 解析容错：微信开发者工具/HBuilderX 都容忍尾逗号，真实项目的 app.json/manifest.json 常见。
 *  只在标准 parse 失败后重试剥尾逗号——静默丢弃整份配置会让交叉核验反向断言「未声明」，
 *  产出 blocker 级误报（缺声明信号不是降级，是断言）。 */
function parseJsonLoose(text) {
  try { return JSON.parse(text); }
  catch { return JSON.parse(text.replace(/,\s*([}\]])/g, "$1")); }
}

// ── uni-app 条件编译（#ifdef/#ifndef/#endif）：编译到微信时只保留微信相关分支 ──
// 已知“非微信小程序”平台标记（编译到微信时这些 #ifdef 分支不参与）。
const NON_WEIXIN_PLATFORMS = new Set([
  "H5", "APP", "APP-PLUS", "APP-NVUE", "APP-PLUS-NVUE", "APP-VUE", "APP-HARMONY", "APP-ANDROID", "APP-IOS",
  "MP-ALIPAY", "MP-BAIDU", "MP-TOUTIAO", "MP-LARK", "MP-QQ", "MP-KUAISHOU", "MP-JD", "MP-360", "MP-XHS",
  "QUICKAPP-WEBVIEW", "QUICKAPP-WEBVIEW-UNION", "QUICKAPP-WEBVIEW-HUAWEI",
]);
const WEIXIN_TOKENS = new Set(["MP-WEIXIN", "MP"]); // MP = 所有小程序端，含微信
const condTokens = (expr) => expr.split("||").map((t) => t.trim().toUpperCase()).filter(Boolean);
// #ifdef expr：仅当所有 token 都是“非微信平台”时才剔除（含非平台标记如 VUE3/VUE2 则保留，因无法判定版本）。
const ifdefStrips = (expr) => { const ts = condTokens(expr); return ts.length > 0 && ts.every((t) => NON_WEIXIN_PLATFORMS.has(t)); };
// #ifndef expr：当 expr 指向微信（MP-WEIXIN/MP）时，这个“非微信”分支剔除。
const ifndefStrips = (expr) => condTokens(expr).some((t) => WEIXIN_TOKENS.has(t));
const COND_LINE_RE = /^\s*(?:\/\/|<!--|\/\*|#)\s*#(ifdef|ifndef|endif)\b([^\n]*?)\s*(?:-->|\*\/)?\s*$/;

/** 剔除 uni-app 中不参与微信小程序编译的条件分支（H5 / APP / 其它小程序端）。
 *  必须在 stripComments 之前对原文执行——条件编译标记本身是注释，会被 stripComments 抹掉。 */
export function stripUniConditional(text, emit) {
  if (!/#if(?:n)?def\b/.test(text)) { emit?.(0, text.length); return text; }
  const out = [];
  const keepStack = [];
  const kept = () => keepStack.every(Boolean);
  let offset = 0, previousEnd = 0;
  for (const line of text.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    const m = line.match(COND_LINE_RE);
    if (m) {
      if (m[1] === "endif") { keepStack.pop(); continue; }
      const expr = m[2].replace(/-->|\*\//g, "").trim();
      const strip = m[1] === "ifdef" ? ifdefStrips(expr) : ifndefStrips(expr);
      keepStack.push(!strip);
      continue;
    }
    if (kept()) {
      if (out.length) emit?.(previousEnd, previousEnd + 1);
      out.push(line);
      emit?.(start, start + line.length);
      previousEnd = start + line.length;
    }
  }
  return out.join("\n");
}

/** 把请求 host 归一为裸域名：去掉 user[:pass]@ 前缀与 :port 后缀并小写——否则带端口/凭据的
 *  域名会绕过 IP/微信服务端 API 等精确匹配的安全交叉核验。 */
export function normalizeHost(raw) {
  let h = String(raw).toLowerCase();
  const at = h.lastIndexOf("@");
  if (at !== -1) h = h.slice(at + 1); // 去 userinfo
  return h.replace(/:\d+$/, "");      // 去端口
}

// XML/SVG 命名空间标识符——是规范里的 namespace URI，绝不是网络请求目标。
// 内联 SVG 的 xmlns="http://www.w3.org/2000/svg" 在 Vue 组件里极常见，扫了会假报明文请求。
const NAMESPACE_HOSTS = new Set(["www.w3.org", "schemas.openxmlformats.org", "ns.adobe.com"]);

/** host 是否像真实域名/IP：归一后只含 [a-z0-9._-] 且含点（localhost 单独放行）。
 *  排除模板字面量 `${host}`、通配符等噪声，以及 XML/SVG 命名空间——它们不是可配进白名单的真实域名。 */
function isPlausibleHost(h) {
  if (NAMESPACE_HOSTS.has(h)) return false;
  return h === "localhost" || (/^[a-z0-9._-]+$/.test(h) && h.includes("."));
}


/** 配置载体判定：这些文件承载隐私声明/权限配置，其读取或解析失败必须显性记录（V3）。 */
const isConfigCarrier = (base) =>
  base === "app.json" || base === "manifest.json" || base === "app.mpx" || /^app\.config\.[jt]sx?$/.test(base);

/**
 * 单文件事实提取（R1/FX-05 拆分）：按序剥离（uni 条件编译 → 模板 HTML 注释 → JS 注释）后，
 * 提取 API 调用、域名、明文/动态请求、模板级隐私信号、密钥键名，累加进 facts。
 * 返回剥离后的 code，供配置载体解析复用（JSONC 注释已剥）。
 */
function extractFacts(file, text, rel, facts, record) {
  // 先剔除 uni-app 非微信端的条件编译分支，模板类文件再剥 HTML 注释，之后剥 JS 注释，最后在结果上提取事实。
  const regexAware = JS_EXT.has(extname(file)); // R3：正则字面量感知仅对纯 JS 文件启用（模板见 JS_EXT 注释）
  let code, sourceMap;
  if (record) {
    let mapped = mapText(text, null, stripUniConditional);
    if (TEMPLATE_EXT.has(extname(file))) mapped = removeMapped(mapped.text, mapped.map, HTML_COMMENT_RE);
    mapped = mapText(mapped.text, mapped.map, (value, emit) => stripComments(value, regexAware, emit));
    code = mapped.text;
    sourceMap = mapped.map;
  } else {
    code = stripUniConditional(text);
    if (TEMPLATE_EXT.has(extname(file))) code = code.replace(HTML_COMMENT_RE, "");
    code = stripComments(code, regexAware);
  }
  // API 提取与动态请求判定（除①外）用字符串置空副本：日志/文案里引用的 "wx.getLocation"、
  // "wx.request(cfg)" 不是真实调用；其余提取（URL/密钥/模板属性/配置解析）都依赖字符串内容，
  // 必须继续用原文本。
  const mappedBlank = record ? mapText(code, sourceMap, (value, emit) => blankStrings(value, regexAware, emit)) : null;
  const blanked = mappedBlank ? mappedBlank.text : blankStrings(code, regexAware);
  for (const m of blanked.matchAll(API_RE)) {
    const signal = `${m[1]}.${m[2]}`;
    facts.apis.add(signal);
    record?.("api-reference", signal, mappedBlank.map, m.index);
  }
  // R4：Taro 具名导入 → wx.* 等价事实（在字符串未置空的 code 上匹配，模块名是字符串字面量）。
  if (regexAware) {
    for (const m of code.matchAll(TARO_IMPORT_RE)) {
      for (const entry of m[1].split(",")) {
        const name = entry.split(/\s+as\s+/)[0].trim();
        if (/^[a-zA-Z][a-zA-Z0-9]*$/.test(name)) {
          facts.apis.add(`wx.${name}`);
          record?.("api-import", `wx.${name}`, sourceMap, m.index);
        }
      }
    }
  }
  for (const m of code.matchAll(URL_RE)) {
    const host = normalizeHost(m[3]); // 去端口/userinfo，防止绕过精确匹配的安全核验
    if (!isPlausibleHost(host)) continue; // 跳过 `${host}` 等模板占位/非法 host 噪声
    facts.domains.add(host);
    record?.("domain", host, sourceMap, m.index + 1);
  }
  // 明文请求：仅取请求 API 调用里 url: 的 http/ws（不含媒体 src、navigator/href、mock 数据的 url 字段）
  for (const m of code.matchAll(INSECURE_REQUEST_RE)) {
    const host = normalizeHost(m[2]);
    if (isPlausibleHost(host)) {
      facts.insecureHosts.add(host);
      record?.("insecure-request", host, sourceMap, m.index);
    }
  }
  if (
    !facts.dynamicRequest &&
    (REQUEST_DYNAMIC_ON_BLANKED.some((re) => re.test(blanked)) ||
      REQUEST_DYNAMIC_ON_CODE.some((re) => re.test(code)))
  )
    facts.dynamicRequest = true;
  for (const [pattern, signal] of [
    [PHONE_BTN_RE, "button.open-type=getPhoneNumber"], [AVATAR_BTN_RE, "button.open-type=chooseAvatar"],
    [CAMERA_TAG_RE, "component.camera"], [LIVE_PUSHER_TAG_RE, "component.live-pusher"],
    [WEB_VIEW_TAG_RE, "component.web-view"],
  ]) {
    if (pattern.test(code)) facts.configKeys.add(signal);
    if (record) for (const m of code.matchAll(new RegExp(pattern.source, "g")))
      record("config-key", signal, sourceMap, m.index);
  }
  // Record only the key and its position, never the matched value.
  for (const m of code.matchAll(SECRET_RE)) {
    facts.secretHints.add(`${rel}::${m[1].toLowerCase()}`);
    record?.("secret-key", m[1].toLowerCase(), sourceMap, m.index);
  }
  return code;
}

/**
 * 配置载体解析（R1/FX-05 拆分）：原生 app.json 根级 / uni-app manifest.json 的 mp-weixin 块
 * （常为 JSONC，入参 code 已剥注释）/ Taro app.config.*（模块非 JSON，正则抽取）/
 * mpx app.mpx（内嵌 application/json 块），统一为 app.json:* 逻辑配置键；解析失败记入 configErrors（V3）。
 */
function parseAppConfig(base, code, rel, facts) {
  if (base === "app.json" || base === "manifest.json") {
    try {
      const conf = parseJsonLoose(code);
      const mp = base === "manifest.json" ? conf["mp-weixin"] || {} : conf;
      if (mp.requiredPrivateInfos) {
        for (const k of mp.requiredPrivateInfos) facts.configKeys.add(`app.json:requiredPrivateInfos:${k}`);
      }
      if (mp.permission) {
        for (const k of Object.keys(mp.permission)) facts.configKeys.add(`app.json:permission:${k}`);
      }
    } catch { facts.configErrors.push({ file: rel, reason: "解析失败（尾逗号容错后仍非法）" }); } // V3：记录而非静默
  } else if (/^app\.config\.[jt]sx?$/.test(base)) {
    // Taro：app.config.ts/js 是模块而非 JSON，正则抽取 requiredPrivateInfos 数组里的接口名。
    const m = code.match(REQUIRED_PRIVATE_RE);
    if (m) {
      for (const q of m[1].matchAll(QUOTED_NAME_RE)) facts.configKeys.add(`app.json:requiredPrivateInfos:${q[1]}`);
    } else if (code.includes("requiredPrivateInfos")) {
      // R4（阶段2复核 NOTE）：声明存在但非数组字面量（变量/展开）——提取不到 ≠ 未声明，
      // 静默降级会让一致性核验反向产出 blocker 误报（与 V3 同一原则）。
      facts.configErrors.push({ file: rel, reason: "requiredPrivateInfos 非数组字面量，无法静态提取" });
    }
  } else if (base === "app.mpx") {
    // mpx：应用配置在 app.mpx 内嵌的 <script type="application/json"> 块里，提取后按 JSON 解析。
    const block = code.match(MPX_JSON_BLOCK_RE);
    if (!block && /application\/json/i.test(code)) {
      // R4（阶段2复核 NOTE）：存在 application/json 迹象但块无法定位（标签畸形）——同上，记录而非静默。
      facts.configErrors.push({ file: rel, reason: "内嵌 application/json 配置块无法定位" });
    }
    if (block) {
      try {
        const conf = parseJsonLoose(block[1]);
        if (conf.requiredPrivateInfos) {
          for (const k of conf.requiredPrivateInfos) facts.configKeys.add(`app.json:requiredPrivateInfos:${k}`);
        }
        if (conf.permission) {
          for (const k of Object.keys(conf.permission)) facts.configKeys.add(`app.json:permission:${k}`);
        }
      } catch { facts.configErrors.push({ file: rel, reason: "内嵌配置块解析失败" }); } // V3：记录而非静默
    }
  }
}

// B5：旧报告统一净化相对路径，避免控制字符或反引号进入 Markdown、模型与 MCP 文本。
export function reportRelativePath(file) {
  // eslint-disable-next-line no-control-regex -- 本正则的净化目标就是控制字符本身
  return file.replace(/\\/g, "/").replace(/[\u0000-\u001f\u007f`]/g, "?");
}

/**
 * 扫描一个小程序项目目录（R1/FX-05 后只负责编排：walk 边界 → 逐文件事实提取 → 配置解析 → 汇总）。
 * @param {string} dir 小程序项目目录
 * @param {{maxEntries?:number, evidence?:boolean, preserveEvidencePaths?:boolean}} opts
 */
export function scanProject(dir, { maxEntries = MAX_WALK_ENTRIES, evidence = false, preserveEvidencePaths = false } = {}) {
  const collector = evidence ? createEvidenceCollector() : null;
  const facts = {
    apis: new Set(),
    domains: new Set(),
    configKeys: new Set(),
    secretHints: new Set(), // "相对路径::键名"，去重；绝不含密钥值
    insecureHosts: new Set(), // 用了明文 http/ws 的域名
    // V3：配置载体读取或解析失败必须显性记录——静默丢弃会让一致性核验反向断言「未声明」，
    // 产出 blocker 级误报（本文件自己的设计注释早已预言）。
    configErrors: [],
    dynamicRequest: false,
  };
  let filesScanned = 0;
  let skippedLargeFiles = 0;
  const scannedFiles = [];
  const walkStats = {
    readErrors: 0,
    skippedLinks: 0,
    skippedDirs: 0, // B3：拒权跳过的子目录数——未覆盖面必须可见
    entriesVisited: 0,
    maxEntries: Math.min(maxEntries, MAX_WALK_ENTRIES),
    truncated: false,
  };
  const selection = walkStats.maxEntries > 0 ? readProjectRoot(dir) : { parts: [] };
  const target = selectRoot(dir, selection, walkStats);
  if (target.error) {
    // 配置探测可能先于 walk 遇到拒权。根目录不可读仍须直接失败。
    opendirSync(dir).closeSync();
    facts.configErrors.push({ file: PROJECT_CONFIG, reason: target.error });
    walkStats.readErrors += target.readErrors ?? 0;
    walkStats.skippedLinks += target.skippedLinks ?? 0;
    skippedLargeFiles += target.skippedLargeFiles ?? 0;
  }
  const rootParts = target.root ? selection.parts : [];
  const appDirs = new Set();
  for (const { file, size } of target.root ? walk(target.root, 0, walkStats) : []) {
    if (size > MAX_FILE_BYTES) { skippedLargeFiles++; continue; } // B2：超大文件跳过并计数
    let text;
    try { text = file === join(dir, PROJECT_CONFIG) && selection.text !== undefined ? selection.text : readFileSync(file, "utf-8"); }
    catch {
      walkStats.readErrors++;
      if (isConfigCarrier(basename(file)))
        facts.configErrors.push({ file: reportRelativePath(relative(dir, file)), reason: "读取失败" });
      continue;
    }
    filesScanned++;
    const sourcePath = relative(dir, file);
    scannedFiles.push(sourcePath.replace(/\\/g, "/"));
    const rel = reportRelativePath(sourcePath);
    const record = collector?.forFile(preserveEvidencePaths ? sourcePath.split(sep).join("/") : rel, text);
    const code = extractFacts(file, text, rel, facts, record);
    // The parser confirms each key; JSON source offsets are unavailable, so report file-only evidence.
    const configFacts = record ? { ...facts, configKeys: { add(key) {
      facts.configKeys.add(key);
      record("config-key", key);
    } } } : facts;
    if (isConfigCarrier(basename(file))) appDirs.add(dirname(file));
    parseAppConfig(basename(file), code, rel, configFacts);
  }
  if (appDirs.size > 1) {
    facts.configErrors.push({ file: "miniprogramRoot", reason: "检测到多个小程序配置目录，请分别选择实际源码目录" });
  } else if (rootParts.length && !appDirs.has(target.root) && !walkStats.truncated) {
    facts.configErrors.push({ file: PROJECT_CONFIG, reason: "miniprogramRoot 下未找到小程序入口配置，请检查构建结果或选择实际源码目录" });
  }

  return {
    ...(rootParts.length ? { rootParts } : {}),
    filesScanned,
    readErrors: walkStats.readErrors,
    skippedLinks: walkStats.skippedLinks,
    scope: {
      root: resolve(dir),
      // CLI 基线允许文件增删，切换目标应用必须另行使旧坐标不可比。普通项目仍按原策略比较。
      policyVersion: rootParts.length
        ? "shipmate-static-v3:" + createHash("sha256").update(rootParts.join("/")).digest("hex")
        : "shipmate-static-v2",
      filesHash: createHash("sha256").update(JSON.stringify(scannedFiles.sort())).digest("hex"),
      complete: filesScanned > 0 && !skippedLargeFiles && !walkStats.skippedDirs && !walkStats.readErrors && !walkStats.skippedLinks && !walkStats.truncated && !facts.configErrors.length,
    },
    skippedLargeFiles,
    skippedDirs: walkStats.skippedDirs,
    truncated: walkStats.truncated,
    apis: [...facts.apis].sort(),
    domains: [...facts.domains].sort(),
    dynamicRequest: facts.dynamicRequest,
    configKeys: [...facts.configKeys].sort(),
    configErrors: facts.configErrors,
    secretHints: [...facts.secretHints].sort().map((s) => {
      // SECRET_RE 的固定键名不含冒号，POSIX 相对路径可以包含 "::"。
      const separator = s.lastIndexOf("::");
      return { file: s.slice(0, separator), key: s.slice(separator + 2) };
    }),
    insecureHosts: [...facts.insecureHosts].sort(),
    ...(collector ? { evidence: collector.result() } : {}),
  };
}

// 供测试直接验证纯函数；_extractFacts/_parseAppConfig 供直测（FX-17 同理，防重构静默回归）。
export {
  stripComments as _stripComments,
  normalizeHost as _normalizeHost,
  extractFacts as _extractFacts,
  parseAppConfig as _parseAppConfig,
};
