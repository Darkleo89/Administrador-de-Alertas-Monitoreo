/**
 * Configuración → Integraciones (solo Admin): correo SMTP y webhooks de Samsara para producción (Docker).
 *  - Lo que NO es secreto se guarda en `parametros` (id "cfg_integraciones").
 *  - Las claves nunca pasan por `parametros`, la bitácora ni las respuestas: las maneja ServidorIntegraciones,
 *    que solo existe en producción. En Apps Script se rechazan antes de usarlas.
 */
const IntegracionesService = {
  CLAVE: 'cfg_integraciones',
  RUTA_WEBHOOK: '/webhooks/samsara',
  /** Puerto -> tipo de seguridad. Siempre cifrado: no se permite el puerto 25 ni conexiones sin TLS. */
  PUERTOS: { 465: 'SSL/TLS', 587: 'STARTTLS' },
  CLAVES: {
    correo_password: { seccion: 'correo', nombre: 'Contraseña del correo' },
    webhook_secreto: { seccion: 'webhook', nombre: 'Clave de firma del webhook' },
  },
  PREDET: {
    correo: { activo: false, servidor: '', puerto: 587, usuario: '', remitente: '', nombre: 'Monitoreo GAL', responder: '' },
    webhook: { activo: false, respaldo_min: 15, url_publicada: '' },
  },

  /** Configuración vigente: si Docker administra la conexión de correo, sus datos mandan sobre los guardados. */
  leer: function () {
    const c = this.leerGuardado_();
    const fijo = ServidorIntegraciones.correoDelServidor();
    if (fijo) Object.assign(c.correo, { servidor: fijo.servidor, puerto: Number(fijo.puerto), usuario: fijo.usuario });
    return c;
  },
  leerGuardado_: function () {
    let g = {};
    try { g = JSON.parse(Parametros.get(this.CLAVE) || '{}') || {}; } catch (e) { g = {}; }
    return { correo: Object.assign({}, this.PREDET.correo, g.correo), webhook: Object.assign({}, this.PREDET.webhook, g.webhook) };
  },

  /** Estado de una clave, campo por campo: aunque el servidor devolviera algo más, el valor nunca sale de aquí. */
  estadoClave_: function (clave) {
    const e = ServidorIntegraciones.estadoClave(clave) || {};
    return { nombre: this.CLAVES[clave].nombre, configurada: e.configurada === true, origen: e.origen === 'servidor' ? 'servidor' : e.configurada ? 'app' : '',
      actualizada_en: e.actualizada_en || '', actualizada_por: e.actualizada_por || '' };
  },

  admin: function () {
    const c = this.leer();
    const claves = {};
    Object.keys(this.CLAVES).forEach((k) => { claves[k] = this.estadoClave_(k); });
    const base = ServidorIntegraciones.urlPublica();
    return {
      disponible: ServidorIntegraciones.disponible(), mensaje: ServidorIntegraciones.MENSAJE, correo_fijo: !!ServidorIntegraciones.correoDelServidor(), correo: c.correo, webhook: c.webhook, claves: claves,
      puertos: Object.keys(this.PUERTOS).map((p) => ({ puerto: Number(p), seguridad: this.PUERTOS[p] })),
      receptor: this.receptor_(c.webhook),
      ruta_webhook: this.RUTA_WEBHOOK, url_webhook: base ? base + this.RUTA_WEBHOOK : '',
    };
  },

  // ---------- Receptor de pruebas (Apps Script) ----------
  /** null en producción. Nunca incluye la llave. */
  receptor_: function (w) {
    if (!ServidorIntegraciones.receptorPruebas()) return null;
    return Object.assign({ url_publicada: ServidorIntegraciones.urlPublicada() || w.url_publicada || '' }, this.soloEstado_(ServidorIntegraciones.estadoLlaveReceptor()));
  },
  soloEstado_: function (e) { return { configurada: e.configurada === true, actualizada_en: e.actualizada_en || '', actualizada_por: e.actualizada_por || '' }; },
  exigirReceptor_: function () { if (!ServidorIntegraciones.receptorPruebas()) throw new Error('El receptor de pruebas solo existe en Apps Script. En producción se usa la clave de firma.'); },

  /** Dirección de la app publicada: termina en /exec (la de desarrollo, /dev, pide iniciar sesión y Samsara no puede usarla). */
  urlExec_: function (v) {
    const u = this.texto_(v, 'Dirección publicada', 300);
    const partes = u.split('/');
    const dominio = partes.length >= 3 && partes[0] === 'https:' && partes[1] === '' && partes[2] === 'script.google.com';
    const ruta = partes.slice(3).join('/');
    if (!dominio || !/^(a\/macros\/[a-z0-9.-]+|macros|a\/[a-z0-9.-]+\/macros)\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(ruta)) {
      throw new Error('Dirección publicada: pega la dirección de la aplicación web que termina en /exec (no la de /dev).');
    }
    return u;
  },

  /** Crea la dirección con una llave nueva. Es la ÚNICA respuesta que la incluye, y solo esta vez. */
  activarReceptor: function (url, passwordAdmin, usuario) {
    this.exigirReceptor_();
    const base = this.urlExec_(url);
    AuthService.confirmarPassword(usuario.id, passwordAdmin);
    const habia = ServidorIntegraciones.estadoLlaveReceptor().configurada;
    this.guardar_('webhook', Object.assign({}, this.leerGuardado_().webhook, { url_publicada: base }), usuario);
    const llave = ServidorIntegraciones.crearLlaveReceptor(usuario.login);
    bitacora_('', '', usuario.login, 'integracion', 'Receptor de webhooks: ' + (habia ? 'dirección nueva (la anterior dejó de funcionar)' : 'se activó'));
    return { url: base + '?k=' + llave, integraciones: this.admin() };
  },

  desactivarReceptor: function (passwordAdmin, usuario) {
    this.exigirReceptor_();
    AuthService.confirmarPassword(usuario.id, passwordAdmin);
    ServidorIntegraciones.quitarLlaveReceptor();
    bitacora_('', '', usuario.login, 'integracion', 'Receptor de webhooks: se desactivó');
    return this.admin();
  },

  // ---------- Validación ----------
  /** Texto de una línea: sin saltos ni caracteres de control (evita inyectar encabezados en el correo). */
  texto_: function (v, etiqueta, max) {
    const s = String(v === null || v === undefined ? '' : v).trim();
    for (let i = 0; i < s.length; i++) { const n = s.charCodeAt(i); if (n < 32 || n === 127) throw new Error(etiqueta + ': no puede llevar saltos de línea ni caracteres especiales.'); }
    if (s.length > max) throw new Error(etiqueta + ': máximo ' + max + ' caracteres.');
    return s;
  },
  correo_: function (v, etiqueta) {
    const s = this.texto_(v, etiqueta, 200).toLowerCase();
    if (s && !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) throw new Error(etiqueta + ': escribe un correo válido (p. ej. monitoreo@empresa.com).');
    return s;
  },
  /** Solo el nombre del servidor: sin https, puerto ni ruta. No acepta direcciones IP ni equipos locales. */
  servidor_: function (v) {
    const s = this.texto_(v, 'Servidor SMTP', 200).toLowerCase();
    if (!s) return '';
    const partes = s.split('.');
    const bien = partes.length >= 2 && partes.every((p) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) && /^[a-z]/.test(partes[partes.length - 1]);
    if (!bien || ['localhost', 'local', 'internal'].indexOf(partes[partes.length - 1]) !== -1) {
      throw new Error('Servidor SMTP: escribe solo el nombre del servidor, sin https ni puerto (p. ej. mail.empresa.com).');
    }
    return s;
  },
  exigirProduccion_: function () {
    if (!ServidorIntegraciones.disponible()) throw new Error(ServidorIntegraciones.MENSAJE);
  },

  // ---------- Cambios ----------
  guardar_: function (seccion, nuevo, usuario) {
    const c = this.leerGuardado_();
    const antes = c[seccion];
    // Los datos de conexión que pone Docker no se copian a la base: si un día se quitan de Docker, no deben quedar unidos a otra clave.
    if (seccion === 'correo' && ServidorIntegraciones.correoDelServidor()) nuevo = Object.assign({}, nuevo, { servidor: antes.servidor, puerto: antes.puerto, usuario: antes.usuario });
    const cambios = Object.keys(nuevo).filter((k) => String(antes[k]) !== String(nuevo[k])).map((k) => k + ': ' + (antes[k] === '' ? '—' : antes[k]) + ' → ' + (nuevo[k] === '' ? '—' : nuevo[k]));
    c[seccion] = nuevo;
    Parametros.set(this.CLAVE, JSON.stringify({ correo: c.correo, webhook: c.webhook }));
    if (cambios.length) bitacora_('', '', usuario.login, 'integracion', (seccion === 'correo' ? 'Correo' : 'Webhooks') + ' · ' + cambios.join(' · '));
  },

  guardarCorreo: function (datos, usuario) {
    datos = datos || {};
    const antes = this.leer().correo;
    const nuevo = {
      activo: datos.activo === true, servidor: this.servidor_(datos.servidor), puerto: Number(datos.puerto),
      usuario: this.texto_(datos.usuario, 'Usuario', 200), remitente: this.correo_(datos.remitente, 'Correo remitente'),
      nombre: this.texto_(datos.nombre, 'Nombre del remitente', 60), responder: this.correo_(datos.responder, 'Responder a'),
    };
    if (!this.PUERTOS[nuevo.puerto]) throw new Error('Puerto: usa 587 (STARTTLS) o 465 (SSL/TLS).');
    if (nuevo.activo) this.exigirProduccion_();

    // La contraseña pertenece a un servidor y usuario concretos. Si cambian, hay que capturarla de nuevo: así nadie con
    // una sesión de Admin puede apuntar la app a otro servidor y quedarse con la contraseña guardada.
    const clave = this.estadoClave_('correo_password');
    const cambioDestino = ['servidor', 'puerto', 'usuario'].some((k) => String(antes[k]) !== String(nuevo[k]));
    let claveBorrada = false;
    if (cambioDestino && (clave.origen === 'servidor' || ServidorIntegraciones.correoDelServidor())) {
      throw new Error('La conexión del correo la administra el servidor (Docker): pide a sistemas que cambie ahí el servidor, el puerto, el usuario y la contraseña.');
    }
    if (clave.configurada && cambioDestino) {
      ServidorIntegraciones.borrarClave('correo_password');   // primero se borra; si falla, no se guarda el destino nuevo
      bitacora_('', '', usuario.login, 'integracion', 'Contraseña del correo: se borró porque cambió el servidor, el puerto o el usuario');
      nuevo.activo = false;
      claveBorrada = true;
    }
    if (nuevo.activo) {
      if (!nuevo.servidor || !nuevo.usuario || !nuevo.remitente) throw new Error('Para activar el correo faltan datos: servidor, usuario y correo remitente.');
      if (!clave.configurada) throw new Error('Para activar el correo, primero captura su contraseña.');
    }
    this.guardar_('correo', nuevo, usuario);
    return Object.assign(this.admin(), { clave_borrada: claveBorrada });
  },

  guardarWebhook: function (datos, usuario) {
    datos = datos || {};
    const nuevo = { activo: datos.activo === true, respaldo_min: Number(datos.respaldo_min), url_publicada: this.leerGuardado_().webhook.url_publicada };
    if (!(nuevo.respaldo_min >= 5 && nuevo.respaldo_min <= 60) || Math.floor(nuevo.respaldo_min) !== nuevo.respaldo_min) throw new Error('Lectura de respaldo: de 5 a 60 minutos, sin decimales.');
    if (nuevo.activo) {
      this.exigirProduccion_();
      if (ServidorIntegraciones.urlPublica().indexOf('https:' + '//') !== 0) throw new Error('Para activar los webhooks, sistemas debe configurar la dirección pública (https) del servidor.');
      if (!this.estadoClave_('webhook_secreto').configurada) throw new Error('Para activar los webhooks, primero captura la clave de firma de Samsara.');
    }
    this.guardar_('webhook', nuevo, usuario);
    return this.admin();
  },

  /** Revisa, en orden: producción, clave conocida, que no la administre Docker y la contraseña del Admin. */
  autorizarClave_: function (clave, passwordAdmin, usuario) {
    this.exigirProduccion_();
    if (!Object.prototype.hasOwnProperty.call(this.CLAVES, clave)) throw new Error('Clave desconocida.');
    if (this.estadoClave_(clave).origen === 'servidor') throw new Error(this.CLAVES[clave].nombre + ': la administra el servidor (Docker); no se cambia desde la app.');
    AuthService.confirmarPassword(usuario.id, passwordAdmin);
  },

  guardarClave: function (clave, valor, passwordAdmin, usuario) {
    this.exigirProduccion_();
    const v = String(valor === null || valor === undefined ? '' : valor);
    if (!v || v.length > 500) throw new Error('Escribe la clave (máximo 500 caracteres).');
    // La clave de Samsara viene en Base64 y hay que decodificarla: si se copió incompleta, ninguna firma coincidiría.
    if (clave === 'webhook_secreto' && !(/^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length % 4 === 0)) {
      throw new Error('La clave de firma no tiene el formato de Samsara (Base64). Cópiala completa y sin espacios.');
    }
    this.autorizarClave_(clave, passwordAdmin, usuario);
    ServidorIntegraciones.guardarClave(clave, v, usuario.login);
    bitacora_('', '', usuario.login, 'integracion', this.CLAVES[clave].nombre + ': se guardó una clave nueva');
    return this.admin();
  },

  /** Quita la clave y desactiva lo que la usaba. */
  quitarClave: function (clave, passwordAdmin, usuario) {
    this.autorizarClave_(clave, passwordAdmin, usuario);
    const seccion = this.CLAVES[clave].seccion;
    this.guardar_(seccion, Object.assign({}, this.leer()[seccion], { activo: false }), usuario);
    ServidorIntegraciones.borrarClave(clave);
    bitacora_('', '', usuario.login, 'integracion', this.CLAVES[clave].nombre + ': se quitó la clave');
    return this.admin();
  },

  /** Correo de prueba: solo al correo del Admin que lo pide (no se puede usar para escribirle a alguien más). */
  probarCorreo: function (usuario) {
    this.exigirProduccion_();
    const c = this.leer().correo;
    if (!usuario.email) throw new Error('Tu usuario no tiene correo. Agrégalo en Usuarios para recibir la prueba.');
    if (!c.servidor || !c.usuario || !c.remitente || !this.estadoClave_('correo_password').configurada) throw new Error('Completa y guarda los datos y la contraseña del correo antes de probar.');
    ServidorIntegraciones.probarCorreo(c, usuario.email);
    bitacora_('', '', usuario.login, 'integracion', 'Correo de prueba enviado a ' + usuario.email);
    return { enviado_a: usuario.email };
  },
};
