// Plantillas de los correos a clientes. HTML simple con estilos en línea (los clientes de
// correo ignoran las hojas de estilo) y versión de texto para los que no muestran HTML.

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
}[char]));

const marco = (titulo, cuerpo) => `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#334155">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e9f0;border-radius:12px">
    <tr><td style="padding:24px 28px;border-bottom:1px solid #e5e9f0">
      <strong style="font-size:18px;color:#0b1b33">BotEngine ERP</strong>
    </td></tr>
    <tr><td style="padding:28px">
      <h1 style="margin:0 0 16px;font-size:20px;color:#0f172a">${escapeHtml(titulo)}</h1>
      ${cuerpo}
    </td></tr>
    <tr><td style="padding:16px 28px;border-top:1px solid #e5e9f0;font-size:12px;color:#64748b">
      Recibiste este correo porque se creó una cuenta de BotEngine ERP con esta dirección. Si no fuiste tú, ignóralo.
    </td></tr>
  </table>
</body></html>`;

const boton = (href, texto) => `<p style="margin:24px 0">
  <a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold">${escapeHtml(texto)}</a>
</p>`;

const verificacion = ({ nombre, empresa, enlace, horas }) => ({
  asunto: `Confirma tu correo para activar ${empresa} en BotEngine ERP`,
  html: marco('Confirma tu correo', `
    <p>Hola ${escapeHtml(nombre)}:</p>
    <p>Creamos la cuenta de <strong>${escapeHtml(empresa)}</strong> en BotEngine ERP. Confirma que este es tu correo y te enviaremos enseguida tu usuario y contraseña de acceso.</p>
    ${boton(enlace, 'Confirmar mi correo')}
    <p style="font-size:13px;color:#64748b">El enlace vence en ${horas} horas. Si el botón no funciona, copia esta dirección en tu navegador:<br>
    <span style="word-break:break-all">${escapeHtml(enlace)}</span></p>`),
  texto: `Hola ${nombre}:\n\nCreamos la cuenta de ${empresa} en BotEngine ERP. Confirma tu correo abriendo este enlace y te enviaremos tu usuario y contraseña:\n\n${enlace}\n\nEl enlace vence en ${horas} horas.`
});

// motivo: 'verificado' (alta de la empresa), 'nuevo' (usuario creado por soporte) o 'restablecida'.
const INTRO_CREDENCIALES = {
  verificado: 'Tu correo quedó confirmado. Estos son tus datos para entrar a',
  nuevo: 'Te crearon un usuario en BotEngine ERP. Estos son tus datos para entrar a',
  restablecida: 'Restablecimos tu contraseña. Estos son tus datos para entrar a'
};

const credenciales = ({ nombre, empresa, url, email, password, diasPrueba, motivo = 'verificado' }) => ({
  asunto: `Tus datos de acceso a BotEngine ERP · ${empresa}`,
  html: marco(motivo === 'restablecida' ? 'Tu nueva contraseña temporal' : 'Tu cuenta está lista', `
    <p>Hola ${escapeHtml(nombre)}:</p>
    <p>${INTRO_CREDENCIALES[motivo]} <strong>${escapeHtml(empresa)}</strong>${diasPrueba ? ` (prueba gratuita de ${diasPrueba} días)` : ''}:</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;border:1px solid #e5e9f0;border-radius:8px;width:100%">
      <tr><td style="padding:10px 14px;color:#64748b;width:120px">Usuario</td><td style="padding:10px 14px"><strong>${escapeHtml(email)}</strong></td></tr>
      <tr><td style="padding:10px 14px;color:#64748b;border-top:1px solid #e5e9f0">Contraseña temporal</td><td style="padding:10px 14px;border-top:1px solid #e5e9f0;font-family:Consolas,Menlo,monospace;font-size:15px"><strong>${escapeHtml(password)}</strong></td></tr>
    </table>
    ${boton(`${url}/login.html`, 'Entrar a BotEngine ERP')}
    <p style="font-size:13px;color:#64748b">Al entrar por primera vez te pediremos crear tu propia contraseña; la temporal deja de funcionar en ese momento.</p>`),
  texto: `Hola ${nombre}:\n\n${INTRO_CREDENCIALES[motivo]} ${empresa}:\n\nUsuario: ${email}\nContraseña temporal: ${password}\n\nEntra en: ${url}/login.html\n\nAl entrar por primera vez te pediremos crear tu propia contraseña.`
});

const documentosContrato = ({ nombre, empresa, numero, documentos }) => ({
  asunto: `Documentos de contratación de BotEngine ERP · ${empresa} (${numero})`,
  html: marco('Tus documentos de contratación', `
    <p>Hola ${escapeHtml(nombre)}:</p>
    <p>Adjuntamos los documentos de contratación de BotEngine ERP para <strong>${escapeHtml(empresa)}</strong>:</p>
    <ul style="padding-left:20px;line-height:1.7">
      ${documentos.map((documento) => `<li>${escapeHtml(documento)}</li>`).join('')}
    </ul>
    <p>Revisa la propuesta y el contrato, completa los datos en blanco y firma la propuesta, el contrato y el Anexo A (con tus iniciales en cada página). Envíanos una copia escaneada respondiendo a este correo junto con los requisitos de la propuesta.</p>
    <p style="font-size:13px;color:#64748b">El acta de entrega se firma el día de la puesta en marcha; te la enviamos desde ahora para que conozcas lo que se verificará.</p>`),
  texto: `Hola ${nombre}:\n\nAdjuntamos los documentos de contratación de BotEngine ERP para ${empresa}:\n\n${documentos.map((documento) => `- ${documento}`).join('\n')}\n\nCompleta los datos en blanco y firma la propuesta, el contrato y el Anexo A (con tus iniciales en cada página). Envíanos una copia escaneada respondiendo a este correo junto con los requisitos de la propuesta.\n\nEl acta de entrega se firma el día de la puesta en marcha.`
});

// Cobro nuevo o recordatorio de uno pendiente (vencida = ya pasó la fecha de pago).
// conFacturaSat: va adjunta la factura emitida en la SAT; si no, solo el cobro.
// formaPago: cómo pagar (antes iba en el PDF del ERP).
const factura = ({ nombre, empresa, numero, concepto, total, vence, vencida, conFacturaSat = false, formaPago = '' }) => ({
  asunto: vencida
    ? `Recordatorio: cobro ${numero} de BotEngine ERP pendiente de pago`
    : `${conFacturaSat ? 'Factura' : 'Cobro'} ${numero} de BotEngine ERP · ${empresa}`,
  html: marco(vencida ? 'Tienes un pago pendiente' : (conFacturaSat ? 'Tu factura de BotEngine ERP' : 'Tu cobro de BotEngine ERP'), `
    <p>Hola ${escapeHtml(nombre)}:</p>
    <p>${vencida
      ? `El cobro <strong>${escapeHtml(numero)}</strong> de <strong>${escapeHtml(empresa)}</strong> venció el ${escapeHtml(vence)} y aún no registramos el pago.`
      : `Te enviamos el cobro <strong>${escapeHtml(numero)}</strong> de <strong>${escapeHtml(empresa)}</strong>.`}
      ${conFacturaSat ? ' Adjuntamos la factura electrónica emitida en la SAT.' : ''}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;border:1px solid #e5e9f0;border-radius:8px;width:100%">
      <tr><td style="padding:10px 14px;color:#64748b;width:120px">Concepto</td><td style="padding:10px 14px">${escapeHtml(concepto)}</td></tr>
      <tr><td style="padding:10px 14px;color:#64748b;border-top:1px solid #e5e9f0">Total</td><td style="padding:10px 14px;border-top:1px solid #e5e9f0"><strong>${escapeHtml(total)}</strong></td></tr>
      <tr><td style="padding:10px 14px;color:#64748b;border-top:1px solid #e5e9f0">${vencida ? 'Venció' : 'Vence'}</td><td style="padding:10px 14px;border-top:1px solid #e5e9f0">${escapeHtml(vence)}</td></tr>
    </table>
    ${formaPago ? `<p><strong>Forma de pago:</strong> ${escapeHtml(formaPago)}</p>` : ''}
    <p>Cuando pagues, responde a este correo con el comprobante indicando el número ${escapeHtml(numero)}, o súbelo en el ERP en Configuración → Pago de tu suscripción.</p>
    ${vencida ? '<p style="font-size:13px;color:#64748b">Si ya pagaste, ignora este mensaje; lo registraremos en cuanto lo confirmemos.</p>' : ''}`),
  texto: `Hola ${nombre}:\n\n${vencida
    ? `El cobro ${numero} de ${empresa} venció el ${vence} y aún no registramos el pago.`
    : `Te enviamos el cobro ${numero} de ${empresa}.`}${conFacturaSat ? ' Adjuntamos la factura electrónica emitida en la SAT.' : ''}\n\nConcepto: ${concepto}\nTotal: ${total}\n${vencida ? 'Venció' : 'Vence'}: ${vence}\n${formaPago ? `\nForma de pago: ${formaPago}\n` : ''}\nCuando pagues, responde a este correo con el comprobante indicando el número ${numero}, o súbelo en el ERP en Configuración → Pago de tu suscripción.`
});

// Agradecimiento cuando soporte registra el pago (o acepta el comprobante) de un cobro.
// conFacturaSat: va adjunta la factura emitida en la SAT.
const pagoRecibido = ({ nombre, empresa, numero, concepto, total, fechaPago, metodo, referencia, conFacturaSat = false }) => {
  const filas = [
    ['Cobro', numero],
    ['Concepto', concepto],
    ['Total pagado', total],
    ['Fecha de pago', fechaPago],
    ['Forma de pago', metodo],
    ['Referencia', referencia]
  ].filter(([, valor]) => valor);
  return {
    asunto: `Gracias por tu pago · cobro ${numero} de BotEngine ERP`,
    html: marco('¡Gracias por tu pago!', `
    <p>Hola ${escapeHtml(nombre)}:</p>
    <p>Recibimos el pago del cobro <strong>${escapeHtml(numero)}</strong> de <strong>${escapeHtml(empresa)}</strong>. Gracias por confiar en BotEngine ERP.${conFacturaSat ? ' Adjuntamos la factura electrónica emitida en la SAT.' : ''}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;border:1px solid #e5e9f0;border-radius:8px;width:100%">
      ${filas.map(([etiqueta, valor], index) => `<tr><td style="padding:10px 14px;color:#64748b;width:120px${index ? ';border-top:1px solid #e5e9f0' : ''}">${escapeHtml(etiqueta)}</td><td style="padding:10px 14px${index ? ';border-top:1px solid #e5e9f0' : ''}">${etiqueta === 'Total pagado' ? `<strong>${escapeHtml(valor)}</strong>` : escapeHtml(valor)}</td></tr>`).join('')}
    </table>
    <p>El cobro quedó registrado como pagado; también lo ves en el ERP en Configuración → Pago de tu suscripción.</p>
    <p style="font-size:13px;color:#64748b">Si tienes alguna duda sobre este pago, responde a este correo.</p>`),
    texto: `Hola ${nombre}:\n\nRecibimos el pago del cobro ${numero} de ${empresa}. Gracias por confiar en BotEngine ERP.${conFacturaSat ? ' Adjuntamos la factura electrónica emitida en la SAT.' : ''}\n\n${filas.map(([etiqueta, valor]) => `${etiqueta}: ${valor}`).join('\n')}\n\nEl cobro quedó registrado como pagado; también lo ves en el ERP en Configuración → Pago de tu suscripción.\n\nSi tienes alguna duda sobre este pago, responde a este correo.`
  };
};

module.exports = { verificacion, credenciales, documentosContrato, factura, pagoRecibido };
