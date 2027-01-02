---
title: "Bau­system und Feature-Flags"
---

# Bau­system und Feature-Flags
Relevante Quelldateien

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## Zweck und Umfang

Dieses Dokument beschreibt das CMake-basierte Bau­system und die Compile-Zeit-Feature-Flags, die in der Firmware des PiBot CNC Pendant verwendet werden. Es behandelt die mehrstufige Konfigurationsstrategie (Board, Speicher, Funk und Ziel-Firmware), das Modell der Komponentenabhängigkeiten und die Art, wie Präprozessor-Flags eingesetzt werden, um die Binärdatei für bestimmte Hardwarefähigkeiten und Speicherbeschränkungen zu optimieren.

---

## Architektur des Bau­systems

Die Firmware verwendet eine differenzierte CMake-Struktur, die auf dem ESP-IDF-Bau­system aufsetzt. Sie automatisiert die Auswahl der Board-Konfigurationen, der Speichergrößen und der Ziel-CNC-Firmwares.

### Konfigurationshierarchie

Der Bau­vorgang folgt einer bestimmten Reihenfolge der Auflösung, die in der `CMakeLists.txt` im Wurzelverzeichnis definiert ist:

1. Hardwareauswahl: Definiert das physische Board (z. B. `ESP32_PIBOT_CNC_PENDANT_V1`). [CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Größe von Flash und PSRAM: Konfiguriert Partitionstabellen und die Puffergröße auf Anwendungsebene. [CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. Ziel-Firmware: Legt den G-Code-Dialekt und das UI-Layout fest (FluidNC, grblHAL, Marlin usw.). [CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. Kommunikationdienste: Aktiviert/deaktiviert seriell, USB, WiFi oder Bluetooth. [CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### Board-spezifische Konfiguration

Jedes Board verfügt über ein eigenes Verzeichnis (z. B. `boards/pibot_pendant_v1_0/`), das eine Datei `board_config.cmake` enthält. Diese Datei erzwingt hardwarespezifische Standardwerte:

- Auswahl der SDK-Konfiguration: Wählt dynamisch die `sdkconfig`-Variante anhand der Speichergröße und des Funk-Stacks aus. Für das PiBot-Board sind WiFi und BT gegenseitig ausgeschlossen, da es kein PSRAM gibt. [boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- Hardware-Standardwerte: Erzwingt `TFT_UI_SERVICE`, `SD_CARD_SERVICE` und die Hardware-Eingangs-Flags (`HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) auf `ON`. [boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- Auflösung und Layout: Legt `RESOLUTION_SCREEN` fest (z. B. `res_320_240`) und deaktiviert die dynamische Rotation, um die LVGL-Leistung zu optimieren. [boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

Sources:[CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## Feature-Flags und Präprozessor-Makros

Feature-Flags werden in `cmake/features.cmake` von CMake-`OPTION`-Variablen auf C++-Präprozessor-Makros abgebildet. Diese Flags erlauben es dem Compiler, ungenutzten Code zu entfernen und damit den Flash- und RAM-Verbrauch zu verringern.

### Abbildungslogik (Code-Entity-Bereich)

| CMake-Option | Präprozessor-Makro | Betroffene Funktion |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | Aktiviert den LVGL-, UIManager- und Screen-Stack. [cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | Aktiviert die Treiber des Touch-Controllers. [cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Aktiviert die PCNT-basierte Unterstützung für Drehgeber. [cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | Aktiviert den Netzwerk-Stack und WiFi-basierte Clients. [cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | Aktiviert Bluetooth Classic (SPP) und BLE. [cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Aktiviert den TCP-Client für CNC-over-IP. [cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | Stellt alle Dev-Logs und Snapshots still. [cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### Spezialisierung auf die Ziel-Firmware

Die Datei `cmake/features.cmake` übernimmt das Einspeisen von Include-Pfaden basierend auf den Flags `TARGET_FW_*`. So wird sichergestellt, dass dem Compiler nur die relevanten G-Code-Parser und UI-Komponenten für den gewählten CNC-Controller (z. B. FluidNC) sichtbar sind. [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

Sources:[cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Komponentenabhängigkeiten und Quellcode-Verwaltung

Die Datei `main/CMakeLists.txt` fungiert als dynamisches Manifest und fügt Quellverzeichnislisten der `SOURCES`-Liste nur dann hinzu, wenn die zugehörigen Feature-Flags aktiviert sind.

### Diagramm zur dynamischen Quellcode-Einbindung

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["Kernquellen (core, core/commands, modules/gcode_host, modules/values)"]
    subgraph subGraph0 ["Bedingte Module"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd oder telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

Sources:[main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## Plausibilitätsprüfungen des Bau­systems

Um ungültige Hardware-/Software-Kombinationen zu verhindern, führt `cmake/sanity_check.cmake` während der Generierungsphase Prüfungen durch.

### Regeln für Inkompatibilitäten

- WiFi gegenüber Bluetooth: Auf Boards ohne PSRAM (wie dem PiBot Pendant) gegenseitig ausgeschlossen, da der ESP32 beide Stacks nicht gleichzeitig im Arbeitsspeicher halten kann. [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Socket-Server gegenüber Client: Ein einzelnes Gerät kann nicht gleichzeitig als TCP-Server (eingehend) und TCP-Client (ausgehend zum CNC) im selben Portbereich arbeiten. [cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- Ressourcensperre bei CNC over IP: Wenn `SOCKET_CLIENT_SERVICE` aktiviert ist, sind Funktionen wie `SSDP_SERVICE` und `WEBUI_SERVER` untersagt, damit der WiFi-Station ausschließlich der CNC-Verbindung gewidmet ist. [cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- Logging-Backends: Backend 1 (SD) erfordert `SD_CARD_SERVICE=ON`, und Backend 3 (Telnet) erfordert `SOCKET_SERVER_SERVICE=ON`. [cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

Sources:[cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## Erzeugung von Post-Build-Artefakten und Installationsdateien

Das Bau­system enthält in `cmake/postbuild.cmake` einen Post-Build-Schritt, der die entstehenden Binärdateien in eine standardisierte Verzeichnisstruktur packt.

### Ablauf der Bau­Artefakte

1. Erkennung: Ermittelt den Konfigurationsnamen anhand von Speicher, Funk und Firmware (z. B. `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`). [cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. Verpackung: Erstellt ein Verzeichnis `installer/`. [cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. Benennung der Binärdatei: Kopiert die Firmware-Binärdatei und benennt sie so um, dass die Konfigurationsdetails enthalten sind. [cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA und Partitionen: Erzeugt `ota_data_initial.bin` und kopiert `partition-table.bin` zum Flashen. [cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. Flash-Manager: Erzeugt eine Flash-Map-JSON für die Variante und bindet `flash_mgr.py` für eine einfache Weiterverteilung ein. [cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

Sources:[cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## Automatisierung der Bau­varianten

Die Firmware unterstützt den automatisierten Bau mehrerer Varianten mithilfe von Python-Skripten, die bestimmte CMake-Argumente übergeben. Die Varianten werden aus der `build_scripts/variants.py` jedes Boards ermittelt. [tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### Diagramm zur Varianten-Zuordnung

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["CMake-Argumente"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### Ressourcenerzeugung

Das Skript `common.py` jedes Boards übernimmt die Erzeugung der Binärdatei der Partition `ui_resources`. Dadurch wird sichergestellt, dass Boot-Logo, Icons und Schriften zur Auflösung und zur Ziel-Firmware der jeweiligen Variante passen. [boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

Sources:[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
