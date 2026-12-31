---
title: "Guida allo sviluppo"
---

# Guida allo sviluppo
File sorgente rilevanti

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

Questo documento fornisce indicazioni pratiche per gli sviluppatori che estendono o modificano il firmware del PiBot CNC Pendant. Tratta le attività di sviluppo più comuni, tra cui l'aggiunta di impostazioni, la creazione di schermate, l'estensione del supporto per il G-code e l'uso del sistema di traduzione.

Documentazione correlata:

- Per la panoramica dell'architettura del sistema, vedi [Architettura del sistema](Board_Support_Packages.md)
- Per i dettagli sulla gestione delle impostazioni, vedi [Gestione delle impostazioni](Communication_Transports.md)
- Per l'architettura del sistema dell'interfaccia, vedi [Sistema dell'interfaccia utente](ui_components.md)
- Per i dettagli sull'handler del G-code, vedi [Servizio handler del G-code](UI_Framework_and_Screens.md)

---

## Modelli di architettura fondamentali

Prima di addentrarsi nelle specifiche attività di sviluppo, è essenziale comprendere questi modelli fondamentali per mantenere la qualità e la coerenza del codice.

### Modello X-macro per le impostazioni

Il firmware usa le X-macro per definire le impostazioni in un'unica posizione, generando sia i valori enum sia le tabelle di metadati in fase di compilazione. Ciò garantisce la coerenza tra gli identificatori delle impostazioni e le relative chiavi di archiviazione.

Titolo: Flusso di generazione delle impostazioni

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc macro ESP3D_SET_DEF"]
    TARGET_DEFS["esp3d_target_settings_defs.inc macro specifiche del target"]
    ENUM_GEN["Generazione degli enum #include in esp3d_settings.h"]
    TABLE_GEN["Generazione delle tabelle #include in esp3d_settings.cpp"]
    ENUM["enum ESP3DSettingIndex identificatori dell'API pubblica"]
    TABLE["ESP3DSettingsData#91;#93; Tabella dei metadati"]
    VALIDATION["Convalida in fase di compilazione controlli sulla lunghezza delle chiavi NVS"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

Fonti: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119), [main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### Gestione delle risorse dell'interfaccia

Le icone e i font non sono compilati nel firmware ma risiedono in una partizione flash dedicata `ui_resources`. Questo consente la personalizzazione senza dover flashare di nuovo l'intero firmware.

Titolo: Flusso di compilazione delle risorse dell'interfaccia

```mermaid
flowchart LR
    PNG["Sorgenti PNG resources/resolution/"]
    FNT["Sorgenti font resources/fonts/"]
    CFG["resources_config.py Metadati"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Partizione flash"]
    HDR["esp3d_ui_offsets.h Offset compilati"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

Fonti: [docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56), [docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28), [tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### Modello del ciclo di vita dei componenti

Tutti i componenti dell'interfaccia seguono un rigoroso modello di distruzione in due fasi per prevenire race condition causate da eventi hardware o callback che arrivano in ritardo.

Titolo: Ciclo di vita dei componenti dell'interfaccia

Fonti: [main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107), [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## Sistema di build e flag delle funzionalità

Il firmware usa un sistema di build basato su CMake integrato con ESP-IDF. La selezione delle funzionalità viene gestita tramite i flag `OPTION()` nel `CMakeLists.txt` principale, che vengono poi tradotti in definizioni del preprocessore C++ in `cmake/features.cmake`.

- Target del firmware: può essere attivo un solo target del firmware (ad es. `TARGET_FW_FLUIDNC`) alla volta [cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43).
- Funzionalità hardware: flag come `HARDWARE_ENCODER` o `HARDWARE_BUTTONS` controllano l'inclusione di specifici driver di input [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95).
- Vincoli delle risorse: WiFi e Bluetooth sono mutualmente esclusivi sulle schede ESP32 senza PSRAM, per evitare conflitti di memoria [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).
- Backend di logging: il flag `ESP3D_LOG_BACKEND` (0=Serial, 1=SD, 2=UART2, 3=Telnet, 4=WebSocket) determina quale modulo di output viene collegato [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33).

Per i dettagli, vedi [Sistema di build e flag delle funzionalità](guide_build_system.md).

Fonti: [CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55), [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64), [cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77), [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## Aggiunta di nuove schermate

Le schermate sono i contenitori principali dell'interfaccia. L'aggiunta di una nuova schermata comporta l'estensione della classe `GenericScreen` e la registrazione del nuovo tipo nel `UIManager`.

1. Definizione dell'enum: aggiungi un nuovo valore a `ESP3DScreenType`[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61).
2. Implementazione: crea una nuova classe/namespace che eredita dagli schemi di `GenericScreen`.
3. Registrazione: aggiorna la funzione centralizzata `createScreen()` per istanziare la tua classe [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232).

Per i dettagli, vedi [Aggiunta di nuove schermate](guide_adding_screens.md).

Fonti: [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61), [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## Aggiunta di nuove impostazioni

Le impostazioni sono valori di configurazione persistenti archiviati in NVS. Il sistema usa un modello X-macro definito in file `.inc` per gestire metadati, convalida e valori predefiniti.

- Definizione: modifica `esp3d_settings_defs.inc` o `esp3d_target_settings_defs.inc`.
- Convalida: implementa una logica personalizzata in `isValidIntegerSetting()` o in funzioni simili in `esp3d_settings.cpp`.
- Accesso: usa `esp3dTftsettings.readUint32()` o `esp3dTftsettings.readString()`.

Per i dettagli, vedi [Aggiunta di nuove impostazioni](guide_adding_settings.md).

Fonti: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## Aggiunta di valori in tempo reale

Il servizio `esp3dTftValues` gestisce lo stato del sistema in tempo reale (ad es. posizioni, stato).

- Indice: aggiungi un nuovo indice a `ESP3DValuesIndex`.
- Propagazione: aggiorna il parser dello stato G-code per estrarre e impostare il valore.
- Sottoscrizione: le schermate possono sottoscrivere gli aggiornamenti usando `add_callback()`[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150).

Per i dettagli, vedi [Aggiunta di valori in tempo reale](guide_adding_realtime_values.md).

Fonti: [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150), [main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## Estensione del supporto per il G-code

La gestione del G-code è centralizzata nel `ESP3DGcodeHandlerService`.

- Comandi: estendi `sendGcode()` per supportare nuovi comandi personalizzati.
- Analisi: modifica la logica di analisi per gestire nuovi campi nel report di stato del controller (ad es. `MPos`, `WCO` o campi personalizzati del firmware).

Per i dettagli, vedi [Estensione del supporto per il G-code](guide_extending_gcode.md).

Fonti: [main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## Lavorare con le traduzioni

Il sistema di traduzione usa le X-macro per compilare le traduzioni direttamente nel firmware, evitando dipendenze da file esterni per le stringhe principali dell'interfaccia.

- Etichette: aggiungi nuove voci `ESP3D_TR_DEF` in `esp3d_translations_defs.inc`[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47).
- Fallback in inglese: aggiorna la tabella in inglese in `esp3d_translations_init.cpp`[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37).
- Utilizzo: recupera le stringhe usando `esp3dTranslationService.translate(ESP3DLabel::my_label)`.

For details, see [Lavorare con le traduzioni](guide_translations.md).

Fonti: [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37), [main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47), [tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## Creazione di componenti UI personalizzati

I componenti riutilizzabili dovrebbero ereditare i cicli di vita standard per garantire la stabilità.

- Ciclo di vita: implementa `prepareForDestruction()` per liberare gli oggetti LVGL e i timer [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145).
- Registrazione: usa `ComponentType` per identificare il componente [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76).

For details, see [Creazione di componenti UI personalizzati](guide_custom_ui_components.md).

Fonti: [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145), [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## Debug e test

Il firmware include diversi strumenti per lo sviluppo:

- Log: usa `esp3d_log()` per i messaggi destinati solo al debug [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187).
- Flag delle funzionalità: attiva o disattiva le funzionalità in `CMakeLists.txt` per isolare i componenti [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79).
- Controlli di sicurezza: lo script `cmake/sanity_check.cmake` impedisce combinazioni hardware/software non valide durante la build [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).

For details, see [Debug e test](guide_debugging.md).

Fonti: [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187), [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79), [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## Documenti di progettazione (repository)

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
