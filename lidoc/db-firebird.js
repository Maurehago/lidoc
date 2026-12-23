// =================================
//   FIREBIRD DATENBANK TREIBER
// =================================
// @ts-check

// @ts-ignore - Falls @types/node-firebird nicht installiert ist
import Firebird from "node-firebird";
import { DBDriver } from "./db-driver.js";
import { Schema } from "./infoschema.js";

/** @import {DataRows, QuestObject, TableObject, SQLQuery} from "./infodata.js" */
/** @import {PropertyType} from "./infoschema.js" */

/**
 * Firebird-Datenbanktreiber konform zum zentralen Server-Proxy-Protokoll.
 * @extends DBDriver
 */
export class FirebirdDriver extends DBDriver {
    /**
     * @param {string} id - Eindeutige ID des Treibers im Gesamtsystem
     * @param {string} name - Menschenlesbarer Anzeigename
     * @param {string} connectionString - URL (firebird://user:pass@host:3050/pfad.fdb) oder JSON-Config
     */
    constructor(id, name, connectionString) {
        super();
        this.id = id;
        this.type = "FIREBIRD";
        this.name = name;
        this.tableNameRegex = /^(?!rdb\$|mon\$|sec\$)[a-z_][a-z0-9_]*$/i;
        this.options = this.#parseConnectionString(connectionString);
        /** @type {any} */
        this.db = null;
    }

    /**
     * Zerlegt den ConnectionString in node-firebird Verbindungsoptionen.
     * @param {string} connStr
     * @returns {Object<string, any>}
     */
    #parseConnectionString(connStr) {
        if (!connStr) {
            throw new Error("FirebirdDriver: Kein connectionString angegeben.");
        }

        const trimmed = connStr.trim();
        if (trimmed.startsWith("{")) {
            return JSON.parse(trimmed);
        }

        const url = new URL(trimmed);
        let dbPath = decodeURIComponent(url.pathname);
        if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(dbPath)) {
            dbPath = dbPath.slice(1);
        }

        return {
            host: url.hostname || "127.0.0.1",
            port: url.port ? Number(url.port) : 3050,
            database: dbPath,
            user: decodeURIComponent(url.username || "SYSDBA"),
            password: decodeURIComponent(url.password || "masterkey"),
            lowercase_keys: true,
            pageSize: 4096,
            authPlugins: ["Srp256", "Srp"] // sonnst kommt unexpectet Database Fehler
        };
    }

    /**
     * Baut die Verbindung zur Firebird-Datenbank auf.
     * @returns {Promise<any>}
     */
    connect() {
        if (this.db) return Promise.resolve(this.db);

        return new Promise((resolve, reject) => {
            Firebird.attach(this.options, (/** @type {any} */ err, /** @type {any} */ db) => {
                if (err) {
                    reject(new Error(`Firebird-Verbindung fehlgeschlagen: ${err.message}`));
                    return;
                }
                this.db = db;
                resolve(db);
            });
        });
    }

    /**
     * Trennt die bestehende Datenbankverbindung sauber.
     * @returns {Promise<void>}
     */
    async disconnect() {
        if (!this.db) return;
        const db = this.db;
        this.db = null;
        return new Promise((resolve) => {
            db.detach(() => resolve());
        });
    }

    /**
     * Hilfsmethode: Führt ein SQL-Statement auf einer Connection oder Transaktion aus.
     * @param {any} target - db-Instanz oder transaction-Objekt
     * @param {string} sql
     * @param {Array<any>} [params]
     * @returns {Promise<Array<Object<string, any>>>}
     */
    #query(target, sql, params = []) {
        return new Promise((resolve, reject) => {
            target.query(sql, params, (/** @type {any} */ err, /** @type {any} */ result) => {
                if (err) {
                    reject(err);
                    return;
                }
                resolve(Array.isArray(result) ? result : []);
            });
        });
    }

    /**
     * Hilfsmethode: Kapselt eine Firebird-Transaktion mit automatischem Commit/Rollback.
     * @template T
     * @param {(tx: any) => Promise<T>} callback
     * @returns {Promise<T>}
     */
    async #withTransaction(callback) {
        const db = await this.connect();

        return new Promise((resolve, reject) => {
            db.transaction(Firebird.ISOLATION_READ_COMMITTED, async (/** @type {any} */ err, /** @type {any} */ tx) => {
                if (err) {
                    reject(err);
                    return;
                }
                try {
                    const result = await callback(tx);
                    tx.commit((/** @type {any} */ commitErr) => {
                        if (commitErr) {
                            tx.rollback(() => reject(commitErr));
                            return;
                        }
                        resolve(result);
                    });
                } catch (execErr) {
                    tx.rollback(() => reject(execErr));
                }
            });
        });
    }

    /**
     * Überschreibt buildSelectStatement aus DBDriver für Firebird-Paginierung (ROWS x TO y).
     * @param {QuestObject} config
     * @returns {SQLQuery}
     */
    buildSelectStatement(config) {
        const { limit, page, ...cleanConfig } = config;
        const base = super.buildSelectStatement(cleanConfig);

        if (typeof limit === "number" && limit > 0) {
            const currentPage = (typeof page === "number" && page > 1) ? page : 1;
            const startRow = (currentPage - 1) * limit + 1;
            const endRow = startRow + limit - 1;
            base.sql += ` ROWS ${startRow} TO ${endRow}`;
        }

        return base;
    }

    /**
     * Liest aus einer Tabelle Datensätze mit flexiblen Filtern und Sortierung.
     * Unterstützt die virtuelle Tabelle 'sys_tables_menu' zur Systemabfrage.
     * @param {QuestObject} [quest_object] - Optionale Abfrage der Daten
     * @returns {Promise<DataRows>} [Spaltennamen, ...Datenzeilen]
     */
    async getRows(quest_object) {
        if (typeof quest_object !== "object" || !quest_object) {
            throw new Error("no QuestObject!");
        }

        const db = await this.connect();

        // SONDERFALL: Virtuelle System-Menü-Tabelle abfangen
        if (quest_object.table === "sys_tables_menu") {
            const sysSql = `
                SELECT TRIM(RDB$RELATION_NAME) AS table_name
                FROM RDB$RELATIONS
                WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
                  AND RDB$VIEW_BLR IS NULL
                  AND TRIM(RDB$RELATION_NAME) NOT LIKE '\\_%' ESCAPE '\\'
                ORDER BY 1
            `;
            const rows = await this.#query(db, sysSql);
            /** @type {DataRows} */
            const menuRows = [
                ["ID", "Tabelle", "Beschreibung"],
                ...rows.map((r) => {
                    const tName = String(r.table_name || "").toLowerCase();
                    return [tName, `${tName}`, `Daten-Entität aus ${this.name}`];
                })
            ];
            return menuRows;
        }

        const baseTable = String(quest_object.table || "").trim().split(/\s+/)[0];
        if (!this.tableNameRegex.test(baseTable)) {
            throw new Error("Table not allowed!");
        }

        const sqlObj = this.buildSelectStatement(quest_object);
        const records = await this.#query(db, sqlObj.sql, sqlObj.params);

        /** @type {string[]} */
        let headers = [];
        if (records.length > 0) {
            headers = Object.keys(records[0]);
        } else if (Array.isArray(quest_object.cols) && quest_object.cols.length > 0) {
            headers = quest_object.cols.map((c) => {
                const parts = c.split(/\s+AS\s+/i);
                const colExpr = parts[parts.length - 1].trim();
                return colExpr.includes(".") ? colExpr.split(".")[1] : colExpr;
            });
        } else {
            const colSql = `
                SELECT LOWER(TRIM(RDB$FIELD_NAME)) AS col_name
                FROM RDB$RELATION_FIELDS
                WHERE UPPER(TRIM(RDB$RELATION_NAME)) = UPPER(?)
                ORDER BY RDB$FIELD_POSITION
            `;
            const colRows = await this.#query(db, colSql, [baseTable]);
            headers = colRows.map((c) => String(c.col_name));
        }

        const dataRows = records.map((rec) =>
            headers.map((h) => (rec[h] === undefined ? null : rec[h]))
        );

        return [headers, ...dataRows];
    }


    /**
     * Hilfsmethode: Ermittelt die Primärschlüssel-Spalten einer Tabelle über die Systemtabellen.
     * @param {any} target - db-Instanz oder transaction-Objekt
     * @param {string} tableName
     * @returns {Promise<string[]>}
     */
    async #getPrimaryKeyColumns(target, tableName) {
        const pkSql = `
            SELECT LOWER(TRIM(seg.RDB$FIELD_NAME)) AS col_name
            FROM RDB$RELATION_CONSTRAINTS rc
            JOIN RDB$INDEX_SEGMENTS seg ON rc.RDB$INDEX_NAME = seg.RDB$INDEX_NAME
            WHERE rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY'
              AND UPPER(TRIM(rc.RDB$RELATION_NAME)) = UPPER(?)
            ORDER BY seg.RDB$FIELD_POSITION
        `;
        const rows = await this.#query(target, pkSql, [tableName]);
        return rows.map((r) => String(r.col_name));
    }

    /**
     * Speichert oder aktualisiert die Daten eines Table-Objekts in der Datenbank.
     * @param {Object<string, TableObject>} tables
     * @param {string} driver_id
     * @returns {Promise<boolean>}
     */
    async saveRows(tables, driver_id) {
        if (typeof tables !== "object" || !tables) {
            throw new Error("no TableObject!");
        }

        const tableNames = Object.keys(tables);
        if (tableNames.length === 0) return true;

        const colRegex = /^[a-z_][a-z0-9_]*$/i;

        return this.#withTransaction(async (tx) => {
            for (const tableName of tableNames) {
                const tableObj = tables[tableName];
                if (!tableObj || tableObj.driver !== driver_id) continue;

                if (!this.tableNameRegex.test(tableName)) {
                    throw new Error(`Table '${tableName}' not allowed!`);
                }

                const rows = tableObj.rows;
                if (!Array.isArray(rows) || rows.length < 2) continue;

                const headers = rows[0].map((h) => String(h).trim().toLowerCase());
                for (const col of headers) {
                    if (!colRegex.test(col)) {
                        throw new Error(`Invalid column name '${col}'!`);
                    }
                }

                const pkCols = await this.#getPrimaryKeyColumns(tx, tableName);
                const pkIndices = pkCols.map((pk) => headers.indexOf(pk));

                const colList = headers.join(", ");
                const placeholders = headers.map(() => "?").join(", ");

                for (let i = 1; i < rows.length; i++) {
                    const row = rows[i];
                    if (!Array.isArray(row) || row.length === 0) continue;

                    const values = headers.map((_, idx) => (row[idx] === undefined ? null : row[idx]));

                    const hasFullPk =
                        pkCols.length > 0 &&
                        pkIndices.every(
                            (idx) =>
                                idx !== -1 &&
                                row[idx] !== undefined &&
                                row[idx] !== null &&
                                row[idx] !== ""
                        );

                    /** @type {string} */
                    let sql;
                    if (hasFullPk) {
                        sql = `UPDATE OR INSERT INTO ${tableName} (${colList}) VALUES (${placeholders}) MATCHING (${pkCols.join(", ")})`;
                    } else {
                        sql = `INSERT INTO ${tableName} (${colList}) VALUES (${placeholders})`;
                    }

                    await this.#query(tx, sql, values);
                }
            }

            return true;
        });
    }

    /**
     * Löscht Datensätze der angegebenen Tabellen anhand ihrer Primärschlüssel.
     * @param {Object<string, TableObject>} tables
     * @param {string} driver_id
     * @returns {Promise<boolean>}
     */
    async deleteRows(tables, driver_id) {
        if (typeof tables !== "object" || !tables) {
            throw new Error("no TableObject!");
        }

        const tableNames = Object.keys(tables);
        if (tableNames.length === 0) return true;

        return this.#withTransaction(async (tx) => {
            for (const tableName of tableNames) {
                const tableObj = tables[tableName];
                if (!tableObj || tableObj.driver !== driver_id) continue;

                if (!this.tableNameRegex.test(tableName)) {
                    throw new Error(`Table '${tableName}' not allowed!`);
                }

                const rows = tableObj.rows;
                if (!Array.isArray(rows) || rows.length < 2) continue;

                const headers = rows[0].map((h) => String(h).trim().toLowerCase());
                const pkCols = await this.#getPrimaryKeyColumns(tx, tableName);

                if (pkCols.length === 0) {
                    throw new Error(`Table '${tableName}' has no primary key for safe deletion!`);
                }

                const pkIndices = pkCols.map((pk) => {
                    const idx = headers.indexOf(pk);
                    if (idx === -1) {
                        throw new Error(`Missing primary key column '${pk}' in delete payload!`);
                    }
                    return idx;
                });

                const whereClause = pkCols.map((pk) => `${pk} = ?`).join(" AND ");
                const sql = `DELETE FROM ${tableName} WHERE ${whereClause}`;

                for (let i = 1; i < rows.length; i++) {
                    const row = rows[i];
                    if (!Array.isArray(row) || row.length === 0) continue;

                    const params = pkIndices.map((idx, pIdx) => {
                        const val = row[idx];
                        if (val === undefined || val === null) {
                            throw new Error(`Missing primary key value for '${pkCols[pIdx]}'!`);
                        }
                        return val;
                    });

                    await this.#query(tx, sql, params);
                }
            }

            return true;
        });
    }

    /**
     * Hilfsmethode: Übersetzt Firebird-System-Typcodes in Framework-Datentypen (prop_type).
     * @param {number} fieldType - RDB$FIELD_TYPE
     * @param {number|null} subType - RDB$FIELD_SUB_TYPE
     * @param {number|null} scale - RDB$FIELD_SCALE
     * @returns {string}
     */
    #mapFirebirdToSchemaType(fieldType, subType, scale) {
        const hasDecimals = typeof scale === "number" && scale < 0;

        switch (fieldType) {
            case 7:  // SMALLINT
            case 8:  // INTEGER
            case 16: // BIGINT / NUMERIC / DECIMAL
                if (subType === 1 || subType === 2 || hasDecimals) {
                    return "number";
                }
                return "integer";
            case 10: // FLOAT
            case 27: // DOUBLE PRECISION
                return "number";
            case 23: // BOOLEAN (ab Firebird 3.0)
                return "boolean";
            case 12: // DATE
            case 13: // TIME
            case 35: // TIMESTAMP
                return "date";
            case 261: // BLOB
                return subType === 1 ? "string" : "blob";
            case 14: // CHAR
            case 37: // VARCHAR
            default:
                return "string";
        }
    }

    /**
     * Liest Metadaten einer einzelnen Tabelle aus Firebird und trägt sie in das Schema ein.
     * @param {Schema} schema
     * @param {string} tableName
     * @returns {Promise<void>}
     */
    async extractTableToSchema(schema, tableName) {
        if (!this.tableNameRegex.test(tableName)) {
            throw new Error(`Table '${tableName}' not allowed!`);
        }

        const db = await this.connect();
        const normalizedTable = tableName.toLowerCase();

        // 1. Primärschlüssel ermitteln
        const pkCols = await this.#getPrimaryKeyColumns(db, tableName);
        const pkSet = new Set(pkCols);

        // 2. Spalten und Datentypen auslesen
        const colsSql = `
            SELECT
                LOWER(TRIM(rf.RDB$FIELD_NAME)) AS col_name,
                rf.RDB$NULL_FLAG AS null_flag,
                rf.RDB$DEFAULT_SOURCE AS default_src,
                f.RDB$FIELD_TYPE AS field_type,
                f.RDB$FIELD_SUB_TYPE AS sub_type,
                f.RDB$FIELD_SCALE AS field_scale
            FROM RDB$RELATION_FIELDS rf
            JOIN RDB$FIELDS f ON rf.RDB$FIELD_SOURCE = f.RDB$FIELD_NAME
            WHERE UPPER(TRIM(rf.RDB$RELATION_NAME)) = UPPER(?)
            ORDER BY rf.RDB$FIELD_POSITION
        `;
        const colRows = await this.#query(db, colsSql, [tableName]);
        if (!colRows || colRows.length === 0) return;

        for (const col of colRows) {
            const colName = String(col.col_name);
            const mappedType = this.#mapFirebirdToSchemaType(
                Number(col.field_type),
                col.sub_type !== null ? Number(col.sub_type) : null,
                col.field_scale !== null ? Number(col.field_scale) : null
            );

            // Default-Wert bereinigen (Firebird liefert z. B. "DEFAULT 'abc'" oder "DEFAULT 0")
            /** @type {any} */
            let defaultVal = undefined;
            if (typeof col.default_src === "string" && col.default_src.trim() !== "") {
                let rawDef = col.default_src.trim().replace(/^DEFAULT\s+/i, "").trim();
                if (rawDef.startsWith("'") && rawDef.endsWith("'")) {
                    rawDef = rawDef.slice(1, -1);
                }
                defaultVal = rawDef;
            }

            schema.addProperty(normalizedTable, colName, {
                prop_type: mappedType,
                min: col.null_flag === 1 || pkSet.has(colName) ? 1 : 0,
                max: 1,
                default: defaultVal
            });
        }

        // 3. Primary Key beim DataType hinterlegen (wie in SQLiteDriver)
        schema.setDataType({
            name: normalizedTable,
            art: "object",
            id: pkCols.length === 1 ? pkCols[0] : pkCols
        });

        // 4. Fremdschlüssel ermitteln und gruppieren
        const fkSql = `
            SELECT
                LOWER(TRIM(rc.RDB$CONSTRAINT_NAME)) AS fk_name,
                LOWER(TRIM(seg.RDB$FIELD_NAME)) AS col_name,
                LOWER(TRIM(ref_rc.RDB$RELATION_NAME)) AS ref_table,
                LOWER(TRIM(ref_seg.RDB$FIELD_NAME)) AS ref_col,
                TRIM(refc.RDB$UPDATE_RULE) AS update_rule,
                TRIM(refc.RDB$DELETE_RULE) AS delete_rule
            FROM RDB$RELATION_CONSTRAINTS rc
            JOIN RDB$INDEX_SEGMENTS seg ON rc.RDB$INDEX_NAME = seg.RDB$INDEX_NAME
            JOIN RDB$REF_CONSTRAINTS refc ON rc.RDB$CONSTRAINT_NAME = refc.RDB$CONSTRAINT_NAME
            JOIN RDB$RELATION_CONSTRAINTS ref_rc ON refc.RDB$CONST_NAME_UQ = ref_rc.RDB$CONSTRAINT_NAME
            JOIN RDB$INDEX_SEGMENTS ref_seg ON ref_rc.RDB$INDEX_NAME = ref_seg.RDB$INDEX_NAME
                 AND seg.RDB$FIELD_POSITION = ref_seg.RDB$FIELD_POSITION
            WHERE rc.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY'
              AND UPPER(TRIM(rc.RDB$RELATION_NAME)) = UPPER(?)
            ORDER BY rc.RDB$CONSTRAINT_NAME, seg.RDB$FIELD_POSITION
        `;
        const fkRows = await this.#query(db, fkSql, [tableName]);
        /** @type {Map<string, any>} */
        const fkGroups = new Map();

        for (const fk of fkRows) {
            const fkName = String(fk.fk_name);
            if (!fkGroups.has(fkName)) {
                fkGroups.set(fkName, {
                    name: fkName,
                    object_name: normalizedTable,
                    object_props: [],
                    ref_name: String(fk.ref_table),
                    ref_props: [],
                    on_update: this.#mapSqlAction(String(fk.update_rule || "NO ACTION")),
                    on_delete: this.#mapSqlAction(String(fk.delete_rule || "NO ACTION"))
                });
            }
            const group = fkGroups.get(fkName);
            group.object_props.push(String(fk.col_name));
            group.ref_props.push(String(fk.ref_col));
        }

        for (const refObj of fkGroups.values()) {
            schema.setRef(refObj);
        }
    }

    /**
     * Hilfsfunktion für FK-Aktionen (analog zu SQLiteDriver).
     * @param {string} sqlAction
     * @returns {"NO"|"UPDATE"|"DELETE"|"NULL"|"DEFAULT"}
     */
    #mapSqlAction(sqlAction) {
        const rule = sqlAction.toUpperCase();
        if (rule === "CASCADE") return "DELETE";
        if (rule === "SET NULL") return "NULL";
        if (rule === "SET DEFAULT") return "DEFAULT";
        return "NO";
    }


    /**
     * Extrahiert das vollständige Datenbankschema aller Benutzertabellen.
     * @returns {Promise<Schema>}
     */
    async getSchema() {
        const db = await this.connect();
        const schema = new Schema(this.id);

        const tablesSql = `
            SELECT LOWER(TRIM(RDB$RELATION_NAME)) AS table_name
            FROM RDB$RELATIONS
            WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
              AND RDB$VIEW_BLR IS NULL
              AND TRIM(RDB$RELATION_NAME) NOT LIKE '\\_%' ESCAPE '\\'
            ORDER BY 1
        `;
        const tableRows = await this.#query(db, tablesSql);

        for (const row of tableRows) {
            const tableName = String(row.table_name);
            if (this.tableNameRegex.test(tableName)) {
                await this.extractTableToSchema(schema, tableName);
            }
        }

        return schema;
    }

    /**
     * Hilfsmethode: Übersetzt Framework-Datentypen (prop_type) in Firebird-SQL-Spaltentypen.
     * @param {string} [propType]
     * @param {number} [maxLength]
     * @param {boolean} [isAutoIncrement]
     * @returns {string}
     */
    #mapSchemaToFirebirdDDL(propType, maxLength, isAutoIncrement = false) {
        if (isAutoIncrement) {
            return "INTEGER GENERATED BY DEFAULT AS IDENTITY";
        }

        switch (propType) {
            case "integer":
                return "INTEGER";
            case "number":
                return "DOUBLE PRECISION";
            case "boolean":
                return "BOOLEAN";
            case "date":
                return "TIMESTAMP";
            case "blob":
                return "BLOB SUB_TYPE BINARY";
            case "string":
            default: {
                if (typeof maxLength === "number" && maxLength > 0 && maxLength <= 8000) {
                    return `VARCHAR(${maxLength})`;
                }
                return "VARCHAR(255)";
            }
        }
    }

    /**
     * Generiert das CREATE TABLE Statement für ein Schema-Objekt.
     * @param {Schema} schema
     * @param {string} objectName
     * @returns {string}
     */
    generateCreateTableSQL(schema, objectName) {
        if (!this.tableNameRegex.test(objectName)) {
            throw new Error(`Table '${objectName}' not allowed!`);
        }

        const dataType = schema.getDataType(objectName);
        if (!dataType || dataType.art !== "object") {
            throw new Error(`'${objectName}' ist kein gültiger ObjektTyp im Schema.`);
        }

        const colRegex = /^[a-z_][a-z0-9_]*$/i;
        const props = schema.getObjProperties(objectName);
        /** @type {string[]} */
        const columnDefs = [];
        const pkFields = Array.isArray(dataType.id) ? dataType.id : (dataType.id ? [dataType.id] : []);

        for (const prop of props) {
            const colName = String(prop.name).toLowerCase();
            if (!colRegex.test(colName)) {
                throw new Error(`Invalid column name '${colName}'!`);
            }

            const simpleType = prop.prop_type ? schema.getSimpleType(prop.prop_type) : undefined;
            const isPk = pkFields.includes(colName);
            const isAutoInc = isPk && pkFields.length === 1 && (prop.prop_type === "integer" || prop.prop_type === "number");
            const sqlType = this.#mapSchemaToFirebirdDDL(prop.prop_type, simpleType?.max_length, isAutoInc);

            let colSql = `${colName} ${sqlType}`;
            if ((prop.min ?? 1) >= 1 || isPk) {
                colSql += " NOT NULL";
            }
            if (prop.default !== undefined && !isAutoInc) {
                const defVal = typeof prop.default === "string"
                    ? `'${prop.default.replace(/'/g, "''")}'`
                    : prop.default;
                colSql += ` DEFAULT ${defVal}`;
            }

            columnDefs.push(colSql);
        }

        if (pkFields.length > 0) {
            columnDefs.push(`PRIMARY KEY (${pkFields.join(", ")})`);
        }

        const uniques = schema.uniques.findAll({ object_name: objectName });
        for (const u of uniques) {
            const uCols = Array.isArray(u.object_props) ? u.object_props : [u.object_props];
            columnDefs.push(`UNIQUE (${uCols.join(", ")})`);
        }

        const refs = schema.refs.findAll({ object_name: objectName });
        for (const r of refs) {
            if (!this.tableNameRegex.test(r.ref_name)) continue;
            const fromCols = Array.isArray(r.object_props) ? r.object_props.join(", ") : r.object_props;
            const toCols = Array.isArray(r.ref_props) ? r.ref_props.join(", ") : r.ref_props;
            let fkSql = `FOREIGN KEY (${fromCols}) REFERENCES ${r.ref_name} (${toCols})`;

            if (r.on_delete === "DELETE") fkSql += " ON DELETE CASCADE";
            else if (r.on_delete === "NULL") fkSql += " ON DELETE SET NULL";
            else if (r.on_delete === "DEFAULT") fkSql += " ON DELETE SET DEFAULT";

            if (r.on_update === "UPDATE") fkSql += " ON UPDATE CASCADE";
            else if (r.on_update === "NULL") fkSql += " ON UPDATE SET NULL";
            else if (r.on_update === "DEFAULT") fkSql += " ON UPDATE SET DEFAULT";

            columnDefs.push(fkSql);
        }

        return `CREATE TABLE ${objectName} (\n  ${columnDefs.join(",\n  ")}\n)`;
    }

    /**
     * Migriert die Firebird-Datenbank auf das übergebene Ziel-Schema.
     * @param {Schema} newSchema
     * @param {Object<string, any>} [options]
     * @returns {Promise<Object<string, DataRows>>}
     */
    async migrateSchema(newSchema, options = {}) {
        if (!newSchema || !newSchema.dataTypes) {
            throw new Error("Invalid Schema object!");
        }

        const db = await this.connect();
        const currentSchema = await this.getSchema();
        const colRegex = /^[a-z_][a-z0-9_]*$/i;
        /** @type {string[]} */
        const statements = [];

        const allowDrop = Boolean(options.allowDrop || options.dropRemovedTables);
        const currentObjs = currentSchema.dataTypes.findAll({ art: "object" });
        const targetObjs = newSchema.dataTypes.findAll({ art: "object" });

        const currentObjNames = new Set(currentObjs.map((o) => o.name));
        const newObjNames = new Set(targetObjs.map((o) => o.name));

        for (const obj of targetObjs) {
            const tableName = obj.name;
            if (!this.tableNameRegex.test(tableName)) {
                throw new Error(`Table '${tableName}' not allowed!`);
            }

            if (!currentObjNames.has(tableName)) {
                statements.push(this.generateCreateTableSQL(newSchema, tableName));
            } else {
                const existingProps = new Map(
                    currentSchema.getObjProperties(tableName).map((p) => [p.name, p])
                );
                const targetProps = newSchema.getObjProperties(tableName);
                const targetPropNames = new Set(targetProps.map((p) => p.name));

                for (const prop of targetProps) {
                    if (!colRegex.test(prop.name)) {
                        throw new Error(`Invalid column name '${prop.name}'!`);
                    }
                    if (!existingProps.has(prop.name)) {
                        const simpleType = prop.prop_type ? newSchema.getSimpleType(prop.prop_type) : undefined;
                        const sqlType = this.#mapSchemaToFirebirdDDL(prop.prop_type, simpleType?.max_length, false);
                        statements.push(`ALTER TABLE ${tableName} ADD ${prop.name} ${sqlType}`);
                    }
                }

                if (allowDrop) {
                    for (const existingCol of existingProps.keys()) {
                        if (!targetPropNames.has(existingCol)) {
                            statements.push(`ALTER TABLE ${tableName} DROP ${existingCol}`);
                        }
                    }
                }
            }
        }

        if (allowDrop) {
            for (const existingTable of currentObjNames) {
                if (!newObjNames.has(existingTable)) {
                    statements.push(`DROP TABLE ${existingTable}`);
                }
            }
        }

        if (!options.dryRun) {
            for (const sql of statements) {
                await this.#query(db, sql);
            }
        }

        return {
            statements: [["sql"], ...statements.map((sql) => [sql])]
        };
    }

    /**
     * Alias für migrateSchema zur Kompatibilität mit dem Server-Protokoll.
     * @param {Schema} newSchema
     * @param {Object<string, any>} [options]
     * @returns {Promise<Object<string, DataRows>>}
     */
    async setSchema(newSchema, options = {}) {
        return this.migrateSchema(newSchema, options);
    }
}
