---
title: "Despacho de acciones de actualización de fábrica"
---

# Despacho de acciones de actualización de fábrica

## Introducción

El módulo `factory_update_actions_dispatch` es el **enrutador central de acciones** dentro
de la aplicación de recuperación de fábrica. Se sitúa en la unión entre el sistema de
menú/entrada y las operaciones de actualización concretas, traduciendo la selección de
menú del usuario en una acción concreta: bien cambiar la partición de arranque OTA activa,
bien delegar en el canal de grabación de la tarjeta SD.

Asume tres responsabilidades bien definidas:

| Responsabilidad | Funciones |
|---|---|
| Cambio de partición OTA de bajo nivel | `boot_partition()` |
| Acción de arranque consciente de la interfaz con retroalimentación del usuario | `action_boot_partition()` |
| Conmutador de despacho de acciones del menú | `execute_selected_action()` |

El módulo está presente de forma idéntica en todas las variantes de placa:
`esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`,
`esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c/050c/070c`,
`esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`,
y `pibot_pendant_v1_0`.

---

## Descripción general de la arquitectura

### Posición en la aplicación de fábrica

```mermaid
graph TD
    subgraph Factory_Application["Aplicación de fábrica"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / OK táctil"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### Relación con los módulos hermanos

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"se ejecuta antes del dispatch<br/>(al inicio)"| dispatch
    dispatch -->|"acciones de SD"| sd_flash
    dispatch -->|"mensajes de estado"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## Componentes

### `boot_partition(label)` — Cambio de partición OTA de bajo nivel

**Firma:** `static void boot_partition(const char *label)`

La primitiva que establece el destino de arranque siguiente y reinicia
inmediatamente. Es una **puerta de sentido único**: si tiene éxito, llama a
`esp_restart()` y nunca devuelve el control. Si falla (partición no
encontrada, error de la API OTA), registra el error y devuelve el control al
llamador para que la interfaz pueda mostrar un mensaje de fallo.

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**Requisito previo:** el sector otadata debe haber sido restaurado por
`restore_otadata_from_backup()` (consulte [factory_update_actions_otadata.md](factory_update_actions_otadata.md))
antes de que se llame a esta función. Sin un otadata válido,
`esp_ota_set_boot_partition()` puede marcar de forma silenciosa la ranura
incorrecta o corruptar la cadena de arranque.

**Etiquetas de partición utilizadas:**

| Etiqueta | Ranura | Disponibilidad |
|---|---|---|
| `"app0"` | Ranura OTA principal | Siempre presente |
| `"app1"` | Ranura OTA secundaria | Solo en placas de 8 MB |

---

### `action_boot_partition(label)` — Envoltura de arranque para la interfaz

**Firma:** `static void action_boot_partition(const char *label)`

Envuelve `boot_partition()` con una respuesta visible para el usuario: muestra
un mensaje de estado en cian, espera 500 ms para que el usuario pueda leerlo y
a continuación delega en `boot_partition()`. Si la llamada devuelve el control
(camino de fallo), se vuelve a dibujar el menú y se muestra un mensaje de error
en rojo.

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

Esta es la única acción de arranque expuesta a `execute_selected_action()`; la primitiva
`boot_partition()` sin más nunca se llama directamente desde la capa de despacho.

---

### `execute_selected_action()` — Switch central de despacho

**Firma:** `static void execute_selected_action(void)`

Lee `menu_items[menu_selected].action` (un valor del enum `menu_action_t` construido
al inicio por `app_main`) y lo enruta hacia el manejador correcto.

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` y `action_sd_update_res()` se definen en
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md).

#### Enumeración `menu_action_t`

Definida de forma idéntica en el `main.c` de cada placa:

| Valor | Significado | Gestionado por |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Reiniciar en `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | Reiniciar en `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | Grabar `esp3dfw.bin` → `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | Grabar `esp3dfw.bin` → `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | Grabar `ui_resources.bin` → partición `ui_resources` | `action_sd_update_res()` |

Los elementos correspondientes a `app1` y la actualización por SD asociada solo se añaden
a `menu_items[]` cuando se detecta una partición `app1` al inicio mediante
`esp_partition_find_first()`. En placas de 4 MB el switch nunca llega a esos dos casos.

---

## Flujo de datos

### Flujo de la acción de arranque

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as ESP-IDF OTA API
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt Partición encontrada
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: El sistema se reinicia - sin retorno
    else Partición no encontrada o error de OTA
        Prim-->>Action: retorno (fallo)
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### Flujo de la acción de actualización por SD

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>O action_sd_update_res()
    Note over SdFlash: Canal completo de grabación en SD<br/>Consulte factory_update_actions_sd_flash.md
```

---

## Flujo del proceso — Ciclo de vida completo del menú de recuperación

```mermaid
flowchart TD
    A([app_main se inicia]) --> B[restore_otadata_from_backup]
    B --> C[inicializar hardware / LCD / táctil]
    C --> D[detectar particiones / construir menu_items]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{Bucle de eventos}

    G -->|evento de codificador / botón / táctil| H{dispatch_button}
    H -->|BTN_1 Arriba| I[menu_move -1]
    H -->|BTN_2 Abajo| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|éxito| R([esp_restart])
    M -->|fallo| G
    N -->|éxito| R
    N -->|fallo| G
    O -->|éxito| R
    O -->|fallo| G
    P -->|éxito| R
    P -->|fallo| G
    Q -->|éxito| R
    Q -->|fallo| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## Variantes de placa

La lógica de despacho y la enumeración `menu_action_t` son **idénticas** en todas las
placas compatibles. Las diferencias son específicas de cada placa y están localizadas en
otros lugares:

| Aspecto | Qué difiere | Responsabilidad de |
|---|---|---|
| Controlador LCD | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| Cálculo de columnas de la detección táctil | Las placas de lienzo ancho usan los puntos medios del centro de los iconos en lugar de los tercios de la pantalla | [factory_input_dispatch](factory_input_dispatch.md) |
| Activación de la recuperación | Hook del bootloader (pibot) frente al comando por software `[ESP444]FACTORY` (todas las demás) | [custom_bootloader](factory_app.md) |
| Disponibilidad de `app1` | Elementos de menú añadidos condicionalmente al inicio en función de la sonda de partición | `factory_app_entry` (`app_main`) |

Todas las placas aplican el mismo `OTADATA_BACKUP_OFFSET = 0xB000` y
`BACKUP_MAGIC = 0xAA55AA55`. Estos valores **deben** coincidir exactamente con el
`esp444.cpp` del firmware principal.

---

## Dependencias

### Internas (misma Aplicación Factory)

| Módulo | Función |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | Restaura otadata antes de que se ejecute ninguna acción de arranque |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | Implementa `action_sd_update()` y `action_sd_update_res()`: el pipeline completo de grabación en la SD |
| [factory_input_dispatch](factory_input_dispatch.md) | Llama a `execute_selected_action()` cuando se activa BTN_3 / OK táctil |
| [factory_menu_system](factory_menu_system.md) | Proporciona `menu_items[]`, `menu_selected`, `draw_menu()`, `show_status()`, `clear_status()` |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen()`, `draw_progress()`, `draw_result()` utilizados por las acciones de grabación en SD |

### Externas (ESP-IDF)

| API | Propósito |
|---|---|
| `esp_partition_find_first()` | Localizar una partición OTA por etiqueta |
| `esp_ota_set_boot_partition()` | Escribir el destino del próximo arranque en otadata |
| `esp_restart()` | Provocar un reinicio inmediato del sistema |
| `esp_ota_get_boot_partition()` | Consultar la ranura OTA activa actualmente (usada por `get_active_ota_label()` para la cabecera del menú) |

## Decisiones de diseño clave

**`boot_partition()` es irreversible por diseño.**
Cuando tiene éxito, reinicia de inmediato. El envoltorio consciente de la interfaz
`action_boot_partition()` gestiona la ruta de error para que `boot_partition()` siga
siendo mínimo y ajeno a la interfaz. Cualquier invocador que necesite un comportamiento
de respaldo debe comprobar si `boot_partition()` ha regresado.

**`execute_selected_action()` no posee estado.**
Solo lee `menu_items[menu_selected].action` y despacha. Todo el estado de la flash SD
(manipuladores de archivos, manipuladores de OTA, contadores de bytes, progreso) vive
dentro de `factory_update_actions_sd_flash`. Todo el estado del cursor del menú vive
dentro de `factory_menu_system`. Esto mantiene la capa de despacho ligera y fácil de
verificar.

**Los elementos `app1` se omiten en tiempo de ejecución, no en tiempo de compilación.**
La marca `has_app1` se establece sondeando la tabla de particiones al inicio. Un único
binario de firmware funciona correctamente tanto en las variantes de flash de 4 MB
(solo app0) como de 8 MB (app0 + app1) sin necesidad de compilaciones separadas ni de
guardas `#ifdef` en el switch de despacho.

**Debe restaurarse otadata antes de que se ejecute este módulo.**
`restore_otadata_from_backup()` se llama como primera instrucción de `app_main`, antes
de la inicialización del hardware. Si se omite este paso, `esp_ota_set_boot_partition()`
escribiría en un sector otadata obsoleto o borrado, con lo que el dispositivo no podría
arrancar correctamente una vez completada la recuperación.

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` es obligatorio en el sdkconfig de fábrica.**
La copia de seguridad de otadata en `0xB000` se encuentra por debajo de la primera
partición. ESP-IDF cancela las escrituras en flash en ese rango de forma predeterminada
(`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Las escrituras peligrosas se habilitan de
forma intencionada: la aplicación de fábrica es una herramienta de recuperación
privilegiada con acceso directo a la flash, no una aplicación normal de espacio de
usuario.

---

## Documentación relacionada

- [factory_update_actions.md](factory_update_actions.md) — módulo principal: todos los submódulos de acciones de actualización juntos
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) — mecanismo de copia de seguridad/restauración de otadata
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — canal de grabación OTA de la tarjeta SD
- [factory_input_dispatch.md](factory_input_dispatch.md) — enrutamiento de eventos de botón/codificador/táctil que llama a `execute_selected_action()`
- [factory_menu_system.md](factory_menu_system.md) — renderizado del menú, navegación y el array `menu_items[]`
- [factory_visual_feedback.md](factory_visual_feedback.md) — barra de progreso, visualización del resultado y superposición de pantalla de grabación
- [factory_app_entry.md](factory_app_entry.md) — `app_main`: inicialización del hardware, detección de particiones y construcción del menú
