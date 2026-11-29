/**
 * Vercel Serverless Function: POST /api/submit-admission
 * Runs on Node.js Fluid Compute (default runtime — zero external npm packages required).
 *
 * Simultaneously delivers every validated admission submission to:
 *   1. School Admin Email via Resend REST API (or swap for Nodemailer SMTP / EmailJS)
 *   2. School WhatsApp Number via Meta WhatsApp Cloud API (background delivery)
 *
 * Required Environment Variables (configure in Vercel Project Settings -> Environment Variables):
 *   - RESEND_API_KEY
 *   - RESEND_FROM_EMAIL
 *   - SCHOOL_ADMIN_EMAIL (defaults to sspspeechandhope@gmail.com)
 *   - WHATSAPP_ACCESS_TOKEN
 *   - WHATSAPP_PHONE_NUMBER_ID
 *   - SCHOOL_WHATSAPP_TO (defaults to 923479912072; digits only, with country code)
 *   - WHATSAPP_API_VERSION (optional, defaults to v21.0)
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const REQUIRED_FIELDS = [
  { key: 'childName', label: "Child's Full Name" },
  { key: 'dob', label: 'Date of Birth' },
  { key: 'grade', label: 'Grade Applying For' },
  { key: 'parentName', label: 'Parent / Guardian Name' },
  { key: 'phone', label: 'Phone Number' },
  { key: 'email', label: 'Email Address' },
  { key: 'address', label: 'Home Address' },
];

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeAndValidate(body) {
  const fields = {};
  const fieldErrors = {};

  for (const { key, label } of REQUIRED_FIELDS) {
    const raw = body && typeof body[key] === 'string' ? body[key].trim() : '';
    fields[key] = raw;
    if (!raw) {
      fieldErrors[key] = `${label} is required.`;
    }
  }

  if (fields.email && !EMAIL_REGEX.test(fields.email)) {
    fieldErrors.email = 'Please provide a valid email address.';
  }

  const phoneDigits = fields.phone.replace(/\D/g, '');
  if (fields.phone && phoneDigits.length < 7) {
    fieldErrors.phone = 'Please provide a valid phone number.';
  }

  return { fields, fieldErrors, isValid: Object.keys(fieldErrors).length === 0 };
}

function buildAdmissionMessages(fields, referenceCode, submittedAt) {
  const plainText = [
    `NEW ADMISSION APPLICATION (${referenceCode})`,
    `Shining Stars Pre School & Academy — SSP Speech & Hope`,
    `Submitted: ${submittedAt}`,
    ``,
    `Child's Full Name: ${fields.childName}`,
    `Date of Birth: ${fields.dob}`,
    `Grade Applying For: ${fields.grade}`,
    `Parent / Guardian Name: ${fields.parentName}`,
    `Phone Number: ${fields.phone}`,
    `Email Address: ${fields.email}`,
    `Home Address: ${fields.address}`,
  ].join('\n');

  const rows = [
    ['Reference ID', referenceCode],
    ['Submitted At', submittedAt],
    ["Child's Full Name", fields.childName],
    ['Date of Birth', fields.dob],
    ['Grade Applying For', fields.grade],
    ['Parent / Guardian Name', fields.parentName],
    ['Phone Number', fields.phone],
    ['Email Address', fields.email],
    ['Home Address', fields.address],
  ]
    .map(
      ([label, val]) => `
        <tr>
          <td style="padding:10px 14px;border-bottom:1px solid #e6ecf5;font-weight:700;color:#14284b;width:38%;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e6ecf5;color:#273b5e;vertical-align:top;">${escapeHtml(val)}</td>
        </tr>`
    )
    .join('');

  const htmlBody = `
    <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #dce5f2;border-radius:14px;overflow:hidden;">
      <div style="background:#14284b;color:#ffffff;padding:22px 24px;">
        <p style="margin:0;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#ffc845;font-weight:700;">Shining Stars Pre School &amp; Academy • SSP Speech &amp; Hope</p>
        <h1 style="margin:6px 0 0;font-size:20px;">New Online Admission Application</h1>
      </div>
      <div style="padding:20px 24px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;line-height:1.5;">
          ${rows}
        </table>
      </div>
      <div style="background:#f6f9fd;padding:14px 24px;font-size:12px;color:#5a6b84;">
        Sent automatically from the Admissions Portal • DC Office Road, District Bhimber A.K.
      </div>
    </div>
  `.trim();

  return { plainText, htmlBody };
}

/**
 * 1. Send formatted admission application to the School Admin Email via Resend API.
 *    - Set RESEND_API_KEY, RESEND_FROM_EMAIL, and SCHOOL_ADMIN_EMAIL in Vercel Env Vars.
 *    - Alternative: If using Nodemailer SMTP instead of Resend, replace this fetch() call
 *      with nodemailer.createTransport({ host, port, auth: { user, pass } }).sendMail(...).
 */
async function sendAdminEmail({ referenceCode, fields, plainText, htmlBody }) {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
  const toEmail = process.env.SCHOOL_ADMIN_EMAIL || 'sspspeechandhope@gmail.com';

  if (!apiKey) {
    const err = new Error('Missing RESEND_API_KEY environment variable.');
    err.code = 'CONFIG_MISSING';
    throw err;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      reply_to: fields.email,
      subject: `New Admission Application [${referenceCode}] - ${fields.childName} (${fields.grade})`,
      text: plainText,
      html: htmlBody,
    }),
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`Resend API error (${res.status}): ${details}`);
  }

  return res.json();
}

/**
 * 2. Send formatted admission summary automatically in the background via Meta WhatsApp Cloud API.
 *    - Set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, and SCHOOL_WHATSAPP_TO in Vercel Env Vars.
 *    - Note: Meta Cloud API delivers free-form `type: "text"` messages within a 24-hour customer
 *      service window (after the school number initiates/replies with your business number). For
 *      initiating outside 24h without prior reply, register an approved Meta message template and
 *      switch `type: "template"` below.
 *    - Alternative (Twilio): POST to https://api.twilio.com/2010-04-01/Accounts/{SID}/Messages.json.
 */
async function sendSchoolWhatsApp({ plainText }) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const rawRecipient = process.env.SCHOOL_WHATSAPP_TO || '923479912072';
  const toNumber = rawRecipient.replace(/\D/g, '');
  const apiVersion = process.env.WHATSAPP_API_VERSION || 'v21.0';

  if (!token || !phoneNumberId) {
    const err = new Error('Missing WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID environment variable.');
    err.code = 'CONFIG_MISSING';
    throw err;
  }

  if (!toNumber) {
    const err = new Error('Missing or invalid SCHOOL_WHATSAPP_TO environment variable.');
    err.code = 'CONFIG_MISSING';
    throw err;
  }

  const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toNumber,
      type: 'text',
      text: {
        preview_url: false,
        body: plainText,
      },
    }),
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`WhatsApp Cloud API error (${res.status}): ${details}`);
  }

  return res.json();
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'POST, OPTIONS',
    },
  });
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request payload.' },
      { status: 400 }
    );
  }

  const { fields, fieldErrors, isValid } = normalizeAndValidate(body);
  if (!isValid) {
    return Response.json(
      {
        ok: false,
        error: 'Please fill in all required fields accurately.',
        fieldErrors,
      },
      { status: 400 }
    );
  }

  const referenceCode = `SS-${Math.floor(100000 + Math.random() * 900000)}`;
  const submittedAt = new Date().toLocaleString('en-PK', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Karachi',
  });

  const { plainText, htmlBody } = buildAdmissionMessages(fields, referenceCode, submittedAt);

  // Run Email and WhatsApp automated notifications simultaneously
  const [emailResult, whatsappResult] = await Promise.allSettled([
    sendAdminEmail({ referenceCode, fields, plainText, htmlBody }),
    sendSchoolWhatsApp({ referenceCode, plainText }),
  ]);

  const emailSent = emailResult.status === 'fulfilled';
  const whatsappSent = whatsappResult.status === 'fulfilled';

  if (emailSent && whatsappSent) {
    return Response.json(
      {
        ok: true,
        referenceCode,
        message: 'Application Submitted Successfully',
        emailSent: true,
        whatsappSent: true,
      },
      { status: 200 }
    );
  }

  const emailError = emailSent ? null : (emailResult.reason?.message || 'Email delivery failed');
  const whatsappError = whatsappSent ? null : (whatsappResult.reason?.message || 'WhatsApp delivery failed');

  console.error('[submit-admission] Delivery failed', {
    referenceCode,
    emailSent,
    whatsappSent,
    emailError,
    whatsappError,
  });

  const isConfigMissing =
    emailResult.reason?.code === 'CONFIG_MISSING' ||
    whatsappResult.reason?.code === 'CONFIG_MISSING';

  const failedChannels = [];
  if (!emailSent) failedChannels.push('Email');
  if (!whatsappSent) failedChannels.push('WhatsApp');

  const userErrorMessage = isConfigMissing
    ? `Automated ${failedChannels.join(' and ')} delivery is not configured on the server yet. Please contact the admissions office or add the required environment variables.`
    : `We could not complete automated delivery via ${failedChannels.join(' and ')}. Please try again or call 0347-9912072.`;

  return Response.json(
    {
      ok: false,
      referenceCode,
      error: userErrorMessage,
      emailSent,
      whatsappSent,
      errors: {
        email: emailError,
        whatsapp: whatsappError,
      },
    },
    { status: isConfigMissing ? 500 : 502 }
  );
}
