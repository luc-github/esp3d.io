---
title: "Módulo de sistema de archivos"
---

# Módulo de sistema de archivos

El módulo de sistema de archivos ofrece una abstracción de almacenamiento unificada y basada en rutas para el firmware del mando ESP3D. Organiza tres niveles — un enrutador global de rutas, controladores de backend por medio y implementaciones específicas de cada plataforma — de modo que todos los consumidores (manejadores HTTP, comandos ESP, pantallas de la interfaz CNC, servicio de actualización) trabajen mediante una única API coherente de tipo POSIX, sin importar si los datos están en la memoria flash interna o en una tarjeta SD.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Nivel 1 — Enrutador global (`ESP3DGlobalFileSystem`)](#nivel-1--enrutador-global-esp3dglobalfilesystem)
3. [Nivel 2 — Controladores de backend](#nivel-2--controladores-de-backend)
   - [Controlador de flash (`ESP3DFlash`)](#controlador-de-flash-esp3dflash)
   - [Controlador de la tarjeta SD (`ESP3DSd`)](#controlador-de-tarjeta-sd-esp3dsd)
4. [Nivel 3 — Implementaciones por plataforma](#nivel-3--implementaciones-de-plataforma)
   - [Flash: FatFS](#flash-fatfs-esp_flash_fatfscpp)
   - [Flash: LittleFS](#memoria-flash-littlefs-esp_flash_littlefscpp)
   - [SD: SPI](#sd-spi-esp_sd_spicpp)
   - [SD: SDIO](#sd-sdio-esp_sd_sdiocpp)
5. [Convenciones de rutas](#convenciones-de-rutas)
6. [Banderas de funciones y selección de compilación](#banderas-de-características-y-selección-de-compilación)
7. [Configuración de la tarjeta SD](#configuración-de-la-tarjeta-sd)
8. [Control de acceso y concurrencia](#control-de-acceso-y-concurrencia)
9. [SD compartida (opcional)](#sd-compartida-opcional)
10. [Diagramas de flujo de datos](#diagramas-de-flujo-de-datos)
11. [Instancias globales](#instancias-globales)
12. [Referencia de la API](#referencia-de-la-api)
13. [Consumidores](#consumidores)
14. [Documentación relacionada](#documentación-relacionada)

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP Service\nHandlers]
        CMD[ESP Commands\n720 / 740 / 780]
        UI[CNC File Screens\ngrbl / fluidnc / grblhal]
        UPD[Servicio de actualización]
        TRANS[Servicio de traducción]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n(path router)"]

    subgraph Flash_Backend["Backend de memoria flash"]
        FLH["flashFs  •  ESP3DFlash\nmount: /fs\npartition: flashfs"]
        subgraph Flash_Impl["(selección en tiempo de compilación)"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["Backend SD  (ESP3D_SD_CARD_FEATURE)"]
        SD["sd  •  ESP3DSd\nmount: /sd"]
        subgraph SD_Impl["(selección en tiempo de compilación)"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

El módulo sigue una separación estricta de responsabilidades:

| Nivel | Clase | Archivo | Responsabilidad |
|------|-------|------|----------------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | Inspeccionar el prefijo de la ruta y dirigirla al backend correcto |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Ciclo de vida de la memoria flash, estado, API POSIX |
| 2b | `ESP3DSd` | `esp3d_sd.h` | Ciclo de vida de SD, estado, watchdog, API POSIX |
| 3a | *(implementación FatFS)* | `flash/esp_flash_fatFs.cpp` | Montaje/desmontaje/operaciones mediante `esp_vfs_fat` + nivelación de desgaste |
| 3a | *(implementación LittleFS)* | `flash/esp_flash_littleFs.cpp` | Montaje/desmontaje/operaciones mediante `esp_littlefs` |
| 3b | *(implementación SPI)* | `sd/esp_sd_spi.cpp` | SD mediante `sdspi` + `esp_vfs_fat` |
| 3b | *(implementación SDIO)* | `sd/esp_sd_sdio.cpp` | SD mediante `sdmmc` + `esp_vfs_fat` |

---

## Nivel 1 — Enrutador global (`ESP3DGlobalFileSystem`)

**Archivo:** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp`  
**Instancia global:** `globalFs`

`ESP3DGlobalFileSystem` es una capa fina de enrutado de rutas. Expone la misma API tipo POSIX que los controladores de backend, pero resuelve cada llamada hacia el backend correcto inspeccionando el prefijo de la ruta.

### Resolución de rutas

```mermaid
flowchart LR
    path([argumento de ruta]) --> pfx{¿Prefijo?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(se quita el prefijo /fs)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(se quita el prefijo /sd)"]
    pfx -->|"/"| ROOT["raíz virtual\n(dirent en memoria)"]
    pfx -->|otro| ERR["devuelve NULL / false"]
```

`getFSType(const char *path)` implementa esta lógica comparando la ruta con `rootDirsHeaders[]`:

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

Al enrutar hacia un backend, se elimina el prefijo; es decir, `/fs/config.ini` pasa a ser `/config.ini` antes de reenviarse a `flashFs`.

### Raíz virtual (`/`)

La raíz virtual presenta todas las sub-sistemas de archivos montados como entradas de directorio sin tocar el almacenamiento real. El enrutador mantiene un único par estático `DIR _rootDir` y `dirent _rootEntry`; no es seguro para la concurrencia ante varias llamadas simultáneas a `opendir` sobre la raíz, algo aceptable porque el firmware nunca lista la raíz desde más de una tarea a la vez.

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

Las entradas de DIR se identifican internamente mediante constantes de marcador únicas para que `closedir` / `readdir` / `rewinddir` sepan a qué backend enviar la llamada:

| Constante | Valor | Backend |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | raíz virtual |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## Nivel 2 — Controladores de backend

Ambos controladores de backend comparten una superficie de API pública idéntica; la diferencia está en su mecánica de ciclo de vida.

### Controlador de flash (`ESP3DFlash`)

**Archivo:** `main/modules/filesystem/esp3d_flash.h`  
**Instancia global:** `flashFs`  
**Punto de montaje:** `/fs`  
**Etiqueta de partición:** `flashfs`

#### Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() OK
    idle --> busy: accessFS()
    busy --> idle: releaseFS() (anidamiento = 0)
    busy --> busy: accessFS() anidado
    idle --> unknown: error
    unknown --> idle: reintento de mount()
```

| Estado | Significado |
|---|---|
| `idle` | Montado, sin acceso activo |
| `busy` | Uno o más llamantes dentro de `accessFS()` / `releaseFS()` bloquean |
| `unknown` | La inicialización ha fallado |

`_access_nesting` es un contador `uint16_t` que permite llamadas anidadas a `accessFS()` desde el mismo subsistema. `releaseFS()` lo decrementa; el sistema de archivos vuelve a `idle` solo cuando el contador llega a cero.

#### Métodos principales

| Método | Descripción |
|---|---|
| `begin()` | Monta y almacena en caché la información de espacio; idempotente |
| `mount()` | Llama al backend VFS seleccionado en tiempo de compilación |
| `unmount()` | Llama a `onBeforeUnmount()` y después desregistra el VFS |
| `format()` | Desmonta, formatea la partición y vuelve a montarla |
| `accessFS()` | Incrementa `_access_nesting`; bloquea el desmontaje concurrente |
| `releaseFS()` | Decrementa `_access_nesting` |
| `getSpaceInfo()` | Devuelve los bytes totales/usados/libres; almacena el resultado en caché salvo que `refreshStats=true` |

---

### Controlador de tarjeta SD (`ESP3DSd`)

**Archivo:** `main/modules/filesystem/esp3d_sd.h`  
**Instancia global:** `sd`  
**Punto de montaje:** `/sd`  
**Formato:** FAT (mediante `esp_vfs_fat`)

#### Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - tarjeta no encontrada
    [*] --> idle: begin() + mount() OK
    not_present --> idle: accessFS() + mount() correcto
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: tarjeta extraída / unmount()
    idle --> unknown: error crítico
```

| Estado | Significado |
|---|---|
| `idle` | Montada, sin acceso activo |
| `not_present` | Tarjeta ausente o sin montar |
| `busy` | Un acceso activo retiene el bus |
| `unknown` | Error irrecuperable |

#### Watchdog

`ESP3DSd` mantiene una marca de tiempo de adquisición (`_acquireTimestamp`). Cualquier operación que mantiene un archivo abierto durante un período prolongado —como la transmisión de GCode mientras un trabajo está en pausa— llama a `refreshWatchdog()` para rearmar el temporizador. Si el watchdog expira sin ser renovado, el controlador puede liberar la SD de forma forzada para permitir el acceso de otros subsistemas. Este diseño se tiene en cuenta específicamente en el [flujo de transmisión desde el host de GCode](gcode_host.md).

#### Mutex

Todas las transiciones de estado —`accessFS()`, `releaseFS()`, reinicios del watchdog y traspasos de la SD compartida— se serializan mediante `pthread_mutex_t _state_mutex`. Esto hace que sea seguro llamar a `ESP3DSd` desde distintas tareas de FreeRTOS que se ejecutan en distintos núcleos.

#### Métodos clave (más allá de la API compartida)

| Método | Descripción |
|---|---|
| `configure(config)` | Inyecta el `esp3d_sd_config_t` específico de la placa |
| `begin()` | Inicializa el bus SPI o el host SDIO; **no** monta |
| `getSPISpeedDivider()` | Devuelve el divisor de velocidad SPI actual |
| `setSPISpeedDivider()` | Ajusta el divisor del reloj SPI en tiempo de ejecución |
| `refreshWatchdog()` | Vuelve a armar el watchdog de acceso |

---

## Nivel 3 — Implementaciones de plataforma

Los archivos del Nivel 3 implementan los métodos de `ESP3DFlash` o `ESP3DSd` para una interfaz de hardware concreta. Solo se compila en el firmware una implementación por medio, controlada por guardias del preprocesador.

### Flash: FatFS (`esp_flash_fatFs.cpp`)

**Guardia:** `#if ESP3D_FATFS_FEATURE`

Utiliza la pila de nivelación de desgaste + FAT de ESP-IDF:

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- Etiqueta de partición: `"flashfs"` en la partición `flashfs`
- Longitud máxima de ruta: `CONFIG_FATFS_MAX_LFN`
- Información de espacio: mediante `f_getfree("0:", ...)`
- Formato: `esp_vfs_fat_spiflash_format_rw_wl()` seguido de un remontaje

### Memoria flash: LittleFS (`esp_flash_littleFs.cpp`)

**Guard:** `#if ESP3D_LITTLEFS_FEATURE`

Utiliza el puerto de LittleFS de ESP-IDF:

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- Misma etiqueta de partición `"flashfs"`, mismo punto de montaje `/fs`
- `grow_on_mount = true` — se expande al espacio de partición disponible en el primer arranque
- Longitud máxima de ruta: `CONFIG_LITTLEFS_OBJ_NAME_LEN`
- Información de espacio: mediante `esp_littlefs_info()`

Ambas implementaciones de memoria flash comparten un auxiliar local `flash_vfs_path()` que normaliza las rutas de entrada y evita errores de doble prefijo cuando quien llama pasa una ruta VFS completa como `/fs/config.ini` en lugar de una ruta relativa.

### SD: SPI (`esp_sd_spi.cpp`)

**Guard:** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- Host SPI seleccionado desde `_config->spi.host` (SPI2 / SPI3)
- Velocidad: `_config->freq / 1000 / speed_divider` kHz — divisor cargado en tiempo de ejecución desde NVS mediante `ESP3DSettings`
- `disk_status_check_enable = true` — ayuda a detectar tarjetas extraídas sin desmontar
- `_resetWatchdog()` se llama en cada `open()` y `readdir()`

### SD: SDIO (`esp_sd_sdio.cpp`)

**Guardia:** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- En chips con matriz GPIO (p. ej. ESP32-S3): CLK/CMD/D0–D3 son asignables libremente mediante `_config->sdio.*`
- Ancho de bus de 1 o 4 bits mediante `_config->sdio.bit_width`
- `SDMMC_SLOT_FLAG_INTERNAL_PULLUP` activado de forma predeterminada

---

## Convenciones de rutas

| Ruta | Se resuelve a | Notas |
|---|---|---|
| `/` | Raíz virtual | Lista `fs/` y opcionalmente `sd/` |
| `/fs` | `flashFs.mount_point()` | Directorio raíz de la memoria flash |
| `/fs/config.ini` | Archivo de flash | Se elimina el prefijo antes de la llamada al backend |
| `/sd` | `sd.mount_point()` | Directorio raíz de la tarjeta SD |
| `/sd/job.nc` | Archivo SD | Se elimina el prefijo antes de la llamada al backend |

**Detalle del recorte de prefijo:** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` — el `- 1` conserva la `/` inicial para que el backend reciba una ruta POSIX absoluta como `/config.ini` en lugar de un `config.ini` simple.

---

## Banderas de características y selección de compilación

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[Implantación de FatFS en flash]
    F2 -->|ON| LFS[Implantación de LittleFS en flash]
    F3 -->|ON| SDENA[Backend de SD compilado]
    F4 -->|0| SPI[Implementación SPI SD]
    F4 -->|1| SDIO[Implementación SDIO SD]
    F5 -->|ON| SHARED[Coordinación de bus compartido]
```

> ⚠️ `ESP3D_FATFS_FEATURE` y `ESP3D_LITTLEFS_FEATURE` son mutuamente excluyentes — solo una de ellas puede estar activa en cada compilación. El sistema de compilación lo impone mediante `cmake/sanity_check.cmake`.

---

## Configuración de la tarjeta SD

`esp3d_sd_config_t` (definida en `esp3d_sd_config.h`) es una estructura basada en uniones que cubre ambas interfaces en un único esquema de memoria, lo que ahorra RAM en el ESP32 con memoria limitada:

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

La capa BSP de cada placa compatible (`boards/<board>/components/bsp/board_init.c`) rellena esta estructura y llama a `sd.configure(&config)` durante `board_init()`. Consulte [bsp_board_initialization.md](bsp_board_initialization.md) para ver las asignaciones de pines específicas de cada placa.

---

## Control de acceso y concurrencia

Los dos backends utilizan estrategias de sincronización diferentes, adaptadas a las características de su hardware.

### Acceso a la memoria flash (contador de anidamiento)

```mermaid
sequenceDiagram
    participant A as Tarea A
    participant B as Tarea B (p. ej. carga HTTP)
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0 (idle)
```

Flash utiliza un contador `uint16_t _access_nesting` en lugar de un mutex. Se asume que las operaciones VFS de flash son atómicas de forma individual en la capa POSIX y que quienes las llaman coordinan en un nivel superior.

### Acceso a SD (mutex + watchdog)

```mermaid
sequenceDiagram
    participant GH as Tarea GCode Host
    participant UI as Tarea de UI
    participant SD as sd (ESP3DSd)

    GH->>SD: accessFS()  [bloqueo del mutex → state = busy]
    GH->>SD: open("job.nc")
    loop mientras el trabajo está en pausa
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [state = idle, desbloqueo del mutex]
    UI->>SD: accessFS()  [ahora tiene éxito]
```

`pthread_mutex_t _state_mutex` garantiza que todas las transiciones de estado, los reinicios del watchdog y las cesiones de la SD compartida sean atómicos incluso entre tareas de FreeRTOS en distintos núcleos.

---

## SD compartida (opcional)

Algunas placas comparten el bus SD entre el ESP32 y un MCU externo (p. ej., una placa controladora CNC). Cuando `ESP3D_SD_SHARED_FEATURE` está activado, `ESP3DSd` añade una máquina de propiedad de tres estados por encima del modelo de acceso estándar:

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: accessFS() solicitado
    ACQUIRING --> ESP_OWNS: El MCU confirmó la liberación del bus
    ESP_OWNS --> MCU_OWNS: releaseFS() - El MCU volvió a montar
```

| Estado compartido | Descripción |
|---|---|
| `MCU_OWNS` | El MCU externo tiene la propiedad del bus; el ESP32 debe esperar |
| `ACQUIRING` | Cesión en curso; esperando el acuse de recibo del MCU |
| `ESP_OWNS` | El ESP32 tiene acceso exclusivo a la SD |

El BSP registra tres callbacks mediante `setMCUBusyCallback()`, `setMCUReleaseCallback()` y `setMCURemountCallback()` para que el controlador pueda sondear el MCU y coordinar la cesión antes de acceder al bus.

Para obtener la especificación completa del protocolo, consulte el documento `shared_sd_mechanism` al que se hace referencia en [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Diagramas de flujo de datos

### Lectura de archivo (p. ej., transmisión de un trabajo GCode desde SD)

```mermaid
sequenceDiagram
    participant GH as GCode Host
    participant GFS as globalFs
    participant SD as sd (ESP3DSd)
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK (mutex retenido, estado = busy)
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop leer líneas
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [estado = idle]
```

### Secuencia de montaje de flash

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\n"flashfs" partición → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\n"flashfs" partición → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - almacena en caché las estadísticas iniciales
    FL-->>MAIN: true (_mounted = true, _started = true)
```

---

## Instancias globales

| Símbolo | Tipo | Cabecera | Descripción |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | Sistema de archivos interno de flash, siempre presente |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | Sistema de archivos de la tarjeta SD, compilado cuando `ESP3D_SD_CARD_FEATURE` |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | Fachada de enrutado de rutas — punto de entrada preferido para todos los llamadores |

Los tres son objetos de ámbito de archivo asignados estáticamente — no hay asignación en el heap en tiempo de ejecución.

---

## Referencia de la API

Los tres objetos (`globalFs`, `flashFs`, `sd`) exponen la misma interfaz básica similar a POSIX. Los llamadores deberían preferir siempre `globalFs` para que el enrutado de rutas sea transparente.

### Ciclo de vida

| Método | Flash | SD | Notas |
|---|---|---|---|
| `begin()` | ✅ | ✅ | Inicializar y montar |
| `mount()` | ✅ | ✅ | (Re)montar el sistema de archivos |
| `unmount()` | ✅ | ✅ | Vaciar el búfer y desenganchar la VFS |
| `isMounted()` | ✅ | ✅ | Devuelve el indicador `_mounted` |
| `format()` | ✅ | ❌ | Formateo de bajo nivel y posterior remontaje (solo flash) |
| `configure(cfg)` | ❌ | ✅ | Solo SD — inyectar la configuración de pines de la placa antes de `begin()` |

### Control de acceso

| Método | Descripción |
|---|---|
| `accessFS(path)` | Solicitar acceso exclusivo o anidado; debe emparejarse siempre con `releaseFS` |
| `releaseFS(path)` | Liberar la solicitud; transiciona el estado a `idle` cuando el anidamiento llega a cero |
| `getState()` | Devuelve `ESP3DFsState` o `ESP3DSdState` |
| `refreshWatchdog()` | Solo SD — extender la retención durante operaciones de archivo de larga duración |

### Información de almacenamiento

| Método | Descripción |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | Bytes disponibles/usados/libres; en caché salvo que `refresh = true` |
| `getFileSystemName()` | Nombre legible: `"LittleFS"`, `"FatFS"`, `"SDFat native"` |
| `maxPathLength()` | Longitud máxima de nombre de archivo/ruta para este sistema de archivos |
| `mount_point()` | Devuelve `"/fs"` o `"/sd"` |
| `getFSType(path)` | Devuelve el valor de enumeración `ESP3DFileSystemType` |

### Operaciones de archivos y directorios

| Método | Descripción |
|---|---|
| `open(path, mode)` | Equivalente a `fopen` → `FILE*` |
| `close(fd)` / `close(fd, path)` | Equivalente a `fclose` (globalFs requiere `path` para enrutar la llamada) |
| `exists(path)` | `stat` + comprobación → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | Mover/renombrar (solo en el mismo sistema de archivos; se rechaza el renombrado entre sistemas de archivos) |
| `mkdir(path)` | Crear directorio |
| `rmdir(path)` | Eliminar directorio vacío |
| `stat(path, &st)` | POSIX `stat` → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | Reiniciar el flujo de directorio al principio |

---

## Consumidores

| Módulo consumidor | A qué accede | Prefijo de ruta |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — manejador de archivos de flash | Servir/subir/eliminar archivos en flash por HTTP | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — manejador de archivos de SD | Servir/subir/eliminar GCode y configuración desde SD | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — manejador de WebDAV | Listados de directorios PROPFIND | ambos |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | Listado y operaciones de archivos de flash | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | Listado y operaciones de archivos de SD | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | Listado del sistema de archivos global | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — Servicio de actualización | Leer imágenes de firmware y recursos de la interfaz de usuario desde SD | `/sd/` |
| [translations.md](translations.md) — Servicio de traducción | Cargar blobs de paquetes de idioma `.lng` | `/fs/` o `/sd/` |
| [gcode_host.md](gcode_host.md) — Host de GCode | Transmitir en flujo archivos de trabajo `.nc` | `/sd/` |
| [grbl_module.md](grbl_module.md), [fluidnc_module.md](fluidnc_module.md), [grblhal_module.md](grblhal_module.md) — Pantallas de archivos | Explorar, iniciar, eliminar y renombrar trabajos | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — Gestor de macros | Persistir definiciones de macros | `/fs/` |
| Backend de registro de SD | Escribir entradas de registro en un archivo en SD | `/sd/` |

---

## Documentación relacionada

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — Módulo principal: servicio de actualización, archivo de configuración, sensores
- [gcode_host.md](gcode_host.md) — Host de GCode: cómo obtiene el acceso a SD y transmite en flujo los archivos de trabajo
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Interacción con el watchdog durante trabajos de transmisión en flujo en pausa
- [bsp_board_initialization.md](bsp_board_initialization.md) — Asignaciones de pines de SD por placa definidas en `board_init.c`
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Controladores de bajo nivel de los buses SPI / SDIO utilizados por el backend de SD
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — `ESP3DSettings` NVS (almacena el divisor de velocidad SPI); `ESP3DX::begin()` (llama a `flashFs.begin()`)
- [esp3d_log.md](esp3d_log.md) — Backend de registro de SD que escribe a través de este módulo


## Documentos de diseño (repositorio)

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
