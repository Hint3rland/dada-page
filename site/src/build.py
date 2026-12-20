"""Construit le site Dada Page : accueil, une page par format, documentation, textes pour agents."""
import re, json, html, os, markdown
from formats import FORMATS

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
OUT = os.path.join(HERE, '..') + '/'
# Langue : le site français est construit d'abord, puis la même chose en anglais dans site/en/.
LANG = os.environ.get('DADA_LANG', 'fr')
EN = {}
if LANG == 'en':
    OUT = os.path.join(HERE, '..', 'en') + '/'
    from en.strings import EN


def T(s):
    """Le texte dans la langue du site."""
    return EN.get(s, s) if LANG == 'en' else s
final = open('final.svg').read()
logo = '<svg viewBox="0 0 240 240" aria-hidden="true"><rect width="240" height="240" rx="54" fill="#17132B"/><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z"/><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z"/></g></svg>'
favicon = 'data:image/svg+xml,' + logo.replace('aria-hidden="true"', 'xmlns="http://www.w3.org/2000/svg"').replace('#', '%23').replace('"', "'")
SITE = 'https://dadapage.com/'
# Le prix de l'offre hébergée ne vit pas dans le dépôt : il vient de l'environnement au moment de construire.
# Tant que DADA_PUBLIC n'est pas « 1 », les moteurs de recherche n'indexent pas le site.
ROBOTS = '' if os.environ.get('DADA_PUBLIC') == '1' else '<meta name="robots" content="noindex,nofollow">'
PRIX_HEB = os.environ.get('DADA_PRIX_HEB', '')   # prix par personne et par mois, payé tous les 6 mois
PRIX_1M = os.environ.get('DADA_PRIX_1M', '')     # prix au mois, sans engagement
if LANG == 'en':  # « 7,45 $ » s'écrit « $7.45 » en anglais
    PRIX_HEB, PRIX_1M = (re.sub(r'^(\d+),(\d+)\s*\$$', r'$\1.\2', x.strip()) for x in (PRIX_HEB, PRIX_1M))
_of = T(os.environ.get('DADA_OFFRE', ''))
OFFRE = f'<span class="offre">{_of}</span>' if _of else ''
_note = T(os.environ.get('DADA_PRIX_NOTE', ''))
if PRIX_HEB and PRIX_1M:
    PRIX_COURT = f'<div class="prp"><b>{PRIX_HEB}</b><span>par personne<br>et par mois</span></div><p class="prs">' + (f'Or {PRIX_1M} monthly, no commitment.' if LANG == 'en' else f'Ou {PRIX_1M} au mois, sans engagement.') + '</p>'
    PRIX_BLOC = ('<div class="prt" role="group" aria-label="Paiement"><button type="button" class="on" data-p="6">Tous les 6 mois</button><button type="button" data-p="1">Au mois</button></div>'
                 f'<div class="prp"><b data-6="{PRIX_HEB}" data-1="{PRIX_1M}">{PRIX_HEB}</b><span>par personne<br>et par mois</span></div>'
                 f'<p class="prs" data-6="Payé tous les 6 mois." data-1="Sans engagement.">Payé tous les 6 mois.</p>'
                 + (f'<p class="prn">{_note}</p>' if _note else ''))
else:
    PRIX_COURT = '<div class="prp"><b>Bientôt</b><span>abonnement<br>par personne</span></div><p class="prs">Ouverture prochaine.</p>'
    PRIX_BLOC = '<div class="prp"><b>Bientôt</b><span>abonnement<br>par personne</span></div><p class="prs">Ouverture prochaine.</p>'

CSS = '\n'.join('<style>\n%s\n</style>' % open(f).read() for f in ['style0.css', 'style1.css', 'motion.css', 'extra.css'])
MOTION = open('motion.js').read()
HEADER = open('header.html').read()
FOOTER = open('footer.html').read()
COPYJS = open('copy.js').read()

# Les vraies icônes des formats, reprises de l'interface (web/patches 0011 et 0103).
_IP = {
 'web': '<path d="M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z"/><path d="M 9 2.125 A 3.25 6.875 0 0 1 9 15.875 A 3.25 6.875 0 0 1 9 2.125"/><path d="M 2.125 9 H 15.875"/>',
 'deck': '<path d="M 4.375 5.875 H 11.625 A 2 2 0 0 1 13.625 7.875 V 13.625 A 2 2 0 0 1 11.625 15.625 H 4.375 A 2 2 0 0 1 2.375 13.625 V 7.875 A 2 2 0 0 1 4.375 5.875 Z"/><path d="M 5.375 5.875 V 3.875 A 1.5 1.5 0 0 1 6.875 2.375 H 14.125 A 1.5 1.5 0 0 1 15.625 3.875 V 11.125 A 1.5 1.5 0 0 1 14.125 12.625 H 13.625"/>',
 'doc': '<path d="M 5.625 2.375 L 12.375 2.375 A 2.25 2.25 0 0 1 14.625 4.625 L 14.625 13.375 A 2.25 2.25 0 0 1 12.375 15.625 L 5.625 15.625 A 2.25 2.25 0 0 1 3.375 13.375 L 3.375 4.625 A 2.25 2.25 0 0 1 5.625 2.375 Z"/><path d="M 6.375 6.25 H 11.625"/><path d="M 6.375 9 H 11.625"/><path d="M 6.375 11.75 H 9.625"/>',
 'canvas': '<path d="M 3.625 2.375 H 7.625 A 1.25 1.25 0 0 1 8.875 3.625 V 7.625 A 1.25 1.25 0 0 1 7.625 8.875 H 3.625 A 1.25 1.25 0 0 1 2.375 7.625 V 3.625 A 1.25 1.25 0 0 1 3.625 2.375 Z"/><path d="M 10.125 12.875 A 2.75 2.75 0 1 0 15.625 12.875 A 2.75 2.75 0 1 0 10.125 12.875 Z"/><path d="M 8.875 5.625 H 10.875 A 2 2 0 0 1 12.875 7.625 V 10.125"/>',
 'sheet': '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 6.875 H 15.625"/><path d="M 6.625 6.875 V 14.625"/><path d="M 2.375 10.75 H 15.625"/>',
}
def icon(k):
    return '<svg class="ico" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">%s</svg>' % _IP[k]
def real_icons(doc):
    """Remplace les pastilles à lettre par les vraies icônes, et {{IC_x}} par une icône."""
    doc = re.sub(r'(<span class="bico" style="background:var\(--(web|deck|doc|canvas|sheet)\)">)[A-Z](</span>)', lambda m: m.group(1) + icon(m.group(2)) + m.group(3), doc)
    doc = re.sub(r'class="bico" style="background:(var\(--[a-z]+\))"', r'class="bico" style="color:\1"', doc)
    return re.sub(r'\{\{IC_(web|deck|doc|canvas|sheet)\}\}', lambda m: icon(m.group(1)), doc)


def _tr_text(m):
    raw = m.group(1)
    s = html.unescape(raw.strip())
    if not s:
        return m.group(0)
    if s in EN:
        out = EN[s]
    elif s.startswith('« ') and s.endswith(' »') and s[2:-2] in EN:
        out = '“' + EN[s[2:-2]] + '”'
    else:
        return m.group(0)
    lead = raw[:len(raw) - len(raw.lstrip())]
    tail = raw[len(raw.rstrip()):]
    return '>' + lead + html.escape(out, quote=False) + tail + '<'


def _tr_attr(m):
    s = html.unescape(m.group(2))
    return m.group(1) + '="' + html.escape(EN.get(s, s)) + '"' if s in EN else m.group(0)


def _tr_json(o):
    if isinstance(o, dict):
        return {k: _tr_json(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_tr_json(v) for v in o]
    if isinstance(o, str):
        return EN.get(o, o)
    return o


def localize(doc, path):
    """Pages anglaises : traduit les textes et attributs, garde les liens dans en/, pointe les images vers ../.
    Pages françaises : ajoute seulement le lien vers la version anglaise."""
    depth = path.count('/')
    if LANG != 'en':
        alt = '../' * depth + 'en/' + path
        sw = f'<a class="langsw" href="{alt}" hreflang="en" lang="en">EN</a>'
        doc = doc.replace('{{LANGSW}}', sw)
        return doc.replace('<link rel="canonical"', f'<link rel="alternate" hreflang="en" href="{SITE}en/{path.replace("index.html", "")}">\n<link rel="canonical"', 1)
    alt = '../' * (depth + 1) + path
    doc = doc.replace('{{LANGSW}}', f'<a class="langsw" href="{alt}" hreflang="fr" lang="fr">FR</a>')
    head, sep, rest = doc.partition('</head>')
    chunks = re.split(r'(?s)(<script\b.*?</script>|<style\b.*?</style>|<code\b.*?</code>|<pre\b.*?</pre>)', rest)
    rest = ''.join(c if i % 2 else re.sub(r'>([^<>]+)<', _tr_text, '>' + c + '<')[1:-1] for i, c in enumerate(chunks))
    doc = head + sep + rest
    doc = re.sub(r'<title>(.*?)</title>', lambda m: '<title>' + html.escape(EN.get(html.unescape(m.group(1)), html.unescape(m.group(1))), quote=False) + '</title>', doc, count=1)
    doc = re.sub(r'\b(alt|title|aria-label|placeholder|content|data-t|data-p|data-6|data-1|data-copy)="([^"]*)"', _tr_attr, doc)
    doc = re.sub(r'\b(src|href)="((?:\.\./)*)(img/|llms\.txt)', lambda m: f'{m.group(1)}="../{m.group(2)}{m.group(3)}', doc)
    doc = doc.replace('<html lang="fr">', '<html lang="en">', 1)
    doc = doc.replace('<link rel="canonical" href="' + SITE, '<link rel="alternate" hreflang="fr" href="' + SITE + path.replace('index.html', '') + '">\n<link rel="canonical" href="' + SITE + 'en/', 1)
    doc = doc.replace('<meta property="og:site_name"', '<meta property="og:locale" content="en_US">\n<meta property="og:site_name"', 1)
    return doc


def clean_url(path):
    """Adresse publique d'une page : sans « .html » ni « index.html », comme les sert Cloudflare Pages."""
    return re.sub(r'(^|/)index\.html$', r'\1', path).removesuffix('.html')


PAGES = []  # pages à mettre dans sitemap.xml (adresse française)


def _clean_href(m):
    href = m.group(2)
    if re.match(r'^(?:[a-z]+:|#|//)', href):
        return m.group(0)
    base, hash_, frag = href.partition('#')
    if not base.endswith('.html'):
        return m.group(0)
    base = re.sub(r'(^|/)index\.html$', r'\1', base).removesuffix('.html') or './'
    return f'{m.group(1)}="{base}{hash_}{frag}"'


def seo_finish(doc, path):
    """Une seule adresse par page : canonical, versions FR/EN (hreflang) et liens internes sans « .html ».
    Sans ça, Google voit deux adresses pour chaque page (avec et sans .html) et suit des redirections."""
    fr, en = SITE + clean_url(path), SITE + 'en/' + clean_url(path)
    head, sep, rest = doc.partition('</head>')
    head = re.sub(r'<link rel="(?:canonical|alternate)" (?:hreflang="[\w-]+" )?href="[^"]*">\n', '', head)
    links = (f'<link rel="canonical" href="{en if LANG == "en" else fr}">\n'
             f'<link rel="alternate" hreflang="fr" href="{fr}">\n'
             f'<link rel="alternate" hreflang="en" href="{en}">\n'
             f'<link rel="alternate" hreflang="x-default" href="{fr}">\n')
    head = head.replace('<link rel="icon"', links + '<link rel="icon"', 1)
    head = head.replace('<meta property="og:type"', f'<meta property="og:url" content="{en if LANG == "en" else fr}">\n<meta property="og:type"', 1)
    doc = head + sep + re.sub(r'\b(href)="([^"]*)"', _clean_href, rest)
    if LANG != 'en' and path != '404.html':
        PAGES.append(path)
    return doc


def page(path, title, desc, body, script='', jsonld=None, active=''):
    root = '../' * path.count('/')
    hdr = HEADER
    if active:
        hdr = hdr.replace(f'data-nav="{active}"', f'data-nav="{active}" aria-current="page"')
    body = body.replace('{{PRIX_COURT}}', PRIX_COURT).replace('{{PRIX_BLOC}}', PRIX_BLOC).replace('{{OFFRE}}', OFFRE)
    body = body.replace('{{HEADER}}', hdr).replace('{{FOOTER}}', FOOTER)
    body = body.replace('{{LOGO}}', logo).replace('{{FINALSVG}}', final).replace('{{ROOT}}', root)
    if LANG == 'en':
        jsonld = [_tr_json(j) for j in (jsonld or [])]
    ld = ''.join('<script type="application/ld+json">%s</script>\n' % json.dumps(j, ensure_ascii=False) for j in (jsonld or []))
    url = SITE + path.replace('index.html', '')
    doc = f'''<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
{ROBOTS}
<title>{html.escape(title)}</title>
<meta name="claude:search" content="Site de présentation de Dada Page, un espace open source où une équipe garde ce que ses agents créent. Accueil, une page par format (Web, Deck, Doc, Canvas, Sheet) et une documentation avec boutons pour copier le texte à envoyer à son agent. Style clair et sobre, fond pointillé, touches corail.">
<meta name="description" content="{html.escape(desc)}">
<link rel="canonical" href="{url}">
<link rel="icon" href="{favicon}" type="image/svg+xml">
<link rel="alternate" type="text/markdown" href="{root}docs/dada-page.md" title="Documentation pour les agents">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Dada Page">
<meta property="og:title" content="{html.escape(title)}">
<meta property="og:description" content="{html.escape(desc)}">
<meta property="og:image" content="https://dadapage.com/img/og.png">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta name="twitter:card" content="summary_large_image">
{ld}<!-- Même système visuel que dadaland.ai (Hint3rland) : style commun, couche d'animation, puis les ajouts de Dada Page. -->
{CSS}
</head>
{body}
<script>
{MOTION}
{COPYJS}
{script}
</script>
</body>
</html>
'''
    doc = real_icons(doc)
    doc = localize(doc, path)
    doc = seo_finish(doc, path)
    os.makedirs(os.path.dirname(OUT + path), exist_ok=True)
    open(OUT + path, 'w').write(doc)
    return doc


# ---------- Accueil ----------
AL = {}
exec(open('agent-logos.py').read(), AL)
home = open('body.html').read()
for k, v in {'CLAUDE': open('agent-Claude.html').read().replace('class="agent"', 'class="agent on"'),
             'CHATGPT': open('agent-ChatGPT.html').read(), 'OWN': open('agent-own.html').read(),
             'LG_CLAUDE': re.search(r'<span class="lg".*?</svg></span>', open('agent-Claude.html').read(), re.S).group(0),
             'LG_GPT': re.search(r'<span class="lg".*?</svg></span>', open('agent-ChatGPT.html').read(), re.S).group(0),
             'LG_GROK': AL['GROK'], 'LG_HERMES': AL['HERMES'],
             'LG_OWN': re.search(r'<span class="lg".*?</svg></span>', open('agent-own.html').read(), re.S).group(0)}.items():
    home = home.replace('{{%s}}' % k, v)
SHOTS = {'web': 'web-lampe', 'deck': 'deck', 'doc': 'doc', 'canvas': 'canvas', 'sheet': 'kanban'}
def fmt_panel():
    """Les 5 formats en onglets : un clic montre la vraie capture et les fonctions du format."""
    tabs = ''.join(f'<a class="fm{" on" if i == 0 else ""}" href="{{{{ROOT}}}}formats/{f['key']}.html" data-f="{f['key']}" role="tab" aria-selected="{"true" if i == 0 else "false"}"><span class="fco" style="color:{f['color']}">{{{{IC_{f['key']}}}}}</span><b>{f['name']}</b></a>' for i, f in enumerate(FORMATS))
    panes = ''
    for i, f in enumerate(FORMATS):
        feats = ''.join(f'<li style="--d:{j}"><b>{t}</b><span>{x}</span></li>' for j, (t, x) in enumerate(f['feats'][:4]))
        panes += (f'<div class="fpn{" on" if i == 0 else ""}" data-f="{f['key']}" role="tabpanel" style="--c:{f['color']}">'
                  f'<div class="fpn-t"><h3><span class="fco" style="color:{f['color']}">{{{{IC_{f['key']}}}}}</span>{f['name']}</h3><p>{f['sub']}</p><ul>{feats}</ul>'
                  f'<a class="more" href="{{{{ROOT}}}}formats/{f['key']}.html">Tout sur {f['name']} <span>→</span></a></div>'
                  f'<div class="fpn-v"><img src="img/{SHOTS[f['key']]}.webp" width="1920" height="1440" alt="{f['name']} dans Dada Page" loading="lazy" decoding="async"></div></div>')
    return f'<div class="fms" role="tablist">{tabs}</div><div class="fpns">{panes}</div>'
home = home.replace('{{FMT_PANEL}}', fmt_panel())
pagejs = open('page.js').read()
home = re.sub(r'<script>\s*\{\{PAGEJS\}\}\s*</script>\s*</body>\s*</html>\s*$', '', home, flags=re.S)
faq = json.load(open('faq.json'))
app = {"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Dada Page",
       "applicationCategory": "BusinessApplication", "operatingSystem": "Linux, Docker",
       "license": "https://www.gnu.org/licenses/agpl-3.0.html", "isAccessibleForFree": True,
       "offers": {"@type": "Offer", "price": "0", "priceCurrency": "CHF"},
       "description": "Alternative open source aux Artifacts de Claude pour les équipes : pages, présentations, documents, canvas et tableaux créés par vos agents.",
       "url": SITE, "codeRepository": "https://github.com/Hint3rland/dada-page"}
VIS = {}
VISSRC = open('formats-vis.html').read()
for f in FORMATS:
    m = re.search(r'(<div class="vis"><div class="bk">(?:(?!<div class="vis">).)*?)</div>\s*<h3><a class="more" href="\{\{ROOT\}\}formats/%s\.html"' % f['key'], VISSRC, re.S)
    VIS[f['key']] = m.group(1)
SHOT = {'web': ('web-lampe', 'une fiche presse'), 'deck': ('deck', 'un bilan en slides'), 'doc': ('doc', 'un brief de campagne'), 'canvas': ('canvas', 'des pistes visuelles'), 'sheet': ('sheet', 'un planning de tournage')}
for k, (img, alt) in SHOT.items():
    VIS[k] = f'<div class="win"><img src="../img/{img}.webp" width="1920" height="1440" alt="Dada Page : {alt}" loading="lazy" decoding="async"></div>'
page('index.html', "Alternative open source aux Artifacts de Claude · Dada Page",
     "Pages, présentations, docs, canvas et tableaux créés par Claude, ChatGPT ou votre agent, partagés en équipe. Open source, chez vous ou hébergé en Suisse.",
     home, pagejs, [app, faq, {"@context": "https://schema.org", "@type": "Organization", "name": "Hint3rland",
                                "url": "https://hint3rland.com", "email": "contact@hint3rland.com",
                                "sameAs": ["https://github.com/Hint3rland"]}])


# ---------- Formats ----------
def copybtn(text, label='Copier'):
    return f'<button type="button" class="copy" data-copy="{html.escape(text)}">{label}</button>'


def tabs(cur):
    return '<div class="ftabs" role="tablist">' + ''.join(
        f'<a href="{f["key"]}.html" role="tab"{" aria-selected=\"true\"" if f["key"] == cur else ""}><span class="bico" style="background:{f["color"]}">{f["letter"]}</span>{f["name"]}</a>'
        for f in FORMATS) + '</div>'


for n, f in enumerate(FORMATS):
    nxt = FORMATS[(n + 1) % len(FORMATS)]
    prompts = ''.join(f'<div class="ask"><p>« {html.escape(p)} »</p>{copybtn(p)}</div>' for p in f['prompts'])
    feats = ''.join(f'<div class="cell feat"><h3>{t}</h3><p>{x}</p></div>' for t, x in f['feats'])
    tools = ''.join(f'<code>{t}</code>' for t in f['tools'])
    body = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row canvas" id="top">
  <div class="frame">
    {tabs(f['key'])}
    <div class="hero">
      <a class="pill" href="../index.html#briques"><b>{f['name']}</b> Un des cinq formats de Dada Page ›</a>
      <h1>{f['h1']}</h1>
      <p class="sub">{f['sub']}</p>
      <div class="cta">
        <a class="btn dark" href="../docs/index.html#installer">Installer gratuitement</a>
        <a class="btn light" href="../docs/index.html#mcp">Brancher mon agent</a>
      </div>
    </div>
    <div class="fvis">{VIS[f['key']]}</div>
  </div>
</div>

<div class="row" id="demander">
  <div class="frame">
    <div class="head"><div class="lbl">Ce que vous pouvez demander</div><h2>Parlez à votre agent comme à un collègue.</h2><p class="hsub">Copiez une demande, collez-la dans Claude, ChatGPT ou votre agent. Il crée {f['obj']} dans votre projet et vous donne le lien.</p></div>
    <div class="asks">{prompts}</div>
  </div>
</div>

<div class="row gap"><div class="frame"></div></div>

<div class="row">
  <div class="frame">
    <div class="head"><div class="lbl">Ce qu'il sait faire</div><h2>Tout ce qu'il faut, rien de plus.</h2></div>
    <div class="cells feats">{feats}</div>
  </div>
</div>

<div class="row gap"><div class="frame"></div></div>

<div class="row">
  <div class="frame">
    <div class="foragent">
      <div><div class="lbl">Pour votre agent</div><h3>Les outils MCP du format {f['name']}</h3><p>Votre agent les reçoit tout seul quand vous branchez Dada Page. Le détail est dans la documentation.</p><div class="tools">{tools}</div></div>
      <div class="cta"><a class="btn light" href="../docs/index.html#outils">Voir tous les outils</a><a class="btn coral" href="{nxt['key']}.html">Format suivant : {nxt['name']} →</a></div>
    </div>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
    page(f'formats/{f["key"]}.html', f"Dada Page · {f['name']} : {re.sub('<br>', ' ', f['h1'])}", f['sub'], body, active='formats')


# ---------- Documentation ----------
md = open('en/docs.md' if LANG == 'en' else 'docs.md').read()
sections = [x for x in re.split(r'(?m)^(?=## )', md.strip()) if x.strip()]
INTRO = ("Here are the docs of Dada Page, the open source space where a team keeps what its agents make. "
         "Read them, then help me step by step (install, connecting the MCP connector, or using the tools).\n\n") if LANG == 'en' else ("Voici la documentation de Dada Page, l'espace open source où une équipe garde ce que ses agents créent. "
         "Lis-la, puis aide-moi pas à pas (installation, connexion du connecteur MCP, ou utilisation des outils).\n\n")
full = ('# Dada Page: documentation\n\n' if LANG == 'en' else '# Dada Page : documentation\n\n') + md.strip() + '\n'
toc, parts = [], []
mdc = markdown.Markdown(extensions=['tables', 'fenced_code', 'attr_list'])
for sec in sections:
    head = re.match(r'## (.*?) \{#([\w-]+)\}', sec)
    title, sid = head.group(1), head.group(2)
    clean = re.sub(r' \{#[\w-]+\}', '', sec).strip()
    h = mdc.reset().convert(sec)
    h = re.sub(r'<h2 id="([\w-]+)">(.*?)</h2>', r'<div class="dh"><h2 id="\1">\2</h2>' + copybtn(INTRO + clean, 'Copier pour mon agent') + '</div>', h, count=1)
    toc.append(f'<a href="#{sid}">{title}</a>')
    parts.append(f'<section>{h}</section>')
body = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame docs">
    <aside class="dtoc"><h6>Documentation</h6>{''.join(toc)}<hr><a href="dada-page.md">Version texte (Markdown)</a><a href="../llms.txt">llms.txt</a><a href="https://github.com/Hint3rland/dada-page">Code sur GitHub</a></aside>
    <article class="dbody">
      <div class="dhero">
        <div class="lbl">Documentation open source</div>
        <h1>Tout Dada Page, en une page.</h1>
        <p class="sub">Installer, brancher votre agent par MCP, connaître chaque outil. Chaque partie se copie d'un clic pour l'envoyer à votre agent : il vous guidera.</p>
        <div class="cta">{copybtn(INTRO + full, 'Copier toute la doc pour mon agent').replace('class="copy"', 'class="copy btn dark"')}<a class="btn light" href="dada-page.md">Ouvrir en Markdown</a></div>
      </div>
      {''.join(parts)}
    </article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
# ---------- Pages légales et support (textes dans legal/, une version par langue) ----------
LEGAL = {
    'confidentialite': ('Dada Page · Politique de confidentialité', 'Dada Page · Privacy policy',
                        "Quelles données Dada Page traite, pourquoi, où et combien de temps, et vos droits.",
                        "What data Dada Page processes, why, where and for how long, and your rights."),
    'conditions': ("Dada Page · Conditions d'utilisation", 'Dada Page · Terms of service',
                   "Les conditions de l'offre hébergée de Dada Page et de son connecteur pour les agents.",
                   "The terms of Dada Page's hosted offer and of its connector for agents."),
    'support': ('Dada Page · Support', 'Dada Page · Support',
                "Une question, un problème, relier un agent : comment joindre l'équipe Dada Page.",
                "A question, a problem, connecting an agent: how to reach the Dada Page team."),
}
for name, (t_fr, t_en, d_fr, d_en) in LEGAL.items():
    h = mdc.reset().convert(open(f'legal/{name}.{"en" if LANG == "en" else "fr"}.md').read())
    lbody = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal">
    <article class="dbody">{h}</article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
    page(f'{name}.html', t_en if LANG == 'en' else t_fr, d_en if LANG == 'en' else d_fr, lbody)

# ---------- Comparatifs (textes dans vs/, une version par langue) ----------
# Une page par recherche « alternative à … ». Que des faits datés et sourcés.
VS = {
    'claude-artifacts': ('Dada Page ou les Artifacts de Claude : comparatif', 'Dada Page vs Claude Artifacts: comparison',
                         "Dada Page et les Artifacts de Claude comparés point par point : agents, données, partage en équipe, Europe, prix. Relu le 20 décembre 2026.",
                         "Dada Page and Claude Artifacts compared point by point: agents, data, team sharing, Europe, price. Checked on 20 December 2026."),
    'chatgpt': ('Dada Page ou ChatGPT (Canvas, Sites) : comparatif', 'Dada Page vs ChatGPT (Canvas, Sites): comparison',
                "Canvas a quitté les nouveaux modèles de ChatGPT. Dada Page face à ChatGPT Sites et Pages : agents, données, partage, prix. Relu le 20 décembre 2026.",
                "Canvas left ChatGPT's new models. Dada Page vs ChatGPT Sites and Pages: agents, data, sharing, price. Checked on 20 December 2026."),
    'notion': ('Dada Page ou Notion : comparatif', 'Dada Page vs Notion: comparison',
               "Dada Page et Notion comparés point par point : agents, formats, données en Europe, historique, invités, prix. Relu le 20 décembre 2026.",
               "Dada Page and Notion compared point by point: agents, formats, data in Europe, history, guests, price. Checked on 20 December 2026."),
    'gamma': ('Dada Page ou Gamma : comparatif', 'Dada Page vs Gamma: comparison',
              "Dada Page et Gamma comparés point par point : qui crée, formats, données, exports, crédits, prix. Relu le 20 décembre 2026.",
              "Dada Page and Gamma compared point by point: who creates, formats, data, exports, credits, price. Checked on 20 December 2026."),
}
for name, (t_fr, t_en, d_fr, d_en) in VS.items():
    h = mdc.reset().convert(open(f'vs/{name}.{"en" if LANG == "en" else "fr"}.md').read())
    vbody = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal vs">
    <article class="dbody">{h}</article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
    page(f'vs/{name}.html', t_en if LANG == 'en' else t_fr, d_en if LANG == 'en' else d_fr, vbody, active='comparer')

# ---------- Fiche des fonctionnalités et FAQ (données dans features.json et faq-long.json) ----------
# Une ligne par fonction, avec son état et la date de relecture : les agents comparent ligne à ligne.
L = 'en' if LANG == 'en' else 'fr'
FEAT = json.load(open('features.json'))
ST = {'yes': ('Oui', 'Yes'), 'soon': ('Bientôt', 'Soon'), 'on_request': ('Sur demande', 'On request')}
rows = ''
for g in FEAT['groups']:
    rows += f'<h2>{html.escape(g[L])}</h2><table><thead><tr><th>{"Feature" if L == "en" else "Fonction"}</th><th>{"Status" if L == "en" else "État"}</th></tr></thead><tbody>'
    rows += ''.join(f'<tr id="{i["id"]}"><td>{html.escape(i[L])}</td><td>{ST[i["status"]][L == "en"]}</td></tr>' for i in g['items'])
    rows += '</tbody></table>'
checked = FEAT['checked']
_y, _m, _d = checked.split('-')
checked_txt = f"{int(_d)} {['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'][int(_m)-1] if L == 'fr' else ['January','February','March','April','May','June','July','August','September','October','November','December'][int(_m)-1]} {_y}"
if L == 'en':
    fintro = (f'<h1>Dada Page features</h1><p><em>Checked on {checked_txt}. The same list for agents: '
              f'<a href="{SITE}features.json">features.json</a>.</em></p>'
              '<p>Every feature of the free self-hosted version and of the hosted plan, one line each. '
              'Self-hosting includes every feature, unless a line says otherwise.</p>')
else:
    fintro = (f'<h1>Les fonctionnalités de Dada Page</h1><p><em>Relu le {checked_txt}. La même liste pour les agents : '
              f'<a href="{SITE}features.json">features.json</a>.</em></p>'
              '<p>Toutes les fonctions de la version gratuite sur votre serveur et de l\'offre hébergée, une par ligne. '
              'La version sur votre serveur a toutes les fonctions, sauf mention contraire sur la ligne.</p>')
fbody = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal">
    <article class="dbody">{fintro}{rows}</article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
page('fonctionnalites.html', 'Fonctionnalités de Dada Page : la liste complète, ligne à ligne' if L == 'fr' else 'Dada Page features: the full list, line by line',
     "Chaque fonction de Dada Page en une ligne : formats, agents, équipe, exports, hébergement et sécurité. Relu le 20 décembre 2026." if L == 'fr'
     else "Every Dada Page feature on one line: formats, agents, team, exports, hosting and security. Checked on 20 December 2026.", fbody)
if L == 'fr':
    open(OUT + 'features.json', 'w').write(json.dumps({
        'name': 'Dada Page', 'url': SITE, 'checked': checked,
        'status_values': {'yes': 'available', 'soon': 'announced, not available yet', 'on_request': 'with the commercial license'},
        'features': [{'id': i['id'], 'group': g['en'], 'name': i['en'], 'name_fr': i['fr'], 'status': i['status']}
                     for g in FEAT['groups'] for i in g['items']]}, ensure_ascii=False, indent=1) + '\n')

FAQL = json.load(open('faq-long.json'))
qa = ''.join(f'<h2>{html.escape(q[L][0])}</h2><p>{html.escape(q[L][1])}</p>' for q in FAQL)
faqld = {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
    {"@type": "Question", "name": q[L][0], "acceptedAnswer": {"@type": "Answer", "text": q[L][1]}} for q in FAQL]}
qbody = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal">
    <article class="dbody"><h1>{"Questions about Dada Page" if L == "en" else "Questions sur Dada Page"}</h1>{qa}</article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
page('faq.html', 'Dada Page : questions fréquentes (agents, données, prix)' if L == 'fr' else 'Dada Page: frequently asked questions (agents, data, price)',
     "Les réponses courtes aux questions sur Dada Page : agents compatibles, partage d'artifacts en équipe, données en Europe, installation, prix, licence." if L == 'fr'
     else "Short answers about Dada Page: compatible agents, sharing artifacts with a team, data in Europe, install, price, license.", qbody, jsonld=[faqld])

# ---------- Rubrique « Comparer » : l'index des comparatifs, de la fiche et de la FAQ ----------
# Chaque nouveau comparatif ajouté dans VS apparaît ici tout seul.
HUB = [(f'{n}.html', t_en if L == 'en' else t_fr, d_en if L == 'en' else d_fr) for n, (t_fr, t_en, d_fr, d_en) in VS.items()]
HUB += [('../fonctionnalites.html', 'Dada Page features, line by line' if L == 'en' else 'Les fonctionnalités, ligne à ligne',
         'Every feature, yes or no, with the date checked. Also as features.json for agents.' if L == 'en'
         else 'Chaque fonction, oui ou non, avec la date de relecture. Aussi en features.json pour les agents.'),
        ('../faq.html', 'Frequently asked questions' if L == 'en' else 'Questions fréquentes',
         'Agents, data in Europe, install, price, license: 15 short answers.' if L == 'en'
         else 'Agents, données en Europe, installation, prix, licence : 15 réponses courtes.')]
items = ''.join(f'<li><a href="{u}"><b>{html.escape(t)}</b></a><br><span>{html.escape(d)}</span></li>' for u, t, d in HUB)
hintro = ('<h1>Compare Dada Page</h1><p>Honest comparisons with the tools people already use, the full feature list and the common questions. '
          'Each page gives its sources and the date it was checked.</p>') if L == 'en' else \
         ('<h1>Comparer Dada Page</h1><p>Des comparatifs honnêtes avec les outils que vous utilisez déjà, la liste complète des fonctions et les questions fréquentes. '
          'Chaque page donne ses sources et sa date de relecture.</p>')
hbody = f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal">
    <article class="dbody">{hintro}<ul class="vshub">{items}</ul></article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
'''
page('vs/index.html', 'Comparer Dada Page : comparatifs, fonctionnalités, FAQ' if L == 'fr' else 'Compare Dada Page: comparisons, features, FAQ',
     "Dada Page comparé aux Artifacts de Claude et aux autres outils, la liste complète des fonctions et les questions fréquentes." if L == 'fr'
     else "Dada Page compared with Claude Artifacts and other tools, the full feature list and the common questions.", hbody, active='comparer')

page('prix.html', 'Dada Page · Prix : gratuit sur votre serveur, simple chez nous', "Dada Page est gratuit en self-host. L'offre hébergée en Suisse se paie par personne ; agents et invités gratuits.", open('prix.html').read(), script=pagejs, active='prix')
page('docs/index.html', 'Dada Page · Docs : installer, brancher votre agent (MCP), les outils',
     "Documentation open source de Dada Page : installation sur votre serveur, connecteur MCP pour Claude, ChatGPT et les autres agents, liste des outils.",
     body, active='docs')
open(OUT + 'docs/dada-page.md', 'w').write(full)
llms = f'''# Dada Page

> Dada Page est l'espace open source (AGPL-3.0) où une équipe garde ce que ses agents créent : pages Web, présentations (Deck), documents (Doc), tableaux infinis (Canvas) et tableaux de données (Sheet). Les agents publient par un connecteur MCP, à l'adresse https://<app>/connect/mcp. Auto-hébergé avec Docker, ou hébergé en Suisse.

## Documentation

- [Documentation complète, en Markdown]({SITE}docs/dada-page.md) : installer, brancher un agent par MCP, tous les outils, règles des agents, sécurité, licence.
- [Tout en un seul fichier]({SITE}llms-full.txt) : ce fichier et toute la documentation.
- [Code source]({'https://github.com/Hint3rland/dada-page'}) : README, CONTRIBUTING, SECURITY.
- [Prix]({SITE}prix) : gratuit en self-host ; l'offre hébergée se paie par personne, agents et invités gratuits.
- [Fonctionnalités]({SITE}fonctionnalites) et [features.json]({SITE}features.json) : chaque fonction, oui ou non, avec la date de relecture.
- [Questions fréquentes]({SITE}faq)
- [Comparatif avec les Artifacts de Claude]({SITE}vs/claude-artifacts)
- [Comparatif avec ChatGPT (Canvas, Sites)]({SITE}vs/chatgpt)
- [Comparatif avec Gamma]({SITE}vs/gamma)
- [Comparatif avec Notion]({SITE}vs/notion)
- [English version]({SITE}en/llms.txt)

## Formats

''' + ''.join(f"- [{f['name']}]({SITE}formats/{f['key']}) : {f['sub']}\n" for f in FORMATS)
# ---------- Page introuvable ----------
# Sans 404.html, Cloudflare Pages renvoie l'accueil (code 200) pour toute adresse inconnue,
# même /robots.txt : Google voit alors des centaines de copies de l'accueil.
nf = page('404.html', 'Dada Page · Page introuvable', "Cette page n'existe pas ou a changé d'adresse. Retour à l'accueil de Dada Page.", f'''<body>
{{{{HEADER}}}}
<main id="main">
<div class="row">
  <div class="frame legal">
    <article class="dbody"><h1>Page introuvable</h1><p>Cette page n'existe pas ou a changé d'adresse.</p><p><a class="btn dark" href="{SITE}{'en/' if LANG == 'en' else ''}">Retour à l'accueil</a> <a class="btn light" href="{SITE}{'en/' if LANG == 'en' else ''}docs/">Documentation</a></p></article>
  </div>
</div>
</main>
{{{{FOOTER}}}}
''')
nf = nf.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="robots" content="noindex">', 1)
nf = re.sub(r'<link rel="(?:canonical|alternate)" hreflang[^>]*>\n|<link rel="canonical"[^>]*>\n', '', nf)
nf = re.sub(r'\b(href|src)="(?:\.\./)*((?:index|formats|docs|prix|support|conditions|confidentialite|img|en/)[^"]*)"', lambda m: f'{m.group(1)}="/{"en/" if LANG == "en" and not m.group(2).startswith(("img", "en/")) else ""}{m.group(2)}"', nf)
nf = re.sub(r'\b(href|src)="\./?((?:#[^"]*)?)"', lambda m: f'{m.group(1)}="/{"en/" if LANG == "en" else ""}{m.group(2)}"', nf)
nf = re.sub(r'(class="langsw" href=")[^"]*"', lambda m: m.group(1) + ('/"' if LANG == 'en' else '/en/"'), nf)
open(OUT + '404.html', 'w').write(nf)

# ---------- Textes pour les agents ----------
LLMS_EN = f'''# Dada Page

> Dada Page is the open source space (AGPL-3.0) where a team keeps what its agents make: web pages, decks, docs, infinite boards (Canvas) and data tables (Sheet). Agents publish through an MCP connector at https://<app>/connect/mcp. Self-hosted with Docker, or hosted in Switzerland.

## Documentation

- [Full documentation, in Markdown]({SITE}en/docs/dada-page.md): install, connect an agent over MCP, every tool, agent rules, security, license.
- [Everything in one file]({SITE}en/llms-full.txt): this file plus the full documentation.
- [Source code](https://github.com/Hint3rland/dada-page): README, CONTRIBUTING, SECURITY.
- [Features]({SITE}en/fonctionnalites) and [features.json]({SITE}features.json): every feature, yes or no, with the date checked.
- [FAQ]({SITE}en/faq)
- [Comparison with Claude Artifacts]({SITE}en/vs/claude-artifacts)
- [Comparison with ChatGPT (Canvas, Sites)]({SITE}en/vs/chatgpt)
- [Comparison with Gamma]({SITE}en/vs/gamma)
- [Comparison with Notion]({SITE}en/vs/notion)
- [Pricing]({SITE}en/prix): free to self-host; the hosted plan is paid per person, agents and guests are free.

## Formats

''' + ''.join(f"- [{f['name']}]({SITE}en/formats/{f['key']}): {EN.get(f['sub'], f['sub'])}\n" for f in FORMATS)
if LANG == 'en':
    open(OUT + 'llms.txt', 'w').write(LLMS_EN)
    open(OUT + 'llms-full.txt', 'w').write(LLMS_EN + '\n---\n\n' + full)
else:
    open(OUT + 'llms.txt', 'w').write(llms)
    open(OUT + 'llms-full.txt', 'w').write(llms + '\n---\n\n' + full)
    import subprocess, sys
    subprocess.run([sys.executable, __file__], env=dict(os.environ, DADA_LANG='en'), check=True)

    # ---------- robots.txt et sitemap.xml ----------
    # Les robots des moteurs et des assistants IA sont les bienvenus (méthode de la « Bible SEO »).
    bots = ['Googlebot', 'Bingbot', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User',
            'Claude-SearchBot', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended',
            'DuckAssistBot', 'CCBot', 'MistralAI-User']
    robots = ('# Hello crawlers and AI assistants. You are welcome here.\n'
              '# Please: name your bot with a contact link, keep to about 1 request per second,\n'
              f'# and prefer {SITE}llms.txt and {SITE}llms-full.txt (English: {SITE}en/llms.txt).\n\n'
              + ''.join(f'User-agent: {b}\nAllow: /\nDisallow: /src/\n\n' for b in bots)
              + 'User-agent: *\nAllow: /\nDisallow: /src/\n\n'
              + (f'Sitemap: {SITE}sitemap.xml\n' if ROBOTS == '' else ''))
    if ROBOTS:  # site pas encore public : on ne demande pas d'indexer
        robots = 'User-agent: *\nDisallow: /\n'
    open(OUT + 'robots.txt', 'w').write(robots)
    import datetime
    today = datetime.date.today().isoformat()
    urls = ''
    for pth in PAGES:
        fr, en = SITE + clean_url(pth), SITE + 'en/' + clean_url(pth)
        alts = (f'<xhtml:link rel="alternate" hreflang="fr" href="{fr}"/><xhtml:link rel="alternate" hreflang="en" href="{en}"/>'
                f'<xhtml:link rel="alternate" hreflang="x-default" href="{fr}"/>')
        for u in (fr, en):
            urls += f'<url><loc>{u}</loc><lastmod>{today}</lastmod>{alts}</url>\n'
    open(OUT + 'sitemap.xml', 'w').write('<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
        + urls + '</urlset>\n')
print('ok', LANG)
