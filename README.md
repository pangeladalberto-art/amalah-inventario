# Clínica Veterinaria Amalah — Control de Inventario en Tiempo Real

Aplicación web independiente, **mobile-first** y lista para publicarse en HTTPS (sin pasos de compilación), conectada directamente a **Supabase Realtime** para que varios celulares de la clínica trabajen en paralelo sobre el mismo inventario.

## Funcionalidades principales

1. **Sincronización en tiempo real con Supabase (`postgres_changes`)**
   - Conecta directamente a la tabla `public.inventory` (nunca guarda el inventario en `localStorage`).
   - Cualquier alta, edición, eliminación o ajuste de stock (`+1`, `-1`, entradas o salidas) en un celular aparece al instante en todos los demás dispositivos sin recargar.
   - Alertas visuales automáticas cuando `stock_units <= min_stock_alert` (**Stock bajo** / **Agotado**) y alertas de caducidad próxima o vencida.
   - Cola secuencial por producto para que toques rápidos en `+1` / `-1` no se pisen entre sí.

2. **Escáner de códigos de barras y QR con cámara trasera (`html5-qrcode`)**
   - Soporta **EAN-13, EAN-8, UPC-A, Code 128 y QR** usando la cámara trasera (`facingMode: "environment"`), con control de linterna cuando el dispositivo lo soporta y captura manual / lector USB como respaldo.
   - Botón principal **Escanear** siempre al alcance del pulgar:
     - Si el código **ya existe** en Supabase: abre directamente la **Ficha del producto** con botones rápidos de entrada (`+1`, `+5`, `+1 caja`) y salida (`−1`, `−5`, `−1 caja`).
     - Si el código **no existe**: abre el modal **Nuevo producto** con el campo **Código de barras** ya llenado.
   - Botón de cámara junto al campo **Código de barras** dentro del formulario para escanear al crear o editar.

3. **Modal «Nuevo producto» pensado para móvil**
   - Campos numéricos vacíos por defecto (sin `0` fijo estorboso), `placeholder="0.00"`, selección automática al enfocar, `inputmode="decimal"` en precios/costos e `inputmode="numeric"` en cantidades.
   - Selector de compra **`¿Cómo compras este producto?`**:
     - **Por pieza / unidad**: oculta *Unidades por caja* (guarda `1`) y muestra *Costo de compra ($)*.
     - **Por caja / paquete**: muestra *Unidades por caja*, *Costo de la caja completa ($)*, costo unitario calculado y conversión en vivo **`Equivale a X unidades totales`**.
   - **Resumen financiero con semáforo** (rojo si el margen es negativo, gris si es `0%`, verde si es positivo) + chips rápidos de margen sugerido **`+30%`**, **`+50%`** y **`+100%`**.
   - Sección plegable opcional **Lote y caducidad** para mantener el formulario corto.

## Estructura del proyecto

```text
amalah-inventario/
├── index.html             # Interfaz mobile-first y modales
├── styles.css             # Sistema de diseño Vanilla CSS responsivo
├── config.js              # Credenciales de Supabase (SUPABASE_URL y SUPABASE_ANON_KEY)
├── supabase-service.js    # Cliente Supabase CRUD + suscripción Realtime
├── scanner.js             # Escáner de cámara trasera (html5-qrcode)
├── app.js                 # Lógica principal, semáforo financiero y UX táctil
├── supabase_schema.sql    # Script SQL listo para Supabase SQL Editor
├── manifest.json          # Manifiesto PWA (instalar en pantalla de inicio)
├── assets/icon.svg        # Ícono de Clínica Veterinaria Amalah
└── vendor/
    ├── supabase.min.js    # @supabase/supabase-js v2.49.4 (local)
    └── html5-qrcode.min.js # html5-qrcode v2.3.8 (local)
```

## Puesta en marcha (3 pasos)

### Paso 1: Crear la tabla y activar Realtime en Supabase
1. Abre tu proyecto en [Supabase Dashboard](https://supabase.com/dashboard).
2. Ve a **SQL Editor → New Query**.
3. Copia y ejecuta todo el contenido de [`supabase_schema.sql`](./supabase_schema.sql).
   - Esto crea la tabla `public.inventory` con las 11 columnas requeridas (`id`, `name`, `barcode`, `units_per_box`, `min_stock_alert`, `box_cost`, `unit_price`, `stock_units`, `lot`, `expiration_date`, `updated_at`), índices, trigger de `updated_at`, publicación en `supabase_realtime` y políticas RLS.

### Paso 2: Configurar tus credenciales de Supabase
Tienes dos opciones (ambas leen y escriben el inventario directo en Supabase):

- **Opción A (recomendada para todos los celulares de la clínica):** abre [`config.js`](./config.js) y reemplaza:
  ```js
  window.AMALAH_CONFIG = {
    SUPABASE_URL: "https://tu-proyecto.supabase.co",
    SUPABASE_ANON_KEY: "tu-anon-key-publica",
    TABLE_NAME: "inventory",
  };
  ```
- **Opción B (desde la app):** abre la app, toca **Ingresar credenciales de Supabase** (o el ícono de engrane arriba a la derecha) y pega tu Project URL y Anon Key.

### Paso 3: Publicar en HTTPS para usar la cámara en celulares
Los navegadores móviles requieren **HTTPS** para abrir la cámara trasera. Al ser una app estática independiente (sin build ni servidor backend), puedes subir la carpeta `amalah-inventario/` directamente a cualquier hosting HTTPS gratuito:

- **Netlify Drop:** arrastra la carpeta `amalah-inventario/` en [app.netlify.com/drop](https://app.netlify.com/drop).
- **Cloudflare Pages / Vercel / GitHub Pages:** publica el directorio como sitio estático.

Una vez publicada, abre la URL HTTPS en el celular y usa **«Agregar a pantalla de inicio»** para utilizarla como app instalada.
