import { inject, type InjectionKey } from "vue";

import type { InteractionSpaces } from "../../composables/useInteractionSpaces";

export const interactionSpacesKey: InjectionKey<InteractionSpaces> =
  Symbol("interactionSpaces");

export function injectInteractionSpaces(): InteractionSpaces | null {
  return inject(interactionSpacesKey, null);
}
