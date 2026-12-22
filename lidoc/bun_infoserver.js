// =========================================================================
//   SERVERCORE (server.js)
// =========================================================================
// @ts-check

import { join } from "path";
import { mkdir } from "fs/promises";
import { InfoSchema } from "./infoschema.js";
import { InfoUITableCol_cols, InfoUIFormField_cols } from "./infoui.js";
import { DataTable, LockData_cols, StateObject_cols } from "./infodata.js";
import { DBDriver } from "./db-driver.js";
import { FileDriver } from "./db-files.js";
import { SQLiteDriver } from "./db-sqlite.js";
import { error, table } from "console";

//import { JsonFileDriver } from "./db_drivers.js";

// =========================================
//   Typen
// ---------

/**
 * DatenTypen vom Schema
 * @import {ApplicationConfig, ClientServerMessage, Token, LockData, TableObject, QuestObject, ErrorObject, StateObject, DataRows} from "./infodata.js"
 */


/** @type {DataTable<LockData>} */
const LockList = new DataTable("lockdata", [LockData_cols], "gsid");

/**
 * @typedef {Object} ClientSessionData
 * @property {string} [username]
 * @property {number} [exp]
 * @property {string} [userId]
 * @property {string} [clientId]
 */


// =========================================================================
//   SERVER BOOTSTRAPPING & INITIALISIERUNG (server.js)
// =========================================================================

// 2. ANWENDUNGSNAME ERMITTELN (Aus Startparametern oder Fallback)
// Aufruf-Beispiel: bun run server.js --name="MeinLagerSystem"
const args = Bun.argv;
const nameArg = args.find(arg => arg.startsWith("--name="));
const APP_NAME = nameArg ? nameArg.split("=")[1] : "info_app";

console.log(`\n=== Bootstrapping gestartet: "${APP_NAME}" ===`);


/**
 * Gibt eine neue GlobalShortId zurück
 * @param {boolean} [large] - "true" Wenn in langer Form
 * @returns {string}
 */
export function getGSID(large) {
    if (large) {
        return new Date().getTime().toString(36) +
            crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
    } else {
        return new Date().getTime().toString(36) +
            crypto.getRandomValues(new Uint16Array(1))[0].toString(36);
    }
}

/**
 * Ermittelt den plattformübergreifenden Projektordner im Benutzerverzeichnis.
 * @returns {string} Absoluter Pfad zum App-Ordner (z.B. C:\Users\Name\AppData\Roaming\.meinlagersystem)
 */
function getProjectFolder() {
    const baseDir = process.env.APPDATA || process.env.HOME || ".";
    // Erzeugt einen sicheren Ordnernamen (Kleinbuchstaben und Unterstriche)
    const safeFolderName = "." + APP_NAME.toLowerCase().replace(/[^a-z0-9]/g, "_");
    return join(baseDir, safeFolderName);
}

/**
 * Holt den Pfad zur zentralen, lokalen Konfigurationsdatei.
 * @returns {string} Pfad zur config.json
 */
function getConfigFilePath() {
    return join(getProjectFolder(), "config.json");
}


/**
 * Liefert die Indexes für Spaltennamen zurück
 * @param {string|Array<string>} colNames - SpaltenNamen nach denen gesucht wird
 * @param {Array<string>} cols - Spalten in denen gesucht wird
 * @returns {number|Array<number>} IndexListe der SpaltenNamen
 */
function getColIndex(colNames, cols) {
    /** @type {Array<number>} */
    const index_list = [];
    if (Array.isArray(colNames)) {
        for (let i = 0; i < colNames.length; i++) {
            index_list.push(cols.indexOf(colNames[i]));
        }
        return index_list;
    } else {
        // Spalte ist string
        return cols.indexOf(colNames);
    }
}

/**
 * Liefert die Werte von angegeben SpaltenIndexes zurück
 * @param {number|Array<number>} colIndex - SpaltenIndex nach denen gesucht wird
 * @param {Array<any>} cols - Spalten in denen gesucht wird
 * @returns {any|Array<any>} Werte der angeforderten Spalten
 */
function getColValues(colIndex, cols) {
    /** @type {Array<any>} */
    const index_list = [];
    if (Array.isArray(colIndex)) {
        for (let i = 0; i < colIndex.length; i++) {
            index_list.push(cols[colIndex[i]]);
        }
        return index_list;
    } else {
        // Spalte ist string
        return cols[colIndex];
    }
}

/**
* Liest den ID-Wert (oder das ID-Array bei zusammengesetzten Schlüsseln)
* direkt im Original-Datentyp aus einer Datenzeile aus.
*
* @param {Array<string>} headers - Die Kopfzeile (rows[0])
* @param {Array<any>} row - Die aktuelle Datenzeile
* @param {string | string[]} id_name - Name(n) der Primärschlüssel-Spalte(n)
* @returns {any | any[] | null} Einzelwert, Array oder null (falls neuer Datensatz)
*/
function extractRecordId(headers, row, id_name) {
    if (!Array.isArray(id_name)) {
        const colIdx = headers.indexOf(id_name);
        if (colIdx === -1) return null;
        const val = row[colIdx];
        return (val === undefined || val === null || val === "") ? null : val;
    }

    const idValues = [];
    for (let i = 0; i < id_name.length; i++) {
        const colName = id_name[i];
        const colIdx = headers.indexOf(colName);
        if (colIdx === -1) return null;
        const val = row[colIdx];
        if (val === undefined || val === null || val === "") {
            return null; // Mindestens ein Teil der ID fehlt -> neuer Datensatz
        }
        idValues.push(val);
    }

    return idValues;
}

/**
 * Entfernt eine bestimmte Spalte (z.B. "lock_id") aus einem 2D-DataRows-Array,
 * bevor die Daten an einen Datenbank-Treiber übergeben werden.
 *
 * @param {any[][]} rows - Das 2D-Array inklusive Header in Zeile 0
 * @param {string} colToRemove - Name der zu entfernenden Spalte
 * @returns {any[][]} Bereinigtes 2D-Array
 */
function stripColumnFromRows(rows, colToRemove) {
    if (!rows || rows.length === 0) return rows;
    const colIdx = rows[0].indexOf(colToRemove);
    if (colIdx === -1) return rows;

    const cleanRows = new Array(rows.length);
    for (let r = 0; r < rows.length; r++) {
        const srcRow = rows[r];
        const newRow = new Array(srcRow.length - 1);
        let writeIdx = 0;
        for (let c = 0; c < srcRow.length; c++) {
            if (c !== colIdx) {
                newRow[writeIdx++] = srcRow[c];
            }
        }
        cleanRows[r] = newRow;
    }
    return cleanRows;
}


/**
 * Speichert die gesamte Anwendungskonfiguration direkt als Datei ab.
 * (Wird nicht durch einen DBDriver geschleust, da rein lokale Benutzer-Einstellung)
 * @param {ApplicationConfig} configData
 */
async function saveApplicationConfig(configData) {
    const filePath = getConfigFilePath();
    const file = Bun.file(filePath);

    // Verzeichnisstruktur sicherstellen
    const dirPath = filePath.substring(0, filePath.lastIndexOf(process.platform === "win32" ? "\\" : "/"));
    await mkdir(dirPath, { recursive: true });

    await Bun.write(file, JSON.stringify(configData, null, 2));
    console.log(`Konfiguration erfolgreich in APPDATA/User-Ordner gespeichert.`);
}

/**
 * Lädt die Konfiguration aus dem Benutzerverzeichnis.
 * Wenn noch keine existiert, wird der Zustand "NULL" initialisiert.
 * @returns {Promise<ApplicationConfig>}
 */
async function loadOrInitializeConfig() {
    const filePath = getConfigFilePath();
    const file = Bun.file(filePath);

    if (await file.exists()) {
        console.log(`Bestehende Konfiguration geladen aus: ${filePath}`);
        return await file.json();
    }

    console.log(`Keine Konfiguration gefunden. Initialisiere Zustand "NULL" für Projekt: ${APP_NAME}`);

    /** @type {ApplicationConfig} */
    const freshConfig = {
        appName: APP_NAME
        , isNewSystem: true
        , drivers: []
        , defaultDriverId: null
    };

    await saveApplicationConfig(freshConfig);
    return freshConfig;
}


// Hilfsfunktion zum Generieren des HTML-Formulars
function renderLoginForm(errorMessage = "", nextUrl = "/", reason = "") {
    let infoMessage = "";

    if (reason === "timeout") {
        infoMessage = "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.";
    } else if (reason === "logout") {
        infoMessage = "Du hast dich erfolgreich abgemeldet.";
    }

    return `
    <!DOCTYPE html>
    <html lang="de">
    <head>
        <meta charset="UTF-8">
        <title>Login</title>
        <style>
            body { font-family: sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; background: #f0f2f5; margin: 0; }
            .login-card { background: white; padding: 2rem; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.1); width: 100%; max-width: 400px; }
            .form-group { margin-bottom: 1rem; }
            label { display: block; margin-bottom: .5rem; font-weight: bold; }
            input { width: 100%; padding: .5rem; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box; }
            button { width: 100%; padding: .75rem; background: #007bff; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 1rem; }
            button:hover { background: #0056b3; }
            .error { color: #dc3545; background: #fdf2f2; border: 1px solid #fde2e2; padding: .75rem; border-radius: 4px; margin-bottom: 1rem; font-size: 0.9rem; }
            .info { color: #004085; background: #cce5ff; border: 1px solid #b8daff; padding: .75rem; border-radius: 4px; margin-bottom: 1rem; font-size: 0.9rem; }
        </style>
    </head>
    <body>
        <div class="login-card">
            <h2>Anmelden</h2>

            ${infoMessage ? `<div class="info">${infoMessage}</div>` : ''}
            ${errorMessage ? `<div class="error">${errorMessage}</div>` : ''}

            <!-- Formular sendet ganz normal per POST an /login -->
            <form method="POST" action="/login" id="loginForm">
                <!-- Das Feld wird primär vom Server befüllt (z.B. '/') -->
                <input type="hidden" name="next" id="nextUrlField" value="${nextUrl}">

                <div class="form-group">
                    <label for="username">Benutzername</label>
                    <input type="text" id="username" name="username" required autofocus>
                </div>
                <button type="submit">Einloggen</button>
            </form>
        </div>

        <script>
            // MAGIE FÜR HASH-ROUTING:
            // Da der Server den Hash nicht kennt, liest dieses Skript im Browser
            // beim Laden der Seite den sessionStorage aus.
            const savedHash = sessionStorage.getItem("spa_redirect_hash");
            if (savedHash) {
                const field = document.getElementById("nextUrlField");
                // Wir hängen den geretteten Hash an die Ziel-URL an (z.B. /#api.schema=xxx)
                field.value = field.value + savedHash;
                // Danach löschen wir ihn, um die Session sauber zu halten
                sessionStorage.removeItem("spa_redirect_hash");
            }
        </script>
    </body>
    </html>
    `;
}





// 3. SERVER CLASS IMPLEMENTIERUNG
export class RealtimeServer {
    /**
     * @param {number} port - Der Port, auf dem Bun lauschen soll
     * @param {number} sessionTimeout - Zeit wie lange eine Session gültig ist
     */
    constructor(port = 3000, sessionTimeout = 15 * 60 * 1000) {
        this.port = port;

        /**
         * Aktive Token
         * @type {Map<string,Token>}
         */
        this.tokens = new Map();

        this.sessionTimeout = sessionTimeout;

        /**
         * Instanziierte und aktive Treiber im Speicher des Servers.
         * Key ist die driverId aus der Konfiguration.
         * @type {Map<string,DBDriver>}
         */
        this.activeDrivers = new Map();

        /**
         * Aktive Editier-Sperren im Speicher (In-Memory).
         * Key ist zusammengesetzt aus driverId_tableName_recordId.
         * @type {Map<string,LockData>}
         */
        this.activeLocks = new Map();

        /**
         * Optional: Instanzierte Schema-Klassen pro Projekt, falls hochgeladen
         * @type {Map<string, any>}
         */
        this.loadedProjectSchemas = new Map();

        /** @type {Set<any>}  Alle offenen Sockets */
        this.openSockets = new Set();
    }

    /**
     * Durchläuft alle konfigurierten Treiber der config.json und instanziiert diese.
     * Wenn Treiber (wie SQLite) lokale Dateien benötigen, wird das hier veranlasst.
     * @returns {Promise<void>}
     */
    async initializeConfiguredDrivers() {
        const config = await loadOrInitializeConfig();
        this.activeDrivers.clear();

        // Standard-Projektordner immer als Treiber "project_files" registrieren,
        // damit eine neue App im Zustand "NULL" sofort Schemas, Layouts & Configs speichern kann
        const defaultFilesDriver = new FileDriver("project_files", getProjectFolder());
        defaultFilesDriver.name = "Projekt-Dateien";
        this.activeDrivers.set("project_files", defaultFilesDriver);

        if (config.isNewSystem || config.drivers.length === 0) {
            console.log("Zustand 'NULL': Standard-Treiber 'project_files' aktiv. Warte auf weitere Einrichtung...");
            return;
        }

        for (const driverCfg of config.drivers) {
            try {
                console.log(`Initialisiere Treiber [${driverCfg.id}] vom Typ [${driverCfg.type}]...`);

                if (driverCfg.type === "SQLITE") {
                    const fullDbPath = driverCfg.connectionString.startsWith(".")
                        ? join(getProjectFolder(), driverCfg.connectionString)
                        : driverCfg.connectionString;

                    const driverInstance = new SQLiteDriver(driverCfg.id, driverCfg.name, fullDbPath);
                    this.activeDrivers.set(driverCfg.id, driverInstance);
                }
                else if (driverCfg.type === "FIREBIRD") {
                    console.log(`Teste Netzwerk-Verbindung zu Firebird über ConnectionString...`);
                    // Sobald db-firebird.js fertig ist:
                    // const driverInstance = new FirebirdDriver(driverCfg.id, driverCfg.name, driverCfg.connectionString);
                    // await driverInstance.connect();
                    // this.activeDrivers.set(driverCfg.id, driverInstance);
                }
                else if (driverCfg.type === "FOLDER") {
                    const fullFolderPath = driverCfg.connectionString.startsWith(".")
                        ? join(getProjectFolder(), driverCfg.connectionString)
                        : driverCfg.connectionString;

                    const driverInstance = new FileDriver(driverCfg.id, fullFolderPath);
                    driverInstance.name = driverCfg.name;
                    this.activeDrivers.set(driverCfg.id, driverInstance);
                }

            } catch (err) {
                console.error(`Fehler beim Starten des Treibers ${driverCfg.id}:`, err instanceof Error ? err.message : err);
            }
        }
        console.log(`${this.activeDrivers.size} Treiber erfolgreich im Server-Proxy registriert.`);
    }



    // Hilfsfunktion um ein bestimmtes Cookie aus dem Header-String zu lesen
    /**
     *
     * @param {string} cookieString - Cookie Header
     * @param {string} name - Name der Header Eigenschaft
     * @returns
     */
    getCookie(cookieString, name) {
        if (!cookieString) return null;
        const pairs = cookieString.split(";");
        for (let pair of pairs) {
            const [key, value] = pair.trim().split("=");
            if (key === name) return decodeURIComponent(value);
        }
        return null;
    }

    /**
     * Gibt eine Message zum zurücksenden eines Fehlers zurück.
     * @param {string} message - Fehlermeldung
     * @param {string|undefined} request_id - Fehlermeldung
     * @returns {ClientServerMessage}
     */
    getErrorMessage(message, request_id) {
        /** @type {ClientServerMessage} */
        return {
            type: "ERROR"
            , request_id
            , message
        };
    }

    /**
     * Gibt eine Massage zum Publizieren aller Sperreinträge zurück
     * @returns {ClientServerMessage}
     */
    getPublishLocksMessage() {
        // Informiere ALLE Clients über den neuen globalen Sperr-Zustand
        /** @type {ClientServerMessage} */
        return {
            type: "LOCK_UPDATED"
            , table_objects: {
                locks: {
                    rows: LockList.rows
                }
            }
        };
    }


    /**
     * Startet den nativen Bun-HTTP- und WebSocket-Server
     */
    start() {
        /** type {Bun.Server<{userId: string, username: string, exp: number}>} */
        const server = Bun.serve({
            port: this.port,
            //@ts-ignore
            fetch: async (req, server) => {
                const url = new URL(req.url);
                const cookieHeader = req.headers.get("cookie") || "";
                const tokenGsid = this.getCookie(cookieHeader, "auth_token") || "";
                const currentToken = this.tokens.get(tokenGsid);

                // 1. Erlaube den Zugriff auf die Login-Seite und statische Assets immer ohne Prüfung
                if (url.pathname === "/login" && req.method === "GET") {
                    // URL merken
                    const nextUrl = url.searchParams.get("next") || "/";

                    // Formular Rendern
                    return new Response(renderLoginForm("", nextUrl), {
                        headers: { "Content-Type": "text/html; charset=utf-8" }
                    });
                }

                // HTTP-Endpunkt zum EINLOGGEN und Cookie setzen
                if (url.pathname === "/login" && req.method === "POST") {
                    try {
                        const contentType = req.headers.get("content-type") || "";
                        let username = "";
                        let nextUrl = "/"; // Fallback, falls nichts übergeben wurde

                        // 1. Daten auslesen (unterstützt nun Formulare und JSON)
                        if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
                            const formData = await req.formData();
                            username = formData.get("username")?.toString().trim() || "";
                            nextUrl = formData.get("next")?.toString() || "/";
                        } else if (contentType.includes("application/json")) {
                            const body = await req.json();
                            username = body.username?.trim() || "";
                            nextUrl = body.next || "/";
                        }

                        // Validierung
                        if (!username) {
                            return new Response(renderLoginForm("Bitte Benutzernamen eingeben.", nextUrl), {
                                status: 400,
                                headers: { "Content-Type": "text/html; charset=utf-8" }
                            });
                        }

                        // Token im Server hinterlegen (Session erstellen)
                        const token = {
                            gsid: getGSID(),
                            userId: getGSID(),
                            username: username,
                            exp: Date.now() + this.sessionTimeout
                        };
                        this.tokens.set(token.gsid, token);

                        console.log(`Login erfolgreich für ${username}. Leite weiter an: ${nextUrl}`);

                        // ERFOLG: Der Server schickt den Browser per Redirect exakt an die gewünschte Client-Route!
                        //return Response.redirect(new URL(nextUrl, req.url), 303);
                        return new Response(null, {
                            status: 303, // 303 See Other zwingt den Browser nach einem POST zu einem sauberen GET-Request
                            headers: {
                                "Location": new URL(nextUrl, req.url).toString(),
                                "Set-Cookie": `auth_token=${token.gsid}; Path=/; HttpOnly; SameSite=Strict` // "; Secure" hinzufügen in Echtsystemen
                            }
                        });

                    } catch (error) {
                        console.error("Login-Fehler:", error);
                        return new Response(renderLoginForm("Ein interner Fehler ist aufgetreten.", "/"), {
                            status: 500,
                            headers: { "Content-Type": "text/html; charset=utf-8" }
                        });
                    }
                }

                // Prüfen auf aktiven user
                if (!currentToken || Date.now() > currentToken.exp) {
                    // Altes Token aufräumen, falls abgelaufen vorhanden
                    if (tokenGsid) this.tokens.delete(tokenGsid);

                    // Wir merken uns den Pfad (z.B. / oder /index.html)
                    const originalTarget = url.pathname + url.search;

                    console.log(`Anonyme oder abgelaufene Anfrage auf ${originalTarget} - Leite um zu /login`);

                    // Erstelle die Ziel-URL für den Login
                    const redirectUrl = new URL("/login", req.url);

                    // Übergib den Pfad als "next"-Parameter, damit das Formular weiß, wo es hin soll
                    redirectUrl.searchParams.set("next", originalTarget);

                    // Übergib den Grund, falls das Token im Speicher existierte, aber abgelaufen war
                    if (currentToken && Date.now() > currentToken.exp) {
                        redirectUrl.searchParams.set("reason", "timeout");
                    }

                    // Nativer, stabiler Browser-Redirect (302)
                    return Response.redirect(redirectUrl, 302);
                }

                // =========================================================================
                // HTTP / FETCH ENDPOINT FÜR BINÄRDATEIEN (/files/<driverId>/<pfad/datei>)
                // =========================================================================
                if (url.pathname.startsWith("/files/")) {
                    // URL zerlegen: "/files/project_files/berichte/2026.pdf" -> driverId = "project_files", relPath = "berichte/2026.pdf"
                    const subPath = decodeURIComponent(url.pathname.slice("/files/".length));
                    const slashIdx = subPath.indexOf("/");
                    if (slashIdx === -1) {
                        return new Response("Ungültiger Dateipfad (/files/<driver>/<datei> erwartet)", { status: 400 });
                    }

                    const driverId = subPath.slice(0, slashIdx);
                    const fileName = subPath.slice(slashIdx + 1);

                    const driver = this.activeDrivers.get(driverId);
                    if (!driver || !(driver instanceof FileDriver)) {
                        return new Response(`FileDriver '${driverId}' nicht gefunden`, { status: 404 });
                    }

                    try {
                        const fullPath = driver.resolveSafePath(fileName);

                        // GET: Datei direkt mit Bun.file() streamen (Zero-Copy, automatischer MIME-Type)
                        if (req.method === "GET") {
                            const file = Bun.file(fullPath);
                            if (!(await file.exists())) {
                                return new Response("Datei nicht gefunden", { status: 404 });
                            }
                            return new Response(file);
                        }

                        // POST / PUT: Binärdatei (PDF, XLSX, Bild, ...) direkt speichern
                        if (req.method === "POST" || req.method === "PUT") {
                            await Bun.write(fullPath, req);
                            return Response.json({ ok: true, driver: driverId, filename: fileName });
                        }

                        // DELETE: Datei löschen
                        if (req.method === "DELETE") {
                            const file = Bun.file(fullPath);
                            if (await file.exists()) {
                                await file.delete();
                            }
                            return Response.json({ ok: true, deleted: fileName });
                        }

                        return new Response("Methode nicht erlaubt", { status: 405 });
                    } catch (err) {
                        return new Response(err instanceof Error ? err.message : "Dateifehler", { status: 400 });
                    }
                }


                // WebSocket Upgrade Handshake
                if (url.pathname === "/socket") {
                    // todo: Benutzer Daten -> Anmeldung
                    const cookieHeader = req.headers.get("cookie") || "";
                    const token = this.getCookie(cookieHeader, "auth_token") || "";

                    // TOKEN-PRÜFUNG
                    if (this.tokens.has(token)) {
                        const t = this.tokens.get(token);
                        if (t) {
                            return server.upgrade(req, { data: t });
                        } else {
                            // Wenn das Cookie fehlt oder ungültig ist, brechen wir den Handshake ab
                            return new Response("Nicht autorisiert", { status: 401 });
                        }
                    }

                    // Wenn das Cookie fehlt oder ungültig ist, brechen wir den Handshake ab
                    return new Response("Nicht autorisiert", { status: 401 });
                }


                // 2. Standard-Pfad auf index.html umleiten
                let filePath = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;

                // Pfad für Bun.file vorbereiten (Punkt voranstellen für relativen Pfad)
                const file = Bun.file("." + filePath);

                // 3. Prüfen, ob die Datei existiert, und ausliefern
                if (await file.exists()) {
                    return new Response(file);
                }

                // 4. Fallback, falls die Datei nicht existiert
                return new Response("Not Found", { status: 404 });
            },

            websocket: {
                open: async (ws) => {
                    // Socket im Set registrieren
                    this.openSockets.add(ws);

                    if (!ws.data || !ws.data.exp || Date.now() > ws.data.exp) {
                        console.log(`Verbindungsaufbau abgelehnt: Session abgelaufen.`);
                        ws.close(4001, "Session Timeout");
                        return;
                    }

                    console.log(`Client verbunden (ID: ${ws.data.userId})`);

                    // Mit APP gruppe verbinden
                    ws.subscribe("app_group");

                    // Jedes Mal beim Verbindungsaufbau prüfen wir frisch den Zustand der config.json
                    const currentConfig = await loadOrInitializeConfig();

                    const driver_list = [["id", "name"]];

                    // Erst wenn das System eingerichtet ist, listen wir die echten Datenquellen auf
                    if (!currentConfig.isNewSystem && this.activeDrivers.size > 0) { //
                        const driverIds = [...this.activeDrivers.keys()];
                        for (let i = 0; i < driverIds.length; i++) {
                            const driver_obj = this.activeDrivers.get(driverIds[i]);
                            if (driver_obj) {
                                driver_list.push([driver_obj.id, driver_obj.name])
                            }
                        }
                    }

                    // Schicke dem Client das initiale State-Paket über den Socket
                    /** @type {ClientServerMessage} */
                    const init_data = {
                        type: "INITIAL_STATE"
                        , table_objects: {
                            drivers: {
                                driver: "APP"
                                , table: "drivers"
                                , id_name: "id"
                                , rows: driver_list
                            }
                            , locks: {
                                driver: "APP"
                                , table: "locks"
                                , id_name: "gsid"
                                , rows: LockList.rows
                            }
                        }
                    }

                    ws.send(JSON.stringify(init_data));
                },
                /**
                 * @param {import("bun").ServerWebSocket<ClientSessionData>} ws
                 * @param {string | Buffer} message
                 */
                message: async (ws, message) => {
                    /** @type {ClientServerMessage} */
                    const msg = JSON.parse(message.toString());

                    try {

                        // Prüfen, ob die Datenstruktur des Nutzers überhaupt existiert
                        if (!ws.data || !ws.data.userId) {
                            /** @type {ClientServerMessage} */
                            const errmsg = this.getErrorMessage("No Login.", msg.request_id);

                            ws.send(JSON.stringify(errmsg));
                            ws.close(4001, "Nicht authentifiziert");
                            return;
                        }

                        // Prüfen, ob die Session-Zeit (exp) abgelaufen ist
                        if (Date.now() > ws.data.exp) {
                            /** @type {ClientServerMessage} */
                            const errmsg = this.getErrorMessage("Session Timeout.", msg.request_id);

                            ws.send(JSON.stringify(errmsg));
                            ws.close(4001, "Session abgelaufen");
                            return;
                        }

                        // Berechne den neuen Ablaufzeitpunkt (Jetzt + Timeout-Dauer)
                        const newExpiration = Date.now() + this.sessionTimeout;

                        // Aktualisiert sowohl ws.data als auch den Eintrag in this.tokens (Referenz)
                        ws.data.exp = newExpiration;

                        console.log(`Aktion [${msg.type}] angefordert von [${ws.data.username}]`);

                        // Frisch geladene Konfiguration für eventuelle Abgleiche holen
                        const currentConfig = await loadOrInitializeConfig();

                        // Eindeutigen Sperrschlüssel generieren, falls Treiber, Tabelle und ID vorliegen
                        // const lockKey = (msg.driverId && msg.tableName && msg.recordId)
                        //     ? `${msg.driverId}_${msg.tableName}_${msg.recordId}`
                        //     : "";

                        const { type, request_id, quest_objects, table_objects } = msg;

                        /** @type {ClientServerMessage} */
                        const answer = { type: "ERROR", request_id };

                        switch (msg.type) {

                            // =================================================================
                            //   DATENABFRAGE
                            // =================================================================
                            case "GET_DATA": {
                                // Anfragen prüfen
                                if (quest_objects) {
                                    // 1. Die Magie: Referenzen im JavaScript auflösen
                                    /** @type {Object<string,TableObject>} */
                                    const answerTables = {};

                                    // 2. Jede Tabelle nacheinander abfragen (Reihenfolge ist jetzt egal, da alle Daten fertig im JS liegen!)
                                    //for (const [tableName, config] of Object.entries(cleanPayload)) {
                                    const objects = Object.keys(quest_objects);
                                    for (let i = 0; i < objects.length; i++) {
                                        const objectName = objects[i];
                                        const quest_object = quest_objects[objectName];

                                        // Prüfen ob di Anfrage an die APP
                                        if (quest_object.driver == "APP") {
                                            // todo: Wenn Treiber

                                            // todo: Wenn Locks

                                        } else {
                                            const driver = this.activeDrivers.get(quest_object.driver || "");
                                            if (driver) {
                                                // Treiber erhält die vollständig ausformulierte Quest mit EXISTS-Kette
                                                answerTables[objectName] = {
                                                    driver: quest_object.driver
                                                    , rows: await driver.getRows(quest_object)
                                                };
                                            }
                                        }
                                    }

                                    answer.type = "DATA";
                                    answer.table_objects = answerTables; // Schickt { customers: [...], customers_interests: [...], interests: [...] }
                                    ws.send(JSON.stringify(answer));
                                    break;
                                }

                                break;
                            }

                            // =================================================================
                            //   CONCURRENCY LOGIC (Sperren & Freigeben)
                            // =================================================================
                            case "REQUEST_LOCK": {
                                if (table_objects) {
                                    const answer_tables = {};
                                    let hasNewLocks = false;

                                    const objectNames = Object.keys(msg.table_objects || {});
                                    for (let i = 0; i < objectNames.length; i++) {
                                        const objectName = objectNames[i];
                                        const tableObj = msg.table_objects[objectName];
                                        const rows = tableObj.rows;

                                        if (!rows || rows.length < 2) continue;

                                        const headers = rows[0];
                                        const idCols = Array.isArray(tableObj.id_name) ? tableObj.id_name : [tableObj.id_name];

                                        // Antwort-Header besteht aus den ID-Spalten + "lock_id"
                                        const answerHeaders = [...idCols, "lock_id"];
                                        const answerRows = [answerHeaders];
                                        const stateRows = [["gsid", "state", "message", "id"]];

                                        for (let r = 1; r < rows.length; r++) {
                                            const currentRow = rows[r];
                                            const recordId = extractRecordId(headers, currentRow, tableObj.id_name);

                                            if (recordId === null) {
                                                stateRows.push([
                                                    getGSID(),
                                                    "INVALID_ID",
                                                    "Fehlende oder ungültige Datensatz-ID",
                                                    null
                                                ]);
                                                continue;
                                            }

                                            // Prüfen, ob bereits ein Lock existiert
                                            const existingLock = LockList.find({
                                                driver: tableObj.driver,
                                                table: tableObj.table,
                                                id: recordId
                                            });

                                            if (existingLock) {
                                                if (existingLock.username === ws.data.username) {
                                                    // Gehört bereits diesem Benutzer -> bestehende lock_id zurückgeben
                                                    const idPart = Array.isArray(recordId) ? recordId : [recordId];
                                                    answerRows.push([...idPart, existingLock.gsid]);
                                                } else {
                                                    // Von einem anderen Benutzer gesperrt -> in state vermerken
                                                    stateRows.push([
                                                        getGSID(),
                                                        "LOCK_DENIED",
                                                        `Datensatz ist bereits von '${existingLock.username}' seit ${existingLock.locktime} gesperrt.`,
                                                        recordId
                                                    ]);
                                                }
                                                continue;
                                            }

                                            // Neuen Lock anlegen
                                            const lock_id = getGSID();
                                            const locktime = new Date().toLocaleTimeString("de-AT");

                                            LockList.setObject({
                                                gsid: lock_id,
                                                driver: tableObj.driver,
                                                table: tableObj.table,
                                                id: recordId,
                                                username: ws.data.username,
                                                locktime: locktime
                                            });

                                            const idPart = Array.isArray(recordId) ? recordId : [recordId];
                                            answerRows.push([...idPart, lock_id]);
                                            hasNewLocks = true;
                                        }

                                        answer_tables[objectName] = {
                                            driver: tableObj.driver,
                                            table: tableObj.table,
                                            id_name: tableObj.id_name,
                                            rows: answerRows
                                        };

                                        // State nur mitschicken, wenn es mindestens eine Ablehnung/Warnung gab
                                        if (stateRows.length > 1) {
                                            answer_tables[objectName].state = stateRows;
                                        }
                                    }

                                    // Antwort an den anfragenden Client senden
                                    ws.send(JSON.stringify({
                                        type: "DATA",
                                        request_id: msg.request_id,
                                        table_objects: answer_tables
                                    }));

                                    // Alle anderen Clients über die neuen Sperren informieren
                                    if (hasNewLocks) {
                                        server.publish("app_group", JSON.stringify(this.getPublishLocksMessage()));
                                    }

                                } else {
                                    // Keine gültige Anfrage
                                    answer.type = "ERROR";
                                    answer.error = { id: "400", message: "Falsches Anfrage Format" };
                                    ws.send(JSON.stringify(answer));
                                }
                                break;
                            }

                            case "RELEASE_LOCK": {
                                // Lock für Tabellen aufheben
                                if (table_objects) {
                                    // Im Message-Handler für case "RELEASE_LOCK":
                                    const answer_tables = {};
                                    let hasReleasedLocks = false;

                                    const objectNames = Object.keys(msg.table_objects || {});
                                    for (let i = 0; i < objectNames.length; i++) {
                                        const objectName = objectNames[i];
                                        const tableObj = msg.table_objects[objectName];
                                        const rows = tableObj.rows;

                                        if (!rows || rows.length < 2) continue;

                                        const headers = rows[0];
                                        const lockColIdx = headers.indexOf("lock_id");
                                        if (lockColIdx === -1) continue;

                                        const releasedRows = [["lock_id"]];
                                        const stateRows = [["gsid", "state", "message", "id"]];

                                        for (let r = 1; r < rows.length; r++) {
                                            const lockId = rows[r][lockColIdx];
                                            if (!lockId) continue;

                                            /** @type {LockData | null} */
                                            const existingLock = LockList.find({ gsid: lockId });

                                            if (!existingLock) {
                                                // Sperre existiert nicht mehr (z.B. bereits abgelaufen oder schon freigegeben)
                                                stateRows.push([
                                                    getGSID(),
                                                    "LOCK_NOT_FOUND",
                                                    "Sperre existiert nicht mehr.",
                                                    lockId
                                                ]);
                                                continue;
                                            }

                                            if (existingLock.username !== ws.data.username) {
                                                // Sicherheitsprüfung: Fremde Sperren dürfen nicht aufgehoben werden
                                                stateRows.push([
                                                    getGSID(),
                                                    "FORBIDDEN",
                                                    `Sperre gehört Benutzer '${existingLock.username}' und kann nicht aufgehoben werden.`,
                                                    lockId
                                                ]);
                                                continue;
                                            }

                                            // Sperre aus LockList entfernen
                                            LockList.delete(lockId);
                                            releasedRows.push([lockId]);
                                            hasReleasedLocks = true;
                                        }

                                        answer_tables[objectName] = {
                                            driver: tableObj.driver,
                                            table: tableObj.table,
                                            id_name: "lock_id",
                                            rows: releasedRows
                                        };

                                        if (stateRows.length > 1) {
                                            answer_tables[objectName].state = stateRows;
                                        }
                                    }

                                    // Bestätigung an den anfragenden Client senden
                                    ws.send(JSON.stringify({
                                        type: "DATA",
                                        request_id: msg.request_id,
                                        table_objects: answer_tables
                                    }));

                                    // Alle Clients über die freigegebenen Sperren informieren
                                    if (hasReleasedLocks) {
                                        server.publish("app_group", JSON.stringify(this.getPublishLocksMessage()));
                                    }
                                    break;
                                }
                            }

                            // =================================================================
                            //   DATEN MODIFIKATION & SPEICHERUNG (Delta-Handling)
                            // =================================================================
                            case "SAVE_DATA": {
                                if (table_objects) {
                                    /** @type {Object<string, TableObject>} */
                                    const answer_tables = {};
                                    /** @type {Object<string, TableObject>} */
                                    const clean_table_objects = {};
                                    /** @type {Object<string, string[]>} */
                                    const locksByDriver = {};
                                    /** @type {Array<string>} */
                                    const drivers = [];

                                    let hasReleasedLocks = false;
                                    let hasMutatedData = false;

                                    const object_names = Object.keys(table_objects);

                                    // 1. Alle Tabellen prüfen, bereinigen und nach Treiber gruppieren
                                    for (let i = 0; i < object_names.length; i++) {
                                        const obj_name = object_names[i];
                                        const table_object = table_objects[obj_name];
                                        const rows = table_object.rows;

                                        if (!rows || rows.length < 2) continue;

                                        const driverid = table_object.driver;
                                        if (!driverid) continue;

                                        const headers = rows[0];
                                        const lockColIdx = headers.indexOf("lock_id");

                                        const validRows = [headers];
                                        const stateRows = [["gsid", "state", "message", "id"]];

                                        if (!locksByDriver[driverid]) {
                                            locksByDriver[driverid] = [];
                                        }

                                        for (let r = 1; r < rows.length; r++) {
                                            const currentRow = rows[r];
                                            const recordId = extractRecordId(headers, currentRow, table_object.id_name);
                                            const lockId = lockColIdx !== -1 ? currentRow[lockColIdx] : null;

                                            // Fall A: Keine lock_id mitgeschickt -> Neuer Datensatz (Client hat ggf. schon GSID vergeben)
                                            if (!lockId) {
                                                validRows.push(currentRow);
                                                continue;
                                            }

                                            // Fall B: lock_id vorhanden -> Bestehender Datensatz, Sperre prüfen
                                            /** @type {LockData | null} */
                                            const existingLock = LockList.find({ gsid: lockId });

                                            if (!existingLock) {
                                                stateRows.push([
                                                    getGSID(),
                                                    "LOCK_EXPIRED",
                                                    "Die Sperre ist abgelaufen oder ungültig. Bitte erneut sperren.",
                                                    recordId
                                                ]);
                                                continue;
                                            }

                                            if (existingLock.username !== ws.data.username) {
                                                stateRows.push([
                                                    getGSID(),
                                                    "FORBIDDEN",
                                                    `Datensatz ist von '${existingLock.username}' gesperrt.`,
                                                    recordId
                                                ]);
                                                continue;
                                            }

                                            if (existingLock.driver !== driverid || existingLock.table !== table_object.table) {
                                                stateRows.push([
                                                    getGSID(),
                                                    "LOCK_MISMATCH",
                                                    "lock_id gehört nicht zu dieser Tabelle.",
                                                    recordId
                                                ]);
                                                continue;
                                            }

                                            // Gültige Sperre -> Zeile in Transaktion aufnehmen & Lock vormerken
                                            validRows.push(currentRow);
                                            locksByDriver[driverid].push(lockId);
                                        }

                                        // Bereinigte Tabelle (ohne lock_id) für den Treiber vorbereiten
                                        if (validRows.length > 1) {
                                            const cleanRows = stripColumnFromRows(validRows, "lock_id");
                                            clean_table_objects[obj_name] = {
                                                ...table_object,
                                                rows: cleanRows
                                            };

                                            if (drivers.indexOf(driverid) < 0) {
                                                drivers.push(driverid);
                                            }
                                        }

                                        // Antwort-Gerüst & eventuelle Lock-Fehler schon einmal anlegen
                                        answer_tables[obj_name] = {
                                            driver: driverid,
                                            table: table_object.table,
                                            id_name: table_object.id_name,
                                            rows: validRows.length > 1 ? clean_table_objects[obj_name].rows : [stripColumnFromRows([headers], "lock_id")[0]]
                                        };

                                        if (stateRows.length > 1) {
                                            answer_tables[obj_name].state = stateRows;
                                        }
                                    }

                                    // 2. Für jeden Treiber alle seine Tabellen als EINE Transaktion speichern
                                    for (let i = 0; i < drivers.length; i++) {
                                        const driverid = drivers[i];
                                        const driver = this.activeDrivers.get(driverid);

                                        if (driver) {
                                            const is_save = await driver.saveRows(clean_table_objects, driverid);

                                            if (is_save) {
                                                // Transaktion erfolgreich -> Sperren dieses Treibers freigeben
                                                const driverLocks = locksByDriver[driverid];
                                                for (let k = 0; k < driverLocks.length; k++) {
                                                    LockList.delete(driverLocks[k]);
                                                    hasReleasedLocks = true;
                                                }
                                                hasMutatedData = true;

                                                // Wenn die Projekt-Konfiguration (config.json) geändert wurde -> Treiber live neu laden!
                                                if (driverid === "project_files") {
                                                    let configChanged = false;
                                                    const savedNames = Object.keys(clean_table_objects);
                                                    for (let t = 0; t < savedNames.length; t++) {
                                                        const tObj = clean_table_objects[savedNames[t]];
                                                        if (tObj.driver === "project_files" && tObj.table === "config.json") {
                                                            configChanged = true;
                                                            break;
                                                        }
                                                    }

                                                    if (configChanged) {
                                                        await this.initializeConfiguredDrivers();

                                                        // Alle Clients über die neuen/geänderten Treiber informieren
                                                        const driverRows = [["id", "name"]];
                                                        this.activeDrivers.forEach((drv, id) => {
                                                            driverRows.push([id, drv.name || id]);
                                                        });

                                                        server.publish("app_group", JSON.stringify({
                                                            type: "INITIAL_STATE",
                                                            table_objects: {
                                                                drivers: {
                                                                    driver: "system",
                                                                    table: "drivers",
                                                                    id_name: "id",
                                                                    rows: driverRows
                                                                }
                                                            }
                                                        }));
                                                    }
                                                }
                                            } else {
                                                // Transaktion fehlgeschlagen -> Fehler-State für betroffene Tabellen setzen
                                                const cleanNames = Object.keys(clean_table_objects);
                                                for (let t = 0; t < cleanNames.length; t++) {
                                                    const tName = cleanNames[t];
                                                    if (clean_table_objects[tName].driver === driverid) {
                                                        if (!answer_tables[tName].state) {
                                                            answer_tables[tName].state = [["gsid", "state", "message", "id"]];
                                                        }
                                                        answer_tables[tName].state.push([
                                                            getGSID(),
                                                            "SAVE_ERROR",
                                                            `Transaktion für Treiber '${driverid}' fehlgeschlagen.`,
                                                            null
                                                        ]);
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // 3. Antwort an den Client & Broadcasts an alle anderen
                                    ws.send(JSON.stringify({
                                        type: "DATA",
                                        request_id: msg.request_id,
                                        table_objects: answer_tables
                                    }));

                                    if (hasMutatedData) {
                                        server.publish("app_group", JSON.stringify({
                                            type: "DATA_MUTATED",
                                            table_objects: answer_tables
                                        }));
                                    }

                                    if (hasReleasedLocks) {
                                        server.publish("app_group", JSON.stringify(this.getPublishLocksMessage()));
                                    }
                                }
                                break;
                            }


                            // =================================================================
                            // 4. LÖSCH-OPERATION (Data Purge)
                            // =================================================================
                            case "DELETE_DATA": {
                                if (table_objects) {
                                    /** @type {Object<string, TableObject>} */
                                    const answer_tables = {};
                                    /** @type {Object<string, TableObject>} */
                                    const clean_table_objects = {};
                                    /** @type {Object<string, string[]>} */
                                    const locksByDriver = {};
                                    /** @type {Array<string>} */
                                    const drivers = [];

                                    let hasReleasedLocks = false;
                                    let hasMutatedData = false;

                                    const object_names = Object.keys(table_objects);

                                    // 1. Alle Tabellen prüfen, bereinigen und nach Treiber gruppieren
                                    for (let i = 0; i < object_names.length; i++) {
                                        const obj_name = object_names[i];
                                        const table_object = table_objects[obj_name];
                                        const rows = table_object.rows;

                                        if (!rows || rows.length < 2) continue;

                                        const driverid = table_object.driver;
                                        if (!driverid) continue;

                                        const headers = rows[0];
                                        const validRows = [headers];
                                        const stateRows = [["gsid", "state", "message", "id"]];

                                        if (!locksByDriver[driverid]) {
                                            locksByDriver[driverid] = [];
                                        }

                                        for (let r = 1; r < rows.length; r++) {
                                            const currentRow = rows[r];
                                            const recordId = extractRecordId(headers, currentRow, table_object.id_name);

                                            if (recordId === null) {
                                                stateRows.push([
                                                    getGSID(),
                                                    "INVALID_ID",
                                                    "Fehlende oder ungültige Datensatz-ID zum Löschen.",
                                                    null
                                                ]);
                                                continue;
                                            }

                                            // Prüfen, ob der Datensatz aktuell gesperrt ist
                                            /** @type {LockData | null} */
                                            const existingLock = LockList.find({
                                                driver: driverid,
                                                table: table_object.table,
                                                id: recordId
                                            });

                                            if (existingLock) {
                                                if (existingLock.username !== ws.data.username) {
                                                    // Von einem anderen Benutzer gesperrt -> Löschen verweigern
                                                    stateRows.push([
                                                        getGSID(),
                                                        "LOCK_DENIED",
                                                        `Löschen verweigert: Datensatz ist von '${existingLock.username}' seit ${existingLock.locktime} gesperrt.`,
                                                        recordId
                                                    ]);
                                                    continue;
                                                } else {
                                                    // Eigene Sperre -> für Löschung nach Transaktion vormerken
                                                    locksByDriver[driverid].push(existingLock.gsid);
                                                }
                                            }

                                            validRows.push(currentRow);
                                        }

                                        // Bereinigte Tabelle (ohne lock_id, falls vorhanden) für den Treiber vorbereiten
                                        if (validRows.length > 1) {
                                            const cleanRows = stripColumnFromRows(validRows, "lock_id");
                                            clean_table_objects[obj_name] = {
                                                ...table_object,
                                                rows: cleanRows
                                            };

                                            if (drivers.indexOf(driverid) < 0) {
                                                drivers.push(driverid);
                                            }
                                        }

                                        // Antwort-Gerüst anlegen
                                        answer_tables[obj_name] = {
                                            driver: driverid,
                                            table: table_object.table,
                                            id_name: table_object.id_name,
                                            rows: validRows.length > 1
                                                ? clean_table_objects[obj_name].rows
                                                : [stripColumnFromRows([headers], "lock_id")[0]]
                                        };

                                        if (stateRows.length > 1) {
                                            answer_tables[obj_name].state = stateRows;
                                        }
                                    }

                                    // 2. Für jeden Treiber alle Lösch-Tabellen als EINE Transaktion ausführen
                                    for (let i = 0; i < drivers.length; i++) {
                                        const driverid = drivers[i];
                                        const driver = this.activeDrivers.get(driverid);

                                        if (driver) {
                                            const is_deleted = await driver.deleteRows(clean_table_objects, driverid);

                                            if (is_deleted) {
                                                // Eventuelle eigene Sperren der gelöschten Datensätze freigeben
                                                const driverLocks = locksByDriver[driverid];
                                                for (let k = 0; k < driverLocks.length; k++) {
                                                    LockList.delete(driverLocks[k]);
                                                    hasReleasedLocks = true;
                                                }
                                                hasMutatedData = true;
                                            } else {
                                                const cleanNames = Object.keys(clean_table_objects);
                                                for (let t = 0; t < cleanNames.length; t++) {
                                                    const tName = cleanNames[t];
                                                    if (clean_table_objects[tName].driver === driverid) {
                                                        if (!answer_tables[tName].state) {
                                                            answer_tables[tName].state = [["gsid", "state", "message", "id"]];
                                                        }
                                                        answer_tables[tName].state.push([
                                                            getGSID(),
                                                            "DELETE_ERROR",
                                                            `Lösch-Transaktion für Treiber '${driverid}' fehlgeschlagen.`,
                                                            null
                                                        ]);
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // 3. Antwort an den Client & Broadcasts an alle anderen
                                    ws.send(JSON.stringify({
                                        type: "DATA",
                                        request_id: msg.request_id,
                                        table_objects: answer_tables
                                    }));

                                    if (hasMutatedData) {
                                        server.publish("app_group", JSON.stringify({
                                            type: "DATA_DELETED",
                                            table_objects: answer_tables
                                        }));
                                    }

                                    if (hasReleasedLocks) {
                                        server.publish("app_group", JSON.stringify(this.getPublishLocksMessage()));
                                    }
                                }
                            }
                        }
                    } catch (err) {
                        console.error("Fehler im WebSocket-Handler:", err);
                        ws.send(JSON.stringify(this.getErrorMessage("Interner Serverfehler bei der Verarbeitung der Nachricht.", msg.request_id)));
                    }
                    //console.log(`Nachricht empfangen von ${ws.data.userId}:`, message.toString());
                },
                /**
                 * @param {import("bun").ServerWebSocket<ClientSessionData>} ws
                 * @param {number} code
                 * @param {string} reason
                 */
                close: (ws, code, reason) => {
                    if (ws.data && ws.data.username) {
                        /** @type {LockData[]} */
                        const userLocks = LockList.findAll({ username: ws.data.username });

                        if (userLocks && userLocks.length > 0) {
                            for (let i = 0; i < userLocks.length; i++) {
                                LockList.delete(userLocks[i].gsid);
                            }
                            // Alle verbleibenden Clients über die freigegebenen Sperren informieren
                            server.publish("app_group", JSON.stringify(this.getPublishLocksMessage()));
                        }
                    }

                    console.log(`Client getrennt(ID: ${ws.data.userId})`);

                    // Socket aus dem Set entfernen
                    this.openSockets.delete(ws);
                }
            }
        });


        // =================================================================
        // NEU: HINTERGRUND-AUFRÄUMPROZESS FÜR ABGELAUFENE SESSIONS
        // =================================================================
        setInterval(() => {
            const now = Date.now();
            let deletedTokensCount = 0;
            let closedSocketsCount = 0;

            // 1. Abgelaufene Tokens aus der Server-Map löschen
            for (const [gsid, token] of this.tokens.entries()) {
                if (now > token.exp) {
                    this.tokens.delete(gsid);
                    deletedTokensCount++;
                }
            }

            // 2. Alle offenen WebSockets prüfen und abgelaufene Verbindungen kicken
            for (const ws of this.openSockets) {
                if (ws.data && ws.data.exp && now > ws.data.exp) {
                    console.log(`Verbindung von User [${ws.data.username}] wird wegen Inaktivität geschlossen.`);

                    // Dem Client ein JSON senden, damit das Frontend weiß, warum es fliegt
                    try {
                        ws.send(JSON.stringify({ type: "ERROR", text: "Deine Session ist wegen Inaktivität abgelaufen." }));
                    } catch (e) {
                        // Falls der Socket bereits im Abbau ist
                    }

                    // Verbindung hart serverseitig schließen (Code 4001 signalisiert dem Client das Timeout)
                    ws.close(4001, "Session abgelaufen");
                    closedSocketsCount++;
                }
            }

            if (deletedTokensCount > 0 || closedSocketsCount > 0) {
                console.log(`[Aufräumer] ${deletedTokensCount} abgelaufene Tokens entfernt, ${closedSocketsCount} Verbindungen getrennt.`);
            }
        }, 30000); // Läuft alle 30 Sekunden (für lokale Entwicklung optimal)

        console.log(`Server läuft auf http://localhost:${this.port}`);
    }
}


// 4. AUSFÜHRUNG STARTEN
const app = new RealtimeServer(3000);
await app.initializeConfiguredDrivers();
app.start();
