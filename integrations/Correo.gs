/**
 * Transporte de correo. NotificationService arma el mensaje y aquí solo se entrega.
 * En Apps Script (pruebas) sale con MailApp desde la cuenta de Google del proyecto: NO usa la configuración SMTP de
 * Configuración → Integraciones. En Docker se reemplaza por un cliente SMTP con la misma interfaz, que toma de esa
 * configuración el servidor, el remitente y "responder a" (contrato en docs/integraciones.md).
 */
const Correo = {
  /** mensaje = { name, to, subject, htmlBody, body, replyTo?, inlineImages?, attachments? } */
  enviar: function (mensaje) {
    MailApp.sendEmail(mensaje);
  },
};
