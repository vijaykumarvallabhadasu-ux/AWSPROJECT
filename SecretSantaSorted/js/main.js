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
    return String(value)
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
      if (!button.dataset.originalLabel) {
        button.dataset.originalLabel = button.textContent.trim();
      }
      button.classList.add('is-loading');
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = loadingText;
    } else {
      button.classList.remove('is-loading');
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (button.dataset.originalLabel) {
        button.textContent = button.dataset.originalLabel;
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
  }
};

document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  initHeaderScrollState();
  initActiveSectionHighlight();
  initScrollReveal();
  updateFooterYear();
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
  const sections = ['home', 'about', 'features']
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
