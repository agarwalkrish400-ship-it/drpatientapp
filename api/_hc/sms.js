export async function sendSmsOtp(sql, { clinicId = null, patientId = null, phone, otp, purpose = 'verification' }) {
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const msg91Key = process.env.MSG91_AUTH_KEY;
  const msg91TemplateId = process.env.MSG91_TEMPLATE_ID;
  let status = 'mock_sandbox';
  let providerRef = null;

  if (msg91Key && msg91TemplateId && cleanPhone.length >= 10) {
    try {
      const mobile = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
      const resp = await fetch('https://control.msg91.com/api/v5/otp', {
        method: 'POST',
        headers: {
          authkey: msg91Key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          template_id: msg91TemplateId,
          mobile,
          otp: String(otp),
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (resp.ok && json.type === 'success') {
        status = 'sent';
        providerRef = json.request_id || null;
      } else {
        status = 'failed';
      }
    } catch {
      status = 'failed';
    }
  }

  // Never log raw OTP plaintext into persisted notifications in production
  const maskedBody = `ClinicOS ${purpose} OTP requested for ${String(phone || '').replace(/.(?=.{4})/g, '*')}`;
  await sql`
    INSERT INTO notifications (clinic_id, patient_id, channel, title, message, payload_json, status)
    VALUES (
      ${clinicId}, ${patientId}, 'sms', ${`SMS OTP (${purpose})`}, ${maskedBody},
      ${JSON.stringify({ provider: msg91Key ? 'msg91' : 'sandbox', providerRef })}::jsonb, ${status}
    )
  `;

  return { status, providerRef };
}
