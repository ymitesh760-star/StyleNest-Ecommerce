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

  const clientId = process.env.QIKINK_CLIENT_ID?.trim();
  const clientSecret = process.env.QIKINK_CLIENT_SECRET?.trim();
  const baseUrl = (process.env.QIKINK_BASE_URL || 'https://sandbox.qikink.com').replace(/\/+$/, '');

  if (!clientId || !clientSecret) {
    return res.status(500).json({
      error: 'Qikink credentials (QIKINK_CLIENT_ID / QIKINK_CLIENT_SECRET) are not configured.',
    });
  }

  const order = req.body;
  if (!order || !order.orderNumber || !Array.isArray(order.items) || order.items.length === 0) {
    return res.status(400).json({ error: 'Invalid order payload.' });
  }

  try {
    // Step A: Request Access Token
    const tokenParams = new URLSearchParams({
      ClientId: clientId,
      client_secret: clientSecret,
    });

    const tokenRes = await fetch(`${baseUrl}/api/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: tokenParams.toString(),
    });

    const tokenData = await tokenRes.json().catch(() => ({}));
    const accessToken = tokenData?.Accesstoken || tokenData?.access_token;

    if (!tokenRes.ok || !accessToken) {
      console.error('[api/qikink-order] Token error:', tokenRes.status, tokenData);
      return res.status(401).json({
        error: tokenData?.message || 'Failed to authenticate with Qikink API.',
        details: tokenData,
      });
    }

    // Step B: Map StyleNest order to Qikink Create Order payload
    const addr = order.shippingAddress || {};
    const nameParts = String(addr.fullName || 'StyleNest Customer').trim().split(/\s+/);
    const firstName = nameParts[0] || 'StyleNest';
    const lastName = nameParts.slice(1).join(' ') || 'Customer';

    const qikinkPayload = {
      order_number: String(order.orderNumber),
      qikink_shipping: '1',
      gateway: order.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
      total_order_value: String(order.total || 0),
      line_items: order.items.map((item: any) => ({
        search_from_my_products: 1,
        quantity: String(item.quantity || 1),
        sku: String(item.sku || item.id || 'STYLENEST-SKU'),
        price: String(item.price || 0),
      })),
      shipping_address: {
        first_name: firstName,
        last_name: lastName,
        address1: String(addr.addressLine1 || ''),
        address2: String(addr.addressLine2 || ''),
        phone: String(addr.phone || '').replace(/\D/g, '').slice(-10),
        email: String(addr.email || 'client@stylenest.com'),
        city: String(addr.city || ''),
        zip: String(addr.pincode || ''),
        province: String(addr.state || ''),
        country_code: 'IN',
      },
    };

    const createRes = await fetch(`${baseUrl}/api/order/create`, {
      method: 'POST',
      headers: {
        ClientId: clientId,
        Accesstoken: accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(qikinkPayload),
    });

    const createData = await createRes.json().catch(() => ({}));

    if (!createRes.ok || createData?.status === false || createData?.error) {
      console.error('[api/qikink-order] Create order error:', createRes.status, createData);
      return res.status(createRes.ok ? 400 : createRes.status).json({
        error: createData?.message || createData?.error || 'Qikink order creation failed.',
        details: createData,
      });
    }

    const qikinkOrderId = String(
      createData?.order_id || createData?.data?.order_id || createData?.id || ''
    );

    return res.status(200).json({
      success: true,
      qikinkOrderId: qikinkOrderId || undefined,
      status: createData?.status || 'Created',
      data: createData,
    });
  } catch (err: any) {
    console.error('[api/qikink-order] Unexpected error:', err?.message || err);
    return res.status(500).json({
      error: err?.message || 'Failed to communicate with Qikink API.',
    });
  }
}
