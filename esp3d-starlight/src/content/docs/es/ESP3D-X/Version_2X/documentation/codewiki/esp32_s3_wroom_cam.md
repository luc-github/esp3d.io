---
title: "Paquete de Soporte de Placa para la ESP32-S3-WROOM-CAM"
---

# Paquete de Soporte de Placa para la ESP32-S3-WROOM-CAM

El módulo `esp32_s3_wroom_cam` es el Paquete de Soporte de Placa (BSP) para el destino **ESP32-S3-WROOM-CAM**. Es un nodo de mando **sin pantalla** (sin display, sin zumbador) construido en torno al ESP32-S3 con 16 MB de flash, 8 MB de PSRAM, una cámara integrada y USB OTG. A diferencia de sus hermanos centrados en la pantalla, como [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md), esta placa expone toda la salida de diagnóstico y de estado exclusivamente por UART/USB-CDC y está pensada como un puente CNC conectado por WiFi con transmisión de la cámara opcional.

---

## Tabla de contenidos

1. [Perfil de hardware](#perfil-de-hardware)
2. [Arquitectura del módulo](#arquitectura-del-módulo)
3. [Submódulos](#submódulos)
   - [Bootloader personalizado](#bootloader-personalizado)
   - [App de recuperación de fábrica](#aplicación-de-recuperación-de-fábrica)
   - [Paquete de Soporte de Placa (BSP)](#paquete-de-soporte-de-placa-bsp)
   - [Scripts de compilación y variantes](#scripts-de-compilación-y-variantes)
4. [Distribución de la memoria flash](#organización-de-la-memoria-flash)
5. [Flujo de arranque y recuperación](#flujo-de-arranque-y-recuperación)
6. [Variantes de compilación](#variantes-de-compilación)
7. [Instrucciones de compilación](#instrucciones-de-compilación)
8. [Diferencias clave con las placas con pantalla](#diferencias-clave-con-las-placas-con-pantalla)
9. [Restricciones de hardware](#restricciones-de-hardware)

---

## Perfil de hardware

| Propiedad | Valor |
|---|---|
| MCU | ESP32-S3 (Xtensa LX7 de doble núcleo) |
| Flash | 16 MB SPI |
| PSRAM | 8 MB (SPI octal) |
| Conectividad | WiFi 802.11 b/g/n (Bluetooth **excluido** — conflicto de PSRAM en el S3) |
| Pantalla | **Ninguno** |
| Táctil | **Ninguno** |
| Zumbador | **Ninguno** |
| Cámara | Sí (`CAMERA_SERVICE` — OV2640 o compatible mediante `esp32_camera`) |
| USB | USB OTG (USB serie mediante `USB_SERIAL_SERVICE`) |
| Botón de recuperación | GPIO0 — botón BOOT (activo en nivel bajo, pull-up interno, pin de strapping) |

> **Exclusión de PSRAM/BT:** El ESP32-S3 no puede ejecutar a la vez 8 MB de PSRAM y Bluetooth debido a que comparten la RF. Esta placa es **solo WiFi** por diseño; las variantes con BT están prohibidas por el sistema de compilación. Consulte [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md) para ver la regla de aplicación.

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["Placa ESP32-S3-WROOM-CAM"]
        BTL["Bootloader personalizado\n(hooks.c)"]
        FAC["Aplicación de recuperación de fábrica\n(main.c)"]
        BSP["Componente BSP\n(board_init.c)"]
        FW["Firmware OTA principal\n(ota_0 / ota_1)"]
    end

    subgraph Build["Sistema de compilación"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(punto de entrada CLI)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["Periféricos de hardware"]
        CAM["Cámara\n(esp32_camera)"]
        USB["USB-serie OTG\n(usb_serial)"]
        SD["Tarjeta SD"]
        GPIO0["Botón GPIO0\nBOOT"]
    end

    BTL -->|"GPIO0 mantenido → recuperación"| FAC
    BTL -->|"Arranque normal"| FW
    FAC -->|"esp3dfw.bin encontrado"| SD
    FAC -->|"Escritura OTA + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build (directorio Factory)"| FAC
```

## Submódulos

### Bootloader personalizado

**Rutas:**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — Componente de bootloader de ESP-IDF (utilizado por la compilación del proyecto Factory)
- `boards/ESP32_S3_WROOM_CAM/Factory/custom_bootloader/hooks.c` — Copia del código fuente con el conjunto completo de funciones

El bootloader personalizado implementa el **disparador de recuperación por hardware** mediante la API de hooks del bootloader de ESP-IDF. No hay retroalimentación visual ni sonora; todos los registros se envían a la UART de depuración de la ROM.

#### Funciones principales

| Función | Visibilidad | Propósito |
|---|---|---|
| `bootloader_hooks_include()` | Pública (ancla del enlazador) | Fuerza la inclusión del objeto hook en el enlace del bootloader |
| `bootloader_before_init()` | Pública | Reservada; actualmente vacía |
| `bootloader_after_init()` | Pública | Detección de GPIO0 y despacho de recuperación (lógica principal) |
| `is_button_pressed(pin)` | Estática | Lectura de GPIO con antirrebote — muestrea 5× en 25 ms, devuelve true si ≥ 3 lecturas están en LOW |
| `backup_and_erase_otadata()` | Estática | Copia ambos sectores de otadata en el sector flash de copia de seguridad y después borra otadata |

#### Secuencia de activación de recuperación

```mermaid
sequenceDiagram
    participant ROM as Bootloader de ROM
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as SPI Flash

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: Configurar GPIO0 (entrada + pull-up), esperar 100 ms
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 sin pulsar - arranque normal
        HOOK-->>ROM: retornar inmediatamente
    else GPIO0 pulsado - sondear la liberación
        HOOK->>HOOK: Sondear cada 10 ms hasta que se suelte o se agote el tiempo de espera de 5 s
        alt Botón mantenido pulsado más de 5 s
            HOOK-->>ROM: return (abortar la recuperación, arranque normal)
        else Botón liberado en menos de 5 s
            HOOK->>FLASH: Leer el sector otadata 1 (0x10000, 32 B)
            HOOK->>FLASH: Leer el sector otadata 2 (0x11000, 32 B)
            HOOK->>FLASH: Borrar el sector de copia de seguridad (0xF000)
            HOOK->>FLASH: Escribir entry1 en 0xF000, entry2 en 0xF020, magic 0xAA55AA55 en 0xF040
            HOOK->>FLASH: Borrar el sector otadata 1 (0x10000)
            HOOK->>FLASH: Borrar el sector otadata 2 (0x11000)
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: Segundo arranque con otadata vacío - partición de fábrica seleccionada
        end
    end
```

#### Constantes de flash (ámbito del bootloader)

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **¿Por qué no hay pantalla ni zumbador?** La placa ESP32-S3-WROOM-CAM no tiene panel ni hardware de audio. Compare con [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md), que añade las llamadas `beep_confirm()` / `beep_short()` al mismo flujo de recuperación.

---

### Aplicación de recuperación de fábrica

**Ruta:** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

Una aplicación C mínima que ocupa la partición `factory`. Solo se ejecuta cuando el bootloader selecciona factory (es decir, después de un borrado de otadata provocado por la recuperación). La salida es **solo UART/USB-CDC** — sin LVGL, sin controlador de pantalla.

#### Punto de entrada: `app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{Magic de copia de seguridad\n0xAA55AA55\n¿encontrado?}
    C -- Sí --> D[Borrar la partición otadata\nEscribir entry1 en el offset 0\nEscribir entry2 en el offset 0x1000\nInvalidar el magic a 0]
    C -- No --> E[Omitir la restauración]
    D --> F
    E --> F[sdcard_mount]
    F --> G{¿Se montó la SD?}
    G -- No --> H[Registrar advertencia]
    H --> R
    G -- Sí --> I{/sdcard/esp3dfw.bin\n¿existe?}
    I -- No --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- Sí --> K[esp_ota_begin en next_update_partition]
    K --> L[Transmitir fread a esp_ota_write\nbloques de 4 KB]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[Renombrar a /sdcard/esp3dfw.ok]
    O --> P[Espera de 3 s]
    P --> Q([esp_restart - arranca el nuevo firmware])
    N -- fallo --> ERR[Renombrar a /sdcard/esp3dfw.bad\nRegistrar el error]
    ERR --> R
    R[Retardo 10 s] --> T([esp_restart - vuelve al último slot OTA válido])
```

#### Comportamientos clave

| Comportamiento | Detalle |
|---|---|
| Restauración de otadata | Se llama primero, antes de la inicialización de NVS, para evitar que se sobrescriba el sector de copia de seguridad |
| Nombre del archivo de firmware | `/sdcard/esp3dfw.bin` |
| Marcador de éxito | Se renombra a `/sdcard/esp3dfw.ok` |
| Marcador de fallo | Se renombra a `/sdcard/esp3dfw.bad` (solo en la ruta de error de grabación) |
| Tamaño de bloque | 4 096 bytes (`static uint8_t buf[4096]` asignado en la pila) |
| Registro de progreso | Cada 64 KB mediante `ESP_LOGI` |
| Reinicio sin actualización | Retardo de 10 s y después `esp_restart()` (vuelve al último slot OTA válido) |

#### Dependencias (aplicación de fábrica)

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(constantes de pines de la placa)"]
    MAIN --> VER["version.h\n(cadena VERSION_BOOTLOADER)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA write/end/set_boot)"]
    MAIN --> FLASH["esp_flash\n(IDF - lectura/escritura directa de flash)"]
    MAIN --> PART["esp_partition\n(IDF - búsqueda/borrado/escritura de partición)"]
```

---

### Paquete de soporte de placa (BSP)

**Ruta:** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

El BSP es intencionadamente mínimo porque esta placa no incluye pantalla, pantalla táctil ni codificador. Expone una API estándar `board_init.h` que la capa de plataforma del firmware llama al arrancar.

#### Superficie de API

| Símbolo | Devuelve | Descripción |
|---|---|---|
| `board_init()` | `esp_err_t` | Inicialización de hardware de más alto nivel — cámara (opcional), sin pantalla |
| `board_get_name()` | `const char *` | Devuelve `BOARD_NAME_STR` desde `board_config.h` |
| `board_get_version()` | `const char *` | Devuelve `BOARD_VERSION_STR` desde `board_config.h` |
| `board_init_usb()` | `esp_err_t` | Inicia la tarea serie USB (`usb_serial_create_task`) — protegida por `ESP3D_USB_SERIAL_FEATURE` |
| `board_deinit_usb()` | `esp_err_t` | Destruye la tarea serie USB — protegida por `ESP3D_USB_SERIAL_FEATURE` |

#### Lógica de `board_init()`

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log nombre de la placa]
    B --> C{ESP3D_CAMERA_FEATURE\n¿Activado?}
    C -- Sí --> D[esp32_camera_init\ncon esp3dCameraConfig]
    D --> E{¿Inicialización OK?}
    E -- No --> F[esp3d_log_e\nno bloqueante, continuar]
    E -- Sí --> G
    F --> G
    C -- No --> G([return ESP_OK])
```

> **La cámara es no bloqueante:** Un fallo en la inicialización de la cámara no interrumpe el arranque del firmware. Esto permite que el firmware se ejecute en modo degradado si el sensor está ausente o averiado.

#### Protecciones de características en tiempo de compilación

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

Estas se corresponden con las banderas `OPTION()` de CMake (`USB_SERIAL_SERVICE`, `CAMERA_SERVICE`) mediante `cmake/features.cmake`. Vea [Build_Development_Tools](Build_and_Development_Tools.md) para conocer el flujo de características.

#### Comparación del BSP con las placas con pantalla

El BSP de esta placa es significativamente más simple que el de sus hermanas con pantalla:

| Función BSP | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | Solo cámara | Pantalla + Táctil + Codificador + Zumbador + Potenciómetro | Pantalla + Táctil |
| `increase_lvgl_tick` | **Ausente** | ✓ | ✓ |
| `lvgl_flush_cb` | **Ausente** | ✓ | ✓ |
| `touch_read_cb` | **Ausente** | ✓ | ✓ |
| `encoder_read_cb` | **Ausente** | ✓ | ✗ |
| `board_init_usb` | ✓ | **Ausente** | **Ausente** |
| Inicialización de la cámara | ✓ | **Ausente** | **Ausente** |

---

### Scripts de compilación y variantes

**Ruta:** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

Tres archivos Python replican el patrón utilizado en todas las placas de este repositorio.

#### `build_one.py`

Punto de entrada de la CLI. Acepta un único nombre de variante más banderas opcionales.

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — elimina el directorio de compilación y la salida del instalador, y después termina
- `--check` — ejecuta `idf.py reconfigure` (solo CMake) sin una compilación completa

#### `common.py`

Utilidades compartidas. Responsabilidades principales:

| Función | Propósito |
|---|---|
| `build_variant(config)` | Orquesta la limpieza → la compilación cmake → el informe de tamaño → la copia del artefacto factory → la generación del flash map |
| `check_variant(config)` | Ejecuta solo la reconfiguración de CMake (comprobación rápida de integridad) |
| `copy_factory_artifacts(cmake_args)` | Copia los binarios de bootloader/partición desde `Factory/installer/ESP3D-FACTORY_16MB/` al directorio del instalador de la variante |
| `build_config_name(cmake_args)` | Deriva `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` a partir de las opciones de CMake |
| `generate_flash_map(config)` | Llama a `tools/flash_scripts/flash_mgr.py --generate` para el directorio del instalador |
| `_ensure_clean_build_dir(build_dir)` | Vacía el directorio de compilación si antes se compiló para un `IDF_TARGET` distinto |
| `_build_missing_factory(source_dir)` | Lanza automáticamente la compilación factory cuando sus artefactos están ausentes |

**Aplicación de IDF_TARGET:** Todos los comandos de compilación y comprobación fijan de forma forzada `env["IDF_TARGET"] = "esp32s3"`. Esto evita que se seleccione el chip equivocado incluso si el entorno de la shell es distinto.

**Compatibilidad con compilación paralela:** `CMAKE_BUILD_PARALLEL_LEVEL` se reenvía desde un argumento `--jobs=N` que pasa `build_mgr.py` (idf.py no tiene la opción `-j` en la CLI).

#### `variants.py`

Define los diccionarios `VARIANTS` (firmware principal) y `FACTORY_VARIANTS` (recuperación de fábrica) que consumen `build_one.py` y el `build_mgr.py` de nivel superior.

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"artefactos de bootloader y de partición\ncopiados al instalador de variante/"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

Genera la lista de argumentos de CMake para una variante. Empieza desactivando **todas** las opciones de placa/funcionalidad conocidas (para evitar que valores obsoletos de la caché de CMake se filtren entre compilaciones incrementales) y después activa solo las banderas indicadas explícitamente:

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Esto garantiza compilaciones deterministas y reproducibles, independientemente del estado local de la caché de CMake.

---

## Organización de la memoria flash

La siguiente organización se deriva de `Factory/partitions/partitions_16mb.csv` y de las constantes incrustadas en `hooks.c` / `main.c`.

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### Distribución del sector de copia de seguridad (en 0xF000)

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

La palabra mágica en `0xF040` es el apretón de manos entre el bootloader y la app de fábrica:
- **Bootloader** escribe la palabra mágica tras completar la copia de seguridad → indica a la app de fábrica que restaure
- **Factory app** lee la palabra mágica, restaura las entradas y después escribe `0x00000000` para invalidarla

---

## Flujo de arranque y recuperación

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : La ROM carga el bootloader personalizado

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 configurado, estabilización de 100 ms

    CheckButton --> NormalBoot : GPIO0 HIGH (no pulsado)
    CheckButton --> WaitRelease : GPIO0 LOW (pulsado)

    WaitRelease --> AbortRecovery : Mantenido > 5 s
    WaitRelease --> BackupOtadata : Soltado en menos de 5 s

    AbortRecovery --> NormalBoot : El arranque normal continúa

    BackupOtadata --> EraseOtadata : Copia de seguridad escrita en 0xF000
    EraseOtadata --> SoftwareReset : Sectores otadata borrados

    SoftwareReset --> BootloaderInit : Segundo arranque - otadata vacío

    NormalBoot --> SelectPartition : El bootloader lee otadata
    SelectPartition --> FactoryApp : otadata vacío → fábrica seleccionada
    SelectPartition --> MainFirmware : otadata válido → slot OTA seleccionado

    FactoryApp --> RestoreOtadata : Lee el valor mágico en 0xF040
    RestoreOtadata --> MountSD : otadata restaurado, valor mágico invalidado
    MountSD --> FlashFirmware : esp3dfw.bin encontrado en SD
    MountSD --> Reboot10s : SD no disponible o sin archivo
    FlashFirmware --> RebootApp : Escritura OTA + set_boot_partition
    Reboot10s --> MainFirmware : Vuelve al último slot OTA válido
    RebootApp --> MainFirmware : Arranca el firmware recién grabado

    MainFirmware --> Running : board_init() → cámara + serie USB
    Running --> [*]
```

---

## Variantes de compilación

Todas las variantes comparten la siguiente configuración base:

| Indicador de CMake | Valor |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### Matriz de variantes

| Nombre de la variante | `TARGET_FW_*` | Directorio de compilación | Directorio del instalador |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **Dependencia de los artefactos de fábrica:** Las tres variantes principales requieren que se compile primero la variante de fábrica. `common.py::copy_factory_artifacts()` activa automáticamente `factory_16mb` si su directorio de salida está ausente.

### Notas sobre la interacción entre funciones

- **Cámara + WiFi:** Ambas se ejecutan de forma simultánea. Los búferes de fotogramas de la cámara se asignan desde la PSRAM (`MALLOC_CAP_SPIRAM`) para evitar agotar la DRAM.
- **Sin Bluetooth:** BT queda excluido de forma incondicional por `cmake/sanity_check.cmake`.
- **WebUI disponible:** `WEBUI_SERVER=ON` habilita la interfaz web integrada sobre WiFi. SSDP está en OFF para esta placa.
- **El enlace CNC es serie por USB:** `USB_SERIAL_SERVICE=ON`. El cliente y el servidor de sockets están ambos en OFF. Consulte el modelo de rol WiFi/transporte CNC en la [descripción general de la arquitectura](Core_Platform_and_Infrastructure.md).

---

## Cambios de compilación en a14

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- Nueva variante `16mb_wifi_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`, enlace CNC serie por USB, WiFi + WebUI, cámara, SD).

---

## Instrucciones de compilación

### Requisitos previos

- ESP-IDF v5.4.3 instalado y con el entorno cargado
- Variable de entorno `IDF_PATH` definida (o actualizar en `common.py`)
- Python 3.x

### Compilar una única variante

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### Grabación

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### Recuperación de fábrica mediante tarjeta SD

1. Copiar el binario principal del firmware en la raíz de la tarjeta SD como `esp3dfw.bin`
2. Mantener GPIO0 (botón BOOT) al encender
3. Soltarlo cuando la placa se reinicie (en los 5 s siguientes a pulsarlo)
4. La aplicación de fábrica graba `esp3dfw.bin` en `ota_0` y se reinicia
5. Si tiene éxito, `esp3dfw.bin` se renombra a `esp3dfw.ok` en la tarjeta SD
6. Si falla, `esp3dfw.bin` se renombra a `esp3dfw.bad` para su diagnóstico

---

## Diferencias clave con las placas con pantalla

Esta placa omite deliberadamente los subsistemas presentes en todas las placas con pantalla:

| Subsistema | Placas con pantalla | ESP32-S3-WROOM-CAM |
|---|---|---|
| Controlador de pantalla (SPI/RGB/I80) | Requerido | **Ausente** |
| Inicialización de LVGL + temporizador de tick | Requerido | **Ausente** |
| Controlador táctil | Requerido | **Ausente** |
| Respuesta del zumbador en el bootloader | pibot_pendant_v1_0 la incluye | **Ausente** |
| Interfaz gráfica de la aplicación de fábrica | Menús completos + GFX | **Solo UART/USB-CDC** |
| Codificador / potenciómetro | pibot_pendant_v1_0 | **Ausente** |
| Cámara | Ausente en todas las placas con pantalla | **Presente** |
| USB serie como enlace CNC principal | Raro | **Estándar** |
| PSRAM | 0–4 MB en las demás | **8 MB** |

La ausencia de LVGL implica que ningún subsistema de [Marco de interfaz de usuario y pantallas](UI_Framework_and_Screens.md) se compila para este objetivo. `board_init.c` no llama a `init_lvgl()`, `increase_lvgl_tick()` ni a ningún callback de volcado de pantalla.

---

## Restricciones de hardware

### Memoria

| Modo | DRAM disponible aproximado |
|---|---|
| WiFi activo | ~75 KB (antes de las asignaciones de PSRAM) |
| Bluetooth | **Sin compatibilidad** |

Los búferes de fotogramas de la cámara se asignan en la PSRAM (`MALLOC_CAP_SPIRAM`). El margen de 8 MB de PSRAM hace que esta placa esté mucho menos limitada que los objetivos solo de DRAM para cargas de trabajo de cámara y web.

### Precaución con el pin strapping GPIO0

GPIO0 es un pin strapping del ESP32-S3. La pull-up interna se activa mediante el hook del bootloader (`gpio_ll_pullup_en`). Un circuito externo conectado a GPIO0 no debe mantenerlo a nivel LOW en el encendido salvo que se pretenda realizar una recuperación de fábrica.

### Orden de inicialización de USB OTG

`board_init_usb()` se llama por separado de `board_init()`. La capa de plataforma debe llamar a ambas en secuencia:

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

USB OTG y el UART estándar pueden registrar datos simultáneamente.

### Aplicación en el sistema de compilación

- `IDF_TARGET` está fijado de forma estricta a `esp32s3` en cada llamada a `subprocess.run()`; se ignoran las sustituciones del entorno externo.
- El auxiliar `_ensure_clean_build_dir()` escribe un archivo marcador `.idf_target` y limpia el directorio de compilación cuando el destino no coincide, evitando así una contaminación silenciosa entre destinos.

---

## Documentación relacionada

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP de referencia con pantalla habilitada y pila LVGL completa
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Bootloader con retroalimentación de recuperación mediante zumbador (comparación)
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`, convenciones de variante, `sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — Transportes USB serie, socket WiFi y WebSocket
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — Host GCode, destinos FluidNC / GRBL / grblHAL
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Guía sobre el heap y la fragmentación
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Matriz de compatibilidad de características


## Documentos de diseño (repositorio)

- [camera](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
