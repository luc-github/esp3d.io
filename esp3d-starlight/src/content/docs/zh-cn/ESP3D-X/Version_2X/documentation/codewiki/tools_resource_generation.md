---
title: "工具：资源生成"
---

# 工具：资源生成

面向开发者的离线工具，用于生成、转换和校验固件在运行时使用的三类 UI 资源：
**字体**、**图像**和**语言包**。

这些脚本运行在主机 PC 上，而不是 ESP32 上。它们生成二进制产物，这些产物要么被刷写到
`ui_resources` 分区内，要么通过
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) 中记录的 SD 卡更新流程部署。

---

## 模块概述

```
tools/
├── fonts/                        # Font conversion tools
│   ├── font_c_to_fnt.py          # LVGL .c  → .fnt blob (cross-check path)
│   └── ttf_to_fnt.py             # TTF/OTF  → .fnt blob (primary authoring path)
├── images/                       # Image conversion tools
│   └── image_c_to_bin.py         # LVGL image .c → .bin (cross-check path)
├── images_converter/             # Snapshot diagnostic tools
│   ├── raw2png.py                # Single ESP32 .raw snapshot → PNG
│   └── raws2pngs.py              # Batch wrapper around raw2png.py
└── language_packs/               # Localisation tooling
    ├── audit_translations.py     # Detect unused / undefined translation IDs
    └── build_template.py         # Generate template.lng from *_defs.inc
```

三类工具族，三类资源：

| 工具族 | 资源类型 | 运行时使用者 |
|--------|-----------|-----------------|
| `fonts/` | `.fnt` 二进制数据块 | `esp3d_resources.cpp` → LVGL 字体加载器 |
| `images/` + `images_converter/` | `.bin` 图像 / PNG 快照 | UI 图标；屏幕快照调试 |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## 架构

```mermaid
graph TD
    subgraph Host["主机 PC 工具（tools_resource_generation）"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n（FreeType + fontTools）"]
            font_c_to_fnt["font_c_to_fnt.py\n（lv_font_conv 交叉校验）"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n（LVGL .c → .bin）"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n（ESP32 快照 → PNG）"]
            raws2pngs["raws2pngs.py\n（批处理封装）"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n（→ template.lng）"]
            audit_translations["audit_translations.py\n（代码库审计）"]
        end
    end

    subgraph BS["tools/build_scripts（同级模块）"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n（主流程）"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["源素材"]
        TTF["TTF / OTF / WOFF\n字体文件"]
        LV_C_FONT["lv_font_conv .c\n字体文件"]
        LV_C_IMG["LVGL 图像 .c\n文件"]
        RAW_FILES["ESP32 .raw\n快照文件"]
        DEFS_INC["*_defs.inc\n翻译宏"]
        SRC_CODE["C++ 源文件\n（ESP3DLabel:: 用法）"]
    end

    subgraph FW["固件 / 分区"]
        FNT_BLOB[".fnt blob\n（ui_resources 分区）"]
        BIN_BLOB[".bin 镜像 blob"]
        LNG_TEMPLATE["template.lng\n（随套件附带）"]
        LNG_PACK[".lng 语言包\n（SD 卡 / 闪存）"]
        PNG_OUT["PNG 图像\n（调试查看）"]
    end

    TTF --> ttf_to_fnt
    LV_C_FONT --> font_c_to_fnt
    LV_C_FONT --> lv_font_c_parser

    lv_font_c_parser --> font_c_to_fnt
    lv_font_c_parser --> ttf_to_fnt
    font_blob --> font_c_to_fnt
    font_blob --> ttf_to_fnt

    font_c_to_fnt --> FNT_BLOB
    ttf_to_fnt --> FNT_BLOB
    FNT_BLOB --> generate_resources

    LV_C_IMG --> img_c_to_bin
    img_c_to_bin --> BIN_BLOB

    RAW_FILES --> raw2png
    raw2png --> PNG_OUT
    raws2pngs --> raw2png

    DEFS_INC --> build_template
    DEFS_INC --> audit_translations
    SRC_CODE --> audit_translations
    build_template --> LNG_TEMPLATE
    LNG_TEMPLATE --> LNG_PACK

    pkg_kit --> LNG_TEMPLATE
```

---

## 组件分组

### 1. 字体工具（`tools/fonts/`）

生成 `.fnt` 二进制数据块，这些数据块注册在 `ui_resources`
分区中，并在运行时由 `esp3d_resources.cpp` 加载。
数据块格式规范见 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)，
端到端工作流程见 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

两个工具通过 [tools_build_scripts.md](tools_build_scripts.md) 中的共享库对，
使用相同的输出格式：

| 共享库 | 作用 |
|------------|------|
| `lv_font_c_parser.py` | 将 `lv_font_conv` 生成的 `.c` 文件解析为 `ParsedFont` 结构体 |
| `font_blob.py` | 将 `ParsedFont` 序列化为二进制 `.fnt` 数据块 |

这些工具会自动定位这些文件：先在
`tools/build_scripts/` 中查找，然后回退到同一目录（由
`package_user_resources_kit.py` 生成的扁平 `ui_resources_kit` 布局）。

#### `font_c_to_fnt.py` — LVGL C → .fnt

将已有的 `lv_font_conv` 生成的 `.c` 文件**直接**转换为
`.fnt` 数据块，无需清单条目或 Node.js 工具链。它的主要用途
是作为与 `ttf_to_fnt.py` 对照的**交叉校验参考**。

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**流程：**

```mermaid
flowchart LR
    A[".c 文件\n（lv_font_conv 输出）"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\n结构体"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E[".fnt 二进制数据块"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

纯 Python 实现的 TTF/OTF/WOFF → `.fnt` 转换器，使用 **FreeType** 进行栅格化，使用 **fontTools** 处理 GPOS 字距调整。无需 Node.js 或 `lv_font_conv`。支持将多个源字体合并为单个输出（例如 Orbitron 用于文字字形 + FontAwesome 用于图标字形）。

```bash
# Single font
python ttf_to_fnt.py --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# Merged: icon subset from a second font in the same .fnt
python ttf_to_fnt.py --size 14 --bpp 4 \
    --font Orbitron-Bold.ttf   --range "32-126,176,192-253" \
    --font FontAwesome.woff    --range "61451,61452,61787" \
    --out orbitron_14.fnt
```

关键实现细节已与 `lv_font_conv` 逐字节校验一致：

| 细节 | 实现 |
|--------|---------------|
| FreeType 加载标志 | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| 步进宽度 | `linearHoriAdvance / 65536 * 16`（未微调，1/16 像素定点数） |
| `line_height` / `base_line` | 由渲染后的墨迹范围推导，而非字体面度量值 |
| `underline_position/thickness` | 设计单位度量值，向零截断 |
| Cmap 拆分 | 从 `lv_font_conv` 的 `cmap_build_subtables.js` 移植的 DP 算法 |
| 字距调整来源 | 通过 fontTools 读取 GPOS PairPos Format 1 与 2（而非旧版 `kern` 表） |
| 字形打包 | 紧凑行，字形起始处字节对齐（`stride=1`、`align=1`） |
| 多字体合并 | 对于重复码点，靠前的 `--font` 参数优先；字形 ID 为全局编号，按码点排序 |

**流程：**

```mermaid
flowchart TD
    A["源字体\n(TTF/OTF/WOFF)\n+ 码点范围"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(打包采样)"]
    B --> D["GlyphDsc 列表"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["kern_pairs 字典\n(缩放到像素)"]
    D --> G["_split_cmap_blocks()\nDP：字节最小划分\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["CmapEntry 列表"]
    C & D & H & F --> I["ParsedFont\n结构体"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K[".fnt 二进制 blob"]
```

---

### 2. 图像工具（`tools/images/`）

#### `image_c_to_bin.py` — LVGL 图像 .c → .bin

将 LVGL 的 `lv_image_dsc_t` `.c` 文件转换为 12 字节头 + 原始像素数据的
`.bin`，也就是 `LVGLImage.py --ofmt BIN` 会生成的结果。使用场景：
将已提交的 `.c` 图标与其源 PNG 进行**差异比对**，而无需重新运行
完整的图标处理流程。

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**二进制头布局（12 字节，小端序）：**

```
Offset  Size  Field
  0       1   magic  = 0x19
  1       1   cf     (color format code, see table below)
  2       2   flags  (u16)
  4       2   w      (u16, pixels)
  6       2   h      (u16, pixels)
  8       2   stride (u16, bytes per row)
 10       2   reserved
 12       ?   raw pixel data (palette + pixels for indexed; pixels only otherwise)
```

支持的 `LV_COLOR_FORMAT_<NAME>` 取值：
`UNKNOWN`、`RAW`、`RAW_ALPHA`、`L8`、`I1`–`I8`、`A1`–`A8`、`ARGB8888`、
`XRGB8888`、`RGB565`、`ARGB8565`、`RGB565A8`、`RGB888`。

---

### 3. 图像转换工具（`tools/images_converter/`）

这些工具用于处理固件在运行时捕获（通过出厂应用或调试钩子触发）、并以
`.raw` 文件形式存储在 SD 卡上的**屏幕快照**。捕获端参见各开发板对应的
出厂 `gfx.c` 文件中的 `gfx_snapshot_begin` / `gfx_snapshot_end`。

#### `raw2png.py` — 单个快照转换器

`ESP32RawConverter` 封装了完整的转换流程；`main()` 提供命令行界面。

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**ESP32 RAW 文件格式：**

```
Offset  Size  Field
  0       4   Signature: b'E3D\x00'
  4       4   Width   (uint32 LE)
  8       4   Height  (uint32 LE)
 12       4   Format  (uint32 LE): 0 = RGB565, 1 = RGB888
 16       4   Reserved
 20       ?   Pixel data
              RGB565: 2 bytes/pixel  → total = w × h × 2
              RGB888: 4 bytes/pixel  → total = w × h × 4
```

**RGB565 → RGB888 转换：**

```mermaid
flowchart LR
    A["RGB565\nuint16 numpy 数组"] --> B["位提取\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["位扩展\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["numpy 堆叠\nHxWx3 uint8"]
    D --> E["PIL 图像\n→ PNG"]
```

#### `raws2pngs.py` — 批处理器

`BatchRawProcessor` 会为在配置的输入目录中找到的每个 `.raw` 文件，
将 `raw2png.py` 作为子进程调用。

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**预期的目录结构：**

```
working_dir/
├── raw/         ← input .raw files (copied from SD card)
│   ├── snap_001.raw
│   └── snap_002.raw
├── png/         ← output PNGs (auto-created)
│   ├── snap_001.png
│   └── snap_002.png
├── raw2png.py
└── raws2pngs.py
```

---

### 4. 语言包工具（`tools/language_packs/`）

固件的翻译系统依赖两类产物：

- **`*_defs.inc` 文件** —— 通过 `ESP3D_TR_DEF(label, id, "text")` 宏，
  为每个 `ESP3DLabel` 枚举值定义其默认的英文文本。
- **`.lng` 语言包文件** —— 键值文件（`l_<id>=<translated text>`），
  由 `ESP3DTranslationService` 在运行时加载。

关于运行时架构，请参见 `ESP3DTranslationService`，位于
[Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)。

#### 翻译 ID 范围

| 范围 | 类别 | 源文件 |
|-------|----------|-------------|
| `0 – 499` | 核心 Web 界面翻译 | `esp3d_translations_defs.inc` |
| `500 – 999` | CNC 系统翻译 | `esp3d_system_translations_defs.inc` |
| `1000+` | 目标固件翻译 | `esp3d_target_translations_defs.inc`（每个目标一个） |

> **关于目标范围的说明：** 多个目标 `.inc` 文件可以重复使用相同的
> `1000` 范围 ID 并配以相同的标签/文本，因为一次只编译一个 CNC 目标。
> `build_template.py` 会把所有目标合并进模板（对相同条目去重，
> 对冲突条目报错），因此单个 `.lng` 文件即可服务于任意固件构建。

**a14 标签：** `template.lng` 和 `migration_map.txt` 已使用新标签重新生成，例如 `factory_reboot` / `confirm_factory_reboot`（l_109–110）、滚轮灵敏度标签（`jog_wheel_sensitivity`、`wheel_sens_off/low/medium/high`，l_111–115）、输入溢出与丢行提示（`input_overflow_title`、`input_overflow_msg`、`low_memory_cmd_dropped`、`controller_restarted`、`buffer_full_lines_lost`、`cnc_responses_lost`、`cnc_lines_not_sent`，l_116–122）、单位标签（`unit_per_min`、`unit`，l_561–562）、`probe_tool_change_hint`、`show_all_axes`、`jog_position_unit`（l_563–565）以及 FluidNC 换刀消息（`tool_change_no_atc`、`tool_change_no_atc_m6_off`、`tool_change_reading_config`，l_1007–1009）。

#### `build_template.py` — 生成 `template.lng`

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**流程：**

```mermaid
flowchart TD
    A["*_defs.inc 文件\n（核心 + 系统 + 所有目标）"] --> B["parse_defs_file()\nESP3D_TR_DEF 正则表达式\n跳过 // 注释"]
    B --> C["所有 (label, id, text) 条目\n跨文件合并"]
    C --> D["validate_entries()\n对 ID 范围缺口发出警告"]
    D --> E["generate_template()\n按 ID 排序\n对相同的目标条目去重\n对冲突的 ID 报错"]
    E --> F["template.lng\n[translations] + [info] 段"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**输出的 `template.lng` 结构：**

```ini
[translations]
# Core translations (0-499)
l_0=English
l_1=Settings
...
# System translations (500-999)
l_500=Position
...
# Target translations (1000+)
l_1000=FluidNC
...

[info]
code=<code>
name=<name>
target_slot=<1|2|3>
creator=<creator>
creation_date=<creation_date>
maintainer=<maintainer>
last_update=<last_update>
target_language=<target_language>
target_version=3.0
```

#### `audit_translations.py` — 代码库翻译审计

通过将定义文件与 `main/` 下的所有 C++/C/H 源文件交叉比对，检测四类问题：

| 问题类别 | 说明 | 退出码 |
|------------|-------------|------|
| **未使用** | `ESP3D_TR_DEF` 条目在源码中没有对应的 `ESP3DLabel::xxx` | 0（警告） |
| **未定义** | 源码中存在 `ESP3DLabel::xxx`，但 `.inc` 中缺失 | 1（错误） |
| **重复 ID** | 两个不同的 `ESP3D_TR_DEF` 条目使用相同的数字 ID | 1（错误） |
| **重复文本** | 多个条目使用相同的默认英文文本（可能是有意为之） | 0（信息） |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

扫描器会有意跳过：
- 以 `//`、`/*` 或 `*` 开头的行（注释）
- 以 `#define` 开头的行（宏定义处）
- 标签 `unknown_index` 和 `label`（枚举哨兵值）
- 包含 `ESP3D_TR_DEF` 的行（定义处，而非使用处）

**审计数据流：**

```mermaid
flowchart TD
    A["*_defs.inc 文件"] --> B["parse_all_definitions()\nfind_defs_files() 遍历"]
    B --> C["definitions 字典\nlabel → TranslationDef"]

    D["main/ 源码树\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nESP3DLabel::\\w+ 正则表达式\n跳过注释与宏定义"]
    E --> F["usages 字典\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\n按数字 ID 分组"]
    C --> J["find_duplicate_texts()\n按规范化文本分组"]

    G & H & I & J --> K["generate_report()"]
    K --> L["控制台 / .txt 文件\nexit 0 或 1"]
```

---

## 依赖关系图

```mermaid
graph LR
    subgraph This["tools_resource_generation"]
        ttf["ttf_to_fnt.py"]
        fc2fnt["font_c_to_fnt.py"]
        ic2bin["image_c_to_bin.py"]
        r2p["raw2png.py"]
        r2ps["raws2pngs.py"]
        bt["build_template.py"]
        at["audit_translations.py"]
    end

    subgraph BS["tools_build_scripts"]
        parser["lv_font_c_parser.py"]
        blob["font_blob.py"]
    end

    subgraph Ext["外部 Python 库"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["固件源代码"]
        DEFS["*_defs.inc\n（翻译宏）"]
        SRC["main/ C++ 源代码\n（ESP3DLabel:: 的用法）"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## 与主资源生成流程的集成

这些工具是**编写与调试辅助工具**，不属于自动化构建流程的一部分。它们与主流程的关系见
[tools_build_scripts.md](tools_build_scripts.md)：

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>（build_scripts）
    participant fw as 固件<br/>（ui_resources 分区）

    Note over Dev,fw: 字体制作与验证流程
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt（候选）
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt（由 .c 生成的参考文件）
    Note over Dev: 对两个 .fnt 文件执行 diff，验证字节完全一致

    Note over Dev,fw: 生产构建（自动化，CI）
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: 读取 resources_config.py<br/>使用 lv_font_c_parser + font_blob<br/>处理所有已配置的字体/图片
    gen-->>fw: ui_resources.bin（已烧录到设备）
```

对于语言包：

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as 翻译人员
    participant SD as SD 卡 / 刷写

    Dev->>at: python audit_translations.py
    at-->>Dev: 报告：未使用 / 未定义的 ID
    Note over Dev: 修复 *_defs.inc 或源代码中的错误，并提交

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: 分发 template.lng
    Tr->>Tr: 填写翻译 → fr.lng
    Tr->>SD: 通过 SD 卡更新流程部署
```

---

## 快速参考

### 字体工具

```bash
# TTF → .fnt  (primary authoring path; no Node.js required)
python tools/fonts/ttf_to_fnt.py \
    --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# LVGL .c → .fnt  (cross-check / reference, no Node.js required)
python tools/fonts/font_c_to_fnt.py \
    --c resources/fonts/res_320_240/orbitron_10.c \
    --out orbitron_10_ref.fnt
```

### 图像工具

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### 快照转换器

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### 语言包工具

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## 相关文档

| 文档 | 主题 |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `.fnt` / `.bin` 二进制块格式、`ui_resources` 分区布局、完整构建流程 |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 端到端指南：添加/修改图标和字体，重新生成并刷写分区 |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`、`resources_config.py`、`package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | 颜色令牌系统（同一分区中的另一种资源类型） |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | LVGL 样式系统；生成的图标和字体的应用位置 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DTranslationService` 运行时（语言包使用方） |
