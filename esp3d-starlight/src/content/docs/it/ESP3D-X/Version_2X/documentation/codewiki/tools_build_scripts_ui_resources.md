---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

Il modulo **UI Resources Build Scripts** è la toolchain completa che converte le risorse sorgente grezze (icone PNG, file `.c` di lv_font_conv, file INI della palette dei temi, file `.lng` dei pacchetti linguistici, l'INI delle definizioni dei suoni dell'UI) nella partizione flash binaria `ui_resources` consumata dal firmware a runtime. Produce inoltre tutti gli artefatti derivati di cui dipendono il firmware e gli utenti finali: header C con ID stabili, manifest JSON per gli strumenti a valle, binari di aggiornamento per scheda SD e kit di distribuzione autonomi, il tutto senza gestione manuale degli offset.

---

## Indice

1. [Panoramica](#1-panoramica)
2. [Architettura](#2-architettura)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
   - 3.1 [resources_config.py — Registro delle risorse](#31-resources_configpy--registro-delle-risorse)
   - 3.2 [generate_resources.py — Generatore di partizioni a tempo di build](#32-generate_resourcespy--generatore-di-partizioni-in-fase-di-compilazione)
   - 3.3 [generate_user_resources.py — Generatore di aggiornamento completo su scheda SD](#33-generate_user_resourcespy--builder-di-aggiornamento-completo-per-scheda-sd)
   - 3.4 [generate_single_resource.py — Patch per il singolo slot](#34-generate_single_resourcepy--patcher-di-slot-individuali)
   - 3.5 [build_ui_resources_from_manifest.py — Generatore autonomo di manifest](#35-build_ui_resources_from_manifestpy--manifest-builder-autonomo)
   - 3.6 [package_user_resources_kit.py — Impacchettatore del kit](#36-package_user_resources_kitpy--packager-del-kit)
4. [Formato binario della partizione](#4-formato-binario-della-partizione)
5. [Sistema dei gruppi di risorse](#5-sistema-di-gruppi-di-risorse)
6. [Sistema degli ID delle risorse](#6-sistema-di-id-delle-risorse)
7. [Sistema di override delle schede](#7-sistema-di-override-delle-schede)
8. [Flusso dei dati: pipeline di build](#8-flusso-dei-dati-pipeline-di-build)
9. [Flusso dei dati: meccanismi di aggiornamento su SD](#9-flusso-dei-dati-meccanismi-di-aggiornamento-sd)
10. [Algoritmo del layout della partizione](#10-algoritmo-del-layout-della-partizione)
11. [Header C generati](#11-header-c-generati)
12. [Riferimento di utilizzo](#12-riferimento-allutilizzo)
13. [Dipendenze e relazioni](#13-dipendenze-e-relazioni)

---

## 1. Panoramica

Il firmware renderizza l'intera UI a partire dalle risorse memorizzate in una partizione flash dedicata, `ui_resources`: icone, font, palette di colori dei temi, pacchetti linguistici e definizioni dei suoni dell'UI. Questo modulo contiene tutti gli strumenti Python che:

- **Definiscono** quali risorse esistono e quali combinazioni firmware/trasporto le includono (`resources_config.py`).
- **Costruiscono** la partizione binaria al momento della compilazione del firmware (`generate_resources.py`).
- **Ricostruiscono** la partizione da override PNG/font forniti dall'utente senza toccare il repository (`generate_user_resources.py`, `build_ui_resources_from_manifest.py`).
- **Applicano patch** a un singolo slot di icona o font senza riflashare l'intera partizione (`generate_single_resource.py`).
- **Impacchettano** un kit autonomo per l'utente finale a partire dagli output della build (`package_user_resources_kit.py`).

Il firmware risolve ogni risorsa tramite un ID djb2 a 16 bit stabile cercato nella directory binaria della partizione stessa, senza offset compilati nel codice: il layout della partizione può quindi cambiare tra le build senza richiedere una ricompilazione del firmware.

> **Vedi anche:**
> - [Riferimento per lo sviluppo delle UI Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — dettagli sul formato binario, API `esp3d_resources.h/.cpp`, tabelle delle partizioni.
> - [Guida alle UI Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) — flussi di lavoro passo passo per modificare icone/font, rigenerare e flashare.
> - [Riferimento sulla palette dei temi](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — i 26 token di colore semantici e i loro ruoli.
> - [Script di gestione della build](tools_build_scripts_build_management.md) — `build_mgr.py`, che orchestra questo modulo.

---

## 2. Architettura

```mermaid
graph TD
    RC["resources_config.py\n(registro delle risorse)"]
    GR["generate_resources.py\n(generatore in fase di build)"]
    GUR["generate_user_resources.py\n(creatore di aggiornamento SD completo)"]
    GSR["generate_single_resource.py\n(applicatore di patch per singolo slot)"]
    MAN["build_ui_resources_from_manifest.py\n(creatore autonomo del manifest)"]
    PKG["package_user_resources_kit.py\n(creatore del pacchetto del kit)"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["Firmware\n(main/display/)"]
    GR -->|"ui_resources_*.bin"| FLASH["Partizione Flash\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["Radice della scheda SD\n(aggiornamento completo)"]
    GSR -->|"*.bin / *.fnt"| SDRES["Scheda SD /esp3dres/\n(patch dello slot)"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["Cartella del kit distribuibile"]

    subgraph Deps["Moduli ausiliari condivisi (stessa directory)"]
        LFP["lv_font_c_parser.py"]
        FB["font_blob.py"]
        TP["theme_palettes.py"]
        LP["lang_packs.py"]
        SDF["sound_defs.py"]
        LVGL["LVGLImage.py\n(componente LVGL)"]
    end

    GR --> Deps
    GUR --> Deps
    MAN --> Deps
    GSR --> LFP
    GSR --> FB
```

---

## 3. Riferimento dei componenti

### 3.1 `resources_config.py` — Registro delle risorse

**File:** `tools/build_scripts/resources_config.py`

**Scopo:** fonte unica di verità per ogni asset di immagini e font nella partizione `ui_resources`. Definisce quali asset esistono, dove si trovano le loro origini, quale formato LVGL utilizzano e quale gruppo firmware/trasporto ne controlla l'inclusione.

#### Strutture dati

**`ImageConfig`**

```python
@dataclass
class ImageConfig:
    resource_subdir: str          # subfolder under resources/<resolution>/
    source_file:     str          # PNG filename
    format_type:     str          # LVGL color format ('I4', 'RGB565', ...)
    group:           str          # inclusion group (see §5)
    output_name:     Optional[str] = None  # override output symbol name
```

**`FontConfig`**

```python
@dataclass
class FontConfig:
    source_file:     str          # .c filename (lv_font_conv output)
    group:           str          # inclusion group
    output_name:     Optional[str] = None  # override output symbol name
```

Il file `.c` viene analizzato (non compilato) da `lv_font_c_parser.py` e rieserializzato in un formato blob indipendente dalla posizione da `font_blob.py` — nessuna dipendenza dalla toolchain del compilatore in fase di build.

#### Inventario delle risorse

| Elenco | Quantità | Gruppi coperti |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`, `cnc`, `fluidnc`, `grblhal`, `grbl`, `wifi`, `bt`, `sound`, `light`, `emulation` |

**Font definiti:**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

**Gruppi di immagini (esempio):**

| Gruppo | Immagini di esempio |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`, `read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`, `M4_b`, `Alarm_s`, `Home_s`, `Jog_s`, `Hold_feed_b`, `Soft_reset_b`, `Status_query_b`, … |
| `shared` | `Settings_m`, `Files_m`, `back_b`, `Ok_b`, `Lock_b`, `Edit_b`, `Play_b`, `Stop_b`, … |
| `wifi` | `Wifi_s`, `No_wifi_s`, `Connect_telnet_b`, `scan_wifi_b`, `scan_server_b` |
| `bt` | `bluetooth_m`, `bluetooth_ble_m`, `Connect_bt_b`, `Disconnect_bt_b`, `scan_m` (spostato da `shared` in a14: solo i casi BT della schermata delle impostazioni lo usano) |
| `sound` | `sound_m`, `no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`, `Arrow_down_b`, `Snowflake_mini_b`, `Code_mini_b`, … |

#### Funzione di selezione dei gruppi

```python
GROUPS_ALWAYS = {"shared", "sound", "light", "emulation"}

GROUPS_BY_FW = {
    "fluidnc": {"fluidnc", "cnc"},
    "grblhal": {"grblhal", "cnc"},
    "grbl":    {"grbl", "cnc"},
}

GROUPS_BY_TRANSPORT = {
    "wifi":      {"wifi"},
    "bt":        {"bt"},
    "bt_serial": {"bt"},
    "bt_ble":    {"bt"},
    "serial":    set(),
}

def active_groups(fw: str, transport: str) -> set:
    groups = set(GROUPS_ALWAYS)
    groups |= GROUPS_BY_FW.get(fw, set())
    groups |= GROUPS_BY_TRANSPORT.get(transport, set())
    return groups
```

---

### 3.2 `generate_resources.py` — Generatore di partizioni in fase di compilazione

**File:** `tools/build_scripts/generate_resources.py`

**Scopo:** converte le risorse sorgente nella partizione binaria `ui_resources` completa e in tutte le intestazioni C derivate al momento della compilazione del firmware. Viene chiamata dal `build_scripts/common.py` di ogni scheda durante `idf.py build`.

#### Funzioni principali

| Funzione | Descrizione |
|----------|-------------|
| `main()` | Punto di ingresso CLI; orchestra tutte le fasi |
| `parse_variant(variant)` | Analizza `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | Richiama `LVGLImage.py --ofmt BIN`, restituisce i byte grezzi |
| `parse_lvgl_bin_header(data)` | Legge l'intestazione binaria di immagine LVGL 9.x di 12 byte |
| `resolve_board_source(board_root, rel_path, default)` | Risoluzione del percorso con priorità alla sostituzione a livello di scheda |
| `read_ui_resources_partition_size(csv_path)` | Legge il budget della partizione da `partitions_*.csv` |
| `djb2_id(name)` | ID `uint16_t` stabile dall'hash djb2 in minuscolo |
| `make_variant_key(transport, fw)` | Chiave ASCII di intestazione di partizione di 12 byte senza collisioni |
| `check_id_collisions(names, kind)` | Interrompe la build se due nomi condividono un ID djb2 a 16 bit |
| `align4(offset)` | Arrotonda per eccesso al confine di 4 byte |
| `symbol_name(name)` | `"ok_b"` → `"OK_B"` per la generazione dei simboli C |

#### Fasi di elaborazione

```mermaid
flowchart TD
    A["Analisi CLI: --variant, --resolution\nCaricamento di resources_config.py\nLettura delle dimensioni della partizione dal CSV"]
    B["Filtro di IMAGES e FONTS\nin base a active_groups(fw, transport)"]
    C["Fase 1: conversione dei PNG\nLVGLImage.py in .bin per immagine\nRiduzione dell'intestazione LVGL di 12 byte a pixel_data"]
    D["Fase 2a: serializzazione dei font\nlv_font_c_parser.py analizza i .c\nfont_blob.py produce il blob FNT1"]
    E["Fase 2b: creazione delle palette dei temi\nload_default_palettes(themes_default.ini)\nApplica l'overlay della scheda se presente\nbuild_palette_blob() x 4 temi"]
    F["Fase 2c: caricamento dei pacchetti di lingua\nload_lang_packs(resources/lang/)\nRiserva sempre 3 slot fissi"]
    F2["Fase 2b': creazione del blob dei suoni\nload_default_sounds(sounds_default.ini)\nApplica sounds/esp3dsound.ini della scheda se presente\nbuild_sound_blob()"]
    G["Fase 3: calcolo del layout\nImmagini: impacchettamento compatto\nFont: slot uguali con riempimento\nLingua, palette, suoni: slot fissi riservati\nTrailer di build di 96 byte alla fine"]
    H["Fase 4: assemblaggio del binario\nIntestazione ESP3 + directory + sezione dati\nRiempimento fino alle dimensioni della partizione + trailer di build"]
    I["Scrittura degli output:\nui_resources_*.bin\nesp3d_ui_offsets.h in main/display/\nesp3d_theme_palettes.h in main/display/\nesp3d_lang_packs.h in main/display/\nesp3d_sound_defaults.h in main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### File di output

| File di output | Destinazione | Destinatario |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | Programmatore di flash |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID di immagini/font, X-macro) |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | Firmware C++ (valori di palette di riserva) |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID degli slot lingua) |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | Firmware C++ (ID del blob di suoni, suoni di riserva inclusi nella compilazione) |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`, `package_user_resources_kit.py` |

#### Modalità di funzionamento

| Modalità | Condizione | Comportamento |
|------|-----------|----------|
| **Build normale** | `--partition-csv` fornito (`--build-name` diventa allora obbligatorio) | Impone il limite di dimensione della partizione; i font ricevono slot di riempimento di pari dimensione che assorbono tutto lo spazio rimanente; il binario viene riempito fino alla dimensione completa della partizione e termina con il trailer della build |
| **Stima delle dimensioni** | `--partition-csv` omesso | Nessun limite di dimensione imposto; font impacchettati strettamente; la dimensione del trailer viene conteggiata; stampa la dimensione con impacchettamento stretto e la dimensione consigliata (+10%/8 KB, arrotondata a 4 KB) |

#### Trailer della build (a14)

Gli ultimi 96 byte del binario della partizione identificano la build esatta a cui appartiene: magic `'ESPB'` (4 byte), nome della build (60 byte, con riempimento di null), versione del firmware (32 byte, con riempimento di null). Il nome della build è il nome della variante dell'installer passato con `--build-name` (in ogni scheda `build_scripts/common.py` passa `build_config_name()`, ad esempio `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`). La versione è `ESP3D_X_VERSION` letta da `main/core/includes/esp3d_version.h` (`read_fw_version()`). Lo spazio viene ricavato dal margine libero dello slot del font, quindi nessun altro elemento del layout si sposta. `esp3d_ui_offsets.h` riceve `#define RESOURCES_BUILD_NAME "<build name>"`.

La chiave della variante nell'intestazione non distingue schede, risoluzioni o release; a farlo è il trailer. In un aggiornamento tramite scheda SD il firmware richiede che il file sia esattamente della dimensione della partizione, con un trailer il cui nome e la cui versione corrispondano a `RESOURCES_BUILD_NAME` e `ESP3D_X_VERSION`; altrimenti rifiuta l'aggiornamento e rinomina il file `ui_resources.bad` (`executeResourcesUpdate()` in `main/modules/update/esp3d_update_service.cpp`). Il layout è duplicato in `build_ui_resources_from_manifest.py` (script autonomo del kit): mantenerli sincronizzati.

#### Utilizzo della CLI

```bash
# Normal build with partition size enforcement
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal

# With board-level asset overrides
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --build-name <installer variant name> \
    --board-resources boards/pibot_pendant_v1_0/resources \
    --out build/4mb_bt_fluidnc/

# Estimate partition size for a new board (no CSV required)
python tools/build_scripts/generate_resources.py \
    --variant 8mb_serial_fluidnc \
    --resolution res_800_480

# List known variants
python tools/build_scripts/generate_resources.py --list-variants

# Dry run: show which images would be included without converting
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 --dry-run
```

### 3.3 `generate_user_resources.py` — Builder di aggiornamento completo per scheda SD

**File:** `tools/build_scripts/generate_user_resources.py`

**Scopo:** genera un `ui_resources.bin` per la distribuzione su scheda SD, con le sostituzioni di PNG/font/tema fornite dall'utente applicate sopra i valori predefiniti del repository. Il nome del file in output è esattamente quello che il firmware cerca nella radice della scheda SD.

#### Risoluzione delle sostituzioni

Per ogni risorsa, lo script cerca prima una corrispondenza per nome file in `--overrides`; se non la trova, ripiega sull'albero `resources/` del repository. Le sostituzioni dei font accettano sia un `.c` sostitutivo (output di lv_font_conv) sia un blob `.fnt` già serializzato — si prova prima la corrispondenza sul nome base (`orbitron_14.fnt` prima di `orbitron_14.c`).

```mermaid
flowchart LR
    OVR["--overrides/\n(file utente)"]
    DEF["resources/\n(predefiniti del repo)"]

    OVR -->|"corrispondenza del nome file"| PICK["Usa override"]
    OVR -->|"nessuna corrispondenza"| DEF
    DEF --> PICK2["Usa il predefinito del repo"]
```

#### Tipi di override

| Tipo di risorsa | Formato di override | Chiave di ricerca |
|------------|----------------|------------|
| Immagine | `.png` | `source_file` da `ImageConfig` |
| Font | `.fnt` (blob pre-serializzato) | `<stem>.fnt` — provato per primo |
| Font | `.c` (lv_font_conv) | `source_file` da `FontConfig` |
| Tema | `esp3dtheme.ini` | Nome file fisso; overlay parziale unito ai valori predefiniti |
| Lingua | `*.lng` | Corrispondenza per numero di slot di destinazione |
| Suoni | `esp3dsound.ini` | Nome file fisso; overlay parziale unito a `resources/sounds/sounds_default.ini` |

#### Differenze principali rispetto a `generate_resources.py`

| Aspetto | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| Risoluzione della sorgente | Solo albero `resources/` | `--overrides/` prima, poi `resources/` |
| Dimensione della partizione | Da `--partition-csv` (obbligatorio) | Da `--partition-csv` (obbligatorio) |
| Nome della build | `--build-name` (obbligatorio con `--partition-csv`) | `--build-name` (obbligatorio): la variante flashata sul dispositivo |
| Nome dell'output | `ui_resources_{mem}MB_{transport}_{fw}.bin` | Sempre `ui_resources.bin` |
| Header C | Scritti + copiati in `main/display/` | Non scritti |
| Manifest JSON | Scritto | Non scritto |
| Override della scheda | flag `--board-resources` | N/A (l'`--overrides` dell'utente svolge questo ruolo) |

#### Helper `symbol_name(name)`

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

Converte un nome di risorsa come `"ok_b"` in `"OK_B"`. Lo stesso helper è presente in `generate_resources.py`; la copia qui è usata per le etichette di output dettagliate durante le build utente.

#### Utilizzo CLI

```bash
# Rebuild stock binary for a variant (no overrides)
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# With custom icons and a custom font
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# Dry run: show which files are overridden before converting
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --overrides ~/my_icons/ --dry-run
```

---

### 3.4 `generate_single_resource.py` — Patcher di slot individuali

**File:** `tools/build_scripts/generate_single_resource.py`

**Scopo:** genera un file di patch per una singola risorsa per il meccanismo della scheda SD `/esp3dres/`. Non è necessario riflashare l'intera partizione — il firmware convalida la patch rispetto alla directory della partizione e scrive in-place solo lo slot modificato.

#### Sottocomandi

| Comando | Output | Percorso sulla scheda SD | Azione del firmware |
|---------|--------|--------------|-----------------|
| `list` | Elenco nella console | — | — |
| `image` | `<name>.bin` con intestazione `ESPI` | `/esp3dres/<name>.bin` | Convalida ID + dimensione, scrive i dati dei pixel, rinomina `.ok`/`.bad` |
| `font` | `<name>.fnt` con intestazione `ESPF` | `/esp3dres/<name>.fnt` | Convalida ID + dimensione del blob rispetto a slot_size, scrive il blob, rinomina `.ok`/`.bad` |

#### Intestazioni dei file di patch

**Intestazione della patch immagine (`ESPI`, 20 byte, little-endian):**

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | hash djb2 del nome dell'immagine |
| cf | `u8` | byte del formato colore LVGL |
| reserved | `u8` | 0 |
| w | `u16` | Larghezza in pixel |
| h | `u16` | Altezza in pixel |
| stride | `u16` | Stride della riga in byte |
| reserved2 | `u16` | 0 |
| data_size | `u32` | Numero di byte dei dati dei pixel |

**Intestazione della patch font (`ESPF`, 12 byte, little-endian):**

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | hash djb2 del nome del font |
| reserved | `u16` | 0 |
| data_size | `u32` | Numero di byte del blob del font |

#### Convalida della dimensione dello slot

Il `slot_size` del manifest è il blob massimo che il firmware accetta per una scrittura in-place:

- **Manifest con `slot_size`**: `len(blob) <= slot_size` — consente font personalizzati di qualsiasi dimensione fino allo spazio riservato.
- **Manifest precedente senza `slot_size`**: `len(blob) == data_size` esattamente — in quella build della partizione non era stato riservato alcuno spazio.

#### Utilizzo CLI

```bash
# List available resources in a manifest
python tools/build_scripts/generate_single_resource.py list \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate an image patch
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out wifi_client.bin

# Generate a font patch from a lv_font_conv .c file
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14_custom.c \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate a font patch from a pre-serialized .fnt blob
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14.fnt \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
```

---

### 3.5 `build_ui_resources_from_manifest.py` — Manifest builder autonomo

**File:** `tools/build_scripts/build_ui_resources_from_manifest.py`

**Scopo:** builder di partizioni indipendente dal repository, guidato interamente da un manifest JSON prodotto durante la build del firmware. **Non** importa `resources_config.py`. Progettato per essere distribuito come parte di `ui_resources_kit/`: gli utenti non devono clonare il repository.

#### Principi di progettazione

- **Nessuna logica di gruppo**: il manifest codifica già l'elenco completo degli asset risolti per una build specifica.
- **Controlli di coerenza prima della scrittura**: le dimensioni dei PNG vengono verificate rispetto a quanto previsto dal manifest (richiede Pillow); il bpp dei font viene convalidato prima della serializzazione. Una discrepanza interrompe l'operazione con un errore chiaro.
- **Layout ricalcolato dai blob effettivi**: stesso algoritmo di `generate_resources.py` (impacchettamento compatto delle immagini, slot di font di pari dimensioni con padding), quindi un'esecuzione senza override produce una partizione identica byte per byte.
- **Override parziale**: fornisci solo i file che vuoi modificare; tutto il resto passa da `--overrides` a `--defaults`.

#### Ordine di risoluzione delle sorgenti

```mermaid
flowchart LR
    A["Voce del manifest\n(source_file)"]
    OV1["--overrides/stem.fnt\n(blob di font pre-serializzato)"]
    OV2["--overrides/source_file\n(.c o .png sostitutivo)"]
    DEF["--defaults/source_file\n(valori predefiniti del kit)"]

    A -->|"font: prova prima lo stem .fnt"| OV1
    OV1 -->|"non trovato"| OV2
    OV2 -->|"non trovato"| DEF
    A -->|"immagine: nome file diretto"| OV2
```

#### Utilizzo della CLI

```bash
# Full rebuild with custom overrides
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides my_custom_files/ \
    --out ui_resources.bin

# Validate sources and print plan without writing
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --dry-run

# Point at an external LVGLImage.py when running outside the repo
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --lvgl-image-script /path/to/LVGLImage.py \
    --out ui_resources.bin
```

---

### 3.6 `package_user_resources_kit.py` — Packager del kit

**File:** `tools/build_scripts/package_user_resources_kit.py`

**Scopo:** assembla una cartella di distribuzione autonoma a partire da una build completata. Viene chiamato automaticamente da `build_mgr.py` dopo che `generate_resources.py` va a buon fine.

#### Contenuti del kit

```
ui_resources_kit/
├── ui_resources_manifest_*.json          <- from generate_resources.py
├── build_ui_resources_from_manifest.py   <- standalone builder
├── generate_single_resource.py           <- slot patcher
├── lv_font_c_parser.py                   <- font .c parser
├── font_blob.py                          <- font blob serializer
├── theme_palettes.py                     <- palette helpers
├── lang_packs.py                         <- language pack helpers
├── sound_defs.py                         <- sound definitions helpers
├── LVGLImage.py                          <- LVGL image converter
├── ttf_to_fnt.py                         <- TTF to .fnt converter
├── font_c_to_fnt.py                      <- .c to .fnt converter
├── image_c_to_bin.py                     <- .c to .bin converter
├── requirements_font_tools.txt           <- deps for font converters
├── README.md                             <- built from docs/user documentation/ui_resources_customization.md
├── LICENSES/                             <- GPL-3.0.txt, MIT-Feather.txt, OFL-1.1-Orbitron.txt, MIT-LVGL.txt
└── defaults/
    ├── ok_b.png, back_b.png, ...         <- all default PNGs for this variant
    ├── orbitron_10.c, ...                <- all default font .c files
    ├── themes_default.ini                <- default (or board-baked) theme palettes
    ├── sounds_default.ini                <- default (or board-baked) sounds
    ├── en.lng, ...                       <- default language packs (if any)
    └── Orbitron-*.ttf, FontAwesome*.ttf  <- source TTFs (discovered from .c Opts: comments)
```

Il kit viene scritto in `installer/<variant>/ui_resources_kit/`. Da a14:

- `defaults/` viene svuotata per prima, così un file lasciato da un confezionamento precedente (un'immagine rimossa dalla variante, una licenza spostata) non può essere distribuito.
- I testi delle licenze di tutto ciò che il kit ridistribuisce si trovano in `LICENSES/` (il testo OFL di Orbitron è stato spostato lì da `defaults/`).
- Il manifest deve contenere `build_name` e `fw_version` (scritti da `generate_resources.py --build-name`); altrimenti il confezionamento si interrompe. Anche `build_ui_resources_from_manifest.py` rifiuta un manifest così vecchio, poiché il suo output verrebbe rifiutato dal firmware.
- Il packager legge le OPTION CMake della build dai file `installer/<variant>/features/<OPTION>.tag` scritti da `cmake/postbuild.cmake`. Senza `TFT_UI_SERVICE` nessun kit viene confezionato (nessuna risorsa per lo schermo).

#### README del kit

`build_readme()` rende il README specifico della variante del kit, a partire dal documento per l'utente `ui_resources_customization.md`:

- Un'intestazione con la variante e la versione del firmware, il firmware CNC di destinazione, la connessione CNC, la dimensione della flash, la risoluzione dello schermo, i pacchetti linguistici e, quando esistono i tag delle funzionalità, slot SD / touchscreen / buzzer (sì / no).
- Un avviso secondo cui il kit funziona solo per questa variante e questa versione del firmware (altrimenti il file viene rinominato `ui_resources.bad`) e, senza `SD_CARD_SERVICE`, che la pulsantiera non può applicare il file da sola.
- Marker nel documento per l'utente: i blocchi `<!-- kit:remove -->` vengono eliminati; il blocco `<!-- kit:images -->` viene sostituito con le tabelle delle immagini e dei font di questa variante (le descrizioni delle immagini sono prese dalla tabella del documento stesso; le sostituzioni della scheda sono segnalate); i blocchi `<!-- kit:requires OPTION -->` vengono mantenuti solo quando quella OPTION CMake è ON (tutti vengono mantenuti quando le funzionalità sono sconosciute).
- Una sezione Riconoscimenti e licenze (Font Awesome, Feather, Orbitron, LVGL, ESP3D-X sotto GPL-3.0).

#### Integrazione delle sostituzioni della scheda

Quando la build ha usato `--board-resources`, la sovrapposizione del tema della scheda viene **unita a** `defaults/themes_default.ini` invece di essere distribuita come livello di sovrapposizione separato, così gli utenti vedono l'aspetto distribuito con la scheda come proprio punto di partenza. Il file `sounds/esp3dsound.ini` della scheda viene integrato in `defaults/sounds_default.ini` nello stesso modo; lo slot `esp3dsound.ini` del kit stesso (in `overrides/`) resta a disposizione dell'utente finale.

```mermaid
flowchart TD
    A["generate_resources.py eseguito\ncon --board-resources"]
    B{themes/esp3dtheme.ini della scheda\npresente?}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() scrive i valori\npredefiniti incorporati in defaults/themes_default.ini"]
    D["shutil.copy2 copia themes_default.ini\ndal repo in defaults/themes_default.ini"]
    E["esp3dtheme.ini dell'utente finale\n= solo le sue personalizzazioni"]

    A --> B
    B -->|Sì| C --> E
    B -->|No| D --> E
```

#### Rilevamento TTF

Il packager esamina il commento `Opts:` di ciascun file `.c` del font predefinito (tramite `font_opts.py`) per individuare quali file TTF/WOFF di origine sono stati utilizzati, quindi copia quei file da `resources/fonts/ttf/` o dalla directory dei font integrati di LVGL in `defaults/`. Questo consente agli utenti del kit di rigenerare qualsiasi font a una dimensione diversa o di unire un font di icone senza dover fornire di nuovo file che il kit contiene già.

#### Utilizzo della CLI

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. Formato binario della partizione

La partizione `ui_resources` utilizza un formato binario personalizzato letto da `esp3d_resources_init()` all'avvio del firmware. Tutti gli interi sono **little-endian**.

### Panoramica del layout

```
Offset 0:
  [0..3]   'ESP3' magic (4 bytes)
  [4..15]  variant_key (12 bytes, ASCII null-padded)

Offset 16 — Directory Header (8 bytes):
  [16..17] num_images (u16)
  [18..19] num_fonts  (u16)  — includes fonts + lang slots + palettes + sounds
  [20..23] data_section_offset (u32)

Offset 24 — Image Directory (N x 20 bytes each)
After images — Font Directory (M x 16 bytes each)
  (covers font blobs, language slots, palette slots, and the sounds slot)

Padding to 4-byte boundary.

Offset data_section_offset — Data Section:
  · Image pixel blobs   (tightly packed, each 4-byte aligned)
  · Font FNT1 blobs     (equal padded slots)
  · Language pack blobs (fixed LANG_SLOT_SIZE slots x 3)
  · Theme palette blobs (fixed slots x 4 themes)
  · Sounds blob        (one fixed SOUNDS_SLOT_SIZE slot)
  · zero padding up to partition_size - 96

Last 96 bytes — Build trailer (normal build):
  'ESPB' magic (4) + build_name (60) + fw_version (32), null-padded
```

### Voce della directory delle immagini (20 byte)

| Offset | Campo | Tipo | Descrizione |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 del nome dell'immagine |
| 2 | `cf` | `u8` | byte del formato colore LVGL |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | Larghezza in pixel |
| 6 | `h` | `u16` | Altezza in pixel |
| 8 | `stride` | `u16` | Stride della riga in byte |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | Offset da `data_section_offset` |
| 16 | `data_size` | `u32` | Dimensione dei dati dei pixel in byte |

Formato struct: `<HBBHHHHII`

### Voce della directory di font/palette/lingue (16 byte)

| Offset | Campo | Tipo | Descrizione |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 del nome dello slot |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | Offset da `data_section_offset` |
| 8 | `data_size` | `u32` | Dimensione effettiva del blob (deve essere <= `slot_size`) |
| 12 | `slot_size` | `u32` | Byte totali riservati per questo slot |

Formato struct: `<HHIII`

### Tipi di slot nella directory dei font

| Nome | Contenuto | Criterio di dimensione |
|------|---------|-------------|
| `small_font`, `medium_font`, `large_font` | blob del font FNT1 | Slot di pari dimensione con padding che assorbono tutto lo spazio restante dopo immagini, lingua e palette |
| `lang1`, `lang2`, `lang3` | blob del pacchetto di lingua o vuoto | Ognuno con `LANG_SLOT_SIZE` fisso — sempre riservato anche quando non esiste una sorgente `.lng` |
| `theme1`, `theme2`, `theme3`, `theme4` | blob della palette del tema | Ognuno con `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` fisso |
| `sounds` | Definizioni dei suoni di ogni evento sonoro dell'interfaccia (`sound_defs.build_sound_blob()`) | Un solo slot fisso `SOUNDS_SLOT_SIZE` (1640 byte), dimensionato per `SLOT_EVENTS_MAX` = 24 eventi con fino a `MAX_NOTES` = 16 note, così gli eventi aggiunti da un firmware successivo trovano spazio senza ripacchettizzare |

---

## 5. Sistema di gruppi di risorse

I gruppi determinano quali risorse vengono incluse in una data variante di build del firmware. La stringa della variante (`<mem>mb_<transport>_<fw>`) determina completamente l'insieme di gruppi attivo.

```mermaid
graph TD
    GS["Sempre inclusi:\nshared, sound, light, emulation"]

    FW{"Firmware di destinazione"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"Trasporto"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serial"| TS["(nessun gruppo di trasporto aggiunto)"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["Gruppo finale\n→ IMMAGINI + FONT filtrate"]
```

### Definizioni dei gruppi

| Gruppo | Quando incluso | Note |
|-------|--------------|-------|
| `shared` | Sempre | Elementi generici dell'interfaccia (pulsanti, icone, navigazione) |
| `cnc` | Qualsiasi firmware CNC | Icone di stato specifiche per CNC, jog, allarme, sonda |
| `fluidnc` | `fw == "fluidnc"` | Logo FluidNC; icone specifiche di FluidNC |
| `grblhal` | `fw == "grblhal"` | Logo grblHAL; icona di stato sola lettura |
| `grbl` | `fw == "grbl"` | Logo precedente di GRBL |
| `wifi` | Il transport è `wifi` | Icone di stato WiFi, scansione e connessione telnet |
| `bt` | Il transport è qualsiasi tipo BT | Icone Bluetooth classic e BLE |
| `sound` | Sempre | Compilato incondizionatamente; il firmware lo abilita tramite `#ifdef BUZZER_SERVICE` |
| `light` | Sempre | Compilato incondizionatamente; il firmware lo abilita tramite `#ifdef TFT_BRIGHTNESS_CONTROL` |
| `emulation` | Sempre | Compilato incondizionatamente; il firmware lo abilita tramite `#ifdef EMULATE_INPUT_HARDWARE` |

---

## 6. Sistema di ID delle risorse

Ogni immagine e ogni font viene identificato a runtime da un ID stabile a 16 bit derivato dal nome tramite l'hash djb2. Il firmware risolve le risorse tramite ID — le posizioni e le dimensioni delle partizioni vengono lette dalla directory all'avvio, non sono compilate nel codice.

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### Prevenzione delle collisioni di ID

`check_id_collisions()` viene eseguita in `generate_resources.py` separatamente per le immagini e per font/palette/lingue. Ogni collisione interrompe la build con un errore esplicito che indica entrambe le stringhe in collisione. La collisione si evita rinominando una delle risorse.

### Formato della chiave di variante

La chiave di variante di 12 byte è incorporata nell'header binario della partizione ed emessa come `RESOURCES_VARIANT` in `esp3d_ui_offsets.h`. Il firmware la controlla all'avvio per rilevare una partizione creata per una variante di firmware diversa.

| Condizione | Formato della chiave | Esempio |
|-----------|-----------|---------|
| `transport_fw` rientra in 12 byte | Usata così com'è | `wifi_grblhal` |
| `transport_fw` più lunga di 12 byte | Primi 8 caratteri + 4 cifre esadecimali di djb2(full) | `bt_seria3f2a` |

Il suffisso dell'hash impedisce che due stringhe complete che condividono lo stesso prefisso di 8 caratteri ricevano chiavi identiche.

---

## 7. Sistema di override delle schede

Le singole schede possono fornire i propri file di risorse (logo personalizzato, icone specifiche della scheda, font diverso) senza modificare l'albero condiviso `resources/`. Il percorso di override ha un ambito di risoluzione implicito, quindi un override di `logo.png` nella sottocartella FluidNC non influisce sulla sottocartella grblHAL.

### Risoluzione del percorso

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n(stesso percorso relativo del repo)"| PICK
    RES -->|"fallback se non presente in board_root"| PICK
    PICK["resolve_board_source():\nil percorso della scheda prevale se esiste"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"fallback"| PICKF
    PICKF["Risoluzione del percorso dei font"]

    BR -->|"themes/esp3dtheme.ini\n(overlay parziale)"| PICKT
    THEMES["resources/themes/themes_default.ini\n(palette base)"]
    THEMES --> PICKT
    PICKT["apply_overrides():\nunisce l'ini parziale ai predefiniti di base"]
```

### Ambito dei percorsi di override

Il `rel_path` passato a `resolve_board_source()` contiene le componenti della risoluzione e della sottodirectory:

```
<resolution>/<resource_subdir>/<source_file>
e.g.  res_320_240/logo_fluidnc/logo.png
```

Quindi `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` sostituisce il logo FluidNC solo alla risoluzione 320×240 e solo per la sottodirectory FluidNC. Nessuna altra variante o risoluzione viene interessata.

### Flag CLI

```bash
--board-resources boards/<board>/resources
```

Se la directory non esiste, il flag viene ignorato silenziosamente e la build continua con i valori predefiniti del repository (viene stampato un avviso). Il file `build_scripts/common.py` della scheda passa il flag solo quando viene confermato che la directory esiste.

---

## 8. Flusso dei dati: pipeline di build

```mermaid
sequenceDiagram
    participant BM as build_mgr.py
    participant GR as generate_resources.py
    participant RC as resources_config.py
    participant LVGL as LVGLImage.py
    participant Font as lv_font_c_parser + font_blob
    participant Theme as theme_palettes.py
    participant Lang as lang_packs.py
    participant PKG as package_user_resources_kit.py
    participant FW as main/display/

    BM->>GR: --variant 8mb_wifi_grblhal --resolution res_480_320 ...
    GR->>RC: active_groups("grblhal", "wifi")
    RC-->>GR: {shared, cnc, grblhal, wifi, sound, light, emulation}
    GR->>GR: Filtra IMMAGINI + FONT per gruppi
    loop Ogni PNG
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: byte BIN grezzi con intestazione di 12 byte
        GR->>GR: rimuovere l'intestazione per ottenere pixel_data
    end
    loop Ogni file .c del font
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: oggetto font analizzato
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: byte FNT1
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 dict di token della palette
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 blob di slot lingua o vuoti
    GR->>GR: check_id_collisions (immagini, poi font+lingua+palette)
    GR->>GR: Fase 3: calcola il layout
    GR->>GR: Fase 4: assembla il binario
    GR-->>BM: ui_resources_*.bin scritto
    GR->>FW: esp3d_ui_offsets.h (copia)
    GR->>FW: esp3d_theme_palettes.h (copia)
    GR->>FW: esp3d_lang_packs.h (copia)
    GR-->>BM: ui_resources_manifest_*.json scritto
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: copia le risorse predefinite in kit/defaults/
    PKG->>PKG: copia gli script del builder in kit/
    PKG-->>BM: ui_resources_kit/ assemblato
```

---

## 9. Flusso dei dati: meccanismi di aggiornamento SD

Tre percorsi di aggiornamento indipendenti coprono diversi compromessi tra ambito e profondità. Vengono tutti applicati automaticamente dal firmware all'avvio — senza alcuna interazione dell'utente oltre al posizionamento del file sulla scheda SD.

```mermaid
flowchart TD
    subgraph U1["Aggiornamento completo della partizione tramite generate_user_resources.py"]
        A1["generate_user_resources.py\ncon la cartella --overrides"]
        A2["ui_resources.bin"]
        A3["Radice della scheda SD /"]
        A4["Firmware: ESP3DUpdateService\ncontrolla il trailer della build\nflasha l'intera partizione, poi riavvia"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["Aggiornamento completo della partizione tramite kit (nessun repo necessario)"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["Radice della scheda SD /"]
        B4["Stesso percorso di rilevamento del firmware"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["Patch a slot singolo"]
        C1["generate_single_resource.py\nsottocomando image o font"]
        C2["File di patch *.bin o *.fnt"]
        C3["Scheda SD /esp3dres/"]
        C4["Firmware: valida ID e dimensione\nscrivi lo slot sul posto\nrinomina .ok o .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["Aggiornamento solo del tema"]
        D1["esp3dtheme.ini\n(override parziali dei token)"]
        D2["Radice della scheda SD /"]
        D3["Firmware: unisce i token\nnegli slot della palette nella partizione"]
        D1 --> D2 --> D3
    end
```

### Confronto dei percorsi di aggiornamento

| Percorso | Ambito | Richiede repo | Formato binario | Convalida |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | Intera partizione | Sì | Binario dell'intera partizione | Controllo delle dimensioni della partizione; il firmware controlla il trailer della build |
| `build_ui_resources_from_manifest.py` | Intera partizione | No (solo kit) | Binario dell'intera partizione | Controlli di dimensione + bpp + dimensione; il firmware controlla il trailer della build |
| `generate_single_resource.py` | Singolo slot | Solo manifest | File di patch `ESPI`/`ESPF` | Controllo di ID + slot_size |
| `esp3dtheme.ini` su SD | Solo slot della palette | No | File di testo INI | Convalida della chiave del token |
| `esp3dsound.ini` su SD | Solo slot dei suoni | No | File di testo INI | Controlli del nome dell'evento e del limite |

L'aggiornamento dei suoni (`/esp3dsound.ini`) è descritto in [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) e [buzzer.md](buzzer.md).

---

## 10. Algoritmo del layout della partizione

L'algoritmo di layout è **identico** in `generate_resources.py`, `generate_user_resources.py` e `build_ui_resources_from_manifest.py`. Questo garantisce che una build utente senza override produca una partizione identica byte per byte all'output della build del firmware.

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["Immagini: assegna data_offset = data_pos\navanza data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"Sono presenti font?"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) arrotondato per difetto a 4 byte\nVincolo: slot_size >= max(align4(ogni dimensione di blob del font))"]
    G["Font: assegna data_offset = data_pos\navanza data_pos += slot_size per font"]
    H["Slot lingua: assegna data_offset = data_pos\navanza data_pos += LANG_SLOT_SIZE per slot"]
    I["Slot palette: assegna data_offset = data_pos\navanza data_pos += palette_slot_size per tema"]

    A --> B --> C --> D --> E
    E -->|Sì| F --> G --> H --> I
    E -->|No| H --> I
```

### Motivazione del design

| Elemento | Strategia di dimensionamento | Motivo |
|---------|----------------|--------|
| Immagini | Pacco compatto | La dimensione è deterministica in base alle dimensioni in pixel + formato; l'override corrisponde sempre |
| Font | Slot con padding uguale che assorbono tutto lo spazio rimanente | Un blob di font personalizzato raramente corrisponde alla dimensione originale in byte; lo spazio di riserva consente un aggiornamento SD in situ senza ripacchettizzazione |
| Slot di lingua | `LANG_SLOT_SIZE` fisso, riservato prima della suddivisione del font | Impedisce che la suddivisione dello slot del font intacchi lo spazio necessario per gli aggiornamenti della lingua |
| Slot della palette | `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` fissi | Byte extra consentono a un successivo aggiornamento SD di `esp3dtheme.ini` di aggiungere un nome visualizzato in situ senza ripacchettizzazione |

**Caso degenere:** se la partizione è così ristretta che `slot_size < max(font_blob_sizes)`, lo slot viene limitato al minimo necessario e viene stampato un avviso `TIGHT (no headroom)`. Un aggiornamento SD di un font che aumenta anche di 1 byte richiederebbe quindi una ripacchettizzazione completa della partizione tramite `generate_user_resources.py` o `build_ui_resources_from_manifest.py`.

---

## 11. Header C generati

### `esp3d_ui_offsets.h`

Contiene ID stabili di immagini/font e X-macro. **Nessun offset o dimensione grezzi** — questi risiedono nella directory della partizione e vengono letture all'avvio da `esp3d_resources_init()`. Copiato automaticamente da `build/<variant>/` a `main/display/`.

```c
// Variant key — firmware checks this against the partition header at boot.
#define RESOURCES_VARIANT "wifi_grblhal"

// Canonical icon size for this resolution (from generic_img dimensions).
#define RESOURCES_ICON_SIZE 48U

// Image IDs (stable djb2 hash — independent of partition layout).
#define IMG_ID_OK_B    0x3A2FU  // ok_b  48x48  LV_COLOR_FORMAT_I4
#define IMG_ID_BACK_B  0x1C10U  // back_b  48x48  LV_COLOR_FORMAT_I4
// ...

// X-macro — iterate all images:
// #define X(name, SYM, id)  ...
// ESP3D_IMAGES_LIST
// #undef X
#define ESP3D_IMAGES_LIST         \
    X(ok_b, OK_B, IMG_ID_OK_B)   \
    X(back_b, BACK_B, IMG_ID_BACK_B) \
    // ...

// Font IDs.
#define FONT_ID_SMALL_FONT  0x1B7EU
// ...

// X-macro — iterate all fonts:
#define ESP3D_FONTS_LIST                                      \
    XFONT(small_font, SMALL_FONT, FONT_ID_SMALL_FONT) \
    // ...
```

### `esp3d_theme_palettes.h`

Valori di palette di riserva integrati nel codice, usati se la partizione è assente o danneggiata. Generati dallo stesso `themes_default.ini` usato per creare i blob della palette: i due non possono mai divergere.

```c
#define ESP3D_THEME_PALETTE_COUNT  4U
#define ESP3D_THEME_TOKEN_COUNT   26U

#define ESP3D_THEME_PALETTE_ID_THEME1  0x...U
// ...

// Brace initializer for ThemeTokens[4] — field order matches TOKEN_ORDER.
#define ESP3D_THEME_PALETTES_FALLBACK_INIT { \
    { 0xRRGGBBAA, /* ... 26 tokens */ },  /* theme1 */ \
    /* theme2, theme3, theme4 ... */       \
}
```

### `esp3d_sound_defaults.h`

Scritti in `build/<variant>/` e copiati in `main/modules/buzzer/`. Generati dallo stesso `resources/sounds/sounds_default.ini` del blob della partizione, quindi i suoni di riserva integrati nel codice e il blob non possono divergere. Gli slot vengono emessi secondo `sound_defs.EVENT_ORDER`, che deve corrispondere all'ordine dell'enum `ESP3DSoundEvent`.

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

ID djb2 per le tre posizioni degli slot lingua nella directory dei font della partizione.

```c
#define ESP3D_LANG_SLOT_COUNT  3U
#define ESP3D_LANG_SLOT_SIZE   <N>U

#define ESP3D_LANG_SLOT_ID_LANG1  0x...U
#define ESP3D_LANG_SLOT_ID_LANG2  0x...U
#define ESP3D_LANG_SLOT_ID_LANG3  0x...U

#define ESP3D_LANG_SLOT_IDS_INIT { \
    ESP3D_LANG_SLOT_ID_LANG1,      \
    ESP3D_LANG_SLOT_ID_LANG2,      \
    ESP3D_LANG_SLOT_ID_LANG3       \
}
```

---

## 12. Riferimento all'utilizzo

### Build normale del firmware (automatica tramite `build_mgr.py`)

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### Personalizzazione di icone/font tramite scheda SD (repo richiesto)

```bash
# Place replacement PNGs (same filename) in ~/my_icons/
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Personalizzazione tramite il kit distribuibile (nessun repo necessario)

```bash
# Unzip the ui_resources_kit for your board variant.
# Place replacement files in overrides/
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides overrides/ \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Patch di una singola icona (senza ricostruzione completa)

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### Stima della dimensione della partizione per una nuova scheda

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

---

## 13. Dipendenze e relazioni

### Dipendenze interne (stessa directory `tools/build_scripts/`)

| Modulo | Usato da | Scopo |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `generate_single_resource.py` | Analizza l'output `.c` di lv_font_conv in un oggetto font strutturato |
| `font_blob.py` | Come sopra | Serializza il font analizzato in un blob binario `FNT1` indipendente dalla posizione |
| `theme_palettes.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Carica, sovrappone, serializza e formatta le palette di colori dei temi |
| `lang_packs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py` | Carica e serializza i file `.lng` dei pacchetti lingua; definisce `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Carica `sounds_default.ini`, applica un `esp3dsound.ini` parziale, verifica i limiti, costruisce il blob dei suoni; definisce `EVENT_ORDER`, `MAX_NOTES`, `SLOT_EVENTS_MAX`, `SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | Analizza i commenti `Opts:` nei file `.c` per individuare i nomi dei file TTF di origine da includere nel kit |
| `build_mgr.py` | — | Chiama `generate_resources.py` e `package_user_resources_kit.py` come passaggi di build |

### Dipendenze esterne

| Strumento | Origine | Necessario per |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | Conversione da PNG a BIN LVGL (tutti i generatori) |
| Pillow (Python) | `pip install Pillow` | Validazione delle dimensioni PNG in `build_ui_resources_from_manifest.py` e `generate_single_resource.py` |
| `partitions_*.csv` | `boards/<board>/` | Budget della dimensione delle partizioni letto da tutti i generatori di partizioni |

### Relazione con il runtime del firmware

Gli header C generati da questo modulo vengono inclusi con `#include` dal loader delle risorse dell'interfaccia. Il binario della partizione viene mappato da `esp3d_resources_init()` all'avvio usando la directory basata sugli ID.

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["partizione flash ui_resources"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager e schermate\n(main/display/)"]

    GR -->|"emette"| H1
    GR -->|"emette"| H2
    GR -->|"emette"| H3
    GR -->|"scrive"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"Lettura della memoria flash SPI all'avvio\nRicerca directory basata sull'ID"| RES
    RES -->|"lv_img_dsc_t, lv_font_t,\ntoken del tema, stringhe lingua"| UI
```

> **Moduli correlati:**
> - [Script di gestione delle build](tools_build_scripts_build_management.md) — `build_mgr.py` e `validate_build_scripts.py` che incapsulano questo modulo.
> - [Generazione delle risorse degli strumenti](tools_resource_generation.md) — convertitori di font e immagini (`ttf_to_fnt.py`, `font_c_to_fnt.py`, `image_c_to_bin.py`) inclusi nel kit.
> - [Framework UI e schermate](UI_Framework_and_Screens.md) — `esp3d_resources.cpp` che legge la partizione a runtime.
> - [Pacchetti di supporto per le schede](Board_Support_Packages.md) — `build_scripts/common.py` per scheda che chiama questo modulo e fornisce `--board-resources`.
