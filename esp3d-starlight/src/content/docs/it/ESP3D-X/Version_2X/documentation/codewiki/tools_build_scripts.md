---
title: "Strumenti — Script di build"
---

# Strumenti — Script di build

## Introduzione

Il modulo `tools/build_scripts/` è la toolchain Python centrale per compilare, convalidare, dimensionare e pacchettizzare il firmware della pulsantiera CNC Pibot. Coordina le build ESP-IDF multi-scheda e multi-variante; garantisce la coerenza della configurazione CMake; misura e riporta le dimensioni dei binari; e gestisce l'intera pipeline di generazione delle risorse dell'interfaccia che produce la partizione flash `ui_resources` consumata da LVGL a runtime.

Il modulo è pensato per essere eseguito dagli sviluppatori sulla macchina host, mai sull'ESP32 di destinazione. Tutti gli script sono in Python 3 e operano tramite chiamate a subprocess a `idf.py` (ESP-IDF 5.x) e agli strumenti LVGL.

---

## Panoramica dell'architettura

Il modulo si articola in tre livelli funzionali che collaborano tramite interfacce di file e dati ben definite:

```mermaid
graph TD
    subgraph Build_Management["Livello di gestione della build"]
        BM[build_mgr.py\nOrchestratore della build]
        VBS[validate_build_scripts.py\nControllo dell'opzione CMake]
        SR[size_report.py\nMetriche per variante]
        ASS[aggregate_size_summary.py\nRiepilogo tra varianti]
    end

    subgraph UI_Resources["Pipeline delle risorse UI"]
        RC[resources_config.py\nRegistro di immagini + font]
        GR[generate_resources.py\nGeneratore di risorse per la build del firmware]
        GUR[generate_user_resources.py\nGeneratore di override per scheda SD]
        GSR[generate_single_resource.py\nFile patch per singolo asset]
        BUM[build_ui_resources_from_manifest.py\nBuilder autonomo basato sul manifest]
        PUK[package_user_resources_kit.py\nAssemblatore di kit distribuibile]
    end

    subgraph Utilities["Script di utilità"]
        GDS[gen_dlc32_split_sdkconfig.py\nsdkconfig splitter]
        GOI[gen_ota_initial.py\nOTA data generator]
        PLV[png_to_lvgl_c.py\nPNG to LVGL .c converter]
    end

    BM -->|controllo preliminare| VBS
    BM -->|build_one.py per scheda| BoardScripts[build_scripts della scheda/]
    BM -->|dopo la compilazione| SR
    SR -->|metriche| ASS
    BM -->|trigger| GR
    GR -->|legge| RC
    GR -->|produce| Manifest[ui_resources_manifest_*.json]
    GR -->|genera| BIN[ui_resources_*.bin]
    GR -->|genera| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|utilizzato da| BUM
    Manifest -->|utilizzato da| GSR
    Manifest -->|utilizzato da| PUK
    GUR -->|legge| RC
    GUR -->|legge| UserOverrides[File di override dell'utente]
    GUR -->|genera| SDBin[ui_resources.bin\nRadice della scheda SD]
    PUK -->|bundle| Kit[ui_resources_kit/\ndefaults/ + script + README]
    PLV -->|avvolge| LVGL[LVGLImage.py]
    GR -->|avvolge| LVGL
```

### Flussi di dati principali

```mermaid
flowchart LR
    VPY[variants.py\nper scheda] -->|discover| BM[build_mgr.py]
    BM -->|build_one.py variante| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + map| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|aggregati| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\nflash]
    GR --> MAN[manifest JSON]
    GR --> HDR[header C\nsorgente del firmware]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\nzip for end user]
```

---

## Sottomoduli

### 1. Gestione delle build

Script principali per l'orchestrazione delle build e l'applicazione dei controlli di qualità.

| Script | Ruolo |
|---|---|
| `build_mgr.py` | Punto di ingresso di primo livello. Individua tutte le coppie scheda/variante da `boards/*/build_scripts/variants.py`, fornisce le modalità interattiva e da CLI, delega le build al `build_one.py` di ogni scheda e raccoglie le metriche di dimensione. |
| `validate_build_scripts.py` | Eseguito automaticamente prima di ogni build. Verifica in modo incrociato che tutte le opzioni CMake usate negli script di build delle schede esistano in `CMakeLists.txt` e che `ROOT_CMAKE_OPTIONS` elenchi ogni opzione dichiarata lì. |
| `size_report.py` | Chiama `idf.py size --format json` dopo ogni build riuscita, analizza il JSON (con un fallback in testo semplice) e scrive un `size_report.txt` leggibile dall'utente per ogni variante sotto `installer/`. |
| `aggregate_size_summary.py` | Percorre tutti i file `installer/<variant>/size_report.txt` dopo un'esecuzione completa e produce una tabella allineata `installer/size_summary.txt` che confronta DRAM/IRAM/Flash tra tutte le varianti. |

→ Vedi **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)** per i dettagli completi.

---

### 2. Pipeline delle risorse UI

Script che costruiscono, personalizzano e distribuiscono la partizione flash `ui_resources`. Questa partizione contiene immagini in formato LVGL, blob di font serializzati, dati della palette dei temi e pacchetti linguistici, caricati a runtime dalla flash senza che LVGL debba includerli come array C.

| Script | Ruolo |
|---|---|
| `resources_config.py` | Unica fonte di verità: dichiara ogni voce `ImageConfig` e `FontConfig` con il suo file sorgente, il formato colore LVGL e il filtro del gruppo di varianti (`shared`, `cnc`, `fluidnc`, `wifi`, `bt`, …). |
| `generate_resources.py` | Generatore eseguito durante la build del firmware. Converte i PNG tramite `LVGLImage.py`, serializza i file `.c` dei font in blob, assembla la partizione binaria con header ESP3 + directory + dati ed emette tre header C. Produce anche un manifest JSON per gli strumenti a valle. |
| `generate_user_resources.py` | Generatore di aggiornamenti per la scheda SD destinato all'utente. Ricostruisce un `ui_resources.bin` completo con PNG/font personalizzati a partire da una cartella `--overrides` applicata sopra i valori predefiniti del repository. L'output viene sempre chiamato `ui_resources.bin` in modo che il servizio di aggiornamento del firmware lo riconosca. |
| `generate_single_resource.py` | Produce un file di patch per la scheda SD con una singola risorsa (`.bin` per le immagini, `.fnt` per i font). Il percorso di aggiornamento `/esp3dres/` del firmware valida, scrive sul posto e rinomina il file in `.ok` o `.bad`. |
| `build_ui_resources_from_manifest.py` | Builder autonomo indipendente dal repository. Richiede solo un manifest JSON + una cartella di valori predefiniti (+ cartella di override facoltativa): non serve `resources_config.py`. Progettato per gli utenti finali che hanno ricevuto un kit. |
| `package_user_resources_kit.py` | Assembla un kit distributivo autonomo: il manifest, copie piatte di tutte le risorse predefinite, gli script di build autonomi, i convertitori e un README copiato da `docs/user documentation/`. |

→ Vedi **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)** per i dettagli completi.

---

### 3. Script di utilità

Utilità di supporto autonome che gestiscono attività di build specifiche e una tantum.

| Script | Ruolo |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Trasforma le configurazioni base condivise `sdkconfig.8mb.bt` / `.wifi` del LCD DLC32 MAX in tre varianti specifiche per trasporto (`bt_serial`, `bt_ble`, `serial`) abilitando/disabilitando le sotto-stack Bluetooth e il Wi-Fi tramite manipolazione delle chiavi basata su espressioni regolari. |
| `gen_ota_initial.py` | Genera l'`ota_data_initial.bin` da 8 KB che indica al bootloader ESP-IDF di avviare la partizione `ota_0` (app0) al primo avvio, con CRC32 valido in `esp_ota_select_entry_t`. |
| `png_to_lvgl_c.py` | Converte uno o più PNG in sorgenti di immagini `.c` per LVGL v9 (non il percorso della partizione `ui_resources`: il set di icone compilato staticamente sotto `main/display/cnc/<fw>/<resolution>/images/`). Supporta la rigenerazione in batch per una nuova risoluzione del display, con ridimensionamento facoltativo. |

→ Vedi **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)** per i dettagli completi.

---

## Formato binario della partizione

Tutti i generatori di risorse (`generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`) producono un binario con lo stesso layout, così che `esp3d_resources_init()` del firmware li accetti tutti:

```
Offset  Size   Content
------  -----  -------
0       4      Magic: 'ESP3'
4       12     Variant key (ASCII, NUL-padded): e.g. 'wifi_grblhal\0'
16      2      num_images  (uint16_t LE)
18      2      num_fonts   (uint16_t LE, includes palettes + lang slots)
20      4      data_section_offset (uint32_t LE)
24      N×20   Image directory entries (id, cf, flags, w, h, stride, reserved, offset, size)
...     M×16   Font directory entries (id, reserved, offset, size, slot_size)
...     pad    Alignment to 4 bytes
[dso]   ...    Image pixel blobs (4-byte aligned, tightly packed)
...     ...    Font blobs (equal padded slots)
...     ...    Language pack slots (LANG_SLOT_SIZE each, 3 total)
...     ...    Theme palette slots (PALETTE_BLOB_SIZE + THEME_NAME_SIZE each)
```

Le risorse vengono risolte a runtime **per ID djb2 a 16 bit** (calcolato tramite hash dal nome della risorsa), non tramite offset in byte, il che rende il layout sicuro durante gli aggiornamenti anche quando le dimensioni delle risorse cambiano.

---

## Flusso di build

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py (per scheda)
    participant IDF as idf.py (ESP-IDF)
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: esegui la validazione
    VBS-->>BM: superato / fallito
    loop Per ogni scheda/variante
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build (cmake + ninja)
        IDF-->>BO: artefatti del firmware
        BO->>GR: generate_resources.py (tramite postbuild)
        GR-->>BO: ui_resources_*.bin + header
        BO-->>BM: codice di ritorno
        BM->>SR: idf.py size --format json
        SR-->>BM: dict delle metriche
        BM->>BM: scrivere installer/variant/size_report.txt
    end
    BM->>ASS: aggregare tutti i report
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: tabella di riepilogo + codice di uscita
```

---

## Relazione con gli altri moduli

- **Pacchetti di supporto alla scheda**: ogni scheda in `boards/*/build_scripts/` fornisce `variants.py`, `common.py` e `build_one.py`, utilizzati e orchestrati da `build_mgr.py`. Consulta la documentazione specifica della scheda per le definizioni delle varianti di ogni scheda.
- **Framework UI e schermate**: le intestazioni C prodotte da `generate_resources.py` (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`) vengono compilate direttamente nel firmware e utilizzate da `main/display/esp3d_resources.cpp`. Consulta il modulo [Framework UI e schermate](UI_Framework_and_Screens.md) per sapere come queste risorse vengono caricate a runtime.
- **Archiviazione e configurazione**: il binario della partizione `ui_resources` viene scritto nella memoria flash da `ESP3DUpdateService` (vedi `main/modules/update/esp3d_update_service.cpp`) quando viene avviato un aggiornamento da scheda SD. Consulta il modulo [Archiviazione e configurazione](Storage_and_Configuration.md) per il servizio di aggiornamento.
- **[Tools — UI Studio](tools_ui_studio.md)**: UI Studio utilizza lo stesso `resources_config.py` e la stessa pipeline delle risorse per l'anteprima in tempo reale e l'esportazione.

---

## Invocazioni comuni

```bash
# Interactive build (prompts for board, variant, action)
python tools/build_scripts/build_mgr.py

# Build all variants across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build one specific variant (disambiguate with board/variant if needed)
python tools/build_scripts/build_mgr.py --build_variant 4mb_bt_fluidnc

# List all available targets
python tools/build_scripts/build_mgr.py --list

# Validate CMake options without building
python tools/build_scripts/validate_build_scripts.py

# Generate UI resources for a specific variant + board
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv

# Build a customized ui_resources.bin for SD-card flashing
python tools/build_scripts/generate_user_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --overrides my_custom_icons/ \
    --out ui_resources.bin

# Generate a single-asset SD patch file
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png my_wifi_client.png \
    --manifest build/4mb_bt_fluidnc/ui_resources_manifest_4MB_bt_fluidnc.json

# Generate OTA data initial binary
python tools/build_scripts/gen_ota_initial.py --output ota_data_initial_4MB.bin
```


## Documenti di progettazione (repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
