---
title: "Descripción general del módulo `common_screens`"
---

# Descripción general del módulo `common_screens`

**Ruta:** `main/display/screens`

## Propósito

El módulo `common_screens` ofrece la biblioteca completa de pantallas LVGL reutilizables e independientes del firmware para el Pibot CNC Pendant. Está dividido en seis submódulos que en conjunto cubren todas las pantallas que la aplicación necesita fuera de los flujos específicos del firmware CNC (FluidNC, grbl, grblHAL). Cada submódulo se apoya en la infraestructura base definida en este mismo módulo y sigue un patrón de ciclo de vida común aplicado mediante macros (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`, `ESP3D_PREPARE_DESTRUCTION_GUARD`).

Todas las pantallas se ejecutan exclusivamente en el **núcleo 1** (la tarea de LVGL) y utilizan una destrucción en dos fases basada en temporizadores para evitar eliminar objetos de LVGL desde los callbacks de eventos.

---

## Resumen de submódulos

| Submódulo | Ruta | Pantallas principales |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h` | Clases base para todas las pantallas |
| `modal_dialog_screens` | `input_screen.h/cpp`, `message_box_screen.h/cpp` | Entrada de teclado, diálogos de confirmación/información |
| `network_scan_screens` | `wifi_scan_screen.cpp`, `scan_bt_screen.cpp`, `server_scan_screen.cpp` | Búsqueda y selección asíncronas de puntos de acceso WiFi, dispositivos BT y servidores mDNS |
| `settings_selection_screens` | `baudrate_screen.cpp`, `polling_screen.cpp`, `screen_timeout_screen.cpp`, `output_selection_screen.cpp`, `languages_screen.cpp` | Selectores de lista predefinida que se guardan en NVS |
| `connection_status_screen` | `connection_status_screen.h/cpp` | Centro de diagnóstico interactivo de la conexión de transporte/CNC |
| `system_lifecycle_screens` | `splash_screen.cpp`, `update_screen.cpp` | Pantalla de inicio y actualización de firmware/recursos desde la tarjeta SD |

---

## Arquitectura

### Posición en el framework de la interfaz de usuario

```mermaid
graph TD
    LVGL[LVGL - Núcleo 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← este módulo]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### Grafo de dependencias del submódulo interno

```mermaid
graph TD
    SBI[screen_base_infrastructure\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[modal_dialog_screens\ninputScreen · messageBoxScreen]
    NSS[network_scan_screens\nwifi · bt · server]
    SSS[settings_selection_screens\nbaudrate · polling · timeout · output · language]
    CSS[connection_status_screen]
    SLS[system_lifecycle_screens\nsplash · update]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|Usado por| NSS
    MDS -.->|Usado por| SSS
    MDS -.->|Usado por| CSS
```

### Jerarquía de clases

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : instancia
    GenericScreen <.. messageBoxScreen : instancia
    GenericScreen <.. connectionStatusScreen : instancia
    GenericScreen <.. splashScreen : lv_obj directo (sin GenericScreen)
    GenericScreen <.. updateScreen : instancia
    ListMenuScreen <.. baudrateScreen : instancia
    ListMenuScreen <.. wifiScanScreen : instancia
    ListMenuScreen <.. scanBTScreen : instancia
    ListMenuScreen <.. serverScanScreen : instancia
    ListMenuScreen <.. languagesScreen : instancia
    CircularMenuScreen <.. mainScreen : instancia (cnc_shared)
```

---

## Patrón de ciclo de vida compartido

Todas las pantallas de este módulo siguen el mismo patrón de destrucción en dos fases basado en temporizadores para cumplir con la restricción de un solo hilo de LVGL.

```mermaid
sequenceDiagram
    participant CB as Callback de eventos (Core 1)
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: Guardias activadas - eventos bloqueados
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → nueva GenericScreen
    Note over LVGL: lv_screen_load(next) (sin animación),<br/>luego lv_obj_del(old) de forma sincrónica
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

No hay animación de carga (eliminada) ni eliminación diferida: consulte
`docs/architecture/screen_transitions_flow.md` § *Eliminación de la pantalla anterior*.

Variables de protección clave compartidas por todas las pantallas:

| Variable | Función |
|---|---|
| `is_prepared_for_destruction_` | Bloquea la reentrada una vez que comienza la destrucción |
| `cleanup_executed_` | Hace que `prepareForDestruction()` sea idempotente |
| `transition_in_progress_` (static) | Evita transiciones de pantalla reentrantes |

---

## Detalles del submódulo

### `screen_base_infrastructure`

La capa de base. Proporciona tres clases base que utilizan todas las demás pantallas del proyecto:

- **`GenericScreen`** (`generic_screen.h`) — posee el objeto de pantalla de LVGL, un contenedor de contenido rotable y una tira de botones `VirtualButtonsComponent`. Se registra en `UIManager`.
- **`CircularMenuScreen`** (`circular_menu_screen.h`) — amplía `GenericScreen` con un selector de secciones radial (`CircularMenuComponent`). La usan `main_screen` y `settings_screen`.
- **`ListMenuScreen`** (`list_menu_screen.h`) — amplía `GenericScreen` con una lista de desplazamiento virtual (`ListMenuComponent`). La usan todas las pantallas basadas en listas.

### `modal_dialog_screens`

Dos diálogos superpuestos de pantalla completa que se invocan desde cualquier pantalla de la aplicación:

- **`inputScreen`** — entrada de teclado configurable (numérica, alfanumérica, PIN, lista separada por punto y coma). Valida el rango, los decimales, la longitud y los ceros iniciales opcionales.
- **`messageBoxScreen`** — diálogos tipados (`Information`, `Confirmation`, `Error`, `InformationWithAction`) con hasta tres botones de acción.

Ambos usan una **cadena de temporizadores de creación** (para permitir que quien los invoca termine su trabajo antes de que aparezca el diálogo) y una **cadena de temporizadores de cierre** (para destruir de forma segura y navegar fuera).

### `network_scan_screens`

Tres pantallas asíncronas de escaneo y selección que comparten un patrón idéntico: una base `ListMenuScreen`, una tarea de escaneo de FreeRTOS (fuera del hilo de LVGL), un temporizador de sondeo de 250 ms y un indicador de carga.

- **`wifiScanScreen`** — escanea AP 802.11, gestiona tres estados del controlador WiFi, solicita contraseñas mediante `inputScreen` y navega a `connectionStatusScreen`.
- **`scanBTScreen`** — escanea dispositivos BT Classic / BLE, admite la entrada de PIN y un temporizador de cuenta atrás que muestra la duración restante del escaneo.
- **`serverScanScreen`** — descubre servidores CNC mediante mDNS (`_telnet._tcp` o `_ws._tcp`) y se protege frente a una condición de carrera conocida entre TLSF y lwIP al reconectar.

### `settings_selection_screens`

Cinco selectores de lista de un solo propósito que escriben de inmediato en NVS y aplican el cambio en caliente:

| Pantalla | Clave NVS escrita | Efecto en caliente |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`, `esp3d_radio_mode` | Cambio en caliente o reinicio |
| `languagesScreen` | código de idioma activo | `ui_manager.setLanguage()` — sin reinicio |

### `connection_status_screen`

Un centro de diagnóstico de pantalla completa que muestra en paralelo el estado del transporte y del servidor CNC, con botones de acción adaptativos que cambian según el carácter del estado actual de la conexión (`C`, `T`, `A`, `?`, `.`). Se suscribe a los valores `connection_status` y `server_status` procedentes de `ESP3DValues`. Ofrece flujos de reintroducción de PIN/contraseña para fallos de autenticación.

### `system_lifecycle_screens`

Dos pantallas que enmarcan la vida operativa del dispositivo:

- **`splashScreen`** — se muestra al arrancar; carga macros, muestra el logotipo y realiza la transición automática tras 1 500 ms. Usa LVGL sin más (no `GenericScreen`) para minimizar la presión sobre la memoria heap en el arranque.
- **`updateScreen`** — se muestra cuando el servicio de actualización de la tarjeta SD detecta firmware, recursos o archivos de configuración pendientes. Usa fuentes incrustadas en el firmware (no XIP) porque la partición `ui_resources` puede borrarse mientras la pantalla está activa. El progreso se canaliza a través de `ESP3DValues` para mantener la seguridad entre hilos (la actualización se ejecuta en el Core 0 y LVGL en el Core 1).

---

## Dependencias clave

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

---

## Documentación de los componentes principales

| Documento | Contenido |
|---|---|
| `docs/architecture/screens_architecture.md` | Sistema de pantallas completo: `UIManager`, `ESP3DScreenType`, registro, orientación, ciclo de vida completo |
| `docs/architecture/screen_transitions_flow.md` | Patrón de transición segura basado en temporizadores; macros `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` |
| `docs/architecture/Input_system.md` | Enrutado del codificador físico, los botones, el interruptor y el potenciómetro hacia botones virtuales |
| `docs/ui_resources/ui_style_guide.md` | Arquitectura de `ThemeStyles`, funciones `apply*`, inventario de estilos por pantalla |
| `docs/ui_resources/theme_palette.md` | 26 tokens de color semánticos (constantes `ESP3D_*`), formato RGBA, valores por tema |
| `docs/guides/esp32_memory_constraints.md` | Guía práctica de la fragmentación del heap; reglas de asignación para compilaciones con recursos limitados |
| `docs/features/feature_resource_matrix.md` | Exclusión mutua de WiFi/BT/socket-client; presupuestos de RAM |
| `docs/features/mdns.md` | Servicios registrados en mDNS (relevante para `serverScanScreen`) |
| `docs/ui_resources/development.md` | Formato binario de la partición `ui_resources`; mecanismos de actualización con tarjeta SD (relevante para `updateScreen` y `languagesScreen`) |
| `docs/architecture/connection_management.md` | Ciclo de vida del transporte y protocolo de caracteres del estado de conexión |

## Módulos relacionados

- [network_scan_screens](network_scan_screens.md)


## Documentos de diseño (repositorio)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
