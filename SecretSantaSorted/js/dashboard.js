/**
 * Secret Santa, Sorted — Dashboard JavaScript
 * Manages sample events, dynamic statistics, event filtering,
 * Create/Join/Details/Logout modals, and responsive sidebar navigation.
 */

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  initDashboard();
});

/**
 * Sample event dataset used until backend/AWS integration is connected.
 */
const sampleEvents = [
  {
    id: 'evt-1',
    title: 'Winter Office Exchange',
    group: 'Office & Team',
    role: 'Host',
    status: 'Upcoming',
    date: '2026-12-22',
    budget: 30,
    participants: 12,
    hostName: 'Alex Winter (You)',
    drawStatus: 'Ready to Draw',
    wishlistReady: true,
    notes: 'Meet in the main lounge at 4 PM with wrapped gifts and festive treats.'
  },
  {
    id: 'evt-2',
    title: 'North Pole Family Swap',
    group: 'Family',
    role: 'Joined',
    status: 'Upcoming',
    date: '2026-12-24',
    budget: 45,
    participants: 9,
    hostName: 'Elena Green',
    drawStatus: 'Match Assigned',
    wishlistReady: true,
    notes: 'Christmas Eve gift exchange around the fireplace.'
  },
  {
    id: 'evt-3',
    title: 'College Friends Secret Santa',
    group: 'Friends',
    role: 'Joined',
    status: 'Upcoming',
    date: '2026-12-28',
    budget: 25,
    participants: 8,
    hostName: 'Noah Holly',
    drawStatus: 'Match Assigned',
    wishlistReady: false,
    notes: 'Virtual video call unwrapping for everyone out of town.'
  },
  {
    id: 'evt-4',
    title: 'Book Club Holiday Swap',
    group: 'Club & Community',
    role: 'Host',
    status: 'Completed',
    date: '2026-12-10',
    budget: 20,
    participants: 10,
    hostName: 'Alex Winter (You)',
    drawStatus: 'Exchanged',
    wishlistReady: true,
    notes: 'Favorite hardcover read plus a handwritten bookmark note.'
  }
];

/**
 * Sample invite codes for demonstrating Join Event flow.
 */
const sampleInvites = {
  SANTA26: {
    id: 'evt-invite-santa26',
    title: 'Snowflake Makers Circle',
    group: 'Club & Community',
    role: 'Joined',
    status: 'Upcoming',
    date: '2026-12-23',
    budget: 35,
    participants: 14,
    hostName: 'Maya Frost',
    drawStatus: 'Open for Wishlists',
    wishlistReady: false,
    notes: 'Handmade or creative gifts preferred!'
  },
  SNOW26: {
    id: 'evt-invite-snow26',
    title: 'Neighborhood Cocoa & Gifts',
    group: 'Friends',
    role: 'Joined',
    status: 'Upcoming',
    date: '2026-12-26',
    budget: 25,
    participants: 7,
    hostName: 'Liam Pine',
    drawStatus: 'Open for Wishlists',
    wishlistReady: false,
    notes: 'Hot cocoa bar starts at 6 PM.'
  }
};

let activeFilter = 'all';

/**
 * Initializes all dashboard modules and renders initial sample data.
 */
function initDashboard() {
  initSidebarNavigation();
  initModalDismissHandlers();

  if (document.getElementById('recent-events-grid')) {
    initEventFilters();
    initCreateEventModal();
    initJoinEventModal();
    loadDashboardEvents();
  }

  if (document.getElementById('event-management-form')) {
    initEventManagementPage();
  }

  if (document.getElementById('assignment-reveal-stage')) {
    initResultAssignmentPage();
  }

  if (document.getElementById('profile-form')) {
    initProfilePage();
  }
}

/**
 * Fetches events from SantaApi.fetchEvents() (with sample fallback in placeholder mode)
 * and renders dashboard statistics, cards, and spotlight.
 */
async function loadDashboardEvents() {
  renderDashboard();

  try {
    const response = await window.SantaApi.fetchEvents();
    if (response.mode === 'live' && Array.isArray(response.data)) {
      sampleEvents.splice(0, sampleEvents.length, ...response.data);
      renderDashboard();
    }
  } catch (error) {
    showDashboardToast(error.message || 'Unable to load your events from the server.');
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

  const totalCount = sampleEvents.length;
  const joinedCount = sampleEvents.filter((evt) => evt.role === 'Joined').length;
  const upcomingCount = sampleEvents.filter((evt) => evt.status === 'Upcoming').length;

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

  const filtered = sampleEvents.filter((evt) => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'Upcoming') return evt.status === 'Upcoming';
    return evt.role === activeFilter;
  });

  gridEl.innerHTML = '';

  if (filtered.length === 0) {
    const emptyEl = document.createElement('p');
    emptyEl.className = 'events-empty';
    emptyEl.textContent = 'No events match this filter yet. Try creating or joining an exchange!';
    gridEl.appendChild(emptyEl);
    return;
  }

  filtered.forEach((evt) => {
    const card = document.createElement('article');
    card.className = 'event-card';

    const roleClass = evt.role === 'Host' ? 'role-host' : 'role-joined';
    card.innerHTML = `
      <div>
        <div class="event-card-top">
          <span class="event-role ${roleClass}">${escapeHtml(evt.role)}</span>
          <span class="event-status">${escapeHtml(evt.status)}</span>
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
            <strong>$${escapeHtml(String(evt.budget))}</strong>
          </div>
          <div>
            <span>Elves</span>
            <strong>${escapeHtml(String(evt.participants))}</strong>
          </div>
        </div>
        <button type="button" class="event-card-btn" data-view-event="${escapeHtml(evt.id)}">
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

  const upcomingList = sampleEvents
    .filter((evt) => evt.status === 'Upcoming')
    .sort((a, b) => a.date.localeCompare(b.date));

  if (upcomingList.length === 0) {
    container.innerHTML = `
      <p class="upcoming-desc">You have no upcoming gift exchanges scheduled yet. Create or join an event to get started!</p>
    `;
    return;
  }

  const nextEvent = upcomingList[0];
  const daysAway = getDaysUntil(nextEvent.date);
  const countdownText =
    daysAway > 0 ? `${daysAway} day${daysAway === 1 ? '' : 's'} remaining` : 'Exchange Day';

  container.innerHTML = `
    <span class="upcoming-countdown">&#10052; ${escapeHtml(countdownText)}</span>
    <h3 class="upcoming-name">${escapeHtml(nextEvent.title)}</h3>
    <p class="upcoming-desc">${escapeHtml(nextEvent.notes)}</p>

    <div class="upcoming-details">
      <div class="upcoming-row">
        <span>Exchange Date</span>
        <strong>${escapeHtml(formatLongDate(nextEvent.date))}</strong>
      </div>
      <div class="upcoming-row">
        <span>Gift Budget Cap</span>
        <strong>$${escapeHtml(String(nextEvent.budget))}</strong>
      </div>
      <div class="upcoming-row">
        <span>Draw Status</span>
        <strong>${escapeHtml(nextEvent.drawStatus)}</strong>
      </div>
    </div>

    <div class="upcoming-checklist">
      <div class="checklist-item">
        <span class="check-dot" aria-hidden="true"></span>
        <span>Event joined (${escapeHtml(String(nextEvent.participants))} participants)</span>
      </div>
      <div class="checklist-item">
        <span class="check-dot ${nextEvent.wishlistReady ? '' : 'is-pending'}" aria-hidden="true"></span>
        <span>${nextEvent.wishlistReady ? 'Your wishlist is ready' : 'Wishlist pending — add gift ideas'}</span>
      </div>
    </div>

    <div class="upcoming-actions">
      <button type="button" class="btn btn-green btn-sm" id="spotlight-details-btn">Event Details</button>
      <a href="wishlist.html" class="btn btn-outline-dark btn-sm">Update Wishlist</a>
    </div>
  `;

  const detailsBtn = document.getElementById('spotlight-details-btn');
  if (detailsBtn) {
    detailsBtn.addEventListener('click', () => openEventDetailsModal(nextEvent.id));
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
 * Initializes the Create Event button and modal form submission.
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

    if (!name || !date || !Number.isFinite(budget) || budget < 5) {
      if (errorEl) {
        errorEl.textContent = 'Please enter an event name, valid date, and budget of at least $5.';
        errorEl.hidden = false;
      }
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    window.SantaUI.setButtonLoading(submitBtn, true, 'Creating...');

    try {
      const apiResult = await window.SantaApi.createEvent({
        title: name,
        date,
        budget,
        group,
        notes
      });

      const newEvent =
        apiResult.mode === 'live' && apiResult.data
          ? apiResult.data
          : {
              id: `evt-${Date.now()}`,
              title: name,
              group,
              role: 'Host',
              status: 'Upcoming',
              date,
              budget,
              participants: 1,
              hostName: 'Alex Winter (You)',
              drawStatus: 'Inviting Participants',
              wishlistReady: false,
              notes: notes || 'Festive Secret Santa exchange created from your dashboard.'
            };

      sampleEvents.unshift(newEvent);
      activeFilter = 'all';
      document.querySelectorAll('.filter-pill').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-event-filter') === 'all');
      });

      renderDashboard();
      form.reset();
      if (dateInput) dateInput.value = '2026-12-25';
      closeModal('create-event-modal');
      showDashboardToast(`"${newEvent.title}" created!`);
    } catch (error) {
      if (errorEl) {
        errorEl.textContent = error.message || 'Unable to create event. Please try again.';
        errorEl.hidden = false;
      }
    } finally {
      window.SantaUI.setButtonLoading(submitBtn, false);
    }
  });
}

/**
 * Initializes the Join Event button and modal form submission.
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

    const matchedTemplate = sampleInvites[code];
    const eventId = matchedTemplate ? matchedTemplate.id : `evt-joined-${code}`;

    if (sampleEvents.some((evt) => evt.id === eventId)) {
      if (errorEl) {
        errorEl.textContent = `You have already joined the event for code ${code}.`;
        errorEl.hidden = false;
      }
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    window.SantaUI.setButtonLoading(submitBtn, true, 'Joining...');

    try {
      const apiResult = await window.SantaApi.joinEvent({ inviteCode: code });
      const joinedEvent =
        apiResult.mode === 'live' && apiResult.data
          ? apiResult.data
          : matchedTemplate
            ? { ...matchedTemplate }
            : {
                id: eventId,
                title: `Holiday Circle (${code})`,
                group: 'Friends',
                role: 'Joined',
                status: 'Upcoming',
                date: '2026-12-24',
                budget: 30,
                participants: 6,
                hostName: 'Santa Host',
                drawStatus: 'Open for Wishlists',
                wishlistReady: false,
                notes: `Joined using invite code ${code}.`
              };

      sampleEvents.unshift(joinedEvent);
      renderDashboard();
      form.reset();
      closeModal('join-event-modal');
      showDashboardToast(`Joined "${joinedEvent.title}"!`);
    } catch (error) {
      if (errorEl) {
        errorEl.textContent = error.message || 'Could not join event. Check your invite code.';
        errorEl.hidden = false;
      }
    } finally {
      window.SantaUI.setButtonLoading(submitBtn, false);
    }
  });
}

/**
 * Opens the Event Details modal populated with the selected event.
 * @param {string|null} eventId
 */
async function openEventDetailsModal(eventId) {
  let evt = sampleEvents.find((item) => item.id === eventId);
  if (!evt) return;

  try {
    const apiResult = await window.SantaApi.getEventDetails(eventId);
    if (apiResult.mode === 'live' && apiResult.data) {
      evt = apiResult.data;
    }
  } catch (error) {
    showDashboardToast(error.message || 'Unable to load latest event details.');
  }

  const eyebrowEl = document.getElementById('details-modal-eyebrow');
  const titleEl = document.getElementById('details-modal-title');
  const bodyEl = document.getElementById('details-modal-body');

  if (eyebrowEl) eyebrowEl.textContent = `${evt.group} • ${evt.role}`;
  if (titleEl) titleEl.textContent = evt.title;
  if (bodyEl) {
    bodyEl.innerHTML = `
      <p>${escapeHtml(evt.notes)}</p>
      <div class="details-summary-box">
        <div class="upcoming-row"><span>Host</span><strong>${escapeHtml(evt.hostName)}</strong></div>
        <div class="upcoming-row"><span>Exchange Date</span><strong>${escapeHtml(formatLongDate(evt.date))}</strong></div>
        <div class="upcoming-row"><span>Budget Cap</span><strong>$${escapeHtml(String(evt.budget))}</strong></div>
        <div class="upcoming-row"><span>Participants</span><strong>${escapeHtml(String(evt.participants))} Elves</strong></div>
        <div class="upcoming-row"><span>Draw Status</span><strong>${escapeHtml(evt.drawStatus)}</strong></div>
      </div>
    `;
  }

  openModal('event-details-modal');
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

/**
 * Opens a modal by element ID.
 * @param {string} modalId
 */
function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.hidden = false;

  const firstInput = modal.querySelector('input, select, button');
  if (firstInput) firstInput.focus();
}

/**
 * Closes a modal by element ID.
 * @param {string} modalId
 */
function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.hidden = true;
}

/**
 * Displays a transient toast notification in the bottom-right corner.
 * @param {string} message
 */
function showDashboardToast(message) {
  window.SantaUI.showToast(message);
}

/**
 * Formats YYYY-MM-DD as a compact date like "Dec 22".
 * @param {string} isoDate
 * @returns {string}
 */
function formatShortDate(isoDate) {
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Formats YYYY-MM-DD as a full readable date like "Dec 22, 2026".
 * @param {string} isoDate
 * @returns {string}
 */
function formatLongDate(isoDate) {
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Computes whole days remaining until an ISO date string.
 * @param {string} isoDate
 * @returns {number}
 */
function getDaysUntil(isoDate) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(target.getTime())) return 0;
  return Math.max(0, Math.ceil((target - today) / (1000 * 60 * 60 * 24)));
}

/**
 * Escapes HTML special characters before injecting sample text into templates.
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return window.SantaUI.escapeHtml(value);
}

/* ==========================================================================
   Event Management Page Logic (event.html)
   ========================================================================== */

const eventManagementRecords = [
  {
    id: 'mgmt-1',
    name: 'Winter Office Exchange',
    description:
      'Annual team holiday celebration with wrapped gifts, hot cocoa, and festive trivia in the main lounge.',
    organizer: 'Alex Winter',
    eventDate: '2026-12-22',
    exchangeDate: '2026-12-22',
    minBudget: 20,
    maxBudget: 35,
    maxParticipants: 16,
    participants: ['Alex Winter', 'Elena Green', 'Noah Holly', 'Maya Frost', 'Liam Pine', 'Clara Snow'],
    location: 'Main Office Lounge & Zoom',
    status: 'Upcoming'
  },
  {
    id: 'mgmt-2',
    name: 'North Pole Family Swap',
    description:
      'Cozy Christmas Eve family gift exchange around the fireplace with handwritten holiday cards.',
    organizer: 'Elena Green',
    eventDate: '2026-12-24',
    exchangeDate: '2026-12-24',
    minBudget: 30,
    maxBudget: 50,
    maxParticipants: 12,
    participants: ['Elena Green', 'Alex Winter', 'Sam Birch', 'Grace Bell'],
    location: 'Green Family Home',
    status: 'Matches Drawn'
  },
  {
    id: 'mgmt-3',
    name: 'Book Club Holiday Swap',
    description:
      'Share your favorite hardcover read of the year paired with a seasonal tea or bookmark.',
    organizer: 'Alex Winter',
    eventDate: '2026-12-10',
    exchangeDate: '2026-12-10',
    minBudget: 15,
    maxBudget: 25,
    maxParticipants: 10,
    participants: ['Alex Winter', 'Maya Frost', 'Noah Holly', 'Ruby Star', 'Owen Cedar'],
    location: 'Cornerstone Cafe',
    status: 'Completed'
  }
];

let selectedManagedEventId = eventManagementRecords[0].id;

/**
 * Initializes the Create Event form, validation, Cancel action, and Event Details viewer.
 */
function initEventManagementPage() {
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
      participantsVal < 3 ||
      participantsVal > 500
    ) {
      valid =
        setManagedError('maxParticipants', 'Enter between 3 and 500 participants.') && valid;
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
      const createdEvent =
        apiResult.mode === 'live' && apiResult.data
          ? apiResult.data
          : {
              id: `mgmt-${Date.now()}`,
              ...payload,
              organizer: 'Alex Winter',
              participants: ['Alex Winter'],
              status: 'Open for Invites'
            };

      eventManagementRecords.unshift(createdEvent);
      selectedManagedEventId = createdEvent.id;
      renderManagedEventTabs();
      renderManagedEventDetails();

      form.reset();
      Object.keys(fields).forEach((key) => clearManagedError(key, false));
      showManagedAlert('success', `"${createdEvent.name}" created and displayed in Event Details.`);
      showDashboardToast(`Event "${createdEvent.name}" created!`);
    } catch (error) {
      showManagedAlert('error', error.message || 'Unable to create event. Please try again.');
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

  renderManagedEventTabs();
  renderManagedEventDetails();
}

/**
 * Renders the sample event selector pills in the Event Details section.
 */
function renderManagedEventTabs() {
  const tabsEl = document.getElementById('sample-event-tabs');
  if (!tabsEl) return;

  tabsEl.innerHTML = '';

  eventManagementRecords.forEach((record) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-pill ${record.id === selectedManagedEventId ? 'is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(record.id === selectedManagedEventId));
    btn.textContent = record.name;

    btn.addEventListener('click', () => {
      selectedManagedEventId = record.id;
      renderManagedEventTabs();
      renderManagedEventDetails();
    });

    tabsEl.appendChild(btn);
  });
}

/**
 * Renders the currently selected event inside the Event Details panel.
 */
function renderManagedEventDetails() {
  const cardEl = document.getElementById('event-details-card');
  if (!cardEl) return;

  const evt =
    eventManagementRecords.find((item) => item.id === selectedManagedEventId) ||
    eventManagementRecords[0];

  if (!evt) return;

  const participantChips = evt.participants
    .map((person) => `<span class="participant-chip">${escapeHtml(person)}</span>`)
    .join('');

  cardEl.innerHTML = `
    <div class="detail-header">
      <div>
        <h3 class="detail-title">${escapeHtml(evt.name)}</h3>
        <p class="detail-organizer">Organizer: <strong>${escapeHtml(evt.organizer)}</strong></p>
      </div>
      <span class="event-status">${escapeHtml(evt.status)}</span>
    </div>

    <p class="detail-description">${escapeHtml(evt.description)}</p>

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
        <span class="detail-kpi-value">${escapeHtml(String(evt.participants.length))} / ${escapeHtml(String(evt.maxParticipants))} Joined</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Location</span>
        <span class="detail-kpi-value">${escapeHtml(evt.location)}</span>
      </div>
      <div class="detail-kpi-box">
        <span class="detail-kpi-label">Event Status</span>
        <span class="detail-kpi-value">${escapeHtml(evt.status)}</span>
      </div>
    </div>

    <div class="detail-participants-block">
      <p class="detail-participants-title">Participants (${escapeHtml(String(evt.participants.length))})</p>
      <div class="participant-chips">
        ${participantChips}
      </div>
    </div>
  `;
}

/* ==========================================================================
   Assignment Result Page Logic (result.html)
   Security note: Only a single assignment for the authenticated participant
   is modeled here. Never expose all participants' pairings to the client.
   ========================================================================== */

const SAMPLE_MY_ASSIGNMENT = {
  eventId: 'evt-1',
  eventName: 'Winter Office Exchange',
  exchangeDate: '2026-12-22',
  recipient: {
    fullName: 'Elena Green',
    initials: 'EG',
    budgetRange: '$20 – $35',
    wishlist: [
      {
        name: 'Ceramic Pour-Over Coffee Dripper',
        category: 'Home & Kitchen',
        estimatedPrice: '$28',
        notes: 'Forest green or cream ceramic finish preferred.'
      },
      {
        name: 'Cozy Knit Wool Socks',
        category: 'Cozy & Apparel',
        estimatedPrice: '$22',
        notes: 'Women’s size M; warm winter patterns welcome.'
      },
      {
        name: 'Single-Origin Dark Roast Beans',
        category: 'Snacks & Drinks',
        estimatedPrice: '$24',
        notes: 'Whole bean preferred, chocolatey flavor notes.'
      }
    ],
    preferences: {
      favoriteColors: 'Forest Green, Cream, Warm Gold',
      hobbies: 'Morning coffee rituals, reading mystery novels, winter baking',
      giftStyle: 'Practical, cozy, or handmade treats',
      avoidances: 'No scented candles or hazelnut items (allergy)'
    }
  }
};

/**
 * Backend API Adapter prepared for secure authenticated assignment fetch.
 * In production, API Gateway + Cognito JWT authorizer derives the participant
 * from the verified token's `sub` claim and returns only their match.
 */
const AssignmentApi = {
  async fetchMyAssignment(eventId = SAMPLE_MY_ASSIGNMENT.eventId) {
    const response = await window.SantaApi.getSecretSantaAssignment(eventId);
    if (response.mode === 'live' && response.data) {
      return response.data;
    }
    return SAMPLE_MY_ASSIGNMENT;
  }
};

/**
 * Initializes the "Reveal My Person" flow and gift box animation on result.html.
 */
function initResultAssignmentPage() {
  const revealBtn = document.getElementById('reveal-person-btn');
  const hideBtn = document.getElementById('hide-person-btn');
  const promptEl = document.getElementById('gift-box-prompt');
  const revealedEl = document.getElementById('assignment-revealed-card');
  const illustrationEl = document.getElementById('gift-illustration');

  if (!revealBtn || !promptEl || !revealedEl) return;

  revealBtn.addEventListener('click', async () => {
    window.SantaUI.setButtonLoading(revealBtn, true, 'Unwrapping...');

    if (illustrationEl) {
      illustrationEl.classList.add('is-opening');
    }

    try {
      const assignment = await AssignmentApi.fetchMyAssignment();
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
      showDashboardToast(error.message || 'Unable to load your assignment right now.');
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

/**
 * Clears sensitive assignment details from DOM elements when hidden.
 */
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

/**
 * Populates the single recipient's name, wishlist, preferences, and budget range.
 * @param {typeof SAMPLE_MY_ASSIGNMENT} assignment
 */
function populateAssignmentCard(assignment) {
  const { recipient } = assignment;

  const avatarEl = document.getElementById('assigned-avatar');
  const nameEl = document.getElementById('assigned-person-name');
  const metaEl = document.getElementById('assigned-event-meta');
  const budgetEl = document.getElementById('assigned-budget');
  const wishlistEl = document.getElementById('assigned-wishlist');
  const prefsEl = document.getElementById('assigned-preferences');

  if (avatarEl) avatarEl.textContent = recipient.initials;
  if (nameEl) nameEl.textContent = recipient.fullName;
  if (metaEl) {
    metaEl.textContent = `${assignment.eventName} • Exchange Date: ${formatLongDate(assignment.exchangeDate)}`;
  }
  if (budgetEl) budgetEl.textContent = recipient.budgetRange;

  if (wishlistEl) {
    wishlistEl.innerHTML = recipient.wishlist
      .map(
        (item) => `
          <li class="assigned-wish-item">
            <div class="assigned-wish-top">
              <strong>${escapeHtml(item.name)}</strong>
              <span class="gift-price-badge">${escapeHtml(item.estimatedPrice)}</span>
            </div>
            <p class="assigned-wish-notes">${escapeHtml(item.category)} &mdash; ${escapeHtml(item.notes)}</p>
          </li>
        `
      )
      .join('');
  }

  if (prefsEl) {
    const prefRows = [
      ['Favorite Colors', recipient.preferences.favoriteColors],
      ['Hobbies & Interests', recipient.preferences.hobbies],
      ['Preferred Gift Style', recipient.preferences.giftStyle],
      ['Allergies / Avoid', recipient.preferences.avoidances]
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
   Prepared for future AWS Cognito user attribute integration.
   ========================================================================== */

let sampleProfile = {
  sub: 'sample-cognito-sub-001',
  fullName: 'Alex Winter',
  email: 'alex.winter@example.com',
  phone: '+1 (555) 234-5678',
  emailNotifications: true,
  privacyMode: true
};

const PROFILE_PHONE_PATTERN = /^[\d\s()+-]{7,20}$/;

/**
 * Backend API Adapter prepared for AWS Cognito user attribute updates.
 */
const CognitoProfileApi = {
  async fetchProfile() {
    const response = await window.SantaApi.getUserProfile();
    if (response.mode === 'live' && response.data) {
      sampleProfile = { ...sampleProfile, ...response.data };
    }
    return { ...sampleProfile };
  },

  async updateProfile(updates) {
    const response = await window.SantaApi.updateUserProfile(updates);
    if (response.mode === 'live' && response.data) {
      sampleProfile = { ...sampleProfile, ...response.data };
      return { ...sampleProfile };
    }
    sampleProfile = { ...sampleProfile, ...updates };
    return { ...sampleProfile };
  }
};

/**
 * Initializes profile fields, Edit/Save/Cancel workflow, validation,
 * Joined Events list, and Account Settings controls on profile.html.
 */
async function initProfilePage() {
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
    isValidEmail,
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

  const syncProfileDisplay = (profileData) => {
    fields.fullName.value = profileData.fullName;
    fields.email.value = profileData.email;
    fields.phone.value = profileData.phone || '';

    const initials = getInitials(profileData.fullName);
    const displayNameEl = document.getElementById('profile-page-title');
    const displayEmailEl = document.getElementById('profile-display-email');
    const avatarPreviewEl = document.getElementById('profile-avatar-preview');
    const sidebarAvatarEl = document.getElementById('sidebar-user-avatar');
    const sidebarNameEl = document.getElementById('sidebar-user-name');
    const topbarAvatarEl = document.getElementById('topbar-user-avatar');

    if (displayNameEl) displayNameEl.textContent = profileData.fullName;
    if (displayEmailEl) displayEmailEl.textContent = profileData.email;
    if (avatarPreviewEl) avatarPreviewEl.textContent = initials;
    if (sidebarAvatarEl) sidebarAvatarEl.textContent = initials;
    if (sidebarNameEl) sidebarNameEl.textContent = profileData.fullName;
    if (topbarAvatarEl) topbarAvatarEl.textContent = initials;
  };

  const setEditingMode = (isEditing) => {
    Object.values(fields).forEach((input) => {
      if (input) input.readOnly = !isEditing;
    });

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

    const email = fields.email.value.trim();
    if (!email) {
      valid = setFieldError('email', 'Email address is required.') && valid;
    } else if (!isValidEmail(email)) {
      valid = setFieldError('email', 'Please enter a valid email address.') && valid;
    } else {
      clearFieldError('email', true);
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

  try {
    const initialData = await CognitoProfileApi.fetchProfile();
    syncProfileDisplay(initialData);
  } catch (error) {
    showProfileAlert('error', error.message || 'Unable to load profile details.');
  }
  setEditingMode(false);
  renderProfileJoinedEvents();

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
        showProfileAlert('error', error.message || 'Unable to restore profile details.');
      }
      hideProfileAlert();
      setEditingMode(false);
      showDashboardToast('Profile edits cancelled.');
    });
  }

  ['fullName', 'email', 'phone'].forEach((key) => {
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
        email: fields.email.value.trim(),
        phone: fields.phone.value.trim()
      });

      syncProfileDisplay(updated);
      setEditingMode(false);
      showProfileAlert(
        'success',
        'Profile updated! Ready to sync attributes with AWS Cognito when backend integration is added.'
      );
      showDashboardToast('Profile changes saved.');
    } catch (error) {
      showProfileAlert(
        'error',
        error.message || 'Unable to save profile changes. Please try again.'
      );
    } finally {
      window.SantaUI.setButtonLoading(saveBtn, false);
      if (saveBtn && !fields.fullName.readOnly) {
        saveBtn.disabled = false;
      }
    }
  });

  if (avatarBtn) {
    avatarBtn.addEventListener('click', () => {
      showDashboardToast('Profile picture upload will connect to Amazon S3 in the backend phase.');
    });
  }

  if (changePasswordBtn) {
    changePasswordBtn.addEventListener('click', () => {
      showDashboardToast('Password updates will use AWS Cognito changePassword once connected.');
    });
  }

  if (emailToggle) {
    emailToggle.addEventListener('change', () => {
      sampleProfile.emailNotifications = emailToggle.checked;
      showDashboardToast(
        emailToggle.checked ? 'Email notifications enabled.' : 'Email notifications paused.'
      );
    });
  }

  if (privacyToggle) {
    privacyToggle.addEventListener('change', () => {
      sampleProfile.privacyMode = privacyToggle.checked;
      showDashboardToast(
        privacyToggle.checked
          ? 'Secret match privacy mode enabled.'
          : 'Secret match privacy mode disabled.'
      );
    });
  }
}

/**
 * Renders the user's joined Secret Santa events on profile.html.
 */
function renderProfileJoinedEvents() {
  const listEl = document.getElementById('profile-joined-events-list');
  if (!listEl) return;

  const joined = sampleEvents.filter((evt) => evt.role === 'Joined' || evt.status === 'Upcoming');

  listEl.innerHTML = joined
    .map(
      (evt) => `
        <li class="joined-event-item">
          <div>
            <p class="joined-event-name">${escapeHtml(evt.title)}</p>
            <p class="joined-event-meta">${escapeHtml(formatLongDate(evt.date))} &bull; Budget $${escapeHtml(String(evt.budget))}</p>
          </div>
          <span class="event-status">${escapeHtml(evt.status)}</span>
        </li>
      `
    )
    .join('');
}

/**
 * Derives 1–2 uppercase initials from a full name for avatar placeholders.
 * @param {string} name
 * @returns {string}
 */
function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
