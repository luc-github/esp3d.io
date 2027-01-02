[English](README.md) | [Français](README.fr.md) | [Español](README.es.md) | [Italiano](README.it.md) | [Deutsch](README.de.md) | **简体中文** | [繁體中文](README.zh-tw.md)

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#贡献者)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

[esp3d.io](https://esp3d.io/zh-cn/) 的源代码。该网站是 ESP3D 生态系统的文档站点，涵盖 ESP3D、ESP3D-WebUI、ESP3D-X、ESP3DLib、ESP3D-TFT 及其工具。

网站使用 [Astro](https://astro.build) 和 [Starlight](https://starlight.astro.build) 构建，提供英文、法文、西班牙文、意大利文、德文、简体中文和繁体中文版本。

## 在本地运行网站

需要 Node.js 22.12.0 或更高版本。

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

随后可通过 `http://localhost:4321` 访问网站。

将静态网站构建到 `dist/`：

```bash
npm run build
```

首次构建耗时较长，因为需要渲染 ESP3D-X 页面的所有图表。之后的构建会使用缓存。

## 仓库结构

所有路径均位于 `esp3d-starlight/` 中。

| 文件夹或文件 | 内容 |
|---|---|
| `src/content/docs/` | 英文页面，每个产品一个文件夹 |
| `src/content/docs/fr/`、`es/`、`it/`、`de/`、`zh-cn/`、`zh-tw/` | 翻译页面，路径与英文页面相同 |
| `astro.config.mjs` | 网站配置和侧边栏 |
| `docs/` | ESP3D 各项目共用的规范（不作为页面发布） |

## 参与贡献

欢迎提交更正：请创建 issue 或 pull request。如有疑问，请使用[讨论区](https://github.com/luc-github/esp3d.io/discussions)或 [Discord](https://discord.gg/VNxDGBasYD)。

## 贡献者

感谢以下人员（[表情符号说明](https://allcontributors.org/docs/en/emoji-key)）：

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

## 许可证

GPL-3.0，参见 [LICENSE](LICENSE)。内容按“原样”提供，不作任何形式的保证。
