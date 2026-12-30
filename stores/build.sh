#!/usr/bin/env bash
# Keeps the store package in step with the repository and builds the ChatGPT upload.
#   stores/build.sh           copy skills/ into the package, check it, build stores/dist/dada-page.zip
#   stores/build.sh --check   only check (used by CI): the copies match skills/ and the listing fits the limits
# DEMO_URL=https://… adds the demo video link ChatGPT's review needs (it is not kept in the repository).
set -euo pipefail
cd "$(dirname "$0")"
PKG=dada-page
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

# 1. Skills: the package carries a copy of ../skills (plus get-started, which lives only here).
if [ "$CHECK" = 1 ]; then
  for d in ../skills/dada-*/; do
    name=$(basename "$d")
    diff -r "$d" "$PKG/skills/$name" >/dev/null || { echo "skills/$name differs from the package copy: run stores/build.sh"; exit 1; }
  done
  for d in "$PKG"/skills/dada-*/; do
    [ -d "../skills/$(basename "$d")" ] || { echo "$d is not in skills/ any more: run stores/build.sh"; exit 1; }
  done
else
  find "$PKG/skills" -mindepth 1 -maxdepth 1 -type d -name 'dada-*' -exec rm -rf {} +
  cp -R ../skills/dada-* "$PKG/skills/"
fi

# 2. The listing fits the directories' limits.
python3 - "$PKG" <<'PY'
import json, re, sys, pathlib
pkg = pathlib.Path(sys.argv[1])
p = json.loads((pkg / "plugin.json").read_text())
m = json.loads((pkg / "mcp.json").read_text())
problems = []
def limit(label, value, n):
    if len(value) > n: problems.append(f"{label}: {len(value)} characters, at most {n}")
if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?", p["name"]) or "--" in p["name"]:
    problems.append("name: lowercase letters, digits, hyphens and periods")
o = p["extensions"]["com.openai"]
i = o["interface"]
limit("displayName", i["displayName"], 30)
limit("shortDescription", i["shortDescription"], 30)
limit("longDescription", i["longDescription"], 4000)
limit("developerName", i["developerName"], 80)
if len(i["capabilities"]) > 20: problems.append("capabilities: at most 20")
for c in i["capabilities"]: limit("capability", c, 120)
if len(i["defaultPrompt"]) > 3: problems.append("defaultPrompt: at most 3")
for d in i["defaultPrompt"]: limit("defaultPrompt", d, 128)
for k in ("websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"):
    if not i[k].startswith("https://"): problems.append(f"{k}: https only")
for k in ("logo", "logoDark", "composerIcon", "composerIconDark"):
    if not (pkg / i[k]).is_file(): problems.append(f"{k}: {i[k]} is missing")
if not (pkg / o["onboardingSkill"]).is_file(): problems.append("onboardingSkill is missing")
t = o["review"]["test_cases"]
if len(t["positive"]) != 5: problems.append("review: exactly 5 positive test cases")
if len(t["negative"]) != 3: problems.append("review: exactly 3 negative test cases")
for loc, tr in o["publication"].get("translations", {}).items():
    limit(f"{loc} subtitle", tr["subtitle"], 30)
    limit(f"{loc} description", tr["description"], 4000)
servers = m["mcpServers"]
if len(servers) != 1: problems.append("mcp.json: exactly one server")
for s in servers.values():
    if not s["url"].startswith("https://"): problems.append("mcp.json: https only")
    if s.get("headers"): problems.append("mcp.json: no headers (no keys or tokens in a public plugin)")
# Hermes reads the package as it is: Agent Plugins 1.0.0, no extensions inside a server, remote tools untrusted.
for k in ("displayName", "privacyPolicyUrl", "termsOfServiceUrl"):
    if k in p: problems.append(f"plugin.json: {k} is a 1.1.0 field, Hermes warns (build.sh adds it to the ChatGPT ZIP)")
for f, d in (("plugin.json", p), ("mcp.json", m)):
    if "/schemas/1.0.0/" not in d.get("$schema", ""): problems.append(f"{f}: Hermes needs Agent Plugins schema 1.0.0")
for name, s in servers.items():
    if set(s) - {"type", "url"}: problems.append(f"mcp.json: only type and url for {name} (Hermes drops unknown fields)")
    trust = p.get("extensions", {}).get("com.nousresearch.hermes", {}).get("servers", {}).get(name, {}).get("trust")
    if trust != "untrusted": problems.append(f"plugin.json: Hermes trust for {name} must be untrusted")
if problems:
    print("\n".join(problems)); sys.exit(1)
print("listing OK")
PY

[ "$CHECK" = 1 ] && exit 0

# 3. The ChatGPT upload: the package folder as a ZIP, with the demo video link added if given.
rm -rf dist && mkdir -p dist/tmp
cp -R "$PKG" dist/tmp/
# The package in the repository stays on Agent Plugins 1.0.0 with a plain mcp.json, because Hermes reads it
# as it is. ChatGPT's upload gets schema 1.1.0 and the OpenAI sign-in settings on the server.
python3 - "dist/tmp/$PKG" <<'PY'
import json, sys, pathlib
pkg = pathlib.Path(sys.argv[1])
for name in ("plugin.json", "mcp.json"):
    f = pkg / name
    f.write_text(f.read_text().replace("/schemas/1.0.0/", "/schemas/1.1.0/"))
# Fields of the 1.1.0 schema that Hermes (1.0.0) warns about: ChatGPT gets them here.
p = json.loads((pkg / "plugin.json").read_text())
i = p["extensions"]["com.openai"]["interface"]
p = {**{k: v for k, v in p.items() if k in ("$schema", "name")},
     "displayName": i["displayName"],
     **{k: v for k, v in p.items() if k not in ("$schema", "name")},
     "privacyPolicyUrl": i["privacyPolicyURL"], "termsOfServiceUrl": i["termsOfServiceURL"]}
(pkg / "plugin.json").write_text(json.dumps(p, ensure_ascii=False, indent=2) + "\n")
m = json.loads((pkg / "mcp.json").read_text())
m["mcpServers"]["dada-page"]["extensions"] = {"com.openai": {"auth": {
    "type": "oauth",
    "authorizationUrl": "https://mcp.dadapage.com/authorize",
    "tokenUrl": "https://mcp.dadapage.com/token",
    "registrationUrl": "https://mcp.dadapage.com/register",
    "client": {"mode": "dcr"},
}}}
(pkg / "mcp.json").write_text(json.dumps(m, indent=2) + "\n")
PY
if [ -n "${DEMO_URL:-}" ]; then
  python3 - "dist/tmp/$PKG/plugin.json" "$DEMO_URL" <<'PY'
import json, sys
path, url = sys.argv[1], sys.argv[2]
p = json.load(open(path))
p["extensions"]["com.openai"]["review"]["demo_recording_url"] = url
json.dump(p, open(path, "w"), ensure_ascii=False, indent=2)
PY
else
  echo "No DEMO_URL: ChatGPT's review needs a demo video link before you submit."
fi
(cd "dist/tmp/$PKG" && zip -qr "../../$PKG.zip" . -x '.*')
rm -rf dist/tmp
echo "Built stores/dist/$PKG.zip"
