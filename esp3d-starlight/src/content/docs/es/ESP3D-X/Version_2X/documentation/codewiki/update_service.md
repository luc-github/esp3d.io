---
title: "Servicio de actualización"
---

# Servicio de actualización

## Descripción general

El **Servicio de actualización** (`ESP3DUpdateService`) es el orquestador central de todas las operaciones de actualización basadas en la tarjeta SD del firmware del mando. Gestiona seis tipos de actualización distintos — firmware (OTA), ajustes de configuración (INI), recursos de la interfaz de usuario (partición de imágenes + fuentes), parches de recursos individuales, paletas de colores de temas y paquetes de idiomas — todos procedentes de la tarjeta SD.

El servicio se ejecuta como una operación síncrona y bloqueante durante el arranque (antes de que se inicie la tarea de la interfaz de usuario de LVGL), y expone un callback de progreso para que la Pantalla de actualización pueda mostrar información en tiempo real mediante el sistema observable `ESP3DValues`.

Se declara un singleton global `esp3dUpdateService` en la cabecera y es la única instancia que se utiliza en todo el firmware.

---

## Arquitectura

```mermaid
graph TD
    subgraph Boot["Secuencia de arranque (Core 0)"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["Tarjeta SD\n(ESP3DSD)"]
        SD -->|"Escaneo de archivos"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["Ejecución de la actualización"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["Destinos de grabación"]
        FW --> OTA["ESP-IDF OTA\n(partición ota_1)"]
        CFG --> NVS["Ajustes NVS\n(ESP3DSettings)"]
        RES --> UIRES["partición ui_resources\n(escritura directa en flash)"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["Retroalimentación del progreso"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["Pantalla de actualización\n(LVGL)"]
    end

    subgraph PostUpdate["Después de la actualización"]
        OTA --> RENAME1["renombrar .bin → .ok / .bad"]
        CFG --> RENAME2["renombrar .ini → .ok / .bad"]
        RES --> RENAME3["renombrar .bin → .ok / .bad"]
        THEME --> RENAME4["renombrar .ini → .ok / .bad"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## Ubicación del módulo

| Archivo | Función |
|---|---|
| `main/modules/update/esp3d_update_service.h` | Declaración de la clase, enums, macros de rutas de archivo |
| `main/modules/update/esp3d_update_service.cpp` | Implementación de toda la lógica de actualización |

---

## Tipos de actualización

El enum `ESP3DUpdateType` define el conjunto de actualizaciones, ordenadas por prioridad, que el servicio puede detectar y aplicar:

```mermaid
graph LR
    subgraph Priority["Prioridad de detección (más alta → más baja)"]
        direction TB
        P1["① firmware\nesp3dfw.bin"]
        P2["② config\nesp3dcnf.ini"]
        P3["③ resources\nui_resources.bin"]
        P4["④ theme_colors\nesp3dtheme.ini"]
        P5["⑤ language_packs\n/ui_*.lng"]
        P6["⑥ sounds\nesp3dsound.ini"]
        P7["⑦ resource_patches\n/esp3dres/*.bin|*.fnt"]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    end
```

Solo se ejecuta **un** tipo de actualización por ciclo de arranque. Una vez que se encuentra un archivo de actualización de mayor prioridad, los archivos de menor prioridad se ignoran hasta el siguiente arranque.

| Valor del enum | Prioridad | Archivo(s) de origen | Destino de grabación |
|---|---|---|---|
| `firmware` | 1 (la más alta) | `/esp3dfw.bin` | partición OTA (`ota_1`) |
| `config` | 2 | `/esp3dcnf.ini` | NVS (todos los ajustes) |
| `resources` | 3 | `/ui_resources.bin` | partición de datos `ui_resources` |
| `theme_colors` | 4 | `/esp3dtheme.ini` | partición `ui_resources` (ranuras de paleta) |
| `language_packs` | 5 | `/ui_*.lng` (cualquier archivo que coincida) | partición `ui_resources` (ranuras de idioma) |
| `sounds` (a14) | 6 | `/esp3dsound.ini` (parcial: los eventos que no menciona conservan su sonido) | partición `ui_resources` (ranura de sonidos), mediante `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7 (la más baja) | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | partición `ui_resources` (entradas individuales) |
| `none` | — | — | — |

> **Nota:** las actualizaciones de `firmware` requieren una segunda ranura OTA válida (`ota_1`). Las placas con un diseño de una sola ranura de aplicación no pueden actualizarse a sí mismas el firmware — el servicio lo detecta mediante `canUpdate()` y omite por completo la comprobación de firmware, pero sigue aplicando las actualizaciones de recursos/configuración/tema/idioma.

---

## Convención de nombres de archivo

Después de una actualización, el servicio renombra el archivo de origen para señalar el resultado. Si ya existe un archivo `.ok` o `.bad` de una ejecución anterior, el archivo antiguo se renombra primero con un sufijo numérico (`*.ok1`, `*.ok2`, …) para preservar el historial.

```mermaid
stateDiagram-v2
    [*] --> Detected: Archivo de origen encontrado en SD

    Detected --> InProgress: Se llamó a begin()
    InProgress --> Success: Escritura en la memoria flash verificada
    InProgress --> Failure: Error en cualquier etapa

    Success --> OkFile: rename → .ok\n(los secretos se ofuscan para la configuración)
    Failure --> BadFile: rename → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: Devuelve false a quien llama
```

| Origen | En caso de éxito | En caso de error |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` *(secretos ofuscados)* | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(secretos ofuscados)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(renombrado por el servicio de traducción)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## Gráfico de dependencias

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["API de OTA y de\nparticiones de ESP-IDF"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"callback de suscripción"| SCR["Pantalla de actualización\n(display/screens/update_screen.cpp)"]
```

- **[Almacenamiento y configuración — Sistema de archivos](filesystem.md)** — El acceso a la tarjeta SD se controla mediante `sd.accessFS()` / `sd.releaseFS()`. Toda la entrada/salida de archivos se realiza a través de la abstracción `ESP3DSD`.
- **[Almacenamiento y configuración — Archivo de configuración](config_file.md)** — El análisis de INI y la generación de archivos `.ok` (con ofuscación de secretos) se delegan por completo en `ESP3DConfigFile`.
- **[Plataforma principal — Ajustes](config_file.md)** — La validación de ajustes y las escrituras en NVS pasan por `ESP3DSettings`.
- **[Interfaz de usuario — Pantallas](common_screens.md)** — La pantalla de actualización se suscribe a `ESP3DValuesIndex::update_progress` y `update_status` para representar la barra de progreso y el texto de estado en tiempo real.
- **[Interfaz de usuario — Recursos](ui_core.md)** — `esp3d_resources_patch_sd()` aplica parches binarios/fuente individuales a la partición `ui_resources`. Véase también [Recursos de la interfaz de usuario — Referencia de desarrollo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flujo de detección

```mermaid
flowchart TD
    A["detect() llamado"] --> B{"SD card\naccessible?"}
    B -->|No| Z["return none"]
    B -->|Sí| C{"check_update_on_sd\nsetting enabled?"}
    C -->|No| Z
    C -->|Sí| D{"canUpdate() &&\nesp3dfw.bin exists\nand valid size?"}
    D -->|Sí| E["_pendingUpdate = firmware"]
    D -->|No| F{"esp3dcnf.ini\n¿existe?"}
    F -->|Sí| G["_pendingUpdate = config"]
    F -->|No| H{"ui_resources.bin\n¿existe y tiene un tamaño válido?"}
    H -->|Sí| I["_pendingUpdate = resources"]
    H -->|No| J{"esp3dtheme.ini\n¿existe?"}
    J -->|Sí| K["_pendingUpdate = theme_colors"]
    J -->|No| L{"any /ui_*.lng\nin SD root?"}
    L -->|Sí| M["_pendingUpdate = language_packs"]
    L -->|No| SN{"esp3dsound.ini\nexists?"}
    SN -->|Sí| SO["_pendingUpdate = sounds"]
    SN -->|No| N{"/esp3dres/*.bin\nor *.fnt found?"}
    N -->|Sí| O["_pendingUpdate = resource_patches"]
    N -->|No| Z

    E --> P["sd.releaseFS()\ntipo de valor devuelto"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## Flujo de actualización del firmware

Las actualizaciones de firmware utilizan la API OTA de ESP-IDF. El servicio valida que exista una segunda ranura OTA genuina (las placas de ranura única se rechazan mediante `canUpdate()`) y que el binario quepa en la partición antes de tocar la memoria flash.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: Validar fileSize > 0 && fileSize ≤ partition.size
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop Leer bloques de 1 KB
        SVC->>SD: fread(chunk, 1024)
        SVC->>IDF: esp_ota_write(handle, chunk, size)
        SVC->>SVC: callback(progress%, "Writing...")
    end
    SVC->>IDF: esp_ota_end(handle)
    SVC->>IDF: esp_ota_set_boot_partition(partition)
    SVC->>SD: rename("esp3dfw.bin", "esp3dfw.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

> **Nota sobre la memoria:** El búfer de fragmentos de 1 KB se asigna en el montículo (`malloc(CHUNK_BUFFER_SIZE)`) en lugar de asignarse en la pila, para evitar un desbordamiento de pila. Se libera inmediatamente después del bucle de escritura.

---

## Flujo de actualización de los recursos de la interfaz

La partición `ui_resources` contiene todas las imágenes, fuentes, datos de temas y ranuras de idioma que utiliza LVGL. Antes de borrar la partición, el binario se valida frente a una cabecera mágica `ESP3` y la clave `RESOURCES_VARIANT` específica de la placa, para evitar grabar en una partición sana una imagen destinada a otra placa.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as partición ui_resources

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: Validar el tamaño, leer los primeros 16 bytes
    SVC->>SVC: Comprobar el valor mágico "ESP3" (bytes 0-3)
    SVC->>SVC: Comprobar RESOURCES_VARIANT (bytes 4-15)
    alt Cabecera no válida o variante no coincidente
        SVC->>SD: renombrar → .bad
        SVC-->>SVC: return false (sin borrar)
    end
    Note over SVC: a14: el tamaño del archivo debe ser igual al tamaño de la partición
    SVC->>SVC: Leer los últimos 96 bytes: 'ESPB' + nombre de la compilación + versión del firmware
    alt No hay trailer, o el nombre / la versión difieren de RESOURCES_BUILD_NAME / ESP3D_X_VERSION
        SVC->>SD: renombrar → .bad
        SVC-->>SVC: devolver false (sin borrar)
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop Leer bloques de 1 KB
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**Trailer de compilación (a14):** la clave de variante no distingue entre placas, resoluciones ni versiones, por lo que los últimos 96 bytes del archivo llevan la compilación exacta (nombre de la variante del instalador y versión del firmware). Un archivo sin trailer ("¿kit de un firmware más antiguo?") falla con `Resources file not built for this firmware`; una discrepancia, con `Resources file built for another firmware`. Por lo tanto, un kit solo funciona con una variante y una versión de firmware concretas; consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

Para obtener más detalles sobre el formato binario validado por esta comprobación de cabecera, consulte [Recursos de la interfaz web — Referencia de desarrollo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flujo de actualización de la configuración

Las actualizaciones de configuración analizan un archivo con formato INI (`/esp3dcnf.ini`) y escriben cada par clave/valor en NVS mediante `ESP3DSettings`. Tras un análisis correcto, `revokeFile()` renombra el INI a `.ok` y ofusca los valores de las claves de seguridad protegidas, de modo que las credenciales no queden en texto sin cifrar en la tarjeta SD.

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path, callback, okPath, protectedKeys)"]
    C --> D["processFile()\n→ para cada sección/clave/valor"]
    D --> E{"processSpecialValue?\n(radio_mode, TargetFW, output…)"}
    E -->|Sí| F["string → enum → writeByte()"]
    E -->|No| G["findSettingByIni(section, key)"]
    G --> H{"¿Tipo de\najuste?"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / análisis bool → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|desconocido| M["omitir (no es un error)"]
    F & I & J & K & L & M --> N["revokeFile()\nrenombrar .ini → .ok\nofuscar las claves protegidas"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### Claves protegidas (ofuscadas en el archivo `.ok`)

Los siguientes ajustes se ofuscan automáticamente cuando el `.ini` se renombra a `.ok`, para que las credenciales sensibles nunca se almacenen en texto claro en la tarjeta SD tras una actualización de configuración correcta:

| Clave | Ajuste |
|---|---|
| `NOTIF_TOKEN1` | Token del servicio de notificaciones 1 |
| `NOTIF_TOKEN2` | Token del servicio de notificaciones 2 |
| `AP_Password` | Contraseña del punto de acceso Wi-Fi |
| `STA_Password` | Contraseña de la estación Wi-Fi |
| `ADMIN_PASSWORD` | Contraseña de administrador HTTP |
| `USER_PASSWORD` | Contraseña de usuario HTTP |
| `BT_Pin` | PIN de Bluetooth |
| `BLE_Passkey` | Clave de acceso BLE |

---

## Mapeo de valores especiales del INI

Determinados ajustes requieren una traducción de cadena a enumeración antes de escribirse en NVS. `processSpecialValue()` se encarga de ellos antes de la búsqueda genérica `findSettingByIni()`. Los valores iguales al centinela de ofuscación (`HIDDEN_SETTING_VALUE`) se omiten silenciosamente.

| Sección | Clave | Valores de cadena aceptados |
|---|---|---|
| `network` | `radio_mode` | `BT`, `STA`, `AP`, `SETUP`, `OFF` |
| `network` | `sta_fallback` | `BT`, `WIFI-SETUP`, `OFF` |
| `network` | `STA_IP_mode` | `DHCP`, `STATIC` |
| `system` | `TargetFW` | `GRBL`, `GRBLHAL`, `MARLIN`, `SMOOTHIEWARE`, `REPETIER`, `HP_GL`, `FLUIDNC`, `None` |
| `system` | `output` | `USB-OTG` (`USB` se mantiene como alias para los archivos INI escritos antes de 2026-10-30), `USB-CDC` (compilaciones para dispositivos USB CDC, a14), `SERIAL`, `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`, `PushOver`, `Email`, `Telegram`, `IFTTT` |

Se aceptan cadenas booleanas (`yes`/`no`, `on`/`off`, `true`/`false`, `1`/`0`) para todos los ajustes `byte_t`. Los pares sección/clave desconocidos se registran y se omiten silenciosamente — no se tratan como errores.

---

## Retroalimentación de progreso e integración con la interfaz

El servicio comunica el progreso de la actualización a la pantalla de actualización de LVGL mediante la capa observable `ESP3DValues`, manteniendo la lógica de actualización totalmente desacoplada de la pila de visualización.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as Pantalla de actualización (LVGL / Core 1)

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **Seguridad de las fuentes durante la actualización de recursos:** La pantalla de actualización utiliza únicamente la fuente integrada `lv_font_montserrat_14` (incrustada en el binario del firmware) para todas las etiquetas. Nunca utiliza fuentes XIP de la partición `ui_resources`, porque esa partición puede borrarse parcialmente durante una actualización de recursos, lo que hace que sus datos mapeados en flash no sean seguros de leer.

El hook `ESP3DUpdateWaitBeforeRebootFn` permite que la pantalla de actualización condicione el reinicio a que finalice su último ciclo de renderizado, en lugar de que el servicio ejecute una espera `esp3d_hal::wait()` a ciegas de duración fija.

---

## Máquina de estados del estado

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService construido

    idle --> detecting: detect() llamado
    detecting --> idle: No se encontró ninguna actualización / tipo establecido en _pendingUpdate

    idle --> in_progress: begin() / executeXxxUpdate() llamado
    in_progress --> success: Escritura en flash verificada,\narchivo renombrado .ok
    in_progress --> failed: Cualquier error,\narchivo renombrado .bad (cuando corresponda)

    success --> [*]: esp_restart()
    failed --> [*]: Devuelve false al llamador\n(auto_reboot_on_fail también provoca un reinicio)

    idle --> idle: end() llamado (se restablece a inactivo)
```

---

## Referencia de la API pública

### `ESP3DUpdateService`

```cpp
// Lifecycle
bool begin(ESP3DUpdateProgressCallback callback = nullptr,
           bool detectType = true,
           bool auto_reboot_on_fail = true,
           uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
void handle();   // reserved for periodic tasks, currently no-op
void end();      // resets status and pendingUpdate to idle/none

// Detection (does NOT execute the update)
ESP3DUpdateType detect();

// Individual executors (called internally by begin())
bool executeFirmwareUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeConfigUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcesUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcePatches(ESP3DUpdateProgressCallback callback = nullptr);
bool executeThemeColorsUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeLangPacksUpdate(ESP3DUpdateProgressCallback callback = nullptr);

// Status queries
ESP3DUpdateType   getPendingUpdate()    const;  // set after detect()
ESP3DUpdateStatus getStatus()           const;
size_t            getFirmwareSize()     const;  // valid after detect() if firmware pending
size_t            getResourcesSize()    const;  // valid after detect() if resources pending
const char*       getErrorMessage()     const;  // last error string

// Partition capability checks
bool   canUpdate();              // safe OTA slot available and distinct from running
bool   canUpdateResources();     // ui_resources partition present in partition table
size_t maxUpdateSize();          // OTA partition size in bytes (0 if none)
size_t maxResourcesUpdateSize(); // ui_resources partition size in bytes (0 if absent)

// INI file processing callback (static; passed to ESP3DConfigFile)
static bool processingFileFunction(const char* section,
                                   const char* key,
                                   const char* value);
```

### Tipos de callback

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### Macros de ruta de archivo

| Macro | Valor |
|---|---|
| `ESP3D_FW_FILE` | `/esp3dfw.bin` |
| `ESP3D_FW_FILE_OK` | `/esp3dfw.ok` |
| `ESP3D_FW_FILE_BAD` | `/esp3dfw.bad` |
| `ESP3D_CONFIG_FILE` | `/esp3dcnf.ini` |
| `ESP3D_CONFIG_FILE_OK` | `/esp3dcnf.ok` |
| `ESP3D_CONFIG_FILE_BAD` | `/esp3dcnf.bad` |
| `ESP3D_RESOURCES_FILE` | `/ui_resources.bin` |
| `ESP3D_RESOURCES_FILE_OK` | `/ui_resources.ok` |
| `ESP3D_RESOURCES_FILE_BAD` | `/ui_resources.bad` |
| `ESP3D_THEME_FILE` | `/esp3dtheme.ini` |
| `ESP3D_THEME_FILE_OK` | `/esp3dtheme.ok` |
| `ESP3D_SOUND_FILE` / `_OK` / `_BAD` (a14) | `/esp3dsound.ini` / `.ok` / `.bad` |
| `ESP3D_THEME_FILE_BAD` | `/esp3dtheme.bad` |

---

## Guardas de características en tiempo de compilación

El servicio de actualización se compila condicionalmente en función de las opciones de características de `CMakeLists.txt`:

| Guardas | Comportamiento controlado |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | Todas las rutas de actualización de origen SD (firmware, configuración, recursos, tema, idioma, parches) |
| `ESP3D_DISPLAY_FEATURE` | Parches de recursos, colores del tema, paquetes de idioma (requieren `esp3d_resources` y `UIManager`) |
| `ESP3D_WIFI_FEATURE` | Claves INI específicas de Wi-Fi (`STA_IP_mode`, `sta_fallback`, modos de radio `STA`/`AP`/`SETUP`) |
| `ESP3D_NOTIFICATIONS_FEATURE` | Mapeo de la clave INI `NOTIF_TYPE` |
| `ESP3D_USB_SERIAL_FEATURE` | Valor INI del cliente de salida `USB` |
| `ESP3D_UART_EXT_FEATURE` | Valores INI de los clientes de salida `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |

---

## Restricciones de memoria

- El búfer de fragmentos (`CHUNK_BUFFER_SIZE` = 1024 bytes) se asigna en el montículo y se libera inmediatamente después del bucle de escritura.  
- No existen asignaciones grandes en la pila en ninguna ruta de actualización.  
- `std::string` se utiliza únicamente para evitar colisiones de sufijos de archivo en `renameToOk()` / `renameToBad()`, que se ejecutan después de la escritura principal de la grabación, no en la ruta crítica.  
- Todas las llamadas a `malloc()` están protegidas; un resultado `nullptr` produce un error registrado y devuelve `false` de inmediato.  

Para obtener orientación general sobre el presupuesto de memoria, consulte [Restricciones de memoria del ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentación relacionada

- [Almacenamiento y configuración — Sistema de archivos](filesystem.md)
- [Almacenamiento y configuración — Archivo de configuración](config_file.md)
- [Plataforma principal — Ajustes](config_file.md)
- [Framework de la interfaz de usuario — Núcleo](ui_core.md)
- [Framework de la interfaz de usuario — Pantallas comunes](common_screens.md)
- [Características — Actualización OTA](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [Recursos de la interfaz de usuario — Referencia de desarrollo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guía de recursos de la interfaz de usuario](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Directrices de compilación de placas](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [Restricciones de memoria del ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
