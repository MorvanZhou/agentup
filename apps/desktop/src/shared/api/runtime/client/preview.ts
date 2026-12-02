/** 预览配方：DesktopApi 切片。 */
import type { RuntimeHttp } from "../http";
import * as previewApi from "../preview";
import type { PreviewRecipeDto } from "../preview";

export class PreviewClient {
  declare protected readonly http: RuntimeHttp;

  listPreviewRecipes(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
  ): Promise<PreviewRecipeDto[]> {
    return previewApi.listPreviewRecipes(this.http, token, userId, agentId, personal);
  }

  startPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
    force?: boolean,
  ): Promise<previewApi.PreviewStartResultDto> {
    return previewApi.startPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
      force,
    );
  }

  stopPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
  ): Promise<PreviewRecipeDto> {
    return previewApi.stopPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
    );
  }

  pinPreviewRecipeHeader(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    pinned: boolean,
  ): Promise<PreviewRecipeDto> {
    return previewApi.pinPreviewRecipeHeader(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      pinned,
    );
  }

  dismissPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
  ): Promise<PreviewRecipeDto> {
    return previewApi.dismissPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
    );
  }
}
