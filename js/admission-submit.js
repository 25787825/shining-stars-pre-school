/* ==========================================================================
   Shining Stars Pre School & Academy — Automated Admission Form Client Logic
   Features:
   - Auto-calculates Child Age from Date of Birth
   - Montessori note & Special Child Support conditional textarea
   - Supporting Documents picker validation (max 3 files, 1.5 MB each, 3 MB total)
   - Client-side field & Pakistani phone/WhatsApp validation + distinct Emergency Contact
   - Client duplicate submission lock (in-flight lock + 5-min sessionStorage fingerprint)
   - Secure FormData POST to /api/submit-admission (zero secrets in frontend)
   - Renders confirmed Admin save, Email delivery, and WhatsApp delivery status badges
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('school-admission-form');
  if (!form) return;

  const dobInput = document.getElementById('adm-dob');
  const ageInput = document.getElementById('adm-age');
  const gradeSelect = document.getElementById('adm-grade');
  const montessoriNote = document.getElementById('montessori-note');
  const specialNeedsWrap = document.getElementById('special-needs-wrap');
  const specialNeedsInput = document.getElementById('adm-special-needs');

  const phoneInput = document.getElementById('adm-phone');
  const whatsappInput = document.getElementById('adm-whatsapp');
  const waSameCheckbox = document.getElementById('adm-wa-same');
  const emergencyInput = document.getElementById('adm-emergency-contact');
  const emergencyErrorEl = document.getElementById('adm-emergency-error');

  const docsInput = document.getElementById('adm-documents');
  const docListEl = document.getElementById('adm-doc-list');
  const docClearBtn = document.getElementById('adm-doc-clear-btn');
  const docErrorEl = document.getElementById('adm-doc-error');

  const submitBtn = document.getElementById('adm-submit-btn');
  const submitLabel = submitBtn ? submitBtn.querySelector('.btn-label') : null;
  const errorAlert = document.getElementById('admission-error-alert');
  const successBox = document.getElementById('admission-success-box');
  const successSummary = document.getElementById('admission-success-summary');
  const deliveryStatusEl = document.getElementById('admission-delivery-status');
  const resetBtn = document.getElementById('admission-reset-btn');
  const defaultBtnText = submitLabel ? submitLabel.textContent : 'Submit Application';

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const MAX_FILES = 3;
  const MAX_SINGLE_BYTES = 1.5 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 3 * 1024 * 1024;
  const ALLOWED_EXTENSIONS = /\.(pdf|jpe?g|png|webp|docx?)$/i;
  const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;
  const RECENT_SUBMITS_KEY = 'shining_stars_recent_submissions_v1';
  const DEFAULT_EMERGENCY_ERROR = 'Please enter an emergency contact number different from Contact Number.';

  let isSubmitting = false;

  function canonicalPakPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.startsWith('923') && digits.length === 12) return '0' + digits.slice(2);
    if (digits.startsWith('00923') && digits.length === 14) return '0' + digits.slice(4);
    return digits;
  }

  function isValidPakMobile(raw) {
    return /^03\d{9}$/.test(canonicalPakPhone(raw));
  }

  function calculateAgeFromDob(dobValue) {
    if (!dobValue) return '';
    const birth = new Date(dobValue + 'T00:00:00');
    const now = new Date();
    if (Number.isNaN(birth.getTime()) || birth > now) return '';

    let years = now.getFullYear() - birth.getFullYear();
    let months = now.getMonth() - birth.getMonth();
    if (now.getDate() < birth.getDate()) {
      months -= 1;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }

    if (years <= 0) {
      return `${Math.max(months, 1)} month${months === 1 ? '' : 's'}`;
    }
    if (months === 0) {
      return `${years} year${years === 1 ? '' : 's'}`;
    }
    return `${years} year${years === 1 ? '' : 's'} ${months} month${months === 1 ? '' : 's'}`;
  }

  function showErrorAlert(message) {
    if (!errorAlert) return;
    errorAlert.textContent = message;
    errorAlert.classList.add('visible');
    errorAlert.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function hideErrorAlert() {
    if (!errorAlert) return;
    errorAlert.classList.remove('visible');
    errorAlert.textContent = '';
  }

  function setLoading(loading) {
    if (!submitBtn) return;
    submitBtn.disabled = loading;
    submitBtn.classList.toggle('is-loading', loading);
    if (submitLabel) {
      submitLabel.textContent = loading ? 'Submitting & Delivering Automatically...' : defaultBtnText;
    }
  }

  function syncProgramConditionals() {
    if (!gradeSelect) return;
    const selected = gradeSelect.value;
    const isMontessori = selected === 'Montessori (Ages 3-6)';
    const isSpecial = selected === 'Special Child Support Program';

    if (montessoriNote) {
      montessoriNote.classList.toggle('visible', isMontessori);
    }

    if (specialNeedsWrap && specialNeedsInput) {
      specialNeedsWrap.classList.toggle('visible', isSpecial);
      specialNeedsInput.required = isSpecial;
      if (!isSpecial) {
        specialNeedsWrap.classList.remove('invalid');
      }
    }
  }

  function validateDocuments() {
    if (!docsInput) return true;
    const wrap = docsInput.closest('.form-field');
    const files = Array.from(docsInput.files || []);
    let errorMsg = '';

    if (files.length > MAX_FILES) {
      errorMsg = `You may attach up to ${MAX_FILES} files (${files.length} selected).`;
    } else {
      let totalBytes = 0;
      for (const file of files) {
        totalBytes += file.size;
        if (!ALLOWED_EXTENSIONS.test(file.name)) {
          errorMsg = `Unsupported file "${file.name}". Please upload PDF, JPG, PNG, WEBP, DOC, or DOCX.`;
          break;
        }
        if (file.size > MAX_SINGLE_BYTES) {
          errorMsg = `"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(2)} MB (max 1.5 MB per file).`;
          break;
        }
      }
      if (!errorMsg && totalBytes > MAX_TOTAL_BYTES) {
        errorMsg = 'Total size of attached files must not exceed 3 MB.';
      }
    }

    if (docListEl) {
      docListEl.innerHTML = '';
      if (!errorMsg && files.length) {
        files.forEach((file) => {
          const li = document.createElement('li');
          const nameSpan = document.createElement('span');
          nameSpan.textContent = file.name;
          const sizeSpan = document.createElement('small');
          sizeSpan.style.color = 'var(--muted)';
          sizeSpan.textContent = `${(file.size / 1024).toFixed(1)} KB`;
          li.appendChild(nameSpan);
          li.appendChild(sizeSpan);
          docListEl.appendChild(li);
        });
      }
    }

    if (docClearBtn) {
      docClearBtn.style.display = files.length ? 'inline-flex' : 'none';
    }

    if (docErrorEl && errorMsg) {
      docErrorEl.textContent = errorMsg;
    }
    if (wrap) {
      wrap.classList.toggle('invalid', Boolean(errorMsg));
    }
    return !errorMsg;
  }

  function validateField(input) {
    if (!input) return true;
    if (input === docsInput) return validateDocuments();

    const wrap = input.closest('.form-field');
    const value = input.value.trim();

    if (!input.required) {
      if (wrap) wrap.classList.remove('invalid');
      return true;
    }

    let isValid = Boolean(value);

    if (isValid && input.type === 'email') {
      isValid = EMAIL_REGEX.test(value);
    }

    if ((input === phoneInput || input === whatsappInput) && isValid) {
      isValid = isValidPakMobile(value);
    }

    if (input === emergencyInput) {
      if (emergencyErrorEl) emergencyErrorEl.textContent = DEFAULT_EMERGENCY_ERROR;
      const emergencyDigits = canonicalPakPhone(value);
      const primaryDigits = canonicalPakPhone(phoneInput ? phoneInput.value : '');
      if (isValid && emergencyDigits.length < 10) {
        isValid = false;
      } else if (isValid && primaryDigits && emergencyDigits === primaryDigits) {
        isValid = false;
        if (emergencyErrorEl) {
          emergencyErrorEl.textContent = 'Emergency contact number must be different from Contact Number.';
        }
      }
    }

    if (wrap) {
      wrap.classList.toggle('invalid', !isValid);
    }
    return isValid;
  }

  if (dobInput && ageInput) {
    dobInput.addEventListener('change', () => {
      const computed = calculateAgeFromDob(dobInput.value);
      if (computed) {
        ageInput.value = computed;
        validateField(ageInput);
      }
    });
  }

  if (waSameCheckbox && phoneInput && whatsappInput) {
    waSameCheckbox.addEventListener('change', () => {
      if (waSameCheckbox.checked) {
        whatsappInput.value = phoneInput.value.trim();
        validateField(whatsappInput);
      }
    });
    phoneInput.addEventListener('input', () => {
      if (waSameCheckbox.checked) {
        whatsappInput.value = phoneInput.value.trim();
        validateField(whatsappInput);
      }
    });
  }

  if (docsInput) {
    docsInput.addEventListener('change', () => {
      validateDocuments();
      hideErrorAlert();
    });
  }

  if (docClearBtn && docsInput) {
    docClearBtn.addEventListener('click', () => {
      docsInput.value = '';
      validateDocuments();
    });
  }

  if (gradeSelect) {
    gradeSelect.addEventListener('change', () => {
      syncProgramConditionals();
      hideErrorAlert();
    });
    syncProgramConditionals();
  }

  const allInputs = Array.from(form.querySelectorAll('input:not([type="file"]):not([type="checkbox"]), select, textarea'));
  allInputs.forEach((input) => {
    const evt = input.tagName === 'SELECT' || input.type === 'date' ? 'change' : 'input';
    input.addEventListener(evt, () => {
      const wrap = input.closest('.form-field');
      if (wrap && wrap.classList.contains('invalid')) {
        validateField(input);
      }
      if (input === phoneInput && emergencyInput) {
        const emWrap = emergencyInput.closest('.form-field');
        if (emWrap && emWrap.classList.contains('invalid')) {
          validateField(emergencyInput);
        }
      }
      hideErrorAlert();
    });
  });

  function computeClientFingerprint(formData) {
    const norm = (val) => String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return [
      norm(formData.get('childName')),
      norm(formData.get('dob')),
      canonicalPakPhone(formData.get('phone')),
      norm(formData.get('grade')),
    ].join('|');
  }

  function isDuplicateInSession(fingerprint) {
    try {
      const now = Date.now();
      const raw = JSON.parse(sessionStorage.getItem(RECENT_SUBMITS_KEY) || '[]');
      const active = raw.filter((item) => item && now - item.ts < DUPLICATE_WINDOW_MS);
      sessionStorage.setItem(RECENT_SUBMITS_KEY, JSON.stringify(active));
      return active.find((item) => item.fp === fingerprint) || null;
    } catch {
      return null;
    }
  }

  function recordSubmissionInSession(fingerprint, referenceCode) {
    try {
      const now = Date.now();
      const raw = JSON.parse(sessionStorage.getItem(RECENT_SUBMITS_KEY) || '[]');
      const active = raw.filter((item) => item && now - item.ts < DUPLICATE_WINDOW_MS);
      active.push({ fp: fingerprint, ref: referenceCode, ts: now });
      sessionStorage.setItem(RECENT_SUBMITS_KEY, JSON.stringify(active.slice(-10)));
    } catch {
      // Ignore storage quota errors
    }
  }

  function generateIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'adm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function appendStatusRow(container, label, detailText, pillLabel, pillVariant) {
    const row = document.createElement('div');
    row.className = 'delivery-status-item';

    const left = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = label;
    const sub = document.createElement('div');
    sub.style.fontSize = '0.82rem';
    sub.style.color = 'var(--muted)';
    sub.textContent = detailText;
    left.appendChild(strong);
    left.appendChild(sub);

    const pill = document.createElement('span');
    pill.className = `status-pill ${pillVariant}`;
    pill.textContent = pillLabel;

    row.appendChild(left);
    row.appendChild(pill);
    container.appendChild(row);
  }

  function renderDeliveryStatus(result, childName, grade) {
    if (!deliveryStatusEl) return;
    deliveryStatusEl.innerHTML = '';

    const docCount = Number(result.attachmentsCount || 0);
    const attachText = docCount > 0 ? ` with ${docCount} attached document(s)` : '';

    if (result.savedToDb) {
      appendStatusRow(
        deliveryStatusEl,
        'Admin Dashboard Storage',
        `Saved ${childName} (${grade}) under Reference #${result.referenceCode}`,
        'Saved',
        'ok'
      );
    } else {
      appendStatusRow(
        deliveryStatusEl,
        'Admin Dashboard Storage',
        `Reference #${result.referenceCode} recorded via email (database table sync pending)`,
        'Pending DB Sync',
        'warn'
      );
    }

    appendStatusRow(
      deliveryStatusEl,
      'Automatic Email Delivery',
      `Sent complete application${attachText} to sspspeechandhope@gmail.com`,
      'Confirmed',
      'ok'
    );

    const wa = result.whatsappDelivery || {};
    if (wa.status === 'delivered') {
      const waAttach =
        wa.attachmentsTotal > 0
          ? ` & ${wa.attachmentsDelivered}/${wa.attachmentsTotal} document(s)`
          : '';
      appendStatusRow(
        deliveryStatusEl,
        'WhatsApp Notification (+92 347 9912072)',
        `Delivered complete details${waAttach} automatically`,
        'Delivered',
        'ok'
      );
    } else if (wa.status === 'partial') {
      appendStatusRow(
        deliveryStatusEl,
        'WhatsApp Notification (+92 347 9912072)',
        wa.message || 'Text delivered; some attachments could not upload.',
        'Partial',
        'warn'
      );
    } else {
      appendStatusRow(
        deliveryStatusEl,
        'WhatsApp Notification (+92 347 9912072)',
        wa.status === 'not_configured'
          ? 'Pending live WhatsApp Cloud API credentials (Admissions received full Email & Dashboard copy)'
          : 'WhatsApp delivery could not be confirmed (Admissions received full Email & Dashboard copy)',
        wa.status === 'not_configured' ? 'Pending Setup' : 'Failed (Email Sent)',
        'warn'
      );
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    hideErrorAlert();
    syncProgramConditionals();

    const requiredInputs = Array.from(form.querySelectorAll('[required]'));
    let firstInvalid = null;
    let allValid = true;

    requiredInputs.forEach((input) => {
      const ok = validateField(input);
      if (!ok) {
        allValid = false;
        if (!firstInvalid) firstInvalid = input;
      }
    });

    if (!validateDocuments()) {
      allValid = false;
      if (!firstInvalid && docsInput) firstInvalid = docsInput;
    }

    if (!allValid) {
      if (firstInvalid) firstInvalid.focus();
      showErrorAlert('Please complete all required fields accurately before submitting.');
      return;
    }

    const formData = new FormData(form);
    const fingerprint = computeClientFingerprint(formData);
    const recentDup = isDuplicateInSession(fingerprint);
    if (recentDup) {
      showErrorAlert(
        `This admission application was already submitted recently (Reference #${recentDup.ref}). Please wait or click "Submit Another Application" to submit for another child.`
      );
      return;
    }

    formData.append('idempotencyKey', generateIdempotencyKey());

    isSubmitting = true;
    setLoading(true);

    try {
      const response = await fetch('/api/submit-admission', {
        method: 'POST',
        body: formData,
      });

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const result = contentType.includes('application/json')
        ? await response.json()
        : null;

      if (response.status === 409) {
        showErrorAlert(
          (result && result.error) ||
            'Duplicate submission detected. This admission application was already submitted.'
        );
        return;
      }

      if (result && result.fieldErrors) {
        Object.keys(result.fieldErrors).forEach((name) => {
          const target = form.querySelector(`[name="${name}"]`);
          const wrap = target ? target.closest('.form-field') : null;
          if (wrap) wrap.classList.add('invalid');
        });
      }

      const emailConfirmed = Boolean(
        result && result.emailDelivery && result.emailDelivery.status === 'delivered'
      );

      if (!response.ok || !result || !result.ok || !emailConfirmed) {
        showErrorAlert(
          (result && result.error) ||
            `Could not complete automated email delivery (HTTP ${response.status}). Please try again or contact the admissions office at +92 347 9912072.`
        );
        return;
      }

      recordSubmissionInSession(fingerprint, result.referenceCode);

      const childName = String(formData.get('childName') || '').trim();
      const grade = String(formData.get('grade') || '').trim();
      const admissionYear = String(formData.get('admissionYear') || '2026').trim();

      if (successSummary) {
        successSummary.textContent = `Your complete admission application for ${childName} (${grade} • Admission Year ${admissionYear}) has been saved and delivered automatically. No further manual action is needed.`;
      }

      renderDeliveryStatus(result, childName, grade);

      form.style.display = 'none';
      if (successBox) {
        successBox.classList.add('visible');
        successBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } catch (err) {
      console.error('[admission] Network/submission error:', err);
      showErrorAlert(
        'Network error while submitting your application. Please check your internet connection and try again.'
      );
    } finally {
      isSubmitting = false;
      setLoading(false);
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      form.reset();
      const yearSelect = document.getElementById('adm-year');
      if (yearSelect) yearSelect.value = '2026';
      syncProgramConditionals();
      validateDocuments();
      allInputs.forEach((input) => {
        const wrap = input.closest('.form-field');
        if (wrap) wrap.classList.remove('invalid');
      });
      hideErrorAlert();
      if (deliveryStatusEl) deliveryStatusEl.innerHTML = '';
      if (successBox) successBox.classList.remove('visible');
      form.style.display = '';
    });
  }
});
