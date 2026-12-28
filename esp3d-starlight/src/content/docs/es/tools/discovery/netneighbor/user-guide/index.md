---
title: "Guía del usuario de NetNeighbor"
description: "Guía del usuario de NetNeighbor: ventana principal, menús, opciones del dispositivo, preferencias, bandeja del sistema y solución de problemas."
---

## ¿Qué es NetNeighbor?

NetNeighbor descubre y supervisa los dispositivos de su red local.
Escucha los anuncios de los dispositivos (SSDP, mDNS/Bonjour, WS-Discovery, NetBIOS) y
los muestra con iconos o en una lista; no se necesita un escaneo activo de puertos.

Los dispositivos vistos anteriormente aparecen al instante al iniciar la aplicación desde la caché local; el descubrimiento en vivo
los actualiza en pocos segundos.

Solo se permite una instancia de NetNeighbor a la vez; un segundo inicio trae al primer plano la ventana existente.

---

## Ventana principal

![Ventana principal — vista de cuadrícula de iconos](../../../../../tools/discovery/netneighbor/user-guide/main-grid.png)

- **List view** e **icon grid**: se alternan desde **View → Display**
- **Sidebar**: categorías agrupadas por tipo de dispositivo o por ubicación (**View → Arrange**)
- **View → Reload discovery**: fuerza una actualización inmediata de todos los protocolos de descubrimiento

### Barra de menús

#### Menú View

![Menú View](../../../../../tools/discovery/netneighbor/user-guide/menu-view.png)

| Elemento | Descripción |
|------|-------------|
| **Reload discovery** | Fuerza la actualización de todos los protocolos de descubrimiento |
| **Sidebar** | Muestra u oculta la barra lateral izquierda |
| **Display → Icons / List** | Alterna entre la cuadrícula de iconos y la vista de lista |
| **Arrange → Unsorted / by Type / by Location** | Agrupa los dispositivos en la barra lateral y en la cuadrícula |
| **Icons size → Small / Medium / Large / Extra large** | Tamaño de los mosaicos de la cuadrícula de iconos (solo en la vista de iconos) |
| **Preferences…** (`Ctrl+,`) | Abre el cuadro de diálogo de preferencias |
| **Quit** (`Ctrl+Q`) | Cierra la aplicación |

#### Menú Tools

![Menú Tools](../../../../../tools/discovery/netneighbor/user-guide/menu-tools.png)

| Elemento | Descripción |
|------|-------------|
| **Notifications history** | Permite ver las notificaciones anteriores de dispositivos en línea/fuera de línea |
| **Hidden devices** | Gestiona los dispositivos que se han ocultado de la vista principal |

#### Menú Help

| Elemento | Descripción |
|------|-------------|
| **About NetNeighbor** | Información de la versión y créditos |

### Vista de iconos

Dos modos de disposición controlados por **View → Arrange**:

- **Unsorted**: cuadrícula plana con todos los mosaicos de dispositivos
- **by Type / by Location**: los dispositivos se agrupan en secciones plegables (haga clic en el encabezado de la sección para plegar o desplegar)

### Vista de lista

![Ventana principal — vista de lista](../../../../../tools/discovery/netneighbor/main-list.png)

Tabla con las columnas: **Name · IP · Type · Location · Online**. Haga clic en el encabezado de una columna para ordenar.

---

## Apertura de dispositivos

Hacer **doble clic** o clic derecho → **Open** inicia la mejor conexión para ese dispositivo.

Orden de prioridad: `HTTP → HTTPS → SMB → SSH → FTP → SFTP → Telnet`

Para cada esquema, la resolución sigue este orden:
1. Comando **Override** (desde la pestaña Options del dispositivo): sustituye el valor predeterminado detectado automáticamente
2. Valor predeterminado **Detected** (URL anunciada por el descubrimiento)
3. Comando **Additional** (desde la pestaña Options del dispositivo): se añade al submenú sin sustituir
4. Comando **Custom** (desde **View → Preferences… → Applications**)
5. Nada: Open queda desactivado

Cuando un dispositivo tiene **dos o más** destinos de conexión, el clic derecho muestra **Open ▶** con un submenú
que los lista todos con sus etiquetas (`HTTP`, `SSH (Admin)`, `HTTP (override)`, etc.).

---

## Menú del clic derecho

![Menú contextual del clic derecho](../../../../../tools/discovery/netneighbor/context-menu.png)

| Acción | Descripción |
|--------|-------------|
| **Open** / **Open ▶** | Inicia la conexión (destino único o submenú) |
| **Run custom command** | Ejecuta el comando personalizado definido en **Preferences → Applications** (solo se muestra si hay una plantilla configurada) |
| **Details** | Abre el cuadro de diálogo de detalles (pestañas Overview, Services y Device data) |
| **Options** | Abre el cuadro de diálogo de detalles directamente en la pestaña Options (icono, comandos de conexión) |
| **Monitor** / **Unfollow** | Mantiene el dispositivo visible cuando está fuera de línea (mosaico atenuado) / deja de supervisar el dispositivo |
| **Hide device** | Elimina este dispositivo de la vista principal (recuperable mediante **Tools → Hidden devices**) |
| **Rename** | Define un nombre de visualización personalizado para este dispositivo |
| **Clear device** | Purga por completo este dispositivo de la caché, de los iconos y de todas las preferencias. El dispositivo desaparecerá de inmediato; si sigue activo en la red, volverá a aparecer en el siguiente escaneo de descubrimiento con datos nuevos y completos. Resulta útil para limpiar entradas incompletas o duplicadas causadas por escaneos interrumpidos. |
| **Location ▶** | Asigna una etiqueta de ubicación (Auto o lista predefinida) |
| **Device type ▶** | Sustituye el tipo de dispositivo detectado automáticamente (Auto o lista predefinida) |

---

## Cuadro de diálogo de detalles del dispositivo

### Pestaña Overview

![Detalles del dispositivo — pestaña Overview](../../../../../tools/discovery/netneighbor/user-guide/device-details.png)

Resumen de los campos detectados: IP, nombre, tipo, ubicación, última vez visto y servicios.

### Pestaña Services

Registros de servicio mDNS con campos TXT. Haga clic derecho en una fila TXT para usar un valor como:
- **Use as Friendly name**
- **Use as Location**
- **Use as Information**

También contiene la tabla **Field mapping rules** (reglas que asignan los registros TXT a los campos del dispositivo).

### Pestaña Device data

XML SSDP/UPnP sin procesar recibido del dispositivo. El botón **Copy to clipboard** copia todo el contenido.

### Pestaña Options

![Detalles del dispositivo — pestaña Options](../../../../../tools/discovery/netneighbor/user-guide/device-options.png)

**Icon source**: elija entre:
- **System**: usa el icono de tipo incluido en el paquete de iconos activo
- **From device**: usa el icono obtenido de la URL SSDP/mDNS del dispositivo (solo se muestra cuando está disponible)
- **Custom**: abre el selector de iconos para elegir del paquete activo o de sus propios archivos PNG

![Selector de iconos](../../../../../tools/discovery/netneighbor/user-guide/icon-picker.png)

El selector de iconos muestra todos los iconos del paquete activo (con los iconos integrados como alternativa para los que falten). El id seleccionado se guarda de forma independiente del paquete: si cambia de paquete más adelante, se aplica automáticamente la versión de ese icono del nuevo paquete.

**Connection commands**: sustituciones y comandos adicionales por dispositivo:

| Columna | Descripción |
|--------|-------------|
| **Scheme** | `http`, `https`, `smb`, `ftp`, `ssh`, `sftp`, `telnet` |
| **Command** | Plantilla de comando (déjela vacía para usar la URL detectada automáticamente) |
| **Port** | Déjelo vacío o indique `0` para usar el puerto predeterminado del esquema |
| **Mode** | **Override**: sustituye el valor predeterminado detectado automáticamente. **Additional**: añade una entrada adicional en el submenú Open |
| **Label** | Nombre de visualización que se muestra en el submenú (p. ej., `Admin`). Si está vacío, se genera automáticamente |

Haga clic en **Add** para añadir una fila, en **Delete** para eliminar la fila seleccionada y en **Apply** para guardar.

Marcadores de posición para las plantillas de comando: `{url}  {ip}  {port}  {name}  {type}  {category}`

---

## Preferencias

Se abre con **View → Preferences…** (`Ctrl+,`).

### Pestaña General

![Preferencias — pestaña General](../../../../../tools/discovery/netneighbor/preferences-general.png)

**Theme**

| Opción | Descripción |
|--------|-------------|
| **Light** | Fuerza el esquema de colores claro |
| **Auto** | Sigue el ajuste del sistema operativo o del escritorio |
| **Dark** | Fuerza el esquema de colores oscuro |

**Icon pack**

| Ajuste | Descripción |
|---------|-------------|
| Desplegable de paquetes | Selecciona el paquete de iconos activo para los iconos por tipo de dispositivo. La tira desplazable de abajo muestra una vista previa de todos los iconos del paquete seleccionado. |
| **Open folder…** | Abre `~/.config/netneighbor_icon_packs/` en el gestor de archivos. La lista se actualiza automáticamente al volver al cuadro de diálogo. |

Los paquetes instalados por el usuario se colocan en `~/.config/netneighbor_icon_packs/{pack_id}/` (una subcarpeta por paquete).
Cada carpeta puede contener un `iconpack.json` opcional con los campos `name`, `owner`, `version`, `license` y `repository`.
Los archivos de iconos se colocan en subdirectorios `{N}x{N}/` o planos `{N}/` (se admiten ambas convenciones de nombres).
El paquete integrado *NetNeighbor* se encuentra en `assets/icons/netneighbor/` y siempre está disponible como alternativa.

**Session**

| Ajuste | Descripción |
|---------|-------------|
| **Close to system tray / panel instead of exiting** | Oculta la ventana en lugar de salir al cerrarla (requiere el icono en la bandeja) |
| **Start minimized to tray** | Inicia oculto en la bandeja; se abre desde el icono de la bandeja |
| **Start NetNeighbor when logging in** | Añade o elimina una entrada de inicio automático de la sesión (clave Run del registro en Windows, LaunchAgent en macOS, `~/.config/autostart/` en Linux) |

**Maintenance**

| Botón | Descripción |
|--------|-------------|
| **Reset all application data…** | Elimina de forma permanente todos los ajustes, los iconos en caché, los datos de descubrimiento y los registros (requiere confirmación; se recomienda reiniciar después) |

### Pestaña Notifications

| Opción | Descripción |
|--------|-------------|
| **Notifications off** | Sin notificaciones de escritorio |
| **Monitored devices only** | Notifica solo para los dispositivos configurados como Monitor |
| **All devices** | Notifica por todos los dispositivos que se conectan o se desconectan |

### Pestaña Locations

![Ubicaciones predefinidas](../../../../../tools/discovery/netneighbor/user-guide/location-presets.png)

Gestiona la lista de etiquetas de ubicación disponibles en el menú **Location** del clic derecho.

| Botón | Acción |
|--------|--------|
| **Add** | Crea una nueva etiqueta de ubicación |
| **Rename** | Edita la etiqueta seleccionada |
| **Remove** | Elimina la etiqueta seleccionada |
| **Clear all** | Elimina todas las ubicaciones predefinidas |

Casilla de verificación: **Automatically add locations discovered on the network to this list**

Las etiquetas se guardan en `~/.config/netneighbor/ui_prefs.json`.

### Pestaña Types

![Tipos predefinidos](../../../../../tools/discovery/netneighbor/user-guide/type-presets.png)

Gestiona la lista de tipos de dispositivo disponibles en el menú **Device type** del clic derecho.
Cada entrada tiene una **Label** (nombre de visualización) y un **Type ID** (identificador interno que se usa para buscar el icono).

| Botón | Acción |
|--------|--------|
| **Add** | Crea una nueva entrada de tipo |
| **Edit** | Edita la entrada seleccionada |
| **Remove** | Elimina la entrada seleccionada |
| **Restore defaults** | Restablece los tipos de dispositivo integrados |

### Pestaña Applications

![Aplicaciones externas](../../../../../tools/discovery/netneighbor/user-guide/external-applications.png)

Sustituya el comando que se usa para abrir dispositivos **por esquema** (HTTP, HTTPS, SMB, FTP, SSH, Telnet, SFTP).
Deje un campo vacío para usar el valor predeterminado del sistema (`xdg-open` para HTTP/HTTPS, el gestor de archivos para SMB/FTP/SFTP, el terminal para SSH/Telnet).

En **Windows**, los valores predeterminados usan pseudoesquemas `local*://`: `localhttp://{ip}`, `localhttps://{ip}`, `localftp://{ip}`, `localsftp://{ip}` y `localsmb://{ip}`. Se abren directamente a través de Windows en lugar de mediante un comando `cmd.exe`, por lo que **no parpadea ninguna ventana de consola efímera** al abrir un dispositivo. Siguen admitiendo los marcadores de posición `{ip}`/`{port}`, de modo que puede sustituir el puerto, p. ej., `localhttp://{ip}:{port}` o `localhttps://{ip}:8443`.

- `localhttp://` / `localhttps://` abren el navegador predeterminado (`ShellExecute`).
- `localsmb://` usa el cuadro de diálogo nativo de credenciales de Windows (WNetAddConnection2) antes de abrir el recurso compartido en el Explorador.
- `localftp://` / `localsftp://` se abren en el **Explorador** de Windows (los navegadores ya no admiten FTP). El cliente FTP del Explorador se conecta antes de mostrar la ventana, por lo que puede tardar unos segundos; para transferencias más rápidas, sustituya la plantilla por un cliente específico, p. ej., `"C:\Program Files (x86)\WinSCP\WinSCP.exe" ftp://{ip}` o FileZilla.

Sustituya cualquiera de ellos por un comando personalizado si prefiere otro cliente.

**Reset** restablece el valor predeterminado integrado para ese esquema.

**Custom**, en la parte inferior, define el comando que ejecuta **clic derecho → Run custom command**;
resulta útil para escaneos de puertos, lanzadores de terminal, etc.

Marcadores de posición: `{url}`, `{ip}`, `{port}`, `{name}`, `{type}`, `{category}`

---

## Bandeja del sistema

![Menú de la bandeja del sistema](../../../../../tools/discovery/netneighbor/tray-menu.png)

Cuando el icono de la bandeja está activo, la ventana se puede mostrar u ocultar desde la bandeja.

| Acción en la bandeja | Descripción |
|-------------|-------------|
| **Left-click** en el icono | Alterna la visibilidad de la ventana |
| **Show window** | Lleva la ventana principal al primer plano |
| **Hide window** | Envía la ventana principal a la bandeja |
| **Quit** | Cierra la aplicación |

---

## La autodetección es heurística

Los nombres y los tipos de dispositivo se deducen de SSDP, mDNS y de los datos en caché. Se obtienen con el mejor esfuerzo posible y
pueden no coincidir con todos los dispositivos o con todas las revisiones del firmware.

Correcciones:

1. **Sustituciones por dispositivo**: clic derecho en el mosaico de un dispositivo → **Rename**, **Device type**, **Location** u **Options** (icono + comandos de conexión).
2. **Reglas adicionales del usuario**: los archivos JSON de `~/.config/netneighbor/` amplían la correspondencia de mDNS y SSDP
(consulte [`COMMUNITY_OVERRIDES.md`](https://github.com/luc-github/NetNeighbor/blob/2.X/docs/contributing/COMMUNITY_OVERRIDES.md)).

---

## Solución de problemas

**El dispositivo no aparece:**
- Confirme que el dispositivo está en el mismo segmento de la red local
- Permita UDP 1900 (multidifusión SSDP) a través del firewall local
- Espere unos segundos después del inicio; use **View → Reload discovery**

**El dispositivo aparece o desaparece:**
- El `byebye` de SSDP provoca que pase a offline de inmediato; el offline por tiempo de espera se produce si dejan de llegar anuncios
- Un dispositivo que se desenchufa o se apaga se detecta en unos 3 minutos mediante una comprobación de accesibilidad en segundo plano (ping ICMP), aunque no haya enviado ningún mensaje de despedida
- Una vez offline, un dispositivo **monitorizado** sigue visible en gris atenuado; un dispositivo no monitorizado se elimina de la lista. Un dispositivo que vuelve (p. ej. al despertar de la suspensión) reaparece automáticamente en el siguiente descubrimiento de dispositivos o después de **View → Reload discovery**
- Después de **Reload discovery**, los dispositivos que ya no responden se descartan en unos 15 segundos en lugar de esperar al tiempo de espera completo

**El dispositivo aparece en la lista, pero su icono no se carga, Open falla, o pasa a offline y vuelve de forma intermitente:**
- NetNeighbor ve el dispositivo a través de anuncios multicast (mDNS/SSDP), pero la descarga del icono, Open y las comprobaciones de accesibilidad necesitan una conexión directa con el dispositivo
- Una VPN o un firewall ejecutándose **en el propio dispositivo** (p. ej. una aplicación VPN en un televisor inteligente) puede bloquear
  estas conexiones locales mientras los anuncios siguen llegando. El dispositivo entonces aparece, falla
  su comprobación de accesibilidad, desaparece y reaparece en su siguiente anuncio
- Un dispositivo así puede incluso seguir anunciándose mientras está en espera, mientras que el mismo modelo
  sin VPN se queda en silencio al apagarlo
- Desconecte la VPN, o permita el acceso a la red local en sus ajustes, y después use
  **View → Reload discovery**
- Para comprobarlo, abra en un navegador de su ordenador la URL del icono que se muestra en Details: si allí tampoco
  se carga, el bloqueo está en el dispositivo o en la red

**Open está desactivado:**
- No se ha encontrado ningún destino de conexión; compruebe la IP o los servicios del dispositivo en Details
- Añada un comando manualmente en la pestaña Options del dispositivo

**Los nombres NetBIOS no se muestran:**
- Instale `samba-common-bin` (`sudo apt install samba-common-bin`)

**No hay icono en la bandeja:**
- En Linux, la compatibilidad con la bandeja requiere una bandeja del sistema (la mayoría de los entornos de escritorio incluyen una)

**Los iconos son incorrectos después de actualizar el firmware de un dispositivo:**
- Abra **View → Preferences… → General → Reset all application data…** para borrar la caché de iconos,
  o elimine `~/.cache/netneighbor/remote_icon_index.json` y reinicie
