import { PageData, extractPageData, registerResultExtractor, loadImageExtractionSettings } from '../modules/extract';

let d: PageData;
// ms
const defaultSleepTime = 10 * 1000;
let sleepTime = defaultSleepTime;
const sleepIncrementRatio = 2;
// URL that was rejected by the server with a 406 (skip rule match).
// Cleared when the page navigates to a different URL.
let skippedUrl: string | null = null;
let updateTimer: ReturnType<typeof setTimeout> | null = null;
let serverURL = '';

// Check if current URL matches any skip rule
async function shouldSkipExtraction(url: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    chrome.runtime.sendMessage({ action: 'checkSkipRule', url: url }, (msg) => {
      resolve(msg ? msg.isSkipped : null);
    });
  });
}

// @ts-ignore
var isFirefox = typeof InstallTrigger !== 'undefined';

function isContextValid(): boolean {
  try {
    return !!chrome.runtime.id;
  } catch (_) {
    return false;
  }
}

if (isFirefox) {
  if (document.readyState === 'complete') {
    extract(null);
  } else {
    window.addEventListener('load', extract);
  }
} else {
  window.addEventListener('load', extract);
}

// Detect SPA navigations via the Navigation API (fires on window.navigation,
// not on window). Falls back to polling for browsers without it.
if (typeof window.navigation !== 'undefined') {
  window.navigation.addEventListener('navigatesuccess', async () => {
    const spaDelay = await new Promise((resolve) => {
      chrome.storage.local.get(['spaNavigationDelay'], (data) => {
        const delay = data['spaNavigationDelay'] || 1000;
        resolve(delay);
      });
    });
    setTimeout(extract, spaDelay);
  });
}

function scheduleUpdate() {
  if (updateTimer !== null) {
    clearTimeout(updateTimer);
  }
  updateTimer = setTimeout(update, sleepTime);
}

async function extract(sendResponse, actionType, force): Promise<void> {
  if (!isContextValid()) return;
  const navEntry = window.performance.getEntries().find((e) => e.entryType === 'navigation') as
    PerformanceNavigationTiming | undefined;
  if (navEntry && navEntry.responseStatus > 299 && !force) {
    return;
  }
  registerResultExtractor(window, (r) => {
    if (isContextValid()) chrome.runtime.sendMessage({ resultData: r });
  });
  if (await shouldSkipExtraction(window.location.href)) return;
  try {
    d = await extractPageData();
  } catch (e) {
    console.log('failed to extract page data:', e);
    return;
  }
  let msg = { pageData: d };
  if (actionType) {
    msg['action'] = actionType;
  }
  chrome.runtime.sendMessage(msg, (resp) => {
    if (typeof sendResponse === 'function') {
      sendResponse(resp);
    }
    if (!resp || resp.error || resp.status_code != 201) {
      console.log('failed to submit page data', resp);
    }
    if (resp?.status_code === 406) {
      skippedUrl = d.url;
    }
    // Always start polling for URL/content changes, even if the initial
    // submission failed (e.g. skip rule). The page may navigate to a
    // non-skipped URL later (SPA).
    //scheduleUpdate(); // not useful for local uses
  });
}

async function update(): Promise<void> {
  if (!d || !isContextValid()) {
    return;
  }
  if (await shouldSkipExtraction(window.location.href)) return;
  let d2;
  try {
    d2 = await extractPageData();
  } catch (e) {
    console.log('failed to extract page data', e);
    return;
  }
  if (d2.html != d.html || d2.url != d.url) {
    sleepTime = defaultSleepTime;
    d = d2;
    if (d2.url === skippedUrl) {
      // URL is still server-side skipped; don't resubmit.
      scheduleUpdate();
      return;
    }
    skippedUrl = null;
    chrome.runtime.sendMessage({ pageData: d }, (resp) => {
      if (resp?.status_code === 406) {
        skippedUrl = d.url;
      }
    });
  } else {
    sleepTime *= sleepIncrementRatio;
  }
  scheduleUpdate();
}

// Get message from background page
// TODO check sender
chrome.runtime.onMessage.addListener(async function (request, sender, sendResponse) {
  if (!request) {
    return;
  }
  if (request.error) {
    alert(request.error);
    return;
  }
  if (request.action == 'reindex') {
    await extract(sendResponse, 'reindex', true);
    return true;
  }
  if (request.action == 'updateServerURL') {
    serverURL = request.serverURL || '';
    await loadImageExtractionSettings();
    return true;
  }
});
