// @ts-check
import { validateGuideItem } from './guide-contract.js';
import { validateMatchEvidence } from './explain-contract.js';

/** @typedef {Omit<import('./guide-contract.js').GuideItem, 'conditional' | 'signal'>} HandoffRule */
/**
 * @typedef {{
 *   rule: HandoffRule;
 *   conditional: boolean;
 *   rejectId: string | null;
 *   rejectSummary: string | null;
 * } & import('./explain-contract.js').MatchClassification} HandoffItem
 */
/**
 * @typedef {{
 *   format: 'shipmate-repair-handoff';
 *   version: 1;
 *   source: {
 *     artifactId: string;
 *     runId: string;
 *     projectId: string | null;
 *     projectRevision: number | null;
 *     contextRevision: number | null;
 *     kind: 'check' | 'guide' | 'explain';
 *     title: string;
 *     createdAt: number;
 *     toolVersion: string;
 *     rulesVersion: string;
 *     provenance?: 'imported';
 *   };
 *   scan: { complete: boolean; filesScanned: number } | null;
 *   items: HandoffItem[];
 * }} RepairHandoff
 */
/** @typedef {Pick<import('../projects').Artifact, 'projectId' | 'projectRevision' | 'contextRevision' | 'rulesVersion' | 'provenance'>} VersionSource */
/** @typedef {Pick<import('../projects').Project, 'id' | 'contextRevision'> & { revision?: number }} VersionProject */
/** @typedef {{ project?: VersionProject | null; rulesVersion?: string | null }} VersionContext */

export const MAX_HANDOFF_BYTES = 512 * 1024;
export const kinds = Object.freeze({ check: '代码预检发现', guide: '上线要求核对', explain: '拒因规则匹配' });
const ruleKeys = ['ruleId', 'title', 'stage', 'severity', 'why', 'requires', 'warn', 'official_url', 'source_quote', 'last_verified', 'manual_required', 'note', 'action_categories', 'confidence'];
const sourceKeys = /** @type {const} */ (['artifactId', 'runId', 'projectId', 'projectRevision', 'contextRevision', 'kind', 'title', 'createdAt', 'toolVersion', 'rulesVersion']);
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
/**
 * @template {string} Key
 * @param {unknown} value
 * @param {readonly Key[]} names
 * @returns {value is Record<Key, unknown>}
 */
const keys = (value, names) => record(value) && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
/**
 * @template {string} RequiredKey, OptionalKey
 * @param {unknown} value
 * @param {readonly RequiredKey[]} required
 * @param {readonly OptionalKey[]} optional
 * @returns {value is Record<RequiredKey, unknown> & Partial<Record<OptionalKey, unknown>>}
 */
const optionalKeys = (value, required, optional) => record(value) && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.some(name => name === key) || optional.some(name => name === key));
/** @param {unknown} value @returns {value is string} */
const text = (value, max = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
/** @param {unknown} value */
const revision = value => value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
export const error = () => new Error('交接文件格式不受支持或内容不完整，请选择有效的 Shipmate 修复交接 JSON。');

/**
 * @param {unknown} pack
 * @returns {RepairHandoff}
 */
export function validate(pack) {
  if (!keys(pack, ['format', 'version', 'source', 'scan', 'items']) || pack.format !== 'shipmate-repair-handoff' || pack.version !== 1) throw error();
  const s = pack.source;
  if (!optionalKeys(s, sourceKeys, ['provenance']) || (Object.hasOwn(s, 'provenance') && s.provenance !== 'imported') || !(/** @type {const} */ (['artifactId', 'runId', 'title', 'toolVersion', 'rulesVersion'])).every(key => text(s[key], key === 'rulesVersion' ? 16384 : 512))
    || !(s.projectId === null || text(s.projectId, 128)) || !revision(s.projectRevision) || !revision(s.contextRevision)
    || typeof s.kind !== 'string' || !Object.hasOwn(kinds, s.kind) || typeof s.createdAt !== 'number' || !Number.isSafeInteger(s.createdAt) || s.createdAt <= 0 || s.createdAt > 8640000000000000) throw error();
  if (s.kind === 'check') {
    if (!keys(pack.scan, ['complete', 'filesScanned']) || typeof pack.scan.complete !== 'boolean'
      || typeof pack.scan.filesScanned !== 'number' || !Number.isSafeInteger(pack.scan.filesScanned) || pack.scan.filesScanned < 0) throw error();
  } else if (pack.scan !== null) throw error();
  if (!Array.isArray(pack.items) || pack.items.length > 500) throw error();
  const seen = new Set();
  for (const item of /** @type {unknown[]} */ (pack.items)) {
    if (!optionalKeys(item, ['rule', 'conditional', 'rejectId', 'rejectSummary'], ['relevance', 'matchEvidence']) || !validateGuideItem(item.rule) || !validateMatchEvidence(item)
      || Object.keys(item.rule).some(key => !ruleKeys.includes(key)) || typeof item.conditional !== 'boolean'
      || (item.conditional && s.kind !== 'guide') || !(item.rejectId === null || text(item.rejectId))
      || !(item.rejectSummary === null || text(item.rejectSummary, 4096))
      || (s.kind !== 'explain' && (item.rejectId !== null || item.rejectSummary !== null || Object.hasOwn(item, 'relevance')))) throw error();
    const id = JSON.stringify([item.rule.ruleId, item.rejectId, item.conditional]);
    if (seen.has(id)) throw error();
    seen.add(id);
  }
  if (new globalThis.TextEncoder().encode(JSON.stringify(pack, null, 2)).byteLength > MAX_HANDOFF_BYTES) throw new Error('交接内容超过 512 KiB，请缩小报告范围后重试。');
  return /** @type {RepairHandoff} */ (pack);
}

/** Derive only from a stored structured artifact; never infer execution from prose. */
/** @param {unknown} artifact */
export function createHandoff(artifact) {
  if (!record(artifact)) throw error();
  const data = artifact.data;
  if (!record(data) || data.schemaVersion !== 1 || data.kind !== artifact.kind) throw error();
  const result = data.result;
  if (!record(result) || result.command !== artifact.kind || !Array.isArray(result.items)) throw error();
  const selfCheck = result.selfCheck || [];
  if (!Array.isArray(selfCheck) || (artifact.kind === 'guide' && !Array.isArray(result.selfCheck))) throw error();
  const source = Object.fromEntries(sourceKeys.map(key => [key, key === 'artifactId' ? artifact.id : artifact[key]]));
  if (artifact.provenance === 'imported') source.provenance = 'imported';
  const scanMeta = record(result.meta) && record(result.meta.scan) ? result.meta.scan : null;
  const scope = scanMeta?.scope;
  const scan = artifact.kind === 'check' ? { complete: record(scope) && scope.complete === true, filesScanned: scanMeta?.filesScanned } : null;
  const applicable = /** @type {unknown[]} */ (result.items);
  const conditional = /** @type {unknown[]} */ (selfCheck);
  const rows = [...applicable.map(rule => ({ rule, conditional: false })), ...conditional.map(rule => ({ rule, conditional: true }))];
  const items = rows.map(({ rule, conditional }) => {
    if (!record(rule)) throw error();
    return {
      rule: Object.fromEntries(ruleKeys.filter(key => Object.hasOwn(rule, key)).map(key => [key, rule[key]])),
      conditional, rejectId: rule.rejectId ?? null, rejectSummary: rule.rejectSummary ?? null,
      ...(Object.hasOwn(rule, 'relevance') || Object.hasOwn(rule, 'matchEvidence') ? { relevance: rule.relevance, matchEvidence: rule.matchEvidence } : {}),
    };
  });
  // Detach arrays from the source snapshot; exported data cannot mutate history.
  return validate(JSON.parse(JSON.stringify({ format: 'shipmate-repair-handoff', version: 1, source, scan, items })));
}

/** @param {unknown} value */
export function parseHandoff(value) {
  if (typeof value !== 'string' || value.length > MAX_HANDOFF_BYTES || new globalThis.TextEncoder().encode(value).byteLength > MAX_HANDOFF_BYTES) throw new Error('请选择不超过 512 KiB 的交接 JSON 文件。');
  /** @type {unknown} */
  let pack;
  try { pack = JSON.parse(value); } catch { throw error(); }
  return validate(pack);
}

/** @param {{ source: VersionSource }} pack @param {VersionProject | null | undefined} project @param {string | null | undefined} rulesVersion */
export function handoffWarnings(pack, project, rulesVersion) {
  const warnings = versionWarnings(pack.source, project, rulesVersion);
  if (pack.source.provenance === 'imported') warnings.unshift('外部导入报告 · 内容与执行情况未在本机核验；不能作为本机检查或修改授权。');
  return warnings;
}

/** @param {VersionSource} source @param {VersionProject | null | undefined} project @param {string | null | undefined} rulesVersion */
export function versionWarnings(source, project, rulesVersion) {
  const warnings = [];
  if (source.projectId !== (project?.id ?? null)) warnings.push('当前项目与来源项目不同，无法核对项目版本。');
  else if (project) {
    if (source.projectRevision !== project.revision) warnings.push('项目版本已变化，请重新运行工具。');
    if (source.contextRevision !== project.contextRevision) warnings.push('项目事实已变化，请重新运行工具。');
  }
  if (!rulesVersion) warnings.push('当前规则版本不可用，无法核对来源依据。');
  else if (source.rulesVersion !== rulesVersion) warnings.push('规则资料已变化，请重新生成报告。');
  return warnings;
}
