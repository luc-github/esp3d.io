---
title: "NetNeighbor-Benutzerhandbuch"
description: "NetNeighbor-Benutzerhandbuch: Hauptfenster, Menüs, Geräteoptionen, Einstellungen, Systemablage und Fehlerbehebung."
---

## Was ist NetNeighbor?

NetNeighbor erkennt Geräte in Ihrem lokalen Netzwerk und überwacht sie.
Es lauscht auf Geräteankündigungen (SSDP, mDNS/Bonjour, WS-Discovery, NetBIOS) und
zeigt sie mit Symbolen oder in einer Liste an — ein aktiver Port-Scan ist nicht erforderlich.

Bereits zuvor gesehene Geräte werden beim Start sofort aus dem lokalen Cache angezeigt; die Live-Erkennung
aktualisiert sie innerhalb weniger Sekunden.

Es ist immer nur eine Instanz von NetNeighbor zulässig; ein zweiter Start bringt das vorhandene Fenster in den Vordergrund.

---

## Hauptfenster

![Hauptfenster — Symbolraster-Ansicht](../../../../../tools/discovery/netneighbor/user-guide/main-grid.png)

- **Listenansicht** und **Symbolraster** — Umschalten über **View → Display**
- **Sidebar**: Kategorien, gruppiert nach Gerätetyp oder Standort (**View → Arrange**)
- **View → Reload discovery**: eine sofortige Aktualisierung aller Discovery-Protokolle erzwingen

### Menüleiste

#### View-Menü

![View-Menü](../../../../../tools/discovery/netneighbor/user-guide/menu-view.png)

| Eintrag | Beschreibung |
|------|-------------|
| **Reload discovery** | Aktualisierung aller Discovery-Protokolle erzwingen |
| **Sidebar** | Linke Seitenleiste ein-/ausblenden |
| **Display → Icons / List** | Zwischen Symbolraster und Listenansicht wechseln |
| **Arrange → Unsorted / by Type / by Location** | Geräte in der Seitenleiste und im Raster gruppieren |
| **Icons size → Small / Medium / Large / Extra large** | Kachelgröße im Symbolraster (nur Symbolansicht) |
| **Preferences…** (`Ctrl+,`) | Den Einstellungsdialog öffnen |
| **Quit** (`Ctrl+Q`) | Anwendung beenden |

#### Tools-Menü

![Tools-Menü](../../../../../tools/discovery/netneighbor/user-guide/menu-tools.png)

| Eintrag | Beschreibung |
|------|-------------|
| **Notifications history** | Frühere Benachrichtigungen über Geräte online/offline anzeigen |
| **Hidden devices** | Geräte verwalten, die in der Hauptansicht ausgeblendet wurden |

#### Help-Menü

| Eintrag | Beschreibung |
|------|-------------|
| **About NetNeighbor** | Versionsinformationen und Danksagungen |

### Symbolansicht

Zwei Anordnungsmodi, gesteuert über **View → Arrange**:

- **Unsorted**: flaches Raster aller Gerätekacheln
- **by Type / by Location**: Geräte werden in einklappbare Abschnitte gruppiert (Zum Einklappen/Ausklappen auf die Abschnittsüberschrift klicken)

### Listenansicht

![Hauptfenster — Listenansicht](../../../../../tools/discovery/netneighbor/main-list.png)

Tabelle mit den Spalten: **Name · IP · Type · Location · Online**. Zum Sortieren auf eine Spaltenüberschrift klicken.

---

## Geräte öffnen

**Doppelklick** oder Rechtsklick → **Open** startet die beste Verbindung für dieses Gerät.

Prioritätsreihenfolge: `HTTP → HTTPS → SMB → SSH → FTP → SFTP → Telnet`

Für jedes Schema gilt folgende Reihenfolge:
1. **Override**-Befehl (aus der Registerkarte Options des Geräts) — ersetzt den automatisch ermittelten Standardwert
2. **Detected**-Standardwert (von der Discovery angegebene URL)
3. **Additional**-Befehl (aus der Registerkarte Options des Geräts) — wird dem Untermenü hinzugefügt, ohne es zu ersetzen
4. **Custom command** (aus **View → Preferences… → Applications**)
5. Nichts — Open ist deaktiviert

Wenn ein Gerät **zwei oder mehr** Verbindungsziele hat, zeigt der Rechtsklick **Open ▶** mit einem Untermenü,
das alle mit Bezeichnungen auflistet (`HTTP`, `SSH (Admin)`, `HTTP (override)` usw.).

---

## Rechtsklick-Menü

![Kontextmenü per Rechtsklick](../../../../../tools/discovery/netneighbor/context-menu.png)

| Aktion | Beschreibung |
|--------|-------------|
| **Open** / **Open ▶** | Verbindung starten (einzelnes Ziel oder Untermenü) |
| **Run custom command** | Den in **Preferences → Applications** festgelegten benutzerdefinierten Befehl ausführen (wird nur angezeigt, wenn eine Vorlage konfiguriert ist) |
| **Details** | Den Details-Dialog öffnen (Registerkarten Overview, Services, Device data) |
| **Options** | Den Details-Dialog direkt auf der Registerkarte Options öffnen (Symbol, Verbindungsbefehle) |
| **Monitor** / **Unfollow** | Das Gerät auch bei offline sichtbar halten (ausgegraute Kachel) / die Überwachung beenden |
| **Hide device** | Dieses Gerät aus der Hauptansicht entfernen (wiederherstellbar über **Tools → Hidden devices**) |
| **Rename** | Einen eigenen Anzeigenamen für dieses Gerät festlegen |
| **Clear device** | Dieses Gerät vollständig aus dem Cache, den Symbolen und allen Einstellungen entfernen. Das Gerät verschwindet sofort; wenn es im Netzwerk noch aktiv ist, erscheint es beim nächsten Discovery-Scan mit neuen, vollständigen Daten wieder. Nützlich, um unvollständige oder doppelte Einträge zu bereinigen, die durch unterbrochene Scans entstanden sind. |
| **Location ▶** | Einen Standort-Bezeichner zuweisen (Auto oder vorgegebene Liste) |
| **Device type ▶** | Den automatisch ermittelten Gerätetyp überschreiben (Auto oder vorgegebene Liste) |

---

## Geräte-Details-Dialog

### Registerkarte Overview

![Gerätedetails — Registerkarte Overview](../../../../../tools/discovery/netneighbor/user-guide/device-details.png)

Zusammenfassung der ermittelten Felder: IP, Name, Typ, Standort, zuletzt gesehen, Dienste.

### Registerkarte Services

mDNS-Dienstdatensätze mit TXT-Feldern. Per Rechtsklick auf eine TXT-Zeile kann ein Wert verwendet werden als:
- **Use as Friendly name**
- **Use as Location**
- **Use as Information**

Enthält außerdem die Tabelle **Field mapping rules** (Regeln, die TXT-Datensätze auf Gerätefelder abbilden).

### Registerkarte Device data

Rohes SSDP/UPnP-XML, das vom Gerät empfangen wurde. Eine Schaltfläche **Copy to clipboard** kopiert den gesamten Inhalt.

### Registerkarte Options

![Gerätedetails — Registerkarte Options](../../../../../tools/discovery/netneighbor/user-guide/device-options.png)

**Icon source** — Auswahl zwischen:
- **System**: das mitgelieferte Typsymbol aus dem aktiven Symbolpaket verwenden
- **From device**: das Symbol verwenden, das von der SSDP/mDNS-URL des Geräts geladen wird (nur angezeigt, wenn verfügbar)
- **Custom**: den Symbolwähler öffnen, um aus dem aktiven Paket oder eigenen PNG-Dateien auszuwählen

![Symbolwähler](../../../../../tools/discovery/netneighbor/user-guide/icon-picker.png)

Der Symbolwähler zeigt alle Symbole des aktiven Pakets (mit den eingebauten Symbolen als Ersatz für fehlende). Die ausgewählte ID wird paketunabhängig gespeichert — beim späteren Wechsel des Pakets wird automatisch die Version des neuen Pakets für dieses Symbol übernommen.

**Connection commands** — gerätespezifische Überschreibungen und zusätzliche Befehle:

| Spalte | Beschreibung |
|--------|-------------|
| **Scheme** | `http`, `https`, `smb`, `ftp`, `ssh`, `sftp`, `telnet` |
| **Command** | Befehlsvorlage (leer lassen für die automatisch ermittelte URL) |
| **Port** | Leer lassen oder `0`, um den Standardport des Schemas zu verwenden |
| **Mode** | **Override** — ersetzt den automatisch ermittelten Standardwert. **Additional** — fügt im Untermenü Open einen zusätzlichen Eintrag hinzu |
| **Label** | Anzeigename, der im Untermenü angezeigt wird (z. B. `Admin`). Wenn leer, wird automatisch erzeugt |

**Add** klicken, um eine Zeile hinzuzufügen, **Delete**, um die ausgewählte Zeile zu entfernen, **Apply**, um zu speichern.

Platzhalter für Befehlsvorlagen: `{url}  {ip}  {port}  {name}  {type}  {category}`

---

## Einstellungen

Öffnen über **View → Preferences…** (`Ctrl+,`).

### Registerkarte General

![Einstellungen — Registerkarte General](../../../../../tools/discovery/netneighbor/preferences-general.png)

**Theme**

| Option | Beschreibung |
|--------|-------------|
| **Light** | Helles Farbschema erzwingen |
| **Auto** | Die Einstellung des Betriebssystems/Desktops übernehmen |
| **Dark** | Dunkles Farbschema erzwingen |

**Icon pack**

| Einstellung | Beschreibung |
|---------|-------------|
| Paket-Dropdown | Das aktive Symbolpaket für die Symbole der Gerätetypen auswählen. Der scrollbare Bereich darunter zeigt eine Vorschau aller Symbole im ausgewählten Paket. |
| **Open folder…** | Öffnet `~/.config/netneighbor_icon_packs/` im Dateimanager. Die Liste wird automatisch aktualisiert, wenn Sie zum Dialog zurückkehren. |

Vom Benutzer installierte Pakete liegen in `~/.config/netneighbor_icon_packs/{pack_id}/` (ein Unterordner pro Paket).
Jeder Ordner kann eine optionale `iconpack.json` mit den Feldern `name`, `owner`, `version`, `license`, `repository` enthalten.
Symboldateien werden in `{N}x{N}/` oder flachen `{N}/`-Unterverzeichnissen abgelegt (beide Benennungskonventionen werden unterstützt).
Das eingebaute Paket *NetNeighbor* befindet sich unter `assets/icons/netneighbor/` und ist immer als Ersatz verfügbar.

**Session**

| Einstellung | Beschreibung |
|---------|-------------|
| **Close to system tray / panel instead of exiting** | Das Fenster bei Schließen verstecken statt die Anwendung zu beenden (erfordert ein Symbol in der Systemablage) |
| **Start minimized to tray** | Minimiert in der Ablage starten; über das Symbol in der Ablage öffnen |
| **Start NetNeighbor when logging in** | Einen Autostart-Eintrag für die Sitzung hinzufügen/entfernen (Registry-Schlüssel Run unter Windows, LaunchAgent unter macOS, `~/.config/autostart/` unter Linux) |

**Maintenance**

| Schaltfläche | Beschreibung |
|--------|-------------|
| **Reset all application data…** | Alle Anwendungsdaten dauerhaft löschen: alle Einstellungen, zwischengespeicherte Symbole, Discovery-Daten und Protokolle (Bestätigung erforderlich; danach ist ein Neustart empfohlen) |

### Registerkarte Notifications

| Option | Beschreibung |
|--------|-------------|
| **Notifications off** | Keine Desktop-Benachrichtigungen |
| **Monitored devices only** | Nur Benachrichtigungen für Geräte, die auf Monitor gesetzt sind |
| **All devices** | Benachrichtigung für jedes Gerät, das online oder offline geht |

### Registerkarte Locations

![Standort-Voreinstellungen](../../../../../tools/discovery/netneighbor/user-guide/location-presets.png)

Die Liste der Standort-Bezeichner verwalten, die im Rechtsklick-Menü **Location** zur Verfügung stehen.

| Schaltfläche | Aktion |
|--------|--------|
| **Add** | Einen neuen Standort-Bezeichner erstellen |
| **Rename** | Den ausgewählten Bezeichner bearbeiten |
| **Remove** | Den ausgewählten Bezeichner löschen |
| **Clear all** | Alle Standort-Voreinstellungen entfernen |

Kontrollkästchen: **Automatically add locations discovered on the network to this list**

Die Bezeichner werden in `~/.config/netneighbor/ui_prefs.json` gespeichert.

### Registerkarte Types

![Typ-Voreinstellungen](../../../../../tools/discovery/netneighbor/user-guide/type-presets.png)

Die Liste der Gerätetypen verwalten, die im Rechtsklick-Menü **Device type** zur Verfügung stehen.
Jeder Eintrag hat einen **Label** (Anzeigename) und eine **Type ID** (interne Kennung, die zum Nachschlagen des Symbols verwendet wird).

| Schaltfläche | Aktion |
|--------|--------|
| **Add** | Einen neuen Typ-Eintrag erstellen |
| **Edit** | Den ausgewählten Eintrag bearbeiten |
| **Remove** | Den ausgewählten Eintrag löschen |
| **Restore defaults** | Auf die eingebauten Gerätetypen zurücksetzen |

### Registerkarte Applications

![Externe Anwendungen](../../../../../tools/discovery/netneighbor/user-guide/external-applications.png)

Den Befehl, der zum Öffnen von Geräten verwendet wird, **pro Schema** überschreiben (HTTP, HTTPS, SMB, FTP, SSH, Telnet, SFTP).
Ein Feld leer lassen, um den Systemstandard zu verwenden (`xdg-open` für HTTP/HTTPS, Dateimanager für SMB/FTP/SFTP, Terminal für SSH/Telnet).

Unter **Windows** verwenden die Standardwerte Pseudoschemata `local*://` — `localhttp://{ip}`, `localhttps://{ip}`, `localftp://{ip}`, `localsftp://{ip}` und `localsmb://{ip}`. Diese werden direkt über Windows geöffnet anstatt über einen `cmd.exe`-Befehl, sodass beim Öffnen eines Geräts **kein kurz aufgeblitztes Konsolenfenster** erscheint. Sie beachten weiterhin die Platzhalter `{ip}`/`{port}`, sodass Sie den Port überschreiben können, z. B. `localhttp://{ip}:{port}` oder `localhttps://{ip}:8443`.

- `localhttp://` / `localhttps://` öffnen den Standardbrowser (`ShellExecute`).
- `localsmb://` verwendet den nativen Windows-Anmeldedialog (WNetAddConnection2), bevor die Freigabe in Explorer geöffnet wird.
- `localftp://` / `localsftp://` öffnen in Windows **Explorer** (Browser unterstützen FTP nicht mehr). Der FTP-Client von Explorer verbindet sich, bevor das Fenster angezeigt wird, daher kann es ein paar Sekunden dauern — für schnellere Übertragungen die Vorlage durch einen speziellen Client ersetzen, z. B. `"C:\Program Files (x86)\WinSCP\WinSCP.exe" ftp://{ip}` oder FileZilla.

Ersetzen Sie einen davon durch einen benutzerdefinierten Befehl, wenn Sie einen anderen Client bevorzugen.

**Reset** stellt den eingebauten Standardwert für dieses Schema wieder her.

**Custom** unten legt den Befehl fest, der über **Rechtsklick → Run custom command** ausgeführt wird —
nützlich für Port-Scans, Terminal-Launcher usw.

Platzhalter: `{url}`, `{ip}`, `{port}`, `{name}`, `{type}`, `{category}`

---

## Systemablage

![Menü der Systemablage](../../../../../tools/discovery/netneighbor/tray-menu.png)

Wenn das Symbol in der Ablage aktiv ist, kann das Fenster aus der Ablage ein-/ausgeblendet werden.

| Aktion in der Ablage | Beschreibung |
|-------------|-------------|
| **Left-click** auf das Symbol | Die Sichtbarkeit des Fensters umschalten |
| **Show window** | Das Hauptfenster in den Vordergrund holen |
| **Hide window** | Das Hauptfenster in die Ablage senden |
| **Quit** | Anwendung beenden |

---

## Die automatische Erkennung ist heuristisch

Gerätenamen und -typen werden aus SSDP, mDNS und zwischengespeicherten Daten abgeleitet. Sie sind Best-Effort-Angaben und
stimmen möglicherweise nicht bei jedem Gerät oder jeder Firmware-Revision überein.

Korrekturen:

1. **Gerätespezifische Überschreibungen**: Per Rechtsklick auf eine Gerätekachel → **Rename**, **Device type**, **Location** oder **Options** (Symbol + Verbindungsbefehle).
2. **Benutzerdefinierte Regel-Overlays**: JSON-Dateien in `~/.config/netneighbor/` erweitern die mDNS- und SSDP-Zuordnung
   (siehe [`COMMUNITY_OVERRIDES.md`](https://github.com/luc-github/NetNeighbor/blob/2.X/docs/contributing/COMMUNITY_OVERRIDES.md)).

---

## Fehlerbehebung

**Gerät wird nicht angezeigt:**
- Prüfen, ob sich das Gerät im selben lokalen Netzwerksegment befindet
- UDP 1900 (SSDP-Multicast) in der lokalen Firewall zulassen
- Nach dem Start einige Sekunden warten; **View → Reload discovery** verwenden

**Gerät erscheint/verschwindet:**
- SSDP `byebye` führt zu sofortigem Offline-Status; Timeout-basiertes Offline, wenn die Ankündigungen ausbleiben
- Ein Gerät, das abgezogen oder ausgeschaltet wird, wird innerhalb von ~3 Minuten durch eine Hintergrundprüfung der Erreichbarkeit (ICMP-Ping) erkannt, auch wenn es keine Goodbye-Nachricht gesendet hat
- Sobald ein Gerät offline ist, bleibt ein **überwachtes** Gerät ausgegraut sichtbar; ein nicht überwachtes Gerät wird aus der Liste entfernt. Ein Gerät, das zurückkehrt (z. B. aus dem Ruhezustand erwacht), erscheint automatisch beim nächsten Discovery-Scan oder nach **View → Reload discovery** wieder
- Nach **Reload discovery** werden Geräte, die nicht mehr antworten, innerhalb von ~15 Sekunden entfernt, anstatt auf das vollständige Timeout zu warten

**Gerät wird gelistet, aber sein Symbol wird nicht geladen, Open schlägt fehl oder es wird immer wieder offline und ist dann wieder online:**
- NetNeighbor erkennt das Gerät über Multicast-Ankündigungen (mDNS/SSDP), aber das Laden des Symbols, Open und die Erreichbarkeitsprüfungen benötigen eine direkte Verbindung zum Gerät
- Ein VPN oder eine Firewall, die **direkt auf dem Gerät** läuft (z. B. eine VPN-App auf einem Smart-TV), kann diese lokalen Verbindungen blockieren, während die Ankündigungen weiterhin eintreffen. Das Gerät erscheint dann, schlägt seine Erreichbarkeitsprüfung fehl, verschwindet und erscheint bei seiner nächsten Ankündigung wieder
- Ein solches Gerät kann sich möglicherweise auch im Standby weiterhin ankündigen, während dasselbe Modell ohne VPN beim Ausschalten still wird
- Trennen Sie das VPN oder erlauben Sie in dessen Einstellungen den Zugriff auf das lokale Netzwerk und verwenden Sie anschließend **View → Reload discovery**
- Zum Überprüfen öffnen Sie die in Details angezeigte Symbol-URL in einem Browser auf Ihrem Computer: Wenn sie dort ebenfalls nicht lädt, liegt die Blockade auf Geräte- oder Netzwerkseite

**Open ist deaktiviert:**
- Es wurde kein Verbindungsziel gefunden; prüfen Sie die IP/Dienste des Geräts in Details
- Fügen Sie in der Registerkarte Options des Geräts manuell einen Befehl hinzu

**NetBIOS-Namen werden nicht angezeigt:**
- Installieren Sie `samba-common-bin` (`sudo apt install samba-common-bin`)

**Kein Tray-Symbol:**
- Unter Linux erfordert die Tray-Unterstützung ein System-Tray (die meisten Desktop-Umgebungen enthalten eines)

**Symbole nach einem Firmware-Update des Geräts falsch:**
- Öffnen Sie **View → Preferences… → General → Reset all application data…**, um den Symbol-Cache zu leeren, oder löschen Sie `~/.cache/netneighbor/remote_icon_index.json` und starten Sie neu
