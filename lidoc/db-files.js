// @ts-check
import fs from "node:fs";
import path from "node:path";
import { DBDriver } from "./db-driver.js";

/**
 * DatenTypen vom infodata
 * @import { TableObject, QuestObject, DataRows} from "./infodata.js"
 */


/** Standard-Spalten für Textdatei-Inhalte im DataRows-Format */
export const FILE_DRIVER_COLS = ["filename", "mime", "content"];

/**
 * Dateisystem-Treiber für Textdateien (JSON, XML, CSV, TXT, ...):
 * Behandelt einen Ordner als Datenbank-Treiber und einzelne Textdateien als Tabellen.
 */
export class FileDriver extends DBDriver {
    /**
     * @param {string} driverId - Eindeutige Treiber-ID (z.B. "project_files")
     * @param {string} baseFolder - Basis-Verzeichnis auf dem Server
     */
    constructor(driverId, baseFolder) {
        super();
        this.driverId = driverId;
        this.baseFolder = path.resolve(baseFolder);

        if (!fs.existsSync(this.baseFolder)) {
            fs.mkdirSync(this.baseFolder, { recursive: true });
        }
    }


    /**
     * Verhindert Path-Traversal (z.B. "../../etc/passwd") und liefert den sicheren Zielpfad.
     * Kann auch vom HTTP-/Fetch-Handler im Server genutzt werden.
     * @param {string} fileName - Dateiname (optional mit relativen Unterordnern wie "schemas/kunde.xml")
     * @returns {string}
     */
    resolveSafePath(fileName) {
        const cleanName = String(fileName || "").replace(/\\/g, "/");
        const resolved = path.resolve(this.baseFolder, cleanName);

        if (resolved !== this.baseFolder && !resolved.startsWith(this.baseFolder + path.sep)) {
            throw new Error(`Sicherheitsverstoß: Pfad '${fileName}' liegt außerhalb des Treiber-Ordners.`);
        }
        return resolved;
    }

    /**
     * Ermittelt den MIME-Type anhand der Dateiendung.
     * @param {string} filePath
     * @returns {string}
     */
    _detectMimeType(filePath) {
        const ext = path.extname(filePath).toLowerCase();
        switch (ext) {
            case ".json":
                return "application/json";
            case ".xml":
            case ".xsd":
                return "application/xml";
            case ".csv":
                return "text/csv";
            case ".js":
            case ".mjs":
                return "application/javascript";
            case ".html":
            case ".htm":
                return "text/html";
            case ".css":
                return "text/css";
            default:
                return "text/plain";
        }
    }

    /**
     * Liest eine Textdatei (table = Dateiname) und gibt sie als DataRows zurück.
     * @param {QuestObject} questObject
     * @returns {Promise<DataRows>}
     */
    async getRows(questObject) {
        const fileName = questObject.table;
        if (!fileName) return [FILE_DRIVER_COLS];

        const fullPath = this.resolveSafePath(fileName);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
            return [FILE_DRIVER_COLS];
        }

        const mime = this._detectMimeType(fullPath);
        const content = fs.readFileSync(fullPath, "utf8");

        return [
            FILE_DRIVER_COLS,
            [fileName, mime, content]
        ];
    }

    /**
     * Schreibt eine oder mehrere Textdateien für diesen Treiber als UTF-8 auf die Festplatte.
     * @param {Object<string, TableObject>} tableObjects
     * @param {string} driverId
     * @returns {Promise<boolean>}
     */
    async saveRows(tableObjects, driverId) {
        const objectNames = Object.keys(tableObjects);

        for (let i = 0; i < objectNames.length; i++) {
            const objName = objectNames[i];
            const tObj = tableObjects[objName];

            if (tObj.driver !== driverId) continue;

            const rows = tObj.rows;
            if (!rows || rows.length < 2) continue;

            const headers = rows[0];
            const contentIdx = headers.indexOf("content");
            const fileColIdx = headers.indexOf("filename");

            if (contentIdx === -1) {
                throw new Error(`FileDriver.saveRows: Spalte 'content' fehlt in '${objName}'.`);
            }

            for (let r = 1; r < rows.length; r++) {
                const row = rows[r];
                const targetName = (fileColIdx !== -1 && row[fileColIdx])
                    ? String(row[fileColIdx])
                    : tObj.table;

                const fullPath = this.resolveSafePath(targetName);
                const parentDir = path.dirname(fullPath);
                if (!fs.existsSync(parentDir)) {
                    fs.mkdirSync(parentDir, { recursive: true });
                }

                const rawContent = row[contentIdx] ?? "";
                fs.writeFileSync(fullPath, String(rawContent), "utf8");
            }
        }

        return true;
    }

    /**
     * Löscht eine oder mehrere Dateien für diesen Treiber.
     * @param {Object<string, TableObject>} tableObjects
     * @param {string} driverId
     * @returns {Promise<boolean>}
     */
    async deleteRows(tableObjects, driverId) {
        const objectNames = Object.keys(tableObjects);

        for (let i = 0; i < objectNames.length; i++) {
            const objName = objectNames[i];
            const tObj = tableObjects[objName];

            if (tObj.driver !== driverId) continue;

            const rows = tObj.rows;
            const headers = rows && rows.length > 0 ? rows[0] : [];
            const fileColIdx = headers.indexOf("filename");

            if (rows && rows.length > 1 && fileColIdx !== -1) {
                for (let r = 1; r < rows.length; r++) {
                    const targetName = String(rows[r][fileColIdx] || tObj.table);
                    const fullPath = this.resolveSafePath(targetName);
                    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
                        fs.unlinkSync(fullPath);
                    }
                }
            } else if (tObj.table) {
                const fullPath = this.resolveSafePath(tObj.table);
                if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
                    fs.unlinkSync(fullPath);
                }
            }
        }

        return true;
    }

    /**
     * Listet alle Dateien im Basis-Ordner auf (analog zu sys_tables_menu).
     * @returns {Promise<string[]>}
     */
    async getTableNames() {
        if (!fs.existsSync(this.baseFolder)) return [];
        const entries = fs.readdirSync(this.baseFolder, { withFileTypes: true });
        /** @type {string[]} */
        const files = [];
        for (let i = 0; i < entries.length; i++) {
            if (entries[i].isFile()) {
                files.push(entries[i].name);
            }
        }
        return files;
    }

    async close() {
        // Keine offenen Handles beim Dateisystem nötig
    }
}
