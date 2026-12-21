---
title: "開發指南"
---

# 開發指南
相關原始碼檔案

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

本文件為擴充或修改 PiBot CNC Pendant 韌體的開發者提供實務指引。內容涵蓋常見的開發工作，包括新增設定、建立畫面、擴充 G-code 支援，以及使用翻譯系統。

相關文件：

- 關於系統架構總覽，請參閱[系統架構](Board_Support_Packages.md)
- 關於設定管理細節，請參閱[設定管理](Communication_Transports.md)
- 關於 UI 系統架構，請參閱[使用者介面系統](ui_components.md)
- 關於 G-code 處理程式細節，請參閱[G-code 處理程式服務](UI_Framework_and_Screens.md)

---

## 核心架構模式

在進入具體的開發工作之前，先了解這些基礎模式，對於維持程式碼品質與一致性至關重要。

### 設定用的 X-Macro 模式

韌體使用 X-Macro 在單一位置定義設定，並在編譯時期同時產生列舉值與後設資料表格。這確保了設定識別碼與其儲存鍵之間的一致性。

標題：設定產生流程

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc ESP3D_SET_DEF 巨集"]
    TARGET_DEFS["esp3d_target_settings_defs.inc 目標專屬巨集"]
    ENUM_GEN["列舉產生 #include 於 esp3d_settings.h"]
    TABLE_GEN["表格產生 #include 於 esp3d_settings.cpp"]
    ENUM["ESP3DSettingIndex 列舉 公開 API 識別碼"]
    TABLE["ESP3DSettingsData#91;#93; 後設資料表格"]
    VALIDATION["編譯時期驗證 NVS 鍵長度檢查"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

Sources: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119), [main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### UI 資源管理

Icons and fonts are not compiled into the firmware but reside in a dedicated `ui_resources` flash partition. This allows for customization without full firmware reflashing.

Title: UI Resource Build Flow

```mermaid
flowchart LR
    PNG["PNG 來源 resources/resolution/"]
    FNT["字型來源 resources/fonts/"]
    CFG["resources_config.py 中繼資料"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Flash 分割區"]
    HDR["esp3d_ui_offsets.h 已編譯的偏移量"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

來源：[docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56)、[docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28)、[tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### 元件生命週期模式

所有 UI 元件都遵循嚴格的兩階段銷毀模式，以避免來自延遲送達的硬體事件或回呼所造成的競態條件。

標題：UI 元件生命週期

來源：[main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107)、[main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## 建置系統與功能旗標

韌體使用與 ESP-IDF 整合的 CMake 建置系統。功能選取是透過根目錄 `CMakeLists.txt` 中的 `OPTION()` 旗標處理，之後再於 `cmake/features.cmake` 中轉譯為 C++ 前置處理器定義。

- 韌體目標：一次只能啟用一個韌體目標（例如 `TARGET_FW_FLUIDNC`）[cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43)。
- 硬體功能：`HARDWARE_ENCODER` 或 `HARDWARE_BUTTONS` 等旗標會控制特定輸入驅動程式是否納入建置 [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95)。
- 資源限制：在沒有 PSRAM 的 ESP32 開發板上，WiFi 與藍牙為互斥，以避免記憶體競爭 [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)。
- 記錄後端：`ESP3D_LOG_BACKEND` 旗標（0=Serial、1=SD、2=UART2、3=Telnet、4=WebSocket）會決定要連結哪個輸出模組 [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)。

細節請參閱[建置系統與功能旗標](guide_build_system.md)。

來源：[CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55)、[cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)、[cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77)、[main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## 新增畫面

畫面是主要的 UI 容器。新增畫面需要擴充 `GenericScreen` 類別，並在 `UIManager` 中註冊新的類型。

1. 列舉定義：在 `ESP3DScreenType` 中新增一個值[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)。
2. 實作：建立一個新的類別／命名空間，並遵循 `GenericScreen` 的模式來繼承。
3. 註冊：更新集中式的 `createScreen()` 函式，以便實例化你的類別 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)。

細節請參閱[新增畫面](guide_adding_screens.md)。

來源：[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)、[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## 新增設定

設定是儲存在 NVS 中的持久性設定值。系統使用定義於 `.inc` 檔案中的 X-Macro 模式來管理後設資料、驗證與預設值。

- 定義：修改 `esp3d_settings_defs.inc` 或 `esp3d_target_settings_defs.inc`。
- 驗證：在 `esp3d_settings.cpp` 的 `isValidIntegerSetting()` 或類似函式中實作自訂邏輯。
- 存取：使用 `esp3dTftsettings.readUint32()` 或 `esp3dTftsettings.readString()`。

細節請參閱[新增設定](guide_adding_settings.md)。

來源：[main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108)、[main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## 新增即時數值

`esp3dTftValues` 服務負責管理即時系統狀態（例如位置、狀態）。

- 索引：在 `ESP3DValuesIndex` 中新增一個索引。
- 傳遞：更新 G-code 狀態解析器，以取出並設定該數值。
- 訂閱：畫面可以使用 `add_callback()` 訂閱更新[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)。

細節請參閱[新增即時數值](guide_adding_realtime_values.md)。

來源：[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)、[main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## 擴充 G-code 支援

G-code 處理集中在 `ESP3DGcodeHandlerService`。

- 命令：擴充 `sendGcode()` 以支援新的自訂命令。
- 解析：修改解析邏輯，以處理控制器狀態報告中的新欄位（例如 `MPos`、`WCO` 或自訂韌體欄位）。

細節請參閱[擴充 G-code 支援](guide_extending_gcode.md)。

來源：[main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## 使用翻譯

翻譯系統使用 X-Macro 將翻譯直接編譯進韌體，避免核心 UI 字串依賴外部檔案。

- 標籤：在 `esp3d_translations_defs.inc` 中新增 `ESP3D_TR_DEF` 項目[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)。
- 英文備援：更新 `esp3d_translations_init.cpp` 中的英文表格[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)。
- 使用方式：使用 `esp3dTranslationService.translate(ESP3DLabel::my_label)` 來取得字串。

如需詳細資訊，請參閱[翻譯協作](guide_translations.md)。

來源：[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)、[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)、[tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## 建立自訂 UI 元件

可重複使用的元件應繼承標準的生命週期模式，以確保穩定性。

- 生命週期：實作 `prepareForDestruction()` 來清理 LVGL 物件與計時器 [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)。
- 註冊：使用 `ComponentType` 來識別元件 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)。

如需詳細資訊，請參閱[建立自訂 UI 元件](guide_custom_ui_components.md)。

來源：[main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)、[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## 除錯與測試

韌體包含數個用於開發的工具：

- 記錄：使用 `esp3d_log()` 輸出僅供除錯的訊息 [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187)。
- 功能旗標：在 `CMakeLists.txt` 中切換功能，以隔離元件 [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79)。
- 安全檢查：`cmake/sanity_check.cmake` 指令碼可在建置時防止無效的硬體／軟體組合 [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)。

如需詳細資訊，請參閱[除錯與測試](guide_debugging.md)。

來源：[main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187)、[CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79)、[cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## 設計文件（儲存庫）

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
