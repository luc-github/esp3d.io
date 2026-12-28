---
title: "Factory — Acciones de actualización de flash SD"
---

# Factory — Acciones de actualización de flash SD

## Introducción

`factory_update_actions_sd_flash` es el submódulo de la aplicación de
recuperación de fábrica responsable de **grabar el firmware y los recursos de la
UI desde una tarjeta SD en la memoria flash interna**. Proporciona tres
funciones que forman el núcleo de la ruta de actualización basada en SD:

| Función | Propósito |
|---|---|
| `probe_sd_files` | Análisis no destructivo de la SD — detecta qué archivos de actualización están presentes |
| `action_sd_update` | Graba `esp3dfw.bin` desde la SD en una partición de aplicación OTA con nombre |
| `action_sd_update_res` | Graba `ui_resources.bin` desde la SD en la partición de datos `ui_resources` |

Estas funciones son independientes de la placa: la misma lógica se replica
dentro del `Factory/main/main.c` de cada placa, y entre variantes solo difieren
la inclusión del controlador de pantalla y algunas constantes de diseño
específicas de cada placa.

---

## Contexto en la aplicación de fábrica

La aplicación de recuperación de fábrica es una aplicación ESP-IDF independiente
almacenada en una partición `factory` dedicada. Se accede a ella desde el
bootloader personalizado (placas con un botón físico de recuperación) o mediante
el disparador de software `[ESP444]FACTORY` del firmware principal. Consulte
[factory_app_entry.md](factory_app_entry.md) para conocer el punto de entrada
completo de la aplicación de fábrica y
[factory_update_actions_otadata.md](factory_update_actions_otadata.md) para el
paso de restauración de datos OTA que se ejecuta antes de que se muestre el
menú.

```mermaid
graph TD
    subgraph "Aplicación de fábrica"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{El usuario selecciona una acción}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph "factory_update_actions_sd_flash - este módulo"
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### Posición del módulo en la jerarquía de fábrica

```mermaid
graph TD
    FA["Factory_Application_&_Bootloader"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ este módulo"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

Módulos hermanos:

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  restaura la copia de seguridad de los datos OTA en el arranque, de modo que un
  corte de alimentación desde el modo de recuperación vuelva a la partición de
  aplicación correcta.
- [`factory_update_actions.md`](factory_update_actions.md) — módulo padre;
  descripción general que cubre los tres submódulos de acciones de actualización
  en conjunto.

---

## Descripción general del componente

### `probe_sd_files`

Monta la tarjeta SD, intenta abrir cada archivo de actualización esperado y
establece las banderas globales `sd_has_fw` / `sd_has_res`. Estas banderas son
leídas por `draw_sd_indicators()` (parte de [factory_visual_feedback](factory_menu_system.md)
) para mostrar u ocultar las etiquetas "FW" y "RES" en la cabecera del menú.

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- error --> Z([return - los indicadores siguen en false])
    B -- ok --> C{fopen esp3dfw.bin}
    C -- encontrado --> D[sd_has_fw = true\nfclose]
    C -- no encontrado --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- encontrado --> G[sd_has_res = true\nfclose]
    F -- no encontrado --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**Puntos de llamada:**
- `app_main` — se llama una sola vez durante la inicialización, antes de la
  primera `draw_menu`.
- `action_sd_update` (ruta de error) — se llama después de un intento de grabación
  fallido para que el menú redibujado refleje el estado actual de la SD (el
  renombrado a `.bad` habrá eliminado el `.bin` original).
- `action_sd_update_res` (ruta de error) — el mismo motivo.

---

### `action_sd_update`

Graba un binario de firmware desde la tarjeta SD en una partición de aplicación OTA
con nombre concreto mediante la API OTA de ESP-IDF. La etiqueta de la partición de
destino la pasa quien llama (`"app0"` o `"app1"`), lo que permite que la misma función
atienda a las dos entradas del menú.

#### Grabación de firmware — ruta feliz

```mermaid
sequenceDiagram
    participant M as Despacho de menú
    participant U as action_sd_update
    participant SD as Tarjeta SD
    participant OTA as ESP-IDF OTA API
    participant DISP as Pantalla (visual_feedback)
    participant SNAP as Instantánea (ENABLE_SNAPSHOT)

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - obtener fw_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop Cada bloque de 1024 bytes hasta que written == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len bytes
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent) [al cambiar el porcentaje]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "¡Éxito! Reiniciando...")
    U->>SNAP: snapshot_check()
    U->>SD: renombrar esp3dfw.bin → esp3dfw.ok
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### Grabación de firmware — Rutas de fallo

```mermaid
flowchart TD
    A([action_sd_update]) --> B{¿Se encontró la partición?}
    B -- No --> ERR1[show_status\n¡No se encontró la partición!]
    B -- Sí --> C{¿sdcard_mount OK?}
    C -- No --> ERR2[show_status\n¡No hay tarjeta SD!]
    C -- Sí --> D{¿fopen esp3dfw.bin OK?}
    D -- No --> ERR3[show_status\n¡No hay esp3dfw.bin en la SD!]
    D -- Sí --> E{¿0 < fw_size ≤ tamaño de la parte?}
    E -- No --> ERR4[show_status\n¡Tamaño de firmware no válido!]
    E -- Sí --> F{¿esp_ota_begin OK?}
    F -- No --> ERR5[show_status\n¡Error al iniciar OTA!]
    F -- Sí --> G[Bucle de fragmentos]
    G --> H{¿Se han escrito todos los fragmentos?}
    H -- error de lectura --> FAIL
    H -- error de escritura --> FAIL
    H -- Sí --> I{¿esp_ota_end OK?}
    I -- No --> FAIL
    I -- Sí --> J{¿set_boot_partition OK?}
    J -- No --> FAIL
    J -- Sí --> K["renombrar → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["renombrar → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

Graba un binario de recursos de la interfaz desde la tarjeta SD en la partición
DATA `ui_resources`. Esta ruta utiliza la API de particiones sin procesar
(`esp_partition_erase_range` + `esp_partition_write`) porque `ui_resources` es
una partición DATA, no una partición de aplicación OTA, y no tiene metadatos de
integridad OTA.

#### Grabación de recursos — Ruta correcta

```mermaid
sequenceDiagram
    participant M as Despacho de menú
    participant U as action_sd_update_res
    participant SD as Tarjeta SD
    participant PART as ESP-IDF Partition API
    participant DISP as Pantalla (visual_feedback)
    participant SNAP as Instantánea (ENABLE_SNAPSHOT)

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - leer la cabecera de compilación
    Note over U: Validar el valor mágico 'ESP3' + registrar la cadena de variante<br/>(solo advertencia, no se aborta si no coincide)
    U->>SD: fseek(0, SEEK_END) / ftell - obtener res_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Cada bloque de 1024 bytes hasta que written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len bytes
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent) [al cambiar el porcentaje]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "¡Listo! Reiniciando...")
    U->>SNAP: snapshot_check()
    U->>SD: renombrar ui_resources.bin → ui_resources.ok
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## Protocolo de archivos SD

El módulo define un protocolo de renombrado determinista que sirve como
marcador persistente del resultado y sobrevive a cualquier reinicio posterior:

```mermaid
stateDiagram-v2
    [*] --> Present : Archivo colocado en la tarjeta SD

    state "esp3dfw.bin presente" as Present
    state "Grabación en curso" as InProgress
    state "esp3dfw.ok - éxito" as OK
    state "esp3dfw.bad - fallo" as BAD

    Present --> InProgress : action_sd_update llamado
    InProgress --> OK : Grabación correcta\nrenombrar .bin → .ok
    InProgress --> BAD : Grabación fallida\nrenombrar .bin → .bad

    OK --> Present : El usuario renombra .ok → .bin\n(reintento manual)
    BAD --> Present : El usuario renombra .bad → .bin\n(reintento manual)
```

La misma máquina de estados se aplica a `ui_resources.bin / .ok / .bad`.

### Nombres de archivo definidos

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### Justificación del protocolo

| Propiedad | Beneficio |
|---|---|
| **Seguridad de reentrada** | Tras un reinicio en la aplicación de fábrica, el archivo `.bin` está ausente, por lo que no se produce una nueva grabación automática |
| **Visibilidad post mortem** | Un técnico puede revisar la tarjeta SD para determinar el resultado de la última grabación sin registros UART |
| **Reintento manual** | Renombrar `.bad` → `.bin` en un equipo anfitrión pone en cola un reintento sin volver a copiar el binario original |

---

## Validación de la cabecera de compilación (solo recursos)

`action_sd_update_res` lee los primeros 16 bytes de `ui_resources.bin` antes
de cualquier borrado:

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

La cadena de variante (escrita por `generate_resources.py` desde que se
introdujo la cabecera) codifica la combinación de tipo de firmware y
transporte. Una discrepancia entre la variante del binario y la configuración
de la placa de destino se registra como advertencia, pero **no** aborta la
grabación; esto preserva la compatibilidad con binarios antiguos anteriores a
la cabecera.

> Consulte [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para obtener la
> especificación completa del formato binario y el pipeline de
> `generate_resources.py`.

---

## Decisiones de diseño clave

### Búfer de pila fijo de 1024 bytes — sin asignación en el heap

```c
uint8_t buf[1024];
```

Ambas funciones de grabación utilizan un búfer de fragmento fijo de 1024 bytes asignado en la
pila. Esto es intencionado:

- La aplicación de recuperación de fábrica se ejecuta sin las pilas LVGL, WiFi ni BT: el heap es
  mayor que en el firmware de producción, pero sigue siendo limitado y potencialmente
  fragmentado tras montar la SD.
- Un fallo de `malloc` a mitad de la grabación dejaría la partición en un estado de escritura a
  medio completar, sin ninguna vía de recuperación controlada.
- 1024 bytes está dentro del límite seguro de búfer de pila de todo el proyecto (consulte
  [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

### API OTA frente a escritura directa en la partición

| Partición de destino | API utilizada | Motivo |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | Las particiones de app necesitan metadatos de integridad OTA para el seguimiento de reversión de ESP-IDF |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | Partición DATA: sin metadatos OTA, la escritura directa es correcta y más sencilla |

### Integración de instantáneas

Cuando se compila con `ENABLE_SNAPSHOT`, ambas funciones de grabación llaman a
`snapshot_check()` en tres puntos:

1. Inmediatamente después de `draw_flashing_screen()` — captura el estado inicial de la pantalla.
2. Dentro del bucle de fragmentos, una vez por cada cambio de punto porcentual (`s_flash_last_percent`
   almacena en caché el último valor, de modo que un redibujado completo tras una instantánea sea
   coherente con el progreso real en el momento de la instantánea).
3. Después de `draw_result()` — captura la pantalla final de éxito o de fracaso.

La marca `s_snap_in_flash` indica al subsistema de instantáneas qué diseño de pantalla
redibujar durante una captura (`draw_flashing_screen` + `draw_progress` frente a
`draw_menu`).

> Consulte [factory_snapshot.md](factory_snapshot.md) para conocer el mecanismo
> completo de instantáneas.

---

## Dependencias

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["factory_snapshot (ENABLE_SNAPSHOT)"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## Notas específicas de cada placa

Las tres funciones son **idénticas en su lógica** en todas las placas. Las
diferencias entre placas se limitan a:

- El `#include` del controlador de pantalla (`st7796.h`, `st7262.h`, `ili9341.h`, etc.)
- Las constantes de diseño (`MENU_START_Y`, `FONT_WIDTH`, `BTN_CIRCLE_R`, etc.) que
  controlan únicamente las funciones auxiliares de retroalimentación visual, no la lógica de grabación.

Existe una precondición específica de una placa fuera de este módulo: en
**`esp32s3_8048_touch_lcd_7`**, el expander de E/S CH422G debe inicializarse y su
línea SD_CS (`EXIO3`) debe activarse **antes** de cualquier llamada a `sdcard_mount()`. Esto
se gestiona en `app_main` mediante `io_ch422g_configure()`, que se ejecuta después de que
`touch_init()` active el bus I2C compartido. Las funciones de este módulo llaman a
`sdcard_mount()` directamente y dependen de que dicha inicialización ya haya
tenido lugar.

### Placas compatibles

| Placa | Grabación de firmware | Grabación de recursos |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## Restricciones de seguridad en la grabación

### Permiso de escritura peligrosa

El `sdkconfig` de fábrica debe establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
`action_sd_update_res` llama a `esp_partition_erase_range`, que puede apuntar a direcciones de flash
que la política predeterminada `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` de ESP-IDF
rechazaría. Esto es intencionado: la aplicación de fábrica es una herramienta de
recuperación privilegiada con autoridad explícita para gestionar la flash.

### `OTADATA_BACKUP_OFFSET` y los límites de partición

El sector de copia de seguridad de los datos OTA (escrito por `esp444.cpp` del firmware principal) se
sitúa en la región located por debajo de la tabla de particiones. La ruta de grabación de firmware no
debe solaparse con esta región. `OTADATA_BACKUP_OFFSET` (0xB000) y `OTADATA_OFFSET`
(0x10000) se definen bastante por debajo de la primera partición de aplicación y se
mantienen sincronizados entre esta aplicación de fábrica y el firmware principal. Al portar a una
placa nueva, verifique que ambos valores sigan siendo válidos para el diseño de flash de destino.

### Registro durante la grabación

El registro de fábrica utiliza la macro `FACTORY_LOGD` de `factory_log.h`. La pila SD
(FatFS/SDMMC) se silencia mediante `factory_log_silence_sd_stack()`, que se llama en
`app_main` para reducir el ruido del UART durante la visualización del progreso de la grabación. Los valores de la memoria dinámica de depuración
se registran al entrar en la grabación y después de montar la SD mediante `esp_get_free_heap_size()`
con fines de diagnóstico.

> Consulte [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) para conocer la convención general
> de registro. `FACTORY_LOGD` es una adaptación en C puro del mismo
> patrón utilizado en el firmware principal.

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | Punto de entrada de la aplicación de fábrica (`app_main`): inicialización de hardware y arranque del menú |
| [factory_update_actions.md](factory_update_actions.md) | Módulo principal: todas las acciones de actualización reunidas |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Restauración de la copia de seguridad de los datos OTA antes del menú |
| [factory_menu_system.md](factory_menu_system.md) | Dibujo del menú, navegación e indicadores de SD |
| [factory_sdcard.md](factory_sdcard.md) | Implementación del montaje / desmontaje de la tarjeta SD |
| [factory_snapshot.md](factory_snapshot.md) | Captura de instantáneas de pantalla en la SD (función de depuración) |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato binario de `ui_resources` y flujo de compilación |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Utilidades de grabación en el host (`flash_factory.py`, `flash_all.py`) |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Restricciones de memoria y fragmentación |
