/* ==========================================================================
   Shining Stars Pre School & Academy — Automated Admission Form Submission
   Validates required fields, shows loading spinner, and POSTs to
   /api/submit-admission for simultaneous Email + WhatsApp background delivery.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('school-admission-form');
  if (!form) return;

  const submitBtn = document.getElementById('adm-submit-btn');
  const submitLabel = submitBtn ? submitBtn.querySelector('.btn-label') : null;
  const errorAlert = document.getElementById('admission-error-alert');
  const successBox = document.getElementById('admission-success-box');
  const successSummary = document.getElementById('admission-success-summary');
  const resetBtn = document.getElementById('admission-reset-btn');
  const defaultBtnText = submitLabel ? submitLabel.textContent : 'Submit Application';

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

  function validateField(input) {
    const wrap = input.closest('.form-field');
    const value = input.value.trim();
    let isValid = Boolean(value);

    if (isValid && input.type === 'email') {
      isValid = EMAIL_REGEX.test(value);
    }

    if (isValid && input.type === 'tel') {
      const digits = value.replace(/\D/g, '');
      isValid = digits.length >= 7;
    }

    if (wrap) {
      wrap.classList.toggle('invalid', !isValid);
    }
    return isValid;
  }

  const requiredInputs = Array.from(form.querySelectorAll('[required]'));
  requiredInputs.forEach((input) => {
    const eventName = input.tagName === 'SELECT' || input.type === 'date' ? 'change' : 'input';
    input.addEventListener(eventName, () => {
      const wrap = input.closest('.form-field');
      if (wrap && wrap.classList.contains('invalid')) {
        validateField(input);
      }
      hideErrorAlert();
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideErrorAlert();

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
      showErrorAlert('Please fill in all required fields with valid information before submitting.');
      return;
    }

    const formData = new FormData(form);
    const payload = {
      childName: String(formData.get('childName') || '').trim(),
      dob: String(formData.get('dob') || '').trim(),
      grade: String(formData.get('grade') || '').trim(),
      parentName: String(formData.get('parentName') || '').trim(),
      phone: String(formData.get('phone') || '').trim(),
      email: String(formData.get('email') || '').trim(),
      address: String(formData.get('address') || '').trim(),
    };

    setLoading(true);

    try {
      const response = await fetch('/api/submit-admission', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const contentType = response.headers.get('content-type') || '';
      let result = null;
      if (contentType.includes('application/json')) {
        result = await response.json();
      } else {
        await response.text();
      }

      if (!response.ok || !result || !result.ok) {
        if (result && result.fieldErrors) {
          Object.entries(result.fieldErrors).forEach(([fieldName]) => {
            const target = form.querySelector(`[name="${fieldName}"]`);
            const wrap = target ? target.closest('.form-field') : null;
            if (wrap) wrap.classList.add('invalid');
          });
        }

        const serverMessage =
          result && result.error
            ? result.error
            : response.status === 404
              ? 'Submission endpoint (/api/submit-admission) is unavailable here. Deploy to Vercel with your Email & WhatsApp environment variables to enable live automated delivery.'
              : `Submission failed (HTTP ${response.status}). Please try again or contact the school office at 0347-9912072.`;

        showErrorAlert(serverMessage);
        return;
      }

      if (successSummary) {
        successSummary.innerHTML = '';
        const refText = result.referenceCode ? ` (Reference #${result.referenceCode})` : '';
        const p1 = document.createElement('p');
        p1.style.margin = '0 0 0.55rem';
        p1.textContent = `Thank you, ${payload.parentName}! The admission application for ${payload.childName} (${payload.grade})${refText} has been automatically sent to our school email and WhatsApp.`;

        const p2 = document.createElement('p');
        p2.style.margin = '0';
        p2.style.fontSize = '0.9rem';
        p2.style.color = '#166549';
        p2.textContent = 'Our Admissions Office will review the details and contact you shortly.';

        successSummary.appendChild(p1);
        successSummary.appendChild(p2);
      }

      form.style.display = 'none';
      if (successBox) {
        successBox.classList.add('visible');
        successBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } catch (err) {
      showErrorAlert(
        `Network error while submitting application (${err && err.message ? err.message : 'connection failed'}). Please check your internet connection and try again.`
      );
    } finally {
      setLoading(false);
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      form.reset();
      requiredInputs.forEach((input) => {
        const wrap = input.closest('.form-field');
        if (wrap) wrap.classList.remove('invalid');
      });
      hideErrorAlert();
      if (successBox) successBox.classList.remove('visible');
      form.style.display = '';
    });
  }
});
