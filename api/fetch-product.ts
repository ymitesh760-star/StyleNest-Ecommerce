const decodeHtml = (str: string) =>
  str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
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

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    clearTimeout(timeout);

    if (!response.ok) {
      return res.status(200).json({
        partial: true,
        affiliateUrl: parsedUrl.toString(),
        message: `Store returned HTTP ${response.status} (bot protection or rate limit). You can fill in the product details manually.`,
      });
    }

    const html = await response.text();

    let title = extractMeta(html, 'og:title') || extractMeta(html, 'twitter:title');
    if (!title) {
      const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (titleTag?.[1]) title = decodeHtml(titleTag[1]);
    }

    let image = extractMeta(html, 'og:image') || extractMeta(html, 'twitter:image');
    let description =
      extractMeta(html, 'og:description') ||
      extractMeta(html, 'description') ||
      extractMeta(html, 'twitter:description');
    let brand = extractMeta(html, 'product:brand') || extractMeta(html, 'og:site_name');
    let priceStr =
      extractMeta(html, 'product:price:amount') || extractMeta(html, 'og:price:amount');

    // Try JSON-LD Product schema if fields are still missing
    const jsonLdMatches = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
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

    const numericPrice = priceStr ? Number(String(priceStr).replace(/[^0-9.]/g, '')) : undefined;

    return res.status(200).json({
      title: title || '',
      image: image || '',
      description: description || '',
      brand: brand || '',
      price: numericPrice && !Number.isNaN(numericPrice) ? Math.round(numericPrice) : undefined,
      affiliateUrl: parsedUrl.toString(),
      partial: !title && !image,
      message:
        !title && !image
          ? 'Site blocked automated metadata extraction. Please fill in the remaining fields manually.'
          : undefined,
    });
  } catch (err: any) {
    clearTimeout(timeout);
    return res.status(200).json({
      partial: true,
      affiliateUrl: parsedUrl.toString(),
      message:
        err?.name === 'AbortError'
          ? 'Request timed out. You can still save the affiliate link and enter details manually.'
          : 'Could not auto-fetch metadata from this URL. You can enter details manually.',
    });
  }
}
