/**
 * Ajustes de datos que se aplican UNA sola vez en producción (como las migraciones de una base de datos).
 * Cada migración tiene un id; al aplicarse se guarda "migracion.<id>" en la tabla parametros.
 * Se ejecutan al inicio del ciclo de cada minuto y de las funciones de sincronización.
 */
const Migraciones = {
  LISTA: [
    {
      id: '2026-11-25-recuperar-desde-24-nov',
      descripcion: 'Volver a leer eventos de cámara y alertas desde el 24/11 00:00 (faltaron por leer los eventos por fecha de creación)',
      aplicar: function () {
        const desde = '2026-11-24T06:00:00.000Z';   // 24/11/2026 00:00 en Ciudad de México
        Parametros.set('samsara_recuperar_desde', desde);
        Parametros.set('samsara_safety_reinicio', desde);
        Parametros.set('samsara_alertas_ultimo', desde);
        return 'Se vuelven a leer desde ' + desde + ' (sin duplicar las que ya existen)';
      },
    },
    {
      id: '2026-11-25-reparar-hora-alarmas',
      descripcion: 'Reparar alarmas con hora de recepción inválida (se veían como NaN:NaN)',
      aplicar: function () {
        const valida = (v) => v !== '' && v !== null && v !== undefined && !isNaN(new Date(v).getTime());
        const repo = DB.table('alarmas');
        const cambios = {};
        const muestras = [];
        let sinArreglo = 0;
        repo.where((a) => !valida(a.recibida_en)).forEach((a) => {
          if (muestras.length < 3) muestras.push((a.unidad_id || '?') + '=' + JSON.stringify(a.recibida_en));
          const m = String(a.externo_id || '').match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/);
          const f = m ? m[0] : valida(a.ultima_en) ? a.ultima_en : valida(a.tomada_en) ? a.tomada_en : '';
          if (f) cambios[a.id] = { recibida_en: new Date(f) }; else sinArreglo++;
        });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return Object.keys(cambios).length + ' reparadas' + (sinArreglo ? ', ' + sinArreglo + ' sin fecha para reparar' : '') + (muestras.length ? '; valores encontrados: ' + muestras.join(', ') : '');
      },
    },
    {
      id: '2026-11-24-limpiar-alertas-viejas',
      descripcion: 'Cierre de alarmas de alertas configuradas "nuevas" sin actividad en más de 24 h (incidentes viejos)',
      aplicar: function () {
        const limite = Date.now() - 24 * 3600000;
        const ahora = new Date();
        const repo = DB.table('alarmas');
        const cambios = {};
        repo.where((a) => a.origen === 'samsara_alerta' && a.estatus === 'nueva' && new Date(a.ultima_en || a.recibida_en).getTime() < limite)
          .forEach((a) => {
            cambios[a.id] = { estatus: 'descartada', resultado: 'Alerta antigua (limpieza)', cerrada_en: ahora,
              notas: [a.notas, 'Cerrada por limpieza: alerta sin actividad en más de 24 h.'].filter(Boolean).join('\n') };
          });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return Object.keys(cambios).length + ' alarmas de alertas configuradas cerradas';
      },
    },
    {
      id: '2026-11-24-limpiar-eventos-camara-viejos',
      descripcion: 'Cierre de alarmas de cámara "nuevas" con más de 24 h (eventos viejos que Samsara volvió a entregar al modificarse)',
      aplicar: function () {
        const limite = Date.now() - 24 * 3600000;
        const ahora = new Date();
        const repo = DB.table('alarmas');
        const cambios = {};
        const porArea = { monitoreo: 0, seguridad_vial: 0 };
        repo.where((a) => a.origen === 'samsara_seguridad' && a.estatus === 'nueva' && a.recibida_en && new Date(a.recibida_en).getTime() < limite)
          .forEach((a) => {
            cambios[a.id] = { estatus: 'descartada', resultado: 'Evento antiguo (limpieza)', cerrada_en: ahora,
              notas: [a.notas, 'Cerrada por limpieza: evento de cámara de más de 24 h que entró porque se modificó en Samsara.'].filter(Boolean).join('\n') };
            porArea[bandejaDe_(a)]++;
          });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return Object.keys(cambios).length + ' alarmas de cámara cerradas (Monitoreo ' + porArea.monitoreo + ', Seguridad Vial ' + porArea.seguridad_vial + ')';
      },
    },
    {
      id: '2026-11-18-seguridad-vial',
      descripcion: 'Destino de alertas y eventos de cámara (Monitoreo / Seguridad Vial)',
      aplicar: function () {
        const repo = DB.table('alertas_samsara');
        const conocidas = {};
        AlertasSamsaraService.ETIQUETAS_SEGURIDAD.forEach((e) => { conocidas[AlertasSamsaraService.PREFIJO_ETIQUETA + e[0]] = e[3]; });
        const cambios = {};
        let sv = 0;
        repo.all().forEach((a) => {
          if (AlertasSamsaraService.DESTINOS.indexOf(a.destino) !== -1) return;
          let destino = a.vigilar === true ? 'monitoreo' : 'ninguno';
          // Eventos de cámara que se vigilaban: conducta de manejo -> Seguridad Vial (pasajero y cámara obstruida siguen en Monitoreo)
          if (a.origen === 'seguridad' && a.vigilar === true) destino = conocidas[a.configuracion_id] || 'seguridad_vial';
          if (destino === 'seguridad_vial' || destino === 'ambos') sv++;
          cambios[a.id] = { destino: destino, vigilar: destino !== 'ninguno' };
        });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return Object.keys(cambios).length + ' alertas/eventos con destino (' + sv + ' a Seguridad Vial)';
      },
    },
    {
      id: '2026-11-17-recuperar-eventos-url-larga',
      descripcion: 'Releer los eventos de cámara desde el último ciclo correcto (fallaron por "Longitud de URL" de las alertas)',
      aplicar: function () {
        const ultima = Parametros.get('samsara_ultima_sync');
        if (!ultima) return 'sin ciclo previo (se omite)';
        const desde = new Date(new Date(ultima).getTime() - 2 * 60000);
        if (Date.now() - desde.getTime() > 24 * 3600000) return 'último ciclo correcto hace más de 24 h (se omite)';
        Parametros.set('samsara_safety_cursor', '');
        Parametros.set('samsara_safety_inicio', desde.toISOString());
        return 'eventos de cámara se releen desde ' + desde.toISOString() + ' (no se duplican)';
      },
    },
    {
      id: '2026-11-17-etiquetas-cerdo-vivo',
      descripcion: 'Etiquetas reales de Samsara "Cerdo Vivo", "Cerdo Vivo Foraneo" y "Kulkaba" → circuito CERDO VIVO',
      aplicar: function () {
        const K = (s) => CatalogoService.clave(s);
        const circ = DB.table('circuitos').where((c) => K(c.nombre) === 'CERDO VIVO')[0];
        if (!circ) return 'sin circuito CERDO VIVO (se omite)';
        const repo = DB.table('etiquetas_samsara');
        const filas = repo.all();
        let n = 0;
        ['Cerdo Vivo', 'Cerdo Vivo Foraneo', 'Kulkaba'].forEach((nombre) => {
          const f = filas.find((x) => K(x.etiqueta) === K(nombre));
          if (f) repo.update(f.id, { uso: 'circuito', circuito_id: circ.id, activo: true });
          else repo.insert({ etiqueta: nombre, samsara_tag_id: '', uso: 'circuito', circuito_id: circ.id, activo: true });
          n++;
        });
        // Los nombres que se habían supuesto y no existen en Samsara se desactivan.
        filas.filter((x) => ['CERDO VIVO BAJIO', 'CERDO VIVO SURESTE'].indexOf(K(x.etiqueta)) !== -1 && !x.samsara_tag_id)
          .forEach((x) => repo.update(x.id, { activo: false }));
        return n + ' etiquetas asignadas';
      },
    },
    {
      id: '2026-11-25-solo-alarmas-recientes',
      descripcion: 'Terminar la recuperación desde el 24/11: leer solo lo reciente y cerrar las alarmas nuevas de más de 12 h',
      aplicar: function () {
        const ahora = new Date();
        const desde = new Date(ahora.getTime() - 60 * 60000).toISOString();
        Parametros.set('samsara_recuperar_desde', '');
        Parametros.set('samsara_safety_reinicio', desde);
        Parametros.set('samsara_alertas_ultimo', desde);
        const limite = ahora.getTime() - 12 * 3600000;
        const repo = DB.table('alarmas');
        const cambios = {};
        const porOrigen = {};
        repo.where((a) => String(a.origen || '').indexOf('samsara') === 0 && a.estatus === 'nueva' &&
          new Date(a.ultima_en || a.recibida_en).getTime() < limite).forEach((a) => {
          const camara = a.origen === 'samsara_seguridad';
          cambios[a.id] = { estatus: 'descartada', resultado: camara ? 'Evento antiguo (limpieza)' : 'Alerta antigua (limpieza)', cerrada_en: ahora,
            notas: [a.notas, 'Cerrada por limpieza: alarma de más de 12 h sin atender (solo se atienden las actuales).'].filter(Boolean).join('\n') };
          porOrigen[a.origen] = (porOrigen[a.origen] || 0) + 1;
        });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return 'Lectura desde ' + desde + '; cerradas: ' + JSON.stringify(porOrigen);
      },
    },
    {
      id: '2026-11-25-releer-desde-10am',
      descripcion: 'Volver a leer cámaras y alertas desde hoy 10:00 (hueco de la mañana) y cerrar las alarmas nuevas del 24/11 que entraron después de la limpieza',
      aplicar: function () {
        const ahora = Date.now();
        const limite = ahora - CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H * 3600000;
        const desde = new Date(Math.max(new Date('2026-11-25T16:00:00.000Z').getTime(), limite + 5 * 60000)).toISOString();   // 10:00 en Ciudad de México
        Parametros.set('samsara_safety_reinicio', desde);
        Parametros.set('samsara_alertas_ultimo', desde);
        Parametros.set('samsara_recuperar_hasta', new Date(ahora + 60 * 60000).toISOString());
        // Por la hora del EVENTO (recibida_en): las de cámara no tienen ultima_en
        const repo = DB.table('alarmas');
        const cambios = {};
        repo.where((a) => String(a.origen || '').indexOf('samsara') === 0 && a.estatus === 'nueva' && a.recibida_en &&
          new Date(a.recibida_en).getTime() < limite).forEach((a) => {
          cambios[a.id] = { estatus: 'descartada', resultado: a.origen === 'samsara_seguridad' ? 'Evento antiguo (limpieza)' : 'Alerta antigua (limpieza)', cerrada_en: new Date(),
            notas: [a.notas, 'Cerrada por limpieza: alarma de más de ' + CONFIG.SAMSARA.MAX_ANTIGUEDAD_EVENTO_H + ' h sin atender.'].filter(Boolean).join('\n') };
        });
        if (Object.keys(cambios).length) repo.updateMany(cambios);
        return 'Lectura desde ' + desde + '; cerradas: ' + Object.keys(cambios).length;
      },
    },    {
      id: '2026-11-26-separar-operaciones',
      descripcion: 'Separar el catálogo "Clientes / operaciones" en Clientes y Operaciones (Perecedero, Seco, Canastillas)',
      aplicar: function () {
        const K = (s) => CatalogoService.clave(s);
        const tickets = DB.table('tickets').all();
        const comoOp = {}, comoCli = {};
        tickets.forEach((t) => { if (t.operacion) comoOp[K(t.operacion)] = true; if (t.cliente) comoCli[K(t.cliente)] = true; });
        const cat = DB.table('catalogos');
        const ops = {};
        cat.where((c) => c.tipo === 'operacion').forEach((c) => { ops[K(c.nombre)] = true; });
        const BASE = ['PERECEDERO', 'SECO', 'CANASTILLAS'];
        const cambios = {};
        let movidos = 0, copiados = 0, nuevos = 0;
        cat.where((c) => c.tipo === 'cliente').forEach((c) => {
          const k = K(c.nombre);
          const base = BASE.indexOf(k) !== -1;
          if ((comoOp[k] || base) && !comoCli[k]) {          // solo se usó como operación (o es una operación base): se mueve
            if (ops[k]) return;
            cambios[c.id] = { tipo: 'operacion', actualizado_en: new Date() }; ops[k] = true; movidos++;
          } else if (comoOp[k] && comoCli[k] && !ops[k]) {   // se usó en los dos campos: queda en ambos
            cat.insert({ tipo: 'operacion', nombre: c.nombre, circuito_id: '', estatus: c.estatus || 'Activo', origen: 'separacion',
              externo_id: '', creado_por: 'sistema', creado_en: new Date(), actualizado_en: new Date() });
            ops[k] = true; copiados++;
          }
        });
        if (Object.keys(cambios).length) cat.updateMany(cambios);
        BASE.forEach((n) => {
          if (ops[n]) return;
          cat.insert({ tipo: 'operacion', nombre: n, circuito_id: '', estatus: 'Activo', origen: 'manual', externo_id: '',
            creado_por: 'sistema', creado_en: new Date(), actualizado_en: new Date() });
          ops[n] = true; nuevos++;
        });
        return movidos + ' movido(s) a Operaciones, ' + copiados + ' en ambos catálogos, ' + nuevos + ' operación(es) nueva(s)';
      },
    },
  ],

  /** Aplica las pendientes. Devuelve los ids aplicados en esta ejecución. */
  aplicarPendientes: function () {
    const hechas = [];
    this.LISTA.forEach((m) => {
      const clave = 'migracion.' + m.id;
      if (Parametros.get(clave)) return;
      const r = m.aplicar();
      Parametros.set(clave, new Date().toISOString() + ' · ' + (r || 'ok'));
      bitacora_('', '', 'sistema', 'parametro', 'Migración aplicada: ' + m.descripcion + ' (' + (r || 'ok') + ')');
      hechas.push(m.id);
    });
    return hechas;
  },
};
