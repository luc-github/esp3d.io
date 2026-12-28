---
title: "Pantalla de estado de conexión"
---

# Pantalla de estado de conexión

## Introducción

La **Pantalla de estado de conexión** es un componente de interfaz LVGL a pantalla completa que ofrece visibilidad interactiva en tiempo real del enlace de transporte CNC activo, ya sea WiFi (STA), Bluetooth Classic (SPP), Bluetooth BLE (GATT), Serie/UART, USB serie, TCP Socket o WebSocket. Es el centro de diagnóstico al que acude el usuario cuando una conexión falla, se detiene o necesita gestionarse manualmente.

A diferencia del widget compacto `ConnectionStatusComponent` integrado en las pantallas operativas, esta es una pantalla modal *dedicada* que expone todo el ciclo de vida de la conexión: una cabecera con código de colores, los detalles del protocolo, la información del dispositivo y botones de acción contextuales que se adaptan al carácter de estado de conexión preciso informado por la capa de transporte.

**Archivos fuente:**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Capa de interfaz - LVGL / Core 1"
        CSS["connectionStatusScreen\n(namespace)"]
        GS["GenericScreen\n(base)"]
        VBC["VirtualButtonsComponent\n(3 botones)"]
        IS["inputScreen\n(entrada de PIN / contraseña)"]
    end

    subgraph "Sistema de valores"
        EV["ESP3DValues\n(almacén observable)"]
        CS_IDX["connection_status\n(char de transporte)"]
        SS_IDX["server_status\n(char de servidor)"]
        SOC_IDX["socket_server_status\n(opcional)"]
    end

    subgraph "Clientes de transporte - tareas en segundo plano"
        WiFi["ESP3DWifiClient\n(WiFi STA)"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n(registro de pantallas)"]
    end

    CSS -->|"posee"| GS
    GS -->|"posee"| VBC
    CSS -->|"se suscribe"| CS_IDX
    CSS -->|"se suscribe"| SS_IDX
    CSS -->|"se suscribe (opcional)"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"callbacks\n(tarea LVGL)"| CSS
    CSS -->|"registra"| UM
    CSS -->|"envía a"| WiFi
    CSS -->|"envía a"| BTS
    CSS -->|"envía a"| BTLE
    CSS -->|"envía a"| SER
    CSS -->|"envía a"| SOC
    CSS -->|"envía a"| WSC
    CSS -->|"navega a\n(si falla la autenticación)"| IS
```

La pantalla sigue los mismos patrones de ciclo de vida que `firmware_status_screen`: estado estático a nivel de módulo, transiciones basadas en temporizadores, la guarda `prepareForDestruction()` y el registro en UIManager, de modo que los desarrolladores que ya conozcan esa pantalla puedan navegar esta de inmediato. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para ver la descripción general del sistema de pantallas.

---

## Protocolo de caracteres de estado

El modelo de conexión utiliza un único `char` por capa lógica, publicado a través de `ESP3DValues`. Consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para ver la definición completa del protocolo.

| Char | Significado | Token de color de la barra de título |
|------|---------|-----------------------|
| `C`  | Conectado (transporte o servidor completamente establecido) | `ESP3D_ACCENT_SELECT_COLOR` (verde) |
| `R`  | Solo lectura / Pasivo (conectado, pero con control de CNC limitado) | `ESP3D_ACCENT_ACTION_COLOR` (naranja) |
| `T`  | Conectando (en curso, se muestra el spinner) | `ESP3D_ACCENT_ACTIVE_COLOR` (azul) |
| `A`  | Autenticación fallida (PIN / contraseña incorrectos) | `ESP3D_ACCENT_ACTION_COLOR` (naranja) |
| `.`  | Radio/transporte desactivado (no se intenta conectar) | `ESP3D_DISABLED_COLOR` (gris) |
| `?`  | Desconectado / desconocido | `ESP3D_ACCENT_ALERT_COLOR` (rojo) |

Se rastrean simultáneamente dos índices de estado independientes:

- **`connection_status`** → `transport_char_`: estado de la *capa de transporte* (asociación WiFi, enlace BT, disponibilidad del puerto serie).
- **`server_status`** → `server_char_`: estado de la conexión del *servidor CNC* sobre ese transporte (par del socket TCP, handshake de WebSocket). Solo tiene sentido cuando el cliente de salida es un cliente socket o WebSocket.

El carácter de estado **mostrado** lo calcula `computeDisplayChar()`, que refleja la misma lógica que utiliza `ConnectionStatusComponent::compute_display_state()` integrado:

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi activo, conectando CNC"]
    C -- "otro" --> E["display = server_char_"]
```

Esto garantiza que, cuando WiFi está conectado pero el par TCP/WS todavía no ha respondido, la pantalla muestre correctamente "Connecting" (azul, spinner) en lugar del "Connected" engañoso que se deduce solo de la capa de transporte.

---

## Disposición de los componentes

```mermaid
graph TD
    Screen["lv_screen\n(pantalla completa)"]
    Container["Contenedor GenericScreen\n(rotatable)"]
    TitleSection["Barra de título\n(color: getStatusColor())"]
    Icon["Icono status_s\n(a la izquierda del título)"]
    TitleLabel["Etiqueta de texto de estado\n(Connected / Connecting / ...)"]
    ContentBox["Área de contenido\n(column flex)"]
    TransportLabel["Etiqueta de transporte\n(Socket-TCP / Bluetooth / Serial)"]
    NetworkLabel["WiFi: etiqueta SSID\n(solo modo WiFi, con código de color)"]
    DetailLabel["Etiqueta de información del dispositivo\n(host:port / nombre BT+MAC / velocidad de baudios)"]
    SocketLabel["Estado del servidor socket\n(solo ESP3D_SOCKET_SERVER_FEATURE)"]
    Spinner["Spinner LVGL\n(se muestra cuando display == 'T')"]
    VButtons["VirtualButtonsComponent\n(3 botones)"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

El área de contenido usa LVGL `LV_FLEX_FLOW_COLUMN` con alineación centrada. El spinner se crea siempre en la columna, pero se oculta mediante `LV_OBJ_FLAG_HIDDEN` cuando no está en estado de conexión, lo que evita la sobrecarga de crear y eliminar objetos dentro de los callbacks.

---

## Disposición de los botones y máquina de estados

Los tres botones virtuales se sitúan en **izquierda / centro / derecha**, y su icono y su estado de habilitación se recalculan en cada callback de suscripción mediante `updateButtonsForStatus()`.

### Botón 0 — Acción de transporte (izquierda)

Controla la *capa de transporte*: la asociación WiFi, el enlace BT, la apertura/cierre del puerto serie.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : pulsar → connect()
    Connected --> Disconnected : pulsar → disconnect()
    AuthFailed --> InputScreen : pulsar → abrir la entrada de contraseña o PIN
    Connecting --> Connecting : botón deshabilitado - sin abortar
```

**Correspondencia de iconos por tipo de transporte:**

| Transporte | Estado `?` | Estado `C` | Estado `T` | Estado `A` |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s` (habilitado) | `no_wifi_s` | `wifi_s` (deshabilitado) | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (deshabilitado) | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (deshabilitado) | `unlock_b` |
| Serie / UART | `serial_m` | `disconnect_serial_m` | `serial_m` (deshabilitado) | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m` (deshabilitado) | — |

### Botón 1 — Acción del servidor (centro)

Presente solo en configuraciones de compilación concretas. El comportamiento depende de las banderas de función activas:

- **WiFi + Socket Client o WebSocket Client** (`ESP3D_SOCKET_CLIENT_FEATURE` o `ESP3D_WS_CLIENT_SERVICE_FEATURE`): controla la conexión TCP/WS con el host CNC. Oculto cuando el cliente de salida activo no es un cliente CNC basado en IP.
- **Serie / UART (sin BT, sin socket WiFi)**: muestra un botón «refresh init commands», visible solo cuando el transporte está conectado.
- **Compilaciones con BT**: siempre oculto (el host BT = servidor, capa de conexión única, sin control de servidor separado).
- **grblHAL, salida serie / USB + modo MPG** (`isMpgTokenControlAvailable()`, en cualquier compilación, tiene prioridad sobre el botón de actualización): control manual del token MPG (2026-12-02). `give_token_b` mientras el mando CNC tiene el token (`server_char_ == 'C'`): pulsar → `releaseMpgToken()` envía `0x8B`, grblHAL informa `|MPG:0`, el mando pasa a solo lectura (`R`, `read_only_s`) y **no** vuelve a solicitar el token, con lo que otros emisores (WebUI) obtienen el control. `take_token_b` cuando está en solo lectura o tras haberlo devuelto: pulsar → `takeMpgToken()`, la máquina de estados PASIVA envía `0x8B`. Oculto mientras el transporte no está conectado; `take_token_b` deshabilitado mientras el servidor no está listo. El botón izquierdo (desconexión serie) también devuelve el token cuando el mando lo tiene (`onUserDisconnect()` + `writeRawNow(0x8B)` antes de `disconnect()`). La liberación se rechaza (pitido de error) salvo que el mando esté ACTIVO y la máquina esté en `Idle` o `Alarm`. No se persiste: al arrancar, el mando toma el token como de costumbre. Ver [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5.
- **Flujo automático de token de grblHAL** (2026-12-02): el token también se devuelve tras `esp3d_mpg_idle_release` segundos sin un comando del mando (30 de forma predeterminada, 0 = nunca) y lo vuelve a tomar el siguiente comando normal del mando, que se descarta silenciosamente (`wasDiscardedForToken()`); el botón se mantiene para el control manual. `give_token_b` está deshabilitado salvo que `firmware_status` sea Idle / Alarm (`machineAllowsTokenRelease()`, la pantalla también se suscribe a `firmware_status`). Ver `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.
- **Visualización de solo lectura de grblHAL**: icono del título `read_only_s` cuando el carácter de visualización es `R` (establecido en la creación y en `updateDisplayForStatus()`); etiqueta de detalle serie / BT (velocidad en baudios, dirección BT) coloreada por `linkDetailColor()`: deshabilitado mientras el transporte está caído, advertencia mientras está conectado pero no en `C`, normal en cuanto está en `C`.

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : connect_telnet_b se muestra pero está desactivado
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' o 'R' o 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : pulsar → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : pulsar → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : pulsar → introducir credenciales
```

**Cambios en a14 (compilaciones de cliente IP CNC):**

- **Sin servidor guardado:** al pulsar el botón del servidor (o al conectarse WiFi durante el flujo de configuración de WiFi, `open_server_scan_when_connected`) se abre la [pantalla de búsqueda de servidores](network_scan_screens.md) en lugar de intentar conectar con nada.
- **Cliente en ejecución vs detenido:** `server_status` por sí solo no puede distinguir "reintentando" de "detenido por el usuario" (ambos informan `?` hasta que el enlace TCP está activo), por lo que la pantalla también comprueba si la tarea del cliente IP CNC está viva. En ejecución cubre conectado, solo lectura y reintentando; un cliente detenido por el usuario se muestra como no conectado, no como conectando. Tras una pulsación, el estado del botón se actualiza a partir del estado del cliente, ya que `server_status` puede no cambiar.
- **Alternativa a la búsqueda de servidores:** mientras la pantalla muestra que el cliente intenta llegar a su servidor, se activa un temporizador de un solo disparo (`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 s: un intento TCP puede tardar 10 s + 5 s de retardo de reintento); se desactiva en cuanto el servidor se conecta o el cliente se detiene. Al expirar se abre la búsqueda de servidores para que el usuario pueda confirmar o elegir otro servidor (el cliente sigue reintentando en segundo plano).
- **Flujo de configuración de WiFi:** cuando WiFi se conecta tras un cambio de SSID (que bloqueó la reconexión automática de CNC), la pantalla abre la búsqueda de servidores si no hay ningún servidor guardado; en caso contrario, conecta al guardado con la misma alternativa.

### Botón 2 — Atrás (Derecha)

Siempre presente y siempre habilitado. Activa la cadena estándar `cleanup_timer → transition_timer` que destruye de forma segura esta pantalla y navega a `config.return_screen` (normalmente `ESP3DScreenType::main`).

### Lo que muestra la pantalla (a14)

La pantalla se refiere únicamente al **enlace CNC**:

- La fila de WiFi se muestra y se controla solo cuando WiFi transporta el enlace CNC (salida socket / cliente WebSocket), sea cual sea el modo de radio (en el modo alternativo `wifi_ap_config` el usuario aún necesita ver el estado del WiFi para corregirlo). Con una salida serie / UART Ext, el WiFi (telnet remoto / de depuración) permanece invisible.
- La etiqueta de estado del servidor socket (telnet) se muestra solo en WiFi STA con una salida cliente CNC por WiFi.
- UART Ext usa el ajuste de velocidad en baudios serie cuando `UART_EXT_SAME_AS_SERIAL` está establecido.
- La apertura de la pantalla de escaneo BT está envuelta en `try` / `catch`; la pantalla se registra con `registerScreen(type, screen, prepareForDestruction)`.

---

## Flujo de datos de la suscripción

```mermaid
sequenceDiagram
    participant Transport as Tarea de transporte (Core 0)
    participant Values as ESP3DValues
    participant LVGL as Tarea LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: encolar actualización
    LVGL->>Values: handle() - se llama en cada tick de LVGL
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connected")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **Seguridad de hilos**: todas las llamadas a `lv_obj_*` se realizan en la tarea de LVGL (núcleo 1), porque `ESP3DValues::handle()` se llama desde el temporizador de tick de LVGL y los callbacks de suscripción se invocan de forma sincrónica desde `handle()`. Las tareas de transporte del núcleo 0 solo llaman a `set_value()`, que encola la actualización en un búfer circular seguro para hilos sin tocar los objetos de LVGL.

---

## Ciclo de vida de la pantalla

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["Restablecer el estado de transición\nmacro ESP3D_TRANSITION_RESET"]
    B --> C["Leer transport_char_ y server_char_ iniciales\ndesde ESP3DValues::get_value()"]
    C --> D["Configurar 3 entradas virtual_button_conf_t"]
    D --> E["new GenericScreen - nothrow"]
    E --> F["Construir el árbol de widgets de LVGL\nbarra de título, caja de contenido, etiquetas, spinner"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - opcional"]
    H --> I["UIManager::registerScreen()"]
    I --> J["Asociar LV_EVENT_DELETE → onScreenDestroy"]
    J --> K["Pantalla activa - recibe actualizaciones en vivo"]

    K --> L{El usuario pulsa Atrás}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\ndesuscribirse de todas\nscreen_instance_->prepareForDestruction()\nanular todos los punteros de la interfaz de usuario"]
    O --> P["transition_timer_cb se activa después de\nESP3D_TRANSITION_SCREEN_DELAY_MS"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

La protección de `prepareForDestruction()` (`is_prepared_for_destruction_` + `cleanup_executed_`) evita la doble anulación de la suscripción si un callback del temporizador y `onScreenDestroy` se disparan en rápida sucesión, un riesgo real en el modelo de eventos de LVGL durante transiciones rápidas. Este patrón se describe en detalle en [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Flujos de autenticación

### Fallo de autenticación WiFi (`transport_char_ == 'A'`)

El usuario pulsó Btn 0 mientras el estado del transporte es `'A'`. La pantalla abre `inputScreen` en modo alfanumérico (contraseña) y vuelve a `wifi_scan` al finalizar.

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (contraseña)
    participant Network as ESP3DNetwork

    User->>Screen: pulse el Btn 0 (icono unlock_b)
    Screen->>Screen: on_transport_release()
    Screen->>Screen: lee la sta_password almacenada en NVS
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: introduce la nueva contraseña → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T' y luego 'C' o 'A'
```

### Fallo del PIN de Bluetooth / passkey de BLE (`transport_char_ == 'A'`)

El auxiliar `openBTPinInput()` selecciona la longitud correcta del PIN (4 dígitos para BT Classic HC-06, 6 dígitos para la passkey de BLE) y el índice de ajuste de NVS en función del cliente de salida activo. Pasar `allow_empty=true` permite un PIN vacío, lo que significa que no hay autenticación (SEC_NONE).

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (PIN)
    participant BT as BTSerialClient o BTBleClient

    User->>Screen: pulse el botón 0 (icono unlock_b)
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true para el modo sin autenticación
    User->>IS: introduce el PIN o la clave → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 'T' y luego 'C' o 'A'
```

Consulte [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) para más detalles sobre los modos de teclado PIN y alfanumérico.

---

## Relación con ConnectionStatusComponent

El compacto `ConnectionStatusComponent` (definido por separado para cada variante de firmware CNC en `main/display/cnc/fluidnc/components/`, `main/display/cnc/grbl/components/` y `main/display/cnc/grblhal/components/`) es un **widget ligero integrable** que se muestra dentro de las pantallas operativas (pantalla de estado, pantalla de jog, pantalla de sondeo).

| Aspecto | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| Tipo | Widget en línea (icono + spinner) | Modal de pantalla completa |
| Propósito | Indicador de estado pasivo | Centro interactivo de diagnóstico y acciones |
| Botones | Ninguno — tocar abre esta pantalla | 3 botones de acción adaptativos |
| Navegación | Tocar → abre la pantalla `connection_status` | Botón atrás → vuelve a `return_screen` |
| Estado rastreado | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| Lógica de visualización | `compute_display_state()` | `computeDisplayChar()` (lógica idéntica) |
| Reintento de autenticación | No disponible | Flujo completo de reintroducción de PIN / contraseña |

Cuando el usuario toca el icono de `ConnectionStatusComponent`, un temporizador lanza `createScreen(ESP3DScreenType::connection_status)` con la pantalla padre establecida como `return_screen`, mostrando esta vista de pantalla completa.

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(widget integrado)"] -- "toque → temporizador" --> SCREEN["connectionStatusScreen\n(este módulo)"]
    SCREEN -- "Botón Atrás" --> PARENT["pantalla CNC principal\nmain / status / jog"]
```

---

## Guardas de funciones en tiempo de compilación

La pantalla se compila condicionalmente según las funciones de transporte activas. Solo las funciones habilitadas aportan código:

| Símbolo de preprocesador | Efecto en esta pantalla |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | Habilita el botón de transporte WiFi, la etiqueta de red (`WiFi: SSID`), `esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | Habilita el flujo de conexión / desconexión / PIN de BT Classic |
| `ESP3D_BT_BLE_FEATURE` | Habilita el flujo de conexión / desconexión / passkey de BLE |
| `ESP3D_SOCKET_CLIENT_FEATURE` | Habilita el botón central para la conexión CNC por socket TCP |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Habilita el botón central para la conexión CNC por WebSocket |
| `ESP3D_UART_EXT_FEATURE` | Habilita la conexión / desconexión del módulo UART externo |
| `ESP3D_SOCKET_SERVER_FEATURE` | Añade `socket_label_` que muestra el estado del servidor socket local (solo WiFi STA) |

> **Exclusión mutua**: `ESP3D_SOCKET_CLIENT_FEATURE` y `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` son mutuamente excluyentes a nivel de compilación, y esto se aplica mediante `cmake/sanity_check.cmake`. La lógica del botón central refleja este hecho: las compilaciones BT ocultan siempre Btn 1; las compilaciones WiFi + Socket lo muestran solo cuando el cliente de salida activo es un cliente IP. Consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la matriz completa de compatibilidad.

---

## Decisiones y restricciones de diseño clave

### Sin acceso a objetos LVGL desde tareas en segundo plano

Todas las llamadas `lv_obj_*` (texto de la etiqueta, color, visibilidad, spinner) se realizan exclusivamente dentro de los callbacks de suscripción y de liberación de botones, que se ejecutan en la **tarea LVGL (Core 1)**. Las tareas de transporte del Core 0 solo llaman a `ESP3DValues::set_value()`, que encola la actualización en un búfer circular seguro entre hilos sin tocar los objetos LVGL. Este es el patrón obligatorio para todas las actualizaciones de la interfaz en este proyecto: consulte la sección de restricciones de LVGL de `CLAUDE.md`.

### `prepareForDestruction()` antes de la navegación

Cualquier ruta de código que cree una pantalla nueva (pulsación de Back, entrada de PIN, redirección del escaneo WiFi) debe llamar primero a `prepareForDestruction()`, o bien proporcionarla como callback `prepare_current_screen_destruction`. Esto cancela la suscripción de todos los callbacks de valores antes de que empiece a desmontarse el árbol de objetos LVGL, y evita que los callbacks se disparen sobre un árbol de widgets parcialmente destruido durante el retardo de la transición.

### Asignación con `std::nothrow`

`GenericScreen` se asigna con `new (std::nothrow)` para evitar excepciones no capturadas en el contexto de LVGL. Una excepción no capturada en un callback de LVGL reiniciaría la placa. Si la asignación falla, se registra con diagnósticos del montículo y la función termina de forma anticipada, dejando la pantalla existente intacta.

### Imágenes de icono I4: sin recoloreado

El icono `status_s` de la barra de título usa el formato de imagen I4 (indexada de 4 bits) de LVGL 9.2. Aplicar `image_recolor` con `LV_OPA_COVER` sobre imágenes indexadas descarta de forma silenciosa el alfa de los píxeles, con lo que el icono queda invisible. La paleta está precalculada con píxeles casi blancos que se renderizan correctamente sobre todos los colores de fondo de la barra de título sin necesidad de un recoloreado en tiempo de ejecución.

### El spinner siempre en la columna flex

El spinner se crea una sola vez al crear la pantalla y se inserta en la columna flex del contenido. Se muestra u oculta con `LV_OBJ_FLAG_HIDDEN` según `computeDisplayChar() == 'T'`. Esto evita el coste de creación y eliminación de objetos LVGL dentro de un callback de suscripción que se dispara en cada cambio de estado.

### Etiquetas con código de color (modo WiFi + Socket)

En las compilaciones WiFi + socket/WebSocket, la etiqueta de red y la etiqueta de información del dispositivo usan un código de color de tres niveles que se actualiza en cada callback de estado:

- **Gris** (`ESP3D_DISABLED_COLOR`): WiFi no está asociado; el host CNC no es accesible.
- **Naranja** (`ESP3D_INDICATOR_WARNING_COLOR`): WiFi está activo, pero CNC no está conectado.
- **Texto normal** (`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`): las dos capas están conectadas.

---

## Documentación relacionada

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Descripción general del sistema de pantallas, clase base `GenericScreen`, registro de pantallas de UIManager
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Patrones de transición basados en temporizadores: `cleanup_timer`, `transition_timer`, la guarda `prepareForDestruction()`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Protocolo completo de estado de conexión (`U`, `T`, `C`, `?`, `A`), secuencia de inicialización compartida entre transportes
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Modal de entrada de PIN / contraseña `inputScreen`, usado en los flujos de reintento de autenticación
- [ui_components.md](ui_components.md) — `VirtualButtonsComponent`, `GenericScreen` y otros bloques de construcción de la interfaz compartidos
- [values.md](values.md) — Almacén observable `ESP3DValues`, API de suscripción, modelo de seguridad entre hilos
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Reglas de exclusión mutua de WiFi / BT / socket-client, presupuestos de recursos
