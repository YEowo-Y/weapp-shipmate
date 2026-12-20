import { mountComposer } from './shared/components/composer.js';
import { mountSessionWorkspace } from './shared/session-workspace.js';
import { streamChat } from './shared/chat-transport.js';
import { desktopModelFetch } from './model-fetch';
import { mountModelConnections } from './model-connection';
import { mountChatContext } from './context';
import { mountAgentTools } from './agent-tools';
import { readSendKey, SHORTCUTS_EVENT } from './settings/shortcuts-store';
import { invoke } from '@tauri-apps/api/core';
import type { Artifact } from './projects';

export async function mountDesktopSessions(options: { onOpenArtifact?: (artifact: Artifact, trigger: HTMLElement) => boolean; onToolResults?: () => Promise<void>; onOpenSettings?: (anchor?: HTMLElement | null) => void; onOpenDataSettings?: (anchor?: HTMLElement | null) => void } = {}) {
  const node = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;
  const status = node('#desktopConversationStatus');
  const storageStatus = node('#desktopSaveStatus');
  const host = node('#sessionHost'), projectNavigation = node('#desktop-project-navigation');
  let destroyWorkspace: (() => void) | undefined;
  const contextNode = document.createElement('div');
  const { root, input, sendButton } = mountComposer(node('#desktopComposer'), {
    inputId: 'desktopInput', sendId: 'desktopSend', label: '发送消息',
    contextNode,
    placeholder: '与上线船友协作…', hint: 'Enter 发送 · Shift + Enter 换行',
  });
  const context = mountChatContext(contextNode, root.querySelector('.agent-composer__add') as HTMLButtonElement, () => sendButton.dataset.mode === 'stop', input);
  const agentTools = mountAgentTools(root, () => sendButton.dataset.mode === 'stop');
  let activeProjectId: string | null = null, selectionRevision = 0, disposed = false, resultsPending = false;
  let reportRequest = 0;
  let models: ReturnType<typeof mountModelConnections> | undefined;
  function openSettings(anchor: HTMLElement) {
    if (disposed || sendButton.dataset.mode === 'stop') return;
    if (options.onOpenSettings) options.onOpenSettings(anchor);
    else models?.open(anchor);
  }
  try {
    const workspace = await mountSessionWorkspace({
      host, input, sendButton, scroll: node('#desktopScroll'),
      list: node('#desktopMessages'), status, jumpButton: node('#desktopJump'),
      onOpenDataSettings: options.onOpenDataSettings ? (anchor: HTMLElement) => { if (!disposed) options.onOpenDataSettings?.(anchor); } : undefined,
      layout: 'sidebar', projectScoped: true, workspace: 'desktop-local', storageStatus, storageLabel: '已保存在此设备',
      projectNavigation, navigationHeader: node('#desktop-sidebar-heading'),
      conversationOptions: {
        requireModel: true, allowRecords: true, getSendShortcut: readSendKey,
        async transport(args) {
          const revision = selectionRevision;
          const request = await context.prepare(args);
          if (disposed || revision !== selectionRevision || args.signal?.aborted) throw Object.assign(new Error('发送已停止或会话已切换。'), { name: 'AbortError' });
          return streamChat(agentTools.prepare(request), {
            fetcher: (url, init) => desktopModelFetch(url, init, init?.method === 'POST' ? args.onCancelResult : undefined),
          });
        },
        onModelRequired: () => openSettings(input),
        async onOpenArtifact(artifactId: string, expected: { runId: string; kind: Artifact['kind']; projectRevision: number; contextRevision: number }, trigger: HTMLElement) {
          const projectId = activeProjectId, revision = selectionRevision, request = ++reportRequest;
          const current = () => !disposed && revision === selectionRevision && request === reportRequest;
          if (disposed) return;
          if (!projectId) {
            status.textContent = '此会话尚未关联项目，无法核验本机报告。请在项目管理中关联对应项目后重试；会话备份不包含完整成果，可在原设备导出报告或在本机重新检查。';
            return;
          }
          status.textContent = '正在查找并核验本机报告…';
          try {
            const artifact = await invoke<Artifact>('project_artifact', { artifactId, localProjectId: projectId });
            if (!current()) return;
            if (!expected || artifact.provenance === 'imported' || artifact.projectId !== projectId || artifact.id !== artifactId || artifact.runId !== expected.runId || artifact.kind !== expected.kind || artifact.projectRevision !== expected.projectRevision || artifact.contextRevision !== expected.contextRevision) throw Error('报告关联不匹配或属于外部导入历史。');
            if (!options.onOpenArtifact) throw Error('报告阅读器不可用。');
            if (!options.onOpenArtifact(artifact, trigger)) {
              status.textContent = '已核验本机报告关联，当前无法打开。请结束当前操作后重试。';
              return;
            }
            status.textContent = '已核验并打开本机报告；此核验仅针对本机成果关联，不验证导入的历史摘要或模型说明。';
          } catch { if (current()) status.textContent = '无法核验或打开此本机报告。请确认本机保留了对应项目和成功运行记录，或在原设备导出报告、在本机重新检查。会话备份不会恢复完整成果。'; }
        },
      },
      onSessionOpen(session) {
        node('#session-empty').hidden = session.messages.length > 0;
        const drawer = document.querySelector<HTMLDetailsElement>('#desktop-navigation');
        if (drawer?.open && window.matchMedia('(max-width: 640px)').matches) drawer.open = false;
      },
      onSessionChange(session, textOnly) {
        if (textOnly) return;
        context.select(session);
        activeProjectId = session.projectId ?? null; selectionRevision++;
        agentTools.select(session);
        node('#session-title').textContent = session.title;
        node('#session-empty').hidden = session.messages.length > 0;
      },
      onEvent(event) {
        if (event.type === 'run-start') node('#session-empty').hidden = true;
        if (event.type === 'agent-tool' && event.toolEvent?.type === 'tool-output-available') resultsPending = true;
      },
    });
    destroyWorkspace = workspace.destroy;
    const picker = root.querySelector('.agent-composer__model') as HTMLButtonElement;
    models = mountModelConnections({ picker,
      onManage: () => openSettings(picker),
      select: value => workspace.conversation.setModelSelection(value),
      getSelection: () => workspace.conversation.getModelSelection(),
      isBusy: () => sendButton.dataset.mode === 'stop',
    });
    // Refresh only after the conversation has left its active state; refreshing
    // project metadata mid-stream could otherwise interfere with navigation.
    const terminalObserver = new MutationObserver(() => {
      if (disposed || !resultsPending || sendButton.dataset.mode === 'stop') return;
      resultsPending = false;
      void options.onToolResults?.().catch(() => { if (!disposed) status.textContent = '报告已保存在本机；项目历史刷新失败，请重新打开项目管理。'; });
    });
    terminalObserver.observe(sendButton, { attributes: true, attributeFilter: ['data-mode'] });
    const refreshPreferences = () => { if (!disposed) workspace.conversation.refreshPreferences(); };
    window.addEventListener(SHORTCUTS_EVENT, refreshPreferences);
    window.addEventListener('storage', refreshPreferences);
    const disposeModels = () => {
      disposed = true; selectionRevision++; terminalObserver.disconnect();
      window.removeEventListener(SHORTCUTS_EVENT, refreshPreferences); window.removeEventListener('storage', refreshPreferences);
      models?.destroy(); context.destroy(); agentTools.destroy();
    };
    window.addEventListener('pagehide', disposeModels, { once: true });
    return {
      ...workspace,
      getModelSettingsPanel: () => models!.settings,
      getPrivacy: () => agentTools.snapshot(),
      revokePermissions: () => agentTools.revoke(),
      isBusy: () => sendButton.dataset.mode === 'stop',
      openModels(anchor?: HTMLElement | null) { models?.open(anchor); },
      openMemory(anchor?: HTMLElement | null) { context.openMemory(anchor); },
      destroy() { window.removeEventListener('pagehide', disposeModels); disposeModels(); workspace.destroy(); },
      appendReport(report: { text: string; type: string; deduplicate?: boolean }) {
        const label = `桌面工具 · ${report.type}`;
        const messages = workspace.conversation.getMessages();
        if (report.deduplicate && messages.some(message => message.record?.kind === 'report' && message.record.label === label && message.text === report.text)) return { ok: true, duplicate: true };
        if (report.text.length > 2 * 1024 * 1024 || messages.length >= 2000) return { ok: false, reason: 'limit' };
        return workspace.conversation.appendRecord({ text: report.text, label });
      },
    };
  } catch {
    disposed = true;
    if (destroyWorkspace) {
      // Project tools remain usable when the conversation UI cannot start.
      host.before(projectNavigation);
      destroyWorkspace();
    }
    agentTools.destroy();
    context.destroy();
    models?.destroy();
    node('#session-empty').hidden = false;
    storageStatus.textContent = '会话不可用';
    status.textContent = '本地会话初始化失败，请重新打开页面。项目检查与报告复制仍可使用。';
    input.disabled = sendButton.disabled = true;
    return null;
  }
}
