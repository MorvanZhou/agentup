import type {
  ScheduleExecutionModeDto,
  ScheduleLinkedSurfaceDto,
  ScheduleTriggerDto,
} from "../../../shared/api/runtime/schedules";

export type PendingScheduleWorkspaceFile = {
  sourcePath: string;
  targetPath: string;
};

export type PendingScheduleDraft = {
  title: string;
  executionMode?: ScheduleExecutionModeDto;
  command?: string;
  prompt: string;
  trigger: ScheduleTriggerDto;
  /** OR 触发器列表；缺省回落 `[trigger]`。 */
  triggers?: ScheduleTriggerDto[];
  enabled?: boolean;
  linkedSurfaces?: ScheduleLinkedSurfaceDto[];
  proposalKey?: string;
  stagingDir?: string;
  workspaceFiles?: PendingScheduleWorkspaceFile[];
  removeFiles?: string[];
};

// 对话提议卡点「调整配置」时暂存预填草稿，进入新建/编辑表单后一次性消费
let pendingDraft: PendingScheduleDraft | null = null;

export function setPendingScheduleDraft(draft: PendingScheduleDraft | null): void {
  pendingDraft = draft;
}

export function consumePendingScheduleDraft(): PendingScheduleDraft | null {
  const current = pendingDraft;
  pendingDraft = null;
  return current;
}
