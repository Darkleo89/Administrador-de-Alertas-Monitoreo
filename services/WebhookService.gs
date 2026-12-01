/**
 * Webhooks de Samsara, versiones 1.0 y 2.0 (https://developers.samsara.com/docs/webhooks).
 *  1) recibir(): guarda el aviso en `webhook_eventos` y termina (Samsara pide contestar rápido).
 *  2) procesar(): convierte los avisos en alarmas con las MISMAS reglas que la lectura normal. Se llama con el candado
 *     del ciclo tomado, para no encimarse con la lectura de Samsara y duplicar alarmas.
 *
 * 2.0 (AlertIncident): trae configurationId, el mismo id que usa la lectura: la alarma se crea directo del aviso.
 * 1.0 (Alert): no dice qué alerta fue, solo el tipo de condición. Se busca su incidente en Samsara (misma unidad y hora)
 *     para aplicar las reglas de esa alerta. Si Samsara no lo entrega en ESPERA_V1_MIN, se crea con los datos del aviso.
 * Ping: botón "Test" del panel de Samsara. Se registra y no crea alarma.
 */
const WebhookService = {
  /** Datos que no se usan y hacen crecer el aviso (pueden traer información personal). */
  OMITIR_: ['attributes', 'externalIds'],
  MARGEN_V1_MS: 60000,
  RESULTADOS: {
    nueva: 'Alarma creada', repetida: 'Se agrupó con una alarma abierta de la misma alerta y unidad', existe: 'La alarma ya existía: no se duplicó',
    fuera: 'No se creó: la unidad no tiene estación de Monitoreo', ninguno: 'No se creó: la alerta está configurada para nadie, desactivada o quitada',
    antigua: 'No se creó: ocurrió antes del límite de antigüedad',
  },

  // ---------- 1) Recepción ----------
  esObjeto_: function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); },

  /** 'v2' | 'v1' | '' (no es un aviso de Samsara). Se distingue por su estructura, no por lo que diga una configuración. */
  version: function (p) {
    if (!this.esObjeto_(p) || !p.eventType) return '';
    if (this.esObjeto_(p.data) || (p.eventTime && !p.event)) return 'v2';
    if (this.esObjeto_(p.event) || p.eventMs) return 'v1';
    return '';
  },

  podar_: function (v) {
    if (Array.isArray(v)) return v.map((x) => this.podar_(x));
    if (!this.esObjeto_(v)) return v;
    const o = {};
    Object.keys(v).forEach((k) => { if (this.OMITIR_.indexOf(k) === -1) o[k] = this.podar_(v[k]); });
    return o;
  },

  /** Guarda el aviso tal como llegó (sin los datos que no se usan). Devuelve su estado. No crea alarmas. */
  recibir: function (texto) {
    const ahora = new Date();
    texto = String(texto || '');
    let p = null;
    if (texto.length <= CONFIG.WEBHOOK.MAX_CARACTERES) { try { p = JSON.parse(texto); } catch (e) { p = null; } }
    const version = this.version(p);
    const fila = {
      origen: 'samsara', evento_id: '', version: version, tipo: '', cuerpo: '', estado: 'pendiente', intentos: 0,
      siguiente_en: ahora, resultado: '', recibido_en: ahora, procesado_en: '',
    };
    const cerrar = (estado, resultado) => { fila.estado = estado; fila.resultado = resultado; fila.procesado_en = ahora; };
    if (!version) {
      fila.tipo = 'desconocido'; fila.cuerpo = texto.slice(0, 1000);
      cerrar('error', texto.length > CONFIG.WEBHOOK.MAX_CARACTERES ? 'El aviso es demasiado grande' : 'No tiene el formato de un aviso de Samsara (1.0 o 2.0)');
    } else {
      fila.evento_id = String(p.eventId || '').slice(0, 120);
      fila.tipo = String(p.eventType).slice(0, 60);
      const cuerpo = JSON.stringify(this.podar_(p));
      fila.cuerpo = cuerpo.length <= CONFIG.WEBHOOK.MAX_CELDA ? cuerpo : cuerpo.slice(0, 1000);
      if (fila.tipo === 'Ping') cerrar('procesado', 'Prueba de conexión recibida');
      else if (fila.tipo !== (version === 'v2' ? 'AlertIncident' : 'Alert')) cerrar('ignorado', 'No es una alerta: este tipo de aviso no se usa');
      else if (cuerpo.length > CONFIG.WEBHOOK.MAX_CELDA) cerrar('error', 'El aviso es demasiado grande para guardarlo; la alarma puede entrar con la lectura normal');
    }
    if (!fila.evento_id) fila.evento_id = 'sin-id:' + newId_();
    DB.table('webhook_eventos').insert(fila);
    return fila.estado;
  },

  // ---------- 2) Procesamiento ----------
  asunto_: function (p) {
    if (p.data) return ((p.data.conditions || []).map((c) => c && c.description).filter(Boolean).join(' / ')) || 'Alerta';
    return (p.event && (p.event.summary || p.event.alertConditionDescription)) || 'Alerta';
  },

  /** Procesa lo pendiente. Devuelve { nuevas, siguiente }: alarmas creadas y cuándo hay que volver (ms, 0 = nada pendiente). */
  procesar: function () {
    const repo = DB.table('webhook_eventos');
    const ahora = Date.now();
    const ms = (v) => { const n = new Date(v).getTime(); return isNaN(n) ? 0 : n; };
    const filas = repo.all();
    const pendientes = filas.filter((f) => f.estado === 'pendiente');
    const turno = pendientes.filter((f) => ms(f.siguiente_en) <= ahora).sort((a, b) => ms(a.recibido_en) - ms(b.recibido_en)).slice(0, CONFIG.WEBHOOK.LOTE);
    const cambios = {};
    const cerrar = (f, estado, resultado) => { cambios[f.id] = { estado: estado, resultado: String(resultado).slice(0, 500), intentos: Number(f.intentos || 0) + 1, procesado_en: new Date() }; };
    const esperar = (f, seg, motivo) => { cambios[f.id] = { intentos: Number(f.intentos || 0) + 1, siguiente_en: new Date(ahora + seg * 1000), resultado: String(motivo).slice(0, 500) }; };
    const fallo = (f, e) => {
      if (Number(f.intentos || 0) + 1 >= CONFIG.WEBHOOK.MAX_INTENTOS) cerrar(f, 'error', 'No se pudo procesar: ' + e.message);
      else esperar(f, 60, 'Se reintentará: ' + e.message);
    };
    let nuevas = 0;

    if (turno.length) {
      // Samsara puede reenviar un aviso: solo cuenta el primero con ese eventId (los que terminaron en error no bloquean el reenvío)
      const primero = {};
      filas.filter((f) => f.estado !== 'error').sort((a, b) => ms(a.recibido_en) - ms(b.recibido_en))
        .forEach((f) => { const k = String(f.evento_id); if (!primero[k]) primero[k] = f.id; });
      const col = IngestaSamsaraService.recolector_();
      const v1 = [], v2 = [];
      turno.forEach((f) => {
        if (primero[String(f.evento_id)] !== f.id) { cerrar(f, 'ignorado', 'Aviso repetido: Samsara lo volvió a enviar'); return; }
        try { (f.version === 'v1' ? v1 : v2).push({ f: f, p: JSON.parse(f.cuerpo) }); } catch (e) { cerrar(f, 'error', 'El aviso guardado no se puede leer'); }
      });
      if (v2.length) this.procesarV2_(v2, col, cerrar, fallo);
      if (v1.length) this.procesarV1_(v1, col, cerrar, esperar, fallo);
      // Primero se guardan las alarmas y después se marcan los avisos: si algo falla, se repiten y no se duplica nada.
      col.guardar();
      nuevas = col.total();
      repo.updateMany(cambios);
    }

    const faltan = pendientes.filter((f) => !cambios[f.id] || !cambios[f.id].estado)
      .map((f) => ms(cambios[f.id] ? cambios[f.id].siguiente_en : f.siguiente_en));
    return { nuevas: nuevas, siguiente: faltan.length ? Math.max(ahora + 1000, Math.min.apply(null, faltan)) : 0 };
  },

  cerrarCon_: function (f, r, cerrar, nota) {
    cerrar(f, ['nueva', 'repetida', 'existe'].indexOf(r) !== -1 ? 'procesado' : 'ignorado', this.RESULTADOS[r] + (nota || ''));
  },

  /** Fecha válida y no futura (10 min de margen por diferencias de reloj); si no, null. */
  fecha_: function (v) {
    const d = new Date(v);
    return v && !isNaN(d.getTime()) && d.getTime() > 946684800000 && d.getTime() < Date.now() + 600000 ? d : null;
  },

  procesarV2_: function (todos, col, cerrar, fallo) {
    // Primero se valida: un aviso con datos inválidos no debe provocar consultas a Samsara
    const lista = todos.filter((x) => {
      const d = x.p.data || {};
      const bien = /^[A-Za-z0-9_-]{4,64}$/.test(String(d.configurationId || '')) && this.fecha_(d.happenedAtTime) && Array.isArray(d.conditions);
      if (!bien) cerrar(x.f, 'error', 'Al aviso 2.0 le faltan datos (alerta, fecha o condiciones)');
      return bien;
    });
    // Alerta recién creada en Samsara que la app aún no conoce: se actualiza la lista (como mucho cada 10 min)
    const conocidas = () => { const o = {}; DB.table('alertas_samsara').all().forEach((a) => { o[String(a.configuracion_id)] = true; }); return o; };
    let tabla = conocidas();
    if (lista.some((x) => !tabla[String(x.p.data.configurationId)])) {
      const ult = new Date(Parametros.get('webhook_alertas_sync') || '').getTime();
      if (isNaN(ult) || Date.now() - ult > 600000) {
        Parametros.set('webhook_alertas_sync', new Date().toISOString());
        try { AlertasSamsaraService.sincronizar(); tabla = conocidas(); } catch (e) { console.warn('Webhooks, lista de alertas: ' + e.message); }
      }
    }
    const vigiladas = AlertasSamsaraService.vigiladas();
    lista.forEach((x) => {
      try {
        const inc = x.p.data;
        const id = String(inc.configurationId);
        if (IngestaSamsaraService.esIncidenteAntiguo_(inc)) { this.cerrarCon_(x.f, 'antigua', cerrar); return; }
        if (tabla[id] && !vigiladas[id]) { this.cerrarCon_(x.f, 'ninguno', cerrar); return; }
        const r = IngestaSamsaraService.agregarIncidente_(inc, vigiladas, col);
        this.cerrarCon_(x.f, r, cerrar, tabla[id] ? '' : ' · La alerta no está en la lista: agrégala por enlace en Alertas y cámaras');
      } catch (e) { fallo(x.f, e); }
    });
  },

  /** Aviso 1.0 con la forma de un incidente, para crear la alarma cuando Samsara no entrega el original. */
  comoIncidente_: function (ev) {
    const d = {};
    if (this.esObjeto_(ev.device)) d.vehicle = { id: ev.device.id === undefined ? '' : String(ev.device.id), name: String(ev.device.name || '') };
    if (this.esObjeto_(ev.driver)) d.driver = { id: String(ev.driver.id || ''), name: String(ev.driver.name || '') };
    return {
      configurationId: 'w1-' + String(ev.alertConditionId).replace(/[^A-Za-z0-9_-]/g, ''), happenedAtTime: new Date(Number(ev.startMs)).toISOString(),
      incidentUrl: String(ev.alertEventUrl || ''), conditions: [{ description: String(ev.alertConditionDescription || ev.alertConditionId), details: { aviso: d } }],
    };
  },

  procesarV1_: function (lista, col, cerrar, esperar, fallo) {
    const validos = [];
    lista.forEach((x) => {
      const ev = x.p.event || {};
      const cuando = this.fecha_(Number(ev.startMs));
      if (!ev.alertConditionId || !cuando) { cerrar(x.f, 'error', 'Al aviso 1.0 le faltan datos (tipo de alerta o fecha)'); return; }
      if (IngestaSamsaraService.esIncidenteAntiguo_({ happenedAtTime: cuando })) { this.cerrarCon_(x.f, 'antigua', cerrar); return; }
      validos.push({ f: x.f, ev: ev, t: cuando.getTime(), unidad: this.esObjeto_(ev.device) ? String(ev.device.id || '') : '' });
    });
    if (!validos.length) return;
    validos.sort((a, b) => a.t - b.t);
    const tramo = validos.filter((x) => x.t - validos[0].t <= 3600000);   // máx. 1 h por consulta; lo demás sigue en la siguiente vuelta

    // Incidentes de TODAS las alertas (también las de "nadie"): así, una alerta que no se vigila tampoco entra por el aviso 1.0
    const vigiladas = AlertasSamsaraService.vigiladas();
    const ids = AlertasSamsaraService.idsConocidos();
    let incidentes = [], error = null;
    try {
      if (ids.length) {
        incidentes = IngestaSamsaraService.leerIncidentes_(ids, new Date(tramo[0].t - 2 * this.MARGEN_V1_MS),
          new Date(Math.min(Date.now(), tramo[tramo.length - 1].t + 2 * this.MARGEN_V1_MS)));
      }
    } catch (e) { error = e; }
    const deUnidad = (inc) => { const v = buscarProfundo_(inc.conditions, ['vehicle', 'asset', 'trailer']) || {}; return String(v.id || ''); };
    const camaras = tramo.some((x) => x.ev.alertConditionId === 'HarshEvent') ? DB.table('alarmas').where((a) => a.origen === 'samsara_seguridad') : [];

    tramo.forEach((x) => {
      try {
        const cerca = (t) => Math.abs(new Date(t).getTime() - x.t) <= this.MARGEN_V1_MS;
        let suyos = x.unidad ? incidentes.filter((i) => cerca(i.happenedAtTime) && deUnidad(i) === x.unidad) : [];
        // Dos alertas de la unidad en el mismo minuto: si alguna tiene la misma condición, es esa
        const K = (s) => CatalogoService.clave(s);
        const misma = suyos.filter((i) => (i.conditions || []).some((c) => c && K(c.description) === K(x.ev.alertConditionDescription)));
        if (misma.length) suyos = misma;
        if (suyos.length) {
          const orden = ['nueva', 'repetida', 'existe', 'fuera', 'ninguno'];
          const rs = suyos.map((i) => (vigiladas[String(i.configurationId)] ? IngestaSamsaraService.agregarIncidente_(i, vigiladas, col) : 'ninguno'));
          this.cerrarCon_(x.f, orden.filter((r) => rs.indexOf(r) !== -1)[0], cerrar);
          return;
        }
        // Los eventos bruscos también llegan como evento de cámara
        if (camaras.some((a) => String(a.samsara_asset_id) === x.unidad && cerca(a.recibida_en))) { this.cerrarCon_(x.f, 'existe', cerrar, ' (evento de cámara)'); return; }
        if (Date.now() - new Date(x.f.recibido_en).getTime() < CONFIG.WEBHOOK.ESPERA_V1_MIN * 60000) {
          esperar(x.f, 45, error ? 'Se reintentará: no se pudo consultar Samsara (' + error.message + ')' : 'Esperando los datos completos de Samsara');
          return;
        }
        const r = IngestaSamsaraService.agregarIncidente_(this.comoIncidente_(x.ev), {}, col);
        this.cerrarCon_(x.f, r, cerrar, ' · Solo con los datos del aviso 1.0 (' + (error ? 'no se pudo consultar Samsara' : 'Samsara no entregó el incidente') + ')');
      } catch (e) { fallo(x.f, e); }
    });
  },

  // ---------- Pantalla y limpieza ----------
  /** Últimos avisos para Configuración → Integraciones (sin el contenido). */
  recientes: function () {
    const ms = (v) => new Date(v).getTime() || 0;
    const filas = DB.table('webhook_eventos').all().sort((a, b) => ms(b.recibido_en) - ms(a.recibido_en));
    const ping = filas.filter((f) => f.tipo === 'Ping')[0];
    return {
      ultimo_ping: ping ? ping.recibido_en : '', pendientes: filas.filter((f) => f.estado === 'pendiente').length,
      errores: filas.filter((f) => f.estado === 'error').length, total: filas.length, dias: CONFIG.WEBHOOK.DIAS,
      avisos: filas.slice(0, 20).map((f) => {
        let asunto = '';
        try { asunto = f.tipo === 'Ping' ? 'Prueba' : this.asunto_(JSON.parse(f.cuerpo)); } catch (e) { asunto = ''; }
        return { id: f.id, recibido_en: f.recibido_en, version: f.version === 'v2' ? '2.0' : f.version === 'v1' ? '1.0' : '', tipo: f.tipo,
          asunto: String(asunto).slice(0, 160), estado: f.estado, resultado: f.resultado || '' };
      }),
    };
  },

  detalle: function (id) {
    const f = DB.table('webhook_eventos').find(id);
    if (!f) throw new Error('Ese aviso ya no está guardado.');
    let texto = String(f.cuerpo || '');
    try { texto = JSON.stringify(JSON.parse(texto), null, 2); } catch (e) { /* no es JSON: se muestra tal cual */ }
    return { tipo: f.tipo, recibido_en: f.recibido_en, cuerpo: texto };
  },

  /** Borra los avisos terminados con más de DIAS días y deja como mucho MAX_FILAS. Nunca borra los pendientes. */
  limpiar: function () {
    const repo = DB.table('webhook_eventos');
    const limite = Date.now() - CONFIG.WEBHOOK.DIAS * 864e5;
    const ms = (v) => new Date(v).getTime() || 0;
    const fin = repo.where((f) => f.estado !== 'pendiente').sort((a, b) => ms(b.recibido_en) - ms(a.recibido_en));
    const borrar = fin.filter((f, i) => i >= CONFIG.WEBHOOK.MAX_FILAS || ms(f.recibido_en) < limite).map((f) => f.id);
    return borrar.length ? repo.removeMany(borrar) : 0;
  },
};
