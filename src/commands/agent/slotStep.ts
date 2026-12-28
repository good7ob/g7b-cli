/**
 * "The local work slot holds a run step of this task → report the step" (prd-0137 / design n3 §7), shared by
 * `agent done` and `agent end --done / --blocked` (arc-0008 DD13): the run engine moves the task, the CLI never sets
 * the status itself. A blocked report fails the step as BLOCKED (waiting on a person, rp-pm-wf-0058).
 */

import apiClient from '../../services/ApiClient';
import { doneBody, failBody } from '../run/input';
import { describeFinish, finishStep, resolveOrg } from '../run/steps';
import { AgentState, AgentStateStore, BusyState } from './state';

/** Step failure message of a blocked report without a reason. */
export const BLOCKED_DEFAULT_MESSAGE = '等待人决定后继续（AI 已停止，未替人决定）';

export interface StepReport {
  blocked: boolean;
  summary?: string;
  pr?: string[];
}

export function slotHoldsStep(slot: AgentState, taskId: number): slot is BusyState & { runId: number; stepId: number } {
  return slot.status !== 'idle' && slot.taskId === taskId && slot.stepId != null && slot.runId != null;
}

/** Reports the slot's step done / failed (BLOCKED) and returns the line to print; throws what the run API throws. */
export async function reportSlotStep(store: AgentStateStore, slot: BusyState & { runId: number; stepId: number }, r: StepReport): Promise<string> {
  const target = { runId: slot.runId, stepId: slot.stepId, fromSlot: true };
  const kind = r.blocked ? 'fail' : 'done';
  // fix: #174 https://github.com/good7ob/g7b-cli/issues/174 (the body is checked before any request, the org lookup included)
  const body = r.blocked
    ? failBody({ reason: 'BLOCKED', message: r.summary?.trim() || BLOCKED_DEFAULT_MESSAGE })
    : doneBody({ summary: r.summary, pr: r.pr });
  const orgId = await resolveOrg(apiClient, undefined, slot.orgId ?? undefined);
  const res = await finishStep(apiClient, store, orgId, target, kind, body);
  return describeFinish(kind, target, res);
}
