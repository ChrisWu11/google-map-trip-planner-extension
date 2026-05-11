(function () {
  const APP_ID = "mtp-root";
  const STORAGE_KEY = "mtp_places";

  if (document.getElementById(APP_ID)) {
    return;
  }

  const state = {
    places: [],
    collapsed: false,
    status: "Ready"
  };

  const placeLinkSelectors = [
    "a[href*=\"/maps/place/\"]",
    "a[href*=\"?cid=\"]"
  ];

  const resultCardSelectors = [
    "[role=\"article\"]",
    "[data-result-index]",
    "[jsaction*=\"mouseover:pane\"]"
  ];

  const mapMarkerSelectors = [
    "[role=\"button\"][aria-label]",
    "[role=\"img\"][aria-label]",
    "[aria-label][jsaction*=\"marker\"]",
    "[aria-label][data-value]"
  ];

  const root = document.createElement("section");
  root.id = APP_ID;
  root.innerHTML = `
    <button class="mtp-tab" type="button" title="Open trip planner">Trip</button>
    <aside class="mtp-panel" aria-label="Map Trip Planner">
      <header class="mtp-header">
        <div>
          <p class="mtp-kicker">Google Maps</p>
          <h2>Trip Planner</h2>
        </div>
        <button class="mtp-icon-button" data-action="toggle" type="button" title="Collapse">x</button>
      </header>

      <div class="mtp-actions">
        <button data-action="add-selected" type="button">Add selected</button>
        <button data-action="scan" type="button">Scan visible</button>
      </div>

      <label class="mtp-field">
        <span>Trip note</span>
        <textarea data-field="notes" rows="3" placeholder="Italy, 10 days, relaxed pace..."></textarea>
      </label>

      <div class="mtp-toolbar">
        <strong><span data-count>0</span> places</strong>
        <button data-action="clear" type="button">Clear</button>
      </div>

      <ol class="mtp-list" data-list></ol>

      <div class="mtp-export">
        <button data-action="copy-json" type="button">Copy JSON</button>
        <button data-action="copy-names" type="button">Copy names</button>
      </div>

      <p class="mtp-status" data-status>Ready</p>
    </aside>
  `;

  document.documentElement.appendChild(root);

  const panel = root.querySelector(".mtp-panel");
  const tab = root.querySelector(".mtp-tab");
  const list = root.querySelector("[data-list]");
  const count = root.querySelector("[data-count]");
  const status = root.querySelector("[data-status]");

  chrome.storage.local.get([STORAGE_KEY], (result) => {
    state.places = Array.isArray(result[STORAGE_KEY])
      ? dedupeByName(result[STORAGE_KEY].map(normalizeStoredPlace).filter(Boolean))
      : [];
    chrome.storage.local.set({ [STORAGE_KEY]: state.places });
    render();
  });

  root.addEventListener("click", async (event) => {
    const action = event.target && event.target.dataset ? event.target.dataset.action : null;

    if (event.target === tab) {
      setCollapsed(false);
      return;
    }

    if (!action) {
      return;
    }

    if (action === "toggle") {
      setCollapsed(true);
    }

    if (action === "scan") {
      addPlaces(scanVisiblePlaces());
    }


    if (action === "add-selected") {
      const selected = getSelectedPlace();
      if (selected) {
        addPlaces([selected]);
      } else {
        setStatus("Open a place details panel first, then try again.");
      }
    }

    if (action === "clear") {
      state.places = [];
      persist();
      setStatus("Cleared.");
    }

    if (action === "copy-json") {
      await navigator.clipboard.writeText(JSON.stringify(getExportPayload(), null, 2));
      setStatus("Copied JSON to clipboard.");
    }

    if (action === "copy-names") {
      await copyPlaceNames();
    }

    if (action === "remove") {
      const id = event.target.closest("[data-id]").dataset.id;
      state.places = state.places.filter((place) => place.id !== id);
      persist();
      setStatus("Removed.");
    }
  });

  const listButtonObserver = new MutationObserver(() => ensureListImportButton());
  listButtonObserver.observe(document.body, { childList: true, subtree: true });
  ensureListImportButton();

  function setCollapsed(collapsed) {
    state.collapsed = collapsed;
    root.classList.toggle("mtp-collapsed", collapsed);
  }

  function addPlaces(places) {
    const cleanPlaces = places.map(normalizePlace).filter(Boolean);
    const existing = new Set(state.places.map((place) => place.nameKey));
    const next = [];

    cleanPlaces.forEach((place) => {
      if (!existing.has(place.nameKey)) {
        existing.add(place.nameKey);
        next.push(place);
      }
    });

    if (!next.length) {
      setStatus("No new places found. Try opening a saved list or a place details panel.");
      return;
    }

    state.places = [...state.places, ...next];
    persist();
    setStatus(`Added ${next.length} place${next.length === 1 ? "" : "s"}.`);
  }

  function scanVisiblePlaces() {
    const mapBounds = getMapViewportBounds();
    const markers = Array.from(document.querySelectorAll(mapMarkerSelectors.join(",")))
      .filter((element) => !element.closest("#" + APP_ID))
      .filter((element) => isInsideRect(element, mapBounds))
      .map(placeFromSavedMapMarker)
      .filter(Boolean);

    return dedupeByName(markers);
  }

  async function importCurrentList() {
    setStatus("Scanning saved list...");

    const scroller = findListScroller();
    const collected = [];
    const seenPositions = new Set();
    let stablePasses = 0;

    for (let pass = 0; pass < 24; pass += 1) {
      const beforeCount = collected.length;
      collected.push(...scanListPlaces());

      if (!scroller) {
        break;
      }

      const positionKey = `${Math.round(scroller.scrollTop)}:${Math.round(scroller.scrollHeight)}`;
      if (seenPositions.has(positionKey)) {
        stablePasses += 1;
      } else {
        stablePasses = 0;
        seenPositions.add(positionKey);
      }

      if (stablePasses > 2 || (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8 && collected.length === beforeCount)) {
        break;
      }

      scroller.scrollTop = Math.min(scroller.scrollTop + Math.max(360, scroller.clientHeight * 0.85), scroller.scrollHeight);
      await wait(280);
    }

    addPlaces(dedupe(collected));
  }

  function scanListPlaces() {
    return Array.from(document.querySelectorAll(resultCardSelectors.join(",")))
      .filter(isLikelySavedListPlaceCard)
      .map(placeFromCard)
      .filter(Boolean);
  }

  function getSelectedPlace() {
    const heading = document.querySelector("[role='main'] h1, h1");
    const name = text(heading);

    if (!name) {
      return null;
    }

    const main = document.querySelector("[role='main']") || document.body;
    const address = findLabelText(main, ["Address", "地址", "Indirizzo"]);
    const website = findHref(main, ["http"], ["google.com/maps", "googleusercontent"]);

    return {
      name,
      address,
      website,
      url: location.href,
      source: "selected"
    };
  }

  function placeFromLink(link) {
    const name = getPlaceNameFromLink(link);
    const href = link.href || "";

    if (!name || isBlockedPlaceName(name) || !isGoogleMapsPlaceUrl(href)) {
      return null;
    }

    return {
      name,
      address: "",
      website: "",
      url: href || location.href,
      source: "visible"
    };
  }

  function placeFromCard(card) {
    if (card.closest("#" + APP_ID) || !isLikelyPlaceCard(card)) {
      return null;
    }

    const link = card.querySelector(placeLinkSelectors.join(","));
    const nameNode = card.querySelector("[role=\"heading\"], .fontHeadlineSmall, .fontTitleLarge");
    const label = card.getAttribute("aria-label") || "";
    const name = firstUsefulLine(text(nameNode) || getPlaceNameFromLink(link) || label);
    const href = link ? link.href : location.href;

    if (!name || isBlockedPlaceName(name)) {
      return null;
    }

    return {
      name,
      address: "",
      website: "",
      url: href,
      source: "visible"
    };
  }

  function normalizePlace(place) {
    const name = clean(place.name);

    if (!name || isBlockedPlaceName(name)) {
      return null;
    }

    const url = place.url || location.href;
    const nameKey = getNameKey(name);
    const key = nameKey;

    return {
      id: crypto.randomUUID(),
      key,
      nameKey,
      name,
      address: clean(place.address || ""),
      website: clean(place.website || ""),
      url,
      source: place.source || "manual",
      addedAt: new Date().toISOString()
    };
  }

  function normalizeStoredPlace(place) {
    const normalized = normalizePlace(place);
    if (!normalized) {
      return null;
    }

    return {
      ...normalized,
      key: normalized.nameKey,
      nameKey: normalized.nameKey,
      id: place.id || normalized.id,
      addedAt: place.addedAt || normalized.addedAt
    };
  }

  function persist() {
    chrome.storage.local.set({ [STORAGE_KEY]: state.places }, render);
  }

  function render() {
    count.textContent = String(state.places.length);
    status.textContent = state.status;

    list.innerHTML = state.places.map((place) => `
      <li data-id="${escapeHtml(place.id)}">
        <div>
          <strong>${escapeHtml(place.name)}</strong>
          ${place.address ? `<small>${escapeHtml(place.address)}</small>` : ""}
          <a href="${escapeAttr(place.url)}" target="_blank" rel="noreferrer">Open</a>
        </div>
        <button class="mtp-icon-button" data-action="remove" type="button" title="Remove">x</button>
      </li>
    `).join("");
  }

  function setStatus(message) {
    state.status = message;
    render();
  }

  function getExportPayload() {
    const notes = root.querySelector("[data-field='notes']").value.trim();
    return {
      notes,
      pageUrl: location.href,
      exportedAt: new Date().toISOString(),
      places: state.places.map(({ id, key, nameKey, ...place }) => place)
    };
  }

  async function copyPlaceNames() {
    const names = state.places.map((place) => place.name).filter(Boolean).join("\n");
    await navigator.clipboard.writeText(names);
    setStatus(names ? "Copied place names to clipboard." : "No place names to copy.");
  }

  function findLabelText(container, labels) {
    const elements = Array.from(container.querySelectorAll("[aria-label], [data-tooltip], button, div"));
    const found = elements.find((element) => {
      const haystack = `${element.getAttribute("aria-label") || ""} ${element.getAttribute("data-tooltip") || ""} ${text(element)}`;
      return labels.some((label) => haystack.toLowerCase().includes(label.toLowerCase()));
    });

    return found ? firstUsefulLine(text(found).replace(/^(Address|地址|Indirizzo)\s*/i, "")) : "";
  }

  function findHref(container, include, exclude) {
    const link = Array.from(container.querySelectorAll("a[href]")).find((anchor) => {
      const href = anchor.href;
      return include.some((item) => href.includes(item)) && !exclude.some((item) => href.includes(item));
    });
    return link ? link.href : "";
  }

  function dedupe(places) {
    return dedupeByName(places);
  }

  function dedupeByName(places) {
    const seen = new Set();
    return places.filter((place) => {
      const key = place.nameKey || getNameKey(place.name);
      if (!key || seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  function getPlaceNameFromLink(link) {
    if (!link) {
      return "";
    }

    const aria = link.getAttribute("aria-label") || "";
    const raw = text(link) || aria;
    const fromUrl = decodePlaceNameFromUrl(link.href);
    return firstUsefulLine(raw) || fromUrl;
  }

  function decodePlaceNameFromUrl(url) {
    try {
      const match = new URL(url).pathname.match(/\/maps\/place\/([^/]+)/);
      return match ? clean(decodeURIComponent(match[1]).replace(/\+/g, " ")) : "";
    } catch (error) {
      return "";
    }
  }

  function isGoogleMapsPlaceUrl(url) {
    return /\/maps\/place\//.test(url) || /[?&]cid=/.test(url);
  }

  function isLikelyPlaceCard(card) {
    const textValue = text(card);
    const hasRating = /\b\d[.,]\d\b/.test(textValue) || /stars?|星|stelle/i.test(textValue);
    const hasPlaceLink = Boolean(card.querySelector(placeLinkSelectors.join(",")));
    const hasDirections = /directions|路线|indicazioni/i.test(textValue);
    return hasPlaceLink || hasRating || hasDirections;
  }

  function isLikelySavedListPlaceCard(card) {
    if (card.closest("#" + APP_ID)) {
      return false;
    }

    const textValue = text(card);
    const nameNode = card.querySelector("[role=\"heading\"], .fontHeadlineSmall, .fontTitleLarge");
    const name = firstUsefulLine(text(nameNode) || card.getAttribute("aria-label") || "");
    const hasCheckbox = Boolean(card.querySelector("[role=\"checkbox\"], input[type=\"checkbox\"]"));
    const hasImage = Boolean(card.querySelector("img"));
    const hasPlaceDetails = /\b\d[.,]\d\b/.test(textValue) || /已保存|saved|星|stars?/i.test(textValue);

    return Boolean(name && !isBlockedPlaceName(name) && (hasCheckbox || hasImage || hasPlaceDetails));
  }

  function placeFromSavedMapMarker(marker) {
    const label = marker.getAttribute("aria-label") || marker.getAttribute("title") || marker.getAttribute("data-value") || "";
    const name = firstUsefulLine(stripMarkerLabel(label));

    if (!name || isBlockedPlaceName(name) || !isLikelySavedMapMarker(marker, label)) {
      return null;
    }

    return {
      name,
      address: "",
      website: "",
      url: location.href,
      source: "visible-map"
    };
  }

  function isLikelySavedMapMarker(marker, label) {
    const haystack = `${label} ${marker.className || ""} ${marker.getAttribute("src") || ""}`.toLowerCase();
    const savedHints = ["saved", "已保存", "收藏", "want to go", "starred", "favorite", "favourite"];
    const genericMapControls = ["zoom", "keyboard shortcuts", "street view", "compass", "layers", "my location"];

    if (genericMapControls.some((item) => haystack.includes(item))) {
      return false;
    }

    return savedHints.some((item) => haystack.includes(item)) || Boolean(marker.closest("[aria-label*=\"已保存\"], [aria-label*=\"saved\" i]"));
  }

  function stripMarkerLabel(label) {
    return clean(label)
      .replace(/^(已保存|saved|save[d]? place|place marker)[:：\s-]*/i, "")
      .replace(/[,，]?\s*(已保存|saved)$/i, "");
  }

  function getMapViewportBounds() {
    const appRect = root.getBoundingClientRect();
    const panels = Array.from(document.querySelectorAll("[role=\"main\"], [aria-label*=\"结果\"], [aria-label*=\"Results\" i]"))
      .map((element) => element.getBoundingClientRect())
      .filter((rect) => rect.width > 120 && rect.height > 200 && rect.left < window.innerWidth * 0.65);
    const panelRight = panels.reduce((right, rect) => Math.max(right, rect.right), 0);

    return {
      left: Math.min(Math.max(panelRight, 0), window.innerWidth - 120),
      top: 0,
      right: Math.min(appRect.left - 8, window.innerWidth),
      bottom: window.innerHeight
    };
  }

  function isInsideRect(element, rect) {
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      return false;
    }

    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    return centerX >= rect.left && centerX <= rect.right && centerY >= rect.top && centerY <= rect.bottom;
  }
  function findListScroller() {
    const cards = Array.from(document.querySelectorAll(resultCardSelectors.join(",")));
    const firstCard = cards.find((card) => !card.closest("#" + APP_ID));
    let node = firstCard ? firstCard.parentElement : null;

    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (node.scrollHeight > node.clientHeight + 40 && /(auto|scroll)/.test(style.overflowY)) {
        return node;
      }
      node = node.parentElement;
    }

    return document.scrollingElement;
  }

  function ensureListImportButton() {
    const main = document.querySelector("[role='main']");
    if (!main || main.querySelector(".mtp-inline-import")) {
      return;
    }

    const cards = Array.from(main.querySelectorAll(resultCardSelectors.join(","))).filter((card) => !card.closest("#" + APP_ID));
    if (cards.length < 2) {
      return;
    }

    const target = cards[0].parentElement;
    if (!target) {
      return;
    }

    const button = document.createElement("button");
    button.className = "mtp-inline-import";
    button.type = "button";
    button.textContent = "Import list";
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await importCurrentList();
    });

    target.insertBefore(button, cards[0]);
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function firstUsefulLine(value) {
    return clean(value)
      .split("\n")
      .map(clean)
      .find((line) => line && !isBlockedPlaceName(line)) || "";
  }

  function text(element) {
    return element ? clean(element.innerText || element.textContent || "") : "";
  }

  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function getNameKey(value) {
    return clean(value).toLowerCase().replace(/[\s·・•|｜,，.。:：;；'"“”‘’()（）\[\]{}-]+/g, "");
  }

  function isBlockedPlaceName(value) {
    const lower = value.toLowerCase();
    const banned = [
      "google 账号",
      "google account",
      "google maps",
      "最近",
      "recent",
      "全部",
      "all",
      "查看更多",
      "see more",
      "open",
      "directions",
      "save",
      "nearby",
      "send to phone",
      "share",
      "menu",
      "search",
      "route",
      "layers",
      "contribute",
      "updates",
      "latest in the area",
      "sign in",
      "notifications",
      "settings",
      "profile",
      "account"
    ];
    return banned.some((item) => lower === item || lower.startsWith(item + " ") || lower.includes(" " + item + ":"));
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#096;");
  }
})();
