import { runtimeBaseUrl } from "../base-url";
import { RuntimeHttp } from "../http";

/** DesktopApi 构造与共享 http；领域方法由各切片 mixin。 */
export class DesktopApiBase {
  protected readonly http: RuntimeHttp;

  constructor(baseUrl = runtimeBaseUrl(), fetchImpl: typeof fetch = fetch) {
    this.http = new RuntimeHttp(baseUrl, fetchImpl);
  }
}
