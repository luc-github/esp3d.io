---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## Descripción general

El módulo `pibot_pendant_v1_0_factory_app_main` es la **capa de lógica central de la aplicación de recuperación de fábrica del PiBot Pendant v1.0**. Se ejecuta como una imagen de firmware ESP-IDF independiente grabada en la partición OTA `factory` y proporciona un entorno de recuperación autónomo y autocontenido que funciona completamente al margen del firmware principal del mando.

Cuando el usuario mantiene pulsado **BTN3** al encender, el bootloader personalizado detecta la pulsación, copia de seguridad de la tabla de particiones OTA (`otadata`) en un sector de flash reservado, borra la `otadata` activa (para que el bootloader ROM de ESP-IDF seleccione la partición de fábrica) y realiza un reinicio por software. A continuación se inicia la aplicación de fábrica, restaura `otadata` desde la copia de seguridad, muestra un menú navegable en la pantalla ILI9341 y permite al operador arrancar una ranura OTA concreta o grabar firmware nuevo o recursos de la interfaz directamente desde una tarjeta microSD.

Este módulo es el punto de entrada y el orquestador de ese entorno de recuperación. Controla el flujo de control de más alto nivel, la máquina de estados del menú, todas las llamadas de renderizado y todas las secuencias de escritura en flash.

> **Módulos relacionados:**
> - Abstracción del hardware de la pantalla → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - Periféricos de entrada (botones, codificador, táctil, zumbador) → [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - Almacenamiento en la tarjeta SD → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - Puntos de enganche del bootloader que activan la recuperación → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - Paquete de soporte de la placa (firmware principal) → [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## Arquitectura

### Límite del módulo

La aplicación de recuperación de fábrica es una **imagen de firmware completamente separada** del firmware principal del mando. reside en el árbol `boards/pibot_pendant_v1_0/Factory/` y se compila de forma independiente. En tiempo de ejecución no hay rutas de código compartidas con el firmware principal.

```mermaid
graph TD
    subgraph "Disposición de la memoria flash"
        BL["Bootloader\n0x0000"]
        PT["Tabla de particiones\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["partición de fábrica\n(App de fábrica)"]
        APP0["app0 / ota_0\n(Firmware principal)"]
        APP1["app1 / ota_1\n(Firmware principal - solo 8MB)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Sector de respaldo\n0xB000 (pre-partición)"]
        UIRES["ui_resources\n(Partición de datos personalizados)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### Estructura interna del módulo

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main, máquina de estados del menú, acciones OTA"]

    subgraph Capa de pantalla - pibot_pendant_v1_0_factory_app_display
        GFX["gfx.c\n- framebuffer, primitivas de dibujo,\ncaptura de instantáneas"]
        ILI["ili9341.c\n- controlador de panel SPI,\nsecuencia de inicialización ILI9341, volcado"]
    end

    subgraph Capa de entrada - pibot_pendant_v1_0_factory_app_input
        BTN["buttons.c\n- sondeo GPIO, antirrebote"]
        ENC["encoder.c\n- decodificación de cuadratura PCNT"]
        TCH["touch.c\n- sondeo I2C FT6336U"]
        BUZ["buzzer.c\n- generación de tonos GPIO"]
    end

    subgraph Capa de almacenamiento - pibot_pendant_v1_0_factory_app_storage
        SDC["sdcard.c\n- montaje/desmontaje SPI+FAT VFS"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## Handshake de arranque y recuperación

El ciclo de vida de recuperación de fábrica comprende tres fases distintas entre el bootloader y la aplicación de fábrica. Comprender este handshake es esencial antes de modificar cualquiera de los dos lados.

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as Bootloader personalizado<br/>(hooks.c)
    participant ROM as Bootloader de ROM
    participant Factory as Aplicación de fábrica<br/>(main.c)
    participant Flash as SPI Flash

    User->>Bootloader: Mantener BTN3 pulsado al encender
    Bootloader->>Bootloader: Detectar la pulsación de BTN3 (antirrebote de 5 muestras)
    Bootloader->>Bootloader: beep_short() - confirmación
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• Leer los sectores de otadata → 0xB000<br/>• Escribir el valor mágico 0xAA55AA55 en 0xB040<br/>• Borrar el otadata activo (0x10000)
    Bootloader->>Bootloader: beep_confirm() - éxito
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: Arrancar la partición de fábrica<br/>(otadata vacío → fábrica seleccionada)
    Factory->>Flash: restore_otadata_from_backup()<br/>• Comprobar el valor mágico en 0xB040<br/>• Leer las entradas desde 0xB000<br/>• Volver a escribir en 0x10000<br/>• Borrar el sector de copia de seguridad
    Factory->>User: Mostrar el menú de recuperación
    Note over Factory,User: Apagar la alimentación en cualquier momento<br/>ahora devuelve a la ranura OTA correcta
```

> **Garantía de seguridad:** `restore_otadata_from_backup()` se ejecuta como la primera acción en `app_main()`, antes de que se inicialice ningún hardware. Esto garantiza que incluso un apagado inmediato tras entrar en recuperación devuelva el dispositivo a la ranura OTA previamente activa.

---

## Referencia de componentes

### `app_main` — Punto de entrada y bucle principal

**Archivo:** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` es el punto de entrada de más alto nivel, llamado por la tarea de arranque de ESP-IDF. Realiza una secuencia de inicialización estrictamente ordenada, construye el menú y después controla un bucle de eventos.

#### Orden de inicialización

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["Detectar particiones\n(app0 siempre, app1 si está presente)"]
    I --> J["Explorar archivos de la tarjeta SD\nprobe_sd_files()"]
    J --> K["Construir menu_items[]"]
    K --> L["draw_menu()"]
    L --> M["Bucle principal de eventos"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

Si `ili9341_init()` falla, `app_main()` llama a `abort()` tras un retardo de 200 ms de vaciado de UART: la pantalla es una dependencia estricta; no existe ninguna ruta de renderizado alternativa.

#### Bucle principal de eventos

El bucle sondea todas las fuentes de entrada sin bloqueo de RTOS entre fuentes (timeout corto de 100 ms en `button_wait_press`):

```mermaid
flowchart LR
    LOOP(["Bucle infinito"]) --> SNAP["snapshot_check()\nsolo ENABLE_SNAPSHOT"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\nPrueba de impacto → dispatch_button()"]
    TCH --> LOOP
```

Los eventos táctiles incluyen una secuencia de **retroalimentación visual y sonora** antes de llamar a `dispatch_button()`:
1. `draw_button_hint_pressed(vbtn)` — repinta el círculo en violeta
2. `buzzer_beep_short()` — tono corto
3. 80 ms de retardo
4. `draw_button_hints()` — restaura los colores normales
5. `dispatch_button(vbtn)` — ejecuta la acción

---

### Gestión de datos OTA

#### `restore_otadata_from_backup`

Lee la copia de seguridad del bootloader escrita en `0xB000`, valida la palabra mágica `0xAA55AA55` en el desplazamiento `0x40`, vuelve a escribir las dos entradas `otadata` en `0x10000` / `0x11000` y después borra el sector de la copia de seguridad para que la restauración no se repita en ningún arranque posterior desde esta partición de fábrica.

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **Nota de portabilidad:** `OTADATA_BACKUP_OFFSET` debe cumplir tres restricciones de forma simultánea:
> 1. Después del final del bootloader (~0x5980 para esta placa)
> 2. Antes de la tabla de particiones (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`)
> 3. Alineado a 4 KB
>
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` debe estar definido en el `sdkconfig` de fábrica porque `esp_flash_erase_region()` apunta a una dirección situada por debajo de la primera partición.

#### `boot_partition`

Busca la etiqueta de partición solicitada con `esp_partition_find_first()`, la establece como partición de arranque mediante `esp_ota_set_boot_partition()` y llama a `esp_restart()`. Si falla, vuelve a dibujar el menú con un estado de error.

---

### Sistema de menús

#### Modelo de datos

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

Los elementos del menú se construyen siempre a partir del mismo conjunto; las entradas `app1` aparecen solo cuando se detecta la partición:

| Etiqueta del elemento | Enum de acción | Se muestra cuando |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Siempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Siempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Siempre |

#### Funciones de navegación del menú

| Función | Descripción |
|---|---|
| `menu_move(direction)` | Mueve la selección en `±1` y da la vuelta en los límites |
| `menu_select(index)` | Establece `menu_selected`, borra el estado y redibuja solo los elementos antiguo y nuevo |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`, BTN2 → `menu_move(+1)`, BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | Evalúa `menu_items[menu_selected].action` y llama a la acción correspondiente |

---

### Sistema de renderizado

El sistema de renderizado utiliza un enfoque de **envío directo por barrido**: las primitivas calculan los datos de píxeles en pequeños búferes de pila y los escriben de inmediato en el ILI9341 mediante SPI. No hay un grafo de escena LVGL retenido ni un búfer de framebuffer de pantalla completa en la RAM.

#### Diseño de pantalla

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### Funciones de dibujo

| Función | Qué dibuja |
|---|---|
| `draw_header()` | Limpia la pantalla a negro, borde blanco, cadena de título, primer separador |
| `draw_menu()` | Redibujado de pantalla completa: cabecera + información de OTA + indicadores de SD + todos los elementos + pie + barra de indicaciones |
| `draw_menu_item(index)` | Un solo elemento: limpia el área, cuadro resaltado si está seleccionado, etiqueta con el color correcto |
| `draw_sd_indicators()` | Etiqueta `SD:` + `FW` (verde) y/o `RES` (cian) si se detectan archivos en la SD |
| `draw_footer_zone()` | Mensaje de estado o el texto predeterminado "Power off to cancel", centrado |
| `draw_flashing_screen()` | Cabecera + título "Flashing…" + advertencia "Do NOT power off!" |
| `draw_progress(percent)` | Contorno de la barra de progreso centrada + relleno proporcional + texto del porcentaje |
| `draw_result(success, msg)` | Éxito (`msg` en verde) o fallo ("FAILED! Power cycle." en rojo) en la zona inferior |
| `draw_button_hints()` | Línea separadora + tres botones con icono circular en la barra de indicaciones |
| `draw_button_hint_at(cx, cy, btn, color)` | Un círculo de doble trazo + icono centrado en la posición de píxel indicada |
| `draw_button_hint_pressed(btn)` | Cambia el color de un botón a `BTN_PRESSED_COLOR` (violeta) para dar retroalimentación de pulsación |

#### Dibujo de iconos primitivo

Los iconos se dibujan con llamadas directas a `gfx_hline()` (sin búsqueda de fuentes ni mapas de bits). Todas las funciones de iconos reciben `(cx, cy)` como el centro del icono y están diseñadas para caber dentro de un círculo de radio 20:

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\nAlgoritmo del punto medio\nContorno de doble trazo"]
    UP["draw_up_arrow(cx,cy,color)\nPunta de flecha de 7 filas + tallo de 10 filas"]
    DOWN["draw_down_arrow(cx,cy,color)\nTallo de 10 filas + punta de flecha de 7 filas"]
    CHECK["draw_check_mark(cx,cy,color)\nEscala ×2, 3px de grosor, fila de unión"]
    HINT["draw_button_hint_at()\nCompuesto de círculo + icono"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### Gestión del estado / pie de página

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — almacena el mensaje y redibuja solo la zona del pie de página
- `clear_status()` — borra el mensaje y restaura el valor predeterminado "Power off to cancel"
- `draw_footer_zone()` — redibujo idempotente controlado por `last_status_msg`

---

### Detección de archivos SD

`probe_sd_files()` monta la tarjeta SD, comprueba si existen `esp3dfw.bin` y `ui_resources.bin` y después la desmonta. Los resultados (`sd_has_fw`, `sd_has_res`) son booleanos a nivel de módulo que utiliza `draw_sd_indicators()`.

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

Los elementos del menú de actualización desde SD se **muestran siempre** con independencia de la detección de archivos. La detección solo controla la línea de indicador en `y=61`. El operador puede insertar una tarjeta SD después de entrar en recovery y usar los elementos de inmediato.

---

### Acción de grabación de firmware — `action_sd_update`

Graba `esp3dfw.bin` desde SD en la partición OTA de destino mediante la API OTA de ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`).

```mermaid
flowchart TD
    A["Buscar la partición de destino\nesp_partition_find_first()"] --> B["Montar la tarjeta SD\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["Validar el tamaño\n0 < size <= tamaño de la partición"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"Leer un fragmento de 1 KB\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|más datos| G
    I -->|todo escrito| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, '¡Éxito! Reiniciando...')"]
    L --> M["renombrar → esp3dfw.ok\nsdcard_unmount()\nretraso de 2 s\nesp_restart()"]

    B -->|fallo| ERR["error de show_status\nreturn"]
    C -->|fallo| ERR
    D -->|fallo| ERR
    F -->|fallo| ERR2["error de show_status\nreturn"]
    H -->|fallo| FAIL_FLAG["ok = false\nbreak"]
    J -->|fallo| FAIL_FLAG
    K -->|fallo| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\nrenombrar → esp3dfw.bad\nretraso de 3 s\ndraw_menu()"]
```

El bloque de lectura/escritura de 1 KB es un búfer de pila: no se necesita asignación en el heap en la ruta crítica.

---

### Acción de grabación de recursos — `action_sd_update_res`

Graba `ui_resources.bin` desde SD en la partición de datos personalizada `ui_resources` mediante la API directa de particiones (`esp_partition_erase_range` + `esp_partition_write`). No se usa la API OTA porque no se trata de una partición de aplicación.

Diferencias clave respecto a `action_sd_update`:
- Lee una cabecera de compilación de 16 bytes (magic `ESP3` + cadena de variante de 12 caracteres) en el desplazamiento 0 del archivo y la registra antes de la grabación, lo que permite detectar de forma temprana las discrepancias de variante.
- Usa `esp_partition_erase_range()` (borrado completo de la partición) antes de escribir.
- La partición de destino se busca por el nombre `"ui_resources"` y el tipo `ESP_PARTITION_TYPE_DATA`.

```mermaid
flowchart TD
    A["Buscar la partición de datos 'ui_resources'"] --> B["Montar la SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["Leer la cabecera de 16 bytes\nRegistrar la cadena de variante si está presente la firma 'ESP3'"]
    C --> D["Validar el tamaño\n0 < size <= tamaño de la partición"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"Leer un fragmento de 1KB"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|más datos| G
    I -->|todo escrito| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|éxito| K["rename → ui_resources.ok\nesp_restart()"]
    J -->|fallo| L["rename → ui_resources.bad\nespera de 3 s\ndraw_menu()"]
```

---

### Detección de toques

La barra de botones virtuales ocupa los `BTN_HINT_H` píxeles inferiores de la pantalla. La zona de detección de toques es deliberadamente más grande que los círculos dibujados: el ancho completo de la pantalla se divide en tres columnas iguales, de modo que cualquier toque en el tercio inferior se registre correctamente.

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` devuelve `BTN_NONE` cuando `y < BTN_HINT_BASE_Y` (esta función ignora los toques situados por encima de la barra de indicaciones y los devuelve al menú, de cara a una futura compatibilidad con la selección por toque).

---

### Sistema de instantáneas — `ENABLE_SNAPSHOT` (opcional)

Cuando se compila con `ENABLE_SNAPSHOT`, pulsar el **botón BOOT (GPIO0)** captura una instantánea sin procesar en la tarjeta SD en cualquier momento de la ejecución.

```mermaid
flowchart TD
    POLL["snapshot_check()\nllamado desde el bucle principal y dentro de las acciones de grabación"] --> CHK{"¿GPIO0 == 0?"}
    CHK -->|No| DONE["return (no bloqueante)"]
    CHK -->|Sí| DEB["Antirrebote de 50ms\nVolver a comprobar GPIO0"]
    DEB -->|soltado| DONE
    DEB -->|sigue en 0| MOUNT["sdcard_mount()\nBuscar el siguiente snap###.raw\n(busca los archivos existentes en la primera llamada)"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• Escribir la cabecera de 8 bytes: ancho + alto\n• Rellenar previamente el cuerpo del archivo con ceros"]
    BEGIN --> REDRAW["Redibujo completo de la pantalla\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose, s_snap_file = NULL"]
    END --> WAIT["Esperar la liberación de GPIO0 + antirrebote de 50 ms"]
    WAIT --> DONE
```

El pipeline de instantáneas es transparente: `gfx_flush()` refleja cada escritura de píxeles SPI en el archivo de instantáneas abierto mediante `snap_write()`, que busca la posición correcta del archivo para cada región rectangular (`x0,y0` → `x1,y1`) y escribe píxeles RGB565 en endian nativo.

**Formato del archivo sin procesar:**
- Bytes 0–3: ancho de pantalla (`uint32_t` little-endian)
- Bytes 4–7: alto de pantalla (`uint32_t` little-endian)
- Bytes 8 en adelante: píxeles RGB565 en orden de filas (endian nativo), `width × height × 2` bytes en total

Use `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` para convertir archivos `.raw` en PNG y poder inspeccionarlos.

---

### Registro — `factory_log.h`

La macro `FACTORY_LOGD` es una puerta de compilación controlada por la opción de CMake `ENABLE_FACTORY_DEBUG_LOG`:

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` se llama como **primera instrucción** en `app_main()`. Silencia en tiempo de ejecución ocho etiquetas de controladores internos de ESP-IDF (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) para evitar que el parloteo de la pila SD contamine la salida serie, en especial en compilaciones de depuración donde el límite de registro de sdkconfig se eleva a INFO.

`ESP_LOGW` y `ESP_LOGE` **nunca se bloquean**: siempre se emiten, independientemente de `FACTORY_LOG_LEVEL`.

---

## Resumen del flujo de datos

```mermaid
flowchart LR
    subgraph Entradas
        BTN_HW["Botones físicos\nBTN1 / BTN2 / BTN3\nGPIO, activo-BAJO"]
        ENC_HW["Codificador rotatorio\nCuadratura PCNT"]
        TCH_HW["Táctil capacitivo\nFT6336U sobre I2C"]
        SD_HW["Tarjeta SD\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0 (BOOT)\nDisparo de instantánea"]
    end

    subgraph "Aplicación principal de fábrica (este módulo)"
        RESTORE["restore_otadata_from_backup()\nPrimera acción en app_main"]
        DISPATCH["dispatch_button()\nGestor de entrada unificado"]
        MENU_FSM["Máquina de estados del menú\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["Acciones de grabación OTA\naction_sd_update()\naction_sd_update_res()"]
        RENDER["Renderizado\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Salidas
        DISPLAY["Pantalla ILI9341\n240×320 RGB565 mediante SPI"]
        FLASH_OUT["SPI Flash\nParticiones OTA\nPartición ui_resources\nSector otadata"]
        BUZZER_OUT["Zumbador\nTono de respuesta al tacto"]
        SNAP_FILE["SD: snap###.raw\nArchivos de captura"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## Referencia de constantes clave

| Constante | Valor | Propósito |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección flash de los datos OTA activos (sector 1) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección del sector de copia de seguridad del bootloader |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela que valida la presencia de la copia de seguridad |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Archivo de origen de la actualización del firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Archivo de origen de la actualización de recursos |
| `MENU_START_Y` | `83` | Coordenada Y del primer elemento del menú |
| `MENU_ITEM_H` | `30` | Altura por elemento del menú en píxeles |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | Posición Y del mensaje de estado del pie de página |
| `BTN_CIRCLE_R` | `20` | Radio de los círculos de indicación de botones |
| `BTN_HINT_H` | `49` | Altura total de la barra de indicación de botones en píxeles |
| `MENU_MAX_ITEMS` | `8` | Máximo número de entradas del menú |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | Centro X de los círculos para BTN1 / BTN2 / BTN3 |

---

## Compilación y grabación

La aplicación de fábrica se compila por separado del firmware principal. Las herramientas de grabación se encuentran en [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md).

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**Banderas de funciones de CMake** (definidas en `Factory/CMakeLists.txt`):

| Bandera | Efecto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Habilita la salida de `FACTORY_LOGD` → `ESP_LOGI` (`FACTORY_LOG_LEVEL=1`) |
| `ENABLE_SNAPSHOT` | Compila la captura de pantalla de GPIO0 mediante `snapshot_check()` |

---

## Decisiones de diseño y restricciones

| Decisión | Justificación |
|---|---|
| `restore_otadata_from_backup()` se ejecuta antes de cualquier inicialización de hardware | Garantiza un estado seguro de apagado incluso si la pantalla no se inicializa correctamente |
| Búfer de pila de 1 KB para los bloques de lectura/escritura en la memoria flash | Sin asignación en el heap; seguro ante el peor caso de heap del ESP32 fragmentado en el contexto de fábrica |
| Los elementos de SD siempre son visibles, independientemente de la detección de archivos | El operador puede insertar una tarjeta SD después de entrar en recuperación sin volver a ejecutar la detección |
| El objetivo táctil ocupa todo el ancho de la columna (80 px), no el círculo dibujado (40 px) | Es más fácil de tocar con precisión bajo estrés o sin una colocación precisa del dedo |
| Temporizador no bloqueante de `button_wait_press(100ms)` | Mantiene receptiva la consulta del codificador: un bloqueo más largo descartaría los pulsos del codificador |
| Renombrar el archivo de origen a `.ok` / `.bad` tras la grabación | Permite al operador distinguir un archivo de actualización ya usado de uno nuevo sin necesidad de un PC |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` es obligatorio | La aplicación de fábrica escribe intencionadamente en la región de la partición previa; esta es una herramienta de recuperación privilegiada |
| El ruido de la SD se silencia en tiempo de ejecución mediante `factory_log_silence_sd_stack()` | Las compilaciones de depuración elevan el límite de registro de sdkconfig a INFO, lo que hace que la pila SD sea verbosa; silenciarla mantiene la salida de registro de fábrica centrada en la lógica de recuperación |
