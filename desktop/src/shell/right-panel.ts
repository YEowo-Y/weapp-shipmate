import type { Artifact, Project } from '../projects';
import type { RightPanelHostOptions } from './right-panel-renderer';
import { hasPanelBridge, readPanelProgress, type PanelProgressRead } from './right-panel-progress';
import type { PreflightEvidence, RightPanelSnapshot, RightPanelTabId } from './right-panel-types';

export type RightPanelOptions = RightPanelHostOptions & {
  host?: HTMLElement | null;
};

/**
 * Minimal startup proxy (~1 kB) that defers React, Base UI, and right-panel state logic
 * into the async `right-panel-renderer` chunk so startup stays under 750 kB.
 */
export function mountRightPanel(
  options: RightPanelOptions = {},
  loadRenderer = () => import('./right-panel-renderer'),
) {
  const host = options.host ?? document.querySelector<HTMLElement>('#desktop-right-panel');
  if (!host) {
    return {
      update(_partial: Partial<RightPanelSnapshot>) {},
      selectTab(_tab: RightPanelTabId) {},
      setArtifact(_artifact: Artifact | null, _preflightEvidence?: PreflightEvidence) {},
      syncProject(_project: Project | null, _lastCheckSummary?: string | null) {},
      setDrawerMode(_isDrawer: boolean) {},
      setBusy(_isBusy: boolean) {},
      canClose() { return true; },
      focusFact(_projectId: string, _field: 'collectsSensitive' | 'hasServerDomain') { return false; },
      destroy() {},
    };
  }

  let disposed = false;
  let controller: ReturnType<Awaited<ReturnType<typeof loadRenderer>>['createRightPanelController']> | undefined;
  let loading: Promise<void> | undefined;
  let queuedPartial: Partial<RightPanelSnapshot> | undefined;
  let queuedArtifact: { artifact: Artifact | null; preflightEvidence?: PreflightEvidence } | undefined;
  let queuedProject: { project: Project | null; summary?: string | null; progress?: PanelProgressRead } | undefined;
  let queuedDrawer: boolean | undefined;
  let queuedBusy: boolean | undefined;
  const visible = () => !host.closest('.desktop-layout[data-panel="closed"]');
  let deferred = !visible();

  function panelFocused() {
    return visible() && host!.contains(host!.ownerDocument.activeElement);
  }

  function selectPendingTab(event: MouseEvent) {
    const id = (event.target as Element).closest('[role="tab"]')?.id;
    const activeTab = (['release', 'evidence', 'changes', 'devtools'] as const).find(tab => id === `shell-init-tab-${tab}`);
    if (activeTab) queuedPartial = { ...queuedPartial, activeTab };
  }

  function showFallback(failed: boolean) {
    if (disposed || controller) return;
    const restoreFocus = panelFocused();
    host!.setAttribute('aria-busy', String(!failed));
    const card = document.createElement('div');
    card.className = `shell-state-card${failed ? ' shell-state-card--error' : ''}`;
    card.setAttribute('role', failed ? 'alert' : 'status');
    const p = document.createElement('p');
    p.className = 'shell-state-card__body';
    p.textContent = failed ? '侧边面板组件未能加载，请重试。' : '正在加载侧边面板…';
    card.append(p);
    if (failed) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'shell-btn';
      retry.dataset.panelRetry = 'true';
      retry.textContent = '重新加载';
      retry.addEventListener('click', () => { void ensureLoaded(); });
      card.append(retry);
    }
    host!.replaceChildren(card);
    if (restoreFocus) {
      card.tabIndex = -1;
      (card.querySelector('button') ?? card).focus({ preventScroll: true });
    }
  }

  async function ensureLoaded() {
    if (disposed || controller || loading) return loading;
    if (host!.getAttribute('aria-busy') !== 'true' || host!.children.length === 0) {
      showFallback(false);
    }
    host!.addEventListener('click', selectPendingTab);
    loading = (async () => {
      try {
        const mod = await loadRenderer();
        if (disposed) return;
        const restoreFocus = panelFocused();
        host!.removeAttribute('aria-busy');
        host!.replaceChildren();
        controller = mod.createRightPanelController(host!, options);
        if (queuedDrawer !== undefined) controller.setDrawerMode(queuedDrawer);
        if (queuedBusy !== undefined) controller.setBusy(queuedBusy);
        if (queuedProject) {
          controller.syncProject(queuedProject.project, queuedProject.summary, queuedProject.progress);
          queuedProject = undefined;
        }
        if (queuedArtifact) {
          controller.setArtifact(queuedArtifact.artifact, queuedArtifact.preflightEvidence);
          queuedArtifact = undefined;
        }
        if (queuedPartial !== undefined) controller.update(queuedPartial);
        if (restoreFocus) host!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      } catch {
        if (!disposed) showFallback(true);
      } finally {
        host!.removeEventListener('click', selectPendingTab);
        loading = undefined;
      }
    })();
    return loading;
  }

  if (!deferred) void ensureLoaded();

  return {
    update(partial: Partial<RightPanelSnapshot>) {
      if (controller) controller.update(partial);
      else queuedPartial = { ...queuedPartial, ...partial };
    },
    selectTab(tab: RightPanelTabId) {
      if (controller) controller.selectTab(tab);
      else queuedPartial = { ...queuedPartial, activeTab: tab };
    },
    setArtifact(artifact: Artifact | null, preflightEvidence?: PreflightEvidence) {
      if (disposed) return;
      if (controller) controller.setArtifact(artifact, preflightEvidence);
      else if (!artifact || !queuedProject || artifact.projectId === (queuedProject.project?.id ?? null)) {
        queuedArtifact = { artifact, preflightEvidence };
      }
    },
    syncProject(project: Project | null, summary?: string | null) {
      if (disposed) return;
      if (controller) controller.syncProject(project, summary);
      else {
        if (queuedArtifact?.artifact && queuedArtifact.artifact.projectId !== (project?.id ?? null)) {
          queuedArtifact = undefined;
        }
        queuedProject = { project, summary };
        const badge = host.ownerDocument.getElementById('desktop-workflow-progress');
        if (!badge) return;
        badge.textContent = '';
        // Keep progress independent of a pending or failed renderer import.
        if (project && hasPanelBridge(host, options.invoke)) {
          const progress = readPanelProgress(options.invoke, project.id);
          queuedProject.progress = progress;
          void progress.then(({ completedCount, model }) => {
            if (!disposed && queuedProject?.progress === progress) badge.textContent = `${completedCount}/${model.stages.length}`;
          }, () => { /* Opening the panel exposes the error and its retry action. */ });
        }
      }
    },
    setDrawerMode(isDrawer: boolean) {
      if (controller) controller.setDrawerMode(isDrawer);
      else {
        queuedDrawer = isDrawer;
        if (deferred && visible()) {
          deferred = false;
          void ensureLoaded();
        }
      }
    },
    setBusy(isBusy: boolean) {
      if (controller) controller.setBusy(isBusy);
      else queuedBusy = isBusy;
    },
    canClose(): boolean {
      return controller ? controller.canClose() : true;
    },
    focusFact(projectId: string, field: 'collectsSensitive' | 'hasServerDomain'): boolean {
      return controller ? controller.focusFact(projectId, field) : false;
    },
    destroy() {
      disposed = true;
      host.removeEventListener('click', selectPendingTab);
      queuedProject = undefined;
      queuedArtifact = undefined;
      controller?.destroy();
      controller = undefined;
    },
  };
}
