/** 会话列表状态（未读 / 预览 / 打开面）：DesktopApi 切片。 */
import type {
  OpenSurface,
  UserState,
} from "../../../model/runtime/runtime";
import * as stateApi from "../state";
import type { RuntimeHttp } from "../http";

export class StateClient {
  declare protected readonly http: RuntimeHttp;

  state(token: string, userId: string): Promise<UserState> {
    return stateApi.state(this.http, token, userId);
  }

  saveState(
    token: string,
    userId: string,
    unread: Record<string, number>,
    previews: Record<string, string>,
    lastActiveAt: Record<string, number>,
    openSurface: OpenSurface | null,
  ): Promise<UserState> {
    return stateApi.saveState(
      this.http,
      token,
      userId,
      unread,
      previews,
      lastActiveAt,
      openSurface,
    );
  }
}
