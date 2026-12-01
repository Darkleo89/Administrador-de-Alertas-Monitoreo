/**
 * Consola de atención de alarmas (Samsara, GPS y manuales) por estación.
 *
 * Flujo de estatus de una alarma:
 *   nueva --tomar--> en_atencion --generar ticket--> cerrada   (el ticket nace cerrado)
 *                         └------descartar (falso positivo / sin novedad)----> descartada
 *   "seguimiento" solo existe mientras se crea el ticket y en los tickets anteriores que siguen abiertos.
 *
 * Atención (reglas en docs/consola-alarmas.md): el SLA corre desde que se toma la alarma por primera vez (atencion_desde)
 * hasta que se genera el ticket o se descarta. Al reasignarla o cambiar de turno no se reinicia. Seguridad Vial no lleva SLA.
 */
const AlarmaService = {
  /**
   * Datos de la consola para el usuario. estacionFiltro y bandejaFiltro solo aplican a supervisión.
   * Cada quien ve su área: Monitoreo (por estación) o Seguridad Vial (toda la flota).
   */
  consola: function (usuario, estacionFiltro, bandejaFiltro) {
    const mias = bandejasDeUsuario_(usuario);
    const bandejas = bandejaFiltro && mias.indexOf(bandejaFiltro) !== -1 ? [bandejaFiltro] : mias;
    const ver = (x) => bandejas.indexOf(bandejaDe_(x)) !== -1 && puedeVer_(usuario, x) &&
      (bandejaDe_(x) === 'seguridad_vial' || !estacionFiltro || !puede_(usuario, 'supervisar') || esDeEstacion_(x, estacionFiltro));
    const abiertas = DB.table('alarmas').where((a) => ['nueva', 'en_atencion'].indexOf(a.estatus) !== -1 && ver(a));

    const escaladas = (a, b) => (b.escalada_en ? 1 : 0) - (a.escalada_en ? 1 : 0);
    const nuevas = abiertas.filter((a) => a.estatus === 'nueva').sort((a, b) => escaladas(a, b) ||
      ordenSeveridad_(a.severidad) - ordenSeveridad_(b.severidad) || new Date(a.recibida_en) - new Date(b.recibida_en));
    const enAtencion = abiertas.filter((a) => a.estatus === 'en_atencion' &&
      (puede_(usuario, 'supervisar') || a.asignado_a === usuario.login)).sort(escaladas);
    // Lo que atienden los compañeros de su estación y de su grupo de apoyo (solo para ver y dejar notas)
    const companeros = puede_(usuario, 'supervisar') ? [] : abiertas.filter((a) => a.estatus === 'en_atencion' && a.asignado_a !== usuario.login)
      .sort((a, b) => new Date(a.tomada_en) - new Date(b.tomada_en));

    // Para el ticket: circuitos de la unidad (Samsara; prestadas tienen 2+) y tipo de incidencia sugerido
    if (enAtencion.length) {
      const K = (s) => CatalogoService.clave(s);
      const porAsset = {}, porEco = {};
      DB.table('unidades').where((u) => u.activo !== false).forEach((u) => {
        if (u.samsara_asset_id) porAsset[String(u.samsara_asset_id)] = u;
        porEco[K(u.economico)] = u;
      });
      const tipos = CatalogoService.tipos(true);
      enAtencion.forEach((a) => {
        const u = (a.samsara_asset_id && porAsset[String(a.samsara_asset_id)]) || porEco[K(a.unidad_id)];
        const ids = u ? String(u.circuitos_ids || u.circuito_id || '').split(';').filter(Boolean) : [];
        a.circuitos_unidad = ids;
        a.tipo_sugerido = a.tipo_id || CatalogoService.tipoSugerido(a, tipos);
      });
    }

    const ahora = new Date();
    // Escalados primero (destacados), luego por vencimiento del SLA
    const vence = (t) => (t.sla_escalamiento_en ? new Date(t.sla_escalamiento_en).getTime() : 8.64e15);   // Seguridad Vial: sin SLA, al final
    const todos = DB.table('tickets').all();
    // Los nuevos nacen cerrados: aquí solo quedan los del flujo anterior
    const tickets = todos.filter((t) => t.estatus !== 'cerrado' && ver(t))
      .map((t) => Object.assign({}, t, TicketService.estadoSla(t, ahora), { bandeja: bandejaDe_(t), falta_correo: TicketService.faltaCorreo_(t) }))
      .sort((a, b) => (b.escalado_en ? 1 : 0) - (a.escalado_en ? 1 : 0) || vence(a) - vence(b) || new Date(a.creado_en) - new Date(b.creado_en));

    // Correos que no salieron y cambios sin enviar. También los de quien lo creó, aunque hoy trabaje en otra estación
    const propio = (t) => !bandejaFiltro && !estacionFiltro && t.monitorista === usuario.login && bandejas.indexOf(bandejaDe_(t)) !== -1;
    const envios = todos.filter((t) => TicketService.porEnviar_(t, ahora) && (ver(t) || propio(t)))
      .map((t) => ({ id: t.id, folio: t.folio, unidad_id: t.unidad_id, tipo_evento: t.tipo_evento || t.categoria, monitorista: t.monitorista, creado_en: t.creado_en, bandeja: bandejaDe_(t),
        falta_correo: TicketService.faltaCorreo_(t), envio_error: t.envio_error || '', pendiente: t.pendiente || '', enviado: !!t.enviado_en }))
      .sort((a, b) => (b.falta_correo ? 1 : 0) - (a.falta_correo ? 1 : 0) || new Date(a.creado_en) - new Date(b.creado_en));

    // Para el formulario del ticket: datos previos de la unidad y evidencias ya subidas
    const previosTodos = enAtencion.length ? ultimosDatosPorUnidad_() : {};
    const previos = {};
    enAtencion.forEach((a) => { if (previosTodos[a.unidad_id]) previos[a.unidad_id] = previosTodos[a.unidad_id]; });
    const evidencias = {};
    if (enAtencion.length) {
      const ids = {};
      enAtencion.forEach((a) => { ids[a.id] = true; });
      DB.table('evidencias').where((e) => ids[e.alarma_id] && e.estado !== 'subiendo' && e.retirada !== true && !e.borrador_de).forEach((e) => {
        (evidencias[e.alarma_id] = evidencias[e.alarma_id] || []).push({ id: e.id, tipo: e.tipo, nombre: e.nombre, tamano: Number(e.tamano) || 0 });
      });
    }

    return {
      nuevas: nuevas, enAtencion: enAtencion, companeros: companeros, mi_estacion: usuario.estacion_id || '', tickets: tickets, envios: envios, dias_envios: CONFIG.TICKETS.DIAS_CORRECCION, previos: previos, evidencias: evidencias,
      correcciones: TicketVersionService.solicitudesDe(usuario),
      maxFotos: CONFIG.EVIDENCIAS.MAX_FOTOS,
      sonidos_evento: SonidosService.listar().filter((r) => r.activo !== false),
      limites: { maxPdfs: CONFIG.EVIDENCIAS.MAX_PDFS, maxVideos: CONFIG.EVIDENCIAS.MAX_VIDEOS, mbArchivo: CONFIG.EVIDENCIAS.MAX_MB_ARCHIVO, mbTicket: CONFIG.EVIDENCIAS.MAX_MB_TICKET },
      estaciones: DB.table('estaciones').where((e) => e.activa !== false),
      categorias: Object.keys(CONFIG.CATEGORIAS).map((c) => ({ nombre: c, areas: CONFIG.CATEGORIAS[c].areas })),
      areas: DB.table('areas').where((a) => a.activa !== false).map((a) => a.nombre),
      zonas: CONFIG.ZONAS, resultadosDescarte: CONFIG.RESULTADOS_DESCARTE, resultadosSV: CONFIG.RESULTADOS_REVISION_SV,
      bandejas: mias, bandeja: bandejas.length === 1 ? bandejas[0] : '', nombresBandeja: CONFIG.BANDEJAS,
      metaTicketMin: CONFIG.SLA.TICKET_META_MIN,
      sync: { ultima: Parametros.get('samsara_ultima_sync'), error: Parametros.get('samsara_ultimo_error') },
      // Para reasignar: monitoristas en turno ahora y analistas de Seguridad Vial activos
      usuarios: puede_(usuario, 'supervisar') ? DB.table('turnos').where((t) => t.estatus === 'activo')
        .map((t) => ({ login: t.usuario, estacion_id: t.estacion_id, bandeja: 'monitoreo' }))
        .concat(DB.table('usuarios').where((u) => u.activo !== false && u.acceso !== false && PerfilService.esAnalistaSV(u))
          .map((u) => ({ login: u.usuario, estacion_id: '', bandeja: 'seguridad_vial' }))) : [],
      ahora: ahora,
    };
  },

  /** Tomar una alarma nueva. Atómico: si otro la tomó primero, falla. */
  tomar: function (alarmaId, usuario) {
    const a = DB.table('alarmas').find(alarmaId);
    if (!a) throw new Error('Alarma no encontrada.');
    if (!puedeVer_(usuario, a)) throw new Error(bandejaDe_(a) === 'seguridad_vial' || bandejasDeUsuario_(usuario).indexOf('monitoreo') === -1
      ? 'La alarma es de otra área.' : 'La alarma pertenece a otra estación.');
    const ahora = new Date(), inicio = this.inicio_(a, ahora);
    const r = DB.table('alarmas').updateIf(alarmaId, (x) => x.estatus === 'nueva', (x) => Object.assign({
      estatus: 'en_atencion', asignado_a: usuario.login, tomada_en: ahora,
    }, x.atencion_desde ? {} : inicio, this.estacionAlTomar_(x, usuario.estacion_id)));
    if (!r) throw new Error('La alarma ya fue tomada por otro monitorista.');
    bitacora_(alarmaId, null, usuario.login, 'tomar', '');
    return r;
  },

  // ---------- Atención y SLA ----------
  /**
   * Plazos desde que se tomó: primera nota y generar el ticket. Si el tipo tiene sus propios plazos, se usan.
   * Si no, los generales; mientras no se indique zona segura, se usa el de alto riesgo. Seguridad Vial: ninguno.
   */
  plazos_: function (a, desde, zona) {
    if (bandejaDe_(a) === 'seguridad_vial') return {};
    const tipos = CatalogoService.tipos(true);
    const id = a.tipo_id || CatalogoService.tipoSugerido(a, tipos);
    const t = tipos.filter((x) => x.id === id)[0] || {};
    return TicketService.calcularSla(desde, zona === 'segura' ? 'segura' : 'alta', desde, { primerMin: t.sla_primer_estatus_min, escalMin: t.sla_escalamiento_min });
  },
  inicio_: function (a, ahora) { return Object.assign({ atencion_desde: ahora }, this.plazos_(a, ahora, a.zona_riesgo)); },

  /** Notas que todavía no son de un ticket: se agregan al generarlo. */
  notas_: function (alarmaId) {
    return DB.table('seguimientos').where((s) => s.alarma_id === alarmaId && !s.ticket_id && s.accion === 'nota')
      .sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en));
  },
  /** Solo quien atiende la alarma o supervisión. */
  enAtencion_: function (alarmaId, usuario) {
    const a = this.verificarAcceso_(alarmaId, usuario);
    if (a.estatus !== 'en_atencion') throw new Error('La alarma ya no está en atención. Actualiza la pantalla.');
    if (!this.esResponsable_(a, usuario)) throw new Error('La alarma está asignada a ' + a.asignado_a + '.');
    return a;
  },
  /** Lo guardado mientras se atiende: notas, evidencias y zona. */
  atencion: function (alarmaId, usuario) {
    const a = this.enAtencion_(alarmaId, usuario);
    return {
      id: a.id, zona_riesgo: a.zona_riesgo || '', escalada: !!a.escalada_en,
      notas: this.notas_(a.id).map((n) => ({ id: n.id, usuario: n.usuario, nota: n.nota, creado_en: n.creado_en })),
      evidencias: EvidenciaService.deAlarma(a.id).map((e) => ({ id: e.id, tipo: e.tipo, nombre: e.nombre, tamano: Number(e.tamano) || 0,
        puede_quitar: puede_(usuario, 'supervisar') || e.subido_por === usuario.login })),
    };
  },
  /** Guarda el avance: datos = { nota, zona_riesgo }, los dos opcionales. Las evidencias se suben antes. Con amenaza inmediata se escala. */
  guardarAtencion: function (alarmaId, datos, usuario) {
    datos = datos || {};
    const a = this.enAtencion_(alarmaId, usuario);
    const nota = String(datos.nota || '').trim(), zona = datos.zona_riesgo === undefined ? String(a.zona_riesgo || '') : String(datos.zona_riesgo || '');
    if (nota.length > CONFIG.TICKETS.MAX_TEXTO) throw new Error('La nota tiene más de ' + CONFIG.TICKETS.MAX_TEXTO + ' caracteres.');
    if (zona && (bandejaDe_(a) === 'seguridad_vial' || CONFIG.ZONAS.indexOf(zona) === -1)) throw new Error('La zona de riesgo no es válida.');
    if (zona !== String(a.zona_riesgo || '')) {
      const plazo = a.atencion_desde ? { sla_escalamiento_en: this.plazos_(a, a.atencion_desde, zona).sla_escalamiento_en } : {};
      const r = DB.table('alarmas').updateIf(alarmaId, (x) => x.estatus === 'en_atencion' && this.esResponsable_(x, usuario), Object.assign({ zona_riesgo: zona }, plazo));
      if (!r) throw new Error('La alarma ya no está en atención. Actualiza la pantalla.');
      bitacora_(alarmaId, '', usuario.login, 'zona_alarma', zona || 'sin indicar');
    }
    const escalada = zona === 'amenaza_inmediata' && !!this.escalar(alarmaId, 'Amenaza inmediata', usuario.login);
    if (nota) this.agregarNota(alarmaId, '', nota, usuario);
    return { escalada: escalada };
  },
  /** Marca la alarma como escalada para quien la atiende y supervisión. No manda correo: sale al generar el ticket, si su lista manda copia. */
  escalar: function (alarmaId, motivo, quien) {
    const r = DB.table('alarmas').updateIf(alarmaId, (x) => ['nueva', 'en_atencion'].indexOf(x.estatus) !== -1 && !x.escalada_en && bandejaDe_(x) !== 'seguridad_vial',
      { escalada_en: new Date() });
    if (r) bitacora_(alarmaId, '', quien, 'escalar_alarma', motivo);
    return r;
  },
  escalarManual: function (alarmaId, motivo, usuario) {
    const a = this.enAtencion_(alarmaId, usuario), texto = String(motivo || '').trim();
    if (bandejaDe_(a) === 'seguridad_vial') throw new Error('Las alarmas de Seguridad Vial no se escalan.');
    if (!texto) throw new Error('Escribe el motivo del escalamiento.');
    const r = this.escalar(alarmaId, texto.slice(0, CONFIG.TICKETS.MAX_TEXTO), usuario.login);
    if (!r) throw new Error('La alarma ya está escalada.');
    return r;
  },
  /** Job: escala las alarmas que se tomaron y pasaron su plazo, aunque hayan regresado a Nuevas por un cambio de turno. */
  revisarSla: function () {
    const ahora = Date.now();
    const vencidas = DB.table('alarmas').where((a) => ['nueva', 'en_atencion'].indexOf(a.estatus) !== -1 && !a.escalada_en && a.sla_escalamiento_en &&
      ahora > new Date(a.sla_escalamiento_en).getTime());
    return vencidas.filter((a) => this.escalar(a.id, 'Se venció el plazo para generar el ticket', 'sistema')).length;
  },

  /** Cierra sin ticket: falso positivo, sin novedad o duplicada (Seguridad Vial: sin conducta de riesgo, etc.). */
  descartar: function (alarmaId, resultado, nota, usuario) {
    const al = DB.table('alarmas').find(alarmaId);
    if (!al) throw new Error('Alarma no encontrada.');
    const validos = bandejaDe_(al) === 'seguridad_vial' ? CONFIG.RESULTADOS_REVISION_SV : CONFIG.RESULTADOS_DESCARTE;
    if (validos.indexOf(resultado) === -1) throw new Error('Resultado inválido.');
    if (!nota) throw new Error('Describe cómo se validó la alarma.');
    const r = DB.table('alarmas').updateIf(alarmaId, (x) => x.estatus === 'en_atencion' && this.esResponsable_(x, usuario), {
      estatus: 'descartada', resultado: resultado, cerrada_en: new Date(), notas: nota,
    });
    if (!r) throw new Error('Solo quien atiende la alarma (o un supervisor) puede descartarla.');
    bitacora_(alarmaId, null, usuario.login, 'descartar', resultado + ': ' + nota);
    return r;
  },

  /** Alarma reportada por llamada/radio: entra ya tomada por quien la registra. */
  registrarManual: function (datos, usuario) {
    // Modelo nuevo: tipo de incidencia del catálogo (tipo_id). Anterior: categoría de CONFIG.
    let categoria, tipoEvento, severidad;
    if (datos.tipo_id) {
      const tipo = CatalogoService.tipos(false).filter((t) => t.id === datos.tipo_id)[0];
      if (!tipo || tipo.activo === false) throw new Error('Tipo de incidencia inválido.');
      categoria = tipo.nombre; tipoEvento = datos.tipo_evento || tipo.nombre; severidad = tipo.severidad || 'media';
    } else {
      const cat = CONFIG.CATEGORIAS[datos.categoria];
      if (!cat) throw new Error('Categoría inválida.');
      categoria = datos.categoria; tipoEvento = datos.tipo_evento || datos.categoria; severidad = cat.severidad;
    }
    if (!datos.unidad) throw new Error('La unidad es obligatoria.');
    const unidad = buscarUnidad_(DB.table('unidades').all(), null, datos.unidad);
    const ahora = new Date();
    const mias = bandejasDeUsuario_(usuario);
    const bandeja = mias.length === 1 ? mias[0] : (datos.bandeja && mias.indexOf(datos.bandeja) !== -1 ? datos.bandeja : 'monitoreo');
    const coords = datos.coordenadas === undefined ? { lat: datos.lat || '', lng: datos.lng || '' } : coordenadas_(datos.coordenadas);
    const nota = String(datos.nota || '').trim();
    const nueva = {
      bandeja: bandeja,
      origen: 'manual', unidad_id: unidad ? unidad.economico : String(datos.unidad).trim().toUpperCase(),
      samsara_asset_id: unidad ? (unidad.samsara_asset_id || '') : '',
      estacion_id: unidad ? unidad.estacion_id : (usuario.estacion_id || ''),
      operador: datos.operador || (unidad ? unidad.operador : ''),
      categoria: categoria, tipo_evento: tipoEvento, severidad: severidad,
      lat: coords.lat, lng: coords.lng, direccion: datos.direccion || '',
      recibida_en: ahora, estatus: 'en_atencion', asignado_a: usuario.login, tomada_en: ahora, notas: nota,
    };
    const plazos = this.inicio_(Object.assign({ tipo_id: bandeja === 'monitoreo' ? datos.tipo_id || '' : '' }, nueva), ahora);
    const a = DB.table('alarmas').insert(Object.assign(nueva, plazos));
    bitacora_(a.id, null, usuario.login, 'registrar_manual', '');
    if (nota) bitacora_(a.id, null, usuario.login, 'nota', nota);   // también pasa al ticket; la primera nota de la atención es la siguiente
    return a;
  },

  reasignar: function (alarmaId, login, usuario) {
    if (!puede_(usuario, 'supervisar')) throw new Error('Solo supervisión puede reasignar.');
    const al = DB.table('alarmas').find(alarmaId);
    if (!al) throw new Error('Alarma no encontrada.');
    if (!puedeVer_(usuario, al)) throw new Error('La alarma es de otra área.');
    if (bandejaDe_(al) === 'seguridad_vial') {
      // Seguridad Vial no tiene turnos: cualquier analista activo
      const dest = DB.table('usuarios').where((u) => u.usuario === login && u.activo !== false && u.acceso !== false)[0];
      if (!dest || !PerfilService.esAnalistaSV(dest)) throw new Error(login + ' no es analista de Seguridad Vial.');
    }
    let estacionDestino = '';
    if (bandejaDe_(al) !== 'seguridad_vial') {
      const turno = DB.table('turnos').where((t) => t.estatus === 'activo' && t.usuario === login)[0];
      if (!turno) throw new Error(login + ' no tiene un turno activo.');
      estacionDestino = turno.estacion_id;
    }
    const ahora = new Date(), inicio = this.inicio_(al, ahora);
    // Las que ya se atendían antes de este cambio siguen sin SLA
    const r = DB.table('alarmas').updateIf(alarmaId, (x) => ['nueva', 'en_atencion'].indexOf(x.estatus) !== -1, (x) => Object.assign({
      estatus: 'en_atencion', asignado_a: login, tomada_en: x.tomada_en || ahora,
    }, x.atencion_desde || x.estatus === 'en_atencion' ? {} : inicio, this.estacionAlTomar_(x, estacionDestino)));
    if (!r) throw new Error('La alarma ya no está abierta.');
    bitacora_(alarmaId, null, usuario.login, 'reasignar', 'a ' + login);
    return r;
  },

  agregarNota: function (alarmaId, ticketId, nota, usuario) {
    if (!nota) throw new Error('La nota está vacía.');
    // Solo en alarmas que el usuario puede ver, y el ticket debe ser el de esa alarma (no se escriben notas en registros ajenos).
    const a = this.verificarAcceso_(alarmaId, usuario);
    if (ticketId) {
      const t = DB.table('tickets').find(ticketId);
      if (!t || String(t.alarma_id) !== String(alarmaId)) throw new Error('El ticket no corresponde a esa alarma.');
    } else if (a.ticket_id) throw new Error('Esta alarma ya tiene ticket. Agrega la información desde Reportes → Más → Corregir o dar seguimiento.');
    bitacora_(alarmaId, ticketId, usuario.login, 'nota', nota);
    // La primera nota de la atención cuenta como primer estatus
    if (a.atencion_desde && !a.primer_estatus_en && !a.ticket_id) {
      DB.table('alarmas').updateIf(alarmaId, (x) => !x.primer_estatus_en && ['nueva', 'en_atencion'].indexOf(x.estatus) !== -1, { primer_estatus_en: new Date() });
    }
    return true;
  },

  /** Lanza error si la alarma no existe o el usuario no puede verla (otra estación u otra área). */
  verificarAcceso_: function (alarmaId, usuario) {
    const a = DB.table('alarmas').find(alarmaId);
    if (!a) throw new Error('Alarma no encontrada.');
    if (usuario && !puedeVer_(usuario, a)) throw new Error(bandejaDe_(a) === 'seguridad_vial' ? 'La alarma es de otra área.' : 'La alarma pertenece a otra estación.');
    return a;
  },

  historial: function (alarmaId, usuario) {
    this.verificarAcceso_(alarmaId, usuario);
    return DB.table('seguimientos').where((s) => s.alarma_id === alarmaId)
      .sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en));
  },

  /** Alarma que ven varias estaciones: se queda con la estación de quien la toma (o la primera de la lista). */
  estacionAlTomar_: function (alarma, estacionId) {
    const lista = estacionesDe_(alarma);
    if (!lista.length || alarma.estacion_id) return {};
    // La de quien la toma; si no está en la lista, la de su grupo de apoyo que sí esté; si no, la primera
    const propia = estacionesDelGrupo_(estacionId).filter((e) => lista.indexOf(e) !== -1)[0];
    return { estacion_id: propia || lista[0] };
  },

  esResponsable_: function (alarma, usuario) {
    return puede_(usuario, 'supervisar') || alarma.asignado_a === usuario.login;
  },
};
