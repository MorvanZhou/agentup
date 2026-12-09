/** 定时任务：DesktopApi 切片。 */
import type { UiLocale } from "../../../model/runtime/runtime";
import * as schedulesApi from "../schedules";
import type { RuntimeHttp } from "../http";

export class SchedulesClient {
  declare protected readonly http: RuntimeHttp;

  listSchedules(
    token: string,
    userId: string,
    filter?: { agentId?: string; groupId?: string },
  ) {
    return schedulesApi.listSchedules(this.http, token, userId, filter);
  }

  getSchedule(token: string, userId: string, scheduleId: string, locale?: UiLocale) {
    return schedulesApi.getSchedule(this.http, token, userId, scheduleId, locale);
  }

  createSchedule(
    token: string,
    userId: string,
    input: schedulesApi.ScheduleCreateInput,
    locale?: UiLocale,
  ) {
    return schedulesApi.createSchedule(this.http, token, userId, input, locale);
  }

  updateSchedule(
    token: string,
    userId: string,
    scheduleId: string,
    patch: schedulesApi.ScheduleUpdateInput,
    locale?: UiLocale,
  ) {
    return schedulesApi.updateSchedule(this.http, token, userId, scheduleId, patch, locale);
  }

  deleteSchedule(token: string, userId: string, scheduleId: string, locale?: UiLocale): Promise<void> {
    return schedulesApi.deleteSchedule(this.http, token, userId, scheduleId, locale);
  }

  listScheduleRuns(
    token: string,
    userId: string,
    scheduleId: string,
    limit?: number,
    locale?: UiLocale,
  ) {
    return schedulesApi.listScheduleRuns(this.http, token, userId, scheduleId, limit, locale);
  }

  listScheduleProbes(
    token: string,
    userId: string,
    scheduleId: string,
    limit?: number,
    locale?: UiLocale,
  ) {
    return schedulesApi.listScheduleProbes(this.http, token, userId, scheduleId, limit, locale);
  }

  getScheduleRun(
    token: string,
    userId: string,
    scheduleId: string,
    runId: string,
    locale?: UiLocale,
  ) {
    return schedulesApi.getScheduleRun(this.http, token, userId, scheduleId, runId, locale);
  }

  runScheduleNow(
    token: string,
    userId: string,
    scheduleId: string,
    locale?: UiLocale,
    launchTarget?: schedulesApi.ScheduleLaunchTargetDto,
  ) {
    return schedulesApi.runScheduleNow(this.http, token, userId, scheduleId, locale, launchTarget);
  }

  addScheduleFiles(
    token: string,
    userId: string,
    scheduleId: string,
    input: {
      workspaceFiles?: schedulesApi.ScheduleWorkspaceFileSpecDto[];
      uploadFiles?: schedulesApi.ScheduleUploadFileInputDto[];
    },
    locale?: UiLocale,
  ) {
    return schedulesApi.addScheduleFiles(this.http, token, userId, scheduleId, input, locale);
  }

  deleteScheduleFile(
    token: string,
    userId: string,
    scheduleId: string,
    relPath: string,
    locale?: UiLocale,
  ) {
    return schedulesApi.deleteScheduleFile(this.http, token, userId, scheduleId, relPath, locale);
  }

  exportTaskTemplate(token: string, userId: string, scheduleId: string, locale?: UiLocale) {
    return schedulesApi.exportTaskTemplate(this.http, token, userId, scheduleId, locale);
  }

  importTaskTemplate(
    token: string,
    userId: string,
    template: schedulesApi.TaskTemplateDto,
    options: { linkedSurfaces?: schedulesApi.ScheduleLinkedSurfaceDto[]; unattendedAck: boolean },
    locale?: UiLocale,
  ) {
    return schedulesApi.importTaskTemplate(this.http, token, userId, template, options, locale);
  }

  /** 导入 .task-template.zip。旧 JSON 仍走 importTaskTemplate。 */
  importTaskTemplateZip(
    token: string,
    userId: string,
    bytes: ArrayBuffer,
    options: { unattendedAck: boolean },
    locale?: UiLocale,
  ) {
    return schedulesApi.importTaskTemplateZip(this.http, token, userId, bytes, options, locale);
  }
}
