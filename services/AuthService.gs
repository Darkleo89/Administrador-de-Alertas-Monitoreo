/**
 * Autenticación propia: usuario + contraseña, sesiones con token.
 *  - Contraseñas: PBKDF2-HMAC-SHA256 con sal por usuario, formato "pbkdf2$iter$salHex$hashHex".
 *  - Sesiones: se guarda solo el SHA-256 del token (si alguien ve la hoja no puede usar la sesión).
 *  - Bloqueo tras CONFIG.AUTH.MAX_INTENTOS fallidos durante CONFIG.AUTH.BLOQUEO_MIN.
 */
const AuthService = {
  hashPassword: function (password, iteraciones) {
    const iter = iteraciones || CONFIG.AUTH.PBKDF2_ITERACIONES;
    const sal = Crypto.token().slice(0, 32);
    const hash = Crypto.hex(pbkdf2_(Crypto.utf8(password), Crypto.fromHex(sal), iter));
    return ['pbkdf2', iter, sal, hash].join('$');
  },

  verificarPassword: function (password, almacenado) {
    const p = String(almacenado || '').split('$');
    if (p.length !== 4 || p[0] !== 'pbkdf2') return false;
    const calc = Crypto.hex(pbkdf2_(Crypto.utf8(password), Crypto.fromHex(p[2]), Number(p[1])));
    let diff = calc.length ^ p[3].length;            // comparación en tiempo constante
    for (let i = 0; i < calc.length && i < p[3].length; i++) diff |= calc.charCodeAt(i) ^ p[3].charCodeAt(i);
    return diff === 0;
  },

  validarPolitica: function (password) {
    if (!password || password.length < CONFIG.AUTH.PASSWORD_MIN) throw new Error('La contraseña debe tener al menos ' + CONFIG.AUTH.PASSWORD_MIN + ' caracteres.');
    if (!/[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(password) || !/\d/.test(password)) throw new Error('La contraseña debe combinar letras y números.');
  },

  /** Contraseña temporal legible (sin caracteres ambiguos). */
  passwordTemporal: function () {
    const abc = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const t = Crypto.token();
    let out = '';
    for (let i = 0; i < 10; i++) out += abc[parseInt(t.substr(i * 2, 2), 16) % abc.length];
    return out.slice(0, 8) + String(parseInt(t.substr(40, 2), 16) % 90 + 10);
  },

  buscarPorUsuario: function (login) {
    const l = String(login || '').trim().toLowerCase();
    return DB.table('usuarios').where((u) => String(u.usuario || '').toLowerCase() === l)[0] || null;
  },

  login: function (login, password) {
    const generico = 'Usuario o contraseña incorrectos.';
    const encontrado = this.buscarPorUsuario(login);
    // Usuario inexistente, inactivo o sin acceso: recorre el MISMO camino (esperas, bloqueo, mensajes y costo de PBKDF2) con un
    // contador aparte, para que las respuestas no revelen qué usuarios existen.
    const u = encontrado && encontrado.activo !== false && encontrado.acceso !== false && encontrado.password_hash ? encontrado : null;
    const estado = u ? { n: Number(u.intentos_fallidos || 0), hasta: u.bloqueado_hasta } : this.fallosDesconocido_(login);
    const ahora = new Date();
    if (estado.hasta && new Date(estado.hasta) > ahora) {
      // Espera corta (todavía con intentos contados): no se revisa la contraseña ni se cuenta el intento.
      if (estado.n > 0) {
        throw new Error('Demasiados intentos. Espera ' + Math.ceil((new Date(estado.hasta) - ahora) / 1000) + ' s antes de volver a intentar.');
      }
      throw new Error('Usuario bloqueado por intentos fallidos. Intenta después de las ' + Utilities.formatDate(new Date(estado.hasta), CONFIG_TZ_(), 'HH:mm') + ' o pide a supervisión que lo desbloquee.');
    }
    const correcta = this.verificarPassword(password || '', u ? u.password_hash : 'pbkdf2$' + CONFIG.AUTH.PBKDF2_ITERACIONES + '$00$00');
    if (!u || !correcta) {
      const intentos = estado.n + 1;
      const espera = this.esperaTrasFallos(intentos);
      const patch = this.patchTrasFallo_(intentos, ahora);
      const quien = u ? u.usuario : 'sin cuenta';
      const cual = u ? '' : ' (usuario inexistente o inactivo: ' + String(login || '').trim().slice(0, 40) + ')';
      if (intentos >= CONFIG.AUTH.MAX_INTENTOS) {
        bitacora_('', '', quien, 'login_bloqueado', intentos + ' intentos fallidos; bloqueado ' + CONFIG.AUTH.BLOQUEO_MIN + ' min' + cual);
      } else if (espera) {
        // Se avisa una vez, en el primer fallo con espera (posible intento de adivinar la contraseña).
        if (intentos === Number(CONFIG.AUTH.INTENTOS_LIBRES || 3) + 1) bitacora_('', '', quien, 'login_intentos', intentos + ' intentos fallidos seguidos; se piden esperas crecientes' + cual);
      }
      if (u) DB.table('usuarios').update(u.id, patch);
      else this.guardarFallosDesconocido_(login, { n: patch.intentos_fallidos, hasta: patch.bloqueado_hasta || '' });
      throw new Error(espera && intentos < CONFIG.AUTH.MAX_INTENTOS ? generico + ' Espera ' + espera + ' s antes de volver a intentar.' : generico);
    }
    DB.table('usuarios').update(u.id, { intentos_fallidos: 0, bloqueado_hasta: '', ultimo_acceso: ahora });
    const token = Crypto.token();
    DB.table('sesiones').insert({
      token_hash: Crypto.sha256Hex(token), usuario_id: u.id, creada_en: ahora,
      expira_en: new Date(ahora.getTime() + CONFIG.AUTH.SESION_HORAS * 3600000), ultima_actividad: ahora,
    });
    bitacora_('', '', u.usuario, 'login', '');
    return { token: token, debe_cambiar_password: u.debe_cambiar_password === true };
  },

  /** Contador, espera o bloqueo que deja el fallo número `intentos` (login y confirmación de contraseña). */
  patchTrasFallo_: function (intentos, ahora) {
    if (intentos >= CONFIG.AUTH.MAX_INTENTOS) return { intentos_fallidos: 0, bloqueado_hasta: new Date(ahora.getTime() + CONFIG.AUTH.BLOQUEO_MIN * 60000) };
    const espera = this.esperaTrasFallos(intentos);
    return espera ? { intentos_fallidos: intentos, bloqueado_hasta: new Date(ahora.getTime() + espera * 1000) } : { intentos_fallidos: intentos };
  },

  /**
   * Vuelve a pedir la contraseña de quien ya inició sesión (acciones delicadas). Usa el mismo contador que el login:
   * con una sesión robada tampoco se puede adivinar la contraseña sin límite.
   */
  confirmarPassword: function (usuarioId, password) {
    const u = DB.table('usuarios').find(usuarioId);
    const ahora = new Date();
    if (!u || u.activo === false) throw new Error('SESION: Usuario inactivo.');
    if (u.bloqueado_hasta && new Date(u.bloqueado_hasta) > ahora) {
      throw new Error('Demasiados intentos. Espera ' + Math.ceil((new Date(u.bloqueado_hasta) - ahora) / 1000) + ' s antes de volver a confirmar tu contraseña.');
    }
    if (!this.verificarPassword(password || '', u.password_hash)) {
      const intentos = Number(u.intentos_fallidos || 0) + 1;
      const patch = this.patchTrasFallo_(intentos, ahora);
      DB.table('usuarios').update(u.id, patch);
      if (patch.intentos_fallidos === 0) bitacora_('', '', u.usuario, 'login_bloqueado', intentos + ' intentos fallidos al confirmar la contraseña; bloqueado ' + CONFIG.AUTH.BLOQUEO_MIN + ' min');
      else if (intentos === Number(CONFIG.AUTH.INTENTOS_LIBRES || 3) + 1) bitacora_('', '', u.usuario, 'login_intentos', intentos + ' intentos fallidos seguidos al confirmar la contraseña');
      throw new Error('Tu contraseña no es correcta.');
    }
    if (Number(u.intentos_fallidos || 0) > 0) DB.table('usuarios').update(u.id, { intentos_fallidos: 0, bloqueado_hasta: '' });
    return true;
  },

  // ---- Intentos con usuarios que no existen (o inactivos) ----
  // Se guardan en un solo parámetro, por hash del nombre (no el nombre), solo las últimas 24 h y máximo 300 nombres,
  // para que alguien que pruebe miles de nombres no llene la hoja.
  CLAVE_DESCONOCIDOS: 'login_fallos_desconocidos',
  claveLogin_: function (login) { return Crypto.sha256Hex(String(login || '').trim().toLowerCase()).slice(0, 24); },
  leerDesconocidos_: function () {
    try { return JSON.parse(Parametros.get(this.CLAVE_DESCONOCIDOS) || '{}') || {}; } catch (e) { return {}; }
  },
  fallosDesconocido_: function (login) {
    const r = this.leerDesconocidos_()[this.claveLogin_(login)];
    return r ? { n: Number(r.n || 0), hasta: r.hasta || '' } : { n: 0, hasta: '' };
  },
  guardarFallosDesconocido_: function (login, estado) {
    const ahora = Date.now();
    const mapa = this.leerDesconocidos_();
    mapa[this.claveLogin_(login)] = { n: estado.n, hasta: estado.hasta ? new Date(estado.hasta).toISOString() : '', t: ahora };
    const vigentes = Object.keys(mapa).filter((k) => ahora - Number(mapa[k].t || 0) < 864e5)
      .sort((a, b) => Number(mapa[b].t || 0) - Number(mapa[a].t || 0)).slice(0, 300);
    const limpio = {};
    vigentes.forEach((k) => { limpio[k] = mapa[k]; });
    Parametros.set(this.CLAVE_DESCONOCIDOS, JSON.stringify(limpio));
  },

  /** Segundos de espera tras `intentos` fallos seguidos: 0 los primeros INTENTOS_LIBRES; luego 5, 10, 20… hasta 300. */
  esperaTrasFallos: function (intentos) {
    const libres = Number(CONFIG.AUTH.INTENTOS_LIBRES || 3);
    if (intentos <= libres) return 0;
    return Math.min(300, 5 * Math.pow(2, intentos - libres - 1));
  },

  /** Bloqueo "de verdad" (por MAX_INTENTOS), no la espera corta entre intentos. */
  estaBloqueado: function (u) {
    return !!(u && u.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date() && !(Number(u.intentos_fallidos || 0) > 0));
  },

  /** Devuelve { sesion, usuario } o lanza error si el token no es válido. */
  validarToken: function (token) {
    if (!token) throw new Error('SESION: Inicia sesión.');
    const h = Crypto.sha256Hex(String(token));
    const s = DB.table('sesiones').where((x) => x.token_hash === h)[0];
    const ahora = Date.now();
    if (!s || s.cerrada_en || new Date(s.expira_en).getTime() < ahora ||
        ahora - new Date(s.ultima_actividad).getTime() > CONFIG.AUTH.SESION_INACTIVIDAD_MIN * 60000) {
      throw new Error('SESION: Tu sesión expiró. Vuelve a iniciar sesión.');
    }
    const u = DB.table('usuarios').find(s.usuario_id);
    if (!u || u.activo === false || u.acceso === false) throw new Error('SESION: Usuario inactivo.');
    return { sesion: s, usuario: u };
  },

  tocarSesion: function (sesionId) {
    DB.table('sesiones').update(sesionId, { ultima_actividad: new Date() });
  },

  logout: function (token) {
    const h = Crypto.sha256Hex(String(token || ''));
    DB.table('sesiones').where((x) => x.token_hash === h && !x.cerrada_en).forEach((s) => {
      DB.table('sesiones').update(s.id, { cerrada_en: new Date() });
      const u = DB.table('usuarios').find(s.usuario_id);
      if (u) bitacora_('', '', u.usuario, 'logout', '');
    });
  },

  cambiarPassword: function (usuarioId, actual, nueva) {
    const u = DB.table('usuarios').find(usuarioId);
    if (!this.verificarPassword(actual || '', u.password_hash)) throw new Error('La contraseña actual no es correcta.');
    if (actual === nueva) throw new Error('La nueva contraseña debe ser distinta.');
    this.validarPolitica(nueva);
    DB.table('usuarios').update(u.id, { password_hash: this.hashPassword(nueva), debe_cambiar_password: false });
    return true;
  },

  // ---------- Administración de usuarios ----------
  /**
   * datos = { id?, usuario, nombre, puesto, rol, email, turno_base, estacion_id, area, activo, acceso?, baja_contacto?,
   *           perfil_id (perfil o departamento), circuitos? (ids o ['*']) }. El rol siempre sale del perfil.
   * Si tiene un contacto vinculado, su nombre, puesto y correo salen del contacto.
   * acceso: solo para devolverlo a usuarios que lo perdieron antes. Para quitarlo, se da de baja el usuario.
   * baja_contacto = false (solo Admin): al dar de baja el usuario, su contacto sigue recibiendo correos.
   */
  guardarUsuario: function (datos, admin) {
    const esAdmin = PerfilService.esAdmin(admin);
    DistribucionService.olvidar();
    const actual = datos.id ? DB.table('usuarios').find(datos.id) : null;
    if (datos.id && (!actual || esSoloContacto_(actual))) throw new Error('Usuario no encontrado.');
    const conDepto = !!datos.departamento_id || !!datos.perfil_id;
    if (actual && !PerfilService.puedeAdministrarA(admin, actual)) throw new Error('Solo Admin puede editar usuarios con el perfil ' + PerfilService.nombre(actual) + '.');
    datos = DepartamentoService.prepararUsuario(datos, actual, admin);
    if (CONFIG.ROLES.indexOf(datos.rol) === -1) throw new Error('Elige el perfil del usuario.');
    const area = datos.rol === 'Supervisor' && CONFIG.BANDEJAS[datos.area] ? datos.area : '';
    const destino = { rol: datos.rol, area: area, perfil_id: datos.perfil_id, departamento_id: datos.departamento_id };
    if (!PerfilService.elegido(destino)) throw new Error('Elige un perfil válido.');
    if (!PerfilService.puedeAdministrar(admin, PerfilService.elegido(destino))) throw new Error('Solo Admin puede asignar el perfil ' + PerfilService.nombre(destino) + '.');
    const tenia = !!actual && actual.acceso !== false;
    const acceso = datos.acceso === undefined ? !actual || tenia : datos.acceso !== false;
    if (!acceso && (!actual || tenia)) {
      throw new Error(actual ? 'Para quitarle el acceso, da de baja el usuario. Su contacto de alerta puede seguir recibiendo correos.' : 'Si solo debe recibir correos, agrégalo en Contactos de Alerta.');
    }
    const contacto = actual ? DistribucionService.vinculado(actual.id) : null;
    if (contacto) datos = Object.assign({}, datos, { nombre: contacto.nombre, puesto: contacto.puesto || '', email: contacto.email || '' });
    const email = String(datos.email || '').trim();
    const correoPrevio = actual ? String(actual.email || '').trim().toLowerCase() : '';
    const cambioCorreo = email.toLowerCase() !== correoPrevio;
    const activo = datos.activo !== false;
    const reactiva = !!actual && actual.activo === false && activo;
    const conEtiquetas = !!actual && DistribucionService.etiquetado(actual.id).alguna;

    if (!esAdmin) {
      if (actual && !tenia) throw new Error('Solo Admin puede cambiar quién entra al sistema.');
      if (conEtiquetas && (cambioCorreo || reactiva || actual.rol !== datos.rol || String(actual.perfil_id || '') !== datos.perfil_id)) throw new Error('Esta persona tiene permisos especiales: solo Admin puede cambiar su correo o perfil, o reactivarla.');
    }

    let login = String(datos.usuario || '').trim().toLowerCase();
    if (!acceso && !login) login = actual.usuario;
    if (!/^[a-z0-9._-]{3,30}$/.test(login)) throw new Error('El usuario debe tener 3–30 caracteres: letras, números, punto, guion.');
    if (login.indexOf('correo-') === 0) throw new Error('El usuario no puede empezar con "correo-".');
    if (!datos.nombre) throw new Error('El nombre es obligatorio.');
    if (!email && datos.rol === 'Consulta' && !conDepto) throw new Error('El correo es obligatorio.');
    if (!contacto && !email && conEtiquetas && correoPrevio) throw new Error('Esta persona tiene etiquetas: no se puede quitar su correo.');
    if (email && (cambioCorreo || reactiva)) {
      if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) throw new Error('El correo no es válido.');
      const dueno = DB.table('usuarios').where((u) => u.id !== datos.id && u.activo !== false && !esSoloContacto_(u) && String(u.email || '').trim().toLowerCase() === email.toLowerCase())[0];
      if (dueno && activo) throw new Error('Ese correo ya es de ' + (dueno.nombre || dueno.usuario) + '.');
      if (!esAdmin && activo && !reactiva && DepartamentoService.bloqueado_(email).length) throw new Error('Ese correo es de una baja. Pide al Admin que lo permita otra vez.');
    }
    const daBaja = !!actual && actual.activo !== false && !activo;
    const otro = this.buscarPorUsuario(login);
    if (otro && otro.id !== datos.id) throw new Error('Ese nombre de usuario ya existe.');
    const campos = {
      usuario: login, nombre: datos.nombre, rol: datos.rol, email: email,
      turno_base: datos.turno_base || '', estacion_id: datos.estacion_id || '', activo: activo,
      area: area, perfil_id: datos.perfil_id,   // área: solo Supervisor (vacío = todas)
      puesto: String(datos.puesto === undefined ? (actual && actual.puesto) || '' : datos.puesto).trim().replace(/\s+/g, ' ').slice(0, 100),
      departamento_id: datos.departamento_id, circuitos: datos.circuitos,
      acceso: acceso,
    };
    const avisos = email && cambioCorreo ? [this.avisoDominio_(email)] : [];
    if (esAdmin && !contacto && email && cambioCorreo && DistribucionService.contactoCon(email)) avisos.push('Hay un contacto de alerta con ese correo. Si es la misma persona, vincúlalos en Contactos de Alerta.');
    const aviso = avisos.filter(Boolean).join(' ');
    // La baja que hace un Supervisor incluye el contacto; el Admin puede dejarlo activo
    const bajaContacto = !!contacto && contacto.activo !== false && actual.activo !== false && !activo && (!esAdmin || datos.baja_contacto !== false);
    // Contraseña temporal: al crear a alguien con acceso o al dárselo. Al quitar el acceso se borra la anterior.
    const temporal = acceso && !(actual && actual.password_hash) ? this.passwordTemporal() : '';
    if (temporal) Object.assign(campos, { password_hash: this.hashPassword(temporal), debe_cambiar_password: true, intentos_fallidos: 0, bloqueado_hasta: '' });
    else if (!acceso) Object.assign(campos, { password_hash: '', debe_cambiar_password: true });

    if (actual) {
      const otroPerfil = campos.rol !== actual.rol || (campos.rol === PerfilService.ROL && campos.perfil_id !== actual.perfil_id);
      if (actual.id === admin.id && (!activo || !acceso || otroPerfil)) throw new Error('No puedes desactivarte, quitarte el acceso ni cambiar tu propio perfil.');
      if (PerfilService.esAdmin(actual) && (daBaja || otroPerfil)) PerfilService.cuidarAdmin(actual.id);
      DistribucionService.cuidarRespaldo({ usuario: Object.assign({}, actual, campos), contacto: bajaContacto ? Object.assign({}, contacto, { activo: false }) : null });
      const antes = PerfilService.nombre(actual), despues = PerfilService.nombre(Object.assign({}, actual, campos));
      const cambios = (antes === despues ? [] : ['perfil: ' + antes + ' → ' + despues]).concat(['usuario', 'nombre', 'puesto', 'email', 'turno_base', 'estacion_id'].filter((k) => String(actual[k] || '') !== String(campos[k] || ''))
        .map((k) => k + ': ' + (actual[k] || '—') + ' → ' + (campos[k] || '—')));
      DepartamentoService.cambiosUsuario(actual, campos).forEach((c) => cambios.push(c));
      if ((actual.activo !== false) !== activo) cambios.push(activo ? 'reactivado' : 'BAJA');
      if (tenia !== acceso) cambios.push('ahora puede entrar al sistema');
      const r = DB.table('usuarios').update(datos.id, campos);
      if (!activo) this.cerrarSesiones_(actual.id);
      if (activo && email && (reactiva || cambioCorreo)) DepartamentoService.permitir(email, admin);
      if (daBaja && DepartamentoService.activo()) [correoPrevio, email].filter((c, i, a) => c && a.indexOf(c) === i).forEach((c) => DepartamentoService.bloquear(c, admin));
      if (bajaContacto) ContactoService.marcar_(contacto, false, admin, ' (junto con su usuario)');
      DistribucionService.olvidar();
      bitacora_('', '', admin.login || 'sistema', 'usuario_cambio', login + (cambios.length ? ' · ' + cambios.join(' · ') : ''));
      return Object.assign({ usuario: this.publico(r), aviso: aviso }, temporal ? { password_temporal: temporal } : {});
    }
    const nuevo = DB.table('usuarios').insert(Object.assign({ intentos_fallidos: 0, creado_en: new Date() }, campos));
    if (activo && email) DepartamentoService.permitir(email, admin);
    DistribucionService.olvidar();
    bitacora_('', '', admin.login || 'sistema', 'usuario_alta', login + ' (' + [PerfilService.nombre(campos)].concat(DepartamentoService.cambiosUsuario({}, campos)).join(' · ') + ')');
    return Object.assign({ usuario: this.publico(nuevo), aviso: aviso }, temporal ? { password_temporal: temporal } : {});
  },

  /** Baja del usuario sin cambiar su contacto (solo Admin). Cierra sus sesiones; el historial se conserva. Se reactiva con guardarUsuario. */
  darDeBaja: function (usuarioId, admin) {
    if (!PerfilService.esAdmin(admin)) throw new Error('Solo Admin puede hacer esto.');
    const u = DB.table('usuarios').find(usuarioId);
    if (!u || esSoloContacto_(u)) throw new Error('Usuario no encontrado.');
    if (u.id === admin.id) throw new Error('No puedes darte de baja.');
    if (PerfilService.esAdmin(u)) PerfilService.cuidarAdmin(u.id);
    DistribucionService.cuidarRespaldo({ usuario: Object.assign({}, u, { activo: false }) });
    DB.table('usuarios').update(u.id, { activo: false });
    this.cerrarSesiones_(u.id);
    DistribucionService.olvidar();
    bitacora_('', '', admin.login || 'sistema', 'usuario_cambio', u.usuario + ' · BAJA');
  },

  /** Aviso (no bloquea) si el dominio no es el que más se usa en las listas: evita mandar reportes fuera de la empresa por error. */
  avisoDominio_: function (email) {
    const n = {};
    DB.table('listas_distribucion').all().forEach((l) => CatalogoService.correos_(l).forEach((c) => { const d = c.toLowerCase().split('@')[1]; if (d) n[d] = (n[d] || 0) + 1; }));
    const principal = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    const suyo = email.toLowerCase().split('@')[1];
    return principal && suyo !== principal ? 'Revisa el correo: no es de @' + principal + '.' : '';
  },
  cerrarSesiones_: function (usuarioId) {
    DB.table('sesiones').where((s) => s.usuario_id === usuarioId && !s.cerrada_en).forEach((s) => DB.table('sesiones').update(s.id, { cerrada_en: new Date() }));
  },

  restablecerPassword: function (usuarioId, admin) {
    const u = DB.table('usuarios').find(usuarioId);
    if (!u) throw new Error('Usuario no encontrado.');
    if (u.acceso === false) throw new Error('Este usuario no tiene acceso. Primero dale acceso al sistema.');
    if (!PerfilService.esAdmin(admin)) {
      if (!PerfilService.puedeAdministrarA(admin, u)) throw new Error('Solo Admin puede restablecer la contraseña de usuarios con el perfil ' + PerfilService.nombre(u) + '.');
      // Con la contraseña temporal podría ver lo que esa persona tiene asignado
      DistribucionService.olvidar();
      const e = DistribucionService.etiquetado(u.id);
      if (e.seguridad_vial || (soloPorEtiquetas_(u) && e.alguna)) {
        throw new Error('Solo Admin puede restablecer la contraseña de esta persona.');
      }
    }
    const temporal = this.passwordTemporal();
    DB.table('usuarios').update(u.id, { password_hash: this.hashPassword(temporal), debe_cambiar_password: true, intentos_fallidos: 0, bloqueado_hasta: '' });
    this.cerrarSesiones_(u.id);
    bitacora_('', '', admin.login || 'sistema', 'usuario_password', u.usuario + ': contraseña temporal generada y sesiones cerradas');
    return { password_temporal: temporal };
  },

  listarUsuarios: function (gestor) {
    DistribucionService.olvidar();
    const X = DepartamentoService.leer_([]);
    return DB.table('usuarios').where((u) => !esSoloContacto_(u)).map((u) => {
      const c = DistribucionService.vinculado(u.id);
      return Object.assign(this.publico(u), DepartamentoService.publico(X, u), this.perfilPublico_(gestor, u), { contacto_id: c ? c.id : '', contacto_activo: !!c && c.activo !== false });
    }).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
  },

  /** Perfil elegido y si `gestor` lo puede editar. Sin perfil: el que tenía ya no existe, o es de Consulta y le falta su departamento. */
  perfilPublico_: function (gestor, u) {
    const p = PerfilService.elegido(u);
    return { perfil_id: p && !p.oculto ? p.id : '', perfil: PerfilService.nombre(u), con_turno: !!p && p.alcance === 'estacion', sin_perfil: !p,
      editable: PerfilService.esAdmin(gestor) || (u.acceso !== false && PerfilService.puedeAdministrarA(gestor, u)) };
  },

  /** Nunca enviar hashes al navegador. */
  publico: function (u) {
    if (!u) return u;
    return {
      id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, email: u.email, turno_base: u.turno_base,
      estacion_id: u.estacion_id, area: u.area || '', puesto: u.puesto || '', acceso: u.acceso !== false, activo: u.activo !== false, ultimo_acceso: u.ultimo_acceso,
      bloqueado: this.estaBloqueado(u),
      debe_cambiar_password: u.debe_cambiar_password === true,
    };
  },
};
