/**
 * Vercel Serverless Function: POST /api/submit-admission
 * Runs on Node.js Fluid Compute.
 *
 * Automated Admission Processing:
 *   1. Validates all form fields & uploaded document attachments (multipart/form-data or JSON).
 *   2. Checks Supabase `public.admissions_applications` for recent duplicate submissions.
 *   3. Simultaneously delivers the complete application + document attachments to:
 *        - School Email (sspspeechandhope@gmail.com) via Resend API OR Nodemailer SMTP
 *        - School WhatsApp (+92 347 9912072) via Official Meta WhatsApp Business Cloud API
 *   4. Saves complete application + delivery statuses into Supabase `public.admissions_applications`
 *      for the Admin Dashboard.
 *   5. Returns HTTP 200 ONLY when BOTH Database Save AND Email Delivery succeed, plus
 *      transparent WhatsApp delivery status.
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FILES = 3;
const MAX_SINGLE_FILE_BYTES = 1.5 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 3 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const ALLOWED_EXTENSIONS = /\.(pdf|jpe?g|png|webp|docx?)$/i;

const REQUIRED_FIELDS = [
  { key: 'childName', label: "Child's Full Name" },
  { key: 'dob', label: 'Date of Birth' },
  { key: 'childAge', label: "Child's Age" },
  { key: 'gender', label: 'Gender' },
  { key: 'bloodGroup', label: 'Blood Group' },
  { key: 'admissionYear', label: 'Admission Year' },
  { key: 'grade', label: 'Required Program / Grade' },
  { key: 'fatherName', label: "Father's Name" },
  { key: 'fatherOccupation', label: "Father's Occupation" },
  { key: 'motherName', label: "Mother's Name" },
  { key: 'parentName', label: 'Parent / Guardian Name' },
  { key: 'phone', label: 'Contact Number' },
  { key: 'whatsappNumber', label: 'WhatsApp Number' },
  { key: 'emergencyContact', label: 'Emergency Contact No' },
  { key: 'email', label: 'Email Address' },
  { key: 'address', label: 'Home Address' },
];

const DEFAULT_SUPABASE_URL = 'https://ctrdlxdipgynkptvwhdu.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_hSdpdbr4YNhKjo99TFTgew_Cpanymhh';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function canonicalPakPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('923') && digits.length === 12) return '0' + digits.slice(2);
  if (digits.startsWith('00923') && digits.length === 14) return '0' + digits.slice(4);
  return digits;
}

function isValidPakMobile(raw) {
  return /^03\d{9}$/.test(canonicalPakPhone(raw));
}

function normalizeText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function computeFingerprint(fields) {
  return [
    normalizeText(fields.childName),
    normalizeText(fields.dob),
    canonicalPakPhone(fields.phone),
    normalizeText(fields.grade),
  ].join('|');
}

async function parseIncomingRequest(request) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const raw = {};
    const files = [];

    for (const [key, value] of formData.entries()) {
      if (typeof value === 'string') {
        raw[key] = value;
      } else if (value && typeof value.arrayBuffer === 'function' && value.size > 0) {
        const buffer = Buffer.from(await value.arrayBuffer());
        files.push({
          name: value.name || 'document',
          type: value.type || 'application/octet-stream',
          size: buffer.length,
          buffer,
        });
      }
    }
    return { raw, files };
  }

  const body = await request.json();
  return { raw: body || {}, files: [] };
}

function validateSubmission(raw, files) {
  const str = (key, fallback = '') =>
    raw && typeof raw[key] === 'string' ? raw[key].trim() : fallback;

  const fields = {
    childName: str('childName'),
    dob: str('dob'),
    childAge: str('childAge'),
    gender: str('gender'),
    bloodGroup: str('bloodGroup'),
    admissionYear: str('admissionYear', '2026'),
    grade: str('grade'),
    specialNeeds: str('specialNeeds'),
    fatherName: str('fatherName'),
    fatherOccupation: str('fatherOccupation'),
    motherName: str('motherName'),
    parentName: str('parentName'),
    phone: str('phone'),
    whatsappNumber: str('whatsappNumber'),
    emergencyContact: str('emergencyContact'),
    email: str('email'),
    address: str('address'),
    previousSchool: str('previousSchool'),
    medicalCondition: str('medicalCondition'),
    referralSource: str('referralSource'),
    idempotencyKey: str('idempotencyKey'),
  };

  const fieldErrors = {};
  for (const { key, label } of REQUIRED_FIELDS) {
    if (!fields[key]) {
      fieldErrors[key] = `${label} is required.`;
    }
  }

  if (fields.grade === 'Special Child Support Program' && !fields.specialNeeds) {
    fieldErrors.specialNeeds = "Please describe your child's special needs / support required.";
  }

  if (fields.email && !EMAIL_REGEX.test(fields.email)) {
    fieldErrors.email = 'Please provide a valid email address.';
  }

  if (fields.phone && !isValidPakMobile(fields.phone)) {
    fieldErrors.phone = 'Please provide a valid Pakistani mobile number (03xx-xxxxxxx).';
  }

  if (fields.whatsappNumber && !isValidPakMobile(fields.whatsappNumber)) {
    fieldErrors.whatsappNumber = 'Please provide a valid Pakistani WhatsApp number (03xx-xxxxxxx).';
  }

  const phoneDigits = canonicalPakPhone(fields.phone);
  const emergencyDigits = canonicalPakPhone(fields.emergencyContact);
  if (fields.emergencyContact && emergencyDigits.length < 10) {
    fieldErrors.emergencyContact = 'Please provide a valid emergency contact number.';
  } else if (phoneDigits && emergencyDigits && phoneDigits === emergencyDigits) {
    fieldErrors.emergencyContact = 'Emergency contact number must be different from Contact Number.';
  }

  if (files.length > MAX_FILES) {
    fieldErrors.documents = `You can upload at most ${MAX_FILES} documents.`;
  } else {
    let totalBytes = 0;
    for (const file of files) {
      totalBytes += file.size;
      const mimeOk = ALLOWED_MIME_TYPES.has(file.type.toLowerCase());
      const extOk = ALLOWED_EXTENSIONS.test(file.name);
      if (!mimeOk && !extOk) {
        fieldErrors.documents = `Unsupported file type: ${file.name}. Allowed: PDF, JPG, PNG, WEBP, DOC, DOCX.`;
        break;
      }
      if (file.size > MAX_SINGLE_FILE_BYTES) {
        fieldErrors.documents = `File "${file.name}" exceeds the 1.5 MB limit.`;
        break;
      }
    }
    if (!fieldErrors.documents && totalBytes > MAX_TOTAL_FILE_BYTES) {
      fieldErrors.documents = 'Total attachment size must not exceed 3 MB.';
    }
  }

  return { fields, fieldErrors, isValid: Object.keys(fieldErrors).length === 0 };
}

function buildAdmissionMessages(fields, files, referenceCode, submittedAt) {
  const docNames = files.length
    ? files.map((f) => `${f.name} (${(f.size / 1024).toFixed(0)} KB)`).join(', ')
    : 'None attached';

  const plainText = [
    `*NEW ADMISSION APPLICATION — ${referenceCode}*`,
    `Shining Stars Pre School & Academy (SSP Speech & Hope)`,
    `Submitted: ${submittedAt}`,
    ``,
    `*1. Child Information*`,
    `• Child Name: ${fields.childName}`,
    `• Date of Birth: ${fields.dob}`,
    `• Age: ${fields.childAge}`,
    `• Gender: ${fields.gender}`,
    `• Blood Group: ${fields.bloodGroup}`,
    `• Admission Year: ${fields.admissionYear}`,
    ``,
    `*2. Program / Class*`,
    `• Required Program / Grade: ${fields.grade}`,
    `• Special Needs / Support Required: ${fields.specialNeeds || 'N/A'}`,
    ``,
    `*3. Parent / Guardian Information*`,
    `• Father Name: ${fields.fatherName}`,
    `• Father Occupation: ${fields.fatherOccupation}`,
    `• Mother Name: ${fields.motherName}`,
    `• Parent / Guardian Name: ${fields.parentName}`,
    `• Contact Number: ${fields.phone}`,
    `• WhatsApp Number: ${fields.whatsappNumber}`,
    `• Emergency Contact: ${fields.emergencyContact}`,
    `• Email Address: ${fields.email}`,
    `• Home Address: ${fields.address}`,
    ``,
    `*4. History & Supporting Documents*`,
    `• Previous School: ${fields.previousSchool || 'N/A'}`,
    `• Medical / Developmental History: ${fields.medicalCondition || 'None reported'}`,
    `• How Heard About Us: ${fields.referralSource || 'N/A'}`,
    `• Attached Documents: ${docNames}`,
  ].join('\n');

  const rows = [
    ['Reference ID', referenceCode],
    ['Submitted At', submittedAt],
    ["Child's Full Name", fields.childName],
    ['Date of Birth', fields.dob],
    ["Child's Age", fields.childAge],
    ['Gender', fields.gender],
    ['Blood Group', fields.bloodGroup],
    ['Admission Year', fields.admissionYear],
    ['Required Program / Grade', fields.grade],
    ['Special Needs / Support Required', fields.specialNeeds || 'N/A'],
    ["Father's Name", fields.fatherName],
    ["Father's Occupation", fields.fatherOccupation],
    ["Mother's Name", fields.motherName],
    ['Parent / Guardian Name', fields.parentName],
    ['Contact Number', fields.phone],
    ['WhatsApp Number', fields.whatsappNumber],
    ['Emergency Contact No', fields.emergencyContact],
    ['Email Address', fields.email],
    ['Home Address', fields.address],
    ['Previous School', fields.previousSchool || 'N/A'],
    ['Medical / Developmental History', fields.medicalCondition || 'None reported'],
    ['How did you hear about us?', fields.referralSource || 'N/A'],
    ['Uploaded Documents', docNames],
  ]
    .map(
      ([label, val]) => `
        <tr>
          <td style="padding:10px 14px;border-bottom:1px solid #e6ecf5;font-weight:700;color:#14284b;width:40%;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e6ecf5;color:#273b5e;vertical-align:top;">${escapeHtml(val)}</td>
        </tr>`
    )
    .join('');

  const htmlBody = `
    <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #dce5f2;border-radius:14px;overflow:hidden;">
      <div style="background:#14284b;color:#ffffff;padding:22px 24px;">
        <p style="margin:0;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#ffc845;font-weight:700;">Shining Stars Pre School &amp; Academy • SSP Speech &amp; Hope</p>
        <h1 style="margin:6px 0 0;font-size:20px;">New Online Admission Application (${escapeHtml(referenceCode)})</h1>
      </div>
      <div style="padding:20px 24px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;line-height:1.5;">
          ${rows}
        </table>
      </div>
      <div style="background:#f6f9fd;padding:14px 24px;font-size:12px;color:#5a6b84;">
        Delivered automatically from Admissions Portal • WhatsApp: +92 347 9912072 • Email: sspspeechandhope@gmail.com
      </div>
    </div>
  `.trim();

  return { plainText, htmlBody, docNames };
}

function getSupabaseHeaders() {
  const url = process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const apiKey = serviceKey || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;
  return {
    url,
    hasServiceRole: Boolean(serviceKey),
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
  };
}

async function checkRecentDuplicate(fingerprint) {
  const { url, hasServiceRole, headers } = getSupabaseHeaders();
  if (!hasServiceRole || !fingerprint) return false;

  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const queryUrl =
    `${url}/rest/v1/admissions_applications` +
    `?select=id,reference_code,created_at` +
    `&submission_fingerprint=eq.${encodeURIComponent(fingerprint)}` +
    `&created_at=gte.${encodeURIComponent(fiveMinAgo)}` +
    `&limit=1`;

  try {
    const res = await fetch(queryUrl, { headers });
    if (!res.ok) return false;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch (err) {
    console.error('[submit-admission] Duplicate check skipped:', err);
    return false;
  }
}

function getEmailConfigStatus() {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').replace(/\s+/g, '').trim();
  const smtpHost = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpSecure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE !== 'false' : smtpPort === 465;
  const emailTo = (process.env.EMAIL_TO || process.env.SCHOOL_ADMIN_EMAIL || 'sspspeechandhope@gmail.com').trim();
  const emailFrom = (
    process.env.EMAIL_FROM ||
    process.env.SMTP_FROM ||
    process.env.RESEND_FROM_EMAIL ||
    (smtpUser ? `Shining Stars Admissions <${smtpUser}>` : 'onboarding@resend.dev')
  ).trim();
  const resendKey = (process.env.RESEND_API_KEY || '').trim();

  const missingSmtp = [];
  if (!smtpHost) missingSmtp.push('SMTP_HOST');
  if (!Number.isFinite(smtpPort) || smtpPort <= 0) missingSmtp.push('SMTP_PORT');
  if (!smtpUser) missingSmtp.push('SMTP_USER');
  if (!smtpPass) missingSmtp.push('SMTP_PASS');

  return {
    smtpConfigured: Boolean(smtpUser && smtpPass && smtpHost && Number.isFinite(smtpPort) && smtpPort > 0),
    resendConfigured: Boolean(resendKey),
    missingSmtp,
    envPresence: {
      SMTP_HOST: Boolean((process.env.SMTP_HOST || '').trim()),
      SMTP_PORT: Boolean((process.env.SMTP_PORT || '').trim()),
      SMTP_USER: Boolean(smtpUser),
      SMTP_PASS: Boolean(smtpPass),
      EMAIL_FROM: Boolean((process.env.EMAIL_FROM || '').trim()),
      EMAIL_TO: Boolean((process.env.EMAIL_TO || '').trim()),
    },
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    emailFrom,
    emailTo,
    resendKey,
  };
}

async function createSmtpTransporter(cfg) {
  const { default: nodemailer } = await import('nodemailer');
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    ...(cfg.smtpPort === 587 ? { requireTLS: true } : {}),
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPass,
    },
  });
}

async function sendViaSmtp(cfg, { fields, files, subject, plainText, htmlBody }) {
  const transporter = await createSmtpTransporter(cfg);

  await transporter.verify();

  const info = await transporter.sendMail({
    from: cfg.emailFrom,
    to: cfg.emailTo,
    replyTo: fields.email,
    subject,
    text: plainText,
    html: htmlBody,
    attachments: files.map((file) => ({
      filename: file.name,
      content: file.buffer,
      contentType: file.type,
    })),
  });

  if (!Array.isArray(info.accepted) || info.accepted.length === 0) {
    throw new Error('SMTP server rejected the recipient address.');
  }

  console.info('[submit-admission] SMTP email delivered', {
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    to: cfg.emailTo,
    accepted: info.accepted,
    messageId: info.messageId,
    attachmentsSent: files.length,
  });

  return {
    status: 'delivered',
    provider: 'smtp',
    messageId: info.messageId || null,
    accepted: info.accepted,
    attachmentsSent: files.length,
  };
}

async function sendViaResend(cfg, { fields, files, subject, plainText, htmlBody }) {
  const attachments = files.map((file) => ({
    filename: file.name,
    content: file.buffer.toString('base64'),
  }));

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.resendKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: cfg.emailFrom,
      to: [cfg.emailTo],
      reply_to: fields.email,
      subject,
      text: plainText,
      html: htmlBody,
      ...(attachments.length ? { attachments } : {}),
    }),
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`Resend API error (${res.status}): ${details}`);
  }

  const data = await res.json();
  console.info('[submit-admission] Resend email delivered', {
    to: cfg.emailTo,
    messageId: data?.id || null,
    attachmentsSent: attachments.length,
  });

  return {
    status: 'delivered',
    provider: 'resend',
    messageId: data?.id || null,
    attachmentsSent: attachments.length,
  };
}

async function sendAdminEmail({ fields, files, referenceCode, plainText, htmlBody }) {
  const cfg = getEmailConfigStatus();
  const subject = `New Admission [${referenceCode}] - ${fields.childName} - ${fields.grade} - ${fields.admissionYear}`;

  console.info('[submit-admission] Attempting automatic email delivery', {
    referenceCode,
    emailTo: cfg.emailTo,
    smtpConfigured: cfg.smtpConfigured,
    resendConfigured: cfg.resendConfigured,
    attachmentsCount: files.length,
  });

  if (cfg.smtpConfigured) {
    try {
      return await sendViaSmtp(cfg, { fields, files, subject, plainText, htmlBody });
    } catch (smtpErr) {
      console.error('[submit-admission] SMTP delivery failed', {
        referenceCode,
        host: cfg.smtpHost,
        port: cfg.smtpPort,
        code: smtpErr?.code || null,
        responseCode: smtpErr?.responseCode || null,
        message: smtpErr?.message || String(smtpErr),
      });

      if (cfg.resendConfigured) {
        console.info('[submit-admission] Falling back to Resend after SMTP error', { referenceCode });
        return await sendViaResend(cfg, { fields, files, subject, plainText, htmlBody });
      }
      throw smtpErr;
    }
  }

  if (cfg.resendConfigured) {
    return await sendViaResend(cfg, { fields, files, subject, plainText, htmlBody });
  }

  console.error('[submit-admission] Email delivery not configured', {
    referenceCode,
    missingSmtpVars: cfg.missingSmtp,
    resendConfigured: false,
  });

  return {
    status: 'not_configured',
    missingVars: cfg.missingSmtp,
    error: `Automated email delivery is not yet configured on the server (missing: ${cfg.missingSmtp.join(', ')}).`,
  };
}

async function uploadWhatsAppMedia({ endpointBase, token, file }) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', file.type);
  const blob = new Blob([file.buffer], { type: file.type });
  form.append('file', blob, file.name);

  const res = await fetch(`${endpointBase}/media`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`WhatsApp media upload error (${res.status}): ${details}`);
  }

  const data = await res.json();
  if (!data?.id) {
    throw new Error('WhatsApp media upload did not return a media ID.');
  }
  return data.id;
}

async function sendWhatsAppMessage({ endpointBase, token, payload }) {
  const res = await fetch(`${endpointBase}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`WhatsApp Cloud API error (${res.status}): ${details}`);
  }
  return res.json();
}

async function sendSchoolWhatsApp({ fields, files, referenceCode, plainText }) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const toNumber = (process.env.SCHOOL_WHATSAPP_TO || '923479912072').replace(/\D/g, '');
  const apiVersion = process.env.WHATSAPP_API_VERSION || 'v21.0';
  const templateName = (process.env.WHATSAPP_TEMPLATE_NAME || '').trim();

  if (!token || !phoneNumberId || !toNumber) {
    return {
      status: 'not_configured',
      message: 'WhatsApp Business Cloud API credentials are not configured on the server.',
      attachmentsDelivered: 0,
      attachmentsTotal: files.length,
    };
  }

  const endpointBase = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}`;

  if (templateName) {
    await sendWhatsAppMessage({
      endpointBase,
      token,
      payload: {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toNumber,
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'en' },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: referenceCode },
                { type: 'text', text: fields.childName },
                { type: 'text', text: fields.grade },
                { type: 'text', text: fields.phone },
              ],
            },
          ],
        },
      },
    });
  }

  const textRes = await sendWhatsAppMessage({
    endpointBase,
    token,
    payload: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toNumber,
      type: 'text',
      text: {
        preview_url: false,
        body: plainText,
      },
    },
  });

  let attachmentsDelivered = 0;
  const attachmentErrors = [];

  for (const file of files) {
    try {
      const mediaId = await uploadWhatsAppMedia({ endpointBase, token, file });
      const isImage = /^image\/(jpeg|jpg|png|webp)$/i.test(file.type);
      const caption = `Admission Doc (${referenceCode}) - ${fields.childName}: ${file.name}`;

      await sendWhatsAppMessage({
        endpointBase,
        token,
        payload: isImage
          ? {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: toNumber,
              type: 'image',
              image: { id: mediaId, caption },
            }
          : {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: toNumber,
              type: 'document',
              document: { id: mediaId, filename: file.name, caption },
            },
      });
      attachmentsDelivered += 1;
    } catch (err) {
      console.error(`[submit-admission] WhatsApp attachment error (${file.name}):`, err);
      attachmentErrors.push(file.name);
    }
  }

  const allAttachmentsOk = attachmentsDelivered === files.length;
  return {
    status: allAttachmentsOk ? 'delivered' : 'partial',
    messageId: textRes?.messages?.[0]?.id || null,
    attachmentsDelivered,
    attachmentsTotal: files.length,
    message: allAttachmentsOk
      ? 'Complete application and attachments delivered to +92 347 9912072.'
      : `Application summary delivered to +92 347 9912072, but ${attachmentErrors.length} attachment(s) failed to upload.`,
  };
}

async function saveApplicationToSupabase({
  referenceCode,
  fields,
  docNames,
  fingerprint,
  emailStatusLabel,
  whatsappStatusLabel,
}) {
  const { url, headers } = getSupabaseHeaders();
  const endpoint = `${url}/rest/v1/admissions_applications`;

  const fullRow = {
    reference_code: referenceCode,
    child_name: fields.childName,
    date_of_birth: fields.dob,
    child_age: fields.childAge,
    gender: fields.gender,
    blood_group: fields.bloodGroup,
    admission_year: fields.admissionYear,
    program: fields.grade,
    special_needs: fields.specialNeeds || '',
    father_name: fields.fatherName,
    father_occupation: fields.fatherOccupation,
    mother_name: fields.motherName,
    parent_name: fields.parentName,
    phone: fields.phone,
    whatsapp_number: fields.whatsappNumber,
    emergency_contact: fields.emergencyContact,
    email: fields.email,
    home_address: fields.address,
    previous_school: fields.previousSchool || '',
    medical_condition: fields.medicalCondition || '',
    referral_source: fields.referralSource || '',
    uploaded_documents: docNames,
    email_delivery_status: emailStatusLabel,
    whatsapp_delivery_status: whatsappStatusLabel,
    submission_fingerprint: fingerprint,
    status: 'submitted',
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      ...headers,
      Prefer: 'return=minimal',
    },
    body: JSON.stringify([fullRow]),
  });

  if (res.ok) {
    return { savedToDb: true };
  }

  const errText = await res.text();
  if (errText.includes('23505')) {
    return { savedToDb: false, duplicate: true, error: 'Duplicate reference code.' };
  }

  const lower = errText.toLowerCase();
  if (lower.includes('pgrst204') || lower.includes('42703') || lower.includes('column')) {
    console.warn('[submit-admission] Falling back to legacy Supabase columns:', errText);
    const legacyRow = {
      reference_code: referenceCode,
      parent_name: fields.parentName,
      phone: fields.phone,
      email: fields.email,
      child_name: fields.childName,
      date_of_birth: fields.dob,
      program: fields.grade,
      previous_school: [
        fields.previousSchool ? `Prev: ${fields.previousSchool}` : '',
        `Age: ${fields.childAge}`,
        `WhatsApp: ${fields.whatsappNumber}`,
        `Gender: ${fields.gender}`,
        `Blood: ${fields.bloodGroup}`,
        `Year: ${fields.admissionYear}`,
        `Father: ${fields.fatherName} (${fields.fatherOccupation})`,
        `Mother: ${fields.motherName}`,
        `Emergency: ${fields.emergencyContact}`,
        `Address: ${fields.address}`,
        fields.specialNeeds ? `Special Needs: ${fields.specialNeeds}` : '',
        fields.medicalCondition ? `Medical: ${fields.medicalCondition}` : '',
        `Docs: ${docNames}`,
      ]
        .filter(Boolean)
        .join(' | '),
      status: 'submitted',
    };

    const legacyRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...headers,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify([legacyRow]),
    });

    if (legacyRes.ok) {
      return { savedToDb: true, usedLegacyFallback: true };
    }
    const legacyErr = await legacyRes.text();
    throw new Error(`Supabase legacy insert failed (${legacyRes.status}): ${legacyErr}`);
  }

  throw new Error(`Supabase insert failed (${res.status}): ${errText}`);
}

export async function GET(request) {
  const emailCfg = getEmailConfigStatus();
  const waConfigured = Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
  const supabaseServiceConfigured = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const url = new URL(request.url);
  const shouldVerifySmtp = url.searchParams.get('verify') === 'smtp';

  let smtpVerify = null;
  if (shouldVerifySmtp) {
    if (!emailCfg.smtpConfigured) {
      smtpVerify = {
        connected: false,
        error: `Missing required SMTP variables: ${emailCfg.missingSmtp.join(', ')}`,
      };
    } else {
      try {
        const transporter = await createSmtpTransporter(emailCfg);
        await transporter.verify();
        console.info('[submit-admission] Live SMTP verify succeeded', {
          host: emailCfg.smtpHost,
          port: emailCfg.smtpPort,
          emailTo: emailCfg.emailTo,
        });
        smtpVerify = { connected: true };
      } catch (err) {
        console.error('[submit-admission] Live SMTP verify failed', {
          host: emailCfg.smtpHost,
          port: emailCfg.smtpPort,
          code: err?.code || null,
          responseCode: err?.responseCode || null,
          message: err?.message || String(err),
        });
        smtpVerify = {
          connected: false,
          code: err?.code || null,
          responseCode: err?.responseCode || null,
          error: err?.message || 'SMTP connection/authentication failed.',
        };
      }
    }
  }

  return Response.json(
    {
      ok: true,
      service: 'submit-admission',
      emailConfigured: emailCfg.smtpConfigured || emailCfg.resendConfigured,
      emailProvider: emailCfg.smtpConfigured ? 'smtp' : emailCfg.resendConfigured ? 'resend' : 'none',
      envPresence: emailCfg.envPresence,
      missingEmailVars: emailCfg.smtpConfigured || emailCfg.resendConfigured ? [] : emailCfg.missingSmtp,
      smtpHost: emailCfg.smtpHost,
      smtpPort: emailCfg.smtpPort,
      emailFrom: emailCfg.emailFrom,
      emailTo: emailCfg.emailTo,
      ...(smtpVerify ? { smtpVerify } : {}),
      whatsappConfigured: waConfigured,
      supabaseServiceConfigured,
    },
    { status: 200 }
  );
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: { Allow: 'GET, POST, OPTIONS' },
  });
}

export async function POST(request) {
  let raw;
  let files;
  try {
    ({ raw, files } = await parseIncomingRequest(request));
  } catch {
    return Response.json(
      { ok: false, error: 'Unable to parse form submission payload.' },
      { status: 400 }
    );
  }

  const { fields, fieldErrors, isValid } = validateSubmission(raw, files);
  if (!isValid) {
    return Response.json(
      {
        ok: false,
        error: 'Please complete all required fields accurately before submitting.',
        fieldErrors,
      },
      { status: 400 }
    );
  }

  const fingerprint = computeFingerprint(fields);
  const isDuplicate = await checkRecentDuplicate(fingerprint);
  if (isDuplicate) {
    return Response.json(
      {
        ok: false,
        duplicate: true,
        error: 'This admission application was already submitted recently. Please check your confirmation or contact our admissions office at +92 347 9912072.',
      },
      { status: 409 }
    );
  }

  const referenceCode = `SS-${Math.floor(100000 + Math.random() * 900000)}`;
  const submittedAt = new Date().toLocaleString('en-PK', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Karachi',
  });

  const { plainText, htmlBody, docNames } = buildAdmissionMessages(
    fields,
    files,
    referenceCode,
    submittedAt
  );

  const [emailSettled, whatsappSettled] = await Promise.allSettled([
    sendAdminEmail({ fields, files, referenceCode, plainText, htmlBody }),
    sendSchoolWhatsApp({ fields, files, referenceCode, plainText }),
  ]);

  const emailDelivery =
    emailSettled.status === 'fulfilled'
      ? emailSettled.value
      : {
          status: 'failed',
          error: emailSettled.reason?.message || 'Automatic email delivery failed.',
        };

  const whatsappDelivery =
    whatsappSettled.status === 'fulfilled'
      ? whatsappSettled.value
      : {
          status: 'failed',
          message: whatsappSettled.reason?.message || 'Automatic WhatsApp delivery failed.',
          attachmentsDelivered: 0,
          attachmentsTotal: files.length,
        };

  if (emailSettled.status === 'rejected') {
    console.error('[submit-admission] Email delivery error:', emailSettled.reason);
  }
  if (whatsappSettled.status === 'rejected') {
    console.error('[submit-admission] WhatsApp delivery error:', whatsappSettled.reason);
  }

  let dbResult = { savedToDb: false, error: null };
  try {
    dbResult = await saveApplicationToSupabase({
      referenceCode,
      fields,
      docNames,
      fingerprint,
      emailStatusLabel: emailDelivery.status,
      whatsappStatusLabel: whatsappDelivery.status,
    });
  } catch (dbErr) {
    console.error('[submit-admission] Supabase persistence error:', dbErr);
    dbResult = { savedToDb: false, error: dbErr.message };
  }

  if (dbResult.duplicate) {
    return Response.json(
      {
        ok: false,
        duplicate: true,
        error: 'Duplicate submission detected. Please wait and check before retrying.',
      },
      { status: 409 }
    );
  }

  const emailConfirmed = emailDelivery.status === 'delivered';
  const savedToDb = Boolean(dbResult.savedToDb);

  if (emailConfirmed) {
    return Response.json(
      {
        ok: true,
        referenceCode,
        savedToDb,
        ...(savedToDb ? {} : { dbWarning: dbResult.error || 'Admin database table not yet initialized.' }),
        emailDelivery,
        whatsappDelivery,
        attachmentsCount: files.length,
        message: savedToDb
          ? 'Application Submitted Successfully! Saved to Admin Dashboard and delivered automatically via Email.'
          : 'Application Submitted Successfully! Delivered automatically to school Email (sspspeechandhope@gmail.com).',
      },
      { status: 200 }
    );
  }

  const problems = [];
  if (!savedToDb) {
    problems.push(`Database storage error: ${dbResult.error || 'could not save record'}`);
  }
  if (!emailConfirmed) {
    problems.push(emailDelivery.error || 'Email delivery could not be confirmed.');
  }

  console.error('[submit-admission] Submission incomplete:', {
    referenceCode,
    savedToDb,
    emailDelivery,
    whatsappDelivery,
    dbError: dbResult.error,
  });

  const isConfigIssue = emailDelivery.status === 'not_configured';
  return Response.json(
    {
      ok: false,
      referenceCode,
      savedToDb,
      emailDelivery,
      whatsappDelivery,
      error: isConfigIssue
        ? 'Automated email delivery is not yet configured on the server. Add SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM, and EMAIL_TO in Vercel Environment Variables and redeploy.'
        : `We could not complete automated submission (${problems.join('; ')}). Please try again or call +92 347 9912072.`,
    },
    { status: isConfigIssue ? 503 : 502 }
  );
}
