<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { ArrowLeft, Image as ImageIcon, ExternalLink, Search } from '@lucide/svelte';
  import { fetchConfig, apiFetch, getUserId } from '$lib/api';
  import { base } from '$app/paths';
  import { formatRelativeTime } from '$lib/search';
  import { WebSocketManager, buildSearchQuery, RESULTS_PER_PAGE } from '$lib/search';
  import type { SearchQueryOptions } from '$lib/search';
  import { PageHeader } from '@hister/components';
  import { StatusMessage } from '$lib/components';
  import { Input } from '@hister/components/ui/input';

  interface DocumentWithPreview {
    url: string;
    title: string;
    added?: number;
    favicon?: string;
    firstImage?: { src: string; alt?: string; title?: string };
    previewLoading?: boolean;
    previewError?: string;
    previewFetched?: boolean;
  }

  let documents: DocumentWithPreview[] = $state([]);
  let loading = $state(true);
  let error = $state('');
  let pageKey = $state('');
  let sentinel: HTMLDivElement | undefined = $state();
  let sentinelVisible = $state(false);

  // Search state
  let query = $state('');
  let lastResults: { page_key?: string; total?: number } | null =
    null;
  let wsManager: WebSocketManager | undefined;
  let connected = $state(false);
  let isSearching = $state(false);

  function getScrollParent(el: HTMLElement | null): HTMLElement | null {
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      if (/auto|scroll/.test(style.overflow + style.overflowY + style.overflowX)) return el;
      el = el.parentElement;
    }
    return null;
  }

  // Fetch documents and their previews
  async function fetchDocuments() {
    // If we have search results, use them
    if (query !== '' && lastResults) {
      pageKey = lastResults.page_key ?? '';
      loading = false;
      return;
    }

    // Otherwise, fetch from history
    lastResults = null;
    try {
      const userId = await getUserId();
      const config = await fetchConfig();

      if (!config.historyEnabled) {
        error = 'History is disabled';
        loading = false;
        return;
      }

      const response = await apiFetch(`/history?last=${encodeURIComponent(pageKey)}`);

      if (!response.ok) {
        throw new Error('Failed to load history');
      }

      const resJSON = await response.json();

      if (!resJSON) {
        loading = false;
        return;
      }

      if (resJSON.documents) {
        const newDocs: DocumentWithPreview[] = resJSON.documents.map((doc) => ({
          url: doc.url,
          title: doc.title,
          added: doc.added,
          favicon: doc.favicon,
          previewLoading: false,
          previewError: undefined,
          previewFetched: false,
        }));

        if (pageKey === '') {
          documents = newDocs;
        } else {
          documents.push(...newDocs);
        }

        pageKey = resJSON.page_key ?? '';
        loading = false;
      } else {
        loading = false;
      }
    } catch (err: any) {
      error = err.message || 'Failed to load images';
      loading = false;
    }
  }

  // Fetch preview for a single document
  async function fetchPreview(doc: DocumentWithPreview) {
    // Guard: prevent duplicate fetches
    if (doc.previewLoading || doc.previewFetched) return;

    doc.previewLoading = true;
    try {
      const previewRes = await apiFetch(`/preview?url=${encodeURIComponent(doc.url)}`);

      if (previewRes.ok) {
        const text = await previewRes.text();
        if (!text) {
          doc.previewError = 'Empty response from preview endpoint';
          doc.previewFetched = true;
          return;
        }
        try {
          const previewData = JSON.parse(text);
          if (
            previewData &&
            previewData.meta &&
            previewData.meta.images &&
            previewData.meta.images.length > 0
          ) {
            doc.firstImage = previewData.meta.images[0];
          }
        } catch (parseErr) {
          doc.previewError = 'Invalid response format';
        }
      } else {
        doc.previewError = `Preview failed: ${previewRes.status}`;
      }
      doc.previewFetched = true;
    } catch (err: any) {
      doc.previewError = err.message || 'Failed to load preview';
      doc.previewFetched = true;
    } finally {
      doc.previewLoading = false;
    }
  }

  // Initial fetch
  onMount(fetchDocuments);

  // Initialize WebSocket connection
  let appConfig: { wsUrl: string } | null = $state(null);
  onMount(async () => {
    appConfig = await fetchConfig();
    if (appConfig) {
      wsManager = new WebSocketManager(
        appConfig.wsUrl,
        {
          onOpen: () => {
            connected = true;
          },
          onMessage: (event) => {
            const res = JSON.parse(event.data);
            const newDocs: DocumentWithPreview[] = res.documents.map((doc) => ({
              url: doc.url,
              title: doc.title,
              added: doc.added,
              favicon: doc.favicon,
              previewLoading: false,
              previewError: undefined,
              previewFetched: false,
            }));
            const isLoadMore = lastResults?.page_key && lastResults?.query.text === res.query.text;
            if (isLoadMore) {
              // Append to existing documents for infinite scroll
              documents.push(...newDocs);
            } else {
              // Replace documents for new search
              documents = newDocs;
            }
            lastResults = res;
            isSearching = true;
            loading = false;
            fetchDocuments();
          },
          onClose: () => {
            connected = false;
          },
          onError: () => {
            connected = false;
          },
        },
        100,
      );
      wsManager.connect();
    }
  });

  // Send search query via WebSocket
  function sendSearchQuery(q: string) {
    if (wsManager && connected) {
      wsManager.send(JSON.stringify(buildSearchQuery(q, searchQueryOpts())));
    }
  }

  // Build search query options
  function searchQueryOpts(pageKey?: string): SearchQueryOptions {
    return {
      sort: 'date',
      dateFrom: dateFrom,
      dateTo: dateTo,
      semantic: { enabled: false, threshold: 0 },
      pageKey,
      limit: RESULTS_PER_PAGE,
      facets: false,
    };
  }

  let dateFrom = $state('');
  let dateTo = $state('');

  $effect(() => {
    if (query !== '' && connected) {
      sendSearchQuery(query);
    } else {
      lastResults = null;
      pageKey = '';
      fetchDocuments();
    }
  });

  // Intersection observer to fetch previews for visible documents
  $effect(() => {
    const visibleDocs = documents.filter(doc => !doc.previewFetched);
    if (visibleDocs.length === 0) return;

    // Create observers for each document that needs a preview
    const observers: IntersectionObserver[] = [];

    visibleDocs.forEach(doc => {
      const card = document.querySelector(`[data-doc-url="${doc.url}"]`);
      if (card) {
        const observer = new IntersectionObserver(
          (entries) => {
            if (entries[0].isIntersecting && !doc.previewFetched) {
              fetchPreview(doc);
            }
          },
          { root: getScrollParent(sentinel?.parentElement), threshold: 0.5 },
        );
        observer.observe(card);
        observers.push(observer);
      }
    });

    return () => {
      observers.forEach(obs => obs.disconnect());
    };
  });

  // Intersection observer for infinite scroll
  $effect(() => {
    if (!sentinel) return;
    const root = getScrollParent(sentinel.parentElement);
    const observer = new IntersectionObserver(
      (entries) => {
        sentinelVisible = entries[0].isIntersecting;
      },
      { root, threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (sentinelVisible && !loading && pageKey !== '') {
      // If we have search results with more available, fetch more
      if (lastResults?.page_key) {
        wsManager?.sendImmediate(
          JSON.stringify(buildSearchQuery(query, searchQueryOpts(lastResults.page_key))),
        );
      } else {
        // Otherwise, fetch from history
        fetchDocuments();
      }
    }
  });
</script>

<PageHeader title="Images" />

<div class="flex flex-col gap-4 p-4">
  {#if loading}
    <StatusMessage message="Loading images..." type="loading" />
  {:else if error}
    <div class="not-prose text-text-error">{error}</div>
  {:else if documents.length === 0}
    <StatusMessage message="No indexed images yet" type="empty" />
  {/if}

  <div
    class="flex items-center gap-2 border-brutal-border bg-page-bg flex h-11 min-w-0 items-center gap-2 border-[3px] px-3 shadow-[2px_2px_0_var(--brutal-shadow)]"
  >
    <Search class="text-text-brand-muted size-4 shrink-0" />
    <Input
      bind:value={query}
      placeholder="Search..."
      aria-label="Filter images"
      class="font-inter text-text-brand placeholder:text-text-brand-muted h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-sm font-medium shadow-none focus-visible:ring-0"
    />
  </div>

  {#if documents.length > 0}
    <div class="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
      {#each documents as doc, idx (idx)}
        {#if doc.firstImage}
          <a
            data-doc-url={doc.url}
            href={`/preview?id=${encodeURIComponent(doc.url)}`}
            target="_blank"
            rel="noopener noreferrer"
            class="not-prose group relative block overflow-hidden rounded-lg border border-border-brand-muted bg-muted-surface transition-colors hover:border-border-brand-muted-hover"
          >
            <div class="relative aspect-[4/3] overflow-hidden bg-muted-surface">
              <img
                src={doc.firstImage.src}
                alt={doc.firstImage.alt || doc.title || 'Indexed page image'}
                class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                loading="lazy"
                width={800}
                height={600}
              />
            </div>
            <div class="p-3">
              <h3 class="truncate font-space text-text-brand text-sm font-bold">
                {doc.title || 'No title'}
              </h3>
              <div class="mt-1 flex items-center gap-1 text-xs text-text-brand-muted">
                <ImageIcon class="size-3.5 shrink-0" />
                <span class="truncate">
                  {formatRelativeTime(doc.added)}
                </span>
              </div>
            </div>
          </a>
        {:else if doc.previewLoading}
          <div
            class="not-prose aspect-[4/3] rounded-lg border border-border-brand-muted bg-muted-surface flex items-center justify-center"
          >
            <div class="flex flex-col items-center gap-2">
              <div
                class="animate-spin rounded-full h-8 w-8 border-4 border-brand-primary border-t-transparent"
              ></div>
              <span class="text-xs text-text-brand-muted">Extracting...</span>
            </div>
          </div>
        {:else if doc.previewError}
          <div
            class="not-prose aspect-[4/3] rounded-lg border border-border-brand-muted bg-muted-surface flex items-center justify-center text-text-error text-sm"
          >
            {doc.previewError}
          </div>
        {:else}
          <!-- Fallback: show favicon if available -->
          <a
            data-doc-url={doc.url}
            href={`/preview?id=${encodeURIComponent(doc.url)}`}
            target="_blank"
            rel="noopener noreferrer"
            class="not-prose group relative block overflow-hidden rounded-lg border border-border-brand-muted bg-muted-surface transition-colors hover:border-border-brand-muted-hover"
          >
            <div
              class="relative aspect-[4/3] overflow-hidden bg-muted-surface flex items-center justify-center"
            >
              {#if doc.favicon}
                <img
                  src={doc.favicon}
                  alt={doc.title || 'No title'}
                  class="h-16 w-16 object-cover"
                />
              {:else}
                <div class="flex flex-col items-center gap-1 text-text-brand-muted">
                  <ImageIcon class="size-8" />
                  <span class="text-xs">No image</span>
                </div>
              {/if}
            </div>
            <div class="p-3">
              <h3 class="truncate font-space text-text-brand text-sm font-bold">
                {doc.title || 'No title'}
              </h3>
              <div class="mt-1 text-xs text-text-brand-muted">
                <span class="truncate">
                  {formatRelativeTime(doc.added)}
                </span>
              </div>
            </div>
          </a>
        {/if}
      {/each}
    </div>

    {#if pageKey}
      <!-- Sentinel element for infinite scroll -->
      <div bind:this={sentinel} class="h-px w-full"></div>
    {/if}
  {/if}
</div>

<style>
  .not-prose img {
    max-width: 100%;
    height: auto;
  }
</style>
