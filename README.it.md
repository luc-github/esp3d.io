[English](README.md) | [Français](README.fr.md) | [Español](README.es.md) | **Italiano** | [Deutsch](README.de.md) | [简体中文](README.zh-cn.md) | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#contributori)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

Sorgente di [esp3d.io](https://esp3d.io/it/), il sito di documentazione dell'ecosistema ESP3D: ESP3D, ESP3D-WebUI, ESP3D-X, ESP3DLib, ESP3D-TFT e i relativi strumenti.

Il sito è realizzato con [Astro](https://astro.build) e [Starlight](https://starlight.astro.build). È disponibile in inglese, francese, spagnolo, italiano, tedesco, cinese semplificato e cinese tradizionale.

## Eseguire il sito in locale

Serve Node.js 22.12.0 o versione successiva.

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

Il sito è quindi disponibile su `http://localhost:4321`.

Per generare il sito statico in `dist/`:

```bash
npm run build
```

La prima generazione è lunga: disegna tutti i diagrammi delle pagine di ESP3D-X. Le successive utilizzano una cache.

## Organizzazione del repository

Tutti i percorsi sono in `esp3d-starlight/`.

| Cartella o file | Contenuto |
|---|---|
| `src/content/docs/` | Pagine in inglese, una cartella per prodotto |
| `src/content/docs/fr/`, `es/`, `it/`, `de/`, `zh-cn/`, `zh-tw/` | Pagine tradotte, con gli stessi percorsi delle pagine in inglese |
| `astro.config.mjs` | Impostazioni del sito e menu laterale |
| `docs/` | Specifiche condivise dai progetti ESP3D (non pubblicate come pagine) |

## Contribuire

Le correzioni sono benvenute: aprite una issue o una pull request. Per una domanda, utilizzate le [discussioni](https://github.com/luc-github/esp3d.io/discussions) o [Discord](https://discord.gg/VNxDGBasYD).

## Contributori

Grazie a queste persone ([significato delle emoji](https://allcontributors.org/docs/en/emoji-key)):

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="http://dev76.org"><img src="https://avatars.githubusercontent.com/u/222385?v=4?s=100" width="100px;" alt="Paulo Bruckmann"/><br /><sub><b>Paulo Bruckmann</b></sub></a><br /><a href="#ideas-peekpt" title="Ideas, Planning, & Feedback">🤔</a> <a href="https://github.com/luc-github/esp3d.io/commits?author=peekpt" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/jamespearson04"><img src="https://avatars.githubusercontent.com/u/26628667?v=4?s=100" width="100px;" alt="James Pearson"/><br /><sub><b>James Pearson</b></sub></a><br /><a href="https://github.com/luc-github/esp3d.io/commits?author=jamespearson04" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/serisman"><img src="https://avatars.githubusercontent.com/u/670207?v=4?s=100" width="100px;" alt="serisman"/><br /><sub><b>serisman</b></sub></a><br /><a href="https://github.com/luc-github/esp3d.io/commits?author=serisman" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/dbuezas"><img src="https://avatars.githubusercontent.com/u/777196?v=4?s=100" width="100px;" alt="David Buezas"/><br /><sub><b>David Buezas</b></sub></a><br /><a href="https://github.com/luc-github/esp3d.io/commits?author=dbuezas" title="Documentation">📖</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

## Licenza

GPL-3.0, vedere [LICENSE](LICENSE). Il contenuto è fornito «così com'è», senza alcuna garanzia.
