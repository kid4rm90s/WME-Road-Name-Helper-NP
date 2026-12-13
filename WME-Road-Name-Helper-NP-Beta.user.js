// ==UserScript==
// @name            WME Road Name Helper NP Beta
// @description     Check suffix and common word abbreviations without leaving WME
// @version         2026.12.14.01
// @author          Kid4rm90s
// @license         MIT
// @match           *://*.waze.com/*editor*
// @exclude         *://*.waze.com/user/editor*
// @exclude         *://*.waze.com/editor/sdk*
// @connect         greasyfork.org
// @grant           GM_xmlhttpRequest
// @grant           GM_addStyle
// @grant           unsafeWindow
// @connect         translate.googleapis.com
// @connect         raw.githubusercontent.com
// @connect         docs.google.com
// @namespace       https://greasyfork.org/users/1087400
// @require         https://cdn.jsdelivr.net/npm/@turf/turf@7/turf.min.js
// @require         https://greasyfork.org/scripts/560385/code/WazeToastr.js
// @downloadURL     https://raw.githubusercontent.com/kid4rm90s/WME-Road-Name-Helper-NP/Beta/WME-Road-Name-Helper-NP-Beta.user.js
// @updateURL       https://raw.githubusercontent.com/kid4rm90s/WME-Road-Name-Helper-NP/Beta/WME-Road-Name-Helper-NP-Beta.user.js

// ==/UserScript==
/*Script is forked from WME Standard Suffix Abbreviations (https://greasyfork.org/en/scripts/493429-wme-standard-suffix-abbreviations) with the approval of the original author brandon28au */

(function () {
  ('use strict');
  const updateMessage = `
Version 2026.12.14.01:
<strong>New Features & Fixes:</strong><br>
- Redesigned sidebar UI following WME light/dark theme tokens (<code>--background_default</code>, <code>--surface_default</code>, <code>--content_p1/p2</code>, <code>--primary</code>, <code>--hairline</code>) with the crimson gradient header, Rescan/What's New actions, and collapsible cyan-accented cards.<br>
- Made inline street-name monitor and translate button theme-aware for WME dark mode.<br>
- Migrated WME SDK initialization to async mode (<code>mode: 'async'</code>) and awaited all SDK data/map/editing calls.<br>
- Replaced 200ms DOM polling for Roads layer visibility with SDK <code>trackLayerEvents</code>, <code>wme-layer-visibility-changed</code>, and <code>LayerSwitcher.getWMELayerVisibility</code>.<br>
- Guarded startup with <code>sdk.State.isReady()</code> and mutations with <code>sdk.Editing.isEditingAllowed()</code>.<br>
- Fixed event/timer unsubscription in <code>cleanup()</code>, unique feature IDs in highlight layer, road type caching, and undeclared <code>btnLabel</code>.<br>
- Simplified segment centering using <code>sdk.Map.centerMapOnGeometry()</code>.<br>
`;
  const scriptVersion = GM_info.script.version.toString();
  const scriptName = GM_info.script.name;
												  
  const downloadUrl = 'https://raw.githubusercontent.com/kid4rm90s/WME-Road-Name-Helper-NP/Beta/WME-Road-Name-Helper-NP-Beta.user.js';
  const forumURL = 'https://github.com/kid4rm90s/WME-Road-Name-Helper-NP/issues';
  const SCRIPT_ID = 'wme-road-name-helper-np-beta';
  const SPREADSHEET_ID = '1v5oktSBohAGIc_yAs2XBT2xK8oZ9FFR9tT5rT_hL_C8';
  //spreadsheet URL : https://docs.google.com/spreadsheets/d/1v5oktSBohAGIc_yAs2XBT2xK8oZ9FFR9tT5rT_hL_C8/
  const SHEET_CACHE_KEY_PREFIX = 'wme-rnh-data-';
  // const SHEET_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
  const SHEET_CACHE_TTL_MS = 0; // Fetch fresh on every page load (for testing)
  const SCAN_DEBOUNCE_DELAY = 200; // 200ms delay after map movement stops
  const PROGRESS_UPDATE_THROTTLE = 10; // Update progress every N segments
  const RESCAN_DELAY_AFTER_FIX = 300; // Delay before rescanning after fix
  const MAX_SEGMENTS_TO_DISPLAY = 100; // Limit displayed segments for performance
  const LAYER_NAME = `${scriptName}`; // Layer name for highlighting

  const HIGHLIGHT_COLOR_KEY = 'wme-rnh-highlight-color';
  const DEFAULT_HIGHLIGHT_COLOR = '#ff8800'; // orange fallback

  // Mutable style state for highlight layer
  const highlightStyle = {
    color: localStorage.getItem(HIGHLIGHT_COLOR_KEY) || DEFAULT_HIGHLIGHT_COLOR,
  };

  // Translation pre-rules are now loaded from the sheet as 'translationPreRules' datatype

  let sdk;
  let activeCountryCode = 'NP';       // Default to Nepal if detection fails
  let detectedCountryName = 'Nepal';  // Default to Nepal if detection fails    
  let detectedCountryCode = 'NP';     // Default to NP if detection fails
  let detectedCountryAbbr = 'NP';     // Default to NP if detection fails
  let lastAlertedCountryCode = '';

  // Button label synced from GoogleTranslate sheet during loadCountryData()
  // Initialized to placeholder; will be populated from sheet Column D before UI is created
  let translateBtnLabel = '...';
  let currentMapExtent = null;
  let scanTimeout;
  let scannedSegments = [];
  let isScanning = false;
  let eventSubscriptions = [];
  let previewEnabled = localStorage.getItem('wme-rnh-preview-enabled') === 'true';
  let previewAltNamesEnabled = localStorage.getItem('wme-rnh-preview-alt-names-enabled') === 'true';
  let wmernh_checkAltNamesDefault = true; // Will be set per-country from sheet
  let roadsLayerVisible = true;
  let cachedRoadTypesMap = null;

  // Sidebar tab label (lets the alert badge open the script tab) + alert badge below Settings
  let sidebarTabLabel = null;
  let alertBadge = null;
  let alertBadgeTimer = null;

  // Cached UI elements
  const cachedElements = {
    scanCounter: null,
    fixAllButton: null,
    resultsContainer: null,
    progressTrack: null,
    progressBar: null,
    spinner: null,
    countryDisplay: null,
    issuesCount: null,
  };

  // Suffix Abbreviation Data — loaded dynamically from Google Sheets
  let wmernh_approvedAbbr = {};

  // Suffix Suggestion Data — loaded dynamically from Google Sheets
  let wmernh_suggestedAbbr = {};

  // Regex-based Suffix Suggestion Data — keys with 'regex:' prefix are stored here
  // Format: { regex: RegExp, replacement: string }
  // Google Sheets key formats:
  //   regex:pattern           → bare pattern, case-insensitive (e.g., regex:^रा(\d+)$)
  //   regex:/pattern/flags    → JS literal format (e.g., regex:/(रा)([१-९][०-९]*)/g)
  // Value can use $1, $2, … backreferences
  let wmernh_suggestedAbbrRegex = [];

  // Preserve Case Words — loaded dynamically from Google Sheets
  let wmernh_preserveCaseWords = [];
  let wmernh_preserveCaseWordsRegex = [];

  // Highway Exact Match Data — loaded dynamically from Google Sheets
  let wmernh_suggestedHwyAbbr = {};

  // Suffixes with No Standard Abbreviation — loaded dynamically from Google Sheets
  let wmernh_knownNoAbbr = [];

  // General Word Suggestion Data — loaded dynamically from Google Sheets
  let wmernh_generalWordSuggestions = {};

  // General Word Approved Abbreviation Data — loaded dynamically from Google Sheets
  let wmernh_generalWordApprovedAbbr = {};

  // Translation Settings — loaded from GoogleTranslate sheet
  let translationActive = false; // Only show/do translation if Active=TRUE in sheet
  let translationTargetLanguage = 'ne'; // Nepali by default
  let translationSourceLanguage = 'auto'; // Auto-detect by default
  let translationSpecialRules = []; // Array of { regex, replace } rules (pre-translation)
  let translationPostRules = []; // Array of { regex, replace } rules (post-translation corrections)
  let translationButtonLabel = 'ने.'; // Default button label

  // ========== GOOGLE SHEETS DATA LOADING ==========

  /**
   * Parse the gviz JSON response from Google Sheets.
   * Strips the /*O_o* / wrapper and returns the rows array.
   * Each row is an array of cell values (string | boolean | null).
   */
  function parseGvizJson(responseText) {
    // Strip the JSONP wrapper: /*O_o*/google.visualization.Query.setResponse({...});
    const match = responseText.match(/google\.visualization\.Query\.setResponse\(([\s\S]*)\);?\s*$/);
    if (!match) throw new Error('[WMERNH] Could not parse gviz response');
    const parsed = JSON.parse(match[1]);
    const rows = parsed.table.rows || [];
    return rows.map((row) => row.c.map((cell) => (cell ? cell.v : null)));
  }

  /**
   * Build all 7 data objects from a flat rows array.
   * Row format: [DataType, Key, Value, Disabled, Notes]
   * Rows with Disabled=true or null Key are skipped.
   */
  function buildDataObjects(rows) {
    const approvedAbbr = {};
    const suggestedAbbr = {};
    const suggestedAbbrRegex = [];
    const preserveCaseWordsRegex = [];
    const preserveCaseWords = [];
    const suggestedHwyAbbr = {};
    const knownNoAbbr = [];
    const generalWordSuggestions = {};
    const generalWordApprovedAbbr = {};

    for (const row of rows) {
      const [dataType, key, value, disabled] = row;
      if (!dataType || !key || disabled === true) continue;

      switch (dataType) {
        case 'approvedAbbr':
          if (value) approvedAbbr[key] = value;
          break;
        case 'suggestedAbbr':
          if (value) {
            if (key.startsWith('regex:')) {
              try {
                const raw = key.substring(6); // Remove 'regex:' prefix
                let pattern, flags;
                // Support both /pattern/flags and bare pattern formats
                if (raw.startsWith('/')) {
                  const lastSlash = raw.lastIndexOf('/');
                  if (lastSlash > 0) {
                    pattern = raw.substring(1, lastSlash);
                    const userFlags = raw.substring(lastSlash + 1);
                    // Always ensure 'i' (case-insensitive) is present
                    flags = userFlags.includes('i') ? userFlags : userFlags + 'i';
                  } else {
                    // Malformed: single slash, treat whole thing as pattern
                    pattern = raw.substring(1);
                    flags = 'i';
                  }
                } else {
                  pattern = raw;
                  flags = 'i';
                }
                suggestedAbbrRegex.push({ regex: new RegExp(pattern, flags), replacement: value });
              } catch (e) {
                console.warn('[WMERNH] Invalid regex in suggestedAbbr:', key, e);
              }
            } else {
              suggestedAbbr[key] = value;
            }
          }
          break;
        case 'preserveCase':
          if (key.startsWith('regex:')) {
            const raw = key.substring(6); // Remove 'regex:' prefix
            let pattern, flags;
            if (raw.startsWith('/')) {
              const lastSlash = raw.lastIndexOf('/');
              if (lastSlash > 0) {
                pattern = raw.substring(1, lastSlash);
                const userFlags = raw.substring(lastSlash + 1);
                flags = userFlags.includes('i') ? userFlags : userFlags + 'i';
              } else {
                pattern = raw.substring(1);
                flags = 'i';
              }
            } else {
              pattern = raw;
              flags = 'i';
            }
            preserveCaseWordsRegex.push({ regex: new RegExp(pattern, flags), replacement: value || '$&' });
          } else {
            preserveCaseWords.push(key);
          }
          break;
        case 'hwy_exact':
          if (value) suggestedHwyAbbr[key] = value;
          break;
        case 'no_abbr':
          knownNoAbbr.push(key);
          break;
        case 'general_suggestion':
          if (value) generalWordSuggestions[key] = value;
          break;
        case 'general_approved':
          if (value) generalWordApprovedAbbr[key] = value;
          break;
        case 'translationPostRules':
          // Post-translation corrections: supports both literal and regex patterns
          if (key && value) {
            try {
              let regex;
              if (key.startsWith('regex:')) {
                // Regex pattern
                const raw = key.substring(6); // Remove 'regex:' prefix
                let pattern, flags;
                if (raw.startsWith('/')) {
                  const lastSlash = raw.lastIndexOf('/');
                  if (lastSlash > 0) {
                    pattern = raw.substring(1, lastSlash);
                    const userFlags = raw.substring(lastSlash + 1);
                    flags = userFlags.includes('g') ? userFlags : userFlags + 'g';
                  } else {
                    pattern = raw.substring(1);
                    flags = 'g';
                  }
                } else {
                  pattern = raw;
                  flags = 'g';
                }
                regex = new RegExp(pattern, flags);
              } else {
                // Literal string: escape special regex characters
                const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                regex = new RegExp(escaped, 'g');
              }
              translationPostRules.push({ regex: regex, replace: value });
            } catch (e) {
              console.warn('[WMERNH] Invalid pattern in translationPostRules:', key, e);
            }
          }
          break;
        case 'translationPreRules':
          // Pre-translation special rules: supports both literal and regex patterns
          if (key && value) {
            try {
              let regex;
              if (key.startsWith('regex:')) {
                // Regex pattern
                const raw = key.substring(6); // Remove 'regex:' prefix
                let pattern, flags;
                if (raw.startsWith('/')) {
                  const lastSlash = raw.lastIndexOf('/');
                  if (lastSlash > 0) {
                    pattern = raw.substring(1, lastSlash);
                    const userFlags = raw.substring(lastSlash + 1);
                    flags = userFlags.includes('g') ? userFlags : userFlags + 'g';
                  } else {
                    pattern = raw.substring(1);
                    flags = 'g';
                  }
                } else {
                  pattern = raw;
                  flags = 'gi';
                }
                regex = new RegExp(pattern, flags);
              } else {
                // Literal string: escape special regex characters, case-insensitive
                const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                regex = new RegExp(escaped, 'gi');
              }
              translationSpecialRules.push({ regex: regex, replace: value });
            } catch (e) {
              console.warn('[WMERNH] Invalid pattern in translationPreRules:', key, e);
            }
          }
          break;
      }
    }

    wmernh_approvedAbbr = approvedAbbr;
    wmernh_suggestedAbbr = suggestedAbbr;
    wmernh_suggestedAbbrRegex = suggestedAbbrRegex;
    wmernh_preserveCaseWords = preserveCaseWords;
    wmernh_preserveCaseWordsRegex = preserveCaseWordsRegex;
    wmernh_suggestedHwyAbbr = suggestedHwyAbbr;
    wmernh_knownNoAbbr = knownNoAbbr;
    wmernh_generalWordSuggestions = generalWordSuggestions;
    wmernh_generalWordApprovedAbbr = generalWordApprovedAbbr;

    console.log(`[WMERNH] Data loaded: approvedAbbr=${Object.keys(approvedAbbr).length}, suggestedAbbr=${Object.keys(suggestedAbbr).length}, suggestedAbbrRegex=${suggestedAbbrRegex.length}, preserveCase=${preserveCaseWords.length}, preserveCaseRegex=${preserveCaseWordsRegex.length}, hwyExact=${Object.keys(suggestedHwyAbbr).length}, noAbbr=${knownNoAbbr.length}, generalSugg=${Object.keys(generalWordSuggestions).length}, generalAppr=${Object.keys(generalWordApprovedAbbr).length}, translationPostRules=${translationPostRules.length}, translationPreRules=${translationSpecialRules.length}`);
  }

  /**
   * Load translation settings from the GoogleTranslate sheet.
   * Sheet columns: Country Code | Country Name | Active | Translate Button Label | Source Language | Target Language | ISO-639-1 Code
   * Example:
   *   NP | Nepal | TRUE | ने.' | English | Nepali | ne
   *   IN | India | TRUE | हि.' | English | Hindi | hi
   *   AU | Australia | FALSE | | | |
   */
  async function loadTranslationSettings(countryCode) {
    try {
      const rows = await fetchSheetRows('GoogleTranslate');
      // Find the row matching the current country code
      const countryRow = rows.find((r) => r[0] && r[0].toUpperCase() === countryCode.toUpperCase());
      if (countryRow) {
        const countryName = countryRow[1] || countryCode; // Column B: Country Name
        const isActive = countryRow[2]; // Column C: Active (TRUE/FALSE - boolean from gviz JSON)
        // Only enable translation if Active column is TRUE
        translationActive = isActive === true || isActive === 'TRUE';
        translationButtonLabel = countryRow[3] || countryCode; // Column D: Translate Button Label
        translationSourceLanguage = countryRow[4] ? 'auto' : 'auto'; // Column E: Source Language (always 'auto' for auto-detect)
        translationTargetLanguage = countryRow[6] || 'ne'; // Column G: ISO-639-1 Code (e.g., 'ne', 'hi')
        
        console.log(`[WMERNH] Translation settings loaded for "${countryCode}" (${countryName}): active=${translationActive}, targetLang="${translationTargetLanguage}", sourceLang="${translationSourceLanguage}", buttonLabel="${translationButtonLabel}"`);
      } else {
        console.warn(`[WMERNH] Country "${countryCode}" not found in GoogleTranslate sheet, translation disabled`);
        translationActive = false;
        translationTargetLanguage = 'ne';
        translationSourceLanguage = 'auto';
        translationButtonLabel = countryCode;
        translationSpecialRules = [];
        translationPostRules = [];
      }
    } catch (e) {
      console.error(`[WMERNH] Failed to fetch GoogleTranslate sheet:`, e);
      translationActive = false;
      translationTargetLanguage = 'ne';
      translationSourceLanguage = 'auto';
      translationButtonLabel = countryCode;
      // Translation pre/post rules will be loaded from sheet data
      translationPostRules = [];
    }
  }

  /**
   * Fetch a sheet from Google Sheets as gviz JSON using GM_xmlhttpRequest.
   * Returns a Promise that resolves with the parsed rows array.
   */
  function fetchSheetRows(sheetName) {
    return new Promise((resolve, reject) => {
      const url = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}`;
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        onload(response) {
          if (response.status < 200 || response.status >= 300) {
            reject(new Error(`[WMERNH] HTTP ${response.status} fetching sheet "${sheetName}"`));
            return;
          }
          try {
            resolve(parseGvizJson(response.responseText));
          } catch (e) {
            reject(e);
          }
        },
        onerror(err) {
          reject(new Error(`[WMERNH] Network error fetching sheet "${sheetName}": ${JSON.stringify(err)}`));
        },
      });
    });
  }


  function updateCountryDisplay() {
    if (cachedElements.countryDisplay) {
        cachedElements.countryDisplay.textContent =
            `${detectedCountryName || 'Unknown'} (${detectedCountryCode || '??'})`;
    }
  }
  
  function showCountryToast() {
      // Only show if country was actually detected and WazeToastr is ready
      if (WazeToastr?.Ready && detectedCountryCode && detectedCountryCode !== lastAlertedCountryCode) {
          WazeToastr.Alerts.info(scriptName, `Detected country: ${detectedCountryName} (${detectedCountryCode})`);
          lastAlertedCountryCode = detectedCountryCode;
      } else if (!WazeToastr?.Ready) {
          setTimeout(showCountryToast, 250);  // Retry until WazeToastr is ready
      }
  }
  async function detectCountryFromSDK() {
    // Step 0: Detect country from WME SDK
    try {
      const topCountry = await sdk.DataModel.Countries.getTopCountry();
      if (topCountry && topCountry.abbr) {
        activeCountryCode = topCountry.abbr;
        detectedCountryCode = topCountry.abbr;  // Use abbr (IN, NP) not id (101, 123)
        detectedCountryName = topCountry.name;  // e.g., "India"
        detectedCountryAbbr = topCountry.abbr;  // e.g., "IN"
        console.log(`[WMERNH] Detected country from SDK: "${detectedCountryCode}" (${detectedCountryName})`);
        updateCountryDisplay();
        return true;   // signal that detection succeeded
      }
      return false;    // signal that SDK isn't ready yet
    } catch (e) {
      console.warn('[WMERNH] Could not detect country from SDK, defaulting to "NP":', e);
      return false;    // signal failure
    }
  }
  /**
   * Load country data from Google Sheets.
   * Uses SDK's getTopCountry() to detect the current country, then fetches the matching sheet.
   * Checks sessionStorage first (TTL-based cache); fetches from Sheets if missing/expired.
   * Steps:
   *   1. Detect active country via wmeSDK.DataModel.Countries.getTopCountry()
   *   2. Fetch Countries sheet to map country code → sheet name + button label
   *   3. Fetch country's data sheet → buildDataObjects
   */
  async function loadCountryData() {
    // Step 1: Fetch Countries sheet to map country code → sheet name
    let detected = await detectCountryFromSDK();
    let retries = 0;
    while (!detected && retries < 20) {
        await new Promise(r => setTimeout(r, 500));
        detected = await detectCountryFromSDK();
        retries++;
    }
    if (retries > 0) {
      console.log(`[WMERNH] Country detected after ${retries + 1} attempt(s): ${activeCountryCode}`);
    }
    let countryCode = activeCountryCode;
    let sheetName = activeCountryCode;
    try {
      const countryRows = await fetchSheetRows('Countries');
      console.log(`[WMERNH] Countries sheet has ${countryRows.length} entries:`, countryRows.map(r => r[0]).join(', '));
      // Columns: Country Code | Sheet Name | Country Name | Active | Alt Name Preview
      // Match the detected country code (case-insensitive)
      const matchedRow = countryRows.find((r) => r[0] && r[0].toUpperCase() === detectedCountryCode.toUpperCase());
      if (matchedRow) {
        countryCode = matchedRow[0] || detectedCountryCode;
        sheetName = matchedRow[1] || countryCode;
        // NEW: Read Alt Name Preview default (column index 4)
        wmernh_checkAltNamesDefault = matchedRow[4] !== false; // TRUE by default unless explicitly FALSE
        console.log(`[WMERNH] Found country mapping: ${countryCode} → sheet "${sheetName}", alt preview default: ${wmernh_checkAltNamesDefault}`);
      } else {
        console.warn(`[WMERNH] Country "${detectedCountryCode}" not found in Countries sheet, using defaults`);
        WazeToastr.Alerts.warning(scriptName, `Detected country "${detectedCountryCode}" is not configured in Countries sheet. Using defaults. Contact script author to add support for your country.`);
        countryCode = detectedCountryCode;
        sheetName = 'NP';
      }
    } catch (e) {
      console.error(`[WMERNH] Failed to fetch Countries sheet, using defaults:`, e);
      countryCode = detectedCountryCode;
      sheetName = detectedCountryCode;
    }
    showCountryToast();  // Show toast once WazeToastr is ready (or immediately on country change)
    activeCountryCode = countryCode;
    
    // Load translation settings from GoogleTranslate sheet (includes button label)
    await loadTranslationSettings(countryCode);
    // Sync button label: translationButtonLabel (from sheet) → translateBtnLabel (used in UI)
    translateBtnLabel = translationButtonLabel; // Column D: Translate Button Label (e.g., 'ने.', 'हि.')
    
    // Use country-specific cache key (was: shared key that didn't change per country)
    const cacheKey = SHEET_CACHE_KEY_PREFIX + countryCode;
    
    try {
      // Check cache for THIS country
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const { ts, rows } = JSON.parse(cached);
        if (Date.now() - ts < SHEET_CACHE_TTL_MS) {
          buildDataObjects(rows);
          console.log(`[WMERNH] Using cached data for country "${activeCountryCode}"`);
          return;
        }
      }
    } catch (e) {
      // Ignore corrupt cache
      console.warn('[WMERNH] Cache read error, re-fetching:', e);
    }

    console.log(`[WMERNH] Loading fresh data for "${activeCountryCode}" from sheet "${sheetName}"...`);

    // Step 2: Fetch country data sheet
    try {
      const rows = await fetchSheetRows(sheetName);
      buildDataObjects(rows);
      console.log(`[WMERNH] Data loaded for country "${activeCountryCode}": approvedAbbr=${Object.keys(wmernh_approvedAbbr).length}, suggestedAbbr=${Object.keys(wmernh_suggestedAbbr).length}, suggestedAbbrRegex=${wmernh_suggestedAbbrRegex.length}`);

      // Save to country-specific cache
      try {
        sessionStorage.setItem(
          cacheKey,
          JSON.stringify({ ts: Date.now(), rows }),
        );
      } catch (e) {
        console.warn('[WMERNH] Cache write error:', e);
      }
    } catch (e) {
      console.error(`[WMERNH] Failed to fetch country sheet "${sheetName}". Script will run with empty data:`, e);
      if (typeof WazeToastr !== 'undefined' && WazeToastr?.Alerts) {
        WazeToastr.Alerts.error(scriptName, 'Could not load abbreviation data from Google Sheets. Check your internet connection.');
      }
    }
  }

  // ========== END GOOGLE SHEETS DATA LOADING ==========

  function wmernh_titleCase(str) {
    return str
      .split(/\s+/)
      .map(function (txt) {
      // Preserve-case words: try exact-case match first so entries like "a" and "A"
      // (or "e" and "E") can each be preserved as-is; fall back to case-insensitive
      // normalization for single-casing entries (e.g. "De" -> "de").
        const preserveExact = wmernh_preserveCaseWords.find((w) => w === txt);
        if (preserveExact) return preserveExact;
        const preserve = wmernh_preserveCaseWords.find((w) => w.toLowerCase() === txt.toLowerCase());
        if (preserve) return preserve;
      // Check regex-based preserve-case patterns
      for (const entry of wmernh_preserveCaseWordsRegex) {
        try {
            if (entry.regex.test(txt)) {
              return txt.replace(entry.regex, entry.replacement);
          }
        } catch (e) { /* skip invalid regex */ }
      }
      // Handle hyphenated words
        if (txt.includes('-')) {
          const parts = txt.split('-');
        const firstPart = parts[0];
        const rest = parts.slice(1).join('-');
        // Road code: only when starts with 'NH', 'MDR', or 'SH' and second part contains digits (e.g., NH-125A, MDR-123, SH-45B)
        if (/^(nh|mdr|sh)$/i.test(firstPart) && /\d/.test(rest)) {
            return txt.replace(/^([A-Za-z]+)-(.+)$/i, (match, p1, p2) => p1.toUpperCase() + '-' + p2.toUpperCase());
        }
        // For all other hyphenated words (e.g., East-west → East-West, Chandrapur-Gaur → Chandrapur-Gaur), title case each part
          return parts.map((part) => part.charAt(0).toUpperCase() + part.substr(1).toLowerCase()).join('-');
      }
        return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase();
      })
      .join(' ');
  }

  let wmernh_valueObserver;

  // Add styles for sidebar panel (WME light/dark theme-aware via WME CSS custom properties)
  function addSidebarStyles() {
    if (document.getElementById('wme-rnh-styles')) return;

    const styles = [
      /* Panel root reset */
      '.wme-script-panel.wme-rnh-panel { box-sizing: border-box; padding: 4px; font-family: inherit; font-size: 11px; line-height: 1.45; color: var(--content_default, #333333); }',
      '.wme-rnh-panel *, .wme-rnh-panel *::before, .wme-rnh-panel *::after { box-sizing: border-box; }',

      /* House-standard crimson gradient header */
      '.wme-rnh-panel .wme-header { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 7px 9px; margin-bottom: 8px; border-radius: 6px; background: linear-gradient(135deg, #DC143C 0%, #7d0b22 100%); color: #fff; }',
      '.wme-rnh-panel .wme-header-title { flex: 1 1 auto; min-width: 0; font-size: 12px; font-weight: 700; letter-spacing: .3px; color: #fff; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.wme-rnh-panel .wme-header-title:hover { text-decoration: underline; }',
      '.wme-rnh-panel .wme-header-version { flex: none; font-size: 9px; font-weight: 500; color: rgba(255,255,255,.9); }',
      '.wme-rnh-panel .wme-header-actions { display: flex; gap: 4px; flex: none; }',
      '.wme-rnh-panel .wme-header-actions > button.wme-header-btn { width: 22px; height: 22px; padding: 0; margin: 0; border: none; border-radius: 4px; background: rgba(255,255,255,.15); color: #fff; font-size: 12px; line-height: 1; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }',
      '.wme-rnh-panel .wme-header-actions > button.wme-header-btn:hover { background: rgba(255,255,255,.28); }',
      '.wme-rnh-panel .wme-header-actions > button.wme-header-btn:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }',

      /* Collapsible cards with cyan left accent bar */
      '.wme-rnh-panel .wme-card { padding: 0; margin-bottom: 8px; border: 1px solid var(--hairline, #dadce0); border-radius: 6px; background: var(--background_default, #ffffff); overflow: hidden; }',
      '.wme-rnh-panel .wme-card-header { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--hairline, #dadce0); border-left: 3px solid #29B6F6; background: var(--surface_default, #f8f9fa); cursor: pointer; user-select: none; }',
      '.wme-rnh-panel .wme-card-header:hover .wme-card-title { text-decoration: underline; }',
      '.wme-rnh-panel .wme-card-header:focus-visible { outline: 2px solid var(--primary, #0073e6); outline-offset: -2px; }',
      '.wme-rnh-panel .wme-caret { flex: none; width: 10px; text-align: center; font-size: 10px; line-height: 1; color: #29B6F6; }',
      '.wme-rnh-panel .wme-card-title { flex: 1 1 auto; min-width: 0; font-size: 11px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: var(--content_p1, #202124); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.wme-rnh-panel .wme-card-count { flex: none; font-size: 10px; font-weight: 600; color: var(--content_p2, #5f6368); }',
      '.wme-rnh-panel .wme-card-body { padding: 8px; }',
      '.wme-rnh-panel .wme-card-collapsed > .wme-card-header { border-bottom: none; }',
      '.wme-rnh-panel .wme-card-collapsed > .wme-card-body { display: none; }',

      /* Native checkbox rows (compound selector to beat WME global input rules) */
      '.wme-rnh-panel .wme-layer-row { display: flex; align-items: center; gap: 8px; min-height: 20px; margin: 0 0 4px; padding: 2px 4px; border-radius: 4px; }',
      '.wme-rnh-panel .wme-layer-row:hover { background: var(--surface_default, #f8f9fa); }',
      '.wme-rnh-panel .wme-layer-row:last-child { margin-bottom: 0; }',
      '.wme-rnh-panel .wme-layer-row.rnh-nested-row { margin-left: 18px; }',
      '.wme-rnh-panel .wme-layer-row > input.wme-checkbox { flex: 0 0 auto; box-sizing: border-box; width: 14px !important; height: 14px !important; min-width: 14px; margin: 0 !important; padding: 0 !important; cursor: pointer; accent-color: var(--primary, #0073e6); }',
      '.wme-rnh-panel .wme-layer-label { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 11px; line-height: 1.3; color: var(--content_p1, #202124); cursor: pointer; user-select: none; }',
      '.wme-rnh-panel .wme-layer-row > input.wme-checkbox:disabled { cursor: not-allowed; }',
      '.wme-rnh-panel .wme-layer-row > input.wme-checkbox:disabled + .wme-layer-label { color: var(--content_p3, #a0a0a0); cursor: not-allowed; }',

      /* Highlight color picker row */
      '.wme-rnh-panel .rnh-color-picker-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; padding: 4px; border-top: 1px solid var(--hairline, #dadce0); }',
      '.wme-rnh-panel .rnh-color-picker-label { flex: 1 1 auto; margin: 0; font-size: 11px; font-weight: 600; color: var(--content_p1, #202124); }',
      '.wme-rnh-panel .rnh-color-picker-row > input.rnh-color-picker-input { flex: none; width: 32px !important; height: 22px !important; margin: 0 !important; padding: 1px !important; border: 1px solid var(--hairline, #dadce0); border-radius: 4px; background: var(--surface_default, #f8f9fa); cursor: pointer; }',
      '.wme-rnh-panel .rnh-color-hex { flex: none; font-size: 10px; font-weight: 600; color: var(--content_p2, #5f6368); min-width: 52px; text-align: right; }',

      /* Scan status & progress bar */
      '.wme-rnh-panel .rnh-scan-counter { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; font-size: 11px; color: var(--content_p2, #5f6368); }',
      '.wme-rnh-panel .rnh-spinner { animation: rnh-spin 0.6s infinite linear; color: var(--primary, #0073e6); }',
      '@keyframes rnh-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }',
      '.wme-rnh-panel .rnh-complete-icon { color: #689F38; }',
      '.wme-rnh-panel .rnh-progress-track { width: 100%; height: 6px; margin-bottom: 8px; border-radius: 3px; background: var(--surface_variant, #f0f1f3); border: 1px solid var(--hairline, #dadce0); overflow: hidden; display: none; }',
      '.wme-rnh-panel .rnh-progress-bar { width: 1%; height: 100%; background: var(--primary, #0073e6); transition: width 0.2s ease; }',

      /* Buttons */
      '.wme-rnh-panel button.wme-btn { display: block; width: 100%; padding: 7px 12px; margin: 0 0 8px; border: none; border-radius: 6px; font-size: 11px; font-weight: 600; line-height: 1.2; text-align: center; color: var(--on_primary, #ffffff); cursor: pointer; transition: background-color .15s, opacity .15s; }',
      '.wme-rnh-panel button.wme-btn:disabled { opacity: .45; cursor: not-allowed; }',
      '.wme-rnh-panel button.wme-btn-primary { background: var(--primary, #0073e6); }',
      '.wme-rnh-panel button.wme-btn-primary:hover:not(:disabled) { background: var(--primary_variant, #0052a3); }',

      /* Results list & banners */
      '.wme-rnh-panel .rnh-results { max-height: 550px; overflow-y: auto; }',
      '.wme-rnh-panel .rnh-results-banner { padding: 6px 8px; margin-bottom: 8px; border-radius: 4px; border-left: 3px solid #29B6F6; background: var(--surface_default, #f8f9fa); color: var(--content_p2, #5f6368); font-size: 11px; font-weight: 600; }',
      '.wme-rnh-panel .rnh-results-warning { padding: 6px 8px; margin-bottom: 8px; border-radius: 4px; border: 1px solid #b26a00; background: var(--surface_default, #f8f9fa); color: #b26a00; font-size: 11px; text-align: center; }',
      '.wme-rnh-panel .rnh-results-error { padding: 14px 8px; text-align: center; color: #D32F2F; font-size: 11px; font-weight: 600; }',
      '.wme-rnh-panel .rnh-no-issues { padding: 16px 8px; text-align: center; color: #689F38; font-size: 11px; font-weight: 600; }',

      /* Segment issue cards */
      '.wme-rnh-panel .rnh-segment-item { padding: 8px; margin-bottom: 6px; border: 1px solid var(--hairline, #dadce0); border-radius: 6px; background: var(--background_default, #ffffff); transition: background-color .15s, border-color .15s; }',
      '.wme-rnh-panel .rnh-segment-item:hover { background: var(--surface_default, #f8f9fa); border-color: var(--primary, #0073e6); }',
      '.wme-rnh-panel .rnh-segment-item:last-child { margin-bottom: 0; }',
      '.wme-rnh-panel .rnh-segment-header { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px; }',
      '.wme-rnh-panel .rnh-segment-id { font-size: 11px; font-weight: 600; color: var(--content_p2, #5f6368); cursor: pointer; }',
      '.wme-rnh-panel .rnh-segment-id:hover { color: var(--primary, #0073e6); text-decoration: underline; }',
      '.wme-rnh-panel .rnh-road-type { font-size: 10px; font-weight: 600; color: var(--content_p2, #5f6368); background: var(--surface_variant, #f0f1f3); padding: 2px 6px; border-radius: 4px; white-space: nowrap; }',
      '.wme-rnh-panel .rnh-name-row { margin-bottom: 4px; font-size: 11px; line-height: 1.35; word-break: break-word; }',
      '.wme-rnh-panel .rnh-name-label { font-weight: 600; color: var(--content_p2, #5f6368); min-width: 40px; display: inline-block; }',
      '.wme-rnh-panel .rnh-current-name { color: #D32F2F; font-weight: 500; }',
      '.wme-rnh-panel .rnh-name-arrow { color: var(--content_p3, #a0a0a0); }',
      '.wme-rnh-panel .rnh-suggested-name { color: #689F38; font-weight: 600; }',
      '.wme-rnh-panel .rnh-segment-actions { display: flex; gap: 6px; margin-top: 6px; }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-fix-button { padding: 4px 10px; font-size: 11px; font-weight: 600; background: #689F38; color: #fff; border: none; border-radius: 4px; cursor: pointer; transition: background-color .15s; }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-fix-button:hover:not(:disabled) { background: #8BC34A; }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-fix-button:disabled { opacity: .45; cursor: not-allowed; }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-select-button { padding: 4px 10px; font-size: 11px; font-weight: 600; background: var(--primary, #0073e6); color: var(--on_primary, #ffffff); border: none; border-radius: 4px; cursor: pointer; transition: background-color .15s; }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-select-button:hover:not(:disabled) { background: var(--primary_variant, #0052a3); }',
      '.wme-rnh-panel .rnh-segment-actions > button.rnh-select-button:disabled { opacity: .45; cursor: not-allowed; }',
    ].join('\n');

    const styleEl = document.createElement('style');
    styleEl.id = 'wme-rnh-styles';
    styleEl.textContent = styles;
    document.head.appendChild(styleEl);
  }

  function wmernh_init() {
    // Initialize sidebar panel
    initSidebarPanel();

    const observer = new MutationObserver((mutationsList) => {
      mutationsList.forEach((mutation) => {
        if (mutation.type === 'childList') {
          mutation.removedNodes.forEach((node) => {
            if (node.classList && node.classList.contains('address-edit-card')) {
              if (wmernh_valueObserver) {
                wmernh_valueObserver.disconnect();
              }
            }
          });

          mutation.addedNodes.forEach((node) => {
            if (node.classList && node.classList.contains('address-edit-card')) {
              setTimeout(() => {
                // Main street name
                const streetNameInput = node.querySelector('wz-autocomplete.street-name');
                if (streetNameInput && streetNameInput.shadowRoot) {
                  const wzTextInput = streetNameInput.shadowRoot.querySelector('wz-text-input');
                  if (wzTextInput) {
                    wmernh_monitor(wzTextInput);
                  } else {
                    console.warn('WMERNH: wz-text-input not found in street-name shadowRoot.');
                  }
                } else {
                  console.warn('WMERNH: street-name input or its shadowRoot not found.');
                }
                // Alt street name(s)
                const altStreetInputs = node.querySelectorAll('wz-autocomplete.alt-street-name');
                altStreetInputs.forEach((altInput) => {
                  if (altInput && altInput.shadowRoot) {
                    const altWzTextInput = altInput.shadowRoot.querySelector('wz-text-input');
                    if (altWzTextInput) {
                      wmernh_monitor(altWzTextInput);
                    } else {
                      console.warn('WMERNH: wz-text-input not found in alt-street-name shadowRoot.');
                    }
                  } else {
                    console.warn('WMERNH: alt-street-name input or its shadowRoot not found.');
                  }
                });
              }, 250);
            }
          });
        }
      });
    });
    const editPanel = document.getElementById('edit-panel');
    if (editPanel) {
      observer.observe(editPanel, { childList: true, subtree: true });
    } else {
      console.warn('WMERNH: Edit panel not found for observer.');
    }																														
  }

  // Also observe for alt street card (for alt names)
  const altStreetPanelObserver = new MutationObserver((mutationsList) => {
    mutationsList.forEach((mutation) => {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => {
          if (node.classList && node.classList.contains('edit-alt-street-card')) {
            setTimeout(() => {
              const altStreetInput = node.querySelector('wz-autocomplete.alt-street-name');
              if (altStreetInput && altStreetInput.shadowRoot) {
                const altWzTextInput = altStreetInput.shadowRoot.querySelector('wz-text-input');
                if (altWzTextInput) {
                  wmernh_monitor(altWzTextInput);
                } else {
                  console.warn('WMERNH: wz-text-input not found in alt-street-name shadowRoot (alt card).');
                }
              } else {
                console.warn('WMERNH: alt-street-name input or its shadowRoot not found (alt card).');
              }
            }, 250);
          }
        });
      }
    });
  });
  // Observe the whole document for alt street cards
  altStreetPanelObserver.observe(document.body, { childList: true, subtree: true });

  function wmernh_monitor(element) {
    let abbrContainer = document.createElement('div');
    abbrContainer.id = 'WMERNH_container';

    // Build button HTML conditionally: only show translate button if translation is active for this country
    let translateBtnHtml = '';
    if (translationActive) {
      translateBtnHtml = `<button id="WMERNH_translate_btn" type="button" title="This will add translated name as Alt name.">
        <i class="fa fa-language" aria-hidden="true" style="font-size:14px;"></i>
        ${translateBtnLabel}
      </button>`;
    }
    abbrContainer.innerHTML =
      '<div class="WMERNH_icon" title="WME Standard Suffix Abbreviations"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" d="M4.5 2A2.5 2.5 0 0 0 2 4.5v2.879a2.5 2.5 0 0 0 .732 1.767l4.5 4.5a2.5 2.5 0 0 0 3.536 0l2.878-2.878a2.5 2.5 0 0 0 0-3.536l-4.5-4.5A2.5 2.5 0 0 0 7.38 2H4.5ZM5 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" clip-rule="evenodd" /></svg></div>' +
      '<div id="WMERNH_output">Loading...</div>' +
      translateBtnHtml;
    const statusTextContainer = element.shadowRoot.querySelector('.status-text-container');
    if (!statusTextContainer) {
      console.warn('WMERNH: .status-text-container not found. UI will not be displayed.');
      return;
    }
    statusTextContainer.insertBefore(abbrContainer, statusTextContainer.firstChild);


    let abbrOutput = abbrContainer.querySelector('#WMERNH_output');
    let translateBtn = abbrContainer.querySelector('#WMERNH_translate_btn');


    // --- Translation logic using Google Translate API, preserving tokens/placeholders ---
    async function translateToNepali(text) {
              console.log('[WMERNH] Translation requested:', { input: text, active: translationActive });
            // Skip translation if not active for this country
            if (!translationActive) {
              console.log('[WMERNH] Translation disabled for this country, returning original text');
              return text;
            }
            // Use translation rules loaded from GoogleTranslate sheet
            let specialText = text;
            let specialMatched = false;
            for (const rule of translationSpecialRules) {
              try {
                const regex = new RegExp(rule.regex, 'gi');
                if (regex.test(specialText)) {
                  specialText = specialText.replace(regex, rule.replace);
                  specialMatched = true;
                }
              } catch (e) {
                console.warn('[WMERNH] Invalid regex in translation rule:', rule, e);
              }
            }
            if (specialMatched) {
              console.log('[WMERNH] Special-case translation:', { input: text, output: specialText });
              // Recursively translate the special-case output if it changed
              if (specialText !== text) {
                return await translateToNepali(specialText);
              }
              return specialText;
            }
      if (!text.trim()) {
        console.log('[WMERNH] Empty input, skipping translation.');
        return text;
      }
      // Simple token preservation: skip translation for {...} and [signal] blocks
      const tokenRegex = /({[^}]+}|\[signal\][^\[]*\[\/signal\])/g;
      let tokens = [];
      let replaced = text.replace(tokenRegex, (m) => {
        tokens.push(m);
        return `__TOKEN_${tokens.length - 1}__`;
      });

      // Expand common abbreviations before translation (e.g., Rd -> Road)
      // Use the wmernh_approvedAbbr mapping
      replaced = replaced.replace(/\b([A-Za-z]{2,5})\b/g, (match) => {
        // Only expand if in the abbreviation list and not all uppercase (to avoid e.g. NH for highways)
        if (wmernh_approvedAbbr[match] && match !== match.toUpperCase()) {
          return wmernh_approvedAbbr[match];
        }
        return match;
      });
      const hasLatin = /[A-Za-z]/.test(replaced);
      const hasDevanagari = /[\u0900-\u097F]/.test(replaced);
      
      // Use source language from GoogleTranslate sheet; if 'auto' then detect
      let sourceLang = translationSourceLanguage;
      if (sourceLang === 'auto') {
        if (hasLatin && !hasDevanagari) {
          sourceLang = 'en';
        } else if (hasDevanagari && !hasLatin) {
          sourceLang = translationTargetLanguage;
        }
      }
      
      // Google Translate API (unofficial, public endpoint)
      console.log('[WMERNH] Translation API call:', { replaced, sourceLang, targetLang: translationTargetLanguage });
      try {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sourceLang}&tl=${translationTargetLanguage}&dt=t&q=${encodeURIComponent(replaced)}`;
        console.debug('WMERNH translate request', {
          originalText: text,
          translatedInput: replaced,
          sourceLang,
          targetLang: translationTargetLanguage,
          url,
        });
        return await new Promise((resolve) => {
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'json',
            onload: function(response) {
              if (response.status < 200 || response.status >= 300) {
                console.error('WMERNH translate HTTP error', {
                  status: response.status,
                  statusText: response.statusText,
                  url,
                  responseText: response.responseText,
                });
                resolve(text);
                return;
              }
              let res = response.response;
              console.log('[WMERNH] Translation API response:', { url, response: res });
              if (typeof res === 'string') {
                try { res = JSON.parse(res); } catch {}
              }
              let translated = Array.isArray(res) && Array.isArray(res[0]) ? res[0].map(seg => Array.isArray(seg) ? seg[0] : '').join('') : (res?.[0]?.[0]?.[0] ?? replaced);
              // Restore tokens
              translated = translated.replace(/__TOKEN_(\d+)__/g, (_, i) => tokens[+i] || '');
              // Post-translation fix: Replace 'रोड' with 'सडक'
              translated = translated.replace(/\u0930\u094B\u0921/g, 'सडक'); // Unicode for 'रोड'
              translated = translated.replace(/रोड/g, 'सडक'); // Fallback for direct string
              translated = translated.replace(/मार्गा/g, 'मार्ग'); // Replace 'मार्गा' with 'मार्ग'

              // Ensure spaces before and after hyphens, matching English style
              // Only if the original input had ' - ' (space-hyphen-space), enforce it in the output
              if (/\s-\s/.test(text)) {
                // Remove any existing spaces around hyphens, then add single spaces
                translated = translated.replace(/\s*-\s*/g, ' - ');
              }

              console.log('[WMERNH] Translation result:', { input: text, replaced, output: translated });
              
              // Apply post-translation correction rules (e.g., Nepali: मार्गा → मार्ग)
              for (const rule of translationPostRules) {
                try {
                  if (rule.regex && rule.replace) {
                    // For regex string patterns, create RegExp with global flag
                    const regex = rule.regex instanceof RegExp ? rule.regex : new RegExp(rule.regex, 'g');
                    if (regex.test(translated)) {
                      const before = translated;
                      translated = translated.replace(regex, rule.replace);
                      console.log(`[WMERNH] Post-translation correction applied:`, { rule: rule.regex, before, after: translated });
                    }
                  }
                } catch (e) {
                  console.warn('[WMERNH] Invalid post-translation rule:', rule, e);
                }
              }
              
              resolve(translated);
            },
            onerror: function(error) {
              console.error('[WMERNH] Translation API error:', { error, url, input: text, replaced, sourceLang });
              console.error('WMERNH translate request failed', { error, url, originalText: text, translatedInput: replaced, sourceLang });
              resolve(text);
            }
          });
        });
      } catch (e) {
        console.error('[WMERNH] Translation exception:', { error: e, input: text, replaced, sourceLang });
        return text;
      }
    }


    // --- Inline Nepali suggestion element (async) ---
    let nepaliSuggestion = document.createElement('span');
    nepaliSuggestion.id = 'WMERNH_nepali_suggestion';
    nepaliSuggestion.style.cssText = 'margin-left:10px;color:#1565c0;font-size:0.95em;font-style:italic;';
    abbrContainer.appendChild(nepaliSuggestion);

    let lastSuggestValue = '';
    async function updateNepaliSuggestion() {
      const currentValue = element.value.trim();
      if (!currentValue || !translationActive) {
        nepaliSuggestion.textContent = '';
        lastSuggestValue = '';
        return;
      }
      // Avoid duplicate requests for same value
      if (currentValue === lastSuggestValue) return;
      lastSuggestValue = currentValue;
      nepaliSuggestion.textContent = 'Translating...';
      const translated = await translateToNepali(currentValue);
      if (translated && translated !== currentValue) {
        nepaliSuggestion.textContent = `${translated}`;
      } else {
        nepaliSuggestion.textContent = '';
      }
    }

    // Update suggestion on input (debounced async)
    let suggestTimeout;
    element.addEventListener('input', () => {
      clearTimeout(suggestTimeout);
      suggestTimeout = setTimeout(updateNepaliSuggestion, 350);
    });
    // Initial update
    updateNepaliSuggestion();

    // --- Add translation button click handler (async) ---
    if (translateBtn) {
      translateBtn.addEventListener('click', async function() {
        const currentValue = element.value.trim();
        if (!currentValue) return;
        translateBtn.disabled = true;
        translateBtn.textContent = 'Translating...';
        const translated = await translateToNepali(currentValue);
        translateBtn.textContent = 'ने.';
        translateBtn.disabled = false;

        // --- SDK-based alt name update ---
        try {
          if (typeof sdk.Editing?.isEditingAllowed === 'function' && !(await sdk.Editing.isEditingAllowed())) {
            WazeToastr.Alerts.warning(`${scriptName}`, 'Editing is currently not allowed in WME.');
            return;
          }
          // Get selected segments from SDK
          const selection = await sdk.Editing.getSelection();
          if (!selection || !selection.ids || selection.ids.length === 0) {
            alert('No segment selected!');
            return;
          }
          const segmentId = selection.ids[0];
          const segment = await sdk.DataModel.Segments.getById({ segmentId });
          if (!segment) {
            alert('Selected segment not found!');
            return;
          }
          // Resolve cityId safely (primary street, then alt streets, then top city)
          const getStreetCityId = async (streetId) => {
            if (!streetId) return null;
            try {
              const street = await sdk.DataModel.Streets.getById({ streetId });
              return street && street.cityId ? street.cityId : null;
            } catch (e) {
              return null;
            }
          };

          let cityId = await getStreetCityId(segment.primaryStreetId);
          if (!cityId && Array.isArray(segment.alternateStreetIds)) {
            for (const sid of segment.alternateStreetIds) {
              cityId = await getStreetCityId(sid);
              if (cityId) break;
            }
          }
          if (!cityId) {
            const topCity = await sdk.DataModel.Cities.getTopCity();
            cityId = topCity && topCity.id ? topCity.id : null;
          }
          if (!cityId) {
            alert('Could not determine city for alt name.');
            return;
          }

          // The primary street must be included in the address update, otherwise
          // WME clears it ("typed primary name is missing when translation button is pressed").
          // Detect whether this translate button sits on the primary street field.
          const root = element.getRootNode();
          const host = root && root.host ? root.host : null;
          const isPrimaryStreetInput = !!(host && host.matches && host.matches('wz-autocomplete.street-name'));

          // Resolve the primary street ID to preserve:
          //  - the existing saved primary street, or
          //  - the street matching the name currently typed in the primary field
          //    (get-or-create), which catches unsaved or renamed primary names.
          let primaryStreetIdForUpdate = segment.primaryStreetId || null;
          if (isPrimaryStreetInput && currentValue) {
            // Read the currently saved primary name (empty if the name is unsaved)
            let savedPrimaryName = '';
            if (segment.primaryStreetId) {
              try {
                const savedPrimary = await sdk.DataModel.Streets.getById({ streetId: segment.primaryStreetId });
                savedPrimaryName = savedPrimary && savedPrimary.name ? savedPrimary.name : '';
              } catch (e) {
                savedPrimaryName = '';
              }
            }
            // If the typed name differs from the saved primary, get-or-create the
            // street for the typed value so the rename/new name is preserved.
            if (savedPrimaryName.toLowerCase() !== currentValue.toLowerCase()) {
              let typedPrimaryStreet = await sdk.DataModel.Streets.getStreet({ cityId, streetName: currentValue });
              if (!typedPrimaryStreet) {
                typedPrimaryStreet = await sdk.DataModel.Streets.addStreet({ streetName: currentValue, cityId });
              }
              primaryStreetIdForUpdate = typedPrimaryStreet.id;
            }
          }

          // Check if alt street with this name already exists
          let altStreet = await sdk.DataModel.Streets.getStreet({ cityId, streetName: translated });
          if (!altStreet) {
            altStreet = await sdk.DataModel.Streets.addStreet({ streetName: translated, cityId });
          }
          // Add to alternateStreetIds if not already present
          let alternateStreetIds = Array.isArray(segment.alternateStreetIds) ? [...segment.alternateStreetIds] : [];
          if (!alternateStreetIds.includes(altStreet.id)) {
            alternateStreetIds.push(altStreet.id);
            const addressData = { alternateStreetIds };
            if (primaryStreetIdForUpdate) {
              addressData.primaryStreetId = primaryStreetIdForUpdate;
            }
            await sdk.DataModel.Segments.updateAddress({
              segmentId,
              addressData,
            });
            WazeToastr.Alerts.success(`${scriptName}`, `Nepali alt name "${translated}" added successfully!`);
          } else {
            WazeToastr.Alerts.info(`${scriptName}`, `Nepali alt name "${translated}" already present.`);
          }
        } catch (err) {
          console.error(`Failed to add Nepali alt name "${translated}" via SDK:`, err);
          alert(`Failed to add Nepali alt name "${translated}". See console for details.`);
        }
      });
    }

    if (!element.shadowRoot.getElementById('wme-rnh-monitor-styles')) {
      const css = [
        '.status-text-container {width: calc(100% + ' +
          (document.querySelector('#edit-panel .address-edit-card .street-name-row .tts-playback') ? document.querySelector('#edit-panel .address-edit-card .street-name-row .tts-playback').offsetWidth : 0) +
          'px); display: flex; flex-direction: column-reverse;}',
        '#WMERNH_container {display: flex; align-items: center; flex-grow: 1; margin-top: var(--wz-label-margin, 8px); padding: 3px 6px; border: 1px solid var(--hairline, #dadce0); border-radius: 5px; background: var(--surface_default, #f8f9fa); color: var(--content_p1, #202124); gap: 5px; cursor: default; transition: background 0.2s linear, color 0.2s linear; font-size: 0.9em;}',
        '#WMERNH_output {color: var(--content_p1, #202124); white-space: pre-wrap; flex-grow: 1;}',
        '.WMERNH_icon {display: inline-flex; padding: 2px; height: 12px; background: rgba(0,0,0,0.45); color: #ffffff; border-radius: 3px; flex-shrink: 0; margin-right: 4px;}',
        '.WMERNH_icon svg {height: 100%;}',
        '#WMERNH_translate_btn {margin-left: 8px; display: inline-flex; align-items: center; gap: 3px; padding: 2px 6px; font-family: inherit; font-size: 12px; font-weight: 600; background: var(--surface_default, #f8f9fa); color: var(--content_p1, #202124); border: 1px solid var(--hairline, #dadce0); border-radius: 4px; cursor: pointer; flex-shrink: 0;}',
        '#WMERNH_translate_btn:hover:not(:disabled) {background: var(--surface_variant, #f0f1f3); border-color: var(--primary, #0073e6);}',
        '#WMERNH_translate_btn:disabled {opacity: 0.5; cursor: not-allowed;}',
        '#WMERNH_container.info {background: #e0f2fe; border-color: #7dd3fc;}',
        '#WMERNH_container.check {background: #fef3c7; border-color: #fcd34d; cursor: pointer;}',
        '#WMERNH_container.check:hover {background: #fde68a;}',
        '#WMERNH_container.valid {background: #d1fae5; border-color: #6ee7b7;}',
        '#WMERNH_container.info #WMERNH_output, #WMERNH_container.check #WMERNH_output, #WMERNH_container.valid #WMERNH_output {color: #202124;}',
      ].join(' ');
      const styleElement = document.createElement('style');
      styleElement.id = 'wme-rnh-monitor-styles';
      styleElement.type = 'text/css';
      styleElement.textContent = css;
      element.shadowRoot.appendChild(styleElement);
    }

    if (wmernh_valueObserver) {
      wmernh_valueObserver.disconnect();
    }
    wmernh_valueObserver = new MutationObserver((mutationsList, observer) => {
      for (let mutation of mutationsList) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'value') {
          wmernh_update(element, abbrContainer, abbrOutput);
        }
      }
    });
    wmernh_valueObserver.observe(element, { attributes: true });

    wmernh_update(element, abbrContainer, abbrOutput);

    // Add Tab key support for applying suggestion
    element.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        const abbrContainer = element.shadowRoot.querySelector('#WMERNH_container');
        if (abbrContainer && abbrContainer.classList.contains('check')) {
          const abbrOutput = abbrContainer.querySelector('#WMERNH_output');
          // Simulate click to apply suggestion
          abbrContainer.click();
          e.preventDefault();
        }
      }
    });
  }

  function wmernh_analyzeSuffix(suffix, exactOnly = false) {
    const suffixLower = suffix.toLowerCase();
    let result = { status: 'info', message: 'No match for suffix.', proposed: suffix, original: suffix };

    const isKnownNoAbbrExact = (sLower) => wmernh_knownNoAbbr.some((kna) => kna.toLowerCase() === sLower);
    const getKnownNoAbbrCased = (sLower) => wmernh_knownNoAbbr.find((kna) => kna.toLowerCase() === sLower);

    // 0. Exact match for highway abbreviations (special case)
    const hwyKey = Object.keys(wmernh_suggestedHwyAbbr).find((key) => key.toLowerCase() === suffixLower);
    if (hwyKey) {
      const suggestedHwy = wmernh_suggestedHwyAbbr[hwyKey];
      if (suggestedHwy.toLowerCase() !== suffixLower) {
        return { status: 'check', message: `Use ${suggestedHwy} for ${hwyKey}`, proposed: suggestedHwy, original: suffix };
      } else {
        return { status: 'valid', message: `${suggestedHwy}`, proposed: suggestedHwy, original: suffix };
      }
    }

    // 1. Exact match: Typed IS an approved abbreviation (e.g., "Rd")
    if (wmernh_approvedAbbr.hasOwnProperty(suffix)) {
      return { status: 'valid', message: `${suffix} for ${wmernh_approvedAbbr[suffix]}`, proposed: suffix, original: suffix };
    }
    const approvedKeyCi = Object.keys(wmernh_approvedAbbr).find((k) => k.toLowerCase() === suffixLower);
    if (approvedKeyCi) {
      return { status: 'valid', message: `${approvedKeyCi} for ${wmernh_approvedAbbr[approvedKeyCi]}`, proposed: approvedKeyCi, original: suffix };
    }

    // 2. Exact match: Typed IS a known non-abbreviated suffix (e.g., "Lane")
    if (isKnownNoAbbrExact(suffixLower)) {
      const casedNoAbbr = getKnownNoAbbrCased(suffixLower) || suffix;
      return { status: 'valid', message: casedNoAbbr, proposed: casedNoAbbr, original: suffix };
    }

    // ★ NEW: Purely numeric suffixes are address numbers, not abbreviable words
    if (suffix.length <= 1) {
    //if (/^\d+$/.test(suffix)) {
      return result;  // returns { status: 'info', message: 'No match for suffix.' }
    }

    const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suffixRegex = new RegExp(`^${escapedSuffix}`, 'i');

    // 3. Suggestion: Typed is (prefix of) a full word that should be abbreviated (e.g., "Street" or "Stre" -> "St")
    let suggestFromFullKey = Object.keys(wmernh_suggestedAbbr).find((key) => key.toLowerCase() === suffixLower);
    if (!suggestFromFullKey && !exactOnly) {
      suggestFromFullKey = Object.keys(wmernh_suggestedAbbr).find((key) => suffixRegex.test(key));
    }
    if (suggestFromFullKey) {
      const suggestedAbbr = wmernh_suggestedAbbr[suggestFromFullKey];
      if (suggestedAbbr.toLowerCase() !== suffixLower) {
        return { status: 'check', message: `Use ${suggestedAbbr} for ${suggestFromFullKey}`, proposed: suggestedAbbr, original: suffix };
      } else {
        // Typed the same as the suggestion (e.g. typed "Lane", suggested "Lane" because "Ln":"Lane")
        if (isKnownNoAbbrExact(suggestedAbbr.toLowerCase())) {
          const casedNoAbbr = getKnownNoAbbrCased(suggestedAbbr.toLowerCase()) || suggestedAbbr;
          return { status: 'valid', message: casedNoAbbr, proposed: casedNoAbbr, original: suffix };
        }
        const finalApprovedKeyCi = Object.keys(wmernh_approvedAbbr).find((k) => k.toLowerCase() === suggestedAbbr.toLowerCase());
        if (finalApprovedKeyCi) {
          return { status: 'valid', message: `${finalApprovedKeyCi} for ${wmernh_approvedAbbr[finalApprovedKeyCi]}`, proposed: finalApprovedKeyCi, original: suffix };
        }
      }
    }

    // 4. Suggestion: Typed is (prefix of) a known non-abbreviated word (e.g., "Lan" -> "Lane")
    if (!exactOnly) {
      const knownNoAbbrCompletion = wmernh_knownNoAbbr.find((key) => suffixRegex.test(key));
      if (knownNoAbbrCompletion && knownNoAbbrCompletion.toLowerCase() !== suffixLower) {
        return { status: 'check', message: `Use ${knownNoAbbrCompletion}`, proposed: knownNoAbbrCompletion, original: suffix };
      }
    }
    // 5. Suggestion: Typed is (prefix of) an approved abbreviation (e.g., "Al" -> "Ally")
    if (!exactOnly) {
      const approvedAbbrCompletionKey = Object.keys(wmernh_approvedAbbr).find((key) => suffixRegex.test(key));
      if (approvedAbbrCompletionKey && approvedAbbrCompletionKey.toLowerCase() !== suffixLower) {
        return { status: 'check', message: `Use ${approvedAbbrCompletionKey} for ${wmernh_approvedAbbr[approvedAbbrCompletionKey]}`, proposed: approvedAbbrCompletionKey, original: suffix };
      }
    }

    // 6. Regex-based suggestions (e.g., regex:^रा(\d+)$ → रारा०$1)
    for (const entry of wmernh_suggestedAbbrRegex) {
      try {
        const proposed = suffix.replace(entry.regex, entry.replacement);
        if (proposed !== suffix && proposed.toLowerCase() !== suffixLower) {
          return { status: 'check', message: `Use ${proposed}`, proposed: proposed, original: suffix };
        }
      } catch (e) {
        console.warn('[WMERNH] Error applying regex suggestion:', entry, e);
      }
    }

    return result;
  }

  function wmernh_update(element, abbrContainer, abbrOutput) {
    abbrContainer.classList.remove('valid', 'check', 'info');
    abbrContainer.onclick = null;
    abbrOutput.innerText = 'Awaiting input...';

    const currentValue = element.value.trim();
    if (!currentValue) {
      return;
    }

    if (currentValue.match(/^The [a-zA-Z0-9\s'-]+$/i) && currentValue.split(/\s+/).length <= 3) {
      // "The x" or "The x y"
      abbrContainer.classList.add('info');
      abbrOutput.innerText = "Do not abbreviate 'The x' names";
      return;
    }

    let currentWords = currentValue.split(/\s+/);
    let proposedWords = [...currentWords];
    let preSuffixChangesMade = false;
    let overallStatus = 'info';
    let messages = [];

    // --- Process Pre-Suffix Words ---
    if (currentWords.length > 1) {
      for (let i = 0; i < currentWords.length - 1; i++) {
        const word = currentWords[i];
        const wordLower = word.toLowerCase();

        const generalApprovedKeyCi = Object.keys(wmernh_generalWordApprovedAbbr).find((k) => k.toLowerCase() === wordLower);
        if (generalApprovedKeyCi) {
          // Word is already an approved general abbreviation
          if (word !== generalApprovedKeyCi) {
            // Correct casing if needed
            proposedWords[i] = generalApprovedKeyCi;
            preSuffixChangesMade = true;
          }
          continue;
        }

        const generalSuggestionKeyCi = Object.keys(wmernh_generalWordSuggestions).find((k) => k.toLowerCase() === wordLower);
        if (generalSuggestionKeyCi) {
          const suggestedGeneralAbbr = wmernh_generalWordSuggestions[generalSuggestionKeyCi];
          if (suggestedGeneralAbbr.toLowerCase() !== wordLower) {
            proposedWords[i] = suggestedGeneralAbbr;
            preSuffixChangesMade = true;
          }
        }
      }
    }

    // --- Process Suffix (last word) ---
    let suffixAnalysis = {
      status: 'info',
      message: currentWords.length > 0 ? 'Awaiting valid suffix.' : 'Awaiting input.',
      proposed: currentWords.length > 0 ? currentWords[currentWords.length - 1] : '',
      original: currentWords.length > 0 ? currentWords[currentWords.length - 1] : '',
    };
    if (currentWords.length > 0) {
      const potentialSuffix = currentWords[currentWords.length - 1];
      suffixAnalysis = wmernh_analyzeSuffix(potentialSuffix);
      proposedWords[currentWords.length - 1] = suffixAnalysis.proposed;
    }

    // --- Combine Results and Determine UI ---
    const finalProposedString = wmernh_titleCase(proposedWords.join(' '));
    const suffixChanged = currentWords.length > 0 && suffixAnalysis.proposed.toLowerCase() !== suffixAnalysis.original.toLowerCase();
    const capitalizationChanged = currentValue !== finalProposedString;
    let anyChangeProposed = preSuffixChangesMade || suffixChanged || capitalizationChanged;

    if (anyChangeProposed) {
      overallStatus = 'check';
      let suggestionDetails = [];
      if (preSuffixChangesMade) suggestionDetails.push('word(s) before suffix');
      if (suffixChanged) suggestionDetails.push('suffix');

      messages.push(`Suggest: "${finalProposedString}"`);
      if (suggestionDetails.length > 0) {
        messages.push(`(Changes to ${suggestionDetails.join(' & ')})`);
      }
      if (suffixChanged && suffixAnalysis.message && suffixAnalysis.message.startsWith('Use ')) {
        messages.push(suffixAnalysis.message); // Add specific suffix suggestion message
      }

      abbrContainer.onclick = function () {
        element.value = finalProposedString;
      };
    } else {
      // No changes proposed, evaluate if current input is valid or just no rules hit
      let allWordsAreStandard = true; // Assume true unless a known full word (that can be abbreviated) is found
      if (currentWords.length > 1) {
        for (let i = 0; i < currentWords.length - 1; i++) {
          const word = currentWords[i];
          const wordLower = word.toLowerCase();
          // Check if it's a full word that *could* be abbreviated, but isn't
          const canBeAbbreviatedKey = Object.keys(wmernh_generalWordSuggestions).find((k) => k.toLowerCase() === wordLower);
          // And it's not already an abbreviation of itself or something else
          const isAbbreviation = Object.keys(wmernh_generalWordApprovedAbbr).find((k) => k.toLowerCase() === wordLower);
          if (canBeAbbreviatedKey && !isAbbreviation) {
            allWordsAreStandard = false;
            break;
          }
        }
      }

      if (suffixAnalysis.status === 'valid' && allWordsAreStandard) {
        overallStatus = 'valid';
        messages.push(suffixAnalysis.message || `"${currentValue}" is standard.`);
      } else {
        overallStatus = 'info'; // Default to info if not perfectly valid or no suggestions
        if (!allWordsAreStandard) {
          messages.push('Consider standard abbreviations for words before suffix.');
        }
        if (suffixAnalysis.status === 'info') {
          messages.push(suffixAnalysis.message || 'Check suffix standards.');
        } else if (suffixAnalysis.status === 'valid' && !allWordsAreStandard) {
          // Suffix is fine, but pre-words are not optimal
          messages.push(`Suffix "${suffixAnalysis.proposed}" is standard.`);
        } else {
          messages.push(suffixAnalysis.message || `Review standards for "${currentValue}"`);
        }
      }
    }

    abbrContainer.classList.add(overallStatus);
    abbrOutput.innerText = messages.filter((m) => m).join('\n') || 'Awaiting input or check standards.';
  }

  // ========== SIDEBAR PANEL FUNCTIONS ==========

  // ========== ALERT BADGE (below Settings) ==========

  /**
   * Create the ⚠️ alert badge below WME's Settings (prefs) sidebar item.
   * Visible while a scan found road name issues; clicking it opens the script tab.
   * Pattern follows EZRoad Mod's bug icon (wz-button + wz-notification-indicator).
   */
  function createAlertBadge() {
    if (alertBadge) return;

    // Place below WME's Settings item in the left sidebar nav
    const prefsItem = document.querySelector('wz-navigation-item[data-for="prefs"]');
    if (!prefsItem) {
      // Sidebar not ready yet — retry until it exists
      alertBadgeTimer = setTimeout(createAlertBadge, 1000);
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.id = 'wmernh-alert-badge';
    wrapper.style.cssText = 'display: none; justify-content: center; align-items: center; padding-top: 8px; padding-bottom: 8px;';

    const badgeBtn = document.createElement('wz-button');
    badgeBtn.color = 'text';
    badgeBtn.size = 'sm';
    badgeBtn.id = 'wmernh-alert-button';
    badgeBtn.type = 'button';
    badgeBtn.title = `${scriptName}`;
    badgeBtn.innerHTML = `
      <i class="w-icon w-icon-list" id="wmernh-alert-icon" style="font-size: 18px; line-height: 1;" title="Road name issues found"></i>
      <wz-notification-indicator value="0" id="wmernh-alert-count" style="display: none;"></wz-notification-indicator>
    `;
    badgeBtn.addEventListener('click', openSidebarTab);
    wrapper.appendChild(badgeBtn);

    prefsItem.insertAdjacentElement('afterend', wrapper);
    alertBadge = wrapper;
  }

  /**
   * Show/hide the alert badge based on whether the last scan found issues.
   */
  function updateAlertBadge() {
    if (!alertBadge) return;
    const count = scannedSegments.length;
    const badgeBtn = alertBadge.querySelector('#wmernh-alert-button');
    const countBadge = alertBadge.querySelector('#wmernh-alert-count');
    const icon = alertBadge.querySelector('#wmernh-alert-icon');
    if (count > 0) {
      if (countBadge) {
        countBadge.value = count;
        countBadge.style.display = 'inline-flex';
      }
      if (badgeBtn) badgeBtn.title = `${count} segment${count === 1 ? '' : 's'} with road name issues. Click to open ${scriptName}.`;
      if (icon) icon.style.color = '#ff3333ff'; // Red when issues found
      alertBadge.style.display = 'flex';
    } else {
      if (countBadge) countBadge.style.display = 'none';
      alertBadge.style.display = 'none';
    }
  }

  /**
   * Programmatically open the script's sidebar tab.
   * The SDK's tabLabel is the clickable tab button; clicking it activates the pane.
   */
  function openSidebarTab() {
    if (!sidebarTabLabel) return;
    try {
      sidebarTabLabel.click();
    } catch (e) {
      console.warn(`${scriptName}: Could not open sidebar tab:`, e);
    }
  }

  async function initSidebarPanel() {
    try {
      addSidebarStyles();

      const { tabLabel, tabPane } = await sdk.Sidebar.registerScriptTab();

      // Keep a reference to the tab label so the alert badge can open the panel
      sidebarTabLabel = tabLabel;
      createAlertBadge();

      // Set tab label
      tabLabel.textContent = 'RNH';
      tabLabel.title = `${scriptName}`;

      // Helper to build a collapsible card with persisted state and keyboard accessibility
      const createCollapsibleCard = (titleText, storageKey, countText = '') => {
        const card = document.createElement('div');
        card.className = 'wme-card wme-card-collapsible';

        const isCollapsed = localStorage.getItem(storageKey) === 'true';
        if (isCollapsed) card.classList.add('wme-card-collapsed');

        const header = document.createElement('div');
        header.className = 'wme-card-header';
        header.setAttribute('role', 'button');
        header.tabIndex = 0;
        header.setAttribute('aria-expanded', String(!isCollapsed));

        const caret = document.createElement('span');
        caret.className = 'wme-caret';
        caret.textContent = isCollapsed ? '▸' : '▾';

        const cardTitle = document.createElement('span');
        cardTitle.className = 'wme-card-title';
        cardTitle.textContent = titleText;

        const cardCount = document.createElement('span');
        cardCount.className = 'wme-card-count';
        cardCount.textContent = countText;

        header.appendChild(caret);
        header.appendChild(cardTitle);
        header.appendChild(cardCount);

        const body = document.createElement('div');
        body.className = 'wme-card-body';

        const toggle = () => {
          const collapsed = card.classList.toggle('wme-card-collapsed');
          caret.textContent = collapsed ? '▸' : '▾';
          header.setAttribute('aria-expanded', String(!collapsed));
          localStorage.setItem(storageKey, String(collapsed));
        };
        header.addEventListener('click', toggle);
        header.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        });

        card.appendChild(header);
        card.appendChild(body);
        return { card, body, countEl: cardCount };
      };

      // Create main panel root
      const container = document.createElement('div');
      container.className = 'wme-script-panel wme-rnh-panel';

      // Crimson gradient script heading
      const panelHeader = document.createElement('div');
      panelHeader.className = 'wme-header';

      const headerTitle = document.createElement('a');
      headerTitle.className = 'wme-header-title';
      headerTitle.href = forumURL;
      headerTitle.target = '_blank';
      headerTitle.rel = 'noopener noreferrer';
      headerTitle.textContent = `${scriptName}`;
      headerTitle.title = `${scriptName}`;

      const headerVersion = document.createElement('span');
      headerVersion.className = 'wme-header-version';
      headerVersion.textContent = `v${scriptVersion}`;

      const headerActions = document.createElement('span');
      headerActions.className = 'wme-header-actions';

      const rescanBtn = document.createElement('button');
      rescanBtn.type = 'button';
      rescanBtn.className = 'wme-header-btn';
      rescanBtn.title = 'Rescan on-screen segments';
      rescanBtn.textContent = '↻';
      rescanBtn.addEventListener('click', () => scanRoadNames());

      const infoBtn = document.createElement('button');
      infoBtn.type = 'button';
      infoBtn.className = 'wme-header-btn';
      infoBtn.title = "What's new";
      infoBtn.textContent = 'ⓘ';
      infoBtn.addEventListener('click', () => {
        if (WazeToastr?.Interface?.ShowScriptUpdate) {
          WazeToastr.Interface.ShowScriptUpdate(scriptName, scriptVersion, updateMessage, downloadUrl, forumURL);
        }
      });

      headerActions.appendChild(rescanBtn);
      headerActions.appendChild(infoBtn);
      panelHeader.appendChild(headerTitle);
      panelHeader.appendChild(headerVersion);
      panelHeader.appendChild(headerActions);
      container.appendChild(panelHeader);

      // Card 1: Settings & Preview (country badge displayed on the right of card header)
      const settingsCard = createCollapsibleCard(
        'Settings & Preview',
        'wme-rnh-card-settings-collapsed',
        `${detectedCountryName || 'Unknown'} (${detectedCountryCode || '??'})`,
      );
      cachedElements.countryDisplay = settingsCard.countEl;

      // Preview checkbox row
      const previewRow = document.createElement('div');
      previewRow.className = 'wme-layer-row';
      const previewCheckbox = document.createElement('input');
      previewCheckbox.type = 'checkbox';
      previewCheckbox.id = 'rnh-preview-checkbox';
      previewCheckbox.className = 'wme-checkbox';
      previewCheckbox.checked = previewEnabled;
      previewCheckbox.onchange = onPreviewChanged;
      const previewLabel = document.createElement('label');
      previewLabel.htmlFor = 'rnh-preview-checkbox';
      previewLabel.className = 'wme-layer-label';
      previewLabel.textContent = 'Preview (highlight segments with issues)';
      previewRow.appendChild(previewCheckbox);
      previewRow.appendChild(previewLabel);
      settingsCard.body.appendChild(previewRow);

      // Preview alternative names checkbox row (nested under preview)
      const altNamesRow = document.createElement('div');
      altNamesRow.className = 'wme-layer-row rnh-nested-row';
      const altNamesCheckbox = document.createElement('input');
      altNamesCheckbox.type = 'checkbox';
      altNamesCheckbox.id = 'rnh-preview-alt-names-checkbox';
      altNamesCheckbox.className = 'wme-checkbox';
      const localStorageKey = `wme-rnh-preview-alt-names-enabled-${detectedCountryCode}`;
      const savedState = localStorage.getItem(localStorageKey);
      previewAltNamesEnabled = savedState !== null ? savedState === 'true' : wmernh_checkAltNamesDefault;
      altNamesCheckbox.checked = previewAltNamesEnabled;
      altNamesCheckbox.onchange = onPreviewAltNamesChanged;
      altNamesCheckbox.disabled = !previewEnabled; // Disable if preview is not enabled
      const altNamesLabel = document.createElement('label');
      altNamesLabel.htmlFor = 'rnh-preview-alt-names-checkbox';
      altNamesLabel.className = 'wme-layer-label';
      altNamesLabel.textContent = 'Also preview alternative names';
      altNamesRow.appendChild(altNamesCheckbox);
      altNamesRow.appendChild(altNamesLabel);
      settingsCard.body.appendChild(altNamesRow);

      // Color picker row for highlight layer
      const colorPickerRow = document.createElement('div');
      colorPickerRow.className = 'rnh-color-picker-row';
      const colorPickerLabel = document.createElement('label');
      colorPickerLabel.htmlFor = 'rnh-color-picker';
      colorPickerLabel.className = 'rnh-color-picker-label';
      colorPickerLabel.textContent = 'Highlight Color';
      const colorPickerInput = document.createElement('input');
      colorPickerInput.type = 'color';
      colorPickerInput.id = 'rnh-color-picker';
      colorPickerInput.className = 'rnh-color-picker-input';
      colorPickerInput.value = highlightStyle.color;
      colorPickerInput.onchange = onHighlightColorChanged;
      const colorHexDisplay = document.createElement('span');
      colorHexDisplay.className = 'rnh-color-hex';
      colorHexDisplay.textContent = highlightStyle.color.toUpperCase();

      // Update hex display when color changes
      colorPickerInput.addEventListener('input', (e) => {
        colorHexDisplay.textContent = e.target.value.toUpperCase();
      });

      colorPickerRow.appendChild(colorPickerLabel);
      colorPickerRow.appendChild(colorPickerInput);
      colorPickerRow.appendChild(colorHexDisplay);
      settingsCard.body.appendChild(colorPickerRow);

      container.appendChild(settingsCard.card);

      // Card 2: Road Name Issues
      const issuesCard = createCollapsibleCard('Road Name Issues', 'wme-rnh-card-issues-collapsed', '0');
      cachedElements.issuesCount = issuesCard.countEl;

      // Scan counter
      const scanCounter = document.createElement('div');
      scanCounter.className = 'rnh-scan-counter';
      scanCounter.innerHTML = '<i class="fa fa-check-circle rnh-complete-icon"></i><span>Scanned: 0 segments</span>';
      issuesCard.body.appendChild(scanCounter);
      cachedElements.scanCounter = scanCounter;

      // Progress bar track + fill
      const progressTrack = document.createElement('div');
      progressTrack.className = 'rnh-progress-track';
      const progressBar = document.createElement('div');
      progressBar.className = 'rnh-progress-bar';
      progressTrack.appendChild(progressBar);
      issuesCard.body.appendChild(progressTrack);
      cachedElements.progressTrack = progressTrack;
      cachedElements.progressBar = progressBar;

      // Fix All button
      const fixAllButton = document.createElement('button');
      fixAllButton.type = 'button';
      fixAllButton.className = 'wme-btn wme-btn-primary rnh-fix-all-button';
      fixAllButton.textContent = 'Fix All Names';
      fixAllButton.disabled = true;
      fixAllButton.onclick = fixAllNames;
      issuesCard.body.appendChild(fixAllButton);
      cachedElements.fixAllButton = fixAllButton;

      // Results container
      const resultsContainer = document.createElement('div');
      resultsContainer.className = 'rnh-results';
      issuesCard.body.appendChild(resultsContainer);
      cachedElements.resultsContainer = resultsContainer;

      container.appendChild(issuesCard.card);
      tabPane.appendChild(container);

      // Register event handlers and store subscriptions for cleanup
      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-map-move-end',
          eventHandler: debouncedScan,
        }),
      );

      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-map-zoom-changed',
          eventHandler: debouncedScan,
        }),
      );

      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-after-edit',
          eventHandler: debouncedScan,
        }),
      );

      // Rescan after undo so results stay in sync with WME state
      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-after-undo',
          eventHandler: debouncedScan,
        }),
      );

      // Rescan when new map data finishes loading. Pan/zoom loads segments from the
      // server asynchronously, so 'wme-map-move-end' fires before the new area's data
      // is in the model — rescanning on 'wme-map-data-loaded' catches those segments.
      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-map-data-loaded',
          eventHandler: debouncedScan,
        }),
      );

      // Sync highlight layer with Roads layer visibility via WME SDK events
      const syncRoadsLayerVisibility = async ({ layerName } = {}) => {
        if (layerName && layerName !== 'roads') return;
        try {
          const isVisible =
            typeof sdk.LayerSwitcher?.getWMELayerVisibility === 'function'
              ? await sdk.LayerSwitcher.getWMELayerVisibility({ layerName: 'roads' })
              : await sdk.Map.isLayerVisible({ layerName: 'roads' });
          if (isVisible !== roadsLayerVisible) {
            console.log(`${scriptName}: Roads layer visibility changed - visible: ${isVisible}`);
            roadsLayerVisible = isVisible;
            if (!roadsLayerVisible) {
              await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
              console.log(`${scriptName}: Roads layer hidden, highlight layer cleared`);
            } else if (previewEnabled) {
              await highlightSegments();
              console.log(`${scriptName}: Roads layer visible, highlight restored`);
            }
          }
        } catch (error) {
          console.error(`${scriptName}: Error checking roads layer visibility:`, error);
        }
      };

      try {
        sdk.Events.trackLayerEvents({ layerName: 'roads' });
        eventSubscriptions.push(() => {
          try {
            sdk.Events.stopLayerEventsTracking({ layerName: 'roads' });
          } catch (err) {
            // Ignore if tracking was already stopped
          }
        });
      } catch (error) {
        console.warn(`${scriptName}: Could not track roads layer events:`, error);
      }

      eventSubscriptions.push(
        sdk.Events.on({
          eventName: 'wme-layer-visibility-changed',
          eventHandler: syncRoadsLayerVisibility,
        }),
      );
      await syncRoadsLayerVisibility();
      console.log(`${scriptName}: Roads layer visibility sync enabled`);

      // Initial scan
      debouncedScan();

      // Add cleanup on page unload
      window.addEventListener('beforeunload', cleanup);
    } catch (error) {
      console.error(`${scriptName}: Error initializing sidebar panel:`, error);
    }
  }

  /**
   * Cleanup function to unsubscribe from events and clear timers
   */
  function cleanup() {
    console.log(`${scriptName}: Cleaning up...`);

    // Clear any pending scan timeout
    if (scanTimeout) {
      clearTimeout(scanTimeout);
    }

    // Unsubscribe from all events and clean up intervals
    eventSubscriptions.forEach((subscription) => {
      try {
        if (typeof subscription === 'function') {
          subscription();
        } else if (subscription && typeof subscription.unsubscribe === 'function') {
          subscription.unsubscribe();
        }
      } catch (err) {
        console.warn(`${scriptName}: Error unsubscribing from event:`, err);
      }
    });
    eventSubscriptions = [];

    // Remove the alert badge (and stop its retry timer)
    if (alertBadgeTimer) {
      clearTimeout(alertBadgeTimer);
      alertBadgeTimer = null;
    }
    if (alertBadge && alertBadge.parentNode) {
      alertBadge.parentNode.removeChild(alertBadge);
    }
    alertBadge = null;
  }

  /**
   * Debounced scan function to prevent excessive scanning during map movements
   */
  function debouncedScan() {
    clearTimeout(scanTimeout);
    scanTimeout = setTimeout(() => {
      if (!isScanning) {
        scanRoadNames();
      }
    }, SCAN_DEBOUNCE_DELAY);
  }

  /* global turf */

  /**
   * Check if a segment's geometry intersects the current map viewport.
   * Uses Turf (bundled via @require; WME also bundles Turf natively).
   * Same approach as WME Locksmith: booleanIntersects vs bboxPolygon(extent).
   */
  function onScreen(geometry, extentPoly = null) {
    if (!geometry) return false;
    const poly = extentPoly || (currentMapExtent ? turf.bboxPolygon(currentMapExtent) : null);
    if (!poly) return false;
    try {
      return turf.booleanIntersects(geometry, poly);
    } catch (e) {
      console.warn(`${scriptName}: onScreen turf error:`, e);
      return false;
    }
  }

  /**
   * Get current user's username
   * Uses WME SDK State.getUserInfo() which replaces legacy W.loginManager
   */
  async function getCurrentUsername() {
    try {
      // SDK method: wmeSDK.State.getUserInfo() returns { rank, userName, id, ... }
      if (sdk?.State?.getUserInfo) {
        const userInfo = await sdk.State.getUserInfo();
        return userInfo?.userName || null;
      }
    } catch (err) {
      console.warn(`${scriptName}: Error getting current username:`, err);
    }
    return null;
  }

  /**
   * Scan all on-screen road segments for naming issues
   */
  async function scanRoadNames() {
    if (isScanning) {
      console.log(`${scriptName}: Scan already in progress, skipping...`);
      return;
    }

    isScanning = true;
    try {
      // Get current map extent
      currentMapExtent = await sdk.Map.getMapExtent();

      if (!currentMapExtent) {
        throw new Error('Unable to get map extent');
      }

      // Show progress
      updateProgress(true, 1);

      scannedSegments = [];
      const segments = await sdk.DataModel.Segments.getAll();
      const extentPoly = turf.bboxPolygon(currentMapExtent);
      const onScreenSegments = segments.filter((segment) => onScreen(segment.geometry, extentPoly));

      console.log(`${scriptName}: Scanning ${onScreenSegments.length} on-screen segments...`);

      const currentUser = await getCurrentUsername();
      const isExceptionUser = currentUser === 'kid4rm90s';

      let processedCount = 0;
      let editableCount = 0;
      const totalCount = onScreenSegments.length;

      for (const segment of onScreenSegments) {
        processedCount++;

        // Check if segment is editable
        if (
          !isExceptionUser &&
          !(await sdk.DataModel.Segments.hasPermissions({
            permission: 'EDIT_PROPERTIES',
            segmentId: segment.id,
          }))
        ) {
          continue;
        }

        editableCount++;
        const issues = [];

        // Get street names from Streets data model using street IDs
        let primaryStreetName = '';
        const altStreetNames = [];

        if (segment.primaryStreetId) {
          try {
            const primaryStreet = await sdk.DataModel.Streets.getById({ streetId: segment.primaryStreetId });
            if (primaryStreet?.name) {
              primaryStreetName = primaryStreet.name;

              const analysis = analyzeStreetName(primaryStreet.name);
              if (analysis.needsFix) {
                issues.push({
                  type: 'primary',
                  current: primaryStreet.name,
                  suggested: analysis.suggested,
                  reason: analysis.reason,
                });
              }
            }
          } catch (err) {
            console.warn(`${scriptName}: Error getting primary street ${segment.primaryStreetId}:`, err);
          }
        }

        // Check alternate street names
        if (segment.alternateStreetIds && segment.alternateStreetIds.length > 0) {
          for (let index = 0; index < segment.alternateStreetIds.length; index++) {
            const streetId = segment.alternateStreetIds[index];
            try {
              const altStreet = await sdk.DataModel.Streets.getById({ streetId });
              if (altStreet?.name) {
                altStreetNames.push(altStreet.name);

                const analysis = analyzeStreetName(altStreet.name);
                if (analysis.needsFix) {
                  issues.push({
                    type: 'alt',
                    index: index,
                    current: altStreet.name,
                    suggested: analysis.suggested,
                    reason: analysis.reason,
                  });
                }
              }
            } catch (err) {
              console.warn(`${scriptName}: Error getting alt street ${streetId}:`, err);
            }
          }
        }

        if (issues.length > 0) {
          scannedSegments.push({
            id: segment.id,
            roadType: segment.roadType,
            primaryStreetId: segment.primaryStreetId,
            alternateStreetIds: segment.alternateStreetIds || [],
            primaryStreetName: primaryStreetName,
            altStreetNames: altStreetNames,
            issues: issues,
          });
        }

        // Update progress periodically
        if (processedCount % PROGRESS_UPDATE_THROTTLE === 0 || processedCount === totalCount) {
          updateProgress(true, (processedCount / totalCount) * 100);
          updateScanCounter(processedCount);
        }
      }

      console.log(`${scriptName}: Scan complete. Total: ${totalCount}, Editable: ${editableCount}, Issues found: ${scannedSegments.length}`);

      // Update UI
      updateProgress(false);
      updateScanCounter(totalCount);
      await displayResults();
      updateAlertBadge();

      // Highlight segments if preview is enabled
      if (previewEnabled) {
        await highlightSegments();
      }
    } catch (error) {
      console.error(`${scriptName}: Error scanning road names:`, error);
      updateProgress(false);
      updateAlertBadge();

      // Show error message to user
      if (cachedElements.resultsContainer) {
        cachedElements.resultsContainer.innerHTML = `<div class="rnh-results-error">⚠️ Error scanning segments. Please try again.</div>`;
      }
    } finally {
      isScanning = false;
    }
  }

  /**
   * Analyze a street name and determine if it needs fixing
   * @param {string} streetName - The street name to analyze
   * @returns {Object} Analysis result with needsFix, suggested, and reason properties
   */
  function analyzeStreetName(streetName) {
    if (!streetName) return { needsFix: false };

    const currentWords = streetName.split(/\s+/);
    let proposedWords = [...currentWords];
    let changed = false;
    let reasons = [];

    // Check for NH-[A-Z0-9] pattern (e.g., "NH-ABC", "NH-125A" should have capital letters)
    const nhLetterPattern = /^(NH)-([a-z0-9]+)(?:\s|$)/i;
    const nhLetterMatch = streetName.match(nhLetterPattern);
    if (nhLetterMatch) {
      // Extract the alphanumeric part and ensure letters are capitalized
      const nhCode = nhLetterMatch[1].toUpperCase(); // NH
      const alphaPart = nhLetterMatch[2].replace(/[a-z]/g, (c) => c.toUpperCase()); // ABC, 125A, etc.
      const rest = streetName.substring(nhLetterMatch[0].length).trim();
      const suggested = rest ? `${nhCode}-${alphaPart} ${rest}` : `${nhCode}-${alphaPart}`;
      
      if (streetName !== suggested) {
        return {
          needsFix: true,
          suggested: suggested,
          reason: `Highway format: Ensure capital letters in NH-[code]`,
        };
      }
      return { needsFix: false };
    }

    // Check for highway patterns first (e.g., "NH41 - रा४१" should become "NH41 - रारा०१")
    const hwyPattern = /^(NH\d{2})\s*-\s*(.+)$/i;
    const hwyMatch = streetName.match(hwyPattern);
    if (hwyMatch) {
      const hwyCode = hwyMatch[1];
      const hwyPart = hwyMatch[2].trim();

      // Preserve highway names ending with approved abbreviations or "Hwy" or "Ring Rd"
      // This includes: "NH41 - Prithvi Hwy", "NH39 - KTM Ring Rd", "NH77 - Bharatpur Ring Rd"
    /*  const approvedSuffixPattern = new RegExp(`\\s+(${Object.keys(wmernh_approvedAbbr).join('|')}|Hwy|Ring\\s+Rd)$`, 'i');
      if (hwyPart.match(approvedSuffixPattern)) {
        return { needsFix: false };
      } */ //Temorarily disabling this check to allow for more flexible suggestions

      // Check if the highway part needs fixing (e.g., "Ringroad" -> "Ring Rd")
      const hwyWords = hwyPart.split(/\s+/);
      let hwyProposedWords = [...hwyWords];
      let hwyChanged = false;

      for (let i = 0; i < hwyWords.length; i++) {
        const word = hwyWords[i];
        const wordLower = word.toLowerCase();

        // Check for "Ringroad" -> "Ring Rd"
   /*     if (wordLower === 'ringroad') {
          hwyProposedWords[i] = 'Ring';
          hwyProposedWords.push('Rd');
          hwyChanged = true;
          break;
        } */ // temporarily disabling this check to allow for more flexible suggestions

        // Check general suggestions
        const generalSuggestionKeyCi = Object.keys(wmernh_generalWordSuggestions).find((k) => k.toLowerCase() === wordLower);
        if (generalSuggestionKeyCi) {
          const suggestedGeneralAbbr = wmernh_generalWordSuggestions[generalSuggestionKeyCi];
          if (suggestedGeneralAbbr.toLowerCase() !== wordLower) {
            hwyProposedWords[i] = suggestedGeneralAbbr;
            hwyChanged = true;
          }
        }

        // Check suffix suggestions (literal + regex)
        let devanagariSuggestion = wmernh_suggestedAbbr[word];
        if (!devanagariSuggestion) {
          for (const entry of wmernh_suggestedAbbrRegex) {
            try {
              const proposed = word.replace(entry.regex, entry.replacement);
              if (proposed !== word) { devanagariSuggestion = proposed; break; }
            } catch (e) { /* skip invalid regex */ }
          }
        }
        if (devanagariSuggestion && devanagariSuggestion !== word) {
          hwyProposedWords[i] = devanagariSuggestion;
          hwyChanged = true;
        }
      }

      if (hwyChanged) {
        const newHwyPart = wmernh_titleCase(hwyProposedWords.join(' '));
        const newSuggestion = `${hwyCode.toUpperCase()} - ${newHwyPart}`;
        if (streetName !== newSuggestion) {
          return {
            needsFix: true,
            suggested: newSuggestion,
            reason: `Highway format: ${hwyPart} → ${newHwyPart}`,
          };
        }
      }

      // Check if exact highway mapping exists
      // Only apply if the highway part is NOT already an English name (i.e., contains no Latin letters)
      const hwyKey = `${hwyCode.toUpperCase()}-`;
      const suggestedHwy = wmernh_suggestedHwyAbbr[hwyKey];

      if (suggestedHwy && streetName !== suggestedHwy && !/[A-Za-z]/.test(hwyPart)) {
        return {
          needsFix: true,
          suggested: suggestedHwy,
          reason: `Highway format: ${streetName} → ${suggestedHwy}`,
        };
      }
    }

    // Check for standalone Devanagari abbreviations in any position (literal + regex)
    for (let i = 0; i < currentWords.length; i++) {
      const word = currentWords[i];
      let devanagariSuggestion = wmernh_suggestedAbbr[word];
      if (!devanagariSuggestion) {
        for (const entry of wmernh_suggestedAbbrRegex) {
          try {
            const proposed = word.replace(entry.regex, entry.replacement);
            if (proposed !== word) { devanagariSuggestion = proposed; break; }
          } catch (e) { /* skip invalid regex */ }
        }
      }
      if (devanagariSuggestion && devanagariSuggestion !== word) {
        proposedWords[i] = devanagariSuggestion;
        changed = true;
        reasons.push(`${word} → ${devanagariSuggestion}`);
      }
    }

    // Process pre-suffix words
    if (currentWords.length > 1) {
      for (let i = 0; i < currentWords.length - 1; i++) {
        const word = currentWords[i];
        const wordLower = word.toLowerCase();

        // Skip if already processed as Devanagari
        if (proposedWords[i] !== currentWords[i]) continue;

        const generalSuggestionKeyCi = Object.keys(wmernh_generalWordSuggestions).find((k) => k.toLowerCase() === wordLower);
        if (generalSuggestionKeyCi) {
          const suggestedGeneralAbbr = wmernh_generalWordSuggestions[generalSuggestionKeyCi];
          if (suggestedGeneralAbbr.toLowerCase() !== wordLower) {
            proposedWords[i] = suggestedGeneralAbbr;
            changed = true;
            reasons.push(`${word} → ${suggestedGeneralAbbr}`);
          }
        }
      }
    }

    // Process suffix (last word) - only if not already processed
    if (currentWords.length > 0 && proposedWords[proposedWords.length - 1] === currentWords[currentWords.length - 1]) {
      const potentialSuffix = currentWords[currentWords.length - 1];
      const suffixAnalysis = wmernh_analyzeSuffix(potentialSuffix, true); // exactOnly = true for suffix to avoid over-suggesting

      if (suffixAnalysis.status === 'check' && suffixAnalysis.proposed.toLowerCase() !== potentialSuffix.toLowerCase()) {
        proposedWords[currentWords.length - 1] = suffixAnalysis.proposed;
        changed = true;
        reasons.push(suffixAnalysis.message || `${potentialSuffix} → ${suffixAnalysis.proposed}`);
      }
    }

    const finalProposed = wmernh_titleCase(proposedWords.join(' '));
    const capitalizationChanged = streetName !== finalProposed;

    if (changed || capitalizationChanged) {
      return {
        needsFix: true,
        suggested: finalProposed,
        reason: reasons.length > 0 ? reasons.join(', ') : 'Capitalization',
      };
    }

    return { needsFix: false };
  }

  function updateProgress(show, percent = 1) {
    const progressTrack = cachedElements.progressTrack;
    const progressBar = cachedElements.progressBar;
    const scanCounter = cachedElements.scanCounter;

    if (!progressBar || !scanCounter) return;

    const spinner = scanCounter.querySelector('i');

    if (show) {
      if (progressTrack) progressTrack.style.display = 'block';
      progressBar.style.width = Math.max(percent, 1) + '%';
      if (spinner) {
        spinner.className = 'fa fa-spinner rnh-spinner';
      }
    } else {
      if (progressTrack) progressTrack.style.display = 'none';
      if (spinner) {
        spinner.className = 'fa fa-check-circle rnh-complete-icon';
      }
    }
  }

  function updateScanCounter(count) {
    const scanCounter = cachedElements.scanCounter;
    if (!scanCounter) return;

    const span = scanCounter.querySelector('span');
    if (span) {
      span.textContent = `Scanned: ${count} segments`;
    }
  }

  /**
   * Display scan results in the sidebar
   */
  async function displayResults() {
    const resultsContainer = cachedElements.resultsContainer;
    const fixAllButton = cachedElements.fixAllButton;

    if (!resultsContainer) return;

    resultsContainer.innerHTML = '';

    if (scannedSegments.length === 0) {
      resultsContainer.innerHTML = '<div class="rnh-no-issues">✓ No issues found!</div>';
      if (fixAllButton) fixAllButton.disabled = true;
      if (cachedElements.issuesCount) cachedElements.issuesCount.textContent = '0';
      return;
    }

    if (fixAllButton) fixAllButton.disabled = false;
    if (cachedElements.issuesCount) cachedElements.issuesCount.textContent = `${scannedSegments.length}`;

    if (!cachedRoadTypesMap) {
      const roadTypes = await sdk.DataModel.Segments.getRoadTypes();
      cachedRoadTypesMap = new Map(roadTypes.map((rt) => [rt.id, rt.localizedName]));
    }

    // Add header showing what issues are being displayed
    const headerDiv = document.createElement('div');
    headerDiv.className = 'rnh-results-banner';
    if (previewAltNamesEnabled) {
      headerDiv.textContent = 'Showing: Primary names + Alternative names';
    } else {
      headerDiv.textContent = 'Showing: Primary names only';
    }
    resultsContainer.appendChild(headerDiv);

    // Limit displayed segments for performance
    const displaySegments = scannedSegments.slice(0, MAX_SEGMENTS_TO_DISPLAY);
    const hiddenCount = scannedSegments.length - displaySegments.length;

    if (hiddenCount > 0) {
      const warningDiv = document.createElement('div');
      warningDiv.className = 'rnh-results-warning';
      warningDiv.textContent = `⚠️ Showing ${displaySegments.length} of ${scannedSegments.length} segments (limited for performance). Fix these first, then rescan.`;
      resultsContainer.appendChild(warningDiv);
    }

    let totalDisplayedIssues = 0;

    displaySegments.forEach((segment) => {
      // Filter issues based on preview alternative names setting
      const issuesToDisplay = previewAltNamesEnabled 
        ? segment.issues 
        : segment.issues.filter((issue) => issue.type === 'primary');

      // Skip segment if no issues to display after filtering
      if (issuesToDisplay.length === 0) {
        return;
      }

      totalDisplayedIssues += issuesToDisplay.length;

      const item = document.createElement('div');
      item.className = 'rnh-segment-item';

      // Add hover event listeners for highlighting
      item.onmouseenter = () => highlightSegmentOnHover(segment.id);
      item.onmouseleave = () => clearHoverHighlight();

      // Header with segment ID and road type
      const header = document.createElement('div');
      header.className = 'rnh-segment-header';

      const segmentId = document.createElement('span');
      segmentId.className = 'rnh-segment-id';
      segmentId.textContent = `Segment #${segment.id}`;
      segmentId.title = 'Click to select segment';
      segmentId.onclick = () => selectSegment(segment.id);

      const roadType = document.createElement('span');
      roadType.className = 'rnh-road-type';
      roadType.textContent = cachedRoadTypesMap.get(segment.roadType) || 'Unknown';

      header.appendChild(segmentId);
      header.appendChild(roadType);
      item.appendChild(header);

      // Display filtered issues
      issuesToDisplay.forEach((issue) => {
        const nameRow = document.createElement('div');
        nameRow.className = 'rnh-name-row';

        const label = document.createElement('span');
        label.className = 'rnh-name-label';
        label.textContent = issue.type === 'primary' ? 'Name:' : `Alt ${issue.index + 1}:`;

        const current = document.createElement('span');
        current.className = 'rnh-current-name';
        current.textContent = issue.current;

        const arrow = document.createElement('span');
        arrow.className = 'rnh-name-arrow';
        arrow.textContent = ' → ';

        const suggested = document.createElement('span');
        suggested.className = 'rnh-suggested-name';
        suggested.textContent = issue.suggested;

        nameRow.appendChild(label);
        nameRow.appendChild(current);
        nameRow.appendChild(arrow);
        nameRow.appendChild(suggested);

        item.appendChild(nameRow);
      });

      const actionsRow = document.createElement('div');
      actionsRow.className = 'rnh-segment-actions';

      // Fix button
      const fixButton = document.createElement('button');
      fixButton.type = 'button';
      fixButton.className = 'rnh-fix-button';
      fixButton.textContent = 'Fix';
      fixButton.onclick = () => {
        // Determine which issue types to fix based on preview settings
        const issueTypeFilter = previewAltNamesEnabled ? ['primary', 'alt'] : ['primary'];
        fixSegmentNames(segment, issueTypeFilter);
      };
      actionsRow.appendChild(fixButton);

      // Select button
      const selectButton = document.createElement('button');
      selectButton.type = 'button';
      selectButton.className = 'rnh-select-button';
      selectButton.textContent = 'Select';
      selectButton.onclick = () => {
        selectSegment(segment.id);
      };
      actionsRow.appendChild(selectButton);

      item.appendChild(actionsRow);
      resultsContainer.appendChild(item);
    });

    // Show message if no issues to display after filtering
    if (totalDisplayedIssues === 0) {
      resultsContainer.innerHTML = '<div class="rnh-no-issues">✓ No issues found in current view!</div>';
    }
  }

  async function selectSegment(segmentId) {
    try {
      const segment = await sdk.DataModel.Segments.getById({ segmentId: segmentId });
      if (!segment) {
        console.warn(`${scriptName}: Segment ${segmentId} not found`);
        WazeToastr.Alerts.info(scriptName, `Segment ${segmentId} not found. It may have been deleted.`);
        return;
      }

      // First, select the segment in WME
      await sdk.Editing.setSelection({ selection: { ids: [segmentId], objectType: 'segment' } });

      // Then try to center the map on it
      if (!segment.geometry || !segment.geometry.coordinates) {
        console.warn(`${scriptName}: Segment ${segmentId} has no geometry, but selected in editor`);
        return;
      }

      if (typeof sdk.Map?.centerMapOnGeometry === 'function') {
        await sdk.Map.centerMapOnGeometry({ geometry: segment.geometry });
      } else if (segment.geometry.type === 'LineString' && segment.geometry.coordinates.length > 0) {
        const coords = segment.geometry.coordinates;
        const centerPoint = coords[Math.floor(coords.length / 2)];
        const lon = Number(centerPoint?.[0]);
        const lat = Number(centerPoint?.[1]);
        if (!isNaN(lon) && !isNaN(lat)) {
          await sdk.Map.setMapCenter({ lonLat: { lon, lat } });
        }
      }

      // Zoom to a good level to see the segment
      const currentZoom = await sdk.Map.getZoomLevel();
      if (currentZoom < 4) {
        await sdk.Map.setZoomLevel({ zoomLevel: 4 });
      }
    } catch (error) {
      console.error(`${scriptName}: Error selecting segment ${segmentId}:`, error);
      // Don't show alert here since the segment is likely still selected in the editor
    }
  }

  /**
   * Fix naming issues for a single segment
   * @param {Object} segment - Segment object with issues to fix
   * @param {Array} issueTypeFilter - Optional array of issue types to fix (e.g., ['primary', 'alt']. If omitted, fixes all.
   */
  async function fixSegmentNames(segment, issueTypeFilter = null) {
    try {
      if (typeof sdk.Editing?.isEditingAllowed === 'function' && !(await sdk.Editing.isEditingAllowed())) {
        WazeToastr.Alerts.warning(scriptName, 'Editing is currently not allowed in WME.');
        return;
      }

      // Get the current city from the segment's existing streets (preserve city)
      const getCityForStreet = async (streetId) => {
        if (!streetId) return null;
        const street = await sdk.DataModel.Streets.getById({ streetId });
        return street && street.cityId ? street.cityId : null;
      };

      let newPrimaryStreetId = null;
      const altStreetUpdates = {}; // Only store streets that need updating
      let hasChanges = false;

      // Filter issues based on issueTypeFilter if provided
      const issuesToProcess = issueTypeFilter 
        ? segment.issues.filter((issue) => issueTypeFilter.includes(issue.type))
        : segment.issues;

      // Process each issue
      for (const issue of issuesToProcess) {
        if (issue.type === 'primary') {
          // Get the city from current primary street to preserve it
          const cityId = await getCityForStreet(segment.primaryStreetId);
          if (!cityId) {
            console.warn(`${scriptName}: Cannot determine city for primary street, skipping`);
            continue;
          }

          // Get or create street with suggested name in the same city
          let street = await sdk.DataModel.Streets.getStreet({
            cityId: cityId,
            streetName: issue.suggested,
          });

          if (!street) {
            street = await sdk.DataModel.Streets.addStreet({
              streetName: issue.suggested,
              cityId: cityId,
            });
          }

          newPrimaryStreetId = street.id;
          hasChanges = true;
          console.log(`${scriptName}: Primary street "${issue.current}" → "${issue.suggested}" (ID: ${street.id})`);
        } else if (issue.type === 'alt') {
          // Get the city from current alt street to preserve it
          const currentAltStreetId = segment.alternateStreetIds[issue.index];
          const cityId = await getCityForStreet(currentAltStreetId);
          if (!cityId) {
            console.warn(`${scriptName}: Cannot determine city for alt street ${issue.index}, skipping`);
            continue;
          }

          // Get or create alt street with suggested name in the same city
          let altStreet = await sdk.DataModel.Streets.getStreet({
            cityId: cityId,
            streetName: issue.suggested,
          });

          if (!altStreet) {
            altStreet = await sdk.DataModel.Streets.addStreet({
              streetName: issue.suggested,
              cityId: cityId,
            });
          }

          altStreetUpdates[issue.index] = altStreet.id;
          hasChanges = true;
          console.log(`${scriptName}: Alt street ${issue.index} "${issue.current}" → "${issue.suggested}" (ID: ${altStreet.id})`);
        }
      }

      // Only update if there are changes
      if (hasChanges) {
        // Build addressData parameters - only include what actually changed
        const addressData = {};

        // Only include primaryStreetId if it changed
        if (newPrimaryStreetId) {
          addressData.primaryStreetId = newPrimaryStreetId;
        }

        // Only include alternateStreetIds if at least one alt street changed
        if (Object.keys(altStreetUpdates).length > 0) {
          const newAlternateStreetIds = [...(segment.alternateStreetIds || [])];
          Object.keys(altStreetUpdates).forEach((index) => {
            newAlternateStreetIds[parseInt(index)] = altStreetUpdates[index];
          });
          addressData.alternateStreetIds = newAlternateStreetIds;
        }

        const updateParams = {
          segmentId: segment.id,
          addressData,
        };
        console.log(`${scriptName}: Updating segment ${segment.id}:`, updateParams);
        await sdk.DataModel.Segments.updateAddress(updateParams);
        console.log(`${scriptName}: Successfully updated segment ${segment.id}`);
      } else {
        console.warn(`${scriptName}: No changes to apply for segment ${segment.id}`);
      }

      // Clear highlight and rescan after update
      if (previewEnabled) {
        await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
      }
      setTimeout(() => debouncedScan(), RESCAN_DELAY_AFTER_FIX);
    } catch (error) {
      console.error(`${scriptName}: Error fixing segment ${segment.id}:`, error);
      WazeToastr.Alerts.error(scriptName, `Failed to update segment ${segment.id}. Check console for details.`);
    }
  }

  /**
   * Fix naming issues for all scanned segments
   */
  async function fixAllNames() {
    const fixAllButton = cachedElements.fixAllButton;

    try {
      if (typeof sdk.Editing?.isEditingAllowed === 'function' && !(await sdk.Editing.isEditingAllowed())) {
        WazeToastr.Alerts.warning(scriptName, 'Editing is currently not allowed in WME.');
        return;
      }
      // Determine which issue types to fix based on preview settings
      let issueTypeFilter = ['primary']; // Always fix primary by default
      let fixMessage = '';

      if (previewAltNamesEnabled) {
        issueTypeFilter = ['primary', 'alt']; // Fix both primary and alternative names
        fixMessage = 'Fixing primary and alternative names...';
      } else {
        fixMessage = 'Fixing primary names only...';
      }

      console.log(`${scriptName}: ${fixMessage}`);

      // Filter segments that have issues matching the current preview settings
      const segmentsToFix = scannedSegments.filter((segment) => {
        const hasMatchingIssues = segment.issues.some((issue) => issueTypeFilter.includes(issue.type));
        return hasMatchingIssues;
      });

      if (segmentsToFix.length === 0) {
        console.warn(`${scriptName}: No segments to fix with current settings`);
        WazeToastr.Alerts.info(scriptName, `No ${issueTypeFilter.length === 1 ? 'primary name issues' : 'issues'} to fix.`);
        return;
      }

      updateProgress(true, 1);
      if (fixAllButton) {
        fixAllButton.disabled = true;
        fixAllButton.textContent = 'Fixing...';
      }

      let processed = 0;
      let failed = 0;
      const total = segmentsToFix.length;

      for (const segment of segmentsToFix) {
        try {
          // Pass the issue type filter to fixSegmentNames
          await fixSegmentNames(segment, issueTypeFilter);
          processed++;
        } catch (err) {
          failed++;
          console.error(`${scriptName}: Failed to fix segment ${segment.id}:`, err);
        }
        updateProgress(true, (processed / total) * 100);
      }

      updateProgress(false);

      if (failed > 0) {
        console.warn(`${scriptName}: Fixed ${processed} segments, ${failed} failed`);
      } else {
        console.log(`${scriptName}: Successfully fixed all ${processed} segments`);
      }

      // Rescan to update results
      setTimeout(() => {
        debouncedScan();
      }, RESCAN_DELAY_AFTER_FIX);
    } catch (error) {
      console.error(`${scriptName}: Error fixing all names:`, error);
      updateProgress(false);
    } finally {
      if (fixAllButton) {
        fixAllButton.textContent = 'Fix All Names';
      }
    }
  }

  /**
   * Initialize the highlight layer for previewing segments
   */
  async function initLayer() {
    try {
      await sdk.Map.addLayer({
        layerName: LAYER_NAME,
        styleContext: {
          getStrokeColor: () => highlightStyle.color,
        },
        styleRules: [
          {
            style: {
              strokeColor: '${getStrokeColor}',
              strokeDashstyle: 'solid',
              strokeWidth: 35,
            },
          },
        ],
      });

      const zIndex = (await sdk.Map.getLayerZIndex({ layerName: 'roads' })) - 3;
      await sdk.Map.setLayerZIndex({ layerName: LAYER_NAME, zIndex });
      await sdk.Map.setLayerOpacity({ layerName: LAYER_NAME, opacity: 0.6 });

      // HACK to prevent layer z-index from drifting above roads layer
      const checkLayerZIndex = async () => {
        try {
          const currentZIndex = await sdk.Map.getLayerZIndex({ layerName: LAYER_NAME });
          if (currentZIndex !== zIndex) {
            await sdk.Map.setLayerZIndex({ layerName: LAYER_NAME, zIndex });
          }
        } catch (err) {
          // Ignore transient errors during layer updates/unload
        }
      };
      const zIndexInterval = setInterval(() => {
        checkLayerZIndex();
      }, 100);
      eventSubscriptions.push(() => clearInterval(zIndexInterval));
      // END HACK

      console.log(`${scriptName}: Highlight layer initialized with color ${highlightStyle.color}`);
    } catch (error) {
      console.error(`${scriptName}: Error initializing layer:`, error);
    }
  }

  /**
   * Highlight a single segment on hover
   * @param {number} segmentId - Segment ID to highlight
   */
  async function highlightSegmentOnHover(segmentId) {
    try {
      if (!roadsLayerVisible) return;

      const segment = await sdk.DataModel.Segments.getById({ segmentId });
      if (!segment || !segment.geometry) return;

      const features = [
        {
          type: 'Feature',
          id: segment.id,
          geometry: segment.geometry,
        },
      ];

      await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
      await sdk.Map.addFeaturesToLayer({ layerName: LAYER_NAME, features });
    } catch (error) {
      console.error(`${scriptName}: Error highlighting segment on hover:`, error);
    }
  }

  /**
   * Clear hover highlight and restore preview highlights if enabled
   */
  async function clearHoverHighlight() {
    if (previewEnabled && roadsLayerVisible) {
      // Restore all highlights if preview is enabled and roads are visible
      await highlightSegments();
    } else {
      // Clear all highlights
      await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
    }
  }

  /**
   * Highlight segments with issues on the map
   */
  async function highlightSegments() {
    try {
      if (!previewEnabled || !roadsLayerVisible) {
        await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
        return;
      }

      // Filter segments to highlight based on preview settings
      const segmentsToHighlight = scannedSegments.filter((segment) => {
        // Check if segment has primary name issues
        const hasPrimaryIssue = segment.issues.some((issue) => issue.type === 'primary');
        // Check if segment has alternative name issues
        const hasAltIssue = segment.issues.some((issue) => issue.type === 'alt');

        // Highlight if:
        // - Preview is enabled AND has primary issue
        // - OR Preview is enabled AND preview alt names is enabled AND has alt issue
        if (previewEnabled && hasPrimaryIssue) {
          return true;
        }
        if (previewEnabled && previewAltNamesEnabled && hasAltIssue) {
          return true;
        }
        return false;
      });

      const resolvedSegments = await Promise.all(
        segmentsToHighlight.map((segment) => sdk.DataModel.Segments.getById({ segmentId: segment.id })),
      );
      const features = resolvedSegments
        .filter((seg) => seg && seg.geometry)
        .map((seg) => ({
          type: 'Feature',
          id: seg.id,
          geometry: seg.geometry,
        }));

      await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
      if (features.length > 0) {
        await sdk.Map.addFeaturesToLayer({ layerName: LAYER_NAME, features });
      }

      console.log(`${scriptName}: Highlighted ${features.length} segments (preview=${previewEnabled}, altNames=${previewAltNamesEnabled})`);
    } catch (error) {
      console.error(`${scriptName}: Error highlighting segments:`, error);
    }
  }

  /**
   * Handle preview checkbox change
   */
  async function onPreviewChanged(event) {
    previewEnabled = event.target.checked;
    localStorage.setItem('wme-rnh-preview-enabled', previewEnabled);
    console.log(`${scriptName}: Preview ${previewEnabled ? 'enabled' : 'disabled'}`);

    // Enable/disable the alt names checkbox based on preview state
    const altNamesCheckbox = document.getElementById('rnh-preview-alt-names-checkbox');
    if (altNamesCheckbox) {
      altNamesCheckbox.disabled = !previewEnabled;
      // If preview is disabled, also disable alt names highlighting
      if (!previewEnabled) {
        previewAltNamesEnabled = false;
        altNamesCheckbox.checked = false;
        localStorage.setItem('wme-rnh-preview-alt-names-enabled', false);
      }
    }

    if (previewEnabled && roadsLayerVisible) {
      await highlightSegments();
    } else {
      await sdk.Map.removeAllFeaturesFromLayer({ layerName: LAYER_NAME });
    }
  }

  /**
   * Handle preview alternative names checkbox change
   */
  async function onPreviewAltNamesChanged(event) {
    previewAltNamesEnabled = event.target.checked;
    const localStorageKey = `wme-rnh-preview-alt-names-enabled-${detectedCountryCode}`;
    localStorage.setItem(localStorageKey, previewAltNamesEnabled);
    console.log(`${scriptName}: Preview alternative names ${previewAltNamesEnabled ? 'enabled' : 'disabled'} for country "${detectedCountryCode}"`);

    // Refresh highlights and results when this setting changes
    if (previewEnabled) {
      await highlightSegments();
      await displayResults(); // Update results display to show/hide alt name issues
    }
  }

  /**
 * Handle highlight color change
 */
  async function onHighlightColorChanged(event) {
    const newColor = event.target.value;
    highlightStyle.color = newColor;
    localStorage.setItem(HIGHLIGHT_COLOR_KEY, newColor);

    //Redraw the layer with the new color
    try {
      await sdk.Map.redrawLayer({ layerName: LAYER_NAME });
      console.log(`${scriptName}: Highlight layer redrawn with new color ${newColor}`);
    } catch (error) {
      console.warn(`${scriptName}: Error redrawing highlight layer with new color`, error);
    }
  }

  /**
   * Set up listener to detect country changes and reload data.
   * Watches for 'wme-map-move-end' events; if the top country changes, reloads spreadsheet data.
   */
  function setupCountryChangeListener() {
    let previousCountryCode = activeCountryCode;
    eventSubscriptions.push(
      sdk.Events.on({
        eventName: 'wme-map-move-end',
        eventHandler: async () => {
          try {
            await detectCountryFromSDK();  // Updates activeCountryCode, variables, sidebar & toast
            if (activeCountryCode !== previousCountryCode) {
              console.log(`[WMERNH] Country changed from "${previousCountryCode}" to "${activeCountryCode}", reloading data...`);
              previousCountryCode = activeCountryCode;
              await loadCountryData();
            }
          } catch (e) {
            console.warn('[WMERNH] Error checking for country change:', e);
          }
        }
      }),
    );
  }

  async function wmernh_bootstrap() {
    const wmeSdk = getWmeSdk({ scriptId: `${SCRIPT_ID}`, scriptName: `${scriptName}`, mode: 'async' });
    sdk = wmeSdk;
    const onWmeReady = async () => {
      await initLayer();
      scriptupdatemonitor();
      await loadCountryData();
      wmernh_init();
      setupCountryChangeListener();
    };
    if (await sdk.State.isReady()) {
      await onWmeReady();
    } else {
      await sdk.Events.once({ eventName: 'wme-ready' });
      await onWmeReady();
    }
  }

  function waitForWME() {
    const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    if (!win.SDK_INITIALIZED) {
      setTimeout(waitForWME, 500);
      return;
    }
    win.SDK_INITIALIZED.then(wmernh_bootstrap);
    console.log(`${scriptName}, Version: ${scriptVersion} - Initialized successfully with WME SDK`);
  }
  waitForWME();

  function scriptupdatemonitor() {
    if (WazeToastr?.Ready) {
      // Create and start the ScriptUpdateMonitor
      // For GitHub raw URLs, we need to specify metaUrl explicitly (same as downloadUrl for GitHub)
      const updateMonitor = new WazeToastr.Alerts.ScriptUpdateMonitor(
        scriptName,
        scriptVersion,
        downloadUrl,
        GM_xmlhttpRequest,
        downloadUrl, // metaUrl - for GitHub, use the same URL as it contains the @version tag
        /@version\s+(.+)/i, // metaRegExp - extracts version from @version tag
      );
      updateMonitor.start(2, true); // Check every 2 hours, check immediately

      // Show the update dialog for the current version
      WazeToastr.Interface.ShowScriptUpdate(scriptName, scriptVersion, updateMessage, downloadUrl, forumURL);
    } else {
      setTimeout(scriptupdatemonitor, 250);
    }
  }
  /*
Changelog:
Version 2026.12.14.01:
<strong>New Features & Fixes:</strong><br>
- Redesigned sidebar UI following WME light/dark theme tokens with crimson gradient header, Rescan/What's New actions, and collapsible cyan-accented cards.<br>
- Made inline street-name monitor and translate button theme-aware for WME dark mode.<br>
- Migrated WME SDK initialization to async mode (mode: 'async') and awaited all SDK data/map/editing calls.<br>
- Replaced 200ms DOM polling for Roads layer visibility with SDK trackLayerEvents, wme-layer-visibility-changed, and LayerSwitcher.getWMELayerVisibility.<br>
- Guarded startup with sdk.State.isReady() and mutations with sdk.Editing.isEditingAllowed().<br>
- Fixed event/timer unsubscription in cleanup(), unique feature IDs in highlight layer, road type caching, and undeclared btnLabel.<br>
- Simplified segment centering using sdk.Map.centerMapOnGeometry().<br>
Version 2026.10.06.02:
<strong>New Features & Fixes:</strong><br>
- Added a floating ⚠️ alert badge below the Settings item that appears when road name issues are found (with a count) and hides when the view is clean; clicking it opens the RNH tab. <br>
- Fixed segments being missed after panning/zooming: the scan now re-runs once WME finishes loading the new area's data, so all on-screen segments are checked. <br>
- Improved on-screen segment detection with Turf so long roads that cross the viewport at low zoom levels are no longer skipped. <br>
- preserve-case lookup now tries an exact-case match first (so a→a, A→A, e→e, E→E), with the old case-insensitive behavior as fallback for single-casing entries like de <br>
- Fixed issue where typed primary name is missing when translation button is clicked, causing name null error <br>
- Various bug fixes and improvements.<br>
Version 2026.08.04.02:
<strong>New Features & Fixes:</strong><br>
- Added a floating ⚠️ alert badge below the Settings item that appears when road name issues are found (with a count) and hides when the view is clean; clicking it opens the RNH tab. <br>
- Fixed segments being missed after panning/zooming: the scan now re-runs once WME finishes loading the new area's data, so all on-screen segments are checked. <br>
- Improved on-screen segment detection with Turf so long roads that cross the viewport at low zoom levels are no longer skipped. <br>
- preserve-case lookup now tries an exact-case match first (so a→a, A→A, e→e, E→E), with the old case-insensitive behavior as fallback for single-casing entries like de <br>
- Fixed issue where typed primary name is missing when translation button is clicked, causing name null error <br>
- Various bug fixes and improvements.<br>
Version 2026.08.03.05:
<strong>New Features & Fixes:</strong><br>
- Added a floating ⚠️ alert badge below the Settings item that appears when road name issues are found (with a count) and hides when the view is clean; clicking it opens the RNH tab. <br>
- Fixed segments being missed after panning/zooming: the scan now re-runs once WME finishes loading the new area's data, so all on-screen segments are checked. <br>
- Improved on-screen segment detection with Turf so long roads that cross the viewport at low zoom levels are no longer skipped. <br>
- preserve-case lookup now tries an exact-case match first (so a→a, A→A, e→e, E→E), with the old case-insensitive behavior as fallback for single-casing entries like de <br>
- Various bug fixes and improvements.<br>
Version 2026.07.03.01:
<strong>New Features & Fixes:</strong><br>
- Added support for translation pre/post rules from Google Sheets<br>
- Added color picker to change the highlight color<br>
- Highlight layer now syncs with the Roads layer visibility<br>
- Disabled "Preview Alt Names" checkbox for countries that don't support it<br>
- Bug fix for Portugal Abbreviation data<br>
- Various bug fixes and improvements.<br>
Version 2026.07.02.05:
<strong>New Features & Fixes:</strong><br>
- Added color picker to change the highlight color<br>
- Highlight layer now syncs with the Roads layer visibility<br>
- Bug fix for Portugal Abbreviation data<br>
- Various bug fixes and improvements.<br>
Version 2026.06.24.01:
<strong>New Features & Fixes:</strong><br>
- Added support for regex-based preserve-case and suggestion-case rules in the Google Sheets data.<br>
- Various bug fixes and improvements.<br>
Version 2026.06.23.02:
<strong>New Features & Fixes:</strong><br>
- Fixed incorrect prefix matching for single-character suffixes (e.g., "1" or "I") that caused false suggestions like "1º de Maio" or "Inf.ª".<br>
- Added support for filtering Primary name and alternate names separately in the sidebar panel.<br>
- Added management of suffixes with google spreadsheet for easy updates.<br>
- Added support for Portugal Country Sheet <br>
- Various bug fixes and improvements.<br>
Version 2026.06.22.01:
<strong>New Features & Fixes:</strong><br>
- Added support for filtering Primary name and alternate names separately in the sidebar panel.<br>
- Added management of suffixes with google spreadsheet for easy updates.<br>
- Added support for Portugal Country Sheet <br>
- Various bug fixes and improvements.<br>
Version 2026.04.11.01:
- Now it will detect NH-[A-Z0-9] patterns and ensure capital letters.<br>
- Now it will detect MDR-[A-Z0-9] patterns and ensure capital letters.<br>
-Temporary disablement of "Road" to "Rd" abbreviation due to common usage of "Road" in Nepal and potential confusion with "Rd" abbreviation.<br>
Version 2026.02.24.02:
<strong>New Features & Fixes:</strong><br>
- The "नेपा." button now uses the WME SDK to add the translated Nepali name as an alternative name for the selected segment (no more DOM manipulation).<br>
- The previous DOM-based alt name update logic is commented out for reference.<br>
- Translation logic now ensures that if the original text contains " - " (space-hyphen-space), the translated Nepali output will also have spaces before and after the hyphen, matching the English style.<br>
- Various bug fixes and improvements.<br>
Version 2026.02.24.01:
<strong>New Features:</strong><br> - Added a "Translate to Nepali" button in the UI that translates the current road name to Nepali using Google Translate API, with special handling for certain keywords like "Road" and "Ring Road".<br> - The translation function includes special-case rules for common road-related terms to ensure more accurate translations (e.g., "Ring Road" becomes "चक्रपथ").<br> - If a special-case translation is applied, it will recursively check if further translation is needed, allowing for multi-step translations (e.g., "Ring Road" -> "चक्रपथ" without leaving any English words untranslated).<br>
Version 2026.01.18.01:
- Fixed name checking for NH39 - KTM Ring Rd.
- Fixed for wrong suggestion for KTM Ring Rd.
- Fixed for NH77 - Bharatpur Ringroad now suggested as NH77 - Bharatpur Ring Rd.
Version 2026.01.16.01:
 - Fixed name checking for NH39 - KTM Ring Rd.
 - Fixed for wrong suggestion for KTM.
2026.01.16.01
- Temporary fix for alerts not displaying properly.
2025.12.02.01
- Added sidebar panel "RNH" (Road Name Helper) for scanning road names
- Automatically scan on-screen segments while panning around
- Display road names with issues including alt names
- One-click fix for individual segments or all at once
- Added Devanagari number mappings from रा१० through रा८०

2025.06.18.01
- Restored AH02 to AH2.

2025.06.15.02
- Added: Typing "AH2" now suggests "AH02"
- Added: Typing "NH01 - रा१" or using suffix "रा१" now suggests "NH01 - रारा०१"
- Improved: Custom suffix and highway code mapping logic for Nepali and highway abbreviations
- Fixed: Suffix suggestion logic for Nepali abbreviations
*/
})();
