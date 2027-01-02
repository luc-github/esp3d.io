**English** | [Français](README.fr.md) | [Español](README.es.md) | [Italiano](README.it.md) | [Deutsch](README.de.md) | [简体中文](README.zh-cn.md) | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#contributors)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

Source of [esp3d.io](https://esp3d.io/), the documentation site of the ESP3D ecosystem: ESP3D, ESP3D-WebUI, ESP3D-X, ESP3DLib, ESP3D-TFT and their tools.

The site is built with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build). It is available in English, French, Spanish, Italian, German, Simplified Chinese and Traditional Chinese.

## Run the site locally

You need Node.js 22.12.0 or higher.

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

The site is then served at `http://localhost:4321`.

To build the static site into `dist/`:

```bash
npm run build
```

The first build is long: it renders all the diagrams of the ESP3D-X pages. The next ones use a cache.

## Where things are

All paths are in `esp3d-starlight/`.

| Folder or file | Content |
|---|---|
| `src/content/docs/` | English pages, one folder per product |
| `src/content/docs/fr/`, `es/`, `it/`, `de/`, `zh-cn/`, `zh-tw/` | Translated pages, same paths as the English ones |
| `astro.config.mjs` | Site settings and sidebar |
| `docs/` | Specifications shared by the ESP3D projects (not published as pages) |

## Contribute

Corrections are welcome: open an issue or a pull request. For a question, use the [discussions](https://github.com/luc-github/esp3d.io/discussions) or [Discord](https://discord.gg/VNxDGBasYD).

## Contributors

Thanks to these people ([emoji key](https://allcontributors.org/docs/en/emoji-key)):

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

## License

GPL-3.0, see [LICENSE](LICENSE). The content is provided "as is", without warranty of any kind.
