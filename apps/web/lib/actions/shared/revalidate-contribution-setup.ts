import { revalidatePath } from "next/cache";
import { ROUTES } from "@/lib/routes";

/** Settings and both owner-attention views read the same setup state. */
export function revalidateContributionSetup() {
  revalidatePath(ROUTES.adminPlatformDevelopment);
  revalidatePath(ROUTES.workspace);
  revalidatePath(`${ROUTES.workspace}/inbox`);
}
