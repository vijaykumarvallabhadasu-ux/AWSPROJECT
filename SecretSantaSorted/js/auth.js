/**
 * Secret Santa, Sorted — Direct Website Cognito Authentication Handlers
 * Wires login.html (direct InitiateAuth + ForgotPassword/ConfirmForgotPassword) and
 * register.html (direct SignUp + ConfirmSignUp/ResendConfirmationCode),
 * password toggles, and automatic dashboard redirection when a valid session exists.
 *
 * Security note: Passwords are never stored in browser storage, URLs, or logs.
 */

'use strict';

const MIN_PASSWORD_LENGTH = 8;

document.addEventListener('DOMContentLoaded', () => {
  initPasswordToggles();
  initLoginForm();
  initForgotPasswordFlow();
  initRegisterForm();
});

/**
 * Resolves a safe relative post-login destination, avoiding auth page redirect loops.
 * @param {string|null} rawNext
 * @returns {string|undefined}
 */
function resolveSafeNextRedirect(rawNext) {
  if (!rawNext || !window.SantaApi || typeof window.SantaApi.sanitizeRedirectTarget !== 'function') {
    return undefined;
  }
  const clean = window.SantaApi.sanitizeRedirectTarget(rawNext);
  if (!clean || /^(login|register)\.html([?#]|$)/i.test(clean)) {
    return undefined;
  }
  return clean;
}

/**
 * Toggles show/hide password controls across login, forgot-password, and register forms.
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
 * Hides auth page during session restoration and redirects authenticated users to dashboard/next.
 * Prevents flash of login/register forms and attaches bfcache pageshow re-validation.
 *
 * @param {{ nextRedirect?: string, onUnauthenticated?: (expiredFlag: boolean) => void }} [options={}]
 * @returns {Promise<boolean>} True if redirected away from the auth page.
 */
async function guardAuthPageAgainstActiveSession(options = {}) {
  const { nextRedirect, onUnauthenticated } = options;

  const hideWhileChecking = () => {
    if (document.documentElement.classList) {
      document.documentElement.classList.add('auth-checking');
    }
    document.documentElement.style.visibility = 'hidden';
  };

  const revealAuthPage = () => {
    if (document.documentElement.classList) {
      document.documentElement.classList.remove('auth-checking');
    }
    document.documentElement.style.visibility = '';
  };

  const runSessionCheck = async () => {
    hideWhileChecking();
    let redirected = false;

    try {
      if (window.SantaApi && typeof window.SantaApi.getAuthSession === 'function') {
        const session = await window.SantaApi.getAuthSession();
        if (session && session.user) {
          redirected = true;
          window.location.replace(nextRedirect || 'dashboard.html');
          return true;
        }
      }

      const expiredFlag =
        Boolean(
          window.SantaApi &&
            typeof window.SantaApi.consumeSessionExpiredFlag === 'function' &&
            window.SantaApi.consumeSessionExpiredFlag()
        );

      if (typeof onUnauthenticated === 'function') {
        onUnauthenticated(expiredFlag);
      }
      return false;
    } finally {
      if (!redirected) {
        revealAuthPage();
      }
    }
  };

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pageshow', (event) => {
      if (event && event.persisted) {
        return runSessionCheck();
      }
    });
  }

  return runSessionCheck();
}

/**
 * Validates a Cognito complexity-compliant password input field.
 * @param {HTMLInputElement} passwordInput
 * @param {HTMLElement|null} passwordError
 * @returns {boolean}
 */
function validateStrongPasswordField(passwordInput, passwordError) {
  const { setFieldError, clearFieldError } = window.SantaUI;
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
  if (
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password) ||
    !/\d/.test(password) ||
    !/[^A-Za-z0-9]/.test(password)
  ) {
    return setFieldError(
      passwordInput,
      passwordError,
      'Password must include uppercase, lowercase, a number, and a special character.'
    );
  }
  return clearFieldError(passwordInput, passwordError, true);
}

/**
 * Validates that a password confirmation input matches the primary password input.
 * @param {HTMLInputElement} passwordInput
 * @param {HTMLInputElement} confirmInput
 * @param {HTMLElement|null} confirmError
 * @returns {boolean}
 */
function validateConfirmPasswordField(passwordInput, confirmInput, confirmError) {
  const { setFieldError, clearFieldError } = window.SantaUI;
  const confirmPassword = confirmInput.value;
  if (!confirmPassword) {
    return setFieldError(confirmInput, confirmError, 'Please confirm your password.');
  }
  if (passwordInput.value !== confirmPassword) {
    return setFieldError(confirmInput, confirmError, 'Passwords do not match.');
  }
  return clearFieldError(confirmInput, confirmError, true);
}

/**
 * Maps AWS Cognito auth, registration, verification, and reset error codes to user-friendly messages.
 * @param {any} error
 * @param {string} fallbackMessage
 * @param {'login'|'register'|'verify'|'reset'} [context='login']
 * @returns {string}
 */
function formatCognitoAuthError(error, fallbackMessage, context = 'login') {
  const code = error && error.code ? String(error.code) : '';
  switch (code) {
    case 'NotAuthorizedException':
      if (context === 'login') {
        return 'Incorrect email address or password. Please check your credentials and try again.';
      }
      if (context === 'verify') {
        return 'This account is already verified. Sign in with your password to continue.';
      }
      return (error && error.message) || fallbackMessage;
    case 'UserNotConfirmedException':
      return 'Your email address is not verified yet. Verify your account before signing in.';
    case 'PasswordResetRequiredException':
      return 'A password reset is required for this account. Use Forgot password below.';
    case 'CodeMismatchException':
      return 'The verification code is incorrect. Check your email and enter the 6-digit Cognito code.';
    case 'ExpiredCodeException':
      return 'Your verification code has expired. Request a fresh verification code and try again.';
    case 'LimitExceededException':
    case 'TooManyRequestsException':
      return 'Too many attempts in a short time. Please wait a moment before trying again.';
    case 'UserNotFoundException':
      return 'No account was found for that email address. Double-check your spelling or register first.';
    case 'InvalidPasswordException':
      return 'Password does not meet Amazon Cognito requirements (8+ characters with uppercase, lowercase, number, and symbol).';
    case 'CodeDeliveryFailureException':
      return 'Cognito could not deliver the verification email. Verify your email address and try again.';
    case 'UsernameExistsException':
      return 'An account with this email already exists.';
    default:
      return (error && error.message) || fallbackMessage;
  }
}

/**
 * Initializes automatic session restoration/redirect and direct Cognito login handling on login.html.
 */
async function initLoginForm() {
  const form = document.getElementById('login-form');
  if (!form) return;

  const { isValidEmail, setFieldError, clearFieldError, showFormAlert, hideFormAlert, setButtonLoading } =
    window.SantaUI;

  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const rememberCheckbox = document.getElementById('remember-me');
  const emailError = document.getElementById('login-email-error');
  const passwordError = document.getElementById('login-password-error');
  const alertEl = document.getElementById('login-alert');
  const submitBtn = document.getElementById('login-submit-btn') || form.querySelector('button[type="submit"]');

  const params = new URLSearchParams(window.location.search);
  const nextRedirect = resolveSafeNextRedirect(params.get('next'));
  const reason = params.get('reason');
  const verified = params.get('verified') === '1';
  const resetDone = params.get('reset') === '1';

  const alreadyRedirected = await guardAuthPageAgainstActiveSession({
    nextRedirect,
    onUnauthenticated: (expiredFromRefresh) => {
      if (verified) {
        showFormAlert(alertEl, 'success', 'Email verified! Sign in with your email and password to continue.');
      } else if (resetDone) {
        showFormAlert(alertEl, 'success', 'Password reset complete! Sign in with your new password.');
      } else if (reason === 'session_expired' || expiredFromRefresh) {
        showFormAlert(alertEl, 'info', 'Your session has expired. Please sign in again.');
      } else if (reason === 'auth_required') {
        showFormAlert(alertEl, 'info', 'Please sign in to access your Secret Santa pages.');
      }
    }
  });
  if (alreadyRedirected) return;

  let isSubmittingLogin = false;

  const validateEmailField = () => {
    if (!emailInput) return true;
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
    if (!passwordInput) return true;
    if (!passwordInput.value.trim()) {
      return setFieldError(passwordInput, passwordError, 'Please enter your password.');
    }
    return clearFieldError(passwordInput, passwordError, true);
  };

  if (emailInput) {
    emailInput.addEventListener('input', () => {
      if (emailInput.classList.contains('is-invalid')) {
        validateEmailField();
      }
    });
  }

  if (passwordInput) {
    passwordInput.addEventListener('input', () => {
      if (passwordInput.classList.contains('is-invalid')) {
        validatePasswordField();
      }
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmittingLogin) return;
    hideFormAlert(alertEl);

    const isEmailOk = validateEmailField();
    const isPasswordOk = validatePasswordField();
    if (!isEmailOk || !isPasswordOk) {
      showFormAlert(alertEl, 'error', 'Please fix the highlighted fields before signing in.');
      (isEmailOk ? passwordInput : emailInput)?.focus();
      return;
    }

    isSubmittingLogin = true;
    setButtonLoading(submitBtn, true, 'Signing In...');

    try {
      const result = await window.SantaApi.signInUser({
        email: emailInput.value.trim(),
        password: passwordInput.value,
        rememberMe: rememberCheckbox ? Boolean(rememberCheckbox.checked) : true,
        postLoginRedirect: nextRedirect
      });

      const target =
        (result && result.data && result.data.redirectTo) || nextRedirect || 'dashboard.html';
      showFormAlert(alertEl, 'success', 'Signed in! Redirecting to your dashboard...');
      window.location.assign(target);
    } catch (error) {
      if (error && error.code === 'UserNotConfirmedException') {
        showFormAlert(
          alertEl,
          'error',
          formatCognitoAuthError(error, 'Account not verified.', 'login'),
          {
            label: 'Verify Email →',
            href: nextRedirect ? `register.html?verify=1&next=${encodeURIComponent(nextRedirect)}` : 'register.html?verify=1'
          }
        );
      } else {
        showFormAlert(
          alertEl,
          'error',
          formatCognitoAuthError(error, 'Unable to sign in right now. Please try again.', 'login')
        );
      }
    } finally {
      isSubmittingLogin = false;
      if (passwordInput) {
        passwordInput.value = '';
        passwordInput.classList.remove('is-valid');
      }
      setButtonLoading(submitBtn, false);
    }
  });
}

/**
 * Wires direct website ForgotPassword + ConfirmForgotPassword flow on login.html.
 */
function initForgotPasswordFlow() {
  const loginForm = document.getElementById('login-form');
  const forgotLink = document.getElementById('forgot-password-link');
  const forgotPanel = document.getElementById('forgot-password-panel');
  const forgotEmailForm = document.getElementById('forgot-email-form');
  const resetPasswordForm = document.getElementById('reset-password-form');
  const alertEl = document.getElementById('login-alert');
  if (!forgotLink || !forgotPanel || !forgotEmailForm || !resetPasswordForm || !alertEl) return;

  const { isValidEmail, setFieldError, clearFieldError, showFormAlert, hideFormAlert, setButtonLoading } =
    window.SantaUI;

  const loginEmailInput = document.getElementById('login-email');
  const forgotEmailInput = document.getElementById('forgot-email-input');
  const forgotEmailError = document.getElementById('forgot-email-error');
  const sendCodeBtn = document.getElementById('send-reset-code-btn');

  const resetCodeInput = document.getElementById('reset-code-input');
  const resetCodeError = document.getElementById('reset-code-error');
  const resetPasswordInput = document.getElementById('reset-new-password');
  const resetPasswordError = document.getElementById('reset-new-password-error');
  const resetConfirmInput = document.getElementById('reset-confirm-password');
  const resetConfirmError = document.getElementById('reset-confirm-error');
  const confirmResetBtn = document.getElementById('confirm-reset-btn');
  const resendResetBtn = document.getElementById('forgot-resend-btn');
  const backToLoginBtn = document.getElementById('back-to-login-btn');

  let resetTargetEmail = '';
  let isSendingCode = false;
  let isConfirmingReset = false;

  const showLoginFormView = () => {
    forgotPanel.hidden = true;
    resetPasswordForm.hidden = true;
    forgotEmailForm.hidden = false;
    if (loginForm) loginForm.hidden = false;
  };

  forgotLink.addEventListener('click', (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);
    if (loginForm) loginForm.hidden = true;
    forgotPanel.hidden = false;
    forgotEmailForm.hidden = false;
    resetPasswordForm.hidden = true;
    if (forgotEmailInput) {
      const prefill = loginEmailInput ? loginEmailInput.value.trim() : '';
      if (prefill && !forgotEmailInput.value.trim()) {
        forgotEmailInput.value = prefill;
      }
      forgotEmailInput.focus();
    }
    showFormAlert(alertEl, 'info', 'Enter your registered email address to receive a Cognito reset code.');
  });

  if (backToLoginBtn) {
    backToLoginBtn.addEventListener('click', () => {
      hideFormAlert(alertEl);
      showLoginFormView();
      if (loginEmailInput) loginEmailInput.focus();
    });
  }

  const sendResetCode = async (email, triggerBtn) => {
    if (isSendingCode) return;
    isSendingCode = true;
    setButtonLoading(triggerBtn, true, 'Sending Reset Code...');

    try {
      const result = await window.SantaApi.requestPasswordReset({ email });
      resetTargetEmail = email;
      const dest =
        (result && result.data && result.data.codeDeliveryDetails && result.data.codeDeliveryDetails.Destination) ||
        email;
      forgotEmailForm.hidden = true;
      resetPasswordForm.hidden = false;
      showFormAlert(
        alertEl,
        'info',
        `Password reset code sent to ${dest}. Enter the code and choose your new password below.`
      );
      if (resetCodeInput) resetCodeInput.focus();
    } catch (error) {
      showFormAlert(
        alertEl,
        'error',
        formatCognitoAuthError(error, 'Could not send password reset code.', 'reset')
      );
    } finally {
      isSendingCode = false;
      setButtonLoading(triggerBtn, false);
    }
  };

  forgotEmailForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);

    const email = forgotEmailInput ? forgotEmailInput.value.trim() : '';
    if (!email || !isValidEmail(email)) {
      setFieldError(forgotEmailInput, forgotEmailError, 'Please enter your registered email address.');
      if (forgotEmailInput) forgotEmailInput.focus();
      return;
    }
    clearFieldError(forgotEmailInput, forgotEmailError, true);
    await sendResetCode(email, sendCodeBtn);
  });

  if (resendResetBtn) {
    resendResetBtn.addEventListener('click', async () => {
      hideFormAlert(alertEl);
      const email = resetTargetEmail || (forgotEmailInput ? forgotEmailInput.value.trim() : '');
      if (!email || !isValidEmail(email)) {
        showFormAlert(alertEl, 'error', 'Enter a valid email address to resend the reset code.');
        return;
      }
      await sendResetCode(email, resendResetBtn);
    });
  }

  if (resetPasswordInput && resetConfirmInput) {
    resetPasswordInput.addEventListener('input', () => {
      if (resetPasswordInput.classList.contains('is-invalid')) {
        validateStrongPasswordField(resetPasswordInput, resetPasswordError);
      }
      if (resetConfirmInput.value) {
        validateConfirmPasswordField(resetPasswordInput, resetConfirmInput, resetConfirmError);
      }
    });

    resetConfirmInput.addEventListener('input', () => {
      if (resetConfirmInput.classList.contains('is-invalid') || resetConfirmInput.value.length > 0) {
        validateConfirmPasswordField(resetPasswordInput, resetConfirmInput, resetConfirmError);
      }
    });
  }

  resetPasswordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isConfirmingReset) return;
    hideFormAlert(alertEl);

    const email = resetTargetEmail || (forgotEmailInput ? forgotEmailInput.value.trim() : '');
    const code = resetCodeInput ? resetCodeInput.value.trim() : '';

    if (!code || code.length < 4) {
      setFieldError(resetCodeInput, resetCodeError, 'Please enter the verification code from your email.');
      if (resetCodeInput) resetCodeInput.focus();
      return;
    }
    clearFieldError(resetCodeInput, resetCodeError, true);

    const isPasswordOk = validateStrongPasswordField(resetPasswordInput, resetPasswordError);
    const isConfirmOk = validateConfirmPasswordField(resetPasswordInput, resetConfirmInput, resetConfirmError);
    if (!isPasswordOk || !isConfirmOk) {
      showFormAlert(alertEl, 'error', 'Please review your new password fields below.');
      (isPasswordOk ? resetConfirmInput : resetPasswordInput)?.focus();
      return;
    }

    isConfirmingReset = true;
    setButtonLoading(confirmResetBtn, true, 'Resetting Password...');

    try {
      await window.SantaApi.confirmPasswordReset({
        email,
        code,
        newPassword: resetPasswordInput.value
      });
      if (typeof resetPasswordForm.reset === 'function') {
        resetPasswordForm.reset();
      }
      showLoginFormView();
      if (loginEmailInput && email) {
        loginEmailInput.value = email;
      }
      showFormAlert(alertEl, 'success', 'Password reset successful! Sign in with your new password.');
    } catch (error) {
      showFormAlert(
        alertEl,
        'error',
        formatCognitoAuthError(error, 'Could not reset password. Verify the code and try again.', 'reset')
      );
    } finally {
      isConfirmingReset = false;
      if (resetPasswordInput) {
        resetPasswordInput.value = '';
        resetPasswordInput.classList.remove('is-valid');
      }
      if (resetConfirmInput) {
        resetConfirmInput.value = '';
        resetConfirmInput.classList.remove('is-valid');
      }
      setButtonLoading(confirmResetBtn, false);
    }
  });
}

/**
 * Initializes Cognito registration, automatic session guard, and email verification on register.html.
 */
async function initRegisterForm() {
  const form = document.getElementById('register-form');
  const verifyPanel = document.getElementById('verify-email-panel');
  if (!form && !verifyPanel) return;

  const { isValidEmail, setFieldError, clearFieldError, showFormAlert, hideFormAlert, setButtonLoading } =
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
  const submitBtn = document.getElementById('register-submit-btn') || (form && form.querySelector('button[type="submit"]'));

  const verifyForm = document.getElementById('verify-email-form');
  const verifyEmailInput = document.getElementById('verify-email-input');
  const verifyCodeInput = document.getElementById('verify-code-input');
  const verifyCodeError = document.getElementById('verify-code-error');
  const verifyBtn = document.getElementById('verify-email-btn');
  const resendCodeBtn = document.getElementById('resend-code-btn');
  const toggleVerifyBtn = document.getElementById('toggle-verify-panel-btn');

  const params = new URLSearchParams(window.location.search);
  const nextRedirect = resolveSafeNextRedirect(params.get('next'));
  const openVerifyOnLoad = params.get('verify') === '1';

  const showVerificationStep = (emailValue = '') => {
    if (!verifyPanel) return;
    verifyPanel.hidden = false;
    if (form) form.hidden = true;
    if (verifyEmailInput && emailValue) {
      verifyEmailInput.value = emailValue;
    }
    if (toggleVerifyBtn) {
      toggleVerifyBtn.hidden = false;
      toggleVerifyBtn.textContent = 'Back to registration form';
    }
    if (verifyCodeInput) {
      verifyCodeInput.focus();
    }
  };

  const alreadyRedirected = await guardAuthPageAgainstActiveSession({
    nextRedirect,
    onUnauthenticated: () => {
      if (openVerifyOnLoad) {
        showVerificationStep();
        showFormAlert(alertEl, 'info', 'Enter your email and the Cognito verification code to activate your account.');
      }
    }
  });
  if (alreadyRedirected) return;

  let isSubmittingRegister = false;
  let isSubmittingVerify = false;
  let isResendingCode = false;

  if (toggleVerifyBtn && verifyPanel && form) {
    toggleVerifyBtn.addEventListener('click', () => {
      hideFormAlert(alertEl);
      const showVerify = verifyPanel.hidden;
      if (showVerify) {
        showVerificationStep(emailInput ? emailInput.value.trim() : '');
      } else {
        verifyPanel.hidden = true;
        form.hidden = false;
        toggleVerifyBtn.textContent = 'Already signed up? Enter verification code';
      }
    });
  }

  if (verifyForm) {
    verifyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isSubmittingVerify) return;

      hideFormAlert(alertEl);
      clearFieldError(verifyCodeInput, verifyCodeError, false);

      const email = verifyEmailInput ? verifyEmailInput.value.trim() : '';
      const code = verifyCodeInput ? verifyCodeInput.value.trim() : '';

      if (!email || !isValidEmail(email)) {
        showFormAlert(alertEl, 'error', 'Please enter the email address you registered with.');
        if (verifyEmailInput) verifyEmailInput.focus();
        return;
      }

      if (!code || code.length < 4) {
        setFieldError(verifyCodeInput, verifyCodeError, 'Please enter the verification code from your email.');
        if (verifyCodeInput) verifyCodeInput.focus();
        return;
      }

      isSubmittingVerify = true;
      setButtonLoading(verifyBtn, true, 'Verifying...');
      try {
        await window.SantaApi.confirmSignUp({ email, code });
        clearFieldError(verifyCodeInput, verifyCodeError, true);
        if (typeof verifyForm.reset === 'function') {
          verifyForm.reset();
        }
        const loginTarget = nextRedirect
          ? `login.html?verified=1&next=${encodeURIComponent(nextRedirect)}`
          : 'login.html?verified=1';
        showFormAlert(
          alertEl,
          'success',
          `Email verified for ${email}! Redirecting to sign in...`,
          {
            label: 'Sign In Now →',
            href: loginTarget
          }
        );
        window.location.assign(loginTarget);
      } catch (error) {
        const errMessage = formatCognitoAuthError(
          error,
          'Verification failed. Check the code and try again.',
          'verify'
        );
        setFieldError(verifyCodeInput, verifyCodeError, errMessage);
        showFormAlert(alertEl, 'error', errMessage);
      } finally {
        isSubmittingVerify = false;
        setButtonLoading(verifyBtn, false);
      }
    });
  }

  if (resendCodeBtn) {
    resendCodeBtn.addEventListener('click', async () => {
      if (isResendingCode) return;

      hideFormAlert(alertEl);
      const email = verifyEmailInput ? verifyEmailInput.value.trim() : '';
      if (!email || !isValidEmail(email)) {
        showFormAlert(alertEl, 'error', 'Enter your registered email address before resending the code.');
        if (verifyEmailInput) verifyEmailInput.focus();
        return;
      }

      isResendingCode = true;
      setButtonLoading(resendCodeBtn, true, 'Sending Code...');
      try {
        await window.SantaApi.resendConfirmationCode({ email });
        showFormAlert(alertEl, 'info', `A new verification code was sent to ${email}.`);
      } catch (error) {
        showFormAlert(
          alertEl,
          'error',
          formatCognitoAuthError(error, 'Could not resend verification code.', 'verify')
        );
      } finally {
        isResendingCode = false;
        setButtonLoading(resendCodeBtn, false);
      }
    });
  }

  if (!form || !nameInput || !emailInput || !passwordInput || !confirmInput) return;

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

  nameInput.addEventListener('input', () => {
    if (nameInput.classList.contains('is-invalid')) validateNameField();
  });

  emailInput.addEventListener('input', () => {
    if (emailInput.classList.contains('is-invalid')) validateEmailField();
  });

  passwordInput.addEventListener('input', () => {
    if (passwordInput.classList.contains('is-invalid')) {
      validateStrongPasswordField(passwordInput, passwordError);
    }
    if (confirmInput.value) {
      validateConfirmPasswordField(passwordInput, confirmInput, confirmError);
    }
  });

  confirmInput.addEventListener('input', () => {
    if (confirmInput.classList.contains('is-invalid') || confirmInput.value.length > 0) {
      validateConfirmPasswordField(passwordInput, confirmInput, confirmError);
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmittingRegister) return;
    hideFormAlert(alertEl);

    const isNameOk = validateNameField();
    const isEmailOk = validateEmailField();
    const isPasswordOk = validateStrongPasswordField(passwordInput, passwordError);
    const isConfirmOk = validateConfirmPasswordField(passwordInput, confirmInput, confirmError);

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

    isSubmittingRegister = true;
    try {
      await handleCognitoSignUp(
        {
          fullName: nameInput.value.trim(),
          email: emailInput.value.trim(),
          password: passwordInput.value,
          postLoginRedirect: nextRedirect
        },
        alertEl,
        [passwordInput, confirmInput],
        submitBtn,
        showVerificationStep
      );
    } finally {
      isSubmittingRegister = false;
    }
  });
}

/**
 * Calls SantaApi.registerUser with loading & error states.
 * Intentionally does NOT store passwords or pretend a user is active before Cognito confirms.
 *
 * @param {{ fullName: string, email: string, password: string, postLoginRedirect?: string }} payload
 * @param {HTMLElement|null} alertEl
 * @param {HTMLInputElement[]} passwordInputs
 * @param {HTMLButtonElement|null} submitBtn
 * @param {(email?: string) => void} [onNeedsVerification]
 */
async function handleCognitoSignUp(payload, alertEl, passwordInputs, submitBtn, onNeedsVerification) {
  const { setButtonLoading, showFormAlert } = window.SantaUI;
  setButtonLoading(submitBtn, true, 'Creating Account...');

  try {
    const result = await window.SantaApi.registerUser(payload);
    if (result.mode === 'cognito' && result.data && !result.data.userConfirmed) {
      const dest =
        (result.data.codeDeliveryDetails && result.data.codeDeliveryDetails.Destination) ||
        payload.email;
      showFormAlert(
        alertEl,
        'info',
        `Account created! Cognito sent a verification code to ${dest}. Enter it below to activate your account.`
      );
      if (typeof onNeedsVerification === 'function') {
        onNeedsVerification(payload.email);
      }
      return;
    }

    const loginTarget = payload.postLoginRedirect
      ? `login.html?verified=1&next=${encodeURIComponent(payload.postLoginRedirect)}`
      : 'login.html?verified=1';
    showFormAlert(
      alertEl,
      'success',
      `Account created and verified for ${payload.fullName} (${payload.email}).`,
      {
        label: 'Sign In →',
        href: loginTarget
      }
    );
    window.location.assign(loginTarget);
  } catch (error) {
    if (error && error.code === 'UsernameExistsException') {
      showFormAlert(
        alertEl,
        'error',
        'An account with this email already exists. Sign in, or click "Already signed up? Enter verification code" below if your email is unverified.',
        {
          label: 'Go to Login →',
          href: 'login.html'
        }
      );
    } else {
      showFormAlert(
        alertEl,
        'error',
        formatCognitoAuthError(error, 'Unable to create account right now. Please try again.', 'register')
      );
    }
  } finally {
    passwordInputs.forEach((input) => {
      input.value = '';
      input.classList.remove('is-valid');
    });
    setButtonLoading(submitBtn, false);
  }
}
