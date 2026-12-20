/**
 * Secret Santa, Sorted — Shared Frontend Core & UI Utilities
 * Handles responsive mobile navigation, scroll-spy active links,
 * scroll-reveal animations, footer year, and shared form/toast helpers.
 */

'use strict';

const EMAIL_VALIDATION_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
let sharedToastTimer = null;

/**
 * Shared UI helpers exposed globally for page-specific scripts (auth, dashboard, wishlist).
 */
window.SantaUI = {
  /**
   * Validates an email address format.
   * @param {string} value
   * @returns {boolean}
   */
  isValidEmail(value) {
    return EMAIL_VALIDATION_PATTERN.test(String(value || '').trim());
  },

  /**
   * Escapes HTML special characters before inserting dynamic text into templates.
   * @param {string} value
   * @returns {string}
   */
  escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  /**
   * Displays an inline error message and invalid state on a form field.
   * @param {HTMLElement|null} input
   * @param {HTMLElement|null} errorEl
   * @param {string} message
   * @returns {boolean}
   */
  setFieldError(input, errorEl, message) {
    if (!input) return false;
    input.classList.add('is-invalid');
    input.classList.remove('is-valid');
    input.setAttribute('aria-invalid', 'true');

    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    return false;
  },

  /**
   * Clears a form field's error state and optionally marks it valid.
   * @param {HTMLElement|null} input
   * @param {HTMLElement|null} errorEl
   * @param {boolean} [markValid=false]
   * @returns {boolean}
   */
  clearFieldError(input, errorEl, markValid = false) {
    if (!input) return true;
    input.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
    input.classList.toggle('is-valid', markValid);

    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
    return true;
  },

  /**
   * Displays a top-level form alert banner with an optional follow-up link.
   * @param {HTMLElement|null} alertEl
   * @param {'error'|'success'|'info'} type
   * @param {string} message
   * @param {{ label: string, href: string }|null} [actionLink=null]
   */
  showFormAlert(alertEl, type, message, actionLink = null) {
    if (!alertEl) return;
    alertEl.className = `form-alert is-${type}`;
    alertEl.textContent = message;

    if (actionLink && actionLink.href && actionLink.label) {
      const linkEl = document.createElement('a');
      linkEl.className = 'form-alert-link';
      linkEl.href = actionLink.href;
      linkEl.textContent = actionLink.label;
      alertEl.appendChild(linkEl);
    }

    alertEl.hidden = false;
  },

  /**
   * Hides and clears a top-level form alert banner.
   * @param {HTMLElement|null} alertEl
   */
  hideFormAlert(alertEl) {
    if (!alertEl) return;
    alertEl.hidden = true;
    alertEl.textContent = '';
  },

  /**
   * Toggles a button's async loading spinner and disabled state.
   * Restores the original label once loading ends.
   * @param {HTMLButtonElement|null} button
   * @param {boolean} isLoading
   * @param {string} [loadingText='Loading...']
   */
  setButtonLoading(button, isLoading, loadingText = 'Loading...') {
    if (!button) return;

    if (isLoading) {
      if (!button.classList.contains('is-loading')) {
        button.dataset.originalLabel = button.textContent.trim();
        if (typeof button.innerHTML === 'string') {
          button.dataset.originalHtml = button.innerHTML;
        }
      }
      button.classList.add('is-loading');
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = loadingText;
    } else {
      button.classList.remove('is-loading');
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (button.dataset.originalHtml !== undefined) {
        button.innerHTML = button.dataset.originalHtml;
        delete button.dataset.originalHtml;
        delete button.dataset.originalLabel;
      } else if (button.dataset.originalLabel) {
        button.textContent = button.dataset.originalLabel;
        delete button.dataset.originalLabel;
      }
    }
  },

  /**
   * Displays a transient toast notification in the bottom-right corner.
   * @param {string} message
   */
  showToast(message) {
    const toastEl = document.getElementById('toast');
    if (!toastEl) return;

    toastEl.textContent = message;
    toastEl.hidden = false;

    clearTimeout(sharedToastTimer);
    sharedToastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 3500);
  },

  /**
   * Injects a lightweight, non-blocking sitewide winter snowfall layer while
   * honoring `prefers-reduced-motion` accessibility settings.
   */
  initWinterSnowfall() {
    if (!document || !document.body) return;
    if (document.getElementById('winter-snowfall-layer')) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) return;

    const layer = document.createElement('div');
    layer.id = 'winter-snowfall-layer';
    layer.className = 'site-snowfall';
    layer.setAttribute('aria-hidden', 'true');

    const isNarrow = typeof window !== 'undefined' && Number(window.innerWidth || 1280) <= 640;
    const flakeCount = isNarrow ? 12 : 22;

    for (let i = 0; i < flakeCount; i++) {
      const flake = document.createElement('span');
      flake.className = 'winter-flake';
      const leftPct = Math.round(((i + 0.5) / flakeCount) * 96 + (i % 3) * 1.1);
      const sizePx = 4 + (i % 5); // 4px - 8px
      const durationSec = 10 + (i % 7) * 1.3; // 10s - 17.8s
      const delaySec = -((i * 1.45) % durationSec);
      const driftPx = ((i % 2 === 0 ? 1 : -1) * (8 + (i % 4) * 4));
      const opacity = (0.45 + (i % 4) * 0.08).toFixed(2);

      flake.style.left = `${Math.min(98, leftPct)}%`;
      flake.style.width = `${sizePx}px`;
      flake.style.height = `${sizePx}px`;
      flake.style.opacity = opacity;
      flake.style.animationDuration = `${durationSec.toFixed(1)}s`;
      flake.style.animationDelay = `${delaySec.toFixed(2)}s`;
      if (flake.style && typeof flake.style.setProperty === 'function') {
        flake.style.setProperty('--flake-drift', `${driftPx}px`);
      }

      layer.appendChild(flake);
    }

    document.body.insertBefore(layer, document.body.firstChild || null);
  }
};

document.addEventListener('DOMContentLoaded', () => {
  window.SantaUI.initWinterSnowfall();
  initMobileNav();
  initHeaderScrollState();
  initActiveSectionHighlight();
  initScrollReveal();
  updateFooterYear();
  initPublicAuthState();
});

/**
 * Toggles the mobile navigation drawer and syncs ARIA state.
 */
function initMobileNav() {
  const navToggle = document.getElementById('nav-toggle');
  const primaryNav = document.getElementById('primary-nav');

  if (!navToggle || !primaryNav) return;

  const closeMenu = () => {
    primaryNav.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
  };

  navToggle.addEventListener('click', () => {
    const isOpen = primaryNav.classList.toggle('is-open');
    navToggle.setAttribute('aria-expanded', String(isOpen));
  });

  primaryNav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', closeMenu);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && primaryNav.classList.contains('is-open')) {
      closeMenu();
      navToggle.focus();
    }
  });
}

/**
 * Adds a subtle shadow to the sticky header once the user scrolls.
 */
function initHeaderScrollState() {
  const header = document.getElementById('site-header');
  if (!header) return;

  const syncHeader = () => {
    header.classList.toggle('is-scrolled', window.scrollY > 12);
  };

  syncHeader();
  window.addEventListener('scroll', syncHeader, { passive: true });
}

/**
 * Highlights the active navigation link (Home, About, Features) while scrolling.
 */
function initActiveSectionHighlight() {
  const navLinks = document.querySelectorAll('.nav-link[data-nav-section]');
  const sections = ['home', 'features', 'how-it-works', 'about']
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  if (navLinks.length === 0 || sections.length === 0) return;

  const setActiveLink = (sectionId) => {
    navLinks.forEach((link) => {
      const matches = link.getAttribute('data-nav-section') === sectionId;
      link.classList.toggle('is-active', matches);
    });
  };

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          setActiveLink(entry.target.id);
        }
      });
    },
    {
      rootMargin: '-35% 0px -50% 0px',
      threshold: 0.05
    }
  );

  sections.forEach((section) => observer.observe(section));
}

/**
 * Reveals cards and section headers smoothly as they enter the viewport.
 */
function initScrollReveal() {
  const revealTargets = document.querySelectorAll('.reveal-on-scroll');
  if (revealTargets.length === 0) return;

  if (!('IntersectionObserver' in window)) {
    revealTargets.forEach((el) => el.classList.add('is-visible'));
    return;
  }

  const observer = new IntersectionObserver(
    (entries, obs) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    },
    {
      threshold: 0.12,
      rootMargin: '0px 0px -40px 0px'
    }
  );

  revealTargets.forEach((el) => observer.observe(el));
}

/**
 * Sets the current copyright year in the footer.
 */
function updateFooterYear() {
  const yearEl = document.getElementById('current-year');
  if (yearEl) {
    yearEl.textContent = String(new Date().getFullYear());
  }
}

/**
 * Syncs public navigation (index.html, login.html, register.html) with the active Cognito session.
 */
async function initPublicAuthState() {
  if (document.body.classList.contains('dashboard-page') || !window.SantaApi) {
    return;
  }

  let session = null;

  if (typeof window.SantaApi.getAuthSession === 'function') {
    session = await window.SantaApi.getAuthSession();
  }

  syncPublicNavbarAuthState(session);
}

/**
 * Updates #primary-nav login/register links and homepage CTAs for signed-in users.
 * @param {any|null} session
 */
function syncPublicNavbarAuthState(session) {
  const navList = document.querySelector('#primary-nav .nav-list');
  if (!navList) return;

  const isAuthPage =
    document.body.classList.contains('auth-page') ||
    Boolean(document.getElementById('login-form') || document.getElementById('register-form'));

  if (session && session.user) {
    const loginLinkItem = navList.querySelector('a[href="login.html"]')?.closest('li');
    const registerLinkItem = navList.querySelector('a[href="register.html"]')?.closest('li');
    if (loginLinkItem) loginLinkItem.remove();
    if (registerLinkItem) registerLinkItem.remove();

    const displayLabel = session.user.email || session.user.name || 'Signed in';

    if (!document.getElementById('nav-user-email')) {
      const emailLi = document.createElement('li');
      const emailSpan = document.createElement('span');
      emailSpan.id = 'nav-user-email';
      emailSpan.className = 'nav-user-email';
      emailSpan.title = displayLabel;
      emailSpan.textContent = displayLabel;
      emailLi.appendChild(emailSpan);

      const dashLi = document.createElement('li');
      const dashLink = document.createElement('a');
      dashLink.href = 'dashboard.html';
      dashLink.className = 'nav-link nav-link-auth';
      dashLink.textContent = 'Dashboard';
      dashLi.appendChild(dashLink);

      const logoutLi = document.createElement('li');
      const logoutBtn = document.createElement('button');
      logoutBtn.type = 'button';
      logoutBtn.id = 'nav-logout-btn';
      logoutBtn.className = 'btn btn-primary btn-sm';
      logoutBtn.textContent = 'Logout';
      logoutBtn.addEventListener('click', async () => {
        window.SantaUI.setButtonLoading(logoutBtn, true, 'Signing Out...');
        try {
          await window.SantaApi.signOutUser();
        } catch (err) {
          window.SantaUI.setButtonLoading(logoutBtn, false);
          window.SantaUI.showToast((err && err.message) || 'Unable to sign out.');
        }
      });
      logoutLi.appendChild(logoutBtn);

      navList.appendChild(emailLi);
      navList.appendChild(dashLi);
      navList.appendChild(logoutLi);
    }

    if (!isAuthPage) {
      document
        .querySelectorAll('.hero-actions a[href="register.html"], .cta-actions a[href="register.html"], .about-actions a[href="register.html"]')
        .forEach((cta) => {
          cta.href = 'dashboard.html';
          cta.textContent = 'Open Dashboard';
        });
    }
  }
}
