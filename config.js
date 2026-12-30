/**
 * Configuración de conexión a Supabase para Clínica Veterinaria Amalah.
 *
 * Reemplaza los valores de marcador de posición por los de tu proyecto en:
 * Supabase Dashboard -> Project Settings -> API
 *
 * Nota: Nunca guardamos el inventario en localStorage; todos los datos
 * se leen y escriben directamente en la tabla "inventory" de Supabase.
 */
window.AMALAH_CONFIG = {
  SUPABASE_URL: "https://hmteqjnsdzitczwikfdy.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_C0-0CQt2iBDz40WrpcgJjQ_3tTjlxGA",
  TABLE_NAME: "inventory",
  MOVEMENTS_TABLE_NAME: "inventory_movements",
};
