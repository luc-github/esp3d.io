---
title: "Módulo de zumbador (sistema de sonido)"
---

# Módulo de zumbador (sistema de sonido)

El módulo **zumbador** proporciona una respuesta audible para el firmware del mando ESP3D-X. Desde a14 es el **módulo de sonido** (`main/modules/buzzer/`, global `esp3d_sound`): el resto del firmware solo indica *qué ha ocurrido* (`ESP3DSoundEvent`), nunca cómo suena. El módulo resuelve cada evento en una lista de notas (valores predeterminados compilados, blob `ui_resources` o un `/esp3dsound.ini` del usuario), la secuencian con un único `esp_timer` y controla el hardware mediante una interfaz de backend. El único backend actual es un tono PWM en el controlador de zumbador LEDC; más adelante se puede añadir un backend de decodificador de audio sin tocar quienes lo llaman.

Referencia de diseño autorizada: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) (reglas de la API, motor, prioridades, límites, formato ini, estructura del blob). Justificación del diseño y trabajo pendiente: [sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md).

Se compila solo cuando `BUZZER_SERVICE` está activo (`ESP3D_BUZZER_FEATURE`); hoy solo `pibot_pendant_v1_0` lo activa.

---

## Tabla de contenidos

- [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
- [Capa 1 — Controlador de hardware](#capa-1--controlador-de-hardware)
- [Capa 2 — Módulo de sonido](#capa-2--módulo-de-sonido)
- [Definiciones y personalización](#definiciones-y-personalización)
- [Integración en la interfaz de usuario](#integración-con-la-interfaz)
- [Configuración a nivel de placa](#configuración-a-nivel-de-placa)
- [App de fábrica y zumbador del bootloader](#buzzer-de-la-app-de-fábrica-y-del-bootloader)
- [Configuración de la compilación](#configuración-de-compilación)
- [Módulos relacionados](#módulos-relacionados)

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Callers["Llamadores"]
        UI["Macros de la interfaz de usuario (esp3d_ui.h)\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\neventos · prioridades · límites\npila de silencio · ajuste habilitado"]
        DEF["Definiciones\nvalores predeterminados compilados (esp3d_sound_defaults.h)\no blob ui_resources 'sounds'"]
        TIM["esp_timer de disparo único\nsecuenciador de notas (tarea esp_timer, Core 0)"]
        BK["ESP3DSoundBackend\nbackend de tonos (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph Driver["hardware/common/drivers/buzzer/"]
        DRV["buzzer.c\nbuzzer_tone_start() / buzzer_tone_stop()\nLEDC PWM"]
    end
    UI --> SND
    CMD --> SND
    SET --> SND
    SND --> DEF
    SND --> TIM --> BK --> DRV
    BSP["board_init()\nbuzzer_configure(&buzzer_cfg)"] --> DRV
```

---

## Capa 1 — Controlador de hardware

**Ubicación:** `hardware/common/drivers/buzzer/` (`buzzer.c`, `buzzer.h`, `buzzer_config.h`)

El controlador solo inicia y detiene un tono PWM. La secuenciación y el temporizado pertenecen al módulo de sonido. Se han eliminado el antiguo `buzzer_bip()` bloqueante, el `buzzer_play()` basado en malloc + tarea y `buzzer_tone.h`.

| Función | Descripción |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | Configura el temporizador y el canal LEDC para el GPIO del zumbador |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | Inicia un tono continuo; no bloqueante, sin registro si tiene éxito, seguro desde un callback de `esp_timer`. `0` silencia el zumbador |
| `esp_err_t buzzer_tone_stop(void)` | Silencia el zumbador; no bloqueante, sin registro si tiene éxito |

`buzzer_config_t`:

| Campo | Significado |
|---|---|
| `output_invert` | Invertir el GPIO (zumbador activo en bajo) |
| `gpio_num` | GPIO del zumbador |
| `timer_idx` / `channel_idx` | Temporizador / canal LEDC |
| `freq_hz` | Frecuencia PWM predeterminada |
| `resolution_bits` | Resolución PWM |
| `duty_percent` | Ciclo de trabajo del tono 1–50 % = **volumen** (50 = más fuerte, un valor menor = más suave y menos corriente de alimentación); 0 (campo omitido) = 50 %, el comportamiento anterior |

---

## Capa 2 — Módulo de sonido

**Ubicación:** `main/modules/buzzer/`

| Archivo | Rol |
|---|---|
| `esp3d_sound.h` | API pública: `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | Motor: definiciones, límites, prioridades, secuenciador `esp_timer`, pila de silenciado, actualización de `/esp3dsound.ini` |
| `esp3d_sound_defaults.h` | **Generado** (ignorado por git) a partir de `resources/sounds/sounds_default.ini`: valores predeterminados compilados + ID del blob |
| `esp3d_sound_backend.h` | Interfaz de backend (interna) |
| `esp3d_sound_backend_tone.cpp` | Backend de tono (controlador del zumbador LEDC) |

### Eventos

`selection`, `forward`, `backward`, `active_item`, `back`, `response_no`, `error`, `lock`, `wakeup`, `success`, `startup`, `unlock` (`ESP3DSoundEvent`, en orden de almacenamiento — los eventos nuevos siempre se añaden al final).

### API de `ESP3DSound`

| Método | Descripción |
|---|---|
| `begin()` / `end()` | Inicio (idempotente, también recarga el estado de activación desde los ajustes) / parada |
| `reloadDefinitions()` | Apunta cada evento a su hueco en el blob `ui_resources` mapeado, o mantiene el valor predeterminado compilado |
| `enabled(fromSettings)` / `enable(on, toSettings)` | Activación / desactivación global (ajuste `esp3d_buzzer_on`) |
| `play(event)` | No bloqueante, desde cualquier tarea, mejor esfuerzo: se descarta si está desactivado o si se está reproduciendo un sonido de mayor prioridad |
| `playTone(freq_hz, duration_ms)` | Tono sin procesar para `[ESP250]`: 100–5000 Hz, 1–3000 ms; `ESP_ERR_INVALID_STATE` si está desactivado u ocupado, `ESP_ERR_INVALID_ARG` si está fuera de rango |
| `stop()` | Detiene el sonido actual |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | Pila de silenciado contada (cambio de herramienta, sonda…); no toca el ajuste |

### Motor

Un único `esp_timer` estático de un solo disparo secuencia las notas: sin tarea, sin cola, sin asignación en el heap en el momento de la reproducción. `play()` guarda el evento como pendiente bajo un spinlock y dispara el temporizador; el callback del temporizador (tarea esp_timer, núcleo 0) inicia / detiene las notas a través del backend fuera del spinlock, con un intervalo de 10 ms entre notas. El hardware solo se toca desde el callback, por lo que no hay acceso concurrente al LEDC. El callback comparte la tarea esp_timer con el temporizador de tick de LVGL: ninguna llamada a LVGL, ninguna llamada bloqueante, ningún registro en la ruta normal.

**Prioridad** — un sonido nuevo interrumpe al actual si su prioridad es ≥ la del actual, en caso contrario se descarta: 0 = `forward` / `backward`; 1 = `selection`, `back`, `active_item`, `response_no`; 2 = `error`, `lock`, `unlock`, `wakeup`, `success`, `startup`, tono sin procesar. Un error nunca es cortado por un clic del codificador, y los giros rápidos del codificador reinician el clic en lugar de acumularse.

**Límites** (aplicados en el momento de la reproducción) — máximo de notas / duración total por clase de evento, desde 1 nota / 40 ms (`forward`, `backward`) hasta 16 notas / 3000 ms (`startup`); las frecuencias fuera de 100–5000 Hz se reproducen como silencios. Tabla completa: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) "Limits".

---

## Definiciones y personalización

Fuente única de los sonidos predeterminados: `resources/sounds/sounds_default.ini`. `generate_resources.py` (con `tools/build_scripts/sound_defs.py`) deriva de él tanto el blob `sounds` de la partición `ui_resources` como la cabecera de reserva compilada.

- Arranque temprano: `esp3d_sound.begin()` usa los valores predeterminados compilados (la partición aún no está mapeada).
- `UIManager::initialize()` llama a `reloadDefinitions()` justo después de `esp3d_resources_init()`: los eventos leen entonces el blob mapeado (sin copia); un blob ausente, no válido o más antiguo (con menos eventos) mantiene los valores predeterminados compilados.

Rutas de personalización (mismo formato ini, se permiten archivos parciales):

| Ruta | Cómo |
|---|---|
| Tarjeta SD `/esp3dsound.ini` | Aplicado en el arranque por el servicio de actualización (`ESP3DUpdateType::sounds`): se combina con las definiciones actuales, se reescribe el blob, el archivo se renombra `.ok` / `.bad`, reinicio. Un error de sintaxis rechaza todo el archivo |
| Sobrescritura de placa | `boards/<board>/resources/sounds/esp3dsound.ini`, combinada en tiempo de compilación |
| Recompilación | Editar `sounds_default.ini` y recompilar `ui_resources` |
| Kit SD (`ui_resources_kit`) | Un `esp3dsound.ini` en la carpeta de sobrescrituras se integra en el `ui_resources.bin` recompilado |

Formato (una sección por evento, `notes = freq:duration_ms, …`, nombres de notas `C3`..`B8` con `#` opcional, `0` = silencio, `off` silencia el evento):

```ini
[error]
notes = 100:200
[forward]
notes = off
```

Guía de usuario: `docs/user documentation/ui_resources_customization.md`; ejemplo: `docs/ui_resources/esp3dsound.ini.example`.

---

## Integración con la interfaz

`main/display/esp3d_ui.h` asigna las macros de la interfaz a eventos (vacío cuando la función está desactivada): `ESP3D_SELECTION_BEEP` → `selection`, `ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`, `ESP3D_ACTIVE_ITEM_BEEP`, `ESP3D_BACK_BEEP`, `ESP3D_RESPONSE_NO_BEEP`, `ESP3D_ERROR_BEEP`, `ESP3D_LOCK_BEEP`, `ESP3D_UNLOCK_BEEP`, `ESP3D_WAKEUP_SOUND`, `ESP3D_SUCCESS_SOUND`, `ESP3D_STARTING_SOUND`; `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`. Consulte [ui_core.md](ui_core.md) §3.7.

---

## Configuración a nivel de placa

**Archivo:** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

`board_init()` lo pasa a `buzzer_configure()` cuando `ESP3D_BUZZER_FEATURE` está definido. PiBot: `BUZZER_PWM_DUTY_PERCENT` = 15 (reducido porque se sospecha que los picos de corriente del SC8002B durante pitidos rápidos y repetidos de tecla provocan reinicios por BROWNOUT, 2026-11-01, aún sin confirmar en hardware). El volumen se fija en tiempo de compilación: no hay ningún ajuste de volumen para el usuario.

El campo `output_invert` gestiona tanto los buzzers activos en alto como los activos en bajo sin cambiar la lógica del controlador: `!BUZZER_ACTIVE_HIGH_FLAG` invierte la señal GPIO para el hardware activo en bajo, manteniendo correcta la forma de onda de accionamiento en cualquier polaridad.

Las placas sin buzzer físico dejan `ESP3D_BUZZER_FEATURE` en OFF en su CMakeLists, o definen `BUZZER_PIN` como `GPIO_NUM_NC`. En este último caso, la comprobación `GPIO_IS_VALID_OUTPUT_GPIO` del controlador devuelve `ESP_ERR_INVALID_ARG` en el momento de la configuración.

---

## Buzzer de la app de fábrica y del bootloader

La aplicación de pruebas de fábrica y el bootloader personalizado utilizan implementaciones de buzzer totalmente independientes y minimalistas. Estas **no tienen ninguna dependencia** de la pila de buzzer del firmware principal.

### App de fábrica (GPIO bit-bang)

**Ubicación:** `boards/*/Factory/main/buzzer.c` y `buzzer.h`

Implementado como un bucle directo de conmutación de GPIO con `esp_rom_delay_us`. Sin LEDC, sin tareas de FreeRTOS.

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- No --> SKIP([return])
    E -- Sí --> F["Alternar el GPIO a BEEP_FREQ_HZ\ndurante BEEP_DURATION_MS ciclos"]
```

Las placas sin hardware de zumbador definen `BUZZER_PIN` como `GPIO_NUM_NC`; la guarda `GPIO_IS_VALID_GPIO(BUZZER_PIN)` convierte ambas funciones en no-ops seguros en esas placas.

### Bootloader personalizado (GPIO-LL)

**Ubicación:** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

Antes de que se inicie el planificador de RTOS, los hooks del bootloader usan `gpio_ll_set_level()` directamente, omitiendo completamente la capa de controlador:

| Función | Tono producido |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 100 ms de silencio → 3200 Hz 150 ms |

Estas funciones proporcionan confirmación auditiva de los eventos de restablecimiento de fábrica activados por botón durante la fase del bootloader, donde no hay heap, no hay RTOS y no hay configuración del periférico LEDC disponible.

### Resumen: Tres contextos del zumbador

```mermaid
graph LR
    A["Bootloader\ngpio_ll_set_level\nSin RTOS, sin heap"] --> B["App de fábrica\nConmutación de GPIO + esp_rom_delay_us\nSin LEDC, sin tareas"]
    B --> C["Firmware principal\nLEDC PWM + secuenciador esp_timer\nmódulo de sonido"]
```

Las aplicaciones Factory mantienen sus propias copias de `buzzer.c`, independientes del controlador principal del firmware.

---

## Configuración de compilación

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` lo convierte en `-DESP3D_BUZZER_FEATURE=1`. Sin él, el módulo de sonido no se compila, las macros de la interfaz de usuario están vacías, `board_init()` omite `buzzer_configure()` y no se asigna ningún temporizador ni canal LEDC.

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` llama a `buzzer_configure()` con el `buzzer_cfg` específico de la placa |
| [bsp_buzzer](bsp_buzzer.md) | Vista BSP del controlador |
| [ui_core](ui_core.md) | Macros de sonido de la UI, llamada a `reloadDefinitions()` en `UIManager::initialize()` |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` tono sin procesar, `[ESP910]` habilitar / inhabilitar |
| [update_service](update_service.md) | Actualización por SD de `/esp3dsound.ini` (`ESP3DUpdateType::sounds`) |
| [tools_resource_generation](tools_resource_generation.md) | Generación del blob `sounds` |
| [factory_app](factory_app.md) | Implementaciones independientes del zumbador en las aplicaciones de fábrica y en el bootloader personalizado |
