/**
 * Desempeño por monitorista (KPIs del Caso de Negocio + asistencia por turno):
 *  - Tiempo en tomar la alarma (recibida -> primera vez que se tomó). Meta <= CONFIG.SLA.TICKET_META_MIN
 *  - Tiempo de atención (tomada -> ticket o descarte) y % dentro del plazo de la alarma
 *  - Hasta el ticket (recibida -> ticket generado): la meta de 5 a 10 min del Caso de Negocio para avisar al área
 *  - % con la primera nota a tiempo (también cuenta generar el ticket o descartar)
 * Casos anteriores (alarmas sin atencion_desde): se miden con sus reglas, en columnas aparte (hay_anteriores):
 *  - Tiempo de notificación al área (recibida -> ticket enviado). Meta <= CONFIG.SLA.TICKET_META_MIN
 *    Solo ticket (aunque después se envíe por correo): recibida -> ticket creado. No lleva primer estatus.
 *  - % tickets en meta, % primer estatus dentro de SLA (30–40 min)
 *  - Escalamientos, descartes, errores de envío, tiempo hasta el cierre
 *  - Turnos trabajados, horas en turno, alarmas por hora, retardos
 * filtroTurno: horario (matutino | vespertino | nocturno | diurno12 | nocturno12) o '' (todas las horas).
 *   Alarmas: por la hora en que llegaron. Turnos: por el horario que eligió el monitorista.
 */
const DesempenoService = {
  /** bandeja: monitoreo | seguridad_vial (Seguridad Vial: toda la flota, sin turnos ni SLA). */
  resumen: function (desde, hasta, estacionId, filtroTurno, bandeja) {
    const sv = bandeja === 'seguridad_vial';
    const d = new Date(desde).getTime();
    const h = new Date(hasta).getTime();
    const enRango = (f) => { const t = new Date(f).getTime(); return t >= d && t <= h; };
    const enTurno = (f) => !filtroTurno || TurnoService.enHorario(f, filtroTurno);

    const alarmas = DB.table('alarmas').where((a) => a.recibida_en && enRango(a.recibida_en) && enTurno(a.recibida_en) &&
      (!bandeja || bandejaDe_(a) === bandeja) && (sv || !estacionId || esDeEstacion_(a, estacionId)));
    const ticketsPorId = {};
    DB.table('tickets').all().forEach((t) => { ticketsPorId[t.id] = t; });
    const usuarios = {};
    DB.table('usuarios').all().forEach((u) => { usuarios[String(u.usuario).toLowerCase()] = u; });
    const turnos = sv ? [] : DB.table('turnos').where((t) => t.inicio_en && enRango(t.inicio_en) &&
      (!filtroTurno || t.turno === filtroTurno) && (!estacionId || String(t.estacion_id) === String(estacionId)));

    const grupos = {};
    const grupo = (k) => (grupos[k] = grupos[k] || { alarmas: [], turnos: [] });
    alarmas.filter((a) => a.asignado_a).forEach((a) => grupo(String(a.asignado_a).toLowerCase()).alarmas.push(a));
    turnos.forEach((t) => grupo(String(t.usuario).toLowerCase()).turnos.push(t));

    const prom = (arr) => (arr.length ? Math.round((arr.reduce((s, x) => s + x, 0) / arr.length) * 10) / 10 : null);
    const pct = (n, total) => (total ? Math.round((n / total) * 100) : null);

    const filas = Object.keys(grupos).map((login) => {
      const lista = grupos[login].alarmas;
      const sus = grupos[login].turnos;
      const tickets = lista.map((a) => ticketsPorId[a.ticket_id]).filter(Boolean);
      const sinCorreo = (t) => TicketService.modo_(t) === 'ticket' || !!t.correo_en;
      const avisados = tickets.filter((t) => !(lista.find((x) => x.id === t.alarma_id) || {}).atencion_desde && (t.enviado_en || sinCorreo(t)));
      const valido = (x) => x !== null && x >= 0;
      const minTomar = lista.map((a) => minutosEntre_(a.recibida_en, a.atencion_desde || a.tomada_en)).filter(valido);
      // Flujo actual: el SLA es de la alarma y termina al generar el ticket o descartarla
      const actuales = lista.filter((a) => a.atencion_desde);
      const fin = (a) => (ticketsPorId[a.ticket_id] || {}).creado_en || a.cerrada_en || '';
      const tomarActual = actuales.map((a) => minutosEntre_(a.recibida_en, a.atencion_desde)).filter(valido);
      const ms = (v) => new Date(v).getTime();
      const conPlazo = (campo, hecho) => actuales.filter((a) => a[campo] && (hecho(a) || Date.now() > ms(a[campo])));
      const atencion = conPlazo('sla_escalamiento_en', fin), atencionOk = atencion.filter((a) => fin(a) && ms(fin(a)) <= ms(a.sla_escalamiento_en));
      const primera = (a) => a.primer_estatus_en || fin(a);
      const notaElegibles = conPlazo('sla_primer_estatus_en', primera), notaOk = notaElegibles.filter((a) => primera(a) && ms(primera(a)) <= ms(a.sla_primer_estatus_en));
      const minTicket = avisados.map((t) => {
        const a = lista.find((x) => x.id === t.alarma_id);
        return a ? minutosEntre_(a.recibida_en, sinCorreo(t) ? t.creado_en : t.enviado_en) : null;
      }).filter((x) => x !== null && x >= 0);
      const primerElegibles = tickets.filter((t) => t.sla_primer_estatus_en && (t.primer_estatus_en || Date.now() > new Date(t.sla_primer_estatus_en).getTime()));
      const primerEnSla = primerElegibles.filter((t) => t.primer_estatus_en && new Date(t.primer_estatus_en) <= new Date(t.sla_primer_estatus_en));
      const cerradas = lista.filter((a) => a.cerrada_en);
      const horas = sus.reduce((s, t) => s + Math.max(0, (new Date(t.fin_en || Date.now()) - new Date(t.inicio_en)) / 3600000), 0);
      const u = usuarios[login] || {};
      return {
        login: login, nombre: u.nombre || login, turno_base: u.turno_base || '',
        turnos: sus.length, horas_turno: Math.round(horas * 10) / 10,
        retardos: sus.filter((t) => Number(t.retardo_min || 0) > CONFIG.TURNO_TOLERANCIA_RETARDO_MIN).length,
        atendidas: lista.length,
        alarmas_por_hora: horas >= 0.25 ? Math.round((lista.length / horas) * 10) / 10 : null, // con <15 min la tasa no es representativa
        abiertas: lista.filter((a) => a.estatus === 'en_atencion' || a.estatus === 'seguimiento').length,
        prom_min_tomar: prom(minTomar),
        tickets: tickets.length,
        tickets_error_envio: tickets.filter((t) => t.envio_error).length,
        prom_min_ticket: prom(minTicket),
        pct_ticket_en_meta: pct(minTicket.filter((m) => m <= CONFIG.SLA.TICKET_META_MIN).length, minTicket.length),
        // Elegibles: ya tienen primer estatus o su plazo ya venció (los que aún están en tiempo no cuentan).
        pct_primer_estatus_sla: pct(primerEnSla.length, primerElegibles.length),
        anteriores: lista.length - actuales.length,
        pct_tomar_en_meta: pct(tomarActual.filter((m) => m <= CONFIG.SLA.TICKET_META_MIN).length, tomarActual.length),
        prom_min_hasta_ticket: prom(tickets.map((t) => { const a = lista.find((x) => x.id === t.alarma_id); return a ? minutosEntre_(a.recibida_en, t.creado_en) : null; }).filter(valido)),
        prom_min_atencion: prom(actuales.map((a) => (fin(a) ? minutosEntre_(a.atencion_desde, fin(a)) : null)).filter(valido)),
        pct_atencion_sla: pct(atencionOk.length, atencion.length),
        pct_nota_sla: pct(notaOk.length, notaElegibles.length),
        escalados: lista.filter((a) => a.escalada_en || (ticketsPorId[a.ticket_id] || {}).escalado_en).length,
        descartadas: lista.filter((a) => a.estatus === 'descartada').length,
        prom_min_cierre: prom(cerradas.map((a) => minutosEntre_(a.recibida_en, a.cerrada_en)).filter((x) => x !== null && x >= 0)),
        // Tiempo de revisión: de tomarla a resolverla (reporte enviado o cerrada sin reporte)
        prom_min_revision: prom(lista.map((a) => {
          const t = ticketsPorId[a.ticket_id];
          return minutosEntre_(a.atencion_desde || a.tomada_en, (t && t.creado_en) || a.cerrada_en);
        }).filter((x) => x !== null && x >= 0)),
      };
    }).sort((a, b) => b.atendidas - a.atendidas);

    const sinTomar = alarmas.filter((a) => a.estatus === 'nueva');
    return {
      desde: new Date(d), hasta: new Date(h), meta_ticket_min: CONFIG.SLA.TICKET_META_MIN, turnos_catalogo: TurnoService.horariosDef(),
      bandeja: bandeja || '', hay_anteriores: !sv && filas.some((f) => f.anteriores > 0),
      totales: {
        recibidas: alarmas.length,
        sin_tomar: sinTomar.length,
        mas_antigua_sin_tomar_min: sinTomar.length ? Math.round(Math.max.apply(null, sinTomar.map((a) => minutosEntre_(a.recibida_en, new Date())))) : null,
        tickets: filas.reduce((s, f) => s + f.tickets, 0),
        descartadas: filas.reduce((s, f) => s + f.descartadas, 0),
        turnos: turnos.length,
      },
      monitoristas: filas,
    };
  },
};
