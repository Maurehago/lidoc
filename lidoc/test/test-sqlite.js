// @ts-check
import { SQLiteDriver } from "../db-sqlite.js";
import { Schema } from "../infoschema.js";


// Connection-String an deine lokale/entfernte .fdb anpassen
// const CONN_STR = JSON.stringify({
//     host: "127.0.0.1",
//     port: 3050,
//     database: "L:/Datenbank/fb500/kunde/BSF500.FDB",
//     user: "SYSDBA",
//     password: "masterkey",
//     lowercase_keys: true,
//     pageSize: 4096,
//     authPlugins: ["Srp256", "Srp"]
// });

const CONN_STR = "L:/Datenbank/sqlite/test.db";
const DRIVER_ID = "sqlite_test";

async function runTests() {
    const driver = new SQLiteDriver(DRIVER_ID, "SQlite Test-DB", CONN_STR);
    //console.log("Options: ", driver.options);

    try {
        //console.log("1. Verbinde mit SQLite...");
        //await driver.connect();
        console.log("   -> Verbindung steht!");

        console.log("2. Teste Schema-Migration (Testtabelle anlegen)...");
        //const testSchema = new Schema(DRIVER_ID, "TestSchema");
        const testSchema = new Schema(DRIVER_ID);
        testSchema.addProperty("test_kunden", "id", { prop_type: "integer", min: 1, max: 1 });
        testSchema.addProperty("test_kunden", "name", { prop_type: "string", min: 1, max: 1 });
        testSchema.addProperty("test_kunden", "city", { prop_type: "string", min: 0, max: 1, default: "Wien" });
        testSchema.setDataType({ name: "test_kunden", art: "object", id: "id" });

        const migResult = await driver.migrateSchema(testSchema);
        console.log("   -> Ausgeführte DDL-Statements:", migResult.statements);

        console.log("3. Teste saveRows (Insert & Update)...");
        await driver.saveRows({
            test_kunden: {
                driver: DRIVER_ID,
                table: "test_kunden",
                id_name: "id",
                rows: [
                    ["id", "name", "city"],
                    [1, "Muster GmbH", "Yspertal"],
                    [2, "Alpen Tech", "Linz"]
                ]
            }
        }, DRIVER_ID);
        console.log("   -> Datensätze gespeichert.");

        console.log("4. Teste getRows & sys_tables_menu...");
        const menu = await driver.getRows({ driver: DRIVER_ID, table: "sys_tables_menu" });
        console.log("   -> Tabellen im System-Menü:", menu);

        const rows = await driver.getRows({
            driver: DRIVER_ID,
            table: "test_kunden",
            cols: ["id", "name", "city"],
            sort: ["name ASC"],
            limit: 10,
            page: 1
        });
        console.log("   -> Geladene Zeilen:", rows);

        console.log("5. Teste getSchema (Introspektion)...");
        const readSchema = await driver.extractTableToSchema(testSchema, "test_kunden");
        // console.log("   -> Gefundene DataTypes:", readSchema.dataTypes.findAll({ art: "object" }));

        console.log("6. Teste deleteRows...");
        await driver.deleteRows({
            test_kunden: {
                driver: DRIVER_ID,
                table: "test_kunden",
                id_name: "id",
                rows: [["id"], [1], [2]]
            }
        }, DRIVER_ID);
        console.log("   -> Testdatensätze wieder gelöscht.");

    } catch (err) {
        console.error("Test fehlgeschlagen:", err);
    } finally {
        //await driver.disconnect();
        console.log("7. Verbindung getrennt.");
    }
}

runTests();
