// Salidas y entradas de refacciones y herramientas, con catálogos de personal y áreas.
// Guarda en la misma tabla "movimientos" que usa el sistema anterior: además de los campos nuevos
// (personal_id, area, motivo, maquina_id, usuario_id) llena los de texto (solicitado_por, maquina,
// entregado_por) para que el historial anterior siga funcionando igual.
import type { Express, Request, Response, RequestHandler, NextFunction } from "express";
import type { Pool, PoolClient } from "pg";

type Handler = (req: Request, res: Response) => Promise<void>;
const manejar = (fn: Handler): RequestHandler => (req, res) => {
  fn(req, res).catch((e) => {
    console.error("[salidas]", e);
    if (!res.headersSent) res.status(500).json({ error: "Error en el servidor" });
  });
};
const texto = (v: unknown, max = 200) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
};
const editorOAdmin: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (["admin", "refacciones"].includes(String(req.usuario?.rol))) return next();
  res.status(403).json({ error: "No tienes permiso para registrar movimientos" });
};
const soloAdmin: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (req.usuario?.rol === "admin") return next();
  res.status(403).json({ error: "Solo un administrador puede hacer esto" });
};

export const MOTIVOS = ["Correctivo", "Preventivo", "Proyecto o mejora", "Herramienta de trabajo", "Reposición", "Otro"];
const AREAS_INICIALES = ["Inyección", "Soplado", "Tampografía", "Mantenimiento", "Taller", "Almacén", "Calidad", "Producción", "Edificio e instalaciones", "Transporte"];

async function preparar(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS personal (
      id serial PRIMARY KEY,
      nombre text NOT NULL,
      area text,
      activo boolean NOT NULL DEFAULT true,
      creado_en timestamptz NOT NULL DEFAULT now()
    )`);
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS personal_nombre_unico ON personal (lower(nombre))");
  await pool.query(`CREATE TABLE IF NOT EXISTS areas (
      id serial PRIMARY KEY,
      nombre text NOT NULL,
      activo boolean NOT NULL DEFAULT true
    )`);
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS areas_nombre_unico ON areas (lower(nombre))");
  const hay = await pool.query("SELECT 1 FROM areas LIMIT 1");
  if (!hay.rows.length) {
    await pool.query("INSERT INTO areas (nombre) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING", [AREAS_INICIALES]);
  }
  await pool.query(`ALTER TABLE movimientos
      ADD COLUMN IF NOT EXISTS personal_id integer,
      ADD COLUMN IF NOT EXISTS area text,
      ADD COLUMN IF NOT EXISTS motivo text,
      ADD COLUMN IF NOT EXISTS maquina_id integer,
      ADD COLUMN IF NOT EXISTS usuario_id integer,
      ADD COLUMN IF NOT EXISTS proveedor text`);
  await pool.query("CREATE INDEX IF NOT EXISTS movimientos_fecha_idx ON movimientos (fecha)");
}

export function registrarSalidas(app: Express, pool: Pool, verificarSesion: RequestHandler) {
  preparar(pool).catch((e) => console.error("[salidas] no se pudo preparar:", e.message));
  const auth = verificarSesion;

  // ===================== PERSONAL =====================
  app.get("/personal", auth, manejar(async (_req, res) => {
    const r = await pool.query(`
      SELECT p.id, p.nombre, p.area, p.activo,
        (SELECT count(*)::int FROM movimientos m WHERE m.personal_id = p.id) AS movimientos
      FROM personal p ORDER BY p.activo DESC, lower(p.nombre)`);
    res.json(r.rows);
  }));

  app.post("/personal", auth, editorOAdmin, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre, 120);
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const ya = await pool.query("SELECT id, activo FROM personal WHERE lower(nombre) = lower($1)", [nombre]);
    if (ya.rows.length) {
      if (!ya.rows[0].activo) {
        const r = await pool.query("UPDATE personal SET activo = true, area = coalesce($2, area) WHERE id = $1 RETURNING *", [ya.rows[0].id, texto(req.body?.area, 80)]);
        res.json({ ...r.rows[0], movimientos: 0 }); return;
      }
      res.status(409).json({ error: "Esa persona ya está en la lista", id: ya.rows[0].id }); return;
    }
    const r = await pool.query("INSERT INTO personal (nombre, area) VALUES ($1, $2) RETURNING *", [nombre, texto(req.body?.area, 80)]);
    // Las salidas anteriores escritas a mano con ese mismo nombre quedan ligadas a la persona
    await pool.query("UPDATE movimientos SET personal_id = $1 WHERE personal_id IS NULL AND lower(trim(solicitado_por)) = lower($2)", [r.rows[0].id, nombre]);
    res.status(201).json({ ...r.rows[0], movimientos: 0 });
  }));

  app.put("/personal/:id", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const sets: string[] = []; const vals: unknown[] = [];
    if (b.nombre !== undefined) {
      const nombre = texto(b.nombre, 120);
      if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
      const ya = await pool.query("SELECT 1 FROM personal WHERE lower(nombre) = lower($1) AND id <> $2", [nombre, id]);
      if (ya.rows.length) { res.status(409).json({ error: "Ya hay otra persona con ese nombre" }); return; }
      vals.push(nombre); sets.push(`nombre = $${vals.length}`);
    }
    if (b.area !== undefined) { vals.push(texto(b.area, 80)); sets.push(`area = $${vals.length}`); }
    if (b.activo !== undefined) { vals.push(b.activo === true || b.activo === "true"); sets.push(`activo = $${vals.length}`); }
    if (!sets.length) { res.status(400).json({ error: "No hay cambios" }); return; }
    vals.push(id);
    const r = await pool.query(`UPDATE personal SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING *`, vals);
    if (!r.rows.length) { res.status(404).json({ error: "No existe" }); return; }
    if (b.nombre !== undefined) await pool.query("UPDATE movimientos SET solicitado_por = $1 WHERE personal_id = $2", [r.rows[0].nombre, id]);
    res.json(r.rows[0]);
  }));

  // Nombres escritos a mano en salidas anteriores que todavía no están en la lista de personal
  app.get("/personal/sugeridos", auth, editorOAdmin, manejar(async (_req, res) => {
    const r = await pool.query(`
      SELECT min(trim(solicitado_por)) AS nombre, count(*)::int AS veces, max(fecha) AS ultima
      FROM movimientos
      WHERE personal_id IS NULL AND coalesce(trim(solicitado_por), '') <> ''
        AND NOT EXISTS (SELECT 1 FROM personal p WHERE lower(p.nombre) = lower(trim(movimientos.solicitado_por)))
      GROUP BY lower(trim(solicitado_por))
      ORDER BY count(*) DESC LIMIT 300`);
    res.json(r.rows);
  }));

  // Unir un nombre escrito a mano con una persona de la lista (ej. "juan p" -> "Juan Pérez")
  app.post("/personal/:id/unir", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const nombre = texto(req.body?.nombre, 255);
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const p = await pool.query("SELECT nombre FROM personal WHERE id = $1", [id]);
    if (!p.rows.length) { res.status(404).json({ error: "No existe" }); return; }
    const r = await pool.query(
      "UPDATE movimientos SET personal_id = $1, solicitado_por = $2 WHERE personal_id IS NULL AND lower(trim(solicitado_por)) = lower($3)",
      [id, p.rows[0].nombre, nombre]);
    res.json({ ok: true, unidas: r.rowCount });
  }));

  // ===================== ÁREAS =====================
  app.get("/areas", auth, manejar(async (_req, res) => {
    const r = await pool.query("SELECT id, nombre, activo FROM areas ORDER BY activo DESC, lower(nombre)");
    res.json(r.rows);
  }));
  app.post("/areas", auth, soloAdmin, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre, 80);
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const ya = await pool.query("SELECT id FROM areas WHERE lower(nombre) = lower($1)", [nombre]);
    if (ya.rows.length) { await pool.query("UPDATE areas SET activo = true WHERE id = $1", [ya.rows[0].id]); res.json({ id: ya.rows[0].id, nombre, activo: true }); return; }
    const r = await pool.query("INSERT INTO areas (nombre) VALUES ($1) RETURNING *", [nombre]);
    res.status(201).json(r.rows[0]);
  }));
  app.put("/areas/:id", auth, soloAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const actual = await pool.query("SELECT nombre FROM areas WHERE id = $1", [id]);
    if (!actual.rows.length) { res.status(404).json({ error: "No existe" }); return; }
    const nombre = req.body?.nombre !== undefined ? texto(req.body.nombre, 80) : actual.rows[0].nombre;
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const activo = req.body?.activo === undefined ? true : req.body.activo === true;
    const r = await pool.query("UPDATE areas SET nombre = $1, activo = $2 WHERE id = $3 RETURNING *", [nombre, activo, id]);
    if (nombre !== actual.rows[0].nombre) {
      await pool.query("UPDATE movimientos SET area = $1 WHERE area = $2", [nombre, actual.rows[0].nombre]);
      await pool.query("UPDATE personal SET area = $1 WHERE area = $2", [nombre, actual.rows[0].nombre]);
    }
    res.json(r.rows[0]);
  }));

  // ===================== REGISTRAR SALIDA / ENTRADA =====================
  app.post("/salidas", auth, editorOAdmin, manejar(async (req, res) => {
    const b = req.body || {};
    const tipo = b.tipo === "ENTRADA" ? "ENTRADA" : "SALIDA";
    const items = Array.isArray(b.items) ? b.items : [];
    const lista = items
      .map((x: { id: unknown; cantidad: unknown }) => ({ id: Number(x.id), cantidad: Math.round(Number(x.cantidad)) }))
      .filter((x: { id: number; cantidad: number }) => Number.isInteger(x.id) && x.id > 0 && Number.isFinite(x.cantidad) && x.cantidad > 0);
    if (!lista.length) { res.status(400).json({ error: "Agrega al menos una refacción con cantidad" }); return; }
    if (lista.length > 200) { res.status(400).json({ error: "Máximo 200 refacciones por movimiento" }); return; }

    const personalId = b.personal_id ? Number(b.personal_id) : null;
    const maquinaId = b.maquina_id ? Number(b.maquina_id) : null;
    const motivo = texto(b.motivo, 60);
    if (motivo && !MOTIVOS.includes(motivo)) { res.status(400).json({ error: "Motivo no válido" }); return; }
    if (tipo === "SALIDA" && !personalId) { res.status(400).json({ error: "Elige quién la solicitó" }); return; }

    const persona = personalId ? (await pool.query("SELECT nombre, area FROM personal WHERE id = $1 AND activo", [personalId])).rows[0] : null;
    if (personalId && !persona) { res.status(400).json({ error: "Esa persona no está en la lista" }); return; }
    const area = texto(b.area, 80) || persona?.area || null;
    if (area) {
      const ok = await pool.query("SELECT 1 FROM areas WHERE nombre = $1", [area]);
      if (!ok.rows.length) { res.status(400).json({ error: "Área no válida" }); return; }
    }
    const maquina = maquinaId ? (await pool.query("SELECT coalesce(nullif(trim(nombre), ''), nullif(concat_ws(' ', maquinamod, maquinaesp), ''), 'Máquina ' || id) AS nombre FROM maquinas WHERE id = $1", [maquinaId])).rows[0] : null;
    if (maquinaId && !maquina) { res.status(400).json({ error: "Esa máquina no existe" }); return; }
    const usuario = (await pool.query("SELECT nombre FROM usuarios WHERE id = $1", [req.usuario?.id])).rows[0];
    const nota = texto(b.nota, 500);
    const proveedor = tipo === "ENTRADA" ? texto(b.proveedor, 160) : null;

    const client: PoolClient = await pool.connect();
    const alertas: { refinterna: string; nombre: string }[] = [];
    const ids: number[] = [];
    try {
      await client.query("BEGIN");
      for (const it of lista) {
        const r = await client.query("SELECT cantidad, refinterna, nombreprod FROM refacciones WHERE id = $1 FOR UPDATE", [it.id]);
        if (!r.rows.length) throw Object.assign(new Error(`La refacción ${it.id} ya no existe`), { status: 400 });
        const antes = Number(r.rows[0].cantidad) || 0;
        const despues = tipo === "SALIDA" ? antes - it.cantidad : antes + it.cantidad;
        await client.query("UPDATE refacciones SET cantidad = $1, updated_at = now() WHERE id = $2", [Math.max(0, despues), it.id]);
        const m = await client.query(
          `INSERT INTO movimientos (refaccion_id, tipo_movimiento, cantidad, solicitado_por, entregado_por, maquina, nota, stock_despues,
             personal_id, area, motivo, maquina_id, usuario_id, proveedor)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [it.id, tipo, it.cantidad, persona?.nombre || null, usuario?.nombre || null, maquina?.nombre || null, nota, despues,
            personalId, area, motivo, maquinaId, req.usuario?.id ?? null, proveedor]);
        ids.push(m.rows[0].id);
        if (tipo === "SALIDA" && despues <= 0) {
          await client.query("INSERT INTO alertas_stock (refaccion_id, mensaje) VALUES ($1, $2)", [it.id, "⚠️ Stock en cero — revisar inventario"]);
          alertas.push({ refinterna: r.rows[0].refinterna, nombre: r.rows[0].nombreprod });
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      const err = e as Error & { status?: number };
      if (err.status) { res.status(err.status).json({ error: err.message }); return; }
      throw e;
    } finally {
      client.release();
    }
    res.status(201).json({ ok: true, ids, alertasStock: alertas });
  }));

  // ===================== HISTORIAL =====================
  // Todo lo de un periodo (las estadísticas se calculan en la app). Incluye lo registrado en el sistema anterior.
  app.get("/salidas", auth, editorOAdmin, manejar(async (req, res) => {
    const hoy = new Date();
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.desde)) ? String(req.query.desde)
      : new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().slice(0, 10);
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.hasta)) ? String(req.query.hasta) : hoy.toISOString().slice(0, 10);
    const personal = req.query.personal_id ? Number(req.query.personal_id) : null;
    const vals: unknown[] = [desde, hasta];
    let filtro = "";
    if (personal) { vals.push(personal); filtro = `AND m.personal_id = $${vals.length}`; }
    const r = await pool.query(`
      SELECT m.id, m.refaccion_id, upper(coalesce(m.tipo_movimiento, 'SALIDA')) AS tipo, m.cantidad, m.fecha, m.nota, m.en_odoo, m.stock_despues,
        m.personal_id, coalesce(p.nombre, m.solicitado_por) AS solicitado_por, m.entregado_por,
        m.area, m.motivo, m.maquina_id, coalesce(nullif(trim(q.nombre), ''), nullif(concat_ws(' ', q.maquinamod, q.maquinaesp), ''), m.maquina) AS maquina, m.proveedor,
        r.refinterna, r.nombreprod, r.tipoprod, r.unidad
      FROM movimientos m
      LEFT JOIN refacciones r ON r.id = m.refaccion_id
      LEFT JOIN personal p ON p.id = m.personal_id
      LEFT JOIN maquinas q ON q.id = m.maquina_id
      WHERE m.fecha >= $1::date AND m.fecha < ($2::date + 1) ${filtro}
      ORDER BY m.fecha DESC, m.id DESC
      LIMIT 20000`, vals);
    res.json({ desde, hasta, movimientos: r.rows, motivos: MOTIVOS });
  }));

  // Marcar varios movimientos como registrados (o no) en Odoo
  app.put("/salidas/odoo", auth, editorOAdmin, manejar(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((x: number) => Number.isInteger(x) && x > 0) : [];
    if (!ids.length) { res.status(400).json({ error: "No hay movimientos seleccionados" }); return; }
    if (ids.length > 5000) { res.status(400).json({ error: "Máximo 5000 por vez" }); return; }
    const valor = req.body?.valor !== false;
    const r = await pool.query("UPDATE movimientos SET en_odoo = $1 WHERE id = ANY($2::int[])", [valor, ids]);
    res.json({ ok: true, actualizados: r.rowCount });
  }));

  // ===================== EDITAR UN MOVIMIENTO =====================
  // Si cambia la cantidad, la existencia se corrige por la diferencia
  app.put("/salidas/:id", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const client: PoolClient = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query("SELECT id, refaccion_id, cantidad, upper(coalesce(tipo_movimiento, 'SALIDA')) AS tipo FROM movimientos WHERE id = $1 FOR UPDATE", [id]);
      if (!r.rows.length) { await client.query("ROLLBACK"); res.status(404).json({ error: "El movimiento no existe" }); return; }
      const mov = r.rows[0];
      const sets: string[] = []; const vals: unknown[] = [];
      const poner = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };

      if (b.cantidad !== undefined) {
        const c = Math.round(Number(b.cantidad));
        if (!Number.isFinite(c) || c <= 0) throw Object.assign(new Error("La cantidad debe ser mayor a 0"), { status: 400 });
        const dif = c - Number(mov.cantidad);
        if (dif && mov.refaccion_id) {
          const delta = mov.tipo === "ENTRADA" ? dif : -dif;
          await client.query("UPDATE refacciones SET cantidad = GREATEST(0, cantidad + $1), updated_at = now() WHERE id = $2", [delta, mov.refaccion_id]);
        }
        poner("cantidad", c);
      }
      if (b.personal_id !== undefined) {
        if (b.personal_id) {
          const per = (await client.query("SELECT id, nombre FROM personal WHERE id = $1", [Number(b.personal_id)])).rows[0];
          if (!per) throw Object.assign(new Error("Esa persona no está en la lista"), { status: 400 });
          poner("personal_id", per.id); poner("solicitado_por", per.nombre);
        } else if (mov.tipo === "SALIDA") {
          throw Object.assign(new Error("Elige quién la solicitó"), { status: 400 });
        } else { poner("personal_id", null); poner("solicitado_por", null); }
      }
      if (b.area !== undefined) {
        const area = texto(b.area, 80);
        if (area && !(await client.query("SELECT 1 FROM areas WHERE nombre = $1", [area])).rows.length) throw Object.assign(new Error("Área no válida"), { status: 400 });
        poner("area", area);
      }
      if (b.maquina_id !== undefined) {
        if (b.maquina_id) {
          const q = (await client.query("SELECT id, coalesce(nullif(trim(nombre), ''), nullif(concat_ws(' ', maquinamod, maquinaesp), ''), 'Máquina ' || id) AS nombre FROM maquinas WHERE id = $1", [Number(b.maquina_id)])).rows[0];
          if (!q) throw Object.assign(new Error("Esa máquina no existe"), { status: 400 });
          poner("maquina_id", q.id); poner("maquina", q.nombre);
        } else { poner("maquina_id", null); poner("maquina", null); }
      }
      if (b.motivo !== undefined) {
        const motivo = texto(b.motivo, 60);
        if (motivo && !MOTIVOS.includes(motivo)) throw Object.assign(new Error("Motivo no válido"), { status: 400 });
        poner("motivo", motivo);
      }
      if (b.nota !== undefined) poner("nota", texto(b.nota, 500));
      if (b.proveedor !== undefined) poner("proveedor", texto(b.proveedor, 160));
      if (!sets.length) throw Object.assign(new Error("No hay cambios"), { status: 400 });
      vals.push(id);
      await client.query(`UPDATE movimientos SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      const err = e as Error & { status?: number };
      if (err.status) { res.status(err.status).json({ error: err.message }); return; }
      throw e;
    } finally {
      client.release();
    }
    const fila = await pool.query(`
      SELECT m.id, m.cantidad, m.nota, m.personal_id, coalesce(p.nombre, m.solicitado_por) AS solicitado_por, m.area, m.motivo,
        m.maquina_id, coalesce(nullif(trim(q.nombre), ''), nullif(concat_ws(' ', q.maquinamod, q.maquinaesp), ''), m.maquina) AS maquina, m.proveedor, r.cantidad AS stock
      FROM movimientos m LEFT JOIN personal p ON p.id = m.personal_id LEFT JOIN maquinas q ON q.id = m.maquina_id
      LEFT JOIN refacciones r ON r.id = m.refaccion_id WHERE m.id = $1`, [id]);
    res.json(fila.rows[0]);
  }));

  app.get("/salidas/motivos", auth, (_req, res) => { res.json(MOTIVOS); });
}
