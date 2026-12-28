---
title: "Acciones de actualización de fábrica"
---

# Acciones de actualización de fábrica

## Descripción general

El módulo `factory_update_actions` implementa las **operaciones de recuperación y actualización** que ejecuta la aplicación de la partición de fábrica. Es el núcleo operativo del menú de recuperación: graba nuevo firmware o recursos de la interfaz desde una tarjeta SD, alterna entre las particiones de aplicación OTA y restaura el sector de datos OTA, de modo que un ciclo de alimentación desde el entorno de recuperación siempre reanude la ranura de aplicación correcta.

Este módulo se ejecuta en todas las variantes de placa compatibles. La lógica es **idéntica en todas las placas**; solo difieren entre implementaciones los includes del controlador de pantalla y las constantes de escala del diseño (`FONT_WIDTH`, `BTN_CIRCLE_R`, `SCREEN_WIDTH`). Cada placa aloja su propia copia en `boards/<board>/Factory/main/main.c`.

### Posición en la aplicación de fábrica

La aplicación de fábrica es una aplicación ESP-IDF independiente almacenada en una partición flash dedicada `factory`, totalmente separada del firmware principal e independiente de LVGL. La jerarquía de módulos dentro de la aplicación factory es:

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## Arquitectura

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(startup - before anything else)"]
    Probe["probe_sd_files\n(refresh SD availability flags)"]
    Menu["factory_menu_system\n(user selection)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(firmware flash)"]
    SDres["action_sd_update_res\n(resources flash)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["SD Card\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n(ENABLE_SNAPSHOT únicamente)"]

    AppMain -->|"primera llamada"| Restore
    AppMain -->|"menú listo"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"opcional"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"opcional"| Snapshot
    Restore --> FlashAPI
```

---

## Submódulos

El módulo se divide en tres áreas funcionales, cada una documentada con todo detalle por separado.

### 1. [Copia de seguridad y restauración de datos OTA](factory_update_actions_otadata.md)

Implementa **`restore_otadata_from_backup`**. Se llama una sola vez al inicio — antes de la inicialización de la pantalla, la SD o el menú — y lee una copia de seguridad del sector de datos OTA del ESP32 desde una dirección flash reservada anterior a la tabla de particiones (`0xB000`), la valida con un número mágico de 32 bits (`0xAA55AA55`) y la vuelve a escribir en la ubicación real de los datos OTA (`0x10000`/`0x11000`). Esto garantiza que, al reiniciar la alimentación desde el entorno de recuperación, se reanude la ranura correcta de la aplicación principal sin intervención del usuario.

Aspectos destacados:
- La copia de seguridad la **escribe el firmware principal** (en `esp444.cpp`) antes de cambiar la partición de arranque a `factory`.
- Requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque `0xB000` está por debajo de la primera entrada de la tabla de particiones.
- Tras una restauración correcta, el sector de copia de seguridad se borra de inmediato para evitar restauraciones repetidas en arranques posteriores.
- Devuelve `false` (no hace nada) cuando no hay ninguna copia de seguridad válida: los arranques en frío normales se omiten silenciosamente.

### 2. [Operaciones de grabación desde la tarjeta SD](factory_update_actions_sd_flash.md)

Implementa **`probe_sd_files`**, **`action_sd_update`** y **`action_sd_update_res`**.

- **`probe_sd_files`** — Monta la tarjeta SD y comprueba la existencia de `esp3dfw.bin` y `ui_resources.bin`. Establece los indicadores booleanos `sd_has_fw` y `sd_has_res` que el menú utiliza para mostrar u ocultar los indicadores de disponibilidad de la SD. Se llama al inicio y después de volver de cualquier actualización fallida.

- **`action_sd_update(target_label)`** — Grabación OTA completa del firmware: abre `esp3dfw.bin`, valida el tamaño del archivo frente a la partición de destino, llama a `esp_ota_begin` → repite `esp_ota_write` en bloques de 1 KB (actualizando `draw_progress` en cada iteración) → llama a `esp_ota_end`, establece la partición de arranque, renombra el archivo a `esp3dfw.ok` y reinicia. Ante cualquier fallo, aborta mediante `esp_ota_abort` y renombra a `esp3dfw.bad`.

- **`action_sd_update_res`** — Grabación de la partición de recursos: abre `ui_resources.bin`, lee su cabecera de compilación de 16 bytes (`"ESP3"` + cadena de variante de 12 caracteres) para registrar discrepancias de variante, borra toda la partición de datos `ui_resources` y después escribe en bloques de 1 KB mediante `esp_partition_write`. Si tiene éxito, renombra a `ui_resources.ok` y reinicia; si falla, renombra a `ui_resources.bad`.

### 3. [Partición de arranque y despacho de acciones](factory_update_actions_dispatch.md)

Implementa **`boot_partition`**, **`action_boot_partition`** y **`execute_selected_action`**.

- **`boot_partition(label)`** — Ayudante de bajo nivel: localiza una partición por etiqueta con `esp_partition_find_first`, llama a `esp_ota_set_boot_partition` y después a `esp_restart`.

- **`action_boot_partition(label)`** — Envoltura de la interfaz: muestra una línea de estado (por ejemplo, "Booting app0…"), llama a `boot_partition` y muestra un error mediante `show_status` si no se encuentra la partición.

- **`execute_selected_action`** — El switch central de despacho: lee el valor `menu_action_t` del elemento de menú seleccionado y dirige a la función de acción correcta.

---

## Enumeración `menu_action_t`

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` y `MENU_ACTION_SD_UPDATE_APP1` solo se muestran cuando `esp_partition_find_first` detecta la partición `app1` en tiempo de ejecución.

---

## Constantes clave

| Constante | Valor | Propósito |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección real del sector de datos OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Unidad de borrado de flash |
| `OTADATA_ENTRY_SIZE` | `32` bytes | Tamaño de una entrada de datos OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección de la copia de seguridad anterior a la tabla de particiones |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento dentro del sector de copia de seguridad para la palabra mágica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valida que exista una copia de seguridad real |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario de firmware en la SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Destino de renombrado en caso de éxito |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Destino de renombrado en caso de error |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario de recursos en la SD |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Destino de renombrado en caso de éxito |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Destino de renombrado en caso de error |

> ⚠️ `OTADATA_BACKUP_OFFSET` debe coincidir exactamente con el valor utilizado en el firmware principal (`esp444.cpp`). Una discrepancia impide de forma silenciosa que la restauración funcione.

### Entrada sdkconfig requerida

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

La aplicación de fábrica escribe intencionadamente en direcciones de memoria flash situadas por debajo de la tabla de particiones (`0xB000`). Esta marca es obligatoria para que la restauración de datos OTA funcione.

---

## Diagramas de flujo de actualización

### Grabación del firmware (`action_sd_update`)

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as Tarjeta SD (sdcard_mount / fopen)
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: Seleccione "SD → app0" o "SD → app1"
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop Bloques de 1 KB hasta EOF
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### Grabación de recursos (`action_sd_update_res`)

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as tarjeta SD
    participant P as partición ui_resources
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - registra "ESP3" + etiqueta de variante
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop bloques de 1 KB hasta EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### Restauración de datos OTA (`restore_otadata_from_backup`)

```mermaid
flowchart TD
    A[app_main se inicia] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{¿magic ==\n0xAA55AA55?}
    C -->|No / error de lectura| Z[return false - se omite la restauración]
    C -->|Sí| D["Leer entry1 @ 0xB000\nLeer entry2 @ 0xB020\n(32 bytes cada uno)"]
    D --> E{¿Ambas entradas\nson todo 0xFF?}
    E -->|Sí - OTA tenía los valores predeterminados de fábrica| F[Omitir la escritura de la partición]
    E -->|No| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\nBorrar copia de seguridad"]
    I --> J[return true]
```

---

## Variantes de placa

Todas las placas compatibles comparten la misma lógica de actualización. Las diferencias se limitan a la inclusión del controlador de la pantalla y a una llamada de inicialización del expander de E/S para la selección de chip de la tarjeta SD:

| Placa | Controlador LCD | SD CS | Notas |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | Funciones principales presentes; elementos de la ranura `app1` ocultos (una sola ranura) |
| `esp32_3248s035c` | ST7796 | GPIO | Módulo completo |
| `esp32_3248s035r` | ST7796 | GPIO | Módulo completo |
| `esp32s3_4827s043c` | ILI9485 | GPIO | Módulo completo |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | Se requiere inicializar el expander de E/S CH422G I²C antes de cualquier acceso a la SD |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | Módulo completo |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | Módulo completo |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | Módulo completo |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | Módulo completo |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | Módulo completo |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | Módulo completo + hook personalizado del bootloader |

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Submódulo: copia de seguridad y restauración de datos OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Submódulo: operaciones de grabación del firmware y de los recursos en la tarjeta SD |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Submódulo: gestión de la partición de arranque y despacho de acciones |
