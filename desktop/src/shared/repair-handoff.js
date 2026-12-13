// @ts-check
import { escapeMarkdown as escape, formatRuleActions, formatRuleConfidence } from './guide-artifact.js';
import { error, kinds, validate, versionWarnings } from './repair-handoff-contract.js';

// Reports only need the contract. Keep the existing imports while loading export formatting with the dialog.
export { createHandoff, handoffWarnings, MAX_HANDOFF_BYTES, parseHandoff } from './repair-handoff-contract.js';
export { formatRuleActions, formatRuleConfidence };
/** @typedef {import('./repair-handoff-contract.js').RepairHandoff} RepairHandoff */
/** @typedef {import('./repair-handoff-contract.js').VersionContext} VersionContext */

const verificationByKind = {
  check: '修改后重新运行代码预检，对比同一扫描范围的报告，再实际测试受影响的功能。',
  guide: '对照实际业务逐项核对所需材料。如果项目事实有变化，更新后重新生成上线清单。',
  explain: '对照原始审核反馈、匹配依据和官方规则，确认这条规则是否适用。处理后按原反馈逐项复核。',
};

/** @param {unknown} value */
export function renderHandoffSections(value) {
  const pack = validate(value), s = pack.source;
  const basis = [
    '这是一份历史报告的交接建议，不是可执行补丁或操作授权。来源标识可供本机查找，外部文件中的标识本身不能证明真实性。', '',
    `来源：${kinds[s.kind]} · ${escape(s.title)}`, '',
    `成果：${escape(s.artifactId)} · 执行：${escape(s.runId)}`, '',
    `项目：${escape(s.projectId ?? '未归属')} · 项目版本 ${s.projectRevision ?? '无'} · 事实版本 ${s.contextRevision ?? '无'}`, '',
    `报告时间：${new Date(s.createdAt).toISOString()} · 工具 ${escape(s.toolVersion)}`, '',
    `规则版本：${escape(s.rulesVersion)}`, ''];
  const lines = ['报告未重新扫描当前文件，也未核实具体代码行号。处理前请核对当前项目与规则要求。', ''];
  if (s.provenance === 'imported') lines.unshift('外部导入报告 · 内容与执行情况未在本机核验。', '');
  if (pack.scan) lines.push(`扫描范围：${pack.scan.filesScanned} 个文件；${pack.scan.complete ? '当次扫描范围完整（不表示已覆盖全部规则）' : '扫描不完整，请处理扫描限制后重新预检'}。`, '');
  if (!pack.items.length) lines.push('没有可交接条目。这不代表审核通过或项目不存在问题；可重新预检、补充业务事实或更换拒因查询。', '');
  for (const [index, item] of pack.items.entries()) {
    const r = item.rule;
    lines.push(`## ${index + 1}. ${escape(r.title)}`, '',
      `问题 / 核对项：${item.conditional ? '条件自查，适用性尚未确认' : kinds[s.kind]} · ${{ blocker: '阻断', warning: '警告', info: '提示' }[r.severity]} · ${escape(r.ruleId)}`, '',
      `依据：${escape(r.why || '未提供具体发现依据，请人工核对适用性。')}`, '');
    lines.push(`操作类型：${formatRuleActions(r)}`, '');
    if (formatRuleConfidence(r, s.provenance === 'imported')) lines.push(formatRuleConfidence(r, s.provenance === 'imported'), '');
    if (item.rejectSummary) lines.push(`匹配拒因：${escape(item.rejectSummary)}（${escape(item.rejectId ?? '未记录编号')}）`, '');
    if (item.relevance) lines.push(`匹配相关性：${item.relevance === 'direct' ? '直接相关' : '可能相关'}（不表示已确认违规）`, '', `匹配依据：${[...item.matchEvidence.aliases, ...item.matchEvidence.codes, ...item.matchEvidence.partialAliases].map(escape).join('、')}`, '');
    if (r.source_quote) lines.push(`规则摘录：${escape(r.source_quote)}`, '');
    if (r.official_url) lines.push(`官方来源：<${new URL(r.official_url).href.replace(/[\s<>]/g, char => encodeURIComponent(char))}>`, '');
    else lines.push('官方来源：未提供，请自行核对。', '');
    lines.push(`资料记录日期：${escape(r.last_verified || '未记录')}（未实时核验）`, '', '### 期望结果', '',
      ...(r.requires.length ? r.requires.map(text => `- ${escape(text)}`) : ['- 对照官方要求确认适用性与处理方案。']), '', '### 验证步骤', '',
      `- ${verificationByKind[s.kind]}`);
    if (r.action_categories?.includes('console')) lines.push('- 在官方后台核对这项要求对应的实际配置。');
    lines.push('- 记录核对结果、依据和未解决项。条件不适用时注明原因。', '');
    if (r.warn || r.note) lines.push(`补充：${escape([r.warn, r.note].filter(Boolean).join('；'))}`, '');
  }
  return { basis: basis.join('\n'), content: lines.join('\n') };
}

/**
 * @param {unknown} value
 * @param {'json' | 'markdown'} format
 * @param {VersionContext} [context]
 * @returns {import('./artifact-download.js').DownloadArtifact}
 */
export function exportHandoff(value, format, context) {
  const pack = validate(value);
  if (!['json', 'markdown'].includes(format)) throw error();
  const filename = `shipmate-handoff-${pack.source.createdAt}.${format === 'json' ? 'json' : 'md'}`;
  if (format === 'json') return { text: JSON.stringify(pack, null, 2), filename, mimeType: 'application/json;charset=utf-8' };
  const sections = renderHandoffSections(pack);
  const warnings = context ? versionWarnings(pack.source, context.project, context.rulesVersion) : [];
  const versionNote = warnings.length ? ['## 分享时的版本核对', '', ...warnings.map(note => `- ${note}`), ''] : [];
  return { text: ['# 修复交接', '', '**待人工审阅 · 未修改项目文件 · 未验证修复结果**', '', ...versionNote, sections.content, '## 报告来源与版本', '', sections.basis].join('\n'), filename, mimeType: 'text/markdown;charset=utf-8' };
}
