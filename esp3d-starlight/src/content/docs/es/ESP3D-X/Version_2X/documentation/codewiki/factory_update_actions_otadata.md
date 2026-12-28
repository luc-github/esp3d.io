---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## Descripción general

El módulo `factory_update_actions_otadata` implementa el **mecanismo de copia de seguridad y restauración de la partición de datos OTA** que utiliza la aplicación de recuperación de fábrica. Su único punto de entrada, `restore_otadata_from_backup()`, se ejecuta como **operación absolutamente primera** dentro de `app_main()` — antes de la inicialización de la pantalla, antes de cualquier controlador de hardware, antes de cualquier otra lógica de recuperación — para garantizar que la selección de la partición de arranque del ESP32 se restaure de forma segura incluso si el usuario corta la alimentación inmediatamente después de entrar en el entorno de recuperación.

Este módulo es el lado receptor de un protocolo en dos partes cuyo lado emisor reside en el gestor de comandos `esp444.cpp` del firmware principal. Ambos lados deben usar **direcciones de flash idénticas y el mismo valor mágico**; cualquier discrepancia omite la restauración de forma silenciosa y deja el dispositivo bloqueado en la partición de fábrica.

> **Documentación relacionada**
> - Módulo padre: [factory_update_actions.md](factory_update_actions.md) — acciones de grabación en la SD y de arranque de partición que dependen de un otadata válido antes de ejecutarse
> - Módulo hermano: [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — operaciones de grabación de firmware/recursos en la SD
> - Módulo hermano: [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) — despacho de acciones del menú
> - Contraparte del bootloader: [custom_bootloader.md](factory_app.md) — el hook del bootloader del mando pibot que realiza una copia de seguridad equivalente en una fase aún anterior
> - Entrada de la app de fábrica: [factory_app_entry.md](factory_app_entry.md) — ciclo de vida completo de `app_main()` y orden de inicialización
> - Menú de fábrica: [factory_menu_system.md](factory_menu_system.md) — menú de recuperación que se ejecuta después de esta restauración
> - Documentación de fábrica del proyecto: `docs/Factory/`

---

## Posición en la arquitectura

```mermaid
graph TD
    FW["Firmware principal\nesp444.cpp - comando ESP444 FACTORY"]
    BACKUP["Hace una copia de seguridad de otadata → 0xB000\nBorra otadata → arranca en modo fábrica"]
    FACTORY_BOOT["La app de fábrica arranca\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["Menú de recuperación\nfactory_menu_system"]
    SD["Acciones de grabación en SD\nfactory_update_actions_sd_flash"]
    BOOT_ACT["Acción de partición de arranque\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

La restauración se ejecuta **de forma sincrónica e incondicional** al iniciar. Si no se encuentra ninguna copia de seguridad (no coincide la palabra mágica o todas las entradas son 0xFF), la función devuelve `false` y la aplicación de recuperación continúa con normalidad. Si se encuentra una copia de seguridad, se restablece el destino de arranque OTA original antes de que se produzca ninguna interacción con el usuario.

---

## Disposición de flash

Para comprender este módulo es necesario comprender el espacio de direcciones de flash sobre el que trabaja:

```mermaid
block-beta
    columns 1
    A["0x0000 - Cargador de arranque de segunda etapa"]
    B["~0x8000 - Fin del cargador de arranque (típico)"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  (sector de copia de seguridad - 4 KB)"]
    D["0xC000 - Tabla de particiones  (CONFIG_PARTITION_TABLE_OFFSET)"]
    E["0xD000 - Partición NVS  (primera partición de usuario)"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  (datos OTA - 2 × 4 KB de sectores)"]
    H["0x12000 - app0 / ranura OTA del firmware principal"]
```

| Constante | Valor | Propósito |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partición de datos OTA estándar de ESP-IDF (dos sectores de 4 KB) |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Un sector de flash = 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de una entrada de estado OTA (bytes) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sector de copia de seguridad — entre el final del bootloader y la tabla de particiones |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela que confirma que hay una copia de seguridad válida |

### Restricciones de ubicación

El sector de copia de seguridad en `0xB000` cumple los cuatro requisitos estrictos:

1. **Después del final del bootloader** — el bootloader de segunda etapa cabe dentro de `0x0000–0x8000` en todas las placas compatibles.
2. **Antes de la tabla de particiones** — `CONFIG_PARTITION_TABLE_OFFSET = 0xC000` en todos los sdkconfig de fábrica.
3. **Sin solapamiento con ninguna partición** — la primera partición (NVS) comienza en `0xD000`.
4. **Alineado a 4 KB** — `0xB000 % 0x1000 == 0` ✓

> ⚠️ **Al portar a una placa nueva:** vuelva a calcular `OTADATA_BACKUP_OFFSET` para la disposición de flash de destino. Actualice **tanto** `boards/<board>/Factory/main/main.c` **como** el firmware principal `esp444.cpp` con el mismo valor. Las dos copias deben ser idénticas.

---

## Configuración de compilación requerida

El sector de copia de seguridad `0xB000` está **por debajo de la primera partición registrada**. El controlador de flash de ESP-IDF aborta las escrituras en esas direcciones de forma predeterminada (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). El sdkconfig de fábrica debe permitirlo explícitamente:

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

Esto es intencional: la aplicación de fábrica es una **herramienta de recuperación privilegiada** que gestiona la memoria flash directamente, al margen de las restricciones habituales de la tabla de particiones. Ninguna aplicación de firmware principal de producción debería copiar este patrón.

---

## Función principal

### `restore_otadata_from_backup()`

**Firma** (idéntica en todas las placas):
```c
static bool restore_otadata_from_backup(void);
```

**Devuelve:** `true` si se encontró y restauró una copia de seguridad válida; `false` si no había ninguna copia de seguridad o las entradas estaban vacías.

**Llamada desde:** `app_main()` — la primera instrucción, antes de la pantalla, los controladores de hardware o cualquier otra inicialización.

### Flujo de datos paso a paso

```mermaid
flowchart TD
    START([Se inicia app_main]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read: palabra mágica\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\n¿Y la lectura es correcta?}

    MAGIC_CHECK -- "No" --> NO_BACKUP["Registro: no se encontró copia de seguridad\nreturn false"]
    MAGIC_CHECK -- "Sí" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read: entry1 (32 bytes @ 0xB000)\nesp_flash_read: entry2 (32 bytes @ 0xB020)"]
    READ_ENTRIES --> EMPTY_CHECK{¿Ambas entradas\nvalen 0xFF?}

    EMPTY_CHECK -- "Sí (copia de seguridad vacía)ridad vacía)" --> SKIP_WRITE["Registro: copia de seguridad vacía\nomitir escritura\ngoto clear_backup"]
    EMPTY_CHECK -- "No (datos válidos)os)" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region: sector 0 @ 0x10000\nesp_flash_erase_region: sector 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty: esp_flash_write entry1 → 0x10000\nif !entry2_empty: esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region: sector de copia de seguridad @ 0xB000\n(guardia de idempotencia - evita la doble restauración)"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main continúa\nflujo normal de recuperación"])
    DONE --> CONTINUE
```

### Notas de implementación

| Propiedad | Detalle |
|---|---|
| **Protección de idempotencia** | El sector de la copia de seguridad se **borra siempre** después de un intento de restauración, se hayan escrito datos o no. Esto evita una segunda restauración si se vuelve a entrar en la aplicación de fábrica sin que se haya escrito antes una nueva copia de seguridad. |
| **Restauración parcial** | Cada entrada OTA se escribe de forma individual solo si contiene datos distintos de 0xFF. Las placas con un único slot OTA (solo `app0`, sin `app1`) tendrán `entry2` vacía: se omite sin error. |
| **Sin asignación en el heap** | Todos los búferes (`entry1[32]`, `entry2[32]`) se asignan en la pila, en consonancia con las reglas de restricción de memoria del proyecto para objetivos embebidos ESP32. |
| **API de flash directa** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` usan `NULL` como identificador de chip (chip predeterminado) y operan sobre direcciones absolutas. Esto evita deliberadamente la API de particiones porque `0xB000` se encuentra fuera de todas las particiones registradas. |
| **Sin propagación de errores en la escritura** | Los valores devueltos por el borrado y la escritura después de la comprobación de la marca no se comprueban. En ese punto la pantalla no está inicializada, por lo que los errores no se pueden mostrar. Un fallo de escritura aquí es extremadamente improbable en una flash en buen estado y se detectaría implícitamente (el dispositivo no arrancaría la partición esperada). |

---

## Protocolo de copia de seguridad — secuencia de dos firmwares

```mermaid
sequenceDiagram
    participant User
    participant MainFW as Firmware principal (esp444.cpp)
    participant Flash
    participant FactoryApp as App de fábrica (restore_otadata_from_backup)

    User->>MainFW: [ESP444]Comando FACTORY recibido
    MainFW->>Flash: Leer entrada otadata 1 @ 0x10000 (32 bytes)
    MainFW->>Flash: Leer entrada otadata 2 @ 0x11000 (32 bytes)
    MainFW->>Flash: Escribir entrada 1 → 0xB000
    MainFW->>Flash: Escribir entrada 2 → 0xB020
    MainFW->>Flash: Escribir BACKUP_MAGIC (0xAA55AA55) → 0xB040
    MainFW->>Flash: Borrar sectores otadata (0x10000, 0x11000)
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: El dispositivo se reinicia en la partición de fábrica

    FactoryApp->>Flash: Leer magic @ 0xB040
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: Leer entry1 @ 0xB000, entry2 @ 0xB020
    FactoryApp->>Flash: Borrar otadata original (0x10000, 0x11000)
    FactoryApp->>Flash: Escribir entry1 → 0x10000
    FactoryApp->>Flash: Escribir entry2 → 0x11000
    FactoryApp->>Flash: Borrar sector de copia de seguridad @ 0xB000
    Note over FactoryApp: otadata restaurado al estado anterior a fábrica
    FactoryApp->>FactoryApp: Continuar → inicialización de pantalla → menú de recuperación
```

**Justificación del diseño:** restaurar otadata de forma temprana significa que, si el usuario corta la alimentación en cualquier momento durante la sesión de fábrica (antes de cualquier operación de grabación en la SD o de una selección explícita de la partición de arranque), el dispositivo se reiniciará en la partición OTA que estaba activa previamente. Sin esta restauración, el dispositivo entraría en un bucle en la aplicación de fábrica indefinidamente tras cualquier corte de alimentación.

---

## Relación con el bootloader personalizado

En la placa **pibot_pendant_v1_0** existe una capa adicional. El bootloader personalizado realiza una copia de seguridad equivalente cuando se mantiene pulsado el botón BOOT físico al encender, incluso antes de que ninguna aplicación tenga la oportunidad de ejecutarse:

```mermaid
graph LR
    BL["Bootloader personalizado\nhooks.c - backup_and_erase_otadata\nSe ejecuta si se mantiene pulsado el botón BOOT al encender"]
    FA["App de fábrica\nrestore_otadata_from_backup\nSe ejecuta sin condiciones al inicio de app_main"]

    BL -- "escribe la copia de seguridad en 0xB000\n(las mismas constantes, el mismo protocolo)" --> FA
    FA -- "restaura desde la copia de seguridad\nlimpia el sector de la copia de seguridad" --> DONE["otadata restaurado"]
```

- La ruta del bootloader personalizado cubre el caso en el que **el firmware principal no es arrancable** (por ejemplo, tras una grabación OTA fallida): la copia de seguridad se escribe en la etapa de bootloader, antes de que se ejecute ninguna aplicación.
- La restauración de la aplicación de fábrica se sigue llamando y encuentra la copia de seguridad que escribió el bootloader — el protocolo es idéntico en ambos casos.
- En todas las demás placas (sin botón físico / sin bootloader personalizado), la única ruta de entrada es el comando de software `[ESP444]FACTORY`, y el firmware principal escribe la copia de seguridad.

Consulte [custom_bootloader.md](factory_app.md) para obtener todos los detalles sobre los hooks del bootloader.

---

## Integración con `app_main()`

El orden de llamadas en `app_main()` está fijado por diseño. `restore_otadata_from_backup()` debe seguir siendo la **primera llamada**:

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

Si la restauración se aplazara hasta después de la inicialización de la pantalla o de la tarjeta SD, un corte de alimentación durante esas fases dejaría otadata en un estado borrado (arrancando a la aplicación de fábrica en cada encendido posterior).

---

## Cobertura de placas

La misma implementación de `restore_otadata_from_backup()` (idéntica a nivel de código fuente en todas las placas) se compila en la partición de fábrica de cada placa compatible. Las constantes del diseño de la memoria flash actualmente se comparten entre todas las placas:

| Placa | Chip | Pantalla de fábrica | Bootloader personalizado |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | No |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | No |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | No |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | No |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s070c` | ESP32-S3 | Panel RGB | No |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | No |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | No |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | No |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **Sí** |

---

## Resumen del manejo de errores

| Condición | Comportamiento |
|---|---|
| `esp_flash_read` falla al leer la palabra mágica | Registra una advertencia, devuelve `false` y continúa la app con normalidad |
| La palabra mágica no coincide (sin copia de seguridad) | Registra un mensaje de depuración, devuelve `false` y continúa la app con normalidad |
| Las dos entradas están a 0xFF (copia de seguridad vacía) | Registra una advertencia, omite la fase de escritura, borra igualmente el sector de la copia de seguridad, `goto clear_backup` |
| Una entrada a 0xFF y otra válida | Escribe solo la entrada no vacía; omite la otra |
| `esp_flash_erase_region` / `esp_flash_write` fallan | Los valores de retorno no se comprueban (la pantalla aún no está disponible para mostrar errores) |

---

## Lista de comprobación de la portabilidad

Cuando se añada una placa nueva o se cambie la distribución de la memoria flash:

- [ ] Recalcule `OTADATA_BACKUP_OFFSET` — verifique las cuatro restricciones de colocación (después del bootloader, antes de la tabla de particiones, sin solapamiento de particiones, alineado a 4 KB).
- [ ] Actualice `boards/<board>/Factory/main/main.c` con el nuevo desplazamiento.
- [ ] Actualice `main/core/commands/esp444.cpp` en el firmware principal con el **mismo** desplazamiento.
- [ ] Confirme `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` en el `sdkconfig` de fábrica de la placa.
- [ ] Si la placa tiene un bootloader personalizado, actualice `boards/<board>/Factory/custom_bootloader/hooks.c` con el mismo desplazamiento.
- [ ] Pruebe el ciclo completo: firmware principal → `[ESP444]FACTORY` → corte de alimentación en mitad de la sesión → el dispositivo se reinicia en la partición OTA que estaba activa originalmente (no en la partición de fábrica).
