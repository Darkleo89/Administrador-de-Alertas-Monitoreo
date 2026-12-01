/**
 * Lo que solo puede hacer el servidor de producción (Docker): guardar claves cifradas, enviar por SMTP y recibir webhooks.
 * En Apps Script (zona de pruebas) NO está disponible: no guarda ni recibe ninguna clave.
 * En Docker se reemplaza por una versión con esta misma interfaz (contrato en docs/integraciones.md).
 * Ninguna función devuelve el valor de una clave.
 */
const ServidorIntegraciones = {
  PROP_LLAVE_: 'WEBHOOK_LLAVE',   // { hash, en, por }: solo el SHA-256 de la llave, nunca la llave

  MENSAJE: 'Disponible en producción (Docker). En la zona de pruebas no se guardan claves ni se hacen conexiones.',

  disponible: function () { return false; },

  // ---- Receptor de pruebas (solo Apps Script) ----
  // Apps Script no puede leer encabezados, así que no puede comprobar la firma de Samsara. En su lugar, la dirección lleva
  // una llave aleatoria. En Docker receptorPruebas() devuelve false: ahí se comprueba la firma.
  receptorPruebas: function () { return true; },
  /** Dirección pública de esta versión, o '' si la app se abrió con la dirección de desarrollo (/dev). */
  urlPublicada: function () {
    let u = '';
    try { u = ScriptApp.getService().getUrl() || ''; } catch (e) { u = ''; }
    return /\/exec$/.test(u) ? u : '';
  },
  leerLlave_: function () {
    try { return JSON.parse(getSetting_(this.PROP_LLAVE_, false) || '{}') || {}; } catch (e) { return {}; }
  },
  estadoLlaveReceptor: function () {
    const l = this.leerLlave_();
    return { configurada: !!l.hash, actualizada_en: l.en || '', actualizada_por: l.por || '' };
  },
  /** Crea una llave nueva (la anterior deja de servir). Es la única vez que se conoce su valor. */
  crearLlaveReceptor: function (quien) {
    const llave = Crypto.token();
    PropertiesService.getScriptProperties().setProperty(this.PROP_LLAVE_, JSON.stringify({ hash: Crypto.sha256Hex(llave), en: new Date().toISOString(), por: quien }));
    return llave;
  },
  quitarLlaveReceptor: function () { PropertiesService.getScriptProperties().deleteProperty(this.PROP_LLAVE_); },
  llaveReceptorValida: function (texto) {
    const hash = String(this.leerLlave_().hash || '');
    if (!hash || typeof texto !== 'string' || texto.length < 32 || texto.length > 200) return false;
    return Crypto.sha256Hex(texto) === hash;
  },

  /** Dirección pública del servidor, con https y sin diagonal final (variable PUBLIC_URL en Docker). */
  urlPublica: function () { return ''; },
  /** { configurada, origen: 'app' | 'servidor', actualizada_en, actualizada_por }. 'servidor' = secreto de Docker (manda sobre la app). */
  estadoClave: function (clave) { return { configurada: false, origen: '', actualizada_en: '', actualizada_por: '' }; },
  /**
   * { servidor, puerto, usuario } si Docker administra la conexión de correo; si no, null. La contraseña y su destino
   * van siempre juntos: si la contraseña es un secreto de Docker, estos tres datos también vienen de Docker.
   */
  correoDelServidor: function () { return null; },
  guardarClave: function (clave, valor, quien) { throw new Error(this.MENSAJE); },
  borrarClave: function (clave) { throw new Error(this.MENSAJE); },
  /** Envía un correo de prueba con la configuración guardada. */
  probarCorreo: function (configuracion, destinatario) { throw new Error(this.MENSAJE); },
};
