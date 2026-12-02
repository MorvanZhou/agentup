/** 登录 / 账号：DesktopApi 切片。 */
import type { Session } from "../../../model/runtime/runtime";
import * as authApi from "../auth";
import type { RuntimeHttp } from "../http";

export class AuthClient {
  declare protected readonly http: RuntimeHttp;

  /** 测例用；产品登录走浏览器 + oauthExchange。 */
  login(email: string, password: string): Promise<Session> {
    return authApi.login(this.http, email, password);
  }

  oauthExchange(code: string): Promise<Session> {
    return authApi.oauthExchange(this.http, code);
  }

  desktopHandoff(token: string): Promise<string> {
    return authApi.desktopHandoff(this.http, token);
  }

  fetchMe(token: string): Promise<Session> {
    return authApi.fetchMe(this.http, token);
  }

  accountAvatar(userId: string): Promise<string | undefined> {
    return authApi.accountAvatar(this.http, userId);
  }

  updateProfile(
    token: string,
    nickname: string,
    options: { avatarBase64?: string } = {},
  ): Promise<Session> {
    return authApi.updateProfile(this.http, token, nickname, options);
  }

  migrateGuestUser(token: string, fromUserId: string, toUserId: string): Promise<void> {
    return authApi.migrateGuestUser(this.http, token, fromUserId, toUserId);
  }
}
