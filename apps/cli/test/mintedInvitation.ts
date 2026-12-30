import type { validateInvite } from "../src/commands/invite";

type InviteReady = Awaited<ReturnType<typeof validateInvite>>;

/** The invitation `ready` holds, or an online one minted now. */
export async function mintedInvitation(
  ready: InviteReady,
): Promise<{ invitation: string; expires: string }> {
  return ready.mode === "online" ? ready.mintInvitation() : ready;
}
