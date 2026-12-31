/**
 * Servicio de datos y suscripción Realtime (postgres_changes) contra Supabase.
 *
 * REGLA FUNDAMENTAL:
 * El inventario NUNCA se guarda ni se lee desde localStorage como fuente de datos.
 * Toda lectura y escritura va directamente a las tablas "inventory" e
 * "inventory_movements" en Supabase.
 * (Solo se permite guardar opcionalmente las credenciales de conexión si el usuario
 * las ingresa en la pantalla de configuración en lugar de editar config.js.)
 */
(function (global) {
  "use strict";

  const CONNECTION_STORAGE_KEY = "amalah_supabase_connection_v1";
  const VALID_PRESENTATIONS = ["piece", "box_tablets", "blister", "dose_ml"];

  function isPlaceholder(val) {
    if (typeof val !== "string") return true;
    const trimmed = val.trim();
    if (!trimmed) return true;
    if (trimmed.includes("PEGA_AQUI")) return true;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) return true;
    return false;
  }

  function isValidHttpUrl(val) {
    if (isPlaceholder(val)) return false;
    try {
      const parsed = new URL(val.trim());
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch (_) {
      return false;
    }
  }

  function isMissingTableError(error) {
    if (!error) return false;
    const code = String(error.code || "");
    const msg = String(error.message || "");
    return (
      code === "PGRST205" ||
      code === "42P01" ||
      /Could not find the table|does not exist/i.test(msg)
    );
  }

  function isMissingColumnError(error, colName) {
    if (!error) return false;
    const code = String(error.code || "");
    const msg = String(error.message || "");
    if (code !== "PGRST204" && code !== "42703" && !/schema cache|column/i.test(msg)) {
      return false;
    }
    if (!colName) return true;
    const re = new RegExp(colName, "i");
    return re.test(msg);
  }

  function loadStoredConnection() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(CONNECTION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && isValidHttpUrl(parsed.url) && !isPlaceholder(parsed.anonKey)) {
        return {
          url: parsed.url.trim().replace(/\/+$/, ""),
          anonKey: parsed.anonKey.trim(),
          source: "ui",
        };
      }
    } catch (_) {
      // Ignorar si storage no está disponible
    }
    return null;
  }

  function saveStoredConnection(url, anonKey) {
    const cleanUrl = String(url || "").trim().replace(/\/+$/, "");
    const cleanKey = String(anonKey || "").trim();
    if (!isValidHttpUrl(cleanUrl)) {
      throw new Error("Ingresa una Project URL válida (ej. https://xxxx.supabase.co).");
    }
    if (isPlaceholder(cleanKey) || cleanKey.length < 10) {
      throw new Error("Ingresa una SUPABASE_ANON_KEY válida.");
    }
    try {
      global.localStorage &&
        global.localStorage.setItem(
          CONNECTION_STORAGE_KEY,
          JSON.stringify({ url: cleanUrl, anonKey: cleanKey })
        );
    } catch (_) {
      // Si el navegador bloquea storage, se usa solo en memoria para la sesión
    }
    return { url: cleanUrl, anonKey: cleanKey, source: "ui" };
  }

  function clearStoredConnection() {
    try {
      global.localStorage && global.localStorage.removeItem(CONNECTION_STORAGE_KEY);
    } catch (_) {
      // Ignorar
    }
  }

  function resolveConfig() {
    const fileCfg = global.AMALAH_CONFIG || {};
    const tableName = fileCfg.TABLE_NAME || "inventory";
    const movementsTableName = fileCfg.MOVEMENTS_TABLE_NAME || "inventory_movements";
    const batchesTableName = fileCfg.BATCHES_TABLE_NAME || "inventory_batches";

    if (isValidHttpUrl(fileCfg.SUPABASE_URL) && !isPlaceholder(fileCfg.SUPABASE_ANON_KEY)) {
      return {
        configured: true,
        url: fileCfg.SUPABASE_URL.trim().replace(/\/+$/, ""),
        anonKey: fileCfg.SUPABASE_ANON_KEY.trim(),
        tableName,
        movementsTableName,
        batchesTableName,
        source: "config.js",
      };
    }

    const stored = loadStoredConnection();
    if (stored) {
      return {
        configured: true,
        url: stored.url,
        anonKey: stored.anonKey,
        tableName,
        movementsTableName,
        batchesTableName,
        source: "ui",
      };
    }

    return {
      configured: false,
      url: "",
      anonKey: "",
      tableName,
      movementsTableName,
      batchesTableName,
      source: "none",
    };
  }

  function normalizeRow(row) {
    if (!row || typeof row !== "object") return null;
    const unitsPerBox = Math.max(1, parseInt(row.units_per_box, 10) || 1);
    const minStockAlert = Math.max(0, parseInt(row.min_stock_alert, 10) || 0);
    const stockUnits = Math.max(0, parseInt(row.stock_units, 10) || 0);
    const boxCost = Number.isFinite(Number(row.box_cost)) ? Number(row.box_cost) : 0;
    const unitPrice = Number.isFinite(Number(row.unit_price)) ? Number(row.unit_price) : 0;
    const rawPresentation = typeof row.presentation === "string" ? row.presentation.trim() : "";
    const presentation = VALID_PRESENTATIONS.includes(rawPresentation)
      ? rawPresentation
      : unitsPerBox > 1
      ? "box_tablets"
      : "piece";

    const activeIngredient =
      typeof row.active_ingredient === "string" && row.active_ingredient.trim()
        ? row.active_ingredient.trim()
        : null;

    return {
      id: row.id,
      name: String(row.name || "").trim(),
      active_ingredient: activeIngredient,
      barcode: row.barcode ? String(row.barcode).trim() : null,
      presentation,
      units_per_box: unitsPerBox,
      min_stock_alert: minStockAlert,
      box_cost: boxCost,
      unit_price: unitPrice,
      stock_units: stockUnits,
      lot: row.lot ? String(row.lot).trim() : null,
      expiration_date: row.expiration_date ? String(row.expiration_date).slice(0, 10) : null,
      updated_at: row.updated_at || new Date().toISOString(),
    };
  }

  function normalizeMovementRow(row) {
    if (!row || typeof row !== "object") return null;
    const rawType = String(row.type || "edicion").trim();
    const validTypes = ["entrada", "salida", "alta", "edicion"];
    return {
      id: row.id,
      inventory_id: row.inventory_id || null,
      product_name: String(row.product_name || "").trim(),
      type: validTypes.includes(rawType) ? rawType : "edicion",
      delta_units: parseInt(row.delta_units, 10) || 0,
      detail: String(row.detail || "").trim(),
      created_at: row.created_at || new Date().toISOString(),
    };
  }

  function normalizeBatchRow(row) {
    if (!row || typeof row !== "object") return null;
    const rawStock = Number(row.stock);
    const stock = Number.isFinite(rawStock) ? Math.max(0, Math.round(rawStock * 1000) / 1000) : 0;
    return {
      id: row.id,
      inventory_id: row.inventory_id || null,
      lot: row.lot ? String(row.lot).trim() : null,
      expiration_date: row.expiration_date ? String(row.expiration_date).slice(0, 10) : null,
      stock,
      created_at: row.created_at || new Date().toISOString(),
    };
  }

  class InventoryService {
    constructor() {
      this.client = null;
      this.channel = null;
      this.supportsPresentation = true;
      this.supportsActiveIngredient = true;
      this.config = resolveConfig();
    }

    getConfig() {
      return this.config;
    }

    isConfigured() {
      return Boolean(this.config && this.config.configured);
    }

    init(overrideConfig) {
      this.disconnect();
      this.supportsPresentation = true;
      this.supportsActiveIngredient = true;
      const fileCfg = global.AMALAH_CONFIG || {};
      const tableName = fileCfg.TABLE_NAME || "inventory";
      const movementsTableName = fileCfg.MOVEMENTS_TABLE_NAME || "inventory_movements";
      const batchesTableName = fileCfg.BATCHES_TABLE_NAME || "inventory_batches";

      if (overrideConfig) {
        this.config = {
          configured: true,
          url: overrideConfig.url.trim().replace(/\/+$/, ""),
          anonKey: overrideConfig.anonKey.trim(),
          tableName,
          movementsTableName,
          batchesTableName,
          source: overrideConfig.source || "ui",
        };
      } else {
        this.config = resolveConfig();
      }

      if (!this.config.configured) {
        this.client = null;
        return false;
      }

      if (!global.supabase || typeof global.supabase.createClient !== "function") {
        throw new Error("No se cargó la librería @supabase/supabase-js.");
      }

      this.client = global.supabase.createClient(this.config.url, this.config.anonKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        realtime: {
          params: {
            eventsPerSecond: 10,
          },
        },
      });
      return true;
    }

    disconnect() {
      if (this.client && this.channel) {
        try {
          this.client.removeChannel(this.channel);
        } catch (_) {
          // Ignorar al desconectar
        }
      }
      this.channel = null;
    }

    _ensureClient() {
      if (!this.client) {
        throw new Error("Supabase no está configurado todavía.");
      }
      return this.client;
    }

    async fetchAll() {
      const client = this._ensureClient();
      const { data, error } = await client
        .from(this.config.tableName)
        .select("*")
        .order("name", { ascending: true });

      if (error) throw new Error(error.message || "Error al consultar el inventario.");
      return (data || []).map(normalizeRow).filter(Boolean);
    }

    async findByBarcode(barcode) {
      const client = this._ensureClient();
      const clean = String(barcode || "").trim();
      if (!clean) return null;

      const { data, error } = await client
        .from(this.config.tableName)
        .select("*")
        .eq("barcode", clean)
        .limit(1);

      if (error) throw new Error(error.message || "Error al buscar el código de barras.");
      if (!data || data.length === 0) return null;
      return normalizeRow(data[0]);
    }

    async createProduct(payload) {
      const client = this._ensureClient();
      const record = {
        name: payload.name,
        barcode: payload.barcode || null,
        units_per_box: payload.units_per_box,
        min_stock_alert: payload.min_stock_alert,
        box_cost: payload.box_cost,
        unit_price: payload.unit_price,
        stock_units: payload.stock_units,
        lot: payload.lot || null,
        expiration_date: payload.expiration_date || null,
        updated_at: new Date().toISOString(),
      };

      if (this.supportsActiveIngredient) {
        record.active_ingredient =
          typeof payload.active_ingredient === "string" && payload.active_ingredient.trim()
            ? payload.active_ingredient.trim()
            : null;
      }

      if (this.supportsPresentation && payload.presentation) {
        record.presentation = payload.presentation;
      }

      let data = null;
      let error = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const res = await client
          .from(this.config.tableName)
          .insert(record)
          .select()
          .single();
        data = res.data;
        error = res.error;
        if (!error) break;

        if ("active_ingredient" in record && isMissingColumnError(error, "active_ingredient")) {
          this.supportsActiveIngredient = false;
          delete record.active_ingredient;
          continue;
        }
        if ("presentation" in record && isMissingColumnError(error, "presentation")) {
          this.supportsPresentation = false;
          delete record.presentation;
          continue;
        }
        break;
      }

      if (error) {
        if (error.code === "23505") {
          throw new Error("Ya existe otro producto con ese mismo código de barras.");
        }
        throw new Error(error.message || "No se pudo guardar el producto.");
      }
      return normalizeRow(data);
    }

    async updateProduct(id, payload) {
      const client = this._ensureClient();
      const patch = {
        ...payload,
        updated_at: new Date().toISOString(),
      };

      if (!this.supportsActiveIngredient) {
        delete patch.active_ingredient;
      } else if ("active_ingredient" in patch) {
        patch.active_ingredient =
          typeof patch.active_ingredient === "string" && patch.active_ingredient.trim()
            ? patch.active_ingredient.trim()
            : null;
      }

      if (!this.supportsPresentation) {
        delete patch.presentation;
      }

      let data = null;
      let error = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const res = await client
          .from(this.config.tableName)
          .update(patch)
          .eq("id", id)
          .select()
          .single();
        data = res.data;
        error = res.error;
        if (!error) break;

        if ("active_ingredient" in patch && isMissingColumnError(error, "active_ingredient")) {
          this.supportsActiveIngredient = false;
          delete patch.active_ingredient;
          continue;
        }
        if ("presentation" in patch && isMissingColumnError(error, "presentation")) {
          this.supportsPresentation = false;
          delete patch.presentation;
          continue;
        }
        break;
      }

      if (error) {
        if (error.code === "23505") {
          throw new Error("Ya existe otro producto con ese mismo código de barras.");
        }
        throw new Error(error.message || "No se pudo actualizar el producto.");
      }
      return normalizeRow(data);
    }

    async updateStock(id, nextStockUnits) {
      const safeStock = Math.max(0, parseInt(nextStockUnits, 10) || 0);
      return this.updateProduct(id, { stock_units: safeStock });
    }

    async deleteProduct(id) {
      const client = this._ensureClient();
      const { error } = await client.from(this.config.tableName).delete().eq("id", id);
      if (error) {
        throw new Error(error.message || "No se pudo eliminar el producto.");
      }
      return true;
    }

    async fetchMovements(limit = 60) {
      const client = this._ensureClient();
      const { data, error } = await client
        .from(this.config.movementsTableName)
        .select("id, inventory_id, product_name, type, delta_units, detail, created_at")
        .order("created_at", { ascending: false })
        .limit(limit);

      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, rows: [] };
        }
        throw new Error(error.message || "Error al consultar los movimientos.");
      }
      return {
        missingTable: false,
        rows: (data || []).map(normalizeMovementRow).filter(Boolean),
      };
    }

    async recordMovement({ inventory_id, product_name, type, delta_units, detail }) {
      const client = this._ensureClient();
      const record = {
        inventory_id: inventory_id || null,
        product_name: String(product_name || "").trim(),
        type: String(type || "edicion"),
        delta_units: parseInt(delta_units, 10) || 0,
        detail: String(detail || "").trim(),
      };

      const { data, error } = await client
        .from(this.config.movementsTableName)
        .insert(record)
        .select()
        .single();

      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, row: null };
        }
        throw new Error(error.message || "No se pudo registrar el movimiento.");
      }
      return { missingTable: false, row: normalizeMovementRow(data) };
    }

    async fetchAllBatches() {
      const client = this._ensureClient();
      const { data, error } = await client
        .from(this.config.batchesTableName)
        .select("id, inventory_id, lot, expiration_date, stock, created_at")
        .order("expiration_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true });

      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, rows: [] };
        }
        throw new Error(error.message || "Error al consultar los lotes.");
      }
      return {
        missingTable: false,
        rows: (data || []).map(normalizeBatchRow).filter(Boolean),
      };
    }

    async createBatch({ inventory_id, lot, expiration_date, stock }) {
      const client = this._ensureClient();
      const numStock = Number(stock);
      const record = {
        inventory_id,
        lot: typeof lot === "string" && lot.trim() ? lot.trim() : null,
        expiration_date:
          typeof expiration_date === "string" && expiration_date.trim()
            ? expiration_date.trim().slice(0, 10)
            : null,
        stock: Number.isFinite(numStock) ? Math.max(0, numStock) : 0,
      };

      const { data, error } = await client
        .from(this.config.batchesTableName)
        .insert(record)
        .select()
        .single();

      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, row: null };
        }
        throw new Error(error.message || "No se pudo guardar el lote.");
      }
      return { missingTable: false, row: normalizeBatchRow(data) };
    }

    async updateBatch(id, payload) {
      const client = this._ensureClient();
      const patch = {};
      if ("lot" in payload) {
        patch.lot = typeof payload.lot === "string" && payload.lot.trim() ? payload.lot.trim() : null;
      }
      if ("expiration_date" in payload) {
        patch.expiration_date =
          typeof payload.expiration_date === "string" && payload.expiration_date.trim()
            ? payload.expiration_date.trim().slice(0, 10)
            : null;
      }
      if ("stock" in payload) {
        const numStock = Number(payload.stock);
        patch.stock = Number.isFinite(numStock) ? Math.max(0, numStock) : 0;
      }

      const { data, error } = await client
        .from(this.config.batchesTableName)
        .update(patch)
        .eq("id", id)
        .select()
        .single();

      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, row: null };
        }
        throw new Error(error.message || "No se pudo actualizar el lote.");
      }
      return { missingTable: false, row: normalizeBatchRow(data) };
    }

    async deleteBatch(id) {
      const client = this._ensureClient();
      const { error } = await client.from(this.config.batchesTableName).delete().eq("id", id);
      if (error) {
        if (isMissingTableError(error)) {
          return { missingTable: true, deleted: false };
        }
        throw new Error(error.message || "No se pudo eliminar el lote.");
      }
      return { missingTable: false, deleted: true };
    }

    async syncProductBatches(inventoryId, desiredBatches, existingBatches = []) {
      const desired = Array.isArray(desiredBatches) ? desiredBatches : [];
      const existing = Array.isArray(existingBatches) ? existingBatches : [];
      const existingById = new Map(existing.map((b) => [b.id, b]));
      const keepIds = new Set();
      const savedRows = [];

      for (const entry of desired) {
        const cleanLot = typeof entry.lot === "string" && entry.lot.trim() ? entry.lot.trim() : null;
        const cleanExp =
          typeof entry.expiration_date === "string" && entry.expiration_date.trim()
            ? entry.expiration_date.trim().slice(0, 10)
            : null;
        const cleanStock = Math.max(0, Number(entry.stock) || 0);

        if (entry.id && existingById.has(entry.id)) {
          keepIds.add(entry.id);
          const prev = existingById.get(entry.id);
          const changed =
            (prev.lot || null) !== cleanLot ||
            (prev.expiration_date || null) !== cleanExp ||
            Number(prev.stock) !== cleanStock;
          if (changed) {
            const res = await this.updateBatch(entry.id, {
              lot: cleanLot,
              expiration_date: cleanExp,
              stock: cleanStock,
            });
            if (res.missingTable) return { missingTable: true, rows: [] };
            if (res.row) savedRows.push(res.row);
          } else {
            savedRows.push(prev);
          }
        } else {
          const res = await this.createBatch({
            inventory_id: inventoryId,
            lot: cleanLot,
            expiration_date: cleanExp,
            stock: cleanStock,
          });
          if (res.missingTable) return { missingTable: true, rows: [] };
          if (res.row) {
            keepIds.add(res.row.id);
            savedRows.push(res.row);
          }
        }
      }

      for (const oldBatch of existing) {
        if (!keepIds.has(oldBatch.id)) {
          const delRes = await this.deleteBatch(oldBatch.id);
          if (delRes.missingTable) return { missingTable: true, rows: [] };
        }
      }

      return { missingTable: false, rows: savedRows };
    }

    subscribeRealtime(arg1, arg2) {
      const client = this._ensureClient();
      this.disconnect();

      let onInventoryEvent;
      let onMovementEvent;
      let onBatchEvent;
      let onStatus;
      let includeMovements = true;
      let includeBatches = true;

      if (arg1 && typeof arg1 === "object") {
        onInventoryEvent = arg1.onInventoryEvent;
        onMovementEvent = arg1.onMovementEvent;
        onBatchEvent = arg1.onBatchEvent;
        onStatus = arg1.onStatus;
        includeMovements = arg1.includeMovements !== false;
        includeBatches = arg1.includeBatches !== false;
      } else {
        onInventoryEvent = arg1;
        onStatus = arg2;
        includeMovements = false;
        includeBatches = false;
      }

      const channelName = `amalah-live-${Date.now()}`;
      let channel = client.channel(channelName).on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: this.config.tableName,
        },
        (payload) => {
          if (typeof onInventoryEvent === "function") {
            onInventoryEvent({
              eventType: payload.eventType,
              newRow: payload.new && payload.new.id ? normalizeRow(payload.new) : null,
              oldRow: payload.old && payload.old.id ? payload.old : null,
            });
          }
        }
      );

      if (includeMovements && typeof onMovementEvent === "function") {
        channel = channel.on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: this.config.movementsTableName,
          },
          (payload) => {
            onMovementEvent({
              eventType: payload.eventType,
              newRow: payload.new && payload.new.id ? normalizeMovementRow(payload.new) : null,
              oldRow: payload.old && payload.old.id ? payload.old : null,
            });
          }
        );
      }

      if (includeBatches && typeof onBatchEvent === "function") {
        channel = channel.on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: this.config.batchesTableName,
          },
          (payload) => {
            onBatchEvent({
              eventType: payload.eventType,
              newRow: payload.new && payload.new.id ? normalizeBatchRow(payload.new) : null,
              oldRow: payload.old && payload.old.id ? payload.old : null,
            });
          }
        );
      }

      this.channel = channel.subscribe((status) => {
        if (typeof onStatus === "function") {
          onStatus(status);
        }
      });

      return this.channel;
    }
  }

  const exported = {
    InventoryService,
    VALID_PRESENTATIONS,
    isPlaceholder,
    isValidHttpUrl,
    isMissingTableError,
    isMissingColumnError,
    resolveConfig,
    saveStoredConnection,
    clearStoredConnection,
    normalizeRow,
    normalizeMovementRow,
    normalizeBatchRow,
  };

  global.AmalahSupabase = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof window !== "undefined" ? window : globalThis);
