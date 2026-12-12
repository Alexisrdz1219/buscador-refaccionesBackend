// Burbuja flotante: notas privadas de cada usuario y seguimiento de refacciones en envío.
// El seguimiento usa su propia tabla (con historial de llegadas) y mantiene al día la marca
// refacciones.en_envio y sus campos, que son los que usa el sistema anterior.
import type { Express, Request, Response, RequestHandler, NextFunction } from "express";
import type { Pool, PoolClient } from "pg";

type Handler = (req: Request, res: Response) => Promise<void>;
const manejar = (fn: Handler): RequestHandler => (req, res) => {
  fn(req, res).catch((e) => {
    console.error("[panel]", e);
    if (!res.headersSent) res.status(500).json({ error: "Error en el servidor" });
  });
};
const texto = (v: unknown, max = 200) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
};
const fecha = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);
const editorOAdmin: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (["admin", "refacciones"].includes(String(req.usuario?.rol))) return next();
  res.status(403).json({ error: "No tienes permiso para cambiar los envíos" });
};
/** Fecha y hora ISO válida (de aquí a 5 años) o null */
const fechaHora = (v: unknown) => {
  if (!v) return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() > Date.now() + 5 * 365 * 864e5 || d.getTime() < Date.now() - 365 * 864e5) return null;
  return d.toISOString();
};
const COLORES = ["amarillo", "verde", "azul", "rosa", "morado", "naranja", "gris"];

async function preparar(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS notas (
      id serial PRIMARY KEY,
      usuario_id integer NOT NULL,
      texto text NOT NULL DEFAULT '',
      color text NOT NULL DEFAULT 'amarillo',
      fijada boolean NOT NULL DEFAULT false,
      hecha boolean NOT NULL DEFAULT false,
      creada timestamptz NOT NULL DEFAULT now(),
      actualizada timestamptz NOT NULL DEFAULT now()
    )`);
  await pool.query("CREATE INDEX IF NOT EXISTS notas_usuario_idx ON notas (usuario_id)");
  // Recordatorio: fecha y hora en que la burbuja avisa; "visto" cuando el usuario ya lo atendió
  await pool.query("ALTER TABLE notas ADD COLUMN IF NOT EXISTS recordar timestamptz, ADD COLUMN IF NOT EXISTS visto boolean NOT NULL DEFAULT false");
  await pool.query("ALTER TABLE notas ADD COLUMN IF NOT EXISTS actualizada_por integer");
  await pool.query(`CREATE TABLE IF NOT EXISTS notas_compartidas (
      nota_id integer NOT NULL REFERENCES notas(id) ON DELETE CASCADE,
      usuario_id integer NOT NULL,
      visto boolean NOT NULL DEFAULT false,
      PRIMARY KEY (nota_id, usuario_id)
    )`);
  await pool.query("CREATE INDEX IF NOT EXISTS notas_comp_usuario_idx ON notas_compartidas (usuario_id)");
  await pool.query(`CREATE TABLE IF NOT EXISTS envios_seguimiento (
      id serial PRIMARY KEY,
      refaccion_id integer NOT NULL REFERENCES refacciones(id) ON DELETE CASCADE,
      cantidad integer,
      proveedor text,
      num_pedido text,
      fecha_envio date DEFAULT current_date,
      fecha_estimada date,
      nota text,
      estado text NOT NULL DEFAULT 'en_camino',
      fecha_recibido timestamptz,
      cantidad_recibida integer,
      creado_por integer,
      recibido_por integer,
      creado_en timestamptz NOT NULL DEFAULT now()
    )`);
  await pool.query("CREATE INDEX IF NOT EXISTS envios_seg_estado_idx ON envios_seguimiento (estado)");
  await conciliar(pool);
}

/**
 * Lo marcado en el sistema anterior entra al seguimiento, y lo que allá se marcó como recibido se cierra aquí.
 */
async function conciliar(db: Pool | PoolClient) {
  await db.query(`
    INSERT INTO envios_seguimiento (refaccion_id, proveedor, num_pedido, fecha_envio, nota)
    SELECT r.id, r.proveedor_envio, r.num_pedido, coalesce(r.fecha_envio::date, current_date), r.nota_envio
    FROM refacciones r
    WHERE r.en_envio IS TRUE
      AND NOT EXISTS (SELECT 1 FROM envios_seguimiento e WHERE e.refaccion_id = r.id AND e.estado = 'en_camino')`);
  await db.query(`
    UPDATE envios_seguimiento e SET estado = 'recibido', fecha_recibido = now(),
      nota = concat_ws(' · ', nullif(e.nota, ''), 'Marcada como recibida en el sistema anterior')
    FROM refacciones r
    WHERE r.id = e.refaccion_id AND e.estado = 'en_camino' AND r.en_envio IS NOT TRUE`);
}

/** La marca del sistema anterior refleja el envío abierto más antiguo de la refacción */
async function sincronizarMarca(db: Pool | PoolClient, refaccionId: number) {
  const abierto = (await db.query(
    `SELECT fecha_envio, proveedor, num_pedido, nota FROM envios_seguimiento
     WHERE refaccion_id = $1 AND estado = 'en_camino' ORDER BY fecha_envio NULLS LAST, id LIMIT 1`, [refaccionId])).rows[0];
  if (abierto) {
    await db.query(
      `UPDATE refacciones SET en_envio = true, fecha_envio = $2, proveedor_envio = $3, num_pedido = $4, nota_envio = $5, updated_at = now()
       WHERE id = $1`, [refaccionId, abierto.fecha_envio, abierto.proveedor, abierto.num_pedido, abierto.nota]);
  } else {
    await db.query(
      `UPDATE refacciones SET en_envio = false, fecha_envio = NULL, proveedor_envio = NULL, num_pedido = NULL, nota_envio = NULL, updated_at = now()
       WHERE id = $1`, [refaccionId]);
  }
}

export function registrarPanel(app: Express, pool: Pool, verificarSesion: RequestHandler) {
  preparar(pool).catch((e) => console.error("[panel] no se pudo preparar:", e.message));
  const auth = verificarSesion;

  // ===================== NOTAS (privadas, o compartidas con quien el autor elija) =====================
  // El autor comparte. Los invitados pueden editar, palomear y poner recordatorio; solo el autor borra o cambia
  // con quién se comparte. "visto" (recordatorio atendido) es de cada persona.
  const SELECT_NOTAS = `
    SELECT n.id, n.texto, n.color, n.fijada, n.hecha, n.recordar, n.creada, n.actualizada,
      (n.usuario_id = $1) AS mia, ua.nombre AS autor, ue.nombre AS editada_por,
      CASE WHEN n.usuario_id = $1 THEN n.visto ELSE coalesce(c.visto, false) END AS visto,
      (SELECT coalesce(json_agg(json_build_object('id', cu.id, 'nombre', cu.nombre) ORDER BY cu.nombre), '[]'::json)
         FROM notas_compartidas x JOIN usuarios cu ON cu.id = x.usuario_id WHERE x.nota_id = n.id) AS compartida_con
    FROM notas n
    JOIN usuarios ua ON ua.id = n.usuario_id
    LEFT JOIN usuarios ue ON ue.id = n.actualizada_por
    LEFT JOIN notas_compartidas c ON c.nota_id = n.id AND c.usuario_id = $1`;
  const leerNota = async (id: number, yo: number) =>
    (await pool.query(`${SELECT_NOTAS} WHERE n.id = $2 AND (n.usuario_id = $1 OR c.usuario_id IS NOT NULL)`, [yo, id])).rows[0];

  app.get("/me/notas", auth, manejar(async (req, res) => {
    const r = await pool.query(`${SELECT_NOTAS}
      WHERE n.usuario_id = $1 OR c.usuario_id IS NOT NULL
      ORDER BY n.fijada DESC, n.hecha, n.actualizada DESC LIMIT 800`, [req.usuario?.id]);
    res.json(r.rows);
  }));

  // Usuarios para elegir con quién compartir (solo nombre y rol)
  app.get("/me/companeros", auth, manejar(async (req, res) => {
    const r = await pool.query("SELECT id, nombre, rol FROM usuarios WHERE coalesce(activo, true) AND id <> $1 ORDER BY lower(nombre)", [req.usuario?.id]);
    res.json(r.rows);
  }));

  app.post("/me/notas", auth, manejar(async (req, res) => {
    const t = texto(req.body?.texto, 5000) || "";
    const color = COLORES.includes(String(req.body?.color)) ? String(req.body.color) : "amarillo";
    const n = await pool.query("SELECT count(*)::int AS c FROM notas WHERE usuario_id = $1", [req.usuario?.id]);
    if (n.rows[0].c >= 500) { res.status(400).json({ error: "Tienes demasiadas notas. Borra algunas." }); return; }
    const recordar = fechaHora(req.body?.recordar);
    const r = await pool.query("INSERT INTO notas (usuario_id, texto, color, recordar) VALUES ($1, $2, $3, $4) RETURNING id",
      [req.usuario?.id, t, color, recordar]);
    res.status(201).json(await leerNota(r.rows[0].id, req.usuario!.id));
  }));

  app.put("/me/notas/:id", auth, manejar(async (req, res) => {
    const id = Number(req.params.id); const yo = req.usuario!.id;
    const actual = await leerNota(id, yo);
    if (!actual) { res.status(404).json({ error: "La nota no existe" }); return; }
    const b = req.body || {};
    const sets: string[] = []; const vals: unknown[] = [];
    if (b.texto !== undefined) { vals.push(String(b.texto ?? "").slice(0, 5000)); sets.push(`texto = $${vals.length}`); }
    if (b.color !== undefined && COLORES.includes(String(b.color))) { vals.push(String(b.color)); sets.push(`color = $${vals.length}`); }
    if (b.fijada !== undefined) { vals.push(b.fijada === true); sets.push(`fijada = $${vals.length}`); }
    if (b.hecha !== undefined) { vals.push(b.hecha === true); sets.push(`hecha = $${vals.length}`); }
    let nuevoRecordatorio = false;
    if (b.recordar !== undefined) {
      if (b.recordar !== null && !fechaHora(b.recordar)) { res.status(400).json({ error: "Fecha de recordatorio no válida" }); return; }
      vals.push(b.recordar === null ? null : fechaHora(b.recordar)); sets.push(`recordar = $${vals.length}`, "visto = false");
      nuevoRecordatorio = true;
    }
    if (sets.length) {
      vals.push(yo); sets.push(`actualizada_por = $${vals.length}`);
      vals.push(id);
      await pool.query(`UPDATE notas SET ${sets.join(", ")}, actualizada = now() WHERE id = $${vals.length}`, vals);
      // Un recordatorio nuevo vuelve a avisarle a todos
      if (nuevoRecordatorio) await pool.query("UPDATE notas_compartidas SET visto = false WHERE nota_id = $1", [id]);
    }
    // Recordatorio atendido: solo para quien lo atendió
    if (b.visto !== undefined) {
      if (actual.mia) await pool.query("UPDATE notas SET visto = $1 WHERE id = $2", [b.visto === true, id]);
      else await pool.query("UPDATE notas_compartidas SET visto = $1 WHERE nota_id = $2 AND usuario_id = $3", [b.visto === true, id, yo]);
    }
    if (!sets.length && b.visto === undefined) { res.status(400).json({ error: "No hay cambios" }); return; }
    res.json(await leerNota(id, yo));
  }));

  // Con quién se comparte (solo el autor). Se manda la lista completa.
  app.put("/me/notas/:id/compartir", auth, manejar(async (req, res) => {
    const id = Number(req.params.id); const yo = req.usuario!.id;
    const nota = (await pool.query("SELECT usuario_id FROM notas WHERE id = $1", [id])).rows[0];
    if (!nota) { res.status(404).json({ error: "La nota no existe" }); return; }
    if (nota.usuario_id !== yo) { res.status(403).json({ error: "Solo quien creó la nota puede cambiar con quién se comparte" }); return; }
    const ids = Array.isArray(req.body?.usuarios)
      ? [...new Set<number>(req.body.usuarios.map(Number).filter((x: number) => Number.isInteger(x) && x > 0 && x !== yo))] : [];
    if (ids.length > 100) { res.status(400).json({ error: "Máximo 100 personas" }); return; }
    const validos: number[] = ids.length
      ? (await pool.query("SELECT id FROM usuarios WHERE id = ANY($1::int[]) AND coalesce(activo, true)", [ids])).rows.map((x) => x.id) : [];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM notas_compartidas WHERE nota_id = $1 AND NOT (usuario_id = ANY($2::int[]))", [id, validos]);
      if (validos.length) {
        await client.query(
          "INSERT INTO notas_compartidas (nota_id, usuario_id, visto) SELECT $1, unnest($2::int[]), false ON CONFLICT (nota_id, usuario_id) DO NOTHING", [id, validos]);
      }
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
    res.json(await leerNota(id, yo));
  }));

  // El autor la borra para todos; un invitado solo se la quita de su lista
  app.delete("/me/notas/:id", auth, manejar(async (req, res) => {
    const id = Number(req.params.id); const yo = req.usuario?.id;
    const r = await pool.query("DELETE FROM notas WHERE id = $1 AND usuario_id = $2", [id, yo]);
    if (r.rowCount) { res.json({ ok: true, borrada: true }); return; }
    const q = await pool.query("DELETE FROM notas_compartidas WHERE nota_id = $1 AND usuario_id = $2", [id, yo]);
    if (!q.rowCount) { res.status(404).json({ error: "La nota no existe" }); return; }
    res.json({ ok: true, quitada: true });
  }));

  // ===================== SEGUIMIENTO DE ENVÍOS (compartido) =====================
  const SELECT_ENVIO = `
    SELECT e.id, e.refaccion_id, e.cantidad, e.proveedor, e.num_pedido, e.fecha_envio, e.fecha_estimada, e.nota, e.estado,
      e.fecha_recibido, e.cantidad_recibida, e.creado_en,
      (e.fecha_estimada - current_date) AS dias_para_llegar,
      (current_date - e.fecha_envio) AS dias_en_camino,
      r.refinterna, r.nombreprod, r.unidad, r.ubicacion,
      uc.nombre AS creado_por, ur.nombre AS recibido_por
    FROM envios_seguimiento e
    JOIN refacciones r ON r.id = e.refaccion_id
    LEFT JOIN usuarios uc ON uc.id = e.creado_por
    LEFT JOIN usuarios ur ON ur.id = e.recibido_por`;

  app.get("/seguimiento", auth, manejar(async (req, res) => {
    await conciliar(pool);
    const recibidos = req.query.estado === "recibidos";
    const r = recibidos
      ? await pool.query(`${SELECT_ENVIO} WHERE e.estado <> 'en_camino' AND e.fecha_recibido > now() - interval '60 days' ORDER BY e.fecha_recibido DESC LIMIT 300`)
      : await pool.query(`${SELECT_ENVIO} WHERE e.estado = 'en_camino' ORDER BY e.fecha_estimada NULLS LAST, e.fecha_envio, e.id`);
    res.json(r.rows);
  }));

  app.post("/seguimiento", auth, editorOAdmin, manejar(async (req, res) => {
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items : [{ id: b.refaccion_id, cantidad: b.cantidad }];
    const lista = items.map((x: { id: unknown; cantidad: unknown }) => ({ id: Number(x.id), cantidad: x.cantidad ? Math.round(Number(x.cantidad)) : null }))
      .filter((x: { id: number }) => Number.isInteger(x.id) && x.id > 0);
    if (!lista.length) { res.status(400).json({ error: "Agrega al menos una refacción" }); return; }
    if (lista.length > 200) { res.status(400).json({ error: "Máximo 200 refacciones por vez" }); return; }
    const client = await pool.connect();
    const ids: number[] = [];
    try {
      await client.query("BEGIN");
      for (const it of lista) {
        const ok = await client.query("SELECT 1 FROM refacciones WHERE id = $1", [it.id]);
        if (!ok.rows.length) continue;
        const r = await client.query(
          `INSERT INTO envios_seguimiento (refaccion_id, cantidad, proveedor, num_pedido, fecha_envio, fecha_estimada, nota, creado_por)
           VALUES ($1, $2, $3, $4, coalesce($5::date, current_date), $6, $7, $8) RETURNING id`,
          [it.id, it.cantidad && it.cantidad > 0 ? it.cantidad : null, texto(b.proveedor, 160), texto(b.num_pedido, 80),
            fecha(b.fecha_envio), fecha(b.fecha_estimada), texto(b.nota, 500), req.usuario?.id ?? null]);
        ids.push(r.rows[0].id);
        await sincronizarMarca(client, it.id);
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { client.release(); }
    const r = await pool.query(`${SELECT_ENVIO} WHERE e.id = ANY($1::int[])`, [ids]);
    res.status(201).json(r.rows);
  }));

  app.put("/seguimiento/:id", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const sets: string[] = []; const vals: unknown[] = [];
    const poner = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.cantidad !== undefined) poner("cantidad", b.cantidad ? Math.max(1, Math.round(Number(b.cantidad))) || null : null);
    if (b.proveedor !== undefined) poner("proveedor", texto(b.proveedor, 160));
    if (b.num_pedido !== undefined) poner("num_pedido", texto(b.num_pedido, 80));
    if (b.fecha_envio !== undefined) poner("fecha_envio", fecha(b.fecha_envio));
    if (b.fecha_estimada !== undefined) poner("fecha_estimada", fecha(b.fecha_estimada));
    if (b.nota !== undefined) poner("nota", texto(b.nota, 500));
    if (!sets.length) { res.status(400).json({ error: "No hay cambios" }); return; }
    vals.push(id);
    const r = await pool.query(`UPDATE envios_seguimiento SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING refaccion_id`, vals);
    if (!r.rows.length) { res.status(404).json({ error: "El envío no existe" }); return; }
    await sincronizarMarca(pool, r.rows[0].refaccion_id);
    res.json((await pool.query(`${SELECT_ENVIO} WHERE e.id = $1`, [id])).rows[0]);
  }));

  // Llegó: se cierra el envío y, si se pide, se registra la entrada (suma existencia y queda en Salidas)
  app.post("/seguimiento/:id/llego", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const client = await pool.connect();
    let entrada = false;
    try {
      await client.query("BEGIN");
      const e = (await client.query("SELECT * FROM envios_seguimiento WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!e) { await client.query("ROLLBACK"); res.status(404).json({ error: "El envío no existe" }); return; }
      if (e.estado !== "en_camino") { await client.query("ROLLBACK"); res.status(400).json({ error: "Este envío ya estaba cerrado" }); return; }
      const recibida = req.body?.cantidad ? Math.max(1, Math.round(Number(req.body.cantidad))) || null : e.cantidad;
      await client.query(
        "UPDATE envios_seguimiento SET estado = 'recibido', fecha_recibido = now(), cantidad_recibida = $2, recibido_por = $3 WHERE id = $1",
        [id, recibida, req.usuario?.id ?? null]);
      if (req.body?.registrar_entrada && recibida) {
        const r = (await client.query("SELECT cantidad FROM refacciones WHERE id = $1 FOR UPDATE", [e.refaccion_id])).rows[0];
        const despues = (Number(r?.cantidad) || 0) + recibida;
        await client.query("UPDATE refacciones SET cantidad = $1, updated_at = now() WHERE id = $2", [despues, e.refaccion_id]);
        const usuario = (await client.query("SELECT nombre FROM usuarios WHERE id = $1", [req.usuario?.id])).rows[0];
        await client.query(
          `INSERT INTO movimientos (refaccion_id, tipo_movimiento, cantidad, entregado_por, nota, stock_despues, usuario_id, proveedor, area, motivo)
           VALUES ($1, 'ENTRADA', $2, $3, $4, $5, $6, $7, 'Almacén', 'Reposición')`,
          [e.refaccion_id, recibida, usuario?.nombre || null, `Llegó envío${e.num_pedido ? ` · pedido ${e.num_pedido}` : ""}`, despues, req.usuario?.id ?? null, e.proveedor]);
        entrada = true;
      }
      await sincronizarMarca(client, e.refaccion_id);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally { client.release(); }
    res.json({ ok: true, entrada });
  }));

  // Cancelar un envío (no llegó / se capturó por error)
  app.delete("/seguimiento/:id", auth, editorOAdmin, manejar(async (req, res) => {
    const r = await pool.query(
      "UPDATE envios_seguimiento SET estado = 'cancelado', fecha_recibido = now(), recibido_por = $2 WHERE id = $1 AND estado = 'en_camino' RETURNING refaccion_id",
      [Number(req.params.id), req.usuario?.id ?? null]);
    if (!r.rows.length) { res.status(404).json({ error: "El envío no existe o ya estaba cerrado" }); return; }
    await sincronizarMarca(pool, r.rows[0].refaccion_id);
    res.json({ ok: true });
  }));
}
