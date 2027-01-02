[English](README.md) | [Français](README.fr.md) | [Español](README.es.md) | [Italiano](README.it.md) | **Deutsch** | [简体中文](README.zh-cn.md) | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#mitwirkende)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

Quellcode von [esp3d.io](https://esp3d.io/de/), der Dokumentationswebsite des ESP3D-Ökosystems: ESP3D, ESP3D-WebUI, ESP3D-X, ESP3DLib, ESP3D-TFT und die zugehörigen Werkzeuge.

Die Website wird mit [Astro](https://astro.build) und [Starlight](https://starlight.astro.build) erstellt. Sie ist auf Englisch, Französisch, Spanisch, Italienisch, Deutsch, vereinfachtem Chinesisch und traditionellem Chinesisch verfügbar.

## Die Website lokal ausführen

Sie benötigen Node.js 22.12.0 oder höher.

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

Die Website ist dann unter `http://localhost:4321` erreichbar.

Um die statische Website in `dist/` zu erstellen:

```bash
npm run build
```

Der erste Build dauert lange: Er rendert alle Diagramme der ESP3D-X-Seiten. Die folgenden Builds verwenden einen Cache.

## Aufbau des Repositorys

Alle Pfade befinden sich in `esp3d-starlight/`.

| Ordner oder Datei | Inhalt |
|---|---|
| `src/content/docs/` | Englische Seiten, ein Ordner pro Produkt |
| `src/content/docs/fr/`, `es/`, `it/`, `de/`, `zh-cn/`, `zh-tw/` | Übersetzte Seiten, mit denselben Pfaden wie die englischen Seiten |
| `astro.config.mjs` | Einstellungen der Website und Seitenleiste |
| `docs/` | Von den ESP3D-Projekten gemeinsam genutzte Spezifikationen (nicht als Seiten veröffentlicht) |

## Mitwirken

Korrekturen sind willkommen: Eröffnen Sie ein Issue oder einen Pull Request. Für Fragen nutzen Sie die [Diskussionen](https://github.com/luc-github/esp3d.io/discussions) oder [Discord](https://discord.gg/VNxDGBasYD).

## Mitwirkende

Vielen Dank an diese Personen ([Bedeutung der Emojis](https://allcontributors.org/docs/en/emoji-key)):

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

## Lizenz

GPL-3.0, siehe [LICENSE](LICENSE). Der Inhalt wird „wie besehen“ bereitgestellt, ohne jegliche Gewährleistung.
