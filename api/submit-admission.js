/**
 * Vercel Serverless Function: POST /api/submit-admission
 * Runs on Node.js Fluid Compute (zero external npm packages required).
 *
 * Non-blocking automated Email (Resend) + WhatsApp (Meta Cloud API) helper:
 *   - If environment variables are missing, logs a message cleanly and returns HTTP 200
 *     so parent admission submissions are never blocked.
 *   - School Admin Email default: sspspeechandhope@gmail.com
 *   - School WhatsApp default: 923479912072 (+92 347 9912072)
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const REQUIRED_FIELDS = [
  { key: 'childName', label: "Child's Full Name" },
  { key: 'dob', label: 'Date of Birth' },
  { key: 'gender', label: 'Gender' },
  { key: 'bloodGroup', label: 'Blood Group' },
  { key: 'admissionYear', label: 'Admission Year' },
  { key: 'grade', label: 'Grade Applying For' },
  { key: 'fatherName', label: "Father's Name" },
  { key: 'fatherOccupation', label: "Father's Occupation" },
  { key: 'motherName', label: "Mother's Name" },
  { key: 'parentName', label: 'Parent / Guardian Name' },
  { key: 'phone', label: 'Phone Number' },
  { key: 'emergencyContact', label: 'Emergency Contact No' },
  { key: 'email', label: 'Email Address' },
  { key: 'address', label: 'Home Address' },
];

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function strVal(body, key, fallback = '') {
  return body && typeof body[key] === 'string' ? body[key].trim() : fallback;
}

function normalizeAndValidate(body) {
  const fields = {
    childName: strVal(body, 'childName'),
    dob: strVal(body, 'dob'),
    gender: strVal(body, 'gender'),
    bloodGroup: strVal(body, 'bloodGroup'),
    admissionYear: strVal(body, 'admissionYear', '2026'),
    grade: strVal(body, 'grade'),
    specialNeeds: strVal(body, 'specialNeeds'),
    fatherName: strVal(body, 'fatherName'),
    fatherOccupation: strVal(body, 'fatherOccupation'),
    motherName: strVal(body, 'motherName'),
    parentName: strVal(body, 'parentName'),
    phone: strVal(body, 'phone'),
    emergencyContact: strVal(body, 'emergencyContact'),
    email: strVal(body, 'email'),
    address: strVal(body, 'address'),
    previousSchool: strVal(body, 'previousSchool'),
    medicalCondition: strVal(body, 'medicalCondition'),
    referralSource: strVal(body, 'referralSource'),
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

  return { fields, fieldErrors, isValid: Object.keys(fieldErrors).length === 0 };
}

function buildAdmissionMessages(fields, referenceCode, submittedAt) {
  const plainText = [
    `NEW ADMISSION APPLICATION (${referenceCode})`,
    `Shining Stars Pre School & Academy — SSP Speech & Hope`,
    `Submitted: ${submittedAt}`,
    ``,
    `Child Name: ${fields.childName}`,
    `DOB: ${fields.dob}`,
    `Gender: ${fields.gender}`,
    `Blood Group: ${fields.bloodGroup}`,
    `Admission Year: ${fields.admissionYear}`,
    `Grade Applying For: ${fields.grade}`,
    `Special Needs: ${fields.specialNeeds || 'N/A'}`,
    ``,
    `Father Name: ${fields.fatherName}`,
    `Father Occupation: ${fields.fatherOccupation}`,
    `Mother Name: ${fields.motherName}`,
    `Parent / Guardian Name: ${fields.parentName}`,
    `Phone: ${fields.phone}`,
    `Emergency Contact: ${fields.emergencyContact}`,
    `Email: ${fields.email}`,
    `Home Address: ${fields.address}`,
    ``,
    `Previous School: ${fields.previousSchool || 'N/A'}`,
    `Medical Condition / Allergy: ${fields.medicalCondition || 'N/A'}`,
    `How did you hear about us?: ${fields.referralSource || 'N/A'}`,
  ].join('\n');

  const rows = [
    ['Reference ID', referenceCode],
    ['Submitted At', submittedAt],
    ["Child's Full Name", fields.childName],
    ['Date of Birth', fields.dob],
    ['Gender', fields.gender],
    ['Blood Group', fields.bloodGroup],
    ['Admission Year', fields.admissionYear],
    ['Grade Applying For', fields.grade],
    ['Special Needs / Support Required', fields.specialNeeds || 'N/A'],
    ["Father's Name", fields.fatherName],
    ["Father's Occupation", fields.fatherOccupation],
    ["Mother's Name", fields.motherName],
    ['Parent / Guardian Name', fields.parentName],
    ['Phone Number', fields.phone],
    ['Emergency Contact No', fields.emergencyContact],
    ['Email Address', fields.email],
    ['Home Address', fields.address],
    ['Previous School', fields.previousSchool || 'N/A'],
    ['Medical Condition / Allergy', fields.medicalCondition || 'N/A'],
    ['How did you hear about us?', fields.referralSource || 'N/A'],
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
    <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:660px;margin:0 auto;background:#ffffff;border:1px solid #dce5f2;border-radius:14px;overflow:hidden;">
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
        Sent from Admissions Portal • WhatsApp: +92 347 9912072 • Email: sspspeechandhope@gmail.com
      </div>
    </div>
  `.trim();

  return { plainText, htmlBody };
}

async function sendAdminEmail({ fields, plainText, htmlBody }) {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
  const toEmail = process.env.SCHOOL_ADMIN_EMAIL || 'sspspeechandhope@gmail.com';

  if (!apiKey) {
    console.log('[submit-admission] RESEND_API_KEY not configured — skipping automated email.');
    return { skipped: true };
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
      subject: `New Admission - ${fields.childName} - ${fields.grade} - ${fields.admissionYear}`,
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

async function sendSchoolWhatsApp({ plainText }) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const toNumber = (process.env.SCHOOL_WHATSAPP_TO || '923479912072').replace(/\D/g, '');
  const apiVersion = process.env.WHATSAPP_API_VERSION || 'v21.0';

  if (!token || !phoneNumberId || !toNumber) {
    console.log('[submit-admission] WhatsApp Cloud API env vars not configured — skipping automated WhatsApp.');
    return { skipped: true };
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
    headers: { Allow: 'POST, OPTIONS' },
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
      { ok: false, error: 'Please fill in all required fields accurately.', fieldErrors },
      { status: 400 }
    );
  }

  const referenceCode = strVal(body, 'referenceCode') || `SS-${Math.floor(100000 + Math.random() * 900000)}`;
  const submittedAt = new Date().toLocaleString('en-PK', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Karachi',
  });

  const { plainText, htmlBody } = buildAdmissionMessages(fields, referenceCode, submittedAt);

  const [emailResult, whatsappResult] = await Promise.allSettled([
    sendAdminEmail({ fields, plainText, htmlBody }),
    sendSchoolWhatsApp({ plainText }),
  ]);

  const emailSent = emailResult.status === 'fulfilled' && !emailResult.value?.skipped;
  const whatsappSent = whatsappResult.status === 'fulfilled' && !whatsappResult.value?.skipped;

  if (emailResult.status === 'rejected') {
    console.error('[submit-admission] Email delivery error (non-blocking):', emailResult.reason);
  }
  if (whatsappResult.status === 'rejected') {
    console.error('[submit-admission] WhatsApp delivery error (non-blocking):', whatsappResult.reason);
  }

  return Response.json(
    {
      ok: true,
      referenceCode,
      message: 'Application Submitted Successfully! Our admissions team will contact you shortly.',
      emailSent,
      whatsappSent,
    },
    { status: 200 }
  );
}
