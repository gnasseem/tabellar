// Accepting an invitation on the user's yes, so a tap in Telegram is all it
// takes. GitHub's through its API (a repository or an organisation), with the
// token kept as `github-token`, else the one of the GitHub CLI where it is
// signed in on this machine. Anything else, or GitHub without a token, opens
// in the browser, where the user is signed in.

import { execFile } from "node:child_process";
import { secrets } from "./config.ts";

function cliToken(): Promise<string> {
  return new Promise((done) => execFile("gh", ["auth", "token"], { timeout: 5_000 }, (e, out) => done(e ? "" : String(out).trim())));
}

async function github(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
}

// What was done, or why not: then the link is the way.
export async function acceptInvite(url: string): Promise<{ done: boolean; said: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { done: false, said: "That link could not be read." };
  }
  if (u.hostname !== "github.com") return { done: false, said: "Open it to accept." };
  const org = u.pathname.match(/^\/orgs\/([\w.-]+)\/invitation/)?.[1];
  const repo = u.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/invitations/);
  if (!org && !repo) return { done: false, said: "Open it on GitHub to accept." };
  const token = secrets.get("github-token") || (await cliToken());
  if (!token) return { done: false, said: "No GitHub sign-in here. Open it on GitHub to accept." };
  try {
    if (org) {
      const r = await github(token, "PATCH", `/user/memberships/orgs/${org}`, { state: "active" });
      if (r.ok) return { done: true, said: `You joined ${org} on GitHub` };
      return { done: false, said: r.status === 404 ? "GitHub has no open invitation to that organisation." : `GitHub said no (${r.status}). Open it on GitHub.` };
    }
    const full = `${repo![1]}/${repo![2]}`.toLowerCase();
    const list = await github(token, "GET", "/user/repository_invitations?per_page=100");
    if (!list.ok) return { done: false, said: `GitHub said no (${list.status}). Open it on GitHub.` };
    const found = ((await list.json()) as { id: number; repository?: { full_name?: string } }[]).find((i) => String(i.repository?.full_name ?? "").toLowerCase() === full);
    if (!found) return { done: false, said: "That invitation is no longer open: accepted, declined or expired." };
    const r = await github(token, "PATCH", `/user/repository_invitations/${found.id}`);
    return r.ok ? { done: true, said: `You can now work on ${repo![1]}/${repo![2]}` } : { done: false, said: `GitHub said no (${r.status}). Open it on GitHub.` };
  } catch (e) {
    return { done: false, said: `GitHub could not be reached: ${(e as Error).message}` };
  }
}
