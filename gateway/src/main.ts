import { createGateway, orgResolver } from "./app.ts";
import { Store } from "./store.ts";

// Settings (all from the environment):
//   GATEWAY_PUBLIC_URL     the door's address, e.g. https://mcp.dadapage.com
//   GATEWAY_KEY            32 random bytes in base64 (openssl rand -base64 32): encrypts the tokens kept here
//   GATEWAY_ORG_DOMAIN     organisations live at <name>.<domain> (default dadapage.com)
//   GATEWAY_EXTRA_ORIGINS  other Dada Page addresses served too, comma-separated (optional)
//   GATEWAY_SIGNUP_URL     where to create an organisation (default https://app.dadapage.com)
//   GATEWAY_DATA           the database file (default /data/gateway.db)
//   GATEWAY_OPENAI_CHALLENGE  the domain check token from OpenAI's dashboard (optional)
//   PORT                   default 4100
const env = process.env;
const publicUrl = env.GATEWAY_PUBLIC_URL?.trim();
const key = Buffer.from(env.GATEWAY_KEY?.trim() ?? "", "base64");
if (!publicUrl?.startsWith("https://")) throw new Error("Set GATEWAY_PUBLIC_URL to the door's https address.");
if (key.length !== 32) throw new Error("Set GATEWAY_KEY to 32 random bytes in base64 (openssl rand -base64 32).");

const store = new Store(env.GATEWAY_DATA?.trim() || "/data/gateway.db", key);
const extra = (env.GATEWAY_EXTRA_ORIGINS ?? "").split(",").map((s) => s.trim()).filter((s) => s.startsWith("https://"));
const app = createGateway(store, {
  publicUrl,
  resolveOrg: orgResolver(env.GATEWAY_ORG_DOMAIN?.trim() || "dadapage.com", extra),
  signupUrl: env.GATEWAY_SIGNUP_URL?.trim() || "https://app.dadapage.com",
  openaiChallenge: env.GATEWAY_OPENAI_CHALLENGE?.trim() || undefined,
});
setInterval(() => store.sweep(), 60 * 60_000).unref();
const port = Number(env.PORT ?? 4100);
app.listen(port, () => console.log(`Dada Page front door on :${port} (${publicUrl})`));
