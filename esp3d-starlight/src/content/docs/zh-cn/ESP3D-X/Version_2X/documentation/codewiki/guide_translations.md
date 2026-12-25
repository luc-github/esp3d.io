---
title: "使用翻译"
---

# 使用翻译
相关源文件

- [docs/architecture/gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md?plain=1)
- [docs/roadmap/grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md?plain=1)
- [docs/ux_flows/grblhal/change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md?plain=1)
- [docs/ux_flows/grblhal/files_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md?plain=1)
- [docs/ux_flows/grblhal/settings_list_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md?plain=1)
- [main/core/commands/esp460.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp)
- [main/core/esp3d_hal.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_hal.cpp)
- [main/core/includes/esp3d_hal.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_hal.h)
- [main/display/cnc/fluidnc/screens/change_tool_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/change_tool_screen.h)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/modules/translations/esp3d_translation_service.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp)
- [main/modules/translations/esp3d_translation_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

## 目的与范围

本页说明 PiBot CNC Pendant 固件中使用的国际化（i18n）系统。它详细介绍如何使用 X-macro 模式添加新的可翻译字符串、语言文件的结构、`ESP3DTranslationService` 的架构，以及运行时语言切换的流程。

该系统专为高内存效率而设计：活动翻译使用内存映射的 `LNG1` 二进制块，并配有驻留在闪存中的英文回退表，从而确保字符串存储零 DRAM 占用。

---

## 翻译系统架构

翻译系统使用三重展开的 X-macro 模式。翻译字符串的单一定义用于生成 `ESP3DLabel` 枚举、用于基于文件的 ID 的查找映射，以及存储在闪存 `.rodata` 中的默认英文字符串值。

### 翻译数据流

Sources:[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## 实现细节

### X-Macro 模式

系统依赖 `ESP3D_TR_DEF(label, id, text)` 宏。它在不同的上下文中展开：

1. 枚举生成：在 `esp3d_translations_list.h` 中，它创建 C++ 代码中使用的 `ESP3DLabel` 枚举类。[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. 英文回退表：在 `esp3d_translations_init.cpp` 中，它填充 `kEnglishTexts[]`，一个存储在闪存中的 `const char* const` 数组。[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. ID 映射：在 `esp3d_translations_id_map.h` 中，它创建枚举与语言包中使用的稳定 `file_id`（表示为 `l_X`）之间的映射。[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### 固定 ID 区间

为防止核心 UI 元素与特定 CNC 固件功能之间发生冲突，ID 被划分为不同区间：

- 0-499：核心 UI 标签（设置、文件、信息）。[tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999：CNC 系统标签（点动、探测、换刀）。[tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000+：目标专用标签（FluidNC/grblHAL 特有功能）。[tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

Sources:[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## 使用语言文件

语言文件有两种形式：用于开发的原始 `.lng` 文本文件，以及用于生产、存储在 `ui_resources` 分区中的二进制 `LNG1` 块。

### 文件格式（.lng）

源文件使用 INI 风格格式，包含 `[translations]` 和 `[info]` 部分。[tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X：键表示在 `.inc` 文件中定义的固定 ID。ID 是永久性的，一旦分配就绝不能更改。[tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0：按惯例，ID 0 是语言本身的名称。[tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

Sources:[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### 二进制块布局（LNG1）

为了获得运行时性能，翻译通过 `lang_packs.py` 编译为二进制块。其布局包括：

1. 头部：40 字节的 `LangBlobHeader`，包含魔数 `'LNG1'`、语言代码和条目数量。[main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. 索引：`LangBlobEntry` 的有序数组，包含 `file_id` 和字符串偏移量。[main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. 字符串池：以 NUL 结尾的 UTF-8 字符串。[main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

Sources:[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## 在代码中使用翻译

### 访问字符串

主要接口是 `esp3dTranslationService.translate(ESP3DLabel label, ...)`。它支持 `printf` 风格的格式化，并且在不需要格式化时直接返回指向内存映射闪存或 `.rodata` 的指针（零拷贝）。[main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

对于需要原始字符串的应用（例如 `[ESP460]DUMP` 命令），使用 `getRawTranslation()` 以保留格式说明符。[main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### 语言管理

`ESP3DTranslationService` 单例管理翻译数据的生命周期：

1. 扫描：`getLanguagesList()` 扫描分区槽位（由 `ESP3D_LANG_SLOT_IDS_INIT` 标识）以查找可用的 `LNG1` 二进制块。[main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. 加载：`begin()` 读取语言设置（`ESP3DSettingIndex::esp3d_ui_language`）并映射对应的闪存分区二进制块。[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. 查找：`lookup(label)` 首先使用二分查找检查活动的二进制块；如果该标签缺失或未加载任何二进制块，则回退到 `esp3d_translations_english(label)`。[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

Sources:[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## 添加新的可翻译字符串

要向固件添加新字符串：

1. 确定类别：选择核心（0-499）、系统（500-999）或目标（1000+）。
2. 编辑 .inc 文件：在相应部分的末尾添加新的 `ESP3D_TR_DEF`。

- 示例：`ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. 在 UI 中使用：引用新的枚举成员：`ESP3DLabel::my_new_status`。
4. 更新翻译：在 `.lng` 文件中添加 `l_550=Status Actif`。

### 新字符串的实现流程

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant INC as .inc 定义文件
    participant SVC as ESP3DTranslationService
    participant UI as UI 组件
    Dev->>INC: 添加 ESP3D_TR_DEF(my_label | 200 | "Hello")
    Note over INC: 展开生成 ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: 在 LNG1 二进制块中二分查找 ID 200
    SVC-->>UI: 返回 "Bonjour"（例如法语包）
    SVC-->>UI: 返回 "Hello"（来自 .rodata 的英文回退）
```

Sources:[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

---

## 测试与调试

- 校验：该服务在初始化期间校验数据块，检查 "LNG1" 魔数头、条目排序以及字符串结束符。[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- 缺失标签：如果标签索引超出内部表的范围，回退机制会返回 `???`。[main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- 导出：`ESP460` 命令可用于导出当前的翻译表以便验证。[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- 语言选择：`languages_screen`（通过 `ListMenuScreen` 实现）允许在运行时切换语言，它会扫描文件系统/分区以查找可用的语言包。[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

Sources:[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
