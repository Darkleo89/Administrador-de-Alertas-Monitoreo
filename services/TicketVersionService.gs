/**
 * Corregir y dar seguimiento a un ticket ya creado (Fe de erratas y Seguimiento). Reglas en docs/correcciones-y-seguimiento.md
 *
 *  - Cada cambio crea una versión con una copia completa del ticket (archivo JSON; la tabla solo guarda sus datos generales).
 *    La copia se guarda ANTES de aplicar los cambios: si algo falla a la mitad, recuperar_() termina de aplicarla.
 *  - Los cambios siempre se guardan. El correo es un paso aparte: si falla, quedan "pendientes de enviar".
 *  - El correo compara con la última versión ENVIADA. Quien lo envía elige si es Fe de erratas o Seguimiento.
 *  - Lo que cambia fuera del editor (notas, estatus, unir catálogos) se registra como versión "registro" antes de guardar o enviar.
 */
const TicketVersionService = {
  EDITOR_: ['edicion', 'correccion', 'novedad', 'ambas'],   // las tres últimas: versiones anteriores al editor simplificado
  TIPOS_ENVIO: { fe_erratas: 'Fe de erratas', seguimiento: 'Seguimiento' },
  ACCIONES_PDF: ['primer_estatus', 'nota', 'seguimiento', 'escalar', 'cerrar', 'reabrir'],
  BLOQUEO_MS: 6 * 60000,   // máximo de una ejecución de Apps Script

  /**
   * Datos del ticket. edita: 'todos' | 'mon' (Monitoreo) | 'sv' (Seguridad Vial) | '' (se calcula).
   * interno: aparece en el historial, pero no en el correo.
   */
  CAMPOS: [
    { k: 'unidad_id', t: 'Unidad', edita: 'todos', mayus: true, max: 60, req: true },
    { k: 'operador', t: 'Conductor', edita: 'todos', mayus: true, max: 150, cat: 'conductor' },
    { k: 'remolque1', t: 'Remolque #1', edita: 'todos', mayus: true, max: 60, cat: 'remolque' },
    { k: 'remolque2', t: 'Remolque #2', edita: 'todos', mayus: true, max: 60, cat: 'remolque' },
    { k: 'dolly', t: 'Dolly', edita: 'todos', mayus: true, max: 60, cat: 'dolly' },
    { k: 'ruta', t: 'Ruta', edita: 'todos', mayus: true, max: 200, cat: 'ruta' },
    { k: 'cliente', t: 'Cliente', edita: 'todos', mayus: true, max: 150, cat: 'cliente' },
    { k: 'operacion', t: 'Operación', edita: 'todos', mayus: true, max: 150, cat: 'operacion' },
    { k: 'supervisor', t: 'Supervisor', edita: 'todos', mayus: true, max: 150, cat: 'supervisor' },
    { k: 'tipo_evento', t: 'Tipo de incidencia', tsv: 'Conducta', edita: 'sv', mayus: true, max: 120, req: true },
    { k: 'clasificacion', t: 'Clasificación', edita: '' },
    { k: 'severidad', t: 'Severidad', edita: '', interno: true },
    { k: 'circuito', t: 'Circuito', edita: '' },
    { k: 'zona_riesgo', t: 'Zona de riesgo', edita: 'mon' },
    { k: 'fecha_ocurrencia', t: 'Fecha y hora del evento', edita: 'todos', fecha: true },
    { k: 'semana', t: 'Semana', edita: '' },
    { k: 'turno', t: 'Turno', edita: 'mon', max: 40 },
    { k: 'lugar', t: 'Lugar', edita: 'todos', max: 200 },
    { k: 'lat', t: 'Latitud', edita: 'todos', num: true },
    { k: 'lng', t: 'Longitud', edita: 'todos', num: true },
    { k: 'descripcion', t: 'Descripción', tsv: 'Investigación', edita: 'todos', largo: true, min: 10 },
    { k: 'acciones', t: 'Acciones realizadas', tsv: 'Acción con el conductor', edita: 'todos', largo: true },
    { k: 'contacto_operador', t: 'Contacto con el conductor', edita: 'mon', max: 200 },
    { k: 'url_video', t: 'Enlace al video', edita: 'sv', max: 500 },
    { k: 'correos_extra', t: 'Destinatarios agregados', edita: 'todos', interno: true },
    { k: 'correos_excluidos', t: 'Recibieron el reporte por error', edita: 'todos', interno: true },
  ],
  /** También van en la copia, pero no se comparan (dependen del tipo y del circuito). */
  DERIVADOS_: ['categoria', 'tipo_id', 'circuito_id', 'listas', 'respaldo', 'areas'],
  /** Solo para volver a generar el PDF de esa versión. */
  VISTA_: ['estatus', 'escalado_en', 'sla_primer_estatus_en', 'sla_escalamiento_en'],
  ARCHIVO_: { samsara: 'Captura de Samsara', foto: 'Foto', pdf: 'PDF', video: 'Video' },
  ACCION_: { primer_estatus: 'Primer estatus', nota: 'Nota', seguimiento: 'Seguimiento', escalar: 'Escalamiento', cerrar: 'Cierre', reabrir: 'Reapertura' },
  TIPO_: { edicion: 'Edición', original: 'Original', base: 'Registro inicial', correccion: 'Corrección', novedad: 'Seguimiento', ambas: 'Corrección y seguimiento', registro: 'Actualización' },

  // ---------- Utilidades ----------
  json_: function (v, def) { try { return JSON.parse(v || '') || def; } catch (e) { return def; } },
  lista_: function (v) {
    const out = [];
    String(v || '').toLowerCase().split(/[;,\s]+/).forEach((x) => { if (x && out.indexOf(x) === -1) out.push(x); });
    return out;
  },
  unir_: function () {
    const out = [];
    Array.prototype.forEach.call(arguments, (l) => l.forEach((x) => { const c = String(x).trim().toLowerCase(); if (c && out.indexOf(c) === -1) out.push(c); }));
    return out;
  },
  norm_: function (c, v) {
    if (v === null || v === undefined || v === '') return '';
    if (c.fecha) { const d = new Date(v); return isNaN(d.getTime()) ? '' : new Date(Math.floor(d.getTime() / 60000) * 60000).toISOString(); }
    if (c.num) { const n = Number(v); return isNaN(n) ? '' : String(n); }
    return String(v).replace(/\r\n/g, '\n').trim();
  },
  mostrar_: function (c, v) {
    if (v === '') return '';
    if (c.fecha) return Plantillas.fecha(v) + ' ' + Plantillas.hora(v);
    if (c.k === 'zona_riesgo') return { alta: 'Alto riesgo', segura: 'Zona segura', amenaza_inmediata: 'Amenaza inmediata' }[v] || v;
    return v;
  },

  versiones_: function (ticketId) {
    return DB.table('ticket_versiones').where((v) => v.ticket_id === ticketId).sort((a, b) => Number(a.numero) - Number(b.numero));
  },
  copia_: function (fila) { return JSON.parse(Archivos.leerTexto(fila.archivo_id)); },
  recibieron_: function (t) { return this.lista_(t.recibieron || (t.enviado_en ? t.destinatarios : '')); },

  // ---------- Acceso ----------
  /** Puede ver el ticket: por área y estación, porque es suyo o porque le pidieron corregirlo. */
  puedeVer: function (usuario, t) {
    if (!t || bandejasDeUsuario_(usuario).indexOf(bandejaDe_(t)) === -1) return false;
    if (puedeVer_(usuario, t)) return true;
    if (soloPorEtiquetas_(usuario)) return false;
    if (t.monitorista === usuario.login) return true;
    return DB.table('ticket_solicitudes').where((s) => s.ticket_id === t.id && s.estado === 'pendiente' && s.asignado_a === usuario.login).length > 0;
  },
  exigirAcceso_: function (t, usuario) {
    if (!t) throw new Error('Ticket no encontrado.');
    if (!this.puedeVer(usuario, t)) throw new Error('No tienes acceso a este ticket: es de otra área o estación.');
    return t;
  },
  /** Para ver el reporte y el PDF también bastan sus etiquetas (no permiten cambiar nada). */
  exigirLectura_: function (t, usuario) {
    if (t && DistribucionService.cubre(usuario, t)) return t;
    return this.exigirAcceso_(t, usuario);
  },
  solicitud_: function (ticketId) {
    return DB.table('ticket_solicitudes').where((s) => s.ticket_id === ticketId && s.estado === 'pendiente')[0] || null;
  },
  /** Hasta cuándo puede corregir el monitorista por su cuenta: días desde el último correo o, si nunca se envió, desde que se creó. */
  limite_: function (t) {
    return new Date(new Date(t.ultimo_envio_en || t.enviado_en || t.creado_en).getTime() + CONFIG.TICKETS.DIAS_CORRECCION * 864e5);
  },
  puedeCorregir_: function (t, usuario, solicitud) {
    return puede_(usuario, 'correcciones') || !!solicitud || Date.now() <= this.limite_(t).getTime();
  },

  /** Un solo guardado o envío a la vez por ticket. */
  conBloqueo_: function (ticketId, fn) {
    const ahora = new Date();
    const repo = DB.table('tickets');
    const t = repo.updateIf(ticketId, (x) => !x.bloqueado_en || ahora.getTime() - new Date(x.bloqueado_en).getTime() > this.BLOQUEO_MS, { bloqueado_en: ahora });
    if (!t) throw new Error(repo.find(ticketId) ? 'Otra persona está guardando o enviando este ticket. Espera unos segundos y vuelve a intentar.' : 'Ticket no encontrado.');
    try { return fn(t); } finally {
      try { repo.update(ticketId, { bloqueado_en: '' }); } catch (e) { console.error('Ticket sin liberar: ' + e.message); }   // se libera solo a los 6 min
    }
  },

  // ---------- Copias y comparación ----------
  /** Estado actual del ticket, con la misma forma que una copia guardada. */
  actual_: function (t) {
    const datos = {}, vista = {};
    this.CAMPOS.forEach((c) => { datos[c.k] = this.norm_(c, t[c.k]); });
    this.DERIVADOS_.forEach((k) => { datos[k] = t[k] === null || t[k] === undefined ? '' : t[k]; });
    this.VISTA_.forEach((k) => { vista[k] = t[k] || ''; });
    const textos = this.json_(t.textos, {});
    return {
      datos: datos, vista: vista,
      evidencias: EvidenciaService.deAlarma(t.alarma_id).map((e) => ({ id: e.id, tipo: e.tipo, nombre: e.nombre, tamano: Number(e.tamano) || 0, reemplaza: e.reemplaza || '' })),
      seguimientos: DB.table('seguimientos').where((s) => s.ticket_id === t.id && this.ACCIONES_PDF.indexOf(s.accion) !== -1)
        .sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en))
        .map((s) => ({ id: s.id, accion: s.accion, usuario: s.usuario, creado_en: new Date(s.creado_en).toISOString(), nota: textos[s.id] === undefined ? String(s.nota || '') : textos[s.id] })),
    };
  },

  /** Cambios de `a` a `b`: [{ id, etiqueta, accion: agrego|cambio|quito|reemplazo|orden, antes, despues, largo, interno, archivo }]. */
  diferencias_: function (a, b, sv) {
    const out = [];
    const accion = (x, y) => (x === '' ? 'agrego' : y === '' ? 'quito' : 'cambio');
    this.CAMPOS.forEach((c) => {
      const x = this.norm_(c, a.datos[c.k]), y = this.norm_(c, b.datos[c.k]);
      if (x === y) return;
      out.push({ id: 'campo:' + c.k, etiqueta: sv && c.tsv ? c.tsv : c.t, accion: accion(x, y), antes: this.mostrar_(c, x), despues: this.mostrar_(c, y), largo: !!c.largo, interno: !!c.interno });
    });

    // Archivos: se sigue la cadena de reemplazos (A por B y B por C = se reemplazó A por C)
    const enA = {}, enB = {}, padre = {}, usados = {};
    a.evidencias.forEach((e) => { enA[e.id] = e; });
    b.evidencias.forEach((e) => { enB[e.id] = e; });
    const agregados = b.evidencias.filter((e) => !enA[e.id]);
    if (agregados.some((e) => e.reemplaza && !enA[e.reemplaza])) DB.table('evidencias').where((e) => !!e.reemplaza).forEach((e) => { padre[e.id] = e.reemplaza; });
    agregados.forEach((e) => {
      let r = e.reemplaza;
      const cadena = [];
      for (let i = 0; r && !enA[r] && i < 20; i++) { cadena.push('ev:' + r); r = padre[r]; }
      const rep = r && enA[r] && !enB[r] && !usados[r];
      if (rep) usados[r] = true;
      out.push({ id: 'ev:' + e.id, etiqueta: this.ARCHIVO_[e.tipo] || 'Archivo', accion: rep ? 'reemplazo' : 'agrego', antes: rep ? 'Archivo anterior (retirado)' : '', despues: e.nombre, archivo: true, cadena: cadena });
    });
    a.evidencias.filter((e) => !enB[e.id] && !usados[e.id]).forEach((e) => out.push({ id: 'ev:' + e.id, etiqueta: this.ARCHIVO_[e.tipo] || 'Archivo', accion: 'quito', antes: 'Archivo retirado', despues: '', archivo: true }));
    const comunes = (l, otros) => l.filter((e) => otros[e.id]).map((e) => e.id).join();
    if (comunes(a.evidencias, enB) !== comunes(b.evidencias, enA)) out.push({ id: 'ev:orden', etiqueta: 'Archivos', accion: 'orden', antes: 'Orden anterior', despues: 'Se cambió el orden', archivo: true });

    const segA = {};
    a.seguimientos.forEach((s) => { segA[s.id] = s; });
    b.seguimientos.forEach((s) => {
      const antes = segA[s.id];
      if (antes && this.norm_({}, antes.nota) === this.norm_({}, s.nota)) return;
      out.push({ id: 'seg:' + s.id, etiqueta: this.ACCION_[s.accion] || s.accion, accion: antes ? 'cambio' : 'agrego', antes: antes ? antes.nota : '', despues: s.nota, largo: true });
    });
    return out;
  },

  /** { cambio: acción } de una versión. */
  clases_: function (difs) {
    const o = {};
    difs.forEach((d) => { o[d.id] = d.accion; });
    return o;
  },
  resumen_: function (difs) {
    const s = difs.map((d) => d.etiqueta + ({ agrego: ' (agregado)', quito: ' (quitado)', reemplazo: ' (reemplazado)' }[d.accion] || ''));
    return s.filter((x, i) => s.indexOf(x) === i).join(', ').slice(0, 500);
  },

  crear_: function (t, filas, v) {
    const numero = (filas.length ? Number(filas[filas.length - 1].numero) : 0) + 1;
    const archivo = Archivos.guardarTexto(JSON.stringify(v.copia), 'version_' + t.folio + '_' + numero + '.json');
    return DB.table('ticket_versiones').insert({
      ticket_id: t.id, numero: numero, tipo: v.tipo, motivo: v.motivo || '', novedad: v.novedad || '', resumen: this.resumen_(v.difs || []),
      clases: JSON.stringify(this.clases_(v.difs || [])), pendiente: v.pendiente || '', archivo_id: archivo, operacion: v.operacion || '',
      creado_por: v.login, creado_en: new Date(),
    });
  },

  /** Aplica al ticket la copia de una versión del editor. Se puede repetir sin duplicar nada. */
  aplicar_: function (t, fila, copia) {
    const patch = {};
    this.CAMPOS.forEach((c) => {
      const v = copia.datos[c.k];
      if (this.norm_(c, t[c.k]) !== this.norm_(c, v)) patch[c.k] = v === '' ? '' : c.fecha ? new Date(v) : c.num ? Number(v) : v;
    });
    this.DERIVADOS_.forEach((k) => { if (String(t[k] === null || t[k] === undefined ? '' : t[k]) !== String(copia.datos[k])) patch[k] = copia.datos[k]; });
    if (patch.lat !== undefined || patch.lng !== undefined) Object.assign(patch, { direccion: '', direccion_fuente: '', direccion_en: '', direccion_intentos: 0, municipio: '', estado: '', municipio_intentos: 0 });

    const enCopia = {}, cambios = {};
    copia.evidencias.forEach((e, i) => {
      enCopia[e.id] = true;
      cambios[e.id] = { orden: i + 1, retirada: '', borrador_de: '', reemplaza: e.reemplaza || '', alarma_id: t.alarma_id, ticket_id: t.id };
    });
    EvidenciaService.deAlarma(t.alarma_id).forEach((e) => { if (!enCopia[e.id]) cambios[e.id] = { retirada: true }; });
    if (Object.keys(cambios).length) DB.table('evidencias').updateMany(cambios);

    const originales = {}, textos = {};
    DB.table('seguimientos').where((s) => s.ticket_id === t.id).forEach((s) => { originales[s.id] = s; });
    copia.seguimientos.forEach((s) => {
      if (!originales[s.id]) {
        DB.table('seguimientos').insert({ id: s.id, alarma_id: t.alarma_id, ticket_id: t.id, usuario: s.usuario, accion: s.accion, nota: s.nota, creado_en: new Date(s.creado_en) });
      } else if (String(originales[s.id].nota || '') !== s.nota) textos[s.id] = s.nota;   // la bitácora original no se toca
      if (s.accion === 'cerrar' && t.estatus === 'cerrado') patch.conclusion = s.nota;
    });
    patch.textos = Object.keys(textos).length ? JSON.stringify(textos) : '';
    patch.version = Number(fila.numero);
    patch.pendiente = fila.pendiente || '';
    patch.pendiente_en = patch.pendiente ? fila.creado_en : '';
    return DB.table('tickets').update(t.id, patch);
  },

  /** Si un guardado se interrumpió, lo termina con su copia. */
  recuperar_: function (t, filas) {
    const u = filas[filas.length - 1];
    if (!u || Number(u.numero) <= Number(t.version || 0)) return t;
    if (this.EDITOR_.indexOf(u.tipo) === -1) return DB.table('tickets').update(t.id, { version: Number(u.numero) });
    return this.aplicar_(t, u, this.copia_(u));
  },

  /** Deja una versión igual al estado actual. Usar dentro de conBloqueo_. Devuelve { t, filas, copia }. */
  sincronizar_: function (t, motivo, login) {
    let filas = this.versiones_(t.id);
    t = this.recuperar_(t, filas);
    const copia = this.actual_(t);
    const u = filas[filas.length - 1];
    const difs = u ? this.diferencias_(this.copia_(u), copia, bandejaDe_(t) === 'seguridad_vial') : [];
    if (!u || difs.length) {
      const fila = this.crear_(t, filas, { tipo: u ? 'registro' : 'base', copia: copia, difs: difs, pendiente: t.pendiente, login: login || 'sistema',
        motivo: motivo || u ? motivo || 'Cambios hechos fuera del editor' : 'El ticket es anterior al historial de versiones: puede no ser exactamente lo que se envió' });
      filas = filas.concat([fila]);
      const patch = { version: Number(fila.numero) };
      if (!u && t.enviado_en) patch.version_enviada = 1;
      t = DB.table('tickets').update(t.id, patch);
    }
    return { t: t, filas: filas, copia: copia };
  },

  /** Versión 1 al crear el ticket. Si falla no detiene el envío: se crea la primera vez que se edite. */
  original: function (t) {
    try {
      this.crear_(t, [], { tipo: 'original', copia: this.actual_(t), login: t.monitorista });
      return DB.table('tickets').update(t.id, { version: 1 });
    } catch (e) { console.error('Versión inicial de ' + t.folio + ': ' + e.message); return t; }
  },
  /** Antes de generar un PDF: registra lo que cambió fuera del editor, para que su número de versión sea correcto. */
  alDia: function (ticketId) {
    try { return this.conBloqueo_(ticketId, (t) => this.sincronizar_(t).t); } catch (e) { console.warn('Versión al día: ' + e.message); return null; }
  },
  /** { numero, tipo, fecha } de la versión vigente, para el PDF. */
  etiqueta: function (t) {
    if (!t.version) return null;
    const v = DB.table('ticket_versiones').where((x) => x.ticket_id === t.id && Number(x.numero) === Number(t.version))[0];
    if (!v) return null;
    const envio = Number(t.version_enviada) === Number(v.numero) ? DB.table('ticket_envios').where((e) => e.ticket_id === t.id && Number(e.version) === Number(v.numero) && e.estado === 'enviado' && this.TIPOS_ENVIO[e.tipo])[0] : null;
    const tipo = envio ? this.TIPOS_ENVIO[envio.tipo] : this.TIPO_[v.tipo] || v.tipo;
    return { numero: Number(v.numero), tipo: tipo, fecha: v.creado_en };
  },

  // ---------- Editar ----------
  actuales_: function (t) { return DistribucionService.vigentes(this.unir_(TicketService.destinatariosDe_(t), this.lista_(t.correos_extra))); },
  excluidos_: function (t) { const a = this.actuales_(t); return this.lista_(t.correos_excluidos).filter((c) => a.indexOf(c) === -1); },
  /** Quienes ya lo recibieron y quienes hoy deben recibirlo, sin excluidos ni personas dadas de baja. */
  destinatarios_: function (t) { const ex = this.excluidos_(t); return DistribucionService.vigentes(this.unir_(this.recibieron_(t), this.actuales_(t))).filter((c) => ex.indexOf(c) === -1); },
  avisosPendientes_: function (t) {
    const ex = DistribucionService.vigentes(this.excluidos_(t));
    if (!ex.length) return [];
    const recibieron = this.recibieron_(t);
    let avisados = [];
    DB.table('ticket_envios').where((e) => e.ticket_id === t.id && e.tipo === 'aviso' && e.estado !== 'error').forEach((e) => { avisados = this.unir_(avisados, this.lista_(e.destinatarios)); });
    return ex.filter((c) => recibieron.indexOf(c) !== -1 && avisados.indexOf(c) === -1);
  },
  /** Solo se agregan correos que el sistema ya conoce: listas, contactos y usuarios activos o quien ya recibió el ticket. */
  validarExtras_: function (t, v) {
    const pedidos = this.lista_(v);
    if (!pedidos.length) return '';
    let conocidos = this.unir_(this.recibieron_(t), this.lista_(t.correos_extra));
    DB.table('listas_distribucion').where((l) => l.activa !== false).forEach((l) => { conocidos = this.unir_(conocidos, CatalogoService.correos_(l)); });
    const activos = (tabla) => DB.table(tabla).where((x) => x.activo !== false && x.email && !(tabla === 'usuarios' && esSoloContacto_(x) && DistribucionService.datos_().separado)).map((x) => x.email);
    conocidos = this.unir_(this.unir_(conocidos, activos('usuarios')), DepartamentoService.activo() ? [] : activos('contactos'));
    const malos = pedidos.filter((c) => conocidos.indexOf(c) === -1);
    const previos = this.lista_(t.correos_extra);
    const deBaja = pedidos.filter((c) => previos.indexOf(c) === -1 && !DistribucionService.vigentes([c]).length);
    if (deBaja.length) throw new Error('Estas personas están dadas de baja: ' + deBaja.join(', ') + '.');
    if (malos.length) throw new Error('Estos correos no están en ninguna lista ni son de un contacto o usuario: ' + malos.join(', ') + '. Pide al Admin que los agregue.');
    if (pedidos.length > 20) throw new Error('Máximo 20 destinatarios agregados.');
    return pedidos.sort().join(', ');
  },

  /** Datos para el editor. */
  editar: function (ticketId, usuario) {
    this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const t = this.conBloqueo_(ticketId, (x) => this.sincronizar_(x).t);
    const sv = bandejaDe_(t) === 'seguridad_vial';
    const a = this.actual_(t);
    const sol = this.solicitud_(t.id);
    const E = CONFIG.EVIDENCIAS;
    return {
      id: t.id, folio: t.folio, version: Number(t.version), sv: sv, estatus: t.estatus, enviado: !!t.enviado_en, pendiente: t.pendiente || '',
      datos: a.datos, evidencias: a.evidencias, seguimientos: a.seguimientos,
      campos: this.CAMPOS.filter((c) => c.edita === 'todos' || c.edita === (sv ? 'sv' : 'mon')).map((c) => ({ k: c.k, t: sv && c.tsv ? c.tsv : c.t, cat: c.cat || '', max: c.max || (c.largo ? CONFIG.TICKETS.MAX_TEXTO : 0) })),
      turnos: TurnoService.horariosDef().map((x) => x.nombre),
      recibieron: DistribucionService.vigentes(this.recibieron_(t)), lista: TicketService.destinatariosDe_(t).map((c) => String(c).toLowerCase()),
      puede_corregir: this.puedeCorregir_(t, usuario, sol), limite: this.limite_(t), dias: CONFIG.TICKETS.DIAS_CORRECCION,
      solicitud: sol ? { detalle: sol.detalle, creado_por: sol.creado_por, marcada: Number(sol.version) > 0 } : null,
      solo: TicketService.modo_(t) === 'ticket', falta_correo: TicketService.faltaCorreo_(t), escalado: !!t.escalado_en, por_correo_en: t.correo_en || '',
      limites: { maxFotos: E.MAX_FOTOS, maxSamsara: E.MAX_SAMSARA, maxPdfs: E.MAX_PDFS, maxVideos: E.MAX_VIDEOS, mbArchivo: E.MAX_MB_ARCHIVO, mbTicket: E.MAX_MB_TICKET },
    };
  },

  texto_: function (v, etiqueta, min, max) {
    const s = String(v === null || v === undefined ? '' : v).replace(/\r\n/g, '\n').trim();
    if (s.length < min) throw new Error(etiqueta + ': escribe al menos ' + min + ' caracteres.');
    if (s.length > max) throw new Error(etiqueta + ': máximo ' + max + ' caracteres.');
    return s;
  },

  /**
   * Valida lo capturado y arma la copia que resultaría, sin guardar nada.
   * form = { novedad (texto de seguimiento, opcional), campos: {clave: valor}, textos: {id: texto}, evidencias: [ids] | null, reemplazos: {nuevo: anterior} }
   * Solo trae lo que cambió el usuario: lo demás se queda con su valor actual.
   */
  planear_: function (t, form, usuario) {
    form = form || {};
    const sv = bandejaDe_(t) === 'seguridad_vial';
    const antes = this.actual_(t);
    const copia = JSON.parse(JSON.stringify(antes));
    const d = copia.datos;
    const MAX = CONFIG.TICKETS.MAX_TEXTO;
    const novedad = this.texto_(form.novedad, 'Seguimiento', String(form.novedad || '').trim() ? 5 : 0, MAX);

    const campos = Object.assign({}, form.campos);
    if (campos.coordenadas !== undefined) {   // un solo campo en la pantalla
      const c = coordenadas_(campos.coordenadas);
      delete campos.coordenadas;
      campos.lat = c.lat; campos.lng = c.lng;
    }
    const tipoId = campos.tipo_id, circId = campos.circuito_id;
    delete campos.tipo_id; delete campos.circuito_id;
    if (tipoId !== undefined || circId !== undefined) {
      const nt = tipoId === undefined ? d.tipo_id : tipoId, nc = circId === undefined ? d.circuito_id : circId;
      if (String(nt) !== String(d.tipo_id) || String(nc) !== String(d.circuito_id)) {
        if (!nt || !nc) throw new Error(sv ? 'Selecciona la conducta y el circuito.' : 'Selecciona el tipo de incidencia y el circuito.');
        const zona = campos.zona_riesgo === undefined ? d.zona_riesgo : campos.zona_riesgo;
        Object.assign(d, sv ? TicketService.clasificarSV_({ tipo_id: nt, circuito_id: nc }, this.modoFijo_(t)).campos : TicketService.clasificar_({ tipo_id: nt, circuito_id: nc, zona_riesgo: zona }, {}, this.modoFijo_(t)).campos);
      }
    }
    Object.keys(campos).forEach((k) => {
      const c = this.CAMPOS.filter((x) => x.k === k && (x.edita === 'todos' || x.edita === (sv ? 'sv' : 'mon')))[0];
      if (!c || (k === 'tipo_evento' && d.tipo_id)) throw new Error('Ese dato no se puede cambiar: ' + k + (c ? '. Elige la conducta de la lista.' : ''));
      const et = sv && c.tsv ? c.tsv : c.t;
      let v = campos[k];
      if (k === 'correos_extra' || k === 'correos_excluidos') { d[k] = this.lista_(v).sort().join(', '); return; }
      if (c.num || c.fecha) {
        const limpio = this.norm_(c, v);
        if (String(v === null || v === undefined ? '' : v).trim() !== '' && limpio === '') throw new Error(et + ': valor no válido.');
        d[k] = limpio;
        return;
      }
      v = this.texto_(v, et, c.req ? 1 : c.min || 0, c.max || MAX);
      if (!c.largo) v = v.replace(/\s+/g, ' ');
      d[k] = c.mayus ? v.toUpperCase() : v;
    });
    if (campos.zona_riesgo !== undefined && CONFIG.ZONAS.indexOf(d.zona_riesgo) === -1) throw new Error('Selecciona la zona de riesgo.');
    if (campos.url_video !== undefined && d.url_video && d.url_video.indexOf('https:' + '//') !== 0) throw new Error('El enlace del video debe empezar con https.');
    if (campos.fecha_ocurrencia !== undefined) {
      const f = new Date(d.fecha_ocurrencia || '');
      if (isNaN(f.getTime()) || f.getFullYear() < 2020 || f.getTime() > Date.now() + 300000) throw new Error('La fecha y hora del evento no es válida o está en el futuro.');
      d.semana = String(semanaIso_(f));
    }
    if (campos.lat !== undefined || campos.lng !== undefined) {
      if ((d.lat === '') !== (d.lng === '')) throw new Error('Escribe la latitud y la longitud, o deja las dos vacías.');
      if (d.lat !== '') coordenadas_(d.lat + ', ' + d.lng);
    }
    const futuro = Object.assign({}, t, d);
    if (campos.correos_extra !== undefined) d.correos_extra = futuro.correos_extra = this.validarExtras_(t, d.correos_extra);
    // Nunca se excluye a quien está en la lista actual (p. ej. un gerente): solo a quien lo recibió y ya no le corresponde
    const act = this.actuales_(futuro), rec = this.recibieron_(t);
    d.correos_excluidos = this.lista_(d.correos_excluidos).filter((c) => rec.indexOf(c) !== -1 && act.indexOf(c) === -1).sort().join(', ');

    const textos = form.textos || {};
    Object.keys(textos).forEach((id) => {
      const s = copia.seguimientos.filter((x) => x.id === id)[0];
      if (!s) throw new Error('Ese seguimiento no es de este ticket.');
      s.nota = this.texto_(textos[id], this.ACCION_[s.accion] || 'Seguimiento', s.accion === 'cerrar' ? 10 : 1, MAX);
    });
    if (form.evidencias) copia.evidencias = EvidenciaService.conjunto(t, antes.evidencias, form.evidencias, form.reemplazos || {}, usuario);

    if (novedad) copia.seguimientos.push({ id: newId_(), accion: 'seguimiento', usuario: usuario.login, creado_en: new Date().toISOString(), nota: novedad });
    const difs = this.diferencias_(antes, copia, sv);
    if (!difs.length) throw new Error('No hay cambios que guardar.');
    if (!this.puedeCorregir_(t, usuario, this.solicitud_(t.id)) && difs.some((x) => x.accion !== 'agrego')) {
      throw new Error('El plazo para corregir terminó el ' + Plantillas.fecha(this.limite_(t)) + '. Puedes agregar información nueva; para cambiar o quitar lo que ya está, pide al supervisor que solicite la corrección.');
    }
    return { novedad: novedad, antes: antes, copia: copia, difs: difs, sv: sv };
  },
  /** Modo que ya no cambia solo: el correo ya salió, alguien eligió enviarlo o se escaló. Vacío = se aplica la regla. */
  modoFijo_: function (t) {
    return TicketService.modo_(t) === 'correo' && (t.enviado_en || t.correo_en || t.escalado_en) ? 'correo' : '';
  },

  /**
   * Lo que llevaría el correo desde la última versión enviada hasta `copia`.
   * Fe de erratas: lo que se cambió o quitó va como corrección y lo agregado como información nueva
   * (si solo se agregó algo que faltaba, eso es la corrección). Seguimiento: todo es información nueva o actualizada.
   */
  cambios_: function (t, filas, copia, tipo) {
    const enviada = Number(t.version_enviada || 0);
    const base = filas.filter((v) => Number(v.numero) === enviada)[0];
    if (!base) return null;
    const difs = this.diferencias_(this.copia_(base), copia, bandejaDe_(t) === 'seguridad_vial');
    let correcciones = tipo === 'fe_erratas' ? difs.filter((x) => x.accion !== 'agrego') : [];
    if (tipo === 'fe_erratas' && !correcciones.some((x) => !x.interno)) {   // solo faltaba algo: eso se corrige; los seguimientos siguen siendo información nueva
      const faltaba = difs.filter((x) => x.id.indexOf('seg:') !== 0);
      correcciones = faltaba.some((x) => !x.interno) ? faltaba : difs;
    }
    return { tipo: tipo || 'seguimiento', version_base: enviada, difs: difs, correcciones: correcciones, novedades: difs.filter((x) => correcciones.indexOf(x) === -1), motivos: [] };
  },
  /** ¿Queda algo por enviar? '' si los cambios dejaron todo igual que lo último enviado. */
  pendienteTras_: function (t, filas, copia) {
    if (!t.enviado_en) return '';
    const c = this.cambios_(t, filas, copia);
    return c && !c.difs.length ? '' : 'cambios';
  },
  asunto_: function (tipo, t) { return (tipo === 'fe_erratas' ? '[FE DE ERRATAS] ' : tipo === 'seguimiento' ? '[SEGUIMIENTO] ' : '') + Plantillas.asunto(t); },

  /** Lo que se enviaría ahora, para revisarlo y elegir Fe de erratas o Seguimiento. No envía nada. */
  revisar: function (ticketId, usuario) {
    this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const s = this.conBloqueo_(ticketId, (x) => this.sincronizar_(x));
    const t = s.t;
    if (!t.enviado_en) throw new Error('Este ticket aún no se ha enviado por correo.');
    const numero = Number(s.filas[s.filas.length - 1].numero);
    const c = t.pendiente ? this.cambios_(t, s.filas, s.copia, 'fe_erratas') : null;
    if (t.pendiente && !c) throw new Error('No se encontró la versión enviada anterior. Avisa al Admin.');
    const difs = c ? c.difs : [];
    const peso = s.copia.evidencias.reduce((n, e) => {
      const nuevo = difs.some((x) => x.id === 'ev:' + e.id);
      return n + (e.tipo === 'foto' || e.tipo === 'samsara' ? e.tamano * 2 : nuevo ? e.tamano : 0);
    }, 0);
    const sol = this.solicitud_(t.id);
    return {
      id: t.id, folio: t.folio, version: numero, hay_cambios: difs.length > 0, difs: difs,
      correcciones: c ? c.correcciones : [], novedades: c ? c.novedades : [],
      asuntos: { fe_erratas: this.asunto_('fe_erratas', t), seguimiento: this.asunto_('seguimiento', t) },
      destinatarios: this.destinatarios_(t), avisos: this.avisosPendientes_(t), no_caben: peso > CONFIG.EVIDENCIAS.CORREO_MAX_MB * 1048576,
      solicitud: sol ? { detalle: sol.detalle, creado_por: sol.creado_por, marcada: Number(sol.version) > 0 } : null,
      html: ReporteService.htmlReporte(t.id, s.copia, { numero: numero, tipo: 'Por enviar', fecha: new Date() }),
    };
  },

  debeEscalar_: function (t, ids) {
    if (bandejaDe_(t) === 'seguridad_vial' || t.escalado_en || t.estatus === 'cerrado') return false;
    if (ids.indexOf('campo:zona_riesgo') !== -1 && t.zona_riesgo === 'amenaza_inmediata') return true;
    const tipo = ids.indexOf('campo:tipo_evento') !== -1 && t.tipo_id ? DB.table('tipos_incidencia').find(t.tipo_id) : null;
    return !!tipo && tipo.escalamiento_inmediato === true;
  },

  /**
   * Guarda los cambios como una versión nueva. form agrega { version_base, operacion, corregido (ya se hizo lo que pidió supervisión) }.
   * No envía los cambios. Solo sale un correo si el ticket nunca se había enviado y ahora le toca, o si requiere escalarse.
   */
  guardar: function (ticketId, form, usuario) {
    form = form || {};
    this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const operacion = String(form.operacion || '');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(operacion) || !Number(form.version_base)) throw new Error('Vuelve a abrir el ticket para corregirlo.');
    const r = this.conBloqueo_(ticketId, (x) => {
      const s = this.sincronizar_(x);
      const repetida = s.filas.filter((v) => v.operacion === operacion)[0];
      if (repetida) return { t: this.ajustar_(s.t, repetida, usuario), fila: repetida };   // doble clic o reintento: ya estaba guardado
      const otras = s.filas.filter((v) => Number(v.numero) > Number(form.version_base) && this.EDITOR_.indexOf(v.tipo) !== -1);
      if (otras.length) {
        throw new Error('CONFLICTO: ' + otras.map((v) => v.creado_por + ' guardó la versión ' + v.numero + ' (' + v.resumen + ')').join('; ') + '.');
      }
      const plan = this.planear_(s.t, form, usuario);
      const fila = this.crear_(s.t, s.filas, { tipo: 'edicion', novedad: plan.novedad, copia: plan.copia, difs: plan.difs,
        pendiente: this.pendienteTras_(s.t, s.filas, plan.copia), operacion: operacion, login: usuario.login });
      return { t: this.ajustar_(this.aplicar_(s.t, fila, plan.copia), fila, usuario), fila: fila, nueva: true };
    });
    if (r.nueva) {
      try { this.marcarSolicitud_(r.t, form.corregido, Number(r.fila.numero), usuario); } catch (e) { console.error('Solicitud de ' + r.t.folio + ': ' + e.message); }
    }
    return this.despuesDeGuardar_(r.t, r.fila, usuario);
  },
  /** Aplica la regla de envío al tipo, circuito o zona nuevos. Si falla, los cambios ya están guardados. */
  ajustar_: function (t, fila, usuario) {
    try { return TicketService.ajustarModo_(t, Object.keys(this.json_(fila.clases, {})), usuario); }
    catch (e) { console.error('Regla de envío de ' + t.folio + ': ' + e.message); return DB.table('tickets').find(t.id) || t; }
  },
  /** La corrección pedida se completa al guardar o, si falta enviar el correo, al enviarlo. Hasta entonces conserva su acceso. */
  marcarSolicitud_: function (t, corregido, version, usuario) {
    const s = this.solicitud_(t.id);
    if (!s || (corregido !== true && corregido !== false)) return;
    DB.table('ticket_solicitudes').update(s.id, corregido ? { version: version, atendida_por: usuario.login, atendida_en: new Date() } : { version: '', atendida_por: '', atendida_en: '' });
    if (!t.pendiente) this.completarSolicitud_(t);
  },
  completarSolicitud_: function (t) {
    const s = this.solicitud_(t.id);
    if (s && Number(s.version) > 0) DB.table('ticket_solicitudes').update(s.id, { estado: 'corregida' });
  },

  /** Lo que sigue a un guardado. Si algo falla, los cambios ya están guardados. */
  despuesDeGuardar_: function (t, fila, usuario) {
    const ids = Object.keys(this.json_(fila.clases, {}));
    const intentar = (que, fn) => { try { return fn(); } catch (e) { console.error(que + ' de ' + t.folio + ': ' + e.message); return null; } };
    const ya = DB.table('seguimientos').where((s) => s.ticket_id === t.id && s.accion === 'ticket_version' && String(s.nota).indexOf('v' + fila.numero + ' ') === 0).length > 0;
    if (!ya) {
      intentar('Bitácora', () => bitacora_(t.alarma_id, t.id, usuario.login, 'ticket_version', 'v' + fila.numero + ' · ' + fila.resumen));
      intentar('Catálogos', () => {
        const existentes = DB.table('catalogos').all();
        this.CAMPOS.filter((c) => c.cat && ids.indexOf('campo:' + c.k) !== -1 && t[c.k])
          .forEach((c) => CatalogoService.registrarSiNuevo(c.cat, t[c.k], t.circuito_id, usuario.login, existentes));
      });
    }
    let escalado = false;
    if (this.debeEscalar_(t, ids)) escalado = !!intentar('Escalamiento', () => TicketService.escalar(t.id, 'El ticket se actualizó y requiere escalamiento inmediato', usuario.login));
    const v = escalado ? DB.table('tickets').find(t.id) : t;
    return Object.assign({}, this.estadoEnvio_(v), { version: Number(fila.numero), avisos: this.avisosPendientes_(v).length, escalado: escalado });
  },

  // ---------- Enviar ----------
  /** Guarda en el historial lo que salió por correo. Si la copia falla, se anota, pero el correo ya se envió. */
  registrarEnvio_: function (t, tipo, destinatarios, paquete, login, envio) {
    paquete = paquete || {};
    const datos = { estado: 'enviado', enviado_en: new Date(), asunto: String(paquete.asunto || '').slice(0, 300), destinatarios: destinatarios.join(', '), error: '', pdf_id: '', correo_id: '' };
    try {
      if (paquete.pdf) datos.pdf_id = Archivos.guardarBlob(paquete.pdf);
      if (paquete.html) datos.correo_id = Archivos.guardarTexto(JSON.stringify({ html: paquete.html, imagenes: paquete.imagenes || {} }), 'correo_' + t.folio + '_' + Date.now() + '.json');
    } catch (e) { datos.error = 'El correo se envió, pero no se guardó la copia completa: ' + e.message; console.error(datos.error); }
    const repo = DB.table('ticket_envios');
    if (envio) return repo.update(envio.id, datos);
    return repo.insert(Object.assign({ ticket_id: t.id, version: Number(t.version || 0), version_base: '', tipo: tipo, creado_por: login, creado_en: new Date() }, datos));
  },
  /** Primer correo (normal o reenviado tras una falla) o escalamiento. Nunca lanza error: el correo ya salió. */
  trasEnvio: function (t, tipo, destinatarios, paquete, login) {
    let r = t;
    try {
      const patch = { recibieron: this.unir_(this.recibieron_(t), destinatarios).join(', ') };
      // Si algunas personas ya tenían copia, se sigue comparando con lo que ellas recibieron
      if (tipo === 'inicial') Object.assign(patch, { version_enviada: Number(t.version_enviada) || Number(t.version) || '', ultimo_envio_en: new Date() });
      r = DB.table('tickets').update(t.id, patch) || t;
    } catch (e) { console.error('Estado de envío de ' + t.folio + ': ' + e.message); }
    try { this.registrarEnvio_(r, tipo, destinatarios, paquete, login); } catch (e) { console.error('Historial de envío de ' + t.folio + ': ' + e.message); }
    return r;
  },
  /** Cambios sin enviar, para avisarlos en un escalamiento. No crea versiones ni detiene el escalamiento. */
  sinEnviar: function (t) {
    if (!t.pendiente) return null;
    try { const c = this.cambios_(t, this.versiones_(t.id), this.actual_(t)); return c && c.difs.length ? Object.assign(c, { escalamiento: true }) : null; }
    catch (e) { console.error('Cambios sin enviar de ' + t.folio + ': ' + e.message); return null; }
  },

  /**
   * Envía lo pendiente. op = { tipo: fe_erratas | seguimiento, motivo (opcional), version (la que se revisó), corregido,
   * forzar (reenviar aunque un intento anterior haya quedado sin confirmar) }. El PDF y el correo salen de la copia guardada de esa versión.
   */
  enviar: function (ticketId, usuario, op) {
    op = op || {};
    const ini = this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    if (!ini.enviado_en) {
      const r = TicketService.faltaCorreo_(ini) ? TicketService.reenviar(ticketId, usuario, true) : TicketService.enviarPorCorreo(ticketId, usuario);
      return Object.assign({ tipo: 'inicial' }, this.estadoEnvio_(r));
    }
    return this.conBloqueo_(ticketId, (x) => {
      const s = this.sincronizar_(x);
      let t = s.t;
      const avisos = this.avisosPendientes_(t);
      if (!t.pendiente && !avisos.length) throw new Error('No hay cambios pendientes de enviar.');
      const repo = DB.table('ticket_envios');
      let tipo = '';
      const fila = s.filas[s.filas.length - 1];
      const c = t.pendiente ? this.cambios_(t, s.filas, s.copia, op.tipo) : null;
      if (t.pendiente && !c) throw new Error('No se encontró la versión enviada anterior. Avisa al Admin.');
      if (c && !c.difs.length) {   // todo volvió a quedar como se envió
        t = DB.table('tickets').update(t.id, { pendiente: '' });
        this.marcarSolicitud_(t, op.corregido === true ? true : undefined, Number(fila.numero), usuario);
        this.completarSolicitud_(t);
        if (!avisos.length) return Object.assign({ tipo: 'nada' }, this.estadoEnvio_(t));
      } else if (c) {
        if (!this.TIPOS_ENVIO[op.tipo]) throw new Error('Elige si es Fe de erratas o Seguimiento.');
        if (Number(op.version) !== Number(fila.numero)) throw new Error('CONFLICTO: El ticket cambió después de que lo revisaste. Revísalo otra vez antes de enviarlo.');
        const motivo = this.texto_(op.motivo, 'Motivo', 0, 500);
        c.motivos = motivo ? [motivo] : [];
        tipo = op.tipo;
        const dudoso = repo.where((e) => e.ticket_id === t.id && e.estado === 'enviando' && e.tipo !== 'aviso' && Number(e.version) > Number(t.version_enviada || 0));
        if (dudoso.length && op.forzar !== true) throw new Error('DUDOSO: Un envío anterior quedó sin confirmar y el correo pudo haber salido. Revisa con quienes lo reciben antes de enviarlo otra vez.');
        const destinatarios = this.destinatarios_(t);
        if (!destinatarios.length) throw new Error('No hay correos configurados para este ticket.');
        const etiqueta = { numero: Number(fila.numero), tipo: this.TIPOS_ENVIO[tipo], fecha: new Date() };
        const nuevos = {};
        c.difs.forEach((d) => { if (d.id.indexOf('ev:') === 0) nuevos[d.id.slice(3)] = true; });
        c.autor = usuario.nombre || usuario.login;
        // Si falla el PDF, todavía no se ha intentado enviar nada
        const paquete = ReporteService.paqueteCorreo(t.id, { copia: s.copia, version: etiqueta, cambios: c, anexos: nuevos });
        paquete.asunto = this.asunto_(tipo, Object.assign({}, t, s.copia.datos));
        const envio = repo.insert({ ticket_id: t.id, version: etiqueta.numero, version_base: c.version_base, tipo: tipo, estado: 'enviando', asunto: paquete.asunto.slice(0, 300),
          destinatarios: destinatarios.join(', '), creado_por: usuario.login, creado_en: new Date() });
        let enviado;
        try { enviado = NotificationService.enviarCambios(paquete, destinatarios, usuario); }
        catch (e) {
          repo.update(envio.id, { estado: 'error', error: String(e.message).slice(0, 500) });
          throw new Error('Los cambios están guardados, pero el correo no se envió: ' + e.message);
        }
        t = DB.table('tickets').update(t.id, { version_enviada: etiqueta.numero, pendiente: '', ultimo_envio_en: new Date(), destinatarios: destinatarios.join(', '),
          recibieron: this.unir_(this.recibieron_(t), destinatarios).join(', ') });
        dudoso.forEach((e) => repo.update(e.id, { estado: 'sin_confirmar' }));
        this.registrarEnvio_(t, tipo, destinatarios, enviado, usuario.login, envio);
        bitacora_(t.alarma_id, t.id, usuario.login, 'ticket_' + tipo, 'v' + etiqueta.numero + ' → ' + destinatarios.join(', ') + (motivo ? ' · Motivo: ' + motivo : ''));
        this.marcarSolicitud_(t, op.corregido === true ? true : undefined, etiqueta.numero, usuario);
        this.completarSolicitud_(t);
      }
      return Object.assign({ tipo: tipo || 'aviso' }, this.estadoEnvio_(t), this.enviarAvisos_(t, avisos, usuario));
    });
  },
  estadoEnvio_: function (t) {
    return { version: Number(t.version || 0), pendiente: t.pendiente || '', enviado: !!t.enviado_en, solo: TicketService.modo_(t) === 'ticket', correo_en: t.correo_en || '',
      error: TicketService.faltaCorreo_(t) ? t.envio_error || '' : '' };
  },

  /** A quien lo recibió por error solo se le avisa que no le corresponde: sin datos del evento ni PDF. */
  enviarAvisos_: function (t, correos, usuario) {
    if (!correos.length) return { avisados: 0 };
    const repo = DB.table('ticket_envios');
    const fila = repo.insert({ ticket_id: t.id, version: Number(t.version || 0), version_base: '', tipo: 'aviso', estado: 'enviando', asunto: '', destinatarios: correos.join(', '), creado_por: usuario.login, creado_en: new Date() });
    try {
      const p = NotificationService.enviarAvisoError(t, correos) || {};
      this.registrarEnvio_(t, 'aviso', correos, p, usuario.login, fila);
      return { avisados: correos.length };
    } catch (e) {
      repo.update(fila.id, { estado: 'error', error: String(e.message).slice(0, 500) });
      return { avisados: 0, error_aviso: e.message };
    }
  },

  // ---------- Historial ----------
  historial: function (ticketId, usuario) {
    const t = this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const de = (tabla) => DB.table(tabla).where((x) => x.ticket_id === t.id).sort((a, b) => new Date(b.creado_en) - new Date(a.creado_en));
    return {
      id: t.id, folio: t.folio, version: Number(t.version || 0), version_enviada: Number(t.version_enviada || 0), pendiente: t.pendiente || '', enviado: !!t.enviado_en,
      avisos: this.avisosPendientes_(t).length,
      versiones: this.versiones_(t.id).reverse().map((v) => ({ numero: Number(v.numero), tipo: this.TIPO_[v.tipo] || v.tipo, motivo: v.motivo, novedad: v.novedad, resumen: v.resumen, creado_por: v.creado_por, creado_en: v.creado_en })),
      envios: de('ticket_envios').map((e) => ({ id: e.id, version: Number(e.version || 0), tipo: e.tipo, estado: e.estado, asunto: e.asunto, destinatarios: e.destinatarios, error: e.error || '', creado_por: e.creado_por,
        creado_en: e.creado_en, enviado_en: e.enviado_en, pdf: !!e.pdf_id, correo: !!e.correo_id })),
      solicitudes: de('ticket_solicitudes'), solo: TicketService.modo_(t) === 'ticket', falta_correo: TicketService.faltaCorreo_(t),
      arreglos: PerfilService.esAdmin(usuario) ? this.arreglosDe_(t) : null, puede_reabrir: t.estatus === 'cerrado' && !t.atencion_desde && puede_(usuario, 'reabrir') && this.puedeVer(usuario, t),
      candidatos: puede_(usuario, 'correcciones') ? this.candidatos_(t) : [], monitorista: t.monitorista,
    };
  },
  verVersion: function (ticketId, numero, usuario) {
    const t = this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const filas = this.versiones_(t.id);
    const i = filas.map((v) => Number(v.numero)).indexOf(Number(numero));
    if (i === -1) throw new Error('Versión no encontrada.');
    const copia = this.copia_(filas[i]);
    return {
      numero: Number(numero), difs: i ? this.diferencias_(this.copia_(filas[i - 1]), copia, bandejaDe_(t) === 'seguridad_vial') : [],
      html: ReporteService.htmlReporte(t.id, copia, { numero: Number(numero), tipo: this.TIPO_[filas[i].tipo] || '', fecha: filas[i].creado_en }),
    };
  },
  /** El correo o el PDF exactos que se enviaron. que: 'correo' | 'pdf'. */
  verEnvio: function (envioId, que, usuario) {
    const e = DB.table('ticket_envios').find(envioId);
    if (!e) throw new Error('Envío no encontrado.');
    const t = this.exigirAcceso_(DB.table('tickets').find(e.ticket_id), usuario);
    if (que === 'pdf') {
      if (!e.pdf_id) throw new Error('No se guardó el PDF de este envío.');
      return { nombre: ReporteService.nombreArchivo(t) + '_v' + e.version + '.pdf', base64: Archivos.base64(e.pdf_id).data };
    }
    if (!e.correo_id) throw new Error('No se guardó el correo de este envío.');
    const c = JSON.parse(Archivos.leerTexto(e.correo_id));
    Object.keys(c.imagenes || {}).forEach((cid) => {
      try { const b = Archivos.base64(c.imagenes[cid]); c.html = c.html.split('"cid:' + cid + '"').join('"data:' + b.mime + ';base64,' + b.data + '"'); }
      catch (err) { console.warn('Imagen no disponible: ' + cid); }
    });
    return { html: c.html, asunto: e.asunto };
  },

  // ---------- Solicitudes de corrección (supervisor) ----------
  candidatos_: function (t) {
    const b = bandejaDe_(t);
    return DB.table('usuarios').where((u) => u.activo !== false && u.acceso !== false && puede_(u, 'atender') && bandejasDeUsuario_(u).indexOf(b) !== -1)
      .map((u) => ({ login: u.usuario, nombre: u.nombre || u.usuario })).sort((x, y) => String(x.nombre).localeCompare(String(y.nombre)));
  },
  exigirCandidato_: function (t, login) {
    if (!this.candidatos_(t).some((c) => c.login === login)) throw new Error('Elige a un usuario activo que pueda corregir este ticket.');
    return login;
  },
  exigirSupervision_: function (t, usuario) {
    if (!puede_(usuario, 'correcciones')) throw new Error('Solo supervisión puede hacer esto.');
    return this.exigirAcceso_(t, usuario);
  },
  pedir: function (ticketId, detalle, login, usuario) {
    const t = this.exigirSupervision_(DB.table('tickets').find(ticketId), usuario);
    const texto = this.texto_(detalle, 'Qué hay que corregir', 5, 2000);
    const asignado = this.exigirCandidato_(t, login || t.monitorista);
    return this.conBloqueo_(t.id, () => {
      if (this.solicitud_(t.id)) throw new Error('Este ticket ya tiene una corrección pendiente.');
      const s = DB.table('ticket_solicitudes').insert({ ticket_id: t.id, detalle: texto, asignado_a: asignado, estado: 'pendiente', version: '', creado_por: usuario.login, creado_en: new Date(),
        atendida_por: '', atendida_en: '', revisada_por: '', revisada_en: '' });
      bitacora_(t.alarma_id, t.id, usuario.login, 'correccion_pedida', asignado + ': ' + texto);
      return s;
    });
  },
  reasignar: function (id, login, usuario) {
    const s = DB.table('ticket_solicitudes').find(id);
    const t = this.exigirSupervision_(s && DB.table('tickets').find(s.ticket_id), usuario);
    this.exigirCandidato_(t, login);
    const r = DB.table('ticket_solicitudes').updateIf(id, (x) => x.estado === 'pendiente', { asignado_a: login });
    if (!r) throw new Error('Esa corrección ya no está pendiente.');
    bitacora_(t.alarma_id, t.id, usuario.login, 'correccion_pedida', 'Reasignada de ' + s.asignado_a + ' a ' + login);
    return r;
  },
  /** Cancela una corrección pedida. Las demás se completan solas al guardar o enviar. */
  resolver: function (id, accion, nota, usuario) {
    const s = DB.table('ticket_solicitudes').find(id);
    const t = this.exigirSupervision_(s && DB.table('tickets').find(s.ticket_id), usuario);
    if (accion !== 'cancelada') throw new Error('Acción inválida.');
    const r = DB.table('ticket_solicitudes').updateIf(id, (x) => x.estado === 'pendiente', { estado: 'cancelada', revisada_por: usuario.login, revisada_en: new Date() });
    if (!r) throw new Error('La solicitud cambió. Actualiza la pantalla.');
    bitacora_(t.alarma_id, t.id, usuario.login, 'correccion_revisada', 'Cancelada' + (String(nota || '').trim() ? ': ' + String(nota).trim().slice(0, 500) : ''));
    return r;
  },

  // ---------- Arreglos del Admin ----------
  arreglosDe_: function (t) {
    return {
      reabrir: t.estatus === 'cerrado' && !t.atencion_desde,
      a_correo: TicketService.modo_(t) === 'ticket',
      a_ticket: this.puedeSoloTicket_(t),
      desbloquear: !!t.bloqueado_en && Date.now() - new Date(t.bloqueado_en).getTime() > this.BLOQUEO_MS,
    };
  },
  puedeSoloTicket_: function (t) {
    const m = DistribucionService.modelo();
    const dep = m === DepartamentoService.MODELO;
    if (!t.tipo_id || !t.circuito_id || TicketService.modo_(t) !== 'correo' || t.enviado_en) return false;
    return dep || (m === 'etiquetas' && bandejaDe_(t) !== 'seguridad_vial' && !t.escalado_en && !DistribucionService.urgente(t.tipo_id, t.zona_riesgo));
  },
  /** accion: reabrir | a_correo | a_ticket | desbloquear | envio_si | envio_no (con envioId). Siempre con motivo y en la bitácora. */
  arreglar: function (ticketId, accion, motivo, envioId, usuario) {
    if (!PerfilService.esAdmin(usuario) && !(accion === 'reabrir' && puede_(usuario, 'reabrir'))) throw new Error('Solo Admin puede hacer esto.');
    const ini = this.exigirAcceso_(DB.table('tickets').find(ticketId), usuario);
    const texto = this.texto_(motivo, 'Motivo', 5, 500);
    const log = (t, nota) => bitacora_(t.alarma_id, t.id, usuario.login, 'ticket_arreglo', nota + ' · Motivo: ' + texto);
    if (accion === 'desbloquear') {
      const r = DB.table('tickets').updateIf(ticketId, (t) => this.arreglosDe_(t).desbloquear, { bloqueado_en: '' });
      if (!r) throw new Error('El ticket no está bloqueado o alguien lo está usando ahora. Espera 6 minutos.');
      log(r, 'Ticket desbloqueado');
      return this.estadoEnvio_(r);
    }
    return this.conBloqueo_(ticketId, (x) => {
      if (accion === 'reabrir') return this.reabrir_(x, texto, usuario);
      if (accion === 'a_correo') {
        if (TicketService.modo_(x) !== 'ticket') throw new Error('Este ticket ya es de envío por correo.');
        const t = this.sincronizar_(x).t;
        if (t.enviado_en && t.pendiente) throw new Error('Primero envía los cambios pendientes a quienes ya recibieron una copia.');
        return this.estadoEnvio_(TicketService.pasarACorreo_(t, usuario, 'Admin: ' + texto, false));
      }
      if (accion === 'a_ticket') {
        if (!this.puedeSoloTicket_(x)) throw new Error('No se puede: el correo ya salió o, en el modelo anterior, el ticket es urgente o las etiquetas no están activas.');
        return this.estadoEnvio_(TicketService.pasarASoloTicket_(this.sincronizar_(x).t, usuario, 'Admin: ' + texto));
      }
      if (accion === 'envio_si' || accion === 'envio_no') return this.confirmarEnvio_(x, envioId, accion === 'envio_si', log);
      throw new Error('Acción inválida.');
    });
  },
  reabrir_: function (x, motivo, usuario) {
    if (x.estatus !== 'cerrado') throw new Error('El ticket no está cerrado.');
    if (x.atencion_desde) throw new Error('Este ticket no necesita reabrirse. Usa "Corregir o dar seguimiento".');
    const ahora = new Date();
    const patch = { estatus: x.escalado_en ? 'escalado' : x.primer_estatus_en ? 'en_seguimiento' : 'abierto', cerrado_en: '', cerrado_por: '', conclusion: '' };
    // Si el plazo venció mientras estaba cerrado, se cuenta otra vez para no escalarlo al instante
    if (x.sla_escalamiento_en && !x.escalado_en && new Date(x.sla_escalamiento_en) <= ahora) {
      const sla = TicketService.slaDe_(x, ahora);
      patch.sla_escalamiento_en = sla.sla_escalamiento_en;
      if (!x.primer_estatus_en) patch.sla_primer_estatus_en = sla.sla_primer_estatus_en;
    }
    const r = DB.table('tickets').update(x.id, patch);
    if (x.alarma_id) DB.table('alarmas').update(x.alarma_id, { estatus: 'seguimiento', cerrada_en: '', resultado: '' });
    bitacora_(x.alarma_id, x.id, usuario.login, 'reabrir', motivo);   // el cierre anterior sigue en los seguimientos
    bitacora_(x.alarma_id, x.id, usuario.login, 'ticket_arreglo', 'Ticket reabierto. Lo había cerrado ' + (x.cerrado_por || '—') + ': ' + String(x.conclusion || '').slice(0, 1000) + ' · Motivo: ' + motivo);
    return this.estadoEnvio_(r);
  },
  /** El sistema no supo si un correo salió (se interrumpió): el Admin lo confirma con quienes lo reciben. */
  confirmarEnvio_: function (x, envioId, salio, log) {
    const repo = DB.table('ticket_envios');
    const e = repo.find(envioId);
    if (!e || e.ticket_id !== x.id || e.estado !== 'enviando') throw new Error('Ese envío ya no está sin confirmar.');
    const s = this.sincronizar_(x);
    let t = s.t;
    if (!salio) {
      repo.update(e.id, { estado: 'error', error: 'El Admin confirmó que no salió.' });
      log(t, 'Envío de la versión ' + e.version + ': no salió');
      return this.estadoEnvio_(t);
    }
    repo.update(e.id, { estado: 'enviado', enviado_en: e.creado_en, error: 'El Admin confirmó que salió; no se guardó la copia.' });
    if (e.tipo !== 'aviso') {
      const patch = { recibieron: this.unir_(this.recibieron_(t), this.lista_(e.destinatarios)).join(', ') };
      const fila = s.filas.filter((v) => Number(v.numero) === Number(e.version))[0];
      if (fila && Number(e.version) > Number(t.version_enviada || 0)) {
        Object.assign(patch, { version_enviada: Number(e.version), ultimo_envio_en: e.creado_en, destinatarios: e.destinatarios,
          pendiente: this.diferencias_(this.copia_(fila), s.copia, bandejaDe_(t) === 'seguridad_vial').length ? 'cambios' : '' });
      }
      t = DB.table('tickets').update(t.id, patch);
      if (!t.pendiente) this.completarSolicitud_(t);
    }
    log(t, 'Envío de la versión ' + e.version + ': sí salió');
    return this.estadoEnvio_(t);
  },

  /** Para la consola: lo asignado al usuario o, en supervisión, todo lo pendiente de su área. */
  solicitudesDe: function (usuario) {
    const sup = puede_(usuario, 'correcciones');
    const abiertas = DB.table('ticket_solicitudes').where((s) => s.estado === 'pendiente' && (sup || s.asignado_a === usuario.login));
    if (!abiertas.length) return [];
    const tickets = {};
    DB.table('tickets').all().forEach((t) => { tickets[t.id] = t; });
    return abiertas.filter((s) => tickets[s.ticket_id] && bandejasDeUsuario_(usuario).indexOf(bandejaDe_(tickets[s.ticket_id])) !== -1)
      .sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en))
      .map((s) => { const t = tickets[s.ticket_id]; return { id: s.id, ticket_id: t.id, folio: t.folio, unidad_id: t.unidad_id, detalle: s.detalle, estado: s.estado, asignado_a: s.asignado_a,
        creado_por: s.creado_por, creado_en: s.creado_en, pendiente: t.pendiente || '', marcada: Number(s.version) > 0 }; });
  },
};
