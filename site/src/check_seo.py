"""Vérifie le SEO du site construit : titres, descriptions, canonical, versions FR/EN, sitemap.
Lancer après le build : python3 src/check_seo.py  (sort avec une erreur si un point échoue)."""
import os, re, sys, html

SITE = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
errors = []
pages = [os.path.relpath(os.path.join(d, f), SITE) for d, _, fs in os.walk(SITE) if not os.path.relpath(d, SITE).startswith('src')
         for f in fs if f.endswith('.html')]
for p in sorted(pages):
    s = open(os.path.join(SITE, p)).read()
    head = s.split('</head>')[0]
    t = re.search(r'<title>(.*?)</title>', head)
    d = re.search(r'<meta name="description" content="([^"]*)"', head)
    title, desc = html.unescape(t.group(1)) if t else '', html.unescape(d.group(1)) if d else ''
    if not 10 <= len(title) <= 70:
        errors.append(f'{p}: titre de {len(title)} caractères (10 à 70) : {title}')
    if not 50 <= len(desc) <= 160:
        errors.append(f'{p}: description de {len(desc)} caractères (50 à 160) : {desc}')
    if p.endswith('404.html'):
        continue
    canon = re.search(r'<link rel="canonical" href="([^"]+)"', head)
    if not canon or canon.group(1).endswith('.html'):
        errors.append(f'{p}: canonical absent ou avec .html')
    for lang in ('fr', 'en', 'x-default'):
        if f'hreflang="{lang}"' not in head:
            errors.append(f'{p}: hreflang {lang} manquant')
    if len(re.findall(r'<h1\b', s)) != 1:
        errors.append(f'{p}: il faut exactement un h1')
    if re.search(r'\shref"', s):
        errors.append(f'{p}: attribut href mal formé')
    for href in re.findall(r'href="([^"#:]+\.html)(?:#[^"]*)?"', s.split('</head>', 1)[1]):
        errors.append(f'{p}: lien interne avec .html : {href}')
        break
for f in ('robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt', 'en/llms.txt', 'en/llms-full.txt', '404.html', 'en/404.html'):
    if not os.path.exists(os.path.join(SITE, f)):
        errors.append(f'fichier manquant : {f}')
if os.path.exists(os.path.join(SITE, 'sitemap.xml')):
    for loc in re.findall(r'<loc>https://dadapage\.com/([^<]*)</loc>', open(os.path.join(SITE, 'sitemap.xml')).read()):
        base = loc if loc.endswith('/') or loc == '' else loc + '.html'
        target = os.path.join(SITE, base + ('index.html' if base.endswith('/') or base == '' else ''))
        if not os.path.exists(target):
            errors.append(f'sitemap : {loc} ne correspond à aucun fichier')
print('\n'.join(errors) or f'SEO ok ({len(pages)} pages)')
sys.exit(1 if errors else 0)
