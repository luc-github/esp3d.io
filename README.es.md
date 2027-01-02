[English](README.md) | [Français](README.fr.md) | **Español** | [Italiano](README.it.md) | [Deutsch](README.de.md) | [简体中文](README.zh-cn.md) | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#colaboradores)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

Código fuente de [esp3d.io](https://esp3d.io/es/), el sitio de documentación del ecosistema ESP3D: ESP3D, ESP3D-WebUI, ESP3D-X, ESP3DLib, ESP3D-TFT y sus herramientas.

El sitio está creado con [Astro](https://astro.build) y [Starlight](https://starlight.astro.build). Está disponible en inglés, francés, español, italiano, alemán, chino simplificado y chino tradicional.

## Ejecutar el sitio en local

Se necesita Node.js 22.12.0 o posterior.

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

El sitio queda disponible en `http://localhost:4321`.

Para generar el sitio estático en `dist/`:

```bash
npm run build
```

La primera generación es larga: dibuja todos los diagramas de las páginas de ESP3D-X. Las siguientes utilizan una caché.

## Organización del repositorio

Todas las rutas están en `esp3d-starlight/`.

| Carpeta o archivo | Contenido |
|---|---|
| `src/content/docs/` | Páginas en inglés, una carpeta por producto |
| `src/content/docs/fr/`, `es/`, `it/`, `de/`, `zh-cn/`, `zh-tw/` | Páginas traducidas, con las mismas rutas que las páginas en inglés |
| `astro.config.mjs` | Configuración del sitio y menú lateral |
| `docs/` | Especificaciones compartidas por los proyectos ESP3D (no publicadas como páginas) |

## Contribuir

Las correcciones son bienvenidas: abra una incidencia o una pull request. Para una pregunta, utilice las [discusiones](https://github.com/luc-github/esp3d.io/discussions) o [Discord](https://discord.gg/VNxDGBasYD).

## Colaboradores

Gracias a estas personas ([significado de los emojis](https://allcontributors.org/docs/en/emoji-key)):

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

## Licencia

GPL-3.0, consulte [LICENSE](LICENSE). El contenido se proporciona «tal cual», sin garantía de ningún tipo.
