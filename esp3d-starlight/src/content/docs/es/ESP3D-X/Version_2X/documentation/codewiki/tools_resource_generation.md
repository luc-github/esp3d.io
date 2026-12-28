---
title: "Herramientas: generación de recursos"
---

# Herramientas: generación de recursos

Herramientas offline orientadas a desarrolladores para generar, convertir y auditar las
tres categorías de recursos de la interfaz que el firmware consume en tiempo de ejecución:
**fuentes**, **imágenes** y **paquetes de idioma**.

Estos scripts se ejecutan en un PC anfitrión, no en el ESP32. Generan artefactos binarios
que se graban bien dentro de la partición `ui_resources`, bien se despliegan mediante el
flujo de actualización con tarjeta SD documentado en
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Descripción general del módulo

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

Tres familias de herramientas, tres tipos de recursos:

| Familia | Tipo de recurso | Consumidor en tiempo de ejecución |
|--------|-----------|-----------------|
| `fonts/` | bloque binario `.fnt` | `esp3d_resources.cpp` → cargador de fuentes de LVGL |
| `images/` + `images_converter/` | imagen `.bin` / instantánea PNG | iconos de la interfaz; depuración de instantáneas de pantalla |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## Arquitectura

```mermaid
graph TD
    subgraph Host["Herramientas para PC host (tools_resource_generation)"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n(FreeType + fontTools)"]
            font_c_to_fnt["font_c_to_fnt.py\n(verificación cruzada con lv_font_conv)"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n(LVGL .c → .bin)"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n(instantánea de ESP32 → PNG)"]
            raws2pngs["raws2pngs.py\n(wrapper por lotes)"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n(→ template.lng)"]
            audit_translations["audit_translations.py\n(auditoría del código)"]
        end
    end

    subgraph BS["tools/build_scripts (módulo hermano)"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n(canalicización principal)"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["Recursos de origen"]
        TTF["TTF / OTF / WOFF\narchivos de fuente"]
        LV_C_FONT["lv_font_conv .c\narchivos de fuente"]
        LV_C_IMG["Imágenes LVGL .c\narchivos"]
        RAW_FILES["ESP32 .raw\narchivos de instantáneas"]
        DEFS_INC["*_defs.inc\nmacros de traducción"]
        SRC_CODE["Archivos fuente de C++\n(usos de ESP3DLabel::)"]
    end

    subgraph FW["Firmware / Partición"]
        FNT_BLOB[".fnt blob\n(partición ui_resources)"]
        BIN_BLOB["blob de imagen .bin"]
        LNG_TEMPLATE["template.lng\n(incluido con el kit)"]
        LNG_PACK["paquete de idioma .lng\n(tarjeta SD / memoria flash)"]
        PNG_OUT["imagen PNG\n(visualización de depuración)"]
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

## Grupos de componentes

### 1. Herramientas de fuentes (`tools/fonts/`)

Generan bloques binarios `.fnt` que se registran en la partición `ui_resources`
y que `esp3d_resources.cpp` carga en tiempo de ejecución.
Consulte [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para la especificación del formato del bloque y
[ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) para el flujo de trabajo completo.

Ambas herramientas comparten el mismo formato de salida mediante el par de
bibliotecas compartidas de [tools_build_scripts.md](tools_build_scripts.md):

| Biblioteca compartida | Función |
|------------|------|
| `lv_font_c_parser.py` | Convierte los archivos `.c` generados por `lv_font_conv` en una estructura `ParsedFont` |
| `font_blob.py` | Serializa un `ParsedFont` en el bloque binario `.fnt` |

Las herramientas localizan estos archivos automáticamente: primero buscan en
`tools/build_scripts/` y, si no, recurren al mismo directorio (estructura plana
de `ui_resources_kit` generada por `package_user_resources_kit.py`).

#### `font_c_to_fnt.py` — LVGL C → .fnt

Convierte **directamente** un archivo `.c` existente generado por `lv_font_conv`
en un bloque `.fnt`, sin una entrada de manifiesto ni una cadena de herramientas
de Node.js. Su uso principal es como **referencia de verificación cruzada**
frente a `ttf_to_fnt.py`.

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**Flujo del proceso:**

```mermaid
flowchart LR
    A["Archivo .c\n(salida de lv_font_conv)"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\nstruct"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E["blob binario .fnt"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

Conversor de TTF/OTF/WOFF → `.fnt` en Python puro que utiliza **FreeType** para
el rasterizado y **fontTools** para el kerning GPOS. No requiere Node.js ni
`lv_font_conv`. Admite combinar varias fuentes de origen en una única salida
(p. ej. Orbitron para los glifos de texto + FontAwesome para los glifos de iconos).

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

Detalles clave de la implementación verificados byte a byte frente a `lv_font_conv`:

| Detalle | Implementación |
|--------|---------------|
| Flags de carga de FreeType | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| Ancho de avance | `linearHoriAdvance / 65536 * 16` (sin hinting, punto fijo de 1/16 px) |
| `line_height` / `base_line` | Derivados de las extensiones de tinta renderizadas, no de las métricas de la face |
| `underline_position/thickness` | Métricas en unidades de diseño, truncadas hacia cero |
| División del Cmap | Algoritmo DP portado de `cmap_build_subtables.js` de `lv_font_conv` |
| Origen del kerning | GPOS PairPos Formato 1 y 2 mediante fontTools (no la antigua tabla `kern`) |
| Empaquetado de glifos | Filas ajustadas, inicio de glifo alineado a bytes (`stride=1`, `align=1`) |
| Combinación de varias fuentes | Ganan los `--font` anteriores en los puntos de código duplicados; los IDs de glifo son globales y se ordenan por punto de código |

**Flujo del proceso:**

```mermaid
flowchart TD
    A["Fuentes de origen\n(TTF/OTF/WOFF)\n+ rangos de puntos de código"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(muestras empaquetadas)"]
    B --> D["Lista de GlyphDsc"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["diccionario kern_pairs\n(escalado a px)"]
    D --> G["_split_cmap_blocks()\nDP: partición mínima en bytes\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["Lista de CmapEntry"]
    C & D & H & F --> I["ParsedFont\n(struct)"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K["blob binario .fnt"]
```

---

### 2. Herramientas de imagen (`tools/images/`)

#### `image_c_to_bin.py` — imagen LVGL .c → .bin

Convierte un archivo `.c` de `lv_image_dsc_t` de LVGL en el `.bin` formado por
una cabecera de 12 bytes + la carga útil de píxeles sin procesar que produciría
`LVGLImage.py --ofmt BIN`. Caso de uso: **comprobar por diferencias** un icono
`.c` incluido en el repositorio frente a su PNG de origen sin volver a ejecutar
el pipeline completo de iconos.

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**Estructura de la cabecera binaria (12 bytes, little-endian):**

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

Valores `LV_COLOR_FORMAT_<NAME>` admitidos:
`UNKNOWN`, `RAW`, `RAW_ALPHA`, `L8`, `I1`–`I8`, `A1`–`A8`, `ARGB8888`,
`XRGB8888`, `RGB565`, `ARGB8565`, `RGB565A8`, `RGB888`.

---

### 3. Herramientas de conversión de imagen (`tools/images_converter/`)

Estas herramientas trabajan con **instantáneas de pantalla** capturadas por el
firmware en tiempo de ejecución (activadas mediante la aplicación de fábrica o
los hooks de depuración) y almacenadas en la tarjeta SD como archivos `.raw`.
Consulte `gfx_snapshot_begin` / `gfx_snapshot_end` en los archivos `gfx.c` de
fábrica específicos de cada placa para conocer la parte de captura.

#### `raw2png.py` — Conversor de instantánea única

`ESP32RawConverter` encapsula todo el pipeline de conversión; `main()`
proporciona la CLI.

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**Formato de archivo RAW de ESP32:**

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

**Conversión RGB565 → RGB888:**

```mermaid
flowchart LR
    A["RGB565\nmatriz numpy uint16"] --> B["Extracción de bits\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["Expansión de bits\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["Apilado numpy\nHxWx3 uint8"]
    D --> E["Imagen PIL\n→ PNG"]
```

#### `raws2pngs.py` — Procesador por lotes

`BatchRawProcessor` invoca a `raw2png.py` como subproceso para cada archivo `.raw`
encontrado en el directorio de entrada configurado.

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**Estructura de directorios esperada:**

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

### 4. Herramientas de paquetes de idiomas (`tools/language_packs/`)

El sistema de traducción del firmware se basa en dos artefactos:

- **Archivos `*_defs.inc`** — definen cada valor de la enumeración `ESP3DLabel` junto con
  su texto inglés predeterminado mediante las macros `ESP3D_TR_DEF(label, id, "text")`.
- **Archivos de paquetes de idiomas `.lng`** — archivos clave-valor (`l_<id>=<translated text>`)
  cargados en tiempo de ejecución por `ESP3DTranslationService`.

Para conocer la arquitectura en tiempo de ejecución, consulte `ESP3DTranslationService` en
[Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md).

#### Rangos de ID de traducción

| Rango | Categoría | Archivo de origen |
|-------|----------|-------------|
| `0 – 499` | Traducciones de la interfaz web principal | `esp3d_translations_defs.inc` |
| `500 – 999` | Traducciones del sistema CNC | `esp3d_system_translations_defs.inc` |
| `1000+` | Traducciones del firmware de destino | `esp3d_target_translations_defs.inc` (una por destino) |

> **Nota sobre el rango de destino:** Varios archivos `.inc` de destino pueden reutilizar los
> mismos IDs del rango `1000` con la misma etiqueta/texto, porque solo se compila un destino
> CNC a la vez. `build_template.py` combina todos los destinos en la plantilla
> (elimina las entradas idénticas duplicadas y produce un error con las contradictorias),
> de modo que un único archivo `.lng` puede servir para cualquier compilación de firmware.

**Etiquetas de a14:** `template.lng` y `migration_map.txt` se regeneraron con las nuevas etiquetas, por ejemplo `factory_reboot` / `confirm_factory_reboot` (l_109–110), las etiquetas de sensibilidad de la rueda (`jog_wheel_sensitivity`, `wheel_sens_off/low/medium/high`, l_111–115), los avisos de desbordamiento de la entrada y de líneas perdidas (`input_overflow_title`, `input_overflow_msg`, `low_memory_cmd_dropped`, `controller_restarted`, `buffer_full_lines_lost`, `cnc_responses_lost`, `cnc_lines_not_sent`, l_116–122), las etiquetas de unidad (`unit_per_min`, `unit`, l_561–562), `probe_tool_change_hint`, `show_all_axes`, `jog_position_unit` (l_563–565) y los mensajes del cambiador de herramientas de FluidNC (`tool_change_no_atc`, `tool_change_no_atc_m6_off`, `tool_change_reading_config`, l_1007–1009).

#### `build_template.py` — Generar `template.lng`

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**Flujo del proceso:**

```mermaid
flowchart TD
    A["Archivos *_defs.inc\n(núcleo + sistema + todos los objetivos)"] --> B["parse_defs_file()\nexpresión regular ESP3D_TR_DEF\nomite los comentarios //"]
    B --> C["Todas las entradas (label, id, text)\ncombinadas entre archivos"]
    C --> D["validate_entries()\nadvierte sobre huecos en el rango de ID"]
    D --> E["generate_template()\nordena por ID\nelimina entradas de objetivo idénticas duplicadas\nerror con IDs en conflicto"]
    E --> F["template.lng\nsecciones [translations] + [info]"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**Estructura de salida de `template.lng`:**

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

#### `audit_translations.py` — Auditoría de traducción del código fuente

Detecta cuatro clases de problemas al cruzar los archivos de definición con
todos los archivos fuente C++/C/H bajo `main/`:

| Clase de problema | Descripción | Salida |
|------------|-------------|------|
| **Sin usar** | Entrada `ESP3D_TR_DEF` sin ningún `ESP3DLabel::xxx` en el código fuente | 0 (advertencia) |
| **Sin definir** | `ESP3DLabel::xxx` en el código fuente pero ausente en `.inc` | 1 (error) |
| **IDs duplicados** | Mismo ID numérico en dos entradas `ESP3D_TR_DEF` distintas | 1 (error) |
| **Textos duplicados** | Mismo texto en inglés predeterminado en varias entradas (puede ser intencional) | 0 (información) |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

El escáner omite intencionadamente:
- Las líneas que empiezan por `//`, `/*` o `*` (comentarios)
- Las líneas que empiezan por `#define` (puntos de definición de macros)
- Las etiquetas `unknown_index` y `label` (centinelas de enum)
- Las líneas que contienen `ESP3D_TR_DEF` (puntos de definición, no de uso)

**Auditar el flujo de datos:**

```mermaid
flowchart TD
    A["archivos *_defs.inc"] --> B["parse_all_definitions()\nrecorrido de find_defs_files()"]
    B --> C["diccionario de definiciones\nlabel → TranslationDef"]

    D["árbol de código fuente main/\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nexpresión regular ESP3DLabel::\w+\nse omiten los comentarios y los defines"]
    E --> F["diccionario de usos\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\nagrupar por ID numérico"]
    C --> J["find_duplicate_texts()\nagrupar por texto normalizado"]

    G & H & I & J --> K["generate_report()"]
    K --> L["Consola / archivo .txt\nexit 0 o 1"]
```

---

## Mapa de dependencias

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

    subgraph Ext["Bibliotecas externas de Python"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["Código fuente del firmware"]
        DEFS["*_defs.inc\n(macro de traducción)"]
        SRC["código fuente C++ de main/\n(usos de ESP3DLabel::)"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## Integración con el canal principal de recursos

Estas herramientas son **ayudas para la creación y la depuración**, no forman parte del
canal de compilación automatizado. La relación con el canal principal en
[tools_build_scripts.md](tools_build_scripts.md):

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>(build_scripts)
    participant fw as Firmware<br/>(partición ui_resources)

    Note over Dev,fw: Flujo de trabajo de creación y verificación de fuentes
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt (candidato)
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt (referencia desde .c)
    Note over Dev: diff de ambos archivos .fnt para verificar que coincidan exactamente byte a byte

    Note over Dev,fw: Compilación de producción (automatizada, CI)
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: lee resources_config.py<br/>usa lv_font_c_parser + font_blob<br/>para todas las fuentes/imágenes configuradas
    gen-->>fw: ui_resources.bin (grabado en el dispositivo)
```

Para los paquetes de idiomas:

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as Traductor
    participant SD as Tarjeta SD / grabación

    Dev->>at: python audit_translations.py
    at-->>Dev: Informe: IDs no utilizados / no definidos
    Note over Dev: Corregir los errores en *_defs.inc o en el código fuente, hacer commit

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: Distribuir template.lng
    Tr->>Tr: Completar las traducciones → fr.lng
    Tr->>SD: Desplegar mediante el flujo de actualización por tarjeta SD
```

---

## Referencia rápida

### Herramientas de fuentes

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

### Herramientas de imagen

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### Conversor de instantáneas

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### Herramientas de paquetes de idioma

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## Documentación relacionada

| Documento | Tema |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato de blob binario `.fnt` / `.bin`, diseño de la partición `ui_resources`, canal de compilación completo |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Guía de principio a fin: añadir/modificar iconos y fuentes, regenerar y grabar la partición |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`, `resources_config.py`, `package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Sistema de tokens de color (tipo de recurso independiente en la misma partición) |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Sistema de estilos de LVGL; dónde se aplican los iconos y las fuentes generados |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Entorno de ejecución de `ESP3DTranslationService` (consumidor de paquetes de idioma) |
