import type { AddressInfo } from "node:net";
import type express from "express";
import { LogMailer } from "../src/mail.ts";

export async function listen(app: express.Express) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

/** A tiny browser: keeps cookies, does not follow redirects unless asked. */
export class Browser {
  cookie = "";
  /** `ip`: where this browser comes from, for the limits that count by address. */
  constructor(private base: () => string, private ip?: string) {}
  private headers(more: Record<string, string> = {}) {
    return { cookie: this.cookie, ...(this.ip ? { "x-forwarded-for": this.ip } : {}), ...more };
  }
  private keep(res: Response) {
    const jar = new Map(this.cookie.split("; ").filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)] as [string, string]));
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const [k, v] = [pair!.slice(0, eq), pair!.slice(eq + 1)];
      if (!v || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(k);
      else jar.set(k, v);
    }
    this.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    return res;
  }
  async get(path: string) {
    return this.keep(await fetch(path.startsWith("http") ? path : `${this.base()}${path}`, { redirect: "manual", headers: this.headers() }));
  }
  async post(path: string, form: Record<string, string>) {
    return this.keep(
      await fetch(`${this.base()}${path}`, {
        method: "POST",
        redirect: "manual",
        headers: this.headers({ "content-type": "application/x-www-form-urlencoded" }),
        body: new URLSearchParams(form),
      }),
    );
  }
  /** Follow redirects on this site; returns the last response and its path. */
  async follow(res: Response): Promise<{ res: Response; path: string }> {
    let path = "";
    for (let i = 0; i < 10 && res.status >= 300 && res.status < 400; i++) {
      path = res.headers.get("location")!;
      res = await this.get(path);
    }
    return { res, path };
  }
}

/** Sign in with the e-mail code, the way a person would. Returns where it lands. */
export async function signInWithCode(b: Browser, mailer: LogMailer, email: string, next = "/id") {
  const start = await b.post("/id/login/email", { email, next });
  if (start.status !== 303) return { status: start.status, text: await start.text(), path: "" };
  const flow = new URL(start.headers.get("location")!, "http://x").searchParams.get("f")!;
  const mail = mailer.sent.at(-1)!;
  const code = /(?:code de connexion : |sign-in code: )(\d{3}) (\d{3})/.exec(mail.text)!;
  const res = await b.post("/id/login/code", { flow, code: code[1]! + code[2]! });
  return { status: res.status, text: "", path: res.headers.get("location") ?? "" };
}

export const fakeBridge = () => {
  const admitted: string[] = [];
  return {
    admitted,
    enabledFor: () => true,
    admit: async (_ws: string, email: string) => void admitted.push(email),
    deactivate: async () => {},
    listMembers: async () => [],
  };
};

/** Connect an agent the way Claude does: register, sign in, consent with a name, get a token. */
export async function connectAgent(base: string, b: Browser, resource: string, name: string, clientName = "Claude"): Promise<string> {
  return (await connectAgentFull(base, b, resource, name, clientName)).access_token;
}

/** The whole connection: what the consent screen showed, and both tokens. `consent` adds fields to the consent form. */
export async function connectAgentFull(
  base: string,
  b: Browser,
  resource: string,
  name: string,
  clientName = "Claude",
  consent: Record<string, string> = {},
): Promise<{ access_token: string; refresh_token?: string; consentHtml: string; clientId: string }> {
  const { createHash, randomBytes } = await import("node:crypto");
  const redirect = "https://claude.example/callback";
  const reg = await fetch(`${base}/id/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
  });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirect, scope: "openid email profile mcp", code_challenge: challenge, code_challenge_method: "S256", resource, state: "s" });
  let res = await b.get(`/id/auth?${q}`);
  let consentPath = "";
  for (let i = 0; i < 6 && res.status >= 300 && res.status < 400; i++) {
    const loc = res.headers.get("location")!;
    if (loc.includes("/interaction/")) consentPath = new URL(loc, base).pathname;
    res = await b.get(loc);
  }
  const consentHtml = await res.text();
  res = await b.post(`${consentPath}/consent`, { decision: "allow", agent_name: name, ...consent });
  let loc = res.headers.get("location")!;
  for (let i = 0; i < 6 && !loc.startsWith(redirect); i++) {
    res = await b.get(loc);
    loc = res.headers.get("location")!;
  }
  const code = new URL(loc).searchParams.get("code")!;
  const tok = await fetch(`${base}/id/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource }),
  });
  const t = (await tok.json()) as { access_token: string; refresh_token?: string };
  return { ...t, consentHtml, clientId };
}
