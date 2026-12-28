---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## Introducción

El módulo `tools_build_scripts_utilities` es una colección concreta de tres scripts auxiliares independientes de compilación que abordan aspectos específicos y ortogonales del proceso de publicación del firmware. Se encuentran junto al sistema más amplio de gestión de la compilación (aunque son independientes de él) (véase [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)) y al proceso de recursos de la interfaz de usuario (véase [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

| Script | Propósito |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Genera variantes de `sdkconfig` por transporte para la placa LCD DLC32 MAX a partir de una configuración maestra BT/WiFi |
| `gen_ota_initial.py` | Genera el binario `otadata` de 8 KB que indica al bootloader de ESP-IDF arrancar `ota_0` en el primer arranque |
| `png_to_lvgl_c.py` | Convierte archivos de iconos PNG en archivos de imagen C de LVGL v9 (`.c`) para los conjuntos de iconos **compilados estáticamente** |

Los tres scripts son Python 3 puro, no requieren un entorno de compilación del firmware y se pueden ejecutar directamente desde la línea de comandos o bien desde procesos de CI y desde envoltorios `build_scripts/` a nivel de placa (véase [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Build_and_Development_Tools["Herramientas de compilación y desarrollo"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py, size_report.py, …)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py, resources_config.py, …)"]
        UTIL["tools_build_scripts_utilities<br/><b>← este módulo</b>"]
    end

    subgraph UTIL_scripts["Scripts de utilidad"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|lee/escribe| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|escribe| OTABIN["ota_data_initial_*.bin"]
    PNG -->|lee| RESCFG["resources_config.py<br/>(lista IMAGES)"]
    PNG -->|llama a| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|produce| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|compartido con| UIR

    OTABIN -->|utilizado por| FLASH["Despliegue por grabación / OTA"]
    SDKCFG -->|utilizado por| BM
    C_FILES -->|compilado en| FW["Binario del firmware"]
```

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS (conjunto de constantes)"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS (conjunto de constantes)"]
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

## Referencia de scripts

### 1. `gen_dlc32_split_sdkconfig.py`

**Ubicación:** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### Propósito

La placa LCD DLC32 MAX admite tres modos de transporte de radio distintos: Bluetooth serie clásico, BT BLE y serie/WiFi simple. Cada modo requiere un `sdkconfig` de ESP-IDF diferente, ya que las opciones de la pila del controlador Bluetooth son mutuamente excluyentes y conllevan un coste significativo de RAM. Mantener tres archivos `sdkconfig` separados editados a mano provocaría divergencias; este script deriva de forma programática las variantes `bt_serial`, `bt_ble` y `serial` a partir de un único archivo fuente autoritativo.

#### Entradas y salidas

| Archivo fuente | Argumento de modo | Archivo de salida |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

Todas las rutas son relativas a `boards/dlc32_max_lcd/`.

#### Modos de transformación

```mermaid
flowchart TD
    SRC["sdkconfig de origen<br/>(analizar en líneas + diccionario de claves)"]
    SRC --> MODE{¿modo?}
    MODE -->|bt_serial| BS["Desactivar las claves BLE<br/>Establecer controlador: solo BR/EDR<br/>Eliminar las líneas BLE_ONLY_KEYS"]
    MODE -->|bt_ble| BB["Desactivar las claves de BT clásico<br/>Establecer controlador: solo BLE<br/>Eliminar las líneas CLASSIC_ONLY_KEYS"]
    MODE -->|serial| SER["Desactivar BT por completo<br/>Desactivar WiFi<br/>Desactivar la pila de coexistencia"]
    BS --> OUT["Escribir el sdkconfig de salida"]
    BB --> OUT
    SER --> OUT
```

#### Funciones principales

**`parse(path: Path) → (lines, keys)`**
Lee el archivo sdkconfig y lo convierte en una lista de líneas sin procesar y en un diccionario que asocia cada clave `CONFIG_*` con su tupla `(state, value, line_index)`. Reconoce tanto la forma `KEY=value` como la forma `# CONFIG_KEY is not set`.

**`transform(source, mode, out)`**
Punto de entrada de nivel superior. Llama a `parse`, aplica las mutaciones específicas de cada modo mediante `set_or_unset` y `remove_keys` y, a continuación, escribe el resultado en `out`.

**`set_or_unset(lines, keys, key, enable)`**
Modifica una única línea en el propio lugar: la establece como `KEY=y` cuando `enable=True`, o como `# KEY is not set` cuando es `False`. No hace nada si la clave está ausente, lo que resulta seguro para opciones de configuración que pueden no existir en versiones más antiguas de IDF.

**`remove_keys(lines, keys, key_set)`**
Devuelve una lista de líneas filtrada con las líneas correspondientes a los miembros de `key_set` eliminadas. Se utiliza para quitar claves que carecen por completo de sentido para el modo de controlador seleccionado (por ejemplo, `CONFIG_BT_GATTS_ENABLE` cuando Classic BT está desactivado).

#### Conjuntos de claves constantes

| Constante | Contenido |
|---|---|
| `BLE_ONLY_KEYS` | Unas 50 claves `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*` que solo se aplican cuando BLE está activo |
| `CLASSIC_ONLY_KEYS` | Unas 40 claves `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*` que solo se aplican cuando Classic BT está activo |

#### Invocación directa

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

Al ejecutar el script directamente se llevan a cabo las tres transformaciones canónicas que se muestran en la tabla anterior (el bloque `if __name__ == "__main__"` al final del archivo).

---

### 2. `gen_ota_initial.py`

**Ubicación:** `tools/build_scripts/gen_ota_initial.py`

#### Propósito

Cuando una placa no tiene partición de fábrica (el caso habitual en las tablas de particiones de este proyecto), el bootloader de ESP-IDF debe encontrar un sector `otadata` válido para saber qué slot de aplicación debe arrancar. Este script sintetiza un binario `otadata` de 8 KB mínimo y correcto que apunta a `ota_0` (`app0`). Sin este archivo, el bootloader pasa a un estado indefinido.

#### Formato del binario de datos OTA

La región `otadata` de ESP-IDF son dos sectores de 4 KB, cada uno contiene una `esp_ota_select_entry_t` (32 bytes, little-endian):

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

Solo el sector 1 (desplazamiento 0) recibe una entrada válida (`seq=1`); el sector 2 se deja como `0xFF`.

#### Flujo de datos

```mermaid
sequenceDiagram
    participant CLI as Línea de comandos
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as Sistema de archivos

    CLI->>main: --output path [--template path]
    alt se ha indicado una plantilla y existe
        main->>fs: shutil.copyfile(template, output)
    else generar nuevo
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: suma de comprobación uint32
        entry-->>gen: bytes de entrada de 32 bytes
        gen->>gen: Construir el sector1 de 4096 bytes (entrada en el desplazamiento 0)
        gen->>gen: Construir el sector2 de 4096 bytes (todo 0xFF)
        gen->>fs: Escribir sector1 + sector2 (8192 bytes)
    end
```

#### Funciones principales

**`crc32(data: bytes) → int`**
Implementa el CRC32 estándar de Ethernet (polinomio `0xEDB88320`) que utiliza la comprobación de integridad OTA de ESP-IDF. Python puro; sin dependencias externas.

**`make_ota_entry(seq: int) → bytes`**
Construye la estructura `esp_ota_select_entry_t` de 32 bytes. Establece `ota_state` en `0xFFFFFFFF` (`OTA_IMG_VALID`) y añade el CRC de los primeros 28 bytes.

**`generate_ota_initial(output_path: str)`**
Ensambla los dos sectores de 4 KB y escribe el binario resultante de 8192 bytes. Crea automáticamente los directorios padre que falten.

**`main()`**
Punto de entrada de la CLI. Acepta `--output`/`-o` (obligatorio) y una ruta opcional `--template`/`-t`. La ruta de plantilla resulta útil cuando un fabricante de la placa proporciona una imagen `otadata` prevalidada que debe utilizarse tal cual en lugar de una generada.

#### Uso

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### Lógica de selección de slot

| Valor de `seq` | Slot de arranque |
|---|---|
| Impar (1, 3, …) | `ota_0` / `app0` |
| Par (2, 4, …) | `ota_1` / `app1` |

Configurar `seq=1` arranca siempre `ota_0`, que es el valor predeterminado esperado tras una grabación de fábrica.

---

### 3. `png_to_lvgl_c.py`

**Ubicación:** `tools/build_scripts/png_to_lvgl_c.py`

#### Propósito

El firmware integra dos conjuntos distintos de imágenes de iconos:

- **Iconos estáticos (compilados)** — conjuntos pequeños de iconos integrados directamente en la imagen del firmware, almacenados bajo `main/display/cnc/<fw>/<resolution>/images/` y `main/display/<resolution>/images/`. Se referencian desde los archivos fuente C++ como `extern const lv_image_dsc_t icon_name;`.
- **Recursos dinámicos (partición)** — conjuntos grandes gestionados por el flujo de la partición `ui_resources` (`generate_resources.py` / `resources_config.py`).

Este script gestiona **solo** los conjuntos de iconos estáticos. Es un envoltorio ligero alrededor de la herramienta oficial de LVGL `components/lvgl/scripts/LVGLImage.py`, al que añade conversión por lotes consciente de la resolución y un redimensionado opcional basado en PIL.

> ⚠️ No utilice este script para añadir iconos a la partición `ui_resources`. Para ello, utilice `generate_resources.py` / `resources_config.py` (consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

#### Modos admitidos

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>(archivo único)"]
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
    CONV --> RESIZE["resize_png() - Pillow<br/>(solo si --scale != 1.0)"]
    CONV --> LVGL["LVGLImage.py<br/>(subprocess)"]
```

#### Estructura de directorios generada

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

#### Funciones principales

**`convert_one(png_path, out_dir, cf, scale) → Path`**
Paso de conversión principal. Opcionalmente redimensiona el PNG en un directorio temporal (mediante `resize_png`) y después llama a `LVGLImage.py` en un subproceso con `--ofmt C --cf <cf>`. Devuelve la ruta del archivo `.c` producido. Termina con un error si no se encuentra el script de LVGL o si la conversión falla.

**`resize_png(src, dst, scale)`**
Abre el PNG de origen como RGBA, lo escala según `scale` usando `Image.LANCZOS` y escribe el resultado en `dst`. Requiere `Pillow`.

**`load_image_configs() → list[ImageConfig]`**
Importa `resources_config.IMAGES` desde el archivo hermano `resources_config.py`. Devuelve la lista de configuración de imágenes compartida con el pipeline `ui_resources`. Se utiliza únicamente para resolver la ruta del PNG de origen — no escribe en la partición.

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
Asocia el stem de un archivo `.c` (por ejemplo, `alarm_off_b`) con su PNG original en `resources/<from_resolution>/` comparándolo con el `output_name` o el stem de `source_file` en `image_configs`. No distingue mayúsculas de minúsculas. Devuelve `None` (con un aviso) si no encuentra ninguna coincidencia.

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
Recorre todos los archivos `*.c` de los directorios de imágenes de CNC para la resolución de origen, resuelve sus PNG de origen y los vuelve a generar para la resolución de destino. Se omite el stem `logo` (es una imagen de inicio de tamaño fijo que se trata por separado).

**`batch_shared_images(from_resolution, to_resolution, scale)`**
Igual que `batch_cnc_images`, pero opera sobre el árbol `main/display/<resolution>/images/` de nivel raíz, incluidas las subcarpetas `conditionals/<group>/` (búsqueda recursiva).

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
Función auxiliar interna. Enumera los archivos `.c` en `src_dir` (de forma recursiva si `recursive=True`), resuelve el PNG de origen de cada uno y llama a `convert_one`. Conserva la estructura de subcarpetas relativa a `src_dir`.

#### Referencia de la CLI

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

#### Dependencias

| Dependencia | Requerida para | Notas |
|---|---|---|
| `Pillow` (PIL) | `--scale != 1.0` | No es necesaria para la conversión simple al tamaño nativo |
| `components/lvgl/scripts/LVGLImage.py` | Todas las conversiones | Debe estar presente en el repositorio clonado |
| `resources_config.py` | Modos por lotes | Solo lectura; comparte la lista `IMAGES` con el pipeline de recursos de la interfaz |

---

## Mapa de dependencias de módulos

```mermaid
graph TD
    UTIL["tools_build_scripts_utilities"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "lecturas/escrituras" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["Paquetes_Soporte_de_Placas<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["tools_build_scripts_build_management"]

    OTA -- "escrituras" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "importaciones" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "subprocess" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "genera" --> C_ICONS["main/display/**/*.c<br/>(Marco_de_Interfaz_de_Usuario_y_Pantallas)"]
```

---

## Flujos de procesos

### Flujo de división de la configuración de DLC32

```mermaid
sequenceDiagram
    participant DEV as Desarrollador / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[], keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: Desactivar BLE, establecer solo BR/EDR,<br/>eliminar BLE_ONLY_KEYS
    SCRIPT->>FS: escribir sdkconfig.8mb.bt_serial

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: Desactivar BT Classic, establecer solo BLE,<br/>eliminar CLASSIC_ONLY_KEYS
    SCRIPT->>FS: escribir sdkconfig.8mb.bt_ble

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[], keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: Desactivar BT + WiFi,<br/>desactivar la pila de coexistencia
    SCRIPT->>FS: escribir sdkconfig.8mb.serial
```

### Flujo de generación del binario OTA

```mermaid
flowchart TD
    START([gen_ota_initial.py --output path]) --> HAS_TPL{¿Se ha proporcionado<br/>--template?}
    HAS_TPL -->|sí, el archivo existe| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|no / falta el archivo| GEN["generate_ota_initial(output)"]
    GEN --> S1["Asignar el sector1 de 4096 bytes (0xFF)"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["empaquetar la entrada en sector1[0:32]"]
    PACK --> S2["Asignar el sector2 de 4096 bytes (0xFF)"]
    S2 --> WRITE["escribir sector1 + sector2 en 8192 bytes"]
    WRITE --> DONE([Salida: ota_data_initial_*.bin])
    COPY --> DONE
```

### Flujo de conversión por lotes de PNG a LVGL

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["Enumerar *.c en<br/>main/display/cnc/from_res/..."]
    ENUM --> NEXT{Siguiente archivo .c}
    NEXT -->|stem in skip_stems| SKIP[Omitir]
    SKIP --> NEXT
    NEXT -->|no se omite| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|no encontrado| WARN[Registrar advertencia, omitir]
    WARN --> NEXT
    FIND -->|encontrado| MAYBE_RESIZE{scale != 1.0?}
    MAYBE_RESIZE -->|sí| RESIZE["resize_png() mediante Pillow<br/>en el directorio temporal"]
    MAYBE_RESIZE -->|no| PASS[Usar el PNG original]
    RESIZE --> CONV
    PASS --> CONV["subprocess: LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE["archivo .c escrito en<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|hecho| END([Todos los iconos convertidos])
```

---

## Integración con el pipeline de compilación

Estas utilidades se invocan en puntos concretos e infrecuentes del ciclo de vida general de compilación:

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

`gen_dlc32_split_sdkconfig.py` y `png_to_lvgl_c.py` se **ejecutan con poca frecuencia** (solo cuando cambian sus fuentes autoritativas). `gen_ota_initial.py` se ejecuta **por cada variante de compilación** como parte del ensamblado del paquete de grabación, controlado por `build_mgr.py` (consulte [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)).

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | Orquesta las compilaciones multivariante; consume el binario OTA de `gen_ota_initial.py` y los sdkconfigs de `gen_dlc32_split_sdkconfig.py` |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | Gestiona el pipeline de la partición `ui_resources`; comparte `resources_config.IMAGES`, que lee `png_to_lvgl_c.py` |
| [Board_Support_Packages.md](Board_Support_Packages.md) | Los envoltorios de `build_scripts/` de cada placa activan la cadena de compilación que depende de estas salidas de utilidad |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | Placa DLC32 MAX LCD: la única placa que utiliza `gen_dlc32_split_sdkconfig.py` |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | Consume los archivos `.c` de iconos estáticos producidos por `png_to_lvgl_c.py` |
