---
title: "UI Studio — 开发者自定义工具"
---

# UI Studio — 开发者自定义工具

`tools/ui_studio/` 是一个**本地 Flask Web 应用**，它为开发者和最终用户提供了一个基于浏览器的
GUI，用于自定义内置在手持控制器 `ui_resources` 闪存分区中的三类 UI 资源：**主题颜色**、
**图片**和**字体**。

它完全运行在开发者自己的机器上——无需云端，也无需连接设备。编辑完成后，它会生成供
[UI 资源流水线](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
使用的产物：

| 输出产物 | 存放位置 |
|---|---|
| `esp3dtheme.ini` | SD 卡根目录 → 启动时应用；或保存到工具包中以进行完整重建 |
| `<name>.bin` | SD 卡，用于单个图片补丁 |
| `<name>.fnt` | SD 卡，用于单个字体补丁 |
| `ui_resources.bin` | 通过 USB 刷写到闪存（包含全部自定义内容的完整重建） |

> **相关文档**
> - [UI 资源开发参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 二进制格式、分区布局、更新机制
> - [主题调色板参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 全部 26 个语义标记、各主题取值、RGBA 格式
> - [UI 样式指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — LVGL `ThemeStyles`、`apply*` 函数、各屏幕清单
> - [UI 资源自定义（用户文档）](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — 面向最终用户的 SD 工具包指南

---

## 架构概述

```mermaid
graph TB
    subgraph Browser["浏览器（localhost:5000）"]
        direction TB
        TabColors["颜色选项卡<br/>（main.js）"]
        TabImages["图像选项卡<br/>（images.js）"]
        TabFonts["字体选项卡<br/>（fonts.js）"]
        KitBar["套件栏<br/>（kit.js - 共享）"]
    end

    subgraph Server["Flask 服务器（app.py + kit_api.py）"]
        direction TB
        AppPy["app.py<br/>颜色 API + 页面渲染"]
        KitApi["kit_api.py 蓝图<br/>/api/kit/*"]
    end

    subgraph Filesystem["开发者的机器"]
        RepoResources["repo/resources/<br/>（用于预览的 TTF 字体）"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>（默认调色板）"]
        StandaloneDir["tools/ui_studio/standalone/<br/>（esp3d_ui_simulator.html）"]
        KitDir["ui_resources_kit/<br/>（用户提供）"]
        CustomDir["kit/custom/<br/>（暂存覆盖）"]
        DefaultsDir["kit/defaults/<br/>（原始资源）"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>（随附脚本）"]
    end

    subgraph Outputs["生成的产物"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin（图像补丁）"]
        PatchFnt["name.fnt（字体补丁）"]
        FullBin["ui_resources.bin（完整重建）"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## 模块结构

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## 组件详情

### `app.py` — 主应用 + 颜色后端

Flask 应用根。负责：

1. **页面渲染**（`GET /`）—— 读取 `docs/ui_resources/theme-1.ini` 作为默认调色板，
   将 26 个 token 定义及其默认值传入 Jinja2 模板。

2. **静态资源服务**，用于实时预览：
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/`（托管 `esp3d_ui_simulator.html`）
   - `GET /resources/<filename>` → `repo/resources/`（模拟器引用的仓库 TTF 资源）

3. **颜色 API**：
   - `POST /api/colors/import` —— 接受上传的 `esp3dtheme.ini`，使用
     `configparser` 解析，并以 JSON 返回 token 字典和检测到的主题编号。
   - `POST /api/export` —— 接受 JSON 请求体 `{ tokens: {...}, theme: 1..4 }`，校验全部
     26 个 token，将每个规范化为 `0xRRGGBBAA` 格式，并以文件附件形式流式返回
     `esp3dtheme.ini` 文件。

4. **Jinja2 过滤器**：`csshex`（→ `#rrggbb`）和 `alphapct`（→ `0-100`），供模板使用。

#### Token 分组

这 26 个语义 token 被组织为 8 个命名分组，与 `esp3dtheme.ini.example` 一致：

```mermaid
graph LR
    subgraph Tokens["26 个语义颜色令牌"]
        G1["背景（4）<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["文字（3）<br/>text_primary · text_secondary · text_disabled"]
        G3["图标（1）<br/>icon_idle"]
        G4["边框（2）<br/>border_idle · border_focus"]
        G5["强调背景（4）<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["强调色上的文字（4）<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["发光效果（4）<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["状态指示器（4）<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

完整的令牌参考（含各主题取值与设计约定）请参见 [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)。

---

### `kit_api.py` — 图片与字体 Kit 蓝图

注册在 `/api/kit`。它操作的是**用户提供的 `ui_resources_kit/` 文件夹**（随每个固件版本一同发布的独立 kit —— kit 的打包流程请参见
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)）。

kit 文件夹约定：

| 路径 | 作用 |
|---|---|
| `ui_resources_manifest_*.json` | 有且仅有一个清单文件（图片 + 字体列表、尺寸、槽位大小） |
| `defaults/` | 存放默认 PNG 图片和 lv_font_conv `.c` 文件的扁平目录 |
| `custom/` | 由工具创建；暂存的覆盖文件（PNG、`.c`、`.fnt`、`esp3dtheme.ini`） |
| `generate_single_resource.py` | 内置 kit 脚本：单个资源 → 补丁二进制块 |
| `build_ui_resources_from_manifest.py` | 内置 kit 脚本：完整重建 `ui_resources.bin` |
| `ttf_to_fnt.py` | 内置 kit 脚本：TTF/OTF/WOFF → `.fnt` 二进制块 |

> **设计原则**：`kit_api.py` 是一个轻量的编排包装层。它负责暂存文件，并把所有转换与校验逻辑交给 kit 自带的内置脚本执行。它从不重复实现二进制格式或字体渲染逻辑 —— kit 脚本在任何不匹配时都会明确报错，并将错误原样呈现给用户。

#### 内部辅助函数

| 辅助函数 | 用途 |
|---|---|
| `_resolve_kit(path_str)` | 校验 kit 文件夹，定位唯一的清单文件，返回 `(kit_dir, manifest, manifest_path)` |
| `_entries(manifest, kind)` | 返回 `manifest["images"]` 或 `manifest["fonts"]` |
| `_font_fit(entry, blob_size)` | 计算补丁与槽位尺寸的反馈信息：`patchable` 布尔值 + 字节大小 |
| `_parse_font_opts(kit_dir, source_file)` | 解析默认 `.c` 文件中的 `Opts:` 注释，以还原原始的 `size`/`bpp`/源文件 |
| `_extra_bundled_fonts(defaults_dir, used)` | 在 `defaults/` 中查找尚未被字体条目使用的其他字体文件（例如图标字体） |
| `_font_override_paths(custom_dir, source_file)` | 返回 `[stem.fnt, source_file]` —— 两者都存在时优先使用 `.fnt` |
| `_remember_kit_path(kit_dir)` | 将上次的 kit 路径持久化到 `.work/last_kit_path.txt` |
| `_script_error(result)` | 从子进程输出中提取 `ERROR` 行，生成可读的错误信息 |

---

### `static/js/kit.js` — 共享 Kit 状态

定义共享单例 `kitState = { path, manifest }` 以及 `kitListeners` 订阅者列表，二者均被 `images.js` 和 `fonts.js` 使用。

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: 输入/浏览套件路径 → "加载"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: 更新 kitState.manifest
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "全部生成"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: 子进程：build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: 浏览器下载
```

**启动行为**：页面加载时，`initKitBar()` 会调用 `GET /api/kit/last`。如果存在已记忆的路径，则会自动静默加载（错误只记录日志，不会弹出提示——已记忆的路径自上次会话以来可能已被删除或移动）。

---

### `static/js/main.js` — 颜色选项卡

管理包含 26 个 token 的颜色编辑器。每个 token 有三个同步的控件：

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### 颜色格式转换函数

| 函数 | 用途 |
|---|---|
| `iniHexToCssHex(iniHex)` | `0xRRGGBB[AA]` → `#rrggbb`，供 `<input type=color>` 使用 |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB`（仅 RGB 部分） |
| `alphaPercentFromIniHex(iniHex)` | 将 alpha 字节提取为 0–100% |
| `setHexAlphaPercent(hexInput, percent)` | 覆盖十六进制输入框中的 alpha 字节 |
| `buildIniHex(rgb6, alpha)` | 组合 RGB + alpha 字节 → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | 解析为 `{ rgb, alpha }`——容忍缺失的 alpha（视为 FF） |

#### 实时预览

一个 `<iframe>` 嵌入了来自 `tools/ui_studio/standalone/` 的 `esp3d_ui_simulator.html`。token 的更改通过 `postMessage` 推送到该 iframe 中：

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

iframe 中的脚本会监听此消息，并使用所提供的调色板重新绘制模拟手持控制器界面 —— 无需重新加载页面。

#### 套件集成（保存到套件）

"Save to kit" 按钮（`save-theme-kit-btn`）会调用 `POST /api/kit/theme_ini`，将当前调色板暂存为已加载套件文件夹中的 `custom/esp3dtheme.ini`。随后该文件会被 "Generate all" 自动读取，并打包进 `ui_resources.bin`。

可以累积多个主题：每次 `POST` 都会将新的 `[themeN]` 段合并到现有文件中，因此主题 1–4 可以在各自独立的编辑会话中分别自定义。

---

### `static/js/images.js` — 图片选项卡

渲染一个卡片网格，`kitState.manifest.images` 中的每个图片条目对应一张卡片。

每张卡片显示：
- 从 `GET /api/kit/default_file?kind=image&source_file=…` 加载的缩略图
- 图片名称、尺寸和格式
- 文件上传输入框（仅支持 `.png`）
- 覆盖状态（`Default` / `Custom`）
- **"Generate patch (.bin)"** —— 调用 `POST /api/kit/generate_one`，并触发浏览器下载生成的 `.bin` 补丁文件

上传时，预览缩略图会立即使用 `URL.createObjectURL()` 替换，因此用户在生成补丁之前就能看到变化。

---

### `static/js/fonts.js` —— 字体选项卡

渲染一个卡片网格，`kitState.manifest.fonts` 中的每个字体条目对应一张卡片。它比图片更复杂，因为字体可以通过三种形式提供：

1. **lv_font_conv `.c` 替换** —— 上传由 `lv_font_conv` 生成的原始 C 文件
2. **预先序列化的 `.fnt` 数据块** —— 上传由 `ttf_to_fnt.py` / `font_c_to_fnt.py` 生成的 `.fnt` 文件
3. **在浏览器中从 TTF/WOFF/OTF 转换** —— 填写“Convert from TTF/WOFF…”面板并点击 **Convert & stage**

#### 槽位大小反馈（`fontFitLabel`）

对于通过 SD 卡打补丁的方式，生成的 `.fnt` 数据块必须能放入**已刷写**分区中预留的槽位内。如果放不下，补丁就无法通过 SD 卡应用 —— 只有完整重建 `ui_resources.bin`（通过“Generate all”）才行，因为它会重新计算槽位大小。`fontFitLabel()` 函数以可视化的方式呈现这一区别：

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### TTF 转换面板

该面板使用原始生成参数（默认 `.c` 中的 `Opts:` 注释）预填充，提供以下选项：

- **Size (px)** — 可自由调整；转换后工具会报告 blob 大小与槽位大小的对比
- **bpp** — 1 / 2 / 4 / 8
- 最多 **2 个源行**，每行包含：
  - 一个“保留随附的 `<font>`”复选框（用于 `defaults/` 中已包含的字体）
  - 一个用于替换 TTF/OTF/WOFF 的文件上传项
  - 一个 Unicode 范围字段（例如 `32-126,176,192-253`）

对于在 `defaults/` 中发现的任何附加字体文件（例如图标字体），会提供可选的第二行，
使用户能够将符号字形合并到任意字体中。

---

## 数据流图

### Colors 选项卡：编辑 → 导出 / 应用

```mermaid
flowchart TD
    A([打开 UI Studio]) --> B[加载 theme-1.ini 默认值\n来自 docs/ui_resources/]
    B --> C[渲染 26 个令牌行\n颜色选择器 + 透明度 + 十六进制]
    C --> D{用户操作}

    D -- 导入 .ini --> E[POST /api/colors/import\n解析 configparser]
    E --> F[填充所有令牌输入框]
    F --> C

    D -- 编辑令牌 --> G[同步颜色选择器 + 透明度% + 十六进制\n通过 postMessage 发送至预览 iframe]
    G --> C

    D -- 导出 .ini --> H[POST /api/export\n规范化为 0xRRGGBBAA]
    H --> I([下载 esp3dtheme.ini])

    D -- 保存到套件 --> J[POST /api/kit/theme_ini\nmerge into custom/esp3dtheme.ini]
    J --> K([调色板已暂存，供 Generate all 使用])
```

### 图片选项卡：覆盖 → 补丁

```mermaid
flowchart TD
    A([选择套件文件夹]) --> B[GET /api/kit/resources\n解析清单 JSON]
    B --> C[渲染图像网格\n加载默认缩略图]
    C --> D{用户操作}

    D -- 上传 .png --> E[POST /api/kit/override\n保存至 kit/custom/source_file.png]
    E --> F[更新缩略图预览\n状态：Custom]

    D -- 生成补丁 --> G[POST /api/kit/generate_one\n子进程：generate_single_resource.py image]
    G --> H([下载 name.bin])

    D -- 清除覆盖 --> I[DELETE /api/kit/override\n删除 kit/custom/source_file.png]
    I --> J[状态：默认]
```

### 字体选项卡：转换 → 补丁

```mermaid
flowchart TD
    A([选择套件文件夹]) --> B[GET /api/kit/resources\nparse font Opts: comments]
    B --> C[Render font grid\npre-fill size/bpp/ranges]
    C --> D{用户操作}

    D -- 上传 .c 或 .fnt --> E[POST /api/kit/override\ncheck slot fit if .fnt]
    E --> F[状态：Custom + 槽位适配标签]

    D -- 从 TTF 转换 --> G[POST /api/kit/convert_font\nsubprocess: ttf_to_fnt.py]
    G --> H[已保存为 custom/stem.fnt]
    H --> I[返回槽位适配反馈 + 日志尾部]

    D -- 生成补丁 --> J[POST /api/kit/generate_one\nsubprocess: generate_single_resource.py font]
    J --> K([下载 name.fnt])

    D -- 清除覆盖 --> L[DELETE /api/kit/override\ndelete .fnt 和/或 .c]
    L --> M[状态：默认]
```

### 完整重建流程

```mermaid
flowchart TD
    Start([所有自定义内容均已暂存于 kit/custom/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/ 目录\n非空？}

    B -- 是 --> C["子进程：build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- 否 --> D["子进程：build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{退出码为 0\n且输出存在？}
    D --> E

    E -- 是 --> F([下载 ui_resources.bin])
    E -- 否 --> G([返回错误：脚本的 stdout/stderr])
```

---

## REST API 参考

### 颜色端点（app.py）

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| `GET` | `/` | — | HTML 页面（index.html，含默认 token） |
| `GET` | `/preview/<filename>` | — | 来自 `standalone/` 的静态文件 |
| `GET` | `/resources/<filename>` | — | 来自仓库 `resources/` 的静态文件 |
| `POST` | `/api/colors/import` | multipart `file`（`.ini`） | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | `esp3dtheme.ini` 附件 |

### 套件端点（kit_api.py —— 前缀 `/api/kit`）

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }`（原生操作系统文件夹选择器） |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | 原始文件（PNG 或 `.c` 文本） |
| `POST` | `/override` | multipart `path`、`kind`、`source_file`、`file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | `.bin` 或 `.fnt` 附件 |
| `POST` | `/convert_font` | multipart `path`、`source_file`、`size`、`bpp`、`file0/1`、`ranges0/1`、`default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | `ui_resources.bin` 附件 |

---

## 颜色值格式

所有颜色值都使用 [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) 中定义的 `0xRRGGBBAA` 格式：

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

工具的配色输入框（`<input type=color>`）仅暴露 RGB 部分。单独的 alpha 百分比滑块控制 `AA` 字节。`hex` 输入框接受完整的 `0xRRGGBBAA` 字符串，并且是导出时使用的唯一真实来源。

**转换链**（双向）：

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## 字体槽大小与补丁兼容性

单个 SD 补丁应用于**已刷写**的 `ui_resources.bin`，其槽大小是固定的。超出为其预留槽大小的字体 `.fnt` 数据块无法作为补丁应用——但它对于完整重建（槽大小会根据实际大小重新计算）仍然有效。

```mermaid
graph LR
    A["已生成 .fnt blob"] --> B{blob_size 与 slot_size 匹配吗？}
    B -- 是 --> C["SD 补丁成功\n将 name.fnt 复制到 SD 卡根目录"]
    B -- 否 --> D["对于 SD 补丁来说太大\n请使用 Generate all → 烧写 ui_resources.bin"]
    B -- "slot_size = 0" --> E["预置槽清单：\n必须完全匹配"]
```

`slot_size` 字段来自 manifest JSON。值为 `0` 表示该 kit 是在引入基于槽位的可补丁性之前构建的；在这种情况下，blob 必须与存储的 `data_size` 完全匹配。

---

## 运行 UI Studio

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**依赖项**：Flask（服务器）、tkinter（可选——用于 Images/Fonts kit 栏的原生操作系统文件夹选择器）。

若要通过 Fonts 选项卡进行字体转换，还须在此 Python 环境中安装该 kit 的 `requirements_font_tools.txt` 依赖项（`freetype-py`、`fonttools`）。无需 Node.js 或 `lv_font_conv`。

---

## 与相关模块的关系

```mermaid
graph TD
    Studio["tools_ui_studio\n(this module)"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - binary format\ntheme_palette.md - token reference\nui_style_guide.md - LVGL usage"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - partition reader\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "通过 shell 调用 kit 中的副本" --> BuildScripts
    Studio -- "通过 shell 调用 kit 中的副本" --> ResourceGen
    Studio -- "从……读取默认值" --> UiResourcesDocs
    Studio -- "生成由……使用的产物" --> UICore

    BuildScripts -- "将脚本打包到 kit/" --> Studio
    ResourceGen -- "将脚本打包到 kit/" --> Studio
```

每个 `ui_resources_kit/` 内捆绑的脚本都是副本（在 kit 构建时由 [tools_build_scripts](tools_build_scripts.md) 中的 `package_user_resources_kit.py` 打包而来），它们源自仓库的 `tools/build_scripts/` 和 `tools/fonts|images/` 脚本。UI Studio 始终调用 **kit 自身的副本**，而绝不会调用仓库中的原始脚本，因此该工具保持自包含，最终用户的机器上无需完整克隆仓库即可使用。

---

## 关键设计决策

| 决策 | 理由 |
|---|---|
| 本地 Flask 服务器（而非桌面应用） | 可在任何操作系统上运行，无需原生 GUI 框架；浏览器提供了丰富的界面，且没有额外的桌面依赖 |
| Images/Fonts 以 kit 为中心 | kit 会解析所有变体特定的路径并包含全部脚本；UI Studio 无需了解开发板配置或构建系统 |
| `custom/` 位于用户的 kit 目录内 | 自定义内容可跨会话保留，并且在工具之外也可见、可管理；没有隐藏的应用状态 |
| 所有转换都通过子进程完成 | 避免重复实现二进制格式或字体渲染逻辑；kit 脚本的错误会原样呈现 |
| Colors 选项卡直接读取仓库的 `docs/ui_resources/` | 仓库中的默认值是权威来源；工具本身不做重复 |
| 使用 `postMessage` 实现实时预览 | iframe 加载的是用于设计校验的同一份模拟器 HTML；token 变更无需重新加载页面即可推送 |
| `.fnt` 覆盖优先于 `.c` | 与 `build_ui_resources_from_manifest.py` 保持一致；预先序列化的 blob 会跳过对 C 源码的重新解析，与刷写流程自身的优先级规则相符 |
| `theme_ini` 合并各节 | 允许用户在多次独立的编辑会话中自定义主题 1–4，最终合并为单个 `custom/esp3dtheme.ini`，供 "Generate all" 使用 |
