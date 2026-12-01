/**
 * Diseño del reporte PDF y del correo del ticket: colores corporativos y logos (Configuración → Diseño del reporte).
 * Se guarda en la tabla `parametros` (id "cfg_diseno_reporte"). Los logos se guardan como archivos (integración Archivos)
 * porque no caben en una celda; aquí solo queda su id. En Docker: mismo registro y el archivo en el almacenamiento.
 */
const DisenoReporteService = {
  CLAVE: 'cfg_diseno_reporte',
  PREDET: { principal: '#1f4e79', acento: '#f59e0b', logos: 'uno', logo_izq: null, logo_der: null },
  MIMES: ['image/png', 'image/jpeg'],
  MAX_KB: 300,
  cache_: null,

  leer: function () {
    let g = {};
    try { g = JSON.parse(Parametros.get(this.CLAVE) || '{}') || {}; } catch (e) { g = {}; }
    return Object.assign({}, this.PREDET, g);
  },
  guardar_: function (c, usuario, nota) {
    const limpio = { principal: c.principal, acento: c.acento, logos: c.logos, logo_izq: c.logo_izq || null, logo_der: c.logo_der || null };
    Parametros.set(this.CLAVE, JSON.stringify(limpio));
    this.cache_ = null;
    bitacora_('', '', usuario.login, 'parametro', 'Diseño del reporte: ' + nota);
    return this.leer();
  },

  /** '#1F4E79' -> '#1f4e79'; null si no es un color hex de 6 dígitos. */
  hex: function (v) {
    const s = String(v || '').trim().toLowerCase();
    if (s.length !== 7 || s.charAt(0) !== '#') return null;
    for (let i = 1; i < 7; i++) if ('0123456789abcdef'.indexOf(s.charAt(i)) === -1) return null;
    return s;
  },
  rgb_: function (h) { return [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16)); },
  aHex_: function (c) { return '#' + c.map((x) => ('0' + Math.max(0, Math.min(255, Math.round(x))).toString(16)).slice(-2)).join(''); },
  /** Mezcla el color con blanco (f = 0..1 de blanco). */
  claro: function (h, f) { return this.aHex_(this.rgb_(h).map((x) => x + (255 - x) * f)); },
  /** Texto legible sobre ese fondo: blanco o casi negro (contraste WCAG). */
  textoSobre: function (h) {
    const l = this.rgb_(h).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    const lum = 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
    return (1.05) / (lum + 0.05) >= 4.5 ? '#ffffff' : '#1d2330';
  },

  guardarColores: function (datos, usuario) {
    const c = this.leer();
    const p = this.hex(datos.principal), a = this.hex(datos.acento);
    if (!p) throw new Error('Color principal inválido: escribe un código hex como #1F4E79.');
    if (!a) throw new Error('Color de acento inválido: escribe un código hex como #F59E0B.');
    if (['uno', 'dos'].indexOf(datos.logos) === -1) throw new Error('Opción de logos inválida.');
    c.principal = p; c.acento = a; c.logos = datos.logos;
    return this.guardar_(c, usuario, 'principal ' + p + ', acento ' + a + ', ' + (c.logos === 'dos' ? 'dos logos' : 'un logo'));
  },

  guardarLogo: function (lado, nombre, mime, base64, usuario) {
    if (['izq', 'der'].indexOf(lado) === -1) throw new Error('Lado inválido.');
    if (this.MIMES.indexOf(mime) === -1) throw new Error('El logo debe ser PNG o JPG.');
    const kb = Math.round(String(base64 || '').length * 3 / 4 / 1024);
    if (!kb) throw new Error('Archivo vacío.');
    if (kb > this.MAX_KB) throw new Error('El logo pesa ' + kb + ' KB; el máximo es ' + this.MAX_KB + ' KB.');
    const id = Archivos.guardar(base64, mime, 'logo_' + lado + '_' + String(nombre || 'logo').slice(0, 60));
    const c = this.leer();
    c['logo_' + lado] = { id: id, mime: mime, nombre: String(nombre || '').slice(0, 80), kb: kb };
    return this.guardar_(c, usuario, 'logo ' + (lado === 'izq' ? 'de la empresa' : 'derecho') + ' = ' + nombre);
  },
  quitarLogo: function (lado, usuario) {
    if (['izq', 'der'].indexOf(lado) === -1) throw new Error('Lado inválido.');
    const c = this.leer();
    c['logo_' + lado] = null;
    return this.guardar_(c, usuario, 'sin logo ' + (lado === 'izq' ? 'de la empresa' : 'derecho'));
  },
  restablecerColores: function (usuario) {
    const c = this.leer();
    c.principal = this.PREDET.principal; c.acento = this.PREDET.acento;
    return this.guardar_(c, usuario, 'colores predeterminados');
  },

  /**
   * Lo que usan las plantillas. `borrador` (solo vista previa del Admin) cambia colores/opción sin guardar.
   * conImagenes: true -> logos como data URI (PDF y vista previa); false -> solo los blobs para el correo (cid:logo_izq / cid:logo_der).
   */
  paraPlantilla: function (borrador) {
    const c = Object.assign({}, this.leer());
    if (borrador) {
      const p = this.hex(borrador.principal), a = this.hex(borrador.acento);
      if (p) c.principal = p;
      if (a) c.acento = a;
      if (['uno', 'dos'].indexOf(borrador.logos) !== -1) c.logos = borrador.logos;
    }
    const logos = {};
    ['izq', 'der'].forEach((lado) => {
      const l = c['logo_' + lado];
      if (!l || (lado === 'der' && c.logos !== 'dos')) return;
      try {
        const b = Archivos.base64(l.id);
        logos[lado] = { src: 'data:' + b.mime + ';base64,' + b.data, id: l.id, cid: 'logo_' + lado };
      } catch (e) { console.warn('Logo no disponible: ' + l.id); }
    });
    return { principal: c.principal, acento: c.acento, suave: this.claro(c.principal, 0.88), cebra: this.claro(c.principal, 0.95),
      sobre: this.textoSobre(c.principal), logos: logos };
  },

  /** Pantalla del Admin: configuración + logos guardados como data URI (para mostrarlos y sacar la paleta). */
  admin: function () {
    const c = this.leer();
    const vistas = {};
    ['izq', 'der'].forEach((lado) => {
      const l = c['logo_' + lado];
      if (!l) return;
      try { const b = Archivos.base64(l.id); vistas[lado] = 'data:' + b.mime + ';base64,' + b.data; } catch (e) { vistas[lado] = ''; }
    });
    return { config: c, logos_vista: vistas, predeterminado: this.PREDET, max_kb: this.MAX_KB };
  },
};
