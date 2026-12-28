---
title: "Pantallas de escaneo de red"
---

# Pantallas de escaneo de red

## Introducción

El módulo de **pantallas de escaneo de red** proporciona tres pantallas asíncronas de escaneo y selección que permiten al usuario descubrir y configurar puntos finales de red directamente desde la pantalla táctil del mando. Cada pantalla escanea un tipo diferente de destino de red, presenta los resultados en una lista desplazable y guarda la elección del usuario en NVS antes de iniciar la conexión.

| Pantalla | Archivo | Protección de compilación | Destino |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | Puntos de acceso WiFi (802.11) |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | Dispositivos Bluetooth Classic / BLE |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Servidores CNC detectados mediante mDNS |

Las tres pantallas comparten un patrón estructural idéntico: una base `ListMenuScreen`, una tarea de escaneo de FreeRTOS que se ejecuta fuera del hilo de LVGL, un temporizador de finalización sondeado, un indicador de carga y tres botones virtuales (**Seleccionar / Actualizar / Atrás**). Las secciones siguientes describen la arquitectura compartida y, después, documentan las especializaciones de cada pantalla.

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph UI_Framework["Framework de interfaz de usuario (LVGL - Core 1)"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens (módulo actual)"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["Dependencias externas"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|hereda de| GS
    LMS -->|es propietario de| LMC
    GS -->|es propietario de| VBC
    GS -->|se registra en| UM

    WSS -->|instancia| LMS
    BTS -->|instancia| LMS
    SSS -->|instancia| LMS

    WSS -->|escanea mediante| WIFI
    WSS -->|comprueba el modo| NET
    WSS -->|contraseña mediante| INP
    WSS -->|se conecta mediante| SOCK
    WSS -->|se conecta mediante| WS
    WSS -->|navega a| CONN

    BTS -->|escanea mediante| BT_S
    BTS -->|escanea mediante| BT_B
    BTS -->|comprueba el modo| NET
    BTS -->|PIN mediante| INP

    SSS -->|descubre mediante| mDNS
    SSS -->|comprueba el modo| NET
    SSS -->|se conecta mediante| SOCK
    SSS -->|se conecta mediante| WS

    WSS -->|lee/escribe| SETT
    BTS -->|lee/escribe| SETT
    SSS -->|lee/escribe| SETT

    WSS -->|errores mediante| MSG
    BTS -->|errores vía| MSG
    SSS -->|errores vía| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## Patrón de ciclo de vida común

Las tres pantallas siguen el mismo ciclo de vida, regido por temporizadores de LVGL y tareas de FreeRTOS.

```mermaid
sequenceDiagram
    participant Caller as Llamante (p. ej. settings_list_screen)
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as Tarea de escaneo de FreeRTOS
    participant Timer as scan_check_timer (250 ms)
    participant User as Usuario

    Caller->>create_X: create()
    create_X->>create_X: validar el modo de radio
    create_X->>LVGL: new ListMenuScreen(elemento inicial "cargando")
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + onScreenDestroy callback
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 ms → start_xxx_scan()

    note over LVGL: Pantalla visible, indicador de carga visible, botones ocultos

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: escaneo bloqueante (WiFi / BT / mDNS)
    Task-->>LVGL: scan_completed = true, vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb se activa
    LVGL->>LVGL: destroy_loading_spinner(), volver a habilitar los botones
    LVGL->>LVGL: updateItemList(results), move_to_index(current)

    User->>LVGL: táctil/codificador → seleccionar elemento O pulsar botón

    alt Elemento confirmado (Select / táctil)
        LVGL->>LVGL: guardar en NVS
        LVGL->>LVGL: iniciar la conexión
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else Actualizar
        LVGL->>LVGL: start_xxx_scan() (limpiar la caché primero)
    else Atrás
        LVGL->>LVGL: limpiar la caché, ESP3D_TRANSITION_START → ajustes
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: eliminar la instancia de ListMenuScreen
```

---

## Transición de pantalla y guarda de destrucción

Las tres pantallas utilizan un conjunto coherente de macros para evitar una doble liberación y las condiciones de carrera entre los callbacks de LVGL y las transiciones de navegación.

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : el usuario selecciona un elemento
    Confirming --> Destroying : "cleanup_timer_cb se activa - prepareForDestruction()"
    Displaying --> Destroying : Botón Atrás - prepareForDestruction()
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : el usuario lo confirma

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - delete ListMenuScreen"
```

Guardas clave del ciclo de vida:

| Variable | Propósito |
|---|---|
| `is_prepared_for_destruction_` | Establecida por `prepareForDestruction()`; evita la reentrada mediante `ESP3D_PREPARE_DESTRUCTION_GUARD` |
| `cleanup_executed_` | Evita que el cuerpo de limpieza se ejecute más de una vez |
| `transition_timer` | Cambio de pantalla diferido; destruido por `cleanup_timer_cb` antes de que se cree la siguiente pantalla |
| `cleanup_timer` | Cubre el intervalo entre la liberación del botón y la destrucción; creada por `ESP3D_TRANSITION_START` |

---

## Dependencias de componentes

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["wifiScanScreen"]
        BTS["scanBTScreen"]
        SSS["serverScanScreen"]
    end

    subgraph screen_base_infrastructure
        LMS["ListMenuScreen"]
        GS["GenericScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph modal_dialog_screens
        INP["inputScreen"]
        MSG["messageBoxScreen"]
    end

    subgraph connection_status_screen
        CONN["connectionStatusScreen"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> Consulte [screen_base_infrastructure](screen_base_infrastructure.md) para `ListMenuScreen`, `GenericScreen`, `ListMenuComponent` y `VirtualButtonsComponent`.
>
> Consulte [modal_dialog_screens](modal_dialog_screens.md) para `inputScreen` y `messageBoxScreen`.
>
> Consulte [connection_status_screen](connection_status_screen.md) para la pantalla de estado posterior a la conexión, utilizada tras la confirmación de las credenciales de WiFi.

---

## Estructuras de datos

Cada pantalla define una `struct` privada que contiene los datos de cada elemento. La struct se pasa de forma genérica a través de la API de elementos basada en `void*` de `ListMenuComponent`; el callback de visualización la vuelve a convertir al tipo concreto.

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found` (a14) es `false` para el servidor guardado añadido a la lista, aunque no respondió al escaneo mDNS.

---

## Infraestructura compartida de escaneo asíncrono

El siguiente flujo de datos es idéntico en las tres pantallas. Solo difieren la llamada de API bloqueante y el tipo de resultado.

```mermaid
flowchart TD
    subgraph LVGL_Thread["Hilo LVGL (Core 1)"]
        A["start_xxx_scan()"] --> B["Vaciar la lista\nCambiar el título a Escaneando"]
        B --> C["create_loading_spinner\nOcultar los 3 botones"]
        C --> D["esp3d_task_create_unpinned\n(xxx_scan_task, 4096 B de pila)"]
        D --> E["lv_timer_create\n(scan_check_timer_cb, 250 ms)"]
        E --> F{¿Escaneo completado?}
        F -->|No - siguiente ciclo| F
        F -->|Sí| G["stop_xxx_scan\ndestroy_loading_spinner\nMostrar los 3 botones"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["Tarea FreeRTOS (sin fijar)"]
        T["API de escaneo bloqueante\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["Construir el vector de resultados local\nMover a almacenamiento estático"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|crea| T
    S -.->|bandera consultada por| F
```

### Seguridad de la memoria

Todas las tareas de escaneo protegen el crecimiento del vector de resultados frente a `std::bad_alloc`. Si la asignación falla, el bucle se detiene y se muestran las entradas recopiladas hasta ese momento. `ListMenuScreen` se construye con `new (std::nothrow)` y se valida antes de registrarse en `UIManager`; un resultado nulo deja la pantalla anterior intacta.

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## Diseño de botones

Las tres pantallas utilizan la misma configuración de tres botones.

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| Botón | Sonido al pulsar | Acción al soltar |
|---|---|---|
| 0 – Seleccionar | `ESP3D_SELECTION_BEEP` | Invoca `onXxxItemClick` para el elemento enfocado |
| 1 – Actualizar | `ESP3D_SELECTION_BEEP` | Vacía la caché y vuelve a ejecutar el escaneo |
| 2 – Atrás | `ESP3D_BACK_BEEP` | Vacía la caché y transiciona a `settings` |

Los tres botones se ocultan mediante `show_button(N, false)` durante el escaneo activo y se restauran en `destroy_loading_spinner()`.

---

## Pantalla de escaneo WiFi (`wifiScanScreen`)

### Propósito

Escanea los puntos de acceso 802.11 visibles, los muestra ordenados por intensidad de señal (descendente) y permite al usuario conectarse seleccionando un AP. Las redes protegidas muestran una solicitud de contraseña mediante `inputScreen`.

### Compatibilidad con el modo de radio

La pantalla protege la creación con una comprobación del modo de radio. Gestiona tres estados distintos del controlador WiFi en el momento del escaneo:

| Modo de radio | Estado del controlador en el escaneo | Comportamiento |
|---|---|---|
| `wifi_sta` | STA en ejecución | `esp_wifi_scan_start()` se ejecuta directamente |
| `wifi_ap_config` | Solo AP (`WIFI_MODE_AP`) | Cambia temporalmente a `WIFI_MODE_APSTA`; restaura `WIFI_MODE_AP` después del escaneo |
| Cualquiera (SSID vacío / sin inicializar) | Detenido o no inicializado | `esp_wifi_init()` completo + `set_mode(STA)` + `start()`; se libera después del escaneo |

### Diseño de los elementos de la lista

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **SSID activo** (coincide con el valor NVS `esp3d_sta_ssid`): se muestra con `LV_SYMBOL_OK` en `ESP3D_INDICATOR_SUCCESS_COLOR`
- **Icono de candado** (`ESP3D_SYMBOL_LOCK`): se muestra cuando `authmode != WIFI_AUTH_OPEN`
- Los SSID largos se truncan con `LV_LABEL_LONG_DOT`; el ancho de la etiqueta se reduce dinámicamente cuando están presentes el porcentaje de señal y/o el icono de candado

### Flujo de selección y credenciales

```mermaid
flowchart TD
    A[El usuario selecciona el AP] --> B{¿Protegido?}
    B -->|No| C[Escribir el SSID en NVS\nBorrar la contraseña en NVS]
    B -->|Sí| D[Guardar el índice de selección de la lista\nLeer la contraseña actual de NVS]
    D --> E["inputScreen::show_text_input\n(Cancelar vuelve a wifi_scan)"]
    E -->|onPasswordOK| F[Escribir el SSID + la contraseña en NVS]
    C --> G["Escribir esp3d_radio_mode = wifi_sta\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["Ir a connectionStatusScreen\n(return_screen = settings,\nopen_server_scan_when_connected = true)"]
```

`open_server_scan_when_connected` (a14): una vez que WiFi se conecta, la pantalla de estado de la conexión salta a la pantalla de búsqueda de servidores cuando la salida es un cliente CNC con IP WiFi y todavía no se ha guardado ninguna dirección de servidor, de modo que la configuración de WiFi continúa con la elección del servidor.

**Enter manually (a14).** La primera fila de la lista es siempre una entrada «Enter manually» (`APInfo::is_manual`), para una SSID oculta o un punto de acceso que el escaneo no detecta. OK abre un campo de texto precargado con la SSID guardada; `onManualSsidOK()` guarda la SSID igual que lo hace una selección de la lista y después `scheduleManualPasswordInput()` abre el campo de contraseña desde un temporizador corto cuando la pantalla vuelve a estar visible (se acepta una contraseña vacía: la seguridad de una SSID escrita a mano es desconocida). El final del flujo es el mismo que para un AP de la lista. Cancel en cualquier paso devuelve a los resultados del escaneo sin guardar.

> Se usa `setModeAsync()` en lugar del `setMode()` sincrónico para evitar bloquear la tarea de LVGL durante toda la reconexión de WiFi (`xEventGroupWaitBits(portMAX_DELAY)`, hasta 10 reintentos).

### Caché de los resultados del escaneo

`scanned_aps_` se **conserva** durante la transición a `inputScreen`, de modo que la lista se restaure al instante al pulsar Cancel. El índice `saved_selection_` restaura el resaltado en el elemento que estaba enfocado anteriormente. La caché solo se borra con **Refresh** o **Back**.

### Claves NVS escritas

| Índice de ajuste | Valor escrito |
|---|---|
| `esp3d_sta_ssid` | SSID del AP seleccionado |
| `esp3d_sta_password` | Contraseña (vacía para redes abiertas) |
| `esp3d_radio_mode` | `wifi_sta` (garantiza que `begin()` se conecte automáticamente en el próximo arranque) |

### Tarea de escaneo

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS, sin fijar a un núcleo)"] --> S["esp_wifi_scan_start\n(bloqueante, máx. 15 AP)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["Filtro: getSignal > 0\nOrden: descendente por RSSI numérico"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["Restaurar WIFI_MODE_AP si scan_was_ap_config\nDetener/desinitizar el controlador si scan_started_driver"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

## Pantalla de escaneo Bluetooth (`scanBTScreen`)

### Propósito

Busca dispositivos Bluetooth Classic (SPP) o BLE (GATT) cercanos y permite al usuario seleccionar uno como host CNC. BT Classic requiere una confirmación de PIN (vacío = `SEC_NONE`); BLE se conecta directamente utilizando el mecanismo de emparejamiento propio de la pila.

El regreso a la pantalla de ajustes desde el escaneo BT está envuelto en `try` / `catch` (a14): una excepción en `createScreen()` se registra en el log en lugar de terminar el programa. Cada elemento registra su `signal_strength`.

### Temporizador de cuenta atrás

Dado que el escaneo BT tiene una duración máxima conocida (devuelta por `getScanMaxDuration()`), la etiqueta del spinner muestra una cuenta atrás en tiempo real. Cada tick de `scan_check_timer_cb` recalcula los segundos restantes a partir de `(scan_max_duration - elapsed_ms) / 1000` y actualiza la etiqueta.

### Diseño de los elementos de la lista

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **Ninguno** (MAC `00:00:00:00:00:00`): siempre primero; no selecciona ningún host
- **Dispositivo conectado actualmente**: si no aparece en los resultados del escaneo, se inserta en la posición 1 sin porcentaje de señal
- Los dispositivos cuyo nombre queda vacío tras `str_trim` se descartan del conjunto de resultados

### Flujo de PIN de BT Classic

```mermaid
flowchart TD
    A[El usuario selecciona el dispositivo BT Classic] --> B[Guarda selected_index_\nGuarda pending_address_ y pending_name_]
    B --> C["Lee el PIN actual de NVS\ninputScreen::show_pin_input\n(allow_empty=true significa SEC_NONE)"]
    C -->|onBtPinOK| D[Escribe el PIN en NVS\nEscribe la dirección MAC en NVS]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["Navega a los ajustes\nmediante lv_timer 100 ms"]
    C -->|Cancelar| G[Restaura saved_selection_\nVuelve a la lista scan_bt]
```

### Flujo de BLE

La selección de BLE guarda la dirección de inmediato y llama a `btBleClient.connect()`. No se muestra ninguna subpantalla. `refresh_visible_items()` actualiza en el sitio el marcador del dispositivo activo en la lista existente.

### Entrada manual (a14)

Justo después de "Ninguno", la lista incluye una entrada "Entrada manual" (centinela de dirección `MANUAL_ENTRY_ADDRESS = "manual"`, nunca una dirección BT válida), para un host que el escaneo no encuentra. `openManualAddressInput()` abre un campo de texto precargado con el host guardado; `validateBTAddress` acepta `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` o `AABBCCDDEEFF` (con mayúsculas o minúsculas) y rechaza cualquier otra cosa (pitido de error). `onManualAddressOK()` conserva el nombre guardado cuando la dirección es la guardada (`manualHostName()`), y después: **BLE** guarda la dirección y conecta, igual que con un dispositivo listado; **BT Serial** establece `manual_pin_pending_` y abre la entrada de PIN, y después guarda la dirección + el PIN y conecta. Cancelar en cualquier paso vuelve al escaneo sin guardar. La dirección del host guardado también se puede editar desde la lista de ajustes ("BT Host Address").

### Claves NVS escritas

| Modo | Índice del ajuste | Valor |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | Cadena de dirección MAC |
| BT Serial | `esp3d_btserial_pin` | Cadena de PIN (vacía = `SEC_NONE`) |
| BT BLE | `esp3d_btble_address` | Cadena de dirección MAC |

### Tarea de escaneo

```mermaid
flowchart LR
    T["bt_scan_task\n(FreeRTOS, sin fijar)"] --> S["btSerialClient.scan\no btBleClient.scan\n(bloqueante)"]
    S --> F["Filtro: nombre recortado no vacío\nOrden: RSSI descendente"]
    F --> A["Preponer None\nInsertar el dispositivo conectado en la posición 1 si no está en los resultados"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## Pantalla de escaneo de servidores (`serverScanScreen`)

### Propósito

Descubre servidores CNC en la LAN mediante el descubrimiento de servicios mDNS. El tipo de servicio mDNS se selecciona en tiempo de compilación:

- `ESP3D_SOCKET_CLIENT_FEATURE` → consulta `_telnet._tcp`
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → consulta `_ws._tcp`

El usuario selecciona un servidor descubierto; su dirección IPv4 y su puerto resueltos se guardan en NVS y se inicia una conexión.

### Diseño del elemento de la lista

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **Servidor activo**: `LV_SYMBOL_OK` cuando tanto la IP como el puerto coinciden con `esp3d_socket_client_address` / `esp3d_socket_client_port`
- **Servidor guardado que no responde (a14)**: cuando hay un servidor guardado pero no aparece en los resultados del escaneo, se añade igualmente al principio de la lista, con su IP como nombre, para que el usuario vea qué hay configurado y pueda confirmarlo o sustituirlo. Su fila muestra `LV_SYMBOL_WARNING` (color de advertencia) en lugar de la marca de verificación, y su etiqueta se atenúa con `LV_OPA_50` (opacidad en lugar de color, ya que el estilo de selección de la lista sobrescribe los colores del texto de los elementos secundarios, no la opacidad)
- El puerto se alinea a la derecha; el nombre de host se trunca con `LV_LABEL_LONG_DOT` cuando es necesario

### Flujo de selección

```mermaid
flowchart TD
    A[El usuario selecciona el servidor] --> B["Escribir ip_addr en\nesp3d_socket_client_address"]
    B --> C["Escribir port_num en\nesp3d_socket_client_port"]
    C --> D{¿Ya conectado\na la misma IP:puerto?}
    D -->|Sí| E["Omitir connect()\npara evitar la condición de carrera TLSF/lwIP"]
    D -->|No| F["esp3dSocketClient.connect()\no esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\nnavegar a ajustes"]
    F --> G
```

**Introducir manualmente (a14).** La primera fila es siempre una entrada «Introducir manualmente» (`is_manual`), para un servidor sin mDNS (p. ej. un servidor Telnet sencillo). Abre el campo de entrada de la dirección (prellenado con la dirección guardada) y después — `manual_port_pending_`, dirección conservada en `manual_address_` — el campo de entrada del puerto (1–65535, prellenado con el puerto guardado). Ambos se guardan y el mando se conecta igual que con un servidor listado; a continuación, la pantalla vuelve a Ajustes. Cancelar en cualquier paso devuelve a los resultados del escaneo sin guardar.

> La protección de ya conectado evita un bloqueo conocido: llamar a `connect()` sobre un socket activo provoca `closeSocket()` mientras lwIP puede estar entregando paquetes. Esto corrupta los punteros de los bloques libres de TLSF y causa una excepción `StoreProhibited` unos segundos después.

### Claves NVS escritas

| Índice de ajuste | Valor |
|---|---|
| `esp3d_socket_client_address` | Cadena IPv4 resuelta |
| `esp3d_socket_client_port` | Número de puerto (uint32) |

### Tarea de escaneo

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS, sin fijar)"] --> M["esp3dmDNS.servicesScan\n(_telnet o _ws, _tcp)\nbloqueante ~3 s"]
    M --> I["Iterar registros\nExtraer la primera IPv4 de mdns_ip_addr_t\nip4addr_ntoa y copiar de inmediato"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` devuelve un puntero a un búfer estático. La cadena debe copiarse en un `std::string` inmediatamente para evitar errores de puntero obsoleto.

---

## Flujo de datos completo de la configuración de la conexión

```mermaid
flowchart TD
    Start([Pantalla de ajustes\nel usuario toca la entrada de red]) --> Open["abrir pantalla de escaneo\ncreate()"]
    Open --> Scan["Se inicia la tarea de escaneo asíncrono\n(retraso de 500 ms)"]
    Scan --> List["Se muestran los resultados\nen una lista desplazable"]
    List --> Select[El usuario selecciona un elemento]
    Select --> Sub{¿Necesita credenciales?}
    Sub -->|WiFi protegido| PW["inputScreen: contraseña de WiFi\n(entrada de texto)"]
    Sub -->|BT Classic| PIN["inputScreen: PIN\n(numérico, allow_empty)"]
    Sub -->|WiFi abierto / BLE / servidor| NVS[Escribir en NVS directamente]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["Iniciar conexión\nsetModeAsync / btClient.connect\no socketClient.connect"]
    Connect --> Nav{Navegar a}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT serie| SettingsScreen[pantalla de ajustes]
    Nav -->|BT BLE| ScanRefresh["Actualizar la lista en el mismo lugar\npermanecer en scan_bt"]
    Nav -->|Servidor| SettingsScreen
```

---

## Integración en el sistema de pantallas

```mermaid
graph TB
    subgraph common_screens
        SBI["infraestructura_base_de_pantallas\nListMenuScreen, GenericScreen"]
        MDS["pantallas_de_diálogo_modal\ninputScreen, messageBoxScreen"]
        CSS["pantalla_de_estado_de_conexión"]
        SLS["pantallas_de_selección_de_ajustes"]
        NSS["pantallas_de_búsqueda_de_red\nmódulo actual"]
        SYS["pantallas_del_ciclo_de_vida_del_sistema"]
    end

    CNC["cnc_compartido\npantalla_de_lista_de_ajustes"] -->|abre| NSS
    NSS -->|vuelve a| CNC
    NSS -->|utiliza| SBI
    NSS -->|utiliza| MDS
    NSS -->|utiliza| CSS
```

**Puntos de entrada** desde `settings_list_screen.cpp`:

| Manejador | Pantalla abierta |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| Selección de host BT / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## Restricciones del ESP32

| Aspecto | Mitigación |
|---|---|
| **Regla de un solo hilo de LVGL** | Todas las llamadas de escaneo bloqueantes se ejecutan en tareas dedicadas de FreeRTOS; los objetos de LVGL solo se tocan desde el callback del temporizador de comprobación de 250 ms que se ejecuta en el Core 1 |
| **Fragmentación de RAM** | Los vectores de resultados usan `emplace_back` con `try/catch`; `shrink_to_fit()` tras vaciarlos; `ListMenuScreen` usa `new (std::nothrow)` |
| **Diagnóstico del heap** | Cada `create()`, `prepareForDestruction()` y `onScreenDestroy()` registra `esp_get_free_heap_size()` |
| **Tamaño de la pila** | Las tres tareas de escaneo usan 4096 bytes de pila mediante `esp3d_task_create_unpinned` |
| **Estado del controlador WiFi** | `wifiScanScreen` gestiona tres estados del controlador: STA en ejecución, solo AP (solución alternativa APSTA durante el escaneo) y sin inicializar (inicialización e inicio completos, con destrucción posterior al escaneo) |
| **Fallo por doble conexión** | `serverScanScreen` comprueba `isConnected() && same IP:port` antes de llamar a `connect()` para evitar una condición de carrera conocida en el asignador TLSF/lwIP |
| **Exclusión mutua WiFi / BT** | No pueden estar activos a la vez en esta placa; la comprobación del modo de radio en `create()` evita abrir la pantalla de escaneo incorrecta |

## Documentación relacionada

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`, `GenericScreen`, `ListMenuComponent`, `VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen` (introducción de contraseña / PIN) y `messageBoxScreen` (diálogos de error)
- [connection_status_screen](connection_status_screen.md) — Pantalla de estado posterior a la conexión WiFi, con spinner de conexión y reintento ante fallo de autenticación
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Diseño general del sistema de pantallas y `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Patrón seguro de transición basado en temporizadores (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`)
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo de vida del transporte, modos de radio y estados de conexión
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Exclusiones de compilación WiFi frente a BT y presupuestos de RAM
- [`docs/features/mdns.md`](mdns.md) — Servicios registrados en mDNS (relevante para `serverScanScreen`)
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Fragmentación del montón, asignación de RAM WiFi frente a BT
