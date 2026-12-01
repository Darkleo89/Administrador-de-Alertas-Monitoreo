/**
 * Arma los correos de tickets y escalamientos. La entrega la hace `Correo` (MailApp en pruebas, SMTP en producción).
 */
const NotificationService = {
  /**
   * Ticket con el formato de "Platilla para Correo.pdf" (Plantillas.correo), fotos en línea
   * y el reporte PDF adjunto. remitente = { nombre, login, email } del monitorista.
   */
  enviarTicket: function (ticket, alarma, destinatarios, remitente) {
    remitente = remitente || {};
    const p = ReporteService.paqueteCorreo(ticket.id);
    const t = p.datos.ticket;
    const urgente = t.zona_riesgo === 'amenaza_inmediata' ? '[URGENTE] ' : '';
    const texto = [
      CONFIG.EMPRESA + ' — REPORTE DE INCIDENCIA (' + t.folio + ')',
      'Fecha: ' + Plantillas.fecha(t.fecha_ocurrencia) + '  Hora: ' + Plantillas.hora(t.fecha_ocurrencia) + '  Semana: ' + t.semana,
      'Unidad: ' + t.unidad_id + '  Conductor: ' + (t.operador || '-') + '  Ruta: ' + (t.ruta || '-'),
      'Incidencia: ' + (t.tipo_evento || t.categoria) + '  Lugar: ' + (t.lugar || '-'),
      '', t.descripcion, '', 'Atentamente, ' + p.datos.monitorista.nombre,
    ].join('\n');
    const opciones = remitente.email ? { replyTo: remitente.email } : {};
    const asunto = t.tipo_id || t.bandeja === 'seguridad_vial' ? Plantillas.asunto(t) : urgente + '[' + t.folio + '] Reporte de incidencia · ' + (t.tipo_evento || t.categoria) + ' · Unidad ' + t.unidad_id;
    Correo.enviar(Object.assign(opciones, {
      name: t.bandeja === 'seguridad_vial' ? 'Seguridad Vial GAL' : 'Monitoreo GAL',
      to: destinatarios.join(','),
      subject: asunto,
      htmlBody: p.html,
      body: texto,
      inlineImages: p.inlineImages,
      attachments: p.adjuntos,
    }));
    return { asunto: asunto, html: p.html, pdf: p.pdf, imagenes: p.imagenes };
  },

  /** Fe de erratas o Seguimiento. p = ReporteService.paqueteCorreo(...) con su asunto. */
  enviarCambios: function (p, destinatarios, remitente) {
    const c = p.datos.cambios;
    const lineas = (titulo, l) => { const v = l.filter((x) => !x.interno); return v.length ? ['', titulo].concat(v.map((x) => '- ' + x.etiqueta + ': ' + (x.antes ? '"' + x.antes + '" → ' : '') + (x.despues === '' ? '(se quitó)' : '"' + x.despues + '"'))) : []; };
    const texto = [p.asunto].concat(c.motivos.length ? ['Motivo: ' + c.motivos.join(' · ')] : [], lineas('Correcciones:', c.correcciones), lineas('Información nueva o actualizada:', c.novedades),
      ['', 'El reporte completo y actualizado va en el PDF adjunto.', 'Enviado por ' + c.autor]).join('\n');
    Correo.enviar(Object.assign(remitente && remitente.email ? { replyTo: remitente.email } : {}, {
      name: p.datos.ticket.bandeja === 'seguridad_vial' ? 'Seguridad Vial GAL' : 'Monitoreo GAL', to: destinatarios.join(','), subject: p.asunto,
      htmlBody: p.html, body: texto, inlineImages: p.inlineImages, attachments: p.adjuntos,
    }));
    return { asunto: p.asunto, html: p.html, pdf: p.pdf, imagenes: p.imagenes };
  },

  /** A quien recibió el reporte por error: solo el folio, sin datos del evento ni PDF. */
  enviarAvisoError: function (ticket, destinatarios) {
    const asunto = '[FE DE ERRATAS] Reporte enviado por error · ' + ticket.folio;
    const texto = 'El reporte ' + ticket.folio + ' se te envió por error y no te corresponde. Por favor, elimínalo y no lo compartas. Disculpa la molestia.';
    const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2330;background:#ffffff;padding:12px"><h2 style="color:#b91c1c;margin:0 0 8px">Fe de erratas</h2><p>' + this.esc_(texto) +
      '</p><p style="color:#555;font-size:12px">' + this.esc_(CONFIG.EMPRESA) + ' · Sistema de Monitoreo de Incidencias</p></div>';
    Correo.enviar({ name: ticket.bandeja === 'seguridad_vial' ? 'Seguridad Vial GAL' : 'Monitoreo GAL', to: destinatarios.join(','), subject: asunto, htmlBody: html, body: texto });
    return { asunto: asunto, html: html };
  },

  /** cambios: los que aún no se habían enviado (TicketVersionService.sinEnviar), para que el correo los indique. */
  enviarEscalamiento: function (ticket, motivo, destinatarios, cambios) {
    if (ticket.tipo_id) {
      // Modelo nuevo: el mismo correo del ticket, a la misma lista, con banda roja de ESCALADO y el motivo.
      const p = ReporteService.paqueteCorreo(ticket.id, { cambios: cambios });
      const banda = '<div style="font-family:Arial,sans-serif;background:#b91c1c;color:#fff;padding:12px 16px;font-size:16px;font-weight:bold;max-width:900px">' +
        '⚠ TICKET ESCALADO — requiere atención inmediata<div style="font-size:13px;font-weight:normal;margin-top:4px">Motivo: ' + this.esc_(motivo) +
        ' · Primer estatus: ' + (ticket.primer_estatus_en ? this.fmt_(ticket.primer_estatus_en) : 'SIN REGISTRAR') + '</div></div>';
      const asunto = '[ESCALADO] ' + Plantillas.asunto(p.datos.ticket);
      Correo.enviar({
        name: 'Monitoreo GAL', to: destinatarios.join(','),
        subject: asunto,
        htmlBody: banda + p.html, body: 'TICKET ESCALADO. Motivo: ' + motivo + '\n\n' + Plantillas.asunto(p.datos.ticket),
        inlineImages: p.inlineImages, attachments: p.adjuntos,
      });
      return { asunto: asunto, html: banda + p.html, pdf: p.pdf, imagenes: p.imagenes };
    }
    const filas = [
      ['Folio', ticket.folio], ['Motivo', motivo], ['Categoría', ticket.categoria],
      ['Unidad', ticket.unidad_id], ['Zona', ticket.zona_riesgo], ['Monitorista', ticket.monitorista],
      ['Primer estatus', ticket.primer_estatus_en ? this.fmt_(ticket.primer_estatus_en) : 'SIN REGISTRAR'],
      ['Ubicación', this.mapa_(ticket.lat, ticket.lng)],
    ];
    if (cambios) filas.push(['Cambios que aún no se habían enviado', cambios.difs.filter((x) => !x.interno).map((x) => x.etiqueta + ': ' + (x.despues || '(se quitó)')).join('; ')]);
    const asunto = '[ESCALAMIENTO] [' + ticket.folio + '] ' + ticket.categoria + ' - Unidad ' + ticket.unidad_id;
    const html = this.html_('Escalamiento de incidencia', filas);
    Correo.enviar({
      name: 'Monitoreo GAL',
      to: destinatarios.join(','),
      subject: asunto,
      htmlBody: html,
      body: filas.map((f) => f[0] + ': ' + String(f[1]).replace(/<[^>]+>/g, '')).join('\n'),
    });
    return { asunto: asunto, html: html };
  },

  esc_: function (v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  },
  mapa_: function (lat, lng, dir) {
    if (!lat || !lng) return this.esc_(dir || 'Sin coordenadas');
    return '<a href="https://maps.google.com/?q=' + lat + ',' + lng + '">' + this.esc_(dir || (lat + ', ' + lng)) + '</a>';
  },
  fmt_: function (d) {
    return d ? Utilities.formatDate(new Date(d), CONFIG_TZ_(), 'dd/MM/yyyy HH:mm') : '-';
  },
  html_: function (titulo, filas) {
    const safe = (k, v) => (['Ubicación', 'Evidencia Samsara'].indexOf(k) !== -1 ? v : this.esc_(v));
    return '<div style="font-family:Arial,sans-serif;font-size:14px">' +
      '<h2 style="color:#1f4e79;margin:0 0 8px">' + this.esc_(titulo) + '</h2>' +
      '<table cellpadding="6" style="border-collapse:collapse">' +
      filas.map((f) => '<tr><td style="border:1px solid #ddd;background:#f5f7fa;font-weight:bold">' + this.esc_(f[0]) +
        '</td><td style="border:1px solid #ddd">' + safe(f[0], f[1]) + '</td></tr>').join('') +
      '</table><p style="color:#888;font-size:12px">Generado por Monitoreo de Flota GAL</p></div>';
  },
};
