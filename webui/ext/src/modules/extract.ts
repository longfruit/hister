type PageData = {
  title: string;
  text: string;
  url: string;
  html: string;
  faviconURL: string;
};

type ImgSettings = {
  extractImages: boolean;
  imageQuality: number;
  maxImages: number;
  minWidth: number;
  minHeight: number;
};

type Result = {
  title: string;
  url: string;
  query: string;
};

type ExtractorCallback = (r: Result) => void;

interface ResultExtractor {
  isMatch(w: Window): boolean;
  setCallback(d: Document, cb: ExtractorCallback);
}

class GoogleExtractor implements ResultExtractor {
  isMatch(w) {
    return w.location.hostname == 'www.google.com' && w.location.pathname == '/search';
  }
  setCallback(d, cb) {
    d.body.addEventListener('click', (e) => {
      let el = e.target;
      if (el.nodeName != 'H3') {
        return;
      }
      let res = el.closest('a[jsname="UWckNb"]');
      if (!res) {
        return;
      }
      let result = {
        url: res.getAttribute('href'),
        title: el.innerText,
        query: d.querySelector("textarea[name='q']").value,
      };
      cb(result);
    });
  }
}

class DuckDuckGoExtractor implements ResultExtractor {
  isMatch(w) {
    return (
      w.location.hostname.match(/^(noai\.|www\.)?duckduckgo.com$/) && w.location.pathname == '/'
    );
  }
  setCallback(d, cb) {
    d.body.addEventListener('click', (e) => {
      let el = e.target;
      if (el.nodeName != 'SPAN') {
        return;
      }
      let res = el.closest('a[class="eVNpHGjtxRBq_gLOfGDr LQNqh2U1kzYxREs65IJu"]');
      if (!res) {
        return;
      }
      let result = {
        url: res.getAttribute('href'),
        title: el.innerText,
        query: d.querySelector("input[name='q']").value,
      };
      cb(result);
    });
  }
}

let resultExtractors: ResultExtractor[] = [new GoogleExtractor(), new DuckDuckGoExtractor()];

function getURL() {
  return window.location.href.replace(window.location.hash, '');
}

async function loadImageExtractionSettings(): Promise<ImgSettings> {
  try {
    const url = getURL();
    if (!url || url == "undefined") {
      console.error('failed to determine url for image extraction settings, got:', url);
      return { extractImages: true, imageQuality: 0.7, maxImages: 10, minWidth: 0, minHeight: 0 };
    }

    // Send request to background script to avoid CORS issues
    const response = await new Promise<ImgSettings | null>((resolve) => {
      chrome.runtime.sendMessage({
        action: 'getImageSettings',
        url: url,
      }, (msg) => {
        resolve(msg && msg.ok ? msg.settings : null);
      });
    });

    if (response) {
      extractImages = response.extractImages !== false;
      imageQuality = response.imageQuality ?? 0.7;
      maxImages = response.maxImages ?? 10;
      minWidth = response.minWidth ?? 0;
      minHeight = response.minHeight ?? 0;
    }

    return { extractImages, imageQuality, maxImages, minWidth, minHeight };
  } catch (e) {
    console.log('failed to load URL-specific settings:', e);
    return { extractImages: true, imageQuality: 0.7, maxImages: 10, minWidth: 0, minHeight: 0 };
  }
}

function isInvalidImageURL(src: string): boolean {
  // Skip already-base64 images
  if (src.startsWith('data:image')) {
    return true;
  }
  // Skip blob URLs
  if (src.startsWith('blob:')) {
    return true;
  }
  // Skip external URLs and invalid sources
  if (src.startsWith('chrome-extension://') || 
      src.startsWith('moz-extension://') ||
      src.startsWith('chrome://') ||
      src.startsWith('about:') ||
      src.startsWith('javascript:')) {
    return true;
  }
  return false;
}

async function extractPageData(): Promise<PageData> {
  // Convert images to base64 before extracting HTML
  const settings = await loadImageExtractionSettings();
  const { extractImages, imageQuality, maxImages, minWidth, minHeight } = settings;

  const tempDiv = document.createElement('div');
  const tempCanvas = document.createElement('canvas');
  const imgPromises: Promise<void>[] = [];
  
  tempDiv.innerHTML = document.documentElement.innerHTML;
  if (extractImages) {
    let imgCandidates = Array.from(tempDiv.querySelectorAll('img')).filter(img => {
      const naturalWidth = img.naturalWidth || img.width;
      const naturalHeight = img.naturalHeight || img.height;
      if (minWidth > 0 && naturalWidth < minWidth) {
        return false;
      }
      if (minHeight > 0 && naturalHeight < minHeight) {
        return false;
      }
      return true;
    })
    
    if (maxImages > 0) {
      imgCandidates = imgCandidates.slice(0, maxImages);
    }

    imgCandidates.forEach(img => {
      const imgPromise = convertImageToBase64(img as HTMLImageElement, tempCanvas, imageQuality);
      imgPromises.push(imgPromise);
    });
  }
  
  // Wait for all conversions before extracting data
  return new Promise<PageData>((resolve) => {
    Promise.all(imgPromises).then(() => {
      const d: PageData = {
        text: document.body.innerText,
        title: document.querySelector('title').innerText,
        url: getURL(),
        html: tempDiv.innerHTML,
        faviconURL: new URL('/favicon.ico', getURL()).href,
      };
      let link = document.querySelector("link[rel~='icon']");
      if (link && link.getAttribute('href')) {
        d.faviconURL = new URL(link.getAttribute('href'), d.url).href;
      }
      resolve(d);
    });
  });
}

async function convertImageToBase64(
  img: HTMLImageElement,
  tempCanvas: HTMLElement,
  imageQuality: number = 0.7
): Promise<void> {
  if (isInvalidImageURL(img.src)) {
    return;
  }
  
  // Load image and convert to WebP
  const imgToLoad = new Image();
  imgToLoad.crossOrigin = 'Anonymous';
  imgToLoad.src = img.src;
  
  return new Promise<void>((resolve) => {
    imgToLoad.onload = () => {
      const width = imgToLoad.naturalWidth || imgToLoad.width;
      const height = imgToLoad.naturalHeight || imgToLoad.height;
      
      if (width > 0 && height > 0) {
        tempCanvas.width = width;
        tempCanvas.height = height;
        const ctx = tempCanvas.getContext('2d');
        
        if (ctx) {
          ctx.drawImage(imgToLoad, 0, 0, width, height);
          const webpBase64 = tempCanvas.toDataURL('image/webp', imageQuality);
          img.src = webpBase64;
        }
      }
      resolve();
    };
    
    imgToLoad.onerror = () => {
      resolve();
    };
  });
}

function registerResultExtractor(w: Window, cb: ExtractorCallback) {
  for (let ex of resultExtractors) {
    if (ex.isMatch(w)) {
      ex.setCallback(w.document, cb);
      return;
    }
  }
}

export { PageData, registerResultExtractor, extractPageData, loadImageExtractionSettings };
