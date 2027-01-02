---
title: "Entwicklungsleitfaden"
---

# Entwicklungsleitfaden
Relevante Quelldateien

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

Dieses Dokument enthält praktische Hinweise für Entwickler, die die PiBot-CNC-Handbediengerät-Firmware erweitern oder ändern. Es behandelt typische Entwicklungsaufgaben wie das Hinzufügen von Einstellungen, das Erstellen von Ansichten, das Erweitern der G-code-Unterstützung und die Arbeit mit dem Übersetzungssystem.

Verwandte Dokumentation:

- Eine Übersicht über die Systemarchitektur finden Sie unter [Systemarchitektur](Board_Support_Packages.md)
- Details zur Verwaltung der Einstellungen finden Sie unter [Verwaltung der Einstellungen](Communication_Transports.md)
- Die Architektur des UI-Systems finden Sie unter [Benutzeroberflächensystem](ui_components.md)
- Details zum G-code-Handler finden Sie unter [G-code-Handler-Dienst](UI_Framework_and_Screens.md)

---

## Grundlegende Architekturmuster

Bevor man zu konkreten Entwicklungsaufgaben übergeht, ist es wichtig, diese grundlegenden Muster zu verstehen, um Codequalität und Konsistenz zu gewährleisten.

### X-Makro-Muster für Einstellungen

Die Firmware verwendet X-Makros, um Einstellungen an einem einzigen Ort zu definieren, und erzeugt dabei zur Compile-Zeit sowohl die Enum-Werte als auch die Metadaten-Tabellen. Auf diese Weise wird die Konsistenz zwischen den Bezeichnern der Einstellungen und ihren Schlüsseln im Speicher sichergestellt.

Titel: Generierungsablauf der Einstellungen

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc ESP3D_SET_DEF-Makros"]
    TARGET_DEFS["esp3d_target_settings_defs.inc Zielspezifische Makros"]
    ENUM_GEN["Enum-Generierung #include in esp3d_settings.h"]
    TABLE_GEN["Tabellengenerierung #include in esp3d_settings.cpp"]
    ENUM["ESP3DSettingIndex enum Bezeichner der öffentlichen API"]
    TABLE["ESP3DSettingsData#91;#93; Metadatentabelle"]
    VALIDATION["Validierung zur Kompilierzeit Prüfungen der NVS-Schlüssellänge"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

Sources: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119), [main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### Verwaltung der UI-Ressourcen

Symbole und Schriftarten werden nicht in die Firmware kompiliert, sondern liegen in einer eigenen Flash-Speicher-Partition `ui_resources`. So sind Anpassungen möglich, ohne die Firmware vollständig neu flashen zu müssen.

Titel: Ablauf des UI-Ressourcen-Builds

```mermaid
flowchart LR
    PNG["PNG-Quellen resources/resolution/"]
    FNT["Schriftarten-Quellen resources/fonts/"]
    CFG["resources_config.py Metadaten"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Flash-Partition"]
    HDR["esp3d_ui_offsets.h Kompilierte Offsets"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

Sources: [docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56), [docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28), [tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### Muster für den Lebenszyklus von Komponenten

Alle UI-Komponenten folgen einem strikten zweiphasigen Zerstörungsmuster, um Race Conditions durch verspätet eintreffende Hardware-Ereignisse oder Callbacks zu verhindern.

Titel: Lebenszyklus der UI-Komponenten

Sources: [main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107), [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## Buildsystem und Feature-Flags

Die Firmware verwendet ein CMake-basiertes Buildsystem, das in die ESP-IDF integriert ist. Die Auswahl der Funktionen erfolgt über `OPTION()`-Flags in der `CMakeLists.txt` im Wurzelverzeichnis, die anschließend in C++-Präprozessor-Definitionen in `cmake/features.cmake` übersetzt werden.

- Firmware-Ziele: Es kann immer nur ein Firmware-Ziel (z. B. `TARGET_FW_FLUIDNC`) aktiv sein [cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43).
- Hardware-Funktionen: Flags wie `HARDWARE_ENCODER` oder `HARDWARE_BUTTONS` steuern die Einbindung bestimmter Eingabetreiber [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95).
- Ressourcenbeschränkungen: WiFi und Bluetooth schließen sich auf ESP32-Boards ohne PSRAM gegenseitig aus, um Speicherkonflikte zu vermeiden [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).
- Logging-Backends: Das Flag `ESP3D_LOG_BACKEND` (0=Serial, 1=SD, 2=UART2, 3=Telnet, 4=WebSocket) legt fest, welches Ausgabemodul eingebunden wird [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33).

Einzelheiten finden Sie unter [Buildsystem und Feature-Flags](guide_build_system.md).

Sources: [CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55), [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64), [cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77), [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## Neue Ansichten hinzufügen

Ansichten sind die primären UI-Behälter. Das Hinzufügen einer neuen Ansicht bedeutet, die Klasse `GenericScreen` zu erweitern und den neuen Typ im `UIManager` zu registrieren.

1. Enum-Definition: Neuen Wert in `ESP3DScreenType` ergänzen [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61).
2. Implementierung: Neue Klasse bzw. neuen Namespace erstellen, der nach dem Muster von `GenericScreen` abgeleitet ist.
3. Registrierung: Die zentrale Funktion `createScreen()` aktualisieren, damit sie Ihre Klasse instanziiert [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232).

Einzelheiten finden Sie unter [Neue Ansichten hinzufügen](guide_adding_screens.md).

Sources: [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61), [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## Neue Einstellungen hinzufügen

Einstellungen sind persistente Konfigurationswerte, die in NVS gespeichert werden. Das System verwendet ein X-Macro-Muster, das in `.inc`-Dateien definiert ist, um Metadaten, Validierung und Standardwerte zu verwalten.

- Definition: `esp3d_settings_defs.inc` oder `esp3d_target_settings_defs.inc` ändern.
- Validierung: Eigene Logik in `isValidIntegerSetting()` oder in ähnlichen Funktionen in `esp3d_settings.cpp` implementieren.
- Zugriff: `esp3dTftsettings.readUint32()` oder `esp3dTftsettings.readString()` verwenden.

Einzelheiten finden Sie unter [Neue Einstellungen hinzufügen](guide_adding_settings.md).

Sources: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## Echtzeitwerte hinzufügen

Der Dienst `esp3dTftValues` verwaltet den Echtzeit-Zustand des Systems (z. B. Positionen, Status).

- Index: Neuen Index in `ESP3DValuesIndex` ergänzen.
- Weitergabe: Den G-code-Status-Parser aktualisieren, um den Wert zu extrahieren und zu setzen.
- Registrierung: Ansichten können über `add_callback()` Updates registrieren [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150).

Einzelheiten finden Sie unter [Echtzeitwerte hinzufügen](guide_adding_realtime_values.md).

Sources: [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150), [main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## Erweiterung der G-code-Unterstützung

Die Verarbeitung von G-code ist zentral im `ESP3DGcodeHandlerService` gebündelt.

- Befehle: `sendGcode()` erweitern, um neue benutzerdefinierte Befehle zu unterstützen.
- Parsing: Die Parsing-Logik ändern, um neue Felder im Statusbericht der Steuerung zu verarbeiten (z. B. `MPos`, `WCO` oder benutzerdefinierte Firmware-Felder).

Einzelheiten finden Sie unter [Erweiterung der G-code-Unterstützung](guide_extending_gcode.md).

Sources: [main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## Arbeiten mit Übersetzungen

Das Übersetzungssystem verwendet X-Makros, um Übersetzungen direkt in die Firmware zu kompilieren und so externe Dateiabhängigkeiten für die zentralen UI-Texte zu vermeiden.

- Beschriftungen: Neue `ESP3D_TR_DEF`-Einträge in `esp3d_translations_defs.inc` ergänzen [main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47).
- Englische Rückfallwerte: Die englische Tabelle in `esp3d_translations_init.cpp` aktualisieren [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37).
- Verwendung: Texte mit `esp3dTranslationService.translate(ESP3DLabel::my_label)` abrufen.

Einzelheiten finden Sie unter [Arbeiten mit Übersetzungen](guide_translations.md).

Sources: [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37), [main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47), [tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## Eigene UI-Komponenten erstellen

Wiederverwendbare Komponenten sollten standardmäßige Lifecycle-Muster anwenden, um Stabilität zu gewährleisten.

- Lifecycle: `prepareForDestruction()` implementieren, um LVGL-Objekte und Timer aufzuräumen [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145).
- Registrierung: `ComponentType` verwenden, um die Komponente zu identifizieren [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76).

Einzelheiten finden Sie unter [Eigene UI-Komponenten erstellen](guide_custom_ui_components.md).

Sources: [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145), [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## Debuggen und Testen

Die Firmware enthält mehrere Werkzeuge für die Entwicklung:

- Protokollierung: `esp3d_log()` für Nachrichten verwenden, die nur im Debug-Build erscheinen [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187).
- Feature-Flags: Funktionen in `CMakeLists.txt` umschalten, um Komponenten zu isolieren [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79).
- Sicherheitsprüfungen: Das Skript `cmake/sanity_check.cmake` verhindert ungültige Hardware-/Software-Kombinationen zur Build-Zeit [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).

Einzelheiten finden Sie unter [Debuggen und Testen](guide_debugging.md).

Sources: [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187), [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79), [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## Designdokumente (Repository)

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
