---
title: "Strumenti: generazione delle risorse"
---

# Strumenti: generazione delle risorse

Strumenti offline rivolti agli sviluppatori per generare, convertire ed esaminare
le tre categorie di risorse dell'interfaccia web utilizzate dal firmware a runtime: **font**,
**immagini** e **pacchetti di lingua**.

Questi script vengono eseguiti su un PC host, non sull'ESP32. Producono artefatti binari
che vengono quindi flashati all'interno della partizione `ui_resources` oppure distribuiti tramite il
flusso di aggiornamento su scheda SD documentato in
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Panoramica del modulo

```
tools/
├── fonts/                        # Font conversion tools
│   ├── font_c_to_fnt.py          # LVGL .c  → .fnt blob (cross-check path)
│   └── ttf_to_fnt.py             # TTF/OTF  → .fnt blob (primary authoring path)
├── images/                       # Image conversion tools
│   └── image_c_to_bin.py         # LVGL image .c → .bin (cross-check path)
├── images_converter/             # Snapshot diagnostic tools
│   ├── raw2png.py                # Single ESP32 .raw snapshot → PNG
│   └── raws2pngs.py              # Batch wrapper around raw2png.py
└── language_packs/               # Localisation tooling
    ├── audit_translations.py     # Detect unused / undefined translation IDs
    └── build_template.py         # Generate template.lng from *_defs.inc
```

Tre famiglie di strumenti, tre tipi di asset:

| Famiglia | Tipo di asset | Consumatore a runtime |
|--------|-----------|-----------------|
| `fonts/` | blob binario `.fnt` | `esp3d_resources.cpp` → caricatore di font LVGL |
| `images/` + `images_converter/` | immagine `.bin` / snapshot PNG | icone dell'interfaccia; debug degli snapshot dello schermo |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## Architettura

```mermaid
graph TD
    subgraph Host["Strumenti per PC host (tools_resource_generation)"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n(FreeType + fontTools)"]
            font_c_to_fnt["font_c_to_fnt.py\n(verifica incrociata con lv_font_conv)"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n(LVGL .c → .bin)"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n(istantanea ESP32 → PNG)"]
            raws2pngs["raws2pngs.py\n(wrapper batch)"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n(→ template.lng)"]
            audit_translations["audit_translations.py\n(analisi del codebase)"]
        end
    end

    subgraph BS["tools/build_scripts (modulo fratello)"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n(pipeline principale)"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["Risorse sorgente"]
        TTF["TTF / OTF / WOFF\nfile di font"]
        LV_C_FONT["lv_font_conv .c\nfile di font"]
        LV_C_IMG["File .c\ndelle immagini LVGL"]
        RAW_FILES["File .raw\ndi istantanee ESP32"]
        DEFS_INC["*_defs.inc\nmacro di traduzione"]
        SRC_CODE["File sorgente C++\n(utilizzi di ESP3DLabel::)"]
    end

    subgraph FW["Firmware / Partizione"]
        FNT_BLOB["Blob .fnt\n(partizione ui_resources)"]
        BIN_BLOB["Blob immagine .bin"]
        LNG_TEMPLATE["template.lng\n(fornito con il kit)"]
        LNG_PACK["Pacchetto lingua .lng\n(scheda SD / flash)"]
        PNG_OUT["Immagine PNG\n(visualizzazione di debug)"]
    end

    TTF --> ttf_to_fnt
    LV_C_FONT --> font_c_to_fnt
    LV_C_FONT --> lv_font_c_parser

    lv_font_c_parser --> font_c_to_fnt
    lv_font_c_parser --> ttf_to_fnt
    font_blob --> font_c_to_fnt
    font_blob --> ttf_to_fnt

    font_c_to_fnt --> FNT_BLOB
    ttf_to_fnt --> FNT_BLOB
    FNT_BLOB --> generate_resources

    LV_C_IMG --> img_c_to_bin
    img_c_to_bin --> BIN_BLOB

    RAW_FILES --> raw2png
    raw2png --> PNG_OUT
    raws2pngs --> raw2png

    DEFS_INC --> build_template
    DEFS_INC --> audit_translations
    SRC_CODE --> audit_translations
    build_template --> LNG_TEMPLATE
    LNG_TEMPLATE --> LNG_PACK

    pkg_kit --> LNG_TEMPLATE
```

---

## Gruppi di componenti

### 1. Strumenti per i font (`tools/fonts/`)

Producono blob binari `.fnt` che vengono registrati nella partizione `ui_resources`
e caricati a runtime da `esp3d_resources.cpp`.
Vedi [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per le specifiche del formato del blob e
[ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) per il flusso di lavoro completo.

Entrambi gli strumenti condividono lo stesso formato di output tramite la coppia di librerie condivise di
[tools_build_scripts.md](tools_build_scripts.md):

| Libreria condivisa | Ruolo |
|------------|------|
| `lv_font_c_parser.py` | Analizza i file `.c` generati da `lv_font_conv` in una struct `ParsedFont` |
| `font_blob.py` | Serializza un `ParsedFont` nel blob binario `.fnt` |

Gli strumenti individuano questi file automaticamente: cercano prima in
`tools/build_scripts/`, poi ricorrono alla stessa directory (struttura piatta
`ui_resources_kit` prodotta da `package_user_resources_kit.py`).

#### `font_c_to_fnt.py` — LVGL C → .fnt

Converte un file `.c` esistente generato da `lv_font_conv` **direttamente** in un
blob `.fnt` senza una voce nel manifest o la toolchain Node.js. Il suo uso principale
è come **riferimento di confronto incrociato** rispetto a `ttf_to_fnt.py`.

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**Flusso del processo:**

```mermaid
flowchart LR
    A[".c file\n(output di lv_font_conv)"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\nstruct"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E["Blob binario .fnt"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

Convertitore TTF/OTF/WOFF → `.fnt` in puro Python che usa **FreeType** per
la rasterizzazione e **fontTools** per il kerning GPOS. Non richiede Node.js né
`lv_font_conv`. Supporta l'unione di più font sorgente in un unico output
(ad es. Orbitron per i glifi di testo + FontAwesome per i glifi delle icone).

```bash
# Single font
python ttf_to_fnt.py --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# Merged: icon subset from a second font in the same .fnt
python ttf_to_fnt.py --size 14 --bpp 4 \
    --font Orbitron-Bold.ttf   --range "32-126,176,192-253" \
    --font FontAwesome.woff    --range "61451,61452,61787" \
    --out orbitron_14.fnt
```

Dettagli chiave dell'implementazione verificati byte per byte rispetto a `lv_font_conv`:

| Dettaglio | Implementazione |
|--------|---------------|
| Flag di caricamento di FreeType | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| Larghezza di avanzamento | `linearHoriAdvance / 65536 * 16` (senza hinting, punto fisso 1/16 px) |
| `line_height` / `base_line` | Derivate dalle estensioni dell'inchiostro renderizzato, non dalle metriche del face |
| `underline_position/thickness` | Metriche in unità di progetto, troncate verso zero |
| Suddivisione della Cmap | Algoritmo DP portato da `cmap_build_subtables.js` di `lv_font_conv` |
| Origine del kerning | GPOS PairPos Format 1 e 2 tramite fontTools (non la tabella `kern` precedente) |
| Impaccettamento dei glifi | Righe strette, inizio del glifo allineato al byte (`stride=1`, `align=1`) |
| Unione multi-font | In caso di codepoint duplicati prevale l'argomento `--font` indicato prima; gli ID dei glifi sono globali, ordinati per codepoint |

**Flusso del processo:**

```mermaid
flowchart TD
    A["Font sorgente\n(TTF/OTF/WOFF)\n+ intervalli di codepoint"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(campioni compatti)"]
    B --> D["Elenco GlyphDsc"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["dict kern_pairs\n(scalato in px)"]
    D --> G["_split_cmap_blocks()\nDP: partizione a byte minimi\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["Elenco CmapEntry"]
    C & D & H & F --> I["struct ParsedFont"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K["blob binario .fnt"]
```

---

### 2. Strumenti per le immagini (`tools/images/`)

#### `image_c_to_bin.py` — immagine LVGL .c → .bin

Converte un file `.c` `lv_image_dsc_t` di LVGL nel `.bin` con header di 12 byte + payload
di pixel grezzi che `LVGLImage.py --ofmt BIN` produrrebbe. Caso d'uso:
**verifica diff** di un'icona `.c` committata rispetto al suo PNG sorgente senza
eseguire di nuovo l'intera pipeline delle icone.

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**Struttura dell'header binario (12 byte, little-endian):**

```
Offset  Size  Field
  0       1   magic  = 0x19
  1       1   cf     (color format code, see table below)
  2       2   flags  (u16)
  4       2   w      (u16, pixels)
  6       2   h      (u16, pixels)
  8       2   stride (u16, bytes per row)
 10       2   reserved
 12       ?   raw pixel data (palette + pixels for indexed; pixels only otherwise)
```

Valori `LV_COLOR_FORMAT_<NAME>` supportati:
`UNKNOWN`, `RAW`, `RAW_ALPHA`, `L8`, `I1`–`I8`, `A1`–`A8`, `ARGB8888`,
`XRGB8888`, `RGB565`, `ARGB8565`, `RGB565A8`, `RGB888`.

---

### 3. Strumenti per la conversione delle immagini (`tools/images_converter/`)

Questi strumenti gestiscono le **istantanee dello schermo** catturate dal firmware
a runtime (attivate tramite l'app di fabbrica o gli hook di debug) e salvate sulla scheda
SD come file `.raw`. Per la parte di cattura, consulta `gfx_snapshot_begin` / `gfx_snapshot_end`
nei file `gfx.c` di fabbrica specifici della scheda.

#### `raw2png.py` — Convertitore di singole istantanee

`ESP32RawConverter` incapsula l'intera pipeline di conversione; `main()` fornisce la
CLI.

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**Formato file RAW ESP32:**

```
Offset  Size  Field
  0       4   Signature: b'E3D\x00'
  4       4   Width   (uint32 LE)
  8       4   Height  (uint32 LE)
 12       4   Format  (uint32 LE): 0 = RGB565, 1 = RGB888
 16       4   Reserved
 20       ?   Pixel data
              RGB565: 2 bytes/pixel  → total = w × h × 2
              RGB888: 4 bytes/pixel  → total = w × h × 4
```

**Conversione RGB565 → RGB888:**

```mermaid
flowchart LR
    A["RGB565\nuint16 numpy array"] --> B["Estrazione bit\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["Espansione bit\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["Stack numpy\nHxWx3 uint8"]
    D --> E["Immagine PIL\n→ PNG"]
```

#### `raws2pngs.py` — Processore batch

`BatchRawProcessor` invoca `raw2png.py` come subprocesso per ogni file `.raw`
trovato nella directory di input configurata.

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**Struttura della directory prevista:**

```
working_dir/
├── raw/         ← input .raw files (copied from SD card)
│   ├── snap_001.raw
│   └── snap_002.raw
├── png/         ← output PNGs (auto-created)
│   ├── snap_001.png
│   └── snap_002.png
├── raw2png.py
└── raws2pngs.py
```

---

### 4. Strumenti per i pacchetti lingua (`tools/language_packs/`)

Il sistema di traduzione del firmware si basa su due artefatti:

- **File `*_defs.inc`** — definiscono ogni valore dell'enum `ESP3DLabel` insieme
  al suo testo inglese predefinito tramite le macro `ESP3D_TR_DEF(label, id, "text")`.
- **File di pacchetto lingua `.lng`** — file chiave-valore (`l_<id>=<translated text>`)
  caricati a runtime da `ESP3DTranslationService`.

Per l'architettura runtime vedi `ESP3DTranslationService` in
[Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md).

#### Intervalli di ID di traduzione

| Intervallo | Categoria | File di origine |
|-------|----------|-------------|
| `0 – 499` | Traduzioni dell'interfaccia core | `esp3d_translations_defs.inc` |
| `500 – 999` | Traduzioni del sistema CNC | `esp3d_system_translations_defs.inc` |
| `1000+` | Traduzioni del firmware di destinazione | `esp3d_target_translations_defs.inc` (una per target) |

> **Nota sull'intervallo dei target:** più file `.inc` di target possono
> riutilizzare gli stessi ID dell'intervallo `1000` con etichetta/testo identici
> perché solo un target CNC viene compilato alla volta. `build_template.py`
> unisce tutti i target nel template (eliminando le voci identiche duplicate e
> generando un errore in caso di conflitti), così un singolo file `.lng` può
> essere usato per qualsiasi build del firmware.

**Etichette a14:** `template.lng` e `migration_map.txt` sono stati rigenerati con le nuove etichette, ad esempio `factory_reboot` / `confirm_factory_reboot` (l_109–110), le etichette della sensibilità della rotella (`jog_wheel_sensitivity`, `wheel_sens_off/low/medium/high`, l_111–115), gli avvisi di overflow dell'input e di righe perse (`input_overflow_title`, `input_overflow_msg`, `low_memory_cmd_dropped`, `controller_restarted`, `buffer_full_lines_lost`, `cnc_responses_lost`, `cnc_lines_not_sent`, l_116–122), le etichette dell'unità (`unit_per_min`, `unit`, l_561–562), `probe_tool_change_hint`, `show_all_axes`, `jog_position_unit` (l_563–565) e i messaggi del cambio utensili di FluidNC (`tool_change_no_atc`, `tool_change_no_atc_m6_off`, `tool_change_reading_config`, l_1007–1009).

#### `build_template.py` — Genera `template.lng`

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**Flusso del processo:**

```mermaid
flowchart TD
    A["File *_defs.inc\n(core + system + tutti i target)"] --> B["parse_defs_file()\nespressione regolare ESP3D_TR_DEF\nignora i commenti //"]
    B --> C["Tutte le voci (label, id, text)\nunite tra i file"]
    C --> D["validate_entries()\navviso su lacune negli intervalli di ID"]
    D --> E["generate_template()\nordina per ID\nrimuove i duplicati delle voci di target identiche\nerrore su ID in conflitto"]
    E --> F["template.lng\nsezioni [translations] + [info]"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**Struttura dell'output `template.lng`:**

```ini
[translations]
# Core translations (0-499)
l_0=English
l_1=Settings
...
# System translations (500-999)
l_500=Position
...
# Target translations (1000+)
l_1000=FluidNC
...

[info]
code=<code>
name=<name>
target_slot=<1|2|3>
creator=<creator>
creation_date=<creation_date>
maintainer=<maintainer>
last_update=<last_update>
target_language=<target_language>
target_version=3.0
```

#### `audit_translations.py` — Audit delle traduzioni del codice

Rileva quattro classi di problemi incrociando i file di definizione con tutti i file
sorgente C++/C/H in `main/`:

| Classe di problema | Descrizione | Uscita |
|------------|-------------|------|
| **Non utilizzato** | voce `ESP3D_TR_DEF` senza `ESP3DLabel::xxx` nel sorgente | 0 (avviso) |
| **Non definito** | `ESP3DLabel::xxx` nel sorgente ma mancante in `.inc` | 1 (errore) |
| **ID duplicati** | Stesso ID numerico in due voci `ESP3D_TR_DEF` diverse | 1 (errore) |
| **Testi duplicati** | Stesso testo inglese predefinito in più voci (può essere intenzionale) | 0 (info) |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

Lo scanner salta intenzionalmente:
- Le righe che iniziano con `//`, `/*` o `*` (commenti)
- Le righe che iniziano con `#define` (punti di definizione delle macro)
- Le etichette `unknown_index` e `label` (sentinelle degli enum)
- Le righe che contengono `ESP3D_TR_DEF` (punti di definizione, non punti di utilizzo)

**Analisi del flusso di dati:**

```mermaid
flowchart TD
    A["File *_defs.inc"] --> B["parse_all_definitions()\nscansione di find_defs_files()"]
    B --> C["Dizionario delle definizioni\nlabel → TranslationDef"]

    D["Albero sorgenti main/\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nregex ESP3DLabel::\\w+\nignora commenti e define"]
    E --> F["Dizionario degli utilizzi\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\nraggruppa per ID numerico"]
    C --> J["find_duplicate_texts()\nraggruppa per testo normalizzato"]

    G & H & I & J --> K["generate_report()"]
    K --> L["Console / file .txt\nexit 0 o 1"]
```

---

## Mappa delle dipendenze

```mermaid
graph LR
    subgraph This["tools_resource_generation"]
        ttf["ttf_to_fnt.py"]
        fc2fnt["font_c_to_fnt.py"]
        ic2bin["image_c_to_bin.py"]
        r2p["raw2png.py"]
        r2ps["raws2pngs.py"]
        bt["build_template.py"]
        at["audit_translations.py"]
    end

    subgraph BS["tools_build_scripts"]
        parser["lv_font_c_parser.py"]
        blob["font_blob.py"]
    end

    subgraph Ext["Librerie Python esterne"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["Sorgente del firmware"]
        DEFS["*_defs.inc\n(macro di traduzione)"]
        SRC["main/ sorgente C++\n(utilizzi di ESP3DLabel::)"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## Integrazione con la pipeline principale delle risorse

Questi strumenti sono **ausili per la creazione e il debug**, non fanno parte della pipeline
di build automatizzata. La relazione con la pipeline principale in
[tools_build_scripts.md](tools_build_scripts.md):

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>(build_scripts)
    participant fw as Firmware<br/>(partizione ui_resources)

    Note over Dev,fw: Flusso di lavoro per la creazione e la verifica dei font
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt (candidato)
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt (riferimento da .c)
    Note over Dev: diff dei due file .fnt per verificare una corrispondenza esatta byte per byte

    Note over Dev,fw: Build di produzione (automatica, CI)
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: legge resources_config.py<br/>usa lv_font_c_parser + font_blob<br/>per tutti i font/immagini configurati
    gen-->>fw: ui_resources.bin (flashato nel dispositivo)
```

Per i pacchetti linguistici:

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as Traduttore
    participant SD as Scheda SD / flash

    Dev->>at: python audit_translations.py
    at-->>Dev: Report: ID non utilizzati / non definiti
    Note over Dev: Correggere gli errori in *_defs.inc o nel sorgente, eseguire il commit

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: Distribuire template.lng
    Tr->>Tr: Completare le traduzioni → fr.lng
    Tr->>SD: Distribuire tramite la procedura di aggiornamento con scheda SD
```

---

## Riferimento rapido

### Strumenti per i font

```bash
# TTF → .fnt  (primary authoring path; no Node.js required)
python tools/fonts/ttf_to_fnt.py \
    --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# LVGL .c → .fnt  (cross-check / reference, no Node.js required)
python tools/fonts/font_c_to_fnt.py \
    --c resources/fonts/res_320_240/orbitron_10.c \
    --out orbitron_10_ref.fnt
```

### Strumenti per le immagini

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### Convertitore di snapshot

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### Strumenti per i pacchetti lingua

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## Documentazione correlata

| Documento | Argomento |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato dei blob binari `.fnt` / `.bin`, struttura della partizione `ui_resources`, pipeline di build completa |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Guida completa: aggiungere/modificare icone e font, rigenerare e flashare la partizione |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`, `resources_config.py`, `package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Sistema di token dei colori (tipo di risorsa separato nella stessa partizione) |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Sistema di stili LVGL; dove vengono applicate le icone e i font generati |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Runtime di `ESP3DTranslationService` (consumatore di pacchetti lingua) |
