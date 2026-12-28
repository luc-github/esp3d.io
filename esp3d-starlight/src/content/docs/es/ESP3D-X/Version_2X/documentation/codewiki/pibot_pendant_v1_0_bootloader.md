---
title: "PiBot Pendant v1.0 — Bootloader personalizado"
---

# PiBot Pendant v1.0 — Bootloader personalizado

## Descripción general

El módulo `pibot_pendant_v1_0_bootloader` implementa **hooks personalizados del bootloader de ESP-IDF** para el hardware PiBot CNC Pendant v1.0. Su única responsabilidad es permitir una **recuperación de fábrica activada por hardware** sin ningún PC anfitrión ni conexión serie.

Cuando el dispositivo se alimenta con **BTN3 (GPIO17) mantenido pulsado**, el bootloader intercepta la secuencia de arranque, guarda una copia de seguridad de los datos de enrutamiento OTA actuales en un sector de flash reservado, borra los datos OTA activos para que el bootloader de ESP-IDF seleccione la partición de fábrica en el siguiente arranque y, a continuación, realiza un reinicio por software. Cuando el usuario suelta el botón, el dispositivo arranca directamente en la [aplicación de fábrica](pibot_pendant_v1_0_factory_app.md), que restaura los datos de enrutamiento OTA desde la copia de seguridad; así, un posterior ciclo de alimentación vuelve a la partición OTA que estuviera en ejecución antes de la recuperación.

Este módulo funciona **antes de que FreeRTOS se inicie** y, por lo tanto, utiliza solo primitivas de nivel de ROM (`esp_rom_*`, `gpio_ll_*`). Sin controladores IDF, sin LVGL, sin heap.

---

## Estructura del código fuente del módulo

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

Ambos archivos implementan exactamente la misma lógica. La ruta **`bootloader_components/`** es el método de integración recomendado actualmente para ESP-IDF 5.x (colocado junto al proyecto principal como un componente). La ruta **`custom_bootloader/`** es el método más antiguo. Ambos se conservan para admitir distintas configuraciones de compilación.

---

## Arquitectura

### Posición en la secuencia de arranque

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### Relaciones entre componentes

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## Organización de la memoria flash

El bootloader y su sector de copia de seguridad deben colocarse con cuidado para evitar que se solapen con la tabla de particiones o con cualquier partición de datos. Las restricciones están documentadas en línea en `hooks.c` y se resumen a continuación.

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### Restricciones del sector de copia de seguridad

| Restricción | Valor / Motivo |
|---|---|
| **Dirección mínima** | `≥ 0x6000` — debe estar después del final del binario del bootloader (~0x5980) |
| **Dirección máxima** | `≤ 0xB000` — debe estar antes de la tabla de particiones en 0xC000 (copia de seguridad + 4 KB ≤ 0xC000) |
| **Alineación** | Debe estar alineado a 4 KB (límite de sector de flash) |
| **Fuera de las particiones** | `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` de ESP-IDF (valor predeterminado) aborta las escrituras en direcciones de particiones conocidas. 0xB000 está antes de NVS en 0xD000, así que es seguro. |
| **Desplazamiento elegido** | **0xB000** (satisface todas las restricciones para el diseño pibot_pendant_v1_0 de 8 MB) |

> ⚠️ **Advertencia sobre la portabilidad**: Al adaptar el proyecto a otra placa, vuelva a calcular `OTADATA_BACKUP_OFFSET` con el tamaño real del binario del bootloader y `CONFIG_PARTITION_TABLE_OFFSET`. **El mismo valor debe definirse de forma idéntica** tanto en `hooks.c` (bootloader) como en `main.c` (aplicación de fábrica).

> ⚠️ **Requisito de configuración del SDK**: El sdkconfig de la aplicación de fábrica **debe** establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` para que `esp_flash_erase_region()` pueda borrar el sector de copia de seguridad (que está por debajo de la primera partición). Consulte `sdkconfig.8mb` y `docs/Factory/factory_app_technical_doc.md`.

---

## Secuencia de recuperación (flujo detallado)

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

---

## Referencia de la API

Todas las funciones son `static` (privadas del módulo) excepto los tres puntos de entrada de hooks de ESP-IDF. No se publica ningún archivo de cabecera; los hooks son llamados por el framework del bootloader del IDF mediante convención de nombres.

### Puntos de entrada de hooks del bootloader

#### `void bootloader_hooks_include(void)`

**Propósito**: Símbolo visible para el enlazador, requerido por el mecanismo de hooks de bootloader personalizado de ESP-IDF. Llamar a esta función obliga al enlazador a incluir el archivo objeto de los hooks. No contiene lógica.

---

#### `void bootloader_before_init(void)`

**Propósito**: Llamada por el framework del bootloader del IDF **antes** de cualquier inicialización de hardware. Actualmente reservado para uso futuro (cuerpo vacío).

**Momento**: Antes de la inicialización del reloj, la flash o los GPIO.

---

#### `void bootloader_after_init(void)`

**Propósito**: Punto de entrada principal del hook. Llamada **después** de que el bootloader del IDF haya completado su propia inicialización de hardware. Implementa toda la lógica del disparador de recuperación.

**Secuencia**:
1. Habilitar GPIO26 como salida (zumbador).
2. Habilitar GPIO17 como entrada con pull-up (BTN3).
3. Esperar 100 ms a que el pull-up se estabilice.
4. Muestrear GPIO17; si no está pulsado → volver de inmediato (arranque normal).
5. Si está pulsado → `beep_short()`, esperar a que se suelte (máx. 5 s).
6. Si se mantiene pulsado > 5 s → `HOOK_LOGW`, abortar → volver (arranque normal).
7. `backup_and_erase_otadata()` → `beep_confirm()` → reinicio por software.

**Restricciones**: No debe usar ninguna API de controlador del IDF, FreeRTOS, asignación de heap ni LVGL. Solo usa las primitivas `esp_rom_*` y `gpio_ll_*`.

---

### Funciones internas

#### `static bool is_button_pressed(gpio_num_t pin)`

**Propósito**: Lectura de botón con antirrebote. Muestrea el GPIO 5 veces en 25 ms y devuelve `true` si ≥ 3 muestras leen LOW (botones activos en nivel bajo, pull-up habilitado).

| Parámetro | Descripción |
|---|---|
| `pin` | Número de GPIO a muestrear |

**Devuelve**: `true` si se considera que el botón está pulsado (voto por mayoría).

**Por qué se aplica el antirrebote a nivel de ROM**: En la etapa de bootloader no hay interrupciones ni filtros de hardware disponibles. El voto por mayoría de 5 muestras en 25 ms elimina el rebote de contactos y los glitches cortos sin requerir un periférico de temporización.

---

#### `static void backup_and_erase_otadata(void)`

**Propósito**: Lee ambos sectores de otadata desde la flash, los escribe junto con un marcador mágico en el sector de copia de seguridad en `OTADATA_BACKUP_OFFSET` y después borra los sectores de otadata activos. Cuando esta función termina, el bootloader del IDF (en el siguiente reinicio) encontrará el otadata vacío y recurrirá a la partición de fábrica.

**Operaciones de flash** (todas mediante `esp_rom_spiflash_*`):

| Paso | Operación | Dirección |
|---|---|---|
| 1 | Leer la entrada 1 de otadata (32 B) | `0x10000` |
| 2 | Leer la entrada 2 de otadata (32 B) | `0x11000` |
| 3 | Borrar el sector de copia de seguridad (4 KB) | `0xB000` |
| 4 | Escribir el sector de copia de seguridad (entry1 + entry2 + magic) | `0xB000` |
| 5 | Borrar el sector 1 de otadata (4 KB) | `0x10000` |
| 6 | Borrar el sector 2 de otadata (4 KB) | `0x11000` |

**Gestión de errores**: Cualquier fallo de SPI de la ROM provoca `beep_error()` (400 Hz, 500 ms) y un retorno anticipado. La función **no** reinicia; la secuencia de recuperación del llamante se aborta y se continúa con un arranque normal.

**Disposición del sector de copia de seguridad** (dentro de un único sector de 4 KB en 0xB000):

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**Propósito**: Controlador de zumbador de onda cuadrada mediante bit-bang. Conmuta el GPIO26 a la frecuencia solicitada durante la duración solicitada utilizando bucles de espera activa con `esp_rom_delay_us`.

| Parámetro | Descripción |
|---|---|
| `frequency` | Frecuencia del tono en Hz |
| `duration_ms` | Duración del tono en milisegundos |

**Por qué bit-bang**: Los periféricos LEDC y RMT aún no están inicializados en la etapa de bootloader. `esp_rom_delay_us` es la única primitiva de temporización disponible.

---

#### `static void beep_short(void)`

Reproduce un tono corto de confirmación: **2700 Hz durante 100 ms**. Se activa inmediatamente cuando se detecta que BTN3 está pulsado, lo que ofrece una retroalimentación acústica de que se ha entrado en el modo de recuperación.

#### `static void beep_confirm(void)`

Reproduce una confirmación de dos tonos: **2700 Hz durante 150 ms**, 100 ms de silencio, **3200 Hz durante 150 ms**. Se reproduce cuando `backup_and_erase_otadata()` se completa con éxito, justo antes del reinicio por software.

---

#### `static void beep_error(void)` *(interno)*

Reproduce un tono de error grave: **400 Hz durante 500 ms**. Se reproduce ante cualquier fallo de lectura/escritura de la flash dentro de `backup_and_erase_otadata()`.

---

## Asignación de pines del hardware

| Señal | GPIO | Dirección | Notas |
|---|---|---|---|
| Zumbador | GPIO26 | Salida | Onda cuadrada generada por software (bit-banging) |
| BTN3 | GPIO17 | Entrada | Activo en bajo, pull-up interno activado |
| BTN1 | GPIO4 | — | **No se usa en el arranque** — GPIO4 es un pin de strapping en el ESP32; usarlo en la etapa de bootloader puede cambiar el modo de arranque |
| BTN2 | GPIO16 | — | No se usa en el bootloader |

---

## Registro

El bootloader se ejecuta antes de que el sistema de registro estándar de ESP-IDF esté disponible. Las macros `ESP_LOG*` se eliminan mediante `CONFIG_BOOTLOADER_LOG_LEVEL_NONE`. Este módulo define sus propios envoltorios ligeros alrededor de `esp_rom_printf`:

| Macro | Se imprime siempre | Controlado por `FACTORY_LOG_LEVEL` |
|---|---|---|
| `HOOK_LOGE` | ✅ Errores | — |
| `HOOK_LOGW` | ✅ Advertencias | — |
| `HOOK_LOGI` | — | ✅ se activa mediante `ENABLE_FACTORY_DEBUG_LOG` en CMakeLists.txt |

`FACTORY_LOG_LEVEL` vale `0` de forma predeterminada (los registros de información se suprimen). Active la salida de depuración estableciendo `ENABLE_FACTORY_DEBUG_LOG=1` en el `CMakeLists.txt` de la placa.

---

## Constantes clave

| Constante | Valor | Descripción |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — definido localmente; no disponible en el contexto del bootloader |
| `BUZZER_PIN` | `GPIO_NUM_26` | Salida del zumbador |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | Botón de activación de recuperación |
| `OTADATA_OFFSET` | `0x10000` | Inicio de otadata en la flash — debe coincidir con la tabla de particiones |
| `OTADATA_SECTOR_1` | `0x10` (16) | Índice de sector de la entrada 1 de otadata |
| `OTADATA_SECTOR_2` | `0x11` (17) | Índice de sector de la entrada 2 de otadata |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sector de copia de seguridad reservado — **debe coincidir con el `main.c` de la app de fábrica** |
| `OTADATA_BACKUP_SECTOR` | `0x0B` (11) | Índice de sector de la copia de seguridad |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de una entrada de otadata (bytes) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento del marcador mágico dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor mágico — indica a la app de fábrica que la copia de seguridad es válida |
| `RELEASE_TIMEOUT_US` | `5,000,000` | Espera máxima de 5 s hasta que se suelte el botón |
| `POLL_INTERVAL_US` | `10,000` | Intervalo de sondeo de 10 ms durante la espera |

---

## Relación con la app de fábrica

El bootloader y la app de fábrica forman un **handshake de recuperación en dos fases**. El bootloader escribe la copia de seguridad y activa el arranque de fábrica; la app de fábrica lee la copia de seguridad y restaura el enrutamiento OTA antes de mostrar cualquier interfaz.

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

Consulte [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) para ver la implementación de `restore_otadata_from_backup` en `main.c`.

---

## Rutas de integración

El módulo proporciona dos estructuras de directorios correspondientes a dos métodos de integración con ESP-IDF:

### `bootloader_components/custom_bootloader/` (actual, ESP-IDF 5.x)

Se coloca como **componente** junto al proyecto de la aplicación de fábrica. ESP-IDF lo detecta automáticamente y enlaza los hooks en el binario del bootloader en tiempo de compilación. Recomendado para proyectos de ESP-IDF 5.x.

### `custom_bootloader/` (antiguo)

El enfoque antiguo de ESP-IDF: un directorio `custom_bootloader` en la raíz del proyecto. Utilizado por ESP-IDF 4.x. Se mantiene por compatibilidad.

Ambas rutas compilan y enlazan de forma idéntica; elija en función de la versión de ESP-IDF en uso.

---

## Comparación con los bootloaders de otras placas

La placa `ESP32_S3_WROOM_CAM` utiliza un patrón de hooks de bootloader estructuralmente idéntico (`backup_and_erase_otadata`, `is_button_pressed`, `bootloader_after_init`), pero sin las funciones de retroalimentación del zumbador. El bootloader de pibot_pendant_v1_0 amplía esta base con una retroalimentación sonora adaptada al zumbador físico del mando CNC.

| Característica | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅ (no-op) | ✅ (no-op) |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅ (GPIO26) |
| GPIO del botón de recuperación | específico de la placa | GPIO17 (BTN3) |

---

## Notas de compilación

- **Destino**: ESP32 (Xtensa LX6 de doble núcleo), 8 MB de memoria flash SPI
- **Versión de ESP-IDF**: 5.x
- **Tamaño del binario del bootloader**: ~18 816 bytes (~0x4980) — determina la dirección mínima del sector de copia de seguridad
- **Desplazamiento de la tabla de particiones**: `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** debe estar definido en el sdkconfig de la **aplicación de fábrica** (no en el sdkconfig del bootloader). Consulte `sdkconfig.8mb`.
- Registro de depuración: establezca `ENABLE_FACTORY_DEBUG_LOG=1` en `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt`

---

## Módulos hermanos

| Módulo | Función |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | Aplicación de fábrica: restaura la copia de seguridad de otadata, proporciona una interfaz de actualización por SD y de gestión de particiones |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Board Support Package: controladores de LVGL, pantalla táctil, codificador, botón, potenciómetro e interruptor para el firmware principal |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | Scripts de automatización de compilación en Python para las compilaciones de variante |

Para ver el mapa de pines y los esquemas del hardware, consulte `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`.  
Para ver las restricciones técnicas de la aplicación de fábrica (escritura peligrosa, sdkconfig), consulte `docs/Factory/factory_app_technical_doc.md`.


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
