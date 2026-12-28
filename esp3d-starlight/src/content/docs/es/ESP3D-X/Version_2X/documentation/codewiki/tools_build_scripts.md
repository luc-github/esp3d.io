---
title: "Herramientas — Scripts de compilación"
---

# Herramientas — Scripts de compilación

## Introducción

El módulo `tools/build_scripts/` es la cadena de herramientas central en Python para compilar, validar, calcular el tamaño y empaquetar el firmware del mando CNC Pibot. Coordina compilaciones ESP-IDF multiplaca y multivariante; garantiza la coherencia de la configuración de CMake; mide y notifica los tamaños de los binarios; y controla todo el pipeline de generación de recursos de la UI que produce la partición flash `ui_resources` que LVGL consume en tiempo de ejecución.

El módulo está diseñado para que lo ejecuten los desarrolladores en la máquina anfitriona — nunca en el ESP32 de destino. Todos los scripts son de Python 3 y funcionan mediante llamadas a subprocess a `idf.py` (ESP-IDF 5.x) y a las herramientas de LVGL.

---

## Descripción general de la arquitectura

El módulo se divide en tres capas funcionales que colaboran a través de interfaces de archivos y de datos bien definidas:

```mermaid
graph TD
    subgraph Build_Management["Capa de gestión de compilación"]
        BM[build_mgr.py\nOrquestador de compilación]
        VBS[validate_build_scripts.py\nValidador de opciones de CMake]
        SR[size_report.py\nMétricas por variante]
        ASS[aggregate_size_summary.py\nResumen entre variantes]
    end

    subgraph UI_Resources["Canalización de recursos de la UI"]
        RC[resources_config.py\nRegistro de imágenes y fuentes]
        GR[generate_resources.py\nGenerador de recursos de compilación del firmware]
        GUR[generate_user_resources.py\nGenerador de anulación de la tarjeta SD]
        GSR[generate_single_resource.py\nArchivo de parche de un solo recurso]
        BUM[build_ui_resources_from_manifest.py\nGenerador independiente basado en manifiesto]
        PUK[package_user_resources_kit.py\nEnsamblador de kit distribuible]
    end

    subgraph Utilities["Scripts de utilidad"]
        GDS[gen_dlc32_split_sdkconfig.py\nsdkconfig splitter]
        GOI[gen_ota_initial.py\nOTA data generator]
        PLV[png_to_lvgl_c.py\nPNG to LVGL .c converter]
    end

    BM -->|comprobación previa| VBS
    BM -->|build_one.py por placa| BoardScripts[build_scripts de la placa/]
    BM -->|después de compilar| SR
    SR -->|métricas| ASS
    BM -->|disparadores| GR
    GR -->|lee| RC
    GR -->|genera| Manifest[ui_resources_manifest_*.json]
    GR -->|produce| BIN[ui_resources_*.bin]
    GR -->|produce| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|consumido por| BUM
    Manifest -->|consumido por| GSR
    Manifest -->|consumido por| PUK
    GUR -->|lee| RC
    GUR -->|lee| UserOverrides[Archivos de anulación del usuario]
    GUR -->|produce| SDBin[ui_resources.bin\nSD card root]
    PUK -->|bundles| Kit[ui_resources_kit/\ndefaults/ + scripts + README]
    PLV -->|wraps| LVGL[LVGLImage.py]
    GR -->|wraps| LVGL
```

### Flujos de datos clave

```mermaid
flowchart LR
    VPY[variants.py\nper board] -->|descubrir| BM[build_mgr.py]
    BM -->|build_one.py variante| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + map| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|agregados| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\nflash]
    GR --> MAN[manifiesto JSON]
    GR --> HDR[C headers\nfirmware source]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\nzip for end user]
```

---

## Submódulos

### 1. Gestión de la compilación

Scripts principales de orquestación de la compilación y de aplicación de la calidad.

| Script | Función |
|---|---|
| `build_mgr.py` | Punto de entrada de nivel superior. Descubre todos los pares placa/variante a partir de `boards/*/build_scripts/variants.py`, ofrece los modos interactivo y CLI, delega las compilaciones en el `build_one.py` de cada placa y recopila métricas de tamaño. |
| `validate_build_scripts.py` | Se ejecuta automáticamente antes de cada compilación. Comprueba de forma cruzada que todas las opciones de CMake usadas en los scripts de compilación de las placas existen en `CMakeLists.txt` y que `ROOT_CMAKE_OPTIONS` lista todas las opciones declaradas allí. |
| `size_report.py` | Llama a `idf.py size --format json` después de cada compilación correcta, analiza el JSON (con una alternativa en texto sin formato) y escribe un `size_report.txt` legible por personas, por variante, en `installer/`. |
| `aggregate_size_summary.py` | Recorre todos los archivos `installer/<variant>/size_report.txt` después de una ejecución completa y produce una tabla alineada, `installer/size_summary.txt`, que compara DRAM/IRAM/Flash en todas las variantes. |

→ Consulte **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)** para obtener todos los detalles.

---

### 2. Pipeline de recursos de la interfaz de usuario

Scripts que compilan, personalizan y distribuyen la partición flash `ui_resources`. Esta partición almacena imágenes en formato LVGL, blobs de fuentes serializados, datos de paleta de temas y paquetes de idiomas, que se cargan en tiempo de ejecución desde la memoria flash sin que LVGL necesite incluirlos como matrices C.

| Script | Función |
|---|---|
| `resources_config.py` | Única fuente de verdad: declara cada entrada `ImageConfig` y `FontConfig` con su archivo de origen, su formato de color LVGL y su filtro de grupo de variantes (`shared`, `cnc`, `fluidnc`, `wifi`, `bt`, …). |
| `generate_resources.py` | El generador de tiempo de compilación del firmware. Convierte PNG mediante `LVGLImage.py`, serializa archivos `.c` de fuentes en blobs, ensambla la partición binaria con cabecera ESP3 + directorio + datos y genera tres cabeceras C. También produce un manifiesto JSON para las herramientas posteriores. |
| `generate_user_resources.py` | Generador de actualizaciones de tarjeta SD para el usuario. Vuelve a compilar un `ui_resources.bin` completo con PNG/fuentes personalizados a partir de una carpeta `--overrides` aplicada sobre los valores predeterminados del repositorio. La salida siempre se llama `ui_resources.bin` para que el servicio de actualización del firmware la reconozca. |
| `generate_single_resource.py` | Produce un archivo de parche de tarjeta SD con un solo recurso (`.bin` para imágenes, `.fnt` para fuentes). La ruta de actualización `/esp3dres/` del firmware lo valida, lo escribe en el sitio y renombra el archivo a `.ok` o `.bad`. |
| `build_ui_resources_from_manifest.py` | Generador independiente del repositorio. Solo necesita un manifiesto JSON + una carpeta de valores predeterminados (+ una carpeta opcional de sustituciones); no hace falta `resources_config.py`. Está pensado para usuarios finales que han recibido un kit. |
| `package_user_resources_kit.py` | Ensambla un kit distribuible y autónomo: el manifiesto, copias planas de todos los recursos predeterminados, scripts de generación independientes, convertidores y un README copiado de `docs/user documentation/`. |

→ Consulte **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)** para obtener todos los detalles.

---

### 3. Scripts de utilidad

Utilidades auxiliares independientes que resuelven tareas de compilación puntuales y específicas.

| Script | Función |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Transforma las configuraciones base compartidas `sdkconfig.8mb.bt` / `.wifi` de la LCD DLC32 MAX en tres variantes específicas de transporte (`bt_serial`, `bt_ble`, `serial`) activando o desactivando subpilas de Bluetooth y Wi-Fi mediante manipulación de claves basada en expresiones regulares. |
| `gen_ota_initial.py` | Genera el `ota_data_initial.bin` de 8 KB que indica al bootloader de ESP-IDF arrancar la partición `ota_0` (app0) en el primer arranque, con un CRC32 válido en `esp_ota_select_entry_t`. |
| `png_to_lvgl_c.py` | Convierte uno o varios PNG en fuentes de imagen `.c` de LVGL v9 (no la ruta de la partición `ui_resources`: el conjunto de iconos compilado estáticamente en `main/display/cnc/<fw>/<resolution>/images/`). Admite la regeneración por lotes para una nueva resolución de pantalla, con escalado opcional. |

→ Consulte **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)** para obtener todos los detalles.

---

## Formato binario de la partición

Todos los generadores de recursos (`generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`) producen un binario con el mismo diseño, de modo que `esp3d_resources_init()` del firmware acepta cualquiera de ellos:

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

Los recursos se resuelven en tiempo de ejecución **mediante un ID djb2 de 16 bits** (calculado a partir del nombre del recurso), no por desplazamiento de bytes, lo que hace que el diseño sea seguro ante actualizaciones incluso cuando los archivos cambian de tamaño.

---

## Flujo de trabajo de compilación

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py (por placa)
    participant IDF as idf.py (ESP-IDF)
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: ejecutar la validación
    VBS-->>BM: aprobado / fallido
    loop Para cada placa/variante
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build (cmake + ninja)
        IDF-->>BO: artefactos del firmware
        BO->>GR: generate_resources.py (mediante postbuild)
        GR-->>BO: ui_resources_*.bin + cabeceras
        BO-->>BM: código de retorno
        BM->>SR: idf.py size --format json
        SR-->>BM: diccionario de métricas
        BM->>BM: escribir installer/variant/size_report.txt
    end
    BM->>ASS: agrupar todos los informes
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: tabla de resumen + código de salida
```

---

## Relación con otros módulos

- **Paquetes de soporte de placa**: Cada placa bajo `boards/*/build_scripts/` proporciona `variants.py`, `common.py` y `build_one.py`, que `build_mgr.py` consume y orquesta. Consulte la documentación específica de cada placa para ver las definiciones de variante de cada una.
- **Framework de la interfaz de usuario y pantallas**: Las cabeceras C generadas por `generate_resources.py` (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`) se compilan directamente en el firmware y las consume `main/display/esp3d_resources.cpp`. Consulte el módulo [Framework de la interfaz de usuario y pantallas](UI_Framework_and_Screens.md) para ver cómo se cargan esos recursos en tiempo de ejecución.
- **Almacenamiento y configuración**: El binario de la partición `ui_resources` se graba en la memoria flash mediante `ESP3DUpdateService` (consulte `main/modules/update/esp3d_update_service.cpp`) cuando se inicia una actualización desde una tarjeta SD. Consulte el módulo [Almacenamiento y configuración](Storage_and_Configuration.md) para conocer el servicio de actualización.
- **[Herramientas — UI Studio](tools_ui_studio.md)**: UI Studio utiliza el mismo `resources_config.py` y la misma canalización de recursos para la vista previa en vivo y la exportación.

---

## Invocaciones habituales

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


## Documentos de diseño (repositorio)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
