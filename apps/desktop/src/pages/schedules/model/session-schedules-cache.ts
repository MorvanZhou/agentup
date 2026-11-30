import { ref, type Ref } from "vue";

import type { ScheduleDto } from "../../../shared/api/runtime/schedules";

type ScheduleListApi = {
  listSchedules?: (
    token: string,
    userId: string,
    filter?: { agentId?: string; groupId?: string },
  ) => Promise<ScheduleDto[]>;
};

type CacheBucket = {
  items: Ref<ScheduleDto[]>;
  loaded: Ref<boolean>;
  inflight: Promise<void> | null;
};

// 按「用户 + 会话作用域」共享定时任务列表快照，避免同一会话多张提议卡重复拉取，并保证确认后同屏实时同步
const buckets = new Map<string, CacheBucket>();

function bucketKey(
  userId: string,
  filter: { agentId?: string; groupId?: string },
): string {
  if (filter.groupId) return `${userId}::group::${filter.groupId}`;
  return `${userId}::agent::${filter.agentId || "personal-assistant"}`;
}

export function getSessionSchedulesBucket(
  userId: string,
  filter: { agentId?: string; groupId?: string },
): CacheBucket {
  const key = bucketKey(userId, filter);
  let found = buckets.get(key);
  if (!found) {
    found = {
      items: ref<ScheduleDto[]>([]),
      loaded: ref(false),
      inflight: null,
    };
    buckets.set(key, found);
  }
  return found;
}

export async function refreshSessionSchedulesBucket(
  api: ScheduleListApi,
  token: string,
  userId: string,
  filter: { agentId?: string; groupId?: string },
  options?: { force?: boolean },
): Promise<void> {
  const bucket = getSessionSchedulesBucket(userId, filter);
  if (typeof api.listSchedules !== "function") {
    bucket.loaded.value = true;
    return;
  }
  if (!options?.force && bucket.inflight) {
    return bucket.inflight;
  }
  let job: Promise<void> | null = null;
  job = (async () => {
    try {
      const list = await api.listSchedules!(token, userId, filter);
      bucket.items.value = list;
      bucket.loaded.value = true;
    } catch {
      bucket.loaded.value = true;
    } finally {
      if (bucket.inflight === job) {
        bucket.inflight = null;
      }
    }
  })();
  bucket.inflight = job;
  return job;
}

export function resetSessionSchedulesBucketsForTest(): void {
  buckets.clear();
}
