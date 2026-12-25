const decodeHtml = (str: string) =>
  str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

const extractMeta = (html: string, key: string): string => {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i'),
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match?.[1]) return decodeHtml(match[1]);
  }
  return '';
};

const extractAsin = (url: string): string | undefined => {
  const match = url.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
  return match?.[1]?.toUpperCase();
};

const extractSlugTitle = (url: string): string => {
  const match = url.match(/amazon\.[^/]+\/([^/?#]+)\/dp\/[A-Z0-9]{10}/i);
  if (!match?.[1]) return '';
  return decodeURIComponent(match[1]).replace(/-/g, ' ').trim();
};

const stripAmazonQuery = (url: string): string => {
  const slugMatch = url.match(/^(https?:\/\/[^/]+\/[^/?#]+\/dp\/[A-Z0-9]{10})/i);
  if (slugMatch?.[1]) return slugMatch[1];
  const dpMatch = url.match(/^(https?:\/\/[^/]+\/dp\/[A-Z0-9]{10})/i);
  if (dpMatch?.[1]) return dpMatch[1];
  return url.split('?')[0];
};

const resolveRedirectsManually = async (startUrl: string): Promise<string> => {
  let current = startUrl;
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(current, {
        method: 'HEAD',
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      });
      const location = res.headers.get('location');
      if (location && res.status >= 300 && res.status < 400) {
        current = new URL(location, current).toString();
        continue;
      }
      break;
    } catch {
      break;
    }
  }
  if (/amazon\./i.test(current)) {
    return stripAmazonQuery(current);
  }
  return current;
};

const extractAmazonHtmlFields = (html: string) => {
  let title = '';
  let image = '';
  let priceStr = '';

  // Title: #productTitle
  const prodTitleMatch = html.match(/id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i);
  if (prodTitleMatch?.[1]) {
    title = decodeHtml(prodTitleMatch[1]);
  }

  // Price: .a-price .a-offscreen, #priceblock_ourprice, #priceblock_dealprice, data-a-color="price"
  const pricePatterns = [
    /data-a-color=["']price["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*a-offscreen[^"']*["'][^>]*>([^<]+)<\/span>/i,
    /class=["'][^"']*a-price[^"']*["'][^>]*>[\s\S]*?<span[^>]*class=["'][^"']*a-offscreen[^"']*["'][^>]*>([^<]+)<\/span>/i,
    /id=["']priceblock_ourprice["'][^>]*>([^<]+)<\/span>/i,
    /id=["']priceblock_dealprice["'][^>]*>([^<]+)<\/span>/i,
  ];
  for (const re of pricePatterns) {
    const m = html.match(re);
    if (m?.[1]) {
      priceStr = decodeHtml(m[1]);
      break;
    }
  }

  // Image: #landingImage (data-old-hires or src) or colorImages hiRes/large
  const landingTag = html.match(/<img[^>]+id=["']landingImage["'][^>]*>/i)?.[0];
  if (landingTag) {
    const hiRes = landingTag.match(/data-old-hires=["']([^"']+)["']/i)?.[1];
    const src = landingTag.match(/\ssrc=["']([^"']+)["']/i)?.[1];
    image = hiRes || src || '';
  }

  if (!image) {
    const hiResJson = html.match(/"hiRes"\s*:\s*"(https:[^"]+)"/i)?.[1];
    const largeJson = html.match(/"large"\s*:\s*"(https:[^"]+)"/i)?.[1];
    image = hiResJson || largeJson || '';
  }

  return { title, image, priceStr };
};

const fetchViaMicrolink = async (targetUrl: string) => {
  try {
    const res = await fetch(
      `https://api.microlink.io?url=${encodeURIComponent(targetUrl)}&meta=true`
    );
    if (!res.ok) return null;
    const json = await res.json();
    const data = json?.data;
    if (!data) return null;
    return {
      title: data.title ? String(data.title) : '',
      image: data.image?.url ? String(data.image.url) : '',
      description: data.description ? String(data.description) : '',
      brand: data.publisher ? String(data.publisher) : '',
    };
  } catch {
    return null;
  }
};

const verifyAmazonAsinImage = async (asin: string): Promise<string> => {
  const candidate = `https://images-na.ssl-images-amazon.com/images/P/${asin}.01.LZZZZZZZ.jpg`;
  try {
    const res = await fetch(candidate, { method: 'HEAD' });
    const length = Number(res.headers.get('content-length') || 0);
    if (res.ok && length > 1000) {
      return candidate;
    }
  } catch {
    // Ignore
  }
  return '';
};

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { url } = req.body || {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'A valid product URL is required.' });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url.trim());
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Invalid protocol');
    }
  } catch {
    return res.status(400).json({ error: 'Please enter a valid http(s) URL.' });
  }

  const originalAffiliateUrl = parsedUrl.toString();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const resolvedUrl = await resolveRedirectsManually(originalAffiliateUrl);
    const asin = extractAsin(resolvedUrl);

    const scraperApiKey = process.env.SCRAPER_API_KEY?.trim();
    const fetchTarget = scraperApiKey
      ? `https://api.scraperapi.com?api_key=${scraperApiKey}&url=${encodeURIComponent(resolvedUrl)}&country_code=in`
      : resolvedUrl;

    const response = await fetch(fetchTarget, {
      redirect: 'follow',
      signal: controller.signal,
      headers: scraperApiKey
        ? undefined
        : {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-IN,en;q=0.9',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
          },
    });
    clearTimeout(timeout);

    const finalUrl = scraperApiKey ? resolvedUrl : response.url || resolvedUrl;
    let title = '';
    let image = '';
    let description = '';
    let brand = '';
    let priceStr = '';

    const html = response.ok ? await response.text() : '';
    const isBotBlocked =
      !response.ok || /robot check|captcha|automated access/i.test(html);

    if (!isBotBlocked && html) {
      const amz = extractAmazonHtmlFields(html);
      title = amz.title || extractMeta(html, 'og:title') || extractMeta(html, 'twitter:title');
      if (!title) {
        const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (titleTag?.[1]) title = decodeHtml(titleTag[1]);
      }

      image = amz.image || extractMeta(html, 'og:image') || extractMeta(html, 'twitter:image');
      description =
        extractMeta(html, 'og:description') ||
        extractMeta(html, 'description') ||
        extractMeta(html, 'twitter:description');
      brand = extractMeta(html, 'product:brand') || extractMeta(html, 'og:site_name');
      priceStr =
        amz.priceStr ||
        extractMeta(html, 'product:price:amount') ||
        extractMeta(html, 'og:price:amount');

      const jsonLdMatches =
        html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
      for (const block of jsonLdMatches) {
        try {
          const inner = block.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '').trim();
          const data = JSON.parse(inner);
          const items = Array.isArray(data) ? data : [data];
          for (const item of items) {
            if (item?.['@type'] === 'Product' || item?.name) {
              if (!title && item.name) title = String(item.name);
              if (!description && item.description) description = String(item.description);
              if (!image && item.image) {
                image = Array.isArray(item.image) ? String(item.image[0]) : String(item.image);
              }
              if (!brand && item.brand) {
                brand = typeof item.brand === 'string' ? item.brand : String(item.brand?.name || '');
              }
              if (!priceStr && item.offers) {
                const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
                if (offer?.price) priceStr = String(offer.price);
              }
            }
          }
        } catch {
          // Ignore malformed JSON-LD blocks
        }
      }
    }

    if (isBotBlocked || (!title && !image)) {
      const ml = await fetchViaMicrolink(finalUrl);
      if (ml) {
        if (!title && ml.title) title = ml.title;
        if (!image && ml.image) image = ml.image;
        if (!description && ml.description) description = ml.description;
        if (!brand && ml.brand) brand = ml.brand;
      }
    }

    const cleanFinalUrl = /amazon\./i.test(finalUrl) ? stripAmazonQuery(finalUrl) : finalUrl.split('?')[0];
    if (!title) {
      title = extractSlugTitle(cleanFinalUrl);
    }
    if (!image && asin) {
      image = await verifyAmazonAsinImage(asin);
    }

    const numericPrice = priceStr ? Number(String(priceStr).replace(/[^0-9.]/g, '')) : undefined;
    const stillMissingDetails = !image || !numericPrice;

    return res.status(200).json({
      title,
      image,
      description,
      brand,
      price: numericPrice && !Number.isNaN(numericPrice) ? Math.round(numericPrice) : undefined,
      asin,
      resolvedUrl: cleanFinalUrl,
      affiliateUrl: originalAffiliateUrl,
      partial: stillMissingDetails,
      message: stillMissingDetails
        ? title
          ? `Extracted available details from ${cleanFinalUrl}. Please verify any missing fields.`
          : `Bot protection blocked extraction for ${cleanFinalUrl}. Your affiliate link is saved—please fill in the details manually.`
        : undefined,
    });
  } catch (err: any) {
    clearTimeout(timeout);
    return res.status(200).json({
      partial: true,
      affiliateUrl: originalAffiliateUrl,
      message:
        err?.name === 'AbortError'
          ? 'Request timed out. Your affiliate link is saved—please enter details manually.'
          : 'Could not auto-fetch metadata from this URL. Your affiliate link is saved—please enter details manually.',
    });
  }
}
