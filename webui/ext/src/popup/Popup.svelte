<script lang="ts">
  import { Button } from '@hister/components/ui/button';
  import { Input } from '@hister/components/ui/input';
  import { Label } from '@hister/components/ui/label';
  import { Switch } from '@hister/components/ui/switch';
  import * as Card from '@hister/components/ui/card';
  import SettingsInput from '../options/SettingsInput.svelte';
  import * as Tooltip from '@hister/components/ui/tooltip';
  import { SkipRuleActions, buildUrlSkipPattern, buildDomainSkipPattern } from '@hister/components';
  import { Settings, Sun, Moon, Save, Info, Check } from '@lucide/svelte';
  import { slide } from 'svelte/transition';
  import { ModeWatcher, toggleMode, mode } from 'mode-watcher';

  const defaultURL = 'http://127.0.0.1:4433/';

  let url = $state(defaultURL);
  let customHeaders: { name: string; value: string }[] = $state([]);
  let indexingEnabled = $state(true);
  let showIndexedBadge = $state(false);
  let message = $state('');
  let messageType: 'success' | 'error' | 'info' = $state('success');
  let showSettings = $state(false);
  let isPageSkipped = $state(false);
  let tabURL = $state('');
  let messageKey = $state(0); // to reappear message every time it is updated
  let pageLabel = $state('');
  
  // Image extraction settings
  let extractImages = $state(true);
  let imageQuality = $state(0.7);
  let imageQualityPercent = $state(70);
  let maxImages = $state(10);
  let minWidth = $state(0);
  let minHeight = $state(0);
  let currentURL = $state('');
  let isSaving = $state(false);
  let spaNavigationDelay = $state(1000); // ms delay for SPA navigation detection

  function setMessage(mType, msg) {
    message = msg;
    messageType = mType;
    messageKey++;
  }

  function setErrorMessage(msg) {
    setMessage('error', msg);
  }

  function setInfoMessage(msg) {
    setMessage('info', msg);
  }

  function setSuccessMessage(msg) {
    setMessage('success', msg);
  }

  let isAuthenticated = $state<boolean | null>(null);

  function checkAuth(serverURL: string, cookieStr?: string): Promise<boolean> {
    let authURL = serverURL;
    if (!authURL.endsWith('/')) {
      authURL += '/';
    }
    const doCheck = (cookies: string) => {
      const headers: HeadersInit = { 'Content-Type': 'application/json' };
      if (cookies) {
        headers['Cookie'] = cookies;
      }
      return fetch(authURL + 'api/profile', { headers, credentials: 'include' })
        .then((r) => {
          if (r.status === 403) {
            isAuthenticated = false;
            return false;
          }
          isAuthenticated = true;
          return isAuthenticated;
        })
        .catch(() => {
          return false;
        });
    };
    if (cookieStr !== undefined) {
      return doCheck(cookieStr);
    }
    return new Promise((resolve) => {
      chrome.storage.local.get(['histerCookies'], (data) => {
        resolve(doCheck(data['histerCookies'] || ''));
      });
    });
  }

  chrome.storage.local.get(
    [
      'histerURL',
      'histerCustomHeaders',
      'indexingEnabled',
      'histerCookies',
      'histerLabel',
      'spaNavigationDelay',
    ],
    (data) => {
      if (!data['histerURL']) {
        chrome.storage.local.set({ histerURL: defaultURL });
      }
      url = data['histerURL'] || defaultURL;
      customHeaders = Array.isArray(data['histerCustomHeaders']) ? data['histerCustomHeaders'] : [];
      indexingEnabled = data['indexingEnabled'] !== false;
      showIndexedBadge = data['showIndexedBadge'] === true;
      pageLabel = data['histerLabel'] || '';
      spaNavigationDelay = data['spaNavigationDelay'] || 1000;

      checkAuth(url, data['histerCookies'] || '');

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (!tabs?.length) return;
        const tab = tabs[0];
        chrome.action.getBadgeText({ tabId: tab.id! }, (badgeText) => {
          if (badgeText === '!') {
            setErrorMessage('Failed to send page data to server');
          }
        });
        const currentTabURL = tab.url;
        if (currentTabURL) {
          tabURL = currentTabURL;
          currentURL = currentTabURL;
          checkTabSkipRule(currentTabURL);
          fetchImageSettings();
          chrome.runtime.sendMessage(
            { action: 'getTabState', tabId: tab.id, url: currentTabURL },
            (resp) => {
              if (resp?.isSensitive) {
                setInfoMessage('Page not indexed: it contains sensitive data');
              }
            },
          );
        }
      });
    },
  );

  // Check if current URL matches any skip rule
  async function shouldSkipExtraction(): Promise<boolean> {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'checkSkipRule', url: currentURL });
      return response?.isSkipped === true;
    } catch (_) {
      return false;
    }
  }

  // Fetch image settings for current URL (uses background cache)
  async function fetchImageSettings() {
    if (!currentURL) return;
    // Check skip rules before fetching settings
    if (await shouldSkipExtraction()) return;
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getImageSettings', url: currentURL });
      if (response?.ok) {
        const settings = response.settings;
        extractImages = settings.extractImages !== false;
        imageQuality = settings.imageQuality ?? 0.7;
        imageQualityPercent = Math.round(imageQuality * 100);
        maxImages = settings.maxImages ?? 10;
        minWidth = settings.minWidth ?? 0;
        minHeight = settings.minHeight ?? 0;
      }
    } catch (e) {
      console.log('Failed to fetch image settings:', e);
    }
  }

  // Save image settings for current URL (uses background script)
  async function saveImageSettings() {
    if (!currentURL) return;
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'saveImageSettings',
        url: currentURL,
        settings: {
          extractImages: extractImages,
          imageQuality: imageQuality,
          maxImages: maxImages,
          minWidth: minWidth,
          minHeight: minHeight,
        },
      });
      if (response?.ok) {
        setSuccessMessage('Image settings saved');
      } else {
        setErrorMessage(response?.error ?? 'Failed to save image settings');
      }
    } catch (e) {
      setErrorMessage('Failed to save image settings');
    }
  }

  function getHeaders() {
    const headers: HeadersInit = {};
    for (const h of customHeaders) {
      if (h.name) {
        headers[h.name] = h.value || '';
      }
    }
    return headers;
}

  async function handleAddSkipRule(type: 'url' | 'domain', deleteMatches: boolean) {
    const pattern = type === 'url' ? buildUrlSkipPattern(tabURL) : buildDomainSkipPattern(tabURL);
    const deleteQuery = deleteMatches
      ? type === 'url'
        ? `url:"${tabURL.replaceAll('"', '\\"')}"`
        : `domain:${new URL(tabURL).hostname}`
      : undefined;
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'addSkipRule',
        pattern,
        deleteQuery,
      });
      if (response?.ok) {
        await checkTabSkipRule(tabURL);
      } else {
        setErrorMessage(response?.error ?? 'Failed to add skip rule');
      }
    } catch (e: any) {
      setErrorMessage(e.message ?? 'Failed to add skip rule');
    }
  }

  async function checkTabSkipRule(tabURL: string) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'checkSkipRule', url: tabURL });
      if (response?.isSkipped) {
        isPageSkipped = true;
        setInfoMessage('This page is excluded from indexing by a skip rule');
      }
    } catch (_) {}
  }

  function save(e: Event) {
    e.preventDefault();

    let verifyURL = url;
    if (!verifyURL.endsWith('/')) {
      verifyURL += '/';
    }

    const headers: HeadersInit = {};
    for (const h of customHeaders) {
      if (h.name) {
        headers[h.name] = h.value || '';
      }
    }

    fetch(verifyURL + 'api/config', { headers, credentials: 'include' })
      .then((response) => {
        if (response.status !== 200) {
          setErrorMessage(`Server returned status ${response.status}`);
          return;
        }
        return response
          .json()
          .then(() => {
            chrome.storage.local
              .set({
                histerURL: url,
                histerCustomHeaders: $state.snapshot(customHeaders),
              })
              .then(() => {
                // Also save URL-specific settings
                saveImageSettings().then(() => {
                  setSuccessMessage('Settings saved');
                }).finally(() => {
                  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                    if (tabs?.length) {
                      chrome.action.setBadgeText({ text: '', tabId: tabs[0].id! });
                    }
                  });
                });
              });
          })
          .catch(() => {
            setErrorMessage('Server response is not valid JSON - probably invalid server URL.');
          });
      })
      .catch((err) => {
        setErrorMessage(err.message);
      });
  }

  function saveSPASettings() {
    chrome.storage.local.set({ spaNavigationDelay: spaNavigationDelay }, () => {
      setSuccessMessage('SPA navigation delay saved');
    });
  }

  function toggleIndexing() {
    chrome.storage.local.set({ indexingEnabled: indexingEnabled });
    setSuccessMessage(`Automatic indexing ${indexingEnabled ? 'enabled' : 'disabled'}`);
  }

  function toggleShowIndexedBadge() {
    chrome.storage.local.set({ showIndexedBadge: showIndexedBadge });
  }

  function toggleExtractImages() {
    // Do not flip extractImages here; the toggle button already does that.
  }

  function setImageQuality(quality: number) {
    imageQuality = quality;
    imageQualityPercent = Math.round(quality * 100);
  }

  function authenticate() {
    let authURL = url;
    if (!authURL.endsWith('/')) {
      authURL += '/';
    }
    chrome.cookies.getAll({ url: authURL }, (cookies) => {
      if (!cookies.length) {
        setErrorMessage(
          'No cookies found for server URL. Make sure you are logged in to the Hister web app.',
        );
        return;
      }
      const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      chrome.storage.local.set({ histerCookies: cookieStr }).then(() => {
        checkAuth(url, cookieStr).then((ok) => {
          if (ok) {
            setSuccessMessage('Authentication successful');
          } else {
            setErrorMessage(
              'Authentication failed. Make sure you are logged in to the Hister web app.',
            );
          }
        });
      });
    });
  }

  function reindex() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs?.length) return;
      chrome.tabs.sendMessage(tabs[0].id!, { action: 'reindex' }, (r) => {
        if (r?.status === 'ok' && r.status_code === 201) {
          setSuccessMessage('Index successful');
          return;
        }
        let msg = 'Reindex failed';
        if (r?.error) {
          msg += ': ' + r.error;
        }
        if (r?.status_code === 403) {
          msg += ': Unauthorized';
        }
        setErrorMessage(msg);
      });
    });
  }

  function saveLabel() {
    chrome.storage.local.set({ histerLabel: pageLabel }, () => {
      setSuccessMessage('Label saved');
      //reindex();
    });
  }

  async function applyLabel() {
    const cookieStr = await new Promise<string>((resolve) => {
      chrome.storage.local.get(['histerCookies'], (data) => resolve(data['histerCookies'] ?? ''));
    });
    const serverURL = url.endsWith('/') ? url.slice(0, -1) : url;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cookieStr) headers['Cookie'] = cookieStr;
    for (const h of customHeaders) {
      if (h.name) headers[h.name] = h.value ?? '';
    }
    try {
      const res = await fetch(`${serverURL}/api/label`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: tabURL, label: pageLabel }),
        credentials: 'include',
      });
      if (res.ok) {
        pageLabel = '';
        setSuccessMessage('Label applied to this page');
      } else {
        setErrorMessage('Failed to apply label');
      }
    } catch (e: unknown) {
      setErrorMessage((e as Error).message ?? 'Failed to apply label');
    }
  }

  function toggleSettings() {
    showSettings = !showSettings;
    message = '';
  }
</script>

<ModeWatcher />

<main class="w-80">
  <!-- Header bar -->
  <div
    class="bg-hister-indigo/90 border-brutal-border flex items-center justify-between border-b-[3px] px-5 py-3"
  >
    <a
      href={url}
      onclick={(e) => {
        e.preventDefault();
        chrome.tabs.create({ url });
      }}
      class="font-outfit text-lg font-black tracking-widest text-white uppercase hover:underline cursor-pointer"
      >Hister</a
    >
    <div class="flex items-center gap-2">
      <button
        onclick={toggleSettings}
        class="hover:text-hister-coral cursor-pointer border-0 bg-transparent p-0 text-white transition-colors"
        aria-label="Settings"
      >
        <Settings size={20} />
      </button>
    </div>
  </div>

  {#if showSettings}
    <!-- Settings View -->
    <Card.Root
      class="border-brutal-border gap-0 rounded-none border-0 border-b-[3px] py-0 shadow-none"
    >
      <Card.Content class="space-y-4 p-5">
        <form onsubmit={save} class="space-y-4">
          <SettingsInput label="Server URL" bind:value={url} placeholder="Server URL..." />

          <Button
            type="submit"
            class="bg-hister-coral border-brutal-border font-outfit h-9 w-full border-[3px] text-sm font-bold tracking-wide text-white shadow-[3px_3px_0_var(--brutal-shadow)] transition-all hover:translate-x-px hover:translate-y-px hover:shadow-[1px_1px_0_var(--brutal-shadow)]"
          >
            Save
          </Button>

          <div class="flex items-center justify-between">
            <Label
              for="show-indexed-badge"
              class="font-outfit text-text-brand cursor-pointer text-sm font-bold"
            >
              Show indicator for indexed pages
            </Label>
            <Switch
              id="show-indexed-badge"
              bind:checked={showIndexedBadge}
              onCheckedChange={toggleShowIndexedBadge}
            />
          </div>

          <div class="flex items-center justify-between">
            <Label class="font-outfit text-text-brand text-sm font-bold">Theme</Label>
            <button
              onclick={toggleMode}
              class="border-brutal-border hover:border-hister-indigo flex cursor-pointer items-center gap-2 rounded border-[3px] bg-transparent px-3 py-1.5 transition-all"
              aria-label="Toggle theme"
            >
              {#if mode.current === 'light'}
                <Sun size={16} />
                <span class="font-outfit text-text-brand text-sm font-bold">Light</span>
              {:else}
                <Moon size={16} />
                <span class="font-outfit text-text-brand text-sm font-bold">Dark</span>
              {/if}
            </button>
          </div>
        </form>
      </Card.Content>
    </Card.Root>
  {:else}
    <!-- Main View -->
    <!-- Automatic Indexing Toggle -->
    <div class="border-brutal-border border-b-[3px] px-5 py-4">
      <div class="flex items-center justify-between">
        <Label for="indexing" class="font-outfit text-text-brand cursor-pointer text-sm font-bold">
          Automatic indexing
        </Label>
        <Switch id="indexing" bind:checked={indexingEnabled} onCheckedChange={toggleIndexing} />
      </div>
    </div>

    <!-- Image Extraction Toggle -->
    <div class="border-brutal-border border-b-[3px] px-5 py-4">
      <div class="flex items-center justify-between">
        <Label for="extract-images" class="font-outfit text-text-brand cursor-pointer text-sm font-bold">
          Extract images
        </Label>
        <Switch
          id="extract-images"
          bind:checked={extractImages}
          onCheckedChange={toggleExtractImages}
        />
      </div>
    </div>

    <!-- Image Quality Slider (only shown when extraction is enabled) -->
    {#if extractImages}
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">WebP Quality</Label>
          <span class="font-mono text-xs text-text-brand-muted">{imageQualityPercent}%</span>
        </div>
        <input
          type="range"
          min="1"
          max="100"
          bind:value={imageQualityPercent}
          oninput={(e: Event) => setImageQuality(parseFloat(e.target.value) / 100)}
          style="background-color: #4a5568; height: 4px; -webkit-appearance: none; appearance: none; cursor: pointer;"
          class="w-full h-2 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-hister-indigo [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:shadow-[3px_3px_0_var(--brutal-shadow)] [&::-webkit-slider-thumb]:hover:shadow-[1px_1px_0_var(--brutal-shadow)] [&::-webkit-slider-thumb]:hover:border-hister-coral [&::-webkit-slider-thumb]:hover:translate-x-px [&::-webkit-slider-thumb]:hover:translate-y-px [&::-webkit-slider-thumb]:hover:cursor-pointer [&::-webkit-slider-thumb]:transition-all [&::-webkit-slider-thumb]:-translate-y-px [&::-webkit-slider-thumb]:z-10 [&::-webkit-slider-thumb]:relative [&::-webkit-slider-track]:appearance-none [&::-webkit-slider-track]:bg-gray-500 [&::-webkit-slider-track]:rounded-full [&::-webkit-slider-progress-bar]:bg-hister-indigo [&::-webkit-slider-progress-bar]:rounded-full"
        />
      </div>

      <!-- Maximum Images to Extract (only shown when extraction is enabled) -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">Max Images to Extract</Label>
          <span class="font-mono text-xs text-text-brand-muted">{maxImages}</span>
        </div>
        <input
          type="number"
          bind:value={maxImages}
          min="0"
          class="w-full h-9 bg-page-bg border-hister-indigo font-fira font-outfit text-text-brand placeholder:text-text-brand-muted focus-visible:border-hister-coral border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          oninput={(e: Event) => {
            maxImages = parseInt(e.target.value) || 0;
          }}
        />
      </div>

      <!-- Minimum Width (only shown when extraction is enabled) -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">Min Image Width (px)</Label>
          <span class="font-mono text-xs text-text-brand-muted">{minWidth}</span>
        </div>
        <input
          type="number"
          bind:value={minWidth}
          min="0"
          class="w-full h-9 bg-page-bg border-hister-indigo font-fira font-outfit text-text-brand placeholder:text-text-brand-muted focus-visible:border-hister-coral border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          oninput={(e: Event) => {
            minWidth = parseInt(e.target.value) || 0;
          }}
        />
      </div>

      <!-- Minimum Height (only shown when extraction is enabled) -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">Min Image Height (px)</Label>
          <span class="font-mono text-xs text-text-brand-muted">{minHeight}</span>
        </div>
        <input
          type="number"
          bind:value={minHeight}
          min="0"
          class="w-full h-9 bg-page-bg border-hister-indigo font-fira font-outfit text-text-brand placeholder:text-text-brand-muted focus-visible:border-hister-coral border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          oninput={(e: Event) => {
            minHeight = parseInt(e.target.value) || 0;
          }}
        />
      </div>

      <!-- Save Image Settings Button -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <Button
          variant="outline"
          onclick={() => {
            isSaving = true;
            saveImageSettings().then(() => {
              isSaving = false;
            });
          }}
          disabled={isSaving}
          class="border-brutal-border font-outfit hover:border-hister-indigo h-9 w-full border-[3px] text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {#if isSaving}
            <span class="animate-pulse">Saving...</span>
          {:else}
            Save Image Settings
          {/if}
        </Button>
      </div>

      <!-- SPA Navigation Delay -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">SPA Navigation Delay (ms)</Label>
          <span class="font-mono text-xs text-text-brand-muted">{spaNavigationDelay}</span>
        </div>
        <input
          type="number"
          bind:value={spaNavigationDelay}
          min="100"
          max="10000"
          class="w-full h-9 bg-page-bg border-hister-indigo font-fira font-outfit text-text-brand placeholder:text-text-brand-muted focus-visible:border-hister-coral border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          oninput={(e: Event) => {
            saveSPASettings();
          }}
        />
        <p class="mt-1 text-xs text-text-brand-muted">
          Delay before extracting content after SPA navigation
        </p>
      </div>
    {/if}

    <!-- Reindex section -->
    {#if !isPageSkipped}
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <Button
          variant="outline"
          onclick={reindex}
          class="border-brutal-border font-outfit hover:border-hister-indigo h-9 w-full border-[3px] text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
        >
          Index this page now
        </Button>
      </div>

      <!-- Label section -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center gap-1">
          <p class="font-outfit text-text-brand text-xs font-bold tracking-widest">Label</p>
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                <Info size={16} class="cursor-help" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Search with <span class="font-mono">label:yourtext</span> to filter results.<br />
                  Useful for labeling pages, research sessions or differentiating browser profiles.
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
        <div class="flex gap-2">
          <Input
            type="text"
            bind:value={pageLabel}
            placeholder="Add label..."
            class="bg-page-bg border-hister-indigo font-fira text-text-brand placeholder:text-text-brand-muted focus-visible:border-hister-coral h-9 flex-1 border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          />
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="outline"
                    onclick={saveLabel}
                    aria-label="Save label"
                    class="border-brutal-border font-outfit hover:border-hister-indigo h-9 border-[3px] px-3 text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
                  >
                    <Save size={16} />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Save as default label applied to all pages you index from now on with this profile
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="outline"
                    onclick={applyLabel}
                    aria-label="Apply label to this page"
                    class="border-brutal-border font-outfit hover:border-hister-indigo h-9 border-[3px] px-3 text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
                  >
                    <Check size={16} />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Apply label to this page only
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      </div>

      <!-- Disable indexing section -->
      {#if tabURL && !isPageSkipped}
        <SkipRuleActions
          urlLabel="This Page"
          onAddSkipRule={handleAddSkipRule}
          class="border-brutal-border border-b-[3px] px-5 py-4"
        />
      {/if}
    {/if}

    <!-- Authenticate section -->
    {#if isAuthenticated === false}
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <Button
          variant="outline"
          onclick={authenticate}
          class="border-brutal-border font-outfit hover:border-hister-indigo h-9 w-full border-[3px] text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
        >
          Authenticate Extension
        </Button>
      </div>
    {/if}
  {/if}
  <!-- Status message -->
  {#if message}
    {#key messageKey}
      <div
        transition:slide
        class="font-inter mx-5 my-4 border-l-[4px] px-4 py-3 text-sm {messageType === 'success'
          ? 'border-l-hister-teal bg-hister-teal/10 text-hister-teal'
          : messageType === 'info'
            ? 'border-l-hister-indigo/60 bg-hister-indigo/10 text-hister-indigo'
            : 'border-l-hister-rose bg-hister-rose/10 text-hister-rose'}"
      >
        {message}
      </div>
    {/key}
  {/if}
</main>
