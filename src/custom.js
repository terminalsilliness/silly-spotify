// Your theme code: colours, settings, layout switch and library size.
// LAYOUT_CSS, PALETTE_CSS and GRAPHITE_CSS come from the .css files next to this one (see build.ps1).
(() => {
  const key = "subtle-outline:window-layout";
  const root = document.documentElement;
  const defaultMode = /^Win/i.test(navigator.platform) ? "windows" : "macos";
  let mode = localStorage.getItem(key);
  if (!["windows", "macos"].includes(mode)) mode = defaultMode;
  if (document.getElementById("sbo-platform-style")) return;

  const style = document.createElement("style");
  style.id = "sbo-platform-style";
  style.textContent = LAYOUT_CSS;
  document.head.append(style);


  const sizeKey = "subtle-outline:library-size";
  const homeKey = "subtle-outline:home-design";
  const gradientKey = "subtle-outline:liked-gradient";
  let gradient = localStorage.getItem(gradientKey) !== "off";
  let newHome = localStorage.getItem(homeKey) !== "off";
  function syncHome() {
    if (newHome && root.dataset.sboPlatform) root.dataset.sboHome = "featured";
    else delete root.dataset.sboHome;
    if (gradient && root.dataset.sboPlatform) root.dataset.sboGradient = "on";
    else delete root.dataset.sboGradient;
  }
  const oldKey = "subtle-outline:option:compact";
  const savedSize = Number(localStorage.getItem(sizeKey));
  let librarySize = Number.isInteger(savedSize) && savedSize >= 65 && savedSize <= 100
    ? savedSize : localStorage.getItem(oldKey) === "off" ? 100 : 82;

  // Scale Spotify's virtualized list and its scrolling viewport together.
  const libraryStyle = document.createElement("style");
  document.head.append(libraryStyle);
  function syncLibrary() {
    setStyle(libraryStyle, librarySize === 100 ? "" : `
      html[data-sbo-platform] .main-yourLibraryX-libraryItemContainer {
        zoom: ${librarySize / 100};
      }
      html[data-sbo-platform] .main-yourLibraryX-listItem :is(p,span) {
        font-size: max(${Math.max(15, 1150 / librarySize)}px, 1em);
      }
    `);
  }
  function addLibrarySlider(panel) {
    const layout = panel.querySelector(".sbo-section");
    if (!layout || panel.querySelector(".sbo-options")) return;
    const section = document.createElement("div");
    section.className = "sbo-section sbo-options";
    section.innerHTML = "<h3>Interface</h3>";
    const row = document.createElement("div");
    row.className = "sbo-row";
    row.innerHTML = "<div>Library size<small>65% is most compact. 100% restores Spotify’s standard size.</small></div>";
    const control = document.createElement("div");
    control.className = "sbo-control";
    const slider = document.createElement("input");
    Object.assign(slider, {type:"range", min:"65", max:"100", step:"1", value:String(librarySize)});
    slider.setAttribute("aria-label", "Library size");
    const value = document.createElement("span");
    value.className = "sbo-value";
    function showSize() {
      value.textContent = librarySize + "%";
      slider.setAttribute("aria-valuetext", value.textContent);
    }
    showSize();
    slider.addEventListener("input", () => {
      librarySize = Number(slider.value);
      showSize();
      syncLibrary();
      localStorage.setItem(sizeKey, String(librarySize));
    });
    control.append(slider, value);
    row.append(control);
    section.append(row);
    const home = document.createElement("div");
    home.className = "sbo-row";
    home.innerHTML = "<div>Featured Home<small>Spotlight Liked Songs and simplify the music shelves.</small></div>";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "sbo-switch";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", "Featured Home");
    toggle.setAttribute("aria-checked", String(newHome));
    toggle.addEventListener("click", () => {
      newHome = !newHome;
      toggle.setAttribute("aria-checked", String(newHome));
      localStorage.setItem(homeKey, newHome ? "on" : "off");
      syncHome();
    });
    home.append(toggle);
    section.append(home);
    const tint = document.createElement("div");
    tint.className = "sbo-row";
    tint.innerHTML = "<div>Liked Songs gradient<small>Use your accent on Featured Home and the Liked Songs page.</small></div>";
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "sbo-switch";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-label", "Liked Songs gradient");
    sw.setAttribute("aria-checked", String(gradient));
    sw.addEventListener("click", () => {
      gradient = !gradient;
      localStorage.setItem(gradientKey, gradient ? "on" : "off");
      sw.setAttribute("aria-checked", String(gradient));
      syncHome();
    });
    tint.append(sw);
    section.append(tint);
    const heart = panel.querySelector('button[aria-label="Charcoal Liked Songs"]');
    if (heart) {
      heart.setAttribute("aria-label", "Accent heart");
      const label = heart.closest(".sbo-row")?.firstElementChild;
      if (label) label.innerHTML = "<div>Accent heart</div><small>Use your accent for the Liked Songs cover. Turn off for Spotify’s original artwork.</small>";
    }
    layout.after(section);
  }

  const schemeKey = "subtle-outline:local-scheme";
  const graphite = "graphite-local";
  const obsidian = "obsidian-local";
  const original = {
    main: "#1e1e1e", sidebar: "#272727", player: "#272727",
    "main-elevated": "#292929", card: "#272727", highlight: "#303030",
    "highlight-elevated": "#383838", "tab-active": "#393939",
    text: "#e1e1e1", subtext: "#aeaeae", misc: "#373737",
    button: "#b5a1fa", "button-active": "#b5a1fa", "button-disabled": "#707070",
    "selected-row": "#e1e1e1", shadow: "#000000"
  };
  const dark = {
    ...original, main:"#0b0b0d", sidebar:"#101012", player:"#101012",
    "main-elevated":"#19191c", card:"#151518", highlight:"#202024",
    "highlight-elevated":"#27272b", "tab-active":"#242427",
    text:"#ededf0", subtext:"#aaaab1", misc:"#242427",
    button:"#c4c6cd", "button-active":"#c4c6cd", "button-disabled":"#64646c"
  };
  // Presets with the full palette treatment, in menu order. "saves" is where
  // colours picked in the panel are stored. Keep color.ini in step.
  const SCHEMES = {
    [graphite]: { name: "Graphite", saves: "subtle-outline:graphite", colours: dark },
    [obsidian]: { name: "Obsidian", saves: "subtle-outline:obsidian", colours: original },
    // slate blue, much lighter than the rest
    "nordic-local": { name: "Nordic", saves: "subtle-outline:nordic", colours: {
      ...dark, main: "#2b313c", sidebar: "#242a34", misc: "#434c5c",
      "main-elevated": "#363d4a", card: "#343b47", highlight: "#363d4a",
      "highlight-elevated": "#404857", "tab-active": "#434c5c",
      text: "#eceff4", subtext: "#b4bdcc", "button-active": "#88d0e0", "button-disabled": "#6b7587"
    } },
    // deep sea teal
    "abyss-local": { name: "Abyss", saves: "subtle-outline:abyss", colours: {
      ...dark, main: "#04181a", sidebar: "#072226", misc: "#124044",
      "main-elevated": "#0b2c30", card: "#0a292c", highlight: "#0d3236",
      "highlight-elevated": "#123d41", "tab-active": "#124044",
      text: "#e2f4f2", subtext: "#93b8b6", "button-active": "#3fe0c5", "button-disabled": "#4d6c6c"
    } },
    // espresso and gold
    "brass-local": { name: "Brass", saves: "subtle-outline:brass", colours: {
      ...dark, main: "#17120a", sidebar: "#201a0f", misc: "#3c311c",
      "main-elevated": "#2a2214", card: "#272012", highlight: "#2e2516",
      "highlight-elevated": "#382d1b", "tab-active": "#3c311c",
      text: "#f4ecdb", subtext: "#bfb196", "button-active": "#e6b84f", "button-disabled": "#75684e"
    } },
    // indigo and hot pink
    "vaporwave-local": { name: "Vaporwave", saves: "subtle-outline:vaporwave", colours: {
      ...dark, main: "#140b2e", sidebar: "#1c1040", misc: "#3a2470",
      "main-elevated": "#25164f", card: "#22144a", highlight: "#2a1a58",
      "highlight-elevated": "#342168", "tab-active": "#3a2470",
      text: "#f3ecff", subtext: "#b5a6d8", "button-active": "#ff4fc3", "button-disabled": "#6c5d94"
    } },
    // dusty mauve and blossom pink
    "sakura-local": { name: "Sakura", saves: "subtle-outline:sakura", colours: {
      ...dark, main: "#2b2028", sidebar: "#352832", misc: "#523e4c",
      "main-elevated": "#3d2e39", card: "#3a2b36", highlight: "#403040",
      "highlight-elevated": "#4a3846", "tab-active": "#523e4c",
      text: "#fbeff4", subtext: "#cdb5c1", "button-active": "#ffb3cf", "button-disabled": "#846c79"
    } },
    // true black and acid lime
    "blackout-local": { name: "Blackout", saves: "subtle-outline:blackout", colours: {
      ...dark, main: "#000000", sidebar: "#000000", misc: "#2b2b2b",
      "main-elevated": "#121212", card: "#0d0d0d", highlight: "#161616",
      "highlight-elevated": "#1f1f1f", "tab-active": "#242424",
      text: "#ffffff", subtext: "#a8a8a8", "button-active": "#c8ff2e", "button-disabled": "#5c5c5c"
    } }
  };
  const fields = ["button-active", "sidebar", "main", "misc"];
  const paletteKey = () => SCHEMES[scheme].saves;
  // "" means one of the base theme's own schemes is active
  let scheme = localStorage.getItem(schemeKey) ?? graphite;
  if (scheme && !SCHEMES[scheme]) scheme = graphite;
  if (!scheme) {
    // Removed presets fall back to the one they duplicated
    let saved;
    try { saved = JSON.parse(localStorage.getItem("subtleOutline:settings"))?.scheme; } catch { /* use Graphite */ }
    if (!saved || saved === "Mono") scheme = graphite;
    else if (saved === "Amethyst") scheme = obsidian;
  }
  let colours, overrides;
  function loadColours() {
    overrides = {};
    if (!scheme) return;
    colours = SCHEMES[scheme].colours;
    try {
      const saved = JSON.parse(localStorage.getItem(paletteKey()));
      for (const field of fields) {
        if (/^#[0-9a-f]{6}$/i.test(saved?.[field])) overrides[field] = saved[field];
      }
    } catch { /* Ignore old "off" values or malformed overrides. */ }
  }
  loadColours();
  const palette = document.createElement("style");
  document.head.append(palette);
  // Rewriting a style element restyles everything, so skip it when nothing changed.
  function setStyle(element, css) {
    if (element.textContent !== css) element.textContent = css;
  }
  function paint() {
    if (!scheme || !root.dataset.sboPlatform) {
      setStyle(palette, "");
      return;
    }
    const values = {...colours, ...overrides};
    values.button = values["button-active"];
    values.player = values.sidebar;
    const variables = Object.entries(values).map(([name, hex]) => {
      const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(",");
      return `--spice-${name}: ${hex} !important; --spice-rgb-${name}: ${rgb} !important;`;
    }).join("\n");
    setStyle(palette, `
      html:root {
        ${variables}
        --sbo-accent-hover: color-mix(in srgb, var(--spice-button) 85%, white) !important;
        --sbo-accent-press: color-mix(in srgb, var(--spice-button) 86%, black) !important;
      }
      ${PALETTE_CSS}
      ${scheme !== obsidian ? GRAPHITE_CSS : ""}
    `);
  }

  function addScheme(panel) {
    const select = panel.querySelector('select[aria-label="Colour scheme"]');
    if (!select || select.querySelector('[value="graphite-local"]')) return;
    Object.entries(SCHEMES).forEach(([id, { name }], i) => select.add(new Option(name, id), i));
    const inputs = [...select.closest(".sbo-section").querySelectorAll('input[type="color"]')];
    function sync() {
      select.value = scheme;
      inputs.forEach((input, i) => {
        const name = fields[i];
        if (name) input.value = overrides[name] || colours[name];
      });
    }
    if (scheme) sync();
    select.addEventListener("change", event => {
      scheme = SCHEMES[select.value] ? select.value : "";
      localStorage.setItem(schemeKey, scheme);
      loadColours();
      paint();
      // Let the theme handle its own schemes and rebuild the panel normally.
      if (!scheme) return;
      event.stopImmediatePropagation();
      sync();
    }, true);
    inputs.forEach((input, i) => input.addEventListener("input", event => {
      if (!scheme || !fields[i]) return;
      event.stopImmediatePropagation();
      overrides[fields[i]] = input.value;
      localStorage.setItem(paletteKey(), JSON.stringify(overrides));
      paint();
    }, true));
  }

  function apply() {
    if (document.getElementById("subtle-outline")) root.dataset.sboPlatform = mode;
    else delete root.dataset.sboPlatform;
    syncLibrary();
    syncHome();
    paint();
    document.querySelectorAll(".sbo-platform-row button").forEach(button => {
      const on = button.value === mode;
      button.classList.toggle("sbo-on", on);
      button.setAttribute("aria-pressed", String(on));
    });
  }

  function mount(panel) {
    addScheme(panel);
    addLibrarySlider(panel);
    const heading = panel.querySelector(".sbo-section h3");
    if (!heading || panel.querySelector(".sbo-platform-row")) return;
    const row = document.createElement("div");
    row.className = "sbo-row sbo-platform-row";
    row.innerHTML = '<div>Window layout<small>Match the toolbar to your window controls.</small></div>' +
      '<div class="sbo-segment" role="group" aria-label="Window layout">' +
      '<button type="button" value="windows">Windows</button>' +
      '<button type="button" value="macos">macOS</button></div>';
    row.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      mode = button.value;
      localStorage.setItem(key, mode);
      apply();
    });
    heading.after(row);
    apply();
  }

  document.addEventListener("click", event => {
    if (!event.target.closest?.(".sbo-panel .sbo-reset")) return;
    localStorage.removeItem(key);
    localStorage.removeItem(sizeKey);
    localStorage.removeItem(homeKey);
    localStorage.removeItem(gradientKey);
    gradient = true;
    newHome = true;
    localStorage.removeItem(oldKey);
    librarySize = 82;
    scheme = graphite;
    localStorage.removeItem(schemeKey);
    for (const { saves } of Object.values(SCHEMES)) localStorage.removeItem(saves);
    loadColours();
    mode = defaultMode;
    apply();
  }, true);
  // Marks elements the CSS needs to find by their contents. Doing this here is
  // far cheaper than :has() selectors, which Chromium re-evaluates on nearly
  // every change. Observer callbacks run before the next paint, so no flicker.
  const ITEM = ".main-yourLibraryX-listItem";
  const IMAGE_BOX = '.Avo4EFdgoNTfpkWOMSfB,[data-encore-id="image"]';
  const mark = (node, name, on) => {
    if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on);
  };
  const isLikedArt = node => node.localName === "img" && (node.getAttribute("src") || "").includes("misc.scdn.co/liked-songs/");
  // data-sbo-liked-art: the direct parent of a Liked Songs cover
  function markArt(parent) {
    if (parent) mark(parent, "data-sbo-liked-art", [...parent.children].some(isLikedArt));
  }
  // data-sbo-liked-page: a list page whose header shows a Liked Songs cover
  function markLikedPages() {
    for (const page of document.querySelectorAll("[data-wa-list]")) {
      mark(page, "data-sbo-liked-page", !!page.querySelector('[data-testid="entity-header"] img[src*="/liked-songs/"]'));
    }
  }
  // data-sbo-folder: library folders; data-sbo-img: image boxes that hold a picture
  function markItem(item) {
    const folder = !!item.querySelector('a[href*="/folder/"],button[aria-expanded]');
    mark(item, "data-sbo-folder", folder);
    if (folder) for (const box of item.querySelectorAll(IMAGE_BOX)) mark(box, "data-sbo-img", !!box.querySelector("img"));
  }
  // data-sbo-no-nav: Spotify's top bar buttons aren't on the page
  let navRight = null;
  function markNav() {
    if (navRight?.isConnected) return;
    navRight = document.querySelector(".main-globalNav-contentRight");
    mark(root, "data-sbo-no-nav", !navRight);
  }

  function onChanges(records) {
    const items = new Set(), parents = new Set();
    let pages = false;
    const addItems = node => {
      for (let item = node.closest(ITEM); item; item = item.parentElement?.closest(ITEM)) items.add(item);
    };
    for (const record of records) {
      const target = record.target;
      if (record.type === "attributes") {
        if (record.attributeName === "data-wa-list") pages = true;
        else if (record.attributeName === "src") {
          if (target.localName !== "img") continue;
          if (target.parentElement) parents.add(target.parentElement);
          if (target.closest('[data-testid="entity-header"]')) pages = true;
        } else addItems(target);
        continue;
      }
      if (target.nodeType !== 1) continue;
      addItems(target);
      if (target.hasAttribute("data-sbo-liked-art")) parents.add(target);
      if (record.removedNodes.length && target.closest("[data-sbo-liked-page]")) pages = true;
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (isLikedArt(node)) parents.add(target);
        for (const img of node.getElementsByTagName("img")) if (isLikedArt(img)) parents.add(img.parentElement);
        if (node.matches(ITEM)) items.add(node);
        for (const item of node.getElementsByClassName(ITEM.slice(1))) items.add(item);
        if (node.matches(".sbo-panel")) mount(node);
        else {
          const panel = node.getElementsByClassName("sbo-panel")[0];
          if (panel) mount(panel);
        }
      }
    }
    for (const parent of parents) {
      markArt(parent);
      if (parent.closest('[data-testid="entity-header"]')) pages = true;
    }
    items.forEach(markItem);
    if (pages) markLikedPages();
    markNav();
  }
  new MutationObserver(onChanges).observe(root, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["src", "href", "aria-expanded", "data-wa-list"],
  });
  for (const img of document.images) if (isLikedArt(img)) markArt(img.parentElement);
  document.querySelectorAll(ITEM).forEach(markItem);
  markLikedPages();
  markNav();
  apply();
  document.querySelectorAll(".sbo-panel").forEach(mount);
})();

// Custom app buttons (Marketplace). Spicetify adds these while the top bar first
// renders, and leaves them out for good if it isn't ready by then. The theme
// draws its own instead, the same way as the paintbrush.
(function appButtons() {
  const apps = window.Spicetify?.Config?.custom_apps;
  const history = window.Spicetify?.Platform?.History;
  if (!apps || !history?.push) return void setTimeout(appButtons, 300);
  if (!apps.length || document.querySelector(".sbo-navlinks")) return;

  const box = document.createElement("div");
  box.className = "custom-navlinks-scrollable_container sbo-navlinks";
  const buttons = apps.map(app => {
    const button = document.createElement("button");
    button.className = "link-subtle main-globalNav-navLink";
    button.textContent = app[0].toUpperCase();
    const label = name => {
      button.title = name;
      button.setAttribute("aria-label", name);
    };
    label(app[0].toUpperCase() + app.slice(1));
    button.addEventListener("click", () => history.push(`/${app}`));
    // Spicetify keeps each app's name and icon in this file
    fetch(`spicetify-routes-${app}.json`).then(res => res.json()).then(({ name, icon }) => {
      const text = typeof name === "object" ? name?.[window.Spicetify.Locale?.getLocale?.()] || name?.en : name;
      if (text) label(text);
      if (icon) button.innerHTML = icon;
    }).catch(() => { /* keep the letter */ });
    box.append(button);
    return { app, button };
  });
  function sync(location) {
    for (const { app, button } of buttons) {
      const path = location?.pathname || "";
      button.classList.toggle("main-globalNav-navLinkActive", path === `/${app}` || path.startsWith(`/${app}/`));
    }
  }
  sync(history.location);
  history.listen?.(event => sync(event?.location || event));
  document.body.append(box);
  document.documentElement.dataset.sboNavlinks = "";
})();
