/**
 * Tickets de incidencia. La atención (SLA, notas y escalamiento) es de la alarma: ver AlarmaService.
 * El ticket se genera al terminar de atenderla y nace CERRADO. Los cambios se hacen después con TicketVersionService.
 *
 * Flujo anterior (tickets sin atencion_desde): abierto -> en_seguimiento -> (escalado) -> cerrado. Primer estatus, escalar,
 * cerrar y revisarSla solo se usan para terminar los que siguen abiertos.
 */
const TicketService = {
  /**
   * Vencimientos SLA a partir de `desde`: cuando se tomó la alarma o, en el flujo anterior, cuando se envió el ticket.
   * por = { primerMin, escalMin, inmediato } del tipo de incidencia (si el Admin los definió).
   */
  calcularSla: function (desde, zonaRiesgo, ahora, por) {
    por = por || {};
    const base = new Date(desde || ahora).getTime();
    let escMin = CONFIG.SLA.ESCALAMIENTO_ZONA_SEGURA_MIN;
    if (zonaRiesgo === 'alta') escMin = CONFIG.SLA.ESCALAMIENTO_ALTO_RIESGO_MIN;
    if (Number(por.escalMin) > 0) escMin = Number(por.escalMin);
    const primerMin = Number(por.primerMin) > 0 ? Number(por.primerMin) : CONFIG.SLA.PRIMER_ESTATUS_MIN;
    const inmediato = zonaRiesgo === 'amenaza_inmediata' || por.inmediato === true;
    return {
      sla_primer_estatus_en: new Date(base + primerMin * 60000),
      sla_escalamiento_en: inmediato ? new Date(ahora) : new Date(base + escMin * 60000),
    };
  },

  /**
   * Destinatarios y datos de clasificación de un ticket.
   *  - Modelo nuevo (form.tipo_id): tipo de incidencia + circuito -> lista(s). Sin correos, queda como solo ticket.
   *  - Modelo anterior (form.categoria): categoría -> áreas (tickets creados antes del cambio).
   * El modo (correo | ticket) sale de la regla de envío; `base` lo fija (el usuario eligió enviarlo o ya se envió).
   */
  clasificar_: function (form, alarma, base) {
    if (form.tipo_id) {
      const tipo = DB.table('tipos_incidencia').find(form.tipo_id);
      if (!tipo || tipo.activo === false || CatalogoService.esSV_(tipo)) throw new Error('Selecciona el tipo de incidencia.');
      const circ = form.circuito_id ? DB.table('circuitos').find(form.circuito_id) : null;
      if (!circ || circ.activo === false) throw new Error('Selecciona el circuito de la unidad.');
      const dest = DistribucionService.destino({ tipo_id: tipo.id, circuito_id: circ.id, zona_riesgo: form.zona_riesgo, base: base });
      return {
        modo: dest.modo, regla: dest.regla || 'correo',
        destinatarios: dest.correos, descripcionDestino: dest.listas.join(', '),
        sla: { primerMin: tipo.sla_primer_estatus_min, escalMin: tipo.sla_escalamiento_min, inmediato: tipo.escalamiento_inmediato === true },
        campos: {
          categoria: tipo.nombre, tipo_evento: tipo.nombre, tipo_id: tipo.id, clasificacion: tipo.clasificacion || 'Incidencia',
          severidad: tipo.severidad || '', circuito_id: circ.id, circuito: circ.nombre,
          listas: dest.listas.join(', '), respaldo: dest.respaldo === true, areas: '',
        },
      };
    }
    const cat = CONFIG.CATEGORIAS[form.categoria];
    if (!cat) throw new Error('Selecciona una categoría válida.');
    const areas = cat.areas.concat((form.areas_extra || []).filter((a) => cat.areas.indexOf(a) === -1));
    return {
      modo: 'correo', regla: 'correo', destinatarios: this.resolverDestinatarios(areas), descripcionDestino: areas.join(', ') + ' (hoja "areas")', sla: {},
      campos: { categoria: form.categoria, tipo_evento: form.tipo_evento || alarma.tipo_evento, areas: areas.join(', '),
        circuito: String(form.circuito || '').trim().slice(0, 200) },
    };
  },

  /** Conducta de Seguridad Vial + circuito: mismas listas y reglas que Monitoreo, sin SLA ni zona de riesgo. */
  clasificarSV_: function (form, base) {
    const tipo = form.tipo_id ? DB.table('tipos_incidencia').find(form.tipo_id) : null;
    if (!tipo || tipo.activo === false || !CatalogoService.esSV_(tipo)) throw new Error('Selecciona la conducta.');
    const circ = form.circuito_id ? DB.table('circuitos').find(form.circuito_id) : null;
    if (!circ || circ.activo === false) throw new Error('Selecciona el circuito de la unidad.');
    const dest = DistribucionService.destinoSV({ tipo_id: tipo.id, circuito_id: circ.id, base: base });
    return { dest: dest, campos: { tipo_evento: tipo.nombre, tipo_id: tipo.id, circuito_id: circ.id, circuito: circ.nombre, listas: dest.listas.join(', '), respaldo: false } };
  },
  /** Destino de un ticket ya creado, de Monitoreo o de Seguridad Vial. */
  destinoDe_: function (t, base) {
    const q = { tipo_id: t.tipo_id, circuito_id: t.circuito_id, zona_riesgo: t.zona_riesgo, base: base };
    return bandejaDe_(t) === 'seguridad_vial' ? DistribucionService.destinoSV(q) : DistribucionService.destino(q);
  },
  /** Correos actuales de un ticket ya creado (para reenviar, corregir o escalar). */
  destinatariosDe_: function (t) {
    if (bandejaDe_(t) === 'seguridad_vial' || (t.tipo_id && t.circuito_id)) return this.destinoDe_(t, this.modo_(t)).correos;
    return this.resolverDestinatarios(String(t.areas || '').split(/,\s*/).filter(Boolean));
  },

  modo_: function (t) { return t.modo_envio === 'ticket' ? 'ticket' : 'correo'; },
  /** El primer correo no salió (o la copia de quien lo pidió por excepción): se puede reenviar. */
  faltaCorreo_: function (t) {
    if (this.modo_(t) === 'ticket') return !t.enviado_en && !!t.envio_error;
    return !t.enviado_en || !!(t.envio_error && t.correo_en);   // pasó a correo después de mandar copias y el correo falló
  },
  /** Ya cerrado, con un correo que no salió (flujo nuevo) o con cambios sin enviar de los últimos días. Los demás siguen en Reportes. */
  porEnviar_: function (t, ahora) {
    if (t.estatus !== 'cerrado') return false;
    if (t.atencion_desde && this.faltaCorreo_(t)) return true;
    if (!t.enviado_en || !t.pendiente) return false;
    const hasta = t.pendiente_en ? new Date(t.pendiente_en).getTime() + CONFIG.TICKETS.DIAS_CORRECCION * 864e5 : TicketVersionService.limite_(t).getTime();
    return new Date(ahora).getTime() <= hasta;
  },
  /** Notas de la alarma que pasan al ticket. form.notas y form.notas_internas: las que revisó el usuario (las internas no pasan). Sin ellas, pasan todas. */
  notasPara_: function (alarma, form) {
    const todas = AlarmaService.notas_(alarma.id).map((n) => n.id);
    if (!Array.isArray(form.notas)) return todas;
    const internas = Array.isArray(form.notas_internas) ? form.notas_internas : [];
    if (todas.some((id) => form.notas.indexOf(id) === -1 && internas.indexOf(id) === -1)) {
      throw new Error('NOTAS: Se agregó una nota mientras llenabas el ticket. Revísala y vuelve a guardar.');
    }
    return todas.filter((id) => form.notas.indexOf(id) !== -1 && internas.indexOf(id) === -1);
  },
  /** El ticket nace cerrado: termina la atención. */
  alCerrar_: function (alarma, ahora, usuario) {
    return { estatus: 'cerrado', cerrado_en: ahora, cerrado_por: usuario.login, atencion_desde: alarma.atencion_desde || alarma.tomada_en || ahora,
      sla_primer_estatus_en: '', sla_escalamiento_en: '' };
  },
  /** Cierra la alarma y pasa al ticket sus evidencias y las notas elegidas. */
  terminarAtencion_: function (alarma, ticket, notas, ahora) {
    DB.table('alarmas').update(alarma.id, { ticket_id: ticket.id, estatus: 'cerrada', cerrada_en: ahora, resultado: 'Ticket generado' });
    EvidenciaService.vincular(alarma.id, ticket.id);
    const cambios = {};
    notas.forEach((id) => { cambios[id] = { ticket_id: ticket.id }; });
    if (notas.length) DB.table('seguimientos').updateMany(cambios);
  },
  slaDe_: function (t, ahora) {
    if (bandejaDe_(t) === 'seguridad_vial') return {};
    const tipo = (t.tipo_id && DB.table('tipos_incidencia').find(t.tipo_id)) || {};
    return this.calcularSla(ahora, t.zona_riesgo, ahora, { primerMin: tipo.sla_primer_estatus_min, escalMin: tipo.sla_escalamiento_min, inmediato: tipo.escalamiento_inmediato === true });
  },
  /** Primer correo de un ticket. Si falla, queda el error en el ticket para reenviarlo. */
  primerCorreo_: function (ticket, alarma, destinatarios, usuario, falta) {
    let paquete;
    let t;
    try {
      if (!destinatarios.length) throw new Error(falta);
      paquete = NotificationService.enviarTicket(ticket, alarma, destinatarios, usuario) || {};
      t = DB.table('tickets').update(ticket.id, { enviado_en: ticket.enviado_en || new Date(), envio_error: '' });
    } catch (e) {
      return DB.table('tickets').update(ticket.id, { envio_error: e.message });
    }
    return TicketVersionService.trasEnvio(t, 'inicial', destinatarios, paquete, usuario.login);
  },

  /** Estado SLA calculado para mostrar en consola. */
  estadoSla: function (t, ahora) {
    if (bandejaDe_(t) === 'seguridad_vial' || !t.sla_escalamiento_en) return { sla: 'sin_sla' };   // Seguridad Vial no tiene SLA
    const now = new Date(ahora).getTime();
    let sla = 'en_tiempo';
    if (!t.primer_estatus_en && now > new Date(t.sla_primer_estatus_en).getTime()) sla = 'primer_estatus_vencido';
    if (now > new Date(t.sla_escalamiento_en).getTime()) sla = 'escalar';
    if (t.escalado_en) sla = 'escalado';
    return { sla: sla };
  },

  /** Horario que eligió el monitorista al iniciar turno; si no tiene, el turno de 8 h de la hora del evento. */
  turnoDelMonitorista_: function (usuario, ocurrencia) {
    const t = usuario && usuario.turno_id ? DB.table('turnos').find(usuario.turno_id) : null;
    return t ? TurnoService.nombreHorario(t.turno) : TurnoService.turnoDeHora(ocurrencia).nombre;
  },

  generarFolio: function (fecha, prefijo) {
    const dia = Utilities.formatDate(fecha, CONFIG_TZ_(), 'yyyyMMdd');
    const sv = prefijo === CONFIG.FOLIO_PREFIJO_SV;
    const n = Parametros.siguiente((sv ? 'folio_sv_' : 'folio_') + dia);
    return (prefijo || CONFIG.FOLIO_PREFIJO) + '-' + dia + '-' + String(n).padStart(4, '0');
  },

  /** Correos de destino a partir de las áreas (hoja `areas`). */
  resolverDestinatarios: function (areas) {
    const catalogo = DB.table('areas').all();
    const emails = [];
    areas.forEach((nombre) => {
      const a = catalogo.find((x) => x.activa !== false && String(x.nombre).toLowerCase() === String(nombre).toLowerCase());
      String((a && a.emails) || '').split(/[,;\s]+/).filter(Boolean).forEach((e) => { if (emails.indexOf(e) === -1) emails.push(e); });
    });
    return DistribucionService.vigentes(emails);
  },

  /**
   * Botón "Generar ticket": crea el ticket de una alarma en atención, lo envía si le toca correo y termina la atención.
   * form = { tipo_id, circuito_id, zona_riesgo, descripcion, acciones, contacto_operador,
   *          operador, remolque1, remolque2, dolly, ruta, operacion, cliente, supervisor, lugar }
   *        coordenadas: "(20.953337, -89.702245)"; si no viene, se usan las de la alarma. notas y notas_internas: ver notasPara_
   *        (modelo anterior: categoria, tipo_evento, areas_extra[], circuito en lugar de tipo_id/circuito_id)
   * enviar_correo: true = enviarlo también por correo aunque la regla sea Solo ticket.
   * Las evidencias (fotos) se suben antes con EvidenciaService.subir y aquí se ligan al ticket.
   * Lo escrito en cliente, supervisor, conductor, remolques, dolly y ruta que no exista en su catálogo
   * se agrega como "Por validar" (devuelto en ticket.por_validar).
   */
  enviar: function (alarmaId, form, usuario) {
    const alarma = DB.table('alarmas').find(alarmaId);
    if (!alarma) throw new Error('Alarma no encontrada.');
    if (alarma.ticket_id) throw new Error('Esta alarma ya tiene ticket.');
    if (alarma.estatus !== 'en_atencion') throw new Error('Primero toma la alarma.');
    if (!AlarmaService.esResponsable_(alarma, usuario)) throw new Error('La alarma está asignada a ' + alarma.asignado_a + '.');
    if (!puedeVer_(usuario, alarma)) throw new Error('La alarma es de otra área.');
    if (bandejaDe_(alarma) === 'seguridad_vial') return this.enviarSeguridadVial_(alarma, form, usuario);
    if (form.enviar_correo === true && DepartamentoService.activo()) form = Object.assign({}, form, { enviar_correo: false });   // después se envía a los correos que elija
    const cls = this.clasificar_(form, alarma, form.enviar_correo === true ? 'correo' : '');
    const solo = cls.modo === 'ticket';
    if (CONFIG.ZONAS.indexOf(form.zona_riesgo) === -1) throw new Error('Selecciona la zona de riesgo.');
    if (!form.descripcion || String(form.descripcion).trim().length < 10) throw new Error('Describe la incidencia (mínimo 10 caracteres).');

    const destinatarios = cls.destinatarios;
    const ahora = new Date();
    const coords = coordenadasDe_(form.coordenadas, alarma);
    const notas = this.notasPara_(alarma, form);
    const inmediato = form.zona_riesgo === 'amenaza_inmediata' || cls.sla.inmediato === true;

    // Reservar la alarma antes de crear el ticket (evita dobles tickets por doble clic).
    const reservada = DB.table('alarmas').updateIf(alarmaId, (x) => x.estatus === 'en_atencion' && !x.ticket_id, { estatus: 'seguimiento', categoria: cls.campos.categoria });
    if (!reservada) throw new Error('Esta alarma ya tiene ticket.');

    const ocurrencia = alarma.recibida_en ? new Date(alarma.recibida_en) : ahora;
    const txt = (k) => String(form[k] || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const mayus = (k) => txt(k).toUpperCase();
    let ticket = DB.table('tickets').insert(Object.assign({
      folio: this.generarFolio(ahora), alarma_id: alarma.id, estacion_id: alarma.estacion_id,
      monitorista: usuario.login, unidad_id: alarma.unidad_id, operador: (form.tipo_id ? mayus('operador') : txt('operador')) || alarma.operador || '',
      zona_riesgo: form.zona_riesgo,
      descripcion: form.descripcion, acciones: form.acciones || '', contacto_operador: form.contacto_operador || '',
      destinatarios: destinatarios.join(', '), lat: coords.lat, lng: coords.lng,
      creado_en: ahora, escalado_en: reservada.escalada_en || (inmediato ? ahora : ''),
      modo_envio: cls.modo, correo_en: form.enviar_correo === true && cls.regla === 'ticket' ? ahora : '',
      // Campos de las plantillas de correo/reporte
      fecha_ocurrencia: ocurrencia, semana: semanaIso_(ocurrencia), turno: this.turnoDelMonitorista_(usuario, ocurrencia),
      remolque1: mayus('remolque1'), remolque2: mayus('remolque2'), dolly: mayus('dolly'), ruta: mayus('ruta'),
      operacion: mayus('operacion'), cliente: mayus('cliente'), supervisor: mayus('supervisor'), lugar: txt('lugar') || alarma.direccion || '',
    }, cls.campos, this.alCerrar_(reservada, ahora, usuario)));
    this.terminarAtencion_(alarma, ticket, notas, ahora);

    // Catálogos: lo escrito que no existe queda "Por validar"
    const porValidar = [];
    if (form.tipo_id) {
      const existentes = DB.table('catalogos').all();
      [['cliente', ticket.cliente], ['operacion', ticket.operacion], ['supervisor', ticket.supervisor], ['conductor', ticket.operador],
       ['remolque', ticket.remolque1], ['remolque', ticket.remolque2], ['dolly', ticket.dolly], ['ruta', ticket.ruta]]
        .forEach((p) => {
          if (CatalogoService.registrarSiNuevo(p[0], p[1], ticket.circuito_id, usuario.login, existentes)) porValidar.push(p[0] + ': ' + p[1]);
        });
      if (porValidar.length) bitacora_(alarma.id, ticket.id, usuario.login, 'por_validar', porValidar.join(' · '));
    }

    ticket = TicketVersionService.original(ticket);
    // En Solo ticket, el correo solo va a quien lo pidió por excepción (puede no haber nadie)
    if (!solo || destinatarios.length) ticket = this.primerCorreo_(ticket, alarma, destinatarios, usuario, 'Sin correos configurados para: ' + cls.descripcionDestino + '.');
    bitacora_(alarma.id, ticket.id, usuario.login, 'enviar_ticket', ticket.folio + (solo ? ' (Solo ticket' + (destinatarios.length ? ', con ' + destinatarios.length + ' copia(s) por correo' : '') + ')' : '') + ' → ' + (cls.descripcionDestino || 'sin lista') +
      (ticket.respaldo === true ? ' (se usó Respaldo)' : '') +
      (ticket.envio_error ? ' (ERROR envío: ' + ticket.envio_error + ')' : ''));
    return Object.assign({}, ticket, { por_validar: porValidar });
  },

  /**
   * Seguridad Vial: reporte de una conducta de riesgo comprobada (investigación + evidencias + video).
   * Funciona igual que los tickets de Monitoreo: su lista decide qué departamentos lo ven y si se manda copia. Sin SLA ni escalamiento.
   * Sin tipo_id se acepta `conducta` como texto: queda sin circuito, así que los departamentos no lo ven.
   * form = { tipo_id (conducta), circuito_id, descripcion (investigación), acciones (acción con el conductor), operador, supervisor, lugar, url_video, coordenadas, notas, notas_internas }
   */
  enviarSeguridadVial_: function (alarma, form, usuario) {
    const txt = (k, max) => String(form[k] || '').trim().replace(/\s+/g, ' ').slice(0, max || 200);
    const cls = form.tipo_id || form.circuito_id ? this.clasificarSV_(form, '') : null;
    const conducta = cls ? cls.campos.tipo_evento : txt('conducta', 120).toUpperCase();
    if (!conducta) throw new Error('Selecciona la conducta detectada.');
    if (!form.descripcion || String(form.descripcion).trim().length < 10) throw new Error('Describe la investigación (mínimo 10 caracteres).');
    const video = txt('url_video', 500);
    if (video && video.indexOf('https:' + '//') !== 0) throw new Error('El enlace del video debe empezar con https://');
    const dest = cls ? cls.dest : DistribucionService.destinoSV();
    const destinatarios = dest.correos, solo = dest.modo === 'ticket', listas = dest.listas.join(', ');
    const coords = coordenadasDe_(form.coordenadas, alarma);
    const notas = this.notasPara_(alarma, form);
    const ahora = new Date();
    const reservada = DB.table('alarmas').updateIf(alarma.id, (x) => x.estatus === 'en_atencion' && !x.ticket_id, { estatus: 'seguimiento' });
    if (!reservada) throw new Error('Esta alarma ya tiene reporte.');
    const ocurrencia = alarma.recibida_en ? new Date(alarma.recibida_en) : ahora;
    let ticket = DB.table('tickets').insert(Object.assign({
      folio: this.generarFolio(ahora, CONFIG.FOLIO_PREFIJO_SV), alarma_id: alarma.id, estacion_id: alarma.estacion_id || '',
      monitorista: usuario.login, unidad_id: alarma.unidad_id, operador: txt('operador').toUpperCase() || alarma.operador || '',
      categoria: 'SEGURIDAD VIAL', tipo_evento: conducta, clasificacion: 'Seguridad Vial', severidad: alarma.severidad || '',
      zona_riesgo: '', descripcion: form.descripcion, acciones: form.acciones || '', contacto_operador: '',
      destinatarios: destinatarios.join(', '), listas: listas, lat: coords.lat, lng: coords.lng,
      creado_en: ahora, escalado_en: '',
      fecha_ocurrencia: ocurrencia, semana: semanaIso_(ocurrencia), turno: '',
      supervisor: txt('supervisor').toUpperCase(), lugar: txt('lugar') || alarma.direccion || '',
      bandeja: 'seguridad_vial', url_video: video, modo_envio: dest.modo,
    }, cls ? cls.campos : {}, this.alCerrar_(reservada, ahora, usuario)));
    this.terminarAtencion_(alarma, ticket, notas, ahora);
    ticket = TicketVersionService.original(ticket);
    if (!solo) ticket = this.primerCorreo_(ticket, alarma, destinatarios, usuario, 'Su lista no tiene correos.');
    bitacora_(alarma.id, ticket.id, usuario.login, 'enviar_ticket', ticket.folio + ' (Seguridad Vial: ' + conducta + (solo ? ', Solo ticket' : '') + ') → ' + (listas || 'sin lista') +
      (ticket.envio_error ? ' (ERROR envío: ' + ticket.envio_error + ')' : ''));
    return Object.assign({}, ticket, { por_validar: [] });
  },

  /**
   * Reintenta el PRIMER envío de un ticket que falló (p. ej. faltaban correos en una lista), con los datos vigentes.
   * Lo que ya se envió no se reenvía: los cambios salen como Fe de erratas o Seguimiento.
   * conAcceso: TicketVersionService ya revisó el acceso (p. ej. el autor que hoy está en otra estación).
   */
  reenviar: function (ticketId, usuario, conAcceso) {
    if (conAcceso !== true) TicketVersionService.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    return TicketVersionService.conBloqueo_(ticketId, (x) => {
      if (!this.faltaCorreo_(x)) throw new Error(this.modo_(x) === 'ticket' ? 'Este ticket es Solo ticket. Usa "Enviar por correo".' : 'Este ticket ya se envió. Usa "Corregir o dar seguimiento" para enviar cambios.');
      const t = TicketVersionService.sincronizar_(x).t;
      const alarma = DB.table('alarmas').find(t.alarma_id) || {};
      const todos = TicketVersionService.destinatarios_(t);
      if (!todos.length) throw new Error('Sin correos configurados para: ' + (t.listas || t.areas));
      const ya = t.enviado_en ? TicketVersionService.recibieron_(t) : [];   // quienes ya tenían copia
      const destinatarios = todos.filter((c) => ya.indexOf(c) === -1);
      if (!destinatarios.length) return DB.table('tickets').update(t.id, { envio_error: '' });
      let paquete;
      try { paquete = NotificationService.enviarTicket(t, alarma, destinatarios, usuario) || {}; }
      catch (e) { DB.table('tickets').update(t.id, { envio_error: e.message }); throw e; }
      const r = DB.table('tickets').update(t.id, { enviado_en: t.enviado_en || new Date(), envio_error: '', destinatarios: todos.join(', ') });
      bitacora_(t.alarma_id, t.id, usuario.login, 'reenviar_ticket', destinatarios.join(', '));
      return TicketVersionService.trasEnvio(r, 'inicial', destinatarios, paquete, usuario.login);
    });
  },

  /**
   * "Enviar por correo" un Solo ticket. Si el correo falla, sigue como Solo ticket.
   * correos: a quién (solo registrados). Son obligatorios si su lista no manda copia.
   */
  enviarPorCorreo: function (ticketId, usuario, correos) {
    TicketVersionService.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    return TicketVersionService.conBloqueo_(ticketId, (x) => {
      if (this.modo_(x) !== 'ticket') throw new Error('Este ticket ya es de envío por correo.');
      const V = TicketVersionService;
      let t = V.sincronizar_(x).t;
      if (t.enviado_en && t.pendiente) throw new Error('Algunas personas ya recibieron una copia por correo. Primero envía los cambios pendientes y después envíalo a todos.');
      if (String(correos || '').trim()) {
        const extra = V.validarExtras_(t, V.unir_(V.lista_(t.correos_extra), V.lista_(correos)).join(', '));
        if (extra !== String(t.correos_extra || '')) t = V.sincronizar_(DB.table('tickets').update(t.id, { correos_extra: extra }), 'Se agregaron correos para enviarlo', usuario.login).t;
      }
      if (!V.actuales_(Object.assign({}, t, { modo_envio: 'correo' })).length) throw new Error('Escribe al menos un correo registrado: su lista no manda copia.');
      return this.pasarACorreo_(t, usuario, 'Lo envió ' + usuario.login, false);
    });
  },

  /**
   * Solo ticket -> Ticket y correo. Usar dentro de conBloqueo_. El correo va a quienes no lo han recibido.
   * auto (cambió el tipo, el circuito o la zona): si el correo falla, queda con error para reenviarlo.
   */
  pasarACorreo_: function (t, usuario, motivo, auto) {
    const ahora = new Date();
    const dest = this.destinoDe_(t, 'correo');
    const futuro = Object.assign({}, t, { modo_envio: 'correo' });
    const falta = 'No hay correos para enviarlo: su lista no manda copia y no se agregó ninguno.';
    const hay = TicketVersionService.actuales_(futuro).length > 0;
    if (!hay && !auto) throw new Error(falta);
    const todos = TicketVersionService.destinatarios_(futuro);
    const ya = TicketVersionService.recibieron_(t);
    const nuevos = hay ? todos.filter((c) => ya.indexOf(c) === -1) : [];
    const cambio = { modo_envio: 'correo', correo_en: ahora, envio_error: '', destinatarios: todos.join(', '), listas: dest.listas.join(', '), respaldo: dest.respaldo === true };
    if (t.estatus !== 'cerrado') {   // flujo anterior
      Object.assign(cambio, this.slaDe_(t, ahora));
      // Urgente: este primer correo ya es el aviso; no se manda otro de [ESCALADO]
      if (bandejaDe_(t) !== 'seguridad_vial' && DistribucionService.urgente(t.tipo_id, t.zona_riesgo)) Object.assign(cambio, { estatus: 'escalado', escalado_en: ahora });
    }
    const antes = {};
    Object.keys(cambio).forEach((k) => { antes[k] = t[k] === undefined || t[k] === null ? '' : t[k]; });
    let r = DB.table('tickets').update(t.id, cambio);
    if (nuevos.length || !hay) {
      r = this.primerCorreo_(r, DB.table('alarmas').find(t.alarma_id) || {}, nuevos, usuario, falta);
      if (r.envio_error && !auto) {
        const error = r.envio_error;
        DB.table('tickets').update(t.id, antes);
        throw new Error('El correo no se envió y sigue como Solo ticket: ' + error);
      }
    }
    bitacora_(t.alarma_id, t.id, usuario.login, 'ticket_correo', motivo + ' → ' + (nuevos.join(', ') || (hay ? 'todos ya tenían copia' : 'sin correos')) + (r.envio_error ? ' (ERROR envío: ' + r.envio_error + ')' : ''));
    return r;
  },
  /** Ticket y correo que nunca se envió -> Solo ticket. Usar dentro de conBloqueo_. */
  pasarASoloTicket_: function (t, usuario, motivo) {
    const dest = this.destinoDe_(t, 'ticket');
    let r = DB.table('tickets').update(t.id, { modo_envio: 'ticket', correo_en: '', envio_error: '', sla_primer_estatus_en: '', sla_escalamiento_en: '',
      destinatarios: dest.correos.join(', '), listas: dest.listas.join(', '), respaldo: dest.respaldo === true });
    const copias = TicketVersionService.destinatarios_(r);
    if (copias.length) r = this.primerCorreo_(r, DB.table('alarmas').find(t.alarma_id) || {}, copias, usuario, '');
    bitacora_(t.alarma_id, t.id, usuario.login, 'ticket_solo', motivo);
    return r;
  },
  /** Después de guardar cambios de tipo, circuito o zona: si el correo del ticket nunca salió, se aplica la regla que le toca ahora. */
  ajustarModo_: function (t, ids, usuario) {
    if (!['campo:tipo_evento', 'campo:circuito', 'campo:zona_riesgo'].some((k) => ids.indexOf(k) !== -1)) return t;
    if (!t.tipo_id || !t.circuito_id) return t;
    const solo = this.modo_(t) === 'ticket';
    if (!solo && (t.enviado_en || t.correo_en || t.escalado_en)) return t;
    const dest = this.destinoDe_(t, '');
    if (solo && dest.modo === 'correo') return this.pasarACorreo_(t, usuario, 'Cambió el tipo, el circuito o la zona', true);
    if (!solo && dest.modo === 'ticket') return this.pasarASoloTicket_(t, usuario, 'Cambió el tipo, el circuito o la zona');
    if (solo && !t.enviado_en && dest.correos.length) return this.primerCorreo_(t, DB.table('alarmas').find(t.alarma_id) || {}, TicketVersionService.destinatarios_(t), usuario, '');
    return t;
  },

  /**
   * Cualquier monitorista en turno en la estación del ticket puede darle seguimiento
   * (el turno entrante continúa los tickets del saliente). Supervisión puede todos.
   */
  verificarAcceso_: function (t, usuario) {
    if (!t) throw new Error('Ticket no encontrado.');
    if (!puedeVer_(usuario, t)) throw new Error(bandejaDe_(t) === 'seguridad_vial' ? 'El reporte es de Seguridad Vial.' : 'El ticket pertenece a otra estación.');
  },

  // ---------- Flujo anterior: solo para los tickets que siguen abiertos ----------
  primerEstatus: function (ticketId, nota, usuario) {
    if (!nota) throw new Error('Escribe el estatus reportado.');
    const previo = DB.table('tickets').find(ticketId);
    this.verificarAcceso_(previo, usuario);
    if (this.modo_(previo) === 'ticket') throw new Error('Este ticket es Solo ticket: no lleva primer estatus. Puedes agregar notas o cerrarlo.');
    const r = DB.table('tickets').updateIf(ticketId, (t) => !t.primer_estatus_en && t.estatus !== 'cerrado', (t) => ({
      primer_estatus_en: new Date(), estatus: t.estatus === 'abierto' ? 'en_seguimiento' : t.estatus,
    }));
    if (!r) throw new Error('El ticket ya tiene primer estatus o está cerrado.');
    bitacora_(r.alarma_id, r.id, usuario.login, 'primer_estatus', nota);
    return r;
  },

  escalar: function (ticketId, motivo, quien) {
    const ahora = new Date();
    let solo = false;
    let r = DB.table('tickets').updateIf(ticketId, (t) => !t.escalado_en && t.estatus !== 'cerrado', (t) => {
      solo = this.modo_(t) === 'ticket';
      return { escalado_en: ahora, estatus: 'escalado' };
    });
    if (!r) return null;
    // Modelo nuevo: a las MISMAS personas del ticket (ahí están los gerentes), destacado como escalado.
    // Modelo anterior: áreas del ticket + área de escalamiento.
    const V = TicketVersionService, porCorreo = Object.assign({}, r, { modo_envio: 'correo' });
    const base = r.tipo_id
      ? this.destinatariosDe_(porCorreo)
      : this.resolverDestinatarios([CONFIG.AREA_ESCALAMIENTO].concat(String(r.areas).split(/,\s*/)));
    let destinatarios = DistribucionService.vigentes(V.unir_(base, V.lista_(r.correos_extra)));
    if (!destinatarios.length) destinatarios = V.destinatarios_(porCorreo);   // su lista ya no manda copia: quienes ya lo recibieron
    if (solo && !destinatarios.length) {   // queda escalado en el sistema, sin correo
      bitacora_(r.alarma_id, r.id, quien, 'escalar', motivo + ' (solo en el sistema: no tiene correos)');
      return r;
    }
    if (solo) {   // un Solo ticket con correos pasa a correo al escalarlo
      const d = this.destinoDe_(r, 'correo');
      r = DB.table('tickets').update(r.id, Object.assign({ modo_envio: 'correo', correo_en: ahora, envio_error: '', listas: d.listas.join(', '), respaldo: d.respaldo === true }, this.slaDe_(r, ahora)));
    }
    let paquete = null;
    let error = destinatarios.length ? '' : 'Sin correos configurados para: ' + (r.listas || r.areas) + '.';
    try { if (destinatarios.length) paquete = NotificationService.enviarEscalamiento(r, motivo, destinatarios, TicketVersionService.sinEnviar(r)) || {}; }
    catch (e) { error = e.message; console.error('Escalamiento sin correo: ' + e.message); }
    bitacora_(r.alarma_id, r.id, quien, 'escalar', motivo);
    if (paquete) r = TicketVersionService.trasEnvio(r, 'escalamiento', destinatarios, paquete, quien);
    if (solo) {   // este correo lleva el reporte completo: cuenta como el primero
      r = DB.table('tickets').update(r.id, paquete
        ? { enviado_en: r.enviado_en || ahora, version_enviada: Number(r.version_enviada) || Number(r.version) || '', destinatarios: destinatarios.join(', ') }
        : { envio_error: error });
    }
    return r;
  },

  cerrar: function (ticketId, conclusion, usuario) {
    if (!conclusion || conclusion.trim().length < 10) throw new Error('Escribe la conclusión (mínimo 10 caracteres).');
    const t = DB.table('tickets').find(ticketId);
    this.verificarAcceso_(t, usuario);
    const ahora = new Date();
    const r = DB.table('tickets').updateIf(ticketId, (x) => x.estatus !== 'cerrado', {
      estatus: 'cerrado', cerrado_en: ahora, cerrado_por: usuario.login, conclusion: conclusion,
    });
    if (!r) throw new Error('El ticket ya está cerrado.');
    DB.table('alarmas').update(t.alarma_id, { estatus: 'cerrada', cerrada_en: ahora, resultado: 'Incidencia atendida' });
    bitacora_(t.alarma_id, t.id, usuario.login, 'cerrar', conclusion);
    return r;
  },

  /** Job: escala automáticamente los tickets con SLA de escalamiento vencido. */
  revisarSla: function () {
    const ahora = Date.now();
    const vencidos = DB.table('tickets').where((t) => t.estatus !== 'cerrado' && !t.escalado_en && t.sla_escalamiento_en &&
      bandejaDe_(t) !== 'seguridad_vial' && ahora > new Date(t.sla_escalamiento_en).getTime());
    vencidos.forEach((t) => this.escalar(t.id, 'SLA de escalamiento vencido (' + t.zona_riesgo + ')', 'sistema'));
    return vencidos.length;
  },
};
