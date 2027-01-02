[English](README.md) | [Français](README.fr.md) | [Español](README.es.md) | [Italiano](README.it.md) | [Deutsch](README.de.md) | [简体中文](README.zh-cn.md) | **繁體中文**

# esp3d.io

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-4-orange.svg?style=flat-square)](#貢獻者)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

[esp3d.io](https://esp3d.io/zh-tw/) 的原始碼。該網站是 ESP3D 生態系統的文件網站，涵蓋 ESP3D、ESP3D-WebUI、ESP3D-X、ESP3DLib、ESP3D-TFT 及其工具。

網站使用 [Astro](https://astro.build) 與 [Starlight](https://starlight.astro.build) 建置，提供英文、法文、西班牙文、義大利文、德文、簡體中文與繁體中文版本。

## 在本機執行網站

需要 Node.js 22.12.0 或更新版本。

```bash
git clone https://github.com/luc-github/esp3d.io.git
cd esp3d.io/esp3d-starlight
npm install
npm run dev
```

接著即可透過 `http://localhost:4321` 瀏覽網站。

將靜態網站建置到 `dist/`：

```bash
npm run build
```

首次建置耗時較長，因為需要繪製 ESP3D-X 頁面的所有圖表。之後的建置會使用快取。

## 儲存庫結構

所有路徑皆位於 `esp3d-starlight/` 中。

| 資料夾或檔案 | 內容 |
|---|---|
| `src/content/docs/` | 英文頁面，每個產品一個資料夾 |
| `src/content/docs/fr/`、`es/`、`it/`、`de/`、`zh-cn/`、`zh-tw/` | 翻譯頁面，路徑與英文頁面相同 |
| `astro.config.mjs` | 網站設定與側邊欄 |
| `docs/` | ESP3D 各專案共用的規格（不作為頁面發布） |

## 參與貢獻

歡迎提交修正：請建立 issue 或 pull request。如有疑問，請使用[討論區](https://github.com/luc-github/esp3d.io/discussions)或 [Discord](https://discord.gg/VNxDGBasYD)。

## 貢獻者

感謝以下人士（[表情符號說明](https://allcontributors.org/docs/en/emoji-key)）：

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

## 授權條款

GPL-3.0，請參閱 [LICENSE](LICENSE)。內容依「現狀」提供，不作任何形式的保證。
