/** 桌面 pulse 快照：DesktopApi 切片。 */
import * as pulseApi from "../pulse";
import type { RuntimeHttp } from "../http";

export class PulseClient {
  declare protected readonly http: RuntimeHttp;

  desktopPulse(token: string, userId: string): Promise<pulseApi.DesktopPulseSnapshot> {
    return pulseApi.desktopPulse(this.http, token, userId);
  }
}
