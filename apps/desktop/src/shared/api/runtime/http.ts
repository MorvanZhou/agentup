import type { PackageIssue } from "../../model/runtime/runtime";

import { DesktopApiError } from "./error";

export class RuntimeHttp {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly baseUrl = "/runtime",
    fetchImpl: typeof fetch = fetch,
  ) {
    this.fetchImpl = fetchImpl.bind(globalThis);
  }

  async request(
    path: string,
    token?: string,
    body?: Record<string, unknown>,
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: method ?? (body ? "POST" : "GET"),
        headers: {
          ...(body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new DesktopApiError("本机 runtime 没有启动");
    }
    const payload = (await response.json()) as unknown;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new DesktopApiError("响应不是 JSON");
    }
    const record = payload as Record<string, unknown>;
    if (!response.ok) {
      throw new DesktopApiError(
        typeof record.error === "string" ? record.error : "请求失败",
        response.status,
        readDetails(record.details),
      );
    }
    return record;
  }

  /** 下载二进制响应（任务包 zip）。失败时仍尝试读 JSON 错误说明。 */
  async requestBinary(
    path: string,
    token?: string,
  ): Promise<{ body: ArrayBuffer; headers: Headers }> {
    const response = await this.fetchChecked(path, token);
    if (!response.ok) {
      throw await errorFromResponse(response);
    }
    return { body: await response.arrayBuffer(), headers: response.headers };
  }

  /** 上传 zip，响应仍是 JSON。 */
  async postBytes(
    path: string,
    token: string | undefined,
    bytes: ArrayBuffer,
    contentType: string,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchChecked(path, token, {
      method: "POST",
      headers: { "content-type": contentType },
      body: bytes,
    });
    const payload = (await response.json()) as unknown;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new DesktopApiError("响应不是 JSON");
    }
    const record = payload as Record<string, unknown>;
    if (!response.ok) {
      throw new DesktopApiError(
        typeof record.error === "string" ? record.error : "请求失败",
        response.status,
        readDetails(record.details),
      );
    }
    return record;
  }

  private async fetchChecked(
    path: string,
    token?: string,
    init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {},
  ): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          ...(init.headers ?? {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: init.body,
      });
    } catch {
      throw new DesktopApiError("本机 runtime 没有启动");
    }
  }
}

async function errorFromResponse(response: Response): Promise<DesktopApiError> {
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    return new DesktopApiError(
      typeof payload.error === "string" ? payload.error : "请求失败",
      response.status,
      readDetails(payload.details),
    );
  } catch {
    return new DesktopApiError("请求失败", response.status);
  }
}

function readDetails(value: unknown): PackageIssue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (
      typeof item === "object" &&
      item !== null &&
      !Array.isArray(item) &&
      typeof (item as Record<string, unknown>).path === "string" &&
      typeof (item as Record<string, unknown>).message === "string"
    ) {
      const record = item as Record<string, string>;
      return [{ path: record.path, message: record.message }];
    }
    return [];
  });
}
