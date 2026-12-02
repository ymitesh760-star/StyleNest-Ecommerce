import Razorpay from 'razorpay';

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

  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();

  console.info('[api/create-order] Config check:', {
    hasKeyId: Boolean(keyId),
    hasKeySecret: Boolean(keySecret),
    keyIdPrefix: keyId ? `${keyId.slice(0, 12)}...` : 'missing',
  });

  if (!keyId || !keySecret) {
    return res.status(401).json({ error: 'Razorpay credentials are not configured' });
  }

  try {
    const { amount, currency = 'INR', receipt } = req.body || {};

    if (typeof amount !== 'number' || Number.isNaN(amount) || amount < 100) {
      return res.status(400).json({ error: 'Amount must be at least 100 paise' });
    }

    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    const order = await razorpay.orders.create({
      amount: Math.round(amount),
      currency,
      receipt: receipt || `rcpt_${Date.now()}`,
    });

    return res.status(200).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
    });
  } catch (err: any) {
    const statusCode = err?.statusCode === 401 ? 401 : 500;
    const message =
      err?.error?.description || err?.message || 'Failed to create Razorpay order';
    console.error(`[api/create-order] Razorpay API error (${statusCode}):`, message);
    return res.status(statusCode).json({ error: message });
  }
}
