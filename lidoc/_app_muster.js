// @ts-check
import { DataTable, getGSID } from "./infodata.js";
import {
    UiController,
    UiColumn,
    InfoUITable,
    InfoUIForm,
    RealtimeSync,
    InfoRouter
} from "./infoui.js";

// =============================================
//  Typen
// --------

/**
 * DatenTypen vom Schema
 * @import { ClientServerMessage } from "./infodata.js"
 */


/**
 * @typedef {Object} Kunde
 * @property {string} gsid - Eindeutige ID
 * @property {string} name - Name des Kunden
 * @property {string} city - Stadt des Kunden
 */

const Kunde_cols = ["gsid", "name", "city"];
const Kunde_unique = "gsid";

// =========================================================================
// 1. KERN-INSTANZEN INITIALISIEREN
// =========================================================================
const appContainer = document.getElementById("app");
if (!appContainer) throw new Error("Container #app nicht gefunden!");

const ui = new UiController(appContainer);
const sync = new RealtimeSync("ws://localhost:3000/socket", ui);
const router = new InfoRouter();

// =========================================================================
// 2. BEISPIEL-VIEW: KUNDENVERWALTUNG (Master-Tabelle + Detail-Formular)
// =========================================================================
const DRIVER_ID = "lokale_db";
const TABLE_NAME = "customers";

/** @type {DataTable<Kunde>|null} */
let kundenDataTable = null;

// Tabelle in Spalte 1 konfigurieren
const kundenTabelle = new InfoUITable("customers_grid", "Kundenliste");
kundenTabelle.setTableMeta(DRIVER_ID, TABLE_NAME);
kundenTabelle.add_col("name", "Kundenname");
kundenTabelle.add_col("city", "Stadt");

// Formular in Spalte 2 konfigurieren
const kundenForm = new InfoUIForm("customers_form", "Kunde bearbeiten");
kundenForm.add_field("name", "Kundenname", "input_text");
kundenForm.add_field("city", "Stadt", "input_text");
kundenForm.add_field("btn_save", "Speichern", "button", -1, "save-kunde");
kundenForm.add_field("btn_cancel", "Abbrechen", "button", -1, "cancel-kunde");

// Spalten anlegen (Titel, Spalten-Index)
const spalteListe = new UiColumn("Kunden", 0);
spalteListe.addComponent(kundenTabelle);

const spalteDetail = new UiColumn("Details", 1);
spalteDetail.addComponent(kundenForm);

// =========================================================================
// 3. DATEN LADEN & LIVE-SYNCHRONISATION
// =========================================================================
async function loadKunden() {
    try {
        const res = await sync.requestData({
            [TABLE_NAME]: {
                driver: DRIVER_ID,
                table: TABLE_NAME,
                cols: Kunde_cols,
                sort: ["name ASC"]
            }
        });

        const rows = res.table_objects?.[TABLE_NAME]?.rows;
        if (rows) {
            kundenDataTable = new DataTable(TABLE_NAME, rows, Kunde_unique);

            // locksTable einmalig mitgeben -> set_dataTable rendert & aktualisiert Locks in einem Zug
            kundenTabelle.locksTable = sync.locksTable;
            kundenTabelle.set_dataTable(kundenDataTable);
        }
    } catch (err) {
        ui.showNotification("error", err instanceof Error ? err.message : "Fehler beim Laden der Kunden.");
    }
}


// Live-Updates vom Server verarbeiten
sync.on("on-init", () => {
    kundenTabelle.locksTable = sync.locksTable;
    loadKunden();
});

sync.on("on-lock-update", () => {
    kundenTabelle.updateLockVisuals(sync.locksTable);
});

sync.on("on-data-changed", (/** @type {ClientServerMessage} */ msg) => {
    if (msg.table_objects?.[TABLE_NAME]) {
        loadKunden();
    }
});

sync.on("on-delete", (/** @type {ClientServerMessage} */ msg) => {
    if (msg.table_objects?.[TABLE_NAME]) {
        loadKunden();
    }
});

// =========================================================================
// 4. INTERAKTIONEN: SPERREN -> BEARBEITEN -> SPEICHERN / ABBRECHEN
// =========================================================================

// Zeile zur Bearbeitung öffnen (inkl. Server-Lock)
kundenTabelle.on("row-edit", async () => {
    if (!kundenDataTable) return;

    const kunde = kundenDataTable.getObject(kundenTabelle.activeRowIdx + 1);
    if (!kunde) return;

    // 1. Sperre auf dem Server anfordern
    const lockStatus = await sync.lockRecords({
        [TABLE_NAME]: {
            driver: DRIVER_ID,
            table: TABLE_NAME,
            id_name: Kunde_unique,
            rows: [[Kunde_unique], [kunde.gsid]]
        }
    });

    if (lockStatus.hasErrors) return;

    // 2. Typisiertes Kunden-Objekt an das Formular übergeben & Spalte 2 öffnen
    kundenForm.set_dataObject({ ...kunde });
    ui.addColumn(spalteDetail);
});

// Neuen Datensatz anlegen (ohne Server-Lock, Client vergibt GSID)
async function createNewKunde() {
    await sync.releaseAllMyLocks();
    /** @type {Kunde} */
    const neuerKunde = { gsid: getGSID(), name: "", city: "" };
    kundenForm.set_dataObject(neuerKunde);
    ui.addColumn(spalteDetail);
}

// Speichern-Button im Detail-Formular
kundenForm.on("save-kunde", async () => {
    if (!kundenForm.dataObject) return;

    const values = kundenForm.getValues();
    if (!values) return;

    /** @type {Kunde} */
    const zuSpeichern = {
        gsid: kundenForm.dataObject.gsid || getGSID(),
        name: String(values.name || ""),
        city: String(values.city || "")
    };

    const saveResult = await sync.saveWithLocks({
        [TABLE_NAME]: {
            driver: DRIVER_ID,
            table: TABLE_NAME,
            id_name: Kunde_unique,
            rows: [
                Kunde_cols,
                [zuSpeichern.gsid, zuSpeichern.name, zuSpeichern.city]
            ]
        }
    });

    if (!saveResult.hasErrors) {
        ui.switchFocus(0, 0);
        ui.addColumn(spalteListe);
        await loadKunden();
    }
});

// Abbrechen-Button im Detail-Formular
kundenForm.on("cancel-kunde", async () => {
    await sync.releaseAllMyLocks();
    ui.switchFocus(0, 0);
    ui.addColumn(spalteListe);
});

// =========================================================================
// 5. HASH-ROUTING & VERBINDUNG STARTEN
// =========================================================================
window.addEventListener("hashchange", async () => {
    await sync.releaseAllMyLocks();
    const hashData = router.get_hashData();
    console.log("Hash gewechselt:", hashData);
});

ui.addColumn(spalteListe);
sync.connect();
