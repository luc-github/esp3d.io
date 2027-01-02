---
title: "Build- & Entwicklungstools"
---

# Build- & Entwicklungstools

## Zweck

Das Modul `Build_&_Development_Tools` ist die Toolchain auf der Host-Seite, die den gesamten Entwicklungszyklus der Firmware für das Pibot CNC Pendant unterstützt. Es umfasst die ESP-IDF-Build-Orchestrierung für mehrere Boards/Varianten, die Generierung und Anpassung von UI-Ressourcen, Transport-Debugging-Clients auf der PC-Seite, Firmware-Simulatoren zum Testen ohne echte CNC-Hardware, Konvertierungswerkzeuge für Assets (Schriften, Bilder, Sprachpakete) sowie eine eingebettete Lua-Skripting-Engine-Komponente. Alle Skripte laufen auf dem Arbeitsplatz des Entwicklers — nichts in diesem Modul wird auf den ESP32 geflasht.

---

## Architektur

```mermaid
graph TD
    subgraph Build_Management["Build-Verwaltung (tools/build_scripts/)"]
        BM["build_mgr.py\nOrchestrator"]
        VBS["validate_build_scripts.py\nCMake guard"]
        SR["size_report.py\nPer-variant metrics"]
        ASS["aggregate_size_summary.py\nCross-variant summary"]
    end

    subgraph UI_Resources["UI-Ressourcen-Pipeline (tools/build_scripts/)"]
        RC["resources_config.py\nImage + Font registry"]
        GR["generate_resources.py\nFirmware-build generator"]
        GUR["generate_user_resources.py\nSD-card override generator"]
        GSR["generate_single_resource.py\nSingle-asset patch"]
        BUM["build_ui_resources_from_manifest.py\nStandalone builder"]
        PUK["package_user_resources_kit.py\nKit assembler"]
    end

    subgraph Utilities["Hilfsprogramme (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nFlask-App + Colors API"]
        KIT["kit_api.py\nBlueprint für Bilder und Schriftarten"]
    end

    subgraph Simulators["Firmware-Simulator (tools/fw_simulator/)"]
        FWS["fw_simulator.py\nDispatcher"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["Kommunikations-Clients (tools/)"]
        SB["serial_bridge.py\nBidirektionale Weiterleitung"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["Ressourcenerzeugung (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\nSnapshot → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Lua Engine (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\nEingebettete Laufzeitumgebung"]
        LUAH["EspLuaEngine.h\nC++-Wrapper"]
    end

    BM -->|Vorprüfung| VBS
    BM -->|Build pro Board| BoardScripts["boards/*/build_scripts/"]
    BM -->|nach dem Build| SR --> ASS
    BM -->|löst aus| GR
    GR -->|liest| RC
    GR -->|erzeugt| BIN["ui_resources_*.bin"]
    GR -->|erzeugt| HDR["C-Header (Firmware-Quelle)"]
    GR -->|erzeugt| MAN["Manifest-JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|bündelt| KIT_DIR["ui_resources_kit/ (wird mitgeliefert)"]

    APP --> KIT
    KIT -->|subprocess| BUM & GSR
    KIT -->|subprocess| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 Pendant"]

    SB & BT & TEL & WST <-->|Übertragungsarten| ESP32

    TTF & FC2F --> FNT[".fnt-Blobs → Partition ui_resources"]
    IC2B --> IMGBIN[".bin-Image-Blobs"]
    R2P --> PNG_OUT["PNG (Debug)"]
    LANG --> LNG["template.lng / .lng-Pakete"]

    LUAH --> LUA
```

## Sub-Module

### 1. Build-Verwaltung (`tools/build_scripts/`)

Die zentrale Build-Orchestrierungsschicht. `build_mgr.py` ermittelt alle Board/Varianten-Paare aus `boards/*/build_scripts/variants.py`, delegiert an die `build_one.py`-Skripte pro Board, sammelt Metriken zur Binary-Größe und erzeugt variantenübergreifende Zusammenfassungen. `validate_build_scripts.py` erzwingt vor jedem Build die Konsistenz zwischen den Board-Build-Skripten und der `CMakeLists.txt` im Wurzelverzeichnis.

| Skript | Rolle |
|---|---|
| `build_mgr.py` | Übergeordneter Orchestrator; interaktiver Modus und CLI-Modus |
| `validate_build_scripts.py` | Prüft die CMake-Option-Deklarationen ab |
| `size_report.py` | Parst `idf.py size --format json` pro Variante |
| `aggregate_size_summary.py` | Erzeugt eine ausgerichtete DRAM/IRAM/Flash-Tabelle |

### 2. Pipeline für UI-Ressourcen (`tools/build_scripts/`)

Erzeugt die Flash-Partition `ui_resources` mit Bildern im LVGL-Format, serialisierten Font-Blobs, Design-Paletten-Daten und Sprachpaketen. `resources_config.py` ist die einzige Quelle der Wahrheit für alle Assets; `generate_resources.py` läuft zur Firmware-Build-Zeit und erzeugt die C-Header, die von der Firmware verwendet werden (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h` und seit a14 `esp3d_sound_defaults.h` für das Sound-Modul). Seit a14 endet das Partitions-Binary außerdem mit einem Build-Trailer von 96 Bytes (Variante + Firmware-Version), der von der Aktualisierung über die SD-Karte geprüft wird; siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

| Skript | Rolle |
|---|---|
| `resources_config.py` | Deklariert jeden `ImageConfig`- und `FontConfig`-Eintrag |
| `generate_resources.py` | Konvertiert PNGs und Font-`.c`-Dateien; erstellt das Partitions-Binary + C-Header |
| `generate_user_resources.py` | Erstellt `ui_resources.bin` mit Benutzer-Überschreibungen neu, um es über die SD-Karte zu flashen |
| `generate_single_resource.py` | Erzeugt Patch-Blobs für einzelne Assets auf der SD-Karte (`.bin` / `.fnt`) |
| `build_ui_resources_from_manifest.py` | Repo-unabhängiger eigenständiger Builder, der nur ein Manifest-JSON verwendet |
| `package_user_resources_kit.py` | Stellt ein eigenständiges, verteilbares `ui_resources_kit/` zusammen |

### 3. Hilfsskripte (`tools/build_scripts/`)

| Skript | Rolle |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Wandelt die gemeinsame DLC32-sdkconfig in transportspezifische Varianten um |
| `gen_ota_initial.py` | Erzeugt die 8-KB-Datei `ota_data_initial.bin` für die Partitionsauswahl beim ersten Start |
| `png_to_lvgl_c.py` | Konvertiert PNGs in LVGL-v9-`.c`-Bildquellen für den statisch kompilierten Icon-Set |

### 3b. Flash-Manager (`tools/flash_scripts/`)

`flash_mgr.py` erzeugt die Flash-Map-JSON einer Variante (`--generate`, wird am Ende jedes Board-Builds aufgerufen) und flashet eine Variante aus `installer/` mit esptool.

| Modus | Befehl |
|---|---|
| Interaktiv | `python flash_mgr.py` |
| Varianten auflisten | `python flash_mgr.py --list` |
| Flashen | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| Flash-Map erstellen | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` oder `--variant-dir DIR --generate` |

- Die Flash-Offset stammen aus der echten Partitionstabelle der Variante (`partitions_<N>mb.bin`, geparst neben den anderen Dateien); die hartcodierten Fallbacks für das PiBot-Layout werden nur verwendet, wenn keine Tabelle gefunden wird.
- Der Bootloader-Offset hängt vom Chip ab (`0x1000` bei ESP32 / S2, `0x0` bei S3 / C3 / C6 / H2, `0x2000` bei C5 / H4 / P4).
- **Interaktiver Assistent (a14):** Variante, Port, Baudrate und Löschen werden nacheinander abgefragt, wobei die zuletzt gespeicherten Auswahlen als Standardwerte dienen (`.flash_mgr_prefs.json`). Jeder Schritt nach dem ersten enthält einen Eintrag `B) Back`. Am Ende wird immer eine Zusammenfassung angezeigt: Enter startet, eine Zahl ändert nur diesen Schritt, `B` geht einen Schritt zurück, `Q` beendet das Programm.
- Die `.bat`-Helferskripte (`eraseflash.bat`, `flash4mb.bat`, `flash8mb.bat`, `dump.bat`, …) sind lokale Abkürzungen; `eraseflash.bat` verwendet jetzt `--chip auto`.

### 4. UI-Studio (`tools/ui_studio/`)

Eine lokale Flask-Webanwendung, die eine browserbasierte Benutzeroberfläche für die Anpassung der drei UI-Ressourcentypen bereitstellt: Designfarben (26 semantische Tokens), Bilder (PNG-Überschreibungen pro Symbol) und Schriftarten (TTF-Konvertierung oder `.c`-Ersetzung). Erzeugt `esp3dtheme.ini`, einzelne `.bin`/`.fnt`-SD-Patches oder einen vollständigen Neuaufbau von `ui_resources.bin`, indem die mitgelieferten Kit-Skripte als Unterprozesse aufgerufen werden.

### 5. Firmware-Simulator (`tools/fw_simulator/`)

Ein serieller Simulator auf PC-Seite, der die Firmware von CNC- und 3D-Druckern über eine physische oder virtuelle UART simuliert und so End-to-End-Tests der GCode-Verteilung und der UI-Abläufe des Handbediengeräts ohne echte CNC-Hardware ermöglicht. Unterstützt FluidNC (6 Achsen, Grbl-Status in Echtzeit), Marlin, Repetier und Smoothieware mit Simulation der Temperaturphysik.

### 6. Kommunikations-Clients (`tools/`)

Unabhängige Debug-Terminals, die jeden Transportkanal des Handbediengeräts widerspiegeln:

| Tool | Transport | Ziel-Firmware-Modul |
|---|---|---|
| `serial_bridge.py` | UART (Relais mit zwei Ports) | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART (ein Port) | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. Ressourcenerzeugung (`tools/`)

Offline-Konvertierungs- und Prüfwerkzeuge für Schriftarten, Bilder und Sprachpakete:

- **`tools/fonts/`** — `ttf_to_fnt.py` (reines Python, TTF→`.fnt` über FreeType + fontTools) und `font_c_to_fnt.py` (Gegenprüfung von `lv_font_conv` `.c` → `.fnt`)
- **`tools/images/`** — `image_c_to_bin.py` (Referenzkonverter für LVGL-Bilder `.c` → `.bin`)
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (Bildschirm-Snapshot des ESP32 → PNG)
- **`tools/language_packs/`** — `build_template.py` (erzeugt `template.lng` aus den `*_defs.inc`-Makros) und `audit_translations.py` (erkennt unbenutzte/nicht definierte `ESP3DLabel::`-Referenzen im gesamten Codebestand)

### 8. Lua-Engine (`components/EspLuaEngine/`)

Eine eingebettete Lua-5.4.7-Runtime-Komponente mit einem C++-Wrapper (`EspLuaEngine`) für Skriptunterstützung auf dem ESP32. Enthält ein hostseitiges Wartungsskript `cleanLua.py`. Dies ist eine Firmware-Komponente; der Aspekt der Host-Tools beschränkt sich auf das Wartungsskript und die Build-Integration.

---

### 9. CMake-Konfiguration (`CMakeLists.txt`, `cmake/`) — Änderungen a14

| Datei | Änderung |
|---|---|
| `CMakeLists.txt` | Neue Board-Optionen `ESP32_S3_TOUCH_LCD_1_47`, `ESP32_S3_LCD_1_47B` (16 MB + 8 MB PSRAM, kleine Statusanzeigen), `BOARD_DISPLAY_TEST` (LCD-/Touch-Inbetriebnahme ohne LVGL), Service-Option `USB_CDC_DEVICE_SERVICE` (nativer USB-CDC-Device-Befehlsclient) |
| `cmake/build_config_name.cmake` (neu) | Berechnet `BUILD_CONFIG_NAME` (zum Beispiel `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`, plus `_LOG_<LEVEL>`, wenn Logs aktiviert sind), wird für `installer/<name>/` verwendet und als `ESP3D_BUILD_CONFIG_NAME` einkompiliert (von `[ESP420]` gemeldet). Wird aus `features.cmake` vor `project()` eingebunden. Es schreibt `<build_dir>/build_config_name.txt`, das von den Board-Build-Skripten gelesen wird (`installer_config_name()`) |
| `cmake/features.cmake` | `UI_TIER` aus der Board-Konfiguration: `SMALL` → `ESP3D_UI_SMALL` (in sich geschlossenes Dashboard `display/small_ui`, LVGL-Schriftarten integriert, keine `ui_resources`-Partition und **kein** `ESP3D_DISPLAY_FEATURE`: der Kern behandelt das Board als headless); nicht gesetzt → die UI des Handbediengeräts. Defines für `USB_CDC_DEVICE_SERVICE` und den Wert des Log-Backends |
| `cmake/dev_tools.cmake` | Log-Backends 0–5 dokumentiert (5 = USB CDC #1). `ESP3D_LOG_BACKEND` kann mit `-DESP3D_LOG_BACKEND=N` überschrieben werden. Backend 3 (telnet) ist ein **Beobachter-Build**: Es setzt den Telnet-Server auf ON und den WiFi-CNC-Socket-Client sowie die Discovery-Dienste (mDNS, SSDP) auf OFF, bevor die Optionen zu Defines werden, wodurch die WiFi-CNC-Ausgabe verschwindet; zum Debuggen eines WiFi-CNC 1 (SD) oder 0 (seriell) verwenden |
| `cmake/postbuild.cmake` | Schreibt pro root-`OPTION()`, die in diesem Build auf ON steht, eine leere Datei `installer/<variant>/features/<OPTION>.tag` (Liste aus `CMakeLists.txt` gelesen, Ordner bei jedem Build neu erstellt), gelesen von `package_user_resources_kit.py`. Das App-Ziel hängt vom Bootloader-Sub-Build ab, daher kann das Kopieren von `bootloader.bin` bei einem clean build nicht mehr zuerst laufen |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`: nur ESP32-S2 / S3, Board muss opt-in (`BOARD_USB_CDC_DEVICE_SUPPORTED`), exclusiv mit `USB_SERIAL_SERVICE`; `ESP3D_LOG_BACKEND=5` erfordert `USB_CDC_DEVICE_SERVICE` |

---

## Wichtige Datenflüsse

```mermaid
flowchart LR
    VPY["variants.py (je Board)"] -->|ermittelt durch| BM["build_mgr.py"]
    BM -->|build_one.py-Variante| IDF["idf.py (ESP-IDF)"]
    IDF -->|ELF + map| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|zusammengefasst durch| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin (Flashen)"]
    GR --> MAN["Manifest-JSON"]
    GR --> HDR["C-Header-Dateien (Firmware-Quelle)"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/ (ZIP für Endbenutzer)"]
```

## Referenzen

### Dokumentation der Kernkomponenten

- **Übersicht über das Build-System:** `CLAUDE.md` § Build System, `cmake/features.cmake`, `cmake/sanity_check.cmake`
- **Binärformat der UI-Ressourcen und Partitionsaufteilung:** `docs/ui_resources/development.md`
- **Referenz zu den Tokens der Design-Palette:** `docs/ui_resources/theme_palette.md`
- **UI-Stilguide (LVGL):** `docs/ui_resources/ui_style_guide.md`
- **Anpassung der UI-Ressourcen (Endbenutzer):** `docs/user documentation/ui_resources_customization.md`
- **Leitfaden für das Tools-Verzeichnis:** `docs/guides/tools.md`
- **Richtlinien für den Board-Build:** `docs/guides/board_build_guidelines.md`
- **Ressourcenmatrix der Funktionen (Transportbeschränkungen):** `docs/features/feature_resource_matrix.md`
- **Binärprotokoll WebSocket V1:** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **Leitfaden für die Protokollierung:** `docs/guides/esp3d_log_guide.md`

### Verwender generierter Artefakte zur Laufzeit

- `main/display/esp3d_resources.cpp` — lädt die Partition `ui_resources` zur Laufzeit (`IdToFont`, `IdToImg`, `load_font`)
- `main/display/esp3d_ui.cpp` — wendet die Tokens der Design-Palette an (`ThemeColors`, `s_parseThemeIniEntry`)
- `main/modules/update/esp3d_update_service.cpp` — wendet Patches der `ui_resources.bin` von der SD-Karte an
- `main/modules/translations/esp3d_translation_service.cpp` — lädt `.lng`-Sprachpakete

## Design-Dokumente (Repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## Verwandte Module

- [lua_engine](lua_engine.md)
