/**
 * Ingesta periódica de alarmas desde Samsara (trigger cada CONFIG.SAMSARA.INTERVALO_MIN).
 *  1) Eventos de seguridad (IA/cámaras): GET /safety-events/stream  (cursor persistente)
 *  2) Alertas configuradas (pánico, paradas, desvíos…): GET /alerts/incidents/stream
 *     -> las que el Admin marca "Vigilar" en Configuración → Samsara → Alertas y cámaras (tabla alertas_samsara),
 *        más los ids de la propiedad SAMSARA_ALERT_CONFIG_IDS si existe.
 * Deduplica por `externo_id`, asigna la estación según la unidad (hoja `unidades`) y agrupa las
 * alertas repetidas de la misma unidad mientras la alarma siga abierta (repeticiones).
 */
const IngestaSamsaraService = {
  MAX_PAGINAS: 10,
  MAX_IDS_POR_CONSULTA: 50,   // límite de Samsara en configurationIds
  /** UrlFetchApp rechaza URLs de más de ~2 KB: cada id ocupa ~55 caracteres en la URL. */
  MAX_CARACTERES_IDS: 1500,
  BANDEJAS_: ['monitoreo', 'seguridad_vial'],
  /** Sufijo del externo_id para la copia de Seguridad Vial (la de Monitoreo conserva el id original). */
  sufijo_: function (bandeja) { return bandeja === 'seguridad_vial' ? ':sv' : ''; },

  /** limiteMs: hora tope para leer (si va atrasado, lo que falte se lee en el siguiente ciclo). */
  /** opciones.recuperarDesde (ms): solo lee completo de esa hora a ahora, sin cursor (botón "Recuperar desde…"). */
  ejecutar: function (idsExtra, limiteMs, opciones) {
    opciones = opciones || {};
    const recuperar = opciones.recuperarDesde || 0;
    this.viejosPend_ = {};
    const tope = limiteMs || Date.now() + CONFIG.SAMSARA.TIEMPO_MAX_CICLO_SEG * 1000;
    const col = this.recolector_();
    const agregar = col.agregar, guardar = col.guardar, tagIds = col.tagIds, todaLaFlota = col.todaLaFlota;

    // Eventos de cámara: solo los que tienen al menos una etiqueta vigilada (las etiquetas nuevas se agregan solas)
    this.cursorPendiente_ = null;
    const eventos = recuperar ? [] : this.leerEventosSeguridad_(todaLaFlota ? [] : tagIds, tope);
    const etiquetasVistas = {};
    eventos.forEach((ev) => (ev.behaviorLabels || []).forEach((b) => { if (b && b.label) etiquetasVistas[b.label] = true; }));
    let reglas = AlertasSamsaraService.reglasSeguridad();
    const faltan = Object.keys(etiquetasVistas).filter((l) => !reglas[l]);
    if (faltan.length || !Object.keys(reglas).length) {
      AlertasSamsaraService.asegurarEtiquetas(faltan.concat(AlertasSamsaraService.ETIQUETAS_SEGURIDAD.map((e) => e[0])));
      reglas = AlertasSamsaraService.reglasSeguridad();
    }
    // Un mismo evento puede llegar a las dos áreas (alarmas separadas: cada una lo atiende a su manera)
    const ignorados = { eventos: 0, incidentes: 0 };
    this.cerrarViejosQueEntraron_(eventos);
    eventos.filter((ev) => { if (this.esEventoAntiguo_(ev)) { ignorados.eventos++; return false; } return true; })
      .forEach((ev) => this.BANDEJAS_.forEach((b) => agregar(this.mapearEventoSeguridad(ev, reglas, b))));

    // Guarda lo de cámara y confirma su cursor antes de leer las alertas (cada parte avanza por su cuenta)
    guardar();
    this.confirmarCursorSeguridad_();

    // Alertas configuradas: si aún no se conocen, se descubren de Samsara la primera vez
    if (!DB.table('alertas_samsara').all().length) {
      try { AlertasSamsaraService.sincronizar(); } catch (e) { console.error(e); }
    }
    const vigiladas = AlertasSamsaraService.vigiladas();
    const ids = Object.keys(vigiladas);
    (idsExtra || []).forEach((id) => { if (ids.indexOf(String(id)) === -1) ids.push(String(id)); });
    let errorAlertas = null;
    const agregarIncidente = (inc) => this.agregarIncidente_(inc, vigiladas, col);
    if (ids.length && !recuperar) {
      // Por tramos de tiempo: desde la última lectura, de VENTANA_ALERTAS_MIN en VENTANA_ALERTAS_MIN, hasta ahora o hasta
      // el tope del ciclo. Cada tramo se guarda y solo entonces avanza el punto de lectura: si algo falla, se repite ese tramo.
      const ahora = Date.now();
      const ultimo = new Date(Parametros.get('samsara_alertas_ultimo') || '').getTime();
      let desde = isNaN(ultimo) ? ahora - CONFIG.SAMSARA.VENTANA_INICIAL_MIN * 60000 : ultimo;
      // Atrasado de más: saltar a lo reciente (las alarmas de ahora primero; lo de antes ya no se atiende)
      const maxAtraso = CONFIG.SAMSARA.MAX_ATRASO_LECTURA_MIN * 60000;
      if (ahora - desde > maxAtraso && !this.recuperando_()) {
        const omitidos = Math.round((ahora - maxAtraso - desde) / 60000);
        desde = ahora - maxAtraso;
        this.registrarSalto_('alertas configuradas', omitidos);
      }
      const paso = CONFIG.SAMSARA.VENTANA_ALERTAS_MIN * 60000;
      try {
        while (desde < ahora && Date.now() < tope) {
          const hasta = Math.min(desde + paso, ahora);
          this.leerIncidentes_(ids, new Date(desde - 2 * 60000), new Date(hasta))   // 2 min de traslape (sin duplicar)
            .filter((inc) => { if (this.esIncidenteAntiguo_(inc)) { ignorados.incidentes++; return false; } return true; })
            .sort((x, y) => new Date(x.happenedAtTime) - new Date(y.happenedAtTime))
            .forEach(agregarIncidente);
          guardar();
          Parametros.set('samsara_alertas_ultimo', new Date(hasta).toISOString());
          desde = hasta;
        }
      } catch (e) { errorAlertas = e; }   // lo ya guardado se queda; el tramo que falló se repite en el siguiente ciclo
      Parametros.set('samsara_alertas_atraso_min', String(Math.max(0, Math.round((Date.now() - desde) / 60000))));
    }
    guardar();

    // 3) Revisión de huecos (red de seguridad): cada REVISION_HUECOS_CADA_MIN se vuelve a leer la última
    //    REVISION_HUECOS_VENTANA_MIN completa, SIN cursor, y entra lo que falte. Así, falle lo que falle en la lectura normal
    //    (cursor, tiempo, cuota, un cambio de código), ninguna alarma reciente se queda fuera. Lo que ya existe no se duplica.
    const ultRev = new Date(Parametros.get('samsara_revision_ultima') || '').getTime();
    if (recuperar || isNaN(ultRev) || Date.now() - ultRev >= CONFIG.SAMSARA.REVISION_HUECOS_CADA_MIN * 60000 - 5000) {
      const antes = col.total();
      const finRev = new Date();
      const iniRev = new Date(recuperar || finRev.getTime() - CONFIG.SAMSARA.REVISION_HUECOS_VENTANA_MIN * 60000);
      const topeRev = Date.now() + (recuperar ? 240000 : 60000);   // recuperar: máx. 4 min (Apps Script corta a los 6)
      let errRev = '', completo = true, alertasHasta = finRev.getTime();
      try {
        let after = '';
        for (let i = 0; i < (recuperar ? 60 : this.MAX_PAGINAS); i++) {
          if (Date.now() > topeRev) { completo = false; break; }
          const r = SamsaraClient.safetyEventsStream({ startTime: iniRev.toISOString(), after: after, includeAsset: true, includeDriver: true,
            tagIds: todaLaFlota ? '' : tagIds.slice().sort().join(',') });
          this.cerrarViejosQueEntraron_(r.data || []);
          (r.data || []).filter((ev) => !this.esEventoAntiguo_(ev))
            .forEach((ev) => this.BANDEJAS_.forEach((b) => agregar(this.mapearEventoSeguridad(ev, reglas, b))));
          guardar();
          const p = r.pagination || {};
          if (!p.hasNextPage || !p.endCursor) break;
          after = p.endCursor;
        }
      } catch (e) { errRev = 'cámaras: ' + e.message; }
      if (ids.length) {
        // Alertas por tramos de 1 h, para poder parar a tiempo y guardar lo avanzado
        let d = iniRev.getTime();
        try {
          while (d < finRev.getTime()) {
            if (Date.now() > topeRev) { completo = false; break; }
            const h = Math.min(d + 3600000, finRev.getTime());
            this.leerIncidentes_(ids, new Date(d), new Date(h)).filter((inc) => !this.esIncidenteAntiguo_(inc))
              .sort((x, y) => new Date(x.happenedAtTime) - new Date(y.happenedAtTime)).forEach(agregarIncidente);
            guardar();
            d = h;
          }
        } catch (e) { errRev = (errRev ? errRev + ' · ' : '') + 'alertas: ' + e.message; }
        alertasHasta = d;
      }
      this.ultimaRecuperacion_ = { completo: completo && !errRev, alertas_hasta: new Date(alertasHasta).toISOString(), error: errRev };
      const recuperadas = col.total() - antes;
      Parametros.set('samsara_revision_ultima', finRev.toISOString());
      Parametros.set('samsara_revision', JSON.stringify({ en: finRev.toISOString(), recuperadas: recuperadas, error: errRev,
        ultima_con_huecos: recuperadas ? finRev.toISOString() : (JSON.parse(Parametros.get('samsara_revision') || '{}').ultima_con_huecos || '') }));
      if (recuperadas) {
        const nota = 'Revisión de huecos: entraron ' + recuperadas + ' alarma(s) de la última hora que la lectura normal no había traído.';
        try { bitacora_('', '', 'sistema', 'samsara_hueco', nota); } catch (e) { console.warn(e); }
        console.warn(nota);
      }
    }
    try { this.cerrarViejosPendientes_(); } catch (e) { console.warn('Cerrar eventos viejos: ' + e.message); }
    if (ignorados.eventos || ignorados.incidentes) {
      Parametros.set('samsara_ignorados', JSON.stringify({ en: new Date().toISOString(), eventos: ignorados.eventos, incidentes: ignorados.incidentes }));
    }
    if (errorAlertas) throw new Error('Alertas configuradas: ' + errorAlertas.message);
    return col.total();
  },

  /** externo_id comparable: la misma hora escrita de otra forma (…25Z o …25.000Z) es el mismo incidente. */
  idComparable_: function (externoId) {
    return String(externoId || '').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)/, (f) => {
      const n = new Date(f).getTime();
      return isNaN(n) ? f : String(n);
    });
  },

  /**
   * Junta alarmas nuevas sin duplicar y las guarda. Lo usan la lectura de Samsara y los webhooks, para que las dos
   * apliquen exactamente las mismas reglas. Usarlo solo con el candado del ciclo tomado.
   *   agregar(alarma) -> 'nueva' | 'repetida' (se agrupó) | 'existe' | 'fuera' (unidad sin estación) | 'ninguno'
   *   guardar()       -> escribe lo acumulado;  total() -> alarmas guardadas
   */
  recolector_: function () {
    const unidades = DB.table('unidades').all();
    // Estación por etiqueta de Samsara (para remolques u otros activos que no están en el catálogo de unidades)
    const estPorTag = {};
    DB.table('estaciones').where((e) => e.activa !== false && e.samsara_tag_id).forEach((e) => { estPorTag[String(e.samsara_tag_id)] = e.id; });
    const alarmas = DB.table('alarmas').where((a) => String(a.origen || '').indexOf('samsara') === 0);
    const existentes = {};
    alarmas.forEach((a) => { existentes[this.idComparable_(a.externo_id)] = true; });
    // Alarmas de alerta aún abiertas, por alerta + unidad (para agrupar repeticiones). De las cerradas se guarda el periodo
    // que cubrieron: las repeticiones agrupadas no tienen registro propio y, al volver a leerlas, no deben crear otra alarma.
    const abiertas = {}, cubiertos = {};
    const ms = (v) => new Date(v).getTime();
    alarmas.forEach((a) => {
      if (a.origen !== 'samsara_alerta') return;
      const k = this.claveGrupo_(a);
      if (a.estatus === 'nueva' || a.estatus === 'en_atencion') abiertas[k] = a;
      else (cubiertos[k] = cubiertos[k] || []).push([ms(a.recibida_en), ms(a.ultima_en || a.recibida_en)]);
    });

    // Monitoreo: solo vehículos con etiqueta de estación (si ya se sincronizaron estaciones desde Samsara).
    // Seguridad Vial revisa TODA la flota: si algo le llega, los eventos de cámara se leen sin filtro de etiquetas.
    const tagIds = CONFIG.SAMSARA.SOLO_UNIDADES_MONITOREO ? CatalogoSamsaraService.tagIdsActivos() : [];
    const filtrar = tagIds.length > 0;
    const todaLaFlota = AlertasSamsaraService.hayDestino('seguridad_vial');

    const nuevas = [];
    const repetidas = {};
    let total = 0;
    const agregar = (alarma) => {
      if (!alarma) return 'ninguno';
      const idc = this.idComparable_(alarma.externo_id);
      if (existentes[idc]) return 'existe';
      existentes[idc] = true;
      const a = this.asignarEstacion_(alarma, unidades);
      const tags = a.tags_samsara_ || [];
      const deLaUnidad = a.estaciones_unidad_ || [];
      delete a.tags_samsara_;
      delete a.estaciones_unidad_;
      if (!a.estacion_id) {
        const t = tags.map((x) => estPorTag[String(x.id)]).filter(Boolean)[0];
        if (t) a.estacion_id = t;
      }
      // Alerta con estaciones: la ven esas estaciones aunque la unidad sea de otra (o no tenga etiqueta de Monitoreo)
      const est = estacionesDe_(a);
      if (est.length) a.estacion_id = est.length === 1 ? est[0] : '';
      // Según la unidad, y la unidad está en varias estaciones: la ven todas y se queda con quien la tome
      else if (deLaUnidad.length > 1 && a.bandeja !== 'seguridad_vial') { a.estaciones = deLaUnidad.join(';'); a.estacion_id = ''; }
      else if (filtrar && !a.estacion_id && a.bandeja !== 'seguridad_vial') return 'fuera';   // vehículo fuera de Monitoreo
      if (a.origen === 'samsara_alerta') {
        const k = this.claveGrupo_(a);
        const t = ms(a.recibida_en);
        if ((cubiertos[k] || []).some((p) => t >= p[0] && t <= p[1])) return 'existe';
        const previa = abiertas[k];
        if (previa) {
          // Solo cuenta lo posterior a la última repetición: el mismo aviso puede llegar por webhook, por la lectura normal
          // y por la revisión de huecos, y debe contar una sola vez.
          if (!previa.id) {   // la primera también llegó en este mismo tramo (aún sin guardar)
            if (t > ms(previa.ultima_en)) { previa.repeticiones = (Number(previa.repeticiones) || 1) + 1; previa.ultima_en = a.recibida_en; }
            return 'repetida';
          }
          const r = repetidas[previa.id] || { repeticiones: Number(previa.repeticiones) || 1, ultima_en: previa.ultima_en || previa.recibida_en };
          if (t > ms(r.ultima_en)) {
            r.repeticiones++;
            r.ultima_en = a.recibida_en;
            repetidas[previa.id] = r;
            previa.repeticiones = r.repeticiones; previa.ultima_en = r.ultima_en;   // para los tramos siguientes de esta misma lectura
          }
          return 'repetida';
        }
        abiertas[k] = a;
      }
      nuevas.push(a);
      return 'nueva';
    };

    const guardar = () => {
      if (nuevas.length) {
        const guardadas = DB.table('alarmas').insertMany(nuevas);
        nuevas.forEach((a, i) => { a.id = guardadas[i].id; });   // para agrupar repeticiones en tramos siguientes
        total += nuevas.length;
        nuevas.length = 0;
      }
      if (Object.keys(repetidas).length) {
        DB.table('alarmas').updateMany(repetidas);
        Object.keys(repetidas).forEach((k) => { delete repetidas[k]; });
      }
    };
    return { agregar: agregar, guardar: guardar, total: () => total, tagIds: tagIds, todaLaFlota: todaLaFlota };
  },

  /** Agrega el incidente a cada área que lo recibe. `vigiladas` = { configurationId: fila de alertas_samsara }. */
  agregarIncidente_: function (inc, vigiladas, col) {
    const cfg = vigiladas[String(inc.configurationId)];
    const bandejas = cfg ? AlertasSamsaraService.bandejasDe(AlertasSamsaraService.destinoDe(cfg)) : ['monitoreo'];
    const rs = bandejas.map((b) => {
      const al = this.mapearIncidente(inc, cfg, b);
      if (al && b === 'monitoreo' && cfg) al.estaciones = AlertasSamsaraService.estacionesDe(cfg).join(';');
      return col.agregar(al);
    });
    return ['nueva', 'repetida', 'existe', 'fuera'].filter((r) => rs.indexOf(r) !== -1)[0] || 'ninguno';
  },

  /** Guarda el cursor de eventos de seguridad solo después de insertar (si algo falla, se vuelven a leer). */
  confirmarCursorSeguridad_: function () {
    const c = this.cursorPendiente_;
    this.cursorPendiente_ = null;
    if (!c) return;
    Object.keys(c).forEach((k) => Parametros.set(k, c[k]));
  },

  /** Divide los ids en lotes que caben en la URL (y en el máximo de Samsara). */
  lotes_: function (ids) {
    const out = [];
    let lote = [], largo = 0;
    ids.forEach((id) => {
      const n = encodeURIComponent(String(id)).length + 18;   // "&configurationIds=" + id
      if (lote.length && (lote.length >= this.MAX_IDS_POR_CONSULTA || largo + n > this.MAX_CARACTERES_IDS)) { out.push(lote); lote = []; largo = 0; }
      lote.push(id); largo += n;
    });
    if (lote.length) out.push(lote);
    return out;
  },

  /** Misma alerta configurada + misma unidad. */
  claveGrupo_: function (a) {
    const cfg = String(a.externo_id || '').split(':')[1] || '';
    return cfg + '|' + bandejaDe_(a) + '|' + (a.samsara_asset_id || CatalogoService.clave(a.unidad_id));
  },

  /**
   * Diagnóstico (solo lectura): los eventos de cámara de las últimas `horas` en Samsara (toda la flota) y qué hizo
   * la app con cada uno, por área: alarma creada (dónde) o por qué no entró. No mueve el cursor ni crea alarmas.
   */
  diagnosticoEventos: function (horas) {
    horas = Math.min(48, Math.max(1, Number(horas) || 6));
    const unidades = DB.table('unidades').all();
    const nombreEst = {};
    DB.table('estaciones').all().forEach((e) => { nombreEst[e.id] = e.nombre; });
    const reglas = AlertasSamsaraService.reglasSeguridad();
    const tagIds = CONFIG.SAMSARA.SOLO_UNIDADES_MONITOREO ? CatalogoSamsaraService.tagIdsActivos() : [];
    const todaLaFlota = AlertasSamsaraService.hayDestino('seguridad_vial');
    const alarmas = {};
    DB.table('alarmas').where((a) => a.origen === 'samsara_seguridad').forEach((a) => { alarmas[a.externo_id] = a; });
    const inicio = new Date(Date.now() - horas * 3600000).toISOString();
    const eventos = [];
    let after = '', paginas = 0, error = '';
    try {
      for (let i = 0; i < 20; i++) {
        const r = SamsaraClient.safetyEventsStream({ startTime: inicio, after: after, includeAsset: true, includeDriver: true });
        paginas++;
        (r.data || []).forEach((e) => eventos.push(e));
        const p = r.pagination || {};
        if (!p.hasNextPage || !p.endCursor) break;
        after = p.endCursor;
      }
    } catch (e) { error = e.message; }
    const resumen = {};
    const cuenta = (k) => { resumen[k] = (resumen[k] || 0) + 1; };
    const area = { monitoreo: 'Monitoreo', seguridad_vial: 'Seguridad Vial' };
    const detalle = eventos.sort((a, b) => new Date(b.createdAtTime) - new Date(a.createdAtTime)).map((ev) => {
      const etiquetas = (ev.behaviorLabels || []).map((x) => x.label).filter(Boolean);
      const sinConfigurar = etiquetas.filter((l) => !reglas[l]);
      const antiguo = this.esEventoAntiguo_(ev);
      const resultado = this.BANDEJAS_.map((b) => {
        const al = alarmas['se:' + ev.id + this.sufijo_(b)];
        if (antiguo && !al) { cuenta('antiguo'); return b === 'monitoreo' ? 'Se ignora: evento del ' + this.fechaEvento_(ev).toISOString().slice(0, 10) + ' que Samsara volvió a entregar porque se modificó (no es nuevo)' : ''; }
        if (al) {
          cuenta('creada_' + b);
          const donde = b === 'seguridad_vial' ? 'Seguridad Vial' : (nombreEst[al.estacion_id] || estacionesDe_(al).map((id) => nombreEst[id]).join(' / ') || 'sin estación (la ven todas)');
          return area[b] + ': alarma ' + al.estatus + ' → ' + donde;
        }
        const m = this.mapearEventoSeguridad(ev, reglas, b);
        if (!m) {
          if (!etiquetas.length && b === 'seguridad_vial') return '';
          const destinos = etiquetas.map((l) => l + '=' + (reglas[l] ? AlertasSamsaraService.destinoDe(reglas[l]) : 'sin configurar')).join(', ');
          cuenta('sin_destino_' + b);
          return area[b] + ': no le llega (' + (destinos || 'sin etiquetas') + ')';
        }
        const a = this.asignarEstacion_(Object.assign({}, m), unidades);
        if (b === 'monitoreo' && tagIds.length && !a.estacion_id && !estacionesDe_(a).length && !(a.estaciones_unidad_ || []).length) {
          cuenta('sin_estacion');
          return area[b] + ': no entra: la unidad ' + (m.unidad_id || '?') + ' no tiene etiqueta de estación de Monitoreo';
        }
        cuenta('no_leido_' + b);
        return area[b] + ': debía entrar' + (a.estacion_id ? ' (' + (nombreEst[a.estacion_id] || '') + ')' : '') + ' pero NO hay alarma (no se ha leído o se perdió)';
      }).filter(Boolean);
      return { cuando: ev.createdAtTime, unidad: (ev.asset && (ev.asset.name || ev.asset.id)) || '', etiquetas: etiquetas, sin_configurar: sinConfigurar, resultado: resultado };
    });
    return {
      horas: horas, total: eventos.length, paginas: paginas, error: error, resumen: resumen, eventos: detalle.slice(0, 300),
      lectura: {
        alcance: todaLaFlota ? 'toda la flota (algo le llega a Seguridad Vial)' : 'solo unidades con etiqueta de estación (' + tagIds.length + ' etiquetas)',
        inicio_ventana: Parametros.get('samsara_safety_inicio') || '', con_cursor: !!Parametros.get('samsara_safety_cursor'),
        ultima_ingesta: Parametros.get('samsara_ultima_sync') || '', ultimo_error: Parametros.get('samsara_ultimo_error') || '',
        migraciones: Migraciones.LISTA.slice(-3).map((m) => m.id + ': ' + (Parametros.get('migracion.' + m.id) || 'PENDIENTE')),
        leido_hasta: Parametros.get('samsara_camaras_leidas_hasta') || '', reinicio_pendiente: Parametros.get('samsara_safety_reinicio') || '',
        recuperando_hasta: this.recuperando_() ? Parametros.get('samsara_recuperar_hasta') : '',
        revision: (function () { try { return JSON.parse(Parametros.get('samsara_revision') || 'null'); } catch (e) { return null; } })(),
        ultimo_salto: (function () { try { return JSON.parse(Parametros.get('samsara_ultimo_salto') || 'null'); } catch (e) { return null; } })(),
      },
    };
  },

  /** Fecha del evento (detección o creación en Samsara). */
  fechaEvento_: function (ev) {
    // La más antigua que sea válida: startMs puede venir como número, como texto o con otro formato.
    let mejor = null;
    [ev.startMs, ev.createdAtTime, ev.time].forEach((v) => {
      if (v === undefined || v === null || v === '') return;
      const n = typeof v === 'number' || /^[0-9]+$/.test(String(v)) ? Number(v) : NaN;
      const f = new Date(isNaN(n) ? v : (n < 1e12 ? n * 1000 : n));   // segundos o milisegundos
      if (!isNaN(f.getTime()) && f.getTime() > 946684800000 && (!mejor || f < mejor)) mejor = f;   // posterior al año 2000
    });
    return mejor;
  },
  /** Incidente de alerta que ocurrió hace más de MAX_ANTIGUEDAD_EVENTO_H (Samsara lo volvió a entregar al resolverse o modificarse). */
  /** Antes de esta hora, un evento o incidente es viejo. Durante una recuperación (hasta 4 días) se usa la fecha de recuperación. */
  limiteAntiguedad_: function () {
    return Date.now() - CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H * 3600000;
  },
  /** true mientras dura una recuperación pedida con "Volver a leer desde…" (no se salta lo atrasado). */
  recuperando_: function () {
    const h = new Date(Parametros.get('samsara_recuperar_hasta') || '').getTime();
    return !isNaN(h) && Date.now() < h;
  },
  /**
   * "Volver a leer desde…" (Configuración → Estado de sincronización): relee eventos de cámara y alertas desde `desde`
   * sin duplicar lo que ya existe. No puede ir más atrás que el límite de antigüedad (lo más viejo no entra igual).
   * Durante la siguiente hora no se salta lo atrasado, para que la recuperación termine.
   */
  releerDesde: function (desde, usuario, ids) {
    const d = new Date(desde);
    if (isNaN(d.getTime())) throw new Error('Fecha y hora inválidas.');
    if (d.getTime() > Date.now()) throw new Error('La hora no puede ser futura.');
    if (d.getTime() < this.limiteAntiguedad_()) throw new Error('Solo se puede recuperar hasta ' + CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H + ' h atrás (Parámetros: "Ignorar alarmas con más de").');
    // Lectura completa del periodo, sin cursor (igual que el diagnóstico): no depende del punto de lectura normal.
    this.ultimaRecuperacion_ = null;
    const r = this.ejecutar(ids || [], null, { recuperarDesde: d.getTime() });
    const u = this.ultimaRecuperacion_ || { completo: true };
    bitacora_('', '', usuario.login, 'samsara_releer', 'Recuperar desde ' + d.toISOString() + ': entraron ' + r + ' alarma(s)' + (u.completo ? '' : ' (incompleta: ' + (u.error || 'faltó tiempo') + ')'));
    return { desde: d.toISOString(), nuevas: r, completo: u.completo, error: u.error || '' };
  },
  /** Eventos viejos (Samsara los vuelve a entregar al modificarse): si alguno entró como alarma y sigue "nueva", se cierra. */
  cerrarViejosQueEntraron_: function (eventos) {
    const viejos = this.viejosPend_ = this.viejosPend_ || {};
    (eventos || []).forEach((ev) => { if (this.esEventoAntiguo_(ev)) this.BANDEJAS_.forEach((b) => { viejos['se:' + ev.id + this.sufijo_(b)] = true; }); });
  },
  /** Cierra de una vez (una sola lectura de la hoja) las alarmas de los eventos viejos juntados en el ciclo. */
  cerrarViejosPendientes_: function () {
    const viejos = this.viejosPend_ || {};
    this.viejosPend_ = {};
    if (!Object.keys(viejos).length) return 0;
    const repo = DB.table('alarmas');
    const cambios = {};
    const ahora = new Date();
    repo.where((a) => a.origen === 'samsara_seguridad' && a.estatus === 'nueva' && !a.atencion_desde && viejos[a.externo_id]).forEach((a) => {
      cambios[a.id] = { estatus: 'descartada', resultado: 'Evento antiguo (limpieza)', cerrada_en: ahora,
        notas: [a.notas, 'Cerrada sola: el evento es de hace más de ' + CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H + ' h (Samsara lo volvió a entregar).'].filter(Boolean).join(String.fromCharCode(10)) };
    });
    const n = Object.keys(cambios).length;
    if (n) repo.updateMany(cambios);
    return n;
  },
  /** Cierra las alarmas de Samsara que nadie tomó (las devueltas por un cambio de turno no se cierran) y ya pasan del límite de antigüedad (solo se atienden las actuales). */
  cerrarAntiguas: function () {
    const limite = this.limiteAntiguedad_();
    const ahora = new Date();
    const repo = DB.table('alarmas');
    const cambios = {};
    repo.where((a) => String(a.origen || '').indexOf('samsara') === 0 && a.estatus === 'nueva' && !a.atencion_desde && a.recibida_en &&
      new Date(a.ultima_en || a.recibida_en).getTime() < limite).forEach((a) => {
      cambios[a.id] = { estatus: 'descartada', resultado: 'Antigua sin atender (cierre automático)', cerrada_en: ahora,
        notas: [a.notas, 'Cerrada sola: pasó de ' + CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H + ' h sin que nadie la tomara.'].filter(Boolean).join(String.fromCharCode(10)) };
    });
    const n = Object.keys(cambios).length;
    if (n) repo.updateMany(cambios);
    return n;
  },
  /** Deja constancia de un salto por atraso (bitácora + Estado de sincronización). */
  registrarSalto_: function (que, minutos) {
    const nota = 'Lectura de ' + que + ' atrasada: se omitieron ' + minutos + ' min para leer primero lo reciente.';
    Parametros.set('samsara_ultimo_salto', JSON.stringify({ en: new Date().toISOString(), que: que, minutos: minutos }));
    try { bitacora_('', '', 'sistema', 'samsara_salto', nota); } catch (e) { console.warn(e); }
    console.warn(nota);
  },
  esIncidenteAntiguo_: function (inc) {
    const f = new Date(inc.happenedAtTime || 0);
    return !isNaN(f.getTime()) && f.getTime() > 0 && f.getTime() < this.limiteAntiguedad_();
  },
  /** Evento viejo que Samsara volvió a entregar porque alguien lo modificó (coaching, revisión): no es alarma nueva. */
  esEventoAntiguo_: function (ev) {
    const f = this.fechaEvento_(ev);
    return !!f && f.getTime() < this.limiteAntiguedad_();
  },

  leerEventosSeguridad_: function (tagIds, tope) {
    const ahora = new Date();
    // Se lee por fecha de ACTUALIZACIÓN (la de Samsara por omisión): un evento nuevo siempre aparece, aunque la cámara lo
    // suba tarde. Los eventos viejos que alguien modificó se descartan después por antigüedad (esEventoAntiguo_).
    // OJO: no leer por createdAtTime: filtra por hora de detección y, con cursor, pierde los eventos que llegan tarde.
    const filtroTags = (tagIds || []).slice().sort().join(',') + '|actualizacion';
    // Recuperación pedida por una migración: volver a leer desde una fecha.
    const reinicio = Parametros.get('samsara_safety_reinicio');
    if (reinicio) {
      Parametros.set('samsara_safety_tags', filtroTags);
      Parametros.set('samsara_safety_cursor', '');
      Parametros.set('samsara_safety_inicio', reinicio);
      Parametros.set('samsara_safety_reinicio', '');
    }
    // El cursor depende de los filtros: si cambian las estaciones, se reinicia la consulta.
    if (Parametros.get('samsara_safety_tags') !== filtroTags) {
      Parametros.set('samsara_safety_tags', filtroTags);
      Parametros.set('samsara_safety_cursor', '');
      Parametros.set('samsara_safety_inicio', Parametros.get('samsara_safety_inicio') ? new Date(ahora.getTime() - 15 * 60000).toISOString() : '');
    }
    let inicio = Parametros.get('samsara_safety_inicio');
    if (!inicio) {
      inicio = new Date(ahora.getTime() - CONFIG.SAMSARA.VENTANA_INICIAL_MIN * 60000).toISOString();
      Parametros.set('samsara_safety_inicio', inicio);
    }
    let cursor = Parametros.get('samsara_safety_cursor') || '';
    const eventos = [];
    const tags = (tagIds || []).slice().sort().join(',');
    let quedan = false, masReciente = 0, paginas = 0;
    for (let i = 0; i < this.MAX_PAGINAS && (!tope || Date.now() < tope); i++) {
      paginas++;
      const resp = SamsaraClient.safetyEventsStream({ startTime: inicio, after: cursor, includeAsset: true, includeDriver: true, tagIds: tags });
      (resp.data || []).forEach((e) => {
        eventos.push(e);
        const f = new Date(e.updatedAtTime || e.createdAtTime || 0).getTime();
        if (f > masReciente) masReciente = f;
      });
      const pag = resp.pagination || {};
      if (pag.endCursor) cursor = pag.endCursor;
      quedan = !!pag.hasNextPage;
      if (!quedan) break;
    }
    // Sin tiempo para leer ni una página: no se mueve nada (antes la ventana saltaba a "hace 5 min" y se perdían eventos).
    if (!paginas) { this.cursorPendiente_ = null; return eventos; }
    // Hasta dónde se leyó (para el Estado de sincronización): lo último leído o, si ya no quedan páginas, ahora.
    const leidoHasta = new Date(quedan ? (masReciente || ahora.getTime()) : ahora.getTime()).toISOString();
    // Atrasado de más (quedan páginas y lo último leído es viejo): saltar a lo reciente en el siguiente ciclo,
    // salvo durante una recuperación pedida desde Configuración.
    const maxAtraso = CONFIG.SAMSARA.MAX_ATRASO_LECTURA_MIN * 60000;
    if (quedan && masReciente && ahora.getTime() - masReciente > maxAtraso && !this.recuperando_()) {
      this.registrarSalto_('eventos de cámara', Math.round((ahora.getTime() - maxAtraso - masReciente) / 60000));
      this.cursorPendiente_ = { samsara_safety_cursor: '', samsara_safety_inicio: new Date(ahora.getTime() - maxAtraso).toISOString(), samsara_camaras_leidas_hasta: leidoHasta };
      return eventos;
    }
    // Se guarda al final de ejecutar(), ya insertadas las alarmas.
    this.cursorPendiente_ = cursor ? { samsara_safety_cursor: cursor, samsara_camaras_leidas_hasta: leidoHasta }
      // Samsara no dio cursor (no hubo eventos): la siguiente lectura empieza 5 min antes de ahora, con traslape.
      : { samsara_safety_inicio: new Date(ahora.getTime() - 5 * 60000).toISOString(), samsara_camaras_leidas_hasta: leidoHasta };
    return eventos;
  },

  /** Incidentes de las alertas `configIds` entre `inicio` y `ahora` (un tramo). */
  leerIncidentes_: function (configIds, inicio, ahora) {
    ahora = ahora || new Date();
    inicio = inicio || new Date(ahora.getTime() - CONFIG.SAMSARA.VENTANA_INICIAL_MIN * 60000);
    const incidentes = [];
    // Lee un lote completo (todas sus páginas). Si la URL no cabe (el cursor de las páginas siguientes es largo y se
    // suma a los ids), parte el lote en dos y lee cada mitad desde el principio. Los repetidos se descartan después.
    const leerLote = (lote) => {
      const deEste = [];
      try {
        let cursor = '';
        for (let i = 0; i < this.MAX_PAGINAS * 5; i++) {   // hasta 50 páginas por lote: no cortar en una recuperación
          const resp = SamsaraClient.alertIncidentsStream({
            configurationIds: lote, startTime: inicio.toISOString(), endTime: ahora.toISOString(), after: cursor,
          });
          (resp.data || []).forEach((x) => deEste.push(x));
          const pag = resp.pagination || {};
          if (!pag.hasNextPage || !pag.endCursor) break;
          cursor = pag.endCursor;
        }
      } catch (e) {
        if (!SamsaraClient.esUrlLarga(e) || lote.length < 2) throw e;
        const mitad = Math.ceil(lote.length / 2);
        return leerLote(lote.slice(0, mitad)).concat(leerLote(lote.slice(mitad)));
      }
      return deEste;
    };
    const vistos = {};
    this.lotes_(configIds).forEach((lote) => leerLote(lote).forEach((x) => {
      const k = [x.configurationId, x.happenedAtTime, JSON.stringify(x.conditions || '').slice(0, 200)].join('|');
      if (!vistos[k]) { vistos[k] = true; incidentes.push(x); }
    }));
    return incidentes;
  },

  /**
   * Evento de seguridad de Samsara -> alarma. `reglas` = { etiqueta: fila de alertas_samsara }.
   * `bandeja` = área para la que se arma la alarma (monitoreo | seguridad_vial): solo cuentan las etiquetas
   * que le llegan a esa área. Devuelve null si ninguna le llega. Sin `reglas` (diagnóstico) acepta todo.
   */
  mapearEventoSeguridad: function (ev, reglas, bandeja) {
    bandeja = bandeja || 'monitoreo';
    const etiquetas = (ev.behaviorLabels || []).map((b) => b.label).filter(Boolean);
    let vigiladas = null;
    if (reglas) {
      const llega = (r) => r && AlertasSamsaraService.bandejasDe(AlertasSamsaraService.destinoDe(r)).indexOf(bandeja) !== -1;
      vigiladas = (etiquetas.length ? etiquetas : ['']).map((l) => reglas[l]).filter(llega);
      if (!vigiladas.length && (etiquetas.length || bandeja !== 'monitoreo')) return null;   // sin etiquetas: solo Monitoreo
      vigiladas.sort((x, y) => ordenSeveridad_(x.severidad) - ordenSeveridad_(y.severidad));
    }
    const texto = etiquetas.join(' ');
    const regla = CONFIG.SAMSARA.MAPEO_ETIQUETAS.find((m) => m.re.test(texto));
    const principal = vigiladas && vigiladas[0];
    const tipo = principal && principal.tipo_id ? DB.table('tipos_incidencia').find(principal.tipo_id) : null;
    const asset = ev.asset || {};
    const driver = ev.driver || {};
    const loc = ev.location || {};
    const nombres = vigiladas && vigiladas.length ? vigiladas.map((r) => r.nombre).filter((n, k, arr) => arr.indexOf(n) === k).join(', ') : '';
    return {
      origen: 'samsara_seguridad', externo_id: 'se:' + ev.id + this.sufijo_(bandeja), bandeja: bandeja,
      unidad_id: asset.name || asset.id || '', samsara_asset_id: asset.id || '',
      operador: driver.name || '',
      categoria: tipo ? tipo.nombre : regla ? regla.categoria : 'Conducta del operador',
      tipo_evento: nombres || (regla && regla.tipo) || (etiquetas.length ? etiquetas.join(', ') : 'Evento de seguridad'),
      severidad: principal ? principal.severidad || 'media' : regla ? regla.severidad : CONFIG.SAMSARA.SEVERIDAD_SIN_MAPEO,
      tipo_id: principal ? principal.tipo_id || '' : '',
      alertas_ids: vigiladas ? vigiladas.map((r) => r.configuracion_id).join(';') : '',
      lat: loc.latitude || '', lng: loc.longitude || '',
      direccion: (loc.address && (loc.address.formattedAddress || loc.address.name)) || '',
      url_origen: ev.inboxEventUrl || ev.incidentReportUrl || '',
      recibida_en: this.fechaEvento_(ev) || new Date(),
      estatus: 'nueva',
    };
  },

  /**
   * Incidente de alerta configurada -> alarma. `config` es la fila de alertas_samsara (nombre, severidad,
   * tipo sugerido). La estructura de `conditions` varía por tipo de alerta, así que el vehículo, el operador
   * y la ubicación se buscan de forma defensiva.
   */
  mapearIncidente: function (inc, config, bandeja) {
    config = config || {};
    bandeja = bandeja || 'monitoreo';
    const vehiculo = buscarProfundo_(inc.conditions, ['vehicle', 'asset', 'trailer']) || {};
    const operador = buscarProfundo_(inc.conditions, ['driver']) || {};
    const ubic = buscarProfundo_(inc.conditions, ['location', 'gps']) || {};
    const condicion = (inc.conditions || []).map((c) => c.description || c.triggerId || '').filter(Boolean).join(' / ');
    const nombre = config.nombre || condicion || 'Alerta Samsara';
    const tipo = config.tipo_id ? DB.table('tipos_incidencia').find(config.tipo_id) : null;
    let categoria = tipo ? tipo.nombre : '';
    let severidad = config.severidad || '';
    if (!categoria || !severidad) {
      const texto = CatalogoService.clave(nombre + ' ' + condicion);
      let cat = 'Alerta Samsara', sev = 'alta';
      if (/PANIC/.test(texto)) { cat = 'Botón de pánico'; sev = 'critica'; }
      else if (/GPS|DESCONEX|DISCONNECT|UNPLUG|SIGNAL|SENAL|BATER/.test(texto)) cat = 'Falla GPS / Desconexión';
      else if (/DESVIO|ROUTE|GEOCERCA|GEOFENCE/.test(texto)) cat = 'Desvío de ruta';
      else if (/PARADA|STOP|IDLE/.test(texto)) { cat = 'Parada no autorizada'; sev = 'media'; }
      else if (/FAULT|FALLA|MOTOR|ENGINE|TEMPERAT/.test(texto)) cat = 'Falla mecánica';
      categoria = categoria || cat;
      severidad = severidad || sev;
    }
    const lat = ubic.latitude !== undefined ? ubic.latitude : ubic.lat;
    const lng = ubic.longitude !== undefined ? ubic.longitude : ubic.lng;
    const geo = ubic.reverseGeo && ubic.reverseGeo.formattedLocation;
    let cuando = new Date(inc.happenedAtTime || Date.now());
    if (isNaN(cuando.getTime())) cuando = new Date();   // nunca guardar una hora inválida
    return {
      tags_samsara_: Array.isArray(vehiculo.tags) ? vehiculo.tags : [],   // solo para elegir estación; no se guarda
      origen: 'samsara_alerta',
      externo_id: 'ai:' + inc.configurationId + ':' + inc.happenedAtTime + ':' + (vehiculo.id || '') + this.sufijo_(bandeja), bandeja: bandeja,
      unidad_id: vehiculo.name || vehiculo.id || '', samsara_asset_id: vehiculo.id || '',
      operador: operador.name || '', categoria: categoria,
      tipo_evento: nombre + (condicion && condicion !== nombre ? ' · ' + condicion : ''),
      severidad: severidad, tipo_id: config.tipo_id || '', alertas_ids: String(inc.configurationId || ''),
      lat: lat === undefined || lat === null ? '' : lat, lng: lng === undefined || lng === null ? '' : lng,
      direccion: (ubic.address && (ubic.address.formattedAddress || ubic.address.name)) || ubic.formattedAddress || geo || '',
      url_origen: inc.incidentUrl || '', recibida_en: cuando, estatus: 'nueva',
      repeticiones: 1, ultima_en: cuando,
    };
  },

  asignarEstacion_: function (alarma, unidades) {
    const u = buscarUnidad_(unidades, alarma.samsara_asset_id, alarma.unidad_id);
    if (u) {
      alarma.estacion_id = u.estacion_id || '';
      const todas = String(u.estaciones_ids || '').split(';').filter(Boolean);
      if (todas.length > 1) alarma.estaciones_unidad_ = todas;   // solo para decidir quién la ve; no se guarda
      alarma.unidad_id = u.economico || alarma.unidad_id;
      if (!alarma.operador) alarma.operador = u.operador || '';
    }
    return alarma;
  },
};

/** Busca recursivamente el primer objeto bajo alguna de las claves dadas. */
function buscarProfundo_(obj, claves, prof) {
  prof = prof || 0;
  if (!obj || typeof obj !== 'object' || prof > 6) return null;
  for (let i = 0; i < claves.length; i++) {
    if (obj[claves[i]] && typeof obj[claves[i]] === 'object' && !Array.isArray(obj[claves[i]])) return obj[claves[i]];
  }
  const vals = Array.isArray(obj) ? obj : Object.keys(obj).map((k) => obj[k]);
  for (let j = 0; j < vals.length; j++) {
    const r = buscarProfundo_(vals[j], claves, prof + 1);
    if (r) return r;
  }
  return null;
}
