---
title: "Módulo grblHAL — Router de pantallas"
---

# Módulo grblHAL — Router de pantallas

El **router de pantallas de grblHAL** es el único punto de entrada para crear todas las pantallas de la interfaz en la variante de firmware grblHAL. Implementa el patrón *Factory*: quienes lo llaman proporcionan un valor del enum `ESP3DScreenType`, y el router delega en la función `create()` del espacio de nombres de pantalla correspondiente. Todas las guardas de compilación condicional que controlan las pantallas de funciones opcionales (Bluetooth, Wi-Fi, exploración de servidores, brillo, actualización OTA) están aquí; ningún otro código necesita saber qué tipos de pantalla están realmente compilados.

---

## Tabla de contenidos

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Posición en la arquitectura](#2-posición-en-la-arquitectura)
3. [Referencia de componentes](#3-referencia-de-componentes)
4. [Catálogo de tipos de pantalla](#4-catálogo-de-tipos-de-pantalla)
5. [Flujo de despacho](#5-flujo-de-despacho)
6. [Pantallas condicionadas por funciones](#6-pantallas-condicionadas-por-indicadores-de-funciones)
7. [Relación con el router de pantallas de grbl](#7-relación-con-el-router-de-pantalla-de-grbl)
8. [Diagrama de flujo de datos](#8-diagrama-de-flujo-de-datos)
9. [Dependencias](#9-dependencias)
10. [Reglas de diseño y restricciones](#10-reglas-de-diseño-y-restricciones)

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Archivo fuente** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **Cabecera** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **API pública** | `void createScreen(ESP3DScreenType screen_type)` |
| **Destino CNC** | grblHAL |
| **Hilo LVGL** | Núcleo 1 — solo debe llamarse desde la tarea de LVGL |

Todo el comportamiento en tiempo de ejecución del router consiste en una única instrucción `switch` sobre el enum `ESP3DScreenType`. Cada `case` llama a la función `create()` del espacio de nombres correspondiente y retorna. El router no mantiene ningún estado de pantalla en su interior.

---

## 2. Posición en la arquitectura

El router se sitúa en la frontera entre el **framework de la interfaz** (UIManager, ciclo de vida de las pantallas) y las **implementaciones de pantalla específicas de grblHAL**.

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[Enrutador de pantallas de grblHAL\nesp3d_screen_type.cpp]

    B --> C[Pantallas comunes\nscreens/]
    B --> D[Pantallas compartidas de CNC\ncnc/screens/]
    B --> E[Pantallas específicas de grblHAL\ncnc/grblhal/screens/]

    C --> C1[splash / main / settings\nlanguages / baudrate\npolling / update …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **Ver también**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — componente de pantalla `connection_status` conectado aquí
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — pantalla `change_tool`
> - [grblhal_module_files.md](grblhal_module_files.md) — pantalla `files`
> - [grblhal_module_probe.md](grblhal_module_probe.md) — pantalla `probe`
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — equivalente en grbl (estructuralmente idéntico)

---

## 3. Referencia de componentes

### enum `ESP3DScreenType` (`esp3d_screen_type.h`)

Una clase enum respaldada por `uint8_t` que nombra todas las pantallas posibles del sistema. Los routers de grblHAL y de grbl comparten esta misma enum; cada router compila únicamente las ramas `case` cuyas banderas de funciones estén activas.

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### Enum `ComponentType` (`esp3d_screen_type.h`)

Enumera subcomponentes reutilizables registrados en `UIManager`. Se usa en todo el sistema de pantallas, pero **no** es despachado por el propio router.

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)` (`esp3d_screen_type.cpp`)

La única función pública de este módulo.

| Aspecto | Detalle |
|---|---|
| **Firma** | `void createScreen(ESP3DScreenType screen_type)` |
| **Hilo** | Debe llamarse en el hilo de la tarea LVGL (Core 1) |
| **Efectos secundarios** | Llama al `create()` del espacio de nombres de una pantalla, que asigna objetos LVGL |
| **Ruta de error** | Valor de enum desconocido → `esp3d_log_e()` + recurre a `mainScreen::create()` |
| **Registro** | Al entrar: `esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**Caso especial de `connection_status`** — este es el único `case` que pasa una estructura de configuración a `create()`:

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

El destino de retorno está codificado de forma fija como `settings` para esta variante de firmware.

### Macro `SCREEN_STR(index)` (`esp3d_screen_type.h`)

Ayudante en tiempo de compilación que asigna un valor de `ESP3DScreenType` a una cadena legible para el registro. Solo se define cuando `ESP3D_LOG` está habilitado.

---

## 4. Catálogo de tipos de pantalla

La tabla siguiente lista todos los `case` que despacha el router de grblHAL, el espacio de nombres que llama y el módulo de origen que posee la implementación de la pantalla.

| `ESP3DScreenType` | Espacio de nombres llamado | Módulo propietario / documento |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *(opcional)* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *(opcional)* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *(opcional)* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *(opcional)* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *(opcional)* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *(opcional)* | `updateScreen` | [common_screens](grblhal_module.md) |

> **No se enrutan aquí:** `none`, `message_box`, `input`, `firmware_status`, `empty`
> Estos tipos de pantalla los gestionan directamente sus pantallas propietarias (superposiciones modales, componentes en línea) y nunca se solicitan mediante `createScreen()`.

---

## 5. Flujo de despacho

```mermaid
flowchart TD
    CALLER["Caller\n(UIManager / screen transition)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|velocidad de transmisión| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|sondeo| S_POLL["pollingScreen::create()"]
    SWITCH -->|estado| S_STAT["statusScreen::create()"]
    SWITCH -->|desplazamiento| S_JOG["jogScreen::create()"]
    SWITCH -->|macros| S_MAC["macrosScreen::create()"]
    SWITCH -->|cambiar herramienta| S_CT["changeToolScreen::create()"]
    SWITCH -->|sonda| S_PRB["probeScreen::create()"]
    SWITCH -->|archivos| S_FIL["filesScreen::create()"]
    SWITCH -->|pantalla de inicio| S_SPL["splashScreen::create()"]
    SWITCH -->|connection_status| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"pantallas opcionales\n(BT/WiFi/IP/OTA/Brillo)"| S_OPT["optional screen::create()"]
    SWITCH -->|predeterminado| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. Pantallas condicionadas por indicadores de funciones

Varias pantallas se compilan de forma condicional en función de indicadores de funciones (feature flags) definidos en tiempo de compilación. El router utiliza los mismos indicadores para incluir o excluir las ramas `case` correspondientes.

```mermaid
flowchart LR
    subgraph "Siempre compilado"
        A1[main / settings / status]
        A2[jog / probe / files]
        A3[macros / change_tool]
        A4[splash / information / languages]
        A5[baudrate / polling / settings_list]
        A6[connection_status]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[scan_bt]
    end

    subgraph "BT o WiFi o UART_EXT"
        B2[output_selection]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[wifi_scan]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[server_scan]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[screen_timeout]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[update]
    end
```

La pantalla `output_selection` se incluye cuando se activa **cualquiera** de los siguientes indicadores:
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **Nota sobre la memoria:** En ESP32 con Bluetooth activo, la memoria dinámica (heap) disponible puede reducirse a ~10 KB. Los indicadores de funciones que desactivan los servicios no utilizados reducen tanto el tamaño del binario como el uso de memoria dinámica en tiempo de ejecución. Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## 7. Relación con el router de pantalla de grbl

Los routers de grblHAL y de grbl son estructuralmente idénticos. Comparten:
- La misma enumeración `ESP3DScreenType` y la enumeración `ComponentType` (definidas en `esp3d_screen_type.h`)
- La misma lista de tipos de pantalla gestionados
- Los mismos condicionales de compilación según los indicadores de funciones

Solo difieren en los **espacios de nombres de implementación de pantalla** que declaran por adelantado y llaman:

| Pantalla | Llamadas del router de grbl | Llamadas del router de grblHAL |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

Todas las demás pantallas (comunes + compartidas por CNC) se resuelven a las mismas unidades de traducción `.cpp` físicas para ambos routers.

Consulte [grbl_module_screen_router.md](grbl_module_screen_router.md) para la variante de grbl.

---

## 8. Diagrama de flujo de datos

Este diagrama muestra el ciclo de vida de una solicitud de transición de pantalla, desde el momento en que se produce un evento de la interfaz de usuario hasta la creación del objeto LVGL.

```mermaid
sequenceDiagram
    participant Screen as Pantalla activa<br/>(p. ej. mainScreen)
    participant UIManager
    participant Router as createScreen()<br/>router de grblHAL
    participant Target as Pantalla de destino<br/>namespace::create()
    participant LVGL as LVGL<br/>(Core 1)

    Screen->>UIManager: solicitar transición (ESP3DScreenType)
    UIManager->>UIManager: programar una transición basada en temporizador
    note over UIManager: Patrón seguro de temporizador: nunca<br/>destruir objetos en el callback de evento
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: registro + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + diseño
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: identificador de objeto
    Target-->>Router: (devuelve)
    Router-->>UIManager: (devuelve)
```

> **Restricción de hilos de LVGL:** `createScreen()` **debe** llamarse desde la tarea de LVGL (Core 1). Los objetos de pantalla nunca deben crearse ni destruirse desde ISRs, tareas de FreeRTOS en el Core 0, ni dentro de callbacks de eventos de LVGL. Use `lv_timer_create()` para transiciones diferidas.
> Consulte [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) para conocer el patrón del temporizador de transición.

---

## 9. Dependencias

### Inclusiones directas

| Cabecera | Propósito |
|---|---|
| `esp3d_screen_type.h` | enum `ESP3DScreenType`, macro `SCREEN_STR`, declaración de `createScreen` |
| `esp3d_log.h` | macros de registro `esp3d_log()` / `esp3d_log_e()` |
| `screens/connection_status_screen.h` | estructura `ConnectionStatusScreenConfig` (la única inclusión directa de cabecera además de la cabecera propia del módulo) |

### Espacios de nombres declarados por adelantado

El router utiliza declaraciones por adelantado de espacios de nombres de C++ —sin inclusiones adicionales de cabeceras— para mantener el acoplamiento al mínimo. Cada espacio de nombres se resuelve en tiempo de enlace en la unidad de traducción `.cpp` de su pantalla.

```mermaid
graph LR
    R[Router de pantallas de grblHAL] -- "decl. anticipada" --> NS1[mainScreen]
    R -- "decl. anticipada" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "decl. anticipada" --> NS3[statusScreen]
    R -- "decl. anticipada" --> NS4[jogScreen]
    R -- "decl. anticipada" --> NS5["changeToolScreen\n★ específico de grblHAL"]
    R -- "decl. anticipada" --> NS6["probeScreen\n★ específico de grblHAL"]
    R -- "decl. anticipada" --> NS7["filesScreen\n★ específico de grblHAL"]
    R -- "decl. anticipada" --> NS8[macrosScreen]
    R -- "decl. anticipada" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### Dependencias en tiempo de ejecución (mediante UIManager)

El propio router no interactúa directamente con `UIManager`. Las funciones `create()` que invoca llaman internamente a `UIManager::registerScreen()`. Consulte la documentación de `UIManager` en el [módulo ui_core](grblhal_module.md).

---

## 10. Reglas de diseño y restricciones

### Añadir una nueva pantalla al router de grblHAL

1. **Defina el valor de la enumeración** en `ESP3DScreenType`, en `esp3d_screen_type.h`. Refleje el cambio en la matriz de depuración `screen_type_names[]` (mismo archivo, dentro de `#if ESP3D_LOG`).
2. **Añada una declaración anticipada** en `esp3d_screen_type.cpp`:
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **Añada un `case`** en `createScreen()`:
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. **Envuélvelo con una guarda de funcionalidad** si la pantalla es opcional:
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **Implemente `myNewScreen::create()`** siguiendo los patrones de temporizador de transición y de ciclo de vida de LVGL documentados en [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Invariantes

| Regla | Justificación |
|---|---|
| `createScreen()` solo se llama y devuelve | El router no mantiene ningún estado; todo el estado de la pantalla vive en la unidad de traducción propia de la pantalla |
| Cada `case` debe tener `break` | La caída al caso siguiente invocaría dos funciones `create()` de forma secuencial, produciendo objetos LVGL duplicados |
| Los tipos desconocidos recurren a `main` con un registro de error | Evita una pantalla en blanco ante valores de enum inesperados |
| `connection_status` siempre devuelve a `settings` | Política de la variante grblHAL impuesta a nivel del router; el router de grbl tiene la misma codificación fija |
| Todas las llamadas a `create()` se realizan en el Core 1 | LVGL es monohilo; el acceso desde el Core 0 provoca condiciones de carrera de datos y fallos de aserción |
| Todas las condicionales usan llaves `{}` | Las macros de registro (`esp3d_log`) se expanden a nada en producción; un `if (cond) esp3d_log(...)` sin llaves se convierte en `if (cond) ;` — flujo de control roto |

### Resumen de las restricciones de LVGL

- Nunca llame a `createScreen()` directamente desde un callback de evento de LVGL.
- Programe siempre la navegación con `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)`.
- Use `lv_obj_del_async()` (no `lv_obj_del()`) al eliminar una pantalla desde un contexto de evento.
- Aplique la detección de cambios antes de las llamadas a `lv_obj_*` para evitar redibujados innecesarios.

> Reglas completas de transición: [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> Descripción general de la arquitectura de pantallas: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> Guía de registro: [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
