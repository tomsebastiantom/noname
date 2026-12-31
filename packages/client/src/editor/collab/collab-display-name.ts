import { sessionDisplayName, sessionUserEmail } from "../../auth/session";
import { COLLAB_HUMAN_FALLBACK } from "./collab-peer-display";

/** Human label for layout/rich-text collab presence (never raw Zitadel sub, never a token). */
export function collabHumanDisplayName(): string {
  // Identity comes from the last `/session` answer — the browser holds no access token to decode.
  const displayName = sessionDisplayName();
  if (displayName) return displayName;

  const email = sessionUserEmail();
  if (email) {
    const local = email.split("@")[0]?.trim();
    return local || email;
  }

  return COLLAB_HUMAN_FALLBACK;
}
