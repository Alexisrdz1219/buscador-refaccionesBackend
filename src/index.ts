import dotenv from "dotenv";
  dotenv.config();
import express from "express";
import cors from "cors";
import { Pool } from "pg";
import multer from "multer";
import XLSX from "xlsx";
import { log } from "./logger";
import { registrarCatalogos } from "./catalogos";
import { registrarUsuarios, crearSoloDueno } from "./usuarios";
import { registrarSalidas } from "./salidas";
import { registrarPanel } from "./panel";
import sharp from "sharp";

  const upload = multer({ storage: multer.memoryStorage() });

  import AWS from "aws-sdk";
  import compression from "compression";

  const s3 = new AWS.S3({
    accessKeyId: process.env.AWS_ACCESS_KEY,
    secretAccessKey: process.env.AWS_SECRET_KEY,
    region: process.env.AWS_REGION,
    // Solo para pruebas locales con un S3 simulado; en Render no se define y se usa Amazon normal
    ...(process.env.AWS_S3_ENDPOINT ? { endpoint: process.env.AWS_S3_ENDPOINT, s3ForcePathStyle: true } : {}),
  });

  /**
   * Foto de refacción en dos tamaños, con el mismo nombre base:
   *  - "<base>-hd.jpg": hasta 1600 px, para el detalle y el zoom (es la que se guarda en la base de datos)
   *  - "<base>-t.jpg":  hasta 600 px, para las tarjetas del buscador (la app la deduce del nombre)
   * Respeta la orientación del celular y nunca agranda una foto chica.
   */
  async function subirFotoRefaccion(buffer: Buffer, base: string): Promise<string> {
    const grande = await sharp(buffer).rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    const mini = await sharp(buffer).rotate()
      .resize({ width: 600, height: 600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 76, mozjpeg: true }).toBuffer();
    const [hd] = await Promise.all([
      s3.upload({ Bucket: process.env.AWS_BUCKET_NAME!, Key: `${base}-hd.jpg`, Body: grande, ContentType: "image/jpeg" }).promise(),
      s3.upload({ Bucket: process.env.AWS_BUCKET_NAME!, Key: `${base}-t.jpg`, Body: mini, ContentType: "image/jpeg" }).promise(),
    ]);
    return hd.Location;
  }

  const app = express();

    app.use(cors());
    // Comprime las respuestas (el catálogo pasa de ~4.8 MB a menos de 1 MB); el navegador las descomprime solo
    app.use(compression());
    app.use(express.json());

    // 🔒 Acceso:
    //  - Sin sesión solo: login, ping y health.
    //  - Consultar (GET) pide sesión. Los registros del servidor y la prueba de alertas, además, ser administrador.
    //  - Guardar, editar o borrar pide rol administrador o refacciones, salvo lo propio de cada usuario
    //    (cerrar sesión, sus preferencias y notas, avisar una búsqueda sin resultado, marcar una alerta como leída)
    //    y lo de administración de usuarios, que tiene su propio candado (solo el dueño).
    const SIN_SESION = new Set(["/login", "/ping", "/health"]);
    const ROLES_EDITAN = ["admin", "refacciones"];
    const SOLO_ADMIN_GET = [/^\/logs$/, /^\/logs-db$/, /^\/test-alerta\//, /^\/test$/];
    const ESCRITURA_DE_CUALQUIERA = [/^\/logout$/, /^\/me\//, /^\/busquedas\/fallidas$/, /^\/alertas\/\d+\/leida$/, /^\/admin\//, /^\/sesiones\//, /^\/usuarios$/];
    app.use((req, res, next) => {
      if (req.method === "OPTIONS" || SIN_SESION.has(req.path)) return next();
      verificarSesion(req, res, () => {
        const rol = String(req.usuario?.rol || "");
        if (["GET", "HEAD"].includes(req.method)) {
          if (SOLO_ADMIN_GET.some((r) => r.test(req.path)) && rol !== "admin") { res.status(403).json({ error: "Solo un administrador puede ver esto" }); return; }
          return next();
        }
        if (ROLES_EDITAN.includes(rol) || ESCRITURA_DE_CUALQUIERA.some((r) => r.test(req.path))) return next();
        res.status(403).json({ error: "Tu usuario solo puede consultar. Para registrar o cambiar datos se necesita rol administrador o refacciones." });
      });
    });

    app.get("/ping", (req, res) => { res.status(200).json({ status: "ok" }); });
    app.get("/logs", (req, res) => { res.json(log); });
    // Conexion con la base de datos
    export const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    // VALIDAR CONEXION
    app.get("/test", async (req, res) => { const result = await pool.query("SELECT NOW()"); res.json(result.rows[0]); });
    app.listen(5000, () => { log("INFO", "Backend iniciado", null, { puerto: 5001, entorno: process.env.NODE_ENV, version: "1.0" }, "/server" ); });
    app.get("/health", async (_req, res) => {
      try {
            const result = await pool.query("SELECT NOW()");
            res.json({ ok: true, message: "Backend y base de datos conectados", time: result.rows[0].now,});
          } 
      catch (e) {
                  const error = e as Error;
                  console.error("Error en /health:", { message: error.message, stack: error.stack});
                  res.status(500).json({ ok: false, message: "Error conectando a la base de datos",});
                }
    });
    //  Refacciones
    // app.get("/refacciones", async (_, res) => { const result = await pool.query( "SELECT * FROM refacciones ORDER BY id ASC" ); res.json(result.rows); });
    const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));
    // MAPA PARA IMPORTAR DESDE ODOO, CONVIERTE NOMBRES DE COLUMNAS DE ODOO A LOS DE NUESTRA BD

    // MAPA DE EXCEL PARA CAMBIAR LA IMPORTACION EN ODOO
    const mapOdoo: any = { "Referencia interna": "refInterna", "Cantidad a la mano": "cantidad", "Unidad de medida": "unidad", "Nombre": "nombreProd", "Etiquetas": "palClave" };

    app.get("/refacciones/con-ubicacion", async (req, res) => {

  
  try {
    const limit = parseInt(req.query.limit as string) || 5000;
    const offset = parseInt(req.query.offset as string) || 0;

    const result = await pool.query(`
      SELECT id, nombreprod, refInterna, ubicacion, imagen
      FROM refacciones
      WHERE ubicacion IS NOT NULL
      AND ubicacion <> ''
      ORDER BY id DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    return res.json({
      ok: true,
      data: result.rows
    });

  } catch (error) {
    console.log("INFO:", error);

    return res.status(500).json({
      ok: false,
      error: "Error al consultar la base"
    });
  }
    });

    app.get("/logs-db", async (req, res) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const offset = parseInt(req.query.offset as string) || 0;

    const result = await pool.query(`
      SELECT id, level, message, created_at
      FROM logs
      ORDER BY created_at DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({
      ok: true,
      data: result.rows
    });

  } catch (error) {
    res.status(500).json({ ok: false });
  }
    });

    // Obtener envíos activos con detalle
app.get("/envios", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT
                id, nombreprod, refinterna, imagen, ubicacion,
                cantidad, unidad, modelo, marca,
                fecha_envio, nota_envio, proveedor_envio, num_pedido,
                EXTRACT(DAY FROM now() - COALESCE(fecha_envio, now()))::int AS dias_esperando
            FROM refacciones
            WHERE en_envio = true
              AND (oculta = false OR oculta IS NULL)
            ORDER BY fecha_envio ASC NULLS LAST
        `);
        res.json(resultado.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Actualizar datos de envío
app.put("/envios/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { nota_envio, proveedor_envio, num_pedido, fecha_envio } = req.body;

        await pool.query(`
            UPDATE refacciones SET
                nota_envio      = $1,
                proveedor_envio = $2,
                num_pedido      = $3,
                fecha_envio     = $4,
                updated_at      = now()
            WHERE id = $5
        `, [nota_envio, proveedor_envio, num_pedido, fecha_envio || null, id]);

        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Marcar como recibido manualmente
app.put("/envios/:id/recibido", async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query(`
            UPDATE refacciones SET
                en_envio        = false,
                fecha_envio     = NULL,
                nota_envio      = NULL,
                proveedor_envio = NULL,
                num_pedido      = NULL,
                updated_at      = now()
            WHERE id = $1
        `, [id]);
        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.get("/refacciones/envio", async (req, res) => {


  try {
    const result = await pool.query(`
      SELECT id, nombreprod, modelo, ubicacion, en_envio
      FROM refacciones
      WHERE en_envio IS TRUE
      ORDER BY id DESC
    `);

    res.json(result.rows);

  } catch (error) {
    console.error("ERROR REAL ENVIO:", error);

    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Error desconocido"
    });
  }
});

// CONTROL DE SALIDAS

app.get("/buscar-codigo", async (req, res) => {

    try{

        const codigo =
        req.query.codigo?.toString().trim();

        console.log("CODIGO RECIBIDO:");
        console.log(JSON.stringify(codigo));

        const resultado = await pool.query(`

            SELECT *
            FROM refacciones
            WHERE TRIM(refInterna) ILIKE TRIM($1)

        `, [codigo]);

        console.log(resultado.rows);

        res.json(resultado.rows[0]);

    }catch(error){

        console.log(error);

        res.status(500).json({
            error: "Error servidor"
        });

    }

});

// app.get("/buscar-sugerencias", async (req, res) => {
//     try {
//         const q = req.query.q?.toString().trim();
//         if (!q || q.length < 2) return res.json([]);

//         const resultado = await pool.query(`
//             SELECT id, refInterna, nombreprod, nombre_comun, ubicacion, imagen
//             FROM refacciones
//             WHERE TRIM(refInterna) ILIKE $1
//                OR TRIM(nombreprod) ILIKE $1
//                OR TRIM(nombre_comun) ILIKE TRIM($1)
//             LIMIT 8
//         `, [`%${q}%`]);

//         res.json(resultado.rows);
//     } catch (error) {
//         console.log(error);
//         res.status(500).json({ error: "Error servidor" });
//     }
// });
app.get("/buscar-sugerencias", async (req, res) => {
    try {
        const q = req.query.q?.toString().trim();
        if (!q || q.length < 2) return res.json([]);

        const resultado = await pool.query(`
            SELECT id, refInterna, nombreprod, nombre_comun, ubicacion, imagen
            FROM refacciones
            WHERE (oculta = false OR oculta IS NULL)
              AND (
                TRIM(refInterna) ILIKE $1
                OR TRIM(nombreprod) ILIKE $1
                OR TRIM(nombre_comun) ILIKE TRIM($1)
              )
            LIMIT 8
        `, [`%${q}%`]);

        res.json(resultado.rows);
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// app.post("/movimientos", async (req, res) => {
//     try{
//         const {
//             refaccion_id,
//             cantidad,
//             solicitado_por,
//             entregado_por,
//             maquina,
//             nota
//         } = req.body;

//         await pool.query(`
//             INSERT INTO movimientos(
//                 refaccion_id,
//                 cantidad,
//                 solicitado_por,
//                 entregado_por,
//                 maquina,
//                 nota
//             )
//             VALUES
//             ($1, $2, $3, $4, $5, $6)

//         `, [

//             refaccion_id,
//             cantidad,
//             solicitado_por,
//             entregado_por,
//             maquina,
//             nota

//         ]);

//         res.json({
//             ok: true,
//             mensaje: "Movimiento registrado"
//         });

//     }catch(error){

//         console.log(error);

//         res.status(500).json({
//             error: "Error al guardar movimiento"
//         });

//     }

// });

// app.get("/movimientos", async (req, res) => {
//     try {
//         const mes = req.query.mes; // ej: "2025-06"
//         const anio = req.query.anio;

//         const resultado = await pool.query(`
//             SELECT
//                 m.id, m.cantidad, m.solicitado_por, m.entregado_por,
//                 m.maquina, m.nota, m.fecha,
//                 r.refinterna, r.nombreprod
//             FROM movimientos m
//             INNER JOIN refacciones r ON r.id = m.refaccion_id
//             ${mes ? "WHERE TO_CHAR(m.fecha, 'YYYY-MM') = $1" : ""}
//             ${anio ? "WHERE EXTRACT(YEAR FROM m.fecha) = $1" : ""}
//             ORDER BY m.fecha DESC
//         `, mes ? [mes] : anio ? [anio] : []);

//         res.json(resultado.rows);
//     } catch (error) {
//         console.log(error);
//         res.status(500).json({ error: "Error servidor" });
//     }
// });

// hh

app.post("/movimientos", async (req, res) => {
    try {
        const {
            refaccion_id,
            cantidad,
            solicitado_por,
            entregado_por,
            maquina,
            nota
        } = req.body;

        await pool.query(`
            INSERT INTO movimientos(
                refaccion_id, cantidad, solicitado_por,
                entregado_por, maquina, nota
            )
            VALUES ($1, $2, $3, $4, $5, $6)
        `, [refaccion_id, cantidad, solicitado_por, entregado_por, maquina, nota]);

        res.json({ ok: true, mensaje: "Movimiento registrado" });

    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error al guardar movimiento" });
    }
});

app.get("/movimientos", async (req, res) => {
    try {
        const mes  = req.query.mes;
        const anio = req.query.anio;

        const resultado = await pool.query(`
            SELECT
                m.id, m.cantidad, m.solicitado_por, m.entregado_por,
                m.maquina, m.nota, m.fecha,
                m.en_odoo,
                m.stock_despues,
                r.refinterna, r.nombreprod
            FROM movimientos m
            INNER JOIN refacciones r ON r.id = m.refaccion_id
            WHERE upper(coalesce(m.tipo_movimiento, 'SALIDA')) = 'SALIDA'
            ${mes  ? "AND TO_CHAR(m.fecha, 'YYYY-MM') = $1" : ""}
            ${anio ? "AND EXTRACT(YEAR FROM m.fecha) = $1" : ""}
            ORDER BY m.fecha DESC
        `, mes ? [mes] : anio ? [anio] : []);

        res.json(resultado.rows);
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.post("/movimientos-masivos", async (req, res) => {
    try {
        const { solicitado_por, entregado_por, maquina, movimientos, nota } = req.body;
        const alertasStock: any[] = []; // ← fuera del for

        for (const item of movimientos) {

            const stockActual = await pool.query(`
                SELECT cantidad, nombreprod, refinterna FROM refacciones WHERE id = $1
            `, [item.id]);

            const cantidadActual = stockActual.rows[0]?.cantidad || 0;
            const stockDespues   = cantidadActual - item.cantidad;

            await pool.query(`
                INSERT INTO movimientos
                (refaccion_id, cantidad, solicitado_por, entregado_por, maquina, nota, stock_despues)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
            `, [item.id, item.cantidad, solicitado_por, entregado_por, maquina, nota, stockDespues]);

            await pool.query(`
                UPDATE refacciones SET cantidad = $1 WHERE id = $2
            `, [Math.max(0, stockDespues), item.id]);

            if (stockDespues <= 0) {
                await pool.query(`
                    INSERT INTO alertas_stock (refaccion_id, mensaje)
                    VALUES ($1, $2)
                `, [item.id, `⚠️ Stock en cero — revisar inventario`]);

                // ← usa datos del SELECT que ya hiciste
                alertasStock.push({
                    nombre:     stockActual.rows[0]?.nombreprod || "",
                    refinterna: stockActual.rows[0]?.refinterna || item.codigo || ""
                });
            }
        }

        res.json({ ok: true, mensaje: "Movimientos registrados", alertasStock });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// app.delete("/movimientos/:id", async (req, res) => {
//     try {
//         const { id } = req.params;
//         await pool.query(`DELETE FROM movimientos WHERE id = $1`, [id]);
//         res.json({ ok: true });
//     } catch (error) {
//         console.log(error);
//         res.status(500).json({ error: "Error al eliminar" });
//     }
// });
app.delete("/movimientos/:id", async (req, res) => {
    try {
        const { id } = req.params;

        // ← Obtener datos del movimiento antes de borrar
        const movimiento = await pool.query(`
            SELECT refaccion_id, cantidad, upper(coalesce(tipo_movimiento, 'SALIDA')) AS tipo FROM movimientos WHERE id = $1
        `, [id]);

        if (!movimiento.rows.length) return res.status(404).json({ error: "No encontrado" });

        const { refaccion_id, cantidad, tipo } = movimiento.rows[0];

        // ← Devolver stock (si era una entrada, se quita lo que había sumado)
        await pool.query(`
            UPDATE refacciones SET cantidad = GREATEST(0, cantidad + $1) WHERE id = $2
        `, [tipo === "ENTRADA" ? -cantidad : cantidad, refaccion_id]);

        // ← Borrar movimiento
        await pool.query(`DELETE FROM movimientos WHERE id = $1`, [id]);

        res.json({ ok: true });
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error al eliminar" });
    }
});

app.put("/movimientos/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { cantidad, solicitado_por, maquina, nota } = req.body;

        // Si cambia la cantidad, la existencia se corrige por la diferencia
        const antes = await pool.query(
            "SELECT refaccion_id, cantidad, upper(coalesce(tipo_movimiento, 'SALIDA')) AS tipo FROM movimientos WHERE id = $1", [id]);
        if (!antes.rows.length) return res.status(404).json({ error: "No encontrado" });
        const dif = Number(cantidad) - Number(antes.rows[0].cantidad);
        if (Number.isFinite(dif) && dif !== 0 && antes.rows[0].refaccion_id) {
            await pool.query("UPDATE refacciones SET cantidad = GREATEST(0, cantidad + $1) WHERE id = $2",
                [antes.rows[0].tipo === "ENTRADA" ? dif : -dif, antes.rows[0].refaccion_id]);
        }

        await pool.query(`
            UPDATE movimientos
            SET cantidad = $1, solicitado_por = $2, maquina = $3, nota = $4
            WHERE id = $5
        `, [cantidad, solicitado_por, maquina, nota, id]);

        res.json({ ok: true });
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error al actualizar" });
    }
});

app.get("/movimientos/meses", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT DISTINCT 
                TO_CHAR(fecha, 'YYYY-MM') AS mes,
                TO_CHAR(fecha, 'Month YYYY') AS mes_label
            FROM movimientos
            ORDER BY mes DESC
        `);
        res.json(resultado.rows);
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// CONTROL DE SALIDAS TERMINA

// PAGINA DE HISTORIAL DE SALIDAS
app.get("/historial-producto", async (req, res) => {
    try {
        const q = req.query.q?.toString().trim();
        if (!q) return res.json([]);

        const resultado = await pool.query(`
            SELECT
                m.id,
                m.cantidad,
                m.solicitado_por,
                m.entregado_por,
                m.maquina,
                m.nota,
                m.fecha,
                r.refinterna,
                r.nombreprod
            FROM movimientos m
            INNER JOIN refacciones r ON r.id = m.refaccion_id
            WHERE TRIM(r.refinterna) ILIKE $1
               OR TRIM(r.nombreprod) ILIKE $1
            ORDER BY m.fecha DESC
        `, [`%${q}%`]);

        res.json(resultado.rows);
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// PAGINA DE HISTORIAL DE SALIDAS TERMINA  

app.put("/actualizar-ubicacion", async (req, res) => {
    try {
        const { ubicacion, refacciones } = req.body;
        // refacciones es un array de refinterna

        if (!ubicacion || !refacciones?.length) {
            return res.status(400).json({ error: "Faltan datos" });
        }

        for (const refinterna of refacciones) {
            await pool.query(`
                UPDATE refacciones
                SET ubicacion = $1
                WHERE TRIM(refinterna) = TRIM($2)
            `, [ubicacion, refinterna]);
        }

        res.json({ ok: true, mensaje: "Ubicaciones actualizadas" });
    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// PAGINA DE ACTUALIZAR UBICACIONES

app.get("/dashboard-stats", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE ubicacion IS NOT NULL AND TRIM(ubicacion) != '') AS con_ubicacion,
                MAX(updated_at) AS ultima_actualizacion,
                (SELECT nombreprod FROM refacciones ORDER BY id DESC LIMIT 1) AS ultimo_producto,
                (SELECT palclave FROM refacciones ORDER BY id DESC LIMIT 1) AS ultimo_palclave
            FROM refacciones
        `);

        res.json(resultado.rows[0]);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.get("/inicio-datos", async (req, res) => {
    try {
        const [alertas, destacadas, envios] = await Promise.all([
            pool.query(`SELECT * FROM alertas_stock ORDER BY fecha DESC`),
            pool.query(`SELECT * FROM refacciones WHERE destacada = true LIMIT 20`),
            pool.query(`SELECT * FROM refacciones WHERE en_envio = true`)
        ]);

        res.json({
            alertas: alertas.rows,
            destacadas: destacadas.rows,
            envios: envios.rows
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.delete("/alertas/:id", async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query(`DELETE FROM alertas_stock WHERE id = $1`, [id]);
        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});


app.get("/filtros-busqueda", async (req, res) => {
    try {
        const { tit } = req.query;
        if (!tit) return res.json({});

        const busqueda = `%${tit}%`;

        // Query 1 — campos normales
        const r1 = await pool.query(`
            SELECT
                array_agg(DISTINCT tipoprod)  FILTER (WHERE tipoprod  IS NOT NULL AND TRIM(tipoprod)  != '') AS tipos,
                array_agg(DISTINCT medidas)   FILTER (WHERE medidas   IS NOT NULL AND TRIM(medidas)   != '') AS medidas,
                array_agg(DISTINCT color)     FILTER (WHERE color     IS NOT NULL AND TRIM(color)     != '') AS colores,
                array_agg(DISTINCT marca)     FILTER (WHERE marca     IS NOT NULL AND TRIM(marca)     != '') AS marcas,
                array_agg(DISTINCT proveedor) FILTER (WHERE proveedor IS NOT NULL AND TRIM(proveedor) != '') AS proveedores
            FROM refacciones
            WHERE (oculta = false OR oculta IS NULL)
              AND (
                LOWER(nombreprod) LIKE LOWER($1) OR
                LOWER(refinterna) LIKE LOWER($1) OR
                LOWER(modelo)     LIKE LOWER($1) OR
                LOWER(palclave)   LIKE LOWER($1) OR
                LOWER(maquinamod) LIKE LOWER($1) OR
                LOWER(maquinaesp) LIKE LOWER($1)
              )
        `, [busqueda]);

        // Query 2 — aplicaciones (unnest del array)
        const r2 = await pool.query(`
            SELECT DISTINCT ap
            FROM refacciones, unnest(aplicaciones) AS ap
            WHERE (oculta = false OR oculta IS NULL)
              AND ap IS NOT NULL AND TRIM(ap) != ''
              AND (
                LOWER(nombreprod) LIKE LOWER($1) OR
                LOWER(refinterna) LIKE LOWER($1) OR
                LOWER(modelo)     LIKE LOWER($1) OR
                LOWER(palclave)   LIKE LOWER($1) OR
                LOWER(maquinamod) LIKE LOWER($1) OR
                LOWER(maquinaesp) LIKE LOWER($1)
              )
            ORDER BY ap ASC
        `, [busqueda]);

        const row = r1.rows[0];
        res.json({
            tipoprod:     (row.tipos       || []).sort(),
            medidas:      (row.medidas     || []).sort(),
            color:        (row.colores     || []).sort(),
            marca:        (row.marcas      || []).sort(),
            proveedor:    (row.proveedores || []).sort(),
            aplicaciones: r2.rows.map(r => r.ap),
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({});
    }
});

app.get("/refacciones", verificarSesion, async (req: any, res) => {



  const rol = req.usuario?.rol;

  console.log("ROL:", rol);

  let filtro = "";
  let params: any[] = [];

  if (rol !== "admin") {
    filtro = "WHERE r.tipo = $1";
    params.push("refaccion");
  }

  const result = await pool.query(`
    SELECT 
      r.*,
      COALESCE(
        json_agg(t.nombre) FILTER (WHERE t.nombre IS NOT NULL),
        '[]'
      ) AS tags
    FROM refacciones r
    LEFT JOIN refacciones_tags rt ON r.id = rt.refaccion_id
    LEFT JOIN tags t ON t.id = rt.tag_id
    ${filtro}
    GROUP BY r.id
    ORDER BY r.id ASC
  `, params);

  res.json(result.rows);
});

app.post("/refacciones/:id/tags", async (req, res) => {

 
  const { id } = req.params;
  // Limpieza: sin espacios de más, sin vacías ni repetidas (sin importar mayúsculas)
  const vistos = new Set<string>();
  const tags: string[] = (Array.isArray(req.body?.tags) ? req.body.tags : [])
    .map((t: unknown) => String(t ?? "").trim().replace(/\s+/g, " "))
    .filter((t: string) => t && !vistos.has(t.toLowerCase()) && vistos.add(t.toLowerCase()));
  // Antes de tocar nada: si alguna es muy larga se avisa y no se pierde ninguna
  const largas = tags.filter((t) => t.length > 50);
  if (largas.length) {
    res.status(400).json({ ok: false, error: `Cada etiqueta puede tener máximo 50 caracteres. Acorta: ${largas.map((t) => `"${t.slice(0, 30)}…"`).join(", ")}` });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    //  1. BORRAR RELACIONES ANTERIORES
    await client.query("DELETE FROM refacciones_tags WHERE refaccion_id = $1", [id]);

    // 2. INSERTAR NUEVOS TAGS (si algo falla, se deshace todo y la refacción conserva sus etiquetas)
    for (const nombre of tags) {
      const tagRes = await client.query(
        `INSERT INTO tags (nombre)
         VALUES ($1)
         ON CONFLICT (nombre) DO UPDATE SET nombre = EXCLUDED.nombre
         RETURNING id`,
        [nombre]
      );
      await client.query(
        `INSERT INTO refacciones_tags (refaccion_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [id, tagRes.rows[0].id]
      );
    }
    await client.query("COMMIT");
    res.json({ ok: true });

  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    const err = error as Error;
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});


app.post("/refacciones", upload.single("imagen"), async (req, res) => {
    try {
        const {
            nombreprod, categoriaprin, maquinamod, maquinaesp,
            tipoprod, modelo, refinterna, palclave, cantidad,
            unidad, ubicacion, observacion, nummaquina,
            completada, destacada, medidas, especificaciones,
            en_envio, alerta_activa, stock_minimo, tipo,
            color, marca, proveedor, es_oring,
            material, medida_interior, medida_exterior, grosor, molde
        } = req.body;

        let imagen = null;
        if (req.file) {
            imagen = await subirFotoRefaccion(req.file.buffer, `refaccion_${Date.now()}`);
        }

        const resultado = await pool.query(`
            INSERT INTO refacciones (
                nombreprod, categoriaprin, maquinamod, maquinaesp,
                tipoprod, modelo, refinterna, palclave, cantidad,
                unidad, ubicacion, observacion, imagen, nummaquina,
                completada, destacada, medidas, especificaciones,
                en_envio, alerta_activa, stock_minimo, tipo,
                color, marca, proveedor, es_oring,
                material, medida_interior, medida_exterior, grosor, molde,
                origen
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
                $15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
                $27,$28,$29,$30,$31,'manual'
            ) RETURNING id, refinterna
        `, [
            nombreprod, categoriaprin, maquinamod, maquinaesp,
            tipoprod, modelo, refinterna, palclave, Number(cantidad) || 0,
            unidad, ubicacion, observacion, imagen, nummaquina,
            completada === "true", destacada === "true",
            medidas, especificaciones,
            en_envio === "true", alerta_activa === "true",
            Number(stock_minimo) || 0, tipo || "refaccion",
            color, marca, proveedor, es_oring === "true",
            material, medida_interior, medida_exterior, grosor, molde
        ]);

        res.json({ ok: true, id: resultado.rows[0].id, refinterna: resultado.rows[0].refinterna });

    } catch (error) {
        const err = error as Error;
        console.error("ERROR POST refaccion:", err.message);
        res.status(500).json({ ok: false, error: err.message });
    }
});

    // Importar Excel
    app.post("/importar-excel", upload.single("file"), async (req, res) => {
      try {
        const workbook = XLSX.read(req.file!.buffer);
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows: any[] = XLSX.utils.sheet_to_json(sheet);

        let insertados = 0;
        let actualizados = 0;

        for (const row of rows) {

          if (!row.refInterna) continue;

          const existe = await pool.query(
            "SELECT id FROM refacciones WHERE refinterna = $1",
            [row.refInterna]
          );

          if (existe.rows.length > 0) {

            const actual = await pool.query(
        "SELECT cantidad, en_envio FROM refacciones WHERE refinterna = $1",
        [row.refInterna]
    );

    const cantidadAntes = actual.rows[0]?.cantidad || 0;
    const estaEnEnvio   = actual.rows[0]?.en_envio || false;
    const cantidadNueva = Number(row.cantidad) || 0;
    const stockSubio    = cantidadNueva > cantidadAntes;

            //  ACTUALIZAR SOLO CANTIDAD
            await pool.query(`
        UPDATE refacciones 
        SET cantidad = $1
        ${estaEnEnvio && stockSubio ? ", en_envio = false, fecha_envio = NULL" : ""}
        WHERE refinterna = $2
    `, [cantidadNueva, row.refInterna]);

    actualizados++;

    const idActualizado = existe.rows[0].id;
await verificarStockBajo(idActualizado);

          } else {
            //  INSERTAR NUEVO
            await pool.query(
              `
              INSERT INTO refacciones (
                nombreprod, categoriaprin, maquinamod, maquinaesp,
                tipoprod, modelo, refinterna, palclave,
                cantidad, unidad, ubicacion, observacion, imagen
              ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
              )
              `,
              [
                row.nombreProd,
                row.categoriaPrin,
                row.maquinaMod,
                row.maquinaEsp,
                row.tipoProd,
                row.modelo,
                row.refInterna,
                row.palClave,
                Number(row.cantidad) || 0,
                row.unidad,
                row.ubicacion,
                row.observacion,
                row.imagen
              ]
            );
            insertados++;
          }
        }

        res.json({
          ok: true,
          insertados,
          actualizados
        });

      } catch (error) {

  const err = error as Error;

  log(
    "ERROR",
    "Error en consulta",
    req,
    {
      message: err.message,
      stack: err.stack,
      query: req.query,
      body: req.body
    },
    "/consulta"
  );

  res.status(500).json({
  ok: false,
  error: err.message
});

}
    }
    );

    // ← agrega esta función arriba del endpoint
function excelFechaADate(valor: any): Date | null {
    if (!valor) return null;
    // Si ya es fecha
    if (valor instanceof Date) return valor;
    // Si es número serial de Excel
    if (typeof valor === "number") {
        // Excel cuenta días desde 1900-01-01
        const fecha = new Date((valor - 25569) * 86400 * 1000);
        return fecha;
    }
    // Si es string intenta parsear
    const d = new Date(valor);
    return isNaN(d.getTime()) ? null : d;
}

    app.post("/importar-envios", upload.single("file"), async (req, res) => {
    try {
        const workbook = XLSX.read(req.file!.buffer);
        const sheet    = workbook.Sheets[workbook.SheetNames[0]];
        const rows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: null });

        let marcadas    = 0;
        let noEncontradas: string[] = [];
        let pedidoActual: any = null;

        for (const row of rows) {

            // Si tiene Referencia, es un nuevo pedido
            if (row["Referencia"]) {
                pedidoActual = {
                    referencia:        row["Referencia"],
                    contacto:          row["Contacto"]          || null,
                    documento_origen:  row["Documento origen"]  || null,
                    fecha_programada:  excelFechaADate(row["Fecha programada"]),
                };
            }

            // Extraer refinterna de la columna de movimiento [R03451] NOMBRE
            const linea = row["Movimiento de existencias/Línea de movimiento"];
            if (!linea || !pedidoActual) continue;

            const match = String(linea).match(/\[([^\]]+)\]/);
            if (!match) continue;

            const refinterna = match[1].trim();

            // Buscar en BD
            const existe = await pool.query(`
                SELECT id FROM refacciones WHERE TRIM(refinterna) = TRIM($1)
            `, [refinterna]);

            if (!existe.rows.length) {
                noEncontradas.push(refinterna);
                continue;
            }

            const id = existe.rows[0].id;

            // Marcar como en envío con datos del pedido
            await pool.query(`
                UPDATE refacciones SET
                    en_envio        = true,
                    fecha_envio     = $1,
                    proveedor_envio = $2,
                    num_pedido      = $3,
                    updated_at      = now()
                WHERE id = $4
            `, [
                pedidoActual.fecha_programada,
                pedidoActual.contacto,
                pedidoActual.referencia,
                id
            ]);

            marcadas++;
        }

        res.json({
            ok: true,
            marcadas,
            noEncontradas,
            noEncontradasCount: noEncontradas.length
        });

    } catch (error) {
        const err = error as Error;
        console.error("ERROR importar-envios:", err.message);
        res.status(500).json({ ok: false, error: err.message });
    }
});

//   app.get("/refacciones/destacadas", async (req, res) => {
//     const inicio = Date.now();
//     try {
//       if (!pool) {
//         log("ERROR", "Pool no disponible", {
//           contexto: "Consulta sin conexión"
//         }, "/database");
//         return res.status(500).json({ ok: false });
//       }
//       const result = await pool.query(`
//         SELECT id, nombreprod, modelo, ubicacion
//         FROM refacciones
//         WHERE destacada = true
//         LIMIT 20
//       `);
//       const duracion = Date.now() - inicio;
//       if (result.rowCount === 0 || duracion > 300) {
//         log("INFO", "Consulta destacadas", {
//           total: result.rowCount,
//           tiempo: `${duracion}ms`
//         }, "/destacadas");
//       }
//       res.json({
//         ok: true,
//         data: result.rows
//       });
//     } catch (err: any) {
//       log("ERROR", "Error SQL destacadas", {
//         message: err.message,
//         code: err.code
//       }, "/database");
//       res.status(500).json({ ok: false });
//     }
// });
app.get("/refacciones/destacadas", async (req, res) => {

    const inicio = Date.now();

    try {

      if (!pool) {
        log("ERROR", "Pool no disponible", {
          contexto: "Consulta sin conexión"
        }, "/database");

        return res.status(500).json({ ok: false });
      }

      const result = await pool.query(`
        SELECT id, nombreprod, refinterna, imagen, cantidad, unidad,
               ubicacion, modelo, nombre_comun
        FROM refacciones
        WHERE destacada = true
        LIMIT 20
      `);

      const duracion = Date.now() - inicio;

      // LOG INTELIGENTE
      if (result.rowCount === 0 || duracion > 300) {
        log("INFO", "Consulta destacadas", {
          total: result.rowCount,
          tiempo: `${duracion}ms`
        }, "/destacadas");
      }

      res.json({
        ok: true,
        data: result.rows
      });

    } catch (err: any) {

      log("ERROR", "Error SQL destacadas", {
        message: err.message,
        code: err.code
      }, "/database");

      res.status(500).json({ ok: false });
    }
});

    // Columnas de refacciones que se pueden editar (se leen de la base de datos y se guardan 5 minutos)
    const COLUMNAS_PROTEGIDAS = new Set(["id", "created_at", "origen"]);
    let cacheColumnas: { set: Set<string>; ts: number } | null = null;
    async function columnasEditables(): Promise<Set<string>> {
      if (cacheColumnas && Date.now() - cacheColumnas.ts < 5 * 60 * 1000) return cacheColumnas.set;
      const r = await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'refacciones'"
      );
      const set = new Set<string>(r.rows.map((x: { column_name: string }) => x.column_name).filter((c: string) => !COLUMNAS_PROTEGIDAS.has(c)));
      cacheColumnas = { set, ts: Date.now() };
      return set;
    }

    app.put("/refacciones/:id", upload.single("imagen"), async (req, res) => {

      log("INFO", "DEBUG archivo", { existeFile: !!req.file, size: req.file?.size, mimetype: req.file?.mimetype, tieneBuffer: !!req.file?.buffer }, "/debug");

      try {
        const { id } = req.params;
        const body = req.body || {};

        if (body.eliminarImagen === "true") {
        await pool.query(
          "UPDATE refacciones SET imagen=NULL WHERE id=$1",
          [id]
        );
      }
        // 🔹 compatibilidad viene como STRING
        let compatibilidad: number[] = [];
        if (body.compatibilidad) {
          try {
            compatibilidad = JSON.parse(body.compatibilidad);
          } catch {
            compatibilidad = [];
          }
        }

        // 🔹 separar campos normales
        const { compatibilidad: _c, imagenUrl: _iu, inputTags: _it, ...campos } = body;

        //  NORMALIZAR ALERTA
        if (campos.alerta_activa !== undefined) {
          campos.alerta_activa = campos.alerta_activa === "true";
        }

        if (campos.stock_minimo !== undefined) {
          campos.stock_minimo = Number(campos.stock_minimo) || 0;
        }
        //  VALIDACIÓN
        if (campos.stock_minimo < 0) {
          return res.status(400).json({
            ok: false,
            error: "El stock mínimo no puede ser negativo"
          });
        }


        const nummaquina = body.nummaquina || null;
        if (nummaquina !== null) {
          campos.nummaquina = nummaquina;
        }

        // NORMALIZAR imagenUrl (puede venir string o array)
        let imagenUrl = body.imagenUrl;

        if (Array.isArray(imagenUrl)) {
          imagenUrl = imagenUrl[0]; // tomamos solo la primera
        }

        // 🔹 si hay archivo → subir 
        if (req.file) {
          if (!req.file.buffer) {
            throw new Error("Buffer de archivo inválido");
          }

          //  Foto en dos tamaños (grande para el zoom, chica para las tarjetas)
          campos.imagen = await subirFotoRefaccion(req.file.buffer, `refaccion_${Date.now()}`);
          }

        //  si NO hay archivo pero sí URL válida
        else if (typeof imagenUrl === "string" && imagenUrl.trim() !== "") {
          campos.imagen = imagenUrl.trim();
        }

        //  actualizar refacción: solo columnas que existen en la tabla (lista de campos permitidos).
        //  Cualquier otro nombre se ignora, así nadie puede meter instrucciones a la base de datos.
        const permitidas = await columnasEditables();
        const ignoradas = Object.keys(campos).filter((k) => !permitidas.has(k));
        if (ignoradas.length) log("WARN", "Campos no permitidos ignorados al editar refacción", { id, ignoradas }, "/refacciones/:id");
        const keys = Object.keys(campos).filter((k) => permitidas.has(k));
        const values = keys.map((k) => (campos as Record<string, unknown>)[k]);

        if (keys.length > 0) {
          const set = keys.map((k, i) => `"${k}"=$${i + 1}`).join(",");

          await pool.query(
            `UPDATE refacciones SET ${set} WHERE id=$${keys.length + 1}`,
            [...values, id]
          );
        }

        //  actualizar compatibilidad: solo si la petición la trae (si no viene, se conserva la que tiene)
        if (Object.prototype.hasOwnProperty.call(body, "compatibilidad")) {
          await pool.query(
            "DELETE FROM refaccion_maquina WHERE refaccion_id=$1",
            [id]
          );

          for (const mid of compatibilidad) {
            await pool.query(
              "INSERT INTO refaccion_maquina (refaccion_id, maquina_id) VALUES ($1,$2)",
              [id, mid]
            );
          }
        }
await verificarStockBajo(Number(id));
        res.json({ ok: true });

      } catch (e) {
  const error = e as Error;

  //  MOSTRAR ERROR CLARO EN CONSOLA
  console.error(" ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  //  Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  //  Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
    });

// Marca o desmarca un movimiento como "ya pasado a Odoo".
// body esperado: { en_odoo: true } o { en_odoo: false }
app.put("/movimientos/:id/odoo", async (req, res) => {

    const { id } = req.params;
    const { en_odoo } = req.body;

    try {

        if (!pool) {
            log("ERROR", "Pool no disponible", {
                contexto: "Consulta sin conexión"
            }, "/database");

            return res.status(500).json({ ok: false });
        }

        await pool.query(
            `UPDATE movimientos SET en_odoo = $1 WHERE id = $2`,
            [en_odoo, id]
        );

        res.json({ ok: true, id: Number(id), en_odoo });

    } catch (err: any) {

        log("ERROR", "Error actualizando en_odoo", {
            message: err.message,
            code: err.code
        }, "/database");

        res.status(500).json({ ok: false });
    }
});

   app.delete("/alertas/:id", async (req, res) => {
  const { id } = req.params;

  try {
    await pool.query(
      "DELETE FROM alertas_stock WHERE id = $1",
      [id]
    );

    res.json({ message: "Alerta eliminada" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al eliminar" });
  }
});

app.post("/upload-masivo", upload.array("imagenes"), async (req, res) => {
  const resultados = [];
  let ok = 0;
let noMatch = 0;
let errores = 0;
let sinId = 0;
let noImagen = 0;

  try {
    const files = (req.files as Express.Multer.File[]) || [];

if (files.length === 0) {
  return res.status(400).json({
    ok: false,
    error: "No se enviaron imágenes"
  });
}
      for (const file of files) {
        // 1. Validar que sea imagen
        if (!file.mimetype.startsWith("image/")) {
          resultados.push({ file: file.originalname, status: "no_es_imagen" });
          continue;
        }

        // 2. Extraer ID del nombre
        const match = file.originalname.match(/refaccion_(\d+)/);
const numero = match ? match[1] : null;

if (!numero) {
  resultados.push({ file: file.originalname, status: "sin_id" });
  continue;
}

// 🔥 buscar por imagen antigua (supabase)
const ref = await pool.query(
  "SELECT id FROM refacciones WHERE imagen LIKE $1",
  [`%${numero}%`]
);

if (ref.rowCount === 0) {
  resultados.push({ file: file.originalname, status: "no_match" });
  console.log(`✔ OK: ${ok} | ❌ noMatch: ${noMatch}`);
  continue;
}

const id = ref.rows[0].id;

if (!file.buffer) {
  resultados.push({ file: file.originalname, status: "sin_buffer" });
  continue;
}

      // 4 y 5. Foto en dos tamaños (mismo nombre base que antes)
      const subida = { Location: await subirFotoRefaccion(file.buffer, `refacciones/refaccion_${id}`) };

      // 6. Guardar en DB (SOLO imagen)
      await pool.query(
        "UPDATE refacciones SET imagen = $1 WHERE id = $2",
        [subida.Location, id]
      );
      console.log("Procesando:", file.originalname);

      resultados.push({ file: file.originalname, status: "ok" });
      ok++;
    }

    res.json({
  ok: true,
  total: files.length,
  subidas: ok,
  noMatch,
  sinId,
  noImagen,
  errores,
  resultados
});

  } catch (error) {
    console.error("🔥 ERROR MASIVO:", error);

    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Error desconocido"
    });
  }
});

export async function verificarStockBajo(refaccionId: number) {
  try {

    const { rows } = await pool.query(
      `SELECT * FROM refacciones WHERE id = $1`,
      [refaccionId]
    );

    const r = rows[0];
    if (!r) return;

    if (!r.alerta_activa) return;

    const estadoActual = r.cantidad <= r.stock_minimo ? "BAJO" : "OK";
    const estadoAnterior = r.ultimo_estado_stock || "OK";

    // 🧠 SOLO reaccionar si hubo cambio
   // Solo evita spam si está en OK
if (estadoActual === "OK" && estadoAnterior === "OK") return;

    // 🔴 CAMBIO: OK → BAJO
    if (estadoActual === "BAJO") {
  await pool.query(
    `INSERT INTO alertas_stock (refaccion_id, mensaje)
     VALUES ($1, $2)`,
    [
      refaccionId,
      `Stock bajo: ${r.nombreprod} (Quedan ${r.cantidad})`
    ]
  );
}

    // 🟢 CAMBIO: BAJO → OK
    if (estadoActual === "OK") {
      await pool.query(
        `UPDATE alertas_stock 
         SET leida = true 
         WHERE refaccion_id = $1 AND leida = false`,
        [refaccionId]
      );
    }

    // 🔥 Guardar nuevo estado
    await pool.query(
      `UPDATE refacciones 
       SET ultimo_estado_stock = $1 
       WHERE id = $2`,
      [estadoActual, refaccionId]
    );

  } catch (error) {
    console.error("Error verificando stock:", error);
  }
}

app.get("/alertas", async (_, res) => {
    try {
        const { rows } = await pool.query(`
            SELECT a.*, r.nombreprod, r.estado_stock
            FROM alertas_stock a
            JOIN refacciones r ON r.id = a.refaccion_id
            WHERE r.estado_stock = 'urgente'
            ORDER BY a.fecha DESC
        `);
        res.json(rows);
    } catch (error) {
        console.error(error);
        res.json([]);
    }
});

app.put("/alertas/:id/leida", async (req, res) => {
  const { id } = req.params;

  await pool.query(
    `UPDATE alertas_stock SET leida = true WHERE id = $1`,
    [id]
  );
await verificarStockBajo(Number(id));
  res.json({ ok: true });
});
    // Borrar refacción POR ID
    app.delete("/refacciones/:id", async (req, res) => {

      try {
        const { id } = req.params;

        await pool.query(
          "DELETE FROM refacciones WHERE id = $1",
          [id]
        );
await verificarStockBajo(Number(id));
        res.json({ ok: true });
      } catch (error) {
  const err = error as Error;

  console.log("❌ ERROR REAL:", err.message);
  console.log("STACK:", err.stack);

  log("ERROR", "Error capturado", {
    message: err.message,
    stack: err.stack
  }, "/server");

  res.status(500).json({ ok: false, error: err.message });
}
    });
    
    // PREVIEW EXCEL NO FUNCIONA
    app.post(
      "/preview-excel",
      upload.single("file"),
      async (req, res) => {
        try {
          const workbook = XLSX.read(req.file!.buffer);
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const rows: any[] = XLSX.utils.sheet_to_json(sheet);

          const nuevos: any[] = [];
          const actualizar: any[] = [];

          for (const row of rows) {
            if (!row.refInterna) continue;

            const existe = await pool.query(
              "SELECT id, cantidad FROM refacciones WHERE refinterna = $1",
              [row.refInterna]
            );

            if (existe.rows.length > 0) {
              actualizar.push({
                refInterna: row.refInterna,
                cantidadActual: existe.rows[0].cantidad,
                cantidadNueva: Number(row.cantidad) || 0
              });
            } else {
              nuevos.push(row);
            }
          }

          res.json({
            ok: true,
            nuevos,
            actualizar
          });

        } catch (error) {
  const err = error as Error;

  console.log("❌ ERROR REAL:", err.message);
  console.log("STACK:", err.stack);

  log("ERROR", "Error capturado", {
    message: err.message,
    stack: err.stack
  }, "/server");

  res.status(500).json({ ok: false, error: err.message });
}
      }
    );
    // LIMPIAR CANTIDAD
    function limpiarCantidad(valor: any): number {
      if (valor === null || valor === undefined) return 0;

      const num = Number(valor);

      if (isNaN(num)) return 0;

      return Math.floor(num); // ⬅️ redondea hacia abajo
    }

// Obtener lista de aplicaciones disponibles
app.get("/aplicaciones-lista", async (req, res) => {
    res.json([
        // ISBM
        "MAQUINA ISBM 2 - AOKI SBIII-500-150",
        "MAQUINA ISBM 3 - AOKI SBIII-500-150",
        "MAQUINA ISBM 4 - AOKI SBIII-500-150",
        "MAQUINA ISBM 5 - AOKI SBIII-500-150",
        "MAQUINA ISBM 6 - AOKI SBIII-500-150",
        "MAQUINA ISBM 7 - ASB 150DP",
        "MAQUINA ISBM 8 - ASB 150DP",
        "MAQUINA ISBM 9 - ASB 150DP",
        "MAQUINA ISBM 10 - ASB 150 DP STD",
        "MAQUINA ISBM 12M #1 - ASB 12M",
        "MAQUINA ISBM 12M #2 - ASB 12M",
        // INYECTORAS
        "MAQUINA INYECTORA 1 - NISSEI FS 160",
        "MAQUINA INYECTORA 2 - KRAUSS MAFFEI KM110",
        "MAQUINA INYECTORA 3 - NISSEI FN3000",
        "MAQUINA INYECTORA 4 - NISSEI FNX280",
        "MAQUINA INYECTORA 5 - NISSEI FNX280",
        "MAQUINA INYECTORA 6 - SUMITOMO SYSTEC 280",
        "MAQUINA INYECTORA 7 - SUMITOMO SYSTEC 580",
        "MAQUINA INYECTORA 8 - SUMITOMO INTELECT2 S 220",
        "MAQUINA INYECTORA 9 - SUMITOMO SYSTEC 280 #2",
        "MAQUINA INYECTORA 10 - SUMITOMO SYSTEC 580 #2",
        "MAQUINA INYECTORA 11 - NISSEI FNX220",
        // ENLAINADORAS
        "ENLAINADORA 1 - AUTING SMN-03",
        "ENLAINADORA 2 - AUTING LSM-025",
        "ENLAINADORA 3 - AUTING LSM-025",
        // OTRAS MÁQUINAS
        "MAQUINA REVOLVEDORA 1",
        "MAQUINA REVOLVEDORA 2 - XHS-50KGS",
        "MOLINO PAGANI 1",
        "MOLINO RAPID 2",
        "MOLINO RAPID 3",
        // TERMOREGULADORES
        "TERMOREGULADOR PARA AOKI'S",
        "TERMOREGULADOR ISBM 7 - PIOVAN TH0118F",
        "TERMOREGULADOR ISBM 8 - PIOVAN TH0118F",
        "TERMOREGULADOR ISBM 9 - PIOVAN TH0118F(BM)",
        "TERMOREGULADOR ISBM 9 - PIOVAN TH0118F(CC)",
        "TERMOREGULADOR ISBM 10 - PIOVAN TH0118",
        "TERMOREGULADOR ISBM 12M - PIOVAN TH05",
        // CHILLERS ISBM
        "CHILLER ISBM 8 - PIOVAN MOD. 620",
        "CHILLER ISBM 3, 4 & 5 - PIOVAN MOD. 620",
        "CHILLER ISBM 6 & 7 - PIOVAN MOD. 620",
        "CHILLER ISBM 7 - EUROKLIMAT EK-602",
        "CHILLER ISBM 10 - FRIGEL RSD 210",
        "CHILLER ISBM 9 - FRIGEL RSD 210/24E",
        "CHILLER ISBM 12M - PRASAD WECO 13L",
        // CHILLERS INYECTORAS
        "CHILLER INY 1 - FRIGEL RSD 80",
        "CHILLER INY 2 - FRIGEL RSD 80",
        "CHILLER INY 3 - FRIGEL RSD 80",
        "CHILLER INY 4 - FRIGEL RSD 80",
        "CHILLER INY 5 - FRIGEL RSD 80",
        "CHILLER INY 6 - FRIGEL RSD 180",
        "CHILLER INY 7 - PIOVAN MOD. 1420",
        "CHILLER INY 8 - FRIGEL RSD 180",
        "CHILLER INY 9 - FRIGEL RSD180",
        "CHILLER INY 10 - FRIGEL RCD300",
        // MOLDES TAPAS
        "MOLDE TAPA 70mm ESPEJO - 4 CAVIDADES TDM",
        "MOLDE TAPA 89mm ESPEJO - 4 CAVIDADES",
        "MOLDE TAPA 96mm ESPEJO - 4 CAVIDADES STACKTECK",
        "MOLDE TAPA 110mm ESPEJO #1 - 4 CAVIDADES STACKTECK",
        "MOLDE TAPA 110mm ESPEJO #2 - 4 CAVIDADES STACKTECK",
        "MOLDE TAPA VERTEDERO (CUERPOS)",
        "MOLDE TAPA VERTEDERO (ACCESORIOS)",
        "MOLDE TAPA 110mm EROSIONADA #1 - 8 CAVIDADES STACKTECK",
        "MOLDE TAPA 110mm EROSIONADA #2 - 8 CAVIDADES STACKTECK",
        "MOLDE TAPA 110mm EROSIONADA #3 - 8 CAVIDADES STACKTECK",
        "MOLDE TAPA CUBETA 19L - 1 CAVIDAD CALFRAMAX",
        "MOLDE TAPA CUBETA 19L - 1 CAVIDAD TOP GRADE",
        "MOLDE TAPA 63mm - 4 CAVIDADES TOP GRADE",
        // MOLDES CUBETAS
        "MOLDE CUBETA 19L - 1 CAVIDAD CALFRAMAX",
        "MOLDE CUBETA 19L IML - 1 CAVIDAD SYBRIDGE",
        "MOLDE CUBETA 19L IML #2 - 1 CAVIDAD TOP GRADE",
        // MOLDES BT
        "MOLDE BT-0940 (46 Oz y 600gr)",
        "MOLDE BT-1630 (KILO GEL)",
        "MOLDE BT-2160 (MG)",
        "MOLDE BT-2161 (MGL, MGA, MGE, LL)",
        "MOLDE BT-2710 (GLC)",
        "MOLDE BT-2711 (GLC)",
        "MOLDE BT-2220 (GC 3.7)",
        "MOLDE BT-2330 (250gr GEL)",
        "MOLDE BT-2711 (VITROLERO 4010ML)",
        // MOLDES NC
        "MOLDE 368KA0309 (MIELERO)",
        "MOLDE 408K1546 (LITRO ANILLADO)",
        "MOLDE 408K1546 (CGL)",
        "MOLDE 448KA3033 (NUCOLATO)",
        "MOLDE 368NC0115 (MGC 64Oz #1)",
        "MOLDE 388NC0146 (MGC 64Oz #2)",
        "MOLDE 398NC0156 (GC 3.7)",
        "MOLDE 458NC0366 (MGC 52Oz #1)",
        "MOLDE 458NC0367 (MGC 52Oz #2)",
        "MOLDE 468NC0433 (MGC 52OZ #3)",
        "MOLDE 458NC0368 (MEGA HDPE)",
        // COMPRESORES Y SECADORES
        "COMPRESOR AF 1 - CE6",
        "SECADOR AF 1 - HPEYT6",
        "TORRE BAC 1 - VFL02432J",
        "COMPRESOR AF 2 - L6B",
        "SECADOR AF 2 - HPEYT7.5",
        "TORRE BAC 2 - PFL02432H",
        "COMPRESOR B&M 1 - BVH9H3N 75HP",
        "SECADOR B&M 1 - 80300",
        "COMPRESOR B&M 2 - VH9H3N 125HP",
        "SECADOR B&M 2 - 80300",
        "COMPRESOR SULLAIR 1 - LS1260XHWC",
        "SECADOR SULLAIR 1 - SRD190AC",
        "COMPRESOR SULLAIR 2 - SN75S-12",
        "SECADOR SULLAIR 2 - SR+600",
        // SISTEMAS
        "SISTEMA RED DE AGUA REYMSA",
        "SISTEMA RED DE AGUA FRIGEL",
        "SISTEMA RED DE AGUA",
        "SUBESTACION ELECTRICA",
        "TRANSPORTES",
        "TALLER CNC",
        // OTROS
        "MAQUINA BARREDORA - ADVANCE WARRIOR ST",
        "MAQUINA BARREDORA - T70",
        "FILTRADORA DE ACEITE 1 - FOCUS 800/110V",
        "FILTRADORA DE ACEITE 2 - FOCUS 800/110V",
        "SOPLADORA DE MOCHILA STHIL BR-420",
        "ROBOT IML - SYSTEM E1-BASIC #1",
        "ROBOT IML - SYSTEM E1-BASIC #2",
        "MAQUINA DE SERIGRAFIA",
        "MAQUINA DE TAMPOGRAFIA",
    ]);
});


app.put("/movimientos/:id/odoo", async (req, res) => {
    try {
        const { id } = req.params;
        const { en_odoo } = req.body;
        await pool.query(`UPDATE movimientos SET en_odoo = $1 WHERE id = $2`, [en_odoo, id]);
        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Actualizar aplicaciones de una refacción
app.put("/refacciones/:id/aplicaciones", async (req, res) => {
    try {
        const { id } = req.params;
        const { aplicaciones } = req.body;

        await pool.query(`
            UPDATE refacciones SET aplicaciones = $1, updated_at = now()
            WHERE id = $2
        `, [aplicaciones, id]);

        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.post(
  "/importar-odoo",
  upload.single("file"),
  async (req, res) => {
    try {
      const workbook = XLSX.read(req.file!.buffer);
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows: any[] = XLSX.utils.sheet_to_json(sheet);

      let insertados = 0;
      let actualizados = 0;
      const nuevos: any[] = [];
      let omitidas = 0;

      for (const row of rows) {

        // 🔄 Mapear columnas
        const data: any = {};
        for (const colOdoo in mapOdoo) {
          const colBD = mapOdoo[colOdoo];
          data[colBD] = row[colOdoo];
        }

        if (!data.refInterna) continue;

        const existe = await pool.query(
          "SELECT id FROM refacciones WHERE refinterna = $1",
          [data.refInterna]
        );

        // =========================
        // 🔄 UPDATE
        // =========================
        if (existe.rows.length > 0) {

          const refaccionId = existe.rows[0].id;

          // 🔹 Obtener palabras actuales
          // const actual = await pool.query(
          //   "SELECT palclave FROM refacciones WHERE refinterna = $1",
          //   [data.refInterna]
          // );
          const actual = await pool.query(
          "SELECT palclave, cantidad, en_envio FROM refacciones WHERE refinterna = $1",
          [data.refInterna]
          );

          const palActual = actual.rows[0]?.palclave || "";
          const cantidadAntes = actual.rows[0]?.cantidad  || 0;
          const estaEnEnvio   = actual.rows[0]?.en_envio  || false;
          const cantidadNueva = limpiarCantidad(data.cantidad) || 0;
          const palNuevaRaw = data.palClave || "";

          // ← Si estaba en envío y el stock subió, desactivar envío
          const stockSubio = cantidadNueva > cantidadAntes;
          const desactivarEnvio = estaEnEnvio && stockSubio;

          function procesarPalabras(texto: string) {
            return texto
              .replace(/"/g, "")
              .replace(/;/g, ",")
              .split(",")
              .map(p => p.trim().toLowerCase())
              .filter(Boolean);
          }

          const arrActual = procesarPalabras(palActual);
          const arrNueva = procesarPalabras(palNuevaRaw);

          const merged = [...new Set([...arrActual, ...arrNueva])];
          const palFinal = merged.join(", ");

          // 🔥 UPDATE CON RETURNING
          const update = await pool.query(
            `
            UPDATE refacciones 
            SET cantidad = $1, palclave = $2 
            ${desactivarEnvio ? ", en_envio = false, fecha_envio = NULL" : ""}
            WHERE refinterna = $3
            RETURNING id
            `,
            [cantidadNueva, palFinal, data.refInterna]);

          actualizados++;

          // 🔥 ALERTA AQUÍ
          await verificarStockBajo(update.rows[0].id);

        } 
        
        // =========================
        // 🆕 INSERT
        // =========================
        else {

          // Si se borró a mano desde la app, no se vuelve a crear
          const borrada = await pool.query("SELECT 1 FROM refacciones_borradas WHERE upper(refinterna) = upper($1)", [String(data.refInterna)]).catch(() => ({ rows: [] as any[] }));
          if (borrada.rows.length) { omitidas++; continue; }

          const insert = await pool.query(
            `
            INSERT INTO refacciones
            (nombreprod, refinterna, cantidad, unidad, palclave)
            VALUES ($1,$2,$3,$4,$5)
            RETURNING id
            `,
            [
              data.nombreProd,
              data.refInterna,
              limpiarCantidad(data.cantidad) || 0,
              data.unidad,
              data.palClave
            ]
          );

          const refaccionId = insert.rows[0].id;

          // 🔥 ALERTA TAMBIÉN EN NUEVOS
          await verificarStockBajo(refaccionId);

          nuevos.push(data);
          insertados++;
        }
      }

      res.json({
        ok: true,
        insertados,
        actualizados,
        omitidas,
        nuevos
      });

    } catch (error) {
      const err = error as Error;

      console.log("❌ ERROR REAL:", err.message);
      console.log("STACK:", err.stack);

      log("ERROR", "Error capturado", {
        message: err.message,
        stack: err.stack
      }, "/server");

      res.status(500).json({ ok: false, error: err.message });
    }
  }
);


    app.get("/test-alerta/:id", async (req, res) => {
  const { id } = req.params;

  await verificarStockBajo(Number(id));

  res.json({ ok: true });
});
    // REFACCIONES PAGINADAS, CON BUSQUEDA Y FILTRO DE STOCK
    app.get("/refacciones-paginadas", async (req, res) => {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 24;
      const offset = (page - 1) * limit;

      const search = req.query.search
        ? `%${req.query.search}%`
        : "%";

      const stock = req.query.stock || "";

      try {
        const data = await pool.query(
          `
          SELECT *
          FROM refacciones
          WHERE (
            nombreprod ILIKE $1
            OR refinterna ILIKE $1
            OR palclave ILIKE $1
          )
          AND (
            $2 = ''
            OR ($2 = 'ok' AND cantidad >= 5)
            OR ($2 = 'low' AND cantidad BETWEEN 1 AND 4)
            OR ($2 = 'zero' AND cantidad = 0)
          )
          ORDER BY id ASC
          LIMIT $3 OFFSET $4
          `,
          [search, stock, limit, offset]
        );

        const total = await pool.query(
          `
          SELECT COUNT(*)
          FROM refacciones
          WHERE (
            nombreprod ILIKE $1
            OR refinterna ILIKE $1
            OR palclave ILIKE $1
          )
          AND (
            $2 = ''
            OR ($2 = 'ok' AND cantidad >= 5)
            OR ($2 = 'low' AND cantidad BETWEEN 1 AND 4)
            OR ($2 = 'zero' AND cantidad = 0)
          )
          `,
          [search, stock]
        );

        res.json({
          rows: data.rows,
          total: Number(total.rows[0].count),
          page,
          limit
        });

      } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
    });
    // OPCIONES PARA FILTRAR MAQUINAS
    app.get("/opciones/categorias", (_req, res) => {
      const categorias = [
        "Maquinas",
        "Moldes",
        "Compresores",
        "Red de Agua",
        "Subestacion",
        "Transportes",
        "Equipos Auxiliares",
        "Servicios"
      ];

      res.json(categorias.map(c => ({ valor: c })));
    });
    //  OPCIONES POR MAQUINAMOD 
    app.get("/opciones/maquinamod", (_req, res) => {
      const maquinas = [
        "AOKI",
        "ASB",
        "NISSEI",
        "SUMITOMO",
        "ENLAINADORA",
        "REVOLVEDORA",
        "MOLINO",
        "TOLVAS/SECADOR/ACOND.",
        "DESHUM. CABINA",
        "TERMORREGULADOR",
        "CHILLER"
      ];

      res.json(maquinas.map(m => ({ valor: m })));
    });
    // OPCIONES MAQUINAS ESPECIFICAS
    app.get("/opciones/maquinaesp", (_req, res) => {
      const especificas = [
        // MAQUINAS
        "AOKI SBIII-500-150",
        "ASB 150DP",
        "ASB 150 DP STD",
        "ASB 12M",
        "NISSEI FS 160",
        "NISSEI FN3000",
        "NISSEI FNX280",
        "NISSEI FNX220",
        "SUMITOMO SYSTEC 280",
        "SUMITOMO SYSTEC 580",
        "SUMITOMO INTELECT2 S 220",
        "AUTING SMN-03",
        "AUTING LSM-025",
        "XHS-50KGS",
        "PAGANI",
        "RAPID",
        // TOLVAS, SECADORES
        "MATSUI HD-200",
        "MATSUI HD-300",
        "PIOVAN G35",
        "TOSHIBA ASB01",
        "INCYCLE 24K",
        "SML-150",
        "INCYCLE 75K",
        "PIOVAN T200",
        "PIOVAN TN300",
        "PIOVAN T200/G45",
        "PIOVAN TN300/ESP30",
        // DESHUMIDIFICADORES
        "MATSUI AMD1400",
        "MATSUI AMD1400G",
        "BLUE AIR MSP10",
        "PIOVAN RPA400",
        "PIOVAN RPA1200",
        //TERMOREGULADORES
        "PIOVAN TH0118F",
        "PIOVAN TH0118F(BM)",
        "PIOVAN TH0118F(CC)",
        "PIOVAN TH05",
        // CHILLERS
        "CHILLER PIOVAN MOD. 620",
        "CHILLER EUROKLIMAT EK-602",
        "CHILLER FRIGEL RSD 210",
        "CHILLER FRIGEL RSD 210/24E",
        "CHILLER PRASAD WECO 13L",
        "CHILLER FRIGEL RSD 80",
        "CHILLER FRIGEL RSD 180",
        "CHILLER PIOVAN MOD. 1420",
        "CHILLER FRIGEL RCD300"
      ];

      res.json(especificas.map(e => ({ valor: e })));
    });
    // REFACCIONES FILTRADAS POR CATEGORIA PRINCIPAL, MODELO DE MAQUINA Y MAQUINA ESPECIFICA
    app.get("/refacciones-filtradas", async (req, res) => {
      const { categoriaprin, maquinamod, maquinaesp } = req.query;

      try {
        const result = await pool.query(
          `
          SELECT *
          FROM refacciones
          WHERE categoriaprin = $1
            AND maquinamod = $2
            AND maquinaesp = $3
          `,
          [categoriaprin, maquinamod, maquinaesp]
        );

        res.json(result.rows);
      } catch (error) {
  const err = error as Error;

  console.log("❌ ERROR REAL:", err.message);
  console.log("STACK:", err.stack);

  log("ERROR", "Error capturado", {
    message: err.message,
    stack: err.stack
  }, "/server");

  res.status(500).json({ ok: false, error: err.message });
}
    });
    // REFACCIONES COMPATIBLES
    app.post("/refacciones/:id/compatibles", async (req, res) => {

      const refaccionId = req.params.id;
      const maquinas: number[] = req.body.maquinas || [];

      try {
        await pool.query(
          "DELETE FROM refaccion_maquina WHERE refaccion_id = $1",
          [refaccionId]
        );

        for (const maquinaId of maquinas) {
          await pool.query(
            "INSERT INTO refaccion_maquina (refaccion_id, maquina_id) VALUES ($1, $2)",
            [refaccionId, maquinaId]
          );
        }

        res.json({ ok: true });
      } catch (error) {
  const err = error as Error;

  console.log("❌ ERROR REAL:", err.message);
  console.log("STACK:", err.stack);

  log("ERROR", "Error capturado", {
    message: err.message,
    stack: err.stack
  }, "/server");

  res.status(500).json({ ok: false, error: err.message });
}
    });
    // ---
    app.get("/refacciones/:id/compatibles", async (req, res) => {

      try {
        const { id } = req.params;

        const r = await pool.query(
          "SELECT maquina_id FROM refaccion_maquina WHERE refaccion_id=$1",
          [id]
        );

        res.json({
          maquinas: r.rows.map(x => x.maquina_id)
        });
      } catch (e) {
        res.status(500).json({ ok:false });
      }
    });
   
    
    app.get("/refacciones/:id", async (req, res) => {
      try {
        const { id } = req.params;
        const result = await pool.query(`
          SELECT r.*, COALESCE(
          json_agg(t.nombre) FILTER (WHERE t.nombre IS NOT NULL), '[]') AS tags
          FROM refacciones r
          LEFT JOIN refacciones_tags rt ON r.id = rt.refaccion_id
          LEFT JOIN tags t ON t.id = rt.tag_id
          WHERE r.id = $1
          GROUP BY r.id
        `, [id]
        );
        

        if (result.rows.length === 0) {
          return res.status(404).json({ ok: false });
        }

        const refaccion = result.rows[0];

        // Obtenemos  para incluirla directamente
        const comp = await pool.query(
          "SELECT maquina_id FROM refaccion_maquina WHERE refaccion_id = $1",
          [id]
        );
        // refaccion. = comp.rows.map(r => r.maquina_id);

        res.json(refaccion);
      } catch (error) {
  
        const err = error as Error;
        console.log("❌ ERROR REAL:", err.message);
        console.log("STACK:", err.stack);
        log("ERROR", "Error capturado", { message: err.message, stack: err.stack }, "/server");

        res.status(500).json({ ok: false, error: err.message });
      }
    });

    app.get("/maquinas", async (req, res) => {
      try {
        const r = await pool.query(`
          SELECT id, categoriaprin, maquinamod, maquinaesp, nombre
          FROM maquinas
          ORDER BY 
            CASE categoriaprin
              WHEN 'ISBM' THEN 1
              WHEN 'INYECTORA' THEN 2
              WHEN 'ENLAINADORA' THEN 3
              WHEN 'REVOLVEDORA' THEN 4
              WHEN 'MOLINO' THEN 5
              WHEN 'TOLVAS/SECADOR/ACOND.' THEN 6
              WHEN 'DESHUMIDIFICADORES' THEN 7
              WHEN 'TERMOREGULADORES' THEN 8
              WHEN 'CHILLERS' THEN 9
              WHEN 'OTROS' THEN 10
              ELSE 99
            END,
            maquinamod
        `);

        res.json(r.rows);

      } catch (e) {
        res.status(500).json({ ok:false, error:(e as Error).message });
      }
    });
    // OPCIONES PARA NUMERO DE MAQUINA
    app.get("/opciones/nummaquina", async (req, res) => {
      const r = await pool.query(
        "SELECT valor FROM opciones_nummaquina ORDER BY valor"
      );
      res.json(r.rows);
    });
    // REFACCIONES POR MAQUINA ID
    app.get("/refacciones-por-maquina/:id", async (req, res) => {
      try {
        const { id } = req.params;

        const { rows } = await pool.query(`
          SELECT r.*
          FROM refacciones r
          JOIN refaccion_maquina rm ON rm.refaccion_id = r.id
          WHERE rm.maquina_id = $1
        `, [id]);
  log("INFO", "Maquina ID recibido", { maquinaId: id }, "/maquinas");
        res.json(rows);
      } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
      
    });
    // REFACCIONES POR MODELO DE MAQUINA
    // app.get("/refacciones-por-maquinamod", async (req, res) => {
    //   try {
    //     const { maquinamod } = req.query;

    //     const { rows } = await pool.query(`
    //       SELECT DISTINCT r.*
    //       FROM refacciones r
    //       JOIN refaccion_maquina rm ON rm.refaccion_id = r.id
    //       JOIN maquinas m ON m.id = rm.maquina_id
    //       WHERE LOWER(TRIM(m.maquinamod)) = LOWER(TRIM($1))
    //     `, [maquinamod]);

    //     (log)("INFO", "Refacciones por modelo obtenidas", { cantidad: rows.length }, "/refacciones-por-maquinamod");

    //     res.json(rows);
    //   } catch (e) {
    //     const error = e as Error;
    //     log("ERROR", "Error capturado", { message: error.message, stack: error.stack }, "/server");
    //     res.status(500).json([]);
    //   }
      
    // });
    
    // Obtener todos los proveedores
app.get("/proveedores", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT * FROM proveedores ORDER BY nombre ASC
        `);
        res.json(resultado.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Obtener un proveedor por id
app.get("/proveedores/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const resultado = await pool.query(`SELECT * FROM proveedores WHERE id = $1`, [id]);
        if (!resultado.rows.length) return res.status(404).json({ error: "No encontrado" });
        res.json(resultado.rows[0]);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Crear proveedor
app.post("/proveedores", upload.single("imagen"), async (req, res) => {
    try {
        const {
            nombre, ubicacion, pagina_web, telefono, correo,
            contacto1_nombre, contacto1_numero,
            contacto2_nombre, contacto2_numero,
            horario, descripcion
        } = req.body;

        let imagen = null;

        if (req.file) {
            const ext = req.file.originalname.split(".").pop();
            const fileName = `proveedor_${Date.now()}.${ext}`;
            const compressedBuffer = await sharp(req.file.buffer)
                .resize(600)
                .jpeg({ quality: 75 })
                .toBuffer();
            const result = await s3.upload({
                Bucket: process.env.AWS_BUCKET_NAME!,
                Key: fileName,
                Body: compressedBuffer,
                ContentType: "image/jpeg"
            }).promise();
            imagen = result.Location;
        }

        const resultado = await pool.query(`
            INSERT INTO proveedores
            (nombre, ubicacion, pagina_web, telefono, correo,
             contacto1_nombre, contacto1_numero,
             contacto2_nombre, contacto2_numero,
             horario, imagen, descripcion)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            RETURNING *
        `, [nombre, ubicacion, pagina_web, telefono, correo,
            contacto1_nombre, contacto1_numero,
            contacto2_nombre, contacto2_numero,
            horario, imagen, descripcion]);

        res.json({ ok: true, proveedor: resultado.rows[0] });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Actualizar proveedor
// app.put("/proveedores/:id", upload.single("imagen"), async (req, res) => {
//     try {
//       console.log("BODY:", req.body);      // ← agrega esto
//         console.log("FILE:", req.file);
//         const { id } = req.params;
//         const {
//             nombre, ubicacion, pagina_web, telefono, correo,
//             contacto1_nombre, contacto1_numero,
//             contacto2_nombre, contacto2_numero,
//             horario, descripcion, eliminarImagen
//         } = req.body;

//         let imagen = undefined;

//         if (eliminarImagen === "true") {
//             imagen = null;
//         } else if (req.file) {
//             const ext = req.file.originalname.split(".").pop();
//             const fileName = `proveedor_${Date.now()}.${ext}`;
//             const compressedBuffer = await sharp(req.file.buffer)
//                 .resize(600)
//                 .jpeg({ quality: 75 })
//                 .toBuffer();
//             const result = await s3.upload({
//                 Bucket: process.env.AWS_BUCKET_NAME!,
//                 Key: fileName,
//                 Body: compressedBuffer,
//                 ContentType: "image/jpeg"
//             }).promise();
//             imagen = result.Location;
//         }

//         const setImagen = imagen !== undefined ? ", imagen = $13" : "";
//         const valores = [
//             nombre, ubicacion, pagina_web, telefono, correo,
//             contacto1_nombre, contacto1_numero,
//             contacto2_nombre, contacto2_numero,
//             horario, descripcion, id
//         ];
//         if (imagen !== undefined) valores.splice(11, 0, imagen);

//         await pool.query(`
//             UPDATE proveedores SET
//                 nombre = $1, ubicacion = $2, pagina_web = $3,
//                 telefono = $4, correo = $5,
//                 contacto1_nombre = $6, contacto1_numero = $7,
//                 contacto2_nombre = $8, contacto2_numero = $9,
//                 horario = $10, descripcion = $11,
//                 updated_at = now()
//                 ${setImagen}
//             WHERE id = $${imagen !== undefined ? 13 : 12}
//         `, valores);

//         res.json({ ok: true });
//     } catch (error) {
//         console.error(error);
//         res.status(500).json({ error: "Error servidor" });
//     }
// });
app.put("/proveedores/:id", upload.single("imagen"), async (req, res) => {
    try {
        const { id } = req.params;
        const {
            nombre, ubicacion, pagina_web, telefono, correo,
            contacto1_nombre, contacto1_numero,
            contacto2_nombre, contacto2_numero,
            horario, descripcion, eliminarImagen
        } = req.body;

        console.log("BODY:", req.body);
        console.log("FILE:", req.file?.originalname);

        // Obtener imagen actual
        const actual = await pool.query("SELECT imagen FROM proveedores WHERE id=$1", [id]);
        let imagen = actual.rows[0]?.imagen ?? null;

        if (eliminarImagen === "true") {
            imagen = null;
        } else if (req.file) {
            const ext = req.file.originalname.split(".").pop();
            const fileName = `proveedor_${Date.now()}.${ext}`;
            const compressedBuffer = await sharp(req.file.buffer)
                .resize(600)
                .jpeg({ quality: 75 })
                .toBuffer();
            const result = await s3.upload({
                Bucket: process.env.AWS_BUCKET_NAME!,
                Key: fileName,
                Body: compressedBuffer,
                ContentType: "image/jpeg"
            }).promise();
            imagen = result.Location;
        }

        await pool.query(`
            UPDATE proveedores SET
                nombre = $1,
                ubicacion = $2,
                pagina_web = $3,
                telefono = $4,
                correo = $5,
                contacto1_nombre = $6,
                contacto1_numero = $7,
                contacto2_nombre = $8,
                contacto2_numero = $9,
                horario = $10,
                descripcion = $11,
                imagen = $12,
                updated_at = now()
            WHERE id = $13
        `, [
            nombre, ubicacion, pagina_web, telefono, correo,
            contacto1_nombre, contacto1_numero,
            contacto2_nombre, contacto2_numero,
            horario, descripcion, imagen, id
        ]);

        res.json({ ok: true });
    } catch (error) {
        const err = error as Error;
        console.error("ERROR PUT proveedor:", err.message);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Eliminar proveedor
app.delete("/proveedores/:id", async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query(`DELETE FROM proveedores WHERE id = $1`, [id]);
        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Obtener todas las refacciones con stock bajo
// app.get("/stock-bajo", async (req, res) => {
//     try {
//         const resultado = await pool.query(`
//             SELECT
//                 id, nombreprod, refinterna, modelo, marca,
//                 cantidad, stock_minimo, ubicacion, imagen,
//                 estado_stock, fecha_alerta, unidad,
//                 EXTRACT(DAY FROM now() - COALESCE(fecha_alerta, created_at))::int AS dias_en_alerta
//             FROM refacciones
//             WHERE alerta_activa = true
//             AND (oculta = false OR oculta IS NULL)
//             ORDER BY nombreprod ASC
//         `);
//         res.json(resultado.rows);
//     } catch (error) {
//         console.error(error);
//         res.status(500).json({ error: "Error servidor" });
//     }
// });
app.get("/stock-bajo", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT
                r.id, r.nombreprod, r.refinterna, r.imagen, r.ubicacion,
                r.cantidad, r.stock_minimo, r.unidad, r.modelo, r.marca,
                r.estado_stock, r.fecha_alerta,
                EXTRACT(DAY FROM now() - COALESCE(r.fecha_alerta, r.created_at))::int AS dias_en_alerta,

                -- ← agrega esto
                COALESCE(m30.total, 0)  AS salidas_30dias,
                COALESCE(m90.total, 0)  AS salidas_90dias,
                m_ultima.fecha          AS ultima_salida

            FROM refacciones r

            -- Salidas últimos 30 días
            LEFT JOIN (
                SELECT refaccion_id, SUM(cantidad) AS total
                FROM movimientos
                WHERE fecha >= now() - interval '30 days'
                GROUP BY refaccion_id
            ) m30 ON m30.refaccion_id = r.id

            -- Salidas últimos 90 días
            LEFT JOIN (
                SELECT refaccion_id, SUM(cantidad) AS total
                FROM movimientos
                WHERE fecha >= now() - interval '90 days'
                GROUP BY refaccion_id
            ) m90 ON m90.refaccion_id = r.id

            -- Última salida
            LEFT JOIN (
                SELECT DISTINCT ON (refaccion_id) refaccion_id, fecha
                FROM movimientos
                ORDER BY refaccion_id, fecha DESC
            ) m_ultima ON m_ultima.refaccion_id = r.id

            WHERE r.alerta_activa = true
              AND (r.oculta = false OR r.oculta IS NULL)
            ORDER BY r.nombreprod ASC
        `);

        res.json(resultado.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Actualizar estado, cantidad y stock mínimo
app.put("/stock-bajo/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { estado_stock, cantidad, stock_minimo } = req.body;

        await pool.query(`
            UPDATE refacciones SET
                estado_stock = COALESCE($1, estado_stock),
                cantidad     = COALESCE($2, cantidad),
                stock_minimo = COALESCE($3, stock_minimo),
                updated_at   = now()
            WHERE id = $4
        `, [estado_stock, cantidad, stock_minimo, id]);

        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Resumen para las tarjetas
app.get("/stock-bajo/resumen", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT
                COUNT(*)                                           AS total,
                COUNT(*) FILTER (WHERE estado_stock = 'urgente')  AS urgentes,
                COUNT(*) FILTER (WHERE estado_stock = 'en_envio') AS en_envio,
                COUNT(*) FILTER (WHERE cantidad = 0)              AS sin_stock
            FROM refacciones
            WHERE alerta_activa = true
        `);
        res.json(resultado.rows[0]);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

    app.get("/refacciones-por-maquinamod", async (req, res) => {
  try {
    const { maquinamod } = req.query;

    const { rows } = await pool.query(`
      SELECT 
        r.*,
        COALESCE(
          json_agg(DISTINCT t.nombre) FILTER (WHERE t.id IS NOT NULL),
          '[]'
        ) AS tags
      FROM refacciones r
      JOIN refaccion_maquina rm ON rm.refaccion_id = r.id
      JOIN maquinas m ON m.id = rm.maquina_id
      LEFT JOIN refacciones_tags rt ON r.id = rt.refaccion_id
      LEFT JOIN tags t ON t.id = rt.tag_id
      WHERE LOWER(TRIM(m.maquinamod)) = LOWER(TRIM($1))
      AND (r.oculta = false OR r.oculta IS NULL)
      GROUP BY r.id
      ORDER BY r.id ASC
    `, [maquinamod]);

    log("INFO", "Refacciones por modelo obtenidas", { cantidad: rows.length }, "/refacciones-por-maquinamod");

    res.json(rows);

  } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
});

 app.get("/buscar-refacciones", async (req, res) => {
  try {
    const { tit, ref, modelo, tipo, unidad, palabras, pagina = "1" } = req.query;

    let condiciones: string[] = ["(r.oculta = false OR r.oculta IS NULL)"];
    let valores: any[] = [];
    let contador = 1;

    // tit y ref juntos → OR (mismo input de búsqueda general)
    if (tit && ref && tit === ref) {
    condiciones.push(`(
        LOWER(r.nombreprod)   LIKE LOWER($${contador}) OR
        LOWER(r.refinterna)   LIKE LOWER($${contador}) OR
        LOWER(r.modelo)       LIKE LOWER($${contador}) OR
        LOWER(r.palclave)     LIKE LOWER($${contador}) OR
        LOWER(r.maquinamod)   LIKE LOWER($${contador}) OR
        LOWER(r.maquinaesp)   LIKE LOWER($${contador}) OR
        LOWER(r.nombre_comun) LIKE LOWER($${contador}) OR
        EXISTS (
            SELECT 1 FROM refacciones_tags rt2
            JOIN tags t2 ON t2.id = rt2.tag_id
            WHERE rt2.refaccion_id = r.id
            AND LOWER(t2.nombre) LIKE LOWER($${contador})
        )
    )`);
    valores.push(`%${tit}%`);
    contador++;
} else {
    if (tit) { condiciones.push(`LOWER(r.nombreprod) LIKE LOWER($${contador++})`); valores.push(`%${tit}%`); }
    if (ref) { condiciones.push(`LOWER(r.refinterna) LIKE LOWER($${contador++})`); valores.push(`%${ref}%`); }
}

    if (modelo) { condiciones.push(`LOWER(r.modelo) LIKE LOWER($${contador++})`); valores.push(`%${modelo}%`); }
    if (tipo) { condiciones.push(`r.tipoprod = $${contador++}`); valores.push(tipo); }
    if (unidad) { condiciones.push(`r.unidad = $${contador++}`); valores.push(unidad); }
    if (palabras) { condiciones.push(`LOWER(r.palclave) LIKE LOWER($${contador++})`); valores.push(`%${palabras}%`); }
  if (req.query.medidas) {
    const vals = (req.query.medidas as string).split(",");
    condiciones.push(`r.medidas = ANY($${contador++})`);
    valores.push(vals);
}
if (req.query.color) {
    const vals = (req.query.color as string).split(",");
    condiciones.push(`r.color = ANY($${contador++})`);
    valores.push(vals);
}
if (req.query.marca) {
    const vals = (req.query.marca as string).split(",");
    condiciones.push(`r.marca = ANY($${contador++})`);
    valores.push(vals);
}
if (req.query.proveedor) {
    const vals = (req.query.proveedor as string).split(",");
    condiciones.push(`r.proveedor = ANY($${contador++})`);
    valores.push(vals);
}

if (req.query.aplicacion) {
    const val = (req.query.aplicacion as string);
    condiciones.push(`$${contador} = ANY(r.aplicaciones)`);
    valores.push(val);
    contador++;
}
    const where = condiciones.length ? "WHERE " + condiciones.join(" AND ") : "";

    const LIMITE = 20;
    const paginaNum = Math.max(1, parseInt(pagina as string) || 1);
    const offset = (paginaNum - 1) * LIMITE;

    const countResult = await pool.query(`
        SELECT COUNT(DISTINCT r.id) FROM refacciones r
        LEFT JOIN refacciones_tags rt ON r.id = rt.refaccion_id
        LEFT JOIN tags t ON t.id = rt.tag_id
        ${where}
    `, valores);
    const total = parseInt(countResult.rows[0].count);

    const result = await pool.query(`
        SELECT 
            r.*,
            COALESCE(json_agg(DISTINCT t.nombre) FILTER (WHERE t.nombre IS NOT NULL), '[]') AS tags
        FROM refacciones r
        LEFT JOIN refacciones_tags rt ON r.id = rt.refaccion_id
        LEFT JOIN tags t ON t.id = rt.tag_id
        ${where}
        GROUP BY r.id
        ORDER BY r.id DESC
        LIMIT $${contador} OFFSET $${contador + 1}
    `, [...valores, LIMITE, offset]);

    res.json({
      datos: result.rows,
      total,
      pagina: paginaNum,
      totalPaginas: Math.ceil(total / LIMITE)
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ datos: [], total: 0, pagina: 1, totalPaginas: 1 });
  }
});



    app.get("/refacciones-metadata", async (req, res) => {

      const tipos = await pool.query(`
        SELECT DISTINCT tipoprod FROM refacciones WHERE tipoprod IS NOT NULL
      `);

      const unidades = await pool.query(`
        SELECT DISTINCT unidad FROM refacciones WHERE unidad IS NOT NULL
      `);

      res.json({
        tipos: tipos.rows.map(t => t.tipoprod),
        unidades: unidades.rows.map(u => u.unidad)
      });
    });

// Buscar orings con filtros
app.get("/orings", async (req, res) => {
    try {
        const { q, material, medida_interior, medida_exterior, grosor, molde, pagina = "1" } = req.query;

        let condiciones: string[] = ["r.es_oring = true", "(r.oculta = false OR r.oculta IS NULL)"];
        let valores: any[] = [];
        let contador = 1;

        if (q) {
            condiciones.push(`(
                LOWER(r.nombreprod) LIKE LOWER($${contador}) OR
                LOWER(r.refinterna) LIKE LOWER($${contador}) OR
                LOWER(r.palclave)   LIKE LOWER($${contador})
            )`);
            valores.push(`%${q}%`);
            contador++;
        }

        if (material) {
            const vals = (material as string).split(",");
            const subs = vals.map(() => `TRIM(r.material) ILIKE TRIM($${contador++})`);
            condiciones.push(`(${subs.join(" OR ")})`);
            vals.forEach(v => valores.push(v.trim()));
        }

        if (medida_interior) {
            const vals = (medida_interior as string).split(",");
            const subs = vals.map(() => `TRIM(r.medida_interior) ILIKE TRIM($${contador++})`);
            condiciones.push(`(${subs.join(" OR ")})`);
            vals.forEach(v => valores.push(v.trim()));
        }

        if (medida_exterior) {
            const vals = (medida_exterior as string).split(",");
            const subs = vals.map(() => `TRIM(r.medida_exterior) ILIKE TRIM($${contador++})`);
            condiciones.push(`(${subs.join(" OR ")})`);
            vals.forEach(v => valores.push(v.trim()));
        }

        if (grosor) {
            const vals = (grosor as string).split(",");
            const subs = vals.map(() => `TRIM(r.grosor) ILIKE TRIM($${contador++})`);
            condiciones.push(`(${subs.join(" OR ")})`);
            vals.forEach(v => valores.push(v.trim()));
        }

        if (molde) {
    const vals = (molde as string).split(",");
    const subs = vals.map(() => `r.molde ILIKE $${contador++}`);
    condiciones.push(`(${subs.join(" OR ")})`);
    vals.forEach(v => valores.push(`%${v.trim()}%`)); // ← agrega % para buscar dentro del string
}

        const where = "WHERE " + condiciones.join(" AND ");
        const LIMITE = 24;
        const paginaNum = Math.max(1, parseInt(pagina as string) || 1);
        const offset = (paginaNum - 1) * LIMITE;

        const countResult = await pool.query(`
            SELECT COUNT(DISTINCT r.id) FROM refacciones r ${where}
        `, valores);
        const total = parseInt(countResult.rows[0].count);

        const result = await pool.query(`
            SELECT r.id, r.nombreprod, r.refinterna, r.imagen, r.cantidad, r.unidad,
                   r.ubicacion, r.material, r.medida_interior, r.medida_exterior,
                   r.grosor, r.molde, r.palclave
            FROM refacciones r
            ${where}
            ORDER BY r.nombreprod ASC
            LIMIT $${contador} OFFSET $${contador + 1}
        `, [...valores, LIMITE, offset]);

        res.json({
            datos: result.rows,
            total,
            pagina: paginaNum,
            totalPaginas: Math.ceil(total / LIMITE)
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ datos: [], total: 0, pagina: 1, totalPaginas: 1 });
    }
});

// Filtros disponibles para orings
// app.get("/orings/filtros", async (req, res) => {
//     try {
//         const { q } = req.query;

//         let where = "WHERE es_oring = true";
//         let valores: any[] = [];

//         if (q) {
//             where += ` AND (LOWER(nombreprod) LIKE LOWER($1) OR LOWER(refinterna) LIKE LOWER($1))`;
//             valores.push(`%${q}%`);
//         }

//         const resultado = await pool.query(`
//             SELECT
//                 array_agg(DISTINCT material)        FILTER (WHERE material        IS NOT NULL AND TRIM(material)        != '') AS materiales,
//                 array_agg(DISTINCT medida_interior) FILTER (WHERE medida_interior IS NOT NULL AND TRIM(medida_interior) != '') AS medidas_int,
//                 array_agg(DISTINCT medida_exterior) FILTER (WHERE medida_exterior IS NOT NULL AND TRIM(medida_exterior) != '') AS medidas_ext,
//                 array_agg(DISTINCT grosor)          FILTER (WHERE grosor          IS NOT NULL AND TRIM(grosor)          != '') AS grosores,
// array_agg(DISTINCT molde) FILTER (WHERE molde IS NOT NULL AND TRIM(molde) != '') AS moldes
//             FROM refacciones
//             ${where}
//         `, valores);

//         const row = resultado.rows[0];
//         res.json({
//             material:        (row.materiales  || []).sort(),
//             medida_interior: (row.medidas_int || []).sort(),
//             medida_exterior: (row.medidas_ext || []).sort(),
//             grosor:          (row.grosores    || []).sort(),
//             molde:           moldesUnicos,  // ← ya separados
//         });

//     } catch (error) {
//         console.error(error);
//         res.status(500).json({});
//     }
// });
// app.get("/orings/filtros", async (req, res) => {
//     try {
//         const { q } = req.query;

//         let where = "WHERE es_oring = true";
//         let valores: any[] = [];

//         if (q) {
//             where += ` AND (LOWER(nombreprod) LIKE LOWER($1) OR LOWER(refinterna) LIKE LOWER($1))`;
//             valores.push(`%${q}%`);
//         }

//         const resultado = await pool.query(`
//             SELECT
//                 array_agg(DISTINCT material)        FILTER (WHERE material        IS NOT NULL AND TRIM(material)        != '') AS materiales,
//                 array_agg(DISTINCT medida_interior) FILTER (WHERE medida_interior IS NOT NULL AND TRIM(medida_interior) != '') AS medidas_int,
//                 array_agg(DISTINCT medida_exterior) FILTER (WHERE medida_exterior IS NOT NULL AND TRIM(medida_exterior) != '') AS medidas_ext,
//                 array_agg(DISTINCT grosor)          FILTER (WHERE grosor          IS NOT NULL AND TRIM(grosor)          != '') AS grosores,
//                 array_agg(DISTINCT molde)           FILTER (WHERE molde           IS NOT NULL AND TRIM(molde)           != '') AS moldes
//             FROM refacciones
//             ${where}
//         `, valores);

//         const row = resultado.rows[0];

//         // ← agrega esto antes del res.json
//         const moldesTodos = (row.moldes || [])
//             .flatMap((m: string) => m.split("|").map((v: string) => v.trim()))
//             .filter((v: string) => v !== "");
//         const moldesUnicos = [...new Set(moldesTodos)].sort();

//         res.json({
//             material:        (row.materiales  || []).sort(),
//             medida_interior: (row.medidas_int || []).sort(),
//             medida_exterior: (row.medidas_ext || []).sort(),
//             grosor:          (row.grosores    || []).sort(),
//             molde:           moldesUnicos,
//         });

//     } catch (error) {
//         console.error(error);
//         res.status(500).json({});
//     }
// });
app.get("/orings/filtros", async (req, res) => {
    try {
        const { q } = req.query;

        let where = "WHERE es_oring = true AND (oculta = false OR oculta IS NULL)";
        let valores: any[] = [];

        if (q) {
            where += ` AND (LOWER(nombreprod) LIKE LOWER($1) OR LOWER(refinterna) LIKE LOWER($1))`;
            valores.push(`%${q}%`);
        }

        const resultado = await pool.query(`
            SELECT
                array_agg(DISTINCT material)        FILTER (WHERE material        IS NOT NULL AND TRIM(material)        != '') AS materiales,
                array_agg(DISTINCT medida_interior) FILTER (WHERE medida_interior IS NOT NULL AND TRIM(medida_interior) != '') AS medidas_int,
                array_agg(DISTINCT medida_exterior) FILTER (WHERE medida_exterior IS NOT NULL AND TRIM(medida_exterior) != '') AS medidas_ext,
                array_agg(DISTINCT grosor)          FILTER (WHERE grosor          IS NOT NULL AND TRIM(grosor)          != '') AS grosores,
                array_agg(DISTINCT molde)           FILTER (WHERE molde           IS NOT NULL AND TRIM(molde)           != '') AS moldes
            FROM refacciones
            ${where}
        `, valores);

        const row = resultado.rows[0];

        const moldesTodos = (row.moldes || [])
            .flatMap((m: string) => m.split("|").map((v: string) => v.trim()))
            .filter((v: string) => v !== "");
        const moldesUnicos = [...new Set(moldesTodos)].sort();

        res.json({
            material:        (row.materiales  || []).sort(),
            medida_interior: (row.medidas_int || []).sort(),
            medida_exterior: (row.medidas_ext || []).sort(),
            grosor:          (row.grosores    || []).sort(),
            molde:           moldesUnicos,
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({});
    }
});

    app.post("/usos", async (req, res) => {
  const { refaccion_id, area_maquina, lleva_oring, orings } = req.body;

  try {
    // 1. Crear uso
    const usoResult = await pool.query(
      `INSERT INTO usos_refaccion (refaccion_id, area_maquina, lleva_oring)
       VALUES ($1, $2, $3) RETURNING *`,
      [refaccion_id, area_maquina, lleva_oring]
    );

    const uso = usoResult.rows[0];

    // 2. Insertar orings (si hay)
    if (lleva_oring && orings && orings.length > 0) {
      for (let oringId of orings) {
        await pool.query(
          `INSERT INTO usos_oring (uso_id, oring_id)
           VALUES ($1, $2)`,
          [uso.id, oringId]
        );
      }
    }

    res.json(uso);

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error instanceof Error ? error.message : "Error desconocido" });
  }
});

app.get("/usos/:refaccionId", async (req, res) => {
  const { refaccionId } = req.params;

  try {
    const result = await pool.query(`
      SELECT 
        u.id,
        u.area_maquina,
        u.lleva_oring,
        r.id AS oring_id,
        r.nombreprod AS oring_nombre
      FROM usos_refaccion u
      LEFT JOIN usos_oring uo ON u.id = uo.uso_id
      LEFT JOIN refacciones r ON uo.oring_id = r.id
      WHERE u.refaccion_id = $1
      ORDER BY u.id
    `, [refaccionId]);

    res.json(result.rows);

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al obtener usos" });
  }
});


app.delete("/usos/:id", async (req, res) => {
  const { id } = req.params;

  try {
    await pool.query("DELETE FROM usos_refaccion WHERE id = $1", [id]);
    res.json({ message: "Uso eliminado" });
  } catch (error) {
    res.status(500).json({ error: "Error al eliminar" });
  }
});

// Obtener refacciones ocultas
app.get("/refacciones-ocultas", async (req, res) => {
    try {
        const { pagina = "1", q = "" } = req.query;
        const LIMITE = 50;
        const paginaNum = Math.max(1, parseInt(pagina as string) || 1);
        const offset = (paginaNum - 1) * LIMITE;

        const busqueda = q
            ? `AND (LOWER(nombreprod) LIKE LOWER('%${(q as string).replace(/'/g, "''")}%') OR LOWER(refinterna) LIKE LOWER('%${(q as string).replace(/'/g, "''")}%'))`
            : "";

        const countResult = await pool.query(`
            SELECT COUNT(*) FROM refacciones
            WHERE oculta = true ${busqueda}
        `);
        const total = parseInt(countResult.rows[0].count);

        const result = await pool.query(`
            SELECT id, nombreprod, refinterna, imagen, ubicacion,
                   tipoprod, modelo, marca, proveedor, cantidad, unidad
            FROM refacciones
            WHERE oculta = true ${busqueda}
            ORDER BY nombreprod ASC
            LIMIT $1 OFFSET $2
        `, [LIMITE, offset]);

        res.json({
            datos: result.rows,
            total,
            pagina: paginaNum,
            totalPaginas: Math.ceil(total / LIMITE)
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Mostrar/ocultar masivo
app.put("/refacciones-ocultar", async (req, res) => {
    try {
        const { ids, oculta } = req.body;
        if (!ids?.length) return res.status(400).json({ error: "Faltan ids" });

        await pool.query(`
            UPDATE refacciones SET oculta = $1 WHERE id = ANY($2::int[])
        `, [oculta, ids]);

        res.json({ ok: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

app.get("/orings", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, nombreprod FROM refacciones WHERE tipoprod ILIKE '%O-RING%'"
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al obtener orings" });
  }
});

app.get("/stats/proveedores", async (req, res) => {
    try {
        const resultado = await pool.query(`
            SELECT 
                proveedor,
                COUNT(*) AS total_productos,
                SUM(cantidad) AS total_piezas
            FROM refacciones
            WHERE proveedor IS NOT NULL 
              AND TRIM(proveedor) != ''
            GROUP BY proveedor
            ORDER BY total_productos DESC
            LIMIT 10
        `);

        res.json(resultado.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json([]);
    }
});

app.put("/refacciones/envio/:id", async (req, res) => {


  const { id } = req.params;

  if (isNaN(Number(id))) {
    return res.status(400).json({ error: "ID inválido" });
  }

  try {
    const result = await pool.query(
      `UPDATE refacciones 
       SET en_envio = NOT COALESCE(en_envio, false)
       WHERE id = $1 
       RETURNING en_envio`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        ok: false,
        error: "Refacción no encontrada"
      });
    }

    res.json({
      ok: true,
      en_envio: result.rows[0].en_envio
    });

  } catch (error) {
    console.error("🔥 ERROR UPDATE:", error); // ✅ CORREGIDO

    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Error desconocido"
    });
  }
});



    // INICIO DE SESION
import { Request, Response, NextFunction } from "express";
    async function verificarSesion( req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ error: "Token requerido" });
    }

    const token = authHeader.split(" ")[1];

    try {
      const decoded = jwt.verify(
        token,
        process.env.JWT_SECRET as string
      ) as { id: number; rol: string };

      const sesion = await pool.query(
        `SELECT * FROM sesiones_activas 
        WHERE token = $1 
        AND expira_en > NOW()`,
        [token]
      );

      if (sesion.rows.length === 0) {
        return res.status(403).json({ error: "Sesión inválida o expirada" });
      }

      await pool.query(
        `UPDATE sesiones_activas
        SET ultima_actividad = NOW()
        WHERE token = $1`,
        [token]
      );

      req.usuario = decoded;

      next();
    } catch (err) {
      return res.status(403).json({ error: "Token inválido" });
    }
    }
    // AS
  //   app.use((req: any, res, next) => {

  // const inicio = Date.now();

  // res.on("finish", () => {

  //   const duracion = Date.now() - inicio;

  //   log("INFO", "Petición HTTP", {
  //     method: req.method,
  //     url: req.originalUrl,
  //     status: res.statusCode,
  //     tiempo: `${duracion}ms`,
  //     ip: req.ip,
  //     usuario: req.usuario?.id,
  //     rol: req.usuario?.rol
  //   }, "/api");

  // });

  // next();

  //   });
  app.use((req: any, res, next) => {

  const inicio = Date.now();

  res.on("finish", () => {

    const duracion = Date.now() - inicio;

    const url = req.originalUrl;

    // 🔥 FILTROS INTELIGENTES
    const ignorarRutas = [
      "/destacadas",
      "/ping",
      "/logs-db"
    ];

    const esRutaIgnorada = ignorarRutas.some(r => url.includes(r));

    // 🔥 SOLO LOG IMPORTANTE
    const esError = res.statusCode >= 400;
    const esLento = duracion > 500; // ms

    // 🚀 CONDICIÓN FINAL
    if (esRutaIgnorada && !esError) return;

    if (process.env.NODE_ENV === "production" && !esError && !esLento) return;

    log("INFO", "Petición HTTP", {
      method: req.method,
      url,
      status: res.statusCode,
      tiempo: `${duracion}ms`,
      ip: req.ip,
      usuario: req.usuario?.id,
      rol: req.usuario?.rol
    }, "/api");

  });

  next();

});
    // VARIABLES
  const bcrypt = require("bcrypt");
  const jwt = require("jsonwebtoken");
    // FUNCIONALIDAD DE LOGIN
    app.post("/login", async (req, res) => {

  const { email, password } = req.body;

  try {

    const result = await pool.query(
      "SELECT * FROM usuarios WHERE email = $1 AND activo = true",
      [email]
    );

    // ❌ usuario no encontrado
    if (result.rows.length === 0) {

      log("WARN", "Intento de login con usuario inexistente", {
        email,
        ip: req.ip
      }, "/login");

      return res.status(401).json({ error: "Usuario no encontrado" });

    }

    const usuario = result.rows[0];

    const passwordValida = await bcrypt.compare(password, usuario.password);

    // ❌ contraseña incorrecta
    if (!passwordValida) {

      log("WARN", "Contraseña incorrecta", {
        usuario: usuario.nombre,
        email: usuario.email,
        ip: req.ip
      }, "/login");

      return res.status(401).json({ error: "Contraseña incorrecta" });

    }

    const token = jwt.sign(
      { id: usuario.id, rol: usuario.rol },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES }
    );

    await pool.query(
      `INSERT INTO sesiones_activas 
      (usuario_id, token, ip, user_agent, expira_en)
      VALUES ($1, $2, $3, $4, NOW() + INTERVAL '8 hours')`,
      [
        usuario.id,
        token,
        req.ip,
        req.headers["user-agent"]
      ]
    );

    // ✅ login exitoso
    log("INFO", "Usuario inició sesión", {
      usuario: usuario.nombre,
      email: usuario.email,
      rol: usuario.rol,
      ip: req.ip
    }, "/login");

    res.json({
      token,
      nombre: usuario.nombre,
      rol: usuario.rol
    });

  } catch (err) {

    log("ERROR", "Error en login", { error: err }, "/login");

    res.status(500).json({ error: "Error en login" });

  }

    });
    // ROLES
    function permitirRoles(...rolesPermitidos: string[]) {
      return (req: Request, res: Response, next: NextFunction) => {
        if (!req.usuario) {
          return res.status(401).json({ error: "No autenticado" });
        }

        if (!rolesPermitidos.includes(req.usuario.rol)) {
          return res.status(403).json({ error: "No tienes permisos" });
        }

        next();
      };
    }
// EN PENDIENTE
//     app.get("/catalogo-categorias", async (req, res) => {
//     res.json({
//         "Ferretería, Herramientas y Consumibles": [
//             "Tornillería y Elementos de Sujeción",
//             "Herramientas Manuales y de Corte",
//             "Equipos de Protección Personal (EPP)",
//             "Insumos de Limpieza e Higiene"
//         ],
//         "Tubería, Conexiones y Valvulería": [
//             "Conexiones Plásticas y PVC",
//             "Conexiones Metálicas e Hidráulicas",
//             "Conexiones y Mangueras Generales",
//             "Válvulas y Control de Fluidos"
//         ],
//         "Mecánica, Neumática y Transmisión": [
//             "Sellos, Empaques y O-Rings",
//             "Neumática y Actuadores",
//             "Rodamientos y Transmisión de Potencia"
//         ],
//         "Eléctrico y Electrónico": [
//             "Cableado y Conectividad Eléctrica",
//             "Control, Automatización y Sensores",
//             "Iluminación"
//         ],
//         "Maquinaria, Moldes y Proceso": [
//             "Refacciones Equipos de Soplado (ISBM)",
//             "Refacciones Inyectoras",
//             "Moldes y Componentes de Moldeo",
//             "Sistemas de Enfriamiento y Auxiliares",
//             "Compresores y Generación de Aire",
//             "Robótica y Maquinaria Secundaria",
//             "Taller Mecánico y Máquinas Herramienta"
//         ],
//         "Vehículos y Equipo Móvil": [
//             "Refacciones Vehiculares y Montacargas"
//         ],
//         "Infraestructura y Planta": [
//             "Mantenimiento de Planta y Edificios"
//         ],
//         "General / Por Clasificar": [
//             "Artículos Pendientes de Revisión"
//         ]
//     });
// });


    // PANELADMIN
    
    
    app.get(
      "/panel-admin",
      verificarSesion,
      permitirRoles("admin"),
      (req, res) => {
        res.json({ mensaje: "Panel admin" });
      }
    );
    // CERRAR SESION
    app.post("/logout", verificarSesion, async (req: Request, res: Response) => {
      const authHeader = req.headers.authorization;

      if (!authHeader) {
        return res.status(401).json({ error: "Token requerido" });
      }

      const token = authHeader.split(" ")[1];

      await pool.query(
        "DELETE FROM sesiones_activas WHERE token = $1",
        [token]
      );

      res.json({ mensaje: "Sesión cerrada correctamente" });
    });
    // USUARIOS
    app.post("/usuarios", verificarSesion, permitirRoles("admin"), crearSoloDueno(pool), async (req, res) => {
      const { nombre, email, password, rol } = req.body;

      const hash = await bcrypt.hash(password, 10);

      await pool.query(
        `INSERT INTO usuarios (nombre, email, password, rol)
        VALUES ($1, $2, $3, $4)`,
        [nombre, email, hash, rol]
      );

      res.json({ mensaje: "Usuario creado" });
    });
    // SESION ACTIVA
    app.get("/me", verificarSesion, async (req, res) => {
      try {
        const result = await pool.query(
          "SELECT * FROM usuarios WHERE id = $1",
          [req.usuario?.id]
        );

        if (result.rows.length === 0) {
          return res.status(404).json({ error: "Usuario no encontrado" });
        }

        const usuario = result.rows[0];

        res.json({
          id: usuario.id,
          nombre: usuario.nombre,
          rol: usuario.rol,
          superadmin: !!usuario.superadmin,
          preferencias: usuario.preferencias || {}
        });
      } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
    });
    // SESIONES
    app.get("/sesiones", verificarSesion, permitirRoles("admin"), crearSoloDueno(pool), async (req, res) => {
      const result = await pool.query(`
        SELECT s.id, u.nombre, u.email, s.ip, s.user_agent, s.creada_en, s.expira_en
        FROM sesiones_activas s
        JOIN usuarios u ON u.id = s.usuario_id
        ORDER BY s.creada_en DESC
      `);

      res.json(result.rows);
    });
    // BORRAR SESION POR ID (ADMIN)
    app.delete("/sesiones/:id", verificarSesion, permitirRoles("admin"), crearSoloDueno(pool), async (req, res) => {
      await pool.query(
        "DELETE FROM sesiones_activas WHERE id = $1",
        [req.params.id]
      );

      res.json({ mensaje: "Sesión cerrada por admin" });
    });
    // LIMPIAR SESIONES EXPIRADAS CADA 10 MINUTOS
    setInterval(async () => {
      await pool.query(
        "DELETE FROM sesiones_activas WHERE expira_en < NOW()"
      );
    }, 1000 * 60 * 10); // cada 10 minutos

    // SELECT TIPO FAVORITO
    app.patch("/refacciones/:id/completar", async (req, res) => {

    try {
      const { id } = req.params;

      const result = await pool.query(
        `UPDATE refacciones 
        SET completada = NOT completada 
        WHERE id = $1 
        RETURNING *`,
        [id]
      );

      res.json(result.rows[0]);

    } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
    });
    // MASSSSSSSS
    app.delete("/refacciones/:id/imagen", async (req, res) => {

      try {
        const { id } = req.params;

        // 🔹 Obtener URL de imagen actual
        const result = await pool.query(
          "SELECT imagen FROM refacciones WHERE id=$1",
          [id]
        );

        const imagen = result.rows[0]?.imagen;

        if (!imagen) {
          return res.json({ ok: true });
        }

        // 🔥 Si la imagen está en Supabase
        // if (imagen.includes("/storage/v1/object/public/refacciones/")) {

        //   // 👉 Extraer nombre del archivo desde la URL
        //   const fileName = imagen.split("/").pop();

        //   if (fileName) {
        //     const { error } = await supabase.storage
        //       .from("Refacciones")
        //       .remove([fileName]);

        //     if (error) throw error;
        //   }
        // }
        if (imagen && imagen.includes("amazonaws.com")) {
  const fileName = imagen.split("/").pop();

  if (fileName) {
    await s3.deleteObject({
      Bucket: process.env.AWS_BUCKET_NAME!,
      Key: fileName
    }).promise();
  }
}

        // 🔹 Limpiar DB
        await pool.query(
          "UPDATE refacciones SET imagen=NULL WHERE id=$1",
          [id]
        );

        res.json({ ok: true });

      } catch (e) {
  const error = e as Error;

  // 🔥 MOSTRAR ERROR CLARO EN CONSOLA
  console.error("❌ ERROR REAL:");
  console.error("Mensaje:", error.message);
  console.error("Stack:", error.stack);

  // 📝 Guardar en tu sistema de logs
  log("ERROR", "Error capturado", {
    message: error.message,
    stack: error.stack
  }, "/server");

  // 📡 Respuesta al frontend
  res.status(500).json({
    ok: false,
    error: error.message
  });
}
    });
    // PUT: Cambiar el estado (Toggle)
    app.put("/refacciones/:id/broadcast", async (req, res) => {

      const { id } = req.params;
      try {
        // Usamos NOT para invertir el booleano actual
        const result = await pool.query(
          "UPDATE refacciones SET destacada = NOT destacada WHERE id = $1 RETURNING destacada",
          [id]
        );

        if (result.rowCount === 0) {
          return res.status(404).json({ ok: false, message: "Refacción no encontrada" });
        }

        res.json({ ok: true, nuevoEstado: result.rows[0].destacada });
      } catch (error) {

      const err = error as Error;

      log("ERROR", "Error en PUT broadcast", {
        message: err.message,
        stack: err.stack,
        body: req.body
      }, "/broadcast");

      res.status(500).json({ ok: false });

    }
    });

    // Refacciones con su % de completitud
app.get("/refacciones-completitud", async (req, res) => {
    try {
        const { pagina = "1", filtro = "todas", pct = "todas" } = req.query;
        const LIMITE = 50;
        const paginaNum = Math.max(1, parseInt(pagina as string) || 1);
        const offset = (paginaNum - 1) * LIMITE;
      
        let whereExtra = "";
        if (filtro === "incompletas") {
            whereExtra = `AND NOT (
                imagen IS NOT NULL AND TRIM(imagen) != '' AND
                ubicacion IS NOT NULL AND TRIM(ubicacion) != '' AND
                tipoprod IS NOT NULL AND TRIM(tipoprod) != '' AND
                modelo IS NOT NULL AND TRIM(modelo) != '' AND
                proveedor IS NOT NULL AND TRIM(proveedor) != '' AND
                palclave IS NOT NULL AND TRIM(palclave) != ''
            )`;
        } else if (filtro === "completas") {
            whereExtra = `AND (
                imagen IS NOT NULL AND TRIM(imagen) != '' AND
                ubicacion IS NOT NULL AND TRIM(ubicacion) != '' AND
                tipoprod IS NOT NULL AND TRIM(tipoprod) != '' AND
                modelo IS NOT NULL AND TRIM(modelo) != '' AND
                proveedor IS NOT NULL AND TRIM(proveedor) != '' AND
                palclave IS NOT NULL AND TRIM(palclave) != ''
            )`;
        }

        // ← filtro por porcentaje
        const camposExpr = `(
            CASE WHEN imagen    IS NOT NULL AND TRIM(imagen)    != '' THEN 1 ELSE 0 END +
            CASE WHEN ubicacion IS NOT NULL AND TRIM(ubicacion) != '' THEN 1 ELSE 0 END +
            CASE WHEN tipoprod  IS NOT NULL AND TRIM(tipoprod)  != '' THEN 1 ELSE 0 END +
            CASE WHEN modelo    IS NOT NULL AND TRIM(modelo)    != '' THEN 1 ELSE 0 END +
            CASE WHEN proveedor IS NOT NULL AND TRIM(proveedor) != '' THEN 1 ELSE 0 END +
            CASE WHEN palclave  IS NOT NULL AND TRIM(palclave)  != '' THEN 1 ELSE 0 END
        )`;

        let wherePct = "";
        if (pct === "0")     wherePct = `AND ${camposExpr} = 0`;
        if (pct === "1-33")  wherePct = `AND ${camposExpr} >= 1 AND ${camposExpr} <= 2`;
        if (pct === "34-66") wherePct = `AND ${camposExpr} >= 3 AND ${camposExpr} <= 4`;  // 2-4 de 6
        if (pct === "67-99") wherePct = `AND ${camposExpr} >= 4 AND ${camposExpr} <= 5`;  // 4-5 de 6
        if (pct === "100")   wherePct = `AND ${camposExpr} = 6`;

        const countResult = await pool.query(`
            SELECT COUNT(*) FROM refacciones 
            WHERE 1=1 
            AND (oculta = false OR oculta IS NULL) 
            ${whereExtra} ${wherePct}
        `);
        const total = parseInt(countResult.rows[0].count);

        const result = await pool.query(`
            SELECT
                id, nombreprod, refinterna, imagen, ubicacion,
                tipoprod, modelo, proveedor, palclave, unidad,
                ${camposExpr} AS campos_llenos
            FROM refacciones
            WHERE 1=1 ${whereExtra} ${wherePct}
            AND (oculta = false OR oculta IS NULL)
            ORDER BY campos_llenos ASC, nombreprod ASC
            LIMIT $1 OFFSET $2
        `, [LIMITE, offset]);

        res.json({
            datos: result.rows,
            total,
            pagina: paginaNum,
            totalPaginas: Math.ceil(total / LIMITE)
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Edición masiva
app.put("/refacciones-masivo", async (req, res) => {
    try {
        const { ids, campos } = req.body;
        // ids: array de ids
        // campos: { tipoprod, modelo, proveedor, palclave, ubicacion }

        if (!ids?.length || !campos) {
            return res.status(400).json({ error: "Faltan datos" });
        }

        const sets: string[] = [];
        const valores: any[] = [];
        let contador = 1;

        if (campos.tipoprod  !== undefined) { sets.push(`tipoprod  = $${contador++}`); valores.push(campos.tipoprod); }
        if (campos.modelo    !== undefined) { sets.push(`modelo    = $${contador++}`); valores.push(campos.modelo); }
        if (campos.proveedor !== undefined) { sets.push(`proveedor = $${contador++}`); valores.push(campos.proveedor); }
        if (campos.palclave  !== undefined) { sets.push(`palclave  = $${contador++}`); valores.push(campos.palclave); }
        if (campos.ubicacion !== undefined) { sets.push(`ubicacion = $${contador++}`); valores.push(campos.ubicacion); }

        if (!sets.length) return res.status(400).json({ error: "Sin campos a actualizar" });

        sets.push(`updated_at = now()`);

        await pool.query(`
            UPDATE refacciones
            SET ${sets.join(", ")}
            WHERE id = ANY($${contador}::int[])
        `, [...valores, ids]);

        res.json({ ok: true, actualizadas: ids.length });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

// Resumen de completitud
app.get("/completitud-resumen", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE
                    imagen    IS NOT NULL AND TRIM(imagen)    != '' AND
                    ubicacion IS NOT NULL AND TRIM(ubicacion) != '' AND
                    tipoprod  IS NOT NULL AND TRIM(tipoprod)  != '' AND
                    modelo    IS NOT NULL AND TRIM(modelo)    != '' AND
                    proveedor IS NOT NULL AND TRIM(proveedor) != '' AND
                    palclave  IS NOT NULL AND TRIM(palclave)  != ''
                ) AS completas
            FROM refacciones
            WHERE (oculta = false OR oculta IS NULL)
        `);

        const { total, completas } = result.rows[0];
        res.json({
            total:       parseInt(total),
            completas:   parseInt(completas),
            incompletas: parseInt(total) - parseInt(completas),
            porcentaje:  total > 0 ? Math.round((completas / total) * 100) : 0
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error servidor" });
    }
});

    app.post("/historial-uso", async (req, res) => {
      try {
        const {
          refaccion_id,
          nombre,
          refinterna,
          usuario,
          zona,
          cantidad
        } = req.body;

        await pool.query(
          `
          INSERT INTO historial_uso
          (refaccion_id, nombre, refinterna, usuario, zona, cantidad)
          VALUES ($1,$2,$3,$4,$5,$6)
          `,
          [refaccion_id, nombre, refinterna, usuario, zona, cantidad]
        );

        res.json({ ok: true });

      } catch (error) {
        res.status(500).json({ ok: false });
      }
    });

    app.get("/historial-uso", async (req, res) => {
      try {
        const result = await pool.query(`
          SELECT * FROM historial_uso
          ORDER BY fecha DESC
        `);

        res.json(result.rows);

      } catch (error) {
        res.status(500).json({ ok: false });
      }
    });

// Catálogos de máquinas y componentes (src/catalogos.ts)
registrarCatalogos(app, pool, verificarSesion);
registrarUsuarios(app, pool, verificarSesion);
registrarSalidas(app, pool, verificarSesion);
registrarPanel(app, pool, verificarSesion);
