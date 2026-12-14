import { deriveWorkflow } from '../../../src/workflow.mjs';
import type { WorkflowBasisSnapshot } from './right-panel-types';

type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export function hasPanelBridge(host: HTMLElement, invoke?: Invoke): invoke is Invoke {
  const win = host.ownerDocument.defaultView as (Window & { __TAURI_INTERNALS__?: { invoke?: unknown } }) | null;
  return !!invoke && typeof win?.__TAURI_INTERNALS__?.invoke === 'function';
}

// The sidebar needs only the progress count. The panel can reuse this same read
// and projection when first opened, even if the request is still in flight.
export async function readPanelProgress(invoke: Invoke, projectId: string) {
  const wfBasis = await invoke<WorkflowBasisSnapshot>('project_workflow', { projectId });
  if (wfBasis?.project?.id !== projectId) throw new Error('返回的项目与当前选择不符，请重新加载。');
  const model = deriveWorkflow(wfBasis);
  const completedCount = model.stages.filter(s => s.status === 'confirmed' || s.status === 'not_applicable').length;
  return { wfBasis, model, completedCount };
}

export type PanelProgressRead = ReturnType<typeof readPanelProgress>;
