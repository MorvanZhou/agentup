import type { GroupTurns } from "../../../session/group/index.js";
import type { ApprovalBroker } from "../../../session/hitl/approval/index.js";
import type { ShellHangBroker } from "../../../session/hitl/shell-hang/index.js";
import type { AskUserBroker } from "../../../session/tools/index.js";
import type { VisitChats } from "../../../session/turn/index.js";
import type { DevicePresence } from "../device-presence.js";

export type RemoteConsoleRelayDeps = {
  userDataRoot: string;
  userId: string;
  chats: VisitChats;
  askUser: AskUserBroker;
  approvals: ApprovalBroker;
  shellHang: ShellHangBroker;
  presence: DevicePresence;
  /** 群列表 / 历史 / 发消息 / 停止；缺省则 list 不含群 */
  groupTurns?: GroupTurns;
  /** 群开口前绑账号，与 Desktop POST /groups/:id/messages 对齐 */
  bindAuth?: (userId: string, token: string) => void;
};

export type RpcFrame = {
  type: "rpc";
  id: string;
  method: string;
  params?: Record<string, unknown>;
};
