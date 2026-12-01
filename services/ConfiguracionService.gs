/**
 * Inicio de Configuración: un resumen por grupo con lo que requiere atención
 * (catálogos por validar, listas sin correos, huecos de cobertura, errores de Samsara…).
 * Solo lee. El Supervisor recibe lo de su alcance (personas, estaciones y catálogos); el Admin, todo.
 */
const ConfiguracionService = {
  resumen: function (usuario) {
    const esAdmin = PerfilService.esAdmin(usuario);
    const ahora = Date.now();
    const usuarios = DB.table('usuarios').where((u) => u.activo !== false && u.acceso !== false);
    const estaciones = DB.table('estaciones').all().filter((e) => e.activa !== false);
    const grupos = {};
    estaciones.forEach((e) => { const g = CatalogoService.clave(e.grupo); if (g) grupos[g] = true; });
    const cat = CatalogoAdminService.resumen();
    let porValidar = 0;
    Object.keys(cat).forEach((t) => { porValidar += cat[t].por_validar || 0; });

    const out = {
      es_admin: esAdmin,
      personas: {
        usuarios_activos: usuarios.length,
        bloqueados: usuarios.filter((u) => AuthService.estaBloqueado(u)).length,
        clave_temporal: usuarios.filter((u) => u.debe_cambiar_password === true).length,
        analistas_sv: usuarios.filter((u) => PerfilService.esAnalistaSV(u)).length,
        estaciones_activas: estaciones.length,
        grupos_apoyo: Object.keys(grupos).length,
        unidades_varias: (function () { try { return JSON.parse(Parametros.get('unidades_varias_estaciones') || '[]').length; } catch (e) { return 0; } })(),
      },
      catalogos: {
        por_validar: porValidar,
        tipos_activos: CatalogoService.tipos(true).length,
        circuitos_activos: CatalogoService.circuitos(true).length,
      },
    };
    if (!esAdmin) return out;

    const cob = CatalogoService.cobertura();
    const listas = DB.table('listas_distribucion').all().filter((l) => l.activa !== false);
    const conDeptos = DepartamentoService.activo();
    const sinCorreos = listas.filter((l) => !(conDeptos && !DepartamentoService.conCopia_(l)) && !DistribucionService.vigentes(CatalogoService.correos_(l)).length).map((l) => l.nombre);
    out.avisos = { listas_activas: listas.length, sin_correos: sinCorreos, huecos: cob.huecos || 0, dobles: cob.dobles || 0, distribucion: DistribucionService.resumen(), contactos: conDeptos ? null : ContactoService.resumen(),
      departamentos: DepartamentoService.estado() };

    const alertas = DB.table('alertas_samsara').all();
    const semana = ahora - 7 * 864e5;
    out.samsara = {
      ingesta_ultima: Parametros.get('samsara_ultima_sync') || '',
      ingesta_error: Parametros.get('samsara_ultimo_error') || '',
      consulta_seg: CONFIG.SAMSARA.CONSULTA_CADA_SEG, respaldo_min: CONFIG.SAMSARA.RESPALDO_CADA_MIN,
      sla_min: CONFIG.SAMSARA.SLA_REVISION_CADA_MIN, sla_ultima: Parametros.get('sla_ultima_revision') || '',
      mantenimiento_min: CONFIG.SAMSARA.MANTENIMIENTO_CADA_MIN, mantenimiento_ultimo: Parametros.get('mantenimiento_ultimo') || '',
      catalogos_min: CONFIG.SAMSARA.SYNC_ESTACIONES_MIN, max_antiguedad_h: CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H,
      ultimo_salto: (function () { try { return JSON.parse(Parametros.get('samsara_ultimo_salto') || 'null'); } catch (e) { return null; } })(),
      estaciones_ultima: Parametros.get('estaciones_ultima_sync') || '',
      estaciones_error: Parametros.get('estaciones_ultimo_error') || '',
      catalogos_error: Parametros.get('catalogos_ultimo_error') || '',
      alertas_ultima: Parametros.get('alertas_samsara_sync') || '',
      alertas_leidas_hasta: Parametros.get('samsara_alertas_ultimo') || '',
      camaras_leidas_hasta: Parametros.get('samsara_camaras_leidas_hasta') || '',
      revision: (function () { try { return JSON.parse(Parametros.get('samsara_revision') || 'null'); } catch (e) { return null; } })(),
      revision_min: CONFIG.SAMSARA.REVISION_HUECOS_CADA_MIN, revision_ventana_min: CONFIG.SAMSARA.REVISION_HUECOS_VENTANA_MIN,
      recuperando_hasta: (function () { const h = Parametros.get('samsara_recuperar_hasta'); return h && new Date(h).getTime() > ahora ? h : ''; })(),
      alertas_atraso_min: Number(Parametros.get('samsara_alertas_atraso_min') || 0),
      ignorados: (function () { try { return JSON.parse(Parametros.get('samsara_ignorados') || 'null'); } catch (e) { return null; } })(),
      alertas_nuevas_7d: alertas.filter((a) => a.origen !== 'seguridad' && a.creado_en && new Date(a.creado_en).getTime() >= semana).map((a) => a.nombre),
      alertas_ya_no_existen: alertas.filter((a) => a.en_samsara === false && a.archivada !== true && AlertasSamsaraService.destinoDe(a) !== 'ninguno').length,
      etiquetas_sin_asignar: DB.table('etiquetas_samsara').where((e) => e.activo !== false && (!e.uso || e.uso === 'sin_asignar')).length,
    };
    // Espacio: lo que ocupan las evidencias registradas y el uso de la cuenta de Google (integración Archivos)
    let espacio = null;
    try { espacio = Archivos.espacio(); } catch (e) { console.warn('Espacio de Drive: ' + e.message); }
    out.sistema = {
      evidencias_bytes: DB.table('evidencias').all().filter((e) => e.estado !== 'subiendo' && String(e.alarma_id || '').indexOf('eliminada:') !== 0)
        .reduce((s, e) => s + (Number(e.tamano) || 0), 0),
      espacio_usado: espacio ? espacio.usado : null, espacio_limite: espacio ? espacio.limite : null,
    };
    return out;
  },
};
