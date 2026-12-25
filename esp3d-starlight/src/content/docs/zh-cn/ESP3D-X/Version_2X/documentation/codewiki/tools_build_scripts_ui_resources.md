---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

**UI 资源构建脚本**模块是完整的工具链，它把原始源资产（PNG 图标、lv_font_conv 的 `.c` 文件、主题调色板 INI 文件、语言包 `.lng` 文件、UI 声音定义 INI）转换为固件在运行时使用的二进制 `ui_resources` 闪存分区。它同时生成固件和最终用户所依赖的全部衍生产物：稳定 ID 的 C 头文件、供下游工具使用的 JSON 清单、SD 卡更新二进制文件，以及自包含的分发包 —— 全部无需手动管理偏移量。

---

## 目录

1. [概述](#1-概述)
2. [架构](#2-架构)
3. [组件参考](#3-组件参考)
   - 3.1 [resources_config.py — 资产注册表](#31-resources_configpy--资源注册表)
   - 3.2 [generate_resources.py — 构建期分区生成器](#32-generate_resourcespy--构建期分区生成器)
   - 3.3 [generate_user_resources.py — SD 卡完整更新构建器](#33-generate_user_resourcespy--sd-卡完整更新构建器)
   - 3.4 [generate_single_resource.py — 单个槽位修补器](#34-generate_single_resourcepy--单个槽位修补器)
   - 3.5 [build_ui_resources_from_manifest.py — 独立清单构建器](#35-build_ui_resources_from_manifestpy--独立清单构建器)
   - 3.6 [package_user_resources_kit.py — 套件打包器](#36-package_user_resources_kitpy--套件打包器)
4. [分区二进制格式](#4-分区二进制格式)
5. [资源组系统](#5-资源组系统)
6. [资源 ID 系统](#6-资源-id-系统)
7. [开发板覆盖系统](#7-开发板覆盖系统)
8. [数据流：构建流水线](#8-数据流构建流水线)
9. [数据流：SD 更新机制](#9-数据流sd-更新机制)
10. [分区布局算法](#10-分区布局算法)
11. [生成的 C 头文件](#11-生成的-c-头文件)
12. [用法参考](#12-用法参考)
13. [依赖与关系](#13-依赖与关系)

---

## 1. 概述

固件的整个 UI 都由存放在专用 `ui_resources` 闪存分区中的资产渲染而成 —— 图标、字体、主题颜色调色板、语言包以及 UI 声音定义。本模块包含全部 Python 工具，用于：

- **定义**哪些资产存在，以及哪些固件/传输方式的组合会包含它们（`resources_config.py`）。
- 在固件编译时**构建**二进制分区（`generate_resources.py`）。
- 在不改动仓库的情况下，用用户提供的 PNG/字体覆盖文件**重建**分区（`generate_user_resources.py`、`build_ui_resources_from_manifest.py`）。
- **修补**单个图标或字体槽位，而无需重新刷写整个分区（`generate_single_resource.py`）。
- 从构建产物中**打包**出自包含的最终用户套件（`package_user_resources_kit.py`）。

固件通过稳定的 16 位 djb2 ID 在分区自身的二进制目录中查找来解析每个资源 —— 没有编译进固件的偏移量 —— 因此分区布局可以在不同构建之间变化，而无需重新编译固件。

> **另请参阅：**
> - [UI 资源开发参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) —— 二进制格式细节、`esp3d_resources.h/.cpp` API、分区表。
> - [UI 资源指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) —— 修改图标/字体、重新生成与刷写的分步工作流。
> - [主题调色板参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) —— 26 个语义颜色标记及其作用。
> - [构建管理脚本](tools_build_scripts_build_management.md) —— 统筹本模块的 `build_mgr.py`。

---

## 2. 架构

```mermaid
graph TD
    RC["resources_config.py\n(资源注册表)"]
    GR["generate_resources.py\n(构建时生成器)"]
    GUR["generate_user_resources.py\n(SD 全量更新构建器)"]
    GSR["generate_single_resource.py\n(单槽位补丁工具)"]
    MAN["build_ui_resources_from_manifest.py\n(独立清单构建器)"]
    PKG["package_user_resources_kit.py\n(套件打包器)"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["固件\n(main/display/)"]
    GR -->|"ui_resources_*.bin"| FLASH["Flash 分区\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["SD 卡根目录\n(全量更新)"]
    GSR -->|"*.bin / *.fnt"| SDRES["SD 卡 /esp3dres/\n(槽位补丁)"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["可分发套件文件夹"]

    subgraph Deps["共享辅助模块（同一目录）"]
        LFP["lv_font_c_parser.py"]
        FB["font_blob.py"]
        TP["theme_palettes.py"]
        LP["lang_packs.py"]
        SDF["sound_defs.py"]
        LVGL["LVGLImage.py\n(LVGL 组件)"]
    end

    GR --> Deps
    GUR --> Deps
    MAN --> Deps
    GSR --> LFP
    GSR --> FB
```

---

## 3. 组件参考

### 3.1 `resources_config.py` — 资源注册表

**文件：** `tools/build_scripts/resources_config.py`

**用途：** `ui_resources` 分区中所有图像和字体资源的唯一可信来源。它定义了存在哪些资源、它们的源文件位于何处、使用哪种 LVGL 格式，以及由哪个固件/传输组控制其是否被包含。

#### 数据结构

**`ImageConfig`**

```python
@dataclass
class ImageConfig:
    resource_subdir: str          # subfolder under resources/<resolution>/
    source_file:     str          # PNG filename
    format_type:     str          # LVGL color format ('I4', 'RGB565', ...)
    group:           str          # inclusion group (see §5)
    output_name:     Optional[str] = None  # override output symbol name
```

**`FontConfig`**

```python
@dataclass
class FontConfig:
    source_file:     str          # .c filename (lv_font_conv output)
    group:           str          # inclusion group
    output_name:     Optional[str] = None  # override output symbol name
```

`.c` 文件由 `lv_font_c_parser.py` 解析（而非编译），再由 `font_blob.py` 重新序列化为位置无关的 blob 格式——构建时不依赖编译器工具链。

#### 资源清单

| 列表 | 数量 | 覆盖的组 |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`, `cnc`, `fluidnc`, `grblhal`, `grbl`, `wifi`, `bt`, `sound`, `light`, `emulation` |

**已定义的字体：**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

**图片分组（示例）：**

| 分组 | 示例图片 |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`、`read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`、`M4_b`、`Alarm_s`、`Home_s`、`Jog_s`、`Hold_feed_b`、`Soft_reset_b`、`Status_query_b`、… |
| `shared` | `Settings_m`、`Files_m`、`back_b`、`Ok_b`、`Lock_b`、`Edit_b`、`Play_b`、`Stop_b`、… |
| `wifi` | `Wifi_s`、`No_wifi_s`、`Connect_telnet_b`、`scan_wifi_b`、`scan_server_b` |
| `bt` | `bluetooth_m`、`bluetooth_ble_m`、`Connect_bt_b`、`Disconnect_bt_b`、`scan_m`（在 a14 中从 `shared` 移出：仅设置屏幕的蓝牙场景使用它） |
| `sound` | `sound_m`、`no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`、`Arrow_down_b`、`Snowflake_mini_b`、`Code_mini_b`、… |

#### 分组选择功能

```python
GROUPS_ALWAYS = {"shared", "sound", "light", "emulation"}

GROUPS_BY_FW = {
    "fluidnc": {"fluidnc", "cnc"},
    "grblhal": {"grblhal", "cnc"},
    "grbl":    {"grbl", "cnc"},
}

GROUPS_BY_TRANSPORT = {
    "wifi":      {"wifi"},
    "bt":        {"bt"},
    "bt_serial": {"bt"},
    "bt_ble":    {"bt"},
    "serial":    set(),
}

def active_groups(fw: str, transport: str) -> set:
    groups = set(GROUPS_ALWAYS)
    groups |= GROUPS_BY_FW.get(fw, set())
    groups |= GROUPS_BY_TRANSPORT.get(transport, set())
    return groups
```

---

### 3.2 `generate_resources.py` — 构建期分区生成器

**文件：** `tools/build_scripts/generate_resources.py`

**用途：** 在固件编译时将源资源转换为完整的 `ui_resources` 二进制分区以及所有派生的 C 头文件。由各开发板的 `build_scripts/common.py` 在 `idf.py build` 期间调用。

#### 关键函数

| 函数 | 说明 |
|----------|-------------|
| `main()` | CLI 入口；协调所有阶段 |
| `parse_variant(variant)` | 解析 `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | 调用 `LVGLImage.py --ofmt BIN`，返回原始字节 |
| `parse_lvgl_bin_header(data)` | 读取 12 字节的 LVGL 9.x 图像二进制头 |
| `resolve_board_source(board_root, rel_path, default)` | 路径解析，开发板覆盖优先 |
| `read_ui_resources_partition_size(csv_path)` | 从 `partitions_*.csv` 读取分区预算 |
| `djb2_id(name)` | 由小写 djb2 哈希生成稳定的 `uint16_t` ID |
| `make_variant_key(transport, fw)` | 无冲突的 12 字节 ASCII 分区头键 |
| `check_id_collisions(names, kind)` | 若两个名称共用同一个 16 位 djb2 ID 则中止构建 |
| `align4(offset)` | 向上取整到 4 字节边界 |
| `symbol_name(name)` | 用于生成 C 符号：`"ok_b"` → `"OK_B"` |

#### 处理阶段

```mermaid
flowchart TD
    A["解析 CLI：--variant、--resolution\n加载 resources_config.py\n从 CSV 读取分区大小"]
    B["筛选 IMAGES 和 FONTS\n按 active_groups(fw, transport)"]
    C["阶段 1：转换 PNG\n用 LVGLImage.py 将每张图转为 .bin\n剥离 12 字节 LVGL 头得到 pixel_data"]
    D["阶段 2a：序列化字体\nlv_font_c_parser.py 解析 .c\nfont_blob.py 生成 FNT1 blob"]
    E["阶段 2b：构建主题调色板\nload_default_palettes(themes_default.ini)\n若存在则应用板级覆盖\nbuild_palette_blob() x 4 个主题"]
    F["阶段 2c：加载语言包\nload_lang_packs(resources/lang/)\n始终预留 3 个固定槽位"]
    F2["阶段 2b'：构建声音 blob\nload_default_sounds(sounds_default.ini)\n若存在则应用板级 sounds/esp3dsound.ini\nbuild_sound_blob()"]
    G["阶段 3：计算布局\n图片：紧凑排列\n字体：等宽填充槽位\n语言、调色板、声音：固定预留槽位\n末尾为 96 字节构建尾部"]
    H["阶段 4：组装二进制\nESP3 头 + 目录 + 数据段\n填充至分区大小 + 构建尾部"]
    I["写出输出：\nui_resources_*.bin\nesp3d_ui_offsets.h 到 main/display/\nesp3d_theme_palettes.h 到 main/display/\nesp3d_lang_packs.h 到 main/display/\nesp3d_sound_defaults.h 到 main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### 输出

| 输出文件 | 目标位置 | 使用者 |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | 刷写编程器 |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | 固件 C++（图像/字体 ID、X 宏） |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | 固件 C++（回退调色板值） |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | 固件 C++（语言槽 ID） |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | 固件 C++（声音数据块 ID、内置回退声音） |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`、`package_user_resources_kit.py` |

#### 操作模式

| 模式 | 条件 | 行为 |
|------|-----------|----------|
| **常规构建** | 提供 `--partition-csv`（此时 `--build-name` 为必填） | 强制执行分区大小限制；字体获得等大的填充槽，吸收所有剩余空间；二进制文件被填充到整个分区大小，并以构建尾部数据结束 |
| **大小估算** | 省略 `--partition-csv` | 不强制执行大小限制；字体紧凑打包；计算尾部大小；打印紧凑适配大小和建议大小（+10%/8 KB，舍入到 4 KB） |

#### 构建尾部数据（a14）

分区二进制文件的最后 96 字节标识了它所属的确切构建：`'ESPB'` 魔数（4 字节）、构建名称（60 字节，以 null 填充）、固件版本（32 字节，以 null 填充）。构建名称就是通过 `--build-name` 传入的安装器变体名称（每个开发板的 `build_scripts/common.py` 都会传入 `build_config_name()`，例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`）。版本号是从 `main/core/includes/esp3d_version.h` 读取的 `ESP3D_X_VERSION`（`read_fw_version()`）。这部分空间取自字体槽位的余量，因此布局中的其他内容都不会移动。`esp3d_ui_offsets.h` 中会加入 `#define RESOURCES_BUILD_NAME "<build name>"`。

头部中的变体键无法区分开发板、分辨率或发布版本，而尾部数据可以。在使用 SD 卡更新时，固件要求文件的大小恰好等于分区大小，并且其尾部数据中的名称和版本与 `RESOURCES_BUILD_NAME` 和 `ESP3D_X_VERSION` 匹配；否则固件会拒绝该更新，并把文件重命名为 `ui_resources.bad`（`main/modules/update/esp3d_update_service.cpp` 中的 `executeResourcesUpdate()`）。该布局在 `build_ui_resources_from_manifest.py`（独立的 kit 脚本）中有重复定义：请保持两者同步。

#### CLI 用法

```bash
# Normal build with partition size enforcement
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal

# With board-level asset overrides
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --build-name <installer variant name> \
    --board-resources boards/pibot_pendant_v1_0/resources \
    --out build/4mb_bt_fluidnc/

# Estimate partition size for a new board (no CSV required)
python tools/build_scripts/generate_resources.py \
    --variant 8mb_serial_fluidnc \
    --resolution res_800_480

# List known variants
python tools/build_scripts/generate_resources.py --list-variants

# Dry run: show which images would be included without converting
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 --dry-run
```

### 3.3 `generate_user_resources.py` — SD 卡完整更新构建器

**文件：** `tools/build_scripts/generate_user_resources.py`

**用途：** 生成用于 SD 卡分发的 `ui_resources.bin`，并将用户提供的 PNG/字体/主题覆盖内容应用到仓库默认资源之上。输出文件名与固件在 SD 卡根目录扫描的名称完全一致。

#### 覆盖项解析

对于每个资源，脚本首先在 `--overrides` 中按文件名查找匹配项；若未找到，则回退到仓库的 `resources/` 目录树。字体覆盖项既可以是替换用的 `.c` 文件（lv_font_conv 的输出），也可以是预先序列化的 `.fnt` 数据块——优先尝试按主干名匹配（先 `orbitron_14.fnt`，再 `orbitron_14.c`）。

```mermaid
flowchart LR
    OVR["--overrides/\n（用户文件）"]
    DEF["resources/\n（仓库默认值）"]

    OVR -->|"文件名匹配"| PICK["使用覆盖"]
    OVR -->|"无匹配"| DEF
    DEF --> PICK2["使用仓库默认值"]
```

#### 覆盖类型

| 资源类型 | 覆盖格式 | 查找键 |
|------------|----------------|------------|
| 图像 | `.png` | 来自 `ImageConfig` 的 `source_file` |
| 字体 | `.fnt`（预序列化的二进制块） | `<stem>.fnt` —— 优先尝试 |
| 字体 | `.c`（lv_font_conv） | 来自 `FontConfig` 的 `source_file` |
| 主题 | `esp3dtheme.ini` | 固定文件名；部分覆盖内容合并到默认值上 |
| 语言 | `*.lng` | 按目标槽位编号匹配 |
| 声音 | `esp3dsound.ini` | 固定文件名；部分覆盖内容合并到 `resources/sounds/sounds_default.ini` |

#### 与 `generate_resources.py` 的主要区别

| 方面 | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| 源解析 | 仅 `resources/` 目录树 | 先 `--overrides/`，再 `resources/` |
| 分区大小 | 来自 `--partition-csv`（必需） | 来自 `--partition-csv`（必需） |
| 构建名称 | `--build-name`（与 `--partition-csv` 一起使用时必需） | `--build-name`（必需）：刷写到设备上的变体 |
| 输出名称 | `ui_resources_{mem}MB_{transport}_{fw}.bin` | 始终为 `ui_resources.bin` |
| C 头文件 | 写入并复制到 `main/display/` | 不写入 |
| JSON 清单 | 写入 | 不写入 |
| 开发板覆盖 | `--board-resources` 标志 | 不适用（用户的 `--overrides` 承担此角色） |

#### `symbol_name(name)` 辅助函数

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

将形如 `"ok_b"` 的资源名称转换为 `"OK_B"`。`generate_resources.py` 中也有同样的辅助函数；这里的副本用于用户构建时的详细输出标签。

#### 命令行用法

```bash
# Rebuild stock binary for a variant (no overrides)
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# With custom icons and a custom font
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# Dry run: show which files are overridden before converting
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --overrides ~/my_icons/ --dry-run
```

---

### 3.4 `generate_single_resource.py` — 单个槽位修补器

**文件：** `tools/build_scripts/generate_single_resource.py`

**用途：** 为 `/esp3dres/` SD 卡机制生成单个资源的补丁文件。无需重新刷写整个分区 —— 固件会针对分区目录校验该补丁，并只就地写入发生变化的槽位。

#### 子命令

| 命令 | 输出 | SD 卡路径 | 固件操作 |
|---------|--------|--------------|-----------------|
| `list` | 控制台列表 | — | — |
| `image` | 带 `ESPI` 头的 `<name>.bin` | `/esp3dres/<name>.bin` | 校验 ID 与大小，写入像素数据，重命名为 `.ok`/`.bad` |
| `font` | 带 `ESPF` 头的 `<name>.fnt` | `/esp3dres/<name>.fnt` | 校验 ID 与 blob 大小（对比 slot_size），写入 blob，重命名为 `.ok`/`.bad` |

#### 补丁文件头

**图像补丁头（`ESPI`，20 字节，小端序）：**

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | 图像名称的 djb2 哈希 |
| cf | `u8` | LVGL 颜色格式字节 |
| reserved | `u8` | 0 |
| w | `u16` | 宽度（像素） |
| h | `u16` | 高度（像素） |
| stride | `u16` | 行跨距（字节） |
| reserved2 | `u16` | 0 |
| data_size | `u32` | 像素数据字节数 |

**字体补丁头（`ESPF`，12 字节，小端序）：**

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | 字体名称的 djb2 哈希 |
| reserved | `u16` | 0 |
| data_size | `u32` | 字体 blob 字节数 |

#### 槽位大小校验

清单中的 `slot_size` 是固件为就地写入所能接受的最大 blob：

- **带 `slot_size` 的清单**：`len(blob) <= slot_size` —— 允许任意大小的自定义字体，最大不超过预留的余量。
- **不带 `slot_size` 的旧版清单**：`len(blob) == data_size` 严格相等 —— 该分区构建时未预留余量。

#### 命令行用法

```bash
# List available resources in a manifest
python tools/build_scripts/generate_single_resource.py list \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate an image patch
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out wifi_client.bin

# Generate a font patch from a lv_font_conv .c file
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14_custom.c \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate a font patch from a pre-serialized .fnt blob
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14.fnt \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
```

---

### 3.5 `build_ui_resources_from_manifest.py` — 独立清单构建器

**文件：** `tools/build_scripts/build_ui_resources_from_manifest.py`

**用途：** 与仓库无关的分区构建器，完全由固件构建时生成的 JSON 清单驱动。**不会**导入 `resources_config.py`。设计为作为 `ui_resources_kit/` 的一部分分发——用户无需克隆仓库。

#### 设计原则

- **无分组逻辑**：清单中已经编码了某一个特定构建完全解析后的资源列表。
- **写入前的合理性检查**：PNG 尺寸会依据清单中的预期值进行校验（需要 Pillow）；字体的 bpp 在序列化前会被验证。不匹配时会以清晰的错误信息中止。
- **根据实际数据块重新计算布局**：与 `generate_resources.py` 使用相同的算法（紧凑图像打包、等长的填充字体槽位），因此在没有覆盖项的情况下运行会生成逐字节完全一致的分区。
- **部分覆盖**：只需提供想要更改的文件；其余内容会从 `--overrides` 回退到 `--defaults`。

#### 来源解析顺序

```mermaid
flowchart LR
    A["清单条目\n(source_file)"]
    OV1["--overrides/stem.fnt\n（预序列化的字体二进制块）"]
    OV2["--overrides/source_file\n（替换用的 .c 或 .png）"]
    DEF["--defaults/source_file\n（套件默认值）"]

    A -->|"字体：先尝试 .fnt 主干名"| OV1
    OV1 -->|"未找到"| OV2
    OV2 -->|"未找到"| DEF
    A -->|"图像：直接使用文件名"| OV2
```

#### 命令行用法

```bash
# Full rebuild with custom overrides
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides my_custom_files/ \
    --out ui_resources.bin

# Validate sources and print plan without writing
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --dry-run

# Point at an external LVGLImage.py when running outside the repo
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --lvgl-image-script /path/to/LVGLImage.py \
    --out ui_resources.bin
```

---

### 3.6 `package_user_resources_kit.py` — 套件打包器

**文件：** `tools/build_scripts/package_user_resources_kit.py`

**用途：** 从已完成的构建中组装一个自包含的分发文件夹。在 `generate_resources.py` 成功后由 `build_mgr.py` 自动调用。

#### 套件内容

```
ui_resources_kit/
├── ui_resources_manifest_*.json          <- from generate_resources.py
├── build_ui_resources_from_manifest.py   <- standalone builder
├── generate_single_resource.py           <- slot patcher
├── lv_font_c_parser.py                   <- font .c parser
├── font_blob.py                          <- font blob serializer
├── theme_palettes.py                     <- palette helpers
├── lang_packs.py                         <- language pack helpers
├── sound_defs.py                         <- sound definitions helpers
├── LVGLImage.py                          <- LVGL image converter
├── ttf_to_fnt.py                         <- TTF to .fnt converter
├── font_c_to_fnt.py                      <- .c to .fnt converter
├── image_c_to_bin.py                     <- .c to .bin converter
├── requirements_font_tools.txt           <- deps for font converters
├── README.md                             <- built from docs/user documentation/ui_resources_customization.md
├── LICENSES/                             <- GPL-3.0.txt, MIT-Feather.txt, OFL-1.1-Orbitron.txt, MIT-LVGL.txt
└── defaults/
    ├── ok_b.png, back_b.png, ...         <- all default PNGs for this variant
    ├── orbitron_10.c, ...                <- all default font .c files
    ├── themes_default.ini                <- default (or board-baked) theme palettes
    ├── sounds_default.ini                <- default (or board-baked) sounds
    ├── en.lng, ...                       <- default language packs (if any)
    └── Orbitron-*.ttf, FontAwesome*.ttf  <- source TTFs (discovered from .c Opts: comments)
```

套件写入 `installer/<variant>/ui_resources_kit/`。自 a14 起：

- `defaults/` 会先被清空，因此上一次打包遗留的文件（从该变体中移除的图片、被移动的许可证）不会被打包进去。
- 套件所再分发的所有内容的许可文本都放在 `LICENSES/` 中（Orbitron 的 OFL 文本已从 `defaults/` 移到此处）。
- 清单必须带有 `build_name` 和 `fw_version`（由 `generate_resources.py --build-name` 写入）；否则打包会中止。`build_ui_resources_from_manifest.py` 同样会拒绝这种旧清单，因为它的输出会被固件拒绝。
- 打包器从 `installer/<variant>/features/<OPTION>.tag` 文件（由 `cmake/postbuild.cmake` 写入）读取该构建的 CMake OPTION。没有 `TFT_UI_SERVICE` 时不会打包任何套件（没有屏幕资源）。

#### 套件 README

`build_readme()` 依据用户文档 `ui_resources_customization.md` 生成针对该套件变体的 README：

- 一个头部，包含固件变体和版本、目标 CNC 固件、CNC 连接方式、闪存大小、屏幕分辨率、语言包，以及在特性标签存在时的 SD 卡槽 / 触摸屏 / 蜂鸣器（是 / 否）。
- 一条警告：该套件仅适用于此变体和此固件版本（否则文件会被重命名为 `ui_resources.bad`）；并且在没有 `SD_CARD_SERVICE` 时，说明手持控制器无法自行应用该文件。
- 用户文档中的标记：`<!-- kit:remove -->` 块会被丢弃；`<!-- kit:images -->` 块会被替换为该变体的图片和字体表格（图片说明取自文档自身的表格；开发板覆盖项会被标注）；`<!-- kit:requires OPTION -->` 块仅在对应的 CMake OPTION 为 ON 时保留（当特性未知时全部保留）。
- 一个致谢与许可章节（Font Awesome、Feather、Orbitron、LVGL、GPL-3.0 下的 ESP3D-X）。

#### 开发板覆盖烘焙

当构建使用了 `--board-resources` 时，开发板的主题覆盖会被**合并进** `defaults/themes_default.ini`，而不是作为独立的覆盖层随套件分发，这样用户看到的就是该开发板自带的外观作为其基线。开发板的 `sounds/esp3dsound.ini` 也以同样方式烘焙进 `defaults/sounds_default.ini`；套件自身的 `esp3dsound.ini` 槽位（位于 `overrides/`）则留给最终用户使用。

```mermaid
flowchart TD
    A["generate_resources.py 运行\n并使用 --board-resources"]
    B{开发板的 themes/esp3dtheme.ini\n是否存在？}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() 写入内置的\ndefaults/themes_default.ini"]
    D["shutil.copy2 将仓库中的 themes_default.ini\n复制到 defaults/themes_default.ini"]
    E["最终用户的 esp3dtheme.ini\n= 仅包含其自定义内容"]

    A --> B
    B -->|是| C --> E
    B -->|否| D --> E
```

#### TTF 发现

打包器会检查每个默认字体 `.c` 文件的 `Opts:` 注释（通过 `font_opts.py`），以发现使用了哪些源 TTF/WOFF 文件，然后将这些文件从 `resources/fonts/ttf/` 或 LVGL 内置字体目录复制到 `defaults/`。这样，套件用户就能以不同尺寸重新生成任意字体，或合并图标字体，而无需重新提供套件中已包含的文件。

#### CLI 用法

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. 分区二进制格式

`ui_resources` 分区使用一种自定义二进制格式，由 `esp3d_resources_init()` 在固件启动时读取。所有整数均为**小端序**。

### 布局概述

```
Offset 0:
  [0..3]   'ESP3' magic (4 bytes)
  [4..15]  variant_key (12 bytes, ASCII null-padded)

Offset 16 — Directory Header (8 bytes):
  [16..17] num_images (u16)
  [18..19] num_fonts  (u16)  — includes fonts + lang slots + palettes + sounds
  [20..23] data_section_offset (u32)

Offset 24 — Image Directory (N x 20 bytes each)
After images — Font Directory (M x 16 bytes each)
  (covers font blobs, language slots, palette slots, and the sounds slot)

Padding to 4-byte boundary.

Offset data_section_offset — Data Section:
  · Image pixel blobs   (tightly packed, each 4-byte aligned)
  · Font FNT1 blobs     (equal padded slots)
  · Language pack blobs (fixed LANG_SLOT_SIZE slots x 3)
  · Theme palette blobs (fixed slots x 4 themes)
  · Sounds blob        (one fixed SOUNDS_SLOT_SIZE slot)
  · zero padding up to partition_size - 96

Last 96 bytes — Build trailer (normal build):
  'ESPB' magic (4) + build_name (60) + fw_version (32), null-padded
```

### 图像目录项（20 字节）

| 偏移 | 字段 | 类型 | 说明 |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | 图像名称的 djb2 哈希 |
| 2 | `cf` | `u8` | LVGL 颜色格式字节 |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | 宽度（像素） |
| 6 | `h` | `u16` | 高度（像素） |
| 8 | `stride` | `u16` | 行跨距（字节） |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | 相对 `data_section_offset` 的偏移 |
| 16 | `data_size` | `u32` | 像素数据大小（字节） |

结构体格式：`<HBBHHHHII`

### 字体/调色板/语言目录项（16 字节）

| 偏移 | 字段 | 类型 | 说明 |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | 槽位名称的 djb2 哈希 |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | 相对 `data_section_offset` 的偏移 |
| 8 | `data_size` | `u32` | 实际数据块大小（必须 <= `slot_size`） |
| 12 | `slot_size` | `u32` | 为该槽位预留的总字节数 |

结构体格式：`<HHIII`

### 字体目录中的槽位类型

| 名称 | 内容 | 大小策略 |
|------|---------|-------------|
| `small_font`, `medium_font`, `large_font` | FNT1 字体数据块 | 等长的填充槽位，吸收图像、语言和调色板之后剩余的全部空间 |
| `lang1`, `lang2`, `lang3` | 语言包数据块或空 | 每个固定为 `LANG_SLOT_SIZE`——即使不存在 `.lng` 源文件也始终预留 |
| `theme1`, `theme2`, `theme3`, `theme4` | 主题调色板数据块 | 每个固定为 `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` |
| `sounds` | 每个 UI 声音事件的音效定义（`sound_defs.build_sound_blob()`） | 一个固定的 `SOUNDS_SLOT_SIZE` 槽位（1640 字节），按 `SLOT_EVENTS_MAX` = 24 个事件、每个最多 `MAX_NOTES` = 16 个音符的规模设定，因此后续固件新增的事件无需重新打包即可容纳 |

---

## 5. 资源组系统

组决定哪些资源被打包进某个固件构建变体。变体字符串（`<mem>mb_<transport>_<fw>`）完全决定生效的组集合。

```mermaid
graph TD
    GS["始终包含：\nshared、sound、light、emulation"]

    FW{"固件目标"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"传输"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serial"| TS["（未添加传输组）"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["最终组集合\n→ 已过滤的 IMAGES + FONTS"]
```

### 组定义

| 组 | 何时包含 | 说明 |
|-------|--------------|-------|
| `shared` | 始终 | 通用 UI 元素（按钮、图标、导航） |
| `cnc` | 任意 CNC 固件 | CNC 专用状态图标、点动、报警、探针 |
| `fluidnc` | `fw == "fluidnc"` | FluidNC 徽标；FluidNC 专用图标 |
| `grblhal` | `fw == "grblhal"` | grblHAL 徽标；只读状态图标 |
| `grbl` | `fw == "grbl"` | GRBL 旧版徽标 |
| `wifi` | 传输方式为 `wifi` | WiFi 状态、扫描和 telnet 连接图标 |
| `bt` | 传输方式为任意 BT 类型 | 蓝牙经典和 BLE 图标 |
| `sound` | 始终 | 无条件构建；固件通过 `#ifdef BUZZER_SERVICE` 进行门控 |
| `light` | 始终 | 无条件构建；固件通过 `#ifdef TFT_BRIGHTNESS_CONTROL` 进行门控 |
| `emulation` | 始终 | 无条件构建；固件通过 `#ifdef EMULATE_INPUT_HARDWARE` 进行门控 |

---

## 6. 资源 ID 系统

每张图片与字体在运行时都由其名称经 djb2 哈希派生出的稳定 16 位 ID 来标识。固件通过 ID 解析资源——分区中的位置和大小在启动时从目录中读取，而不是编译进固件。

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### ID 冲突预防

`check_id_collisions()` 在 `generate_resources.py` 中分别针对图片以及字体/调色板/语言运行冲突检查。任何冲突都会中止构建，并给出明确错误，指出发生冲突的两个字符串。避免冲突的方法是重命名其中一个资源。

### 变体密钥格式

12 字节的变体密钥嵌入在分区二进制文件头中，并以 `RESOURCES_VARIANT` 的形式输出到 `esp3d_ui_offsets.h`。固件在启动时会检查该密钥，以便检测出为其他固件变体构建的分区。

| 条件 | 密钥格式 | 示例 |
|-----------|-----------|---------|
| `transport_fw` 不超过 12 字节 | 原样使用 | `wifi_grblhal` |
| `transport_fw` 超过 12 字节 | 前 8 个字符 + djb2(full) 的 4 位十六进制数字 | `bt_seria3f2a` |

哈希后缀可防止两个完整字符串因共享相同的 8 字符前缀而得到完全相同的密钥。

---

## 7. 开发板覆盖系统

单个开发板可以提供自己的资源文件（自定义 logo、开发板专用图标、不同的字体），而无需修改共享的 `resources/` 目录树。覆盖路径隐式地按解析范围限定，因此 FluidNC 子文件夹中的 `logo.png` 覆盖不会影响 grblHAL 子文件夹。

### 路径解析

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n（与仓库相同的相对路径）"| PICK
    RES -->|"若不在 board_root 中则回退"| PICK
    PICK["resolve_board_source():\n若板级路径存在则优先使用"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"回退"| PICKF
    PICKF["字体路径解析"]

    BR -->|"themes/esp3dtheme.ini\n（部分覆盖）"| PICKT
    THEMES["resources/themes/themes_default.ini\n（基础调色板）"]
    THEMES --> PICKT
    PICKT["apply_overrides():\n将部分 ini 合并到基础默认值之上"]
```

### 覆盖路径作用域

传递给 `resolve_board_source()` 的 `rel_path` 带有分辨率和子目录组成部分：

```
<resolution>/<resource_subdir>/<source_file>
e.g.  res_320_240/logo_fluidnc/logo.png
```

因此 `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` 仅在 320×240 分辨率下、且仅针对 FluidNC 子目录覆盖 FluidNC 徽标。其他任何变体或分辨率都不会受到影响。

### CLI 标志

```bash
--board-resources boards/<board>/resources
```

如果该目录不存在，该标志会被静默忽略，构建将使用仓库默认值继续进行（会打印一条警告）。该开发板的 `build_scripts/common.py` 只有在确认目录确实存在时才会传递该标志。

---

## 8. 数据流：构建流水线

```mermaid
sequenceDiagram
    participant BM as build_mgr.py
    participant GR as generate_resources.py
    participant RC as resources_config.py
    participant LVGL as LVGLImage.py
    participant Font as lv_font_c_parser + font_blob
    participant Theme as theme_palettes.py
    participant Lang as lang_packs.py
    participant PKG as package_user_resources_kit.py
    participant FW as main/display/

    BM->>GR: --variant 8mb_wifi_grblhal --resolution res_480_320 ...
    GR->>RC: active_groups("grblhal", "wifi")
    RC-->>GR: {shared, cnc, grblhal, wifi, sound, light, emulation}
    GR->>GR: 按分组筛选 IMAGES + FONTS
    loop 每个 PNG
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: 带 12 字节文件头的原始 BIN 字节
        GR->>GR: 去掉文件头以获取 pixel_data
    end
    loop 每个字体 .c
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: 解析后的字体对象
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: FNT1 字节
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 个调色板 token 字典
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 个语言槽二进制块或为空
    GR->>GR: 检查 ID 冲突（图片，然后是字体+语言+调色板）
    GR->>GR: 阶段 3：计算布局
    GR->>GR: 阶段 4：组装二进制文件
    GR-->>BM: 已写入 ui_resources_*.bin
    GR->>FW: esp3d_ui_offsets.h（复制）
    GR->>FW: esp3d_theme_palettes.h（复制）
    GR->>FW: esp3d_lang_packs.h（复制）
    GR-->>BM: 已写入 ui_resources_manifest_*.json
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: 将默认资源复制到 kit/defaults/
    PKG->>PKG: 将构建脚本复制到 kit/
    PKG-->>BM: ui_resources_kit/ 已组装
```

---

## 9. 数据流：SD 更新机制

三条独立的更新路径覆盖了不同的范围与深度权衡。它们全部由固件在启动时自动应用——除了把文件放到 SD 卡上之外，无需用户交互。

```mermaid
flowchart TD
    subgraph U1["通过 generate_user_resources.py 进行整分区更新"]
        A1["generate_user_resources.py\n配合 --overrides 文件夹"]
        A2["ui_resources.bin"]
        A3["SD 卡根目录 /"]
        A4["固件：ESP3DUpdateService\n检查构建尾部信息\n烧写整个分区后重启"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["通过 kit 进行整分区更新（无需仓库）"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["SD 卡根目录 /"]
        B4["相同的固件检测路径"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["单槽位补丁"]
        C1["generate_single_resource.py\nimage 或 font 子命令"]
        C2["*.bin 或 *.fnt 补丁文件"]
        C3["SD 卡 /esp3dres/"]
        C4["固件：校验 ID 和大小\n就地写入插槽\n重命名为 .ok 或 .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["仅主题更新"]
        D1["esp3dtheme.ini\n（部分标记覆盖）"]
        D2["SD 卡根目录 /"]
        D3["固件：将标记合并\n到分区中的调色板插槽"]
        D1 --> D2 --> D3
    end
```

### 更新路径对比

| 路径 | 范围 | 需要仓库 | 二进制格式 | 校验 |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | 整个分区 | 是 | 完整分区二进制 | 分区大小检查；固件检查构建尾部数据 |
| `build_ui_resources_from_manifest.py` | 整个分区 | 否（仅套件） | 完整分区二进制 | 尺寸 + bpp + 大小检查；固件检查构建尾部数据 |
| `generate_single_resource.py` | 单个槽位 | 仅清单 | `ESPI`/`ESPF` 补丁文件 | ID + slot_size 检查 |
| SD 卡上的 `esp3dtheme.ini` | 仅调色板槽位 | 否 | INI 文本文件 | 标记键校验 |
| SD 卡上的 `esp3dsound.ini` | 仅声音槽位 | 否 | INI 文本文件 | 事件名称与数量限制检查 |

声音更新（`/esp3dsound.ini`）在 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) 和 [buzzer.md](buzzer.md) 中有描述。

---

## 10. 分区布局算法

布局算法在 `generate_resources.py`、`generate_user_resources.py` 和 `build_ui_resources_from_manifest.py` 中**完全相同**。这保证了不带任何覆盖项的用户构建所产生的分区，与固件构建的输出逐字节一致。

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["图片：分配 data_offset = data_pos\n推进 data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"有字体吗？"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) 向下取整到 4 字节\n钳制：slot_size >= max(align4(各字体 blob 大小))"]
    G["字体：分配 data_offset = data_pos\n推进 data_pos += slot_size（每个字体）"]
    H["语言槽：分配 data_offset = data_pos\n推进 data_pos += LANG_SLOT_SIZE（每个槽）"]
    I["调色板槽：分配 data_offset = data_pos\n推进 data_pos += palette_slot_size（每个主题）"]

    A --> B --> C --> D --> E
    E -->|是| F --> G --> H --> I
    E -->|否| H --> I
```

### 设计依据

| 元素 | 尺寸策略 | 原因 |
|---------|----------------|--------|
| 图片 | 紧密排布 | 尺寸由像素尺寸 + 格式唯一确定；覆盖写入总能精确匹配 |
| 字体 | 等长的填充槽位，吸收全部剩余空间 | 自定义字体数据很少与原始字节大小完全一致；预留余量可在不重新打包的情况下就地更新 SD 卡上的字体 |
| 语言槽位 | 固定的 `LANG_SLOT_SIZE`，在字体拆分之前预留 | 防止字体槽位拆分侵占语言更新所需的空间 |
| 调色板槽位 | 固定的 `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` | 多出的字节允许之后通过 SD 卡上的 `esp3dtheme.ini` 更新，就地添加显示名称而无需重新打包 |

**退化情形：** 如果分区过于紧张，导致 `slot_size < max(font_blob_sizes)`，则槽位会被压缩到所需的最小值，并打印 `TIGHT (no headroom)` 警告。此时即使 SD 卡字体更新只增加 1 个字节，也需要通过 `generate_user_resources.py` 或 `build_ui_resources_from_manifest.py` 重新打包整个分区。

---

## 11. 生成的 C 头文件

### `esp3d_ui_offsets.h`

包含稳定的图片/字体 ID 和 X-macro。**不包含原始偏移量或大小** —— 这些数据存放在分区目录中，由 `esp3d_resources_init()` 在启动时读取。该文件会自动从 `build/<variant>/` 复制到 `main/display/`。

```c
// Variant key — firmware checks this against the partition header at boot.
#define RESOURCES_VARIANT "wifi_grblhal"

// Canonical icon size for this resolution (from generic_img dimensions).
#define RESOURCES_ICON_SIZE 48U

// Image IDs (stable djb2 hash — independent of partition layout).
#define IMG_ID_OK_B    0x3A2FU  // ok_b  48x48  LV_COLOR_FORMAT_I4
#define IMG_ID_BACK_B  0x1C10U  // back_b  48x48  LV_COLOR_FORMAT_I4
// ...

// X-macro — iterate all images:
// #define X(name, SYM, id)  ...
// ESP3D_IMAGES_LIST
// #undef X
#define ESP3D_IMAGES_LIST         \
    X(ok_b, OK_B, IMG_ID_OK_B)   \
    X(back_b, BACK_B, IMG_ID_BACK_B) \
    // ...

// Font IDs.
#define FONT_ID_SMALL_FONT  0x1B7EU
// ...

// X-macro — iterate all fonts:
#define ESP3D_FONTS_LIST                                      \
    XFONT(small_font, SMALL_FONT, FONT_ID_SMALL_FONT) \
    // ...
```

### `esp3d_theme_palettes.h`

当分区缺失或损坏时使用的内置后备调色板值。由与构建调色板 blob 相同的 `themes_default.ini` 生成 —— 两者永远不会出现分歧。

```c
#define ESP3D_THEME_PALETTE_COUNT  4U
#define ESP3D_THEME_TOKEN_COUNT   26U

#define ESP3D_THEME_PALETTE_ID_THEME1  0x...U
// ...

// Brace initializer for ThemeTokens[4] — field order matches TOKEN_ORDER.
#define ESP3D_THEME_PALETTES_FALLBACK_INIT { \
    { 0xRRGGBBAA, /* ... 26 tokens */ },  /* theme1 */ \
    /* theme2, theme3, theme4 ... */       \
}
```

### `esp3d_sound_defaults.h`

写入 `build/<variant>/` 并复制到 `main/modules/buzzer/`。与分区 blob 使用相同的 `resources/sounds/sounds_default.ini` 生成，因此内置的后备音效与 blob 不会出现分歧。各槽位按 `sound_defs.EVENT_ORDER` 的顺序输出，该顺序必须与 `ESP3DSoundEvent` 枚举的顺序一致。

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

分区字体目录中三个语言槽位位置的 djb2 ID。

```c
#define ESP3D_LANG_SLOT_COUNT  3U
#define ESP3D_LANG_SLOT_SIZE   <N>U

#define ESP3D_LANG_SLOT_ID_LANG1  0x...U
#define ESP3D_LANG_SLOT_ID_LANG2  0x...U
#define ESP3D_LANG_SLOT_ID_LANG3  0x...U

#define ESP3D_LANG_SLOT_IDS_INIT { \
    ESP3D_LANG_SLOT_ID_LANG1,      \
    ESP3D_LANG_SLOT_ID_LANG2,      \
    ESP3D_LANG_SLOT_ID_LANG3       \
}
```

---

## 12. 用法参考

### 常规固件构建（通过 `build_mgr.py` 自动执行）

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### 通过 SD 卡自定义图标/字体（需要仓库）

```bash
# Place replacement PNGs (same filename) in ~/my_icons/
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### 通过可分发包自定义（无需仓库）

```bash
# Unzip the ui_resources_kit for your board variant.
# Place replacement files in overrides/
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides overrides/ \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### 修补单个图标（无需完整重建）

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### 估算新开发板的分区大小

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

---

## 13. 依赖与关系

### 内部依赖（同一 `tools/build_scripts/` 目录）

| 模块 | 使用者 | 用途 |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`generate_single_resource.py` | 将 lv_font_conv 的 `.c` 输出解析为结构化的字体对象 |
| `font_blob.py` | 与上相同 | 将解析后的字体序列化为与位置无关的 `FNT1` 二进制块 |
| `theme_palettes.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`package_user_resources_kit.py` | 加载、叠加、序列化并格式化主题调色板 |
| `lang_packs.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py` | 加载并序列化语言包 `.lng` 文件；定义 `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`package_user_resources_kit.py` | 加载 `sounds_default.ini`，应用部分 `esp3dsound.ini`，检查限制，构建声音数据块；定义 `EVENT_ORDER`、`MAX_NOTES`、`SLOT_EVENTS_MAX`、`SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | 解析 `.c` 文件中的 `Opts:` 注释，以发现用于打包分发包的源 TTF 文件名 |
| `build_mgr.py` | — | 将 `generate_resources.py` 和 `package_user_resources_kit.py` 作为构建步骤调用 |

### 外部依赖

| 工具 | 来源 | 必需用途 |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | PNG 转换为 LVGL BIN（所有生成器） |
| Pillow (Python) | `pip install Pillow` | 在 `build_ui_resources_from_manifest.py` 和 `generate_single_resource.py` 中校验 PNG 尺寸 |
| `partitions_*.csv` | `boards/<board>/` | 所有分区生成器读取的分区大小预算 |

### 固件运行时关系

本模块生成的 C 头文件由 UI 资源加载器 `#include`。分区二进制在启动时由 `esp3d_resources_init()` 使用基于 ID 的目录进行映射。

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["ui_resources 闪存分区"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager 与屏幕\n(main/display/)"]

    GR -->|"发出"| H1
    GR -->|"发出"| H2
    GR -->|"发出"| H3
    GR -->|"写入"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"启动时读取 SPI flash\n按 ID 查找目录"| RES
    RES -->|"lv_img_dsc_t、lv_font_t、\n主题标记、语言字符串"| UI
```

> **相关模块：**
> - [构建管理脚本](tools_build_scripts_build_management.md) —— 封装本模块的 `build_mgr.py` 和 `validate_build_scripts.py`。
> - [工具资源生成](tools_resource_generation.md) —— 打包进套件中的字体与图片转换工具（`ttf_to_fnt.py`、`font_c_to_fnt.py`、`image_c_to_bin.py`）。
> - [UI 框架与屏幕](UI_Framework_and_Screens.md) —— 在运行时读取分区的 `esp3d_resources.cpp`。
> - [开发板支持包](Board_Support_Packages.md) —— 各开发板的 `build_scripts/common.py`，它调用本模块并提供 `--board-resources`。
