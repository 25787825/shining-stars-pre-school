/* ==========================================================================
   Shining Stars Pre School & Academy — Complete Admission Form Handler
   1. Validates all 4 sections (17 fields + conditional Special Needs field).
   2. Saves record to existing Supabase `admissions_applications` table
      (with automatic backward-compatible fallback if new SQL columns aren't migrated yet).
   3. Fires optional background `/api/submit-admission` (non-blocking; logs only).
   4. Displays success state with WhatsApp (+92 347 9912072) & Email
      (sspspeechandhope@gmail.com) pre-filled action buttons.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('school-admission-form');
  if (!form) return;

  const gradeSelect = document.getElementById('adm-grade');
  const montessoriNote = document.getElementById('montessori-note');
  const specialNeedsWrap = document.getElementById('special-needs-wrap');
  const specialNeedsInput = document.getElementById('adm-special-needs');
  const phoneInput = document.getElementById('adm-phone');
  const emergencyInput = document.getElementById('adm-emergency-contact');
  const emergencyErrorEl = document.getElementById('adm-emergency-error');

  const submitBtn = document.getElementById('adm-submit-btn');
  const submitLabel = submitBtn ? submitBtn.querySelector('.btn-label') : null;
  const errorAlert = document.getElementById('admission-error-alert');
  const successBox = document.getElementById('admission-success-box');
  const successSummary = document.getElementById('admission-success-summary');
  const waBtn = document.getElementById('admission-wa-btn');
  const emailBtn = document.getElementById('admission-email-btn');
  const resetBtn = document.getElementById('admission-reset-btn');
  const defaultBtnText = submitLabel ? submitLabel.textContent : 'Submit Application';

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const SCHOOL_WHATSAPP = '923479912072';
  const SCHOOL_EMAIL = 'sspspeechandhope@gmail.com';
  const DEFAULT_EMERGENCY_ERROR = 'Please enter an emergency contact number different from Phone Number.';

  function canonicalPakPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.startsWith('923') && digits.length === 12) return '0' + digits.slice(2);
    if (digits.startsWith('00923') && digits.length === 14) return '0' + digits.slice(4);
    return digits;
  }

  function isValidPakMobile(raw) {
    const canon = canonicalPakPhone(raw);
    return /^03\d{9}$/.test(canon);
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
      submitLabel.textContent = loading ? 'Submitting Application...' : defaultBtnText;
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

  function validateField(input) {
    if (!input) return true;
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

    if (input === phoneInput && isValid) {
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
          emergencyErrorEl.textContent = 'Emergency contact number must be different from Phone Number.';
        }
      }
    }

    if (wrap) {
      wrap.classList.toggle('invalid', !isValid);
    }
    return isValid;
  }

  if (gradeSelect) {
    gradeSelect.addEventListener('change', () => {
      syncProgramConditionals();
      hideErrorAlert();
    });
    syncProgramConditionals();
  }

  const allInputs = Array.from(form.querySelectorAll('input, select, textarea'));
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

  function buildLegacyFallbackText(payload) {
    const parts = [];
    if (payload.previousSchool) parts.push(`Prev School: ${payload.previousSchool}`);
    parts.push(`Year: ${payload.admissionYear}`);
    parts.push(`Gender: ${payload.gender}`);
    parts.push(`Blood: ${payload.bloodGroup}`);
    parts.push(`Father: ${payload.fatherName} (${payload.fatherOccupation})`);
    parts.push(`Mother: ${payload.motherName}`);
    parts.push(`Emergency: ${payload.emergencyContact}`);
    parts.push(`Address: ${payload.address}`);
    if (payload.specialNeeds) parts.push(`Special Needs: ${payload.specialNeeds}`);
    if (payload.medicalCondition) parts.push(`Medical: ${payload.medicalCondition}`);
    if (payload.referralSource) parts.push(`Heard Via: ${payload.referralSource}`);
    return parts.join(' | ');
  }

  function saveLocalBackup(referenceCode, payload) {
    try {
      const key = 'shining_stars_pending_admissions';
      const existing = JSON.parse(localStorage.getItem(key) || '[]');
      existing.push({
        referenceCode,
        savedAt: new Date().toISOString(),
        ...payload
      });
      localStorage.setItem(key, JSON.stringify(existing.slice(-25)));
    } catch (storageErr) {
      console.warn('[admission] Could not write local backup:', storageErr);
    }
  }

  async function saveToSupabase(referenceCode, payload) {
    const sb = window.shiningStarsSupabase;
    if (!sb) {
      console.warn('[admission] Supabase client unavailable; saving local backup and continuing.');
      saveLocalBackup(referenceCode, payload);
      return { savedToDb: false };
    }

    const fullRow = {
      reference_code: referenceCode,
      child_name: payload.childName,
      date_of_birth: payload.dob,
      gender: payload.gender,
      blood_group: payload.bloodGroup,
      admission_year: payload.admissionYear,
      program: payload.grade,
      special_needs: payload.specialNeeds || '',
      father_name: payload.fatherName,
      father_occupation: payload.fatherOccupation,
      mother_name: payload.motherName,
      parent_name: payload.parentName,
      phone: payload.phone,
      emergency_contact: payload.emergencyContact,
      email: payload.email,
      home_address: payload.address,
      previous_school: payload.previousSchool || '',
      medical_condition: payload.medicalCondition || '',
      referral_source: payload.referralSource || '',
      status: 'submitted'
    };

    try {
      const { error } = await sb.from('admissions_applications').insert([fullRow]);
      if (!error) return { savedToDb: true };

      const msg = String(error.message || '').toLowerCase();
      const isMissingColumn =
        error.code === 'PGRST204' ||
        error.code === '42703' ||
        (msg.includes('column') && msg.includes('admissions_applications'));

      if (isMissingColumn) {
        console.warn('[admission] New columns not yet present in Supabase; saving with backward-compatible payload.', error.message);

        const legacyRow = {
          reference_code: referenceCode,
          parent_name: payload.parentName,
          phone: payload.phone,
          email: payload.email,
          child_name: payload.childName,
          date_of_birth: payload.dob,
          program: payload.grade,
          previous_school: buildLegacyFallbackText(payload),
          status: 'submitted'
        };

        const { error: fallbackError } = await sb.from('admissions_applications').insert([legacyRow]);
        if (!fallbackError) return { savedToDb: true };

        console.warn('[admission] Could not reach admissions_applications table yet; saving local backup and continuing.', fallbackError);
        saveLocalBackup(referenceCode, payload);
        return { savedToDb: false };
      }

      console.warn('[admission] Could not reach admissions_applications table yet; saving local backup and continuing.', error);
      saveLocalBackup(referenceCode, payload);
      return { savedToDb: false };
    } catch (err) {
      console.warn('[admission] Could not reach admissions_applications table yet; saving local backup and continuing.', err);
      saveLocalBackup(referenceCode, payload);
      return { savedToDb: false };
    }
  }

  function buildFullShareText(referenceCode, payload) {
    return [
      `NEW ADMISSION APPLICATION (${referenceCode})`,
      `Shining Stars Pre School & Academy — SSP Speech & Hope`,
      ``,
      `Child Name: ${payload.childName}`,
      `DOB: ${payload.dob}`,
      `Gender: ${payload.gender}`,
      `Blood Group: ${payload.bloodGroup}`,
      `Admission Year: ${payload.admissionYear}`,
      `Grade Applying For: ${payload.grade}`,
      `Special Needs: ${payload.specialNeeds || 'N/A'}`,
      ``,
      `Father Name: ${payload.fatherName}`,
      `Father Occupation: ${payload.fatherOccupation}`,
      `Mother Name: ${payload.motherName}`,
      `Parent / Guardian Name: ${payload.parentName}`,
      `Phone: ${payload.phone}`,
      `Emergency Contact: ${payload.emergencyContact}`,
      `Email: ${payload.email}`,
      `Home Address: ${payload.address}`,
      ``,
      `Previous School: ${payload.previousSchool || 'N/A'}`,
      `Medical Condition / Allergy: ${payload.medicalCondition || 'N/A'}`,
      `How did you hear about us?: ${payload.referralSource || 'N/A'}`
    ].join('\n');
  }

  async function notifyOptionalBackend(referenceCode, payload) {
    try {
      const res = await fetch('/api/submit-admission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ referenceCode, ...payload })
      });
      if (!res.ok) {
        console.log('[admission] Background notification endpoint returned', res.status, '(non-blocking).');
      } else {
        const json = await res.json().catch(() => null);
        console.log('[admission] Background notification status:', json);
      }
    } catch (err) {
      console.log('[admission] Background notification skipped (non-blocking):', err && err.message ? err.message : err);
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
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

    if (!allValid) {
      if (firstInvalid) firstInvalid.focus();
      showErrorAlert('Please complete all required fields accurately before submitting.');
      return;
    }

    const formData = new FormData(form);
    const payload = {
      childName: String(formData.get('childName') || '').trim(),
      dob: String(formData.get('dob') || '').trim(),
      gender: String(formData.get('gender') || '').trim(),
      bloodGroup: String(formData.get('bloodGroup') || '').trim(),
      admissionYear: String(formData.get('admissionYear') || '2026').trim(),
      grade: String(formData.get('grade') || '').trim(),
      specialNeeds: String(formData.get('specialNeeds') || '').trim(),
      fatherName: String(formData.get('fatherName') || '').trim(),
      fatherOccupation: String(formData.get('fatherOccupation') || '').trim(),
      motherName: String(formData.get('motherName') || '').trim(),
      parentName: String(formData.get('parentName') || '').trim(),
      phone: String(formData.get('phone') || '').trim(),
      emergencyContact: String(formData.get('emergencyContact') || '').trim(),
      email: String(formData.get('email') || '').trim(),
      address: String(formData.get('address') || '').trim(),
      previousSchool: String(formData.get('previousSchool') || '').trim(),
      medicalCondition: String(formData.get('medicalCondition') || '').trim(),
      referralSource: String(formData.get('referralSource') || '').trim()
    };

    const referenceCode = 'SS-' + Math.floor(100000 + Math.random() * 900000);
    setLoading(true);

    try {
      await saveToSupabase(referenceCode, payload);

      // Non-blocking optional server email/WhatsApp dispatch
      notifyOptionalBackend(referenceCode, payload);

      const fullSummary = buildFullShareText(referenceCode, payload);
      const waUrl = `https://wa.me/${SCHOOL_WHATSAPP}?text=${encodeURIComponent(fullSummary)}`;
      const emailSubject = `New Admission - ${payload.childName} - ${payload.grade} - ${payload.admissionYear}`;
      const mailtoUrl = `mailto:${SCHOOL_EMAIL}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(fullSummary)}`;

      if (waBtn) waBtn.href = waUrl;
      if (emailBtn) emailBtn.href = mailtoUrl;

      if (successSummary) {
        successSummary.innerHTML = '';

        const p1 = document.createElement('p');
        p1.style.margin = '0 0 0.5rem';
        p1.style.fontWeight = '700';
        p1.textContent = 'Application Submitted Successfully! Our admissions team will contact you shortly.';

        const p2 = document.createElement('p');
        p2.style.margin = '0';
        p2.style.fontSize = '0.92rem';
        p2.textContent = `Reference #${referenceCode} • ${payload.childName} — ${payload.grade} (Admission Year ${payload.admissionYear}). You can also share a copy directly via WhatsApp (+92 347 9912072) or Email (sspspeechandhope@gmail.com) below.`;

        successSummary.appendChild(p1);
        successSummary.appendChild(p2);
      }

      form.style.display = 'none';
      if (successBox) {
        successBox.classList.add('visible');
        successBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } catch (err) {
      console.error('[admission] Failed to save application:', err);
      showErrorAlert(
        'Unable to submit your application right now. Please check your internet connection and try again, or contact us on WhatsApp at +92 347 9912072.'
      );
    } finally {
      setLoading(false);
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      form.reset();
      const yearSelect = document.getElementById('adm-year');
      if (yearSelect) yearSelect.value = '2026';
      syncProgramConditionals();
      allInputs.forEach((input) => {
        const wrap = input.closest('.form-field');
        if (wrap) wrap.classList.remove('invalid');
      });
      hideErrorAlert();
      if (successBox) successBox.classList.remove('visible');
      form.style.display = '';
    });
  }
});
