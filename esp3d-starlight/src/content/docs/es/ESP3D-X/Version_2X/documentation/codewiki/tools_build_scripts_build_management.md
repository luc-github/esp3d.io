---
title: "Gestión de la compilación — Scripts de compilación"
---

# Gestión de la compilación — Scripts de compilación

## Introducción

El módulo `tools_build_scripts_build_management` es la capa central de orquestación para compilar, limpiar, validar y generar informes de todas las variantes de firmware específicas de cada placa del proyecto Pibot CNC Pendant. Ofrece tanto una interfaz de línea de comandos como una interfaz de terminal interactiva para gestionar compilaciones de firmware ESP-IDF multiplaca y multivariante, aplicar la coherencia de las opciones de CMake en todos los scripts de compilación de placas y recopilar informes de memoria y de tamaño de flash posteriores a la compilación.

Este módulo forma parte del conjunto de herramientas más amplio [`tools_build_scripts`](tools_build_scripts.md). Para la generación de recursos de la interfaz, consulte [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md). Para otras utilidades de compilación, consulte [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md).

---

## Arquitectura

El módulo está compuesto por cuatro scripts de Python que trabajan juntos como un canal de procesamiento:

```mermaid
graph TD
    A["build_mgr.py\nOrquestador"] -->|"Valida antes de cualquier compilación"| B["validate_build_scripts.py\nGuardián de opción de CMake"]
    A -->|"Despacha por variante"| C["boards/&lt;board&gt;/build_scripts/build_one.py\nConstructor por placa"]
    A -->|"Análisis posterior a la compilación"| D["size_report.py\nAuxiliar de métricas de tamaño"]
    A -->|"Tras completarse todas las compilaciones"| E["aggregate_size_summary.py\nAgregador de resúmenes"]
    D -->|"Escribe"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"Lee y combina"| F
    E -->|"Escrituras"| G["installer/size_summary.txt"]
```

### Roles de los componentes

| Script | Rol |
|---|---|
| `build_mgr.py` | Orquestador de nivel superior: modo CLI e interactivo, detección de variantes, envío de compilaciones, generación del resumen |
| `validate_build_scripts.py` | Guardia previo a la compilación: verifica que `ROOT_CMAKE_OPTIONS` en el `variants.py` de cada placa sea coherente con el `CMakeLists.txt` raíz |
| `size_report.py` | Auxiliar posterior a la compilación: ejecuta `idf.py size`, analiza los resultados (JSON con alternativa de texto) y escribe informes por variante |
| `aggregate_size_summary.py` | Agregador independiente: vuelve a leer todos los archivos `size_report.txt` desde el disco y escribe un `size_summary.txt` unificado |

---

## Detección de variantes

Las variantes de placa **no están codificadas de forma rígida** en `build_mgr.py`. El gestor las descubre dinámicamente escaneando el directorio `boards/` para localizar el `build_scripts/variants.py` de cada placa. Esto mantiene el orquestador desacoplado de los detalles específicos de cada placa.

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["Listar el directorio boards/"]
    ListBoards --> ForEachBoard["Para cada directorio de placa"]
    ForEachBoard --> CheckFiles{"¿Existen variants.py y\nbuild_one.py?"}
    CheckFiles -->|No| Skip["Omitir placa"]
    Skip --> ForEachBoard
    CheckFiles -->|Sí| LoadMod["Cargar el módulo variants.py"]
    LoadMod --> MergeVars["Combinar los diccionarios FACTORY_VARIANTS + VARIANTS\n(las entradas de fábrica primero)"]
    MergeVars --> RegisterTargets["Registrar la clave 'board/variant'\nen el diccionario targets"]
    RegisterTargets --> AliasCheck{"¿El alias corto ya está\nen aliases?"}
    AliasCheck -->|No| AddAlias["Añadir el alias corto → entrada"]
    AliasCheck -->|Sí| MarkAmbiguous["Marcar alias → None\n(ambiguo)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["Devolver (destinos, alias)"])
```

Cada destino detectado se almacena bajo dos claves:

- **Clave completa**: `"board_name/variant_name"` — siempre inequívoca, utilizable directamente en la CLI.
- **Clave de alias**: `"variant_name"` — un alias de forma corta. Se establece en `None` (ambiguo) si el mismo nombre de variante aparece en varias placas; en ese caso, el usuario debe usar la forma completa `board/variant`.

Los archivos `variants.py` de cada placa definen dos diccionarios que se consumen durante la detección:

| Diccionario | Propósito |
|---|---|
| `FACTORY_VARIANTS` | Variantes de firmware de fábrica (bootloader, particiones, imagen inicial OTA) |
| `VARIANTS` | Variantes de firmware de aplicación normal |

Consulte la documentación de [Paquetes de soporte de placa](Board_Support_Packages.md) para conocer la estructura de los archivos `variants.py`, `common.py` y `build_one.py` de cada placa.

---

## Pipeline de compilación

### Flujo de orquestación completo

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py (por placa)
    participant idf as idf.py (ESP-IDF)
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: Analizar ROOT_CMAKE_OPTIONS en todos los archivos variants.py
    validate->>validate: Analizar las declaraciones OPTION() de CMakeLists.txt
    validate-->>build_mgr: OK (return 0) o exit(1) en caso de discrepancia

    build_mgr->>build_mgr: collect_variants() y después resolver los destinos seleccionados
    build_mgr->>build_mgr: Orden: FACTORY_VARIANTS primero y a continuación por nombre de placa/variante

    loop Para cada variante seleccionada
        build_mgr->>build_one: subprocess python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build (configurar CMake + compilar + enlazar)
        idf-->>build_one: Artefactos ELF y binarios
        build_one-->>build_mgr: returncode 0 = éxito

        alt Compilación correcta
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: Métricas JSON (o alternativa en texto)
            size_report-->>build_mgr: Dict[str, Optional[int]] metrics
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: installer/variant/size_report.txt escrito
            Note over build_mgr: Solo para variantes normales: volver a invocar copy_factory_artifacts()<br/>para restaurar los archivos sobrescritos por la nueva ejecución de cmake de idf.py size
        else Error de compilación
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: Escribe el marcador FAILED para que el agregador detecte el error
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: Recorre installer/ y analiza todos los archivos size_report.txt
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: Ruta de installer/size_summary.txt

    build_mgr-->>User: Tabla de resumen de la compilación y código de salida del proceso
```

### Orden de clasificación de variantes

`run_all()` ordena los destinos seleccionados de modo que **las variantes de fábrica se compilan siempre antes que las variantes normales**. Esto garantiza que los artefactos de bootloader, tabla de particiones e imagen inicial OTA existan antes de que ningún instalador normal intente incluirlos.

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## Validación de opciones de CMake

Antes de cualquier compilación o comprobación, `build_mgr.py` ejecuta sin condiciones `validate_build_scripts.py` (se omite solo con `--list`). Esto evita tiempo de compilación desperdiciado cuando un script de compilación hace referencia a una opción de CMake que no existe en `CMakeLists.txt`, lo que produciría de forma silenciosa un firmware mal configurado.

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nParse ROOT_CMAKE_OPTIONS = [...]\nfrom every boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nParse OPTION(NAME ...) lines\nfrom root CMakeLists.txt"]
    C --> D{"¿ROOT_CMAKE_OPTIONS coincide con CMakeLists.txt?"}
    D -->|"Missing options\nin CMake but not in list"| E["Informe: Faltan en ROOT_CMAKE_OPTIONS"]
    D -->|"Stale options\nin list but not in CMake"| F["Informe: Entradas obsoletas"]
    E --> Z["return 1 → build_mgr sale antes de cualquier compilación"]
    F --> Z
    D -->|"Los conjuntos coinciden"| G["collect_build_script_paths()\nAll *.py in boards/*/build_scripts/\nexcluding common.py"]
    G --> H["extract_used_options(path)\nRegex: -DOPTION= patterns\nin each build script"]
    H --> I{"Todas las opciones -D\nen ROOT_CMAKE_OPTIONS?"}
    I -->|"Opciones no válidas encontradas"| J["Informe de las opciones de CMake no admitidas\npor archivo de script"]
    J --> Z
    I -->|"Todas válidas"| K["Imprimir: OK - coherente"]
    K --> Return(["return 0"])
```

**Exclusiones de la validación**: `PROD_BUILD` queda excluido de la comprobación. Lo gestiona directamente el propio `build_mgr.py` (se inyecta en el momento del envío, no mediante `ROOT_CMAKE_OPTIONS` de la placa).

### Qué se valida

| Comprobación | Origen A | Origen B | Condición de error |
|---|---|---|---|
| Integridad de las opciones | Nombres `OPTION(...)` de `CMakeLists.txt` | Listas `ROOT_CMAKE_OPTIONS` en todos los `variants.py` | Opción en CMake pero ausente en cualquier lista de placa |
| Opciones obsoletas | `ROOT_CMAKE_OPTIONS` en `variants.py` | Nombres `OPTION(...)` de `CMakeLists.txt` | Opción en la lista de la placa pero eliminada de CMake |
| Correctitud de los scripts | `-D<OPTION>=` usado en cualquier script de compilación `*.py` | Conjunto unión de `ROOT_CMAKE_OPTIONS` | El script usa una opción no declarada en CMake |

---

## Informe de tamaño

Tras cada compilación correcta, `build_mgr.py` recopila métricas de uso de memoria y flash mediante `size_report.py` y escribe un informe legible.

### Flujo de recopilación de métricas

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["Read IDF_TARGET from\nCMakeCache.txt in build_dir"]
    B --> C["Set IDF_TARGET in subprocess env\nOverrides any stale shell variable"]
    C --> D["Run: idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON output\nsuccessfully written?"}
    E -->|Sí| F["_extract_from_json(data)\nParse flat JSON dict"]
    E -->|"No / returncode != 0"| G["Fallback: idf.py -B build_dir size\nplain text output"]
    G --> H["_parse_text_size_output(stdout)\nRegex on ASCII or Unicode table"]
    F --> I["Dict: dram_used, dram_total, dram_free\niram_used, iram_total, iram_free\nflash_code, flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\nWrites installer/variant/size_report.txt"]
```

### Gestión de la arquitectura del chip

El informador de tamaño gestiona de forma transparente dos arquitecturas de RAM de ESP32:

| Arquitectura | Chips representativos | Clave JSON | Asignada a |
|---|---|---|---|
| DRAM + IRAM separadas | ESP32 | `dram_total`, `iram_total` | `dram_*` e `iram_*` por separado |
| DIRAM combinada | ESP32-S3, ESP32-C3 | `diram_total` | Asignada a `dram_*` (el presupuesto restringido del heap) |

### Aislamiento de IDF_TARGET

`run_idf_size_json()` lee el chip de destino directamente de `CMakeCache.txt` y lo inyecta como `IDF_TARGET` en el entorno del subproceso. Esto evita la contaminación cruzada al compilar varias placas (que pueden tener como destino chips distintos) en una sola sesión sin limpiar las variables del shell entre placas.

### Formato del informe por variante

Escrito en `installer/<variant>/size_report.txt`:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

Cuando una compilación falla, en su lugar se escribe un marcador `FAILED` para que el agregador pueda detectarlo:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### Resumen agregado

`aggregate_size_summary.py` funciona completamente a partir de los archivos `size_report.txt` almacenados en disco. Puede ejecutarse de forma independiente tras una compilación por lotes parcial o interrumpida para regenerar `installer/size_summary.txt` sin volver a compilar.

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Walk installer/ directory\nfor all size_report.txt files"]
    B --> C["parse_size_report(path)\nExtract label + DRAM/IRAM/Flash metrics\nvia regex on report text"]
    C --> D{"Report contains\n'FAILED'?"}
    D -->|Sí| E["Store (label, None)\nFAILED row in table"]
    D -->|No| F["Store (label, metrics dict)\nData row in table"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Sort: successful variants first,\nfailed last; both alphabetical"]
    H --> I["Format padded table:\nVariant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data"]
    I --> J["Escribir installer/size_summary.txt"]
    J --> K(["Devolver ruta del resumen"])
```

Ejemplo de salida agregada:

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## Modo interactivo

Cuando se invoca sin argumentos de CLI, `build_mgr.py` muestra una solicitud interactiva numerada. Las opciones de la sesión anterior se restauran como valores predeterminados (indicadas con `<-- last` junto a la opción y con un índice predeterminado entre corchetes en la solicitud).

```mermaid
flowchart TD
    A(["No CLI args\ninteractive_select()"])
    A --> B["Load .build_mgr_prefs.json\nDefaults to empty dict if missing"]
    B --> C["Numbered prompt:\nSelect action\nBuild / Clean / Check\nLast choice highlighted"]
    C --> D["Numbered prompt:\nSelect board\nAll boards or specific board\nLast choice highlighted"]
    D --> E{"All boards\nselected?"}
    E -->|Sí| F["selected = todos los objetivos detectados"]
    E -->|No| G["Numbered prompt:\nSelect variant for that board\nAll variants or specific variant\nLast choice highlighted"]
    G --> H["selected = subconjunto coincidente de objetivos"]
    F --> I{"action == build?"}
    H --> I
    I -->|Sí| J["Consulta de sí/no: ¿Modo de desarrollo?\nMantener el registro y la instantánea activados"]
    I -->|No| K["Consulta de sí/no: ¿Detener en el primer error?"]
    J --> K
    K --> L["Guardar las preferencias en .build_mgr_prefs.json\nClaves: action, scope, variant, dev, stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

Las preferencias se guardan en `tools/build_scripts/.build_mgr_prefs.json`. El archivo se crea automáticamente en la primera ejecución interactiva y está ignorado por git.

**Wizard (a14):** las solicitudes son ahora pasos de `_run_wizard()`, como en `flash_mgr.py`: cada paso después del primero tiene una entrada `B) Back`, y siempre se muestra un resumen al final (Enter inicia, un número cambia solo ese paso, `B` vuelve al paso anterior, `Q` sale). Cambiar un paso vuelve a preguntar los pasos posteriores que haya invalidado (por ejemplo, la variante tras un cambio de placa). Para una compilación, un paso **Clean first** (sí / no, guardado como `clean_first`) limpia antes de compilar, es decir, compila sin caché.

---

## Referencia de CLI

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### Flags de modo (mutuamente excluyentes)

| Flag | Descripción |
|---|---|
| *(sin flag)* | Inicia el modo interactivo |
| `--list` / `--list-all` | Lista todas las placas y variantes detectadas |
| `--build_all` | Compila todas las variantes de todas las placas |
| `--build_board BOARD` | Compila todas las variantes de una placa |
| `--build_variant VARIANT` | Compila una variante; use `board/variant` si es ambiguo |
| `--clean_all` | Elimina los directorios de build + instalador de todas las variantes (sin recompilar) |
| `--clean_board BOARD` | Limpia todas las variantes de una placa |
| `--clean_variant VARIANT` | Limpia una variante |
| `--check_all` | Valida los scripts + `idf.py reconfigure` para todas las variantes (sin compilación) |
| `--check_board BOARD` | Comprueba todas las variantes de una placa |
| `--check_variant VARIANT` | Comprueba una variante |

### Flags modificadores

| Flag | Descripción |
|---|---|
| `--dev` | Modo dev: mantiene las herramientas de desarrollo activadas (logging, snapshot). Predeterminado: `PROD_BUILD=ON` desactiva todas las herramientas de desarrollo |
| `--stop_on_error` | Sale inmediatamente tras el primer fallo de compilación |
| `--jobs N` | Pasa `-j N` a `idf.py`/ninja. Redúzcalo si se producen fallos de GCC internal-compiler-error bajo presión de memoria |
| `--clean_first` (a14) | Con `--build_*`: limpia todas las variantes seleccionadas (directorios de build + instalador) **antes** de la primera compilación y después las compila (sin caché). Se limpia todo primero: limpiar una variante después de la compilación de fábrica borraría los artefactos del instalador que la compilación de fábrica ya ha copiado |

### Ejemplos de uso

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## Convenciones de directorios y archivos

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## Decisiones de diseño clave

### Validación antes de cada compilación

`validate_build_scripts.py` se invoca de forma incondicional antes de despachar cualquier operación de compilación o comprobación (pero no antes de `--list`). Esto detecta pronto la deriva de `ROOT_CMAKE_OPTIONS`, antes de que se compila ninguna variante, en lugar de compilar de forma silenciosa con marcadores de funciones incorrectos tras renombrar una opción de `CMakeLists.txt`.

### Orden de compilación factory primero

`run_all()` ordena los destinos seleccionados de modo que todas las variantes factory se completen antes que cualquier variante normal de firmware. Las compilaciones factory generan el binario del bootloader, la tabla de particiones y la imagen inicial de OTA que empaquetan los instaladores de firmware. Sin este orden, un instalador normal podría empaquetar componentes factory obsoletos o ausentes.

### Restauración de los artefactos factory tras el informe de tamaño

Al ejecutar `idf.py size`, CMake se vuelve a activar internamente, lo que puede reejecutar los hooks post-compilación del firmware y sobrescribir los artefactos factory copiados en el directorio de instalación del firmware normal. Solo para las variantes **normales** (aquellas cuyo `cwd` es la raíz del repositorio), `build_mgr.py` vuelve a invocar `copy_factory_artifacts()` desde el `common.py` de la placa tras la recopilación del tamaño para restaurarlos. Las variantes factory no deben llamar a esto nunca — su propio directorio de instalación no tiene ninguna relación de artefactos factory entre placas.

### Aislamiento de IDF_TARGET en el informe de tamaño

Las sesiones multiplaca compilan chips distintos (ESP32, ESP32-S3, ESP32-C3) en secuencia. Si `IDF_TARGET` está definido en el shell desde una placa anterior, `idf.py size` rechazaría la discrepancia y fallaría. `size_report.py` lee el destino real desde `CMakeCache.txt` y lo fuerza en el entorno del subproceso, lo que hace que la recopilación del tamaño sea inmune al estado del shell entre placas.

### Agregación basada en disco

`aggregate_size_summary.py` lee los archivos `size_report.txt` desde el disco en lugar de recopilar métricas en vivo. Esto permite volver a ejecutar la agregación tras una compilación por lotes parcial o interrumpida sin recompilar, y admite compilaciones parciales en las que solo se actualiza un subconjunto de variantes mientras las demás conservan el último informe escrito.

---

## Relaciones con otros módulos

| Módulo | Relación |
|---|---|
| [Paquetes de soporte de placas](Board_Support_Packages.md) | El directorio `build_scripts/` de cada placa es la fuente de descubrimiento para `collect_variants()`. Los archivos `variants.py`, `common.py` y `build_one.py` definen la parte específica de cada placa de este sistema de compilación. |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | Módulo hermano para generar particiones de recursos de la interfaz de usuario (imágenes, fuentes, temas). Se ejecuta de forma independiente de las compilaciones de firmware, pero escribe los artefactos siguiendo la misma convención de `installer/`. |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | Módulo hermano que contiene utilidades de apoyo: generación de la imagen inicial de OTA, división de sdkconfig y conversión de PNG a LVGL. |
