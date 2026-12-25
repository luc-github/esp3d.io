---
title: "构建与开发工具"
---

# 构建与开发工具

## 用途

`Build_&_Development_Tools` 模块是主机端的工具链，为 Pibot CNC Pendant 提供完整的固件开发生命周期支持。它涵盖多开发板/多变体的 ESP-IDF 构建编排、UI 资源生成与定制、PC 端传输调试客户端、用于在没有真实 CNC 硬件的情况下进行测试的固件模拟器、资源转换工具（字体、图片、语言包），以及一个嵌入式 Lua 脚本引擎组件。所有脚本都运行在开发者的工作站上——本模块中的任何内容都不会被刷写到 ESP32。

---

## 架构

```mermaid
graph TD
    subgraph Build_Management["构建管理 (tools/build_scripts/)"]
        BM["build_mgr.py\n编排器"]
        VBS["validate_build_scripts.py\nCMake 守卫"]
        SR["size_report.py\n各变体指标"]
        ASS["aggregate_size_summary.py\n跨变体汇总"]
    end

    subgraph UI_Resources["UI 资源流水线 (tools/build_scripts/)"]
        RC["resources_config.py\n图片 + 字体注册表"]
        GR["generate_resources.py\n固件构建生成器"]
        GUR["generate_user_resources.py\nSD 卡覆盖生成器"]
        GSR["generate_single_resource.py\n单资源补丁"]
        BUM["build_ui_resources_from_manifest.py\n独立构建器"]
        PUK["package_user_resources_kit.py\n套件打包器"]
    end

    subgraph Utilities["实用工具 (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nFlask 应用 + Colors API"]
        KIT["kit_api.py\n图片与字体 Blueprint"]
    end

    subgraph Simulators["固件模拟器 (tools/fw_simulator/)"]
        FWS["fw_simulator.py\n分发器"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["通信客户端 (tools/)"]
        SB["serial_bridge.py\n双向中继"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["资源生成 (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\n快照 → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Lua 引擎 (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\n嵌入式运行时"]
        LUAH["EspLuaEngine.h\nC++ 包装器"]
    end

    BM -->|预检查| VBS
    BM -->|按开发板构建| BoardScripts["boards/*/build_scripts/"]
    BM -->|构建后| SR --> ASS
    BM -->|触发| GR
    GR -->|读取| RC
    GR -->|生成| BIN["ui_resources_*.bin"]
    GR -->|生成| HDR["C 头文件 (固件源码)"]
    GR -->|生成| MAN["清单 JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|打包| KIT_DIR["ui_resources_kit/ (分发用)"]

    APP --> KIT
    KIT -->|子进程| BUM & GSR
    KIT -->|子进程| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 手持控制器"]

    SB & BT & TEL & WST <-->|传输方式| ESP32

    TTF & FC2F --> FNT[".fnt 数据块 → ui_resources 分区"]
    IC2B --> IMGBIN[".bin 图片数据块"]
    R2P --> PNG_OUT["PNG (调试)"]
    LANG --> LNG["template.lng / .lng 语言包"]

    LUAH --> LUA
```

---

## Sub-modules

### 1. 构建管理（`tools/build_scripts/`）

核心构建编排层。`build_mgr.py` 从 `boards/*/build_scripts/variants.py` 中发现所有板型/变体组合，委派给各板型的 `build_one.py` 脚本，收集二进制尺寸指标，并生成跨变体汇总。`validate_build_scripts.py` 在每次构建前强制校验板型构建脚本与根目录 `CMakeLists.txt` 之间的一致性。

| 脚本 | 作用 |
|---|---|
| `build_mgr.py` | 顶层编排器；支持交互模式和 CLI 模式 |
| `validate_build_scripts.py` | 交叉检查 CMake 选项声明 |
| `size_report.py` | 按变体解析 `idf.py size --format json` |
| `aggregate_size_summary.py` | 生成对齐的 DRAM/IRAM/Flash 表格 |

### 2. UI 资源流水线（`tools/build_scripts/`）

生成 `ui_resources` flash 分区，其中包含 LVGL 格式图片、序列化的字体数据块、主题调色板数据和语言包。`resources_config.py` 是所有资源的唯一真实来源；`generate_resources.py` 在固件构建时运行，并输出供固件使用的 C 头文件(`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h`、`esp3d_lang_packs.h`,以及自 a14 起为声音模块提供的 `esp3d_sound_defaults.h`)。自 a14 起，分区二进制文件末尾还带有 96 字节的构建尾部信息(变体 + 固件版本),由 SD 卡更新流程校验；参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)。

| 脚本 | 作用 |
|---|---|
| `resources_config.py` | 声明每一个 `ImageConfig` 和 `FontConfig` 条目 |
| `generate_resources.py` | 转换 PNG 和字体 `.c` 文件；组装分区二进制文件和 C 头文件 |
| `generate_user_resources.py` | 使用用户覆盖资源重建 `ui_resources.bin`,用于 SD 卡刷写 |
| `generate_single_resource.py` | 生成单个资源的 SD 卡补丁数据块(`.bin` / `.fnt`) |
| `build_ui_resources_from_manifest.py` | 不依赖仓库的独立构建器，仅使用一个 manifest JSON |
| `package_user_resources_kit.py` | 组装一个自包含的可分发 `ui_resources_kit/` |

### 3. 实用工具脚本（`tools/build_scripts/`）

| 脚本 | 作用 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 将共享的 DLC32 sdkconfig 转换为各传输方式专用的变体 |
| `gen_ota_initial.py` | 生成 8 KB 的 `ota_data_initial.bin`，用于首次启动时的分区选择 |
| `png_to_lvgl_c.py` | 将 PNG 转换为 LVGL v9 的 `.c` 图像源文件，供静态编译的图标集使用 |

### 3b. 烧录管理器（`tools/flash_scripts/`）

`flash_mgr.py` 生成某个变体的烧写映射 JSON（`--generate`，在每块板子构建结束时调用），并使用 esptool 从 `installer/` 烧写变体。

| 模式 | 命令 |
|---|---|
| Interactive | `python flash_mgr.py` |
| 列出变体 | `python flash_mgr.py --list` |
| Flash | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| 生成烧写映射 | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` 或 `--variant-dir DIR --generate` |

- 烧写偏移来自该变体真实的分区表（解析与其余文件放在一起的 `partitions_<N>mb.bin`）；只有在找不到分区表时才会使用硬编码的 PiBot 布局回退值。
- bootloader 偏移取决于芯片（ESP32 / S2 为 `0x1000`，S3 / C3 / C6 / H2 为 `0x0`，C5 / H4 / P4 为 `0x2000`）。
- **交互式向导（a14）：** 依次询问变体、端口、波特率和擦除选项，并以最近保存的选择作为默认值（`.flash_mgr_prefs.json`）。第一步之后的每一步都有 `B) Back` 选项。最后始终显示摘要：Enter 开始，输入数字仅更改该步骤，`B` 返回上一步，`Q` 退出。
- `.bat` 辅助脚本（`eraseflash.bat`、`flash4mb.bat`、`flash8mb.bat`、`dump.bat` 等）是本地快捷方式；`eraseflash.bat` 现在使用 `--chip auto`。

### 4. UI Studio (`tools/ui_studio/`)

本地 Flask Web 应用程序，提供基于浏览器的 GUI，用于自定义三种 UI 资源类型：主题颜色（26 个语义标记）、图像（按图标覆盖的 PNG）和字体（TTF 转换或 `.c` 替换）。通过调用随附的工具包脚本，生成 `esp3dtheme.ini`、单独的 `.bin`/`.fnt` SD 补丁，或完整的 `ui_resources.bin` 重建。

### 5. 固件模拟器（`tools/fw_simulator/`）

PC 端串口模拟器，通过物理或虚拟 UART 模拟 CNC 和 3D 打印机固件，无需真实 CNC 硬件即可对手持控制器的 GCode 分发和 UI 流程进行端到端测试。支持 FluidNC（6 轴、Grbl 实时状态）、Marlin、Repetier 和 Smoothieware，并带有温度物理仿真。

### 6. 通信客户端（`tools/`）

独立的调试终端，镜像手持控制器的每一个传输通道：

| 工具 | 传输方式 | 目标固件模块 |
|---|---|---|
| `serial_bridge.py` | UART（双端口中继） | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART（单端口） | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. 资源生成（`tools/`）

用于字体、图像和语言包的离线转换与审核工具：

- **`tools/fonts/`** — `ttf_to_fnt.py`（借助 FreeType + fontTools 实现的纯 Python TTF→`.fnt` 转换）和 `font_c_to_fnt.py`（`lv_font_conv` `.c` → `.fnt` 交叉校验）
- **`tools/images/`** — `image_c_to_bin.py`（LVGL 图像 `.c` → `.bin` 参考转换器）
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (ESP32 screen snapshot → PNG)
- **`tools/language_packs/`** — `build_template.py`（从 `*_defs.inc` 宏生成 `template.lng`）和 `audit_translations.py`（检测整个代码库中未使用/未定义的 `ESP3DLabel::` 引用）

### 8. Lua 引擎（`components/EspLuaEngine/`）

嵌入式 Lua 5.4.7 运行时组件，带有用于 ESP32 脚本支持的 C++ 封装（`EspLuaEngine`）。包含一个主机端维护脚本 `cleanLua.py`。这是一个固件组件；其主机工具方面的内容仅限于该维护脚本和构建集成。

---

### 9. CMake 配置（`CMakeLists.txt`、`cmake/`）——a14 的变更

| 文件 | 变更 |
|---|---|
| `CMakeLists.txt` | 新增板级选项 `ESP32_S3_TOUCH_LCD_1_47`、`ESP32_S3_LCD_1_47B`（16 MB + 8 MB PSRAM，小型状态显示屏）、`BOARD_DISPLAY_TEST`（不使用 LVGL 的 LCD / 触摸点亮测试）、服务选项 `USB_CDC_DEVICE_SERVICE`（原生 USB CDC 设备命令客户端） |
| `cmake/build_config_name.cmake`（新增） | 计算 `BUILD_CONFIG_NAME`（例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`，开启日志时再加 `_LOG_<LEVEL>`），用于 `installer/<name>/`，并编译为 `ESP3D_BUILD_CONFIG_NAME`（由 `[ESP420]` 报告）。在 `project()` 之前由 `features.cmake` 引入。它会写入 `<build_dir>/build_config_name.txt`，供板级构建脚本（`installer_config_name()`）读取 |
| `cmake/features.cmake` | 来自板级配置的 `UI_TIER`：`SMALL` → `ESP3D_UI_SMALL`（自包含仪表板 `display/small_ui`、内置 LVGL 字体、无 `ui_resources` 分区，且**没有** `ESP3D_DISPLAY_FEATURE`：核心将该板视为无头设备）；未设置 → 手持控制器 UI。定义 `USB_CDC_DEVICE_SERVICE` 以及日志后端取值 |
| `cmake/dev_tools.cmake` | 记录日志后端 0–5（5 = USB CDC #1）。`ESP3D_LOG_BACKEND` 可通过 `-DESP3D_LOG_BACKEND=N` 覆盖。后端 3（telnet）是一个**观察者构建**：在选项变为宏定义之前，它会强制开启 telnet 服务器并关闭 WiFi CNC socket 客户端与发现服务（mDNS、SSDP），因此 WiFi CNC 输出会消失；若要调试 WiFi CNC，请使用 1（SD）或 0（串口） |
| `cmake/postbuild.cmake` | 为本次构建中处于开启状态的每个根级 `OPTION()` 写入一个空的 `installer/<variant>/features/<OPTION>.tag`（列表从 `CMakeLists.txt` 读取，文件夹在每次构建时重新创建），供 `package_user_resources_kit.py` 读取。应用目标依赖 bootloader 子构建，因此在干净构建时 `bootloader.bin` 的复制不再能先执行 |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`：仅支持 ESP32-S2 / S3，需板级显式启用（`BOARD_USB_CDC_DEVICE_SUPPORTED`），与 `USB_SERIAL_SERVICE` 互斥；`ESP3D_LOG_BACKEND=5` 需要 `USB_CDC_DEVICE_SERVICE` |

---

## 关键数据流

```mermaid
flowchart LR
    VPY["variants.py（按开发板）"] -->|由其发现| BM["build_mgr.py"]
    BM -->|build_one.py 变体| IDF["idf.py（ESP-IDF）"]
    IDF -->|ELF + map| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|由其汇总| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin（烧写到闪存）"]
    GR --> MAN["manifest JSON"]
    GR --> HDR["C 头文件（固件源码）"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/（最终用户 zip）"]
```

## 参考资料

### 核心组件文档

- **构建系统概述：** `CLAUDE.md` § Build System、`cmake/features.cmake`、`cmake/sanity_check.cmake`
- **UI 资源二进制格式与分区布局：** `docs/ui_resources/development.md`
- **主题调色板令牌参考：** `docs/ui_resources/theme_palette.md`
- **UI 样式指南（LVGL）：** `docs/ui_resources/ui_style_guide.md`
- **UI 资源自定义（面向最终用户）：** `docs/user documentation/ui_resources_customization.md`
- **工具目录指南：** `docs/guides/tools.md`
- **开发板构建指南：** `docs/guides/board_build_guidelines.md`
- **功能资源矩阵（传输约束）：** `docs/features/feature_resource_matrix.md`
- **WebSocket V1 二进制协议：** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **日志指南：** `docs/guides/esp3d_log_guide.md`

### 生成产物的运行时使用者

- `main/display/esp3d_resources.cpp` —— 在运行时加载 `ui_resources` 分区（`IdToFont`、`IdToImg`、`load_font`）
- `main/display/esp3d_ui.cpp` —— 应用主题调色板令牌（`ThemeColors`、`s_parseThemeIniEntry`）
- `main/modules/update/esp3d_update_service.cpp` —— 应用 SD 卡上的 `ui_resources.bin` 补丁
- `main/modules/translations/esp3d_translation_service.cpp` —— 加载 `.lng` 语言包

## 设计文档（仓库）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## 相关模块

- [lua_engine](lua_engine.md)
