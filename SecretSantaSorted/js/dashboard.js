/**
 * Secret Santa, Sorted — Dashboard, Event Management, Assignment & Profile Script
 * Integrates with Amazon Cognito PKCE authentication and backend REST endpoints
 * for genuine event, participant, assignment, and profile persistence.
 */

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  initDashboard();
});

if (typeof window.addEventListener === 'function') {
  window.addEventListener('pageshow', (event) => {
    if (event && event.persisted) {
      return enforceAuthenticatedPage();
    }
  });
}

let dashboardEvents = [];
let activeFilter = 'all';
let selectedManagedEventId = '';
let currentProfileState = null;

/**
 * Protects authenticated pages (dashboard, event, wishlist, result, profile),
 * syncs the logged-in user's email/initials, and wires Cognito logout.
 * @returns {Promise<any|null>}
 */
async function enforceAuthenticatedPage() {
  if (!window.SantaApi || typeof window.SantaApi.getAuthSession !== 'function') {
    return null;
  }

  document.documentElement.style.visibility = 'hidden';

  const session = await window.SantaApi.getAuthSession();
  if (!session || !session.user) {
    const expired =
      typeof window.SantaApi.consumeSessionExpiredFlag === 'function' &&
      window.SantaApi.consumeSessionExpiredFlag();
    const pageName = window.location.pathname.split('/').pop() || 'dashboard.html';
    const currentPage = `${pageName}${window.location.search || ''}${window.location.hash || ''}`;
    const params = new URLSearchParams({
      reason: expired ? 'session_expired' : 'auth_required',
      next: currentPage
    });
    window.location.replace(`login.html?${params.toString()}`);
    return null;
  }

  document.documentElement.style.visibility = '';
  syncAuthenticatedDashboardUser(session.user);
  wireLogoutConfirmAction();
  return session;
}

/**
 * Displays the authenticated user's name, email, and initials in the dashboard shell.
 * @param {{ sub?: string, email?: string, name?: string }} user
 */
function syncAuthenticatedDashboardUser(user) {
  const displayName = user.name || user.email || 'Secret Santa Member';
  const displayEmail = user.email || '';
  const initials = getInitials(displayName);

  document.querySelectorAll('.sidebar-user-name').forEach((el) => {
    el.textContent = displayName;
  });
  document.querySelectorAll('.sidebar-user-role').forEach((el) => {
    if (displayEmail) {
      el.textContent = displayEmail;
      el.title = displayEmail;
    }
  });
  document.querySelectorAll('.mobile-topbar .user-avatar, .sidebar-profile .user-avatar').forEach((el) => {
    el.textContent = initials;
  });
}

/**
 * Wires the logout confirmation modal button across all authenticated pages to Cognito logout.
 */
function wireLogoutConfirmAction() {
  document.querySelectorAll('#logout-modal a[href="login.html"]').forEach((btn) => {
    if (btn.dataset.cognitoLogoutWired) return;
    btn.dataset.cognitoLogoutWired = 'true';
    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      btn.classList.add('is-loading');
      btn.textContent = 'Signing Out...';
      try {
        await window.SantaApi.signOutUser();
      } catch (error) {
        btn.classList.remove('is-loading');
        btn.textContent = 'Confirm Logout';
        showDashboardToast((error && error.message) || 'Unable to sign out right now.');
      }
    });
  });
}

/**
 * Normalizes a backend event object into unified frontend properties without losing fields.
 * @param {Record<string, any>} raw
 */
function normalizeBackendEvent(raw) {
  const eventId = raw.eventId || raw.id || '';
  const name = raw.name || raw.title || 'Untitled Exchange';
  const description = raw.description || raw.notes || '';
  const eventDate = raw.eventDate || raw.date || '';
  const exchangeDate = raw.exchangeDate || eventDate;
  const minBudget = Number(raw.minBudget !== undefined ? raw.minBudget : raw.budget || 0);
  const maxBudget = Number(raw.maxBudget !== undefined ? raw.maxBudget : minBudget);
  const rawStatus = String(raw.status || 'OPEN').toUpperCase();
  const isHost = String(raw.role || '').toUpperCase() === 'HOST';
  const roleLabel = isHost ? 'Host' : 'Joined';
  const isDrawn = rawStatus === 'DRAW_COMPLETED' || rawStatus === 'ASSIGNED';
  const displayStatus =
    rawStatus === 'COMPLETED' ? 'Completed' : isDrawn ? 'Upcoming' : 'Upcoming';
  const drawStatus = isDrawn
    ? 'Draw Completed'
    : rawStatus === 'COMPLETED'
      ? 'Exchanged'
      : 'Open for Invites';
  const participantsList = Array.isArray(raw.participants) ? raw.participants : [];
  const participantCount =
    participantsList.length > 0
      ? participantsList.length
      : Number(raw.participantCount !== undefined ? raw.participantCount : 1);

  return {
    id: eventId,
    eventId,
    name,
    title: name,
    description,
    notes: description,
    group: raw.group || 'Secret Santa Circle',
    role: roleLabel,
    rawRole: raw.role || 'PARTICIPANT',
    status: displayStatus,
    rawStatus,
    isDrawn,
    drawStatus,
    date: eventDate,
    eventDate,
    exchangeDate,
    minBudget,
    maxBudget,
    budget: maxBudget,
    maxParticipants: Number(raw.maxParticipants || 50),
    participantCount,
    participants: participantsList,
    location: raw.location || 'To be announced',
    rawLocation: typeof raw.location === 'string' ? raw.location.trim() : '',
    organizerId: raw.organizerId || '',
    organizer: raw.organizerName || 'Organizer',
    hostName: raw.organizerName || 'Organizer',
    inviteCode: raw.inviteCode || '',
    wishlistReady: Boolean(raw.wishlistReady)
  };
}

/**
 * Extracts events array from GET /events payload (`{ events: [...] }`).
 * @param {any} response
 */
function extractEventsFromResponse(response) {
  const payload = response && response.data;
  const list =
    payload && Array.isArray(payload.events)
      ? payload.events
      : Array.isArray(payload)
        ? payload
        : [];
  return list.map(normalizeBackendEvent);
}

/**
 * Initializes all dashboard modules on the active page.
 */
async function initDashboard() {
  const session = await enforceAuthenticatedPage();
  if (!session) return;

  initSidebarNavigation();
  initModalDismissHandlers();

  if (document.getElementById('recent-events-grid')) {
    initEventFilters();
    initCreateEventModal();
    initJoinEventModal();
    await loadDashboardEvents();
  }

  if (document.getElementById('event-management-form')) {
    await initEventManagementPage();
  }

  if (document.getElementById('assignment-reveal-stage')) {
    await initResultAssignmentPage();
  }

  if (document.getElementById('profile-form')) {
    await initProfilePage(session.user);
  }
}

/**
 * Fetches real events from GET /events and updates statistics, cards, and spotlight.
 */
async function loadDashboardEvents() {
  const gridEl = document.getElementById('recent-events-grid');
  const upcomingEl = document.getElementById('upcoming-exchange-card');

  if (gridEl) {
    gridEl.innerHTML = '<p class="events-empty">Loading your Secret Santa events...</p>';
  }
  if (upcomingEl) {
    upcomingEl.innerHTML = '<p class="upcoming-desc">Loading upcoming exchange...</p>';
  }

  try {
    const response = await window.SantaApi.fetchEvents();
    dashboardEvents = extractEventsFromResponse(response);
    renderDashboard();
  } catch (error) {
    dashboardEvents = [];
    updateStatistics();
    const message = (error && error.message) || 'Unable to load your events from the server.';
    if (gridEl) {
      gridEl.innerHTML = `<p class="events-empty">${escapeHtml(message)}</p>`;
    }
    if (upcomingEl) {
      upcomingEl.innerHTML = `<p class="upcoming-desc">${escapeHtml(message)}</p>`;
    }
    showDashboardToast(message);
  }
}

/**
 * Re-renders statistics, Recent Events cards, and the Upcoming Gift Exchange spotlight.
 */
function renderDashboard() {
  updateStatistics();
  renderRecentEvents();
  renderUpcomingExchange();
}

/**
 * Updates the three statistic cards from the current events list.
 */
function updateStatistics() {
  const totalEl = document.getElementById('stat-total-events');
  const joinedEl = document.getElementById('stat-joined-events');
  const upcomingEl = document.getElementById('stat-upcoming-events');

  const totalCount = dashboardEvents.length;
  const joinedCount = dashboardEvents.filter((evt) => evt.role === 'Joined').length;
  const upcomingCount = dashboardEvents.filter((evt) => evt.status === 'Upcoming').length;

  if (totalEl) totalEl.textContent = String(totalCount);
  if (joinedEl) joinedEl.textContent = String(joinedCount);
  if (upcomingEl) upcomingEl.textContent = String(upcomingCount);
}

/**
 * Renders the Recent Events grid based on the selected filter pill.
 */
function renderRecentEvents() {
  const gridEl = document.getElementById('recent-events-grid');
  if (!gridEl) return;

  const filtered = dashboardEvents.filter((evt) => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'Upcoming') return evt.status === 'Upcoming';
    return evt.role === activeFilter;
  });

  gridEl.innerHTML = '';

  if (filtered.length === 0) {
    const emptyEl = document.createElement('p');
    emptyEl.className = 'events-empty';
    emptyEl.textContent =
      dashboardEvents.length === 0
        ? 'You do not have any events yet. Create an exchange or join with an invite code!'
        : 'No events match this filter yet.';
    gridEl.appendChild(emptyEl);
    return;
  }

  filtered.forEach((evt) => {
    const card = document.createElement('article');
    card.className = 'event-card';

    const roleClass = evt.role === 'Host' ? 'role-host' : 'role-joined';
    const budgetText =
      evt.minBudget && evt.maxBudget && evt.minBudget !== evt.maxBudget
        ? `$${evt.minBudget}–$${evt.maxBudget}`
        : `$${evt.budget}`;

    card.innerHTML = `
      <div>
        <div class="event-card-top">
          <span class="event-role ${roleClass}">${escapeHtml(evt.role)}</span>
          <span class="event-status">${escapeHtml(evt.drawStatus)}</span>
        </div>
        <h3 class="event-title">${escapeHtml(evt.title)}</h3>
        <p class="event-group">${escapeHtml(evt.group)} &bull; Host: ${escapeHtml(evt.hostName)}</p>
      </div>
      <div>
        <div class="event-meta-list">
          <div>
            <span>Date</span>
            <strong>${escapeHtml(formatShortDate(evt.date))}</strong>
          </div>
          <div>
            <span>Budget</span>
            <strong>${escapeHtml(budgetText)}</strong>
          </div>
          <div>
            <span>Elves</span>
            <strong>${escapeHtml(String(evt.participantCount))}</strong>
          </div>
        </div>
        <button type="button" class="event-card-btn" data-view-event="${escapeHtml(evt.eventId)}">
          View Details
        </button>
      </div>
    `;

    gridEl.appendChild(card);
  });

  gridEl.querySelectorAll('[data-view-event]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const eventId = btn.getAttribute('data-view-event');
      openEventDetailsModal(eventId);
    });
  });
}

/**
 * Renders the nearest upcoming gift exchange in the spotlight card.
 */
function renderUpcomingExchange() {
  const container = document.getElementById('upcoming-exchange-card');
  if (!container) return;

  const upcomingList = dashboardEvents
    .filter((evt) => evt.status === 'Upcoming')
    .sort((a, b) => String(a.exchangeDate || '').localeCompare(String(b.exchangeDate || '')));

  if (upcomingList.length === 0) {
    container.innerHTML = `
      <p class="upcoming-desc">You have no upcoming gift exchanges scheduled yet. Create or join an event to get started!</p>
    `;
    return;
  }

  const nextEvent = upcomingList[0];
  const daysAway = getDaysUntil(nextEvent.exchangeDate);
  const countdownText =
    daysAway > 0 ? `${daysAway} day${daysAway === 1 ? '' : 's'} remaining` : 'Exchange Day';
  const budgetText =
    nextEvent.minBudget && nextEvent.maxBudget && nextEvent.minBudget !== nextEvent.maxBudget
      ? `$${nextEvent.minBudget} – $${nextEvent.maxBudget}`
      : `$${nextEvent.budget}`;

  container.innerHTML = `
    <span class="upcoming-countdown">&#10052; ${escapeHtml(countdownText)}</span>
    <h3 class="upcoming-name">${escapeHtml(nextEvent.title)}</h3>
    <p class="upcoming-desc">${escapeHtml(nextEvent.notes || 'Ready for Secret Santa gift ideas.')}</p>

    <div class="upcoming-details">
      <div class="upcoming-row">
        <span>Exchange Date</span>
        <strong>${escapeHtml(formatLongDate(nextEvent.exchangeDate))}</strong>
      </div>
      <div class="upcoming-row">
        <span>Gift Budget</span>
        <strong>${escapeHtml(budgetText)}</strong>
      </div>
      <div class="upcoming-row">
        <span>Draw Status</span>
        <strong>${escapeHtml(nextEvent.drawStatus)}</strong>
      </div>
      ${nextEvent.inviteCode
      ? `<div class="upcoming-row"><span>Invite Code</span><strong>${escapeHtml(nextEvent.inviteCode)}</strong></div>`
      : ''
    }
    </div>

    <div class="upcoming-checklist">
      <div class="checklist-item">
        <span class="check-dot" aria-hidden="true"></span>
        <span>Event active (${escapeHtml(String(nextEvent.participantCount))} participant${nextEvent.participantCount === 1 ? '' : 's'})</span>
      </div>
    </div>

    <div class="upcoming-actions">
      <button type="button" class="btn btn-green btn-sm" id="spotlight-details-btn">Event Details</button>
      <a href="wishlist.html?eventId=${encodeURIComponent(nextEvent.eventId)}" class="btn btn-outline-dark btn-sm">Update Wishlist</a>
    </div>
  `;

  const detailsBtn = document.getElementById('spotlight-details-btn');
  if (detailsBtn) {
    detailsBtn.addEventListener('click', () => openEventDetailsModal(nextEvent.eventId));
  }
}

/**
 * Handles sidebar navigation, mobile drawer toggle, and action triggers.
 */
function initSidebarNavigation() {
  const sidebar = document.getElementById('dashboard-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const openBtn = document.getElementById('sidebar-toggle');
  const closeBtn = document.getElementById('sidebar-close');
  const actionLinks = document.querySelectorAll('[data-sidebar-action]');

  const closeSidebar = () => {
    if (!sidebar) return;
    sidebar.classList.remove('is-open');
    if (backdrop) backdrop.hidden = true;
    if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  };

  const openSidebar = () => {
    if (!sidebar) return;
    sidebar.classList.add('is-open');
    if (backdrop) backdrop.hidden = false;
    if (openBtn) openBtn.setAttribute('aria-expanded', 'true');
  };

  if (openBtn) openBtn.addEventListener('click', openSidebar);
  if (closeBtn) closeBtn.addEventListener('click', closeSidebar);
  if (backdrop) backdrop.addEventListener('click', closeSidebar);

  const setActiveNav = (activeAction) => {
    document.querySelectorAll('.sidebar-link[data-sidebar-action]').forEach((el) => {
      const action = el.getAttribute('data-sidebar-action');
      if (action === 'dashboard' || action === 'events') {
        el.classList.toggle('is-active', action === activeAction);
      }
    });
  };

  actionLinks.forEach((item) => {
    item.addEventListener('click', () => {
      const action = item.getAttribute('data-sidebar-action');
      closeSidebar();

      if (action === 'dashboard') {
        setActiveNav('dashboard');
      } else if (action === 'events') {
        setActiveNav('events');
      } else if (action === 'create-event') {
        openModal('create-event-modal');
      } else if (action === 'join-event') {
        openModal('join-event-modal');
      } else if (action === 'logout') {
        openModal('logout-modal');
      }
    });
  });
}

/**
 * Sets up event filter pill clicks in the Recent Events section.
 */
function initEventFilters() {
  const pills = document.querySelectorAll('.filter-pill[data-event-filter]');
  pills.forEach((pill) => {
    pill.addEventListener('click', () => {
      activeFilter = pill.getAttribute('data-event-filter') || 'all';
      pills.forEach((btn) => btn.classList.toggle('is-active', btn === pill));
      renderRecentEvents();
    });
  });
}

/**
 * Initializes the Create Event button and modal form submission (real persistence only).
 */
function initCreateEventModal() {
  const openBtn = document.getElementById('open-create-event-btn');
  const form = document.getElementById('create-event-form');
  const dateInput = document.getElementById('event-date');
  const errorEl = document.getElementById('create-event-error');

  if (dateInput && !dateInput.value) {
    dateInput.value = '2026-12-25';
  }

  if (openBtn) {
    openBtn.addEventListener('click', () => openModal('create-event-modal'));
  }

  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (errorEl) errorEl.hidden = true;

    const name = document.getElementById('event-name').value.trim();
    const date = document.getElementById('event-date').value;
    const budget = Number(document.getElementById('event-budget').value);
    const group = document.getElementById('event-group').value;
    const notes = document.getElementById('event-notes').value.trim();

    if (!name || name.length < 3 || !date || !Number.isFinite(budget) || budget < 5) {
      if (errorEl) {
        errorEl.textContent =
          'Please enter an event name (3+ characters), valid date, and budget of at least $5.';
        errorEl.hidden = false;
      }
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    window.SantaUI.setButtonLoading(submitBtn, true, 'Creating...');

    try {
      const apiResult = await window.SantaApi.createEvent({
        name,
        title: name,
        eventDate: date,
        exchangeDate: date,
        minBudget: budget,
        maxBudget: budget,
        group,
        description: notes
      });

      const createdRaw =
        apiResult && apiResult.data && (apiResult.data.event || apiResult.data);
      if (!createdRaw || !createdRaw.eventId) {
        throw new Error('Unexpected response from server when creating event.');
      }

      const createdEvent = normalizeBackendEvent(createdRaw);
      activeFilter = 'all';
      document.querySelectorAll('.filter-pill').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-event-filter') === 'all');
      });

      await loadDashboardEvents();
      form.reset();
      if (dateInput) dateInput.value = '2026-12-25';
      closeModal('create-event-modal');
      showDashboardToast(
        createdEvent.inviteCode
          ? `"${createdEvent.title}" created! Invite code: ${createdEvent.inviteCode}`
          : `"${createdEvent.title}" created!`
      );
    } catch (error) {
      if (errorEl) {
        errorEl.textContent = (error && error.message) || 'Unable to create event. Please try again.';
        errorEl.hidden = false;
      }
    } finally {
      window.SantaUI.setButtonLoading(submitBtn, false);
    }
  });
}

/**
 * Initializes the Join Event button and modal form submission (real persistence only).
 */
function initJoinEventModal() {
  const openBtn = document.getElementById('open-join-event-btn');
  const form = document.getElementById('join-event-form');
  const errorEl = document.getElementById('join-event-error');

  if (openBtn) {
    openBtn.addEventListener('click', () => openModal('join-event-modal'));
  }

  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (errorEl) errorEl.hidden = true;

    const codeInput = document.getElementById('invite-code');
    const code = codeInput.value.trim().toUpperCase();

    if (code.length < 4) {
      if (errorEl) {
        errorEl.textContent = 'Please enter a valid invite code (at least 4 characters).';
        errorEl.hidden = false;
      }
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    window.SantaUI.setButtonLoading(submitBtn, true, 'Joining...');

    try {
      const apiResult = await window.SantaApi.joinEvent({ inviteCode: code });
      const joinedRaw =
        apiResult && apiResult.data && (apiResult.data.event || apiResult.data);
      if (!joinedRaw || !joinedRaw.eventId) {
        throw new Error('Unexpected response from server when joining event.');
      }

      const joinedEvent = normalizeBackendEvent(joinedRaw);
      await loadDashboardEvents();
      form.reset();
      closeModal('join-event-modal');
      showDashboardToast(`Joined "${joinedEvent.title}"!`);
    } catch (error) {
      if (errorEl) {
        errorEl.textContent =
          (error && error.message) || 'Could not join event. Check your invite code.';
        errorEl.hidden = false;
      }
    } finally {
      window.SantaUI.setButtonLoading(submitBtn, false);
    }
  });
}

/**
 * Opens the Event Details modal populated with live data from GET /events/:eventId.
 * @param {string|null} eventId
 */
async function openEventDetailsModal(eventId) {
  if (!eventId) return;

  const eyebrowEl = document.getElementById('details-modal-eyebrow');
  const titleEl = document.getElementById('details-modal-title');
  const bodyEl = document.getElementById('details-modal-body');
  const openFullLink = document.querySelector('#event-details-modal a[href^="event.html"]');

  if (eyebrowEl) eyebrowEl.textContent = 'Loading...';
  if (titleEl) titleEl.textContent = 'Event Details';
  if (bodyEl) bodyEl.innerHTML = '<p>Loading event details from server...</p>';
  if (openFullLink) openFullLink.href = `event.html?eventId=${encodeURIComponent(eventId)}`;

  openModal('event-details-modal');

  try {
    const apiResult = await window.SantaApi.getEventDetails(eventId);
    const raw = apiResult && apiResult.data && (apiResult.data.event || apiResult.data);
    if (!raw || !raw.eventId) {
      throw new Error('Event details could not be retrieved.');
    }

    const evt = normalizeBackendEvent(raw);
    const budgetText =
      evt.minBudget !== evt.maxBudget ? `$${evt.minBudget} – $${evt.maxBudget}` : `$${evt.budget}`;

    if (eyebrowEl) eyebrowEl.textContent = `${evt.group} • ${evt.role}`;
    if (titleEl) titleEl.textContent = evt.title;
    if (bodyEl) {
      bodyEl.innerHTML = `
        <p>${escapeHtml(evt.notes || 'No event description added.')}</p>
        <div class="details-summary-box">
          <div class="upcoming-row"><span>Host</span><strong>${escapeHtml(evt.hostName)}</strong></div>
          <div class="upcoming-row"><span>Exchange Date</span><strong>${escapeHtml(formatLongDate(evt.exchangeDate))}</strong></div>
          <div class="upcoming-row"><span>Location</span><strong>${escapeHtml(evt.location)}</strong></div>
          <div class="upcoming-row"><span>Budget</span><strong>${escapeHtml(budgetText)}</strong></div>
          <div class="upcoming-row"><span>Participants</span><strong>${escapeHtml(String(evt.participantCount))} / ${escapeHtml(String(evt.maxParticipants))} Elves</strong></div>
          <div class="upcoming-row"><span>Draw Status</span><strong>${escapeHtml(evt.drawStatus)}</strong></div>
          ${evt.inviteCode
          ? `<div class="upcoming-row"><span>Invite Code</span><strong>${escapeHtml(evt.inviteCode)}</strong></div>`
          : ''
        }
        </div>
      `;
    }
  } catch (error) {
    const msg = (error && error.message) || 'Unable to load latest event details.';
    if (eyebrowEl) eyebrowEl.textContent = 'Error';
    if (bodyEl) bodyEl.innerHTML = `<p class="field-error">${escapeHtml(msg)}</p>`;
    showDashboardToast(msg);
  }
}

/**
 * Wires up modal close buttons, backdrop clicks, and Escape key handling.
 */
function initModalDismissHandlers() {
  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => {
      const modalId = el.getAttribute('data-close-modal');
      if (modalId) closeModal(modalId);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.modal:not([hidden])').forEach((modal) => {
        modal.hidden = true;
      });
    }
  });
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.hidden = false;

  const firstInput = modal.querySelector('input, select, button');
  if (firstInput) firstInput.focus();
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.hidden = true;
}

function showDashboardToast(message) {
  window.SantaUI.showToast(message);
}

function formatShortDate(isoDate) {
  if (!isoDate) return 'TBD';
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatLongDate(isoDate) {
  if (!isoDate) return 'TBD';
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function getDaysUntil(isoDate) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(target.getTime())) return 0;
  return Math.max(0, Math.ceil((target - today) / (1000 * 60 * 60 * 24)));
}

function escapeHtml(value) {
  return window.SantaUI.escapeHtml(value);
}

/* ==========================================================================
   Event Management Page Logic (event.html)
   ========================================================================== */

let managedEvents = [];

async function initEventManagementPage() {
  const form = document.getElementById('event-management-form');
  const cancelBtn = document.getElementById('cancel-event-form-btn');
  const alertEl = document.getElementById('event-form-alert');

  const fields = {
    name: document.getElementById('mgmt-event-name'),
    description: document.getElementById('mgmt-event-description'),
    eventDate: document.getElementById('mgmt-event-date'),
    exchangeDate: document.getElementById('mgmt-exchange-date'),
    minBudget: document.getElementById('mgmt-min-budget'),
    maxBudget: document.getElementById('mgmt-max-budget'),
    maxParticipants: document.getElementById('mgmt-max-participants'),
    location: document.getElementById('mgmt-event-location')
  };

  const errors = {
    name: document.getElementById('mgmt-event-name-error'),
    description: document.getElementById('mgmt-event-description-error'),
    eventDate: document.getElementById('mgmt-event-date-error'),
    exchangeDate: document.getElementById('mgmt-exchange-date-error'),
    minBudget: document.getElementById('mgmt-min-budget-error'),
    maxBudget: document.getElementById('mgmt-max-budget-error'),
    maxParticipants: document.getElementById('mgmt-max-participants-error'),
    location: document.getElementById('mgmt-event-location-error')
  };

  const { setFieldError, clearFieldError, showFormAlert, hideFormAlert } = window.SantaUI;

  const setManagedError = (key, message) => setFieldError(fields[key], errors[key], message);
  const clearManagedError = (key, markValid = false) =>
    clearFieldError(fields[key], errors[key], markValid);
  const showManagedAlert = (type, message) => showFormAlert(alertEl, type, message);
  const hideManagedAlert = () => hideFormAlert(alertEl);

  const validateForm = () => {
    let valid = true;

    const nameVal = fields.name.value.trim();
    if (!nameVal) {
      valid = setManagedError('name', 'Event name is required.') && valid;
    } else if (nameVal.length < 3) {
      valid = setManagedError('name', 'Event name must be at least 3 characters.') && valid;
    } else {
      clearManagedError('name', true);
    }

    const descVal = fields.description.value.trim();
    if (!descVal) {
      valid = setManagedError('description', 'Event description is required.') && valid;
    } else if (descVal.length < 10) {
      valid = setManagedError('description', 'Please enter at least 10 characters.') && valid;
    } else {
      clearManagedError('description', true);
    }

    if (!fields.eventDate.value) {
      valid = setManagedError('eventDate', 'Please select an event date.') && valid;
    } else {
      clearManagedError('eventDate', true);
    }

    if (!fields.exchangeDate.value) {
      valid = setManagedError('exchangeDate', 'Please select a gift exchange date.') && valid;
    } else {
      clearManagedError('exchangeDate', true);
    }

    const minVal = Number(fields.minBudget.value);
    const maxVal = Number(fields.maxBudget.value);

    if (!fields.minBudget.value || !Number.isFinite(minVal) || minVal < 1) {
      valid = setManagedError('minBudget', 'Enter a minimum budget of at least $1.') && valid;
    } else {
      clearManagedError('minBudget', true);
    }

    if (!fields.maxBudget.value || !Number.isFinite(maxVal) || maxVal < 1) {
      valid = setManagedError('maxBudget', 'Enter a maximum budget of at least $1.') && valid;
    } else if (Number.isFinite(minVal) && minVal >= 1 && maxVal < minVal) {
      valid =
        setManagedError('maxBudget', 'Maximum budget must be greater than or equal to minimum budget.') &&
        valid;
    } else {
      clearManagedError('maxBudget', true);
    }

    const participantsVal = Number(fields.maxParticipants.value);
    if (
      !fields.maxParticipants.value ||
      !Number.isInteger(participantsVal) ||
      participantsVal < 2 ||
      participantsVal > 500
    ) {
      valid =
        setManagedError('maxParticipants', 'Enter between 2 and 500 participants.') && valid;
    } else {
      clearManagedError('maxParticipants', true);
    }

    const locationVal = fields.location.value.trim();
    if (!locationVal) {
      valid = setManagedError('location', 'Event location is required.') && valid;
    } else {
      clearManagedError('location', true);
    }

    return valid;
  };

  Object.keys(fields).forEach((key) => {
    const input = fields[key];
    if (!input) return;
    input.addEventListener('input', () => {
      if (input.classList.contains('is-invalid')) {
        validateForm();
      }
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideManagedAlert();

    if (!validateForm()) {
      showManagedAlert('error', 'Please fix the highlighted fields before creating the event.');
      const firstInvalid = form.querySelector('.is-invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const payload = {
      name: fields.name.value.trim(),
      description: fields.description.value.trim(),
      eventDate: fields.eventDate.value,
      exchangeDate: fields.exchangeDate.value,
      minBudget: Number(fields.minBudget.value),
      maxBudget: Number(fields.maxBudget.value),
      maxParticipants: Number(fields.maxParticipants.value),
      location: fields.location.value.trim()
    };

    const submitBtn = form.querySelector('button[type="submit"]');
    window.SantaUI.setButtonLoading(submitBtn, true, 'Creating Event...');

    try {
      const apiResult = await window.SantaApi.createEvent(payload);
      const createdRaw =
        apiResult && apiResult.data && (apiResult.data.event || apiResult.data);
      if (!createdRaw || !createdRaw.eventId) {
        throw new Error('Unexpected response from server when creating event.');
      }

      const createdEvent = normalizeBackendEvent(createdRaw);
      selectedManagedEventId = createdEvent.eventId;
      await loadManagedEvents(createdEvent.eventId);

      form.reset();
      Object.keys(fields).forEach((key) => clearManagedError(key, false));
      showManagedAlert(
        'success',
        createdEvent.inviteCode
          ? `"${createdEvent.name}" saved! Share invite code: ${createdEvent.inviteCode}`
          : `"${createdEvent.name}" saved!`
      );
      showDashboardToast(`Event "${createdEvent.name}" created!`);
    } catch (error) {
      showManagedAlert('error', (error && error.message) || 'Unable to create event. Please try again.');
    } finally {
      window.SantaUI.setButtonLoading(submitBtn, false);
    }
  });

  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      form.reset();
      hideManagedAlert();
      Object.keys(fields).forEach((key) => clearManagedError(key, false));
      showDashboardToast('Event form cleared.');
    });
  }

  const urlParams = new URLSearchParams(window.location.search);
  initDrawConfirmationModal();
  initDropoutConfirmationModal();
  initEditEventModal();
  await loadManagedEvents(urlParams.get('eventId') || '');
}

let pendingEditEvent = null;
let isSubmittingEditEvent = false;

function setEditFieldError(input, errorEl, message) {
  if (!input) return false;
  input.classList.add('is-invalid');
  input.classList.remove('is-valid');
  input.setAttribute('aria-invalid', 'true');
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }
  return false;
}

function clearEditFieldError(input, errorEl, markValid = false) {
  if (!input) return true;
  input.classList.remove('is-invalid');
  input.removeAttribute('aria-invalid');
  input.classList.toggle('is-valid', markValid);
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
  return true;
}

function openEditEventModal(evt) {
  const form = document.getElementById('edit-event-form');
  const modal = document.getElementById('edit-event-modal');
  if (!form || !modal || !evt) return;

  pendingEditEvent = evt;
  const isLockedAfterDraw =
    evt.rawStatus === 'DRAW_COMPLETED' ||
    evt.rawStatus === 'ASSIGNED' ||
    evt.rawStatus === 'COMPLETED';

  const nameInput = document.getElementById('edit-event-name');
  const descInput = document.getElementById('edit-event-description');
  const eventDateInput = document.getElementById('edit-event-date');
  const exchangeDateInput = document.getElementById('edit-exchange-date');
  const minBudgetInput = document.getElementById('edit-min-budget');
  const maxBudgetInput = document.getElementById('edit-max-budget');
  const maxPartInput = document.getElementById('edit-max-participants');
  const locationInput = document.getElementById('edit-event-location');
  const lockNotice = document.getElementById('edit-draw-lock-notice');
  const alertEl = document.getElementById('edit-event-alert');

  if (alertEl) window.SantaUI.hideFormAlert(alertEl);
  if (lockNotice) lockNotice.hidden = !isLockedAfterDraw;

  if (nameInput) nameInput.value = evt.name || '';
  if (descInput) descInput.value = evt.description || '';
  if (eventDateInput) eventDateInput.value = evt.eventDate || '';
  if (exchangeDateInput) exchangeDateInput.value = evt.exchangeDate || evt.eventDate || '';
  if (minBudgetInput) minBudgetInput.value = String(evt.minBudget || '');
  if (maxBudgetInput) maxBudgetInput.value = String(evt.maxBudget || '');
  if (maxPartInput) {
    maxPartInput.value = String(evt.maxParticipants || 50);
    maxPartInput.min = String(Math.max(1, Number(evt.participantCount || 1)));
  }
  if (locationInput) {
    locationInput.value = evt.rawLocation !== undefined ? evt.rawLocation : evt.location || '';
  }

  [
    ['edit-event-name', 'edit-event-name-error', isLockedAfterDraw],
    ['edit-event-description', 'edit-event-description-error', false],
    ['edit-event-date', 'edit-event-date-error', isLockedAfterDraw],
    ['edit-exchange-date', 'edit-exchange-date-error', isLockedAfterDraw],
    ['edit-min-budget', 'edit-min-budget-error', isLockedAfterDraw],
    ['edit-max-budget', 'edit-max-budget-error', isLockedAfterDraw],
    ['edit-max-participants', 'edit-max-participants-error', isLockedAfterDraw],
    ['edit-event-location', 'edit-event-location-error', false]
  ].forEach(([inputId, errorId, locked]) => {
    const input = document.getElementById(inputId);
    const errEl = document.getElementById(errorId);
    clearEditFieldError(input, errEl, false);
    if (input) {
      input.disabled = Boolean(locked);
    }
  });

  openModal('edit-event-modal');
  if (isLockedAfterDraw && descInput) {
    descInput.focus();
  } else if (nameInput) {
    nameInput.focus();
  }
}

function initEditEventModal() {
  const form = document.getElementById('edit-event-form');
  if (!form || form.dataset.editModalWired) return;
  form.dataset.editModalWired = 'true';

  const nameInput = document.getElementById('edit-event-name');
  const descInput = document.getElementById('edit-event-description');
  const eventDateInput = document.getElementById('edit-event-date');
  const exchangeDateInput = document.getElementById('edit-exchange-date');
  const minBudgetInput = document.getElementById('edit-min-budget');
  const maxBudgetInput = document.getElementById('edit-max-budget');
  const maxPartInput = document.getElementById('edit-max-participants');
  const locationInput = document.getElementById('edit-event-location');

  const nameErr = document.getElementById('edit-event-name-error');
  const descErr = document.getElementById('edit-event-description-error');
  const eventDateErr = document.getElementById('edit-event-date-error');
  const exchangeDateErr = document.getElementById('edit-exchange-date-error');
  const minBudgetErr = document.getElementById('edit-min-budget-error');
  const maxBudgetErr = document.getElementById('edit-max-budget-error');
  const maxPartErr = document.getElementById('edit-max-participants-error');
  const locationErr = document.getElementById('edit-event-location-error');
  const alertEl = document.getElementById('edit-event-alert');
  const saveBtn = document.getElementById('save-edit-event-btn');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!pendingEditEvent || isSubmittingEditEvent) return;
    if (alertEl) window.SantaUI.hideFormAlert(alertEl);

    const evt = pendingEditEvent;
    const isLockedAfterDraw =
      evt.rawStatus === 'DRAW_COMPLETED' ||
      evt.rawStatus === 'ASSIGNED' ||
      evt.rawStatus === 'COMPLETED';
    const joinedCount = Number(evt.participantCount || 1);

    let isValid = true;
    const descVal = descInput ? descInput.value.trim() : '';
    const locVal = locationInput ? locationInput.value.trim() : '';

    if (!descVal || descVal.length < 3 || descVal.length > 1000) {
      isValid = setEditFieldError(
        descInput,
        descErr,
        'Event description must be between 3 and 1000 characters.'
      );
    } else {
      clearEditFieldError(descInput, descErr, true);
    }

    if (!locVal || locVal.length < 2 || locVal.length > 200) {
      isValid = setEditFieldError(
        locationInput,
        locationErr,
        'Event location must be between 2 and 200 characters.'
      );
    } else {
      clearEditFieldError(locationInput, locationErr, true);
    }

    let payload;
    if (isLockedAfterDraw) {
      payload = {
        description: descVal,
        location: locVal
      };
    } else {
      const nameVal = nameInput ? nameInput.value.trim() : '';
      const eventDateVal = eventDateInput ? eventDateInput.value : '';
      const exchangeDateVal = exchangeDateInput ? exchangeDateInput.value : '';
      const minBudgetVal = Number(minBudgetInput ? minBudgetInput.value : '');
      const maxBudgetVal = Number(maxBudgetInput ? maxBudgetInput.value : '');
      const maxPartVal = Number(maxPartInput ? maxPartInput.value : '');

      if (!nameVal || nameVal.length < 3 || nameVal.length > 120) {
        isValid = setEditFieldError(
          nameInput,
          nameErr,
          'Event name must be between 3 and 120 characters.'
        );
      } else {
        clearEditFieldError(nameInput, nameErr, true);
      }

      if (!eventDateVal || Number.isNaN(new Date(`${eventDateVal}T00:00:00Z`).getTime())) {
        isValid = setEditFieldError(eventDateInput, eventDateErr, 'Please enter a valid event date.');
      } else {
        clearEditFieldError(eventDateInput, eventDateErr, true);
      }

      if (!exchangeDateVal || Number.isNaN(new Date(`${exchangeDateVal}T00:00:00Z`).getTime())) {
        isValid = setEditFieldError(
          exchangeDateInput,
          exchangeDateErr,
          'Please enter a valid gift exchange date.'
        );
      } else if (eventDateVal && exchangeDateVal < eventDateVal) {
        isValid = setEditFieldError(
          exchangeDateInput,
          exchangeDateErr,
          'Gift exchange date must not be earlier than the event date.'
        );
      } else {
        clearEditFieldError(exchangeDateInput, exchangeDateErr, true);
      }

      if (!Number.isFinite(minBudgetVal) || minBudgetVal < 1 || minBudgetVal > 10000) {
        isValid = setEditFieldError(
          minBudgetInput,
          minBudgetErr,
          'Enter a minimum budget between $1 and $10,000.'
        );
      } else {
        clearEditFieldError(minBudgetInput, minBudgetErr, true);
      }

      if (!Number.isFinite(maxBudgetVal) || maxBudgetVal < 1 || maxBudgetVal > 10000) {
        isValid = setEditFieldError(
          maxBudgetInput,
          maxBudgetErr,
          'Enter a maximum budget between $1 and $10,000.'
        );
      } else if (Number.isFinite(minBudgetVal) && minBudgetVal > maxBudgetVal) {
        isValid = setEditFieldError(
          minBudgetInput,
          minBudgetErr,
          'Minimum gift budget cannot exceed maximum gift budget.'
        );
      } else {
        clearEditFieldError(maxBudgetInput, maxBudgetErr, true);
      }

      if (!Number.isInteger(maxPartVal) || maxPartVal < 1 || maxPartVal > 500) {
        isValid = setEditFieldError(
          maxPartInput,
          maxPartErr,
          'Enter a whole participant limit between 1 and 500.'
        );
      } else if (maxPartVal < joinedCount) {
        isValid = setEditFieldError(
          maxPartInput,
          maxPartErr,
          `Maximum participants cannot be less than joined participants (${joinedCount}).`
        );
      } else {
        clearEditFieldError(maxPartInput, maxPartErr, true);
      }

      payload = {
        name: nameVal,
        description: descVal,
        eventDate: eventDateVal,
        exchangeDate: exchangeDateVal,
        minBudget: minBudgetVal,
        maxBudget: maxBudgetVal,
        maxParticipants: maxPartVal,
        location: locVal
      };
    }

    if (!isValid) {
      if (alertEl) {
        window.SantaUI.showFormAlert(alertEl, 'error', 'Please fix the highlighted fields before saving.');
      }
      const firstInvalid = form.querySelector('.is-invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    isSubmittingEditEvent = true;
    window.SantaUI.setButtonLoading(saveBtn, true, 'Saving Changes...');

    try {
      await window.SantaApi.updateEvent(evt.eventId, payload);
      closeModal('edit-event-modal');
      const targetId = evt.eventId;
      pendingEditEvent = null;

      if (window.history && typeof window.history.replaceState === 'function') {
        const nextUrl = new URL(window.location.href || 'http://localhost/event.html');
        nextUrl.searchParams.set('eventId', targetId);
        window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
      }

      await loadManagedEvents(targetId);

      const drawAlertEl = document.getElementById('event-draw-alert');
      if (drawAlertEl) {
        window.SantaUI.showFormAlert(drawAlertEl, 'success', 'Event details updated successfully.');
      }
      showDashboardToast('Event details updated successfully!');
    } catch (error) {
      const msg = (error && error.message) || 'Unable to update event details right now.';
      if (alertEl) {
        window.SantaUI.showFormAlert(alertEl, 'error', msg);
      }
      showDashboardToast(msg);
    } finally {
      isSubmittingEditEvent = false;
      window.SantaUI.setButtonLoading(saveBtn, false);
    }
  });
}

let pendingDrawEventId = '';
let isSubmittingDraw = false;
let pendingDropoutTarget = null;
let isSubmittingDropout = false;
let restrictionsRenderToken = 0;
const restrictionsStateByEvent = new Map();

function getRestrictionsState(eventId) {
  if (!eventId) {
    return { status: 'error', rules: [], errorMessage: 'Missing eventId.' };
  }
  if (!restrictionsStateByEvent.has(eventId)) {
    restrictionsStateByEvent.set(eventId, { status: 'loading', rules: [], errorMessage: '' });
  }
  return restrictionsStateByEvent.get(eventId);
}

/**
 * Collapses server directional restriction records into UI-friendly entries,
 * grouping reciprocal pairs (A->B and B->A) into one `{ mutual: true }` rule.
 * @param {Array<{ giverId: string, excludedRecipientId: string, mutual?: boolean }>} rawList
 */
function collapseRestrictionsForUi(rawList) {
  if (!Array.isArray(rawList)) return [];
  const pairSet = new Set();
  rawList.forEach((entry) => {
    if (entry && entry.giverId && entry.excludedRecipientId) {
      pairSet.add(`${entry.giverId}#${entry.excludedRecipientId}`);
    }
  });

  const handled = new Set();
  const collapsed = [];

  rawList.forEach((entry) => {
    if (!entry || !entry.giverId || !entry.excludedRecipientId) return;
    const forwardKey = `${entry.giverId}#${entry.excludedRecipientId}`;
    const reverseKey = `${entry.excludedRecipientId}#${entry.giverId}`;
    if (handled.has(forwardKey)) return;

    const isMutual = Boolean(entry.mutual === true || pairSet.has(reverseKey));
    handled.add(forwardKey);
    if (isMutual) {
      handled.add(reverseKey);
    }

    collapsed.push({
      giverId: entry.giverId,
      excludedRecipientId: entry.excludedRecipientId,
      mutual: isMutual
    });
  });

  return collapsed;
}

function getParticipantDisplayName(person) {
  if (!person) return 'Participant';
  if (typeof person === 'string') return person;
  return person.name || person.email || person.userId || 'Participant';
}

function openDropoutConfirmModal(evt, participantId, participantName) {
  if (!evt || !participantId || participantId === evt.organizerId) return;

  const isDrawCompleted =
    evt.rawStatus === 'DRAW_COMPLETED' ||
    evt.rawStatus === 'ASSIGNED' ||
    evt.rawStatus === 'COMPLETED';

  pendingDropoutTarget = {
    eventId: evt.eventId,
    participantId,
    participantName,
    isDrawCompleted
  };

  const msgEl = document.getElementById('dropout-confirm-message');
  const warningEl = document.getElementById('dropout-postdraw-warning');
  const regenGroupEl = document.getElementById('dropout-regenerate-group');
  const regenCheckbox = document.getElementById('dropout-regenerate-checkbox');
  const reasonInput = document.getElementById('dropout-reason-input');

  if (msgEl) {
    msgEl.textContent = `Are you sure you want to remove ${participantName} from "${evt.name}"?`;
  }
  if (warningEl) warningEl.hidden = !isDrawCompleted;
  if (regenGroupEl) regenGroupEl.hidden = !isDrawCompleted;
  if (regenCheckbox) regenCheckbox.checked = true;
  if (reasonInput) reasonInput.value = '';

  openModal('dropout-confirm-modal');
}

function initDropoutConfirmationModal() {
  const modal = document.getElementById('dropout-confirm-modal');
  const confirmBtn = document.getElementById('confirm-dropout-btn');
  if (!modal || !confirmBtn || confirmBtn.dataset.dropoutModalWired) return;
  confirmBtn.dataset.dropoutModalWired = 'true';

  confirmBtn.addEventListener('click', async () => {
    if (!pendingDropoutTarget || isSubmittingDropout) return;

    const { eventId, participantId, isDrawCompleted } = pendingDropoutTarget;
    if (!eventId || !participantId) return;

    const regenCheckbox = document.getElementById('dropout-regenerate-checkbox');
    const reasonInput = document.getElementById('dropout-reason-input');
    const reason = reasonInput ? reasonInput.value.trim() : '';
    const regenerate = isDrawCompleted && regenCheckbox ? Boolean(regenCheckbox.checked) : true;

    isSubmittingDropout = true;
    window.SantaUI.setButtonLoading(confirmBtn, true, 'Removing...');

    try {
      const response = await window.SantaApi.dropoutParticipant(eventId, participantId, {
        reason,
        regenerate
      });
      const data = response && response.data ? response.data : {};

      closeModal('dropout-confirm-modal');
      pendingDropoutTarget = null;

      await loadManagedEvents(eventId);

      const drawAlertEl = document.getElementById('event-draw-alert');
      const okMsg = data.message || 'Participant removed from the event.';
      if (drawAlertEl) {
        window.SantaUI.showFormAlert(drawAlertEl, 'success', okMsg);
      }
      showDashboardToast(okMsg);
    } catch (error) {
      closeModal('dropout-confirm-modal');
      pendingDropoutTarget = null;

      const errMsg = (error && error.message) || 'Unable to remove participant right now.';
      await loadManagedEvents(eventId);

      const drawAlertEl = document.getElementById('event-draw-alert');
      if (drawAlertEl) {
        window.SantaUI.showFormAlert(drawAlertEl, 'error', errMsg);
      }
      showDashboardToast(errMsg);
    } finally {
      isSubmittingDropout = false;
      window.SantaUI.setButtonLoading(confirmBtn, false);
    }
  });
}

function renderRestrictionDraftItems(evt, activeParticipants) {
  const listEl = document.getElementById('restriction-draft-list');
  const addBtn = document.getElementById('add-restriction-btn');
  const saveBtn = document.getElementById('save-restrictions-btn');
  const clearBtn = document.getElementById('clear-restrictions-btn');
  if (!listEl) return;

  const state = getRestrictionsState(evt.eventId);
  const isLoaded = state.status === 'loaded';

  if (addBtn) addBtn.disabled = !isLoaded;
  if (saveBtn) saveBtn.disabled = !isLoaded;
  if (clearBtn) clearBtn.disabled = !isLoaded;

  if (state.status === 'loading') {
    listEl.innerHTML =
      '<p class="restrictions-empty-note" id="restrictions-loading-note">Loading saved restrictions...</p>';
    return;
  }

  if (state.status === 'error') {
    listEl.innerHTML = `
      <div class="restrictions-error-box">
        <p class="field-error">${escapeHtml(state.errorMessage || 'Unable to load saved restrictions.')}</p>
        <button type="button" id="retry-load-restrictions-btn" class="btn btn-outline-dark btn-sm">
          Retry Loading Restrictions
        </button>
      </div>
    `;
    const retryBtn = document.getElementById('retry-load-restrictions-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        loadOrganizerRestrictions(evt, activeParticipants, restrictionsRenderToken);
      });
    }
    return;
  }

  const drafts = state.rules;
  if (drafts.length === 0) {
    listEl.innerHTML =
      '<p class="restrictions-empty-note">No assignment restrictions saved for this event yet. Add a pair above to exclude them.</p>';
    return;
  }

  const nameById = new Map();
  activeParticipants.forEach((p) => {
    if (p && p.userId) {
      nameById.set(p.userId, getParticipantDisplayName(p));
    }
  });

  listEl.innerHTML = drafts
    .map((rule, index) => {
      const giverName = escapeHtml(nameById.get(rule.giverId) || rule.giverId);
      const excludedName = escapeHtml(nameById.get(rule.excludedRecipientId) || rule.excludedRecipientId);
      const relationText = rule.mutual
        ? `<strong>${giverName}</strong> &#8596; <strong>${excludedName}</strong> (Mutual)`
        : `<strong>${giverName}</strong> cannot gift <strong>${excludedName}</strong>`;
      return `
        <div class="restriction-rule-item">
          <span>${relationText}</span>
          <button
            type="button"
            class="restriction-rule-remove"
            data-remove-restriction-index="${index}"
            aria-label="Remove restriction"
          >
            Remove
          </button>
        </div>
      `;
    })
    .join('');

  if (typeof listEl.querySelectorAll === 'function') {
    listEl.querySelectorAll('[data-remove-restriction-index]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-remove-restriction-index'));
        if (Number.isInteger(idx) && idx >= 0 && idx < drafts.length) {
          drafts.splice(idx, 1);
          renderRestrictionDraftItems(evt, activeParticipants);
        }
      });
    });
  }
}

async function loadOrganizerRestrictions(evt, activeParticipants, expectedToken) {
  const alertEl = document.getElementById('restrictions-alert');
  if (!evt || !evt.eventId) return;

  if (alertEl) window.SantaUI.hideFormAlert(alertEl);
  restrictionsStateByEvent.set(evt.eventId, { status: 'loading', rules: [], errorMessage: '' });
  renderRestrictionDraftItems(evt, activeParticipants);

  try {
    if (!window.SantaApi || typeof window.SantaApi.getRestrictions !== 'function') {
      throw new Error('Restriction loading API is unavailable.');
    }

    const response = await window.SantaApi.getRestrictions(evt.eventId);
    if (expectedToken !== restrictionsRenderToken) return;

    const list = response && response.data ? response.data.restrictions : null;
    if (!Array.isArray(list)) {
      throw new Error('Unexpected server response when loading saved restrictions.');
    }

    restrictionsStateByEvent.set(evt.eventId, {
      status: 'loaded',
      rules: collapseRestrictionsForUi(list),
      errorMessage: ''
    });
    renderRestrictionDraftItems(evt, activeParticipants);
  } catch (error) {
    if (expectedToken !== restrictionsRenderToken) return;
    const errMsg = (error && error.message) || 'Unable to load saved restrictions right now.';
    restrictionsStateByEvent.set(evt.eventId, {
      status: 'error',
      rules: [],
      errorMessage: errMsg
    });
    renderRestrictionDraftItems(evt, activeParticipants);
    if (alertEl) {
      window.SantaUI.showFormAlert(alertEl, 'error', errMsg);
    }
  }
}

function bindRestrictionsControls(evt, activeParticipants, renderToken) {
  const giverSelect = document.getElementById('restriction-giver-select');
  const recipientSelect = document.getElementById('restriction-recipient-select');
  const mutualCheckbox = document.getElementById('restriction-mutual-checkbox');
  const addBtn = document.getElementById('add-restriction-btn');
  const saveBtn = document.getElementById('save-restrictions-btn');
  const clearBtn = document.getElementById('clear-restrictions-btn');
  const alertEl = document.getElementById('restrictions-alert');

  if (recipientSelect && recipientSelect.options && recipientSelect.options.length >= 2) {
    recipientSelect.selectedIndex = 1;
  }

  if (!addBtn || !saveBtn) return;

  loadOrganizerRestrictions(evt, activeParticipants, renderToken);

  addBtn.addEventListener('click', () => {
    if (alertEl) window.SantaUI.hideFormAlert(alertEl);
    const state = getRestrictionsState(evt.eventId);
    if (state.status !== 'loaded') {
      if (alertEl) {
        window.SantaUI.showFormAlert(
          alertEl,
          'error',
          'Wait for saved restrictions to finish loading before making changes.'
        );
      }
      return;
    }

    const giverId = giverSelect ? giverSelect.value : '';
    const excludedRecipientId = recipientSelect ? recipientSelect.value : '';
    const mutual = mutualCheckbox ? Boolean(mutualCheckbox.checked) : false;

    if (!giverId || !excludedRecipientId) {
      if (alertEl) {
        window.SantaUI.showFormAlert(
          alertEl,
          'error',
          'Please select both a giver and an excluded recipient.'
        );
      }
      return;
    }

    if (giverId === excludedRecipientId) {
      if (alertEl) {
        window.SantaUI.showFormAlert(
          alertEl,
          'error',
          'Self-exclusion is already enforced automatically. Choose two different participants.'
        );
      }
      return;
    }

    const drafts = state.rules;
    const duplicate = drafts.some(
      (r) =>
        (r.giverId === giverId && r.excludedRecipientId === excludedRecipientId) ||
        ((r.mutual || mutual) && r.giverId === excludedRecipientId && r.excludedRecipientId === giverId)
    );
    if (duplicate) {
      if (alertEl) {
        window.SantaUI.showFormAlert(alertEl, 'error', 'This restriction is already in your list.');
      }
      return;
    }

    drafts.push({ giverId, excludedRecipientId, mutual });
    renderRestrictionDraftItems(evt, activeParticipants);
  });

  saveBtn.addEventListener('click', async () => {
    if (alertEl) window.SantaUI.hideFormAlert(alertEl);
    const state = getRestrictionsState(evt.eventId);
    if (state.status !== 'loaded') {
      if (alertEl) {
        window.SantaUI.showFormAlert(
          alertEl,
          'error',
          'Saved restrictions could not be loaded yet. Retry loading before saving.'
        );
      }
      return;
    }

    const drafts = state.rules;
    window.SantaUI.setButtonLoading(saveBtn, true, 'Saving Restrictions...');
    try {
      const payload = drafts.map((r) => ({
        giverId: r.giverId,
        excludedRecipientId: r.excludedRecipientId,
        mutual: Boolean(r.mutual)
      }));
      const response = await window.SantaApi.saveRestrictions(evt.eventId, payload);
      const count =
        response && response.data && response.data.restrictionCount !== undefined
          ? response.data.restrictionCount
          : payload.length;
      const msg =
        (response && response.data && response.data.message) ||
        `Restrictions saved successfully (${count} active rule${count === 1 ? '' : 's'}).`;
      if (alertEl) {
        window.SantaUI.showFormAlert(alertEl, 'success', msg);
      }
      showDashboardToast(msg);
      renderRestrictionDraftItems(evt, activeParticipants);
    } catch (error) {
      const errMsg = (error && error.message) || 'Unable to save restrictions right now.';
      if (alertEl) {
        window.SantaUI.showFormAlert(alertEl, 'error', errMsg);
      }
      showDashboardToast(errMsg);
    } finally {
      window.SantaUI.setButtonLoading(saveBtn, false);
      renderRestrictionDraftItems(evt, activeParticipants);
    }
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (alertEl) window.SantaUI.hideFormAlert(alertEl);
      const state = getRestrictionsState(evt.eventId);
      if (state.status !== 'loaded') return;

      window.SantaUI.setButtonLoading(clearBtn, true, 'Clearing...');
      try {
        await window.SantaApi.saveRestrictions(evt.eventId, []);
        restrictionsStateByEvent.set(evt.eventId, { status: 'loaded', rules: [], errorMessage: '' });
        renderRestrictionDraftItems(evt, activeParticipants);
        if (alertEl) {
          window.SantaUI.showFormAlert(
            alertEl,
            'success',
            'Saved restrictions cleared for this event.'
          );
        }
        showDashboardToast('Saved restrictions cleared.');
      } catch (error) {
        const errMsg = (error && error.message) || 'Unable to clear restrictions right now.';
        if (alertEl) {
          window.SantaUI.showFormAlert(alertEl, 'error', errMsg);
        }
        showDashboardToast(errMsg);
      } finally {
        window.SantaUI.setButtonLoading(clearBtn, false);
        renderRestrictionDraftItems(evt, activeParticipants);
      }
    });
  }
}

function initDrawConfirmationModal() {
  const modal = document.getElementById('draw-confirm-modal');
  const confirmBtn = document.getElementById('confirm-start-draw-btn');
  if (!modal || !confirmBtn || confirmBtn.dataset.drawModalWired) return;
  confirmBtn.dataset.drawModalWired = 'true';

  confirmBtn.addEventListener('click', async () => {
    if (!pendingDrawEventId || isSubmittingDraw) return;

    const targetEventId = pendingDrawEventId;
    const startDrawBtn = document.getElementById('start-secret-santa-draw-btn');
    isSubmittingDraw = true;
    window.SantaUI.setButtonLoading(confirmBtn, true, 'Generating Draw...');
    if (startDrawBtn) {
      window.SantaUI.setButtonLoading(startDrawBtn, true, 'Starting Draw...');
    }

    try {
      const response = await window.SantaApi.generateAssignments(targetEventId);
      const data = response && response.data ? response.data : {};

      closeModal('draw-confirm-modal');
      pendingDrawEventId = '';

      await loadManagedEvents(targetEventId);

      const drawAlertEl = document.getElementById('event-draw-alert');
      if (drawAlertEl) {
        window.SantaUI.showFormAlert(
          drawAlertEl,
          'success',
          data.message || 'Secret Santa Draw Completed'
        );
      }
      showDashboardToast(data.message || 'Secret Santa Draw Completed');
    } catch (error) {
      closeModal('draw-confirm-modal');
      const drawAlertEl = document.getElementById('event-draw-alert');
      const errMsg = (error && error.message) || 'Unable to start the Secret Santa draw right now.';
      if (drawAlertEl) {
        window.SantaUI.showFormAlert(drawAlertEl, 'error', errMsg);
      }
      showDashboardToast(errMsg);
    } finally {
      isSubmittingDraw = false;
      window.SantaUI.setButtonLoading(confirmBtn, false);
      if (startDrawBtn && document.getElementById('start-secret-santa-draw-btn') === startDrawBtn) {
        window.SantaUI.setButtonLoading(startDrawBtn, false);
      }
    }
  });
}

async function loadManagedEvents(preferredEventId = '') {
  const tabsEl = document.getElementById('sample-event-tabs');
  const cardEl = document.getElementById('event-details-card');

  if (tabsEl) tabsEl.innerHTML = '';
  if (cardEl) cardEl.innerHTML = '<p>Loading your events...</p>';

  try {
    const response = await window.SantaApi.fetchEvents();
    managedEvents = extractEventsFromResponse(response);

    if (managedEvents.length === 0) {
      selectedManagedEventId = '';
      renderManagedEventTabs();
      if (cardEl) {
        cardEl.innerHTML =
          '<p class="events-empty">No events found yet. Create an event on the left or join one from the Dashboard.</p>';
      }
      return;
    }

    const match =
      preferredEventId && managedEvents.find((item) => item.eventId === preferredEventId);
    selectedManagedEventId = match ? match.eventId : managedEvents[0].eventId;

    renderManagedEventTabs();
    await loadAndRenderManagedEventDetails(selectedManagedEventId);
  } catch (error) {
    managedEvents = [];
    selectedManagedEventId = '';
    if (cardEl) {
      cardEl.innerHTML = `<p class="field-error">${escapeHtml((error && error.message) || 'Unable to load events.')}</p>`;
    }
  }
}

function renderManagedEventTabs() {
  const tabsEl = document.getElementById('sample-event-tabs');
  if (!tabsEl) return;

  tabsEl.innerHTML = '';

  managedEvents.forEach((record) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-pill ${record.eventId === selectedManagedEventId ? 'is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(record.eventId === selectedManagedEventId));
    btn.textContent = record.name;

    btn.addEventListener('click', async () => {
      selectedManagedEventId = record.eventId;
      if (window.history && typeof window.history.replaceState === 'function') {
        const nextUrl = new URL(window.location.href || 'http://localhost/event.html');
        nextUrl.searchParams.set('eventId', record.eventId);
        window.history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
      }
      renderManagedEventTabs();
      await loadAndRenderManagedEventDetails(record.eventId);
    });

    tabsEl.appendChild(btn);
  });
}

async function loadAndRenderManagedEventDetails(eventId) {
  const cardEl = document.getElementById('event-details-card');
  if (!cardEl || !eventId) return;

  cardEl.innerHTML = '<p>Loading event details and participants...</p>';

  try {
    const [detailsRes, participantsRes] = await Promise.all([
      window.SantaApi.getEventDetails(eventId),
      window.SantaApi.getEventParticipants(eventId)
    ]);

    const rawEvent =
      detailsRes && detailsRes.data && (detailsRes.data.event || detailsRes.data);
    if (!rawEvent || !rawEvent.eventId) {
      throw new Error('Event not found.');
    }

    const participants =
      participantsRes && participantsRes.data && Array.isArray(participantsRes.data.participants)
        ? participantsRes.data.participants
        : Array.isArray(rawEvent.participants)
          ? rawEvent.participants
          : [];

    const evt = normalizeBackendEvent({ ...rawEvent, participants });
    renderManagedEventDetails(evt);
  } catch (error) {
    const fallback = managedEvents.find((item) => item.eventId === eventId);
    if (fallback) {
      renderManagedEventDetails(fallback);
    }
    showDashboardToast((error && error.message) || 'Unable to load full event details.');
  }
}

function renderManagedEventDetails(evt) {
  const cardEl = document.getElementById('event-details-card');
  if (!cardEl || !evt) return;

  const activeSession =
    window.SantaApi && typeof window.SantaApi.getActiveSessionSync === 'function'
      ? window.SantaApi.getActiveSessionSync()
      : null;
  const currentUserSub =
    activeSession && activeSession.user ? String(activeSession.user.sub || '') : '';
  const isOrganizer = Boolean(
    currentUserSub && evt.organizerId
      ? currentUserSub === String(evt.organizerId)
      : !evt.organizerId && String(evt.rawRole || '').toUpperCase() === 'HOST'
  );
  const isDrawCompleted =
    evt.rawStatus === 'DRAW_COMPLETED' ||
    evt.rawStatus === 'ASSIGNED' ||
    evt.rawStatus === 'COMPLETED';
  const hasMinParticipants = Number(evt.participantCount || 0) >= 3;

  const activeParticipants = evt.participants.filter(
    (person) => !(typeof person === 'object' && person && String(person.status || '').toUpperCase() === 'DROPPED')
  );

  const participantChips =
    activeParticipants.length > 0
      ? activeParticipants
          .map((person) => {
            const isObj = typeof person === 'object' && person !== null;
            const userId = isObj ? String(person.userId || '') : '';
            const isHostChip =
              isObj && (person.role === 'HOST' || (evt.organizerId && userId === evt.organizerId));
            const rawName = getParticipantDisplayName(person);
            const label = `${rawName}${isHostChip ? ' (Host)' : ''}`;
            const canRemove = Boolean(isOrganizer && userId && !isHostChip && userId !== evt.organizerId);
            return `<span class="participant-chip${isHostChip ? ' is-host' : ''}">${escapeHtml(label)}${
              canRemove
                ? `<button type="button" class="participant-remove-btn" data-remove-participant-id="${escapeHtml(userId)}" data-remove-participant-name="${escapeHtml(rawName)}" aria-label="Remove ${escapeHtml(rawName)}" title="Remove ${escapeHtml(rawName)}">&times;</button>`
                : ''
            }</span>`;
          })
          .join('')
      : '<span class="participant-chip">Loading participants...</span>';

  const participantOptionsHtml = activeParticipants
    .filter((p) => typeof p === 'object' && p && p.userId)
    .map(
      (p) =>
        `<option value="${escapeHtml(p.userId)}">${escapeHtml(getParticipantDisplayName(p))}${p.role === 'HOST' ? ' (Host)' : ''}</option>`
    )
    .join('');

  const restrictionsSectionHtml = isOrganizer
    ? `
      <div class="restrictions-panel" id="event-restrictions-section">
        <div class="restrictions-header">
          <h4 class="restrictions-title">Assignment Restrictions</h4>
          <span class="badge badge-gold">Organizer Only</span>
        </div>
        <p class="restrictions-honest-note" id="restrictions-honest-notice">
          Saved restrictions load automatically for this event. Add or remove rules below and click Save Restrictions to update the full restriction set.
        </p>
        <div id="restrictions-alert" class="form-alert" role="alert" aria-live="polite" hidden></div>
        ${
          activeParticipants.length >= 2
            ? `
              <div class="restrictions-form-grid">
                <div class="form-group">
                  <label for="restriction-giver-select" class="form-label">Giver</label>
                  <select id="restriction-giver-select" class="form-input">
                    ${participantOptionsHtml}
                  </select>
                </div>
                <div class="form-group">
                  <label for="restriction-recipient-select" class="form-label">Cannot Gift To</label>
                  <select id="restriction-recipient-select" class="form-input">
                    ${participantOptionsHtml}
                  </select>
                </div>
              </div>
              <div class="restrictions-controls-row">
                <label for="restriction-mutual-checkbox" class="restrictions-checkbox-label">
                  <input type="checkbox" id="restriction-mutual-checkbox">
                  <span>Mutual exclusion (neither can gift the other)</span>
                </label>
                <button type="button" id="add-restriction-btn" class="btn btn-outline-dark btn-sm">
                  Add Restriction
                </button>
              </div>
              <div id="restriction-draft-list" class="restrictions-draft-list"></div>
              <div class="restrictions-save-row">
                <button type="button" id="save-restrictions-btn" class="btn btn-green btn-sm">
                  Save Restrictions
                </button>
                <button type="button" id="clear-restrictions-btn" class="btn btn-outline-dark btn-sm">
                  Clear Saved Restrictions
                </button>
              </div>
            `
            : '<p class="restrictions-empty-note">At least 2 active participants are required before adding matching restrictions.</p>'
        }
      </div>
    `
    : '';

  let drawControlBtnHtml = '';
  let drawStatusNoteHtml = '';
  if (isDrawCompleted) {
    drawStatusNoteHtml = `
      <div class="draw-control-section" data-draw-state="completed">
        <div class="draw-completed-box">
          <span class="draw-completed-status" id="event-draw-status-badge">&#10003; Draw Completed</span>
          <p class="draw-completed-copy">
            Secret Santa Draw Completed. Each participant can view their private match via View Secret Match above.
          </p>
        </div>
      </div>
    `;
  } else if (isOrganizer) {
    drawControlBtnHtml = `
      <button
        type="button"
        id="start-secret-santa-draw-btn"
        class="btn event-action-btn event-action-draw draw-action-btn"
        ${hasMinParticipants ? '' : 'disabled aria-disabled="true"'}
      >
        <svg class="event-action-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"></path>
          <path d="m18 2 4 4-4 4"></path>
          <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"></path>
          <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"></path>
          <path d="m18 14 4 4-4 4"></path>
        </svg>
        <span>Start Secret Santa Draw</span>
      </button>
    `;
    drawStatusNoteHtml = `
      <div class="draw-control-section" data-draw-state="organizer-open">
        ${hasMinParticipants
        ? `<p class="draw-helper-note">All ${escapeHtml(String(evt.participantCount))} participants are ready to draw names privately.</p>`
        : '<p class="draw-requirement-note" id="draw-requirement-message">At least 3 participants are required to start the draw.</p>'
      }
      </div>
    `;
  } else {
    drawStatusNoteHtml = `
      <div class="draw-control-section" data-draw-state="participant-waiting">
        <p class="draw-helper-note">
          The organizer can start the Secret Santa draw once at least 3 participants have joined.
        </p>
      </div>
    `;
  }

  cardEl.innerHTML = `
    <div class="detail-header">
      <div>
        <h3 class="detail-title">${escapeHtml(evt.name)}</h3>
        <p class="detail-organizer">Organizer: <strong>${escapeHtml(evt.organizer)}</strong></p>
      </div>
      <span class="event-status">${escapeHtml(evt.drawStatus)}</span>
    </div>

    <div id="event-draw-alert" class="form-alert" role="alert" aria-live="polite" hidden></div>

    <p class="detail-description">${escapeHtml(evt.description || 'No description provided.')}</p>

    <div class="detail-kpi-grid">
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Event Date</span>
        <span class="detail-kpi-value">${escapeHtml(formatLongDate(evt.eventDate))}</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Gift Exchange Date</span>
        <span class="detail-kpi-value">${escapeHtml(formatLongDate(evt.exchangeDate))}</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Gift Budget</span>
        <span class="detail-kpi-value">$${escapeHtml(String(evt.minBudget))} &ndash; $${escapeHtml(String(evt.maxBudget))}</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Participants</span>
        <span class="detail-kpi-value">${escapeHtml(String(evt.participantCount))} / ${escapeHtml(String(evt.maxParticipants))} Joined</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Location</span>
        <span class="detail-kpi-value">${escapeHtml(evt.location)}</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">${evt.inviteCode ? 'Invite Code' : 'Event Status'}</span>
        <span class="detail-kpi-value">${escapeHtml(evt.inviteCode || evt.drawStatus)}</span>
      </div>
    </div>

    <div class="detail-participants-block">
      <p class="detail-participants-title">Participants (${escapeHtml(String(evt.participantCount))})</p>
      <div class="participant-chips">
        ${participantChips}
      </div>
    </div>

    <div class="event-detail-actions">
      <div class="event-detail-actions-grid">
        <a href="wishlist.html?eventId=${encodeURIComponent(evt.eventId)}" class="btn event-action-btn event-action-wishlist">
          <svg class="event-action-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="8" width="18" height="4" rx="1"></rect>
            <path d="M12 8v13"></path>
            <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"></path>
            <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"></path>
          </svg>
          <span>Manage My Wishlist</span>
        </a>
        <a href="result.html?eventId=${encodeURIComponent(evt.eventId)}" class="btn event-action-btn event-action-match">
          <svg class="event-action-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>
            <path d="M20 3v4"></path>
            <path d="M22 5h-4"></path>
            <path d="M4 17v2"></path>
            <path d="M5 18H3"></path>
          </svg>
          <span>View Secret Match</span>
        </a>
        ${isOrganizer
      ? `<button type="button" id="edit-event-btn" class="btn event-action-btn event-action-edit${isDrawCompleted ? ' is-full-span' : ''}">
                <svg class="event-action-icon btn-edit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"></path>
                  <path d="m15 5 4 4"></path>
                </svg>
                <span>Edit Event</span>
              </button>`
      : ''
    }
        ${drawControlBtnHtml}
      </div>

      ${drawStatusNoteHtml}
    </div>

    ${restrictionsSectionHtml}
  `;

  const editEventBtn = document.getElementById('edit-event-btn');
  if (editEventBtn) {
    editEventBtn.addEventListener('click', () => {
      openEditEventModal(evt);
    });
  }

  if (isOrganizer && cardEl && typeof cardEl.querySelectorAll === 'function') {
    cardEl.querySelectorAll('[data-remove-participant-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const participantId = btn.getAttribute('data-remove-participant-id');
        const participantName = btn.getAttribute('data-remove-participant-name') || 'this participant';
        openDropoutConfirmModal(evt, participantId, participantName);
      });
    });
  }

  const currentRenderToken = ++restrictionsRenderToken;
  if (isOrganizer) {
    bindRestrictionsControls(evt, activeParticipants, currentRenderToken);
  }

  const startDrawBtn = document.getElementById('start-secret-santa-draw-btn');
  if (startDrawBtn && !startDrawBtn.disabled) {
    startDrawBtn.addEventListener('click', () => {
      pendingDrawEventId = evt.eventId;
      openModal('draw-confirm-modal');
    });
  }
}

/* ==========================================================================
   Assignment Result Page Logic (result.html)
   ========================================================================== */

const AssignmentApi = {
  async fetchMyAssignment(eventId) {
    if (!eventId) {
      throw new Error('Select or join an event before revealing your assignment.');
    }
    const response = await window.SantaApi.getSecretSantaAssignment(eventId);
    return response && response.data;
  }
};

async function initResultAssignmentPage() {
  const revealBtn = document.getElementById('reveal-person-btn');
  const hideBtn = document.getElementById('hide-person-btn');
  const promptEl = document.getElementById('gift-box-prompt');
  const revealedEl = document.getElementById('assignment-revealed-card');
  const illustrationEl = document.getElementById('gift-illustration');
  const promptTextEl = promptEl ? promptEl.querySelector('.reveal-prompt-text') : null;

  if (!revealBtn || !promptEl || !revealedEl) return;

  let targetEvent = null;
  try {
    const eventsRes = await window.SantaApi.fetchEvents();
    const events = extractEventsFromResponse(eventsRes);
    const requestedId = new URLSearchParams(window.location.search).get('eventId');
    targetEvent =
      (requestedId && events.find((e) => e.eventId === requestedId)) ||
      events.find((e) => e.rawStatus === 'DRAW_COMPLETED' || e.rawStatus === 'ASSIGNED') ||
      events[0] ||
      null;

    if (promptTextEl) {
      if (targetEvent) {
        promptTextEl.innerHTML = `Your match for <strong>${escapeHtml(targetEvent.name)}</strong> is ready. Click below when you are ready!`;
      } else {
        promptTextEl.textContent =
          'You have no active Secret Santa events yet. Create or join an event from the Dashboard.';
        revealBtn.disabled = true;
      }
    }
  } catch (error) {
    if (promptTextEl) {
      promptTextEl.textContent =
        (error && error.message) || 'Unable to load your Secret Santa events.';
    }
    revealBtn.disabled = true;
  }

  revealBtn.addEventListener('click', async () => {
    window.SantaUI.setButtonLoading(revealBtn, true, 'Unwrapping...');

    if (illustrationEl) {
      illustrationEl.classList.add('is-opening');
    }

    try {
      const assignment = await AssignmentApi.fetchMyAssignment(targetEvent && targetEvent.eventId);
      populateAssignmentCard(assignment);

      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const delayMs = prefersReducedMotion ? 0 : 480;

      setTimeout(() => {
        promptEl.hidden = true;
        revealedEl.hidden = false;
        revealedEl.classList.add('is-revealed');
        window.SantaUI.setButtonLoading(revealBtn, false);
        showDashboardToast('Your Secret Santa match has been revealed! Keep it secret.');
      }, delayMs);
    } catch (error) {
      if (illustrationEl) {
        illustrationEl.classList.remove('is-opening');
      }
      window.SantaUI.setButtonLoading(revealBtn, false);
      showDashboardToast((error && error.message) || 'Unable to load your assignment right now.');
    }
  });

  if (hideBtn) {
    hideBtn.addEventListener('click', () => {
      revealedEl.hidden = true;
      revealedEl.classList.remove('is-revealed');
      clearAssignmentCard();
      if (illustrationEl) {
        illustrationEl.classList.remove('is-opening');
      }
      promptEl.hidden = false;
      revealBtn.focus();
    });
  }
}

function clearAssignmentCard() {
  const avatarEl = document.getElementById('assigned-avatar');
  const nameEl = document.getElementById('assigned-person-name');
  const metaEl = document.getElementById('assigned-event-meta');
  const budgetEl = document.getElementById('assigned-budget');
  const wishlistEl = document.getElementById('assigned-wishlist');
  const prefsEl = document.getElementById('assigned-preferences');

  if (avatarEl) avatarEl.textContent = '';
  if (nameEl) nameEl.textContent = '';
  if (metaEl) metaEl.textContent = '';
  if (budgetEl) budgetEl.textContent = '';
  if (wishlistEl) wishlistEl.innerHTML = '';
  if (prefsEl) prefsEl.innerHTML = '';
}

const ASSIGNED_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveSafeRecipientDisplayName(recipient) {
  const rec = recipient && typeof recipient === 'object' ? recipient : {};
  const candidates = [rec.fullName, rec.name];
  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (!trimmed) continue;
    if (rec.userId && trimmed === String(rec.userId)) continue;
    if (ASSIGNED_UUID_PATTERN.test(trimmed)) continue;
    if (trimmed.includes('@')) continue;
    return trimmed;
  }
  return 'Assigned Participant';
}

function populateAssignmentCard(assignment) {
  const recipient = (assignment && assignment.recipient) || {};
  const wishlist = Array.isArray(recipient.wishlist) ? recipient.wishlist : [];
  const preferences = recipient.preferences || {};
  const displayName = resolveSafeRecipientDisplayName(recipient);

  const avatarEl = document.getElementById('assigned-avatar');
  const nameEl = document.getElementById('assigned-person-name');
  const metaEl = document.getElementById('assigned-event-meta');
  const budgetEl = document.getElementById('assigned-budget');
  const wishlistEl = document.getElementById('assigned-wishlist');
  const prefsEl = document.getElementById('assigned-preferences');

  if (avatarEl) {
    avatarEl.textContent =
      displayName !== 'Assigned Participant'
        ? getInitials(displayName)
        : recipient.initials || getInitials(displayName);
  }
  if (nameEl) nameEl.textContent = displayName;
  if (metaEl) {
    metaEl.textContent = `${assignment.eventName || ''} • Exchange Date: ${formatLongDate(assignment.exchangeDate || '')}`;
  }
  if (budgetEl) budgetEl.textContent = recipient.budgetRange || '';

  if (wishlistEl) {
    wishlistEl.innerHTML =
      wishlist.length > 0
        ? wishlist
          .map(
            (item) => `
                <li class="assigned-wish-item">
                  <div class="assigned-wish-top">
                    <strong>${escapeHtml(item.name)}</strong>
                    <span class="gift-price-badge">${escapeHtml(
              typeof item.estimatedPrice === 'number'
                ? `$${item.estimatedPrice.toFixed(2)}`
                : String(item.estimatedPrice || '')
            )}</span>
                  </div>
                  <p class="assigned-wish-notes">${escapeHtml(item.category)} &mdash; ${escapeHtml(item.description || item.notes || '')}</p>
                </li>
              `
          )
          .join('')
        : '<li class="assigned-wish-item"><p class="assigned-wish-notes">No wishlist items added yet.</p></li>';
  }

  if (prefsEl) {
    const prefRows = [
      ['Favorite Colors', preferences.favoriteColors || 'Not specified'],
      ['Hobbies & Interests', preferences.hobbies || 'Not specified'],
      ['Preferred Gift Style', preferences.giftStyle || 'Not specified'],
      ['Allergies / Avoid', preferences.avoidances || 'None listed']
    ];

    prefsEl.innerHTML = prefRows
      .map(
        ([label, value]) => `
          <div class="pref-row">
            <span class="pref-label">${escapeHtml(label)}</span>
            <p class="pref-value">${escapeHtml(value)}</p>
          </div>
        `
      )
      .join('');
  }
}

/* ==========================================================================
   User Profile Page Logic (profile.html)
   ========================================================================== */

const PROFILE_PHONE_PATTERN = /^[\d\s()+-]{7,20}$/;

const CognitoProfileApi = {
  async fetchProfile() {
    const response = await window.SantaApi.getUserProfile();
    const profile = response && response.data && (response.data.profile || response.data);
    if (!profile || !profile.sub) {
      throw new Error('Unable to load your profile from the backend.');
    }
    currentProfileState = profile;
    return { ...profile };
  },

  async updateProfile(updates) {
    const response = await window.SantaApi.updateUserProfile(updates);
    const saved = response && response.data && (response.data.profile || response.data);
    if (!saved || !saved.sub) {
      throw new Error('Backend did not confirm profile persistence.');
    }
    // Reload directly from backend to verify persisted state.
    return this.fetchProfile();
  }
};

/**
 * Initializes profile fields, Edit/Save/Cancel workflow, validation,
 * Joined Events list, and Account Settings controls on profile.html.
 */
async function initProfilePage(authenticatedUser = null) {
  const form = document.getElementById('profile-form');
  const editBtn = document.getElementById('edit-profile-btn');
  const saveBtn = document.getElementById('save-profile-btn');
  const cancelBtn = document.getElementById('cancel-profile-btn');
  const modeBadge = document.getElementById('profile-mode-badge');
  const alertEl = document.getElementById('profile-form-alert');
  const avatarBtn = document.getElementById('avatar-upload-btn');
  const changePasswordBtn = document.getElementById('change-password-btn');
  const emailToggle = document.getElementById('setting-email-alerts');
  const privacyToggle = document.getElementById('setting-privacy-mode');

  const fields = {
    fullName: document.getElementById('profile-full-name'),
    email: document.getElementById('profile-email'),
    phone: document.getElementById('profile-phone')
  };

  const errors = {
    fullName: document.getElementById('profile-name-error'),
    email: document.getElementById('profile-email-error'),
    phone: document.getElementById('profile-phone-error')
  };

  const {
    setFieldError: setDomFieldError,
    clearFieldError: clearDomFieldError,
    showFormAlert,
    hideFormAlert
  } = window.SantaUI;

  const setFieldError = (key, message) => setDomFieldError(fields[key], errors[key], message);
  const clearFieldError = (key, markValid = false) =>
    clearDomFieldError(fields[key], errors[key], markValid);
  const showProfileAlert = (type, message) => showFormAlert(alertEl, type, message);
  const hideProfileAlert = () => hideFormAlert(alertEl);

  const prefForm = document.getElementById('gift-preferences-form');
  const savePrefsBtn = document.getElementById('save-preferences-btn');
  const cancelPrefsBtn = document.getElementById('cancel-preferences-btn');
  const prefAlertEl = document.getElementById('gift-preferences-alert');
  const savedPrefsPreviewEl = document.getElementById('saved-preferences-preview');
  const retryProfileBtn = document.getElementById('retry-profile-load-btn');

  const prefFields = {
    favoriteColors: document.getElementById('pref-favorite-colors'),
    hobbies: document.getElementById('pref-hobbies'),
    giftStyle: document.getElementById('pref-gift-style'),
    avoidances: document.getElementById('pref-avoidances')
  };

  const prefErrors = {
    favoriteColors: document.getElementById('pref-favorite-colors-error'),
    hobbies: document.getElementById('pref-hobbies-error'),
    giftStyle: document.getElementById('pref-gift-style-error'),
    avoidances: document.getElementById('pref-avoidances-error')
  };

  const PREFERENCE_LABELS = [
    ['favoriteColors', 'Favorite Colors'],
    ['hobbies', 'Hobbies & Interests'],
    ['giftStyle', 'Preferred Gift Style'],
    ['avoidances', 'Allergies / Avoid']
  ];

  const splitPreferenceItems = (raw) =>
    String(raw || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

  const escapePrefHtml = (value) => {
    if (window.SantaUI && typeof window.SantaUI.escapeHtml === 'function') {
      return window.SantaUI.escapeHtml(value);
    }
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  const renderSavedPreferencesPreview = (prefsInput) => {
    if (!savedPrefsPreviewEl) return;
    const prefs = prefsInput && typeof prefsInput === 'object' ? prefsInput : {};
    savedPrefsPreviewEl.innerHTML = PREFERENCE_LABELS.map(([key, label]) => {
      const items = splitPreferenceItems(prefs[key]);
      const bodyHtml = items.length
        ? items
            .map(
              (item, idx) => `
                <span class="pref-chip">
                  <span>${escapePrefHtml(item)}</span>
                  <button
                    type="button"
                    class="pref-chip-remove"
                    data-pref-key="${escapePrefHtml(key)}"
                    data-pref-index="${idx}"
                    aria-label="Remove ${escapePrefHtml(item)} from ${escapePrefHtml(label)}"
                  >&times;</button>
                </span>
              `
            )
            .join('')
        : '<span class="pref-empty-text">None saved yet</span>';

      return `
        <div class="saved-pref-row">
          <span class="saved-pref-label">${escapePrefHtml(label)}</span>
          <div class="saved-pref-values">${bodyHtml}</div>
        </div>
      `;
    }).join('');
  };

  const getCurrentPreferencesSnapshot = () => {
    const stored =
      currentProfileState && currentProfileState.preferences && typeof currentProfileState.preferences === 'object'
        ? currentProfileState.preferences
        : {};
    return {
      favoriteColors: String(stored.favoriteColors || ''),
      hobbies: String(stored.hobbies || ''),
      giftStyle: String(stored.giftStyle || ''),
      avoidances: String(stored.avoidances || '')
    };
  };

  const syncProfileDisplay = (profileData) => {
    const fullName = profileData.fullName || (authenticatedUser && authenticatedUser.name) || '';
    const email = profileData.email || (authenticatedUser && authenticatedUser.email) || '';

    fields.fullName.value = fullName;
    fields.email.value = email;
    fields.email.readOnly = true;
    fields.phone.value = profileData.phone || '';

    const prefs =
      profileData && profileData.preferences && typeof profileData.preferences === 'object'
        ? profileData.preferences
        : {};
    if (prefFields.favoriteColors) prefFields.favoriteColors.value = prefs.favoriteColors || '';
    if (prefFields.hobbies) prefFields.hobbies.value = prefs.hobbies || '';
    if (prefFields.giftStyle) prefFields.giftStyle.value = prefs.giftStyle || '';
    if (prefFields.avoidances) prefFields.avoidances.value = prefs.avoidances || '';
    renderSavedPreferencesPreview(prefs);

    const initials = getInitials(fullName || email);
    const displayNameEl = document.getElementById('profile-page-title');
    const displayEmailEl = document.getElementById('profile-display-email');
    const avatarPreviewEl = document.getElementById('profile-avatar-preview');
    const sidebarAvatarEl = document.getElementById('sidebar-user-avatar');
    const sidebarNameEl = document.getElementById('sidebar-user-name');
    const topbarAvatarEl = document.getElementById('topbar-user-avatar');

    if (displayNameEl) displayNameEl.textContent = fullName || 'Secret Santa Member';
    if (displayEmailEl) displayEmailEl.textContent = email;
    if (avatarPreviewEl) avatarPreviewEl.textContent = initials;
    if (sidebarAvatarEl) sidebarAvatarEl.textContent = initials;
    if (sidebarNameEl) sidebarNameEl.textContent = fullName || email;
    if (topbarAvatarEl) topbarAvatarEl.textContent = initials;
    if (emailToggle && typeof profileData.emailNotifications === 'boolean') {
      emailToggle.checked = profileData.emailNotifications;
    }
    if (privacyToggle && typeof profileData.privacyMode === 'boolean') {
      privacyToggle.checked = profileData.privacyMode;
    }
  };

  const setEditingMode = (isEditing) => {
    if (fields.fullName) fields.fullName.readOnly = !isEditing;
    if (fields.phone) fields.phone.readOnly = !isEditing;
    // Cognito owns sign-in email; keep email read-only to match Cognito identity.
    if (fields.email) fields.email.readOnly = true;

    if (saveBtn) saveBtn.disabled = !isEditing;
    if (cancelBtn) cancelBtn.hidden = !isEditing;
    if (editBtn) editBtn.disabled = isEditing;
    if (modeBadge) modeBadge.textContent = isEditing ? 'Editing' : 'Read Only';

    if (!isEditing) {
      ['fullName', 'email', 'phone'].forEach((key) => clearFieldError(key, false));
    }
  };

  const validateProfileForm = () => {
    let valid = true;

    const fullName = fields.fullName.value.trim();
    if (!fullName) {
      valid = setFieldError('fullName', 'Full name is required.') && valid;
    } else if (fullName.length < 2) {
      valid = setFieldError('fullName', 'Full name must be at least 2 characters.') && valid;
    } else {
      clearFieldError('fullName', true);
    }

    const phone = fields.phone.value.trim();
    const digitCount = phone.replace(/\D/g, '').length;
    if (phone && (!PROFILE_PHONE_PATTERN.test(phone) || digitCount < 7)) {
      valid =
        setFieldError('phone', 'Enter a valid phone number (7–20 digits) or leave blank.') &&
        valid;
    } else {
      clearFieldError('phone', Boolean(phone));
    }

    return valid;
  };

  const setPreferenceFieldError = (key, msg) =>
    setDomFieldError(prefFields[key], prefErrors[key], msg);
  const clearPreferenceFieldError = (key, markValid = false) =>
    clearDomFieldError(prefFields[key], prefErrors[key], markValid);

  const validatePreferencesForm = () => {
    let valid = true;
    const limits = {
      favoriteColors: ['Favorite colors', 150],
      hobbies: ['Hobbies & interests', 250],
      giftStyle: ['Preferred gift style', 150],
      avoidances: ['Allergies / Avoid', 250]
    };

    Object.entries(limits).forEach(([key, [label, max]]) => {
      const input = prefFields[key];
      if (!input) return;
      const val = input.value.trim();
      if (val.length > max) {
        valid =
          setPreferenceFieldError(key, `${label} must not exceed ${max} characters.`) && valid;
      } else {
        clearPreferenceFieldError(key, Boolean(val));
      }
    });

    return valid;
  };

  setEditingMode(false);

  const resolveBaseProfileInfo = () => {
    const candidates = [
      currentProfileState && currentProfileState.fullName,
      fields.fullName && fields.fullName.value,
      authenticatedUser && authenticatedUser.name
    ];
    const validName = candidates.map((c) => String(c || '').trim()).find((c) => c.length >= 2);
    return {
      baseName: validName || 'Secret Santa Member',
      basePhone:
        (currentProfileState && currentProfileState.phone) ||
        (fields.phone && fields.phone.value.trim()) ||
        ''
    };
  };

  const loadInitialProfile = async () => {
    if (retryProfileBtn) retryProfileBtn.hidden = true;
    try {
      const initialData = await CognitoProfileApi.fetchProfile();
      syncProfileDisplay(initialData);
      if (savePrefsBtn) savePrefsBtn.disabled = false;
      if (cancelPrefsBtn) cancelPrefsBtn.disabled = false;
      return true;
    } catch (error) {
      if (authenticatedUser) {
        syncProfileDisplay({
          fullName: authenticatedUser.name || '',
          email: authenticatedUser.email || '',
          phone: '',
          preferences: getCurrentPreferencesSnapshot()
        });
      }
      const errMsg = (error && error.message) || 'Unable to load profile details.';
      showProfileAlert('error', errMsg);
      if (prefAlertEl) showFormAlert(prefAlertEl, 'error', errMsg);
      if (retryProfileBtn) retryProfileBtn.hidden = false;
      return false;
    }
  };

  const savePreferencesPayload = async (
    nextPreferences,
    successMessage = 'Gift preferences saved! Your Secret Santa match can view these read-only.'
  ) => {
    if (prefAlertEl) hideFormAlert(prefAlertEl);
    const { baseName, basePhone } = resolveBaseProfileInfo();

    window.SantaUI.setButtonLoading(savePrefsBtn, true, 'Saving Preferences...');
    if (cancelPrefsBtn) cancelPrefsBtn.disabled = true;

    try {
      const updated = await CognitoProfileApi.updateProfile({
        fullName: baseName,
        phone: basePhone,
        emailNotifications: emailToggle ? Boolean(emailToggle.checked) : true,
        privacyMode: privacyToggle ? Boolean(privacyToggle.checked) : true,
        preferences: nextPreferences
      });

      syncProfileDisplay(updated);
      Object.keys(prefFields).forEach((k) => clearPreferenceFieldError(k, false));
      if (prefAlertEl) showFormAlert(prefAlertEl, 'success', successMessage);
      showDashboardToast('Gift preferences saved.');
      return true;
    } catch (error) {
      const errMsg = (error && error.message) || 'Unable to save gift preferences right now.';
      if (prefAlertEl) showFormAlert(prefAlertEl, 'error', errMsg);
      showDashboardToast(errMsg);
      return false;
    } finally {
      window.SantaUI.setButtonLoading(savePrefsBtn, false);
      if (cancelPrefsBtn) cancelPrefsBtn.disabled = false;
    }
  };

  if (retryProfileBtn) {
    retryProfileBtn.addEventListener('click', async () => {
      hideProfileAlert();
      if (prefAlertEl) hideFormAlert(prefAlertEl);
      const ok = await loadInitialProfile();
      if (ok) showDashboardToast('Saved profile and gift preferences loaded.');
    });
  }

  if (editBtn) {
    editBtn.addEventListener('click', () => {
      hideProfileAlert();
      setEditingMode(true);
      fields.fullName.focus();
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', async () => {
      try {
        const current = await CognitoProfileApi.fetchProfile();
        syncProfileDisplay(current);
      } catch (error) {
        showProfileAlert('error', (error && error.message) || 'Unable to restore profile details.');
      }
      hideProfileAlert();
      setEditingMode(false);
      showDashboardToast('Profile edits cancelled.');
    });
  }

  ['fullName', 'phone'].forEach((key) => {
    const input = fields[key];
    if (!input) return;
    input.addEventListener('input', () => {
      if (input.classList.contains('is-invalid')) {
        validateProfileForm();
      }
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideProfileAlert();

    if (!validateProfileForm()) {
      showProfileAlert('error', 'Please correct the highlighted fields before saving.');
      const firstInvalid = form.querySelector('.is-invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    window.SantaUI.setButtonLoading(saveBtn, true, 'Saving...');

    try {
      const updated = await CognitoProfileApi.updateProfile({
        fullName: fields.fullName.value.trim(),
        phone: fields.phone.value.trim(),
        emailNotifications: emailToggle ? Boolean(emailToggle.checked) : true,
        privacyMode: privacyToggle ? Boolean(privacyToggle.checked) : true,
        preferences: getCurrentPreferencesSnapshot()
      });

      syncProfileDisplay(updated);
      setEditingMode(false);
      showProfileAlert('success', 'Profile saved and reloaded from the backend.');
      showDashboardToast('Profile changes saved.');
    } catch (error) {
      showProfileAlert(
        'error',
        (error && error.message) || 'Unable to save profile changes. Please try again.'
      );
    } finally {
      window.SantaUI.setButtonLoading(saveBtn, false);
      if (saveBtn) {
        saveBtn.disabled = Boolean(fields.fullName && fields.fullName.readOnly);
      }
    }
  });

  if (prefForm && savePrefsBtn) {
    Object.keys(prefFields).forEach((key) => {
      const input = prefFields[key];
      if (!input) return;
      input.addEventListener('input', () => {
        if (input.classList.contains('is-invalid')) {
          validatePreferencesForm();
        }
      });
    });

    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('[data-clear-pref]').forEach((clearBtn) => {
        clearBtn.addEventListener('click', () => {
          const key = clearBtn.getAttribute('data-clear-pref');
          if (!key || !prefFields[key]) return;
          prefFields[key].value = '';
          clearPreferenceFieldError(key, false);
          prefFields[key].focus();
        });
      });
    }

    if (savedPrefsPreviewEl) {
      savedPrefsPreviewEl.addEventListener('click', async (event) => {
        const target =
          event.target && typeof event.target.closest === 'function'
            ? event.target.closest('.pref-chip-remove')
            : null;
        if (!target) return;

        const key = target.getAttribute('data-pref-key');
        const removeIdx = Number.parseInt(target.getAttribute('data-pref-index'), 10);
        if (!key || !Number.isInteger(removeIdx) || !prefFields[key]) return;

        const basePrefs = getCurrentPreferencesSnapshot();
        const items = splitPreferenceItems(basePrefs[key]);
        if (removeIdx < 0 || removeIdx >= items.length) return;
        const removedLabel = items[removeIdx];
        items.splice(removeIdx, 1);

        const nextPreferences = {
          ...basePrefs,
          [key]: items.join(', ')
        };
        prefFields[key].value = nextPreferences[key];
        await savePreferencesPayload(
          nextPreferences,
          `Removed "${removedLabel}" and saved your updated gift preferences.`
        );
      });
    }

    if (cancelPrefsBtn) {
      cancelPrefsBtn.addEventListener('click', () => {
        if (prefAlertEl) hideFormAlert(prefAlertEl);
        const currentPrefs = getCurrentPreferencesSnapshot();
        if (prefFields.favoriteColors) prefFields.favoriteColors.value = currentPrefs.favoriteColors;
        if (prefFields.hobbies) prefFields.hobbies.value = currentPrefs.hobbies;
        if (prefFields.giftStyle) prefFields.giftStyle.value = currentPrefs.giftStyle;
        if (prefFields.avoidances) prefFields.avoidances.value = currentPrefs.avoidances;
        Object.keys(prefFields).forEach((k) => clearPreferenceFieldError(k, false));
        showDashboardToast('Gift preference edits cancelled.');
      });
    }

    prefForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (prefAlertEl) hideFormAlert(prefAlertEl);

      if (!validatePreferencesForm()) {
        if (prefAlertEl) {
          showFormAlert(prefAlertEl, 'error', 'Please fix the highlighted gift preference fields.');
        }
        return;
      }

      const nextPreferences = {
        favoriteColors: prefFields.favoriteColors ? prefFields.favoriteColors.value.trim() : '',
        hobbies: prefFields.hobbies ? prefFields.hobbies.value.trim() : '',
        giftStyle: prefFields.giftStyle ? prefFields.giftStyle.value.trim() : '',
        avoidances: prefFields.avoidances ? prefFields.avoidances.value.trim() : ''
      };

      await savePreferencesPayload(nextPreferences);
    });
  }

  if (avatarBtn) {
    avatarBtn.addEventListener('click', () => {
      showDashboardToast('Profile avatars use your initials from your saved profile name.');
    });
  }

  if (changePasswordBtn) {
    changePasswordBtn.addEventListener('click', async () => {
      try {
        await window.SantaApi.requestPasswordReset({ email: fields.email ? fields.email.value : '' });
      } catch (err) {
        showDashboardToast((err && err.message) || 'Unable to launch Cognito password settings.');
      }
    });
  }

  const persistToggleSetting = async (toggleEl, fieldName, enabledMsg, disabledMsg) => {
    const previousState = !toggleEl.checked;
    const { baseName, basePhone } = resolveBaseProfileInfo();

    toggleEl.disabled = true;
    try {
      const updated = await CognitoProfileApi.updateProfile({
        fullName: baseName,
        phone: basePhone,
        emailNotifications: emailToggle ? Boolean(emailToggle.checked) : true,
        privacyMode: privacyToggle ? Boolean(privacyToggle.checked) : true,
        preferences: getCurrentPreferencesSnapshot(),
        [fieldName]: Boolean(toggleEl.checked)
      });
      syncProfileDisplay(updated);
      showDashboardToast(toggleEl.checked ? enabledMsg : disabledMsg);
    } catch (error) {
      toggleEl.checked = previousState;
      const msg = (error && error.message) || 'Unable to update preference right now.';
      showProfileAlert('error', msg);
      showDashboardToast(msg);
    } finally {
      toggleEl.disabled = false;
    }
  };

  if (emailToggle) {
    emailToggle.addEventListener('change', () => {
      persistToggleSetting(
        emailToggle,
        'emailNotifications',
        'Email notifications enabled.',
        'Email notifications paused.'
      );
    });
  }

  if (privacyToggle) {
    privacyToggle.addEventListener('change', () => {
      persistToggleSetting(
        privacyToggle,
        'privacyMode',
        'Secret match privacy mode enabled.',
        'Secret match privacy mode disabled.'
      );
    });
  }

  await loadInitialProfile();
  await renderProfileJoinedEvents();
}

/**
 * Loads and renders the user's real Secret Santa events on profile.html.
 */
async function renderProfileJoinedEvents() {
  const listEl = document.getElementById('profile-joined-events-list');
  if (!listEl) return;

  listEl.innerHTML = '<li class="joined-event-item"><p class="joined-event-meta">Loading your events...</p></li>';

  try {
    const response = await window.SantaApi.fetchEvents();
    const events = extractEventsFromResponse(response);

    if (events.length === 0) {
      listEl.innerHTML =
        '<li class="joined-event-item"><p class="joined-event-meta">You have not created or joined any events yet.</p></li>';
      return;
    }

    listEl.innerHTML = events
      .map(
        (evt) => `
          <li class="joined-event-item">
            <div>
              <p class="joined-event-name">${escapeHtml(evt.title)}</p>
              <p class="joined-event-meta">${escapeHtml(evt.role)} &bull; ${escapeHtml(formatLongDate(evt.date))} &bull; Budget $${escapeHtml(String(evt.budget))}</p>
            </div>
            <span class="event-status">${escapeHtml(evt.drawStatus)}</span>
          </li>
        `
      )
      .join('');
  } catch (error) {
    listEl.innerHTML = `<li class="joined-event-item"><p class="joined-event-meta">${escapeHtml((error && error.message) || 'Unable to load joined events.')}</p></li>`;
  }
}

function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
