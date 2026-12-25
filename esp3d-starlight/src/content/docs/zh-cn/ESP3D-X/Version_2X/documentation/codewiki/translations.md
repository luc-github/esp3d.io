---
title: "翻译服务模块"
---

# 翻译服务模块

**翻译服务（Translation Service）**为 ESP3D-X 手持控制器固件提供运行时的多语言界面支持。它从存放在 `ui_resources` 闪存分区中的内存映射 LNG1 数据块里读取翻译后的字符串，并在每个标签找不到翻译时回退到直接编译进固件 `.rodata` 的英文字符串。正常运行过程中绝不会在堆上复制任何字符串。

---

## 目录

1. [架构概述](#架构概述)
2. [关键文件](#关键文件)
3. [LNG1 二进制数据块格式](#lng1-二进制-blob-格式)
4. [ID 映射系统](#id-映射系统)
5. [服务生命周期](#服务生命周期)
6. [翻译查找流程](#翻译查找流程)
7. [语言列表管理](#语言列表管理)
8. [SD 卡语言包更新](#sd-卡语言包更新)
9. [数据结构](#数据结构)
10. [公共 API 参考](#公共-api-参考)
11. [配置常量](#配置常量)
12. [内存方面的考虑](#内存方面的考虑)
13. [编写语言包](#编写语言包)
14. [相关模块](#相关模块)

---

## 架构概述

翻译系统分为三个层次运行：

```mermaid
graph TD
    subgraph FW["固件（编译内置）"]
        EN["esp3d_translations_english()\n.rodata - 零 DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n（X-macro 定义）"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n（flash，非 DRAM）"]
    end

    subgraph PART["ui_resources 分区（内存映射 flash）"]
        SLOT1["lang1 blob\n（LNG1 格式）"]
        SLOT2["lang2 blob\n（LNG1 格式）"]
        SLOT3["lang3 blob\n（LNG1 格式）"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\n读取设置 → 扫描槽位 → 定位 blob"]
        LOOKUP["lookup()\n在 blob 中二分查找\n回退 → english()"]
        TRANSLATE["translate(label, ...)\n格式化字符串或返回指针"]
        LIST["getLanguagesList()\n扫描插槽头"]
    end

    subgraph SETTINGS["ESP3DSettings（NVS）"]
        LANG_SETTING["esp3d_ui_language\n（语言代码字符串）"]
    end

    subgraph SD["SD 卡（可选）"]
        LNG_FILE["ui_*.lng INI 文件"]
    end

    subgraph UPDATE["SD 更新路径"]
        PARSE["lngPackIniCallback()"]
        BUILD["LngPackBuild 缓冲区\n（约 9 KB 堆内存，单次分配）"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["UI 界面"]
        LANG_SCR["languages_screen.cpp\n（选择 + 应用）"]
        ALL_SCR["所有其他界面\n（esp3dTranslationService.translate）"]
    end

    DEFS --> EN
    DEFS --> IDMAP
    LANG_SETTING --> BEGIN
    SLOT1 & SLOT2 & SLOT3 --> BEGIN
    BEGIN --> LOOKUP
    EN --> LOOKUP
    LOOKUP --> TRANSLATE
    SLOT1 & SLOT2 & SLOT3 --> LIST
    LIST --> LANG_SCR
    TRANSLATE --> ALL_SCR
    LANG_SCR --> LANG_SETTING

    LNG_FILE --> PARSE --> BUILD --> WRITE
    WRITE --> SLOT1
```

启动时 `begin()` 会从 NVS 读取已持久化的语言代码，扫描三个分区槽位，并锁定匹配的 blob 指针。之后所有 `translate()` 调用都会在该 blob 中做二分查找；blob 中不存在的标签会回退到编译进固件的英文表。任何字符串数据都不会被复制到 DRAM。

---

## 关键文件

| 文件 | 用途 |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | `ESP3DTranslationService` 类声明 |
| `main/modules/translations/esp3d_translation_service.cpp` | 服务实现、blob 校验、SD 更新路径 |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`、`ESP3DTranslationIdMap[]`、查找辅助函数 |
| `main/display/esp3d_lang_packs.h` | 生成的槽位数量和 djb2 ID 常量（`ESP3D_LANG_SLOT_*`） |
| `main/display/esp3d_translations_list.h` | `ESP3DLabel` 枚举（每个可翻译字符串对应一个值） |

由 `esp3d_translations_id_map.h` 包含的 `.inc` 文件是构建系统生成的 X-macro 表：

| `.inc` 文件 | 范围 |
|---|---|
| `esp3d_translations_defs.inc` | 通用界面标签 |
| `esp3d_system_translations_defs.inc` | 系统/通信标签 |
| `esp3d_target_translations_defs.inc` | CNC 目标专用标签 |

---

## LNG1 二进制 Blob 格式

`ui_resources` 分区中的每个语言槽位都恰好存储一个 LNG1 blob。该格式为小端序，并且必须与 `tools/build_scripts/lang_packs.py` 保持一致。

### 字节布局

```
┌─────────────────────────────────────────────┐  offset 0
│  LangBlobHeader  (40 bytes, packed)          │
│    magic[4]   = "LNG1"                       │
│    code[8]    = language code, NUL-padded    │
│    name[24]   = display name UTF-8, NUL-pad  │
│    count      = uint16_t  number of entries  │
│    reserved   = uint16_t  (must be 0)        │
├─────────────────────────────────────────────┤  offset 40
│  LangBlobEntry × count  (4 bytes each)       │
│    file_id   = uint16_t  (sorted ascending)  │
│    offset    = uint16_t  → string in blob    │
│  …                                           │
├─────────────────────────────────────────────┤  offset 40 + count×4
│  String pool                                 │
│  NUL-terminated UTF-8 strings               │
│  Last byte of blob MUST be NUL              │
└─────────────────────────────────────────────┘  offset blobSize-1
```

### 结构体定义

```cpp
#pragma pack(push, 1)
struct LangBlobHeader {
    char magic[4];      // 'LNG1'
    char code[8];       // language code, NUL-padded (e.g. "fr")
    char name[24];      // display name, NUL-padded UTF-8
    uint16_t count;     // number of entries
    uint16_t reserved;
};
struct LangBlobEntry {
    uint16_t file_id;   // l_X numeric id
    uint16_t offset;    // byte offset from blob start to NUL-terminated string
};
#pragma pack(pop)

static_assert(sizeof(LangBlobHeader) == 40, "LNG1 header must be 40 bytes");
static_assert(sizeof(LangBlobEntry)  ==  4, "LNG1 entry must be 4 bytes");
```

### 校验规则（由 `validateLangBlob()` 强制执行）

| 规则 | 详情 |
|---|---|
| 最小大小 | ≥ `sizeof(LangBlobHeader)`（40 字节） |
| 魔数 | `hdr->magic == "LNG1"` |
| 非空 | `hdr->count > 0` |
| 条目可容纳 | `40 + count × 4 ≤ blobSize` |
| 以 NUL 结尾 | `blob[blobSize - 1] == 0` |
| 已排序 | `entries[i].file_id > entries[i-1].file_id`（严格升序） |
| 有效偏移量 | 每个 `entry.offset` ≥ entriesEnd 且 < blobSize |

---

## ID 映射系统

每个可翻译的字符串都有两个必须保持同步的标识符：

| 标识符 | 类型 | 使用位置 |
|---|---|---|
| `ESP3DLabel` | C++ 枚举值 | 源代码 —— 传给 `translate()` |
| `file_id`（l_X） | `uint16_t` | SD 上的 `.lng` 文件、LNG1 blob 条目 |

该映射由 `ESP3DTranslationIdMap[]` 维护，这是一张由 X-macro 生成的编译期表：

```cpp
// X-macro definition format (in .inc files)
// ESP3D_TR_DEF(label_name, file_id, english_text)
ESP3D_TR_DEF(language, 0, "Language")
ESP3D_TR_DEF(yes,      1, "Yes")
...

// Expanded into:
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[] = {
    {0, ESP3DLabel::language},
    {1, ESP3DLabel::yes},
    ...
};
```

该服务使用 O(1) 快速路径：`fileIdForLabel()` 检查 `ESP3DTranslationIdMap[idx].label == label`（当该表按枚举顺序生成时为真），仅当这一假设不成立时才回退到线性扫描。

```cpp
static uint16_t fileIdForLabel(ESP3DLabel label) {
    uint16_t idx = static_cast<uint16_t>(label);
    if (idx < ESP3DTranslationIdMapSize &&
        ESP3DTranslationIdMap[idx].label == label) {
        return ESP3DTranslationIdMap[idx].file_id;   // O(1)
    }
    return getFileIdFromLabel(label);                // O(n) fallback
}
```

---

## 服务生命周期

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings（NVS）
    participant RES  as esp3d_resources（内存映射闪存）

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr"（或 "default" / ""）

    alt code == "default" 或为空
        SVC-->>MAIN: _started=true，_blob=nullptr（英语）
    else 请求的语言
        loop 槽位 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: blob 指针 + 大小
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: 比较代码（strcasecmp）
            alt 找到匹配
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char*（闪存常驻，无副本）

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### `begin()` 步骤

1. 清除所有状态（`_blob = nullptr`、`_blobSize = 0`、`_blobCount = 0`）。
2. 从 NVS 读取 `ESP3DSettingIndex::esp3d_ui_language`。
3. 如果存储的代码为空或为 `"default"`：标记为已启动并返回——此时使用英语。
4. 遍历三个分区槽（`lang1`、`lang2`、`lang3`）：
   - 通过 `esp3d_resources_get_blob()` 获取 blob 指针。
   - 使用 `validateLangBlob()` 进行校验。
   - 将 blob 的 `code` 字段（不区分大小写）与请求的代码比较。
   - 匹配时：存储 `_blob`、`_blobSize`、`_blobCount` 并跳出循环。
5. 如果没有槽匹配：记录错误并回退到英语（`_blob` 保持为 `nullptr`）。
6. 设置 `_started = true`。

### `end()` 步骤

清除 `_blob`、`_blobSize`、`_blobCount`。不触碰 NVS；语言偏好在重启后仍然保留。

---

## 翻译查找流程

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- 否 --> Z["return '???'"]
    B -- 是 --> C{标签有效？}
    C -- 否 --> Z
    C -- 是 --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- 是 --> F["在 LangBlobEntry[]\n中按 file_id 二分查找"]
    F --> G{找到了吗？}
    G -- 是 --> CHK{"与英语使用相同的 printf 转换吗？(a14)"}
    CHK -- 是 --> H["返回 blob + entry.offset\n（内存映射的 flash 指针）"]
    CHK -- 否 --> I
    G -- 否 --> I["esp3d_translations_english(label)\n（固件 .rodata 指针）"]
    E -- 否 --> I

    H --> J{包含 '%' 吗？}
    I --> J
    J -- 否 --> K["直接返回指针\n（零拷贝）"]
    J -- 是 --> L["用 vsnprintf 写入 localBuffer[64]\n若更大则 malloc"]
    L --> M["存入静态 std::string\n（在格式化互斥锁保护下）\n返回 c_str()"]
```

二分查找在已排序的 `LangBlobEntry` 数组上以 O(log n) 运行。存在于 blob 中的标签会直接返回指向 mmapped flash 的指针。不存在于 blob 中的标签（例如在打包构建之后才加入固件的标签）会透明地回退到英文。

**a14 安全规则：**

- **格式检查。** 只有当打包字符串与英文参考字符串具有完全相同、顺序一致的 `printf` 转换符时，才会使用它（`%%` 会被跳过；结尾处孤立的 `%` 也算作一个转换符）。否则 `translate()` 会读取缺失或错误的可变参数并可能导致崩溃：此时改用英文字符串，并记录一条错误日志，指明该字符串的 id。如果双方字符串都不含 `%`，则走无需检查的快速路径。因此语言包永远不会改变格式；需要数字的消息使用固定格式，围绕一个不含说明符的标签。
- **格式化互斥锁。** `translate()` 和 `getEntry()` 会从 LVGL 任务和 gcode 主机任务中被调用；共享的静态格式化缓冲区（`std::string`、`char[]`）现在在互斥锁保护下写入，因为此前并发且未同步的写入构成了数据竞争（有堆损坏风险）。返回的指针仍然是一个共享缓冲区：保留它的调用方（标题、单位标签）需要先复制一份。
- **内存不足。** 存储格式化后的翻译，或枚举语言包（`getLanguagesList()`）时会捕获 `std::bad_alloc`：记录一条包含空闲堆大小和最大块的错误日志，并返回目前已收集到的内容，而不是重置开发板。

---

## 语言列表管理

`getLanguagesList()` 会扫描全部三个分区槽位，以构建 `getLanguagesLabels()` 和 `getLanguagesValues()` 返回的列表。"English (default)" 条目始终以值 `"default"` 插入在最前面。

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

这些向量由 `languages_screen.cpp` 使用，用于填充语言选择界面。用户确认选择后，屏幕会将所选代码写入 NVS（`esp3d_ui_language`）并触发重启。下次启动时的 `begin()` 会锁定新的 blob。

---

## SD 卡语言包更新

当更新服务在 SD 卡上发现 `.lng` 文件时，会调用 `esp3d_lang_packs_update_from_sd()`（仅在启用 `ESP3D_SD_CARD_FEATURE` 时编译进来）。它会把 INI 格式的语言包转换为 LNG1 blob，并写入相应的分区槽位。

### .lng 文件格式

```ini
[info]
code        = fr
name        = Français
target_slot = 1          ; 1, 2, or 3 — must not be 0

[translations]
l_0  = Langue
l_1  = Oui
l_2  = Non
...
```

- 节名和键名不区分大小写。
- 字符串值支持转义序列：`\n`、`\t`、`\r`、`\\`。
- 未知的 `l_X` ID（在本次固件构建中不存在）会被静默跳过。
- 重复的 ID 保留首次出现的那个。
- 代码 `"default"` 为保留值，会被拒绝。

### 更新顺序

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["扫描 SD 根目录查找 /ui_*.lng"]
    B --> C{找到文件？}
    C -- 否 --> Z["返回 0"]
    C -- 是 --> D["malloc LngPackBuild\n（约 9 KB 堆内存，单块）"]
    D --> E{分配成功？}
    E -- 否 --> Z
    E -- 是 --> F["对每个 ui_*.lng 文件"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["通过 ESP3DConfigFile 解析 INI\n+ lngPackIniCallback()"]
    G1 --> G2["校验：slot、code、name、count"]
    G2 --> G3["按 file_id 对条目排序\n（插入排序）"]
    G3 --> G4["压缩池：\n将字符串移到实际条目之后"]
    G4 --> G5["就地组装 LangBlobHeader 与条目"]
    G5 --> G6["esp3d_resources_write_blob()\n→ 分区槽"]
    G6 --> H{成功？}
    H -- 是 --> I["重命名 /ui_x.lng → /ui_x.ok"]
    H -- 否 --> J["重命名 /ui_x.lng → /ui_x.bad"]
    I & J --> K["下一个文件"]
    K --> F
    F --> L["释放 LngPackBuild"]
    L --> M["返回已写入的数量"]
```

### 池压缩

`LngPackBuild` 从 `kLngPoolStart` 开始预分配池（最坏情况下的条目区域 = `40 + ESP3DTranslationIdMapSize × 4`）。解析完成后，实际条目数量已知，此时用 `memmove` 将池向左移动，以消除未使用的空隙。这样就避免了任何二次分配。

```
Before compaction:
[header 40B][entries×MAX][unused gap][pool strings]
                         ↑ kLngPoolStart

After compaction:
[header 40B][entries×actual][pool strings]
```

字符串偏移量在写入最终 blob 之前会先按位移量进行调整。

### 更新后的文件命名

| 结果 | 重命名为 |
|---|---|
| 成功 | `/ui_x.ok` |
| 失败 | `/ui_x.bad` |

如果目标名称已存在，则在重命名之前会将其改为带编号的变体（`/ui_x.ok1`、`/ui_x.ok2`、……），采用与主更新服务相同的模式。

---

## 数据结构

### `LangBlobHeader`（内部，`esp3d_translation_service.cpp`）

| 字段 | 类型 | 大小 | 描述 |
|---|---|---|---|
| `magic` | `char[4]` | 4 B | 必须为 `"LNG1"` |
| `code` | `char[8]` | 8 B | 语言代码，以 NUL 填充（例如 `"fr"`） |
| `name` | `char[24]` | 24 B | 显示名称，NUL 填充的 UTF-8 |
| `count` | `uint16_t` | 2 B | `LangBlobEntry` 记录的数量 |
| `reserved` | `uint16_t` | 2 B | 保留，必须为 0 |
| **总计** | | **40 B** | 由 `static_assert` 校验 |

### `LangBlobEntry`（内部，`esp3d_translation_service.cpp`）

| 字段 | 类型 | 大小 | 描述 |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | 数字 l_X 编号；数组按升序排列 |
| `offset` | `uint16_t` | 2 B | 从 blob 起始位置到 NUL 结尾字符串的字节偏移 |
| **总计** | | **4 B** | 由 `static_assert` 校验 |

### `ESP3DTranslationIdEntry`（`esp3d_translations_id_map.h`）

| 字段 | 类型 | 描述 |
|---|---|---|
| `file_id` | `uint16_t` | 在 `.lng` 文件和 LNG1 blob 中使用的数字 l_X 编号 |
| `label` | `ESP3DLabel` | 源代码中使用的内部枚举值 |

### `LngPackBuild`（内部匿名命名空间，仅用于 SD 更新）

| 字段 | 类型 | 描述 |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | 累积已解析的条目 |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | 工作缓冲区（8 192 B）；将成为最终的 blob |
| `poolPos` | `uint32_t` | 写入 `blob` 的游标（起始于 `kLngPoolStart`） |
| `count` | `uint16_t` | 累积的有效条目数量 |
| `slot` | `int` | 来自 `[info]` 中 `target_slot` 的目标槽位（1–3） |
| `code[9]` | `char` | 来自 `[info]` 的语言代码 |
| `name[25]` | `char` | 来自 `[info]` 的显示名称 |

整个更新过程中只分配一次 `malloc(sizeof(LngPackBuild))`（约 9 KB），随后立即释放。

---

## 公共 API 参考

### `ESP3DTranslationService`

#### 生命周期

| 方法 | 返回值 | 描述 |
|---|---|---|
| `begin()` | `bool` | 读取 NVS 语言设置，扫描分区槽位，固定活动 blob 的引用。成功时返回 `true`（包括回退到英语的情况）。 |
| `handle()` | `void` | 空操作；为与其他服务模块保持一致而存在。 |
| `end()` | `void` | 释放 blob 引用（`_blob = nullptr`）。NVS 设置会被保留。 |

#### 翻译访问

| 方法 | 返回值 | 描述 |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | 翻译 `label`，可选地进行 `printf` 风格的格式化。对于不含 `%` 的字符串，直接返回 mmap 的指针（零拷贝）。 |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | 返回未经格式化的原始翻译字符串。`%d`/`%s` 说明符原样保留（供 `[ESP460]` 命令转储使用）。 |
| `getEntry(ESP3DLabel label)` | `const char*` | 返回某个标签对应的 l_X 键字符串（例如 `"l_0"`）。供 WebUI/ESP3D 命令处理器使用。 |

#### 语言管理

| 方法 | 返回值 | 描述 |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | 扫描所有分区槽位并填充内部的标签/值向量。返回总数，其中包含内置的英语条目。 |
| `getLanguagesLabels()` | `std::vector<std::string>` | 显示名称（例如 `"Français"`）。需先调用 `getLanguagesList()`。 |
| `getLanguagesValues()` | `std::vector<std::string>` | 存储在 NVS 中的代码值（例如 `"fr"`）。需先调用 `getLanguagesList()`。 |
| `getLanguageCode()` | `const char*` | 当前活动的语言代码（英语时为 `"default"`）。 |

#### 状态

| 方法 | 返回值 | 描述 |
|---|---|---|
| `started()` | `bool` | 在 `begin()` 调用成功后为 `true`。 |

### 全局实例

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

所有屏幕都直接调用 `esp3dTranslationService.translate(ESP3DLabel::some_label)`。

### C 辅助函数（SD 更新）

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

扫描 SD 根目录下的 `/ui_*.lng` 文件，将每个文件转换为 LNG1 blob，写入文件中 `[info]` 段里 `target_slot` 所指定的槽位，然后把文件重命名为 `.ok` 或 `.bad`。返回成功写入的语言包数量。

### C 英文回退

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

为任意标签返回指向固件 `.rodata` 的指针。当活动 blob 中没有该标签的条目，或未加载任何 blob（英文模式）时，由 `lookup()` 调用。

---

## 配置常量

`main/display/esp3d_lang_packs.h` 中的所有常量都由 `tools/build_scripts/generate_resources.py` 自动生成，不得手动编辑。

| 常量 | 值 | 说明 |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | `ui_resources` 分区中的语言槽位数量 |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | 每个槽位的最大 blob 大小（字节） |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | 槽位 1 的 djb2 资源 ID |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | 槽位 2 的 djb2 资源 ID |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | 槽位 3 的 djb2 资源 ID |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | `kLangSlotIds[]` 数组的初始化值 |

该服务通过以下方式把槽位索引映射为资源 ID：

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

当前语言的 NVS 键为 `ESP3DSettingIndex::esp3d_ui_language`（一个短字符串，例如 `"fr"` 或 `"default"`）。

---

## 内存方面的考虑

翻译服务的设计目标是在 ESP32 严苛的堆内存限制下运行（在蓝牙模式下可用堆内存低至约 10 KB）。

| 方面 | 策略 |
|---|---|
| 字符串存储 | 直接指向内存映射 flash 或 `.rodata` 的指针 —— 不在 DRAM 中复制 |
| ID 映射表 | 以 `static const` 数组形式存储在 flash 中（而非 DRAM） |
| 语言列表 | `std::vector<std::string>` 仅在调用 `getLanguagesList()` 时构建 |
| `translate()` 格式化 | 对短字符串使用栈上的 `char localBuffer[64]`；仅当格式化结果超过 63 字节时才回退到 `malloc`（复制到 `static std::string` 后立即释放） |
| SD 更新缓冲区 | 单次 `malloc(sizeof(LngPackBuild))` ≈ 9 KB；仅在更新期间分配，之后立即释放 |
| 槽位校验 | `validateLangBlob()` 完全在内存映射区域内完成校验；不会将数据复制到 DRAM |

**关键**：当需要格式化时，`translate()` 返回的是 `static std::string::c_str()` 指针。下一次带格式说明符调用 `translate()` 会使该指针失效。调用方必须立即使用结果，或在发起下一次格式化翻译调用之前先将其复制出来。

---

## 编写语言包

1. **获取字符串列表** —— 运行 `tools/language_packs/build_template.py`，生成一个包含所有 `l_X` 键及其英文默认值的 `.lng` 模板。

2. **填写翻译** —— 编辑 `[translations]` 部分。支持的转义序列：`\n`、`\t`、`\r`、`\\`。按相同顺序保留英文文本中的每一个 `%d` / `%s` / `%lu`……：转换符不一致的字符串会被忽略并以英文显示（a14）。

3. **设置元数据** —— 在 `[info]` 部分中：
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. 使用 `tools/language_packs/audit_translations.py` 进行**审计**，检测缺失或未知的键。

5. **通过 SD 卡部署** —— 将文件以 `/ui_mypack.lng` 的名称复制到 SD 卡根目录（名称必须以 `ui_` 开头，并以 `.lng` 结尾）。下次启动时，更新服务会转换该文件，并将其重命名为 `/ui_mypack.ok`。之后即可在 **设置 → 语言** 中选择写入该位置的语言代码。

6. **通过构建系统部署** —— 将 `.lng` 文件放入资源清单，使 `generate_resources.py` 在构建时将其包含进来。完整流程参见 `docs/ui_resources/development.md`。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings`（NVS）存储当前活动语言代码；`ESP3DX::begin()` 调用 `esp3dTranslationService.begin()` |
| [`values`](values.md) | 语言变更后，`ESP3DValues` 可观察系统会触发界面刷新 |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` 生成 `esp3d_lang_packs.h`；`build_template.py` 与 `audit_translations.py` 支持语言包编写 |
| [`Storage_&_Configuration`](Storage_and_Configuration.md)（通过 `config_file` 模块） | `ESP3DConfigFile` 解析来自 SD 的 `.lng` INI 文件；`esp3d_sd` 为更新扫描提供目录遍历 |


## 设计文档（代码仓库）

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
