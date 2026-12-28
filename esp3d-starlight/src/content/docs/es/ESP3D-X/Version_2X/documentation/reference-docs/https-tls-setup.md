---
title: "Configuración de HTTPS / TLS — certificado autofirmado"
---

> Aplicable a: compilaciones ESP32-S3 + PSRAM con `HTTPS_SERVICE=ON`
> Última actualización: 2026-04-16

---

## Descripción general

Cuando `HTTPS_SERVICE=ON`, el servicio HTTP busca un certificado y una clave privada
en LittleFS al inicio:

```
/fs/cert/server.crt   ← PEM certificate (self-signed, or CA-signed)
/fs/cert/server.key   ← PEM private key (unencrypted)
```

- **Archivos encontrados** → el servidor se inicia en modo HTTPS. Los endpoints de WebSocket (`/ws`,
  `/wsdata`) se convierten automáticamente en `wss://` — no se necesita configuración adicional.
- **Archivos ausentes** → el servidor vuelve a HTTP sin cifrar para que pueda subir el certificado
  mediante WebDAV o el gestor de archivos de WebUI, y luego reiniciar.

---

## Requisitos previos

Instale **OpenSSL** (en cualquier plataforma):

| Plataforma | Instalación |
|----------|---------|
| Windows | [Win64 OpenSSL](https://slproweb.com/products/Win32OpenSSL.html) o `winget install ShiningLight.OpenSSL` |
| macOS | `brew install openssl` (ya presente en la mayoría de los sistemas) |
| Linux | `sudo apt install openssl` |

Verifique: `openssl version` → debería imprimir `OpenSSL 3.x.x …`

---

## Paso 1 — Generar la clave privada

```bash
openssl genrsa -out server.key 2048
```

- RSA 2048 bits — compatible con todos los navegadores y los valores predeterminados de ESP-IDF mbedTLS.
- La clave está **sin cifrar** (sin frase de contraseña `-aes256`). mbedTLS en el ESP32
  no puede solicitar una frase de contraseña en tiempo de ejecución.

**Alternativa ECDSA** (más pequeña, handshake más rápido, ahorra ~4 KB de espacio criptográfico temporal):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out server.key
```

---

## Paso 2 — Generar el certificado autofirmado

```bash
openssl req -new -x509 \
  -key server.key \
  -out server.crt \
  -days 3650 \
  -subj "/CN=esp32pendant" \
  -addext "subjectAltName=IP:192.168.1.x,DNS:esp32pendant.local"
```

Reemplace `192.168.1.x` con la IP estática del mando (o la IP que normalmente obtiene
de su router) y `esp32pendant.local` con su nombre de host mDNS.

`-days 3650` = 10 años. Los navegadores mostrarán una advertencia al expirar pero no se negarán a
conectar (el usuario hace clic en "Aceptar el riesgo" una vez por navegador).

### Qué poner en `-subj` y `subjectAltName`

| Campo | Valor | Por qué |
|-------|-------|-----|
| `CN` | cualquier etiqueta (p. ej. `esp32pendant`) | Se muestra en el diálogo de certificado del navegador |
| `IP:…` | IP LAN del mando | Chrome/Firefox requieren SAN para acceso por IP |
| `DNS:…` | nombre mDNS del mando | Permite `https://esp32pendant.local/` |

Si no conoce la IP de antemano, omita `IP:` y use solo el nombre DNS,
o use un comodín: `DNS:*.local` (aceptado por la mayoría de navegadores LAN).

### Comando rápido de una línea (sin SAN — solo para pruebas)

```bash
openssl req -new -x509 -key server.key -out server.crt -days 3650 \
  -subj "/CN=esp32pendant"
```

Los navegadores mostrarán una advertencia sin SAN, pero la conexión sigue cifrada.

---

## Paso 3 — Verificar los archivos

```bash
# Check the certificate
openssl x509 -in server.crt -noout -text | grep -E "Subject|Not After|Alt"

# Check the key matches the certificate
openssl x509 -noout -modulus -in server.crt | openssl md5
openssl rsa  -noout -modulus -in server.key | openssl md5
# Both lines must print the same MD5 hash.
# For ECDSA keys use: openssl ec -noout -pubout -in server.key | openssl md5
```

Salida esperada (ejemplo RSA):

```
        Subject: CN=esp32pendant
        Not After : Apr 15 2036 ...
            IP Address:192.168.1.42, DNS:esp32pendant.local
(stdin)= a3f2c1...   ← same on both lines
(stdin)= a3f2c1...
```

---

## Paso 4 — Subir los archivos al mando

El mando debe estar en ejecución (HTTPS_SERVICE=ON, aún sin certificado → HTTP de respaldo).

### Opción A — WebDAV (recomendado)

Monte el recurso compartido WebDAV del mando en su gestor de archivos o con `cadaver` / WinSCP:

```
http://<pendant-ip>/webdav/
```

Cree el directorio `/cert/` y suba ambos archivos:

```
/cert/server.crt
/cert/server.key
```

### Opción B — Gestor de archivos de WebUI

Abra `http://<pendant-ip>/` en un navegador, navegue a la sección **Archivos**,
cree el directorio `/cert/` y suba `server.crt` y luego `server.key`.

### Opción C — curl

```bash
# Create /cert/ directory first (WebDAV MKCOL)
curl -X MKCOL http://<pendant-ip>/webdav/cert/

# Upload certificate
curl -T server.crt http://<pendant-ip>/webdav/cert/server.crt

# Upload private key
curl -T server.key http://<pendant-ip>/webdav/cert/server.key
```

---

## Paso 5 — Reiniciar

Después de subir, reinicie el mando (ciclo de alimentación o comando `[ESP444]`).

En el próximo arranque, el servicio HTTP:
1. Lee `/fs/cert/server.crt` y `/fs/cert/server.key` en búferes de PSRAM.
2. Llama a `httpd_ssl_start()` — el servidor se ejecuta en `https://<ip>:<port>/`.
3. Registro: `TLS cert loaded: cert=NNN B  key=NNN B`

El registro de arranque debería mostrar:

```
I: Starting HTTPS server on port: '80'
I: TLS cert loaded: cert=1423 B  key=1702 B
```

(El puerto 80 es el ajuste de puerto HTTP predeterminado; HTTPS puede ejecutarse en cualquier puerto.)

---

## Confianza del navegador

Los certificados autofirmados no son de confianza por defecto para los navegadores.
Opciones para uso en LAN:

### Confiar permanentemente en el certificado (recomendado para uso diario)

Importe `server.crt` en el almacén de certificados de confianza del navegador / del sistema operativo:

| Plataforma | Pasos |
|----------|-------|
| **Windows** | Haga doble clic en `server.crt` → Instalar → **Equipo local** → **Entidades de certificación raíz de confianza** |
| **macOS** | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain server.crt` |
| **Linux (Chrome/Chromium)** | Configuración → Privacidad → Administrar certificados → Autoridades → Importar |
| **Firefox** | `about:config` → `security.enterprise_roots.enabled = true`, luego importe en el almacén del SO (arriba) |
| **Android** | Configuración → Seguridad → Instalar certificado → Certificado CA |

### Excepción de una sola vez

Acceda a `https://<pendant-ip>/`, haga clic en **Avanzado** → **Continuar de todos modos**.
La excepción persiste por perfil de navegador. Suficiente para acceso ocasional.

### Advertencia "No seguro" y compresión Brotli

Incluso cuando el navegador muestra el candado de **"No seguro"** (certificado autofirmado
no confiable), la conexión sigue siendo **HTTPS cifrado**. Dos consecuencias prácticas:

| Función | Comportamiento |
|---------|-----------|
| **Brotli** (`index.html.br`) | Se sirve correctamente — el navegador envía `Accept-Encoding: br` en cualquier conexión HTTPS, confiable o no. |
| **HSTS / CSP upgrade** | Se aplica — las cabeceras `upgrade-insecure-requests` y `Strict-Transport-Security` se envían independientemente de la confianza en el certificado. |
| **WebSocket (`wss://`)** | Funciona — la misma sesión TLS cubre las actualizaciones de WebSocket. |

La etiqueta "no seguro" significa que el navegador no puede **verificar la identidad del servidor**
(sin cadena de CA confiable). Esto **no** significa que los datos no estén cifrados.

Para servir Brotli se requiere:
- `HTTPS_SERVICE=ON` en la compilación
- Un archivo `.br` presente en LittleFS junto al equivalente `.gz` o en su lugar
  (p. ej. `/fs/index.html.br`)
- El servidor ejecutándose en modo HTTPS (certificado + clave presentes en el arranque)

En el HTTP de respaldo sin cifrar (sin certificado), el servidor servirá `.gz` o el archivo
original; los archivos `.br` en el sistema de archivos se ignoran.

---

## Renovar o reemplazar el certificado

1. Genere un nuevo par `server.crt` / `server.key` (Pasos 1–2).
2. Suba mediante WebDAV o WebUI (el mando se ejecuta en HTTP de respaldo si se eliminó el certificado
   antiguo, o en HTTPS si el certificado antiguo sigue siendo válido).
3. Reinicie.

Para forzar el HTTP de respaldo (p. ej. para reemplazar vía HTTP después de la expiración del certificado):
- Elimine `/fs/cert/server.crt` **o** `/fs/cert/server.key` desde el gestor de archivos
  de WebUI.
- Reinicie → el mando se inicia en modo HTTP de respaldo.
- Suba el nuevo par, reinicie de nuevo.

---

## Solución de problemas

| Síntoma | Causa | Solución |
|---------|-------|-----|
| El mando arranca en HTTP después de subir el certificado | Archivo faltante o ruta incorrecta | Verifique las rutas exactas: `/cert/server.crt` y `/cert/server.key` (sin `/fs/` inicial) en WebUI; LittleFS añade el prefijo `/fs` internamente |
| Registro de arranque: `No TLS cert/key at /fs/cert/server.crt` | Archivos no encontrados en LittleFS | Vuelva a subir, verifique con la lista de archivos de WebUI |
| Registro de arranque: `Failed to allocate cert/key buffers` | PSRAM no inicializada | Verifique `CONFIG_SPIRAM=y` en sdkconfig |
| Navegador: `ERR_CERT_COMMON_NAME_INVALID` | SAN faltante o IP/DNS incorrecta | Regenere el certificado con el `subjectAltName` correcto |
| Navegador: `ERR_CERT_AUTHORITY_INVALID` | Autofirmado no confiable | Importe el certificado en el almacén de confianza del SO/navegador (ver arriba) |
| `openssl … modulus` MD5 no coincide | La clave no coincide con el certificado | Regenere ambos archivos juntos |
| La subida por WebDAV falla con 401 | Autenticación habilitada | Proporcione credenciales: `curl -u admin:password -T …` |

---

## Notas de seguridad

- La clave privada (`server.key`) otorga acceso para descifrar todo el tráfico TLS.
  Manténgala confidencial — no la comparta fuera de su LAN.
- LittleFS en la memoria flash no está cifrado. En un mando LAN esto es aceptable;
  el acceso físico a la placa ya otorga acceso completo a la flash.
- Para mayor seguridad, use un certificado firmado por una CA (p. ej. Let's Encrypt con
  un desafío DNS local) y establezca un período de validez corto.
- No reutilice la misma clave para múltiples dispositivos.

---

---

## Cliente WebSocket de CNC sobre `wss://` (Fase 2)

Cuando el controlador CNC (FluidNC, grblHAL…) tiene TLS habilitado en su endpoint
de WebSocket, anteponga `wss://` a la dirección CNC en los ajustes del mando.

### Cómo habilitar

En la WebUI del mando o con el comando `[ESP410]`, establezca el campo **dirección del servidor CNC** en:

```
wss://192.168.1.42
```

en lugar de la forma simple:

```
192.168.1.42
```

El mando detecta el prefijo `wss://` al inicio, lo elimina y habilita TLS
en la conexión saliente `esp_websocket_client`. El prefijo `ws://` también
se acepta (WebSocket simple explícito). Cualquier valor sin prefijo usa `ws://` como predeterminado.

### Política de verificación TLS para el enlace CNC

El certificado del lado CNC **no se verifica** (sin comprobación de certificado CA,
`skip_cert_common_name_check = true`). Esto es intencional para uso en LAN:

- El controlador CNC típicamente tiene un certificado autofirmado sin una CA coincidente.
- El objetivo es el **cifrado del tráfico CNC**, no la autenticación mutua.
- Para configuraciones más estrictas, incruste el certificado CA del controlador CNC
  y establezca `cfg.cert_pem` en `esp3d_websocket_client.cpp`.

### Independiente de `HTTPS_SERVICE`

El cliente CNC `wss://` funciona independientemente de si el servidor HTTP del
propio mando se ejecuta en HTTPS o HTTP sin cifrar. Los dos contextos TLS son
completamente separados.

---

## Véase también

- [features.md §9.1](features-matrix.md) — Análisis de memoria de HTTPS y requisito de PSRAM
- [feature_resource_matrix.md](feature-resource-matrix.md) — Coexistencia de WiFi / HTTPS
- [esp32_memory_constraints.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Reglas de asignación de PSRAM
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — Herramientas de prueba de WebSocket
