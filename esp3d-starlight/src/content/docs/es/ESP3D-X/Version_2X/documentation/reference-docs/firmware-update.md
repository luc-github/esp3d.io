---
title: "Actualización de firmware / configuración (OTA) — Referencia de ESP3D-X"
---

> **Alcance:** `main/modules/update/esp3d_update_service.{h,cpp}` (servicio de actualización controlado por la tarjeta SD) y la ruta HTTP de carga en paralelo en `main/modules/http/handlers/update/`.
> **No cubierto aquí:** el formato de la partición `ui_resources` (imágenes/fuentes/tema/idioma) en sí: consulte [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). Este documento solo describe cómo se *detectan y ejecutan* las actualizaciones de cualquier tipo, y trata `ui_resources` como uno de varios tipos de carga útil de actualización, junto con el firmware y la configuración.

Protección: `ESP3D_UPDATE_FEATURE`.

---

## Dos rutas de actualización independientes

| Ruta | Disparador | Dónde |
|---|---|---|
| **Actualización desde la tarjeta SD** | Archivos marcador presentes en la raíz de la SD en el **arranque** (o re-detectados a demanda) | `ESP3DUpdateService` (`esp3d_update_service.cpp`) |
| **Actualización por carga HTTP** | `POST /updatefw[?partition=<name>]` mientras el mando está en ejecución | `ESP3DHttpService::upload_to_updatefw_handler` / `updatefw_handler` (`main/modules/http/handlers/update/`) |

Ambas comparten el mismo **mecanismo de partición OTA** (APIs `esp_ota_*`) para el firmware, y el mismo mecanismo de **borrado+escritura de partición sin procesar** para `ui_resources`, pero por lo demás son rutas de código separadas, con puntos de entrada distintos. La ruta SD también gestiona dos tipos de carga útil que la ruta HTTP no gestiona: `config` (importación de ajustes INI) y las actualizaciones de temas/paquetes de idioma.

---

## Actualización desde la tarjeta SD — `ESP3DUpdateService`

### Archivos marcador (raíz de la SD, `esp3d_update_service.h:37-48`)

| Tipo | Archivo | Renombrado al tener éxito | Renombrado al fallar |
|---|---|---|---|
| Firmware | `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| Configuración | `/esp3dcnf.ini` | `/esp3dcnf.ok` | `/esp3dcnf.bad` |
| Partición de recursos de UI | `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| Paletas de temas | `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| Paquetes de idioma | `/ui_*.lng` (cualquier archivo que coincida con `ui_*.lng` en la raíz) | renombrado por el propio servicio de traducción, por archivo | idem |
| Parches de recursos | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | gestionado por `esp3d_resources_patch_sd()` | idem |

Si ya existe un archivo `.ok`/`.bad` de una ejecución anterior, `renameToOk()`/`renameToBad()` (`esp3d_update_service.cpp:170-222`) añaden un sufijo numérico (`esp3dfw.ok1`, `esp3dfw.ok2`, ...) en lugar de sobrescribirlo.

### Prioridad de `ESP3DUpdateType` (`detect()`, `esp3d_update_service.cpp:228-362`)

`detect()` comprueba en este orden fijo y se detiene en la primera coincidencia: **solo se aplica un tipo de actualización por arranque**:

1. `firmware` (`/esp3dfw.bin`, tamaño validado frente a `maxUpdateSize()` = tamaño de la siguiente partición OTA)
2. `config` (existe `/esp3dcnf.ini`)
3. `resources` (`/ui_resources.bin`, tamaño validado frente al tamaño de la partición `ui_resources`)
4. `theme_colors` (existe `/esp3dtheme.ini`)
5. `language_packs` (cualquier `/ui_*.lng` en la raíz)
6. `resource_patches` (cualquier `.bin`/`.fnt` bajo `/esp3dres/`)

Protegido por el ajuste `esp3d_check_update_on_sd` (`ESP3DState::off` omite la detección por completo) y requiere `canUpdate()` (debe existir una partición OTA siguiente válida).

### Integración en el arranque (`main/core/esp3d_x.cpp:180-284`)

```
begin()
 ├─ flashFs.begin() / sd.begin()
 ├─ if ESP3D_UPDATE_FEATURE and SD mounted:
 │    pendingUpdate = esp3dUpdateService.detect()   // detect only, no execution yet
 ├─ esp3dXValues.initialize()
 ├─ if ESP3D_DISPLAY_FEATURE: esp3dXui.begin()      // spawns UI task; update_screen
 │                                                   // reads getPendingUpdate() and
 │                                                   // shows progress once running
 └─ if pendingUpdate != none:
      (display build)  wait for first UI frame, then
                        esp3dUpdateService.begin(updateScreen::updateCallbackOnScreen,
                                                  detect_type=false, auto_reboot_on_fail=false,
                                                  delay=2000, waitForUpdateUiReady)
      (headless build)  esp3dUpdateService.begin(updateCallbackfn, false, false)
      return false  // boot does not continue past an update
```

En una compilación con pantalla, `begin()` se retrasa deliberadamente hasta que `esp3dXui.waitFirstFrameRendered(3000)` confirma que la pantalla de actualización es realmente visible, de modo que una actualización muy rápida (p. ej., un parche pequeño de `ui_resources`) no reinicie antes de que el usuario vea el progreso. `waitForUpdateUiReady` limita de forma similar el retraso de "mantenimiento" posterior a la finalización al tiempo que queda tras renderizar el estado final.

### Comportamiento de `begin()` (`esp3d_update_service.cpp:368-423`)

```cpp
bool begin(callback = nullptr, bool detectType = true,
           bool auto_reboot_on_fail = true, uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
```

- Si `detectType` es true, vuelve a ejecutar `detect()`; si no, reutiliza el tipo ya encontrado.
- Dirige a `executeFirmwareUpdate()` / `executeConfigUpdate()` / `executeResourcesUpdate()` / `executeResourcePatches()` / `executeThemeColorsUpdate()` / `executeLangPacksUpdate()` según el tipo.
- **Todas las rutas con éxito reinician** (`esp_restart()`), porque cada tipo de carga útil requiere un arranque nuevo para surtir efecto (nueva imagen de aplicación, nuevos valores de NVS o una partición `ui_resources` remapeada mediante `esp3d_resources_init()`).
- Si la actualización falla y `auto_reboot_on_fail` es true, reinicia igualmente (ruta de arranque sin pantalla/solo registro); si es false (ruta con pantalla), el fallo se devuelve al llamante y la pantalla de actualización muestra el error con un botón OK manual (`update_screen.cpp`).

### Actualización del firmware (`updateFW()`, `esp3d_update_service.cpp:430-591`)

Secuencia OTA estándar de ESP-IDF: `esp_ota_get_next_update_partition()` → `esp_ota_begin(OTA_WITH_SEQUENTIAL_WRITES)` → bucle de `fread`/`esp_ota_write()` por fragmentos (búfer de fragmento de 1024 B asignado en el montículo, no en la pila — `CHUNK_BUFFER_SIZE`) → `esp_ota_end()` → `esp_ota_set_boot_partition()`. El tamaño del archivo se valida frente al tamaño de la partición *antes* de `esp_ota_begin()` (rechaza archivos de 0 bytes y de tamaño excesivo). Ante cualquier fallo, el identificador OTA se aborta (`esp_ota_abort()`) y el archivo de origen se renombra a `.bad`.

### Actualización de la partición de recursos de UI (`updateResources()`, `esp3d_update_service.cpp:688-847`)

La misma forma de copia por fragmentos que el firmware, pero dirigida a la partición de datos `ui_resources` sin procesar (tipo `ESP_PARTITION_TYPE_DATA`, subtipo `0x42`, etiqueta `"ui_resources"`) mediante `esp_partition_erase_range()` + `esp_partition_write()` en lugar de la API OTA (las semánticas de imagen de aplicación no se aplican a una partición de datos). Antes de borrar, valida una cabecera de archivo de 16 bytes: magia `"ESP3"` (4 bytes) + `RESOURCES_VARIANT` (12 bytes, cadena de placa/variante), de modo que un archivo corrupto o de otra placa se rechaza **sin borrar la partición existente** (`esp3d_update_service.cpp:742-768`).

### Actualización de la configuración (`updateConfig()`, `esp3d_update_service.cpp:614-664`)

Delega en `ESP3DConfigFile` (`main/modules/config_file/`), un analizador de archivos INI que llama de vuelta a `ESP3DUpdateService::processingFileFunction()` (`esp3d_update_service.cpp:1127-1230`) por cada línea `[section] key = value`. Dicha función:
- Omite los valores iguales a `HIDDEN_SETTING_VALUE` (campos ofuscados/protegidos exportados por un volcado `.ok` anterior).
- Primero intenta `processSpecialValue()` (`esp3d_update_service.cpp:964-1121`) para los ajustes tipo enumeración que necesitan traducción cadena→enumeración (`radio_mode`, `sta_fallback`, `STA_IP_mode`, `TargetFW`, `output`, `NOTIF_TYPE`).
- Si no, busca el ajuste mediante la tabla generada por la X-macro (`findSettingByIni()`) y lo escribe con su tipo (`string_t`/`byte_t`/`integer_t`/`ip_t`), convirtiendo las escrituras booleanas habituales (`yes/on/true/1` frente a `no/off/false/0`) para los ajustes de tipo byte.
- Los pares `[section] key` desconocidos se registran y se omiten: **no** son un error (compatible hacia adelante y hacia atrás con archivos INI más antiguos o más nuevos).

`ESP3DProtectedKeys[]` (`esp3d_update_service.cpp:70-83`) lista las claves INI que `ESP3DConfigFile::revokeFile()` ofusca al producir el archivo `.ok`: actualmente `NOTIF_TOKEN1`, `NOTIF_TOKEN2`, `AP_Password`, `STA_Password`, `ADMIN_PASSWORD`, `USER_PASSWORD`, `BT_Pin`, `BLE_Passkey`. Se trata de un array terminado por nullptr (el terminador queda excluido de `ESP3DProtectedKeysSize`).

### Colores de tema / paquetes de idioma (`esp3d_update_service.cpp:876-958`)

Ambos delegan en funciones implementadas en otras partes (declaradas por adelantado para evitar arrastrar las cabeceras de LVGL a este archivo):
- `esp3d_theme_colors_update_from_sd()` — implementada en `main/display/esp3d_ui.cpp`, analiza `/esp3dtheme.ini` y escribe las paletas en la partición `ui_resources`.
- `esp3d_lang_packs_update_from_sd()` — implementada en `main/modules/translations/esp3d_translation_service.cpp`, convierte los archivos `/ui_*.lng` en blobs LNG1 que se escriben en las ranuras de idioma de `ui_resources`; renombra ella misma cada archivo procesado a `.ok`/`.bad` (a diferencia de las otras rutas, esto es por archivo, por lo que `renameToOk`/`renameToBad` no son llamadas por `ESP3DUpdateService` para este tipo).

Ambos requieren `ESP3D_SD_CARD_FEATURE && ESP3D_DISPLAY_FEATURE` (no hay variante sin pantalla: solo tienen sentido con una partición `ui_resources`, que solo existe en las compilaciones con pantalla). Detalles completos de la partición y del formato: [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Actualización por carga HTTP — `/updatefw`

Separada de la ruta SD: se trata de una carga en directo mientras el servidor HTTP está en ejecución, registrada como un manejador POST multipart (`main/modules/http/esp3d_http_service.cpp:559-570`, `_post_updatefw_upload_ctx`, `esp3d_http_service.cpp:130-136`).

### Ruta y selección del destino

`POST /updatefw[?partition=<name>]`: el parámetro de consulta `partition` se analiza en `esp3d_post_multipart_parser.cpp:108-120` **antes** de que se procese ningún dato de la carga, y se guarda mediante `ESP3DHttpService::setUpdateTargetPartition()` (`esp3d_upload_updatefw.cpp:83-86`). Si está vacío o es `"app"`, se selecciona la ruta OTA de firmware predeterminada; cualquier otro valor se busca como una partición de datos sin procesar, pero la implementación actualmente **solo incluye en la lista blanca `"ui_resources"`** (`esp3d_upload_updatefw.cpp:110-120`); cualquier otro nombre se rechaza antes de que se ejecute la búsqueda de la partición.

### Máquina de estados de la carga (`upload_to_updatefw_handler()`, `esp3d_upload_updatefw.cpp:88-281`)

Controlada por `ESP3DUploadState`: `upload_start` → `file_write` repetido → `upload_end` (o `upload_aborted` en caso de error).

- **Ruta de firmware** (`use_raw_partition == false`): `esp_ota_begin()` al inicio, `esp_ota_write()` por fragmento, `esp_ota_end()` + `esp_ota_set_boot_partition()` al final; `esp_ota_abort()` en caso de aborto.
- **Ruta de `ui_resources`** (`use_raw_partition == true`): `esp_partition_erase_range()` al inicio (tras una comprobación de la lista blanca y de espacio libre frente a `Content-Length`), `esp_partition_write()` por fragmento en el desplazamiento actual y comprobación de coincidencia de tamaño al final. Ninguna API `esp_ota_*` se aplica a una partición de datos que no sea de aplicación.
- Ambas rutas validan el `Content-Length` declarado frente al tamaño de la partición al inicio y frente a los bytes realmente recibidos al final (`ESP3DUploadError::not_enough_space` / `wrong_size`).

### Seguridad de LVGL en la ruta de `ui_resources` (solo compilaciones con pantalla)

Dado que `ui_resources` está mapeada en memoria y se lee en directo (XIP) desde la tarea de LVGL para las fuentes y las imágenes, `upload_to_updatefw_handler()` adquiere el bloqueo de LVGL (`get_lvgl_lock()`) durante **toda la duración** del borrado+escritura sin procesar, desde `upload_start` (`lvgl_pause_for_partition_write()`, `esp3d_upload_updatefw.cpp:51-56`) y lo mantiene hasta que el dispositivo se reinicia: si hay éxito, el manejador de respuesta del POST `/updatefw` reinicia de inmediato (`updatefw_handler()`, `esp3d_updatefw.cpp:27-36`); si falla, `upload_aborted` programa un reinicio con un retraso de 1 segundo mediante `esp_timer` para que la respuesta de error HTTP tenga tiempo de llegar al cliente (`schedule_restart_after_failed_partition_write()`, `esp3d_upload_updatefw.cpp:62-77`). El bloqueo no se libera deliberadamente a mitad de proceso: LVGL no debe renderizar nunca contra una partición escrita parcialmente, y la única recuperación segura es un reinicio (en el que `esp3d_resources_init()` valida la partición y recurre de forma segura si sigue siendo incorrecta).

### Autenticación

Los comentarios del controlador indican que la autenticación "ya se gestiona en multipart_parser" (`esp3d_updatefw.cpp:28`, `esp3d_upload_updatefw.cpp:91`), es decir, se controla aguas arriba en `esp3d_post_multipart_parser.cpp` y no se vuelve a comprobar en estos dos archivos.

---

## Informe de estado/progreso

`ESP3DUpdateStatus` (`idle`/`detecting`/`in_progress`/`success`/`failed`) y una cadena `uint8_t percent` + mensaje de estado se propagan mediante un `ESP3DUpdateProgressCallback` (`std::function<void(uint8_t, const char*)>`) que se pasa a cada llamada a `execute*()`:

- Compilaciones con pantalla: `updateScreen::updateCallbackOnScreen` (`main/display/screens/update_screen.cpp`) escribe el progreso en los observables de `ESP3DValues`, a los que se suscribe la pantalla de actualización (barra de progreso + etiqueta de estado; el botón OK aparece en caso de fallo para reiniciar manualmente).
- Compilaciones sin pantalla: `updateCallbackfn` — solo registra en el log.

`esp3dUpdateService.getStatus()`, `getErrorMessage()` y `getPendingUpdate()` se consultan de forma periódica desde `update_screen.cpp` y se informan mediante `[ESP420]`/`[ESP800]` (`esp3dUpdateService.maxUpdateSize()`, `canUpdate()`, `canUpdateResources()`, `maxResourcesUpdateSize()`).

---

## Apéndice: Archivos clave

| Archivo | Función |
|---|---|
| `main/modules/update/esp3d_update_service.h/.cpp` | Detección + ejecución de actualizaciones desde la tarjeta SD, todos los tipos de carga útil, procesamiento de la configuración INI |
| `main/core/esp3d_x.cpp:180-284` | Orquestación de detección/ejecución en el arranque, sincronización con la interfaz lista |
| `main/display/screens/update_screen.cpp` | Interfaz de progreso, visualización de errores, reinicio al pulsar OK |
| `main/modules/http/handlers/update/esp3d_updatefw.cpp` | Controlador de finalización del POST `/updatefw` (envía la respuesta, reinicia) |
| `main/modules/http/handlers/update/esp3d_upload_updatefw.cpp` | Máquina de estados de la subida multipart `/updatefw` (OTA o escritura directa de partición), seguridad del bloqueo de LVGL para `ui_resources` |
| `main/modules/http/esp3d_post_multipart_parser.cpp:108-120` | Analiza el parámetro de consulta `?partition=` antes de que comience la subida |
| `main/modules/config_file/` | `ESP3DConfigFile` — analizador INI genérico utilizado por la ruta de actualización de la configuración |
| `main/core/commands/esp420.cpp`, `esp800.cpp` | Informan de la capacidad/los límites de actualización (`[ESP420]`, `[ESP800]`) |

## Apéndice: Temas no cubiertos aquí

- El formato binario de `ui_resources`, su disposición de bytes y la lógica de remapeo en el arranque de `esp3d_resources_init()` — [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).
- Los mecanismos de actualización desde la tarjeta SD para `resource_patches`/`theme_colors`/`language_packs` en concreto (formatos de análisis) — también documentados en [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md); este documento solo explica cómo `ESP3DUpdateService` los detecta y los distribuye.
