export interface SwitchRoomParams<TProfile> {
  oldRoomCode: string | null;
  targetRoomCode?: string | null;
  profile: TProfile;
  enterNewRoom: () => Promise<string>;
  leaveOldRoom: (
    oldCode: string,
    profile: TProfile,
    newActiveCode: string
  ) => Promise<void>;
  setActiveRoomCode: (code: string | null) => void;
}

/**
 * Safely switches from an existing room to a new/joined room.
 * Never leaves or closes the old room until the destination room operation
 * succeeds, and always preserves the newly active room code in storage.
 */
export async function switchRoomSafely<TProfile>({
  oldRoomCode,
  targetRoomCode,
  profile,
  enterNewRoom,
  leaveOldRoom,
  setActiveRoomCode,
}: SwitchRoomParams<TProfile>): Promise<string> {
  const normalizedOld = oldRoomCode?.trim().toUpperCase() || null;
  const normalizedTarget = targetRoomCode?.trim().toUpperCase() || null;

  // Step 1: Enter the new room first; if this throws (invalid/full/closed/started/offline/timeout),
  // the existing room remains completely untouched.
  const newCode = (await enterNewRoom()).trim().toUpperCase();

  // Step 2: Only clean up the previous room after the new room is confirmed active,
  // and skip cleanup if we rejoined the same room code.
  if (
    normalizedOld &&
    normalizedOld !== newCode &&
    normalizedOld !== normalizedTarget
  ) {
    try {
      await leaveOldRoom(normalizedOld, profile, newCode);
    } catch {
      // Never block entering the new room if old room cleanup fails
    }
  }

  // Step 3: Always ensure active room storage points to the newly entered room.
  setActiveRoomCode(newCode);
  return newCode;
}
