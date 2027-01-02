/** Whether the account was deleted a moment ago, for the sign-in screen to confirm. Gone when the app restarts. */
let deleted = false;

export const noteDeleted = (now: boolean): void => {
  deleted = now;
};
export const wasDeleted = (): boolean => deleted;
