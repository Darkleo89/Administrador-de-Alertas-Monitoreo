/**
 * Tablero personalizable: cada usuario elige sus paneles del catálogo (o guarda los suyos desde Analizar), los ordena y les cambia el tamaño.
 * Reglas en docs/tablero-y-analisis.md. Los números salen de AnaliticaService, así coinciden con Analizar.
 * Se guarda uno por usuario en la tabla `tableros` (paneles en JSON). Sin tablero guardado, se usa la plantilla de su perfil.
 * Qué datos ve sale de AnaliticaService.alcance: equipo, sus tickets (departamentos) o sus propios casos.
 */
const TableroService = {
  MAX_PANELES: 12,
  TAMANOS: ['s', 'm', 'l'],
  FORMAS: { numero: 'Número', barras: 'Barras', linea: 'Línea', tabla: 'Tabla' },
  /**
   * Catálogo. g: vivo | mis | resultados | analisis | propio. sv: también en Seguridad Vial. vivo pide además 'supervisar'.
   * para: alcances que lo pueden usar (por omisión: vivo = equipo; resultados = equipo y propio; lo demás = todos).
   * Resultados: medida del resumen. Análisis: por (agrupación) con la medida casos.
   */
  CATALOGO: {
    vivo_estaciones: { t: 'En vivo por estación', g: 'vivo', formas: ['tabla'], tam: 'l', d: 'Personal en turno, nuevas, en atención, vencidas o escaladas y la más antigua sin tomar' },
    vivo_carga: { t: 'Carga del equipo', g: 'vivo', formas: ['tabla'], tam: 'm', sv: true, d: 'Cuántas alarmas atiende cada persona y si tiene alguna vencida' },
    vivo_vencidas: { t: 'Vencidas o escaladas', g: 'vivo', formas: ['numero'], tam: 's', d: 'Alarmas escaladas o con el plazo del ticket vencido' },
    vivo_antigua: { t: 'Más antigua sin tomar', g: 'vivo', formas: ['numero'], tam: 's', sv: true, d: 'Minutos de la alarma nueva más antigua' },
    vivo_turno: { t: 'Personal en turno', g: 'vivo', formas: ['numero'], tam: 's', d: 'Cuántas personas están en turno y cuántas con retardo' },
    vivo_envios: { t: 'Pendientes de envío', g: 'vivo', formas: ['numero'], tam: 's', sv: true, d: 'Correos que no salieron y cambios sin enviar' },
    mis_nuevos: { t: 'Tickets nuevos sin abrir', g: 'mis', formas: ['numero'], tam: 's', sv: true, para: ['listas'], d: 'Tus tickets recientes que todavía no abres' },
    res_tickets: { t: 'Tickets', g: 'resultados', medida: 'tickets', formas: ['numero'], tam: 's', sv: true, para: ['equipo', 'propio', 'listas'] },
    res_descartadas: { t: 'Descartadas', g: 'resultados', medida: 'descartadas', formas: ['numero'], tam: 's', sv: true },
    res_tomar: { t: 'Tomadas en meta', g: 'resultados', medida: 'pct_tomar', formas: ['numero'], tam: 's', sv: true },
    res_nota: { t: 'Primera nota a tiempo', g: 'resultados', medida: 'pct_nota', formas: ['numero'], tam: 's' },
    res_atencion: { t: 'Atención a tiempo', g: 'resultados', medida: 'pct_atencion', formas: ['numero'], tam: 's' },
    res_hasta_ticket: { t: 'Promedio hasta el ticket', g: 'resultados', medida: 'prom_hasta_ticket', formas: ['numero'], tam: 's', sv: true },
    res_escaladas: { t: 'Escaladas', g: 'resultados', medida: 'escaladas', formas: ['numero'], tam: 's', para: ['equipo', 'propio', 'listas'] },
    an_tipos: { t: 'Tipos más frecuentes', g: 'analisis', por: 'tipo', formas: ['barras', 'tabla'], tam: 'm', sv: true },
    an_circuitos: { t: 'Casos por circuito', g: 'analisis', por: 'circuito', formas: ['barras', 'tabla'], tam: 'm', sv: true },
    an_clientes: { t: 'Casos por cliente', g: 'analisis', por: 'cliente', formas: ['barras', 'tabla'], tam: 'm' },
    an_horas: { t: 'Casos por hora del día', g: 'analisis', por: 'hora', formas: ['barras', 'linea', 'tabla'], tam: 'm', sv: true },
    an_tendencia: { t: 'Tendencia por día', g: 'analisis', por: 'dia', formas: ['linea', 'barras', 'tabla'], tam: 'm', sv: true },
    an_unidades: { t: 'Unidades con más casos', g: 'analisis', por: 'unidad', formas: ['barras', 'tabla'], tam: 'm', sv: true },
    an_conductores: { t: 'Conductores con más casos', g: 'analisis', por: 'conductor', formas: ['barras', 'tabla'], tam: 'm', sv: true },
    an_clasificacion: { t: 'Ocurrencias e incidencias', g: 'analisis', por: 'clasificacion', formas: ['barras', 'tabla'], tam: 's' },
    an_lugares: { t: 'Lugares con más casos', g: 'analisis', por: 'lugar_cercano', formas: ['tabla', 'barras'], tam: 'm', sv: true, d: 'Casos cercanos agrupados en zonas de 2 km, con enlace al mapa' },
    an_municipios: { t: 'Casos por municipio', g: 'analisis', por: 'municipio', formas: ['barras', 'tabla'], tam: 'm', sv: true },
    an_monitoristas: { t: 'Casos por persona', g: 'analisis', por: 'monitorista', formas: ['barras', 'tabla'], tam: 'm', sv: true, para: ['equipo', 'listas'] },
    propio: { t: 'Mi análisis', g: 'propio', formas: ['barras', 'linea', 'tabla', 'numero'], tam: 'm', sv: true },
  },
  /**
   * Plantillas iniciales: [tipo, tamaño, periodo, área]. Sin área, la primera del usuario; con 'seguridad_vial', solo si la ve.
   * El Admin elige la de cada perfil en Usuarios → Perfiles. Automática: la de su departamento de base o la de su alcance.
   */
  PLANTILLAS: {
    supervision: { t: 'Supervisión', l: [['vivo_estaciones', 'l'], ['vivo_vencidas', 's'], ['vivo_antigua', 's'], ['res_atencion', 's', 'hoy'], ['res_tomar', 's', 'hoy'], ['vivo_carga', 'm'], ['an_tipos', 'm', '7d'], ['an_horas', 'm', '7d'], ['an_lugares', 'm', '30d'],
      ['vivo_carga', 'm', '', 'seguridad_vial'], ['res_tickets', 's', 'hoy', 'seguridad_vial'], ['an_tipos', 'm', '7d', 'seguridad_vial'], ['an_tendencia', 'm', '30d', 'seguridad_vial']] },
    monitorista: { t: 'Mis resultados', l: [['res_tickets', 's', 'hoy'], ['res_tomar', 's', '7d'], ['res_atencion', 's', '7d'], ['res_hasta_ticket', 's', '7d'], ['an_tipos', 'm', '7d'], ['an_horas', 'm', '7d']] },
    operaciones: { t: 'Operaciones', l: [['mis_nuevos', 's'], ['res_tickets', 's', '7d'], ['an_clasificacion', 's', '30d'], ['res_escaladas', 's', '7d'], ['an_clientes', 'm', '30d'], ['an_circuitos', 'm', '30d'], ['an_lugares', 'm', '30d'], ['an_tendencia', 'm', '30d'], ['an_tipos', 'm', '30d']] },
    taller: { t: 'Taller', l: [['mis_nuevos', 's'], ['res_tickets', 's', '7d'], ['an_unidades', 'm', '30d'], ['an_tipos', 'm', '30d'], ['an_lugares', 'm', '30d'], ['an_tendencia', 'm', '30d'], ['an_circuitos', 'm', '30d']] },
    capital_humano: { t: 'Capital Humano', l: [['mis_nuevos', 's'], ['res_tickets', 's', '7d'], ['an_conductores', 'm', '30d'], ['an_tipos', 'm', '30d'], ['an_conductores', 'm', '30d', 'seguridad_vial'], ['an_tipos', 'm', '30d', 'seguridad_vial']] },
    control_vehicular: { t: 'Control Vehicular', l: [['mis_nuevos', 's'], ['res_tickets', 's', '7d'], ['an_unidades', 'm', '30d'], ['an_tipos', 'm', '30d'], ['an_tendencia', 'm', '30d']] },
    juridico: { t: 'Jurídico', l: [['mis_nuevos', 's'], ['res_tickets', 's', '30d'], ['an_clasificacion', 's', '30d'], ['an_tipos', 'm', '30d'], ['an_lugares', 'm', '30d'], ['an_municipios', 'm', '30d'], ['an_tendencia', 'm', '30d']] },
    general: { t: 'General (departamentos)', l: [['mis_nuevos', 's'], ['res_tickets', 's', '7d'], ['an_tipos', 'm', '30d'], ['an_circuitos', 'm', '30d'], ['an_tendencia', 'm', '30d']] },
  },
  /** Departamentos de base: su plantilla automática (por id de CONFIG.DEPARTAMENTOS_BASE). */
  DEPTO_PLANTILLA: { 'de9a0000-0000-4000-8000-000000000001': 'operaciones', 'de9a0000-0000-4000-8000-000000000002': 'taller', 'de9a0000-0000-4000-8000-000000000003': 'capital_humano',
    'de9a0000-0000-4000-8000-000000000004': 'control_vehicular', 'de9a0000-0000-4000-8000-000000000005': 'juridico' },
  plantillas: function () { return Object.keys(this.PLANTILLAS).map((k) => ({ v: k, t: this.PLANTILLAS[k].t })); },
  /** La que elige el Admin en el perfil o, si no eligió, la automática. */
  plantillaDe_: function (usuario) {
    const p = PerfilService.de(usuario) || {}, alcance = AnaliticaService.alcance(usuario);
    if (p.plantilla && this.PLANTILLAS[p.plantilla]) return p.plantilla;
    if (alcance === 'equipo') return 'supervision';
    if (alcance === 'propio') return 'monitorista';
    return this.DEPTO_PLANTILLA[p.id] || 'general';
  },

  // ---------- Permisos y catálogo ----------
  para_: function (c) { return c.para || (c.g === 'vivo' ? ['equipo'] : c.g === 'resultados' ? ['equipo', 'propio'] : ['equipo', 'propio', 'listas']); },
  disponible_: function (k, usuario, area) {
    const c = this.CATALOGO[k];
    if (!c) return false;
    if (this.para_(c).indexOf(AnaliticaService.alcance(usuario)) === -1) return false;
    if (c.g === 'vivo' && !puede_(usuario, 'supervisar')) return false;
    if (area === 'seguridad_vial' && !c.sv) return false;
    if (area === 'seguridad_vial' && c.medida && AnaliticaService.MEDIDAS[c.medida].sla) return false;
    return true;
  },
  catalogo: function (usuario) {
    return AnaliticaService.areas(usuario).map((a) => ({
      area: a, nombre: CONFIG.BANDEJAS[a],
      paneles: Object.keys(this.CATALOGO).filter((k) => k !== 'propio' && this.disponible_(k, usuario, a)).map((k) => ({ tipo: k, titulo: this.CATALOGO[k].t, grupo: this.CATALOGO[k].g, formas: this.CATALOGO[k].formas, tam: this.CATALOGO[k].tam, descripcion: this.CATALOGO[k].d || '' })),
    }));
  },
  plantilla_: function (usuario) {
    const areas = AnaliticaService.areas(usuario), out = [];
    if (!areas.length) return out;
    this.PLANTILLAS[this.plantillaDe_(usuario)].l.forEach((p) => {
      const a = p[3] || areas[0];
      if (areas.indexOf(a) === -1 || !this.disponible_(p[0], usuario, a) || out.length >= this.MAX_PANELES) return;
      const sv = a === 'seguridad_vial' && areas.length > 1 ? ' (Seguridad Vial)' : '';
      out.push({ id: 'p' + out.length, tipo: p[0], tam: p[1], periodo: this.CATALOGO[p[0]].g === 'vivo' || this.CATALOGO[p[0]].g === 'mis' ? '' : p[2] || '7d', area: a,
        forma: this.CATALOGO[p[0]].formas[0], titulo: sv ? this.CATALOGO[p[0]].t + sv : '', filtros: {} });
    });
    return out;
  },

  // ---------- Guardar y leer ----------
  fila_: function (usuario) { return DB.table('tableros').where((t) => t.usuario_id === usuario.id)[0] || null; },
  json_: function (v) { try { const x = JSON.parse(v || ''); return Array.isArray(x) ? x : null; } catch (e) { return null; } },
  /** Paneles guardados (válidos para su perfil actual) o la plantilla. */
  paneles: function (usuario) {
    const f = this.fila_(usuario), l = f ? this.json_(f.paneles) : null;
    if (!l) return { paneles: this.plantilla_(usuario), plantilla: true };
    return { paneles: l.map((p) => { try { return this.validarPanel_(p, usuario); } catch (e) { return null; } }).filter(Boolean), plantilla: false };
  },
  texto_: function (v, max) { return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); },
  validarPanel_: function (p, usuario) {
    if (!p || typeof p !== 'object') throw new Error('Hay un panel que no es válido.');
    const areas = AnaliticaService.areas(usuario), area = areas.indexOf(p.area) !== -1 ? p.area : areas[0];
    const c = this.CATALOGO[p.tipo];
    if (!c || !this.disponible_(p.tipo, usuario, area)) throw new Error('Tu perfil no permite el panel "' + this.texto_(p.titulo || p.tipo, 60) + '".');
    const id = this.texto_(p.id, 40).split('').filter((ch) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'.indexOf(ch) !== -1).join('') || 'p' + Math.random().toString(36).slice(2, 10);
    const out = {
      id: id, tipo: p.tipo, area: area, titulo: this.texto_(p.titulo, 60), tam: this.TAMANOS.indexOf(p.tam) !== -1 ? p.tam : c.tam,
      forma: c.formas.indexOf(p.forma) !== -1 ? p.forma : c.formas[0], periodo: c.g === 'vivo' || c.g === 'mis' ? '' : AnaliticaService.PERIODOS[p.periodo] ? p.periodo : '7d', filtros: {},
    };
    const f = p.filtros && typeof p.filtros === 'object' ? p.filtros : {};
    AnaliticaService.FILTROS.forEach((k) => { const v = this.texto_(f[k], 100); if (v) out.filtros[k] = v; });
    if (c.g === 'propio') {
      out.por = AnaliticaService.POR[p.por] ? p.por : 'tipo';
      out.medida = AnaliticaService.MEDIDAS[p.medida] ? p.medida : 'casos';
      const alcance = AnaliticaService.alcance(usuario);
      if (area === 'seguridad_vial' && AnaliticaService.MEDIDAS[out.medida].sla) throw new Error('Seguridad Vial no lleva SLA.');
      if (!AnaliticaService.medidaPermitida_(alcance, area, out.medida) || !AnaliticaService.porPermitido_(alcance, out.por)) throw new Error('Tu perfil no permite el análisis "' + this.texto_(p.titulo || out.medida, 60) + '".');
      if (!out.titulo) out.titulo = AnaliticaService.MEDIDAS[out.medida].t + ' por ' + AnaliticaService.POR[out.por].toLowerCase();
    }
    return out;
  },
  /** paneles = null: vuelve a la plantilla. */
  guardar: function (usuario, paneles) {
    const repo = DB.table('tableros'), f = this.fila_(usuario);
    if (paneles === null || paneles === undefined) { if (f) repo.update(f.id, { paneles: '', actualizado_en: new Date() }); return this.paneles(usuario); }
    if (!Array.isArray(paneles)) throw new Error('El tablero no es válido.');
    if (paneles.length > this.MAX_PANELES) throw new Error('Máximo ' + this.MAX_PANELES + ' paneles.');
    const vistos = {};
    const l = paneles.map((p) => this.validarPanel_(p, usuario)).map((p) => { while (vistos[p.id]) p.id += 'x'; vistos[p.id] = true; return p; });
    const datos = { paneles: JSON.stringify(l), actualizado_en: new Date() };
    if (f) repo.update(f.id, datos); else repo.insert(Object.assign({ usuario_id: usuario.id }, datos));
    return { paneles: l, plantilla: false };
  },

  // ---------- Datos ----------
  /** soloVivo: solo los paneles en vivo (actualización de cada minuto). */
  tablero: function (usuario, soloVivo) {
    const p = this.paneles(usuario);
    return Object.assign(p, { datos: this.datos(usuario, p.paneles, soloVivo), ahora: new Date(), periodos: AnaliticaService.PERIODOS, catalogo: soloVivo ? null : this.catalogo(usuario), max: this.MAX_PANELES });
  },
  datos: function (usuario, paneles, soloVivo) {
    const A = AnaliticaService, out = {}, ahora = new Date();
    const lista = paneles.filter((p) => !soloVivo || ['vivo', 'mis'].indexOf(this.CATALOGO[p.tipo].g) !== -1);
    let M = null, casos = null, vivo = null;
    const conPeriodo = lista.filter((p) => ['vivo', 'mis'].indexOf(this.CATALOGO[p.tipo].g) === -1);
    if (conPeriodo.length) {
      M = A.contexto_();
      const desde = new Date(Math.min.apply(null, conPeriodo.map((p) => A.periodo(p.periodo, ahora).desde.getTime())));
      casos = A.casos_(usuario, desde, ahora, null, M);
    }
    lista.forEach((p) => {
      try {
        const c = this.CATALOGO[p.tipo];
        if (c.g === 'vivo') { vivo = vivo || this.vivo_(usuario, ahora); out[p.id] = this.panelVivo_(p, vivo); return; }
        if (c.g === 'mis') {
          const m = DistribucionService.misTickets(usuario), l = m.tickets.filter((t) => t.nuevo && t.bandeja === p.area);
          out[p.id] = { tipo: 'numero', valor: l.length, unidad: '', sub: m.con_etiquetas ? 'de ' + m.tickets.filter((t) => t.bandeja === p.area).length + ' en los últimos ' + m.dias + ' días' : 'Todavía no tienes tickets', tono: l.length ? 'mal' : '', ir: 'mis' };
          return;
        }
        const r = A.periodo(p.periodo, ahora);
        const q = Object.assign({ desde: r.desde, hasta: r.hasta, area: p.area, por: c.por || p.por || 'tipo', medida: c.medida || p.medida || 'casos', limite: p.tam === 'l' ? 15 : 8 }, p.filtros);
        const l = A.filtrar_(casos, q), consulta = A.publica_(q);
        const medida = A.MEDIDAS[q.medida];
        if (p.forma === 'numero') {
          const v = A.medir_(l, q.medida);
          out[p.id] = { tipo: 'numero', valor: v, unidad: medida.u, sub: l.length === 1 ? '1 caso' : l.length + ' casos', tono: this.tono_(q.medida, v), consulta: consulta };
        } else out[p.id] = { tipo: 'grupos', grupos: A.agrupar_(l, q, M), medida: medida.t, unidad: medida.u, por: A.POR[q.por], tiempo: !!A.TIEMPO[q.por], consulta: consulta };
      } catch (e) { out[p.id] = { tipo: 'error', error: e.message }; }
    });
    return out;
  },
  /** Verde o rojo solo cuando hay una meta clara. */
  tono_: function (medida, v) {
    if (v === null) return '';
    if (medida === 'pct_atencion' || medida === 'pct_tomar' || medida === 'pct_nota') return v >= 90 ? 'bien' : v < 70 ? 'mal' : '';
    return '';
  },

  // ---------- En vivo ----------
  vivo_: function (usuario, ahora) {
    const areas = AnaliticaService.areas(usuario);
    const abiertas = DB.table('alarmas').where((a) => ['nueva', 'en_atencion'].indexOf(a.estatus) !== -1 && areas.indexOf(bandejaDe_(a)) !== -1 && puedeVer_(usuario, a));
    const turnos = DB.table('turnos').where((t) => t.estatus === 'activo');
    const usuarios = {}, estaciones = {};
    DB.table('usuarios').all().forEach((u) => { usuarios[String(u.usuario).toLowerCase()] = u; });
    DB.table('estaciones').all().forEach((e) => { estaciones[e.id] = e; });
    const envios = DB.table('tickets').where((t) => areas.indexOf(bandejaDe_(t)) !== -1 && TicketService.porEnviar_(t, ahora) && puedeVer_(usuario, t));
    return { abiertas: abiertas, turnos: turnos, usuarios: usuarios, estaciones: estaciones, envios: envios, ahora: ahora };
  },
  vencida_: function (a, ahora) { return !!a.escalada_en || (!!a.sla_escalamiento_en && ahora > new Date(a.sla_escalamiento_en).getTime()); },
  panelVivo_: function (p, V) {
    const ahora = V.ahora.getTime(), deArea = (a) => bandejaDe_(a) === p.area;
    const abiertas = V.abiertas.filter(deArea).filter((a) => !p.filtros.estacion || a.estacion_id === p.filtros.estacion || estacionesDe_(a).indexOf(p.filtros.estacion) !== -1);
    const nuevas = abiertas.filter((a) => a.estatus === 'nueva');
    const minutos = (a) => Math.max(0, Math.round((ahora - new Date(a.recibida_en).getTime()) / 60000));
    const nombre = (login) => { const u = V.usuarios[String(login || '').toLowerCase()]; return u ? u.nombre || u.usuario : login || ''; };
    const turnos = V.turnos.filter((t) => p.area === 'monitoreo' && (!p.filtros.estacion || t.estacion_id === p.filtros.estacion));
    switch (p.tipo) {
      case 'vivo_vencidas': { const n = abiertas.filter((a) => this.vencida_(a, ahora)).length; return { tipo: 'numero', valor: n, unidad: '', sub: 'de ' + abiertas.length + ' abiertas', tono: n ? 'mal' : 'bien', ir: 'consola' }; }
      case 'vivo_antigua': {
        const a = nuevas.sort((x, y) => new Date(x.recibida_en) - new Date(y.recibida_en))[0];
        return { tipo: 'numero', valor: a ? minutos(a) : null, unidad: a ? 'min' : '', sub: a ? (a.unidad_id || '') + ' · ' + ((V.estaciones[a.estacion_id] || {}).nombre || 'Varias estaciones') : 'No hay alarmas nuevas', tono: a && minutos(a) > CONFIG.SLA.TICKET_META_MIN ? 'mal' : a ? '' : 'bien', ir: 'consola' };
      }
      case 'vivo_turno': { const r = turnos.filter((t) => Number(t.retardo_min || 0) > CONFIG.TURNO_TOLERANCIA_RETARDO_MIN).length; return { tipo: 'numero', valor: turnos.length, unidad: '', sub: r ? r + ' con retardo' : 'Sin retardos', tono: r ? 'mal' : '', ir: 'turnos' }; }
      case 'vivo_envios': { const l = V.envios.filter(deArea), err = l.filter((t) => TicketService.faltaCorreo_(t)).length; return { tipo: 'numero', valor: l.length, unidad: '', sub: err ? err + ' con error de correo' : 'Sin errores de correo', tono: err ? 'mal' : '', ir: 'consola' }; }
      case 'vivo_estaciones': {
        const g = {};
        const fila = (id) => (g[id] = g[id] || { estacion: id ? (V.estaciones[id] || {}).nombre || 'Estación' : 'Varias estaciones', en_turno: 0, nuevas: 0, en_atencion: 0, vencidas: 0, antigua: null });
        turnos.forEach((t) => { fila(t.estacion_id).en_turno++; });
        abiertas.forEach((a) => {
          const f = fila(a.estacion_id || '');
          if (a.estatus === 'nueva') { f.nuevas++; f.antigua = Math.max(f.antigua || 0, minutos(a)); } else f.en_atencion++;
          if (this.vencida_(a, ahora)) f.vencidas++;
        });
        const filas = Object.keys(g).map((k) => g[k]).sort((a, b) => b.vencidas - a.vencidas || (b.antigua || 0) - (a.antigua || 0) || String(a.estacion).localeCompare(String(b.estacion)));
        return { tipo: 'tabla', columnas: [['estacion', 'Estación'], ['en_turno', 'En turno'], ['nuevas', 'Nuevas'], ['en_atencion', 'En atención'], ['vencidas', 'Vencidas o escaladas'], ['antigua', 'Más antigua']], filas: filas, ir: 'consola' };
      }
      case 'vivo_carga': {
        const g = {};
        const fila = (login) => (g[login] = g[login] || { persona: nombre(login), estacion: '', desde: '', en_atencion: 0, vencidas: 0 });
        turnos.forEach((t) => { const f = fila(String(t.usuario).toLowerCase()); f.estacion = (V.estaciones[t.estacion_id] || {}).nombre || ''; f.desde = t.inicio_en; });
        abiertas.filter((a) => a.estatus === 'en_atencion').forEach((a) => { const f = fila(String(a.asignado_a).toLowerCase()); f.en_atencion++; if (this.vencida_(a, ahora)) f.vencidas++; });
        const filas = Object.keys(g).map((k) => g[k]).sort((a, b) => b.vencidas - a.vencidas || b.en_atencion - a.en_atencion || String(a.persona).localeCompare(String(b.persona)));
        return { tipo: 'tabla', columnas: [['persona', 'Persona'], ['estacion', 'Estación'], ['desde', 'En turno desde']].filter((c) => p.area === 'monitoreo' || c[0] === 'persona').concat([['en_atencion', 'En atención'], ['vencidas', 'Vencidas o escaladas']]), filas: filas, ir: p.area === 'monitoreo' ? 'turnos' : 'consola' };
      }
    }
    return { tipo: 'error', error: 'Panel desconocido.' };
  },
};
