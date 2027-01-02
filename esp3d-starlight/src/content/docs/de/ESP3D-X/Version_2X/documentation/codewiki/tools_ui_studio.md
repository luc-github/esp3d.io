---
title: "UI Studio — Anpassungswerkzeug für Entwickler"
---

# UI Studio — Anpassungswerkzeug für Entwickler

`tools/ui_studio/` ist eine **lokale Flask-Webanwendung**, die Entwicklern und Endbenutzern eine
browserbasierte grafische Benutzeroberfläche bietet, mit der die drei Arten von UI-Ressourcen
angepasst werden können, die in die `ui_resources`-Flash-Partition des CNC-Handbediengeräts
eingebettet sind: **Designfarben**, **Bilder** und **Schriftarten**.

Die Anwendung läuft vollständig auf dem Rechner des Entwicklers — keine Cloud, keine
Geräteverbindung erforderlich. Nach dem Bearbeiten erzeugt sie die Artefakte, die von der
[Pipeline für UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) verwendet werden:

| Ausgabe-Artefakt | Wohin es gelangt |
|---|---|
| `esp3dtheme.ini` | SD-Karten-Wurzelverzeichnis → wird beim Booten angewendet; oder im Kit gespeichert für einen vollständigen Neuaufbau |
| `<name>.bin` | SD-Karte für einen einzelnen Bild-Patch |
| `<name>.fnt` | SD-Karte für einen einzelnen Schriftarten-Patch |
| `ui_resources.bin` | Flashen über USB (vollständiger Neuaufbau inklusive aller Anpassungen) |

> **Verwandte Dokumentation**
> - [Entwicklungsreferenz zu UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — Binärformat, Partitionslayout, Update-Mechanismen
> - [Referenz zur Design-Palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — alle 26 semantischen Tokens, Werte pro Design, RGBA-Format
> - [UI-Stil-Leitfaden](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — LVGL `ThemeStyles`, `apply*`-Funktionen, Aufstellung pro Ansicht
> - [Anpassung von UI-Ressourcen (Benutzerdokumentation)](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — Anleitung für Endbenutzer zum SD-Kit

---

## Architekturübersicht

```mermaid
graph TB
    subgraph Browser["Browser (localhost:5000)"]
        direction TB
        TabColors["Colors-Tab<br/>(main.js)"]
        TabImages["Images-Tab<br/>(images.js)"]
        TabFonts["Fonts-Tab<br/>(fonts.js)"]
        KitBar["Kit-Leiste<br/>(kit.js - gemeinsam genutzt)"]
    end

    subgraph Server["Flask-Server (app.py + kit_api.py)"]
        direction TB
        AppPy["app.py<br/>Colors-API + Seitendarstellung"]
        KitApi["kit_api.py-Blueprint<br/>/api/kit/*"]
    end

    subgraph Filesystem["Entwicklerrechner"]
        RepoResources["repo/resources/<br/>(TTF-Schriften für die Vorschau)"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>(Standard-Paletten)"]
        StandaloneDir["tools/ui_studio/standalone/<br/>(esp3d_ui_simulator.html)"]
        KitDir["ui_resources_kit/<br/>(vom Benutzer bereitgestellt)"]
        CustomDir["kit/custom/<br/>(vorgesehene Überschreibungen)"]
        DefaultsDir["kit/defaults/<br/>(Originaldateien)"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>(mitgelieferte Skripte)"]
    end

    subgraph Outputs["Generierte Artefakte"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin (Bild-Patch)"]
        PatchFnt["name.fnt (Schriftart-Patch)"]
        FullBin["ui_resources.bin (vollständiger Neuaufbau)"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## Modulstruktur

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## Details der Komponenten

### `app.py` — Hauptanwendung + Farben-Backend

Der Root der Flask-Anwendung. Zuständig für:

1. **Seitendarstellung** (`GET /`) — Liest `docs/ui_resources/theme-1.ini` als Standardpalette,
   übergibt die 26 Token-Definitionen und ihre Standardwerte an die Jinja2-Vorlage.

2. **Bereitstellung statischer Dateien** für die Live-Vorschau:
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/` (stellt `esp3d_ui_simulator.html` bereit)
   - `GET /resources/<filename>` → `repo/resources/` (die TTF-Dateien des Repository, auf die der Simulator verweist)

3. **Farben-API**:
   - `POST /api/colors/import` — Nimmt eine hochgeladene `esp3dtheme.ini` entgegen, parst sie mit
     `configparser` und gibt das Token-Dictionary und die erkannte Design-Nummer als JSON zurück.
   - `POST /api/export` — Nimmt einen JSON-Body `{ tokens: {...}, theme: 1..4 }` entgegen, validiert alle
     26 Token, normalisiert jeden auf das Format `0xRRGGBBAA` und sendet eine `esp3dtheme.ini`-Datei
     als Anhang zurück.

4. **Jinja2-Filter**: `csshex` (→ `#rrggbb`) und `alphapct` (→ `0-100`) für die Verwendung in Vorlagen.

#### Token-Gruppen

Die 26 semantischen Token sind in 8 benannte Gruppen organisiert, die `esp3dtheme.ini.example` entsprechen:

```mermaid
graph LR
    subgraph Tokens["26 Semantische Farb-Tokens"]
        G1["Hintergründe (4)<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["Text (3)<br/>text_primary · text_secondary · text_disabled"]
        G3["Symbole (1)<br/>icon_idle"]
        G4["Rahmen (2)<br/>border_idle · border_focus"]
        G5["Akzent-Hintergrund (4)<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["Text auf Akzent (4)<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["Leuchteffekte (4)<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["Zustandsanzeigen (4)<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

Siehe [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) für die vollständige Token-Referenz mit Werten pro Design und den Konventionen für die Gestaltung.

---

### `kit_api.py` — Blueprint des Images- & Fonts-Kits

Registriert unter `/api/kit`. Arbeitet mit einem **vom Benutzer bereitgestellten Ordner `ui_resources_kit/`** (das eigenständige Kit, das mit jeder Firmware-Version ausgeliefert wird — siehe
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) für den Prozess der Kit-Verpackung).

Der Vertrag des Kit-Ordners:

| Pfad | Rolle |
|---|---|
| `ui_resources_manifest_*.json` | Genau ein Manifest (Bild- + Fontliste, Abmessungen, Slot-Größen) |
| `defaults/` | Flaches Verzeichnis mit Standard-PNG-Bildern und lv_font_conv-`.c`-Dateien |
| `custom/` | Wird vom Tool erstellt; zwischengespeicherte Überschreibungen (PNG, `.c`, `.fnt`, `esp3dtheme.ini`) |
| `generate_single_resource.py` | Mit dem Kit gebündeltes Skript: einzelne Ressource → Patch-Blob |
| `build_ui_resources_from_manifest.py` | Mit dem Kit gebündeltes Skript: vollständiger Neuaufbau von `ui_resources.bin` |
| `ttf_to_fnt.py` | Mit dem Kit gebündeltes Skript: TTF/OTF/WOFF → `.fnt`-Blob |

> **Gestaltungsprinzip**: `kit_api.py` ist ein dünner Orchestrierungs-Wrapper. Er legt Dateien
> zwischen und ruft für die gesamte Konvertierungs- und Validierungslogik die eigenen mit dem Kit
> gebündelten Skripte auf. Er dupliziert niemals Logik für Binärformate oder Font-Rendering — die
> Kit-Skripte melden jede Abweichung lautstark, und diese Meldung wird dem Benutzer wortgleich
> angezeigt.

#### Interne Hilfsfunktionen

| Hilfsfunktion | Zweck |
|---|---|
| `_resolve_kit(path_str)` | Kit-Ordner validieren, eindeutiges Manifest finden, `(kit_dir, manifest, manifest_path)` zurückgeben |
| `_entries(manifest, kind)` | `manifest["images"]` oder `manifest["fonts"]` zurückgeben |
| `_font_fit(entry, blob_size)` | Rückmeldung zu Patch- vs. Slot-Größe berechnen: `patchable` bool + Größen in Bytes |
| `_parse_font_opts(kit_dir, source_file)` | Den Kommentar `Opts:` in einer Standard-`.c`-Datei auswerten, um das ursprüngliche `size`/`bpp`/Quellen zu rekonstruieren |
| `_extra_bundled_fonts(defaults_dir, used)` | Zusätzliche Fontdateien in `defaults/` finden, die noch nicht von einem Font-Eintrag verwendet werden (z. B. Icon-Fonts) |
| `_font_override_paths(custom_dir, source_file)` | `[stem.fnt, source_file]` zurückgeben — die `.fnt` hat Vorrang, wenn beide existieren |
| `_remember_kit_path(kit_dir)` | Letzten Kit-Pfad in `.work/last_kit_path.txt` speichern |
| `_script_error(result)` | `ERROR`-Zeilen aus der Subprocess-Ausgabe extrahieren, um lesbare Fehlermeldungen zu erhalten |

---

### `static/js/kit.js` — Gemeinsamer Kit-Zustand

Definiert die gemeinsame Instanz `kitState = { path, manifest }` und die
Empfängerliste `kitListeners`, die von `images.js` und `fonts.js` verwendet wird.

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: Kit-Pfad eingeben/durchsuchen → "Load"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: kitState.manifest aktualisieren
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "Generate all"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: subprocess: build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: Browser-Download
```

**Startverhalten**: Beim Laden der Seite ruft `initKitBar()` `GET /api/kit/last` auf. Wenn ein
gemerkter Pfad existiert, wird er automatisch und ohne Rückmeldung geladen (Fehler werden
protokolliert, nicht gemeldet — der gemerkte Pfad wurde seit der letzten Sitzung möglicherweise
gelöscht oder verschoben).

---

### `static/js/main.js` — Tab „Farben“

Verwaltet den Farb-Editor mit 26 Tokens. Drei synchronisierte Steuerungen pro Token:

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### Funktionen zur Konvertierung des Farbformats

| Funktion | Zweck |
|---|---|
| `iniHexToCssHex(iniHex)` | `0xRRGGBB[AA]` → `#rrggbb` für `<input type=color>` |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB` (nur RGB-Anteil) |
| `alphaPercentFromIniHex(iniHex)` | Alpha-Byte als 0–100% extrahieren |
| `setHexAlphaPercent(hexInput, percent)` | Alpha-Byte in einem Hex-Eingabefeld überschreiben |
| `buildIniHex(rgb6, alpha)` | RGB + Alpha-Byte kombinieren → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | Zu `{ rgb, alpha }` parsen — toleriert fehlendes Alpha (wird als FF behandelt) |

#### Live-Vorschau

Ein `<iframe>` bettet `esp3d_ui_simulator.html` aus `tools/ui_studio/standalone/` ein.
Token-Änderungen werden per `postMessage` in das iframe gepusht:

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

Das Skript des Iframes lauscht auf diese Nachricht und zeichnet die simulierte Benutzeroberfläche des
CNC-Handbediengeräts mit der übergebenen Farbpalette neu – kein Neuladen der Seite erforderlich.

#### Kit-Integration (Save to Kit)

Die Schaltfläche "Save to kit" (`save-theme-kit-btn`) ruft `POST /api/kit/theme_ini` auf, um die
aktuelle Farbpalette als `custom/esp3dtheme.ini` im geladenen Kit-Ordner abzulegen. Diese Datei wird
anschließend automatisch von "Generate all" übernommen und in `ui_resources.bin` eingebettet.

Mehrere Designs können angesammelt werden: Jeder `POST` fügt den neuen Abschnitt `[themeN]` in die
vorhandene Datei ein, sodass die Designs 1–4 jeweils in getrennten Bearbeitungssitzungen angepasst
werden können.

---

### `static/js/images.js` — Bilder-Tab

Zeichnet ein Kartenraster, eine Karte pro Bildeintrag in `kitState.manifest.images`.

Jede Karte zeigt:
- Ein Miniaturbild, das von `GET /api/kit/default_file?kind=image&source_file=…` geladen wird
- Bildname, Abmessungen und Format
- Ein Datei-Upload-Feld (nur `.png`)
- Überschreibungsstatus (`Default` / `Custom`)
- **"Generate patch (.bin)"** — ruft `POST /api/kit/generate_one` auf und löst einen Browser-
  download der resultierenden `.bin`-Patchdatei aus

Beim Hochladen wird das Vorschaubild sofort mit `URL.createObjectURL()` ersetzt, damit der
Benutzer die Änderung sieht, bevor der Patch erzeugt wird.

---

### `static/js/fonts.js` — Fonts-Tab

Zeichnet ein Kartengitter dar, eine Karte pro Font-Eintrag in `kitState.manifest.fonts`. Aufwendiger als bei Bildern, denn Fonts können in drei Formen geliefert werden:

1. **Ersetzung durch `.c`-Datei von `lv_font_conv`** — die rohe C-Datei hochladen, die von `lv_font_conv` erzeugt wurde
2. **Vorserialisierter `.fnt`-Blob** — eine `.fnt`-Datei aus `ttf_to_fnt.py` / `font_c_to_fnt.py` hochladen
3. **Konvertierung von TTF/WOFF/OTF im Browser** — das Panel "Convert from TTF/WOFF…" ausfüllen und auf **Convert & stage** klicken

#### Rückmeldung zur Slot-Größe (`fontFitLabel`)

Bei einem Patch über SD muss der erzeugte `.fnt`-Blob in den Slot passen, der in der
**bereits geflashten** Partition reserviert ist. Passt er nicht, kann der Patch nicht über die SD-Karte
angewendet werden — nur ein vollständiger Neuaufbau von `ui_resources.bin` (über "Generate all")
funktioniert, da dabei die Slot-Größen neu berechnet werden. Die Funktion `fontFitLabel()` macht diesen
Unterschied sichtbar:

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### Panel zur TTF-Konvertierung

Vorausgefüllt aus den ursprünglichen Generierungsparametern (`Opts:`-Kommentar in der Standard-`.c`),
stellt das Panel Folgendes bereit:

- **Size (px)** — frei anpassbar; das Tool meldet nach der Konvertierung die Blob-Größe im Vergleich zum Slot
- **bpp** — 1 / 2 / 4 / 8
- Bis zu **2 Quellzeilen**, jeweils mit:
  - Einem Kontrollkästchen "Keep the bundled `<font>`" (für Schriftarten, die bereits in `defaults/` enthalten sind)
  - Einem Datei-Upload für eine alternative TTF/OTF/WOFF-Datei
  - Einem Feld für Unicode-Bereiche (z. B. `32-126,176,192-253`)

Eine optionale zweite Zeile wird für alle zusätzlichen Schriftdateien angeboten, die in `defaults/`
gefunden werden (z. B. eine Icon-Schriftart), sodass Benutzer Symbol-Glyphen in eine beliebige
Schriftart einfügen können.

---

## Datenflussdiagramme

### Colors-Registerkarte: Edit → Export / Apply

```mermaid
flowchart TD
    A([UI Studio öffnen]) --> B[Load theme-1.ini defaults\nfrom docs/ui_resources/]
    B --> C[Render 26 token rows\ncolor picker + alpha + hex]
    C --> D{Benutzeraktion}

    D -- .ini importieren --> E[POST /api/colors/import\nparse configparser]
    E --> F[Alle Token-Eingabefelder füllen]
    F --> C

    D -- Token bearbeiten --> G[Sync color picker + alpha% + hex\npostMessage to preview iframe]
    G --> C

    D -- .ini exportieren --> H[POST /api/export\nnormalize to 0xRRGGBBAA]
    H --> I([esp3dtheme.ini herunterladen])

    D -- Im Kit speichern --> J[POST /api/kit/theme_ini\nmerge into custom/esp3dtheme.ini]
    J --> K([Palette für Generate all vorbereitet])
```

### Tab Bilder: Override → Patch

```mermaid
flowchart TD
    A([Kit-Ordner auswählen]) --> B[GET /api/kit/resources\nparse manifest JSON]
    B --> C[Render image grid\nload default thumbnails]
    C --> D{Benutzeraktion}

    D -- .png hochladen --> E[POST /api/kit/override\nsaved to kit/custom/source_file.png]
    E --> F[Update thumbnail preview\nstatus: Custom]

    D -- Patch generieren --> G[POST /api/kit/generate_one\nsubprocess: generate_single_resource.py image]
    G --> H([name.bin herunterladen])

    D -- Überschreibung aufheben --> I[DELETE /api/kit/override\ndelete kit/custom/source_file.png]
    I --> J[Status: Standard]
```

### Tab Schriftarten: Convert → Patch

```mermaid
flowchart TD
    A([Kit-Ordner auswählen]) --> B[GET /api/kit/resources\nFont-Optionen parsen: Kommentare]
    B --> C[Font-Raster rendern\nGröße/BPP/Bereiche vorausfüllen]
    C --> D{Benutzeraktion}

    D -- .c oder .fnt hochladen --> E[POST /api/kit/override\nSlot-Passung prüfen, falls .fnt]
    E --> F[Status: Custom + Label für Slot-Passung]

    D -- Aus TTF konvertieren --> G[POST /api/kit/convert_font\nSubprozess: ttf_to_fnt.py]
    G --> H[Gespeichert als custom/stem.fnt]
    H --> I[Feedback zur Slot-Passung + Log-Auszug zurückgeben]

    D -- Patch erstellen --> J[POST /api/kit/generate_one\nSubprozess: generate_single_resource.py font]
    J --> K([name.fnt herunterladen])

    D -- Überschreibung aufheben --> L[DELETE /api/kit/override\n.fnt und/oder .c löschen]
    L --> M[Status: Standard]
```

### Kompletter Ablauf des Neuaufbaus

```mermaid
flowchart TD
    Start([Alle Anpassungen in kit/custom bereitgestellt/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/-Verzeichnis\nnicht leer?}

    B -- Ja --> C["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- Nein --> D["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{Exit-Code 0\nund Ausgabe vorhanden?}
    D --> E

    E -- Ja --> F([ui_resources.bin herunterladen])
    E -- Nein --> G([Fehler zurückgeben: Skript-Stdout/Stderr])
```

---

## REST-API-Referenz

### Color-Endpunkte (app.py)

| Methode | Pfad | Anfrage | Antwort |
|---|---|---|---|
| `GET` | `/` | — | HTML-Seite (index.html mit Standardwerten für Tokens) |
| `GET` | `/preview/<filename>` | — | Statische Datei aus `standalone/` |
| `GET` | `/resources/<filename>` | — | Statische Datei aus dem Repo `resources/` |
| `POST` | `/api/colors/import` | multipart `file` (`.ini`) | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | `esp3dtheme.ini` als Anhang |

### Kit-Endpunkte (kit_api.py — Präfix `/api/kit`)

| Methode | Pfad | Anfrage | Antwort |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }` (nativer Auswahldialog des Betriebssystems) |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | Rohe Datei (PNG oder `.c`-Text) |
| `POST` | `/override` | multipart `path`, `kind`, `source_file`, `file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | `.bin` oder `.fnt` als Anhang |
| `POST` | `/convert_font` | multipart `path`, `source_file`, `size`, `bpp`, `file0/1`, `ranges0/1`, `default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | `ui_resources.bin` als Anhang |

---

## Format der Farbwerte

Alle Farbwerte verwenden das in [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) definierte Format `0xRRGGBBAA`:

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

Die Farbeingaben des Werkzeugs (`<input type=color>`) stellen nur den RGB-Anteil bereit. Ein
separater Regler für den Alpha-Prozentwert steuert das `AA`-Byte. Das `hex`-Eingabefeld
akzeptiert die vollständige `0xRRGGBBAA`-Zeichenkette und ist die einzige Quelle der Wahrheit,
die beim Export verwendet wird.

**Konvertierungskette** (bidirektional):

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## Größe der Schrift-Slots und Patch-Kompatibilität

Einzelne SD-Patches werden auf eine **bereits geflashte** `ui_resources.bin` angewendet, deren
Slot-Größen festgelegt sind. Ein `.fnt`-Blob einer Schrift, der den für ihn reservierten Slot
überschreitet, kann nicht als Patch angewendet werden — er ist aber weiterhin für einen
vollständigen Neuaufbau gültig (bei dem die Slots aus den tatsächlichen Größen neu berechnet
werden).

```mermaid
graph LR
    A["Generierter .fnt-Blob"] --> B{blob_size le slot_size?}
    B -- Ja --> C["SD-Patch OK\nname.fnt in das Wurzelverzeichnis der SD-Karte kopieren"]
    B -- Nein --> D["Zu groß für SD-Patch\nGenerate all verwenden → ui_resources.bin flashen"]
    B -- "slot_size = 0" --> E["Manifest vor dem Slot:\nexakte Übereinstimmung erforderlich"]
```

Das Feld `slot_size` stammt aus dem Manifest-JSON. Ein Wert von `0` bedeutet, dass das Kit vor der
Einführung der slot-basierten Patchbarkeit erstellt wurde; in diesem Fall muss der Blob exakt mit
dem gespeicherten `data_size` übereinstimmen.

---

## UI Studio ausführen

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**Abhängigkeiten**: Flask (Server), tkinter (optional — nativer Ordnerauswähler des Betriebssystems
für die Images/Fonts-Kit-Leiste).

Für die Schriftkonvertierung über den Tab Fonts müssen die Abhängigkeiten aus dem
`requirements_font_tools.txt` des Kits ebenfalls in dieser Python-Umgebung installiert sein
(`freetype-py`, `fonttools`). Node.js oder `lv_font_conv` ist nicht erforderlich.

---

## Beziehung zu verwandten Modulen

```mermaid
graph TD
    Studio["tools_ui_studio\n(this module)"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - binary format\ntheme_palette.md - token reference\nui_style_guide.md - LVGL usage"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - partition reader\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "ruft kit-Kopien von" --> BuildScripts
    Studio -- "ruft kit-Kopien von" --> ResourceGen
    Studio -- "liest Standardwerte aus" --> UiResourcesDocs
    Studio -- "erzeugt Artefakte, die verwendet werden von" --> UICore

    BuildScripts -- "packt Skripte in kit/" --> Studio
    ResourceGen -- "packt Skripte in kit/" --> Studio
```

Die in jedem `ui_resources_kit/` gebündelten Skripte sind Kopien (beim Kit-Build von
`package_user_resources_kit.py` in [tools_build_scripts](tools_build_scripts.md) gepackt) der
Skripte aus `tools/build_scripts/` und `tools/fonts|images/` des Repos. UI Studio ruft immer die
**eigenen Kopien des Kits** auf, niemals die Originaldateien im Repo, damit das Tool selbstständig
bleibt und ohne einen vollständigen Repo-Klon auf dem Rechner des Endbenutzers funktioniert.

---

## Wichtige Designentscheidungen

| Entscheidung | Begründung |
|---|---|
| Lokaler Flask-Server (keine Desktop-App) | Funktioniert auf jedem Betriebssystem ohne natives GUI-Framework; der Browser stellt eine umfangreiche Benutzeroberfläche ohne zusätzliche Desktop-Abhängigkeiten bereit |
| Kit-zentriert für Images/Fonts | Das Kit löst alle variantenspezifischen Pfade auf und enthält alle Skripte; UI Studio benötigt kein Wissen über Board-Konfigurationen oder Build-Systeme |
| `custom/` liegt im Kit-Verzeichnis des Benutzers | Anpassungen bleiben sitzungsübergreifend bestehen und sind außerhalb des Tools sichtbar und verwaltbar; kein versteckter App-Zustand |
| Subprozess für alle Konvertierungen | Vermeidet die Duplizierung von Logik für Binärformate oder Schriftrendering; Fehler aus den Kit-Skripten werden unverändert angezeigt |
| Der Tab Colors liest `docs/ui_resources/` des Repos direkt | Die Standardwerte im Repo sind maßgeblich; keine Duplizierung im Tool selbst |
| `postMessage` für die Live-Vorschau | Das iframe lädt dasselbe Simulator-HTML, das für die Design-Validierung verwendet wird; Token-Änderungen werden ohne Seitenneuladung übertragen |
| `.fnt`-Überschreibung hat Vorrang vor `.c` | Konsistent mit `build_ui_resources_from_manifest.py`; ein vorserialisierter Blob überspringt das erneute Parsen der C-Quelle und entspricht damit der eigenen Vorrangregel der Flash-Pipeline |
| `theme_ini` führt Abschnitte zusammen | Ermöglicht es dem Benutzer, die Designs 1–4 über separate Bearbeitungssitzungen hinweg in einer einzigen `custom/esp3dtheme.ini` anzupassen, die von "Generate all" übernommen wird |
