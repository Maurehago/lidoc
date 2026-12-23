// =========================================================================
//   STUDIO APP - BLOCK 1 / 2: Basis, Config (APP-Treiber) & Treiber-Liste
// =========================================================================
// @ts-check

import { DataTable, getGSID } from "./infodata.js";
import {
    UiController,
    UiColumn,
    InfoUITable,
    InfoUIForm,
    RealtimeSync
} from "./infoui.js";

/** @import { ApplicationConfig, DriverConfig, ClientServerMessage } from "./infodata.js" */

const appContainer = document.getElementById("app");
if (!appContainer) throw new Error("Container #app nicht gefunden!");

const ui = new UiController(appContainer);
const sync = new RealtimeSync("ws://localhost:3000/socket", ui);

/** @type {ApplicationConfig} */
let appConfig = {
    appName: "info_app",
    isNewSystem: true,
    drivers: [],
    defaultDriverId: null
};

/** @type {DataTable<DriverConfig>|null} */
let driversDataTable = null;

// =========================================================================
// 1. HELFER FÜR DEN SYSTEM-TREIBER "APP" (FileDriver auf config.json)
// =========================================================================

/**
 * Lädt die config.json über den virtuellen Treiber "APP" (FileDriver).
 * @returns {Promise<ApplicationConfig>}
 */
async function loadAppConfig() {
    const res = await sync.requestData({
        cfg: { driver: "APP", table: "config.json" }
    });

    const rows = res.table_objects?.cfg?.rows;
    if (rows && rows.length >= 2) {
        const contentIdx = rows[0].indexOf("content");
        const rawJson = contentIdx !== -1 ? String(rows[1][contentIdx] || "") : "";
        if (rawJson.trim()) {
            appConfig = JSON.parse(rawJson);
        }
    }
    return appConfig;
}

/**
 * Speichert die aktuelle appConfig als config.json über den Treiber "APP".
 * @param {ApplicationConfig} nextConfig
 */
async function saveAppConfig(nextConfig) {
    nextConfig.isNewSystem = !nextConfig.drivers || nextConfig.drivers.length === 0;
    const jsonString = JSON.stringify(nextConfig, null, 2);

    const saveRes = await sync.saveWithLocks({
        cfg: {
            driver: "APP",
            table: "config.json",
            id_name: "filename",
            rows: [
                ["filename", "mime", "content"],
                ["config.json", "application/json", jsonString]
            ]
        }
    });

    if (!saveRes.hasErrors) {
        appConfig = nextConfig;
    }
    return !saveRes.hasErrors;
}

// =========================================================================
// 2. SPALTE 0: TREIBER-ÜBERSICHT & START-ROUTING
// =========================================================================

const driverTable = new InfoUITable("studio_drivers", "Daten-Treiber (Enter = Öffnen)");
driverTable.setTableMeta("APP", "config.json");
driverTable.add_col("id", "Treiber-ID");
driverTable.add_col("name", "Bezeichnung");
driverTable.add_col("type", "Typ");

const col0 = new UiColumn("System & Treiber", 0);
col0.addComponent(driverTable);

/**
 * Aktualisiert die Treiber-Tabelle in Spalte 0 und steuert den Einstieg.
 */
async function refreshDriverOverview() {
    await loadAppConfig();

    /** @type {Array<Array<any>>} */
    const rows = [["id", "name", "type", "connectionString"]];
    for (const d of appConfig.drivers || []) {
        rows.push([d.id, d.name, d.type, d.connectionString]);
    }

    driversDataTable = new DataTable("drivers", rows, "id");
    driverTable.set_dataTable(driversDataTable);

    // Wenn noch kein Treiber konfiguriert ist -> sofort Formular zur Erstanlage öffnen!
    if (appConfig.drivers.length === 0) {
        ui.showNotification("info", "Noch kein Datenbank-Treiber eingerichtet. Bitte ersten Treiber anlegen.");
        openDriverForm(null);
    }
}

// Tastatur/Maus in Spalte 0: Enter oder Klick öffnet Aktionsmenü in Spalte 1
driverTable.on("row-edit", () => {
    if (!driversDataTable) return;
    const drv = driversDataTable.getObject(driverTable.activeRowIdx + 1);
    if (drv) {
        openDriverMenuColumn(drv);
    }
});

// =========================================================================
// 3. WEBSOCKET-EVENTS & GLOBALE TASTATUR-SHORTCUTS
// =========================================================================

sync.on("on-init", async () => {
    ui.addColumn(col0);
    await refreshDriverOverview();
});

sync.on("on-data-changed", async (/** @type {ClientServerMessage} */ msg) => {
    if (msg.table_objects?.cfg) {
        await refreshDriverOverview();
    }
});

// Einfüge-Taste (Insert) legt in Spalte 0 direkt einen neuen Treiber an
window.addEventListener("keydown", (e) => {
    if (e.key === "Insert" && ui.activeColIdx === 0) {
        e.preventDefault();
        openDriverForm(null);
    }
});
// =========================================================================
//   STUDIO APP - BLOCK 2 / 2: Aktionsmenü, Treiber-Formular & Start
// =========================================================================

/**
 * Spalte 1: Zeigt die verfügbaren Aktionen für den gewählten Treiber.
 * Bedienung: Pfeiltasten ↑/↓, Enter zum Ausführen, Alt+← um zurück zu Spalte 0 zu springen.
 * @param {DriverConfig} driver
 */
function openDriverMenuColumn(driver) {
    // Fokus auf Spalte 0 setzen, damit ui.addColumn() alle Spalten rechts davon ersetzt
    ui.switchFocus(0, 0);

    const actionRows = [
        ["id", "aktion", "beschreibung"],
        ["explore", "📊 Daten-Explorer", "Tabellen anzeigen, filtern & Datensätze bearbeiten"],
        ["schema", "📐 Schema-Manager", "Tabellenstrukturen auslesen, entwerfen & migrieren"],
        ["edit", "⚙️ Treiber bearbeiten", "Verbindungsdaten & Typ anpassen"],
        ["new", "➕ Neuen Treiber anlegen", "Weitere Datenbank oder JSON-Ordner hinzufügen"],
        ["delete", "🗑️ Treiber löschen", "Diesen Treiber aus der config.json entfernen"]
    ];

    const actionDT = new DataTable("driver_actions", actionRows, "id");
    const actionTable = new InfoUITable("driver_action_menu", `Aktionen für: ${driver.name}`);
    actionTable.add_col("aktion", "Bereich");
    actionTable.add_col("beschreibung", "Beschreibung");
    actionTable.set_dataTable(actionDT);

    actionTable.on("row-edit", async () => {
        const selected = actionDT.getObject(actionTable.activeRowIdx + 1);
        if (!selected) return;

        if (selected.id === "edit") {
            await openDriverForm(driver);
        } else if (selected.id === "new") {
            await openDriverForm(null);
        } else if (selected.id === "delete") {
            await deleteDriver(driver);
        } else if (selected.id === "schema") {
            ui.showNotification("info", `Schema-Manager für '${driver.id}' wird im nächsten Schritt ergänzt.`);
        } else if (selected.id === "explore") {
            ui.showNotification("info", `Daten-Explorer für '${driver.id}' wird im nächsten Schritt ergänzt.`);
        }
    });

    const col1 = new UiColumn(`Treiber: ${driver.name}`, 1);
    col1.addComponent(actionTable);
    ui.addColumn(col1);
}

/**
 * Öffnet in der nächsten Spalte ein Formular zum Anlegen oder Bearbeiten eines Treibers.
 * Sperrt während der Bearbeitung die config.json auf dem Server.
 * @param {DriverConfig|null} driver
 */
async function openDriverForm(driver) {
    const isEdit = Boolean(driver);

    // Server-Lock auf config.json anfordern, damit niemand gleichzeitig überschreibt
    const lockOk = await sync.lockRecords("APP", "config.json", ["config.json"]);
    if (!lockOk) {
        ui.showNotification("error", "config.json wird gerade von einem anderen Benutzer bearbeitet!");
        return;
    }

    const formTitle = isEdit ? `Treiber bearbeiten: ${driver?.id}` : "Neuen Daten-Treiber anlegen";
    const form = new InfoUIForm("driver_edit_form", formTitle);
    //form.setTableMeta("APP", "config.json");

    // Felder exakt nach InfoUIForm.add_field(field_name, label, ui_element, position, action_function)
    form.add_field("id", "Treiber-ID (z. B. main_db)", "text", "1:1");
    form.add_field("name", "Anzeigename", "text", "2:1");
    form.add_field("type", "Typ (SQLITE | FIREBIRD | FILES)", "text", "3:1");
    form.add_field("connectionString", "Connection-String / Pfad", "text", "4:1");

    // Buttons als eigene Form-Felder (Enter oder Klick feuert das entsprechende Event)
    form.add_field("btn_save", "💾 Speichern", "button", "5:1", "save-driver");
    form.add_field("btn_cancel", "✖ Abbrechen", "button", "5:2", "cancel-driver");

    // Formular mit DataTable befüllen (1 Zeile für den zu bearbeitenden/neuen Treiber)
    const initialRow = isEdit && driver
        ? [driver.id, driver.name, driver.type, driver.connectionString]
        : [getGSID("drv_"), "", "FIREBIRD", "firebird://SYSDBA:masterkey@127.0.0.1:3050/C:/daten/app.fdb"];

    const formDT = new DataTable("driver_form_data", [
        ["id", "name", "type", "connectionString"],
        initialRow
    ], "id");
    //form.set_dataTable(formDT, 0);

    // Event: Speichern
    form.on("save-driver", async () => {
        const edited = formDT.getObject(1);
        const cleanId = String(edited?.id || "").trim();
        const cleanName = String(edited?.name || "").trim();
        const cleanType = /** @type {any} */ (String(edited?.type || "SQLITE").trim().toUpperCase());
        const cleanConn = String(edited?.connectionString || "").trim();

        if (!cleanId || !cleanName || !cleanConn) {
            ui.showNotification("error", "Bitte ID, Anzeigename und Connection-String ausfüllen!");
            return;
        }

        if (!["SQLITE", "FIREBIRD", "FILES", "POSTGRES", "MYSQL", "MONGODB"].includes(cleanType)) {
            ui.showNotification("error", `Unbekannter Treiber-Typ: ${cleanType}`);
            return;
        }

        await loadAppConfig();
        const nextDrivers = [...(appConfig.drivers || [])];
        const idx = nextDrivers.findIndex((d) => d.id === cleanId);

        /** @type {DriverConfig} */
        const entry = {
            id: cleanId,
            name: cleanName,
            type: cleanType,
            connectionString: cleanConn
        };

        if (idx >= 0) {
            nextDrivers[idx] = entry;
        } else {
            nextDrivers.push(entry);
        }

        const nextConfig = {
            ...appConfig,
            drivers: nextDrivers,
            defaultDriverId: appConfig.defaultDriverId || cleanId
        };

        const ok = await saveAppConfig(nextConfig);
        await sync.releaseAllMyLocks();

        if (ok) {
            ui.showNotification("success", `Treiber '${cleanName}' (${cleanType}) gespeichert!`);
            ui.switchFocus(0, 0);
            await refreshDriverOverview();
            openDriverMenuColumn(entry);
        }
    });

    // Event: Abbrechen
    form.on("cancel-driver", async () => {
        await sync.releaseAllMyLocks();
        ui.switchFocus(0, 0);
        ui.addColumn(new UiColumn("Abgebrochen", 1));
        ui.switchFocus(0, 0);
    });

    const targetColIdx = isEdit ? 2 : 1;
    const colForm = new UiColumn(formTitle, targetColIdx);
    colForm.addComponent(form);
    ui.addColumn(colForm);
}

/**
 * Löscht einen Treiber aus der config.json.
 * @param {DriverConfig} driver
 */
async function deleteDriver(driver) {
    const lockOk = await sync.lockRecords("APP", "config.json", ["config.json"]);
    if (!lockOk) {
        ui.showNotification("error", "config.json ist aktuell gesperrt!");
        return;
    }

    await loadAppConfig();
    const remaining = (appConfig.drivers || []).filter((d) => d.id !== driver.id);
    const nextDefault = appConfig.defaultDriverId === driver.id
        ? (remaining[0]?.id || null)
        : appConfig.defaultDriverId;

    const ok = await saveAppConfig({
        ...appConfig,
        drivers: remaining,
        defaultDriverId: nextDefault
    });

    await sync.releaseAllMyLocks();

    if (ok) {
        ui.showNotification("success", `Treiber '${driver.name}' wurde entfernt.`);
        ui.switchFocus(0, 0);
        await refreshDriverOverview();
    }
}

// =========================================================================
// 4. WEBSOCKET-VERBINDUNG STARTEN
// =========================================================================
sync.connect();
