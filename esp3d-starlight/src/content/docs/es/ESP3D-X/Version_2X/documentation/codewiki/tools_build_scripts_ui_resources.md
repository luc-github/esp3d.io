---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

El módulo **UI Resources Build Scripts** es la cadena de herramientas completa que convierte los recursos de origen sin procesar (iconos PNG, archivos `.c` de lv_font_conv, archivos INI de paletas de temas, archivos `.lng` de paquetes de idiomas, el INI de definiciones de sonidos de la UI) en la partición flash binaria `ui_resources` que el firmware consume en tiempo de ejecución. También genera todos los artefactos derivados de los que dependen el firmware y los usuarios finales: cabeceras C con ID estable, manifiestos JSON para herramientas posteriores, binarios de actualización para tarjeta SD y kits de distribución autónomos, todo ello sin gestión manual de desplazamientos.

---

## Tabla de contenidos

1. [Descripción general](#1-descripción-general)
2. [Arquitectura](#2-arquitectura)
3. [Referencia de componentes](#3-referencia-de-componentes)
   - 3.1 [resources_config.py — Registro de recursos](#31-resources_configpy--registro-de-recursos)
   - 3.2 [generate_resources.py — Generador de particiones en tiempo de compilación](#32-generate_resourcespy--generador-de-particiones-en-tiempo-de-compilación)
   - 3.3 [generate_user_resources.py — Generador de actualización completa para tarjeta SD](#33-generate_user_resourcespy--generador-de-actualización-completa-para-tarjeta-sd)
   - 3.4 [generate_single_resource.py — Parcheador de ranuras individuales](#34-generate_single_resourcepy--parcheador-de-ranuras-individuales)
   - 3.5 [build_ui_resources_from_manifest.py — Generador independiente de manifiestos](#35-build_ui_resources_from_manifestpy--generador-de-manifiestos-independiente)
   - 3.6 [package_user_resources_kit.py — Empaquetador de kits](#36-package_user_resources_kitpy--empaquetador-del-kit)
4. [Formato binario de la partición](#4-formato-binario-de-la-partición)
5. [Sistema de grupos de recursos](#5-sistema-de-grupos-de-recursos)
6. [Sistema de IDs de recursos](#6-sistema-de-id-de-recursos)
7. [Sistema de anulación de placas](#7-sistema-de-anulación-por-placa)
8. [Flujo de datos: canal de compilación](#8-flujo-de-datos-pipeline-de-compilación)
9. [Flujo de datos: mecanismos de actualización por SD](#9-flujo-de-datos-mecanismos-de-actualización-en-sd)
10. [Algoritmo de distribución de la partición](#10-algoritmo-del-diseño-de-la-partición)
11. [Cabeceras C generadas](#11-cabeceras-c-generadas)
12. [Referencia de uso](#12-referencia-de-uso)
13. [Dependencias y relaciones](#13-dependencias-y-relaciones)

---

## 1. Descripción general

El firmware renderiza toda su interfaz a partir de recursos almacenados en una partición flash dedicada `ui_resources`: iconos, fuentes, paletas de colores de temas, paquetes de idiomas y las definiciones de sonidos de la UI. Este módulo contiene todas las herramientas de Python que:

- **Definen** qué recursos existen y qué combinaciones de firmware/transporte los incluyen (`resources_config.py`).
- **Generan** la partición binaria en tiempo de compilación del firmware (`generate_resources.py`).
- **Vuelven a generar** la partición a partir de sustituciones de PNG/fuentes proporcionadas por el usuario sin tocar el repositorio (`generate_user_resources.py`, `build_ui_resources_from_manifest.py`).
- **Parchean** una única ranura de icono o de fuente sin volver a grabar toda la partición (`generate_single_resource.py`).
- **Empaquetan** un kit autónomo para el usuario final a partir de los resultados de la compilación (`package_user_resources_kit.py`).

El firmware resuelve cada recurso mediante un ID djb2 estable de 16 bits que se busca en el directorio binario propio de la partición, sin desplazamientos compilados, por lo que la distribución de la partición puede cambiar entre compilaciones sin necesidad de recompilar el firmware.

> **Véase también:**
> - [Referencia de desarrollo de los recursos de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — detalles del formato binario, la API de `esp3d_resources.h/.cpp`, tablas de particiones.
> - [Guía de los recursos de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) — flujos de trabajo paso a paso para modificar iconos/fuentes, regenerar y grabar.
> - [Referencia de paletas de temas](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — los 26 tokens de color semánticos y sus funciones.
> - [Scripts de gestión de la compilación](tools_build_scripts_build_management.md) — `build_mgr.py`, que orquesta este módulo.

---

## 2. Arquitectura

```mermaid
graph TD
    RC["resources_config.py\n(registro de recursos)"]
    GR["generate_resources.py\n(generador en tiempo de compilación)"]
    GUR["generate_user_resources.py\n(generador de actualización completa SD)"]
    GSR["generate_single_resource.py\n(parcheador de ranura única)"]
    MAN["build_ui_resources_from_manifest.py\n(generador independiente de manifiesto)"]
    PKG["package_user_resources_kit.py\n(empaquetador de kit)"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["Firmware\n(main/display/)"]
    GR -->|ui_resources_*.bin| FLASH["Flash partition\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["SD card root\n(full update)"]
    GSR -->|"*.bin / *.fnt"| SDRES["Tarjeta SD /esp3dres/\n(parche de ranura)"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["Carpeta del kit distribuible"]

    subgraph Deps["Módulos auxiliares compartidos (mismo directorio)"]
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

## 3. Referencia de componentes

### 3.1 `resources_config.py` — Registro de recursos

**Archivo:** `tools/build_scripts/resources_config.py`

**Propósito:** Fuente única de verdad para todos los recursos de imagen y tipografía de la partición `ui_resources`. Define qué recursos existen, dónde se encuentran sus orígenes, qué formato LVGL utilizan y qué grupo de firmware/transporte controla su inclusión.

#### Estructuras de datos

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

El archivo `.c` es analizado (no compilado) por `lv_font_c_parser.py` y re-serializado en un formato de blob independiente de la posición mediante `font_blob.py`: no hay dependencia de la cadena de herramientas del compilador en tiempo de construcción.

#### Inventario de recursos

| Lista | Cantidad | Grupos cubiertos |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`, `cnc`, `fluidnc`, `grblhal`, `grbl`, `wifi`, `bt`, `sound`, `light`, `emulation` |

**Tipografías definidas:**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

| Grupo | Imágenes de ejemplo |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`, `read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`, `M4_b`, `Alarm_s`, `Home_s`, `Jog_s`, `Hold_feed_b`, `Soft_reset_b`, `Status_query_b`, … |
| `shared` | `Settings_m`, `Files_m`, `back_b`, `Ok_b`, `Lock_b`, `Edit_b`, `Play_b`, `Stop_b`, … |
| `wifi` | `Wifi_s`, `No_wifi_s`, `Connect_telnet_b`, `scan_wifi_b`, `scan_server_b` |
| `bt` | `bluetooth_m`, `bluetooth_ble_m`, `Connect_bt_b`, `Disconnect_bt_b`, `scan_m` (movido desde `shared` en a14: solo los casos de BT de la pantalla de ajustes lo usan) |
| `sound` | `sound_m`, `no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`, `Arrow_down_b`, `Snowflake_mini_b`, `Code_mini_b`, … |

#### Función de selección de grupo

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

### 3.2 `generate_resources.py` — Generador de particiones en tiempo de compilación

**Archivo:** `tools/build_scripts/generate_resources.py`

**Propósito:** Convierte los recursos de origen en la partición binaria completa `ui_resources` y en todas las cabeceras C derivadas en tiempo de compilación del firmware. La invoca el `build_scripts/common.py` de cada placa durante `idf.py build`.

#### Funciones principales

| Función | Descripción |
|----------|-------------|
| `main()` | Punto de entrada de la CLI; orquesta todas las fases |
| `parse_variant(variant)` | Analiza `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | Invoca a `LVGLImage.py --ofmt BIN` y devuelve los bytes en bruto |
| `parse_lvgl_bin_header(data)` | Lee la cabecera binaria de imagen LVGL 9.x de 12 bytes |
| `resolve_board_source(board_root, rel_path, default)` | Resolución de rutas con prioridad de anulación por placa |
| `read_ui_resources_partition_size(csv_path)` | Lee el presupuesto de la partición de `partitions_*.csv` |
| `djb2_id(name)` | ID `uint16_t` estable a partir del hash djb2 en minúsculas |
| `make_variant_key(transport, fw)` | Clave de cabecera de partición ASCII de 12 bytes sin colisiones |
| `check_id_collisions(names, kind)` | Aborta la compilación si dos nombres comparten un ID djb2 de 16 bits |
| `align4(offset)` | Redondea al alza al límite de 4 bytes |
| `symbol_name(name)` | `"ok_b"` → `"OK_B"` para la generación de símbolos C |

#### Fases de procesamiento

```mermaid
flowchart TD
    A["Analizar CLI: --variant, --resolution\nCargar resources_config.py\nLeer el tamaño de la partición desde CSV"]
    B["Filtrar IMAGES y FONTS\nsegún active_groups(fw, transport)"]
    C["Fase 1: Convertir PNG\nLVGLImage.py a .bin por imagen\nEliminar la cabecera LVGL de 12 bytes para obtener pixel_data"]
    D["Fase 2a: Serializar fuentes\nlv_font_c_parser.py analiza .c\nfont_blob.py produce un blob FNT1"]
    E["Fase 2b: Crear paletas de temas\nload_default_palettes(themes_default.ini)\nAplicar la superposición de la placa si está presente\nbuild_palette_blob() x 4 temas"]
    F["Fase 2c: Cargar paquetes de idioma\nload_lang_packs(resources/lang/)\nReservar siempre 3 ranuras fijas"]
    F2["Fase 2b': Crear blob de sonidos\nload_default_sounds(sounds_default.ini)\nAplicar los sonidos de la placa sounds/esp3dsound.ini si están presentes\nbuild_sound_blob()"]
    G["Fase 3: Calcular el diseño\nImágenes: empaquetado ajustado\nFuentes: ranuras iguales con relleno\nIdioma, paleta, sonidos: ranuras fijas reservadas\nTráiler de compilación de 96 bytes al final"]
    H["Fase 4: Ensamblar el binario\nCabecera ESP3 + directorio + sección de datos\nRellenar hasta el tamaño de la partición + tráiler de compilación"]
    I["Escribir las salidas:\nui_resources_*.bin\nesp3d_ui_offsets.h en main/display/\nesp3d_theme_palettes.h en main/display/\nesp3d_lang_packs.h en main/display/\nesp3d_sound_defaults.h en main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### Salidas

| Archivo de salida | Destino | Consumidor |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | Programador de flash |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID de imagen/fuentes, X-macros) |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | Firmware C++ (valores de paleta de respaldo) |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID de ranuras de idioma) |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | Firmware C++ (ID del blob de sonidos, sonidos de respaldo compilados) |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`, `package_user_resources_kit.py` |

#### Modos de operación

| Modo | Condición | Comportamiento |
|------|-----------|----------|
| **Compilación normal** | `--partition-csv` proporcionado (`--build-name` pasa a ser obligatorio) | Aplica el límite de tamaño de la partición; las fuentes reciben ranuras iguales y rellenadas que absorben todo el espacio restante; el binario se rellena hasta el tamaño completo de la partición y termina con el trailer de compilación |
| **Estimación de tamaño** | `--partition-csv` omitido | No se aplica ningún límite de tamaño; las fuentes se empaquetan de forma compacta; se tiene en cuenta el tamaño del trailer; imprime el tamaño ajustado y el tamaño recomendado (+10%/8 KB, redondeado a 4 KB) |

#### Trailer de compilación (a14)

Los últimos 96 bytes del binario de la partición identifican la compilación exacta a la que pertenece: el valor mágico `'ESPB'` (4 bytes), el nombre de la compilación (60 bytes, con relleno de nulos), la versión del firmware (32 bytes, con relleno de nulos). El nombre de la compilación es el nombre de la variante del instalador que se pasa con `--build-name` (`build_scripts/common.py` de cada placa pasa `build_config_name()`, por ejemplo `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`). La versión es `ESP3D_X_VERSION`, leída de `main/core/includes/esp3d_version.h` (`read_fw_version()`). El espacio se toma del espacio sobrante de la ranura de la fuente, así que nada más se desplaza en el diseño. `esp3d_ui_offsets.h` recibe `#define RESOURCES_BUILD_NAME "<build name>"`.

La clave de variante de la cabecera no distingue entre placas, resoluciones ni ediciones; el trailer sí lo hace. En una actualización con tarjeta SD, el firmware exige que el archivo tenga exactamente el tamaño de la partición y un trailer cuyo nombre y versión coincidan con `RESOURCES_BUILD_NAME` y `ESP3D_X_VERSION`; de lo contrario, rechaza la actualización y renombra el archivo a `ui_resources.bad` (`executeResourcesUpdate()` en `main/modules/update/esp3d_update_service.cpp`). El diseño está duplicado en `build_ui_resources_from_manifest.py` (script independiente del kit): mantenga ambos sincronizados.

#### Uso de la CLI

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

### 3.3 `generate_user_resources.py` — Generador de actualización completa para tarjeta SD

**Archivo:** `tools/build_scripts/generate_user_resources.py`

**Propósito:** Genera un `ui_resources.bin` para su entrega en tarjeta SD, con las sustituciones de PNG/fuentes/temas proporcionadas por el usuario aplicadas sobre los valores predeterminados del repositorio. El nombre del archivo de salida es exactamente el que el firmware busca en la raíz de la tarjeta SD.

#### Resolución de sustituciones

Para cada recurso, el script busca primero una coincidencia por nombre de archivo en `--overrides`; si no la encuentra, recurre al árbol `resources/` del repositorio. Las sustituciones de fuentes aceptan bien un `.c` de reemplazo (salida de lv_font_conv) o un blob `.fnt` ya serializado — primero se intenta la coincidencia por nombre base (`orbitron_14.fnt` antes que `orbitron_14.c`).

```mermaid
flowchart LR
    OVR["--overrides/\n(archivos del usuario)"]
    DEF["resources/\n(predeterminados del repositorio)"]

    OVR -->|"coincidencia de nombre de archivo"| PICK["Usar la anulación"]
    OVR -->|"sin coincidencia"| DEF
    DEF --> PICK2["Usar el predeterminado del repositorio"]
```

#### Tipos de anulación

| Tipo de recurso | Formato de anulación | Clave de búsqueda |
|------------|----------------|------------|
| Imagen | `.png` | `source_file` de `ImageConfig` |
| Fuente | `.fnt` (blob pre-serializado) | `<stem>.fnt` — se prueba primero |
| Fuente | `.c` (lv_font_conv) | `source_file` de `FontConfig` |
| Tema | `esp3dtheme.ini` | Nombre de archivo fijo; superposición parcial combinada con los valores predeterminados |
| Idioma | `*.lng` | Se identifica por el número de ranura de destino |
| Sonidos | `esp3dsound.ini` | Nombre de archivo fijo; superposición parcial combinada con `resources/sounds/sounds_default.ini` |

#### Diferencias clave respecto a `generate_resources.py`

| Aspecto | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| Resolución del origen | Solo el árbol `resources/` | Primero `--overrides/` y después `resources/` |
| Tamaño de partición | De `--partition-csv` (obligatorio) | De `--partition-csv` (obligatorio) |
| Nombre de compilación | `--build-name` (obligatorio con `--partition-csv`) | `--build-name` (obligatorio): la variante grabada en el dispositivo |
| Nombre de salida | `ui_resources_{mem}MB_{transport}_{fw}.bin` | Siempre `ui_resources.bin` |
| Cabeceras C | Se escriben + se copian en `main/display/` | No se escriben |
| Manifiesto JSON | Se escribe | No se escribe |
| Anulación de placa | Indicador `--board-resources` | N/D (el `--overrides` del usuario cumple esta función) |

#### Función auxiliar `symbol_name(name)`

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

Convierte un nombre de recurso como `"ok_b"` en `"OK_B"`. El mismo helper existe en `generate_resources.py`; la copia que hay aquí se utiliza para las etiquetas de salida detallada durante las compilaciones de usuario.

#### Uso de la CLI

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

### 3.4 `generate_single_resource.py` — Parcheador de ranuras individuales

**Archivo:** `tools/build_scripts/generate_single_resource.py`

**Propósito:** Genera un archivo de parche de un solo recurso para el mecanismo de la tarjeta SD `/esp3dres/`. No es necesario volver a grabar la partición completa: el firmware valida el parche frente al directorio de la partición y escribe únicamente la ranura modificada en el sitio.

#### Subcomandos

| Comando | Salida | Ruta en la tarjeta SD | Acción del firmware |
|---------|--------|--------------|-----------------|
| `list` | Listado en la consola | — | — |
| `image` | `<name>.bin` con cabecera `ESPI` | `/esp3dres/<name>.bin` | Validar ID + tamaño, escribir los datos de píxeles, renombrar `.ok`/`.bad` |
| `font` | `<name>.fnt` con cabecera `ESPF` | `/esp3dres/<name>.fnt` | Validar ID + tamaño del blob frente a slot_size, escribir el blob, renombrar `.ok`/`.bad` |

#### Cabeceras de los archivos de parche

**Cabecera del parche de imagen (`ESPI`, 20 bytes, little-endian):**

| Campo | Tipo | Descripción |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | hash djb2 del nombre de la imagen |
| cf | `u8` | byte de formato de color de LVGL |
| reserved | `u8` | 0 |
| w | `u16` | Anchura en píxeles |
| h | `u16` | Altura en píxeles |
| stride | `u16` | Paso de fila en bytes |
| reserved2 | `u16` | 0 |
| data_size | `u32` | Número de bytes de los datos de píxeles |

**Cabecera del parche de fuente (`ESPF`, 12 bytes, little-endian):**

| Campo | Tipo | Descripción |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | hash djb2 del nombre de la fuente |
| reserved | `u16` | 0 |
| data_size | `u32` | Número de bytes del blob de la fuente |

#### Validación del tamaño de la ranura

El `slot_size` del manifiesto es el blob máximo que el firmware aceptará para una escritura en el sitio:

- **Manifiesto con `slot_size`**: `len(blob) <= slot_size` — permite fuentes personalizadas de cualquier tamaño hasta el margen reservado.
- **Manifiesto antiguo sin `slot_size`**: `len(blob) == data_size` exactamente — no se reservó ningún margen en esa compilación de la partición.

#### Uso de la CLI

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

### 3.5 `build_ui_resources_from_manifest.py` — Generador de manifiestos independiente

**Archivo:** `tools/build_scripts/build_ui_resources_from_manifest.py`

**Propósito:** Generador de particiones independiente del repositorio, controlado completamente por un manifiesto JSON producido en el momento de compilar el firmware. **No** importa `resources_config.py`. Está pensado para distribuirse como parte de `ui_resources_kit/`: los usuarios no necesitan clonar el repositorio.

#### Principios de diseño

- **Sin lógica de grupos**: el manifiesto ya codifica la lista de recursos totalmente resuelta para una compilación concreta.
- **Comprobaciones de coherencia antes de escribir**: las dimensiones de los PNG se verifican frente a lo indicado en el manifiesto (requiere Pillow); el bpp de las fuentes se valida antes de la serialización. Cualquier discrepancia aborta la ejecución con un error claro.
- **Diseño recalculado a partir de los blobs reales**: el mismo algoritmo que `generate_resources.py` (empaquetado ajustado de imágenes, ranuras de fuente con relleno uniforme), de modo que una ejecución sin anulación produce una partición idéntica byte a byte.
- **Anulación parcial**: proporcione solo los archivos que desea cambiar; el resto se toma de `--overrides` y pasa a `--defaults`.

#### Orden de resolución del origen

```mermaid
flowchart LR
    A["Entrada del manifiesto\n(source_file)"]
    OV1["--overrides/stem.fnt\n(blob de fuente pre-serializado)"]
    OV2["--overrides/source_file\n(.c o .png de reemplazo)"]
    DEF["--defaults/source_file\n(valores predeterminados del kit)"]

    A -->|"fuente: probar primero el nombre base .fnt"| OV1
    OV1 -->|"no encontrado"| OV2
    OV2 -->|"no encontrado"| DEF
    A -->|"imagen: nombre de archivo directo"| OV2
```

#### Uso de CLI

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

### 3.6 `package_user_resources_kit.py` — Empaquetador del kit

**Archivo:** `tools/build_scripts/package_user_resources_kit.py`

**Propósito:** Ensambla una carpeta de distribución autónoma a partir de una compilación finalizada. Se llama automáticamente desde `build_mgr.py` después de que `generate_resources.py` se completa con éxito.

#### Contenido del kit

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

El kit se escribe en `installer/<variant>/ui_resources_kit/`. Desde a14:

- `defaults/` se vacía primero, para que un archivo dejado por un empaquetado anterior (una imagen eliminada de la variante, una licencia trasladada) no pueda incluirse en la distribución.
- Los textos de licencia de todo lo que el kit redistribuye están en `LICENSES/` (el texto OFL de Orbitron se trasladó allí desde `defaults/`).
- El manifiesto debe llevar `build_name` y `fw_version` (escritos por `generate_resources.py --build-name`); de lo contrario, el empaquetado se detiene. `build_ui_resources_from_manifest.py` también rechaza un manifiesto tan antiguo, ya que su salida sería rechazada por el firmware.
- El empaquetador lee las OPTION de CMake de la compilación a partir de los archivos `installer/<variant>/features/<OPTION>.tag` escritos por `cmake/postbuild.cmake`. Sin `TFT_UI_SERVICE` no se empaqueta ningún kit (no hay recursos de pantalla).

#### README del kit

`build_readme()` genera un README específico para la variante del kit, a partir del documento de usuario `ui_resources_customization.md`:

- Un encabezado con la variante y la versión del firmware, el firmware CNC de destino, la conexión CNC, el tamaño de flash, la resolución de pantalla, los paquetes de idiomas y, cuando existen las etiquetas de funciones, la ranura para tarjeta SD / pantalla táctil / zumbador (sí / no).
- Una advertencia de que el kit solo funciona con esta variante y esta versión de firmware (en caso contrario, el archivo se renombra como `ui_resources.bad`) y, sin `SD_CARD_SERVICE`, de que el mando no puede aplicar el archivo por sí solo.
- Marcas en el documento de usuario: se eliminan los bloques `<!-- kit:remove -->`; el bloque `<!-- kit:images -->` se sustituye por las tablas de imágenes y fuentes de esta variante (las descripciones de las imágenes se toman de la tabla del propio documento; las sustituciones de placa se señalan); los bloques `<!-- kit:requires OPTION -->` se conservan solo cuando esa OPTION de CMake está activada (se conservan todos cuando las funciones se desconocen).
- Una sección de créditos y licencias (Font Awesome, Feather, Orbitron, LVGL, ESP3D-X bajo GPL-3.0).

#### Integración de las sustituciones de placa

Cuando la compilación usó `--board-resources`, la superposición de temas de la placa se **integra en** `defaults/themes_default.ini` en lugar de distribuirse como una capa de superposición independiente, de modo que los usuarios vean como referencia la apariencia que se distribuye con la placa. El archivo `sounds/esp3dsound.ini` de la placa se integra en `defaults/sounds_default.ini` del mismo modo; la ranura `esp3dsound.ini` propia del kit (en `overrides/`) queda para el usuario final.

```mermaid
flowchart TD
    A["generate_resources.py ran\nwith --board-resources"]
    B{Board themes/esp3dtheme.ini\npresent?}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() writes baked\ndefaults/themes_default.ini"]
    D["shutil.copy2 repo themes_default.ini\nto defaults/themes_default.ini"]
    E["End user's esp3dtheme.ini\n= their customizations only"]

    A --> B
    B -->|Sí| C --> E
    B -->|No| D --> E
```

#### Detección de TTF

El empaquetador inspecciona el comentario `Opts:` de cada archivo `.c` de fuente predeterminada (mediante `font_opts.py`) para descubrir qué archivos TTF/WOFF de origen se han utilizado y, a continuación, copia esos archivos desde `resources/fonts/ttf/` o desde el directorio de fuentes integrado de LVGL en `defaults/`. Esto permite a los usuarios del kit regenerar cualquier fuente con un tamaño diferente o combinar una fuente de iconos sin volver a aportar archivos que el kit ya contiene.

#### Uso de la CLI

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. Formato binario de la partición

La partición `ui_resources` utiliza un formato binario personalizado que lee `esp3d_resources_init()` durante el arranque del firmware. Todos los enteros son **little-endian**.

### Descripción general del diseño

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

### Entrada del directorio de imágenes (20 bytes)

| Desplazamiento | Campo | Tipo | Descripción |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 del nombre de la imagen |
| 2 | `cf` | `u8` | byte de formato de color LVGL |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | Anchura en píxeles |
| 6 | `h` | `u16` | Altura en píxeles |
| 8 | `stride` | `u16` | Stride de fila en bytes |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | Desplazamiento desde `data_section_offset` |
| 16 | `data_size` | `u32` | Tamaño de los datos de píxeles en bytes |

Formato de struct: `<HBBHHHHII`

### Entrada del directorio de fuentes/paletas/idiomas (16 bytes)

| Desplazamiento | Campo | Tipo | Descripción |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 del nombre de la ranura |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | Desplazamiento desde `data_section_offset` |
| 8 | `data_size` | `u32` | Tamaño real del blob (debe ser <= `slot_size`) |
| 12 | `slot_size` | `u32` | Total de bytes reservados para esta ranura |

Formato de struct: `<HHIII`

### Tipos de ranura en el directorio de fuentes

| Nombre | Contenido | Política de tamaño |
|------|---------|-------------|
| `small_font`, `medium_font`, `large_font` | Blob de fuente FNT1 | Ranuras de relleno iguales que absorben todo el espacio restante después de las imágenes, los idiomas y las paletas |
| `lang1`, `lang2`, `lang3` | Blob de paquete de idioma o vacío | Cada una con `LANG_SLOT_SIZE` fijo: siempre reservada aunque no exista un origen `.lng` |
| `theme1`, `theme2`, `theme3`, `theme4` | Blob de paleta de tema | Cada uno con `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` fijo |
| `sounds` | Definiciones de sonido de cada evento sonoro de la interfaz (`sound_defs.build_sound_blob()`) | Una única ranura fija de `SOUNDS_SLOT_SIZE` (1640 bytes), dimensionada para `SLOT_EVENTS_MAX` = 24 eventos de hasta `MAX_NOTES` = 16 notas, de modo que los eventos añadidos por un firmware posterior quepan sin necesidad de volver a empaquetar |

---

## 5. Sistema de grupos de recursos

Los grupos determinan qué recursos se incluyen en una variante concreta de compilación del firmware. La cadena de variante (`<mem>mb_<transport>_<fw>`) determina por completo el conjunto de grupos activo.

```mermaid
graph TD
    GS["Always included:\nshared, sound, light, emulation"]

    FW{"Destino de firmware"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"Transporte"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serie"| TS["(no se ha añadido ningún grupo de transporte)"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["Conjunto final de grupos\n→ IMAGES + FONTS filtrados"]
```

### Definiciones de grupos

| Grupo | Cuándo se incluye | Notas |
|-------|--------------|-------|
| `shared` | Siempre | Elementos genéricos de la interfaz (botones, iconos, navegación) |
| `cnc` | Cualquier firmware CNC | Iconos de estado específicos de CNC, jog, alarma, sonda |
| `fluidnc` | `fw == "fluidnc"` | Logotipo de FluidNC; iconos específicos de FluidNC |
| `grblhal` | `fw == "grblhal"` | Logotipo de grblHAL; icono de estado de solo lectura |
| `grbl` | `fw == "grbl"` | Logotipo antiguo de GRBL |
| `wifi` | El transporte es `wifi` | Iconos de estado de WiFi, escaneo y conexión telnet |
| `bt` | El transporte es cualquier tipo BT | Iconos de Bluetooth classic y BLE |
| `sound` | Siempre | Se compila sin condiciones; el firmware lo condiciona mediante `#ifdef BUZZER_SERVICE` |
| `light` | Siempre | Se compila sin condiciones; el firmware lo condiciona mediante `#ifdef TFT_BRIGHTNESS_CONTROL` |
| `emulation` | Siempre | Se compila sin condiciones; el firmware lo condiciona mediante `#ifdef EMULATE_INPUT_HARDWARE` |

---

## 6. Sistema de ID de recursos

Cada imagen y cada fuente se identifica en tiempo de ejecución mediante un ID estable de 16 bits derivado de su nombre con el hash djb2. El firmware resuelve los recursos por ID — las posiciones y los tamaños de las particiones se leen del directorio al arrancar, no se compilan.

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### Prevención de colisiones de ID

`check_id_collisions()` se ejecuta en `generate_resources.py` por separado para las imágenes y para las fuentes/colecciones de colores/idiomas. Cualquier colisión aborta la compilación con un error explícito que nombra ambas cadenas en colisión. La colisión se evita renombrando uno de los recursos.

### Formato de la clave de variante

La clave de variante de 12 bytes se incrusta en la cabecera binaria de la partición y se emite como `RESOURCES_VARIANT` en `esp3d_ui_offsets.h`. El firmware lo comprueba al arrancar para detectar una partición compilada para una variante de firmware distinta.

| Condición | Formato de la clave | Ejemplo |
|-----------|-----------|---------|
| `transport_fw` cabe en 12 bytes | Se usa tal cual | `wifi_grblhal` |
| `transport_fw` ocupa más de 12 bytes | Primeros 8 caracteres + 4 dígitos hex de djb2(full) | `bt_seria3f2a` |

El sufijo del hash evita que dos cadenas completas que comparten el mismo prefijo de 8 caracteres reciban claves idénticas.

---

## 7. Sistema de anulación por placa

Placas individuales pueden aportar sus propios archivos de recursos (logo personalizado, iconos específicos de la placa, fuente distinta) sin modificar el árbol compartido `resources/`. La ruta de anulación está implícitamente limitada al ámbito de resolución, por lo que una anulación de `logo.png` en la subcarpeta de FluidNC no afecta a la subcarpeta de grblHAL.

### Resolución de rutas

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n(misma ruta relativa que en el repositorio)"| PICK
    RES -->|"alternativa si no está en board_root"| PICK
    PICK["resolve_board_source():\nla ruta de la placa tiene prioridad si existe"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"alternativa"| PICKF
    PICKF["Resolución de la ruta de la fuente"]

    BR -->|"themes/esp3dtheme.ini\n(superposición parcial)"| PICKT
    THEMES["resources/themes/themes_default.ini\n(paleta base)"]
    THEMES --> PICKT
    PICKT["apply_overrides():\ncombinar el ini parcial con los valores predeterminados base"]
```

### Alcance de la ruta de anulación

El `rel_path` que se pasa a `resolve_board_source()` lleva los componentes de resolución y subdirectorio:

```
<resolution>/<resource_subdir>/<source_file>
e.g.  res_320_240/logo_fluidnc/logo.png
```

Así, `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` anula el logo de FluidNC solo en la resolución 320×240 y solo para el subdirectorio FluidNC. No se ve afectada ninguna otra variante ni resolución.

### Indicador de CLI

```bash
--board-resources boards/<board>/resources
```

Si el directorio no existe, el indicador se ignora silenciosamente y la compilación continúa con los valores predeterminados del repositorio (se muestra un aviso). El `build_scripts/common.py` de la placa solo pasa el indicador cuando se confirma que el directorio existe.

---

## 8. Flujo de datos: pipeline de compilación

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
    GR->>GR: Filtrar IMAGES + FONTS por grupos
    loop Cada PNG
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: bytes BIN sin procesar con cabecera de 12 bytes
        GR->>GR: eliminar la cabecera para obtener pixel_data
    end
    loop Cada archivo .c de fuente
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: objeto de fuente analizado
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: bytes FNT1
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 diccionarios de tokens de paleta
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 blobs de ranuras de idioma o vacíos
    GR->>GR: check_id_collisions (imágenes, luego fuentes+idioma+paletas)
    GR->>GR: Fase 3: calcular el diseño
    GR->>GR: Fase 4: ensamblar el binario
    GR-->>BM: ui_resources_*.bin escrito
    GR->>FW: esp3d_ui_offsets.h (copia)
    GR->>FW: esp3d_theme_palettes.h (copia)
    GR->>FW: esp3d_lang_packs.h (copia)
    GR-->>BM: ui_resources_manifest_*.json escrito
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: copiar los recursos predeterminados en kit/defaults/
    PKG->>PKG: copiar los scripts del generador en kit/
    PKG-->>BM: ui_resources_kit/ ensamblado
```

---

## 9. Flujo de datos: mecanismos de actualización en SD

Tres rutas de actualización independientes cubren distintos compromisos entre alcance y profundidad. Todas se aplican automáticamente por el firmware al arrancar — no hace falta ninguna interacción del usuario más allá de colocar el archivo en la tarjeta SD.

```mermaid
flowchart TD
    subgraph U1["Actualización completa de la partición mediante generate_user_resources.py"]
        A1["generate_user_resources.py\nwith --overrides folder"]
        A2["ui_resources.bin"]
        A3["Raíz de la tarjeta SD /"]
        A4["Firmware: ESP3DUpdateService\ncheck build trailer\nflash entire partition then reboot"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["Actualización completa de la partición mediante kit (no se necesita el repositorio)"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["Raíz de la tarjeta SD /"]
        B4["Misma ruta de detección del firmware"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["Parche de ranura única"]
        C1["generate_single_resource.py\nimage or font subcommand"]
        C2["Archivo de parche *.bin o *.fnt"]
        C3["Tarjeta SD /esp3dres/"]
        C4["Firmware: validar ID y tamaño\nescribir la ranura en el sitio\nrenombrar .ok o .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["Actualización solo del tema"]
        D1["esp3dtheme.ini\n(anulación parcial de tokens)"]
        D2["Raíz de la tarjeta SD /"]
        D3["Firmware: combinar tokens\nen las ranuras de la paleta en la partición"]
        D1 --> D2 --> D3
    end
```

### Comparación de las rutas de actualización

| Ruta | Alcance | Requiere repo | Formato binario | Validación |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | Partición completa | Sí | Binario de partición completa | Comprobación del tamaño de la partición; el firmware comprueba el remate de compilación |
| `build_ui_resources_from_manifest.py` | Partición completa | No (solo kit) | Binario de partición completa | Comprobaciones de dimensión + bpp + tamaño; el firmware comprueba el remate de compilación |
| `generate_single_resource.py` | Un solo slot | Solo el manifiesto | Archivo de parche `ESPI`/`ESPF` | Comprobación de ID + slot_size |
| `esp3dtheme.ini` en SD | Solo los slots de paleta | No | Archivo de texto INI | Validación de la clave del token |
| `esp3dsound.ini` en SD | Solo el slot de sonidos | No | Archivo de texto INI | Comprobaciones del nombre del evento y del límite |

La actualización de sonidos (`/esp3dsound.ini`) se describe en [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) y [buzzer.md](buzzer.md).

---

## 10. Algoritmo del diseño de la partición

El algoritmo de diseño es **idéntico** en `generate_resources.py`, `generate_user_resources.py` y `build_ui_resources_from_manifest.py`. Esto garantiza que una compilación de usuario sin anulación produzca una partición idéntica byte a byte a la salida de la compilación del firmware.

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["Imágenes: asignar data_offset = data_pos\navanzar data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"¿Hay fuentes?"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) redondeado hacia abajo a 4 bytes\nLimitar: slot_size >= max(align4(tamaño de cada blob de fuente))"]
    G["Fuentes: asignar data_offset = data_pos\navanzar data_pos += slot_size por fuente"]
    H["Ranuras de idioma: asignar data_offset = data_pos\navanzar data_pos += LANG_SLOT_SIZE por ranura"]
    I["Ranuras de paleta: asignar data_offset = data_pos\navanzar data_pos += palette_slot_size por tema"]

    A --> B --> C --> D --> E
    E -->|Sí| F --> G --> H --> I
    E -->|No| H --> I
```

### Fundamento del diseño

| Elemento | Estrategia de dimensionamiento | Motivo |
|---------|----------------|--------|
| Imágenes | Empaquetado ajustado | El tamaño es determinista a partir de las dimensiones en píxeles + el formato; la anulación siempre coincide |
| Fuentes | Ranuras iguales con relleno que absorben todo el espacio restante | Un blob de fuente personalizado rara vez coincide con el tamaño original en bytes; el margen permite una actualización en SD en el sitio sin reempaquetar |
| Ranuras de idioma | `LANG_SLOT_SIZE` fijo, reservado antes de dividir la fuente | Evita que la división de la ranura de la fuente consuma el espacio necesario para las actualizaciones de idioma |
| Ranuras de paleta | `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` fijo | Los bytes extra permiten que una posterior actualización de `esp3dtheme.ini` en SD añada un nombre para mostrar en el sitio sin reempaquetar |

**Caso degenerado:** si la partición está tan ajustada que `slot_size < max(font_blob_sizes)`, la ranura se limita al mínimo necesario y se muestra una advertencia `TIGHT (no headroom)`. Una actualización de fuente en SD que crezca aunque sea 1 byte requeriría entonces un reempaquetado completo de la partición mediante `generate_user_resources.py` o `build_ui_resources_from_manifest.py`.

---

## 11. Cabeceras C generadas

### `esp3d_ui_offsets.h`

Contiene IDs estables de imágenes/fuentes y X-macros. **Sin offsets ni tamaños sin procesar**: esos viven en el directorio de la partición y se leen en el arranque mediante `esp3d_resources_init()`. Se copian automáticamente desde `build/<variant>/` hasta `main/display/`.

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

Valores de paleta de reserva integrados en el compilado, que se utilizan si la partición está ausente o dañada. Generados a partir del mismo `themes_default.ini` que se usa para construir los blobs de paleta, por lo que ambos nunca pueden divergir.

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

Escrito en `build/<variant>/` y copiado a `main/modules/buzzer/`. Generado a partir del mismo `resources/sounds/sounds_default.ini` que el blob de la partición, por lo que los sonidos de reserva integrados en el compilado y el blob no pueden divergir. Las ranuras se emiten según `sound_defs.EVENT_ORDER`, que debe coincidir con el orden de la enumeración `ESP3DSoundEvent`.

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

IDs djb2 de las tres posiciones de ranura de idioma en el directorio de fuentes de la partición.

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

## 12. Referencia de uso

### Compilación normal del firmware (automática mediante `build_mgr.py`)

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### Personalizar iconos/fuentes mediante una tarjeta SD (se requiere el repositorio)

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

### Personalizar mediante el kit distribuible (no se necesita el repositorio)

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

### Parchear un único icono (sin recompilación completa)

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### Estimar el tamaño de la partición para una nueva placa

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

---

## 13. Dependencias y relaciones

### Dependencias internas (mismo directorio `tools/build_scripts/`)

| Módulo | Usado por | Propósito |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `generate_single_resource.py` | Analiza la salida `.c` de lv_font_conv y la convierte en un objeto de fuente estructurado |
| `font_blob.py` | Igual que arriba | Serializa la fuente analizada en un blob binario `FNT1` independiente de la posición |
| `theme_palettes.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Carga, superpone, serializa y da formato a las paletas de colores de los temas |
| `lang_packs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py` | Carga y serializa los archivos `.lng` de los paquetes de idioma; define `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Carga `sounds_default.ini`, aplica un `esp3dsound.ini` parcial, comprueba los límites y genera el blob de sonidos; define `EVENT_ORDER`, `MAX_NOTES`, `SLOT_EVENTS_MAX`, `SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | Analiza los comentarios `Opts:` en los archivos `.c` para descubrir los nombres de los archivos TTF de origen y agruparlos en el kit |
| `build_mgr.py` | — | Llama a `generate_resources.py` y `package_user_resources_kit.py` como pasos de compilación |

### Dependencias externas

| Herramienta | Origen | Necesaria para |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | Conversión de PNG a BIN de LVGL (todos los generadores) |
| Pillow (Python) | `pip install Pillow` | Validación de las dimensiones PNG en `build_ui_resources_from_manifest.py` y `generate_single_resource.py` |
| `partitions_*.csv` | `boards/<board>/` | Presupuesto de tamaño de partición leído por todos los generadores de particiones |

### Relación con el tiempo de ejecución del firmware

Los encabezados C que genera este módulo son incluidos mediante `#include` por el cargador de recursos de la interfaz de usuario. El binario de la partición lo mapea `esp3d_resources_init()` al arrancar, usando el directorio basado en ID.

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["ui_resources partición flash"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager y pantallas\n(main/display/)"]

    GR -->|"emite"| H1
    GR -->|"emite"| H2
    GR -->|"emite"| H3
    GR -->|"escribe"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"Lectura de la memoria flash SPI en el arranque\nBúsqueda de directorio por ID"| RES
    RES -->|"lv_img_dsc_t, lv_font_t,\ntokens de tema, cadenas de idioma"| UI
```

> **Módulos relacionados:**
> - [Scripts de gestión de compilación](tools_build_scripts_build_management.md) — `build_mgr.py` y `validate_build_scripts.py`, que envuelven este módulo.
> - [Generación de recursos de herramientas](tools_resource_generation.md) — convertidores de fuentes e imágenes (`ttf_to_fnt.py`, `font_c_to_fnt.py`, `image_c_to_bin.py`) incluidos en el kit.
> - [Framework de la interfaz de usuario y pantallas](UI_Framework_and_Screens.md) — `esp3d_resources.cpp`, que lee la partición en tiempo de ejecución.
> - [Board Support Packages](Board_Support_Packages.md) — `build_scripts/common.py` por placa, que invoca este módulo y proporciona `--board-resources`.
