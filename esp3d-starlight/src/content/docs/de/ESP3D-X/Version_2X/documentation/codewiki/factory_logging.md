---
title: "Factory-Logging-Modul"
---

# Factory-Logging-Modul

Das Modul `factory_logging` stellt ein minimales, eigenständiges Debug-Log-Gate für die Factory-Anwendung bereit. Es definiert ein Logging-Makro (`FACTORY_LOGD`), das nur zur Compile-Zeit eingebunden wird, sowie einen Laufzeit-Helfer (`factory_log_silence_sd_stack`), der die ausführliche Ausgabe des SD/FAT-Treibers unterdrückt. Gemeinsam halten diese beiden Primitiva die UART-Ausgabe in der Produktion sauber, erlauben gleichzeitig aber gezielte Debug-Ausgaben während der Entwicklung — ohne jede Abhängigkeit von der `esp3d_log`-Infrastruktur der Haupt-Firmware.

---

## Architekturübersicht

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|definiert| B["FACTORY_LOG_LEVEL<br/>0 oder 1"]

    B -->|"0 - Produktionsstandard"| C["FACTORY_LOGD<br/>→ keine Aktion do{}while(0)"]
    B -->|"1 - Debug-Build"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>Overlay zur Build-Zeit"] -->|"strenge Log-Obergrenze<br/>vor app_main"| F["ESP-IDF-Boot-Logs<br/>statisch stummgeschaltet"]

    D -->|"hebt die sdkconfig-Obergrenze auf INFO"| G["SD-Stack wird<br/>zur Laufzeit ausführlicher"]
    G -->|Korrektur zur Laufzeit| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"einmal beim Start aufrufen"| H
    J -->|"durchgängig verwendet"| MACRO["FACTORY_LOGD"]
    J -->|"immer aktiv"| K["ESP_LOGW / ESP_LOGE<br/>Warnungen und Fehler"]
```

Das Modul ist bewusst als **Design mit einer einzigen Header-Datei** ausgelegt: Jedes Board kopiert `factory_log.h` in sein eigenes Verzeichnis `Factory/main/`. Es gibt keine Abhängigkeit von einer gemeinsamen Komponente — die Factory-App ist ein eigenständiges ESP-IDF-Projekt, das vollständig vom Komponentenbaum der Haupt-Firmware isoliert ist.

---

## Modulkontext

Das Modul `factory_logging` ist ein Submodul der [Factory-Anwendung & Bootloader](factory_app.md). Es wird ausschließlich innerhalb der Factory-App verwendet und hat **keine Abhängigkeit vom `esp3d_log`-System der Haupt-Firmware** (dokumentiert in `docs/guides/esp3d_log_guide.md`).

```mermaid
graph LR
    subgraph Factory_Application["Factory-Anwendung"]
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

    subgraph Build_System["Build-System"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"statische Obergrenze des Logs überschreiben"| FL
    end

    subgraph ESP_IDF["ESP-IDF-Laufzeit"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|kapselt| ESPLOG
    end
```

---

## Dateistruktur

Die Header-Datei wird für jedes Board getrennt im Verzeichnis `Factory/main/` des jeweiligen Boards dupliziert. Alle Kopien sind **identisch** — die Datei wird nicht über eine CMake-Komponente geteilt, damit jedes Factory-Projekt eigenständig und unabhängig baubar bleibt.

| Board | Pfad |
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

## API-Referenz

### Compile-Zeit-Konstante: `FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| Attribut | Wert |
|---|---|
| **Standard** | `0` — Produktionsmodus; alle `FACTORY_LOGD`-Aufrufe werden zu No-Ops |
| **Festgelegt durch** | Option `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` |
| **Geltungsbereich** | Unabhängig vom globalen `CONFIG_LOG_DEFAULT_LEVEL` in sdkconfig |

> ⚠️ Diese Konstante steuert **nur** `FACTORY_LOGD`-Aufrufe. `ESP_LOGW` und `ESP_LOGE` sind unabhängig von diesem Wert immer aktiv.

---

### Makro: `FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**Parameter**

| Parameter | Typ | Beschreibung |
|---|---|---|
| `tag` | `const char *` | ESP-IDF-Log-Tag-Zeichenkette (z. B. `"factory_sdcard"`) |
| `fmt` | `const char *` | `printf`-ähnliche Formatzeichenkette |
| `...` | variadisch | Formatargumente |

**Verhalten**

| Modus | Expansion | Laufzeitkosten |
|---|---|---|
| Produktion (`FACTORY_LOG_LEVEL=0`) | `do {} while (0)` — leere Anweisung | Keine — vom Compiler eliminiert |
| Debug (`FACTORY_LOG_LEVEL=1`) | `ESP_LOGI(tag, fmt, ...)` | Normaler ESP-IDF-Log-Pfad |

**Verwendungsbeispiel**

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

### Funktion: `factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

Unterdrückt ausführliche Laufzeitausgaben des ESP-IDF-SD/FAT-Treibersubsystems, indem jeder relevante Treiber-Tag mit `esp_log_level_set()` auf `ESP_LOG_NONE` gesetzt wird.

**Stummgeschaltete Tags**

| Tag | Treiberkomponente |
|---|---|
| `sdmmc` | SD/MMC-Kerntreiber |
| `vfs_fat_sdmmc` | VFS-Schicht über FAT auf SD |
| `sdmmc_periph` | SD-Peripherie-HAL |
| `sdmmc_req` | SD-Anforderungswarteschlange |
| `sdmmc_common` | Gemeinsame SD-Dienstprogramme |
| `fatfs` | FatFS-Dateisystem |
| `sdspi` | SD-über-SPI-Treiber |
| `sd_diskio` | SD-Datenträger-I/O-Schicht |

**Aufrufstelle**: Wird einmal beim Start von `app_main()` aufgerufen, vor dem ersten Aufruf von `sdcard_mount()`.

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **Warum dies in Debug-Builds benötigt wird**: Wenn `FACTORY_LOG_LEVEL=1` gesetzt ist, verwendet der Build die Basis-`sdkconfig`, die die globale Log-Obergrenze auf `INFO` anhebt. Dadurch gibt der SD/FAT-Treiber-Stack eigene interne Fortschrittsmeldungen aus — die nichts mit der Factory-Logik zu tun haben — und die UART-Ausgabe wird schwer lesbar. `factory_log_silence_sd_stack()` stummt diese bestimmten Tags zur Laufzeit nach der Initialisierung wieder stumm.

---

## Strategie zur zweistufigen Stummschaltung

Das Modul verwendet zwei ergänzende Mechanismen, um die Log-Ausgabe zu steuern, wobei jeder Mechanismus eine andere Phase des Bootvorgangs anspricht:

```mermaid
sequenceDiagram
    participant BUILD as Build-System
    participant BOOT  as ESP-IDF-Boot (vor app_main)
    participant APP   as app_main()
    participant UART  as UART-Ausgabe

    BUILD->>BUILD: sdkconfig.prod_log-Overlay anwenden<br/>(nur wenn ENABLE_FACTORY_DEBUG_LOG=OFF)
    Note over BUILD: Schaltet spi_flash, esp_partition,<br/>Boot-Banner von fatfs/sdmmc und Startprotokolle stumm
    BOOT->>UART: Interne Boot-Protokolle von ESP-IDF<br/>(gefiltert durch die sdkconfig-Obergrenze)
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: Dynamisches esp_log_level_set(NONE)<br/>für alle 8 SD/FAT-Treiber-Tags
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>(nur wenn FACTORY_LOG_LEVEL=1)
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>(immer aktiv, in beiden Modi)
```

| Ebene | Mechanismus | Phase | Steuert |
|---|---|---|---|
| **Statisch** | `sdkconfig.prod_log` Build-Overlay | Vor `app_main()` | ESP-IDF-Boot-Banner, `spi_flash`, `esp_partition`, frühe FAT/SD-Startprotokolle |
| **Dynamisch** | `factory_log_silence_sd_stack()` | In `app_main()` | SD/FAT-Treiber-Meldungen zur Laufzeit über alle 8 Treiber-Tags |

---

## Build-Konfiguration

### Debug-Logging aktivieren

Die `Factory/CMakeLists.txt` jedes Boards stellt eine Option bereit, die das Logging steuert. Wenn sie aktiviert ist, wird:
1. `FACTORY_LOG_LEVEL=1` definiert, sodass `FACTORY_LOGD` zu `ESP_LOGI` expandiert
2. die Basis-`sdkconfig` (INFO-Obergrenze) anstelle des Overlays `sdkconfig.prod_log` ausgewählt

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

Zum Bauen mit aktivierter Debug-Protokollierung:

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### Matrix der Log-Level

| Build-Modus | `FACTORY_LOG_LEVEL` | `FACTORY_LOGD`-Ausgabe | Verwendete sdkconfig | SD-Stack zur Laufzeit |
|---|---|---|---|---|
| **Produktion** | `0` | Keine (No-op) | `sdkconfig.prod_log` (strikte Obergrenze) | Auf Build-Ebene stummgeschaltet |
| **Debug** | `1` | `ESP_LOGI(...)` | Basis-`sdkconfig` (INFO-Obergrenze) | Zur Laufzeit stummgeschaltet über `factory_log_silence_sd_stack()` |

---

## Datenfluss

```mermaid
flowchart TD
    A["Entwickleraufrufe<br/>FACTORY_LOGD(TAG, msg)"] --> B{"FACTORY_LOG_LEVEL?"}
    B -->|"0 - Produktion"| C["Makro → do{}while(0)<br/>Kein Overhead, keine Ausgabe"]
    B -->|"1 - Debug"| D["Makro → ESP_LOGI(TAG, msg)"]
    D --> E{"ESP-IDF-Logstufe<br/>für dieses TAG?"}
    E -->|"> ESP_LOG_NONE"| F["Meldung wird<br/>über UART ausgegeben"]
    E -->|"== ESP_LOG_NONE<br/>(gesetzt durch factory_log_silence_sd_stack)"| G["Meldung unterdrückt"]

    H["ESP_LOGW / ESP_LOGE-Aufrufe"] --> I["Wird immer ausgegeben<br/>unabhängig von FACTORY_LOG_LEVEL"]
```

---

## Beziehung zum Logging der Haupt-Firmware

Das Logging-System der Factory-App ist **vollständig getrennt** von der `esp3d_log`-Infrastruktur der Haupt-Firmware. Sie teilen nur die darunterliegende ESP-IDF-Schicht `esp_log.h`.

| Aspekt | Factory-App (`factory_log.h`) | Haupt-Firmware (`esp3d_log`) |
|---|---|---|
| Primäres Makro | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| Backend | `ESP_LOGI` — direkter ESP-IDF-Aufruf | Austauschbar: seriell, SD, telnet, WebSocket, UART2 |
| Laufzeit-Hooks | Keine | `esp3d_log_register_hook` |
| Steuerung der Ausführlichkeit | Zur Übersetzungszeit (`FACTORY_LOG_LEVEL`) | Zweistufig: `esp3d_log` (immer) / `esp3d_log_d` (nur Debug) |
| Geltungsbereich | Nur die eigenständige Factory-App | Der gesamte Stack der Haupt-Firmware |
| Teilt Code mit der Haupt-Firmware | Nein | Ja — `components/esp3d_log/` |

Details zum Logging der Haupt-Firmware finden Sie in `docs/guides/esp3d_log_guide.md`.

---

## Abhängigkeiten

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|includes| ESPLOG["esp_log.h<br/>in ESP-IDF integriert"]
    FL -.->|verwendet von| CORE["factory_core<br/>main.c"]
    FL -.->|verwendet von| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|verwendet von| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|verwendet von| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|verwendet von| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|verwendet von| ENC["factory_encoder<br/>encoder.c"]
```

**Externe Abhängigkeiten**: `esp_log.h` ausschließlich aus ESP-IDF.  
**Interne Abhängigkeiten**: Keine — keine Linkzeit-Abhängigkeit von einer main-Firmware-Komponente.

---

## Design-Hinweise

- **Nur Header**: Das gesamte Modul ist ein einziger `#pragma once`-Header ohne `.c`-Datei und ohne CMake-Komponentenregistrierung. Die Einbindungskosten sind null.
- **Null Kosten in der Produktion**: `FACTORY_LOGD` expandiert zu `do {} while (0)`. Alle optimierenden Compiler entfernen dies vollständig — keine Anweisungen, keine String-Literale werden in das Produktions-Binary ausgegeben.
- **Keine String-Tabellen in der Produktion**: Da `FACTORY_LOGD` ein No-op ist, wenn `FACTORY_LOG_LEVEL=0`, werden die String-Literale `tag` und `fmt` niemals in das Flash-Image der Produktion ausgegeben.
- **Warnungen und Fehler immer aktiv**: `ESP_LOGW` und `ESP_LOGE` werden direkt verwendet — sie umgehen `FACTORY_LOGD` und werden nie durch eine Bedingung abgeschaltet. Kritische Probleme bleiben sowohl in Produktions- als auch in Debug-Builds sichtbar.
- **Die Kopie pro Board ist beabsichtigt**: Der Header wird dupliziert, statt in einer gemeinsamen Komponente platziert zu werden. Das `Factory/`-Verzeichnis jedes Boards ist ein eigenständiges ESP-IDF-Projekt; eine gemeinsame Komponente würde eine gemeinsame Registry oder eine `EXTRA_COMPONENT_DIRS`-Verdrahtung erfordern, die dem Isolationsmodell der Factory-App widerspricht.
- **`static inline`-Funktion**: `factory_log_silence_sd_stack()` ist als `static inline` deklariert, um Linkfehler wegen doppelter Symbole zu vermeiden, wenn der Header in mehreren Übersetzungseinheiten desselben Factory-Builds eingebunden wird.

## Verwandte Dokumentation

- [Factory Application & Bootloader](factory_app.md) — Übergeordnetes Modul; enthält den Einstiegspunkt der Factory-App (`app_main`) und alle Factory-Untermodule
- [Factory SD Card](factory_sdcard.md) — Das SD-Karten-Modul, dessen ausführliche Treiberausgabe `factory_log_silence_sd_stack()` unterdrückt
- `docs/guides/esp3d_log_guide.md` — Haupt-Logging-System der Firmware (`esp3d_log`-Makros, Backends, Hook-API); unterscheidet sich von diesem Modul
- `docs/Factory/` — Dokumentationsübersicht zur Factory-App und zum benutzerdefinierten Bootloader
