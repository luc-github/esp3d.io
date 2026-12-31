---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## Introduzione

Il modulo `tools_build_scripts_utilities` è una raccolta mirata di tre script autonomi di supporto per la fase di build che affrontano problemi specifici e ortogonali della pipeline di rilascio del firmware. Si trovano accanto al sistema più ampio di gestione della build (vedi [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)) e alla pipeline delle risorse dell'interfaccia (vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)), ma ne sono indipendenti.

| Script | Scopo |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Deriva le varianti `sdkconfig` per singolo trasporto per la scheda LCD DLC32 MAX a partire da una configurazione BT/WiFi principale |
| `gen_ota_initial.py` | Genera il binario `otadata` di 8 KB che indica al bootloader ESP-IDF di avviare `ota_0` al primo accensione |
| `png_to_lvgl_c.py` | Converte i file di icone PNG in sorgenti di immagini C per LVGL v9 (`.c`) per i set di icone **compilati staticamente** |

Tutti e tre gli script sono in puro Python 3, non richiedono un ambiente di build del firmware e possono essere invocati direttamente dalla riga di comando oppure chiamati dalle pipeline CI e dai wrapper di `build_scripts/` a livello di scheda (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Build_and_Development_Tools["Strumenti di build &amp; sviluppo"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py, size_report.py, …)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py, resources_config.py, …)"]
        UTIL["tools_build_scripts_utilities<br/><b>← questo modulo</b>"]
    end

    subgraph UTIL_scripts["Script di utility"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|legge/scrive| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|scrive| OTABIN["ota_data_initial_*.bin"]
    PNG -->|legge| RESCFG["resources_config.py<br/>(elenco IMAGES)"]
    PNG -->|chiama| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|produce| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|condiviso con| UIR

    OTABIN -->|usato da| FLASH["Distribuzione Flash / OTA"]
    SDKCFG -->|usato da| BM
    C_FILES -->|compilato in| FW["Binario del firmware"]
```

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS (insieme di costanti)"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS (insieme di costanti)"]
    end

    subgraph gen_ota_initial["gen_ota_initial.py"]
        CRC32["crc32()"]
        MAKE_ENTRY["make_ota_entry()"]
        GEN_OTA["generate_ota_initial()"]
        MAIN_OTA["main()"]
    end

    subgraph png_to_lvgl_c["png_to_lvgl_c.py"]
        RESIZE["resize_png()"]
        CONVERT_ONE["convert_one()"]
        LOAD_IMG_CFG["load_image_configs()"]
        FIND_SRC["find_source_png()"]
        BATCH_CNC["batch_cnc_images()"]
        BATCH_SHARED["batch_shared_images()"]
        CONVERT_DIR["_convert_dir()"]
        MAIN_PNG["main()"]
    end

    TRANSFORM --> PARSE
    TRANSFORM --> SET_OR_UNSET
    TRANSFORM --> REMOVE_KEYS
    TRANSFORM --> BLE_KEYS
    TRANSFORM --> CLASSIC_KEYS

    MAIN_OTA --> GEN_OTA
    GEN_OTA --> MAKE_ENTRY
    MAKE_ENTRY --> CRC32

    MAIN_PNG --> CONVERT_ONE
    MAIN_PNG --> BATCH_CNC
    MAIN_PNG --> BATCH_SHARED
    BATCH_CNC --> CONVERT_DIR
    BATCH_SHARED --> CONVERT_DIR
    CONVERT_DIR --> FIND_SRC
    CONVERT_DIR --> CONVERT_ONE
    FIND_SRC --> LOAD_IMG_CFG
    CONVERT_ONE --> RESIZE
```

---

## Riferimento degli script

### 1. `gen_dlc32_split_sdkconfig.py`

**Posizione:** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### Scopo

La scheda LCD DLC32 MAX supporta tre modalità di trasporto radio distinte — Classic Bluetooth Serial, BT BLE e Serial/WiFi semplice. Ciascuna modalità richiede un `sdkconfig` ESP-IDF diverso perché le opzioni dello stack del controller Bluetooth sono mutualmente esclusive e comportano un costo significativo in RAM. Mantenere tre file `sdkconfig` separati modificati a mano causerebbe divergenze; questo script deriva in modo programmatico le varianti `bt_serial`, `bt_ble` e `serial` da un unico file sorgente autorevole.

#### Input e output

| File sorgente | Argomento modalità | File di output |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

Tutti i percorsi sono relativi a `boards/dlc32_max_lcd/`.

#### Modalità di trasformazione

```mermaid
flowchart TD
    SRC["sdkconfig di origine<br/>(analizzato in righe + dizionario di chiavi)"]
    SRC --> MODE{modalità?}
    MODE -->|bt_serial| BS["Disabilita le chiavi BLE<br/>Imposta controller: solo BR/EDR<br/>Rimuovi le righe BLE_ONLY_KEYS"]
    MODE -->|bt_ble| BB["Disabilita le chiavi BT Classic<br/>Imposta controller: solo BLE<br/>Rimuovi le righe CLASSIC_ONLY_KEYS"]
    MODE -->|serial| SER["Disabilita completamente BT<br/>Disabilita WiFi<br/>Disabilita lo stack di coesistenza"]
    BS --> OUT["Scrivi sdkconfig di output"]
    BB --> OUT
    SER --> OUT
```

#### Funzioni principali

**`parse(path: Path) → (lines, keys)`**
Legge il file sdkconfig in una lista di righe grezze e in un dizionario che associa ogni chiave `CONFIG_*` alla sua tupla `(state, value, line_index)`. Riconosce sia la forma `KEY=value` sia quella `# CONFIG_KEY is not set`.

**`transform(source, mode, out)`**
Punto di ingresso di primo livello. Chiama `parse`, applica le mutazioni specifiche della modalità tramite `set_or_unset` e `remove_keys`, poi scrive il risultato in `out`.

**`set_or_unset(lines, keys, key, enable)`**
Modifica una singola riga direttamente: la imposta a `KEY=y` quando `enable=True`, oppure a `# KEY is not set` quando `False`. Non esegue nulla se la chiave è assente: è sicuro per le opzioni di configurazione che potrebbero non esistere nelle versioni IDF precedenti.

**`remove_keys(lines, keys, key_set)`**
Restituisce una lista di righe filtrata, con rimosse le righe corrispondenti ai membri di `key_set`. Serve a eliminare le chiavi completamente prive di significato per la modalità di controller selezionata (ad es. `CONFIG_BT_GATTS_ENABLE` quando il BT Classic è disattivato).

#### Insiemi di chiavi costanti

| Costante | Contenuto |
|---|---|
| `BLE_ONLY_KEYS` | ~50 chiavi `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*` che si applicano solo quando BLE è attivo |
| `CLASSIC_ONLY_KEYS` | ~40 chiavi `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*` che si applicano solo quando il BT Classic è attivo |

#### Chiamata diretta

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

L'esecuzione diretta dello script esegue le tre trasformazioni canoniche mostrate nella tabella sopra (il blocco `if __name__ == "__main__"` alla fine del file).

---

### 2. `gen_ota_initial.py`

**Posizione:** `tools/build_scripts/gen_ota_initial.py`

#### Scopo

Quando una scheda non ha una partizione di fabbrica (il caso comune nelle tabelle delle partizioni di questo progetto), il bootloader ESP-IDF deve trovare un settore `otadata` valido per sapere quale slot dell'applicazione avviare. Questo script sintetizza un binario `otadata` minimo e corretto di 8 KB che punta a `ota_0` (`app0`). Senza questo file il bootloader passa a uno stato non definito.

#### Formato del binario dei dati OTA

La regione `otadata` di ESP-IDF è composta da due settori da 4 KB, ciascuno contenente un `esp_ota_select_entry_t` (32 byte, little-endian):

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

Solo il settore 1 (offset 0) riceve una voce valida (`seq=1`); il settore 2 resta a `0xFF`.

#### Flusso dei dati

```mermaid
sequenceDiagram
    participant CLI as Riga di comando
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as File system

    CLI->>main: --output path [--template path]
    alt template indicato e presente
        main->>fs: shutil.copyfile(template, output)
    else genera nuovo
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: checksum uint32
        entry-->>gen: 32 byte della voce
        gen->>gen: Crea settore1 da 4096 byte (voce all'offset 0)
        gen->>gen: Crea settore2 da 4096 byte (tutti 0xFF)
        gen->>fs: scrive sector1 + sector2 (8192 byte)
    end
```

#### Funzioni principali

**`crc32(data: bytes) → int`**
Implementa il CRC32 Ethernet standard (polinomio `0xEDB88320`) usato dal controllo di integrità OTA di ESP-IDF. Python puro; nessuna dipendenza esterna.

**`make_ota_entry(seq: int) → bytes`**
Costruisce la struct `esp_ota_select_entry_t` di 32 byte. Imposta `ota_state` a `0xFFFFFFFF` (`OTA_IMG_VALID`) e aggiunge il CRC dei primi 28 byte.

**`generate_ota_initial(output_path: str)`**
Assembla i due settori da 4 KB e scrive il binario risultante di 8192 byte. Crea automaticamente le directory genitori mancanti.

**`main()`**
Punto di ingresso della CLI. Accetta `--output`/`-o` (obbligatorio) e un percorso facoltativo `--template`/`-t`. Il percorso del template è utile quando un produttore della scheda fornisce un'immagine `otadata` già convalidata che deve essere usata così com'è invece di una generata.

#### Utilizzo

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### Logica di selezione dello slot

| Valore di `seq` | Slot di avvio |
|---|---|
| Dispari (1, 3, …) | `ota_0` / `app0` |
| Pari (2, 4, …) | `ota_1` / `app1` |

Impostando `seq=1` si avvia sempre `ota_0`, che è il valore predefinito atteso dopo una flash di fabbrica.

---

### 3. `png_to_lvgl_c.py`

**Posizione:** `tools/build_scripts/png_to_lvgl_c.py`

#### Scopo

Il firmware integra due set distinti di immagini di icone:

- **Icone statiche (compilate nel firmware)** — piccoli set di icone integrati direttamente nell'immagine del firmware, archiviati in `main/display/cnc/<fw>/<resolution>/images/` e `main/display/<resolution>/images/`. Vengono referenziati dai file sorgente C++ come `extern const lv_image_dsc_t icon_name;`.
- **Risorse dinamiche (della partizione)** — set di grandi dimensioni gestiti dalla pipeline della partizione `ui_resources` (`generate_resources.py` / `resources_config.py`).

Questo script gestisce **solo** i set di icone statiche. È un wrapper leggero attorno allo strumento ufficiale LVGL `components/lvgl/scripts/LVGLImage.py`, a cui aggiunge una conversione batch sensibile alla risoluzione e un ridimensionamento opzionale basato su PIL.

> ⚠️ **Non** usare questo script per aggiungere icone alla partizione `ui_resources`. Per questo usa `generate_resources.py` / `resources_config.py` (vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

#### Modalità supportate

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>(singolo file)"]
    CLI --> BATCH_CNC["--batch-cnc-images<br/>+ --from-resolution<br/>+ --to-resolution"]
    CLI --> BATCH_SHARED["--batch-shared-images<br/>+ --from-resolution<br/>+ --to-resolution"]

    SINGLE --> CONV["convert_one()"]
    BATCH_CNC --> BCNC["batch_cnc_images()"]
    BATCH_SHARED --> BSHARED["batch_shared_images()"]
    BCNC --> CDIR["_convert_dir()"]
    BSHARED --> CDIR
    CDIR --> FIND["find_source_png()"]
    CDIR --> CONV
    FIND --> LOAD["load_image_configs()<br/>(resources_config.IMAGES)"]
    CONV --> RESIZE["resize_png() - Pillow<br/>(solo se --scale != 1.0)"]
    CONV --> LVGL["LVGLImage.py<br/>(subprocess)"]
```

#### Struttura delle directory prodotta

```
main/display/
├── <to_resolution>/images/           ← --batch-shared-images target
│   ├── icon_a.c
│   ├── icon_b.c
│   └── conditionals/<group>/
│       └── icon_c.c
└── cnc/
    ├── <to_resolution>/images/       ← shared CNC icons
    │   └── alarm_off_b.c
    ├── fluidnc/<to_resolution>/images/
    ├── grbl/<to_resolution>/images/
    └── grblhal/<to_resolution>/images/
```

#### Funzioni principali

**`convert_one(png_path, out_dir, cf, scale) → Path`**
Passaggio di conversione principale. Opzionalmente ridimensiona il PNG in una directory temporanea (tramite `resize_png`), quindi chiama `LVGLImage.py` in un processo secondario con `--ofmt C --cf <cf>`. Restituisce il percorso del file `.c` prodotto. Esce con un errore se lo script LVGL non viene trovato o se la conversione fallisce.

**`resize_png(src, dst, scale)`**
Apre il PNG sorgente come RGBA, lo ridimensiona secondo `scale` usando `Image.LANCZOS` e scrive il risultato in `dst`. Richiede `Pillow`.

**`load_image_configs() → list[ImageConfig]`**
Importa `resources_config.IMAGES` dal file `resources_config.py` nella stessa directory. Restituisce l'elenco di configurazione delle immagini condiviso con la pipeline `ui_resources`. Utilizzato esclusivamente per la risoluzione del percorso del PNG sorgente: non scrive nella partizione.

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
Associa lo stem di un file `.c` (ad es. `alarm_off_b`) al suo PNG originale in `resources/<from_resolution>/` confrontandolo con lo stem di `output_name` o `source_file` in `image_configs`. Non sensibile alle maiuscole. Restituisce `None` (con un avviso) se non viene trovata alcuna corrispondenza.

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
Scorre tutti i file `*.c` nelle directory delle immagini CNC relative alla risoluzione sorgente, risolve i loro PNG sorgente e li rigenera per la risoluzione di destinazione. Lo stem `logo` viene ignorato (è un'immagine splash di dimensioni fisse gestita a parte).

**`batch_shared_images(from_resolution, to_resolution, scale)`**
Come `batch_cnc_images`, ma opera sull'albero `main/display/<resolution>/images/` di primo livello, incluse le sottocartelle `conditionals/<group>/` (scansione ricorsiva).

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
Funzione di supporto interna. Elenca i file `.c` in `src_dir` (ricorsivamente se `recursive=True`), risolve il PNG sorgente per ciascuno e chiama `convert_one`. Mantiene la struttura delle sottocartelle relativa a `src_dir`.

#### Riferimento CLI

```bash
# Single file, no resize
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out

# Single file, scale 2x before conversion
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out \
    --scale 2

# Batch: regenerate CNC static icons for a new resolution
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-cnc-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2

# Batch: regenerate shared (non-CNC) static icons
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-shared-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2
```

#### Dipendenze

| Dipendenza | Necessario per | Note |
|---|---|---|
| `Pillow` (PIL) | `--scale != 1.0` | Non necessaria per la conversione semplice alla dimensione nativa |
| `components/lvgl/scripts/LVGLImage.py` | Tutte le conversioni | Deve essere presente nel repository clonato |
| `resources_config.py` | Modalità batch | Sola lettura; condivide la lista `IMAGES` con la pipeline delle risorse dell'interfaccia web |

---

## Mappa delle dipendenze tra i moduli

```mermaid
graph TD
    UTIL["tools_build_scripts_utilities"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "letture/scritture" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["Pacchetti di supporto per le schede<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["tools_build_scripts_build_management"]

    OTA -- "scritture" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "import" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "subprocess" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "genera" --> C_ICONS["main/display/**/*.c<br/>(UI_Framework_and_Screens)"]
```

---

## Flussi di processo

### Flusso di suddivisione della configurazione DLC32

```mermaid
sequenceDiagram
    participant DEV as Sviluppatore / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[], keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: Disabilita BLE, imposta solo BR/EDR,<br/>rimuovi BLE_ONLY_KEYS
    SCRIPT->>FS: scrivi sdkconfig.8mb.bt_serial

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: Disabilita il BT Classic, imposta solo BLE,<br/>rimuovi CLASSIC_ONLY_KEYS
    SCRIPT->>FS: scrivi sdkconfig.8mb.bt_ble

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[], keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: Disabilita BT + WiFi,<br/>disabilita lo stack di coesistenza
    SCRIPT->>FS: scrivi sdkconfig.8mb.serial
```

### Flusso di generazione del binario OTA

```mermaid
flowchart TD
    START([gen_ota_initial.py --output path]) --> HAS_TPL{--template<br/>fornito?}
    HAS_TPL -->|sì, il file esiste| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|no / file mancante| GEN["generate_ota_initial(output)"]
    GEN --> S1["Assegna il settore1 da 4096 byte (0xFF)"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["Impacchetta la voce in settore1[0:32]"]
    PACK --> S2["Assegna il settore2 da 4096 byte (0xFF)"]
    S2 --> WRITE["Scrive settore1 + settore2 in 8192 byte"]
    WRITE --> DONE([Output: ota_data_initial_*.bin])
    COPY --> DONE
```

### Flusso di conversione batch da PNG a LVGL

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["Elenca *.c in<br/>main/display/cnc/from_res/..."]
    ENUM --> NEXT{File .c successivo}
    NEXT -->|stem in skip_stems| SKIP[Salta]
    SKIP --> NEXT
    NEXT -->|non saltato| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|non trovato| WARN[Registra avviso, salta]
    WARN --> NEXT
    FIND -->|trovato| MAYBE_RESIZE{scale != 1.0?}
    MAYBE_RESIZE -->|sì| RESIZE["resize_png() tramite Pillow<br/>nella directory temporanea"]
    MAYBE_RESIZE -->|no| PASS[Usa il PNG originale]
    RESIZE --> CONV
    PASS --> CONV["subprocess: LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE["File .c scritto in<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|completato| END([Tutte le icone convertite])
```

---

## Integrazione con la pipeline di build

Queste utilità vengono invocate in punti specifici e poco frequenti del ciclo di vita complessivo della build:

```mermaid
timeline
    title Firmware Build Lifecycle - Utility Script Touch Points
    section Preparation (per master-config change)
        Developer or CI : run gen_dlc32_split_sdkconfig.py
    section Asset Generation (per new resolution)
        Developer : run png_to_lvgl_c.py --batch-cnc-images
    section Per-Variant Build
        build_mgr.py : invokes board build_scripts/build_one.py
                     : build_one.py calls idf.py build
    section Flash Bundle Assembly (per variant)
        build_mgr.py / CI : run gen_ota_initial.py --output ota_data_initial.bin
        esptool : flashes firmware + otadata binary
```

`gen_dlc32_split_sdkconfig.py` e `png_to_lvgl_c.py` vengono **eseguiti raramente** (solo quando cambiano le loro sorgenti autorevoli). `gen_ota_initial.py` viene eseguito **per ogni variante di build** come parte dell'assemblaggio del bundle di flash, guidato da `build_mgr.py` (vedi [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)).

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | Orchestrata le build multi-variante; consuma il binario OTA prodotto da `gen_ota_initial.py` e gli sdkconfig di `gen_dlc32_split_sdkconfig.py` |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | Gestisce la pipeline della partizione `ui_resources`; condivide `resources_config.IMAGES` letto da `png_to_lvgl_c.py` |
| [Board_Support_Packages.md](Board_Support_Packages.md) | I wrapper `build_scripts/` di ogni scheda attivano la catena di build che dipende da questi output di utilità |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | Scheda DLC32 MAX LCD — l'unica scheda che usa `gen_dlc32_split_sdkconfig.py` |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | Consuma i file icona `.c` statici prodotti da `png_to_lvgl_c.py` |
