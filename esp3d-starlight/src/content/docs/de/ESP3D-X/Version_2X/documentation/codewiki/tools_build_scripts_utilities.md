---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## Einführung

Das Modul `tools_build_scripts_utilities` ist eine fokussierte Sammlung von drei eigenständigen Hilfsskripten für die Build-Zeit, die jeweils spezifische, voneinander unabhängige Aufgaben in der Release-Pipeline der Firmware behandeln. Sie liegen neben dem umfanglicheren Build-Management-System (siehe [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)) und der UI-Ressourcen-Pipeline (siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)), sind aber unabhängig von diesen.

| Skript | Zweck |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Erzeugt aus einer übergeordneten BT/WiFi-Konfiguration transportspezifische `sdkconfig`-Varianten für das DLC32 MAX LCD-Board |
| `gen_ota_initial.py` | Erzeugt die 8 KB große `otadata`-Binärdatei, die dem ESP-IDF-Bootloader mitteilt, beim ersten Hochfahren `ota_0` zu starten |
| `png_to_lvgl_c.py` | Wandelt PNG-Symboldateien in LVGL-v9-C-Bildquellen (`.c`) für die **statisch kompilierten** Symbolsets um |

Alle drei Skripte sind reines Python 3, benötigen keine Firmware-Build-Umgebung und können direkt von der Kommandozeile aufgerufen oder aus CI-Pipelines und `build_scripts/`-Wrappern auf Board-Ebene gestartet werden (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Build_and_Development_Tools["Build- &amp; Entwicklungstools"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py, size_report.py, …)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py, resources_config.py, …)"]
        UTIL["tools_build_scripts_utilities<br/><b>← dieses Modul</b>"]
    end

    subgraph UTIL_scripts["Hilfsskripte"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|liest/schreibt| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|schreibt| OTABIN["ota_data_initial_*.bin"]
    PNG -->|liest| RESCFG["resources_config.py<br/>(IMAGES-Liste)"]
    PNG -->|ruft auf| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|erzeugt| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|geteilt mit| UIR

    OTABIN -->|verwendet von| FLASH["Flashen / OTA-Bereitstellung"]
    SDKCFG -->|verwendet von| BM
    C_FILES -->|kompiliert in| FW["Firmware-Binärdatei"]
```

---

## Beziehungen zwischen den Komponenten

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS (Konstantenmenge)"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS (Konstantenmenge)"]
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

## Skriptreferenz

### 1. `gen_dlc32_split_sdkconfig.py`

**Speicherort:** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### Zweck

Das DLC32 MAX LCD-Board unterstützt drei verschiedene Funk-Transportmodi — Classic Bluetooth Serial, BT BLE und reines Serial/WiFi. Jeder Modus erfordert eine andere ESP-IDF-`sdkconfig`, da die Optionen des Bluetooth-Controller-Stacks sich gegenseitig ausschließen und erheblichen Arbeitsspeicherbedarf verursachen. Drei separate, von Hand bearbeitete `sdkconfig`-Dateien zu pflegen, würde zu Abweichungen führen; dieses Skript leitet die Varianten `bt_serial`, `bt_ble` und `serial` programmatisch aus einer einzigen maßgeblichen Quelldatei ab.

#### Eingaben und Ausgaben

| Quelldatei | Modusargument | Ausgabedatei |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

Alle Pfade sind relativ zu `boards/dlc32_max_lcd/`.

#### Transformationsmodi

```mermaid
flowchart TD
    SRC["Quelldatei sdkconfig<br/>(in Zeilen + Schlüssel-Dictionary parsen)"]
    SRC --> MODE{Modus?}
    MODE -->|bt_serial| BS["BLE-Schlüssel deaktivieren<br/>Controller festlegen: nur BR/EDR<br/>Zeilen BLE_ONLY_KEYS entfernen"]
    MODE -->|bt_ble| BB["Klassische-BT-Schlüssel deaktivieren<br/>Controller festlegen: nur BLE<br/>Zeilen CLASSIC_ONLY_KEYS entfernen"]
    MODE -->|serial| SER["BT vollständig deaktivieren<br/>WiFi deaktivieren<br/>Koexistenz-Stack deaktivieren"]
    BS --> OUT["Ausgabedatei sdkconfig schreiben"]
    BB --> OUT
    SER --> OUT
```

#### Schlüsselfunktionen

**`parse(path: Path) → (lines, keys)`**
Liest die sdkconfig-Datei in eine Liste von Rohzeilen und ein Wörterbuch ein, das jeden `CONFIG_*`-Schlüssel auf sein Tuple `(state, value, line_index)` abbildet. Erkennt sowohl die Form `KEY=value` als auch `# CONFIG_KEY is not set`.

**`transform(source, mode, out)`**
Einstiegspunkt auf oberster Ebene. Ruft `parse` auf, wendet modespezifische Änderungen mit `set_or_unset` und `remove_keys` an und schreibt das Ergebnis nach `out`.

**`set_or_unset(lines, keys, key, enable)`**
Ändert eine einzelne Zeile direkt an ihrer Stelle: Sie wird auf `KEY=y` gesetzt, wenn `enable=True` ist, sonst auf `# KEY is not set`. Tut nichts, wenn der Schlüssel fehlt — unkritisch für Konfigurationsoptionen, die in älteren IDF-Versionen möglicherweise nicht existieren.

**`remove_keys(lines, keys, key_set)`**
Gibt eine gefilterte Zeilenliste zurück, aus der die Zeilen zu den Mitgliedern von `key_set` entfernt wurden. Wird verwendet, um Schlüssel zu entfernen, die für den gewählten Controller-Modus völlig bedeutungslos sind (z. B. `CONFIG_BT_GATTS_ENABLE`, wenn Classic BT deaktiviert ist).

#### Konstante Schlüsselmenge

| Konstante | Inhalt |
|---|---|
| `BLE_ONLY_KEYS` | ~50 `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*`-Schlüssel, die nur gelten, wenn BLE aktiv ist |
| `CLASSIC_ONLY_KEYS` | ~40 `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*`-Schlüssel, die nur gelten, wenn Classic BT aktiv ist |

#### Direkter Aufruf

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

Wenn das Skript direkt ausgeführt wird, werden die drei in der obigen Tabelle gezeigten kanonischen Transformationen ausgeführt (der Block `if __name__ == "__main__"` am Ende der Datei).

---

### 2. `gen_ota_initial.py`

**Speicherort:** `tools/build_scripts/gen_ota_initial.py`

#### Zweck

Wenn ein Board keine Factory-Partition hat (der Common Case in den Partitionstabellen dieses Projekts), muss der ESP-IDF-Bootloader einen gültigen `otadata`-Sektor finden, um zu wissen, welcher Anwendungsslot gebootet werden soll. Dieses Skript erzeugt ein minimales, korrektes 8-KB-`otadata`-Binary, das auf `ota_0` (`app0`) zeigt. Ohne diese Datei fällt der Bootloader in einen undefinierten Zustand zurück.

#### Format der OTA-Daten-Binary

Der `otadata`-Bereich von ESP-IDF besteht aus zwei 4-KB-Sektoren, die jeweils einen `esp_ota_select_entry_t` enthalten (32 Bytes, Little-Endian):

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

Nur Sektor 1 (Offset 0) erhält einen gültigen Eintrag (`seq=1`); Sektor 2 bleibt `0xFF`.

#### Datenfluss

```mermaid
sequenceDiagram
    participant CLI as Kommandozeile
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as Dateisystem

    CLI->>main: --output path [--template path]
    alt Vorlage angegeben und vorhanden
        main->>fs: shutil.copyfile(template, output)
    else neu erzeugen
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: uint32-Prüfsumme
        entry-->>gen: 32-Byte-Eintragsbytes
        gen->>gen: 4096-Byte-sector1 erstellen (Eintrag bei Offset 0)
        gen->>gen: 4096-Byte-sector2 erstellen (alle 0xFF)
        gen->>fs: sector1 + sector2 schreiben (8192 Bytes)
    end
```

#### Schlüsselfunktionen

**`crc32(data: bytes) → int`**
Implementiert das Standard-Ethernet-CRC32 (Polynom `0xEDB88320`), das von der OTA-Integritätsprüfung von ESP-IDF verwendet wird. Reines Python; keine externen Abhängigkeiten.

**`make_ota_entry(seq: int) → bytes`**
Erstellt die 32 Byte große Struktur `esp_ota_select_entry_t`. Setzt `ota_state` auf `0xFFFFFFFF` (`OTA_IMG_VALID`) und hängt den CRC der ersten 28 Bytes an.

**`generate_ota_initial(output_path: str)`**
Setzt die beiden 4-KB-Sektoren zusammen und schreibt die resultierende Binärdatei mit 8192 Bytes. Fehlende übergeordnete Verzeichnisse werden automatisch erstellt.

**`main()`**
CLI-Einstiegspunkt. Akzeptiert `--output`/`-o` (erforderlich) und einen optionalen Pfad für `--template`/`-t`. Der Template-Pfad ist nützlich, wenn ein Board-Hersteller ein vorab validiertes `otadata`-Image bereitstellt, das anstelle eines generierten Images unverändert verwendet werden soll.

#### Verwendung

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### Slot-Auswahllogik

| `seq`-Wert | Boot-Slot |
|---|---|
| Ungerade (1, 3, …) | `ota_0` / `app0` |
| Gerade (2, 4, …) | `ota_1` / `app1` |

Setzt man `seq=1`, wird immer `ota_0` gebootet, was nach einem Flashen ab Werk der erwartete Standard ist.

---

### 3. `png_to_lvgl_c.py`

**Speicherort:** `tools/build_scripts/png_to_lvgl_c.py`

#### Zweck

Die Firmware bettet zwei unterschiedliche Sätze von Icon-Bildern ein:

- **Statische (kompilierte) Icons** — kleine Icon-Sätze, die direkt in das Firmware-Image eingebettet und unter `main/display/cnc/<fw>/<resolution>/images/` und `main/display/<resolution>/images/` gespeichert sind. Sie werden in C++-Quelldateien als `extern const lv_image_dsc_t icon_name;` referenziert.
- **Dynamische (Partition) Ressourcen** — große Sätze, die von der `ui_resources`-Partition-Pipeline verwaltet werden (`generate_resources.py` / `resources_config.py`).

Dieses Skript verarbeitet **nur** die statischen Icon-Sätze. Es ist ein dünner Wrapper um das offizielle LVGL-Tool `components/lvgl/scripts/LVGLImage.py` und ergänzt eine auflösungsabhängige Batch-Konvertierung sowie eine optionale, auf PIL basierende Größenanpassung.

> ⚠️ Dieses Skript **nicht** verwenden, um Icons zur `ui_resources`-Partition hinzuzufügen. Verwenden Sie dafür `generate_resources.py` / `resources_config.py` (siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

#### Unterstützte Modi

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>(einzelne Datei)"]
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
    CONV --> RESIZE["resize_png() - Pillow<br/>(nur wenn --scale != 1.0)"]
    CONV --> LVGL["LVGLImage.py<br/>(Subprozess)"]
```

#### Erzeugte Verzeichnisstruktur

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

#### Schlüsselfunktionen

**`convert_one(png_path, out_dir, cf, scale) → Path`**
Zentraler Konvertierungsschritt. Ändert die Größe des PNG optional in einem temporären Verzeichnis (über `resize_png`), ruft dann `LVGLImage.py` in einem Subprozess mit `--ofmt C --cf <cf>` auf. Gibt den Pfad der erzeugten `.c`-Datei zurück. Beendet mit einem Fehler, wenn das LVGL-Skript nicht gefunden wird oder die Konvertierung fehlschlägt.

**`resize_png(src, dst, scale)`**
Öffnet die Quell-PNG als RGBA, skaliert sie um `scale` mit `Image.LANCZOS` und schreibt das Ergebnis nach `dst`. Erfordert `Pillow`.

**`load_image_configs() → list[ImageConfig]`**
Importiert `resources_config.IMAGES` aus der benachbarten Datei `resources_config.py`. Gibt die Bildkonfigurationsliste zurück, die mit der `ui_resources`-Pipeline geteilt wird. Wird ausschließlich zur Auflösung des PNG-Quellpfads verwendet — es wird nicht in die Partition geschrieben.

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
Ordnet den Stem einer `.c`-Datei (z. B. `alarm_off_b`) über einen Abgleich mit dem `output_name`- oder `source_file`-Stem in `image_configs` ihrem ursprünglichen PNG unter `resources/<from_resolution>/` zu. Groß-/Kleinschreibung wird ignoriert. Gibt `None` zurück (mit einer Warnung), wenn kein Treffer gefunden wird.

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
Durchläuft alle `*.c`-Dateien in den CNC-Bildverzeichnissen der Quellauflösung, ermittelt deren PNG-Quellen und erzeugt sie für die Zielauflösung neu. Der Stem `logo` wird übersprungen (es handelt sich um ein Splash-Bild mit fester Größe, das separat behandelt wird).

**`batch_shared_images(from_resolution, to_resolution, scale)`**
Wie `batch_cnc_images`, arbeitet aber auf dem `main/display/<resolution>/images/`-Baum auf oberster Ebene, einschließlich der Unterordner `conditionals/<group>/` (rekursiver Scan).

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
Interner Helfer. Listet die `.c`-Dateien in `src_dir` auf (rekursiv, wenn `recursive=True`), ermittelt die PNG-Quelle für jede Datei und ruft `convert_one` auf. Behält die Unterordnerstruktur relativ zu `src_dir` bei.

#### CLI-Referenz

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

#### Abhängigkeiten

| Abhängigkeit | Erforderlich für | Hinweise |
|---|---|---|
| `Pillow` (PIL) | `--scale != 1.0` | Nicht erforderlich für eine einfache Konvertierung in nativer Größe |
| `components/lvgl/scripts/LVGLImage.py` | Alle Konvertierungen | Muss im geklonten Repo vorhanden sein |
| `resources_config.py` | Batch-Modi | Nur-Lesen; teilt die `IMAGES`-Liste mit der UI-Ressourcen-Pipeline |

---

## Modulabhängigkeitsübersicht

```mermaid
graph TD
    UTIL["tools_build_scripts_utilities"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "liest/schreibt" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["Board_Support_Packages<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["tools_build_scripts_build_management"]

    OTA -- "schreibt" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "importiert" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "subprocess" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "erzeugt" --> C_ICONS["main/display/**/*.c<br/>(UI_Framework_and_Screens)"]
```

---

## Prozessabläufe

### DLC32-Config-Split-Ablauf

```mermaid
sequenceDiagram
    participant DEV as Entwickler / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[], keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: BLE deaktivieren, nur BR/EDR setzen,<br/>BLE_ONLY_KEYS entfernen
    SCRIPT->>FS: sdkconfig.8mb.bt_serial schreiben

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: Classic BT deaktivieren, nur BLE setzen,<br/>CLASSIC_ONLY_KEYS entfernen
    SCRIPT->>FS: sdkconfig.8mb.bt_ble schreiben

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[], keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: BT + WiFi deaktivieren,<br/>Koexistenz-Stack deaktivieren
    SCRIPT->>FS: sdkconfig.8mb.serial schreiben
```

### Ablauf der OTA-Binary-Generierung

```mermaid
flowchart TD
    START([gen_ota_initial.py --output path]) --> HAS_TPL{--template<br/>angegeben?}
    HAS_TPL -->|ja, Datei vorhanden| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|nein / Datei fehlt| GEN["generate_ota_initial(output)"]
    GEN --> S1["sector1 mit 4096 Bytes zuweisen (0xFF)"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["Eintrag in sector1[0:32] packen"]
    PACK --> S2["sector2 mit 4096 Bytes zuweisen (0xFF)"]
    S2 --> WRITE["sector1 + sector2 in 8192 Bytes schreiben"]
    WRITE --> DONE([Ausgabe: ota_data_initial_*.bin])
    COPY --> DONE
```

### Ablauf der PNG-zu-LVGL-Batch-Konvertierung

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["Alle *.c-Dateien in<br/>main/display/cnc/from_res/... auflisten"]
    ENUM --> NEXT{Nächste .c-Datei}
    NEXT -->|stem in skip_stems| SKIP[Überspringen]
    SKIP --> NEXT
    NEXT -->|nicht übersprungen| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|nicht gefunden| WARN[Warnung loggen, überspringen]
    WARN --> NEXT
    FIND -->|gefunden| MAYBE_RESIZE{scale != 1.0?}
    MAYBE_RESIZE -->|ja| RESIZE["resize_png() mit Pillow<br/>in temporäres Verzeichnis"]
    MAYBE_RESIZE -->|nein| PASS[Original-PNG verwenden]
    RESIZE --> CONV
    PASS --> CONV["subprocess: LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE[".c-Datei geschrieben nach<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|fertig| END([Alle Symbole konvertiert])
```

---

## Integration in die Build-Pipeline

Diese Hilfsprogramme werden an bestimmten, seltenen Punkten des gesamten Build-Lebenszyklus aufgerufen:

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

`gen_dlc32_split_sdkconfig.py` und `png_to_lvgl_c.py` werden **nur selten ausgeführt** (nur, wenn sich ihre maßgeblichen Quellen ändern). `gen_ota_initial.py` wird **pro Build-Variante** ausgeführt, als Teil des Zusammenstellens des Flash-Bundles, gesteuert durch `build_mgr.py` (siehe [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)).

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | Steuert die Builds mit mehreren Varianten an; verwendet das OTA-Binary aus `gen_ota_initial.py` und die SDK-Konfigurationen aus `gen_dlc32_split_sdkconfig.py` |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | Verwaltet die Pipeline der Partition `ui_resources`; nutzt `resources_config.IMAGES`, das von `png_to_lvgl_c.py` gelesen wird |
| [Board_Support_Packages.md](Board_Support_Packages.md) | Die `build_scripts/`-Wrapper jedes Boards lösen die Build-Kette aus, die von diesen Hilfsprogramm-Ausgaben abhängt |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | DLC32 MAX LCD-Board — das einzige Board, das `gen_dlc32_split_sdkconfig.py` verwendet |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | Verwendet die statischen `.c`-Symboldateien, die von `png_to_lvgl_c.py` erzeugt werden |
