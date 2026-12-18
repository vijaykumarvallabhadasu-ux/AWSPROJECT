/**
 * Secret Santa, Sorted — Wishlist Management Script
 * Manages sample wishlist items, form validation, add/edit/delete workflows,
 * category filtering, total value calculation, and DynamoDB-ready API hooks.
 */

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('wishlist-form')) {
    initWishlistPage();
  }
});

/**
 * Future Backend API Configuration (API Gateway + Lambda + DynamoDB).
 * Replace API_BASE_URL when backend endpoints are deployed.
 */
const WISHLIST_API_CONFIG = {
  baseUrl: '', // e.g. 'https://api.example.com/prod'
  userId: 'sample-user-alex'
};

/**
 * DynamoDB-shaped sample wishlist items used until backend APIs are connected.
 * Partition key: userId | Sort key: giftId
 */
let wishlistItems = [
  {
    userId: WISHLIST_API_CONFIG.userId,
    giftId: 'gift-101',
    name: 'Gooseneck Pour-Over Kettle',
    description: 'Matte black 0.9L kettle for morning coffee brewing.',
    category: 'Home & Kitchen',
    estimatedPrice: 38.0,
    productLink: 'https://example.com/pour-over-kettle',
    createdAt: '2026-12-08T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z'
  },
  {
    userId: WISHLIST_API_CONFIG.userId,
    giftId: 'gift-102',
    name: 'Merino Wool Winter Socks',
    description: 'Forest green or burgundy crew socks, size M/L.',
    category: 'Cozy & Apparel',
    estimatedPrice: 22.5,
    productLink: '',
    createdAt: '2026-12-09T14:30:00Z',
    updatedAt: '2026-12-09T14:30:00Z'
  },
  {
    userId: WISHLIST_API_CONFIG.userId,
    giftId: 'gift-103',
    name: 'Hardcover Cozy Mystery Novel',
    description: 'Any recent winter-themed mystery book for holiday reading.',
    category: 'Books & Media',
    estimatedPrice: 18.0,
    productLink: 'https://example.com/winter-mystery-book',
    createdAt: '2026-12-10T09:15:00Z',
    updatedAt: '2026-12-10T09:15:00Z'
  },
  {
    userId: WISHLIST_API_CONFIG.userId,
    giftId: 'gift-104',
    name: 'Spiced Hot Cocoa Gift Tin',
    description: 'Peppermint or cinnamon dark hot chocolate mix.',
    category: 'Snacks & Drinks',
    estimatedPrice: 16.0,
    productLink: '',
    createdAt: '2026-12-11T16:45:00Z',
    updatedAt: '2026-12-11T16:45:00Z'
  }
];

let activeCategoryFilter = 'all';

/**
 * Backend API Adapter Layer prepared for AWS API Gateway -> Lambda -> DynamoDB.
 * Currently operates on the in-memory sample dataset.
 */
const WishlistApi = {
  async listItems() {
    const response = await window.SantaApi.getWishlist();
    if (response.mode === 'live' && Array.isArray(response.data)) {
      wishlistItems = response.data;
    }
    return [...wishlistItems];
  },

  async createItem(itemPayload) {
    const response = await window.SantaApi.addWishlistItem(itemPayload);
    if (response.mode === 'live' && response.data) {
      wishlistItems.unshift(response.data);
      return response.data;
    }

    const timestamp = new Date().toISOString();
    const newItem = {
      userId: WISHLIST_API_CONFIG.userId,
      giftId: `gift-${Date.now()}`,
      ...itemPayload,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    wishlistItems.unshift(newItem);
    return newItem;
  },

  async updateItem(giftId, updates) {
    const response = await window.SantaApi.updateWishlistItem(giftId, updates);
    if (response.mode === 'live' && response.data) {
      const idx = wishlistItems.findIndex((item) => item.giftId === giftId);
      if (idx !== -1) wishlistItems[idx] = response.data;
      return response.data;
    }

    const index = wishlistItems.findIndex((item) => item.giftId === giftId);
    if (index === -1) return null;

    wishlistItems[index] = {
      ...wishlistItems[index],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    return wishlistItems[index];
  },

  async deleteItem(giftId) {
    await window.SantaApi.deleteWishlistItem(giftId);
    wishlistItems = wishlistItems.filter((item) => item.giftId !== giftId);
    return true;
  }
};

/**
 * Initializes the wishlist form, category filters, and initial card rendering.
 */
async function initWishlistPage() {
  const { setFieldError, clearFieldError, showFormAlert, hideFormAlert, showToast } = window.SantaUI;

  const form = document.getElementById('wishlist-form');
  const focusBtn = document.getElementById('focus-add-gift-btn');
  const cancelEditBtn = document.getElementById('cancel-gift-edit-btn');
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
    form.reset();
    fields.editingId.value = '';
    hideFormAlert(alertEl);
    ['name', 'description', 'category', 'price', 'link'].forEach((key) =>
      clearFieldError(fields[key], errors[key], false)
    );

    const heading = document.getElementById('gift-form-heading');
    const subtitle = document.getElementById('gift-form-subtitle');
    const badge = document.getElementById('gift-form-badge');
    const saveBtn = document.getElementById('save-gift-btn');

    if (heading) heading.textContent = 'Add a Gift';
    if (subtitle) subtitle.textContent = 'Add an item to your holiday wishlist';
    if (badge) badge.textContent = 'New Gift';
    if (saveBtn) saveBtn.textContent = 'Add Gift';
    if (cancelEditBtn) cancelEditBtn.hidden = true;
  };

  const validateGiftForm = () => {
    let valid = true;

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

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormAlert(alertEl);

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
    const saveBtn = document.getElementById('save-gift-btn');
    window.SantaUI.setButtonLoading(
      saveBtn,
      true,
      editingId ? 'Saving Changes...' : 'Adding Gift...'
    );

    try {
      if (editingId) {
        await WishlistApi.updateItem(editingId, payload);
        resetFormMode();
        showFormAlert(alertEl, 'success', `"${payload.name}" updated on your wishlist!`);
        showToast(`Updated "${payload.name}"!`);
      } else {
        await WishlistApi.createItem(payload);
        resetFormMode();
        activeCategoryFilter = 'all';
        showFormAlert(alertEl, 'success', `"${payload.name}" added to your wishlist!`);
        showToast(`Added "${payload.name}"!`);
      }

      await refreshWishlistView();
    } catch (error) {
      showFormAlert(
        alertEl,
        'error',
        error.message || 'Could not save wishlist item. Please try again.'
      );
    } finally {
      window.SantaUI.setButtonLoading(saveBtn, false);
    }
  });

  await refreshWishlistView();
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
  if (saveBtn) saveBtn.textContent = 'Save Changes';
  if (cancelEditBtn) cancelEditBtn.hidden = false;

  document.getElementById('gift-form-section')?.scrollIntoView({ behavior: 'smooth' });
  document.getElementById('gift-name')?.focus();
}

/**
 * Deletes a wishlist item and refreshes totals and cards.
 * @param {string} giftId
 */
async function handleDeleteGift(giftId) {
  const target = wishlistItems.find((entry) => entry.giftId === giftId);
  if (!target) return;

  try {
    await WishlistApi.deleteItem(giftId);

    const editingInput = document.getElementById('editing-gift-id');
    if (editingInput && editingInput.value === giftId) {
      document.getElementById('cancel-gift-edit-btn')?.click();
    }

    await refreshWishlistView();
    window.SantaUI.showToast(`Removed "${target.name}" from your wishlist.`);
  } catch (error) {
    window.SantaUI.showToast(error.message || 'Unable to delete gift item.');
  }
}

/**
 * Fetches items from the API layer and updates summary totals, filters, and cards.
 */
async function refreshWishlistView() {
  try {
    const items = await WishlistApi.listItems();
    updateWishlistSummary(items);
    renderCategoryFilters(items);
    renderWishlistCards(items);
  } catch (error) {
    window.SantaUI.showToast(error.message || 'Unable to load wishlist items.');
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

  const categories = ['all', ...new Set(items.map((item) => item.category))];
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
      'No gifts in your wishlist yet. Use the form on the left to add your first holiday gift idea!';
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
      handleDeleteGift(btn.getAttribute('data-delete-gift'));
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
