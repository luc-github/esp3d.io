---
title: "Módulo de punto de entrada"
---

# Módulo de punto de entrada

## Descripción general

El módulo de **punto de entrada** es el puente de un solo archivo entre el runtime de ESP-IDF y todo el firmware ESP3D-X. Consta de `main/main.cpp`, que contiene únicamente la función obligatoria `app_main()` requerida por ESP-IDF. Toda la lógica real de arranque se delega de inmediato en `ESP3DX::begin()`, lo que convierte a este módulo en una puerta de entrada reducida pero de gran importancia arquitectónica.

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

La clase `ESP3DX` (definida en `main/core/includes/esp3d_x.h`, implementada en `main/core/esp3d_x.cpp`) orquesta el arranque de cada subsistema en una secuencia estricta, ordenada por dependencias. Comprender esta secuencia es esencial para cualquiera que trabaje con el comportamiento de arranque, el condicionamiento de funciones o el presupuesto de memoria.

---

## Arquitectura

### Posición en el sistema

```mermaid
graph TD
    ESPIDF["Runtime de ESP-IDF\n(El planificador FreeRTOS se inicia)"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP: board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS Flash\nPersistencia de la configuración"]
    SETTINGS["ESP3DSettings\nConfiguración basada en NVS"]
    FS["Sistema de archivos de Flash\nFlash + SD opcional"]
    VALUES["ESP3DValues\nEstado del sistema observable"]
    UI["ESP3DXUi → tft_ui_task\nLVGL en el núcleo 1"]
    STREAM["ESP3DXStream\nCanalización de GCode"]
    NETWORK["ESP3DXNetwork → networkTask\nWiFi / BT en el núcleo 0"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` es llamado una sola vez por el planificador de ESP-IDF en el **núcleo 0** después de que todos los periféricos de hardware estén listos. Es un símbolo con enlace `C` (`extern "C"`) porque el código de arranque de ESP-IDF está en C, mientras que el firmware está en C++.

---

## Relaciones entre componentes

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\nBackend de registro serie"]
    BSP["board_init.h\nBSP (específico de la placa)"]
    NVS_LIB["nvs_flash (ESP-IDF)"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\nSistema de archivos"]
    UPDATE["esp3d_update_service.h\nOTA + actualización de recursos"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\nTraducciones"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"instancia y\nllama a begin()"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

Las líneas discontinuas representan subsistemas **opcionales en tiempo de compilación** controlados por indicadores de funcionalidad de CMake.

---

## Secuencia de inicialización (flujo de arranque)

`ESP3DX::begin()` se ejecuta en la tarea principal (núcleo 0) y sigue un orden estricto y secuencial. Los pasos marcados como `[optional]` solo se compilan cuando el indicador de funcionalidad de CMake correspondiente está activado.

```mermaid
sequenceDiagram
    participant IDF as Entorno de ejecución ESP-IDF
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Sistema de archivos en flash / SD
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [núcleo 0]
    Note over MAIN: Constructor de ESP3DX → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [borrar si está dañado]
    X->>BSP: board_init() [LCD, táctil, tick de LVGL]
    X->>SET: isValidSettingsNvs() → leer o reset()

    Note over X: [opcional] Zumbador, Lua, Sensor, USB, Cámara

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [opcional: SD_CARD_FEATURE]

    X->>UPD: detect() [opcional: UPDATE_FEATURE]
    Note over UPD: Escanea la SD en busca de firmware/configuración/recursos - todavía NO se aplica

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [opcional: DISPLAY_FEATURE]
    Note over UI: Lanza tft_ui_task en el núcleo 1 (bucle de LVGL)

    alt Actualización pendiente [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → aplicar la actualización + reiniciar
        Note over X: Devuelve false - el sistema se reinicia
    else Sin actualización
        X->>STR: esp3dXstream.begin() [canal de GCode]
        X->>NET: esp3dXnetwork.begin() [opcional: WIFI o BT]
        Note over NET: Crea networkTask en el núcleo 0
        X-->>MAIN: return true
    end
```

### Observaciones clave

| Paso | Notas |
|---|---|
| `esp3d_log_init()` | Se llama en el **constructor** de `ESP3DX`, antes de `begin()`. El backend de registro serie está activo desde la primera línea. |
| `board_init()` | Específico del BSP. Inicializa el panel de visualización, el controlador táctil, el temporizador de tick de LVGL y cualquier GPIO específico de la placa. Consulte la [documentación de los paquetes de soporte de placa](Board_Support_Packages.md). |
| Validación de NVS | Si NVS está dañado o la versión no coincide, se llama a `ESP3DSettings::reset()` para restaurar los valores predeterminados de fábrica antes de que nada más lea de los ajustes. |
| `esp3dXValues.initialize()` | Siempre se ejecuta con independencia del indicador de funcionalidad de pantalla. El código de red y CNC puede llamar a `set_value` / `get_value` incluso en compilaciones sin pantalla. |
| `esp3dXui.begin()` | Devuelve el control inmediatamente después de crear `tft_ui_task`. La interfaz se ejecuta de forma independiente en el **núcleo 1**. La tarea que la llama solo se bloquea cuando hay una actualización pendiente. |
| Ruta de actualización | Si se detecta una actualización, `begin()` espera a que la pantalla de actualización sea visible (`waitFirstFrameRendered`), aplica la actualización y después **devuelve `false`**. El sistema se reinicia. La ruta de arranque normal no llega a ejecutarse. |
| `esp3dXnetwork.begin()` | Crea `networkTask`, que inicializa la pila TCP/IP (`esp_netif_init`) y arranca WiFi o Bluetooth según la configuración de la compilación. WiFi y Bluetooth son mutuamente excluyentes (restricción de hardware). |

---

## Resumen de indicadores de funcionalidad

El comportamiento del punto de entrada cambia de forma significativa según los indicadores de compilación definidos en `CMakeLists.txt`:

```mermaid
graph TD
    FLAGS["Indicadores de funciones de CMake"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ tarea de interfaz, traducciones,\n  actualización de pantalla"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ detección de actualizaciones SD y\n  aplicación antes del arranque normal"]
    WIFI["ESP3D_WIFI_FEATURE\n→ networkTask con pila TCP/IP"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ networkTask con Bluetooth\n(mutuamente excluyentes con WiFi)"]
    SD["ESP3D_SD_CARD_FEATURE\n→ init del FS SD, detección de actualizaciones"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ init/deinit del host USB OTG"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ módulo de sonido (esp3d_sound)"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

Consulte `cmake/features.cmake` para las definiciones de macros y `cmake/sanity_check.cmake` para las reglas de exclusión mutua (por ejemplo, WiFi + BT, cliente de socket + WebUI).

**Fuentes de `main/CMakeLists.txt` (a14):**

- `TFT_UI_SERVICE` con `UI_TIER` = `SMALL` compila solo `display/small_ui` (panel de control autónomo de las placas de 1.47", sin nada de la interfaz del mando); cualquier otro nivel compila la interfaz del mando completa.
- `USB_CDC_DEVICE_SERVICE` añade `modules/usb_cdc_device` (cliente de dispositivo USB CDC, vea [Communication_Transports.md](Communication_Transports.md)).
- `ESP3D_LOG_BACKEND` = 5 añade `modules/log/usb_cdc` (vea [logging_backends.md](logging_backends.md)).

---

## Topología de tareas de FreeRTOS tras el arranque

Una vez que `begin()` se completa con éxito, el sistema se estabiliza en la siguiente distribución de tareas:

```mermaid
graph LR
    subgraph "Núcleo 0"
        MAIN_TASK["tarea principal\n(app_main retorna,\nla tarea se elimina)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(opcional)"]
        USB_TASK["usb_lib_task\n(opcional)"]
        CAM_TASK["Tarea de cámara\n(opcional)"]
    end

    subgraph "Núcleo 1"
        UI_TASK["tft_ui_task\n(manejador de LVGL)"]
    end

    subgraph "Estado compartido"
        VALUES_SYS["ESP3DValues\n(protegido con mutex)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **Restricción crítica**: LVGL es monohilo y se ejecuta exclusivamente en el **núcleo 1** dentro de `tft_ui_task`. Ninguna otra tarea debe llamar nunca a las API de LVGL de forma directa. Los datos compartidos se intercambian mediante `ESP3DValues` (observable, protegido con mutex). Consulte la [documentación del marco de interfaz y pantallas](UI_Framework_and_Screens.md) para conocer el modelo completo de hilos de LVGL.

---

## Detalle de la ruta de arranque de actualización

Cuando se detecta una actualización de firmware o de recursos en la tarjeta SD, la secuencia de arranque se desvía del funcionamiento normal:

```mermaid
flowchart TD
    A["begin() se inicia"] --> B[Inicio de FS + SD]
    B --> C{¿SD disponible?}
    C -- No --> D[Omitir detección de actualizaciones]
    C -- Sí --> E["UpdateService::detect()"]
    E --> F{¿Actualización encontrada?}
    F -- No --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - funcionamiento normal]

    F -- Sí --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\nmuestra update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\naplicar firmware / recursos / configuración"]
    O --> P{¿Éxito?}
    P -- Sí --> Q[waitUpdateCompletionRendered\n+ retardo fijo]
    P -- No --> Q
    Q --> R[Reinicio del sistema]
    R --> A
```

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [Plataforma principal e infraestructura](Core_Platform_and_Infrastructure.md) | Define `ESP3DX`, `ESP3DSettings`, `ESP3DValues`, `ESP3DCommands` y el sistema de registro inicializado en el arranque |
| [Paquetes de soporte de placa](Board_Support_Packages.md) | `board_init()` se llama directamente en `begin()` — proporciona pantalla, pantalla táctil y tick de LVGL para cada destino de hardware |
| [Marco de interfaz y pantallas](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` inicia la tarea de LVGL; el punto de entrada condiciona el flujo de actualización a `waitFirstFrameRendered` |
| [Integración con el firmware CNC](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` inicia la tarea del canal de GCode después de la comprobación de actualización |
| [Red y servicios web](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` crea la tarea de red (WiFi o Bluetooth, exclusivo de la compilación) |
| [Almacenamiento y configuración](Storage_and_Configuration.md) | Los sistemas de archivos flash y SD se inicializan al principio de `begin()`, antes de cualquier servicio que lea archivos |
| [Controladores de periféricos de hardware](Hardware_Peripheral_Drivers.md) | Controladores de bajo nivel utilizados por `board_init()` para la pantalla, la pantalla táctil, el codificador y el zumbador |
