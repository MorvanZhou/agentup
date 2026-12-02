/** 远程控制台 / presence：DesktopApi 切片。 */
import type { RuntimeHttp } from "../http";
import * as remoteApi from "../remote";
import type { RemoteClaimIssued, RemoteLocalConfig, RemotePresenceStatus } from "../remote";

export class RemoteClient {
  declare protected readonly http: RuntimeHttp;

  remoteLocalConfig(token: string, userId: string): Promise<RemoteLocalConfig> {
    return remoteApi.remoteLocalConfig(this.http, token, userId);
  }

  remotePresenceStatus(token: string, userId?: string): Promise<RemotePresenceStatus> {
    return remoteApi.remotePresenceStatus(this.http, token, userId);
  }

  remotePresenceStart(
    token: string,
    body: { displayName?: string; deviceId?: string; userId?: string } = {},
  ): Promise<RemotePresenceStatus> {
    return remoteApi.remotePresenceStart(this.http, token, body);
  }

  remotePresenceRestore(token: string, userId: string): Promise<RemotePresenceStatus> {
    return remoteApi.remotePresenceRestore(this.http, token, userId);
  }

  remotePresenceStop(token: string, userId?: string): Promise<RemotePresenceStatus> {
    return remoteApi.remotePresenceStop(this.http, token, userId);
  }

  remoteCreateClaim(token: string, deviceId?: string): Promise<RemoteClaimIssued> {
    return remoteApi.remoteCreateClaim(this.http, token, deviceId);
  }

  remoteSetAllow(
    token: string,
    allowRemote: boolean,
    opts: { deviceId?: string; userId?: string } = {},
  ): Promise<{ deviceId: string; allowRemote: boolean }> {
    return remoteApi.remoteSetAllow(this.http, token, allowRemote, opts);
  }

  remoteRevokeDevice(
    token: string,
    opts: { deviceId?: string; userId: string },
  ): Promise<{ ok: boolean; deviceId: string }> {
    return remoteApi.remoteRevokeDevice(this.http, token, opts);
  }
}
