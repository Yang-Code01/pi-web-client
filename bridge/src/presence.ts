/**
 * D91: a page is `present` when it is visible and its window has focus; every page reports that over
 * its socket whenever it changes. Presence is not per session and not the same thing as a
 * subscription: the person is in front of *some* page, and that is what decides whether an approval
 * is still worth waiting for (#82) or whether a push would be talking to somebody who is already
 * looking at the screen.
 *
 * The timestamp is the part the sockets cannot give: `present === true` is a flag, so this module
 * keeps the clock that says how long nobody has been in front.
 *
 * #1117: alongside the original `present` set (unchanged semantics for push / approval expiry), also
 * track the subset that is on this machine (not a public tunnel connection) for auto-open.
 */
type ClientRef = object;
const present = new Set<ClientRef>();
const localPresent = new Set<ClientRef>();
const presentAt = new Map<ClientRef, number>();
/** The moment the last page in front went away; the bridge's own start if none ever was. */
let absentSince = Date.now();

/** One page's own answer to "are you visible and focused". `isLocal` is false for public tunnel pages. */
export function reportPresence(client: ClientRef, active: boolean, isLocal = true): void {
  const wasPresent = present.has(client);
  if (active) {
    // 只在 not-present → present 跳变时记录时刻，与原 absentSince 跳变语义保持一致
    present.add(client);
    if (!wasPresent) presentAt.set(client, Date.now());
    if (isLocal) localPresent.add(client);
    else localPresent.delete(client);
    return;
  }
  present.delete(client);
  localPresent.delete(client);
  presentAt.delete(client);
  // 与原实现一致：只有原本在 present 集合里的客户端离场、导致集合清空时才更新 absentSince
  if (wasPresent && present.size === 0) absentSince = Date.now();
}

/** The page's socket closed: whatever it last reported stops counting. */
export function dropClient(client: ClientRef): void {
  localPresent.delete(client);
  presentAt.delete(client);
  if (!present.delete(client)) return;
  if (present.size === 0) absentSince = Date.now();
}

export function anyPresent(): boolean {
  return present.size > 0;
}

/** A local (non-tunnel) page is visible and focused. */
export function anyLocalPresent(): boolean {
  return localPresent.size > 0;
}

/** Epoch ms when this client transitioned from not-present to present; 0 when not present. */
export function lastPresentAt(client: ClientRef): number {
  return presentAt.get(client) ?? 0;
}

/** How long nobody has had a page in front; 0 while somebody does. */
export function absentFor(): number {
  return present.size > 0 ? 0 : Date.now() - absentSince;
}
