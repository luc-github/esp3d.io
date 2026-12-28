---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## Descripción general

La **aplicación de fábrica PiBot Pendant v1.0** es un firmware de recuperación independiente que se ejecuta desde una partición flash dedicada `factory`, completamente independiente de las particiones OTA de la aplicación principal. Proporciona un menú de recuperación navegable mediante pantalla táctil y botones que permite a los usuarios:

- **Arrancar** en las particiones OTA `app0` o `app1`
- **Grabar firmware** desde una tarjeta SD (`esp3dfw.bin`) en una partición OTA mediante la API OTA de ESP-IDF
- **Grabar recursos de UI** desde una tarjeta SD (`ui_resources.bin`) en la partición `ui_resources`
- **Restaurar otadata** desde una copia de seguridad escrita por el bootloader, de modo que un apagado durante la recuperación devuelva siempre a la partición OTA activa con anterioridad

Este módulo es intencionadamente mínimo —utiliza controladores C ligeros y autónomos (sin LVGL, sin el framework esp3d) y se comunica directamente con el hardware para mantener la partición de recuperación pequeña y fiable.

> **Módulos relacionados:**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — el bootloader personalizado que detecta una pulsación mantenida del botón de entrada en recuperación, hace una copia de seguridad y borra `otadata`, y salta a esta aplicación de fábrica
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — el BSP del firmware principal (basado en LVGL); comparte el mismo hardware, pero es un firmware aparte, completo y con todas las funciones

---

## Descripción general de la arquitectura

```mermaid
flowchart TD
    BL["Bootloader personalizado\n(pibot_pendant_v1_0_bootloader)"]
    FA["App de fábrica - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["Capa de pantalla\npibot_pendant_v1_0_factory_app_display"]
    INPUT["Capa de entrada\npibot_pendant_v1_0_factory_app_input"]
    STOR["Capa de almacenamiento\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Herramientas Python\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"BTN3 mantenido pulsado al arrancar:\ncopia de seguridad de otadata → salto"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"despliegue mediante esptool\n(desarrollo / producción)"| FA
```

### Contexto de la distribución de particiones

```mermaid
block-beta
    columns 1
    block:FLASH["Flash SPI del ESP32 (8 MB)"]:1
        BL2["Cargador de arranque  0x0001000"]
        BK["Respaldo de otadata (sin procesar)  0x000B000"]
        PT["Tabla de particiones  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

La partición `factory` se encuentra en `0x7A0000` en la distribución de 8 MB. En cada entrada en el modo de recuperación, el bootloader personalizado:
1. Lee ambas entradas de `otadata` y las copia de forma literal en `0xB000` (un sector sin formato fuera de todas las particiones), sellado con la palabra mágica `0xAA55AA55`
2. Borra `otadata` para evitar que la ROM cargue una aplicación OTA antes de que la aplicación de fábrica pueda restaurarla
3. Salta a la partición `factory`

Al arrancar, `app_main` **restaura inmediatamente** `otadata` desde la copia de seguridad antes de inicializar ningún hardware, por lo que un ciclo de alimentación desde el menú de recuperación siempre vuelve a la última partición OTA conocida como buena.

---

## Estructura del submódulo

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["Módulo de aplicación de fábrica"]
        MAIN["Aplicación principal\nmain.c\n─────────────────\nSistema de menús\nAcciones de flash OTA\nRestauración de Otadata\nCaptura de instantánea"]
        DISP["Pantalla\ngfx.c · ili9341.c\n─────────────────\nControlador SPI ILI9341\nCapa GFX de software\nCanal de instantáneas"]
        INPUT["Controladores de entrada\nbuttons.c · encoder.c\ntouch.c\n─────────────────\nBotones antirrebote\nCodificador PCNT\nTáctil FT6336U I²C"]
        STOR["Almacenamiento\nsdcard.c\n─────────────────\nMontaje/desmontaje SD SPI\nEscritura de partición OTA"]
        TOOLS["Herramientas Python\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\nFlasheo · Generación de fuentes\nConversión de instantáneas"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| Submódulo | Archivos fuente | Documentación |
|---|---|---|
| **Aplicación principal** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **Pantalla** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **Controladores de entrada** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **Almacenamiento** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Herramientas de Python** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## Flujo de inicio de la aplicación

```mermaid
sequenceDiagram
    participant BL as Bootloader personalizado
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as Pantalla ILI9341
    participant SD as Tarjeta SD

    BL->>FLASH: Lee otadata, escribe el respaldo en 0xB000 + número mágico 0xAA55AA55
    BL->>FLASH: Borra otadata (ambos sectores)
    BL->>APP: Salta a la partición de fábrica

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: Lee 0xB000, comprueba el número mágico,<br/>restaura las entradas, borra el respaldo
    APP->>DISP: ili9341_init() → retroiluminación activada
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → sondeo de archivos FW + RES
    APP->>DISP: draw_menu()

    loop Bucle principal de eventos
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## Menú de recuperación

El menú se construye dinámicamente al inicio en función de las particiones flash detectadas y del contenido de la tarjeta SD:

| Elemento del menú | Se muestra cuando | Acción |
|---|---|---|
| **Boot app0** | Siempre | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Boot app1** | Existe la partición `app1` | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | Siempre | Grabar `esp3dfw.bin` desde la SD en `app0` mediante la API OTA |
| **SD → app1** | Existe la partición `app1` | Grabar `esp3dfw.bin` desde la SD en `app1` mediante la API OTA |
| **SD → resources** | Siempre | Grabar `ui_resources.bin` desde la SD en la partición `ui_resources` |

### Modelo de navegación

```mermaid
flowchart LR
    BTN1["BTN1 ▲ Arriba"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ Abajo"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ Seleccionar"] --> Execute["execute_selected_action()"]
    ENC_CW["Codificador CW"] --> MoveUp
    ENC_CCW["Codificador CCW"] --> MoveDown
    TOUCH["Toque en la barra de botones virtuales"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### Ciclo de vida de los archivos SD

| Archivo SD | Propósito | Si tiene éxito | Si falla |
|---|---|---|---|
| `esp3dfw.bin` | Binario de firmware | Renombrado → `esp3dfw.ok` | Renombrado → `esp3dfw.bad` |
| `ui_resources.bin` | Paquete de recursos de la interfaz | Renombrado → `ui_resources.ok` | Renombrado → `ui_resources.bad` |

El enfoque de renombrado proporciona una pista de auditoría clara: tras una grabación correcta, el archivo original se conserva con la extensión `.ok`, por lo que volver a insertar la misma tarjeta SD no provoca accidentalmente otra grabación.

---

## Decisiones de diseño clave

### Sin LVGL / Sin framework esp3d
La aplicación de fábrica utiliza una capa GFX de software autónoma (`gfx.c`) que escribe filas de píxeles directamente en el ILI9341 mediante sondeo SPI. Esto mantiene pequeña la partición de fábrica y evita cualquier dependencia de la infraestructura de tareas de LVGL, que consume mucha memoria heap.

### Protocolo de copia de seguridad y restauración de otadata
El bootloader hace una copia de seguridad de `otadata` en un sector de flash en bruto en `0xB000` (entre el final del bootloader y la tabla de particiones, fuera de todas las entradas de partición) y la marca con la palabra mágica `0xAA55AA55`. La aplicación de fábrica lee esta copia al iniciarse y restaura `otadata` antes de hacer nada más. Se mantienen dos invariantes:
- **Seguridad ante cortes de alimentación:** un ciclo de alimentación durante la recuperación vuelve a la partición OTA correcta porque `otadata` se restaura en las primeras líneas de `app_main`
- **Restauración única:** tras restaurar, el sector de copia de seguridad se borra de inmediato para que un arranque en frío posterior en la aplicación de fábrica no la restaure dos veces

> ⚠️ `OTADATA_BACKUP_OFFSET` (`0xB000`) debe ser **idéntico** en `main.c` y en `hooks.c`. Al portar a una placa nueva, recalcule este valor según el tamaño del nuevo bootloader y actualice ambos archivos a la vez.

### Indicador de seguridad de flash
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` debe estar definido en el `sdkconfig` de fábrica. La aplicación de fábrica borra el sector de copia de seguridad `0xB000`, una dirección por debajo de la primera entrada de partición, lo que ESP-IDF rechaza de forma predeterminada. Esto es intencional: la aplicación de fábrica es una herramienta de recuperación privilegiada que gestiona la flash directamente.

### Captura de instantáneas (`ENABLE_SNAPSHOT`)
Cuando se compila con `ENABLE_SNAPSHOT`, pulsar GPIO0 (el botón BOOT físico) captura el estado actual de la pantalla en un archivo `.raw` en la tarjeta SD. La capa `gfx.c` escribe todas las llamadas de dibujo a la vez en la pantalla y en el archivo de captura abierto (fila por fila a medida que se dibuja), lo que permite capturar pantallas durante una operación de grabación. La herramienta Python complementaria `snap2png.py` convierte `.raw` → `.png` para su revisión. Consulte [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) para más detalles sobre el formato del archivo.

### Grabación del firmware en bloques de 1 KB
La lectura y la escritura de la flash se realizan en bloques estáticos de 1024 bytes (`uint8_t buf[1024]`). Esto limita el uso de la pila, evita alcanzar los límites de transferencia única del DMA SPI y permite mostrar el progreso de forma incremental.

---

## Referencia de asignación de pines de hardware

Todas las asignaciones de pines están definidas en `hw_config.h` (específico de cada placa, referenciado por todos los controladores). Asignaciones clave para el PiBot Pendant v1.0:

| Grupo de señales | Pines | Controlador |
|---|---|---|
| TFT SPI (ILI9341) | `TFT_MOSI`, `TFT_CLK`, `TFT_CS`, `TFT_DC`, `TFT_LED` | `ili9341.c` |
| SPI de la tarjeta SD | `SD_MOSI`, `SD_MISO`, `SD_CLK`, `SD_CS` | `sdcard.c` |
| Codificador rotatorio | `ENCODER_A_PIN`, `ENCODER_B_PIN` | `encoder.c` (PCNT) |
| Botones pulsadores | `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | `buttons.c` (activo en bajo, con pull-up) |
| I²C táctil | `TOUCH_SDA_PIN`, `TOUCH_SCL_PIN` | `touch.c` (FT6336U, sondeo) |
| Zumbador | `BUZZER_PIN` | `buzzer.c` (onda cuadrada bit-bang) |
| Disparador de instantánea | `GPIO_NUM_0` (botón BOOT) | `main.c` (solo `ENABLE_SNAPSHOT`) |

---

## Gráfico de dependencias de componentes

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nControlador de pantalla SPI"]
    GFX["gfx.c\nSoftware GFX + instantánea"]
    BTN["buttons.c\nGPIO con antirrebote"]
    ENC["encoder.c\nCuadratura PCNT"]
    TCH["touch.c\nSondeo I²C FT6336U"]
    BUZ["buzzer.c\nOnda cuadrada bit-bang"]
    SDC["sdcard.c\nMontaje VFS FAT SPI"]
    LOG["factory_log.h\nCompuerta de registro en tiempo de compilación"]
    HW["hw_config.h\nDefiniciones de pines"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## Documentación relacionada

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Hooks de bootloader personalizados: `is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP del firmware principal: LVGL, sistema completo de eventos de control, pila de controladores de producción
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — Notas de diseño de fábrica y detalles de la distribución de particiones
