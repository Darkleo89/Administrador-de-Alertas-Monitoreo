/**
 * Punto de entrada de la web app y capa "API".
 *
 * La app es pública (cualquiera con la URL ve la pantalla de login) y usa login propio.
 * Por eso: TODAS las funciones globales que no son api_* / doGet / include terminan en "_"
 * (google.script.run no puede llamarlas), y cada api_* recibe el token de sesión primero.
 * Cada api_* equivale a un endpoint REST futuro (tabla en docs/arquitectura.md).
 */
function doGet() {
  return HtmlService.createTemplateFromFile('ui/Index')
    .evaluate()
    .setTitle('Monitoreo de Flota · GAL')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Receptor de webhooks de Samsara (1.0 y 2.0), solo para la zona de pruebas. En Docker: POST /webhooks/samsara con firma.
 * Solo valida la llave de la dirección, guarda el aviso y contesta; las alarmas se crean después.
 *  - Apps Script no puede elegir el código de respuesta. HtmlService contesta directo; ContentService responde con una
 *    redirección (302), que Samsara cuenta como error. Por eso lo guardado se contesta con HtmlService, y si no se pudo
 *    guardar se contesta con ContentService a propósito, para que Samsara lo reintente.
 *  - Con una llave incorrecta no se guarda nada y la respuesta es la misma, para no dar pistas.
 */
function doPost(e) {
  const ok = () => HtmlService.createHtmlOutput('ok');
  if (!ServidorIntegraciones.receptorPruebas() || !ServidorIntegraciones.llaveReceptorValida(e && e.parameter && e.parameter.k)) return ok();
  try {
    if (WebhookService.recibir(e.postData && e.postData.contents) === 'pendiente') avisarWebhook_();
    return ok();
  } catch (err) {
    console.error('Webhook sin guardar: ' + err.message);
    return ContentService.createTextOutput('reintentar');
  }
}

/** Incluye parciales HTML (CSS/JS) dentro de las plantillas. */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/**
 * Devuelve el JavaScript de un parcial (lo que está entre <script> y </script>) codificado en hexadecimal.
 * Apps Script preprocesa el JS que va "en crudo" en la página y llega a cortarlo (confunde //, /* y otros
 * patrones con comentarios), dejando la app en blanco. En hexadecimal solo hay 0-9a-f: no hay nada que cortar.
 * Index.html lo decodifica y lo ejecuta con un <script> creado en el navegador.
 */
function incluirScript_(name) {
  const html = HtmlService.createHtmlOutputFromFile(name).getContent();
  const ini = html.indexOf('>', html.indexOf('<script')) + 1;
  const fin = html.lastIndexOf('</script>');
  const codigo = html.slice(ini, fin);
  return Utilities.newBlob(codigo).getBytes().map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

// ---------- Sesión y autorización ----------
/**
 * Valida el token y el permiso, y arma el contexto del usuario.
 * permiso: uno de PerfilService.PERMISOS, 'admin' (exclusivo del Admin), una lista (basta uno) o null (cualquier usuario con sesión).
 * Siempre se indica: sin ese dato no se permite. La estación viene del turno activo (la elige al iniciar turno).
 */
function ctx_(token, permiso, opciones) {
  opciones = opciones || {};
  ConfigService.aplicar();   // parámetros editados en Administración
  DistribucionService.olvidar(); PerfilService.olvidar();
  const v = AuthService.validarToken(token);
  const u = v.usuario;
  if (!PerfilService.de(u)) throw new Error('Tu perfil ya no está disponible. Pide al Admin que te asigne otro.');
  if (permiso !== null && ![].concat(permiso).some((p) => puede_(u, p))) throw new Error('Tu perfil (' + PerfilService.nombre(u) + ') no tiene permiso para esta acción.');
  if (u.debe_cambiar_password === true && !opciones.permitirCambioPendiente) {
    throw new Error('PASSWORD: Debes cambiar tu contraseña temporal.');
  }
  const turno = TurnoService.activoDe(u.id);
  if (opciones.requiereTurno && !turno && conTurno_(u)) {
    throw new Error('TURNO: Inicia tu turno para operar la consola.');
  }
  // Actualiza "última actividad" como máximo cada 2 min (menos escrituras en la hoja).
  if (Date.now() - new Date(v.sesion.ultima_actividad).getTime() > 120000) AuthService.tocarSesion(v.sesion.id);
  return {
    id: u.id, login: u.usuario, nombre: u.nombre || u.usuario, rol: u.rol, email: u.email || '', area: u.area || '',
    perfil_id: u.perfil_id || '', departamento_id: u.departamento_id || '',
    estacion_id: turno ? turno.estacion_id : '', turno_id: turno ? turno.id : '',
  };
}

/** google.script.run no acepta Date: se serializa todo a JSON plano. */
function out_(data) {
  return JSON.parse(JSON.stringify(data));
}

const OPC_TURNO = { requiereTurno: true };

// ---------- API: autenticación ----------
function api_login(usuario, password) {
  ConfigService.aplicar();
  return out_(AuthService.login(usuario, password));
}
function api_logout(token) {
  AuthService.logout(token);
  return true;
}
function api_cambiarPassword(token, actual, nueva) {
  const u = ctx_(token, null, { permitirCambioPendiente: true });
  return out_(AuthService.cambiarPassword(u.id, actual, nueva));
}
/** Datos de arranque de la app: usuario, turno activo, turno programado y estaciones. */
function api_sesion(token) {
  const u = ctx_(token, null, { permitirCambioPendiente: true });
  const row = DB.table('usuarios').find(u.id);
  // Un turno que ya venció (nadie lo entregó) se cierra aquí mismo, sin esperar el ciclo automático: así se elige horario nuevo.
  if (conTurno_(u)) TurnoService.cerrarVencidos(u.id);
  const turno = TurnoService.activoDe(u.id);
  return out_({
    usuario: { login: u.login, nombre: u.nombre, rol: u.rol, tipo: PerfilService.nombre(row), estacion_sugerida: row.estacion_id || '' },
    debe_cambiar_password: row.debe_cambiar_password === true,
    // Para mostrar u ocultar pantallas y botones. Cada función del servidor vuelve a revisar el permiso.
    es_admin: PerfilService.esAdmin(u), permisos: PerfilService.de(u).permisos, por_listas: soloPorEtiquetas_(u),
    departamentos: DepartamentoService.activo(),   // true = ya se aplicaron las listas con departamentos
    mis_tickets: u.rol === 'Consulta' || DistribucionService.tieneEtiquetas(u.id),
    requiere_turno: conTurno_(u),
    turno: turno, programado: TurnoService.turnoDeHora(new Date()), entrega_obligatoria: CONFIG.TURNO_ENTREGA_AL_SALIR === true,
    horarios: turno ? [] : TurnoService.horarios(new Date(), TurnoService.ultimoHorario(u.id)),
    estaciones: DB.table('estaciones').where((e) => e.activa !== false),
  });
}

// ---------- API: turnos ----------
function api_iniciarTurno(token, estacionId, horarioId) {
  const u = ctx_(token, 'atender');
  return out_(TurnoService.iniciar(u, estacionId, horarioId));
}
function api_resumenEntrega(token) {
  const u = ctx_(token, null);
  return out_({
    alarmas: DB.table('alarmas').where((a) => a.estatus === 'en_atencion' && a.asignado_a === u.login).length,
    tickets: DB.table('tickets').where((t) => t.monitorista === u.login && t.estatus !== 'cerrado').length,   // solo del flujo anterior
    envios: DB.table('tickets').where((t) => t.monitorista === u.login && TicketService.porEnviar_(t, new Date())).length,
  });
}
function api_entregarTurno(token, nota) {
  const u = ctx_(token, null);
  if (!u.turno_id) throw new Error('No tienes turno activo.');
  const r = TurnoService.entregar(u.turno_id, nota, u.login);
  AuthService.logout(token);
  return out_(r);
}
function api_panelTurnos(token) {
  ctx_(token, 'turnos');
  return out_(TurnoService.panel());
}
function api_forzarEntrega(token, turnoId, nota) {
  const u = ctx_(token, 'turnos');
  return out_(TurnoService.entregar(turnoId, '[Supervisión] ' + (nota || ''), u.login));
}

// ---------- API: administración ----------
function api_usuarios(token) {
  const yo = ctx_(token, ['usuarios', 'catalogos']), ve = puede_(yo, 'usuarios');   // solo con catálogos: recibe las estaciones, sin usuarios
  const conteo = {};
  DB.table('unidades').where((u) => u.activo !== false && u.estacion_id).forEach((u) => { conteo[u.estacion_id] = (conteo[u.estacion_id] || 0) + 1; });
  return out_({
    usuarios: ve ? AuthService.listarUsuarios(yo) : [], perfiles: ve ? PerfilService.paraUsuarios(yo) : [], con_departamentos: DepartamentoService.activo(),
    circuitos: CatalogoService.circuitos(false).map((c) => ({ id: c.id, nombre: c.nombre, activo: c.activo !== false })),
    estaciones: DB.table('estaciones').all().map((e) => Object.assign({}, e, { unidades: conteo[e.id] || 0 })),
    turnos: CONFIG.TURNOS, bandejas: CONFIG.BANDEJAS,
    sync: { ultima: Parametros.get('estaciones_ultima_sync'), error: Parametros.get('estaciones_ultimo_error'), tag: CONFIG.SAMSARA.TAG_PADRE_ESTACIONES,
      varias: (function () { try { return JSON.parse(Parametros.get('unidades_varias_estaciones') || '[]'); } catch (e) { return []; } })() },
  });
}
/** Botón "Sincronizar desde Samsara": estaciones (Monitoreo) + circuitos (GRUPO GAL), conductores y remolques. */
function api_sincronizarEstaciones(token) {
  ctx_(token, 'catalogos');
  try { Migraciones.aplicarPendientes(); } catch (e) { console.error(e); }
  let estaciones;
  try {
    estaciones = CatalogoSamsaraService.sincronizar();
    Parametros.set('estaciones_ultimo_error', '');
  } catch (e) {
    Parametros.set('estaciones_ultimo_error', new Date().toISOString() + ' ' + e.message);
    throw e;
  }
  let catalogos;
  try {
    catalogos = SincronizacionCatalogos.ejecutar();
    Parametros.set('catalogos_ultimo_error', catalogos.errores.join(' | '));
  } catch (e) {
    Parametros.set('catalogos_ultimo_error', new Date().toISOString() + ' ' + e.message);
    catalogos = { error: e.message };
  }
  let alertas;
  try { alertas = AlertasSamsaraService.sincronizar(); } catch (e) { alertas = { error: e.message }; }
  return out_(Object.assign({}, estaciones, { catalogos: catalogos, alertas: alertas }));
}
/**
 * La consola abierta llama esto cada CONSULTA_CADA_SEG para buscar alarmas nuevas en Samsara (las ejecuciones desde
 * la página no cuentan contra el tiempo diario de los disparadores). Si otro monitorista ya buscó hace poco, responde
 * al instante sin leer la hoja ni validar la sesión (no devuelve datos). Devuelve { estado, nuevas, siguiente_seg }.
 */
function api_buscarAlarmas(token) {
  const r = cicloConCandado_('consola', null, function () { ctx_(token, 'atender'); });
  return out_(r);
}
/** "Volver a leer desde…": relee cámaras y alertas desde una hora (sin duplicar; máx. el límite de antigüedad). Solo Admin. */
function api_samsaraReleer(token, desdeIso) {
  return out_(recuperarSamsara_(desdeIso, ctx_(token, 'admin')));
}
/** Botón "Actualizar todo ahora": alarmas, SLA, direcciones, cierre de turnos y catálogos de Samsara sin esperar su intervalo. */
function api_actualizarTodo(token) {
  ctx_(token, 'catalogos');
  return out_(cicloConCandado_('manual', { forzar: true }));
}
function api_guardarUsuario(token, datos) {
  return out_(AuthService.guardarUsuario(datos, ctx_(token, 'usuarios')));
}
function api_restablecerPassword(token, usuarioId) {
  return out_(AuthService.restablecerPassword(usuarioId, ctx_(token, 'usuarios')));
}
// ---------- API: Administración de catálogos ----------
/** Datos base de la pestaña: conteos por catálogo y listas para los selectores. */
/** Inicio de Configuración: lo que requiere atención por grupo (solo lectura). */
function api_configResumen(token) {
  return out_(ConfiguracionService.resumen(ctx_(token, ['usuarios', 'catalogos', 'listas'])));
}
function api_adminCatalogos(token) {
  const u = ctx_(token, 'catalogos');
  return out_({
    resumen: CatalogoAdminService.resumen(), es_admin: PerfilService.esAdmin(u),
    circuitos: CatalogoService.circuitos(false).map((c) => ({ id: c.id, nombre: c.nombre, activo: c.activo !== false })),
    severidades: CatalogoAdminService.SEVERIDADES, usos: CatalogoAdminService.USOS_ETIQUETA,
  });
}
function api_catalogoListar(token, tipo) {
  ctx_(token, 'catalogos');
  return out_(CatalogoAdminService.listarSimple(tipo));
}
function api_catalogoGuardar(token, datos) {
  return out_(CatalogoAdminService.guardarSimple(datos, ctx_(token, 'catalogos')));
}
function api_catalogoUnir(token, origenId, destinoId) {
  return out_(CatalogoAdminService.unir(origenId, destinoId, ctx_(token, 'catalogos')));
}
function api_tiposAdmin(token) {
  ctx_(token, 'admin');
  return out_(CatalogoAdminService.listarTipos());
}
function api_tipoGuardar(token, datos) {
  return out_(CatalogoAdminService.guardarTipo(datos, ctx_(token, 'admin')));
}
function api_circuitosAdmin(token) {
  ctx_(token, 'admin');
  return out_(CatalogoAdminService.listarCircuitos());
}
function api_circuitoGuardar(token, datos) {
  return out_(CatalogoAdminService.guardarCircuito(datos, ctx_(token, 'admin')));
}
/** Listas de distribución + matriz de cobertura (circuitos × tipos). Con el permiso "listas", solo lectura. */
function api_listasAdmin(token) {
  const u = ctx_(token, 'listas');
  const d = { listas: CatalogoAdminService.listarListas(), cobertura: CatalogoService.cobertura(), tipos: CatalogoAdminService.listarTipos(),
    departamentos: DepartamentoService.paraListas(), estado: DepartamentoService.estado() };
  return out_(PerfilService.esAdmin(u) ? d : DepartamentoService.soloLectura(d, PerfilService.areas(u)));
}
// ---------- API: perfiles (solo Admin) ----------
function api_perfiles(token) {
  ctx_(token, 'admin');
  return out_(PerfilService.admin());
}
/** datos = { id?, nombre, alcance, areas[], permisos[], version, confirmar, quitar? }. Si afecta a usuarios, primero devuelve { revisar }. */
function api_perfilGuardar(token, datos) {
  return out_(PerfilService.guardar(datos, ctx_(token, 'admin')));
}
// ---------- API: listas con departamentos (solo Admin) ----------
function api_listasAgregarDepartamento(token, departamentoId, listaIds) {
  return out_(DepartamentoService.agregarAListas(departamentoId, listaIds, ctx_(token, 'admin')));
}
/** En qué listas está un correo y qué pasaría al quitarlo. No guarda nada. */
function api_listasBuscarCorreo(token, correo) {
  ctx_(token, 'admin');
  return out_(DepartamentoService.buscarCorreo(correo));
}
/** datos = { correo, nuevo, solo_usuarios, bloquear } */
function api_listasCambiarCorreo(token, datos) {
  return out_(DepartamentoService.cambiarCorreo(datos || {}, ctx_(token, 'admin')));
}
function api_correoPermitir(token, correo) {
  return out_(DepartamentoService.permitir(correo, ctx_(token, 'admin')));
}
/** Compara lo que se usa hoy con las listas y los departamentos. No guarda nada. */
function api_departamentosRevisar(token) {
  ctx_(token, 'admin');
  return out_(DepartamentoService.revisar());
}
/** huella: la de la revisión que aceptó el Admin. */
function api_departamentosAplicar(token, huella) {
  return out_(DepartamentoService.aplicar(huella, ctx_(token, 'admin')));
}
// ---------- API: etiquetas y envío (solo Admin) ----------
function api_distribucion(token) {
  ctx_(token, 'admin');
  return out_(DistribucionService.admin());
}
function api_etiquetaTipoGuardar(token, datos) {
  return out_(DistribucionService.guardarEtiqueta(datos || {}, ctx_(token, 'admin')));
}
function api_etiquetaTipoQuitar(token, id) {
  return out_(DistribucionService.quitarEtiqueta(id, ctx_(token, 'admin')));
}
/** Excepción por circuito. modo vacío = regla general. */
function api_reglaEnvioGuardar(token, etiquetaId, circuitoId, modo) {
  return out_(DistribucionService.guardarRegla(etiquetaId, circuitoId, modo, ctx_(token, 'admin')));
}
/** Quiénes dejarían de recibir correo. No guarda nada. */
function api_reglaEnvioImpacto(token, etiquetaId, circuitoId, modo) {
  ctx_(token, 'admin');
  return out_(DistribucionService.impacto(etiquetaId, circuitoId, modo));
}
function api_distribucionTipo(token, tipoId, etiquetaId) {
  return out_(DistribucionService.asignarTipo(tipoId, etiquetaId, ctx_(token, 'admin')));
}
// ---------- API: contactos de alerta (solo Admin) ----------
function api_contactos(token) {
  ctx_(token, 'admin');
  return out_(ContactoService.listar());
}
/** Pasa los datos anteriores a Contactos de Alerta. Normalmente lo hace el ciclo automático; esto es para reintentar. */
function api_contactosPasar(token) {
  return out_(pasarContactos_(ctx_(token, 'admin')));
}
/** Datos, usuario vinculado, circuitos y etiquetas en un solo paso. */
function api_contactoGuardar(token, datos) {
  return out_(ContactoService.guardar(datos, ctx_(token, 'admin')));
}
function api_contactoReemplazar(token, deId, aId) {
  return out_(ContactoService.reemplazar(deId, aId, ctx_(token, 'admin')));
}
/** Listas con su correo, Respaldo, Seguridad Vial, usuario y turno, para revisar antes de una baja. No guarda nada. */
function api_contactoBajaRevisar(token, id) {
  return out_(ContactoService.antesDeBaja(id, ctx_(token, 'admin')));
}
/** opciones = { a: contacto que recibe sus etiquetas, quitar_acceso: también da de baja su usuario } */
function api_contactoBaja(token, id, opciones) {
  return out_(ContactoService.darDeBaja(id, opciones, ctx_(token, 'admin')));
}
function api_contactoReactivar(token, id) {
  return out_(ContactoService.reactivar(id, ctx_(token, 'admin')));
}
/** A quién le llegaría (no envía nada). Con etiquetaId es el detalle de una celda de "¿Quién recibe?". */
function api_distribucionProbar(token, circuitoId, tipoId, zona, etiquetaId) {
  ctx_(token, 'admin');
  return out_(DistribucionService.probar(circuitoId, tipoId, zona, etiquetaId));
}
function api_distribucionConvertir(token) {
  return out_(DistribucionService.convertir(ctx_(token, 'admin')));
}
function api_distribucionComparar(token) {
  ctx_(token, 'admin');
  return out_(DistribucionService.comparar());
}
/** huella: la de la comparación que revisó el Admin. */
function api_distribucionActivar(token, huella) {
  return out_(DistribucionService.activar(huella, ctx_(token, 'admin')));
}
function api_distribucionVolver(token) {
  return out_(DistribucionService.volver(ctx_(token, 'admin')));
}
function api_listaGuardar(token, datos) {
  return out_(CatalogoAdminService.guardarLista(datos, ctx_(token, 'admin')));
}
function api_coberturaAsignar(token, circuitoId, tipoId, listaId) {
  return out_(CatalogoAdminService.asignarCobertura(circuitoId, tipoId, listaId, ctx_(token, 'admin')));
}
function api_etiquetasAdmin(token) {
  ctx_(token, 'admin');
  return out_(CatalogoAdminService.listarEtiquetas());
}
function api_etiquetaGuardar(token, datos) {
  return out_(CatalogoAdminService.guardarEtiqueta(datos, ctx_(token, 'admin')));
}
/** Alertas configuradas en Samsara: cuáles se vigilan, severidad y tipo sugerido. */
function api_alertasSamsaraAdmin(token) {
  ctx_(token, 'admin');
  return out_({ alertas: AlertasSamsaraService.listar(), tipos: CatalogoAdminService.listarTipos().filter((t) => !CatalogoService.esSV_(t)),
    estaciones: DB.table('estaciones').where((e) => e.activa !== false).map((e) => ({ id: e.id, nombre: e.nombre })),
    lectura: AlertasSamsaraService.ultimaLectura(), ultima_sync: Parametros.get('alertas_samsara_sync') || '' });
}
function api_alertaSamsaraGuardar(token, datos) {
  return out_(AlertasSamsaraService.guardar(datos, ctx_(token, 'admin')));
}
/** Agrega una alerta que Samsara no lista por API (p. ej. paradas con "Asset stops moving"), con su enlace. */
function api_alertaSamsaraAgregar(token, datos) {
  return out_(AlertasSamsaraService.agregarPorEnlace(datos || {}, ctx_(token, 'admin')));
}
/** Quita de la lista una alerta que ya no existe o una agregada por enlace (no se borra). */
function api_alertaSamsaraQuitar(token, alertaId) {
  return out_(AlertasSamsaraService.quitar(alertaId, ctx_(token, 'admin')));
}
/** Alerta que "ya no existe" en la lista de la API pero sigue en Samsara: se vuelve a leer por enlace. */
function api_alertaSamsaraLeerPorEnlace(token, alertaId) {
  return out_(AlertasSamsaraService.leerPorEnlace(alertaId, ctx_(token, 'admin')));
}
/** Diagnóstico de eventos de cámara: qué hizo la app con cada evento de las últimas horas (solo lectura, solo Admin). */
function api_eventosCamaraDiagnostico(token, horas) {
  ctx_(token, 'admin');
  return out_(IngestaSamsaraService.diagnosticoEventos(horas));
}
/** Diagnóstico de la API de alertas de Samsara (solo lectura, solo Admin). */
function api_alertasSamsaraDiagnostico(token, texto, id) {
  ctx_(token, 'admin');
  return out_(SamsaraClient.diagnosticoAlertas(texto, id));
}
/** Vuelve a leer de Samsara la lista de alertas configuradas (solo lectura). */
function api_alertasSamsaraSincronizar(token) {
  const u = ctx_(token, 'admin');
  const r = AlertasSamsaraService.sincronizar();
  bitacora_('', '', u.login, 'alerta_samsara', 'Lista actualizada desde Samsara: ' + r.total + ' alertas, ' + r.nuevas + ' nuevas, ' + r.retiradas + ' ya no existen.');
  return out_(r);
}

// ---------- API: Administración (áreas, parámetros, bitácora) ----------
function api_areas(token) {
  ctx_(token, 'catalogos');
  return out_(AreaService.listar());
}
function api_guardarArea(token, datos) {
  return out_(AreaService.guardar(datos, ctx_(token, 'catalogos')));
}
/** Sonidos por evento (Admin): reglas, sonidos válidos y sugerencias de texto. */
function api_sonidosEvento(token) {
  ctx_(token, 'admin');
  return out_(SonidosService.admin());
}
function api_sonidosEventoGuardar(token, lista) {
  return out_(SonidosService.guardar(lista, ctx_(token, 'admin')));
}
/** Integraciones (Admin): correo SMTP y webhooks de producción. Ninguna respuesta incluye el valor de una clave. */
function api_integraciones(token) {
  ctx_(token, 'admin');
  return out_(IntegracionesService.admin());
}
function api_integracionCorreoGuardar(token, datos) {
  return out_(IntegracionesService.guardarCorreo(datos, ctx_(token, 'admin')));
}
function api_integracionWebhookGuardar(token, datos) {
  return out_(IntegracionesService.guardarWebhook(datos, ctx_(token, 'admin')));
}
function api_integracionClaveGuardar(token, clave, valor, passwordAdmin) {
  return out_(IntegracionesService.guardarClave(clave, valor, passwordAdmin, ctx_(token, 'admin')));
}
function api_integracionClaveQuitar(token, clave, passwordAdmin) {
  return out_(IntegracionesService.quitarClave(clave, passwordAdmin, ctx_(token, 'admin')));
}
/** Receptor de pruebas: devuelve la dirección con su llave UNA sola vez. */
function api_webhookActivar(token, url, passwordAdmin) {
  return out_(IntegracionesService.activarReceptor(url, passwordAdmin, ctx_(token, 'admin')));
}
function api_webhookDesactivar(token, passwordAdmin) {
  return out_(IntegracionesService.desactivarReceptor(passwordAdmin, ctx_(token, 'admin')));
}
function api_webhooksRecibidos(token) {
  ctx_(token, 'admin');
  return out_(WebhookService.recientes());
}
function api_webhookDetalle(token, id) {
  ctx_(token, 'admin');
  return out_(WebhookService.detalle(id));
}
function api_integracionProbarCorreo(token) {
  return out_(IntegracionesService.probarCorreo(ctx_(token, 'admin')));
}
function api_parametros(token) {
  ctx_(token, 'admin');
  return out_(ConfigService.listar());
}
function api_guardarParametro(token, clave, valor) {
  return out_(ConfigService.guardar(clave, valor, ctx_(token, 'admin')));
}
function api_restablecerParametro(token, clave) {
  return out_(ConfigService.restablecer(clave, ctx_(token, 'admin')));
}
function api_bitacora(token, filtros) {
  ctx_(token, 'catalogos');
  return out_(BitacoraService.buscar(filtros || {}));
}

/** Grupo de apoyo de una estación (también las de Samsara): las del mismo grupo se ven y se ayudan. */
function api_estacionGrupo(token, estacionId, grupo) {
  const admin = ctx_(token, 'admin');
  const e = DB.table('estaciones').find(estacionId);
  if (!e) throw new Error('Estación no encontrada.');
  const g = String(grupo || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const r = DB.table('estaciones').update(e.id, { grupo: g });
  olvidarGruposEstacion_();
  bitacora_('', '', admin.login, 'estacion', e.nombre + ': ' + (g ? 'grupo de apoyo "' + g + '"' : 'sin grupo de apoyo'));
  return out_(r);
}
function api_guardarEstacion(token, datos) {
  const admin = ctx_(token, 'admin');
  if (!datos.nombre) throw new Error('El nombre es obligatorio.');
  if (datos.id) {
    const actual = DB.table('estaciones').find(datos.id);
    if (actual && actual.origen === 'samsara') throw new Error('Esta estación viene de Samsara: cámbiala allá (etiqueta ' + CONFIG.SAMSARA.TAG_PADRE_ESTACIONES + ').');
  }
  const campos = { nombre: datos.nombre, descripcion: datos.descripcion || '', activa: datos.activa !== false, origen: 'manual' };
  bitacora_('', '', admin.login, 'estacion', (datos.id ? 'Cambio: ' : 'Alta: ') + campos.nombre + (campos.activa ? '' : ' (inactiva)'));
  olvidarGruposEstacion_();
  return out_(datos.id ? DB.table('estaciones').update(datos.id, campos) : DB.table('estaciones').insert(campos));
}

// ---------- API: consola de alarmas ----------
function api_consola(token, estacionId, bandeja) {
  return out_(AlarmaService.consola(ctx_(token, 'atender', OPC_TURNO), estacionId, bandeja));
}
function api_tomarAlarma(token, id) {
  return out_(AlarmaService.tomar(id, ctx_(token, 'atender', OPC_TURNO)));
}
function api_descartarAlarma(token, id, resultado, nota) {
  return out_(AlarmaService.descartar(id, resultado, nota, ctx_(token, 'atender', OPC_TURNO)));
}
function api_registrarAlarmaManual(token, datos) {
  return out_(AlarmaService.registrarManual(datos, ctx_(token, 'atender', OPC_TURNO)));
}
function api_reasignarAlarma(token, id, login) {
  return out_(AlarmaService.reasignar(id, login, ctx_(token, 'supervisar')));
}
function api_nota(token, alarmaId, ticketId, nota) {
  return out_(AlarmaService.agregarNota(alarmaId, ticketId, nota, ctx_(token, 'notas', OPC_TURNO)));
}
/** Notas, evidencias y zona guardadas mientras se atiende la alarma. */
function api_alarmaAtencion(token, alarmaId) {
  return out_(AlarmaService.atencion(alarmaId, ctx_(token, 'atender', OPC_TURNO)));
}
/** datos = { nota, zona_riesgo }, los dos opcionales. */
function api_alarmaGuardar(token, alarmaId, datos) {
  return out_(AlarmaService.guardarAtencion(alarmaId, datos, ctx_(token, 'atender', OPC_TURNO)));
}
/** Solo marca la alarma en la consola: no manda correo. */
function api_escalarAlarma(token, alarmaId, motivo) {
  return out_(AlarmaService.escalarManual(alarmaId, motivo, ctx_(token, 'atender', OPC_TURNO)));
}
function api_historial(token, alarmaId) {
  return out_(AlarmaService.historial(alarmaId, ctx_(token, 'notas')));
}

// ---------- API: tickets ----------
/** Catálogos para el formulario del ticket (se carga una vez al abrirlo). */
function api_catalogoTicket(token) {
  ctx_(token, 'atender', OPC_TURNO);
  return out_(CatalogoService.datosTicket());
}
function api_enviarTicket(token, alarmaId, form) {
  return out_(TicketService.enviar(alarmaId, form, ctx_(token, 'atender', OPC_TURNO)));
}
function api_reenviarTicket(token, ticketId) {
  return out_(TicketService.reenviar(ticketId, ctx_(token, 'atender', OPC_TURNO)));
}
function api_primerEstatus(token, ticketId, nota) {
  return out_(TicketService.primerEstatus(ticketId, nota, ctx_(token, 'atender', OPC_TURNO)));
}
function api_escalarTicket(token, ticketId, motivo) {
  const u = ctx_(token, 'atender', OPC_TURNO);
  const tk = DB.table('tickets').find(ticketId);
  TicketService.verificarAcceso_(tk, u);
  if (bandejaDe_(tk) === 'seguridad_vial') throw new Error('Los reportes de Seguridad Vial no se escalan.');
  const r = TicketService.escalar(ticketId, motivo || 'Escalamiento manual', u.login);
  if (!r) throw new Error('El ticket ya fue escalado o está cerrado.');
  return out_(r);
}
function api_cerrarTicket(token, ticketId, conclusion) {
  return out_(TicketService.cerrar(ticketId, conclusion, ctx_(token, 'atender', OPC_TURNO)));
}

// ---------- API: corregir y dar seguimiento (Fe de erratas y Seguimiento) ----------
function api_ticketEditar(token, ticketId) {
  return out_(TicketVersionService.editar(ticketId, ctx_(token, 'atender', OPC_TURNO)));
}
/** Lo que se enviaría: cambios, destinatarios y PDF. No envía nada. */
function api_ticketRevisar(token, ticketId) {
  return out_(TicketVersionService.revisar(ticketId, ctx_(token, 'atender', OPC_TURNO)));
}
/** Guarda una versión nueva. El correo se manda aparte con api_ticketEnviarCambios: si falla, los cambios ya están guardados. */
function api_ticketGuardar(token, ticketId, form) {
  return out_(TicketVersionService.guardar(ticketId, form, ctx_(token, 'atender', OPC_TURNO)));
}
/** op = { tipo: fe_erratas | seguimiento, motivo, version, corregido, forzar } */
function api_ticketEnviarCambios(token, ticketId, op) {
  return out_(TicketVersionService.enviar(ticketId, ctx_(token, 'atender', OPC_TURNO), op));
}
/** Manda por correo un Solo ticket; desde ese momento corre el SLA. correos: a quién (solo registrados). */
function api_ticketEnviarCorreo(token, ticketId, correos) {
  return out_(TicketVersionService.estadoEnvio_(TicketService.enviarPorCorreo(ticketId, ctx_(token, 'atender', OPC_TURNO), correos)));
}
/** Arreglos del Admin (reabrir también requiere solo el permiso "reabrir"): reabrir | a_correo | a_ticket | desbloquear | envio_si | envio_no. Siempre con motivo. */
function api_ticketArreglo(token, ticketId, accion, motivo, envioId) {
  return out_(TicketVersionService.arreglar(ticketId, accion, motivo, envioId, ctx_(token, 'reabrir')));
}
function api_ticketHistorial(token, ticketId) {
  return out_(TicketVersionService.historial(ticketId, ctx_(token, 'atender')));
}
function api_ticketVersion(token, ticketId, numero) {
  return out_(TicketVersionService.verVersion(ticketId, numero, ctx_(token, 'atender')));
}
function api_ticketEnvio(token, envioId, que) {
  return out_(TicketVersionService.verEnvio(envioId, que, ctx_(token, 'atender')));
}
function api_ticketArchivoSubir(token, ticketId, tipo, nombre, mime, base64) {
  return out_(EvidenciaService.subirBorrador(ticketId, tipo, nombre, mime, base64, ctx_(token, 'atender', OPC_TURNO)));
}
/** PDF y video: las partes se mandan con api_evidenciaParte. */
function api_ticketArchivoIniciar(token, ticketId, tipo, nombre, mime, tamano) {
  return out_(EvidenciaService.iniciarBorrador(ticketId, tipo, nombre, mime, tamano, ctx_(token, 'atender', OPC_TURNO)));
}
function api_ticketArchivoVer(token, ticketId, evidenciaId) {
  return out_(EvidenciaService.ver(ticketId, evidenciaId, ctx_(token, 'atender')));
}
function api_correccionPedir(token, ticketId, detalle, login) {
  return out_(TicketVersionService.pedir(ticketId, detalle, login, ctx_(token, 'correcciones')));
}
function api_correccionReasignar(token, id, login) {
  return out_(TicketVersionService.reasignar(id, login, ctx_(token, 'correcciones')));
}
function api_correccionResolver(token, id, accion, nota) {
  return out_(TicketVersionService.resolver(id, accion, nota, ctx_(token, 'correcciones')));
}

// ---------- API: evidencias y reportes PDF ----------
function api_subirEvidencia(token, alarmaId, tipo, nombre, mime, base64) {
  const e = EvidenciaService.subir(alarmaId, tipo, nombre, mime, base64, ctx_(token, 'atender', OPC_TURNO));
  return out_({ id: e.id, tipo: e.tipo, nombre: e.nombre });
}
/** PDF y video: se suben por partes (iniciar -> partes). REST: POST /api/alarmas/:id/anexos y PUT /api/anexos/:id/partes/:n */
function api_evidenciaIniciar(token, alarmaId, tipo, nombre, mime, tamano) {
  return out_(EvidenciaService.iniciarAnexo(alarmaId, tipo, nombre, mime, tamano, ctx_(token, 'atender', OPC_TURNO)));
}
function api_evidenciaParte(token, evidenciaId, indice, base64) {
  return out_(EvidenciaService.subirParte(evidenciaId, indice, base64, ctx_(token, 'atender', OPC_TURNO)));
}
function api_eliminarEvidencia(token, evidenciaId) {
  return out_(EvidenciaService.eliminar(evidenciaId, ctx_(token, 'atender', OPC_TURNO)));
}
/** Tickets que le corresponden por su departamento y circuitos (o por sus etiquetas, en el modelo anterior). */
function api_misTickets(token) {
  return out_(DistribucionService.misTickets(ctx_(token, null)));
}
function api_reportes(token, desdeIso, hastaIso, estacionId, texto) {
  return out_(ReporteService.listar(ctx_(token, null), desdeIso, hastaIso, estacionId, texto));
}
/** Datos del reporte descargable (Excel) del periodo: columnas + filas. El navegador arma el .xlsx. */
function api_reporteExportar(token, desdeIso, hastaIso, estacionId) {
  return out_(ReporteService.exportar(ctx_(token, null), desdeIso, hastaIso, estacionId));
}
/** Vista previa del reporte PDF o del correo (HTML). borrador = colores sin guardar (solo Admin). */
function api_reporteVista(token, ticketId, tipo, borrador) {
  return out_(ReporteService.vista(ctx_(token, null), ticketId || '', tipo, borrador || null));
}
/** Diseño del reporte (Admin): colores corporativos y logos. */
function api_disenoReporte(token) {
  ctx_(token, 'admin');
  return out_(DisenoReporteService.admin());
}
function api_disenoReporteGuardar(token, datos) {
  return out_(DisenoReporteService.guardarColores(datos || {}, ctx_(token, 'admin')));
}
function api_disenoReporteLogo(token, lado, nombre, mime, base64) {
  return out_(DisenoReporteService.guardarLogo(lado, nombre, mime, base64, ctx_(token, 'admin')));
}
function api_disenoReporteQuitarLogo(token, lado) {
  return out_(DisenoReporteService.quitarLogo(lado, ctx_(token, 'admin')));
}
function api_disenoReporteRestablecer(token) {
  return out_(DisenoReporteService.restablecerColores(ctx_(token, 'admin')));
}
/** Devuelve el PDF del reporte en base64 para descargarlo en el navegador. */
function api_reportePdf(token, ticketId) {
  return out_(ReporteService.pdfParaDescarga(ticketId, ctx_(token, null)));
}

// ---------- API: desempeño ----------
// ---------- API: tablero y análisis (permiso "tablero"; qué datos ve: AnaliticaService.alcance) ----------
/** consulta = { desde, hasta, area, por, medida, limite, estacion, turno, monitorista, tipo, clasificacion, circuito, cliente, resultado, escalada, solo_ticket, texto } */
function api_analisis(token, consulta) {
  return out_(AnaliticaService.analizar(ctx_(token, 'tablero'), consulta));
}
/** Casos de un grupo (clave) o de toda la consulta. */
function api_analisisCasos(token, consulta, clave) {
  return out_(AnaliticaService.casos(ctx_(token, 'tablero'), consulta, clave));
}
function api_analisisExcel(token, consulta) {
  return out_(AnaliticaService.excel(ctx_(token, 'tablero'), consulta));
}
/** Puntos con coordenadas, para descargarlos como KML. */
function api_analisisPuntos(token, consulta) {
  return out_(AnaliticaService.puntos(ctx_(token, 'tablero'), consulta));
}
function api_analisisOpciones(token) {
  return out_(AnaliticaService.opciones(ctx_(token, 'tablero')));
}
/** Paneles y sus datos. soloVivo: solo los paneles en vivo (actualización de cada minuto). */
function api_tablero(token, soloVivo) {
  return out_(TableroService.tablero(ctx_(token, 'tablero'), soloVivo === true));
}
/** paneles = null: vuelve a la plantilla. */
function api_tableroGuardar(token, paneles) {
  const u = ctx_(token, 'tablero');
  TableroService.guardar(u, paneles);
  return out_(TableroService.tablero(u, false));
}
/** filtros = { desde, hasta, estacion, turno, usuario } */
function api_turnosHistorial(token, filtros) {
  ctx_(token, 'turnos');
  return out_(TurnoService.historial(filtros));
}
function api_turnoDetalle(token, turnoId) {
  ctx_(token, 'turnos');
  return out_(TurnoService.detalle(turnoId));
}

function api_desempeno(token, desdeIso, hastaIso, estacionId, turno, bandeja) {
  const u = ctx_(token, 'desempeno');
  const mias = bandejasDeUsuario_(u);
  const b = bandeja && mias.indexOf(bandeja) !== -1 ? bandeja : (mias.length === 1 ? mias[0] : 'monitoreo');
  const r = DesempenoService.resumen(desdeIso, hastaIso, estacionId, turno, b);
  r.bandejas = mias;
  return out_(r);
}
/** Cada monitorista puede ver su propio desempeño. */
function api_miDesempeno(token, desdeIso, hastaIso, turno) {
  const u = ctx_(token, 'atender');
  const mias = bandejasDeUsuario_(u);
  const r = DesempenoService.resumen(desdeIso, hastaIso, null, turno, mias.length === 1 ? mias[0] : 'monitoreo');
  r.monitoristas = r.monitoristas.filter((m) => m.login === u.login);
  return out_(r);
}

// ---------- API: otros tableros ----------
function api_listarEta(token) {
  return out_(EtaService.listarEnTransito(ctx_(token, 'eta')));
}
function api_listarInactivas(token) {
  const u = ctx_(token, 'inactivas');
  return out_({ unidades: InactivasService.listar(u), causas: CONFIG.INACTIVAS.CAUSAS });
}
function api_clasificarInactiva(token, id, causa, responsable, liberacion) {
  return out_(InactivasService.clasificar(id, causa, responsable, liberacion, ctx_(token, 'clasificar')));
}
function api_listarCapacitacion(token) {
  ctx_(token, 'capacitacion');
  return out_(CapacitacionService.listarSemanaActual());
}
