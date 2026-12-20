/**
 * Secret Santa, Sorted — Event-Scoped Wishlist Management Script
 * Loads the authenticated user's events, retrieves wishlists per selected event,
 * saves via POST /wishlist, updates via PUT /wishlist/:eventId/:giftId, and
 * deletes via DELETE /wishlist/:eventId/:giftId with full backend reload after mutations.
 */

'use strict';

document.addEventListener('DOMContentLoaded', async () => {
  if (document.getElementById('wishlist-form')) {
    if (window.SantaApi && typeof window.SantaApi.getAuthSession === 'function') {
      const session = await window.SantaApi.getAuthSession();
      if (!session) return;
    }
    initWishlistPage();
  }
});

let wishlistItems = [];
let availableEvents = [];
let selectedEventId = '';
let activeCategoryFilter = 'all';

const WishlistApi = {
  async listUserEvents() {
    const response = await window.SantaApi.fetchEvents();
    const events =
      response && response.data && Array.isArray(response.data.events)
        ? response.data.events
        : Array.isArray(response && response.data)
          ? response.data
          : [];
    availableEvents = events;
    return events;
  },

  async listItems(eventId) {
    if (!eventId) {
      wishlistItems = [];
      return [];
    }
    const response = await window.SantaApi.getWishlist(eventId);
    const data = response && response.data ? response.data : {};
    const items = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data)
        ? data
        : [];
    wishlistItems = items.map((item) => ({
      ...item,
      estimatedPrice: Number(item.estimatedPrice || 0),
      productLink: item.productLink || ''
    }));
    return [...wishlistItems];
  },

  async addItem(eventId, itemPayload) {
    const nextItems = [
      ...wishlistItems.map((item) => ({
        giftId: item.giftId,
        name: item.name,
        description: item.description,
        category: item.category,
        estimatedPrice: Number(item.estimatedPrice),
        productLink: item.productLink || ''
      })),
      itemPayload
    ];

    const response = await window.SantaApi.saveWishlist(eventId, nextItems);
    const saved =
      response && response.data && response.data.wishlist
        ? response.data.wishlist
        : response && response.data;
    return saved;
  },

  async updateItem(eventId, giftId, updates) {
    const response = await window.SantaApi.updateWishlistItem(eventId, giftId, updates);
    return (response && response.data && response.data.item) || (response && response.data);
  },

  async deleteItem(eventId, giftId) {
    await window.SantaApi.deleteWishlistItem(eventId, giftId);
    return true;
  }
};

/**
 * Initializes event selector, wishlist form, category filters, and persisted card rendering.
 */
async function initWishlistPage() {
  const { setFieldError, clearFieldError, showFormAlert, hideFormAlert, showToast } = window.SantaUI;

  const form = document.getElementById('wishlist-form');
  const eventSelect = document.getElementById('wishlist-event-select');
  const focusBtn = document.getElementById('focus-add-gift-btn');
  const cancelEditBtn = document.getElementById('cancel-gift-edit-btn');
  const saveBtn = document.getElementById('save-gift-btn');
  const alertEl = document.getElementById('wishlist-form-alert');

  const fields = {
    editingId: document.getElementById('editing-gift-id'),
    name: document.getElementById('gift-name'),
    description: document.getElementById('gift-description'),
    category: document.getElementById('gift-category'),
    price: document.getElementById('gift-price'),
    link: document.getElementById('gift-link')
  };

  const errors = {
    name: document.getElementById('gift-name-error'),
    description: document.getElementById('gift-description-error'),
    category: document.getElementById('gift-category-error'),
    price: document.getElementById('gift-price-error'),
    link: document.getElementById('gift-link-error')
  };

  const resetFormMode = () => {
    const preservedEventId = selectedEventId;
    form.reset();
    if (eventSelect && preservedEventId) {
      eventSelect.value = preservedEventId;
    }
    fields.editingId.value = '';
    hideFormAlert(alertEl);
    ['name', 'description', 'category', 'price', 'link'].forEach((key) =>
      clearFieldError(fields[key], errors[key], false)
    );

    const heading = document.getElementById('gift-form-heading');
    const subtitle = document.getElementById('gift-form-subtitle');
    const badge = document.getElementById('gift-form-badge');

    if (heading) heading.textContent = 'Add a Gift';
    if (subtitle) subtitle.textContent = 'Add an item to your selected event wishlist';
    if (badge) badge.textContent = 'New Gift';
    if (saveBtn) {
      delete saveBtn.dataset.originalLabel;
      saveBtn.textContent = 'Add Gift';
      saveBtn.disabled = !selectedEventId;
    }
    if (cancelEditBtn) cancelEditBtn.hidden = true;
  };

  const validateGiftForm = () => {
    let valid = true;

    if (!selectedEventId) {
      valid = false;
    }

    const name = fields.name.value.trim();
    if (!name) {
      valid = setFieldError(fields.name, errors.name, 'Gift name is required.') && valid;
    } else if (name.length < 2) {
      valid =
        setFieldError(fields.name, errors.name, 'Gift name must be at least 2 characters.') &&
        valid;
    } else {
      clearFieldError(fields.name, errors.name, true);
    }

    const description = fields.description.value.trim();
    if (!description) {
      valid =
        setFieldError(fields.description, errors.description, 'Gift description is required.') &&
        valid;
    } else if (description.length < 5) {
      valid =
        setFieldError(
          fields.description,
          errors.description,
          'Please provide a brief description (5+ characters).'
        ) && valid;
    } else {
      clearFieldError(fields.description, errors.description, true);
    }

    const category = fields.category.value.trim();
    if (!category) {
      valid =
        setFieldError(fields.category, errors.category, 'Please select a gift category.') && valid;
    } else {
      clearFieldError(fields.category, errors.category, true);
    }

    const price = Number(fields.price.value);
    if (!fields.price.value || !Number.isFinite(price) || price <= 0) {
      valid =
        setFieldError(
          fields.price,
          errors.price,
          'Enter a valid estimated price greater than $0.'
        ) && valid;
    } else {
      clearFieldError(fields.price, errors.price, true);
    }

    const rawLink = fields.link.value.trim();
    if (rawLink) {
      if (!isSafeHttpUrl(rawLink)) {
        valid =
          setFieldError(
            fields.link,
            errors.link,
            'Enter a valid link starting with https:// or http://'
          ) && valid;
      } else {
        clearFieldError(fields.link, errors.link, true);
      }
    } else {
      clearFieldError(fields.link, errors.link, false);
    }

    return valid;
  };

  ['name', 'description', 'category', 'price', 'link'].forEach((key) => {
    const input = fields[key];
    if (!input) return;
    const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
    input.addEventListener(eventName, () => {
      if (input.classList.contains('is-invalid')) {
        validateGiftForm();
      }
    });
  });

  if (focusBtn) {
    focusBtn.addEventListener('click', () => {
      resetFormMode();
      document.getElementById('gift-form-section')?.scrollIntoView({ behavior: 'smooth' });
      fields.name.focus();
    });
  }

  if (cancelEditBtn) {
    cancelEditBtn.addEventListener('click', () => {
      resetFormMode();
      showToast('Edit cancelled.');
    });
  }

  if (eventSelect) {
    eventSelect.addEventListener('change', async () => {
      selectedEventId = eventSelect.value;
      resetFormMode();
      activeCategoryFilter = 'all';
      await refreshWishlistView();
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);

    if (!selectedEventId) {
      showFormAlert(alertEl, 'error', 'Please select or join an event before saving a wishlist item.');
      return;
    }

    if (!validateGiftForm()) {
      showFormAlert(alertEl, 'error', 'Please complete all required fields correctly.');
      const firstInvalid = form.querySelector('.is-invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const payload = {
      name: fields.name.value.trim(),
      description: fields.description.value.trim(),
      category: fields.category.value.trim(),
      estimatedPrice: Number(Number(fields.price.value).toFixed(2)),
      productLink: fields.link.value.trim()
    };

    const editingId = fields.editingId.value;
    window.SantaUI.setButtonLoading(
      saveBtn,
      true,
      editingId ? 'Saving Changes...' : 'Adding Gift...'
    );

    try {
      if (editingId) {
        await WishlistApi.updateItem(selectedEventId, editingId, payload);
        resetFormMode();
        await refreshWishlistView();
        showFormAlert(alertEl, 'success', `"${payload.name}" updated on your wishlist!`);
        showToast(`Updated "${payload.name}"!`);
      } else {
        await WishlistApi.addItem(selectedEventId, payload);
        resetFormMode();
        activeCategoryFilter = 'all';
        await refreshWishlistView();
        showFormAlert(alertEl, 'success', `"${payload.name}" saved to your event wishlist!`);
        showToast(`Saved "${payload.name}"!`);
      }
    } catch (error) {
      showFormAlert(
        alertEl,
        'error',
        (error && error.message) || 'Could not save wishlist item. Please try again.'
      );
    } finally {
      window.SantaUI.setButtonLoading(saveBtn, false);
      if (saveBtn && !selectedEventId) {
        saveBtn.disabled = true;
      }
    }
  });

  await loadWishlistEvents();
}

/**
 * Loads authenticated user events into #wishlist-event-select and loads the selected wishlist.
 */
async function loadWishlistEvents() {
  const eventSelect = document.getElementById('wishlist-event-select');
  const saveBtn = document.getElementById('save-gift-btn');
  const alertEl = document.getElementById('wishlist-form-alert');
  const grid = document.getElementById('wishlist-cards-grid');

  if (grid) {
    grid.innerHTML = '<p class="events-empty">Loading your events and wishlist...</p>';
  }
  if (saveBtn) saveBtn.disabled = true;

  try {
    const events = await WishlistApi.listUserEvents();
    const urlParams = new URLSearchParams(window.location.search);
    const requestedEventId = urlParams.get('eventId');

    if (eventSelect) {
      eventSelect.innerHTML = '';
      if (events.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No events found — create or join an event first';
        eventSelect.appendChild(opt);
        eventSelect.disabled = true;
      } else {
        eventSelect.disabled = false;
        events.forEach((evt) => {
          const opt = document.createElement('option');
          opt.value = evt.eventId;
          const roleLabel = evt.role === 'HOST' ? 'Host' : 'Joined';
          opt.textContent = `${evt.name} (${roleLabel} • ${evt.eventDate || ''})`;
          eventSelect.appendChild(opt);
        });
      }
    }

    if (events.length === 0) {
      selectedEventId = '';
      wishlistItems = [];
      updateWishlistSummary([]);
      renderCategoryFilters([]);
      if (grid) {
        grid.innerHTML =
          '<p class="events-empty">You have not joined or created any Secret Santa events yet. Visit the Dashboard to create or join an event first.</p>';
      }
      if (saveBtn) saveBtn.disabled = true;
      return;
    }

    const matchingEvent =
      requestedEventId && events.find((evt) => evt.eventId === requestedEventId);
    selectedEventId = matchingEvent ? matchingEvent.eventId : events[0].eventId;
    if (eventSelect) eventSelect.value = selectedEventId;
    if (saveBtn) saveBtn.disabled = false;

    await refreshWishlistView();
  } catch (error) {
    selectedEventId = '';
    wishlistItems = [];
    updateWishlistSummary([]);
    renderCategoryFilters([]);
    if (eventSelect) {
      eventSelect.innerHTML = '<option value="">Unable to load events</option>';
      eventSelect.disabled = true;
    }
    const msg = (error && error.message) || 'Unable to load your events.';
    window.SantaUI.showFormAlert(alertEl, 'error', msg);
    if (grid) {
      grid.innerHTML = `<p class="events-empty">${window.SantaUI.escapeHtml(msg)}</p>`;
    }
  }
}

/**
 * Populates the form with an existing gift item for editing.
 * @param {string} giftId
 */
function startEditGift(giftId) {
  const item = wishlistItems.find((entry) => entry.giftId === giftId);
  if (!item) return;

  document.getElementById('editing-gift-id').value = item.giftId;
  document.getElementById('gift-name').value = item.name;
  document.getElementById('gift-description').value = item.description;
  document.getElementById('gift-category').value = item.category;
  document.getElementById('gift-price').value = String(item.estimatedPrice);
  document.getElementById('gift-link').value = item.productLink || '';

  const heading = document.getElementById('gift-form-heading');
  const subtitle = document.getElementById('gift-form-subtitle');
  const badge = document.getElementById('gift-form-badge');
  const saveBtn = document.getElementById('save-gift-btn');
  const cancelEditBtn = document.getElementById('cancel-gift-edit-btn');

  if (heading) heading.textContent = 'Edit Gift';
  if (subtitle) subtitle.textContent = `Updating "${item.name}"`;
  if (badge) badge.textContent = 'Editing';
  if (saveBtn) {
    delete saveBtn.dataset.originalLabel;
    saveBtn.textContent = 'Save Changes';
  }
  if (cancelEditBtn) cancelEditBtn.hidden = false;

  document.getElementById('gift-form-section')?.scrollIntoView({ behavior: 'smooth' });
  document.getElementById('gift-name')?.focus();
}

/**
 * Deletes a wishlist item on the backend and reloads the persisted list.
 * @param {string} giftId
 * @param {HTMLButtonElement|null} triggerBtn
 */
async function handleDeleteGift(giftId, triggerBtn) {
  const target = wishlistItems.find((entry) => entry.giftId === giftId);
  if (!target || !selectedEventId) return;

  const alertEl = document.getElementById('wishlist-form-alert');
  window.SantaUI.hideFormAlert(alertEl);
  window.SantaUI.setButtonLoading(triggerBtn, true, 'Deleting...');

  try {
    await WishlistApi.deleteItem(selectedEventId, giftId);

    const editingInput = document.getElementById('editing-gift-id');
    if (editingInput && editingInput.value === giftId) {
      document.getElementById('cancel-gift-edit-btn')?.click();
    }

    await refreshWishlistView();
    window.SantaUI.showToast(`Removed "${target.name}" from your wishlist.`);
  } catch (error) {
    const msg = (error && error.message) || 'Unable to delete gift item.';
    window.SantaUI.showFormAlert(alertEl, 'error', msg);
    window.SantaUI.showToast(msg);
    window.SantaUI.setButtonLoading(triggerBtn, false);
  }
}

/**
 * Fetches persisted items for the selected event and updates summary totals, filters, and cards.
 */
async function refreshWishlistView() {
  const grid = document.getElementById('wishlist-cards-grid');
  const alertEl = document.getElementById('wishlist-form-alert');

  if (!selectedEventId) {
    wishlistItems = [];
    updateWishlistSummary([]);
    renderCategoryFilters([]);
    renderWishlistCards([]);
    return;
  }

  if (grid) {
    grid.innerHTML = '<p class="events-empty">Loading wishlist...</p>';
  }

  try {
    const items = await WishlistApi.listItems(selectedEventId);
    updateWishlistSummary(items);
    renderCategoryFilters(items);
    renderWishlistCards(items);
  } catch (error) {
    wishlistItems = [];
    updateWishlistSummary([]);
    renderCategoryFilters([]);
    const msg = (error && error.message) || 'Unable to load wishlist items.';
    window.SantaUI.showFormAlert(alertEl, 'error', msg);
    window.SantaUI.showToast(msg);
    if (grid) {
      grid.innerHTML = `<p class="events-empty">${window.SantaUI.escapeHtml(msg)}</p>`;
    }
  }
}

/**
 * Updates total gift count and total estimated wishlist value.
 * @param {Array} items
 */
function updateWishlistSummary(items) {
  const totalValueEl = document.getElementById('wishlist-total-value');
  const countEl = document.getElementById('wishlist-item-count');

  const totalValue = items.reduce((sum, item) => sum + Number(item.estimatedPrice || 0), 0);

  if (totalValueEl) totalValueEl.textContent = formatCurrency(totalValue);
  if (countEl) countEl.textContent = String(items.length);
}

/**
 * Renders category filter pills from the currently saved gifts.
 * @param {Array} items
 */
function renderCategoryFilters(items) {
  const container = document.getElementById('wishlist-category-filters');
  if (!container) return;

  const categories = ['all', ...new Set(items.map((item) => item.category).filter(Boolean))];
  if (!categories.includes(activeCategoryFilter)) {
    activeCategoryFilter = 'all';
  }

  container.innerHTML = '';

  categories.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-pill ${cat === activeCategoryFilter ? 'is-active' : ''}`;
    btn.textContent = cat === 'all' ? 'All' : cat;

    btn.addEventListener('click', () => {
      activeCategoryFilter = cat;
      renderCategoryFilters(items);
      renderWishlistCards(items);
    });

    container.appendChild(btn);
  });
}

/**
 * Renders wishlist gift cards with Edit and Delete actions.
 * @param {Array} items
 */
function renderWishlistCards(items) {
  const grid = document.getElementById('wishlist-cards-grid');
  if (!grid) return;

  const visibleItems =
    activeCategoryFilter === 'all'
      ? items
      : items.filter((item) => item.category === activeCategoryFilter);

  grid.innerHTML = '';

  if (visibleItems.length === 0) {
    const emptyEl = document.createElement('p');
    emptyEl.className = 'events-empty';
    emptyEl.textContent =
      'No gifts saved for this event yet. Use the form on the left to add your first holiday gift idea!';
    grid.appendChild(emptyEl);
    return;
  }

  visibleItems.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'gift-card';
    const { escapeHtml } = window.SantaUI;

    const linkMarkup =
      item.productLink && isSafeHttpUrl(item.productLink)
        ? `<a href="${escapeHtml(item.productLink)}" class="gift-product-link" target="_blank" rel="noopener noreferrer">View Product Link &#8599;</a>`
        : '<span class="gift-no-link">No product link added</span>';

    card.innerHTML = `
      <div>
        <div class="gift-card-top">
          <span class="gift-category-pill">${escapeHtml(item.category)}</span>
          <span class="gift-price-badge">${escapeHtml(formatCurrency(item.estimatedPrice))}</span>
        </div>
        <h3 class="gift-title">${escapeHtml(item.name)}</h3>
        <p class="gift-description">${escapeHtml(item.description)}</p>
      </div>
      <div>
        <div class="gift-link-row">${linkMarkup}</div>
        <div class="gift-card-actions">
          <button type="button" class="btn-card-edit" data-edit-gift="${escapeHtml(item.giftId)}">
            Edit
          </button>
          <button type="button" class="btn-card-delete" data-delete-gift="${escapeHtml(item.giftId)}">
            Delete
          </button>
        </div>
      </div>
    `;

    grid.appendChild(card);
  });

  grid.querySelectorAll('[data-edit-gift]').forEach((btn) => {
    btn.addEventListener('click', () => {
      startEditGift(btn.getAttribute('data-edit-gift'));
    });
  });

  grid.querySelectorAll('[data-delete-gift]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleDeleteGift(btn.getAttribute('data-delete-gift'), btn);
    });
  });
}

/**
 * Validates that an optional URL uses http: or https:.
 * @param {string} value
 * @returns {boolean}
 */
function isSafeHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Formats a numeric price as USD currency.
 * @param {number} amount
 * @returns {string}
 */
function formatCurrency(amount) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD'
  }).format(Number(amount || 0));
}
