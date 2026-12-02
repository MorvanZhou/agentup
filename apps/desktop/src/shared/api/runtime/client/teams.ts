/** 团队：DesktopApi 切片。 */
import type { TeamCard } from "../../../model/runtime/runtime";
import * as teamsApi from "../teams";
import type { RuntimeHttp } from "../http";

export class TeamsClient {
  declare protected readonly http: RuntimeHttp;

  publicTeams(options?: { userId?: string; q?: string }): Promise<TeamCard[]> {
    return teamsApi.publicTeams(this.http, options);
  }

  teams(
    token: string,
    options?: { userId?: string; q?: string; recruited?: boolean },
  ): Promise<TeamCard[]> {
    return teamsApi.teams(this.http, token, options);
  }

  ownedTeams(token: string, options?: { userId?: string; q?: string }): Promise<TeamCard[]> {
    return teamsApi.ownedTeams(this.http, token, options);
  }

  getTeam(token: string, teamId: string, options?: { userId?: string }): Promise<TeamCard> {
    return teamsApi.getTeam(this.http, token, teamId, options);
  }

  createTeam(
    token: string,
    input: teamsApi.TeamUpsertInput,
    options?: { userId?: string },
  ): Promise<TeamCard> {
    return teamsApi.createTeam(this.http, token, input, options);
  }

  updateTeam(
    token: string,
    teamId: string,
    input: teamsApi.TeamUpsertInput,
    options?: { userId?: string },
  ): Promise<TeamCard> {
    return teamsApi.updateTeam(this.http, token, teamId, input, options);
  }

  deleteTeam(token: string, teamId: string): Promise<void> {
    return teamsApi.deleteTeam(this.http, token, teamId);
  }

  recruitTeam(token: string, userId: string, teamId: string): Promise<teamsApi.TeamRecruitResult> {
    return teamsApi.recruitTeam(this.http, token, userId, teamId);
  }
}
