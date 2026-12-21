---
title: "翻譯的使用"
---

# 翻譯的使用
相關原始碼檔案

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

## 目的與範圍

本頁說明 PiBot CNC Pendant 韌體中使用的國際化（i18n）系統。內容詳述如何使用 X-macro 模式新增可翻譯字串、語言檔案的結構、`ESP3DTranslationService` 的架構，以及執行期語言切換的流程。

此系統專為高記憶體效率而設計：作用中的翻譯使用記憶體對應的 `LNG1` blob，並搭配常駐 flash 的英文備援表，確保字串儲存完全不佔用 DRAM。

---

## 翻譯系統架構

翻譯系統採用三重展開的 X-macro 模式。單一則翻譯字串的定義，會用來產生 `ESP3DLabel` 列舉、供檔案型 ID 使用的查詢對應表，以及儲存在 flash `.rodata` 中的預設英文字串值。

### 翻譯資料流程

來源：[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## 實作細節

### X-Macro 模式

系統依賴 `ESP3D_TR_DEF(label, id, text)` 巨集。它會在不同的脈絡中展開：

1. 列舉產生：在 `esp3d_translations_list.h` 中，它會建立 C++ 程式碼所使用的 `ESP3DLabel` enum class。[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. 英文備援表：在 `esp3d_translations_init.cpp` 中，它會填入 `kEnglishTexts[]`，一個儲存在 flash 中的 `const char* const` 陣列。[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. ID 對應：在 `esp3d_translations_id_map.h` 中，它會建立列舉與語言包中使用的穩定 `file_id`（以 `l_X` 表示）之間的對應。[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### 固定 ID 範圍

為避免核心 UI 元素與特定 CNC 韌體功能之間產生衝突，ID 被劃分成數個區間：

- 0-499：核心 UI 標籤（Settings、Files、Info）。[tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999：CNC 系統標籤（Jogging、Probing、Tool Change）。[tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000+：目標特定標籤（FluidNC/grblHAL 專屬功能）。[tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

來源：[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## 使用語言檔案

語言檔案有兩種形式：供開發使用的原始 `.lng` 文字檔案，以及供正式使用、儲存在 `ui_resources` 分割區中的二進位 `LNG1` blob。

### 檔案格式（.lng）

原始檔使用 INI 風格格式，包含 `[translations]` 與 `[info]` 區段。[tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X：此鍵代表在 `.inc` 檔案中定義的固定 ID。ID 是永久性的，一經指派就絕不可變更。[tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0：依慣例，ID 0 是該語言本身的名稱。[tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

來源：[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### 二進位 Blob 版面配置（LNG1）

為提升執行期效能，翻譯會透過 `lang_packs.py` 編譯為二進位 blob。其版面配置包含：

1. 標頭：40 位元組的 `LangBlobHeader`，包含 magic `'LNG1'`、語言代碼與項目數量。[main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. 索引：已排序的 `LangBlobEntry` 陣列，包含 `file_id` 與字串偏移量。[main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. 字串池：以 NUL 結尾的 UTF-8 字串。[main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

來源：[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## 在程式碼中使用翻譯

### 存取字串

主要介面為 `esp3dTranslationService.translate(ESP3DLabel label, ...)`。它支援 `printf` 風格的格式化，且在不需要格式化時，會直接傳回指向 mmapped flash 或 `.rodata` 的指標（零複製）。[main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

對於需要原始字串的應用（例如 `[ESP460]DUMP` 命令），會使用 `getRawTranslation()` 以保留格式指定符。[main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### 語言管理

`ESP3DTranslationService` 單例（singleton）負責管理翻譯資料的生命週期：

1. 掃描：`getLanguagesList()` 會掃描分割區槽位（由 `ESP3D_LANG_SLOT_IDS_INIT` 識別），尋找可用的 `LNG1` blob。[main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. 載入：`begin()` 會讀取語言設定（`ESP3DSettingIndex::esp3d_ui_language`），並對應映射該 flash 分割區的 blob。[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. 查詢：`lookup(label)` 會先以二元搜尋檢查作用中的二進位 blob；若缺少該標籤或尚未載入任何 blob，則退回使用 `esp3d_translations_english(label)`。[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

來源：[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## 新增可翻譯字串

要為韌體新增字串：

1. 判斷類別：選擇 Core（0-499）、System（500-999）或 Target（1000+）。
2. 編輯 .inc 檔案：在適當區段的末端新增一個 `ESP3D_TR_DEF`。

- 範例：`ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. 在 UI 中使用：參照新的列舉成員：`ESP3DLabel::my_new_status`。
4. 更新翻譯：在 `.lng` 檔案中新增 `l_550=Status Actif`。

### 新字串的實作流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant INC as .inc 定義檔案
    participant SVC as ESP3DTranslationService
    participant UI as UI 元件
    Dev->>INC: 新增 ESP3D_TR_DEF(my_label | 200 | "Hello")
    Note over INC: 展開會產生 ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: 在 LNG1 blob 中對 ID 200 進行二元搜尋
    SVC-->>UI: 傳回 "Bonjour"（例如法語語言包）
    SVC-->>UI: 傳回 "Hello"（來自 .rodata 的英文備援）
```

來源：[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

---

## 測試與除錯

- 驗證：服務會在初始化期間驗證二進位資料區塊，檢查「LNG1」魔術標頭、項目排序以及字串結尾。[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- 缺少標籤：若標籤索引超出內部資料表範圍，備援機制會傳回 `???`。[main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- 傾印輸出：`ESP460` 指令可傾印目前的翻譯資料表以供驗證。[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- 語言選擇：`languages_screen`（透過 `ListMenuScreen` 實作）會掃描檔案系統／分割區以找出可用的語言包，因而可在執行階段切換語言。[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

來源：[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
