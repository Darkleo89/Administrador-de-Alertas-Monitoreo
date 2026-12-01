/**
 * Plantillas HTML del correo del ticket y del reporte PDF.
 * Estructura tomada de las fuentes del cuaderno NotebookLM "Analisis Caso de Negocio":
 *   - "Platilla para Correo.pdf"  -> Plantillas.correo()
 *   - "Plantilla de Reporte.pdf"  -> Plantillas.reporte()
 * Solo tablas y estilos en línea (compatibles con Gmail/Outlook y con el conversor HTML->PDF).
 *
 * `d` es el objeto que arma ReporteService.datos():
 *   { ticket, alarma, estacion, monitorista: {nombre, login}, evidencias: [{tipo, src, nombre}], seguimientos }
 */
const Plantillas = {
  COLOR: '#1f4e79',
  COLOR_SUAVE: '#eaf0f7',
  ACENTO: '#f59e0b',
  SOBRE: '#ffffff',
  CEBRA: '#f4f7fb',
  LOGOS: {},

  /** Toma colores y logos de Configuración → Diseño del reporte (d.diseno; si no viene, los guardados). */
  aplicar_: function (d) {
    const D = d.diseno || DisenoReporteService.paraPlantilla();
    this.COLOR = D.principal; this.COLOR_SUAVE = D.suave; this.ACENTO = D.acento; this.SOBRE = D.sobre; this.CEBRA = D.cebra;
    this.LOGOS = D.logos || {};
  },
  /** Etiquetas de clasificación junto al título: OCURRENCIA (rojo) / INCIDENCIA (color principal) / ESCALADO. */
  etiquetas_: function (t) {
    const pill = (txt, bg) => '<span style="display:inline-block;background:' + bg + ';color:#ffffff;font-size:10px;font-weight:bold;padding:2px 8px;border-radius:10px;margin:0 4px 0 0">' + txt + '</span>';
    if (t.bandeja === 'seguridad_vial') return pill('SEGURIDAD VIAL', '#6d28d9');
    return (t.clasificacion === 'Ocurrencia' ? pill('OCURRENCIA', '#b91c1c') : pill('INCIDENCIA', this.COLOR)) +
      (t.escalado_en ? pill('ESCALADO', '#b45309') : '') + (t.zona_riesgo === 'amenaza_inmediata' ? pill('AMENAZA INMEDIATA', '#b91c1c') : '');
  },
  /**
   * Encabezado con logo(s), título, etiquetas y caja de folio. modo 'pdf' (logo como data URI) o 'correo' (cid:logo_izq).
   */
  encabezado_: function (titulo, sub, t, modo) {
    const logo = (lado) => {
      const l = this.LOGOS[lado];
      if (!l) return '';
      const src = modo === 'correo' ? 'cid:' + l.cid : l.src;
      return '<td width="1%" style="padding:6px 12px 6px ' + (lado === 'izq' ? '0' : '12px') + ';vertical-align:middle;white-space:nowrap"><img src="' + src + '" alt="Logo" style="max-height:52px;max-width:150px;height:auto;display:block"></td>';
    };
    return '<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#ffffff">' +
      '<tr><td colspan="4" style="background:' + this.COLOR + ';height:6px;font-size:1px;line-height:6px">&nbsp;</td></tr>' +
      '<tr>' + logo('izq') +
        '<td style="padding:10px 4px;vertical-align:middle"><div style="font-size:17px;font-weight:bold;color:' + this.COLOR + '">' + this.esc(titulo) + '</div>' +
          '<div style="font-size:11px;color:#555;padding:3px 0 5px">' + sub + '</div>' + this.etiquetas_(t) + '</td>' +
        '<td width="1%" style="padding:10px 0 10px 8px;vertical-align:middle;white-space:nowrap"><div style="background:' + this.COLOR + ';color:' + this.SOBRE + ';padding:8px 12px;border-radius:6px;text-align:center">' +
          '<div style="font-size:10px;opacity:.85">FOLIO</div><div style="font-size:15px;font-weight:bold">' + this.esc(t.folio) + '</div>' +
          '<div style="font-size:10px;opacity:.85">' + this.fecha(t.fecha_ocurrencia) + ' · ' + this.hora(t.fecha_ocurrencia) + '</div></div></td>' + logo('der') +
      '</tr><tr><td colspan="4" style="background:' + this.ACENTO + ';height:3px;font-size:1px;line-height:3px">&nbsp;</td></tr></table>';
  },

  /**
   * Asunto del correo (formato del negocio):
   *   "A-126 - OCURRENCIA DAÑO A INFRAESTRUCTURA · GAL-TCK-..."  (si el tipo es Ocurrencia)
   *   "G-539 - TRANSITO LENTO · GAL-TCK-..."                    (si es Incidencia)
   * El correo de escalamiento agrega el prefijo [ESCALADO] (NotificationService.enviarEscalamiento).
   */
  asunto: function (t) {
    if (t.bandeja === 'seguridad_vial') {
      return 'SEGURIDAD VIAL - ' + String(t.unidad_id || 'SIN UNIDAD').toUpperCase() + ' - ' + String(t.tipo_evento || '').toUpperCase() + ' · ' + t.folio;
    }
    return String(t.unidad_id || 'SIN UNIDAD').toUpperCase() + ' - ' + (t.clasificacion === 'Ocurrencia' ? 'OCURRENCIA ' : '') +
      String(t.tipo_evento || t.categoria || '').toUpperCase() + ' · ' + t.folio;
  },

  esc: function (v) {
    return String(v === null || v === undefined || v === '' ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },
  val: function (v) { return v === null || v === undefined || v === '' ? '—' : this.esc(v); },
  /** Lista de anexos. En el correo dice si va adjunto o el enlace para verlo; en el PDF, solo nombre y tamaño. */
  listaAnexos: function (anexos, correo) {
    const tipo = { pdf: 'PDF', video: 'Video' };
    return anexos.map((a) => {
      const mb = (Number(a.tamano || 0) / 1048576).toFixed(1) + ' MB';
      let como = '';
      if (correo && a.modo === 'adjunto') como = ' — <b>adjunto en este correo</b>';
      else if (correo && a.modo === 'enlace') como = ' — <a href="' + this.esc(a.enlace) + '">ver / descargar</a> (no cupo en el correo)';
      else if (correo && a.modo === 'previo') como = ' — sin cambios desde el correo anterior';
      else if (correo && a.modo === 'pedir') como = ' — <b>no cupo en el correo</b>; solicítalo a la Central de Monitoreo';
      else if (correo) como = ' — disponible en el sistema';
      return '<div style="padding:3px 0">📎 ' + this.esc(a.nombre) + ' <span style="color:#666">(' + tipo[a.tipo] + ' · ' + mb + ')</span>' + como + '</div>';
    }).join('') + (correo ? '' : '<div style="color:#666;padding-top:4px">Los anexos se envían con el correo del ticket y quedan guardados en el sistema.</div>');
  },
  fecha: function (d) { return d ? Utilities.formatDate(new Date(d), CONFIG_TZ_(), 'dd/MM/yyyy') : '—'; },
  hora: function (d) { return d ? Utilities.formatDate(new Date(d), CONFIG_TZ_(), 'HH:mm') : '—'; },
  coords: function (t) { return t.lat && t.lng ? Number(t.lat).toFixed(6) + ', ' + Number(t.lng).toFixed(6) : ''; },
  mapaUrl: function (t) { return t.lat && t.lng ? 'https://maps.google.com/?q=' + t.lat + ',' + t.lng : ''; },
  seccion: function (titulo) {
    return '<tr><td style="padding:18px 0 6px"><div style="border-left:5px solid ' + this.ACENTO + ';padding:5px 10px;font-weight:bold;font-size:14px;color:' + this.COLOR + ';background:' + this.COLOR_SUAVE + '">' + this.esc(titulo) + '</div></td></tr>';
  },

  /** Cambios desde el último correo: correcciones (decía / debe decir) e información nueva. Los datos internos no se muestran. */
  bloqueCambios: function (c) {
    const errata = c.tipo === 'fe_erratas';
    const color = c.escalamiento ? '#b45309' : errata ? '#b91c1c' : this.COLOR;
    const sobre = c.escalamiento || errata ? '#ffffff' : this.SOBRE;
    const th = (t) => '<td style="background:' + this.COLOR_SUAVE + ';font-size:11px;font-weight:bold;padding:6px 8px;border:1px solid #c9d3df;color:#1d2330">' + t + '</td>';
    const td = (t, extra) => '<td style="font-size:12px;padding:7px 8px;border:1px solid #c9d3df;vertical-align:top;white-space:pre-wrap;background:#ffffff;color:#1d2330;' + (extra || '') + '">' + t + '</td>';
    const visibles = (l) => l.filter((x) => !x.interno);
    const tabla = (titulo, l, c1, c2) => {
      const v = visibles(l);
      if (!v.length) return '';
      return '<div style="font-weight:bold;font-size:13px;margin:10px 0 4px;color:#1d2330">' + titulo + '</div><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">' +
        '<tr>' + th('Dato') + th(c1) + th(c2) + '</tr>' + v.map((x) => '<tr>' + td('<b>' + this.esc(x.etiqueta) + '</b>') + td(this.val(x.antes), 'color:#b91c1c') + td(x.despues === '' ? '(Se quitó)' : this.esc(x.despues), 'font-weight:bold') + '</tr>').join('') + '</table>';
    };
    const internos = c.difs.some((x) => x.interno && x.id.indexOf('campo:correos_') === 0);
    return '<div style="border:2px solid ' + color + ';border-radius:6px;margin:4px 0 12px;overflow:hidden">' +
      '<div style="background:' + color + ';color:' + sobre + ';padding:8px 12px;font-weight:bold;font-size:15px">' + (c.escalamiento ? 'CAMBIOS QUE AÚN NO SE HABÍAN ENVIADO' : errata ? 'FE DE ERRATAS' : 'SEGUIMIENTO') + '</div>' +
      '<div style="padding:8px 12px 12px;font-size:13px;color:#1d2330">' +
      (c.escalamiento ? 'Este escalamiento ya incluye los datos actuales.' : errata ? 'Se corrige la información enviada anteriormente. <b>Este reporte sustituye al anterior.</b>' : 'Se actualiza la información del reporte.') +
      (c.motivos && c.motivos.length ? '<div style="margin-top:6px;white-space:pre-wrap"><b>Motivo:</b> ' + c.motivos.map((m) => this.esc(m)).join(' · ') + '</div>' : '') +
      tabla('Correcciones', c.correcciones, 'Decía', 'Debe decir') + tabla('Información nueva o actualizada', c.novedades, 'Antes', 'Ahora') +
      (internos ? '<div style="margin-top:8px">También se actualizaron los destinatarios de este reporte.</div>' : '') +
      (c.autor ? '<div style="margin-top:8px;font-size:12px;color:#555">Enviado por ' + this.esc(c.autor) + '</div>' : '') + '</div></div>';
  },
  textoVersion_: function (v) {
    return v ? 'Versión ' + Number(v.numero) + ' · ' + this.esc(v.tipo) + ' · ' + this.fecha(v.fecha) + ' ' + this.hora(v.fecha) : '';
  },

  /** Correo del ticket ("Platilla para Correo.pdf"). Las imágenes usan cid:evN (inlineImages). */
  correo: function (d, modo) {
    this.aplicar_(d);
    const t = d.ticket;
    const sv = t.bandeja === 'seguridad_vial';
    const video = sv && t.url_video ? '<br><br><b>Video del evento:</b> <a href="' + this.esc(t.url_video) + '" style="color:' + this.COLOR + '">' + this.esc(t.url_video) + '</a>' : '';
    const th = 'style="background:' + this.COLOR + ';color:' + this.SOBRE + ';font-size:11px;font-weight:bold;padding:6px 5px;border:1px solid #c9d3df;text-align:center"';
    const td = 'style="font-size:12px;padding:7px 5px;border:1px solid #c9d3df;text-align:center;vertical-align:top;background:#ffffff;color:#1d2330"';
    const mapa = this.mapaUrl(t) ? '<a href="' + this.esc(this.mapaUrl(t)) + '" style="color:' + this.COLOR + '">Ver en Maps</a>' : '—';
    const fila1 = [['FECHA', this.fecha(t.fecha_ocurrencia)], ['SEMANA', this.val(t.semana)], [sv ? 'ANALISTA' : 'MONITORISTA', this.val(d.monitorista.nombre)],
      ['UNIDAD', this.val(t.unidad_id)], ['REMOLQUE', this.val([t.remolque1, t.remolque2].filter(Boolean).join(' / '))],
      ['CONDUCTOR', this.val(t.operador)], ['RUTA', this.val(t.ruta)]];
    const fila2 = [['OPERACIÓN', this.val(t.operacion)], ['SUPERVISOR', this.val(t.supervisor)], [sv ? 'CONDUCTA' : 'INCIDENCIA', this.val(t.tipo_evento || t.categoria)],
      ['LUGAR', this.val(t.lugar)], ['HORA', this.hora(t.fecha_ocurrencia)], ['UBICACIÓN MAPA', mapa], ['COORDENADAS', this.val(this.coords(t))]];
    const grid = (fila) => '<tr>' + fila.map((c) => '<td ' + th + '>' + c[0] + '</td>').join('') + '</tr><tr>' + fila.map((c) => '<td ' + td + '>' + c[1] + '</td>').join('') + '</tr>';
    const fotos = d.evidencias.length
      ? d.evidencias.map((e, i) => '<img src="cid:ev' + i + '" alt="' + this.esc(e.nombre) + '" style="width:31%;max-width:240px;margin:0 1% 8px 0;border:1px solid #c9d3df;border-radius:4px">').join('')
      : '<span style="color:#888">Sin evidencia adjunta.</span>';
    const banda = (txt) => '<div style="background:#b91c1c;color:#fff;padding:6px 10px;font-weight:bold;margin-bottom:8px">' + txt + '</div>';
    const urgente = t.zona_riesgo === 'amenaza_inmediata' ? banda('URGENTE · AMENAZA INMEDIATA')
      : (t.escalado_en && t.clasificacion === 'Ocurrencia' ? banda('OCURRENCIA · ESCALAMIENTO INMEDIATO') : t.escalado_en && t.atencion_desde ? banda('CASO ESCALADO') : '');

    // Fondo y color explícitos: evita que el modo oscuro del cliente de correo vuelva ilegible el texto.
    return '<div style="font-family:Arial,Helvetica,sans-serif;color:#1d2330;background:#ffffff;max-width:900px;padding:12px">' +
      '<table width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="border-collapse:collapse;background:#ffffff;color:#1d2330">' +
      '<tr><td>' + this.encabezado_(CONFIG.EMPRESA.toUpperCase() + (sv ? ' — REPORTE DE SEGURIDAD VIAL' : ' — REPORTE DE INCIDENCIA'),
        this.esc(t.categoria) + (t.circuito ? ' · Circuito ' + this.esc(t.circuito) : '') + (d.version && Number(d.version.numero) > 1 ? '<br>' + this.textoVersion_(d.version) : ''), t, modo || 'correo') + '</td></tr>' +
      (d.cambios ? '<tr><td style="padding-top:10px">' + this.bloqueCambios(d.cambios) + '</td></tr>' : '') +
      '<tr><td style="padding:14px 0 4px;font-size:14px">' + urgente + (d.cambios ? 'Reporte completo con la información vigente:' : sv ? 'Buen día, Seguridad Vial reporta la siguiente conducta de riesgo detectada en cámara, con la investigación y evidencias, para su conocimiento y las acciones que correspondan:'
        : 'Buen día, se reporta la siguiente incidencia para su conocimiento y seguimiento:') + '</td></tr>' +
      this.seccion(sv ? '▌ DATOS DEL EVENTO' : '▌ DATOS DE LA INCIDENCIA') +
      '<tr><td><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">' + grid(fila1) + grid(fila2) + '</table></td></tr>' +
      this.seccion(sv ? '▌ INVESTIGACIÓN' : '▌ DESCRIPCIÓN DE LA INCIDENCIA') +
      '<tr><td style="font-size:13px;line-height:1.5;padding:4px 2px;white-space:pre-wrap">' + this.esc(t.descripcion) +
        (t.acciones ? '<br><br><b>' + (sv ? 'Acción con el conductor' : 'Acciones realizadas') + ':</b> ' + this.esc(t.acciones) : '') + video +
        (t.contacto_operador ? '<br><b>Contacto con el operador:</b> ' + this.esc(t.contacto_operador) : '') + '</td></tr>' +
      this.seccion('▌ EVIDENCIA FOTOGRÁFICA') +
      '<tr><td style="padding:4px 0">' + fotos + '</td></tr>' +
      ((d.anexos || []).length ? this.seccion('▌ ANEXOS (PDF Y VIDEO)') + '<tr><td style="padding:4px 0;font-size:13px">' + this.listaAnexos(d.anexos, true) + '</td></tr>' : '') +
      (sv || !t.sla_escalamiento_en ? '<tr><td style="font-size:12px;color:#555;padding:8px 0">Reporte completo en PDF adjunto.</td></tr>'
        : '<tr><td style="font-size:12px;color:#555;padding:8px 0">SLA: primer estatus antes de las <b>' + this.hora(t.sla_primer_estatus_en) +
        '</b> · escalamiento a las <b>' + this.hora(t.sla_escalamiento_en) + '</b> (' + this.esc(t.zona_riesgo) + '). Reporte completo en PDF adjunto.</td></tr>') +
      '<tr><td style="font-size:14px;padding:14px 0 4px">Sin otro particular, quedo en espera de su seguimiento y atención a la brevedad posible.</td></tr>' +
      '<tr><td style="font-size:14px;padding:4px 0 18px">Atentamente,<br><b>' + this.esc(d.monitorista.nombre) + '</b><br><span style="color:#555;font-size:12px">' + (sv ? 'Analista de Seguridad Vial'
        : 'Monitorista · ' + this.esc(d.estacion ? d.estacion.nombre : '') + ' · Turno ' + this.esc(t.turno)) + '</span></td></tr>' +
      '<tr><td style="background:' + this.COLOR + ';color:' + this.SOBRE + ';padding:8px 10px;font-size:11px;text-align:center;border-top:3px solid ' + this.ACENTO + '">' +
        this.esc(CONFIG.EMPRESA) + ' | Sistema de Monitoreo de Incidencias | Uso Interno</td></tr>' +
      '</table></div>';
  },

  /** Reporte PDF ("Plantilla de Reporte.pdf"). Las imágenes van como data URI en e.src. */
  reporte: function (d) {
    this.aplicar_(d);
    const t = d.ticket;
    const sv = t.bandeja === 'seguridad_vial';
    const lbl = 'style="font-size:10px;color:#64748b;font-weight:bold;padding:6px 8px 1px;text-transform:uppercase;letter-spacing:.3px"';
    const vl = 'style="font-size:13px;color:#1d2330;padding:0 8px 6px"';
    let z = 0;   // filas alternadas
    const campo = (l, v, bg) => '<td width="50%" style="vertical-align:top;background:' + bg + ';border-bottom:1px solid #e1e6ed"><div ' + lbl + '>' + l + '</div><div ' + vl + '>' + v + '</div></td>';
    const fila = (a, b) => { const bg = (z++ % 2) ? this.CEBRA : '#ffffff'; return '<tr>' + campo(a[0], a[1], bg) + (b ? campo(b[0], b[1], bg) : '<td style="background:' + bg + ';border-bottom:1px solid #e1e6ed"></td>') + '</tr>'; };
    const caja = (titulo, filas) => { z = 0; return '<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #c9d3df;border-collapse:collapse;margin-bottom:10px">' +
      '<tr><td colspan="2" style="background:' + this.COLOR + ';color:' + this.SOBRE + ';font-weight:bold;font-size:12px;padding:6px 8px;border-left:5px solid ' + this.ACENTO + '">' + titulo + '</td></tr>' + filas + '</table>'; };
    const samsara = d.evidencias.filter((e) => e.tipo === 'samsara');
    const fotos = d.evidencias.filter((e) => e.tipo !== 'samsara');
    const img = (e, w) => '<img src="' + e.src + '" style="width:' + w + ';border:1px solid #c9d3df">';
    const gridFotos = () => {
      if (!fotos.length) return '<div style="color:#888;font-size:12px;padding:6px">Sin evidencias fotográficas.</div>';
      let html = '<table width="100%" cellpadding="4" cellspacing="0">';
      for (let i = 0; i < fotos.length; i += 3) {
        html += '<tr>' + [0, 1, 2].map((k) => '<td width="33%" style="vertical-align:top;text-align:center">' + (fotos[i + k] ? img(fotos[i + k], '100%') : '') + '</td>').join('') + '</tr>';
      }
      return html + '</table>';
    };
    const seguimiento = (d.seguimientos || []).filter((s) => ['primer_estatus', 'nota', 'seguimiento', 'escalar', 'cerrar', 'reabrir'].indexOf(s.accion) !== -1);
    const nombresAccion = { primer_estatus: 'Primer estatus', nota: 'Nota', seguimiento: 'Seguimiento', escalar: 'Escalamiento', cerrar: 'Cierre', reabrir: 'Reapertura' };

    return '<html><head><meta charset="utf-8"></head><body style="font-family:Arial,Helvetica,sans-serif;color:#1d2330;background:#ffffff;margin:24px">' +
      this.encabezado_((sv ? 'REPORTE DE SEGURIDAD VIAL No. ' : 'REPORTE DE INCIDENCIA No. ') + t.folio,
        this.esc(CONFIG.EMPRESA) + (sv ? ' · Seguridad Vial · Generado ' : ' · Central de Monitoreo · Generado ') + this.fecha(new Date()) + ' ' + this.hora(new Date()) +
          (d.version ? '<br><b>' + this.textoVersion_(d.version) + '</b>' : ''), t, 'pdf') +
      '<div style="height:12px"></div>' +

      caja('DATOS GENERALES',
        fila([sv ? 'Analista' : 'Monitorista', this.val(d.monitorista.nombre)], sv ? ['Área', 'Seguridad Vial'] : ['Turno', this.val(t.turno)]) +
        fila(['Fecha de ocurrencia', this.fecha(t.fecha_ocurrencia)], ['Semana No.', this.val(t.semana)])) +

      '<table width="100%" cellpadding="0" cellspacing="0"><tr><td width="50%" style="vertical-align:top;padding-right:5px">' +
        caja('DATOS DE LA UNIDAD',
          fila(['Unidad', this.val(t.unidad_id)], ['Remolque #1', this.val(t.remolque1)]) +
          fila(['Remolque #2', this.val(t.remolque2)], ['Dolly', this.val(t.dolly)])) +
      '</td><td width="50%" style="vertical-align:top;padding-left:5px">' +
        caja('DATOS DEL CONDUCTOR',
          fila(['Conductor', this.val(t.operador)], ['Supervisor', this.val(t.supervisor)]) +
          fila(['Circuito', this.val(t.circuito)], null)) +
      '</td></tr></table>' +

      caja('DATOS DE LA INCIDENCIA',
        fila(['Tipo de incidencia', this.val(t.tipo_evento || t.categoria)], ['Cliente', this.val(t.cliente)]) +
        fila(['Lugar de incidencia', this.val(t.lugar)], ['Coordenadas', this.val(this.coords(t))]) +
        fila(['Hora', this.hora(t.fecha_ocurrencia)], ['Ruta', this.val(t.ruta)]) +
        fila(['Categoría / Zona', this.val(t.categoria + ' · ' + t.zona_riesgo)], ['Estación', this.val(d.estacion ? d.estacion.nombre : '')])) +

      caja(sv ? 'INVESTIGACIÓN' : 'DESCRIPCIÓN DE LA INCIDENCIA',
        '<tr><td colspan="2" style="font-size:13px;line-height:1.5;padding:8px;white-space:pre-wrap">' + this.esc(t.descripcion) +
        (t.acciones ? '<br><br><b>' + (sv ? 'Acción con el conductor' : 'Acciones realizadas') + ':</b> ' + this.esc(t.acciones) : '') +
        (sv && t.url_video ? '<br><b>Video del evento:</b> ' + this.esc(t.url_video) : '') +
        (t.contacto_operador ? '<br><b>Contacto con el operador:</b> ' + this.esc(t.contacto_operador) : '') + '</td></tr>') +

      caja('EVIDENCIA DE PLATAFORMA SAMSARA',
        '<tr><td colspan="2" style="padding:8px;text-align:center">' +
        (samsara.length ? samsara.map((e) => img(e, '90%')).join('<br>') : '<div style="color:#888;font-size:12px">Sin captura de Samsara.</div>') +
        (d.alarma && d.alarma.url_origen ? '<div style="font-size:11px;padding-top:4px">Evento en Samsara: ' + this.esc(d.alarma.url_origen) + '</div>' : '') + '</td></tr>') +

      caja('EVIDENCIAS FOTOGRÁFICAS', '<tr><td colspan="2" style="padding:4px">' + gridFotos() + '</td></tr>') +
      ((d.anexos || []).length ? caja('ANEXOS (PDF Y VIDEO)', '<tr><td colspan="2" style="padding:6px 8px;font-size:12px">' + this.listaAnexos(d.anexos, false) + '</td></tr>') : '') +

      (seguimiento.length ? caja('SEGUIMIENTO',
        seguimiento.map((s) => '<tr><td colspan="2" style="font-size:12px;padding:5px 8px;border-bottom:1px solid #e1e6ed;white-space:pre-wrap"><b>' + this.fecha(s.creado_en) + ' ' + this.hora(s.creado_en) +
          ' · ' + this.esc(nombresAccion[s.accion] || s.accion) + '</b> (' + this.esc(s.usuario) + '): ' + this.esc(s.nota) + '</td></tr>').join('')) : '') +

      '<div style="background:' + this.COLOR + ';color:' + this.SOBRE + ';border-top:3px solid ' + this.ACENTO + ';margin-top:14px;padding:7px 8px;font-size:10px;text-align:center">' +
        this.esc(CONFIG.EMPRESA) + ' | Sistema de Monitoreo de Incidencias | Uso Interno · Estatus del ticket: ' + this.esc(t.estatus) + '</div>' +
      '</body></html>';
  },
};
