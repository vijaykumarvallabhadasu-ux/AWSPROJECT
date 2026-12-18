/**
 * Secret Santa, Sorted — Authentication Frontend Validation
 * Handles login.html and register.html validation, password visibility toggles,
 * and structured placeholder hooks ready for future AWS Cognito integration.
 *
 * Security note: Passwords are never stored in localStorage or persisted client-side.
 */

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  initPasswordToggles();
  initLoginForm();
  initForgotPasswordNotice();
  initRegisterForm();
});

const MIN_PASSWORD_LENGTH = 8;

/**
 * Wires up show/hide password toggle buttons on login and registration forms.
 */
function initPasswordToggles() {
  const toggleButtons = document.querySelectorAll('[data-password-toggle]');

  toggleButtons.forEach((button) => {
    const targetId = button.getAttribute('data-password-toggle');
    const input = targetId ? document.getElementById(targetId) : null;
    if (!input) return;

    const eyeIcon = button.querySelector('.icon-eye');
    const eyeOffIcon = button.querySelector('.icon-eye-off');

    button.addEventListener('click', () => {
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(reveal));
      button.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');

      if (eyeIcon && eyeOffIcon) {
        eyeIcon.hidden = reveal;
        eyeOffIcon.hidden = !reveal;
      }
    });
  });
}

/**
 * Initializes validation and Cognito-ready submission handling for login.html.
 */
function initLoginForm() {
  const form = document.getElementById('login-form');
  if (!form) return;

  const { isValidEmail, setFieldError, clearFieldError, showFormAlert, hideFormAlert } =
    window.SantaUI;

  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const rememberCheckbox = document.getElementById('remember-me');
  const emailError = document.getElementById('login-email-error');
  const passwordError = document.getElementById('login-password-error');
  const alertEl = document.getElementById('login-alert');

  const validateEmailField = () => {
    const email = emailInput.value.trim();
    if (!email) {
      return setFieldError(emailInput, emailError, 'Please enter your email address.');
    }
    if (!isValidEmail(email)) {
      return setFieldError(emailInput, emailError, 'Please enter a valid email address.');
    }
    return clearFieldError(emailInput, emailError, true);
  };

  const validatePasswordField = () => {
    if (!passwordInput.value.trim()) {
      return setFieldError(passwordInput, passwordError, 'Please enter your password.');
    }
    return clearFieldError(passwordInput, passwordError, true);
  };

  emailInput.addEventListener('input', () => {
    if (emailInput.classList.contains('is-invalid')) validateEmailField();
  });

  passwordInput.addEventListener('input', () => {
    if (passwordInput.classList.contains('is-invalid')) validatePasswordField();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);

    const isEmailOk = validateEmailField();
    const isPasswordOk = validatePasswordField();

    if (!isEmailOk || !isPasswordOk) {
      showFormAlert(alertEl, 'error', 'Please fix the highlighted fields before signing in.');
      (isEmailOk ? passwordInput : emailInput).focus();
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    await handleCognitoSignIn(
      {
        email: emailInput.value.trim(),
        password: passwordInput.value,
        rememberMe: Boolean(rememberCheckbox && rememberCheckbox.checked)
      },
      alertEl,
      passwordInput,
      submitBtn
    );
  });
}

/**
 * Calls SantaApi.signInUser with loading & error states.
 * Intentionally does NOT store passwords or simulate authenticated sessions.
 *
 * @param {{ email: string, password: string, rememberMe: boolean }} payload
 * @param {HTMLElement|null} alertEl
 * @param {HTMLInputElement} passwordInput
 * @param {HTMLButtonElement|null} submitBtn
 */
async function handleCognitoSignIn(payload, alertEl, passwordInput, submitBtn) {
  const { setButtonLoading, showFormAlert } = window.SantaUI;
  setButtonLoading(submitBtn, true, 'Signing In...');

  try {
    const result = await window.SantaApi.signInUser(payload);
    const rememberNote = payload.rememberMe ? ' ("Remember me" selected)' : '';
    const message =
      result.mode === 'live'
        ? `Signed in as ${payload.email}.`
        : `Validation passed for ${payload.email}${rememberNote}. AWS Cognito sign-in will connect here next.`;

    showFormAlert(alertEl, 'success', message, {
      label: 'Continue to Dashboard Preview →',
      href: 'dashboard.html'
    });
  } catch (error) {
    showFormAlert(
      alertEl,
      'error',
      error.message || 'Unable to sign in right now. Please try again.'
    );
  } finally {
    // Clear password field immediately so credentials do not linger in DOM state.
    passwordInput.value = '';
    passwordInput.classList.remove('is-valid');
    setButtonLoading(submitBtn, false);
  }
}

/**
 * Handles the "Forgot password?" link on login.html until Cognito recovery is wired.
 */
function initForgotPasswordNotice() {
  const forgotLink = document.getElementById('forgot-password-link');
  const emailInput = document.getElementById('login-email');
  const alertEl = document.getElementById('login-alert');
  if (!forgotLink || !alertEl) return;

  forgotLink.addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      const email = emailInput ? emailInput.value.trim() : '';
      const result = await window.SantaApi.requestPasswordReset({ email });
      const msg =
        result.mode === 'live'
          ? 'Password reset code sent to your email.'
          : 'Password reset will be powered by AWS Cognito email verification in the backend integration phase.';
      window.SantaUI.showFormAlert(alertEl, 'info', msg);
    } catch (error) {
      window.SantaUI.showFormAlert(
        alertEl,
        'error',
        error.message || 'Could not start password reset.'
      );
    }
  });
}

/**
 * Initializes validation and Cognito-ready submission handling for register.html.
 */
function initRegisterForm() {
  const form = document.getElementById('register-form');
  if (!form) return;

  const { isValidEmail, setFieldError, clearFieldError, showFormAlert, hideFormAlert } =
    window.SantaUI;

  const nameInput = document.getElementById('register-name');
  const emailInput = document.getElementById('register-email');
  const passwordInput = document.getElementById('register-password');
  const confirmInput = document.getElementById('register-confirm-password');

  const nameError = document.getElementById('register-name-error');
  const emailError = document.getElementById('register-email-error');
  const passwordError = document.getElementById('register-password-error');
  const confirmError = document.getElementById('register-confirm-error');
  const alertEl = document.getElementById('register-alert');

  const validateNameField = () => {
    const fullName = nameInput.value.trim();
    if (!fullName) {
      return setFieldError(nameInput, nameError, 'Please enter your full name.');
    }
    if (fullName.length < 2) {
      return setFieldError(nameInput, nameError, 'Full name must be at least 2 characters.');
    }
    return clearFieldError(nameInput, nameError, true);
  };

  const validateEmailField = () => {
    const email = emailInput.value.trim();
    if (!email) {
      return setFieldError(emailInput, emailError, 'Please enter your email address.');
    }
    if (!isValidEmail(email)) {
      return setFieldError(emailInput, emailError, 'Please enter a valid email address.');
    }
    return clearFieldError(emailInput, emailError, true);
  };

  const validatePasswordField = () => {
    const password = passwordInput.value;
    if (!password) {
      return setFieldError(passwordInput, passwordError, 'Please create a password.');
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return setFieldError(
        passwordInput,
        passwordError,
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
      );
    }
    return clearFieldError(passwordInput, passwordError, true);
  };

  const validateConfirmField = () => {
    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;

    if (!confirmPassword) {
      return setFieldError(confirmInput, confirmError, 'Please confirm your password.');
    }
    if (password !== confirmPassword) {
      return setFieldError(confirmInput, confirmError, 'Passwords do not match.');
    }
    return clearFieldError(confirmInput, confirmError, true);
  };

  nameInput.addEventListener('input', () => {
    if (nameInput.classList.contains('is-invalid')) validateNameField();
  });

  emailInput.addEventListener('input', () => {
    if (emailInput.classList.contains('is-invalid')) validateEmailField();
  });

  passwordInput.addEventListener('input', () => {
    if (passwordInput.classList.contains('is-invalid')) validatePasswordField();
    if (confirmInput.value) validateConfirmField();
  });

  confirmInput.addEventListener('input', () => {
    if (confirmInput.classList.contains('is-invalid') || confirmInput.value.length > 0) {
      validateConfirmField();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);

    const isNameOk = validateNameField();
    const isEmailOk = validateEmailField();
    const isPasswordOk = validatePasswordField();
    const isConfirmOk = validateConfirmField();

    if (!isNameOk || !isEmailOk || !isPasswordOk || !isConfirmOk) {
      showFormAlert(alertEl, 'error', 'Please review the errors below and try again.');

      const firstInvalid = [
        [isNameOk, nameInput],
        [isEmailOk, emailInput],
        [isPasswordOk, passwordInput],
        [isConfirmOk, confirmInput]
      ].find(([valid]) => !valid);

      if (firstInvalid) firstInvalid[1].focus();
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    await handleCognitoSignUp(
      {
        fullName: nameInput.value.trim(),
        email: emailInput.value.trim(),
        password: passwordInput.value
      },
      alertEl,
      [passwordInput, confirmInput],
      submitBtn
    );
  });
}

/**
 * Calls SantaApi.registerUser with loading & error states.
 * Intentionally does NOT store passwords in localStorage or simulate auth.
 *
 * @param {{ fullName: string, email: string, password: string }} payload
 * @param {HTMLElement|null} alertEl
 * @param {HTMLInputElement[]} passwordInputs
 * @param {HTMLButtonElement|null} submitBtn
 */
async function handleCognitoSignUp(payload, alertEl, passwordInputs, submitBtn) {
  const { setButtonLoading, showFormAlert } = window.SantaUI;
  setButtonLoading(submitBtn, true, 'Creating Account...');

  try {
    const result = await window.SantaApi.registerUser(payload);
    const message =
      result.mode === 'live'
        ? `Account created for ${payload.fullName} (${payload.email}). Please check your email to verify.`
        : `Account details validated for ${payload.fullName} (${payload.email}). Ready for AWS Cognito sign-up.`;

    showFormAlert(alertEl, 'success', message, {
      label: 'Preview Dashboard →',
      href: 'dashboard.html'
    });
  } catch (error) {
    showFormAlert(
      alertEl,
      'error',
      error.message || 'Unable to create account right now. Please try again.'
    );
  } finally {
    // Clear password inputs after submission so credentials are not retained in DOM state.
    passwordInputs.forEach((input) => {
      input.value = '';
      input.classList.remove('is-valid');
    });
    setButtonLoading(submitBtn, false);
  }
}
