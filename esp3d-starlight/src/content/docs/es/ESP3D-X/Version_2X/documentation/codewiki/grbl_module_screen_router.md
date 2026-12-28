---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## Descripción general

`grbl_module_screen_router` es la capa centralizada de despacho de pantallas para el **objetivo de firmware CNC grbl**. Contiene una única función pública — `createScreen(ESP3DScreenType)` — que traduce un token de tipo de pantalla en una llamada concreta de creación de pantalla de LVGL. Todas las transiciones de pantalla del objetivo grbl se canalizan a través de este único punto de entrada, lo que ofrece al resto del sistema una API estable e independiente del firmware para la navegación.

El módulo se encuentra en:

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

Existe un homólogo estructuralmente idéntico (`grblhal_module_screen_router`) en `main/display/cnc/grblhal/screens/`. Ambos comparten la misma definición de enum y la misma lógica de enrutamiento; solo difieren en las implementaciones de pantalla específicas de cada firmware que incluyen.

---

## Arquitectura

### Posición en la jerarquía de la interfaz de usuario

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Common Screens\n(common_screens)"]
    CNCShared["CNC Shared Screens\n(cnc_shared)"]
    GrblSpecific["grbl-specific Screens\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"llama a createScreen(type)"| Router
    Router -->|"delegate en namespace::create()"| Common
    Router -->|"delegate en namespace::create()"| CNCShared
    Router -->|"delegate en namespace::create()"| GrblSpecific
    Router -->|"instancia con cfg"| ConnStatus
```

`UIManager` (consulte [ui_core.md](ui_core.md)) gestiona el registro de pantallas activas y controla el ciclo de vida de los objetos LVGL. Cuando se necesita una transición, llama a `createScreen()` con un token tipado; el router resuelve ese token hasta la función `namespace::create()` correcta sin que quien llama necesite saber qué archivos de implementación están implicados.

---

## Tipos principales

### Enumeración `ESP3DScreenType`

Definida en `esp3d_screen_type.h`. Cada destino navegable tiene un enumerador; varios se compilan condicionalmente en función de las marcas de hardware/características:

| Enumerador | Condición | Descripción |
|---|---|---|
| `none` | siempre | Centinela / sin pantalla |
| `splash` | siempre | Pantalla de arranque |
| `main` | siempre | Centro de navegación principal de CNC |
| `settings` | siempre | Menú circular de ajustes |
| `settings_list` | siempre | Lista de ajustes plana |
| `information` | siempre | Información del firmware / del dispositivo |
| `languages` | siempre | Selección de idioma |
| `baudrate` | siempre | Selector de velocidad en baudios |
| `polling` | siempre | Selector de intervalo de sondeo |
| `status` | siempre | Estado de CNC en tiempo real (avance, husillo, anulaciones) |
| `gc_state` (a14) | siempre | Subpantalla de estado GC de la pantalla de estado: estado del analizador, WCS G54–G59, unidad de trabajo G20/G21 (`gcStateScreen::create()`) |
| `range_editor` (a14) | siempre | Editor genérico de valores con límites; está en la enumeración, pero se abre directamente desde quien lo llama (`rangeEditorScreen::create(data)`), no a través del router |
| `jog` | siempre | Movimiento manual (jog) / movimiento de eje |
| `files` | siempre | Gestor de archivos (escaneo nativo de grbl) |
| `macros` | siempre | Gestor de macros |
| `change_tool` | siempre | Flujo de cambio de herramienta |
| `probe` | siempre | Flujo de sondeo |
| `firmware_status` | siempre | Registro de mensajes / estado del firmware |
| `connection_status` | siempre | Estado de la conexión de transporte + servidor |
| `message_box` | siempre | Diálogo modal de mensaje / confirmación |
| `input` | siempre | Entrada genérica de texto / numérica / PIN |
| `output_selection` | BT o WiFi o UART ext | Selector de salida de transporte |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Selector de tiempo de espera de la pantalla |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` | Escaneo de dispositivos Bluetooth |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | Escaneo de AP WiFi |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Escaneo de servidores CNC-over-IP |
| `update` | `ESP3D_UPDATE_FEATURE` | Actualización OTA / SD |
| `empty` | siempre | Centinela (fin de la enumeración) |

> **Nota:** `message_box`, `input` y `firmware_status` aparecen en la enumeración, pero no se despachan a través de `createScreen()`. Se trata de superposiciones modales que lanzan directamente las pantallas que las necesitan (p. ej. mediante `messageBoxScreen::show_confirmation()` o `inputScreen::show_numeric_input()`).

### Enumeración `ComponentType`

También definida en `esp3d_screen_type.h`. `UIManager` la usa como parte de la clave del registro de componentes (`screenType_componentType`):

| Enumerador | Componente LVGL |
|---|---|
| `generic_screen` | Base `GenericScreen` |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | Widget de cuadro de mensaje |
| `panel` | `PanelComponent` |

### Tablas de cadenas de depuración

Cuando `ESP3D_LOG` está activado, la cabecera también define dos matrices de cadenas y dos macros auxiliares:

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

Estos se utilizan en `createScreen()` para emitir una línea de registro legible por las personas en cada transición:

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## API pública

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**Seguridad de hilos / LVGL:** Debe llamarse exclusivamente desde la tarea de LVGL (Core 1). Todas las transiciones de pantalla utilizan callbacks de temporizador (`lv_timer_*`) para aplazar la destrucción y la creación fuera de los manejadores de eventos; `createScreen` es el último paso de esa secuencia aplazada.

**Manejo de errores:** Un valor `screen_type` desconocido registra un error con `esp3d_log_e` y recurre a `mainScreen::create()`, evitando que la pantalla quede en blanco.

---

## Enrutamiento de pantalla a espacio de nombres

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["languages\n→ languagesScreen::create()"]
    IN --> BAUD["baudrate\n→ baudrateScreen::create()"]
    IN --> POLL["polling\n→ pollingScreen::create()"]
    IN --> CONN["connection_status\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["scan_bt\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["wifi_scan\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["server_scan\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["output_selection\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"predeterminado / desconocido"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## Dependencias de componentes

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "Pantallas compartidas de CNC"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "Pantallas específicas de grbl"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph Pantallas comunes
        C1["splashScreen"]
        C2["languagesScreen"]
        C3["baudrateScreen"]
        C4["pollingScreen"]
        C5["connectionStatusScreen"]
        C6["wifiScanScreen"]
        C7["scanBTScreen"]
        C8["serverScanScreen"]
        C9["outputSelectionScreen"]
        C10["screenTimeoutScreen"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## Control de características en tiempo de compilación

Varios tipos de pantalla se excluyen por completo del binario cuando su característica subyacente está desactivada. Las mismas protecciones `#if` aparecen tanto en el enum (en la cabecera) como en el `switch` (en la implementación), lo que garantiza que el compilador nunca vea un enumerador no resoluble ni un símbolo `namespace::create` ausente.

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"habilita"| SBT["scan_bt"]
    WIFI -->|"habilita"| SWIFI["wifi_scan"]
    IP -->|"habilita"| SIP["server_scan"]
    BRT -->|"activa"| SBRT["screen_timeout"]
    UPD -->|"activa"| SUPD["update"]
    BT & WIFI & UART -->|"activa cualquiera"| SOUT["output_selection"]
```

Las banderas de características se declaran como `OPTION()` en `CMakeLists.txt` y se convierten en defines del preprocesador mediante `cmake/features.cmake`. Las restricciones de exclusión mutua (p. ej., Bluetooth y WiFi no pueden estar activas a la vez) se validan con `cmake/sanity_check.cmake`. Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la matriz de compatibilidad completa.

---

## Flujo de transición de pantalla

Toda la navegación sigue el patrón diferido basado en temporizadores que exige el modelo monohilo de LVGL (Core 1). `createScreen` es siempre el paso de *destino* — nunca destruye la pantalla anterior directamente.

```mermaid
sequenceDiagram
    participant User as Evento de usuario / de sistema
    participant CB as Callback de evento<br/>(tarea LVGL, núcleo 1)
    participant TTmr as transition_timer_cb<br/>(lv_timer, siguiente tick)
    participant CTmr as cleanup_timer_cb<br/>(lv_timer, tick posterior)
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: actualización de táctil / codificador / valor
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: Devuelve de inmediato: no se modifica ningún objeto de LVGL
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: (pantalla nueva activa)
    Router-->>TTmr: (devuelve)
    TTmr->>CTmr: programar cleanup_timer_cb
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: objetos de pantalla anteriores destruidos
```

> **Restricción de LVGL (crítica):** Los objetos de LVGL no deben crearse ni destruyerse nunca dentro del callback de eventos que desencadenó la transición. El patrón de dos temporizadores (transición y después limpieza) garantiza que ambas operaciones se ejecuten en ticks de LVGL separados, de forma segura fuera de la pila de eventos. Incumplir esto provoca fallos por uso tras liberación (use-after-free). Consulte [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) para ver la referencia autorizada.

---

## Caso especial de `connection_status`

El caso `connection_status` es el único que pasa una estructura de configuración a `create()`. El router codifica de forma fija `cfg.return_screen = ESP3DScreenType::settings`, lo que significa que el botón Atrás de la pantalla de estado de la conexión siempre devuelve a la pantalla de Ajustes. Quien necesite un destino de retorno diferente debe invocar `connectionStatusScreen::create(cfg)` directamente en lugar de pasar por el router.

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

La estructura `ConnectionStatusScreenConfig` (definida en `main/display/screens/connection_status_screen.h`) contiene el campo `return_screen` (valor predeterminado `ESP3DScreenType::main`) y, desde a14, `open_server_scan_when_connected` (valor predeterminado `false`, establecido por la pantalla de escaneo de WiFi; vea [connection_status_screen.md](connection_status_screen.md)).

---

## Comparación entre los routers de grbl y grblHAL

Ambos objetivos de firmware tienen un archivo de router estructuralmente idéntico. La única diferencia significativa es la implementación de `filesScreen` que se enlaza:

| Aspecto | grbl | grblHAL |
|---|---|---|
| Ruta del archivo | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| Enum / cabecera | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | Escaneo nativo de SD mediante `file_scan_task` + `scan_check_timer_cb` | Actualizaciones por push mediante `onFileEntryUpdate` + `watchdog_timer_cb` |
| Todas las demás pantallas | Enrutamiento e implementación idénticos | Enrutamiento e implementación idénticos |

Los dos cuerpos `switch` son idénticos. La selección del objetivo se produce en tiempo de compilación a través de `CMakeLists.txt`; solo se compila un objetivo de firmware por compilación.

---

## Documentación relacionada

| Tema | Referencia |
|---|---|
| Descripción general de la arquitectura de pantallas | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Patrones de transición segura entre pantallas | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Pantalla de archivos de grbl | [grbl_module_files.md](grbl_module_files.md) |
| Pantalla de sondeo de grbl | [grbl_module_probe.md](grbl_module_probe.md) |
| Pantalla de cambio de herramienta de grbl | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Componente de estado de la conexión de grbl | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Pantallas compartidas de CNC (estado, jog, macros, …) | [cnc_shared.md](cnc_shared.md) |
| Pantallas comunes (pantalla de inicio, escaneo, selectores de ajustes) | [common_screens.md](common_screens.md) |
| UIManager, tema y sistema de estilos | [ui_core.md](ui_core.md) |
| Matriz de compatibilidad de indicadores de función | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Flujos de UX pantalla por pantalla | [`docs/ux_flows/`](ux_flows/) |
