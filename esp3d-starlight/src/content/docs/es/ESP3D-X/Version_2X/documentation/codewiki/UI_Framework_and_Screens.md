---
title: "Framework de UI y pantallas"
---

# Framework de UI y pantallas

## Propósito

El módulo `UI_Framework_&_Screens` (`main/display/`) es la capa completa de pantalla e interacción del firmware del Pibot CNC Pendant. Es el propietario de cada píxel de la pantalla: el ciclo de vida de la tarea LVGL, el sistema de temas, la carga de recursos desde flash, la navegación entre pantallas, los componentes de widgets reutilizables y todas las pantallas de UI específicas del firmware CNC. Se ejecuta exclusivamente en el **núcleo 1** y es el único consumidor de las API de LVGL en toda la base de código.

El módulo está estructurado en cuatro niveles:

| Nivel | Submódulo | Responsabilidad |
|------|-----------|----------------|
| Base | `ui_core` | Ejecutor de tareas LVGL, `UIManager`, tokens/estilos de temas, cargador de recursos de flash |
| Componentes | `ui_components` | Widgets reutilizables: menú circular, menú de lista, panel, botones virtuales, teclado personalizado |
| Pantallas | `common_screens`, `activity_monitoring` | Pantallas agnósticas del transporte (splash, entrada, cuadro de mensajes, escaneo, selectores de ajustes) |
| UI de firmware CNC | `cnc_shared`, `fluidnc_module`, `grbl_module`, `grblhal_module` | Pantallas específicas de la máquina: principal, jog, estado, estado GC, archivos, sondeo, cambio de herramienta |

Junto a la UI del mando CNC existen otras dos compilaciones de UI, seleccionadas mediante CMake:

| Compilación | Carpeta | Estado |
|---|---|---|
| **Small UI tier** (`UI_TIER=SMALL` → `ESP3D_UI_SMALL`) | `main/display/small_ui/` (`ESP3DSmallUi`) | Panel de solo lectura básico y autónomo para pantallas pequeñas (1.47" 172×320). No utiliza nada de la UI del mando: tarea LVGL propia, solo fuentes y símbolos LVGL integrados (sin `ui_resources`). Páginas que se alternan con el botón de página de la placa: (1) icono de enlace remoto (WiFi STA / AP / USB / BT), estado de la red, IP, arco de progreso del trabajo o de la actualización; (2) estado de la tarjeta SD y SSID. `cmake/sanity_check.cmake` solo acepta `SMALL` (o sin definir) y requiere `TFT_UI_SERVICE=ON` |
| **UI de impresora 3D** (`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`) | `main/display/3dprinter/` | Trabajo inicial: pantalla principal, cabecera de la pantalla de ajustes y gestor de macros; las demás carpetas contienen marcadores de posición `dummy.c` |

---

## Arquitectura

### Descripción general del módulo

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["Marco de UI y pantallas (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\nSistema de temas / Recursos"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\nTemporizador de pantalla / Atenuación de la retroiluminación"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["Módulos específicos de firmware"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\nRouter de pantallas"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\nRouter de pantallas"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["Plataforma principal e infraestructura"]
        VALS["ESP3DValues\n(sistema observable)"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / Controladores de hardware"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["partición ui_resources\n(memoria flash, XIP)"]
    end

    subgraph CNC["Integración del firmware CNC"]
        GH["esp3dGcodeHandler\n(según el firmware de destino)"]
    end

    CORE -->|lee/escribe| SETS
    CORE -->|notifica la orientación| VALS
    CORE -->|se reinicia al cambiar el idioma| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|tarea fijada al Core 1| BSP
    ACT -->|backlight_set| BL
    ACT -->|suscribirse a server_status| VALS
    SHARED -->|suscribirse a observables| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|actualizar observables| VALS
```

### Ciclo de vida de la tarea de LVGL

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Núcleo 1)
    participant UM   as UIManager
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>Task: xTaskCreatePinnedToCore(Core 1)
    Task->>UM: ui_manager.initialize()
    UM->>UM: esp3d_resources_init() → spi_flash_mmap
    UM->>UM: esp3d_sound.reloadDefinitions() (compilaciones con buzzer)
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin() (destinos CNC)
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop Cada tick de LVGL
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### Pipeline de tema y estilo

```mermaid
flowchart LR
    PART["partición ui_resources\nblobs: tema 0..3\n104 bytes de tokens + nombre"]
    FALLBACK["esp3d_theme_palettes.h\nvalores predeterminados compilados"]
    TOKENS["ThemeTokens\n26 tokens RGBA semánticos\n(fondo, texto, acento, brillo,\ngrupos de indicadores)"]
    STYLES["ThemeStyles\n~40 objetos lv_style_t\nAPI apply*"]
    WIDGETS["Widgets LVGL\n(todas las pantallas y componentes)"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"partición ausente u obsoleta"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### Navegación de pantallas (flujo compartido de CNC)

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : conexión establecida o tiempo de espera agotado
    Main --> Jog : sección del menú → Jog
    Main --> Status : sección del menú → Estado
    Main --> Settings : sección del menú → Ajustes
    Main --> FirmwareStatus : sección del menú → Consola
    Settings --> SettingsList : subajustes
    Settings --> Information : acerca de
    Status --> GcState : vista 3, estado del analizador
    GcState --> Status : atrás
    SettingsList --> RangeEditor : sensibilidad de la rueda de mano
    RangeEditor --> SettingsList : establecer / atrás
    Status --> ChangeTool : M6 solicitado (evento del firmware)
    Jog --> ChangeTool : el usuario navega
    ChangeTool --> Probe : sonda opcional de herramienta
    Probe --> ChangeTool : resultado devuelto
    Status --> Files : menú de archivos
    Files --> Status : trabajo lanzado
    Files --> MessageBox : confirmar / eliminar
    MessageBox --> Files : devolver
    Settings --> ConnectionStatus : información de transporte
    Settings --> WiFiScan : conectar con WiFi
    Settings --> ServerScan : conectar con el servidor TCP
    Settings --> BtScan : conectar con el host BT
    Settings --> Baudrate : selección de baudios
    Settings --> Language : selector de idioma
    Settings --> ScreenTimeout : selector de tiempo de espera
    Settings --> Polling : selector de intervalo de sondeo
    Settings --> OutputSelection : selector de transporte
    Jog --> Input : editar paso/velocidad de avance
    Status --> Input : editar anulaciones
    Input --> Jog
    Input --> Status
```

La **alerta crítica** (`main/display/cnc/components/critical_alert.cpp`) no es un destino de navegación: se suscribe al valor `critical_alert` y abre un cuadro de mensaje encima de la pantalla que esté activa cuando una condición producida fuera de la interfaz necesite al usuario (desbordamiento de entrada, acción Recover).

### Unidades de trabajo (inch / mm)

Dos cabeceras compartidas llevan la lógica de unidades que utilizan varias pantallas:

- `main/display/esp3d_unit_sections.h` — las listas de paso de jog / velocidad de avance contienen una sección por unidad de trabajo (`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`); la sección se selecciona mediante G20 / G21 y nunca se realiza ninguna conversión.
- `main/display/cnc/screens/position_unit.h` — la etiqueta `mm` / `in` junto a las posiciones sigue la **unidad de informe** (`$13` / `report_inches`), no G20 / G21; también la insignia de WCS activo del botón de posición.

Detalle: [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

### Jerarquía de componentes

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        +handleEncoderEvent(lv_event_t*)
        +setDebounceThreshold(int64_t)
        #processEncoderStep(dir, step, total)*
    }
    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +updateOrientation(orientation)
        +updateThemeColor()
        +enableEncoderFor(index)
        +prepareForDestruction()
    }
    class ListMenuComponent {
        +move_up() / move_down()
        +updateItemList(items, count)
        +setEncoderInterceptCallback(cb)
        +prepareForDestruction()
    }
    class PanelComponent {
        +addItem(obj, values) int32_t
        +setFocusedItem(id)
        +enableEncoderFor(mode)
        +activateItem(id)
        +prepareForDestruction()
    }
    class VirtualButtonsComponent {
        +update_button(idx, icon, enabled)
        +simulate_click(idx)
        +updateOrientation(orientation)
        +attachSwitchEmulation(obj, n)$
        +prepareForDestruction()
    }
    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig) lv_obj_t*
        +set_type(obj, KeyboardType)
        +finalize_numeric_input(obj, allowLeadingZeros)
    }
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## Documentación de los componentes principales

| Submódulo | Ruta | Archivos principales | Documentación |
|-----------|------|-----------|---------------|
| **ui_core** — tarea de LVGL, UIManager, tema, recursos | `main/display/` | `esp3d_x_ui.h/cpp`, `esp3d_ui.h/cpp`, `esp3d_resources.cpp`, `esp3d_snapshot.h`, `esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md), [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — widgets reutilizables | `main/display/components/` | `circular_menu_component.h`, `list_menu_component.h`, `panel_component.h`, `virtual_buttons_component.h`, `custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — pantallas independientes del transporte | `main/display/screens/` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h`, `input_screen.*`, `message_box_screen.*`, `splash_screen.*`, `wifi_scan_screen.*`, `connection_status_screen.*`, `range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — tiempo de espera de pantalla/retroiluminación | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — pantallas CNC compartidas | `main/display/cnc/screens/` | `main_screen.cpp`, `jog_screen.cpp`, `status_screen.cpp`, `settings_screen.cpp`, `macros_screen.cpp`, `macro_manager.h/cpp`, `firmware_status_screen.cpp`, `information_screen.cpp`, `gc_state_screen.cpp`, `position_unit.h`; `components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — interfaz específica de FluidNC | `main/display/cnc/fluidnc/` | `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — interfaz específica de grbl | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — interfaz específica de grblHAL | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### Documentación relacionada

| Tema | Documento |
|-------|---------|
| Arquitectura de pantallas, base `GenericScreen`, patrones de registro | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Modo seguro de transición de pantalla basado en temporizadores | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Sistema de entrada (codificador, botones, interruptor, potenciómetro) | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Arquitectura del controlador de pantalla (SPI / RGB / I80, cálculo de orientación) | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| Formato binario de la partición `ui_resources`, `generate_resources.py`, actualización por SD | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 tokens de color semánticos, valores RGBA por tema, convenciones de diseño | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Arquitectura de `ThemeStyles`, catálogo `apply*`, inventario de estilos por pantalla | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Añadir/modificar iconos y fuentes, flujo de actualización con tarjeta SD | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| Flujos UX pantalla por pantalla de FluidNC / grblHAL | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| Sonidos de la interfaz (API semántica `ESP3DSoundEvent`, `ESP3D_SELECTION_BEEP` …) | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| Jog del codificador, ajuste de sensibilidad de la rueda | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| Estrategia de niveles de interfaz (SMALL / MEDIUM / BIG; panel de 1.47") | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| Restricciones de memoria (montón, fragmentación, WiFi frente a BT) | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## Restricciones críticas

| Regla | Motivo |
|------|--------|
| Todas las llamadas a `lv_obj_*` / `lv_style_*` deben estar dentro de `_lock_acquire` / `_lock_release` o dentro de los callbacks de eventos/temporizadores de LVGL | LVGL es estrictamente de un solo hilo en el Core 1 |
| Nunca destruir objetos de LVGL dentro de un callback de evento | Use temporizadores de limpieza con `lv_timer_create()` — consulte `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` solo desde la tarea de LVGL o antes de que se inicie | Las API `lv_style_*` no son seguras para hilos |
| Nunca llamar a `lv_obj_remove_style_all()` en widgets con estilo aplicado mediante `apply*Style()` | Los estilos son objetos compartidos; eliminarlos todos los retira del pool compartido |
| Después de `esp3d_resources_write_blob()`, la vista mmap queda obsoleta | El servicio de actualización debe reiniciarse inmediatamente después de una escritura de blob correcta |
| Todas las llamadas a `calloc`/`malloc` en el código de la pantalla deben comprobarse; registre el total libre + el bloque más grande en caso de fallo | El montón puede reducirse a ~10 KB en modo Bluetooth; un fallo de asignación silencioso hace que el sistema se bloquee |
