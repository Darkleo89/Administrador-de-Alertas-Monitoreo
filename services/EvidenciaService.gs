/**
 * Evidencias de una alarma/ticket: 1 captura de la plataforma Samsara, fotos (comprimidas en el navegador)
 * y anexos PDF y video (subidos por partes). Límites en CONFIG.EVIDENCIAS (editables en Parámetros).
 * Se suben ANTES de enviar el ticket (quedan ligadas a la alarma) y se pueden agregar después.
 */
const EvidenciaService = {
  MB: 1048576,
  mb_: function (b) { return (Number(b || 0) / 1048576).toFixed(1) + ' MB'; },

  /** Alarma a la que se puede agregar evidencia. */
  alarmaAbierta_: function (alarmaId, usuario) {
    const alarma = DB.table('alarmas').find(alarmaId);
    if (!alarma) throw new Error('Alarma no encontrada.');
    if (!puedeVer_(usuario, alarma)) throw new Error('La alarma pertenece a otra estación.');
    if (alarma.ticket_id) throw new Error('Esta alarma ya tiene ticket: agrega los archivos desde "Corregir o dar seguimiento", para que quede la versión.');
    if (['cerrada', 'descartada'].indexOf(alarma.estatus) !== -1) throw new Error('La alarma ya está cerrada.');
    return alarma;
  },

  /** Lo que cuenta para el cupo: evidencias listas y subidas en curso de las últimas 2 h. */
  delCupo_: function (alarmaId) {
    const hace = Date.now() - 2 * 3600000;
    return DB.table('evidencias').where((e) => e.alarma_id === alarmaId && e.retirada !== true && !e.borrador_de && (e.estado !== 'subiendo' || new Date(e.creado_en).getTime() >= hace));
  },

  /** Límites por tipo, por archivo y total por incidencia. */
  validarCupo_: function (alarmaId, tipo, tamano, nombre) {
    const E = CONFIG.EVIDENCIAS;
    const ev = this.delCupo_(alarmaId);
    if (tipo === 'pdf' || tipo === 'video') {
      const max = tipo === 'pdf' ? E.MAX_PDFS : E.MAX_VIDEOS;
      if (!max) throw new Error(tipo === 'pdf' ? 'No se permiten PDF (Parámetros).' : 'No se permiten videos (Parámetros).');
      if (ev.filter((e) => e.tipo === tipo).length >= max) throw new Error('Máximo ' + max + (tipo === 'pdf' ? ' PDF' : ' videos') + ' por incidencia.');
      if (tamano > E.MAX_MB_ARCHIVO * this.MB) throw new Error(nombre + ' pesa ' + this.mb_(tamano) + '; el máximo por archivo es ' + E.MAX_MB_ARCHIVO + ' MB.');
    }
    const usado = ev.reduce((s, e) => s + (Number(e.tamano) || 0), 0);
    if (usado + tamano > E.MAX_MB_TICKET * this.MB) {
      throw new Error('La incidencia ya tiene ' + this.mb_(usado) + ' de ' + E.MAX_MB_TICKET + ' MB; ' + nombre + ' (' + this.mb_(tamano) + ') no cabe.');
    }
  },

  limpiarNombre_: function (nombre) { return String(nombre || 'evidencia').replace(/[^\w.\-]+/g, '_').slice(0, 60); },

  validarImagen_: function (tipo, mime, base64) {
    if (['samsara', 'foto'].indexOf(tipo) === -1) throw new Error('Tipo de evidencia inválido.');
    if (CONFIG.EVIDENCIAS.TIPOS.indexOf(mime) === -1) throw new Error('Solo se aceptan imágenes JPG o PNG.');
    if (!base64 || base64.length * 0.75 > CONFIG.EVIDENCIAS.MAX_BYTES) throw new Error('La imagen es demasiado grande (máx. ' + Math.round(CONFIG.EVIDENCIAS.MAX_BYTES / 1048576) + ' MB).');
  },
  subir: function (alarmaId, tipo, nombre, mime, base64, usuario) {
    this.validarImagen_(tipo, mime, base64);
    const alarma = this.alarmaAbierta_(alarmaId, usuario);
    const tamano = Math.round(base64.length * 0.75);
    this.validarCupo_(alarmaId, tipo, tamano, nombre || 'la imagen');

    const actuales = this.deAlarma(alarmaId).filter((e) => e.tipo === tipo).length;
    const max = tipo === 'samsara' ? CONFIG.EVIDENCIAS.MAX_SAMSARA : CONFIG.EVIDENCIAS.MAX_FOTOS;
    if (actuales >= max) throw new Error('Máximo ' + max + (tipo === 'samsara' ? ' captura de Samsara.' : ' fotos por incidencia.'));

    const limpio = this.limpiarNombre_(nombre);
    const nombreArchivo = (alarma.unidad_id || 'unidad') + '_' + tipo + '_' + Date.now() + '_' + limpio;
    const archivoId = Archivos.guardar(base64, mime, nombreArchivo);
    const e = DB.table('evidencias').insert({
      alarma_id: alarmaId, ticket_id: alarma.ticket_id || '', tipo: tipo, nombre: limpio, mime: mime,
      archivo_id: archivoId, subido_por: usuario.login, creado_en: new Date(), tamano: tamano, estado: '',
    });
    bitacora_(alarmaId, alarma.ticket_id || '', usuario.login, 'evidencia', tipo + ': ' + limpio);
    return e;
  },

  /**
   * Inicia la subida por partes de un PDF o video: valida tipo, tamaño y cupo, y abre la sesión en el almacenamiento.
   * Devuelve { id, parte_bytes }. El navegador manda luego las partes con subirParte.
   */
  validarAnexo_: function (tipo, mime, tamano) {
    const E = CONFIG.EVIDENCIAS;
    if (['pdf', 'video'].indexOf(tipo) === -1) throw new Error('Tipo de anexo inválido.');
    const tipos = tipo === 'pdf' ? E.TIPOS_PDF : E.TIPOS_VIDEO;
    if (tipos.indexOf(mime) === -1) throw new Error(tipo === 'pdf' ? 'Solo se aceptan archivos PDF.' : 'Solo se aceptan videos MP4 o MOV.');
    if (!Number(tamano) || Number(tamano) < 1) throw new Error('El archivo está vacío.');
  },
  iniciarAnexo: function (alarmaId, tipo, nombre, mime, tamano, usuario) {
    const E = CONFIG.EVIDENCIAS;
    this.validarAnexo_(tipo, mime, tamano);
    tamano = Number(tamano);
    const alarma = this.alarmaAbierta_(alarmaId, usuario);
    const limpio = this.limpiarNombre_(nombre);
    this.validarCupo_(alarmaId, tipo, tamano, limpio);
    const sesion = Archivos.iniciarSubida((alarma.unidad_id || 'unidad') + '_' + tipo + '_' + Date.now() + '_' + limpio, mime, tamano);
    const e = DB.table('evidencias').insert({
      alarma_id: alarmaId, ticket_id: alarma.ticket_id || '', tipo: tipo, nombre: limpio, mime: mime, archivo_id: '',
      subido_por: usuario.login, creado_en: new Date(), tamano: tamano, estado: 'subiendo',
    });
    Archivos.guardarSesion(e.id, sesion);
    return { id: e.id, parte_bytes: E.PARTE_BYTES };
  },

  /** Recibe la parte `indice` (base64). Al llegar la última, el anexo queda listo. */
  subirParte: function (evidenciaId, indice, base64, usuario) {
    const e = DB.table('evidencias').find(evidenciaId);
    if (!e || e.estado !== 'subiendo') throw new Error('Esa subida ya no está en curso.');
    if (e.subido_por !== usuario.login) throw new Error('Solo quien inició la subida puede continuarla.');
    const sesion = Archivos.sesion(e.id);
    if (!sesion) throw new Error('La subida expiró; vuelve a intentarlo.');
    const inicio = Number(indice) * CONFIG.EVIDENCIAS.PARTE_BYTES;
    if (!(inicio >= 0) || inicio >= Number(e.tamano)) throw new Error('Parte inválida.');
    const r = Archivos.subirParte(sesion, inicio, base64, Number(e.tamano));
    if (!r.listo) return { listo: false };
    const listo = { archivo_id: r.archivoId, estado: '' };
    // Si el ticket se creó mientras subía, queda como borrador: solo entra al ticket con una versión nueva
    if (!e.ticket_id && (DB.table('alarmas').find(e.alarma_id) || {}).ticket_id) listo.borrador_de = usuario.login;
    DB.table('evidencias').update(e.id, listo);
    if (!e.borrador_de) bitacora_(e.alarma_id, e.ticket_id || '', usuario.login, 'evidencia', e.tipo + ': ' + e.nombre + ' (' + this.mb_(e.tamano) + ')');
    return { listo: true, id: e.id, tipo: e.tipo, nombre: e.nombre };
  },

  deAlarma: function (alarmaId) {
    const orden = (e) => Number(e.orden) || 9999;   // sin orden: captura de Samsara primero y después por fecha
    return DB.table('evidencias').where((e) => e.alarma_id === alarmaId && e.estado !== 'subiendo' && e.retirada !== true && !e.borrador_de)
      .sort((a, b) => orden(a) - orden(b) || (a.tipo === 'samsara' ? -1 : 0) - (b.tipo === 'samsara' ? -1 : 0) || new Date(a.creado_en) - new Date(b.creado_en));
  },

  /** Liga al ticket las evidencias que se subieron mientras la alarma estaba en atención. */
  vincular: function (alarmaId, ticketId) {
    const patches = {};
    this.deAlarma(alarmaId).filter((e) => !e.ticket_id).forEach((e) => { patches[e.id] = { ticket_id: ticketId }; });
    return DB.table('evidencias').updateMany(patches);
  },

  eliminar: function (evidenciaId, usuario) {
    const e = DB.table('evidencias').find(evidenciaId);
    if (!e) throw new Error('Evidencia no encontrada.');
    const alarma = DB.table('alarmas').find(e.alarma_id) || {};
    if (!puede_(usuario, 'supervisar') && e.subido_por !== usuario.login) throw new Error('Solo quien la subió o supervisión puede quitarla.');
    if (alarma.ticket_id || e.ticket_id) throw new Error('Esta evidencia ya es de un ticket: quítala desde "Corregir o dar seguimiento".');
    DB.table('evidencias').updateMany({ [e.id]: { alarma_id: 'eliminada:' + e.alarma_id, ticket_id: '' } });
    bitacora_(e.alarma_id, e.ticket_id, usuario.login, 'evidencia_eliminada', e.nombre);
    return true;
  },

  // ---------- Archivos desde el editor del ticket: son borradores hasta que se guarda la versión ----------
  /** Lo que este usuario tiene en borrador para el ticket (últimas 12 h), con límite para no llenar el almacenamiento. */
  cupoBorrador_: function (t, tipo, tamano, nombre, usuario) {
    const E = CONFIG.EVIDENCIAS;
    const hace = Date.now() - 12 * 3600000;
    const mios = DB.table('evidencias').where((e) => e.ticket_id === t.id && e.borrador_de === usuario.login && new Date(e.creado_en).getTime() >= hace);
    const max = { samsara: E.MAX_SAMSARA + 2, foto: E.MAX_FOTOS * 2, pdf: E.MAX_PDFS * 2, video: E.MAX_VIDEOS * 2 }[tipo];
    if (mios.filter((e) => e.tipo === tipo).length >= max) throw new Error('Tienes demasiados archivos sin guardar en este ticket. Guarda los cambios o intenta más tarde.');
    if ((tipo === 'pdf' || tipo === 'video') && tamano > E.MAX_MB_ARCHIVO * this.MB) throw new Error(nombre + ' pesa ' + this.mb_(tamano) + '; el máximo por archivo es ' + E.MAX_MB_ARCHIVO + ' MB.');
    if (mios.reduce((s, e) => s + (Number(e.tamano) || 0), 0) + tamano > E.MAX_MB_TICKET * 2 * this.MB) throw new Error('Los archivos sin guardar de este ticket ya ocupan demasiado espacio.');
  },
  ticketEditable_: function (ticketId, usuario) { return TicketVersionService.exigirAcceso_(DB.table('tickets').find(ticketId), usuario); },
  nuevoBorrador_: function (t, tipo, nombre, mime, tamano, usuario, extra) {
    return DB.table('evidencias').insert(Object.assign({ alarma_id: t.alarma_id, ticket_id: t.id, tipo: tipo, nombre: nombre, mime: mime, archivo_id: '',
      subido_por: usuario.login, creado_en: new Date(), tamano: tamano, estado: '', borrador_de: usuario.login }, extra));
  },
  subirBorrador: function (ticketId, tipo, nombre, mime, base64, usuario) {
    this.validarImagen_(tipo, mime, base64);
    const t = this.ticketEditable_(ticketId, usuario);
    const tamano = Math.round(base64.length * 0.75);
    const limpio = this.limpiarNombre_(nombre);
    this.cupoBorrador_(t, tipo, tamano, limpio, usuario);
    const archivo = Archivos.guardar(base64, mime, t.folio + '_' + tipo + '_' + Date.now() + '_' + limpio);
    const e = this.nuevoBorrador_(t, tipo, limpio, mime, tamano, usuario, { archivo_id: archivo });
    return { id: e.id, tipo: tipo, nombre: limpio, tamano: tamano };
  },
  iniciarBorrador: function (ticketId, tipo, nombre, mime, tamano, usuario) {
    this.validarAnexo_(tipo, mime, tamano);
    const t = this.ticketEditable_(ticketId, usuario);
    const limpio = this.limpiarNombre_(nombre);
    this.cupoBorrador_(t, tipo, Number(tamano), limpio, usuario);
    const sesion = Archivos.iniciarSubida(t.folio + '_' + tipo + '_' + Date.now() + '_' + limpio, mime, Number(tamano));
    const e = this.nuevoBorrador_(t, tipo, limpio, mime, Number(tamano), usuario, { estado: 'subiendo' });
    Archivos.guardarSesion(e.id, sesion);
    return { id: e.id, parte_bytes: CONFIG.EVIDENCIAS.PARTE_BYTES, nombre: limpio };
  },

  /**
   * Archivos que tendría el ticket, en su nuevo orden. Solo acepta los que ya tiene y los borradores de este usuario para
   * este ticket. Los límites se revisan al agregar: un ticket que ya los pasaba se puede corregir sin quitar archivos.
   */
  conjunto: function (t, actuales, ids, reemplazos, usuario) {
    if (!Array.isArray(ids) || ids.length > 100) throw new Error('Lista de archivos inválida.');
    const deTicket = {}, vistos = {};
    actuales.forEach((e) => { deTicket[e.id] = e; });
    const borradores = {};
    DB.table('evidencias').where((e) => e.ticket_id === t.id && e.borrador_de === usuario.login && e.retirada !== true).forEach((e) => { borradores[e.id] = e; });
    const lista = ids.map((id) => {
      if (vistos[id]) throw new Error('Hay un archivo repetido.');
      vistos[id] = true;
      if (deTicket[id]) return deTicket[id];
      const b = borradores[id];
      if (!b) throw new Error('Uno de los archivos no es de este ticket. Vuelve a abrirlo.');
      if (b.estado === 'subiendo' || !b.archivo_id) throw new Error(b.nombre + ': todavía no termina de subirse.');
      const anterior = reemplazos[id] || '';
      if (anterior && (!deTicket[anterior] || deTicket[anterior].tipo !== b.tipo)) throw new Error(b.nombre + ': el reemplazo debe ser del mismo tipo que el archivo anterior.');
      return { id: b.id, tipo: b.tipo, nombre: b.nombre, tamano: Number(b.tamano) || 0, reemplaza: anterior };
    });
    lista.forEach((e) => { if (e.reemplaza && !deTicket[e.id] && vistos[e.reemplaza]) throw new Error('El archivo reemplazado debe quitarse.'); });
    const E = CONFIG.EVIDENCIAS;
    const nombres = { samsara: 'captura(s) de Samsara', foto: 'fotos', pdf: 'PDF', video: 'videos' };
    const max = { samsara: E.MAX_SAMSARA, foto: E.MAX_FOTOS, pdf: E.MAX_PDFS, video: E.MAX_VIDEOS };
    Object.keys(max).forEach((tipo) => {
      const n = lista.filter((e) => e.tipo === tipo).length;
      if (n > max[tipo] && n > actuales.filter((e) => e.tipo === tipo).length) throw new Error('Máximo ' + max[tipo] + ' ' + nombres[tipo] + ' por ticket.');
    });
    const suma = (l) => l.reduce((s, e) => s + (Number(e.tamano) || 0), 0);
    if (suma(lista) > E.MAX_MB_TICKET * this.MB && suma(lista) > suma(actuales)) throw new Error('El ticket pasaría de ' + E.MAX_MB_TICKET + ' MB en archivos.');
    return lista;
  },

  /** Imagen de un ticket para verla en el editor (vigente o borrador propio). */
  ver: function (ticketId, evidenciaId, usuario) {
    const t = this.ticketEditable_(ticketId, usuario);
    const e = DB.table('evidencias').find(evidenciaId);
    if (!e || e.ticket_id !== t.id || (e.borrador_de && e.borrador_de !== usuario.login) || ['samsara', 'foto'].indexOf(e.tipo) === -1) throw new Error('Imagen no disponible.');
    const b = Archivos.base64(e.archivo_id);
    return { src: 'data:' + b.mime + ';base64,' + b.data, nombre: e.nombre };
  },
};
