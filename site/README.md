# Website

The project's website, in French for now. Plain static files: no outside fonts or scripts, so it can be
hosted anywhere (a static host, or Dada Page itself). Pages carry `noindex` unless the build runs with `DADA_PUBLIC=1`.

| Page | What it is |
| --- | --- |
| `index.html` | Home: the problem, how it works, the five formats, comparison, prices, questions. |
| `formats/<web,deck,doc,canvas,sheet>.html` | One page per format, with requests people can copy for their agent. |
| `docs/index.html` | The open source documentation: install, connect an agent (MCP), every tool. Each part has a "copy for my agent" button. |
| `docs/dada-page.md`, `llms.txt` | The same documentation as plain text, for agents. |

## Edit and rebuild

The sources are in `src/`. Change the text there (`body.html` for the home page, `formats.py` for the
format pages, `docs.md` for the documentation), then run:

```sh
python3 src/build.py   # needs: pip install markdown
```

It uses the same visual system as dadaland.ai (same company): its shared stylesheet (`style0.css`,
`style1.css`), its motion layer (`motion.css`, `motion.js`) and its components. Dada Page adds only
`extra.css` and its own logo colour (coral).

## Put it online

The site is hosted on Cloudflare Pages, built from this repository:

- Root directory: `site`
- Build command: `python3 src/build.py`
- Output directory: `.` (the `site` folder itself)
- Environment variables: `DADA_PUBLIC=1` lets search engines index the site. The hosted plan's price
  (`DADA_PRIX_HEB`, `DADA_PRIX_1M`, `DADA_OFFRE`, `DADA_PRIX_NOTE`) is set there too, never in this repository.
