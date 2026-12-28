---
title: "Módulo Factory Bootloader"
---

# Módulo Factory Bootloader

## Introducción

El módulo `factory_bootloader` implementa hooks personalizados de bootloader de 2.ª etapa de ESP-IDF que permiten un **modo de recuperación de fábrica activado por hardware** en todas las variantes de placa admitidas. Cuando se mantiene pulsado un botón de recuperación designado durante el encendido, el bootloader copia de seguridad de forma transparente los metadatos de selección de la partición OTA (`otadata`), los borra para forzar que el siguiente arranque se realice con la aplicación de fábrica y ejecuta un reinicio por software, todo ello antes de que se ejecute la aplicación del usuario.

La [aplicación de fábrica](factory_app.md) restaura después el `otadata` copiado durante su propio arranque, lo que garantiza que un apagado desde el menú de recuperación devuelva el dispositivo al firmware OTA correcto en el siguiente arranque normal.

Este módulo es el punto de entrada del sistema de recuperación de fábrica. Funciona en conjunto con:
- **[factory_app](factory_app.md)** — la interfaz de usuario de recuperación (grabación, selección de partición, actualización por SD)
- **[factory_tools](factory_tools.md)** — scripts de grabación que despliegan el paquete completo del firmware de fábrica
- **[build_system](tools_build_scripts.md)** — canales de compilación por variante de placa

---

## Arquitectura de arranque del sistema

```mermaid
graph TB
    subgraph "Encendido / Reinicio"
        ROM[Bootloader ROM]
    end

    ROM --> BL["Bootloader de 2.ª etapa de ESP-IDF\n(hooks personalizados enlazados)"]

    BL --> BEFORE["bootloader_before_init()\n- reservado, actualmente sin efecto"]
    BEFORE --> AFTER["bootloader_after_init()\n- detección del disparador de recuperación"]

    AFTER -- "Botón NO mantenido pulsado" --> READ_OTA["Leer otadata\nSeleccionar partición OTA"]
    READ_OTA --> OTA_APP["Aplicación OTA normal\n(app0 / app1)"]

    AFTER -- "Botón mantenido pulsado\n→ copia de seguridad + borrado de otadata\n→ reinicio de software" --> BL2["El bootloader se vuelve a ejecutar\notadata vacía → selecciona factory"]
    BL2 --> FACTORY["Aplicación de fábrica\n(partición factory)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- primera llamada en app_main"]
    RESTORE --> MENU["Menú de recuperación\n(grabación / arranque / actualización por SD)"]
    MENU -- "El usuario selecciona el arranque OTA" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **Idea clave:** El bootloader y la aplicación de fábrica cooperan mediante un único sector de flash compartido (el sector de copia de seguridad). El bootloader escribe en él; la aplicación de fábrica lo lee y lo limpia. No interviene ninguna IPC ni RAM compartida — solo flash.

---

## Estructura del módulo

Cada placa ofrece los hooks del bootloader en dos ubicaciones paralelas dentro de su árbol `Factory/`:

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

Ambos archivos son funcionalmente idénticos para una placa dada. La ruta `bootloader_components/` es la ruta de integración canónica: ESP-IDF detecta y enlaza automáticamente cualquier componente colocado allí al compilar el bootloader.

### Placas con este módulo

| Placa | Etiqueta del módulo | Botón de recuperación | Respuesta del zumbador |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader` (este módulo) | GPIO0 (botón BOOT) | No |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | Sí |

> Todas las demás placas del proyecto (esp32_3248s035c, esp32s3_8048s043c, etc.) comparten el mismo mecanismo de recuperación, pero lo implementan solo en [factory_app](factory_app.md); no incluyen un componente de bootloader personalizado. El módulo de bootloader es específico de cada placa y se compila por separado del firmware principal.

---

## Arquitectura de componentes

```mermaid
graph LR
    subgraph "hooks.c - bootloader personalizado"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - solo contexto del bootloader"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "Solo variante PiBot Pendant v1.0"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Restricciones del contexto del bootloader:** Los hooks personalizados se ejecutan dentro del bootloader de segunda etapa de ESP-IDF. No hay FreeRTOS, ni asignador de heap, ni controladores de periféricos: solo están disponibles las funciones de ROM y las API de GPIO / SPI-flash a nivel de registro del HAL.

---

## Flujo de activación de recuperación

```mermaid
flowchart TD
    START([bootloader_after_init invocado]) --> INIT_GPIO["Configurar el GPIO del botón de recuperación:\n selección de pad · habilitación de entrada · habilitación de pull-up\n→ retardo de estabilización de 100 ms"]

    INIT_GPIO --> INIT_BUZ{¿Variante PiBot?}
    INIT_BUZ -- Sí --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- No --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()?\n5 muestras × 5 ms\n≥ 3 de 5 LOW = pulsado"}
    CHECK -- "No pulsado" --> NORMAL([Return - el arranque normal continúa])
    CHECK -- "Pulsado" --> BEEP1{¿PiBot?}
    BEEP1 -- Sí --> SH["beep_short()\ntono corto de confirmación"]
    BEEP1 -- No --> WAIT
    SH --> WAIT

    WAIT["Esperar la liberación del botón\nIntervalos de 10 ms, máximo 5 segundos"]
    WAIT --> TO{"¿Tiempo de espera agotado?"}
    TO -- "Se mantiene pulsado ≥ 5 s" --> ABORT([Abortar - volver al arranque normal])
    TO -- "Liberado en un plazo de 5 s" --> DELAY1["Retardo de 100 ms"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{¿Éxito?}
    SUCCESS -- "Error en cualquier paso" --> ERR_BEEP{¿PiBot?}
    ERR_BEEP -- Sí --> BEEP_ERR["beep_error()\ntono de error"]
    ERR_BEEP -- No --> RETURN_ERR([Volver - arranque normal])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- OK --> BEEP2{PiBot?}
    BEEP2 -- Sí --> CF["beep_confirm()\n2700 Hz → 3200 Hz de dos tonos"]
    BEEP2 -- No --> DELAY2
    CF --> DELAY2["Retraso de 200 ms"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([Reinicio - el bootloader selecciona la de fábrica])
```

### Algoritmo de antirrebote del botón

`is_button_pressed()` toma cinco muestras de GPIO separadas 5 ms y devuelve `true` solo si al menos tres de ellas leen LOW. Esta ventana de 25 ms filtra el ruido eléctrico de la línea de entrada sin necesidad de un circuito hardware de antirrebote.

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

---

## Estructura de la memoria flash y estrategia de copia de seguridad

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>Bootloader - ROM + 2.ª etapa<br/><i>Ganchos personalizados enlazados aquí</i>"]
    B["<b>0x8000</b><br/>Tabla de particiones"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - NVS de la aplicación principal"]
    D["<b>0xD000 - 0xEFFF</b><br/>Región de copia de seguridad de NVS - sectores A y B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← SECTOR DE COPIA DE SEGURIDAD</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF resto]<br/><i>Escrito por el bootloader, borrado por la aplicación de fábrica</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>Borrado por el bootloader → fuerza la selección de la partición de fábrica"]
    G["<b>partición de fábrica</b><br/>Aplicación de recuperación"]
    H["<b>ota_0  (app0)</b><br/>Firmware normal"]
    I["<b>ota_1  (app1)</b><br/>Firmware alternativo - si está presente"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### Organización del sector de copia de seguridad (en `0xF000`)

| Desplazamiento | Tamaño | Contenido |
|--------|------|---------|
| `0x000` | 32 B | entrada `otadata` 1 — copia del sector 1 |
| `0x020` | 32 B | entrada `otadata` 2 — copia del sector 2 |
| `0x040` | 4 B  | palabra mágica `0xAA55AA55` — marcador de copia de seguridad válida |
| `0x044` | resto | `0xFF` — borrado, sin usar |

La palabra mágica es el centinela que comprueba la aplicación de fábrica al arrancar. Si está ausente o es incorrecta, no se intenta ninguna restauración y la aplicación de fábrica se ejecuta con normalidad (p. ej., el usuario la lanzó mediante un comando de arranque de partición en lugar de a través del activador de recuperación).

---

## Ciclo de copia de seguridad y restauración de datos OTA

```mermaid
sequenceDiagram
    participant User as Usuario
    participant BL as Bootloader personalizado
    participant Flash as SPI Flash
    participant FA as Aplicación de fábrica
    participant OTA as Aplicación OTA

    Note over User,OTA: Fase 1 - Recuperación activada (botón mantenido al encender)

    User->>BL: Mantenga pulsado el botón de recuperación al encender
    BL->>Flash: Leer otadata[0x10000] → entry1 (32 B)
    BL->>Flash: Leer otadata[0x11000] → entry2 (32 B)
    BL->>Flash: Borrar el sector de copia de seguridad [0xF000]
    BL->>Flash: Escribir [entry1 | entry2 | 0xAA55AA55] en 0xF000
    BL->>Flash: Borrar el sector otadata 1 [0x10000]
    BL->>Flash: Borrar el sector otadata 2 [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: El bootloader se vuelve a ejecutar - otadata vacía → selecciona la partición factory

    BL->>FA: Arrancar la aplicación Factory

    Note over User,OTA: Fase 2 - Inicio de la aplicación Factory (restaurar antes de cualquier interfaz)

    FA->>Flash: Leer magic en 0xF040
    Flash-->>FA: 0xAA55AA55 → copia de seguridad válida confirmada
    FA->>Flash: Leer entry1 desde 0xF000 (32 B)
    FA->>Flash: Leer entry2 desde 0xF020 (32 B)
    FA->>Flash: Borrar el sector otadata 1 [0x10000]
    FA->>Flash: Borrar el sector otadata 2 [0x11000]
    FA->>Flash: Escribir entry1 → 0x10000
    FA->>Flash: Escribir entry2 → 0x11000
    FA->>Flash: Borrar sector de copia de seguridad [0xF000]  ← limpia el marcador

    Note over User,OTA: Fase 3 - Interacción con el menú de recuperación

    FA->>User: Mostrar menú de recuperación
    alt El usuario graba nuevo firmware desde la tarjeta SD
        User->>FA: Seleccionar "SD → app0" / "SD → app1"
        FA->>Flash: Escribir el nuevo firmware en la partición OTA
    else El usuario selecciona una partición para arrancar
        User->>FA: Seleccionar "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → el bootloader lee el otadata restaurado → arranca la aplicación OTA correcta

    Note over Flash: Sector de copia de seguridad limpiado - sin restauración espuria en el siguiente encendido
```

---

## Referencia de funciones

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

Función vacía cuyo único propósito es evitar que el enlazador descarte el componente de bootloader personalizado. El paso de enlace del bootloader de ESP-IDF descarta silenciosamente los archivos objeto sin símbolos referenciados. Esta función se declara `extern` en la cabecera de hooks del bootloader de ESP-IDF; referenciarla por nombre arrastra la unidad de traducción completa al enlace.

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

Llamada por el bootloader de 2.ª etapa de ESP-IDF **antes** de cualquier inicialización de periféricos de hardware. Actualmente es un no-op, reservada para un uso futuro como la configuración temprana del reloj o la secuenciación de los raíles de alimentación.

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

Llamado por el bootloader **después** de que se complete toda la inicialización estándar del hardware. Este es el punto de entrada principal del desencadenante de recuperación. Pasos:

1. Configura el GPIO del botón de recuperación como entrada con pull-up interno.
2. Opcionalmente habilita la salida del GPIO del zumbador (solo en la variante PiBot).
3. Espera 100 ms a que se estabilice la tensión del pull-up.
4. Muestrea el botón con `is_button_pressed()`.
5. Si no está pulsado → devuelve de inmediato (continúa la ruta de arranque normal).
6. Si está pulsado → espera a que se suelte (máx. 5 s), luego llama a `backup_and_erase_otadata()` y ejecuta `esp_rom_software_reset_system()`.

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

Devuelve `true` si el pin GPIO indicado lee LOW en al menos 3 de las 5 muestras tomadas con 5 ms de separación. Lógica de botón activo en LOW; el GPIO debe configurarse como entrada con pull-up antes de llamar a la función.

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

Rutina principal de manipulación de la flash que utiliza las API ROM de SPI-flash (disponibles en el contexto del bootloader). Operaciones realizadas en orden:

| Paso | API ROM | Dirección de flash |
|------|---------|---------------|
| Leer la entrada 1 de `otadata` | `esp_rom_spiflash_read` | `0x10000` (32 B) |
| Leer la entrada 2 de `otadata` | `esp_rom_spiflash_read` | `0x11000` (32 B) |
| Borrar el sector de copia de seguridad | `esp_rom_spiflash_erase_sector` | sector `0xF` → `0xF000` |
| Escribir la copia de seguridad + el valor mágico | `esp_rom_spiflash_write` | `0xF000` (4096 B) |
| Borrar el sector 1 de `otadata` | `esp_rom_spiflash_erase_sector` | sector `0x10` → `0x10000` |
| Borrar el sector 2 de `otadata` | `esp_rom_spiflash_erase_sector` | sector `0x11` → `0x11000` |

Cada paso se comprueba de forma independiente. Si se produce un fallo, la función registra el error y (en PiBot) emite `beep_error()`, y a continuación retorna de forma anticipada, dejando `otadata` intacto y permitiendo un arranque normal limpio.

---

### PiBot Pendant v1.0 — funciones auxiliares del zumbador

Estas funciones existen solo en la variante `pibot_pendant_v1_0_bootloader`. Utilizan bit-banging directo del GPIO — sin temporizador por hardware, sin periférico PWM —, lo que es compatible con el entorno de ejecución del bootloader.

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

Genera una onda cuadrada en `BUZZER_PIN` alternando el GPIO a la frecuencia solicitada durante la duración solicitada. Semiperiodo = `1 000 000 / (2 × frequency)` µs. La temporización se realiza mediante `esp_rom_delay_us()`.

#### `beep_short()`

Tono corto único que se reproduce cuando se confirma por primera vez la pulsación del botón de recuperación. Ofrece al usuario un reconocimiento audible inmediato de que el gesto se ha reconocido.

#### `beep_confirm()`

Secuencia ascendente de dos tonos — 2700 Hz y después 3200 Hz con un intervalo de 100 ms — que se reproduce después de que `otadata` se haya copiado de forma segura y borrado. Indica que la secuencia de restablecimiento de fábrica queda confirmada.

#### `beep_error()`

Tono de error que se reproduce ante cualquier fallo de lectura/escritura de flash dentro de `backup_and_erase_otadata()`. Indica que la secuencia de recuperación no se ha podido completar y que el sistema volverá a un arranque normal.

---

## Comparación de variantes de placa

| Propiedad | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| Etiqueta de módulo | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| Botón de recuperación | GPIO0 (BOOT, activo a nivel bajo) | BTN3 (GPIO, activo a nivel bajo) |
| Zumbador | Ninguno | Sí — bit-bang por GPIO |
| Pitido al pulsar el botón | — | `beep_short()` |
| Pitido tras una copia de seguridad correcta | — | `beep_confirm()` |
| Pitido en error de flash | — | `beep_error()` |
| Pantalla durante la recuperación | Ninguna (placa sin pantalla) | ILI9341 (mediante la app de fábrica) |
| CSV de particiones | `partitions_16mb.csv` | CSV específico de la placa |

---

## Constantes de configuración

Definidas en el `hooks.c` de cada placa. **Deben** permanecer sincronizadas con el CSV de la tabla de particiones de la placa.

| Constante | Valor | Descripción |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | Unidad de borrado de flash — 4096 B |
| `BOOT_BUTTON_PIN` | `0` (WROOM-CAM) | Pin GPIO para el disparo de la recuperación |
| `OTADATA_OFFSET` | `0x10000` | Dirección de inicio de la partición `otadata` |
| `OTADATA_SECTOR_1` | `0x10` | Índice de sector de flash — entrada 1 de `otadata` |
| `OTADATA_SECTOR_2` | `0x11` | Índice de sector de flash — entrada 2 de `otadata` |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | Dirección de inicio del sector de copia de seguridad |
| `OTADATA_BACKUP_SECTOR` | `0xF` | Índice de sector de flash — copia de seguridad |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de una entrada de `otadata` en bytes |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor centinela de copia de seguridad válida |
| `RELEASE_TIMEOUT_US` | `5 000 000` | Espera máxima para la liberación del botón (5 s) |
| `POLL_INTERVAL_US` | `10 000` | Periodo de sondeo del botón (10 ms) |

---

## Integración: añadir una placa nueva

Para añadir la recuperación con bootloader de fábrica a una placa nueva:

1. **Crear el directorio del componente:**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **Copie `hooks.c`** de la variante existente más cercana y actualice:
   - La constante GPIO del botón de recuperación para que coincida con el hardware de la placa.
   - `OTADATA_OFFSET` y `OTADATA_BACKUP_OFFSET` para que coincidan con el CSV de particiones de la nueva placa.
   - Añada las funciones auxiliares `buzzer_tone()` / `beep_*()` si la placa tiene un zumbador.

3. **Añada `CMakeLists.txt`** en `custom_bootloader/`:
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **Verifique el CSV de particiones** — la dirección del sector de copia de seguridad no debe solaparse con ninguna partición definida por la aplicación.

5. **Actualice la app de fábrica** (`main.c`) para usar los mismos valores `OTADATA_BACKUP_OFFSET` y `BACKUP_MAGIC`, de modo que `restore_otadata_from_backup()` pueda localizar la copia de seguridad escrita por el bootloader.

6. **Despliegue** usando los scripts de factory tools de la placa — consulte [factory_tools](factory_tools.md) para conocer las funciones auxiliares `flash_all.py` y `flash_factory.py`.

---

## Propiedades de seguridad

| Propiedad | Cómo se garantiza |
|---|---|
| Ninguna pérdida de datos si el botón se mantiene pulsado demasiado tiempo | Tiempo de espera de liberación (5 s): si no se suelta, `backup_and_erase_otadata()` no se llama nunca |
| Ninguna pérdida de datos ante un error de grabación | Cada operación de grabación se comprueba de forma independiente; la función sale antes de que se borre `otadata` |
| Arranque de fábrica idempotente | La app de fábrica limpia el sector de copia de seguridad tras una restauración correcta; si se vuelve a entrar en fábrica sin pulsar el botón, no encuentra una magic válida y omite la restauración |
| Sin dependencia de FreeRTOS ni del heap | Solo se usan funciones ROM de flash SPI y de retardo — válido en el contexto del bootloader |
| Alineación de particiones | Las constantes de `hooks.c` deben reflejar el CSV; las discrepancias se detectan durante la puesta en marcha de la placa |

---

## Documentación relacionada

- [factory_app.md](factory_app.md) — menú de recuperación, `restore_otadata_from_backup()`, flujo de trabajo de grabación en SD
- [factory_tools.md](factory_tools.md) — scripts de despliegue `flash_all.py` y `flash_factory.py`
- [build_system.md](tools_build_scripts.md) — flujo de compilación de variantes por placa
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — variante de bootloader de PiBot Pendant v1.0 con compatibilidad con zumbador


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
