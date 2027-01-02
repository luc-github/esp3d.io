[English](README.md) | **Français** | [Español](README.es.md) | [Italiano](README.it.md) | [Deutsch](README.de.md) | [简体中文](README.zh-cn.md) | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#contributeurs)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

Source de [esp3d.io](https://esp3d.io/fr/), le site de documentation de l'écosystème ESP3D : ESP3D, ESP3D-WebUI, ESP3D-X, ESP3DLib, ESP3D-TFT et leurs outils.

Le site est construit avec [Astro](https://astro.build) et [Starlight](https://starlight.astro.build). Il est disponible en anglais, en français, en espagnol, en italien, en allemand, en chinois simplifié et en chinois traditionnel.

## Lancer le site en local

Il faut Node.js 22.12.0 ou plus récent.

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

Le site est ensuite accessible sur `http://localhost:4321`.

Pour générer le site statique dans `dist/` :

```bash
npm run build
```

La première génération est longue : elle dessine tous les diagrammes des pages ESP3D-X. Les suivantes utilisent un cache.

## Organisation du dépôt

Tous les chemins sont dans `esp3d-starlight/`.

| Dossier ou fichier | Contenu |
|---|---|
| `src/content/docs/` | Pages anglaises, un dossier par produit |
| `src/content/docs/fr/`, `es/`, `it/`, `de/`, `zh-cn/`, `zh-tw/` | Pages traduites, mêmes chemins que les pages anglaises |
| `astro.config.mjs` | Configuration du site et menu latéral |
| `docs/` | Spécifications partagées par les projets ESP3D (non publiées comme pages) |

## Contribuer

Les corrections sont les bienvenues : ouvrez un ticket ou une pull request. Pour une question, utilisez les [discussions](https://github.com/luc-github/esp3d.io/discussions) ou [Discord](https://discord.gg/VNxDGBasYD).

## Contributeurs

Merci à ces personnes ([signification des emojis](https://allcontributors.org/docs/en/emoji-key)) :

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

## Licence

GPL-3.0, voir [LICENSE](LICENSE). Le contenu est fourni « tel quel », sans aucune garantie.
