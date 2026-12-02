/**
 * Análisis de casos para Reportes → Analizar, el Tablero y Desempeño. Reglas en docs/tablero-y-analisis.md
 *
 * Un CASO es una alarma (con su ticket, si lo tiene). Así se cuentan también los descartes y lo que sigue abierto.
 * Cada usuario solo ve los casos de sus áreas y estaciones (puedeVer_). Periodo máximo: MAX_DIAS.
 * Todo se calcula aquí para que Analizar, el Tablero y el Excel den los mismos números.
 */
const AnaliticaService = {
  MAX_DIAS: 93,
  MAX_CASOS_DETALLE: 300,
  MAX_GRUPOS: 30,
  POR: {
    tipo: 'Tipo o conducta', clasificacion: 'Ocurrencia o incidencia', circuito: 'Circuito', estacion: 'Estación', monitorista: 'Monitorista',
    turno: 'Turno', cliente: 'Cliente', unidad: 'Unidad', conductor: 'Conductor', ruta: 'Ruta', zona: 'Zona de riesgo', resultado: 'Resultado',
    lugar_cercano: 'Zona cercana', municipio: 'Municipio', estado: 'Estado',
    dia: 'Día', semana: 'Semana', hora: 'Hora del día',
  },
  MEDIDAS: {
    casos: { t: 'Casos', u: '' }, tickets: { t: 'Tickets', u: '' }, descartadas: { t: 'Descartadas', u: '' }, escaladas: { t: 'Escaladas', u: '' },
    pct_atencion: { t: 'Atención a tiempo', u: '%', sla: true }, pct_tomar: { t: 'Tomadas en meta', u: '%' }, pct_nota: { t: 'Primera nota a tiempo', u: '%', sla: true },
    prom_tomar: { t: 'Promedio para tomar', u: 'min' }, prom_atencion: { t: 'Promedio de atención', u: 'min', sla: true }, prom_hasta_ticket: { t: 'Promedio hasta el ticket', u: 'min' },
  },
  RESULTADOS: { ticket: 'Ticket', descartada: 'Descartada', sin_atender: 'Sin atender', abierta: 'Abierta', otra: 'Otra' },
  ZONAS: { alta: 'Alto riesgo', segura: 'Zona segura', amenaza_inmediata: 'Amenaza inmediata' },
  FILTROS: ['estacion', 'turno', 'monitorista', 'tipo', 'clasificacion', 'circuito', 'cliente', 'resultado', 'escalada', 'solo_ticket', 'texto'],
  TIEMPO: { dia: true, semana: true, hora: true },
  CELDAS_KM: [1, 2, 5],
  MAX_PUNTOS: 2000,

  // ---------- Consulta ----------
  /** Áreas que puede analizar el usuario. */
  areas: function (usuario) { return bandejasDeUsuario_(usuario); },
  /**
   * Qué casos ve: 'equipo' (con el desempeño del equipo: todo lo de sus áreas y estaciones),
   * 'listas' (departamentos: solo los tickets que ya puede ver) o 'propio' (los demás: solo sus propios casos).
   */
  alcance: function (usuario) {
    if (puede_(usuario, 'desempeno')) return 'equipo';
    return PerfilService.alcance(usuario) === 'listas' || soloPorEtiquetas_(usuario) ? 'listas' : 'propio';
  },
  /** Medidas y agrupaciones que tienen sentido para su alcance. */
  medidaPermitida_: function (alcance, area, k) {
    const m = this.MEDIDAS[k];
    return !!m && !(area === 'seguridad_vial' && m.sla) && (alcance !== 'listas' || ['casos', 'tickets', 'escaladas'].indexOf(k) !== -1);
  },
  porPermitido_: function (alcance, k) { return !!this.POR[k] && !(alcance === 'listas' && k === 'resultado') && !(alcance === 'propio' && k === 'monitorista'); },
  /** Valida la consulta. c = { desde, hasta, area, por, medida, limite, ...FILTROS } */
  normalizar: function (usuario, c) {
    c = c || {};
    const desde = new Date(c.desde), hasta = new Date(c.hasta);
    if (isNaN(desde.getTime()) || isNaN(hasta.getTime()) || hasta < desde) throw new Error('Elige un periodo válido.');
    if (hasta - desde > this.MAX_DIAS * 864e5 + 60000) throw new Error('El periodo máximo es de ' + this.MAX_DIAS + ' días.');
    const areas = this.areas(usuario);
    if (!areas.length) throw new Error('Tu perfil no tiene un área para analizar.');
    const area = areas.indexOf(c.area) !== -1 ? c.area : areas[0];
    const alcance = this.alcance(usuario);
    const out = { desde: desde, hasta: hasta, area: area, por: this.porPermitido_(alcance, c.por) ? c.por : 'tipo', medida: this.MEDIDAS[c.medida] ? c.medida : 'casos',
      limite: Math.max(3, Math.min(this.MAX_GRUPOS, Number(c.limite) || 10)), celda_km: this.CELDAS_KM.indexOf(Number(c.celda_km)) !== -1 ? Number(c.celda_km) : 2 };
    if (area === 'seguridad_vial' && this.MEDIDAS[out.medida].sla) throw new Error('Seguridad Vial no lleva SLA. Elige otra medida.');
    if (!this.medidaPermitida_(alcance, area, out.medida)) throw new Error('Esa medida no está disponible para tu perfil. Elige otra.');
    this.FILTROS.forEach((k) => { const v = String(c[k] === undefined || c[k] === null ? '' : c[k]).trim(); if (v) out[k] = v.slice(0, 100); });
    return out;
  },

  // ---------- Casos ----------
  /** Lo que se lee una vez por petición. */
  contexto_: function () {
    const M = { usuarios: {}, estaciones: {}, circuitos: {}, tipos: {}, tickets: {} };
    DB.table('usuarios').all().forEach((u) => { M.usuarios[String(u.usuario).toLowerCase()] = u.nombre || u.usuario; });
    DB.table('estaciones').all().forEach((e) => { M.estaciones[e.id] = e.nombre; });
    DB.table('circuitos').all().forEach((x) => { M.circuitos[x.id] = x.nombre; });
    DB.table('tipos_incidencia').all().forEach((x) => { M.tipos[x.id] = x; });
    DB.table('tickets').all().forEach((t) => { if (t.alarma_id) M.tickets[t.alarma_id] = t; });
    return M;
  },
  /** Casos que el usuario puede ver, recibidos en [desde, hasta]. areas: las que se incluyen (por omisión, todas las suyas). */
  casos_: function (usuario, desde, hasta, areas, M) {
    M = M || this.contexto_();
    const d = new Date(desde).getTime(), h = new Date(hasta).getTime(), mias = areas || this.areas(usuario), ahora = Date.now();
    const meta = CONFIG.SLA.TICKET_META_MIN, alcance = this.alcance(usuario), login = String(usuario.login || '').toLowerCase();
    // Departamentos: solo los tickets que ya ven (nunca alarmas sin ticket). Los demás sin desempeño: solo lo suyo
    return DB.table('alarmas').where((a) => {
      const f = new Date(a.recibida_en).getTime();
      return f >= d && f <= h && mias.indexOf(bandejaDe_(a)) !== -1;
    }).map((a) => ({ a: a, t: M.tickets[a.id] || null })).filter((x) => {
      if (alcance === 'listas') return !!x.t && puedeVer_(usuario, x.t);
      if (alcance === 'propio' && String((x.t && x.t.monitorista) || x.a.asignado_a || '').toLowerCase() !== login) return false;
      return (x.t && puedeVer_(usuario, x.t)) || puedeVer_(usuario, x.a);
    }).map((x) => {
      const a = x.a, t = x.t, recibida = new Date(a.recibida_en);
      const resultado = t ? 'ticket' : a.estatus === 'descartada' ? (a.asignado_a ? 'descartada' : 'sin_atender') : ['nueva', 'en_atencion'].indexOf(a.estatus) !== -1 ? 'abierta' : 'otra';
      const fin = t ? t.creado_en : resultado === 'descartada' ? a.cerrada_en : '';
      const tomada = a.atencion_desde || a.tomada_en;
      const minutos = (x1, x2) => { const m = minutosEntre_(x1, x2); return m === null || m < 0 ? null : Math.round(m * 10) / 10; };
      const aTiempo = (limite, hecho) => (!limite ? null : hecho ? new Date(hecho) <= new Date(limite) : ahora > new Date(limite).getTime() ? false : null);
      const min_tomar = minutos(a.recibida_en, tomada);
      const tipoAlarma = M.tipos[a.tipo_id] || {};
      const login = String((t && t.monitorista) || a.asignado_a || '').toLowerCase();
      const punto = t && ReporteService.tieneCoordenadas_(t) ? t : !t && ReporteService.tieneCoordenadas_(a) ? a : null;
      return {
        lat: punto ? Number(punto.lat) : null, lng: punto ? Number(punto.lng) : null, direccion: String((t && t.direccion) || a.direccion || '').trim(), lugar: String((t && t.lugar) || '').trim(),
        municipio: String((t && t.municipio) || '').trim(), estado: String((t && t.estado) || '').trim(),
        id: a.id, ticket_id: t ? t.id : '', folio: t ? t.folio : '', fecha: recibida, area: bandejaDe_(a),
        estacion_id: a.estacion_id || (t && t.estacion_id) || '', monitorista: login, turno: TurnoService.turnoDeHora(recibida).id,
        tipo: String((t && (t.tipo_evento || t.categoria)) || a.categoria || a.tipo_evento || '').trim(),
        clasificacion: (t && t.clasificacion) || tipoAlarma.clasificacion || '', circuito_id: (t && t.circuito_id) || '', circuito: (t && t.circuito) || '',
        cliente: String((t && t.cliente) || '').trim(), unidad: String((t && t.unidad_id) || a.unidad_id || '').trim(), conductor: String((t && t.operador) || a.operador || '').trim(),
        ruta: String((t && t.ruta) || '').trim(), zona: (t && t.zona_riesgo) || a.zona_riesgo || '', resultado: resultado,
        escalada: !!(a.escalada_en || (t && t.escalado_en)), solo_ticket: !!t && TicketService.modo_(t) === 'ticket',
        min_tomar: min_tomar, tomar_ok: min_tomar === null ? null : min_tomar <= meta,
        min_atencion: a.atencion_desde && fin ? minutos(a.atencion_desde, fin) : null, min_hasta_ticket: t ? minutos(a.recibida_en, t.creado_en) : null,
        atencion_ok: aTiempo(a.sla_escalamiento_en, fin), nota_ok: aTiempo(a.sla_primer_estatus_en, a.primer_estatus_en || fin),
      };
    });
  },
  clave_: function (x) { return String(x || '').trim().toUpperCase(); },
  /** ¿El caso cumple los filtros? */
  filtrar_: function (casos, c) {
    const K = this.clave_, q = c.texto ? K(c.texto) : '';
    return casos.filter((x) => x.area === c.area && (!c.desde || x.fecha >= c.desde) && (!c.hasta || x.fecha <= c.hasta) &&
      (!c.estacion || x.estacion_id === c.estacion) && (!c.turno || TurnoService.enHorario(x.fecha, c.turno)) &&
      (!c.monitorista || x.monitorista === String(c.monitorista).toLowerCase()) && (!c.tipo || K(x.tipo) === K(c.tipo)) &&
      (!c.clasificacion || K(x.clasificacion) === K(c.clasificacion)) && (!c.circuito || x.circuito_id === c.circuito) &&
      (!c.cliente || K(x.cliente).indexOf(K(c.cliente)) !== -1) && (!c.resultado || x.resultado === c.resultado) &&
      (!c.escalada || x.escalada === (c.escalada === 'si')) && (!c.solo_ticket || x.solo_ticket === (c.solo_ticket === 'si')) &&
      (!q || [x.folio, x.unidad, x.conductor, x.cliente, x.ruta, x.tipo].join(' ').toUpperCase().indexOf(q) !== -1));
  },

  // ---------- Medidas y grupos ----------
  medir_: function (l, medida) {
    const prom = (k) => { const v = l.map((x) => x[k]).filter((n) => n !== null); return v.length ? Math.round((v.reduce((s, n) => s + n, 0) / v.length) * 10) / 10 : null; };
    const pct = (k) => { const v = l.filter((x) => x[k] !== null); return v.length ? Math.round((v.filter((x) => x[k]).length / v.length) * 100) : null; };
    switch (medida) {
      case 'tickets': return l.filter((x) => x.resultado === 'ticket').length;
      case 'descartadas': return l.filter((x) => x.resultado === 'descartada').length;
      case 'escaladas': return l.filter((x) => x.escalada).length;
      case 'pct_atencion': return pct('atencion_ok');
      case 'pct_tomar': return pct('tomar_ok');
      case 'pct_nota': return pct('nota_ok');
      case 'prom_tomar': return prom('min_tomar');
      case 'prom_atencion': return prom('min_atencion');
      case 'prom_hasta_ticket': return prom('min_hasta_ticket');
      default: return l.length;
    }
  },
  resumen_: function (l, area, alcance) {
    const r = { casos: l.length };
    Object.keys(this.MEDIDAS).forEach((k) => { if (this.medidaPermitida_(alcance || 'equipo', area, k)) r[k] = this.medir_(l, k); });
    return r;
  },
  dos_: function (n) { return (n < 10 ? '0' : '') + n; },
  semanaClave_: function (f) {
    const d = new Date(Date.UTC(f.getFullYear(), f.getMonth(), f.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    return d.getUTCFullYear() + '-S' + this.dos_(semanaIso_(f));
  },
  /**
   * Zona cercana: cuadrícula de celda_km (1 grado de latitud ≈ 111 km; en México 1 grado de longitud ≈ 105 km).
   * Un punto crítico en la orilla de una celda puede quedar repartido en dos: cambiar el tamaño ayuda a verlo.
   */
  celda_: function (x, km) {
    if (x.lat === null || x.lng === null || x.lat === undefined) return '';
    return Math.floor(x.lat / (km / 111)) + '_' + Math.floor(x.lng / (km / 105));
  },
  /** Nombre de una zona: la dirección (o el lugar) más común de sus casos, en corto, y su centro para el mapa. */
  nombreZona_: function (casos) {
    const cuenta = {};
    casos.forEach((x) => { const d = x.direccion ? x.direccion.split(',').slice(0, 2).join(',').trim() : x.lugar; if (d) cuenta[d] = (cuenta[d] || 0) + 1; });
    const mejor = Object.keys(cuenta).sort((a, b) => cuenta[b] - cuenta[a])[0];
    const con = casos.filter((x) => x.lat !== null);
    const centro = con.length ? { lat: Math.round((con.reduce((s, x) => s + x.lat, 0) / con.length) * 1e5) / 1e5, lng: Math.round((con.reduce((s, x) => s + x.lng, 0) / con.length) * 1e5) / 1e5 } : null;
    return { etiqueta: (mejor || (centro ? centro.lat + ', ' + centro.lng : 'Sin ubicación')).slice(0, 70), mapa: centro };
  },
  /** Clave y nombre del grupo de un caso. */
  grupo_: function (x, por, M, c) {
    const f = x.fecha;
    switch (por) {
      case 'lugar_cercano': { const k = this.celda_(x, (c && c.celda_km) || 2); return [k, k ? 'Zona ' + k : 'Sin ubicación']; }
      case 'municipio': return [this.clave_(x.municipio), x.municipio ? x.municipio + (x.estado ? ', ' + x.estado : '') : 'Sin municipio'];
      case 'dia': return [f.getFullYear() + '-' + this.dos_(f.getMonth() + 1) + '-' + this.dos_(f.getDate()), this.dos_(f.getDate()) + '/' + this.dos_(f.getMonth() + 1)];
      case 'semana': { const k = this.semanaClave_(f); return [k, 'Semana ' + k.slice(-2)]; }
      case 'hora': return [this.dos_(f.getHours()), this.dos_(f.getHours()) + ' h'];
      case 'estacion': return [x.estacion_id, M.estaciones[x.estacion_id] || (x.estacion_id ? 'Estación ' + x.estacion_id.slice(0, 6) : 'Sin estación')];
      case 'circuito': return [x.circuito_id, M.circuitos[x.circuito_id] || x.circuito || 'Sin circuito'];
      case 'monitorista': return [x.monitorista, M.usuarios[x.monitorista] || x.monitorista || 'Sin asignar'];
      case 'turno': return [x.turno, TurnoService.nombreHorario(x.turno)];
      case 'resultado': return [x.resultado, this.RESULTADOS[x.resultado] || x.resultado];
      case 'zona': return [x.zona, this.ZONAS[x.zona] || 'Sin zona'];
      case 'clasificacion': return [this.clave_(x.clasificacion), x.clasificacion || 'Sin clasificar'];
      default: { const v = x[por]; return [this.clave_(v), v ? this.clave_(v) : 'Sin ' + this.POR[por].toLowerCase()]; }
    }
  },
  /** Agrupa: [{ clave, etiqueta, valor, n }]. Por tiempo, en orden y con los huecos en cero; si no, de mayor a menor, con "Otros". */
  agrupar_: function (l, c, M) {
    const g = {};
    l.forEach((x) => { const k = this.grupo_(x, c.por, M, c); (g[k[0]] = g[k[0]] || { clave: k[0], etiqueta: k[1], casos: [] }).casos.push(x); });
    if (c.por === 'lugar_cercano') Object.keys(g).forEach((k) => { if (k) Object.assign(g[k], this.nombreZona_(g[k].casos)); });
    const conteo = ['casos', 'tickets', 'descartadas', 'escaladas'].indexOf(c.medida) !== -1;
    if (this.TIEMPO[c.por]) {
      if (c.por === 'hora') for (let h = 0; h < 24; h++) { const k = this.dos_(h); if (!g[k]) g[k] = { clave: k, etiqueta: k + ' h', casos: [] }; }
      if (c.por === 'dia' && c.desde && c.hasta && (c.hasta - c.desde) <= 93 * 864e5) {
        const d = new Date(c.desde); d.setHours(12, 0, 0, 0);
        while (d <= c.hasta) { const k = this.grupo_({ fecha: d }, 'dia', M); if (!g[k[0]]) g[k[0]] = { clave: k[0], etiqueta: k[1], casos: [] }; d.setDate(d.getDate() + 1); }
      }
      return Object.keys(g).sort().map((k) => ({ clave: k, etiqueta: g[k].etiqueta, valor: this.medir_(g[k].casos, c.medida), n: g[k].casos.length }));
    }
    const lista = Object.keys(g).map((k) => ({ clave: k, etiqueta: g[k].etiqueta, valor: this.medir_(g[k].casos, c.medida), n: g[k].casos.length, casos: g[k].casos, mapa: g[k].mapa || null }))
      .filter((x) => x.valor !== null && (!conteo || x.valor > 0))
      .sort((a, b) => b.valor - a.valor || b.n - a.n || String(a.etiqueta).localeCompare(String(b.etiqueta)));
    const top = lista.slice(0, c.limite), resto = lista.slice(c.limite);
    if (resto.length) {
      const casos = [].concat.apply([], resto.map((x) => x.casos));
      top.push({ clave: '__otros__', etiqueta: 'Otros (' + resto.length + ')', valor: this.medir_(casos, c.medida), n: casos.length, otros: resto.map((x) => x.clave) });
    }
    return top.map((x) => { const o = { clave: x.clave, etiqueta: x.etiqueta, valor: x.valor, n: x.n }; if (x.otros) o.otros = x.otros; if (x.mapa) o.mapa = x.mapa; return o; });
  },

  // ---------- Lo que usan las pantallas ----------
  analizar: function (usuario, consulta) {
    const c = this.normalizar(usuario, consulta), M = this.contexto_();
    const l = this.filtrar_(this.casos_(usuario, c.desde, c.hasta, [c.area], M), c);
    return { consulta: this.publica_(c), resumen: this.resumen_(l, c.area, this.alcance(usuario)), grupos: this.agrupar_(l, c, M), medida: this.MEDIDAS[c.medida], por: this.POR[c.por] };
  },
  /** Casos de un grupo (clave) o de toda la consulta (sin clave). "__otros__" = los grupos que no entraron. */
  casos: function (usuario, consulta, clave) {
    const c = this.normalizar(usuario, consulta), M = this.contexto_();
    let l = this.filtrar_(this.casos_(usuario, c.desde, c.hasta, [c.area], M), c);
    if (clave !== undefined && clave !== null && clave !== '') {
      if (clave === '__otros__') { const top = {}; this.agrupar_(l, c, M).forEach((x) => { top[x.clave] = true; }); l = l.filter((x) => !top[this.grupo_(x, c.por, M, c)[0]]); }
      else l = l.filter((x) => this.grupo_(x, c.por, M, c)[0] === String(clave));
    }
    const total = l.length;
    l = l.sort((a, b) => b.fecha - a.fecha).slice(0, this.MAX_CASOS_DETALLE);
    return {
      total: total, mostrados: l.length,
      casos: l.map((x) => ({ id: x.id, ticket_id: x.ticket_id, folio: x.folio, fecha: x.fecha, unidad: x.unidad, tipo: x.tipo, estacion: M.estaciones[x.estacion_id] || '',
        monitorista: M.usuarios[x.monitorista] || x.monitorista, resultado: this.RESULTADOS[x.resultado] || x.resultado, escalada: x.escalada,
        min_tomar: x.min_tomar, min_atencion: x.min_atencion, atencion_ok: x.atencion_ok, lat: x.lat, lng: x.lng, municipio: x.municipio })),
    };
  },
  /** Excel: las columnas del reporte diario y, además, el resultado y los tiempos. También incluye los casos sin ticket. */
  excel: function (usuario, consulta) {
    const c = this.normalizar(usuario, consulta), M = this.contexto_();
    const l = this.filtrar_(this.casos_(usuario, c.desde, c.hasta, [c.area], M), c).sort((a, b) => a.fecha - b.fecha);
    const R = ReporteService, mapas = R.mapasExcel_();
    const extra = [['resultado', 'Resultado', 'texto', 14], ['turno_caso', 'Turno', 'texto', 14], ['escalada', 'Escalada', 'texto', 10],
      ['min_tomar', 'Min. para tomar', 'numero', 10], ['min_atencion', 'Min. de atención', 'numero', 10], ['min_hasta_ticket', 'Min. hasta el ticket', 'numero', 12], ['atencion_ok', 'Atención a tiempo', 'texto', 12], ['municipio', 'Municipio', 'texto', 20], ['estado_geo', 'Estado', 'texto', 16]];
    const cols = R.COLUMNAS_EXPORTAR.concat(extra);
    const filas = l.map((x) => {
      const t = x.ticket_id ? M.tickets[x.id] : null;
      const v = t ? R.filaExcel_(t, mapas) : {
        fecha: Plantillas.fecha(x.fecha), semana: semanaIso_(x.fecha), monitorista: M.usuarios[x.monitorista] || x.monitorista, unidad: x.unidad, conductor: x.conductor,
        incidencia: x.tipo, hora: Plantillas.hora(x.fecha), estacion: M.estaciones[x.estacion_id] || '', clasificacion: x.clasificacion, zona: x.zona,
      };
      Object.assign(v, { resultado: this.RESULTADOS[x.resultado], turno_caso: TurnoService.nombreHorario(x.turno), escalada: x.escalada ? 'Sí' : 'No', min_tomar: x.min_tomar,
        min_atencion: x.min_atencion, min_hasta_ticket: x.min_hasta_ticket, atencion_ok: x.atencion_ok === null ? '' : x.atencion_ok ? 'Sí' : 'No', municipio: x.municipio, estado_geo: x.estado });
      if (!t && x.lat !== null) Object.assign(v, { coordenadas: '(' + x.lat + ', ' + x.lng + ')', direccion: x.direccion, mapa: 'https://www.google.com/maps?q=' + x.lat + ',' + x.lng });
      return cols.map((k) => (v[k[0]] === undefined || v[k[0]] === null ? '' : v[k[0]]));
    });
    return { columnas: cols.map((k) => ({ clave: k[0], titulo: k[1], tipo: k[2], ancho: k[3] })), filas: filas, total: filas.length };
  },
  /** Puntos con coordenadas de la consulta, para abrirlos en Google My Maps o Google Earth (KML, lo arma el navegador). */
  puntos: function (usuario, consulta) {
    const c = this.normalizar(usuario, consulta), M = this.contexto_();
    const l = this.filtrar_(this.casos_(usuario, c.desde, c.hasta, [c.area], M), c).filter((x) => x.lat !== null).sort((a, b) => b.fecha - a.fecha);
    return {
      total: l.length, sin_ubicacion: this.filtrar_(this.casos_(usuario, c.desde, c.hasta, [c.area], M), c).length - l.length,
      puntos: l.slice(0, this.MAX_PUNTOS).map((x) => ({ lat: x.lat, lng: x.lng, folio: x.folio, fecha: x.fecha, tipo: x.tipo, unidad: x.unidad, resultado: this.RESULTADOS[x.resultado] || x.resultado,
        direccion: x.direccion || x.lugar, municipio: x.municipio })),
    };
  },
  /** Listas para los filtros. */
  opciones: function (usuario) {
    const areas = this.areas(usuario), alcance = this.alcance(usuario);
    const tipos = (a) => CatalogoService.tipos(false, a).map((t) => ({ v: t.nombre, t: t.nombre + (t.activo === false ? ' (inactivo)' : '') }));
    return {
      areas: areas.map((a) => ({ v: a, t: CONFIG.BANDEJAS[a] })),
      estaciones: DB.table('estaciones').where((e) => e.activa !== false).map((e) => ({ v: e.id, t: e.nombre })).sort((a, b) => String(a.t).localeCompare(String(b.t))),
      circuitos: DB.table('circuitos').where((x) => x.activo !== false).map((x) => ({ v: x.id, t: x.nombre })).sort((a, b) => String(a.t).localeCompare(String(b.t))),
      tipos: { monitoreo: areas.indexOf('monitoreo') !== -1 ? tipos('monitoreo') : [], seguridad_vial: areas.indexOf('seguridad_vial') !== -1 ? tipos('seguridad_vial') : [] },
      alcance: alcance,
      monitoristas: alcance !== 'equipo' ? [] : DB.table('usuarios').where((u) => u.activo !== false && !esSoloContacto_(u) && puede_(u, 'atender') && bandejasDeUsuario_(u).some((b) => areas.indexOf(b) !== -1))
        .map((u) => ({ v: String(u.usuario).toLowerCase(), t: u.nombre || u.usuario })).sort((a, b) => String(a.t).localeCompare(String(b.t))),
      turnos: TurnoService.horariosDef().map((h) => ({ v: h.id, t: h.nombre })),
      por: Object.keys(this.POR).filter((k) => this.porPermitido_(alcance, k)).map((k) => ({ v: k, t: this.POR[k] })),
      medidas: Object.keys(this.MEDIDAS).filter((k) => this.medidaPermitida_(alcance, '', k)).map((k) => ({ v: k, t: this.MEDIDAS[k].t, sla: !!this.MEDIDAS[k].sla })),
      resultados: alcance === 'listas' ? [] : Object.keys(this.RESULTADOS).filter((k) => k !== 'otra').map((k) => ({ v: k, t: this.RESULTADOS[k] })),
      max_dias: this.MAX_DIAS, meta_tomar: CONFIG.SLA.TICKET_META_MIN, celdas_km: this.CELDAS_KM,
    };
  },
  publica_: function (c) { return Object.assign({}, c, { desde: c.desde.toISOString(), hasta: c.hasta.toISOString() }); },

  // ---------- Periodos del tablero ----------
  PERIODOS: { hoy: 'Hoy', turno: 'Turno actual', '7d': 'Últimos 7 días', '30d': 'Últimos 30 días', semana: 'Esta semana', mes: 'Este mes' },
  periodo: function (p, ahora) {
    ahora = new Date(ahora || Date.now());
    const inicio = new Date(ahora); inicio.setHours(0, 0, 0, 0);
    if (p === 'turno') return { desde: TurnoService.turnoDeHora(ahora).inicio, hasta: ahora };
    if (p === '7d') inicio.setDate(inicio.getDate() - 6);
    if (p === '30d') inicio.setDate(inicio.getDate() - 29);
    if (p === 'semana') inicio.setDate(inicio.getDate() - ((inicio.getDay() + 6) % 7));
    if (p === 'mes') inicio.setDate(1);
    return { desde: inicio, hasta: ahora };
  },
};
