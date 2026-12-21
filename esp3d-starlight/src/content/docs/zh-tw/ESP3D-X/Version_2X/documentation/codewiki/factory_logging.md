---
title: "工廠日誌模組"
---

# 工廠日誌模組

`factory_logging` 模組為 Factory 應用程式提供一個極簡且獨立自主的除錯日誌開關。它定義了一個於編譯時期受開關控制的日誌巨集（`FACTORY_LOGD`），以及一個於執行時期運作的輔助常式（`factory_log_silence_sd_stack`），用以抑制 SD/FAT 驅動程式的鉅細靡遺輸出。這兩個基本元素搭配起來，能在正式產品中維持乾淨的 UART 輸出，同時仍可在開發階段進行標的性的除錯輸出——且完全不需要依賴主韌體的 `esp3d_log` 基礎設施。

---

## 架構總覽

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|定義| B["FACTORY_LOG_LEVEL<br/>0 或 1"]

    B -->|"0－正式版預設"| C["FACTORY_LOGD<br/>→ 空操作 do{}while(0)"]
    B -->|"1－除錯建置"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>建置時覆疊"] -->|"嚴格日誌上限<br/>位於 app_main 之前"| F["ESP-IDF 開機紀錄<br/>於靜態階段屏蔽"]

    D -->|"將 sdkconfig 上限提升至 INFO"| G["SD 堆疊於執行期<br/>轉為詳細輸出"]
    G -->|執行期修正| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"啟動時呼叫一次"| H
    J -->|"全程使用"| MACRO["FACTORY_LOGD"]
    J -->|"永遠啟用"| K["ESP_LOGW / ESP_LOGE<br/>警告與錯誤"]
```

本模組刻意採用**單一標頭檔設計**：每塊開發板都會將 `factory_log.h` 複製到自己的 `Factory/main/` 目錄中。不存在共用元件的相依性——工廠應用程式是一個獨立的 ESP-IDF 專案，與主韌體的元件樹完全隔離。

---

## 模組脈絡

`factory_logging` 模組是[工廠應用程式與開機程式](factory_app.md)的子模組。它僅在工廠應用程式內部被使用，且**不相依於主韌體的 `esp3d_log` 系統**（其文件見 `docs/guides/esp3d_log_guide.md`）。

```mermaid
graph LR
    subgraph Factory_Application["工廠應用程式"]
        FL["factory_logging<br/>factory_log.h"]
        CORE["factory_core<br/>main.c"]
        GFX["factory_graphics<br/>gfx.c"]
        SD["factory_sdcard<br/>sdcard.c"]
        BTN["factory_buttons<br/>buttons.c"]
        BUZ["factory_buzzer<br/>buzzer.c"]
        ENC["factory_encoder<br/>encoder.c"]
        FL --> CORE
        FL --> GFX
        FL --> SD
        FL --> BTN
        FL --> BUZ
        FL --> ENC
    end

    subgraph Build_System["建置系統"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"靜態日誌上限覆寫"| FL
    end

    subgraph ESP_IDF["ESP-IDF 執行階段"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|封裝| ESPLOG
    end
```

---

## 檔案配置

此標頭檔會在各開發板各自的 `Factory/main/` 目錄下重複複製一份。所有副本皆**完全相同**——該檔案並未透過 CMake 元件共用，目的是讓每個 factory 專案都能自行獨立、各自建置。

| 開發板 | 路徑 |
|---|---|
| esp32\_3248s035c | `boards/esp32_3248s035c/Factory/main/factory_log.h` |
| esp32\_3248s035r | `boards/esp32_3248s035r/Factory/main/factory_log.h` |
| esp32s3\_4827s043c | `boards/esp32s3_4827s043c/Factory/main/factory_log.h` |
| esp32s3\_8048\_touch\_lcd\_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/factory_log.h` |
| esp32s3\_8048s043c | `boards/esp32s3_8048s043c/Factory/main/factory_log.h` |
| esp32s3\_8048s050c | `boards/esp32s3_8048s050c/Factory/main/factory_log.h` |
| esp32s3\_8048s070c | `boards/esp32s3_8048s070c/Factory/main/factory_log.h` |
| esp32s3\_bzm\_tft35\_gt911 | `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` |
| esp32s3\_hmi43v3 | `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` |
| esp32s3\_zx3d50ce02s\_usrc\_4832 | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` |
| pibot\_pendant\_v1\_0 | `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` |

---

## API 參考

### 編譯期常數：`FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| 屬性 | 值 |
|---|---|
| **預設值** | `0` — 生產模式；所有 `FACTORY_LOGD` 呼叫都會變成 no-op |
| **設定方式** | 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 選項設定 |
| **範圍** | 與 sdkconfig 中的全域 `CONFIG_LOG_DEFAULT_LEVEL` 無關 |

> ⚠️ 此常數**僅**控制 `FACTORY_LOGD` 呼叫。無論此值為何，`ESP_LOGW` 與 `ESP_LOGE` 一律為作用中。

---

### 巨集：`FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**參數**

| 參數 | 類型 | 說明 |
|---|---|---|
| `tag` | `const char *` | ESP-IDF 日誌標籤字串（例如 `"factory_sdcard"`） |
| `fmt` | `const char *` | `printf` 風格的格式字串 |
| `...` | variadic | 格式參數 |

**行為**

| 模式 | 展開 | 執行期成本 |
|---|---|---|
| 正式版本（`FACTORY_LOG_LEVEL=0`） | `do {} while (0)`——空敘述 | 零——由編譯器消除 |
| 除錯（`FACTORY_LOG_LEVEL=1`） | `ESP_LOGI(tag, fmt, ...)` | 一般的 ESP-IDF 日誌路徑 |

**使用範例**

```c
#include "factory_log.h"

static const char *TAG = "factory_sdcard";

esp_err_t sdcard_mount(void) {
    FACTORY_LOGD(TAG, "Mounting SD card...");
    // ... mount logic ...
    FACTORY_LOGD(TAG, "SD card mounted at /sdcard");
    return ESP_OK;
}
```

---

### 函式：`factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

透過程式 `esp_log_level_set()` 將每個相關的驅動程式標籤設為 `ESP_LOG_NONE`，以抑制 ESP-IDF SD/FAT 驅動程式子系統所輸出的詳細執行階段資訊。

**已靜音的標籤**

| 標籤 | 驅動程式元件 |
|---|---|
| `sdmmc` | SD/MMC 核心驅動程式 |
| `vfs_fat_sdmmc` | SD 上 FAT 的 VFS 層 |
| `sdmmc_periph` | SD 週邊 HAL |
| `sdmmc_req` | SD 請求佇列 |
| `sdmmc_common` | SD 共用公用程式 |
| `fatfs` | FatFS 檔案系統 |
| `sdspi` | SD over SPI 驅動程式 |
| `sd_diskio` | SD 磁碟 I/O 層 |

**呼叫位置**：在 `app_main()` 開始時呼叫一次，位於第一次呼叫 `sdcard_mount()` 之前。

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **為什麼除錯版本需要這樣做**：當 `FACTORY_LOG_LEVEL=1` 時，建置會使用基礎的 `sdkconfig`，該設定會將全域記錄上限提升至 `INFO`。這會導致 SD/FAT 驅動程式堆疊發出其自身的內部進度訊息——與出廠邏輯無關——使得 UART 輸出難以閱讀。`factory_log_silence_sd_stack()` 會在初始化之後，於執行階段重新靜音這些特定的標籤。

---

## 兩層靜音策略

本模組使用兩種互補的機制來控制記錄輸出，各自針對開機過程的不同階段：

```mermaid
sequenceDiagram
    participant BUILD as 建置系統
    participant BOOT  as ESP-IDF 開機（於 app_main 之前）
    participant APP   as app_main()
    participant UART  as UART 輸出

    BUILD->>BUILD: 套用 sdkconfig.prod_log 覆寫層<br/>（僅在 ENABLE_FACTORY_DEBUG_LOG=OFF 時）
    Note over BUILD: 靜默 spi_flash、esp_partition、<br/>fatfs/sdmmc 開機橫幅與啟動日誌
    BOOT->>UART: ESP-IDF 內部開機日誌<br/>（依 sdkconfig 上限篩選）
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: 動態 esp_log_level_set(NONE)<br/>套用至全部 8 個 SD/FAT 驅動程式標籤
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>（僅在 FACTORY_LOG_LEVEL=1 時）
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>（永遠啟用，兩種模式皆是）
```

| 層級 | 機制 | 階段 | 控制內容 |
|---|---|---|---|
| **靜態** | `sdkconfig.prod_log` 建置覆寫層 | 在 `app_main()` 之前 | ESP-IDF 開機橫幅、`spi_flash`、`esp_partition`、早期 FAT/SD 啟動記錄 |
| **動態** | `factory_log_silence_sd_stack()` | 在 `app_main()` 內部 | 全部 8 個驅動程式標籤的 SD/FAT 驅動程式執行階段雜訊 |

---

## 建置設定

### 啟用除錯記錄

每塊開發板的 `Factory/CMakeLists.txt` 都提供一個控制記錄的選項。啟用時，它會：
1. 定義 `FACTORY_LOG_LEVEL=1`，使 `FACTORY_LOGD` 展開為 `ESP_LOGI`
2. 選取基礎 `sdkconfig`（INFO 上限），而非 `sdkconfig.prod_log` 覆寫層

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

若要啟用除錯記錄進行建置：

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### 日誌層級矩陣

| 建置模式 | `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 輸出 | 使用的 sdkconfig | 執行時期的 SD 堆疊 |
|---|---|---|---|---|
| **正式版** | `0` | 無（no-op） | `sdkconfig.prod_log`（嚴格上限） | 在建置層級即已靜默 |
| **除錯版** | `1` | `ESP_LOGI(...)` | 基礎 `sdkconfig`（INFO 上限） | 在執行時期透過 `factory_log_silence_sd_stack()` 靜默 |

---

## 資料流

```mermaid
flowchart TD
    A["開發者呼叫<br/>FACTORY_LOGD(TAG, msg)"] --> B{"FACTORY_LOG_LEVEL？"}
    B -->|"0 - 量產"| C["巨集 → do{}while(0)<br/>零額外開銷，無輸出"]
    B -->|"1 - 除錯"| D["巨集 → ESP_LOGI(TAG, msg)"]
    D --> E{"ESP-IDF 記錄等級<br/>套用於此 TAG？"}
    E -->|> ESP_LOG_NONE| F["訊息輸出<br/>至 UART"]
    E -->|"== ESP_LOG_NONE<br/>(由 factory_log_silence_sd_stack 設定)"| G["訊息被抑制"]

    H["ESP_LOGW / ESP_LOGE 呼叫"] --> I["一律輸出<br/>不受 FACTORY_LOG_LEVEL 影響"]
```

---

## 與主韌體日誌的關係

factory 應用程式的日誌系統與主韌體的 `esp3d_log` 基礎設施**完全分離**。兩者僅共用底層的 ESP-IDF `esp_log.h` 層。

| 面向 | factory 應用程式（`factory_log.h`） | 主韌體（`esp3d_log`） |
|---|---|---|
| 主要巨集 | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| 後端 | `ESP_LOGI` — 直接呼叫 ESP-IDF | 可插拔：serial、SD、telnet、WebSocket、UART2 |
| 執行期鉤子 | 無 | `esp3d_log_register_hook` |
| 詳細度控制 | 編譯時期（`FACTORY_LOG_LEVEL`） | 兩層：`esp3d_log`（永遠輸出）／`esp3d_log_d`（僅除錯） |
| 範圍 | 僅限 factory 獨立應用程式 | 完整的主韌體堆疊 |
| 是否與主韌體共用程式碼 | 否 | 是 — `components/esp3d_log/` |

關於主韌體日誌的詳細說明，請參見 `docs/guides/esp3d_log_guide.md`。

---

## 相依性

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|包含| ESPLOG["esp_log.h<br/>ESP-IDF 內建"]
    FL -.->|被使用於| CORE["factory_core<br/>main.c"]
    FL -.->|被使用於| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|被使用於| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|被使用於| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|被使用於| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|被使用於| ENC["factory_encoder<br/>encoder.c"]
```

**外部相依性**：僅使用 ESP-IDF 的 `esp_log.h`。  
**內部相依性**：無 —— 對任何主韌體元件沒有連結時期的相依性。

---

## 設計說明

- **僅標頭檔（Header-only）**：整個模組就是單一一個 `#pragma once` 標頭檔，沒有 `.c` 檔案，也沒有向 CMake 註冊元件。被納入的成本為零。
- **正式版零成本**：`FACTORY_LOGD` 會展開為 `do {} while (0)`。所有最佳化編譯器都會將其完全消除 —— 不會產生任何指令，也不會有任何字串常數被輸出到正式版二進位檔中。
- **正式版沒有字串表**：因為當 `FACTORY_LOG_LEVEL=0` 時 `FACTORY_LOGD` 是無操作（no-op），所以 `tag` 與 `fmt` 字串常數永遠不會被輸出到正式版的 flash 映像檔中。
- **警告與錯誤永遠啟用**：直接使用 `ESP_LOGW` 與 `ESP_LOGE` —— 它們繞過 `FACTORY_LOGD`，永遠不會被閘控關閉。嚴重問題在正式版與除錯版建置中都會保持可見。
- **每塊主機板各自一份是刻意設計**：此標頭檔是被複製多份，而非放在共用元件中。每塊主機板的 `Factory/` 目錄都是一個獨立的 ESP-IDF 專案；若使用共用元件，就需要共同的註冊機制或 `EXTRA_COMPONENT_DIRS` 的串接設定，這與工廠應用程式的隔離模型相互牴觸。
- **`static inline` 函式**：`factory_log_silence_sd_stack()` 宣告為 `static inline`，以避免在同一個工廠建置中，該標頭檔被納入多個編譯單元時產生重複符號的連結錯誤。

---

## 相關文件

- [Factory Application & Bootloader](factory_app.md) — 上層模組；包含 factory app 的進入點（`app_main`）以及所有 factory 子模組
- [Factory SD Card](factory_sdcard.md) — SD 卡模組，其詳細的驅動程式輸出由 `factory_log_silence_sd_stack()` 抑制
- `docs/guides/esp3d_log_guide.md` — 韌體日誌系統主文件（`esp3d_log` 巨集、後端、hook API）；與本模組不同
- `docs/Factory/` — Factory app 與自訂 bootloader 的總覽文件
