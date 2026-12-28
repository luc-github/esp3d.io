---
title: "Módulo de ajustes"
---

# Módulo de ajustes

## Introducción

El módulo de ajustes proporciona la interfaz de configuración completa para el usuario del Pibot CNC pendant. Está compuesto por dos pantallas complementarias —una **Settings Screen** radial y una **Settings List Screen** con desplazamiento— que juntas exponen todos los parámetros configurables, desde la apariencia de la interfaz hasta los detalles del transporte CNC y el ajuste del movimiento de jog.

Ambas pantallas se ejecutan exclusivamente en LVGL Core 1 y siguen el ciclo de vida estándar de pantalla del mando: `create()` → uso activo → `prepareForDestruction()` → limpieza automática de LVGL `LV_EVENT_DELETE`. Todos los cambios se guardan de forma persistente en NVS mediante `ESP3DSettings` (`esp3dXsettings`) y surten efecto de inmediato o tras el próximo reinicio, según se indica para cada ajuste.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    main_screen["Pantalla principal\n(main_screen.cpp)"]
    settings["Pantalla de ajustes\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["Pantalla de lista de ajustes\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["Pantalla de idiomas"]
    output_selection["Pantalla de selección de salida"]
    baudrate["Pantalla de baudrate"]
    wifi_scan["Pantalla de escaneo de WiFi"]
    scan_bt["Pantalla de escaneo de BT"]
    server_scan["Pantalla de escaneo de servidor"]
    message_box["Pantalla de cuadro de mensaje\n(diálogos de confirmación)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["Pantalla de sondeo"]
    screen_timeout["Pantalla de tiempo de espera de la pantalla"]
    input_screen["Pantalla de entrada\n(texto / numérico / PIN)"]

    main_screen -->|"navegar a ajustes"| settings
    settings -->|"navegar hacia atrás"| main_screen
    settings -->|"Sección Editor de ajustes"| settings_list
    settings -->|"Sección Idioma"| languages
    settings -->|"Sección Selección de salida"| output_selection
    settings -->|"Configuración de salida (serial/uart_ext)"| baudrate
    settings -->|"Configuración de salida (WiFi socket/ws)"| wifi_scan
    settings -->|"Configuración de salida (BT)"| scan_bt
    settings -->|"Sección Escaneo de servidores"| server_scan
    settings -->|"Restablecer / Confirmación de fábrica"| message_box

    settings_list -->|"navegar hacia atrás"| settings
    settings_list -->|"Sondeo"| polling
    settings_list -->|"Tiempo de espera de la pantalla"| screen_timeout
    settings_list -->|"Ext. de archivo / SSID de WiFi / etc."| input_screen
    settings_list -->|"Olvidar WiFi / Confirmar olvido de BT"| message_box
```

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph Módulo de ajustes
        SS["SettingsScreen\n(clase base CircularMenuScreen)"]
        SLS["SettingsListScreen\n(clase base ListMenuScreen)"]
    end

    subgraph Marco de interfaz de usuario
        CMScreen["CircularMenuScreen\n(clase base)"]
        LMScreen["ListMenuScreen\n(clase base)"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph Superposiciones de estado
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph Servicios principales
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## Ciclo de vida de la pantalla

Ambas pantallas implementan el mismo patrón seguro de ciclo de vida en tres fases que se utiliza en todo el framework de la interfaz de usuario:

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + registrar componentes
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: Uso activo

    Caller->>Screen: navigateTo(target) mediante ESP3D_TRANSITION_START
    Screen->>Screen: cleanup_timer_cb() se activa
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE se activa
    Screen->>Screen: onScreenDestroy() - eliminar objetos C++
    Screen->>UIManager: unregisterScreen()
```

---

## Submódulos

| Submódulo | Archivo | Clase base | Propósito |
|---|---|---|---|
| [Pantalla de ajustes](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | Centro de menú radial — preferencias de la interfaz, tema, enrutado de salidas |
| [Pantalla de lista de ajustes](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | Editor de lista desplazable — ajuste de jog, credenciales de red, activación de funciones |

---

## Pantalla de ajustes — Resumen de alto nivel

La **Pantalla de ajustes** (espacio de nombres `settingsScreen`) es el punto de entrada principal desde la pantalla principal. Presenta un `CircularMenuScreen` (menú radial de iconos) cuyas secciones se compilan de forma condicional según las características de la compilación.

### Secciones del menú (condicional en tiempo de compilación)

| Sección | Protección de característica | Acción |
|---|---|---|
| Bloqueo de la interfaz | — | Alterna la visibilidad del botón de bloqueo del mando |
| Sonido | `ESP3D_BUZZER_FEATURE` | Activa o desactiva el zumbador |
| Rotación | `ESP3D_DYNAMIC_ROTATION_FEATURE` | El codificador ajusta la orientación de la pantalla (0°/90°/180°/270°) |
| Retroiluminación | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | El codificador ajusta el brillo del 0 al 100% |
| Idioma | — | Navega a la pantalla de idiomas |
| Tema | — | El codificador recorre los temas de la interfaz disponibles (vista previa en vivo) |
| Restablecer ajustes | — | Confirmación → `esp3dXsettings.reset()` → reinicio |
| Reinicio de fábrica | `ESP3D_FACTORY_FEATURE` | Confirmación → arranque de la partición de fábrica → reinicio |
| Editor de ajustes | — | Navega a la pantalla de lista de ajustes |
| Selección de salida | Compilaciones Ext de BT/WiFi/UART | Navega a la pantalla de selección de salida |
| Configuración de salida | — | Sensible al contexto: velocidad de serie / escaneo de WiFi / escaneo de BT |
| Escaneo de servidor | `ESP3D_IP_CNC_CLIENT_FEATURE` | Navega a la pantalla de escaneo de servidor |

### Modos del codificador

El menú circular admite tres submodos especiales del codificador además de la navegación normal entre secciones:

- `ESP3D_ENCODER_THEME` — recorre los temas; muestra los colores en vista previa en vivo antes de confirmar
- `ESP3D_ENCODER_ROTATION` — rota `pending_orientation_` en pasos de ±90°; se confirma o se cancela con Atrás/OK
- `ESP3D_ENCODER_BACKLIGHT` — ajusta el brillo en incrementos del 5%; se guarda en NVS al confirmar

Consulte [Pantalla de ajustes](settings_settings_screen.md) para obtener todos los detalles.

---

## Pantalla de lista de ajustes — Resumen de alto nivel

La **Pantalla de lista de ajustes** (espacio de nombres `settingsListScreen`) es un `ListMenuScreen` desplazable al que se llega desde la sección Editor de ajustes. Expone dos categorías de ajustes:

### Ajustes de navegación (abren una subpantalla o un diálogo)

- Intervalo de sondeo, tiempo de espera de la pantalla, extensiones de archivo
- Credenciales de red: WiFi SSID / contraseña / olvidar, BT PIN / clave de acceso BLE / olvidar host BT
- Transporte IP/WebSocket: dirección del servidor, puerto del servidor, ruta de WebSocket
- Pasos de jog y velocidades de avance de jog por eje (X/Y/Z/A/B/C)

### Ajustes de activación (se activan o desactivan con marca en el propio elemento)

- Macros activadas, sonda activada, cambio de herramienta activado
- Omitir el foco de seguridad, modo MPG (solo grblHAL), intercambiar RX/TX

La lista conserva la posición de desplazamiento entre navegaciones mediante `last_selected_index`. Los nombres de los ejes respetan la observable de nombres UVW `$376` de grblHAL (`axis_names`).

Consulte [Pantalla de lista de ajustes](settings_settings_list_screen.md) para obtener todos los detalles.

---

## Flujo de datos

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["Entrada de usuario\n(táctil / codificador / botones)"]

    subgraph Pantalla de ajustes
        SS_Read["Leer los valores actuales\n(zumbador, tema, retroiluminación…)"]
        SS_Write["Escribir los valores actualizados\n(conmutación / confirmación del codificador)"]
    end

    subgraph Pantalla de lista de ajustes
        SLS_Read["Leer los valores de los ajustes\n(pasos de desplazamiento manual, SSID de WiFi…)"]
        SLS_Write["Escribir los valores de los ajustes\n(en el callback OK)"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

---

## Puntos de integración

| Sistema | Usado por | Cómo |
|---|---|---|
| `ESP3DSettings` (`esp3dXsettings`) | Ambas pantallas | Lee/escribe todos los valores de configuración persistentes |
| `UIManager` (`ui_manager`) | Ambas pantallas | Tema, orientación, registro de pantallas, anclaje de superposiciones |
| `ESP3DTranslationService` | Ambas pantallas | Todas las etiquetas traducidas en tiempo de renderizado |
| `esp3d_sound` | Pantalla de ajustes | Alternancia de sonido + retroalimentación auditiva |
| `ESP3DCommands` | Pantalla de lista de ajustes | Detecta el tipo de transporte activo para elementos condicionales |
| `ConnectionStatusComponent` | Pantalla de ajustes | Superposición del estado de transporte en vivo |
| `FirmwareStatusComponent` | Pantalla de ajustes | Superposición del estado del firmware CNC en vivo |
| `messageBoxScreen` | Ambas pantallas | Diálogos de confirmación (restablecimiento, valores de fábrica, olvidar WiFi/BT) |
| `inputScreen` | Pantalla de lista de ajustes | Editores de texto/número/PIN para credenciales y valores de jog |
| `macroManager` | Pantalla de lista de ajustes | Carga/borra la lista de macros cuando cambia la alternancia de macro |

---

## Documentación relacionada

- [Núcleo del framework de UI](ui_core.md) — clases base de pantalla (`CircularMenuScreen`, `ListMenuScreen`)
- [Componentes de UI](ui_components.md) — `CircularMenuComponent`, `VirtualButtonsComponent`, `ListMenuComponent`
- [Pantallas comunes](common_screens.md) — `inputScreen`, `messageBoxScreen`, `languagesScreen`, `baudrateScreen`
- [Pantallas compartidas de CNC](cnc_shared.md) — pantallas hermanas: principal, jog, estado, macros, estado del firmware
- [Plataforma núcleo](esp3d_core.md) — `ESP3DSettings`, `ESP3DValues`, `UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — arquitectura del sistema de pantallas
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — patrones de seguridad de transiciones
