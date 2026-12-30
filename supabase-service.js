/**
 * Servicio de datos y suscripción Realtime (postgres_changes) contra Supabase.
 *
 * REGLA FUNDAMENTAL:
 * El inventario NUNCA se guarda ni se lee desde localStorage como fuente de datos.
 * Toda lectura y escritura va directamente a la tabla "inventory" en Supabase.
 * (Solo se permite guardar opcionalmente las credenciales de conexión si el usuario
 * las ingresa en la pantalla de configuración en lugar de editar config.js.)
 */
(function (global) {
  "use strict";

  const CONNECTION_STORAGE_KEY = "amalah_supabase_connection_v1";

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

    if (isValidHttpUrl(fileCfg.SUPABASE_URL) && !isPlaceholder(fileCfg.SUPABASE_ANON_KEY)) {
      return {
        configured: true,
        url: fileCfg.SUPABASE_URL.trim().replace(/\/+$/, ""),
        anonKey: fileCfg.SUPABASE_ANON_KEY.trim(),
        tableName,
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
        source: "ui",
      };
    }

    return {
      configured: false,
      url: "",
      anonKey: "",
      tableName,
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

    return {
      id: row.id,
      name: String(row.name || "").trim(),
      barcode: row.barcode ? String(row.barcode).trim() : null,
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

  class InventoryService {
    constructor() {
      this.client = null;
      this.channel = null;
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
      if (overrideConfig) {
        this.config = {
          configured: true,
          url: overrideConfig.url.trim().replace(/\/+$/, ""),
          anonKey: overrideConfig.anonKey.trim(),
          tableName: (global.AMALAH_CONFIG && global.AMALAH_CONFIG.TABLE_NAME) || "inventory",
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
        .select(
          "id, name, barcode, units_per_box, min_stock_alert, box_cost, unit_price, stock_units, lot, expiration_date, updated_at"
        )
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
        .select(
          "id, name, barcode, units_per_box, min_stock_alert, box_cost, unit_price, stock_units, lot, expiration_date, updated_at"
        )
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

      const { data, error } = await client
        .from(this.config.tableName)
        .insert(record)
        .select()
        .single();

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

      const { data, error } = await client
        .from(this.config.tableName)
        .update(patch)
        .eq("id", id)
        .select()
        .single();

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

    subscribeRealtime(onEvent, onStatus) {
      const client = this._ensureClient();
      this.disconnect();

      const channelName = `amalah-inventory-${Date.now()}`;
      this.channel = client
        .channel(channelName)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: this.config.tableName,
          },
          (payload) => {
            if (typeof onEvent === "function") {
              onEvent({
                eventType: payload.eventType,
                newRow: payload.new && payload.new.id ? normalizeRow(payload.new) : null,
                oldRow: payload.old && payload.old.id ? payload.old : null,
              });
            }
          }
        )
        .subscribe((status) => {
          if (typeof onStatus === "function") {
            onStatus(status);
          }
        });

      return this.channel;
    }
  }

  const exported = {
    InventoryService,
    isPlaceholder,
    isValidHttpUrl,
    resolveConfig,
    saveStoredConnection,
    clearStoredConnection,
    normalizeRow,
  };

  global.AmalahSupabase = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof window !== "undefined" ? window : globalThis);
