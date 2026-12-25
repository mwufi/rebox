/**
 * Reading a graph as everyone else does. Kept for the browser tab only, so a new tab is always yourself.
 * On a public graph the token is left out. On a graph for members only the token opens the door and
 * the server leaves out every private layer (CONTRACTS §15).
 */
const KEY = 'rebox.see';

export function seeingAsEveryone(server: string): boolean {
  try {
    return window.sessionStorage.getItem(KEY) === server;
  } catch {
    return false;
  }
}

export function seeAsEveryone(server: string | null) {
  try {
    if (server === null) window.sessionStorage.removeItem(KEY);
    else window.sessionStorage.setItem(KEY, server);
  } catch {
    // Without storage the page simply stays as it is.
  }
}
