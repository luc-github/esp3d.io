---
title: "开发指南"
---

# 开发指南
相关源文件

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [docs/guides/ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1)
- [docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1)
- [docs/ui_resources/roadmap.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/roadmap.md?plain=1)
- [docs/user documentation/ui_resources_customization.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md?plain=1)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/package_user_resources_kit.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/package_user_resources_kit.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)
- [tools/fonts/font_c_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/font_c_to_fnt.py)
- [tools/fonts/requirements.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/requirements.txt)
- [tools/fonts/ttf_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/ttf_to_fnt.py)
- [tools/images/image_c_to_bin.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/images/image_c_to_bin.py)

本文档为扩展或修改 PiBot CNC Pendant 固件的开发者提供实用指导。它涵盖了常见的开发任务，包括添加设置、创建屏幕、扩展 G-code 支持以及使用翻译系统。

相关文档：

- 关于系统架构概述，请参阅[系统架构](Board_Support_Packages.md)
- 关于设置管理的详细信息，请参阅[设置管理](Communication_Transports.md)
- 关于 UI 系统架构，请参阅[用户界面系统](ui_components.md)
- 关于 G-code 处理程序的详细信息，请参阅[G-code 处理程序服务](UI_Framework_and_Screens.md)

---

## 核心架构模式

在深入具体的开发任务之前，理解这些基础模式对于保持代码质量和一致性至关重要。

### 设置的 X-Macro 模式

固件使用 X-macro 在单一位置定义设置，并在编译期同时生成枚举值和元数据表。这确保了设置标识符与其存储键之间的一致性。

标题：设置生成流程

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc ESP3D_SET_DEF 宏"]
    TARGET_DEFS["esp3d_target_settings_defs.inc 目标专用宏"]
    ENUM_GEN["枚举生成 #include 于 esp3d_settings.h"]
    TABLE_GEN["表生成 #include 于 esp3d_settings.cpp"]
    ENUM["ESP3DSettingIndex 枚举 公共 API 标识符"]
    TABLE["ESP3DSettingsData#91;#93; 元数据表"]
    VALIDATION["编译期校验 NVS 键长度检查"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

来源：[main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108)、[main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119)、[main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### UI 资源管理

图标和字体不会编译进固件，而是存放在专用的 `ui_resources` 闪存分区中。这样无需重新刷写整个固件即可进行自定义。

标题：UI 资源构建流程

```mermaid
flowchart LR
    PNG["PNG 源文件 resources/resolution/"]
    FNT["字体源文件 resources/fonts/"]
    CFG["resources_config.py 元数据"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Flash 分区"]
    HDR["esp3d_ui_offsets.h 编译后的偏移量"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

来源：[docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56)、[docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28)、[tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### 组件生命周期模式

所有 UI 组件都遵循严格的两阶段销毁模式，以防止迟到的硬件事件或回调引发竞态条件。

标题：UI 组件生命周期

来源：[main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107)、[main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## 构建系统与特性标志

固件使用与 ESP-IDF 集成的基于 CMake 的构建系统。特性选择通过根目录 `CMakeLists.txt` 中的 `OPTION()` 标志处理，随后在 `cmake/features.cmake` 中转换为 C++ 预处理器定义。

- 固件目标：同一时间只能激活一个固件目标（例如 `TARGET_FW_FLUIDNC`）[cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43)。
- 硬件特性：诸如 `HARDWARE_ENCODER` 或 `HARDWARE_BUTTONS` 之类的标志控制是否包含特定的输入驱动 [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95)。
- 资源限制：在没有 PSRAM 的 ESP32 开发板上，WiFi 与蓝牙互斥，以避免内存争用 [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)。
- 日志后端：`ESP3D_LOG_BACKEND` 标志（0=串口，1=SD，2=UART2，3=Telnet，4=WebSocket）决定链接哪个输出模块 [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)。

有关详细信息，请参阅[构建系统与特性标志](guide_build_system.md)。

来源：[CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55)、[cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)、[cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77)、[main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## 添加新屏幕

屏幕是主要的 UI 容器。添加新屏幕需要扩展 `GenericScreen` 类，并在 `UIManager` 中注册新类型。

1. 枚举定义：向 `ESP3DScreenType` 添加一个新值[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)。
2. 实现：创建继承自 `GenericScreen` 模式的新类/命名空间。
3. 注册：更新集中式的 `createScreen()` 函数以实例化你的类 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)。

有关详细信息，请参阅[添加新屏幕](guide_adding_screens.md)。

来源：[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)、[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## 添加新设置

设置是存储在 NVS 中的持久化配置值。系统使用在 `.inc` 文件中定义的 X-macro 模式来管理元数据、校验和默认值。

- 定义：修改 `esp3d_settings_defs.inc` 或 `esp3d_target_settings_defs.inc`。
- 校验：在 `esp3d_settings.cpp` 的 `isValidIntegerSetting()` 或类似函数中实现自定义逻辑。
- 访问：使用 `esp3dTftsettings.readUint32()` 或 `esp3dTftsettings.readString()`。

有关详细信息，请参阅[添加新设置](guide_adding_settings.md)。

来源：[main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108)、[main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## 添加实时值

`esp3dTftValues` 服务管理实时系统状态（例如位置、状态）。

- 索引：向 `ESP3DValuesIndex` 添加一个新索引。
- 传播：更新 G-code 状态解析器以提取并设置该值。
- 订阅：屏幕可以使用 `add_callback()` 订阅更新[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)。

有关详细信息，请参阅[添加实时值](guide_adding_realtime_values.md)。

来源：[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)、[main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## 扩展 G-code 支持

G-code 处理集中在 `ESP3DGcodeHandlerService` 中。

- 命令：扩展 `sendGcode()` 以支持新的自定义命令。
- 解析：修改解析逻辑以处理控制器状态报告中的新字段（例如 `MPos`、`WCO` 或自定义固件字段）。

有关详细信息，请参阅[扩展 G-code 支持](guide_extending_gcode.md)。

来源：[main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## 使用翻译

翻译系统使用 X-macro 将翻译直接编译进固件，从而避免核心 UI 字符串对外部文件的依赖。

- 标签：在 `esp3d_translations_defs.inc` 中添加新的 `ESP3D_TR_DEF` 条目[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)。
- 英文回退：更新 `esp3d_translations_init.cpp` 中的英文表[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)。
- 用法：使用 `esp3dTranslationService.translate(ESP3DLabel::my_label)` 获取字符串。

有关详细信息，请参阅[翻译工作指南](guide_translations.md)。

来源：[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)、[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)、[tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## 创建自定义 UI 组件

可复用组件应遵循标准的生命周期模式，以确保稳定性。

- 生命周期：实现 `prepareForDestruction()` 来清理 LVGL 对象和定时器 [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)。
- 注册：使用 `ComponentType` 来标识组件 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)。

有关详细信息，请参阅[创建自定义 UI 组件](guide_custom_ui_components.md)。

来源：[main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)、[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## 调试与测试

固件包含若干用于开发的工具：

- 日志：使用 `esp3d_log()` 输出仅调试用的消息 [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187)。
- 功能开关：在 `CMakeLists.txt` 中切换功能，以隔离组件 [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79)。
- 安全检查：`cmake/sanity_check.cmake` 脚本可在构建时阻止无效的硬件/软件组合 [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)。

有关详细信息，请参阅[调试与测试](guide_debugging.md)。

来源：[main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187)、[CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79)、[cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## 设计文档（仓库）

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
