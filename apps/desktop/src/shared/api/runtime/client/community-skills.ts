/** 社区技能市场：DesktopApi 切片。 */
import type {
  CommunitySkillHit,
  CommunitySkillSort,
  CommunitySkillSource,
} from "../../../model/runtime/runtime";
import * as communitySkillsApi from "../community-skills";
import type { RuntimeHttp } from "../http";

export class CommunitySkillsClient {
  declare protected readonly http: RuntimeHttp;

  searchCommunitySkills(
    token: string,
    source: CommunitySkillSource,
    query: string,
    options?: { limit?: number; sort?: CommunitySkillSort },
  ): Promise<CommunitySkillHit[]> {
    return communitySkillsApi.searchCommunitySkills(this.http, token, source, query, options);
  }

  fetchCommunitySkill(
    token: string,
    input: {
      source: CommunitySkillSource;
      slug: string;
      owner?: string;
      version?: string;
    },
  ): Promise<{ path: string; name: string }> {
    return communitySkillsApi.fetchCommunitySkill(this.http, token, input);
  }
}
